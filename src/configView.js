'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../db');
const {
  BOT_NAME, BANNED_FROM_REWARD_ROLE_ID, IGNORE_CATEGORIES,
  ECON_ACTIVITY_ORDER, ECON_RARITY_ORDER, ECON_RARITY_META,
} = require('./constants');
const {
  fmt, fmtDuration, getBanner, getEmoji, getStyleEmoji, getStyle,
  getEmbedColor, formatHexColor, parseEmojiObject, isMinimalStyle, isModSystemEnabled,
  spacedTitle, spacedSubtitle, loopDivider,
} = require('./utils');
const { getPayoutChannels } = require('./features/vouch');
const { grindEnabled, grindAlertEnabled, getGrindLogChannel } = require('./features/grinding');
const { getDonationTiers, getDonationRecipientIds } = require('./features/donations');
const { formatPrivateDuration } = require('./features/privateRewards');
const { getSelfRolesConfig } = require('./features/selfRoles');
const {
  STAFF_ACTION_ORDER, STAFF_ACTION_META, getSetupAdminRoleIds, getStaffModActions,
} = require('./features/moderation');
const { getEconConfig } = require('./features/economy');
const { getGiveawayConfig } = require('./features/giveaways');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Media, v2Payload,
} = require('./v2');

function chLabel(id)   { return id ? `<#${id}>` : '*Not set*'; }
function roleLabel(id) { return id ? `<@&${id}>` : '*Not set*'; }
function userLabel(id) { return id ? `<@${id}>` : '*Not set*'; }

const VIEW_CATEGORIES = [
  { id: 'vouch',      label: 'Vouch',        emojiKey: 'seal',            summary: 'Payout channels, vouch logs, staff & ban roles' },
  { id: 'bump',       label: 'Bump & VC',    emojiKey: 'bumpWave',        summary: 'Disboard bump channel, role, board & persistent VC' },
  { id: 'owo',        label: 'OwO Tracker',  emojiKey: 'milestone',       summary: 'OwO board, daily/weekly roles & Monday announcements' },
  { id: 'grind',      label: 'Grinding',     emojiKey: 'estimate',        summary: 'Grind alerts, grinder log & verified OwO tracking' },
  { id: 'donations',  label: 'Donations',    emojiKey: 'coin',            summary: 'Donation channel, recipient, LB & donor tiers' },
  { id: 'private',    label: 'Private',      emojiKey: 'softBowSatin',    summary: 'Private category, anchor role, reward rules & logs' },
  { id: 'economy',    label: 'Economy',      emojiKey: 'dikebill',        summary: 'Free drops, intervals, sources, rarities & ignores' },
  { id: 'giveaways',  label: 'Giveaways',    emojiKey: 'ggGiveaway',      summary: 'Manager/creator roles, extra entries, logs & claim ch' },
  { id: 'leveling',   label: 'Leveling',     emojiKey: 'lb1',             summary: 'Leveling status, announce ch, cooldown & Lv.5 role' },
  { id: 'praycurse',  label: 'Pray/Curse',   emojiKey: 'pcevent',         summary: 'P/C tracking channel, payout channel, rate & active' },
  { id: 'hunt',       label: 'Hunt Event',   emojiKey: 'sword',           summary: 'Active hunt bounty event tier, channel & test mode' },
  { id: 'lottery',    label: 'Lottery',      emojiKey: 'lotto',           summary: 'Lottery channel, board, entry role, min entry & pool' },
  { id: 'boss',       label: 'Boss-Lock',    emojiKey: 'bossAlert',       summary: 'Boss channel, boss role & current server lock state' },
  { id: 'vanity',     label: 'Vanity Tag',   emojiKey: 'starOut',         summary: 'Server Tag reward role, holders & ignored users' },
  { id: 'welcome',    label: 'Welcome',      emojiKey: 'plove',           summary: 'Welcome channel, quick-ping role & welcome embed color' },
  { id: 'boost',      label: 'Boosters',     emojiKey: 'utilityBoosting', summary: 'Boost congrats, perks channel, role & 2-boost members' },
  { id: 'moderation', label: 'Moderation',   emojiKey: 'modHammer',       summary: 'Mod/Admin/Immune/Mute roles, staff actions & appeals' },
  { id: 'logs',       label: 'Audit Logs',   emojiKey: 'modInfo',         summary: 'Actions, messages, roles, server, join & voice logs' },
  { id: 'selfroles',  label: 'Self-Roles',   emojiKey: 'roles',           summary: 'Self-roles menu, ping/exclusive roles & reaction roles' },
  { id: 'panels',     label: 'Panels/Stats', emojiKey: 'updates',         summary: 'Server Stats board & all 9 server info/event panels' },
  { id: 'theme',      label: 'Theme/Emojis', emojiKey: 'sparkle',         summary: 'Embed style, colors, banners & Dev Portal emoji slots' },
  { id: 'ignores',    label: 'Ignores',      emojiKey: 'modDelete',       summary: 'Per-channel ignore lists across all 10 tracking systems' },
  { id: 'tools',      label: 'Tools/Access', emojiKey: 'pin',             summary: 'Stickies, templates, ghost pings & role command access' },
];

