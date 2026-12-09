'use strict';

const crypto = require('node:crypto');
const {
  ChannelType, PermissionFlagsBits: P,
  LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, UserSelectMenuBuilder,
} = require('discord.js');
const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_DANGER, COLOR_WARNING } = require('../constants');
const {
  getEmoji, getStyleEmoji, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider, formatHexColor, isOwner, isOwnerOrAdmin,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Panel, v2Notice, v2Payload, sendV2, replyV2,
} = require('../v2');

const DAY = 86_400_000;
const HOUR = 3_600_000;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
const PERMANENT_MS = -1;
const MAX_DURATION = 3650 * DAY;
const EDIT_COOLDOWN_MS = 7 * DAY;
const BOOST_GRACE_MS = 7 * DAY;
const KINDS = ['channel', 'role'];

function isPermanentMs(ms) {
  return Number(ms) === PERMANENT_MS;
}

function hasPrivateTime(ms) {
  return isPermanentMs(ms) || Number(ms) > 0;
}

function isExpiryActive(expiresAt, now = Date.now()) {
  return isPermanentMs(expiresAt) || Number(expiresAt) > now;
}

function addDurationMs(base, delta) {
  if (isPermanentMs(base) || isPermanentMs(delta)) return PERMANENT_MS;
  return Math.max(0, (Number(base) || 0) + (Number(delta) || 0));
}

const NAMED_COLORS = Object.freeze({
  black: 0x000001, white: 0xffffff, red: 0xff0000, green: 0x008000, blue: 0x0000ff,
  yellow: 0xffff00, orange: 0xffa500, purple: 0x800080, pink: 0xffc0cb, gray: 0x808080,
  grey: 0x808080, brown: 0xa52a2a, cyan: 0x00ffff, aqua: 0x00ffff, magenta: 0xff00ff,
  fuchsia: 0xff00ff, navy: 0x000080, teal: 0x008080, lime: 0x00ff00, gold: 0xffd700,
  coral: 0xff7f50, indigo: 0x4b0082, violet: 0xee82ee, turquoise: 0x40e0d0, beige: 0xf5f5dc,
  lavender: 0xe6e6fa, maroon: 0x800000, olive: 0x808000, silver: 0xc0c0c0,
  darkblue: 0x00008b, lightblue: 0xadd8e6, skyblue: 0x87ceeb,
  darkgreen: 0x006400, lightgreen: 0x90ee90, darkred: 0x8b0000,
  hotpink: 0xff69b4, mint: 0x98ff98, seagreen: 0x2e8b57,
});

const memberLocks = new Map();
const revokeConfirmations = new Map(); // token -> { guildId, actorId, targetId, expiresAt }
const pendingPreviews = new Map();     // token -> { guildId, userId, kind, action, revision, input, sourceChannelId, sourceMessageId, expiresAt }
let sweeperTimer = null;

function parsePrivateDuration(value, allowZero = false) {
  const raw = String(value || '').trim().toLowerCase();
  if (/^(perm|permanent|forever|inf|infinity)$/.test(raw)) return PERMANENT_MS;
  if (allowZero && /^(off|none|0|0[hdwm])$/.test(raw)) return 0;
  const match = /^(\d+)\s*(h|d|w|m)$/i.exec(raw);
  if (!match) throw new Error('Use a duration like `7d`, `3w`, `1m`, `6m`, `permanent`' + (allowZero ? ', or `off`.' : ' (1m = 30 days).'));
  const mult = { h: HOUR, d: DAY, w: WEEK, m: MONTH }[match[2].toLowerCase()];
  const amount = Number(match[1]) * mult;
  if (!Number.isSafeInteger(amount)) throw new Error('Duration is too large.');
  if (amount < (allowZero ? 0 : 1)) throw new Error('Duration must be positive.');
  if (amount > MAX_DURATION) throw new Error('Duration cannot exceed 3650 days (use `permanent`).');
  return amount;
}

function formatPrivateDuration(ms, fallback = '0 days') {
  if (isPermanentMs(ms)) return 'Permanent';
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const months = Math.floor(days / 30);
  const remDays = days % 30;
  if (months) {
    return [
      `${months} ${months === 1 ? 'month' : 'months'}`,
      remDays ? `${remDays} ${remDays === 1 ? 'day' : 'days'}` : '',
      hours ? `${hours} ${hours === 1 ? 'hour' : 'hours'}` : '',
    ].filter(Boolean).join(' ');
  }
  return [
    days ? `${days} ${days === 1 ? 'day' : 'days'}` : '',
    hours ? `${hours} ${hours === 1 ? 'hour' : 'hours'}` : '',
  ].filter(Boolean).join(' ') || fallback;
}

function parseRoleColorInput(value) {
  if (typeof value === 'number' && Number.isInteger(value)) {
    if (value === 0) throw new Error('Discord reserves `#000000`. Use `000001` for near-black.');
    if (value >= 1 && value <= 0xFFFFFF) return value;
  }
  const cleaned = String(value || '')
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .trim()
    .replace(/^(?:#|0x)/i, '');
  const key = cleaned.toLowerCase().replace(/[\s_-]+/g, '');
  if (Object.hasOwn(NAMED_COLORS, key)) return NAMED_COLORS[key];

  let hex = cleaned;
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    hex = hex.split('').map(ch => ch + ch).join('');
  }
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    throw new Error('Enter a color name (e.g. `black`, `white`, `gold`) or hex code with `#` (e.g. `#FFAA00`).');
  }
  if (hex.toUpperCase() === '000000') {
    throw new Error('Discord reserves `#000000`. Use `#000001` for near-black.');
  }
  return parseInt(hex, 16);
}

const HOLOGRAPHIC_STYLE_COLORS = Object.freeze({
  primaryColor: 11_127_295,
  secondaryColor: 16_759_788,
  tertiaryColor: 16_761_760,
});

function validatePrivateInput(kind, input) {
  if (kind === 'channel') {
    const name = String(input.name || '').trim();
    if (!name || name.length > 100 || /[\r\n]/.test(name)) {
      throw new Error('Channel name must be 1–100 characters without line breaks.');
    }
    if (!['private', 'public'].includes(input.visibility) || typeof input.reactions !== 'boolean') {
      throw new Error('Choose channel visibility and reaction access.');
    }
    const friends = [...new Set((input.friends || []).map(String))].filter(id => /^\d{17,20}$/.test(id));
    if (friends.length > 3) throw new Error('Select up to 3 friends only.');
    return { name, visibility: input.visibility, reactions: input.visibility === 'public' && input.reactions, friends };
  }

  const name = String(input.name || '').trim();
  if (!name || name.length > 100 || /[\r\n]/.test(name)) {
    throw new Error('Role name must be 1–100 characters without line breaks.');
  }

  const colorMode = ['solid', 'gradient', 'holographic'].includes(input.colorMode) ? input.colorMode : 'solid';
  if (colorMode === 'holographic') {
    return {
      name,
      colorMode: 'holographic',
      left: HOLOGRAPHIC_STYLE_COLORS.primaryColor,
      right: HOLOGRAPHIC_STYLE_COLORS.secondaryColor,
    };
  }

  if (input.left === undefined || input.left === null || (typeof input.left === 'string' && !input.left.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '').trim())) {
    throw new Error('Enter a **Color** (color name or hex code with `#`, e.g. `#FFAA00`).');
  }
  const left = parseRoleColorInput(input.left);

  if (colorMode === 'solid') {
    return { name, colorMode: 'solid', left, right: left };
  }

  if (input.right === undefined || input.right === null || (typeof input.right === 'string' && !input.right.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '').trim())) {
    throw new Error('Gradient roles need both **Left** and **Right** hex colors with `#` (e.g. `#57F287` & `#FEE75C`).');
  }
  const right = parseRoleColorInput(input.right);
  return { name, colorMode: 'gradient', left, right };
}

function editCooldownMessage(state, now = Date.now()) {
  const availableAt = (state.editAt || 0) + EDIT_COOLDOWN_MS;
  const remaining = Math.max(0, availableAt - now);
  return `You can edit again in **${formatPrivateDuration(remaining, 'under an hour')}** (<t:${Math.ceil(availableAt / 1000)}:R>).`;
}

async function withMemberLock(guildId, userId, fn) {
  const key = `${guildId}:${userId}`;
  const prev = memberLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  memberLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (memberLocks.get(key) === next) memberLocks.delete(key);
  }
}

function channelTopic(resource, graceUntil = null) {
  const start = Math.floor(resource.startedAt / 1000);
  if (resource.boostBound && graceUntil && graceUntil > Date.now()) {
    const gEnd = Math.floor(graceUntil / 1000);
    return `Dike:${resource.token} · Boost Grace (7d) · Re-boost 2x before <t:${gEnd}:R>`;
  }
  if (isPermanentMs(resource.expiresAt)) {
    return `Dike:${resource.token} · Permanent Perk · Start <t:${start}:R>`;
  }
  if (resource.boostBound && resource.expiresAt && resource.expiresAt > Date.now()) {
    const end = Math.floor(resource.expiresAt / 1000);
    return `Dike:${resource.token} · Boost + Donor perk · Start <t:${start}:R> · Donor ends <t:${end}:R>`;
  }
  if (resource.boostBound) {
    return `Dike:${resource.token} · Server Booster perk · Start <t:${start}:R> · Active while boosting (2x)`;
  }
  const end = Math.floor(resource.expiresAt / 1000);
  return `Dike:${resource.token} · Private reward · Start <t:${start}:R> · End <t:${end}:R>`;
}

