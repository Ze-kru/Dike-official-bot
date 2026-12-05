'use strict';

const DB = require('../../db');
const { OWO_BOT_ID, COLOR_SUCCESS, COLOR_WARNING } = require('../constants');
const {
  longSetTimeout, fmtDuration, getEmoji, getStyleEmoji,
  getEmbedColor, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const { v2Panel, replyV2, sendV2 } = require('../v2');

const DEFAULT_BOSS_DURATION_MS = 60 * 60 * 1000; // 60 minutes
const DEFAULT_BOSS_REASON = 'Hard boss, Save your tickets!';
const bossTimers = new Map();       // guildId -> timeout
const recentBossReplies = new Map(); // channelId -> timestamp

function collectTextFromComponents(comps, out = []) {
  if (!Array.isArray(comps)) return out;
  for (const c of comps) {
    if (!c) continue;
    if (typeof c.content === 'string') out.push(c.content);
    if (typeof c.label === 'string') out.push(c.label);
    if (c.accessory) collectTextFromComponents([c.accessory], out);
    if (Array.isArray(c.components)) collectTextFromComponents(c.components, out);
    if (Array.isArray(c.items)) {
      for (const item of c.items) {
        if (typeof item?.description === 'string') out.push(item.description);
      }
    }
  }
  return out;
}

function extractMessageText(message) {
  const parts = [];
  if (message.content) parts.push(message.content);
  for (const emb of (message.embeds || [])) {
    if (emb.title) parts.push(emb.title);
    if (emb.description) parts.push(emb.description);
    if (emb.footer?.text) parts.push(emb.footer.text);
    for (const f of (emb.fields || [])) {
      if (f.name) parts.push(f.name);
      if (f.value) parts.push(f.value);
    }
  }
  if (Array.isArray(message.components)) {
    const raw = message.components.map(c => (typeof c.toJSON === 'function' ? c.toJSON() : c));
    collectTextFromComponents(raw, parts);
  }
  return parts.join('\n');
}

function isOwOBossArrival(text) {
  return /a guild boss appeared!/i.test(text);
}

function isOwOBossDefeated(text) {
  return /guild boss defeated!/i.test(text);
}

function isOwOBossCard(text) {
  if (isOwOBossDefeated(text)) return false;
  if (isOwOBossArrival(text)) return true;
  if (/runs away/i.test(text) && (/top 10 damage dealt/i.test(text) || /guild boss/i.test(text) || /fighters/i.test(text))) {
    return true;
  }
  return false;
}

function extractRunsAwayAt(text, messageCreatedAt = Date.now()) {
  const hasRunsAway = /runs away/i.test(text);
  const tsMatch = text.match(/runs away[\s\S]{0,60}?<t:(\d{9,12})(?::[tTdDfFR])?>/i)
    || (hasRunsAway ? text.match(/<t:(\d{9,12}):[RrFfTt]>/i) : null);
  if (tsMatch) {
    const ms = Number(tsMatch[1]) * 1000;
    if (ms > Date.now()) return { runsAwayAt: ms, matched: true };
  }

  const relMatch = text.match(/runs away\s+in\s+(?:(an?|(\d+))\s+hours?\s*)?(?:(a|(\d+))\s+minutes?)?(?:\s*(?:(a|(\d+))\s+seconds?))?/i);
  if (relMatch) {
    const h = relMatch[1] ? (relMatch[2] ? Number(relMatch[2]) : 1) : 0;
    const m = relMatch[3] ? (relMatch[4] ? Number(relMatch[4]) : 1) : 0;
    const s = relMatch[5] ? (relMatch[6] ? Number(relMatch[6]) : 1) : 0;
    const totalMs = (h * 3600 + m * 60 + s) * 1000;
    if (totalMs > 0) return { runsAwayAt: messageCreatedAt + totalMs, matched: true };
  }

  return { runsAwayAt: messageCreatedAt + DEFAULT_BOSS_DURATION_MS, matched: false };
}

function getBossLockState(guildId) {
  return DB.getConfig(guildId)?.boss_lock || null;
}

function clearBossTimer(guildId) {
  const t = bossTimers.get(guildId);
  if (t) {
    clearTimeout(t);
    bossTimers.delete(guildId);
  }
}

async function disableBossLock(guild, { reason = 'Timer expired', byUserId = null, announce = true } = {}) {
  clearBossTimer(guild.id);
  const lock = getBossLockState(guild.id);
  if (!lock?.active) return false;

  DB.setConfigField(guild.id, 'boss_lock', { ...lock, active: false, unlockedAt: Date.now() });
  DB.setConfigField(guild.id, 'boss_last_runs_away_at', undefined);

  const cfg = DB.getConfig(guild.id);
  const announceChannelId = cfg?.boss_channel_id;
  if (announce && announceChannelId) {
    const ch = guild.channels.cache.get(announceChannelId)
      || await guild.channels.fetch(announceChannelId).catch(() => null);
    if (ch?.isTextBased?.()) {
      const ok = getStyleEmoji(cfg, 'vouched', 'softBunnyLove');
      await sendV2(ch, v2Panel({
        title: spacedTitle(cfg, 'Boss-Lock Disabled', 'sword'),
        subtitle: spacedSubtitle(cfg, 'Boss Fights Unlocked'),
        body:
          `${ok}   **Boss-Lock has been lifted!**\n` +
          `**Reason** ⋮ ${reason}` +
          (byUserId ? `\n**Unlocked by** ⋮ <@${byUserId}>` : '') +
          `\n\n${loopDivider(cfg)}`,
        accentColor: COLOR_SUCCESS,
      }), { allowedMentions: { parse: [] }, guildId: guild.id });
    }
  }
  return true;
}

function scheduleBossUnlock(client, guildId, runsAwayAt) {
  clearBossTimer(guildId);
  const delay = Math.max(1000, runsAwayAt - Date.now());
  const t = longSetTimeout(async () => {
    bossTimers.delete(guildId);
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;
    await disableBossLock(guild, { reason: 'Guild Boss ran away (timer elapsed).', announce: true }).catch(() => {});
  }, delay);
  bossTimers.set(guildId, t);
}

function restoreBossLockTimers(client) {
  let count = 0;
  for (const guild of client.guilds.cache.values()) {
    const lock = getBossLockState(guild.id);
    if (!lock?.active) continue;
    if (!lock.runsAwayAt || lock.runsAwayAt <= Date.now()) {
      void disableBossLock(guild, { reason: 'Boss timer elapsed while offline.', announce: false }).catch(() => {});
    } else {
      scheduleBossUnlock(client, guild.id, lock.runsAwayAt);
      count++;
    }
  }
  console.log(`⚔️ Timers — boss lock: ${count} active`);
}

async function detectRecentBossRunsAway(guild, invokeChannel, cfg) {
  if (cfg?.boss_last_runs_away_at && cfg.boss_last_runs_away_at > Date.now()) {
    return { runsAwayAt: cfg.boss_last_runs_away_at, syncedFromOwO: true };
  }

  const candidateIds = [cfg?.boss_channel_id, cfg?.boss_last_channel_id, invokeChannel?.id].filter(Boolean);
  const seen = new Set();
  for (const id of candidateIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const ch = (invokeChannel?.id === id ? invokeChannel : null)
      || guild.channels.cache.get(id)
      || await guild.channels.fetch(id).catch(() => null);
    if (!ch?.isTextBased?.()) continue;

    const recent = await ch.messages.fetch({ limit: 20 }).catch(() => null);
    if (!recent) continue;
    for (const msg of recent.values()) {
      if (msg.author?.id !== OWO_BOT_ID) continue;
      const text = extractMessageText(msg);
      if (!text) continue;
      if (isOwOBossDefeated(text)) break; // newer defeat clears older boss messages in this channel
      if (isOwOBossCard(text)) {
        const parsed = extractRunsAwayAt(text, msg.createdTimestamp || Date.now());
        if (parsed.matched && parsed.runsAwayAt > Date.now()) {
          DB.setConfigField(guild.id, 'boss_last_runs_away_at', parsed.runsAwayAt);
          DB.setConfigField(guild.id, 'boss_last_channel_id', ch.id);
          return { runsAwayAt: parsed.runsAwayAt, syncedFromOwO: true };
        }
      }
    }
  }
  return { runsAwayAt: Date.now() + DEFAULT_BOSS_DURATION_MS, syncedFromOwO: false };
}

async function activateBossLock(client, guild, invokeChannel, activatedById, {
  reason = DEFAULT_BOSS_REASON,
  durationMs = null,
} = {}) {
  const cfg = DB.getConfig(guild.id);
  const cleanReason = (reason && String(reason).trim()) || DEFAULT_BOSS_REASON;
  let runsAwayAt;
  let syncedFromOwO = false;
  let manualTimer = false;

  if (durationMs) {
    runsAwayAt = Date.now() + durationMs;
    manualTimer = true;
  } else {
    const detected = await detectRecentBossRunsAway(guild, invokeChannel, cfg);
    runsAwayAt = detected.runsAwayAt;
    syncedFromOwO = detected.syncedFromOwO;
  }

  const lockObj = {
    active: true,
    scope: 'server-wide',
    activatedBy: activatedById,
    reason: cleanReason,
    activatedAt: Date.now(),
    runsAwayAt,
    syncedFromOwO,
    manualTimer,
  };
  DB.setConfigField(guild.id, 'boss_lock', lockObj);
  scheduleBossUnlock(client, guild.id, runsAwayAt);

  const alert = getEmoji(cfg, 'bossAlert');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const unix  = Math.floor(runsAwayAt / 1000);
  const bossChNote = cfg?.boss_channel_id
    ? `${sp}   **Boss Fighting Channel** ⋮ <#${cfg.boss_channel_id}>\n`
    : sp + '   **Boss Fighting Channel** ⋮ *Not set (`/boss-lock setup`)*\n';

  return v2Panel({
    title: spacedTitle(cfg, 'Boss-Lock Enabled', 'sword'),
    subtitle: spacedSubtitle(cfg, 'Server-Wide Guild Boss Protection'),
    body:
      `${alert}   **Server-wide Boss-Lock activated!**\n\n` +
      `${sp}   **Runs Away / Unlock** ⋮ <t:${unix}:R> (<t:${unix}:t>)${syncedFromOwO || manualTimer ? '' : ' *(auto-syncs on next OwO boss card)*'}\n` +
      `${sp}   **Reason** ⋮ ${cleanReason}\n` +
      `${sp}   **Activated by** ⋮ <@${activatedById}>\n` +
      bossChNote +
      `\n${loopDivider(cfg)}`,
    footer: cfg?.boss_channel_id
      ? 'Server-wide protection active · Unlock alert will be sent in the boss fighting channel'
      : 'Server-wide protection active · Set boss channel via /boss-lock setup for unlock alerts',
    accentColor: getEmbedColor(cfg),
  });
}

function buildBossLockedWarningPanel(cfg, lock) {
  const alert = getEmoji(cfg, 'bossAlert');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const unix  = Math.floor((lock.runsAwayAt || (Date.now() + DEFAULT_BOSS_DURATION_MS)) / 1000);
  return v2Panel({
    title: spacedTitle(cfg, 'Boss Too Powerful!', 'sword'),
    subtitle: spacedSubtitle(cfg, 'Boss-Lock Active — Save Your Tickets'),
    body:
      `${alert}   **Stop! This Guild Boss is too powerful right now!**\n\n` +
      `${sp}   **Boss Runs Away** ⋮ <t:${unix}:R> (<t:${unix}:t>)\n` +
      `${sp}   **Reason** ⋮ ${lock.reason || DEFAULT_BOSS_REASON}\n` +
      `${sp}   **Activated by** ⋮ <@${lock.activatedBy}>\n\n` +
      `${loopDivider(cfg)}`,
    footer: `Server-wide Boss-Lock · ${fmtDuration(Math.max(0, (lock.runsAwayAt || Date.now()) - Date.now()))} left`,
    accentColor: COLOR_WARNING,
  });
}

async function handleOwOBossMessage(client, message) {
  if (!message?.guild || message.author?.id !== OWO_BOT_ID) return false;
  const guild = message.guild;
  const cfg   = DB.getConfig(guild.id);
  const text  = extractMessageText(message);
  if (!text) return false;

  if (isOwOBossDefeated(text)) {
    DB.setConfigField(guild.id, 'boss_last_runs_away_at', undefined);
    const lock = getBossLockState(guild.id);
    if (lock?.active) {
      await disableBossLock(guild, { reason: 'Guild Boss was defeated!', announce: true });
    }
    return true;
  }

  let lock = getBossLockState(guild.id);

  if (isOwOBossCard(text)) {
    const parsed = extractRunsAwayAt(text, message.createdTimestamp || Date.now());
    if (parsed.matched && parsed.runsAwayAt > Date.now()) {
      DB.setConfigField(guild.id, 'boss_last_runs_away_at', parsed.runsAwayAt);
      DB.setConfigField(guild.id, 'boss_last_channel_id', message.channel.id);

      if (lock?.active && !lock.manualTimer && (!lock.syncedFromOwO || Math.abs((lock.runsAwayAt || 0) - parsed.runsAwayAt) > 10_000)) {
        lock = { ...lock, runsAwayAt: parsed.runsAwayAt, syncedFromOwO: true };
        DB.setConfigField(guild.id, 'boss_lock', lock);
        scheduleBossUnlock(client, guild.id, parsed.runsAwayAt);
      }
    }
  }

  if (lock?.active && isOwOBossCard(text)) {
    if (lock.runsAwayAt && lock.runsAwayAt <= Date.now()) {
      await disableBossLock(guild, { reason: 'Guild Boss ran away.', announce: true });
      return false;
    }

    await message.delete().catch(() => {});

    const lastReplyAt = recentBossReplies.get(message.channel.id) || 0;
    if (Date.now() - lastReplyAt >= 2500) {
      recentBossReplies.set(message.channel.id, Date.now());
      await sendV2(message.channel, buildBossLockedWarningPanel(cfg, lock), {
        allowedMentions: { parse: [] },
        guildId: guild.id,
      });
    }
    return true;
  }

  return false;
}

function buildBossStatusPanel(guildId) {
  const cfg  = DB.getConfig(guildId);
  const lock = getBossLockState(guildId);
  const alert = getEmoji(cfg, 'bossAlert');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const chLine   = sp + '   **Boss Fighting Channel** ⋮ ' + (cfg?.boss_channel_id ? `<#${cfg.boss_channel_id}>` : '*Not set (`/boss-lock setup`)*') + '\n';
  const roleLine = sp + '   **Boss-Lock Role** ⋮ ' + (cfg?.boss_role_id ? `<@&${cfg.boss_role_id}>` : '*Staff / Admin only (`/boss-lock role`)*') + '\n';

  if (!lock?.active) {
    return v2Panel({
      title: spacedTitle(cfg, 'Boss-Lock Status', 'sword'),
      subtitle: spacedSubtitle(cfg, 'Unlocked'),
      body:
        `${sp}   **Status** ⋮ Disabled (boss fights allowed)\n` +
        chLine +
        roleLine +
        (cfg?.boss_last_runs_away_at > Date.now()
          ? `${sp}   **Current Boss Runs Away** ⋮ <t:${Math.floor(cfg.boss_last_runs_away_at / 1000)}:R>\n`
          : '') +
        `\n${loopDivider(cfg)}`,
      accentColor: getEmbedColor(cfg),
    });
  }

  const unix = Math.floor((lock.runsAwayAt || Date.now()) / 1000);
  return v2Panel({
    title: spacedTitle(cfg, 'Boss-Lock Status', 'sword'),
    subtitle: spacedSubtitle(cfg, 'Locked (Server-Wide)'),
    body:
      `${alert}   **Status** ⋮ Active across the entire server\n` +
      chLine +
      roleLine +
      `${sp}   **Runs Away / Unlock** ⋮ <t:${unix}:R> (<t:${unix}:t>)\n` +
      `${sp}   **Reason** ⋮ ${lock.reason || DEFAULT_BOSS_REASON}\n` +
      `${sp}   **Activated by** ⋮ <@${lock.activatedBy}>\n\n` +
      `${loopDivider(cfg)}`,
    accentColor: COLOR_WARNING,
  });
}

module.exports = {
  DEFAULT_BOSS_REASON,
  getBossLockState,
  activateBossLock,
  disableBossLock,
  restoreBossLockTimers,
  handleOwOBossMessage,
  buildBossStatusPanel,
};
