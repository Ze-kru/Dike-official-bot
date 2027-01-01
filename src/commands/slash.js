'use strict';

const { SlashCommandBuilder, ChannelType, ComponentType, REST, Routes } = require('discord.js');
const DB = require('../../db');
const {
  OWNER_ID, IGNORE_CATEGORIES, EMOJIS, DEFAULT_EMBED_COLOR, DEFAULT_WELCOME_COLOR, COLOR_SUCCESS, COLOR_DANGER, COLOR_MUTED, COLOR_WARNING,
  ECON_RARITY_ORDER, ECON_RARITY_META, ECON_DEFAULT_SOURCES,
} = require('../constants');
const {
  fmt, parseAmount, parseDuration, fmtDuration,
  parseHexColor, formatHexColor, getStyle, getEmbedColor, isModSystemEnabled,
  isOwner, isOwnerOrAdmin, isAuthorized, isBossLockAuthorized, GRANTABLE_COMMANDS, hasCommandAccess,
  dayKey, weekKey, getCurrentPTMonday, buildNclDates, getNextMondayResetAt, getPTDateParts,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, replyV2, sendV2,
} = require('../v2');
const { PLAYER_CATEGORIES, ADMIN_CATEGORIES, sendHelpMenu } = require('../help');
const { VIEW_CATEGORIES, sendConfigView } = require('../configView');
const {
  getPayoutChannels, setPayoutChannels, cancelVouchDeadline, buildVouchPromptCard,
} = require('../features/vouch');
const {
  clearGuildGrindSessions, setGrindLogChannel,
} = require('../features/grinding');
const {
  cancelOwoWeeklyExpiry, clearOwoLbCache, runDailyOwoCheck, buildDailyCheckPanel, runWeeklyOwoCheck, buildWeeklyCheckPanel, markWeeklyRewardPaid,
} = require('../features/owo');
const {
  sendPcCongrats, confirmPcEventInteraction,
  openPcPayoutMenu, handlePcPayoutInteraction,
} = require('../features/prayCurse');
const {
  buildHuntPayoutComponents, buildWeeklyLbComponents,
} = require('../features/huntAnnounce');
const {
  handleWelcomeQuickPingButton,
} = require('../features/welcome');
const {
  getSelfRolesConfig, saveSelfRolesConfig, parseEmojiInput,
  postOrRefreshSelfRoles, handleSelfRoleButton, buildSelfRolesSummaryComponents,
} = require('../features/selfRoles');
const {
  hasVoiceLib, connectToVoice, scheduleGhost, cancelGhost, buildGhostListComponents,
} = require('../features/utility');
const { refreshAllLiveBoards, refreshAllPanelsDetailed } = require('../features/styleRefresh');
const { postBumpLeaderboard } = require('../features/bump');
const { refreshLotteryBoard } = require('../features/lottery');
const { sendMailBox, handleMailInteraction } = require('../features/mail');
const {
  formatCompactCowoncy, getDonationTiers, ensureDefaultDonationTiers, migrateLegacyDonationConfig,
  getDonationRecipientIds, getDonationRecipientId, setDonationRecipients,
  syncDonorTierRoles, syncGradientExclusiveRoles, syncAllDonorsToCurrentTiers, upsertDonationTier, refreshDonationPanelsNow,
  applyDonationRecord, scanDonationChannelHistory, updateDonationLeaderboard, scheduleDonationLeaderboard,
  sendDonationMeCard, handleDonationMeInteraction, buildDonationStatusPanel, sendDonationLeaderboardCard,
} = require('../features/donations');
const {
  KINDS, MONTH, isPermanentMs, hasPrivateTime, parsePrivateDuration, formatPrivateDuration,
  syncPrivateMember, backfillRewardRoles, syncRoleRewardDelta, giftOrExtendPrivate, revokeAllPrivateRewards,
  sendPrivateMeCard, sendPrivateEditPrompt, handlePrivateInteraction,
} = require('../features/privateRewards');
const {
  isModAdmin, handleStaffActionToggleButton, handleModAppealInteraction, replyNoModPerms,
} = require('../features/moderation');
const {
  attachModAndLogSetupGroups, handleSetupModAndLogsSlash, buildModSlashCommands, handleModSlash,
} = require('./modSlash');
const {
  DEFAULT_BOSS_REASON, activateBossLock, disableBossLock, buildBossStatusPanel,
} = require('../features/bossLock');
const {
  syncAllGuildVanityTags,
} = require('../features/vanityTag');
const {
  sendWhoisCard,
} = require('../features/whois');
const {
  handleTemplateSlash, handleTemplateAutocomplete, handleTemplateModalSubmit,
} = require('../features/templates');
const {
  scanPayoutChannelsHistory, sendEarningsCard, sendServerSpendingCard,
} = require('../features/earnings');
const {
  handleReactionRoleSlash,
} = require('../features/reactionRoles');
const {
  buildMessageScanProgressPanel, handleMessageScanButton, scanGuildMessageHistory,
} = require('../features/messages');
const {
  buildBoosterCongratsComponents, postBoosterPerksMessage, refreshBoosterPerksMessage, grantManualTwoBoost, revokeManualBoost,
} = require('../features/boosts');
const {
  postOrRefreshStaticPanel, handleHuntPanelButton, handleBumpPanelButton, handleGrinderPanelButton, handleEconPanelButton,
} = require('../features/serverPanels');
const {
  getEconConfig, saveEconConfig, creditCoins, setCoins, wipeCoins, scheduleNextDrop, spawnFreeDrop,
  buildWalletComponents, buildEarnComponents, handleGiveCoins, handleGiftCoins, getYesterdayKeyPT,
  buildEconomyConfigView, buildDefaultGratitudeMessage, handleEconomyButtonInteraction,
} = require('../features/economy');
const {
  MONTH: PRV_MONTH, extendBoostGraceOrTime,
} = require('../features/privateRewards');
const {
  clearGuildVerifiedRequests,
} = require('../features/verifiedGrind');
const {
  DEFAULT_LEVEL_COOLDOWN_MS, syncGuildLevelsFromMessageStats, backfillLevel5Role,
  isLevelIgnored, resetUserLevel, setUserLevelIgnored,
  handleLevelCardReply, handleLevelLeaderboardReply,
} = require('../features/leveling');
const {
  REMINDER_TYPES, getOwnerRemindersConfig, saveOwnerReminderTypeConfig, downloadAttachmentText, parseAndSanitizeReminderJson,
  buildReminderSendPayload, clearOwnerReminderTimer, showReminderJsonModal, handleReminderModalSubmit,
  handleReminderToggleButton, buildReminderStatusPanel,
} = require('../features/reminders');
const {
  SYNC_PREFIX, VARIANT_META, getOwnerOwoConfig, saveOwnerOwoConfig, fetchPortalEmojiInventory, clearAllSyncedPortalEmojis,
  buildHuntSendPayload, buildBattleSendPayload, buildSampleHunt, buildSampleBattle, sendCustomPayload,
  buildOwoCustomStatusPanel, showOwoCustomJsonModal, hasLocalAttachmentUrl, resolveSpecEmojis,
  handleOwoCustomModalSubmit, handleOwoCustomButton,
} = require('../features/owoCustomizer');
const {
  sendProfileCard, handleProfileButtonInteraction,
} = require('../features/profile');
const {
  handleMinigameSlash, handleMinigameButton,
} = require('../features/minigames');
const {
  postOrRefreshServerStats, parseServerStatsColor,
} = require('../features/serverStats');
const {
  getGiveawayConfig, canCreateGiveaway, canManageGiveaway, launchGiveawayFromData,
  endGiveaway, rerollGiveaway, refreshGiveawayMessage, openDraftStudio,
  templateToDraftOpts, buildTemplatePickerPanel, handleGiveawayInteraction,
} = require('../features/giveaways');

// Non-ephemeral updater for long-running scans: uses the bot token via channel.messages.edit
// (never expires after Discord's 15-minute interaction webhook limit) and falls back to channel.send.
async function createLongScanUpdater(interaction) {
  await interaction.deferReply();
  const replyMsg = await interaction.fetchReply().catch(() => null);
  let editing = false;

  const editStatus = async (components) => {
    if (editing) return;
    editing = true;
    const payload = v2Payload(components, { allowedMentions: { parse: [] } });
    try {
      // Resolve the deferred interaction webhook cleanly during the first 12 minutes
      // so Discord never displays "The application did not respond".
      if (Date.now() - interaction.createdTimestamp < 12 * 60 * 1000) {
        const edited = await interaction.editReply(payload).catch(() => null);
        if (edited) return true;
      }
      if (replyMsg && interaction.channel?.messages) {
        const edited = await interaction.channel.messages.edit(replyMsg.id, payload).catch(() => null);
        if (edited) return true;
      }
      return false;
    } finally {
      editing = false;
    }
  };

  const finish = async (components) => {
    const payload = v2Payload(components, { allowedMentions: { parse: [] } });
    if (Date.now() - interaction.createdTimestamp < 12 * 60 * 1000) {
      const edited = await interaction.editReply(payload).catch(() => null);
      if (edited) return edited;
    }
    if (replyMsg && interaction.channel?.messages) {
      const edited = await interaction.channel.messages.edit(replyMsg.id, payload).catch(() => null);
      if (edited) return edited;
    }
    if (interaction.channel) {
      return sendV2(interaction.channel, components, { allowedMentions: { parse: [] } });
    }
    return null;
  };

  return { editStatus, finish };
}

const BANNER_CHOICES = [
  { name: 'Help', value: 'help' },
  { name: 'Self-Roles', value: 'roles' },
  { name: 'Vouch', value: 'vouch' },
  { name: 'Leaderboards', value: 'leaderboard' },
  { name: 'Hunt', value: 'hunt' },
  { name: 'Welcome', value: 'welcome' },
  { name: 'Lottery', value: 'lottery' },
  { name: 'Bump', value: 'bump' },
  { name: 'Pray/Curse', value: 'praycurse' },
  { name: 'Config', value: 'config' },
  { name: 'Divider', value: 'divider' },
];
const TEXT_CH = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const VOICE_CH = [ChannelType.GuildVoice, ChannelType.GuildStageVoice];
const IGNORE_CHOICES = Object.entries(IGNORE_CATEGORIES).map(([value, meta]) => ({
  name: `${meta.label} (${value})`,
  value,
}));

