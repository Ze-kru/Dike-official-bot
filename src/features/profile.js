'use strict';

const DB = require('../../db');
const { COLOR_DANGER } = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, parseEmojiObject, spacedTitle, spacedSubtitle,
  loopDivider, getPTDateParts, listDayKeys, todayKey, isOwner,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Thumbnail, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { getDonationTiers } = require('./donations');
const { getMemberLevelSnapshot, formatLevelProgressBar, grantLevel5RoleIfEligible, MAX_LEVEL } = require('./leveling');
const { hasServerTag } = require('./vanityTag');
const { getSelfRolesConfig, resolveButtonEmoji, resolveRoleEmojiString } = require('./selfRoles');
const { getSyncedWallet, buildEconomySectionBody } = require('./economy');

function getLastNDaysKeys(days = 60, atMs = Date.now()) {
  const end = getPTDateParts(atMs);
  const startDate = new Date(Date.UTC(end.y, end.m - 1, end.d));
  startDate.setUTCDate(startDate.getUTCDate() - Math.max(0, days - 1));
  return listDayKeys(
    { y: startDate.getUTCFullYear(), m: startDate.getUTCMonth() + 1, d: startDate.getUTCDate() },
    end
  );
}

function hasProfilePerkAccess(guild, member, cfg, sr) {
  if (!member) return false;
  if (member.premiumSinceTimestamp) return true;
  if (cfg?.boost_role_id && member.roles?.cache?.has(cfg.boost_role_id)) return true;
  const reqs = sr?.requiredRoleIds || [];
  if (!reqs.length) return true;
  return reqs.some(rid => member.roles?.cache?.has(rid));
}

function resolveDonorTierLabel(guild, member, cfg, totalDonated) {
  const tiers = getDonationTiers(cfg);
  const byRole = [...tiers].reverse().find(t => member?.roles?.cache?.has(t.roleId));
  if (byRole) return `<@&${byRole.roleId}>`;
  const byAmount = [...tiers].reverse().find(t => totalDonated >= t.threshold);
  if (byAmount) return `<@&${byAmount.roleId}>`;
  return '*None*';
}

function resolveBoostStatusText(guild, member, cfg, userId) {
  const ub = getEmoji(cfg, 'utilityBoosting');
  const st = DB.getBoostMemberState(guild.id, userId);
  const prv = DB.getPrivateMember(guild.id, userId);
  const hasBoosterRole = Boolean(
    (cfg?.boost_role_id && member?.roles?.cache?.has(cfg.boost_role_id))
    || (guild.roles.premiumSubscriberRole && member?.roles?.cache?.has(guild.roles.premiumSubscriberRole.id))
  );

  if (member?.premiumSinceTimestamp || st?.manual_grant) {
    const countLabel = st?.count >= 2 ? ` (${st.count}x Perks)` : '';
    const sinceText = member?.premiumSinceTimestamp
      ? ` since <t:${Math.floor(member.premiumSinceTimestamp / 1000)}:R>`
      : '';
    return `${ub} Yes${sinceText}${countLabel}`;
  }
  if (hasBoosterRole) {
    return `${ub} Yes`;
  }
  if (prv?.boostGraceUntil && prv.boostGraceUntil > Date.now()) {
    return `Grace Period *(ends <t:${Math.ceil(prv.boostGraceUntil / 1000)}:R>)*`;
  }
  return 'No';
}

function buildProfileTabRow(guildId, userId, activeTab, hasPerkAccess, disabled = false, cfg = null) {
  const billEmoji = cfg ? parseEmojiObject(getEmoji(cfg, 'dikebill')) : null;
  const econBtn = new ButtonBuilder()
    .setCustomId(`prof:tab:economy:${guildId}:${userId}`)
    .setLabel('Economy')
    .setStyle(activeTab === 'economy' ? ButtonStyle.Primary : ButtonStyle.Secondary)
    .setDisabled(disabled || activeTab === 'economy');
  if (billEmoji) econBtn.setEmoji(billEmoji);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`prof:tab:overview:${guildId}:${userId}`)
      .setLabel('Profile')
      .setStyle(activeTab === 'overview' ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled || activeTab === 'overview'),
    econBtn,
    new ButtonBuilder()
      .setCustomId(`prof:tab:settings:${guildId}:${userId}`)
      .setLabel('Settings')
      .setStyle(activeTab === 'settings' ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled || activeTab === 'settings'),
  );

  if (hasPerkAccess) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`prof:tab:perk:${guildId}:${userId}`)
        .setLabel('Perk')
        .setStyle(activeTab === 'perk' ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(disabled || activeTab === 'perk')
    );
  }
  return row.toJSON();
}

