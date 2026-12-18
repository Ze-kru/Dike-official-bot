'use strict';

const {
  ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, RoleSelectMenuBuilder, ChannelSelectMenuBuilder,
  ChannelType, PermissionFlagsBits: P,
} = require('discord.js');
const DB = require('../../db');
const {
  BANNED_FROM_REWARD_ROLE_ID,
  COLOR_SUCCESS, COLOR_WARNING, COLOR_DANGER, COLOR_INFO,
} = require('../constants');
const {
  fmt, parseDuration, fmtDuration, parseHexColor, formatHexColor,
  getEmoji, getStyleEmoji, getEmbedColor, parseEmojiObject, isMinimalStyle,
  spacedTitle, spacedSubtitle, loopDivider,
  isOwner, isOwnerOrAdmin, isAuthorized, hasCommandAccess,
  todayKey, getStatRangeKeys,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Container, v2Text, v2Separator, v2Section, v2Thumbnail, v2Media,
  v2Panel, v2Notice, v2Payload, sendV2, replyV2,
} = require('../v2');

const MAX_GIVEAWAY_DURATION_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_GIVEAWAY_WINNERS = 100;
const MIN_GIVEAWAY_DURATION_MS = 10_000;

let gwySweeperTimer = null;
const endingGiveaways = new Set();
const draftSessions = new Map(); // draftId -> draft state

function cleanupOldDrafts() {
  const cutoff = Date.now() - 30 * 60_000;
  for (const [k, d] of draftSessions.entries()) {
    if ((d.updatedAt || 0) < cutoff) draftSessions.delete(k);
  }
}

// ── Guild Giveaway Settings & Auth ──────────────────────────────
function getGiveawayConfig(guildId, cfg = null) {
  cfg = cfg || DB.getConfig(guildId);
  return {
    managerRoleIds: Array.isArray(cfg?.gwy_manager_role_ids) ? cfg.gwy_manager_role_ids.map(String) : [],
    creatorRoleIds: Array.isArray(cfg?.gwy_creator_role_ids) ? cfg.gwy_creator_role_ids.map(String) : [],
    logChannelId: cfg?.gwy_log_channel_id || null,
    claimChannelId: cfg?.gwy_claim_channel_id || cfg?.giveaway_claim_channel_id || '1518260962711572480',
    defaultPingRoleId: cfg?.gwy_default_ping_role_id || null,
    defaultBlacklistRoles: Array.isArray(cfg?.gwy_default_blacklist_roles) ? cfg.gwy_default_blacklist_roles.map(String) : [],
    defaultExtraEntries: Array.isArray(cfg?.gwy_default_extra_entries) ? cfg.gwy_default_extra_entries : [],
    defaultStackMode: cfg?.gwy_default_stack_mode === 'stack' ? 'stack' : 'highest',
    dmWinners: cfg?.gwy_dm_winners !== false,
    dmHost: cfg?.gwy_dm_host !== false,
  };
}

function canCreateGiveaway(member, cfg = null) {
  if (!member) return false;
  if (isOwnerOrAdmin(member) || isAuthorized(member, cfg)) return true;
  if (hasCommandAccess(member, cfg, 'giveaway')) return true;
  const gCfg = getGiveawayConfig(member.guild.id, cfg);
  return [...gCfg.creatorRoleIds, ...gCfg.managerRoleIds].some(rid => member.roles?.cache?.has(rid));
}

function canManageGiveaway(member, cfg = null, giveaway = null) {
  if (!member) return false;
  if (isOwnerOrAdmin(member)) return true;
  if (giveaway && String(giveaway.host_id) === String(member.id)) return true;
  const gCfg = getGiveawayConfig(member.guild.id, cfg);
  if (gCfg.managerRoleIds.some(rid => member.roles?.cache?.has(rid))) return true;
  if (member.permissions?.has(P.ManageGuild)) return true;
  return false;
}

// ── Logging ─────────────────────────────────────────────────────
async function sendGiveawayLog(guild, title, body, color = COLOR_INFO) {
  const gCfg = getGiveawayConfig(guild.id);
  if (!gCfg.logChannelId) return null;
  const ch = guild.channels.cache.get(gCfg.logChannelId)
    || await guild.channels.fetch(gCfg.logChannelId).catch(() => null);
  if (!ch?.isTextBased?.()) return null;
  const cfg = DB.getConfig(guild.id);
  return sendV2(ch, v2Panel({
    title: spacedTitle(cfg, title, 'gwy'),
    body,
    footer: `Giveaway Audit Log`,
    accentColor: color,
  }), { allowedMentions: { parse: [] }, guildId: guild.id }).catch(() => null);
}

// ── Eligibility & Extra Entries ─────────────────────────────────
function getMemberMessageCount(guildId, userId, period = 'total') {
  const stats = DB.getUserMessageStats(guildId, userId);
  if (!stats) return 0;
  if (period === 'total') return Number(stats.total || 0);
  const days = stats.days || {};
  const keys = getStatRangeKeys(period);
  let sum = 0;
  for (const k of keys) sum += Number(days[k] || 0);
  return sum;
}

function formatExpiryNotice(guildId, userId) {
  const expiresAt = DB.getRewardBanExpiry(guildId, userId, BANNED_FROM_REWARD_ROLE_ID);
  if (!expiresAt) return '';
  return `\n⏳ **Ban expires:** <t:${Math.floor(expiresAt / 1000)}:R> *(<t:${Math.floor(expiresAt / 1000)}:f>)*`;
}

function evaluateGiveawayEligibility(guild, member, g, { skipSecretCheck = false } = {}) {
  const cfg = DB.getConfig(guild.id);
  const gCfg = getGiveawayConfig(guild.id, cfg);
  const reqs = g.requirements || {};
  const checks = [];

  // 1. HARDCODED Reward Ban Role — cannot be bypassed!
  if (member.roles?.cache?.has(BANNED_FROM_REWARD_ROLE_ID)) {
    const exp = formatExpiryNotice(guild.id, member.id);
    return {
      ok: false,
      bannedFromReward: true,
      message: `🚫 You are currently **banned from reward** (<@&${BANNED_FROM_REWARD_ROLE_ID}>) and cannot join giveaways.${exp}`,
      checks: [{ label: `Not <@&${BANNED_FROM_REWARD_ROLE_ID}>`, pass: false }],
    };
  }

  // 2. Blacklisted roles
  const blacklists = [...new Set([
    ...(Array.isArray(reqs.blacklist_roles) ? reqs.blacklist_roles : []),
    ...gCfg.defaultBlacklistRoles,
  ].filter(Boolean).map(String))].filter(id => id !== BANNED_FROM_REWARD_ROLE_ID);

  for (const rid of blacklists) {
    if (member.roles?.cache?.has(rid)) {
      checks.push({ label: `Not blacklisted (<@&${rid}>)`, pass: false });
      return {
        ok: false,
        message: g.custom?.deny_msg || `🚫 You hold the blacklisted role <@&${rid}> and cannot join this giveaway.`,
        checks,
      };
    }
  }

  // 3. Bypass roles skip all positive requirements (never reward ban or blacklist!)
  const bypassRoles = Array.isArray(reqs.bypass_roles) ? reqs.bypass_roles.map(String) : [];
  const hasBypass = bypassRoles.some(rid => member.roles?.cache?.has(rid));

  // 4. Required roles
  const reqRoles = Array.isArray(reqs.req_roles) ? reqs.req_roles.map(String) : [];
  if (reqRoles.length) {
    const mode = reqs.req_role_mode === 'any' ? 'any' : 'all';
    const hasMatch = mode === 'any'
      ? reqRoles.some(rid => member.roles?.cache?.has(rid))
      : reqRoles.every(rid => member.roles?.cache?.has(rid));
    checks.push({
      label: `${mode === 'any' ? 'Any' : 'All'} required role(s): ${reqRoles.map(id => `<@&${id}>`).join(' ')}`,
      pass: hasBypass || hasMatch,
    });
  }

  // 5. Level requirement
  if (Number(reqs.min_level) > 0) {
    const curLevel = DB.getLevelEntry(guild.id, member.id)?.level || 0;
    checks.push({
      label: `Level **${reqs.min_level}+** *(yours: ${curLevel})*`,
      pass: hasBypass || curLevel >= Number(reqs.min_level),
    });
  }

  // 6. Message requirement
  if (Number(reqs.min_messages) > 0) {
    const period = ['today', 'week', 'month', 'total'].includes(reqs.msg_period) ? reqs.msg_period : 'total';
    const curMsgs = getMemberMessageCount(guild.id, member.id, period);
    const pLabel = period === 'today' ? 'Today' : period === 'week' ? 'Weekly' : period === 'month' ? 'Monthly' : 'Total';
    checks.push({
      label: `**${fmt(reqs.min_messages)}+** ${pLabel} messages *(yours: ${fmt(curMsgs)})*`,
      pass: hasBypass || curMsgs >= Number(reqs.min_messages),
    });
  }

  // 7. OwO requirement (Registered OwO Today or Typed OwO Today)
  if (Number(reqs.min_registered_today) > 0) {
    const tKey = todayKey();
    const curReg = DB.getVerifiedGrindSummaryForDays(guild.id, member.id, [tKey])?.totalRegistered || 0;
    checks.push({
      label: `**${fmt(reqs.min_registered_today)}+** Registered OwO today *(yours: ${fmt(curReg)})*`,
      pass: hasBypass || curReg >= Number(reqs.min_registered_today),
    });
  }
  if (Number(reqs.min_owo_today) > 0) {
    const tKey = todayKey();
    const entry = DB.getOwoEntry(guild.id, member.id);
    const curOwo = entry && (!entry.last_counted_day || entry.last_counted_day === tKey) ? Number(entry.count || 0) : 0;
    checks.push({
      label: `**${fmt(reqs.min_owo_today)}+** OwOs today *(yours: ${fmt(curOwo)})*`,
      pass: hasBypass || curOwo >= Number(reqs.min_owo_today),
    });
  }

  // 8. Account Age requirement (Premium)
  if (Number(reqs.min_account_age_ms) > 0) {
    const ageMs = Date.now() - (member.user?.createdTimestamp || Date.now());
    checks.push({
      label: `Account age **${fmtDuration(reqs.min_account_age_ms)}+**`,
      pass: hasBypass || ageMs >= Number(reqs.min_account_age_ms),
    });
  }

  // 9. Time in Server requirement (Premium)
  if (Number(reqs.min_server_age_ms) > 0) {
    const stayMs = member.joinedTimestamp ? (Date.now() - member.joinedTimestamp) : 0;
    checks.push({
      label: `In server **${fmtDuration(reqs.min_server_age_ms)}+**`,
      pass: hasBypass || stayMs >= Number(reqs.min_server_age_ms),
    });
  }

  // 10. Booster only (Premium)
  if (reqs.booster_only) {
    const isBoosting = Boolean(
      member.premiumSinceTimestamp
      || (cfg?.boost_role_id && member.roles?.cache?.has(cfg.boost_role_id))
    );
    checks.push({ label: 'Server Booster', pass: hasBypass || isBoosting });
  }

  // 11. Server / Vanity Tag (Premium)
  if (reqs.require_vanity_tag) {
    const hasTag = Boolean(
      DB.getVanityTagState(guild.id, member.id)?.equipped_at
      || (cfg?.vanity_role_id && member.roles?.cache?.has(cfg.vanity_role_id))
    );
    checks.push({ label: 'Server Tag equipped', pass: hasBypass || hasTag });
  }

  // 12. Secret Code / Entry Form check display
  if (reqs.secret_code && !skipSecretCheck) {
    checks.push({ label: `Entry code / form required`, pass: true });
  }

  const failed = checks.filter(c => !c.pass);
  if (failed.length) {
    const failText = failed.map(f => `• ${f.label}`).join('\n');
    return {
      ok: false,
      message: g.custom?.deny_msg
        ? `${g.custom.deny_msg}\n\n**Unmet Requirements:**\n${failText}`
        : `❌ You don't meet all requirements to enter this giveaway:\n\n${failText}`,
      checks,
    };
  }

  return { ok: true, hasBypass, checks };
}

function computeMemberEntries(member, g) {
  const list = Array.isArray(g.extra_entries) ? g.extra_entries : [];
  const stackMode = g.extra_stack_mode === 'stack' ? 'stack' : 'highest';
  const matched = [];

  for (const item of list) {
    if (!item?.roleId || Number(item.bonus) <= 0) continue;
    if (member?.roles?.cache?.has(String(item.roleId))) {
      matched.push({ roleId: String(item.roleId), bonus: Math.floor(Number(item.bonus)) });
    }
  }

  let bonus = 0;
  if (matched.length) {
    bonus = stackMode === 'stack'
      ? matched.reduce((sum, x) => sum + x.bonus, 0)
      : Math.max(...matched.map(x => x.bonus));
  }
  return { base: 1, bonus, total: 1 + bonus, matched, stackMode };
}

// ── Giveaway Visual Builders (Dike V2 + Portal Emojis) ──────────
function buildRequirementLines(g) {
  const reqs = g.requirements || {};
  const lines = [];

  if (reqs.req_roles?.length) {
    const tag = reqs.req_role_mode === 'any' ? 'Any of' : 'All of';
    lines.push(`• **Required Roles (${tag})** ⋮ ${reqs.req_roles.map(id => `<@&${id}>`).join(' ')}`);
  }
  const bl = [...new Set([BANNED_FROM_REWARD_ROLE_ID, ...(reqs.blacklist_roles || [])])];
  lines.push(`• **Blacklisted Roles** ⋮ ${bl.map(id => `<@&${id}>`).join(' ')}`);

  if (reqs.bypass_roles?.length) {
    lines.push(`• **Bypass Roles** ⋮ ${reqs.bypass_roles.map(id => `<@&${id}>`).join(' ')}`);
  }
  if (reqs.min_level > 0) lines.push(`• **Minimum Level** ⋮ **Level ${reqs.min_level}**`);
  if (reqs.min_messages > 0) {
    const p = reqs.msg_period === 'today' ? 'Today' : reqs.msg_period === 'week' ? 'Weekly' : reqs.msg_period === 'month' ? 'Monthly' : 'Total';
    lines.push(`• **Minimum Messages (${p})** ⋮ **${fmt(reqs.min_messages)}**`);
  }
  if (reqs.min_registered_today > 0) lines.push(`• **Registered OwO Today** ⋮ **${fmt(reqs.min_registered_today)}+**`);
  if (reqs.min_owo_today > 0) lines.push(`• **OwOs Today** ⋮ **${fmt(reqs.min_owo_today)}+**`);
  if (reqs.min_account_age_ms > 0) lines.push(`• **Account Age** ⋮ **${fmtDuration(reqs.min_account_age_ms)}+**`);
  if (reqs.min_server_age_ms > 0) lines.push(`• **Time in Server** ⋮ **${fmtDuration(reqs.min_server_age_ms)}+**`);
  if (reqs.booster_only) lines.push(`• **Server Booster** ⋮ Required`);
  if (reqs.require_vanity_tag) lines.push(`• **Server Tag** ⋮ Must equip tag`);
  if (reqs.secret_code) lines.push(`• **Entry Form** ⋮ Code required to enter`);
  return lines;
}