function buildSlashCommands(cfg = null) {
  const setup = new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Configure Dike server settings')
    .addSubcommand(s => s
      .setName('view')
      .setDescription('View server settings (23 dedicated ungrouped sections)')
      .addStringOption(o => o.setName('section').setDescription('Jump directly to any config section').setAutocomplete(true))
    )
    .addSubcommand(s => s
      .setName('color')
      .setDescription('Set embed accent color')
      .addStringOption(o => o.setName('hex').setDescription('Hex or reset').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('style')
      .setDescription('Switch embed style')
      .addStringOption(o => o.setName('mode').setDescription('Style').setRequired(true).addChoices(
        { name: 'Gothic Noir', value: 'gothic' },
        { name: 'Soft White', value: 'softwhite' },
        { name: 'Minimal Plain', value: 'minimal' },
      ))
    )
    .addSubcommand(s => s
      .setName('moderation')
      .setDescription('Turn all moderation commands & audit/server logging ON or OFF')
      .addBooleanOption(o => o.setName('enabled').setDescription('Enable or disable all moderation & logging').setRequired(true))
    )
    .addSubcommandGroup(g => g
      .setName('vouch')
      .setDescription('Vouch & ban settings')
      .addSubcommand(s => s
        .setName('payout')
        .setDescription('Manage payout channels')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear_all' },
        ))
        .addChannelOption(o => o.setName('channel').setDescription('Channel').addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('vouch-channel')
        .setDescription('Set vouch channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('log')
        .setDescription('Set vouch log channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('staffrole')
        .setDescription('Set staff role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('banrole')
        .setDescription('Set reward ban role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('bantime')
        .setDescription('Set ban duration')
        .addStringOption(o => o.setName('duration').setDescription('e.g. 1d, 24h').setRequired(true))
      )
    )
    .addSubcommandGroup(g => g
      .setName('bump')
      .setDescription('Bump settings')
      .addSubcommand(s => s
        .setName('channel')
        .setDescription('Set bump channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('role')
        .setDescription('Set bump ping role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('board')
        .setDescription('Set bump board channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
    )
    .addSubcommandGroup(g => g
      .setName('owo')
      .setDescription('OwO roles & announcements')
      .addSubcommand(s => s
        .setName('leaderboard')
        .setDescription('Set OwO board channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('daily50')
        .setDescription('Set Daily 50 role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('daily100')
        .setDescription('Set Daily 100 role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('daily500')
        .setDescription('Set Daily 500 role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('topg')
        .setDescription('Set Top Grinder role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('weeklyrole')
        .setDescription('Set Weekly 500+ role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('weeklyduration')
        .setDescription('Set weekly expiry')
        .addStringOption(o => o.setName('duration').setDescription('e.g. 24h, 3d').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('weeklylog')
        .setDescription('Set weekly log channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('announce')
        .setDescription('Set Monday announce channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
    )
    .addSubcommandGroup(g => g
      .setName('grind')
      .setDescription('Grind alerts & verified tracking')
      .addSubcommand(s => s
        .setName('tracking')
        .setDescription('Toggle grind tracking')
        .addBooleanOption(o => o.setName('enabled').setDescription('Enabled').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('alert-toggle')
        .setDescription('Toggle grind warnings')
        .addBooleanOption(o => o.setName('enabled').setDescription('Enabled').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('alert-channel')
        .setDescription('Set grind alert channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('log')
        .setDescription('Set grinder log channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').addChannelTypes(...TEXT_CH))
        .addBooleanOption(o => o.setName('disable').setDescription('Turn off'))
      )
      .addSubcommand(s => s
        .setName('verified-channels')
        .setDescription('Allowed verified channels')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear' },
        ))
        .addChannelOption(o => o.setName('channel').setDescription('Channel').addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('verified-categories')
        .setDescription('Allowed verified categories')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear' },
        ))
        .addChannelOption(o => o.setName('category').setDescription('Category').addChannelTypes(ChannelType.GuildCategory))
      )
      .addSubcommand(s => s
        .setName('verified-toggle')
        .setDescription('Toggle Verified Grind on/off')
        .addBooleanOption(o => o.setName('enabled').setDescription('Enabled').setRequired(true))
      )
    )
    .addSubcommandGroup(g => g
      .setName('pc')
      .setDescription('Pray/Curse settings')
      .addSubcommand(s => s
        .setName('channel')
        .setDescription('Set P/C channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('payout')
        .setDescription('Set P/C payout channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('rate')
        .setDescription('Set P/C payout rate')
        .addIntegerOption(o => o.setName('amount').setDescription('Amount').setRequired(true).setMinValue(1))
      )
    )
    .addSubcommandGroup(g => g
      .setName('lottery')
      .setDescription('Lottery settings')
      .addSubcommand(s => s
        .setName('channel')
        .setDescription('Set lottery channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('board')
        .setDescription('Set lottery board channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('role')
        .setDescription('Set lottery role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('min-entry')
        .setDescription('Set min entry amount')
        .addStringOption(o => o.setName('amount').setDescription('Amount (e.g. 100k)').setRequired(true))
      )
    )
    .addSubcommandGroup(g => g
      .setName('welcome')
      .setDescription('Welcome settings')
      .addSubcommand(s => s
        .setName('channel')
        .setDescription('Set welcome channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('pingrole')
        .setDescription('Set quick ping role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear role'))
      )
      .addSubcommand(s => s
        .setName('color')
        .setDescription('Set welcome accent color')
        .addStringOption(o => o.setName('hex').setDescription('Hex or reset').setRequired(true))
      )
    )
    .addSubcommandGroup(g => g
      .setName('banners')
      .setDescription('Configure panel banners')
      .addSubcommand(s => s
        .setName('set')
        .setDescription('Set panel banner URL')
        .addStringOption(o => o.setName('panel').setDescription('Panel').setRequired(true).addChoices(...BANNER_CHOICES))
        .addStringOption(o => o.setName('url').setDescription('Image URL').setRequired(true))
        .addStringOption(o => o.setName('style').setDescription('Style').addChoices(
          { name: 'Gothic Noir', value: 'gothic' },
          { name: 'Soft White', value: 'softwhite' },
          { name: 'Minimal Plain', value: 'minimal' },
        ))
      )
      .addSubcommand(s => s
        .setName('clear')
        .setDescription('Reset panel banner')
        .addStringOption(o => o.setName('panel').setDescription('Panel').setRequired(true).addChoices(...BANNER_CHOICES))
        .addStringOption(o => o.setName('style').setDescription('Style').addChoices(
          { name: 'Gothic Noir', value: 'gothic' },
          { name: 'Soft White', value: 'softwhite' },
          { name: 'Minimal Plain', value: 'minimal' },
        ))
      )
    )
    .addSubcommandGroup(g => g
      .setName('emojis')
      .setDescription('Configure custom emojis')
      .addSubcommand(s => s
        .setName('set')
        .setDescription('Bind custom emoji')
        .addStringOption(o => o.setName('slot').setDescription('Slot').setRequired(true).setAutocomplete(true))
        .addStringOption(o => o.setName('emoji').setDescription('Emoji').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('reset')
        .setDescription('Reset emoji slot')
        .addStringOption(o => o.setName('slot').setDescription('Slot').setRequired(true).setAutocomplete(true))
      )
      .addSubcommand(s => s
        .setName('list')
        .setDescription('List emoji slots')
      )
    )
    .addSubcommandGroup(g => g
      .setName('vanity')
      .setDescription('Server Tag auto-role')
      .addSubcommand(s => s
        .setName('role')
        .setDescription('Set or clear vanity role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear role'))
      )
      .addSubcommand(s => s
        .setName('sync')
        .setDescription('Sync Server Tag members')
      )
      .addSubcommand(s => s
        .setName('ignore-user')
        .setDescription('Ignore vanity users')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear' },
        ))
        .addUserOption(o => o.setName('user').setDescription('User'))
      )
    )
    .addSubcommandGroup(g => g
      .setName('boss')
      .setDescription('Boss-Lock settings')
      .addSubcommand(s => s
        .setName('channel')
        .setDescription('Set boss channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('role')
        .setDescription('Set Boss-Lock role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear role'))
      )
    );
  const modEnabled = isModSystemEnabled(cfg);
  if (modEnabled) {
    attachModAndLogSetupGroups(setup);
  }

  const ignore = new SlashCommandBuilder()
    .setName('ignore')
    .setDescription('Enable or disable tracking categories per channel')
    .addSubcommand(s => s
      .setName('set')
      .setDescription('Ignore or re-enable a category in a channel')
      .addStringOption(o => o.setName('category').setDescription('Feature category').setRequired(true).addChoices(...IGNORE_CHOICES))
      .addChannelOption(o => o.setName('channel').setDescription('Target channel').setRequired(true).addChannelTypes(...TEXT_CH))
      .addStringOption(o => o.setName('mode').setDescription('Ignore or Enable').setRequired(true).addChoices(
        { name: 'Ignore (disable in this channel)', value: 'ignore' },
        { name: 'Enable (track in this channel)', value: 'enable' },
      ))
    )
    .addSubcommand(s => s
      .setName('list')
      .setDescription('Show ignored channels for all categories')
    );

  const pcEvent = new SlashCommandBuilder()
    .setName('pc-event')
    .setDescription('Start a new Pray/Curse event')
    .addStringOption(o => o.setName('type').setDescription('Event type').setRequired(true).addChoices(
      { name: 'Pray', value: 'pray' },
      { name: 'Curse', value: 'curse' },
    ))
    .addUserOption(o => o.setName('target').setDescription('Target player').setRequired(true))
    .addIntegerOption(o => o.setName('goal').setDescription('Required count per claim').setRequired(true).setMinValue(1));

  const pcAdd = new SlashCommandBuilder()
    .setName('pcadd')
    .setDescription('Manually credit Pray/Curse progress to a player (Owner only)')
    .addUserOption(o => o.setName('player').setDescription('Player').setRequired(true))
    .addIntegerOption(o => o.setName('amount').setDescription('Amount to add').setRequired(true).setMinValue(1));

  const pcWipe = new SlashCommandBuilder()
    .setName('pcwipe')
    .setDescription('Wipe all Pray/Curse progress, claims, earnings, and active event (Owner only)');

  const pcPayout = new SlashCommandBuilder()
    .setName('pc-payout')
    .setDescription('Open the interactive Pray/Curse Event Payout queue menu');

  const vouchClear = new SlashCommandBuilder()
    .setName('vouch-clear')
    .setDescription('Delete a pending vouch entry by ID')
    .addIntegerOption(o => o.setName('id').setDescription('Pending vouch ID (from -pending)').setRequired(true).setMinValue(1));

  const weeklyPaid = new SlashCommandBuilder()
    .setName('weekly-paid')
    .setDescription('Pay out a weekly 500+ OwO grinder, send vouch prompt, and remove their role')
    .addUserOption(o => o.setName('player').setDescription('Player to pay').setRequired(true))
    .addStringOption(o => o.setName('amount').setDescription('Cowoncy amount (e.g. 250k, 1m)').setRequired(true));

  const announceTest = new SlashCommandBuilder()
    .setName('announce-test')
    .setDescription('Preview next Monday\'s hunt payout announcement here (no pings)');

  const ghost = new SlashCommandBuilder()
    .setName('ghost')
    .setDescription('Manage recurring ghost role pings')
    .addSubcommand(s => s
      .setName('add')
      .setDescription('Schedule a recurring ghost ping')
      .addRoleOption(o => o.setName('role').setDescription('Role to ping').setRequired(true))
      .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      .addStringOption(o => o.setName('interval').setDescription('Interval (e.g. 2h, 30m, 1d)').setRequired(true))
    )
    .addSubcommand(s => s.setName('list').setDescription('List active ghost pings'))
    .addSubcommand(s => s
      .setName('remove')
      .setDescription('Remove a ghost ping job by ID')
      .addIntegerOption(o => o.setName('id').setDescription('Ghost ping ID').setRequired(true).setMinValue(1))
    );

  const vc = new SlashCommandBuilder()
    .setName('vc')
    .setDescription('Keep Dike connected to a voice channel (Owner only)')
    .addSubcommand(s => s
      .setName('join')
      .setDescription('Join and stay connected to a voice channel while online')
      .addChannelOption(o => o.setName('channel').setDescription('Voice channel').setRequired(true).addChannelTypes(...VOICE_CH))
    );

  const help = new SlashCommandBuilder()
    .setName('help')
    .setDescription('Open Dike\'s player command list')
    .addStringOption(o => o
      .setName('category')
      .setDescription('Jump directly to a player help category')
      .addChoices(
        { name: 'Home — All Categories', value: 'home' },
        ...PLAYER_CATEGORIES.map(c => ({ name: `${c.label} — ${c.summary}`.slice(0, 100), value: c.id }))
      )
    );
  const ahelp = new SlashCommandBuilder()
    .setName('ahelp')
    .setDescription('Open Dike\'s staff/admin command list (all 24 categories)')
    .addStringOption(o => o
      .setName('category')
      .setDescription('Jump directly to any staff/admin command category')
      .addChoices(
        { name: 'Home — All 24 Categories', value: 'home' },
        ...ADMIN_CATEGORIES.slice(0, 24).map(c => ({ name: `${c.label} — ${c.summary}`.slice(0, 100), value: c.id }))
      )
    );

  const roles = new SlashCommandBuilder()
    .setName('roles')
    .setDescription('Configure and post the self-roles menu (Staff+)')
    .addSubcommand(s => s
      .setName('post')
      .setDescription('Post the Self-Roles panel in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel').setRequired(true).addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('refresh')
      .setDescription('Update the posted Self-Roles panel in place')
    )
    .addSubcommand(s => s
      .setName('view')
      .setDescription('View all configured self-roles and required roles')
    )
    .addSubcommand(s => s
      .setName('banner')
      .setDescription('Set the Self-Roles banner image URL')
      .addStringOption(o => o.setName('url').setDescription('Image URL').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('color')
      .setDescription('Set the Self-Roles accent hex color (e.g. #2E8BFF)')
      .addStringOption(o => o.setName('hex').setDescription('Hex color').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('ping-add')
      .setDescription('Add or update a multi-toggle ping role')
      .addRoleOption(o => o.setName('role').setDescription('Role to toggle').setRequired(true))
      .addStringOption(o => o.setName('description').setDescription('Short description shown on the menu').setRequired(true))
      .addStringOption(o => o.setName('emoji').setDescription('Custom emoji or Unicode emoji').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('ping-remove')
      .setDescription('Remove a ping role from the menu')
      .addRoleOption(o => o.setName('role').setDescription('Role to remove').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('exclusive-add')
      .setDescription('Add a single-select exclusive role (e.g. gradient color)')
      .addRoleOption(o => o.setName('role').setDescription('Exclusive role to add').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('exclusive-remove')
      .setDescription('Remove a single-select exclusive role')
      .addRoleOption(o => o.setName('role').setDescription('Exclusive role to remove').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('exclusive-req')
      .setDescription('Manage which roles are allowed to pick from the exclusive section')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
        { name: 'Add allowed role', value: 'add' },
        { name: 'Remove allowed role', value: 'remove' },
        { name: 'Clear all (allow everyone)', value: 'clear' },
      ))
      .addRoleOption(o => o.setName('role').setDescription('Required role (for add/remove)'))
    );

  const mail = new SlashCommandBuilder()
    .setName('mail')
    .setDescription('Open your Dike Mail inbox for Pray/Curse claims and Private perks');

  const donate = new SlashCommandBuilder()
    .setName('donate')
    .setDescription('Track cowoncy donations in one channel and manage donor tiers')
    .addSubcommand(s => s
      .setName('me')
      .setDescription('View your tracked donations, donor tier, and transfer history')
    )
    .addSubcommand(s => s
      .setName('channel')
      .setDescription('Set the single donation channel, scan its full history, and create the leaderboard')
      .addChannelOption(o => o.setName('channel').setDescription('Single channel where donations happen').setRequired(true).addChannelTypes(...TEXT_CH))
      .addUserOption(o => o.setName('recipient').setDescription('User receiving donations (defaults to server/bot owner)'))
      .addChannelOption(o => o.setName('lb_channel').setDescription('Channel for the persistent Donation Leaderboard (defaults to donation channel)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('recipient')
      .setDescription('Manage allowed founder/recipient users who receive cowoncy donations (Owner only)')
      .addStringOption(o => o
        .setName('action')
        .setDescription('Add, remove, set, list, or clear recipients (defaults to add with user, else list)')
        .addChoices(
          { name: 'Add Recipient', value: 'add' },
          { name: 'Remove Recipient', value: 'remove' },
          { name: 'Set Single Recipient', value: 'set' },
          { name: 'List Recipients', value: 'list' },
          { name: 'Clear / Reset to Owner', value: 'clear' },
        )
      )
      .addUserOption(o => o.setName('user').setDescription('Founder / recipient user'))
      .addBooleanOption(o => o.setName('rescan').setDescription('Rebuild totals from channel history after change (default true)'))
    )
    .addSubcommand(s => s
      .setName('setup')
      .setDescription('Add or customize a donor tier threshold, perk description, and channel/role times')
      .addStringOption(o => o.setName('threshold').setDescription('Required cumulative cowoncy (e.g. 5m, 10m, 50m)').setRequired(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to grant at this threshold').setRequired(true))
      .addStringOption(o => o.setName('description').setDescription('Perk description for the panel ("clear" to empty)'))
      .addStringOption(o => o.setName('channel_time').setDescription('Private Channel reward duration (e.g. 21d, 1m, permanent, off)'))
      .addStringOption(o => o.setName('role_time').setDescription('Custom Role reward duration (e.g. 21d, 1m, permanent, off)'))
    )
    .addSubcommand(s => s
      .setName('remove')
      .setDescription('Remove a donor tier role or threshold')
      .addRoleOption(o => o.setName('role').setDescription('Tier role to remove'))
      .addStringOption(o => o.setName('threshold').setDescription('Or threshold amount to remove (e.g. 5m)'))
    )
    .addSubcommand(s => s
      .setName('add')
      .setDescription('Manually add or subtract cowoncy from a donor total')
      .addUserOption(o => o.setName('donor').setDescription('Donor').setRequired(true))
      .addStringOption(o => o.setName('amount').setDescription('Amount (e.g. 500k, 2m, or -500k to subtract)').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('log')
      .setDescription('Set the donation log channel')
      .addChannelOption(o => o.setName('channel').setDescription('Log channel').setRequired(true).addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('lb')
      .setDescription('Post or update the persistent Donation Leaderboard')
      .addChannelOption(o => o.setName('channel').setDescription('Optional channel to move/post leaderboard in').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('status')
      .setDescription('Inspect donation channel, recipient, tier roles, and totals')
    )
    .addSubcommand(s => s.setName('enable').setDescription('Enable live donation tracking'))
    .addSubcommand(s => s.setName('disable').setDescription('Pause live donation tracking'))
    .addSubcommand(s => s
      .setName('rescan')
      .setDescription('Scan the donation channel message history and rebuild/update the leaderboard')
      .addBooleanOption(o => o.setName('wipe').setDescription('Clear existing scanned totals before rebuilding (default false)'))
    )
    .addSubcommand(s => s
      .setName('retry')
      .setDescription('Re-sync stacking donor tier roles and private rewards without altering totals')
      .addUserOption(o => o.setName('donor').setDescription('Optional specific donor to sync'))
    );

  const prv = new SlashCommandBuilder()
    .setName('private')
    .setDescription('Timed Private Channels & Custom Gradient Roles for donors')
    .addSubcommand(s => s.setName('me').setDescription('Check your private channel, custom role, and mail balance'))
    .addSubcommand(s => s.setName('edit').setDescription('Customize your active private channel or custom gradient role'))
    .addSubcommand(s => s
      .setName('setup')
      .setDescription('Configure the Private Channels category, role anchor, and log channel')
      .addChannelOption(o => o.setName('category').setDescription('Category for private channels').setRequired(true).addChannelTypes(ChannelType.GuildCategory))
      .addRoleOption(o => o.setName('role_anchor').setDescription('Existing role below which custom roles are placed'))
      .addChannelOption(o => o.setName('log_channel').setDescription('Log channel for private rewards').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('reward')
      .setDescription('Link a donor tier role to private channel / custom role timed rewards')
      .addRoleOption(o => o.setName('tier_role').setDescription('Donor tier role').setRequired(true))
      .addStringOption(o => o.setName('channel_duration').setDescription('e.g. 21d, 1m, permanent, or "off"'))
      .addStringOption(o => o.setName('role_duration').setDescription('e.g. 21d, 1m, permanent, or "off"'))
    )
    .addSubcommand(s => s
      .setName('gift')
      .setDescription('Admin/Owner: gift or extend a private channel / custom role directly')
      .addUserOption(o => o.setName('user').setDescription('Recipient').setRequired(true))
      .addStringOption(o => o.setName('type').setDescription('Reward type').setRequired(true).addChoices(
        { name: 'Private Channel', value: 'channel' },
        { name: 'Custom Role', value: 'role' },
        { name: 'Both (Channel + Role)', value: 'both' },
      ))
      .addStringOption(o => o.setName('duration').setDescription('Duration (e.g. 7d, 30d, 12h)').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('extend')
      .setDescription('Extend a user\'s active or banked private perk duration')
      .addUserOption(o => o.setName('user').setDescription('Member').setRequired(true))
      .addStringOption(o => o.setName('type').setDescription('Reward type').setRequired(true).addChoices(
        { name: 'Private Channel', value: 'channel' },
        { name: 'Custom Role', value: 'role' },
        { name: 'Both (Channel + Role)', value: 'both' },
      ))
      .addStringOption(o => o.setName('duration').setDescription('Duration to add (e.g. 7d, 14d)').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('revoke')
      .setDescription('Revoke active and banked private perks from a member')
      .addUserOption(o => o.setName('user').setDescription('Member').setRequired(true))
    )
    .addSubcommand(s => s.setName('list').setDescription('List active & unclaimed banked private channels and roles'))
    .addSubcommand(s => s
      .setName('log')
      .setDescription('Set the Private Rewards log channel')
      .addChannelOption(o => o.setName('channel').setDescription('Log channel').setRequired(true).addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('notice')
      .setDescription('Set the channel where private reward claim alerts are posted (or turn off)')
      .addChannelOption(o => o.setName('channel').setDescription('Notice channel').addChannelTypes(...TEXT_CH))
      .addBooleanOption(o => o.setName('disable').setDescription('Turn off channel claim alerts'))
    );

  const donatelb = new SlashCommandBuilder()
    .setName('donatelb')
    .setDescription('View the server donation leaderboard right in this channel');

  const say = new SlashCommandBuilder()
    .setName('say')
    .setDescription('Make Dike say a message (Staff+)')
    .addStringOption(o => o.setName('message').setDescription('Message content for Dike to send').setRequired(true).setMaxLength(2000))
    .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reply_to').setDescription('Optional message ID in target channel to reply to'))
    .addBooleanOption(o => o.setName('allow_pings').setDescription('Allow user/role mentions (Admin+ only)'));

  const whois = new SlashCommandBuilder()
    .setName('whois')
    .setDescription('Inspect member info, account/join age, roles, donations & staff check (Staff+)')
    .addUserOption(o => o.setName('user').setDescription('User to inspect (defaults to you)'));

  const bossLock = new SlashCommandBuilder()
    .setName('boss-lock')
    .setDescription('Server-wide OwO Guild Boss lock & auto-unlock timer')
    .addSubcommand(s => s
      .setName('lock')
      .setDescription('Lock OwO Guild Boss server-wide — reads OwO timer & auto-unlocks when boss runs away')
      .addStringOption(o => o.setName('reason').setDescription('Reason shown (defaults to "Hard boss, Save your tickets!")'))
      .addStringOption(o => o.setName('time').setDescription('Optional manual override timer (e.g. 45m, 1h)'))
    )
    .addSubcommand(s => s
      .setName('unlock')
      .setDescription('Disable server-wide Boss-Lock early')
      .addStringOption(o => o.setName('reason').setDescription('Optional unlock note'))
    )
    .addSubcommand(s => s.setName('status').setDescription('View server-wide Boss-Lock status, timer, channel & role'))
    .addSubcommand(s => s
      .setName('setup')
      .setDescription('Set the Guild Boss fighting channel (only channel receiving unlock messages)')
      .addChannelOption(o => o.setName('channel').setDescription('Boss fighting channel').setRequired(true).addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('role')
      .setDescription('Set (or clear) which role gets permission to lock/unlock the boss')
      .addRoleOption(o => o.setName('role').setDescription('Role permitted to use Boss-Lock'))
      .addBooleanOption(o => o.setName('clear').setDescription('Clear the custom Boss-Lock role'))
    );

  const template = new SlashCommandBuilder()
    .setName('template')
    .setDescription('Create and send pre-recorded embed or plain text message templates (Staff+)')
    .addSubcommand(s => s
      .setName('create')
      .setDescription('Create a saved message template (opens a form if message is omitted)')
      .addStringOption(o => o.setName('name').setDescription('Template name (e.g. event-rules)').setRequired(true).setMaxLength(60))
      .addStringOption(o => o.setName('format').setDescription('Send as Embed or Plain Text').setRequired(true).addChoices(
        { name: 'Embed (V2 Panel)', value: 'embed' },
        { name: 'Plain Text', value: 'plain' },
      ))
      .addStringOption(o => o.setName('message').setDescription('Optional one-line text (omit to open a multi-line modal form)').setMaxLength(2000))
      .addStringOption(o => o.setName('title').setDescription('Optional embed title (Embed format only)').setMaxLength(200))
      .addStringOption(o => o.setName('color').setDescription('Optional embed hex color e.g. #8B0000 (Embed format only)').setMaxLength(16))
    )
    .addSubcommand(s => s
      .setName('send')
      .setDescription('Send a saved message template to this or another channel')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
      .addStringOption(o => o.setName('reply_to').setDescription('Optional message ID in target channel to reply to'))
      .addBooleanOption(o => o.setName('allow_pings').setDescription('Allow user/role mentions (Admin+ only)'))
    )
    .addSubcommand(s => s
      .setName('edit')
      .setDescription('Edit an existing template (opens a pre-filled form if message is omitted)')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
      .addStringOption(o => o.setName('format').setDescription('Change format to Embed or Plain Text').addChoices(
        { name: 'Embed (V2 Panel)', value: 'embed' },
        { name: 'Plain Text', value: 'plain' },
      ))
      .addStringOption(o => o.setName('message').setDescription('New message text (omit to edit via multi-line modal)').setMaxLength(2000))
      .addStringOption(o => o.setName('title').setDescription('New embed title (Embed format only)').setMaxLength(200))
      .addStringOption(o => o.setName('color').setDescription('New hex color or "reset" (Embed format only)').setMaxLength(16))
    )
    .addSubcommand(s => s
      .setName('preview')
      .setDescription('Preview a saved template privately')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
    )
    .addSubcommand(s => s.setName('list').setDescription('List all saved message templates'))
    .addSubcommand(s => s
      .setName('delete')
      .setDescription('Delete a saved message template')
      .addStringOption(o => o.setName('name').setDescription('Template name').setRequired(true).setAutocomplete(true))
    );

  const earnings = new SlashCommandBuilder()
    .setName('earnings')
    .setDescription('Check your total server cowoncy earnings from payout channels')
    .addUserOption(o => o.setName('user').setDescription('Optional member to inspect (defaults to you)'));

  const earningsScan = new SlashCommandBuilder()
    .setName('earnings-scan')
    .setDescription('Scan all configured payout channels one by one for OwO payout history (Admin+)');

  const messageScan = new SlashCommandBuilder()
    .setName('message-scan')
    .setDescription('Scan readable server channels & threads to populate Messages Sent stats in /whois (Admin+)');

  const dailyCheck = new SlashCommandBuilder()
    .setName('daily-check')
    .setDescription('Check all players\' OwO stats today and award any missed Daily 50 / 100 / 500 roles (Staff+)');

  const weeklyCheck = new SlashCommandBuilder()
    .setName('weekly-check')
    .setDescription('Award missed Weekly 500+ roles and lift leftover roles after Wednesday (Staff+)');

  const boostCmd = new SlashCommandBuilder()
    .setName('boost')
    .setDescription('Configure booster perks, congrats channel & manage 2-boost rewards (Admin+)')
    .addSubcommand(s => s
      .setName('perks')
      .setDescription('Post the Boost Benefits panel & set the #booster-perks channel link')
      .addChannelOption(o => o.setName('channel').setDescription('Channel to post Boost Benefits in').setRequired(true).addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('channel')
      .setDescription('Set the channel for custom booster congratulations messages')
      .addChannelOption(o => o.setName('channel').setDescription('Booster congrats channel').addChannelTypes(...TEXT_CH))
      .addBooleanOption(o => o.setName('disable').setDescription('Disable booster congrats posts'))
    )
    .addSubcommand(s => s
      .setName('test')
      .setDescription('Preview the custom booster congratulations card here')
      .addIntegerOption(o => o.setName('boosts').setDescription('Simulate 1 boost or 2 boosts').setMinValue(1).setMaxValue(5))
      .addUserOption(o => o.setName('user').setDescription('Member to preview'))
    )
    .addSubcommand(s => s
      .setName('grant')
      .setDescription('Manually grant 2-boost custom channel/role perks or extend donor time')
      .addUserOption(o => o.setName('user').setDescription('Member to grant 2-boost perks').setRequired(true))
      .addIntegerOption(o => o.setName('boosts').setDescription('Boost count (defaults to 2)').setMinValue(1).setMaxValue(10))
    )
    .addSubcommand(s => s
      .setName('revoke')
      .setDescription('Take back granted boost perks & delete boost-bound channel/role')
      .addUserOption(o => o.setName('user').setDescription('Member to revoke boost perks from').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('extend')
      .setDescription('Extend a member boost/grace time, or set default 2-boost donor extension')
      .addStringOption(o => o.setName('duration').setDescription('Duration (e.g. 7d, 30d, 1m)').setRequired(true))
      .addUserOption(o => o.setName('user').setDescription('Optional member to extend (omit to set default donor extension)'))
    )
    .addSubcommand(s => s
      .setName('status')
      .setDescription('Check a member\'s boost count, 1-week grace deadline & custom perks')
      .addUserOption(o => o.setName('user').setDescription('Member to inspect').setRequired(true))
    );

  const profileCmd = new SlashCommandBuilder()
    .setName('profile')
    .setDescription('View your personal level, 60-day OwOs, donor/boost perks & ping settings');

  const levelCmd = new SlashCommandBuilder()
    .setName('level')
    .setDescription('Message-based 100-level progression, progress bars & settings')
    .addSubcommand(s => s
      .setName('view')
      .setDescription('View your (or another member\'s) level and message progress')
      .addUserOption(o => o.setName('user').setDescription('Member to inspect (defaults to you)'))
    )
    .addSubcommand(s => s
      .setName('leaderboard')
      .setDescription('View the top members by message level')
    )
    .addSubcommand(s => s
      .setName('channel')
      .setDescription('Set or disable the level-up announcement channel (Admin+)')
      .addChannelOption(o => o.setName('channel').setDescription('Announcement channel').addChannelTypes(...TEXT_CH))
      .addBooleanOption(o => o.setName('disable').setDescription('Disable level-up announcements'))
    )
    .addSubcommand(s => s
      .setName('config')
      .setDescription('Configure leveling cooldown, command exclusion, or sync from message scan (Admin+)')
      .addIntegerOption(o => o.setName('cooldown').setDescription('Seconds between counted messages per user (0-300, default 5)').setMinValue(0).setMaxValue(300))
      .addBooleanOption(o => o.setName('ignore_commands').setDescription('Exclude prefix (-) commands from leveling count'))
      .addBooleanOption(o => o.setName('enabled').setDescription('Enable or pause live message leveling'))
      .addRoleOption(o => o.setName('level5_role').setDescription('Role silently awarded upon reaching Level 5'))
      .addBooleanOption(o => o.setName('clear_level5_role').setDescription('Clear the Level 5 reward role'))
      .addBooleanOption(o => o.setName('sync').setDescription('Sync all levels from scanned message totals now'))
    )
    .addSubcommand(s => s
      .setName('reset')
      .setDescription('Reset a member\'s level & XP back to 0 without affecting message counts (Admin+)')
      .addUserOption(o => o.setName('user').setDescription('Member whose level to reset').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('ignore')
      .setDescription('Ignore or unignore a member\'s level progression, or list ignored members (Admin+)')
      .addUserOption(o => o.setName('user').setDescription('Member to toggle/set (omit to view list)'))
      .addBooleanOption(o => o.setName('ignored').setDescription('Set True to ignore or False to unignore'))
      .addBooleanOption(o => o.setName('reset_level').setDescription('Also reset their level back to 0 when ignoring'))
    );

  const spendingCmd = new SlashCommandBuilder()
    .setName('spending')
    .setDescription('Show total server payout spending (Staff+)');

  const reactionRoleCmd = new SlashCommandBuilder()
    .setName('reaction-role')
    .setDescription('Bind roles to message reactions (Admin+)')
    .addSubcommand(s => s
      .setName('add')
      .setDescription('Add a reaction role to a message (defaults emoji to Dike vouched if omitted)')
      .addStringOption(o => o.setName('message_id').setDescription('Target message ID').setRequired(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to grant when reacting').setRequired(true))
      .addStringOption(o => o.setName('emoji').setDescription('Optional emoji (defaults to Dike vouched portal emoji)'))
      .addChannelOption(o => o.setName('channel').setDescription('Channel containing the message (searches automatically if omitted)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('remove')
      .setDescription('Remove a reaction role binding from a message')
      .addStringOption(o => o.setName('message_id').setDescription('Target message ID').setRequired(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to unbind'))
      .addStringOption(o => o.setName('emoji').setDescription('Emoji to unbind'))
    )
    .addSubcommand(s => s
      .setName('list')
      .setDescription('List all active reaction-role messages and bindings')
    )
    .addSubcommand(s => s
      .setName('clear')
      .setDescription('Remove all reaction role bindings from a message')
      .addStringOption(o => o.setName('message_id').setDescription('Target message ID').setRequired(true))
    );

  const accessCmd = new SlashCommandBuilder()
    .setName('access')
    .setDescription('Grant or revoke specific role access to slash & prefix commands (Admin+)')
    .addSubcommand(s => s
      .setName('grant')
      .setDescription('Allow a role to use a specific command')
      .addStringOption(o => o.setName('command').setDescription('Command key (e.g. sticky, template, say)').setRequired(true).setAutocomplete(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to grant access to').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('revoke')
      .setDescription('Remove a role\'s access from a specific command')
      .addStringOption(o => o.setName('command').setDescription('Command key').setRequired(true).setAutocomplete(true))
      .addRoleOption(o => o.setName('role').setDescription('Role to remove').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('list')
      .setDescription('List all role-based command access grants')
      .addStringOption(o => o.setName('command').setDescription('Filter by command key').setAutocomplete(true))
    )
    .addSubcommand(s => s
      .setName('clear')
      .setDescription('Clear role overrides for one command or all commands')
      .addStringOption(o => o.setName('command').setDescription('Command key to clear (omit to clear ALL overrides)').setAutocomplete(true))
    );

  const serverStats = new SlashCommandBuilder()
    .setName('server-stats')
    .setDescription('Configure & customize the live Server Stats V2 board (Admin+)')
    .addSubcommand(s => s
      .setName('post')
      .setDescription('Post (or move) the live auto-updating Server Stats embed in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel').setRequired(true).addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('color')
      .setDescription('Customize the Server Stats embed color (or "reset" to follow bot color)')
      .addStringOption(o => o.setName('hex').setDescription('Hex color like #4CADD0 or "reset"').setRequired(true).setMaxLength(16))
    )
    .addSubcommand(s => s
      .setName('refresh')
      .setDescription('Immediately refresh the posted Server Stats embed')
    )
    .addSubcommand(s => s
      .setName('staff-roles')
      .setDescription('Customize which roles appear under Staff Team (optional)')
      .addStringOption(o => o.setName('action').setDescription('Add, remove, list, or clear custom roles').setRequired(true).addChoices(
        { name: 'Add role', value: 'add' },
        { name: 'Remove role', value: 'remove' },
        { name: 'List custom roles', value: 'list' },
        { name: 'Clear (auto-detect staff roles)', value: 'clear' },
      ))
      .addRoleOption(o => o.setName('role').setDescription('Role for add/remove'))
    )
    .addSubcommand(s => s
      .setName('disable')
      .setDescription('Disable automatic Server Stats updates')
    );

  const minigameCmd = new SlashCommandBuilder()
    .setName('minigame')
    .setDescription('Host interactive Roll the Dice & Guess the Number minigames (Staff+)')
    .addSubcommandGroup(g => g
      .setName('dice')
      .setDescription('Roll the Dice button minigame for read-only channels')
      .addSubcommand(s => s
        .setName('start')
        .setDescription('Start a Roll the Dice game with a live timer and 5s player roll button')
        .addStringOption(o => o.setName('range').setDescription('Number range e.g. 1-100 or 1-5999').setRequired(true))
        .addStringOption(o => o.setName('prize').setDescription('Prize for the winner (compulsory)').setRequired(true).setMaxLength(150))
        .addIntegerOption(o => o.setName('winning_number').setDescription('Optional specific winning number inside the range'))
        .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('stop')
        .setDescription('Stop the active Roll the Dice game in a channel')
        .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
      )
    )
    .addSubcommandGroup(g => g
      .setName('guess')
      .setDescription('Guess the Number (auto-unlocks channel on start & locks on win)')
      .addSubcommand(s => s
        .setName('start')
        .setDescription('Configure Guess the Number & press Start to unlock the channel')
        .addStringOption(o => o.setName('range').setDescription('Number range e.g. 1-500 or 1-2000').setRequired(true))
        .addStringOption(o => o.setName('prize').setDescription('Prize for the winner (compulsory)').setRequired(true).setMaxLength(150))
        .addIntegerOption(o => o.setName('winning_number').setDescription('Optional secret winning number (auto-picked if blank)'))
        .addStringOption(o => o.setName('slowmode').setDescription('Slowmode while active (e.g. 5s, 10s, 1m, or 0)'))
        .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('stop')
        .setDescription('Stop Guess the Number early and lock the channel')
        .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
      )
    );

  const panelCmd = new SlashCommandBuilder()
    .setName('panel')
    .setDescription('Post & refresh organized Dike server info and utility panels (Admin+)')
    .addSubcommand(s => s
      .setName('roadmap')
      .setDescription('Post the redesigned OwO Town Roadmap panel in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('role-info')
      .setDescription('Post the redesigned Server Roles Info panel in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('donation-perks')
      .setDescription('Post the Donation Perks panel or customize any tier amount, description & channel/role time')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel to post/move the panel (defaults to current)').addChannelTypes(...TEXT_CH))
      .addRoleOption(o => o.setName('tier').setDescription('Donor tier role to add or edit'))
      .addStringOption(o => o.setName('amount').setDescription('Required cumulative cowoncy for this tier (e.g. 100k, 2.5m, 50m)'))
      .addStringOption(o => o.setName('description').setDescription('Description shown for this tier ("clear" to empty)'))
      .addStringOption(o => o.setName('channel_time').setDescription('Private Channel reward time (e.g. 21d, 1m, permanent, off)'))
      .addStringOption(o => o.setName('role_time').setDescription('Custom Role reward time (e.g. 21d, 1m, permanent, off)'))
      .addBooleanOption(o => o.setName('remove').setDescription('Remove the chosen tier from donor tiers & rewards'))
      .addBooleanOption(o => o.setName('seed_defaults').setDescription('Reset/populate the 10 standard OwO Town tiers (100K–50M)'))
    )
    .addSubcommand(s => s
      .setName('rules')
      .setDescription('Post the redesigned Server Rules panel in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('hunt-event')
      .setDescription('Post the Weekly Hunt Event panel with interactive Note & Requirement buttons')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('monthly-event')
      .setDescription('Post the Monthly Special Event & Drop Rewards panel in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('bump-event')
      .setDescription('Post the Bump Rewards & 2h Bump Ping Role button panel in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('grinder-event')
      .setDescription('Post the Weekly OwO Grinders Event panel with Weekly Rewards & Rules buttons')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('economy')
      .setDescription('Post the Dike Coin Economy overview & Free Drop Ping Role panel in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('booster-perks')
      .setDescription('Post the Boost Benefits panel & link it to booster congrats')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('self-roles')
      .setDescription('Post the Self-Roles panel in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('server-stats')
      .setDescription('Post the live auto-updating Server Stats panel in a channel')
      .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('refresh')
      .setDescription('Refresh posted server panels in-place without pinging anyone')
      .addStringOption(o => o.setName('target').setDescription('Which panel to refresh (defaults to all posted)').addChoices(
        { name: 'All Posted Panels', value: 'all' },
        { name: 'Roadmap', value: 'roadmap' },
        { name: 'Role Info', value: 'role-info' },
        { name: 'Donation Perks', value: 'donation-perks' },
        { name: 'Rules', value: 'rules' },
        { name: 'Hunt Event', value: 'hunt-event' },
        { name: 'Monthly Event', value: 'monthly-event' },
        { name: 'Bump Event', value: 'bump-event' },
        { name: 'Grinder Event', value: 'grinder-event' },
        { name: 'Economy', value: 'economy' },
        { name: 'Booster Perks', value: 'booster-perks' },
        { name: 'Self-Roles', value: 'self-roles' },
        { name: 'Server Stats', value: 'server-stats' },
        { name: 'Donation Leaderboard', value: 'donation-lb' },
        { name: 'Bump Leaderboard', value: 'bump-lb' },
        { name: 'Lottery Board', value: 'lottery' },
      ))
    );

  const walletCmd = new SlashCommandBuilder()
    .setName('wallet')
    .setDescription('View your Dike Coin balance, Cowoncy value, and convert coins')
    .addUserOption(o => o.setName('user').setDescription('Member whose wallet to inspect (Staff+)'));

  const earnCmd = new SlashCommandBuilder()
    .setName('earn')
    .setDescription('View your daily Dike Coin earning progress and free drop claims');

  const giveCmd = new SlashCommandBuilder()
    .setName('give')
    .setDescription('Give Dike Coins to another member')
    .addUserOption(o => o.setName('user').setDescription('Member to send Dike Coins to').setRequired(true))
    .addIntegerOption(o => o.setName('amount').setDescription('Whole number of Dike Coins to send').setRequired(true).setMinValue(1));

  const giftCmd = new SlashCommandBuilder()
    .setName('gift')
    .setDescription('Send Dike Coins wrapped like a real present with a gift tag & unwrap reveal')
    .addUserOption(o => o.setName('user').setDescription('Member to send the present to').setRequired(true))
    .addIntegerOption(o => o.setName('amount').setDescription('Whole number of Dike Coins inside the present').setRequired(true).setMinValue(1))
    .addStringOption(o => o.setName('message').setDescription('Optional message for the gift tag').setMaxLength(250));

  const SOURCE_CHOICES = Object.entries(ECON_DEFAULT_SOURCES).map(([k, v]) => ({
    name: `${v.label} (${k})`,
    value: k,
  }));
  const RARITY_CHOICES = ECON_RARITY_ORDER.map(k => ({
    name: ECON_RARITY_META[k].label,
    value: k,
  }));

  const economyCmd = new SlashCommandBuilder()
    .setName('economy')
    .setDescription('Manage Dike Coin economy drops, sources, rarities & Coin Mail (Staff+/Admin+/Owner)')
    .addSubcommand(s => s
      .setName('view')
      .setDescription('View current drop schedule, reward sources, and rarity odds (Admin+)')
    )
    .addSubcommand(s => s
      .setName('setup')
      .setDescription('Configure free drop channel, drop ping role & economy panel channel (Admin+)')
      .addChannelOption(o => o.setName('drop-channel').setDescription('Channel where random free drops spawn').addChannelTypes(...TEXT_CH))
      .addRoleOption(o => o.setName('drop-role').setDescription('Role pinged (masked in footer) on free drops'))
      .addChannelOption(o => o.setName('panel-channel').setDescription('Economy panel channel tagged in gratitude mail').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('drop-config')
      .setDescription('Toggle free drops or set random min/max spawn interval in minutes (Admin+)')
      .addBooleanOption(o => o.setName('enabled').setDescription('Enable or disable random free drops'))
      .addIntegerOption(o => o.setName('min-minutes').setDescription('Minimum random interval in minutes (default 30)').setMinValue(1).setMaxValue(10080))
      .addIntegerOption(o => o.setName('max-minutes').setDescription('Maximum random interval in minutes (default 300 / 5h)').setMinValue(1).setMaxValue(10080))
    )
    .addSubcommand(s => s
      .setName('source')
      .setDescription('Update reward amount or enable/disable an earning source (Admin+)')
      .addStringOption(o => o.setName('source').setDescription('Earning source to modify').setRequired(true).addChoices(...SOURCE_CHOICES))
      .addIntegerOption(o => o.setName('reward').setDescription('Dike Coin reward amount').setMinValue(0))
      .addBooleanOption(o => o.setName('enabled').setDescription('Enable or disable this source'))
    )
    .addSubcommand(s => s
      .setName('rarities')
      .setDescription('Set all 7 free drop rarity percentages — must total exactly 100% (Admin+)')
      .addNumberOption(o => o.setName('common').setDescription('Common % (default 55)').setRequired(true).setMinValue(0).setMaxValue(100))
      .addNumberOption(o => o.setName('rare').setDescription('Rare % (default 25)').setRequired(true).setMinValue(0).setMaxValue(100))
      .addNumberOption(o => o.setName('epic').setDescription('Epic % (default 12)').setRequired(true).setMinValue(0).setMaxValue(100))
      .addNumberOption(o => o.setName('mythic').setDescription('Mythic % (default 5)').setRequired(true).setMinValue(0).setMaxValue(100))
      .addNumberOption(o => o.setName('legendary').setDescription('Legendary % (default 2)').setRequired(true).setMinValue(0).setMaxValue(100))
      .addNumberOption(o => o.setName('fable').setDescription('Fable % (default 0.8)').setRequired(true).setMinValue(0).setMaxValue(100))
      .addNumberOption(o => o.setName('hidden').setDescription('Hidden % (default 0.2)').setRequired(true).setMinValue(0).setMaxValue(100))
    )
    .addSubcommand(s => s
      .setName('next-drop')
      .setDescription('Check remaining time & exact scheduled timestamp of the next free drop (Staff+)')
    )
    .addSubcommand(s => s
      .setName('spawn')
      .setDescription('Spawn a free Dike Coin drop right now and reset the random timer (Staff+)')
      .addStringOption(o => o.setName('rarity').setDescription('Optional rarity override (defaults to weighted random)').addChoices(...RARITY_CHOICES))
    )
    .addSubcommand(s => s
      .setName('mail-user')
      .setDescription('Send a readable Coin Mail gift to a user (Admin+ · great for testing on staff)')
      .addUserOption(o => o.setName('user').setDescription('Recipient member').setRequired(true))
      .addIntegerOption(o => o.setName('amount').setDescription('Dike Coins attached').setRequired(true).setMinValue(1))
      .addStringOption(o => o.setName('message').setDescription('Readable message shown inside their Mailbox').setRequired(true))
      .addStringOption(o => o.setName('title').setDescription('Mail headline (optional)'))
    )
    .addSubcommand(s => s
      .setName('mail-role')
      .setDescription('Send a readable Coin Mail gift to every member holding a role (Admin+)')
      .addRoleOption(o => o.setName('role').setDescription('Target role').setRequired(true))
      .addIntegerOption(o => o.setName('amount').setDescription('Dike Coins attached').setRequired(true).setMinValue(1))
      .addStringOption(o => o.setName('message').setDescription('Readable message shown inside their Mailbox').setRequired(true))
      .addStringOption(o => o.setName('title').setDescription('Mail headline (optional)'))
    )
    .addSubcommand(s => s
      .setName('mail-daily50')
      .setDescription('Send launch gratitude Coin Mail (default 5 coins) to yesterday\'s Daily 50 OwO earners (Admin+)')
      .addIntegerOption(o => o.setName('amount').setDescription('Dike Coins attached (default 5)').setMinValue(1))
      .addStringOption(o => o.setName('message').setDescription('Optional custom message (defaults to panel intro + gratitude)'))
      .addStringOption(o => o.setName('title').setDescription('Mail headline (optional)'))
    )
    .addSubcommand(s => s
      .setName('send-all')
      .setDescription('Send Dike Coins to everyone in the server (Bot Owner only)')
      .addIntegerOption(o => o.setName('amount').setDescription('Dike Coins per member').setRequired(true).setMinValue(1))
      .addStringOption(o => o.setName('delivery').setDescription('Credit directly to wallets or deliver via Mailbox').addChoices(
        { name: 'Direct to Wallets (instant)', value: 'direct' },
        { name: 'Mailbox Claim (-mail)', value: 'mail' },
      ))
      .addStringOption(o => o.setName('message').setDescription('Message shown if delivered via Mailbox'))
      .addStringOption(o => o.setName('title').setDescription('Mail headline if delivered via Mailbox'))
    )
    .addSubcommand(s => s
      .setName('drop-ignore')
      .setDescription('Silently ignore a player on Free Drop claim buttons')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
        { name: 'Add user', value: 'add' },
        { name: 'Remove user', value: 'remove' },
        { name: 'List ignored users', value: 'list' },
        { name: 'Clear all ignored users', value: 'clear' },
      ))
      .addUserOption(o => o.setName('user').setDescription('User to ignore or unignore'))
    )
    .addSubcommand(s => s
      .setName('set-coins')
      .setDescription('Set a member\'s Dike Coins balance to an exact amount')
      .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
      .addIntegerOption(o => o.setName('amount').setDescription('New Dike Coins balance').setRequired(true).setMinValue(0))
      .addStringOption(o => o.setName('reason').setDescription('Optional audit note'))
    )
    .addSubcommand(s => s
      .setName('wipe-coins')
      .setDescription('Wipe a member\'s Dike Coins balance to 0')
      .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
      .addBooleanOption(o => o.setName('reset_stats').setDescription('Also reset lifetime, drops claimed & daily counters (default false)'))
      .addStringOption(o => o.setName('reason').setDescription('Optional audit note'))
    )
    .addSubcommand(s => s
      .setName('trading')
      .setDescription('Enable or disable player-to-player Dike Coin trading & gifting (Admin+)')
      .addBooleanOption(o => o.setName('enabled').setDescription('True = players can trade/gift; False = staff gifts only').setRequired(true))
    );

  const REM_CHOICES = [
    { name: 'OwO (default 10s)', value: 'owo' },
    { name: 'Hunt/Battle (default 15s)', value: 'huntbattle' },
    { name: 'Pray (default 5m / 300s)', value: 'pray' },
  ];

  const remCmd = new SlashCommandBuilder()
    .setName('rem')
    .setDescription('Quick On/Off toggles for your OwO, Hunt/Battle & Pray reminders (Owner only)');

  const reminderCmd = new SlashCommandBuilder()
    .setName('reminder')
    .setDescription('Experimental custom OwO / Hunt-Battle / Pray cooldown reminders with custom JSON (Owner only)')
    .addSubcommand(s => s
      .setName('status')
      .setDescription('View and toggle current Owner reminders (Owner only)')
    )
    .addSubcommand(s => s
      .setName('set-json')
      .setDescription('Set a custom Embed / V2 JSON reminder via Modal form or .json upload (Owner only)')
      .addStringOption(o => o.setName('type').setDescription('Which cooldown reminder to customize').setRequired(true).addChoices(...REM_CHOICES))
      .addAttachmentOption(o => o.setName('file').setDescription('Optional .json file (leave empty to paste JSON in a popup form)'))
    )
    .addSubcommand(s => s
      .setName('config')
      .setDescription('Enable/disable, adjust delay, auto-delete, or clear custom JSON (Owner only)')
      .addStringOption(o => o.setName('type').setDescription('Target reminder (defaults to all)').addChoices({ name: 'All (OwO, Hunt/Battle, Pray)', value: 'all' }, ...REM_CHOICES))
      .addBooleanOption(o => o.setName('enabled').setDescription('Enable or disable reminder'))
      .addIntegerOption(o => o.setName('delay_sec').setDescription('Cooldown delay in seconds (e.g. 10 OwO, 15 Hunt/Battle, 300 Pray)').setMinValue(1).setMaxValue(3600))
      .addBooleanOption(o => o.setName('auto_delete').setDescription('Auto-delete sent reminder messages (True/False)'))
      .addIntegerOption(o => o.setName('delete_after_sec').setDescription('Seconds before deleting the reminder message (1-300; defaults to 5s if auto_delete True)').setMinValue(1).setMaxValue(300))
      .addBooleanOption(o => o.setName('clear_json').setDescription('Reset custom JSON back to default Dike notice'))
    )
    .addSubcommand(s => s
      .setName('test')
      .setDescription('Send a live preview of your reminder message in this channel (Owner only)')
      .addStringOption(o => o.setName('type').setDescription('Reminder to preview').setRequired(true).addChoices(...REM_CHOICES))
    );

  const OWO_CUSTOM_VARIANTS = [
    { name: 'Hunt — With Gems',             value: 'hunt_with_gems' },
    { name: 'Hunt — No Gems',               value: 'hunt_no_gems' },
    { name: 'Battle — Default (All)',       value: 'battle' },
    { name: 'Battle — Win',                 value: 'battle_win' },
    { name: 'Battle — Loss',                value: 'battle_loss' },
    { name: 'Battle — Tie',                 value: 'battle_tie' },
  ];

  const owoCustomCmd = new SlashCommandBuilder()
    .setName('owo-custom')
    .setDescription('Replace Owner OwO Hunt & Battle messages with custom JSON & auto-synced Portal emojis (Owner only)')
    .addSubcommand(s => s
      .setName('panel')
      .setDescription('Open Owner Hunt & Battle Customizer control panel (Owner only)')
    )
    .addSubcommand(s => s
      .setName('upload-json')
      .setDescription('Upload a .json file or paste Embed/V2 JSON for Hunt or Battle (Owner only)')
      .addStringOption(o => o.setName('variant').setDescription('Which Hunt/Battle format to customize').setRequired(true).addChoices(...OWO_CUSTOM_VARIANTS))
      .addAttachmentOption(o => o.setName('file').setDescription('Upload your .json file (leave empty to paste in modal)'))
    )
    .addSubcommand(s => s
      .setName('config')
      .setDescription('Toggle Hunt/Battle, Delete OwO, Emoji Auto-Sync, or reset JSON (Owner only)')
      .addBooleanOption(o => o.setName('hunt_enabled').setDescription('Enable/disable Custom Hunt replacement'))
      .addBooleanOption(o => o.setName('battle_enabled').setDescription('Enable/disable Custom Battle replacement'))
      .addBooleanOption(o => o.setName('delete_owo').setDescription('Delete OwO bot original Hunt/Battle message'))
      .addBooleanOption(o => o.setName('auto_sync_emojis').setDescription('Auto-download & upload missing OwO emojis to Developer Portal'))
      .addBooleanOption(o => o.setName('reply_to_user').setDescription('Reply to your wh / wb trigger message'))
      .addIntegerOption(o => o.setName('auto_delete_sec').setDescription('Seconds before auto-deleting Dike custom card (0 = keep)').setMinValue(0).setMaxValue(300))
      .addStringOption(o => o.setName('clear_json').setDescription('Reset custom JSON back to default').addChoices(
        ...OWO_CUSTOM_VARIANTS,
        { name: 'All Hunt + Battle JSONs', value: 'all' },
      ))
    )
    .addSubcommand(s => s
      .setName('gifs')
      .setDescription('Manage optional random GIFs for {random_gif} (Owner only)')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
        { name: 'Add GIF URL', value: 'add' },
        { name: 'Remove GIF URL', value: 'remove' },
        { name: 'List GIFs', value: 'list' },
        { name: 'Clear All', value: 'clear' },
      ))
      .addStringOption(o => o.setName('url').setDescription('Direct GIF/image URL (for add/remove)'))
    )
    .addSubcommand(s => s
      .setName('sync-list')
      .setDescription('View auto-synced Portal emojis & slot usage (Owner only)')
    )
    .addSubcommand(s => s
      .setName('sync-clear')
      .setDescription('Delete ALL auto-synced owosync_* emojis from Discord Developer Portal at once (Owner only)')
    )
    .addSubcommand(s => s
      .setName('test')
      .setDescription('Send a live preview of your Hunt or Battle custom card in this channel (Owner only)')
      .addStringOption(o => o.setName('variant').setDescription('Preview format').addChoices(...OWO_CUSTOM_VARIANTS))
    );

  const giveawayCmd = new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Host & manage giveaways and instant drops (Giveaway Boat + Premium)')
    .addSubcommand(s => s
      .setName('create')
      .setDescription('Open Interactive Giveaway Studio (requirements, extra entries, claim timer, repeats)')
      .addStringOption(o => o.setName('prize').setDescription('Initial prize name'))
      .addStringOption(o => o.setName('duration').setDescription('Duration (e.g. 15m, 24h, 7d)'))
      .addIntegerOption(o => o.setName('winners').setDescription('Winner count (1-100)').setMinValue(1).setMaxValue(100))
      .addUserOption(o => o.setName('donor').setDescription('Prize donor'))
      .addChannelOption(o => o.setName('channel').setDescription('Target channel').addChannelTypes(...TEXT_CH))
      .addStringOption(o => o.setName('template').setDescription('Load starting settings from a saved template').setAutocomplete(true))
    )
    .addSubcommand(s => s
      .setName('quick')
      .setDescription('Launch a giveaway immediately without opening the Studio')
      .addStringOption(o => o.setName('duration').setDescription('Duration (e.g. 15m, 1h, 24h, 7d)').setRequired(true))
      .addIntegerOption(o => o.setName('winners').setDescription('Winner count (1-100)').setRequired(true).setMinValue(1).setMaxValue(100))
      .addStringOption(o => o.setName('prize').setDescription('Giveaway prize').setRequired(true))
      .addUserOption(o => o.setName('donor').setDescription('Prize donor (defaults to you)'))
      .addChannelOption(o => o.setName('channel').setDescription('Channel (defaults to current)').addChannelTypes(...TEXT_CH))
      .addRoleOption(o => o.setName('ping_role').setDescription('Role to ping when posted'))
      .addRoleOption(o => o.setName('req_role').setDescription('Required role to enter'))
      .addStringOption(o => o.setName('description').setDescription('Optional note/requirement text'))
    )
    .addSubcommand(s => s
      .setName('drop')
      .setDescription('Start a first-come-first-served Giveaway Drop')
      .addStringOption(o => o.setName('prize').setDescription('Drop prize').setRequired(true))
      .addIntegerOption(o => o.setName('winners').setDescription('Max claimants (1-25, default 1)').setMinValue(1).setMaxValue(25))
      .addUserOption(o => o.setName('donor').setDescription('Drop donor'))
      .addChannelOption(o => o.setName('channel').setDescription('Channel (defaults to current)').addChannelTypes(...TEXT_CH))
      .addRoleOption(o => o.setName('ping_role').setDescription('Role to ping'))
      .addRoleOption(o => o.setName('req_role').setDescription('Required role'))
    )
    .addSubcommand(s => s
      .setName('end')
      .setDescription('End an active giveaway right now')
      .addStringOption(o => o.setName('giveaway_id').setDescription('Giveaway # or message ID').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('reroll')
      .setDescription('Reroll winner(s) for an ended giveaway')
      .addStringOption(o => o.setName('giveaway_id').setDescription('Giveaway # or message ID').setRequired(true))
      .addIntegerOption(o => o.setName('winners').setDescription('How many new winners to pick').setMinValue(1).setMaxValue(100))
    )
    .addSubcommand(s => s
      .setName('edit')
      .setDescription('Edit any giveaway live in the Studio')
      .addStringOption(o => o.setName('giveaway_id').setDescription('Giveaway # or message ID').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('delete')
      .setDescription('Delete a giveaway record & message')
      .addStringOption(o => o.setName('giveaway_id').setDescription('Giveaway # or message ID').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('cancel')
      .setDescription('Cancel an active or scheduled giveaway without drawing winners')
      .addStringOption(o => o.setName('giveaway_id').setDescription('Giveaway # or message ID').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('fix')
      .setDescription('Repair/refresh a giveaway message or end overdue giveaway')
      .addStringOption(o => o.setName('giveaway_id').setDescription('Giveaway # or message ID').setRequired(true))
    )
    .addSubcommand(s => s
      .setName('list')
      .setDescription('List active and scheduled giveaways')
    )
    .addSubcommand(s => s
      .setName('template')
      .setDescription('List, load, or delete saved giveaway templates')
      .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
        { name: 'List', value: 'list' },
        { name: 'Load into Studio', value: 'use' },
        { name: 'Delete', value: 'delete' },
      ))
      .addStringOption(o => o.setName('name').setDescription('Template name (optional — leave blank to pick from list)').setAutocomplete(true))
      .addChannelOption(o => o.setName('channel').setDescription('Channel when loading').addChannelTypes(...TEXT_CH))
    )
    .addSubcommand(s => s
      .setName('settings')
      .setDescription('Configure manager/creator roles, logs, DMs & default extra entries (Admin+)')
      .addRoleOption(o => o.setName('manager_role').setDescription('Toggle Giveaway Manager role'))
      .addRoleOption(o => o.setName('creator_role').setDescription('Toggle Giveaway Creator role'))
      .addChannelOption(o => o.setName('log_channel').setDescription('Audit log channel').addChannelTypes(...TEXT_CH))
      .addChannelOption(o => o.setName('claim_channel').setDescription('Ticket claim channel').addChannelTypes(...TEXT_CH))
      .addRoleOption(o => o.setName('ping_role').setDescription('Default giveaway ping role'))
      .addRoleOption(o => o.setName('blacklist_role').setDescription('Toggle default blacklisted role'))
      .addRoleOption(o => o.setName('extra_role').setDescription('Role for default extra entries'))
      .addIntegerOption(o => o.setName('extra_bonus').setDescription('Bonus entries for extra_role (0 removes)').setMinValue(0).setMaxValue(100))
      .addStringOption(o => o.setName('extra_stack_mode').setDescription('Default stacking mode').addChoices(
        { name: 'Highest bonus only', value: 'highest' },
        { name: 'Stack all bonuses', value: 'stack' },
      ))
      .addBooleanOption(o => o.setName('dm_winners').setDescription('DM winners automatically'))
      .addBooleanOption(o => o.setName('dm_host').setDescription('DM host summary when giveaway ends'))
      .addBooleanOption(o => o.setName('clear_role_lists').setDescription('Clear manager/creator/blacklist/extra lists'))
    );

  return [
    help, ahelp, mail, walletCmd, earnCmd, giveCmd, giftCmd, giveawayCmd, economyCmd, remCmd, reminderCmd, owoCustomCmd, profileCmd, levelCmd, accessCmd, minigameCmd, spendingCmd, reactionRoleCmd, panelCmd, donatelb, earnings, earningsScan, messageScan, dailyCheck, weeklyCheck, boostCmd, serverStats, say, whois, bossLock, template, setup, ignore, roles, donate, prv, pcEvent, pcAdd, pcWipe, pcPayout,
    vouchClear, weeklyPaid, announceTest, ghost, vc,
    ...(modEnabled ? buildModSlashCommands() : []),
  ].map(c => c.toJSON());
}

async function registerSlashCommandsForGuild(client, guild) {
  const token = process.env.BOT_TOKEN;
  if (!token || !client.user?.id || !guild?.id) return null;
  const rest = new REST({ version: '10' }).setToken(token);
  const cfg = DB.getConfig(guild.id);
  const body = buildSlashCommands(cfg);
  await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body });
  return body.length;
}

async function registerSlashCommands(client) {
  const token = process.env.BOT_TOKEN;
  if (!token || !client.user?.id) return;

  for (const guild of client.guilds.cache.values()) {
    try {
      const count = await registerSlashCommandsForGuild(client, guild);
      console.log(`[Slash] Registered ${count} commands in guild ${guild.name} (${guild.id})`);
    } catch (err) {
      console.error(`[Slash] Failed registering in ${guild.id}:`, err.message);
      if (err?.rawError) {
        console.error('[Slash] Details:', JSON.stringify(err.rawError, null, 2));
      }
    }
  }
}

async function handleSetupSlash(interaction) {
  const group = interaction.options.getSubcommandGroup(false);
  const sub   = interaction.options.getSubcommand(true);
  const gid   = interaction.guild.id;
  const cfg   = DB.getConfig(gid);

  if (!group && sub === 'view') {
    if (!isAuthorized(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice('❌ Only staff, admins, or the owner can view config.'), { ephemeral: true });
    }
    const section = interaction.options.getString('section') || 'vouch';
    return sendConfigView(interaction, interaction.user.id, gid, section);
  }

  if (!group && sub === 'action') {
    if (!isModAdmin(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice('❌ Only Dike Admins, Administrators, or the bot owner can configure Staff moderation actions.'), { ephemeral: true });
    }
    return handleSetupModAndLogsSlash(interaction, group, sub);
  }

  if (!isOwnerOrAdmin(interaction.member)) {
    return replyV2(interaction, v2Notice('❌ Only admins or the bot owner can change setup.'), { ephemeral: true });
  }

  if (group === 'mod' || group === 'logs' || group === 'admin') {
    return handleSetupModAndLogsSlash(interaction, group, sub);
  }

  if (!group && sub === 'moderation') {
    const enabled = interaction.options.getBoolean('enabled', true);
    await interaction.deferReply({ ephemeral: true });
    DB.setConfigField(gid, 'mod_system_enabled', enabled);
    let cmdNote = '';
    try {
      const count = await registerSlashCommandsForGuild(interaction.client, interaction.guild);
      cmdNote = `\n• Updated server slash commands (**${count}** active).`;
    } catch (err) {
      cmdNote = `\n• ⚠️ Could not sync slash commands immediately: ${err.message}`;
    }
    return replyV2(interaction, v2Notice(
      enabled
        ? `✅ **Moderation & Audit Logging enabled** — all moderation commands, appeal handlers, and event logs are active again.${cmdNote}`
        : `✅ **Moderation & Audit Logging disabled** — all moderation slash/prefix commands, buttons, and audit/event logs are now off.${cmdNote}\n-# Your saved moderation & log channel settings are preserved; run \`/setup moderation enabled:True\` (or \`-modsystem on\`) to re-enable.`
    ), { ephemeral: true });
  }

  if (!group && sub === 'style') {
    const mode = interaction.options.getString('mode', true);
    await interaction.deferReply({ ephemeral: true });
    DB.setConfigField(gid, 'embed_style', mode);
    const updatedBoards = await refreshAllLiveBoards(interaction.client, interaction.guild);
    const label = mode === 'softwhite' ? 'Soft White' : mode === 'minimal' ? 'Minimal Plain' : 'Gothic Noir';
    const boardNote = updatedBoards.length
      ? `\nUpdated live boards in place with zero pings: **${updatedBoards.join(', ')}**.`
      : '\nNo live boards were posted yet; panels will render in this style from now on.';
    return replyV2(interaction, v2Notice(`✅ Switched embed style to **${label}** (\`${mode}\`).${boardNote}`), { ephemeral: true });
  }

  if (!group && sub === 'color') {
    const raw = interaction.options.getString('hex', true).trim();
    if (raw.toLowerCase() === 'reset') {
      await interaction.deferReply({ ephemeral: true });
      DB.setConfigField(gid, 'embed_color', undefined);
      const updatedBoards = await refreshAllLiveBoards(interaction.client, interaction.guild).catch(() => []);
      const note = updatedBoards.length ? ` Refreshed **${updatedBoards.length}** live panel(s).` : '';
      return replyV2(interaction, v2Notice(`✅ Reset global embed color to style default (\`${formatHexColor(getEmbedColor(DB.getConfig(gid)))}\`).${note}`), { ephemeral: true });
    }
    const parsed = parseHexColor(raw);
    if (parsed === null) {
      return replyV2(interaction, v2Notice('❌ Invalid hex color. Use a 6-digit hex like `#18191C` or `reset`.'), { ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });
    DB.setConfigField(gid, 'embed_color', parsed);
    const updatedBoards = await refreshAllLiveBoards(interaction.client, interaction.guild).catch(() => []);
    const note = updatedBoards.length ? ` Refreshed **${updatedBoards.length}** live panel(s).` : '';
    return replyV2(interaction, v2Notice(`✅ Updated global embed color across Dike to \`${formatHexColor(parsed)}\`.${note}`), { ephemeral: true });
  }

  if (group === 'vouch') {
    if (sub === 'payout') {
      const action  = interaction.options.getString('action', true);
      const ch      = interaction.options.getChannel('channel');
      const current = getPayoutChannels(gid, cfg);

      if (action === 'list') {
        return replyV2(interaction, v2Panel({
          title: `💸 Tracked Payout Channels — ${current.length}`,
          body: current.length ? current.map(id => `• <#${id}>`).join('\n') : 'No payout channels configured.',
        }));
      }
      if (action === 'clear_all') {
        setPayoutChannels(gid, []);
        return replyV2(interaction, v2Notice('✅ Stopped tracking all payout channels.'));
      }
      if (!ch) return replyV2(interaction, v2Notice('❌ Please pick a `channel` for add/remove.'), { ephemeral: true });
      if (action === 'remove') {
        if (!current.includes(ch.id)) return replyV2(interaction, v2Notice(`⚠️ <#${ch.id}> isn't being tracked.`), { ephemeral: true });
        const updated = current.filter(id => id !== ch.id);
        setPayoutChannels(gid, updated);
        return replyV2(interaction, v2Notice(`✅ Stopped tracking <#${ch.id}> (${updated.length} remaining).`));
      }
      if (current.includes(ch.id)) return replyV2(interaction, v2Notice(`⚠️ <#${ch.id}> is already being tracked.`), { ephemeral: true });
      const updated = [...current, ch.id];
      setPayoutChannels(gid, updated);
      return replyV2(interaction, v2Notice(`✅ Now tracking <#${ch.id}> for payouts (${updated.length} total).`));
    }
    if (sub === 'vouch-channel') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'vouch_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Vouch channel set to <#${ch.id}>.`));
    }
    if (sub === 'log') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'log_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Log channel set to <#${ch.id}>.`));
    }
    if (sub === 'staffrole') {
      const role = interaction.options.getRole('role', true);
      DB.setConfigField(gid, 'staff_role_id', role.id);
      return replyV2(interaction, v2Notice(`✅ Staff role set to **${role.name}**.`));
    }
    if (sub === 'banrole') {
      const role = interaction.options.getRole('role', true);
      DB.setConfigField(gid, 'ban_role_id', role.id);
      return replyV2(interaction, v2Notice(`✅ Reward ban role set to **${role.name}**.`));
    }
    if (sub === 'bantime') {
      const dur = interaction.options.getString('duration', true);
      const ms  = parseDuration(dur);
      if (!ms) return replyV2(interaction, v2Notice('❌ Invalid duration. Examples: `1d`, `24h`, `12h`, `30m`.'), { ephemeral: true });
      DB.setConfigField(gid, 'ban_duration_ms', ms);
      return replyV2(interaction, v2Notice(`✅ Ban duration set to **${fmtDuration(ms)}**.`));
    }
  }

  if (group === 'bump') {
    const map = {
      channel: ['bump_channel_id', 'Bump channel'],
      board:   ['bump_board_channel_id', 'Bump leaderboard board'],
    };
    if (sub === 'role') {
      const role = interaction.options.getRole('role', true);
      DB.setConfigField(gid, 'bump_role_id', role.id);
      return replyV2(interaction, v2Notice(`✅ Bump ping role set to **${role.name}**.`));
    }
    const [field, label] = map[sub];
    const ch = interaction.options.getChannel('channel', true);
    DB.setConfigField(gid, field, ch.id);
    if (sub === 'board') DB.setConfigField(gid, 'bump_board_message_id', undefined);
    return replyV2(interaction, v2Notice(`✅ ${label} set to <#${ch.id}>.`));
  }

  if (group === 'owo') {
    if (sub === 'leaderboard') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'owolb_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ OwO leaderboard board set to <#${ch.id}>.`));
    }
    if (['daily50', 'daily100', 'daily500', 'topg', 'weeklyrole'].includes(sub)) {
      const role = interaction.options.getRole('role', true);
      const field = sub === 'weeklyrole' ? 'owoweekly_role_id' : `${sub}_role_id`;
      DB.setConfigField(gid, field, role.id);
      return replyV2(interaction, v2Notice(`✅ **${sub}** role set to **${role.name}**.`));
    }
    if (sub === 'weeklyduration') {
      const dur = interaction.options.getString('duration', true);
      const ms  = parseDuration(dur);
      if (!ms) return replyV2(interaction, v2Notice('❌ Invalid duration. Examples: `24h`, `1d`, `3d`.'), { ephemeral: true });
      DB.setConfigField(gid, 'owoweekly_duration_ms', ms);
      return replyV2(interaction, v2Notice(`✅ Weekly 500+ role duration set to **${fmtDuration(ms)}**.`));
    }
    if (sub === 'weeklylog') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'owoweekly_log_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Weekly 500+ log channel set to <#${ch.id}>.`));
    }
    if (sub === 'announce') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'announce_channel_id', ch.id);
      const mon = getCurrentPTMonday();
      DB.setConfigField(gid, 'hunt_announce_last', buildNclDates(mon).key);
      await replyV2(interaction, v2Notice(`✅ Official announcement channel set to <#${ch.id}>.`));
      await sendV2(ch, buildWeeklyLbComponents(gid));
      return;
    }
  }

  if (group === 'grind') {
    if (sub === 'tracking') {
      const enabled = interaction.options.getBoolean('enabled', true);
      if (!enabled) clearGuildGrindSessions(gid);
      DB.setConfigField(gid, 'grind_enabled', enabled);
      return replyV2(interaction, v2Notice(`✅ Grind tracking is now **${enabled ? 'ON' : 'OFF'}**.`));
    }
    if (sub === 'alert-toggle') {
      const enabled = interaction.options.getBoolean('enabled', true);
      DB.setConfigField(gid, 'grind_alert_enabled', enabled);
      return replyV2(interaction, v2Notice(`✅ 10m / 15m / 20m grind alerts are now **${enabled ? 'ON' : 'OFF'}**.`));
    }
    if (sub === 'alert-channel') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'grind_alert_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Grind alert channel set to <#${ch.id}>.`));
    }
    if (sub === 'log') {
      const disable = interaction.options.getBoolean('disable');
      const ch      = interaction.options.getChannel('channel');
      if (disable) {
        setGrindLogChannel(gid, null);
        return replyV2(interaction, v2Notice('✅ Grinder log turned off.'));
      }
      if (!ch) return replyV2(interaction, v2Notice('❌ Pick a `channel` or set `disable: True`.'), { ephemeral: true });
      setGrindLogChannel(gid, ch.id);
      return replyV2(interaction, v2Notice(`✅ Grinder log channel set to <#${ch.id}>.`));
    }
    if (sub === 'verified-channels' || sub === 'verified-categories') {
      const action = interaction.options.getString('action', true);
      const isCat = sub === 'verified-categories';
      const field = isCat ? 'verified_grind_category_ids' : 'verified_grind_channel_ids';
      const chList = Array.isArray(cfg?.verified_grind_channel_ids) ? [...cfg.verified_grind_channel_ids] : [];
      const catList = Array.isArray(cfg?.verified_grind_category_ids) ? [...cfg.verified_grind_category_ids] : [];
      const current = isCat ? catList : chList;

      if (action === 'list') {
        const chText = chList.length ? chList.map(id => `<#${id}>`).join(' ') : '*None*';
        const catText = catList.length ? catList.map(id => `<#${id}>`).join(' ') : '*None*';
        return replyV2(interaction, v2Notice(
          `📊 **Verified OwO Grind Reminder Destinations**\n` +
          `• **Allowed Channels (${chList.length}):** ${chText}\n` +
          `• **Allowed Categories (${catList.length}):** ${catText}\n` +
          `• **Feature Status:** ${cfg?.verified_grind_enabled === false ? 'OFF (disabled)' : 'ON (enabled)'}\n` +
          `• **Warnings Status:** ${cfg?.grind_alert_enabled === false ? 'Disabled' : 'Enabled'}`
        ), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (action === 'clear') {
        DB.setConfigField(gid, field, []);
        return replyV2(interaction, v2Notice(`✅ Cleared all allowed Verified Grind ${isCat ? 'categories' : 'channels'} (tracking data preserved).`));
      }
      const target = isCat ? interaction.options.getChannel('category') : interaction.options.getChannel('channel');
      if (!target) {
        return replyV2(interaction, v2Notice(`❌ Pick a \`${isCat ? 'category' : 'channel'}\` for \`${action}\`.`), { ephemeral: true });
      }
      if (action === 'remove') {
        if (!current.includes(target.id)) {
          return replyV2(interaction, v2Notice(`⚠️ <#${target.id}> is not in the allowed ${isCat ? 'categories' : 'channels'} list.`), { ephemeral: true });
        }
        DB.setConfigField(gid, field, current.filter(id => id !== target.id));
        return replyV2(interaction, v2Notice(`✅ Removed <#${target.id}> from allowed Verified Grind ${isCat ? 'categories' : 'channels'}.`));
      }
      if (current.includes(target.id)) {
        return replyV2(interaction, v2Notice(`⚠️ <#${target.id}> is already allowed for Verified Grind reminders.`), { ephemeral: true });
      }
      DB.setConfigField(gid, field, [...current, target.id]);
      return replyV2(interaction, v2Notice(`✅ Added <#${target.id}> to allowed Verified Grind ${isCat ? 'categories' : 'channels'}.`));
    }
    if (sub === 'verified-toggle') {
      const enabled = interaction.options.getBoolean('enabled', true);
      DB.setConfigField(gid, 'verified_grind_enabled', enabled);
      if (!enabled) clearGuildVerifiedRequests(gid);
      clearOwoLbCache(gid);
      return replyV2(interaction, v2Notice(
        enabled
          ? '✅ **Verified OwO Grind Tracking** is now **ON** (snapshots, reminders, warning prompt & historical LB display active).'
          : '✅ **Verified OwO Grind Tracking** is now **OFF** (disabled `w my owo l` tracking, start reminders, warning line, and leaderboard changes).'
      ));
    }
  }

  if (group === 'pc') {
    if (sub === 'channel') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'pc_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Pray/curse tracking channel set to <#${ch.id}>.`));
    }
    if (sub === 'payout') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'pc_payout_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Pray/curse payout channel set to <#${ch.id}>.`));
    }
    if (sub === 'rate') {
      const amt = interaction.options.getInteger('amount', true);
      DB.setConfigField(gid, 'pc_rate', amt);
      return replyV2(interaction, v2Notice(`✅ Pray/curse payout rate set to **${fmt(amt)}** per claim.`));
    }
  }

  if (group === 'lottery') {
    if (sub === 'channel') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'lottery_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Lottery tracking channel set to <#${ch.id}>.`));
    }
    if (sub === 'board') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'lottery_board_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Lottery board channel set to <#${ch.id}>.`));
    }
    if (sub === 'role') {
      const role = interaction.options.getRole('role', true);
      DB.setConfigField(gid, 'lottery_role_id', role.id);
      return replyV2(interaction, v2Notice(`✅ Lottery entry role set to **${role.name}**.`));
    }
    if (sub === 'min-entry') {
      const raw = interaction.options.getString('amount', true);
      const amt = parseAmount(raw);
      if (!amt || amt <= 0) {
        return replyV2(interaction, v2Notice('❌ Invalid amount. Examples: `100k`, `250000`, `1m`.'), { ephemeral: true });
      }
      DB.setConfigField(gid, 'lottery_min_entry', amt);
      return replyV2(interaction, v2Notice(`✅ Lottery minimum entry set to **${fmt(amt)}** cowoncy.`));
    }
  }

  if (group === 'welcome') {
    if (sub === 'channel') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'welcome_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Welcome messages will post in <#${ch.id}>.`));
    }
    if (sub === 'pingrole') {
      const clear = interaction.options.getBoolean('clear');
      const role  = interaction.options.getRole('role');
      if (clear) {
        DB.setConfigField(gid, 'welcome_ping_role_id', undefined);
        return replyV2(interaction, v2Notice('✅ Cleared the welcome Quick Ping Grab role.'));
      }
      if (!role) return replyV2(interaction, v2Notice('❌ Pick a `role` or set `clear: True`.'), { ephemeral: true });
      DB.setConfigField(gid, 'welcome_ping_role_id', role.id);
      return replyV2(interaction, v2Notice(`✅ Welcome Quick Ping Grab button will toggle **${role.name}**.`));
    }
    if (sub === 'color') {
      const raw = interaction.options.getString('hex', true).trim();
      if (raw.toLowerCase() === 'reset') {
        DB.setConfigField(gid, 'welcome_embed_color', undefined);
        return replyV2(interaction, v2Notice(`✅ Reset welcome embed color to \`${formatHexColor(DEFAULT_WELCOME_COLOR)}\`.`));
      }
      const parsed = parseHexColor(raw);
      if (parsed === null) {
        return replyV2(interaction, v2Notice('❌ Invalid hex color. Use a 6-digit hex like `#387FF0` or `reset`.'), { ephemeral: true });
      }
      DB.setConfigField(gid, 'welcome_embed_color', parsed);
      return replyV2(interaction, v2Notice(`✅ Welcome embed color set to \`${formatHexColor(parsed)}\`.`));
    }
  }

  if (group === 'banners') {
    const panel = interaction.options.getString('panel', true);
    const targetStyle = interaction.options.getString('style') || getStyle(DB.getConfig(gid));

    if (targetStyle === 'minimal') {
      const minBanners = { ...(DB.getConfig(gid)?.banners_minimal || {}) };
      if (sub === 'clear') {
        delete minBanners[panel];
        DB.setConfigField(gid, 'banners_minimal', minBanners);
        await refreshAllLiveBoards(interaction.client, interaction.guild).catch(() => {});
        return replyV2(interaction, v2Notice(`✅ Cleared the **${panel}** banner in **Minimal Plain** style.`));
      }
      const url = interaction.options.getString('url', true).trim();
      if (!/^https?:\/\//i.test(url)) {
        return replyV2(interaction, v2Notice('❌ Please provide a valid `https://` image URL.'), { ephemeral: true });
      }
      minBanners[panel] = url;
      DB.setConfigField(gid, 'banners_minimal', minBanners);
      await refreshAllLiveBoards(interaction.client, interaction.guild).catch(() => {});
      return replyV2(interaction, v2Notice(`✅ Updated the **${panel}** banner URL for **Minimal Plain** style.`));
    }

    if (targetStyle === 'softwhite') {
      const softBanners = { ...(DB.getConfig(gid)?.banners_softwhite || {}) };
      if (sub === 'clear') {
        if (panel === 'roles' || panel === 'welcome') softBanners[panel] = null;
        else delete softBanners[panel];
        DB.setConfigField(gid, 'banners_softwhite', softBanners);
        await refreshAllLiveBoards(interaction.client, interaction.guild).catch(() => {});
        return replyV2(interaction, v2Notice(`✅ Removed the **${panel}** banner in **Soft White** style.`));
      }
      const url = interaction.options.getString('url', true).trim();
      if (!/^https?:\/\//i.test(url)) {
        return replyV2(interaction, v2Notice('❌ Please provide a valid `https://` image URL.'), { ephemeral: true });
      }
      softBanners[panel] = url;
      DB.setConfigField(gid, 'banners_softwhite', softBanners);
      await refreshAllLiveBoards(interaction.client, interaction.guild).catch(() => {});
      return replyV2(interaction, v2Notice(`✅ Updated the **${panel}** banner URL for **Soft White** style.`));
    }

    const banners = { ...(DB.getConfig(gid)?.banners || {}) };
    if (sub === 'clear') {
      delete banners[panel];
      DB.setConfigField(gid, 'banners', banners);
      await refreshAllLiveBoards(interaction.client, interaction.guild).catch(() => {});
      return replyV2(interaction, v2Notice(`✅ Reset the **${panel}** banner in **Gothic Noir** style.`));
    }
    const url = interaction.options.getString('url', true).trim();
    if (!/^https?:\/\//i.test(url)) {
      return replyV2(interaction, v2Notice('❌ Please provide a valid `https://` image URL.'), { ephemeral: true });
    }
    banners[panel] = url;
    DB.setConfigField(gid, 'banners', banners);
    await refreshAllLiveBoards(interaction.client, interaction.guild).catch(() => {});
    return replyV2(interaction, v2Notice(`✅ Updated the **${panel}** banner URL for **Gothic Noir** style.`));
  }

  if (group === 'emojis') {
    const emojis = { ...(DB.getConfig(gid)?.emojis || {}) };
    if (sub === 'list') {
      const lines = Object.keys(EMOJIS).map(k =>
        `\`${k}\` ⋮ ${emojis[k] || EMOJIS[k]}${emojis[k] ? ' *custom*' : ''}`
      ).join('\n');
      return replyV2(interaction, v2Panel({
        title: 'Dike Monochrome Emoji Slots',
        body: lines,
        footer: 'Use /setup emojis set slot:<key> emoji:<emoji>',
      }), { ephemeral: true });
    }

    const slot = interaction.options.getString('slot', true).trim();
    if (!(slot in EMOJIS)) {
      return replyV2(interaction, v2Notice(`❌ Unknown emoji slot \`${slot}\`. Run \`/setup emojis list\` to see valid slots.`), { ephemeral: true });
    }

    if (sub === 'reset') {
      delete emojis[slot];
      DB.setConfigField(gid, 'emojis', emojis);
      await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
      return replyV2(interaction, v2Notice(`✅ Reset emoji slot \`${slot}\` to default (${EMOJIS[slot]}).`));
    }

    const raw = interaction.options.getString('emoji', true).trim();
    emojis[slot] = raw;
    DB.setConfigField(gid, 'emojis', emojis);
    await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
    return replyV2(interaction, v2Notice(`✅ Bound \`${slot}\` to ${raw}.`));
  }

  if (group === 'vanity') {
    if (sub === 'role') {
      const clear = interaction.options.getBoolean('clear');
      const role = interaction.options.getRole('role');
      if (clear) {
        DB.setConfigField(gid, 'vanity_role_id', undefined);
        return replyV2(interaction, v2Notice('✅ Vanity / Server Tag auto-role disabled.'));
      }
      if (!role) return replyV2(interaction, v2Notice('❌ Pick a `role` or set `clear: True`.'), { ephemeral: true });
      if (role.id === gid || role.managed) {
        return replyV2(interaction, v2Notice('❌ Choose a regular assignable role.'), { ephemeral: true });
      }
      DB.setConfigField(gid, 'vanity_role_id', role.id);
      return replyV2(interaction, v2Notice(
        `✅ Vanity Server Tag role set to <@&${role.id}>.\nRun \`/setup vanity sync\` to sync current members now.`
      ), { allowedMentions: { parse: [] } });
    }
    if (sub === 'sync') {
      if (!DB.getConfig(gid)?.vanity_role_id) {
        return replyV2(interaction, v2Notice('❌ Set a Vanity role first via `/setup vanity role`.'), { ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const res = await syncAllGuildVanityTags(interaction.guild);
      return replyV2(interaction, v2Notice(
        `✅ Vanity sync complete across **${res.scanned}** members · Granted: **${res.equipped}** · Removed: **${res.removed}**.`
      ), { ephemeral: true });
    }
    if (sub === 'ignore-user') {
      const action = interaction.options.getString('action', true);
      const user = interaction.options.getUser('user');
      const current = Array.isArray(cfg?.vanity_ignored_user_ids) ? [...cfg.vanity_ignored_user_ids] : [];

      if (action === 'list') {
        return replyV2(interaction, v2Notice(
          current.length
            ? `🔇 **Vanity Ignored Users (${current.length}):** ${current.map(id => `<@${id}>`).join(' ')}`
            : '🔇 No vanity-ignored users configured.'
        ), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (action === 'clear') {
        DB.setConfigField(gid, 'vanity_ignored_user_ids', []);
        return replyV2(interaction, v2Notice('✅ Cleared all vanity-ignored users.'));
      }
      if (!user) {
        return replyV2(interaction, v2Notice(`❌ Pick a \`user\` for \`${action}\`.`), { ephemeral: true });
      }
      if (action === 'remove') {
        if (!current.includes(user.id)) {
          return replyV2(interaction, v2Notice(`⚠️ <@${user.id}> is not currently ignored in vanity.`), { ephemeral: true, allowedMentions: { parse: [] } });
        }
        DB.setConfigField(gid, 'vanity_ignored_user_ids', current.filter(id => id !== user.id));
        return replyV2(interaction, v2Notice(`✅ Removed <@${user.id}> from vanity ignores.`), { allowedMentions: { parse: [] } });
      }
      if (current.includes(user.id)) {
        return replyV2(interaction, v2Notice(`⚠️ <@${user.id}> is already ignored in vanity.`), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      DB.setConfigField(gid, 'vanity_ignored_user_ids', [...current, user.id]);
      return replyV2(interaction, v2Notice(`✅ Added <@${user.id}> to vanity ignores (their server tag will not grant/remove roles or log).`), { allowedMentions: { parse: [] } });
    }
  }

  if (group === 'boss') {
    if (sub === 'channel') {
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'boss_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Boss fighting channel set to <#${ch.id}>. Auto-unlock messages will be sent only there.`));
    }
    if (sub === 'role') {
      const clear = interaction.options.getBoolean('clear');
      const role  = interaction.options.getRole('role');
      if (clear) {
        DB.setConfigField(gid, 'boss_role_id', undefined);
        return replyV2(interaction, v2Notice('✅ Cleared the custom Boss-Lock role. Only Staff/Admin/Owner can use Boss-Lock now.'));
      }
      if (!role) return replyV2(interaction, v2Notice('❌ Pick a `role` or set `clear: True`.'), { ephemeral: true });
      if (role.id === gid || role.managed) {
        return replyV2(interaction, v2Notice('❌ Choose a regular role (not `@everyone` or an integration role).'), { ephemeral: true });
      }
      DB.setConfigField(gid, 'boss_role_id', role.id);
      return replyV2(interaction, v2Notice(`✅ Boss-Lock permission granted to <@&${role.id}> (can use \`/boss-lock\` & \`-bl\`/\`-bu\`).`), {
        allowedMentions: { parse: [] },
      });
    }
  }
}

async function handleRolesSlash(interaction) {
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  if (!isAuthorized(interaction.member, cfg)) {
    return replyV2(interaction, v2Notice('❌ Only staff, admins, or the owner can configure self-roles.'), { ephemeral: true });
  }

  const sub = interaction.options.getSubcommand(true);
  const sr  = getSelfRolesConfig(gid);

  if (sub === 'view') {
    return replyV2(interaction, buildSelfRolesSummaryComponents(gid), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'post') {
    const ch = interaction.options.getChannel('channel', true);
    const res = await postOrRefreshSelfRoles(interaction.guild, ch);
    return replyV2(interaction, v2Notice(`✅ Posted Self-Roles panel in <#${res.channelId}>.`), { ephemeral: true });
  }

  if (sub === 'refresh') {
    const res = await postOrRefreshSelfRoles(interaction.guild);
    if (res.action === 'updated') {
      return replyV2(interaction, v2Notice(`✅ Refreshed Self-Roles panel in <#${res.channelId}>.`), { ephemeral: true });
    }
    return replyV2(interaction, v2Notice('⚠️ No posted panel found — use `/roles post` first.'), { ephemeral: true });
  }

  if (sub === 'banner') {
    const url = interaction.options.getString('url', true).trim();
    if (!/^https?:\/\//i.test(url)) {
      return replyV2(interaction, v2Notice('❌ Please provide a valid `https://` image URL.'), { ephemeral: true });
    }
    if (getStyle(cfg) === 'softwhite') {
      const softBanners = { ...(DB.getConfig(gid)?.banners_softwhite || {}) };
      softBanners.roles = url;
      DB.setConfigField(gid, 'banners_softwhite', softBanners);
    } else {
      sr.bannerUrl = url;
      saveSelfRolesConfig(gid, sr);
      const banners = { ...(DB.getConfig(gid)?.banners || {}) };
      banners.roles = url;
      DB.setConfigField(gid, 'banners', banners);
    }
    await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
    return replyV2(interaction, v2Notice(`✅ Updated Self-Roles banner for **${getStyle(cfg)}** style and refreshed panel (if posted).`), { ephemeral: true });
  }

  if (sub === 'color') {
    const raw = interaction.options.getString('hex', true).trim().replace(/^#|^0x/i, '');
    if (!/^[0-9a-fA-F]{6}$/.test(raw)) {
      return replyV2(interaction, v2Notice('❌ Invalid hex color. Example: `#2E8BFF`.'), { ephemeral: true });
    }
    sr.accentColor = parseInt(raw, 16) || 1;
    saveSelfRolesConfig(gid, sr);
    await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
    return replyV2(interaction, v2Notice(`✅ Updated Self-Roles accent color to \`#${raw.toUpperCase()}\`.`), { ephemeral: true });
  }

  if (sub === 'ping-add') {
    const role  = interaction.options.getRole('role', true);
    const desc  = interaction.options.getString('description', true).trim();
    const emoji = parseEmojiInput(interaction.options.getString('emoji', true));
    if (!emoji) return replyV2(interaction, v2Notice('❌ Invalid emoji.'), { ephemeral: true });

    const existing = sr.pings.find(p => p.roleId === role.id);
    if (existing) {
      existing.desc = desc;
      existing.emojiId = emoji.emojiId;
      existing.emojiName = emoji.emojiName;
      existing.animated = emoji.animated;
      existing.unicode = emoji.unicode;
    } else {
      if (sr.pings.length >= 25) {
        return replyV2(interaction, v2Notice('❌ Maximum of 25 ping roles reached.'), { ephemeral: true });
      }
      sr.pings.push({
        roleId: role.id,
        desc,
        emojiId: emoji.emojiId,
        emojiName: emoji.emojiName,
        animated: emoji.animated,
        unicode: emoji.unicode,
      });
    }
    saveSelfRolesConfig(gid, sr);
    await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
    return replyV2(interaction, v2Notice(`✅ Saved <@&${role.id}> in **${sr.pingsTitle}**.`), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'ping-remove') {
    const role = interaction.options.getRole('role', true);
    const before = sr.pings.length;
    sr.pings = sr.pings.filter(p => p.roleId !== role.id);
    if (sr.pings.length === before) {
      return replyV2(interaction, v2Notice(`⚠️ <@&${role.id}> is not in the ping roles list.`), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    saveSelfRolesConfig(gid, sr);
    await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
    return replyV2(interaction, v2Notice(`✅ Removed <@&${role.id}> from **${sr.pingsTitle}**.`), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'exclusive-add') {
    const role = interaction.options.getRole('role', true);
    if (sr.exclusives.some(e => e.roleId === role.id)) {
      return replyV2(interaction, v2Notice(`⚠️ <@&${role.id}> is already in the exclusive list.`), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sr.exclusives.length >= 25) {
      return replyV2(interaction, v2Notice('❌ Maximum of 25 exclusive roles reached.'), { ephemeral: true });
    }
    sr.exclusives.push({ roleId: role.id });
    saveSelfRolesConfig(gid, sr);
    await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
    return replyV2(interaction, v2Notice(`✅ Added <@&${role.id}> to **${sr.exclusiveTitle}**.`), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'exclusive-remove') {
    const role = interaction.options.getRole('role', true);
    const before = sr.exclusives.length;
    sr.exclusives = sr.exclusives.filter(e => e.roleId !== role.id);
    if (sr.exclusives.length === before) {
      return replyV2(interaction, v2Notice(`⚠️ <@&${role.id}> is not in the exclusive list.`), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    saveSelfRolesConfig(gid, sr);
    await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
    return replyV2(interaction, v2Notice(`✅ Removed <@&${role.id}> from **${sr.exclusiveTitle}**.`), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'exclusive-req') {
    const action = interaction.options.getString('action', true);
    const role   = interaction.options.getRole('role');

    if (action === 'clear') {
      sr.requiredRoleIds = [];
      saveSelfRolesConfig(gid, sr);
      await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
      return replyV2(interaction, v2Notice('✅ Cleared required roles — anyone can now pick from the exclusive section.'), { ephemeral: true });
    }
    if (!role) return replyV2(interaction, v2Notice('❌ Please pick a `role` for add/remove.'), { ephemeral: true });
    if (action === 'add') {
      if (!sr.requiredRoleIds.includes(role.id)) sr.requiredRoleIds.push(role.id);
      saveSelfRolesConfig(gid, sr);
      await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
      return replyV2(interaction, v2Notice(`✅ Members with <@&${role.id}> can now pick exclusive roles.`), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    sr.requiredRoleIds = sr.requiredRoleIds.filter(id => id !== role.id);
    saveSelfRolesConfig(gid, sr);
    await postOrRefreshSelfRoles(interaction.guild).catch(() => {});
    return replyV2(interaction, v2Notice(`✅ Removed <@&${role.id}> from required roles.`), { ephemeral: true, allowedMentions: { parse: [] } });
  }
}

async function handleDonateSlash(interaction) {
  const sub = interaction.options.getSubcommand(true);
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);

  if (sub === 'me') {
    return sendDonationMeCard(interaction, interaction.user.id);
  }

  if (sub === 'status') {
    if (!isAuthorized(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice('❌ Only staff, admins, or the owner can inspect donation settings.'), { ephemeral: true });
    }
    return replyV2(interaction, buildDonationStatusPanel(interaction.guild, cfg), {
      ephemeral: true,
      allowedMentions: { parse: [] },
      guildId: gid,
    });
  }

  if (sub === 'lb') {
    if (!isAuthorized(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice('❌ Only staff, admins, or the owner can post/refresh the leaderboard.'), { ephemeral: true });
    }
    const ch = interaction.options.getChannel('channel', false);
    if (ch) {
      DB.setConfigField(gid, 'donation_lb_channel_id', ch.id);
      DB.setConfigField(gid, 'donation_lb_message_id', undefined);
    }
    await interaction.deferReply({ ephemeral: true });
    const lbMsg = await updateDonationLeaderboard(interaction.client, interaction.guild, ch?.id || null);
    if (!lbMsg) {
      return replyV2(interaction, v2Notice('❌ Set a donation channel (`/donate channel`) or pass a `channel` option first.'), { ephemeral: true });
    }
    return replyV2(interaction, v2Notice(`✅ Donation leaderboard updated in <#${lbMsg.channel.id}> ([Jump](${lbMsg.url})).`), { ephemeral: true });
  }

  if (!isOwnerOrAdmin(interaction.member)) {
    return replyV2(interaction, v2Notice('❌ Only admins or the bot owner can configure donations.'), { ephemeral: true });
  }

  if (sub === 'channel') {
    const ch = interaction.options.getChannel('channel', true);
    const recipient = interaction.options.getUser('recipient', false);
    const lbCh = interaction.options.getChannel('lb_channel', false);

    if (recipient && !isOwner(interaction.user.id)) {
      return replyV2(interaction, v2Notice('❌ Only the Bot Owner can set or change donation recipients.'), { ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });

    const prevCh = cfg?.donation_channel_id;
    DB.setConfigField(gid, 'donation_channel_id', ch.id);
    if (recipient) {
      const curIds = Array.isArray(cfg?.donation_recipient_ids) ? cfg.donation_recipient_ids : [];
      setDonationRecipients(gid, [...curIds, recipient.id]);
    } else if (!getDonationRecipientIds(interaction.guild, cfg).length) {
      setDonationRecipients(gid, [OWNER_ID || interaction.guild.ownerId].filter(Boolean));
    }
    if (lbCh) {
      DB.setConfigField(gid, 'donation_lb_channel_id', lbCh.id);
      DB.setConfigField(gid, 'donation_lb_message_id', undefined);
    }

    const res = await scanDonationChannelHistory(interaction.client, interaction.guild, ch, {
      clearPrevious: Boolean(prevCh && prevCh !== ch.id),
      syncPrivateMember,
    });
    const recipsText = res.recipientIds?.length ? res.recipientIds.map(id => `<@${id}>`).join(', ') : '*None*';

    await refreshDonationPanelsNow(interaction.guild);
    return replyV2(interaction, v2Notice(
      `✅ Donation channel set to <#${ch.id}> (recipients: ${recipsText}).\n` +
      `• Scanned **${res.scannedMessages}** messages · Recorded **${res.recordedCount}** transfers (**${fmt(res.totalAdded)}** cowoncy from **${res.donorCount}** donors)\n` +
      `• Synced donor tier roles for **${res.rolesSynced}** member(s) · Leaderboard ${res.lbCreated ? 'created/updated!' : 'could not be posted (check bot permissions).'}`
    ), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
  }

  if (sub === 'recipient') {
    if (!isOwner(interaction.user.id)) {
      return replyV2(interaction, v2Notice('❌ Only the Bot Owner can manage donation recipients.'), { ephemeral: true });
    }
    const user = interaction.options.getUser('user', false);
    const action = interaction.options.getString('action', false) || (user ? 'add' : 'list');
    const rescan = interaction.options.getBoolean('rescan') ?? true;
    const current = getDonationRecipientIds(interaction.guild, cfg);

    if (action === 'list') {
      return replyV2(interaction, v2Notice(
        current.length
          ? `**Donation Recipients (${current.length})** ⋮ ${current.map(id => `<@${id}>`).join(', ')}`
          : '*No donation recipients configured yet.*'
      ), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    }

    if ((action === 'add' || action === 'remove' || action === 'set') && !user) {
      return replyV2(interaction, v2Notice(`❌ Select a \`user\` for \`${action}\`.`), { ephemeral: true });
    }

    let nextIds;
    let summaryLine;
    if (action === 'add') {
      nextIds = setDonationRecipients(gid, [...current, user.id]);
      summaryLine = current.includes(user.id)
        ? `ℹ️ <@${user.id}> is already a donation recipient.`
        : `✅ Added <@${user.id}> to the allowed donation recipients.`;
    } else if (action === 'remove') {
      const remaining = current.filter(id => id !== user.id);
      if (!remaining.length) {
        return replyV2(interaction, v2Notice('❌ Cannot remove the last recipient. Use `clear` to reset to Owner default, or `add` another founder first.'), { ephemeral: true });
      }
      nextIds = setDonationRecipients(gid, remaining);
      summaryLine = current.includes(user.id)
        ? `✅ Removed <@${user.id}> from donation recipients.`
        : `ℹ️ <@${user.id}> was not in the donation recipients list.`;
    } else if (action === 'set') {
      nextIds = setDonationRecipients(gid, [user.id]);
      summaryLine = `✅ Set donation recipients exclusively to <@${user.id}>.`;
    } else {
      const fallback = OWNER_ID || interaction.guild.ownerId;
      nextIds = setDonationRecipients(gid, fallback ? [fallback] : []);
      summaryLine = `✅ Reset donation recipients to default (${nextIds.map(id => `<@${id}>`).join(', ') || '*None*'}).`;
    }

    const recipsLine = `• **Active Recipients (${nextIds.length})**: ${nextIds.length ? nextIds.map(id => `<@${id}>`).join(', ') : '*None*'}`;

    if (rescan && cfg?.donation_channel_id) {
      const ch = interaction.guild.channels.cache.get(cfg.donation_channel_id)
        || await interaction.guild.channels.fetch(cfg.donation_channel_id).catch(() => null);
      if (ch) {
        await interaction.deferReply({ ephemeral: true });
        const res = await scanDonationChannelHistory(interaction.client, interaction.guild, ch, {
          clearPrevious: action === 'remove' || action === 'set' || action === 'clear',
          syncPrivateMember,
        });
        await refreshDonationPanelsNow(interaction.guild);
        const remBits = [];
        if (res.tierRemovedList?.length) {
          remBits.push(`• Tier roles removed: **${res.tierRemovedList.length}** member(s) (${res.tierRemovedList.slice(0, 8).map(x => `<@${x.userId}>`).join(', ')})`);
        }
        if (res.gradientRemovedList?.length) {
          remBits.push(`• Gradient roles removed (<1M / no boost): **${res.gradientRemovedList.length}** member(s) (${res.gradientRemovedList.slice(0, 8).map(x => `<@${x.userId}>`).join(', ')})`);
        }
        return replyV2(interaction, v2Notice(
          `${summaryLine}\n${recipsLine}\n` +
          `• Rescanned <#${ch.id}>: **${res.recordedCount}** transfers (**${fmt(res.totalAdded)}** cowoncy from **${res.donorCount}** donors) · **${res.rolesSynced}** donor(s) synced & panels/LB updated.` +
          (remBits.length ? `\n${remBits.join('\n')}` : '')
        ), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
      }
    }

    await refreshDonationPanelsNow(interaction.guild);
    return replyV2(interaction, v2Notice(`${summaryLine}\n${recipsLine}`), {
      ephemeral: true,
      allowedMentions: { parse: [] },
      guildId: gid,
    });
  }

  if (sub === 'setup') {
    const rawThreshold = interaction.options.getString('threshold', true).replace(/,/g, '');
    const threshold = parseAmount(rawThreshold);
    const role = interaction.options.getRole('role', true);
    const description = interaction.options.getString('description');
    const channelTime = interaction.options.getString('channel_time');
    const roleTime = interaction.options.getString('role_time');
    if (!threshold || threshold <= 0) {
      return replyV2(interaction, v2Notice('❌ Invalid threshold amount. Examples: `5m`, `10m`, `50m`.'), { ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
    try {
      const res = await upsertDonationTier({
        guild: interaction.guild,
        role,
        threshold,
        description: description !== null ? description : undefined,
        channelTime: channelTime !== null ? channelTime : undefined,
        roleTime: roleTime !== null ? roleTime : undefined,
      });
      const details = [
        `• Amount: **${formatCompactCowoncy(res.tier.threshold)}** cowoncy`,
        `• Channel Time: **${hasPrivateTime(res.channelMs) ? formatPrivateDuration(res.channelMs) : 'None'}** · Role Time: **${hasPrivateTime(res.roleMs) ? formatPrivateDuration(res.roleMs) : 'None'}**`,
        res.tier.description ? `• Description: *${res.tier.description}*` : null,
        `• Live sync: **${res.donorSync.granted}** granted, **${res.donorSync.removed}** removed, **${res.syncedHolders}** reward holder(s) adjusted, panels updated.`,
      ].filter(Boolean);
      return replyV2(interaction, v2Notice(
        `✅ Donor tier updated: <@&${role.id}>\n${details.join('\n')}`
      ), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    } catch (err) {
      return replyV2(interaction, v2Notice(`❌ ${err.message}`), { ephemeral: true });
    }
  }

  if (sub === 'remove') {
    const role = interaction.options.getRole('role', false);
    const rawT = interaction.options.getString('threshold', false);
    const threshold = rawT ? parseAmount(rawT.replace(/,/g, '')) : null;
    if (!role && !threshold) {
      return replyV2(interaction, v2Notice('❌ Provide either `role` or `threshold` to remove.'), { ephemeral: true });
    }
    const existing = getDonationTiers(cfg);
    const remaining = existing.filter(t => (!role || t.roleId !== role.id) && (!threshold || t.threshold !== threshold));
    if (remaining.length === existing.length) {
      return replyV2(interaction, v2Notice('❌ No matching donor tier was found.'), { ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });
    DB.setConfigField(gid, 'donation_tiers', remaining);
    const syncRes = await syncAllDonorsToCurrentTiers(interaction.guild);
    await refreshDonationPanelsNow(interaction.guild);
    return replyV2(interaction, v2Notice(
      `✅ Removed matching donor tier(s). Remaining tiers: **${remaining.length}** · Live sync: **${syncRes.granted}** granted, **${syncRes.removed}** removed.`
    ), { ephemeral: true });
  }

  if (sub === 'add') {
    const donor = interaction.options.getUser('donor', true);
    const raw = interaction.options.getString('amount', true).trim().replace(/,/g, '');
    const sign = raw.startsWith('-') ? -1 : 1;
    const mag = parseAmount(raw.replace(/^[+-]/, ''));
    if (!mag || mag <= 0) {
      return replyV2(interaction, v2Notice('❌ Invalid amount. Examples: `500k`, `2m`, or `-500k`.'), { ephemeral: true });
    }
    const delta = sign * mag;
    await interaction.deferReply({ ephemeral: true });

    const res = await applyDonationRecord(interaction.client, interaction.guild, {
      messageId: `manual_${Date.now()}_${interaction.id}`,
      channelId: interaction.channelId,
      senderId: donor.id,
      recipientId: getDonationRecipientId(interaction.guild, cfg),
      amount: delta,
      recordedAt: Date.now(),
      source: 'manual',
      actorId: interaction.user.id,
      syncPrivateMember,
    });

    const parts = [
      `✅ ${delta >= 0 ? 'Added' : 'Removed'} **${fmt(Math.abs(delta))}** for <@${donor.id}>. New total: **${fmt(res.totalAmount)}**.`,
    ];
    if (res.awardedRoleIds?.length) parts.push(`Granted: ${res.awardedRoleIds.map(r => `<@&${r}>`).join(', ')}`);
    if (res.removedRoleIds?.length) parts.push(`Removed: ${res.removedRoleIds.map(r => `<@&${r}>`).join(', ')}`);
    return replyV2(interaction, v2Notice(parts.join('\n')), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
  }

  if (sub === 'log') {
    const ch = interaction.options.getChannel('channel', true);
    DB.setConfigField(gid, 'donation_log_channel_id', ch.id);
    return replyV2(interaction, v2Notice(`✅ Donation log channel set to <#${ch.id}>.`), { ephemeral: true });
  }

  if (sub === 'enable' || sub === 'disable') {
    const enabled = sub === 'enable';
    DB.setConfigField(gid, 'donation_enabled', enabled);
    return replyV2(interaction, v2Notice(`✅ Live donation tracking **${enabled ? 'enabled' : 'paused'}**.`), { ephemeral: true });
  }

  if (sub === 'rescan') {
    if (!cfg?.donation_channel_id) {
      return replyV2(interaction, v2Notice('❌ Set a donation channel first via `/donate channel`.'), { ephemeral: true });
    }
    const ch = interaction.guild.channels.cache.get(cfg.donation_channel_id)
      || await interaction.guild.channels.fetch(cfg.donation_channel_id).catch(() => null);
    if (!ch) return replyV2(interaction, v2Notice('❌ Configured donation channel could not be found.'), { ephemeral: true });

    const wipe = interaction.options.getBoolean('wipe') ?? false;
    await interaction.deferReply({ ephemeral: true });
    const res = await scanDonationChannelHistory(interaction.client, interaction.guild, ch, {
      clearPrevious: wipe,
      syncPrivateMember,
    });
    await refreshDonationPanelsNow(interaction.guild);
    const remBits = [];
    if (res.tierRemovedList?.length) {
      remBits.push(`• Tier roles removed: **${res.tierRemovedList.length}** member(s) (${res.tierRemovedList.slice(0, 8).map(x => `<@${x.userId}>`).join(', ')})`);
    }
    if (res.gradientRemovedList?.length) {
      remBits.push(`• Gradient roles removed (<1M / no boost): **${res.gradientRemovedList.length}** member(s) (${res.gradientRemovedList.slice(0, 8).map(x => `<@${x.userId}>`).join(', ')})`);
    }
    return replyV2(interaction, v2Notice(
      `✅ Rescanned <#${ch.id}> (**${res.scannedMessages}** messages · recipients: ${res.recipientIds?.length ? res.recipientIds.map(id => `<@${id}>`).join(', ') : '*None*'}).\n` +
      `• Recorded: **${res.recordedCount}** transfers (**${fmt(res.totalAdded)}** cowoncy from **${res.donorCount}** donor(s))\n` +
      `• Synced roles for **${res.rolesSynced}** donor(s) & updated leaderboard/panels.` +
      (remBits.length ? `\n${remBits.join('\n')}` : '')
    ), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
  }

  if (sub === 'retry') {
    migrateLegacyDonationConfig(gid);
    const latestCfg = DB.getConfig(gid);
    const targetDonor = interaction.options.getUser('donor', false);
    const donorIds = targetDonor ? [targetDonor.id] : DB.getAllGuildDonorIds(gid);
    await interaction.deferReply({ ephemeral: true });
    let granted = 0;
    let tierRemoved = 0;
    for (const userId of donorIds) {
      const r = await syncDonorTierRoles(interaction.guild, latestCfg, userId, { isAdjustment: true, syncPrivateMember });
      if (r.awardedRoleIds.length) granted++;
      if (r.removedRoleIds.length) tierRemoved++;
    }
    const gradRes = targetDonor ? { removedList: [] } : await syncGradientExclusiveRoles(interaction.guild, latestCfg);
    return replyV2(interaction, v2Notice(
      `✅ Synced roles across **${donorIds.length}** donor(s): **${granted}** granted, **${tierRemoved}** tier removed, **${gradRes.removedList.length}** gradient role(s) removed (<1M / no boost).`
    ), { ephemeral: true });
  }
}

async function handlePrivateSlash(interaction) {
  const sub = interaction.options.getSubcommand(true);
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);

  if (sub === 'me') return sendPrivateMeCard(interaction, gid, interaction.user.id);
  if (sub === 'edit') return sendPrivateEditPrompt(interaction, gid, interaction.user.id);

  if (sub === 'gift') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the owner can gift private channels or roles.'), { ephemeral: true });
    }
    const target = interaction.options.getUser('user', true);
    const typeOpt = interaction.options.getString('type', true);
    const durStr = interaction.options.getString('duration', true);
    try {
      const amount = parsePrivateDuration(durStr);
      const kinds = typeOpt === 'both' ? ['channel', 'role'] : [typeOpt];
      const grants = kinds.map(kind => ({ kind, amount }));
      const notices = await giftOrExtendPrivate(interaction.guild, target.id, grants, { isGift: true });
      const activeCount = notices.filter(n => n.delivery === 'active').length;
      const mailCount = notices.length - activeCount;
      return replyV2(interaction, v2Notice(
        `✅ Gifted **${formatPrivateDuration(amount)}** (${kinds.join(' & ')}) to <@${target.id}>.\n` +
        `• Extended active: **${activeCount}** · Added to \`-mail\`: **${mailCount}**`
      ), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    } catch (err) {
      return replyV2(interaction, v2Notice(`❌ ${err.message}`), { ephemeral: true });
    }
  }

  if (!isOwnerOrAdmin(interaction.member)) {
    return replyV2(interaction, v2Notice('❌ Only admins or the owner can configure private rewards.'), { ephemeral: true });
  }

  const settings = DB.getPrivateSettings(gid);

  if (sub === 'setup') {
    const cat = interaction.options.getChannel('category', true);
    const posRole = interaction.options.getRole('role_anchor', false);
    const logCh = interaction.options.getChannel('log_channel', false);
    if (cat.type !== ChannelType.GuildCategory) {
      return replyV2(interaction, v2Notice('❌ Choose a Category channel.'), { ephemeral: true });
    }
    settings.categoryId = cat.id;
    if (posRole) {
      if (posRole.id === gid || posRole.managed) {
        return replyV2(interaction, v2Notice('❌ Role anchor cannot be `@everyone` or bot-managed.'), { ephemeral: true });
      }
      settings.positionRoleId = posRole.id;
    }
    if (logCh) settings.logId = logCh.id;
    DB.savePrivateSettings(gid, settings);
    return replyV2(interaction, v2Notice(
      `✅ Private setup updated:\n• Category: <#${cat.id}>` +
      (settings.positionRoleId ? `\n• Role anchor: <@&${settings.positionRoleId}>` : '') +
      (settings.logId ? `\n• Log channel: <#${settings.logId}>` : '')
    ), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
  }

  if (sub === 'reward') {
    const role = interaction.options.getRole('tier_role', true);
    const chDur = interaction.options.getString('channel_duration', false);
    const rlDur = interaction.options.getString('role_duration', false);
    if (!chDur && !rlDur) {
      const existing = settings.rewards?.[role.id];
      const txt = existing
        ? Object.entries(existing).map(([k, ms]) => `${k}: **${formatPrivateDuration(ms)}**`).join(' · ')
        : 'No private perks mapped to this role yet.';
      return replyV2(interaction, v2Notice(`ℹ️ <@&${role.id}> ⋮ ${txt}`), { ephemeral: true, allowedMentions: { parse: [] } });
    }

    try {
      const prevRule = { ...(settings.rewards?.[role.id] || {}) };
      const updated = { ...prevRule };
      for (const [k, raw] of [['channel', chDur], ['role', rlDur]]) {
        if (!raw) continue;
        const ms = parsePrivateDuration(raw, true);
        if (hasPrivateTime(ms)) updated[k] = ms;
        else delete updated[k];
      }
      if (Object.keys(updated).length) settings.rewards[role.id] = updated;
      else delete settings.rewards[role.id];
      DB.savePrivateSettings(gid, settings);
      await interaction.deferReply({ ephemeral: true });
      const synced = await syncRoleRewardDelta(interaction.guild, role.id, prevRule, updated);
      await refreshDonationPanelsNow(interaction.guild);
      const summary = Object.keys(updated).length
        ? Object.entries(updated).map(([k, ms]) => `${k}: **${formatPrivateDuration(ms)}**`).join(' · ')
        : 'All private perks removed for this role';
      return replyV2(interaction, v2Notice(`✅ Updated <@&${role.id}> ⋮ ${summary} (synced **${synced}** member(s) & refreshed panels)`), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    } catch (err) {
      return replyV2(interaction, v2Notice(`❌ ${err.message}`), { ephemeral: true });
    }
  }

  if (sub === 'extend') {
    const target = interaction.options.getUser('user', true);
    const typeOpt = interaction.options.getString('type', true);
    const durStr = interaction.options.getString('duration', true);
    try {
      const amount = parsePrivateDuration(durStr);
      const kinds = typeOpt === 'both' ? ['channel', 'role'] : [typeOpt];
      const grants = kinds.map(kind => ({ kind, amount }));
      await giftOrExtendPrivate(interaction.guild, target.id, grants, { isGift: false });
      return replyV2(interaction, v2Notice(
        `✅ Extended <@${target.id}> by **${formatPrivateDuration(amount)}** (${kinds.join(' & ')}).`
      ), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    } catch (err) {
      return replyV2(interaction, v2Notice(`❌ ${err.message}`), { ephemeral: true });
    }
  }

  if (sub === 'revoke') {
    const target = interaction.options.getUser('user', true);
    await interaction.deferReply({ ephemeral: true });
    await revokeAllPrivateRewards(interaction.guild, target.id);
    return replyV2(interaction, v2Notice(
      `✅ Revoked active private channel/custom role and cleared Mail balance for <@${target.id}>.`
    ), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
  }

  if (sub === 'list') {
    const lines = [];
    for (const { userId, state } of DB.getAllPrivateMembers(gid)) {
      for (const k of KINDS) {
        if (state.resources[k]?.status === 'active') {
          const expTxt = isPermanentMs(state.resources[k].expiresAt)
            ? '**Permanent**'
            : `expires <t:${Math.floor(state.resources[k].expiresAt / 1000)}:R>`;
          lines.push(`<@${userId}> · ${k} · ${expTxt}`);
        }
        if (hasPrivateTime(state.bank[k])) {
          lines.push(`<@${userId}> · ${k} mail balance · **${formatPrivateDuration(state.bank[k])}**`);
        }
      }
    }
    return replyV2(interaction, v2Panel({
      title: 'Private Rewards List',
      body: lines.length ? lines.slice(0, 20).join('\n') : 'No active or banked private items.',
    }), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
  }

  if (sub === 'log') {
    const ch = interaction.options.getChannel('channel', true);
    settings.logId = ch.id;
    DB.savePrivateSettings(gid, settings);
    return replyV2(interaction, v2Notice(`✅ Private Rewards log channel set to <#${ch.id}>.`), { ephemeral: true });
  }

  if (sub === 'notice') {
    const disable = interaction.options.getBoolean('disable') ?? false;
    const ch = interaction.options.getChannel('channel', false);
    if (disable || !ch) {
      settings.noticeChannelId = null;
      DB.savePrivateSettings(gid, settings);
      return replyV2(interaction, v2Notice('✅ Private reward notice channel disabled.'), { ephemeral: true });
    }
    settings.noticeChannelId = ch.id;
    DB.savePrivateSettings(gid, settings);
    return replyV2(interaction, v2Notice(`✅ Private reward notices will be sent in <#${ch.id}>.`), { ephemeral: true });
  }
}

async function handleSlashInteraction(client, interaction) {
  if (interaction.isAutocomplete()) {
    if (interaction.commandName === 'template' && handleTemplateAutocomplete(interaction)) {
      return;
    }
    const focused = interaction.options.getFocused(true);
    if (interaction.commandName === 'access' && focused?.name === 'command') {
      const q = String(focused.value || '').toLowerCase();
      const matches = Object.entries(GRANTABLE_COMMANDS)
        .filter(([k, meta]) => k.includes(q) || meta.label.toLowerCase().includes(q) || meta.desc.toLowerCase().includes(q))
        .slice(0, 25)
        .map(([k, meta]) => ({
          name: `${k} (${meta.label}) — ${meta.desc}`.slice(0, 100),
          value: k,
        }));
      return interaction.respond(matches).catch(() => {});
    }
    if (focused?.name === 'slot') {
      const q = String(focused.value || '').toLowerCase();
      const matches = Object.keys(EMOJIS)
        .filter(k => k.toLowerCase().includes(q))
        .slice(0, 25)
        .map(k => ({ name: k, value: k }));
      return interaction.respond(matches).catch(() => {});
    }
    if (interaction.commandName === 'setup' && focused?.name === 'section') {
      const q = String(focused.value || '').toLowerCase();
      const matches = VIEW_CATEGORIES
        .filter(c => c.id.includes(q) || c.label.toLowerCase().includes(q) || c.summary.toLowerCase().includes(q))
        .slice(0, 25)
        .map(c => ({ name: `${c.label} — ${c.summary}`.slice(0, 100), value: c.id }));
      return interaction.respond(matches).catch(() => {});
    }
    if (interaction.commandName === 'giveaway' && (focused?.name === 'template' || focused?.name === 'name') && interaction.guild) {
      const q = String(focused.value || '').toLowerCase();
      const templates = DB.getGiveawayTemplates(interaction.guild.id);
      const matches = templates
        .filter(t => String(t.name || '').toLowerCase().includes(q) || String(t.config?.prize || '').toLowerCase().includes(q))
        .slice(0, 25)
        .map(t => ({
          name: `${t.name} — ${t.config?.prize || 'Prize'} (${t.config?.winners_count || 1}w, ${fmtDuration(t.config?.duration_ms || 3600_000)})`.slice(0, 100),
          value: String(t.name).slice(0, 100),
        }));
      return interaction.respond(matches).catch(() => {});
    }
    return;
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId?.startsWith('tpl:modal:')) {
      return handleTemplateModalSubmit(interaction);
    }
    if (interaction.customId?.startsWith('rem:modal:')) {
      return handleReminderModalSubmit(interaction);
    }
    if (interaction.customId?.startsWith('oc:modal:')) {
      return handleOwoCustomModalSubmit(interaction);
    }
    if (interaction.customId?.startsWith('prv:')) {
      return handlePrivateInteraction(client, interaction);
    }
    if (interaction.customId?.startsWith('mod_app:')) {
      return handleModAppealInteraction(client, interaction);
    }
    if (interaction.customId?.startsWith('gwy:')) {
      return handleGiveawayInteraction(interaction);
    }
    return;
  }

  if (interaction.isAnySelectMenu?.()) {
    if (interaction.customId?.startsWith('gwy:')) {
      return handleGiveawayInteraction(interaction);
    }
    return;
  }

  if (interaction.isButton()) {
    if (interaction.customId.startsWith('gwy:')) {
      return handleGiveawayInteraction(interaction);
    }
    if (interaction.customId.startsWith('modact:toggle:')) {
      return handleStaffActionToggleButton(interaction);
    }
    if (interaction.customId === 'p_364463715065532423') {
      return handleWelcomeQuickPingButton(interaction);
    }
    if (interaction.customId.startsWith('sr_ping_') || interaction.customId.startsWith('sr_excl_')) {
      return handleSelfRoleButton(interaction);
    }
    if (interaction.customId.startsWith('donate_me:')) {
      return handleDonationMeInteraction(interaction);
    }
    if (interaction.customId.startsWith('mail_pc:') || interaction.customId.startsWith('mail_econ:')) {
      return handleMailInteraction(interaction);
    }
    if (interaction.customId.startsWith('pc_pay:')) {
      return handlePcPayoutInteraction(interaction);
    }
    if (interaction.customId.startsWith('econ:')) {
      return handleEconomyButtonInteraction(interaction);
    }
    if (interaction.customId.startsWith('econpanel:')) {
      return handleEconPanelButton(interaction);
    }
    if (interaction.customId.startsWith('rem:toggle:')) {
      return handleReminderToggleButton(interaction);
    }
    if (interaction.customId.startsWith('oc:')) {
      return handleOwoCustomButton(interaction);
    }
    if (interaction.customId.startsWith('prv:')) {
      return handlePrivateInteraction(client, interaction);
    }
    if (interaction.customId.startsWith('mod_app:')) {
      return handleModAppealInteraction(client, interaction);
    }
    if (interaction.customId.startsWith('msgscan:')) {
      return handleMessageScanButton(interaction);
    }
    if (interaction.customId.startsWith('prof:')) {
      return handleProfileButtonInteraction(interaction);
    }
    if (interaction.customId.startsWith('mg:')) {
      return handleMinigameButton(interaction);
    }
    if (interaction.customId.startsWith('huntpanel:')) {
      return handleHuntPanelButton(interaction);
    }
    if (interaction.customId.startsWith('bumppanel:')) {
      return handleBumpPanelButton(interaction);
    }
    if (interaction.customId.startsWith('grinderpanel:')) {
      return handleGrinderPanelButton(interaction);
    }
  }

  if (!interaction.isChatInputCommand() || !interaction.guild) return;

  const cmd = interaction.commandName;
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);

  if (cmd === 'mail') {
    return sendMailBox(interaction, interaction.user.id);
  }

  if (cmd === 'wallet') {
    const targetUser = interaction.options.getUser('user') || interaction.user;
    if (targetUser.id !== interaction.user.id && !isAuthorized(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice('❌ Only staff or admins can inspect another member\'s wallet.'), { ephemeral: true });
    }
    return replyV2(
      interaction,
      buildWalletComponents(interaction.guild, targetUser, cfg, { readOnly: targetUser.id !== interaction.user.id }),
      { allowedMentions: { parse: [] }, guildId: gid }
    );
  }

  if (cmd === 'earn') {
    return replyV2(interaction, buildEarnComponents(interaction.guild, interaction.member || interaction.user, cfg), {
      allowedMentions: { parse: [] },
      guildId: gid,
    });
  }

  if (cmd === 'give') {
    const targetUser = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount', true);
    return handleGiveCoins(interaction, interaction.user, targetUser, amount);
  }

  if (cmd === 'gift') {
    const targetUser = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount', true);
    const note = interaction.options.getString('message') || '';
    return handleGiftCoins(interaction, interaction.user, targetUser, amount, note);
  }

  if (cmd === 'economy') {
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'next-drop') {
      if (!isAuthorized(interaction.member, cfg)) {
        return replyV2(interaction, v2Notice('❌ Only staff or admins can check the next free drop timer.'), { ephemeral: true });
      }
      const econCfg = getEconConfig(gid);
      const dropState = DB.getEconDropState(gid);
      const nextAt = dropState?.next_drop_at;
      const msg = !econCfg.drop_enabled
        ? '⏸️ Free drops are currently **disabled**.'
        : !econCfg.drop_channel_id
          ? '⚠️ No drop channel is configured yet (`/economy setup`).'
          : !nextAt
            ? '⚠️ No drop is scheduled yet (try toggling `/economy drop-config` or `/economy spawn`).'
            : `⏱️ Next free drop in <#${econCfg.drop_channel_id}> is **<t:${Math.floor(nextAt / 1000)}:R>** at **<t:${Math.floor(nextAt / 1000)}:T>** *(range ${econCfg.min_interval_min}m–${econCfg.max_interval_min}m)*.`;
      return replyV2(interaction, v2Notice(msg), { ephemeral: true, guildId: gid });
    }

    if (sub === 'spawn') {
      if (!isAuthorized(interaction.member, cfg)) {
        return replyV2(interaction, v2Notice('❌ Only staff or admins can spawn a free drop.'), { ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const rarityOverride = interaction.options.getString('rarity') || null;
      const res = await spawnFreeDrop(interaction.guild, {
        forced: true,
        rarityOverride,
        byUserId: interaction.user.id,
      });
      if (!res.ok) {
        return replyV2(interaction, v2Notice(`❌ ${res.error}`, COLOR_DANGER), { ephemeral: true, guildId: gid });
      }
      const meta = ECON_RARITY_META[res.rarity];
      const nextStr = res.nextAt ? ` Next random drop: <t:${Math.floor(res.nextAt / 1000)}:R> (<t:${Math.floor(res.nextAt / 1000)}:T>).` : '';
      return replyV2(
        interaction,
        v2Notice(`✅ Spawned a **${meta.label}** drop (**${fmt(res.reward)}** Dike Coins) in <#${res.channelId}>!${nextStr}`, COLOR_SUCCESS),
        { ephemeral: true, guildId: gid }
      );
    }

    if (sub === 'send-all') {
      if (!isOwner(interaction.user.id)) {
        return replyV2(interaction, v2Notice('❌ Only the Bot Owner can send Dike Coins to everyone.', COLOR_DANGER), { ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const amount = interaction.options.getInteger('amount', true);
      const delivery = interaction.options.getString('delivery') || 'direct';
      const econCfg = getEconConfig(gid);
      const title = interaction.options.getString('title') || 'Owner Economy Gift';
      const customMsg = interaction.options.getString('message')
        || `A server-wide gift from the Bot Owner! Check ${econCfg.panel_channel_id ? `<#${econCfg.panel_channel_id}>` : 'the Economy panel'} & \`/wallet\`.`;

      await interaction.guild.members.fetch().catch(() => {});
      const targets = [...interaction.guild.members.cache.values()].filter(m => !m.user?.bot);

      if (delivery === 'mail') {
        const created = DB.addEconMailsBatch(targets.map(m => ({
          guildId: gid,
          userId: m.id,
          amount,
          title,
          message: customMsg,
          panelChannelId: econCfg.panel_channel_id,
          fromId: interaction.user.id,
        })));
        return replyV2(
          interaction,
          v2Notice(`✅ Sent **${fmt(amount)}** Dike Coin mail to **${fmt(created.length)}** members (claimable via \`-mail\` / \`/mail\`).`, COLOR_SUCCESS),
          { ephemeral: true, guildId: gid }
        );
      }

      for (const m of targets) {
        creditCoins(gid, m.id, amount, {
          sourceKey: 'owner_gift',
          kind: 'owner_broadcast',
          peerId: interaction.user.id,
          note: title,
          countLifetime: true,
        });
      }
      return replyV2(
        interaction,
        v2Notice(`✅ Credited **+${fmt(amount)}** Dike Coins directly to **${fmt(targets.length)}** members' wallets!`, COLOR_SUCCESS),
        { ephemeral: true, guildId: gid }
      );
    }

    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the server owner can manage the economy configuration & mails.'), { ephemeral: true });
    }

    if (sub === 'view') {
      return replyV2(interaction, buildEconomyConfigView(interaction.guild, cfg), {
        ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
      });
    }

    if (sub === 'setup') {
      const dropCh = interaction.options.getChannel('drop-channel');
      const dropRole = interaction.options.getRole('drop-role');
      const panelCh = interaction.options.getChannel('panel-channel');
      const patch = {};
      if (dropCh) patch.drop_channel_id = dropCh.id;
      if (dropRole) patch.drop_role_id = dropRole.id;
      if (panelCh) patch.panel_channel_id = panelCh.id;

      if (!Object.keys(patch).length) {
        return replyV2(interaction, buildEconomyConfigView(interaction.guild, cfg), {
          ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
        });
      }

      const updated = saveEconConfig(gid, patch);
      if (dropCh && updated.drop_enabled) {
        scheduleNextDrop(interaction.guild);
      }
      await postOrRefreshStaticPanel(interaction.guild, 'economy').catch(() => {});
      return replyV2(interaction, buildEconomyConfigView(interaction.guild), {
        ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
      });
    }

    if (sub === 'drop-config') {
      const enabled = interaction.options.getBoolean('enabled');
      const minM = interaction.options.getInteger('min-minutes');
      const maxM = interaction.options.getInteger('max-minutes');
      const cur = getEconConfig(gid);

      const nextMin = minM !== null ? minM : cur.min_interval_min;
      const nextMax = maxM !== null ? maxM : cur.max_interval_min;
      if (nextMax < nextMin) {
        return replyV2(interaction, v2Notice(`❌ Maximum interval (**${nextMax}m**) cannot be less than minimum (**${nextMin}m**).`, COLOR_DANGER), {
          ephemeral: true, guildId: gid,
        });
      }

      const patch = { min_interval_min: nextMin, max_interval_min: nextMax };
      if (enabled !== null) patch.drop_enabled = enabled;
      const updated = saveEconConfig(gid, patch);
      scheduleNextDrop(interaction.guild);
      await postOrRefreshStaticPanel(interaction.guild, 'economy').catch(() => {});

      return replyV2(
        interaction,
        v2Notice(`✅ Updated free drops: **${updated.drop_enabled ? 'Enabled' : 'Disabled'}** · Range **${updated.min_interval_min}m – ${updated.max_interval_min}m** (applied immediately).`, COLOR_SUCCESS),
        { ephemeral: true, guildId: gid }
      );
    }

    if (sub === 'drop-ignore') {
      const action = interaction.options.getString('action', true);
      const targetUser = interaction.options.getUser('user');
      const cur = getEconConfig(gid);
      const current = cur.ignored_drop_users || [];

      if (action === 'list') {
        const listStr = current.length ? current.map(id => `<@${id}> (\`${id}\`)`).join('\n') : '*No users are currently ignored on Free Drops.*';
        return replyV2(interaction, v2Notice(`🔇 **Ignored Free Drop Claimers (${current.length})**\n${listStr}`), {
          ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
        });
      }
      if (action === 'clear') {
        saveEconConfig(gid, { ignored_drop_users: [] });
        return replyV2(interaction, v2Notice(`✅ Cleared all **${current.length}** ignored Free Drop claimers.`, COLOR_SUCCESS), {
          ephemeral: true, guildId: gid,
        });
      }
      if (!targetUser) {
        return replyV2(interaction, v2Notice('❌ Please provide a `user` for add/remove.', COLOR_DANGER), { ephemeral: true, guildId: gid });
      }
      if (action === 'add') {
        if (current.includes(targetUser.id)) {
          return replyV2(interaction, v2Notice(`⚠️ <@${targetUser.id}> is already ignored on Free Drops.`, COLOR_WARNING), {
            ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
          });
        }
        saveEconConfig(gid, { ignored_drop_users: [...current, targetUser.id] });
        return replyV2(interaction, v2Notice(`🔇 Added <@${targetUser.id}> to the Free Drop ignore list. Their drop claim clicks will now do nothing.`, COLOR_SUCCESS), {
          ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
        });
      }
      if (action === 'remove') {
        if (!current.includes(targetUser.id)) {
          return replyV2(interaction, v2Notice(`⚠️ <@${targetUser.id}> is not on the Free Drop ignore list.`, COLOR_WARNING), {
            ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
          });
        }
        saveEconConfig(gid, { ignored_drop_users: current.filter(id => id !== targetUser.id) });
        return replyV2(interaction, v2Notice(`✅ Removed <@${targetUser.id}> from the Free Drop ignore list.`, COLOR_SUCCESS), {
          ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
        });
      }
    }

    if (sub === 'set-coins') {
      const targetUser = interaction.options.getUser('user', true);
      if (targetUser.bot) {
        return replyV2(interaction, v2Notice('❌ Cannot modify a bot\'s Dike Coins.', COLOR_DANGER), { ephemeral: true, guildId: gid });
      }
      const amount = interaction.options.getInteger('amount', true);
      const reason = interaction.options.getString('reason') || '';
      const res = setCoins(gid, targetUser.id, amount, { actorId: interaction.user.id, note: reason });
      return replyV2(
        interaction,
        v2Notice(`✅ Set <@${targetUser.id}>'s Dike Coins from **${fmt(res.previous)}** to **${fmt(res.balance)}**.`, COLOR_SUCCESS),
        { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid }
      );
    }

    if (sub === 'wipe-coins') {
      const targetUser = interaction.options.getUser('user', true);
      if (targetUser.bot) {
        return replyV2(interaction, v2Notice('❌ Cannot wipe a bot\'s Dike Coins.', COLOR_DANGER), { ephemeral: true, guildId: gid });
      }
      const resetStats = interaction.options.getBoolean('reset_stats') || false;
      const reason = interaction.options.getString('reason') || '';
      const res = wipeCoins(gid, targetUser.id, { actorId: interaction.user.id, resetStats, note: reason });
      return replyV2(
        interaction,
        v2Notice(
          `🧹 Wiped <@${targetUser.id}>'s balance (was **${fmt(res.previous)}** → **0** Dike Coins)` +
          `${resetStats ? ' and reset lifetime/drop/daily counters' : ''}.`,
          COLOR_SUCCESS
        ),
        { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid }
      );
    }

    if (sub === 'trading') {
      const enabled = interaction.options.getBoolean('enabled', true);
      saveEconConfig(gid, { transfers_enabled: enabled });
      await postOrRefreshStaticPanel(interaction.guild, 'economy').catch(() => {});
      return replyV2(
        interaction,
        v2Notice(
          enabled
            ? '✅ **Dike Coin Trading & Gifting Enabled** — players can now transfer (`/give`) and gift (`/gift`) coins among themselves.'
            : '🔒 **Dike Coin Trading & Gifting Disabled** — players can no longer trade or gift coins among themselves *(staff can still use `/gift` and `-gift`)*.',
          enabled ? COLOR_SUCCESS : COLOR_WARNING
        ),
        { ephemeral: true, guildId: gid }
      );
    }

    if (sub === 'source') {
      const srcKey = interaction.options.getString('source', true);
      const reward = interaction.options.getInteger('reward');
      const enabled = interaction.options.getBoolean('enabled');
      const cur = getEconConfig(gid);
      const existing = cur.sources[srcKey];
      if (!existing) {
        return replyV2(interaction, v2Notice('❌ Unknown source.', COLOR_DANGER), { ephemeral: true });
      }
      const nextSrc = {
        reward: reward !== null ? reward : existing.reward,
        enabled: enabled !== null ? enabled : existing.enabled,
      };
      saveEconConfig(gid, { sources: { [srcKey]: nextSrc } });
      await postOrRefreshStaticPanel(interaction.guild, 'economy').catch(() => {});

      return replyV2(
        interaction,
        v2Notice(`✅ Updated **${existing.label}** (\`${srcKey}\`): **${fmt(nextSrc.reward)}** Dike Coins · **${nextSrc.enabled ? 'Enabled' : 'Disabled'}**.`, COLOR_SUCCESS),
        { ephemeral: true, guildId: gid }
      );
    }

    if (sub === 'rarities') {
      const vals = {};
      let sum = 0;
      for (const rKey of ECON_RARITY_ORDER) {
        const v = Number(interaction.options.getNumber(rKey, true));
        vals[rKey] = v;
        sum += v;
      }
      if (Math.abs(sum - 100) > 0.001) {
        return replyV2(
          interaction,
          v2Notice(`❌ Rarity probabilities must add up to **100%** (current sum: **${Number(sum.toFixed(4))}%**). No changes were saved.`, COLOR_DANGER),
          { ephemeral: true, guildId: gid }
        );
      }
      saveEconConfig(gid, { rarities: vals });
      await postOrRefreshStaticPanel(interaction.guild, 'economy').catch(() => {});
      return replyV2(interaction, buildEconomyConfigView(interaction.guild), {
        ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
      });
    }

    if (sub === 'mail-user') {
      const targetUser = interaction.options.getUser('user', true);
      if (targetUser.bot) {
        return replyV2(interaction, v2Notice('❌ Cannot send Coin Mail to a bot.', COLOR_DANGER), { ephemeral: true });
      }
      const amount = interaction.options.getInteger('amount', true);
      const message = interaction.options.getString('message', true);
      const title = interaction.options.getString('title') || 'Dike Economy Mail';
      const econCfg = getEconConfig(gid);
      DB.addEconMail({
        guildId: gid,
        userId: targetUser.id,
        amount,
        title,
        message,
        panelChannelId: econCfg.panel_channel_id,
        fromId: interaction.user.id,
      });
      return replyV2(
        interaction,
        v2Notice(`✅ Sent readable **${fmt(amount)}** Dike Coin mail to <@${targetUser.id}>! They can view & claim it anytime with \`-mail\` or \`/mail\`.`, COLOR_SUCCESS),
        { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid }
      );
    }

    if (sub === 'mail-role') {
      await interaction.deferReply({ ephemeral: true });
      const role = interaction.options.getRole('role', true);
      const amount = interaction.options.getInteger('amount', true);
      const message = interaction.options.getString('message', true);
      const title = interaction.options.getString('title') || `Mail for ${role.name}`;
      const econCfg = getEconConfig(gid);

      await interaction.guild.members.fetch().catch(() => {});
      const targets = [...role.members.values()].filter(m => !m.user?.bot);
      if (!targets.length) {
        return replyV2(interaction, v2Notice(`⚠️ No human members currently hold <@&${role.id}>.`, COLOR_WARNING), {
          ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
        });
      }
      const created = DB.addEconMailsBatch(targets.map(m => ({
        guildId: gid,
        userId: m.id,
        amount,
        title,
        message,
        panelChannelId: econCfg.panel_channel_id,
        fromId: interaction.user.id,
      })));
      return replyV2(
        interaction,
        v2Notice(`✅ Sent **${fmt(amount)}** Dike Coin mail to **${fmt(created.length)}** members holding <@&${role.id}> (claimable via \`-mail\` / \`/mail\`).`, COLOR_SUCCESS),
        { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid }
      );
    }

    if (sub === 'mail-daily50') {
      await interaction.deferReply({ ephemeral: true });
      const yKey = getYesterdayKeyPT();
      const batchKey = `daily50_gratitude_${yKey}`;
      if (DB.hasEconMailBatch(gid, batchKey)) {
        return replyV2(
          interaction,
          v2Notice(`⚠️ Yesterday's (**${yKey}**) Daily 50 gratitude mail was already sent to prevent duplicates.`, COLOR_WARNING),
          { ephemeral: true, guildId: gid }
        );
      }

      const amount = interaction.options.getInteger('amount') ?? 5;
      const title = interaction.options.getString('title') || 'Welcome to the Dike Coin Economy!';
      const message = interaction.options.getString('message') || buildDefaultGratitudeMessage(gid);
      const econCfg = getEconConfig(gid);

      await interaction.guild.members.fetch().catch(() => {});
      const yCounts = DB.getAllGuildOwoCountsForKeys(gid, [yKey]);
      const targets = [];
      for (const [uid, count] of yCounts.entries()) {
        if (count < 50) continue;
        const member = interaction.guild.members.cache.get(uid);
        if (member && !member.user?.bot) targets.push(uid);
      }

      if (!targets.length) {
        return replyV2(
          interaction,
          v2Notice(`⚠️ No members reached 50+ OwOs yesterday (**${yKey}**). You can test or send directly with \`/economy mail-user\` or \`/economy mail-role\`.`, COLOR_WARNING),
          { ephemeral: true, guildId: gid }
        );
      }

      const created = DB.addEconMailsBatch(targets.map(uid => ({
        guildId: gid,
        userId: uid,
        amount,
        title,
        message,
        panelChannelId: econCfg.panel_channel_id,
        fromId: interaction.user.id,
        batchKey,
      })));

      return replyV2(
        interaction,
        v2Notice(`✅ Sent **${fmt(amount)}** Dike Coin gratitude mail to **${fmt(created.length)}** members who reached Daily 50 OwO yesterday (**${yKey}**)! Claimable anytime in \`-mail\` / \`/mail\`.`, COLOR_SUCCESS),
        { ephemeral: true, guildId: gid }
      );
    }
  }

  if (cmd === 'profile') {
    // Personal profile only — never allow viewing another member's profile
    return sendProfileCard(interaction, interaction.user, interaction.member);
  }

  if (cmd === 'minigame') {
    return handleMinigameSlash(interaction);
  }

  if (cmd === 'spending') {
    if (!hasCommandAccess(interaction.member, cfg, 'spending')) {
      return replyV2(interaction, v2Notice('❌ Only staff, admins, or authorized roles can view total server spending.'), { ephemeral: true });
    }
    return sendServerSpendingCard(interaction);
  }

  if (cmd === 'reaction-role') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the server owner can configure reaction roles.'), { ephemeral: true });
    }
    return handleReactionRoleSlash(interaction);
  }

  if (cmd === 'panel') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the server owner can post or refresh server panels.'), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);
    await interaction.deferReply({ ephemeral: true });

    if (sub === 'donation-perks') {
      const ch = interaction.options.getChannel('channel');
      const tierRole = interaction.options.getRole('tier');
      const rawAmount = interaction.options.getString('amount');
      const description = interaction.options.getString('description');
      const channelTime = interaction.options.getString('channel_time');
      const roleTime = interaction.options.getString('role_time');
      const removeFlag = interaction.options.getBoolean('remove') ?? false;
      const seedDefaults = interaction.options.getBoolean('seed_defaults') ?? false;

      const hasTierEdit = Boolean(
        tierRole || rawAmount !== null || description !== null || channelTime !== null || roleTime !== null || removeFlag
      );

      if (seedDefaults) {
        const seeded = ensureDefaultDonationTiers(interaction.guild, { force: true });
        await syncAllDonorsToCurrentTiers(interaction.guild);
        await refreshDonationPanelsNow(interaction.guild);
        if (!ch && !hasTierEdit) {
          return replyV2(interaction, v2Notice(
            `✅ Seeded **${seeded.length}** standard Donation Perks tiers, synced donor roles & private rewards, and refreshed the panel.`
          ), { ephemeral: true });
        }
      }

      const logLines = [];
      if (hasTierEdit) {
        if (!tierRole) {
          return replyV2(interaction, v2Notice('❌ Select a `tier` role to customize its amount, description, or channel/role times.'), { ephemeral: true });
        }
        let parsedThreshold = null;
        if (rawAmount !== null) {
          parsedThreshold = parseAmount(rawAmount.replace(/,/g, ''));
          if (!parsedThreshold || parsedThreshold <= 0) {
            return replyV2(interaction, v2Notice('❌ Invalid `amount`. Examples: `100k`, `2.5m`, `50m`.'), { ephemeral: true });
          }
        }
        try {
          const res = await upsertDonationTier({
            guild: interaction.guild,
            role: tierRole,
            threshold: parsedThreshold,
            description: description !== null ? description : undefined,
            channelTime: channelTime !== null ? channelTime : undefined,
            roleTime: roleTime !== null ? roleTime : undefined,
            remove: removeFlag,
          });
          if (res.removed) {
            logLines.push(
              `✅ Removed donor tier <@&${tierRole.id}>`,
              `• Stripped role from **${res.strippedCount}** member(s) · Adjusted **${res.syncedHolders}** private reward holder(s)`
            );
          } else {
            logLines.push(
              `✅ Updated <@&${tierRole.id}> (**${formatCompactCowoncy(res.tier.threshold)}** cowoncy)`,
              `• Channel Time: **${hasPrivateTime(res.channelMs) ? formatPrivateDuration(res.channelMs) : 'None'}** · Role Time: **${hasPrivateTime(res.roleMs) ? formatPrivateDuration(res.roleMs) : 'None'}**`,
              ...(res.tier.description ? [`• Description: *${res.tier.description}*`] : []),
              `• Real-time sync: **${res.donorSync.granted}** granted, **${res.donorSync.removed}** removed, **${res.syncedHolders}** reward holder(s) updated`
            );
          }
        } catch (err) {
          return replyV2(interaction, v2Notice(`❌ ${err.message}`), { ephemeral: true });
        }
      } else {
        ensureDefaultDonationTiers(interaction.guild);
      }

      if (ch || !hasTierEdit) {
        const targetCh = ch || interaction.channel;
        if (!targetCh?.isTextBased?.()) {
          return replyV2(interaction, v2Notice('❌ Select a valid text channel.'), { ephemeral: true });
        }
        const postRes = await postOrRefreshStaticPanel(interaction.guild, 'donationperks', targetCh);
        if (postRes.action !== 'posted') {
          return replyV2(interaction, v2Notice('❌ Failed to post **Donation Perks** panel (check bot permissions).'), { ephemeral: true });
        }
        logLines.push(`✅ Posted **Donation Perks** panel in <#${targetCh.id}>.`);
      } else {
        const panelChId = DB.getConfig(gid)?.panel_donationperks_channel_id;
        logLines.push(
          panelChId
            ? `• Live panel in <#${panelChId}> refreshed automatically.`
            : '• Tip: run `/panel donation-perks channel:#donator-perks` when ready to post the panel.'
        );
      }

      return replyV2(interaction, v2Notice(logLines.join('\n')), {
        ephemeral: true,
        allowedMentions: { parse: [] },
        guildId: gid,
      });
    }

    const STATIC_PANEL_SUBS = {
      roadmap: { type: 'roadmap', label: 'OwO Town Roadmap' },
      'role-info': { type: 'roleinfo', label: 'Server Roles Info' },
      rules: { type: 'rules', label: 'Server Rules' },
      'hunt-event': { type: 'hunt', label: 'Weekly Hunt Event' },
      'monthly-event': { type: 'monthly', label: 'Monthly Special Event' },
      'bump-event': { type: 'bump', label: 'Bump Rewards' },
      'grinder-event': { type: 'grinder', label: 'OwO Grinders Event' },
      economy: { type: 'economy', label: 'Dike Coin Economy' },
    };

    if (STATIC_PANEL_SUBS[sub]) {
      const ch = interaction.options.getChannel('channel') || interaction.channel;
      if (!ch?.isTextBased?.()) {
        return replyV2(interaction, v2Notice('❌ Select a valid text channel.'), { ephemeral: true });
      }
      const spec = STATIC_PANEL_SUBS[sub];
      const res = await postOrRefreshStaticPanel(interaction.guild, spec.type, ch);
      if (res.action !== 'posted') {
        return replyV2(interaction, v2Notice('❌ Failed to post panel in that channel (check bot permissions).'), { ephemeral: true });
      }
      return replyV2(interaction, v2Notice(`✅ Posted **${spec.label}** panel in <#${ch.id}>.`), { ephemeral: true });
    }

    if (sub === 'booster-perks') {
      const ch = interaction.options.getChannel('channel') || interaction.channel;
      if (!ch?.isTextBased?.()) {
        return replyV2(interaction, v2Notice('❌ Select a valid text channel.'), { ephemeral: true });
      }
      try {
        await postBoosterPerksMessage(interaction.guild, ch);
        return replyV2(interaction, v2Notice(`✅ Posted **Boost Benefits** panel in <#${ch.id}> and linked it in booster cards.`), { ephemeral: true });
      } catch (err) {
        return replyV2(interaction, v2Notice(`❌ ${err.message}`), { ephemeral: true });
      }
    }

    if (sub === 'self-roles') {
      const ch = interaction.options.getChannel('channel') || interaction.channel;
      if (!ch?.isTextBased?.()) {
        return replyV2(interaction, v2Notice('❌ Select a valid text channel.'), { ephemeral: true });
      }
      const res = await postOrRefreshSelfRoles(interaction.guild, ch);
      return replyV2(interaction, v2Notice(`✅ Posted **Self-Roles** panel in <#${res.channelId}>.`), { ephemeral: true });
    }

    if (sub === 'server-stats') {
      const ch = interaction.options.getChannel('channel') || interaction.channel;
      if (!ch?.isTextBased?.()) {
        return replyV2(interaction, v2Notice('❌ Select a valid text channel.'), { ephemeral: true });
      }
      const msg = await postOrRefreshServerStats(interaction.guild, ch.id);
      if (!msg) {
        return replyV2(interaction, v2Notice('❌ Failed to post Server Stats panel (check bot permissions).'), { ephemeral: true });
      }
      return replyV2(interaction, v2Notice(`✅ Posted live **Server Stats** panel in <#${ch.id}>.`), { ephemeral: true });
    }

    if (sub === 'refresh') {
      const target = interaction.options.getString('target') || 'all';
      if (target === 'all') {
        const res = await refreshAllPanelsDetailed(interaction.client, interaction.guild);
        const lines = [];
        if (res.updated.length) {
          lines.push(`✅ Refreshed **${res.updated.length}** panel(s) in-place with zero pings:\n• ${res.updated.join(', ')}`);
        } else {
          lines.push('ℹ️ No posted panels found to refresh yet.');
        }
        if (res.missing.length) {
          lines.push(`\n⚠️ **Deleted/Missing messages** (${res.missing.length}): ${res.missing.join(', ')} *(re-post via \`/panel\`)*`);
        }
        if (res.failed.length) {
          lines.push(`\n❌ **Failed**: ${res.failed.join(', ')}`);
        }
        return replyV2(interaction, v2Notice(lines.join(''), res.updated.length ? COLOR_SUCCESS : COLOR_WARNING), { ephemeral: true });
      }

      const refreshed = [];
      for (const [subKey, panelType, label] of [
        ['roadmap', 'roadmap', 'Roadmap'],
        ['role-info', 'roleinfo', 'Role Info'],
        ['donation-perks', 'donationperks', 'Donation Perks'],
        ['rules', 'rules', 'Rules'],
        ['hunt-event', 'hunt', 'Hunt Event'],
        ['monthly-event', 'monthly', 'Monthly Event'],
        ['bump-event', 'bump', 'Bump Event'],
        ['grinder-event', 'grinder', 'Grinder Event'],
        ['economy', 'economy', 'Economy'],
      ]) {
        if (target === subKey) {
          const r = await postOrRefreshStaticPanel(interaction.guild, panelType);
          if (r.action === 'updated') refreshed.push(label);
        }
      }
      if (target === 'booster-perks') {
        if (await refreshBoosterPerksMessage(interaction.guild)) refreshed.push('Booster Perks');
      }
      if (target === 'self-roles') {
        const r = await postOrRefreshSelfRoles(interaction.guild);
        if (r.action === 'updated') refreshed.push('Self-Roles');
      }
      if (target === 'server-stats') {
        const cfgNow = DB.getConfig(gid);
        if (cfgNow?.server_stats_channel_id && cfgNow?.server_stats_message_id) {
          const m = await postOrRefreshServerStats(interaction.guild, cfgNow.server_stats_channel_id);
          if (m) refreshed.push('Server Stats');
        }
      }
      if (target === 'donation-lb') {
        const cfgNow = DB.getConfig(gid);
        if (cfgNow?.donation_lb_message_id && (cfgNow?.donation_lb_channel_id || cfgNow?.donation_channel_id)) {
          const m = await updateDonationLeaderboard(interaction.client, interaction.guild);
          if (m) refreshed.push('Donation LB');
        }
      }
      if (target === 'bump-lb') {
        const cfgNow = DB.getConfig(gid);
        if (cfgNow?.bump_board_channel_id && cfgNow?.bump_board_message_id) {
          await postBumpLeaderboard(interaction.guild, cfgNow, 'weekly');
          refreshed.push('Bump LB');
        }
      }
      if (target === 'lottery') {
        const cfgNow = DB.getConfig(gid);
        if (cfgNow?.lottery_board_channel_id && cfgNow?.lottery_board_message_id) {
          await refreshLotteryBoard(interaction.guild, cfgNow, { editInPlace: true });
          refreshed.push('Lottery Board');
        }
      }
      return replyV2(interaction, v2Notice(
        refreshed.length
          ? `✅ Refreshed **${refreshed.join(', ')}** in place with zero pings.`
          : 'ℹ️ That panel is not currently posted (or its message was deleted).'
      ), { ephemeral: true });
    }
  }

  if (cmd === 'level') {
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'view') {
      const targetUser = interaction.options.getUser('user') || interaction.user;
      const targetMember = targetUser.id === interaction.user.id
        ? interaction.member
        : await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      return handleLevelCardReply(interaction, targetUser, targetMember);
    }
    if (sub === 'leaderboard') {
      return handleLevelLeaderboardReply(interaction);
    }
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the server owner can configure leveling.'), { ephemeral: true });
    }
    if (sub === 'channel') {
      const disable = interaction.options.getBoolean('disable');
      const ch = interaction.options.getChannel('channel');
      if (disable) {
        DB.setConfigField(gid, 'level_channel_id', undefined);
        return replyV2(interaction, v2Notice('✅ Level-up announcements disabled.'), { ephemeral: true });
      }
      if (!ch) return replyV2(interaction, v2Notice('❌ Pick a `channel` or set `disable: True`.'), { ephemeral: true });
      DB.setConfigField(gid, 'level_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Level-up announcements will be posted in <#${ch.id}>.`), { ephemeral: true });
    }
    if (sub === 'config') {
      const cd = interaction.options.getInteger('cooldown');
      const ignoreCmds = interaction.options.getBoolean('ignore_commands');
      const enabled = interaction.options.getBoolean('enabled');
      const level5Role = interaction.options.getRole('level5_role');
      const clearLevel5Role = interaction.options.getBoolean('clear_level5_role');
      const doSync = interaction.options.getBoolean('sync');
      const notes = [];

      if (cd !== null) {
        DB.setConfigField(gid, 'level_cooldown_ms', cd * 1000);
        notes.push(`• **Cooldown** ⋮ \`${cd}s\``);
      }
      if (ignoreCmds !== null) {
        DB.setConfigField(gid, 'level_ignore_commands', ignoreCmds);
        notes.push(`• **Ignore Prefix Commands** ⋮ ${ignoreCmds ? 'Yes' : 'No'}`);
      }
      if (enabled !== null) {
        DB.setConfigField(gid, 'level_enabled', enabled);
        notes.push(`• **Live Leveling** ⋮ ${enabled ? 'Enabled' : 'Paused'}`);
      }
      if (clearLevel5Role) {
        DB.setConfigField(gid, 'level5_role_id', undefined);
        notes.push('• **Level 5 Role** ⋮ *Cleared*');
      } else if (level5Role) {
        if (level5Role.id === gid || level5Role.managed) {
          return replyV2(interaction, v2Notice('❌ Choose a regular assignable role for the Level 5 reward.'), { ephemeral: true });
        }
        DB.setConfigField(gid, 'level5_role_id', level5Role.id);
        const granted = await backfillLevel5Role(interaction.guild);
        notes.push(`• **Level 5 Role** ⋮ <@&${level5Role.id}>${granted ? ` *(silently granted to ${granted} existing Lv.5+ member${granted === 1 ? '' : 's'})*` : ''}`);
      }
      if (doSync) {
        const res = syncGuildLevelsFromMessageStats(gid);
        const granted = await backfillLevel5Role(interaction.guild);
        notes.push(`• **Synced Historical Stats** ⋮ **${fmt(res.syncedUsers)}** members (**${fmt(res.updatedCount)}** updated${granted ? `, **${granted}** received Level 5 role` : ''})`);
      }

      const freshCfg = DB.getConfig(gid);
      if (!notes.length) {
        const curCd = Math.round((typeof freshCfg?.level_cooldown_ms === 'number' ? freshCfg.level_cooldown_ms : DEFAULT_LEVEL_COOLDOWN_MS) / 1000);
        notes.push(
          `• **Status** ⋮ ${freshCfg?.level_enabled === false ? 'Paused' : 'Active'}`,
          `• **Announcements** ⋮ ${freshCfg?.level_channel_id ? `<#${freshCfg.level_channel_id}>` : '*Disabled*'}`,
          `• **Level 5 Role** ⋮ ${freshCfg?.level5_role_id ? `<@&${freshCfg.level5_role_id}>` : '*Not set*'}`,
          `• **Cooldown** ⋮ \`${curCd}s\``,
          `• **Ignore Prefix Commands** ⋮ ${freshCfg?.level_ignore_commands ? 'Yes' : 'No'}`
        );
      }
      return replyV2(interaction, v2Panel({
        title: '⚙️ Leveling Configuration',
        body: notes.join('\n'),
        accentColor: COLOR_SUCCESS,
      }), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sub === 'reset') {
      const targetUser = interaction.options.getUser('user', true);
      if (targetUser.bot) {
        return replyV2(interaction, v2Notice('❌ Bots do not have levels to reset.'), { ephemeral: true });
      }
      await resetUserLevel(interaction.guild, targetUser.id);
      return replyV2(
        interaction,
        v2Notice(`✅ Reset <@${targetUser.id}>'s level & XP back to **Level 0 (0 msgs)**.\n-# Their server message counts and OwO stats remain intact.`, COLOR_SUCCESS),
        { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid }
      );
    }
    if (sub === 'ignore') {
      const targetUser = interaction.options.getUser('user');
      if (!targetUser) {
        const list = Array.isArray(cfg?.level_ignored_users) ? cfg.level_ignored_users : [];
        return replyV2(interaction, v2Panel({
          title: '🔕 Level-Ignored Members',
          body: list.length
            ? list.map(id => `• <@${id}>`).join('\n')
            : '*No members are currently excluded from leveling.*',
          footer: `Message counts and OwO stats still count for level-ignored members`,
        }), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
      }
      if (targetUser.bot) {
        return replyV2(interaction, v2Notice('❌ Bots are already excluded from leveling.'), { ephemeral: true });
      }
      const explicitFlag = interaction.options.getBoolean('ignored');
      const resetFlag = interaction.options.getBoolean('reset_level') ?? false;
      const currentlyIgnored = isLevelIgnored(cfg, targetUser.id);
      const nextIgnored = explicitFlag !== null ? explicitFlag : !currentlyIgnored;

      await setUserLevelIgnored(interaction.guild, targetUser.id, nextIgnored, { reset: resetFlag });
      const statusText = nextIgnored
        ? `🔕 <@${targetUser.id}> will now be **completely ignored** for level progression${resetFlag ? ' *(and level reset to 0)*' : ''}. Message counts & other stats will still count normally.`
        : `🔔 <@${targetUser.id}> is no longer ignored for level progression.`;
      return replyV2(interaction, v2Notice(statusText, COLOR_SUCCESS), {
        ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
      });
    }
  }

  if (cmd === 'rem') {
    if (!isOwner(interaction.user.id)) {
      return replyV2(interaction, v2Notice('❌ Experimental custom reminders are restricted exclusively to the Bot Owner.', COLOR_DANGER), { ephemeral: true });
    }
    return replyV2(interaction, buildReminderStatusPanel(interaction.guild, cfg), {
      ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
    });
  }

  if (cmd === 'reminder') {
    if (!isOwner(interaction.user.id)) {
      return replyV2(interaction, v2Notice('❌ Experimental custom reminders are restricted exclusively to the Bot Owner.', COLOR_DANGER), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'status') {
      return replyV2(interaction, buildReminderStatusPanel(interaction.guild, cfg), {
        ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
      });
    }

    if (sub === 'set-json') {
      const type = interaction.options.getString('type', true);
      const file = interaction.options.getAttachment('file');
      if (!file) {
        return showReminderJsonModal(interaction, type);
      }

      await interaction.deferReply({ ephemeral: true });
      let rawText;
      try {
        rawText = await downloadAttachmentText(file.url);
      } catch (err) {
        return replyV2(interaction, v2Notice(`❌ ${err.message}`, COLOR_DANGER), { ephemeral: true });
      }

      const parsed = parseAndSanitizeReminderJson(rawText, gid);
      if (!parsed.ok) {
        return replyV2(interaction, v2Notice(`❌ ${parsed.error}`, COLOR_DANGER), { ephemeral: true });
      }

      saveOwnerReminderTypeConfig(gid, type, {
        custom_json: parsed.spec,
        enabled: true,
      });
      const meta = REMINDER_TYPES[type];
      return replyV2(
        interaction,
        v2Notice(`✅ Imported custom **${parsed.spec.mode.toUpperCase()}** JSON from file for your **${meta.label}** reminder and enabled it!`, COLOR_SUCCESS),
        { ephemeral: true, guildId: gid }
      );
    }

    if (sub === 'config') {
      const targetType = interaction.options.getString('type') || 'all';
      const enabled = interaction.options.getBoolean('enabled');
      const delaySec = interaction.options.getInteger('delay_sec');
      const autoDeleteBool = interaction.options.getBoolean('auto_delete');
      const deleteAfterSec = interaction.options.getInteger('delete_after_sec');
      const clearJson = interaction.options.getBoolean('clear_json');

      const keys = targetType === 'all' ? Object.keys(REMINDER_TYPES) : [targetType];
      const curAll = getOwnerRemindersConfig(gid);
      for (const k of keys) {
        const patch = {};
        if (enabled !== null) patch.enabled = enabled;
        if (delaySec !== null) patch.delay_sec = delaySec;
        if (autoDeleteBool === false) {
          patch.auto_delete_sec = 0;
        } else if (deleteAfterSec !== null) {
          patch.auto_delete_sec = deleteAfterSec;
        } else if (autoDeleteBool === true && !(curAll[k]?.auto_delete_sec > 0)) {
          patch.auto_delete_sec = 5;
        }
        if (clearJson) patch.custom_json = null;
        if (Object.keys(patch).length) {
          saveOwnerReminderTypeConfig(gid, k, patch);
          clearOwnerReminderTimer(gid, k);
        }
      }
      return replyV2(interaction, buildReminderStatusPanel(interaction.guild), {
        ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
      });
    }

    if (sub === 'test') {
      const type = interaction.options.getString('type', true);
      const payload = buildReminderSendPayload(interaction.guild, interaction.user, interaction.channel, type);
      const sent = await interaction.channel.send(payload).catch(() => null);
      if (!sent) {
        return replyV2(interaction, v2Notice('❌ Failed to send reminder preview in this channel (check custom JSON & bot permissions).', COLOR_DANGER), { ephemeral: true });
      }
      return replyV2(interaction, v2Notice(`✅ Sent **${REMINDER_TYPES[type].label}** reminder preview below!`, COLOR_SUCCESS), { ephemeral: true });
    }
  }

  if (cmd === 'owo-custom') {
    if (!isOwner(interaction.user.id)) {
      return replyV2(interaction, v2Notice('❌ Owner OwO Customizer is restricted exclusively to the Bot Owner.', COLOR_DANGER), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'panel') {
      return replyV2(interaction, buildOwoCustomStatusPanel(interaction.guild, cfg), {
        ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
      });
    }

    if (sub === 'upload-json') {
      const variant = interaction.options.getString('variant', true);
      const meta = VARIANT_META[variant] || VARIANT_META.hunt_with_gems;
      const file = interaction.options.getAttachment('file');
      if (!file) {
        return showOwoCustomJsonModal(interaction, variant);
      }

      await interaction.deferReply({ ephemeral: true });
      let rawText;
      try {
        rawText = await downloadAttachmentText(file.url);
      } catch (err) {
        return replyV2(interaction, v2Notice(`❌ ${err.message}`, COLOR_DANGER), { ephemeral: true });
      }

      const parsed = parseAndSanitizeReminderJson(rawText, gid);
      if (!parsed.ok) {
        return replyV2(interaction, v2Notice(`❌ ${parsed.error}`, COLOR_DANGER), { ephemeral: true });
      }

      saveOwnerOwoConfig(gid, { [meta.field]: parsed.spec, [meta.toggleField]: true });
      const attachWarn = hasLocalAttachmentUrl(parsed.spec)
        ? `\n⚠️ Detected a Discohook \`attachment://\` image URL (local uploads aren't in the JSON). It will be safely skipped — replace it with an \`https://\` image link (e.g. Postimg / Discord CDN or \`{random_gif}\`) to show the image!`
        : '';
      return replyV2(
        interaction,
        v2Notice(
          `✅ Imported **${parsed.spec.mode.toUpperCase()}** JSON from **${file.name}** for **${meta.label}** and enabled it!${attachWarn}`,
          COLOR_SUCCESS
        ),
        { ephemeral: true, guildId: gid }
      );
    }

    if (sub === 'config') {
      const huntEnabled = interaction.options.getBoolean('hunt_enabled');
      const battleEnabled = interaction.options.getBoolean('battle_enabled');
      const deleteOwo = interaction.options.getBoolean('delete_owo');
      const autoSync = interaction.options.getBoolean('auto_sync_emojis');
      const replyUser = interaction.options.getBoolean('reply_to_user');
      const autoDelSec = interaction.options.getInteger('auto_delete_sec');
      const clearJson = interaction.options.getString('clear_json');

      const patch = {};
      if (huntEnabled !== null) patch.hunt_enabled = huntEnabled;
      if (battleEnabled !== null) patch.battle_enabled = battleEnabled;
      if (deleteOwo !== null) patch.delete_owo = deleteOwo;
      if (autoSync !== null) patch.auto_sync_emojis = autoSync;
      if (replyUser !== null) patch.reply_to_user = replyUser;
      if (autoDelSec !== null) patch.auto_delete_sec = autoDelSec;
      if (clearJson === 'all') {
        for (const m of Object.values(VARIANT_META)) patch[m.field] = null;
      } else if (clearJson && VARIANT_META[clearJson]) {
        patch[VARIANT_META[clearJson].field] = null;
      }
      if (Object.keys(patch).length) saveOwnerOwoConfig(gid, patch);

      return replyV2(interaction, buildOwoCustomStatusPanel(interaction.guild), {
        ephemeral: true, allowedMentions: { parse: [] }, guildId: gid,
      });
    }

    if (sub === 'gifs') {
      const action = interaction.options.getString('action', true);
      const url = (interaction.options.getString('url') || '').trim();
      const oCfg = getOwnerOwoConfig(gid);
      let gifs = [...oCfg.gifs];

      if (action === 'list') {
        const listText = gifs.length
          ? gifs.map((u, idx) => `\`${idx + 1}.\` ${u}`).join('\n')
          : '*No GIFs added yet.*';
        return replyV2(interaction, v2Notice(`**Custom OwO GIF Pool (${gifs.length})**\n${listText}`), { ephemeral: true });
      }
      if (action === 'clear') {
        saveOwnerOwoConfig(gid, { gifs: [] });
        return replyV2(interaction, v2Notice('✅ Cleared all Custom OwO GIFs.', COLOR_SUCCESS), { ephemeral: true });
      }
      if (!url || !/^https?:\/\//i.test(url)) {
        return replyV2(interaction, v2Notice('❌ Please provide a valid `https://` GIF/image URL.', COLOR_DANGER), { ephemeral: true });
      }
      if (action === 'add') {
        if (!gifs.includes(url)) gifs.push(url);
        saveOwnerOwoConfig(gid, { gifs });
        return replyV2(interaction, v2Notice(`✅ Added GIF (${gifs.length} total in pool).`, COLOR_SUCCESS), { ephemeral: true });
      }
      gifs = gifs.filter(u => u !== url);
      saveOwnerOwoConfig(gid, { gifs });
      return replyV2(interaction, v2Notice(`✅ Removed GIF (${gifs.length} left in pool).`, COLOR_SUCCESS), { ephemeral: true });
    }

    if (sub === 'sync-list') {
      await interaction.deferReply({ ephemeral: true });
      const inv = await fetchPortalEmojiInventory(interaction.client, true);
      if (!inv) {
        return replyV2(interaction, v2Notice('❌ Failed to load Developer Portal emojis.', COLOR_DANGER), { ephemeral: true });
      }
      const synced = inv.items.filter(e => String(e?.name || '').startsWith(SYNC_PREFIX));
      const preview = synced.slice(0, 30).map(e => `<${e.animated ? 'a' : ''}:${e.name}:${e.id}> \`${e.name}\``).join(' ');
      return replyV2(
        interaction,
        v2Panel({
          title: 'Developer Portal Synced Emojis',
          body:
            `• **Auto-Synced (\`${SYNC_PREFIX}*\`)** ⋮ **${synced.length}**\n` +
            `• **Total Portal Slots Used** ⋮ **${inv.totalCount} / 2,000**\n` +
            (synced.length ? `\n${preview}${synced.length > 30 ? `\n*...+${synced.length - 30} more*` : ''}` : '\n*No auto-synced emojis in Portal yet.*'),
          footer: 'Use /owo-custom sync-clear to delete all owosync_* emojis at once',
          accentColor: getEmbedColor(cfg),
        }),
        { ephemeral: true, guildId: gid }
      );
    }

    if (sub === 'sync-clear') {
      await interaction.deferReply({ ephemeral: true });
      const res = await clearAllSyncedPortalEmojis(interaction.client);
      if (!res.ok) {
        return replyV2(interaction, v2Notice(`❌ ${res.error}`, COLOR_DANGER), { ephemeral: true });
      }
      return replyV2(
        interaction,
        v2Notice(
          `✅ Deleted **${res.deleted}**/${res.found} auto-synced \`${SYNC_PREFIX}*\` emojis from Developer Portal & cleared **${res.clearedCacheCount}** cache entries.` +
          (res.failed ? `\n⚠️ Failed to delete **${res.failed}** emoji(s).` : '') +
          `\n• Remaining Portal emojis: **${res.remainingPortalTotal} / 2,000**`,
          COLOR_SUCCESS
        ),
        { ephemeral: true, guildId: gid }
      );
    }

    if (sub === 'test') {
      const variant = interaction.options.getString('variant') || 'hunt_with_gems';
      const meta = VARIANT_META[variant] || VARIANT_META.hunt_with_gems;
      const oCfg = getOwnerOwoConfig(gid);
      let resolvedCfg = oCfg;
      if (oCfg[meta.field]) {
        const synced = await resolveSpecEmojis(interaction.client, oCfg[meta.field], oCfg.auto_sync_emojis);
        resolvedCfg = { ...oCfg, [meta.field]: synced };
      }
      let payload;
      if (variant.startsWith('battle')) {
        const outcomeKey = variant === 'battle_loss' ? 'loss' : variant === 'battle_tie' ? 'tie' : 'win';
        payload = buildBattleSendPayload(interaction.guild, interaction.user, interaction.member, interaction.channel, buildSampleBattle(outcomeKey), resolvedCfg);
      } else {
        const sample = buildSampleHunt();
        if (variant === 'hunt_no_gems') { sample.hasGems = false; sample.gems = ''; }
        payload = buildHuntSendPayload(interaction.guild, interaction.user, interaction.member, interaction.channel, sample, resolvedCfg);
      }
      let sendErr = null;
      const sent = await sendCustomPayload(interaction.client, interaction.channel, payload).catch(err => {
        sendErr = err?.rawError ? JSON.stringify(err.rawError) : (err?.message || 'Unknown send error');
        return null;
      });
      return replyV2(
        interaction,
        v2Notice(
          sent ? `✅ Sent **${meta.label}** Customizer preview below!` : `❌ Failed to send preview: \`${sendErr}\``,
          sent ? COLOR_SUCCESS : COLOR_DANGER
        ),
        { ephemeral: true }
      );
    }
  }

  if (cmd === 'access') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the server owner can manage role command access.'), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'list') {
      const filterCmd = interaction.options.getString('command')?.trim().toLowerCase();
      if (filterCmd && !GRANTABLE_COMMANDS[filterCmd]) {
        return replyV2(interaction, v2Notice(`❌ Unknown command key \`${filterCmd}\`. Pick one from autocomplete.`), { ephemeral: true });
      }
      const map = DB.getCommandAccessMap(gid);
      const entries = Object.entries(map).filter(([k, rids]) => (!filterCmd || k === filterCmd) && Array.isArray(rids) && rids.length);
      const body = entries.length
        ? entries.map(([k, rids]) => {
            const meta = GRANTABLE_COMMANDS[k];
            const label = meta ? `**${k}** (${meta.label})` : `**${k}**`;
            return `• ${label} → ${rids.map(id => `<@&${id}>`).join(', ')}`;
          }).join('\n')
        : '*No custom role command grants configured.*\n\nUse `/access grant command:sticky role:@Boss Helper` to grant a role access to a specific command.';
      return replyV2(interaction, v2Panel({
        title: '🔐 Role Command Access',
        body,
        footer: 'Staff, Admins, and the Owner always have access to staff commands.',
        accentColor: COLOR_SUCCESS,
      }), { ephemeral: true, allowedMentions: { parse: [] } });
    }

    if (sub === 'clear') {
      const targetCmd = interaction.options.getString('command')?.trim().toLowerCase() || null;
      if (targetCmd && !GRANTABLE_COMMANDS[targetCmd]) {
        return replyV2(interaction, v2Notice(`❌ Unknown command key \`${targetCmd}\`. Pick one from autocomplete.`), { ephemeral: true });
      }
      DB.clearCommandAccess(gid, targetCmd);
      return replyV2(interaction, v2Notice(
        targetCmd
          ? `✅ Cleared all role access overrides for \`${targetCmd}\`.`
          : '✅ Cleared all custom role command access overrides.'
      ), { ephemeral: true });
    }

    const cmdKey = interaction.options.getString('command', true).trim().toLowerCase();
    const role = interaction.options.getRole('role', true);
    if (!GRANTABLE_COMMANDS[cmdKey]) {
      return replyV2(interaction, v2Notice(`❌ Unknown command key \`${cmdKey}\`. Select a valid command from autocomplete.`), { ephemeral: true });
    }
    if (role.id === gid || role.managed) {
      return replyV2(interaction, v2Notice('❌ Pick a regular role (not `@everyone` or a bot/integration role).'), { ephemeral: true });
    }

    if (sub === 'grant') {
      const rolesAfter = DB.grantCommandAccessRole(gid, cmdKey, role.id);
      return replyV2(interaction, v2Notice(
        `✅ Granted <@&${role.id}> access to **${cmdKey}** (\`${GRANTABLE_COMMANDS[cmdKey].label}\`).\n` +
        `Allowed roles: ${rolesAfter.map(id => `<@&${id}>`).join(', ')}`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
    }

    if (sub === 'revoke') {
      const rolesAfter = DB.revokeCommandAccessRole(gid, cmdKey, role.id);
      return replyV2(interaction, v2Notice(
        `✅ Revoked <@&${role.id}> access from **${cmdKey}** (\`${GRANTABLE_COMMANDS[cmdKey].label}\`).\n` +
        (rolesAfter.length ? `Remaining roles: ${rolesAfter.map(id => `<@&${id}>`).join(', ')}` : 'No extra roles remain on this command.')
      ), { ephemeral: true, allowedMentions: { parse: [] } });
    }
  }

  if (cmd === 'donatelb') {
    return sendDonationLeaderboardCard(interaction);
  }

  if (cmd === 'earnings') {
    const targetUser = interaction.options.getUser('user') || interaction.user;
    return sendEarningsCard(interaction, targetUser);
  }

  if (cmd === 'earnings-scan') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the server owner can scan payout channel history.'), { ephemeral: true });
    }
    const { editStatus, finish } = await createLongScanUpdater(interaction);
    const res = await scanPayoutChannelsHistory(interaction.guild, {
      onProgress: (status) => editStatus(v2Notice(`⏳ ${status}`)),
    });
    if (!res.ok) {
      return finish(v2Notice(`❌ ${res.error}`));
    }
    const perChannel = res.results.map(r =>
      r.skipped
        ? `• <#${r.channelId}> — *Skipped (inaccessible)*`
        : `• <#${r.channelId}> — scanned **${fmt(r.scannedMessages)}** msgs · matched **${r.matchedCount}** · added **${r.recordedCount}** (**${fmt(r.totalAdded)}** cowoncy)`
    ).join('\n');
    return finish(v2Panel({
      title: '✅ Payout Earnings Scan Complete',
      body:
        `${perChannel}\n\n` +
        `**Server Total Recorded** ⋮ **${fmt(res.summary.totalPaid)}** cowoncy across **${res.summary.count}** payouts (**${res.summary.playerCount}** players).`,
      accentColor: COLOR_SUCCESS,
    }));
  }

  if (cmd === 'message-scan') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the server owner can run a full server message scan.'), { ephemeral: true });
    }
    const { editStatus, finish } = await createLongScanUpdater(interaction);
    const res = await scanGuildMessageHistory(interaction.guild, {
      onProgress: (snapshot) => editStatus(buildMessageScanProgressPanel(snapshot)),
      startedBy: interaction.user.id,
    });
    if (res.ok && (!res.stopped || res.savedPartial)) {
      syncGuildLevelsFromMessageStats(gid);
    }
    if (!res.ok) {
      if (res.alreadyRunning && res.active) {
        return finish(buildMessageScanProgressPanel(res.active));
      }
      return finish(v2Notice(`❌ ${res.error}`));
    }
    if (res.stopped) {
      const reasonTitle = res.abortReason === 'stalled'
        ? '⚠️ Server Message Scan Stalled & Recovered'
        : '🛑 Server Message Scan Stopped';
      const saveLine = res.savedPartial
        ? 'Partial progress from scanned channels has been saved.'
        : 'No complete channel data needed saving.';
      return finish(v2Panel({
        title: reasonTitle,
        body:
          `• **Channels & Threads Scanned** ⋮ **${fmt(res.channelsScanned)}/${fmt(res.totalChannels || 0)}**${res.channelsSkipped ? ` *(${res.channelsSkipped} skipped)*` : ''}\n` +
          `• **User Messages Counted** ⋮ **${fmt(res.totalMessagesScanned)}**\n` +
          `• **Members Recorded** ⋮ **${fmt(res.userCount)}**\n\n` +
          `${saveLine} You can re-run \`/message-scan\` anytime.`,
        accentColor: COLOR_WARNING,
      }));
    }
    return finish(v2Panel({
      title: '✅ Server Message Scan Complete',
      body:
        `• **Channels & Threads Scanned** ⋮ **${fmt(res.channelsScanned)}**${res.channelsSkipped ? ` *(${res.channelsSkipped} skipped)*` : ''}\n` +
        `• **User Messages Counted** ⋮ **${fmt(res.totalMessagesScanned)}**\n` +
        `• **Members Recorded** ⋮ **${fmt(res.userCount)}**\n` +
        (res.elapsedMs ? `• **Duration** ⋮ **${fmtDuration(res.elapsedMs)}**\n` : '') +
        `\nRun \`/whois\` to see updated **Messages Sent** stats.`,
      accentColor: COLOR_SUCCESS,
    }));
  }

  if (cmd === 'daily-check') {
    if (!hasCommandAccess(interaction.member, cfg, 'daily-check')) {
      return replyV2(interaction, v2Notice('❌ You don\'t have permission to run `/daily-check`.'), { ephemeral: true });
    }
    await interaction.deferReply();
    const res = await runDailyOwoCheck(interaction.guild);
    if (!res.ok) {
      return replyV2(interaction, v2Notice(`❌ ${res.error}`));
    }
    return replyV2(interaction, buildDailyCheckPanel(gid, res), { allowedMentions: { parse: [] } });
  }

  if (cmd === 'weekly-check') {
    if (!hasCommandAccess(interaction.member, cfg, 'weekly-check')) {
      return replyV2(interaction, v2Notice('❌ You don\'t have permission to run `/weekly-check`.'), { ephemeral: true });
    }
    await interaction.deferReply();
    const res = await runWeeklyOwoCheck(client, interaction.guild);
    if (!res.ok) {
      return replyV2(interaction, v2Notice(`❌ ${res.error}`));
    }
    return replyV2(interaction, buildWeeklyCheckPanel(gid, res), { allowedMentions: { parse: [] } });
  }

  if (cmd === 'boost') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the server owner can manage boost perks.'), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'perks') {
      const ch = interaction.options.getChannel('channel', true);
      await interaction.deferReply({ ephemeral: true });
      try {
        await postBoosterPerksMessage(interaction.guild, ch);
        return replyV2(interaction, v2Notice(`✅ Posted the **Boost Benefits** panel in <#${ch.id}> and linked it in congrats cards.`), { ephemeral: true });
      } catch (err) {
        return replyV2(interaction, v2Notice(`❌ ${err.message}`), { ephemeral: true });
      }
    }
    if (sub === 'channel') {
      const disable = interaction.options.getBoolean('disable');
      const ch = interaction.options.getChannel('channel');
      if (disable) {
        DB.setConfigField(gid, 'boost_channel_id', undefined);
        return replyV2(interaction, v2Notice('✅ Custom booster congratulations channel disabled.'));
      }
      if (!ch) return replyV2(interaction, v2Notice('❌ Pick a `channel` or set `disable: True`.'), { ephemeral: true });
      DB.setConfigField(gid, 'boost_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Booster congratulations messages will be posted in <#${ch.id}>.`));
    }
    if (sub === 'test') {
      const boosts = interaction.options.getInteger('boosts') || 2;
      const user = interaction.options.getUser('user') || interaction.user;
      const mockResults = boosts >= 2 ? [{ kind: 'channel', mode: 'boost_mailbox' }, { kind: 'role', mode: 'boost_mailbox' }] : [];
      return replyV2(
        interaction,
        buildBoosterCongratsComponents(interaction.guild, user.id, {
          boostCount: boosts,
          results: mockResults,
          cfg: DB.getConfig(gid),
          isTest: true,
          dmSent: boosts >= 2,
        }),
        { allowedMentions: { parse: [] } }
      );
    }
    if (sub === 'extend') {
      const raw = interaction.options.getString('duration', true);
      const targetUser = interaction.options.getUser('user');
      let ms;
      try { ms = parsePrivateDuration(raw, false); } catch (err) {
        return replyV2(interaction, v2Notice(`❌ ${err.message}`), { ephemeral: true });
      }
      if (!targetUser) {
        DB.setConfigField(gid, 'boost_extend_ms', ms);
        return replyV2(interaction, v2Notice(`✅ Default 2-boost donor extension set to **${formatPrivateDuration(ms)}**.`), { ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const notes = await extendBoostGraceOrTime(interaction.guild, targetUser.id, ms);
      return replyV2(interaction, v2Panel({
        title: notes.length ? '✅ Boost / Private Time Extended' : 'ℹ️ Nothing to Extend',
        body: notes.length
          ? `**Member** ⋮ <@${targetUser.id}> (**+${formatPrivateDuration(ms)}**)\n\n${notes.map(n => `• ${n}`).join('\n')}`
          : `<@${targetUser.id}> has no active boost grace period, boost-bound item, or private perk to extend.`,
        accentColor: notes.length ? COLOR_SUCCESS : COLOR_WARNING,
      }), { ephemeral: true, allowedMentions: { parse: [] } });
    }

    const targetUser = interaction.options.getUser('user', true);
    if (sub === 'status') {
      const st = DB.getBoostMemberState(gid, targetUser.id);
      const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      const prv = DB.getPrivateMember(gid, targetUser.id);
      const boostSummary = st
        ? `**Tracked Boosts** ⋮ \`${st.count || 0}\` · **Credited (2+)** ⋮ ${st.two_boost_credited ? 'Yes' : 'No'}${st.manual_grant ? ' *(Manual Grant)*' : ''}`
        : '**Tracked Boosts** ⋮ `0` *(no boost tracked yet)*';
      const graceLine = prv.boostGraceUntil && prv.boostGraceUntil > Date.now()
        ? `**Grace Period (1 Week)** ⋮ Ends <t:${Math.ceil(prv.boostGraceUntil / 1000)}:F> (<t:${Math.ceil(prv.boostGraceUntil / 1000)}:R>)\n`
        : '';
      const activeCh = prv.resources?.channel?.status === 'active'
        ? `<#${prv.resources.channel.id}> (${prv.resources.channel.boostBound ? (prv.boostGraceUntil ? 'In 7d Grace' : 'Boost-bound') : 'Timed'})`
        : prv.boostBank?.channel ? 'Ready in `-mail` (While Boosting)' : 'None';
      const activeRole = prv.resources?.role?.status === 'active'
        ? `<@&${prv.resources.role.id}> (${prv.resources.role.boostBound ? (prv.boostGraceUntil ? 'In 7d Grace' : 'Boost-bound') : 'Timed'})`
        : prv.boostBank?.role ? 'Ready in `-mail` (While Boosting)' : 'None';
      return replyV2(interaction, v2Panel({
        title: 'Booster Perk Status',
        body:
          `**Member** ⋮ <@${targetUser.id}>\n` +
          `**Currently Boosting** ⋮ ${member?.premiumSinceTimestamp ? `Yes (since <t:${Math.floor(member.premiumSinceTimestamp / 1000)}:R>)` : 'No'}\n` +
          `${boostSummary}\n` +
          graceLine +
          `**Custom Channel** ⋮ ${activeCh}\n` +
          `**Custom Role** ⋮ ${activeRole}`,
      }), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sub === 'grant') {
      const count = interaction.options.getInteger('boosts') || 2;
      await interaction.deferReply();
      try {
        const outcome = await grantManualTwoBoost(interaction.guild, targetUser.id, count);
        const extendMs = DB.getConfig(gid)?.boost_extend_ms || PRV_MONTH;
        const results = outcome?.results || [];
        const lines = results.map(r => {
          if (r.mode === 'boost_mailbox') return `• **${r.kind}** unlocked in \`-mail\` *(While Boosting)*`;
          if (r.mode === 'extended_donation') return `• **${r.kind}** extended by **+${formatPrivateDuration(extendMs)}**`;
          if (r.mode === 'extended_bank') return `• **${r.kind}** Mail balance increased by **+${formatPrivateDuration(extendMs)}**`;
          return `• **${r.kind}** already active (${r.mode})`;
        }).join('\n') || 'No changes required.';
        const dmLine = outcome?.dmSent
          ? '\n\n📩 Direct DM sent to member with `-mail` claim info.'
          : outcome?.dmFailed
            ? '\n\nℹ️ Member has DMs disabled — they can claim directly via `-mail`.'
            : '';
        return replyV2(interaction, v2Panel({
          title: '✅ 2-Boost Perks Processed',
          body: `**Member** ⋮ <@${targetUser.id}> (\`${count}\` boosts)\n\n${lines}${dmLine}`,
          accentColor: COLOR_SUCCESS,
        }), { allowedMentions: { parse: [] } });
      } catch (err) {
        return replyV2(interaction, v2Notice(`❌ ${err.message}`));
      }
    }
    if (sub === 'revoke') {
      await interaction.deferReply({ ephemeral: true });
      const res = await revokeManualBoost(interaction.guild, targetUser.id);
      const removed = res.removedKinds?.length ? res.removedKinds.join(', ') : 'none';
      const kept = res.keptKinds?.length ? `\n• Kept paid donor time for: **${res.keptKinds.join(', ')}**` : '';
      return replyV2(interaction, v2Notice(
        `✅ Revoked granted boost perks for <@${targetUser.id}>.\n• Deleted boost-bound items: **${removed}**${kept}`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
    }
  }

  if (cmd === 'server-stats') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the server owner can manage Server Stats.'), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'post') {
      const ch = interaction.options.getChannel('channel', true);
      await interaction.deferReply({ ephemeral: true });
      const msg = await postOrRefreshServerStats(interaction.guild, ch.id, { forceNewPost: true, forceFetch: true });
      if (!msg) return replyV2(interaction, v2Notice('❌ Failed to post Server Stats embed (check bot permissions).'), { ephemeral: true });
      return replyV2(interaction, v2Notice(`✅ Posted live Server Stats embed in <#${ch.id}> ([Jump](${msg.url})). It will auto-update every 1 minute.`), { ephemeral: true });
    }
    if (sub === 'color') {
      const raw = interaction.options.getString('hex', true);
      const parsed = parseServerStatsColor(raw);
      if (parsed === null) {
        return replyV2(interaction, v2Notice('❌ Invalid hex color. Example: `#4CADD0` or `reset`.'), { ephemeral: true });
      }
      DB.setConfigField(gid, 'server_stats_color', parsed === 'reset' ? undefined : parsed);
      await postOrRefreshServerStats(interaction.guild).catch(() => {});
      return replyV2(interaction, v2Notice(
        parsed === 'reset'
          ? '✅ Server Stats embed color reset to follow global bot color.'
          : `✅ Server Stats embed color set to \`${formatHexColor(parsed)}\`.`
      ), { ephemeral: true });
    }
    if (sub === 'refresh') {
      if (!cfg?.server_stats_channel_id) {
        return replyV2(interaction, v2Notice('❌ Post the Server Stats embed first with `/server-stats post`.'), { ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const msg = await postOrRefreshServerStats(interaction.guild, null, { forceFetch: true });
      if (!msg) return replyV2(interaction, v2Notice('❌ Failed to refresh Server Stats embed.'), { ephemeral: true });
      return replyV2(interaction, v2Notice(`✅ Server Stats refreshed in <#${msg.channel.id}> ([Jump](${msg.url})).`), { ephemeral: true });
    }
    if (sub === 'staff-roles') {
      const action = interaction.options.getString('action', true);
      const role = interaction.options.getRole('role');
      const cur = Array.isArray(cfg?.server_stats_staff_roles) ? [...cfg.server_stats_staff_roles] : [];
      if (action === 'clear') {
        DB.setConfigField(gid, 'server_stats_staff_roles', undefined);
        await postOrRefreshServerStats(interaction.guild).catch(() => {});
        return replyV2(interaction, v2Notice('✅ Cleared custom staff roles — Staff Team will auto-detect staff roles.'), { ephemeral: true });
      }
      if (action === 'list') {
        return replyV2(interaction, v2Panel({
          title: 'Server Stats Staff Roles',
          body: cur.length ? cur.map(id => `• <@&${id}>`).join('\n') : '*Auto-detecting Founder / Admin / Staff roles.*',
        }), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (!role) return replyV2(interaction, v2Notice('❌ Pick a `role` for add/remove.'), { ephemeral: true });
      const next = action === 'add'
        ? (cur.includes(role.id) ? cur : [...cur, role.id])
        : cur.filter(id => id !== role.id);
      DB.setConfigField(gid, 'server_stats_staff_roles', next.length ? next : undefined);
      await postOrRefreshServerStats(interaction.guild).catch(() => {});
      return replyV2(interaction, v2Notice(
        action === 'add' ? `✅ Added <@&${role.id}> to Server Stats Staff Team.` : `✅ Removed <@&${role.id}> from Server Stats Staff Team.`
      ), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sub === 'disable') {
      DB.setConfigField(gid, 'server_stats_channel_id', undefined);
      DB.setConfigField(gid, 'server_stats_message_id', undefined);
      return replyV2(interaction, v2Notice('✅ Disabled live Server Stats auto-updates.'), { ephemeral: true });
    }
  }

  if (cmd === 'say') {
    if (!hasCommandAccess(interaction.member, cfg, 'say')) {
      return replyNoModPerms(interaction, cfg);
    }
    const text = interaction.options.getString('message', true);
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    const replyTo = interaction.options.getString('reply_to')?.trim();
    const allowPings = (interaction.options.getBoolean('allow_pings') ?? false) && isOwnerOrAdmin(interaction.member);

    const payload = {
      content: text,
      allowedMentions: allowPings ? { parse: ['users', 'roles'] } : { parse: [] },
    };
    if (replyTo && /^\d{17,20}$/.test(replyTo)) {
      payload.reply = { messageReference: replyTo, failIfNotExists: false };
    }
    const sent = await ch.send(payload).catch(() => null);
    if (!sent) {
      return replyV2(interaction, v2Notice('❌ Failed to send message in that channel (check bot permissions).'), { ephemeral: true });
    }
    return replyV2(interaction, v2Notice(`✅ Sent in <#${ch.id}>.`), { ephemeral: true });
  }

  if (cmd === 'whois') {
    if (!hasCommandAccess(interaction.member, cfg, 'whois')) {
      return replyV2(interaction, v2Notice('❌ Only staff, admins, or authorized roles can use `/whois`.'), { ephemeral: true });
    }
    const targetUser = interaction.options.getUser('user') || interaction.user;
    return sendWhoisCard(interaction, targetUser);
  }

  if (cmd === 'template') {
    return handleTemplateSlash(interaction);
  }

  if (cmd === 'boss-lock') {
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'role') {
      if (!isOwnerOrAdmin(interaction.member)) {
        return replyV2(interaction, v2Notice('❌ Only admins or the server owner can set the Boss-Lock permission role.'), { ephemeral: true });
      }
      const clear = interaction.options.getBoolean('clear');
      const role  = interaction.options.getRole('role');
      if (clear) {
        DB.setConfigField(gid, 'boss_role_id', undefined);
        return replyV2(interaction, v2Notice('✅ Cleared the custom Boss-Lock role. Only Staff/Admin/Owner can use Boss-Lock now.'));
      }
      if (!role) return replyV2(interaction, v2Notice('❌ Pick a `role` or set `clear: True`.'), { ephemeral: true });
      if (role.id === gid || role.managed) {
        return replyV2(interaction, v2Notice('❌ Choose a regular role (not `@everyone` or an integration role).'), { ephemeral: true });
      }
      DB.setConfigField(gid, 'boss_role_id', role.id);
      return replyV2(interaction, v2Notice(`✅ Boss-Lock permission granted to <@&${role.id}> (can lock & unlock Guild Boss).`), {
        allowedMentions: { parse: [] },
      });
    }
    if (sub === 'setup') {
      if (!isAuthorized(interaction.member, cfg)) {
        return replyV2(interaction, v2Notice('❌ Only staff, admins, or the owner can set the boss fighting channel.'), { ephemeral: true });
      }
      const ch = interaction.options.getChannel('channel', true);
      DB.setConfigField(gid, 'boss_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Boss fighting channel set to <#${ch.id}>. Auto-unlock messages will be sent only there.`));
    }

    if (!isBossLockAuthorized(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice('❌ You don\'t have permission to use Boss-Lock commands.'), { ephemeral: true });
    }
    if (sub === 'status') {
      return replyV2(interaction, buildBossStatusPanel(gid), { allowedMentions: { parse: [] } });
    }
    if (sub === 'unlock') {
      const reasonStr = interaction.options.getString('reason') || 'Unlocked by staff.';
      const ok = await disableBossLock(interaction.guild, { reason: reasonStr, byUserId: interaction.user.id, announce: true });
      if (!ok) return replyV2(interaction, v2Notice('ℹ️ Boss-Lock is not currently active.'), { ephemeral: true });
      return replyV2(interaction, v2Notice('✅ Server-wide Boss-Lock disabled.'), { ephemeral: true });
    }
    if (sub === 'lock') {
      const reasonStr = interaction.options.getString('reason') || DEFAULT_BOSS_REASON;
      const timeStr = interaction.options.getString('time');
      const durationMs = timeStr ? parseDuration(timeStr) : null;
      if (timeStr && !durationMs) {
        return replyV2(interaction, v2Notice('❌ Invalid time format. Examples: `45m`, `1h`.'), { ephemeral: true });
      }
      await interaction.deferReply();
      const panel = await activateBossLock(client, interaction.guild, interaction.channel, interaction.user.id, {
        reason: reasonStr,
        durationMs,
      });
      return replyV2(interaction, panel, { allowedMentions: { parse: [] } });
    }
  }

  if (await handleModSlash(client, interaction)) {
    return;
  }

  if (cmd === 'donate') {
    return handleDonateSlash(interaction);
  }

  if (cmd === 'private') {
    return handlePrivateSlash(interaction);
  }

  if (cmd === 'roles') {
    return handleRolesSlash(interaction);
  }

  if (cmd === 'help') {
    const category = interaction.options.getString('category') || 'home';
    return sendHelpMenu(interaction, interaction.user.id, client, false, category);
  }

  if (cmd === 'ahelp') {
    if (!hasCommandAccess(interaction.member, cfg, 'ahelp')) {
      return replyV2(interaction, v2Notice('❌ You don\'t have permission to view the staff menu.'), { ephemeral: true });
    }
    const category = interaction.options.getString('category') || 'home';
    return sendHelpMenu(interaction, interaction.user.id, client, true, category);
  }

  if (cmd === 'setup') {
    return handleSetupSlash(interaction);
  }

  if (cmd === 'ignore') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the owner can manage channel ignores.'), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'list') {
      const ignored = DB.getIgnoredChannels(gid);
      const lines = Object.entries(IGNORE_CATEGORIES).map(([k, meta]) => {
        const ids = ignored[k] || [];
        return `**${meta.label}** (\`${k}\`)\n${ids.length ? ids.map(id => `<#${id}>`).join(', ') : '*None (active in all channels)*'}`;
      }).join('\n\n');
      return replyV2(interaction, v2Panel({
        title: '🚫 Channel Ignores by Category',
        body: lines,
      }));
    }

    const category = interaction.options.getString('category', true);
    const channel  = interaction.options.getChannel('channel', true);
    const mode     = interaction.options.getString('mode', true);
    const ignoreIt = mode === 'ignore';

    DB.setCategoryIgnored(gid, category, channel.id, ignoreIt);
    const label = IGNORE_CATEGORIES[category]?.label || category;
    return replyV2(interaction, v2Notice(
      ignoreIt
        ? `✅ **${label}** will now be **ignored** in <#${channel.id}>.`
        : `✅ **${label}** is now **enabled** in <#${channel.id}>.`
    ));
  }

  if (cmd === 'pc-payout') {
    if (!hasCommandAccess(interaction.member, cfg, 'pc-payout')) {
      return replyV2(interaction, v2Notice('❌ You don\'t have permission to manage Pray/Curse payouts.'), { ephemeral: true });
    }
    return openPcPayoutMenu(interaction, interaction.user);
  }

  if (cmd === 'pc-event') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the owner can start a pray/curse event.'), { ephemeral: true });
    }
    const type   = interaction.options.getString('type', true);
    const target = interaction.options.getUser('target', true);
    const goal   = interaction.options.getInteger('goal', true);
    return confirmPcEventInteraction(interaction, type, target.id, goal);
  }

  if (cmd === 'pcadd') {
    if (!isOwner(interaction.user.id)) {
      return replyV2(interaction, v2Notice('❌ Only the bot owner can use `/pcadd`.'), { ephemeral: true });
    }
    if (!cfg?.pc_event_target_id) {
      return replyV2(interaction, v2Notice('❌ No pray/curse event is currently active.'), { ephemeral: true });
    }
    const target = interaction.options.getUser('player', true);
    const amt    = interaction.options.getInteger('amount', true);
    const entry  = DB.incrementPc(gid, target.id, target.username, amt);
    let extra = '';
    if (entry.count >= cfg.pc_event_goal && !entry.awaiting_claim) {
      DB.markPcAwaitingClaim(gid, target.id, true);
      extra = ' — goal reached, sending congrats.';
      const msgProxy = { guild: interaction.guild, reply: (p) => interaction.channel.send(p) };
      await sendPcCongrats(msgProxy, cfg, entry, target).catch(() => {});
    }
    return replyV2(interaction, v2Notice(`✅ Added **${amt}** to <@${target.id}>'s progress (now ${entry.count}/${cfg.pc_event_goal}).${extra}`));
  }

  if (cmd === 'pcwipe') {
    if (!isOwner(interaction.user.id)) {
      return replyV2(interaction, v2Notice('❌ Only the bot owner can use `/pcwipe`.'), { ephemeral: true });
    }
    const buildWipe = (note = null, disabled = false) => v2Panel({
      title: '⚠️ Wipe ALL Pray/Curse Data?',
      body: note || 'This clears every player\'s progress, claims, and earned totals, and ends the active event. Channel and rate config stay intact.',
      innerRows: disabled ? [] : [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('pcwipe_confirm').setLabel('✅ Confirm Wipe').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId('pcwipe_cancel').setLabel('❌ Cancel').setStyle(ButtonStyle.Secondary)
        ),
      ],
      accentColor: COLOR_DANGER,
    });
    const sent = await replyV2(interaction, buildWipe(), { fetchReply: true });
    if (!sent) return;
    const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 30_000, max: 1 });
    collector.on('collect', async (i) => {
      if (i.user.id !== interaction.user.id) return i.reply({ content: 'Only the person who ran `/pcwipe` can confirm this.', ephemeral: true }).catch(() => {});
      if (i.customId === 'pcwipe_cancel') {
        return i.update(v2Payload(buildWipe('❌ Cancelled.', true))).catch(() => {});
      }
      DB.wipePcProgress(gid);
      DB.setConfigField(gid, 'pc_event_type', undefined);
      DB.setConfigField(gid, 'pc_event_target_id', undefined);
      DB.setConfigField(gid, 'pc_event_goal', undefined);
      return i.update(v2Payload(buildWipe('✅ All pray/curse data and active event wiped.', true))).catch(() => {});
    });
    collector.on('end', (c) => {
      if (c.size === 0) sent.edit(v2Payload(buildWipe('⌛ Confirmation timed out.', true))).catch(() => {});
    });
    return;
  }

  if (cmd === 'vouch-clear') {
    if (!hasCommandAccess(interaction.member, cfg, 'vouch-clear')) {
      return replyV2(interaction, v2Notice('❌ You don\'t have permission to clear pending vouches.'), { ephemeral: true });
    }
    const id    = interaction.options.getInteger('id', true);
    const entry = DB.getPendingById(id);
    if (!entry || entry.guild_id !== gid) {
      return replyV2(interaction, v2Notice(`❌ No pending vouch with ID \`${id}\` found.`), { ephemeral: true });
    }
    cancelVouchDeadline(id);
    DB.deletePending(id);
    return replyV2(interaction, v2Notice(`✅ Cleared pending vouch \`#${id}\` — <@${entry.player_id}> was owed **${fmt(entry.amount)}** from <@${entry.staff_id}>.`));
  }

  if (cmd === 'weekly-paid') {
    if (!hasCommandAccess(interaction.member, cfg, 'weekly-paid')) {
      return replyV2(interaction, v2Notice('❌ You don\'t have permission to use `/weekly-paid`.'), { ephemeral: true });
    }
    const player = interaction.options.getUser('player', true);
    const amount = parseAmount(interaction.options.getString('amount', true));
    if (!amount || amount <= 0) {
      return replyV2(interaction, v2Notice('❌ Invalid amount. Examples: `250000`, `250k`, `1m`.'), { ephemeral: true });
    }

    await markWeeklyRewardPaid(interaction.guild, interaction.user, interaction.channel, player, amount);
    return replyV2(interaction, v2Notice(`✅ Marked <@${player.id}> as paid (**${fmt(amount)}**).`), { ephemeral: true });
  }

  if (cmd === 'announce-test') {
    if (!hasCommandAccess(interaction.member, cfg, 'announce-test')) {
      return replyV2(interaction, v2Notice('❌ You don\'t have permission to preview announcements.'), { ephemeral: true });
    }
    const nextReset = getNextMondayResetAt();
    const { a, b }    = buildNclDates(getPTDateParts(nextReset));
    await interaction.reply({
      content: '✅ Previewing next Monday\'s hunt payout announcement below:',
      ephemeral: true,
    }).catch(() => {});
    return sendV2(interaction.channel, buildHuntPayoutComponents(gid, a, b), {
      allowedMentions: { parse: [] },
    });
  }

  if (cmd === 'ghost') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only admins or the owner can manage ghost pings.'), { ephemeral: true });
    }
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'list') {
      return replyV2(interaction, buildGhostListComponents(gid), { allowedMentions: { parse: [] } });
    }
    if (sub === 'remove') {
      const id    = interaction.options.getInteger('id', true);
      const entry = DB.getGhost(id);
      if (!entry || entry.guild_id !== gid) {
        return replyV2(interaction, v2Notice(`❌ No ghost ping with ID \`${id}\` found.`), { ephemeral: true });
      }
      cancelGhost(id);
      DB.deleteGhost(id);
      return replyV2(interaction, v2Notice(`✅ Ghost ping \`#${id}\` removed.`));
    }
    const role    = interaction.options.getRole('role', true);
    const channel = interaction.options.getChannel('channel', true);
    const dur     = interaction.options.getString('interval', true);
    const ms      = parseDuration(dur);
    if (!ms) {
      return replyV2(interaction, v2Notice('❌ Invalid interval. Examples: `2h`, `30m`, `1d`.'), { ephemeral: true });
    }
    const nextPingAt = Date.now();
    const id = DB.addGhost({
      guildId: gid, roleId: role.id, channelId: channel.id,
      intervalMs: ms, createdBy: interaction.user.id, nextPingAt,
    });
    scheduleGhost(client, {
      id, guild_id: gid, role_id: role.id, channel_id: channel.id,
      interval_ms: ms, next_ping_at: nextPingAt,
    });
    return replyV2(interaction, v2Notice(
      `✅ Ghost ping \`#${id}\` created — <@&${role.id}> in <#${channel.id}> every **${fmtDuration(ms)}**, starting now.`
    ));
  }

  if (cmd === 'vc') {
    if (!isOwner(interaction.user.id)) {
      return replyV2(interaction, v2Notice('❌ Only the bot owner can use `/vc join`.'), { ephemeral: true });
    }
    if (!hasVoiceLib()) {
      return replyV2(interaction, v2Notice('❌ `@discordjs/voice` is not installed on this host.'), { ephemeral: true });
    }
    const ch = interaction.options.getChannel('channel', true);
    try {
      connectToVoice(client, interaction.guild, ch.id);
      DB.setConfigField(gid, 'vc_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Joined **${ch.name}** — Dike will stay connected while online.`));
    } catch (err) {
      return replyV2(interaction, v2Notice(`❌ Failed to join voice channel: ${err.message}`), { ephemeral: true });
    }
  }

  if (cmd === 'giveaway') {
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'list') {
      const list = DB.getGuildGiveaways(gid).filter(g => g.status === 'active' || g.status === 'scheduled');
      const lines = list.length
        ? list.slice(0, 15).map(g =>
            `• **#${g.id}** **${g.prize}** — ${g.status === 'scheduled' ? `starts <t:${Math.floor(g.starts_at / 1000)}:R>` : g.is_drop ? 'Drop' : `ends <t:${Math.floor(g.ends_at / 1000)}:R>`} in <#${g.channel_id}>`
          ).join('\n')
        : '*No active or scheduled giveaways.*';
      return replyV2(interaction, v2Panel({
        title: spacedTitle(cfg, 'Active & Scheduled Giveaways', 'ggGiveaway'),
        body: lines,
        accentColor: getEmbedColor(cfg),
      }), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    }

    if (sub === 'settings') {
      if (!isOwnerOrAdmin(interaction.member)) {
        return replyV2(interaction, v2Notice('❌ Only admins or the server owner can edit giveaway settings.', COLOR_DANGER), { ephemeral: true });
      }
      const gCfg = getGiveawayConfig(gid, cfg);
      const mgrRole = interaction.options.getRole('manager_role');
      const creRole = interaction.options.getRole('creator_role');
      const logCh = interaction.options.getChannel('log_channel');
      const claimCh = interaction.options.getChannel('claim_channel');
      const pingRole = interaction.options.getRole('ping_role');
      const blRole = interaction.options.getRole('blacklist_role');
      const exRole = interaction.options.getRole('extra_role');
      const exBonus = interaction.options.getInteger('extra_bonus');
      const stackMode = interaction.options.getString('extra_stack_mode');
      const dmWinners = interaction.options.getBoolean('dm_winners');
      const dmHost = interaction.options.getBoolean('dm_host');
      const clearLists = interaction.options.getBoolean('clear_role_lists');

      const toggleId = (arr, id) => arr.includes(id) ? arr.filter(x => x !== id) : [...arr, id];
      let anyChange = false;

      if (clearLists) {
        DB.setConfigField(gid, 'gwy_manager_role_ids', []);
        DB.setConfigField(gid, 'gwy_creator_role_ids', []);
        DB.setConfigField(gid, 'gwy_default_blacklist_roles', []);
        DB.setConfigField(gid, 'gwy_default_extra_entries', []);
        anyChange = true;
      }
      if (mgrRole) { DB.setConfigField(gid, 'gwy_manager_role_ids', toggleId(gCfg.managerRoleIds, mgrRole.id)); anyChange = true; }
      if (creRole) { DB.setConfigField(gid, 'gwy_creator_role_ids', toggleId(gCfg.creatorRoleIds, creRole.id)); anyChange = true; }
      if (blRole) { DB.setConfigField(gid, 'gwy_default_blacklist_roles', toggleId(gCfg.defaultBlacklistRoles, blRole.id)); anyChange = true; }
      if (logCh) { DB.setConfigField(gid, 'gwy_log_channel_id', logCh.id); anyChange = true; }
      if (claimCh) { DB.setConfigField(gid, 'gwy_claim_channel_id', claimCh.id); anyChange = true; }
      if (pingRole) { DB.setConfigField(gid, 'gwy_default_ping_role_id', pingRole.id); anyChange = true; }
      if (stackMode) { DB.setConfigField(gid, 'gwy_default_stack_mode', stackMode); anyChange = true; }
      if (dmWinners !== null) { DB.setConfigField(gid, 'gwy_dm_winners', dmWinners); anyChange = true; }
      if (dmHost !== null) { DB.setConfigField(gid, 'gwy_dm_host', dmHost); anyChange = true; }
      if (exRole) {
        const bonusVal = exBonus !== null ? exBonus : 2;
        const nextEx = gCfg.defaultExtraEntries.filter(x => String(x.roleId) !== exRole.id);
        if (bonusVal > 0) nextEx.push({ roleId: exRole.id, bonus: bonusVal });
        DB.setConfigField(gid, 'gwy_default_extra_entries', nextEx);
        anyChange = true;
      }

      const freshCfg = getGiveawayConfig(gid);
      const exStr = freshCfg.defaultExtraEntries.length
        ? freshCfg.defaultExtraEntries.map(x => `<@&${x.roleId}> **+${x.bonus}**`).join(' · ')
        : '*None*';
      return replyV2(interaction, v2Panel({
        title: spacedTitle(cfg, anyChange ? 'Giveaway Settings Updated' : 'Giveaway Settings', 'ggGiveaway'),
        body:
          `• **Manager Roles** ⋮ ${freshCfg.managerRoleIds.length ? freshCfg.managerRoleIds.map(id => `<@&${id}>`).join(' ') : '*Admins Only*'}\n` +
          `• **Creator Roles** ⋮ ${freshCfg.creatorRoleIds.length ? freshCfg.creatorRoleIds.map(id => `<@&${id}>`).join(' ') : '*Staff/Admins*'}\n` +
          `• **Log Channel** ⋮ ${freshCfg.logChannelId ? `<#${freshCfg.logChannelId}>` : '*Not set*'}\n` +
          `• **Claim Channel** ⋮ <#${freshCfg.claimChannelId}>\n` +
          `• **Default Ping** ⋮ ${freshCfg.defaultPingRoleId ? `<@&${freshCfg.defaultPingRoleId}>` : '*None*'}\n` +
          `• **Always Blocked** ⋮ <@&1538240107121999904> *(hardcoded)* ${freshCfg.defaultBlacklistRoles.map(id => `<@&${id}>`).join(' ')}\n` +
          `• **Default Extra (${freshCfg.defaultStackMode})** ⋮ ${exStr}\n` +
          `• **DM Winners / Host** ⋮ **${freshCfg.dmWinners ? 'On' : 'Off'}** / **${freshCfg.dmHost ? 'On' : 'Off'}**`,
        accentColor: anyChange ? COLOR_SUCCESS : getEmbedColor(cfg),
      }), { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    }

    if (sub === 'template') {
      const action = interaction.options.getString('action', true);
      const name = interaction.options.getString('name');
      const ch = interaction.options.getChannel('channel') || interaction.channel;
      if (action === 'list') {
        return replyV2(
          interaction,
          buildTemplatePickerPanel(interaction.guild, cfg, {
            mode: 'use',
            channelId: ch?.id,
            canManage: canCreateGiveaway(interaction.member, cfg),
          }),
          { ephemeral: true, guildId: gid }
        );
      }
      if (!canCreateGiveaway(interaction.member, cfg)) {
        return replyV2(interaction, v2Notice('❌ You don\'t have permission to use giveaway templates.', COLOR_DANGER), { ephemeral: true });
      }
      if (!name) {
        return replyV2(
          interaction,
          buildTemplatePickerPanel(interaction.guild, cfg, {
            mode: action === 'delete' ? 'delete' : 'use',
            channelId: ch?.id,
            canManage: true,
          }),
          { ephemeral: true, guildId: gid }
        );
      }
      if (action === 'delete') {
        const ok = DB.deleteGiveawayTemplate(gid, name);
        return replyV2(interaction, v2Notice(ok ? `✅ Deleted template **\`${name}\`**.` : `❌ Template \`${name}\` not found.`), { ephemeral: true });
      }
      const tpl = DB.getGiveawayTemplate(gid, name);
      if (!tpl) {
        return replyV2(interaction, v2Notice(`❌ Template \`${name}\` not found.`), { ephemeral: true });
      }
      const { components } = openDraftStudio(interaction.guild, interaction.user.id, {
        ...templateToDraftOpts(tpl),
        channelId: ch.id,
      });
      return replyV2(interaction, components, { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    }

    if (sub === 'create') {
      if (!canCreateGiveaway(interaction.member, cfg)) {
        return replyV2(interaction, v2Notice('❌ You don\'t have permission to host giveaways.', COLOR_DANGER), { ephemeral: true });
      }
      const tplName = interaction.options.getString('template');
      const tpl = tplName ? DB.getGiveawayTemplate(gid, tplName) : null;
      if (tplName && !tpl) {
        return replyV2(interaction, v2Notice(`❌ Template \`${tplName}\` not found.`), { ephemeral: true });
      }
      const durStr = interaction.options.getString('duration');
      const durMs = durStr ? parseDuration(durStr) : (tpl?.config?.duration_ms || 3600_000);
      if (durStr && !durMs) {
        return replyV2(interaction, v2Notice('❌ Invalid duration. Examples: `15m`, `1h`, `24h`, `7d`.'), { ephemeral: true });
      }
      const ch = interaction.options.getChannel('channel') || interaction.channel;
      const donor = interaction.options.getUser('donor');
      const { components } = openDraftStudio(interaction.guild, interaction.user.id, {
        ...(tpl ? templateToDraftOpts(tpl) : {}),
        channelId: ch.id,
        durationMs: durMs,
        ...(interaction.options.getString('prize') ? { prize: interaction.options.getString('prize') } : {}),
        ...(interaction.options.getInteger('winners') ? { winnersCount: interaction.options.getInteger('winners') } : {}),
        ...(donor ? { donorId: donor.id } : {}),
      });
      return replyV2(interaction, components, { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    }

    if (sub === 'quick' || sub === 'drop') {
      if (!canCreateGiveaway(interaction.member, cfg)) {
        return replyV2(interaction, v2Notice('❌ You don\'t have permission to host giveaways.', COLOR_DANGER), { ephemeral: true });
      }
      const isDrop = sub === 'drop';
      const durStr = isDrop ? null : interaction.options.getString('duration', true);
      const durMs = isDrop ? 0 : parseDuration(durStr);
      if (!isDrop && (!durMs || durMs < 10_000)) {
        return replyV2(interaction, v2Notice('❌ Invalid duration (minimum `10s`). Examples: `15m`, `24h`, `7d`.'), { ephemeral: true });
      }
      const prize = interaction.options.getString('prize', true);
      const winnersCount = interaction.options.getInteger('winners') || 1;
      const donor = interaction.options.getUser('donor') || interaction.user;
      const ch = interaction.options.getChannel('channel') || interaction.channel;
      const pingRole = interaction.options.getRole('ping_role');
      const reqRole = interaction.options.getRole('req_role');
      const description = isDrop ? '' : (interaction.options.getString('description') || '');
      const gCfg = getGiveawayConfig(gid, cfg);

      await interaction.deferReply({ ephemeral: true });
      const res = await launchGiveawayFromData(interaction.guild, {
        channel_id: ch.id,
        host_id: interaction.user.id,
        donor_id: donor.id,
        prize,
        description,
        is_drop: isDrop,
        duration_ms: isDrop ? 3600_000 : durMs,
        winners_count: winnersCount,
        ping_role_id: pingRole ? pingRole.id : gCfg.defaultPingRoleId,
        claim_channel_id: gCfg.claimChannelId,
        extra_entries: gCfg.defaultExtraEntries,
        extra_stack_mode: gCfg.defaultStackMode,
        requirements: reqRole ? { req_roles: [reqRole.id], req_role_mode: 'all' } : {},
      });
      if (!res.ok) {
        return replyV2(interaction, v2Notice(`❌ ${res.error}`, COLOR_DANGER), { ephemeral: true });
      }
      return replyV2(interaction, v2Notice(
        `✅ ${isDrop ? 'Giveaway Drop' : 'Giveaway'} **#${res.giveaway.id}** posted in <#${ch.id}>!`,
        COLOR_SUCCESS
      ), { ephemeral: true });
    }

    const rawId = interaction.options.getString('giveaway_id', true);
    const g = DB.getGiveaway(rawId);
    if (!g || g.guild_id !== gid) {
      return replyV2(interaction, v2Notice(`❌ No giveaway found matching \`${rawId}\`.`), { ephemeral: true });
    }
    if (!canManageGiveaway(interaction.member, cfg, g)) {
      return replyV2(interaction, v2Notice('❌ Only the host, Giveaway Managers, or Admins can manage this giveaway.', COLOR_DANGER), { ephemeral: true });
    }

    if (sub === 'end') {
      if (g.status !== 'active') {
        return replyV2(interaction, v2Notice('⚠️ That giveaway is not currently active.'), { ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      await endGiveaway(interaction.guild, g, { endedByUserId: interaction.user.id });
      return replyV2(interaction, v2Notice(`✅ Ended Giveaway **#${g.id}** (**${g.prize}**).`, COLOR_SUCCESS), { ephemeral: true });
    }

    if (sub === 'reroll') {
      if (g.status !== 'ended') {
        return replyV2(interaction, v2Notice('⚠️ You can only reroll an ended giveaway.'), { ephemeral: true });
      }
      const cnt = interaction.options.getInteger('winners');
      await interaction.deferReply({ ephemeral: true });
      const res = await rerollGiveaway(interaction.guild, g, cnt, interaction.user.id);
      if (!res.ok) {
        return replyV2(interaction, v2Notice(`⚠️ ${res.error}`, COLOR_WARNING), { ephemeral: true });
      }
      return replyV2(interaction, v2Notice(`✅ Rerolled Giveaway **#${g.id}**: ${res.winners.map(id => `<@${id}>`).join(', ')}`, COLOR_SUCCESS), {
        ephemeral: true, allowedMentions: { parse: [] },
      });
    }

    if (sub === 'edit') {
      const { components } = openDraftStudio(interaction.guild, interaction.user.id, { existingGiveaway: g });
      return replyV2(interaction, components, { ephemeral: true, allowedMentions: { parse: [] }, guildId: gid });
    }

    if (sub === 'cancel') {
      DB.updateGiveaway(g.id, { status: 'cancelled', claim_deadline_at: null });
      const ch = interaction.guild.channels.cache.get(g.channel_id);
      const msg = ch && g.message_id ? await ch.messages.fetch(g.message_id).catch(() => null) : null;
      if (msg) {
        await msg.edit(v2Payload(v2Notice(`✖ Giveaway **#${g.id}** (**${g.prize}**) was cancelled.`), {
          allowedMentions: { parse: [] },
        })).catch(() => {});
      }
      return replyV2(interaction, v2Notice(`✅ Cancelled Giveaway **#${g.id}**.`, COLOR_SUCCESS), { ephemeral: true });
    }

    if (sub === 'delete') {
      const ch = interaction.guild.channels.cache.get(g.channel_id);
      const msg = ch && g.message_id ? await ch.messages.fetch(g.message_id).catch(() => null) : null;
      if (msg) await msg.delete().catch(() => {});
      DB.deleteGiveaway(g.id);
      return replyV2(interaction, v2Notice(`🗑️ Deleted Giveaway **#${g.id}**.`, COLOR_SUCCESS), { ephemeral: true });
    }

    if (sub === 'fix') {
      await interaction.deferReply({ ephemeral: true });
      if (g.status === 'active' && !g.is_drop && g.ends_at && g.ends_at <= Date.now()) {
        await endGiveaway(interaction.guild, g, { endedByUserId: interaction.user.id });
        return replyV2(interaction, v2Notice(`✅ Concluded overdue Giveaway **#${g.id}**.`, COLOR_SUCCESS), { ephemeral: true });
      }
      const refreshed = await refreshGiveawayMessage(interaction.guild, g);
      return replyV2(
        interaction,
        v2Notice(refreshed ? `✅ Refreshed Giveaway **#${g.id}** card.` : `⚠️ Could not locate original message for #${g.id}.`, refreshed ? COLOR_SUCCESS : COLOR_WARNING),
        { ephemeral: true }
      );
    }
  }
}

module.exports = {
  registerSlashCommands,
  registerSlashCommandsForGuild,
  handleSlashInteraction,
};