function buildProfileComponents(guild, user, member, activeTab = 'overview', disabled = false) {
  const gid = guild.id;
  const cfg = DB.getConfig(gid);
  const sr = getSelfRolesConfig(gid);
  const hasPerkAccess = hasProfilePerkAccess(guild, member, cfg, sr);
  const safeTab = activeTab === 'perk' && !hasPerkAccess ? 'overview' : activeTab;

  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const cr = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');
  const cw = getEmoji(cfg, 'cowoncy');
  const yes = getEmoji(cfg, 'checkBlk');
  const no = getEmoji(cfg, 'cross');
  const displayName = member?.displayName || user.username;
  const avatarUrl = (member || user).displayAvatarURL({ extension: 'png', size: 256 });
  const accent = getEmbedColor(cfg);

  if (safeTab === 'settings') {
    const pings = (sr.pings || []).slice(0, 10);
    const header = `## ${spacedTitle(cfg, `${displayName} · Ping Settings`, 'bell')}\n> ${spacedSubtitle(cfg, 'Toggle your notification ping roles on the right')}`;
    const inner = [
      v2Text(header),
      v2Separator(true, 1),
    ];

    if (!pings.length) {
      inner.push(v2Text('*No ping roles configured in `/roles`.*'));
    } else {
      // Keep total V2 component count <= 40 (1 container + 1 header + 1 sep + 10*3 sections + 1 sep + 4 row = 38 <= 40)
      for (const p of pings) {
        const equipped = Boolean(member?.roles?.cache?.has(p.roleId));
        const icon = resolveRoleEmojiString(p, cfg);
        const desc = p.desc ? ` — *${p.desc}*` : '';
        const line = `${icon}   <@&${p.roleId}>${desc}`;

        const btn = new ButtonBuilder()
          .setCustomId(`prof:ping:${gid}:${user.id}:${p.roleId}`)
          .setLabel(equipped ? 'On' : 'Get')
          .setStyle(equipped ? ButtonStyle.Success : ButtonStyle.Secondary)
          .setDisabled(disabled);

        const btnEmoji = resolveButtonEmoji(p, cfg);
        if (btnEmoji) {
          try { btn.setEmoji(btnEmoji); } catch (_) {}
        }
        inner.push(v2Section([line], btn.toJSON()));
      }
    }

    inner.push(
      v2Separator(true, 1),
      buildProfileTabRow(gid, user.id, 'settings', hasPerkAccess, disabled, cfg)
    );
    return [v2Container(inner, accent)];
  }

  if (safeTab === 'economy') {
    const header = `## ${spacedTitle(cfg, `${displayName} · Dike Economy`, 'dikebill')}\n> ${spacedSubtitle(cfg, 'Wallet, Drop Collection & Lifetime Value')}`;
    const inner = [
      v2Text(header),
      v2Separator(true, 1),
      v2Text(buildEconomySectionBody(gid, user.id, cfg)),
      v2Separator(true, 1),
      v2Text(`${loopDivider(cfg)}\n-# Use /wallet to convert 100 Dike Coins → 500,000 Cowoncy · /earn for daily tasks`),
      v2Separator(true, 1),
      buildProfileTabRow(gid, user.id, 'economy', hasPerkAccess, disabled, cfg),
    ];
    return [v2Container(inner, accent)];
  }

  if (safeTab === 'perk') {
    const exclusives = (sr.exclusives || []).slice(0, 10);
    const header = `## ${spacedTitle(cfg, `${displayName} · Gradient Perks`, 'ribbonW')}\n> ${spacedSubtitle(cfg, 'U Donator & Booster gradient color roles')}`;
    const inner = [
      v2Text(header),
      v2Separator(true, 1),
    ];

    if (!exclusives.length) {
      inner.push(v2Text('*No gradient roles configured yet.*'));
    } else {
      inner.push(v2Text(`-# Click **Equip** to apply a gradient role, or click **Equipped** again to remove it.`));
      for (const e of exclusives) {
        const equipped = Boolean(member?.roles?.cache?.has(e.roleId));
        const line = `${equipped ? yes : st}   <@&${e.roleId}>${equipped ? ' *(Equipped)*' : ''}`;
        const btn = new ButtonBuilder()
          .setCustomId(`prof:perk:${gid}:${user.id}:${e.roleId}`)
          .setLabel(equipped ? 'Equipped' : 'Equip')
          .setStyle(equipped ? ButtonStyle.Success : ButtonStyle.Secondary)
          .setDisabled(disabled);

        inner.push(v2Section([line], btn.toJSON()));
      }
    }

    inner.push(
      v2Separator(true, 1),
      buildProfileTabRow(gid, user.id, 'perk', hasPerkAccess, disabled, cfg)
    );
    return [v2Container(inner, accent)];
  }

  // Overview tab
  const levelSnap = getMemberLevelSnapshot(gid, user.id);
  const progressBar = formatLevelProgressBar(cfg, levelSnap);
  const keys60 = getLastNDaysKeys(60);
  const owo60d = DB.getStatsForDays(gid, user.id, keys60)?.owo || 0;
  const lifetimeEntry = DB.getVerifiedGrindLifetime(gid, user.id);
  const lifetimeOwOs = lifetimeEntry?.owosSaid ?? DB.getVerifiedGrindBaseline(gid, user.id)?.startValue ?? null;
  const estIcon = getEmoji(cfg, 'estimate');
  const lifetimeLine = lifetimeOwOs !== null
    ? `**${fmt(lifetimeOwOs)}** ${estIcon}`
    : '*Run `w my owo l` once*';
  const msgStats = DB.getUserMessageStats(gid, user.id, todayKey());
  const allTimeMsgs = Math.max(msgStats.total, levelSnap.count);

  const totalDonated = DB.getDonorTotal(gid, user.id);
  const donorTier = resolveDonorTierLabel(guild, member, cfg, totalDonated);
  const boostStatus = resolveBoostStatusText(guild, member, cfg, user.id);
  const tagEquipped = hasServerTag(user, gid);
  const tagText = tagEquipped
    ? `${yes} Equipped${user.primaryGuild?.tag ? ` (\`${user.primaryGuild.tag}\`)` : ''}`
    : `${no} Not Equipped`;
  const earnings = DB.getUserEarnings(gid, user.id);
  const econWallet = getSyncedWallet(gid, user.id);
  const bill = getEmoji(cfg, 'dikebill');

  const levelHint = levelSnap.level < 5 && cfg?.level5_role_id
    ? `\n-# Reach Level 5 to unlock <@&${cfg.level5_role_id}>`
    : '';

  const levelLine = levelSnap.isMax
    ? `${cr}   **Level** ⋮ **${levelSnap.level} / ${MAX_LEVEL}** · **MAX**\n› ${progressBar}`
    : `${cr}   **Level** ⋮ **${levelSnap.level} / ${MAX_LEVEL}**${levelSnap.rank ? ` *(Rank #${levelSnap.rank})*` : ''}\n› ${progressBar} *(${fmt(levelSnap.remaining)} to Lv.${levelSnap.level + 1})*${levelHint}`;

  const body =
    `${levelLine}\n\n` +
    `${sp}   **OwO (Last 60 Days)** ⋮ **${fmt(owo60d)}**\n` +
    `${sp}   **Lifetime Server OwO** ⋮ ${lifetimeLine}\n` +
    `${sp}   **Messages** ⋮ **${fmt(msgStats.today)}** today · **${fmt(allTimeMsgs)}** all-time\n\n` +
    `${st}   **Donor Tier** ⋮ ${donorTier}\n` +
    `${st}   **Total Donated** ⋮ ${cw} **${fmt(totalDonated)}**\n` +
    `${st}   **Total Earnings** ⋮ ${cw} **${fmt(earnings.totalEarned)}**${earnings.count ? ` *(${fmt(earnings.count)} payouts)*` : ''}\n` +
    `${st}   **Dike Wallet** ⋮ ${bill} **${isOwner(user.id) ? '∞' : fmt(econWallet.balance)}**\n` +
    `${st}   **Server Boost** ⋮ ${boostStatus}\n` +
    `${st}   **Server Tag** ⋮ ${tagText}`;

  const inner = [
    v2Section(
      [`## ${spacedTitle(cfg, `${displayName}'s Profile`, 'crown')}`, `> ${spacedSubtitle(cfg, guild.name)}`],
      v2Thumbnail(avatarUrl)
    ),
    v2Separator(true, 1),
    v2Text(body),
    v2Separator(true, 1),
    v2Text(`${loopDivider(cfg)}\n-# Personal profile for ${user.tag} • Private Settings & Perks below`),
    v2Separator(true, 1),
    buildProfileTabRow(gid, user.id, 'overview', hasPerkAccess, disabled, cfg),
  ];

  return [v2Container(inner, accent)];
}

async function sendProfileCard(target, user, member = null) {
  const guild = target.guild;
  const resolvedMember = member || await guild.members.fetch(user.id).catch(() => null);
  await grantLevel5RoleIfEligible(guild, resolvedMember);
  const components = buildProfileComponents(guild, user, resolvedMember, 'overview', false);
  return replyV2(target, components, { allowedMentions: { parse: [] }, guildId: guild.id });
}

async function handleProfileButtonInteraction(interaction) {
  if (!interaction.isButton()) return false;
  if (!interaction.customId?.startsWith('prof:')) return false;

  const parts = interaction.customId.split(':');
  const action = parts[1];
  const subOrGuild = parts[2];

  const guildId = action === 'tab' ? parts[3] : parts[2];
  const ownerId = action === 'tab' ? parts[4] : parts[3];
  const targetRoleId = action === 'tab' ? null : parts[4];
  const tabName = action === 'tab' ? subOrGuild : null;

  if (!interaction.guild || interaction.guild.id !== guildId) {
    await interaction.reply({ content: '⚠️ Invalid server context.', ephemeral: true }).catch(() => {});
    return true;
  }

  if (interaction.user.id !== ownerId) {
    await replyV2(
      interaction,
      v2Notice(`❌ This profile belongs to <@${ownerId}>. Run \`/profile\` or \`-profile\` to view your own!`, COLOR_DANGER),
      { ephemeral: true, allowedMentions: { parse: [] }, guildId }
    );
    return true;
  }

  const guild = interaction.guild;
  const cfg = DB.getConfig(guildId);
  const member = await guild.members.fetch(ownerId).catch(() => interaction.member);
  const sr = getSelfRolesConfig(guildId);

  if (action === 'tab') {
    const components = buildProfileComponents(guild, interaction.user, member, tabName, false);
    await interaction.update(v2Payload(components, { allowedMentions: { parse: [] }, guildId })).catch(() => {});
    return true;
  }

  if (action === 'ping') {
    const valid = sr.pings.some(p => p.roleId === targetRoleId);
    const role = valid
      ? (guild.roles.cache.get(targetRoleId) || await guild.roles.fetch(targetRoleId).catch(() => null))
      : null;
    if (!role) {
      await replyV2(interaction, v2Notice('⚠️ This ping role is no longer available.', COLOR_DANGER), { ephemeral: true, guildId });
      return true;
    }

    try {
      if (member.roles.cache.has(role.id)) {
        await member.roles.remove(role, 'Profile settings toggle');
      } else {
        await member.roles.add(role, 'Profile settings toggle');
      }
      const updatedMember = await guild.members.fetch(ownerId).catch(() => member);
      const components = buildProfileComponents(guild, interaction.user, updatedMember, 'settings', false);
      await interaction.update(v2Payload(components, { allowedMentions: { parse: [] }, guildId })).catch(() => {});
    } catch (_) {
      await replyV2(interaction, v2Notice('❌ Missing Manage Roles permissions or role hierarchy issue.', COLOR_DANGER), { ephemeral: true, guildId });
    }
    return true;
  }

  if (action === 'perk') {
    if (!hasProfilePerkAccess(guild, member, cfg, sr)) {
      await replyV2(
        interaction,
        v2Notice('❌ Exclusive gradient roles are reserved for **U Donator** and **Server Boosters**.', COLOR_DANGER),
        { ephemeral: true, guildId }
      );
      return true;
    }

    const valid = sr.exclusives.some(e => e.roleId === targetRoleId);
    const role = valid
      ? (guild.roles.cache.get(targetRoleId) || await guild.roles.fetch(targetRoleId).catch(() => null))
      : null;
    if (!role) {
      await replyV2(interaction, v2Notice('⚠️ This gradient role could not be found.', COLOR_DANGER), { ephemeral: true, guildId });
      return true;
    }

    try {
      const alreadyHas = member.roles.cache.has(role.id);
      if (alreadyHas) {
        // Clicking the already-equipped gradient role removes it and reverts the button to default
        await member.roles.remove(role, 'Profile perk toggle off');
      } else {
        const toRemove = sr.exclusives
          .map(e => e.roleId)
          .filter(id => id !== role.id && member.roles.cache.has(id));
        if (toRemove.length) {
          await member.roles.remove(toRemove, 'Profile gradient swap');
        }
        await member.roles.add(role, 'Profile gradient equip');
      }
      const updatedMember = await guild.members.fetch(ownerId).catch(() => member);
      const components = buildProfileComponents(guild, interaction.user, updatedMember, 'perk', false);
      await interaction.update(v2Payload(components, { allowedMentions: { parse: [] }, guildId })).catch(() => {});
    } catch (_) {
      await replyV2(interaction, v2Notice('❌ Missing Manage Roles permissions or role hierarchy issue.', COLOR_DANGER), { ephemeral: true, guildId });
    }
    return true;
  }

  return false;
}

module.exports = {
  getLastNDaysKeys,
  hasProfilePerkAccess,
  buildProfileComponents,
  sendProfileCard,
  handleProfileButtonInteraction,
};