function formatExpiryLabel(resource, graceUntil = null) {
  if (!resource) return 'Expired';
  if (isPermanentMs(resource.expiresAt)) return '**Permanent** *(Never expires)*';
  if (resource.boostBound && graceUntil && graceUntil > Date.now()) {
    return `Grace Period ends <t:${Math.ceil(graceUntil / 1000)}:R> *(re-boost 2x to keep)*`;
  }
  if (resource.boostBound && (!resource.expiresAt || resource.expiresAt <= Date.now())) {
    return 'While Boosting';
  }
  if (resource.boostBound && resource.expiresAt > Date.now()) {
    return `While Boosting *(donor time ends <t:${Math.ceil(resource.expiresAt / 1000)}:R>)*`;
  }
  return `<t:${Math.ceil(resource.expiresAt / 1000)}:R> (<t:${Math.ceil(resource.expiresAt / 1000)}:F>)`;
}

function buildChannelOverwrites(guild, userId, input, botId) {
  const read = P.ViewChannel | P.ReadMessageHistory;
  const write = P.SendMessages | P.SendMessagesInThreads | P.CreatePublicThreads | P.CreatePrivateThreads;
  const friends = [...new Set(input.friends || [])]
    .filter(id => id !== userId && id !== guild.id && id !== botId)
    .map(id => ({
      id,
      allow: read | P.SendMessages | P.AddReactions | P.AttachFiles | P.EmbedLinks,
      deny: write & ~P.SendMessages,
    }));

  return [
    {
      id: guild.id,
      allow: input.visibility === 'public' ? read | (input.reactions ? P.AddReactions : 0n) : 0n,
      deny: write | (input.visibility === 'private' ? P.ViewChannel : 0n) | (!input.reactions ? P.AddReactions : 0n),
    },
    { id: userId, allow: read | P.SendMessages | P.AddReactions | P.AttachFiles | P.EmbedLinks, deny: write & ~P.SendMessages },
    ...friends,
    { id: botId, allow: read | P.SendMessages | P.ManageChannels | P.ManageMessages | P.AddReactions },
  ];
}

async function ensureEnhancedRoleColors(guild, colorMode) {
  if (colorMode !== 'gradient' && colorMode !== 'holographic') return true;
  const latest = await guild.fetch().catch(() => guild);
  const enhanced = Boolean(latest?.features?.includes?.('ENHANCED_ROLE_COLORS'));
  if (!enhanced) {
    throw new Error(
      `This server does not have enough Server Boosts (**Enhanced Role Colors** is not enabled).\n` +
      `Please **boost the server** to unlock **${colorMode === 'holographic' ? 'Holographic' : 'Gradient'}** role colors, or select **Solid (Single color)** instead!`
    );
  }
  return true;
}

async function roleColorsForGuild(guild, colorMode, left, right) {
  if (colorMode === 'holographic') {
    await ensureEnhancedRoleColors(guild, 'holographic');
    return { ...HOLOGRAPHIC_STYLE_COLORS };
  }
  if (colorMode === 'gradient') {
    await ensureEnhancedRoleColors(guild, 'gradient');
    return {
      primaryColor: left,
      secondaryColor: right,
      tertiaryColor: null,
    };
  }
  return {
    primaryColor: left,
    secondaryColor: null,
    tertiaryColor: null,
  };
}

async function sendPrivateLog(guild, title, body, color = null) {
  const settings = DB.getPrivateSettings(guild.id);
  if (!settings.logId) return;
  const ch = guild.channels.cache.get(settings.logId)
    || await guild.channels.fetch(settings.logId).catch(() => null);
  if (!ch || !ch.isTextBased?.()) return;
  const cfg = DB.getConfig(guild.id);
  await sendV2(ch, v2Panel({
    title: spacedTitle(cfg, title, 'crown'),
    body,
    footer: `Private Rewards · ${guild.name}`,
    accentColor: color ?? getEmbedColor(cfg),
  }), { allowedMentions: { parse: [] }, guildId: guild.id });
}

async function notifyPrivateGrant(guild, userId, items, { skipChannel = false, skipDm = false } = {}) {
  const settings = DB.getPrivateSettings(guild.id);
  const cfg = DB.getConfig(guild.id);
  const mailboxItems = items.filter(x => x.delivery === 'mailbox');

  if (!skipChannel && mailboxItems.length && settings.noticeChannelId) {
    const ch = guild.channels.cache.get(settings.noticeChannelId)
      || await guild.channels.fetch(settings.noticeChannelId).catch(() => null);
    if (ch?.isTextBased?.()) {
      const labels = [...new Set(mailboxItems.map(i => i.kind === 'channel' ? 'private channel' : 'custom role'))];
      const sp = getStyleEmoji(cfg, 'mail', 'softBowTwin');
      await ch.send({
        content: `**${sp} |** <@${userId}> can now claim **${labels.join(' & ')}** time! Open \`-mail\` to claim it.`,
        allowedMentions: { users: [userId] },
      }).catch(() => {});
    }
  }

  if (skipDm) return;

  const lines = items.map(it => {
    const label = it.kind === 'channel' ? 'private channel' : 'custom role';
    const dur = formatPrivateDuration(it.amount, 'under an hour');
    const detail = it.delivery === 'active'
      ? (isPermanentMs(it.expiresAt) ? 'Active item upgraded to **Permanent**' : `Active item extended · New expiry <t:${Math.ceil(it.expiresAt / 1000)}:F>`)
      : `Added to your \`-mail\` inbox`;
    return `• **${dur}** of ${label} time — ${detail}${it.reason ? ` *(${it.reason})*` : ''}`;
  });

  const user = await guild.client.users.fetch(userId).catch(() => null);
  if (user) {
    const hasMailbox = items.some(it => it.delivery === 'mailbox');
    await sendV2(user, v2Panel({
      title: spacedTitle(cfg, 'Private Reward Update', 'mail'),
      subtitle: spacedSubtitle(cfg, guild.name),
      body: lines.join('\n') + (hasMailbox ? `\n\nRun \`-mail\` in **${guild.name}** to claim!` : ''),
      accentColor: COLOR_SUCCESS,
    })).catch(() => {});
  }
}

async function notifyBoostGraceStarted(guild, userId, graceUntil) {
  const cfg = DB.getConfig(guild.id);
  const ub = getEmoji(cfg, 'utilityBoosting');
  const unix = Math.ceil(graceUntil / 1000);
  const user = await guild.client.users.fetch(userId).catch(() => null);
  if (user) {
    await sendV2(user, v2Panel({
      title: spacedTitle(cfg, 'Boost Grace Period (1 Week)', 'warn'),
      subtitle: spacedSubtitle(cfg, guild.name),
      body:
        `${ub}   Your server boost ended or dropped below **2 boosts** in **${guild.name}**.\n\n` +
        `• **Grace Period Ends** ⋮ <t:${unix}:F> (<t:${unix}:R>)\n` +
        `• **What happens next** ⋮ Re-boost the server with **2 boosts** within **7 days** to keep your Custom Channel & Custom Role.\n` +
        `• If not re-boosted before <t:${unix}:R>, both your custom channel and custom role will be deleted *(any paid donor time is preserved)*.`,
      footer: guild.name,
      accentColor: COLOR_WARNING,
    })).catch(() => {});
  }
  await sendPrivateLog(
    guild,
    'Boost Grace Period Started',
    `**Member** ⋮ <@${userId}>\n**Grace Expires** ⋮ <t:${unix}:F> (<t:${unix}:R>)`,
    COLOR_WARNING
  );
}

async function reconcileMember(guild, userId) {
  const now = Date.now();
  const state = DB.getPrivateMember(guild.id, userId);
  state.boostBank ||= { channel: false, role: false };

  const hasAnyBoostTracked = Boolean(
    KINDS.some(k => state.resources[k]?.boostBound || state.boostBank[k]) || state.boostGraceUntil
  );
  let boostQualified = true;
  if (hasAnyBoostTracked) {
    const member = await guild.members.fetch(userId).catch(() => null);
    const boostSt = DB.getBoostMemberState(guild.id, userId);
    const hasManualGrant = Boolean(boostSt?.manual_grant && (boostSt.count || 0) >= 2);
    const hasBoostPresence = Boolean(member?.premiumSinceTimestamp) || hasManualGrant;
    const belowTwoTracked = Boolean(boostSt && typeof boostSt.count === 'number' && boostSt.count < 2 && !hasManualGrant);
    boostQualified = hasBoostPresence && !belowTwoTracked;

    if (boostQualified) {
      if (state.boostGraceUntil) {
        state.boostGraceUntil = null;
        state.revision++;
        DB.savePrivateMember(guild.id, userId, state);
      }
    } else {
      if (!state.boostGraceUntil) {
        state.boostGraceUntil = now + BOOST_GRACE_MS;
        state.revision++;
        DB.savePrivateMember(guild.id, userId, state);
        await notifyBoostGraceStarted(guild, userId, state.boostGraceUntil);
      }
      if (now >= state.boostGraceUntil) {
        let clearedAny = false;
        for (const k of KINDS) {
          if (state.boostBank[k]) {
            state.boostBank[k] = false;
            clearedAny = true;
          }
          if (state.resources[k]?.boostBound) {
            state.resources[k].boostBound = false;
            clearedAny = true;
          }
        }
        state.boostGraceUntil = null;
        if (clearedAny) state.revision++;
        DB.savePrivateMember(guild.id, userId, state);
        DB.saveBoostMemberState(guild.id, userId, null);
      }
    }
  }

  for (const kind of KINDS) {
    const res = state.resources[kind];
    if (!res) continue;

    const inGrace = Boolean(res.boostBound && state.boostGraceUntil && now < state.boostGraceUntil);
    const boostProtects = Boolean(res.boostBound && (boostQualified || inGrace));
    const expired = !boostProtects && !isPermanentMs(res.expiresAt) && (res.status === 'deleting' || !res.expiresAt || res.expiresAt <= now);

    if (expired) {
      const item = res.id
        ? await (kind === 'channel' ? guild.channels : guild.roles).fetch(res.id).catch(() => null)
        : null;
      if (item) await item.delete('Dike private reward expired or boost grace ended').catch(() => {});
      delete state.resources[kind];
      state.revision++;
      DB.savePrivateMember(guild.id, userId, state);
      if (!res.silent) {
        await sendPrivateLog(guild, 'Private Item Expired', `**Member** ⋮ <@${userId}>\n**Kind** ⋮ ${kind}\n**Name** ⋮ \`${res.input?.name || kind}\``, COLOR_WARNING);
      }
    } else if (res.id) {
      const item = await (kind === 'channel' ? guild.channels : guild.roles).fetch(res.id).catch(() => null);
      if (!item) {
        delete state.resources[kind];
        state.revision++;
        DB.savePrivateMember(guild.id, userId, state);
      } else if (kind === 'channel' && item.topic !== channelTopic(res, state.boostGraceUntil)) {
        await item.edit({ topic: channelTopic(res, state.boostGraceUntil) }).catch(() => {});
      }
    }
  }
}

