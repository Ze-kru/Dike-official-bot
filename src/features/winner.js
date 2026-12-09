'use strict';

const DB = require('../../db');
const { PREFIX, COLOR_SUCCESS, COLOR_DANGER } = require('../constants');
const {
  getEmoji, getStyleEmoji, getEmbedColor,
  spacedTitle, spacedSubtitle, loopDivider, isOwnerOrAdmin, tryDelete,
} = require('../utils');
const { v2Panel, v2Notice, sendV2 } = require('../v2');

const DEFAULT_CLAIM_CHANNEL_ID = '1518260962711572480';

function collectComponentTextStrings(components, out = []) {
  if (!Array.isArray(components)) return out;
  for (const raw of components) {
    if (!raw) continue;
    const c = raw.data || (typeof raw.toJSON === 'function' ? raw.toJSON() : raw);
    if (typeof c.content === 'string') out.push(c.content);
    if (c.accessory) collectComponentTextStrings([c.accessory], out);
    if (Array.isArray(c.components)) collectComponentTextStrings(c.components, out);
    if (c !== raw && Array.isArray(raw.components)) collectComponentTextStrings(raw.components, out);
  }
  return out;
}

function extractMentionIdsFromMessage(referencedMessage) {
  const sources = [referencedMessage.content || ''];
  for (const emb of referencedMessage.embeds || []) {
    if (emb.title) sources.push(emb.title);
    if (emb.description) sources.push(emb.description);
    for (const f of emb.fields || []) {
      if (f.name) sources.push(f.name);
      if (f.value) sources.push(f.value);
    }
  }
  if (Array.isArray(referencedMessage.components)) {
    collectComponentTextStrings(referencedMessage.components, sources);
  }

  const hostOrIgnoredLine = /(?:^|\s)[•\-*]?\s*(?:hosted\s*by|host|sponsored\s*by|sponsor|donor|reroll\s*command)\s*:/i;
  const winnerIds = [];
  const excludedIds = new Set();
  if (referencedMessage.author?.id) excludedIds.add(String(referencedMessage.author.id));

  for (const src of sources) {
    for (const line of String(src).split(/\r?\n/)) {
      const idsOnLine = [...line.matchAll(/<@!?(\d{17,20})>/g)].map(m => m[1]);
      if (!idsOnLine.length) continue;
      if (hostOrIgnoredLine.test(line)) {
        for (const id of idsOnLine) excludedIds.add(id);
      } else {
        for (const id of idsOnLine) winnerIds.push(id);
      }
    }
  }

  const filteredWinners = [...new Set(winnerIds)].filter(id => !excludedIds.has(id));
  if (filteredWinners.length) return filteredWinners;

  const fromUsers = [...(referencedMessage.mentions?.users?.keys?.() || [])]
    .map(String)
    .filter(id => !excludedIds.has(id));
  return [...new Set(fromUsers)];
}

async function handleWinnerCommand(message, args) {
  const cfg = DB.getConfig(message.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'vouched');
  const gw    = getEmoji(cfg, 'giveaway');
  const tk    = getEmoji(cfg, 'ticket');
  const sp    = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  // Optional Admin subcommand: -w claim <#channel>
  if ((args[0] || '').toLowerCase() === 'claim') {
    await tryDelete(message);
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice(`${cross}   Only admins or the server owner can change the giveaway claim channel.`, COLOR_DANGER));
    }
    const ch = message.mentions.channels.first()
      || (args[1] && /^\d{17,20}$/.test(args[1]) ? message.guild.channels.cache.get(args[1]) : null);
    if (!ch || !ch.isTextBased?.()) {
      return sendV2(message.channel, v2Notice(`${cross}   Usage: \`${PREFIX}w claim #ticket-channel\``, COLOR_DANGER));
    }
    DB.setConfigField(message.guild.id, 'giveaway_claim_channel_id', ch.id);
    return sendV2(message.channel, v2Notice(`${check}   Giveaway claim ticket channel set to <#${ch.id}>.`, COLOR_SUCCESS));
  }

  let userIds = args.map(arg => arg.match(/^<@!?(\d{17,20})>$/)?.[1]);
  if (userIds.some(uid => !uid)) {
    await tryDelete(message);
    return sendV2(
      message.channel,
      v2Notice(`${cross}   Mention winners or reply to a giveaway result with \`${PREFIX}w\`.`, COLOR_DANGER)
    );
  }

  if (!args.length && message.reference?.messageId) {
    if (typeof message.fetchReference !== 'function') {
      await tryDelete(message);
      return sendV2(
        message.channel,
        v2Notice(`${cross}   Could not access the replied message. Check history permissions and try \`${PREFIX}w\` again.`, COLOR_DANGER)
      );
    }

    let referencedMessage;
    try {
      referencedMessage = await message.fetchReference();
    } catch (error) {
      console.warn(`[Winner] Could not fetch source message in guild ${message.guildId}: ${error.message}`);
      await tryDelete(message);
      return sendV2(
        message.channel,
        v2Notice(`${cross}   Could not read the replied message. Check permissions and try \`${PREFIX}w\` again.`, COLOR_DANGER)
      );
    }

    if (String(referencedMessage.guildId) !== String(message.guildId)) {
      await tryDelete(message);
      return sendV2(
        message.channel,
        v2Notice(`${cross}   Reply to a giveaway message in this server, then run \`${PREFIX}w\`.`, COLOR_DANGER)
      );
    }

    userIds = extractMentionIdsFromMessage(referencedMessage);
    if (!userIds.length) {
      await tryDelete(message);
      return sendV2(
        message.channel,
        v2Notice(`${cross}   That message has no user mentions. Tag winners directly with \`${PREFIX}w @user [@user ...]\`.`, COLOR_DANGER)
      );
    }
  } else if (!args.length) {
    await tryDelete(message);
    return sendV2(
      message.channel,
      v2Notice(`${cross}   Reply to a giveaway bot result with \`${PREFIX}w\`, or run \`${PREFIX}w @user [@user ...]\`.`, COLOR_DANGER)
    );
  }

  await tryDelete(message);

  userIds = [...new Set(userIds)];
  const claimChannelId = cfg?.giveaway_claim_channel_id || DEFAULT_CLAIM_CHANNEL_ID;
  const multi = userIds.length > 1;

  return sendV2(
    message.channel,
    v2Panel({
      title: spacedTitle(cfg, multi ? 'Giveaway Winners' : 'Giveaway Winner', 'giveaway'),
      subtitle: spacedSubtitle(cfg, multi ? `${userIds.length} Winners Drawn` : 'Prize Ready to Claim'),
      body:
        `${gw}   ${userIds.map(id => `<@${id}>`).join('  ')}\n\n` +
        `${tk}   **Open a Ticket** ⋮ <#${claimChannelId}>\n` +
        `${sp}   **Claim Window** ⋮ Please open your giveaway ticket within **12 hours** to claim your prize!\n\n` +
        `${loopDivider(cfg)}`,
      footer: `${tk} Congratulations from ${message.guild.name} • Unclaimed prizes may be rerolled`,
      accentColor: getEmbedColor(cfg),
    }),
    { allowedMentions: { parse: [], users: userIds }, guildId: message.guild.id }
  );
}

module.exports = {
  DEFAULT_CLAIM_CHANNEL_ID,
  handleWinnerCommand,
};