function buildGiveawayCardComponents(guild, cfg, g, { forInitialSend = false } = {}) {
  cfg = cfg || DB.getConfig(guild.id);
  const ggGiveaway = getEmoji(cfg, 'ggGiveaway');
  const gwy        = getEmoji(cfg, 'gwy');
  const box        = getEmoji(cfg, 'giveaway2');
  const gwyMembers = getEmoji(cfg, 'gwyMembers');
  const hostIcon   = getStyleEmoji(cfg, 'starOut', 'softBunnyHeart');
  const plove      = getEmoji(cfg, 'plove');
  const sp         = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const twinkle    = getEmoji(cfg, 'twinkle');

  const entrantCount = Object.keys(g.entries || {}).length;
  const membersEmoji = parseEmojiObject(gwyMembers);
  const minimal = isMinimalStyle(cfg);
  const color = minimal
    ? getEmbedColor(cfg)
    : (typeof g.color === 'number'
        ? g.color
        : g.status === 'ended'
          ? COLOR_SUCCESS
          : getEmbedColor(cfg));

  const infoBtn = new ButtonBuilder()
    .setCustomId(`gwy:info:${g.id}`)
    .setStyle(ButtonStyle.Secondary);
  if (minimal) {
    const infoObj = parseEmojiObject(getEmoji(cfg, 'modInfo'));
    if (infoObj) {
      infoBtn.setEmoji(infoObj);
    } else {
      infoBtn.setLabel('info');
    }
  } else {
    infoBtn.setLabel('🔍');
  }

  const inner = [];

  if (g.image_url && !minimal) {
    inner.push(v2Media(g.image_url));
    inner.push(v2Separator(true, 1));
  }

  if (g.status === 'ended') {
    const winnersText = g.winners?.length ? g.winners.map(id => `<@${id}>`).join(', ') : (minimal ? '*no valid entries*' : '*No valid entries*');
    const endedHeader = minimal
      ? `${box}   **${g.prize}**  ·  ended\n-# giveaway #${g.id} concluded`
      : `## ${box}   ${g.prize} Ended\n-# ${twinkle}  ·  *Giveaway #${g.id} Concluded*`;
    inner.push(v2Section([endedHeader], infoBtn.toJSON()));
    inner.push(v2Separator(!minimal, 1));

    const endedLines = minimal
      ? [
          `**winners**  ·  ${winnersText}`,
          `**host**  ·  <@${g.host_id}>` + (g.donor_id && g.donor_id !== g.host_id ? `   |   **donor**  ·  <@${g.donor_id}>` : ''),
          `**ended**  ·  <t:${Math.floor((g.ended_at || Date.now()) / 1000)}:R>`,
          ...(g.claim_timeout_ms > 0 && g.winners?.length
            ? [`**claimed**  ·  **${(g.claimed_by || []).length}/${g.winners.length}**${g.claim_deadline_at ? ` *(deadline <t:${Math.floor(g.claim_deadline_at / 1000)}:R>)*` : ''}`]
            : []),
        ]
      : [
          `${ggGiveaway}   **Winners** ⋮ ${winnersText}`,
          `${hostIcon}   **Hosted by** ⋮ <@${g.host_id}>`,
          ...(g.donor_id && g.donor_id !== g.host_id ? [`${plove}   **Donor** ⋮ <@${g.donor_id}>`] : []),
          `${sp}   **Ended** ⋮ <t:${Math.floor((g.ended_at || Date.now()) / 1000)}:R>`,
          ...(g.claim_timeout_ms > 0 && g.winners?.length
            ? [`${plove}   **Claimed** ⋮ **${(g.claimed_by || []).length}/${g.winners.length}**${g.claim_deadline_at ? ` *(deadline <t:${Math.floor(g.claim_deadline_at / 1000)}:R>)*` : ''}`]
            : []),
        ];
    inner.push(v2Text(endedLines.join('\n')));

    const countBtn = new ButtonBuilder()
      .setCustomId(`gwy:entries:${g.id}`)
      .setLabel(fmt(entrantCount))
      .setStyle(ButtonStyle.Secondary);
    if (membersEmoji) countBtn.setEmoji(membersEmoji);
    const rerollBtn = new ButtonBuilder()
      .setCustomId(`gwy:rerollbtn:${g.id}`)
      .setLabel(minimal ? 'reroll' : 'Reroll')
      .setStyle(ButtonStyle.Secondary);

    const rowBtns = [countBtn, rerollBtn];
    if (g.claim_timeout_ms > 0 && g.winners?.length && (g.claimed_by || []).length < g.winners.length) {
      const claimBtn = new ButtonBuilder()
        .setCustomId(`gwy:claim:${g.id}`)
        .setLabel(minimal ? 'claim prize' : 'Claim Prize')
        .setStyle(ButtonStyle.Success);
      const boxEmoji = parseEmojiObject(box);
      if (boxEmoji) claimBtn.setEmoji(boxEmoji);
      rowBtns.push(claimBtn);
    }

    inner.push(v2Separator(true, 1));
    inner.push(new ActionRowBuilder().addComponents(...rowBtns).toJSON());
    inner.push(v2Separator(!minimal, 1));
    inner.push(v2Text(`-# ${minimal ? `giveaway #${g.id} · ended <t:${Math.floor((g.ended_at || Date.now()) / 1000)}:f>` : `Giveaway #${g.id} · Ended <t:${Math.floor((g.ended_at || Date.now()) / 1000)}:f>`}`));
    return [v2Container(inner, color)];
  }

  // Active or Scheduled Giveaway
  const leadLine = minimal
    ? (g.status === 'scheduled'
        ? `starts <t:${Math.floor(g.starts_at / 1000)}:R>`
        : g.is_drop
          ? `first **${g.winners_count}** to claim win`
          : `tap join below to enter`)
    : (g.status === 'scheduled'
        ? `Starts <t:${Math.floor(g.starts_at / 1000)}:R> — prepare your roles!`
        : g.is_drop
          ? `First **${g.winners_count}** eligible player(s) to tap Claim win!`
          : `Click ${gwy} **Join** below to enter!`);

  const hdr = [
    minimal ? `${ggGiveaway}   **${g.prize}**` : `## ${ggGiveaway}   ${g.prize}`,
    `-# ${leadLine}`,
  ].join('\n');

  inner.push(v2Section([hdr], infoBtn.toJSON()));
  inner.push(v2Separator(!minimal, 1));

  const coreLines = minimal
    ? [
        `**winners**  ·  **${g.winners_count}**   |   **host**  ·  <@${g.host_id}>` +
          (g.donor_id && g.donor_id !== g.host_id ? `   |   **donor**  ·  <@${g.donor_id}>` : ''),
      ]
    : [
        `${box}   **Winners** ⋮ **${g.winners_count}**`,
        `${hostIcon}   **Hosted by** ⋮ <@${g.host_id}>`,
        ...(g.donor_id && g.donor_id !== g.host_id ? [`${plove}   **Donor** ⋮ <@${g.donor_id}>`] : []),
      ];
  if (g.status === 'scheduled') {
    coreLines.push(minimal
      ? `**starts**  ·  <t:${Math.floor(g.starts_at / 1000)}:R> *(${fmtDuration(g.duration_ms)})*`
      : `${sp}   **Starts** ⋮ <t:${Math.floor(g.starts_at / 1000)}:R> *(<t:${Math.floor(g.starts_at / 1000)}:f>)*`);
    if (!minimal) coreLines.push(`⏱️   **Duration** ⋮ **${fmtDuration(g.duration_ms)}**`);
  } else if (g.is_drop) {
    coreLines.push(minimal ? `**mode**  ·  instant giveaway drop` : `${sp}   **Mode** ⋮ **Instant Giveaway Drop**`);
  } else {
    coreLines.push(minimal
      ? `**ends**  ·  <t:${Math.floor(g.ends_at / 1000)}:R> *(<t:${Math.floor(g.ends_at / 1000)}:f>)*`
      : `${sp}   **Ends** ⋮ <t:${Math.floor(g.ends_at / 1000)}:R> *(<t:${Math.floor(g.ends_at / 1000)}:f>)*`);
  }
  if (g.description) {
    coreLines.push('', `> *${g.description}*`);
  }

  if (g.thumbnail_url) {
    inner.push(v2Section([coreLines.join('\n')], v2Thumbnail(g.thumbnail_url)));
  } else {
    inner.push(v2Text(coreLines.join('\n')));
  }

  const pingLine = forInitialSend && g.ping_role_id
    ? `\n<@&${g.ping_role_id}>${g.donor_id ? `  ·  ${minimal ? 'from' : 'From'} <@${g.donor_id}>` : ''}`
    : '';
  if (pingLine) {
    inner.push(v2Separator(!minimal, 1));
    inner.push(v2Text(pingLine.trim()));
  }

  const joinBtn = new ButtonBuilder()
    .setCustomId(`gwy:join:${g.id}`)
    .setLabel(minimal ? (g.is_drop ? 'claim' : 'join') : (g.is_drop ? 'Claim' : 'Join'))
    .setStyle(ButtonStyle.Success)
    .setDisabled(g.status === 'scheduled');
  const gwyObj = parseEmojiObject(gwy);
  if (gwyObj) joinBtn.setEmoji(gwyObj);

  const countBtn = new ButtonBuilder()
    .setCustomId(`gwy:entries:${g.id}`)
    .setLabel(fmt(entrantCount))
    .setStyle(ButtonStyle.Secondary);
  if (membersEmoji) countBtn.setEmoji(membersEmoji);

  const endBtn = new ButtonBuilder()
    .setCustomId(`gwy:endbtn:${g.id}`)
    .setLabel(minimal ? (g.status === 'scheduled' ? 'cancel' : 'end') : (g.status === 'scheduled' ? 'Cancel' : 'End'))
    .setStyle(ButtonStyle.Danger);

  inner.push(v2Separator(true, 1));
  inner.push(new ActionRowBuilder().addComponents(joinBtn, countBtn, endBtn).toJSON());
  if (minimal) {
    inner.push(v2Text(`-# giveaway #${g.id}${g.status === 'scheduled' ? ' · scheduled' : ''}`));
  } else {
    inner.push(v2Separator(true, 1));
    inner.push(v2Text(`-# ${loopDivider(cfg)}\n-# Giveaway #${g.id}${g.status === 'scheduled' ? ' · Scheduled' : ''}`));
  }

  return [v2Container(inner, color)];
}

function buildGiveawayInfoCard(guild, cfg, g, member) {
  cfg = cfg || DB.getConfig(guild.id);
  const gwy = getEmoji(cfg, 'gwy');
  const ggGiveaway = getEmoji(cfg, 'ggGiveaway');
  const scroll = getEmoji(cfg, 'scroll');
  const ticket = getEmoji(cfg, 'ticket');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  const extra = Array.isArray(g.extra_entries) ? g.extra_entries : [];
  const stackLabel = g.extra_stack_mode === 'stack' ? 'Stack all bonuses' : 'Highest bonus only';
  const extraLines = extra.length
    ? extra.map(x => `<@&${x.roleId}> : **+${x.bonus}** entries`).join('\n')
    : '*No role extra entries configured.*';

  const memberCalc = member ? computeMemberEntries(member, g) : { base: 1, bonus: 0, total: 1 };
  const isEntered = Boolean(member && g.entries?.[member.id]);
  const elig = member ? evaluateGiveawayEligibility(guild, member, g, { skipSecretCheck: true }) : { ok: true, checks: [] };

  const statusText = isEntered
    ? `✅ **Entered** with **${g.entries[member.id]?.weight || memberCalc.total}** total entries`
    : elig.ok
      ? `${ticket} Eligible to enter with **${memberCalc.total}** entries *(1 base + ${memberCalc.bonus} bonus)*`
      : `🚫 Currently ineligible *(see requirements below)*`;

  const reqLines = buildRequirementLines(g);
  if (g.winner_role_id) {
    const wrDur = g.winner_role_duration_ms ? ` *(for ${fmtDuration(g.winner_role_duration_ms)})*` : '';
    reqLines.push(`• **Winner Role** ⋮ <@&${g.winner_role_id}>${wrDur}`);
  }
  if (g.claim_timeout_ms > 0) {
    reqLines.push(`• **Claim Window** ⋮ **${fmtDuration(g.claim_timeout_ms)}** *(auto-rerolls unclaimed)*`);
  }
  if (g.repeat_interval_ms > 0) {
    const remLabel = g.repeat_remaining > 0 ? ` *(${g.repeat_remaining} left)*` : ' *(continuous)*';
    reqLines.push(`• **Repeats** ⋮ Every **${fmtDuration(g.repeat_interval_ms)}**${remLabel}`);
  }

  const reqChecks = elig.checks.length
    ? `\n\n${sp}   **Your Check**\n` + elig.checks.map(c => `${c.pass ? '✅' : '❌'}  ${c.label}`).join('\n')
    : '';

  const sections = [
    `### ${scroll}   ·   ***REQUIREMENTS & PERKS***\n\n` +
    `${reqLines.join('\n')}${reqChecks}`,
    `### ${ggGiveaway}   ·   ***EXTRA ENTRIES***\n` +
    `-# Stacking: **${stackLabel}**\n\n` +
    `${extraLines}`,
    `### ${gwy}   ·   ***Your Entry Status***\n\n` +
    `${statusText}`,
  ];

  return v2Panel({
    title: spacedTitle(cfg, g.prize, 'giveaway2'),
    subtitle: spacedSubtitle(cfg, `Giveaway #${g.id} Details & Odds`),
    sections,
    footer: `Hosted by @${guild.members.cache.get(g.host_id)?.user?.username || g.host_id} · Reward Ban role is always blocked`,
    accentColor: getEmbedColor(cfg),
  });
}

// ── Winner Selection, End, Reroll, Claim Timeout & Repeat ───────
function pickWeightedWinners(guild, g, count, excludeIds = new Set()) {
  const pool = [];
  for (const [uid, info] of Object.entries(g.entries || {})) {
    if (excludeIds.has(uid)) continue;
    const member = guild.members.cache.get(uid);
    if (!member) continue;
    if (member.roles?.cache?.has(BANNED_FROM_REWARD_ROLE_ID)) continue;
    const weight = Math.max(1, Number(info?.weight || 1));
    pool.push({ uid, weight });
  }

  const chosen = [];
  const targetCount = Math.min(Math.max(1, count), pool.length);
  while (chosen.length < targetCount && pool.length > 0) {
    const totalWeight = pool.reduce((s, p) => s + p.weight, 0);
    let r = Math.random() * totalWeight;
    let pickIdx = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      r -= pool[i].weight;
      if (r <= 0) {
        pickIdx = i;
        break;
      }
    }
    chosen.push(pool[pickIdx].uid);
    pool.splice(pickIdx, 1);
  }
  return chosen;
}

async function applyWinnerRole(guild, g, winnerIds) {
  if (!g.winner_role_id || !winnerIds?.length) return;
  const role = guild.roles.cache.get(g.winner_role_id)
    || await guild.roles.fetch(g.winner_role_id).catch(() => null);
  if (!role || role.managed) return;
  const me = guild.members.me;
  if (!me?.permissions?.has(P.ManageRoles) || role.position >= me.roles.highest.position) return;

  for (const uid of winnerIds) {
    const m = guild.members.cache.get(uid) || await guild.members.fetch(uid).catch(() => null);
    if (!m) continue;
    await m.roles.add(role, `Won Giveaway #${g.id}: ${g.prize}`).catch(() => {});
    if (g.winner_role_duration_ms > 0) {
      DB.addModTimer({
        guildId: guild.id,
        userId: uid,
        kind: 'temprole',
        roleId: role.id,
        modId: g.host_id,
        reason: `Giveaway #${g.id} Winner Role`,
        expiresAt: Date.now() + g.winner_role_duration_ms,
      });
    }
  }
}

async function sendWinnerDmsAndSummary(guild, g, winners, isReroll = false) {
  const cfg = DB.getConfig(guild.id);
  const gCfg = getGiveawayConfig(guild.id, cfg);
  const hostIcon = getStyleEmoji(cfg, 'starOut', 'softBunnyHeart');
  const ticket = getEmoji(cfg, 'ticket');
  const ggGiveaway = getEmoji(cfg, 'ggGiveaway');
  const jumpUrl = `https://discord.com/channels/${guild.id}/${g.channel_id}/${g.message_id}`;

  if (gCfg.dmWinners && winners.length) {
    for (const uid of winners) {
      const user = guild.members.cache.get(uid)?.user || await guild.client.users.fetch(uid).catch(() => null);
      if (!user) continue;
      const customDm = g.custom?.winner_dm
        ? `${g.custom.winner_dm}\n\n`
        : '';
      const claimHint = g.claim_timeout_ms > 0
        ? `\n⏳ **Claim Deadline:** Tap **Claim Prize** in <#${g.channel_id}> within **${fmtDuration(g.claim_timeout_ms)}**!`
        : `\n${ticket} Head to <#${g.claim_channel_id || gCfg.claimChannelId}> to claim your prize!`;

      await sendV2(user, v2Panel({
        title: spacedTitle(cfg, isReroll ? 'Rerolled Giveaway Win!' : 'You Won a Giveaway!', 'giveaway2'),
        subtitle: spacedSubtitle(cfg, guild.name),
        body:
          `${ggGiveaway}   **Prize** ⋮ **${g.prize}**\n` +
          `${hostIcon}   **Hosted by** ⋮ <@${g.host_id}>` +
          `${g.donor_id && g.donor_id !== g.host_id ? ` *(Donor: <@${g.donor_id}>)*` : ''}\n` +
          `${customDm}${claimHint}`,
        innerRows: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Jump to Giveaway').setURL(jumpUrl)
          ),
        ],
        accentColor: COLOR_SUCCESS,
      }), { allowedMentions: { parse: [] } }).catch(() => {});
    }
  }

  if (gCfg.dmHost && !isReroll) {
    const hostUser = guild.members.cache.get(g.host_id)?.user || await guild.client.users.fetch(g.host_id).catch(() => null);
    if (hostUser) {
      await sendV2(hostUser, v2Panel({
        title: spacedTitle(cfg, 'Your Giveaway Ended', 'giveaway2'),
        subtitle: spacedSubtitle(cfg, guild.name),
        body:
          `• **Prize** ⋮ **${g.prize}**\n` +
          `• **Entries** ⋮ **${fmt(Object.keys(g.entries || {}).length)}**\n` +
          `• **Winners** ⋮ ${winners.length ? winners.map(id => `<@${id}>`).join(', ') : '*No valid entries*'}`,
        innerRows: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('View Giveaway').setURL(jumpUrl)
          ),
        ],
        accentColor: getEmbedColor(cfg),
      }), { allowedMentions: { parse: [] } }).catch(() => {});
    }
  }
}

