'use strict';

const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_DANGER, COLOR_WARNING } = require('../constants');
const { getEmoji, getStyleEmoji, getEmbedColor, spacedTitle, spacedSubtitle } = require('../utils');
const { v2Panel, v2Notice, replyV2 } = require('../v2');

function normalizeReactionEmoji(raw, guild, client) {
  const s = String(raw || '').trim();
  if (!s) return null;

  const custom = s.match(/^<(a)?:(\w+):(\d{17,20})>$/);
  if (custom) {
    return {
      emojiKey: custom[3],
      emojiName: custom[2],
      emojiRaw: s,
      reactTarget: s,
      isCustom: true,
    };
  }

  if (/^\d{17,20}$/.test(s)) {
    const found = guild?.emojis?.cache?.get(s) || client?.emojis?.cache?.get(s);
    const name = found?.name || 'emoji';
    const rawStr = found ? found.toString() : `<:emoji:${s}>`;
    return {
      emojiKey: s,
      emojiName: name,
      emojiRaw: rawStr,
      reactTarget: s,
      isCustom: true,
    };
  }

  const normalized = s.replace(/\uFE0F/g, '');
  return {
    emojiKey: normalized,
    emojiName: s,
    emojiRaw: s,
    reactTarget: s,
    isCustom: false,
  };
}

function getGuildReactionRoles(guildId) {
  return { ...(DB.getConfig(guildId)?.reaction_roles || {}) };
}

function saveGuildReactionRoles(guildId, map) {
  const clean = {};
  for (const [mid, data] of Object.entries(map || {})) {
    if (data && Array.isArray(data.items) && data.items.length) {
      clean[mid] = data;
    }
  }
  DB.setConfigField(guildId, 'reaction_roles', Object.keys(clean).length ? clean : undefined);
}

async function resolveMessageInGuild(guild, messageId, hintChannel = null) {
  if (hintChannel?.isTextBased?.()) {
    const msg = await hintChannel.messages.fetch(messageId).catch(() => null);
    if (msg) return { channel: hintChannel, message: msg };
  }

  const existingEntry = getGuildReactionRoles(guild.id)[messageId];
  if (existingEntry?.channelId) {
    const ch = guild.channels.cache.get(existingEntry.channelId)
      || await guild.channels.fetch(existingEntry.channelId).catch(() => null);
    if (ch?.isTextBased?.()) {
      const msg = await ch.messages.fetch(messageId).catch(() => null);
      if (msg) return { channel: ch, message: msg };
    }
  }

  for (const ch of guild.channels.cache.values()) {
    if (!ch?.isTextBased?.()) continue;
    if (hintChannel && ch.id === hintChannel.id) continue;
    const msg = await ch.messages.fetch(messageId).catch(() => null);
    if (msg) return { channel: ch, message: msg };
  }
  return null;
}

async function addBotReactionWithFallback(targetMsg, parsedEmoji) {
  try {
    await targetMsg.react(parsedEmoji.reactTarget);
    return parsedEmoji;
  } catch (err) {
    if (parsedEmoji.isCustom && parsedEmoji.emojiName) {
      const nameLower = parsedEmoji.emojiName.toLowerCase();
      const guildEmoji = targetMsg.guild?.emojis?.cache?.find(e => e.name?.toLowerCase() === nameLower)
        || targetMsg.client?.emojis?.cache?.find(e => e.name?.toLowerCase() === nameLower);
      if (guildEmoji) {
        try {
          await targetMsg.react(guildEmoji);
          return {
            emojiKey: guildEmoji.id,
            emojiName: guildEmoji.name,
            emojiRaw: guildEmoji.toString(),
            reactTarget: guildEmoji.id,
            isCustom: true,
          };
        } catch (_) {}
      }
    }
    throw err;
  }
}