async function syncPrivateMember(member, { isBackfill = false } = {}) {
  if (!member?.guild || member.user?.bot) return;
  const guild = member.guild;
  const settings = DB.getPrivateSettings(guild.id);
  const rewardRoles = Object.keys(settings.rewards || {});
  if (!rewardRoles.length) return;

  await withMemberLock(guild.id, member.id, async () => {
    await reconcileMember(guild, member.id);
    const now = Date.now();
    const state = DB.getPrivateMember(guild.id, member.id);
    const grants = [];
    let activeExtendedChannel = false;

    for (const roleId of member.roles.cache.keys()) {
      const rule = settings.rewards[roleId];
      if (!rule) continue;
      const roleName = guild.roles.cache.get(roleId)?.name || 'Donor role';

      for (const kind of KINDS) {
        const amount = Number(rule[kind] || 0);
        if (!hasPrivateTime(amount)) continue;
        if (!DB.markPrivateIssued(guild.id, member.id, roleId, kind, amount)) continue;

        const existing = state.resources[kind];
        if (existing?.status === 'active' && (isExpiryActive(existing.expiresAt, now) || existing.boostBound)) {
          existing.expiresAt = isPermanentMs(amount) || isPermanentMs(existing.expiresAt)
            ? PERMANENT_MS
            : (existing.expiresAt && existing.expiresAt > now)
              ? (existing.expiresAt + amount)
              : (now + amount);
          existing.silent = false;
          if (kind === 'channel') activeExtendedChannel = true;
          grants.push({ kind, amount, delivery: 'active', expiresAt: existing.expiresAt, reason: roleName });
        } else {
          state.bank[kind] = addDurationMs(state.bank[kind] || 0, amount);
          state.revision++;
          grants.push({ kind, amount, delivery: 'mailbox', reason: roleName });
        }
      }
    }

    if (grants.length) {
      DB.savePrivateMember(guild.id, member.id, state);
      if (activeExtendedChannel) await reconcileMember(guild, member.id);
      await sendPrivateLog(
        guild,
        'Rewards Credited',
        `**Member** ⋮ <@${member.id}>\n` + grants.map(g =>
          `• **${formatPrivateDuration(g.amount)}** ${g.kind} (${g.delivery === 'active' ? 'extended active item' : 'deposited to -mail'})`
        ).join('\n'),
        COLOR_SUCCESS
      );
      await notifyPrivateGrant(guild, member.id, grants, { skipChannel: isBackfill, skipDm: isBackfill });
    }
  });
}

async function backfillRewardRoles(guild, roleIds) {
  if (!roleIds.length) return;
  const members = await guild.members.fetch().catch(() => null);
  if (!members) return;
  for (const member of members.values()) {
    if (member.user?.bot) continue;
    if (roleIds.some(rid => member.roles.cache.has(rid))) {
      await syncPrivateMember(member, { isBackfill: true }).catch(() => {});
    }
  }
}

function applyMemberRewardDelta(state, kind, prevMs, newMs, now = Date.now()) {
  const curPrev = Number(prevMs || 0);
  const curNew = Number(newMs || 0);
  if (curPrev === curNew) return false;

  const active = state.resources[kind];
  const hasActive = active?.status === 'active' && (isExpiryActive(active.expiresAt, now) || active.boostBound);

  if (isPermanentMs(curNew)) {
    if (hasActive) {
      active.expiresAt = PERMANENT_MS;
      active.silent = false;
    } else {
      state.bank[kind] = PERMANENT_MS;
    }
    state.revision++;
    return true;
  }

  if (isPermanentMs(curPrev)) {
    if (hasActive && isPermanentMs(active.expiresAt)) {
      active.expiresAt = curNew > 0 ? ((active.startedAt || now) + curNew) : now;
      if (curNew <= 0 && !active.boostBound) active.status = 'deleting';
    } else if (isPermanentMs(state.bank[kind])) {
      state.bank[kind] = Math.max(0, curNew);
    }
    state.revision++;
    return true;
  }

  const diff = curNew - curPrev;
  if (diff > 0) {
    if (hasActive && !isPermanentMs(active.expiresAt)) {
      active.expiresAt = (active.expiresAt && active.expiresAt > now) ? (active.expiresAt + diff) : (now + diff);
      active.silent = false;
    } else if (!isPermanentMs(state.bank[kind])) {
      state.bank[kind] = (state.bank[kind] || 0) + diff;
    }
    state.revision++;
    return true;
  }

  let shrink = Math.abs(diff);
  if ((state.bank[kind] || 0) > 0) {
    const take = Math.min(state.bank[kind], shrink);
    state.bank[kind] -= take;
    shrink -= take;
  }
  if (shrink > 0 && hasActive && !isPermanentMs(active.expiresAt)) {
    active.expiresAt = Math.max(now, (active.expiresAt || now) - shrink);
    if (curNew === 0 && active.expiresAt <= now && !active.boostBound) {
      active.status = 'deleting';
    }
  }
  state.revision++;
  return true;
}

async function syncRoleRewardDelta(guild, roleId, prevRule = {}, nextRule = {}) {
  const members = await guild.members.fetch().catch(() => null);
  const candidateIds = new Set();
  if (members) {
    for (const m of members.values()) {
      if (!m.user?.bot && m.roles.cache.has(roleId)) candidateIds.add(m.id);
    }
  }
  for (const { userId } of DB.getAllPrivateMembers(guild.id)) {
    if (KINDS.some(k => DB.getPrivateIssuedValue(guild.id, userId, roleId, k))) {
      candidateIds.add(userId);
    }
  }

  let updatedCount = 0;
  for (const userId of candidateIds) {
    const member = members?.get(userId) || await guild.members.fetch(userId).catch(() => null);
    const hasRole = Boolean(member && !member.user?.bot && member.roles.cache.has(roleId));

    const didChange = await withMemberLock(guild.id, userId, async () => {
      await reconcileMember(guild, userId);
      const state = DB.getPrivateMember(guild.id, userId);
      const now = Date.now();
      let changed = false;

      for (const kind of KINDS) {
        const prevRuleMs = Number(prevRule?.[kind] || 0);
        const targetMs = hasRole ? Number(nextRule?.[kind] || 0) : 0;
        const recorded = DB.getPrivateIssuedValue(guild.id, userId, roleId, kind);

        if (!recorded) {
          if (hasRole && hasPrivateTime(targetMs) && DB.markPrivateIssued(guild.id, userId, roleId, kind, targetMs)) {
            if (applyMemberRewardDelta(state, kind, 0, targetMs, now)) changed = true;
          }
          continue;
        }

        const effectivePrev = recorded === true ? prevRuleMs : Number(recorded || 0);
        if (effectivePrev !== targetMs) {
          if (applyMemberRewardDelta(state, kind, effectivePrev, targetMs, now)) changed = true;
          DB.setPrivateIssuedValue(guild.id, userId, roleId, kind, hasPrivateTime(targetMs) ? targetMs : 0);
        }
      }

      if (changed) {
        DB.savePrivateMember(guild.id, userId, state);
        await reconcileMember(guild, userId);
      }
      return changed;
    }).catch(() => false);

    if (didChange) updatedCount++;
  }
  return updatedCount;
}

async function reverseIssuedRoleRewards(guild, userId, roleIds) {
  if (!roleIds?.length) return false;
  const settings = DB.getPrivateSettings(guild.id);
  return withMemberLock(guild.id, userId, async () => {
    await reconcileMember(guild, userId);
    const state = DB.getPrivateMember(guild.id, userId);
    const now = Date.now();
    let changed = false;

    for (const roleId of roleIds) {
      const rule = settings.rewards?.[roleId] || {};
      for (const kind of KINDS) {
        const recorded = DB.getPrivateIssuedValue(guild.id, userId, roleId, kind);
        if (!recorded) continue;
        const issuedMs = recorded === true ? Number(rule[kind] || 0) : Number(recorded || 0);
        if (hasPrivateTime(issuedMs)) {
          if (applyMemberRewardDelta(state, kind, issuedMs, 0, now)) changed = true;
        }
        DB.setPrivateIssuedValue(guild.id, userId, roleId, kind, 0);
      }
    }

    if (changed) {
      DB.savePrivateMember(guild.id, userId, state);
      await reconcileMember(guild, userId);
    }
    return changed;
  }).catch(() => false);
}

