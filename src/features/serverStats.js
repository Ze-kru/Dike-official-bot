'use strict';

const { ChannelType, PermissionFlagsBits } = require('discord.js');
const DB = require('../../db');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, isMinimalStyle, parseHexColor, spacedTitle, spacedSubtitle, loopDivider,
  todayKey, getStatRangeKeys, getNextOwoResetAt,
} = require('../utils');
const {
  v2Container, v2Text, v2Separator, v2Payload, sendV2,
} = require('../v2');

const REFRESH_INTERVAL_MS = 60 * 1000; // 1 minute
const HEAVY_FETCH_TTL_MS = 5 * 60 * 1000; // 5 minutes for full member/ban sync
let statsTimer = null;
const membersFetchedAt = new Map();
const bansCache = new Map(); // guildId -> { count, fetchedAt }

function buildStaffTeamLines(guild, membersCollection, cfg) {
  const members = [...membersCollection.values()].filter(m => m && !m.user?.bot);
  const customRoleIds = Array.isArray(cfg?.server_stats_staff_roles) && cfg.server_stats_staff_roles.length
    ? cfg.server_stats_staff_roles
    : null;

  let candidateRoles;
  if (customRoleIds) {
    candidateRoles = customRoleIds
      .map(id => guild.roles.cache.get(id))
      .filter(Boolean)
      .sort((a, b) => b.position - a.position);
  } else {
    const explicitIds = new Set([cfg?.mod_admin_role_id, cfg?.staff_role_id, cfg?.mod_role_id].filter(Boolean));
    candidateRoles = [...guild.roles.cache.values()]
      .filter(r => {
        if (r.id === guild.id || r.managed) return false;
        if (explicitIds.has(r.id)) return true;
        if (r.permissions?.has(PermissionFlagsBits.Administrator)) return true;
        const cleanName = r.name.normalize('NFKD').replace(/[^\x20-\x7E]/g, ' ');
        return /\b(?:founder|co[- ]?founder|owner|admin(?:istrator)?|staff|mod(?:erator)?)\b/i.test(cleanName);
      })
      .sort((a, b) => b.position - a.position);
  }

  const assigned = new Set();
  const blocks = [];

  for (const role of candidateRoles) {
    const holders = members
      .filter(m => m.roles.cache.has(role.id) && !assigned.has(m.id))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    if (!holders.length) continue;

    for (const m of holders) assigned.add(m.id);
    const list = holders.slice(0, 15).map(m => `<@${m.id}>`).join(', ')
      + (holders.length > 15 ? ` *+${holders.length - 15} more*` : '');
    blocks.push(
      isMinimalStyle(cfg)
        ? `· <@&${role.id}>  —  ${list}`
        : `### <@&${role.id}>\n• ${list}`
    );
    if (blocks.length >= 6) break;
  }

  if (!blocks.length && guild.ownerId) {
    blocks.push(
      isMinimalStyle(cfg)
        ? `· **server owner**  —  <@${guild.ownerId}>`
        : `### Server Owner\n• <@${guild.ownerId}>`
    );
  }

  return blocks.join('\n');
}

