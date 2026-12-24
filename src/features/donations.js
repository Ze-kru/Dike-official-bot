'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../../db');
const { OWO_BOT_ID, OWNER_ID, COLOR_SUCCESS, COLOR_WARNING } = require('../constants');
const {
  fmt, parseOwOConfirmation, getEmoji, getStyleEmoji, isSoftStyle, isMinimalStyle, isOwner,
  getBanner, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, sendV2, replyV2,
} = require('../v2');
const {
  DAY, MONTH, PERMANENT_MS, hasPrivateTime,
  parsePrivateDuration, formatPrivateDuration,
  syncPrivateMember: defaultSyncPrivateMember, syncRoleRewardDelta, reverseIssuedRoleRewards,
} = require('./privateRewards');
const { getSelfRolesConfig, memberQualifiesForGradientPerks } = require('./selfRoles');

const DEFAULT_DONATION_TIERS = Object.freeze([
  { threshold: 100_000,    roleId: '1523985179272548433', emojiKey: 'tierCommon',    description: 'Name on donator table and server nickname permission', channelMs: 0, roleMs: 0 },
  { threshold: 250_000,    roleId: '1523985188638425158', emojiKey: 'tierUncommon',  description: 'Send GIFs in chat', channelMs: 0, roleMs: 0 },
  { threshold: 500_000,    roleId: '1523985189670490132', emojiKey: 'tierRare',      description: 'Send images in chat and permission to use external emojis/stickers', channelMs: 0, roleMs: 0 },
  { threshold: 1_000_000,  roleId: '1523985916950089738', emojiKey: 'tierMytic',     description: 'Option to choose gradient colour roles from #self-roles (/profile)', channelMs: 0, roleMs: 0 },
  { threshold: 2_500_000,  roleId: '1523986048537989240', emojiKey: 'tierLegend',    description: '3 extra entries in giveaways', channelMs: 21 * DAY, roleMs: 21 * DAY },
  { threshold: 5_000_000,  roleId: '1523986049481703494', emojiKey: 'tierGem',       description: '5 extra entries in giveaways', channelMs: MONTH, roleMs: MONTH },
  { threshold: 10_000_000, roleId: '1523987614213079091', emojiKey: 'tierFabled',    description: '', channelMs: 2 * MONTH, roleMs: 2 * MONTH },
  { threshold: 15_000_000, roleId: '1562040494299684954', emojiKey: 'tierBot',       description: '+2 Emoji/Sticker Slots', channelMs: 3 * MONTH, roleMs: 3 * MONTH },
  { threshold: 30_000_000, roleId: '1541000927253631087', emojiKey: 'tierHidden',    description: '+3 Emoji/Sticker Slots', channelMs: 6 * MONTH, roleMs: 6 * MONTH },
  { threshold: 50_000_000, roleId: '1541001000712806471', emojiKey: 'tierDistorted', description: '+5 Emoji/Sticker Slots', channelMs: PERMANENT_MS, roleMs: PERMANENT_MS },
]);
const DEFAULT_TIER_BY_ROLE = new Map(DEFAULT_DONATION_TIERS.map(t => [t.roleId, t]));

const LEGACY_TIER_DESCRIPTIONS = new Map([
  ['1523985188638425158', new Set(['option to choose gradient colour roles from #self-roles (/profile)'])],
  ['1523985189670490132', new Set(['send gifs in chat'])],
  ['1523985916950089738', new Set(['send images in chat and permission to use external emojis/stickers'])],
]);

function migrateLegacyDonationConfig(guildId) {
  const cfg = DB.getConfig(guildId);
  if (!cfg) return false;
  let changed = false;

  if (!cfg.donation_tiers_v2_migrated && Array.isArray(cfg.donation_tiers)) {
    let tierUpdated = false;
    const nextTiers = cfg.donation_tiers.map(t => {
      const rid = String(t?.roleId || '');
      const legacySet = LEGACY_TIER_DESCRIPTIONS.get(rid);
      const curDesc = String(t?.description || '').trim().toLowerCase();
      if (legacySet && legacySet.has(curDesc)) {
        const def = DEFAULT_TIER_BY_ROLE.get(rid);
        if (def && t.description !== def.description) {
          tierUpdated = true;
          return { ...t, description: def.description };
        }
      }
      return t;
    });
    if (tierUpdated) {
      DB.setConfigField(guildId, 'donation_tiers', nextTiers);
      changed = true;
    }
    DB.setConfigField(guildId, 'donation_tiers_v2_migrated', true);
  }

  if (!cfg.gradient_req_migrated_1m && cfg.self_roles && Array.isArray(cfg.self_roles.requiredRoleIds)) {
    const reqs = cfg.self_roles.requiredRoleIds;
    if (reqs.includes('1523985188638425158')) {
      const nextReqs = [...new Set(reqs.map(id => (id === '1523985188638425158' ? '1523985916950089738' : id)))];
      DB.setConfigField(guildId, 'self_roles', { ...cfg.self_roles, requiredRoleIds: nextReqs });
      changed = true;
    }
    DB.setConfigField(guildId, 'gradient_req_migrated_1m', true);
  }

  if (!Array.isArray(cfg.donation_recipient_ids) && cfg.donation_recipient_id) {
    DB.setConfigField(guildId, 'donation_recipient_ids', [String(cfg.donation_recipient_id)]);
  }

  return changed;
}

function formatCompactCowoncy(amount) {
  const n = Number(amount || 0);
  if (n >= 1_000_000 && n % 1_000 === 0) {
    return `${Number((n / 1_000_000).toFixed(3))}M`;
  }
  if (n >= 1_000 && n % 100 === 0) {
    return `${Number((n / 1_000).toFixed(2))}K`;
  }
  return fmt(n);
}

const donorLocks = new Map();
const lbQueues = new Map();
const lbScheduled = new Map();

function getDonationTiers(cfg) {
  const entries = Array.isArray(cfg?.donation_tiers) ? cfg.donation_tiers : [];
  const byRole = new Map();
  for (const e of entries) {
    const threshold = Number(e?.threshold);
    if (e?.roleId && Number.isSafeInteger(threshold) && threshold > 0) {
      const roleId = String(e.roleId);
      const def = DEFAULT_TIER_BY_ROLE.get(roleId);
      byRole.set(roleId, {
        roleId,
        threshold,
        emojiKey: e.emojiKey || def?.emojiKey || null,
        description: e.description !== undefined ? String(e.description || '') : (def?.description || ''),
      });
    }
  }
  return [...byRole.values()].sort((a, b) => a.threshold - b.threshold || a.roleId.localeCompare(b.roleId));
}

