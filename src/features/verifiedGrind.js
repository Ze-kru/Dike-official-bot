'use strict';

const { ChannelType, Routes } = require('discord.js');
const DB = require('../../db');
const { OWO_BOT_ID, COMPONENTS_V2_FLAG } = require('../constants');
const {
  nf, fmtDuration, getEmoji, stripMarkdownEmphasis, todayKey, reactWithCustomEmoji,
} = require('../utils');

const DEFAULT_GOOD_MIN = 50;
const DEFAULT_AVG_MIN = 35;
const REQUEST_TTL_MS = 45_000;
const RESPONSE_DEDUPE_LIMIT = 500;

const VERIFIED_LB_CMD_REGEX = /^\s*(?:w|owo)\s+(?:(?:my|top)\s+)?owo\s+l(?:\s+\d+)?\s*$/i;
const RECOGNISED_OWO_CMD_REGEX = /^(?:owo|uwu)$|^(?:owo|w)\s*(?:hunt|catch|h|battle|fight|b|pray|curse|daily|cookie|clover|slots?|cf|coinflip|bj|blackjack|sell|sac|sacrifice|zoo|inv|inventory|checklist|cl|quest|q|level|lvl|team|pets?|autohunt|ah|upgrade|upg|lootbox|lb|crate|wc|my)\b/i;

// channelId -> Array<{ id, guildId, channelId, userId, displayName, messageId, aliases, compactAliases, requestedAt, consumed, timer }>
const pendingLbRequests = new Map();
const processedResponseIds = new Set();

function verifiedGrindEnabled(guildId, cfg = null) {
  return (cfg || DB.getConfig(guildId))?.verified_grind_enabled !== false;
}

function clearGuildVerifiedRequests(guildId) {
  for (const [chId, list] of pendingLbRequests.entries()) {
    const keep = [];
    for (const r of list) {
      if (r.guildId === guildId) {
        r.consumed = true;
        if (r.timer) clearTimeout(r.timer);
      } else {
        keep.push(r);
      }
    }
    if (keep.length) pendingLbRequests.set(chId, keep);
    else pendingLbRequests.delete(chId);
  }
}

