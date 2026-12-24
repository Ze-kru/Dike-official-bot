'use strict';

const {
  PermissionFlagsBits: P,
  ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
  ComponentType,
} = require('discord.js');
const DB = require('../../db');
const {
  COLOR_SUCCESS, COLOR_WARNING, COLOR_DANGER, COLOR_INFO, PREFIX,
} = require('../constants');
const {
  parseDuration, fmtDuration, getEmoji, getStyleEmoji, getEmbedColor, parseEmojiObject, isMinimalStyle, isModSystemEnabled,
  spacedTitle, spacedSubtitle, loopDivider, isOwner, isOwnerOrAdmin,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2ModPanel, v2Notice, v2Payload, replyV2, sendV2,
} = require('../v2');
const {
  markModHandled, logActionCase, editActionLogCase,
} = require('./logging');

const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000;
const STAFF_ACTION_ORDER = ['mute', 'warn', 'cases', 'kick', 'ban', 'channel', 'purge', 'nick', 'temprole', 'appeals'];
const STAFF_ACTION_META = Object.freeze({
  mute:     { key: 'mute',     label: 'Mute & Unmute',          desc: '/mute, /unmute, -mute, -timeout',              defaultAllowed: true,  emojiKey: 'modMute' },
  warn:     { key: 'warn',     label: 'Warn & Warnings',        desc: '/warn, /warnings, /delwarn, /clearwarns',      defaultAllowed: true,  emojiKey: 'modWarn' },
  cases:    { key: 'cases',    label: 'Modlogs, Case & Reason', desc: '/modlogs, /case, /reason',                     defaultAllowed: true,  emojiKey: 'modInfo' },
  kick:     { key: 'kick',     label: 'Kick Members',           desc: '/kick, -kick',                                 defaultAllowed: false, emojiKey: 'modKick' },
  ban:      { key: 'ban',      label: 'Ban, Softban & Unban',   desc: '/ban, /softban, /unban',                       defaultAllowed: false, emojiKey: 'modBanRed' },
  channel:  { key: 'channel',  label: 'Lock, Hide & Slowmode',  desc: '/lock, /unlock, /hide, /unhide, /slowmode',    defaultAllowed: false, emojiKey: 'modLock' },
  purge:    { key: 'purge',    label: 'Purge Messages',         desc: '/purge, -purge',                               defaultAllowed: false, emojiKey: 'modDelete' },
  nick:     { key: 'nick',     label: 'Manage Nicknames',       desc: '/nick, -nick',                                 defaultAllowed: false, emojiKey: 'roles' },
  temprole: { key: 'temprole', label: 'Temporary Roles',        desc: '/temprole, -temprole',                         defaultAllowed: false, emojiKey: 'roles' },
  appeals:  { key: 'appeals',  label: 'Review Appeals',         desc: '/appeal toggle/accept/deny & appeal buttons',  defaultAllowed: false, emojiKey: 'modMail' },
});
const BAN_DELETE_CHOICES = [
  { name: "Don't delete messages", value: 0 },
  { name: '1 minute', value: 60 },
  { name: '5 minutes', value: 300 },
  { name: '15 minutes', value: 900 },
  { name: '30 minutes', value: 1800 },
  { name: '1 hour', value: 3600 },
  { name: '6 hours', value: 21600 },
  { name: '12 hours', value: 43200 },
  { name: '1 day', value: 86400 },
  { name: '3 days', value: 259200 },
  { name: '7 days', value: 604800 },
];

let modSweeperTimer = null;