async function claimPrivateItem(guild, userId, kind, input, expectedRevision) {
  if (!KINDS.includes(kind)) throw new Error('Unknown reward type.');
  input = validatePrivateInput(kind, input);

  return withMemberLock(guild.id, userId, async () => {
    await reconcileMember(guild, userId);
    const state = DB.getPrivateMember(guild.id, userId);
    state.boostBank ||= { channel: false, role: false };
    if (state.revision !== expectedRevision) throw new Error('This mail panel is outdated — open `-mail` again.');
    if (state.resources[kind]) throw new Error('You already have this active item; new rewards extend it automatically.');
    const amount = state.bank[kind] || 0;
    const hasBoostPerk = Boolean(state.boostBank[kind]);
    if (!hasPrivateTime(amount) && !hasBoostPerk) throw new Error('No unclaimed time available for this item.');
    if (hasBoostPerk && !hasPrivateTime(amount)) {
      const member = await guild.members.fetch(userId).catch(() => null);
      if (!member?.premiumSinceTimestamp) {
        state.boostBank[kind] = false;
        state.revision++;
        DB.savePrivateMember(guild.id, userId, state);
        throw new Error('Your Server Boost is no longer active.');
      }
    }

    const settings = DB.getPrivateSettings(guild.id);
    const now = Date.now();
    const token = crypto.randomBytes(8).toString('hex');
    const giftUsed = isPermanentMs(amount) ? 0 : Math.min(amount, state.giftBank?.[kind] || 0);
    const silent = amount > 0 && amount === giftUsed;
    const expiresAt = isPermanentMs(amount) ? PERMANENT_MS : amount > 0 ? (now + amount) : null;

    let created;
    if (kind === 'channel') {
      const cat = settings.categoryId
        ? await guild.channels.fetch(settings.categoryId).catch(() => null)
        : null;
      if (!cat || cat.type !== ChannelType.GuildCategory) {
        throw new Error('Staff has not configured a valid private channel category (`/private setup`).');
      }
      for (const fid of input.friends) {
        if (fid === userId) throw new Error('Choose friends other than yourself.');
        const fm = await guild.members.fetch(fid).catch(() => null);
        if (!fm || fm.user?.bot) throw new Error('Friends must be non-bot members of this server.');
      }
      const resObj = { status: 'active', token, amount, boostBound: hasBoostPerk, input, startedAt: now, expiresAt, silent };
      created = await guild.channels.create({
        name: input.name,
        type: ChannelType.GuildText,
        parent: cat.id,
        topic: channelTopic(resObj),
        permissionOverwrites: buildChannelOverwrites(guild, userId, input, guild.client.user.id),
        reason: hasBoostPerk ? 'Claimed booster custom channel' : 'Claimed donor private channel',
      });
      resObj.id = created.id;
      state.resources.channel = resObj;
      const ubEmoji = getEmoji(DB.getConfig(guild.id), 'utilityBoosting');
      await created.send({
        content: hasBoostPerk
          ? `**${ubEmoji} |** <@${userId}> claimed their Server Booster custom channel!`
          : `**🎉 |** <@${userId}> claimed this channel!`,
        allowedMentions: { users: [userId] },
      }).catch(() => {});
    } else {
      const me = await guild.members.fetchMe();
      if (!me.permissions.has(P.ManageRoles) || me.roles.highest.position <= 1) {
        throw new Error('Bot lacks Manage Roles or role hierarchy room.');
      }
      const anchor = settings.positionRoleId
        ? await guild.roles.fetch(settings.positionRoleId).catch(() => null)
        : null;
      const position = anchor ? Math.min(me.roles.highest.position - 1, anchor.position + 1) : me.roles.highest.position - 1;
      const colors = await roleColorsForGuild(guild, input.colorMode || 'solid', input.left, input.right);
      created = await guild.roles.create({
        name: input.name,
        permissions: 0n,
        mentionable: false,
        hoist: false,
        colors,
        reason: hasBoostPerk ? 'Claimed booster custom role' : 'Claimed donor custom role',
      });
      await created.setPosition(Math.max(1, position)).catch(() => {});
      const member = await guild.members.fetch(userId);
      await member.roles.add(created, hasBoostPerk ? 'Claimed booster custom role' : 'Claimed custom role');
      state.resources.role = { status: 'active', token, amount, boostBound: hasBoostPerk, input, id: created.id, startedAt: now, expiresAt, silent };
    }

    state.bank[kind] = 0;
    state.boostBank[kind] = false;
    if (state.giftBank) state.giftBank[kind] = Math.max(0, (state.giftBank[kind] || 0) - giftUsed);
    state.editAt = Math.max(state.editAt || 0, now);
    state.revision++;
    DB.savePrivateMember(guild.id, userId, state);

    if (!silent) {
      await sendPrivateLog(
        guild,
        `${kind === 'channel' ? 'Channel' : 'Role'} Claimed`,
        `**Member** ⋮ <@${userId}>\n**Item** ⋮ ${kind === 'channel' ? `<#${created.id}>` : `<@&${created.id}>`}\n**Duration** ⋮ ${formatExpiryLabel(state.resources[kind])}`,
        COLOR_SUCCESS
      );
    }

    return state.resources[kind];
  });
}

async function editPrivateItems(guild, userId, input, expectedRevision) {
  return withMemberLock(guild.id, userId, async () => {
    await reconcileMember(guild, userId);
    const state = DB.getPrivateMember(guild.id, userId);
    if (state.revision !== expectedRevision) throw new Error('This panel is outdated — open it again.');
    const now = Date.now();
    if (now < (state.editAt || 0) + EDIT_COOLDOWN_MS) throw new Error(editCooldownMessage(state, now));

    if (input.name !== undefined && state.resources.channel?.status === 'active') {
      const ch = await guild.channels.fetch(state.resources.channel.id).catch(() => null);
      if (ch) {
        await ch.setName(input.name, 'Owner edited private channel');
        state.resources.channel.input.name = input.name;
      }
    }
    if (input.colorMode !== undefined && state.resources.role?.status === 'active') {
      const role = await guild.roles.fetch(state.resources.role.id).catch(() => null);
      if (role) {
        const colors = await roleColorsForGuild(guild, input.colorMode, input.left, input.right);
        await role.edit({ colors, reason: 'Member edited custom role colors' });
        state.resources.role.input.colorMode = input.colorMode;
        state.resources.role.input.left = input.left;
        state.resources.role.input.right = input.right;
      }
    }

    state.editAt = now;
    state.revision++;
    DB.savePrivateMember(guild.id, userId, state);
  });
}

async function giftOrExtendPrivate(guild, userId, changes, { isGift = false } = {}) {
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member || member.user?.bot) throw new Error('Select a non-bot member of this server.');

  return withMemberLock(guild.id, userId, async () => {
    await reconcileMember(guild, userId);
    const state = DB.getPrivateMember(guild.id, userId);
    const now = Date.now();
    const notices = [];

    for (const { kind, amount } of changes) {
      const res = state.resources[kind];
      if (res?.status === 'active' && isExpiryActive(res.expiresAt, now)) {
        res.expiresAt = addDurationMs(res.expiresAt, amount);
        notices.push({ kind, amount, delivery: 'active', expiresAt: res.expiresAt, reason: isGift ? 'Gift from owner' : 'Staff extension' });
      } else {
        state.bank[kind] = addDurationMs(state.bank[kind] || 0, amount);
        if (isGift && !isPermanentMs(amount)) state.giftBank[kind] = (state.giftBank[kind] || 0) + amount;
        state.revision++;
        notices.push({ kind, amount, delivery: 'mailbox', reason: isGift ? 'Gift from owner' : 'Staff credit' });
      }
    }
    DB.savePrivateMember(guild.id, userId, state);
    await reconcileMember(guild, userId);
    await notifyPrivateGrant(guild, userId, notices);
    return notices;
  });
}

async function grantTwoBoostPerks(guild, userId, extendMs = MONTH) {
  return withMemberLock(guild.id, userId, async () => {
    await reconcileMember(guild, userId);
    const state = DB.getPrivateMember(guild.id, userId);
    state.boostBank ||= { channel: false, role: false };
    if (state.boostGraceUntil) {
      state.boostGraceUntil = null;
      state.revision++;
    }
    const now = Date.now();
    const results = [];
    let extendedChannelTopic = false;

    for (const kind of KINDS) {
      const active = state.resources[kind];
      const banked = state.bank[kind] || 0;

      if (active?.status === 'active') {
        if (active.boostBound) {
          results.push({ kind, mode: 'already_boost_active' });
        } else if (isPermanentMs(active.expiresAt)) {
          results.push({ kind, mode: 'already_boost_active' });
        } else if (active.expiresAt && active.expiresAt > now) {
          // Existing donation channel/role: extend duration instead of creating a duplicate
          active.expiresAt += extendMs;
          active.silent = false;
          if (kind === 'channel') extendedChannelTopic = true;
          results.push({ kind, mode: 'extended_donation', amount: extendMs, expiresAt: active.expiresAt });
        } else {
          active.boostBound = true;
          if (kind === 'channel') extendedChannelTopic = true;
          results.push({ kind, mode: 'boost_activated' });
        }
      } else if (isPermanentMs(banked)) {
        results.push({ kind, mode: 'already_boost_mailbox' });
      } else if (banked > 0) {
        // Existing unclaimed donor time in -mail: increase its duration
        state.bank[kind] += extendMs;
        state.revision++;
        results.push({ kind, mode: 'extended_bank', amount: extendMs, totalBank: state.bank[kind] });
      } else if (!state.boostBank[kind]) {
        // New 2-booster with no existing donation item: unlock channel & role while boosting
        state.boostBank[kind] = true;
        state.revision++;
        results.push({ kind, mode: 'boost_mailbox' });
      } else {
        results.push({ kind, mode: 'already_boost_mailbox' });
      }
    }

    DB.savePrivateMember(guild.id, userId, state);
    if (extendedChannelTopic) await reconcileMember(guild, userId);

    const logLines = results
      .filter(r => !r.mode.startsWith('already_'))
      .map(r => {
        if (r.mode === 'extended_donation') return `• **${r.kind}** extended by **+${formatPrivateDuration(r.amount)}** (2x Boost)`;
        if (r.mode === 'extended_bank') return `• **${r.kind}** Mail balance increased by **+${formatPrivateDuration(r.amount)}** (2x Boost)`;
        if (r.mode === 'boost_mailbox') return `• **${r.kind}** unlocked in \`-mail\` *(While Boosting)*`;
        return `• **${r.kind}** linked to active Server Boost`;
      });

    if (logLines.length) {
      await sendPrivateLog(
        guild,
        '2-Boost Perks Granted',
        `**Member** ⋮ <@${userId}>\n${logLines.join('\n')}`,
        COLOR_SUCCESS
      );
    }
    return results;
  });
}

