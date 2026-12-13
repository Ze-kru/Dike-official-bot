'use strict';

const DB = require('../../db');
const { OWNER_ID, COLOR_WEEKLY, ECON_RARITY_ORDER, ECON_RARITY_META, ECON_ACTIVITY_ORDER } = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider, parseEmojiObject,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Section, sendV2, replyV2, v2Payload,
} = require('../v2');

const GRINDER_BANNER_URL = 'https://i.postimg.cc/g2nNVSp8/1022950502869502373.jpg';

function makePanelButton({ style, label, customId = null, url = null, emojiStr = null }) {
  const btn = new ButtonBuilder().setStyle(style).setLabel(label);
  if (customId) btn.setCustomId(customId);
  if (url) btn.setURL(url);
  if (emojiStr) {
    const emojiObj = parseEmojiObject(emojiStr);
    if (emojiObj) btn.setEmoji(emojiObj);
  }
  return btn;
}
const { getSelfRolesConfig } = require('./selfRoles');
const { getEconConfig, saveEconConfig } = require('./economy');
const {
  DEFAULT_DONATION_TIERS, formatCompactCowoncy, getDonationTiers, getDonationRecipientId,
} = require('./donations');
const {
  hasPrivateTime, isPermanentMs, formatPrivateDuration,
} = require('./privateRewards');

function resolvePanelTiers(guild, cfg) {
  const configured = getDonationTiers(cfg);
  if (configured.length || Array.isArray(cfg?.donation_tiers)) {
    const settings = DB.getPrivateSettings(guild.id);
    return configured.map(t => ({
      ...t,
      channelMs: settings.rewards?.[t.roleId]?.channel || 0,
      roleMs: settings.rewards?.[t.roleId]?.role || 0,
    }));
  }
  return DEFAULT_DONATION_TIERS.map(t => ({ ...t }));
}

function formatTierTimeSummary(chMs, rlMs) {
  const hasCh = hasPrivateTime(chMs);
  const hasRl = hasPrivateTime(rlMs);
  if (!hasCh && !hasRl) return '';
  if (hasCh && hasRl && Number(chMs) === Number(rlMs)) {
    return isPermanentMs(chMs)
      ? 'Permanent Private Channel & Custom Role'
      : `+${formatPrivateDuration(chMs)} Private Channel & Custom Role`;
  }
  const bits = [];
  if (hasCh) bits.push(isPermanentMs(chMs) ? 'Permanent Private Channel' : `+${formatPrivateDuration(chMs)} Private Channel`);
  if (hasRl) bits.push(isPermanentMs(rlMs) ? 'Permanent Custom Role' : `+${formatPrivateDuration(rlMs)} Custom Role`);
  return bits.join(' · ');
}

function buildRoadmapComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const yey      = getEmoji(cfg, 'yey');
  const kittybow = getEmoji(cfg, 'kittybow');
  const noted    = getEmoji(cfg, 'noted');
  const sp       = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const sr       = getSelfRolesConfig(guild.id);
  const selfRolesCh = sr?.channelId ? `<#${sr.channelId}>` : '<#1518993593925107712>';
  const perksCh = cfg?.boost_perks_channel_id ? `<#${cfg.boost_perks_channel_id}>` : '<#1570934687264809110>';

  const generalBody =
    `### ${noted}   ·   ***General Information***\n\n` +
    `• <#1518264063291817984>  ⋮  All general server rules and guidelines.\n` +
    `• ${selfRolesCh}  ⋮  Pick ping & gradient roles, or customize them anytime in **` + '`/profile`' + `** (**\`-p\`**) → **Settings** & **Perk**.\n` +
    `• <#1532818692847571035>  ⋮  Chat in your preferred language.\n` +
    `• <#1521930203981676704>  ⋮  Find teammates for OwO streaks and breakers.\n` +
    `• <#1518257605401641060> · <#1518291954528555178> · <#1537158841282596874>  ⋮  All server giveaways.\n` +
    `• <#1521930164597035088>  ⋮  Ask server or bot questions *(or run **` + '`/help`' + `** & **` + '`-owo`' + `**)*.\n` +
    `• <#1518260962711572480>  ⋮  Open a ticket for claims, hosting, assistance, or reports.`;

  const eventsBody =
    `### ${yey}   ·   ***Events, Rewards & Perks***\n\n` +
    `• <#1518257583088078849>  ⋮  Temporary server event announcements.\n` +
    `• <#1557389256341856296>  ⋮  Grinder events · check stats with **` + '`-s`' + `**, **` + '`-lb`' + `**, & **` + '`/level`' + `** (**\`-lvl\`**).\n` +
    `• <#1527234571492524082>  ⋮  Send daily cookies to earn daily cash rewards.\n` +
    `• <#1518628251482980485>  ⋮  Rewards for special pets caught on the server.\n` +
    `• <#1557279811209138256>  ⋮  Monthly event drops & special pet rewards.\n` +
    `• <#1576104088129503292>  ⋮  Rewards for fighting bosses in the server *(assisted by <@&1576082981502722139>)*.\n` +
    `• <#1557081906141470761>  ⋮  Pray/Curse events *(track **` + '`-ps`' + `**, claim in **` + '`-mail`' + `**)*.\n` +
    `• ${perksCh}  ⋮  Booster perks *(2 boosts unlock custom channel/role in **` + '`-mail`' + `**)*.\n` +
    `• <#1522489183246090271>  ⋮  Cowoncy donator tiers & perks (**\`-donate me\`**, **\`-donatelb\`**, **\`-private me\`**).\n` +
    `• <#1547939836608905296>  ⋮  Lottery updates & prize pool (**\`-prizepool\`**).\n\n` +
    `${sp}   **Quick Tip** ⋮ Check **` + '`-vouch`' + `** for payout vouches & **` + '`/earnings`' + `** for your total payouts.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, `${guild.name} Roadmap`, 'yey'),
    subtitle: spacedSubtitle(cfg, 'Important channels & everything Dike offers'),
    sections: [generalBody, eventsBody],
    footer: `${kittybow} What are you waiting for? Go explore ${guild.name}!`,
    accentColor: getEmbedColor(cfg),
  });
}

function buildRoleInfoComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const yey   = getEmoji(cfg, 'yey');
  const noted = getEmoji(cfg, 'noted');
  const cr    = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const coin  = getEmoji(cfg, 'cowoncy');
  const sr    = getSelfRolesConfig(guild.id);
  const selfRolesCh = sr?.channelId ? `<#${sr.channelId}>` : '<#1518993593925107712>';

  const modSection =
    `### ${cr}   ·   ***Moderation Team***\n\n` +
    `• <@&1518302187975999509>  ⋮  *Creator of the server*\n` +
    `• <@&1555290554575880222>  ⋮  *Partner sharing server ownership*\n` +
    `• <@&1518306992492511334>  ⋮  *Server Administrators*\n` +
    `• <@&1561062637553451038>  ⋮  *Server Moderators*\n` +
    `• <@&1561062626073518230>  ⋮  *Staff under trial period*\n\n` +
    `### ${noted}   ·   ***Helper Roles***\n\n` +
    `• <@&1525143049355788430>  ⋮  *Manages server events*\n` +
    `• <@&1541142488159625356>  ⋮  *Assists with quests*\n` +
    `• <@&1518909880377806928>  ⋮  *Helps with OwO questions*\n` +
    `• <@&1576082981502722139>  ⋮  *Assists with boss teams & pings for easy bosses*`;

  const earnSection =
    `### ${yey}   ·   ***Special & Earnable Roles***\n\n` +
    `• <@&1524093200359493755>  ⋮  *VIP / Special Members*\n` +
    `• <@&1523966885333438464>  ⋮  *Server Boosters (2 boosts = Custom Channel/Role via \`-mail\`)*\n` +
    `• <@&1551215513454121111>  ⋮  *Server Tag Users (auto-granted when equipped)*\n` +
    `• <@&1541784169540227102>  ⋮  *Top 3 on OwO daily LB (500+ OwOs) at daily reset · \`-lb\`*` +
    (cfg?.level5_role_id ? `\n• <@&${cfg.level5_role_id}>  ⋮  *Unlocked silently at **Level 5** (\`/level\`)*` : '') +
    `\n\n${sp}   *Ping & Booster/Donator gradient roles can be toggled in **` + '`/profile`' + `** (**\`-p\`**) or ${selfRolesCh}*`;

  const panelTiers = resolvePanelTiers(guild, cfg);
  const donorLines = panelTiers.length
    ? panelTiers.map(t =>
        `${getEmoji(cfg, t.emojiKey || 'coin')}   <@&${t.roleId}>  ⋮  **${formatCompactCowoncy(t.threshold)}** ${coin}`
      ).join('\n')
    : `${sp}   *No donor tiers configured yet.*`;

  const donorSection =
    `### ${coin}   ·   ***Donor Roles***\n\n` +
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

function buildDonationPerksComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const coin  = getEmoji(cfg, 'cowoncy');
  const noted = getEmoji(cfg, 'noted');
  const gift  = getEmoji(cfg, 'gift');
  const warn  = getEmoji(cfg, 'modWarn');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const sr    = getSelfRolesConfig(guild.id);
  const selfRolesCh = sr?.channelId ? `<#${sr.channelId}>` : '<#1518993593925107712>';
  const donateCh    = cfg?.donation_channel_id ? `<#${cfg.donation_channel_id}>` : '<#1522486472287060059>';
  const recipientId = getDonationRecipientId(guild, cfg) || '749652933959876718';

  const panelTiers = resolvePanelTiers(guild, cfg);
  const tiersSection = panelTiers.length
    ? panelTiers.map(t => {
        const icon = getEmoji(cfg, t.emojiKey || 'coin');
        const timePart = formatTierTimeSummary(t.channelMs, t.roleMs);
        const rawDesc = String(t.description || '').replace(/#self-roles/gi, selfRolesCh);
        const combined = [timePart, rawDesc].filter(Boolean).join(' · ');
        return `**${formatCompactCowoncy(t.threshold)}** ${coin}  ⋮  ${icon} <@&${t.roleId}>${combined ? `\n> *${combined}*` : ''}`;
      }).join('\n')
    : `${sp}   *No donation tiers configured yet — use \`/panel donation-perks\` or \`/donate setup\`.*`;

  const minThreshold = panelTiers.length ? panelTiers[0].threshold : 100_000;
  const bonusTier = panelTiers.find(t => t.roleId === '1523986048537989240')
    || panelTiers.find(t => hasPrivateTime(t.channelMs) || hasPrivateTime(t.roleMs));
  const bonusRef = bonusTier ? `<@&${bonusTier.roleId}>` : '**Legendary Donator**';

  const notesSection =
    `### ${noted}   ·   ***Notes & Rules***\n\n` +
    `${sp}   **Stacking Perks** ⋮ Each role includes **all previous perks**!\n` +
    `${gift}   **Bonus Perk** ⋮ After ${bonusRef}, every **300K** ${coin} donated grants **+3 weeks** of Personal Channel & Custom Role.\n` +
    `${warn}   **Warning** ⋮ Minimum donation is **${formatCompactCowoncy(minThreshold)}**. No refund once donated. Upon rejoining the server, all roles and perks will be removed and won't be refunded.\n\n` +
    `${coin}   **Where to Donate** ⋮ Donations must be sent **only** to <@${recipientId}> in ${donateCh}.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Donation Roles & Perks', 'plove'),
    subtitle: spacedSubtitle(cfg, `${guild.name} • Cowoncy Donator Tiers & Timed Perks`),
    sections: [tiersSection, notesSection],
    footer: `Check your donation stats & timed perks with -donate me, -donatelb, or /private me`,
    accentColor: typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY,
  });
}

function buildRulesComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const scroll = getEmoji(cfg, 'scroll');
  const noted  = getEmoji(cfg, 'noted');
  const ticket = getEmoji(cfg, 'ticket');
  const lock   = getEmoji(cfg, 'lock');
  const sp     = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  const generalSection =
    `### ${scroll}   ·   ***General Rules***\n\n` +
    `• **1.** Keep all communication as much English as possible.\n` +
    `• **2.** No hate, toxic behavior, sexism, or racism of any kind.\n` +
    `• **3.** Don't spam in help, flood chat with CAPS, or line-split.\n` +
    `• **4.** Starting drama of any kind is strictly forbidden.\n` +
    `• **5.** Disrespecting other members or servers is not allowed.\n` +
    `• **6.** Don't promote cruelty, self-harm, suicide & pornography.\n` +
    `• **7.** Begging, lending, stalking, or threatening is not allowed.\n` +
    `• **8.** Raiding or planning raids is strictly forbidden.\n` +
    `• **9.** Keep things in the correct channels.\n` +
    `• **10.** DM advertising of Discord servers is strictly forbidden.\n\n` +
    `${sp}   **Note** ⋮ *OwO rules & Discord TOS must be strictly followed.*`;

  const claimSection =
    `### ${ticket}   ·   ***Claim Rules***\n\n` +
    `• **1.** Reach **Level 5+** in **OwO** to claim any prizes.\n` +
    `• **2.** Send at least **50 messages** in the server (\`/profile\` or \`/level\`).\n` +
    `• **3.** Your server join age must be at least **3 days**.\n` +
    `• **4.** Alt or duplicate accounts are not allowed to enter.\n` +
    `• **5.** Winners must create a ticket in <#1518260962711572480> within **12 hours** to claim.\n` +
    `• **6.** Failing any requirement *(invite, level, message count, etc.)* chooses a new winner.\n` +
    `• **7.** Prizes are non-transferable, cannot be shared, and cannot be exchanged for cash.\n` +
    `• **8.** Staff reserve the right to adjust or cancel events at any time.\n` +
    `• **9.** Prizes can only be claimed if requirements are completed in **${guild.name}**.\n` +
    `• **10.** If someone has reached their cowoncy receive limit, they cannot receive more than their limit.\n\n` +
    `${sp}   **Note** ⋮ *Server rules apply at all times during events.*`;

  const accountSection =
    `### ${lock}   ·   ***Account Related Rules***\n\n` +
    `• If you don't agree with a decision made by a staff member, contact an Admin.\n` +
    `• Don't use self-bots, macros, or automated scripts.\n` +
    `• NSFW profile pictures or offensive usernames are strictly forbidden.\n` +
    `• You may only have **one account** in the server — if any alternate account is discovered, both the alt and main account will be banned.\n\n` +
    `${sp}   **Note** ⋮ *You can only get unbanned **once**.*\n\n` +
    `${loopDivider(cfg)}`;

  const owoBtn = makePanelButton({
    style: ButtonStyle.Link,
    label: 'OwO TOS',
    url: 'https://owobot.com/terms-of-service',
    emojiStr: scroll,
  });
  const discordBtn = makePanelButton({
    style: ButtonStyle.Link,
    label: 'Discord TOS',
    url: 'https://discord.com/terms',
    emojiStr: noted,
  });

  return v2Panel({
    title: spacedTitle(cfg, `${guild.name} Rules`, 'scroll'),
    subtitle: spacedSubtitle(cfg, 'Community Guidelines, Claim Requirements & Account Policy'),
    sections: [generalSection, claimSection, accountSection],
    innerRows: [new ActionRowBuilder().addComponents(owoBtn, discordBtn)],
    footer: `Use the buttons below to review OwO TOS and Discord Terms of Service`,
    accentColor: typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY,
  });
}

function buildHuntNoteComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const yey = getEmoji(cfg, 'yey');
  const sp  = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  const body =
    `• Catches **without gems** earn **2x reward**.\n` +
    `• A ticket must be created within **6 hours** to claim your **HuntBot** drops.\n` +
    `• Rewards will be **half** for players with **Radar Lv. 40+**.\n` +
    `• Tickets can be opened in <#1518260962711572480>.\n` +
    `• Hunts must be done in **${guild.name}**.\n` +
    `• Do **not** ping staff inside tickets.\n\n` +
    `${sp}   **Still confused?** *Ask your doubts in <#1521930164597035088>.*\n\n` +
    `${loopDivider(cfg)}`;

  const helpBtn = makePanelButton({
    style: ButtonStyle.Link,
    label: 'Help Channel',
    url: 'https://discord.com/channels/1517873528190402794/1521930164597035088',
    emojiStr: yey,
  });

  return v2Panel({
    title: spacedTitle(cfg, 'Hunt Event Notes', 'noted'),
    subtitle: spacedSubtitle(cfg, 'Multipliers, Claim Deadlines & Ticket Rules'),
    body,
    innerRows: [new ActionRowBuilder().addComponents(helpBtn)],
    accentColor: typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY,
  });
}

function buildHuntReqComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);

  const body =
    `• Players must enable **Neon Catchlist** to participate — run the pinned command in <#1544005665448665128>.\n` +
    `• You need to earn the <@&1544212965098786846> role to claim the hunt rewards.\n` +
    `• You need to earn the <@&1541783756786901012> role to claim **HuntBot** rewards.\n` +
    `• You do **not** have to create a ticket for every single catch — tier payments are only done **weekly**.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Hunt Event Requirements', 'modWarn'),
    subtitle: spacedSubtitle(cfg, 'Eligibility & Payout Schedule'),
    body,
    accentColor: typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY,
  });
}

function buildHuntEventPanelComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const sword   = getEmoji(cfg, 'sword');
  const huntbot = getEmoji(cfg, 'huntbot');
  const coin    = getEmoji(cfg, 'cowoncy');
  const noted   = getEmoji(cfg, 'noted');
  const warn    = getEmoji(cfg, 'modWarn');

  const manualSection =
    `### ${sword}   ·   ***Manual Hunt***\n\n` +
    `${getEmoji(cfg, 'tierLegend')}   *Legendary*  ⋮  **6,000** ${coin} / pet\n` +
    `${getEmoji(cfg, 'tierGem')}   *Gem*  ⋮  **12,000** ${coin} / pet\n` +
    `${getEmoji(cfg, 'tierCP')}   *Custom Patreon*  ⋮  **60,000** ${coin} / pet\n` +
    `${getEmoji(cfg, 'tierFabled')}   *Fabled*  ⋮  **250,000** ${coin} / pet\n` +
    `${getEmoji(cfg, 'tierHidden')}   *Hidden*  ⋮  **650,000** ${coin} / pet\n` +
    `${getEmoji(cfg, 'tierDistorted')}   *Distorted*  ⋮  **1,000,000** ${coin} / pet`;

  const huntBotSection =
    `### ${huntbot}   ·   ***HuntBot***\n\n` +
    `${getEmoji(cfg, 'tierCP')}   *Custom Patreon (CP)*  ⋮  **30,000** ${coin} / pet\n` +
    `${getEmoji(cfg, 'tierFabled')}   *Fabled*  ⋮  **120,000** ${coin} / pet\n` +
    `${getEmoji(cfg, 'tierBot')}   *Bot*  ⋮  **300,000** ${coin} / pet\n` +
    `${getEmoji(cfg, 'tierHidden')}   *Hidden*  ⋮  **500,000** ${coin} / pet\n\n` +
    `${warn}   *Players participating must read **Note** and **Requirement** before joining.*\n\n` +
    `${loopDivider(cfg)}`;

  const noteBtn = makePanelButton({
    style: ButtonStyle.Secondary,
    label: 'Note',
    customId: 'huntpanel:note',
    emojiStr: noted,
  });
  const reqBtn = makePanelButton({
    style: ButtonStyle.Secondary,
    label: 'Requirement',
    customId: 'huntpanel:req',
    emojiStr: warn,
  });

  return v2Panel({
    title: spacedTitle(cfg, 'Weekly Hunt Event', 'sword'),
    subtitle: spacedSubtitle(cfg, 'Manual Hunt & HuntBot Tier Bounties • OwO Cash'),
    sections: [manualSection, huntBotSection],
    innerRows: [new ActionRowBuilder().addComponents(noteBtn, reqBtn)],
    footer: `Tap Note & Requirement below before participating · Claims tracked weekly`,
    accentColor: typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY,
  });
}

async function handleHuntPanelButton(interaction) {
  if (!interaction.guild) return;
  const action = interaction.customId.split(':')[1];
  const cfg = DB.getConfig(interaction.guild.id);
  const components = action === 'note'
    ? buildHuntNoteComponents(interaction.guild, cfg)
    : buildHuntReqComponents(interaction.guild, cfg);
  return replyV2(interaction, components, {
    ephemeral: true,
    allowedMentions: { parse: [] },
    guildId: interaction.guild.id,
  });
}

function buildMonthlyEventComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const sTier = getEmoji(cfg, 'tierSpecial');
  const flb   = getEmoji(cfg, 'fabledBox');
  const fstar = getEmoji(cfg, 'fabledStar');
  const ws    = getEmoji(cfg, 'weaponShards');
  const rep   = getEmoji(cfg, 'cookieRep');
  const event = getEmoji(cfg, 'event');
  const noted = getEmoji(cfg, 'noted');
  const coin  = getEmoji(cfg, 'cowoncy');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  const specialSection =
    `### ${sTier}   ·   ***Monthly Special Event***\n\n` +
    `*Catch S-tier pets during the event and earn bonus rewards based on the day:*\n\n` +
    `${sp}   **Day 1**  ⋮  **30,000** ${coin} / pet\n` +
    `${sp}   **Day 2**  ⋮  **15,000** ${coin} / pet\n` +
    `${sp}   **Day 3**  ⋮  **10,000** ${coin} / pet\n` +
    `${sp}   **Day 4+** *(Rest of Event)*  ⋮  **4,000** ${coin} / pet\n\n` +
    `${noted}   **How To Claim Monthly S-Tier Drops**\n` +
    `• ${sTier}-tier pets are paid alongside weekly hunt payouts — check requirements in <#1518628251482980485>.\n` +
    `• Players must enable **Neon Catchlist** from <#1544005665448665128>.`;

  const dropsSection =
    `### ${event}   ·   ***Event Drop Rewards***\n\n` +
    `*For any of these drops you can earn bonus rewards:*\n\n` +
    `${ws}   **900+ Weapon Shards**  ⋮  **25,000** ${coin}\n` +
    `${flb}   **Fabled Lootbox**  ⋮  **20,000** ${coin}\n` +
    `${fstar}   **Fabled Special Gem**  ⋮  **15,000** ${coin}\n` +
    `${rep}   **Cookie**  ⋮  **10,000** ${coin}\n\n` +
    `${noted}   **How To Claim Event Drops**\n` +
    `• Create a **Monthly Event Drops** ticket from <#1557279811209138256> and send the valid OwO drop message in that ticket.\n` +
    `• You need the <@&1541783260785287258> role to open a ticket.\n` +
    `• Payments for event drops are processed **daily before reset time**.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Monthly Special Event', 'tierSpecial'),
    subtitle: spacedSubtitle(cfg, 'S-Tier Pet Bounties & Event Drop Rewards • OwO Cash'),
    sections: [specialSection, dropsSection],
    footer: `Track your daily OwOs & drops anytime with -s, /profile (-p), or /level (-lvl)`,
    accentColor: typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY,
  });
}

function buildBumpEventComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const bump     = getEmoji(cfg, 'bump');
  const kittybow = getEmoji(cfg, 'kittybow');
  const noted    = getEmoji(cfg, 'noted');
  const coin     = getEmoji(cfg, 'cowoncy');
  const roleId   = cfg?.bump_role_id || null;
  const bumpCh   = cfg?.bump_channel_id ? `<#${cfg.bump_channel_id}>` : '<#1523048496499003663>';

  const rewardsSection =
    `### ${bump}   ·   ***Bump Rewards***\n\n` +
    `${bump}   ***1st Place***  ⋮  **200,000** ${coin}\n` +
    `${bump}   ***2nd Place***  ⋮  **100,000** ${coin}\n` +
    `${bump}   ***3rd Place***  ⋮  **50,000** ${coin}\n\n` +
    `${noted}   **Claiming Rules**\n` +
    `• Top 3 must create a ticket within **12 hours** after reset.\n` +
    `• Create your ticket in <#1518260962711572480>.\n` +
    `• Failure to create a ticket within **12 hours** will result in loss of the reward.`;

  const roleSection =
    `### ${kittybow}   ·   ***Get the Bump Role!***\n\n` +
    `• Get pinged every **2 hours** once the cooldown is done${roleId ? ` (<@&${roleId}>)` : ''}.\n` +
    `• Check the leaderboard by using \`-bumplb\` in ${bumpCh}.\n\n` +
    `${loopDivider(cfg)}`;

  const roleBtn = makePanelButton({
    style: ButtonStyle.Secondary,
    label: 'Bump Ping Role',
    customId: 'bumppanel:toggle',
    emojiStr: bump,
  });

  return v2Panel({
    title: spacedTitle(cfg, 'Bump Rewards', 'bump'),
    subtitle: spacedSubtitle(cfg, 'Monthly Bump Prizes, Claim Rules & 2h Reminders'),
    sections: [rewardsSection, roleSection],
    innerRows: [new ActionRowBuilder().addComponents(roleBtn)],
    footer: `Tap Bump Ping Role below to get or remove 2-hour bump reminders`,
    accentColor: typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY,
  });
}

