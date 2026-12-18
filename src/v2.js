'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const DB = require('../db');
const { EMOJIS, DEFAULT_EMBED_COLOR, SOFT_WHITE_COLOR, MINIMAL_EMBED_COLOR, COMPONENTS_V2_FLAG, EPHEMERAL_FLAG } = require('./constants');

function v2Text(content) {
  return { type: 10, content: String(content) };
}

function v2Separator(divider = true, spacing = 1) {
  return { type: 14, divider, spacing };
}

function v2Section(lines, accessory) {
  const texts = Array.isArray(lines) ? lines : [lines];
  return {
    type: 9,
    components: texts.map(t => (typeof t === 'string' ? v2Text(t) : t)),
    accessory,
  };
}

function v2Thumbnail(url) {
  return { type: 11, media: { url } };
}

function v2Media(url) {
  return { type: 12, items: [{ media: { url } }] };
}

function v2Container(components, accentColor = DEFAULT_EMBED_COLOR) {
  return {
    type: 17,
    accent_color: accentColor,
    components,
  };
}

function rowJson(builder) {
  return typeof builder?.toJSON === 'function' ? builder.toJSON() : builder;
}

/**
 * Mobile-friendly, cohesive Components V2 panel builder.
 */
function v2Panel({
  title = null,
  subtitle = null,
  body = null,
  sections = null,
  footer = null,
  thumbnailUrl = null,
  bannerUrl = null,
  dividerUrl = null,
  innerRows = [],
  outerRows = [],
  accentColor = DEFAULT_EMBED_COLOR,
}) {
  const inner = [];

  if (bannerUrl) {
    inner.push(v2Media(bannerUrl));
  }

  if (title || subtitle) {
    const headerLines = [
      title ? `## ${title}` : null,
      subtitle ? `> ${subtitle}` : null,
    ].filter(Boolean).join('\n');

    if (inner.length) inner.push(v2Separator(true, 1));
    if (thumbnailUrl) {
      inner.push(v2Section([headerLines], v2Thumbnail(thumbnailUrl)));
    } else {
      inner.push(v2Text(headerLines));
    }
  }

  if (body) {
    if (inner.length) inner.push(v2Separator(true, 1));
    inner.push(v2Text(body));
  }

  if (Array.isArray(sections)) {
    for (const sec of sections) {
      if (!sec) continue;
      if (inner.length) inner.push(v2Separator(true, 1));
      inner.push(typeof sec === 'string' ? v2Text(sec) : sec);
    }
  }

  if (dividerUrl) {
    inner.push(v2Media(dividerUrl));
  }

  if (footer) {
    if (inner.length && !dividerUrl) inner.push(v2Separator(true, 1));
    inner.push(v2Text(`-# ${footer}`));
  }

  if (Array.isArray(innerRows) && innerRows.length) {
    if (inner.length) inner.push(v2Separator(true, 1));
    for (const r of innerRows) {
      if (r) inner.push(rowJson(r));
    }
  }

  const top = [v2Container(inner, accentColor)];
  for (const r of outerRows || []) {
    if (r) top.push(rowJson(r));
  }
  return top;
}

function v2Notice(text, accentColor = DEFAULT_EMBED_COLOR) {
  return [v2Container([v2Text(text)], accentColor)];
}

/**
 * Clean utility Components V2 panel for Moderation replies, Appeals, & Audit Logs
 * (no decorative banners, bunnies, or loop dividers).
 */
function v2ModPanel({
  title = null,
  subtitle = null,
  body = null,
  sections = null,
  footer = null,
  imageUrl = null,
  thumbnailUrl = null,
  innerRows = [],
  outerRows = [],
  accentColor = 0x5865F2,
}) {
  const inner = [];

  if (title || subtitle) {
    const hdr = [
      title ? `### ${title}` : null,
      subtitle ? `-# ${subtitle}` : null,
    ].filter(Boolean).join('\n');
    if (thumbnailUrl) inner.push(v2Section([hdr], v2Thumbnail(thumbnailUrl)));
    else inner.push(v2Text(hdr));
  }

  if (body) {
    if (inner.length) inner.push(v2Separator(true, 1));
    inner.push(v2Text(body));
  }

  if (Array.isArray(sections)) {
    for (const sec of sections) {
      if (!sec) continue;
      if (inner.length) inner.push(v2Separator(true, 1));
      inner.push(typeof sec === 'string' ? v2Text(sec) : sec);
    }
  }

  if (imageUrl) {
    inner.push(v2Media(imageUrl));
  }

  if (footer) {
    if (inner.length) inner.push(v2Separator(true, 1));
    inner.push(v2Text(`-# ${footer}`));
  }

  if (Array.isArray(innerRows) && innerRows.length) {
    if (inner.length) inner.push(v2Separator(true, 1));
    for (const r of innerRows) if (r) inner.push(rowJson(r));
  }

  const top = [v2Container(inner, accentColor)];
  for (const r of outerRows || []) if (r) top.push(rowJson(r));
  return top;
}