function getSetupAdminRoleIds(cfg) {
  const ids = new Set();
  if (cfg?.mod_admin_role_id) ids.add(cfg.mod_admin_role_id);
  if (Array.isArray(cfg?.setup_admin_role_ids)) {
    for (const id of cfg.setup_admin_role_ids) {
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

function isModAdmin(member, cfg) {
  if (!member) return false;
  if (isOwner(member.id) || isOwnerOrAdmin(member)) return true;
  const adminRoleIds = getSetupAdminRoleIds(cfg);
  return adminRoleIds.some(rid => member.roles?.cache?.has(rid));
}

function getStaffModActions(cfg) {
  const raw = cfg?.mod_staff_actions || {};
  const out = {};
  for (const key of STAFF_ACTION_ORDER) {
    out[key] = typeof raw[key] === 'boolean' ? raw[key] : STAFF_ACTION_META[key].defaultAllowed;
  }
  return out;
}

function isStaffMember(member, cfg) {
  if (!member) return false;
  return Boolean(
    (cfg?.mod_role_id && member.roles?.cache?.has(cfg.mod_role_id))
    || (cfg?.staff_role_id && member.roles?.cache?.has(cfg.staff_role_id))
  );
}

function isModAuthorized(member, cfg, requiredPerm = null, actionKey = null) {
  if (!member) return false;
  if (isModAdmin(member, cfg)) return true;
  if (isStaffMember(member, cfg)) {
    if (!actionKey) return true;
    return Boolean(getStaffModActions(cfg)[actionKey]);
  }
  if (requiredPerm && member.permissions?.has(requiredPerm)) return true;
  return false;
}

function buildStaffActionsPanel(guild, cfg = null, ownerId = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const minimal = isMinimalStyle(cfg);
  const actions = getStaffModActions(cfg);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const adminRoles = getSetupAdminRoleIds(cfg);

  const inner = [
    v2Text(
      minimal
        ? `${getEmoji(cfg, 'modHammer')}   **staff action permissions**\n-# toggle which moderation actions staffs can use`
        : `## ${spacedTitle(cfg, 'Staff Action Permissions', 'modHammer')}\n> ${spacedSubtitle(cfg, 'Toggle which moderation actions Staffs can use')}`
    ),
    v2Separator(!minimal, 1),
  ];

  for (const key of STAFF_ACTION_ORDER) {
    const meta = STAFF_ACTION_META[key];
    const allowed = Boolean(actions[key]);
    const icon = getEmoji(cfg, meta.emojiKey);
    const line = `${icon}   **${minimal ? meta.label.toLowerCase() : meta.label}**\n-# ${minimal ? meta.desc.toLowerCase() : meta.desc}`;

    const btn = new ButtonBuilder()
      .setCustomId(`modact:toggle:${guild.id}:${ownerId || '0'}:${key}`)
      .setLabel(minimal ? (allowed ? 'on' : 'off') : (allowed ? 'On' : 'Off'))
      .setStyle(allowed ? ButtonStyle.Success : ButtonStyle.Secondary);
    const emojiObj = parseEmojiObject(minimal ? getEmoji(cfg, allowed ? 'checkBlk' : 'cross') : icon);
    if (emojiObj) {
      try { btn.setEmoji(emojiObj); } catch (_) {}
    }
    inner.push(v2Section([line], btn.toJSON()));
  }

  const adminText = adminRoles.length ? adminRoles.map(id => `<@&${id}>`).join(' ') : (minimal ? '*administrators only*' : '*Discord Administrators only*');
  inner.push(
    v2Separator(true, 1),
    v2Text(
      minimal
        ? `**dike admins**  ·  ${adminText}\n-# staff roles (${cfg?.mod_role_id ? `<@&${cfg.mod_role_id}>` : cfg?.staff_role_id ? `<@&${cfg.staff_role_id}>` : 'not set'}) obey toggles live`
        : `${sp}   **Dike Admins (full actions + can edit Staff actions)** ⋮ ${adminText}\n` +
          `${loopDivider(cfg)}\n` +
          `-# Staff roles (${cfg?.mod_role_id ? `<@&${cfg.mod_role_id}>` : cfg?.staff_role_id ? `<@&${cfg.staff_role_id}>` : 'not set'}) obey these toggles immediately`
    )
  );

  return [v2Container(inner, getEmbedColor(cfg))];
}

async function handleStaffActionToggleButton(interaction) {
  if (!interaction.isButton() || !interaction.customId?.startsWith('modact:toggle:')) return false;
  const parts = interaction.customId.split(':');
  const guildId = parts[2];
  const ownerId = parts.length >= 5 ? parts[3] : null;
  const actionKey = parts.length >= 5 ? parts[4] : parts[3];
  if (!interaction.guild || interaction.guild.id !== guildId || !STAFF_ACTION_META[actionKey]) return true;

  if (ownerId && ownerId !== '0' && interaction.user.id !== ownerId) {
    await replyV2(interaction, v2Notice(`❌ Only <@${ownerId}> can use this menu. Run \`/setup action\` yourself.`, COLOR_DANGER), {
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    return true;
  }

  const cfg = DB.getConfig(guildId);
  if (!isModSystemEnabled(cfg)) {
    await replyV2(interaction, v2Notice('ℹ️ Server moderation & logging is currently disabled (`/setup moderation enabled:True`).'), { ephemeral: true });
    return true;
  }
  if (!isModAdmin(interaction.member, cfg)) {
    await replyV2(interaction, v2Notice('❌ Only Dike Admins or the Server Owner can edit staff moderation actions.', COLOR_DANGER), { ephemeral: true });
    return true;
  }

  const cur = getStaffModActions(cfg);
  const nextMap = { ...cur, [actionKey]: !cur[actionKey] };
  DB.setConfigField(guildId, 'mod_staff_actions', nextMap);

  await interaction.update(v2Payload(buildStaffActionsPanel(interaction.guild, null, ownerId || interaction.user.id), {
    allowedMentions: { parse: [] },
    guildId,
  })).catch(() => {});
  return true;
}

function noModPermsPayload(cfg, ephemeral = true) {
  const icon = getEmoji(cfg, 'modNoPerms');
  return {
    components: v2Notice(`${icon}  You don't have permission to use moderation commands.`, COLOR_DANGER),
    ephemeral,
  };
}

async function replyNoModPerms(target, cfg) {
  const p = noModPermsPayload(cfg, typeof target.deferReply === 'function');
  return replyV2(target, p.components, { ephemeral: p.ephemeral });
}

async function isTargetImmune(guild, targetMemberOrId, cfg) {
  const immuneIds = Array.isArray(cfg?.mod_immune_role_ids) ? cfg.mod_immune_role_ids : [];
  if (!immuneIds.length || !guild || !targetMemberOrId) return false;
  const member = typeof targetMemberOrId === 'string'
    ? await guild.members.fetch(targetMemberOrId).catch(() => null)
    : targetMemberOrId;
  if (!member?.roles?.cache) return false;
  return immuneIds.some(rid => member.roles.cache.has(rid));
}

async function replyImmuneBlocked(target, cfg) {
  const icon = getEmoji(cfg, 'modNoPerms');
  const payload = v2Notice(`${icon}  You don't have permission to moderate this user.`, COLOR_DANGER);
  const isSlash = typeof target.deferReply === 'function';
  const sent = await replyV2(target, payload, { ephemeral: false, fetchReply: true, allowedMentions: { parse: [] } });
  setTimeout(() => {
    if (isSlash) {
      target.deleteReply().catch(() => {});
    } else {
      sent?.delete?.().catch(() => {});
    }
  }, 3000);
  return sent;
}

function defaultAppealFor(cfg, action) {
  return Boolean(cfg?.mod_appeal_defaults?.[action]);
}

function checkHierarchy(guild, modMember, targetMember) {
  if (!targetMember) return { ok: true };
  const cfg = DB.getConfig(guild.id);
  if (Array.isArray(cfg?.mod_immune_role_ids) && cfg.mod_immune_role_ids.some(rid => targetMember.roles?.cache?.has(rid))) {
    return { ok: false, immune: true, reason: "You don't have permission to moderate this user." };
  }
  if (targetMember.id === modMember.id) return { ok: false, reason: 'You cannot target yourself.' };
  if (targetMember.id === guild.client.user?.id) return { ok: false, reason: 'You cannot moderate the bot.' };
  if (targetMember.id === guild.ownerId) return { ok: false, reason: 'You cannot moderate the server owner.' };

  if (!isOwner(modMember.id) && modMember.id !== guild.ownerId) {
    if (targetMember.roles.highest.position >= modMember.roles.highest.position) {
      return { ok: false, reason: 'Target has an equal or higher role than you.' };
    }
  }
  const me = guild.members.me;
  if (me && targetMember.roles.highest.position >= me.roles.highest.position) {
    return { ok: false, reason: 'My highest role must sit above the target to moderate them.' };
  }
  return { ok: true };
}

function resolveProofUrl(proofAttachment = null, proofUrlArg = null) {
  if (proofAttachment?.url) return proofAttachment.url;
  if (proofUrlArg && /^https?:\/\/\S+$/i.test(proofUrlArg.trim())) return proofUrlArg.trim();
  return null;
}

function isImageUrl(url) {
  return Boolean(url && /^https?:\/\/.+\.(?:png|jpe?g|gif|webp)(?:\?.*)?$/i.test(url));
}

// ── DM Receipt + Appeal Button ──────────────────────────────────
async function sendPunishmentDm(guild, caseEntry) {
  const cfg = DB.getConfig(guild.id);
  const user = await guild.client.users.fetch(caseEntry.target_id).catch(() => null);
  if (!user) return false;

  const actionNames = { ban: 'Banned', mute: 'Muted', warn: 'Warned', kick: 'Kicked', softban: 'Softbanned' };
  const label = actionNames[caseEntry.action] || caseEntry.action;
  const reasonText = caseEntry.reason || 'No reason provided.';

  const lines = [
    `**Action** ⋮ **${label}**`,
    caseEntry.duration_ms
      ? `**Duration** ⋮ **${fmtDuration(caseEntry.duration_ms)}**${caseEntry.expires_at ? `  *(ends <t:${Math.floor(caseEntry.expires_at / 1000)}:R>)*` : ''}`
      : null,
    '',
    `**Reason**`,
    `> *${reasonText}*`,
  ].filter(v => v !== null);

  if (caseEntry.proof_url && !isImageUrl(caseEntry.proof_url)) {
    lines.push('', `**Proof** ⋮ ${caseEntry.proof_url}`);
  }

  const innerRows = [];
  if (caseEntry.appealable && cfg?.mod_appeal_channel_id) {
    const appealActionWords = { ban: 'Ban', mute: 'Mute', warn: 'Warning', kick: 'Kick', softban: 'Softban' };
    innerRows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`mod_app:open:${guild.id}:${caseEntry.case_num}`)
        .setLabel(`Appeal ${appealActionWords[caseEntry.action] || 'Punishment'}`)
        .setStyle(ButtonStyle.Secondary)
    ));
  }

  const sent = await sendV2(user, v2ModPanel({
    title: `Moderation Notice  ·  You Were ${label}`,
    subtitle: `Server: ${guild.name}  ·  Case #${caseEntry.case_num}`,
    body: lines.join('\n'),
    imageUrl: isImageUrl(caseEntry.proof_url) ? caseEntry.proof_url : null,
    footer: innerRows.length
      ? 'If you believe this action was a mistake, submit an appeal below.'
      : `${guild.name} Moderation`,
    innerRows,
    accentColor: caseEntry.action === 'warn' || caseEntry.action === 'mute' ? COLOR_WARNING : COLOR_DANGER,
  })).catch(() => null);

  return Boolean(sent);
}

// ── Core Punishment Executors ───────────────────────────────────
async function executeBan(guild, modMember, {
  targetUser, reason = 'No reason provided.', durationMs = null,
  deleteSeconds = 0, proofUrl = null, appeal = null, soft = false,
}) {
  const cfg = DB.getConfig(guild.id);
  const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
  const h = checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };

  if (targetMember && !targetMember.bannable) {
    return { ok: false, error: 'Discord prevents me from banning this user (missing Ban Members permission or role position).' };
  }

  const appealable = soft ? false : (typeof appeal === 'boolean' ? appeal : defaultAppealFor(cfg, 'ban'));
  const expiresAt = (!soft && durationMs) ? (Date.now() + durationMs) : null;

  const entry = DB.addModCase({
    guildId: guild.id,
    action: soft ? 'softban' : 'ban',
    targetId: targetUser.id,
    targetTag: targetUser.tag || targetUser.username || targetUser.id,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    durationMs: soft ? null : durationMs,
    expiresAt,
    proofUrl,
    appealable,
    active: !soft,
  });

  const dmSent = await sendPunishmentDm(guild, entry);

  markModHandled(guild.id, 'ban', targetUser.id);
  await guild.bans.create(targetUser.id, {
    deleteMessageSeconds: Math.max(0, Math.min(604800, Number(deleteSeconds) || 0)),
    reason: `Case #${entry.case_num} by ${modMember.user.tag}: ${reason}`,
  });

  if (soft) {
    markModHandled(guild.id, 'unban', targetUser.id);
    await guild.bans.remove(targetUser.id, `Softban Case #${entry.case_num}`).catch(() => {});
  } else if (expiresAt) {
    DB.addModTimer({ guildId: guild.id, userId: targetUser.id, kind: 'ban', caseNum: entry.case_num, expiresAt });
  }

  await logActionCase(guild, entry);

  return {
    ok: true,
    caseEntry: entry,
    dmSent,
    panel: v2ModPanel({
      title: `Case #${entry.case_num}  ·  Member ${soft ? 'Softbanned' : 'Banned'}`,
      subtitle: `Moderator: ${modMember.user.tag}`,
      body:
        `**Target** ⋮ <@${targetUser.id}>  *(\`${targetUser.tag || targetUser.id}\`)*\n` +
        `**Duration** ⋮ ${entry.duration_ms ? `**${fmtDuration(entry.duration_ms)}**  *(expires <t:${Math.floor(entry.expires_at / 1000)}:R>)*` : '**Permanent**'}\n` +
        (deleteSeconds > 0 ? `**Purged** ⋮ *Last ${fmtDuration(deleteSeconds * 1000)}*\n` : '') +
        `\n**Reason**\n> *${entry.reason}*`,
      footer: `${!soft ? `Appealable: ${entry.appealable ? 'Yes' : 'No'}  ·  ` : ''}DM Receipt: ${dmSent ? 'Sent' : 'Closed / Failed'}`,
      accentColor: COLOR_DANGER,
    }),
  };
}

async function executeUnban(guild, modMember, { userId, reason = 'No reason provided.' }) {
  const cfg = DB.getConfig(guild.id);
  const banInfo = await guild.bans.fetch(userId).catch(() => null);
  if (!banInfo) return { ok: false, error: `User \`${userId}\` is not currently banned.` };

  markModHandled(guild.id, 'unban', userId);
  await guild.bans.remove(userId, `By ${modMember.user.tag}: ${reason}`);
  DB.deleteModTimer(guild.id, userId, 'ban');

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'unban',
    targetId: userId,
    targetTag: banInfo.user?.tag || userId,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  await logActionCase(guild, entry);

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `Case #${entry.case_num}  ·  Member Unbanned`,
      subtitle: `Moderator: ${modMember.user.tag}`,
      body:
        `**Target** ⋮ <@${userId}>  *(\`${banInfo.user?.tag || userId}\`)*\n\n` +
        `**Reason**\n> *${entry.reason}*`,
      accentColor: COLOR_SUCCESS,
    }),
  };
}

