'use strict';
require('dotenv').config();

const { Client, GatewayIntentBits, Partials, ActivityType, Options } = require('discord.js');
const DB = require('./db');
const { BOT_NAME, PREFIX, OWO_BOT_ID } = require('./src/constants');
const {
  isPayoutChannel, checkVouch, confirmVouch, tryLogOwOConfirmation,
  restoreVouchAndUnbanTimers, watchVouchMessageForEdits, handleVouchMessageUpdate,
} = require('./src/features/vouch');
const { handleBumpMessage, restoreBumpTimers } = require('./src/features/bump');
const {
  HUNT_CMD_REGEX, BATTLE_CMD_REGEX,
  HUNT_STAT_COOLDOWN_MS, BATTLE_STAT_COOLDOWN_MS,
  huntStatCooldowns, battleStatCooldowns,
  countStatCommand, handleOwoSay, handleOwOVerificationMessage,
  scheduleOwoReset, catchUpOwoResets, restoreOwoWeeklyTimers,
} = require('./src/features/owo');
const { trackGrindSession, startGrindSweeper } = require('./src/features/grinding');
const {
  handleVerifiedGrindUserMessage, handleVerifiedGrindBotMessage,
} = require('./src/features/verifiedGrind');
const { catchUpHuntPayoutAnnouncements } = require('./src/features/huntAnnounce');
const { handlePcBotConfirmation, handlePcPayoutOwOConfirmation } = require('./src/features/prayCurse');
const { HUNT_ALIASES, recordHunter, handleHuntEventConfirmation } = require('./src/features/huntEvent');
const { handleLotteryEntry } = require('./src/features/lottery');
const { handleLiveDonationMessage, migrateLegacyDonationConfig, refreshDonationPanelsNow } = require('./src/features/donations');
const { syncPrivateMember, reconcileAllPrivateRewards, startPrivateSweeper } = require('./src/features/privateRewards');
const { reconcileAllModTimers, enforceActiveMuteOnJoin, startModSweeper } = require('./src/features/moderation');
const { restoreBossLockTimers, handleOwOBossMessage } = require('./src/features/bossLock');
const { syncMemberVanityTag, handleUserVanityUpdate } = require('./src/features/vanityTag');
const { recordLiveUserMessage } = require('./src/features/messages');
const { syncGuildLevelsFromMessageStats, processLevelMessage } = require('./src/features/leveling');
const { processGuessNumberMessage } = require('./src/features/minigames');
const { initEconomyScheduler, recordUserEconCommand, handleOwOEconMessage } = require('./src/features/economy');
const { reconcileAllGiveaways, startGiveawaySweeper } = require('./src/features/giveaways');
const { triggerOwnerReminder } = require('./src/features/reminders');
const {
  hasPendingBattleInChannel,
  recordOwnerHuntTrigger, recordOwnerBattleTrigger,
  handleOwOHuntCustomMessage, handleOwOBattleCustomMessage,
} = require('./src/features/owoCustomizer');
const { handleBoostSystemMessage, handleMemberBoostUpdate } = require('./src/features/boosts');
const { startServerStatsUpdater } = require('./src/features/serverStats');
const {
  logMessageDelete, logMessageUpdate, logMessageDeleteBulk,
  logMemberRoleUpdate, logMemberJoin, logMemberLeave, logVoiceStateUpdate,
  logChannelCreate, logChannelDelete, logChannelUpdate, logRoleChange, logInviteEvent,
  handleGuildBanAdd, handleGuildBanRemove,
} = require('./src/features/logging');
const {
  handleGuildMemberAdd, handleGuildMemberUpdate, handleGuildMemberRemove,
} = require('./src/features/welcome');
const { bumpSticky } = require('./src/features/sticky');
const { handleReactionRoleEvent } = require('./src/features/reactionRoles');
const {
  initDefaultDividers, restoreGhostTimers, restoreVoiceAndStartWatchdog,
} = require('./src/features/utility');
const { registerSlashCommands, handleSlashInteraction } = require('./src/commands/slash');
const { handlePrefixCommand } = require('./src/commands/prefix');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildInvites,
  ],
  partials: [
    Partials.Message,
    Partials.Channel,
    Partials.Reaction,
    Partials.GuildMember,
    Partials.User,
  ],
  makeCache: Options.cacheWithLimits({
    ...Options.DefaultMakeCacheSettings,
    MessageManager: 1000,
  }),
});

