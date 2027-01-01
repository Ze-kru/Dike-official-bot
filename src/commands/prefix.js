'use strict';

const DB = require('../../db');
const {
  OWNER_ID, PREFIX, HUNT_TIER_ALIASES, COLOR_SUCCESS, COLOR_WARNING,
} = require('../constants');
const {
  fmt, fmtDuration, parseAmount, tryDelete, getStyle, isModSystemEnabled,
  isOwner, isOwnerOrAdmin, isAuthorized, isBossLockAuthorized, hasCommandAccess,
  getPTDateParts, dayKey, listDayKeys,
} = require('../utils');
const { v2Notice, v2Panel, v2Payload, sendV2 } = require('../v2');
const { sendHelpMenu } = require('../help');
const { sendConfigView } = require('../configView');
const {
  confirmVouch, scheduleVouchDeadline,
  sendVouchStatus, sendPendingList, sendBannedList, buildVouchPromptCard,
} = require('../features/vouch');
const { sendInteractiveBumpLeaderboard } = require('../features/bump');
const {
  sendStatsCard, sendOwoLeaderboard, buildOwoHelpComponents, buildRegisteredOwoHelpComponents,
  runDailyOwoCheck, buildDailyCheckPanel, runWeeklyOwoCheck, buildWeeklyCheckPanel, markWeeklyRewardPaid,
} = require('../features/owo');
const {
  scanGuildMessageHistory, buildMessageScanProgressPanel, requestStopMessageScan,
} = require('../features/messages');
const { sendPcStatus, openPcPayoutMenu } = require('../features/prayCurse');
const { sendMailBox } = require('../features/mail');
const { registerSlashCommandsForGuild } = require('./slash');
const {
  sendDonationMeCard, sendDonationLeaderboardCard,
  getDonationRecipientIds, setDonationRecipients, scanDonationChannelHistory, refreshDonationPanelsNow,
} = require('../features/donations');
const { sendEarningsCard, sendServerSpendingCard, scanPayoutChannelsHistory } = require('../features/earnings');
const { buildWalletComponents, buildEarnComponents, handleGiveCoins, handleGiftCoins, getEconConfig, saveEconConfig } = require('../features/economy');
const { syncPrivateMember, handlePrivatePrefixCommand } = require('../features/privateRewards');
const { handleModPrefixCommand } = require('../features/moderation');
const { handleGiveawayPrefixCommand } = require('../features/giveaways');
const {
  DEFAULT_BOSS_REASON, activateBossLock, disableBossLock, buildBossStatusPanel,
} = require('../features/bossLock');
const {
  startHuntEvent, endHuntEvent, unlockHuntEventChannel,
} = require('../features/huntEvent');
const {
  buildPrizePoolComponents, refreshLotteryBoard, announceLotteryWinner,
} = require('../features/lottery');
const { handleStickyCommand } = require('../features/sticky');
const { handleDividerCommand } = require('../features/utility');
const { refreshAllPanelsDetailed } = require('../features/styleRefresh');
const { postOrRefreshStaticPanel } = require('../features/serverPanels');
const { handleWinnerCommand } = require('../features/winner');
const {
  syncGuildLevelsFromMessageStats, handleLevelCardReply, handleLevelLeaderboardReply,
} = require('../features/leveling');
const { sendProfileCard } = require('../features/profile');
const {
  SYNC_PREFIX, clearAllSyncedPortalEmojis, buildOwoCustomStatusPanel,
} = require('../features/owoCustomizer');

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

