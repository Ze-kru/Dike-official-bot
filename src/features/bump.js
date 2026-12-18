'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../../db');
const { BUMP_COOLDOWN_MS } = require('../constants');
const { getWeekStart, getMonthStart, getDayStart, getEmoji, getStyleEmoji, isSoftStyle, isMinimalStyle, getBanner, getEmbedColor, spacedTitle, spacedSubtitle } = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Payload, sendV2,
} = require('../v2');

const bumpTimers = new Map();

function isDisboardBump(message) {
  if (!message.author?.bot) return false;
  const content = message.content || '';
  if (content.includes('Bump done!')) return true;
  if (message.embeds?.some(e => e.description && e.description.includes('Bump done!'))) return true;
  return false;
}

// Re-added emojis + bold Discord formatting + user mention
function getCongratulationMessage(userId, cfg) {
  const wave = getStyleEmoji(cfg, 'bumpWave', 'softBunnyHappy');
  const templates = [
    `**${wave} Thanks for the bump, <@${userId}>!**`,
    `**<@${userId}> just bumped the server up! ${wave}**`,
    `**${wave} Bump complete! Thank you, <@${userId}>!**`,
    `**Server bumped by <@${userId}>! ${wave}**`,
    `**<@${userId}> is keeping us on top! Thanks for the bump! ${wave}**`,
  ];
  return templates[Math.floor(Math.random() * templates.length)];
}

function buildBumpLeaderboardComponents(guildId, period = 'weekly', disabled = false, { interactive = false, page = 0, highlightId = null } = {}) {
  const cfg = DB.getConfig(guildId);
  let since, title, resetNote;
  if (period === 'monthly') {
    since = getMonthStart(); title = 'Monthly Bump Leaderboard'; resetNote = 'Resets 1st of month';
  } else if (period === 'daily') {
    since = getDayStart(); title = 'Daily Bump Leaderboard'; resetNote = 'Resets daily';
  } else {
    since = getWeekStart(); title = 'Weekly Bump Leaderboard'; resetNote = 'Resets Monday';
  }

  const pageSize = 10;
  const rows  = DB.getBumpLeaderboard(guildId, since, interactive ? null : 10);
  const total = DB.getTotalBumps(guildId, since);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = rows.slice(safePage * pageSize, (safePage + 1) * pageSize);

  let body;
  if (!slice.length) {
    body = `${getStyleEmoji(cfg, 'sparkle', 'softStarsTrio')}   No bumps yet! Be the first to bump the server.`;
  } else {
    const rankIcons = [getEmoji(cfg, 'lb1'), getEmoji(cfg, 'lb2'), getEmoji(cfg, 'lb3')];
    body = slice.map((r, i) => {
      const rank = safePage * pageSize + i;
      const icon = rank < 3 ? rankIcons[rank] : `\`${String(rank + 1).padStart(2, '0')}.\``;
      const who = r.user_id === highlightId ? `➤ <@${r.user_id}> *(You)*` : `<@${r.user_id}>`;
      return `${icon}   ${who}   ⋮   **${r.count}** bump${r.count > 1 ? 's' : ''}`;
    }).join('\n');
  }

  const minimal = isMinimalStyle(cfg);
  const activeStyle = (isSoftStyle(cfg) || minimal) ? ButtonStyle.Primary : ButtonStyle.Danger;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('bumplb_daily').setLabel(minimal ? 'daily' : 'Daily').setStyle(period === 'daily' ? activeStyle : ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId('bumplb_weekly').setLabel(minimal ? 'weekly' : 'Weekly').setStyle(period === 'weekly' ? activeStyle : ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId('bumplb_monthly').setLabel(minimal ? 'monthly' : 'Monthly').setStyle(period === 'monthly' ? activeStyle : ButtonStyle.Secondary).setDisabled(disabled),
    ...(interactive ? [new ButtonBuilder().setCustomId('bumplb_myrank').setLabel(minimal ? 'my rank' : 'My Rank').setStyle(ButtonStyle.Secondary).setDisabled(disabled)] : []),
  );

  const innerRows = [row];
  if (interactive && totalPages > 1) {
    innerRows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('bumplb_prev').setLabel(minimal ? '‹ prev' : '◀').setStyle(ButtonStyle.Secondary).setDisabled(disabled || safePage === 0),
      new ButtonBuilder().setCustomId('bumplb_page').setLabel(`${safePage + 1}/${totalPages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId('bumplb_next').setLabel(minimal ? 'next ›' : '▶').setStyle(ButtonStyle.Secondary).setDisabled(disabled || safePage >= totalPages - 1),
    ));
  }

  return v2Panel({
    title: minimal ? `${getEmoji(cfg, 'seal')}   **${title.toLowerCase()}**` : spacedTitle(cfg, title, 'crown'),
    subtitle: minimal ? 'disboard rankings' : spacedSubtitle(cfg, 'Disboard Rankings'),
    dividerUrl: getBanner(cfg, 'divider'),
    body,
    footer: `${minimal ? 'total bumps' : 'Total bumps'}: ${total} · ${minimal ? resetNote.toLowerCase() : resetNote}${interactive && totalPages > 1 ? ` · ${minimal ? 'page' : 'Page'} ${safePage + 1}/${totalPages}` : ''}`,
    innerRows,
    dividers: !minimal,
    accentColor: getEmbedColor(cfg),
  });
}

async function postBumpLeaderboard(guild, cfg, period = 'weekly') {
  if (!cfg?.bump_board_channel_id) return;
  const ch = guild.channels.cache.get(cfg.bump_board_channel_id)
    || await guild.channels.fetch(cfg.bump_board_channel_id).catch(() => null);
  if (!ch) return;

  const payload = v2Payload(buildBumpLeaderboardComponents(guild.id, period, true), {
    allowedMentions: { parse: [] },
    guildId: guild.id,
  });

  if (cfg.bump_board_message_id) {
    const existing = await ch.messages.fetch(cfg.bump_board_message_id).catch(() => null);
    if (existing) {
      const edited = await existing.edit(payload).then(() => true).catch(() => false);
      if (edited) return;
    }
  }

  const sent = await ch.send(payload).catch(() => null);
  if (sent) DB.setConfigField(guild.id, 'bump_board_message_id', sent.id);
}

async function sendInteractiveBumpLeaderboard(message, initialPeriod = 'weekly') {
  let period = initialPeriod;
  let page = 0;
  let highlightId = null;

  const sent = await sendV2(
    message.channel,
    buildBumpLeaderboardComponents(message.guild.id, period, false, { interactive: true, page, highlightId }),
    { allowedMentions: { parse: [] } }
  );
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 120_000 });
  collector.on('collect', async (i) => {
    if (i.customId === 'bumplb_myrank') {
      const since = period === 'monthly' ? getMonthStart() : period === 'daily' ? getDayStart() : getWeekStart();
      const all = DB.getBumpLeaderboard(message.guild.id, since, null);
      const idx = all.findIndex(r => r.user_id === i.user.id);
      if (idx === -1) {
        return i.reply({ content: `You have no bumps on the ${period} board yet.`, ephemeral: true }).catch(() => {});
      }
      page = Math.floor(idx / 10);
      highlightId = i.user.id;
      await i.update(v2Payload(
        buildBumpLeaderboardComponents(message.guild.id, period, false, { interactive: true, page, highlightId }),
        { allowedMentions: { parse: [] } }
      )).catch(() => {});
      return i.followUp({
        content: `You're **#${idx + 1}** of ${all.length} — **${all[idx].count}** bump${all[idx].count === 1 ? '' : 's'}.`,
        ephemeral: true,
      }).catch(() => {});
    }
    if (i.user.id !== message.author.id) {
      return i.reply({ content: "This isn't your leaderboard — run `-bumplb` yourself.", ephemeral: true }).catch(() => {});
    }
    if (i.customId === 'bumplb_prev') page = Math.max(0, page - 1);
    else if (i.customId === 'bumplb_next') page = page + 1;
    else {
      period = i.customId.replace('bumplb_', '');
      page = 0;
    }
    await i.update(v2Payload(
      buildBumpLeaderboardComponents(message.guild.id, period, false, { interactive: true, page, highlightId }),
      { allowedMentions: { parse: [] } }
    )).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(
      buildBumpLeaderboardComponents(message.guild.id, period, true, { interactive: true, page, highlightId }),
      { allowedMentions: { parse: [] } }
    )).catch(() => {});
  });
}