function ensureDefaultDonationTiers(guild, { force = false } = {}) {
  const cfg = DB.getConfig(guild.id);
  if (!force && Array.isArray(cfg?.donation_tiers)) {
    return getDonationTiers(cfg);
  }
  const matched = force
    ? DEFAULT_DONATION_TIERS
    : DEFAULT_DONATION_TIERS.filter(t => guild.roles?.cache?.has(t.roleId));
  if (!matched.length) return getDonationTiers(cfg);

  const tiers = matched.map(t => ({
    roleId: t.roleId,
    threshold: t.threshold,
    emojiKey: t.emojiKey,
    description: t.description,
  }));
  DB.setConfigField(guild.id, 'donation_tiers', tiers);

  const settings = DB.getPrivateSettings(guild.id);
  let settingsChanged = false;
  for (const t of matched) {
    const cur = settings.rewards[t.roleId] || {};
    const next = { ...cur };
    if (force || cur.channel === undefined) {
      if (hasPrivateTime(t.channelMs)) next.channel = t.channelMs;
      else if (force) delete next.channel;
    }
    if (force || cur.role === undefined) {
      if (hasPrivateTime(t.roleMs)) next.role = t.roleMs;
      else if (force) delete next.role;
    }
    if (Object.keys(next).length) settings.rewards[t.roleId] = next;
    else delete settings.rewards[t.roleId];
    settingsChanged = true;
  }
  if (settingsChanged) DB.savePrivateSettings(guild.id, settings);
  return getDonationTiers(DB.getConfig(guild.id));
}

function getDonationRecipientIds(guild, cfg) {
  const list = Array.isArray(cfg?.donation_recipient_ids)
    ? [...new Set(cfg.donation_recipient_ids.filter(Boolean).map(String))]
    : [];
  if (list.length) return list;
  if (cfg?.donation_recipient_id) return [String(cfg.donation_recipient_id)];
  const fallback = OWNER_ID || guild?.ownerId || null;
  return fallback ? [String(fallback)] : [];
}

function getDonationRecipientId(guild, cfg) {
  return getDonationRecipientIds(guild, cfg)[0] || null;
}

function setDonationRecipients(guildId, rawIds = []) {
  const unique = [...new Set((rawIds || []).filter(Boolean).map(String))];
  DB.setConfigField(guildId, 'donation_recipient_ids', unique.length ? unique : undefined);
  DB.setConfigField(guildId, 'donation_recipient_id', unique[0] || undefined);
  return unique;
}

function formatDonationProgress(cfg, total, threshold) {
  const pct = threshold > 0 ? Math.floor(Math.min(1, total / threshold) * 100) : 100;
  const barLen = 10;
  const filled = Math.round((Math.min(100, Math.max(0, pct)) / 100) * barLen);
  const bar = isSoftStyle(cfg)
    ? '●'.repeat(filled) + '○'.repeat(barLen - filled)
    : '█'.repeat(filled) + '░'.repeat(barLen - filled);
  return `\`${bar}\` \`${pct}%\` of **${fmt(threshold)}**`;
}

async function withDonorLock(guildId, userId, fn) {
  const key = `${guildId}:${userId}`;
  const prev = donorLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  donorLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (donorLocks.get(key) === next) donorLocks.delete(key);
  }
}

async function syncDonorTierRoles(guild, cfg, userId, { isAdjustment = false, syncPrivateMember = null, onRolesRemoved = null } = {}) {
  const tiers = getDonationTiers(cfg);
  const totalAmount = DB.getDonorTotal(guild.id, userId);
  const awardedRoleIds = [];
  const removedRoleIds = [];

  if (!tiers.length) return { totalAmount, awardedRoleIds, removedRoleIds };

  const relevantTiers = isAdjustment ? tiers : tiers.filter(t => totalAmount >= t.threshold);
  if (!relevantTiers.length) return { totalAmount, awardedRoleIds, removedRoleIds };

  const member = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
  if (!member || member.user?.bot) return { totalAmount, awardedRoleIds, removedRoleIds };

  for (const tier of relevantTiers) {
    const shouldHave = totalAmount >= tier.threshold;
    const hasRole = member.roles.cache.has(tier.roleId);
    if (shouldHave === hasRole) continue;

    const role = guild.roles.cache.get(tier.roleId)
      || await guild.roles.fetch(tier.roleId).catch(() => null);
    if (!role || role.managed || !role.editable) continue;

    if (shouldHave) {
      await member.roles.add(role, `Donated ${fmt(tier.threshold)} cowoncy`).then(() => {
        awardedRoleIds.push(role.id);
      }).catch(err => console.error(`[Donations] Failed adding role ${role.id}:`, err.message));
    } else {
      await member.roles.remove(role, `Donation total below ${fmt(tier.threshold)} cowoncy`).then(() => {
        removedRoleIds.push(role.id);
      }).catch(err => console.error(`[Donations] Failed removing role ${role.id}:`, err.message));
    }
  }

  if (removedRoleIds.length && typeof onRolesRemoved === 'function') {
    await onRolesRemoved(member, removedRoleIds).catch(() => {});
  }

  if (awardedRoleIds.length && typeof syncPrivateMember === 'function') {
    await syncPrivateMember(member).catch(() => {});
  }

  return { totalAmount, awardedRoleIds, removedRoleIds };
}

async function refreshDonationPanelsNow(guild) {
  try {
    const { postOrRefreshStaticPanel } = require('./serverPanels');
    await postOrRefreshStaticPanel(guild, 'donationperks').catch(() => {});
    await postOrRefreshStaticPanel(guild, 'roleinfo').catch(() => {});
  } catch (_) {}
}

async function syncAllDonorsToCurrentTiers(guild, { syncPrivateMember = defaultSyncPrivateMember } = {}) {
  const latestCfg = DB.getConfig(guild.id);
  const donorIds = DB.getAllGuildDonorIds(guild.id);
  let granted = 0;
  let removed = 0;
  for (const userId of donorIds) {
    const r = await syncDonorTierRoles(guild, latestCfg, userId, {
      isAdjustment: true,
      syncPrivateMember: (m) => syncPrivateMember(m, { isBackfill: true }),
      onRolesRemoved: (m, removedIds) => reverseIssuedRoleRewards(guild, m.id, removedIds),
    });
    if (r.awardedRoleIds.length) granted++;
    if (r.removedRoleIds.length) removed++;
  }
  return { totalDonors: donorIds.length, granted, removed };
}

