'use strict';

const DB = require('../../db');
const { COLOR_SUCCESS } = require('../constants');
const {
  fmt, getStyleEmoji, isSoftStyle, getBanner, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const {
  ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Media, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { getMailPcClaimRows, claimMailPcReward, pcActionWord } = require('./prayCurse');
const {
  KINDS, EDIT_COOLDOWN_MS, formatPrivateDuration, syncPrivateMember,
} = require('./privateRewards');

function buildMailComponents(guildId, userId, interactive = true) {
  const cfg = DB.getConfig(guildId);
  const state = DB.getPrivateMember(guildId, userId);
  const pcClaims = getMailPcClaimRows(guildId, userId);
  const now = Date.now();
  const soft = isSoftStyle(cfg);

  const mailIcon = getStyleEmoji(cfg, 'mail', 'mail');
  const bowIcon = getStyleEmoji(cfg, 'sparkle', 'softBowTwin');
  const pcIcon = getStyleEmoji(cfg, 'pcevent', 'softHeartLace');
  const chIcon = getStyleEmoji(cfg, 'globe', 'softBunnyPop');
  const roleIcon = getStyleEmoji(cfg, 'crown', 'softBowPearl');

  const inner = [];

  if (getBanner(cfg, 'praycurse') && soft === false) {
    // Keep Mail sleek & fast on mobile without heavy tall headers unless divider is set
  }

  inner.push(v2Text(
    `## ${spacedTitle(cfg, 'Mailbox', 'mail')}\n` +
    `> ${spacedSubtitle(cfg, `Inbox for <@${userId}>`)}`
  ));

  const itemKinds = [...new Set([...KINDS, ...Object.keys(state.bank || {}), ...Object.keys(state.boostBank || {}), ...Object.keys(state.resources || {})])]
    .filter(k => (state.bank?.[k] || 0) > 0 || state.boostBank?.[k] || state.resources?.[k]);

  if (!pcClaims.length && !itemKinds.length) {
    inner.push(
      v2Separator(true, 1),
      v2Text(`${bowIcon}   Your Mailbox is empty right now.\n-# Missed Pray/Curse claims and donor channel/role time appear here.`)
    );
  } else {
    // 1. Pray / Curse ready & missed claims (replaces -bank)
    for (const item of pcClaims) {
      inner.push(v2Separator(true, 1));
      const lines = [
        `${pcIcon}   **Pray/Curse Reward Ready**   ⋮   **${fmt(item.amount)}**`,
        `-# ${item.count || item.pc_goal} ${pcActionWord(item.pc_type)}${item.target_id ? ` on <@${item.target_id}>` : ''}`,
      ];
      if (interactive) {
        inner.push(v2Section(
          lines,
          new ButtonBuilder()
            .setCustomId(`mail_pc:${guildId}:${userId}:${item.id}`)
            .setLabel('Claim')
            .setStyle(ButtonStyle.Success)
        ));
      } else {
        inner.push(v2Text(lines.join('\n')));
      }
    }

    // 2. Private Timed Channel & Custom Role rewards
    for (const kind of itemKinds) {
      const label = kind === 'channel' ? 'Private Channel' : kind === 'role' ? 'Custom Role' : kind;
      const icon = kind === 'channel' ? chIcon : roleIcon;
      const active = state.resources?.[kind];
      const banked = state.bank?.[kind] || 0;
      const boostBanked = Boolean(state.boostBank?.[kind]);

      inner.push(v2Separator(true, 1));
      let statusLine;
      let headlineValue;
      if (active?.status === 'active') {
        const ref = kind === 'channel' ? `<#${active.id}>` : `<@&${active.id}>`;
        const expiryDesc = active.boostBound && (!active.expiresAt || active.expiresAt <= now)
          ? 'Active while boosting'
          : active.boostBound
            ? `Active while boosting · Donor ends <t:${Math.floor(active.expiresAt / 1000)}:R>`
            : `Expires <t:${Math.floor(active.expiresAt / 1000)}:R>`;
        statusLine = `${ref} · ${expiryDesc}`;
        headlineValue = 'Active';
      } else if (banked > 0 || boostBanked) {
        statusLine = 'Ready to claim · Click to customize';
        headlineValue = boostBanked && banked > 0
          ? `While Boosting + ${formatPrivateDuration(banked)}`
          : boostBanked
            ? 'While Boosting'
            : formatPrivateDuration(banked);
      } else {
        statusLine = 'No unclaimed time';
        headlineValue = 'None';
      }

      const textLines = [
        `${icon}   **${label}**   ⋮   **${headlineValue}**`,
        `-# ${statusLine}`,
      ];

      if (interactive && KINDS.includes(kind)) {
        inner.push(v2Section(
          textLines,
          new ButtonBuilder()
            .setCustomId(`prv:claim:${guildId}:${userId}:${state.revision}:${kind}`)
            .setLabel('Claim')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled((!banked && !boostBanked) || Boolean(active))
        ));
      } else {
        inner.push(v2Text(textLines.join('\n')));
      }
    }
  }

  const dividerUrl = getBanner(cfg, 'divider');
  if (dividerUrl) inner.push(v2Media(dividerUrl));
  else inner.push(v2Separator(true, 1));

  const footerParts = ['Unclaimed rewards stay saved here'];
  if (KINDS.some(k => state.resources?.[k]?.status === 'active')) {
    const nextEditAt = (state.editAt || 0) + EDIT_COOLDOWN_MS;
    footerParts.push(now < nextEditAt ? `Next edit <t:${Math.ceil(nextEditAt / 1000)}:R>` : 'Run -private edit anytime');
  }

  inner.push(v2Text(`${loopDivider(cfg)}\n-# ${mailIcon} ${footerParts.join(' · ')}`));

  return [v2Container(inner, getEmbedColor(cfg))];
}

async function sendMailBox(target, userId) {
  const guild = target.guild;
  if (!guild) return;
  const member = await guild.members.fetch(userId).catch(() => null);
  if (member) await syncPrivateMember(member).catch(() => {});

  return replyV2(target, buildMailComponents(guild.id, userId, true), {
    allowedMentions: { parse: [] },
    guildId: guild.id,
  });
}

async function handleMailInteraction(interaction) {
  if (!interaction.isButton()) return false;
  if (!interaction.customId?.startsWith('mail_pc:')) return false;

  const [, guildId, userId, claimIdStr] = interaction.customId.split(':');
  if (!interaction.guild || interaction.guildId !== guildId || interaction.user.id !== userId) {
    await interaction.reply({ content: "This isn't your Mailbox — run `-mail` yourself.", ephemeral: true }).catch(() => {});
    return true;
  }

  const claimId = parseInt(claimIdStr, 10);
  const res = await claimMailPcReward(interaction.guild, claimId, userId);

  await interaction.update(v2Payload(buildMailComponents(guildId, userId, true), {
    allowedMentions: { parse: [] },
    guildId,
  })).catch(() => {});

  const msg = res
    ? `✅ Claimed! **${fmt(res.rate)}** cowoncy sent to the payout channel.`
    : '⚠️ That reward was already claimed or is no longer available.';
  await interaction.followUp(v2Payload(v2Notice(msg, res ? COLOR_SUCCESS : undefined), { ephemeral: true, guildId })).catch(() => {});
  return true;
}

module.exports = {
  buildMailComponents,
  sendMailBox,
  handleMailInteraction,
};
