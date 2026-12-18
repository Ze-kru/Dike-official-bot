'use strict';

const crypto = require('node:crypto');
const { ComponentType } = require('discord.js');
const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_WARNING, COLOR_DANGER } = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, isMinimalStyle, getBanner, getEmbedColor,
  spacedTitle, spacedSubtitle, loopDivider, reactWithCustomEmoji, parseOwOConfirmation,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, sendV2, replyV2,
} = require('../v2');

const activePcPayoutSessions = new Map(); // sessionId -> session state
const processedPcPayoutMessages = new Set(); // OwO message IDs handled by queue
const PC_PAYOUT_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

function pcActionWord(type) {
  return type === 'curse' ? 'curses' : 'prays';
}

async function claimPcReward(guild, userId) {
  const cfg   = DB.getConfig(guild.id);
  const entry = DB.getPcEntry(guild.id, userId);
  if (!cfg?.pc_event_target_id || !entry || entry.count < cfg.pc_event_goal) return null;

  const rate = cfg.pc_rate || 0;
  DB.claimPc(guild.id, userId, rate);

  // Mark matching unclaimed Mail entry as claimed so channel Claim & -mail stay in sync
  const mailItems = DB.getUnclaimedMailForUser(guild.id, userId)
    .filter(m => m.kind === 'praycurse' && m.target_id === cfg.pc_event_target_id && m.pc_type === cfg.pc_event_type);
  for (const m of mailItems) DB.markMailClaimed(m.id);

  const pendingRec = rate > 0
    ? DB.addPcPendingPayout({
        guildId: guild.id,
        userId,
        targetId: cfg.pc_event_target_id,
        pcType: cfg.pc_event_type,
        pcGoal: cfg.pc_event_goal,
        count: entry.count,
        amount: rate,
        source: 'claim',
      })
    : null;

  const payoutCh = cfg.pc_payout_channel_id
    ? (guild.channels.cache.get(cfg.pc_payout_channel_id) || await guild.channels.fetch(cfg.pc_payout_channel_id).catch(() => null))
    : null;

  if (payoutCh) {
    const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
    await sendV2(payoutCh, v2Panel({
      title: spacedTitle(cfg, 'Pray/Curse Reward Claimed', 'pcevent'),
      body:
        (pendingRec ? `${sp}   **Pending ID** ⋮ **#${pendingRec.id}**\n` : '') +
        `${sp}   **Player** ⋮ <@${userId}>\n` +
        `${sp}   **Completed** ⋮ **${cfg.pc_event_goal}** ${pcActionWord(cfg.pc_event_type)} on <@${cfg.pc_event_target_id}>\n\n` +
        `${loopDivider(cfg)}\n` +
        `**Pay command** ⋮ \`owo give <@${userId}> ${rate}\``,
      accentColor: COLOR_SUCCESS,
    }), { allowedMentions: { users: [cfg.pc_event_target_id] } });
  }

  await refreshOpenPcPayoutMenusForGuild(guild);
  return { rate, goal: cfg.pc_event_goal, pendingId: pendingRec?.id || null };
}

async function claimMailPcReward(guild, mailClaimId, requestingUserId) {
  const item = DB.getMailClaimById(mailClaimId);
  if (!item || item.guild_id !== guild.id || item.user_id !== requestingUserId || item.claimed_at) {
    return null;
  }

  const cfg = DB.getConfig(guild.id);
  const entry = DB.getPcEntry(guild.id, requestingUserId);
  const matchesActive = Boolean(
    cfg?.pc_event_target_id &&
    entry?.awaiting_claim &&
    cfg.pc_event_target_id === item.target_id &&
    cfg.pc_event_type === item.pc_type
  );

  if (matchesActive) {
    DB.claimPc(guild.id, requestingUserId, item.amount || cfg.pc_rate || 0);
  } else {
    DB.addPcEarned(guild.id, requestingUserId, item.amount || 0);
  }

  DB.markMailClaimed(item.id);

  const pendingRec = (item.amount || 0) > 0
    ? DB.addPcPendingPayout({
        guildId: guild.id,
        userId: requestingUserId,
        targetId: item.target_id,
        pcType: item.pc_type,
        pcGoal: item.pc_goal || item.count,
        count: item.count || item.pc_goal,
        amount: item.amount || 0,
        source: 'mail',
      })
    : null;

  const payoutCh = cfg?.pc_payout_channel_id
    ? (guild.channels.cache.get(cfg.pc_payout_channel_id) || await guild.channels.fetch(cfg.pc_payout_channel_id).catch(() => null))
    : null;

  if (payoutCh) {
    const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
    await sendV2(payoutCh, v2Panel({
      title: spacedTitle(cfg, 'Pray/Curse Reward Claimed (Mail)', 'pcevent'),
      body:
        (pendingRec ? `${sp}   **Pending ID** ⋮ **#${pendingRec.id}**\n` : '') +
        `${sp}   **Player** ⋮ <@${requestingUserId}>\n` +
        `${sp}   **Completed** ⋮ **${item.count || item.pc_goal}** ${pcActionWord(item.pc_type)} on <@${item.target_id}>\n\n` +
        `${loopDivider(cfg)}\n` +
        `**Pay command** ⋮ \`owo give <@${requestingUserId}> ${item.amount}\``,
      accentColor: COLOR_SUCCESS,
    }), { allowedMentions: { users: item.target_id ? [item.target_id] : [] } });
  }

  await refreshOpenPcPayoutMenusForGuild(guild);
  return { rate: item.amount || 0, goal: item.pc_goal || item.count, pendingId: pendingRec?.id || null };
}