async function upsertDonationTier({
  guild, role, threshold = null, description = undefined,
  channelTime = undefined, roleTime = undefined, remove = false,
  syncPrivateMember = defaultSyncPrivateMember,
}) {
  if (!guild || !role) throw new Error('Select a target tier role.');
  if (role.id === guild.id || role.managed) {
    throw new Error('Choose a regular assignable role (not `@everyone` or bot-managed).');
  }

  ensureDefaultDonationTiers(guild);
  const cfg = DB.getConfig(guild.id);
  const existingTiers = getDonationTiers(cfg);
  const existing = existingTiers.find(t => t.roleId === role.id);

  const settings = DB.getPrivateSettings(guild.id);
  const prevRule = { ...(settings.rewards?.[role.id] || {}) };

  if (remove) {
    if (!existing && !Object.keys(prevRule).length) {
      throw new Error(`<@&${role.id}> is not configured as a donor tier.`);
    }
    const remaining = existingTiers.filter(t => t.roleId !== role.id);
    DB.setConfigField(guild.id, 'donation_tiers', remaining);

    // Strip role from holders & reverse its issued private rewards
    const members = await guild.members.fetch().catch(() => null);
    let strippedCount = 0;
    if (members) {
      for (const m of members.values()) {
        if (m.user?.bot) continue;
        if (m.roles.cache.has(role.id)) {
          await m.roles.remove(role, 'Donor tier removed').then(() => { strippedCount++; }).catch(() => {});
        }
      }
    }
    delete settings.rewards[role.id];
    DB.savePrivateSettings(guild.id, settings);
    const syncedHolders = await syncRoleRewardDelta(guild, role.id, prevRule, {});
    await refreshDonationPanelsNow(guild);
    return { removed: true, roleId: role.id, strippedCount, syncedHolders };
  }

  const nextThreshold = threshold !== null && threshold !== undefined
    ? Number(threshold)
    : existing?.threshold;
  if (!nextThreshold || !Number.isSafeInteger(nextThreshold) || nextThreshold <= 0) {
    throw new Error('Provide the required cowoncy `amount` for this tier (e.g. `100k`, `2.5m`, `50m`).');
  }

  let nextDescription = existing?.description ?? (DEFAULT_TIER_BY_ROLE.get(role.id)?.description || '');
  if (description !== undefined && description !== null) {
    const cleanedDesc = String(description).trim();
    nextDescription = /^(clear|none|off|-)$/i.test(cleanedDesc) ? '' : cleanedDesc;
  }

  const nextRule = { ...prevRule };
  let rewardTimeEdited = false;
  for (const [kind, rawDur] of [['channel', channelTime], ['role', roleTime]]) {
    if (rawDur === undefined || rawDur === null || String(rawDur).trim() === '') continue;
    rewardTimeEdited = true;
    const ms = parsePrivateDuration(String(rawDur), true);
    if (hasPrivateTime(ms)) nextRule[kind] = ms;
    else delete nextRule[kind];
  }

  if (rewardTimeEdited) {
    if (Object.keys(nextRule).length) settings.rewards[role.id] = nextRule;
    else delete settings.rewards[role.id];
    DB.savePrivateSettings(guild.id, settings);
  }

  const updatedTiers = existingTiers.filter(t => t.roleId !== role.id && t.threshold !== nextThreshold);
  updatedTiers.push({
    roleId: role.id,
    threshold: nextThreshold,
    emojiKey: existing?.emojiKey || DEFAULT_TIER_BY_ROLE.get(role.id)?.emojiKey || null,
    description: nextDescription,
  });
  updatedTiers.sort((a, b) => a.threshold - b.threshold || a.roleId.localeCompare(b.roleId));
  DB.setConfigField(guild.id, 'donation_tiers', updatedTiers);

  const syncedHolders = rewardTimeEdited
    ? await syncRoleRewardDelta(guild, role.id, prevRule, nextRule)
    : 0;
  const donorSync = await syncAllDonorsToCurrentTiers(guild, { syncPrivateMember });
  await refreshDonationPanelsNow(guild);

  return {
    removed: false,
    tier: updatedTiers.find(t => t.roleId === role.id),
    channelMs: nextRule.channel || 0,
    roleMs: nextRule.role || 0,
    syncedHolders,
    donorSync,
  };
}

function buildDonationLogPanel(guild, cfg, { senderId, senderAvatarUrl = null, amount, totalAmount, tiers, awardedRoleIds, removedRoleIds, source = 'owo', actorId = null }) {
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const coin = getStyleEmoji(cfg, 'coin', 'softStarGlow');
  const soft = isSoftStyle(cfg);

  const nextMilestone = tiers.find(t => t.threshold > totalAmount);
  const currentTier = [...tiers].reverse().find(t => totalAmount >= t.threshold);
  const milestone = nextMilestone || tiers[tiers.length - 1];
  const displayTier = currentTier || milestone;
  const threshold = milestone?.threshold || 0;
  const remaining = Math.max(0, threshold - totalAmount);

  const titleText = amount < 0
    ? 'Donation Total Adjusted'
    : awardedRoleIds.length
      ? 'Donation Milestone Unlocked!'
      : removedRoleIds.length
        ? 'Donation Rewards Updated'
        : 'New Donation Received';

  const lines = [
    `${sp}   **Donor**   ⋮   <@${senderId}>`,
    `${sp}   **${currentTier ? 'Current' : 'Next'} Tier**   ⋮   ${displayTier ? `<@&${displayTier.roleId}>` : '*None configured*'}`,
    `${sp}   **${amount < 0 ? 'Adjustment' : 'Donation'}**   ⋮   **${amount < 0 ? '-' : ''}${fmt(Math.abs(amount))}** ${coin}`,
    `${sp}   **Total Donated**   ⋮   **${fmt(totalAmount)}** ${coin}`,
  ];

  if (awardedRoleIds.length) {
    lines.push('', `${getStyleEmoji(cfg, 'crown', 'softBunnyLove')}   **Unlocked**   ⋮   ${awardedRoleIds.map(id => `<@&${id}>`).join(', ')}`);
  }
  if (removedRoleIds.length) {
    lines.push('', `${getStyleEmoji(cfg, 'warn', 'softHeartWire')}   **Removed**   ⋮   ${removedRoleIds.map(id => `<@&${id}>`).join(', ')}`);
  }
  if (threshold > 0 && totalAmount < threshold && amount > 0) {
    lines.push('', `**Next Milestone**   ⋮   ${formatDonationProgress(cfg, totalAmount, threshold)} · **${fmt(remaining)}** left`);
  }
  if (source === 'manual' && actorId) {
    lines.push('', `-# ${amount < 0 ? 'Manual adjustment' : 'Manual credit'} by <@${actorId}>`);
  }

  return v2Panel({
    title: spacedTitle(cfg, titleText, 'coin'),
    subtitle: spacedSubtitle(cfg, soft ? 'Thank you for supporting' : guild?.name || 'Donation Log'),
    thumbnailUrl: senderAvatarUrl || null,
    dividerUrl: getBanner(cfg, 'divider'),
    body: lines.join('\n') + `\n\n${loopDivider(cfg)}`,
    footer: `${source === 'manual' ? 'Manual Entry' : 'OwO Transfer'} · ${guild?.name || 'Dike'}`,
    accentColor: awardedRoleIds.length ? COLOR_SUCCESS : (amount < 0 ? COLOR_WARNING : getEmbedColor(cfg)),
  });
}

