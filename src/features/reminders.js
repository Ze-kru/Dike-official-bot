'use strict';

const https = require('https');
const { ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_DANGER, COLOR_WARNING, COMPONENTS_V2_FLAG } = require('../constants');
const {
  isOwner, parseHexColor, getEmoji, getStyleEmoji, getEmbedColor, parseEmojiObject, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const { ButtonBuilder, ButtonStyle, v2Container, v2Text, v2Separator, v2Section, v2Notice, v2Payload, replyV2 } = require('../v2');

const REMINDER_TYPES = {
  owo:        { key: 'owo',        label: 'OwO',         defaultDelaySec: 10,  emojiKey: 'yey' },
  huntbattle: { key: 'huntbattle', label: 'Hunt/Battle', defaultDelaySec: 15,  emojiKey: 'sword' },
  pray:       { key: 'pray',       label: 'Pray',        defaultDelaySec: 300, emojiKey: 'pcevent' },
};

// Active cooldown timers: `${guildId}:${type}` -> timeout handle
const activeReminderTimers = new Map();

function getOwnerRemindersConfig(guildId) {
  const raw = DB.getConfig(guildId)?.owner_reminders || {};
  const out = {};
  for (const [type, meta] of Object.entries(REMINDER_TYPES)) {
    const ov = raw[type] || (type === 'huntbattle' ? (raw.hunt || raw.battle) : null) || {};
    out[type] = {
      enabled: Boolean(ov.enabled),
      delay_sec: typeof ov.delay_sec === 'number' && ov.delay_sec >= 1 ? ov.delay_sec : meta.defaultDelaySec,
      auto_delete_sec: typeof ov.auto_delete_sec === 'number' && ov.auto_delete_sec >= 0 ? ov.auto_delete_sec : 0,
      custom_json: ov.custom_json || null,
    };
  }
  return out;
}

function saveOwnerReminderTypeConfig(guildId, type, patch) {
  const cur = { ...(DB.getConfig(guildId)?.owner_reminders || {}) };
  const defaults = getOwnerRemindersConfig(guildId)[type];
  cur[type] = { ...defaults, ...patch };
  DB.setConfigField(guildId, 'owner_reminders', cur);
  return getOwnerRemindersConfig(guildId);
}

function downloadAttachmentText(url, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Attachment download failed (HTTP ${res.statusCode}).`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          req.destroy(new Error('JSON attachment exceeds 256 KB limit.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('Attachment download timed out.')));
  });
}

function stripUnsupportedFields(node) {
  if (Array.isArray(node)) return node.map(stripUnsupportedFields);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'flow' || k === '_key') continue; // Strip Discohook-internal keys
    out[k] = stripUnsupportedFields(v);
  }
  return out;
}

function normalizeClassicEmbed(rawEmbed, fallbackColor) {
  if (!rawEmbed || typeof rawEmbed !== 'object') return null;
  const embed = stripUnsupportedFields({ ...rawEmbed });
  if (typeof embed.color === 'string') {
    const parsed = parseHexColor(embed.color);
    embed.color = parsed !== null ? parsed : fallbackColor;
  } else if (typeof embed.color !== 'number') {
    embed.color = fallbackColor;
  }
  if (typeof embed.description === 'string' && embed.description.trim() === '') delete embed.description;
  if (Array.isArray(embed.description)) embed.description = embed.description.join('\n');
  if (!embed.title && !embed.description && !embed.image?.url && !embed.thumbnail?.url && !embed.fields?.length) {
    return null;
  }
  return embed;
}

function parseAndSanitizeReminderJson(rawText, guildId) {
  let parsed;
  try {
    parsed = JSON.parse(String(rawText || '').trim());
  } catch (err) {
    return { ok: false, error: `Invalid JSON syntax: ${err.message}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'JSON root must be an object (Discohook/Components V2 or Discord embed JSON).' };
  }

  const cfg = DB.getConfig(guildId);
  const fallbackColor = getEmbedColor(cfg);
  const webhookUsername = typeof parsed.username === 'string' && parsed.username.trim()
    ? parsed.username.trim().slice(0, 80)
    : null;
  const webhookAvatarUrl = typeof parsed.avatar_url === 'string' && /^https?:\/\//i.test(parsed.avatar_url.trim())
    ? parsed.avatar_url.trim()
    : null;

  // Case 1: Components V2 JSON
  const isV2 = Array.isArray(parsed.components)
    && (((Number(parsed.flags) || 0) & COMPONENTS_V2_FLAG) === COMPONENTS_V2_FLAG
        || parsed.components.some(c => c && (c.type === 17 || c.type === 10 || c.type === 9)));

  if (isV2) {
    const cleanComps = stripUnsupportedFields(parsed.components);
    if (!cleanComps.length) return { ok: false, error: 'V2 JSON `components` array cannot be empty.' };
    return {
      ok: true,
      spec: {
        mode: 'v2',
        components: cleanComps,
        ...(webhookUsername ? { username: webhookUsername } : {}),
        ...(webhookAvatarUrl ? { avatar_url: webhookAvatarUrl } : {}),
      },
    };
  }

  // Case 2: Bare single embed object
  if (!parsed.content && !parsed.embeds && (parsed.title || parsed.description || parsed.fields || parsed.image || parsed.thumbnail)) {
    const embed = normalizeClassicEmbed(parsed, fallbackColor);
    if (!embed) return { ok: false, error: 'Embed JSON has no displayable title, description, fields, or image.' };
    return {
      ok: true,
      spec: {
        mode: 'classic',
        content: null,
        embeds: [embed],
        ...(webhookUsername ? { username: webhookUsername } : {}),
        ...(webhookAvatarUrl ? { avatar_url: webhookAvatarUrl } : {}),
      },
    };
  }

  // Case 3: Standard Discord message JSON ({ content, embeds })
  const content = typeof parsed.content === 'string' && parsed.content.trim()
    ? parsed.content.slice(0, 2000)
    : null;
  const embeds = Array.isArray(parsed.embeds)
    ? parsed.embeds.map(e => normalizeClassicEmbed(e, fallbackColor)).filter(Boolean).slice(0, 5)
    : [];

  if (!content && !embeds.length) {
    return { ok: false, error: 'JSON must contain `content`, `embeds`, or Components V2 `components`.' };
  }

  return {
    ok: true,
    spec: {
      mode: 'classic',
      content,
      embeds,
      ...(webhookUsername ? { username: webhookUsername } : {}),
      ...(webhookAvatarUrl ? { avatar_url: webhookAvatarUrl } : {}),
    },
  };
}

