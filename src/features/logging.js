'use strict';

const { AttachmentBuilder, AuditLogEvent, OverwriteType, PermissionsBitField } = require('discord.js');
const DB = require('../../db');
const {
  COLOR_SUCCESS, COLOR_WARNING, COLOR_DANGER, COLOR_INFO, COMPONENTS_V2_FLAG,
} = require('../constants');
const { fmtDuration, getEmoji, isModSystemEnabled } = require('../utils');
const { v2ModPanel, v2Container, v2Text, v2Separator, v2Payload, themeV2, sendV2 } = require('../v2');

// Dedup map so Dike's own mod actions don't trigger duplicate audit-log entries
const recentModActions = new Map(); // `${guildId}:${action}:${targetId}` -> expiresAt

function markModHandled(guildId, action, targetId) {
  const key = `${guildId}:${action}:${targetId}`;
  recentModActions.set(key, Date.now() + 15_000);
}

function consumeModHandled(guildId, action, targetId) {
  const key = `${guildId}:${action}:${targetId}`;
  const exp = recentModActions.get(key);
  if (!exp) return false;
  recentModActions.delete(key);
  return exp > Date.now();
}

async function resolveLogChannel(guild, cfg, field) {
  if (!isModSystemEnabled(cfg)) return null;
  const chId = cfg?.[field];
  if (!chId) return null;
  const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
  return ch?.isTextBased?.() ? ch : null;
}

async function sendLogCard(guild, field, components, opts = {}) {
  const cfg = DB.getConfig(guild.id);
  const ch = await resolveLogChannel(guild, cfg, field);
  if (!ch) return null;
  return sendV2(ch, components, { allowedMentions: { parse: [] }, ...opts });
}

async function isActorOrTargetLogIgnored(guild, cfg, candidates = [], roleIds = []) {
  if (!guild || !cfg) return false;
  const ignoredUsers = Array.isArray(cfg.logs_ignored_user_ids) ? cfg.logs_ignored_user_ids : [];
  const ignoredRoles = Array.isArray(cfg.logs_ignored_role_ids) ? cfg.logs_ignored_role_ids : [];
  if (!ignoredUsers.length && !ignoredRoles.length) return false;

  const userSet = new Set(ignoredUsers);
  const roleSet = new Set(ignoredRoles);

  for (const rid of roleIds) {
    if (rid && roleSet.has(rid)) return true;
  }

  for (const item of candidates) {
    if (!item) continue;
    const id = typeof item === 'string' ? item : item.id;
    if (!id) continue;
    if (userSet.has(id)) return true;

    if (roleSet.size) {
      let member = item?.roles?.cache ? item : null;
      if (!member) {
        member = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
      }
      if (member?.roles?.cache) {
        for (const rid of roleSet) {
          if (member.roles.cache.has(rid)) return true;
        }
      }
    }
  }
  return false;
}

async function fetchAuditExecutor(guild, type, targetId = null, maxAgeMs = 8000, predicate = null) {
  const logs = await guild.fetchAuditLogs({ type, limit: 5 }).catch(() => null);
  if (!logs?.entries?.size) return null;
  const now = Date.now();
  const hit = logs.entries.find(e => {
    if ((now - e.createdTimestamp) > maxAgeMs) return false;
    if (targetId && e.target?.id !== targetId) return false;
    if (predicate && !predicate(e)) return false;
    return true;
  });
  return hit?.executor || null;
}

function actorFooter(executor, fallback = null) {
  const ts = `<t:${Math.floor(Date.now() / 1000)}:f>`;
  if (executor) {
    const tag = executor.username || executor.tag || executor.id;
    return `@${tag} · ${ts}`;
  }
  return fallback ? `${fallback} · ${ts}` : ts;
}

function actionColorAndEmoji(cfg, action) {
  switch (action) {
    case 'ban':
    case 'softban':
      return { color: COLOR_DANGER, emoji: getEmoji(cfg, 'modBanRed') };
    case 'kick':
      return { color: COLOR_DANGER, emoji: getEmoji(cfg, 'modKick') };
    case 'mute':
      return { color: COLOR_WARNING, emoji: getEmoji(cfg, 'modMute') };
    case 'warn':
      return { color: COLOR_WARNING, emoji: getEmoji(cfg, 'modWarn') };
    case 'unban':
    case 'unmute':
    case 'temprole':
      return { color: COLOR_SUCCESS, emoji: getEmoji(cfg, 'checkBlk') };
    case 'untemprole':
      return { color: COLOR_INFO, emoji: getEmoji(cfg, 'roles') };
    case 'lock':
      return { color: COLOR_WARNING, emoji: getEmoji(cfg, 'modLock') };
    case 'unlock':
      return { color: COLOR_SUCCESS, emoji: getEmoji(cfg, 'modUnlock') };
    case 'purge':
      return { color: COLOR_DANGER, emoji: getEmoji(cfg, 'modDelete') };
    default:
      return { color: COLOR_INFO, emoji: getEmoji(cfg, 'modHammer') };
  }
}