function getMailPcClaimRows(guildId, userId) {
  const cfg = DB.getConfig(guildId);
  // Adopt legacy awaiting_claim entries created before Mail existed
  const pcEntry = DB.getPcEntry(guildId, userId);
  if (cfg?.pc_event_target_id && pcEntry?.awaiting_claim) {
    const existing = DB.getUnclaimedMailForUser(guildId, userId)
      .some(m => m.kind === 'praycurse' && m.target_id === cfg.pc_event_target_id && m.pc_type === cfg.pc_event_type);
    if (!existing) {
      DB.addMailClaim({
        guildId,
        userId,
        kind: 'praycurse',
        pcType: cfg.pc_event_type,
        pcGoal: cfg.pc_event_goal,
        targetId: cfg.pc_event_target_id,
        count: pcEntry.count,
        amount: cfg.pc_rate || 0,
      });
    }
  }
  return DB.getUnclaimedMailForUser(guildId, userId).filter(m => m.kind === 'praycurse');
}

async function sendPcCongrats(message, cfg, entry, targetUser = message.author) {
  const actionWord   = pcActionWord(cfg.pc_event_type);
  const targetMember = await message.guild.members.fetch(cfg.pc_event_target_id).catch(() => null);
  const targetName   = targetMember?.user.username || 'the target';

  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const buildCard = (disabled = false) => v2Panel({
    title: spacedTitle(cfg, 'Goal Completed!', 'pcevent'),
    subtitle: spacedSubtitle(cfg, targetUser.username),
    body: `${sp}   You completed **${entry.count}** **${actionWord}** on **${targetName}**!\n-# Missed this prompt? Run \`-mail\` anytime to claim.`,
    innerRows: disabled ? [] : [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`pc_claim_${targetUser.id}`).setLabel('Claim Reward').setStyle(ButtonStyle.Success)
      ),
    ],
    accentColor: COLOR_SUCCESS,
  });

  const sent = await message.reply(v2Payload(buildCard())).catch(() => null);
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 24 * 60 * 60 * 1000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== targetUser.id) {
      return i.reply({ content: "This isn't your claim button.", ephemeral: true }).catch(() => {});
    }
    await i.update(v2Payload(buildCard(true))).catch(() => {});
    collector.stop();

    const result = await claimPcReward(message.guild, targetUser.id);
    if (!result) {
      await i.followUp({ content: '⚠️ This claim is no longer valid — the event may have changed.', ephemeral: true }).catch(() => {});
    } else {
      await i.followUp(v2Payload(v2Notice(`✅ Claim submitted for **${fmt(result.rate)}** cowoncy!`), { ephemeral: true })).catch(() => {});
    }
  });
  collector.on('end', () => {
    sent.edit(v2Payload(buildCard(true))).catch(() => {});
  });
}