async function executeKick(guild, modMember, { targetMember, reason = 'No reason provided.', proofUrl = null, appeal = null }) {
  const cfg = DB.getConfig(guild.id);
  const h = checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };
  if (!targetMember.kickable) return { ok: false, error: 'I lack Kick Members permission or role height to kick this user.' };

  const appealable = typeof appeal === 'boolean' ? appeal : defaultAppealFor(cfg, 'kick');
  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'kick',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    proofUrl,
    appealable,
    active: false,
  });

  const dmSent = await sendPunishmentDm(guild, entry);
  markModHandled(guild.id, 'kick', targetMember.id);
  await targetMember.kick(`Case #${entry.case_num} by ${modMember.user.tag}: ${reason}`);
  await logActionCase(guild, entry);

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `Case #${entry.case_num}  ·  Member Kicked`,
      subtitle: `Moderator: ${modMember.user.tag}`,
      body:
        `**Target** ⋮ <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n\n` +
        `**Reason**\n> *${entry.reason}*`,
      footer: `Appealable: ${entry.appealable ? 'Yes' : 'No'}  ·  DM Receipt: ${dmSent ? 'Sent' : 'Closed / Failed'}`,
      accentColor: COLOR_DANGER,
    }),
  };
}

async function executeMute(guild, modMember, {
  targetMember, durationMs, reason = 'No reason provided.', proofUrl = null, appeal = null,
}) {
  const cfg = DB.getConfig(guild.id);
  const h = checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };
  if (!durationMs || durationMs < 60_000) {
    return { ok: false, error: 'Duration must be at least `1m` (e.g. `10m`, `1h`, `1d`, `7d`).' };
  }

  const useRole = durationMs > MAX_TIMEOUT_MS || Boolean(cfg?.mod_mute_role_id);
  const muteRoleId = cfg?.mod_mute_role_id || null;

  if (durationMs > MAX_TIMEOUT_MS && !muteRoleId) {
    return {
      ok: false,
      error: 'Discord timeouts cap at **28 days**. Set a dedicated mute role via `/setup mod mute-role` for longer mutes.',
    };
  }

  const expiresAt = Date.now() + durationMs;
  const appealable = typeof appeal === 'boolean' ? appeal : defaultAppealFor(cfg, 'mute');

  if (muteRoleId) {
    const role = guild.roles.cache.get(muteRoleId) || await guild.roles.fetch(muteRoleId).catch(() => null);
    if (!role) return { ok: false, error: 'Configured mute role no longer exists. Re-set `/setup mod mute-role`.' };
    await targetMember.roles.add(role, `Mute by ${modMember.user.tag}: ${reason}`);
  }
  if (durationMs <= MAX_TIMEOUT_MS && targetMember.moderatable) {
    await targetMember.timeout(durationMs, `Mute by ${modMember.user.tag}: ${reason}`).catch(() => {});
  } else if (!useRole && !targetMember.moderatable) {
    return { ok: false, error: 'I lack Moderate Members permission or role height to timeout this user.' };
  }

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'mute',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    durationMs,
    expiresAt,
    proofUrl,
    appealable,
    active: true,
  });

  if (muteRoleId) {
    DB.addModTimer({ guildId: guild.id, userId: targetMember.id, kind: 'mute', caseNum: entry.case_num, roleId: muteRoleId, expiresAt });
  }

  const dmSent = await sendPunishmentDm(guild, entry);
  await logActionCase(guild, entry);

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `Case #${entry.case_num}  ·  Member Muted`,
      subtitle: `Moderator: ${modMember.user.tag}`,
      body:
        `**Target** ⋮ <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n` +
        `**Duration** ⋮ **${fmtDuration(durationMs)}**  *(expires <t:${Math.floor(expiresAt / 1000)}:R>)*\n\n` +
        `**Reason**\n> *${entry.reason}*`,
      footer: `Appealable: ${entry.appealable ? 'Yes' : 'No'}  ·  DM Receipt: ${dmSent ? 'Sent' : 'Closed / Failed'}`,
      accentColor: COLOR_WARNING,
    }),
  };
}

async function executeUnmute(guild, modMember, { targetMember, reason = 'No reason provided.' }) {
  const cfg = DB.getConfig(guild.id);
  const muteRoleId = cfg?.mod_mute_role_id || null;
  const hasTimeout = Boolean(targetMember.communicationDisabledUntilTimestamp && targetMember.communicationDisabledUntilTimestamp > Date.now());
  const hasRole = Boolean(muteRoleId && targetMember.roles.cache.has(muteRoleId));

  if (!hasTimeout && !hasRole) {
    return { ok: false, error: `<@${targetMember.id}> is not currently muted or timed out.` };
  }

  if (hasTimeout && targetMember.moderatable) {
    await targetMember.timeout(null, `Unmuted by ${modMember.user.tag}: ${reason}`).catch(() => {});
  }
  if (hasRole) {
    await targetMember.roles.remove(muteRoleId, `Unmuted by ${modMember.user.tag}: ${reason}`).catch(() => {});
  }
  DB.deleteModTimer(guild.id, targetMember.id, 'mute');

  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'unmute',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  await logActionCase(guild, entry);

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `Case #${entry.case_num}  ·  Member Unmuted`,
      subtitle: `Moderator: ${modMember.user.tag}`,
      body:
        `**Target** ⋮ <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n\n` +
        `**Reason**\n> *${entry.reason}*`,
      accentColor: COLOR_SUCCESS,
    }),
  };
}

async function executeWarn(guild, modMember, { targetMember, reason, proofUrl = null, appeal = null }) {
  const cfg = DB.getConfig(guild.id);
  const h = checkHierarchy(guild, modMember, targetMember);
  if (!h.ok) return { ok: false, error: h.reason };

  const appealable = typeof appeal === 'boolean' ? appeal : defaultAppealFor(cfg, 'warn');
  const entry = DB.addModCase({
    guildId: guild.id,
    action: 'warn',
    targetId: targetMember.id,
    targetTag: targetMember.user.tag,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    proofUrl,
    appealable,
    active: true,
  });

  const activeWarns = DB.getActiveWarningsForUser(guild.id, targetMember.id).length;
  const dmSent = await sendPunishmentDm(guild, entry);
  await logActionCase(guild, entry);

  return {
    ok: true,
    caseEntry: entry,
    panel: v2ModPanel({
      title: `Case #${entry.case_num}  ·  Member Warned`,
      subtitle: `Moderator: ${modMember.user.tag}`,
      body:
        `**Target** ⋮ <@${targetMember.id}>  *(\`${targetMember.user.tag}\`)*\n` +
        `**Active Warnings** ⋮ **${activeWarns}**\n\n` +
        `**Reason**\n> *${entry.reason}*`,
      footer: `Appealable: ${entry.appealable ? 'Yes' : 'No'}  ·  DM Receipt: ${dmSent ? 'Sent' : 'Closed / Failed'}`,
      accentColor: COLOR_WARNING,
    }),
  };
}

async function executeChannelLock(guild, modMember, channel, lock = true, reason = 'No reason provided.') {
  const cfg = DB.getConfig(guild.id);
  await channel.permissionOverwrites.edit(guild.roles.everyone, {
    SendMessages: lock ? false : null,
    SendMessagesInThreads: lock ? false : null,
  }, { reason: `${lock ? 'Locked' : 'Unlocked'} by ${modMember.user.tag}: ${reason}` });

  const entry = DB.addModCase({
    guildId: guild.id,
    action: lock ? 'lock' : 'unlock',
    targetId: channel.id,
    targetTag: `#${channel.name}`,
    modId: modMember.id,
    modTag: modMember.user.tag,
    reason,
    active: false,
  });
  await logActionCase(guild, entry);

  return v2ModPanel({
    title: `${getEmoji(cfg, lock ? 'modLock' : 'modUnlock')}  Channel ${lock ? 'Locked' : 'Unlocked'}`,
    body: `**Channel** ⋮ <#${channel.id}>\n**Reason** ⋮ ${reason}`,
    footer: `Case #${entry.case_num}`,
    accentColor: lock ? COLOR_WARNING : COLOR_SUCCESS,
  });
}

function saveHideMessages(guildId, channelId, info) {
  const map = { ...(DB.getConfig(guildId)?.hidden_channel_msgs || {}) };
  if (info) map[channelId] = info;
  else delete map[channelId];
  DB.setConfigField(guildId, 'hidden_channel_msgs', map);
}

async function cleanupHideMessages(guild, channelId) {
  const map = DB.getConfig(guild.id)?.hidden_channel_msgs || {};
  const saved = map[channelId];
  if (!saved) return;
  saveHideMessages(guild.id, channelId, null);

  const msgChId = saved.msgChannelId || channelId;
  const ch = guild.channels.cache.get(msgChId) || await guild.channels.fetch(msgChId).catch(() => null);
  if (!ch?.isTextBased?.()) return;

  for (const mid of [saved.hideCmdMsgId, saved.hideReplyMsgId]) {
    if (!mid) continue;
    const msg = await ch.messages.fetch(mid).catch(() => null);
    if (msg) await msg.delete().catch(() => {});
  }
}

