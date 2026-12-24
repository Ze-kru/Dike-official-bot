'use strict';

const {
  SlashCommandBuilder, ChannelType, PermissionFlagsBits: P,
} = require('discord.js');
const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_DANGER, COLOR_WARNING } = require('../constants');
const { parseDuration, getEmoji, isOwnerOrAdmin, isModSystemEnabled } = require('../utils');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, v2ModPanel, v2Notice, replyV2 } = require('../v2');
const { sendConfigView } = require('../configView');
const {
  BAN_DELETE_CHOICES, STAFF_ACTION_ORDER, STAFF_ACTION_META,
  getSetupAdminRoleIds, isModAdmin, getStaffModActions, buildStaffActionsPanel,
  isModAuthorized, isTargetImmune, replyNoModPerms, replyImmuneBlocked, resolveProofUrl, checkHierarchy,
  executeBan, executeUnban, executeKick, executeMute, executeUnmute, executeWarn,
  executeChannelLock, executeChannelVisibility, saveHideMessages, cleanupHideMessages,
  executePurge, executeTempRoleAdd, executeTempRoleRemove, buildTempRoleListPanel,
  resolveAppealDecision, sendPunishmentDm, sendModLogsCard,
} = require('../features/moderation');
const { buildActionCasePanel, editActionLogCase } = require('../features/logging');

const TEXT_CH = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

const LOG_TYPE_CHOICES = [
  { name: 'Actions Log', value: 'actions' },
  { name: 'Messages Log', value: 'messages' },
  { name: 'Roles Log', value: 'roles' },
  { name: 'Server Log', value: 'server' },
  { name: 'Joins Log', value: 'joins' },
  { name: 'Voice Log', value: 'voice' },
];

const LOG_FIELD_MAP = {
  actions:  'logs_actions_channel_id',
  messages: 'logs_messages_channel_id',
  roles:    'logs_roles_channel_id',
  server:   'logs_server_channel_id',
  joins:    'logs_joins_channel_id',
  voice:    'logs_voice_channel_id',
};

function attachModAndLogSetupGroups(setupBuilder) {
  return setupBuilder
    .addSubcommandGroup(g => g
      .setName('mod')
      .setDescription('Moderation roles & appeals')
      .addSubcommand(s => s
        .setName('mod-role')
        .setDescription('Set Moderator role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('admin-role')
        .setDescription('Set Mod Admin role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('mute-role')
        .setDescription('Set Mute role')
        .addRoleOption(o => o.setName('role').setDescription('Role'))
        .addBooleanOption(o => o.setName('clear').setDescription('Clear'))
      )
      .addSubcommand(s => s
        .setName('immune-role')
        .setDescription('Manage immune roles')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear' },
        ))
        .addRoleOption(o => o.setName('role').setDescription('Role'))
      )
      .addSubcommand(s => s
        .setName('appeal-channel')
        .setDescription('Set appeal channel')
        .addChannelOption(o => o.setName('channel').setDescription('Channel').addChannelTypes(...TEXT_CH))
        .addBooleanOption(o => o.setName('clear').setDescription('Disable'))
      )
      .addSubcommand(s => s
        .setName('appeal-defaults')
        .setDescription('Default appealability')
        .addStringOption(o => o.setName('action').setDescription('Type').setRequired(true).addChoices(
          { name: 'Warn', value: 'warn' },
          { name: 'Mute', value: 'mute' },
          { name: 'Ban', value: 'ban' },
          { name: 'Kick', value: 'kick' },
        ))
        .addBooleanOption(o => o.setName('enabled').setDescription('Allow').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('view')
        .setDescription('View mod & logs config')
      )
    )
    .addSubcommandGroup(g => g
      .setName('logs')
      .setDescription('Audit & event log channels')
      .addSubcommand(s => s
        .setName('set')
        .setDescription('Set log channel')
        .addStringOption(o => o.setName('type').setDescription('Category').setRequired(true).addChoices(...LOG_TYPE_CHOICES))
        .addChannelOption(o => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(...TEXT_CH))
      )
      .addSubcommand(s => s
        .setName('clear')
        .setDescription('Disable log channel')
        .addStringOption(o => o.setName('type').setDescription('Category').setRequired(true).addChoices(...LOG_TYPE_CHOICES))
      )
      .addSubcommand(s => s
        .setName('ignore-role')
        .setDescription('Ignore role in logs')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear' },
        ))
        .addRoleOption(o => o.setName('role').setDescription('Role'))
      )
      .addSubcommand(s => s
        .setName('ignore-user')
        .setDescription('Ignore user in logs')
        .addStringOption(o => o.setName('action').setDescription('Action').setRequired(true).addChoices(
          { name: 'Add', value: 'add' },
          { name: 'Remove', value: 'remove' },
          { name: 'List', value: 'list' },
          { name: 'Clear', value: 'clear' },
        ))
        .addUserOption(o => o.setName('user').setDescription('User'))
      )
    )
    .addSubcommand(s => s
      .setName('action')
      .setDescription('Configure Staff mod permissions')
      .addStringOption(o => o
        .setName('action')
        .setDescription('Mod action')
        .addChoices(...STAFF_ACTION_ORDER.map(k => ({ name: STAFF_ACTION_META[k].label, value: k })))
      )
      .addBooleanOption(o => o
        .setName('allowed')
        .setDescription('Allow for Staffs')
      )
    )
    .addSubcommandGroup(g => g
      .setName('admin')
      .setDescription('Manage Dike Admin roles')
      .addSubcommand(s => s
        .setName('add')
        .setDescription('Add Admin role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('remove')
        .setDescription('Remove Admin role')
        .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true))
      )
      .addSubcommand(s => s
        .setName('list')
        .setDescription('List Admin roles')
      )
      .addSubcommand(s => s
        .setName('clear')
        .setDescription('Clear Admin roles')
      )
    );
}