async function handlePrefixCommand(client, message, cfg) {
  if (!message.content.startsWith(PREFIX)) return;

  const args    = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const command = (args.shift() || '').toLowerCase();
  if (!command) return;

  const gid = message.guild.id;

  // ── Bump LB (bump channel only) ───────────────────────────────
  if (cfg?.bump_channel_id && message.channel.id === cfg.bump_channel_id) {
    if (command === 'bumplb' || (command === 'bump' && args[0]?.toLowerCase() === 'lb')) {
      if (command === 'bump') args.shift();
      const pArg = (args[0] || '').toLowerCase();
      let period = 'weekly';
      if (pArg === 'm' || pArg === 'monthly') period = 'monthly';
      else if (pArg === 'd' || pArg === 'daily') period = 'daily';
      return sendInteractiveBumpLeaderboard(message, period);
    }
    return;
  }

  // ── Open Player Commands ──────────────────────────────────────
  if (command === 'help') {
    return sendHelpMenu(message, message.author.id, client, false, args[0] || 'home');
  }

  if (command === 'profile' || command === 'p') {
    // Personal profile only — never allow viewing another member's profile card
    return sendProfileCard(message, message.author, message.member);
  }

  if (command === 'wallet') {
    const targetUser = message.mentions.users.first() || message.author;
    if (targetUser.id !== message.author.id && !isAuthorized(message.member, cfg)) {
      return sendV2(message.channel, v2Notice('❌ Only staff or admins can inspect another member\'s wallet.'));
    }
    return sendV2(
      message.channel,
      buildWalletComponents(message.guild, targetUser, cfg, { readOnly: targetUser.id !== message.author.id }),
      { allowedMentions: { parse: [] }, guildId: gid }
    );
  }

  if (command === 'earn') {
    return sendV2(message.channel, buildEarnComponents(message.guild, message.member || message.author, cfg), {
      allowedMentions: { parse: [] },
      guildId: gid,
    });
  }

  if (command === 'give') {
    const targetUser = message.mentions.users.first();
    const numArg = args.find(a => /^\d+$/.test(a));
    if (!targetUser || !numArg) {
      return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}give @user <amount>\` (or \`/give\`).`));
    }
    return handleGiveCoins(message, message.author, targetUser, parseInt(numArg, 10));
  }

  if (command === 'gift') {
    let targetUser = message.mentions.users.first() || null;
    let targetTokenIdx = -1;
    if (!targetUser) {
      for (let i = 0; i < args.length; i++) {
        const m = String(args[i] || '').match(/^(?:<@!?(\d{17,20})>|(\d{17,20}))$/);
        if (m) {
          targetUser = await client.users.fetch(m[1] || m[2]).catch(() => null);
          if (targetUser) {
            targetTokenIdx = i;
            break;
          }
        }
      }
    } else {
      targetTokenIdx = args.findIndex(a => {
        const m = String(a || '').match(/^<@!?(\d{17,20})>$/);
        return (m && m[1] === targetUser.id) || String(a || '').trim() === targetUser.id;
      });
    }

    const amountTokenIdx = args.findIndex((a, idx) => idx !== targetTokenIdx && /^\d+$/.test(a));
    if (!targetUser || amountTokenIdx === -1) {
      return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}gift @user <amount> [gift message]\` (or \`/gift\`).`));
    }
    const amount = parseInt(args[amountTokenIdx], 10);
    const note = args
      .filter((_, idx) => idx !== targetTokenIdx && idx !== amountTokenIdx)
      .join(' ')
      .trim();
    return handleGiftCoins(message, message.author, targetUser, amount, note);
  }

  if (command === 'trading' || command === 'econtrade') {
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice('❌ Only admins or the server owner can toggle Dike Coin trading.'));
    }
    const arg = (args[0] || '').toLowerCase();
    let next;
    if (['on', 'enable', 'enabled', 'true', 'yes', '1'].includes(arg)) next = true;
    else if (['off', 'disable', 'disabled', 'false', 'no', '0'].includes(arg)) next = false;
    else next = !getEconConfig(gid).transfers_enabled;

    saveEconConfig(gid, { transfers_enabled: next });
    await postOrRefreshStaticPanel(message.guild, 'economy').catch(() => {});
    return sendV2(
      message.channel,
      v2Notice(
        next
          ? '✅ **Dike Coin Trading & Gifting Enabled** — players can now transfer and gift coins among themselves.'
          : '🔒 **Dike Coin Trading & Gifting Disabled** — players can no longer trade or gift coins among themselves *(staff can still use `/gift` and `-gift`)*.',
        next ? COLOR_SUCCESS : COLOR_WARNING
      )
    );
  }

  if (command === 'level' || command === 'lvl') {
    const subArg = (args[0] || '').toLowerCase();
    if (['lb', 'top', 'leaderboard'].includes(subArg)) {
      return handleLevelLeaderboardReply(message);
    }
    let targetUser = message.mentions.users.first() || null;
    if (!targetUser && args[0]) {
      const idMatch = String(args[0]).match(/^(?:<@!?(\d{17,20})>|(\d{17,20}))$/);
      if (idMatch) {
        targetUser = await client.users.fetch(idMatch[1] || idMatch[2]).catch(() => null);
      }
    }
    targetUser = targetUser || message.author;
    const targetMember = targetUser.id === message.author.id
      ? message.member
      : await message.guild.members.fetch(targetUser.id).catch(() => null);
    return handleLevelCardReply(message, targetUser, targetMember);
  }

  if (command === 'owo') {
    return sendV2(message.channel, buildOwoHelpComponents(message.guild.id));
  }

  if (command === 'rowo') {
    return sendV2(message.channel, buildRegisteredOwoHelpComponents(message.guild.id));
  }

  if (command === 's') {
    const mentioned = message.mentions.users.first();
    const viewerIsStaff = isAuthorized(message.member, cfg);

    let targetUser = message.author;
    if (mentioned) {
      if (!viewerIsStaff) {
        return sendV2(message.channel, v2Notice("❌ Only staff can check another player's stats."));
      }
      targetUser = mentioned;
    }

    // Bug fix: support both `-s @player w` and `-s w @player` and `-s w`
    const nonMentionArgs = args.filter(a => !/^<@!?\d+>$/.test(a));
    const modeArg = (nonMentionArgs[0] || '').toLowerCase();
    const mode = (modeArg === 'w' || modeArg === 'week') ? 'week'
               : (modeArg === 'm' || modeArg === 'month') ? 'month'
               : 'today';

    const showPrevMonth = viewerIsStaff && targetUser.id !== message.author.id;
    return sendStatsCard(message, targetUser, mode, showPrevMonth);
  }

  if (command === 'lb') {
    const rawLine = args.join(' ');
    const sortBy = /(?:^|\s)(?:-?rowo|reg(?:istered)?)(?:\s|$)/i.test(rawLine) ? 'rowo' : 'owo';
    const cleanArgs = args.filter(x => !/^(?:-?rowo|reg(?:istered)?)$/i.test(x));
    const a = (cleanArgs[0] || '').toLowerCase();
    const dateTokens = [...cleanArgs.join(' ').matchAll(/-([a-z]+)\s+(\d{1,2})/gi)].map(m => {
      const monthNum = MONTHS[m[1].toLowerCase()];
      const dayNum   = parseInt(m[2], 10);
      return monthNum && dayNum >= 1 && dayNum <= 31 ? { month: monthNum, day: dayNum } : null;
    }).filter(Boolean);

    if (dateTokens.length >= 1) {
      const today      = getPTDateParts();
      const todayStr   = dayKey(today);
      const startT     = dateTokens[0];
      const endT       = dateTokens[1] || startT;

      let startYear = today.y;
      if (dayKey({ y: startYear, m: startT.month, d: startT.day }) > todayStr) {
        startYear -= 1;
      }
      const startParts = { y: startYear, m: startT.month, d: startT.day };
      const endYear    = endT.month < startT.month ? startYear + 1 : startYear;
      let   endParts   = { y: endYear, m: endT.month, d: endT.day };
      if (dayKey(endParts) > todayStr) endParts = today;
      if (dayKey(startParts) > dayKey(endParts)) {
        return sendV2(message.channel, v2Notice('❌ Start date must be before or equal to the end date.'));
      }
      return sendOwoLeaderboard(message, 'daterange', listDayKeys(startParts, endParts), sortBy);
    }

    let lbMode = 'today';
    if (['y', 'yest', 'yesterday'].includes(a)) lbMode = 'yesterday';
    else if (['w', 'week', 'weekly'].includes(a)) lbMode = 'week';
    else if (['m', 'month', 'monthly'].includes(a)) lbMode = 'month';
    else if (['lm', 'last', 'lastmonth', 'prev'].includes(a)) {
      if (!isOwnerOrAdmin(message.member)) {
        return sendV2(message.channel, v2Notice("❌ Only admins or the owner can view last month's leaderboard."));
      }
      lbMode = 'lastmonth';
    } else if (a && !['d', 'day', 'daily', 'today'].includes(a)) {
      return sendV2(message.channel, v2Notice(
        `❌ Usage: \`${PREFIX}lb\` (daily) · \`${PREFIX}lb y\` (yesterday) · \`${PREFIX}lb w\` (weekly) · \`${PREFIX}lb m\` (monthly) · \`${PREFIX}lb -oct 8 [rowo]\``
      ));
    }
    return sendOwoLeaderboard(message, lbMode, null, sortBy);
  }

  if (command === 'ps') {
    return sendPcStatus(message);
  }

  if (command === 'mail' || command === 'mailbox') {
    return sendMailBox(message, message.author.id);
  }

  if (command === 'donate') {
    const sub = (args[0] || 'me').toLowerCase();
    if (sub === 'me') {
      return sendDonationMeCard(message, message.author.id);
    }
    if (sub === 'lb' || sub === 'leaderboard') {
      return sendDonationLeaderboardCard(message);
    }
    if (sub === 'recipient' || sub === 'recipients') {
      if (!isOwner(message.author.id)) {
        return sendV2(message.channel, v2Notice('❌ Only the Bot Owner can manage donation recipients.'));
      }
      const actionRaw = (args[1] || '').toLowerCase();
      const mentioned = message.mentions?.users?.first()?.id || null;
      const explicitArg = args.find(a => /^(?:<@!?)?\d{17,20}>?$/.test(a));
      const targetId = mentioned || (explicitArg ? explicitArg.replace(/\D/g, '') : null);
      const current = getDonationRecipientIds(message.guild, cfg);
      const action = ['add', 'remove', 'set', 'list', 'clear'].includes(actionRaw)
        ? actionRaw
        : (targetId ? 'add' : 'list');

      if (action === 'list') {
        return sendV2(message.channel, v2Notice(
          current.length
            ? `**Donation Recipients (${current.length})** ⋮ ${current.map(id => `<@${id}>`).join(', ')}`
            : '*No donation recipients configured yet.*'
        ), { allowedMentions: { parse: [] }, guildId: gid });
      }
      if ((action === 'add' || action === 'remove' || action === 'set') && !targetId) {
        return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}donate recipient <add|remove|set|list|clear> [@user]\``));
      }

      let nextIds;
      let summary;
      if (action === 'add') {
        nextIds = setDonationRecipients(gid, [...current, targetId]);
        summary = `✅ Added <@${targetId}> to donation recipients.`;
      } else if (action === 'remove') {
        const remaining = current.filter(id => id !== targetId);
        if (!remaining.length) {
          return sendV2(message.channel, v2Notice('❌ Cannot remove the last recipient. Use `clear` to reset to Owner default.'));
        }
        nextIds = setDonationRecipients(gid, remaining);
        summary = `✅ Removed <@${targetId}> from donation recipients.`;
      } else if (action === 'set') {
        nextIds = setDonationRecipients(gid, [targetId]);
        summary = `✅ Set donation recipients exclusively to <@${targetId}>.`;
      } else {
        const fallback = OWNER_ID || message.guild.ownerId;
        nextIds = setDonationRecipients(gid, [fallback].filter(Boolean));
        summary = `✅ Reset donation recipients to default.`;
      }

      const freshCfg = DB.getConfig(gid);
      if (freshCfg?.donation_channel_id) {
        const ch = message.guild.channels.cache.get(freshCfg.donation_channel_id)
          || await message.guild.channels.fetch(freshCfg.donation_channel_id).catch(() => null);
        if (ch) {
          const res = await scanDonationChannelHistory(client, message.guild, ch, {
            clearPrevious: action === 'remove' || action === 'set' || action === 'clear',
            syncPrivateMember,
          });
          await refreshDonationPanelsNow(message.guild);
          return sendV2(message.channel, v2Notice(
            `${summary}\n• **Active (${nextIds.length})**: ${nextIds.map(id => `<@${id}>`).join(', ')}\n` +
            `• Rescanned <#${ch.id}>: **${res.recordedCount}** transfers (**${fmt(res.totalAdded)}** cowoncy from **${res.donorCount}** donors) · **${res.rolesSynced}** donor(s) synced.`
          ), { allowedMentions: { parse: [] }, guildId: gid });
        }
      }
      await refreshDonationPanelsNow(message.guild);
      return sendV2(message.channel, v2Notice(
        `${summary}\n• **Active (${nextIds.length})**: ${nextIds.map(id => `<@${id}>`).join(', ')}`
      ), { allowedMentions: { parse: [] }, guildId: gid });
    }
    if (sub === 'rescan') {
      if (!isOwnerOrAdmin(message.member)) {
        return sendV2(message.channel, v2Notice('❌ Only admins or the owner can rescan donation history.'));
      }
      if (!cfg?.donation_channel_id) {
        return sendV2(message.channel, v2Notice('❌ Set a donation channel first via `/donate channel`.'));
      }
      const ch = message.guild.channels.cache.get(cfg.donation_channel_id)
        || await message.guild.channels.fetch(cfg.donation_channel_id).catch(() => null);
      if (!ch) return sendV2(message.channel, v2Notice('❌ Configured donation channel could not be found.'));
      const wipe = args.some(a => a.toLowerCase() === 'wipe' || a.toLowerCase() === '--wipe');
      const statusMsg = await sendV2(message.channel, v2Notice('⏳ Rescanning donation history & syncing tiers...'));
      const res = await scanDonationChannelHistory(client, message.guild, ch, { clearPrevious: wipe, syncPrivateMember });
      await refreshDonationPanelsNow(message.guild);
      const remBits = [];
      if (res.tierRemovedList?.length) {
        remBits.push(`• Tier roles removed: **${res.tierRemovedList.length}** member(s) (${res.tierRemovedList.slice(0, 8).map(x => `<@${x.userId}>`).join(', ')})`);
      }
      if (res.gradientRemovedList?.length) {
        remBits.push(`• Gradient roles removed (<1M / no boost): **${res.gradientRemovedList.length}** member(s) (${res.gradientRemovedList.slice(0, 8).map(x => `<@${x.userId}>`).join(', ')})`);
      }
      const donePanel = v2Notice(
        `✅ Rescanned <#${ch.id}> (**${res.scannedMessages}** messages · recipients: ${res.recipientIds?.map(id => `<@${id}>`).join(', ') || '*None*'}).\n` +
        `• Recorded: **${res.recordedCount}** transfers (**${fmt(res.totalAdded)}** cowoncy from **${res.donorCount}** donor(s))\n` +
        `• Synced roles for **${res.rolesSynced}** donor(s) & updated leaderboard/panels.` +
        (remBits.length ? `\n${remBits.join('\n')}` : ''),
        COLOR_SUCCESS
      );
      return statusMsg
        ? statusMsg.edit(v2Payload(donePanel, { allowedMentions: { parse: [] }, guildId: gid })).catch(() => {})
        : sendV2(message.channel, donePanel, { allowedMentions: { parse: [] }, guildId: gid });
    }
    return sendV2(message.channel, v2Notice(
      `❌ Usage: \`${PREFIX}donate me\` · \`${PREFIX}donate lb\` · \`${PREFIX}donatelb\` · \`${PREFIX}donate rescan [wipe]\``
    ));
  }

  if (command === 'donatelb' || command === 'dlb') {
    return sendDonationLeaderboardCard(message);
  }

  if (command === 'earnings' || command === 'earned') {
    if ((args[0] || '').toLowerCase() === 'scan') {
      if (!isOwnerOrAdmin(message.member)) {
        return sendV2(message.channel, v2Notice('❌ Only admins or the owner can scan payout channel history.'));
      }
      const wipe = args.slice(1).some(a => ['wipe', '-wipe', 'reset'].includes(a.toLowerCase()));
      const statusMsg = await sendV2(message.channel, v2Notice('⏳ Scanning configured payout channels one by one...'));
      const res = await scanPayoutChannelsHistory(message.guild, {
        wipe,
        onProgress: (st) => statusMsg?.edit?.(v2Payload(v2Notice(`⏳ ${st}`))).catch(() => {}),
      });
      if (!res.ok) {
        return statusMsg
          ? statusMsg.edit(v2Payload(v2Notice(`❌ ${res.error}`))).catch(() => {})
          : sendV2(message.channel, v2Notice(`❌ ${res.error}`));
      }
      const lines = res.results.map(r =>
        r.skipped
          ? `• <#${r.channelId}> — *Skipped*`
          : `• <#${r.channelId}> — scanned **${fmt(r.scannedMessages)}** · matched **${r.matchedCount}** · added **${r.recordedCount}** (**${fmt(r.totalAdded)}** cowoncy)`
      ).join('\n');
      const donePanel = v2Panel({
        title: '✅ Payout Earnings Scan Complete',
        body: `${lines}\n\n**Total Tracked** ⋮ **${fmt(res.summary.totalPaid)}** across **${res.summary.playerCount}** players.`,
        accentColor: COLOR_SUCCESS,
      });
      return statusMsg
        ? statusMsg.edit(v2Payload(donePanel, { allowedMentions: { parse: [] } })).catch(() => {})
        : sendV2(message.channel, donePanel, { allowedMentions: { parse: [] } });
    }
    const targetUser = message.mentions.users.first() || message.author;
    return sendEarningsCard(message, targetUser);
  }

  if (command === 'private' || command === 'prv') {
    return handlePrivatePrefixCommand(message, args, cfg);
  }

  if (await handleModPrefixCommand(client, message, command, args, cfg)) {
    return;
  }

  if (await handleGiveawayPrefixCommand(client, message, command, args, cfg)) {
    return;
  }

  if (command === 'prizepool' || command === 'pzl') {
    const sub2 = (args[0] || '').toLowerCase();
    if (sub2 === 'add') {
      if (!isOwnerOrAdmin(message.member)) {
        return sendV2(message.channel, v2Notice('❌ Only admins or the owner can add to the prize pool.'));
      }
      if (!cfg?.lottery_active) {
        return sendV2(message.channel, v2Notice('❌ No lottery is currently active.'));
      }
      const amount = parseAmount((args[1] || '').replace(/,/g, ''));
      if (!amount) return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}prizepool add <amount>\``));
      DB.setConfigField(gid, 'lottery_manual', (cfg.lottery_manual || 0) + amount);
      DB.setConfigField(gid, 'lottery_last_updated', Date.now());
      await refreshLotteryBoard(message.guild, DB.getConfig(gid));
      return sendV2(message.channel, v2Notice(`✅ Added **${fmt(amount)}** to the prize pool.`));
    }

    if (!cfg?.lottery_last_updated) {
      return sendV2(message.channel, v2Notice('🎟️ No lottery is running right now.'));
    }
    return sendV2(message.channel, buildPrizePoolComponents(cfg), { allowedMentions: { parse: [] } });
  }

  if (command === 'dailycheck' || (command === 'daily' && (args[0] || '').toLowerCase() === 'check')) {
    if (!hasCommandAccess(message.member, cfg, 'daily-check')) {
      return sendV2(message.channel, v2Notice('❌ Only staff, admins, or authorized roles can run daily check.'));
    }
    const statusMsg = await sendV2(message.channel, v2Notice('⏳ Checking daily OwO stats across all members...'));
    const res = await runDailyOwoCheck(message.guild);
    const panel = res.ok ? buildDailyCheckPanel(gid, res) : v2Notice(`❌ ${res.error}`);
    return statusMsg
      ? statusMsg.edit(v2Payload(panel, { allowedMentions: { parse: [] } })).catch(() => {})
      : sendV2(message.channel, panel, { allowedMentions: { parse: [] } });
  }

  if (command === 'weeklycheck' || (command === 'weekly' && (args[0] || '').toLowerCase() === 'check')) {
    if (!hasCommandAccess(message.member, cfg, 'weekly-check')) {
      return sendV2(message.channel, v2Notice('❌ Only staff, admins, or authorized roles can run weekly check.'));
    }
    const statusMsg = await sendV2(message.channel, v2Notice('⏳ Checking weekly 500+ OwO stats and role states...'));
    const res = await runWeeklyOwoCheck(client, message.guild);
    const panel = res.ok ? buildWeeklyCheckPanel(gid, res) : v2Notice(`❌ ${res.error}`);
    return statusMsg
      ? statusMsg.edit(v2Payload(panel, { allowedMentions: { parse: [] } })).catch(() => {})
      : sendV2(message.channel, panel, { allowedMentions: { parse: [] } });
  }

  if (command === 'weeklypaid' || (command === 'weekly' && (args[0] || '').toLowerCase() === 'paid')) {
    if (!hasCommandAccess(message.member, cfg, 'weekly-paid')) {
      return sendV2(message.channel, v2Notice('❌ Only staff, admins, or authorized roles can mark weekly payouts as paid.'));
    }
    const restArgs = command === 'weekly' ? args.slice(1) : args;
    let player = message.mentions.users.first() || null;
    if (!player) {
      const idTok = restArgs.find(a => /^<@!?\d{17,20}>$/.test(a) || /^\d{17,20}$/.test(a));
      const uid = idTok?.match(/\d{17,20}/)?.[0];
      if (uid) player = await client.users.fetch(uid).catch(() => null);
    }
    const nonMentionArgs = restArgs.filter(a => !/^<@!?\d{17,20}>$/.test(a) && !/^\d{17,20}$/.test(a));
    const amountTok = nonMentionArgs.find(a => parseAmount(a) > 0);
    const amount = amountTok ? parseAmount(amountTok) : null;
    if (!player || !amount || amount <= 0) {
      return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}weekly paid @player <amount>\` (e.g. \`${PREFIX}weekly paid @User 500k\`)`));
    }
    await tryDelete(message);
    await markWeeklyRewardPaid(message.guild, message.author, message.channel, player, amount);
    return sendV2(message.channel, v2Notice(`✅ Marked <@${player.id}> as paid (**${fmt(amount)}**).`), { allowedMentions: { parse: [] } });
  }

  if (command === 'w' || command === 'winner') {
    if (!hasCommandAccess(message.member, cfg, 'w')) {
      return sendV2(message.channel, v2Notice('❌ Only staff, admins, or authorized roles can announce giveaway winners.'));
    }
    return handleWinnerCommand(message, args);
  }

  if (command === 'messagescan' || command === 'msgscan' || (command === 'message' && (args[0] || '').toLowerCase() === 'scan')) {
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice('❌ Only admins or the server owner can run a full server message scan.'));
    }
    const subArg = (command === 'message' ? args[1] : args[0]) || '';
    if (subArg.toLowerCase() === 'stop' || subArg.toLowerCase() === 'cancel') {
      const stopped = requestStopMessageScan(gid);
      return sendV2(message.channel, v2Notice(stopped
        ? '🛑 Stopping message scan and saving scanned progress...'
        : 'ℹ️ No message scan is currently running in this server.'));
    }
    const statusMsg = await sendV2(message.channel, v2Notice('⏳ Starting server message scan...'));
    const res = await scanGuildMessageHistory(message.guild, {
      onProgress: (snapshot) => statusMsg?.edit?.(v2Payload(buildMessageScanProgressPanel(snapshot), { allowedMentions: { parse: [] } })).catch(() => {}),
      startedBy: message.author.id,
    });
    if (res.ok && (!res.stopped || res.savedPartial)) {
      syncGuildLevelsFromMessageStats(gid);
    }
    const panel = !res.ok
      ? (res.alreadyRunning && res.active ? buildMessageScanProgressPanel(res.active) : v2Notice(`❌ ${res.error}`))
      : res.stopped
        ? v2Panel({
            title: res.abortReason === 'stalled' ? '⚠️ Server Message Scan Stalled & Recovered' : '🛑 Server Message Scan Stopped',
            body:
              `• **Channels & Threads Scanned** ⋮ **${fmt(res.channelsScanned)}/${fmt(res.totalChannels || 0)}**${res.channelsSkipped ? ` *(${res.channelsSkipped} skipped)*` : ''}\n` +
              `• **User Messages Counted** ⋮ **${fmt(res.totalMessagesScanned)}**\n` +
              `• **Members Recorded** ⋮ **${fmt(res.userCount)}**\n\n` +
              `${res.savedPartial ? 'Partial progress saved.' : 'No complete channel data needed saving.'}`,
            accentColor: COLOR_WARNING,
          })
        : v2Panel({
            title: '✅ Server Message Scan Complete',
            body:
              `• **Channels & Threads Scanned** ⋮ **${fmt(res.channelsScanned)}**${res.channelsSkipped ? ` *(${res.channelsSkipped} skipped)*` : ''}\n` +
              `• **User Messages Counted** ⋮ **${fmt(res.totalMessagesScanned)}**\n` +
              `• **Members Recorded** ⋮ **${fmt(res.userCount)}**\n` +
              (res.elapsedMs ? `• **Duration** ⋮ **${fmtDuration(res.elapsedMs)}**\n` : '') +
              `\nRun \`/whois\` to see updated **Messages Sent** stats.`,
            accentColor: COLOR_SUCCESS,
          });
    return statusMsg
      ? statusMsg.edit(v2Payload(panel, { allowedMentions: { parse: [] } })).catch(() => {})
      : sendV2(message.channel, panel, { allowedMentions: { parse: [] } });
  }

  if (command === 'spending' || command === 'spent') {
    if (!hasCommandAccess(message.member, cfg, 'spending')) {
      return sendV2(message.channel, v2Notice('❌ Only staff, admins, or authorized roles can view server spending.'));
    }
    return sendServerSpendingCard(message);
  }

  if (command === 'vouch') {
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'reminder') {
      const state = (args[1] || '').toLowerCase();
      if (state !== 'on' && state !== 'off') {
        return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}vouch reminder on\` or \`${PREFIX}vouch reminder off\``));
      }
      DB.setVouchReminder(gid, message.author.id, state === 'on');
      return sendV2(message.channel, v2Notice(`✅ DM vouch reminders **${state === 'on' ? 'enabled' : 'disabled'}**.`));
    }
    return sendVouchStatus(message);
  }

  // ── Boss-Lock / Staff / Admin / Owner Prefix Commands ─────────
  const BOSS_LOCK_COMMANDS = new Set(['bosslock', 'bl', 'bossunlock', 'bu']);
  const PREFIX_ACCESS_KEYS = {
    ahelp: 'ahelp',
    v: 'v',
    pending: 'pending',
    vs: 'pending',
    vouchstatus: 'pending',
    banned: 'banned',
    paid: 'paid',
    vouched: 'vouched',
    hunt: 'hunt',
    sticky: 'sticky',
    d: 'd',
    pcpayout: 'pc-payout',
    pcp: 'pc-payout',
    'pc-payout': 'pc-payout',
    pc: 'pc-payout',
  };
  const STAFF_COMMANDS = new Set([
    'ahelp', 'setup', 'v', 'pending', 'vs', 'vouchstatus',
    'banned', 'paid', 'vouched', 'hunt', 'lotto', 'sticky', 'd',
    'pcpayout', 'pcp', 'pc-payout', 'pc',
    'refreshpanels', 'panelrefresh', 'panel',
  ]);
  if (BOSS_LOCK_COMMANDS.has(command)) {
    if (!hasCommandAccess(message.member, cfg, 'boss-lock')) return;
  } else if (STAFF_COMMANDS.has(command)) {
    const accessKey = PREFIX_ACCESS_KEYS[command];
    const allowed = accessKey ? hasCommandAccess(message.member, cfg, accessKey) : isAuthorized(message.member, cfg);
    if (!allowed) return;
  } else {
    return;
  }

  await tryDelete(message);

  if (command === 'd') {
    return handleDividerCommand(message, args);
  }

  if (command === 'pcpayout' || command === 'pcp' || command === 'pc-payout' || (command === 'pc' && (args[0] || '').toLowerCase() === 'payout')) {
    return openPcPayoutMenu(message, message.author);
  }
  if (command === 'pc') {
    return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}pcpayout\` (or \`${PREFIX}pc payout\`) to open the Pray/Curse payout queue menu.`));
  }

  if (command === 'ahelp') {
    return sendHelpMenu(message, message.author.id, client, true, args[0] || 'home');
  }

  if (command === 'refreshpanels' || command === 'panelrefresh' || (command === 'panel' && (args[0] || '').toLowerCase() === 'refresh')) {
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice('❌ Only admins or the server owner can refresh server panels.'));
    }
    const statusMsg = await sendV2(message.channel, v2Notice('⏳ Refreshing all posted server panels in place...'));
    const res = await refreshAllPanelsDetailed(client, message.guild);
    const lines = [];
    if (res.updated.length) {
      lines.push(`✅ Refreshed **${res.updated.length}** panel(s) in-place with zero pings:\n• ${res.updated.join(', ')}`);
    } else {
      lines.push('ℹ️ No posted panels found to refresh yet.');
    }
    if (res.missing.length) {
      lines.push(`\n⚠️ **Deleted/Missing messages** (${res.missing.length}): ${res.missing.join(', ')}`);
    }
    if (res.failed.length) {
      lines.push(`\n❌ **Failed**: ${res.failed.join(', ')}`);
    }
    const panel = v2Notice(lines.join(''), res.updated.length ? COLOR_SUCCESS : COLOR_WARNING);
    return statusMsg
      ? statusMsg.edit(v2Payload(panel, { allowedMentions: { parse: [] }, guildId: gid })).catch(() => {})
      : sendV2(message.channel, panel, { allowedMentions: { parse: [] }, guildId: gid });
  }
  if (command === 'panel') {
    return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}panel refresh\` or \`${PREFIX}refreshpanels\` to refresh all panels.`));
  }

  if (command === 'style' || (command === 'setup' && (args[0] || '').toLowerCase() === 'style')) {
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice('❌ Only admins or the server owner can change the embed style.'));
    }
    const raw = ((command === 'setup' ? args[1] : args[0]) || '').trim().toLowerCase();
    const aliasMap = {
      gothic: 'gothic', noir: 'gothic', dark: 'gothic', default: 'gothic',
      softwhite: 'softwhite', soft: 'softwhite', white: 'softwhite', light: 'softwhite',
      minimal: 'minimal', min: 'minimal', plain: 'minimal', zuko: 'minimal',
    };
    const currentStyle = getStyle(DB.getConfig(gid));
    if (!raw) {
      return sendV2(message.channel, v2Notice(
        `Current embed style: **${currentStyle}**.\n` +
        `Usage: \`${PREFIX}style <gothic|softwhite|minimal>\` (or \`${PREFIX}setup style <mode>\`)`
      ), { guildId: gid });
    }
    const mode = aliasMap[raw];
    if (!mode) {
      return sendV2(message.channel, v2Notice(`❌ Unknown style \`${raw}\`. Use \`gothic\`, \`softwhite\`, or \`minimal\`.`));
    }
    DB.setConfigField(gid, 'embed_style', mode);
    const label = mode === 'softwhite' ? 'Soft White' : mode === 'minimal' ? 'Minimal Plain' : 'Gothic Noir';
    const statusMsg = await sendV2(message.channel, v2Notice(`⏳ Switched style to **${label}** (\`${mode}\`). Refreshing live panels...`));
    const res = await refreshAllPanelsDetailed(client, message.guild);
    const note = res.updated.length
      ? `\n✅ Refreshed **${res.updated.length}** live panel(s) in-place with zero pings: ${res.updated.join(', ')}.`
      : '\nℹ️ No posted panels needed refresh; all commands and new embeds now use this style.';
    const panel = v2Notice(`✅ Embed style set to **${label}** (\`${mode}\`).${note}`, COLOR_SUCCESS);
    return statusMsg
      ? statusMsg.edit(v2Payload(panel, { allowedMentions: { parse: [] }, guildId: gid })).catch(() => {})
      : sendV2(message.channel, panel, { allowedMentions: { parse: [] }, guildId: gid });
  }

  if (command === 'modsystem' || (command === 'setup' && ['modsystem', 'moderation'].includes((args[0] || '').toLowerCase()) && args[1])) {
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice('❌ Only admins or the server owner can toggle the moderation system.'));
    }
    const raw = ((command === 'setup' ? args[1] : args[0]) || '').trim().toLowerCase();
    const curEnabled = isModSystemEnabled(DB.getConfig(gid));
    if (!raw) {
      return sendV2(message.channel, v2Notice(
        `Moderation & Audit Logging is currently **${curEnabled ? 'Enabled' : 'Disabled'}**.\n` +
        `Usage: \`${PREFIX}modsystem <on|off>\` or \`/setup moderation enabled:<True|False>\``
      ), { guildId: gid });
    }
    let next;
    if (['on', 'enable', 'enabled', 'true', '1'].includes(raw)) next = true;
    else if (['off', 'disable', 'disabled', 'false', '0'].includes(raw)) next = false;
    else {
      return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}modsystem <on|off>\` (or \`${PREFIX}setup moderation <on|off>\`)`));
    }

    DB.setConfigField(gid, 'mod_system_enabled', next);
    const statusMsg = await sendV2(message.channel, v2Notice(`⏳ ${next ? 'Enabling' : 'Disabling'} moderation & logging and syncing server slash commands...`));
    let cmdNote = '';
    try {
      const count = await registerSlashCommandsForGuild(client, message.guild);
      cmdNote = `\n• Updated server slash commands (**${count}** active).`;
    } catch (err) {
      cmdNote = `\n• ⚠️ Could not sync slash commands immediately: ${err.message}`;
    }
    const done = v2Notice(
      next
        ? `✅ **Moderation & Audit Logging enabled** — all mod commands, appeal buttons, and event logs are active.${cmdNote}`
        : `✅ **Moderation & Audit Logging disabled** — all mod slash/prefix commands, buttons, and audit/event logs are now off.${cmdNote}`,
      COLOR_SUCCESS
    );
    return statusMsg
      ? statusMsg.edit(v2Payload(done, { allowedMentions: { parse: [] }, guildId: gid })).catch(() => {})
      : sendV2(message.channel, done, { allowedMentions: { parse: [] }, guildId: gid });
  }

  if (command === 'setup') {
    const sub = (args[0] || '').toLowerCase();
    if (!sub || sub === 'view') {
      return sendConfigView(message, message.author.id, gid, args[1] || 'vouch');
    }
    if (sub === 'mod' || sub === 'moderation') {
      return sendConfigView(message, message.author.id, gid, 'moderation');
    }
    return sendConfigView(message, message.author.id, gid, sub);
  }

  if (command === 'sticky') {
    return handleStickyCommand(message, args);
  }

  if (command === 'bosslock' || command === 'bl') {
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'status') {
      return sendV2(message.channel, buildBossStatusPanel(gid), { allowedMentions: { parse: [] } });
    }
    if (sub === 'off' || sub === 'unlock') {
      const reason = args.slice(1).join(' ') || 'Unlocked by staff.';
      const ok = await disableBossLock(message.guild, { reason, byUserId: message.author.id, announce: true });
      if (!ok) return sendV2(message.channel, v2Notice('ℹ️ Boss-Lock is not currently active.'));
      if (!cfg?.boss_channel_id || cfg.boss_channel_id !== message.channel.id) {
        return sendV2(message.channel, v2Notice('✅ Server-wide Boss-Lock disabled.'));
      }
      return;
    }
    const reason = args.join(' ') || DEFAULT_BOSS_REASON;
    const panel = await activateBossLock(client, message.guild, message.channel, message.author.id, { reason });
    return sendV2(message.channel, panel, { allowedMentions: { parse: [] } });
  }

  if (command === 'bossunlock' || command === 'bu') {
    const reason = args.join(' ') || 'Unlocked by staff.';
    const ok = await disableBossLock(message.guild, { reason, byUserId: message.author.id, announce: true });
    if (!ok) return sendV2(message.channel, v2Notice('ℹ️ Boss-Lock is not currently active.'));
    if (!cfg?.boss_channel_id || cfg.boss_channel_id !== message.channel.id) {
      return sendV2(message.channel, v2Notice('✅ Server-wide Boss-Lock disabled.'));
    }
    return;
  }

  if (command === 'lotto') {
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice('❌ Only admins or the owner can manage the lottery.'));
    }
    const sub = (args[0] || '').toLowerCase();

    if (sub === 'start') {
      if (!cfg?.lottery_channel_id) return sendV2(message.channel, v2Notice('❌ Set a tracking channel first with `/setup lottery channel`.'));
      if (cfg.lottery_active) return sendV2(message.channel, v2Notice(`❌ A lottery is already active. Use \`${PREFIX}lotto stop\` first.`));
      DB.setConfigField(gid, 'lottery_active', true);
      DB.setConfigField(gid, 'lottery_entries', {});
      DB.setConfigField(gid, 'lottery_manual', 0);
      DB.setConfigField(gid, 'lottery_last_updated', Date.now());
      await refreshLotteryBoard(message.guild, DB.getConfig(gid));
      return sendV2(message.channel, v2Notice(`✅ Lottery started — tracking entries in <#${cfg.lottery_channel_id}>.`));
    }

    if (sub === 'stop') {
      if (!cfg?.lottery_active) return sendV2(message.channel, v2Notice('❌ No lottery is currently active.'));
      DB.setConfigField(gid, 'lottery_active', false);
      return sendV2(message.channel, v2Notice(`✅ Lottery entries stopped. Pool frozen until \`${PREFIX}lotto paid\`.`));
    }

    if (sub === 'paid') {
      const winner = message.mentions.users.first();
      const amount = parseAmount((args[2] || '').replace(/,/g, ''));
      if (!winner || !amount) return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}lotto paid @winner <amount>\``));

      DB.setConfigField(gid, 'lottery_active', false);

      if (cfg?.lottery_role_id) {
        const role = message.guild.roles.cache.get(cfg.lottery_role_id)
          || await message.guild.roles.fetch(cfg.lottery_role_id).catch(() => null);
        if (role) {
          await message.guild.members.fetch().catch(() => {});
          for (const member of role.members.values()) {
            await member.roles.remove(role).catch(() => {});
          }
        }
      }

      if (cfg?.lottery_board_channel_id && cfg.lottery_board_message_id) {
        const ch = message.guild.channels.cache.get(cfg.lottery_board_channel_id);
        const old = ch ? await ch.messages.fetch(cfg.lottery_board_message_id).catch(() => null) : null;
        if (old) await old.delete().catch(() => {});
      }

      DB.setConfigField(gid, 'lottery_entries', {});
      DB.setConfigField(gid, 'lottery_manual', 0);
      DB.setConfigField(gid, 'lottery_board_message_id', undefined);

      return announceLotteryWinner(message.channel, winner.id, amount);
    }

    return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}lotto start\`, \`${PREFIX}lotto stop\`, or \`${PREFIX}lotto paid @winner <amount>\``));
  }

  if (command === 'owocustom' || command === 'oc' || command === 'huntcustom' || command === 'hc') {
    if (!isOwner(message.author.id)) {
      return sendV2(message.channel, v2Notice('❌ Owner OwO Customizer is restricted exclusively to the Bot Owner.'));
    }
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'clear' || sub === 'clearemojis' || sub === 'deleteemojis') {
      const waitMsg = await sendV2(message.channel, v2Notice(`⏳ Deleting all \`${SYNC_PREFIX}*\` auto-synced emojis from Developer Portal...`));
      const res = await clearAllSyncedPortalEmojis(client);
      const text = res.ok
        ? `✅ Deleted **${res.deleted}**/${res.found} auto-synced \`${SYNC_PREFIX}*\` emojis & cleared **${res.clearedCacheCount}** cache entries. Remaining Portal slots used: **${res.remainingPortalTotal} / 2,000**.`
        : `❌ ${res.error}`;
      if (waitMsg) return waitMsg.edit(v2Payload(v2Notice(text))).catch(() => {});
      return sendV2(message.channel, v2Notice(text));
    }
    return sendV2(message.channel, buildOwoCustomStatusPanel(message.guild, cfg), {
      allowedMentions: { parse: [] },
      guildId: gid,
    });
  }

  if (command === 'hunt') {
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice('❌ Only admins or the owner can run hunt events.'));
    }
    const sub = (args[0] || '').toLowerCase();
    const tierTagHelp = 'Tags: `m` (mytic), `l` (legendary), `g` (gem)';

    if (sub === 'stop' || sub === 'cancel' || sub === 'end') {
      if (!cfg?.hunt_event_active) return sendV2(message.channel, v2Notice('❌ No hunt event is currently active.'));
      await endHuntEvent(message.guild, cfg, { cancelled: true });
      return;
    }

    if (sub === 'unlock') {
      if (!cfg?.hunt_event_active) return sendV2(message.channel, v2Notice(`❌ No hunt event active — run \`${PREFIX}hunt start\` first.`));
      if (cfg.hunt_event_channel_id !== message.channel.id) {
        return sendV2(message.channel, v2Notice(`❌ Active event is in <#${cfg.hunt_event_channel_id}> — run \`${PREFIX}hunt unlock\` there.`));
      }
      return unlockHuntEventChannel(message.channel);
    }

    if (sub !== 'start') {
      return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}hunt start <tier>\`, \`${PREFIX}hunt unlock\`, or \`${PREFIX}hunt stop\`\n${tierTagHelp}`));
    }

    const isTest  = (args[1] || '').toLowerCase() === 'test';
    const tierArg = isTest ? args[2] : args[1];
    const tier    = HUNT_TIER_ALIASES[(tierArg || '').toLowerCase()];
    if (!tier) {
      return sendV2(message.channel, v2Notice(`❌ Unknown tier \`${tierArg || ''}\`.\n${tierTagHelp}\nTest run: \`${PREFIX}hunt start test <tier>\``));
    }

    if (cfg?.hunt_event_active) {
      return sendV2(message.channel, v2Notice(
        cfg.hunt_event_channel_id === message.channel.id
          ? `❌ A hunt event is already active here. Use \`${PREFIX}hunt stop\` first.`
          : `❌ A hunt event is already active in <#${cfg.hunt_event_channel_id}>.`
      ));
    }

    await startHuntEvent(message, tier, isTest);
    if (isTest) {
      await sendV2(message.channel, v2Notice(`🧪 Test mode active — send the **${tier}** emoji in this channel to trigger the win.`));
    }
    return;
  }

  if (command === 'v') {
    const mentioned = message.mentions.users.first();
    if (!mentioned) return sendV2(message.channel, v2Notice(`❌ Tag a player: \`${PREFIX}v @player\``));
    return sendV2(message.channel, buildVouchPromptCard(mentioned.id, cfg?.vouch_channel_id, cfg), {
      allowedMentions: { users: [mentioned.id] },
    });
  }

  if (command === 'pending' || command === 'vs' || command === 'vouchstatus') {
    return sendPendingList(message);
  }

  if (command === 'banned') {
    return sendBannedList(message);
  }

  if (command === 'paid') {
    const [playerArg, staffArg, amountArg] = args;
    if (!playerArg || !staffArg || !amountArg) {
      return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}paid <@player|id> <@staff|id> <amount>\``));
    }
    const playerMatch = playerArg.match(/^<@!?(\d{17,20})>$|^(\d{17,20})$/);
    const staffMatch  = staffArg.match(/^<@!?(\d{17,20})>$|^(\d{17,20})$/);
    if (!playerMatch || !staffMatch) {
      return sendV2(message.channel, v2Notice('❌ Invalid player or staff mention/ID.'));
    }
    const playerId = playerMatch[1] || playerMatch[2];
    const staffId  = staffMatch[1] || staffMatch[2];
    const amount   = parseAmount(amountArg.replace(/,/g, ''));
    if (!amount || amount <= 0) {
      return sendV2(message.channel, v2Notice('❌ Invalid amount. Examples: `250000`, `250k`, `1m`.'));
    }

    const playerMember = await message.guild.members.fetch(playerId).catch(() => null);
    const playerName   = playerMember?.user?.username || playerId;
    const staffMember  = await message.guild.members.fetch(staffId).catch(() => null);
    const staffName    = staffMember?.user?.username || staffId;

    const deadline = Date.now() + 12 * 60 * 60 * 1000;
    const id = DB.addPending({
      guildId: gid, playerId, playerName, staffId, staffName, amount, deadline,
    });
    scheduleVouchDeadline(client, {
      id, guild_id: gid, player_id: playerId, player_name: playerName, staff_id: staffId, amount, deadline,
    });

    if (DB.getVouchReminder(gid, playerId) && playerMember?.user) {
      await sendV2(playerMember.user, v2Panel({
        title: '💰 You got paid!',
        subtitle: `**${message.guild.name}**`,
        body:
          `**Staff:** ${staffName}\n` +
          `**Amount:** ${fmt(amount)} cowoncy\n\n` +
          `Don't forget to vouch within **12 hours** or you'll receive a reward ban.`,
        footer: `Deadline <t:${Math.floor(deadline / 1000)}:R>`,
      })).catch(() => {});
    }

    return sendV2(message.channel, v2Panel({
      title: '✅ Payment Logged',
      body: `<@${playerId}> gets **${fmt(amount)}** cowoncy from <@${staffId}>.\nThey have **12 hours** to vouch in <#${cfg?.vouch_channel_id || '?'}>.`,
      footer: `Pending ID #${id}`,
      accentColor: COLOR_SUCCESS,
    }), { allowedMentions: { parse: [] } });
  }

  if (command === 'vouched') {
    const [msgIdArg, playerArg, pendingIdArg] = args;
    if (!msgIdArg || !playerArg) {
      return sendV2(message.channel, v2Notice(`❌ Usage: \`${PREFIX}vouched <message_id> <@player|id> [pending_id]\``));
    }
    if (!/^\d{17,20}$/.test(msgIdArg)) {
      return sendV2(message.channel, v2Notice('❌ That doesn\'t look like a valid message ID.'));
    }
    const playerMatch = playerArg.match(/^<@!?(\d{17,20})>$|^(\d{17,20})$/);
    if (!playerMatch) return sendV2(message.channel, v2Notice('❌ Invalid player mention or ID.'));
    const playerId = playerMatch[1] || playerMatch[2];

    if (!cfg?.vouch_channel_id) return sendV2(message.channel, v2Notice('❌ No vouch channel set. Use `/setup vouch vouch-channel`.'));
    const vouchChannel = message.guild.channels.cache.get(cfg.vouch_channel_id);
    if (!vouchChannel) return sendV2(message.channel, v2Notice('❌ Configured vouch channel could not be found.'));

    const vouchMessage = await vouchChannel.messages.fetch(msgIdArg).catch(() => null);
    if (!vouchMessage) return sendV2(message.channel, v2Notice('❌ Could not find that message in the vouch channel.'));

    const pending = DB.getPendingForPlayer(gid, playerId);
    if (!pending.length) return sendV2(message.channel, v2Notice(`❌ No pending vouch found for <@${playerId}>.`));

    let match;
    if (pendingIdArg) {
      match = pending.find(e => String(e.id) === pendingIdArg);
      if (!match) return sendV2(message.channel, v2Notice(`❌ No pending vouch \`#${pendingIdArg}\` for <@${playerId}>.`));
    } else if (pending.length === 1) {
      match = pending[0];
    } else {
      const lines = pending.map(e => `\`#${e.id}\` — **${fmt(e.amount)}** from <@${e.staff_id}>`).join('\n');
      return sendV2(message.channel, v2Panel({
        title: '⚠️ Multiple Pending Vouches',
        body: `<@${playerId}> has **${pending.length}** pending vouches:\n${lines}\n\nSpecify one: \`${PREFIX}vouched ${msgIdArg} ${playerId} <pending_id>\``,
      }), { allowedMentions: { parse: [] } });
    }

    await confirmVouch(vouchMessage, match, cfg);
    return sendV2(message.channel, v2Notice(`✅ Manually cleared — <@${match.player_id}> vouched **${fmt(match.amount)}** from <@${match.staff_id}>.`));
  }
}

module.exports = {
  handlePrefixCommand,
};
