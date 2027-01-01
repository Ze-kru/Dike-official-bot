'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../db');
const { BOT_NAME, PREFIX } = require('./constants');
const {
  getEmoji, getStyleEmoji, isMinimalStyle, isModSystemEnabled, getBanner, getEmbedColor, parseEmojiObject, loopDivider, spacedTitle, spacedSubtitle,
} = require('./utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Text, v2Separator, v2Section, v2Thumbnail, v2Media, v2Container, v2Payload,
} = require('./v2');

const PLAYER_PAGE_SIZE = 6;
const ADMIN_PAGE_SIZE = 7;

const PLAYER_CATEGORIES = [
  {
    id: 'general',
    label: 'General',
    emojiKey: 'sparkle',
    summary: 'Core commands open to everyone',
    commands: [
      { name: `${PREFIX}help  ·  /help`, desc: 'Open this interactive command list.' },
      { name: `/profile  (or ${PREFIX}profile · ${PREFIX}p)`, desc: 'View your personal Level, 60-day OwOs, Lifetime Server OwO, donor/boost perks, and Ping & gradient roles.' },
      { name: `/level view [user] · /level leaderboard  (or ${PREFIX}lvl [@user|id] · ${PREFIX}lvl lb)`, desc: 'Check 100-level Dike progress (for yourself or any player), progress bar, or rankings.' },
      { name: `/earnings [user]  (or ${PREFIX}earnings)`, desc: 'Check how much cowoncy you earned from server payout channels.' },
      { name: `${PREFIX}owo`, desc: 'Learn how `owo` / `uwu` tracking counts toward daily and weekly rewards.' },
      { name: `${PREFIX}rowo`, desc: 'Learn how Registered OwO (`w my owo l`), payouts & silent OwO bans work.' },
      { name: `${PREFIX}prizepool  (or ${PREFIX}pzl)`, desc: 'View the active lottery prize pool.' },
    ],
  },
  {
    id: 'economy',
    label: 'Economy',
    emojiKey: 'dikebill',
    summary: 'Dike Coins, drops, gifts & mail',
    commands: [
      { name: `/wallet  (or ${PREFIX}wallet)`, desc: 'View your Dike Coin balance & convert at 100+ coins (100 = 500k Cowoncy).' },
      { name: `/earn  (or ${PREFIX}earn)`, desc: 'Track daily tasks (Cookie, Clover & 500 Registered OwO) and free drop claims.' },
      { name: `/gift @user <amount> [msg]  (or ${PREFIX}gift)`, desc: 'Send Dike Coins wrapped like a real present with an unwrap reveal & gift note.' },
      { name: `/give @user <amount>  (or ${PREFIX}give)`, desc: 'Transfer Dike Coins quietly to another member.' },
      { name: `${PREFIX}mail  ·  /mail  (or ${PREFIX}mailbox)`, desc: 'Open your Mail inbox for Coin Mail, Pray/Curse & Private reward claims.' },
    ],
  },
  {
    id: 'giveaways',
    label: 'Giveaways',
    emojiKey: 'ggGiveaway',
    summary: 'Enter giveaways, drops & check odds',
    commands: [
      { name: 'Join / Claim & 🔍 Buttons', desc: 'Tap Join on any giveaway (or 🔍 to check requirements, bonus entries & your odds).' },
      { name: `/giveaway list  (or ${PREFIX}glist)`, desc: 'List all active and scheduled giveaways running in the server.' },
    ],
  },
  {
    id: 'stats',
    label: 'OwO Stats',
    emojiKey: 'milestone',
    summary: 'Personal stats & server leaderboards',
    commands: [
      { name: `${PREFIX}s  ·  ${PREFIX}s w  ·  ${PREFIX}s m`, desc: 'View your daily, weekly, or monthly OwO, Registered OwO, Hunt & Battle stats.' },
      { name: `${PREFIX}lb  ·  ${PREFIX}lb y · w · m [rowo]`, desc: 'Server leaderboards with My Rank & Sort: rOwO toggle buttons.' },
      { name: `${PREFIX}lb -oct 8  (or range -oct 8 -oct 15)`, desc: 'View a single date or custom date range leaderboard.' },
      { name: 'w my owo l', desc: 'Start or finish a Verified OwO Grind section using your OwO registered total.' },
      { name: `${PREFIX}rowo`, desc: 'Troubleshooting guide for Registered OwO payouts & silent OwO bans.' },
    ],
  },
  {
    id: 'donations',
    label: 'Donations',
    emojiKey: 'coin',
    summary: 'Donations & private donor perks',
    commands: [
      { name: `${PREFIX}donate me  ·  /donate me`, desc: 'View your tracked donation progress, unlocked tiers, and transfer history.' },
      { name: `${PREFIX}donatelb  ·  /donatelb  (or ${PREFIX}donate lb / ${PREFIX}dlb)`, desc: 'Check the server donation leaderboard.' },
      { name: `${PREFIX}private me · edit  ·  /private me · edit  (or ${PREFIX}prv)`, desc: 'View or customize your donor Private Channel & Custom Gradient Role.' },
    ],
  },
  {
    id: 'vouches',
    label: 'Vouches',
    emojiKey: 'seal',
    summary: 'Pending vouches & DM reminders',
    commands: [
      { name: `${PREFIX}vouch`, desc: 'Check your pending vouches, deadlines, and DM reminder status.' },
      { name: `${PREFIX}vouch reminder on/off`, desc: 'Turn DM notifications on or off when staff pays you.' },
    ],
  },
  {
    id: 'praycurse',
    label: 'Pray/Curse',
    emojiKey: 'pcevent',
    summary: 'Pray/Curse progress & mail claims',
    commands: [
      { name: `${PREFIX}ps`, desc: 'Check your active Pray/Curse progress, claims, and total earned.' },
      { name: `${PREFIX}mail  ·  /mail`, desc: 'Claim missed or ready Pray/Curse event rewards from your Mail inbox.' },
    ],
  },
  {
    id: 'bumplb',
    label: 'Bump LB',
    emojiKey: 'bumpWave',
    summary: 'Disboard bump rankings (bump channel)',
    commands: [
      { name: `${PREFIX}bumplb  ·  ${PREFIX}bump lb`, desc: 'View the weekly Disboard bump leaderboard (inside bump channel).' },
      { name: `${PREFIX}bumplb w / m / d`, desc: 'Switch between weekly, monthly, or daily bump boards.' },
    ],
  },
];

