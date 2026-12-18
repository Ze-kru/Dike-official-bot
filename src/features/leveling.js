'use strict';

const DB = require('../../db');
const { PREFIX, COLOR_SUCCESS, COLOR_WEEKLY } = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, isSoftStyle, isMinimalStyle, isOwner, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const { v2Panel, v2Notice, v2Container, v2Text, replyV2, sendV2 } = require('../v2');

function isLevelIgnored(cfg, userId) {
  const list = cfg?.level_ignored_users;
  return Array.isArray(list) && list.includes(userId);
}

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
  const cfg = DB.getConfig(guildId);
  if (isLevelIgnored(cfg, userId)) {
    return { count: 0, level: 0, initialized_from_stats: true, ignored: true, updated_at: 0 };
  }

  const existing = DB.getLevelEntry(guildId, userId);
  if (existing && (existing.initialized_from_stats || existing.reset_at)) {
    return existing;
  }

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

  if (msgStatsTotal > (existing.count || 0)) {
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
 * Keeps any higher live count, respects manual resets & level-ignored users,
 * and recalculates levels silently without duplicate announcements.
 */
function syncGuildLevelsFromMessageStats(guildId) {
  const cfg = DB.getConfig(guildId);
  const msgMap = DB.getAllMessageStatsForGuild(guildId);
  const curLevels = { ...DB.getGuildLevelEntries(guildId) };
  let updatedCount = 0;

  for (const [userId, st] of Object.entries(msgMap)) {
    if (isLevelIgnored(cfg, userId)) continue;
    const prev = curLevels[userId];
    if (prev && (prev.initialized_from_stats || prev.reset_at)) continue;

    const histTotal = Math.max(0, Number(st?.total) || 0);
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

function buildEffectiveLevelScores(guildId) {
  const cfg = DB.getConfig(guildId);
  const ignoredSet = new Set(Array.isArray(cfg?.level_ignored_users) ? cfg.level_ignored_users : []);
  const allEntries = DB.getGuildLevelEntries(guildId);
  const msgMap = DB.getAllMessageStatsForGuild(guildId);
  const scores = new Map();

  for (const [uid, st] of Object.entries(msgMap)) {
    if (ignoredSet.has(uid)) continue;
    const c = Math.max(0, Number(st?.total) || 0);
    if (c > 0) scores.set(uid, c);
  }
  for (const [uid, lv] of Object.entries(allEntries)) {
    if (ignoredSet.has(uid)) {
      scores.delete(uid);
      continue;
    }
    const c = Math.max(0, Number(lv?.count) || 0);
    if (lv?.initialized_from_stats || lv?.reset_at) {
      if (c > 0) scores.set(uid, c);
      else scores.delete(uid);
    } else if (c > (scores.get(uid) || 0)) {
      scores.set(uid, c);
    }
  }
  return { scores, ignoredSet };
}

function getMemberLevelSnapshot(guildId, userId) {
  const { scores, ignoredSet } = buildEffectiveLevelScores(guildId);
  if (ignoredSet.has(userId)) {
    return {
      ...calculateLevelProgress(0),
      rank: null,
      totalRanked: scores.size,
      ignored: true,
    };
  }

  const entry = ensureMemberLevelInitialized(guildId, userId, { defer: true });
  const calc = calculateLevelProgress(entry.count || 0);
  if (calc.count > 0 && !entry.reset_at) {
    scores.set(userId, Math.max(scores.get(userId) || 0, calc.count));
  }

  const sorted = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const rankIdx = sorted.findIndex(([uid]) => uid === userId);
  return {
    ...calc,
    rank: rankIdx >= 0 ? rankIdx + 1 : null,
    totalRanked: sorted.length,
    ignored: false,
  };
}

function getLevelLeaderboard(guildId, limit = 10) {
  const { scores } = buildEffectiveLevelScores(guildId);
  return [...scores.entries()]
    .map(([userId, count]) => ({ userId, ...calculateLevelProgress(count) }))
    .sort((a, b) => b.level - a.level || b.count - a.count)
    .slice(0, limit);
}

async function resetUserLevel(guild, userId) {
  const cfg = DB.getConfig(guild.id);
  DB.setLevelEntry(guild.id, userId, {
    count: 0,
    level: 0,
    initialized_from_stats: true,
    reset_at: Date.now(),
    updated_at: Date.now(),
  }, false);
  levelCooldowns.delete(`${guild.id}:${userId}`);

  if (cfg?.level5_role_id) {
    const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
    if (member && member.roles?.cache?.has(cfg.level5_role_id)) {
      await member.roles.remove(cfg.level5_role_id, 'User level reset').catch(() => {});
    }
  }
}

async function setUserLevelIgnored(guild, userId, ignored, { reset = false } = {}) {
  const cfg = DB.getConfig(guild.id);
  const list = Array.isArray(cfg?.level_ignored_users) ? [...cfg.level_ignored_users] : [];
  let nextList;
  if (ignored) {
    nextList = list.includes(userId) ? list : [...list, userId];
  } else {
    nextList = list.filter(id => id !== userId);
  }
  DB.setConfigField(guild.id, 'level_ignored_users', nextList.length ? nextList : undefined);
  if (ignored && reset) {
    await resetUserLevel(guild, userId);
  }
  return nextList;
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
  if (isLevelIgnored(cfg, message.author.id)) return;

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
    const baseCount = prev.reset_at
      ? (prev.count || 0)
      : Math.max(prev.count || 0, Math.max(0, statsTotal - 1));
    newCount = baseCount + 1;
  }

  const nextCalc = calculateLevelProgress(newCount);
  const leveledUp = nextCalc.level > oldLevel && oldLevel < MAX_LEVEL;

  DB.setLevelEntry(gid, message.author.id, {
    count: newCount,
    level: nextCalc.level,
    initialized_from_stats: true,
    ...(prev?.reset_at ? { reset_at: prev.reset_at } : {}),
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

  if (isMinimalStyle(cfg)) {
    const cr = getEmoji(cfg, 'seal');
    const sp = getEmoji(cfg, 'sparkle');
    const bar = formatLevelProgressBar(cfg, nextCalc);

    await sendV2(ch, v2Panel({
      title: `${cr}   **level ${nextCalc.level} reached**`,
      subtitle: message.guild.name.toLowerCase(),
      thumbnailUrl: message.author.displayAvatarURL({ extension: 'png', size: 256 }),
      body:
        `<@${message.author.id}> leveled up from **lv.${oldLevel}** to **lv.${nextCalc.level}**\n\n` +
        `${sp}   **eligible messages**  ·  **${fmt(nextCalc.count)}**\n` +
        (nextCalc.isMax
          ? `**max level reached**  ·  **500,000+** milestone unlocked`
          : `**to lv.${nextCalc.level + 1}**  ·  ${bar} *(${fmt(nextCalc.remaining)} more)*`),
      footer: `level ${nextCalc.level}/${MAX_LEVEL}`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    }), { allowedMentions: { users: [message.author.id] }, guildId: gid });
    return;
  }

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

  if (isOwner(targetUser.id)) {
    return [v2Container([v2Text('\u200b')], getEmbedColor(cfg))];
  }

  const snap = getMemberLevelSnapshot(gid, targetUser.id);
  const displayName = member?.displayName || targetUser.username;
  const barLine = formatLevelProgressBar(cfg, snap);

  if (isMinimalStyle(cfg)) {
    const cr = getEmoji(cfg, 'seal');
    const sp = getEmoji(cfg, 'sparkle');
    const st = getEmoji(cfg, 'starOut');

    const lines = [
      `${cr}   **level**  ·  **${snap.level}** / ${MAX_LEVEL}${snap.rank ? `   ·   **rank**  ·  **#${snap.rank}** / ${fmt(snap.totalRanked)}` : ''}`,
      `${sp}   **eligible messages**  ·  **${fmt(snap.count)}**`,
      '',
      snap.isMax
        ? `${st}   **progress**  ·  ${barLine}`
        : `${st}   **to lv.${snap.level + 1}**  ·  ${barLine}`,
    ];
    if (snap.ignored) {
      lines.push('*level progression is currently ignored for this member*');
    } else if (!snap.isMax) {
      lines.push(`**needed**  ·  **${fmt(snap.remaining)}** more *(milestone: ${fmt(snap.nextMilestone)} total)*`);
    }

    return v2Panel({
      title: `${cr}   **${displayName}'s level**`,
      subtitle: guild.name.toLowerCase(),
      thumbnailUrl: (member || targetUser).displayAvatarURL({ extension: 'png', size: 256 }),
      body: lines.join('\n'),
      footer: `formula  ·  960 + 80×L per level  ·  max 100 (500,000 msgs)`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const cr = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');

  const lines = [
    `${cr}   **Level** ⋮ **${snap.level}** / ${MAX_LEVEL}${snap.rank ? `   ·   **Rank** ⋮ **#${snap.rank}**/${fmt(snap.totalRanked)}` : ''}`,
    `${sp}   **Eligible Messages** ⋮ **${fmt(snap.count)}**`,
    '',
    snap.isMax
      ? `${st}   **Progress** ⋮ ${barLine}`
      : `${st}   **To Level ${snap.level + 1}** ⋮ ${barLine}`,
  ];

  if (snap.ignored) {
    lines.push(`${sp}   *Level progression is currently ignored for this member.*`);
  } else if (!snap.isMax) {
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

  if (isMinimalStyle(cfg)) {
    const cr = getEmoji(cfg, 'seal');
    const body = rows.length
      ? rows.map((r, i) => `\`${String(i + 1).padStart(2, '0')}.\`   <@${r.userId}>  —  **lv.${r.level}** · ${fmt(r.count)}`).join('\n')
      : 'no eligible messages tracked yet';

    return v2Panel({
      title: `${cr}   **level leaderboard**`,
      subtitle: guild.name.toLowerCase(),
      body,
      footer: `top ${rows.length} members  ·  max lv.100 = 500,000 msgs`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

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
  if (isOwner(member.id) || isLevelIgnored(cfg, member.id)) return false;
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
    if (member.user?.bot || isOwner(member.id) || isLevelIgnored(cfg, member.id) || member.roles.cache.has(roleId)) continue;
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
  isLevelIgnored,
  resetUserLevel,
  setUserLevelIgnored,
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