async function buildDonationLeaderboardComponents(guild, cfg) {
  const { rows, summary } = DB.getDonationLeaderboardRows(guild.id);
  const soft = isSoftStyle(cfg);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const coin = getStyleEmoji(cfg, 'coin', 'softStarGlow');
  const rankIcons = [getEmoji(cfg, 'lb1'), getEmoji(cfg, 'lb2'), getEmoji(cfg, 'lb3')];

  const namedRows = [];
  for (const r of rows) {
    const member = guild.members.cache.get(r.userId)
      || await guild.members.fetch(r.userId).catch(() => null);
    const name = member?.displayName || member?.user?.username || `User ${r.userId}`;
    namedRows.push({ ...r, name });
  }

  const listText = namedRows.length
    ? namedRows.map((r, i) => {
        const prefix = i < 3 ? rankIcons[i] : `\`${String(i + 1).padStart(2, '0')}.\``;
        return `${prefix}   **${r.name}**   ⋮   **${fmt(r.amount)}** ${coin}`;
      }).join('\n')
    : `${sp}   No donations tracked yet.`;

  const ts = Math.floor(Date.now() / 1000);
  return v2Panel({
    title: spacedTitle(cfg, 'Donation Leaderboard', 'crown'),
    subtitle: spacedSubtitle(cfg, `Total: ${fmt(summary.totalAmount)} · ${summary.donors} Donor${summary.donors === 1 ? '' : 's'}`),
    bannerUrl: getBanner(cfg, 'leaderboard'),
    dividerUrl: getBanner(cfg, 'divider'),
    body: `${listText}\n\n${loopDivider(cfg)}`,
    footer: `All-Time · Updated <t:${ts}:R>`,
    accentColor: getEmbedColor(cfg),
  });
}

async function refreshDonationLeaderboardNow(client, guild, targetChannelId = null) {
  const cfg = DB.getConfig(guild.id);
  const channelId = targetChannelId || cfg?.donation_lb_channel_id || cfg?.donation_channel_id;
  if (!channelId) return null;

  const ch = guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  if (!ch || !ch.isTextBased?.()) return null;

  const payload = v2Payload(await buildDonationLeaderboardComponents(guild, cfg), {
    allowedMentions: { parse: [] },
    guildId: guild.id,
  });

  if (cfg?.donation_lb_message_id && cfg.donation_lb_channel_id === ch.id) {
    const existing = await ch.messages.fetch(cfg.donation_lb_message_id).catch(() => null);
    if (existing) {
      const edited = await existing.edit(payload).then(() => existing).catch(() => null);
      if (edited) return edited;
    }
  }

  const sent = await ch.send(payload).catch(() => null);
  if (sent) {
    DB.setConfigField(guild.id, 'donation_lb_channel_id', ch.id);
    DB.setConfigField(guild.id, 'donation_lb_message_id', sent.id);
  }
  return sent;
}

function updateDonationLeaderboard(client, guild, targetChannelId = null) {
  const key = guild.id;
  const prev = lbQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => refreshDonationLeaderboardNow(client, guild, targetChannelId));
  lbQueues.set(key, next);
  const cleanup = () => { if (lbQueues.get(key) === next) lbQueues.delete(key); };
  next.then(cleanup, cleanup);
  return next;
}

function scheduleDonationLeaderboard(client, guild) {
  const cfg = DB.getConfig(guild.id);
  if (!cfg?.donation_lb_channel_id && !cfg?.donation_channel_id) return Promise.resolve(null);
  const key = guild.id;
  const existing = lbScheduled.get(key);
  if (existing) {
    existing.dirty = true;
    return existing.promise;
  }
  const state = { dirty: true };
  state.promise = new Promise(resolve => setImmediate(resolve)).then(async () => {
    let res = null;
    do {
      state.dirty = false;
      res = await updateDonationLeaderboard(client, guild);
    } while (state.dirty);
    return res;
  }).finally(() => lbScheduled.delete(key));
  lbScheduled.set(key, state);
  return state.promise;
}

async function applyDonationRecord(client, guild, { messageId, channelId, senderId, recipientId, amount, recordedAt, source = 'owo', actorId = null, sourceMessage = null, skipLog = false, skipLeaderboard = false, syncPrivateMember = null }) {
  return withDonorLock(guild.id, senderId, async () => {
    const res = DB.recordDonationTransfer({
      guildId: guild.id, messageId, channelId, senderId, recipientId, amount, recordedAt, source, actorId,
    });
    if (!res.recorded) return { ...res, awardedRoleIds: [], removedRoleIds: [] };

    const cfg = DB.getConfig(guild.id);
    const tiers = getDonationTiers(cfg);
    let awardedRoleIds = [];
    let removedRoleIds = [];

    if (cfg?.donation_enabled !== false && tiers.length) {
      const roleSync = await syncDonorTierRoles(guild, cfg, senderId, {
        isAdjustment: amount < 0,
        syncPrivateMember,
      });
      awardedRoleIds = roleSync.awardedRoleIds;
      removedRoleIds = roleSync.removedRoleIds;
    }

    if (sourceMessage && source === 'owo') {
      const checkEmoji = getStyleEmoji(cfg, 'checkBlk', 'vouched') || '✅';
      await sourceMessage.react(checkEmoji).catch(() => sourceMessage.react('✅').catch(() => {}));
    }

    if (!skipLog && cfg?.donation_log_channel_id) {
      const logCh = guild.channels.cache.get(cfg.donation_log_channel_id)
        || await guild.channels.fetch(cfg.donation_log_channel_id).catch(() => null);
      if (logCh) {
        const donorMember = guild.members.cache.get(senderId) || await guild.members.fetch(senderId).catch(() => null);
        const donorUser = donorMember?.user || client.users.cache.get(senderId) || await client.users.fetch(senderId).catch(() => null);
        const senderAvatarUrl = (donorMember || donorUser)?.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;
        const panel = buildDonationLogPanel(guild, cfg, {
          senderId, senderAvatarUrl, amount, totalAmount: res.totalAmount, tiers, awardedRoleIds, removedRoleIds, source, actorId,
        });
        await sendV2(logCh, panel, { allowedMentions: { parse: [] }, guildId: guild.id });
      }
    }

    if (!skipLeaderboard) {
      void scheduleDonationLeaderboard(client, guild).catch(err =>
        console.error(`[Donations] LB update failed:`, err.message)
      );
    }

    return { ...res, awardedRoleIds, removedRoleIds };
  });
}