const VIEW_ALIASES = {
  vouch_bump: 'vouch',
  owo_grind: 'owo',
  events_boss: 'boss',
  events_theme: 'theme',
  theme_banners: 'theme',
  mod: 'moderation',
  logs_audit: 'logs',
  roles: 'selfroles',
  stats: 'panels',
  pc: 'praycurse',
  lotto: 'lottery',
};

function resolveViewTab(input) {
  const key = String(input || '').trim().toLowerCase();
  const mapped = VIEW_ALIASES[key] || key;
  return VIEW_CATEGORIES.some(c => c.id === mapped) ? mapped : 'vouch';
}

function buildConfigSectionBody(guildId, tab, cfg) {
  const onIcon  = getEmoji(cfg, 'vouched');
  const offIcon = getEmoji(cfg, 'cross');
  const sp      = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st      = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const style   = getStyle(cfg);

  if (tab === 'vouch') {
    const payoutChannels = getPayoutChannels(guildId, cfg);
    const earnSummary = DB.getGuildEarningsSummary(guildId);
    const pendingCount = DB.getUnvouched(guildId).length;
    const unbanCount = DB.getUnbans().filter(u => u.guild_id === guildId).length;
    return {
      subtitle: 'Vouch & Payout Tracking',
      body:
        `${sp}   **Payout Channels (${payoutChannels.length})** ⋮ ${payoutChannels.length ? payoutChannels.map(id => `<#${id}>`).join(' ') : '*Not set*'}\n` +
        `${sp}   **Tracked Earnings** ⋮ ${earnSummary.count ? `${fmt(earnSummary.totalPaid)} cowoncy (${earnSummary.count} payouts · ${earnSummary.playerCount} players)` : '*None yet*'}\n` +
        `${sp}   **Vouch Channel** ⋮ ${chLabel(cfg?.vouch_channel_id)}\n` +
        `${sp}   **Vouch Log Channel** ⋮ ${chLabel(cfg?.log_channel_id)}\n` +
        `${st}   **Staff Role** ⋮ ${roleLabel(cfg?.staff_role_id)}\n` +
        `${st}   **Vouch Reward Ban Role** ⋮ ${roleLabel(cfg?.ban_role_id)}\n` +
        `${st}   **Hardcoded Economy/Gwy Ban** ⋮ <@&${BANNED_FROM_REWARD_ROLE_ID}>\n` +
        `${st}   **Reward Ban Duration** ⋮ ${cfg?.ban_duration_ms ? fmtDuration(cfg.ban_duration_ms) : '*Default (7d)*'}\n` +
        `${st}   **Active Pending / Vouch Bans** ⋮ **${pendingCount}** pending · **${unbanCount}** banned`,
    };
  }

  if (tab === 'bump') {
    const lastBump = DB.getLastBump(guildId);
    const totalBumps = DB.getTotalBumps(guildId);
    return {
      subtitle: 'Disboard Bump & Persistent Voice',
      body:
        `${sp}   **Bump Channel** ⋮ ${chLabel(cfg?.bump_channel_id)}\n` +
        `${sp}   **Bump Ping Role** ⋮ ${roleLabel(cfg?.bump_role_id)}\n` +
        `${sp}   **Bump Board Channel** ⋮ ${chLabel(cfg?.bump_board_channel_id)}\n` +
        `${sp}   **Bump Board Message** ⋮ ${cfg?.bump_board_message_id ? `Posted (\`${cfg.bump_board_message_id}\`)` : '*Not posted*'}\n` +
        `${st}   **Total Tracked Bumps** ⋮ **${fmt(totalBumps)}**\n` +
        `${st}   **Last Bump** ⋮ ${lastBump?.bumped_at ? `<t:${Math.floor(lastBump.bumped_at / 1000)}:R> by <@${lastBump.user_id}>` : '*None*'}\n` +
        `${st}   **Persistent VC Channel** ⋮ ${chLabel(cfg?.vc_channel_id)}`,
    };
  }

  if (tab === 'owo') {
    const wkPending = DB.getAllOwoWeeklyPending().filter(x => x.guild_id === guildId).length;
    return {
      subtitle: 'OwO Leaderboards & Milestone Roles',
      body:
        `${sp}   **OwO Leaderboard Channel** ⋮ ${chLabel(cfg?.owolb_channel_id)}\n` +
        `${sp}   **Daily 50 Role** ⋮ ${roleLabel(cfg?.daily50_role_id)}\n` +
        `${sp}   **Daily 100 Role** ⋮ ${roleLabel(cfg?.daily100_role_id)}\n` +
        `${sp}   **Daily 500 Role** ⋮ ${roleLabel(cfg?.daily500_role_id)}\n` +
        `${sp}   **Top Grinder Role** ⋮ ${roleLabel(cfg?.topg_role_id)}\n` +
        `${st}   **Weekly 500+ Role** ⋮ ${roleLabel(cfg?.weekly_500_role_id)}\n` +
        `${st}   **Weekly Role Duration** ⋮ ${cfg?.weekly_500_duration_ms ? fmtDuration(cfg.weekly_500_duration_ms) : '*Default (72h)*'}\n` +
        `${st}   **Weekly Log Channel** ⋮ ${chLabel(cfg?.weekly_log_channel_id)}\n` +
        `${st}   **Monday Announce Channel** ⋮ ${chLabel(cfg?.hunt_announce_channel_id)}\n` +
        `${st}   **Active Weekly Reward Holders** ⋮ **${wkPending}**`,
    };
  }

  if (tab === 'grind') {
    const chIds = Array.isArray(cfg?.verified_grind_channel_ids) ? cfg.verified_grind_channel_ids : [];
    const catIds = Array.isArray(cfg?.verified_grind_category_ids) ? cfg.verified_grind_category_ids : [];
    return {
      subtitle: 'Grinding & Verified OwO Tracking',
      body:
        `${sp}   **Grind Session Tracking** ⋮ ${grindEnabled(guildId) ? `${onIcon} On` : `${offIcon} Off`}\n` +
        `${sp}   **15m Grind Alert** ⋮ ${grindAlertEnabled(guildId) ? `${onIcon} On` : `${offIcon} Off`}\n` +
        `${sp}   **Alert Channel** ⋮ ${chLabel(cfg?.grind_alert_channel_id)}\n` +
        `${sp}   **Grinder Log Channel** ⋮ ${chLabel(getGrindLogChannel(guildId))}\n` +
        `${st}   **Verified OwO Tracking** ⋮ ${cfg?.verified_grind_enabled === false ? `${offIcon} Off` : `${onIcon} On`}\n` +
        `${st}   **Verified Channels (${chIds.length})** ⋮ ${chIds.length ? chIds.map(id => `<#${id}>`).join(' ') : '*None*'}\n` +
        `${st}   **Verified Categories (${catIds.length})** ⋮ ${catIds.length ? catIds.map(id => `<#${id}>`).join(' ') : '*None*'}`,
    };
  }

  if (tab === 'donations') {
    const tiers = getDonationTiers(cfg);
    const tierText = tiers.length
      ? tiers.map(t => `• ${roleLabel(t.roleId)} — **${fmt(t.threshold)}**${t.description ? ` *(${t.description.slice(0, 40)}${t.description.length > 40 ? '...' : ''})*` : ''}`).join('\n')
      : '*None configured*';
    const donorCount = DB.getAllGuildDonorIds(guildId).length;
    const recipientIds = getDonationRecipientIds(null, cfg);
    return {
      subtitle: 'Donation Tracking & Tiers',
      body:
        `${sp}   **Tracking** ⋮ ${cfg?.donation_enabled === false ? `${offIcon} Paused` : `${onIcon} Active`}\n` +
        `${sp}   **Donation Channel** ⋮ ${chLabel(cfg?.donation_channel_id)}\n` +
        `${sp}   **Recipients (${recipientIds.length})** ⋮ ${recipientIds.length ? recipientIds.map(id => `<@${id}>`).join(', ') : '*Not set*'}\n` +
        `${sp}   **Donation Log Channel** ⋮ ${chLabel(cfg?.donation_log_channel_id)}\n` +
        `${sp}   **Leaderboard Channel** ⋮ ${chLabel(cfg?.donation_lb_channel_id)}\n` +
        `${sp}   **Leaderboard Msg** ⋮ ${cfg?.donation_lb_message_id ? `Posted (\`${cfg.donation_lb_message_id}\`)` : '*Not posted*'}\n` +
        `${st}   **Tracked Donors** ⋮ **${fmt(donorCount)}**\n\n` +
        `**Tiers (${tiers.length})**\n${tierText}`,
    };
  }

  if (tab === 'private') {
    const prv = DB.getPrivateSettings(guildId);
    const prvRules = Object.entries(prv.rewards || {});
    const prvText = prvRules.length
      ? prvRules.map(([rid, rw]) =>
          `• ${roleLabel(rid)} — ${Object.entries(rw).map(([k, ms]) => `${k}: **${formatPrivateDuration(ms)}**`).join(' · ')}`
        ).join('\n')
      : '*None configured*';
    const membersCount = Object.keys(DB.getAllPrivateMembers(guildId) || {}).length;
    return {
      subtitle: 'Timed Private Channels & Custom Roles',
      body:
        `${sp}   **Private Category** ⋮ ${chLabel(prv.categoryId)}\n` +
        `${sp}   **Role Position Anchor** ⋮ ${roleLabel(prv.positionRoleId)}\n` +
        `${sp}   **Private Log Channel** ⋮ ${chLabel(prv.logId)}\n` +
        `${sp}   **Reward Notice Channel** ⋮ ${chLabel(prv.noticeChannelId)}\n` +
        `${st}   **Tracked Reward Holders** ⋮ **${fmt(membersCount)}**\n\n` +
        `**Tier Rules (${prvRules.length})**\n${prvText}`,
    };
  }

  if (tab === 'economy') {
    const econ = getEconConfig(guildId);
    const dropState = DB.getEconDropState(guildId);
    const nextDrop = econ.drop_enabled && econ.drop_channel_id && dropState?.next_drop_at
      ? `<t:${Math.floor(dropState.next_drop_at / 1000)}:R>`
      : '*Not scheduled*';
    const sourcesStr = ECON_ACTIVITY_ORDER
      .map(k => `${econ.sources[k]?.enabled ? onIcon : offIcon} \`${k}\`: **${econ.sources[k]?.reward || 0}**`)
      .join(' · ');
    const raritiesStr = ECON_RARITY_ORDER
      .map(r => `${ECON_RARITY_META[r].label} **${econ.rarities[r]}%** (**${econ.sources[ECON_RARITY_META[r].sourceKey]?.reward || 0}**)`)
      .join(' · ');
    return {
      subtitle: 'Dike Coin Economy & Free Drops',
      body:
        `${sp}   **Free Drops** ⋮ ${econ.drop_enabled ? `${onIcon} Enabled` : `${offIcon} Disabled`}\n` +
        `${sp}   **Drop Channel** ⋮ ${chLabel(econ.drop_channel_id)}\n` +
        `${sp}   **Drop Ping Role** ⋮ ${roleLabel(econ.drop_role_id)}\n` +
        `${sp}   **Economy Panel Channel** ⋮ ${chLabel(econ.panel_channel_id)}\n` +
        `${sp}   **Interval Range** ⋮ **${econ.min_interval_min}m – ${econ.max_interval_min}m**\n` +
        `${sp}   **Next Free Drop** ⋮ ${nextDrop}\n` +
        `${st}   **Ignored Drop Claimers (${econ.ignored_drop_users.length})** ⋮ ${econ.ignored_drop_users.length ? econ.ignored_drop_users.map(id => `<@${id}>`).join(' ') : '*None*'}\n` +
        `${st}   **Daily Sources** ⋮ ${sourcesStr}\n` +
        `${st}   **Rarity Odds (Reward)** ⋮ ${raritiesStr}`,
    };
  }

  if (tab === 'giveaways') {
    const gCfg = getGiveawayConfig(guildId, cfg);
    const allG = DB.getGuildGiveaways(guildId);
    const activeCnt = allG.filter(g => g.status === 'active').length;
    const schedCnt = allG.filter(g => g.status === 'scheduled').length;
    const tplCnt = DB.getGiveawayTemplates(guildId).length;
    const exStr = gCfg.defaultExtraEntries.length
      ? gCfg.defaultExtraEntries.map(x => `<@&${x.roleId}> **+${x.bonus}**`).join(' · ')
      : '*None*';
    return {
      subtitle: 'Dike Giveaways & Drops',
      body:
        `${sp}   **Manager Roles (${gCfg.managerRoleIds.length})** ⋮ ${gCfg.managerRoleIds.length ? gCfg.managerRoleIds.map(id => `<@&${id}>`).join(' ') : '*Admins Only*'}\n` +
        `${sp}   **Creator Roles (${gCfg.creatorRoleIds.length})** ⋮ ${gCfg.creatorRoleIds.length ? gCfg.creatorRoleIds.map(id => `<@&${id}>`).join(' ') : '*Staff/Admins*'}\n` +
        `${sp}   **Giveaway Log Channel** ⋮ ${chLabel(gCfg.logChannelId)}\n` +
        `${sp}   **Claim Ticket Channel** ⋮ ${chLabel(gCfg.claimChannelId)}\n` +
        `${st}   **Default Ping Role** ⋮ ${roleLabel(gCfg.defaultPingRoleId)}\n` +
        `${st}   **Hardcoded Reward Ban** ⋮ <@&${BANNED_FROM_REWARD_ROLE_ID}>\n` +
        `${st}   **Extra Blacklisted Roles** ⋮ ${gCfg.defaultBlacklistRoles.length ? gCfg.defaultBlacklistRoles.map(id => `<@&${id}>`).join(' ') : '*None*'}\n` +
        `${st}   **Default Extra (${gCfg.defaultStackMode})** ⋮ ${exStr}\n` +
        `${st}   **DM Winners / Host** ⋮ **${gCfg.dmWinners ? 'On' : 'Off'}** / **${gCfg.dmHost ? 'On' : 'Off'}**\n` +
        `${st}   **Active / Scheduled / Templates** ⋮ **${activeCnt}** active · **${schedCnt}** scheduled · **${tplCnt}** templates`,
    };
  }

  if (tab === 'leveling') {
    const entries = DB.getGuildLevelEntries(guildId);
    const ignoredU = Array.isArray(cfg?.level_ignored_users) ? cfg.level_ignored_users : [];
    const scannedCnt = Object.keys(DB.getAllMessageStatsForGuild(guildId) || {}).length;
    return {
      subtitle: 'Message Leveling & Scans',
      body:
        `${sp}   **Leveling Status** ⋮ ${cfg?.level_enabled === false ? `${offIcon} Paused` : `${onIcon} Active`}\n` +
        `${sp}   **Level-Up Channel** ⋮ ${chLabel(cfg?.level_channel_id)}\n` +
        `${sp}   **Level 5 Reward Role** ⋮ ${roleLabel(cfg?.level5_role_id)}\n` +
        `${sp}   **Cooldown** ⋮ **${Math.floor((cfg?.level_cooldown_ms ?? 5000) / 1000)}s**\n` +
        `${st}   **Ignore Prefix Commands** ⋮ ${cfg?.level_ignore_commands === false ? 'No' : 'Yes'}\n` +
        `${st}   **Level-Ignored Users (${ignoredU.length})** ⋮ ${ignoredU.length ? ignoredU.map(id => `<@${id}>`).join(' ') : '*None*'}\n` +
        `${st}   **Tracked Level Members** ⋮ **${fmt(entries.length)}** · **Scanned Msg Users** ⋮ **${fmt(scannedCnt)}**`,
    };
  }

  if (tab === 'praycurse') {
    const entries = DB.getAllPcEntries(guildId);
    return {
      subtitle: 'Pray / Curse Events',
      body:
        `${sp}   **P/C Tracking Channel** ⋮ ${chLabel(cfg?.pc_channel_id)}\n` +
        `${sp}   **P/C Payout Channel** ⋮ ${chLabel(cfg?.pc_payout_channel_id)}\n` +
        `${sp}   **P/C Rate** ⋮ ${cfg?.pc_rate ? fmt(cfg.pc_rate) : '*Default (2,000)*'}\n` +
        `${st}   **Active Event** ⋮ ${cfg?.pc_event_target_id ? `**${cfg.pc_event_type}** on <@${cfg.pc_event_target_id}> (Goal: **${fmt(cfg.pc_event_goal || 0)}**)` : '*None*'}\n` +
        `${st}   **Tracked Participants** ⋮ **${fmt(entries.length)}**`,
    };
  }

  if (tab === 'hunt') {
    return {
      subtitle: 'Tiered Animal Catch Hunt Events',
      body:
        `${sp}   **Hunt Event Status** ⋮ ${cfg?.hunt_event_active ? `${onIcon} Active` : `${offIcon} Idle`}\n` +
        `${sp}   **Event Tier** ⋮ ${cfg?.hunt_event_tier ? `**${cfg.hunt_event_tier}**` : '*None*'}\n` +
        `${sp}   **Event Channel** ⋮ ${chLabel(cfg?.hunt_event_channel_id)}\n` +
        `${st}   **Starter** ⋮ ${userLabel(cfg?.hunt_event_starter_id)}\n` +
        `${st}   **Test Mode** ⋮ ${cfg?.hunt_event_test ? 'Yes' : 'No'}`,
    };
  }

  if (tab === 'lottery') {
    return {
      subtitle: 'Server Cowoncy Lottery',
      body:
        `${sp}   **Lottery Status** ⋮ ${cfg?.lottery_active ? `${onIcon} Active` : `${offIcon} Stopped`}\n` +
        `${sp}   **Lottery Channel** ⋮ ${chLabel(cfg?.lottery_channel_id)}\n` +
        `${sp}   **Lottery Board Channel** ⋮ ${chLabel(cfg?.lottery_board_channel_id)}\n` +
        `${sp}   **Lottery Entry Role** ⋮ ${roleLabel(cfg?.lottery_role_id)}\n` +
        `${st}   **Minimum Entry** ⋮ ${cfg?.lottery_min_entry ? fmt(cfg.lottery_min_entry) : '*Default (100,000)*'}\n` +
        `${st}   **Manual Pool Addition** ⋮ ${cfg?.lottery_manual ? fmt(cfg.lottery_manual) : '0'}`,
    };
  }

  if (tab === 'boss') {
    const lock = cfg?.boss_lock;
    return {
      subtitle: 'OwO Guild Boss Lock',
      body:
        `${sp}   **Boss Fighting Channel** ⋮ ${chLabel(cfg?.boss_channel_id)}\n` +
        `${sp}   **Boss-Lock Role** ⋮ ${roleLabel(cfg?.boss_role_id)}\n` +
        `${st}   **Lock Status** ⋮ ${lock?.active ? `${onIcon} Locked` : `${offIcon} Unlocked`}\n` +
        `${st}   **Locked By** ⋮ ${lock?.active && lock.activatedBy ? `<@${lock.activatedBy}>` : '*N/A*'}\n` +
        `${st}   **Unlock Timer** ⋮ ${lock?.active && lock.expiresAt ? `<t:${Math.floor(lock.expiresAt / 1000)}:R>` : '*N/A*'}`,
    };
  }

  if (tab === 'vanity') {
    const ignored = Array.isArray(cfg?.vanity_ignored_user_ids) ? cfg.vanity_ignored_user_ids : [];
    return {
      subtitle: 'Server Tag / Vanity Rewards',
      body:
        `${sp}   **Vanity Tag Role** ⋮ ${roleLabel(cfg?.vanity_role_id)}\n` +
        `${st}   **Ignored Users (${ignored.length})** ⋮ ${ignored.length ? ignored.map(id => `<@${id}>`).join(' ') : '*None*'}`,
    };
  }

  if (tab === 'welcome') {
    return {
      subtitle: 'Member Welcome Settings',
      body:
        `${sp}   **Welcome Channel** ⋮ ${chLabel(cfg?.welcome_channel_id)}\n` +
        `${sp}   **Welcome Quick-Ping Role** ⋮ ${roleLabel(cfg?.welcome_ping_role_id)}\n` +
        `${st}   **Welcome Embed Color** ⋮ ${typeof cfg?.welcome_embed_color === 'number' ? `\`${formatHexColor(cfg.welcome_embed_color)}\`` : '*Default*'}`,
    };
  }

  if (tab === 'boost') {
    const members = DB.getAllBoostMembers(guildId);
    const twoBoostCnt = Object.values(members || {}).filter(m => (m?.count || 0) >= 2 || m?.two_boost_credited).length;
    return {
      subtitle: 'Server Booster Perks & Congrats',
      body:
        `${sp}   **Booster Congrats Channel** ⋮ ${chLabel(cfg?.boost_channel_id)}\n` +
        `${sp}   **Booster Perks Panel Channel** ⋮ ${chLabel(cfg?.boost_perks_channel_id)}\n` +
        `${sp}   **Booster Role** ⋮ ${roleLabel(cfg?.boost_role_id)}\n` +
        `${st}   **Tracked 2-Boost Members** ⋮ **${fmt(twoBoostCnt)}**`,
    };
  }

  if (tab === 'moderation') {
    const defaults = cfg?.mod_appeal_defaults || {};
    const appealSummary = ['warn', 'mute', 'ban', 'kick']
      .map(k => `${k}: ${defaults[k] ? `${onIcon} On` : `${offIcon} Off`}`)
      .join(' · ');
    const immuneRoles = Array.isArray(cfg?.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [];
    const adminRoles = getSetupAdminRoleIds(cfg);
    const staffActions = getStaffModActions(cfg);
    const allowedLabels = STAFF_ACTION_ORDER.filter(k => staffActions[k]).map(k => STAFF_ACTION_META[k].label);
    const timerCnt = DB.getAllModTimers().filter(t => t.guild_id === guildId).length;
    return {
      subtitle: 'Moderation, Staff Permissions & Appeals',
      body:
        `${sp}   **System Status** ⋮ ${isModSystemEnabled(cfg) ? `${onIcon} Enabled` : `${offIcon} Disabled (\`/setup moderation\`)`}\n` +
        `${sp}   **Mod / Staff Role** ⋮ ${roleLabel(cfg?.mod_role_id)}\n` +
        `${sp}   **Dike Admin Roles (${adminRoles.length})** ⋮ ${adminRoles.length ? adminRoles.map(id => `<@&${id}>`).join(' ') : '*Administrators only*'}\n` +
        `${sp}   **Staff Allowed Actions** ⋮ ${allowedLabels.length ? allowedLabels.join(' · ') : '*None*'}\n` +
        `${st}   **Immune Roles (${immuneRoles.length})** ⋮ ${immuneRoles.length ? immuneRoles.map(id => `<@&${id}>`).join(' ') : '*None*'}\n` +
        `${st}   **Mute Role** ⋮ ${roleLabel(cfg?.mod_mute_role_id)}\n` +
        `${st}   **Appeal Channel** ⋮ ${chLabel(cfg?.mod_appeal_channel_id)}\n` +
        `${st}   **Appeal Defaults** ⋮ ${appealSummary}\n` +
        `${st}   **Active Mod/Temprole Timers** ⋮ **${fmt(timerCnt)}**`,
    };
  }

  if (tab === 'logs') {
    const logIgnoredRoles = Array.isArray(cfg?.logs_ignored_role_ids) ? cfg.logs_ignored_role_ids : [];
    const logIgnoredUsers = Array.isArray(cfg?.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids : [];
    return {
      subtitle: 'Server Event & Audit Logs',
      body:
        `${sp}   **System Status** ⋮ ${isModSystemEnabled(cfg) ? `${onIcon} Enabled` : `${offIcon} Disabled (\`/setup moderation\`)`}\n` +
        `${sp}   **Actions Log** ⋮ ${chLabel(cfg?.logs_actions_channel_id)}\n` +
        `${sp}   **Messages Log** ⋮ ${chLabel(cfg?.logs_messages_channel_id)}\n` +
        `${sp}   **Roles Log** ⋮ ${chLabel(cfg?.logs_roles_channel_id)}\n` +
        `${sp}   **Server Log** ⋮ ${chLabel(cfg?.logs_server_channel_id)}\n` +
        `${sp}   **Join/Leave Log** ⋮ ${chLabel(cfg?.logs_joins_channel_id)}\n` +
        `${sp}   **Voice Log** ⋮ ${chLabel(cfg?.logs_voice_channel_id)}\n` +
        `${st}   **Ignored Roles (${logIgnoredRoles.length})** ⋮ ${logIgnoredRoles.length ? logIgnoredRoles.map(id => `<@&${id}>`).join(' ') : '*None*'}\n` +
        `${st}   **Ignored Users (${logIgnoredUsers.length})** ⋮ ${logIgnoredUsers.length ? logIgnoredUsers.map(id => `<@${id}>`).join(' ') : '*None*'}`,
    };
  }

  if (tab === 'selfroles') {
    const sr = getSelfRolesConfig(guildId);
    const rrCount = Object.keys(cfg?.reaction_roles || {}).length;
    return {
      subtitle: 'Self-Roles Menu & Reaction Roles',
      body:
        `${sp}   **Self-Roles Channel** ⋮ ${chLabel(sr.channelId)}\n` +
        `${sp}   **Accent Color** ⋮ ${typeof sr.accentColor === 'number' ? `\`${formatHexColor(sr.accentColor)}\`` : '*Theme default*'}\n` +
        `${sp}   **Custom Banner** ⋮ ${sr.bannerUrl ? 'Configured' : '*Default*'}\n` +
        `${st}   **Ping Roles (${sr.pings?.length || 0})** ⋮ ${sr.pings?.length ? sr.pings.map(p => `<@&${p.roleId}>`).join(' ') : '*None*'}\n` +
        `${st}   **Exclusive Roles (${sr.exclusives?.length || 0})** ⋮ ${sr.exclusives?.length ? sr.exclusives.map(e => `<@&${e.roleId}>`).join(' ') : '*None*'}\n` +
        `${st}   **Exclusive Required Roles** ⋮ ${sr.requiredRoleIds?.length ? sr.requiredRoleIds.map(id => `<@&${id}>`).join(' ') : '*Everyone*'}\n` +
        `${st}   **Reaction Role Messages** ⋮ **${rrCount}**`,
    };
  }

  if (tab === 'panels') {
    return {
      subtitle: 'Server Stats Board & Hosted Panels',
      body:
        `${sp}   **Server Stats Board** ⋮ ${chLabel(cfg?.server_stats_channel_id)}${typeof cfg?.server_stats_color === 'number' ? ` (\`${formatHexColor(cfg.server_stats_color)}\`)` : ''}\n` +
        `${st}   **Roadmap Panel** ⋮ ${chLabel(cfg?.panel_roadmap_channel_id)}\n` +
        `${st}   **Role Info Panel** ⋮ ${chLabel(cfg?.panel_roleinfo_channel_id)}\n` +
        `${st}   **Donation Perks Panel** ⋮ ${chLabel(cfg?.panel_donationperks_channel_id)}\n` +
        `${st}   **Rules Panel** ⋮ ${chLabel(cfg?.panel_rules_channel_id)}\n` +
        `${st}   **Hunt Event Panel** ⋮ ${chLabel(cfg?.panel_hunt_channel_id)}\n` +
        `${st}   **Monthly Event Panel** ⋮ ${chLabel(cfg?.panel_monthly_channel_id)}\n` +
        `${st}   **Bump Event Panel** ⋮ ${chLabel(cfg?.panel_bump_channel_id)}\n` +
        `${st}   **Grinder Event Panel** ⋮ ${chLabel(cfg?.panel_grinder_channel_id)}\n` +
        `${st}   **Economy Panel** ⋮ ${chLabel(cfg?.panel_economy_channel_id)}`,
    };
  }

  if (tab === 'theme') {
    const bannerKeys = ['help', 'vouch', 'leaderboard', 'hunt', 'lottery', 'bump', 'praycurse', 'config', 'roles', 'welcome', 'divider'];
    const activeBanners = bannerKeys.filter(k => Boolean(getBanner(cfg, k))).map(k => `\`${k}\``).join(' · ');
    const customBannerSrc = style === 'softwhite'
      ? (cfg?.banners_softwhite || {})
      : style === 'minimal'
        ? (cfg?.banners_minimal || {})
        : (cfg?.banners || {});
    const customBanners = bannerKeys.filter(k => Boolean(customBannerSrc[k])).map(k => `\`${k}\``).join(' · ');
    const emojiOverrides = Object.keys(cfg?.emojis || {});
    return {
      subtitle: 'Theme, Colors, Banners & Custom Emojis',
      body:
        `${sp}   **Embed Style** ⋮ \`${style}\`\n` +
        `${sp}   **Global Embed Color** ⋮ ${typeof cfg?.embed_color === 'number' ? `\`${formatHexColor(cfg.embed_color)}\`` : '*Style Default*'}\n` +
        `${st}   **Active Banners** ⋮ ${activeBanners || '*None*'}\n` +
        `${st}   **Custom Banner Overrides** ⋮ ${customBanners || '*None*'}\n` +
        `${st}   **Emoji Overrides (${emojiOverrides.length})** ⋮ ${emojiOverrides.length ? emojiOverrides.slice(0, 15).map(k => `\`${k}\``).join(' · ') + (emojiOverrides.length > 15 ? ` *+${emojiOverrides.length - 15}*` : '') : '*None*'}`,
    };
  }

  if (tab === 'ignores') {
    const ignored = DB.getIgnoredChannels(guildId);
    const ignoreLines = Object.entries(IGNORE_CATEGORIES).map(([key, meta]) => {
      const ids = ignored[key] || [];
      return `${sp}   **${meta.label}** (\`${key}\`) ⋮ ${ids.length ? ids.map(id => `<#${id}>`).join(', ') : '*Active everywhere*'}`;
    }).join('\n');
    return {
      subtitle: 'Channel Ignores Across All Systems',
      body: ignoreLines,
    };
  }

  // tools
  const stickyChannels = Object.keys(cfg?.stickies || {});
  const templateKeys = Object.keys(cfg?.templates || {});
  const accessEntries = Object.entries(cfg?.command_access || {}).filter(([, r]) => Array.isArray(r) && r.length);
  const ghosts = DB.getGhosts(guildId);
  const ghostText = ghosts.length
    ? ghosts.map(g => `• \`#${g.id}\` <@&${g.role_id}> in <#${g.channel_id}> every **${fmtDuration(g.interval_ms)}**`).join('\n')
    : '*None*';
  return {
    subtitle: 'Stickies, Templates, Ghost Pings & Command Access',
    body:
      `${sp}   **Active Stickies (${stickyChannels.length})** ⋮ ${stickyChannels.length ? stickyChannels.map(id => `<#${id}>`).join(' ') : '*None*'}\n` +
      `${sp}   **Saved Templates (${templateKeys.length})** ⋮ ${templateKeys.length ? templateKeys.slice(0, 15).map(k => `\`${k}\``).join(' · ') + (templateKeys.length > 15 ? ` *+${templateKeys.length - 15}*` : '') : '*None*'}\n` +
      `${sp}   **Role Command Grants (${accessEntries.length})** ⋮ ${accessEntries.length ? accessEntries.map(([k, r]) => `\`${k}\` (${r.map(rid => `<@&${rid}>`).join(', ')})`).join(' · ') : '*None*'}\n\n` +
      `**Ghost Pings (${ghosts.length})**\n${ghostText}`,
  };
}

function buildConfigButtonRows(cfg, activeTab, disabled = false) {
  const minimal = isMinimalStyle(cfg);
  const rows = [];
  for (let i = 0; i < VIEW_CATEGORIES.length; i += 5) {
    const chunk = VIEW_CATEGORIES.slice(i, i + 5);
    const row = new ActionRowBuilder();
    for (const cat of chunk) {
      const btn = new ButtonBuilder()
        .setCustomId(`cfg_tab:${cat.id}`)
        .setLabel(minimal ? cat.label.toLowerCase() : cat.label)
        .setStyle(cat.id === activeTab ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(disabled);
      const em = parseEmojiObject(getEmoji(cfg, cat.emojiKey));
      if (em) {
        try { btn.setEmoji(em); } catch (_) {}
      }
      row.addComponents(btn);
    }
    rows.push(row.toJSON());
  }
  return rows;
}

function formatMinimalConfigBody(body) {
  return String(body || '')
    .split('\n')
    .map(line => line
      .replace(/^<(?:a)?:[a-zA-Z0-9_]+:\d+>\s{2,}/, '')
      .replace(/\*\*([^*]+)\*\*\s*[⋮:]\s*/g, (_, k) => `**${k.toLowerCase()}**  ·  `)
      .replace(/\*Not set\*/g, '*not set*')
      .replace(/\*None yet\*/g, '*none yet*')
      .replace(/\*None\*/g, '*none*')
      .replace(/\*Disabled\*/g, '*disabled*')
      .replace(/\*Default\*/g, '*default*')
      .replace(/\*Everyone\*/g, '*everyone*'))
    .join('\n');
}

function buildConfigPage(guildId, rawTab = 'vouch', disabled = false) {
  const cfg = DB.getConfig(guildId);
  const minimal = isMinimalStyle(cfg);
  const tab = resolveViewTab(rawTab);
  const catMeta = VIEW_CATEGORIES.find(c => c.id === tab) || VIEW_CATEGORIES[0];
  const { subtitle, body } = buildConfigSectionBody(guildId, tab, cfg);
  const bannerUrl = getBanner(cfg, 'config');
  const titleText = spacedTitle(cfg, `${BOT_NAME} Configuration`, 'crown');

  if (minimal) {
    const icon = getEmoji(cfg, catMeta.emojiKey);
    const inner = [
      v2Text(`${icon}   **${BOT_NAME.toLowerCase()} config  ·  ${catMeta.label.toLowerCase()}**\n-# ${subtitle.toLowerCase()}`),
      v2Separator(false, 1),
      v2Text(formatMinimalConfigBody(body)),
      v2Separator(true, 1),
    ];
    for (const rowJson of buildConfigButtonRows(cfg, tab, disabled)) {
      inner.push(rowJson);
    }
    return [v2Container(inner, getEmbedColor(cfg))];
  }

  const inner = [];
  if (bannerUrl) {
    inner.push(v2Media(bannerUrl));
    inner.push(v2Separator(true, 1));
  }
  inner.push(v2Text(`## ${titleText}\n> ${spacedSubtitle(cfg, subtitle)}`));
  inner.push(v2Separator(true, 1));
  inner.push(v2Text(`${body}\n\n${loopDivider(cfg)}\n-# Use /setup view section:<name> or tap any category button below`));
  inner.push(v2Separator(true, 1));
  for (const rowJson of buildConfigButtonRows(cfg, tab, disabled)) {
    inner.push(rowJson);
  }

  return [v2Container(inner, getEmbedColor(cfg))];
}

async function sendConfigView(target, invokerId, guildId, initialTab = 'vouch') {
  let tab = resolveViewTab(initialTab);
  const payload = v2Payload(buildConfigPage(guildId, tab), { allowedMentions: { parse: [] }, guildId });

  let sent;
  if (typeof target.reply === 'function' && typeof target.deferred === 'boolean') {
    sent = await (target.deferred || target.replied ? target.editReply(payload) : target.reply({ ...payload, fetchReply: true })).catch(() => null);
  } else {
    sent = await target.channel.send(payload).catch(() => null);
  }
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 300_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== invokerId) {
      return i.reply({ content: 'Run `/setup view` yourself to browse settings.', ephemeral: true }).catch(() => {});
    }
    if (i.customId.startsWith('cfg_tab:')) {
      tab = resolveViewTab(i.customId.slice('cfg_tab:'.length));
    }
    await i.update(v2Payload(buildConfigPage(guildId, tab), { allowedMentions: { parse: [] }, guildId })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(buildConfigPage(guildId, tab, true), { allowedMentions: { parse: [] }, guildId })).catch(() => {});
  });
}

module.exports = {
  VIEW_CATEGORIES,
  resolveViewTab,
  buildConfigPage,
  sendConfigView,
};
