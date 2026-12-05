'use strict';

const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_WEEKLY } = require('../constants');
const {
  getEmoji, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Panel, v2Notice, v2Payload, sendV2,
} = require('../v2');
const {
  MONTH, formatPrivateDuration, grantTwoBoostPerks, revokeBoostPerks,
} = require('./privateRewards');
const { sendMailBox } = require('./mail');

// Discord Gateway MessageType values for Server Boost system messages:
// 8 = USER_PREMIUM_GUILD_SUBSCRIPTION, 9/10/11 = Tier 1/2/3 achievements.
const BOOST_MESSAGE_TYPES = new Set([8, 9, 10, 11]);
const processedBoostMessages = new Set();

function resolveBoosterRoleMention(guild, cfg) {
  const roleId = cfg?.boost_role_id || guild.roles.premiumSubscriberRole?.id;
  return roleId ? `<@&${roleId}>` : '**@Server Booster**';
}

function getBoostExtendMs(cfg) {
  return cfg?.boost_extend_ms || MONTH;
}

function summarizeBoostGrantResults(results = [], extendMs = MONTH) {
  const unlockedKinds = results.filter(r => r.mode === 'boost_mailbox').map(r => r.kind);
  const extendedItems = results.filter(r => r.mode === 'extended_donation' || r.mode === 'extended_bank');
  const durText = formatPrivateDuration(extendMs, '30 days');
  return { unlockedKinds, extendedItems, durText };
}

function buildBoosterCongratsComponents(guild, userId, { boostCount = 1, results = [], cfg = null, isTest = false } = {}) {
  cfg = cfg || DB.getConfig(guild.id);
  const ub = getEmoji(cfg, 'utilityBoosting');
  const wb = getEmoji(cfg, 'whiteBoost');
  const sp = getEmoji(cfg, 'sparkle');
  const extendMs = getBoostExtendMs(cfg);
  const { unlockedKinds, extendedItems, durText } = summarizeBoostGrantResults(results, extendMs);

  const boosterRole = resolveBoosterRoleMention(guild, cfg);
  const perksRef = cfg?.boost_perks_channel_id ? `<#${cfg.boost_perks_channel_id}>` : '#booster-perks';
  const tierText = `Tier ${guild.premiumTier || 0} (${guild.premiumSubscriptionCount || 0} boosts)`;

  const isDoublePlus = boostCount >= 2;
  const titleText = isDoublePlus
    ? spacedTitle(cfg, `Thank You for ${boostCount}x Boosting!`, 'whiteBoost')
    : spacedTitle(cfg, `Thank You for Boosting ${guild.name}!`, 'utilityBoosting');

  const lines = [
    `${wb}   <@${userId}>`,
    '',
    `${sp}   You've received the ${boosterRole} role!`,
  ];

  if (isDoublePlus) {
    lines.push(`${sp}   **2+ Boost Perks** ⋮ Active as long as your boost stays on the server!`);
    if (unlockedKinds.length) {
      const labels = unlockedKinds.map(k => (k === 'channel' ? '**Private/Public Custom Channel**' : '**Custom Role**')).join(' & ');
      lines.push(`${ub}   **Unlocked:** ${labels} — claim & customize via \`-mail\` (or the button below)!`);
    }
    if (extendedItems.length) {
      const labels = extendedItems.map(r => (r.kind === 'channel' ? 'Private Channel' : 'Custom Role')).join(' & ');
      lines.push(`${ub}   **Donor Time Increased:** Your existing ${labels} got **+${durText}**!`);
    }
  } else {
    lines.push(`${sp}   **2 Boosts** = Private/Public Custom Channel & Custom Role *(while boosting)*`);
  }

  lines.push(`${sp}   Check ${perksRef} for all booster perks & gradient color roles.`);

  const accent = typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY;
  const inner = [
    v2Text(`## ${titleText}\n> ${spacedSubtitle(cfg, `${tierText}${isTest ? ' · Preview' : ''}`)}`),
    v2Separator(true, 1),
    v2Text(lines.join('\n')),
    v2Separator(true, 1),
    v2Text(`${loopDivider(cfg)}\n-# ${ub} Thank you for supporting ${guild.name}!`),
  ];

  if (unlockedKinds.length) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`boost_mail:${guild.id}:${userId}`)
        .setLabel('Claim Channel & Role (-mail)')
        .setStyle(ButtonStyle.Primary)
    );
    inner.push(v2Separator(true, 1), row.toJSON());
  }

  return [v2Container(inner, accent)];
}