async function sendWinnerAnnouncement(guild, ch, g, winners, { isReroll = false } = {}) {
  const cfg = DB.getConfig(guild.id);
  const gCfg = getGiveawayConfig(guild.id, cfg);
  const ggGiveaway = getEmoji(cfg, 'ggGiveaway');
  const box = getEmoji(cfg, 'giveaway2');
  const ticket = getEmoji(cfg, 'ticket');
  const dwnMsgObj = parseEmojiObject(getEmoji(cfg, 'dwnMessage'));
  const jumpUrl = `https://discord.com/channels/${guild.id}/${g.channel_id}/${g.message_id}`;

  const linkBtn = new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setURL(jumpUrl);
  if (dwnMsgObj) linkBtn.setEmoji(dwnMsgObj);
  else linkBtn.setLabel('View');

  const inner = [];
  if (!winners.length) {
    inner.push(v2Section([`### ${ggGiveaway}   Giveaway Ended!\n-# No valid entries could be drawn for **${g.prize}**.`], linkBtn.toJSON()));
    return ch.send({
      ...v2Payload([v2Container(inner, COLOR_WARNING)], { allowedMentions: { parse: [] }, guildId: guild.id }),
      reply: { messageReference: g.message_id, failIfNotExists: false },
    }).catch(() => null);
  }

  const hdr = isReroll
    ? `### ${ggGiveaway}   Giveaway Rerolled!`
    : `### ${ggGiveaway}   Giveaway Ended!`;
  inner.push(v2Section([hdr], linkBtn.toJSON()));
  inner.push(v2Separator(true, 1));

  const lines = [
    `${box}   ${winners.map(id => `<@${id}>`).join(' ')} won the giveaway of **${g.prize}**!`,
  ];
  if (g.claim_timeout_ms > 0) {
    const deadlineSec = Math.floor((g.claim_deadline_at || (Date.now() + g.claim_timeout_ms)) / 1000);
    lines.push(`\n⏳ Tap **Claim Prize** below before <t:${deadlineSec}:R> or unclaimed spots auto-reroll!`);
    if (g.claim_channel_id || gCfg.claimChannelId) {
      lines.push(`${ticket} Ticket Channel: <#${g.claim_channel_id || gCfg.claimChannelId}>`);
    }
  }
  if (g.custom?.end_msg) lines.push('', g.custom.end_msg);
  inner.push(v2Text(lines.join('\n')));

  if (g.claim_timeout_ms > 0) {
    const claimBtn = new ButtonBuilder()
      .setCustomId(`gwy:claim:${g.id}`)
      .setLabel('Claim Prize')
      .setStyle(ButtonStyle.Success);
    const boxObj = parseEmojiObject(box);
    if (boxObj) claimBtn.setEmoji(boxObj);
    inner.push(v2Separator(true, 1));
    inner.push(new ActionRowBuilder().addComponents(claimBtn).toJSON());
  }

  inner.push(v2Separator(true, 1));
  inner.push(v2Text(`-# Use \`/giveaway reroll ${g.message_id}\` to reroll`));

  const payload = v2Payload([v2Container(inner, COLOR_SUCCESS)], {
    allowedMentions: { users: winners },
    guildId: guild.id,
  });

  const sent = await ch.send({
    ...payload,
    reply: { messageReference: g.message_id, failIfNotExists: false },
  }).catch(() => ch.send(payload).catch(() => null));

  return sent;
}

async function endGiveaway(guild, g, { endedByUserId = null } = {}) {
  if (!g || g.status === 'ended' || g.status === 'cancelled') return g;
  if (endingGiveaways.has(g.id)) return g;
  endingGiveaways.add(g.id);

  try {
    await guild.members.fetch().catch(() => {});
    const winners = pickWeightedWinners(guild, g, g.winners_count);
    const now = Date.now();
    const claimDeadline = (g.claim_timeout_ms > 0 && winners.length) ? (now + g.claim_timeout_ms) : null;

    DB.updateGiveaway(g.id, {
      status: 'ended',
      ended_at: now,
      ended_by: endedByUserId || null,
      winners,
      claimed_by: [],
      claim_deadline_at: claimDeadline,
    });

    const fresh = DB.getGiveaway(g.id);
    const cfg = DB.getConfig(guild.id);
    const ch = guild.channels.cache.get(fresh.channel_id)
      || await guild.channels.fetch(fresh.channel_id).catch(() => null);

    if (ch?.isTextBased?.()) {
      const msg = fresh.message_id
        ? await ch.messages.fetch(fresh.message_id).catch(() => null)
        : null;
      if (msg) {
        await msg.edit(v2Payload(buildGiveawayCardComponents(guild, cfg, fresh), {
          allowedMentions: { parse: [] },
          guildId: guild.id,
        })).catch(() => {});
      }
      await sendWinnerAnnouncement(guild, ch, fresh, winners);
    }

    await applyWinnerRole(guild, fresh, winners);
    await sendWinnerDmsAndSummary(guild, fresh, winners, false);

    await sendGiveawayLog(
      guild,
      'Giveaway Ended',
      `• **Giveaway** ⋮ #${fresh.id} (**${fresh.prize}**)\n` +
      `• **Entries** ⋮ ${fmt(Object.keys(fresh.entries || {}).length)}\n` +
      `• **Winners** ⋮ ${winners.length ? winners.map(id => `<@${id}>`).join(', ') : '*None*'}` +
      `${endedByUserId ? `\n• **Ended Early By** ⋮ <@${endedByUserId}>` : ''}`,
      COLOR_SUCCESS
    );

    // Recurring / Repeating Giveaway (Giveaway Boat Premium)
    if (fresh.repeat_interval_ms > 0 && (fresh.repeat_remaining === -1 || fresh.repeat_remaining > 0)) {
      const nextRemaining = fresh.repeat_remaining > 0 ? fresh.repeat_remaining - 1 : -1;
      const nextStartsAt = Date.now() + fresh.repeat_interval_ms;
      const nextDuration = Math.max(MIN_GIVEAWAY_DURATION_MS, fresh.duration_ms || 3600_000);
      await launchGiveawayFromData(guild, {
        ...fresh,
        status: 'scheduled',
        starts_at: nextStartsAt,
        ends_at: nextStartsAt + nextDuration,
        ended_at: null,
        ended_by: null,
        message_id: null,
        entries: {},
        winners: [],
        claimed_by: [],
        claim_deadline_at: null,
        repeat_remaining: nextRemaining,
      }, { postImmediatelyIfScheduled: false });
    }

    return fresh;
  } finally {
    endingGiveaways.delete(g.id);
  }
}

async function rerollGiveaway(guild, g, count = null, actorId = null) {
  await guild.members.fetch().catch(() => {});
  const exclude = new Set(g.winners || []);
  const wantCount = Math.max(1, Math.min(MAX_GIVEAWAY_WINNERS, count || g.winners_count || 1));
  let newWinners = pickWeightedWinners(guild, g, wantCount, exclude);
  if (!newWinners.length) {
    newWinners = pickWeightedWinners(guild, g, wantCount, new Set());
  }
  if (!newWinners.length) {
    return { ok: false, error: 'No eligible remaining entrants to reroll.' };
  }

  const now = Date.now();
  const merged = [...new Set([...(g.winners || []), ...newWinners])];
  DB.updateGiveaway(g.id, {
    winners: merged,
    claim_deadline_at: g.claim_timeout_ms > 0 ? now + g.claim_timeout_ms : null,
  });

  const fresh = DB.getGiveaway(g.id);
  const cfg = DB.getConfig(guild.id);
  const ch = guild.channels.cache.get(fresh.channel_id)
    || await guild.channels.fetch(fresh.channel_id).catch(() => null);

  if (ch?.isTextBased?.()) {
    const msg = fresh.message_id ? await ch.messages.fetch(fresh.message_id).catch(() => null) : null;
    if (msg) {
      await msg.edit(v2Payload(buildGiveawayCardComponents(guild, cfg, fresh), {
        allowedMentions: { parse: [] },
        guildId: guild.id,
      })).catch(() => {});
    }
    await sendWinnerAnnouncement(guild, ch, fresh, newWinners, { isReroll: true });
  }

  await applyWinnerRole(guild, fresh, newWinners);
  await sendWinnerDmsAndSummary(guild, fresh, newWinners, true);
  await sendGiveawayLog(
    guild,
    'Giveaway Rerolled',
    `• **Giveaway** ⋮ #${fresh.id} (**${fresh.prize}**)\n` +
    `• **New Winners** ⋮ ${newWinners.map(id => `<@${id}>`).join(', ')}` +
    `${actorId ? `\n• **By** ⋮ <@${actorId}>` : ''}`,
    COLOR_WARNING
  );

  return { ok: true, winners: newWinners, giveaway: fresh };
}