function applyPlaceholders(value, ctx) {
  if (typeof value === 'string') {
    return value
      .replace(/\{user\}/gi, `<@${ctx.userId}>`)
      .replace(/\{username\}/gi, ctx.username)
      .replace(/\{type\}/gi, ctx.label)
      .replace(/\{channel\}/gi, `<#${ctx.channelId}>`);
  }
  if (Array.isArray(value)) return value.map(item => applyPlaceholders(item, ctx));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = applyPlaceholders(v, ctx);
    return out;
  }
  return value;
}

function buildReminderSendPayload(guild, user, channel, type) {
  const cfg = DB.getConfig(guild.id);
  const remCfg = getOwnerRemindersConfig(guild.id)[type];
  const meta = REMINDER_TYPES[type];
  const ctx = {
    userId: user.id,
    username: user.username,
    label: meta.label,
    channelId: channel.id,
  };

  if (remCfg?.custom_json) {
    if (remCfg.custom_json.mode === 'v2') {
      return {
        components: applyPlaceholders(remCfg.custom_json.components, ctx),
        flags: COMPONENTS_V2_FLAG,
        allowedMentions: { users: [user.id] },
      };
    }
    const payload = { allowedMentions: { users: [user.id] } };
    if (remCfg.custom_json.content) payload.content = applyPlaceholders(remCfg.custom_json.content, ctx);
    if (remCfg.custom_json.embeds?.length) payload.embeds = applyPlaceholders(remCfg.custom_json.embeds, ctx);
    return payload;
  }

  const icon = getEmoji(cfg, meta.emojiKey);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  return v2Payload(v2Notice(
    `${icon}   <@${user.id}> **${meta.label}** cooldown is ready! ${sp}`,
    getEmbedColor(cfg)
  ), { allowedMentions: { users: [user.id] }, guildId: guild.id });
}

