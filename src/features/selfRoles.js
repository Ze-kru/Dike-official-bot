'use strict';

const DB = require('../../db');
const { COMPONENTS_V2_FLAG } = require('../constants');
const { getEmoji, getStyleEmoji, isSoftStyle, isMinimalStyle, getBanner, getEmbedColor, loopDivider } = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Panel, v2Notice, v2Payload, themeV2,
} = require('../v2');

const DEFAULT_SELF_ROLES = {
  bannerUrl: 'https://i.postimg.cc/SxLNhmgj/roles-banner.png',
  accentColor: 3050495,
  channelId: null,
  messageId: null,
  pingsTitle: 'Pings',
  pings: [
    { roleId: '1541161767097344113', desc: 'Rare or valuable shop weapons', emojiKey: 'shop' },
    { roleId: '1539694697373765643', desc: 'Bump pings & bump rewards', emojiKey: 'bell' },
    { roleId: '1576081877423497437', desc: 'Server boss fights & rewards', emojiKey: 'sword' },
    { roleId: '1553537580551766046', desc: 'Server lottery updates', emojiKey: 'lotto' },
    { roleId: '1518502572326129684', desc: 'Live giveaway notifications', emojiKey: 'gift' },
    { roleId: '1541698481813463111', desc: 'Important server announcements', emojiKey: 'announce' },
    { roleId: '1518502678248816680', desc: 'Server event notifications', emojiKey: 'event' },
    { roleId: '1541436889083547698', desc: 'Distorted animal alerts', emojiKey: 'distorted' },
    { roleId: '1526474183029162054', desc: 'OwO bot update notifications', emojiKey: 'updates' },
    { roleId: '1555155923037716530', desc: 'Mini-game notifications', emojiKey: 'minigame' },
  ],
  exclusiveTitle: 'U donator and booster',
  requiredRoleIds: ['1523985916950089738', '1523966885333438464'],
  exclusives: [
    { roleId: '1562003458557743134' },
    { roleId: '1562002961603760160' },
    { roleId: '1562003252789248070' },
    { roleId: '1562003891644796968' },
    { roleId: '1562003702380757024' },
  ],
};

function getSelfRolesConfig(guildId) {
  const cfg = DB.getConfig(guildId);
  if (cfg?.self_roles) {
    return {
      ...DEFAULT_SELF_ROLES,
      ...cfg.self_roles,
      pings: Array.isArray(cfg.self_roles.pings) ? cfg.self_roles.pings : DEFAULT_SELF_ROLES.pings,
      exclusives: Array.isArray(cfg.self_roles.exclusives) ? cfg.self_roles.exclusives : DEFAULT_SELF_ROLES.exclusives,
      requiredRoleIds: Array.isArray(cfg.self_roles.requiredRoleIds) ? cfg.self_roles.requiredRoleIds : DEFAULT_SELF_ROLES.requiredRoleIds,
    };
  }
  return JSON.parse(JSON.stringify(DEFAULT_SELF_ROLES));
}

function resolveSelfRolesChannelMention(guild, sr = null) {
  const DEFAULT_SR_CH_ID = '1518993593925107712';
  const resolvedSr = sr || (guild ? getSelfRolesConfig(guild.id) : null);
  const staffChannelRe = /\b(?:staff|admin|mod|cmd|cmds|test|log|logs)\b/i;

  if (resolvedSr?.channelId) {
    const ch = guild?.channels?.cache?.get(resolvedSr.channelId);
    if (ch && !staffChannelRe.test(ch.name || '')) {
      return `<#${ch.id}>`;
    }
  }
  if (guild?.channels?.cache) {
    if (guild.channels.cache.has(DEFAULT_SR_CH_ID)) {
      return `<#${DEFAULT_SR_CH_ID}>`;
    }
    const byName = guild.channels.cache.find(c => /self[-_\s]?roles?/i.test(c.name || ''));
    if (byName) return `<#${byName.id}>`;
  }
  return `<#${DEFAULT_SR_CH_ID}>`;
}