async function handleBumpPanelButton(interaction) {
  if (!interaction.guild || !interaction.member) return;
  const cfg    = DB.getConfig(interaction.guild.id);
  const roleId = cfg?.bump_role_id;
  const warn   = getEmoji(cfg, 'warn');
  const bump   = getEmoji(cfg, 'bump');
  const sp     = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  if (!roleId) {
    return replyV2(
      interaction,
      v2Notice(`${warn}   Bump ping role isn't configured yet — ask an Admin to run \`/setup bump role\`.`),
      { ephemeral: true, guildId: interaction.guild.id }
    );
  }

  const role = interaction.guild.roles.cache.get(roleId)
    || await interaction.guild.roles.fetch(roleId).catch(() => null);
  if (!role) {
    return replyV2(
      interaction,
      v2Notice(`${warn}   Configured bump role could not be found in this server.`),
      { ephemeral: true, guildId: interaction.guild.id }
    );
  }

  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => interaction.member);
  const has = member.roles.cache.has(role.id);
  try {
    if (has) {
      await member.roles.remove(role, 'Bump event panel toggle');
      return replyV2(
        interaction,
        v2Notice(`${sp}   Removed <@&${role.id}> — you won't be pinged for bump cooldowns anymore.`),
        { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
      );
    }
    await member.roles.add(role, 'Bump event panel toggle');
    return replyV2(
      interaction,
      v2Notice(`${bump}   Added <@&${role.id}> — you'll be pinged every **2 hours** when the server is ready to bump!`),
      { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
    );
  } catch {
    return replyV2(
      interaction,
      v2Notice(`${warn}   Couldn't update <@&${role.id}> — please check Dike's role permissions and position.`),
      { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
    );
  }
}

function buildGrinderRulesComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const wf = getEmoji(cfg, 'whiteflame');

  const body =
    `*Maintain a fair and consistent grind throughout the event. Please read all rules carefully before participating.*\n\n` +
    `${wf}   Maintain a **10:7** OwO : Hunt/Battle ratio.\n` +
    `${wf}   Change channels every **10–15 minutes** to prevent OwO from giving you a soft XP ban.\n` +
    `${wf}   Grind in **OwO → Hunt → Battle** order — both Hunt & Battle are required.\n` +
    `${wf}   Botting, automation, or ignoring CAPTCHAs/warnings may result in disqualification.\n` +
    `${wf}   Stats and payouts are based on the official event leaderboard data.\n` +
    `${wf}   Breaking these rules may result in a reduced or denied payout at staff discretion.\n` +
    `${wf}   Rewards are based on the highest milestone reached.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Grinder Rules', 'scroll'),
    subtitle: spacedSubtitle(cfg, 'Fair Play Requirements & Verification'),
    body,
    accentColor: getEmbedColor(cfg),
  });
}

function buildGrinderWeeklyComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const lb1  = getEmoji(cfg, 'lb1');
  const lb2  = getEmoji(cfg, 'lb2');
  const coin = getEmoji(cfg, 'cowoncy');
  const yey  = getEmoji(cfg, 'yey');
  const noted = getEmoji(cfg, 'noted');

  const body =
    `*Rewarding the Top 2 Weekly Grinders with Cowoncy bounties.*\n\n` +
    `${lb1}   ***TOP 1***  ⋮  **2,000,000** ${coin} *(10,000+ OwO & 6,000+ Hunt/Battle)*\n` +
    `${lb2}   ***TOP 2***  ⋮  **1,200,000** ${coin} *(8,000+ OwO & 5,000+ Hunt/Battle)*\n\n` +
    `### ${noted}   ·   ***How To Check Weekly Stats***\n\n` +
    `• ${yey}   Live weekly leaderboard with Top 10 grinders updates continuously in <#1557389986071056424>.\n` +
    `• ${yey}   Check your weekly stats or rankings anytime with \`-s w\` and \`-lb w\`.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Weekly Top Grinder', 'crown'),
    subtitle: spacedSubtitle(cfg, 'Top 2 Weekly Leaderboard & Stat Thresholds'),
    body,
    accentColor: getEmbedColor(cfg),
  });
}

function buildGrinderDailyComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const lb1  = getEmoji(cfg, 'lb1');
  const lb2  = getEmoji(cfg, 'lb2');
  const lb3  = getEmoji(cfg, 'lb3');
  const wf   = getEmoji(cfg, 'whiteflame');
  const coin = getEmoji(cfg, 'cowoncy');
  const noted = getEmoji(cfg, 'noted');

  const body =
    `*Daily rewards for grinders placed in the Top 5 with verified OwO & Hunt/Battle stats.*\n\n` +
    `${lb1}   ***TOP 1***  ⋮  **500,000** ${coin} *(1,500+ OwO & 1,000+ Hunt/Battle)*\n` +
    `${lb2}   ***TOP 2***  ⋮  **350,000** ${coin} *(1,300+ OwO & 800+ Hunt/Battle)*\n` +
    `${lb3}   ***TOP 3***  ⋮  **250,000** ${coin} *(1,100+ OwO & 600+ Hunt/Battle)*\n` +
    `${wf}   ***TOP 4 & 5***  ⋮  **100,000** ${coin} *(400+ OwO & 200+ Hunt/Battle)*\n\n` +
    `### ${noted}   ·   ***How To Check Your Stats***\n\n` +
    `• Use \`-s\` in grind channels to view your OwO and Hunt/Battle stats.\n` +
    `• Use \`-lb\` to check your live daily leaderboard position.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Daily Grinders', 'kittybow'),
    subtitle: spacedSubtitle(cfg, 'Top 5 Daily Leaderboard & Stat Thresholds'),
    body,
    accentColor: getEmbedColor(cfg),
  });
}

function buildGrinderEventComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const kittybow = getEmoji(cfg, 'kittybow');
  const plove    = getEmoji(cfg, 'plove');
  const wf       = getEmoji(cfg, 'whiteflame');
  const yey      = getEmoji(cfg, 'yey');
  const scroll   = getEmoji(cfg, 'scroll');
  const crown    = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');

  const introSection =
    `### ${plove}   ·   ***Permanent OwO Grinders Event***\n\n` +
    `• **Town Members, get ready to grind!** The permanent **OwO Grinders Event** rewards the most dedicated grinders in **${guild.name}**.\n` +
    `• Simply use \`owo\`, \`owo hunt\`, \`owo battle\`, and other OwO commands in the server to rack up your stats — the more you grind, the more you earn!\n` +
    `• **Daily Rewards are for Top 5 Grinders** — tap the buttons below for full reward tiers & rules.\n` +
    `• **Important:** Changing channels every **10–15 minutes** is necessary to avoid an OwO soft XP ban.\n` +
    `• For any doubts or questions, refer to <#1521930164597035088>. Good luck and happy grinding!`;

  const dailySection = v2Section(
    [`### ${wf}   ·   ***Daily Rewards***\n*Top 5 daily grinders earn cowoncy — click button for full info.*`],
    makePanelButton({
      style: ButtonStyle.Secondary,
      label: 'Daily Rewards',
      customId: 'grinderpanel:daily',
      emojiStr: crown,
    }).toJSON()
  );

  const weeklySection = v2Section(
    [`### ${wf}   ·   ***Weekly Rewards***\n*Top 2 weekly grinders earn cowoncy — click button for full info.*`],
    makePanelButton({
      style: ButtonStyle.Secondary,
      label: 'Weekly Rewards',
      customId: 'grinderpanel:weekly',
      emojiStr: crown,
    }).toJSON()
  );

  const lbSection =
    `### ${yey}   ·   ***Leaderboard & Good Luck***\n\n` +
    `• Leaderboards are posted regularly in <#1557389986071056424> — or check anytime with \`-lb\`, \`-s\`, & \`/profile\`.\n` +
    `• Read all rules before grinding — **may the best grinder win!**\n\n` +
    `${loopDivider(cfg)}`;

  const rulesBtn = makePanelButton({
    style: ButtonStyle.Danger,
    label: 'Rules',
    customId: 'grinderpanel:rules',
    emojiStr: scroll,
  });
  const logsBtn = makePanelButton({
    style: ButtonStyle.Link,
    label: 'Grinder Logs',
    url: 'https://discord.com/channels/1517873528190402794/1557431402486829096',
    emojiStr: kittybow,
  });

  return v2Panel({
    bannerUrl: GRINDER_BANNER_URL,
    title: spacedTitle(cfg, 'OwO Grinders Event', 'kittybow'),
    subtitle: spacedSubtitle(cfg, 'Permanent Daily Top 5 & Weekly Top 2 Bounties'),
    sections: [introSection, dailySection, weeklySection, lbSection],
    innerRows: [new ActionRowBuilder().addComponents(rulesBtn, logsBtn)],
    footer: `Must read all rules above before participating · Good luck & happy grinding!`,
    accentColor: getEmbedColor(cfg),
  });
}

async function handleGrinderPanelButton(interaction) {
  if (!interaction.guild) return;
  const action = interaction.customId.split(':')[1];
  const cfg = DB.getConfig(interaction.guild.id);
  const builders = {
    daily: buildGrinderDailyComponents,
    weekly: buildGrinderWeeklyComponents,
    rules: buildGrinderRulesComponents,
  };
  const fn = builders[action] || buildGrinderRulesComponents;
  return replyV2(interaction, fn(interaction.guild, cfg), {
    ephemeral: true,
    allowedMentions: { parse: [] },
    guildId: interaction.guild.id,
  });
}

function buildEconomyPanelComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const econCfg = getEconConfig(guild.id);
  const bill  = getEmoji(cfg, 'dikebill');
  const cw    = getEmoji(cfg, 'cowoncy');
  const mail  = getEmoji(cfg, 'mail');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const targetOwnerId = OWNER_ID || '906758096037232690';

  const activityLines = ECON_ACTIVITY_ORDER.map(key => {
    const src = econCfg.sources[key];
    if (!src.enabled) return `• **${src.label}** ⋮ *Currently paused*`;
    if (key === 'cookie') {
      return `• **${src.label}** ⋮ **+${fmt(src.reward)}** ${bill} *(\`w cookie ${targetOwnerId}\`)*`;
    }
    if (key === 'clover') {
      return `• **${src.label}** ⋮ **+${fmt(src.reward)}** ${bill} *(\`w clover ${targetOwnerId}\`)*`;
    }
    return `• **${src.label}** ⋮ **+${fmt(src.reward)}** ${bill}`;
  }).join('\n');

  const rarityLines = ECON_RARITY_ORDER.map(rKey => {
    const meta = ECON_RARITY_META[rKey];
    const src = econCfg.sources[meta.sourceKey];
    const rate = econCfg.rarities[rKey];
    const rewardText = src.enabled ? `**+${fmt(src.reward)}** ${bill}` : '*Disabled*';
    return `${getEmoji(cfg, meta.emojiKey)}   ***${meta.label}*** *(${rate}%)*  ⋮  ${rewardText}`;
  }).join('\n');

  const dropChText = econCfg.drop_channel_id ? `<#${econCfg.drop_channel_id}>` : '*Configured drop channel*';
  const dropRoleText = econCfg.drop_role_id ? ` (<@&${econCfg.drop_role_id}>)` : '';

  const earnSection =
    `### ${bill}   ·   ***Daily Earning Activities***\n\n` +
    `${activityLines}\n\n` +
    `${sp}   Track daily progress anytime with **` + '`/earn`' + `** *(resets daily at 00:00 PT)*.`;

  const dropSection =
    `### ${getEmoji(cfg, 'tierMytic')}   ·   ***Random Free Drops***\n\n` +
    `${rarityLines}\n\n` +
    `• Drops spawn randomly every **${econCfg.min_interval_min}m – ${econCfg.max_interval_min}m** in ${dropChText}.\n` +
    `• First player to tap **Claim Drop** collects the coins — grab the alert role${dropRoleText} below!`;

  const convertSection =
    `### ${cw}   ·   ***Wallet, Conversion & Mail***\n\n` +
    `• **1** ${bill} Dike Coin = **5,000** ${cw} OwO Cowoncy *(100 = 500,000)*.\n` +
    `• Open **` + '`/wallet`' + `** to check your balance and convert at **100+** coins.\n` +
    `• Send quiet transfers with **` + '`/give`' + `**, wrap a present with **` + '`/gift`' + `** (**\`-gift\`**), and claim mails in ${mail} **` + '`-mail`' + `** (**\`/mail\`**).\n\n` +
    `${loopDivider(cfg)}`;

  const pingBtn = makePanelButton({
    style: ButtonStyle.Secondary,
    label: 'Free Drop Ping Role',
    customId: 'econpanel:pingrole',
    emojiStr: bill,
  });

  return v2Panel({
    title: spacedTitle(cfg, 'Dike Coin Economy', 'dikebill'),
    subtitle: spacedSubtitle(cfg, 'Daily Tasks, Free Drops & OwO Cowoncy Conversion'),
    sections: [earnSection, dropSection, convertSection],
    innerRows: [new ActionRowBuilder().addComponents(pingBtn)],
    footer: `Tap Free Drop Ping Role below to toggle drop alerts · Run /wallet & /earn anytime`,
    accentColor: getEmbedColor(cfg),
  });
}

