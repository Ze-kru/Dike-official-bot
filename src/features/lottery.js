'use strict';

const DB = require('../../db');
const {
  OWNER_ID, LOTTERY_SEED, DEFAULT_LOTTERY_MIN_ENTRY, COLOR_SUCCESS,
} = require('../constants');
const { fmt, parseOwOConfirmation, getEmoji, getStyleEmoji, isMinimalStyle, getBanner, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider } = require('../utils');
const { v2Panel, v2Payload, sendV2 } = require('../v2');

const processedLotteryMessages = new Set();

function getLotteryEntries(guildId) {
  return DB.getConfig(guildId)?.lottery_entries || {};
}

function getLotteryMinEntry(cfg) {
  return cfg?.lottery_min_entry ?? DEFAULT_LOTTERY_MIN_ENTRY;
}

function getLotteryPool(cfg) {
  const entries = cfg?.lottery_entries || {};
  return LOTTERY_SEED + Object.values(entries).reduce((sum, n) => sum + n, 0) + (cfg?.lottery_manual || 0);
}

function buildPrizePoolComponents(cfg) {
  const pool     = getLotteryPool(cfg);
  const minEntry = getLotteryMinEntry(cfg);
  const ts       = Math.floor((cfg.lottery_last_updated || Date.now()) / 1000);
  const entrants = Object.keys(cfg?.lottery_entries || {}).length;
  const coin     = getEmoji(cfg, 'coin');
  const sp       = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st       = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const cards    = getStyleEmoji(cfg, 'cards', 'softBowSatin');

  if (isMinimalStyle(cfg)) {
    return v2Panel({
      title: `${getEmoji(cfg, 'lotto')}   **prize pool: ${fmt(pool)}** ${coin}`,
      subtitle: 'live server lottery',
      body:
        `**minimum entry**  ·  ${fmt(minEntry)} ${coin}   |   **entrants**  ·  \`${entrants}\`\n` +
        `**updated**  ·  <t:${ts}:R>\n\n` +
        `-# cumulative entries count (e.g. 250k twice = 500k; 700k max)`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }

  return v2Panel({
    title: spacedTitle(cfg, `Prize Pool: ${fmt(pool)}`, 'lotto'),
    subtitle: spacedSubtitle(cfg, 'Live Server Lottery'),
    bannerUrl: getBanner(cfg, 'lottery'),
    dividerUrl: getBanner(cfg, 'divider'),
    body:
      `${sp}   **Last Updated** ⋮ <t:${ts}:R>\n` +
      `${sp}   **Minimum Entry** ⋮ ${fmt(minEntry)} ${coin}\n` +
      `${st}   **Total Entrants** ⋮ \`${entrants}\`   ${cards}\n\n` +
      `${loopDivider(cfg)}\n\n` +
      `Send more cowoncy to boost your cumulative entry!`,
    footer: 'Cumulative entries count (e.g. 250K twice = 500K; 700K max)',
    accentColor: getEmbedColor(cfg),
  });
}

async function refreshLotteryBoard(guild, cfg, { editInPlace = false } = {}) {
  if (!cfg?.lottery_board_channel_id) return;
  const ch = guild.channels.cache.get(cfg.lottery_board_channel_id)
    || await guild.channels.fetch(cfg.lottery_board_channel_id).catch(() => null);
  if (!ch) return;

  const components = buildPrizePoolComponents(cfg);

  if (cfg.lottery_board_message_id) {
    const old = await ch.messages.fetch(cfg.lottery_board_message_id).catch(() => null);
    if (old) {
      if (editInPlace) {
        const edited = await old.edit(v2Payload(components, { allowedMentions: { parse: [] }, guildId: guild.id })).then(() => true).catch(() => false);
        if (edited) return;
      } else {
        await old.delete().catch(() => {});
      }
    }
  }

  const sent = await sendV2(ch, components, { allowedMentions: { parse: [] } });
  if (sent) DB.setConfigField(guild.id, 'lottery_board_message_id', sent.id);
}

async function handleLotteryEntry(message, guild, cfg) {
  if (DB.isCategoryIgnored(guild.id, 'lottery', message.channel.id)) return;
  if (processedLotteryMessages.has(message.id)) return;

  const owo = parseOwOConfirmation(message);
  if (!owo) return;
  if (owo.playerId !== OWNER_ID) return;

  processedLotteryMessages.add(message.id);
  if (processedLotteryMessages.size > 2000) {
    const first = processedLotteryMessages.values().next().value;
    processedLotteryMessages.delete(first);
  }

  const entries = { ...getLotteryEntries(guild.id) };
  const before  = entries[owo.staffId] || 0;
  const after   = before + owo.amount;
  entries[owo.staffId] = after;

  DB.setConfigField(guild.id, 'lottery_entries', entries);
  DB.setConfigField(guild.id, 'lottery_last_updated', Date.now());

  await message.react(getEmoji(cfg, 'lotto')).catch(() => {});

  const minEntry = getLotteryMinEntry(cfg);
  if (before < minEntry && after >= minEntry && cfg.lottery_role_id) {
    const member = await guild.members.fetch(owo.staffId).catch(() => null);
    if (member) await member.roles.add(cfg.lottery_role_id).catch(err => console.error('[Lottery] Role grant failed:', err.message));
  }

  const freshCfg = DB.getConfig(guild.id);
  await refreshLotteryBoard(guild, freshCfg);
}

async function announceLotteryWinner(channel, winnerId, amount) {
  const cfg = DB.getConfig(channel.guild.id);
  const sp  = getEmoji(cfg, 'sparkle');
  return sendV2(channel, v2Panel({
    title: spacedTitle(cfg, 'Lottery Winner Paid!', 'lotto'),
    subtitle: spacedSubtitle(cfg, 'Winning Draw'),
    bannerUrl: getBanner(cfg, 'lottery'),
    body: `${sp}   **Winner** ⋮ <@${winnerId}>\n${sp}   **Prize** ⋮ **${fmt(amount)}** ${getEmoji(cfg, 'coin')}`,
    accentColor: COLOR_SUCCESS,
  }), { allowedMentions: { users: [winnerId] } });
}

module.exports = {
  getLotteryEntries,
  getLotteryMinEntry,
  getLotteryPool,
  buildPrizePoolComponents,
  refreshLotteryBoard,
  handleLotteryEntry,
  announceLotteryWinner,
};