function formatActionLabel(action) {
  const labels = {
    ban: 'Ban',
    softban: 'Softban',
    unban: 'Unban',
    kick: 'Kick',
    mute: 'Mute',
    unmute: 'Unmute',
    warn: 'Warn',
    lock: 'Lock',
    unlock: 'Unlock',
    purge: 'Purge',
    temprole: 'Temp Role',
    untemprole: 'Temp Role Expired',
  };
  return labels[action] || action;
}

function buildActionCasePanel(cfg, c) {
  const { color } = actionColorAndEmoji(cfg, c.action);
  const label = formatActionLabel(c.action);
  const who = c.target_tag || c.target_id;
  const isChannelAction = c.action === 'lock' || c.action === 'unlock' || c.action === 'purge';
  const reasonText = c.reason || 'No reason provided.';

  const lines = isChannelAction
    ? [
        `**Channel** ⋮ <#${c.target_id}>`,
        `**Moderator** ⋮ <@${c.mod_id}>`,
        '',
        `**Reason**`,
        `> *${reasonText}*`,
      ]
    : [
        `**User** ⋮ <@${c.target_id}>  *(\`${who}\` · \`${c.target_id}\`)*`,
        ...(c.role_id ? [`**Role** ⋮ <@&${c.role_id}>`] : []),
        `**Moderator** ⋮ <@${c.mod_id}>`,
        ...(c.duration_ms ? [`**Duration** ⋮ **${fmtDuration(c.duration_ms)}**${c.expires_at ? `  *(ends <t:${Math.floor(c.expires_at / 1000)}:R>)*` : ''}`] : []),
        ...(['warn', 'mute', 'ban', 'kick'].includes(c.action)
          ? [`**Appealable** ⋮ *${c.appealable ? 'Yes' : 'No'}*`]
          : []),
        '',
        `**Reason**`,
        `> *${reasonText}*`,
      ];

  const isImg = c.proof_url && /^https?:\/\/.+\.(?:png|jpe?g|gif|webp)(?:\?.*)?$/i.test(c.proof_url);
  if (c.proof_url && !isImg) lines.push('', `**Proof** ⋮ ${c.proof_url}`);

  return v2ModPanel({
    title: `Case #${c.case_num}  ·  ${label}`,
    subtitle: isChannelAction ? `Target: #${who}` : `Target: ${who}`,
    body: lines.join('\n'),
    imageUrl: isImg ? c.proof_url : null,
    footer: `ID: ${c.target_id} · Logged <t:${Math.floor((c.created_at || Date.now()) / 1000)}:f>`,
    accentColor: color,
  });
}

async function logActionCase(guild, caseEntry) {
  const cfg = DB.getConfig(guild.id);
  if (!isModSystemEnabled(cfg)) return null;
  if (await isActorOrTargetLogIgnored(guild, cfg, [caseEntry.mod_id, caseEntry.target_id])) return null;
  const sent = await sendLogCard(guild, 'logs_actions_channel_id', buildActionCasePanel(cfg, caseEntry));
  if (sent) {
    DB.updateModCase(guild.id, caseEntry.case_num, {
      log_channel_id: sent.channel.id,
      log_message_id: sent.id,
    });
  }
  return sent;
}

async function editActionLogCase(guild, caseEntry) {
  const cfg = DB.getConfig(guild.id);
  if (!isModSystemEnabled(cfg)) return false;
  if (await isActorOrTargetLogIgnored(guild, cfg, [caseEntry.mod_id, caseEntry.target_id])) return false;
  const chId = caseEntry.log_channel_id || cfg?.logs_actions_channel_id;
  if (!chId || !caseEntry.log_message_id) return false;
  const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
  const msg = ch ? await ch.messages.fetch(caseEntry.log_message_id).catch(() => null) : null;
  if (!msg) return false;
  await msg.edit(v2Payload(buildActionCasePanel(cfg, caseEntry), { allowedMentions: { parse: [] } })).catch(() => {});
  return true;
}

function truncateText(text, max = 1000) {
  const s = String(text || '').trim();
  if (!s) return '*Empty*';
  return s.length > max ? s.slice(0, max - 3) + '...' : s;
}