async function handleReactionRoleSlash(interaction) {
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'vouched');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'list') {
    const all = getGuildReactionRoles(gid);
    const entries = Object.entries(all);
    if (!entries.length) {
      return replyV2(
        interaction,
        v2Notice(`${sp}   No reaction roles configured yet. Use \`/reaction-role add\` to bind a role to a message.`, getEmbedColor(cfg)),
        { ephemeral: true }
      );
    }

    const lines = entries.slice(0, 15).map(([mid, data]) => {
      const jump = `https://discord.com/channels/${gid}/${data.channelId}/${mid}`;
      const binds = data.items.map(it => `${it.emojiRaw} → <@&${it.roleId}>`).join(' · ');
      return `• [Message \`${mid}\`](${jump}) in <#${data.channelId}>\n› ${binds}`;
    });

    return replyV2(
      interaction,
      v2Panel({
        title: spacedTitle(cfg, `Reaction Roles (${entries.length})`, 'roles'),
        subtitle: spacedSubtitle(cfg, interaction.guild.name),
        body: lines.join('\n\n'),
        accentColor: getEmbedColor(cfg),
      }),
      { ephemeral: true, allowedMentions: { parse: [] } }
    );
  }

  const messageId = interaction.options.getString('message_id', true).trim();
  if (!/^\d{17,20}$/.test(messageId)) {
    return replyV2(interaction, v2Notice(`${cross}   Enter a valid Discord message ID.`, COLOR_DANGER), { ephemeral: true });
  }

  if (sub === 'clear') {
    const map = getGuildReactionRoles(gid);
    if (!map[messageId]) {
      return replyV2(interaction, v2Notice(`${cross}   No reaction roles found for message \`${messageId}\`.`, COLOR_DANGER), { ephemeral: true });
    }
    delete map[messageId];
    saveGuildReactionRoles(gid, map);
    return replyV2(interaction, v2Notice(`${check}   Cleared all reaction roles on message \`${messageId}\`.`, COLOR_SUCCESS), { ephemeral: true });
  }

  if (sub === 'remove') {
    const role = interaction.options.getRole('role');
    const emojiStr = interaction.options.getString('emoji');
    const map = getGuildReactionRoles(gid);
    const entry = map[messageId];
    if (!entry) {
      return replyV2(interaction, v2Notice(`${cross}   No reaction roles found for message \`${messageId}\`.`, COLOR_DANGER), { ephemeral: true });
    }
    if (!role && !emojiStr) {
      return replyV2(interaction, v2Notice(`${cross}   Provide \`role\` or \`emoji\` to remove (or use \`/reaction-role clear\`).`, COLOR_DANGER), { ephemeral: true });
    }

    const parsedEmoji = emojiStr ? normalizeReactionEmoji(emojiStr, interaction.guild, interaction.client) : null;
    const beforeCount = entry.items.length;
    entry.items = entry.items.filter(it => {
      const roleMatch = !role || it.roleId === role.id;
      const emojiMatch = !parsedEmoji || it.emojiKey === parsedEmoji.emojiKey;
      return !(roleMatch && emojiMatch);
    });

    if (entry.items.length === beforeCount) {
      return replyV2(interaction, v2Notice(`${cross}   No matching reaction role binding found on \`${messageId}\`.`, COLOR_DANGER), { ephemeral: true });
    }

    saveGuildReactionRoles(gid, map);
    return replyV2(
      interaction,
      v2Notice(`${check}   Removed reaction role binding(s) from message \`${messageId}\`. (${entry.items.length} remaining)`, COLOR_SUCCESS),
      { ephemeral: true }
    );
  }

  if (sub === 'add') {
    await interaction.deferReply({ ephemeral: true });
    const role = interaction.options.getRole('role', true);
    if (role.id === gid || role.managed) {
      return replyV2(interaction, v2Notice(`${cross}   Choose a regular assignable role (not \`@everyone\` or an integration role).`, COLOR_DANGER), { ephemeral: true });
    }

    const hintChannel = interaction.options.getChannel('channel') || interaction.channel;
    const resolved = await resolveMessageInGuild(interaction.guild, messageId, hintChannel);
    if (!resolved) {
      return replyV2(
        interaction,
        v2Notice(`${cross}   Could not find message \`${messageId}\`. Specify \`channel\` or verify Dike can read that channel.`, COLOR_DANGER),
        { ephemeral: true }
      );
    }

    const rawEmojiInput = interaction.options.getString('emoji');
    // Default to Dike's vouched portal emoji when no emoji is passed
    const defaultVouched = getEmoji(cfg, 'vouched');
    let parsedEmoji = normalizeReactionEmoji(rawEmojiInput || defaultVouched, interaction.guild, interaction.client);
    if (!parsedEmoji) {
      return replyV2(interaction, v2Notice(`${cross}   Invalid emoji format.`, COLOR_DANGER), { ephemeral: true });
    }

    const map = getGuildReactionRoles(gid);
    const existing = map[messageId] || { channelId: resolved.channel.id, items: [] };
    existing.channelId = resolved.channel.id;

    let reactWarning = '';
    const alreadyReacted = existing.items.some(it => it.emojiKey === parsedEmoji.emojiKey);
    if (!alreadyReacted) {
      try {
        parsedEmoji = await addBotReactionWithFallback(resolved.message, parsedEmoji);
      } catch (err) {
        if (!rawEmojiInput) {
          return replyV2(
            interaction,
            v2Notice(
              `${cross}   Discord rejected reacting with Dike's portal \`vouched\` emoji (${err.message}). Upload \`dike_vouched\` as a server emoji or pass a server/Unicode emoji in \`emoji:\`.`,
              COLOR_DANGER
            ),
            { ephemeral: true }
          );
        }
        reactWarning = `\n${getEmoji(cfg, 'warn')} Note: Could not auto-react on message (${err.message}), please react with ${parsedEmoji.emojiRaw} manually or check Add Reactions perms.`;
      }
    }

    if (existing.items.some(it => it.emojiKey === parsedEmoji.emojiKey && it.roleId === role.id)) {
      return replyV2(
        interaction,
        v2Notice(`${getEmoji(cfg, 'warn')}   <@&${role.id}> is already bound to ${parsedEmoji.emojiRaw} on that message.`, COLOR_WARNING),
        { ephemeral: true, allowedMentions: { parse: [] } }
      );
    }

    existing.items.push({
      emojiKey: parsedEmoji.emojiKey,
      emojiRaw: parsedEmoji.emojiRaw,
      roleId: role.id,
    });
    map[messageId] = existing;
    saveGuildReactionRoles(gid, map);

    return replyV2(
      interaction,
      v2Notice(
        `${check}   Added reaction role ${parsedEmoji.emojiRaw} → <@&${role.id}> on [this message](${resolved.message.url})! (${existing.items.length} binding${existing.items.length === 1 ? '' : 's'} on message)${reactWarning}`,
        COLOR_SUCCESS
      ),
      { ephemeral: true, allowedMentions: { parse: [] } }
    );
  }
}