async function executeChannelVisibility(guild, modMember, channel, hide = true, reason = 'No reason provided.') {
  const cfg = DB.getConfig(guild.id);
  await channel.permissionOverwrites.edit(guild.roles.everyone, {
    ViewChannel: hide ? false : null,
  }, { reason: `${hide ? 'Hidden' : 'Unhidden'} by ${modMember.user.tag}: ${reason}` });

  return v2ModPanel({
    title: `${getEmoji(cfg, hide ? 'modLock' : 'modUnlock')}  Channel ${hide ? 'Hidden' : 'Unhidden'}`,
    body: `**Channel** ⋮ <#${channel.id}>${reason && reason !== 'No reason provided.' ? `\n**Reason** ⋮ ${reason}` : ''}`,
    footer: `By ${modMember.user.tag}`,
    accentColor: hide ? COLOR_WARNING : COLOR_SUCCESS,
  });
}

async function executePurge(guild, modMember, channel, amount, { user = null, botsOnly = false, contains = null } = {}) {
  const cfg = DB.getConfig(guild.id);
  const clamped = Math.max(1, Math.min(100, Number(amount) || 10));
  const fetched = await channel.messages.fetch({ limit: Math.min(100, clamped + 1) }).catch(() => null);
  if (!fetched) return { ok: false, error: 'Could not fetch messages in this channel.' };

  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
  let candidates = [...fetched.values()].filter(m => m.createdTimestamp > cutoff);
  if (user) candidates = candidates.filter(m => m.author?.id === user.id);
  if (botsOnly) candidates = candidates.filter(m => m.author?.bot);
  if (contains) {
    const q = contains.toLowerCase();
    candidates = candidates.filter(m => (m.content || '').toLowerCase().includes(q));
  }
  candidates = candidates.slice(0, clamped);
  if (!candidates.length) return { ok: false, error: 'No matching messages under 14 days old found to delete.' };

  const deleted = await channel.bulkDelete(candidates, true).catch(() => null);
  if (!deleted) return { ok: false, error: 'Failed to delete messages (check Manage Messages permission).' };

  return {
    ok: true,
    count: deleted.size,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'modDelete')}  Purged ${deleted.size} Message(s)`,
      body: `**Channel** ⋮ <#${channel.id}>${user ? `\n**Filtered User** ⋮ <@${user.id}>` : ''}`,
      footer: `By ${modMember.user.tag}`,
      accentColor: COLOR_DANGER,
    }),
  };
}

// ── Appeal Queue UI & Interactions ──────────────────────────────
function buildAppealStaffPanel(guild, cfg, appeal, caseEntry) {
  const resolved = appeal.status !== 'pending';
  const statusBadge = appeal.status === 'approved' ? 'Approved' : appeal.status === 'denied' ? 'Denied' : 'Pending Review';
  const color = appeal.status === 'approved' ? COLOR_SUCCESS : appeal.status === 'denied' ? COLOR_DANGER : COLOR_INFO;

  const lines = [
    `**Applicant** ⋮ <@${appeal.user_id}> (\`${appeal.user_tag || appeal.user_id}\`)`,
    `**Case** ⋮ \`#${appeal.case_num}\` (${appeal.action.toUpperCase()})`,
    `**Original Reason** ⋮ ${caseEntry?.reason || 'N/A'}`,
    `**Appeal Status** ⋮ **${statusBadge}**`,
    `**Why should this be lifted?**\n${appeal.reason_text}`,
    appeal.extra_text ? `**Extra Context**\n${appeal.extra_text}` : null,
    appeal.reviewed_by ? `**Reviewed By** ⋮ <@${appeal.reviewed_by}>${appeal.review_note ? ` — ${appeal.review_note}` : ''}` : null,
  ].filter(Boolean);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mod_app:approve:${guild.id}:${appeal.id}`).setLabel('Approve').setStyle(ButtonStyle.Success).setDisabled(resolved),
    new ButtonBuilder().setCustomId(`mod_app:deny:${guild.id}:${appeal.id}`).setLabel('Deny').setStyle(ButtonStyle.Danger).setDisabled(resolved),
  );

  return v2ModPanel({
    title: `${getEmoji(cfg, 'modMail')}  Appeal #${appeal.id} · Case #${appeal.case_num}`,
    body: lines.join('\n'),
    footer: `Submitted <t:${Math.floor(appeal.created_at / 1000)}:f>`,
    innerRows: [row],
    accentColor: color,
  });
}

async function resolveAppealDecision(guild, reviewerId, appealId, approved, note = null) {
  const appeal = DB.getAppealById(appealId);
  if (!appeal || appeal.guild_id !== guild.id) return { ok: false, error: 'Appeal not found.' };
  if (appeal.status !== 'pending') return { ok: false, error: `Appeal #${appealId} was already ${appeal.status}.` };

  const cfg = DB.getConfig(guild.id);
  const caseEntry = DB.getModCase(guild.id, appeal.case_num);

  DB.updateAppeal(appeal.id, {
    status: approved ? 'approved' : 'denied',
    reviewed_by: reviewerId,
    review_note: note || null,
    reviewed_at: Date.now(),
  });

  if (approved && caseEntry) {
    if (caseEntry.action === 'ban') {
      markModHandled(guild.id, 'unban', appeal.user_id);
      await guild.bans.remove(appeal.user_id, `Appeal #${appeal.id} approved`).catch(() => {});
      DB.deleteModTimer(guild.id, appeal.user_id, 'ban');
      DB.updateModCase(guild.id, caseEntry.case_num, { active: false });
    } else if (caseEntry.action === 'mute') {
      const m = await guild.members.fetch(appeal.user_id).catch(() => null);
      if (m) {
        if (m.moderatable) await m.timeout(null, `Appeal #${appeal.id} approved`).catch(() => {});
        if (cfg?.mod_mute_role_id && m.roles.cache.has(cfg.mod_mute_role_id)) {
          await m.roles.remove(cfg.mod_mute_role_id, `Appeal #${appeal.id} approved`).catch(() => {});
        }
      }
      DB.deleteModTimer(guild.id, appeal.user_id, 'mute');
      DB.updateModCase(guild.id, caseEntry.case_num, { active: false });
    } else {
      DB.updateModCase(guild.id, caseEntry.case_num, { active: false });
    }

    const logFollowup = DB.addModCase({
      guildId: guild.id,
      action: caseEntry.action === 'ban' ? 'unban' : caseEntry.action === 'mute' ? 'unmute' : caseEntry.action,
      targetId: appeal.user_id,
      targetTag: appeal.user_tag || appeal.user_id,
      modId: reviewerId,
      reason: `Appeal #${appeal.id} approved for Case #${appeal.case_num}${note ? ` — ${note}` : ''}`,
      active: false,
    });
    await logActionCase(guild, logFollowup);
  }

  // Edit staff card in place if posted
  const freshAppeal = DB.getAppealById(appeal.id);
  if (freshAppeal.staff_channel_id && freshAppeal.staff_message_id) {
    const ch = guild.channels.cache.get(freshAppeal.staff_channel_id)
      || await guild.channels.fetch(freshAppeal.staff_channel_id).catch(() => null);
    const msg = ch ? await ch.messages.fetch(freshAppeal.staff_message_id).catch(() => null) : null;
    if (msg) {
      await msg.edit(v2Payload(buildAppealStaffPanel(guild, cfg, freshAppeal, caseEntry), { allowedMentions: { parse: [] } })).catch(() => {});
    }
  }

  const user = await guild.client.users.fetch(appeal.user_id).catch(() => null);
  if (user) {
    const reviewer = await guild.client.users.fetch(reviewerId).catch(() => null);
    const staffLabel = reviewer ? `<@${reviewerId}> (\`${reviewer.tag || reviewer.username}\`)` : `<@${reviewerId}>`;
    await sendV2(user, v2ModPanel({
      title: `${getEmoji(cfg, approved ? 'checkBlk' : 'cross')}  Appeal #${appeal.id} ${approved ? 'Approved' : 'Denied'}`,
      body:
        `**${approved ? 'Approved by' : 'Reviewed by'}** ⋮ ${staffLabel}\n` +
        `**Case** ⋮ \`#${appeal.case_num}\` (${appeal.action})` +
        (note ? `\n**Staff Note** ⋮ ${note}` : ''),
      accentColor: approved ? COLOR_SUCCESS : COLOR_DANGER,
    }), { allowedMentions: { parse: [] } }).catch(() => {});
  }

  return { ok: true, appeal: freshAppeal };
}