async function revokeBoostPerks(guild, userId, { immediate = false, reason = 'Boost withdrawn' } = {}) {
  return withMemberLock(guild.id, userId, async () => {
    const state = DB.getPrivateMember(guild.id, userId);
    state.boostBank ||= { channel: false, role: false };
    const now = Date.now();
    const removedKinds = [];
    const keptKinds = [];
    const hasBoostPerks = KINDS.some(k => state.boostBank[k] || state.resources[k]?.boostBound);

    if (!immediate && hasBoostPerks) {
      if (!state.boostGraceUntil || state.boostGraceUntil <= now) {
        state.boostGraceUntil = now + BOOST_GRACE_MS;
        state.revision++;
        DB.savePrivateMember(guild.id, userId, state);
        await notifyBoostGraceStarted(guild, userId, state.boostGraceUntil);
      }
      for (const kind of KINDS) {
        const res = state.resources[kind];
        if (kind === 'channel' && res?.boostBound && res.id) {
          const ch = await guild.channels.fetch(res.id).catch(() => null);
          if (ch) await ch.edit({ topic: channelTopic(res, state.boostGraceUntil) }).catch(() => {});
        }
      }
      return { graceUntil: state.boostGraceUntil, removedKinds, keptKinds };
    }

    state.boostGraceUntil = null;
    for (const kind of KINDS) {
      if (state.boostBank[kind]) {
        state.boostBank[kind] = false;
        state.revision++;
      }
      const res = state.resources[kind];
      if (!res?.boostBound) continue;

      res.boostBound = false;
      if (isExpiryActive(res.expiresAt, now)) {
        keptKinds.push(kind);
        if (kind === 'channel' && res.id) {
          const ch = await guild.channels.fetch(res.id).catch(() => null);
          if (ch) await ch.edit({ topic: channelTopic(res, null) }).catch(() => {});
        }
      } else {
        if (res.id) {
          const item = await (kind === 'channel' ? guild.channels : guild.roles).fetch(res.id).catch(() => null);
          if (item) await item.delete(`Dike boost perks ended (${reason})`).catch(() => {});
        }
        delete state.resources[kind];
        removedKinds.push(kind);
      }
      state.revision++;
    }

    DB.savePrivateMember(guild.id, userId, state);
    if (immediate) DB.saveBoostMemberState(guild.id, userId, null);

    if (removedKinds.length) {
      await sendPrivateLog(
        guild,
        'Boost Perks Removed',
        `**Member** ⋮ <@${userId}>\n**Removed** ⋮ ${removedKinds.join(', ')}\n**Reason** ⋮ ${reason}`,
        COLOR_WARNING
      );
    }
    return { graceUntil: null, removedKinds, keptKinds };
  });
}

async function extendBoostGraceOrTime(guild, userId, amountMs) {
  return withMemberLock(guild.id, userId, async () => {
    const state = DB.getPrivateMember(guild.id, userId);
    const now = Date.now();
    const notes = [];

    if (state.boostGraceUntil && state.boostGraceUntil > now) {
      state.boostGraceUntil += amountMs;
      notes.push(`Boost grace period extended → ends <t:${Math.ceil(state.boostGraceUntil / 1000)}:R>`);
    }

    for (const kind of KINDS) {
      const res = state.resources[kind];
      if (!res || res.status !== 'active') continue;
      if (res.boostBound && (!res.expiresAt || (!isPermanentMs(res.expiresAt) && res.expiresAt <= now))) {
        res.expiresAt = now + amountMs;
        notes.push(`**${kind}** protected with **+${formatPrivateDuration(amountMs)}** timed buffer (ends <t:${Math.ceil(res.expiresAt / 1000)}:R>)`);
      } else if (isPermanentMs(res.expiresAt)) {
        // Already permanent
      } else if (res.expiresAt && res.expiresAt > now) {
        res.expiresAt += amountMs;
        notes.push(`**${kind}** expiry extended → <t:${Math.ceil(res.expiresAt / 1000)}:R>`);
      }
      if (kind === 'channel' && res.id) {
        const ch = await guild.channels.fetch(res.id).catch(() => null);
        if (ch) await ch.edit({ topic: channelTopic(res, state.boostGraceUntil) }).catch(() => {});
      }
    }

    if (!notes.length) {
      const hasBank = KINDS.some(k => state.boostBank?.[k] || (state.bank?.[k] || 0) > 0);
      if (hasBank) {
        for (const kind of KINDS) {
          if (!isPermanentMs(state.bank?.[kind])) {
            state.bank[kind] = (state.bank[kind] || 0) + amountMs;
          }
        }
        notes.push(`Added **+${formatPrivateDuration(amountMs)}** to Mail balance for channel & role`);
      }
    }

    if (notes.length) {
      state.revision++;
      DB.savePrivateMember(guild.id, userId, state);
    }
    return notes;
  });
}

async function revokeAllPrivateRewards(guild, userId) {
  return withMemberLock(guild.id, userId, async () => {
    const state = DB.getPrivateMember(guild.id, userId);
    for (const kind of KINDS) {
      const res = state.resources[kind];
      if (res?.id) {
        const item = await (kind === 'channel' ? guild.channels : guild.roles).fetch(res.id).catch(() => null);
        if (item) await item.delete('Private reward revoked by staff').catch(() => {});
      }
      delete state.resources[kind];
      state.bank[kind] = 0;
      if (state.boostBank) state.boostBank[kind] = false;
      if (state.giftBank) state.giftBank[kind] = 0;
    }
    state.revision++;
    DB.savePrivateMember(guild.id, userId, state);
    await sendPrivateLog(guild, 'Private Rewards Revoked', `**Member** ⋮ <@${userId}>\nAll active items and Mail time cleared.`, COLOR_DANGER);
  });
}

function buildPrivateModal(guildId, userId, state, action, kind, colorMode = 'solid') {
  const modal = new ModalBuilder()
    .setTitle(action === 'edit' ? 'Edit Private Items' : kind === 'role' ? 'Design Custom Role' : 'Claim Private Channel')
    .setCustomId(`prv:submit-${action}:${guildId}:${userId}:${state.revision}:${kind || 'items'}:${colorMode}`);

  if (action === 'edit') {
    if (kind === 'channel' && state.resources.channel?.status === 'active') {
      modal.addLabelComponents(new LabelBuilder().setLabel('Channel name').setTextInputComponent(
        new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100)
          .setValue(state.resources.channel.input?.name || 'private-room')
      ));
      return modal;
    }

    if (colorMode === 'holographic') {
      modal.addLabelComponents(new LabelBuilder().setLabel('Role name').setTextInputComponent(
        new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100)
          .setValue(state.resources.role?.input?.name || 'Custom Role')
      ));
      return modal;
    }

    if (colorMode === 'solid') {
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Color').setDescription('Color name or hex code with # (e.g. #FFAA00, white, gold)')
          .setTextInputComponent(new TextInputBuilder().setCustomId('left').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30)
            .setPlaceholder('#FFAA00 or white')
            .setValue(formatHexColor(state.resources.role?.input?.left ?? 0xFFFFFF)))
      );
      return modal;
    }

    modal.addLabelComponents(
      new LabelBuilder().setLabel('Left color').setDescription('Color name or hex code with # (e.g. #57F287)')
        .setTextInputComponent(new TextInputBuilder().setCustomId('left').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30)
          .setPlaceholder('#57F287')
          .setValue(formatHexColor(state.resources.role?.input?.left ?? 0xFFFFFF))),
      new LabelBuilder().setLabel('Right color').setDescription('Color name or hex code with # (e.g. #FEE75C)')
        .setTextInputComponent(new TextInputBuilder().setCustomId('right').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30)
          .setPlaceholder('#FEE75C')
          .setValue(formatHexColor(state.resources.role?.input?.right ?? 0xFFFFFF)))
    );
    return modal;
  }

  if (kind === 'channel') {
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Channel name').setTextInputComponent(
        new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100).setPlaceholder('e.g. chill-room')
      ),
      new LabelBuilder().setLabel('Visibility').setStringSelectMenuComponent(
        new StringSelectMenuBuilder().setCustomId('visibility').setRequired(true).addOptions(
          { label: 'Private — you, selected friends, and admins', value: 'private', default: true },
          { label: 'Public — everyone reads, selected friends send', value: 'public' }
        )
      ),
      new LabelBuilder().setLabel('Friends who can send').setDescription('Optional · choose up to 3 members')
        .setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('friends').setRequired(false).setMinValues(0).setMaxValues(3).setPlaceholder('Pick up to 3 friends')),
      new LabelBuilder().setLabel('Allow reactions in public channel?').setStringSelectMenuComponent(
        new StringSelectMenuBuilder().setCustomId('reactions').setRequired(true).addOptions(
          { label: 'No — block new reactions', value: 'deny', default: true },
          { label: 'Yes — allow reactions', value: 'allow' }
        )
      )
    );
    return modal;
  }

  // Custom Role Claim Modal tailored to selected colorMode
  modal.addLabelComponents(
    new LabelBuilder().setLabel('Role name').setTextInputComponent(
      new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100).setPlaceholder('e.g. Night Owl')
    )
  );
  if (colorMode === 'solid') {
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Color').setDescription('Color name or hex code with # (e.g. #FFAA00, black, white)')
        .setTextInputComponent(new TextInputBuilder().setCustomId('left').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30).setPlaceholder('#FFAA00 or white'))
    );
  } else if (colorMode === 'gradient') {
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Left color').setDescription('Color name or hex code with # (e.g. #57F287)')
        .setTextInputComponent(new TextInputBuilder().setCustomId('left').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30).setPlaceholder('#57F287')),
      new LabelBuilder().setLabel('Right color').setDescription('Color name or hex code with # (e.g. #FEE75C)')
        .setTextInputComponent(new TextInputBuilder().setCustomId('right').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30).setPlaceholder('#FEE75C'))
    );
  }
  return modal;
}

