'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../db');
const { BOT_NAME, IGNORE_CATEGORIES } = require('./constants');
const {
  fmt, fmtDuration, getBanner, getEmoji, getStyleEmoji, getStyle,
  getEmbedColor, formatHexColor, parseEmojiObject,
  spacedTitle, spacedSubtitle, loopDivider,
} = require('./utils');
const { getPayoutChannels } = require('./features/vouch');
const { grindEnabled, grindAlertEnabled, getGrindLogChannel } = require('./features/grinding');
const { getDonationTiers } = require('./features/donations');
const { formatPrivateDuration } = require('./features/privateRewards');
const { getSelfRolesConfig } = require('./features/selfRoles');
const {
  STAFF_ACTION_ORDER, STAFF_ACTION_META, getSetupAdminRoleIds, getStaffModActions,
} = require('./features/moderation');
const {
  ActionRowBuilder, StringSelectMenuBuilder,
  v2Panel, v2Payload,
} = require('./v2');

function chLabel(id)   { return id ? `<#${id}>` : ''; }
function roleLabel(id) { return id ? `<@&${id}>` : ''; }
function userLabel(id) { return id ? `<@${id}>` : ''; }

const VIEW_CATEGORIES = [
  { id: 'vouch_bump',    label: 'Vouch, Bump & VC',          emojiKey: 'seal',      summary: 'Payouts, vouch logs, bump & voice' },
  { id: 'owo_grind',     label: 'OwO & Grinding',            emojiKey: 'milestone', summary: 'OwO milestones, weekly roles & grind alerts' },
  { id: 'donations',     label: 'Donations & Private',       emojiKey: 'coin',      summary: 'Single donation channel, tiers & timed perks' },
  { id: 'events_boss',   label: 'Events, Boss & Welcome',    emojiKey: 'sword',     summary: 'Boss-Lock, Vanity, P/C, Hunt, Lottery, Ghost & Welcome' },
  { id: 'moderation',    label: 'Moderation & Logs',         emojiKey: 'modHammer', summary: 'Mod/immune/mute roles, appeals & log channels' },
  { id: 'theme_banners', label: 'Theme, Banners & Emojis',   emojiKey: 'sparkle',   summary: 'Style, embed colors, banners & custom emoji slots' },
  { id: 'ignores',       label: 'Self-Roles, Stickies & Ignores', emojiKey: 'ribbonW', summary: 'Self-roles, sticky messages & channel ignores' },
];

