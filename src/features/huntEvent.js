'use strict';

const DB = require('../../db');
const {
  HUNT_TIER_ANIMALS, HUNT_MYTIC_UNICODE, HUNT_BOUNTY_PRIZE,
  HUNT_PING_ROLE_ID, HUNT_ALIASES,
  COLOR_SUCCESS, COLOR_DANGER,
} = require('../constants');
const { stripMarkdownEmphasis, getEmoji, getStyleEmoji, getBanner, getEmbedColor, spacedTitle, spacedSubtitle } = require('../utils');
const { v2Container, v2Text, v2Separator, v2Media, v2Panel, sendV2 } = require('../v2');

const HUNT_RECENT_WINDOW_MS = 25_000;
const recentHunters = new Map();

function tierEmoji(cfg, tier) {
  if (tier === 'mytic') return getEmoji(cfg, 'tierMytic');
  if (tier === 'legendary') return getEmoji(cfg, 'tierLegend');
  return getEmoji(cfg, 'tierGem');
}

function buildHuntBountyComponents(guildId, tier) {
  const cfg   = DB.getConfig(guildId);
  const prize = HUNT_BOUNTY_PRIZE[tier];
  const emoji = tierEmoji(cfg, tier);
  const spam  = getEmoji(cfg, 'huntSpam');
  const sword = getStyleEmoji(cfg, 'sword', 'softBowSatin');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softStarsTrio');
  const inner = [];

  if (getBanner(cfg, 'hunt')) {
    inner.push(v2Media(getBanner(cfg, 'hunt')));
    inner.push(v2Separator(true, 1));
  }

  inner.push(
    v2Text(`# ${spacedTitle(cfg, `${prize} Hunt Bounty!`, 'sword')}\n> ${spacedSubtitle(cfg, `Catch Target: ${emoji}`)}`),
    v2Separator(true, 1),
    v2Text(`${sp}   **Be the first to catch a ${emoji} tier animal to claim the prize!**`),
    v2Separator(false, 1),
    v2Text(`-# ${sword} **SPAM SPAM SPAM ~** ${spam}\n-# • **Must catch them in this channel.**`),
  );

  return [
    v2Container(inner, getEmbedColor(cfg)),
    v2Text(`||<@&${HUNT_PING_ROLE_ID}>||`),
  ];
}

function recordHunter(channelId, member) {
  if (!recentHunters.has(channelId)) recentHunters.set(channelId, []);
  const list   = recentHunters.get(channelId);
  const cutoff = Date.now() - HUNT_RECENT_WINDOW_MS;
  while (list.length && list[0].timestamp < cutoff) list.shift();
  list.push({
    userId: member.id,
    username: member.user.username,
    nickname: member.nickname || member.user.username,
    timestamp: Date.now(),
  });
}

function findRecentHunter(channelId, displayedName) {
  const list = recentHunters.get(channelId);
  if (!list) return null;
  const cutoff = Date.now() - HUNT_RECENT_WINDOW_MS;
  const name   = displayedName.trim();
  const candidates = list.filter(e =>
    e.timestamp >= cutoff && (name.startsWith(e.username) || name.startsWith(e.nickname))
  );
  if (!candidates.length) return null;
  return candidates.reduce((a, b) => (a.timestamp > b.timestamp ? a : b));
}

function extractHuntCatchText(content) {
  return content
    .split('\n')
    .filter(line => !/\bgained\b/i.test(line) && !/empowered by/i.test(line))
    .join('\n');
}

async function lockEventChannel(channel, locked) {
  try {
    await channel.permissionOverwrites.edit(channel.guild.roles.everyone, { SendMessages: !locked });
    return true;
  } catch (err) {
    console.error('[HuntEvent] Failed to update channel permissions:', err.message);
    return false;
  }
}