async function handleEconPanelButton(interaction) {
  if (!interaction.guild || !interaction.member) return;
  const cfg = DB.getConfig(interaction.guild.id);
  const econCfg = getEconConfig(interaction.guild.id);
  const roleId = econCfg.drop_role_id;
  const warn = getEmoji(cfg, 'warn');
  const bill = getEmoji(cfg, 'dikebill');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  if (!roleId) {
    return replyV2(
      interaction,
      v2Notice(`${warn}   Free drop ping role isn't configured yet — ask an Admin to run \`/economy setup drop-role:@role\`.`),
      { ephemeral: true, guildId: interaction.guild.id }
    );
  }

  const role = interaction.guild.roles.cache.get(roleId)
    || await interaction.guild.roles.fetch(roleId).catch(() => null);
  if (!role) {
    return replyV2(
      interaction,
      v2Notice(`${warn}   Configured free drop ping role could not be found.`),
      { ephemeral: true, guildId: interaction.guild.id }
    );
  }

  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => interaction.member);
  const has = member.roles.cache.has(role.id);
  try {
    if (has) {
      await member.roles.remove(role, 'Economy drop ping toggle');
      return replyV2(
        interaction,
        v2Notice(`${sp}   Removed <@&${role.id}> — you won't be pinged for free drops anymore.`),
        { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
      );
    }
    await member.roles.add(role, 'Economy drop ping toggle');
    return replyV2(
      interaction,
      v2Notice(`${bill}   Added <@&${role.id}> — you'll be pinged whenever a free Dike Coin drop spawns!`),
      { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
    );
  } catch {
    return replyV2(
      interaction,
      v2Notice(`${warn}   Couldn't update <@&${role.id}> — please check Dike's role permissions and position.`),
      { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
    );
  }
}

const STATIC_PANELS = {
  roadmap: {
    chField: 'panel_roadmap_channel_id',
    msgField: 'panel_roadmap_message_id',
    build: buildRoadmapComponents,
  },
  roleinfo: {
    chField: 'panel_roleinfo_channel_id',
    msgField: 'panel_roleinfo_message_id',
    build: buildRoleInfoComponents,
  },
  donationperks: {
    chField: 'panel_donationperks_channel_id',
    msgField: 'panel_donationperks_message_id',
    build: buildDonationPerksComponents,
  },
  rules: {
    chField: 'panel_rules_channel_id',
    msgField: 'panel_rules_message_id',
    build: buildRulesComponents,
  },
  hunt: {
    chField: 'panel_hunt_channel_id',
    msgField: 'panel_hunt_message_id',
    build: buildHuntEventPanelComponents,
  },
  monthly: {
    chField: 'panel_monthly_channel_id',
    msgField: 'panel_monthly_message_id',
    build: buildMonthlyEventComponents,
  },
  bump: {
    chField: 'panel_bump_channel_id',
    msgField: 'panel_bump_message_id',
    build: buildBumpEventComponents,
  },
  grinder: {
    chField: 'panel_grinder_channel_id',
    msgField: 'panel_grinder_message_id',
    build: buildGrinderEventComponents,
  },
  economy: {
    chField: 'panel_economy_channel_id',
    msgField: 'panel_economy_message_id',
    build: buildEconomyPanelComponents,
  },
};

async function postOrRefreshStaticPanel(guild, type, targetChannel = null) {
  const cfg = DB.getConfig(guild.id);
  const spec = STATIC_PANELS[type];
  if (!spec) return { action: 'unknown_type' };
  const { chField, msgField } = spec;
  const components = spec.build(guild, cfg);

  if (targetChannel) {
    const sent = await sendV2(targetChannel, components, { allowedMentions: { parse: [] }, guildId: guild.id });
    if (!sent) return { action: 'failed' };
    DB.setConfigField(guild.id, chField, targetChannel.id);
    DB.setConfigField(guild.id, msgField, sent.id);
    if (type === 'economy') {
      saveEconConfig(guild.id, { panel_channel_id: targetChannel.id });
    }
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
  buildDonationPerksComponents,
  buildRulesComponents,
  buildHuntEventPanelComponents,
  buildMonthlyEventComponents,
  buildBumpEventComponents,
  buildGrinderEventComponents,
  buildEconomyPanelComponents,
  handleHuntPanelButton,
  handleBumpPanelButton,
  handleGrinderPanelButton,
  handleEconPanelButton,
  postOrRefreshStaticPanel,
};