// ── Message Logs ────────────────────────────────────────────────
async function logMessageDelete(message) {
  if (!message?.guild || message.author?.bot || message.webhookId) return;

  const hasContent = Boolean(String(message.content || '').trim());
  const attachList = [...(message.attachments?.values() || [])].map(a => a.url);
  const stickerList = [...(message.stickers?.values() || [])].map(s => s.name).filter(Boolean);
  const hasEmbeds = Boolean(message.embeds?.length);

  // Skip empty uncached partial deletes (Discord sends no author/content for uncached
  // messages — which mostly happens when bot/spam messages auto-delete after cache eviction).
  if (!message.author && !hasContent && !attachList.length && !stickerList.length && !hasEmbeds) {
    return;
  }
  // Skip bot-like embed-only uncached deletions with no human author/text
  if (!message.author && !hasContent && !attachList.length && hasEmbeds) {
    return;
  }

  const cfg = DB.getConfig(message.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_messages_channel_id) return;
  if (await isActorOrTargetLogIgnored(message.guild, cfg, [message.member || message.author])) return;

  const executor = await fetchAuditExecutor(
    message.guild,
    AuditLogEvent.MessageDelete,
    message.author?.id || null,
    5000,
    (e) => e.extra?.channel?.id === message.channel.id
  );
  if (executor?.bot) return;
  if (executor && await isActorOrTargetLogIgnored(message.guild, cfg, [executor])) return;

  let content = hasContent ? truncateText(message.content, 1200) : null;
  if (!content) {
    if (stickerList.length) content = `*Sticker: ${stickerList.join(', ')}*`;
    else if (attachList.length) content = '*Attachment only (no text)*';
    else content = '*No text content*';
  }

  const metaLines = [
    `**Channel** ⋮ <#${message.channel.id}>`,
    `**Message ID** ⋮ \`${message.id}\``,
    message.author ? `**Author** ⋮ <@${message.author.id}> (\`${message.author.tag || message.author.id}\`)` : '**Author** ⋮ *Unknown (uncached)*',
    executor && executor.id !== message.author?.id ? `**Deleted by** ⋮ <@${executor.id}>` : null,
    message.createdTimestamp ? `**Created** ⋮ <t:${Math.floor(message.createdTimestamp / 1000)}:R>` : null,
  ].filter(Boolean);

  const msgBlock = [
    `**Message** ⋮\n${content}`,
    attachList.length ? `**Attachments** ⋮ ${attachList.join('\n')}` : null,
  ].filter(Boolean).join('\n');

  await sendLogCard(message.guild, 'logs_messages_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'modDelete')}  Message Deleted`,
    body: metaLines.join('\n'),
    sections: [msgBlock],
    footer: actorFooter(executor || message.author, `ID: ${message.author?.id || message.id}`),
    accentColor: COLOR_DANGER,
  }));
}

async function logMessageUpdate(oldMessage, newMessage) {
  if (!newMessage?.guild) return;
  const fullNew = newMessage.partial ? await newMessage.fetch().catch(() => null) : newMessage;
  if (!fullNew || fullNew.author?.bot || fullNew.webhookId) return;
  if (oldMessage?.author?.bot) return;

  const cfg = DB.getConfig(fullNew.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_messages_channel_id) return;
  if (await isActorOrTargetLogIgnored(fullNew.guild, cfg, [fullNew.member || fullNew.author])) return;

  const beforeRaw = oldMessage?.content;
  const afterRaw = fullNew.content ?? '';
  if (oldMessage?.partial && beforeRaw == null) {
    if (!afterRaw) return;
  } else if ((beforeRaw ?? '') === afterRaw) {
    return;
  }

  const metaLines = [
    `**Channel** ⋮ <#${fullNew.channel.id}>`,
    `**Author** ⋮ <@${fullNew.author.id}> (\`${fullNew.author.tag || fullNew.author.id}\`)`,
    `**Message** ⋮ [Jump to message](${fullNew.url}) (\`${fullNew.id}\`)`,
  ];

  const beforeText = beforeRaw != null ? truncateText(beforeRaw, 750) : '*Uncached original content*';
  const diffBlock =
    `**Before** ⋮\n${beforeText}\n` +
    `**After** ⋮\n${truncateText(afterRaw, 750)}`;

  await sendLogCard(fullNew.guild, 'logs_messages_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'modInfo')}  Message Edited`,
    body: metaLines.join('\n'),
    sections: [diffBlock],
    footer: actorFooter(fullNew.author, `ID: ${fullNew.author.id}`),
    accentColor: COLOR_WARNING,
  }));
}

