'use strict';

const { ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const DB = require('../../db');
const { COMPONENTS_V2_FLAG } = require('../constants');
const { parseHexColor, formatHexColor, getEmbedColor, hasCommandAccess, isOwnerOrAdmin } = require('../utils');
const { v2Container, v2Text, v2Separator, v2Panel, v2Notice, replyV2 } = require('../v2');

const pendingTemplateForms = new Map(); // token -> { guildId, key, name, mode, presetTitle, presetColor, isEdit, expiresAt }

function getGuildTemplates(guildId) {
  return DB.getConfig(guildId)?.templates || {};
}

function normalizeTemplateKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .slice(0, 60);
}

function saveGuildTemplate(guildId, key, tpl) {
  const all = { ...getGuildTemplates(guildId) };
  if (tpl) all[key] = tpl;
  else delete all[key];
  DB.setConfigField(guildId, 'templates', all);
}

function decodeTemplateEscapes(text) {
  return String(text || '').replace(/\\n/g, '\n');
}

function buildTemplateMessagePayload(tpl, guildId, { allowPings = false, replyTo = null } = {}) {
  const cfg = DB.getConfig(guildId);
  const allowedMentions = allowPings ? { parse: ['users', 'roles'] } : { parse: [] };
  const replyOpt = replyTo && /^\d{17,20}$/.test(replyTo)
    ? { reply: { messageReference: replyTo, failIfNotExists: false } }
    : {};

  if (tpl.mode === 'embed') {
    const color = typeof tpl.color === 'number' ? tpl.color : getEmbedColor(cfg);
    const inner = [];
    if (tpl.title) {
      inner.push(v2Text(`### ${tpl.title}`));
      inner.push(v2Separator(true, 1));
    }
    inner.push(v2Text(String(tpl.content || '').slice(0, 3900)));
    return {
      components: [v2Container(inner, color)],
      flags: COMPONENTS_V2_FLAG,
      allowedMentions,
      ...replyOpt,
    };
  }

  return {
    content: String(tpl.content || '').slice(0, 2000),
    allowedMentions,
    ...replyOpt,
  };
}

function cleanupExpiredTemplateForms() {
  const now = Date.now();
  for (const [k, v] of pendingTemplateForms) {
    if (v.expiresAt <= now) pendingTemplateForms.delete(k);
  }
}

function openTemplateModal(interaction, { guildId, key, name, mode, presetTitle = '', presetContent = '', presetColor = '', isEdit = false }) {
  cleanupExpiredTemplateForms();
  const token = interaction.id;
  pendingTemplateForms.set(token, {
    guildId,
    key,
    name,
    mode,
    presetTitle,
    presetColor,
    isEdit,
    expiresAt: Date.now() + 15 * 60 * 1000,
  });

  const modal = new ModalBuilder()
    .setCustomId(`tpl:modal:${token}`)
    .setTitle(`${isEdit ? 'Edit' : 'Create'} Template — ${name}`.slice(0, 45));

  if (mode === 'embed') {
    const titleInput = new TextInputBuilder()
      .setCustomId('title')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(200)
      .setPlaceholder('Optional embed heading');
    if (presetTitle) titleInput.setValue(presetTitle);

    const contentInput = new TextInputBuilder()
      .setCustomId('content')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(3500)
      .setPlaceholder('Write or paste your pre-recorded embed message here...');
    if (presetContent) contentInput.setValue(presetContent.slice(0, 3500));

    const colorInput = new TextInputBuilder()
      .setCustomId('color')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(16)
      .setPlaceholder('#8B0000 (leave blank for /setup color)');
    if (presetColor) colorInput.setValue(presetColor);

    modal.addLabelComponents(
      new LabelBuilder().setLabel('Embed Title (optional)').setTextInputComponent(titleInput),
      new LabelBuilder().setLabel('Message Content').setTextInputComponent(contentInput),
      new LabelBuilder().setLabel('Embed Color Hex (optional)').setTextInputComponent(colorInput),
    );
  } else {
    const contentInput = new TextInputBuilder()
      .setCustomId('content')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(2000)
      .setPlaceholder('Write or paste your pre-recorded plain text message here...');
    if (presetContent) contentInput.setValue(presetContent.slice(0, 2000));

    modal.addLabelComponents(
      new LabelBuilder().setLabel('Plain Text Message').setTextInputComponent(contentInput),
    );
  }

  return interaction.showModal(modal);
}