async function processUnclaimedReroll(guild, g) {
  const unclaimed = (g.winners || []).filter(id => !(g.claimed_by || []).includes(id));
  if (!unclaimed.length) {
    DB.updateGiveaway(g.id, { claim_deadline_at: null });
    return;
  }

  await guild.members.fetch().catch(() => {});
  const exclude = new Set(g.winners || []);
  const replacements = pickWeightedWinners(guild, g, unclaimed.length, exclude);
  const keptWinners = (g.winners || []).filter(id => !unclaimed.includes(id));
  const nextWinners = [...new Set([...keptWinners, ...replacements])];

  DB.updateGiveaway(g.id, {
    winners: nextWinners,
    claim_deadline_at: replacements.length ? Date.now() + g.claim_timeout_ms : null,
  });

  const fresh = DB.getGiveaway(g.id);
  const cfg = DB.getConfig(guild.id);
  const ch = guild.channels.cache.get(fresh.channel_id)
    || await guild.channels.fetch(fresh.channel_id).catch(() => null);

  if (ch?.isTextBased?.()) {
    const msg = fresh.message_id ? await ch.messages.fetch(fresh.message_id).catch(() => null) : null;
    if (msg) {
      await msg.edit(v2Payload(buildGiveawayCardComponents(guild, cfg, fresh), {
        allowedMentions: { parse: [] },
        guildId: guild.id,
      })).catch(() => {});
    }
    if (replacements.length) {
      await sendWinnerAnnouncement(guild, ch, fresh, replacements, { isReroll: true });
    }
  }
  if (replacements.length) {
    await applyWinnerRole(guild, fresh, replacements);
    await sendWinnerDmsAndSummary(guild, fresh, replacements, true);
  }
}

async function launchGiveawayFromData(guild, data, { postImmediatelyIfScheduled = true } = {}) {
  const cfg = DB.getConfig(guild.id);
  const isScheduled = data.status === 'scheduled' && data.starts_at > Date.now();
  const ch = guild.channels.cache.get(data.channel_id)
    || await guild.channels.fetch(data.channel_id).catch(() => null);

  if (!ch?.isTextBased?.()) {
    return { ok: false, error: 'Configured giveaway channel could not be found.' };
  }

  const record = DB.addGiveaway({
    guild_id: guild.id,
    channel_id: ch.id,
    message_id: null,
    host_id: String(data.host_id),
    donor_id: data.donor_id ? String(data.donor_id) : String(data.host_id),
    prize: String(data.prize).slice(0, 200),
    description: data.description ? String(data.description).slice(0, 500) : '',
    winners_count: Math.max(1, Math.min(MAX_GIVEAWAY_WINNERS, Math.floor(Number(data.winners_count) || 1))),
    status: isScheduled ? 'scheduled' : 'active',
    is_drop: Boolean(data.is_drop),
    duration_ms: Math.max(MIN_GIVEAWAY_DURATION_MS, Number(data.duration_ms || 3600_000)),
    starts_at: isScheduled ? data.starts_at : Date.now(),
    ends_at: data.is_drop ? null : (isScheduled ? data.starts_at + data.duration_ms : Date.now() + data.duration_ms),
    ended_at: null,
    ping_role_id: data.ping_role_id || null,
    winner_role_id: data.winner_role_id || null,
    winner_role_duration_ms: Number(data.winner_role_duration_ms || 0),
    color: typeof data.color === 'number' ? data.color : null,
    image_url: data.image_url || null,
    thumbnail_url: data.thumbnail_url || null,
    claim_timeout_ms: Number(data.claim_timeout_ms || 0),
    claim_channel_id: data.claim_channel_id || null,
    repeat_interval_ms: Number(data.repeat_interval_ms || 0),
    repeat_remaining: Number.isFinite(Number(data.repeat_remaining)) ? Number(data.repeat_remaining) : 0,
    requirements: data.requirements || {},
    extra_entries: Array.isArray(data.extra_entries) ? data.extra_entries : [],
    extra_stack_mode: data.extra_stack_mode === 'stack' ? 'stack' : 'highest',
    custom: data.custom || {},
    entries: {},
    winners: [],
    claimed_by: [],
    claim_deadline_at: null,
  });

  if (!isScheduled || postImmediatelyIfScheduled) {
    const allowedUsers = record.donor_id && record.donor_id !== record.host_id ? [record.donor_id] : [];
    const allowedRoles = !isScheduled && record.ping_role_id ? [record.ping_role_id] : [];
    const sent = await ch.send(v2Payload(
      buildGiveawayCardComponents(guild, cfg, record, { forInitialSend: !isScheduled }),
      {
        allowedMentions: { roles: allowedRoles, users: allowedUsers },
        guildId: guild.id,
      }
    )).catch(() => null);

    if (!sent) {
      DB.deleteGiveaway(record.id);
      return { ok: false, error: 'Failed to post giveaway in channel (check Send Messages / Embed permissions).' };
    }
    DB.updateGiveaway(record.id, { message_id: sent.id });
  }

  const fresh = DB.getGiveaway(record.id);
  await sendGiveawayLog(
    guild,
    isScheduled ? 'Giveaway Scheduled' : fresh.is_drop ? 'Giveaway Drop Started' : 'Giveaway Started',
    `• **Giveaway** ⋮ #${fresh.id} (**${fresh.prize}**)\n` +
    `• **Channel** ⋮ <#${fresh.channel_id}>\n` +
    `• **Host** ⋮ <@${fresh.host_id}>` +
    `${fresh.ends_at ? `\n• **Ends** ⋮ <t:${Math.floor(fresh.ends_at / 1000)}:R>` : ''}`,
    COLOR_INFO
  );

  return { ok: true, giveaway: fresh };
}

async function refreshGiveawayMessage(guild, g) {
  const cfg = DB.getConfig(guild.id);
  const ch = guild.channels.cache.get(g.channel_id)
    || await guild.channels.fetch(g.channel_id).catch(() => null);
  const msg = ch && g.message_id ? await ch.messages.fetch(g.message_id).catch(() => null) : null;
  if (!msg) return false;
  await msg.edit(v2Payload(buildGiveawayCardComponents(guild, cfg, g), {
    allowedMentions: { parse: [] },
    guildId: guild.id,
  })).catch(() => {});
  return true;
}

// ── Background Sweeper ──────────────────────────────────────────
async function reconcileAllGiveaways(client) {
  const now = Date.now();
  for (const g of DB.getAllGiveaways()) {
    const guild = client.guilds.cache.get(g.guild_id);
    if (!guild) continue;
    const cfg = DB.getConfig(guild.id);

    if (g.status === 'scheduled' && g.starts_at <= now) {
      const ch = guild.channels.cache.get(g.channel_id)
        || await guild.channels.fetch(g.channel_id).catch(() => null);
      if (!ch?.isTextBased?.()) continue;

      const updated = DB.updateGiveaway(g.id, {
        status: 'active',
        starts_at: now,
        ends_at: g.is_drop ? null : now + Math.max(MIN_GIVEAWAY_DURATION_MS, g.duration_ms || 3600_000),
      });

      const allowedRoles = updated.ping_role_id ? [updated.ping_role_id] : [];
      if (updated.message_id) {
        const msg = await ch.messages.fetch(updated.message_id).catch(() => null);
        if (msg) {
          await msg.edit(v2Payload(buildGiveawayCardComponents(guild, cfg, updated, { forInitialSend: true }), {
            allowedMentions: { parse: [] },
            guildId: guild.id,
          })).catch(() => {});
          if (allowedRoles.length) {
            await ch.send({ content: `<@&${updated.ping_role_id}> Giveaway **#${updated.id}** is now live!`, allowedMentions: { roles: allowedRoles } }).catch(() => {});
          }
          continue;
        }
      }
      const sent = await ch.send(v2Payload(
        buildGiveawayCardComponents(guild, cfg, updated, { forInitialSend: true }),
        { allowedMentions: { roles: allowedRoles }, guildId: guild.id }
      )).catch(() => null);
      if (sent) DB.updateGiveaway(updated.id, { message_id: sent.id });
    } else if (g.status === 'active' && !g.is_drop && g.ends_at && g.ends_at <= now) {
      await endGiveaway(guild, g);
    } else if (g.status === 'ended' && g.claim_deadline_at && g.claim_deadline_at <= now) {
      await processUnclaimedReroll(guild, g);
    }
  }
}

function startGiveawaySweeper(client) {
  if (gwySweeperTimer) clearInterval(gwySweeperTimer);
  gwySweeperTimer = setInterval(() => {
    reconcileAllGiveaways(client).catch(err => console.error('[Giveaways] Sweeper error:', err.message));
  }, 15_000);
  gwySweeperTimer.unref?.();
}

// ── Interactive Draft Studio Builder ────────────────────────────
function makeNewDraft(guild, hostId, opts = {}) {
  const gCfg = getGiveawayConfig(guild.id);
  return {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    guildId: guild.id,
    hostId: String(hostId),
    editGiveawayId: opts.editGiveawayId || null,
    channel_id: opts.channelId || guild.systemChannelId || null,
    prize: opts.prize || '500k Cowoncy',
    description: opts.description || '',
    duration_ms: opts.durationMs || 60 * 60_000,
    starts_at_delay_ms: opts.startsDelayMs || 0,
    winners_count: opts.winnersCount || 1,
    donor_id: opts.donorId || String(hostId),
    ping_role_id: opts.pingRoleId !== undefined ? opts.pingRoleId : gCfg.defaultPingRoleId,
    winner_role_id: opts.winnerRoleId || null,
    winner_role_duration_ms: opts.winnerRoleDurationMs || 0,
    color: typeof opts.color === 'number' ? opts.color : null,
    image_url: opts.imageUrl || null,
    thumbnail_url: opts.thumbnailUrl || null,
    claim_timeout_ms: opts.claimTimeoutMs || 0,
    claim_channel_id: opts.claimChannelId || gCfg.claimChannelId,
    repeat_interval_ms: opts.repeatIntervalMs || 0,
    repeat_remaining: opts.repeatRemaining || 0,
    extra_entries: Array.isArray(opts.extraEntries) ? [...opts.extraEntries] : [...gCfg.defaultExtraEntries],
    extra_stack_mode: opts.extraStackMode || gCfg.defaultStackMode,
    requirements: {
      req_roles: [...(opts.requirements?.req_roles || [])],
      req_role_mode: opts.requirements?.req_role_mode || 'all',
      blacklist_roles: [...(opts.requirements?.blacklist_roles || [])],
      bypass_roles: [...(opts.requirements?.bypass_roles || [])],
      min_level: opts.requirements?.min_level || 0,
      min_messages: opts.requirements?.min_messages || 0,
      msg_period: opts.requirements?.msg_period || 'total',
      min_registered_today: opts.requirements?.min_registered_today || 0,
      min_owo_today: opts.requirements?.min_owo_today || 0,
      min_account_age_ms: opts.requirements?.min_account_age_ms || 0,
      min_server_age_ms: opts.requirements?.min_server_age_ms || 0,
      booster_only: Boolean(opts.requirements?.booster_only),
      require_vanity_tag: Boolean(opts.requirements?.require_vanity_tag),
      secret_code: opts.requirements?.secret_code || '',
      secret_question: opts.requirements?.secret_question || '',
    },
    custom: {
      join_msg: opts.custom?.join_msg || '',
      deny_msg: opts.custom?.deny_msg || '',
      winner_dm: opts.custom?.winner_dm || '',
      end_msg: opts.custom?.end_msg || '',
    },
    activePicker: 'req_roles',
    updatedAt: Date.now(),
  };
}

function buildDraftFromExistingGiveaway(guild, hostId, g) {
  return makeNewDraft(guild, hostId, {
    editGiveawayId: g.id,
    channelId: g.channel_id,
    prize: g.prize,
    description: g.description,
    durationMs: g.duration_ms || (g.ends_at ? Math.max(60_000, g.ends_at - Date.now()) : 3600_000),
    winnersCount: g.winners_count,
    donorId: g.donor_id,
    pingRoleId: g.ping_role_id,
    winnerRoleId: g.winner_role_id,
    winnerRoleDurationMs: g.winner_role_duration_ms,
    color: g.color,
    imageUrl: g.image_url,
    thumbnailUrl: g.thumbnail_url,
    claimTimeoutMs: g.claim_timeout_ms,
    claimChannelId: g.claim_channel_id,
    repeatIntervalMs: g.repeat_interval_ms,
    repeatRemaining: g.repeat_remaining,
    extraEntries: g.extra_entries,
    extraStackMode: g.extra_stack_mode,
    requirements: g.requirements,
    custom: g.custom,
  });
}

function templateToDraftOpts(tpl) {
  const c = tpl?.config || {};
  return {
    prize: c.prize,
    description: c.description,
    durationMs: c.duration_ms,
    winnersCount: c.winners_count,
    pingRoleId: c.ping_role_id,
    winnerRoleId: c.winner_role_id,
    winnerRoleDurationMs: c.winner_role_duration_ms,
    color: c.color,
    imageUrl: c.image_url,
    thumbnailUrl: c.thumbnail_url,
    claimTimeoutMs: c.claim_timeout_ms,
    claimChannelId: c.claim_channel_id,
    repeatIntervalMs: c.repeat_interval_ms,
    repeatRemaining: c.repeat_remaining,
    extraEntries: c.extra_entries,
    extraStackMode: c.extra_stack_mode,
    requirements: c.requirements,
    custom: c.custom,
  };
}