async function logMessageDeleteBulk(messages, channel) {
  if (!channel?.guild) return;
  const cfg = DB.getConfig(channel.guild.id);
  const ch = await resolveLogChannel(channel.guild, cfg, 'logs_messages_channel_id');
  if (!ch) return;

  const executor = await fetchAuditExecutor(
    channel.guild,
    AuditLogEvent.MessageBulkDelete,
    null,
    6000,
    (e) => e.extra?.channel?.id === channel.id || e.target?.id === channel.id
  );
  if (executor && await isActorOrTargetLogIgnored(channel.guild, cfg, [executor])) return;

  const sorted = [...messages.values()].sort((a, b) => (a.createdTimestamp || 0) - (b.createdTimestamp || 0));
  const kept = [];
  for (const m of sorted) {
    if (m.author?.bot || m.webhookId) continue;
    if (!m.author && !m.content && !m.attachments?.size && !m.stickers?.size) continue;
    if (m.author && await isActorOrTargetLogIgnored(channel.guild, cfg, [m.member || m.author])) continue;
    kept.push(m);
  }
  if (!kept.length) return;

  const transcript = kept.map(m => {
    const ts = m.createdTimestamp ? new Date(m.createdTimestamp).toISOString() : 'unknown-time';
    const author = m.author ? `${m.author.tag} (${m.author.id})` : 'Unknown';
    const body = m.content || (m.attachments?.size ? `[${m.attachments.size} attachment(s)]` : '[Embed/Empty]');
    return `[${ts}] ${author}: ${body}`;
  }).join('\n') || 'No cached message text available.';

  const fileName = `DeletedMessages_${channel.id}.txt`;
  const attachment = new AttachmentBuilder(Buffer.from(transcript, 'utf8'), { name: fileName });

  const container = v2Container([
    v2Text(`### ${getEmoji(cfg, 'modDelete')}  ${kept.length} Messages Deleted`),
    v2Separator(true, 1),
    v2Text(`**Channel** ⋮ <#${channel.id}>${executor ? `\n**Deleted by** ⋮ <@${executor.id}>` : ''}`),
    { type: 13, file: { url: `attachment://${fileName}` } },
    v2Separator(true, 1),
    v2Text(`-# ${actorFooter(executor, 'Bulk delete transcript')}`),
  ], COLOR_DANGER);

  await ch.send({
    components: themeV2([container], channel.guild.id),
    files: [attachment],
    flags: COMPONENTS_V2_FLAG,
    allowedMentions: { parse: [] },
  }).catch(() => {});
}

// ── Role Logs ───────────────────────────────────────────────────
async function logMemberRoleUpdate(oldMember, newMember) {
  if (!newMember?.guild) return;
  const cfg = DB.getConfig(newMember.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_roles_channel_id) return;

  let logs = await newMember.guild.fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 5 }).catch(() => null);
  let hit = logs?.entries?.find(e => e.target?.id === newMember.id && (Date.now() - e.createdTimestamp) < 10_000);
  if (oldMember?.partial && !hit) {
    await new Promise(r => setTimeout(r, 350));
    logs = await newMember.guild.fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 5 }).catch(() => null);
    hit = logs?.entries?.find(e => e.target?.id === newMember.id && (Date.now() - e.createdTimestamp) < 10_000);
  }
  const executor = hit?.executor || null;

  let added = [];
  let removed = [];
  if (oldMember?.partial) {
    // When oldMember was uncached (partial), oldMember.roles.cache is empty — only trust audit log $add/$remove
    if (!hit?.changes?.length) return;
    for (const ch of hit.changes) {
      if (ch.key === '$add' && Array.isArray(ch.new)) {
        for (const item of ch.new) if (item?.id) added.push(item.id);
      } else if (ch.key === '$remove' && Array.isArray(ch.new)) {
        for (const item of ch.new) if (item?.id) removed.push(item.id);
      }
    }
  } else {
    const oldIds = new Set(oldMember.roles?.cache?.keys() || []);
    const newIds = new Set(newMember.roles?.cache?.keys() || []);
    added = [...newIds].filter(id => id !== newMember.guild.id && !oldIds.has(id));
    removed = [...oldIds].filter(id => id !== newMember.guild.id && !newIds.has(id));
  }

  if (!added.length && !removed.length) return;
  if (await isActorOrTargetLogIgnored(newMember.guild, cfg, [newMember, executor], [...added, ...removed])) return;

  const onlyAdded = added.length > 0 && removed.length === 0;
  const onlyRemoved = removed.length > 0 && added.length === 0;
  const titleLabel = onlyAdded ? 'User Roles Added' : onlyRemoved ? 'User Roles Removed' : 'User Roles Updated';
  const accentColor = onlyAdded ? COLOR_SUCCESS : onlyRemoved ? COLOR_DANGER : COLOR_WARNING;

  const lines = [
    `**User** ⋮ <@${newMember.id}> (\`${newMember.user?.tag || newMember.id}\`)`,
    added.length ? `**Added** ⋮ ${added.map(id => `<@&${id}>`).join(', ')}` : null,
    removed.length ? `**Removed** ⋮ ${removed.map(id => `<@&${id}>`).join(', ')}` : null,
    executor && executor.id !== newMember.id ? `**Updated by** ⋮ <@${executor.id}>` : null,
  ].filter(Boolean);

  await sendLogCard(newMember.guild, 'logs_roles_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'modInfo')}  ${titleLabel}`,
    body: lines.join('\n'),
    thumbnailUrl: newMember.user?.displayAvatarURL?.({ extension: 'png', size: 128 }) || null,
    footer: actorFooter(executor || newMember.user, `ID: ${newMember.id}`),
    accentColor,
  }));
}