function triggerOwnerReminder(client, message, type) {
  if (!message?.guild || !message.author?.id || !isOwner(message.author.id)) return false;
  if (!REMINDER_TYPES[type]) return false;

  const guildId = message.guild.id;
  const remCfg = getOwnerRemindersConfig(guildId)[type];
  if (!remCfg?.enabled) return false;

  const key = `${guildId}:${type}`;
  if (activeReminderTimers.has(key)) return false;

  const delayMs = Math.max(1000, remCfg.delay_sec * 1000);
  const autoDeleteMs = remCfg.auto_delete_sec > 0 ? remCfg.auto_delete_sec * 1000 : 0;
  const channelId = message.channel.id;
  const triggerMsgId = message.id;
  const authorUser = message.author;

  const timer = setTimeout(async () => {
    activeReminderTimers.delete(key);
    const liveGuild = client?.guilds?.cache?.get(guildId) || message.guild;
    const ch = liveGuild?.channels?.cache?.get(channelId)
      || await liveGuild?.channels?.fetch(channelId).catch(() => null);
    if (!ch?.isTextBased?.()) return;

    const latestCfg = getOwnerRemindersConfig(guildId)[type];
    if (!latestCfg?.enabled) return;

    const payload = buildReminderSendPayload(liveGuild, authorUser, ch, type);
    payload.reply = { messageReference: triggerMsgId, failIfNotExists: false };
    payload.allowedMentions = { ...(payload.allowedMentions || {}), users: [authorUser.id], repliedUser: true };

    const sent = await ch.send(payload).catch(() => null);
    if (sent && autoDeleteMs > 0) {
      setTimeout(() => { sent.delete().catch(() => {}); }, autoDeleteMs).unref?.();
    }
  }, delayMs);

  timer.unref?.();
  activeReminderTimers.set(key, timer);
  return true;
}

function clearOwnerReminderTimer(guildId, type = null) {
  for (const key of [...activeReminderTimers.keys()]) {
    if (type ? key === `${guildId}:${type}` : key.startsWith(`${guildId}:`)) {
      clearTimeout(activeReminderTimers.get(key));
      activeReminderTimers.delete(key);
    }
  }
}

async function showReminderJsonModal(interaction, type) {
  const meta = REMINDER_TYPES[type];
  if (!meta) return;

  const currentJson = getOwnerRemindersConfig(interaction.guild.id)[type]?.custom_json;
  const existingStr = currentJson
    ? JSON.stringify(currentJson.mode === 'v2'
        ? { flags: COMPONENTS_V2_FLAG, components: currentJson.components }
        : { ...(currentJson.content ? { content: currentJson.content } : {}), ...(currentJson.embeds?.length ? { embeds: currentJson.embeds } : {}) }
      )
    : '';

  const modal = new ModalBuilder()
    .setCustomId(`rem:modal:${type}`)
    .setTitle(`Custom ${meta.label} Reminder JSON`);

  const jsonInput = new TextInputBuilder()
    .setCustomId('json_payload')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(4000)
    .setPlaceholder('{"content":"{user}","embeds":[{"title":"OwO Ready!","description":"Run owo now!","color":"#8B0000"}]}');
  if (existingStr && existingStr.length <= 4000) {
    jsonInput.setValue(existingStr);
  }

  modal.addLabelComponents(
    new LabelBuilder()
      .setLabel('Paste Embed / V2 JSON (placeholders: {user}, {type})')
      .setTextInputComponent(jsonInput)
  );

  return interaction.showModal(modal);
}

async function handleReminderModalSubmit(interaction) {
  if (!interaction.customId?.startsWith('rem:modal:')) return false;
  if (!isOwner(interaction.user.id)) {
    await replyV2(interaction, v2Notice('❌ Experimental reminders are restricted to the Bot Owner.', COLOR_DANGER), { ephemeral: true });
    return true;
  }

  const type = interaction.customId.slice('rem:modal:'.length);
  if (!REMINDER_TYPES[type]) {
    await replyV2(interaction, v2Notice('❌ Unknown reminder type.', COLOR_DANGER), { ephemeral: true });
    return true;
  }

  const rawJson = interaction.fields.getTextInputValue('json_payload');
  const parsed = parseAndSanitizeReminderJson(rawJson, interaction.guild.id);
  if (!parsed.ok) {
    await replyV2(interaction, v2Notice(`❌ ${parsed.error}`, COLOR_DANGER), { ephemeral: true });
    return true;
  }

  saveOwnerReminderTypeConfig(interaction.guild.id, type, {
    custom_json: parsed.spec,
    enabled: true,
  });

  const meta = REMINDER_TYPES[type];
  await replyV2(
    interaction,
    v2Notice(`✅ Saved custom **${parsed.spec.mode.toUpperCase()}** JSON for your **${meta.label}** reminder and enabled it! Use \`/reminder test\` to preview.`, COLOR_SUCCESS),
    { ephemeral: true, guildId: interaction.guild.id }
  );
  return true;
}