const ADMIN_CATEGORIES = [
  {
    id: 'theme',
    label: 'Theme/Emojis',
    emojiKey: 'sparkle',
    summary: 'Setup view, global colors, styles, banners & portal emojis',
    commands: [
      { name: `/setup view [section]  (or ${PREFIX}setup view)`, desc: 'Open the ungrouped interactive server configuration viewer.' },
      { name: '/setup color <hex|reset>', desc: 'Set the global embed accent color or reset to theme default.' },
      { name: '/setup style <gothic|softwhite|minimal>', desc: 'Switch bot-wide embed theme style (`gothic`, `softwhite`, or `minimal`) with zero pings.' },
      { name: '/setup banners set|clear <slot> [url]', desc: 'Customize or clear banner URLs (`help`, `vouch`, `leaderboard`, `hunt`, `lottery`, `bump`, `praycurse`, `config`, `roles`, `welcome`, `divider`).' },
      { name: '/setup emojis set|reset|list', desc: 'Override any Dike emoji slot with a custom emoji or reset to portal defaults.' },
    ],
  },
  {
    id: 'vouch',
    label: 'Vouch',
    emojiKey: 'seal',
    summary: 'Payout channels, vouch logs, pending checks & bans',
    commands: [
      { name: '/setup vouch payout|vouch-channel|log|staffrole|banrole|bantime', desc: 'Configure payout channels, vouch/log channels, staff/ban roles & ban duration.' },
      { name: `${PREFIX}v @player`, desc: 'Send a vouch reminder card pinging a player.' },
      { name: `${PREFIX}pending  (or ${PREFIX}vs / ${PREFIX}vouchstatus)`, desc: 'List all active and grace-period pending vouches.' },
      { name: `${PREFIX}banned`, desc: 'List all players currently holding an active vouch reward ban.' },
      { name: `${PREFIX}paid @player @staff <amount>`, desc: 'Manually log a payout if auto-detection missed it.' },
      { name: `${PREFIX}vouched <message_id> @player [pending_id]`, desc: 'Manually clear a pending vouch on a vouch message.' },
      { name: '/vouch-clear <id>', desc: 'Delete a pending vouch entry by ID and cancel its deadline timer.' },
      { name: `/spending  (or ${PREFIX}spending / ${PREFIX}spent)`, desc: 'View total server cowoncy payout spending across all tracked payouts.' },
      { name: `/earnings-scan  (or ${PREFIX}earnings scan [wipe])`, desc: 'Scan payout channel history one by one to rebuild player earnings.' },
      { name: `/earnings [@user]  (or ${PREFIX}earnings [@user])`, desc: 'Inspect any member\'s tracked payout earnings.' },
    ],
  },
  {
    id: 'bump',
    label: 'Bump & VC',
    emojiKey: 'bumpWave',
    summary: 'Disboard bump tracking, boards & persistent VC',
    commands: [
      { name: '/setup bump channel|role|board', desc: 'Set bump channel, 2h ping role, and live bump leaderboard channel.' },
      { name: `${PREFIX}bumplb [w|m|d]  (or ${PREFIX}bump lb)`, desc: 'View bump leaderboard inside the bump channel.' },
      { name: '/vc join <channel>', desc: 'Connect Dike to a voice channel and keep it online (Owner only).' },
    ],
  },
  {
    id: 'owo',
    label: 'OwO Tracker',
    emojiKey: 'milestone',
    summary: 'OwO leaderboards, daily/weekly roles & checks',
    commands: [
      { name: '/setup owo leaderboard|daily50|daily100|daily500|topg', desc: 'Set OwO LB channel, daily milestone roles (50/100/500), and Top Grinder role.' },
      { name: '/setup owo weeklyrole|weeklyduration|weeklylog|announce', desc: 'Set Weekly 500+ role, duration, log channel, and Monday announce channel.' },
      { name: `/daily-check  (or ${PREFIX}dailycheck / ${PREFIX}daily check)`, desc: 'Audit today\'s OwOs, grant missed daily roles & sync 500 Registered Economy reward.' },
      { name: `/weekly-check  (or ${PREFIX}weeklycheck / ${PREFIX}weekly check)`, desc: 'Preview Monday 500+ qualifiers, catch missed Mon–Wed roles & lift expired roles.' },
      { name: `/weekly-paid @player <amount>  (or ${PREFIX}weekly paid)`, desc: 'Send weekly 500+ vouch prompt, remove weekly role & log payout.' },
      { name: '/announce-test', desc: 'Preview next Monday\'s hunt payout announcement (no pings).' },
      { name: `${PREFIX}s @player [w|m]  ·  ${PREFIX}lb lm`, desc: 'Inspect another player\'s stats or view last month\'s leaderboard.' },
    ],
  },
  {
    id: 'grind',
    label: 'Grinding',
    emojiKey: 'estimate',
    summary: 'Grind alerts, grinder log & verified OwO tracking',
    commands: [
      { name: '/setup grind tracking|alert-toggle|alert-channel|log', desc: 'Toggle grind session tracking, 15m alerts, alert channel & grinder log.' },
      { name: '/setup grind verified-toggle <enabled>', desc: 'Turn Verified OwO Grind (`w my owo l`) tracking, reminders & LB stats ON/OFF.' },
      { name: '/setup grind verified-channels|verified-categories', desc: 'Add, remove, list, or clear channels/categories allowed for verified grind reminders.' },
    ],
  },
  {
    id: 'donations',
    label: 'Donations',
    emojiKey: 'coin',
    summary: 'Donation channel, donor tiers, LB & manual edits',
    commands: [
      { name: '/donate channel <ch> [recipient] [lb_ch]', desc: 'Set the donation channel, auto-scan history & create the Donation LB.' },
      { name: '/donate recipient [action] [user] [rescan]', desc: 'Add, remove, set, or list allowed founder recipients (Bot Owner only).' },
      { name: '/donate setup <threshold> <role> [desc] [ch_time] [role_time]', desc: 'Add or customize any donor tier amount, perk description & private reward times.' },
      { name: '/donate remove  ·  /donate add <donor> <amount>', desc: 'Remove a donor tier or manually add/subtract cowoncy from a donor total.' },
      { name: '/donate log <ch>  ·  /donate lb [ch]  ·  /donate status', desc: 'Configure donation log, move/refresh leaderboard, or inspect settings.' },
      { name: '/donate enable|disable  ·  /donate rescan|retry', desc: 'Pause/resume live tracking, rescan history, or re-sync tier roles.' },
      { name: `/donatelb  (or ${PREFIX}donatelb / ${PREFIX}dlb / ${PREFIX}donate lb)`, desc: 'Post/view the server donation leaderboard in chat.' },
    ],
  },
  {
    id: 'private',
    label: 'Private',
    emojiKey: 'softBowSatin',
    summary: 'Timed private channels & custom gradient roles',
    commands: [
      { name: '/private setup <category> [role_anchor] [log_ch]', desc: 'Configure private channels category, role hierarchy anchor & log channel.' },
      { name: '/private reward <tier_role> [channel_dur] [role_dur]', desc: 'Bind a donor role to timed private channel / custom role rewards.' },
      { name: `/private gift  (or ${PREFIX}prv gift @user ...)`, desc: 'Directly gift a private channel, custom role, or both to a member.' },
      { name: '/private extend <user> <type> <duration>  ·  /private revoke <user>', desc: 'Extend or revoke a member\'s active or banked private perks.' },
      { name: '/private list  ·  /private log  ·  /private notice', desc: 'List holders/banked perks, set log channel, or set reward claim alerts.' },
    ],
  },
  {
    id: 'economy',
    label: 'Economy',
    emojiKey: 'dikebill',
    summary: 'Dike Coins, drops, ignore list, set/wipe coins & mail',
    commands: [
      { name: '/economy view  ·  /economy setup', desc: 'View full economy config or set Free Drop channel, ping role & panel channel.' },
      { name: '/economy drop-config <enabled> <min> <max>', desc: 'Enable/disable Free Drops and set min/max interval in minutes.' },
      { name: `/economy trading <enabled>  (or ${PREFIX}trading <on|off>)`, desc: 'Enable/disable player-to-player coin transfers & gifts (staff can always use `/gift`).' },
      { name: '/economy drop-ignore <add|remove|list|clear> [user]', desc: 'Silently ignore specific users when they press Free Drop Claim buttons.' },
      { name: '/economy set-coins · /economy wipe-coins', desc: 'Set a member\'s Dike Coins balance or wipe balance (with optional stats reset).' },
      { name: '/economy source · /economy rarities', desc: 'Customize reward amounts (`cookie`, `clover`, `daily500` Registered, drops) & rarity odds.' },
      { name: '/economy next-drop · /economy spawn [rarity]', desc: 'Check next scheduled drop countdown or manually spawn a Free Drop.' },
      { name: '/economy mail-user · mail-role · mail-daily50 · send-all', desc: 'Deliver Coin Mails (`-mail`) to a user, role, Daily 50 qualifiers, or all members (send-all Owner).' },
      { name: `/wallet [@user] · /earn · /give · /gift (or ${PREFIX}gift)`, desc: 'Inspect any member\'s wallet, view daily earn progress, or send transfers/presents.' },
    ],
  },
  {
    id: 'giveaways',
    label: 'Giveaways',
    emojiKey: 'ggGiveaway',
    summary: 'Host giveaways, drops, templates & -w announcements',
    commands: [
      { name: '/giveaway create [prize] [dur] [winners] [donor] [ch] [tpl]', desc: 'Open Giveaway Studio (activity, age/stay, extra entries, claim timer, repeats, branding).' },
      { name: `/giveaway quick · drop  (or ${PREFIX}gstart / ${PREFIX}gdrop)`, desc: 'Instantly launch a timed giveaway or first-come-first-served Giveaway Drop.' },
      { name: `/giveaway end · reroll · edit  (or ${PREFIX}gend / ${PREFIX}greroll / ${PREFIX}gedit)`, desc: 'End early, reroll winners, or live-edit any giveaway via the Studio.' },
      { name: `/giveaway cancel · delete · fix · list  (or ${PREFIX}glist)`, desc: 'Cancel scheduled/active, delete message+record, repair stuck giveaway, or list active.' },
      { name: '/giveaway template <list|use|delete> [name] [ch]', desc: 'Manage saved giveaway templates and load them into Studio.' },
      { name: '/giveaway settings', desc: 'Set manager/creator roles, log channel, claim channel, defaults & DMs (reward ban 1538240107121999904 locked).' },
      { name: `${PREFIX}w [@users|reply]  ·  ${PREFIX}w claim #ch`, desc: 'Announce giveaway winners in Dike style or configure the claim ticket channel.' },
    ],
  },
  {
    id: 'leveling',
    label: 'Leveling',
    emojiKey: 'lb1',
    summary: 'Message leveling, Lv.5 role, resets, ignores & msg scan',
    commands: [
      { name: '/level view [@user]  ·  /level leaderboard', desc: 'Inspect member level progress or open the server level leaderboard.' },
      { name: '/level channel <ch|disable>', desc: 'Set or disable the level-up announcement channel.' },
      { name: '/level config [cooldown] [ignore_cmds] [enabled] [level5_role] [sync]', desc: 'Tune leveling cooldown, prefix exclusion, Lv.5 reward role & resync from stats.' },
      { name: '/level reset <user>  ·  /level ignore [user] [ignored] [reset_level]', desc: 'Reset a user\'s level to 0 or ignore/unignore their level progression.' },
      { name: `/message-scan  (or ${PREFIX}messagescan / ${PREFIX}msgscan)`, desc: 'Scan server message history to populate total message counts for levels & `/whois`.' },
    ],
  },
  {
    id: 'praycurse',
    label: 'Pray/Curse',
    emojiKey: 'pcevent',
    summary: 'Pray/Curse tracking, events & owner adjustments',
    commands: [
      { name: '/setup pc channel|payout|rate', desc: 'Configure Pray/Curse tracking channel, payout channel & cowoncy rate.' },
      { name: `/pc-payout  (or ${PREFIX}pcpayout / ${PREFIX}pcp)`, desc: 'Open the interactive PC Event payout menu to start/stop paying pending claims.' },
      { name: '/pc-event <type> <target> <goal>', desc: 'Start a new Pray/Curse event (flushes unpaid progress into Mail & payout queue).' },
      { name: '/pcadd <user> <count>  ·  /pcwipe', desc: 'Credit P/C progress manually or wipe all P/C data & active event (Owner only).' },
      { name: `${PREFIX}ps`, desc: 'Check Pray/Curse progress, claims & earnings.' },
    ],
  },
  {
    id: 'hunt',
    label: 'Hunt Event',
    emojiKey: 'sword',
    summary: 'Tiered animal catch bounty events',
    commands: [
      { name: `${PREFIX}hunt start <m|l|g>`, desc: 'Post the bounty card for Mytic (`m`), Legendary (`l`), or Gem (`g`).' },
      { name: `${PREFIX}hunt start test <m|l|g>`, desc: 'Run Hunt Event in test mode reading your own messages.' },
      { name: `${PREFIX}hunt unlock`, desc: 'Unlock the event channel so players can begin hunting.' },
      { name: `${PREFIX}hunt stop`, desc: 'Cancel the active Hunt Event early and lock the channel.' },
    ],
  },
  {
    id: 'lottery',
    label: 'Lottery',
    emojiKey: 'lotto',
    summary: 'Server cowoncy lottery & prize pool',
    commands: [
      { name: '/setup lottery channel|board|role|min-entry', desc: 'Set lottery channel, live board, entry role & minimum cowoncy entry.' },
      { name: `${PREFIX}lotto start  ·  ${PREFIX}lotto stop`, desc: 'Start or freeze lottery entry tracking.' },
      { name: `${PREFIX}lotto paid @winner <amount>`, desc: 'Announce the lottery winner, strip entry roles & reset pool.' },
      { name: `${PREFIX}prizepool add <amount>  (or ${PREFIX}pzl)`, desc: 'Add manual cowoncy to the current prize pool or view pool.' },
    ],
  },
  {
    id: 'boss',
    label: 'Boss-Lock',
    emojiKey: 'bossAlert',
    summary: 'Server-wide OwO Guild Boss lock & timers',
    commands: [
      { name: `/boss-lock lock [reason] [time]  (or ${PREFIX}bl)`, desc: 'Lock OwO Guild Boss server-wide & auto-sync OwO\'s timer.' },
      { name: `/boss-lock unlock [reason]  (or ${PREFIX}bu)`, desc: 'Unlock server-wide Boss-Lock early.' },
      { name: '/boss-lock status', desc: 'Inspect current Boss-Lock state, timer, channel & role.' },
      { name: '/boss-lock setup <channel>  ·  /boss-lock role [role|clear]', desc: 'Set boss fighting channel and authorized Boss-Lock role.' },
    ],
  },
  {
    id: 'vanity',
    label: 'Vanity Tag',
    emojiKey: 'starOut',
    summary: 'Server Tag tracking, role grant & ignores',
    commands: [
      { name: '/setup vanity role <role>', desc: 'Set the role automatically granted to members equipping the Server Tag.' },
      { name: '/setup vanity sync', desc: 'Re-sync all server members\' Vanity Tag role status right now.' },
      { name: '/setup vanity ignore-user <action> [user]', desc: 'Exclude specific users from Vanity Tag tracking.' },
    ],
  },
  {
    id: 'welcome',
    label: 'Welcome',
    emojiKey: 'plove',
    summary: 'Join welcome cards, quick ping role & color',
    commands: [
      { name: '/setup welcome channel <ch>', desc: 'Set the channel where Dike sends welcome cards on member join.' },
      { name: '/setup welcome pingrole [role|clear]', desc: 'Set an optional Quick Ping Grab role button on welcome cards.' },
      { name: '/setup welcome color <hex>', desc: 'Customize the welcome card embed accent color.' },
    ],
  },
  {
    id: 'boost',
    label: 'Boosters',
    emojiKey: 'utilityBoosting',
    summary: 'Boost congrats, perks panel & 2-boost rewards',
    commands: [
      { name: '/boost perks <channel>', desc: 'Post Boost Benefits panel and link `#booster-perks`.' },
      { name: '/boost channel [ch|disable]', desc: 'Set or disable custom booster congratulations announcements.' },
      { name: '/boost test [boosts] [user]', desc: 'Preview the 1-boost or 2-boost congratulations card.' },
      { name: '/boost grant <user> [boosts]  ·  /boost revoke <user>', desc: 'Manually grant 2-boost custom channel/role perks or revoke them.' },
      { name: '/boost extend <duration> [user]  ·  /boost status <user>', desc: 'Extend boost/grace deadline (or default extension) and inspect boost status.' },
    ],
  },
  {
    id: 'moderation',
    label: 'Moderation',
    emojiKey: 'modHammer',
    summary: 'Punishments, temprole, cases, appeals & staff perms',
    commands: [
      { name: `/ban · /unban · /softban · /kick  (or ${PREFIX}ban etc.)`, desc: 'Remove members with optional timed ban, 1m–7d purge, proof & DM appeal.' },
      { name: `/mute · /unmute · /warn  (or ${PREFIX}mute / ${PREFIX}timeout / ${PREFIX}warn)`, desc: 'Timeout or mute-role members, issue warnings with proof & toggle appeal.' },
      { name: `/temprole add|remove|list  (or ${PREFIX}temprole / ${PREFIX}tr)`, desc: 'Temporarily assign a role to multiple tagged members with auto-expiry.' },
      { name: `/warnings · /delwarn · /clearwarns · /modlogs · /case · /reason`, desc: 'Inspect or update numbered moderation cases and warning histories (also `-` prefix).' },
      { name: '/appeal toggle · accept · deny · list', desc: 'Toggle case appealability or approve/deny submitted user appeals.' },
      { name: `/lock · /unlock · /hide · /unhide · /slowmode · /purge · /nick`, desc: 'Lock/hide channels, set slowmode, bulk-delete messages (1–100) & edit nicks (also `-` prefix).' },
      { name: '/setup mod mod-role|admin-role|mute-role|immune-role|appeal-channel|appeal-defaults|view', desc: 'Configure mod/admin/mute/immune roles & appeal defaults.' },
      { name: '/setup action [action] [allowed]  ·  /setup admin add|remove|list|clear', desc: 'Toggle which mod actions Staffs can use, and manage Dike Admin roles.' },
    ],
  },
  {
    id: 'logs',
    label: 'Audit Logs',
    emojiKey: 'modInfo',
    summary: 'Event log channels & log ignore filters',
    commands: [
      { name: '/setup logs set <type> <channel>', desc: 'Set log channels for `actions`, `messages`, `roles`, `server`, `joins`, or `voice`.' },
      { name: '/setup logs clear <type>', desc: 'Disable a specific audit/event log channel.' },
      { name: '/setup logs ignore-role <add|remove|list|clear> [role]', desc: 'Ignore events involving specific roles in audit logs.' },
      { name: '/setup logs ignore-user <add|remove|list|clear> [user]', desc: 'Ignore events involving specific users in audit logs.' },
    ],
  },
  {
    id: 'selfroles',
    label: 'Self-Roles',
    emojiKey: 'roles',
    summary: 'Self-roles menu & reaction-role bindings',
    commands: [
      { name: '/roles post <channel>  ·  /roles refresh  ·  /roles view', desc: 'Post, live-refresh, or inspect the Self-Roles menu.' },
      { name: '/roles ping-add · ping-remove', desc: 'Add, update, or remove multi-toggle Ping roles.' },
      { name: '/roles exclusive-add · exclusive-remove · exclusive-req', desc: 'Manage single-select exclusive roles and required roles to pick them.' },
      { name: '/roles banner <url>  ·  /roles color <hex>', desc: 'Customize the Self-Roles banner image and embed accent color.' },
      { name: '/reaction-role add · remove · list · clear', desc: 'Bind roles to emoji reactions on any message (defaults to Dike vouched).' },
    ],
  },
  {
    id: 'panels',
    label: 'Panels/Stats',
    emojiKey: 'updates',
    summary: 'Server panels hub & live Server Stats board',
    commands: [
      { name: '/panel roadmap · role-info · rules · booster-perks · self-roles · economy · server-stats', desc: 'Post or move core server info & utility panels.' },
      { name: '/panel donation-perks [tier] [amount] [description] [channel_time] [role_time]', desc: 'Post Donation Perks panel and edit tier amounts, descriptions & private times in real time.' },
      { name: '/panel hunt-event · monthly-event · bump-event · grinder-event', desc: 'Post interactive event panels with buttons.' },
      { name: `/panel refresh [target]  (or ${PREFIX}refreshpanels · ${PREFIX}panel refresh)`, desc: 'Refresh all posted panels, leaderboards & live giveaways in-place without pinging.' },
      { name: '/server-stats post · color · refresh · staff-roles · disable', desc: 'Post & customize the live auto-updating Server Stats V2 board.' },
    ],
  },
  {
    id: 'minigames',
    label: 'Minigames',
    emojiKey: 'minigame',
    summary: 'Roll the Dice & Guess the Number games',
    commands: [
      { name: '/minigame dice start <range> <prize> [winning_number] [ch]', desc: 'Start a Roll the Dice button game with 5s cooldown & ±1 close alerts.' },
      { name: '/minigame dice stop [ch]', desc: 'Stop an active Roll the Dice game early.' },
      { name: '/minigame guess start <range> <prize> [num] [slowmode] [ch]', desc: 'Start Guess the Number (auto-unlocks channel with slowmode & locks on win).' },
      { name: '/minigame guess stop [ch]', desc: 'Stop Guess the Number early and lock the channel.' },
    ],
  },
  {
    id: 'tools',
    label: 'Tools',
    emojiKey: 'pin',
    summary: 'Say, whois, templates, stickies, dividers & ghost pings',
    commands: [
      { name: '/say <message> [channel] [reply_to] [allow_pings]', desc: 'Send a message as Dike (pings require Admin+).' },
      { name: '/whois [user]', desc: 'Inspect member account/join age, roles, donations, messages, wallet & staff check.' },
      { name: '/template create · send · edit · preview · list · delete', desc: 'Create, preview & send reusable embed or plain-text templates.' },
      { name: `${PREFIX}sticky [-e] [text]  ·  ${PREFIX}sticky off`, desc: 'Reply or pass text to stick a message (`-e` wraps in embed), or turn off.' },
      { name: `${PREFIX}d [number]`, desc: 'Send a random or numbered Dike divider image and delete your command.' },
      { name: '/ghost add · list · remove', desc: 'Schedule, list, or remove recurring ghost role pings.' },
    ],
  },
  {
    id: 'permissions',
    label: 'Access/Ignore',
    emojiKey: 'lockS',
    summary: 'Command access, channel ignores & owner reminders',
    commands: [
      { name: '/access grant <cmd> <role>  ·  /access revoke <cmd> <role>', desc: 'Grant or revoke role access to specific staff slash & prefix commands.' },
      { name: '/access list [cmd]  ·  /access clear [cmd]', desc: 'Inspect or clear role-based command permission overrides.' },
      { name: '/ignore set <category> <channel> <ignored>  ·  /ignore list', desc: 'Enable or disable any tracking module (`owotracking`, `economy`, etc.) per channel.' },
      { name: '/rem  ·  /reminder status|set-json|config|test', desc: 'Experimental OwO/Hunt-Battle/Pray toggles, cooldowns & custom JSON reminders (Owner only).' },
      { name: '/owo-custom panel|upload-json|config|sync-clear  (or -oc / -hc)', desc: 'Replace Owner Hunt & Battle messages with uploaded JSON & auto-synced Portal emojis (Owner only).' },
      { name: '/setup moderation <enabled>', desc: 'Master toggle to enable or disable all moderation commands & audit/server logging.' },
      { name: `/ahelp [category]  (or ${PREFIX}ahelp)`, desc: 'Open this full Staff & Admin command menu (or jump to any category).' },
    ],
  },
];