async function sendAutomatedBoostChannelAndRoleNotices(guild, userId, results, cfg) {
  const extendMs = getBoostExtendMs(cfg);
  const { unlockedKinds, extendedItems, durText } = summarizeBoostGrantResults(results, extendMs);
  if (!unlockedKinds.length && !extendedItems.length) return;

  const ub = getEmoji(cfg, 'utilityBoosting');
  const wb = getEmoji(cfg, 'whiteBoost');
  const sp = getEmoji(cfg, 'sparkle');
  const settings = DB.getPrivateSettings(guild.id);
  const noticeChannelId = cfg?.boost_notice_channel_id || settings.noticeChannelId || null;

  const parts = [];
  if (unlockedKinds.length) {
    const labels = unlockedKinds.map(k => (k === 'channel' ? '**Private/Public Custom Channel**' : '**Custom Role**')).join(' & ');
    parts.push(
      `${ub}   ${labels} unlocked for as long as you keep your boost on **${guild.name}**!\n` +
      `› Click **Claim Channel & Role** below or type \`-mail\` to set your channel name, visibility, friends, reactions & role color.`
    );
  }
  if (extendedItems.length) {
    const lines = extendedItems.map(r => {
      const label = r.kind === 'channel' ? 'Private Channel' : 'Custom Role';
      return r.mode === 'extended_donation'
        ? `• **${label}** extended by **+${durText}** (New expiry <t:${Math.ceil(r.expiresAt / 1000)}:F>)`
        : `• **${label}** Mail balance increased by **+${durText}**`;
    });
    parts.push(`${wb}   Because you already have a donation item, your duration increased:\n${lines.join('\n')}`);
  }

  // Post automated Channel & Role notice in configured notice channel (if distinct from boost congrats channel)
  if (noticeChannelId && noticeChannelId !== cfg?.boost_channel_id) {
    const ch = guild.channels.cache.get(noticeChannelId)
      || await guild.channels.fetch(noticeChannelId).catch(() => null);
    if (ch?.isTextBased?.()) {
      const rows = unlockedKinds.length
        ? [new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`boost_mail:${guild.id}:${userId}`)
              .setLabel('Open Mailbox (-mail)')
              .setStyle(ButtonStyle.Primary)
          )]
        : [];
      await sendV2(ch, v2Panel({
        title: spacedTitle(cfg, '2-Boost Custom Channel & Role Perks', 'utilityBoosting'),
        subtitle: spacedSubtitle(cfg, guild.name),
        body: `${wb}   <@${userId}>\n\n${parts.join('\n\n')}`,
        innerRows: rows,
        footer: 'Perks stay active while your boost remains on the server',
        accentColor: COLOR_SUCCESS,
      }), { allowedMentions: { users: [userId] }, guildId: guild.id });
    }
  }

  // Send Booster DM notice cleanly
  const user = await guild.client.users.fetch(userId).catch(() => null);
  if (user) {
    await sendV2(user, v2Panel({
      title: spacedTitle(cfg, '2-Boost Perks Unlocked!', 'whiteBoost'),
      subtitle: spacedSubtitle(cfg, guild.name),
      body: `${sp}   Thank you for **2+ Server Boosts** in **${guild.name}**!\n\n${parts.join('\n\n')}`,
      footer: 'Active while your boost stays on the server',
      accentColor: COLOR_SUCCESS,
    })).catch(() => {});
  }
}

async function applyTwoBoostGrantIfEligible(guild, userId, boostCount, cfg) {
  if (boostCount < 2) return [];
  const prev = DB.getBoostMemberState(guild.id, userId);
  if (prev?.two_boost_credited) return [];

  const extendMs = getBoostExtendMs(cfg);
  const results = await grantTwoBoostPerks(guild, userId, extendMs);

  const cur = DB.getBoostMemberState(guild.id, userId) || {};
  DB.saveBoostMemberState(guild.id, userId, {
    ...cur,
    count: Math.max(cur.count || 0, boostCount),
    two_boost_credited: true,
    credited_at: Date.now(),
  });

  await sendAutomatedBoostChannelAndRoleNotices(guild, userId, results, cfg);
  return results;
}

