'use strict';

const { ComponentType, PermissionFlagsBits: P } = require('discord.js');
const DB = require('../../db');
const { OWNER_ID } = require('../constants');
const { fmt, getEmoji, getEmbedColor, parseEmojiObject, todayKey, getStatRangeKeys, isOwner, isMinimalStyle } = require('../utils');
const { getDonationTiers } = require('./donations');
const { buildEarningsBody } = require('./earnings');
const { buildEconomySectionBody } = require('./economy');
const { getMemberLevelSnapshot } = require('./leveling');
const { hasServerTag } = require('./vanityTag');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2ModPanel, v2Payload, replyV2,
} = require('../v2');

function formatAgeDetailed(ms) {
  if (!ms || ms < 0) return 'Just now';
  let secs = Math.floor(ms / 1000);
  const years = Math.floor(secs / (365 * 86400)); secs %= 365 * 86400;
  const weeks = Math.floor(secs / (7 * 86400)); secs %= 7 * 86400;
  const days = Math.floor(secs / 86400); secs %= 86400;
  const hours = Math.floor(secs / 3600); secs %= 3600;
  const mins = Math.floor(secs / 60);

  const parts = [];
  if (years) parts.push(`${years}y`);
  if (weeks) parts.push(`${weeks}w`);
  if (days && parts.length < 3) parts.push(`${days}d`);
  if (hours && parts.length < 3) parts.push(`${hours}h`);
  if (!parts.length && mins) parts.push(`${mins}m`);
  return parts.join(' ') || '<1m';
}

function analyzeMemberRoles(guild, member, cfg) {
  const roles = member
    ? [...member.roles.cache.values()].filter(r => r.id !== guild.id).sort((a, b) => b.position - a.position)
    : [];

  // Only match actual configured donation tier roles (never match vanity/supporter names by regex)
  const tierIds = new Set(getDonationTiers(cfg).map(t => t.roleId));
  if (cfg?.vanity_role_id) tierIds.delete(cfg.vanity_role_id);
  const donorRoles = roles.filter(r => tierIds.has(r.id));

  const adminRoles = roles.filter(r =>
    r.id === cfg?.mod_admin_role_id
    || r.permissions?.has(P.Administrator)
  );
  const isGuildAdmin = Boolean(
    member && (member.id === guild.ownerId || member.permissions?.has(P.Administrator) || adminRoles.length)
  );

  const staffRoles = roles.filter(r =>
    r.id === cfg?.staff_role_id
    || r.id === cfg?.mod_role_id
    || /\b(?:staff|moderator|mod|event manager|trainee)\b/i.test(r.name)
  );
  const isStaff = Boolean(staffRoles.length || member?.permissions?.has(P.ModerateMembers));

  const helperRoles = roles.filter(r => /\bhelper\b/i.test(r.name));
  const isHelper = Boolean(helperRoles.length);

  return {
    allRoles: roles,
    donorRoles,
    isGuildAdmin,
    adminRoles,
    isStaff,
    staffRoles,
    isHelper,
    helperRoles,
  };
}