async function handlePcBotConfirmation(message, cfg) {
  if (DB.isCategoryIgnored(message.guild.id, 'praycurse', message.channel.id)) return;

  const isCurse = message.content.includes('puts a curse on');
  const isPray  = message.content.includes('prays for');
  if (!isCurse && !isPray) return;

  const type = isCurse ? 'curse' : 'pray';
  if (type !== cfg.pc_event_type) return;

  const ids = [...message.content.matchAll(/<@!?(\d+)>/g)].map(m => m[1]);
  const [actorId, targetId] = ids;
  if (!actorId || !targetId || targetId !== cfg.pc_event_target_id) return;

  const existing = DB.getPcEntry(message.guild.id, actorId);
  if (existing?.awaiting_claim) return;

  const actorMember = await message.guild.members.fetch(actorId).catch(() => null);
  const actorName   = actorMember?.user?.username || actorId;

  const entry = DB.incrementPc(message.guild.id, actorId, actorName);
  const emojiKey = type === 'curse' ? 'rose' : 'pcevent';
  await reactWithCustomEmoji(message, cfg, emojiKey, type === 'curse' ? '🌹' : '🙏');

  if (entry.count >= cfg.pc_event_goal) {
    DB.markPcAwaitingClaim(message.guild.id, actorId, true);
    DB.addMailClaim({
      guildId: message.guild.id,
      userId: actorId,
      kind: 'praycurse',
      pcType: cfg.pc_event_type,
      pcGoal: cfg.pc_event_goal,
      targetId: cfg.pc_event_target_id,
      count: entry.count,
      amount: cfg.pc_rate || 0,
    });
    await sendPcCongrats(message, cfg, entry, { id: actorId, username: actorName });
  }
}

async function finalizePcEvent(guild, type, targetId, amount) {
  const cfg = DB.getConfig(guild.id);
  if (cfg?.pc_event_target_id) {
    const leftover = DB.getAllPcEntries(guild.id).filter(e => e.count > 0 && !e.awaiting_claim);
    if (leftover.length) {
      const ch = cfg.pc_payout_channel_id
        ? (guild.channels.cache.get(cfg.pc_payout_channel_id) || await guild.channels.fetch(cfg.pc_payout_channel_id).catch(() => null))
        : null;
      const rate = cfg.pc_rate || 0;
      const goal = cfg.pc_event_goal || 1;
      const actionWord = pcActionWord(cfg.pc_event_type);
      for (const e of leftover) {
        const payout = Math.round((e.count / goal) * rate);
        DB.addPcEarned(guild.id, e.user_id, payout);
        const pendingRec = payout > 0
          ? DB.addPcPendingPayout({
              guildId: guild.id,
              userId: e.user_id,
              targetId: cfg.pc_event_target_id,
              pcType: cfg.pc_event_type,
              pcGoal: goal,
              count: e.count,
              amount: payout,
              source: 'flush',
            })
          : null;
        if (ch) {
          await sendV2(ch, v2Panel({
            title: '📦  Prorated Event Flush',
            body:
              (pendingRec ? `**Pending ID** ⋮ **#${pendingRec.id}**\n` : '') +
              `**Player** ⋮ <@${e.user_id}>\n` +
              `**Progress** ⋮ **${e.count}** ${actionWord} on <@${cfg.pc_event_target_id}>\n\n` +
              `**Pay command** ⋮ \`owo give <@${e.user_id}> ${payout}\``,
            accentColor: COLOR_WARNING,
          }), { allowedMentions: { users: [cfg.pc_event_target_id] } });
        }
      }
    }
    DB.resetPcProgressCounts(guild.id);
  }

  DB.setConfigField(guild.id, 'pc_event_type', type);
  DB.setConfigField(guild.id, 'pc_event_target_id', targetId);
  DB.setConfigField(guild.id, 'pc_event_goal', amount);
}

async function sendPcStatus(message) {
  const cfg = DB.getConfig(message.guild.id);
  if (!cfg?.pc_event_target_id) {
    return sendV2(message.channel, v2Notice(`${getEmoji(cfg, 'pcevent')} No pray/curse event is currently active.`));
  }
  const entry = DB.getPcEntry(message.guild.id, message.author.id) || { count: 0, claims: 0, earned: 0 };
  const actionWord = pcActionWord(cfg.pc_event_type);
  const sp = getEmoji(cfg, 'sparkle');
  const coin = getEmoji(cfg, 'coin');
  return sendV2(message.channel, v2Panel({
    title: spacedTitle(cfg, 'Your Pray/Curse Progress', 'pcevent'),
    subtitle: spacedSubtitle(cfg, 'Active Event'),
    bannerUrl: getBanner(cfg, 'praycurse'),
    dividerUrl: getBanner(cfg, 'divider'),
    body:
      `${sp}   **Target** ⋮ <@${cfg.pc_event_target_id}>\n` +
      `${sp}   **Progress** ⋮ **${entry.count}** / **${cfg.pc_event_goal}** ${actionWord}\n` +
      `${sp}   **Claims** ⋮ \`${entry.claims || 0}\`\n` +
      `${sp}   **Total Earned** ⋮ \`${fmt(entry.earned || 0)}\` ${coin}` +
      (entry.awaiting_claim ? `\n\n${getStyleEmoji(cfg, 'mail', 'mail')}   *Reward ready — run \`-mail\` to claim!*` : ''),
    accentColor: getEmbedColor(cfg),
  }), { allowedMentions: { parse: [] } });
}