// ── Join / Leave Logs ───────────────────────────────────────────
async function logMemberJoin(member) {
  if (!member?.guild) return;
  const cfg = DB.getConfig(member.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_joins_channel_id) return;
  if (await isActorOrTargetLogIgnored(member.guild, cfg, [member])) return;

  const lines = [
    `**User** ⋮ <@${member.id}> (\`${member.user.tag}\`)`,
    `**ID** ⋮ \`${member.id}\``,
    `**Account Created** ⋮ <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
    `**Members** ⋮ ${member.guild.memberCount}`,
  ];

  await sendLogCard(member.guild, 'logs_joins_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'checkBlk')}  User Joined`,
    body: lines.join('\n'),
    thumbnailUrl: member.user.displayAvatarURL({ extension: 'png', size: 128 }),
    footer: `ID: ${member.id}`,
    accentColor: COLOR_SUCCESS,
  }));
}

async function logMemberLeave(member) {
  if (!member?.guild) return;
  const cfg = DB.getConfig(member.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_joins_channel_id) return;
  if (await isActorOrTargetLogIgnored(member.guild, cfg, [member])) return;

  const roles = [...(member.roles?.cache?.values() || [])]
    .filter(r => r.id !== member.guild.id)
    .map(r => `<@&${r.id}>`);

  const lines = [
    `**User** ⋮ <@${member.id}> (\`${member.user?.tag || member.id}\`)`,
    `**ID** ⋮ \`${member.id}\``,
    member.joinedTimestamp ? `**Joined** ⋮ <t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : null,
    `**Roles** ⋮ ${roles.length ? roles.slice(0, 15).join(', ') : '*None*'}`,
    `**Members** ⋮ ${member.guild.memberCount}`,
  ].filter(Boolean);

  await sendLogCard(member.guild, 'logs_joins_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'cross')}  User Left`,
    body: lines.join('\n'),
    thumbnailUrl: member.user?.displayAvatarURL?.({ extension: 'png', size: 128 }) || null,
    footer: `ID: ${member.id}`,
    accentColor: COLOR_DANGER,
  }));
}

// ── Voice Channel Logs ──────────────────────────────────────────
async function logVoiceStateUpdate(oldState, newState) {
  const guild = newState?.guild || oldState?.guild;
  if (!guild) return;
  const cfg = DB.getConfig(guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_voice_channel_id) return;

  const member = newState.member || oldState.member;
  if (!member || member.user?.bot) return;
  if (await isActorOrTargetLogIgnored(guild, cfg, [member])) return;

  const oldCh = oldState.channel;
  const newCh = newState.channel;
  const countStr = (ch) => `${ch.members.size}/${ch.userLimit || '∞'}`;

  if (!oldCh && newCh) {
    await sendLogCard(guild, 'logs_voice_channel_id', v2ModPanel({
      title: `${getEmoji(cfg, 'modMic')}  User Joined Voice`,
      body: `**User** ⋮ <@${member.id}>\n**Channel** ⋮ <#${newCh.id}>\n**Users** ⋮ ${countStr(newCh)}`,
      footer: actorFooter(member.user, `ID: ${member.id}`),
      accentColor: COLOR_SUCCESS,
    }));
  } else if (oldCh && !newCh) {
    await sendLogCard(guild, 'logs_voice_channel_id', v2ModPanel({
      title: `${getEmoji(cfg, 'modMicOff')}  User Left Voice`,
      body: `**User** ⋮ <@${member.id}>\n**Channel** ⋮ <#${oldCh.id}>\n**Users** ⋮ ${countStr(oldCh)}`,
      footer: actorFooter(member.user, `ID: ${member.id}`),
      accentColor: COLOR_DANGER,
    }));
  } else if (oldCh && newCh && oldCh.id !== newCh.id) {
    await sendLogCard(guild, 'logs_voice_channel_id', v2ModPanel({
      title: `${getEmoji(cfg, 'modMic')}  User Switched Voice`,
      body:
        `**User** ⋮ <@${member.id}>\n` +
        `**Channel** ⋮ <#${newCh.id}> (${countStr(newCh)})\n` +
        `**Previous** ⋮ <#${oldCh.id}> (${countStr(oldCh)})`,
      footer: actorFooter(member.user, `ID: ${member.id}`),
      accentColor: COLOR_INFO,
    }));
  } else if (oldState.serverMute !== newState.serverMute || oldState.serverDeaf !== newState.serverDeaf) {
    const executor = await fetchAuditExecutor(guild, AuditLogEvent.MemberUpdate, member.id, 6000);
    if (executor && await isActorOrTargetLogIgnored(guild, cfg, [executor])) return;
    const changes = [];
    if (oldState.serverMute !== newState.serverMute) changes.push(newState.serverMute ? 'Server Muted' : 'Server Unmuted');
    if (oldState.serverDeaf !== newState.serverDeaf) changes.push(newState.serverDeaf ? 'Server Deafened' : 'Server Undeafened');
    await sendLogCard(guild, 'logs_voice_channel_id', v2ModPanel({
      title: `${getEmoji(cfg, 'modMicOff')}  Voice Moderation Update`,
      body:
        `**User** ⋮ <@${member.id}>\n**Change** ⋮ ${changes.join(', ')}` +
        (newCh ? `\n**Channel** ⋮ <#${newCh.id}>` : '') +
        (executor ? `\n**By** ⋮ <@${executor.id}>` : ''),
      footer: actorFooter(executor, `ID: ${member.id}`),
      accentColor: COLOR_WARNING,
    }));
  }
}