async function fireBumpPing(client, guildId, channelId) {
  bumpTimers.delete(guildId);
  DB.clearBumpTimerState(guildId);

  const guild = client.guilds.cache.get(guildId);
  if (!guild) return;
  const cfg = DB.getConfig(guildId);
  if (!cfg?.bump_role_id) return;

  const bumpRole = guild.roles.cache.get(cfg.bump_role_id);
  const ch = guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  if (bumpRole && ch) {
    const readyEmoji = getStyleEmoji(cfg, 'bumpReady', 'softBunnyLove');
    await ch.send({
      content: `<@&${cfg.bump_role_id}> **The server can be bumped again!** ${readyEmoji}`,
      allowedMentions: { roles: [cfg.bump_role_id] },
    }).catch(() => {});
  }
}

function scheduleBumpPing(client, guildId, channelId, nextPingAt) {
  if (bumpTimers.has(guildId)) clearTimeout(bumpTimers.get(guildId));
  const delay = Math.max(nextPingAt - Date.now(), 1000);
  const t = setTimeout(() => fireBumpPing(client, guildId, channelId), delay);
  bumpTimers.set(guildId, t);
}

function restoreBumpTimers(client) {
  const states = DB.getAllBumpTimerStates();
  let count = 0;
  for (const [guildId, entry] of Object.entries(states)) {
    if (!entry?.channel_id || !entry?.next_ping_at) continue;
    scheduleBumpPing(client, guildId, entry.channel_id, entry.next_ping_at);
    count++;
  }
  console.log(`🔔 Timers — bump cooldown: ${count} active`);
}

async function handleBumpMessage(client, message, cfg) {
  if (isDisboardBump(message)) {
    const invoker = message.interactionMetadata?.user || message.interaction?.user || null;
    if (!invoker) return;

    const now = Date.now();
    DB.addBump({ guildId: message.guild.id, userId: invoker.id, userName: invoker.username, bumpedAt: now });

    await message.channel.send({
      content: getCongratulationMessage(invoker.id, cfg),
      allowedMentions: { users: [invoker.id] },
    }).catch(() => {});

    await postBumpLeaderboard(message.guild, cfg, 'weekly');

    const nextPingAt = now + BUMP_COOLDOWN_MS;
    DB.setBumpTimerState(message.guild.id, message.channel.id, nextPingAt);
    scheduleBumpPing(client, message.guild.id, message.channel.id, nextPingAt);
  }
}

module.exports = {
  isDisboardBump,
  postBumpLeaderboard,
  sendInteractiveBumpLeaderboard,
  restoreBumpTimers,
  handleBumpMessage,
};