client.once('ready', async () => {
  console.log(`✅ ${BOT_NAME} online → ${client.user.tag}`);

  initDefaultDividers();
  await registerSlashCommands(client);

  await restoreVouchAndUnbanTimers(client);
  restoreGhostTimers(client);
  restoreBumpTimers(client);
  await restoreOwoWeeklyTimers(client);

  await catchUpOwoResets(client);
  scheduleOwoReset(client);
  catchUpHuntPayoutAnnouncements(client).catch(err =>
    console.error('[HuntAnnounce] catch-up error:', err.message)
  );

  startGrindSweeper(client);
  await reconcileAllPrivateRewards(client).catch(err =>
    console.error('[PrivateRewards] reconcile error:', err.message)
  );
  startPrivateSweeper(client);
  await reconcileAllModTimers(client).catch(err =>
    console.error('[Mod] reconcile error:', err.message)
  );
  startModSweeper(client);
  restoreBossLockTimers(client);

  client.user.setActivity('OwO Town', { type: ActivityType.Watching });
  client.user.setStatus('dnd');

  restoreVoiceAndStartWatchdog(client);
  startServerStatsUpdater(client);
  initEconomyScheduler(client);
  await reconcileAllGiveaways(client).catch(err =>
    console.error('[Giveaways] reconcile error:', err.message)
  );
  startGiveawaySweeper(client);

  // Warm member caches in background & sync level progression from stored message stats
  for (const guild of client.guilds.cache.values()) {
    guild.members.fetch().catch(() => {});
    try { syncGuildLevelsFromMessageStats(guild.id); } catch (_) {}
    try {
      if (migrateLegacyDonationConfig(guild.id)) {
        refreshDonationPanelsNow(guild).catch(() => {});
      }
    } catch (_) {}
  }
});

client.on('guildMemberAdd', (member) => {
  handleGuildMemberAdd(member);
  syncPrivateMember(member).catch(err => console.error('[PrivateRewards] Join sync error:', err.message));
  enforceActiveMuteOnJoin(member).catch(err => console.error('[Mod] Mute rejoin error:', err.message));
  syncMemberVanityTag(member, { logChange: true }).catch(() => {});
  logMemberJoin(member).catch(() => {});
});
client.on('guildMemberUpdate', (oldMember, newMember) => {
  handleGuildMemberUpdate(oldMember, newMember);
  syncPrivateMember(newMember).catch(err => console.error('[PrivateRewards] Role sync error:', err.message));
  handleMemberBoostUpdate(oldMember, newMember).catch(err => console.error('[Boost] Member update error:', err.message));
  syncMemberVanityTag(newMember, { logChange: true }).catch(() => {});
  logMemberRoleUpdate(oldMember, newMember).catch(() => {});
});
client.on('userUpdate', (oldUser, newUser) => {
  handleUserVanityUpdate(client, oldUser, newUser).catch(err =>
    console.error('[Vanity] userUpdate error:', err.message)
  );
});
client.on('guildMemberRemove', (member) => {
  handleGuildMemberRemove(member).catch(err => console.error('[Welcome] Remove cleanup error:', err.message));
  logMemberLeave(member).catch(() => {});
});
client.on('messageReactionAdd', (reaction, user) => {
  void handleReactionRoleEvent(reaction, user, true).catch(err =>
    console.error('[ReactionRole] add error:', err.message)
  );
});
client.on('messageReactionRemove', (reaction, user) => {
  void handleReactionRoleEvent(reaction, user, false).catch(err =>
    console.error('[ReactionRole] remove error:', err.message)
  );
});