async function confirmPcEventInteraction(interaction, type, targetId, amount) {
  const cfg        = DB.getConfig(interaction.guild.id);
  const hasActive  = !!cfg?.pc_event_target_id;
  const actionWord = pcActionWord(type);

  const buildPrompt = (statusNote = null, disabled = false) => v2Panel({
    title: spacedTitle(cfg, 'Confirm New Pray/Curse Event', 'pcevent'),
    body:
      `**Type** ⋮ ${type}\n` +
      `**Target** ⋮ <@${targetId}>\n` +
      `**Goal** ⋮ ${amount} ${actionWord}\n\n` +
      (statusNote || (hasActive
        ? '⚠️ Starting this will end the current event and flush unpaid progress to the payout channel.'
        : 'This will start tracking immediately.')),
    innerRows: disabled ? [] : [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('pcev_confirm').setLabel('Confirm').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('pcev_cancel').setLabel('Cancel').setStyle(ButtonStyle.Danger)
      ),
    ],
    accentColor: getEmbedColor(cfg),
  });

  const sent = await replyV2(interaction, buildPrompt(), { fetchReply: true });
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 60_000, max: 1 });
  collector.on('collect', async (i) => {
    if (i.user.id !== interaction.user.id) {
      return i.reply({ content: 'Only the person who ran this command can confirm it.', ephemeral: true }).catch(() => {});
    }
    if (i.customId === 'pcev_cancel') {
      return i.update(v2Payload(buildPrompt('❌ Cancelled.', true))).catch(() => {});
    }
    await finalizePcEvent(interaction.guild, type, targetId, amount);
    await i.update(v2Payload(buildPrompt(`✅ New pray/curse event started — tracking **${type}** on <@${targetId}> (goal **${amount}**).`, true))).catch(() => {});
  });
  collector.on('end', (collected) => {
    if (collected.size === 0) sent.edit(v2Payload(buildPrompt('⌛ Confirmation timed out.', true))).catch(() => {});
  });
}

// ── Interactive PC Event Payout Host Menu ───────────────────────
function cleanupExpiredPcPayoutSessions() {
  const cutoff = Date.now() - PC_PAYOUT_SESSION_TTL_MS;
  for (const [id, s] of activePcPayoutSessions.entries()) {
    if ((s.updatedAt || 0) < cutoff) activePcPayoutSessions.delete(id);
  }
}