function buildConfigPage(guildId, tab = 'vouch_bump', disabled = false) {
  const cfg            = DB.getConfig(guildId);
  const payoutChannels = getPayoutChannels(guildId, cfg);
  const ignored        = DB.getIgnoredChannels(guildId);

  const onIcon  = getEmoji(cfg, 'vouched');
  const offIcon = getEmoji(cfg, 'cross');
  const sp      = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st      = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const style   = getStyle(cfg);

  let subtitle = '';
  let body     = '';

  if (tab === 'vouch_bump') {
    subtitle = spacedSubtitle(cfg, 'Vouch, Bump & Voice');
    const earnSummary = DB.getGuildEarningsSummary(guildId);
    body =
      `${sp}   **Payouts** ⋮ ${payoutChannels.length ? payoutChannels.map(id => `<#${id}>`).join(' ') : ''}\n` +
      `${sp}   **Tracked Earnings** ⋮ ${earnSummary.count ? `${fmt(earnSummary.totalPaid)} (${earnSummary.count} payouts · ${earnSummary.playerCount} players)` : ''}\n` +
      `${sp}   **Vouch Channel** ⋮ ${chLabel(cfg?.vouch_channel_id)}\n` +
      `${sp}   **Vouch Logs** ⋮ ${chLabel(cfg?.log_channel_id)}\n` +
      `${sp}   **Staff Role** ⋮ ${roleLabel(cfg?.staff_role_id)}\n` +
      `${sp}   **Reward Ban Role** ⋮ ${roleLabel(cfg?.ban_role_id)}\n` +
      `${sp}   **Reward Ban Duration** ⋮ ${cfg?.ban_duration_ms ? fmtDuration(cfg.ban_duration_ms) : ''}\n\n` +
      `${loopDivider(cfg)}\n\n` +
      `${st}   **Bump Channel** ⋮ ${chLabel(cfg?.bump_channel_id)}\n` +
      `${st}   **Bump Role** ⋮ ${roleLabel(cfg?.bump_role_id)}\n` +
      `${st}   **Bump Board** ⋮ ${chLabel(cfg?.bump_board_channel_id)}\n` +
      `${st}   **Bump Board Msg** ⋮ ${cfg?.bump_board_message_id ? `Posted (\`${cfg.bump_board_message_id}\`)` : ''}\n` +
      `${st}   **Persistent VC** ⋮ ${chLabel(cfg?.vc_channel_id)}`;
  } else if (tab === 'owo_grind') {
    subtitle = spacedSubtitle(cfg, 'OwO Tracking & Grinding');
    body =
      `${sp}   **Scope** ⋮ All channels *(unless ignored)*\n` +
      `${sp}   **OwO Board** ⋮ ${chLabel(cfg?.owolb_channel_id)}\n` +
      `${sp}   **Daily 50 Role** ⋮ ${roleLabel(cfg?.daily50_role_id)}\n` +
      `${sp}   **Daily 100 Role** ⋮ ${roleLabel(cfg?.daily100_role_id)}\n` +
      `${sp}   **Daily 500 Role** ⋮ ${roleLabel(cfg?.daily500_role_id)}\n` +
      `${sp}   **Top Grinder** ⋮ ${roleLabel(cfg?.topg_role_id)}\n` +
      `${sp}   **Weekly 500+ Role** ⋮ ${roleLabel(cfg?.owoweekly_role_id)}\n` +
      `${sp}   **Weekly Duration** ⋮ ${cfg?.owoweekly_duration_ms ? fmtDuration(cfg.owoweekly_duration_ms) : ''}\n` +
      `${sp}   **Weekly Logs** ⋮ ${chLabel(cfg?.owoweekly_log_channel_id)}\n` +
      `${sp}   **Announcements** ⋮ ${chLabel(cfg?.announce_channel_id)}\n\n` +
      `${loopDivider(cfg)}\n\n` +
      `${st}   **Grind Tracking** ⋮ ${grindEnabled(guildId) ? `${onIcon} On` : `${offIcon} Off`}\n` +
      `${st}   **Grind Alerts (10m/15m/20m)** ⋮ ${grindAlertEnabled(guildId) ? `${onIcon} On` : `${offIcon} Off`}\n` +
      `${st}   **Alert Channel** ⋮ ${chLabel(cfg?.grind_alert_channel_id)}\n` +
      `${st}   **Grinder Log** ⋮ ${chLabel(getGrindLogChannel(guildId))}\n` +
      `${st}   **Verified Grind Tracking** ⋮ ${cfg?.verified_grind_enabled === false ? `${offIcon} Off` : `${onIcon} On`}\n` +
      `${st}   **Verified Channels (${cfg?.verified_grind_channel_ids?.length || 0})** ⋮ ${cfg?.verified_grind_channel_ids?.length ? cfg.verified_grind_channel_ids.map(id => `<#${id}>`).join(' ') : ''}\n` +
      `${st}   **Verified Categories (${cfg?.verified_grind_category_ids?.length || 0})** ⋮ ${cfg?.verified_grind_category_ids?.length ? cfg.verified_grind_category_ids.map(id => `<#${id}>`).join(' ') : ''}`;
  } else if (tab === 'donations') {
    subtitle = spacedSubtitle(cfg, 'Donations & Private Rewards');
    const tiers = getDonationTiers(cfg);
    const tierText = tiers.length
      ? tiers.map(t => `${roleLabel(t.roleId)} (${fmt(t.threshold)})`).join(' · ')
      : '';
    const prv = DB.getPrivateSettings(guildId);
    const prvRules = Object.entries(prv.rewards || {});
    const prvText = prvRules.length
      ? prvRules.map(([rid, rw]) =>
          `${roleLabel(rid)}: ${Object.entries(rw).map(([k, ms]) => `${k} ${formatPrivateDuration(ms)}`).join(', ')}`
        ).join('\n› ')
      : '';

    body =
      `${sp}   **Tracking** ⋮ ${cfg?.donation_enabled === false ? `${offIcon} Paused` : `${onIcon} Active`}\n` +
      `${sp}   **Donation Channel** ⋮ ${chLabel(cfg?.donation_channel_id)}\n` +
      `${sp}   **Recipient** ⋮ ${userLabel(cfg?.donation_recipient_id)}\n` +
      `${sp}   **Donation Log** ⋮ ${chLabel(cfg?.donation_log_channel_id)}\n` +
      `${sp}   **Donation LB** ⋮ ${chLabel(cfg?.donation_lb_channel_id)}\n` +
      `${sp}   **Donation LB Msg** ⋮ ${cfg?.donation_lb_message_id ? `Posted (\`${cfg.donation_lb_message_id}\`)` : ''}\n` +
      `${sp}   **Tiers (${tiers.length})** ⋮ ${tierText}\n\n` +
      `${loopDivider(cfg)}\n\n` +
      `${st}   **Private Category** ⋮ ${chLabel(prv.categoryId)}\n` +
      `${st}   **Role Anchor** ⋮ ${roleLabel(prv.positionRoleId)}\n` +
      `${st}   **Private Log** ⋮ ${chLabel(prv.logId)}\n` +
      `${st}   **Notice Channel** ⋮ ${chLabel(prv.noticeChannelId)}\n` +
      `${st}   **Private Rules (${prvRules.length})** ⋮ ${prvText ? `\n› ${prvText}` : ''}`;
  } else if (tab === 'events_boss' || tab === 'events_theme') {
    subtitle = spacedSubtitle(cfg, 'Events, Boss-Lock, Vanity & Welcome');
    const ghosts = DB.getGhosts(guildId);
    const ghostText = ghosts.length
      ? ghosts.map(g => `\`#${g.id}\` <@&${g.role_id}> in <#${g.channel_id}> every **${fmtDuration(g.interval_ms)}**`).join('\n› ')
      : '';
    const bossStatus = cfg?.boss_lock?.active
      ? `Locked (Server-wide · by <@${cfg.boss_lock.activatedBy}>)`
      : '';

    const vanityIgnored = Array.isArray(cfg?.vanity_ignored_user_ids) ? cfg.vanity_ignored_user_ids : [];

    body =
      `${sp}   **Boss Fighting Channel** ⋮ ${chLabel(cfg?.boss_channel_id)}\n` +
      `${sp}   **Boss-Lock Role** ⋮ ${roleLabel(cfg?.boss_role_id)}\n` +
      `${sp}   **Boss-Lock Status** ⋮ ${bossStatus}\n` +
      `${sp}   **Vanity Tag Role** ⋮ ${roleLabel(cfg?.vanity_role_id)}\n` +
      `${sp}   **Vanity Ignored Users (${vanityIgnored.length})** ⋮ ${vanityIgnored.length ? vanityIgnored.map(id => `<@${id}>`).join(' ') : ''}\n` +
      `${sp}   **Welcome Channel** ⋮ ${chLabel(cfg?.welcome_channel_id)}\n` +
      `${sp}   **Welcome Ping Role** ⋮ ${roleLabel(cfg?.welcome_ping_role_id)}\n` +
      `${sp}   **Welcome Color** ⋮ ${typeof cfg?.welcome_embed_color === 'number' ? `\`${formatHexColor(cfg.welcome_embed_color)}\`` : ''}\n` +
      `${sp}   **Booster Congrats** ⋮ ${chLabel(cfg?.boost_channel_id)}\n` +
      `${sp}   **Booster Perks Ch** ⋮ ${chLabel(cfg?.boost_perks_channel_id)}\n` +
      `${sp}   **Booster Role** ⋮ ${roleLabel(cfg?.boost_role_id)}\n` +
      `${sp}   **Server Stats Board** ⋮ ${chLabel(cfg?.server_stats_channel_id)}${typeof cfg?.server_stats_color === 'number' ? ` (\`${formatHexColor(cfg.server_stats_color)}\`)` : ''}\n\n` +
      `${loopDivider(cfg)}\n\n` +
      `${st}   **P/C Channel** ⋮ ${chLabel(cfg?.pc_channel_id)}\n` +
      `${st}   **P/C Payout** ⋮ ${chLabel(cfg?.pc_payout_channel_id)}\n` +
      `${st}   **P/C Rate** ⋮ ${cfg?.pc_rate ? fmt(cfg.pc_rate) : ''}\n` +
      `${st}   **Active P/C** ⋮ ${cfg?.pc_event_target_id ? `${cfg.pc_event_type} on <@${cfg.pc_event_target_id}> (${cfg.pc_event_goal})` : ''}\n` +
      `${st}   **Hunt Event** ⋮ ${cfg?.hunt_event_active ? `${cfg.hunt_event_tier} in <#${cfg.hunt_event_channel_id}>` : ''}\n` +
      `${st}   **Lottery Channel** ⋮ ${chLabel(cfg?.lottery_channel_id)}\n` +
      `${st}   **Lottery Board** ⋮ ${chLabel(cfg?.lottery_board_channel_id)}\n` +
      `${st}   **Lottery Role** ⋮ ${roleLabel(cfg?.lottery_role_id)}\n` +
      `${st}   **Lottery Min Entry** ⋮ ${cfg?.lottery_min_entry ? fmt(cfg.lottery_min_entry) : ''}\n` +
      `${st}   **Lottery Status** ⋮ ${cfg?.lottery_active ? 'Active' : ''}\n` +
      `${st}   **Giveaway Log** ⋮ ${chLabel(cfg?.gwy_log_channel_id)}\n` +
      `${st}   **Giveaway Claim** ⋮ ${chLabel(cfg?.gwy_claim_channel_id || cfg?.giveaway_claim_channel_id)}\n` +
      `${st}   **Ghost Pings (${ghosts.length})** ⋮ ${ghostText ? `\n› ${ghostText}` : ''}`;
  } else if (tab === 'moderation') {
    subtitle = spacedSubtitle(cfg, 'Moderation, Appeals & Logging');
    const defaults = cfg?.mod_appeal_defaults || {};
    const appealSummary = ['warn', 'mute', 'ban']
      .map(k => `${k}: ${defaults[k] ? `${onIcon} On` : `${offIcon} Off`}`)
      .join(' · ');
    const immuneRoles = Array.isArray(cfg?.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [];
    const adminRoles = getSetupAdminRoleIds(cfg);
    const staffActions = getStaffModActions(cfg);
    const allowedStaffLabels = STAFF_ACTION_ORDER.filter(k => staffActions[k]).map(k => STAFF_ACTION_META[k].label);
    const logIgnoredRoles = Array.isArray(cfg?.logs_ignored_role_ids) ? cfg.logs_ignored_role_ids : [];
    const logIgnoredUsers = Array.isArray(cfg?.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids : [];

    body =
      `${sp}   **Staff / Mod Role** ⋮ ${roleLabel(cfg?.mod_role_id)}\n` +
      `${sp}   **Dike Admin Roles (${adminRoles.length})** ⋮ ${adminRoles.length ? adminRoles.map(id => `<@&${id}>`).join(' ') : ''}\n` +
      `${sp}   **Staff Allowed Actions** ⋮ ${allowedStaffLabels.length ? allowedStaffLabels.join(' · ') : '*None*'}\n` +
      `${sp}   **Immune Roles (${immuneRoles.length})** ⋮ ${immuneRoles.length ? immuneRoles.map(id => `<@&${id}>`).join(' ') : ''}\n` +
      `${sp}   **Mute Role** ⋮ ${roleLabel(cfg?.mod_mute_role_id)}\n` +
      `${sp}   **Appeal Channel** ⋮ ${chLabel(cfg?.mod_appeal_channel_id)}\n` +
      `${sp}   **Appeal Defaults** ⋮ ${appealSummary}\n\n` +
      `${loopDivider(cfg)}\n\n` +
      `${st}   **Actions Log** ⋮ ${chLabel(cfg?.logs_actions_channel_id)}\n` +
      `${st}   **Messages Log** ⋮ ${chLabel(cfg?.logs_messages_channel_id)}\n` +
      `${st}   **Roles Log** ⋮ ${chLabel(cfg?.logs_roles_channel_id)}\n` +
      `${st}   **Server Log** ⋮ ${chLabel(cfg?.logs_server_channel_id)}\n` +
      `${st}   **Join/Leave Log** ⋮ ${chLabel(cfg?.logs_joins_channel_id)}\n` +
      `${st}   **Voice Log** ⋮ ${chLabel(cfg?.logs_voice_channel_id)}\n` +
      `${st}   **Log Ignored Roles (${logIgnoredRoles.length})** ⋮ ${logIgnoredRoles.length ? logIgnoredRoles.map(id => `<@&${id}>`).join(' ') : ''}\n` +
      `${st}   **Log Ignored Users (${logIgnoredUsers.length})** ⋮ ${logIgnoredUsers.length ? logIgnoredUsers.map(id => `<@${id}>`).join(' ') : ''}`;
  } else if (tab === 'theme_banners') {
    subtitle = spacedSubtitle(cfg, 'Theme, Banners & Custom Emojis');
    const bannerKeys = ['help', 'vouch', 'leaderboard', 'hunt', 'lottery', 'bump', 'praycurse', 'config', 'roles', 'welcome', 'divider'];
    const activeBanners = bannerKeys.filter(k => Boolean(getBanner(cfg, k))).map(k => `\`${k}\``).join(' · ');
    const customBannerSrc = style === 'softwhite' ? (cfg?.banners_softwhite || {}) : (cfg?.banners || {});
    const customBanners = bannerKeys.filter(k => Boolean(customBannerSrc[k])).map(k => `\`${k}\``).join(' · ');
    const emojiOverrides = Object.keys(cfg?.emojis || {});

    body =
      `${sp}   **Embed Style** ⋮ \`${style}\`\n` +
      `${sp}   **Global Embed Color** ⋮ ${typeof cfg?.embed_color === 'number' ? `\`${formatHexColor(cfg.embed_color)}\`` : ''}\n` +
      `${sp}   **Welcome Color** ⋮ ${typeof cfg?.welcome_embed_color === 'number' ? `\`${formatHexColor(cfg.welcome_embed_color)}\`` : ''}\n\n` +
      `${loopDivider(cfg)}\n\n` +
      `${st}   **Active Banners** ⋮ ${activeBanners}\n` +
      `${st}   **Custom Banner Overrides** ⋮ ${customBanners}\n` +
      `${st}   **Custom Emoji Overrides (${emojiOverrides.length})** ⋮ ${emojiOverrides.length ? emojiOverrides.slice(0, 15).map(k => `\`${k}\``).join(' · ') + (emojiOverrides.length > 15 ? ` *+${emojiOverrides.length - 15}*` : '') : ''}`;
  } else {
    subtitle = spacedSubtitle(cfg, 'Self-Roles, Stickies & Channel Ignores');
    const sr = getSelfRolesConfig(guildId);
    const stickyChannels = Object.keys(cfg?.stickies || {});
    const templateKeys = Object.keys(cfg?.templates || {});
    const rrCount = Object.keys(cfg?.reaction_roles || {}).length;
    const accessEntries = Object.entries(cfg?.command_access || {}).filter(([, r]) => Array.isArray(r) && r.length);
    const ignoreLines = Object.entries(IGNORE_CATEGORIES).map(([key, meta]) => {
      const ids = ignored[key] || [];
      return `${sp}   **${meta.label}** (\`${key}\`) ⋮ ${ids.length ? ids.map(id => `<#${id}>`).join(', ') : ''}`;
    }).join('\n');

    body =
      `${st}   **Leveling Status** ⋮ ${cfg?.level_enabled === false ? `${offIcon} Paused` : `${onIcon} Active`}${cfg?.level_channel_id ? ` · Announce: <#${cfg.level_channel_id}>` : ''}${cfg?.level5_role_id ? ` · Lv.5: <@&${cfg.level5_role_id}>` : ''}${cfg?.level_ignored_users?.length ? ` · Ignored: ${cfg.level_ignored_users.length}` : ''}\n` +
      `${st}   **Self-Roles Channel** ⋮ ${chLabel(sr.channelId)}\n` +
      `${st}   **Self-Roles Color** ⋮ ${typeof sr.accentColor === 'number' ? `\`${formatHexColor(sr.accentColor)}\`` : ''}\n` +
      `${st}   **Self-Roles Banner** ⋮ ${sr.bannerUrl ? 'Configured' : ''}\n` +
      `${st}   **Ping Roles (${sr.pings?.length || 0})** ⋮ ${sr.pings?.length ? sr.pings.map(p => `<@&${p.roleId}>`).join(' ') : ''}\n` +
      `${st}   **Exclusive Roles (${sr.exclusives?.length || 0})** ⋮ ${sr.exclusives?.length ? sr.exclusives.map(e => `<@&${e.roleId}>`).join(' ') : ''}\n` +
      `${st}   **Exclusive Allowed Roles** ⋮ ${sr.requiredRoleIds?.length ? sr.requiredRoleIds.map(id => `<@&${id}>`).join(' ') : ''}\n` +
      `${st}   **Reaction Role Messages** ⋮ \`${rrCount}\`\n` +
      `${st}   **Roadmap Panel** ⋮ ${chLabel(cfg?.panel_roadmap_channel_id)}\n` +
      `${st}   **Role Info Panel** ⋮ ${chLabel(cfg?.panel_roleinfo_channel_id)}\n` +
      `${st}   **Donation Perks Panel** ⋮ ${chLabel(cfg?.panel_donationperks_channel_id)}\n` +
      `${st}   **Rules Panel** ⋮ ${chLabel(cfg?.panel_rules_channel_id)}\n` +
      `${st}   **Hunt Event Panel** ⋮ ${chLabel(cfg?.panel_hunt_channel_id)}\n` +
      `${st}   **Monthly Event Panel** ⋮ ${chLabel(cfg?.panel_monthly_channel_id)}\n` +
      `${st}   **Bump Event Panel** ⋮ ${chLabel(cfg?.panel_bump_channel_id)}\n` +
      `${st}   **Grinder Event Panel** ⋮ ${chLabel(cfg?.panel_grinder_channel_id)}\n` +
      `${st}   **Economy Panel** ⋮ ${chLabel(cfg?.panel_economy_channel_id)}\n` +
      `${st}   **Active Stickies (${stickyChannels.length})** ⋮ ${stickyChannels.length ? stickyChannels.map(id => `<#${id}>`).join(' ') : ''}\n` +
      `${st}   **Saved Templates (${templateKeys.length})** ⋮ ${templateKeys.length ? templateKeys.slice(0, 15).map(k => `\`${k}\``).join(' · ') + (templateKeys.length > 15 ? ` *+${templateKeys.length - 15}*` : '') : ''}\n` +
      `${st}   **Role Command Grants (${accessEntries.length})** ⋮ ${accessEntries.length ? accessEntries.map(([k, r]) => `\`${k}\` (${r.length})`).join(' · ') : ''}\n\n` +
      `${loopDivider(cfg)}\n\n` +
      ignoreLines;
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId('cfg_select')
    .setPlaceholder('Choose configuration section')
    .setDisabled(disabled)
    .addOptions(VIEW_CATEGORIES.map(c => {
      const em = parseEmojiObject(getEmoji(cfg, c.emojiKey));
      return {
        label: c.label,
        value: c.id,
        description: c.summary,
        ...(em ? { emoji: em } : {}),
        default: c.id === tab,
      };
    }));

  return v2Panel({
    title: spacedTitle(cfg, `${BOT_NAME} Configuration`, 'crown'),
    subtitle,
    bannerUrl: getBanner(cfg, 'config'),
    dividerUrl: getBanner(cfg, 'divider'),
    body,
    footer: 'Use /setup, /donate, /private, /roles, or /ignore to change settings',
    innerRows: [new ActionRowBuilder().addComponents(select)],
    accentColor: getEmbedColor(cfg),
  });
}

async function sendConfigView(target, invokerId, guildId, initialTab = 'vouch_bump') {
  let tab = VIEW_CATEGORIES.some(c => c.id === initialTab) ? initialTab : 'vouch_bump';
  const payload = v2Payload(buildConfigPage(guildId, tab), { allowedMentions: { parse: [] } });

  let sent;
  if (typeof target.reply === 'function' && typeof target.deferred === 'boolean') {
    sent = await (target.deferred || target.replied ? target.editReply(payload) : target.reply({ ...payload, fetchReply: true })).catch(() => null);
  } else {
    sent = await target.channel.send(payload).catch(() => null);
  }
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.StringSelect, time: 180_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== invokerId) {
      return i.reply({ content: 'Run `/setup view` yourself to browse settings.', ephemeral: true }).catch(() => {});
    }
    tab = i.values[0] || 'vouch_bump';
    await i.update(v2Payload(buildConfigPage(guildId, tab), { allowedMentions: { parse: [] } })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(buildConfigPage(guildId, tab, true), { allowedMentions: { parse: [] } })).catch(() => {});
  });
}

module.exports = {
  VIEW_CATEGORIES,
  buildConfigPage,
  sendConfigView,
};