// ── Server Logs (Channels, Roles, Pins, Invites) ────────────────
async function logChannelCreate(channel) {
  if (!channel?.guild) return;
  const cfg = DB.getConfig(channel.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_server_channel_id) return;

  const executor = await fetchAuditExecutor(channel.guild, AuditLogEvent.ChannelCreate, channel.id, 8000);
  if (await isActorOrTargetLogIgnored(channel.guild, cfg, [executor])) return;

  const lines = [
    `**Channel** ⋮ <#${channel.id}> (\`#${channel.name}\`)`,
    `**ID** ⋮ \`${channel.id}\``,
    channel.parent ? `**Category** ⋮ ${channel.parent.name}` : null,
    executor ? `**Created by** ⋮ <@${executor.id}>` : null,
  ].filter(Boolean);

  await sendLogCard(channel.guild, 'logs_server_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'modInfo')}  Channel Created`,
    body: lines.join('\n'),
    footer: actorFooter(executor),
    accentColor: COLOR_SUCCESS,
  }));
}

async function logChannelDelete(channel) {
  if (!channel?.guild) return;
  const cfg = DB.getConfig(channel.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_server_channel_id) return;

  const executor = await fetchAuditExecutor(channel.guild, AuditLogEvent.ChannelDelete, channel.id, 8000);
  if (await isActorOrTargetLogIgnored(channel.guild, cfg, [executor])) return;

  const lines = [
    `**Name** ⋮ \`#${channel.name}\``,
    `**ID** ⋮ \`${channel.id}\``,
    channel.parent ? `**Category** ⋮ ${channel.parent.name}` : null,
    executor ? `**Deleted by** ⋮ <@${executor.id}>` : null,
  ].filter(Boolean);

  await sendLogCard(channel.guild, 'logs_server_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'modDelete')}  Channel Deleted`,
    body: lines.join('\n'),
    footer: actorFooter(executor),
    accentColor: COLOR_DANGER,
  }));
}

function formatOverwriteChanges(oldCh, newCh) {
  const oldCache = oldCh.permissionOverwrites?.cache;
  const newCache = newCh.permissionOverwrites?.cache;
  if (!oldCache && !newCache) return [];

  const allIds = new Set([...(oldCache?.keys() || []), ...(newCache?.keys() || [])]);
  const lines = [];

  for (const id of allIds) {
    const o = oldCache?.get(id);
    const n = newCache?.get(id);

    const owType = (n?.type ?? o?.type);
    const label = id === newCh.guild.id
      ? '`@everyone`'
      : owType === OverwriteType.Member
        ? `<@${id}>`
        : `<@&${id}>`;

    const oldAllow = o?.allow || new PermissionsBitField(0n);
    const oldDeny  = o?.deny  || new PermissionsBitField(0n);
    const newAllow = n?.allow || new PermissionsBitField(0n);
    const newDeny  = n?.deny  || new PermissionsBitField(0n);

    if (oldAllow.bitfield === newAllow.bitfield && oldDeny.bitfield === newDeny.bitfield) {
      continue;
    }

    const touchedPerms = new Set([
      ...oldAllow.toArray(),
      ...oldDeny.toArray(),
      ...newAllow.toArray(),
      ...newDeny.toArray(),
    ]);

    const permDiffs = [];
    for (const perm of touchedPerms) {
      const before = oldAllow.has(perm) ? 'Allow' : oldDeny.has(perm) ? 'Deny' : 'Default';
      const after  = newAllow.has(perm) ? 'Allow' : newDeny.has(perm) ? 'Deny' : 'Default';
      if (before !== after) {
        permDiffs.push(`\`${perm}\` (${before} → ${after})`);
      }
    }

    if (permDiffs.length) {
      const shown = permDiffs.slice(0, 6).join(', ') + (permDiffs.length > 6 ? ` *+${permDiffs.length - 6} more*` : '');
      lines.push(`• ${label} ⋮ ${shown}`);
    } else if (!o && n) {
      lines.push(`• ${label} ⋮ Overwrite added`);
    } else if (o && !n) {
      lines.push(`• ${label} ⋮ Overwrite removed`);
    }
  }

  return lines;
}

async function fetchChannelAuditInfo(guild, channelId, maxAgeMs = 8000) {
  const types = [
    AuditLogEvent.ChannelOverwriteUpdate,
    AuditLogEvent.ChannelOverwriteCreate,
    AuditLogEvent.ChannelOverwriteDelete,
    AuditLogEvent.ChannelUpdate,
  ];
  const now = Date.now();
  let best = null;

  for (const type of types) {
    const logs = await guild.fetchAuditLogs({ type, limit: 4 }).catch(() => null);
    if (!logs?.entries?.size) continue;
    const hit = logs.entries.find(e => (now - e.createdTimestamp) <= maxAgeMs && e.target?.id === channelId);
    if (hit && (!best || hit.createdTimestamp > best.createdTimestamp)) {
      best = hit;
    }
  }

  return {
    executor: best?.executor || null,
    reason: best?.reason || null,
  };
}