function memberQualifiesForGradientPerks(guild, member, cfg = null, sr = null) {
  if (!guild || !member) return false;
  cfg = cfg || DB.getConfig(guild.id);
  sr = sr || getSelfRolesConfig(guild.id);

  if (member.premiumSinceTimestamp) return true;
  if (guild.roles.premiumSubscriberRole && member.roles?.cache?.has(guild.roles.premiumSubscriberRole.id)) return true;
  if (cfg?.boost_role_id && member.roles?.cache?.has(cfg.boost_role_id)) return true;
  if (DB.getBoostMemberState(guild.id, member.id)?.manual_grant) return true;

  const reqs = Array.isArray(sr?.requiredRoleIds) ? sr.requiredRoleIds : [];
  if (!reqs.length) return true;
  if (reqs.some(rid => member.roles?.cache?.has(rid))) return true;

  const donorTiers = Array.isArray(cfg?.donation_tiers) ? cfg.donation_tiers : [];
  return donorTiers.some(t => Number(t?.threshold) >= 1_000_000 && t?.roleId && member.roles?.cache?.has(t.roleId));
}

function saveSelfRolesConfig(guildId, sr) {
  DB.setConfigField(guildId, 'self_roles', sr);
}

function parseEmojiInput(input) {
  if (!input) return null;
  const trimmed = input.trim();
  const custom = trimmed.match(/^<(a)?:(\w+):(\d{17,20})>$/);
  if (custom) {
    return { animated: !!custom[1], emojiName: custom[2], emojiId: custom[3], unicode: null };
  }
  if (/^\d{17,20}$/.test(trimmed)) {
    return { animated: false, emojiName: 'emoji', emojiId: trimmed, unicode: null };
  }
  return { animated: false, emojiName: null, emojiId: null, unicode: trimmed };
}

function resolveRoleEmojiString(item, cfg) {
  if (item.emojiId) {
    return `<${item.animated ? 'a' : ''}:${item.emojiName || 'emoji'}:${item.emojiId}>`;
  }
  if (item.unicode) return item.unicode;
  if (item.emojiKey) return getEmoji(cfg, item.emojiKey);
  return '✦';
}

function resolveButtonEmoji(item, cfg) {
  if (item.emojiId) {
    return { id: item.emojiId, name: item.emojiName || 'emoji', animated: !!item.animated };
  }
  if (item.unicode) return item.unicode;
  if (item.emojiKey) {
    const val = getEmoji(cfg, item.emojiKey);
    const parsed = parseEmojiInput(val);
    if (parsed?.emojiId) {
      return { id: parsed.emojiId, name: parsed.emojiName || 'emoji', animated: !!parsed.animated };
    }
    if (parsed?.unicode) return parsed.unicode;
  }
  return null;
}

function padNum(idx) {
  return String(idx + 1).padStart(2, '0');
}

function chunkButtons(buttons, size = 5) {
  const rows = [];
  for (let i = 0; i < buttons.length; i += size) {
    rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + size)).toJSON());
  }
  return rows;
}

