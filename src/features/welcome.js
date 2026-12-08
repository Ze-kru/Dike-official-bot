'use strict';

const DB = require('../../db');
const { COMPONENTS_V2_FLAG } = require('../constants');
const { getBanner, getWelcomeColor } = require('../utils');

const COMPLETED_ONBOARDING_FLAG = 2; // GuildMemberFlags.CompletedOnboarding (1 << 1)
const ONBOARDING_DELAY_MS       = 2_000;
const FALLBACK_DELAY_MS         = 30_000;
const WELCOME_DELETE_WINDOW_MS  = 24 * 60 * 60 * 1000;

const pendingWelcomes = new Map(); // `${guildId}:${userId}` -> { joinedAt, fallbackTimer, sendTimer }

// Feature 10: Exact Components V2 JSON layout provided by the user.
function buildWelcomeComponents(guild, member) {
  const cfg = DB.getConfig(guild.id);
  const welcomeBanner = getBanner(cfg, 'welcome');
  return [
    {
      type: 17,
      accent_color: getWelcomeColor(cfg),
      components: [
        {
          type: 10,
          content: `**  𑣲. Welcome <@${member.id}> to ${guild.name} .ᐟ.ᐟ **`,
        },
        { type: 14 },
        {
          type: 12,
          items: [
            { media: { url: welcomeBanner } },
          ],
        },
        { type: 14 },
        {
          type: 10,
          content:
            '**ㅤㅤㅤㅤㅤ<a:arrow_inline:1557578240317722644>ㅤ[𝚂𝚎𝚛𝚟𝚎𝚛 𝙶𝚞𝚒𝚍𝚎𝚕𝚒𝚗𝚎𝚜](https://discord.com/channels/1517873528190402794/1518264063291817984)ㅤꫂ᭪݁ **\n' +
            '**ㅤㅤㅤㅤㅤ<a:arrow_inline:1557578240317722644>ㅤ[𝚂𝚎𝚕𝚏 𝚁𝚘𝚕𝚎𝚜](https://discord.com/channels/1517873528190402794/1518993593925107712)ㅤꫂ᭪݁ **\n' +
            '**ㅤㅤㅤㅤㅤ<a:arrow_inline:1557578240317722644>ㅤ[𝙿𝚎𝚛𝚔𝚜](https://discord.com/channels/1517873528190402794/1522489183246090271)ㅤꫂ᭪݁ **',
        },
        { type: 14 },
        {
          type: 10,
          content:
            '-# ✦ **For more customization *(roles, perks, wallet & stats)*, run `/profile` in spams!**\n' +
            '-# **Hope you vibe with us much as we vibe with you ٠࣪ㅤ<a:a_happy_hops:1553788417748242472>** ',
        },
        { type: 14 },
        {
          type: 1,
          components: [
            {
              style: 2,
              type: 2,
              label: 'ǫᴜɪᴄᴋ ᴘɪɴɢ ɢʀᴀʙ',
              emoji: {
                id: '1566866389250080888',
                name: 'zzz_chats',
                animated: true,
              },
              custom_id: 'p_364463715065532423',
            },
          ],
        },
      ],
    },
  ];
}

function clearPendingWelcome(key) {
  const entry = pendingWelcomes.get(key);
  if (!entry) return;
  if (entry.fallbackTimer) clearTimeout(entry.fallbackTimer);
  if (entry.sendTimer) clearTimeout(entry.sendTimer);
  pendingWelcomes.delete(key);
}

async function dispatchWelcome(guild, userId, joinedAt) {
  const key = `${guild.id}:${userId}`;
  clearPendingWelcome(key);

  const cfg = DB.getConfig(guild.id);
  if (!cfg?.welcome_channel_id) return;

  // Verify the member hasn't already left before the timer fired
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return;

  const ch = guild.channels.cache.get(cfg.welcome_channel_id)
    || await guild.channels.fetch(cfg.welcome_channel_id).catch(() => null);
  if (!ch) return;

  const sent = await ch.send({
    components: buildWelcomeComponents(guild, member),
    flags: COMPONENTS_V2_FLAG,
    allowedMentions: { users: [member.id] },
  }).catch(err => {
    console.error('[Welcome] Failed to send welcome message:', err.message);
    return null;
  });

  if (sent) {
    DB.addWelcomeSent({
      guildId: guild.id,
      userId: member.id,
      channelId: ch.id,
      messageId: sent.id,
      joinedAt,
    });
  }
}