function buildReminderStatusPanel(guild, cfg = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const rem = getOwnerRemindersConfig(guild.id);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  const inner = [
    v2Text(
      `## ${spacedTitle(cfg, 'Owner Reminders', 'bell')}\n` +
      `> ${spacedSubtitle(cfg, 'Toggle OwO (10s) · Hunt/Battle (15s) · Pray (5m)')}`
    ),
    v2Separator(true, 1),
  ];

  for (const [key, meta] of Object.entries(REMINDER_TYPES)) {
    const r = rem[key];
    const icon = getEmoji(cfg, meta.emojiKey);
    const delayLabel = r.delay_sec >= 60 && r.delay_sec % 60 === 0
      ? `${r.delay_sec / 60}m (${r.delay_sec}s)`
      : `${r.delay_sec}s`;
    const modeLabel = r.custom_json ? `Custom \`${r.custom_json.mode.toUpperCase()}\`` : 'Default';
    const delLabel = r.auto_delete_sec > 0 ? ` · Auto-del ${r.auto_delete_sec}s` : '';
    const line = `${icon}   **${meta.label}** ⋮ **${delayLabel}** · ${modeLabel}${delLabel}`;

    const btn = new ButtonBuilder()
      .setCustomId(`rem:toggle:${guild.id}:${key}`)
      .setLabel(r.enabled ? 'On' : 'Off')
      .setStyle(r.enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
    const emojiObj = parseEmojiObject(icon);
    if (emojiObj) {
      try { btn.setEmoji(emojiObj); } catch (_) {}
    }
    inner.push(v2Section([line], btn.toJSON()));
  }

  inner.push(
    v2Separator(true, 1),
    v2Text(
      `${sp}   **Placeholders** ⋮ \`{user}\` · \`{username}\` · \`{type}\` · \`{channel}\`\n` +
      `${loopDivider(cfg)}\n` +
      `-# Use /reminder set-json for custom embeds · /reminder config for delay & auto-delete`
    )
  );

  return [v2Container(inner, getEmbedColor(cfg))];
}

async function handleReminderToggleButton(interaction) {
  if (!interaction.isButton() || !interaction.customId?.startsWith('rem:toggle:')) return false;
  if (!isOwner(interaction.user.id)) {
    await replyV2(interaction, v2Notice('❌ Experimental reminders are restricted strictly to the Bot Owner.', COLOR_DANGER), { ephemeral: true });
    return true;
  }

  const [, , guildId, type] = interaction.customId.split(':');
  if (!interaction.guild || interaction.guild.id !== guildId || !REMINDER_TYPES[type]) return true;

  const cur = getOwnerRemindersConfig(guildId)[type];
  const nextEnabled = !cur.enabled;
  saveOwnerReminderTypeConfig(guildId, type, { enabled: nextEnabled });
  if (!nextEnabled) clearOwnerReminderTimer(guildId, type);

  await interaction.update(v2Payload(buildReminderStatusPanel(interaction.guild), {
    allowedMentions: { parse: [] },
    guildId,
  })).catch(() => {});
  return true;
}

module.exports = {
  REMINDER_TYPES,
  getOwnerRemindersConfig,
  saveOwnerReminderTypeConfig,
  downloadAttachmentText,
  parseAndSanitizeReminderJson,
  buildReminderSendPayload,
  triggerOwnerReminder,
  clearOwnerReminderTimer,
  showReminderJsonModal,
  handleReminderModalSubmit,
  handleReminderToggleButton,
  buildReminderStatusPanel,
};
