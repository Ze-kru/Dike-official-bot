'use strict';

const DB = require('../../db');
const { COMPONENTS_V2_FLAG } = require('../constants');
const { tryDelete, getEmbedColor } = require('../utils');
const { v2Container, v2Text, v2Notice, v2Payload, sendV2 } = require('../v2');

const STICKY_DELAY_MS = 3000;
const stickyTimers = new Map();
const stickyBusy   = new Set();

function getStickies(guildId) {
  return DB.getConfig(guildId)?.stickies || {};
}

function saveSticky(guildId, channelId, data) {
  const all = { ...getStickies(guildId) };
  if (data) all[channelId] = data; else delete all[channelId];
  DB.setConfigField(guildId, 'stickies', all);
}

// Re-apply the guild's /setup color across V2 sticky containers AND legacy embeds, or send plain text when useEmbed is false.
function buildStickySendPayload(st, guildId) {
  const cfg = DB.getConfig(guildId);
  const color = getEmbedColor(cfg);

  if (Array.isArray(st.components) && st.components.length) {
    const recolored = st.components.map(c => (c && c.type === 17 ? { ...c, accent_color: color } : c));
    return {
      components: recolored,
      flags: COMPONENTS_V2_FLAG,
      allowedMentions: { parse: [] },
    };
  }
  if (Array.isArray(st.embeds) && st.embeds.length) {
    const recolored = st.embeds.map(e => ({ ...e, color }));
    return {
      content: st.content || undefined,
      embeds: recolored,
      allowedMentions: { parse: [] },
    };
  }
  if (st.useEmbed) {
    return v2Payload([v2Container([v2Text(st.content)], color)], { allowedMentions: { parse: [] }, guildId });
  }
  return {
    content: st.content,
    allowedMentions: { parse: [] },
  };
}

async function repostSticky(guild, channelId) {
  if (stickyBusy.has(channelId)) return;
  const st = getStickies(guild.id)[channelId];
  if (!st) return;
  stickyBusy.add(channelId);
  try {
    const ch = guild.channels.cache.get(channelId)
      || await guild.channels.fetch(channelId).catch(() => null);
    if (!ch) return;

    const sent = await ch.send(buildStickySendPayload(st, guild.id));
    const cur  = getStickies(guild.id)[channelId];
    if (!cur) { await sent.delete().catch(() => {}); return; }
    if (cur.message_id) {
      const old = await ch.messages.fetch(cur.message_id).catch(() => null);
      if (old) await old.delete().catch(() => {});
    }
    saveSticky(guild.id, channelId, { ...cur, message_id: sent.id });
  } catch (err) {
    console.error(`[Sticky] Repost failed in ${channelId}:`, err.message);
  } finally {
    stickyBusy.delete(channelId);
  }
}

function bumpSticky(client, message) {
  if (message.author.id === client.user.id) return;
  if (DB.isCategoryIgnored(message.guild.id, 'sticky', message.channel.id)) return;
  const cid = message.channel.id;
  if (!getStickies(message.guild.id)[cid] || stickyTimers.has(cid)) return;
  stickyTimers.set(cid, setTimeout(() => {
    stickyTimers.delete(cid);
    repostSticky(message.guild, cid).catch(() => {});
  }, STICKY_DELAY_MS));
}

async function handleStickyCommand(message, args) {
  const sub = (args[0] || '').toLowerCase();

  if (['off', 'remove', 'stop', 'clear'].includes(sub)) {
    const cur = getStickies(message.guild.id)[message.channel.id];
    if (!cur) return sendV2(message.channel, v2Notice('❌ No sticky message in this channel.'));
    saveSticky(message.guild.id, message.channel.id, null);
    clearTimeout(stickyTimers.get(message.channel.id));
    stickyTimers.delete(message.channel.id);
    if (cur.message_id) {
      const old = await message.channel.messages.fetch(cur.message_id).catch(() => null);
      if (old) await old.delete().catch(() => {});
    }
    const m = await sendV2(message.channel, v2Notice('✅ Sticky message removed.'));
    if (m) setTimeout(() => m.delete().catch(() => {}), 4000);
    return;
  }

  const useEmbed = args.some(a => a.toLowerCase() === '-e');
  const textArgs = args.filter(a => a.toLowerCase() !== '-e');

  let target = null;
  let content = '';
  let embeds = [];
  let components = [];

  if (message.reference?.messageId) {
    target = await message.fetchReference().catch(() => null);
    if (!target) return sendV2(message.channel, v2Notice("❌ Couldn't find that message."));

    content = target.content || '';
    const files = [...target.attachments.values()].map(a => a.url);
    if (files.length) content = [content, ...files].filter(Boolean).join('\n');

    embeds = target.author.bot ? target.embeds.map(e => e.toJSON()) : [];
    const hasV2 = target.author.bot && (target.flags?.bitfield & COMPONENTS_V2_FLAG) !== 0;
    components = hasV2 ? target.components.map(c => c.toJSON()) : [];
  } else if (textArgs.length) {
    content = message.content.replace(/^-\s*sticky\b/i, '').replace(/(?:^|\s)-e(?=\s|$)/gi, ' ').trim();
    const files = [...message.attachments.values()].map(a => a.url);
    if (files.length) content = [content, ...files].filter(Boolean).join('\n');
  } else {
    return sendV2(
      message.channel,
      v2Notice('❌ Reply to a message with `-sticky` (normal) or `-sticky -e` (embed), or type `-sticky <text> [-e]`.')
    );
  }

  if (!content.trim() && !embeds.length && !components.length) {
    return sendV2(message.channel, v2Notice('❌ That message has nothing to stick.'));
  }

  const prev = getStickies(message.guild.id)[message.channel.id];
  if (prev?.message_id) {
    const old = await message.channel.messages.fetch(prev.message_id).catch(() => null);
    if (old) await old.delete().catch(() => {});
  }

  const stickyData = { content, embeds, components, useEmbed };
  const sent = await message.channel.send(buildStickySendPayload(stickyData, message.guild.id)).catch(() => null);
  if (!sent) return;

  saveSticky(message.guild.id, message.channel.id, { ...stickyData, message_id: sent.id });
  if (target && target.author.id === message.author.id) await tryDelete(target);
}

module.exports = {
  getStickies,
  bumpSticky,
  handleStickyCommand,
};