async function handleTemplateModalSubmit(interaction) {
  if (!interaction.customId?.startsWith('tpl:modal:')) return false;
  const token = interaction.customId.slice('tpl:modal:'.length);
  const meta = pendingTemplateForms.get(token);
  if (!meta) {
    await replyV2(interaction, v2Notice('❌ This template form expired. Run `/template create` or `/template edit` again.'), { ephemeral: true });
    return true;
  }
  pendingTemplateForms.delete(token);

  const gid = meta.guildId;
  const cfg = DB.getConfig(gid);
  if (!hasCommandAccess(interaction.member, cfg, 'template')) {
    await replyV2(interaction, v2Notice('❌ You don\'t have permission to manage templates.'), { ephemeral: true });
    return true;
  }

  const content = interaction.fields.getTextInputValue('content').trim();
  if (!content) {
    await replyV2(interaction, v2Notice('❌ Message content cannot be empty.'), { ephemeral: true });
    return true;
  }

  let title = meta.presetTitle || null;
  let color = meta.presetColor ? parseHexColor(meta.presetColor) : null;
  if (meta.mode === 'embed') {
    const rawTitle = interaction.fields.fields.has('title') ? interaction.fields.getTextInputValue('title').trim() : '';
    const rawColor = interaction.fields.fields.has('color') ? interaction.fields.getTextInputValue('color').trim() : '';
    title = rawTitle || null;
    if (rawColor) {
      if (rawColor.toLowerCase() === 'reset') {
        color = null;
      } else {
        const parsed = parseHexColor(rawColor);
        if (parsed === null) {
          await replyV2(interaction, v2Notice('❌ Invalid hex color. Examples: `#8B0000`, `#FFFFFF`, or leave blank.'), { ephemeral: true });
          return true;
        }
        color = parsed;
      }
    } else if (!meta.presetColor) {
      color = null;
    }
  } else {
    title = null;
    color = null;
  }

  const existing = getGuildTemplates(gid)[meta.key];
  const tpl = {
    key: meta.key,
    name: existing?.name || meta.name,
    mode: meta.mode,
    title,
    content,
    color,
    createdBy: existing?.createdBy || interaction.user.id,
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  saveGuildTemplate(gid, meta.key, tpl);

  return replyV2(
    interaction,
    v2Notice(
      `✅ ${meta.isEdit ? 'Updated' : 'Saved'} template **${tpl.name}** (` +
      `\`${tpl.mode === 'embed' ? 'Embed' : 'Plain Text'}\`).\n` +
      `Use \`/template send name:${tpl.key}\` to post it anytime.`
    ),
    { ephemeral: true }
  );
}

function handleTemplateAutocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  if (focused?.name !== 'name' || !interaction.guild) return false;
  const q = String(focused.value || '').toLowerCase();
  const templates = getGuildTemplates(interaction.guild.id);
  const matches = Object.values(templates)
    .filter(t => t.key.includes(q) || t.name.toLowerCase().includes(q))
    .slice(0, 25)
    .map(t => ({
      name: `${t.name} (${t.mode === 'embed' ? 'Embed' : 'Plain'})`.slice(0, 100),
      value: t.key,
    }));
  interaction.respond(matches).catch(() => {});
  return true;
}

