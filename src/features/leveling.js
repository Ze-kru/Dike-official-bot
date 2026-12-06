'use strict';

const DB = require('../../db');
const { PREFIX, COLOR_SUCCESS, COLOR_WEEKLY } = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, isSoftStyle, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const { v2Panel, v2Notice, replyV2, sendV2 } = require('../v2');

const MAX_LEVEL = 100;
const MAX_MESSAGES_CAP = 500_000;
const DEFAULT_LEVEL_COOLDOWN_MS = 5_000;

// In-memory per-user cooldown tracker: `${guildId}:${userId}` -> timestamp
const levelCooldowns = new Map();

/**
 * Per-level requirement for reaching level L (1..100): 960 + 80 * L
 */
function messagesForLevel(level) {
  const L = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  return 960 + 80 * L;
}

/**
 * Cumulative eligible messages required to reach level L (0..100): 40 * L^2 + 1000 * L
 */
function cumulativeMilestone(level) {
  const L = Math.max(0, Math.min(MAX_LEVEL, Math.floor(Number(level) || 0)));
  if (L === 0) return 0;
  return 40 * L * L + 1000 * L;
}

/**
 * Compute level & exact milestone breakdown from cumulative eligible message count N.
 */
function calculateLevelProgress(rawCount = 0) {
  const count = Math.max(0, Math.floor(Number(rawCount) || 0));

  let level = 0;
  if (count >= MAX_MESSAGES_CAP) {
    level = MAX_LEVEL;
  } else {
    for (let L = 1; L <= MAX_LEVEL; L++) {
      if (cumulativeMilestone(L) <= count) level = L;
      else break;
    }
  }

  if (level >= MAX_LEVEL) {
    const capReq = messagesForLevel(MAX_LEVEL);
    return {
      count,
      level: MAX_LEVEL,
      currentMilestone: MAX_MESSAGES_CAP,
      nextMilestone: MAX_MESSAGES_CAP,
      progress: capReq,
      neededForNext: capReq,
      remaining: 0,
      pct: 100,
      isMax: true,
    };
  }

  const currentMilestone = cumulativeMilestone(level);
  const nextMilestone = cumulativeMilestone(level + 1);
  const neededForNext = nextMilestone - currentMilestone;
  const progress = Math.max(0, count - currentMilestone);
  const remaining = Math.max(0, nextMilestone - count);
  const pct = neededForNext > 0 ? Math.min(100, Math.floor((progress / neededForNext) * 100)) : 100;

  return {
    count,
    level,
    currentMilestone,
    nextMilestone,
    progress,
    neededForNext,
    remaining,
    pct,
    isMax: false,
  };
}

function formatLevelProgressBar(cfg, calc) {
  const barLen = 10;
  const pct = calc.isMax ? 100 : Math.min(100, Math.max(0, calc.pct));
  const filled = Math.round((pct / 100) * barLen);
  const bar = isSoftStyle(cfg)
    ? '●'.repeat(filled) + '○'.repeat(barLen - filled)
    : '█'.repeat(filled) + '░'.repeat(barLen - filled);

  if (calc.isMax) {
    return `\`${bar}\` \`100%\` *(Max Level ${MAX_LEVEL})*`;
  }
  return `\`${bar}\` \`${pct}%\` (**${fmt(calc.progress)} / ${fmt(calc.neededForNext)}**)`;
}

/**
 * Ensure a member's leveling entry reflects any historical message_stats total
 * when initializing or after a fresh message-scan, without sending level-up spam.
 */
function ensureMemberLevelInitialized(guildId, userId, { defer = true } = {}) {
  const existing = DB.getLevelEntry(guildId, userId);
  const msgStatsTotal = Math.max(0, Number(DB.getUserMessageStats(guildId, userId)?.total) || 0);

  if (!existing) {
    const calc = calculateLevelProgress(msgStatsTotal);
    const entry = {
      count: msgStatsTotal,
      level: calc.level,
      initialized_from_stats: true,
      updated_at: Date.now(),
    };
    if (msgStatsTotal > 0) DB.setLevelEntry(guildId, userId, entry, defer);
    return entry;
  }

  if (msgStatsTotal > (existing.count || 0) && !existing.initialized_from_stats) {
    const calc = calculateLevelProgress(msgStatsTotal);
    const updated = {
      ...existing,
      count: msgStatsTotal,
      level: calc.level,
      initialized_from_stats: true,
      updated_at: Date.now(),
    };
    DB.setLevelEntry(guildId, userId, updated, defer);
    return updated;
  }

  return existing;
}