function buildWhoisComponents(guild, targetUser, member, tab = 'overview', disabled = false) {
  const cfg = DB.getConfig(guild.id);

  const minimal = isMinimalStyle(cfg);

  // Bot Owner privacy: completely blank card
  if (isOwner(targetUser.id)) {
    return [v2Container([v2Text('\u200b')], getEmbedColor(cfg))];
  }

  // Dike bot bio card
  if (guild.client?.user?.id && targetUser.id === guild.client.user.id) {
    const botAvatar = targetUser.displayAvatarURL({ extension: 'png', size: 256 });
    const ownerMention = OWNER_ID ? `<@${OWNER_ID}>` : '@Zekru.';
    if (minimal) {
      return v2ModPanel({
        title: `${getEmoji(cfg, 'sparkle')}   **Dike**`,
        subtitle: 'moderation  ·  logging  ·  owo tracking  ·  economy',
        body:
          `a minimal discord utility built for clean server management, moderation, logging, leveling, and owo grind tracking.\n\n` +
          `**developer**  ·  ${ownerMention}`,
        thumbnailUrl: botAvatar,
        dividers: false,
        accentColor: getEmbedColor(cfg),
      });
    }
    return v2ModPanel({
      title: 'Dike',
      subtitle: 'Server Management & OwO Companion Bot',
      body:
        `Dike is a powerful Discord bot built in new component v2 interface featuring advanced moderation, comprehensive server logging, server statistics, level progression, and extensive OwO tracking. Dike offers style presets seamlessly switchable at any time without requiring a restart.\n\n` +
        `**Bot owner & Developer : ${ownerMention}**`,
      thumbnailUrl: botAvatar,
      accentColor: getEmbedColor(cfg),
    });
  }

  const analysis = analyzeMemberRoles(guild, member, cfg);
  const avatarUrl = (member?.displayAvatarURL({ extension: 'png', size: 256 })
    || targetUser.displayAvatarURL({ extension: 'png', size: 256 }));
  const createdUnix = Math.floor(targetUser.createdTimestamp / 1000);
  const joinedUnix = member?.joinedTimestamp ? Math.floor(member.joinedTimestamp / 1000) : null;

  let body;
  let sections = null;
  let footer = minimal ? null : `Requested in ${guild.name}`;

  if (tab === 'earnings') {
    body = buildEarningsBody(guild.id, targetUser.id, cfg);
  } else if (tab === 'economy') {
    body = buildEconomySectionBody(guild.id, targetUser.id, cfg);
  } else if (tab === 'roles') {
    const totalDonated = DB.getDonorTotal(guild.id, targetUser.id);
    const checkYes = getEmoji(cfg, 'checkBlk');
    const checkNo  = getEmoji(cfg, 'cross');

    const donorLine = analysis.donorRoles.length
      ? analysis.donorRoles.map(r => `<@&${r.id}>`).join(' ')
      : (minimal ? '*none*' : '*None*');

    const adminVal = analysis.isGuildAdmin
      ? `${checkYes} ${minimal ? 'yes' : 'Yes'} — ${analysis.adminRoles.length ? analysis.adminRoles.map(r => `<@&${r.id}>`).join(' ') : (member?.id === guild.ownerId ? (minimal ? 'server owner' : 'Server Owner') : (minimal ? 'administrator' : 'Administrator'))}`
      : `${checkNo} ${minimal ? 'no' : 'No'}`;

    const staffVal = analysis.isStaff
      ? `${checkYes} ${minimal ? 'yes' : 'Yes'} — ${analysis.staffRoles.length ? analysis.staffRoles.map(r => `<@&${r.id}>`).join(' ') : (minimal ? 'moderation perm' : 'Moderation Perm')}`
      : `${checkNo} ${minimal ? 'no' : 'No'}`;

    const helperVal = analysis.isHelper
      ? `${checkYes} ${minimal ? 'yes' : 'Yes'} — ${analysis.helperRoles.map(r => `<@&${r.id}>`).join(' ')}`
      : `${checkNo} ${minimal ? 'no' : 'No'}`;

    const roleList = analysis.allRoles.length
      ? analysis.allRoles.slice(0, 35).map(r => `<@&${r.id}>`).join(' ') + (analysis.allRoles.length > 35 ? ` *+${analysis.allRoles.length - 35} more*` : '')
      : (minimal ? 'none' : 'None');

    if (minimal) {
      body =
        `**donations**\n` +
        `· **tracked**  —  **${fmt(totalDonated)}** cowoncy\n` +
        `· **roles (${analysis.donorRoles.length})**  —  ${donorLine}\n\n` +
        `**authority**\n` +
        `· **admin**  —  ${adminVal}\n` +
        `· **staff / mod**  —  ${staffVal}\n` +
        `· **helper**  —  ${helperVal}`;
      sections = [`**roles (${analysis.allRoles.length})**\n${roleList}`];
    } else {
      body =
        `**Tracked Donations** · **${fmt(totalDonated)}** cowoncy\n` +
        `**Donation Roles (${analysis.donorRoles.length})** · ${donorLine}\n\n` +
        `**Staff & Authority Check**\n` +
        `• Admin · ${adminVal}\n` +
        `• Staff / Mod · ${staffVal}\n` +
        `• Helper · ${helperVal}`;
      sections = [`**Roles (${analysis.allRoles.length})**\n${roleList}`];
    }
    footer = null;
  } else {
    const boostLine = member?.premiumSinceTimestamp
      ? `<t:${Math.floor(member.premiumSinceTimestamp / 1000)}:R>`
      : (minimal ? 'no' : 'No');
    const tagEquipped = hasServerTag(targetUser, guild.id)
      ? `\`${targetUser.primaryGuild?.tag || guild.name}\``
      : (minimal ? 'none' : 'None');
    const msgStats = DB.getUserMessageStats(
      guild.id,
      targetUser.id,
      todayKey(),
      getStatRangeKeys('week'),
      getStatRangeKeys('month')
    );
    const lvlSnap = getMemberLevelSnapshot(guild.id, targetUser.id);

    if (minimal) {
      body =
        `**id**  ·  \`${targetUser.id}\`   |   **avatar**  ·  [link](${avatarUrl})\n` +
        `**created**  ·  <t:${createdUnix}:d> *(${formatAgeDetailed(Date.now() - targetUser.createdTimestamp)} ago)*\n` +
        (joinedUnix
          ? `**joined**  ·  <t:${joinedUnix}:d> *(${formatAgeDetailed(Date.now() - member.joinedTimestamp)} ago)*\n`
          : '**joined**  ·  *not in server*\n') +
        `**booster**  ·  ${boostLine}   |   **server tag**  ·  ${tagEquipped}\n` +
        `**dike level**  ·  **lv.${lvlSnap.level}** *(${fmt(lvlSnap.count)} eligible msgs)*\n\n` +
        `**messages sent**\n` +
        `· **today**  —  \`${fmt(msgStats.today)}\`   |   **week**  —  \`${fmt(msgStats.week)}\`\n` +
        `· **month**  —  \`${fmt(msgStats.month)}\`   |   **total**  —  \`${fmt(msgStats.total)}\``;
    } else {
      body =
        `**ID** · \`${targetUser.id}\`   |   **Avatar** · [Link](${avatarUrl})\n` +
        `**Created** · <t:${createdUnix}:d> *(${formatAgeDetailed(Date.now() - targetUser.createdTimestamp)} ago)*\n` +
        (joinedUnix
          ? `**Joined** · <t:${joinedUnix}:d> *(${formatAgeDetailed(Date.now() - member.joinedTimestamp)} ago)*\n`
          : '**Joined** · *Not in server*\n') +
        `**Booster** · ${boostLine}   |   **Server Tag** · ${tagEquipped}\n` +
        `**Dike Level** · **Lv.${lvlSnap.level}** *(${fmt(lvlSnap.count)} eligible msgs)*\n\n` +
        `**Messages Sent**\n` +
        `**Today** · \`${fmt(msgStats.today)}\`   |   **This Week** · \`${fmt(msgStats.week)}\`\n` +
        `**This Month** · \`${fmt(msgStats.month)}\`   |   **Total** · \`${fmt(msgStats.total)}\``;
    }
  }

  const infoEmoji = parseEmojiObject(getEmoji(cfg, 'modInfo'));
  const roleEmoji = parseEmojiObject(getEmoji(cfg, 'roles'));
  const earnEmoji = parseEmojiObject(getEmoji(cfg, 'cowoncy'));
  const billEmoji = parseEmojiObject(getEmoji(cfg, 'dikebill'));

  const makeBtn = (id, label, active, emojiObj) => {
    const b = new ButtonBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(active ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled);
    if (emojiObj) b.setEmoji(emojiObj);
    return b;
  };

  const row = new ActionRowBuilder().addComponents(
    makeBtn('whois:overview', minimal ? 'info' : 'Info', tab === 'overview', infoEmoji),
    makeBtn('whois:roles', minimal ? 'roles' : 'Roles', tab === 'roles', roleEmoji),
    makeBtn('whois:earnings', minimal ? 'earnings' : 'Earnings', tab === 'earnings', earnEmoji),
    makeBtn('whois:economy', minimal ? 'economy' : 'Economy', tab === 'economy', billEmoji),
  );

  const subtitleMap = minimal
    ? {
        overview: 'member information',
        roles: 'donations & staff check',
        earnings: 'server payout earnings',
        economy: 'dike coin economy',
      }
    : {
        overview: 'Member Information',
        roles: 'Donations & Staff Check',
        earnings: 'Server Payout Earnings',
        economy: 'Dike Coin Economy',
      };

  return v2ModPanel({
    title: member ? `${member.displayName} (@${targetUser.username})` : `${targetUser.tag}`,
    subtitle: subtitleMap[tab] || (minimal ? 'member information' : 'Member Information'),
    body,
    sections,
    thumbnailUrl: avatarUrl,
    footer,
    innerRows: [row],
    dividers: !minimal,
    accentColor: getEmbedColor(cfg),
  });
}

async function sendWhoisCard(interaction, targetUser) {
  const guild = interaction.guild;
  const freshUser = await interaction.client.users.fetch(targetUser.id, { force: true }).catch(() => targetUser);
  const member = await guild.members.fetch(targetUser.id).catch(() => null);
  let tab = 'overview';

  const sent = await replyV2(
    interaction,
    buildWhoisComponents(guild, freshUser, member, tab, false),
    { allowedMentions: { parse: [] }, fetchReply: true }
  );
  if (!sent || isOwner(freshUser.id) || (guild.client?.user?.id && freshUser.id === guild.client.user.id)) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 180_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== interaction.user.id) {
      return i.reply({ content: 'Run `/whois` yourself to inspect sections.', ephemeral: true }).catch(() => {});
    }
    if (!i.customId.startsWith('whois:')) return;
    tab = i.customId.slice('whois:'.length) || 'overview';
    await i.update(v2Payload(buildWhoisComponents(guild, freshUser, member, tab, false), { allowedMentions: { parse: [] } })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(buildWhoisComponents(guild, freshUser, member, tab, true), { allowedMentions: { parse: [] } })).catch(() => {});
  });
}

module.exports = {
  analyzeMemberRoles,
  buildWhoisComponents,
  sendWhoisCard,
};