function buildSelfRolesComponents(guildId) {
  const cfg   = DB.getConfig(guildId);
  const sr    = getSelfRolesConfig(guildId);
  const soft  = isSoftStyle(cfg);
  const minimal = isMinimalStyle(cfg);
  const color = (soft || minimal)
    ? (cfg?.embed_color ?? getEmbedColor(cfg))
    : (sr.accentColor ?? cfg?.embed_color ?? 3050495);
  const top   = [];

  const hasSoftOverride = soft && cfg?.banners_softwhite
    && Object.prototype.hasOwnProperty.call(cfg.banners_softwhite, 'roles');
  const bannerUrl = hasSoftOverride
    ? (cfg.banners_softwhite.roles || null)
    : minimal
      ? getBanner(cfg, 'roles')
      : (getBanner(cfg, 'roles') || sr.bannerUrl);
  if (bannerUrl) {
    top.push(v2Container([
      { type: 12, items: [{ media: { url: bannerUrl } }] },
    ], color));
  }

  // ── Section 1: Pings (Multi-toggle) ───────────────────────────
  if (sr.pings.length) {
    const hdrL = getStyleEmoji(cfg, 'swirlL', 'softBowSatin');
    const hdrM = getStyleEmoji(cfg, 'ribbonW', 'softBunnyHeart');
    const hdrR = getStyleEmoji(cfg, 'twinkle', 'softStarsTrio');
    top.push(v2Text(
      minimal
        ? `${getEmoji(cfg, 'bell')}   **${sr.pingsTitle || 'Pings'}**`
        : `### ${hdrL}   ${hdrM}   ·   ***${sr.pingsTitle || 'Pings'}***   ${hdrR}`
    ));

    const pingLines = sr.pings.map((p, i) =>
      `\`${padNum(i)}.\`   ${resolveRoleEmojiString(p, cfg)}   ${minimal ? '—' : '⋮'}   ${minimal ? p.desc.toLowerCase() : p.desc}`
    ).join('\n');

    const pingButtons = sr.pings.slice(0, 25).map((p, i) => {
      const btn = new ButtonBuilder()
        .setCustomId(`sr_ping_${p.roleId}`)
        .setStyle(ButtonStyle.Secondary);
      const emj = resolveButtonEmoji(p, cfg);
      if (emj) btn.setEmoji(emj);
      else btn.setLabel(`${padNum(i)}.`);
      return btn;
    });

    top.push(v2Container([
      v2Text(
        minimal
          ? `${pingLines}\n\n-# toggle anytime in \`/profile\` (\`-p\`) → **settings**`
          : `${pingLines}\n\n*Toggleable anytime inside \`/profile\` (\`-p\`) → **Settings**.*\n\n${loopDivider(cfg)}`
      ),
      v2Separator(true, 1),
      ...chunkButtons(pingButtons, 5),
    ], color));
  }

  // ── Section 2: Exclusive / Gradient Roles ─────────────────────
  if (sr.exclusives.length) {
    const exL = getStyleEmoji(cfg, 'dagger', 'softBowFluffy');
    const exR = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
    top.push(v2Text(
      minimal
        ? `${getEmoji(cfg, 'roles')}   **${sr.exclusiveTitle || 'U donator and booster'}**`
        : `### ${exL}   ·   ***${sr.exclusiveTitle || 'U donator and booster'}***   ${exR}`
    ));

    const wingL   = getStyleEmoji(cfg, 'wingL', 'softWingSmL');
    const wingR   = getStyleEmoji(cfg, 'wingR', 'softWingSmR');
    const starOut = minimal ? getEmoji(cfg, 'starOut') : getStyleEmoji(cfg, 'starOut', 'softHeartPearl');

    const reqLine = minimal
      ? (sr.requiredRoleIds.length
          ? `${sr.requiredRoleIds.map(id => `<@&${id}>`).join('  /  ')}\n-# pick one role — clicking again removes it, choosing another swaps it`
          : `-# pick one role — clicking again removes it, choosing another swaps it`)
      : (sr.requiredRoleIds.length
          ? `${wingL}  ${sr.requiredRoleIds.map(id => `<@&${id}>`).join('   /   ')}  ${wingR}\n*Pick one role — clicking again removes it, choosing another swaps it.*`
          : `${wingL}  *Pick one role*  ${wingR}\n*Clicking again removes it, choosing another swaps it.*`);

    const exclLines = sr.exclusives.map((e, i) =>
      minimal
        ? `\`${padNum(i)}.\`   —   <@&${e.roleId}>`
        : `\`${padNum(i)}.\`   ${starOut}   ⋮   <@&${e.roleId}>`
    ).join('\n');

    const exclButtons = sr.exclusives.slice(0, 25).map((e, i) =>
      new ButtonBuilder()
        .setCustomId(`sr_excl_${e.roleId}`)
        .setLabel(`${padNum(i)}.`)
        .setStyle(ButtonStyle.Secondary)
    );

    top.push(v2Container([
      v2Text(`${reqLine}\n\n${exclLines}`),
      v2Separator(true, 1),
      ...chunkButtons(exclButtons, 5),
    ], color));
  }

  return themeV2(top, guildId);
}