async function handleLiveDonationMessage(client, message, cfg, { syncPrivateMember = null } = {}) {
  if (!message?.guild || !message.author?.bot) return false;
  if (message.author.id !== OWO_BOT_ID) return false;
  if (!cfg?.donation_channel_id || message.channel.id !== cfg.donation_channel_id) return false;
  if (cfg.donation_enabled === false) return false;
  if (DB.isCategoryIgnored(message.guild.id, 'donation', message.channel.id)) return false;

  const owo = parseOwOConfirmation(message);
  if (!owo) return false;

  const recipientIds = getDonationRecipientIds(message.guild, cfg);
  if (recipientIds.length && !recipientIds.includes(owo.playerId)) return false;
  if (!owo.staffId || owo.staffId === owo.playerId) return false;

  const res = await applyDonationRecord(client, message.guild, {
    messageId: message.id,
    channelId: message.channel.id,
    senderId: owo.staffId,
    recipientId: owo.playerId,
    amount: owo.amount,
    recordedAt: message.createdTimestamp || Date.now(),
    source: 'owo',
    sourceMessage: message,
    syncPrivateMember,
  });
  return res.recorded;
}

/**
 * Scans the entire message history of the donation channel (oldest -> newest)
 * using Dike's parseOwOConfirmation parser, records every donation sent to
 * the configured recipient, syncs tier roles, and creates/updates the LB.
 */
