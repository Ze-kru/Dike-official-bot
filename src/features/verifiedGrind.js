'use strict';

const { ChannelType } = require('discord.js');
const DB = require('../../db');
const { OWO_BOT_ID } = require('../constants');
const {
  nf, fmtDuration, getEmoji, stripMarkdownEmphasis, todayKey,
} = require('../utils');

const DEFAULT_GOOD_MIN = 50;
const DEFAULT_AVG_MIN = 35;
const REQUEST_TTL_MS = 35_000;
const RESPONSE_DEDUPE_LIMIT = 500;

const VERIFIED_LB_CMD_REGEX = /^\s*w\s+my\s+owo\s+l\s*$/i;
const RECOGNISED_OWO_CMD_REGEX = /^(?:owo|uwu)$|^(?:owo|w)\s*(?:hunt|catch|h|battle|fight|b|pray|curse|daily|cookie|clover|slots?|cf|coinflip|bj|blackjack|sell|sac|sacrifice|zoo|inv|inventory|checklist|cl|quest|q|level|lvl|team|pets?|autohunt|ah|upgrade|upg|lootbox|lb|crate|wc|my)\b/i;

// channelId -> Array<{ id, guildId, channelId, userId, messageId, aliases, requestedAt, consumed, timer }>
const pendingLbRequests = new Map();
const processedResponseIds = new Set();

function normalizeIdentityText(raw) {
  return stripMarkdownEmphasis(String(raw || ''))
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g, '')
    .replace(/^@+/, '')
    .trim()
    .toLowerCase();
}

function getVerifiedGrindBands(cfg) {
  const goodMin = Number.isFinite(Number(cfg?.verified_grind_good_min)) && Number(cfg.verified_grind_good_min) > 0
    ? Number(cfg.verified_grind_good_min)
    : DEFAULT_GOOD_MIN;
  const avgMinRaw = Number.isFinite(Number(cfg?.verified_grind_avg_min)) && Number(cfg.verified_grind_avg_min) >= 0
    ? Number(cfg.verified_grind_avg_min)
    : DEFAULT_AVG_MIN;
  const avgMin = Math.min(avgMinRaw, goodMin);
  return { goodMin, avgMin };
}

function classifyVerifiedRate(ratePer10m, cfg = null) {
  const { goodMin, avgMin } = getVerifiedGrindBands(cfg);
  if (ratePer10m >= goodMin) return 'good';
  if (ratePer10m >= avgMin) return 'avg';
  return 'bad';
}

function qualityMeta(quality, cfg = null) {
  if (quality === 'good') {
    return { key: 'good', label: 'Good', emoji: getEmoji(cfg, 'sectionGood') || '🟢' };
  }
  if (quality === 'avg') {
    return { key: 'avg', label: 'Average', emoji: getEmoji(cfg, 'sectionAvg') || '🟡' };
  }
  return { key: 'bad', label: 'Bad', emoji: getEmoji(cfg, 'sectionBad') || '🔴' };
}

function isAllowedVerifiedDestination(channel, cfg) {
  if (!channel || !cfg) return false;
  const allowedChannels = Array.isArray(cfg.verified_grind_channel_ids) ? cfg.verified_grind_channel_ids : [];
  const allowedCategories = Array.isArray(cfg.verified_grind_category_ids) ? cfg.verified_grind_category_ids : [];
  if (!allowedChannels.length && !allowedCategories.length) return false;

  if (allowedChannels.includes(channel.id)) return true;
  if (channel.parentId && allowedChannels.includes(channel.parentId)) return true;

  const isThread = typeof channel.isThread === 'function'
    ? channel.isThread()
    : [ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread].includes(channel.type);
  const categoryId = isThread
    ? (channel.parent?.parentId || null)
    : (channel.parentId || null);

  return Boolean(categoryId && allowedCategories.includes(categoryId));
}

function areGrindWarningsEnabled(cfg) {
  return cfg?.grind_alert_enabled !== false;
}

function canSendVerifiedReminder(channel, cfg) {
  return areGrindWarningsEnabled(cfg) && isAllowedVerifiedDestination(channel, cfg);
}

function isVerifiedLbRequest(content) {
  return VERIFIED_LB_CMD_REGEX.test(String(content || ''));
}

function isRecognisedOwoCommand(content) {
  return RECOGNISED_OWO_CMD_REGEX.test(String(content || '').trim());
}