client.on('interactionCreate', async (interaction) => {
  await handleSlashInteraction(client, interaction).catch(err =>
    console.error('[Interaction] Error:', err)
  );
});

client.on('messageCreate', async (message) => {
  if (!message.guild) return;

  const gid = message.guild.id;
  const cfg = DB.getConfig(gid);

  if (message.system) {
    const boostHandled = await handleBoostSystemMessage(client, message).catch(err => {
      console.error('[Boost] System message error:', err.message);
      return false;
    });
    if (boostHandled) return;
  }

  if (!message.system && !message.author?.bot && message.author?.id) {
    const trimmedEarly = message.content.trim().toLowerCase();
    if (HUNT_CMD_REGEX.test(trimmedEarly)) recordOwnerHuntTrigger(message);
    else if (BATTLE_CMD_REGEX.test(trimmedEarly)) recordOwnerBattleTrigger(message);

    recordLiveUserMessage(gid, message.author.id, message.createdTimestamp || Date.now());
    recordUserEconCommand(message);
    void processLevelMessage(client, message, cfg).catch(err =>
      console.error('[Leveling] message error:', err.message)
    );
    void processGuessNumberMessage(message).catch(err =>
      console.error('[Minigame] GTN message error:', err.message)
    );
  }

  bumpSticky(client, message);

  // React with mod_no_perms whenever OwO sends a verification/captcha check, track Cookie/Clover economy rewards, and handle Verified OwO Grind snapshots
  if (message.author?.bot && message.author.id === OWO_BOT_ID) {
    void handleOwOVerificationMessage(message, cfg).catch(err =>
      console.error('[OwO Verify] react error:', err?.message || err)
    );
    void handleOwOEconMessage(message, cfg).catch(err =>
      console.error('[Economy] OwO activity error:', err?.message || err)
    );
    void handleVerifiedGrindBotMessage(message, cfg).catch(err =>
      console.error('[VerifiedGrind] Bot snapshot error:', err?.message || err)
    );
    void handlePcPayoutOwOConfirmation(client, message, message.guild).catch(err =>
      console.error('[PC Payout] OwO confirm error:', err?.message || err)
    );
    await handleOwOHuntCustomMessage(client, message).catch(err =>
      console.error('[OwoCustom] Hunt replacer error:', err?.message || err)
    );
    await handleOwOBattleCustomMessage(client, message, false).catch(err =>
      console.error('[OwoCustom] Battle replacer error:', err?.message || err)
    );
  }

  // Lottery entry confirmation watcher
  if (cfg?.lottery_active && message.author.bot && message.author.id === OWO_BOT_ID
      && cfg.lottery_channel_id && message.channel.id === cfg.lottery_channel_id) {
    await handleLotteryEntry(message, message.guild, cfg).catch(err =>
      console.error('[Lottery] entry handling failed:', err.message)
    );
  }

  // Payout channel watcher (OwO bot confirmations only)
  if (message.author.bot && isPayoutChannel(gid, cfg, message.channel.id)
      && !DB.isCategoryIgnored(gid, 'vouch', message.channel.id)) {
    if (message.author.id === OWO_BOT_ID) {
      await tryLogOwOConfirmation(client, message, message.guild);
    }
    return;
  }

  // Bump channel watcher & -bumplb command
  if (cfg?.bump_channel_id && message.channel.id === cfg.bump_channel_id) {
    if (message.author.bot) {
      await handleBumpMessage(client, message, cfg);
    } else if (message.content.startsWith(PREFIX)) {
      await handlePrefixCommand(client, message, cfg);
    }
    return;
  }

  // Pray/Curse confirmation watcher
  if (cfg?.pc_channel_id && message.channel.id === cfg.pc_channel_id && cfg?.pc_event_target_id
      && message.author.bot && message.author.id === OWO_BOT_ID) {
    await handlePcBotConfirmation(message, cfg);
    return;
  }

  // Hunt event confirmation watcher
  if (cfg?.hunt_event_active && cfg.hunt_event_channel_id === message.channel.id
      && ((message.author.bot && message.author.id === OWO_BOT_ID)
          || (cfg.hunt_event_test && message.author.id === cfg.hunt_event_starter_id))) {
    await handleHuntEventConfirmation(message, cfg);
    return;
  }

  // Guild Boss arrival / Boss-Lock watcher
  if (message.author.bot && message.author.id === OWO_BOT_ID) {
    const bossHandled = await handleOwOBossMessage(client, message).catch(err => {
      console.error('[BossLock] Watcher error:', err.message);
      return false;
    });
    if (bossHandled) return;
  }

  // Single-channel Donation watcher (uses Dike's strict parseOwOConfirmation parser)
  if (cfg?.donation_channel_id && message.channel.id === cfg.donation_channel_id
      && message.author.bot && message.author.id === OWO_BOT_ID) {
    await handleLiveDonationMessage(client, message, cfg, { syncPrivateMember }).catch(err =>
      console.error('[Donations] Live tracking error:', err.message)
    );
  }

  if (message.author.bot) return;

  // Vouch channel watcher
  if (cfg?.vouch_channel_id && message.channel.id === cfg.vouch_channel_id
      && !DB.isCategoryIgnored(gid, 'vouch', message.channel.id)) {
    const match = checkVouch(message, gid);
    if (match) {
      await confirmVouch(message, match, cfg);
    } else {
      watchVouchMessageForEdits(message);
    }
  }

  // OwO & Grinding tracking across ALL channels by default (skip if ignored by category)
  await handleVerifiedGrindUserMessage(message, cfg).catch(err =>
    console.error('[VerifiedGrind] User trigger error:', err?.message || err)
  );
  const trimmed = message.content.trim().toLowerCase();
  if (trimmed === 'owo' || trimmed === 'uwu') {
    await handleOwoSay(message, cfg);
    await trackGrindSession(client, message);
    triggerOwnerReminder(client, message, 'owo');
  } else if (HUNT_CMD_REGEX.test(trimmed)) {
    if (!DB.isCategoryIgnored(gid, 'owotracking', message.channel.id)) {
      countStatCommand(huntStatCooldowns, HUNT_STAT_COOLDOWN_MS, gid, message.author.id, 'hunt');
    }
    await trackGrindSession(client, message);
    triggerOwnerReminder(client, message, 'huntbattle');
  } else if (BATTLE_CMD_REGEX.test(trimmed)) {
    if (!DB.isCategoryIgnored(gid, 'owotracking', message.channel.id)) {
      countStatCommand(battleStatCooldowns, BATTLE_STAT_COOLDOWN_MS, gid, message.author.id, 'battle');
    }
    await trackGrindSession(client, message);
    triggerOwnerReminder(client, message, 'huntbattle');
  } else if (/^(?:owo|w)\s*pray\b/i.test(trimmed)) {
    triggerOwnerReminder(client, message, 'pray');
  }

  // Record recent hunters during active hunt event
  if (cfg?.hunt_event_active && message.channel.id === cfg.hunt_event_channel_id
      && HUNT_ALIASES.has(trimmed) && message.member) {
    recordHunter(message.channel.id, message.member);
  }

  if (message.content.startsWith(PREFIX)) {
    await handlePrefixCommand(client, message, cfg).catch(err =>
      console.error('[Prefix] Command error:', err)
    );
  }
});