async function buildServerStatsComponents(guild, extra = {}) {
  const cfg = DB.getConfig(guild.id);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const now = Date.now();
  const forceFetch = Boolean(extra.forceFetch);

  let members = guild.members.cache;
  if (forceFetch || members.size < (guild.memberCount || 0) * 0.9 || (now - (membersFetchedAt.get(guild.id) || 0) > HEAVY_FETCH_TTL_MS)) {
    membersFetchedAt.set(guild.id, now);
    members = await guild.members.fetch().catch(() => guild.members.cache);
  }
  const totalMembers = members.size || guild.memberCount || 0;
  const botCount = [...members.values()].filter(m => m.user?.bot).length;
  const playerCount = Math.max(0, totalMembers - botCount);

  const channels = guild.channels.cache;
  const textCount = channels.filter(c =>
    c.type === ChannelType.GuildText
    || c.type === ChannelType.GuildAnnouncement
    || c.type === ChannelType.GuildForum
    || c.type === ChannelType.GuildMedia
  ).size;
  const voiceCount = channels.filter(c =>
    c.type === ChannelType.GuildVoice
    || c.type === ChannelType.GuildStageVoice
  ).size;
  const catCount = channels.filter(c => c.type === ChannelType.GuildCategory).size;

  const rolesCount = guild.roles.cache.filter(r => r.id !== guild.id).size;
  const boosts = guild.premiumSubscriptionCount || 0;
  const tier = guild.premiumTier || 0;
  let bannedCount = extra.bannedCount;
  if (bannedCount === undefined) {
    const cachedBan = bansCache.get(guild.id);
    if (!forceFetch && cachedBan && (now - cachedBan.fetchedAt <= HEAVY_FETCH_TTL_MS)) {
      bannedCount = cachedBan.count;
    } else {
      const fetchedBans = await guild.bans.fetch().then(b => b.size).catch(() => null);
      if (fetchedBans !== null) {
        bansCache.set(guild.id, { count: fetchedBans, fetchedAt: now });
        bannedCount = fetchedBans;
      } else {
        bannedCount = cachedBan?.count ?? null;
      }
    }
  }

  const tKey = todayKey();
  const yKey = getStatRangeKeys('yesterday')[0];
  const activity = DB.getGuildMessageStatsSummary(guild.id, tKey, yKey);

  const yesterdayLine = activity.yesterdayTop
    ? `<@${activity.yesterdayTop.userId}> · **${fmt(activity.yesterdayTop.count)}** messages`
    : '*No messages recorded yet*';

  const staffSection = buildStaffTeamLines(guild, members, cfg);

  const nowUnix = Math.floor(Date.now() / 1000);
  const nextResetUnix = Math.floor(getNextOwoResetAt() / 1000);
  const accentColor = typeof cfg?.server_stats_color === 'number'
    ? cfg.server_stats_color
    : getEmbedColor(cfg);

  if (isMinimalStyle(cfg)) {
    const minStatsBody =
      `**members**  ·  \`${fmt(playerCount)}\` players  ·  \`${fmt(botCount)}\` bots  ·  \`${fmt(totalMembers)}\` total\n` +
      `**channels**  ·  \`${fmt(textCount)}\` text  ·  \`${fmt(voiceCount)}\` voice  ·  \`${fmt(catCount)}\` categories\n` +
      `**community**  ·  \`${fmt(rolesCount)}\` roles  ·  \`${fmt(boosts)}\` boosts (tier ${tier})${bannedCount !== null ? `  ·  \`${fmt(bannedCount)}\` banned` : ''}\n` +
      `**activity**  ·  \`${fmt(activity.todayTotal)}\` msgs today\n` +
      `**yesterday top**  ·  ${activity.yesterdayTop ? `<@${activity.yesterdayTop.userId}> (${fmt(activity.yesterdayTop.count)})` : '*none*'}`;

    const inner = [
      v2Text(`${getEmoji(cfg, 'seal')}   **${guild.name.toLowerCase()}**\n-# live server statistics`),
      v2Separator(false, 1),
      v2Text(minStatsBody),
      v2Separator(true, 1),
      v2Text(`**staff team**\n${staffSection}`),
      v2Separator(false, 1),
      v2Text(`-# updated <t:${nowUnix}:R>  ·  next reset <t:${nextResetUnix}:R>`),
    ];
    return [v2Container(inner, accentColor)];
  }

  const statsBody =
    `${sp}   **Members**\n` +
    `Players: **${fmt(playerCount)}** · Bots: **${fmt(botCount)}** · Total: **${fmt(totalMembers)}**\n\n` +
    `${sp}   **Channels**\n` +
    `Text: **${fmt(textCount)}** · Voice: **${fmt(voiceCount)}** · Categories: **${fmt(catCount)}**\n\n` +
    `${sp}   **Community**\n` +
    `Roles: **${fmt(rolesCount)}** · Boosts: **${fmt(boosts)}** (Tier ${tier})${bannedCount !== null ? ` · Banned: **${fmt(bannedCount)}**` : ''}\n\n` +
    `${sp}   **Activity**\n` +
    `Today: **${fmt(activity.todayTotal)}** messages\n` +
    `Yesterday's top sender: ${yesterdayLine}`;

  // Clean V2 layout with no server icon thumbnail and no server banner image
  const inner = [
    v2Text(`## ${spacedTitle(cfg, guild.name, 'crown')}\n> ${spacedSubtitle(cfg, 'Live Server Statistics')}`),
    v2Separator(true, 1),
    v2Text(statsBody),
    v2Separator(true, 1),
    v2Text(`## ${spacedTitle(cfg, 'Staff Team', 'starOut')}\n${staffSection}`),
    v2Separator(true, 1),
    v2Text(`${loopDivider(cfg)}\n-# Last updated: <t:${nowUnix}:R> · Next reset: <t:${nextResetUnix}:R>`),
  ];

  return [v2Container(inner, accentColor)];
}

async function postOrRefreshServerStats(guild, targetChannelId = null, { forceNewPost = false, forceFetch = false } = {}) {
  const cfg = DB.getConfig(guild.id);
  const channelId = targetChannelId || cfg?.server_stats_channel_id;
  if (!channelId) return null;

  const ch = guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return null;

  const components = await buildServerStatsComponents(guild, { forceFetch: forceFetch || forceNewPost });
  const payload = v2Payload(components, { allowedMentions: { parse: [] } });

  if (!forceNewPost && cfg?.server_stats_message_id && cfg?.server_stats_channel_id === ch.id) {
    const edited = await ch.messages.edit(cfg.server_stats_message_id, payload).catch(() => null);
    if (edited) return edited;
  }

  const sent = await sendV2(ch, components, { allowedMentions: { parse: [] } });
  if (sent) {
    DB.setConfigField(guild.id, 'server_stats_channel_id', ch.id);
    DB.setConfigField(guild.id, 'server_stats_message_id', sent.id);
  }
  return sent;
}

async function refreshAllServerStats(client) {
  for (const guild of client.guilds.cache.values()) {
    const cfg = DB.getConfig(guild.id);
    if (!cfg?.server_stats_channel_id) continue;
    await postOrRefreshServerStats(guild, cfg.server_stats_channel_id).catch(err =>
      console.error(`[ServerStats] Refresh error for ${guild.id}:`, err.message)
    );
  }
}

function startServerStatsUpdater(client) {
  if (statsTimer) clearInterval(statsTimer);
  statsTimer = setInterval(() => {
    void refreshAllServerStats(client).catch(() => {});
  }, REFRESH_INTERVAL_MS);
  statsTimer.unref?.();
  // Initial background sync on startup
  void refreshAllServerStats(client).catch(() => {});
}

function parseServerStatsColor(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.toLowerCase() === 'reset' || s.toLowerCase() === 'default') return 'reset';
  return parseHexColor(s);
}

module.exports = {
  buildServerStatsComponents,
  postOrRefreshServerStats,
  refreshAllServerStats,
  startServerStatsUpdater,
  parseServerStatsColor,
};
