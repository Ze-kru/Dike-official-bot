'use strict';

const DB = require('../../db');
const {
  OWNER_ID, BANNED_FROM_REWARD_ROLE_ID, DROP_PING_ROLE_ID, COLOR_SUCCESS, COLOR_WARNING, COLOR_DANGER,
  ECON_COWONCY_PER_COIN, ECON_CONVERSION_BLOCK,
  ECON_DEFAULT_MIN_INTERVAL, ECON_DEFAULT_MAX_INTERVAL,
  ECON_RARITY_ORDER, ECON_RARITY_META, ECON_ACTIVITY_ORDER, ECON_DEFAULT_SOURCES,
} = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, parseEmojiObject, isMinimalStyle,
  spacedTitle, spacedSubtitle, loopDivider, stripMarkdownEmphasis, reactWithCustomEmoji,
  isOwner, isAuthorized, todayKey, getPTDateParts, dayKey, longSetTimeout,
} = require('../utils');

const ECON_TARGET_OWNER_ID = OWNER_ID || '906758096037232690';
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, replyV2, sendV2,
} = require('../v2');

const dropTimers = new Map();        // guildId -> timer handle
const claimingDropIds = new Set();   // dropId mutex
const convertingUsers = new Set();   // `${guildId}:${userId}` mutex
const givingUsers = new Set();       // `${guildId}:${userId}` mutex
const recentEconCmds = new Map();    // `${guildId}:${channelId}` -> [{ userId, type, ts }]
let activeClient = null;