async function handleModAppealInteraction(client, interaction) {
  if (!interaction.customId?.startsWith('mod_app:')) return false;
  const [, action, guildId, idStr] = interaction.customId.split(':');
  const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) {
    await interaction.reply({ content: 'Server not found.', ephemeral: true }).catch(() => {});
    return true;
  }
  const cfg = DB.getConfig(guild.id);
  if (!isModSystemEnabled(cfg)) {
    await interaction.reply({ content: 'Server moderation is currently turned off.', ephemeral: true }).catch(() => {});
    return true;
  }

  if (interaction.isButton() && action === 'open') {
    const caseNum = Number(idStr);
    const c = DB.getModCase(guild.id, caseNum);
    if (!c || c.target_id !== interaction.user.id || !c.appealable) {
      await interaction.reply({ content: 'This case is not eligible for appeal.', ephemeral: true }).catch(() => {});
      return true;
    }
    const existing = DB.getAppealByCase(guild.id, caseNum);
    if (existing) {
      await interaction.reply({ content: `You already submitted Appeal #${existing.id} (${existing.status}).`, ephemeral: true }).catch(() => {});
      return true;
    }

    const modal = new ModalBuilder()
      .setCustomId(`mod_app:submit:${guild.id}:${caseNum}`)
      .setTitle(`Appeal Case #${caseNum}`);
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Why should this punishment be lifted?').setTextInputComponent(
        new TextInputBuilder().setCustomId('why').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)
      ),
      new LabelBuilder().setLabel('Extra context or proof links (optional)').setTextInputComponent(
        new TextInputBuilder().setCustomId('extra').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(400)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && action === 'submit') {
    const caseNum = Number(idStr);
    const c = DB.getModCase(guild.id, caseNum);
    if (!c || c.target_id !== interaction.user.id || !c.appealable) {
      await interaction.reply({ content: 'This case is no longer appealable.', ephemeral: true }).catch(() => {});
      return true;
    }
    if (DB.getAppealByCase(guild.id, caseNum)) {
      await interaction.reply({ content: 'You have already submitted an appeal for this case.', ephemeral: true }).catch(() => {});
      return true;
    }
    const chId = cfg?.mod_appeal_channel_id;
    const staffCh = chId ? (guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null)) : null;
    if (!staffCh?.isTextBased?.()) {
      await interaction.reply({ content: 'Staff has not configured an appeals review channel yet.', ephemeral: true }).catch(() => {});
      return true;
    }

    await interaction.deferReply({ ephemeral: true });
    const why = interaction.fields.getTextInputValue('why').trim();
    const extra = interaction.fields.fields.has('extra') ? interaction.fields.getTextInputValue('extra').trim() : null;

    const appeal = DB.addAppeal({
      guildId: guild.id,
      caseNum,
      userId: interaction.user.id,
      userTag: interaction.user.tag,
      action: c.action,
      reasonText: why,
      extraText: extra,
      staffChannelId: staffCh.id,
    });

    const sent = await sendV2(staffCh, buildAppealStaffPanel(guild, cfg, appeal, c), { allowedMentions: { parse: [] } });
    if (sent) DB.updateAppeal(appeal.id, { staff_message_id: sent.id });

    await interaction.editReply({ content: `✅ Submitted **Appeal #${appeal.id}** for Case #${caseNum}. Staff will review it shortly.` }).catch(() => {});
    return true;
  }

  if (interaction.isButton() && (action === 'approve' || action === 'deny')) {
    const member = await guild.members.fetch(interaction.user.id).catch(() => null);
    if (!isModAuthorized(member, cfg, P.BanMembers, 'appeals')) {
      return replyNoModPerms(interaction, cfg);
    }
    const appealId = Number(idStr);
    if (action === 'approve') {
      await interaction.deferReply({ ephemeral: true });
      const res = await resolveAppealDecision(guild, interaction.user.id, appealId, true);
      if (!res.ok) return replyV2(interaction, v2Notice(`❌ ${res.error}`), { ephemeral: true });
      return replyV2(interaction, v2Notice(`✅ Approved **Appeal #${appealId}**.`), { ephemeral: true });
    }
    const modal = new ModalBuilder()
      .setCustomId(`mod_app:deny_submit:${guild.id}:${appealId}`)
      .setTitle(`Deny Appeal #${appealId}`);
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Denial reason (optional)').setTextInputComponent(
        new TextInputBuilder().setCustomId('note').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(300)
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (interaction.isModalSubmit() && action === 'deny_submit') {
    const member = await guild.members.fetch(interaction.user.id).catch(() => null);
    if (!isModAuthorized(member, cfg, P.BanMembers, 'appeals')) return replyNoModPerms(interaction, cfg);
    const appealId = Number(idStr);
    const note = interaction.fields.fields.has('note') ? interaction.fields.getTextInputValue('note').trim() : null;
    await interaction.deferReply({ ephemeral: true });
    const res = await resolveAppealDecision(guild, interaction.user.id, appealId, false, note);
    if (!res.ok) return replyV2(interaction, v2Notice(`❌ ${res.error}`), { ephemeral: true });
    return replyV2(interaction, v2Notice(`❌ Denied **Appeal #${appealId}**.`), { ephemeral: true });
  }

  return false;
}

