'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../../db');
const { OWO_BOT_ID, OWNER_ID, COLOR_SUCCESS, COLOR_WARNING } = require('../constants');
const {
  fmt, parseOwOConfirmation, getEmoji, getStyleEmoji, isSoftStyle,
  getBanner, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, sendV2, replyV2,
} = require('../v2');

const donorLocks = new Map();
const lbQueues = new Map();
const lbScheduled = new Map();

function getDonationTiers(cfg) {
  const entries = Array.isArray(cfg?.donation_tiers) ? cfg.donation_tiers : [];
  const byRole = new Map();
  for (const e of entries) {
    const threshold = Number(e?.threshold);
    if (e?.roleId && Number.isSafeInteger(threshold) && threshold > 0) {
      byRole.set(String(e.roleId), { roleId: String(e.roleId), threshold });
    }
  }
  return [...byRole.values()].sort((a, b) => a.threshold - b.threshold || a.roleId.localeCompare(b.roleId));
}

function getDonationRecipientId(guild, cfg) {
  return cfg?.donation_recipient_id || OWNER_ID || guild?.ownerId || null;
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

async function syncDonorTierRoles(guild, cfg, userId, { isAdjustment = false, syncPrivateMember = null } = {}) {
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

  if (awardedRoleIds.length && typeof syncPrivateMember === 'function') {
    await syncPrivateMember(member).catch(() => {});
  }

  return { totalAmount, awardedRoleIds, removedRoleIds };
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

  const targetRecipientId = getDonationRecipientId(message.guild, cfg);
  if (targetRecipientId && owo.playerId !== targetRecipientId) return false;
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
  const cfg = DB.getConfig(guild.id) || {};
  const targetRecipientId = getDonationRecipientId(guild, cfg);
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
      if (targetRecipientId && owo.playerId !== targetRecipientId) continue;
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
  if (latestCfg?.donation_enabled !== false && tiers.length) {
    const donorIds = new Set([...touchedDonors, ...DB.getAllGuildDonorIds(guild.id)]);
    for (const userId of donorIds) {
      const r = await withDonorLock(guild.id, userId, () =>
        syncDonorTierRoles(guild, latestCfg, userId, { isAdjustment: false, syncPrivateMember })
      );
      if (r.awardedRoleIds.length) rolesSynced++;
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
    recipientId: targetRecipientId,
    lbCreated: Boolean(lbMsg),
  };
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
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const coin = getStyleEmoji(cfg, 'coin', 'softStarGlow');
  const recipientId = getDonationRecipientId(guild, cfg);

  const tierList = tiers.length
    ? tiers.map(t => `${sp}   <@&${t.roleId}>   ⋮   **${fmt(t.threshold)}** ${coin}`).join('\n')
    : `${sp}   *No milestone roles configured yet.*`;

  const body =
    `**Status** ⋮ ${cfg?.donation_enabled === false ? 'Paused' : 'Active'}\n` +
    `**Donation Channel** ⋮ ${cfg?.donation_channel_id ? `<#${cfg.donation_channel_id}>` : 'Not set'}\n` +
    `**Recipient** ⋮ ${recipientId ? `<@${recipientId}>` : 'Not set'}\n` +
    `**Log Channel** ⋮ ${cfg?.donation_log_channel_id ? `<#${cfg.donation_log_channel_id}>` : 'Disabled'}\n` +
    `**Leaderboard Channel** ⋮ ${cfg?.donation_lb_channel_id ? `<#${cfg.donation_lb_channel_id}>` : (cfg?.donation_channel_id ? `<#${cfg.donation_channel_id}>` : 'Not set')}\n\n` +
    `**Stacking Tiers**\n${tierList}\n\n${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Donation Settings', 'coin'),
    subtitle: spacedSubtitle(cfg, 'OwO Transfer Milestones'),
    dividerUrl: getBanner(cfg, 'divider'),
    body,
    footer: 'Use /donate setup, /donate channel, /donate recipient to configure',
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
      const prefix = rank < 3 ? rankIcons[rank] : `\`${String(rank + 1).padStart(2, '0')}.\``;
      const nameLabel = r.userId === highlightId ? `➤ ***${name}*** *(You)*` : `**${name}**`;
      lines.push(`${prefix}   ${nameLabel}   ⋮   **${fmt(r.amount)}** ${coin}`);
    }

    const navRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('dlb_prev').setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(disabled || safePage <= 1),
      new ButtonBuilder().setCustomId('dlb_myrank').setLabel('My Rank').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
      new ButtonBuilder().setCustomId('dlb_page').setLabel(`${safePage}/${totalPages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId('dlb_next').setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(disabled || safePage >= totalPages),
    );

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
  getDonationTiers,
  getDonationRecipientId,
  syncDonorTierRoles,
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