/**
 * Sync all members in message_stats -> level_data (e.g. after /message-scan or bot startup).
 * Keeps any higher live count, assigns higher historical scan count if found,
 * and recalculates levels silently without duplicate announcements.
 */
function syncGuildLevelsFromMessageStats(guildId) {
  const msgMap = DB.getAllMessageStatsForGuild(guildId);
  const curLevels = { ...DB.getGuildLevelEntries(guildId) };
  let updatedCount = 0;

  for (const [userId, st] of Object.entries(msgMap)) {
    const histTotal = Math.max(0, Number(st?.total) || 0);
    const prev = curLevels[userId];
    const nextCount = Math.max(prev?.count || 0, histTotal);
    const nextCalc = calculateLevelProgress(nextCount);
    if (!prev || prev.count !== nextCount || prev.level !== nextCalc.level || !prev.initialized_from_stats) {
      curLevels[userId] = {
        count: nextCount,
        level: nextCalc.level,
        initialized_from_stats: true,
        updated_at: prev?.updated_at || Date.now(),
      };
      updatedCount++;
    }
  }

  if (updatedCount > 0) {
    DB.replaceGuildLevelEntries(guildId, curLevels);
  }
  return { syncedUsers: Object.keys(curLevels).length, updatedCount };
}

function getMemberLevelSnapshot(guildId, userId) {
  const entry = ensureMemberLevelInitialized(guildId, userId, { defer: true });
  const calc = calculateLevelProgress(entry.count || 0);

  // Build server rank across all known leveled/messaged users
  const allEntries = DB.getGuildLevelEntries(guildId);
  const msgMap = DB.getAllMessageStatsForGuild(guildId);
  const scores = new Map();
  for (const [uid, st] of Object.entries(msgMap)) {
    const c = Math.max(0, Number(st?.total) || 0);
    if (c > 0) scores.set(uid, c);
  }
  for (const [uid, lv] of Object.entries(allEntries)) {
    const c = Math.max(0, Number(lv?.count) || 0);
    if (c > (scores.get(uid) || 0)) scores.set(uid, c);
  }
  if (calc.count > (scores.get(userId) || 0)) scores.set(userId, calc.count);

  const sorted = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const rankIdx = sorted.findIndex(([uid]) => uid === userId);
  return {
    ...calc,
    rank: rankIdx >= 0 ? rankIdx + 1 : null,
    totalRanked: sorted.length,
  };
}

function getLevelLeaderboard(guildId, limit = 10) {
  const allEntries = DB.getGuildLevelEntries(guildId);
  const msgMap = DB.getAllMessageStatsForGuild(guildId);
  const merged = new Map();

  for (const [uid, st] of Object.entries(msgMap)) {
    const c = Math.max(0, Number(st?.total) || 0);
    if (c > 0) merged.set(uid, c);
  }
  for (const [uid, lv] of Object.entries(allEntries)) {
    const c = Math.max(0, Number(lv?.count) || 0);
    if (c > (merged.get(uid) || 0)) merged.set(uid, c);
  }

  return [...merged.entries()]
    .map(([userId, count]) => ({ userId, ...calculateLevelProgress(count) }))
    .sort((a, b) => b.level - a.level || b.count - a.count)
    .slice(0, limit);
}

/**
 * Process a live message for leveling.
 * Note: call AFTER recordLiveUserMessage() so first-time initialization from
 * message_stats already includes this message once (no double-counting).
 */
