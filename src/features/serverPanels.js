'use strict';

const DB = require('../../db');
const { OWNER_ID, COLOR_WEEKLY, ECON_RARITY_ORDER, ECON_RARITY_META, ECON_ACTIVITY_ORDER } = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, isMinimalStyle, spacedTitle, spacedSubtitle, loopDivider, parseEmojiObject,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Section, sendV2, replyV2, v2Payload,
} = require('../v2');

const GRINDER_BANNER_URL = 'https://i.postimg.cc/nrWf3PhV/owo-town-grinder-banner.gif';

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
const { getSelfRolesConfig, resolveSelfRolesChannelMention } = require('./selfRoles');
const { getEconConfig, saveEconConfig } = require('./economy');
const {
  DEFAULT_DONATION_TIERS, formatCompactCowoncy, getDonationTiers, getDonationRecipientIds, migrateLegacyDonationConfig,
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
  const selfRolesCh = resolveSelfRolesChannelMention(guild, sr);
  const perksCh = cfg?.boost_perks_channel_id ? `<#${cfg.boost_perks_channel_id}>` : '<#1570934687264809110>';

  if (isMinimalStyle(cfg)) {
    const generalBody =
      `**general**\n` +
      `· <#1518264063291817984>  —  server rules & guidelines\n` +
      `· ${selfRolesCh}  —  ping & gradient roles *(also in \`/profile\`)*\n` +
      `· <#1532818692847571035>  —  chat in your language\n` +
      `· <#1521930203981676704>  —  find teammates for streaks & breakers\n` +
      `· <#1518257605401641060> · <#1518291954528555178> · <#1537158841282596874>  —  server giveaways\n` +
      `· <#1521930164597035088>  —  questions & help *(\`/help\`, \`-owo\`)*\n` +
      `· <#1518260962711572480>  —  tickets for claims, hosting & reports`;

    const eventsBody =
      `**events & rewards**\n` +
      `· <#1518257583088078849>  —  event announcements\n` +
      `· <#1557389256341856296>  —  grinder events *(\`-s\`, \`-lb\`, \`/level\`)*\n` +
      `· <#1527234571492524082>  —  daily cookie rewards\n` +
      `· <#1518628251482980485>  —  special pet bounties\n` +
      `· <#1557279811209138256>  —  monthly drops & bounties\n` +
      `· <#1576104088129503292>  —  boss rewards *(<@&1576082981502722139>)*\n` +
      `· <#1557081906141470761>  —  pray/curse events *(\`-ps\`, \`-mail\`)*\n` +
      `· ${perksCh}  —  booster perks *(2 boosts = custom channel/role)*\n` +
      `· <#1522489183246090271>  —  donator tiers *(\`-donate me\`, \`-donatelb\`)*\n` +
      `· <#1547939836608905296>  —  lottery & prize pool *(\`-prizepool\`)*`;

    return v2Panel({
      title: `${yey}   **${guild.name.toLowerCase()} roadmap**`,
      subtitle: 'important channels & server overview',
      sections: [generalBody, eventsBody],
      footer: `check -vouch for payout vouches · /earnings for total payouts`,
      accentColor: getEmbedColor(cfg),
    });
  }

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
  const selfRolesCh = resolveSelfRolesChannelMention(guild, sr);
  const panelTiers = resolvePanelTiers(guild, cfg);

  if (isMinimalStyle(cfg)) {
    const modSection =
      `**moderation team**\n` +
      `· <@&1518302187975999509>  —  server creator\n` +
      `· <@&1555290554575880222>  —  partner owner\n` +
      `· <@&1518306992492511334>  —  administrators\n` +
      `· <@&1561062637553451038>  —  moderators\n` +
      `· <@&1561062626073518230>  —  trial staff\n\n` +
      `**helper roles**\n` +
      `· <@&1525143049355788430>  —  manages server events\n` +
      `· <@&1541142488159625356>  —  quest assistance\n` +
      `· <@&1518909880377806928>  —  owo questions\n` +
      `· <@&1576082981502722139>  —  boss teams & pings`;

    const earnSection =
      `**special & earnable**\n` +
      `· <@&1524093200359493755>  —  vip members\n` +
      `· <@&1523966885333438464>  —  server boosters *(2 boosts = custom channel/role)*\n` +
      `· <@&1551215513454121111>  —  server tag users\n` +
      `· <@&1541784169540227102>  —  daily top 3 grinders *(500+ owos)*` +
      (cfg?.level5_role_id ? `\n· <@&${cfg.level5_role_id}>  —  level 5 role *(\`/level\`)*` : '') +
      `\n\n-# toggle ping & gradient roles in \`/profile\` (\`-p\`) or ${selfRolesCh}`;

    const donorLines = panelTiers.length
      ? panelTiers.map(t => `${getEmoji(cfg, t.emojiKey || 'coin')}   <@&${t.roleId}>  ·  **${formatCompactCowoncy(t.threshold)}** ${coin}`).join('\n')
      : '*no donor tiers configured*';

    return v2Panel({
      title: `${noted}   **role info**`,
      subtitle: `${guild.name.toLowerCase()}  ·  staff, earnable & donor roles`,
      sections: [modSection, earnSection, `**donor roles**\n${donorLines}`],
      footer: `check roles anytime with /profile (-p), /level (-lvl), or -donate me`,
      accentColor: getEmbedColor(cfg),
    });
  }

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
  migrateLegacyDonationConfig(guild.id);
  cfg = DB.getConfig(guild.id) || cfg;
  const coin  = getEmoji(cfg, 'cowoncy');
  const noted = getEmoji(cfg, 'noted');
  const gift  = getEmoji(cfg, 'gift');
  const warn  = getEmoji(cfg, 'modWarn');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const sr    = getSelfRolesConfig(guild.id);
  const selfRolesCh = resolveSelfRolesChannelMention(guild, sr);
  const donateCh    = cfg?.donation_channel_id ? `<#${cfg.donation_channel_id}>` : '<#1522486472287060059>';
  const recipientIds = getDonationRecipientIds(guild, cfg);
  const recipientsMention = (recipientIds.length ? recipientIds : ['749652933959876718'])
    .map(id => `<@${id}>`)
    .join(', ');

  const panelTiers = resolvePanelTiers(guild, cfg);
  const minThreshold = panelTiers.length ? panelTiers[0].threshold : 100_000;
  const bonusTier = panelTiers.find(t => t.roleId === '1523986048537989240')
    || panelTiers.find(t => hasPrivateTime(t.channelMs) || hasPrivateTime(t.roleMs));
  const bonusRef = bonusTier ? `<@&${bonusTier.roleId}>` : '**Legendary Donator**';

  if (isMinimalStyle(cfg)) {
    const tiersSection = panelTiers.length
      ? panelTiers.map(t => {
          const icon = getEmoji(cfg, t.emojiKey || 'coin');
          const timePart = formatTierTimeSummary(t.channelMs, t.roleMs);
          const rawDesc = String(t.description || '').replace(/#self-roles/gi, selfRolesCh);
          const combined = [timePart, rawDesc].filter(Boolean).join(' · ');
          return `**${formatCompactCowoncy(t.threshold)}** ${coin}  ·  ${icon} <@&${t.roleId}>${combined ? `\n-# ${combined.toLowerCase()}` : ''}`;
        }).join('\n')
      : '*no donation tiers configured — run `/panel donation-perks` or `/donate setup`*';

    const notesSection =
      `**notes & rules**\n` +
      `· **stacking perks**  —  each tier includes all previous perks\n` +
      `· **bonus perk**  —  after ${bonusRef}, every **300k** ${coin} grants **+3 weeks** private channel & custom role\n` +
      `· **where to donate**  —  send cowoncy **only** to ${recipientsMention} in ${donateCh}\n` +
      `· **warning**  —  minimum **${formatCompactCowoncy(minThreshold)}**, no refunds; leaving removes roles & perks`;

    return v2Panel({
      title: `${coin}   **donation roles & perks**`,
      subtitle: `${guild.name.toLowerCase()}  ·  cowoncy tiers & timed perks`,
      sections: [tiersSection, notesSection],
      footer: `check stats & perks with -donate me, -donatelb, or /private me`,
      accentColor: getEmbedColor(cfg),
    });
  }

  const tiersSection = panelTiers.length
    ? panelTiers.map(t => {
        const icon = getEmoji(cfg, t.emojiKey || 'coin');
        const timePart = formatTierTimeSummary(t.channelMs, t.roleMs);
        const rawDesc = String(t.description || '').replace(/#self-roles/gi, selfRolesCh);
        const combined = [timePart, rawDesc].filter(Boolean).join(' · ');
        return `**${formatCompactCowoncy(t.threshold)}** ${coin}  ⋮  ${icon} <@&${t.roleId}>${combined ? `\n> *${combined}*` : ''}`;
      }).join('\n')
    : `${sp}   *No donation tiers configured yet — use \`/panel donation-perks\` or \`/donate setup\`.*`;

  const notesSection =
    `### ${noted}   ·   ***Notes & Rules***\n\n` +
    `${sp}   **Stacking Perks** ⋮ Each role includes **all previous perks**!\n` +
    `${gift}   **Bonus Perk** ⋮ After ${bonusRef}, every **300K** ${coin} donated grants **+3 weeks** of Personal Channel & Custom Role.\n` +
    `${warn}   **Warning** ⋮ Minimum donation is **${formatCompactCowoncy(minThreshold)}**. No refund once donated. Upon rejoining the server, all roles and perks will be removed and won't be refunded.\n\n` +
    `${coin}   **Where to Donate** ⋮ Donations must be sent **only** to ${recipientsMention} in ${donateCh}.\n\n` +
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
  const minimal = isMinimalStyle(cfg);

  const owoBtn = makePanelButton({
    style: ButtonStyle.Link,
    label: minimal ? 'owo tos' : 'OwO TOS',
    url: 'https://owobot.com/terms-of-service',
    emojiStr: scroll,
  });
  const discordBtn = makePanelButton({
    style: ButtonStyle.Link,
    label: minimal ? 'discord tos' : 'Discord TOS',
    url: 'https://discord.com/terms',
    emojiStr: noted,
  });

  if (minimal) {
    const generalSection =
      `**general rules**\n` +
      `\`01.\` keep communication in english as much as possible\n` +
      `\`02.\` no hate, toxicity, sexism, or racism\n` +
      `\`03.\` no spamming, flooding caps, or line-splitting\n` +
      `\`04.\` starting drama is strictly forbidden\n` +
      `\`05.\` no disrespecting members or other servers\n` +
      `\`06.\` no cruelty, self-harm, suicide, or nsfw content\n` +
      `\`07.\` no begging, lending, stalking, or threats\n` +
      `\`08.\` raiding or planning raids is forbidden\n` +
      `\`09.\` keep topics in the right channels\n` +
      `\`10.\` no dm advertising of discord servers\n` +
      `-# owo rules & discord tos apply strictly`;

    const claimSection =
      `**claim rules**\n` +
      `\`01.\` reach **lv.5+** in owo to claim prizes\n` +
      `\`02.\` reach **lv.1+** in **dike** *(\`/profile\`, \`/level view\`, or \`-lvl\`)*\n` +
      `\`03.\` server join age must be at least **3 days**\n` +
      `\`04.\` alt or duplicate accounts are not allowed\n` +
      `\`05.\` open a ticket in <#1518260962711572480> within **12h** to claim\n` +
      `\`06.\` failing requirements rerolls a new winner\n` +
      `\`07.\` prizes are non-transferable and cannot be exchanged for cash\n` +
      `\`08.\` staff may adjust or cancel events at any time\n` +
      `\`09.\` requirements must be met inside **${guild.name}**\n` +
      `\`10.\` payouts cannot exceed your owo receive limit`;

    const accountSection =
      `**account rules**\n` +
      `· contact an admin if you disagree with a staff decision\n` +
      `· no self-bots, macros, or automated scripts\n` +
      `· nsfw avatars or offensive usernames are forbidden\n` +
      `· **one account** per person — alts result in both accounts being banned\n` +
      `-# you can only get unbanned once`;

    return v2Panel({
      title: `${scroll}   **${guild.name.toLowerCase()} rules**`,
      subtitle: 'general, claim & account rules',
      sections: [generalSection, claimSection, accountSection],
      innerRows: [new ActionRowBuilder().addComponents(owoBtn, discordBtn)],
      accentColor: getEmbedColor(cfg),
    });
  }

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
    `• **2.** Reach **Level 1+** in **Dike** (\`/profile\`, \`/level view\`, or \`-lvl\`).\n` +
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
  const noted = getEmoji(cfg, 'noted');
  const sp  = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const minimal = isMinimalStyle(cfg);

  const helpBtn = makePanelButton({
    style: ButtonStyle.Link,
    label: minimal ? 'help channel' : 'Help Channel',
    url: 'https://discord.com/channels/1517873528190402794/1521930164597035088',
    emojiStr: yey,
  });

  if (minimal) {
    return v2Panel({
      title: `${noted}   **hunt event notes**`,
      subtitle: 'multipliers, deadlines & ticket rules',
      body:
        `· catches **without gems** earn **2x reward**\n` +
        `· open a ticket within **6 hours** to claim **huntbot** drops\n` +
        `· rewards are **halved** for players with **radar lv. 40+**\n` +
        `· open claim tickets in <#1518260962711572480>\n` +
        `· hunts must be done inside **${guild.name}**\n` +
        `· do **not** ping staff inside tickets\n\n` +
        `-# ask questions in <#1521930164597035088>`,
      innerRows: [new ActionRowBuilder().addComponents(helpBtn)],
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  const body =
    `• Catches **without gems** earn **2x reward**.\n` +
    `• A ticket must be created within **6 hours** to claim your **HuntBot** drops.\n` +
    `• Rewards will be **half** for players with **Radar Lv. 40+**.\n` +
    `• Tickets can be opened in <#1518260962711572480>.\n` +
    `• Hunts must be done in **${guild.name}**.\n` +
    `• Do **not** ping staff inside tickets.\n\n` +
    `${sp}   **Still confused?** *Ask your doubts in <#1521930164597035088>.*\n\n` +
    `${loopDivider(cfg)}`;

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
  if (isMinimalStyle(cfg)) {
    return v2Panel({
      title: `${getEmoji(cfg, 'modWarn')}   **hunt event requirements**`,
      subtitle: 'eligibility & payout schedule',
      body:
        `· enable **neon catchlist** — run the pinned command in <#1544005665448665128>\n` +
        `· hold <@&1544212965098786846> to claim hunt rewards\n` +
        `· hold <@&1541783756786901012> to claim **huntbot** rewards\n` +
        `· tier payments are sent **weekly** — no ticket needed per catch`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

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
  const minimal = isMinimalStyle(cfg);

  const noteBtn = makePanelButton({
    style: ButtonStyle.Secondary,
    label: minimal ? 'note' : 'Note',
    customId: 'huntpanel:note',
    emojiStr: noted,
  });
  const reqBtn = makePanelButton({
    style: ButtonStyle.Secondary,
    label: minimal ? 'requirement' : 'Requirement',
    customId: 'huntpanel:req',
    emojiStr: warn,
  });

  if (minimal) {
    const manualSection =
      `**manual hunt**\n` +
      `${getEmoji(cfg, 'tierLegend')}   *legendary*  ·  **6,000** ${coin}/pet\n` +
      `${getEmoji(cfg, 'tierGem')}   *gem*  ·  **12,000** ${coin}/pet\n` +
      `${getEmoji(cfg, 'tierCP')}   *custom patreon*  ·  **60,000** ${coin}/pet\n` +
      `${getEmoji(cfg, 'tierFabled')}   *fabled*  ·  **250,000** ${coin}/pet\n` +
      `${getEmoji(cfg, 'tierHidden')}   *hidden*  ·  **650,000** ${coin}/pet\n` +
      `${getEmoji(cfg, 'tierDistorted')}   *distorted*  ·  **1,000,000** ${coin}/pet`;

    const huntBotSection =
      `**huntbot**\n` +
      `${getEmoji(cfg, 'tierCP')}   *custom patreon*  ·  **30,000** ${coin}/pet\n` +
      `${getEmoji(cfg, 'tierFabled')}   *fabled*  ·  **120,000** ${coin}/pet\n` +
      `${getEmoji(cfg, 'tierBot')}   *bot*  ·  **300,000** ${coin}/pet\n` +
      `${getEmoji(cfg, 'tierHidden')}   *hidden*  ·  **500,000** ${coin}/pet\n\n` +
      `-# read **note** & **requirement** below before participating · tracked weekly`;

    return v2Panel({
      title: `${sword}   **weekly hunt event**`,
      subtitle: 'manual hunt & huntbot bounties',
      sections: [manualSection, huntBotSection],
      innerRows: [new ActionRowBuilder().addComponents(noteBtn, reqBtn)],
      accentColor: getEmbedColor(cfg),
    });
  }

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

  if (isMinimalStyle(cfg)) {
    const specialSection =
      `**s-tier pets**\n` +
      `· **day 1**  ·  **30,000** ${coin}/pet   |   **day 2**  ·  **15,000** ${coin}/pet\n` +
      `· **day 3**  ·  **10,000** ${coin}/pet   |   **day 4+**  ·  **4,000** ${coin}/pet\n\n` +
      `**claiming s-tier drops**\n` +
      `· paid alongside weekly hunt payouts — see <#1518628251482980485>\n` +
      `· enable **neon catchlist** from <#1544005665448665128>`;

    const dropsSection =
      `**event drop rewards**\n` +
      `${ws}   **900+ weapon shards**  ·  **25,000** ${coin}\n` +
      `${flb}   **fabled lootbox**  ·  **20,000** ${coin}\n` +
      `${fstar}   **fabled special gem**  ·  **15,000** ${coin}\n` +
      `${rep}   **cookie**  ·  **10,000** ${coin}\n\n` +
      `**claiming event drops**\n` +
      `· open a **monthly event drops** ticket in <#1557279811209138256> with screenshot/msg\n` +
      `· requires <@&1541783260785287258> role · paid **daily before reset**`;

    return v2Panel({
      title: `${sTier}   **monthly special event**`,
      subtitle: 's-tier pet bounties & event drops',
      sections: [specialSection, dropsSection],
      footer: `track daily owos anytime with -s, /profile (-p), or /level (-lvl)`,
      accentColor: getEmbedColor(cfg),
    });
  }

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
  const minimal  = isMinimalStyle(cfg);

  const roleBtn = makePanelButton({
    style: ButtonStyle.Secondary,
    label: minimal ? 'bump ping role' : 'Bump Ping Role',
    customId: 'bumppanel:toggle',
    emojiStr: bump,
  });

  if (minimal) {
    const rewardsSection =
      `**bump rewards**\n` +
      `\`01.\`  **200,000** ${coin}   |   \`02.\`  **100,000** ${coin}   |   \`03.\`  **50,000** ${coin}\n\n` +
      `**claiming rules**\n` +
      `· top 3 must open a ticket in <#1518260962711572480> within **12 hours** after reset\n` +
      `· failing to claim in time forfeits the prize`;

    const roleSection =
      `**bump reminders**\n` +
      `· get pinged every **2 hours** when bump cooldown resets${roleId ? ` (<@&${roleId}>)` : ''}\n` +
      `· view standings anytime with \`-bumplb\` in ${bumpCh}`;

    return v2Panel({
      title: `${bump}   **bump rewards**`,
      subtitle: 'monthly prizes, claim rules & 2h reminders',
      sections: [rewardsSection, roleSection],
      innerRows: [new ActionRowBuilder().addComponents(roleBtn)],
      accentColor: getEmbedColor(cfg),
    });
  }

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

  if (isMinimalStyle(cfg)) {
    return v2Panel({
      title: `${getEmoji(cfg, 'scroll')}   **grinder rules**`,
      subtitle: 'weekly registered owo requirements',
      body:
        `· rankings use **registered owo** (\`w my owo l\`) on \`-lb w\` → **sort: rowo**\n` +
        `· maintain a **10:6 owo : hunt ratio** *(at least **600 hunts** per **1,000 owos**)*\n` +
        `· **#1 & #2** require **3,500+ rowo** each week (**1.5m** / **1m** cowoncy)\n` +
        `· **3 lucky rolls (#3–#10)** via \`w roll 10\` require **1,000+ rowo** (**250k** / **150k** / **100k**)\n` +
        `· rolling **1**, **2**, or an already-won rank rerolls until landing on **3–10**\n` +
        `· switch channels every **10–15m** & take a short break if silent-banned (\`-rowo\`)\n` +
        `· botting, macros, or ignoring captchas leads to disqualification\n` +
        `· breaking these rules may result in a **reduced or denied payout** at staff discretion\n` +
        `· rewards are based on your highest prize reached and **do not stack**`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  const body =
    `*Maintain a fair and consistent grind throughout the week. Please read all rules carefully before participating.*\n\n` +
    `${wf}   Rankings & payouts follow **Registered OwO** (\`w my owo l\`) sorted by **rOwO** on \`-lb w\`.\n` +
    `${wf}   Maintain a **10:6 OwO : Hunt ratio** — for every **1,000 OwOs**, you need at least **600 Hunts**.\n` +
    `${wf}   **Top 2 Bounties** require at least **3,500 Registered OwO** in the week (**1,500,000** & **1,000,000** cowoncy).\n` +
    `${wf}   **3 Lucky Roll Prizes** (\`w roll 10\` for ranks **#3–#10**) require at least **1,000 Registered OwO** (**250k**, **150k**, **100k**).\n` +
    `${wf}   If \`w roll 10\` lands on **1**, **2**, or a rank that already won, it is **rerolled** until landing on an eligible **3–10** spot.\n` +
    `${wf}   Switch channels every **10–15 minutes** and take a short break if OwO silent-bans your counting (see \`-rowo\`).\n` +
    `${wf}   Botting, automation, or ignoring CAPTCHAs/warnings results in disqualification.\n` +
    `${wf}   Breaking these rules may result in a **reduced or denied payout** at staff discretion.\n` +
    `${wf}   Rewards are based on your highest prize/tier reached and will replace lower rewards, **not stack** with them.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Grinder Rules', 'scroll'),
    subtitle: spacedSubtitle(cfg, 'Weekly Registered OwO Rules & Fair Play'),
    body,
    accentColor: getEmbedColor(cfg),
  });
}

function buildGrinderWeeklyComponents(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const lb1   = getEmoji(cfg, 'lb1');
  const lb2   = getEmoji(cfg, 'lb2');
  const lb3   = getEmoji(cfg, 'lb3');
  const wf    = getEmoji(cfg, 'whiteflame');
  const coin  = getEmoji(cfg, 'cowoncy');
  const est   = getEmoji(cfg, 'estimate');
  const yey   = getEmoji(cfg, 'yey');
  const noted = getEmoji(cfg, 'noted');

  if (isMinimalStyle(cfg)) {
    return v2Panel({
      title: `${getEmoji(cfg, 'seal')}   **weekly grinder event**`,
      subtitle: 'top 2 bounties + 3 lucky roll prizes',
      body:
        `**leaderboard top 2** *(min 3,500+ rowo)*\n` +
        `${lb1}   **#1 weekly**  ·  **1,500,000** ${coin} *(3,500+ rowo)*\n` +
        `${lb2}   **#2 weekly**  ·  **1,000,000** ${coin} *(3,500+ rowo)*\n\n` +
        `**3 lucky rolls (#3–#10 via \`w roll 10\`)** *(min 1,000+ rowo)*\n` +
        `${lb3}   **1st roll**  ·  **250,000** ${coin}\n` +
        `${wf}   **2nd roll**  ·  **150,000** ${coin}\n` +
        `${wf}   **3rd roll**  ·  **100,000** ${coin}\n` +
        `-# rolls on 1–2 (or repeats) reroll until landing on #3–#10\n\n` +
        `**checking standings**\n` +
        `· run \`w my owo l\` to register progress (\`-rowo\` for help)\n` +
        `· run \`-lb w\` and tap **sort: rowo** ${est}  ·  or \`-s w\`\n` +
        `· live top 10 updates in <#1557389986071056424>`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  const body =
    `*Weekly rewards based strictly on your **Registered OwO** (\`w my owo l\`) on the weekly leaderboard.*\n\n` +
    `### ${lb1}   ·   ***Leaderboard Top 2 (Min 3,500 rOwO)***\n\n` +
    `${lb1}   ***#1 Weekly***  ⋮  **1,500,000** ${coin} *(3,500+ rOwO)*\n` +
    `${lb2}   ***#2 Weekly***  ⋮  **1,000,000** ${coin} *(3,500+ rOwO)*\n\n` +
    `### ${lb3}   ·   ***3 Lucky Rolls on #3–#10 (Min 1,000 rOwO)***\n\n` +
    `• Runs \`w roll 10\` three times after weekly reset — **1 & 2** *(and repeat picks)* are **rerolled** until landing on **#3–#10**:\n` +
    `${lb3}   ***1st Roll***  ⋮  **250,000** ${coin} *(1,000+ rOwO)*\n` +
    `${wf}   ***2nd Roll***  ⋮  **150,000** ${coin} *(1,000+ rOwO)*\n` +
    `${wf}   ***3rd Roll***  ⋮  **100,000** ${coin} *(1,000+ rOwO)*\n\n` +
    `### ${noted}   ·   ***How To Check Weekly Standings***\n\n` +
    `• ${yey}   Use \`w my owo l\` to record **Registered OwO** (check \`-rowo\` if it stops counting).\n` +
    `• ${yey}   Run \`-lb w\` and tap **Sort: rOwO** ${est}, or check \`-s w\` and <#1557389986071056424>.\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, 'Weekly Grinders Event', 'crown'),
    subtitle: spacedSubtitle(cfg, 'Top 2 Bounties (3,500+ rOwO) & 3 Lucky Rolls (1,000+ rOwO)'),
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
  const est      = getEmoji(cfg, 'estimate');
  const scroll   = getEmoji(cfg, 'scroll');
  const crown    = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');
  const minimal  = isMinimalStyle(cfg);

  if (minimal) {
    const introSection =
      `**permanent weekly grinders event**\n` +
      `· register your owos with \`w my owo l\` in **${guild.name}** to rank up\n` +
      `· switch channels every **10–15 minutes** (or pause briefly) if owo silent-bans (\`-rowo\`)\n` +
      `· questions? ask in <#1521930164597035088>`;

    const weeklySection = v2Section(
      [`**weekly rewards & lucky rolls**\n· #1–#2 earn **1.5m** / **1m** *(3,500+ rowo)* · 3 \`w roll 10\` picks from #3–#10 earn **250k** / **150k** / **100k** *(1,000+ rowo)*`],
      makePanelButton({
        style: ButtonStyle.Secondary,
        label: 'weekly rewards',
        customId: 'grinderpanel:weekly',
        emojiStr: crown,
      }).toJSON()
    );

    const lbSection =
      `**leaderboard & weekly reset**\n` +
      `· resets every **monday 00:00 pt** — run \`-lb w\` → **sort: rowo** ${est}, \`-s w\`, or \`/profile\`\n` +
      `· live boards in <#1557389986071056424>`;

    const rulesBtn = makePanelButton({
      style: ButtonStyle.Danger,
      label: 'rules',
      customId: 'grinderpanel:rules',
      emojiStr: scroll,
    });
    const logsBtn = makePanelButton({
      style: ButtonStyle.Link,
      label: 'grinder logs',
      url: 'https://discord.com/channels/1517873528190402794/1557431402486829096',
      emojiStr: kittybow,
    });

    return v2Panel({
      bannerUrl: GRINDER_BANNER_URL,
      title: `${getEmoji(cfg, 'seal')}   **owo grinders event**`,
      subtitle: 'weekly top 2 + 3 lucky rolls (#3–#10)',
      sections: [introSection, weeklySection, lbSection],
      innerRows: [new ActionRowBuilder().addComponents(rulesBtn, logsBtn)],
      accentColor: getEmbedColor(cfg),
    });
  }

  const introSection =
    `### ${plove}   ·   ***Permanent Weekly Grinders Event***\n\n` +
    `• **Town Members, get ready to grind!** The permanent **Weekly Grinders Event** rewards dedicated **Registered OwO** grinders in **${guild.name}** *(daily grinder rewards are retired)*.\n` +
    `• Use \`w my owo l\` before and after grinding so your **Registered OwO** progress counts toward the weekly board (run \`-rowo\` to see how it works).\n` +
    `• **Important:** Switch channels every **10–15 minutes** (or take a quick break if OwO stops counting) to avoid a silent OwO ban.\n` +
    `• Any questions? Ask in <#1521930164597035088>. Good luck and happy grinding!`;

  const weeklySection = v2Section(
    [`### ${wf}   ·   ***Weekly Rewards & Lucky Rolls***\n*#1 & #2 win 1.5M / 1M (3,500+ rOwO) · 3 \`w roll 10\` winners from #3–#10 win 250K / 150K / 100K (1,000+ rOwO).*`],
    makePanelButton({
      style: ButtonStyle.Secondary,
      label: 'Weekly Rewards',
      customId: 'grinderpanel:weekly',
      emojiStr: crown,
    }).toJSON()
  );

  const lbSection =
    `### ${yey}   ·   ***Leaderboard & Weekly Reset***\n\n` +
    `• Resets every **Monday at 00:00 PT** — check anytime in <#1557389986071056424>, or run \`-lb w\` *(tap **Sort: rOwO** ${est})*, \`-s w\`, & \`/profile\`.\n` +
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
    subtitle: spacedSubtitle(cfg, 'Weekly Top 2 Bounties & 3 Lucky Rolls (#3–#10)'),
    sections: [introSection, weeklySection, lbSection],
    innerRows: [new ActionRowBuilder().addComponents(rulesBtn, logsBtn)],
    footer: `Weekly only · #1–#2 require 3,500+ rOwO · #3–#10 rolls require 1,000+ rOwO`,
    accentColor: getEmbedColor(cfg),
  });
}

async function handleGrinderPanelButton(interaction) {
  if (!interaction.guild) return;
  const action = interaction.customId.split(':')[1];
  const cfg = DB.getConfig(interaction.guild.id);
  if (action === 'daily') {
    const info = getEmoji(cfg, 'warn') || 'ℹ️';
    const base = buildGrinderWeeklyComponents(interaction.guild, cfg);
    return replyV2(
      interaction,
      [v2Notice(`${info}   Daily Grinder Rewards have ended — the **Grinders Event** is now **Weekly Only**.`, getEmbedColor(cfg))[0], ...base],
      { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
    );
  }
  const builders = {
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
  const minimal = isMinimalStyle(cfg);

  const dropChText = econCfg.drop_channel_id ? `<#${econCfg.drop_channel_id}>` : (minimal ? '*drop channel*' : '*Configured drop channel*');
  const dropRoleText = econCfg.drop_role_id ? ` (<@&${econCfg.drop_role_id}>)` : '';

  const pingBtn = makePanelButton({
    style: ButtonStyle.Secondary,
    label: minimal ? 'drop ping role' : 'Free Drop Ping Role',
    customId: 'econpanel:pingrole',
    emojiStr: bill,
  });

  if (minimal) {
    const minActivities = ECON_ACTIVITY_ORDER.map(key => {
      const src = econCfg.sources[key];
      if (!src.enabled) return `· **${src.label.toLowerCase()}**  —  *paused*`;
      if (key === 'cookie') return `· **${src.label.toLowerCase()}**  —  **+${fmt(src.reward)}** ${bill} *(\`w cookie ${targetOwnerId}\`)*`;
      if (key === 'clover') return `· **${src.label.toLowerCase()}**  —  **+${fmt(src.reward)}** ${bill} *(\`w clover ${targetOwnerId}\`)*`;
      return `· **${src.label.toLowerCase()}**  —  **+${fmt(src.reward)}** ${bill}`;
    }).join('\n');

    const minRarities = ECON_RARITY_ORDER.map(rKey => {
      const meta = ECON_RARITY_META[rKey];
      const src = econCfg.sources[meta.sourceKey];
      const rate = econCfg.rarities[rKey];
      const rewardText = src.enabled ? `**+${fmt(src.reward)}** ${bill}` : '*disabled*';
      return `${getEmoji(cfg, meta.emojiKey)}   **${meta.label.toLowerCase()}** *(${rate}%)*  ·  ${rewardText}`;
    }).join('\n');

    const earnSection =
      `**daily tasks**\n` +
      `${minActivities}\n\n` +
      `-# track daily progress in \`/earn\` · resets 00:00 pt`;

    const dropSection =
      `**random free drops**\n` +
      `${minRarities}\n\n` +
      `· spawns every **${econCfg.min_interval_min}m – ${econCfg.max_interval_min}m** in ${dropChText}${dropRoleText}\n` +
      `· first to tap **claim** collects the drop`;

    const convertSection =
      `**wallet & conversion**\n` +
      `· **1** ${bill} dike coin = **5,000** ${cw} cowoncy *(100 = 500,000)*\n` +
      (econCfg.transfers_enabled
        ? `· \`/wallet\` to convert at **100+**  ·  \`/give\` quiet transfer  ·  \`/gift\` present  ·  \`/mail\` claims`
        : `· \`/wallet\` to convert at **100+**  ·  \`/mail\` claims  ·  *player trading/gifting paused (staff gifts only)*`);

    return v2Panel({
      title: `${bill}   **dike coin economy**`,
      subtitle: 'daily tasks, free drops & conversion',
      sections: [earnSection, dropSection, convertSection],
      innerRows: [new ActionRowBuilder().addComponents(pingBtn)],
      accentColor: getEmbedColor(cfg),
    });
  }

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
    (econCfg.transfers_enabled
      ? `• Send quiet transfers with **` + '`/give`' + `**, wrap a present with **` + '`/gift`' + `** (**\`-gift\`**), and claim mails in ${mail} **` + '`-mail`' + `** (**\`/mail\`**).\n\n`
      : `• Claim Coin Mails in ${mail} **` + '`-mail`' + `** (**\`/mail\`**) · *Player trading/gifting is currently disabled (staff gifts only).*\n\n`) +
    `${loopDivider(cfg)}`;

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
  buildGrinderWeeklyComponents,
  buildGrinderRulesComponents,
  buildEconomyPanelComponents,
  handleHuntPanelButton,
  handleBumpPanelButton,
  handleGrinderPanelButton,
  handleEconPanelButton,
  postOrRefreshStaticPanel,
};