async function logChannelUpdate(oldCh, newCh) {
  if (!newCh?.guild) return;
  const cfg = DB.getConfig(newCh.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_server_channel_id) return;

  const changes = [];
  if (oldCh.name !== newCh.name) changes.push(`**Name** ⋮ \`${oldCh.name}\` → \`${newCh.name}\``);
  if ((oldCh.topic || '') !== (newCh.topic || '')) changes.push('**Topic** ⋮ Updated');
  if (oldCh.rateLimitPerUser !== newCh.rateLimitPerUser) changes.push(`**Slowmode** ⋮ ${oldCh.rateLimitPerUser || 0}s → ${newCh.rateLimitPerUser || 0}s`);
  const overwriteLines = formatOverwriteChanges(oldCh, newCh);
  if (overwriteLines.length) {
    changes.push(`**Permission Overwrites**\n${overwriteLines.join('\n')}`);
  }
  if (!changes.length) return;

  const { executor, reason } = await fetchChannelAuditInfo(newCh.guild, newCh.id, 8000);
  if (await isActorOrTargetLogIgnored(newCh.guild, cfg, [executor])) return;

  const bodyLines = [
    `**Channel** ⋮ <#${newCh.id}> (\`${newCh.id}\`)`,
    ...changes,
    executor ? `**Updated by** ⋮ <@${executor.id}>` : null,
    reason ? `**Audit Reason** ⋮ *${reason}*` : null,
  ].filter(Boolean);

  await sendLogCard(newCh.guild, 'logs_server_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'modInfo')}  Channel Updated`,
    body: bodyLines.join('\n'),
    footer: actorFooter(executor),
    accentColor: COLOR_INFO,
  }));
}

async function logRoleChange(guild, kind, role, oldRole = null) {
  const cfg = DB.getConfig(guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_server_channel_id) return;
  if (await isActorOrTargetLogIgnored(guild, cfg, [], [role.id])) return;

  let extra = null;
  if (kind === 'update' && oldRole) {
    const changes = [];
    if (oldRole.name !== role.name) {
      changes.push(`**Name** ⋮ \`${oldRole.name}\` → \`${role.name}\``);
    }
    if (oldRole.hexColor !== role.hexColor) {
      changes.push(`**Color** ⋮ \`${oldRole.hexColor}\` → \`${role.hexColor}\``);
    }
    if (oldRole.hoist !== role.hoist) {
      changes.push(`**Displayed Separately** ⋮ ${oldRole.hoist ? 'Yes' : 'No'} → ${role.hoist ? 'Yes' : 'No'}`);
    }
    if (oldRole.mentionable !== role.mentionable) {
      changes.push(`**Mentionable** ⋮ ${oldRole.mentionable ? 'Yes' : 'No'} → ${role.mentionable ? 'Yes' : 'No'}`);
    }
    if (oldRole.icon !== role.icon || oldRole.unicodeEmoji !== role.unicodeEmoji) {
      changes.push('**Icon** ⋮ Updated');
    }
    if (oldRole.permissions?.bitfield !== role.permissions?.bitfield) {
      const addedPerms = oldRole.permissions.missing(role.permissions, false);
      const removedPerms = role.permissions.missing(oldRole.permissions, false);
      if (addedPerms.length) changes.push(`**Added Perms** ⋮ ${addedPerms.slice(0, 8).map(p => `\`${p}\``).join(', ')}${addedPerms.length > 8 ? ` +${addedPerms.length - 8}` : ''}`);
      if (removedPerms.length) changes.push(`**Removed Perms** ⋮ ${removedPerms.slice(0, 8).map(p => `\`${p}\``).join(', ')}${removedPerms.length > 8 ? ` +${removedPerms.length - 8}` : ''}`);
    }
    // Skip position-only reorders triggered when another role is created/dragged
    if (!changes.length) return;
    extra = changes.join('\n');
  }

  const auditType = kind === 'create'
    ? AuditLogEvent.RoleCreate
    : kind === 'delete'
      ? AuditLogEvent.RoleDelete
      : AuditLogEvent.RoleUpdate;
  const executor = await fetchAuditExecutor(guild, auditType, role.id, 8000);
  if (await isActorOrTargetLogIgnored(guild, cfg, [executor], [role.id])) return;

  const titles = { create: 'Role Created', delete: 'Role Deleted', update: 'Role Updated' };
  const colors = { create: COLOR_SUCCESS, delete: COLOR_DANGER, update: COLOR_INFO };
  const actorLine = executor
    ? `\n**${kind === 'create' ? 'Created' : kind === 'delete' ? 'Deleted' : 'Updated'} by** ⋮ <@${executor.id}>`
    : '';

  await sendLogCard(guild, 'logs_server_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'modInfo')}  ${titles[kind] || 'Role Changed'}`,
    body: `**Role** ⋮ ${kind === 'delete' ? `\`@${role.name}\`` : `<@&${role.id}>`} (\`${role.id}\`)${extra ? `\n${extra}` : ''}${actorLine}`,
    footer: actorFooter(executor),
    accentColor: colors[kind] || COLOR_INFO,
  }));
}