async function processLevelMessage(client, message, cfg = null) {
  if (!message?.guild || message.system || message.author?.bot || !message.author?.id) return;
  const gid = message.guild.id;
  cfg = cfg || DB.getConfig(gid);
  if (cfg?.level_enabled === false) return;

  const trimmed = String(message.content || '').trim();
  if (!trimmed) return;
  if (cfg?.level_ignore_commands && trimmed.startsWith(PREFIX)) return;
  if (DB.isCategoryIgnored(gid, 'leveling', message.channel.id)) return;

  const now = message.createdTimestamp || Date.now();
  const cooldownMs = typeof cfg?.level_cooldown_ms === 'number'
    ? cfg.level_cooldown_ms
    : DEFAULT_LEVEL_COOLDOWN_MS;
  const cdKey = `${gid}:${message.author.id}`;
  if (cooldownMs > 0) {
    const lastAt = levelCooldowns.get(cdKey) || 0;
    if (now - lastAt < cooldownMs) return;
  }
  levelCooldowns.set(cdKey, now);
  if (levelCooldowns.size > 10_000) {
    const oldest = levelCooldowns.keys().next().value;
    levelCooldowns.delete(oldest);
  }

  const prev = DB.getLevelEntry(gid, message.author.id);
  const statsTotal = Math.max(0, Number(DB.getUserMessageStats(gid, message.author.id)?.total) || 0);

  let oldLevel;
  let newCount;
  if (!prev) {
    // message_stats was already incremented for this message in index.js
    newCount = Math.max(1, statsTotal);
    oldLevel = calculateLevelProgress(Math.max(0, newCount - 1)).level;
  } else {
    oldLevel = Math.min(MAX_LEVEL, Math.max(0, Number(prev.level) || 0));
    newCount = Math.max(prev.count || 0, Math.max(0, statsTotal - 1)) + 1;
  }

  const nextCalc = calculateLevelProgress(newCount);
  const leveledUp = nextCalc.level > oldLevel && oldLevel < MAX_LEVEL;

  DB.setLevelEntry(gid, message.author.id, {
    count: newCount,
    level: nextCalc.level,
    initialized_from_stats: true,
    updated_at: now,
  }, !leveledUp);

  // Silently award the Level 5 reward role when eligible (no announcement anywhere)
  if (nextCalc.level >= 5 && cfg?.level5_role_id) {
    const member = message.member || await message.guild.members.fetch(message.author.id).catch(() => null);
    if (member && !member.roles.cache.has(cfg.level5_role_id)) {
      await member.roles.add(cfg.level5_role_id, 'Reached Level 5').catch(() => {});
    }
  }

  if (!leveledUp) return;

  // Send configured announcement (once even if crossing multiple milestones)
  const announceChannelId = cfg?.level_channel_id;
  if (!announceChannelId) return;

  const ch = message.guild.channels.cache.get(announceChannelId)
    || await message.guild.channels.fetch(announceChannelId).catch(() => null);
  if (!ch?.isTextBased?.()) return;

  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const cr = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');
  const bar = formatLevelProgressBar(cfg, nextCalc);

  await sendV2(ch, v2Panel({
    title: spacedTitle(cfg, `Level ${nextCalc.level} Reached!`, 'milestone'),
    subtitle: spacedSubtitle(cfg, message.guild.name),
    thumbnailUrl: message.author.displayAvatarURL({ extension: 'png', size: 256 }),
    body:
      `${cr}   <@${message.author.id}> leveled up from **Level ${oldLevel}** → **Level ${nextCalc.level}**!\n\n` +
      `${sp}   **Eligible Messages** ⋮ **${fmt(nextCalc.count)}**\n` +
      (nextCalc.isMax
        ? `${sp}   **Max Level Reached** ⋮ **500,000+** milestone unlocked!`
        : `${sp}   **Next Level (${nextCalc.level + 1})** ⋮ ${bar} *(needs ${fmt(nextCalc.remaining)} more)*`),
    footer: `Level ${nextCalc.level}/${MAX_LEVEL}`,
    accentColor: nextCalc.isMax ? COLOR_WEEKLY : COLOR_SUCCESS,
  }), { allowedMentions: { users: [message.author.id] }, guildId: gid });
}

function buildLevelCardComponents(guild, targetUser, member, cfg = null) {
  const gid = guild.id;
  cfg = cfg || DB.getConfig(gid);
  const snap = getMemberLevelSnapshot(gid, targetUser.id);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const cr = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');
  const displayName = member?.displayName || targetUser.username;
  const barLine = formatLevelProgressBar(cfg, snap);

  const lines = [
    `${cr}   **Level** ⋮ **${snap.level}** / ${MAX_LEVEL}${snap.rank ? `   ·   **Rank** ⋮ **#${snap.rank}**/${fmt(snap.totalRanked)}` : ''}`,
    `${sp}   **Eligible Messages** ⋮ **${fmt(snap.count)}**`,
    '',
    snap.isMax
      ? `${st}   **Progress** ⋮ ${barLine}`
      : `${st}   **To Level ${snap.level + 1}** ⋮ ${barLine}`,
  ];

  if (!snap.isMax) {
    lines.push(`${sp}   **Needed** ⋮ **${fmt(snap.remaining)}** more *(Milestone: ${fmt(snap.nextMilestone)} total)*`);
  }

  return v2Panel({
    title: spacedTitle(cfg, `${displayName}'s Level`, 'milestone'),
    subtitle: spacedSubtitle(cfg, guild.name),
    thumbnailUrl: (member || targetUser).displayAvatarURL({ extension: 'png', size: 256 }),
    body: `${lines.join('\n')}\n\n${loopDivider(cfg)}`,
    footer: `Leveling Formula · 960 + 80×L per level · Max 100 (500,000 msgs)`,
    accentColor: getEmbedColor(cfg),
  });
}

