'use strict';

const DB = require('../../db');
const { COLOR_WEEKLY } = require('../constants');
const {
  getEmoji, getStyleEmoji, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const { v2Panel, sendV2, v2Payload } = require('../v2');
const { getSelfRolesConfig } = require('./selfRoles');

const DONOR_INFO_TIERS = [
  { roleId: '1523985179272548433', emojiKey: 'tierCommon',    amount: '100K' },
  { roleId: '1523985188638425158', emojiKey: 'tierUncommon',  amount: '250K' },
  { roleId: '1523985189670490132', emojiKey: 'tierRare',      amount: '500K' },
  { roleId: '1523985916950089738', emojiKey: 'tierMytic',     amount: '1M' },
  { roleId: '1523986048537989240', emojiKey: 'tierLegend',    amount: '2.5M' },
  { roleId: '1523986049481703494', emojiKey: 'tierGem',       amount: '5M' },
  { roleId: '1523987614213079091', emojiKey: 'tierFabled',    amount: '10M' },
  { roleId: '1562040494299684954', emojiKey: 'tierBot',       amount: '15M' },
  { roleId: '1541000927253631087', emojiKey: 'tierHidden',    amount: '30M' },
  { roleId: '1541001000712806471', emojiKey: 'tierDistorted', amount: '50M' },
];

function buildRoadmapComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const yey   = getEmoji(cfg, 'yey');
  const blove = getEmoji(cfg, 'blove');
  const noted = getEmoji(cfg, 'noted');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st    = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const gw    = getEmoji(cfg, 'giveaway');
  const tk    = getEmoji(cfg, 'ticket');
  const ub    = getEmoji(cfg, 'utilityBoosting');
  const coin  = getEmoji(cfg, 'cowoncy');
  const lotto = getStyleEmoji(cfg, 'lotto', 'softBowPearl');
  const pc    = getStyleEmoji(cfg, 'pcevent', 'softHeartLace');
  const sr    = getSelfRolesConfig(guild.id);
  const selfRolesCh = sr?.channelId ? `<#${sr.channelId}>` : '<#1518993593925107712>';
  const perksCh = cfg?.boost_perks_channel_id ? `<#${cfg.boost_perks_channel_id}>` : '<#1570934687264809110>';

  const generalBody =
    `${noted}   ***General Information***\n\n` +
    `• <#1518264063291817984>  ⋮  All general server rules and guidelines.\n` +
    `• ${selfRolesCh}  ⋮  Pick ping & gradient roles, or customize them anytime in **` + '`/profile`' + `** (**\`-p\`**) → **Settings** & **Perk**.\n` +
    `• <#1532818692847571035>  ⋮  Chat in your preferred language.\n` +
    `• <#1521930203981676704>  ⋮  Find teammates for OwO streaks and breakers.\n` +
    `• ${gw} <#1518257605401641060> · <#1518291954528555178> · <#1537158841282596874>  ⋮  All server giveaways.\n` +
    `• <#1521930164597035088>  ⋮  Ask server or bot questions *(or run **` + '`/help`' + `** & **` + '`-owo`' + `**)*.\n` +
    `• ${tk} <#1518260962711572480>  ⋮  Open a ticket for claims, hosting, assistance, or reports.`;

  const eventsBody =
    `${yey}   ***Events, Rewards & Perks***\n\n` +
    `• <#1518257583088078849>  ⋮  Temporary server event announcements.\n` +
    `• <#1557389256341856296>  ⋮  Grinder events · check stats with **` + '`-s`' + `**, **` + '`-lb`' + `**, & **` + '`/level`' + `** (**\`-lvl\`**).\n` +
    `• <#1527234571492524082>  ⋮  Send daily cookies to earn daily cash rewards.\n` +
    `• <#1518628251482980485>  ⋮  Rewards for special pets caught on the server.\n` +
    `• <#1557279811209138256>  ⋮  Monthly event drops & special pet rewards.\n` +
    `• ${pc} <#1557081906141470761>  ⋮  Pray/Curse events *(track **` + '`-ps`' + `**, claim in **` + '`-mail`' + `**)*.\n` +
    `• ${ub} ${perksCh}  ⋮  Booster perks *(2 boosts unlock custom channel/role in **` + '`-mail`' + `**)*.\n` +
    `• ${coin} <#1522489183246090271>  ⋮  Cowoncy donator tiers & perks (**\`-donate me\`**, **\`-donatelb\`**, **\`-private me\`**).\n` +
    `• ${lotto} <#1547939836608905296>  ⋮  Lottery updates & prize pool (**\`-prizepool\`**).\n\n` +
    `${sp}   **Quick Tip** ⋮ Check **` + '`-vouch`' + `** for payout vouches & **` + '`/earnings`' + `** for your total payouts.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, `${guild.name} Roadmap`, 'yey'),
    subtitle: spacedSubtitle(cfg, 'Important channels & everything Dike offers'),
    sections: [generalBody, eventsBody],
    footer: `${blove} What are you waiting for? Go explore ${guild.name}!`,
    accentColor: getEmbedColor(cfg),
  });
}

function buildRoleInfoComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const yey   = getEmoji(cfg, 'yey');
  const blove = getEmoji(cfg, 'blove');
  const noted = getEmoji(cfg, 'noted');
  const cr    = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st    = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const ub    = getEmoji(cfg, 'utilityBoosting');
  const heart = getStyleEmoji(cfg, 'rose', 'softHeartPearl');
  const ms    = getStyleEmoji(cfg, 'milestone', 'softBunnyLove');
  const coin  = getEmoji(cfg, 'cowoncy');
  const sr    = getSelfRolesConfig(guild.id);
  const selfRolesCh = sr?.channelId ? `<#${sr.channelId}>` : '<#1518993593925107712>';

  const modSection =
    `${cr}   ***Moderation Team***\n` +
    `-# ${cr} <@&1518302187975999509>  ⋮  *Creator of the server*\n` +
    `-# ${sp} <@&1555290554575880222>  ⋮  *Partner sharing server ownership*\n` +
    `-# ${sp} <@&1518306992492511334>  ⋮  *Server Administrators*\n` +
    `-# ${sp} <@&1561062637553451038>  ⋮  *Server Moderators*\n` +
    `-# ${blove} <@&1561062626073518230>  ⋮  *Staff under trial period*\n\n` +
    `${noted}   ***Helper Roles***\n` +
    `-# ${st} <@&1525143049355788430>  ⋮  *Manages server events*\n` +
    `-# ${st} <@&1541142488159625356>  ⋮  *Assists with quests*\n` +
    `-# ${st} <@&1518909880377806928>  ⋮  *Helps with OwO questions*`;

  const earnSection =
    `${yey}   ***Special & Earnable Roles***\n` +
    `-# ${blove} <@&1524093200359493755>  ⋮  *VIP / Special Members*\n` +
    `-# ${ub} <@&1523966885333438464>  ⋮  *Server Boosters (2 boosts = Custom Channel/Role via \`-mail\`)*\n` +
    `-# ${heart} <@&1551215513454121111>  ⋮  *Server Tag Users (auto-granted when equipped)*\n` +
    `-# ${ms} <@&1541784169540227102>  ⋮  *Top 3 on OwO daily LB (500+ OwOs) at daily reset · \`-lb\`*` +
    (cfg?.level5_role_id ? `\n-# ${sp} <@&${cfg.level5_role_id}>  ⋮  *Unlocked silently at **Level 5** (\`/level\`)*` : '') +
    `\n-# ${sp}   *Ping & Booster/Donator gradient roles can be toggled in **` + '`/profile`' + `** (**\`-p\`**) or ${selfRolesCh}*`;

  const donorLines = DONOR_INFO_TIERS.map(t =>
    `-# ${getEmoji(cfg, t.emojiKey)} <@&${t.roleId}>  ⋮  **${t.amount}** ${coin}`
  ).join('\n');

  const donorSection =
    `${coin}   ***Donor Roles*** *(\`-donate me\` · \`-private me\`)*\n` +
    `${donorLines}\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Server Roles Info', 'noted'),
    subtitle: spacedSubtitle(cfg, `${guild.name} • Roles, Perks & Progression`),
    sections: [modSection, earnSection, donorSection],
    footer: `Check your roles & progress anytime with /profile (-p), /level (-lvl), or -donate me`,
    accentColor: typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY,
  });
}

async function postOrRefreshStaticPanel(guild, type, targetChannel = null) {
  const cfg = DB.getConfig(guild.id);
  const isRoadmap = type === 'roadmap';
  const chField = isRoadmap ? 'panel_roadmap_channel_id' : 'panel_roleinfo_channel_id';
  const msgField = isRoadmap ? 'panel_roadmap_message_id' : 'panel_roleinfo_message_id';
  const components = isRoadmap ? buildRoadmapComponents(guild, cfg) : buildRoleInfoComponents(guild, cfg);

  if (targetChannel) {
    const sent = await sendV2(targetChannel, components, { allowedMentions: { parse: [] }, guildId: guild.id });
    if (!sent) return { action: 'failed' };
    DB.setConfigField(guild.id, chField, targetChannel.id);
    DB.setConfigField(guild.id, msgField, sent.id);
    return { action: 'posted', channelId: targetChannel.id, messageId: sent.id };
  }

  const channelId = cfg?.[chField];
  const messageId = cfg?.[msgField];
  if (!channelId || !messageId) return { action: 'none' };

  const ch = guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  if (!ch?.isTextBased?.()) return { action: 'missing_channel' };

  const msg = await ch.messages.fetch(messageId).catch(() => null);
  if (!msg) return { action: 'missing_message' };

  await msg.edit(v2Payload(components, { allowedMentions: { parse: [] }, guildId: guild.id })).catch(() => null);
  return { action: 'updated', channelId: ch.id, messageId: msg.id };
}

module.exports = {
  buildRoadmapComponents,
  buildRoleInfoComponents,
  postOrRefreshStaticPanel,
};