async function logInviteEvent(invite, created = true) {
  if (!invite?.guild) return;
  const cfg = DB.getConfig(invite.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_server_channel_id) return;

  const auditType = created ? AuditLogEvent.InviteCreate : AuditLogEvent.InviteDelete;
  const executor = await fetchAuditExecutor(invite.guild, auditType, null, 8000, (e) => e.target?.code === invite.code)
    || invite.inviter
    || null;
  if (await isActorOrTargetLogIgnored(invite.guild, cfg, [executor, invite.inviter])) return;

  const lines = [
    `**Code** ⋮ \`${invite.code}\``,
    invite.channel ? `**Channel** ⋮ <#${invite.channel.id}>` : null,
    executor ? `**${created ? 'Created' : 'Deleted'} by** ⋮ <@${executor.id}>` : null,
    created ? `**Max Uses** ⋮ ${invite.maxUses || 'Unlimited'}` : null,
  ].filter(Boolean);
  await sendLogCard(invite.guild, 'logs_server_channel_id', v2ModPanel({
    title: `${getEmoji(cfg, 'modInfo')}  ${created ? 'Invite Created' : 'Invite Deleted'}`,
    body: lines.join('\n'),
    footer: actorFooter(executor),
    accentColor: created ? COLOR_INFO : COLOR_WARNING,
  }));
}

// ── Audit Log Mirror (captures native right-click ban/unban/kick/timeout) ──
async function handleGuildBanAdd(ban) {
  if (!ban?.guild || !ban.user) return;
  if (consumeModHandled(ban.guild.id, 'ban', ban.user.id)) return;
  const cfg = DB.getConfig(ban.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_actions_channel_id) return;

  const logs = await ban.guild.fetchAuditLogs({ type: AuditLogEvent.MemberBanAdd, limit: 3 }).catch(() => null);
  const hit = logs?.entries?.find(e => e.target?.id === ban.user.id && (Date.now() - e.createdTimestamp) < 10_000);
  if (hit?.executor?.id === ban.guild.client.user?.id) return;
  if (await isActorOrTargetLogIgnored(ban.guild, cfg, [hit?.executor, ban.user])) return;

  const entry = DB.addModCase({
    guildId: ban.guild.id,
    action: 'ban',
    targetId: ban.user.id,
    targetTag: ban.user.tag,
    modId: hit?.executor?.id || ban.guild.client.user.id,
    modTag: hit?.executor?.tag || 'Discord Audit Log',
    reason: hit?.reason || ban.reason || 'Banned via Discord UI',
    appealable: Boolean(cfg?.mod_appeal_defaults?.ban),
  });
  await logActionCase(ban.guild, entry);
}

async function handleGuildBanRemove(ban) {
  if (!ban?.guild || !ban.user) return;
  if (consumeModHandled(ban.guild.id, 'unban', ban.user.id)) return;
  const cfg = DB.getConfig(ban.guild.id);
  if (!isModSystemEnabled(cfg) || !cfg?.logs_actions_channel_id) return;

  const logs = await ban.guild.fetchAuditLogs({ type: AuditLogEvent.MemberBanRemove, limit: 3 }).catch(() => null);
  const hit = logs?.entries?.find(e => e.target?.id === ban.user.id && (Date.now() - e.createdTimestamp) < 10_000);
  if (hit?.executor?.id === ban.guild.client.user?.id) return;
  if (await isActorOrTargetLogIgnored(ban.guild, cfg, [hit?.executor, ban.user])) return;

  const entry = DB.addModCase({
    guildId: ban.guild.id,
    action: 'unban',
    targetId: ban.user.id,
    targetTag: ban.user.tag,
    modId: hit?.executor?.id || ban.guild.client.user.id,
    modTag: hit?.executor?.tag || 'Discord Audit Log',
    reason: hit?.reason || 'Unbanned via Discord UI',
  });
  await logActionCase(ban.guild, entry);
}

module.exports = {
  markModHandled,
  consumeModHandled,
  isActorOrTargetLogIgnored,
  buildActionCasePanel,
  logActionCase,
  editActionLogCase,
  logMessageDelete,
  logMessageUpdate,
  logMessageDeleteBulk,
  logMemberRoleUpdate,
  logMemberJoin,
  logMemberLeave,
  logVoiceStateUpdate,
  logChannelCreate,
  logChannelDelete,
  logChannelUpdate,
  logRoleChange,
  logInviteEvent,
  handleGuildBanAdd,
  handleGuildBanRemove,
};
