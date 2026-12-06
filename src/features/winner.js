'use strict';

const DB = require('../../db');
const { PREFIX } = require('../constants');
const { getEmoji, isOwnerOrAdmin, tryDelete } = require('../utils');
const { v2Notice, sendV2 } = require('../v2');

const DEFAULT_CLAIM_CHANNEL_ID = '1518260962711572480';
const GIVEAWAY_EMOJI = '<a:giveaway:1577009166231273572>';
const CLAP_EMOJI = '<a:clap:1577005684598509618>';

function extractMentionIdsFromMessage(referencedMessage) {
  const fromUsers = [...(referencedMessage.mentions?.users?.keys?.() || [])].map(String);
  if (fromUsers.length) return [...new Set(fromUsers)];

  // Fallback for bots whose winner announcement embeds mentions without populating mentions.users
  const sources = [referencedMessage.content || ''];
  for (const emb of referencedMessage.embeds || []) {
    if (emb.title) sources.push(emb.title);
    if (emb.description) sources.push(emb.description);
    for (const f of emb.fields || []) {
      if (f.name) sources.push(f.name);
      if (f.value) sources.push(f.value);
    }
  }
  const found = [];
  for (const src of sources) {
    for (const match of String(src).matchAll(/<@!?(\d{17,20})>/g)) {
      if (match[1] !== referencedMessage.author?.id) {
        found.push(match[1]);
      }
    }
  }
  return [...new Set(found)];
}

async function handleWinnerCommand(message, args) {
  const cfg = DB.getConfig(message.guild.id);
  const cross = getEmoji(cfg, 'cross') || '❌';

  // Optional Admin subcommand: -w claim <#channel>
  if ((args[0] || '').toLowerCase() === 'claim') {
    await tryDelete(message);
    if (!isOwnerOrAdmin(message.member)) {
      return sendV2(message.channel, v2Notice(`${cross} Only admins or the server owner can change the giveaway claim channel.`));
    }
    const ch = message.mentions.channels.first()
      || (args[1] && /^\d{17,20}$/.test(args[1]) ? message.guild.channels.cache.get(args[1]) : null);
    if (!ch || !ch.isTextBased?.()) {
      return sendV2(message.channel, v2Notice(`${cross} Usage: \`${PREFIX}w claim #ticket-channel\``));
    }
    DB.setConfigField(message.guild.id, 'giveaway_claim_channel_id', ch.id);
    return sendV2(message.channel, v2Notice(`✅ Giveaway ticket claim channel set to <#${ch.id}>.`));
  }

  let userIds = args.map(arg => arg.match(/^<@!?(\d{17,20})>$/)?.[1]);
  if (userIds.some(uid => !uid)) {
    await tryDelete(message);
    return message.channel.send(
      `**${cross} |** Mention users or reply to a message with \`${PREFIX}w\`.`
    ).catch(() => null);
  }

  if (!args.length && message.reference?.messageId) {
    if (typeof message.fetchReference !== 'function') {
      await tryDelete(message);
      return message.channel.send(
        `**${cross} |** I could not access the replied-to message. Check message history permissions and try \`${PREFIX}w\` again.`
      ).catch(() => null);
    }

    let referencedMessage;
    try {
      referencedMessage = await message.fetchReference();
    } catch (error) {
      console.warn(`[Winner] Could not fetch source message in guild ${message.guildId}: ${error.message}`);
      await tryDelete(message);
      return message.channel.send(
        `**${cross} |** I could not access the replied-to message. Check message history permissions and try \`${PREFIX}w\` again.`
      ).catch(() => null);
    }

    if (String(referencedMessage.guildId) !== String(message.guildId)) {
      await tryDelete(message);
      return message.channel.send(
        `**${cross} |** Reply to a message in this server, then use \`${PREFIX}w\`.`
      ).catch(() => null);
    }

    userIds = extractMentionIdsFromMessage(referencedMessage);
    if (!userIds.length) {
      await tryDelete(message);
      return message.channel.send(
        `**${cross} |** The replied-to message has no user mentions. Mention users directly with \`${PREFIX}w @user [@user ...]\`.`
      ).catch(() => null);
    }
  } else if (!args.length) {
    await tryDelete(message);
    return message.channel.send(
      `**${cross} |** Reply to a message containing user mentions with \`${PREFIX}w\`, or use \`${PREFIX}w @user [@user ...]\`.`
    ).catch(() => null);
  }

  await tryDelete(message);

  userIds = [...new Set(userIds)];
  const claimChannelId = cfg?.giveaway_claim_channel_id || DEFAULT_CLAIM_CHANNEL_ID;

  return message.channel.send({
    content:
      `### ${GIVEAWAY_EMOJI} Congrats ${userIds.map(id => `<@${id}>`).join(' ')} ${CLAP_EMOJI}\n` +
      `> Please open a giveaway claim ticket in <#${claimChannelId}> within **12 hours** to claim your prize!`,
    allowedMentions: { parse: [], users: userIds },
  }).catch(() => null);
}

module.exports = {
  DEFAULT_CLAIM_CHANNEL_ID,
  handleWinnerCommand,
};