async function sendPrivateMeCard(target, guildId, userId) {
  const guild = target.guild;
  const member = await guild.members.fetch(userId).catch(() => null);
  if (member) await syncPrivateMember(member).catch(() => {});

  const cfg = DB.getConfig(guildId);
  const state = DB.getPrivateMember(guildId, userId);
  const now = Date.now();
  const active = KINDS.filter(k => state.resources[k]?.status === 'active' && (state.resources[k].boostBound || isExpiryActive(state.resources[k].expiresAt, now)));
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');

  const lines = active.length
    ? active.map(k => {
        const it = state.resources[k];
        return `${sp}   **${k === 'channel' ? 'Channel' : 'Custom Role'}** ⋮ ${k === 'channel' ? `<#${it.id}>` : `<@&${it.id}>`}\n› **Duration** ⋮ ${formatExpiryLabel(it, state.boostGraceUntil)}`;
      })
    : [`${sp}   No active private channel or custom role right now.`];

  if (active.length) {
    const canEditAt = (state.editAt || 0) + EDIT_COOLDOWN_MS;
    lines.push('', `**Next Edit** ⋮ ${now < canEditAt ? `<t:${Math.ceil(canEditAt / 1000)}:R>` : 'Available now (`-private edit`)'}`);
  }

  return replyV2(target, v2Panel({
    title: spacedTitle(cfg, 'Private Rewards', 'crown'),
    subtitle: spacedSubtitle(cfg, member?.displayName || 'Your Active Items'),
    body: lines.join('\n') + `\n\n${loopDivider(cfg)}`,
    footer: 'Unclaimed time sits in -mail',
    accentColor: getEmbedColor(cfg),
  }), { allowedMentions: { parse: [] }, guildId });
}

async function sendPrivateEditPrompt(target, guildId, userId) {
  const guild = target.guild;
  const member = await guild.members.fetch(userId).catch(() => null);
  if (member) await syncPrivateMember(member).catch(() => {});

  const cfg = DB.getConfig(guildId);
  const state = DB.getPrivateMember(guildId, userId);
  const active = KINDS.filter(k => state.resources[k]?.status === 'active');
  if (!active.length) {
    return replyV2(target, v2Notice('❌ You have no active private channel or custom role to edit.'), { ephemeral: true, guildId });
  }
  const now = Date.now();
  if (now < (state.editAt || 0) + EDIT_COOLDOWN_MS) {
    return replyV2(target, v2Notice(`⏳ ${editCooldownMessage(state, now)}`), { ephemeral: true, guildId });
  }

  const buttons = [];
  if (state.resources.channel?.status === 'active') {
    buttons.push(new ButtonBuilder()
      .setCustomId(`prv:mode_edit:${guildId}:${userId}:${state.revision}:channel:solid`)
      .setLabel('Rename Channel')
      .setStyle(ButtonStyle.Secondary));
  }
  if (state.resources.role?.status === 'active') {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`prv:mode_edit:${guildId}:${userId}:${state.revision}:role:solid`)
        .setLabel('Role: Solid (1 Color)')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`prv:mode_edit:${guildId}:${userId}:${state.revision}:role:gradient`)
        .setLabel('Role: Gradient (2 Colors)')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`prv:mode_edit:${guildId}:${userId}:${state.revision}:role:holographic`)
        .setLabel('Role: Holographic')
        .setStyle(ButtonStyle.Primary)
    );
  }
  const row = new ActionRowBuilder().addComponents(buttons);

  return replyV2(target, v2Panel({
    title: spacedTitle(cfg, 'Edit Private Items', 'updates'),
    body: 'Choose what you want to update.\n-# Edits share a **7-day cooldown**.',
    innerRows: [row],
    accentColor: getEmbedColor(cfg),
  }), { allowedMentions: { parse: [] }, guildId });
}