async function postOrRefreshSelfRoles(guild, targetChannel = null) {
  const sr = getSelfRolesConfig(guild.id);
  const payload = {
    components: buildSelfRolesComponents(guild.id),
    flags: COMPONENTS_V2_FLAG,
    allowedMentions: { parse: [] },
  };

  if (targetChannel) {
    const sent = await targetChannel.send(payload);
    sr.channelId = targetChannel.id;
    sr.messageId = sent.id;
    saveSelfRolesConfig(guild.id, sr);
    return { action: 'posted', channelId: targetChannel.id, messageId: sent.id };
  }

  if (!sr.channelId || !sr.messageId) {
    return { action: 'none' };
  }

  const ch = guild.channels.cache.get(sr.channelId)
    || await guild.channels.fetch(sr.channelId).catch(() => null);
  if (!ch) return { action: 'missing_channel' };

  const msg = await ch.messages.fetch(sr.messageId).catch(() => null);
  if (!msg) return { action: 'missing_message' };

  await msg.edit(payload);
  return { action: 'updated', channelId: ch.id, messageId: msg.id };
}

async function handleSelfRoleButton(interaction) {
  if (!interaction.guild || !interaction.member) return;
  const id     = interaction.customId;
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => interaction.member);
  const sr     = getSelfRolesConfig(interaction.guild.id);
  const cfg    = DB.getConfig(interaction.guild.id);
  const sp     = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const warn   = getEmoji(cfg, 'warn');
  const cross  = getEmoji(cfg, 'cross');
  const lock   = getEmoji(cfg, 'lock');

  if (id.startsWith('sr_ping_')) {
    const roleId = id.slice('sr_ping_'.length);
    const valid  = sr.pings.some(p => p.roleId === roleId);
    if (!valid) {
      return interaction.reply(v2Payload(v2Notice(`${warn}   This role option is no longer configured.`), { ephemeral: true })).catch(() => {});
    }
    const role = interaction.guild.roles.cache.get(roleId)
      || await interaction.guild.roles.fetch(roleId).catch(() => null);
    if (!role) {
      return interaction.reply(v2Payload(v2Notice(`${warn}   That role could not be found in this server.`), { ephemeral: true })).catch(() => {});
    }

    const has = member.roles.cache.has(role.id);
    try {
      if (has) {
        await member.roles.remove(role, 'Self-roles toggle');
        return interaction.reply(v2Payload(
          v2Notice(`${sp}   Removed <@&${role.id}> from your roles.`),
          { ephemeral: true, allowedMentions: { parse: [] } }
        ));
      }
      await member.roles.add(role, 'Self-roles toggle');
      return interaction.reply(v2Payload(
        v2Notice(`${sp}   Added <@&${role.id}> to your roles!`),
        { ephemeral: true, allowedMentions: { parse: [] } }
      ));
    } catch (err) {
      return interaction.reply(v2Payload(
        v2Notice(`${cross}   Couldn't update <@&${role.id}> — check my role hierarchy (${err.message}).`),
        { ephemeral: true, allowedMentions: { parse: [] } }
      )).catch(() => {});
    }
  }

  if (id.startsWith('sr_excl_')) {
    const roleId = id.slice('sr_excl_'.length);
    const valid  = sr.exclusives.some(e => e.roleId === roleId);
    if (!valid) {
      return interaction.reply(v2Payload(v2Notice(`${warn}   This exclusive role is no longer configured.`), { ephemeral: true })).catch(() => {});
    }

    if (sr.requiredRoleIds.length > 0 && !memberQualifiesForGradientPerks(interaction.guild, member, cfg, sr)) {
      const reqMentions = sr.requiredRoleIds.map(reqId => `<@&${reqId}>`).join(' or ');
      return interaction.reply(v2Payload(
        v2Notice(`${lock}   Only members with ${reqMentions} can pick from these roles.`),
        { ephemeral: true, allowedMentions: { parse: [] } }
      )).catch(() => {});
    }

    const targetRole = interaction.guild.roles.cache.get(roleId)
      || await interaction.guild.roles.fetch(roleId).catch(() => null);
    if (!targetRole) {
      return interaction.reply(v2Payload(v2Notice(`${warn}   That role could not be found in this server.`), { ephemeral: true })).catch(() => {});
    }

    const exclusiveIds  = sr.exclusives.map(e => e.roleId);
    const currentlyHeld = exclusiveIds.filter(rid => member.roles.cache.has(rid));

    try {
      if (member.roles.cache.has(targetRole.id)) {
        await member.roles.remove(targetRole, 'Self-roles exclusive toggle off');
        return interaction.reply(v2Payload(
          v2Notice(`${sp}   Removed <@&${targetRole.id}>.`),
          { ephemeral: true, allowedMentions: { parse: [] } }
        ));
      }

      const toRemove = currentlyHeld.filter(rid => rid !== targetRole.id);
      if (toRemove.length) {
        await member.roles.remove(toRemove, 'Self-roles exclusive swap');
      }
      await member.roles.add(targetRole, 'Self-roles exclusive equip');

      const swapNote = toRemove.length
        ? `\n-# Replaced ${toRemove.map(rid => `<@&${rid}>`).join(', ')}`
        : '';
      return interaction.reply(v2Payload(
        v2Notice(`${sp}   Equipped <@&${targetRole.id}>!${swapNote}`),
        { ephemeral: true, allowedMentions: { parse: [] } }
      ));
    } catch (err) {
      return interaction.reply(v2Payload(
        v2Notice(`${cross}   Couldn't update <@&${targetRole.id}> — check my role hierarchy (${err.message}).`),
        { ephemeral: true, allowedMentions: { parse: [] } }
      )).catch(() => {});
    }
  }
}