function buildLevelLeaderboardComponents(guild, cfg = null) {
  const gid = guild.id;
  cfg = cfg || DB.getConfig(gid);
  const rows = getLevelLeaderboard(gid, 10);
  const lbIcons = [getEmoji(cfg, 'lb1'), getEmoji(cfg, 'lb2'), getEmoji(cfg, 'lb3')];
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  const body = rows.length
    ? rows.map((r, i) => {
        const badge = i < 3 ? lbIcons[i] : `\`${String(i + 1).padStart(2, '0')}.\``;
        return `${badge}   <@${r.userId}> — **Lv.${r.level}** · **${fmt(r.count)}** msgs`;
      }).join('\n')
    : `${sp}   No eligible messages tracked yet.`;

  return v2Panel({
    title: spacedTitle(cfg, 'Level Leaderboard', 'crown'),
    subtitle: spacedSubtitle(cfg, guild.name),
    body: `${body}\n\n${loopDivider(cfg)}`,
    footer: `Top ${rows.length} members · Level 100 = 500,000 messages`,
    accentColor: getEmbedColor(cfg),
  });
}

async function grantLevel5RoleIfEligible(guild, member, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const roleId = cfg?.level5_role_id;
  if (!roleId || !member || member.user?.bot) return false;
  if (member.roles.cache.has(roleId)) return false;
  const snap = getMemberLevelSnapshot(guild.id, member.id);
  if (snap.level < 5) return false;
  return member.roles.add(roleId, 'Reached Level 5').then(() => true).catch(() => false);
}

async function backfillLevel5Role(guild) {
  const cfg = DB.getConfig(guild.id);
  const roleId = cfg?.level5_role_id;
  if (!roleId) return 0;
  await guild.members.fetch().catch(() => {});
  let granted = 0;
  for (const member of guild.members.cache.values()) {
    if (member.user?.bot || member.roles.cache.has(roleId)) continue;
    const snap = getMemberLevelSnapshot(guild.id, member.id);
    if (snap.level >= 5) {
      const ok = await member.roles.add(roleId, 'Reached Level 5').then(() => true).catch(() => false);
      if (ok) granted++;
    }
  }
  return granted;
}

async function handleLevelCardReply(target, targetUser, member = null) {
  const guild = target.guild;
  const resolvedMember = member || await guild.members.fetch(targetUser.id).catch(() => null);
  await grantLevel5RoleIfEligible(guild, resolvedMember);
  const panel = buildLevelCardComponents(guild, targetUser, resolvedMember, DB.getConfig(guild.id));
  return replyV2(target, panel, { allowedMentions: { parse: [] }, guildId: guild.id });
}

async function handleLevelLeaderboardReply(target) {
  const guild = target.guild;
  const panel = buildLevelLeaderboardComponents(guild, DB.getConfig(guild.id));
  return replyV2(target, panel, { allowedMentions: { parse: [] }, guildId: guild.id });
}

module.exports = {
  MAX_LEVEL,
  MAX_MESSAGES_CAP,
  DEFAULT_LEVEL_COOLDOWN_MS,
  messagesForLevel,
  cumulativeMilestone,
  calculateLevelProgress,
  formatLevelProgressBar,
  ensureMemberLevelInitialized,
  syncGuildLevelsFromMessageStats,
  getMemberLevelSnapshot,
  getLevelLeaderboard,
  processLevelMessage,
  grantLevel5RoleIfEligible,
  backfillLevel5Role,
  buildLevelCardComponents,
  buildLevelLeaderboardComponents,
  handleLevelCardReply,
  handleLevelLeaderboardReply,
};