function applyTemplateToDraft(draft, tpl) {
  const c = tpl?.config || {};
  draft.prize = c.prize || draft.prize;
  draft.description = c.description || '';
  draft.duration_ms = c.duration_ms || draft.duration_ms;
  draft.winners_count = c.winners_count || 1;
  draft.ping_role_id = c.ping_role_id ?? null;
  draft.winner_role_id = c.winner_role_id || null;
  draft.winner_role_duration_ms = c.winner_role_duration_ms || 0;
  draft.color = typeof c.color === 'number' ? c.color : null;
  draft.image_url = c.image_url || null;
  draft.thumbnail_url = c.thumbnail_url || null;
  draft.claim_timeout_ms = c.claim_timeout_ms || 0;
  if (c.claim_channel_id) draft.claim_channel_id = c.claim_channel_id;
  draft.repeat_interval_ms = c.repeat_interval_ms || 0;
  draft.repeat_remaining = c.repeat_remaining || 0;
  draft.extra_entries = Array.isArray(c.extra_entries) ? [...c.extra_entries] : [];
  draft.extra_stack_mode = c.extra_stack_mode || 'highest';
  draft.requirements = {
    req_roles: [...(c.requirements?.req_roles || [])],
    req_role_mode: c.requirements?.req_role_mode || 'all',
    blacklist_roles: [...(c.requirements?.blacklist_roles || [])],
    bypass_roles: [...(c.requirements?.bypass_roles || [])],
    min_level: c.requirements?.min_level || 0,
    min_messages: c.requirements?.min_messages || 0,
    msg_period: c.requirements?.msg_period || 'total',
    min_registered_today: c.requirements?.min_registered_today || 0,
    min_owo_today: c.requirements?.min_owo_today || 0,
    min_account_age_ms: c.requirements?.min_account_age_ms || 0,
    min_server_age_ms: c.requirements?.min_server_age_ms || 0,
    booster_only: Boolean(c.requirements?.booster_only),
    require_vanity_tag: Boolean(c.requirements?.require_vanity_tag),
    secret_code: c.requirements?.secret_code || '',
    secret_question: c.requirements?.secret_question || '',
  };
  draft.custom = {
    join_msg: c.custom?.join_msg || '',
    deny_msg: c.custom?.deny_msg || '',
    winner_dm: c.custom?.winner_dm || '',
    end_msg: c.custom?.end_msg || '',
  };
  draft.updatedAt = Date.now();
  return draft;
}

function buildTemplateSelectRow(guildId, customId, placeholder = 'Select a saved giveaway template...') {
  const templates = DB.getGiveawayTemplates(guildId);
  if (!templates.length) {
    return new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(customId)
        .setPlaceholder('No saved templates yet')
        .setDisabled(true)
        .addOptions({ label: 'No saved templates yet — use Save Template first', value: 'none' })
    );
  }
  const options = templates.slice(0, 25).map(t => {
    const prize = String(t.config?.prize || 'Prize').slice(0, 50);
    const winners = t.config?.winners_count || 1;
    const dur = fmtDuration(t.config?.duration_ms || 3600_000);
    return {
      label: String(t.name || `Template ${t.id}`).slice(0, 100),
      description: `${prize} · ${winners}w · ${dur}`.slice(0, 100),
      value: String(t.id),
    };
  });
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .addOptions(options)
  );
}

function buildTemplatePickerPanel(guild, cfg, { mode = 'use', channelId = null, canManage = true, notice = '' } = {}) {
  const templates = DB.getGiveawayTemplates(guild.id);
  const listBody = templates.length
    ? templates.slice(0, 25).map(t =>
        `• **\`${t.name}\`** — ${t.config?.prize || 'Prize'} (${t.config?.winners_count || 1}w, ${fmtDuration(t.config?.duration_ms || 3600_000)})`
      ).join('\n') + (templates.length > 25 ? `\n*...showing first 25 of ${templates.length} templates.*` : '')
    : '*No templates saved yet. Save one from `/giveaway create`!*';
  const body = notice ? `${notice}\n\n${listBody}` : listBody;

  const innerRows = [];
  if (templates.length && canManage) {
    const isDelete = mode === 'delete';
    const targetCh = channelId || guild.systemChannelId || '0';
    innerRows.push(buildTemplateSelectRow(
      guild.id,
      `gwy:${isDelete ? 'tpl_del' : 'tpl_use'}:${targetCh}`,
      isDelete ? 'Select a template to delete...' : 'Select a template to load into Studio...'
    ));
  }

  return v2Panel({
    title: spacedTitle(cfg, mode === 'delete' ? 'Delete Giveaway Template' : 'Giveaway Templates', 'giveaway2'),
    body,
    innerRows,
    accentColor: getEmbedColor(cfg),
  });
}

function buildDraftStudioPanel(guild, draft) {
  const cfg = DB.getConfig(guild.id);
  const minimal = isMinimalStyle(cfg);
  const reqs = draft.requirements;
  const gwy = getEmoji(cfg, 'gwy');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  const extraStr = draft.extra_entries.length
    ? draft.extra_entries.map(x => `<@&${x.roleId}> **+${x.bonus}**`).join(' · ')
    : (minimal ? '*none*' : '*None*');

  const summary = minimal
    ? `**prize**  ·  **${draft.prize}**   |   **winners**  ·  **${draft.winners_count}**\n` +
      `**channel**  ·  ${draft.channel_id ? `<#${draft.channel_id}>` : '*select below*'}   |   **duration**  ·  **${fmtDuration(draft.duration_ms)}**` +
      `${draft.starts_at_delay_ms > 0 ? ` *(starts in ${fmtDuration(draft.starts_at_delay_ms)})*` : ''}\n` +
      `**donor**  ·  <@${draft.donor_id}>   |   **ping**  ·  ${draft.ping_role_id ? `<@&${draft.ping_role_id}>` : '*none*'}\n` +
      `**winner role**  ·  ${draft.winner_role_id ? `<@&${draft.winner_role_id}>${draft.winner_role_duration_ms ? ` (${fmtDuration(draft.winner_role_duration_ms)})` : ''}` : '*none*'}\n` +
      `**required (${reqs.req_role_mode})**  ·  ${reqs.req_roles.length ? reqs.req_roles.map(id => `<@&${id}>`).join(' ') : '*none*'}\n` +
      `**blacklist**  ·  <@&${BANNED_FROM_REWARD_ROLE_ID}> *(locked)* ${reqs.blacklist_roles.map(id => `<@&${id}>`).join(' ')}\n` +
      `**bypass**  ·  ${reqs.bypass_roles.length ? reqs.bypass_roles.map(id => `<@&${id}>`).join(' ') : '*none*'}   |   **extra (${draft.extra_stack_mode})**  ·  ${extraStr}\n` +
      `**limits**  ·  lvl **${reqs.min_level || 0}** · msgs **${reqs.min_messages || 0}** (${reqs.msg_period}) · reg **${reqs.min_registered_today || 0}** · age **${reqs.min_account_age_ms ? fmtDuration(reqs.min_account_age_ms) : 'off'}** · stay **${reqs.min_server_age_ms ? fmtDuration(reqs.min_server_age_ms) : 'off'}** · boost **${reqs.booster_only ? 'on' : 'off'}** · tag **${reqs.require_vanity_tag ? 'on' : 'off'}**\n` +
      `**automation**  ·  claim **${draft.claim_timeout_ms ? fmtDuration(draft.claim_timeout_ms) : 'off'}** · repeat **${draft.repeat_interval_ms ? fmtDuration(draft.repeat_interval_ms) : 'off'}** · code **${reqs.secret_code ? 'set' : 'off'}**`
    : `${gwy}   **Prize** ⋮ **${draft.prize}** · **Winners** ⋮ **${draft.winners_count}**\n` +
      `${sp}   **Channel** ⋮ ${draft.channel_id ? `<#${draft.channel_id}>` : '*Select below*'} · **Duration** ⋮ **${fmtDuration(draft.duration_ms)}**` +
      `${draft.starts_at_delay_ms > 0 ? ` *(starts in ${fmtDuration(draft.starts_at_delay_ms)})*` : ''}\n` +
      `${sp}   **Donor** ⋮ <@${draft.donor_id}> · **Ping** ⋮ ${draft.ping_role_id ? `<@&${draft.ping_role_id}>` : '*None*'}\n` +
      `${sp}   **Winner Role** ⋮ ${draft.winner_role_id ? `<@&${draft.winner_role_id}>${draft.winner_role_duration_ms ? ` (${fmtDuration(draft.winner_role_duration_ms)})` : ''}` : '*None*'}\n` +
      `${sp}   **Required (${reqs.req_role_mode.toUpperCase()})** ⋮ ${reqs.req_roles.length ? reqs.req_roles.map(id => `<@&${id}>`).join(' ') : '*None*'}\n` +
      `${sp}   **Blacklist** ⋮ <@&${BANNED_FROM_REWARD_ROLE_ID}> *(locked)* ${reqs.blacklist_roles.map(id => `<@&${id}>`).join(' ')}\n` +
      `${sp}   **Bypass** ⋮ ${reqs.bypass_roles.length ? reqs.bypass_roles.map(id => `<@&${id}>`).join(' ') : '*None*'}\n` +
      `${sp}   **Extra Entries (${draft.extra_stack_mode === 'stack' ? 'Stack' : 'Highest'})** ⋮ ${extraStr}\n` +
      `${sp}   **Activity & Premium** ⋮ ` +
      `Lvl **${reqs.min_level || 0}** · Msgs **${reqs.min_messages || 0}** (${reqs.msg_period}) · RegOwO **${reqs.min_registered_today || 0}** · ` +
      `AccAge **${reqs.min_account_age_ms ? fmtDuration(reqs.min_account_age_ms) : 'Off'}** · Stay **${reqs.min_server_age_ms ? fmtDuration(reqs.min_server_age_ms) : 'Off'}** · ` +
      `Booster **${reqs.booster_only ? 'On' : 'Off'}** · Tag **${reqs.require_vanity_tag ? 'On' : 'Off'}**\n` +
      `${sp}   **Automation** ⋮ Claim **${draft.claim_timeout_ms ? fmtDuration(draft.claim_timeout_ms) : 'Off'}** · ` +
      `Repeat **${draft.repeat_interval_ms ? fmtDuration(draft.repeat_interval_ms) : 'Off'}** · ` +
      `Secret Code **${reqs.secret_code ? 'Set' : 'Off'}** · ` +
      `Color **${typeof draft.color === 'number' ? formatHexColor(draft.color) : 'Theme'}**`;

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gwy:draft_m_basics:${draft.id}`).setLabel(minimal ? 'basics' : '📝 Basics').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`gwy:draft_m_reqs:${draft.id}`).setLabel(minimal ? 'activity & age' : '📊 Activity & Age').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gwy:draft_m_auto:${draft.id}`).setLabel(minimal ? 'claim / repeat / code' : '⚡ Claim/Repeat/Code').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gwy:draft_m_brand:${draft.id}`).setLabel(minimal ? 'color & msgs' : '🎨 Color & Msgs').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gwy:draft_m_extra:${draft.id}`).setLabel(minimal ? 'extra entries' : '✨ Extra Entries').setStyle(ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gwy:draft_tog:reqmode:${draft.id}`).setLabel(minimal ? `req: ${reqs.req_role_mode}` : `Req: ${reqs.req_role_mode.toUpperCase()}`).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gwy:draft_tog:stack:${draft.id}`).setLabel(minimal ? `stack: ${draft.extra_stack_mode === 'stack' ? 'all' : 'highest'}` : `Stack: ${draft.extra_stack_mode === 'stack' ? 'All' : 'Highest'}`).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gwy:draft_tog:booster:${draft.id}`).setLabel(minimal ? `booster: ${reqs.booster_only ? 'on' : 'off'}` : `Booster: ${reqs.booster_only ? 'On' : 'Off'}`).setStyle(reqs.booster_only ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gwy:draft_tog:tag:${draft.id}`).setLabel(minimal ? `tag: ${reqs.require_vanity_tag ? 'on' : 'off'}` : `Tag: ${reqs.require_vanity_tag ? 'On' : 'Off'}`).setStyle(reqs.require_vanity_tag ? ButtonStyle.Success : ButtonStyle.Secondary),
  );

  const pickerSwitch = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`gwy:draft_pick:${draft.id}`)
      .setPlaceholder('Choose role/channel slot to set below')
      .addOptions(
        { label: 'Target Channel', value: 'channel', default: draft.activePicker === 'channel' },
        { label: 'Required Roles (up to 5)', value: 'req_roles', default: draft.activePicker === 'req_roles' },
        { label: 'Blacklisted Roles (up to 5)', value: 'blacklist_roles', default: draft.activePicker === 'blacklist_roles' },
        { label: 'Bypass Roles (up to 5)', value: 'bypass_roles', default: draft.activePicker === 'bypass_roles' },
        { label: 'Ping Role (single)', value: 'ping_role', default: draft.activePicker === 'ping_role' },
        { label: 'Winner Role (single)', value: 'winner_role', default: draft.activePicker === 'winner_role' },
        { label: 'Load Saved Template', value: 'load_tpl', default: draft.activePicker === 'load_tpl' },
      )
  );

  let activeRow;
  if (draft.activePicker === 'channel') {
    activeRow = new ActionRowBuilder().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId(`gwy:draft_chs:${draft.id}`)
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setMinValues(1)
        .setMaxValues(1)
        .setPlaceholder('Select giveaway channel')
    );
  } else if (draft.activePicker === 'load_tpl') {
    activeRow = buildTemplateSelectRow(guild.id, `gwy:draft_loadtpl:${draft.id}`, 'Select a saved template to load...');
  } else {
    const single = draft.activePicker === 'ping_role' || draft.activePicker === 'winner_role';
    activeRow = new ActionRowBuilder().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId(`gwy:draft_roles:${draft.id}`)
        .setMinValues(0)
        .setMaxValues(single ? 1 : 5)
        .setPlaceholder(`Select ${draft.activePicker.replace('_', ' ')} (or leave 0 to clear)`)
    );
  }

  const row5 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`gwy:draft_launch:${draft.id}`)
      .setLabel(minimal
        ? (draft.editGiveawayId ? 'save edit' : (draft.starts_at_delay_ms > 0 ? 'schedule' : 'launch'))
        : (draft.editGiveawayId ? '💾 Save Live Edit' : (draft.starts_at_delay_ms > 0 ? '🗓️ Schedule Giveaway' : '🚀 Launch Giveaway')))
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`gwy:draft_pick_tpl:${draft.id}`).setLabel(minimal ? 'load template' : '📂 Load Template').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gwy:draft_tpl:${draft.id}`).setLabel(minimal ? 'save template' : '📋 Save Template').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`gwy:draft_cancel:${draft.id}`).setLabel(minimal ? 'cancel' : '✖ Cancel').setStyle(ButtonStyle.Danger),
  );

  return v2Panel({
    title: minimal
      ? `${getEmoji(cfg, 'ggGiveaway')}   **${draft.editGiveawayId ? `edit giveaway #${draft.editGiveawayId}` : 'giveaway studio'}**`
      : spacedTitle(cfg, draft.editGiveawayId ? `Edit Giveaway #${draft.editGiveawayId}` : 'Dike Giveaway Studio', 'ggGiveaway'),
    subtitle: minimal ? 'interactive giveaway builder' : spacedSubtitle(cfg, 'Full Giveaway Boat + Premium Controls'),
    body: summary,
    innerRows: [row1, row2, pickerSwitch, activeRow, row5],
    footer: minimal ? 'configure options, then tap launch' : 'Configure everything interactively, then click Launch Giveaway',
    dividers: !minimal,
    accentColor: minimal ? getEmbedColor(cfg) : (typeof draft.color === 'number' ? draft.color : getEmbedColor(cfg)),
  });
}