client.on('messageUpdate', async (oldMessage, newMessage) => {
  if (!newMessage.guild) return;
  const gid = newMessage.guild.id;

  if (!newMessage.author && newMessage.partial && hasPendingBattleInChannel(newMessage.channel.id)) {
    const hydrated = await newMessage.fetch().catch(() => null);
    if (hydrated?.author?.id === OWO_BOT_ID) {
      await handleOwOBattleCustomMessage(client, hydrated, true).catch(err =>
        console.error('[OwoCustom] Battle edit replacer error (partial):', err?.message || err)
      );
      return;
    }
  }

  if (newMessage.author?.bot) {
    const cfg = DB.getConfig(gid);
    if (newMessage.author.id === OWO_BOT_ID && isPayoutChannel(gid, cfg, newMessage.channel.id)
        && !DB.isCategoryIgnored(gid, 'vouch', newMessage.channel.id)) {
      const full = newMessage.partial ? await newMessage.fetch().catch(() => null) : newMessage;
      if (full) await tryLogOwOConfirmation(client, full, newMessage.guild);
    }
    if (cfg?.lottery_active && newMessage.author.id === OWO_BOT_ID
        && cfg?.lottery_channel_id && newMessage.channel.id === cfg.lottery_channel_id) {
      const full = newMessage.partial ? await newMessage.fetch().catch(() => null) : newMessage;
      if (full) await handleLotteryEntry(full, newMessage.guild, cfg).catch(err =>
        console.error('[Lottery] entry handling failed (edit):', err.message)
      );
    }
    if (cfg?.donation_channel_id && newMessage.channel.id === cfg.donation_channel_id
        && newMessage.author.id === OWO_BOT_ID) {
      const full = newMessage.partial ? await newMessage.fetch().catch(() => null) : newMessage;
      if (full) await handleLiveDonationMessage(client, full, cfg, { syncPrivateMember }).catch(err =>
        console.error('[Donations] Edit tracking error:', err.message)
      );
    }
    if (newMessage.author.id === OWO_BOT_ID) {
      const full = newMessage.partial ? await newMessage.fetch().catch(() => null) : newMessage;
      if (full) {
        await handleOwOVerificationMessage(full, cfg).catch(err =>
          console.error('[OwO Verify] edit react error:', err?.message || err)
        );
        await handleOwOBossMessage(client, full).catch(() => {});
        await handleOwOEconMessage(full, cfg).catch(() => {});
        await handleVerifiedGrindBotMessage(full, cfg).catch(() => {});
        await handlePcPayoutOwOConfirmation(client, full, newMessage.guild).catch(err =>
          console.error('[PC Payout] OwO edit confirm error:', err?.message || err)
        );
        await handleOwOBattleCustomMessage(client, full, true).catch(err =>
          console.error('[OwoCustom] Battle edit replacer error:', err?.message || err)
        );
      }
    }
    return;
  }

  await handleVouchMessageUpdate(newMessage);
  await logMessageUpdate(oldMessage, newMessage).catch(() => {});
});

