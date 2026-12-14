'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../db');
const { BOT_NAME, PREFIX } = require('./constants');
const {
  getEmoji, getStyleEmoji, getBanner, getEmbedColor, parseEmojiObject, loopDivider, spacedTitle, spacedSubtitle,
} = require('./utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  v2Text, v2Separator, v2Section, v2Thumbnail, v2Media, v2Container, v2Payload,
} = require('./v2');

const PAGE_SIZE = 5;

const PLAYER_CATEGORIES = [
  {
    id: 'general',
    label: 'General',
    emojiKey: 'sparkle',
    summary: 'Core commands open to everyone',
    commands: [
      { name: `${PREFIX}help`, desc: 'Open this interactive command list (also `/help`).' },
      { name: `/profile  (or ${PREFIX}profile · ${PREFIX}p)`, desc: 'View your personal Level, 60-day OwOs, donor/boost status, and toggle Ping & Perk gradient roles.' },
      { name: `/level view · /level leaderboard  (or ${PREFIX}lvl · ${PREFIX}lvl lb)`, desc: 'Check 100-level message progress, dot progress bar, or server level rankings.' },
      { name: `/earnings [user]  (or ${PREFIX}earnings)`, desc: 'Check how much cowoncy you have earned from server payout channels.' },
      { name: `/wallet  ·  /earn  ·  /give  ·  /gift  (or ${PREFIX}gift)`, desc: 'View Dike Coin balance & convert (100 = 500k Cowoncy), track daily tasks, transfer, or send a wrapped present.' },
      { name: `${PREFIX}mail`, desc: 'Open your Mail inbox for Pray/Curse claims, Coin Mail gifts, and Private rewards (also `-mailbox`, `/mail`).' },
      { name: `${PREFIX}donate me  ·  ${PREFIX}donatelb`, desc: 'View your tracked donation progress or check the donation leaderboard right here (also `-donate lb`, `/donatelb`).' },
      { name: `${PREFIX}private me  ·  ${PREFIX}private edit`, desc: 'View or customize your donor Private Channel & Custom Role (alias: `-prv`).' },
      { name: `${PREFIX}owo`, desc: 'Learn how `owo` / `uwu` tracking counts toward daily and weekly rewards.' },
      { name: `${PREFIX}prizepool`, desc: 'View the active lottery prize pool (alias: `-pzl`).' },
    ],
  },
  {
    id: 'stats',
    label: 'OwOStats',
    emojiKey: 'crown',
    summary: 'Personal stats & server leaderboards',
    commands: [
      { name: `${PREFIX}s`, desc: 'View your daily OwO, Hunt, and Battle stats with Today/Week/Month tabs.' },
      { name: `${PREFIX}s w  ·  ${PREFIX}s m`, desc: 'Jump straight to your weekly or monthly stats card.' },
      { name: `${PREFIX}lb`, desc: 'Today\'s OwO • Hunt • Battle leaderboard with a My Rank button.' },
      { name: `${PREFIX}lb y  ·  ${PREFIX}lb w  ·  ${PREFIX}lb m`, desc: 'Yesterday\'s, weekly, or monthly server leaderboard.' },
      { name: `${PREFIX}lb -oct 8`, desc: 'View a single date or date range (e.g. `-lb -oct 8 -oct 15`).' },
      { name: 'w my owo l', desc: 'Start or finish a Verified OwO Grind section using your OwO registered total.' },
    ],
  },
  {
    id: 'vouches',
    label: 'Vouches',
    emojiKey: 'seal',
    summary: 'Pending vouches & DM reminders',
    commands: [
      { name: `${PREFIX}vouch`, desc: 'Check your pending vouches, deadlines, and toggle DM reminders.' },
      { name: `${PREFIX}vouch reminder on/off`, desc: 'Turn DM notifications on or off when staff pays you.' },
    ],
  },
  {
    id: 'praycurse',
    label: 'PrayCurse',
    emojiKey: 'pcevent',
    summary: 'Pray/Curse progress & reward claims',
    commands: [
      { name: `${PREFIX}ps`, desc: 'Check your active Pray/Curse progress, claims, and total earned.' },
      { name: `${PREFIX}mail`, desc: 'Claim missed or ready Pray/Curse event rewards from your Mail inbox.' },
    ],
  },
  {
    id: 'bumplb',
    label: 'BumpLB',
    emojiKey: 'bumpWave',
    summary: 'Disboard bump rankings (bump channel)',
    commands: [
      { name: `${PREFIX}bumplb`, desc: 'View the weekly Disboard bump leaderboard (bump channel only).' },
      { name: `${PREFIX}bumplb w / m / d`, desc: 'Switch between weekly, monthly, or daily bump boards.' },
      { name: `${PREFIX}bump lb`, desc: 'Alias for `-bumplb` (supports `w`, `m`, `d`).' },
    ],
  },
];