async function handleBoostSystemMessage(client, message) {
  if (!message?.guild || !message.system || !BOOST_MESSAGE_TYPES.has(message.type)) return false;
  if (processedBoostMessages.has(message.id)) return true;
  processedBoostMessages.add(message.id);
  if (processedBoostMessages.size > 500) {
    const oldest = processedBoostMessages.values().next().value;
    processedBoostMessages.delete(oldest);
  }

  const guild = message.guild;
  const userId = message.author?.id;
  if (!userId || message.author?.bot) return true;

  const cfg = DB.getConfig(guild.id);
  const member = message.member || await guild.members.fetch(userId).catch(() => null);
  const added = Math.max(1, parseInt(String(message.content || '').trim(), 10) || 1);
  const existing = DB.getBoostMemberState(guild.id, userId);

  const premiumSince = member?.premiumSinceTimestamp || message.createdTimestamp || Date.now();
  const isInitialBurst = !existing?.initial_msg_id
    && Math.abs(message.createdTimestamp - premiumSince) < 20_000;

  const newCount = isInitialBurst
    ? added
    : Math.max(1, (existing?.count || 1) + added);

  DB.saveBoostMemberState(guild.id, userId, {
    ...(existing || {}),
    count: newCount,
    started_at: existing?.started_at || premiumSince,
    last_boost_at: message.createdTimestamp || Date.now(),
    initial_msg_id: existing?.initial_msg_id || message.id,
  });

  let grantResults = [];
  if (newCount >= 2) {
    grantResults = await applyTwoBoostGrantIfEligible(guild, userId, newCount, cfg);
  }

  if (cfg?.boost_channel_id) {
    const ch = guild.channels.cache.get(cfg.boost_channel_id)
      || await guild.channels.fetch(cfg.boost_channel_id).catch(() => null);
    if (ch?.isTextBased?.()) {
      await sendV2(
        ch,
        buildBoosterCongratsComponents(guild, userId, { boostCount: newCount, results: grantResults, cfg }),
        { allowedMentions: { users: [userId] }, guildId: guild.id }
      );
    }
  }

  return true;
}

async function handleMemberBoostUpdate(oldMember, newMember) {
  if (!newMember?.guild || newMember.user?.bot) return;
  const guild = newMember.guild;
  const userId = newMember.id;
  const wasBoosting = Boolean(oldMember?.premiumSinceTimestamp);
  const isBoosting = Boolean(newMember.premiumSinceTimestamp);

  if (!wasBoosting && isBoosting) {
    const existing = DB.getBoostMemberState(guild.id, userId);
    DB.saveBoostMemberState(guild.id, userId, {
      ...(existing || {}),
      count: Math.max(existing?.count || 0, 1),
      started_at: newMember.premiumSinceTimestamp,
      last_boost_at: existing?.last_boost_at || Date.now(),
    });
    return;
  }

  if (wasBoosting && !isBoosting) {
    // Boost withdrawn: clear boost count and remove pure boost-bound perks (keeping any remaining donor time)
    DB.saveBoostMemberState(guild.id, userId, null);
    await revokeBoostPerks(guild, userId).catch(err =>
      console.error(`[Boost] Failed revoking boost perks for ${userId}:`, err.message)
    );
  }
}

async function handleBoostButtonInteraction(interaction) {
  if (!interaction.isButton()) return false;
  if (!interaction.customId?.startsWith('boost_mail:')) return false;
  const [, guildId] = interaction.customId.split(':');
  if (!interaction.guild || interaction.guildId !== guildId) {
    await interaction.reply({ content: 'Run `-mail` inside the server to view your Mailbox.', ephemeral: true }).catch(() => {});
    return true;
  }
  await sendMailBox(interaction, interaction.user.id);
  return true;
}

async function grantManualTwoBoost(guild, userId, count = 2) {
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member || member.user?.bot) throw new Error('Select a valid non-bot server member.');
  const cfg = DB.getConfig(guild.id);
  const safeCount = Math.max(1, Number(count) || 2);
  const existing = DB.getBoostMemberState(guild.id, userId) || {};
  DB.saveBoostMemberState(guild.id, userId, {
    ...existing,
    count: safeCount,
    started_at: member.premiumSinceTimestamp || existing.started_at || Date.now(),
    last_boost_at: Date.now(),
    two_boost_credited: false,
  });

  if (safeCount >= 2) {
    return applyTwoBoostGrantIfEligible(guild, userId, safeCount, cfg);
  }
  return [];
}

module.exports = {
  BOOST_MESSAGE_TYPES,
  buildBoosterCongratsComponents,
  handleBoostSystemMessage,
  handleMemberBoostUpdate,
  handleBoostButtonInteraction,
  grantManualTwoBoost,
};