client.on('messageDelete', (message) => {
  logMessageDelete(message).catch(() => {});
});
client.on('messageDeleteBulk', (messages, channel) => {
  logMessageDeleteBulk(messages, channel).catch(() => {});
});
client.on('voiceStateUpdate', (oldState, newState) => {
  logVoiceStateUpdate(oldState, newState).catch(() => {});
});
client.on('channelCreate', (ch) => { logChannelCreate(ch).catch(() => {}); });
client.on('channelDelete', (ch) => { logChannelDelete(ch).catch(() => {}); });
client.on('channelUpdate', (oldCh, newCh) => { logChannelUpdate(oldCh, newCh).catch(() => {}); });
client.on('roleCreate', (role) => { logRoleChange(role.guild, 'create', role).catch(() => {}); });
client.on('roleDelete', (role) => { logRoleChange(role.guild, 'delete', role).catch(() => {}); });
client.on('roleUpdate', (oldR, newR) => { logRoleChange(newR.guild, 'update', newR, oldR).catch(() => {}); });
client.on('inviteCreate', (inv) => { logInviteEvent(inv, true).catch(() => {}); });
client.on('inviteDelete', (inv) => { logInviteEvent(inv, false).catch(() => {}); });
client.on('guildBanAdd', (ban) => { handleGuildBanAdd(ban).catch(() => {}); });
client.on('guildBanRemove', (ban) => { handleGuildBanRemove(ban).catch(() => {}); });

client.on('error', err => console.error('Client error:', err));
process.on('unhandledRejection', err => console.error('Unhandled rejection:', err));
process.on('uncaughtException', err => console.error('Uncaught exception (bot is continuing):', err));

client.login(process.env.BOT_TOKEN);