async function handleTemplateSlash(interaction) {
  const gid = interaction.guild.id;
  const cfg = DB.getConfig(gid);
  if (!hasCommandAccess(interaction.member, cfg, 'template')) {
    return replyV2(interaction, v2Notice('❌ You don\'t have permission to use `/template`.'), { ephemeral: true });
  }

  const sub = interaction.options.getSubcommand(true);

  if (sub === 'list') {
    const list = Object.values(getGuildTemplates(gid)).sort((a, b) => a.name.localeCompare(b.name));
    const body = list.length
      ? list.map(t =>
          `• **${t.name}** (\`${t.key}\`) · \`${t.mode === 'embed' ? 'Embed' : 'Plain Text'}\`` +
          (t.title ? ` · *${t.title}*` : '') +
          ` · by <@${t.createdBy}>`
        ).join('\n')
      : 'No templates saved yet. Create one with `/template create`.';
    return replyV2(interaction, v2Panel({
      title: `Saved Message Templates (${list.length})`,
      body,
      footer: 'Send any template with /template send',
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true, allowedMentions: { parse: [] } });
  }

  if (sub === 'create') {
    const rawName = interaction.options.getString('name', true).trim();
    const key = normalizeTemplateKey(rawName);
    if (!key) {
      return replyV2(interaction, v2Notice('❌ Template name cannot be empty.'), { ephemeral: true });
    }
    const existing = getGuildTemplates(gid)[key];
    if (existing) {
      return replyV2(interaction, v2Notice(`⚠️ Template **${existing.name}** (\`${key}\`) already exists. Use \`/template edit\` or pick another name.`), { ephemeral: true });
    }

    const mode = interaction.options.getString('format', true);
    const inlineMsgRaw = interaction.options.getString('message');
    const inlineMsg = inlineMsgRaw !== null ? decodeTemplateEscapes(inlineMsgRaw) : null;
    const inlineTitle = interaction.options.getString('title')?.trim() || null;
    const inlineColorRaw = interaction.options.getString('color')?.trim() || null;

    let parsedColor = null;
    if (inlineColorRaw) {
      parsedColor = parseHexColor(inlineColorRaw);
      if (parsedColor === null) {
        return replyV2(interaction, v2Notice('❌ Invalid hex color. Example: `#8B0000`.'), { ephemeral: true });
      }
    }

    if (!inlineMsg) {
      return openTemplateModal(interaction, {
        guildId: gid,
        key,
        name: rawName,
        mode,
        presetTitle: inlineTitle || '',
        presetColor: inlineColorRaw || '',
        isEdit: false,
      });
    }

    const tpl = {
      key,
      name: rawName,
      mode,
      title: mode === 'embed' ? inlineTitle : null,
      content: inlineMsg,
      color: mode === 'embed' ? parsedColor : null,
      createdBy: interaction.user.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    saveGuildTemplate(gid, key, tpl);
    return replyV2(interaction, v2Notice(
      `✅ Saved template **${tpl.name}** (\`${tpl.mode === 'embed' ? 'Embed' : 'Plain Text'}\`).\nUse \`/template send name:${tpl.key}\` to post it anytime.`
    ), { ephemeral: true });
  }

  const rawName = interaction.options.getString('name', true);
  const key = normalizeTemplateKey(rawName);
  const templates = getGuildTemplates(gid);
  const tpl = templates[key] || Object.values(templates).find(t => t.name.toLowerCase() === rawName.trim().toLowerCase());

  if (!tpl) {
    return replyV2(interaction, v2Notice(`❌ No template found matching \`${rawName}\`. Run \`/template list\` to see saved templates.`), { ephemeral: true });
  }

  if (sub === 'delete') {
    saveGuildTemplate(gid, tpl.key, null);
    return replyV2(interaction, v2Notice(`✅ Deleted template **${tpl.name}**.`), { ephemeral: true });
  }

  if (sub === 'preview') {
    const payload = buildTemplateMessagePayload(tpl, gid, { allowPings: false });
    if (tpl.mode === 'embed') {
      return replyV2(interaction, payload.components, {
        ephemeral: true,
        allowedMentions: { parse: [] },
        guildId: gid,
      });
    }
    return interaction.reply({
      content: `**Preview — ${tpl.name}** (\`Plain Text\`)\n${'─'.repeat(24)}\n${payload.content}`,
      allowedMentions: { parse: [] },
      ephemeral: true,
    }).catch(() => {});
  }

  if (sub === 'edit') {
    const newMode = interaction.options.getString('format') || tpl.mode;
    const inlineMsgRaw = interaction.options.getString('message');
    const inlineMsg = inlineMsgRaw !== null ? decodeTemplateEscapes(inlineMsgRaw) : null;
    const inlineTitle = interaction.options.getString('title');
    const inlineColorRaw = interaction.options.getString('color')?.trim();

    if (inlineMsg === null && inlineTitle === null && inlineColorRaw === undefined && !interaction.options.getString('format')) {
      return openTemplateModal(interaction, {
        guildId: gid,
        key: tpl.key,
        name: tpl.name,
        mode: newMode,
        presetTitle: tpl.title || '',
        presetContent: tpl.content || '',
        presetColor: typeof tpl.color === 'number' ? formatHexColor(tpl.color) : '',
        isEdit: true,
      });
    }

    let nextColor = tpl.color ?? null;
    if (inlineColorRaw !== undefined) {
      if (!inlineColorRaw || inlineColorRaw.toLowerCase() === 'reset') {
        nextColor = null;
      } else {
        const parsed = parseHexColor(inlineColorRaw);
        if (parsed === null) {
          return replyV2(interaction, v2Notice('❌ Invalid hex color. Use e.g. `#8B0000` or `reset`.'), { ephemeral: true });
        }
        nextColor = parsed;
      }
    }

    if (inlineMsg === null) {
      return openTemplateModal(interaction, {
        guildId: gid,
        key: tpl.key,
        name: tpl.name,
        mode: newMode,
        presetTitle: inlineTitle !== null ? (inlineTitle.trim() || '') : (tpl.title || ''),
        presetContent: tpl.content || '',
        presetColor: typeof nextColor === 'number' ? formatHexColor(nextColor) : '',
        isEdit: true,
      });
    }

    const updated = {
      ...tpl,
      mode: newMode,
      title: newMode === 'embed' ? (inlineTitle !== null ? (inlineTitle.trim() || null) : tpl.title) : null,
      content: inlineMsg,
      color: newMode === 'embed' ? nextColor : null,
      updatedAt: Date.now(),
    };
    saveGuildTemplate(gid, tpl.key, updated);
    return replyV2(interaction, v2Notice(
      `✅ Updated template **${updated.name}** (\`${updated.mode === 'embed' ? 'Embed' : 'Plain Text'}\`).`
    ), { ephemeral: true });
  }

  if (sub === 'send') {
    const ch = interaction.options.getChannel('channel') || interaction.channel;
    if (!ch?.isTextBased?.()) {
      return replyV2(interaction, v2Notice('❌ Pick a valid text channel to send the template into.'), { ephemeral: true });
    }
    const replyTo = interaction.options.getString('reply_to')?.trim() || null;
    const allowPings = (interaction.options.getBoolean('allow_pings') ?? false) && isOwnerOrAdmin(interaction.member);

    const payload = buildTemplateMessagePayload(tpl, gid, { allowPings, replyTo });
    let sendError = null;
    const sent = await ch.send(payload).catch(err => {
      sendError = err?.message || 'Missing permissions or invalid channel.';
      return null;
    });
    if (!sent) {
      return replyV2(interaction, v2Notice(`❌ Failed to send template in <#${ch.id}>: ${sendError}`), { ephemeral: true });
    }
    return replyV2(interaction, v2Notice(
      `✅ Sent template **${tpl.name}** (\`${tpl.mode === 'embed' ? 'Embed' : 'Plain Text'}\`) in <#${ch.id}>.`
    ), { ephemeral: true });
  }
}

module.exports = {
  getGuildTemplates,
  handleTemplateSlash,
  handleTemplateAutocomplete,
  handleTemplateModalSubmit,
};