function buildPcPayoutPromptCard(guild, cfg, item, { remainingCount = 1, totalPendingAmount = 0, hostId = null } = {}) {
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  if (isMinimalStyle(cfg)) {
    return v2Panel({
      title: `${getEmoji(cfg, 'pcevent')}   **pc payout due (#${item.id})**`,
      body:
        `**pending id**  ·  **#${item.id}**   |   **player**  ·  <@${item.user_id}>\n` +
        `**completed**  ·  **${item.count || item.pc_goal || cfg?.pc_event_goal || '?'}** ${pcActionWord(item.pc_type || cfg?.pc_event_type)} on ${item.target_id ? `<@${item.target_id}>` : '*target*'}\n\n` +
        `**pay**  ·  \`owo give <@${item.user_id}> ${item.amount}\``,
      footer: `${remainingCount} pending (${fmt(totalPendingAmount)} cowoncy total)${hostId ? ' · run command to auto-advance' : ''}`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }
  return v2Panel({
    title: spacedTitle(cfg, `Pray/Curse Payout Due (#${item.id})`, 'pcevent'),
    body:
      `${sp}   **Pending ID** ⋮ **#${item.id}**\n` +
      `${sp}   **Player** ⋮ <@${item.user_id}>\n` +
      `${sp}   **Completed** ⋮ **${item.count || item.pc_goal || cfg?.pc_event_goal || '?'}** ${pcActionWord(item.pc_type || cfg?.pc_event_type)} on ${item.target_id ? `<@${item.target_id}>` : '*target*'}\n\n` +
      `${loopDivider(cfg)}\n` +
      `**Pay command** ⋮ \`owo give <@${item.user_id}> ${item.amount}\``,
    footer: `${remainingCount} pending (${fmt(totalPendingAmount)} cowoncy total)${hostId ? ' · Run owo give above to auto-advance' : ''}`,
    accentColor: COLOR_WARNING,
  });
}

function buildPcPayoutDoneCard(guild, cfg, session, stats = null) {
  const check = getEmoji(cfg, 'vouched');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const cw = getEmoji(cfg, 'cowoncy');
  if (isMinimalStyle(cfg)) {
    return v2Panel({
      title: `${check}   **all pc payouts paid**`,
      body:
        `**0** pending payouts left\n` +
        `· **paid this session**  —  **${fmt(session.paidInSession)}** (**${fmt(session.paidAmountInSession)}** ${cw})\n` +
        `· **host**  —  <@${session.hostId}>` +
        (stats ? `\n· **all-time paid**  —  **${fmt(stats.paidCount)}** (**${fmt(stats.paidAmount)}** ${cw})` : ''),
      footer: 'payout queue cleared',
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }
  return v2Panel({
    title: spacedTitle(cfg, 'All Pray/Curse Payouts Paid!', 'pcevent'),
    body:
      `${check}   **All payouts are paid** — there are **0** pending payouts left!\n\n` +
      `${sp}   **Paid This Session** ⋮ **${fmt(session.paidInSession)}** payout(s) (**${fmt(session.paidAmountInSession)}** ${cw})\n` +
      `${sp}   **Host** ⋮ <@${session.hostId}>` +
      (stats ? `\n${sp}   **All-Time Paid** ⋮ **${fmt(stats.paidCount)}** (**${fmt(stats.paidAmount)}** ${cw})` : '') +
      `\n\n${loopDivider(cfg)}`,
    footer: 'Payout queue cleared',
    accentColor: COLOR_SUCCESS,
  });
}

function buildPcPayoutMenuPanel(guild, session, disabled = false) {
  const cfg = DB.getConfig(guild.id);
  const minimal = isMinimalStyle(cfg);
  const stats = DB.getPcPayoutStats(guild.id);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const st = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const cw = getEmoji(cfg, 'cowoncy');
  const onIcon = getEmoji(cfg, 'checkBlk');

  let statusText = minimal ? 'idle *(press start)*' : '⏸️ Idle *(press **Start** to begin)*';
  let accent = getEmbedColor(cfg);
  if (session.active) {
    statusText = minimal
      ? (session.currentItemId ? `paying active *(#${session.currentItemId})*` : 'paying active')
      : (session.currentItemId ? `🟢 Paying Active *(currently on **#${session.currentItemId}**)*` : '🟢 Paying Active');
    if (!minimal) accent = COLOR_WARNING;
  } else if (stats.pendingCount === 0) {
    statusText = minimal ? `${onIcon} all payouts paid *(0 pending)*` : '✅ All Payouts Paid *(0 pending)*';
    if (!minimal) accent = COLOR_SUCCESS;
  } else if (session.stopped) {
    statusText = minimal ? 'stopped *(press start to resume)*' : '⏹️ Stopped *(press **Start** to resume)*';
  }

  const eventSummary = cfg?.pc_event_target_id
    ? `**${cfg.pc_event_type}** on <@${cfg.pc_event_target_id}> · ${minimal ? 'goal' : 'Goal'} **${fmt(cfg.pc_event_goal || 0)}** · ${minimal ? 'rate' : 'Rate'} **${fmt(cfg.pc_rate || 0)}** ${cw}`
    : `*${minimal ? 'no active event' : 'No active event'}* · ${minimal ? 'rate' : 'Rate'} **${fmt(cfg?.pc_rate || 0)}** ${cw}`;

  const previewLines = stats.pending.length
    ? stats.pending.slice(0, 6).map(p => {
        const curMark = session.active && p.id === session.currentItemId ? (minimal ? '› ' : '▶ ') : (minimal ? '· ' : '• ');
        return `${curMark}**#${p.id}** ${minimal ? '·' : '⋮'} <@${p.user_id}> — **${fmt(p.amount)}** ${cw}`;
      }).join('\n') + (stats.pending.length > 6 ? `\n*+${stats.pending.length - 6} more pending*` : '')
    : (minimal ? '*no pending payouts*' : '*No pending payouts right now.*');

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`pc_pay:start:${session.id}`)
      .setLabel(minimal ? (session.stopped && stats.pendingCount > 0 ? 'resume' : 'start') : (session.stopped && stats.pendingCount > 0 ? '▶ Resume' : '▶ Start'))
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled || session.active || stats.pendingCount === 0),
    new ButtonBuilder()
      .setCustomId(`pc_pay:stop:${session.id}`)
      .setLabel(minimal ? 'stop' : '⏹ Stop')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled || !session.active),
    new ButtonBuilder()
      .setCustomId(`pc_pay:skip:${session.id}`)
      .setLabel(minimal ? 'next' : '⏭ Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled || !session.active || stats.pendingCount <= 1),
    new ButtonBuilder()
      .setCustomId(`pc_pay:refresh:${session.id}`)
      .setLabel(minimal ? 'refresh' : '🔄 Refresh')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
  );

  if (minimal) {
    return v2Panel({
      title: `${getEmoji(cfg, 'pcevent')}   **pc payout menu**`,
      subtitle: 'host interactive queue control',
      sections: [
        `**host**  ·  <@${session.hostId}>   |   **status**  ·  ${statusText}\n` +
        `**event**  ·  ${eventSummary}\n` +
        `**channel**  ·  ${cfg?.pc_payout_channel_id ? `<#${cfg.pc_payout_channel_id}>` : `<#${session.channelId}>`}`,
        `**pending**  ·  **${fmt(stats.pendingCount)}** (**${fmt(stats.pendingAmount)}** ${cw})\n` +
        `**session paid**  ·  **${fmt(session.paidInSession)}** (**${fmt(session.paidAmountInSession)}** ${cw})   |   **all-time**  ·  **${fmt(stats.paidCount)}** (**${fmt(stats.paidAmount)}** ${cw})`,
        `**pending queue**\n${previewLines}`,
      ],
      innerRows: [row],
      footer: `locked to ${session.hostName}`,
      accentColor: accent,
    });
  }

  return v2Panel({
    title: spacedTitle(cfg, 'Pray/Curse Payout Menu', 'pcevent'),
    subtitle: spacedSubtitle(cfg, 'Host Interactive Queue Control'),
    sections: [
      `${sp}   **Host** ⋮ <@${session.hostId}>\n` +
      `${sp}   **Status** ⋮ ${statusText}\n` +
      `${sp}   **Event Info** ⋮ ${eventSummary}\n` +
      `${sp}   **Payout Channel** ⋮ ${cfg?.pc_payout_channel_id ? `<#${cfg.pc_payout_channel_id}>` : `<#${session.channelId}>`}`,
      `${st}   **Pending Payouts** ⋮ **${fmt(stats.pendingCount)}**\n` +
      `${st}   **Total Pending Amount** ⋮ **${fmt(stats.pendingAmount)}** ${cw}\n` +
      `${st}   **Paid This Session** ⋮ **${fmt(session.paidInSession)}** (**${fmt(session.paidAmountInSession)}** ${cw})\n` +
      `${st}   **All-Time Paid** ⋮ **${fmt(stats.paidCount)}** (**${fmt(stats.paidAmount)}** ${cw})`,
      `### ${getEmoji(cfg, 'pcevent')}   ·   ***Pending Queue***\n${previewLines}\n\n${loopDivider(cfg)}`,
    ],
    innerRows: [row],
    footer: `Locked to host (${session.hostName}) · Press Start to send payable prompts`,
    accentColor: accent,
  });
}

async function deleteMessageSafe(guild, channelId, messageId) {
  if (!guild || !channelId || !messageId) return;
  const ch = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
  if (!ch?.messages) return;
  const msg = ch.messages.cache.get(messageId) || await ch.messages.fetch(messageId).catch(() => null);
  if (msg?.deletable) await msg.delete().catch(() => {});
}

async function updateSessionMenuMessage(guild, session) {
  if (!guild || !session?.channelId || !session?.menuMessageId) return;
  const ch = guild.channels.cache.get(session.channelId) || await guild.channels.fetch(session.channelId).catch(() => null);
  if (!ch?.messages) return;
  const msg = ch.messages.cache.get(session.menuMessageId) || await ch.messages.fetch(session.menuMessageId).catch(() => null);
  if (!msg) return;
  await msg.edit(v2Payload(buildPcPayoutMenuPanel(guild, session), {
    allowedMentions: { parse: [] },
    guildId: guild.id,
  })).catch(() => {});
}

async function refreshOpenPcPayoutMenusForGuild(guild) {
  if (!guild) return;
  for (const s of activePcPayoutSessions.values()) {
    if (s.guildId === guild.id && s.menuMessageId) {
      await updateSessionMenuMessage(guild, s).catch(() => {});
    }
  }
}

async function openPcPayoutMenu(target, hostUser) {
  cleanupExpiredPcPayoutSessions();
  const guild = target.guild;
  const channelId = target.channel?.id || target.channelId;
  if (!guild || !channelId) return null;

  // Pause any older active session by the same host in this guild so prompts don't collide
  for (const old of activePcPayoutSessions.values()) {
    if (old.guildId === guild.id && old.hostId === hostUser.id && old.active) {
      old.active = false;
      old.stopped = true;
      await deleteMessageSafe(guild, old.channelId, old.currentPromptMessageId);
      old.currentPromptMessageId = null;
      old.currentItemId = null;
      await updateSessionMenuMessage(guild, old);
    }
  }

  const session = {
    id: crypto.randomBytes(4).toString('hex'),
    guildId: guild.id,
    channelId,
    hostId: hostUser.id,
    hostName: hostUser.username || hostUser.tag || hostUser.id,
    menuMessageId: null,
    active: false,
    stopped: false,
    currentItemId: null,
    currentPromptMessageId: null,
    paidInSession: 0,
    paidAmountInSession: 0,
    updatedAt: Date.now(),
  };

  activePcPayoutSessions.set(session.id, session);
  const sent = await replyV2(target, buildPcPayoutMenuPanel(guild, session), {
    allowedMentions: { parse: [] },
    guildId: guild.id,
    fetchReply: true,
  });
  if (sent) {
    session.menuMessageId = sent.id;
  } else {
    activePcPayoutSessions.delete(session.id);
  }
  return sent;
}

async function handlePcPayoutInteraction(interaction) {
  if (!interaction.isButton() || !interaction.customId?.startsWith('pc_pay:')) return false;
  cleanupExpiredPcPayoutSessions();
  const [, action, sessionId] = interaction.customId.split(':');
  const session = activePcPayoutSessions.get(sessionId);

  if (!session || session.guildId !== interaction.guild?.id) {
    await replyV2(interaction, v2Notice('⌛ This PC Event Payout menu has expired. Run `/pc-payout` or `-pcpayout` again.', COLOR_WARNING), {
      ephemeral: true,
    });
    return true;
  }

  if (interaction.user.id !== session.hostId) {
    await replyV2(interaction, v2Notice(`❌ Only <@${session.hostId}> can interact with this PC Event Payout menu.`, COLOR_DANGER), {
      ephemeral: true,
      allowedMentions: { parse: [] },
      guildId: interaction.guild.id,
    });
    return true;
  }

  session.updatedAt = Date.now();
  const guild = interaction.guild;
  const cfg = DB.getConfig(guild.id);
  const stats = DB.getPcPayoutStats(guild.id);

  if (action === 'refresh') {
    await interaction.update(v2Payload(buildPcPayoutMenuPanel(guild, session), {
      allowedMentions: { parse: [] },
      guildId: guild.id,
    })).catch(() => {});
    return true;
  }

  if (action === 'stop') {
    session.active = false;
    session.stopped = true;
    await deleteMessageSafe(guild, session.channelId, session.currentPromptMessageId);
    session.currentPromptMessageId = null;
    session.currentItemId = null;
    await interaction.update(v2Payload(buildPcPayoutMenuPanel(guild, session), {
      allowedMentions: { parse: [] },
      guildId: guild.id,
    })).catch(() => {});
    return true;
  }

  if (action === 'start') {
    if (stats.pendingCount === 0) {
      session.active = false;
      session.stopped = false;
      session.currentItemId = null;
      await interaction.update(v2Payload(buildPcPayoutMenuPanel(guild, session), {
        allowedMentions: { parse: [] },
        guildId: guild.id,
      })).catch(() => {});
      await sendV2(interaction.channel, buildPcPayoutDoneCard(guild, cfg, session, stats), {
        allowedMentions: { parse: [] },
        guildId: guild.id,
      });
      return true;
    }

    const nextItem = stats.pending[0];
    await deleteMessageSafe(guild, session.channelId, session.currentPromptMessageId);
    session.active = true;
    session.stopped = false;
    session.currentItemId = nextItem.id;

    const promptMsg = await sendV2(
      interaction.channel,
      buildPcPayoutPromptCard(guild, cfg, nextItem, {
        remainingCount: stats.pendingCount,
        totalPendingAmount: stats.pendingAmount,
        hostId: session.hostId,
      }),
      { allowedMentions: { parse: [] }, guildId: guild.id }
    );
    session.currentPromptMessageId = promptMsg?.id || null;

    await interaction.update(v2Payload(buildPcPayoutMenuPanel(guild, session), {
      allowedMentions: { parse: [] },
      guildId: guild.id,
    })).catch(() => {});
    return true;
  }

  if (action === 'skip') {
    if (!session.active || stats.pendingCount <= 1) {
      await interaction.update(v2Payload(buildPcPayoutMenuPanel(guild, session), {
        allowedMentions: { parse: [] },
        guildId: guild.id,
      })).catch(() => {});
      return true;
    }

    const curIdx = stats.pending.findIndex(p => p.id === session.currentItemId);
    const nextIdx = curIdx >= 0 ? (curIdx + 1) % stats.pending.length : 0;
    const nextItem = stats.pending[nextIdx];

    await deleteMessageSafe(guild, session.channelId, session.currentPromptMessageId);
    session.currentItemId = nextItem.id;
    const promptMsg = await sendV2(
      interaction.channel,
      buildPcPayoutPromptCard(guild, cfg, nextItem, {
        remainingCount: stats.pendingCount,
        totalPendingAmount: stats.pendingAmount,
        hostId: session.hostId,
      }),
      { allowedMentions: { parse: [] }, guildId: guild.id }
    );
    session.currentPromptMessageId = promptMsg?.id || null;

    await interaction.update(v2Payload(buildPcPayoutMenuPanel(guild, session), {
      allowedMentions: { parse: [] },
      guildId: guild.id,
    })).catch(() => {});
    return true;
  }

  return false;
}

async function handlePcPayoutOwOConfirmation(client, message, guild) {
  if (!message || !guild || processedPcPayoutMessages.has(message.id)) return false;
  const owo = parseOwOConfirmation(message);
  if (!owo) return false;

  processedPcPayoutMessages.add(message.id);
  if (processedPcPayoutMessages.size > 2000) {
    const first = processedPcPayoutMessages.values().next().value;
    processedPcPayoutMessages.delete(first);
  }

  cleanupExpiredPcPayoutSessions();
  const cfg = DB.getConfig(guild.id);

  // Check if an active interactive session for this host + channel is waiting for this payment
  const session = [...activePcPayoutSessions.values()].find(s =>
    s.guildId === guild.id
    && s.channelId === message.channel.id
    && s.active
    && s.hostId === owo.staffId
  );

  if (session) {
    session.updatedAt = Date.now();
    const currentItem = session.currentItemId ? DB.getPcPayoutById(session.currentItemId) : null;
    let matched = null;
    if (currentItem && !currentItem.paid_at && currentItem.user_id === owo.playerId && owo.amount >= currentItem.amount) {
      matched = currentItem;
    } else {
      matched = DB.findMatchingPcPendingPayout(guild.id, owo.playerId, owo.amount);
    }

    if (!matched) return false;

    DB.markPcPayoutPaid(matched.id, owo.staffId);
    session.paidInSession += 1;
    session.paidAmountInSession += matched.amount;

    await deleteMessageSafe(guild, session.channelId, session.currentPromptMessageId);
    session.currentPromptMessageId = null;

    const freshStats = DB.getPcPayoutStats(guild.id);
    if (freshStats.pendingCount === 0) {
      session.active = false;
      session.stopped = false;
      session.currentItemId = null;
      await sendV2(message.channel, buildPcPayoutDoneCard(guild, cfg, session, freshStats), {
        allowedMentions: { parse: [] },
        guildId: guild.id,
      });
      await updateSessionMenuMessage(guild, session);
      return true;
    }

    const nextItem = freshStats.pending.find(p => p.id === session.currentItemId) || freshStats.pending[0];
    session.currentItemId = nextItem.id;
    const promptMsg = await sendV2(
      message.channel,
      buildPcPayoutPromptCard(guild, cfg, nextItem, {
        remainingCount: freshStats.pendingCount,
        totalPendingAmount: freshStats.pendingAmount,
        hostId: session.hostId,
      }),
      { allowedMentions: { parse: [] }, guildId: guild.id }
    );
    session.currentPromptMessageId = promptMsg?.id || null;
    await updateSessionMenuMessage(guild, session);
    return true;
  }

  // Also clear matching pending P/C payout if a staff paid directly inside the PC payout channel
  if (cfg?.pc_payout_channel_id && message.channel.id === cfg.pc_payout_channel_id) {
    const matched = DB.findMatchingPcPendingPayout(guild.id, owo.playerId, owo.amount);
    if (matched) {
      DB.markPcPayoutPaid(matched.id, owo.staffId);
      await refreshOpenPcPayoutMenusForGuild(guild);
      return true;
    }
  }

  return false;
}

module.exports = {
  pcActionWord,
  claimPcReward,
  claimMailPcReward,
  getMailPcClaimRows,
  sendPcCongrats,
  handlePcBotConfirmation,
  finalizePcEvent,
  sendPcStatus,
  confirmPcEventInteraction,
  openPcPayoutMenu,
  handlePcPayoutInteraction,
  handlePcPayoutOwOConfirmation,
};