const ADMIN_CATEGORIES = [
  {
    id: 'setup',
    label: 'Setup',
    emojiKey: 'updates',
    summary: 'Server configuration & channel ignores',
    commands: [
      { name: '/setup view', desc: 'View all configured channels, roles, banners, and active ignores.' },
      { name: '/setup vouch payout · vouch-channel · log · staffrole · banrole · bantime', desc: 'Configure payout tracking, vouch/log channels, staff/ban roles, and ban duration.' },
      { name: '/setup bump channel · role · board', desc: 'Configure Disboard bump channel, 2h ping role, and leaderboard channel.' },
      { name: '/setup owo leaderboard · daily50/100/500 · topg · weeklyrole/duration/log · announce', desc: 'Configure OwO leaderboards, daily/weekly milestone roles, and Monday announcements.' },
      { name: '/setup grind tracking · alert-toggle · alert-channel · log · verified-toggle · verified-channels · verified-categories', desc: 'Toggle grind tracking/alerts, toggle Verified OwO Grind on/off, and set reminder destinations.' },
      { name: '/setup welcome channel · pingrole · color', desc: 'Set the welcome channel, optional Quick Ping Grab role, and welcome embed color.' },
      { name: '/setup color  ·  /setup style', desc: 'Set global embed color or switch embed style (`gothic` / `softwhite`) with zero pings.' },
      { name: '/setup mod  ·  /setup logs', desc: 'Configure mod/mute roles, appeal channel, appeal defaults, and clean V2 audit log channels.' },
      { name: '/setup vanity role · sync · ignore-user', desc: 'Grant a role & log duration held on Server Tag changes, or ignore specific users.' },
      { name: '/setup banners set · clear', desc: 'Set or clear banner URLs (`help`, `vouch`, `leaderboard`, `hunt`, `lottery`, `bump`, `praycurse`, `config`, `roles`, `welcome`, `divider`).' },
      { name: '/setup emojis set · reset · list', desc: 'Bind uploaded Discord Dev Portal emojis to any Dike emoji slot (or reset to defaults).' },
      { name: '/ignore set · /ignore list', desc: 'Enable or disable specific tracking categories (`owotracking`, `grinding`, etc.) per channel.' },
    ],
  },
  {
    id: 'selfroles',
    label: 'SelfRoles',
    emojiKey: 'ribbonW',
    summary: 'Configurable multi-toggle & exclusive roles',
    commands: [
      { name: '/roles post · /roles refresh · /roles view', desc: 'Post, live-refresh, or inspect the Self-Roles panel.' },
      { name: '/roles ping-add · /roles ping-remove', desc: 'Add, update, or remove multi-toggle Ping roles.' },
      { name: '/roles exclusive-add · /roles exclusive-remove', desc: 'Add or remove single-select exclusive roles (picking one swaps out the previous).' },
      { name: '/roles exclusive-req', desc: 'Add, remove, or clear roles required to pick from the exclusive section.' },
      { name: '/roles banner · /roles color', desc: 'Change the Self-Roles banner image or accent color.' },
      { name: '/reaction-role add · remove · list · clear', desc: 'Bind one or multiple emoji reactions on any message to roles (defaults to Dike vouched emoji).' },
    ],
  },
  {
    id: 'vouchmgmt',
    label: 'VouchMgmt',
    emojiKey: 'checkBlk',
    summary: 'Staff vouch reminders, overrides & bans',
    commands: [
      { name: `${PREFIX}v @player`, desc: 'Send a vouch reminder card pinging a player.' },
      { name: `${PREFIX}pending  (or ${PREFIX}vs / ${PREFIX}vouchstatus)`, desc: 'List all active and grace-period pending vouches.' },
      { name: `${PREFIX}banned`, desc: 'List all players currently holding an active reward ban.' },
      { name: `${PREFIX}paid @player @staff <amount>`, desc: 'Manually log a payment if auto-detection missed it.' },
      { name: `${PREFIX}vouched <message_id> @player [pending_id]`, desc: 'Manually clear a pending vouch on a specific vouch message.' },
      { name: '/vouch-clear', desc: 'Delete a pending vouch entry by ID and cancel its deadline timer.' },
      { name: `/spending  (or ${PREFIX}spending)`, desc: 'View total server payout cowoncy spending across all tracked payouts (Staff+).' },
      { name: '/earnings-scan', desc: 'Scan all configured payout channels (one by one) to build player earnings totals (Admin+).' },
    ],
  },
  {
    id: 'owotracker',
    label: 'OwOTracker',
    emojiKey: 'milestone',
    summary: 'Weekly payouts, announcements & lookups',
    commands: [
      { name: `/weekly-paid  (or ${PREFIX}weekly paid @player <amount>)`, desc: 'Send a weekly 500+ vouch prompt, remove the weekly role, and log the payout.' },
      { name: '/announce-test', desc: 'Preview next Monday\'s hunt payout announcement here (no pings).' },
      { name: `/daily-check  (or ${PREFIX}dailycheck)`, desc: 'Check today\'s OwO stats across all players and award missed Daily 50 / 100 / 500 roles.' },
      { name: `/weekly-check  (or ${PREFIX}weeklycheck)`, desc: 'Preview upcoming Monday 500+ qualifiers, catch missed Mon–Wed awards, and lift post-Wed roles.' },
      { name: `${PREFIX}s @player [w|m]`, desc: 'Inspect another player\'s stats (includes Prev Month button).' },
      { name: `${PREFIX}lb lm`, desc: 'View last month\'s OwO • Hunt • Battle leaderboard (Admin/Owner).' },
    ],
  },
  {
    id: 'praycurse',
    label: 'PrayCurse',
    emojiKey: 'pcevent',
    summary: 'Pray/Curse event setup & owner tools',
    commands: [
      { name: '/setup pc channel · payout · rate', desc: 'Configure pray/curse tracking channel, payout channel, and rate.' },
      { name: '/pc-event', desc: 'Start a new pray/curse event (flushes unpaid progress from any active event).' },
      { name: '/pcadd', desc: 'Manually credit pray/curse progress to a player (Owner only).' },
      { name: '/pcwipe', desc: 'Wipe all pray/curse progress, claims, earnings, and active event (Owner only).' },
    ],
  },
  {
    id: 'hunt',
    label: 'HuntEvents',
    emojiKey: 'sword',
    summary: 'Tiered animal catch bounty events',
    commands: [
      { name: `${PREFIX}hunt start <m|l|g>`, desc: 'Post the bounty card for mytic (`m`), legendary (`l`), or gem (`g`).' },
      { name: `${PREFIX}hunt start test <m|l|g>`, desc: 'Test mode — reads your own messages instead of the OwO bot.' },
      { name: `${PREFIX}hunt unlock`, desc: 'Unlock the event channel so players can begin hunting.' },
      { name: `${PREFIX}hunt stop`, desc: 'Cancel the active hunt event early and lock the channel.' },
    ],
  },
  {
    id: 'lottery',
    label: 'Lottery',
    emojiKey: 'lotto',
    summary: 'Lottery entry tracking & minimum entry',
    commands: [
      { name: '/setup lottery channel · board · role · min-entry', desc: 'Set lottery channel, board, entry role, and minimum entry threshold.' },
      { name: `${PREFIX}lotto start  ·  ${PREFIX}lotto stop`, desc: 'Start or freeze lottery entry tracking.' },
      { name: `${PREFIX}lotto paid @winner <amount>`, desc: 'Announce the winner, strip entry roles, and reset the pool.' },
      { name: `${PREFIX}prizepool add <amount>`, desc: 'Manually add cowoncy to the current prize pool.' },
    ],
  },
  {
    id: 'donations',
    label: 'Donations & Private',
    emojiKey: 'coin',
    summary: 'Donation tracking, tiers & timed private perks',
    commands: [
      { name: '/donate channel · recipient · lb · rescan', desc: 'Set the single donation channel + recipient (auto-scans full history & creates LB).' },
      { name: '/donate setup · remove · add · log · status · enable/disable', desc: 'Configure stacking tier roles (amount, description, channel/role times), manual adjustments, and tracking.' },
      { name: '/private setup · reward · extend · revoke · list · log · notice', desc: 'Configure and manage timed private channels & custom gradient roles.' },
      { name: `/private gift  (or ${PREFIX}prv gift @user ...)`, desc: 'Gift or extend a member\'s private channel or custom role duration (Admin/Owner).' },
    ],
  },
  {
    id: 'moderation',
    label: 'Moderation',
    emojiKey: 'modHammer',
    summary: 'Punishments, appeals, channel lock & purge',
    commands: [
      { name: `/ban  ·  /unban  ·  /softban  ·  /kick  (or ${PREFIX}ban etc.)`, desc: 'Remove members with optional timed duration, 1m–7d message purge, proof, and DM appeal toggle.' },
      { name: `/mute  ·  /unmute  ·  /warn  (or ${PREFIX}mute / ${PREFIX}warn)`, desc: 'Timeout or mute-role members, issue warnings with proof, and toggle appealability.' },
      { name: '/appeal toggle · accept · deny · list', desc: 'Manage and review user punishment appeals for warns, mutes, and bans.' },
      { name: `/case  ·  /reason  ·  /warnings  ·  /delwarn  ·  /clearwarns  ·  /modlogs`, desc: 'Inspect or update numbered moderation cases and player histories.' },
      { name: `/lock  ·  /unlock  ·  /hide  ·  /unhide  ·  /slowmode  ·  /purge  ·  /nick`, desc: 'Lock/hide channels, set slowmode, bulk-delete messages (1–100), and edit nicknames.' },
      { name: `/temprole add · remove · list  (or ${PREFIX}temprole add @role <dur> @users... [reason])`, desc: 'Temporarily grant a role to one or multiple members with automatic expiry and audit logging.' },
      { name: '/setup action [action] [allowed]', desc: 'Choose which moderation actions Staffs can use (defaults to Mute, Warn & Cases; Admins can toggle any).' },
      { name: '/setup admin add · remove · list · clear', desc: 'Grant or revoke Dike Admin roles (full moderation permissions + `/setup action` access).' },
      { name: '/setup mod immune-role', desc: 'Add/remove roles immune to all moderation commands (auto-deletes blocked warning in 3s).' },
      { name: '/setup logs ignore-role · ignore-user', desc: 'Exclude specific roles or users from audit/event logs (Admin/Owner only).' },
    ],
  },
  {
    id: 'utility',
    label: 'Utility',
    emojiKey: 'globe',
    summary: 'Dividers, stickies, ghost pings & VC',
    commands: [
      { name: `${PREFIX}d [number]`, desc: 'Send a random or numbered divider image and delete your command.' },
      { name: `${PREFIX}w [@users]  (or reply to bot message with ${PREFIX}w)`, desc: 'Announce giveaway winners in Dike style with claim ticket channel & deadline (`-w claim #ch` sets channel).' },
      { name: `/giveaway create · quick · drop · end · reroll · edit · list · template · settings`, desc: 'Host giveaways & drops (roles, level/msgs/OwO, account/server age, extra entries, claim timeout, repeating, custom msgs; `-gstart`, `-gdrop`, `-gend`, `-greroll`, `-glist`).' },
      { name: `/minigame dice start · stop`, desc: 'Host a Roll the Dice button game (range, compulsory prize, optional number, 5s cooldown & ±1 close alerts).' },
      { name: `/minigame guess start · stop`, desc: 'Configure & start Guess the Number (auto-unlocks channel with slowmode, auto-locks & celebrates winner).' },
      { name: `${PREFIX}sticky [-e]  ·  ${PREFIX}sticky off`, desc: 'Reply (or pass text) to stick a plain message, or add `-e` at the end for an embed (Staff+).' },
      { name: `/say  ·  /whois  ·  /template  ·  /message-scan`, desc: 'Send messages as Dike, inspect members, manage templates, or scan server message history (Admin+).' },
      { name: `/server-stats post · color · refresh · staff-roles · disable`, desc: 'Post & customize the live auto-updating Server Stats V2 embed (Admin+).' },
      { name: `/panel roadmap · role-info · donation-perks · rules · hunt-event · monthly-event · bump-event · grinder-event · economy · booster-perks · self-roles · server-stats · refresh`, desc: 'Organized hub to post or refresh all Dike server info & perk panels in one place (Admin+).' },
      { name: `/economy view · setup · drop-config · drop-ignore · set-coins · wipe-coins · source · rarities · next-drop · spawn · mail-user · mail-role · mail-daily50 · send-all`, desc: 'Configure Dike Coin drops, ignore drop claimers, set/wipe coins, check/spawn drops & send Coin Mails (Staff+/Admin+/Owner).' },
      { name: `/boost perks · channel · test · grant · revoke · extend · status`, desc: 'Post Boost Benefits panel, congrats channel, 7d grace period & 2-boost management (Admin+).' },
      { name: `/level channel · config · reset · ignore  ·  /access grant · revoke · list · clear`, desc: 'Configure leveling, reset or level-ignore users, and manage role command access (Admin+).' },
      { name: `/boss-lock  (or ${PREFIX}bl / ${PREFIX}bu)`, desc: 'Server-wide OwO Guild Boss lock, auto-timer sync, `/boss-lock setup` (unlock channel) & `/boss-lock role`.' },
      { name: '/ghost add · /ghost list · /ghost remove', desc: 'Schedule, list, or remove recurring ghost role pings (Admin/Owner).' },
      { name: '/vc join', desc: 'Join a voice channel and stay connected while Dike is online (Owner only).' },
      { name: '/rem  ·  /reminder status · set-json · config · test', desc: 'Experimental OwO (10s), Hunt/Battle (15s) & Pray (5m) On/Off toggles & custom JSON reminders (Owner only).' },
    ],
  },
];