// ── Giveaway Interaction Dispatcher ─────────────────────────────
async function handleJoinClick(interaction, g, secretInput = null) {
  const guild = interaction.guild;
  const cfg = DB.getConfig(guild.id);
  if (g.status === 'scheduled') {
    return replyV2(interaction, v2Notice(`⏳ This giveaway hasn't started yet! Starts <t:${Math.floor(g.starts_at / 1000)}:R>.`), {
      ephemeral: true, guildId: guild.id,
    });
  }
  if (g.status !== 'active') {
    return replyV2(interaction, v2Notice('⚠️ This giveaway has already ended.'), { ephemeral: true, guildId: guild.id });
  }

  const member = interaction.member?.roles?.cache
    ? interaction.member
    : await guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member) {
    return replyV2(interaction, v2Notice('❌ Could not resolve your server membership.'), { ephemeral: true, guildId: guild.id });
  }

  // Always check reward ban & eligibility FIRST
  const elig = evaluateGiveawayEligibility(guild, member, g);
  if (!elig.ok) {
    return replyV2(interaction, v2Notice(elig.message, COLOR_DANGER), {
      ephemeral: true, allowedMentions: { parse: [] }, guildId: guild.id,
    });
  }

  // Giveaway Drop mode (first N eligible claimants win!)
  if (g.is_drop) {
    if (g.winners?.includes(member.id)) {
      return replyV2(interaction, v2Notice('✅ You already claimed a spot in this Giveaway Drop!'), { ephemeral: true, guildId: guild.id });
    }
    const entries = g.entries || {};
    entries[member.id] = { weight: 1, joined_at: Date.now() };
    const nextWinners = [...(g.winners || []), member.id];
    const isFull = nextWinners.length >= g.winners_count;
    DB.updateGiveaway(g.id, {
      entries,
      winners: nextWinners,
      ...(isFull ? { status: 'ended', ended_at: Date.now() } : {}),
    });

    const fresh = DB.getGiveaway(g.id);
    await refreshGiveawayMessage(guild, fresh);
    await applyWinnerRole(guild, fresh, [member.id]);
    if (isFull) {
      const ch = guild.channels.cache.get(fresh.channel_id);
      if (ch?.isTextBased?.()) await sendWinnerAnnouncement(guild, ch, fresh, fresh.winners);
      await sendWinnerDmsAndSummary(guild, fresh, fresh.winners, false);
    }
    return replyV2(interaction, v2Notice(`🎉 You claimed the **${fresh.prize}** Giveaway Drop!`, COLOR_SUCCESS), {
      ephemeral: true, guildId: guild.id,
    });
  }

  // Already entered -> offer Leave Giveaway ephemeral button
  if (g.entries?.[member.id]) {
    const leaveBtn = new ButtonBuilder()
      .setCustomId(`gwy:leave:${g.id}`)
      .setLabel('Leave Giveaway')
      .setStyle(ButtonStyle.Danger);
    return replyV2(interaction, v2Panel({
      title: 'Already Entered',
      body: `✅ You are already entered in **${g.prize}** with **${g.entries[member.id].weight}** entries.\nWant to withdraw your entry?`,
      innerRows: [new ActionRowBuilder().addComponents(leaveBtn)],
      accentColor: COLOR_INFO,
    }), { ephemeral: true, guildId: guild.id });
  }

  // Secret code / Entry form modal (Premium Tier I)
  if (g.requirements?.secret_code && secretInput === null) {
    const modal = new ModalBuilder()
      .setCustomId(`gwy:entrymodal:${g.id}`)
      .setTitle(`Enter Giveaway #${g.id}`);
    const qLabel = g.requirements.secret_question || 'Enter the secret code to join this giveaway';
    modal.addLabelComponents(
      new LabelBuilder()
        .setLabel(qLabel.slice(0, 45))
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('code').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(120)
        )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (g.requirements?.secret_code && secretInput !== null) {
    if (String(secretInput).trim().toLowerCase() !== String(g.requirements.secret_code).trim().toLowerCase()) {
      return replyV2(interaction, v2Notice('❌ Incorrect entry code — try again!', COLOR_DANGER), {
        ephemeral: true, guildId: guild.id,
      });
    }
  }

  const calc = computeMemberEntries(member, g);
  const entries = g.entries || {};
  entries[member.id] = { weight: calc.total, joined_at: Date.now() };
  DB.updateGiveaway(g.id, { entries });
  const fresh = DB.getGiveaway(g.id);
  await refreshGiveawayMessage(guild, fresh);

  const gwy = getEmoji(cfg, 'gwy');
  const confirmBody = g.custom?.join_msg
    ? `${gwy}  ${g.custom.join_msg}\n\n• **Entries** ⋮ **${calc.total}** *(1 base + ${calc.bonus} bonus)*`
    : `${gwy}  You successfully joined **${fresh.prize}** with **${calc.total}** entries *(1 base + ${calc.bonus} bonus)*!`;
  return replyV2(interaction, v2Notice(confirmBody, COLOR_SUCCESS), { ephemeral: true, guildId: guild.id });
}

function makeTextInput({ id, style = TextInputStyle.Short, required = false, value = '', maxLength = null, placeholder = null }) {
  const input = new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required);
  if (value !== null && value !== undefined && String(value) !== '') input.setValue(String(value));
  if (maxLength) input.setMaxLength(maxLength);
  if (placeholder) input.setPlaceholder(placeholder);
  return input;
}