function formatCowoncyValue(coins) {
  const value = Number(coins || 0) * ECON_COWONCY_PER_COIN;
  return value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function getEconConfig(guildId) {
  const cfg = DB.getConfig(guildId);
  const raw = cfg?.economy || {};
  const sources = {};
  for (const [k, def] of Object.entries(ECON_DEFAULT_SOURCES)) {
    const ov = raw.sources?.[k];
    sources[k] = {
      label: def.label,
      isDaily: def.isDaily,
      reward: typeof ov?.reward === 'number' && ov.reward >= 0 ? ov.reward : def.reward,
      enabled: typeof ov?.enabled === 'boolean' ? ov.enabled : def.enabled,
    };
  }
  const rarities = {};
  for (const rKey of ECON_RARITY_ORDER) {
    const def = ECON_RARITY_META[rKey].defaultChance;
    const ov = raw.rarities?.[rKey];
    rarities[rKey] = typeof ov === 'number' && ov >= 0 ? ov : def;
  }
  const minMin = typeof raw.min_interval_min === 'number' && raw.min_interval_min >= 1
    ? raw.min_interval_min
    : ECON_DEFAULT_MIN_INTERVAL;
  const maxMin = typeof raw.max_interval_min === 'number' && raw.max_interval_min >= minMin
    ? raw.max_interval_min
    : Math.max(minMin, ECON_DEFAULT_MAX_INTERVAL);

  return {
    drop_enabled: typeof raw.drop_enabled === 'boolean' ? raw.drop_enabled : true,
    transfers_enabled: typeof raw.transfers_enabled === 'boolean' ? raw.transfers_enabled : true,
    drop_channel_id: raw.drop_channel_id || null,
    drop_role_id: raw.drop_role_id || DROP_PING_ROLE_ID,
    panel_channel_id: raw.panel_channel_id || cfg?.panel_economy_channel_id || null,
    min_interval_min: minMin,
    max_interval_min: maxMin,
    ignored_drop_users: Array.isArray(raw.ignored_drop_users) ? raw.ignored_drop_users.map(String) : [],
    sources,
    rarities,
  };
}

function saveEconConfig(guildId, patch) {
  const cfg = DB.getConfig(guildId);
  const cur = cfg?.economy || {};
  const next = {
    ...cur,
    ...patch,
    sources: patch.sources ? { ...(cur.sources || {}), ...patch.sources } : cur.sources,
    rarities: patch.rarities ? { ...(cur.rarities || {}), ...patch.rarities } : cur.rarities,
  };
  DB.setConfigField(guildId, 'economy', next);
  return getEconConfig(guildId);
}

function resolvePayoutChannelId(cfg) {
  if (cfg?.pc_payout_channel_id) return cfg.pc_payout_channel_id;
  if (cfg?.payout_channel_id) return cfg.payout_channel_id;
  if (Array.isArray(cfg?.payout_channels) && cfg.payout_channels.length) return cfg.payout_channels[0];
  return null;
}

function ensureDailyPeriod(wallet) {
  const curDay = todayKey();
  if (wallet.daily.day_key !== curDay) {
    wallet.daily = {
      day_key: curDay,
      completed: { cookie: false, clover: false, daily500: false },
      earned_today: 0,
      drops_today: 0,
    };
    return true;
  }
  return false;
}

function getSyncedWallet(guildId, userId) {
  const wallet = DB.getEconWallet(guildId, userId);
  const reset = ensureDailyPeriod(wallet);
  if (reset) DB.saveEconWallet(guildId, userId, wallet);
  return wallet;
}

function creditCoins(guildId, userId, amount, { sourceKey = null, kind = 'reward', peerId = null, note = '', countLifetime = true } = {}) {
  const qty = Math.max(0, Math.floor(Number(amount) || 0));
  const wallet = getSyncedWallet(guildId, userId);
  if (qty > 0) {
    wallet.balance += qty;
    if (countLifetime) wallet.lifetime_earned += qty;
    if (sourceKey) {
      wallet.source_totals[sourceKey] = (wallet.source_totals[sourceKey] || 0) + qty;
    }
    DB.saveEconWallet(guildId, userId, wallet);
    DB.addEconTransaction({ guildId, userId, kind, coins: qty, peerId, note });
  }
  return wallet;
}

function awardDailyActivity(guildId, userId, activityKey) {
  if (!ECON_ACTIVITY_ORDER.includes(activityKey)) return { awarded: false, reason: 'unknown_activity' };
  const econCfg = getEconConfig(guildId);
  const src = econCfg.sources[activityKey];
  if (!src?.enabled || src.reward <= 0) return { awarded: false, reason: 'disabled' };

  const wallet = getSyncedWallet(guildId, userId);
  if (wallet.daily.completed[activityKey]) return { awarded: false, reason: 'already_completed', wallet };

  wallet.daily.completed[activityKey] = true;
  wallet.daily.earned_today += src.reward;
  wallet.balance += src.reward;
  wallet.lifetime_earned += src.reward;
  wallet.source_totals[activityKey] = (wallet.source_totals[activityKey] || 0) + src.reward;
  DB.saveEconWallet(guildId, userId, wallet);
  DB.addEconTransaction({
    guildId,
    userId,
    kind: `daily_${activityKey}`,
    coins: src.reward,
    note: src.label,
  });

  return { awarded: true, reward: src.reward, label: src.label, wallet };
}

function syncDaily500IfEligible(guild, memberOrUserId) {
  if (!guild) return null;
  const userId = typeof memberOrUserId === 'string' ? memberOrUserId : memberOrUserId?.id;
  if (!userId) return null;
  const cfg = DB.getConfig(guild.id);
  if (cfg?.verified_grind_enabled === false) return null;
  const tKey = todayKey();
  const regSummary = DB.getVerifiedGrindSummaryForDays(guild.id, userId, [tKey]);
  if ((regSummary?.totalRegistered || 0) < 500) return null;
  return awardDailyActivity(guild.id, userId, 'daily500');
}

// ── Cookie & Clover OwO Detection (Only to Owner ID 906758096037232690) ──
// Clover confirmations have no sender mention in OwO's reply, so we buffer
// `w clover 906758096037232690` command timestamps strictly for timing correlation;
// we NEVER award rewards from user messages alone — only OwO's confirmed replies.
function recordUserEconCommand(message) {
  if (!message?.guild || message.author?.bot || !message.content) return;
  const trimmed = message.content.trim();
  const cloverRegex = new RegExp(`^(?:owo|w)\\s+clover\\s+(?:<@!?${ECON_TARGET_OWNER_ID}>|${ECON_TARGET_OWNER_ID})(?:\\s|$)`, 'i');
  if (!cloverRegex.test(trimmed)) return;

  const key = `${message.guild.id}:${message.channel.id}`;
  const now = Date.now();
  const list = (recentEconCmds.get(key) || []).filter(item => now - item.ts < 20_000);
  list.push({ userId: message.author.id, ts: now });
  recentEconCmds.set(key, list.slice(-15));
}

async function isCloverRecipientOwner(message, recipientText) {
  const cleanRecip = String(recipientText || '').trim().toLowerCase();
  if (!cleanRecip) return false;
  if (cleanRecip === `<@${ECON_TARGET_OWNER_ID}>` || cleanRecip === `<@!${ECON_TARGET_OWNER_ID}>`) return true;

  const ownerMember = message.guild.members.cache.get(ECON_TARGET_OWNER_ID)
    || await message.guild.members.fetch(ECON_TARGET_OWNER_ID).catch(() => null);
  const ownerUser = ownerMember?.user || message.client?.users?.cache?.get(ECON_TARGET_OWNER_ID);
  const candidates = new Set(['zekru.', 'zekru']);
  if (ownerMember?.displayName) candidates.add(ownerMember.displayName.toLowerCase());
  if (ownerMember?.nickname) candidates.add(ownerMember.nickname.toLowerCase());
  if (ownerUser?.username) candidates.add(ownerUser.username.toLowerCase());
  if (ownerUser?.globalName) candidates.add(ownerUser.globalName.toLowerCase());
  return candidates.has(cleanRecip);
}

async function resolveCloverSenderId(message) {
  if (message.reference?.messageId) {
    const refMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
    if (refMsg?.author && !refMsg.author.bot) {
      const cloverRegex = new RegExp(`^(?:owo|w)\\s+clover\\s+(?:<@!?${ECON_TARGET_OWNER_ID}>|${ECON_TARGET_OWNER_ID})(?:\\s|$)`, 'i');
      if (cloverRegex.test(refMsg.content?.trim() || '')) {
        return refMsg.author.id;
      }
    }
  }

  const key = `${message.guild.id}:${message.channel.id}`;
  const now = Date.now();
  const valid = (recentEconCmds.get(key) || []).filter(item => now - item.ts < 20_000);
  if (!valid.length) return null;

  // Tie to earliest unmatched user clover command in the last 20s and consume it
  const matched = valid.shift();
  recentEconCmds.set(key, valid);
  return matched.userId;
}

async function handleOwOEconMessage(message, cfg) {
  if (!message?.guild || !message.content) return false;
  if (DB.isCategoryIgnored(message.guild.id, 'economy', message.channel.id)) return false;

  const rawText = [
    message.content,
    ...(message.embeds || []).flatMap(e => [e.title, e.description]),
  ].filter(Boolean).join('\n');
  if (!rawText) return false;

  const text = stripMarkdownEmphasis(rawText);
  if (/\b(?:already sent|please wait|cooldown|can'?t send|cannot send|don'?t have any|no cookies?|no clovers?|yourself|doesn'?t want|wait\s+\d)\b/i.test(text)) {
    return false;
  }

  // 1. Cookie / Rep confirmation: "**<a:cookieeat:...> | <@906758096037232690>**! You got a cookie from **<@SENDER>**!"
  const cookieMatch = text.match(/<@!?(\d{17,20})>\s*!\s*You got a cookie from\s*<@!?(\d{17,20})>/i);
  if (cookieMatch) {
    const recipientId = cookieMatch[1];
    const senderId = cookieMatch[2];
    if (recipientId !== ECON_TARGET_OWNER_ID || senderId === ECON_TARGET_OWNER_ID) return false;

    awardDailyActivity(message.guild.id, senderId, 'cookie');
    await reactWithCustomEmoji(message, cfg, 'zheart', '❤️');
    return true;
  }

  // 2. Clover confirmation: "<a:clover:...> **| zekru.**, you have received 1 clover, best of luck! <:cat1:...>"
  const cloverMatch = text.match(/\|\s*([^\n,]+?)\s*,\s*you have received\s+\d+\s+clovers?,\s*best of luck!/i);
  if (cloverMatch) {
    const isForOwner = await isCloverRecipientOwner(message, cloverMatch[1]);
    if (!isForOwner) return false;

    const senderId = await resolveCloverSenderId(message);
    if (!senderId || senderId === ECON_TARGET_OWNER_ID) return false;

    awardDailyActivity(message.guild.id, senderId, 'clover');
    await reactWithCustomEmoji(message, cfg, 'zsip', '🍵');
    return true;
  }

  return false;
}

// ── Random Free Drop Spawner ────────────────────────────────────
function pickWeightedRarity(rarities) {
  const entries = ECON_RARITY_ORDER.map(key => ({ key, weight: Math.max(0, Number(rarities?.[key] || 0)) }));
  const total = entries.reduce((sum, e) => sum + e.weight, 0);
  if (total <= 0) return 'common';
  let roll = Math.random() * total;
  for (const e of entries) {
    roll -= e.weight;
    if (roll <= 0) return e.key;
  }
  return entries[entries.length - 1].key;
}

function clearDropTimer(guildId) {
  const existing = dropTimers.get(guildId);
  if (existing) {
    if (typeof existing.cancel === 'function') existing.cancel();
    else clearTimeout(existing);
    dropTimers.delete(guildId);
  }
}

function scheduleNextDrop(guild, customDelayMs = null) {
  clearDropTimer(guild.id);
  const econCfg = getEconConfig(guild.id);
  if (!econCfg.drop_enabled || !econCfg.drop_channel_id) {
    const cur = DB.getEconDropState(guild.id);
    DB.setEconDropState(guild.id, { ...cur, next_drop_at: null });
    return null;
  }

  const minMs = Math.max(60_000, econCfg.min_interval_min * 60_000);
  const maxMs = Math.max(minMs, econCfg.max_interval_min * 60_000);
  const delayMs = typeof customDelayMs === 'number'
    ? Math.max(5_000, customDelayMs)
    : minMs + Math.floor(Math.random() * (maxMs - minMs + 1));

  const nextAt = Date.now() + delayMs;
  const cur = DB.getEconDropState(guild.id);
  DB.setEconDropState(guild.id, { ...cur, next_drop_at: nextAt });

  const handle = longSetTimeout(async () => {
    dropTimers.delete(guild.id);
    const liveGuild = activeClient?.guilds?.cache?.get(guild.id) || guild;
    const latestCfg = getEconConfig(guild.id);
    if (!latestCfg.drop_enabled || !latestCfg.drop_channel_id) return;
    await spawnFreeDrop(liveGuild, { forced: false }).catch(err =>
      console.error(`[Economy] Auto drop spawn failed in ${guild.id}:`, err.message)
    );
  }, delayMs);

  dropTimers.set(guild.id, handle);
  return nextAt;
}

async function spawnFreeDrop(guild, { forced = false, rarityOverride = null, byUserId = null } = {}) {
  const cfg = DB.getConfig(guild.id);
  const econCfg = getEconConfig(guild.id);
  if (!econCfg.drop_channel_id) return { ok: false, error: 'Drop channel is not configured. Run `/economy setup` first.' };
  if (!forced && !econCfg.drop_enabled) return { ok: false, error: 'Free drops are disabled.' };

  const ch = guild.channels.cache.get(econCfg.drop_channel_id)
    || await guild.channels.fetch(econCfg.drop_channel_id).catch(() => null);
  if (!ch?.isTextBased?.()) return { ok: false, error: 'Configured drop channel could not be found.' };

  const rarity = rarityOverride && ECON_RARITY_META[rarityOverride]
    ? rarityOverride
    : pickWeightedRarity(econCfg.rarities);
  const meta = ECON_RARITY_META[rarity];
  const src = econCfg.sources[meta.sourceKey];

  if (!forced && (!src?.enabled || src.reward <= 0)) {
    // Still reschedule cleanly even if the rolled rarity source was disabled
    const nextAt = scheduleNextDrop(guild);
    return { ok: false, error: `${meta.label} drop source is disabled.`, nextAt };
  }

  const reward     = Math.max(1, src?.reward || meta.defaultReward);
  const dropId     = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const bill       = getEmoji(cfg, 'dikebill');
  const tierEmoji  = getEmoji(cfg, meta.emojiKey);
  const twinkle    = getEmoji(cfg, 'twinkle');
  const kitty      = getEmoji(cfg, 'kittybow');
  const flame      = getEmoji(cfg, 'whiteflame');
  const flare      = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const giveaway   = getEmoji(cfg, 'giveaway');
  const minimal    = isMinimalStyle(cfg);
  const pingFooter = econCfg.drop_role_id ? `\n\n||<@&${econCfg.drop_role_id}>||` : '';

  const content = minimal
    ? `${tierEmoji}   **free drop**  ·  ${meta.label.toLowerCase()}\n` +
      `${bill}   **+${fmt(reward)}** dike coins  —  *first to claim gets it*${pingFooter}`
    : `## ${twinkle}   A Free Dike Coin Drop Appeared!   ${kitty}\n\n` +
      `${tierEmoji}   **Tier**  ⋮  *${meta.label}*\n` +
      `${bill}   **Reward**  ⋮  **${fmt(reward)}** Dike Coins\n\n` +
      `${flame}   *First member to tap **Claim Drop** below collects it!*   ${flare}` +
      pingFooter;

  const btn = new ButtonBuilder()
    .setCustomId(`econ:dropclaim:${dropId}`)
    .setLabel(minimal ? 'claim' : 'Claim Drop')
    .setStyle(ButtonStyle.Success);
  const giveawayObj = parseEmojiObject(giveaway);
  if (giveawayObj) btn.setEmoji(giveawayObj);

  const sent = await ch.send({
    content,
    components: [new ActionRowBuilder().addComponents(btn)],
    allowedMentions: econCfg.drop_role_id ? { roles: [econCfg.drop_role_id] } : { parse: [] },
  }).catch(() => null);

  if (!sent) return { ok: false, error: 'Failed to post drop message (check bot permissions in the drop channel).' };

  DB.setEconDropState(guild.id, {
    last_drop_at: Date.now(),
    next_drop_at: null,
    active_drop: {
      id: dropId,
      rarity,
      reward,
      channel_id: ch.id,
      message_id: sent.id,
      created_at: Date.now(),
      forced_by: byUserId || null,
      claimed_by: null,
      claimed_at: null,
    },
  });

  const nextAt = scheduleNextDrop(guild);
  return { ok: true, dropId, rarity, reward, channelId: ch.id, messageId: sent.id, nextAt };
}

async function handleDropClaimButton(interaction) {
  if (!interaction.guild || !interaction.member) return;
  if (getEconConfig(interaction.guild.id).ignored_drop_users.includes(interaction.user.id)) {
    await interaction.deferUpdate().catch(() => {});
    return;
  }
  const member = interaction.member?.roles?.cache
    ? interaction.member
    : await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  if (member?.roles?.cache?.has(BANNED_FROM_REWARD_ROLE_ID)) {
    const expiresAt = DB.getRewardBanExpiry(interaction.guild.id, interaction.user.id, BANNED_FROM_REWARD_ROLE_ID);
    const expLine = expiresAt
      ? `\n⏳ **Ban expires:** <t:${Math.floor(expiresAt / 1000)}:R> *(<t:${Math.floor(expiresAt / 1000)}:f>)*`
      : '';
    return replyV2(
      interaction,
      v2Notice(
        `🚫 You are currently **banned from reward** (<@&${BANNED_FROM_REWARD_ROLE_ID}>) and cannot claim Free Drops.${expLine}`,
        COLOR_DANGER
      ),
      { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
    );
  }
  const dropId = interaction.customId.slice('econ:dropclaim:'.length);
  if (claimingDropIds.has(dropId)) {
    return replyV2(interaction, v2Notice('⏳ Someone is already claiming this drop — try the next one!'), {
      ephemeral: true, guildId: interaction.guild.id,
    });
  }

  claimingDropIds.add(dropId);
  try {
    const guild = interaction.guild;
    const cfg = DB.getConfig(guild.id);
    const dropState = DB.getEconDropState(guild.id);
    const active = dropState?.active_drop;

    if (!active || active.id !== dropId) {
      return replyV2(interaction, v2Notice('⚠️ This drop is no longer active.'), {
        ephemeral: true, guildId: guild.id,
      });
    }
    if (active.claimed_by) {
      return replyV2(interaction, v2Notice(`⌛ Too late! <@${active.claimed_by}> already claimed this drop.`), {
        ephemeral: true, allowedMentions: { parse: [] }, guildId: guild.id,
      });
    }

    const econCfg = getEconConfig(guild.id);
    const meta = ECON_RARITY_META[active.rarity] || ECON_RARITY_META.common;
    const src = econCfg.sources[meta.sourceKey];
    if (!src?.enabled && !active.forced_by) {
      return replyV2(interaction, v2Notice('⚠️ This drop tier was disabled by an administrator.'), {
        ephemeral: true, guildId: guild.id,
      });
    }

    const reward = active.reward;
    const userId = interaction.user.id;

    // Persist claim & credit wallet atomically
    DB.setEconDropState(guild.id, {
      ...dropState,
      active_drop: { ...active, claimed_by: userId, claimed_at: Date.now() },
    });

    const wallet = getSyncedWallet(guild.id, userId);
    wallet.balance += reward;
    wallet.lifetime_earned += reward;
    wallet.drops_claimed += 1;
    wallet.drop_counts[active.rarity] = (wallet.drop_counts[active.rarity] || 0) + 1;
    wallet.daily.drops_today += 1;
    wallet.source_totals[meta.sourceKey] = (wallet.source_totals[meta.sourceKey] || 0) + reward;
    DB.saveEconWallet(guild.id, userId, wallet);
    DB.addEconTransaction({
      guildId: guild.id,
      userId,
      kind: `drop_${active.rarity}`,
      coins: reward,
      note: `${meta.label} Free Drop`,
    });

    const bill      = getEmoji(cfg, 'dikebill');
    const tierEmoji = getEmoji(cfg, meta.emojiKey);
    const vouched   = getEmoji(cfg, 'vouched');
    const yey       = getEmoji(cfg, 'yey');
    const plove     = getEmoji(cfg, 'plove');
    const flame     = getEmoji(cfg, 'whiteflame');
    const flare     = getStyleEmoji(cfg, 'sparkle', 'softFlare');
    const minimal   = isMinimalStyle(cfg);

    const claimedBtn = new ButtonBuilder()
      .setCustomId(`econ:dropclaim:${dropId}`)
      .setLabel(`${minimal ? 'claimed by' : 'Claimed by'} ${interaction.user.username}`.slice(0, 80))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true);

    const updatedContent = minimal
      ? `${vouched}   **drop claimed**  ·  ${meta.label.toLowerCase()}\n` +
        `<@${userId}> collected **+${fmt(reward)}** ${bill}`
      : `## ${vouched}   ${meta.label} Drop Claimed!   ${yey}\n\n` +
        `${plove}   **Winner**  ⋮  <@${userId}>\n` +
        `${tierEmoji}   **Tier**  ⋮  *${meta.label}*\n` +
        `${bill}   **Collected**  ⋮  **+${fmt(reward)}** Dike Coins\n\n` +
        `${flame}   *Stay tuned for the next random drop!*   ${flare}`;

    await interaction.message.edit({
      content: updatedContent,
      components: [new ActionRowBuilder().addComponents(claimedBtn)],
      allowedMentions: { parse: [] },
    }).catch(() => {});

    return replyV2(
      interaction,
      v2Notice(
        minimal
          ? `${vouched}   claimed **+${fmt(reward)}** ${bill} *(${meta.label.toLowerCase()})*  ·  balance: **${isOwner(userId) ? '∞' : fmt(wallet.balance)}**`
          : `${vouched}   Claimed **+${fmt(reward)}** ${bill} from the ${tierEmoji} **${meta.label} Drop**!\n\n` +
            `${flare}   **New Wallet Balance**  ⋮  **${isOwner(userId) ? '∞' : fmt(wallet.balance)}** Dike Coins`
      ),
      { ephemeral: true, allowedMentions: { parse: [] }, guildId: guild.id }
    );
  } finally {
    claimingDropIds.delete(dropId);
  }
}

function initEconomyScheduler(client) {
  activeClient = client;
  for (const guild of client.guilds.cache.values()) {
    const econCfg = getEconConfig(guild.id);
    if (!econCfg.drop_enabled || !econCfg.drop_channel_id) continue;
    const dropState = DB.getEconDropState(guild.id);
    const remaining = dropState?.next_drop_at ? dropState.next_drop_at - Date.now() : null;
    if (remaining !== null && remaining > 5_000) {
      scheduleNextDrop(guild, remaining);
    } else if (dropState?.next_drop_at && remaining <= 5_000) {
      scheduleNextDrop(guild, 10_000);
    } else {
      scheduleNextDrop(guild);
    }
  }
}

// ── Wallet, Conversion & /earn UI ───────────────────────────────
function buildWalletComponents(guild, user, cfg = null, { readOnly = false } = {}) {
  cfg = cfg || DB.getConfig(guild.id);
  syncDaily500IfEligible(guild, user);
  const wallet = getSyncedWallet(guild.id, user.id);
  const bill = getEmoji(cfg, 'dikebill');
  const cw = getEmoji(cfg, 'cowoncy');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const ownerInfinite = isOwner(user.id);
  const minimal = isMinimalStyle(cfg);

  const convertibleCoins = Math.floor(wallet.balance / ECON_CONVERSION_BLOCK) * ECON_CONVERSION_BLOCK;
  const remainingNeeded = Math.max(0, ECON_CONVERSION_BLOCK - wallet.balance);

  if (minimal) {
    const innerRows = [];
    if (!readOnly && !ownerInfinite) {
      const convertBtn = new ButtonBuilder()
        .setCustomId(`econ:convert_prompt:${guild.id}:${user.id}`)
        .setLabel(convertibleCoins >= ECON_CONVERSION_BLOCK ? `convert ${fmt(convertibleCoins)} coins` : 'convert (need 100)')
        .setStyle(ButtonStyle.Success)
        .setDisabled(convertibleCoins < ECON_CONVERSION_BLOCK);
      const billObj = parseEmojiObject(bill);
      if (billObj) convertBtn.setEmoji(billObj);
      innerRows.push(new ActionRowBuilder().addComponents(convertBtn));
    }
    const minStatus = ownerInfinite
      ? ''
      : (convertibleCoins >= ECON_CONVERSION_BLOCK
          ? `\n**ready**  ·  **${fmt(convertibleCoins)}** ${bill} → **${formatCowoncyValue(convertibleCoins)}** ${cw}`
          : `\n**remaining**  ·  **${fmt(remainingNeeded)}** more needed *(min 100)*`);

    return v2Panel({
      title: `${bill}   **${user.username}'s wallet**`,
      subtitle: 'dike coin balance & cowoncy conversion',
      body:
        `**balance**  ·  ${ownerInfinite ? `∞` : `${bill} **${fmt(wallet.balance)}**`}   |   **cowoncy**  ·  ${ownerInfinite ? `∞` : `${cw} **${formatCowoncyValue(wallet.balance)}**`}\n` +
        `**rate**  ·  **1** ${bill} = **5,000** ${cw} *(100 = 500,000)*` +
        minStatus,
      innerRows,
      footer: readOnly ? `staff wallet view for ${user.username}` : `converts in 100-coin increments`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  const balanceDisplay = ownerInfinite
    ? `∞`
    : `${bill} **${fmt(wallet.balance)}** Dike Coins`;

  const cowoncyEquivDisplay = ownerInfinite
    ? `∞`
    : `${cw} **${formatCowoncyValue(wallet.balance)}** Cowoncy`;

  const statusLine = ownerInfinite
    ? ''
    : (convertibleCoins >= ECON_CONVERSION_BLOCK
      ? `${sp}   **Ready to Convert** ⋮ **${fmt(convertibleCoins)}** ${bill} → **${formatCowoncyValue(convertibleCoins)}** ${cw}\n`
      : `${sp}   **Coins Remaining** ⋮ **${fmt(remainingNeeded)}** Dike Coins needed\n`);

  const body =
    `### ${bill}   ·   ***Dike Wallet***\n\n` +
    `${sp}   **Dike Coins** ⋮ ${balanceDisplay}\n` +
    `${sp}   **Cowoncy Equivalent** ⋮ ${cowoncyEquivDisplay}\n` +
    `${sp}   **Conversion Rate** ⋮ **1** ${bill} = **5,000** ${cw} *(100 = 500,000)*\n` +
    `${sp}   **Conversion Requirement** ⋮ **100** Dike Coins\n` +
    `${statusLine}\n` +
    `${loopDivider(cfg)}`;

  const innerRows = [];
  if (!readOnly && !ownerInfinite) {
    const convertBtn = new ButtonBuilder()
      .setCustomId(`econ:convert_prompt:${guild.id}:${user.id}`)
      .setLabel(convertibleCoins >= ECON_CONVERSION_BLOCK ? `Convert ${fmt(convertibleCoins)} Coins` : 'Convert (Need 100)')
      .setStyle(ButtonStyle.Success)
      .setDisabled(convertibleCoins < ECON_CONVERSION_BLOCK);
    const billObj = parseEmojiObject(bill);
    if (billObj) convertBtn.setEmoji(billObj);
    innerRows.push(new ActionRowBuilder().addComponents(convertBtn));
  }

  return v2Panel({
    title: spacedTitle(cfg, `${user.username}'s Wallet`, 'dikebill'),
    subtitle: spacedSubtitle(cfg, 'Dike Coin Balance & OwO Cowoncy Conversion'),
    body,
    innerRows,
    footer: readOnly
      ? `Staff wallet inspection for ${user.username}`
      : `Conversions process in 100-coin increments · Excess coins stay in your wallet`,
    accentColor: getEmbedColor(cfg),
  });
}

async function handleWalletButtonInteraction(interaction) {
  if (!interaction.guild || !interaction.isButton()) return false;
  if (!interaction.customId.startsWith('econ:convert_')) return false;

  const parts = interaction.customId.split(':');
  const action = parts[1]; // convert_prompt | convert_confirm | convert_cancel
  const guildId = parts[2];
  const ownerId = parts[3];

  if (interaction.guild.id !== guildId) return true;
  if (interaction.user.id !== ownerId) {
    await replyV2(interaction, v2Notice(`❌ Only <@${ownerId}> can use this wallet button.`, COLOR_DANGER), {
      ephemeral: true, allowedMentions: { parse: [] }, guildId,
    });
    return true;
  }

  const cfg = DB.getConfig(guildId);
  const bill = getEmoji(cfg, 'dikebill');
  const cw = getEmoji(cfg, 'cowoncy');

  if (action === 'convert_cancel') {
    await interaction.update(v2Payload(buildWalletComponents(interaction.guild, interaction.user, cfg), {
      allowedMentions: { parse: [] }, guildId,
    })).catch(() => {});
    return true;
  }

  const wallet = getSyncedWallet(guildId, ownerId);
  const coinsToConvert = Math.floor(wallet.balance / ECON_CONVERSION_BLOCK) * ECON_CONVERSION_BLOCK;
  if (isOwner(ownerId) || coinsToConvert < ECON_CONVERSION_BLOCK) {
    await replyV2(interaction, v2Notice('⚠️ You need at least **100** Dike Coins to convert.', COLOR_WARNING), {
      ephemeral: true, guildId,
    });
    return true;
  }

  const cowoncyAmount = coinsToConvert * ECON_COWONCY_PER_COIN;

  if (action === 'convert_prompt') {
    const minimal = isMinimalStyle(cfg);
    const confirmRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`econ:convert_confirm:${guildId}:${ownerId}`)
        .setLabel(minimal ? `confirm (${fmt(coinsToConvert)} → ${fmt(cowoncyAmount)})` : `Confirm (${fmt(coinsToConvert)} Coins → ${fmt(cowoncyAmount)} Cowoncy)`)
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`econ:convert_cancel:${guildId}:${ownerId}`)
        .setLabel(minimal ? 'cancel' : 'Cancel')
        .setStyle(ButtonStyle.Secondary)
    );
    const remainingAfter = wallet.balance - coinsToConvert;
    await interaction.update(v2Payload(v2Panel({
      title: minimal ? `${bill}   **confirm conversion**` : spacedTitle(cfg, 'Confirm Wallet Conversion', 'dikebill'),
      subtitle: minimal ? '100-coin increments only' : spacedSubtitle(cfg, 'Complete 100-coin increments only'),
      body: minimal
        ? `· **convert**  —  **${fmt(coinsToConvert)}** ${bill}\n` +
          `· **receive**  —  **${formatCowoncyValue(coinsToConvert)}** ${cw}\n` +
          `· **after**  —  **${fmt(remainingAfter)}** ${bill}`
        : `• **Convert** ⋮ **${fmt(coinsToConvert)}** ${bill} Dike Coins\n` +
          `• **Receive** ⋮ **${formatCowoncyValue(coinsToConvert)}** ${cw} OwO Cowoncy\n` +
          `• **Wallet After** ⋮ **${fmt(remainingAfter)}** ${bill} Dike Coins\n\n` +
          `${loopDivider(cfg)}`,
      innerRows: [confirmRow],
      dividers: !minimal,
      accentColor: minimal ? getEmbedColor(cfg) : COLOR_WARNING,
    }), { allowedMentions: { parse: [] }, guildId })).catch(() => {});
    return true;
  }

  if (action === 'convert_confirm') {
    const lockKey = `${guildId}:${ownerId}`;
    if (convertingUsers.has(lockKey)) {
      await replyV2(interaction, v2Notice('⏳ Conversion is already in progress.'), { ephemeral: true, guildId });
      return true;
    }
    convertingUsers.add(lockKey);
    try {
      const freshWallet = getSyncedWallet(guildId, ownerId);
      const validCoins = Math.floor(freshWallet.balance / ECON_CONVERSION_BLOCK) * ECON_CONVERSION_BLOCK;
      if (validCoins < ECON_CONVERSION_BLOCK) {
        await interaction.update(v2Payload(buildWalletComponents(interaction.guild, interaction.user, cfg), {
          allowedMentions: { parse: [] }, guildId,
        })).catch(() => {});
        await interaction.followUp(v2Payload(v2Notice('⚠️ Insufficient Dike Coins for conversion.', COLOR_WARNING), {
          ephemeral: true, guildId,
        })).catch(() => {});
        return true;
      }

      const validCowoncy = validCoins * ECON_COWONCY_PER_COIN;
      const payoutChId = resolvePayoutChannelId(cfg);
      const payoutCh = payoutChId
        ? (interaction.guild.channels.cache.get(payoutChId) || await interaction.guild.channels.fetch(payoutChId).catch(() => null))
        : null;

      if (!payoutCh?.isTextBased?.()) {
        await replyV2(
          interaction,
          v2Notice('❌ No payout channel is configured yet — your Dike Coins were **not** deducted. Ask an Admin to set `/setup pc payout` or `/setup vouch payout`.', COLOR_DANGER),
          { ephemeral: true, guildId }
        );
        return true;
      }

      const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
      const sentNotice = await sendV2(payoutCh, v2Panel({
        title: spacedTitle(cfg, 'Dike Coin Conversion', 'dikebill'),
        body:
          `${sp}   **Player ID** ⋮ \`${ownerId}\` (<@${ownerId}>)\n` +
          `${sp}   **Action** ⋮ Wallet Convert button\n` +
          `${sp}   **Converted** ⋮ **${fmt(validCoins)}** ${bill} Dike Coins\n` +
          `${sp}   **Received** ⋮ **${formatCowoncyValue(validCoins)}** ${cw} Cowoncy\n` +
          `${sp}   **Status** ⋮ Successful\n\n` +
          `${loopDivider(cfg)}\n` +
          `**Pay command** ⋮ \`owo give <@${ownerId}> ${validCowoncy}\`\n` +
          `<@${ECON_TARGET_OWNER_ID}>`,
        accentColor: COLOR_SUCCESS,
      }), { allowedMentions: { users: [ECON_TARGET_OWNER_ID] }, guildId });

      if (!sentNotice) {
        await replyV2(
          interaction,
          v2Notice('❌ Failed to send conversion payout notification — your Dike Coins were **not** deducted.', COLOR_DANGER),
          { ephemeral: true, guildId }
        );
        return true;
      }

      // Deduct balance only AFTER transaction notification succeeded (lifetime_earned unchanged)
      freshWallet.balance -= validCoins;
      freshWallet.converted_coins += validCoins;
      freshWallet.cowoncy_received += validCowoncy;
      DB.saveEconWallet(guildId, ownerId, freshWallet);
      DB.addEconTransaction({
        guildId,
        userId: ownerId,
        kind: 'convert',
        coins: -validCoins,
        cowoncy: validCowoncy,
        note: `Converted ${validCoins} Dike Coins → ${validCowoncy} Cowoncy`,
      });

      await interaction.update(v2Payload(buildWalletComponents(interaction.guild, interaction.user, cfg), {
        allowedMentions: { parse: [] }, guildId,
      })).catch(() => {});

      await interaction.followUp(v2Payload(
        v2Notice(`✅ Converted **${fmt(validCoins)}** ${bill} Dike Coins into **${formatCowoncyValue(validCoins)}** ${cw} Cowoncy! Payout sent in <#${payoutCh.id}>.`, COLOR_SUCCESS),
        { ephemeral: true, allowedMentions: { parse: [] }, guildId }
      )).catch(() => {});
      return true;
    } finally {
      convertingUsers.delete(lockKey);
    }
  }
  return true;
}

function buildEarnComponents(guild, memberOrUser, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const userId = memberOrUser.id;
  syncDaily500IfEligible(guild, memberOrUser);

  const econCfg = getEconConfig(guild.id);
  const wallet = getSyncedWallet(guild.id, userId);
  const bill = getEmoji(cfg, 'dikebill');
  const yes = getEmoji(cfg, 'checkBlk');
  const no = getEmoji(cfg, 'cross');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  const minimal = isMinimalStyle(cfg);
  let earnedToday = 0;
  let remainingToday = 0;
  const activityLines = [];

  const regToday = DB.getVerifiedGrindSummaryForDays(guild.id, userId, [todayKey()])?.totalRegistered || 0;

  for (const key of ECON_ACTIVITY_ORDER) {
    const src = econCfg.sources[key];
    const done = Boolean(wallet.daily.completed[key]);
    if (!src.enabled) {
      activityLines.push(minimal ? `· **${src.label.toLowerCase()}**  —  *disabled*` : `• **${src.label}** ⋮ *Disabled by Admin*`);
      continue;
    }
    if (done) {
      earnedToday += src.reward;
      activityLines.push(minimal ? `${yes}   **${src.label.toLowerCase()}**  ·  done *(+${fmt(src.reward)} ${bill})*` : `${yes}   **${src.label}** ⋮ **Completed** *(+${fmt(src.reward)} ${bill})*`);
    } else {
      remainingToday += src.reward;
      const progress = key === 'daily500' ? ` (\`${fmt(regToday)}/500\`)` : '';
      activityLines.push(minimal ? `${no}   **${src.label.toLowerCase()}**  ·  pending${progress} *(+${fmt(src.reward)} ${bill})*` : `${no}   **${src.label}** ⋮ Not completed${progress} *(+${fmt(src.reward)} ${bill})*`);
    }
  }

  if (minimal) {
    return v2Panel({
      title: `${bill}   **daily progress**`,
      subtitle: 'resets daily at 00:00 pt',
      body:
        `${activityLines.join('\n')}\n\n` +
        `**summary**\n` +
        `· **earned today**  —  **${fmt(earnedToday)}** ${bill}   |   **remaining**  —  **${fmt(remainingToday)}** ${bill}\n` +
        `· **drops claimed today**  —  **${fmt(wallet.daily.drops_today)}**\n\n` +
        `**quick send** *(no ping needed)*\n` +
        `· **cookie**  —  \`w cookie ${ECON_TARGET_OWNER_ID}\`\n` +
        `· **clover**  —  \`w clover ${ECON_TARGET_OWNER_ID}\``,
      footer: 'run /wallet to view balance & convert at 100 coins',
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  const body =
    `### ${bill}   ·   ***Daily Progress***\n\n` +
    `${activityLines.join('\n')}\n\n` +
    `${sp}   **Earned today** ⋮ **${fmt(earnedToday)}** ${bill} Dike Coins\n` +
    `${sp}   **Remaining daily rewards** ⋮ **${fmt(remainingToday)}** ${bill} Dike Coins\n` +
    `${sp}   **Free drops claimed today** ⋮ **${fmt(wallet.daily.drops_today)}**\n\n` +
    `### ${getEmoji(cfg, 'noted')}   ·   ***Quick Send Commands (No Ping Needed)***\n` +
    `• **Cookie** ⋮ \`w cookie ${ECON_TARGET_OWNER_ID}\`\n` +
    `• **Clover** ⋮ \`w clover ${ECON_TARGET_OWNER_ID}\`\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Dike Earnings — Daily Progress', 'dikebill'),
    subtitle: spacedSubtitle(cfg, 'Daily activities reset at 00:00 PT alongside OwO'),
    body,
    footer: `Check /wallet to view balance & convert at 100 Dike Coins`,
    accentColor: getEmbedColor(cfg),
  });
}

// ── Shared Economy Section for Profile & Whois ──────────────────
function buildEconomySectionBody(guildId, userId, cfg = null) {
  cfg = cfg || DB.getConfig(guildId);
  const wallet = getSyncedWallet(guildId, userId);
  const bill = getEmoji(cfg, 'dikebill');
  const cw = getEmoji(cfg, 'cowoncy');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const ownerInfinite = isOwner(userId);

  if (isMinimalStyle(cfg)) {
    const dropLines = ECON_RARITY_ORDER.map(rKey => {
      const meta = ECON_RARITY_META[rKey];
      const count = wallet.drop_counts?.[rKey] || 0;
      return `${getEmoji(cfg, meta.emojiKey)}   **${meta.label.toLowerCase()}**  ·  \`${fmt(count)}\``;
    }).join('\n');

    return (
      `**wallet**\n` +
      `· **balance**  —  ${ownerInfinite ? `∞ ${bill}` : `${bill} **${fmt(wallet.balance)}**`}   |   **lifetime**  —  **${fmt(wallet.lifetime_earned)}** ${bill}\n` +
      `· **converted**  —  **${fmt(wallet.converted_coins)}** ${bill}   |   **cowoncy**  —  ${cw} **${fmt(wallet.cowoncy_received)}**\n\n` +
      `**drop collection (${fmt(wallet.drops_claimed)} total)**\n` +
      `${dropLines}\n\n` +
      `-# lifetime value: ${fmt(wallet.lifetime_earned)} ${bill} = ${formatCowoncyValue(wallet.lifetime_earned)} ${cw}`
    );
  }

  const dropLines = ECON_RARITY_ORDER.map(rKey => {
    const meta = ECON_RARITY_META[rKey];
    const count = wallet.drop_counts?.[rKey] || 0;
    return `${getEmoji(cfg, meta.emojiKey)}   **${meta.label}** ⋮ \`${fmt(count)}\``;
  }).join('\n');

  return (
    `### ${bill}   ·   ***Wallet***\n` +
    `${sp}   **Balance** ⋮ ${ownerInfinite ? `∞ ${bill}` : `${bill} **${fmt(wallet.balance)}** Dike Coins`}\n` +
    `${sp}   **Lifetime Earnings** ⋮ ${bill} **${fmt(wallet.lifetime_earned)}** Dike Coins\n` +
    `${sp}   **Converted** ⋮ ${bill} **${fmt(wallet.converted_coins)}** Dike Coins\n` +
    `${sp}   **Cowoncy Received** ⋮ ${cw} **${fmt(wallet.cowoncy_received)}**\n\n` +
    `### ${getEmoji(cfg, 'tierMytic')}   ·   ***Drop Collection (${fmt(wallet.drops_claimed)} Total)***\n` +
    `${dropLines}\n\n` +
    `${sp}   **Lifetime Earnings Value** ⋮ **${fmt(wallet.lifetime_earned)}** ${bill} = **${formatCowoncyValue(wallet.lifetime_earned)}** ${cw}`
  );
}

// ── Player-to-Player & Owner /give ──────────────────────────────
async function handleGiveCoins(target, senderUser, recipientUser, rawAmount) {
  const guild = target.guild;
  if (!guild) return;
  const cfg = DB.getConfig(guild.id);
  const econCfg = getEconConfig(guild.id);
  const bill = getEmoji(cfg, 'dikebill');

  if (!econCfg.transfers_enabled && !isOwner(senderUser.id)) {
    const senderMember = target.member || await guild.members.fetch(senderUser.id).catch(() => null);
    const staffHint = isAuthorized(senderMember, cfg) ? ' *(Staff can still use `/gift` or `-gift`.)*' : '';
    return replyV2(
      target,
      v2Notice(`❌ Player-to-player Dike Coin trading & transfers are currently **disabled**.${staffHint}`, COLOR_DANGER),
      { ephemeral: true, guildId: guild.id }
    );
  }

  if (!recipientUser || recipientUser.bot) {
    return replyV2(target, v2Notice('❌ You can only give Dike Coins to human members.', COLOR_DANGER), {
      ephemeral: true, guildId: guild.id,
    });
  }
  if (recipientUser.id === senderUser.id) {
    return replyV2(target, v2Notice('❌ You cannot give Dike Coins to yourself.', COLOR_DANGER), {
      ephemeral: true, guildId: guild.id,
    });
  }

  const amount = Math.floor(Number(rawAmount));
  if (!Number.isFinite(amount) || amount < 1) {
    return replyV2(target, v2Notice('❌ Enter a valid whole number of at least **1** Dike Coin.', COLOR_DANGER), {
      ephemeral: true, guildId: guild.id,
    });
  }

  const lockKey = `${guild.id}:${senderUser.id}`;
  if (givingUsers.has(lockKey)) {
    return replyV2(target, v2Notice('⏳ Transfer already in progress.'), { ephemeral: true, guildId: guild.id });
  }

  givingUsers.add(lockKey);
  try {
    const ownerInfinite = isOwner(senderUser.id);
    if (!ownerInfinite) {
      const senderWallet = getSyncedWallet(guild.id, senderUser.id);
      if (senderWallet.balance < amount) {
        return replyV2(
          target,
          v2Notice(`❌ Insufficient balance! You only have **${fmt(senderWallet.balance)}** ${bill} Dike Coins.`, COLOR_DANGER),
          { ephemeral: true, guildId: guild.id }
        );
      }
      senderWallet.balance -= amount;
      DB.saveEconWallet(guild.id, senderUser.id, senderWallet);
      DB.addEconTransaction({
        guildId: guild.id,
        userId: senderUser.id,
        kind: 'transfer_out',
        coins: -amount,
        peerId: recipientUser.id,
        note: `Sent to ${recipientUser.username}`,
      });
    }

    const recWallet = creditCoins(guild.id, recipientUser.id, amount, {
      sourceKey: ownerInfinite ? 'owner_gift' : 'transfer_in',
      kind: ownerInfinite ? 'owner_gift' : 'transfer_in',
      peerId: senderUser.id,
      note: ownerInfinite ? `Owner gift from ${senderUser.username}` : `Transfer from ${senderUser.username}`,
      countLifetime: ownerInfinite,
    });

    const senderRemaining = ownerInfinite ? '∞' : fmt(getSyncedWallet(guild.id, senderUser.id).balance);
    return replyV2(target, v2Panel({
      title: spacedTitle(cfg, 'Dike Coin Transfer', 'dikebill'),
      subtitle: spacedSubtitle(cfg, ownerInfinite ? 'Bot Owner Transfer' : 'Player-to-Player Transfer'),
      body:
        `${bill}   **Sent** ⋮ **${fmt(amount)}** ${bill} to <@${recipientUser.id}>\n` +
        `• **Your Balance** ⋮ ${senderRemaining} ${bill}\n` +
        `• **Recipient Balance** ⋮ ${isOwner(recipientUser.id) ? '∞' : fmt(recWallet.balance)} ${bill}\n\n` +
        `${loopDivider(cfg)}`,
      accentColor: COLOR_SUCCESS,
    }), { allowedMentions: { parse: [] }, guildId: guild.id });
  } finally {
    givingUsers.delete(lockKey);
  }
}

// ── Public Wrapped Present Gift (/gift & -gift) ─────────────────
function buildGiftCard(guild, cfg, gift) {
  cfg = cfg || DB.getConfig(guild.id);
  const giftIcon = getEmoji(cfg, 'gift');
  const bowIcon = getStyleEmoji(cfg, 'kittybow', 'softBowTwin');
  const boxIcon = getStyleEmoji(cfg, 'fabledBox', 'softBunnyHappy');
  const starIcon = getStyleEmoji(cfg, 'fabledStar', 'softStarsTrio');
  const heartIcon = getStyleEmoji(cfg, 'zheart', 'softHeartGloss');
  const yeyIcon = getStyleEmoji(cfg, 'yey', 'softBunnyLove');
  const mailIcon = getEmoji(cfg, 'mail');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const bill = getEmoji(cfg, 'dikebill');
  const cw = getEmoji(cfg, 'cowoncy');
  const yes = getEmoji(cfg, 'checkBlk');

  const senderLabel = gift.sender_name || 'Someone';
  const recipientLabel = gift.recipient_name || 'Friend';
  const minimal = isMinimalStyle(cfg);

  if (!gift.unwrapped_at) {
    const openBtn = new ButtonBuilder()
      .setCustomId(`econ:gift_open:${gift.id}`)
      .setLabel(minimal ? 'open present' : 'Open Present')
      .setStyle(ButtonStyle.Success);
    const giftBtnEmoji = parseEmojiObject(giftIcon);
    if (giftBtnEmoji) openBtn.setEmoji(giftBtnEmoji);

    if (minimal) {
      return v2Panel({
        title: `${giftIcon}   **present for ${recipientLabel}**`,
        subtitle: `from ${senderLabel.toLowerCase()}`,
        thumbnailUrl: gift.recipient_avatar || null,
        body:
          `**sealed gift box**\n` +
          `· **from**  —  <@${gift.sender_id}>\n` +
          `· **to**  —  <@${gift.recipient_id}>\n` +
          `· **inside**  —  ||*mystery gift waiting for you*||` +
          (gift.note ? `\n\n> *“${gift.note}”*` : ''),
        innerRows: [new ActionRowBuilder().addComponents(openBtn)],
        footer: `only ${recipientLabel} can unwrap this`,
        dividers: false,
        accentColor: getEmbedColor(cfg),
      });
    }

    const sections = [
      `### ${boxIcon}   ·   ***Sealed Gift Box***   ${bowIcon}\n\n` +
      `• *Wrapped with care — tap **Open Present** below to unwrap your surprise!*\n\n` +
      `${heartIcon}   **From**  ⋮  <@${gift.sender_id}>\n` +
      `${sp}   **To**  ⋮  <@${gift.recipient_id}>\n` +
      `${starIcon}   **Inside**  ⋮  ||*A mystery gift waiting for you!*||` +
      (gift.note ? '' : `\n\n${loopDivider(cfg)}`),
    ];
    if (gift.note) {
      sections.push(`### ${mailIcon}   ·   ***Gift Tag***\n\n> *“${gift.note}”*\n\n${loopDivider(cfg)}`);
    }

    return v2Panel({
      title: spacedTitle(cfg, `A Present For ${recipientLabel}!`, 'gift'),
      subtitle: spacedSubtitle(cfg, `Special Delivery from ${senderLabel}`),
      thumbnailUrl: gift.recipient_avatar || null,
      sections,
      innerRows: [new ActionRowBuilder().addComponents(openBtn)],
      footer: `Only ${recipientLabel} can unwrap this present · Tap Open Present below`,
      accentColor: getEmbedColor(cfg),
    });
  }

  const openedBtn = new ButtonBuilder()
    .setCustomId(`econ:gift_done:${gift.id}`)
    .setLabel(minimal ? 'unwrapped' : 'Unwrapped')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(true);
  const yesObj = parseEmojiObject(yes);
  if (yesObj) openedBtn.setEmoji(yesObj);

  const thanksBtn = new ButtonBuilder()
    .setCustomId(`econ:gift_thanks:${gift.id}`)
    .setLabel(minimal ? (gift.thanked_at ? 'thanks sent' : 'send thanks') : (gift.thanked_at ? 'Thanks Sent' : 'Send Thanks'))
    .setStyle(gift.thanked_at ? ButtonStyle.Secondary : ButtonStyle.Primary)
    .setDisabled(Boolean(gift.thanked_at));
  const heartObj = parseEmojiObject(heartIcon);
  if (heartObj) thanksBtn.setEmoji(heartObj);

  if (minimal) {
    return v2Panel({
      title: `${giftIcon}   **gift unwrapped**`,
      subtitle: `${recipientLabel} opened a present from ${senderLabel}`,
      thumbnailUrl: gift.recipient_avatar || null,
      body:
        `**received**  ·  **${fmt(gift.amount)}** ${bill} *(${formatCowoncyValue(gift.amount)} ${cw})*\n` +
        `· **from**  —  <@${gift.sender_id}>\n` +
        `· **opened by**  —  <@${gift.recipient_id}>` +
        (gift.note ? `\n\n> *“${gift.note}”*` : ''),
      innerRows: [new ActionRowBuilder().addComponents(openedBtn, thanksBtn)],
      footer: gift.thanked_at ? `${recipientLabel} sent thanks` : 'unwrapped successfully',
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  const sections = [
    `### ${yeyIcon}   ·   ***Present Unwrapped!***   ${starIcon}\n\n` +
    `${bill}   **Gift Received**  ⋮  **${fmt(gift.amount)}** Dike Coins\n` +
    `${cw}   **Cowoncy Value**  ⋮  **${formatCowoncyValue(gift.amount)}** Cowoncy\n\n` +
    `${heartIcon}   **Gifted By**  ⋮  <@${gift.sender_id}>\n` +
    `${sp}   **Opened By**  ⋮  <@${gift.recipient_id}>` +
    (gift.note ? '' : `\n\n${loopDivider(cfg)}`),
  ];
  if (gift.note) {
    sections.push(`### ${mailIcon}   ·   ***Gift Note***\n\n> *“${gift.note}”*\n\n${loopDivider(cfg)}`);
  }

  return v2Panel({
    title: spacedTitle(cfg, 'Gift Unwrapped!', 'gift'),
    subtitle: spacedSubtitle(cfg, `${recipientLabel} opened a present from ${senderLabel}`),
    thumbnailUrl: gift.recipient_avatar || null,
    sections,
    innerRows: [new ActionRowBuilder().addComponents(openedBtn, thanksBtn)],
    footer: `Added directly to ${recipientLabel}'s /wallet · Opened <t:${Math.floor(gift.unwrapped_at / 1000)}:R>`,
    accentColor: COLOR_SUCCESS,
  });
}

async function handleGiftCoins(target, senderUser, recipientUser, rawAmount, rawNote = '') {
  const guild = target.guild;
  if (!guild) return;
  const cfg = DB.getConfig(guild.id);
  const econCfg = getEconConfig(guild.id);
  const bill = getEmoji(cfg, 'dikebill');

  if (!econCfg.transfers_enabled && !isOwner(senderUser.id)) {
    const senderMember = target.member || await guild.members.fetch(senderUser.id).catch(() => null);
    if (!isAuthorized(senderMember, cfg)) {
      return replyV2(
        target,
        v2Notice('❌ Player-to-player Dike Coin trading & gifting is currently **disabled**. Only staff can send gifts right now.', COLOR_DANGER),
        { ephemeral: true, guildId: guild.id }
      );
    }
  }

  if (!recipientUser || recipientUser.bot) {
    return replyV2(target, v2Notice('❌ You can only gift presents to human members.', COLOR_DANGER), {
      ephemeral: true, guildId: guild.id,
    });
  }
  if (recipientUser.id === senderUser.id) {
    return replyV2(target, v2Notice('❌ You cannot wrap a present for yourself.', COLOR_DANGER), {
      ephemeral: true, guildId: guild.id,
    });
  }

  const amount = Math.floor(Number(rawAmount));
  if (!Number.isFinite(amount) || amount < 1) {
    return replyV2(target, v2Notice('❌ Enter a valid whole number of at least **1** Dike Coin.', COLOR_DANGER), {
      ephemeral: true, guildId: guild.id,
    });
  }

  const cleanNote = String(rawNote || '').trim().slice(0, 250);
  const lockKey = `${guild.id}:${senderUser.id}`;
  if (givingUsers.has(lockKey)) {
    return replyV2(target, v2Notice('⏳ Gift delivery already in progress.'), { ephemeral: true, guildId: guild.id });
  }

  givingUsers.add(lockKey);
  try {
    const ownerInfinite = isOwner(senderUser.id);
    if (!ownerInfinite) {
      const senderWallet = getSyncedWallet(guild.id, senderUser.id);
      if (senderWallet.balance < amount) {
        return replyV2(
          target,
          v2Notice(`❌ Insufficient balance! You only have **${fmt(senderWallet.balance)}** ${bill} Dike Coins.`, COLOR_DANGER),
          { ephemeral: true, guildId: guild.id }
        );
      }
      senderWallet.balance -= amount;
      DB.saveEconWallet(guild.id, senderUser.id, senderWallet);
      DB.addEconTransaction({
        guildId: guild.id,
        userId: senderUser.id,
        kind: 'gift_out',
        coins: -amount,
        peerId: recipientUser.id,
        note: cleanNote ? `Gift to ${recipientUser.username}: ${cleanNote}` : `Gift to ${recipientUser.username}`,
      });
    }

    creditCoins(guild.id, recipientUser.id, amount, {
      sourceKey: ownerInfinite ? 'owner_gift' : 'transfer_in',
      kind: ownerInfinite ? 'owner_gift' : 'gift_in',
      peerId: senderUser.id,
      note: cleanNote ? `Gift from ${senderUser.username}: ${cleanNote}` : `Gift from ${senderUser.username}`,
      countLifetime: ownerInfinite,
    });

    const recipientAvatar = recipientUser.displayAvatarURL?.({ extension: 'png', size: 128 }) || null;
    const gift = DB.addEconGift({
      guildId: guild.id,
      senderId: senderUser.id,
      senderName: senderUser.username,
      recipientId: recipientUser.id,
      recipientName: recipientUser.username,
      recipientAvatar,
      amount,
      note: cleanNote,
      ownerGift: ownerInfinite,
    });

    return replyV2(target, buildGiftCard(guild, cfg, gift), {
      allowedMentions: { users: [recipientUser.id] },
      guildId: guild.id,
    });
  } finally {
    givingUsers.delete(lockKey);
  }
}

async function handleGiftButtonInteraction(interaction) {
  if (!interaction.guild || !interaction.isButton()) return false;
  const parts = interaction.customId.split(':');
  const action = parts[1]; // gift_open | gift_thanks
  const giftId = parts[2];
  if (action !== 'gift_open' && action !== 'gift_thanks') return false;

  const gift = DB.getEconGift(giftId);
  const cfg = DB.getConfig(interaction.guild.id);
  if (!gift || gift.guild_id !== interaction.guild.id) {
    await replyV2(interaction, v2Notice('⚠️ This present record could not be found.', COLOR_WARNING), {
      ephemeral: true, guildId: interaction.guild.id,
    });
    return true;
  }

  if (interaction.user.id !== gift.recipient_id) {
    const bowIcon = getStyleEmoji(cfg, 'kittybow', 'softBowTwin');
    await replyV2(
      interaction,
      v2Notice(`${bowIcon}  This present is wrapped specifically for <@${gift.recipient_id}> — let them open it!`, COLOR_WARNING),
      { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
    );
    return true;
  }

  if (action === 'gift_open') {
    const updated = DB.markEconGiftUnwrapped(gift.id) || gift;
    await interaction.update(v2Payload(buildGiftCard(interaction.guild, cfg, updated), {
      allowedMentions: { parse: [] },
      guildId: interaction.guild.id,
    })).catch(() => {});
    return true;
  }

  if (action === 'gift_thanks') {
    const updated = DB.markEconGiftThanked(gift.id);
    if (!updated) {
      await interaction.deferUpdate().catch(() => {});
      return true;
    }
    await interaction.update(v2Payload(buildGiftCard(interaction.guild, cfg, updated), {
      allowedMentions: { parse: [] },
      guildId: interaction.guild.id,
    })).catch(() => {});

    const heartIcon = getStyleEmoji(cfg, 'zheart', 'softHeartGloss');
    const bill = getEmoji(cfg, 'dikebill');
    const bowIcon = getStyleEmoji(cfg, 'kittybow', 'softBowTwin');
    await interaction.followUp(v2Payload(
      v2Notice(
        `${heartIcon}  <@${gift.recipient_id}> says **thank you** to <@${gift.sender_id}> for the **${fmt(gift.amount)}** ${bill} Dike Coin present!  ${bowIcon}`,
        getEmbedColor(cfg)
      ),
      { allowedMentions: { users: [gift.sender_id] }, guildId: interaction.guild.id }
    )).catch(() => {});
    return true;
  }

  return true;
}

// ── Admin Config & Coin Mail Commands ───────────────────────────
function getYesterdayKeyPT() {
  const nowParts = getPTDateParts(Date.now());
  const d = new Date(Date.UTC(nowParts.y, nowParts.m - 1, nowParts.d - 1));
  return dayKey({ y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() });
}

function buildEconomyConfigView(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const econCfg = getEconConfig(guild.id);
  const dropState = DB.getEconDropState(guild.id);
  const bill = getEmoji(cfg, 'dikebill');
  const yes = getEmoji(cfg, 'checkBlk');
  const no = getEmoji(cfg, 'cross');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  const nextStr = econCfg.drop_enabled && econCfg.drop_channel_id && dropState?.next_drop_at
    ? `<t:${Math.floor(dropState.next_drop_at / 1000)}:R> (<t:${Math.floor(dropState.next_drop_at / 1000)}:T>)`
    : '*Not scheduled*';

  const sourceLines = Object.entries(econCfg.sources).map(([key, src]) =>
    `${src.enabled ? yes : no}   \`${key}\` ⋮ **${fmt(src.reward)}** ${bill} *(${src.label})*`
  ).join('\n');

  const rarityLines = ECON_RARITY_ORDER.map(rKey => {
    const meta = ECON_RARITY_META[rKey];
    return `${getEmoji(cfg, meta.emojiKey)}   **${meta.label}** ⋮ **${econCfg.rarities[rKey]}%**`;
  }).join(' · ');

  return v2Panel({
    title: spacedTitle(cfg, 'Dike Economy Configuration', 'dikebill'),
    subtitle: spacedSubtitle(cfg, 'Live Drop Intervals, Reward Sources & Rarity Odds'),
    sections: [
      `### ${bill}   ·   ***Free Drops***\n` +
      `${sp}   **Status** ⋮ ${econCfg.drop_enabled ? `${yes} Enabled` : `${no} Disabled`}\n` +
      `${sp}   **Player Trading & Gifts** ⋮ ${econCfg.transfers_enabled ? `${yes} Enabled` : `${no} Disabled (Staff gifts only)`}\n` +
      `${sp}   **Drop Channel** ⋮ ${econCfg.drop_channel_id ? `<#${econCfg.drop_channel_id}>` : '*Not set*'}\n` +
      `${sp}   **Drop Ping Role** ⋮ ${econCfg.drop_role_id ? `<@&${econCfg.drop_role_id}>` : '*None*'}\n` +
      `${sp}   **Panel Channel** ⋮ ${econCfg.panel_channel_id ? `<#${econCfg.panel_channel_id}>` : '*Not posted yet*'}\n` +
      `${sp}   **Interval Range** ⋮ **${econCfg.min_interval_min}m** – **${econCfg.max_interval_min}m** *(truly random)*\n` +
      `${sp}   **Next Drop** ⋮ ${nextStr}\n` +
      `${sp}   **Ignored Drop Claimers** ⋮ ${econCfg.ignored_drop_users.length ? `${econCfg.ignored_drop_users.length} (${econCfg.ignored_drop_users.map(id => `<@${id}>`).join(' ')})` : '*None*'}`,
      `### ${getEmoji(cfg, 'noted')}   ·   ***Reward Sources***\n${sourceLines}`,
      `### ${getEmoji(cfg, 'tierLegend')}   ·   ***Rarity Probabilities (100%)***\n${rarityLines}\n\n${loopDivider(cfg)}`,
    ],
    footer: `All changes take effect immediately without restarting Dike`,
    accentColor: getEmbedColor(cfg),
  });
}

function claimEconMail(guildId, mailId, userId) {
  const item = DB.getEconMailById(mailId);
  if (!item || item.guild_id !== guildId || item.user_id !== userId || item.claimed_at) return null;

  const marked = DB.markEconMailClaimed(mailId);
  if (!marked) return null;

  const wallet = creditCoins(guildId, userId, item.amount, {
    sourceKey: 'mail',
    kind: 'mail_claim',
    peerId: item.from_id || null,
    note: item.title || 'Coin Mail Claim',
    countLifetime: true,
  });

  return { item, wallet };
}

function buildDefaultGratitudeMessage(guildId) {
  const econCfg = getEconConfig(guildId);
  const panelRef = econCfg.panel_channel_id ? `<#${econCfg.panel_channel_id}>` : 'the Economy Info panel';
  return (
    `Thank you for hitting **Daily 50 OwO** yesterday! To celebrate the launch of the **Dike Coin Economy**, here is a gratitude gift — earn coins daily from Cookies, Clovers & 500 Registered OwO, catch random Free Drops, and convert every **100** coins into **500,000** Cowoncy in \`/wallet\`. Check ${panelRef} for all details & drop alerts!`
  );
}

async function handleEconomyButtonInteraction(interaction) {
  if (!interaction.isButton() || !interaction.customId?.startsWith('econ:')) return false;
  if (interaction.customId.startsWith('econ:dropclaim:')) {
    await handleDropClaimButton(interaction);
    return true;
  }
  if (interaction.customId.startsWith('econ:convert_')) {
    return handleWalletButtonInteraction(interaction);
  }
  if (interaction.customId.startsWith('econ:gift_')) {
    return handleGiftButtonInteraction(interaction);
  }
  return false;
}

function setCoins(guildId, userId, amount, { actorId = null, note = '' } = {}) {
  const wallet = getSyncedWallet(guildId, userId);
  const previous = Math.max(0, Math.floor(Number(wallet.balance) || 0));
  const next = Math.max(0, Math.floor(Number(amount) || 0));
  wallet.balance = next;
  DB.saveEconWallet(guildId, userId, wallet);
  DB.addEconTransaction({
    guildId,
    userId,
    kind: 'admin_set',
    coins: next - previous,
    note: note || `Set to ${next} by ${actorId || 'admin'}`,
  });
  return { previous, balance: next, wallet };
}

function wipeCoins(guildId, userId, { actorId = null, resetStats = false, note = '' } = {}) {
  const wallet = getSyncedWallet(guildId, userId);
  const previous = Math.max(0, Math.floor(Number(wallet.balance) || 0));
  wallet.balance = 0;
  if (resetStats) {
    wallet.lifetime_earned = 0;
    wallet.converted_coins = 0;
    wallet.cowoncy_received = 0;
    wallet.drops_claimed = 0;
    wallet.drop_counts = {};
    wallet.source_totals = {};
    if (wallet.daily && typeof wallet.daily === 'object') {
      wallet.daily.earned_today = 0;
      wallet.daily.completed = {};
    }
  }
  DB.saveEconWallet(guildId, userId, wallet);
  DB.addEconTransaction({
    guildId,
    userId,
    kind: resetStats ? 'admin_wipe_all' : 'admin_wipe',
    coins: -previous,
    note: note || `${resetStats ? 'Full wipe' : 'Wiped'} by ${actorId || 'admin'}`,
  });
  return { previous, balance: 0, resetStats, wallet };
}

module.exports = {
  formatCowoncyValue,
  getEconConfig,
  saveEconConfig,
  setCoins,
  wipeCoins,
  resolvePayoutChannelId,
  getSyncedWallet,
  creditCoins,
  awardDailyActivity,
  syncDaily500IfEligible,
  recordUserEconCommand,
  handleOwOEconMessage,
  initEconomyScheduler,
  scheduleNextDrop,
  spawnFreeDrop,
  handleDropClaimButton,
  buildWalletComponents,
  handleWalletButtonInteraction,
  buildEarnComponents,
  buildEconomySectionBody,
  handleGiveCoins,
  handleGiftCoins,
  handleGiftButtonInteraction,
  getYesterdayKeyPT,
  buildEconomyConfigView,
  claimEconMail,
  buildDefaultGratitudeMessage,
  handleEconomyButtonInteraction,
};
