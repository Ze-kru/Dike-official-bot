'use strict';

const DB = require('../../db');
const { COMPONENTS_V2_FLAG } = require('../constants');
const { getEmoji, getStyleEmoji, isSoftStyle, isMinimalStyle, getBanner, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider } = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Media, v2Panel, v2Notice, v2Payload, themeV2,
} = require('../v2');

const OLD_SELF_ROLE_BANNER = 'https://i.postimg.cc/SxLNhmgj/roles-banner.png';

const DEFAULT_SELF_ROLES = {
  bannerUrl: 'https://i.postimg.cc/q7qXTDJH/owo-town-selfrole-banner.gif',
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
  exclusiveTitle: '1M+ Donator & Booster Gradient Roles',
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
    const rawExTitle = cfg.self_roles.exclusiveTitle;
    const exclusiveTitle = (!rawExTitle || /^u donator and booster$/i.test(String(rawExTitle).trim()))
      ? DEFAULT_SELF_ROLES.exclusiveTitle
      : rawExTitle;
    const rawBannerUrl = cfg.self_roles.bannerUrl;
    const bannerUrl = (!rawBannerUrl || rawBannerUrl === OLD_SELF_ROLE_BANNER)
      ? DEFAULT_SELF_ROLES.bannerUrl
      : rawBannerUrl;
    return {
      ...DEFAULT_SELF_ROLES,
      ...cfg.self_roles,
      bannerUrl,
      exclusiveTitle,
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

function countV2Components(items) {
  let count = 0;
  for (const item of items || []) {
    if (!item || typeof item !== 'object') continue;
    count += 1;
    if (Array.isArray(item.components)) count += countV2Components(item.components);
    if (item.accessory) count += countV2Components([item.accessory]);
    if (Array.isArray(item.items)) count += item.items.length;
  }
  return count;
}

function buildSelfRolesComponents(guildId) {
  const cfg     = DB.getConfig(guildId);
  const sr      = getSelfRolesConfig(guildId);
  const soft    = isSoftStyle(cfg);
  const minimal = isMinimalStyle(cfg);
  const color   = getEmbedColor(cfg);

  const hasSoftOverride = soft && cfg?.banners_softwhite
    && Object.prototype.hasOwnProperty.call(cfg.banners_softwhite, 'roles');
  const hasMinOverride = minimal && cfg?.banners_minimal
    && Object.prototype.hasOwnProperty.call(cfg.banners_minimal, 'roles');
  const bannerUrl = hasSoftOverride
    ? (cfg.banners_softwhite.roles || null)
    : hasMinOverride
      ? (cfg.banners_minimal.roles || null)
      : (getBanner(cfg, 'roles') || sr.bannerUrl);

  const rolesIcon = getEmoji(cfg, 'roles');
  const bellIcon  = getEmoji(cfg, 'bell');
  const sp        = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  // ── Ping Roles Section ────────────────────────────────────────
  let pingText = null;
  let pingRows = [];
  if (sr.pings.length) {
    const pingTitle = sr.pingsTitle || 'Pings';
    const pingHeading = minimal
      ? `${bellIcon}   **${pingTitle.toLowerCase()}**  ·  *tap to toggle*`
      : `### ${getStyleEmoji(cfg, 'swirlL', 'softBowSatin')}   ${getStyleEmoji(cfg, 'ribbonW', 'softBunnyHeart')}   ·   ***${pingTitle}***   ${getStyleEmoji(cfg, 'twinkle', 'softStarsTrio')}`;

    const pingLines = sr.pings.map((p, i) => {
      const emj = resolveRoleEmojiString(p, cfg);
      return minimal
        ? `\`${padNum(i)}.\`  ${emj}  <@&${p.roleId}>  —  *${p.desc.toLowerCase()}*`
        : `\`${padNum(i)}.\`   ${emj}   <@&${p.roleId}>  ⋮  ${p.desc}`;
    }).join('\n');

    const pingButtons = sr.pings.slice(0, 25).map((p, i) => {
      const btn = new ButtonBuilder()
        .setCustomId(`sr_ping_${p.roleId}`)
        .setStyle(ButtonStyle.Secondary);
      const emj = resolveButtonEmoji(p, cfg);
      if (emj) btn.setEmoji(emj);
      else btn.setLabel(`${padNum(i)}`);
      return btn;
    });

    pingText = `${pingHeading}\n\n${pingLines}`;
    pingRows = chunkButtons(pingButtons, 5);
  }

  // ── Exclusive / Gradient Roles Section ────────────────────────
  let exclText = null;
  let exclRows = [];
  if (sr.exclusives.length) {
    const exclTitle = sr.exclusiveTitle || '1M+ Donator & Booster Gradient Roles';
    const starOut   = minimal ? getEmoji(cfg, 'starOut') : getStyleEmoji(cfg, 'starOut', 'softHeartPearl');
    const wingL     = getStyleEmoji(cfg, 'wingL', 'softWingSmL');
    const wingR     = getStyleEmoji(cfg, 'wingR', 'softWingSmR');
    const exclHeading = minimal
      ? `${rolesIcon}   **${exclTitle.toLowerCase()}**  ·  *pick one*`
      : `### ${getStyleEmoji(cfg, 'dagger', 'softBowFluffy')}   ·   ***${exclTitle}***   ${getStyleEmoji(cfg, 'starOut', 'softStarGlow')}`;

    const reqLine = minimal
      ? (sr.requiredRoleIds.length
          ? `-# requires ${sr.requiredRoleIds.map(id => `<@&${id}>`).join(' or ')} · tap again to remove`
          : `-# pick one role · tap again to remove or swap`)
      : (sr.requiredRoleIds.length
          ? `${wingL}  ${sr.requiredRoleIds.map(id => `<@&${id}>`).join('   /   ')}  ${wingR}\n*Pick one colour role — clicking again removes it, choosing another swaps it.*`
          : `${wingL}  *Pick one role*  ${wingR}\n*Clicking again removes it, choosing another swaps it.*`);

    const exclLines = sr.exclusives.map((e, i) =>
      minimal
        ? `\`${padNum(i)}.\`  —  <@&${e.roleId}>`
        : `\`${padNum(i)}.\`   ${starOut}   ⋮   <@&${e.roleId}>`
    ).join('\n');

    const exclButtons = sr.exclusives.slice(0, 25).map((e, i) =>
      new ButtonBuilder()
        .setCustomId(`sr_excl_${e.roleId}`)
        .setLabel(padNum(i))
        .setStyle(ButtonStyle.Secondary)
    );

    exclText = `${exclHeading}\n${reqLine}\n\n${exclLines}`;
    exclRows = chunkButtons(exclButtons, 5);
  }

  // ── Unified Panel Assembly ────────────────────────────────────
  const headerText = minimal
    ? `${rolesIcon}   **self roles**\n-# notification pings & exclusive gradient perks`
    : `## ${spacedTitle(cfg, 'Self-Roles', 'roles')}\n> ${spacedSubtitle(cfg, 'Notification Pings & Exclusive Perks')}`;

  const footerLine = minimal
    ? `-# customize anytime in \`/profile\` (\`-p\`) → **settings** & **perk**`
    : `-# ${sp} Customize anytime inside \`/profile\` (\`-p\`) → **Settings** & **Perk**`;

  const unifiedInner = [];
  if (bannerUrl) {
    unifiedInner.push(v2Media(bannerUrl));
    unifiedInner.push(v2Separator(true, 1));
  }
  unifiedInner.push(v2Text(headerText));

  if (pingText) {
    unifiedInner.push(v2Separator(true, 1));
    unifiedInner.push(v2Text(pingText));
    unifiedInner.push(v2Separator(true, 1));
    unifiedInner.push(...pingRows);
  }

  if (exclText) {
    unifiedInner.push(v2Separator(true, 1));
    unifiedInner.push(v2Text(exclText));
    unifiedInner.push(v2Separator(true, 1));
    unifiedInner.push(...exclRows);
  }

  if (!minimal && loopDivider(cfg)) {
    unifiedInner.push(v2Text(loopDivider(cfg)));
  }
  unifiedInner.push(v2Separator(true, 1));
  unifiedInner.push(v2Text(footerLine));

  const singleContainer = [v2Container(unifiedInner, color)];
  if (countV2Components(singleContainer) <= 39) {
    return themeV2(singleContainer, guildId);
  }

  // Overflow fallback if an admin adds near-max Ping + Exclusive counts (> 39 total V2 components)
  const splitContainers = [];
  const headInner = [];
  if (bannerUrl) {
    headInner.push(v2Media(bannerUrl));
    headInner.push(v2Separator(true, 1));
  }
  headInner.push(v2Text(headerText));
  if (pingText) {
    headInner.push(v2Separator(true, 1));
    headInner.push(v2Text(pingText));
    headInner.push(v2Separator(true, 1));
    headInner.push(...pingRows);
  }
  splitContainers.push(v2Container(headInner, color));

  if (exclText) {
    const tailInner = [
      v2Text(exclText),
      v2Separator(true, 1),
      ...exclRows,
      v2Separator(true, 1),
      v2Text(footerLine),
    ];
    splitContainers.push(v2Container(tailInner, color));
  }

  return themeV2(splitContainers, guildId);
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
  const color  = getEmbedColor(cfg);

  if (id.startsWith('sr_ping_')) {
    const roleId = id.slice('sr_ping_'.length);
    const valid  = sr.pings.some(p => p.roleId === roleId);
    if (!valid) {
      return interaction.reply(v2Payload(v2Notice(`${warn}   This role option is no longer configured.`, color), { ephemeral: true })).catch(() => {});
    }
    const role = interaction.guild.roles.cache.get(roleId)
      || await interaction.guild.roles.fetch(roleId).catch(() => null);
    if (!role) {
      return interaction.reply(v2Payload(v2Notice(`${warn}   That role could not be found in this server.`, color), { ephemeral: true })).catch(() => {});
    }

    const has = member.roles.cache.has(role.id);
    try {
      if (has) {
        await member.roles.remove(role, 'Self-roles toggle');
        return interaction.reply(v2Payload(
          v2Notice(`${sp}   Removed <@&${role.id}> from your roles.`, color),
          { ephemeral: true, allowedMentions: { parse: [] } }
        ));
      }
      await member.roles.add(role, 'Self-roles toggle');
      return interaction.reply(v2Payload(
        v2Notice(`${sp}   Added <@&${role.id}> to your roles!`, color),
        { ephemeral: true, allowedMentions: { parse: [] } }
      ));
    } catch (err) {
      return interaction.reply(v2Payload(
        v2Notice(`${cross}   Couldn't update <@&${role.id}> — check my role hierarchy (${err.message}).`, color),
        { ephemeral: true, allowedMentions: { parse: [] } }
      )).catch(() => {});
    }
  }

  if (id.startsWith('sr_excl_')) {
    const roleId = id.slice('sr_excl_'.length);
    const valid  = sr.exclusives.some(e => e.roleId === roleId);
    if (!valid) {
      return interaction.reply(v2Payload(v2Notice(`${warn}   This exclusive role is no longer configured.`, color), { ephemeral: true })).catch(() => {});
    }

    if (sr.requiredRoleIds.length > 0 && !memberQualifiesForGradientPerks(interaction.guild, member, cfg, sr)) {
      const reqMentions = sr.requiredRoleIds.map(reqId => `<@&${reqId}>`).join(' or ');
      return interaction.reply(v2Payload(
        v2Notice(`${lock}   Only members with ${reqMentions} *(1M+ Donator or Server Booster)* can equip gradient roles.`, color),
        { ephemeral: true, allowedMentions: { parse: [] } }
      )).catch(() => {});
    }

    const targetRole = interaction.guild.roles.cache.get(roleId)
      || await interaction.guild.roles.fetch(roleId).catch(() => null);
    if (!targetRole) {
      return interaction.reply(v2Payload(v2Notice(`${warn}   That role could not be found in this server.`, color), { ephemeral: true })).catch(() => {});
    }

    const exclusiveIds  = sr.exclusives.map(e => e.roleId);
    const currentlyHeld = exclusiveIds.filter(rid => member.roles.cache.has(rid));

    try {
      if (member.roles.cache.has(targetRole.id)) {
        await member.roles.remove(targetRole, 'Self-roles exclusive toggle off');
        return interaction.reply(v2Payload(
          v2Notice(`${sp}   Removed <@&${targetRole.id}>.`, color),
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
        v2Notice(`${sp}   Equipped <@&${targetRole.id}>!${swapNote}`, color),
        { ephemeral: true, allowedMentions: { parse: [] } }
      ));
    } catch (err) {
      return interaction.reply(v2Payload(
        v2Notice(`${cross}   Couldn't update <@&${targetRole.id}> — check my role hierarchy (${err.message}).`, color),
        { ephemeral: true, allowedMentions: { parse: [] } }
      )).catch(() => {});
    }
  }
}

function buildSelfRolesSummaryComponents(guildId) {
  const cfg = DB.getConfig(guildId);
  const sr  = getSelfRolesConfig(guildId);
  const minimal = isMinimalStyle(cfg);
  const pingsText = sr.pings.length
    ? sr.pings.map((p, i) => `\`${padNum(i)}.\` ${resolveRoleEmojiString(p, cfg)} <@&${p.roleId}> ${minimal ? '—' : '⋮'} ${minimal ? p.desc.toLowerCase() : p.desc}`).join('\n')
    : (minimal ? '*none*' : '*None*');
  const exclText = sr.exclusives.length
    ? sr.exclusives.map((e, i) => `\`${padNum(i)}.\` ${minimal ? '—' : '⋮'} <@&${e.roleId}>`).join('\n')
    : (minimal ? '*none*' : '*None*');
  const reqText = sr.requiredRoleIds.length
    ? sr.requiredRoleIds.map(id => `<@&${id}>`).join(', ')
    : (minimal ? '*everyone*' : '*Everyone (no requirement)*');

  return v2Panel({
    title: spacedTitle(cfg, 'Self-Roles Configuration', 'roles'),
    subtitle: spacedSubtitle(cfg, `${sr.pings.length} Pings · ${sr.exclusives.length} Exclusive`),
    sections: [
      `**Panel Message** ${minimal ? '·' : '⋮'} ${sr.channelId && sr.messageId ? `<#${sr.channelId}> (\`${sr.messageId}\`)` : 'Not posted yet'}\n` +
      `**Banner** ${minimal ? '·' : '⋮'} ${sr.bannerUrl ? `[Link](${sr.bannerUrl})` : 'None'}`,
      `**1 · ${sr.pingsTitle} (Multi-toggle)**\n${pingsText}`,
      `**2 · ${sr.exclusiveTitle} (Single-select)**\n**Allowed:** ${reqText}\n${exclText}`,
    ],
    footer: 'Use /roles refresh after editing to update the live panel.',
    accentColor: getEmbedColor(cfg),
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
