'use strict';

const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_WEEKLY } = require('../constants');
const {
  getEmoji, getStyleEmoji, getEmbedColor, isMinimalStyle, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const {
  v2Container, v2Text, v2Separator, v2Panel, v2Payload, sendV2,
} = require('../v2');
const {
  MONTH, formatPrivateDuration, grantTwoBoostPerks, revokeBoostPerks,
} = require('./privateRewards');
const { getSelfRolesConfig, resolveSelfRolesChannelMention } = require('./selfRoles');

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

function buildBoosterPerksComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const ub = getEmoji(cfg, 'utilityBoosting');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const boosterRole = resolveBoosterRoleMention(guild, cfg);
  const sr = getSelfRolesConfig(guild.id);
  const selfRolesRef = resolveSelfRolesChannelMention(guild, sr);

  if (isMinimalStyle(cfg)) {
    const sectionOne =
      `**1 boost perks**\n` +
      `· exclusive ${boosterRole} role · hoisted member list\n` +
      `· change server nickname · access booster category\n` +
      `· send gifs & images in chat\n` +
      `· gradient color roles in ${selfRolesRef} or \`/profile\` (\`-p\`)\n` +
      `· booster-exclusive giveaways`;

    const sectionTwo =
      `**2 boost perks**\n` +
      `· all **1 boost** perks above\n` +
      `· custom channel *(private or public)* via \`-mail\`\n` +
      `· custom role via \`-mail\`\n\n` +
      `-# active while boosting · 2-boost perks include a **1-week grace period**`;

    return v2Panel({
      title: `${ub}   **boost benefits**`,
      subtitle: `${guild.name.toLowerCase()}  ·  server booster perks`,
      sections: [sectionOne, sectionTwo],
      footer: `thank you for supporting ${guild.name.toLowerCase()}`,
      accentColor: getEmbedColor(cfg),
    });
  }

  const sectionOne =
    `### ${ub}   ·   ***1 Boost Perks***\n\n` +
    `• Exclusive ${boosterRole} role\n` +
    `• Appear at the top of the member list\n` +
    `• Change your server nickname\n` +
    `• Access to the Booster Category\n` +
    `• Send GIFs and images in chat\n` +
    `• Choose gradient color roles in ${selfRolesRef} or **\`/profile\`** (**\`-p\`**)\n` +
    `• Entry in booster-exclusive giveaways *(fewer entries, higher win odds)*`;

  const sectionTwo =
    `### ${ub} ${ub}   ·   ***2 Boost Perks***\n\n` +
    `• All **1 Boost** perks above\n` +
    `• Claim a **Private or Public Custom Channel** (**\`-mail\`**)\n` +
    `• Claim a **Custom Role** (**\`-mail\`**)\n\n` +
    `${sp}   **Note** ⋮ Perks stay active while your boost remains on the server *(2-boost custom channel & role include a **1-week grace period** if boosts end)*.\n\n` +
    `${loopDivider(cfg)}`;

  const accent = typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY;
  return v2Panel({
    title: spacedTitle(cfg, 'Boost Benefits', 'utilityBoosting'),
    subtitle: spacedSubtitle(cfg, `${guild.name} • Server Booster Perks`),
    sections: [sectionOne, sectionTwo],
    footer: `${ub} Server Boost Perks • Thank you for supporting ${guild.name}!`,
    accentColor: accent,
  });
}

async function postBoosterPerksMessage(guild, channel) {
  const cfg = DB.getConfig(guild.id);
  DB.setConfigField(guild.id, 'boost_perks_channel_id', channel.id);
  const payload = buildBoosterPerksComponents(guild, DB.getConfig(guild.id));
  const sent = await sendV2(channel, payload, { allowedMentions: { parse: [] }, guildId: guild.id });
  if (!sent) throw new Error('Could not send the Boost Benefits message in that channel (check bot permissions).');
  DB.setConfigField(guild.id, 'boost_perks_message_id', sent.id);
  return sent;
}

async function refreshBoosterPerksMessage(guild) {
  const cfg = DB.getConfig(guild.id);
  if (!cfg?.boost_perks_channel_id || !cfg?.boost_perks_message_id) return false;
  const ch = guild.channels.cache.get(cfg.boost_perks_channel_id)
    || await guild.channels.fetch(cfg.boost_perks_channel_id).catch(() => null);
  if (!ch?.isTextBased?.()) return false;
  const msg = await ch.messages.fetch(cfg.boost_perks_message_id).catch(() => null);
  if (!msg) return false;
  const payload = buildBoosterPerksComponents(guild, cfg);
  await msg.edit(v2Payload(payload, { allowedMentions: { parse: [] }, guildId: guild.id })).catch(() => null);
  return true;
}