function hasCompletedOnboarding(member) {
  return ((member?.flags?.bitfield ?? 0) & COMPLETED_ONBOARDING_FLAG) !== 0;
}

function handleGuildMemberAdd(member) {
  const cfg = DB.getConfig(member.guild.id);
  if (!cfg?.welcome_channel_id) return;

  const key      = `${member.guild.id}:${member.id}`;
  const joinedAt = member.joinedTimestamp || Date.now();
  clearPendingWelcome(key);

  if (hasCompletedOnboarding(member)) {
    const sendTimer = setTimeout(() => {
      dispatchWelcome(member.guild, member.id, joinedAt);
    }, ONBOARDING_DELAY_MS);
    pendingWelcomes.set(key, { joinedAt, fallbackTimer: null, sendTimer });
    return;
  }

  // Wait for onboarding completion; fall back to 30s if onboarding isn't trackable/enabled
  const fallbackTimer = setTimeout(() => {
    dispatchWelcome(member.guild, member.id, joinedAt);
  }, FALLBACK_DELAY_MS);
  pendingWelcomes.set(key, { joinedAt, fallbackTimer, sendTimer: null });
}

function handleGuildMemberUpdate(oldMember, newMember) {
  const key   = `${newMember.guild.id}:${newMember.id}`;
  const entry = pendingWelcomes.get(key);
  if (!entry || entry.sendTimer) return;

  if (!hasCompletedOnboarding(oldMember) && hasCompletedOnboarding(newMember)) {
    if (entry.fallbackTimer) {
      clearTimeout(entry.fallbackTimer);
      entry.fallbackTimer = null;
    }
    entry.sendTimer = setTimeout(() => {
      dispatchWelcome(newMember.guild, newMember.id, entry.joinedAt);
    }, ONBOARDING_DELAY_MS);
  }
}

async function handleGuildMemberRemove(member) {
  const key = `${member.guild.id}:${member.id}`;
  clearPendingWelcome(key);

  const record = DB.getWelcomeSent(member.guild.id, member.id);
  if (!record) return;

  DB.deleteWelcomeSent(member.guild.id, member.id);

  if (Date.now() - record.joined_at <= WELCOME_DELETE_WINDOW_MS) {
    const ch = member.guild.channels.cache.get(record.channel_id)
      || await member.guild.channels.fetch(record.channel_id).catch(() => null);
    if (ch) {
      const msg = await ch.messages.fetch(record.message_id).catch(() => null);
      if (msg) await msg.delete().catch(() => {});
    }
    console.log(`[Welcome] Deleted welcome message for ${member.user?.tag || member.id} (left within 24h)`);
  }
}

async function handleWelcomeQuickPingButton(interaction) {
  if (!interaction.guild || !interaction.member) return;
  const cfg    = DB.getConfig(interaction.guild.id);
  const roleId = cfg?.welcome_ping_role_id;

  if (!roleId) {
    return interaction.reply({
      content: 'Head over to <#1518993593925107712> to grab your ping and self roles!',
      ephemeral: true,
    }).catch(() => {});
  }

  const role = interaction.guild.roles.cache.get(roleId)
    || await interaction.guild.roles.fetch(roleId).catch(() => null);
  if (!role) {
    return interaction.reply({ content: '⚠️ That ping role is not configured properly yet.', ephemeral: true }).catch(() => {});
  }

  const hasRole = interaction.member.roles.cache.has(role.id);
  if (hasRole) {
    await interaction.member.roles.remove(role).catch(() => {});
    return interaction.reply({ content: `✅ Removed <@&${role.id}>.`, ephemeral: true }).catch(() => {});
  } else {
    await interaction.member.roles.add(role).catch(() => {});
    return interaction.reply({ content: `✅ Added <@&${role.id}>!`, ephemeral: true }).catch(() => {});
  }
}

module.exports = {
  buildWelcomeComponents,
  handleGuildMemberAdd,
  handleGuildMemberUpdate,
  handleGuildMemberRemove,
  handleWelcomeQuickPingButton,
};