function collectMessageTextBlocks(message) {
  const blocks = [];
  if (message.content) blocks.push(message.content);

  for (const emb of (message.embeds || [])) {
    const embParts = [];
    if (emb.title) embParts.push(emb.title);
    if (emb.description) embParts.push(emb.description);
    for (const f of (emb.fields || [])) {
      if (f.name) embParts.push(f.name);
      if (f.value) embParts.push(f.value);
    }
    if (emb.footer?.text) embParts.push(emb.footer.text);
    if (embParts.length) blocks.push(embParts.join('\n'));
  }

  const walk = (comps) => {
    if (!Array.isArray(comps)) return;
    for (const c of comps) {
      if (!c) continue;
      if (typeof c.content === 'string') blocks.push(c.content);
      if (typeof c.label === 'string') blocks.push(c.label);
      if (typeof c.placeholder === 'string') blocks.push(c.placeholder);
      if (Array.isArray(c.options)) {
        for (const opt of c.options) {
          if (opt?.default && opt?.label) blocks.push(opt.label);
        }
      }
      if (c.accessory) walk([c.accessory]);
      if (Array.isArray(c.components)) walk(c.components);
    }
  };
  if (Array.isArray(message.components)) {
    walk(message.components.map(c => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
  }

  return blocks;
}

function parseLocalOwoLeaderboard(message) {
  const blocks = collectMessageTextBlocks(message);
  if (!blocks.length) return null;

  const fullText = blocks.join('\n');
  if (!/local\s+owo\s+leaderboard/i.test(fullText)) return null;

  const startIdx = fullText.search(/your\s+current\s+stats/i);
  if (startIdx === -1) return null;
  let sliced = fullText.slice(startIdx);
  const rankIdx = sliced.search(/\n\s*(?:🏆|<a?:[^>]+>)?\s*rankings\b/i);
  if (rankIdx !== -1) sliced = sliced.slice(0, rankIdx);

  const clean = stripMarkdownEmphasis(sliced).replace(/`/g, '');
  const saidMatch = clean.match(/owos?\s+said\s*:\s*([\d,]+)/i);
  if (!saidMatch) return null;

  const owosSaid = parseInt(saidMatch[1].replace(/,/g, ''), 10);
  if (!Number.isSafeInteger(owosSaid) || owosSaid < 0) return null;

  let userId = null;
  let usernameNorm = null;
  const userMatch = sliced.match(/user\s*:\s*([^\r\n]+)/i);
  if (userMatch) {
    const rawUser = userMatch[1].trim();
    const idMatch = rawUser.match(/<@!?(\d+)>/);
    if (idMatch) {
      userId = idMatch[1];
    } else {
      usernameNorm = normalizeIdentityText(rawUser);
    }
  }

  return {
    owosSaid,
    userId,
    usernameNorm,
  };
}

function buildUserAliases(message) {
  const aliases = new Set();
  for (const val of [
    message.author?.username,
    message.author?.globalName,
    message.member?.displayName,
    message.member?.nickname,
  ]) {
    const norm = normalizeIdentityText(val);
    if (norm) aliases.add(norm);
  }
  return aliases;
}

function pruneChannelRequests(channelId, now = Date.now()) {
  const list = pendingLbRequests.get(channelId);
  if (!list?.length) return [];
  const alive = list.filter(r => !r.consumed && (now - r.requestedAt) <= REQUEST_TTL_MS);
  if (alive.length) pendingLbRequests.set(channelId, alive);
  else pendingLbRequests.delete(channelId);
  return alive;
}

async function sendStartReminder(channel, userId, guildId, periodKey) {
  DB.saveVerifiedGrindReminderState(guildId, userId, {
    lastRemindedPeriod: periodKey,
    pendingPeriod: null,
  });
  const cfg = DB.getConfig(guildId);
  const est = getEmoji(cfg, 'estimate') || '📊';
  return channel.send({
    content:
      `${est} | <@${userId}>, want to track your actual registered OwOs? ` +
      `Type \`w my owo l\` to start your grind section. Remember to use it again when you want to record your progress!`,
    allowedMentions: { users: [userId] },
  }).catch(() => null);
}

async function handleVerifiedGrindUserMessage(message, cfg = null) {
  if (!message?.guild || message.author?.bot || message.system) return { isLbRequest: false };
  const guild = message.guild;
  const guildId = guild.id;
  const userId = message.author.id;
  cfg = cfg || DB.getConfig(guildId);

  const now = message.createdTimestamp || Date.now();
  const periodKey = todayKey(now);

  if (isVerifiedLbRequest(message.content)) {
    const aliases = buildUserAliases(message);
    const req = {
      id: `${message.id}_${now}`,
      guildId,
      channelId: message.channel.id,
      userId,
      messageId: message.id,
      aliases,
      requestedAt: now,
      consumed: false,
      timer: null,
    };

    req.timer = setTimeout(() => {
      if (req.consumed) return;
      req.consumed = true;
      pruneChannelRequests(req.channelId, Date.now());
      const latestCfg = DB.getConfig(req.guildId);
      if (!canSendVerifiedReminder(message.channel, latestCfg)) return;
      const warnIcon = getEmoji(latestCfg, 'warn') || '⚠️';
      message.channel.send({
        content: `${warnIcon} | <@${req.userId}>, I couldn't read OwO's **Local OwO Leaderboard** response. Your current baseline wasn't changed — please type \`w my owo l\` again.`,
        allowedMentions: { users: [req.userId] },
      }).catch(() => {});
    }, REQUEST_TTL_MS);
    req.timer.unref?.();

    const list = pruneChannelRequests(message.channel.id, now);
    list.push(req);
    pendingLbRequests.set(message.channel.id, list);

    // Clear pending start reminder if user already ran `w my owo l` in this period
    const remState = DB.getVerifiedGrindReminderState(guildId, userId);
    if (remState.pendingPeriod === periodKey) {
      DB.saveVerifiedGrindReminderState(guildId, userId, {
        lastRemindedPeriod: periodKey,
        pendingPeriod: null,
      });
    }

    return { isLbRequest: true };
  }

  const baseline = DB.getVerifiedGrindBaseline(guildId, userId);
  const hasCurrentBaseline = Boolean(baseline && baseline.periodKey === periodKey);
  const remState = DB.getVerifiedGrindReminderState(guildId, userId);
  const alreadyRemindedThisPeriod = remState.lastRemindedPeriod === periodKey;

  if (remState.pendingPeriod === periodKey && !hasCurrentBaseline && !alreadyRemindedThisPeriod) {
    if (canSendVerifiedReminder(message.channel, cfg)) {
      await sendStartReminder(message.channel, userId, guildId, periodKey);
    }
    return { isLbRequest: false };
  }

  if (!hasCurrentBaseline && !alreadyRemindedThisPeriod && remState.pendingPeriod !== periodKey
      && isRecognisedOwoCommand(message.content)) {
    if (canSendVerifiedReminder(message.channel, cfg)) {
      await sendStartReminder(message.channel, userId, guildId, periodKey);
    } else {
      DB.saveVerifiedGrindReminderState(guildId, userId, { pendingPeriod: periodKey });
    }
  }

  return { isLbRequest: false };
}

function matchPendingRequest(message, parsed) {
  const list = pruneChannelRequests(message.channel.id, Date.now());
  if (!list.length) return null;

  const refId = message.reference?.messageId || null;
  if (refId) {
    for (let i = list.length - 1; i >= 0; i--) {
      const req = list[i];
      if (req.consumed || req.messageId !== refId) continue;
      if (parsed.userId && req.userId !== parsed.userId) return null;
      if (parsed.usernameNorm && !req.aliases.has(parsed.usernameNorm)) return null;
      return req;
    }
  }

  if (parsed.userId) {
    for (let i = list.length - 1; i >= 0; i--) {
      const req = list[i];
      if (!req.consumed && req.userId === parsed.userId) return req;
    }
    return null;
  }

  if (parsed.usernameNorm) {
    for (let i = list.length - 1; i >= 0; i--) {
      const req = list[i];
      if (!req.consumed && req.aliases.has(parsed.usernameNorm)) return req;
    }
    return null;
  }

  return null;
}

async function handleVerifiedGrindBotMessage(message, cfg = null) {
  if (!message?.guild || !message.author?.bot || message.author.id !== OWO_BOT_ID) return false;
  if (processedResponseIds.has(message.id)) return true;

  const list = pruneChannelRequests(message.channel.id, Date.now());
  if (!list.length) return false;

  const full = message.partial ? await message.fetch().catch(() => null) : message;
  if (!full) return false;

  const parsed = parseLocalOwoLeaderboard(full);
  if (!parsed) return false;

  const req = matchPendingRequest(full, parsed);
  if (!req || req.consumed) return false;

  // Claim atomically before any awaits so concurrent events never double-process.
  req.consumed = true;
  if (req.timer) {
    clearTimeout(req.timer);
    req.timer = null;
  }
  pruneChannelRequests(full.channel.id, Date.now());

  processedResponseIds.add(full.id);
  if (processedResponseIds.size > RESPONSE_DEDUPE_LIMIT) {
    processedResponseIds.delete(processedResponseIds.values().next().value);
  }

  const guildId = full.guild.id;
  cfg = cfg || DB.getConfig(guildId);
  const now = full.createdTimestamp || Date.now();
  const periodKey = todayKey(now);
  const owosSaid = parsed.owosSaid;
  const estIcon = getEmoji(cfg, 'estimate') || '📊';

  const existing = DB.getVerifiedGrindBaseline(guildId, req.userId);
  const hasSamePeriod = Boolean(existing && existing.periodKey === periodKey);

  // Mark user reminded for this period so no redundant start reminder fires afterward.
  DB.saveVerifiedGrindReminderState(guildId, req.userId, {
    lastRemindedPeriod: periodKey,
    pendingPeriod: null,
  });

  if (!hasSamePeriod) {
    DB.setVerifiedGrindBaseline(guildId, req.userId, {
      guildId,
      userId: req.userId,
      startValue: owosSaid,
      timestamp: now,
      channelId: full.channel.id,
      periodKey,
    });
    if (canSendVerifiedReminder(full.channel, cfg)) {
      await full.channel.send({
        content:
          `${estIcon} | <@${req.userId}>, **Verified Grind Section Started!**\n` +
          `• **Baseline:** **${nf(owosSaid)}** registered OwOs\n` +
          `-# Type \`w my owo l\` again when you want to record your progress.`,
        allowedMentions: { users: [req.userId] },
      }).catch(() => {});
    }
    return true;
  }

  if (owosSaid < existing.startValue) {
    console.warn(`[VerifiedGrind] Lower OwOs Said detected in ${guildId} for ${req.userId}: ${existing.startValue} -> ${owosSaid}. Establishing fresh baseline.`);
    DB.setVerifiedGrindBaseline(guildId, req.userId, {
      guildId,
      userId: req.userId,
      startValue: owosSaid,
      timestamp: now,
      channelId: full.channel.id,
      periodKey,
    });
    if (canSendVerifiedReminder(full.channel, cfg)) {
      const badIcon = getEmoji(cfg, 'sectionBad') || '🔴';
      await full.channel.send({
        content:
          `${badIcon} | <@${req.userId}>, registered OwOs dropped from **${nf(existing.startValue)}** to **${nf(owosSaid)}** — ` +
          `skipped negative section and reset your baseline to **${nf(owosSaid)}**.`,
        allowedMentions: { users: [req.userId] },
      }).catch(() => {});
    }
    return true;
  }

  const registered = owosSaid - existing.startValue;
  const durationMs = Math.max(0, now - existing.timestamp);
  const elapsedMinutes = Math.max(durationMs, 1000) / 60_000;
  const ratePer10m = Math.round(((registered / elapsedMinutes) * 10) * 10) / 10;
  const quality = classifyVerifiedRate(ratePer10m, cfg);
  const meta = qualityMeta(quality, cfg);

  DB.addVerifiedGrindSection({
    guildId,
    userId: req.userId,
    startValue: existing.startValue,
    endValue: owosSaid,
    registered,
    startAt: existing.timestamp,
    endAt: now,
    durationMs,
    ratePer10m,
    quality,
    periodKey,
  });

  // Roll ending snapshot directly into the next starting baseline.
  DB.setVerifiedGrindBaseline(guildId, req.userId, {
    guildId,
    userId: req.userId,
    startValue: owosSaid,
    timestamp: now,
    channelId: full.channel.id,
    periodKey,
  });

  if (canSendVerifiedReminder(full.channel, cfg)) {
    const durStr = fmtDuration(Math.max(durationMs, 1000));
    await full.channel.send({
      content:
        `${meta.emoji} | <@${req.userId}>, **Section Recorded — ${meta.label}!**\n` +
        `• **Registered:** **+${nf(registered)}** OwOs *(${nf(existing.startValue)} → ${nf(owosSaid)})*\n` +
        `• **Duration:** **${durStr}** · **10m Pace:** **${ratePer10m.toFixed(1)}** ${estIcon}\n` +
        `-# Baseline updated to **${nf(owosSaid)}** for your next section.`,
      allowedMentions: { users: [req.userId] },
    }).catch(() => {});
  }

  return true;
}

module.exports = {
  DEFAULT_GOOD_MIN,
  DEFAULT_AVG_MIN,
  getVerifiedGrindBands,
  classifyVerifiedRate,
  qualityMeta,
  isAllowedVerifiedDestination,
  areGrindWarningsEnabled,
  canSendVerifiedReminder,
  isVerifiedLbRequest,
  isRecognisedOwoCommand,
  parseLocalOwoLeaderboard,
  handleVerifiedGrindUserMessage,
  handleVerifiedGrindBotMessage,
};
