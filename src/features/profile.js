'use strict';

const DB = require('../../db');
const { DROP_PING_ROLE_ID, COLOR_DANGER } = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, parseEmojiObject, spacedTitle, spacedSubtitle,
  loopDivider, getPTDateParts, listDayKeys, todayKey, isOwner, isMinimalStyle,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Thumbnail, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { getDonationTiers } = require('./donations');
const { getMemberLevelSnapshot, formatLevelProgressBar, grantLevel5RoleIfEligible, MAX_LEVEL } = require('./leveling');
const { hasServerTag } = require('./vanityTag');
const { getSelfRolesConfig, resolveButtonEmoji, resolveRoleEmojiString } = require('./selfRoles');
const { getSyncedWallet, buildEconomySectionBody, getEconConfig } = require('./economy');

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
  if (guild.roles.premiumSubscriberRole && member.roles?.cache?.has(guild.roles.premiumSubscriberRole.id)) return true;
  if (cfg?.boost_role_id && member.roles?.cache?.has(cfg.boost_role_id)) return true;
  if (DB.getBoostMemberState(guild.id, member.id)?.manual_grant) return true;
  const reqs = sr?.requiredRoleIds || [];
  if (reqs.some(rid => member.roles?.cache?.has(rid))) return true;
  const donorTiers = getDonationTiers(cfg);
  return donorTiers.some(t => t.threshold >= 250_000 && member.roles?.cache?.has(t.roleId));
}

function resolvePerkChannelsText(cfg) {
  const donoCh = cfg?.donation_channel_id ? `<#${cfg.donation_channel_id}>` : '<#1522486472287060059>';
  const boostPerksCh = cfg?.boost_perks_channel_id
    ? `<#${cfg.boost_perks_channel_id}>`
    : (cfg?.boost_channel_id ? `<#${cfg.boost_channel_id}>` : '<#1570934687264809110>');
  return { donoCh, boostPerksCh };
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
  const minimal = isMinimalStyle(cfg);
  const billEmoji = cfg ? parseEmojiObject(getEmoji(cfg, 'dikebill')) : null;
  const lockEmoji = minimal && !hasPerkAccess ? parseEmojiObject(getEmoji(cfg, 'lock')) : null;
  const econBtn = new ButtonBuilder()
    .setCustomId(`prof:tab:economy:${guildId}:${userId}`)
    .setLabel(minimal ? 'economy' : 'Economy')
    .setStyle(activeTab === 'economy' ? ButtonStyle.Primary : ButtonStyle.Secondary)
    .setDisabled(disabled || activeTab === 'economy');
  if (billEmoji) econBtn.setEmoji(billEmoji);

  const perkBtn = new ButtonBuilder()
    .setCustomId(`prof:tab:perk:${guildId}:${userId}`)
    .setLabel(minimal ? 'perk' : (hasPerkAccess ? 'Perk' : '🔒 Perk'))
    .setStyle(activeTab === 'perk' ? ButtonStyle.Primary : ButtonStyle.Secondary)
    .setDisabled(disabled || activeTab === 'perk');
  if (lockEmoji) {
    try { perkBtn.setEmoji(lockEmoji); } catch (_) {}
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`prof:tab:overview:${guildId}:${userId}`)
      .setLabel(minimal ? 'profile' : 'Profile')
      .setStyle(activeTab === 'overview' ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled || activeTab === 'overview'),
    econBtn,
    new ButtonBuilder()
      .setCustomId(`prof:tab:settings:${guildId}:${userId}`)
      .setLabel(minimal ? 'settings' : 'Settings')
      .setStyle(activeTab === 'settings' ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled || activeTab === 'settings'),
    perkBtn,
  );
  return row.toJSON();
}