function buildSelfRolesSummaryComponents(guildId) {
  const cfg = DB.getConfig(guildId);
  const sr  = getSelfRolesConfig(guildId);
  const pingsText = sr.pings.length
    ? sr.pings.map((p, i) => `**${padNum(i)}.** ${resolveRoleEmojiString(p, cfg)} <@&${p.roleId}> — ${p.desc}`).join('\n')
    : '*None*';
  const exclText = sr.exclusives.length
    ? sr.exclusives.map((e, i) => `**${padNum(i)}.** <@&${e.roleId}>`).join('\n')
    : '*None*';
  const reqText = sr.requiredRoleIds.length
    ? sr.requiredRoleIds.map(id => `<@&${id}>`).join(', ')
    : '*Everyone (no requirement)*';

  return v2Panel({
    title: `${getEmoji(cfg, 'roles')}  Self-Roles Configuration`,
    body:
      `**Panel message** ⋮ ${sr.channelId && sr.messageId ? `<#${sr.channelId}> (\`${sr.messageId}\`)` : 'Not posted yet'}\n` +
      `**Banner** ⋮ ${sr.bannerUrl ? `[Link](${sr.bannerUrl})` : 'None'}\n\n` +
      `**1 · ${sr.pingsTitle} (Multi-toggle):**\n${pingsText}\n\n` +
      `**2 · ${sr.exclusiveTitle} (Single-select):**\n**Allowed for:** ${reqText}\n${exclText}`,
    footer: 'Use /roles refresh after editing to update the live panel.',
  });
}

module.exports = {
  getSelfRolesConfig,
  saveSelfRolesConfig,
  resolveSelfRolesChannelMention,
  memberQualifiesForGradientPerks,
  parseEmojiInput,
  resolveRoleEmojiString,
  resolveButtonEmoji,
  buildSelfRolesComponents,
  postOrRefreshSelfRoles,
  handleSelfRoleButton,
  buildSelfRolesSummaryComponents,
};