const HELP_ALIASES = {
  setup: 'theme',
  theme_banners: 'theme',
  vouchmgmt: 'vouch',
  vouch_bump: 'vouch',
  owotracker: 'owo',
  owo_grind: 'owo',
  pc: 'praycurse',
  lotto: 'lottery',
  selfroles: 'selfroles',
  roles: 'selfroles',
  utility: 'tools',
  access: 'permissions',
  ignore: 'permissions',
  ignores: 'permissions',
  reminders: 'permissions',
};

function resolveHelpCategory(categories, rawId) {
  const clean = String(rawId || '').trim().toLowerCase();
  if (!clean || clean === 'home') return 'home';
  const mapped = HELP_ALIASES[clean] || clean;
  return categories.some(c => c.id === mapped) ? mapped : 'home';
}

function buildCategoryButtonRows(categories, cfg, activeId, disabled = false) {
  const minimal = isMinimalStyle(cfg);
  const rows = [];
  for (let i = 0; i < categories.length; i += 5) {
    const chunk = categories.slice(i, i + 5);
    const row = new ActionRowBuilder();
    for (const cat of chunk) {
      const btn = new ButtonBuilder()
        .setCustomId(`help_tab:${cat.id}`)
        .setLabel(minimal ? cat.label.toLowerCase() : cat.label)
        .setStyle(cat.id === activeId ? ButtonStyle.Primary : ButtonStyle.Secondary)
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

function buildHelpComponents({ categories, activeId, page, isAdmin, botAvatarUrl, bannerUrl = null, cfg = null, disabled = false }) {
  const minimal = isMinimalStyle(cfg);
  const activeCat = activeId !== 'home' ? (categories.find(c => c.id === activeId) || categories[0]) : null;
  const headerIcon = activeCat
    ? getEmoji(cfg, activeCat.emojiKey)
    : getEmoji(cfg, isAdmin ? 'sword' : 'sparkle');
  const titleText = minimal
    ? `${headerIcon}   **${BOT_NAME.toLowerCase()} ${isAdmin ? 'staff ' : ''}help${activeCat ? `  ·  ${activeCat.label.toLowerCase()}` : ''}**`
    : (isAdmin ? spacedTitle(cfg, 'STAFF COMMANDS', 'sword') : spacedTitle(cfg, 'COMMAND LIST', 'crown'));
  const introText = minimal
    ? (activeCat
        ? activeCat.summary.toLowerCase()
        : (isAdmin ? 'pick any category below or via /ahelp category' : 'pick a category below'))
    : (isAdmin
        ? spacedSubtitle(cfg, `${BOT_NAME} — Pick any category below or via /ahelp category`)
        : spacedSubtitle(cfg, `${BOT_NAME} — Pick a category below`));

  const pageSize = isAdmin ? ADMIN_PAGE_SIZE : PLAYER_PAGE_SIZE;
  const inner = [];
  const compactHome = activeId === 'home' && categories.length > 15;

  if (bannerUrl && !minimal) {
    inner.push(v2Media(bannerUrl));
    inner.push(v2Separator(true, 1));
  }

  if (botAvatarUrl && !compactHome) {
    inner.push(v2Section([minimal ? titleText : `## ${titleText}`, `${minimal ? '-#' : '>'} ${introText}`], v2Thumbnail(botAvatarUrl)));
  } else {
    inner.push(v2Text(`${minimal ? titleText : `## ${titleText}`}\n${minimal ? '-#' : '>'} ${introText}`));
  }
  inner.push(v2Separator(!minimal, 1));

  const swirl = getStyleEmoji(cfg, 'swirlL', 'softBowSatin');
  const spark = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const star  = getStyleEmoji(cfg, 'starOut', 'softStarGlow');

  let totalPages = 1;
  let safePage = 0;

  if (activeId === 'home') {
    const listLines = categories.map(c =>
      minimal
        ? `· **${c.label.toLowerCase()}**  —  *${c.summary.toLowerCase()}*`
        : `${getEmoji(cfg, c.emojiKey)}   **${c.label}**   ⋮   *${c.summary}*`
    ).join('\n');
    inner.push(v2Text(
      minimal
        ? `**categories (${categories.length})**\n\n${listLines}`
        : `### ${swirl}   ·   *All Categories (${categories.length})*   ${spark}\n\n${listLines}\n\n${loopDivider(cfg)}`
    ));
    inner.push(v2Separator(true, 1));
    for (const rowJson of buildCategoryButtonRows(categories, cfg, activeId, disabled)) {
      inner.push(rowJson);
    }
    return [v2Container(inner, getEmbedColor(cfg))];
  }

  const cat = activeCat || categories[0];
  totalPages = Math.max(1, Math.ceil(cat.commands.length / pageSize));
  safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = cat.commands.slice(safePage * pageSize, safePage * pageSize + pageSize);
  const cmdText = slice.map(c => `${spark}   **${c.name}**\n${minimal ? '-#' : '›'} ${c.desc}`).join('\n\n');

  inner.push(v2Text(
    minimal
      ? cmdText
      : `### ${getEmoji(cfg, cat.emojiKey)}   ·   *${cat.label}*   ${star}\n-# ${cat.summary}\n\n${cmdText}\n\n${loopDivider(cfg)}`
  ));

  const components = [v2Container(inner, getEmbedColor(cfg))];

  const navRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('help_prev')
      .setLabel(minimal ? '‹ prev' : '◀')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled || safePage <= 0),
    new ButtonBuilder()
      .setCustomId('help_page')
      .setLabel(`${safePage + 1}/${totalPages}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId('help_next')
      .setLabel(minimal ? 'next ›' : '▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled || safePage >= totalPages - 1),
    new ButtonBuilder()
      .setCustomId('help_home')
      .setLabel(minimal ? 'all categories' : 'All Categories')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled),
  );
  components.push(navRow.toJSON());

  // For player help (only 8 categories = 2 rows), keep all category buttons visible on subpages too!
  if (!isAdmin) {
    for (const rowJson of buildCategoryButtonRows(categories, cfg, activeId, disabled)) {
      components.push(rowJson);
    }
  }

  return components;
}

async function sendHelpMenu(target, invokerId, client, isAdmin = false, initialCat = 'home') {
  const guildId      = target.guild?.id;
  const cfg          = guildId ? DB.getConfig(guildId) : null;
  const modEnabled   = isModSystemEnabled(cfg);
  const categories   = isAdmin
    ? (modEnabled ? ADMIN_CATEGORIES : ADMIN_CATEGORIES.filter(c => c.id !== 'moderation' && c.id !== 'logs'))
    : PLAYER_CATEGORIES;
  const botAvatarUrl = client.user?.displayAvatarURL({ extension: 'png', size: 256 }) || null;
  const bannerUrl    = getBanner(cfg, 'help');
  let activeId       = resolveHelpCategory(categories, initialCat);
  let page           = 0;
  const pageSize     = isAdmin ? ADMIN_PAGE_SIZE : PLAYER_PAGE_SIZE;

  const payload = v2Payload(
    buildHelpComponents({ categories, activeId, page, isAdmin, botAvatarUrl, bannerUrl, cfg }),
    { guildId }
  );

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
      return i.reply({
        content: `This isn't your command menu — run \`${PREFIX}${isAdmin ? 'ahelp' : 'help'}\` yourself.`,
        ephemeral: true,
      }).catch(() => {});
    }
    if (i.customId.startsWith('help_tab:')) {
      activeId = resolveHelpCategory(categories, i.customId.slice('help_tab:'.length));
      page = 0;
    } else if (i.customId === 'help_home') {
      activeId = 'home';
      page = 0;
    } else if (i.customId === 'help_prev') {
      page = Math.max(0, page - 1);
    } else if (i.customId === 'help_next') {
      const cat = categories.find(c => c.id === activeId);
      const totalPages = cat ? Math.max(1, Math.ceil(cat.commands.length / pageSize)) : 1;
      page = Math.min(totalPages - 1, page + 1);
    }
    const freshCfg = guildId ? DB.getConfig(guildId) : null;
    await i.update(v2Payload(
      buildHelpComponents({ categories, activeId, page, isAdmin, botAvatarUrl, bannerUrl: getBanner(freshCfg, 'help'), cfg: freshCfg }),
      { guildId }
    )).catch(() => {});
  });

  collector.on('end', () => {
    const freshCfg = guildId ? DB.getConfig(guildId) : null;
    sent.edit(v2Payload(
      buildHelpComponents({ categories, activeId, page, isAdmin, botAvatarUrl, bannerUrl: getBanner(freshCfg, 'help'), cfg: freshCfg, disabled: true }),
      { guildId }
    )).catch(() => {});
  });
}

module.exports = {
  PLAYER_CATEGORIES,
  ADMIN_CATEGORIES,
  resolveHelpCategory,
  sendHelpMenu,
};