async function handleReactionRoleEvent(reaction, user, add) {
  if (!user || user.bot || !reaction?.message) return;
  if (reaction.partial) {
    const fetched = await reaction.fetch().catch(() => null);
    if (!fetched) return;
  }
  const msg = reaction.message.partial
    ? await reaction.message.fetch().catch(() => null)
    : reaction.message;
  if (!msg?.guild) return;

  const entry = getGuildReactionRoles(msg.guild.id)[msg.id];
  if (!entry?.items?.length) return;

  const incomingKey = reaction.emoji?.id
    || String(reaction.emoji?.name || '').replace(/\uFE0F/g, '');
  if (!incomingKey) return;

  const matchingRoleIds = [...new Set(
    entry.items.filter(it => it.emojiKey === incomingKey).map(it => it.roleId)
  )];
  if (!matchingRoleIds.length) return;

  const member = msg.guild.members.cache.get(user.id)
    || await msg.guild.members.fetch(user.id).catch(() => null);
  if (!member || member.user?.bot) return;

  if (add) {
    const toAdd = matchingRoleIds.filter(id => !member.roles.cache.has(id) && msg.guild.roles.cache.has(id));
    if (toAdd.length) {
      await member.roles.add(toAdd, 'Reaction role added').catch(() => {});
    }
  } else {
    const toRemove = matchingRoleIds.filter(id => member.roles.cache.has(id));
    if (toRemove.length) {
      await member.roles.remove(toRemove, 'Reaction role removed').catch(() => {});
    }
  }
}

module.exports = {
  handleReactionRoleSlash,
  handleReactionRoleEvent,
};