// ── Warnings, Modlogs & Case View Cards ─────────────────────────
function buildModLogsPanel(guild, cfg, targetUser, cases, page = 1) {
  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(cases.length / pageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const slice = cases.slice((safePage - 1) * pageSize, safePage * pageSize);

  const lines = slice.length
    ? slice.map(c =>
        `**#${c.case_num}** · \`${c.action.toUpperCase()}\`${c.action === 'warn' && c.active === false ? ' *(cleared)*' : ''}` +
        ` · <t:${Math.floor(c.created_at / 1000)}:d>\n› ${c.reason} *(by <@${c.mod_id}>)*`
      ).join('\n\n')
    : 'No moderation cases recorded for this user.';

  return v2ModPanel({
    title: `${getEmoji(cfg, 'modInfo')}  Modlogs — ${targetUser.tag || targetUser.id}`,
    body: lines,
    footer: `Total: ${cases.length} case(s) · Page ${safePage}/${totalPages}`,
    accentColor: COLOR_INFO,
  });
}

async function sendModLogsCard(target, targetUser) {
  const gid = target.guild.id;
  const cfg = DB.getConfig(gid);
  const cases = DB.getModCasesForUser(gid, targetUser.id);
  const totalPages = Math.max(1, Math.ceil(cases.length / 6));
  let page = 1;

  const minimal = isMinimalStyle(cfg);
  const makeRow = (disabled = false) => totalPages > 1 ? [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ml_prev').setLabel(minimal ? '‹ prev' : '◀').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page <= 1),
    new ButtonBuilder().setCustomId('ml_page').setLabel(`${page}/${totalPages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId('ml_next').setLabel(minimal ? 'next ›' : '▶').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page >= totalPages),
  )] : [];

  const render = (disabled = false) => {
    const panel = buildModLogsPanel(target.guild, cfg, targetUser, cases, page);
    const rows = makeRow(disabled);
    if (rows.length) panel.push(rows[0].toJSON());
    return panel;
  };

  const sent = await replyV2(target, render(false), { allowedMentions: { parse: [] }, fetchReply: true });
  if (!sent || totalPages <= 1) return;

  const invokerId = target.user?.id || target.author?.id;
  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 120_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== invokerId) return i.reply({ content: 'Open `/modlogs` yourself to browse.', ephemeral: true }).catch(() => {});
    if (i.customId === 'ml_prev') page = Math.max(1, page - 1);
    if (i.customId === 'ml_next') page = Math.min(totalPages, page + 1);
    await i.update(v2Payload(render(false), { allowedMentions: { parse: [] } })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(render(true), { allowedMentions: { parse: [] } })).catch(() => {});
  });
}

// ── Expiry Sweeper & Mute Re-apply on Rejoin ────────────────────
async function reconcileAllModTimers(client) {
  const now = Date.now();
  for (const timer of DB.getAllModTimers()) {
    if (timer.expires_at > now) continue;
    const guild = client.guilds.cache.get(timer.guild_id);
    if (!guild) continue;
    const cfg = DB.getConfig(guild.id);
    const modOn = isModSystemEnabled(cfg);
    const isGiveawayRoleTimer = timer.kind === 'temprole' && /^Giveaway #\d+ Winner Role/i.test(timer.reason || '');
    if (!modOn && !isGiveawayRoleTimer) continue;

    if (timer.kind === 'ban') {
      markModHandled(guild.id, 'unban', timer.user_id);
      await guild.bans.remove(timer.user_id, `Timed ban expired (Case #${timer.case_num})`).catch(() => {});
      const entry = DB.addModCase({
        guildId: guild.id,
        action: 'unban',
        targetId: timer.user_id,
        modId: client.user.id,
        reason: `Auto unban — timed ban expired (Case #${timer.case_num})`,
        active: false,
      });
      await logActionCase(guild, entry);
      DB.deleteModTimer(guild.id, timer.user_id, 'ban');
    } else if (timer.kind === 'mute') {
      const m = await guild.members.fetch(timer.user_id).catch(() => null);
      if (m && timer.role_id && m.roles.cache.has(timer.role_id)) {
        await m.roles.remove(timer.role_id, `Mute expired (Case #${timer.case_num})`).catch(() => {});
      }
      const entry = DB.addModCase({
        guildId: guild.id,
        action: 'unmute',
        targetId: timer.user_id,
        targetTag: m?.user?.tag || timer.user_id,
        modId: client.user.id,
        reason: `Auto unmute — duration elapsed (Case #${timer.case_num})`,
        active: false,
      });
      await logActionCase(guild, entry);
      DB.deleteModTimer(guild.id, timer.user_id, 'mute');
    } else if (timer.kind === 'temprole') {
      const m = await guild.members.fetch(timer.user_id).catch(() => null);
      if (m && timer.role_id && m.roles.cache.has(timer.role_id)) {
        await m.roles.remove(timer.role_id, `Temp role expired${timer.case_num ? ` (Case #${timer.case_num})` : ''}`).catch(() => {});
      }
      const entry = DB.addModCase({
        guildId: guild.id,
        action: 'untemprole',
        targetId: timer.user_id,
        targetTag: m?.user?.tag || timer.user_id,
        modId: client.user.id,
        modTag: client.user.tag,
        roleId: timer.role_id || null,
        reason: `Auto removed temp role — duration elapsed${timer.case_num ? ` (Case #${timer.case_num})` : ''}`,
        active: false,
      });
      if (modOn) await logActionCase(guild, entry);
      DB.deleteModTimer(guild.id, timer.user_id, 'temprole', timer.role_id);
    }
  }
}

async function enforceActiveMuteOnJoin(member) {
  if (!member?.guild) return;
  if (!isModSystemEnabled(DB.getConfig(member.guild.id))) return;
  const now = Date.now();
  const active = DB.getAllModTimers().filter(t =>
    t.guild_id === member.guild.id && t.user_id === member.id && (t.kind === 'mute' || t.kind === 'temprole') && t.expires_at > now && t.role_id
  );
  for (const t of active) {
    await member.roles.add(t.role_id, `Re-applied active ${t.kind} on rejoin`).catch(() => {});
  }
}

function startModSweeper(client) {
  if (modSweeperTimer) clearInterval(modSweeperTimer);
  modSweeperTimer = setInterval(() => {
    reconcileAllModTimers(client).catch(err => console.error('[Mod] Sweeper error:', err.message));
  }, 60_000);
  modSweeperTimer.unref?.();
}

// ── Temporary Roles ─────────────────────────────────────────────
const MAX_TEMPROLE_MS = 365 * 24 * 60 * 60 * 1000;

function validateTempRoleAccess(guild, modMember, role) {
  if (!role) return { ok: false, error: 'Role not found.' };
  if (role.id === guild.id) return { ok: false, error: 'You cannot temporarily assign `@everyone`.' };
  if (role.managed) return { ok: false, error: `<@&${role.id}> is a managed integration role and cannot be assigned manually.` };

  const me = guild.members.me;
  if (!me?.permissions?.has(P.ManageRoles) || role.position >= me.roles.highest.position) {
    return { ok: false, error: `My highest role must sit above <@&${role.id}> (with Manage Roles permission) to assign or remove it.` };
  }
  if (!isOwner(modMember.id) && modMember.id !== guild.ownerId && role.position >= modMember.roles.highest.position) {
    return { ok: false, error: `You cannot manage <@&${role.id}> because it is equal to or higher than your highest role.` };
  }
  return { ok: true };
}

async function executeTempRoleAdd(guild, modMember, {
  role, durationMs, targetIds = [], reason = 'No reason provided.',
}) {
  const cfg = DB.getConfig(guild.id);
  const access = validateTempRoleAccess(guild, modMember, role);
  if (!access.ok) return { ok: false, error: access.error };

  if (!durationMs || durationMs < 10_000 || durationMs > MAX_TEMPROLE_MS) {
    return { ok: false, error: 'Duration must be between `10s` and `365d` (e.g. `30m`, `12h`, `24h`, `7d`).' };
  }

  const uniqueIds = [...new Set(targetIds.filter(Boolean).map(String))];
  if (!uniqueIds.length) {
    return { ok: false, error: 'Tag or provide at least one valid member.' };
  }

  const reasonText = String(reason || 'No reason provided.').trim() || 'No reason provided.';
  const expiresAt = Date.now() + durationMs;
  const added = [];
  const skipped = [];

  for (const id of uniqueIds) {
    const member = await guild.members.fetch(id).catch(() => null);
    if (!member) {
      skipped.push(`<@${id}> *(not in server)*`);
      continue;
    }
    try {
      await member.roles.add(role, `Temp role (${fmtDuration(durationMs)}) by ${modMember.user.tag}: ${reasonText}`);
    } catch (err) {
      skipped.push(`<@${id}> *(${err.message || 'failed'})*`);
      continue;
    }

    const entry = DB.addModCase({
      guildId: guild.id,
      action: 'temprole',
      targetId: member.id,
      targetTag: member.user.tag,
      modId: modMember.id,
      modTag: modMember.user.tag,
      reason: reasonText,
      durationMs,
      expiresAt,
      roleId: role.id,
      active: true,
    });

    DB.addModTimer({
      guildId: guild.id,
      userId: member.id,
      kind: 'temprole',
      caseNum: entry.case_num,
      roleId: role.id,
      modId: modMember.id,
      reason: reasonText,
      expiresAt,
    });

    await logActionCase(guild, entry);
    added.push({ member, caseNum: entry.case_num });
  }

  if (!added.length) {
    return {
      ok: false,
      error: skipped.length
        ? `Could not add <@&${role.id}>:\n${skipped.join('\n')}`
        : 'No valid target members found.',
    };
  }

  if (durationMs < 120_000 && guild.client) {
    setTimeout(() => reconcileAllModTimers(guild.client).catch(() => {}), durationMs + 500).unref?.();
  }

  const targetMentions = added.map(x => `<@${x.member.id}>`).join(' ');
  const caseSummary = added.length === 1
    ? `Case #${added[0].caseNum}`
    : `${added.length} member(s) updated`;

  const bodyLines = [
    `**Role** ⋮ <@&${role.id}>`,
    `**${added.length === 1 ? 'Target' : `Targets (${added.length})`}** ⋮ ${targetMentions}`,
    `**Duration** ⋮ **${fmtDuration(durationMs)}**  *(expires <t:${Math.floor(expiresAt / 1000)}:R>)*`,
    `**Moderator** ⋮ <@${modMember.id}>`,
  ];
  if (skipped.length) bodyLines.push(`**Skipped (${skipped.length})** ⋮ ${skipped.join(', ')}`);
  bodyLines.push('', '**Reason**', `> *${reasonText}*`);

  return {
    ok: true,
    addedCount: added.length,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'checkBlk')}  Temporary Role Added`,
      subtitle: `Moderator: ${modMember.user.tag}`,
      body: bodyLines.join('\n'),
      footer: `${caseSummary}  ·  Expires <t:${Math.floor(expiresAt / 1000)}:f>`,
      accentColor: COLOR_SUCCESS,
    }),
  };
}

async function executeTempRoleRemove(guild, modMember, {
  role, targetIds = [], reason = 'No reason provided.',
}) {
  const cfg = DB.getConfig(guild.id);
  const access = validateTempRoleAccess(guild, modMember, role);
  if (!access.ok) return { ok: false, error: access.error };

  const uniqueIds = [...new Set(targetIds.filter(Boolean).map(String))];
  if (!uniqueIds.length) {
    return { ok: false, error: 'Tag or provide at least one valid member.' };
  }

  const reasonText = String(reason || 'No reason provided.').trim() || 'No reason provided.';
  const timers = DB.getAllModTimers();
  const removed = [];
  const skipped = [];

  for (const id of uniqueIds) {
    const member = await guild.members.fetch(id).catch(() => null);
    const hasTimer = timers.some(t => t.guild_id === guild.id && t.user_id === id && t.kind === 'temprole' && t.role_id === role.id);
    const hasRole = Boolean(member?.roles?.cache?.has(role.id));

    if (!hasRole && !hasTimer) {
      skipped.push(`<@${id}> *(no role or timer)*`);
      continue;
    }

    if (hasRole) {
      try {
        await member.roles.remove(role, `Temp role removed by ${modMember.user.tag}: ${reasonText}`);
      } catch (err) {
        skipped.push(`<@${id}> *(${err.message || 'failed'})*`);
        continue;
      }
    }

    DB.deleteModTimer(guild.id, id, 'temprole', role.id);
    const entry = DB.addModCase({
      guildId: guild.id,
      action: 'untemprole',
      targetId: id,
      targetTag: member?.user?.tag || id,
      modId: modMember.id,
      modTag: modMember.user.tag,
      reason: reasonText,
      roleId: role.id,
      active: false,
    });
    await logActionCase(guild, entry);
    removed.push({ id, caseNum: entry.case_num });
  }

  if (!removed.length) {
    return {
      ok: false,
      error: skipped.length
        ? `Nothing removed for <@&${role.id}>:\n${skipped.join('\n')}`
        : `None of those members hold <@&${role.id}>.`,
    };
  }

  const bodyLines = [
    `**Role** ⋮ <@&${role.id}>`,
    `**${removed.length === 1 ? 'Target' : `Targets (${removed.length})`}** ⋮ ${removed.map(x => `<@${x.id}>`).join(' ')}`,
    `**Moderator** ⋮ <@${modMember.id}>`,
  ];
  if (skipped.length) bodyLines.push(`**Skipped (${skipped.length})** ⋮ ${skipped.join(', ')}`);
  bodyLines.push('', '**Reason**', `> *${reasonText}*`);

  return {
    ok: true,
    removedCount: removed.length,
    panel: v2ModPanel({
      title: `${getEmoji(cfg, 'checkBlk')}  Temporary Role Removed`,
      subtitle: `Moderator: ${modMember.user.tag}`,
      body: bodyLines.join('\n'),
      footer: removed.length === 1 ? `Case #${removed[0].caseNum}` : `${removed.length} member(s) updated`,
      accentColor: COLOR_INFO,
    }),
  };
}

function buildTempRoleListPanel(guild, { filterUserId = null, filterRoleId = null } = {}) {
  const cfg = DB.getConfig(guild.id);
  const timers = DB.getAllModTimers()
    .filter(t => t.guild_id === guild.id && t.kind === 'temprole')
    .filter(t => (!filterUserId || t.user_id === String(filterUserId)))
    .filter(t => (!filterRoleId || t.role_id === String(filterRoleId)))
    .sort((a, b) => a.expires_at - b.expires_at);

  const lines = timers.length
    ? timers.slice(0, 20).map(t =>
        `• <@${t.user_id}>  ·  <@&${t.role_id}>  ·  expires <t:${Math.floor(t.expires_at / 1000)}:R>` +
        `${t.mod_id ? `  *(by <@${t.mod_id}>)*` : ''}`
      ).join('\n')
    : 'No active temporary roles right now.';

  return v2ModPanel({
    title: `${getEmoji(cfg, 'roles')}  Active Temporary Roles`,
    body: lines,
    footer: `${timers.length} active timer(s)${timers.length > 20 ? ' · showing soonest 20' : ''}`,
    accentColor: COLOR_INFO,
  });
}

// ── Prefix Moderation Dispatcher ────────────────────────────────
function parseMentionOrId(raw) {
  const m = String(raw || '').trim().match(/^<[@#]!?&?(\d{17,20})>$/) || String(raw || '').trim().match(/^(\d{17,20})$/);
  return m ? m[1] : null;
}

function parseUserMentionToken(raw) {
  const cleaned = String(raw || '').trim().replace(/^[,;]+|[,;]+$/g, '');
  if (!cleaned) return null;
  if (/^(?:<@!?\d{17,20}>[,;]*)+$/.test(cleaned)) {
    return [...cleaned.matchAll(/<@!?(\d{17,20})>/g)].map(m => m[1]);
  }
  const plain = cleaned.match(/^(\d{17,20})$/);
  return plain ? [plain[1]] : null;
}

const MOD_PREFIX_COMMANDS = new Set([
  'ban', 'unban', 'softban', 'kick', 'mute', 'timeout', 'unmute',
  'warn', 'warns', 'warnings', 'delwarn', 'clearwarns',
  'modlogs', 'case', 'reason', 'lock', 'unlock', 'hide', 'unhide', 'slowmode', 'purge', 'nick',
  'temprole', 'tr',
]);

async function handleModPrefixCommand(client, message, command, args, cfg) {
  if (!MOD_PREFIX_COMMANDS.has(command)) return false;
  if (!isModSystemEnabled(cfg)) return false;

  const permMap = {
    ban: P.BanMembers, unban: P.BanMembers, softban: P.BanMembers,
    kick: P.KickMembers, mute: P.ModerateMembers, timeout: P.ModerateMembers,
    unmute: P.ModerateMembers, warn: P.ModerateMembers, lock: P.ManageChannels,
    unlock: P.ManageChannels, hide: P.ManageChannels, unhide: P.ManageChannels,
    slowmode: P.ManageChannels, purge: P.ManageMessages, nick: P.ManageNicknames,
    temprole: P.ManageRoles, tr: P.ManageRoles,
  };
  const actionKeyMap = {
    ban: 'ban', unban: 'ban', softban: 'ban',
    kick: 'kick',
    mute: 'mute', timeout: 'mute', unmute: 'mute',
    warn: 'warn', warnings: 'warn', delwarn: 'warn', clearwarns: 'warn',
    modlogs: 'cases', case: 'cases', reason: 'cases',
    lock: 'channel', unlock: 'channel', hide: 'channel', unhide: 'channel', slowmode: 'channel',
    purge: 'purge',
    nick: 'nick',
    temprole: 'temprole', tr: 'temprole',
  };
  if (!isModAuthorized(message.member, cfg, permMap[command] || P.ModerateMembers, actionKeyMap[command])) {
    await replyNoModPerms(message, cfg);
    return true;
  }

  const gid = message.guild.id;
  const modMember = message.member;

  const fetchTargetMember = async (arg) => {
    const id = parseMentionOrId(arg);
    if (!id) return null;
    return message.guild.members.fetch(id).catch(() => null);
  };

  if (command === 'ban' || command === 'softban') {
    const id = parseMentionOrId(args[0]);
    if (!id) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}${command} @user [duration|del:1h] [reason]\``));
      return true;
    }
    const targetUser = await client.users.fetch(id).catch(() => null);
    if (!targetUser) {
      await replyV2(message, v2Notice('❌ User not found.'));
      return true;
    }
    if (await isTargetImmune(message.guild, id, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    let durationMs = null;
    let deleteSeconds = 0;
    const reasonParts = [];
    for (let i = 1; i < args.length; i++) {
      const tok = args[i];
      if (/^del(?:ete)?:(.+)$/i.test(tok) && !reasonParts.length) {
        const ms = parseDuration(RegExp.$1);
        if (ms) deleteSeconds = Math.min(604800, Math.max(60, Math.floor(ms / 1000)));
        continue;
      }
      if (i === 1 && !durationMs && command === 'ban') {
        const ms = parseDuration(tok);
        if (ms) { durationMs = ms; continue; }
      }
      reasonParts.push(tok);
    }
    const res = await executeBan(message.guild, modMember, {
      targetUser,
      durationMs,
      deleteSeconds,
      reason: reasonParts.join(' ') || 'No reason provided.',
      proofUrl: message.attachments.first()?.url || null,
      soft: command === 'softban',
    });
    await replyV2(message, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (command === 'unban') {
    const id = parseMentionOrId(args[0]);
    if (!id) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}unban <userId> [reason]\``));
      return true;
    }
    const res = await executeUnban(message.guild, modMember, { userId: id, reason: args.slice(1).join(' ') || 'No reason provided.' });
    await replyV2(message, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (command === 'kick') {
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}kick @user [reason]\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const res = await executeKick(message.guild, modMember, {
      targetMember,
      reason: args.slice(1).join(' ') || 'No reason provided.',
      proofUrl: message.attachments.first()?.url || null,
    });
    await replyV2(message, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (command === 'mute' || command === 'timeout') {
    const targetMember = await fetchTargetMember(args[0]);
    const durMs = parseDuration(args[1]);
    if (!targetMember || !durMs) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}mute @user <duration e.g. 10m|1h|1d> [reason]\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const res = await executeMute(message.guild, modMember, {
      targetMember,
      durationMs: durMs,
      reason: args.slice(2).join(' ') || 'No reason provided.',
      proofUrl: message.attachments.first()?.url || null,
    });
    await replyV2(message, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (command === 'unmute') {
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}unmute @user [reason]\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const res = await executeUnmute(message.guild, modMember, { targetMember, reason: args.slice(1).join(' ') || 'No reason provided.' });
    await replyV2(message, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (command === 'warn') {
    const targetMember = await fetchTargetMember(args[0]);
    const reason = args.slice(1).join(' ').trim();
    if (!targetMember || !reason) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}warn @user <reason>\``));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const res = await executeWarn(message.guild, modMember, {
      targetMember,
      reason,
      proofUrl: message.attachments.first()?.url || null,
    });
    await replyV2(message, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    return true;
  }

  if (command === 'warns' || command === 'warnings') {
    const id = parseMentionOrId(args[0]) || message.author.id;
    const u = await client.users.fetch(id).catch(() => null);
    const warns = DB.getActiveWarningsForUser(gid, id);
    const body = warns.length
      ? warns.map(w => `**#${w.case_num}** · <t:${Math.floor(w.created_at / 1000)}:d> · by <@${w.mod_id}>\n› ${w.reason}`).join('\n\n')
      : 'No active warnings.';
    await replyV2(message, v2ModPanel({
      title: `${getEmoji(cfg, 'modWarn')}  Active Warnings — ${u?.tag || id}`,
      body,
      footer: `${warns.length} active warning(s)`,
      accentColor: warns.length ? COLOR_WARNING : COLOR_SUCCESS,
    }), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'delwarn') {
    const num = parseInt(args[0], 10);
    const c = Number.isInteger(num) ? DB.getModCase(gid, num) : null;
    if (!c || c.action !== 'warn' || c.active === false) {
      await replyV2(message, v2Notice('❌ Active warning Case ID not found.'));
      return true;
    }
    if (await isTargetImmune(message.guild, c.target_id, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    DB.updateModCase(gid, num, { active: false });
    await editActionLogCase(message.guild, DB.getModCase(gid, num));
    await replyV2(message, v2Notice(`${getEmoji(cfg, 'checkBlk')}  Removed warning **Case #${num}** for <@${c.target_id}>.`, COLOR_SUCCESS));
    return true;
  }

  if (command === 'clearwarns') {
    const id = parseMentionOrId(args[0]);
    if (!id) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}clearwarns @user\``));
      return true;
    }
    if (await isTargetImmune(message.guild, id, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const cleared = DB.deactivateWarningsForUser(gid, id);
    await replyV2(message, v2Notice(`${getEmoji(cfg, 'checkBlk')}  Cleared **${cleared}** active warning(s) for <@${id}>.`, COLOR_SUCCESS));
    return true;
  }

  if (command === 'modlogs') {
    const id = parseMentionOrId(args[0]);
    if (!id) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}modlogs @user\``));
      return true;
    }
    const u = await client.users.fetch(id).catch(() => ({ id, tag: id }));
    await sendModLogsCard(message, u);
    return true;
  }

  if (command === 'case') {
    const num = parseInt(args[0], 10);
    const c = Number.isInteger(num) ? DB.getModCase(gid, num) : null;
    if (!c) {
      await replyV2(message, v2Notice('❌ Case not found.'));
      return true;
    }
    const { buildActionCasePanel } = require('./logging');
    await replyV2(message, buildActionCasePanel(cfg, c), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'reason') {
    const num = parseInt(args[0], 10);
    const reason = args.slice(1).join(' ').trim();
    if (!Number.isInteger(num) || !reason) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}reason <caseNum> <new reason>\``));
      return true;
    }
    const updated = DB.updateModCase(gid, num, { reason });
    if (!updated) {
      await replyV2(message, v2Notice('❌ Case not found.'));
      return true;
    }
    await editActionLogCase(message.guild, updated);
    await replyV2(message, v2Notice(`${getEmoji(cfg, 'checkBlk')}  Updated reason on **Case #${num}**.`, COLOR_SUCCESS));
    return true;
  }

  if (command === 'lock' || command === 'unlock') {
    const chId = parseMentionOrId(args[0]);
    const targetCh = chId ? (message.guild.channels.cache.get(chId) || message.channel) : message.channel;
    const reason = (chId ? args.slice(1) : args).join(' ') || 'No reason provided.';
    const panel = await executeChannelLock(message.guild, modMember, targetCh, command === 'lock', reason);
    await replyV2(message, panel);
    return true;
  }

  if (command === 'hide' || command === 'unhide') {
    const chId = parseMentionOrId(args[0]);
    const targetCh = chId ? (message.guild.channels.cache.get(chId) || message.channel) : message.channel;
    const reason = (chId ? args.slice(1) : args).join(' ') || 'No reason provided.';
    const hide = command === 'hide';
    const panel = await executeChannelVisibility(message.guild, modMember, targetCh, hide, reason);

    if (hide) {
      const sent = await replyV2(message, panel, { fetchReply: true });
      saveHideMessages(message.guild.id, targetCh.id, {
        msgChannelId: message.channel.id,
        hideCmdMsgId: message.id,
        hideReplyMsgId: sent?.id || null,
      });
    } else {
      await cleanupHideMessages(message.guild, targetCh.id);
      await message.delete().catch(() => {});
      const sent = await sendV2(message.channel, panel);
      if (sent) setTimeout(() => sent.delete().catch(() => {}), 2000);
    }
    return true;
  }

  if (command === 'slowmode') {
    const raw = (args[0] || '').toLowerCase();
    const sec = raw === 'off' || raw === '0' ? 0 : Math.floor((parseDuration(raw) || 0) / 1000);
    if (!raw || (raw !== 'off' && raw !== '0' && sec <= 0) || sec > 21600) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}slowmode <5s|1m|1h|off>\` (max 6h).`));
      return true;
    }
    await message.channel.setRateLimitPerUser(sec, `Slowmode by ${modMember.user.tag}`).catch(() => {});
    await replyV2(message, v2Notice(`${getEmoji(cfg, 'checkBlk')}  Slowmode set to **${sec ? `${sec}s` : 'Off'}** in <#${message.channel.id}>.`, COLOR_SUCCESS));
    return true;
  }

  if (command === 'purge') {
    const count = parseInt(args[0], 10);
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}purge <1-100> [@user]\``));
      return true;
    }
    const filterId = parseMentionOrId(args[1]);
    const filterUser = filterId ? await client.users.fetch(filterId).catch(() => null) : null;
    await message.delete().catch(() => {});
    const res = await executePurge(message.guild, modMember, message.channel, count, { user: filterUser });
    const sent = await sendV2(message.channel, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    if (sent && res.ok) setTimeout(() => sent.delete().catch(() => {}), 5000);
    return true;
  }

  if (command === 'nick') {
    const targetMember = await fetchTargetMember(args[0]);
    if (!targetMember) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}nick @user [new nickname]\` (leave blank to reset)`));
      return true;
    }
    if (await isTargetImmune(message.guild, targetMember, cfg)) {
      await replyImmuneBlocked(message, cfg);
      return true;
    }
    const h = checkHierarchy(message.guild, modMember, targetMember);
    if (!h.ok) {
      await replyV2(message, v2Notice(`❌ ${h.reason}`, COLOR_DANGER));
      return true;
    }
    const nick = args.slice(1).join(' ').trim() || null;
    await targetMember.setNickname(nick, `Nickname updated by ${modMember.user.tag}`).catch(err => {
      throw err;
    });
    await replyV2(message, v2Notice(
      nick
        ? `${getEmoji(cfg, 'checkBlk')}  Changed <@${targetMember.id}>'s nickname to \`${nick}\`.`
        : `${getEmoji(cfg, 'checkBlk')}  Reset <@${targetMember.id}>'s nickname.`,
      COLOR_SUCCESS
    ), { allowedMentions: { parse: [] } });
    return true;
  }

  if (command === 'temprole' || command === 'tr') {
    const rawSub = (args[0] || '').toLowerCase();
    const isExplicitSub = ['add', 'remove', 'rm', 'del', 'list'].includes(rawSub);
    const sub = isExplicitSub ? rawSub : 'add';
    const subArgs = isExplicitSub ? args.slice(1) : args;

    const resolveRoleArg = async (tok) => {
      if (!tok) return null;
      const roleMention = String(tok).trim().match(/^<@&(\d{17,20})>$/) || String(tok).trim().match(/^(\d{17,20})$/);
      if (roleMention) {
        return message.guild.roles.cache.get(roleMention[1]) || await message.guild.roles.fetch(roleMention[1]).catch(() => null);
      }
      const lower = String(tok).trim().toLowerCase();
      return message.guild.roles.cache.find(r => r.id !== gid && r.name.toLowerCase() === lower) || null;
    };

    if (sub === 'list') {
      const arg0 = subArgs[0];
      let filterUserId = null;
      let filterRoleId = null;
      if (arg0) {
        const rm = String(arg0).trim().match(/^<@&(\d{17,20})>$/);
        if (rm) filterRoleId = rm[1];
        else filterUserId = parseMentionOrId(arg0);
      }
      await replyV2(message, buildTempRoleListPanel(message.guild, { filterUserId, filterRoleId }), {
        allowedMentions: { parse: [] },
      });
      return true;
    }

    if (sub === 'remove' || sub === 'rm' || sub === 'del') {
      const role = await resolveRoleArg(subArgs[0]);
      if (!role) {
        await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}temprole remove @role @user1 [@user2...] [reason]\``));
        return true;
      }
      const targetIds = [];
      let idx = 1;
      while (idx < subArgs.length) {
        const parsed = parseUserMentionToken(subArgs[idx]);
        if (!parsed) break;
        targetIds.push(...parsed);
        idx++;
      }
      const reason = subArgs.slice(idx).join(' ').trim() || 'No reason provided.';
      const res = await executeTempRoleRemove(message.guild, modMember, { role, targetIds, reason });
      await replyV2(message, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER), {
        allowedMentions: { parse: [] },
      });
      return true;
    }

    const role = await resolveRoleArg(subArgs[0]);
    if (!role) {
      await replyV2(message, v2Notice(
        `❌ Usage:\n` +
        `• \`${PREFIX}temprole add @role <duration> @user1 [@user2...] [reason]\`\n` +
        `• \`${PREFIX}temprole remove @role @user1 [@user2...] [reason]\`\n` +
        `• \`${PREFIX}temprole list [@user|@role]\``
      ));
      return true;
    }

    let idx = 1;
    let durationMs = parseDuration(subArgs[idx]);
    if (durationMs) idx++;

    const targetIds = [];
    while (idx < subArgs.length) {
      const parsed = parseUserMentionToken(subArgs[idx]);
      if (!parsed) break;
      targetIds.push(...parsed);
      idx++;
    }

    if (!durationMs && idx < subArgs.length) {
      const afterDur = parseDuration(subArgs[idx]);
      if (afterDur) {
        durationMs = afterDur;
        idx++;
      }
    }

    if (!durationMs || !targetIds.length) {
      await replyV2(message, v2Notice(`❌ Usage: \`${PREFIX}temprole add @role <duration e.g. 24h> @user1 [@user2...] [reason]\``));
      return true;
    }

    const reason = subArgs.slice(idx).join(' ').trim() || 'No reason provided.';
    const res = await executeTempRoleAdd(message.guild, modMember, { role, durationMs, targetIds, reason });
    await replyV2(message, res.ok ? res.panel : v2Notice(`❌ ${res.error}`, COLOR_DANGER), {
      allowedMentions: { parse: [] },
    });
    return true;
  }

  return false;
}

module.exports = {
  BAN_DELETE_CHOICES,
  MOD_PREFIX_COMMANDS,
  STAFF_ACTION_ORDER,
  STAFF_ACTION_META,
  getSetupAdminRoleIds,
  isModAdmin,
  getStaffModActions,
  isModAuthorized,
  buildStaffActionsPanel,
  handleStaffActionToggleButton,
  isTargetImmune,
  replyNoModPerms,
  replyImmuneBlocked,
  checkHierarchy,
  resolveProofUrl,
  sendPunishmentDm,
  executeBan,
  executeUnban,
  executeKick,
  executeMute,
  executeUnmute,
  executeWarn,
  executeChannelLock,
  executeChannelVisibility,
  saveHideMessages,
  cleanupHideMessages,
  executePurge,
  executeTempRoleAdd,
  executeTempRoleRemove,
  buildTempRoleListPanel,
  resolveAppealDecision,
  handleModAppealInteraction,
  sendModLogsCard,
  reconcileAllModTimers,
  enforceActiveMuteOnJoin,
  startModSweeper,
  handleModPrefixCommand,
};
