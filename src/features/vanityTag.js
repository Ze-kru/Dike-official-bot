'use strict';

const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_DANGER } = require('../constants');
const { fmtDuration, getEmoji } = require('../utils');
const { v2ModPanel, sendV2 } = require('../v2');
const { isActorOrTargetLogIgnored } = require('./logging');

function hasServerTag(user, guildId) {
  return Boolean(
    user?.primaryGuild
    && user.primaryGuild.identityGuildId === guildId
    && user.primaryGuild.identityEnabled === true
  );
}

async function logVanityRoleChange(guild, member, equipped, { tagName = null, equippedAt = null } = {}) {
  const cfg = DB.getConfig(guild.id);
  const chId = cfg?.logs_roles_channel_id;
  if (!chId) return;
  if (await isActorOrTargetLogIgnored(guild, cfg, [member], [cfg?.vanity_role_id].filter(Boolean))) return;

  const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
  if (!ch?.isTextBased?.()) return;

  const roleId = cfg?.vanity_role_id;
  const now = Date.now();
  const heldMs = equippedAt ? Math.max(0, now - equippedAt) : null;

  const lines = equipped
    ? [
        `**User** ⋮ <@${member.id}> (\`${member.user.tag}\`)`,
        tagName ? `**Server Tag** ⋮ \`${tagName}\`` : null,
        roleId ? `**Role Granted** ⋮ <@&${roleId}>` : null,
        `**Equipped At** ⋮ <t:${Math.floor(now / 1000)}:F>`,
      ].filter(Boolean)
    : [
        `**User** ⋮ <@${member.id}> (\`${member.user.tag}\`)`,
        tagName ? `**Previous Tag** ⋮ \`${tagName}\`` : null,
        roleId ? `**Role Removed** ⋮ <@&${roleId}>` : null,
        equippedAt ? `**Equipped At** ⋮ <t:${Math.floor(equippedAt / 1000)}:F>` : null,
        heldMs !== null ? `**Tag Held For** ⋮ ${fmtDuration(heldMs)} (${Math.floor(heldMs / 60_000)}m)` : null,
      ].filter(Boolean);

  await sendV2(ch, v2ModPanel({
    title: `${getEmoji(cfg, equipped ? 'checkBlk' : 'cross')}  Server Tag ${equipped ? 'Equipped' : 'Removed'}`,
    body: lines.join('\n'),
    thumbnailUrl: member.user.displayAvatarURL({ extension: 'png', size: 128 }),
    footer: `ID: ${member.id}`,
    accentColor: equipped ? COLOR_SUCCESS : COLOR_DANGER,
  }), { allowedMentions: { parse: [] } });
}

function isVanityUserIgnored(cfg, userId) {
  return Array.isArray(cfg?.vanity_ignored_user_ids) && cfg.vanity_ignored_user_ids.includes(userId);
}

async function syncMemberVanityTag(member, { logChange = true } = {}) {
  if (!member?.guild || member.user?.bot) return { changed: false };
  const guild = member.guild;
  const cfg = DB.getConfig(guild.id);
  if (isVanityUserIgnored(cfg, member.id)) return { changed: false };
  const roleId = cfg?.vanity_role_id;
  if (!roleId) return { changed: false };

  const role = guild.roles.cache.get(roleId) || await guild.roles.fetch(roleId).catch(() => null);
  if (!role) return { changed: false };

  const equippedNow = hasServerTag(member.user, guild.id);
  const prevState = DB.getVanityTagState(guild.id, member.id);
  const hasRole = member.roles.cache.has(roleId);

  if (equippedNow) {
    if (!hasRole) {
      await member.roles.add(role, 'Equipped server tag (vanity)').catch(() => {});
    }
    if (!prevState) {
      const now = Date.now();
      const tagName = member.user.primaryGuild?.tag || guild.name;
      DB.setVanityTagState(guild.id, member.id, { equipped_at: now, tag: tagName });
      if (logChange) {
        await logVanityRoleChange(guild, member, true, { tagName });
      }
      return { changed: true, equipped: true };
    }
    return { changed: !hasRole, equipped: true };
  }

  // Not equipped anymore
  if (hasRole) {
    await member.roles.remove(role, 'Removed server tag (vanity)').catch(() => {});
  }
  if (prevState || hasRole) {
    DB.setVanityTagState(guild.id, member.id, null);
    if (logChange) {
      await logVanityRoleChange(guild, member, false, {
        tagName: prevState?.tag || null,
        equippedAt: prevState?.equipped_at || null,
      });
    }
    return { changed: true, equipped: false };
  }

  return { changed: false };
}

async function handleUserVanityUpdate(client, oldUser, newUser) {
  const prevId = oldUser?.primaryGuild?.identityEnabled ? oldUser.primaryGuild.identityGuildId : null;
  const nextId = newUser?.primaryGuild?.identityEnabled ? newUser.primaryGuild.identityGuildId : null;
  if (prevId === nextId && oldUser?.primaryGuild?.tag === newUser?.primaryGuild?.tag) return;

  for (const guild of client.guilds.cache.values()) {
    const cfg = DB.getConfig(guild.id);
    if (!cfg?.vanity_role_id) continue;
    const member = guild.members.cache.get(newUser.id)
      || await guild.members.fetch(newUser.id).catch(() => null);
    if (member) {
      await syncMemberVanityTag(member, { logChange: true }).catch(() => {});
    }
  }
}

async function syncAllGuildVanityTags(guild) {
  const cfg = DB.getConfig(guild.id);
  if (!cfg?.vanity_role_id) return { scanned: 0, equipped: 0, removed: 0 };
  const members = await guild.members.fetch().catch(() => null);
  if (!members) return { scanned: 0, equipped: 0, removed: 0 };

  let scanned = 0, equipped = 0, removed = 0;
  for (const member of members.values()) {
    if (member.user?.bot) continue;
    scanned++;
    const res = await syncMemberVanityTag(member, { logChange: false }).catch(() => ({ changed: false }));
    if (res.changed) {
      if (res.equipped) equipped++;
      else removed++;
    }
  }
  return { scanned, equipped, removed };
}

module.exports = {
  hasServerTag,
  isVanityUserIgnored,
  syncMemberVanityTag,
  handleUserVanityUpdate,
  syncAllGuildVanityTags,
};