async function handlePrivateInteraction(client, interaction) {
  if (!interaction.customId?.startsWith('prv:')) return false;
  const [, action, guildId, userId, revOrToken, kind, chosenMode] = interaction.customId.split(':');
  const guild = interaction.guild;

  try {
    if (!guild || guild.id !== guildId) throw new Error('Invalid server context.');

    if (action === 'revoke') {
      const cfg = DB.getConfig(guildId);
      if (!isOwnerOrAdmin(interaction.member)) throw new Error('Only admins or the owner can confirm revoke.');
      const tok = pendingRevokeConsume(revOrToken, guildId, interaction.user.id);
      await interaction.deferUpdate();
      await revokeAllPrivateRewards(guild, tok.targetId);
      await interaction.editReply(v2Payload(v2Notice(`✅ Revoked private items and cleared Mail balances for <@${tok.targetId}>.`), { allowedMentions: { parse: [] }, guildId }));
      return true;
    }

    if (userId !== interaction.user.id) {
      await interaction.reply({ content: 'This button/form belongs to another member.', ephemeral: true }).catch(() => {});
      return true;
    }

    if (action === 'claim' || action === 'edit') {
      const state = DB.getPrivateMember(guildId, userId);
      state.boostBank ||= { channel: false, role: false };
      if (state.revision !== Number(revOrToken)) throw new Error('This panel is outdated — open `-mail` again.');
      if (action === 'claim' && (!KINDS.includes(kind) || (!hasPrivateTime(state.bank[kind]) && !state.boostBank[kind]) || state.resources[kind])) {
        throw new Error('This reward is not currently claimable.');
      }
      if (action === 'edit') {
        if (!KINDS.some(k => state.resources[k]?.status === 'active')) throw new Error('You have no active items to edit.');
        if (Date.now() < (state.editAt || 0) + EDIT_COOLDOWN_MS) throw new Error(editCooldownMessage(state));
      }
      if (action === 'claim' && kind === 'role') {
        const modeRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`prv:mode_claim:${guildId}:${userId}:${state.revision}:role:solid`)
            .setLabel('Solid (1 Color)')
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(`prv:mode_claim:${guildId}:${userId}:${state.revision}:role:gradient`)
            .setLabel('Gradient (2 Colors)')
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(`prv:mode_claim:${guildId}:${userId}:${state.revision}:role:holographic`)
            .setLabel('Holographic')
            .setStyle(ButtonStyle.Primary)
        );
        await interaction.reply(v2Payload(v2Panel({
          title: spacedTitle(DB.getConfig(guildId), 'Choose Role Style', 'crown'),
          body:
            '• **Solid** — 1 color box (e.g. `#FFAA00` or `white`)\n' +
            '• **Gradient** — Left & Right colors (requires Server Boosts)\n' +
            '• **Holographic** — Rainbow style (requires Server Boosts)',
          innerRows: [modeRow],
          accentColor: getEmbedColor(DB.getConfig(guildId)),
        }), { ephemeral: true, guildId }));
        return true;
      }
      await interaction.showModal(buildPrivateModal(guildId, userId, state, action, kind, 'solid'));
      return true;
    }

    if (action === 'mode_claim' || action === 'mode_edit') {
      const state = DB.getPrivateMember(guildId, userId);
      if (state.revision !== Number(revOrToken)) throw new Error('This panel is outdated — open `-mail` again.');
      const realAction = action === 'mode_claim' ? 'claim' : 'edit';
      const colorMode = chosenMode || 'solid';
      if (realAction === 'edit' && Date.now() < (state.editAt || 0) + EDIT_COOLDOWN_MS) {
        throw new Error(editCooldownMessage(state));
      }
      if (kind === 'role') {
        await ensureEnhancedRoleColors(guild, colorMode);
      }
      await interaction.showModal(buildPrivateModal(guildId, userId, state, realAction, kind, colorMode));
      return true;
    }

    if (action === 'confirm' || action === 'cancel') {
      await interaction.deferUpdate();
      const pv = pendingPreviews.get(revOrToken);
      pendingPreviews.delete(revOrToken);
      if (!pv || pv.guildId !== guildId || pv.userId !== userId || pv.expiresAt <= Date.now()) {
        throw new Error('This preview expired — open `-mail` and try again.');
      }
      if (action === 'cancel') {
        await interaction.editReply(v2Payload(v2Notice('Cancelled. No changes were made.'), { guildId }));
        return true;
      }
      if (pv.action === 'claim') {
        const res = await claimPrivateItem(guild, userId, pv.kind, pv.input, pv.revision);
        // Live refresh the original Mail card if available
        if (pv.sourceChannelId && pv.sourceMessageId) {
          const ch = await guild.channels.fetch(pv.sourceChannelId).catch(() => null);
          const msg = ch ? await ch.messages.fetch(pv.sourceMessageId).catch(() => null) : null;
          if (msg) {
            const { buildMailComponents } = require('./mail');
            await msg.edit(v2Payload(buildMailComponents(guildId, userId, true), { allowedMentions: { parse: [] }, guildId })).catch(() => {});
          }
        }
        const mention = pv.kind === 'channel' ? `<#${res.id}>` : `<@&${res.id}>`;
        await interaction.editReply(v2Payload(v2Panel({
          title: spacedTitle(DB.getConfig(guildId), `${pv.kind === 'channel' ? 'Channel' : 'Custom Role'} Claimed!`, 'vouched'),
          body: `**Item** ⋮ ${mention}\n**Duration** ⋮ ${formatExpiryLabel(res, DB.getPrivateMember(guildId, userId).boostGraceUntil)}`,
          accentColor: COLOR_SUCCESS,
        }), { allowedMentions: { parse: [] }, guildId }));
      } else if (pv.action === 'edit') {
        await editPrivateItems(guild, userId, pv.input, pv.revision);
        await interaction.editReply(v2Payload(v2Notice('✅ Saved changes! Next edit available in **7 days**.'), { guildId }));
      }
      return true;
    }

    if (action === 'submit-claim') {
      await interaction.deferReply({ ephemeral: true });
      let rawInput = kind === 'channel'
        ? {
            name: interaction.fields.getTextInputValue('name'),
            visibility: interaction.fields.getStringSelectValues('visibility')[0],
            reactions: interaction.fields.getStringSelectValues('reactions')[0] === 'allow',
            friends: [...(interaction.fields.getSelectedUsers('friends')?.keys() || [])],
          }
        : {
            name: interaction.fields.getTextInputValue('name'),
            colorMode: chosenMode || 'solid',
            left: interaction.fields.fields.has('left') ? interaction.fields.getTextInputValue('left') : '',
            right: interaction.fields.fields.has('right') ? interaction.fields.getTextInputValue('right') : '',
          };
      const input = validatePrivateInput(kind, rawInput);
      if (kind === 'role') {
        await ensureEnhancedRoleColors(guild, input.colorMode);
      }
      const state = DB.getPrivateMember(guildId, userId);
      state.boostBank ||= { channel: false, role: false };
      const dur = state.boostBank[kind] && !hasPrivateTime(state.bank[kind])
        ? 'While Boosting'
        : state.boostBank[kind] && hasPrivateTime(state.bank[kind])
          ? (isPermanentMs(state.bank[kind]) ? 'Permanent' : `While Boosting + ${formatPrivateDuration(state.bank[kind])}`)
          : formatPrivateDuration(state.bank[kind] || 0);
      const token = crypto.randomBytes(8).toString('hex');
      pendingPreviews.set(token, {
        guildId, userId, kind, action: 'claim', revision: Number(revOrToken),
        input, sourceChannelId: interaction.channelId, sourceMessageId: interaction.message?.id || null,
        expiresAt: Date.now() + 300_000,
      });

      const bodyLines = kind === 'channel'
        ? [
            `**Name** ⋮ \`${input.name}\``,
            `**Visibility** ⋮ ${input.visibility === 'private' ? 'Private' : 'Public'}`,
            `**Friends** ⋮ ${input.friends.length ? input.friends.map(id => `<@${id}>`).join(', ') : 'None'}`,
            `**Reactions (if public)** ⋮ ${input.reactions ? 'Allowed' : 'Blocked'}`,
            `**Duration** ⋮ ${dur}`,
          ]
        : [
            `**Role Name** ⋮ \`${input.name}\``,
            `**Color Style** ⋮ ${input.colorMode === 'holographic' ? 'Holographic' : input.colorMode === 'gradient' ? 'Gradient' : 'Solid'}`,
            ...(input.colorMode === 'holographic'
              ? ['**Colors** ⋮ Rainbow Holographic']
              : input.colorMode === 'gradient'
                ? [`**Colors** ⋮ \`${formatHexColor(input.left)}\` → \`${formatHexColor(input.right)}\``]
                : [`**Color** ⋮ \`${formatHexColor(input.left)}\``]),
            `**Duration** ⋮ ${dur}`,
          ];

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`prv:confirm:${guildId}:${userId}:${token}`).setLabel('Confirm Claim').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`prv:cancel:${guildId}:${userId}:${token}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      );

      await interaction.editReply(v2Payload(v2Panel({
        title: `Preview ${kind === 'channel' ? 'Channel' : 'Custom Role'}`,
        body: bodyLines.join('\n'),
        innerRows: [row],
        footer: 'Preview expires in 5 minutes',
        accentColor: kind === 'role' ? input.left : getEmbedColor(DB.getConfig(guildId)),
      }), { allowedMentions: { parse: [] }, guildId }));
      return true;
    }

    if (action === 'submit-edit') {
      await interaction.deferReply({ ephemeral: true });
      const state = DB.getPrivateMember(guildId, userId);
      const input = {};
      if (kind === 'channel' && interaction.fields.fields.has('name')) {
        input.name = interaction.fields.getTextInputValue('name').trim();
        if (!input.name || input.name.length > 100 || /[\r\n]/.test(input.name)) {
          throw new Error('Channel name must be 1–100 characters without line breaks.');
        }
      }
      if (kind === 'role') {
        const mode = chosenMode || 'solid';
        const parsedRole = validatePrivateInput('role', {
          name: interaction.fields.fields.has('name')
            ? interaction.fields.getTextInputValue('name')
            : (state.resources.role?.input?.name || 'Custom Role'),
          colorMode: mode,
          left: interaction.fields.fields.has('left') ? interaction.fields.getTextInputValue('left') : '',
          right: interaction.fields.fields.has('right') ? interaction.fields.getTextInputValue('right') : '',
        });
        await ensureEnhancedRoleColors(guild, parsedRole.colorMode);
        input.colorMode = parsedRole.colorMode;
        input.left = parsedRole.left;
        input.right = parsedRole.right;
      }
      const token = crypto.randomBytes(8).toString('hex');
      pendingPreviews.set(token, {
        guildId, userId, kind: 'items', action: 'edit', revision: Number(revOrToken),
        input, sourceChannelId: interaction.channelId, sourceMessageId: interaction.message?.id || null,
        expiresAt: Date.now() + 300_000,
      });
      const lines = [];
      if (input.name !== undefined) lines.push(`**New Channel Name** ⋮ \`${input.name}\``);
      if (input.colorMode !== undefined) {
        const cLabel = input.colorMode === 'holographic'
          ? 'Holographic'
          : input.colorMode === 'gradient'
            ? `\`${formatHexColor(input.left)}\` → \`${formatHexColor(input.right)}\``
            : `\`${formatHexColor(input.left)}\` (Solid)`;
        lines.push(`**New Colors** ⋮ ${cLabel}`);
      }
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`prv:confirm:${guildId}:${userId}:${token}`).setLabel('Confirm Edit').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`prv:cancel:${guildId}:${userId}:${token}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      );
      await interaction.editReply(v2Payload(v2Panel({
        title: 'Preview Changes',
        body: lines.join('\n'),
        innerRows: [row],
        footer: 'Shares 7-day edit cooldown · Expires in 5 minutes',
      }), { guildId }));
      return true;
    }
  } catch (err) {
    const payload = v2Payload(v2Notice(`❌ ${err.message}`), { ephemeral: true, guildId });
    if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => {});
    else await interaction.reply(payload).catch(() => {});
    return true;
  }

  return false;
}

function pendingRevokeConsume(token, guildId, actorId) {
  const entry = revokeConfirmations.get(token);
  revokeConfirmations.delete(token);
  if (!entry || entry.guildId !== guildId || entry.actorId !== actorId || entry.expiresAt <= Date.now()) {
    throw new Error('Revoke confirmation expired — run the command again.');
  }
  return entry;
}

async function reconcileAllPrivateRewards(client) {
  const now = Date.now();
  // Clean expired map tokens
  for (const [k, v] of pendingPreviews) if (v.expiresAt <= now) pendingPreviews.delete(k);
  for (const [k, v] of revokeConfirmations) if (v.expiresAt <= now) revokeConfirmations.delete(k);

  for (const guildId of DB.getAllPrivateGuildIds()) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    for (const { userId, state } of DB.getAllPrivateMembers(guildId)) {
      if (KINDS.some(k => state.resources[k] || state.boostBank?.[k])) {
        await withMemberLock(guildId, userId, () => reconcileMember(guild, userId)).catch(() => {});
      }
    }
  }
}

function startPrivateSweeper(client) {
  if (sweeperTimer) clearInterval(sweeperTimer);
  sweeperTimer = setInterval(() => {
    reconcileAllPrivateRewards(client).catch(err =>
      console.error('[PrivateRewards] Sweeper error:', err.message)
    );
  }, 60_000);
  sweeperTimer.unref?.();
}

// ── Prefix -private / -prv dispatcher ───────────────────────────
function parseMentionOrId(raw) {
  const s = String(raw || '').trim();
  return s.match(/^<[@#]!?&?(\d{17,20})>$/)?.[1] || (/^\d{17,20}$/.test(s) ? s : null);
}

async function handlePrivatePrefixCommand(message, args, cfg) {
  const action = String(args.shift() || 'me').toLowerCase();
  const gid = message.guild.id;

  if (action === 'me') return sendPrivateMeCard(message, gid, message.author.id);
  if (action === 'edit') return sendPrivateEditPrompt(message, gid, message.author.id);

  if (action === 'gift') {
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice('❌ Only admins or the owner can gift private channels or roles.'));
    }
    const targetId = parseMentionOrId(args[0]);
    const kind = String(args[1] || '').toLowerCase();
    if (!targetId || !KINDS.includes(kind) || !args[2]) {
      return sendV2(message.channel, v2Notice('❌ Usage: `-private gift @user <channel|role> <duration>` (e.g. `7d`, `30d`)'));
    }
    try {
      const amount = parsePrivateDuration(args[2]);
      const notices = await giftOrExtendPrivate(message.guild, targetId, [{ kind, amount }], { isGift: true });
      const extended = notices[0]?.delivery === 'active';
      return sendV2(message.channel, v2Notice(
        `✅ Sent **${formatPrivateDuration(amount)}** of ${kind === 'channel' ? 'channel' : 'custom role'} time to <@${targetId}>. ${extended ? 'Active item extended.' : 'Ready to claim in `-mail`.'}`
      ), { allowedMentions: { parse: [] } });
    } catch (err) {
      return sendV2(message.channel, v2Notice(`❌ ${err.message}`));
    }
  }

  if (!isOwnerOrAdmin(message.member)) {
    return sendV2(message.channel, v2Notice('❌ Only admins or the owner can manage private rewards.'));
  }

  try {
    const settings = DB.getPrivateSettings(gid);

    if (action === 'setup') {
      const catId = parseMentionOrId(args[0]);
      const posId = parseMentionOrId(args[1]);
      if (!catId || !posId || args.length !== 2) {
        return sendV2(message.channel, v2Notice('❌ Usage: `-private setup <categoryID> @anchorRole`'));
      }
      const cat = await message.guild.channels.fetch(catId).catch(() => null);
      if (!cat || cat.type !== ChannelType.GuildCategory) throw new Error('Select a valid Category channel.');
      const posRole = await message.guild.roles.fetch(posId).catch(() => null);
      if (!posRole || posRole.id === gid || posRole.managed) throw new Error('Select a regular server role as position anchor.');
      settings.categoryId = cat.id;
      settings.positionRoleId = posRole.id;
      DB.savePrivateSettings(gid, settings);
      return sendV2(message.channel, v2Notice(`✅ Category set to <#${cat.id}> and custom roles will sit above <@&${posRole.id}>.`), { allowedMentions: { parse: [] } });
    }

    if (action === 'reward') {
      if (args.length <= 1) {
        const filterId = args[0] ? parseMentionOrId(args[0]) : null;
        const rows = Object.entries(settings.rewards || {})
          .filter(([rid]) => !filterId || rid === filterId)
          .map(([rid, rw]) => `<@&${rid}> ⋮ ${Object.entries(rw).map(([k, ms]) => `${k}: **${formatPrivateDuration(ms)}**`).join(' · ')}`);
        return sendV2(message.channel, v2Panel({
          title: spacedTitle(cfg, 'Private Reward Rules', 'crown'),
          body: rows.length ? rows.join('\n') : 'No private reward rules configured.',
          accentColor: getEmbedColor(cfg),
        }), { allowedMentions: { parse: [] } });
      }
      const roleId = parseMentionOrId(args[0]);
      const pairs = args.slice(1);
      if (!roleId || ![2, 4].includes(pairs.length)) {
        throw new Error('Usage: `-private reward @role <channel|role> <duration> [<channel|role> <duration>]` (`0d` removes)');
      }
      const prevRule = { ...(settings.rewards[roleId] || {}) };
      const updated = { ...prevRule };
      const changes = [];
      for (let i = 0; i < pairs.length; i += 2) {
        const k = String(pairs[i]).toLowerCase();
        if (!KINDS.includes(k)) throw new Error('Kind must be `channel` or `role`.');
        const amt = parsePrivateDuration(pairs[i + 1], true);
        if (hasPrivateTime(amt)) updated[k] = amt;
        else delete updated[k];
        changes.push({ k, amt });
      }
      if (Object.keys(updated).length) settings.rewards[roleId] = updated;
      else delete settings.rewards[roleId];
      DB.savePrivateSettings(gid, settings);
      void syncRoleRewardDelta(message.guild, roleId, prevRule, updated).catch(() => {});
      void (async () => {
        try {
          const { postOrRefreshStaticPanel } = require('./serverPanels');
          await postOrRefreshStaticPanel(message.guild, 'donationperks').catch(() => {});
        } catch (_) {}
      })();
      return sendV2(message.channel, v2Notice(
        `✅ Updated <@&${roleId}> rewards: ${changes.map(c => hasPrivateTime(c.amt) ? `${c.k} ${formatPrivateDuration(c.amt)}` : `${c.k} removed`).join(', ')}.`
      ), { allowedMentions: { parse: [] } });
    }

    if (action === 'extend') {
      const targetId = parseMentionOrId(args[0]);
      const pairs = args.slice(1);
      if (!targetId || ![2, 4].includes(pairs.length)) {
        throw new Error('Usage: `-private extend @user <channel|role> <duration> [<channel|role> <duration>]`');
      }
      const changes = [];
      for (let i = 0; i < pairs.length; i += 2) {
        const k = String(pairs[i]).toLowerCase();
        if (!KINDS.includes(k)) throw new Error('Kind must be `channel` or `role`.');
        changes.push({ kind: k, amount: parsePrivateDuration(pairs[i + 1]) });
      }
      await giftOrExtendPrivate(message.guild, targetId, changes, { isGift: false });
      return sendV2(message.channel, v2Notice(
        `✅ Extended <@${targetId}>: ${changes.map(c => `**${formatPrivateDuration(c.amount)}** ${c.kind}`).join(' & ')}.`
      ), { allowedMentions: { parse: [] } });
    }

    if (action === 'list') {
      const targetId = args[0] ? parseMentionOrId(args[0]) : null;
      const lines = [];
      for (const { userId, state } of DB.getAllPrivateMembers(gid)) {
        if (targetId && userId !== targetId) continue;
        for (const k of KINDS) {
          if (state.resources[k]?.status === 'active') {
            const expTxt = isPermanentMs(state.resources[k].expiresAt)
              ? '**Permanent**'
              : `expires <t:${Math.floor(state.resources[k].expiresAt / 1000)}:R>`;
            lines.push(`<@${userId}> · ${k} · ${expTxt}`);
          }
          if (hasPrivateTime(state.bank[k])) {
            lines.push(`<@${userId}> · ${k} mail balance · **${formatPrivateDuration(state.bank[k])}**`);
          }
        }
      }
      return sendV2(message.channel, v2Panel({
        title: spacedTitle(cfg, 'Private Rewards List', 'scroll'),
        body: lines.length ? lines.slice(0, 20).join('\n') : 'No active or banked private items.',
        accentColor: getEmbedColor(cfg),
      }), { allowedMentions: { parse: [] } });
    }

    if (action === 'revoke') {
      const targetId = parseMentionOrId(args[0]);
      if (!targetId) throw new Error('Usage: `-private revoke @user`');
      const token = crypto.randomBytes(8).toString('hex');
      revokeConfirmations.set(token, { guildId: gid, actorId: message.author.id, targetId, expiresAt: Date.now() + 300_000 });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`prv:revoke:${gid}:${message.author.id}:${token}:confirm`).setLabel('Confirm Revoke').setStyle(ButtonStyle.Danger)
      );
      return sendV2(message.channel, v2Panel({
        title: 'Revoke Private Rewards?',
        body: `Deletes active private channel/custom role and clears Mail balances for <@${targetId}>.\n*(Donor milestone roles are kept.)*`,
        innerRows: [row],
        accentColor: COLOR_DANGER,
      }), { allowedMentions: { parse: [] } });
    }

    if (action === 'log' || action === 'notice') {
      const raw = String(args[0] || '').toLowerCase();
      const field = action === 'log' ? 'logId' : 'noticeChannelId';
      if (raw === 'off') {
        settings[field] = null;
        DB.savePrivateSettings(gid, settings);
        return sendV2(message.channel, v2Notice(`✅ Private ${action} channel disabled.`));
      }
      const cid = parseMentionOrId(args[0]);
      const ch = cid ? await message.guild.channels.fetch(cid).catch(() => null) : null;
      if (!ch || !ch.isTextBased?.()) throw new Error(`Usage: \`-private ${action} #channel|off\``);
      settings[field] = ch.id;
      DB.savePrivateSettings(gid, settings);
      return sendV2(message.channel, v2Notice(`✅ Private ${action} channel set to <#${ch.id}>.`));
    }

    return sendV2(message.channel, v2Notice('❌ Subcommands: `me`, `edit`, `setup`, `reward`, `gift`, `extend`, `revoke`, `list`, `log`, `notice`.'));
  } catch (err) {
    return sendV2(message.channel, v2Notice(`❌ ${err.message}`));
  }
}

module.exports = {
  KINDS,
  DAY,
  WEEK,
  MONTH,
  PERMANENT_MS,
  BOOST_GRACE_MS,
  EDIT_COOLDOWN_MS,
  isPermanentMs,
  hasPrivateTime,
  isExpiryActive,
  parsePrivateDuration,
  formatPrivateDuration,
  parseRoleColorInput,
  syncPrivateMember,
  backfillRewardRoles,
  syncRoleRewardDelta,
  reverseIssuedRoleRewards,
  giftOrExtendPrivate,
  grantTwoBoostPerks,
  revokeBoostPerks,
  extendBoostGraceOrTime,
  revokeAllPrivateRewards,
  sendPrivateMeCard,
  sendPrivateEditPrompt,
  handlePrivateInteraction,
  handlePrivatePrefixCommand,
  reconcileAllPrivateRewards,
  startPrivateSweeper,
};