async function endHuntEvent(guild, cfg, { winner, catchMessage, cancelled } = {}) {
  const channelId = cfg.hunt_event_channel_id;
  const channel   = channelId
    ? (guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null))
    : null;

  if (catchMessage) {
    await catchMessage.react(getEmoji(cfg, 'coin')).catch(() => {});
  }
  if (channel) await lockEventChannel(channel, true);

  const starterId = cfg.hunt_event_starter_id;
  if (channel) {
    const lockIcon = getEmoji(cfg, 'lock');
    const bodyLines = [
      `${lockIcon}  |  **This channel is now locked.**`,
      winner ? `✦ **Winner** ⋮ <@${winner.userId}>` : null,
      starterId ? `✦ **Host** ⋮ <@${starterId}>` : null,
    ].filter(Boolean).join('\n');

    await sendV2(channel, v2Panel({
      title: cancelled ? '🛑  Hunt Event Cancelled' : `${getEmoji(cfg, 'crown')}  Hunt Bounty Claimed!`,
      body: bodyLines,
      accentColor: cancelled ? COLOR_DANGER : COLOR_SUCCESS,
    }), { allowedMentions: { users: starterId ? [starterId] : [] } });
  }

  DB.setConfigField(guild.id, 'hunt_event_active', false);
  DB.setConfigField(guild.id, 'hunt_event_test', false);
}

async function startHuntEvent(message, tier, isTest = false) {
  DB.setConfigField(message.guild.id, 'hunt_event_active', true);
  DB.setConfigField(message.guild.id, 'hunt_event_tier', tier);
  DB.setConfigField(message.guild.id, 'hunt_event_channel_id', message.channel.id);
  DB.setConfigField(message.guild.id, 'hunt_event_starter_id', message.author.id);
  DB.setConfigField(message.guild.id, 'hunt_event_started_at', Date.now());
  DB.setConfigField(message.guild.id, 'hunt_event_test', isTest);

  await sendV2(message.channel, buildHuntBountyComponents(message.guild.id, tier), {
    allowedMentions: { roles: [HUNT_PING_ROLE_ID] },
  });
}

async function unlockHuntEventChannel(channel) {
  const cfg = DB.getConfig(channel.guild.id);
  const unlocked = await lockEventChannel(channel, false);
  await sendV2(channel, v2Panel({
    title: `${getEmoji(cfg, 'unlock')}  Hunt Event Unlocked`,
    body:
      `${getEmoji(cfg, 'unlock')}  |  **This channel is now unlocked.**` +
      (unlocked ? '' : `\n⚠️ Couldn't update channel permissions — unlock <#${channel.id}> manually.`),
    accentColor: COLOR_SUCCESS,
  }));
}

async function handleHuntEventConfirmation(message, cfg) {
  if (DB.isCategoryIgnored(message.guild.id, 'huntevent', message.channel.id)) return;
  const tier = cfg.hunt_event_tier;
  if (!tier) return;

  const content   = stripMarkdownEmphasis(message.content || '');
  const catchText = extractHuntCatchText(content);

  const matched = (HUNT_TIER_ANIMALS[tier] || []).some(name =>
    [...catchText.matchAll(/<a?:(\w+):\d+>/g)].some(m => m[1] === name)
  ) || (tier === 'mytic' && HUNT_MYTIC_UNICODE.some(e => catchText.replace(/\uFE0F/g, '').includes(e)));

  if (!matched) return;

  const nameMatch     = content.match(/🌱\s*\|\s*(.+?)(?:,|\s+spent\s)/);
  const displayedName = nameMatch ? nameMatch[1].trim() : null;
  const winner        = displayedName ? findRecentHunter(message.channel.id, displayedName) : null;

  await endHuntEvent(message.guild, cfg, { winner, catchMessage: message });
}

module.exports = {
  HUNT_ALIASES,
  recordHunter,
  startHuntEvent,
  endHuntEvent,
  unlockHuntEventChannel,
  handleHuntEventConfirmation,
};