function unescapeMarkdown(raw) {
  return String(raw || '').replace(/\\([\\*_~`|>.#-])/g, '$1');
}

function normalizeIdentityText(raw) {
  return stripMarkdownEmphasis(unescapeMarkdown(raw))
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g, '')
    .replace(/^@+/, '')
    .trim()
    .toLowerCase();
}

function normalizeCompactIdentity(raw) {
  return normalizeIdentityText(raw).replace(/[^a-z0-9]/g, '');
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
  if (!message) return blocks;
  if (message.content) blocks.push(message.content);

  for (const emb of (message.embeds || [])) {
    const e = emb?.data || emb;
    const embParts = [];
    if (e.title) embParts.push(e.title);
    if (e.description) embParts.push(e.description);
    for (const f of (e.fields || [])) {
      if (f.name) embParts.push(f.name);
      if (f.value) embParts.push(f.value);
    }
    if (e.footer?.text) embParts.push(e.footer.text);
    if (embParts.length) blocks.push(embParts.join('\n'));
  }

  const walk = (comps) => {
    if (!Array.isArray(comps)) return;
    for (const raw of comps) {
      if (!raw) continue;
      let c = raw;
      if (raw.data && typeof raw.data === 'object') {
        c = raw.data;
      } else if (typeof raw.toJSON === 'function') {
        try { c = raw.toJSON(); } catch (_) { c = raw; }
      }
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
      // Also inspect raw.components if discord.js ActionRow holds child wrappers separately from .data
      if (c !== raw && Array.isArray(raw.components)) walk(raw.components);
    }
  };
  if (Array.isArray(message.components)) {
    walk(message.components);
  }

  return blocks;
}

function parseLocalOwoLeaderboard(message) {
  const blocks = collectMessageTextBlocks(message);
  if (!blocks.length) return null;

  const fullText = blocks.join('\n');
  const fullClean = stripMarkdownEmphasis(unescapeMarkdown(fullText)).replace(/`/g, '');
  if (/global\s+owo\s+leaderboard/i.test(fullClean)) return null;

  const isLocalLb = /local\s+owo\s+leaderboard/i.test(fullClean)
    || /leaderboard\s+for\s+the\s+number\s+of\s+times\s+you\s+said\s+owo\s+in\s+the\s+chat/i.test(fullClean);
  if (!isLocalLb) return null;

  const startIdx = fullClean.search(/your\s+current\s+stats/i);
  if (startIdx === -1) return null;
  let sliced = fullClean.slice(startIdx);
  const rankIdx = sliced.search(/\n\s*(?:#{1,3}\s*)?(?:🏆|<a?:[^>]+>)?\s*rankings\b/i);
  if (rankIdx !== -1) sliced = sliced.slice(0, rankIdx);

  const saidMatch = sliced.match(/owos?\s+said\s*:\s*([\d,]+)/i);
  if (!saidMatch) return null;

  const owosSaid = parseInt(saidMatch[1].replace(/,/g, ''), 10);
  if (!Number.isSafeInteger(owosSaid) || owosSaid < 0) return null;

  let userId = null;
  let usernameNorm = null;
  let compactUsername = null;
  const userMatch = sliced.match(/user\s*:\s*([^\r\n]+)/i);
  if (userMatch) {
    let rawUser = userMatch[1].trim();
    rawUser = rawUser.split(/\b(?:rank|owos?\s+said)\s*:/i)[0].trim();
    const idMatch = rawUser.match(/<@!?(\d+)>/);
    if (idMatch) {
      userId = idMatch[1];
    } else {
      usernameNorm = normalizeIdentityText(rawUser);
      compactUsername = normalizeCompactIdentity(rawUser);
    }
  }

  return {
    owosSaid,
    userId,
    usernameNorm,
    compactUsername,
  };
}

function buildUserAliases(message) {
  const aliases = new Set();
  const compactAliases = new Set();
  for (const val of [
    message.author?.username,
    message.author?.globalName,
    message.member?.displayName,
    message.member?.nickname,
  ]) {
    const norm = normalizeIdentityText(val);
    if (norm) aliases.add(norm);
    const comp = normalizeCompactIdentity(val);
    if (comp) compactAliases.add(comp);
  }
  return { aliases, compactAliases };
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
      `${est} | <@${userId}>\n\n` +
      `Want to track your actual registered OwOs?\n` +
      `Type \`w my owo l\` to start your grind section.\n\n` +
      `-# Remember to use it again when you want to record your progress!`,
    allowedMentions: { users: [userId] },
  }).catch(() => null);
}

async function handleVerifiedGrindUserMessage(message, cfg = null) {
  if (!message?.guild || message.author?.bot || message.system) return { isLbRequest: false };
  const guild = message.guild;
  const guildId = guild.id;
  const userId = message.author.id;
  cfg = cfg || DB.getConfig(guildId);
  if (!verifiedGrindEnabled(guildId, cfg)) return { isLbRequest: false };

  const now = message.createdTimestamp || Date.now();
  const periodKey = todayKey(now);

  if (isVerifiedLbRequest(message.content)) {
    // Replace any earlier unconsumed request by the same user in this channel cleanly
    const existingList = pruneChannelRequests(message.channel.id, now);
    for (const oldReq of existingList) {
      if (oldReq.userId === userId) {
        oldReq.consumed = true;
        if (oldReq.timer) {
          clearTimeout(oldReq.timer);
          oldReq.timer = null;
        }
      }
    }

    const { aliases, compactAliases } = buildUserAliases(message);
    const displayName = message.member?.displayName || message.author?.globalName || message.author?.username || 'Player';
    const req = {
      id: `${message.id}_${now}`,
      guildId,
      channelId: message.channel.id,
      userId,
      displayName,
      messageId: message.id,
      aliases,
      compactAliases,
      requestedAt: now,
      consumed: false,
      timer: null,
    };

    req.timer = setTimeout(() => {
      if (req.consumed) return;
      req.consumed = true;
      pruneChannelRequests(req.channelId, Date.now());
      const latestCfg = DB.getConfig(req.guildId);
      if (!verifiedGrindEnabled(req.guildId, latestCfg)) return;
      if (!canSendVerifiedReminder(message.channel, latestCfg)) return;
      const warnIcon = getEmoji(latestCfg, 'warn') || '⚠️';
      message.reply({
        content:
          `${warnIcon} **Could not read leaderboard response** *(${req.displayName})*\n\n` +
          `I couldn't read OwO's **Local OwO Leaderboard** response.\n\n` +
          `-# Your current baseline was kept untouched — please try \`w my owo l\` again.`,
        allowedMentions: { parse: [], repliedUser: false },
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
  const interUserId = message.interaction?.user?.id || message.interactionMetadata?.user?.id || null;
  const effectiveUserId = parsed.userId || interUserId;

  if (refId) {
    for (let i = list.length - 1; i >= 0; i--) {
      const req = list[i];
      if (req.consumed || req.messageId !== refId) continue;
      if (effectiveUserId && req.userId !== effectiveUserId) return null;
      return req;
    }
  }

  if (effectiveUserId) {
    for (let i = list.length - 1; i >= 0; i--) {
      const req = list[i];
      if (!req.consumed && req.userId === effectiveUserId) return req;
    }
    return null;
  }

  if (parsed.usernameNorm) {
    for (let i = list.length - 1; i >= 0; i--) {
      const req = list[i];
      if (!req.consumed && req.aliases.has(parsed.usernameNorm)) return req;
    }
    if (parsed.compactUsername) {
      for (let i = list.length - 1; i >= 0; i--) {
        const req = list[i];
        if (!req.consumed && req.compactAliases?.has(parsed.compactUsername)) return req;
      }
    }
    return null;
  }

  const unconsumed = list.filter(r => !r.consumed);
  if (unconsumed.length === 1) return unconsumed[0];

  return null;
}

async function handleVerifiedGrindBotMessage(message, cfg = null) {
  if (!message?.guild || !message.author?.bot || message.author.id !== OWO_BOT_ID) return false;
  cfg = cfg || DB.getConfig(message.guild.id);
  if (!verifiedGrindEnabled(message.guild.id, cfg)) return false;
  if (processedResponseIds.has(message.id)) return true;

  const list = pruneChannelRequests(message.channel.id, Date.now());
  if (!list.length) return false;

  const full = message.partial ? await message.fetch().catch(() => null) : message;
  if (!full) return false;

  let parsed = parseLocalOwoLeaderboard(full);
  if (!parsed) {
    const hasV2Flag = ((full.flags?.bitfield ?? 0) & COMPONENTS_V2_FLAG) !== 0;
    if (hasV2Flag || full.components?.length || (!full.embeds?.length && !full.content)) {
      const rawMsg = await full.client.rest.get(Routes.channelMessage(full.channel.id, full.id)).catch(() => null);
      if (rawMsg) parsed = parseLocalOwoLeaderboard(rawMsg);
    }
  }
  if (!parsed) {
    console.warn(`[VerifiedGrind] Unparsed OwO response ${full.id} in ch=${full.channel.id} (pending=${list.length}, flags=${full.flags?.bitfield ?? 0})`);
    return false;
  }

  const req = matchPendingRequest(full, parsed);
  if (!req || req.consumed) {
    console.warn(`[VerifiedGrind] Unmatched Local LB ${full.id} in ch=${full.channel.id}: userId=${parsed.userId || 'none'} userNorm=${parsed.usernameNorm || 'none'} pending=${list.map(r => `${r.userId}:${[...r.aliases].join('/')}`).join(',')}`);
    return false;
  }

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

  // React on OwO's Local OwO Leaderboard message so players see progress is being tracked
  void reactWithCustomEmoji(full, cfg, 'estimate', '📊').catch(() => {});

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
      const payload = {
        content:
          `${estIcon} **Verified Grind Section Started** *(${req.displayName})*\n\n` +
          `• **Baseline:** **${nf(owosSaid)}** registered OwOs\n\n` +
          `-# Type \`w my owo l\` again when you want to record your progress.`,
        allowedMentions: { parse: [], repliedUser: false },
      };
      await full.reply(payload).catch(() =>
        full.channel.send({ ...payload, reply: { messageReference: full.id, failIfNotExists: false } }).catch(() => {})
      );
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
      const payload = {
        content:
          `${badIcon} **Verified Grind Reset** *(${req.displayName})*\n\n` +
          `Registered OwOs dropped from **${nf(existing.startValue)}** to **${nf(owosSaid)}**.\n` +
          `Skipped negative section and reset baseline to **${nf(owosSaid)}**.`,
        allowedMentions: { parse: [], repliedUser: false },
      };
      await full.reply(payload).catch(() =>
        full.channel.send({ ...payload, reply: { messageReference: full.id, failIfNotExists: false } }).catch(() => {})
      );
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
    const payload = {
      content:
        `${meta.emoji} **Section Recorded — ${meta.label}** *(${req.displayName})*\n\n` +
        `• **Registered:** **+${nf(registered)}** OwOs *(${nf(existing.startValue)} → ${nf(owosSaid)})*\n` +
        `• **Duration:** **${durStr}** · **10m Pace:** **${ratePer10m.toFixed(1)}** ${estIcon}\n\n` +
        `-# Baseline updated to **${nf(owosSaid)}** for your next section.`,
      allowedMentions: { parse: [], repliedUser: false },
    };
    await full.reply(payload).catch(() =>
      full.channel.send({ ...payload, reply: { messageReference: full.id, failIfNotExists: false } }).catch(() => {})
    );
  }

  return true;
}

module.exports = {
  DEFAULT_GOOD_MIN,
  DEFAULT_AVG_MIN,
  verifiedGrindEnabled,
  clearGuildVerifiedRequests,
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