function buildProfileComponents(guild, user, member, activeTab = 'overview', disabled = false) {
  const gid = guild.id;
  const cfg = DB.getConfig(gid);
  const sr = getSelfRolesConfig(gid);
  const econCfg = getEconConfig(gid);
  const dropRoleId = econCfg?.drop_role_id || DROP_PING_ROLE_ID;
  const hasPerkAccess = hasProfilePerkAccess(guild, member, cfg, sr);
  const safeTab = ['overview', 'economy', 'settings', 'perk'].includes(activeTab) ? activeTab : 'overview';

  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const cr = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');
  const cw = getEmoji(cfg, 'cowoncy');
  const yes = getEmoji(cfg, 'checkBlk');
  const no = getEmoji(cfg, 'cross');
  const lock = getEmoji(cfg, 'lock');
  const ub = getEmoji(cfg, 'utilityBoosting');
  const displayName = member?.displayName || user.username;
  const avatarUrl = (member || user).displayAvatarURL({ extension: 'png', size: 256 });
  const accent = getEmbedColor(cfg);
  const minimal = isMinimalStyle(cfg);

  if (safeTab === 'settings') {
    const bill = getEmoji(cfg, 'dikebill');
    const otherPings = (sr.pings || []).filter(p => p.roleId !== dropRoleId).slice(0, 15);
    const header = minimal
      ? `${getEmoji(cfg, 'bell')}   **${displayName}  ·  pings**\n-# toggle coin drop & server notification alerts`
      : `## ${spacedTitle(cfg, `${displayName} · Ping Settings`, 'bell')}\n> ${spacedSubtitle(cfg, 'Toggle your coin drop & server notification pings')}`;
    const inner = [
      v2Text(header),
      v2Separator(!minimal, 1),
    ];

    // Featured Dike Coin Drop Ping toggle section
    const dropEquipped = Boolean(member?.roles?.cache?.has(dropRoleId));
    const dropBtn = new ButtonBuilder()
      .setCustomId(`prof:ping:${gid}:${user.id}:${dropRoleId}`)
      .setLabel(minimal ? (dropEquipped ? 'on' : 'get') : (dropEquipped ? 'On' : 'Get'))
      .setStyle(dropEquipped ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(disabled);
    const dropEmoji = parseEmojiObject(bill);
    if (dropEmoji) {
      try { dropBtn.setEmoji(dropEmoji); } catch (_) {}
    }
    inner.push(v2Section([
      minimal
        ? `${bill}   <@&${dropRoleId}>  —  *coin drop alerts*`
        : `${bill}   <@&${dropRoleId}> — *Dike Coin free drop alerts*`,
    ], dropBtn.toJSON()));

    if (otherPings.length) {
      inner.push(v2Separator(true, 1));
      const pad = idx => String(idx + 1).padStart(2, '0');
      const pingLines = otherPings.map((p, i) => {
        const equipped = Boolean(member?.roles?.cache?.has(p.roleId));
        const icon = resolveRoleEmojiString(p, cfg);
        const desc = p.desc ? (minimal ? `  —  *${p.desc}*` : ` — *${p.desc}*`) : '';
        return `\`${pad(i)}.\`  ${icon}   <@&${p.roleId}>${desc}${equipped ? (minimal ? '  *(on)*' : '  *(On)*') : ''}`;
      }).join('\n');
      inner.push(v2Text(pingLines));

      const pingBtns = otherPings.map((p, i) => {
        const equipped = Boolean(member?.roles?.cache?.has(p.roleId));
        const btn = new ButtonBuilder()
          .setCustomId(`prof:ping:${gid}:${user.id}:${p.roleId}`)
          .setLabel(pad(i))
          .setStyle(equipped ? ButtonStyle.Success : ButtonStyle.Secondary)
          .setDisabled(disabled);
        const btnEmoji = resolveButtonEmoji(p, cfg);
        if (btnEmoji) {
          try { btn.setEmoji(btnEmoji); } catch (_) {}
        }
        return btn;
      });
      for (let i = 0; i < pingBtns.length; i += 5) {
        inner.push(new ActionRowBuilder().addComponents(pingBtns.slice(i, i + 5)).toJSON());
      }
    }

    inner.push(
      v2Separator(true, 1),
      buildProfileTabRow(gid, user.id, 'settings', hasPerkAccess, disabled, cfg)
    );
    return [v2Container(inner, accent)];
  }

  if (safeTab === 'economy') {
    if (minimal) {
      const inner = [
        v2Text(`${getEmoji(cfg, 'dikebill')}   **${displayName}  ·  economy**\n-# wallet, drop collection & lifetime value`),
        v2Separator(false, 1),
        v2Text(buildEconomySectionBody(gid, user.id, cfg)),
        v2Separator(false, 1),
        v2Text('-# use `/wallet` to convert 100 dike coins → 500,000 cowoncy  ·  `/earn` for daily tasks'),
        v2Separator(true, 1),
        buildProfileTabRow(gid, user.id, 'economy', hasPerkAccess, disabled, cfg),
      ];
      return [v2Container(inner, accent)];
    }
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
    const { donoCh, boostPerksCh } = resolvePerkChannelsText(cfg);
    const header = minimal
      ? `${getEmoji(cfg, 'ribbonW')}   **${displayName}  ·  perks**\n-# donor & booster gradient color roles`
      : `## ${spacedTitle(cfg, `${displayName} · Gradient Perks`, 'ribbonW')}\n> ${spacedSubtitle(cfg, 'U Donator & Booster gradient color roles')}`;
    const inner = [
      v2Text(header),
      v2Separator(!minimal, 1),
    ];

    if (!exclusives.length) {
      inner.push(v2Text(minimal ? '*no gradient roles configured yet*' : '*No gradient roles configured yet.*'));
    } else {
      inner.push(v2Text(
        hasPerkAccess
          ? (minimal
              ? `-# tap **equip** to apply a gradient role, or **equipped** to remove it`
              : `-# Click **Equip** to apply a gradient role, or click **Equipped** again to remove it.`)
          : (minimal
              ? `${lock}   donate **250K+** in ${donoCh} or **boost** (${boostPerksCh}) to unlock gradient roles`
              : `${lock}   **Donor & Booster Exclusive** — Donate **250K+** in ${donoCh} or **Boost the server** (see ${boostPerksCh}) to unlock equipping these gradient color roles!`)
      ));
      for (const e of exclusives) {
        const equipped = Boolean(member?.roles?.cache?.has(e.roleId));
        const line = minimal
          ? `${equipped ? yes : st}   <@&${e.roleId}>${equipped ? '  *(equipped)*' : ''}`
          : `${equipped ? yes : st}   <@&${e.roleId}>${equipped ? ' *(Equipped)*' : ''}`;
        const btn = new ButtonBuilder()
          .setCustomId(`prof:perk:${gid}:${user.id}:${e.roleId}`)
          .setLabel(minimal ? (equipped ? 'equipped' : 'equip') : (equipped ? 'Equipped' : 'Equip'))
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
    : (minimal ? '*run `w my owo l` once*' : '*Run `w my owo l` once*');
  const msgStats = DB.getUserMessageStats(gid, user.id, todayKey());
  const allTimeMsgs = Math.max(msgStats.total, levelSnap.count);

  const totalDonated = DB.getDonorTotal(gid, user.id);
  const donorTier = resolveDonorTierLabel(guild, member, cfg, totalDonated);
  const boostStatus = resolveBoostStatusText(guild, member, cfg, user.id);
  const tagEquipped = hasServerTag(user, gid);
  const tagText = minimal
    ? (tagEquipped ? `${yes}${user.primaryGuild?.tag ? ` \`${user.primaryGuild.tag}\`` : ' yes'}` : `${no} none`)
    : (tagEquipped
        ? `${yes} Equipped${user.primaryGuild?.tag ? ` (\`${user.primaryGuild.tag}\`)` : ''}`
        : `${no} Not Equipped`);
  const earnings = DB.getUserEarnings(gid, user.id);
  const econWallet = getSyncedWallet(gid, user.id);
  const bill = getEmoji(cfg, 'dikebill');

  if (minimal) {
    const levelHint = levelSnap.level < 5 && cfg?.level5_role_id
      ? `\n-# lv.5 unlocks <@&${cfg.level5_role_id}>`
      : '';
    const donorLabel = donorTier === '*None*' ? '*none*' : donorTier;
    const body =
      `**level**  ·  **${levelSnap.level}**/${MAX_LEVEL}${levelSnap.rank ? ` *(#${levelSnap.rank})*` : ''}   |   **60d owo**  ·  **${fmt(owo60d)}**\n` +
      `${progressBar}${!levelSnap.isMax ? ` *(${fmt(levelSnap.remaining)} to lv.${levelSnap.level + 1})*` : ''}${levelHint}\n\n` +
      `**activity**\n` +
      `· **lifetime owo**  —  ${lifetimeLine}\n` +
      `· **messages**  —  \`${fmt(msgStats.today)}\` today  ·  \`${fmt(allTimeMsgs)}\` total\n\n` +
      `**account & perks**\n` +
      `· **donor tier**  —  ${donorLabel}   |   **donated**  —  ${cw} **${fmt(totalDonated)}**\n` +
      `· **earnings**  —  **${fmt(earnings.totalEarned)}**${earnings.count ? ` *(${fmt(earnings.count)})*` : ''}   |   **wallet**  —  ${bill} **${isOwner(user.id) ? '∞' : fmt(econWallet.balance)}**\n` +
      `· **boost**  —  ${boostStatus.toLowerCase()}   |   **tag**  —  ${tagText}`;

    const inner = [
      v2Section([`**${displayName}**`, `-# ${guild.name.toLowerCase()}  ·  profile`], v2Thumbnail(avatarUrl)),
      v2Separator(false, 1),
      v2Text(body),
      v2Separator(true, 1),
      buildProfileTabRow(gid, user.id, 'overview', hasPerkAccess, disabled, cfg),
    ];
    return [v2Container(inner, accent)];
  }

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
    const dropRoleId = getEconConfig(guildId)?.drop_role_id || DROP_PING_ROLE_ID;
    const valid = targetRoleId === dropRoleId || sr.pings.some(p => p.roleId === targetRoleId);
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
      const { donoCh, boostPerksCh } = resolvePerkChannelsText(cfg);
      const cw = getEmoji(cfg, 'cowoncy');
      const ub = getEmoji(cfg, 'utilityBoosting');
      const lock = getEmoji(cfg, 'lock');
      const minimal = isMinimalStyle(cfg);
      await replyV2(
        interaction,
        v2Panel({
          title: minimal ? `${lock}   **gradient perks**` : spacedTitle(cfg, 'Unlock Gradient Color Perks', 'ribbonW'),
          subtitle: minimal ? 'donor & booster exclusive' : undefined,
          body: minimal
            ? `gradient roles like <@&${targetRoleId}> are reserved for **donors** and **boosters**\n\n` +
              `${cw}   **donate 250K+** in ${donoCh} to unlock donor gradient roles\n` +
              `${ub}   **boost the server** — see ${boostPerksCh} for booster perks`
            : `${lock}   Exclusive gradient roles like <@&${targetRoleId}> are for **Donors** and **Server Boosters**!\n\n` +
              `${cw}   **Donate 250K+** in ${donoCh} to unlock **Donor Perks** & gradient color roles.\n` +
              `${ub}   **Boost the Server** — check ${boostPerksCh} for all booster perks & gradient access!`,
          footer: minimal ? 'tap equip anytime after donating or boosting' : 'Once you donate or boost, tap Equip here anytime!',
          dividers: !minimal,
          accentColor: getEmbedColor(cfg),
        }),
        { ephemeral: true, allowedMentions: { parse: [] }, guildId }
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