function buildHelpComponents({ categories, activeId, page, isAdmin, botAvatarUrl, bannerUrl = null, cfg = null, disabled = false }) {
  const titleText = isAdmin
    ? spacedTitle(cfg, 'STAFF COMMANDS', 'sword')
    : spacedTitle(cfg, 'COMMAND LIST', 'crown');
  const introText = isAdmin
    ? spacedSubtitle(cfg, `${BOT_NAME} — Staff, Admin & Owner`)
    : spacedSubtitle(cfg, `${BOT_NAME} — Pick a category below`);

  const inner = [];
  if (bannerUrl) {
    inner.push(v2Media(bannerUrl));
    inner.push(v2Separator(true, 1));
  }

  const headerSection = botAvatarUrl
    ? v2Section([`## ${titleText}`, `> ${introText}`], v2Thumbnail(botAvatarUrl))
    : v2Text(`## ${titleText}\n> ${introText}`);

  inner.push(headerSection, v2Separator(true, 1));

  let totalPages = 1;
  let safePage = 0;

  const swirl = getStyleEmoji(cfg, 'swirlL', 'softBowSatin');
  const spark = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const star  = getStyleEmoji(cfg, 'starOut', 'softStarGlow');

  if (activeId === 'home') {
    const listLines = categories.map(c =>
      `${getEmoji(cfg, c.emojiKey)}   **${c.label}**   ⋮   *${c.summary}*`
    ).join('\n\n');
    inner.push(v2Text(
      `### ${swirl}   ·   *Categories*   ${spark}\n\n${listLines}\n\n${loopDivider(cfg)}`
    ));
  } else {
    const cat = categories.find(c => c.id === activeId) || categories[0];
    totalPages = Math.max(1, Math.ceil(cat.commands.length / PAGE_SIZE));
    safePage = Math.max(0, Math.min(page, totalPages - 1));
    const slice = cat.commands.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
    const cmdText = slice.map(c => `${spark}   **${c.name}**\n› ${c.desc}`).join('\n\n');
    inner.push(v2Text(
      `### ${getEmoji(cfg, cat.emojiKey)}   ·   *${cat.label}*   ${star}\n\n${cmdText}`
    ));
  }

  const dividerUrl = getBanner(cfg, 'divider');
  if (dividerUrl) inner.push(v2Media(dividerUrl));
  else inner.push(v2Separator(true, 1));

  const homeEmoji = parseEmojiObject(getStyleEmoji(cfg, 'crown', 'softBunnyHeart'));
  const selectMenu = new StringSelectMenuBuilder()
    .setCustomId('help_cat')
    .setPlaceholder('Choose a category')
    .setDisabled(disabled)
    .addOptions([
      {
        label: 'Home — All Categories',
        value: 'home',
        ...(homeEmoji ? { emoji: homeEmoji } : {}),
        default: activeId === 'home',
      },
      ...categories.map(c => {
        const em = parseEmojiObject(getEmoji(cfg, c.emojiKey));
        return {
          label: c.label,
          value: c.id,
          ...(em ? { emoji: em } : {}),
          description: c.summary.slice(0, 95),
          default: c.id === activeId,
        };
      }),
    ]);

  inner.push(new ActionRowBuilder().addComponents(selectMenu).toJSON());

  const components = [v2Container(inner, getEmbedColor(cfg))];

  if (activeId !== 'home') {
    const navRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('help_prev')
        .setLabel('◀')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled || safePage <= 0),
      new ButtonBuilder()
        .setCustomId('help_page')
        .setLabel(`${safePage + 1}/${totalPages}`)
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId('help_next')
        .setLabel('▶')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled || safePage >= totalPages - 1),
      new ButtonBuilder()
        .setCustomId('help_home')
        .setLabel('Home')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
    );
    components.push(navRow.toJSON());
  }

  return components;
}

