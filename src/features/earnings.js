'use strict';

const DB = require('../../db');
const { OWO_BOT_ID } = require('../constants');
const {
  fmt, parseOwOConfirmation, getEmoji, getStyleEmoji, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const { getPayoutChannels } = require('./vouch');
const { v2Panel, replyV2 } = require('../v2');

async function scanPayoutChannelsHistory(guild, { channel = null, wipe = false, onProgress = null } = {}) {
  const cfg = DB.getConfig(guild.id);
  if (wipe) DB.clearGuildEarnings(guild.id);

  const channelIds = channel ? [channel.id] : getPayoutChannels(guild.id, cfg);
  if (!channelIds.length) {
    return {
      ok: false,
      error: 'No payout channels configured. Add them via `/setup vouch payout` first.',
      results: [],
    };
  }

  const results = [];
  let totalScanned = 0;
  let totalMatched = 0;
  let totalRecorded = 0;
  let totalAmountAdded = 0;

  // Scan one payout channel at a time sequentially
  for (let idx = 0; idx < channelIds.length; idx++) {
    const chId = channelIds[idx];
    const ch = (channel?.id === chId ? channel : null)
      || guild.channels.cache.get(chId)
      || await guild.channels.fetch(chId).catch(() => null);

    if (!ch?.isTextBased?.()) {
      results.push({ channelId: chId, skipped: true, scannedMessages: 0, matchedCount: 0, recordedCount: 0, totalAdded: 0 });
      continue;
    }

    if (typeof onProgress === 'function') {
      await onProgress(`Scanning <#${ch.id}> (${idx + 1}/${channelIds.length})...`).catch(() => {});
    }

    let before = undefined;
    let scannedMessages = 0;
    let lastProgressAt = 0;
    const matched = [];

    while (true) {
      const fetchOpts = before ? { limit: 100, before } : { limit: 100 };
      let batch = null;
      for (let attempt = 0; attempt <= 2; attempt++) {
        let timer = null;
        try {
          batch = await Promise.race([
            ch.messages.fetch(fetchOpts),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('FETCH_TIMEOUT')), 25_000);
            }),
          ]);
          clearTimeout(timer);
          break;
        } catch (err) {
          if (timer) clearTimeout(timer);
          if (err?.code === 50001 || err?.code === 50013 || err?.code === 10003) break;
          if (attempt < 2) await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
      if (!batch || batch.size === 0) break;

      scannedMessages += batch.size;
      const sorted = [...batch.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
      for (const msg of batch.values()) {
        if (msg.author?.id !== OWO_BOT_ID) continue;
        const owo = parseOwOConfirmation(msg);
        if (!owo || !owo.staffId || !owo.playerId || owo.staffId === owo.playerId || owo.amount <= 0) continue;
        matched.push({
          messageId: msg.id,
          channelId: ch.id,
          staffId: owo.staffId,
          playerId: owo.playerId,
          amount: owo.amount,
          recordedAt: msg.createdTimestamp || Date.now(),
        });
      }

      if (typeof onProgress === 'function' && Date.now() - lastProgressAt >= 4000) {
        lastProgressAt = Date.now();
        await onProgress(`Scanning <#${ch.id}> (${idx + 1}/${channelIds.length}) — **${fmt(scannedMessages)}** msgs in channel...`).catch(() => {});
      }

      before = sorted[0]?.id;
      if (batch.size < 100) break;
    }

    const res = DB.recordPayoutEarningsBatch(guild.id, matched);
    totalScanned += scannedMessages;
    totalMatched += matched.length;
    totalRecorded += res.recordedCount;
    totalAmountAdded += res.totalAdded;

    results.push({
      channelId: ch.id,
      skipped: false,
      scannedMessages,
      matchedCount: matched.length,
      recordedCount: res.recordedCount,
      totalAdded: res.totalAdded,
    });
  }

  return {
    ok: true,
    results,
    totalScanned,
    totalMatched,
    totalRecorded,
    totalAmountAdded,
    summary: DB.getGuildEarningsSummary(guild.id),
  };
}

function buildEarningsBody(guildId, userId, cfg) {
  const stats = DB.getUserEarnings(guildId, userId);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const coin = getEmoji(cfg, 'cowoncy');

  if (!stats.count) {
    return (
      `${sp}   **Total Earned** · **0** ${coin}\n` +
      `${sp}   **Payouts Received** · **0**\n\n` +
      `*No recorded OwO payouts found yet.*`
    );
  }

  const chLines = stats.byChannel.slice(0, 4).map(c =>
    `• <#${c.channelId}> · **${fmt(c.total)}** ${coin} *(${c.count})*`
  ).join('\n');

  const recentLines = stats.recent.map(r =>
    `• **${fmt(r.amount)}** ${coin} from <@${r.staff_id}> · <#${r.channel_id}> · <t:${Math.floor((r.recorded_at || Date.now()) / 1000)}:R>`
  ).join('\n');

  return (
    `${sp}   **Total Earned** · **${fmt(stats.totalEarned)}** ${coin}\n` +
    `${sp}   **Payouts Received** · **${stats.count}**` +
    (stats.firstAt ? ` *(since <t:${Math.floor(stats.firstAt / 1000)}:d>)*` : '') +
    `\n\n**By Payout Channel**\n${chLines}` +
    `\n\n**Recent Payouts**\n${recentLines}`
  );
}

function buildEarningsPanel(guild, targetUser) {
  const cfg = DB.getConfig(guild.id);
  const avatarUrl = targetUser.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;
  const body = buildEarningsBody(guild.id, targetUser.id, cfg);

  return v2Panel({
    title: spacedTitle(cfg, `${targetUser.username}'s Earnings`, 'cowoncy'),
    subtitle: spacedSubtitle(cfg, guild.name),
    thumbnailUrl: avatarUrl,
    body: `${body}\n\n${loopDivider(cfg)}`,
    footer: `Fetched from configured payout channels · ${guild.name}`,
    accentColor: getEmbedColor(cfg),
  });
}

async function sendEarningsCard(target, targetUser) {
  const guild = target.guild;
  const panel = buildEarningsPanel(guild, targetUser);
  return replyV2(target, panel, { allowedMentions: { parse: [] } });
}

function buildServerSpendingPanel(guild) {
  const cfg = DB.getConfig(guild.id);
  const summary = DB.getGuildEarningsSummary(guild.id);
  const coin = getEmoji(cfg, 'cowoncy');
  const k1 = getEmoji(cfg, 'kanna1');
  const k2 = getEmoji(cfg, 'kanna2');
  const k3 = getEmoji(cfg, 'kanna3');

  const body =
    `\u2003\u2003${coin}   **${fmt(summary.totalPaid)}**\n` +
    `\u2003\u2003${k1}${k2}${k3}\n\n` +
    `-# ${fmt(summary.count)} total payouts across ${fmt(summary.playerCount)} players`;

  return v2Panel({
    title: spacedTitle(cfg, 'BEHOLD', 'crown'),
    subtitle: spacedSubtitle(cfg, `${guild.name} · Total Server Spending`),
    body,
    accentColor: getEmbedColor(cfg),
  });
}

async function sendServerSpendingCard(target) {
  const guild = target.guild;
  return replyV2(target, buildServerSpendingPanel(guild), { allowedMentions: { parse: [] }, guildId: guild.id });
}

module.exports = {
  scanPayoutChannelsHistory,
  buildEarningsBody,
  buildEarningsPanel,
  sendEarningsCard,
  buildServerSpendingPanel,
  sendServerSpendingCard,
};