async function scanDonationChannelHistory(client, guild, channel, { clearPrevious = false, syncPrivateMember = null } = {}) {
  migrateLegacyDonationConfig(guild.id);
  const cfg = DB.getConfig(guild.id) || {};
  const recipientIds = getDonationRecipientIds(guild, cfg);
  if (clearPrevious) DB.clearGuildDonations(guild.id, { keepManual: true });

  const matchedMessages = [];
  let before = undefined;
  let scannedMessages = 0;

  while (true) {
    const fetchOpts = before ? { limit: 100, before } : { limit: 100 };
    const batch = await channel.messages.fetch(fetchOpts).catch(() => null);
    if (!batch || batch.size === 0) break;

    scannedMessages += batch.size;
    const sortedBatch = [...batch.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    for (const msg of batch.values()) {
      if (msg.author?.id !== OWO_BOT_ID) continue;
      const owo = parseOwOConfirmation(msg);
      if (!owo || !owo.staffId || owo.staffId === owo.playerId) continue;
      if (recipientIds.length && !recipientIds.includes(owo.playerId)) continue;
      matchedMessages.push({ msg, owo });
    }

    before = sortedBatch[0]?.id;
    if (batch.size < 100) break;
  }

  matchedMessages.sort((a, b) => a.msg.createdTimestamp - b.msg.createdTimestamp);

  let recordedCount = 0;
  let totalAdded = 0;
  const touchedDonors = new Set();

  for (const { msg, owo } of matchedMessages) {
    const res = DB.recordDonationTransfer({
      guildId: guild.id,
      messageId: msg.id,
      channelId: channel.id,
      senderId: owo.staffId,
      recipientId: owo.playerId,
      amount: owo.amount,
      recordedAt: msg.createdTimestamp || Date.now(),
      source: 'owo',
    });
    if (res.recorded) {
      recordedCount++;
      totalAdded += owo.amount;
      touchedDonors.add(owo.staffId);
    }
  }

  const latestCfg = DB.getConfig(guild.id);
  const tiers = getDonationTiers(latestCfg);
  let rolesSynced = 0;
  let rolesRemovedCount = 0;
  const tierRemovedList = [];

  if (latestCfg?.donation_enabled !== false && tiers.length) {
    const donorIds = new Set([...touchedDonors, ...DB.getAllGuildDonorIds(guild.id)]);
    for (const userId of donorIds) {
      const r = await withDonorLock(guild.id, userId, () =>
        syncDonorTierRoles(guild, latestCfg, userId, {
          isAdjustment: true,
          syncPrivateMember,
          onRolesRemoved: (m, removedIds) => reverseIssuedRoleRewards(guild, m.id, removedIds),
        })
      );
      if (r.awardedRoleIds.length || r.removedRoleIds.length) rolesSynced++;
      if (r.removedRoleIds.length) {
        rolesRemovedCount += r.removedRoleIds.length;
        tierRemovedList.push({ userId, removedRoleIds: r.removedRoleIds, totalAmount: r.totalAmount });
      }
    }
  }

  const gradRes = await syncGradientExclusiveRoles(guild, latestCfg);

  if (tierRemovedList.length || gradRes.removedList.length) {
    console.log(
      `[Donations] Rescan role removals in ${guild.name}: tierRemoved=${tierRemovedList.length} members (${rolesRemovedCount} roles), gradientRemoved=${gradRes.removedList.length} members`
    );
    if (latestCfg?.donation_log_channel_id) {
      const logCh = guild.channels.cache.get(latestCfg.donation_log_channel_id)
        || await guild.channels.fetch(latestCfg.donation_log_channel_id).catch(() => null);
      if (logCh?.isTextBased?.()) {
        const sp = getStyleEmoji(latestCfg, 'sparkle', 'softBowTwin');
        const logParts = [];
        if (tierRemovedList.length) {
          logParts.push(
            `**Donor Tier Roles Removed (${tierRemovedList.length})**\n` +
            tierRemovedList.slice(0, 15).map(x =>
              `${sp}   <@${x.userId}> (**${fmt(x.totalAmount)}**)  —  ${x.removedRoleIds.map(id => `<@&${id}>`).join(' ')}`
            ).join('\n') +
            (tierRemovedList.length > 15 ? `\n*+${tierRemovedList.length - 15} more*` : '')
          );
        }
        if (gradRes.removedList.length) {
          logParts.push(
            `**Gradient Color Roles Removed — Below 1M / No Boost (${gradRes.removedList.length})**\n` +
            gradRes.removedList.slice(0, 20).map(x =>
              `${sp}   <@${x.userId}> (**${fmt(x.totalAmount)}**)  —  ${x.removedRoleIds.map(id => `<@&${id}>`).join(' ')}`
            ).join('\n') +
            (gradRes.removedList.length > 20 ? `\n*+${gradRes.removedList.length - 20} more*` : '')
          );
        }
        await sendV2(logCh, v2Panel({
          title: spacedTitle(latestCfg, 'Donation Rescan — Role Removals', 'coin'),
          subtitle: spacedSubtitle(latestCfg, 'Synced to current tier thresholds & 1M+ gradient perks'),
          body: logParts.join('\n\n'),
          footer: `Rescan sync complete · ${rolesRemovedCount} tier + ${gradRes.removedRoleCount} gradient role(s) removed`,
          accentColor: COLOR_WARNING,
        }), { allowedMentions: { parse: [] }, guildId: guild.id }).catch(() => {});
      }
    }
  }

  const lbMsg = await updateDonationLeaderboard(
    client,
    guild,
    latestCfg?.donation_lb_channel_id || channel.id
  );

  return {
    scannedMessages,
    matchedCount: matchedMessages.length,
    recordedCount,
    totalAdded,
    donorCount: touchedDonors.size,
    rolesSynced,
    rolesRemovedCount,
    tierRemovedList,
    gradientRemovedMembers: gradRes.removedList.length,
    gradientRemovedCount: gradRes.removedRoleCount,
    gradientRemovedList: gradRes.removedList,
    recipientId: recipientIds[0] || null,
    recipientIds,
    lbCreated: Boolean(lbMsg),
  };
}

async function syncGradientExclusiveRoles(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const sr = getSelfRolesConfig(guild.id);
  const exclIds = Array.isArray(sr?.exclusives) ? sr.exclusives.map(e => String(e.roleId)).filter(Boolean) : [];
  if (!exclIds.length || !Array.isArray(sr?.requiredRoleIds) || !sr.requiredRoleIds.length) {
    return { removedList: [], removedRoleCount: 0 };
  }

  const members = await guild.members.fetch().catch(() => null);
  if (!members) return { removedList: [], removedRoleCount: 0 };

  const removedList = [];
  let removedRoleCount = 0;

  for (const member of members.values()) {
    if (member.user?.bot || isOwner(member.id)) continue;
    const heldExclIds = exclIds.filter(rid => member.roles.cache.has(rid));
    if (!heldExclIds.length) continue;
    if (memberQualifiesForGradientPerks(guild, member, cfg, sr)) continue;

    const editableIds = heldExclIds.filter(rid => {
      const r = guild.roles.cache.get(rid);
      return r && !r.managed && r.editable;
    });
    if (!editableIds.length) continue;

    const removedOk = await member.roles.remove(editableIds, 'Donation rescan: gradient roles require 1M+ tier or Server Boost')
      .then(() => true)
      .catch(err => {
        console.error(`[Donations] Failed removing gradient role from ${member.id}:`, err.message);
        return false;
      });
    if (removedOk) {
      removedRoleCount += editableIds.length;
      removedList.push({
        userId: member.id,
        removedRoleIds: editableIds,
        totalAmount: DB.getDonorTotal(guild.id, member.id),
      });
    }
  }

  return { removedList, removedRoleCount };
}

function buildDonationMeComponents(guildId, userId, view = 'summary', page = 1) {
  const cfg = DB.getConfig(guildId);
  const total = DB.getDonorTotal(guildId, userId);
  const tiers = getDonationTiers(cfg);
  const next = tiers.find(t => t.threshold > total);
  const current = [...tiers].reverse().find(t => total >= t.threshold);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const coin = getStyleEmoji(cfg, 'coin', 'softStarGlow');

  const tabRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`donate_me:${guildId}:${userId}:summary:1`)
      .setLabel('Overview')
      .setStyle(view === 'summary' ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .setDisabled(view === 'summary'),
    new ButtonBuilder()
      .setCustomId(`donate_me:${guildId}:${userId}:history:1`)
      .setLabel('History')
      .setStyle(view === 'history' ? ButtonStyle.Danger : ButtonStyle.Secondary)
      .setDisabled(view === 'history'),
  );

  if (isMinimalStyle(cfg)) {
    const cr = getEmoji(cfg, 'seal');
    if (view === 'history') {
      const hist = DB.getDonorHistoryPage(guildId, userId, page, 8);
      const lines = hist.items.length
        ? hist.items.map(r => {
            const idx = (hist.page - 1) * hist.pageSize + hist.items.indexOf(r) + 1;
            const dateStr = r.timestamp ? `<t:${Math.floor(r.timestamp / 1000)}:d>` : '*recorded*';
            const note = r.note ? ` · *${r.note}*` : '';
            return `\`${String(idx).padStart(2, '0')}.\`  **+${fmt(r.amount)}** ${coin} · ${dateStr}${note}`;
          }).join('\n')
        : '*no donation entries yet*';

      const outerRows = hist.totalPages > 1 ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`donate_me:${guildId}:${userId}:history:${Math.max(1, hist.page - 1)}:prev`)
          .setLabel('‹ prev')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(hist.page <= 1),
        new ButtonBuilder()
          .setCustomId(`donate_me:${guildId}:${userId}:history:${hist.page}:ind`)
          .setLabel(`${hist.page}/${hist.totalPages}`)
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(true),
        new ButtonBuilder()
          .setCustomId(`donate_me:${guildId}:${userId}:history:${Math.min(hist.totalPages, hist.page + 1)}:next`)
          .setLabel('next ›')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(hist.page >= hist.totalPages),
      )] : [];

      return v2Panel({
        title: `${cr}   **donation history**`,
        subtitle: `${fmt(total)} cowoncy total`,
        body: `<@${userId}>\n\n${lines}`,
        footer: `${hist.total} record${hist.total === 1 ? '' : 's'} · page ${hist.page}/${hist.totalPages}`,
        innerRows: [tabRow],
        outerRows,
        dividers: false,
        accentColor: getEmbedColor(cfg),
      });
    }

    const bodyLines = [
      `**donor**  ·  <@${userId}>`,
      `**total donated**  ·  **${fmt(total)}** ${coin}`,
      `**current tier**  ·  ${current ? `<@&${current.roleId}>` : '*none yet*'}`,
    ];
    if (next) {
      bodyLines.push(
        '',
        `**next milestone**  ·  <@&${next.roleId}>`,
        `${formatDonationProgress(cfg, total, next.threshold)}`,
        `**needed**  ·  **${fmt(next.threshold - total)}** ${coin}`
      );
    } else if (tiers.length) {
      bodyLines.push('', `*all donation milestones unlocked*`);
    }

    return v2Panel({
      title: `${cr}   **my donations**`,
      subtitle: 'overview',
      body: bodyLines.join('\n'),
      footer: 'all-time donation tracker',
      innerRows: [tabRow],
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  if (view === 'history') {
    const hist = DB.getDonorHistory(guildId, userId, page, 5);
    const lines = hist.entries.length
      ? hist.entries.map(e => {
          const ts = Math.floor((e.recorded_at || Date.now()) / 1000);
          const link = (e.source !== 'manual' && e.channel_id && e.message_id)
            ? `[View transfer ↗](https://discord.com/channels/${guildId}/${e.channel_id}/${e.message_id})`
            : (e.amount < 0 ? '*Manual adjustment*' : '*Manual credit*');
          const sign = e.amount < 0 ? '-' : '';
          return `${sp}   **${sign}${fmt(Math.abs(e.amount))}** ${coin}\n› <t:${ts}:f>  ·  ${link}`;
        }).join('\n\n')
      : `${sp}   No recorded donations yet.`;

    const outerRows = hist.totalPages > 1 ? [new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`donate_me:${guildId}:${userId}:history:${Math.max(1, hist.page - 1)}:prev`)
        .setLabel('◀')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(hist.page <= 1),
      new ButtonBuilder()
        .setCustomId(`donate_me:${guildId}:${userId}:history:${hist.page}:ind`)
        .setLabel(`${hist.page}/${hist.totalPages}`)
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`donate_me:${guildId}:${userId}:history:${Math.min(hist.totalPages, hist.page + 1)}:next`)
        .setLabel('▶')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(hist.page >= hist.totalPages),
    )] : [];

    return v2Panel({
      title: spacedTitle(cfg, 'Donation History', 'coin'),
      subtitle: spacedSubtitle(cfg, `${fmt(total)} cowoncy total`),
      dividerUrl: getBanner(cfg, 'divider'),
      body: `<@${userId}>\n\n${lines}\n\n${loopDivider(cfg)}`,
      footer: `${hist.total} record${hist.total === 1 ? '' : 's'} · Newest first · Page ${hist.page}/${hist.totalPages}`,
      innerRows: [tabRow],
      outerRows,
      accentColor: getEmbedColor(cfg),
    });
  }

  const bodyLines = [
    `${sp}   **Donor**   ⋮   <@${userId}>`,
    `${sp}   **Total Donated**   ⋮   **${fmt(total)}** ${coin}`,
    `${sp}   **Current Tier**   ⋮   ${current ? `<@&${current.roleId}>` : '*None yet*'}`,
  ];
  if (next) {
    bodyLines.push(
      '',
      `${getStyleEmoji(cfg, 'crown', 'softBunnyLove')}   **Next Milestone**   ⋮   <@&${next.roleId}>`,
      `› ${formatDonationProgress(cfg, total, next.threshold)}`,
      `› **${fmt(next.threshold - total)}** ${coin} to go`
    );
  } else if (tiers.length) {
    bodyLines.push('', `${getStyleEmoji(cfg, 'crown', 'softBunnyLove')}   *All donation milestones unlocked!*`);
  }

  const footerNote = !tiers.length
    ? 'All-Time · No reward milestones configured'
    : cfg?.donation_enabled === false
      ? 'All-Time · Tracking paused'
      : 'All-Time · Donation Tracker';

  return v2Panel({
    title: spacedTitle(cfg, 'My Donations', 'coin'),
    subtitle: spacedSubtitle(cfg, 'Overview'),
    dividerUrl: getBanner(cfg, 'divider'),
    body: bodyLines.join('\n') + `\n\n${loopDivider(cfg)}`,
    footer: footerNote,
    innerRows: [tabRow],
    accentColor: getEmbedColor(cfg),
  });
}

