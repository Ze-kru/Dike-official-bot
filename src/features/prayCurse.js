'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_WARNING } = require('../constants');
const { fmt, getEmoji, getStyleEmoji, getBanner, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider, reactWithCustomEmoji } = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, sendV2, replyV2,
} = require('../v2');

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

  const payoutCh = cfg.pc_payout_channel_id
    ? (guild.channels.cache.get(cfg.pc_payout_channel_id) || await guild.channels.fetch(cfg.pc_payout_channel_id).catch(() => null))
    : null;

  if (payoutCh) {
    const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
    await sendV2(payoutCh, v2Panel({
      title: spacedTitle(cfg, 'Pray/Curse Reward Claimed', 'pcevent'),
      body:
        `${sp}   **Player** ⋮ <@${userId}>\n` +
        `${sp}   **Completed** ⋮ **${cfg.pc_event_goal}** ${pcActionWord(cfg.pc_event_type)} on <@${cfg.pc_event_target_id}>\n\n` +
        `${loopDivider(cfg)}\n` +
        `**Pay command** ⋮ \`owo give <@${userId}> ${rate}\``,
      accentColor: COLOR_SUCCESS,
    }), { allowedMentions: { users: [cfg.pc_event_target_id] } });
  }

  return { rate, goal: cfg.pc_event_goal };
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

  const payoutCh = cfg?.pc_payout_channel_id
    ? (guild.channels.cache.get(cfg.pc_payout_channel_id) || await guild.channels.fetch(cfg.pc_payout_channel_id).catch(() => null))
    : null;

  if (payoutCh) {
    const sp = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
    await sendV2(payoutCh, v2Panel({
      title: spacedTitle(cfg, 'Pray/Curse Reward Claimed (Mail)', 'pcevent'),
      body:
        `${sp}   **Player** ⋮ <@${requestingUserId}>\n` +
        `${sp}   **Completed** ⋮ **${item.count || item.pc_goal}** ${pcActionWord(item.pc_type)} on <@${item.target_id}>\n\n` +
        `${loopDivider(cfg)}\n` +
        `**Pay command** ⋮ \`owo give <@${requestingUserId}> ${item.amount}\``,
      accentColor: COLOR_SUCCESS,
    }), { allowedMentions: { users: item.target_id ? [item.target_id] : [] } });
  }

  return { rate: item.amount || 0, goal: item.pc_goal || item.count };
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
        if (ch) {
          await sendV2(ch, v2Panel({
            title: '📦  Prorated Event Flush',
            body:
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
};