function resolveGuildColor(guildId) {
  if (!guildId) return DEFAULT_EMBED_COLOR;
  const cfg = DB.getConfig(guildId);
  if (typeof cfg?.embed_color === 'number') return cfg.embed_color;
  if (cfg?.embed_style === 'minimal') return MINIMAL_EMBED_COLOR;
  return cfg?.embed_style === 'softwhite' ? SOFT_WHITE_COLOR : DEFAULT_EMBED_COLOR;
}

function emojiForCfg(cfg, key) {
  return cfg?.emojis?.[key] || EMOJIS[key] || '';
}

function replaceMinimalStatusEmojis(str, cfg) {
  const ok = emojiForCfg(cfg, 'checkBlk');
  const no = emojiForCfg(cfg, 'cross');
  const warn = emojiForCfg(cfg, 'warn');
  const lock = emojiForCfg(cfg, 'lock');
  const unlock = emojiForCfg(cfg, 'unlock');
  const mail = emojiForCfg(cfg, 'mail');
  const sp = emojiForCfg(cfg, 'sparkle');
  return str
    .replace(/✅\s*/g, ok ? `${ok}   ` : '')
    .replace(/❌\s*/g, no ? `${no}   ` : '')
    .replace(/⚠️?\s*/g, warn ? `${warn}   ` : '')
    .replace(/🚫\s*/g, no ? `${no}   ` : '')
    .replace(/🔒\s*/g, lock ? `${lock}   ` : '')
    .replace(/🔓\s*/g, unlock ? `${unlock}   ` : '')
    .replace(/📬\s*/g, mail ? `${mail}   ` : '')
    .replace(/(?:🛑|⏳|⌛|🗓️?|🧪|ℹ️?|🎉|🚀|🔍)\s*/g, sp ? `${sp}   ` : '');
}

function stripButtonEmojiUnicode(label) {
  return String(label || '')
    .replace(/^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}▶⏹⏭⏮🔄✖🔒🔓]+\s*/gu, '')
    .trim() || String(label || '');
}