async function sendHelpMenu(target, invokerId, client, isAdmin = false, initialCat = 'home') {
  const categories   = isAdmin ? ADMIN_CATEGORIES : PLAYER_CATEGORIES;
  const botAvatarUrl = client.user?.displayAvatarURL({ extension: 'png', size: 256 }) || null;
  const guildId      = target.guild?.id;
  const cfg          = guildId ? DB.getConfig(guildId) : null;
  const bannerUrl    = getBanner(cfg, 'help');
  let activeId = initialCat;
  let page = 0;

  const payload = v2Payload(
    buildHelpComponents({ categories, activeId, page, isAdmin, botAvatarUrl, bannerUrl, cfg })
  );

  let sent;
  if (typeof target.reply === 'function' && typeof target.deferred === 'boolean') {
    sent = await (target.deferred || target.replied ? target.editReply(payload) : target.reply({ ...payload, fetchReply: true })).catch(() => null);
  } else {
    sent = await target.channel.send(payload).catch(() => null);
  }
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ time: 120_000 });

  collector.on('collect', async (i) => {
    if (i.user.id !== invokerId) {
      return i.reply({ content: "This isn't your command menu — run `-help` yourself.", ephemeral: true }).catch(() => {});
    }
    if (i.isStringSelectMenu() && i.customId === 'help_cat') {
      activeId = i.values[0] || 'home';
      page = 0;
    } else if (i.customId === 'help_home') {
      activeId = 'home';
      page = 0;
    } else if (i.customId === 'help_prev') {
      page = Math.max(0, page - 1);
    } else if (i.customId === 'help_next') {
      const cat = categories.find(c => c.id === activeId);
      const totalPages = cat ? Math.max(1, Math.ceil(cat.commands.length / PAGE_SIZE)) : 1;
      page = Math.min(totalPages - 1, page + 1);
    }
    const freshCfg = guildId ? DB.getConfig(guildId) : null;
    await i.update(v2Payload(
      buildHelpComponents({ categories, activeId, page, isAdmin, botAvatarUrl, bannerUrl: getBanner(freshCfg, 'help'), cfg: freshCfg })
    )).catch(() => {});
  });

  collector.on('end', () => {
    const freshCfg = guildId ? DB.getConfig(guildId) : null;
    sent.edit(v2Payload(
      buildHelpComponents({ categories, activeId, page, isAdmin, botAvatarUrl, bannerUrl: getBanner(freshCfg, 'help'), cfg: freshCfg, disabled: true })
    )).catch(() => {});
  });
}

module.exports = {
  PLAYER_CATEGORIES,
  ADMIN_CATEGORIES,
  sendHelpMenu,
};