async function handleSetupModAndLogsSlash(interaction, group, sub) {
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  if (!isModSystemEnabled(cfg)) {
    return replyV2(interaction, v2Notice('ℹ️ Server moderation & logging is currently disabled (`/setup moderation enabled:True`).'), { ephemeral: true });
  }

  if (!group && sub === 'action') {
    if (!isModAdmin(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice('❌ Only Dike Admins, Administrators, or the Owner can configure Staff moderation actions.'), { ephemeral: true });
    }
    const actionKey = interaction.options.getString('action');
    const allowed = interaction.options.getBoolean('allowed');
    if (!actionKey) {
      if (allowed !== null) {
        return replyV2(interaction, v2Notice('❌ Pick an `action` when specifying `allowed`, or omit both options to open the interactive panel.'), { ephemeral: true });
      }
      return replyV2(interaction, buildStaffActionsPanel(interaction.guild, cfg, interaction.user.id), {
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }
    const meta = STAFF_ACTION_META[actionKey];
    if (!meta) {
      return replyV2(interaction, v2Notice('❌ Unknown moderation action.'), { ephemeral: true });
    }
    const current = getStaffModActions(cfg);
    const nextVal = allowed !== null ? allowed : !current[actionKey];
    DB.setConfigField(gid, 'mod_staff_actions', { ...current, [actionKey]: nextVal });
    return replyV2(interaction, buildStaffActionsPanel(interaction.guild, null, interaction.user.id), {
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
  }

  if (group === 'admin') {
    if (!isOwnerOrAdmin(interaction.member)) {
      return replyV2(interaction, v2Notice('❌ Only the bot owner, server owner, or Discord Administrators can manage Dike Admin roles.'), { ephemeral: true });
    }
    const current = getSetupAdminRoleIds(cfg);
    if (sub === 'list') {
      return replyV2(interaction, v2Notice(
        current.length
          ? `🛡️ **Dike Admin Roles (${current.length}):** ${current.map(id => `<@&${id}>`).join(' ')}\n-# Full moderation access + \`/setup action\` permission`
          : '🛡️ No custom Dike Admin roles configured (Discord Administrators & owners still have full access).'
      ), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (sub === 'clear') {
      DB.setConfigField(gid, 'setup_admin_role_ids', []);
      if (cfg?.mod_admin_role_id) DB.setConfigField(gid, 'mod_admin_role_id', undefined);
      return replyV2(interaction, v2Notice('✅ Cleared all configured Dike Admin roles.'));
    }
    const role = interaction.options.getRole('role', true);
    if (sub === 'remove') {
      if (!current.includes(role.id)) {
        return replyV2(interaction, v2Notice(`⚠️ <@&${role.id}> is not configured as a Dike Admin role.`), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      const remaining = (Array.isArray(cfg?.setup_admin_role_ids) ? cfg.setup_admin_role_ids : []).filter(id => id !== role.id);
      DB.setConfigField(gid, 'setup_admin_role_ids', remaining);
      if (cfg?.mod_admin_role_id === role.id) DB.setConfigField(gid, 'mod_admin_role_id', undefined);
      return replyV2(interaction, v2Notice(`✅ Removed <@&${role.id}> from Dike Admin roles.`), { allowedMentions: { parse: [] } });
    }
    if (role.id === gid || role.managed) {
      return replyV2(interaction, v2Notice('❌ Choose a regular assignable role.'), { ephemeral: true });
    }
    if (current.includes(role.id)) {
      return replyV2(interaction, v2Notice(`⚠️ <@&${role.id}> is already a Dike Admin role.`), { ephemeral: true, allowedMentions: { parse: [] } });
    }
    const nextIds = [...new Set([...(Array.isArray(cfg?.setup_admin_role_ids) ? cfg.setup_admin_role_ids : []), ...(cfg?.mod_admin_role_id ? [cfg.mod_admin_role_id] : []), role.id])];
    DB.setConfigField(gid, 'setup_admin_role_ids', nextIds);
    return replyV2(interaction, v2Notice(`✅ Added <@&${role.id}> as a **Dike Admin** role (full moderation + \`/setup action\` access).`), { allowedMentions: { parse: [] } });
  }

  if (group === 'mod') {
    if (sub === 'view') {
      return sendConfigView(interaction, interaction.user.id, gid, 'moderation');
    }
    if (sub === 'appeal-defaults') {
      const action = interaction.options.getString('action', true);
      const enabled = interaction.options.getBoolean('enabled', true);
      const defaults = { ...(cfg?.mod_appeal_defaults || {}), [action]: enabled };
      DB.setConfigField(gid, 'mod_appeal_defaults', defaults);
      return replyV2(interaction, v2Notice(`✅ Default appeals for **${action}** set to **${enabled ? 'Enabled' : 'Disabled'}**.`));
    }
    if (sub === 'appeal-channel') {
      const clear = interaction.options.getBoolean('clear');
      const ch = interaction.options.getChannel('channel');
      if (clear) {
        DB.setConfigField(gid, 'mod_appeal_channel_id', undefined);
        return replyV2(interaction, v2Notice('✅ Cleared the appeal review channel.'));
      }
      if (!ch) return replyV2(interaction, v2Notice('❌ Pick a `channel` or set `clear: True`.'), { ephemeral: true });
      DB.setConfigField(gid, 'mod_appeal_channel_id', ch.id);
      return replyV2(interaction, v2Notice(`✅ Appeal submissions will be sent to <#${ch.id}>.`));
    }

    if (sub === 'immune-role') {
      const action = interaction.options.getString('action', true);
      const role = interaction.options.getRole('role');
      const current = Array.isArray(cfg?.mod_immune_role_ids) ? [...cfg.mod_immune_role_ids] : [];

      if (action === 'list') {
        return replyV2(interaction, v2Notice(
          current.length
            ? `🛡️ **Moderation Immune Roles (${current.length}):** ${current.map(id => `<@&${id}>`).join(' ')}`
            : '🛡️ No moderation immune roles configured.'
        ), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (action === 'clear') {
        DB.setConfigField(gid, 'mod_immune_role_ids', []);
        return replyV2(interaction, v2Notice('✅ Cleared all moderation immune roles.'));
      }
      if (!role) {
        return replyV2(interaction, v2Notice('❌ Pick a `role` for `add` or `remove`.'), { ephemeral: true });
      }
      if (action === 'remove') {
        if (!current.includes(role.id)) {
          return replyV2(interaction, v2Notice(`⚠️ <@&${role.id}> is not currently immune.`), { ephemeral: true, allowedMentions: { parse: [] } });
        }
        DB.setConfigField(gid, 'mod_immune_role_ids', current.filter(id => id !== role.id));
        return replyV2(interaction, v2Notice(`✅ Removed moderation immunity from <@&${role.id}>.`), { allowedMentions: { parse: [] } });
      }
      if (role.id === gid || role.managed) {
        return replyV2(interaction, v2Notice('❌ Choose a regular assignable role.'), { ephemeral: true });
      }
      if (current.includes(role.id)) {
        return replyV2(interaction, v2Notice(`⚠️ <@&${role.id}> is already immune.`), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      DB.setConfigField(gid, 'mod_immune_role_ids', [...current, role.id]);
      return replyV2(interaction, v2Notice(`✅ Added <@&${role.id}> to moderation immune roles.`), { allowedMentions: { parse: [] } });
    }

    const roleMap = {
      'mod-role':   ['mod_role_id', 'Moderator role'],
      'admin-role': ['mod_admin_role_id', 'Mod Admin role'],
      'mute-role':  ['mod_mute_role_id', 'Mute role'],
    };
    const [field, label] = roleMap[sub];
    const clear = interaction.options.getBoolean('clear');
    const role = interaction.options.getRole('role');
    if (clear) {
      DB.setConfigField(gid, field, undefined);
      return replyV2(interaction, v2Notice(`✅ Cleared the **${label}**.`));
    }
    if (!role) return replyV2(interaction, v2Notice('❌ Pick a `role` or set `clear: True`.'), { ephemeral: true });
    if (role.id === gid || role.managed) {
      return replyV2(interaction, v2Notice('❌ Choose a regular assignable role.'), { ephemeral: true });
    }
    DB.setConfigField(gid, field, role.id);
    return replyV2(interaction, v2Notice(`✅ **${label}** set to <@&${role.id}>.`), { allowedMentions: { parse: [] } });
  }

  if (group === 'logs') {
    if (sub === 'ignore-role' || sub === 'ignore-user') {
      if (!isOwnerOrAdmin(interaction.member)) {
        return replyV2(interaction, v2Notice('❌ Only the owner or members with Administrator permission can manage log ignores.'), { ephemeral: true });
      }
      const action = interaction.options.getString('action', true);
      const isRole = sub === 'ignore-role';
      const field = isRole ? 'logs_ignored_role_ids' : 'logs_ignored_user_ids';
      const current = Array.isArray(cfg?.[field]) ? [...cfg[field]] : [];
      const fmtMention = (id) => (isRole ? `<@&${id}>` : `<@${id}>`);
      const kindLabel = isRole ? 'role' : 'user';

      if (action === 'list') {
        return replyV2(interaction, v2Notice(
          current.length
            ? `🔇 **Log-Ignored ${isRole ? 'Roles' : 'Users'} (${current.length}):** ${current.map(fmtMention).join(' ')}`
            : `🔇 No log-ignored ${kindLabel}s configured.`
        ), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      if (action === 'clear') {
        DB.setConfigField(gid, field, []);
        return replyV2(interaction, v2Notice(`✅ Cleared all log-ignored ${kindLabel}s.`));
      }

      const target = isRole ? interaction.options.getRole('role') : interaction.options.getUser('user');
      if (!target) {
        return replyV2(interaction, v2Notice(`❌ Pick a \`${kindLabel}\` for \`${action}\`.`), { ephemeral: true });
      }
      if (action === 'remove') {
        if (!current.includes(target.id)) {
          return replyV2(interaction, v2Notice(`⚠️ ${fmtMention(target.id)} is not currently ignored in logs.`), { ephemeral: true, allowedMentions: { parse: [] } });
        }
        DB.setConfigField(gid, field, current.filter(id => id !== target.id));
        return replyV2(interaction, v2Notice(`✅ Removed ${fmtMention(target.id)} from log ignores.`), { allowedMentions: { parse: [] } });
      }
      if (isRole && target.id === gid) {
        return replyV2(interaction, v2Notice('❌ Cannot ignore `@everyone` in logs.'), { ephemeral: true });
      }
      if (current.includes(target.id)) {
        return replyV2(interaction, v2Notice(`⚠️ ${fmtMention(target.id)} is already ignored in logs.`), { ephemeral: true, allowedMentions: { parse: [] } });
      }
      DB.setConfigField(gid, field, [...current, target.id]);
      return replyV2(interaction, v2Notice(`✅ Added ${fmtMention(target.id)} to log ignores (their changes and actions will no longer be logged).`), { allowedMentions: { parse: [] } });
    }

    const type = interaction.options.getString('type', true);
    const field = LOG_FIELD_MAP[type];
    if (sub === 'clear') {
      DB.setConfigField(gid, field, undefined);
      return replyV2(interaction, v2Notice(`✅ Disabled **${type}** logging.`));
    }
    const ch = interaction.options.getChannel('channel', true);
    DB.setConfigField(gid, field, ch.id);
    return replyV2(interaction, v2Notice(`✅ **${type}** logs will be sent to <#${ch.id}>.`));
  }
}

function buildModSlashCommands() {
  const ban = new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a member with optional duration, message purge (1m–7d), proof & appeal')
    .addUserOption(o => o.setName('user').setDescription('Member or user ID to ban').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for the ban'))
    .addStringOption(o => o.setName('duration').setDescription('Optional duration (e.g. 7d, 1d, 12h) — omit for permanent'))
    .addIntegerOption(o => o.setName('delete_messages').setDescription('Delete recent messages from this user (1m to 7d)').addChoices(...BAN_DELETE_CHOICES))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional proof screenshot/attachment'))
    .addBooleanOption(o => o.setName('appeal').setDescription('Allow the user to appeal via DM button?'));

  const unban = new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Unban a user by their Discord user ID')
    .addStringOption(o => o.setName('user_id').setDescription('Banned user ID').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for unban'));

  const softban = new SlashCommandBuilder()
    .setName('softban')
    .setDescription('Ban and immediately unban a user to purge their recent messages')
    .addUserOption(o => o.setName('user').setDescription('Member to softban').setRequired(true))
    .addIntegerOption(o => o.setName('delete_messages').setDescription('Delete recent messages range (1m to 7d)').addChoices(...BAN_DELETE_CHOICES.slice(1)))
    .addStringOption(o => o.setName('reason').setDescription('Reason for softban'));

  const kick = new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a member from the server')
    .addUserOption(o => o.setName('user').setDescription('Member to kick').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for kick'))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional proof attachment'))
    .addBooleanOption(o => o.setName('appeal').setDescription('Allow the user to appeal via DM button?'));

  const mute = new SlashCommandBuilder()
    .setName('mute')
    .setDescription('Timeout/mute a member for a duration')
    .addUserOption(o => o.setName('user').setDescription('Member to mute').setRequired(true))
    .addStringOption(o => o.setName('duration').setDescription('Duration (e.g. 10m, 1h, 1d, 7d)').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for mute'))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional proof attachment'))
    .addBooleanOption(o => o.setName('appeal').setDescription('Allow the user to appeal via DM button?'));

  const unmute = new SlashCommandBuilder()
    .setName('unmute')
    .setDescription('Remove active timeout and mute role from a member')
    .addUserOption(o => o.setName('user').setDescription('Member to unmute').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for unmute'));

  const warn = new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Issue an official warning to a member')
    .addUserOption(o => o.setName('user').setDescription('Member to warn').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for warning').setRequired(true))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional proof attachment'))
    .addBooleanOption(o => o.setName('appeal').setDescription('Allow the user to appeal via DM button?'));

  const warnings = new SlashCommandBuilder()
    .setName('warnings')
    .setDescription('View active warnings for a member')
    .addUserOption(o => o.setName('user').setDescription('Member to inspect'));

  const delwarn = new SlashCommandBuilder()
    .setName('delwarn')
    .setDescription('Remove a specific active warning by Case ID')
    .addIntegerOption(o => o.setName('case_id').setDescription('Warning Case #').setRequired(true).setMinValue(1));

  const clearwarns = new SlashCommandBuilder()
    .setName('clearwarns')
    .setDescription('Clear all active warnings for a member')
    .addUserOption(o => o.setName('user').setDescription('Member to clear').setRequired(true));

  const modlogs = new SlashCommandBuilder()
    .setName('modlogs')
    .setDescription('View paginated moderation history for a user')
    .addUserOption(o => o.setName('user').setDescription('User to inspect').setRequired(true));

  const modCase = new SlashCommandBuilder()
    .setName('case')
    .setDescription('Inspect details for a moderation Case #')
    .addIntegerOption(o => o.setName('case_id').setDescription('Case number').setRequired(true).setMinValue(1));

  const reason = new SlashCommandBuilder()
    .setName('reason')
    .setDescription('Update the reason or proof on an existing moderation Case #')
    .addIntegerOption(o => o.setName('case_id').setDescription('Case number').setRequired(true).setMinValue(1))
    .addStringOption(o => o.setName('reason').setDescription('Updated reason').setRequired(true))
    .addAttachmentOption(o => o.setName('proof').setDescription('Optional updated proof image'));

  const appeal = new SlashCommandBuilder()
    .setName('appeal')
    .setDescription('Manage punishment appeals for all moderation cases')
    .addSubcommand(s => s
      .setName('toggle')
      .setDescription('Enable or disable appeal eligibility on an existing Case #')
      .addIntegerOption(o => o.setName('case_id').setDescription('Case number').setRequired(true).setMinValue(1))
      .addBooleanOption(o => o.setName('allowed').setDescription('Allow appeal?').setRequired(true))
      .addBooleanOption(o => o.setName('send_dm').setDescription('Send/re-send DM with Appeal button if enabled'))
    )
    .addSubcommand(s => s
      .setName('accept')
      .setDescription('Approve a pending appeal (auto-unbans/unmutes/clears warn)')
      .addIntegerOption(o => o.setName('appeal_id').setDescription('Appeal ID').setRequired(true).setMinValue(1))
      .addStringOption(o => o.setName('note').setDescription('Optional staff note'))
    )
    .addSubcommand(s => s
      .setName('deny')
      .setDescription('Deny a pending appeal')
      .addIntegerOption(o => o.setName('appeal_id').setDescription('Appeal ID').setRequired(true).setMinValue(1))
      .addStringOption(o => o.setName('note').setDescription('Optional denial reason sent to user'))
    )
    .addSubcommand(s => s.setName('list').setDescription('List all pending punishment appeals'));

  const lock = new SlashCommandBuilder()
    .setName('lock')
    .setDescription('Lock a channel for @everyone')
    .addChannelOption(o => o.setName('channel').setDescription('Channel to lock (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reason').setDescription('Reason for locking'));

  const unlock = new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Unlock a channel for @everyone')
    .addChannelOption(o => o.setName('channel').setDescription('Channel to unlock (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reason').setDescription('Reason for unlocking'));

  const hide = new SlashCommandBuilder()
    .setName('hide')
    .setDescription('Hide a channel from @everyone')
    .addChannelOption(o => o.setName('channel').setDescription('Channel to hide (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reason').setDescription('Optional reason'));

  const unhide = new SlashCommandBuilder()
    .setName('unhide')
    .setDescription('Unhide a channel for @everyone and clear hide/unhide messages')
    .addChannelOption(o => o.setName('channel').setDescription('Channel to unhide (defaults to current)').addChannelTypes(...TEXT_CH))
    .addStringOption(o => o.setName('reason').setDescription('Optional reason'));

  const slowmode = new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Set or remove slowmode in a channel')
    .addStringOption(o => o.setName('duration').setDescription('e.g. 5s, 30s, 1m, 1h, or "off"').setRequired(true))
    .addChannelOption(o => o.setName('channel').setDescription('Target channel (defaults to current)').addChannelTypes(...TEXT_CH));

  const purge = new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Bulk-delete recent messages in this channel (1–100)')
    .addIntegerOption(o => o.setName('amount').setDescription('Number of messages (1–100)').setRequired(true).setMinValue(1).setMaxValue(100))
    .addUserOption(o => o.setName('user').setDescription('Only delete messages from this user'))
    .addBooleanOption(o => o.setName('bots_only').setDescription('Only delete bot messages'))
    .addStringOption(o => o.setName('contains').setDescription('Only delete messages containing this text'));

  const nick = new SlashCommandBuilder()
    .setName('nick')
    .setDescription('Change or reset a member nickname')
    .addUserOption(o => o.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(o => o.setName('nickname').setDescription('New nickname (omit to reset)'));

  const temprole = new SlashCommandBuilder()
    .setName('temprole')
    .setDescription('Temporarily assign or remove a role for one or more members')
    .addSubcommand(s => s
      .setName('add')
      .setDescription('Temporarily give a role to one or more members')
      .addRoleOption(o => o.setName('role').setDescription('Role to temporarily assign').setRequired(true))
      .addStringOption(o => o.setName('duration').setDescription('Duration (e.g. 30m, 12h, 24h, 7d)').setRequired(true))
      .addUserOption(o => o.setName('user').setDescription('Single member (or use "users" to tag many)'))
      .addStringOption(o => o.setName('users').setDescription('Multiple members (@user1 @user2 or IDs)'))
      .addStringOption(o => o.setName('reason').setDescription('Reason for temporary role'))
    )
    .addSubcommand(s => s
      .setName('remove')
      .setDescription('Remove a temporary role early from one or more members')
      .addRoleOption(o => o.setName('role').setDescription('Role to remove').setRequired(true))
      .addUserOption(o => o.setName('user').setDescription('Single member (or use "users" to tag many)'))
      .addStringOption(o => o.setName('users').setDescription('Multiple members (@user1 @user2 or IDs)'))
      .addStringOption(o => o.setName('reason').setDescription('Reason for removal'))
    )
    .addSubcommand(s => s
      .setName('list')
      .setDescription('View active temporary role timers')
      .addUserOption(o => o.setName('user').setDescription('Filter by member'))
      .addRoleOption(o => o.setName('role').setDescription('Filter by role'))
    );

  return [
    ban, unban, softban, kick, mute, unmute, warn,
    warnings, delwarn, clearwarns, modlogs, modCase, reason, appeal,
    lock, unlock, hide, unhide, slowmode, purge, nick, temprole,
  ];
}

const MOD_SLASH_NAMES = new Set([
  'ban', 'unban', 'softban', 'kick', 'mute', 'unmute', 'warn',
  'warnings', 'delwarn', 'clearwarns', 'modlogs', 'case', 'reason', 'appeal',
  'lock', 'unlock', 'hide', 'unhide', 'slowmode', 'purge', 'nick', 'temprole',
]);

async function handleModSlash(client, interaction) {
  const cmd = interaction.commandName;
  if (!MOD_SLASH_NAMES.has(cmd)) return false;

  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  if (!isModSystemEnabled(cfg)) {
    await replyV2(interaction, v2Notice('ℹ️ Server moderation & logging is currently disabled (`/setup moderation enabled:True`).'), { ephemeral: true });
    return true;
  }
  const permMap = {
    ban: P.BanMembers, unban: P.BanMembers, softban: P.BanMembers,
    kick: P.KickMembers, mute: P.ModerateMembers, unmute: P.ModerateMembers,
    warn: P.ModerateMembers, lock: P.ManageChannels, unlock: P.ManageChannels,
    hide: P.ManageChannels, unhide: P.ManageChannels,
    slowmode: P.ManageChannels, purge: P.ManageMessages, nick: P.ManageNicknames,
    temprole: P.ManageRoles,
  };
  const actionMap = {
    ban: 'ban', unban: 'ban', softban: 'ban',
    kick: 'kick',
    mute: 'mute', unmute: 'mute',
    warn: 'warn', warnings: 'warn', delwarn: 'warn', clearwarns: 'warn',
    modlogs: 'cases', case: 'cases', reason: 'cases',
    appeal: 'appeals',
    lock: 'channel', unlock: 'channel', hide: 'channel', unhide: 'channel', slowmode: 'channel',
    purge: 'purge',
    nick: 'nick',
    temprole: 'temprole',
  };

  if (!isModAuthorized(interaction.member, cfg, permMap[cmd] || P.ModerateMembers, actionMap[cmd])) {
    await replyNoModPerms(interaction, cfg);
    return true;
  }

  if (cmd === 'ban' || cmd === 'softban') {
    const user = interaction.options.getUser('user', true);
    if (await isTargetImmune(interaction.guild, user.id, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    const durStr = cmd === 'ban' ? interaction.options.getString('duration') : null;
    const durationMs = durStr ? parseDuration(durStr) : null;
    if (durStr && !durationMs) {
      await replyV2(interaction, v2Notice('❌ Invalid duration. Examples: `1d`, `7d`, `12h`.'), { ephemeral: true });
      return true;
    }
    const delSec = interaction.options.getInteger('delete_messages') ?? (cmd === 'softban' ? 86400 : 0);
    const proof = cmd === 'ban' ? interaction.options.getAttachment('proof') : null;
    const appealOpt = cmd === 'ban' ? interaction.options.getBoolean('appeal') : false;

    await interaction.deferReply();
    const res = await executeBan(interaction.guild, interaction.member, {
      targetUser: user,
      reason: reasonStr,
      durationMs,
      deleteSeconds: delSec,
      proofUrl: resolveProofUrl(proof),
      appeal: appealOpt,
      soft: cmd === 'softban',
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (cmd === 'unban') {
    const rawId = interaction.options.getString('user_id', true).trim().replace(/[<@!>]/g, '');
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    await interaction.deferReply();
    const res = await executeUnban(interaction.guild, interaction.member, { userId: rawId, reason: reasonStr });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (cmd === 'kick') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice('❌ That user is not in this server.'), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    const proof = interaction.options.getAttachment('proof');
    const appealOpt = interaction.options.getBoolean('appeal');
    await interaction.deferReply();
    const res = await executeKick(interaction.guild, interaction.member, {
      targetMember,
      reason: reasonStr,
      proofUrl: resolveProofUrl(proof),
      appeal: appealOpt,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (cmd === 'mute') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice('❌ That user is not in this server.'), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const durStr = interaction.options.getString('duration', true);
    const durationMs = parseDuration(durStr);
    if (!durationMs) {
      await replyV2(interaction, v2Notice('❌ Invalid duration. Examples: `10m`, `1h`, `1d`, `7d`.'), { ephemeral: true });
      return true;
    }
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    const proof = interaction.options.getAttachment('proof');
    const appealOpt = interaction.options.getBoolean('appeal');
    await interaction.deferReply();
    const res = await executeMute(interaction.guild, interaction.member, {
      targetMember,
      durationMs,
      reason: reasonStr,
      proofUrl: resolveProofUrl(proof),
      appeal: appealOpt,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (cmd === 'unmute') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice('❌ That user is not in this server.'), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    await interaction.deferReply();
    const res = await executeUnmute(interaction.guild, interaction.member, { targetMember, reason: reasonStr });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (cmd === 'warn') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice('❌ That user is not in this server.'), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const reasonStr = interaction.options.getString('reason', true);
    const proof = interaction.options.getAttachment('proof');
    const appealOpt = interaction.options.getBoolean('appeal');
    await interaction.deferReply();
    const res = await executeWarn(interaction.guild, interaction.member, {
      targetMember,
      reason: reasonStr,
      proofUrl: resolveProofUrl(proof),
      appeal: appealOpt,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (cmd === 'warnings') {
    const user = interaction.options.getUser('user') || interaction.user;
    const warns = DB.getActiveWarningsForUser(gid, user.id);
    const body = warns.length
      ? warns.map(w => `**#${w.case_num}** · <t:${Math.floor(w.created_at / 1000)}:d> · by <@${w.mod_id}>\n› ${w.reason}`).join('\n\n')
      : 'No active warnings.';
    await replyV2(interaction, v2ModPanel({
      title: `Active Warnings  ·  ${user.tag}`,
      body,
      footer: `${warns.length} active warning(s)`,
      accentColor: warns.length ? COLOR_WARNING : COLOR_SUCCESS,
    }), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'delwarn') {
    const caseId = interaction.options.getInteger('case_id', true);
    const c = DB.getModCase(gid, caseId);
    if (!c || c.action !== 'warn' || c.active === false) {
      await replyV2(interaction, v2Notice('❌ Active warning Case ID not found.'), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, c.target_id, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    DB.updateModCase(gid, caseId, { active: false });
    await editActionLogCase(interaction.guild, DB.getModCase(gid, caseId));
    await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'checkBlk')}  Removed warning **Case #${caseId}** for <@${c.target_id}>.`, COLOR_SUCCESS));
    return true;
  }

  if (cmd === 'clearwarns') {
    const user = interaction.options.getUser('user', true);
    if (await isTargetImmune(interaction.guild, user.id, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const count = DB.deactivateWarningsForUser(gid, user.id);
    await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'checkBlk')}  Cleared **${count}** active warning(s) for <@${user.id}>.`, COLOR_SUCCESS));
    return true;
  }

  if (cmd === 'modlogs') {
    const user = interaction.options.getUser('user', true);
    await sendModLogsCard(interaction, user);
    return true;
  }

  if (cmd === 'case') {
    const caseId = interaction.options.getInteger('case_id', true);
    const c = DB.getModCase(gid, caseId);
    if (!c) {
      await replyV2(interaction, v2Notice('❌ Case not found.'), { ephemeral: true });
      return true;
    }
    await replyV2(interaction, buildActionCasePanel(cfg, c), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'reason') {
    const caseId = interaction.options.getInteger('case_id', true);
    const newReason = interaction.options.getString('reason', true);
    const proof = interaction.options.getAttachment('proof');
    const existing = DB.getModCase(gid, caseId);
    if (!existing) {
      await replyV2(interaction, v2Notice('❌ Case not found.'), { ephemeral: true });
      return true;
    }
    const patch = { reason: newReason };
    if (proof?.url) patch.proof_url = proof.url;
    const updated = DB.updateModCase(gid, caseId, patch);
    await editActionLogCase(interaction.guild, updated);
    await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'checkBlk')}  Updated **Case #${caseId}**.`, COLOR_SUCCESS));
    return true;
  }

  if (cmd === 'appeal') {
    const sub = interaction.options.getSubcommand(true);
    if (sub === 'toggle') {
      const caseId = interaction.options.getInteger('case_id', true);
      const allowed = interaction.options.getBoolean('allowed', true);
      const sendDm = interaction.options.getBoolean('send_dm') ?? false;
      const c = DB.getModCase(gid, caseId);
      if (!c) {
        await replyV2(interaction, v2Notice(`❌ Case \`#${caseId}\` not found.`), { ephemeral: true });
        return true;
      }
      const updated = DB.updateModCase(gid, caseId, { appealable: allowed });
      await editActionLogCase(interaction.guild, updated);
      let dmNote = '';
      if (allowed && sendDm) {
        const sent = await sendPunishmentDm(interaction.guild, updated);
        dmNote = sent ? ' · DM sent with Appeal button.' : ' · Could not DM user (DMs closed).';
      }
      await replyV2(interaction, v2Notice(
        `${getEmoji(cfg, 'checkBlk')}  Appeals for **Case #${caseId}** set to **${allowed ? 'Enabled' : 'Disabled'}**${dmNote}`,
        COLOR_SUCCESS
      ));
      return true;
    }
    if (sub === 'accept' || sub === 'deny') {
      const appealId = interaction.options.getInteger('appeal_id', true);
      const note = interaction.options.getString('note') || null;
      await interaction.deferReply({ ephemeral: true });
      const res = await resolveAppealDecision(interaction.guild, interaction.user.id, appealId, sub === 'accept', note);
      if (!res.ok) {
        await replyV2(interaction, v2Notice(`❌ ${res.error}`, COLOR_DANGER), { ephemeral: true });
        return true;
      }
      await replyV2(interaction, v2Notice(
        `${getEmoji(cfg, sub === 'accept' ? 'checkBlk' : 'cross')}  Appeal **#${appealId}** ${sub === 'accept' ? 'approved' : 'denied'}.`,
        sub === 'accept' ? COLOR_SUCCESS : COLOR_DANGER
      ), { ephemeral: true });
      return true;
    }
    if (sub === 'list') {
      const pending = DB.getPendingAppeals(gid);
      const body = pending.length
        ? pending.slice(0, 15).map(a => `**#${a.id}** · Case \`#${a.case_num}\` (${a.action}) · <@${a.user_id}> · <t:${Math.floor(a.created_at / 1000)}:R>`).join('\n')
        : 'No pending appeals.';
      await replyV2(interaction, v2ModPanel({
        title: `${getEmoji(cfg, 'modMail')}  Pending Appeals`,
        body,
        footer: `${pending.length} pending`,
      }), { ephemeral: true, allowedMentions: { parse: [] } });
      return true;
    }
  }

  if (cmd === 'lock' || cmd === 'unlock') {
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    await interaction.deferReply();
    const panel = await executeChannelLock(interaction.guild, interaction.member, ch, cmd === 'lock', reasonStr);
    await replyV2(interaction, panel);
    return true;
  }

  if (cmd === 'hide' || cmd === 'unhide') {
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';
    const hideFlag = cmd === 'hide';
    await interaction.deferReply();
    const panel = await executeChannelVisibility(interaction.guild, interaction.member, ch, hideFlag, reasonStr);
    if (hideFlag) {
      const sent = await replyV2(interaction, panel, { fetchReply: true });
      saveHideMessages(gid, ch.id, {
        msgChannelId: interaction.channel.id,
        hideCmdMsgId: null,
        hideReplyMsgId: sent?.id || null,
      });
    } else {
      await cleanupHideMessages(interaction.guild, ch.id);
      await replyV2(interaction, panel);
      setTimeout(() => interaction.deleteReply().catch(() => {}), 2000);
    }
    return true;
  }

  if (cmd === 'slowmode') {
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    const raw = interaction.options.getString('duration', true).trim().toLowerCase();
    const sec = (raw === 'off' || raw === '0') ? 0 : Math.floor((parseDuration(raw) || 0) / 1000);
    if (raw !== 'off' && raw !== '0' && (sec <= 0 || sec > 21600)) {
      await replyV2(interaction, v2Notice('❌ Slowmode must be `off` or between `1s` and `6h`.'), { ephemeral: true });
      return true;
    }
    await ch.setRateLimitPerUser(sec, `Slowmode by ${interaction.user.tag}`).catch(() => {});
    await replyV2(interaction, v2Notice(`${getEmoji(cfg, 'checkBlk')}  Slowmode set to **${sec ? `${sec}s` : 'Off'}** in <#${ch.id}>.`, COLOR_SUCCESS));
    return true;
  }

  if (cmd === 'purge') {
    const amount = interaction.options.getInteger('amount', true);
    const user = interaction.options.getUser('user');
    const botsOnly = interaction.options.getBoolean('bots_only') ?? false;
    const contains = interaction.options.getString('contains');
    await interaction.deferReply({ ephemeral: true });
    const res = await executePurge(interaction.guild, interaction.member, interaction.channel, amount, { user, botsOnly, contains });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER), { ephemeral: true });
    return true;
  }

  if (cmd === 'nick') {
    const user = interaction.options.getUser('user', true);
    const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!targetMember) {
      await replyV2(interaction, v2Notice('❌ That user is not in this server.'), { ephemeral: true });
      return true;
    }
    if (await isTargetImmune(interaction.guild, targetMember, cfg)) {
      await replyImmuneBlocked(interaction, cfg);
      return true;
    }
    const h = checkHierarchy(interaction.guild, interaction.member, targetMember);
    if (!h.ok) {
      await replyV2(interaction, v2Notice(`❌ ${h.reason}`, COLOR_DANGER), { ephemeral: true });
      return true;
    }
    const newNick = interaction.options.getString('nickname')?.trim() || null;
    await targetMember.setNickname(newNick, `Changed by ${interaction.user.tag}`);
    await replyV2(interaction, v2Notice(
      newNick
        ? `${getEmoji(cfg, 'checkBlk')}  Changed <@${user.id}>'s nickname to \`${newNick}\`.`
        : `${getEmoji(cfg, 'checkBlk')}  Reset <@${user.id}>'s nickname.`,
      COLOR_SUCCESS
    ), { allowedMentions: { parse: [] } });
    return true;
  }

  if (cmd === 'temprole') {
    const sub = interaction.options.getSubcommand(true);

    if (sub === 'list') {
      const userOpt = interaction.options.getUser('user');
      const roleOpt = interaction.options.getRole('role');
      await replyV2(interaction, buildTempRoleListPanel(interaction.guild, {
        filterUserId: userOpt?.id || null,
        filterRoleId: roleOpt?.id || null,
      }), { allowedMentions: { parse: [] } });
      return true;
    }

    const role = interaction.options.getRole('role', true);
    const singleUser = interaction.options.getUser('user');
    const multiRaw = interaction.options.getString('users') || '';
    const reasonStr = interaction.options.getString('reason') || 'No reason provided.';

    const ids = [];
    if (singleUser) ids.push(singleUser.id);
    for (const m of multiRaw.matchAll(/<@!?(\d{17,20})>|(?<!\d)(\d{17,20})(?!\d)/g)) {
      ids.push(m[1] || m[2]);
    }
    const targetIds = [...new Set(ids)];
    if (!targetIds.length) {
      await replyV2(interaction, v2Notice('❌ Select a `user` or enter one or more mentions/IDs in `users`.'), { ephemeral: true });
      return true;
    }

    if (sub === 'remove') {
      await interaction.deferReply();
      const res = await executeTempRoleRemove(interaction.guild, interaction.member, {
        role,
        targetIds,
        reason: reasonStr,
      });
      await replyV2(interaction, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER), {
        allowedMentions: { parse: [] },
      });
      return true;
    }

    const durStr = interaction.options.getString('duration', true);
    const durationMs = parseDuration(durStr);
    if (!durationMs) {
      await replyV2(interaction, v2Notice('❌ Invalid duration. Examples: `30m`, `12h`, `24h`, `7d`.'), { ephemeral: true });
      return true;
    }

    await interaction.deferReply();
    const res = await executeTempRoleAdd(interaction.guild, interaction.member, {
      role,
      durationMs,
      targetIds,
      reason: reasonStr,
    });
    await replyV2(interaction, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER), {
      allowedMentions: { parse: [] },
    });
    return true;
  }

  return false;
}

module.exports = {
  attachModAndLogSetupGroups,
  handleSetupModAndLogsSlash,
  buildModSlashCommands,
  handleModSlash,
};