function formatMinimalTextBlock(rawText, cfg = null) {
  const s = String(rawText ?? '');
  if (s === '\u200b') return s;

  const lines = s.split('\n');
  const outLines = [];

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const prevLine = i > 0 ? lines[i - 1] : '';

    // 1. Convert "## heading" -> Zuko single-weight bold title line
    if (/^##\s+/.test(line)) {
      const rest = replaceMinimalStatusEmojis(line.replace(/^##\s+/, '').trim(), cfg);
      outLines.push(/\*\*/.test(rest) ? rest : `**${rest}**`);
      continue;
    }

    // 2. Convert "### section header" -> Zuko icon + bold section title
    if (/^###\s+/.test(line)) {
      let rest = line.replace(/^###\s+/, '').trim();
      rest = rest.replace(/\*\*\*([^*]+)\*\*\*/g, '**$1**');
      rest = rest.replace(/\s+·\s+(\*\*|\*)/g, '   $1');
      rest = replaceMinimalStatusEmojis(rest, cfg);
      outLines.push(/\*\*/.test(rest) ? rest : `**${rest}**`);
      continue;
    }

    // 3. Preserve literal Zuko reason/quote blockquotes (`**reason**\n> *...*` or quoted gift note)
    if (/^>\s+/.test(line)) {
      const prevLow = prevLine.toLowerCase();
      const isReasonOrQuote = /\*\*(?:reason|why|note|description|gift\s*tag|gift\s*note|proof)\*\*/i.test(prevLow)
        || /^>\s*[*_]?[“"]/.test(line);
      if (isReasonOrQuote) {
        outLines.push(line);
        continue;
      }
      let rest = line.replace(/^>\s+/, '').trim();
      if (rest.startsWith('-# ')) {
        outLines.push(rest);
        continue;
      }
      rest = rest.replace(/\*\*\*([^*]+)\*\*\*/g, '*$1*');
      outLines.push(`-# ${rest}`);
      continue;
    }

    // 4. Clean status emoji prefixes & sub-bullets
    line = replaceMinimalStatusEmojis(line, cfg);
    if (/^›\s+/.test(line)) {
      line = line.replace(/^›\s+/, '· ');
    }
    if (/^\s*•\s+/.test(line)) {
      line = line.replace(/^(\s*)•\s+/, '$1· ');
    }

    outLines.push(line);
  }

  return outLines
    .join('\n')
    .replace(/\s+⋮\s+/g, '  ·  ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

function cleanMinimalButtonRow(row, cfg) {
  if (!row || row.type !== 1 || !Array.isArray(row.components)) return row;
  return {
    ...row,
    components: row.components.map(btn => {
      if (!btn || btn.type !== 2) return btn;
      let nextLabel = btn.label ? stripButtonEmojiUnicode(btn.label) : btn.label;
      // Preserve arrow symbols when label ONLY had arrows like ◀ / ▶
      if (!nextLabel && btn.label) nextLabel = btn.label;
      if (/^[◀▶]$/.test(String(btn.label || '').trim())) {
        nextLabel = btn.label === '◀' ? '‹ prev' : 'next ›';
      }
      return { ...btn, label: nextLabel };
    }),
  };
}

function transformMinimalInner(items, cfg) {
  if (!Array.isArray(items)) return items;
  const out = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    if (!item || typeof item !== 'object') continue;

    if (item.type === 14) {
      // Selective separator rule: keep thin divider line ONLY where structurally meaningful:
      // directly after header OR right above an ActionRow button bar; otherwise airy spacing (divider: false)
      const prev = out[out.length - 1];
      const next = items[idx + 1];
      const isRightAboveButtons = next?.type === 1;
      const isFooterGap = typeof next?.content === 'string' && next.content.trim().startsWith('-#');
      const keepVisibleDivider = Boolean(item.divider) && (isRightAboveButtons || (idx <= 2 && !isFooterGap && items.length >= 4));
      if (prev?.type === 14) continue;
      out.push({ ...item, divider: keepVisibleDivider, spacing: item.spacing ?? 1 });
      continue;
    }

    if (item.type === 10) {
      const formatted = formatMinimalTextBlock(item.content, cfg);
      if (!formatted) continue;
      out.push({ ...item, content: formatted });
      continue;
    }

    if (item.type === 9) {
      const nextComps = (item.components || []).map(sub => {
        if (sub?.type === 10) {
          const formatted = formatMinimalTextBlock(sub.content, cfg);
          return { ...sub, content: formatted || '\u200b' };
        }
        return sub;
      });
      out.push({ ...item, components: nextComps });
      continue;
    }

    if (item.type === 1) {
      out.push(cleanMinimalButtonRow(item, cfg));
      continue;
    }

    out.push(item);
  }

  const cleaned = [];
  for (const item of out) {
    if (item.type === 14) {
      if (!cleaned.length || cleaned[cleaned.length - 1].type === 14) continue;
    }
    cleaned.push(item);
  }
  while (cleaned.length && cleaned[cleaned.length - 1].type === 14) cleaned.pop();
  return cleaned;
}

function themeV2(components, guildId, { preserveColors = false } = {}) {
  if (!Array.isArray(components) || !guildId) return components;
  const cfg = DB.getConfig(guildId);
  const color = resolveGuildColor(guildId);
  const isMinimal = cfg?.embed_style === 'minimal';

  if (!isMinimal) {
    return components.map(c => (c && c.type === 17 && (c.accent_color === DEFAULT_EMBED_COLOR || c.accent_color === SOFT_WHITE_COLOR || c.accent_color === MINIMAL_EMBED_COLOR))
      ? { ...c, accent_color: color }
      : c
    );
  }

  return components.map(c => {
    if (!c || typeof c !== 'object') return c;
    if (c.type === 17) {
      return {
        ...c,
        accent_color: preserveColors && typeof c.accent_color === 'number' ? c.accent_color : color,
        components: transformMinimalInner(c.components, cfg),
      };
    }
    if (c.type === 10) {
      const formatted = formatMinimalTextBlock(c.content, cfg);
      return formatted ? { ...c, content: formatted } : c;
    }
    if (c.type === 1) {
      return cleanMinimalButtonRow(c, cfg);
    }
    return c;
  });
}

function applyGuildColor(components, guildId) {
  return themeV2(components, guildId);
}

function v2Payload(components, { ephemeral = false, allowedMentions = undefined, guildId = null, preserveColors = false } = {}) {
  const themed = guildId ? themeV2(components, guildId, { preserveColors }) : components;
  const payload = {
    components: themed,
    flags: ephemeral ? (COMPONENTS_V2_FLAG | EPHEMERAL_FLAG) : COMPONENTS_V2_FLAG,
  };
  if (allowedMentions !== undefined) payload.allowedMentions = allowedMentions;
  return payload;
}

async function sendV2(target, components, opts = {}) {
  const guildId = opts.guildId || target?.guild?.id || null;
  return target.send(v2Payload(components, { ...opts, guildId })).catch(() => null);
}

async function replyV2(interactionOrMsg, components, opts = {}) {
  const guildId = opts.guildId || interactionOrMsg?.guild?.id || null;
  if (typeof interactionOrMsg.replied === 'boolean' || typeof interactionOrMsg.deferred === 'boolean') {
    const payload = v2Payload(components, { ...opts, guildId });
    if (interactionOrMsg.deferred || interactionOrMsg.replied) {
      return interactionOrMsg.editReply(payload).catch(() => null);
    }
    if (opts.fetchReply) payload.fetchReply = true;
    return interactionOrMsg.reply(payload).catch(() => null);
  }
  return interactionOrMsg.reply(v2Payload(components, { ...opts, guildId })).catch(() => null);
}

module.exports = {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  v2Text,
  v2Separator,
  v2Section,
  v2Thumbnail,
  v2Media,
  v2Container,
  v2Panel,
  v2ModPanel,
  v2Notice,
  themeV2,
  applyGuildColor,
  v2Payload,
  sendV2,
  replyV2,
};