function buildBoosterCongratsComponents(guild, userId, {
  boostCount = 1,
  results = [],
  cfg = null,
  isTest = false,
  dmSent = false,
  dmFailed = false,
} = {}) {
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
  if (isMinimalStyle(cfg)) {
    const lines = [
      `<@${userId}> received ${boosterRole}`,
      '',
    ];
    if (isDoublePlus) {
      lines.push(`· **2 boost perks**  —  custom channel & role *(while boosting)*`);
      if (unlockedKinds.length) {
        const labels = unlockedKinds.map(k => (k === 'channel' ? '**custom channel**' : '**custom role**')).join(' & ');
        if (dmFailed) lines.push(`· unlocked ${labels} — dms closed, run \`-mail\` to claim`);
        else if (dmSent) lines.push(`· unlocked ${labels} — check dms or run \`-mail\` to claim`);
        else lines.push(`· unlocked ${labels} — run \`-mail\` to claim`);
      }
      if (extendedItems.length) {
        const labels = extendedItems.map(r => (r.kind === 'channel' ? 'private channel' : 'custom role')).join(' & ');
        lines.push(`· **donor time extended**  —  +${durText} on ${labels}`);
      }
    } else {
      lines.push(`· **2 boost** unlocks a custom role & channel`);
    }
    lines.push(`· see ${perksRef} for booster perks & gradient roles`);

    return v2Panel({
      title: `${wb}   **${isDoublePlus ? `thank you for ${boostCount}x boosting` : `thank you for boosting`}**`,
      subtitle: `${tierText.toLowerCase()}${isTest ? ' · preview' : ''}`,
      body: lines.join('\n'),
      footer: `thank you for supporting ${guild.name.toLowerCase()}`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  const titleText = isDoublePlus
    ? spacedTitle(cfg, `Thank You for ${boostCount}x Boosting!`, 'whiteBoost')
    : spacedTitle(cfg, `Thank You for Boosting ${guild.name}!`, 'utilityBoosting');

  // Always ping the booster directly in both 1-boost and 2-boost congrats cards.
  // Never attach buttons here because the announcement/congrats channel is read-only.
  const lines = [
    `${wb}   <@${userId}>`,
    '',
    `${sp}   You've received the ${boosterRole} role!`,
  ];

  if (isDoublePlus) {
    lines.push(`${sp}   **2 boost** = Private/Public Custom Channel & Custom Role *(while boosting)*`);
    if (unlockedKinds.length) {
      const labels = unlockedKinds
        .map(k => (k === 'channel' ? '**Private/Public Custom Channel**' : '**Custom Role**'))
        .join(' & ');
      if (dmFailed) {
        lines.push(`${ub}   Unlocked ${labels} — your DMs are closed, so run \`-mail\` in the server to claim & customize!`);
      } else if (dmSent) {
        lines.push(`${ub}   Unlocked ${labels} — check your DMs or run \`-mail\` to claim & customize!`);
      } else {
        lines.push(`${ub}   Unlocked ${labels} — run \`-mail\` in the server to claim & customize!`);
      }
    }
    if (extendedItems.length) {
      const labels = extendedItems.map(r => (r.kind === 'channel' ? 'Private Channel' : 'Custom Role')).join(' & ');
      lines.push(`${ub}   **Donor Time Increased:** Your existing ${labels} got **+${durText}**!`);
    }
  } else {
    lines.push(`${sp}   **2 boost** = Custom role / channel *(while boosting)*`);
  }

  lines.push(`${sp}   Check ${perksRef} for all booster perks & gradient color roles.`);

  const accent = typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY;
  return [
    v2Container([
      v2Text(`## ${titleText}\n> ${spacedSubtitle(cfg, `${tierText}${isTest ? ' · Preview' : ''}`)}`),
      v2Separator(true, 1),
      v2Text(lines.join('\n')),
      v2Separator(true, 1),
      v2Text(`${loopDivider(cfg)}\n-# ${ub} Thank you for supporting ${guild.name}!`),
    ], accent),
  ];
}

async function sendTwoBoostDirectDM(guild, userId, results, cfg) {
  const extendMs = getBoostExtendMs(cfg);
  const { unlockedKinds, extendedItems, durText } = summarizeBoostGrantResults(results, extendMs);
  if (!unlockedKinds.length && !extendedItems.length) {
    return { dmSent: false, dmFailed: false };
  }

  const ub = getEmoji(cfg, 'utilityBoosting');
  const wb = getEmoji(cfg, 'whiteBoost');
  const sp = getEmoji(cfg, 'sparkle');
  const parts = [];

  if (unlockedKinds.length) {
    const labels = unlockedKinds
      .map(k => (k === 'channel' ? '**Private/Public Custom Channel**' : '**Custom Role**'))
      .join(' & ');
    parts.push(
      `${ub}   Your ${labels} ${unlockedKinds.length > 1 ? 'are' : 'is'} unlocked for as long as you keep **2 boosts** on **${guild.name}**!\n` +
      `› Run \`-mail\` inside the server to set your channel name, visibility, friends, reactions & role color.`
    );
  }
  if (extendedItems.length) {
    const lines = extendedItems.map(r => {
      const label = r.kind === 'channel' ? 'Private Channel' : 'Custom Role';
      return r.mode === 'extended_donation'
        ? `• **${label}** extended by **+${durText}** (New expiry <t:${Math.ceil(r.expiresAt / 1000)}:F>)`
        : `• **${label}** Mail balance increased by **+${durText}**`;
    });
    parts.push(`${wb}   Because you already hold a donation item, your duration increased:\n${lines.join('\n')}`);
  }

  const user = await guild.client.users.fetch(userId).catch(() => null);
  if (!user) return { dmSent: false, dmFailed: true };

  const dmSentMsg = await sendV2(user, v2Panel({
    title: spacedTitle(cfg, '2-Boost Perks Unlocked!', 'whiteBoost'),
    subtitle: spacedSubtitle(cfg, guild.name),
    body: `${sp}   Thank you for **2+ Server Boosts** in **${guild.name}**!\n\n${parts.join('\n\n')}`,
    footer: 'Keep 2 boosts active (7-day grace period applies if ended)',
    accentColor: COLOR_SUCCESS,
  })).catch(() => null);

  return { dmSent: Boolean(dmSentMsg), dmFailed: !dmSentMsg };
}

async function applyTwoBoostGrantIfEligible(guild, userId, boostCount, cfg) {
  if (boostCount < 2) return { results: [], dmSent: false, dmFailed: false };
  const prev = DB.getBoostMemberState(guild.id, userId);
  if (prev?.two_boost_credited) {
    return { results: [], dmSent: false, dmFailed: false };
  }

  const extendMs = getBoostExtendMs(cfg);
  const results = await grantTwoBoostPerks(guild, userId, extendMs);

  const cur = DB.getBoostMemberState(guild.id, userId) || {};
  DB.saveBoostMemberState(guild.id, userId, {
    ...cur,
    count: Math.max(cur.count || 0, boostCount),
    two_boost_credited: true,
    credited_at: Date.now(),
  });

  const dmStatus = await sendTwoBoostDirectDM(guild, userId, results, cfg);
  return { results, ...dmStatus };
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

  let grantOutcome = { results: [], dmSent: false, dmFailed: false };
  if (newCount >= 2) {
    grantOutcome = await applyTwoBoostGrantIfEligible(guild, userId, newCount, cfg);
  }

  if (cfg?.boost_channel_id) {
    const ch = guild.channels.cache.get(cfg.boost_channel_id)
      || await guild.channels.fetch(cfg.boost_channel_id).catch(() => null);
    if (ch?.isTextBased?.()) {
      await sendV2(
        ch,
        buildBoosterCongratsComponents(guild, userId, {
          boostCount: newCount,
          results: grantOutcome.results,
          cfg,
          dmSent: grantOutcome.dmSent,
          dmFailed: grantOutcome.dmFailed,
        }),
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
    // Clear any active 7-day grace period if they returned with >= 2 tracked boosts
    const prv = DB.getPrivateMember(guild.id, userId);
    if (prv?.boostGraceUntil) {
      const updatedBoost = DB.getBoostMemberState(guild.id, userId);
      if ((updatedBoost?.count || 0) >= 2) {
        prv.boostGraceUntil = null;
        prv.revision++;
        DB.savePrivateMember(guild.id, userId, prv);
      }
    }
    return;
  }

  if (wasBoosting && !isBoosting) {
    // Boost withdrawn: start 7-day grace period (channel & role removed if not re-boosted within 1 week)
    const existing = DB.getBoostMemberState(guild.id, userId);
    if (existing) {
      DB.saveBoostMemberState(guild.id, userId, {
        ...existing,
        count: 0,
        two_boost_credited: false,
        ended_at: Date.now(),
      });
    }
    await revokeBoostPerks(guild, userId, { immediate: false }).catch(err =>
      console.error(`[Boost] Failed starting boost grace for ${userId}:`, err.message)
    );
  }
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
    manual_grant: safeCount >= 2,
    started_at: member.premiumSinceTimestamp || existing.started_at || Date.now(),
    last_boost_at: Date.now(),
    two_boost_credited: false,
  });

  if (safeCount >= 2) {
    return applyTwoBoostGrantIfEligible(guild, userId, safeCount, cfg);
  }
  return { results: [], dmSent: false, dmFailed: false };
}

async function revokeManualBoost(guild, userId) {
  const res = await revokeBoostPerks(guild, userId, {
    immediate: true,
    reason: 'Manually revoked via /boost revoke',
  });
  DB.saveBoostMemberState(guild.id, userId, null);
  return res;
}

module.exports = {
  BOOST_MESSAGE_TYPES,
  buildBoosterPerksComponents,
  postBoosterPerksMessage,
  refreshBoosterPerksMessage,
  buildBoosterCongratsComponents,
  handleBoostSystemMessage,
  handleMemberBoostUpdate,
  grantManualTwoBoost,
  revokeManualBoost,
};