async function resolveDraftChannelInput(guild, raw) {
  const txt = String(raw || '').trim();
  if (!txt) return { ok: true, channelId: null };
  const idMatch = txt.match(/^<#(\d{17,20})>$/) || txt.match(/^(\d{17,20})$/);
  if (idMatch) {
    const ch = guild.channels.cache.get(idMatch[1]) || await guild.channels.fetch(idMatch[1]).catch(() => null);
    if (!ch?.isTextBased?.()) return { ok: false, error: `Channel \`${idMatch[1]}\` not found or is not a text channel.` };
    return { ok: true, channelId: ch.id };
  }
  const clean = txt.replace(/^#/, '').toLowerCase();
  const textChannels = [...guild.channels.cache.values()].filter(c =>
    c && (c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement)
  );
  const hit = textChannels.find(c => c.name.toLowerCase() === clean)
    || textChannels.find(c => c.name.toLowerCase().includes(clean));
  if (!hit) return { ok: false, error: `No text channel matching \`${txt}\` found. Enter a channel ID or exact name.` };
  return { ok: true, channelId: hit.id };
}

async function handleDraftInteraction(interaction) {
  cleanupOldDrafts();
  const cid = interaction.customId;
  const parts = cid.split(':');
  const action = parts[1];
  const draftId = action === 'draft_tog' ? parts[3] : parts[2];
  const draft = draftSessions.get(draftId);

  if (!draft || draft.guildId !== interaction.guild?.id) {
    return replyV2(interaction, v2Notice('⌛ This Giveaway Studio session expired. Run `/giveaway create` again.'), {
      ephemeral: true,
    });
  }
  if (interaction.user.id !== draft.hostId) {
    return replyV2(interaction, v2Notice('❌ Only the creator of this draft can interact with it.'), { ephemeral: true });
  }
  draft.updatedAt = Date.now();

  if (interaction.isButton()) {
    if (action === 'draft_pick_tpl') {
      draft.activePicker = 'load_tpl';
      return interaction.update(v2Payload(buildDraftStudioPanel(interaction.guild, draft), {
        allowedMentions: { parse: [] }, guildId: interaction.guild.id,
      })).catch(() => {});
    }
    if (action === 'draft_cancel') {
      draftSessions.delete(draft.id);
      return interaction.update(v2Payload(v2Notice('✖ Giveaway draft cancelled.'), { guildId: interaction.guild.id })).catch(() => {});
    }
    if (action === 'draft_tog') {
      const key = parts[2];
      if (key === 'reqmode') draft.requirements.req_role_mode = draft.requirements.req_role_mode === 'any' ? 'all' : 'any';
      else if (key === 'stack') draft.extra_stack_mode = draft.extra_stack_mode === 'stack' ? 'highest' : 'stack';
      else if (key === 'booster') draft.requirements.booster_only = !draft.requirements.booster_only;
      else if (key === 'tag') draft.requirements.require_vanity_tag = !draft.requirements.require_vanity_tag;
      return interaction.update(v2Payload(buildDraftStudioPanel(interaction.guild, draft), {
        allowedMentions: { parse: [] }, guildId: interaction.guild.id,
      })).catch(() => {});
    }
    if (action === 'draft_m_basics') {
      const modal = new ModalBuilder().setCustomId(`gwy:draft_sub_basics:${draft.id}`).setTitle('Giveaway Basics');
      modal.addLabelComponents(
        new LabelBuilder()
          .setLabel('Prize')
          .setTextInputComponent(makeTextInput({ id: 'prize', required: true, value: draft.prize, maxLength: 180 })),
        new LabelBuilder()
          .setLabel('Duration & Winners')
          .setDescription('Format: duration | winners (e.g. 12h | 1)')
          .setTextInputComponent(makeTextInput({ id: 'dur_win', required: true, value: `${fmtDuration(draft.duration_ms)} | ${draft.winners_count}`, maxLength: 40 })),
        new LabelBuilder()
          .setLabel('Target Channel')
          .setDescription('Channel ID or channel name (e.g. giveaways)')
          .setTextInputComponent(makeTextInput({ id: 'channel', required: false, value: draft.channel_id || '', maxLength: 100 })),
        new LabelBuilder()
          .setLabel('Donor User ID')
          .setDescription('Optional prize donor user ID')
          .setTextInputComponent(makeTextInput({ id: 'donor', required: false, value: draft.donor_id || '', maxLength: 40 })),
        new LabelBuilder()
          .setLabel('Description / Requirement Note')
          .setTextInputComponent(makeTextInput({ id: 'desc', style: TextInputStyle.Paragraph, required: false, value: draft.description || '', maxLength: 450 })),
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'draft_m_reqs') {
      const r = draft.requirements;
      const modal = new ModalBuilder().setCustomId(`gwy:draft_sub_reqs:${draft.id}`).setTitle('Activity & Account Requirements');
      modal.addLabelComponents(
        new LabelBuilder()
          .setLabel('Min Level')
          .setDescription('Minimum Dike level (0 = off)')
          .setTextInputComponent(makeTextInput({ id: 'level', value: String(r.min_level || 0), maxLength: 10 })),
        new LabelBuilder()
          .setLabel('Min Messages')
          .setDescription('Format: count period (e.g. 500 total or 50 today)')
          .setTextInputComponent(makeTextInput({ id: 'msgs', value: `${r.min_messages || 0} ${r.msg_period || 'total'}`, maxLength: 30 })),
        new LabelBuilder()
          .setLabel('Min Registered OwO Today')
          .setDescription('Today verified OwO requirement (0 = off)')
          .setTextInputComponent(makeTextInput({ id: 'regowo', value: String(r.min_registered_today || 0), maxLength: 10 })),
        new LabelBuilder()
          .setLabel('Min Account Age')
          .setDescription('e.g. 30d, 7d, or 0 for off')
          .setTextInputComponent(makeTextInput({ id: 'accage', value: r.min_account_age_ms ? fmtDuration(r.min_account_age_ms) : '0', maxLength: 20 })),
        new LabelBuilder()
          .setLabel('Min Time in Server')
          .setDescription('e.g. 7d, 24h, or 0 for off')
          .setTextInputComponent(makeTextInput({ id: 'srvage', value: r.min_server_age_ms ? fmtDuration(r.min_server_age_ms) : '0', maxLength: 20 })),
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'draft_m_auto') {
      const secretVal = draft.requirements.secret_code
        ? `${draft.requirements.secret_code}${draft.requirements.secret_question ? ` | ${draft.requirements.secret_question}` : ''}`
        : '';
      const modal = new ModalBuilder().setCustomId(`gwy:draft_sub_auto:${draft.id}`).setTitle('Automation & Entry Form');
      modal.addLabelComponents(
        new LabelBuilder()
          .setLabel('Start Delay')
          .setDescription('e.g. 1h to schedule later, or 0 for now')
          .setTextInputComponent(makeTextInput({ id: 'delay', value: draft.starts_at_delay_ms ? fmtDuration(draft.starts_at_delay_ms) : '0', maxLength: 20 })),
        new LabelBuilder()
          .setLabel('Claim Timeout')
          .setDescription('e.g. 12h auto-reroll if unclaimed, or 0')
          .setTextInputComponent(makeTextInput({ id: 'claim', value: draft.claim_timeout_ms ? fmtDuration(draft.claim_timeout_ms) : '0', maxLength: 20 })),
        new LabelBuilder()
          .setLabel('Repeat Interval & Count')
          .setDescription('e.g. 24h 3, or 24h -1 forever, or 0')
          .setTextInputComponent(makeTextInput({ id: 'repeat', value: draft.repeat_interval_ms ? `${fmtDuration(draft.repeat_interval_ms)} ${draft.repeat_remaining}` : '0', maxLength: 30 })),
        new LabelBuilder()
          .setLabel('Winner Role Duration')
          .setDescription('e.g. 24h, 7d, or 0 for permanent role')
          .setTextInputComponent(makeTextInput({ id: 'wrdur', value: draft.winner_role_duration_ms ? fmtDuration(draft.winner_role_duration_ms) : '0', maxLength: 20 })),
        new LabelBuilder()
          .setLabel('Secret Code & Question')
          .setDescription('Format: code | question (leave blank for none)')
          .setTextInputComponent(makeTextInput({ id: 'secret', value: secretVal, maxLength: 150 })),
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'draft_m_brand') {
      const msgsVal = (draft.custom.join_msg || draft.custom.deny_msg)
        ? `${draft.custom.join_msg || ''} | ${draft.custom.deny_msg || ''}`.trim()
        : '';
      const modal = new ModalBuilder().setCustomId(`gwy:draft_sub_brand:${draft.id}`).setTitle('Custom Branding & Messages');
      modal.addLabelComponents(
        new LabelBuilder()
          .setLabel('Embed Hex Color')
          .setDescription('e.g. #8B0000 or leave blank for server theme')
          .setTextInputComponent(makeTextInput({ id: 'color', value: typeof draft.color === 'number' ? formatHexColor(draft.color) : '', maxLength: 15 })),
        new LabelBuilder()
          .setLabel('Banner Image URL')
          .setDescription('Optional https:// image URL')
          .setTextInputComponent(makeTextInput({ id: 'image', value: draft.image_url || '', maxLength: 300 })),
        new LabelBuilder()
          .setLabel('Thumbnail Image URL')
          .setDescription('Optional https:// thumbnail URL')
          .setTextInputComponent(makeTextInput({ id: 'thumb', value: draft.thumbnail_url || '', maxLength: 300 })),
        new LabelBuilder()
          .setLabel('Custom Join / Deny Msgs')
          .setDescription('Format: join msg | deny msg (optional)')
          .setTextInputComponent(makeTextInput({ id: 'msgs', value: msgsVal, maxLength: 300 })),
        new LabelBuilder()
          .setLabel('Custom Winner DM Note')
          .setDescription('Optional extra note in winner DMs')
          .setTextInputComponent(makeTextInput({ id: 'wdm', value: draft.custom.winner_dm || '', maxLength: 300 })),
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'draft_m_extra') {
      const curStr = draft.extra_entries.map(x => `${x.roleId}:${x.bonus}`).join(', ');
      const modal = new ModalBuilder().setCustomId(`gwy:draft_sub_extra:${draft.id}`).setTitle('Extra Entry Role Bonuses');
      modal.addLabelComponents(
        new LabelBuilder()
          .setLabel('Extra Entry Roles')
          .setDescription('RoleID:+Bonus comma-separated (e.g. 123:+3, 456:+5)')
          .setTextInputComponent(makeTextInput({ id: 'extra', style: TextInputStyle.Paragraph, value: curStr, maxLength: 1000 }))
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'draft_tpl') {
      const modal = new ModalBuilder().setCustomId(`gwy:draft_sub_tpl:${draft.id}`).setTitle('Save Giveaway Template');
      modal.addLabelComponents(
        new LabelBuilder().setLabel('Template Name').setTextInputComponent(
          new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(45).setPlaceholder('e.g. daily-500k')
        )
      );
      await interaction.showModal(modal);
      return true;
    }
    if (action === 'draft_launch') {
      if (draft.editGiveawayId) {
        const g = DB.getGiveaway(draft.editGiveawayId);
        if (!g || g.guild_id !== interaction.guild.id) {
          return replyV2(interaction, v2Notice('❌ Giveaway no longer exists.', COLOR_DANGER), { ephemeral: true });
        }
        const newEnds = g.status === 'active' && !g.is_drop ? (g.starts_at + draft.duration_ms) : g.ends_at;
        DB.updateGiveaway(g.id, {
          prize: draft.prize,
          description: draft.description,
          duration_ms: draft.duration_ms,
          ends_at: newEnds,
          winners_count: draft.winners_count,
          donor_id: draft.donor_id,
          ping_role_id: draft.ping_role_id,
          winner_role_id: draft.winner_role_id,
          winner_role_duration_ms: draft.winner_role_duration_ms,
          color: draft.color,
          image_url: draft.image_url,
          thumbnail_url: draft.thumbnail_url,
          claim_timeout_ms: draft.claim_timeout_ms,
          claim_channel_id: draft.claim_channel_id,
          repeat_interval_ms: draft.repeat_interval_ms,
          repeat_remaining: draft.repeat_remaining,
          extra_entries: draft.extra_entries,
          extra_stack_mode: draft.extra_stack_mode,
          requirements: draft.requirements,
          custom: draft.custom,
        });
        const fresh = DB.getGiveaway(g.id);
        await refreshGiveawayMessage(interaction.guild, fresh);
        await sendGiveawayLog(interaction.guild, 'Giveaway Edited', `• **Giveaway** ⋮ #${fresh.id} (**${fresh.prize}**)\n• **Edited By** ⋮ <@${interaction.user.id}>`, COLOR_INFO);
        draftSessions.delete(draft.id);
        return interaction.update(v2Payload(v2Notice(`✅ Updated Giveaway **#${fresh.id}** live!`, COLOR_SUCCESS), { guildId: interaction.guild.id })).catch(() => {});
      }

      if (!draft.channel_id) {
        return replyV2(interaction, v2Notice('❌ Please choose a Target Channel before launching.', COLOR_DANGER), { ephemeral: true });
      }
      const res = await launchGiveawayFromData(interaction.guild, {
        ...draft,
        host_id: interaction.user.id,
        status: draft.starts_at_delay_ms > 0 ? 'scheduled' : 'active',
        starts_at: draft.starts_at_delay_ms > 0 ? Date.now() + draft.starts_at_delay_ms : Date.now(),
      }, { postImmediatelyIfScheduled: false });

      if (!res.ok) {
        return replyV2(interaction, v2Notice(`❌ ${res.error}`, COLOR_DANGER), { ephemeral: true });
      }
      draftSessions.delete(draft.id);
      const jump = res.giveaway.message_id
        ? `https://discord.com/channels/${interaction.guild.id}/${res.giveaway.channel_id}/${res.giveaway.message_id}`
        : null;
      return interaction.update(v2Payload(v2Notice(
        res.giveaway.status === 'scheduled'
          ? `🗓️ Scheduled Giveaway **#${res.giveaway.id}** (**${res.giveaway.prize}**) for <#${res.giveaway.channel_id}> starting <t:${Math.floor(res.giveaway.starts_at / 1000)}:R>!`
          : `🚀 Launched Giveaway **#${res.giveaway.id}** (**${res.giveaway.prize}**) in <#${res.giveaway.channel_id}>!${jump ? `\n${jump}` : ''}`,
        COLOR_SUCCESS
      ), { guildId: interaction.guild.id })).catch(() => {});
    }
  }

  if (interaction.isStringSelectMenu() && action === 'draft_pick') {
    draft.activePicker = interaction.values[0];
    return interaction.update(v2Payload(buildDraftStudioPanel(interaction.guild, draft), {
      allowedMentions: { parse: [] }, guildId: interaction.guild.id,
    })).catch(() => {});
  }

  if (interaction.isStringSelectMenu() && action === 'draft_loadtpl') {
    const tplId = interaction.values?.[0];
    const tpl = DB.getGiveawayTemplate(interaction.guild.id, tplId);
    if (!tpl) {
      return replyV2(interaction, v2Notice('❌ Selected template could not be found.', COLOR_DANGER), { ephemeral: true });
    }
    applyTemplateToDraft(draft, tpl);
    draft.activePicker = 'req_roles';
    return interaction.update(v2Payload(buildDraftStudioPanel(interaction.guild, draft), {
      allowedMentions: { parse: [] }, guildId: interaction.guild.id,
    })).catch(() => {});
  }

  if (interaction.isChannelSelectMenu() && action === 'draft_chs') {
    draft.channel_id = interaction.values[0] || draft.channel_id;
    return interaction.update(v2Payload(buildDraftStudioPanel(interaction.guild, draft), {
      allowedMentions: { parse: [] }, guildId: interaction.guild.id,
    })).catch(() => {});
  }

  if (interaction.isRoleSelectMenu() && action === 'draft_roles') {
    const vals = interaction.values || [];
    if (draft.activePicker === 'req_roles') draft.requirements.req_roles = vals;
    else if (draft.activePicker === 'blacklist_roles') draft.requirements.blacklist_roles = vals;
    else if (draft.activePicker === 'bypass_roles') draft.requirements.bypass_roles = vals;
    else if (draft.activePicker === 'ping_role') draft.ping_role_id = vals[0] || null;
    else if (draft.activePicker === 'winner_role') draft.winner_role_id = vals[0] || null;
    return interaction.update(v2Payload(buildDraftStudioPanel(interaction.guild, draft), {
      allowedMentions: { parse: [] }, guildId: interaction.guild.id,
    })).catch(() => {});
  }

  if (interaction.isModalSubmit()) {
    if (action === 'draft_sub_basics') {
      const prize = interaction.fields.getTextInputValue('prize').trim();
      const durWinRaw = interaction.fields.getTextInputValue('dur_win').trim();
      const chRaw = interaction.fields.getTextInputValue('channel').trim();
      const donorRaw = interaction.fields.getTextInputValue('donor').trim();
      const desc = interaction.fields.getTextInputValue('desc').trim();

      const dwParts = durWinRaw.split(/[|,]/).map(s => s.trim()).filter(Boolean);
      let durStr = dwParts[0] || '';
      let winStr = dwParts[1] || '';
      if (!winStr) {
        const spaceParts = durStr.split(/\s+/);
        if (spaceParts.length >= 2 && /^\d+w?$/i.test(spaceParts[1])) {
          durStr = spaceParts[0];
          winStr = spaceParts[1].replace(/w$/i, '');
        }
      } else {
        winStr = winStr.replace(/w$/i, '');
      }

      const ms = parseDuration(durStr);
      if (!ms || ms < MIN_GIVEAWAY_DURATION_MS || ms > MAX_GIVEAWAY_DURATION_MS) {
        return replyV2(interaction, v2Notice('❌ Duration must be between `10s` and `365d` (e.g. `12h | 1`).', COLOR_DANGER), { ephemeral: true });
      }
      const winCount = winStr ? parseInt(winStr, 10) : draft.winners_count;
      if (!Number.isInteger(winCount) || winCount < 1 || winCount > MAX_GIVEAWAY_WINNERS) {
        return replyV2(interaction, v2Notice(`❌ Winners must be between 1 and ${MAX_GIVEAWAY_WINNERS}.`, COLOR_DANGER), { ephemeral: true });
      }

      const chRes = await resolveDraftChannelInput(interaction.guild, chRaw);
      if (!chRes.ok) {
        return replyV2(interaction, v2Notice(`❌ ${chRes.error}`, COLOR_DANGER), { ephemeral: true });
      }

      const dm = donorRaw.match(/\d{17,20}/);
      draft.prize = prize;
      draft.duration_ms = ms;
      draft.winners_count = winCount;
      if (chRes.channelId) draft.channel_id = chRes.channelId;
      draft.donor_id = dm ? dm[0] : draft.hostId;
      draft.description = desc;
    } else if (action === 'draft_sub_reqs') {
      const lvl = Math.max(0, parseInt(interaction.fields.getTextInputValue('level').trim(), 10) || 0);
      const msgRaw = interaction.fields.getTextInputValue('msgs').trim().split(/\s+/);
      const msgMin = Math.max(0, parseInt(msgRaw[0], 10) || 0);
      const msgPeriod = ['today', 'week', 'month', 'total'].includes((msgRaw[1] || '').toLowerCase()) ? msgRaw[1].toLowerCase() : 'total';
      const regOwo = Math.max(0, parseInt(interaction.fields.getTextInputValue('regowo').trim(), 10) || 0);
      const accAgeStr = interaction.fields.getTextInputValue('accage').trim();
      const srvAgeStr = interaction.fields.getTextInputValue('srvage').trim();

      draft.requirements.min_level = lvl;
      draft.requirements.min_messages = msgMin;
      draft.requirements.msg_period = msgPeriod;
      draft.requirements.min_registered_today = regOwo;
      draft.requirements.min_account_age_ms = accAgeStr === '0' || !accAgeStr ? 0 : (parseDuration(accAgeStr) || 0);
      draft.requirements.min_server_age_ms = srvAgeStr === '0' || !srvAgeStr ? 0 : (parseDuration(srvAgeStr) || 0);
    } else if (action === 'draft_sub_auto') {
      const delayStr = interaction.fields.getTextInputValue('delay').trim();
      const claimStr = interaction.fields.getTextInputValue('claim').trim();
      const repeatParts = interaction.fields.getTextInputValue('repeat').trim().split(/\s+/);
      const wrDurStr = interaction.fields.getTextInputValue('wrdur').trim();
      const secretRaw = interaction.fields.getTextInputValue('secret').trim();

      draft.starts_at_delay_ms = delayStr === '0' || !delayStr ? 0 : (parseDuration(delayStr) || 0);
      draft.claim_timeout_ms = claimStr === '0' || !claimStr ? 0 : (parseDuration(claimStr) || 0);
      const repMs = repeatParts[0] && repeatParts[0] !== '0' ? (parseDuration(repeatParts[0]) || 0) : 0;
      draft.repeat_interval_ms = repMs;
      draft.repeat_remaining = repMs && repeatParts[1] !== undefined ? parseInt(repeatParts[1], 10) || 0 : 0;
      draft.winner_role_duration_ms = wrDurStr === '0' || !wrDurStr ? 0 : (parseDuration(wrDurStr) || 0);

      if (secretRaw) {
        const [codePart, qPart] = secretRaw.split('|');
        draft.requirements.secret_code = (codePart || '').trim();
        draft.requirements.secret_question = (qPart || '').trim();
      } else {
        draft.requirements.secret_code = '';
        draft.requirements.secret_question = '';
      }
    } else if (action === 'draft_sub_brand') {
      const colorRaw = interaction.fields.getTextInputValue('color').trim();
      const img = interaction.fields.getTextInputValue('image').trim();
      const thumb = interaction.fields.getTextInputValue('thumb').trim();
      const msgsRaw = interaction.fields.getTextInputValue('msgs').trim();
      const wdm = interaction.fields.getTextInputValue('wdm').trim();

      draft.color = colorRaw ? parseHexColor(colorRaw) : null;
      draft.image_url = /^https?:\/\/\S+$/i.test(img) ? img : null;
      draft.thumbnail_url = /^https?:\/\/\S+$/i.test(thumb) ? thumb : null;
      const [jm, dm] = msgsRaw.split('|');
      draft.custom.join_msg = (jm || '').trim();
      draft.custom.deny_msg = (dm || '').trim();
      draft.custom.winner_dm = wdm;
    } else if (action === 'draft_sub_extra') {
      const raw = interaction.fields.getTextInputValue('extra').trim();
      const nextExtra = [];
      for (const tok of raw.split(',')) {
        const m = tok.trim().match(/(\d{17,20})\s*:\s*\+?(\d+)/);
        if (m) nextExtra.push({ roleId: m[1], bonus: Math.min(100, Math.max(1, parseInt(m[2], 10))) });
      }
      draft.extra_entries = nextExtra;
    } else if (action === 'draft_sub_tpl') {
      const name = interaction.fields.getTextInputValue('name').trim();
      const saved = DB.addGiveawayTemplate({
        guildId: interaction.guild.id,
        name,
        createdBy: interaction.user.id,
        config: {
          prize: draft.prize,
          description: draft.description,
          duration_ms: draft.duration_ms,
          winners_count: draft.winners_count,
          ping_role_id: draft.ping_role_id,
          winner_role_id: draft.winner_role_id,
          winner_role_duration_ms: draft.winner_role_duration_ms,
          color: draft.color,
          image_url: draft.image_url,
          thumbnail_url: draft.thumbnail_url,
          claim_timeout_ms: draft.claim_timeout_ms,
          repeat_interval_ms: draft.repeat_interval_ms,
          repeat_remaining: draft.repeat_remaining,
          extra_entries: draft.extra_entries,
          extra_stack_mode: draft.extra_stack_mode,
          requirements: draft.requirements,
          custom: draft.custom,
        },
      });
      return replyV2(interaction, v2Notice(`✅ Saved template **\`${saved.name}\`**! Load it anytime via **📂 Load Template** or \`/giveaway template\`.`, COLOR_SUCCESS), {
        ephemeral: true,
      });
    }

    return interaction.update(v2Payload(buildDraftStudioPanel(interaction.guild, draft), {
      allowedMentions: { parse: [] }, guildId: interaction.guild.id,
    })).catch(() => {});
  }
  return true;
}

async function handleGiveawayInteraction(interaction) {
  if (!interaction.guild || !interaction.customId?.startsWith('gwy:')) return false;

  if (interaction.customId.startsWith('gwy:draft')) {
    return handleDraftInteraction(interaction);
  }

  const parts = interaction.customId.split(':');
  const action = parts[1];
  const gidOrMsg = parts[2];
  const cfg = DB.getConfig(interaction.guild.id);

  if (interaction.isStringSelectMenu() && (action === 'tpl_use' || action === 'tpl_del')) {
    if (!canCreateGiveaway(interaction.member, cfg)) {
      return replyV2(interaction, v2Notice('❌ You don\'t have permission to use giveaway templates.', COLOR_DANGER), { ephemeral: true });
    }
    const tplId = interaction.values?.[0];
    const tpl = DB.getGiveawayTemplate(interaction.guild.id, tplId);
    if (!tpl) {
      return replyV2(interaction, v2Notice('❌ Template not found.', COLOR_DANGER), { ephemeral: true });
    }
    if (action === 'tpl_del') {
      DB.deleteGiveawayTemplate(interaction.guild.id, tpl.name);
      const panel = buildTemplatePickerPanel(interaction.guild, cfg, {
        mode: 'delete',
        channelId: gidOrMsg,
        canManage: true,
        notice: `✅ Deleted template **\`${tpl.name}\`**.`,
      });
      return interaction.update(v2Payload(panel, { allowedMentions: { parse: [] }, guildId: interaction.guild.id })).catch(() => {});
    }
    const chId = gidOrMsg && gidOrMsg !== '0' ? gidOrMsg : interaction.channelId;
    const { components } = openDraftStudio(interaction.guild, interaction.user.id, {
      ...templateToDraftOpts(tpl),
      channelId: chId,
    });
    return interaction.update(v2Payload(components, { allowedMentions: { parse: [] }, guildId: interaction.guild.id })).catch(() => {});
  }

  const g = DB.getGiveaway(gidOrMsg);

  if (!g || g.guild_id !== interaction.guild.id) {
    return replyV2(interaction, v2Notice('⚠️ This giveaway record could not be found.'), { ephemeral: true });
  }

  if (action === 'join') {
    return handleJoinClick(interaction, g, null);
  }

  if (action === 'entrymodal' && interaction.isModalSubmit()) {
    const code = interaction.fields.getTextInputValue('code');
    return handleJoinClick(interaction, g, code);
  }

  if (action === 'leave') {
    const entries = g.entries || {};
    if (entries[interaction.user.id]) {
      delete entries[interaction.user.id];
      DB.updateGiveaway(g.id, { entries });
      await refreshGiveawayMessage(interaction.guild, DB.getGiveaway(g.id));
    }
    return interaction.update(v2Payload(v2Notice(`✅ Removed your entry from **${g.prize}**.`), {
      guildId: interaction.guild.id,
    })).catch(() => {});
  }

  if (action === 'info') {
    const member = interaction.member?.roles?.cache
      ? interaction.member
      : await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
    return replyV2(interaction, buildGiveawayInfoCard(interaction.guild, cfg, g, member), {
      ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id,
    });
  }

  if (action === 'entries') {
    const all = Object.entries(g.entries || {});
    const myEntry = g.entries?.[interaction.user.id];
    const topLines = all.slice(0, 15).map(([uid, info], i) => `${i + 1}. <@${uid}> (${info.weight}x)`).join('\n');
    return replyV2(interaction, v2Panel({
      title: spacedTitle(cfg, `Participants (${all.length})`, 'giveaway2'),
      body:
        `${myEntry ? `✅ **Your Entries** ⋮ **${myEntry.weight}x**\n\n` : ''}` +
        `${all.length ? topLines : '*No entrants yet.*'}` +
        `${all.length > 15 ? `\n*...and ${all.length - 15} more*` : ''}`,
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id });
  }

  if (action === 'endbtn') {
    if (!canManageGiveaway(interaction.member, cfg, g)) {
      return replyV2(interaction, v2Notice('❌ Only the giveaway host, Giveaway Managers, or Admins can end this.', COLOR_DANGER), {
        ephemeral: true,
      });
    }
    if (g.status === 'scheduled') {
      DB.updateGiveaway(g.id, { status: 'cancelled' });
      return interaction.update(v2Payload(v2Notice(`✖ Cancelled scheduled giveaway **#${g.id}** (**${g.prize}**).`), {
        allowedMentions: { parse: [] },
      })).catch(() => {});
    }
    await interaction.deferUpdate().catch(() => {});
    await endGiveaway(interaction.guild, g, { endedByUserId: interaction.user.id });
    return true;
  }

  if (action === 'rerollbtn') {
    if (!canManageGiveaway(interaction.member, cfg, g)) {
      return replyV2(interaction, v2Notice('❌ Only the giveaway host, Giveaway Managers, or Admins can reroll.', COLOR_DANGER), {
        ephemeral: true,
      });
    }
    await interaction.deferUpdate().catch(() => {});
    const res = await rerollGiveaway(interaction.guild, g, 1, interaction.user.id);
    if (!res.ok) {
      await interaction.followUp(v2Payload(v2Notice(`⚠️ ${res.error}`, COLOR_WARNING), { ephemeral: true })).catch(() => {});
    }
    return true;
  }

  if (action === 'claim') {
    if (!(g.winners || []).includes(interaction.user.id)) {
      return replyV2(interaction, v2Notice('⚠️ Only winners of this giveaway can claim the prize.', COLOR_WARNING), {
        ephemeral: true, guildId: interaction.guild.id,
      });
    }
    if ((g.claimed_by || []).includes(interaction.user.id)) {
      return replyV2(interaction, v2Notice('✅ You already claimed your win!', COLOR_SUCCESS), {
        ephemeral: true, guildId: interaction.guild.id,
      });
    }
    const nextClaimed = [...(g.claimed_by || []), interaction.user.id];
    const allClaimed = nextClaimed.length >= (g.winners || []).length;
    DB.updateGiveaway(g.id, {
      claimed_by: nextClaimed,
      ...(allClaimed ? { claim_deadline_at: null } : {}),
    });
    const fresh = DB.getGiveaway(g.id);
    await refreshGiveawayMessage(interaction.guild, fresh);
    const gCfg = getGiveawayConfig(interaction.guild.id, cfg);
    const box = getEmoji(cfg, 'giveaway2');
    const ticket = getEmoji(cfg, 'ticket');
    return replyV2(
      interaction,
      v2Notice(
        `${box} Prize claim confirmed for **${fresh.prize}**!\n${ticket} Open a ticket in <#${fresh.claim_channel_id || gCfg.claimChannelId}> if needed.`,
        COLOR_SUCCESS
      ),
      { ephemeral: true, guildId: interaction.guild.id }
    );
  }

  return false;
}

// ── Active Draft Studio Opener Helper (Slash & Prefix) ───────────
function openDraftStudio(guild, hostId, opts = {}) {
  const draft = opts.existingGiveaway
    ? buildDraftFromExistingGiveaway(guild, hostId, opts.existingGiveaway)
    : makeNewDraft(guild, hostId, opts);
  draftSessions.set(draft.id, draft);
  return { draft, components: buildDraftStudioPanel(guild, draft) };
}

// ── Prefix Giveaway Commands (-gstart, -gdrop, -gend, -greroll, -gedit, -glist)
const GIVEAWAY_PREFIX_COMMANDS = new Set(['gstart', 'gdrop', 'gend', 'greroll', 'gedit', 'glist']);

async function handleGiveawayPrefixCommand(client, message, command, args, cfg) {
  if (!GIVEAWAY_PREFIX_COMMANDS.has(command)) return false;

  if (command === 'glist') {
    const active = DB.getGuildGiveaways(message.guild.id).filter(g => g.status === 'active' || g.status === 'scheduled');
    const lines = active.length
      ? active.slice(0, 15).map(g =>
          `• **#${g.id}** ${g.prize} — ${g.status === 'scheduled' ? `starts <t:${Math.floor(g.starts_at / 1000)}:R>` : `ends <t:${Math.floor(g.ends_at / 1000)}:R>`} in <#${g.channel_id}>`
        ).join('\n')
      : '*No active or scheduled giveaways.*';
    await replyV2(message, v2Panel({
      title: spacedTitle(cfg, 'Active Giveaways', 'ggGiveaway'),
      body: lines,
      accentColor: getEmbedColor(cfg),
    }), { allowedMentions: { parse: [] } });
    return true;
  }

  if (!canCreateGiveaway(message.member, cfg)) {
    await replyV2(message, v2Notice('❌ You don\'t have permission to run giveaway commands.', COLOR_DANGER));
    return true;
  }

  if (command === 'gstart') {
    const durMs = parseDuration(args[0]);
    const winMatch = String(args[1] || '').match(/^(\d+)w?$/i);
    const winnersCount = winMatch ? parseInt(winMatch[1], 10) : null;
    const prize = args.slice(2).join(' ').trim();

    if (!durMs || !winnersCount || !prize) {
      await replyV2(message, v2Notice('❌ Usage: `-gstart <duration e.g. 15m|1h> <winners e.g. 1w> <prize>`'));
      return true;
    }
    const gCfg = getGiveawayConfig(message.guild.id, cfg);
    const res = await launchGiveawayFromData(message.guild, {
      channel_id: message.channel.id,
      host_id: message.author.id,
      donor_id: message.author.id,
      prize,
      duration_ms: durMs,
      winners_count: winnersCount,
      ping_role_id: gCfg.defaultPingRoleId,
      claim_channel_id: gCfg.claimChannelId,
      extra_entries: gCfg.defaultExtraEntries,
      extra_stack_mode: gCfg.defaultStackMode,
    });
    if (!res.ok) await replyV2(message, v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    else await message.delete().catch(() => {});
    return true;
  }

  if (command === 'gdrop') {
    const winMatch = String(args[0] || '').match(/^(\d+)w?$/i);
    const winnersCount = winMatch ? parseInt(winMatch[1], 10) : 1;
    const prize = (winMatch ? args.slice(1) : args).join(' ').trim();
    if (!prize) {
      await replyV2(message, v2Notice('❌ Usage: `-gdrop [winners e.g. 1w] <prize>`'));
      return true;
    }
    const gCfg = getGiveawayConfig(message.guild.id, cfg);
    const res = await launchGiveawayFromData(message.guild, {
      channel_id: message.channel.id,
      host_id: message.author.id,
      donor_id: message.author.id,
      prize,
      is_drop: true,
      winners_count: winnersCount,
      ping_role_id: gCfg.defaultPingRoleId,
      claim_channel_id: gCfg.claimChannelId,
    });
    if (!res.ok) await replyV2(message, v2Notice(`❌ ${res.error}`, COLOR_DANGER));
    else await message.delete().catch(() => {});
    return true;
  }

  const targetId = args[0] || message.reference?.messageId || null;
  const g = targetId ? DB.getGiveaway(targetId) : null;
  if (!g || g.guild_id !== message.guild.id) {
    await replyV2(message, v2Notice('❌ Giveaway not found. Pass the giveaway ID/message ID or reply to the giveaway message.'));
    return true;
  }
  if (!canManageGiveaway(message.member, cfg, g)) {
    await replyV2(message, v2Notice('❌ Only the host, Giveaway Managers, or Admins can manage this giveaway.', COLOR_DANGER));
    return true;
  }

  if (command === 'gend') {
    if (g.status !== 'active') {
      await replyV2(message, v2Notice('⚠️ That giveaway is not currently active.'));
      return true;
    }
    await endGiveaway(message.guild, g, { endedByUserId: message.author.id });
    return true;
  }

  if (command === 'greroll') {
    if (g.status !== 'ended') {
      await replyV2(message, v2Notice('⚠️ You can only reroll an ended giveaway.'));
      return true;
    }
    const cnt = args[1] ? parseInt(args[1], 10) : null;
    const res = await rerollGiveaway(message.guild, g, cnt, message.author.id);
    if (!res.ok) await replyV2(message, v2Notice(`⚠️ ${res.error}`, COLOR_WARNING));
    return true;
  }

  if (command === 'gedit') {
    const { components } = openDraftStudio(message.guild, message.author.id, { existingGiveaway: g });
    await replyV2(message, components, { allowedMentions: { parse: [] } });
    return true;
  }

  return false;
}

module.exports = {
  getGiveawayConfig,
  canCreateGiveaway,
  canManageGiveaway,
  launchGiveawayFromData,
  endGiveaway,
  rerollGiveaway,
  refreshGiveawayMessage,
  openDraftStudio,
  templateToDraftOpts,
  buildTemplatePickerPanel,
  handleGiveawayInteraction,
  handleGiveawayPrefixCommand,
  reconcileAllGiveaways,
  startGiveawaySweeper,
};