async function sendDonationMeCard(target, userId) {
  const guildId = target.guild?.id;
  return replyV2(target, buildDonationMeComponents(guildId, userId, 'summary', 1), {
    allowedMentions: { parse: [] },
    guildId,
  });
}

async function handleDonationMeInteraction(interaction) {
  if (!interaction.isButton()) return false;
  const m = interaction.customId.match(/^donate_me:(\d+):(\d+):(summary|history):(\d+)(?::(?:prev|ind|next))?$/);
  if (!m) return false;
  const [, guildId, userId, view, pageStr] = m;
  if (interaction.guildId !== guildId || interaction.user.id !== userId) {
    await interaction.reply({ content: 'Only the member who opened this donation card can use its buttons.', ephemeral: true }).catch(() => {});
    return true;
  }
  const page = Math.max(1, parseInt(pageStr, 10) || 1);
  await interaction.update(v2Payload(buildDonationMeComponents(guildId, userId, view, page), {
    allowedMentions: { parse: [] },
    guildId,
  })).catch(() => {});
  return true;
}

function buildDonationStatusPanel(guild, cfg) {
  const tiers = getDonationTiers(cfg);
  const settings = DB.getPrivateSettings(guild.id);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const coin = getStyleEmoji(cfg, 'coin', 'softStarGlow');
  const recipientIds = getDonationRecipientIds(guild, cfg);

  const tierList = tiers.length
    ? tiers.map(t => {
        const rw = settings.rewards?.[t.roleId] || {};
        const timeBits = [];
        if (hasPrivateTime(rw.channel)) timeBits.push(`Ch: ${formatPrivateDuration(rw.channel)}`);
        if (hasPrivateTime(rw.role)) timeBits.push(`Role: ${formatPrivateDuration(rw.role)}`);
        const meta = [...timeBits, t.description].filter(Boolean).join(' · ');
        return `${sp}   <@&${t.roleId}>   ⋮   **${formatCompactCowoncy(t.threshold)}** ${coin}${meta ? `\n-# ${meta}` : ''}`;
      }).join('\n')
    : `${sp}   *No milestone roles configured yet.*`;

  const body =
    `**Status** ⋮ ${cfg?.donation_enabled === false ? 'Paused' : 'Active'}\n` +
    `**Donation Channel** ⋮ ${cfg?.donation_channel_id ? `<#${cfg.donation_channel_id}>` : 'Not set'}\n` +
    `**Recipients (${recipientIds.length})** ⋮ ${recipientIds.length ? recipientIds.map(id => `<@${id}>`).join(', ') : 'Not set'}\n` +
    `**Log Channel** ⋮ ${cfg?.donation_log_channel_id ? `<#${cfg.donation_log_channel_id}>` : 'Disabled'}\n` +
    `**Leaderboard Channel** ⋮ ${cfg?.donation_lb_channel_id ? `<#${cfg.donation_lb_channel_id}>` : (cfg?.donation_channel_id ? `<#${cfg.donation_channel_id}>` : 'Not set')}\n\n` +
    `**Stacking Tiers (${tiers.length})**\n${tierList}\n\n${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Donation Settings', 'coin'),
    subtitle: spacedSubtitle(cfg, 'OwO Transfer Milestones'),
    dividerUrl: getBanner(cfg, 'divider'),
    body,
    footer: 'Use /panel donation-perks or /donate setup to customize tiers & perks',
    accentColor: getEmbedColor(cfg),
  });
}

async function sendDonationLeaderboardCard(target) {
  const guild = target.guild;
  if (!guild) return null;
  const cfg = DB.getConfig(guild.id);
  const { rows, summary } = DB.getDonationLeaderboardRows(guild.id, null);
  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const invokerId = target.user?.id || target.author?.id;

  const minimal = isMinimalStyle(cfg);
  const soft = isSoftStyle(cfg);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const coin = getStyleEmoji(cfg, 'coin', 'softStarGlow');
  const rankIcons = [getEmoji(cfg, 'lb1'), getEmoji(cfg, 'lb2'), getEmoji(cfg, 'lb3')];

  let highlightId = null;

  const renderPage = async (page, disabled = false) => {
    const safePage = Math.max(1, Math.min(page, totalPages));
    const slice = rows.slice((safePage - 1) * pageSize, safePage * pageSize);
    const lines = [];
    for (let i = 0; i < slice.length; i++) {
      const r = slice[i];
      const rank = (safePage - 1) * pageSize + i;
      const member = guild.members.cache.get(r.userId)
        || await guild.members.fetch(r.userId).catch(() => null);
      const name = member?.displayName || member?.user?.username || `User ${r.userId}`;
      const prefix = minimal
        ? (rank < 3 ? rankIcons[rank] : `\`${String(rank + 1).padStart(2, '0')}.\``)
        : (rank < 3 ? rankIcons[rank] : `\`${String(rank + 1).padStart(2, '0')}.\``);
      const nameLabel = r.userId === highlightId
        ? (minimal ? `› **${name}** *(you)*` : `➤ ***${name}*** *(You)*`)
        : `**${name}**`;
      lines.push(minimal
        ? `${prefix}   ${nameLabel}  —  **${fmt(r.amount)}** ${coin}`
        : `${prefix}   ${nameLabel}   ⋮   **${fmt(r.amount)}** ${coin}`);
    }

    const navRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('dlb_prev').setLabel(minimal ? '‹ prev' : '◀').setStyle(ButtonStyle.Secondary).setDisabled(disabled || safePage <= 1),
      new ButtonBuilder().setCustomId('dlb_myrank').setLabel(minimal ? 'my rank' : 'My Rank').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
      new ButtonBuilder().setCustomId('dlb_page').setLabel(`${safePage}/${totalPages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId('dlb_next').setLabel(minimal ? 'next ›' : '▶').setStyle(ButtonStyle.Secondary).setDisabled(disabled || safePage >= totalPages),
    );

    if (minimal) {
      return v2Panel({
        title: `${getEmoji(cfg, 'seal')}   **donation leaderboard**`,
        subtitle: `total ${fmt(summary.totalAmount)} · ${summary.donors} donor${summary.donors === 1 ? '' : 's'}`,
        body: lines.length ? lines.join('\n') : '*no donations tracked yet*',
        footer: `all-time · page ${safePage}/${totalPages}`,
        innerRows: [navRow],
        dividers: false,
        accentColor: getEmbedColor(cfg),
      });
    }

    return v2Panel({
      title: spacedTitle(cfg, 'Donation Leaderboard', 'crown'),
      subtitle: spacedSubtitle(cfg, `Total: ${fmt(summary.totalAmount)} · ${summary.donors} Donor${summary.donors === 1 ? '' : 's'}`),
      bannerUrl: getBanner(cfg, 'leaderboard'),
      dividerUrl: getBanner(cfg, 'divider'),
      body: `${lines.length ? lines.join('\n') : `${sp}   No donations tracked yet.`}\n\n${loopDivider(cfg)}`,
      footer: `All-Time · Page ${safePage}/${totalPages}`,
      innerRows: [navRow],
      accentColor: getEmbedColor(cfg),
    });
  };

  let page = 1;
  const sent = await replyV2(target, await renderPage(page, false), {
    allowedMentions: { parse: [] },
    guildId: guild.id,
    fetchReply: true,
  });
  if (!sent) return null;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 180_000 });
  collector.on('collect', async (i) => {
    if (i.customId === 'dlb_myrank') {
      const idx = rows.findIndex(r => r.userId === i.user.id);
      if (idx === -1) {
        return i.reply({ content: 'You are not on the donation leaderboard yet.', ephemeral: true }).catch(() => {});
      }
      page = Math.floor(idx / pageSize) + 1;
      highlightId = i.user.id;
      await i.update(v2Payload(await renderPage(page, false), { allowedMentions: { parse: [] }, guildId: guild.id })).catch(() => {});
      return i.followUp({
        content: `You are **#${idx + 1}** of ${rows.length} — **${fmt(rows[idx].amount)}** cowoncy.`,
        ephemeral: true,
      }).catch(() => {});
    }
    if (i.user.id !== invokerId) {
      return i.reply({ content: "This isn't your leaderboard — run `-donate lb` or `/donatelb` yourself.", ephemeral: true }).catch(() => {});
    }
    if (i.customId === 'dlb_prev') page = Math.max(1, page - 1);
    if (i.customId === 'dlb_next') page = Math.min(totalPages, page + 1);
    await i.update(v2Payload(await renderPage(page, false), { allowedMentions: { parse: [] }, guildId: guild.id })).catch(() => {});
  });
  collector.on('end', async () => {
    sent.edit(v2Payload(await renderPage(page, true), { allowedMentions: { parse: [] }, guildId: guild.id })).catch(() => {});
  });
  return sent;
}

module.exports = {
  DEFAULT_DONATION_TIERS,
  formatCompactCowoncy,
  getDonationTiers,
  ensureDefaultDonationTiers,
  migrateLegacyDonationConfig,
  getDonationRecipientIds,
  getDonationRecipientId,
  setDonationRecipients,
  syncDonorTierRoles,
  syncGradientExclusiveRoles,
  syncAllDonorsToCurrentTiers,
  upsertDonationTier,
  refreshDonationPanelsNow,
  applyDonationRecord,
  handleLiveDonationMessage,
  scanDonationChannelHistory,
  updateDonationLeaderboard,
  scheduleDonationLeaderboard,
  sendDonationMeCard,
  handleDonationMeInteraction,
  buildDonationStatusPanel,
  sendDonationLeaderboardCard,
};
