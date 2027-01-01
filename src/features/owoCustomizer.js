'use strict';

const https = require('https');
const { ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, Routes } = require('discord.js');
const DB = require('../../db');
const {
  OWNER_ID, OWO_BOT_ID, COLOR_SUCCESS, COLOR_DANGER, COLOR_MUTED, COMPONENTS_V2_FLAG,
} = require('../constants');
const {
  isOwner, getEmoji, getStyleEmoji, getEmbedColor,
  spacedTitle, spacedSubtitle, loopDivider, stripMarkdownEmphasis,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, replyV2,
} = require('../v2');
const { downloadAttachmentText, parseAndSanitizeReminderJson } = require('./reminders');

const HUNT_TRIGGER_TTL_MS = 20_000;
const BATTLE_TRIGGER_TTL_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 4_000;
const MAX_PORTAL_EMOJIS = 1990;
const SYNC_UPLOAD_CONCURRENCY = 4;
const SYNC_PREFIX = 'owosync_';
const CUSTOM_EMOJI_RE = /<(a?):([a-zA-Z0-9_]+):(\d{17,20})>/g;

const VARIANT_META = {
  hunt_with_gems: { field: 'hunt_with_gems_json', label: 'Hunt (With Gems)',    toggleField: 'hunt_enabled' },
  hunt_no_gems:   { field: 'hunt_no_gems_json',   label: 'Hunt (No Gems)',      toggleField: 'hunt_enabled' },
  battle:         { field: 'battle_json',         label: 'Battle (Default)',    toggleField: 'battle_enabled' },
  battle_win:     { field: 'battle_win_json',     label: 'Battle (Win)',        toggleField: 'battle_enabled' },
  battle_loss:    { field: 'battle_loss_json',    label: 'Battle (Loss)',       toggleField: 'battle_enabled' },
  battle_tie:     { field: 'battle_tie_json',     label: 'Battle (Tie)',        toggleField: 'battle_enabled' },
};

// channelId -> Array<{ guildId, channelId, userId, messageId, displayName, aliases, requestedAt, consumed, owoMessageId }>
const pendingOwnerHunts = new Map();
const pendingOwnerBattles = new Map();
const processingBattleIds = new Set();
// owoEmojiId -> Promise<string>
const inFlightEmojiSyncs = new Map();
// appId -> { fetchedAt, byId: Map<string, object>, byName: Map<string, object>, totalCount: number }
const portalInventoryCache = new Map();
// parentChannelId -> { id, token }
const channelWebhookCache = new Map();

function getOwnerOwoConfig(guildId) {
  const cfg = DB.getConfig(guildId);
  const legacy = cfg?.owner_hunt_custom || {};
  const raw = cfg?.owner_owo_custom || {};
  return {
    hunt_enabled: raw.hunt_enabled !== undefined ? Boolean(raw.hunt_enabled) : Boolean(legacy.enabled),
    battle_enabled: Boolean(raw.battle_enabled),
    delete_owo: raw.delete_owo !== undefined ? raw.delete_owo !== false : legacy.delete_owo !== false,
    auto_sync_emojis: raw.auto_sync_emojis !== undefined ? raw.auto_sync_emojis !== false : legacy.auto_sync_emojis !== false,
    reply_to_user: raw.reply_to_user !== undefined ? raw.reply_to_user !== false : legacy.reply_to_user !== false,
    auto_delete_sec: typeof raw.auto_delete_sec === 'number' && raw.auto_delete_sec >= 0
      ? raw.auto_delete_sec
      : (typeof legacy.auto_delete_sec === 'number' && legacy.auto_delete_sec >= 0 ? legacy.auto_delete_sec : 0),
    hunt_with_gems_json: raw.hunt_with_gems_json ?? legacy.with_gems_json ?? null,
    hunt_no_gems_json: raw.hunt_no_gems_json ?? legacy.no_gems_json ?? null,
    battle_json: raw.battle_json || null,
    battle_win_json: raw.battle_win_json || null,
    battle_loss_json: raw.battle_loss_json || null,
    battle_tie_json: raw.battle_tie_json || null,
    gifs: Array.isArray(raw.gifs) ? raw.gifs : (Array.isArray(legacy.gifs) ? legacy.gifs : []),
  };
}

function saveOwnerOwoConfig(guildId, patch) {
  const cur = getOwnerOwoConfig(guildId);
  const next = { ...cur, ...patch };
  DB.setConfigField(guildId, 'owner_owo_custom', next);
  return next;
}

function normName(raw) {
  return stripMarkdownEmphasis(String(raw || '').normalize('NFKC').replace(/\\([\\*_~`|>.#-])/g, '$1'))
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g, '')
    .replace(/^@+/, '')
    .trim()
    .toLowerCase();
}

function buildOwnerAliases(message) {
  const set = new Set();
  for (const v of [
    message.author?.username,
    message.author?.globalName,
    message.member?.displayName,
    message.member?.nickname,
  ]) {
    const n = normName(v);
    if (n) set.add(n);
  }
  return set;
}

function pruneMapList(map, channelId, ttlMs, now = Date.now()) {
  const list = map.get(channelId);
  if (!list?.length) return [];
  const alive = list.filter(r => !r.consumed && (now - r.requestedAt) <= ttlMs);
  if (alive.length) map.set(channelId, alive);
  else map.delete(channelId);
  return alive;
}

function hasPendingBattleInChannel(channelId) {
  if (!channelId) return false;
  return pruneMapList(pendingOwnerBattles, channelId, BATTLE_TRIGGER_TTL_MS, Date.now()).length > 0;
}

function scheduleOwOFallbackCheck(client, channel, req, isBattle, delaysMs) {
  if (!client || !channel || !req || req._fallbackScheduled) return;
  req._fallbackScheduled = true;
  for (const ms of delaysMs) {
    setTimeout(async () => {
      if (req.consumed) return;
      try {
        if (req.owoMessageId) {
          const msg = await channel.messages.fetch({ message: req.owoMessageId, force: true }).catch(() => null);
          if (msg && !req.consumed) {
            if (isBattle) await handleOwOBattleCustomMessage(client, msg, true);
            else await handleOwOHuntCustomMessage(client, msg);
          }
          return;
        }
        const recent = await channel.messages.fetch({ limit: 8 }).catch(() => null);
        if (!recent || req.consumed) return;
        for (const msg of recent.values()) {
          if (msg.author?.id !== OWO_BOT_ID) continue;
          if ((msg.createdTimestamp || 0) < (req.requestedAt - 2500)) continue;
          const ok = isBattle
            ? await handleOwOBattleCustomMessage(client, msg, true)
            : await handleOwOHuntCustomMessage(client, msg);
          if (ok || req.consumed) break;
        }
      } catch (_) {}
    }, ms).unref?.();
  }
}

function recordTrigger(map, ttlMs, message, oCfg, isBattle = false) {
  const now = message.createdTimestamp || Date.now();
  const oldList = pruneMapList(map, message.channel.id, ttlMs, now);
  for (const old of oldList) old.consumed = true;

  const req = {
    guildId: message.guild.id,
    channelId: message.channel.id,
    userId: message.author.id,
    user: message.author || null,
    member: message.member || null,
    messageId: message.id,
    owoMessageId: null,
    displayName: message.member?.displayName || message.author.globalName || message.author.username || 'Owner',
    aliases: buildOwnerAliases(message),
    requestedAt: now,
    consumed: false,
    _fallbackScheduled: false,
  };
  map.set(message.channel.id, [req]);

  if (message.client) {
    if (oCfg?.auto_sync_emojis) void fetchPortalEmojiInventory(message.client, false).catch(() => {});
    void getOrCreateChannelWebhook(message.client, message.channel).catch(() => {});
    scheduleOwOFallbackCheck(
      message.client,
      message.channel,
      req,
      isBattle,
      isBattle ? [5000, 11000] : [3500]
    );
  }
  return true;
}

function recordOwnerHuntTrigger(message) {
  if (!message?.guild || !message.author?.id || !isOwner(message.author.id)) return false;
  const oCfg = getOwnerOwoConfig(message.guild.id);
  if (!oCfg.hunt_enabled) return false;
  return recordTrigger(pendingOwnerHunts, HUNT_TRIGGER_TTL_MS, message, oCfg, false);
}

function recordOwnerBattleTrigger(message) {
  if (!message?.guild || !message.author?.id || !isOwner(message.author.id)) return false;
  const oCfg = getOwnerOwoConfig(message.guild.id);
  if (!oCfg.battle_enabled) return false;
  return recordTrigger(pendingOwnerBattles, BATTLE_TRIGGER_TTL_MS, message, oCfg, true);
}

function parseOwOHuntMessage(rawContent) {
  const text = String(rawContent || '').trim();
  if (!text) return null;

  if (/are you a real human|captcha|you have been banned|macros or botting/i.test(text)) return null;
  if (/\b(?:goes into battle|won the battle|lost the battle|slow down|please wait|not enough cowoncy)\b/i.test(text)) return null;

  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length || !lines[0].includes('|')) return null;

  const first = lines[0];
  const firstPipeMatch = first.match(/\*{0,2}\|\*{0,2}/);
  if (!firstPipeMatch) return null;

  const pipeIdx = firstPipeMatch.index;
  const prefix = first.slice(0, pipeIdx).replace(/\*+$/, '').trim();
  const afterPipe = first.slice(pipeIdx + firstPipeMatch[0].length).replace(/^\*+\s*/, '').trim();

  let hasGems = false;
  let owoName = '';
  let gems = '';
  let animals = '';
  let team = '';
  let xp = '0';
  const extraLines = [];

  const gemMatch = afterPipe.match(/^(.+?),\s*(?:hunt\s+is\s+)?empowered\s+by\s+(.+)$/i);
  if (gemMatch) {
    hasGems = true;
    owoName = gemMatch[1].trim();
    const rest = gemMatch[2].trim();
    const inlineFound = rest.match(/^(.*?),?\s*\*{0,2}you\s+found\*{0,2}\s*:\s*(.+)$/i);
    if (inlineFound) {
      gems = inlineFound[1].replace(/[!\s]+$/, '').trim();
      animals = inlineFound[2].trim();
    } else {
      gems = rest.replace(/!+\s*$/, '').trim();
    }
  } else {
    const noGemFound = afterPipe.match(/^(.+?),\s*\*{0,2}you\s+found\*{0,2}\s*:\s*(.+)$/i);
    if (noGemFound) {
      owoName = noGemFound[1].trim();
      animals = noGemFound[2].trim();
    } else {
      const caughtMatch = afterPipe.match(/^(.+?)\s+spent\s+.+?\s+and\s+caught\s+(?:a\s+|an\s+)?(.+)$/i);
      if (!caughtMatch) return null;
      owoName = caughtMatch[1].trim();
      const caughtRaw = caughtMatch[2].replace(/!+\s*$/, '').trim();
      animals = caughtRaw
        .replace(/^\*{0,2}(?:common|uncommon|rare|epic|mythic(?:al)?|patreon|cpatreon|legendary|fabled|hidden|gem|bot|distorted|special)\*{0,2}\s+/i, '')
        .trim() || caughtRaw;
    }
  }

  for (let i = 1; i < lines.length; i++) {
    // OwO prefixes Line 2 & Line 3 with invisible blank emojis (`<:blank:...>`), spaces, and `**|**` or `|`
    const cleanLine = lines[i]
      .replace(/^(?:<a?:[^>]+:[^>]+>|[*_~\s\u200B-\u200F\u2060\uFEFF\u2800\u3164])*\|+\*{0,2}\s*/i, '')
      .replace(/^\*{0,2}\|+\*{0,2}\s*/, '')
      .trim();
    if (!cleanLine) continue;

    const foundLine = cleanLine.match(/(?:^|\|\*{0,2}\s*)\*{0,2}(?:you\s+)?(?:found|caught)\*{0,2}\s*:\*{0,2}\s*(.+)$/i);
    if (foundLine) {
      const cleanedAnimals = foundLine[1].replace(/^\*+\s*/, '').trim();
      animals = animals ? `${animals} ${cleanedAnimals}` : cleanedAnimals;
      continue;
    }

    const gainedLine = cleanLine.match(/^(.*?)\s+gained\s+\*{0,2}(\d[\d,]*)\s*xp\*{0,2}!?$/i);
    if (gainedLine) {
      team = gainedLine[1]
        .replace(/^.*\|\*{0,2}\s*/, '')
        .replace(/^(?:<a?:[^>]*blank[^>]*:[^>]+>|[*_~\s\u200B-\u200F\uFEFF])+/gi, '')
        .replace(/\*+$/, '')
        .trim();
      xp = gainedLine[2].replace(/,/g, '');
      continue;
    }

    extraLines.push(cleanLine);
  }

  if (!animals && !gems) return null;

  return {
    prefix,
    owoName,
    hasGems,
    gems,
    animals,
    team,
    xp,
    extra: extraLines.join('\n'),
  };
}

function parseOwOBattleMessage(message) {
  const emb = message?.embeds?.[0]?.data || message?.embeds?.[0];
  if (!emb) return null;

  const authorName = String(emb.author?.name || '').trim();
  const authorMatch = authorName.match(/^(.+?)\s+goes\s+into\s+battle!?$/i);
  if (!authorMatch) return null;

  const fields = Array.isArray(emb.fields) ? emb.fields : [];
  if (fields.length < 2) return null;

  const footerText = String(emb.footer?.text || '').trim();
  const turnMatch = footerText.match(/(you won|you lost|it['’]?s a tie|you tied)\s+in\s+(\d+)\s+turns?!?/i);
  const finished = Boolean(turnMatch);

  let outcomeKey = 'tie';
  let outcome = 'Tie';
  if (turnMatch) {
    const phrase = turnMatch[1].toLowerCase();
    if (phrase.includes('won')) {
      outcomeKey = 'win';
      outcome = 'Won';
    } else if (phrase.includes('lost')) {
      outcomeKey = 'loss';
      outcome = 'Lost';
    }
  }

  const xpMatch = footerText.match(/\+?(\d[\d,]*)\s*xp/i);
  const streakPartMatch = footerText.match(/(Streak(?:\s+ended\s+at)?\s*:?\s*\d+)/i);
  const streakNumMatch = footerText.match(/Streak(?:\s+ended\s+at)?\s*:?\s*(\d+)/i);

  return {
    owoName: authorMatch[1].trim(),
    authorName,
    avatar: emb.author?.icon_url || emb.author?.iconURL || '',
    color: typeof emb.color === 'number' ? emb.color : null,
    team1_name: String(fields[0]?.name || '').trim() || authorMatch[1].trim(),
    team1_value: String(fields[0]?.value || '').trim(),
    team2_name: String(fields[1]?.name || '').trim() || 'Enemy Team',
    team2_value: String(fields[1]?.value || '').trim(),
    result: footerText,
    finished,
    outcomeKey,
    outcome,
    turns: turnMatch ? turnMatch[2] : '0',
    xp: xpMatch ? xpMatch[1].replace(/,/g, '') : '0',
    streak: streakPartMatch ? streakPartMatch[1] : '',
    streak_num: streakNumMatch ? streakNumMatch[1] : '0',
  };
}

function downloadBufferWithContentType(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`CDN HTTP ${res.statusCode}`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > 512 * 1024) {
          req.destroy(new Error('Emoji exceeds 512 KB limit'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const ct = String(res.headers['content-type'] || 'image/png').split(';')[0].trim();
        resolve({ buffer: Buffer.concat(chunks), contentType: ct });
      });
    });
    req.on('error', reject);
    req.setTimeout(DOWNLOAD_TIMEOUT_MS, () => req.destroy(new Error('CDN download timed out')));
  });
}

async function fetchPortalEmojiInventory(client, force = false) {
  const appId = client?.application?.id || client?.user?.id;
  if (!appId) return null;

  const cached = portalInventoryCache.get(appId);
  if (!force && cached && (Date.now() - cached.fetchedAt) < 120_000) {
    return cached;
  }

  const data = await client.rest.get(Routes.applicationEmojis(appId)).catch(() => null);
  const items = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
  const byName = new Map();
  const byId = new Map();
  for (const item of items) {
    if (!item?.id || !item?.name) continue;
    byId.set(item.id, item);
    byName.set(item.name, item);
  }
  const inv = { fetchedAt: Date.now(), items, byId, byName, totalCount: items.length };
  portalInventoryCache.set(appId, inv);
  return inv;
}

// Keep names compact (<= 25 chars) so dense 3v3 Battle fields stay well under Discord's 1024-char field limit.
function makeSyncedEmojiName(origName, owoId) {
  const safeOrig = String(origName || 'emj').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 10) || 'emj';
  const suffix = String(owoId).slice(-6);
  return `${SYNC_PREFIX}${safeOrig}_${suffix}`.slice(0, 25);
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIdx < items.length) {
      const curIdx = nextIdx++;
      results[curIdx] = await fn(items[curIdx], curIdx);
    }
  }));
  return results;
}

async function postPortalEmojiWithRetry(client, appId, body) {
  try {
    return await client.rest.post(Routes.applicationEmojis(appId), { body });
  } catch (err) {
    const retryMs = Number(err?.rawError?.retry_after || err?.retryAfter || 0) * 1000;
    if ((err?.status === 429 || retryMs > 0) && retryMs > 0 && retryMs <= 5000) {
      await new Promise(r => setTimeout(r, retryMs + 100));
      return client.rest.post(Routes.applicationEmojis(appId), { body });
    }
    throw err;
  }
}

async function resolveOrSyncPortalEmoji(client, { animated, name, owoId }, allowSync = true) {
  const fallbackTag = `<${animated ? 'a' : ''}:${name}:${owoId}>`;

  // 1. Accessible directly via a shared guild? Zero overhead!
  if (client.emojis?.cache?.has(owoId)) {
    return fallbackTag;
  }

  // 2. Cached locally in DB? Zero overhead!
  const cached = DB.getHuntEmojiCache()[owoId];
  if (cached?.tag) {
    return cached.tag;
  }

  const appId = client?.application?.id || client?.user?.id;
  if (!appId) return fallbackTag;

  // 3. Already exists in Developer Portal under deterministic owosync_ name?
  const syncName = makeSyncedEmojiName(name, owoId);
  const inv = await fetchPortalEmojiInventory(client, false);
  if (inv?.byName?.has(syncName)) {
    const existing = inv.byName.get(syncName);
    const tag = `<${existing.animated ? 'a' : ''}:${existing.name}:${existing.id}>`;
    DB.setHuntEmojiCacheEntry(owoId, {
      id: existing.id,
      name: existing.name,
      animated: Boolean(existing.animated),
      tag,
      origName: name,
      syncedAt: Date.now(),
    });
    return tag;
  }

  if (!allowSync || (inv && inv.totalCount >= MAX_PORTAL_EMOJIS)) {
    return fallbackTag;
  }

  if (inFlightEmojiSyncs.has(owoId)) {
    return inFlightEmojiSyncs.get(owoId);
  }

  const task = (async () => {
    try {
      const ext = animated ? 'gif' : 'png';
      const cdnUrl = `https://cdn.discordapp.com/emojis/${owoId}.${ext}?size=128&quality=lossless`;
      const { buffer, contentType } = await downloadBufferWithContentType(cdnUrl);
      const mime = contentType.startsWith('image/') ? contentType : `image/${ext}`;
      const dataUri = `data:${mime};base64,${buffer.toString('base64')}`;

      const created = await postPortalEmojiWithRetry(client, appId, { name: syncName, image: dataUri });
      if (!created?.id) return fallbackTag;

      const tag = `<${created.animated ? 'a' : ''}:${created.name}:${created.id}>`;
      DB.setHuntEmojiCacheEntry(owoId, {
        id: created.id,
        name: created.name,
        animated: Boolean(created.animated),
        tag,
        origName: name,
        syncedAt: Date.now(),
      });

      if (portalInventoryCache.has(appId)) {
        const curInv = portalInventoryCache.get(appId);
        curInv.items.push(created);
        curInv.byId.set(created.id, created);
        curInv.byName.set(created.name, created);
        curInv.totalCount += 1;
      }

      return tag;
    } catch (err) {
      console.warn(`[OwoCustom] Emoji sync skipped for ${name}:${owoId}:`, err?.message || err);
      return fallbackTag;
    } finally {
      inFlightEmojiSyncs.delete(owoId);
    }
  })();

  inFlightEmojiSyncs.set(owoId, task);
  return task;
}

async function resolveAllEmojisInFields(client, fields, allowSync = true) {
  const unique = new Map();
  for (const val of Object.values(fields)) {
    if (typeof val !== 'string') continue;
    for (const m of val.matchAll(CUSTOM_EMOJI_RE)) {
      const owoId = m[3];
      if (!unique.has(owoId)) {
        unique.set(owoId, { animated: Boolean(m[1]), name: m[2], owoId });
      }
    }
  }

  if (!unique.size) return fields;

  const resolvedMap = new Map();
  await mapWithConcurrency([...unique.values()], SYNC_UPLOAD_CONCURRENCY, async (info) => {
    const replacement = await resolveOrSyncPortalEmoji(client, info, allowSync);
    resolvedMap.set(info.owoId, replacement);
  });

  const swapText = (str) => str.replace(CUSTOM_EMOJI_RE, (full, _a, _n, owoId) => resolvedMap.get(owoId) || full);
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = typeof v === 'string' ? swapText(v) : v;
  }
  return out;
}

async function clearAllSyncedPortalEmojis(client) {
  const appId = client?.application?.id || client?.user?.id;
  if (!appId) {
    return { ok: false, error: 'Bot application ID is not ready yet.' };
  }

  const inv = await fetchPortalEmojiInventory(client, true);
  if (!inv) {
    return { ok: false, error: 'Failed to fetch Developer Portal emojis.' };
  }

  const targets = inv.items.filter(item => String(item?.name || '').startsWith(SYNC_PREFIX));
  let deleted = 0;
  let failed = 0;

  for (let i = 0; i < targets.length; i += 5) {
    const batch = targets.slice(i, i + 5);
    await Promise.all(batch.map(async (emj) => {
      try {
        await client.rest.delete(Routes.applicationEmoji(appId, emj.id));
        deleted += 1;
      } catch (err) {
        console.warn(`[OwoCustom] Failed deleting Portal emoji ${emj.name}:${emj.id}:`, err?.message || err);
        failed += 1;
      }
    }));
    if (i + 5 < targets.length) {
      await new Promise(r => setTimeout(r, 250));
    }
  }

  const clearedCacheCount = DB.clearHuntEmojiCache();
  portalInventoryCache.delete(appId);
  const afterInv = await fetchPortalEmojiInventory(client, true);

  return {
    ok: true,
    found: targets.length,
    deleted,
    failed,
    clearedCacheCount,
    remainingPortalTotal: afterInv?.totalCount ?? Math.max(0, inv.totalCount - deleted),
  };
}

function pickRandomGif(gifs) {
  if (!Array.isArray(gifs) || !gifs.length) return '';
  return gifs[Math.floor(Math.random() * gifs.length)] || '';
}

function applyConditionalBlocks(str, tokens) {
  if (!str.includes('[?')) return str;
  let out = str;
  const re = /\[\?([a-zA-Z0-9_]+)\]((?:(?!\[\?[a-zA-Z0-9_]+\]).)*?)\[\/\1\]/gs;
  for (let pass = 0; pass < 6 && out.includes('[?'); pass++) {
    const next = out.replace(re, (_full, rawKey, inner) => {
      const k = rawKey.toLowerCase();
      const val = Object.prototype.hasOwnProperty.call(tokens, k) ? String(tokens[k] ?? '').trim() : '';
      return val ? inner : '';
    });
    if (next === out) break;
    out = next;
  }
  return out
    .split('\n')
    .filter(line => line.length > 0)
    .join('\n');
}

function applyPlaceholdersMap(value, tokens) {
  if (typeof value === 'string') {
    let out = applyConditionalBlocks(value, tokens);
    if (!out.includes('{')) return out;
    return out.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, rawKey) => {
      const k = rawKey.toLowerCase();
      return Object.prototype.hasOwnProperty.call(tokens, k) ? String(tokens[k] ?? '') : full;
    });
  }
  if (Array.isArray(value)) return value.map(item => applyPlaceholdersMap(item, tokens));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = applyPlaceholdersMap(v, tokens);
    return out;
  }
  return value;
}

function clipTextSafe(str, maxLen) {
  const s = String(str ?? '');
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen - 1);
  const nl = cut.lastIndexOf('\n');
  return (nl > maxLen * 0.5 ? cut.slice(0, nl) : cut).trimEnd() + '…';
}

function isBrokenLocalMediaUrl(url) {
  const s = String(url || '').trim();
  return !s || /^attachment:\/\//i.test(s) || /^blob:/i.test(s);
}

function sanitizeRuntimeV2Node(node) {
  if (Array.isArray(node)) {
    const out = [];
    for (const item of node) {
      const cleaned = sanitizeRuntimeV2Node(item);
      if (Array.isArray(cleaned)) out.push(...cleaned);
      else if (cleaned) out.push(cleaned);
    }
    return out;
  }
  if (!node || typeof node !== 'object') return node;

  const copy = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '_key' || k === 'flow') continue;
    copy[k] = v;
  }

  // Type 9 (Section): requires a valid accessory; unwrap inner text components if accessory media is broken/attachment://
  if (copy.type === 9) {
    const innerComps = sanitizeRuntimeV2Node(Array.isArray(copy.components) ? copy.components : []);
    const acc = copy.accessory;
    const accBroken = !acc
      || (acc.type === 11 && isBrokenLocalMediaUrl(acc.media?.url));
    if (accBroken) {
      return innerComps;
    }
    copy.components = innerComps;
    return copy;
  }

  // Type 12 (MediaGallery): drop local attachment:// or empty items
  if (copy.type === 12 && Array.isArray(copy.items)) {
    const validItems = copy.items.filter(it => it && !isBrokenLocalMediaUrl(it.media?.url));
    if (!validItems.length) return null;
    copy.items = validItems;
    return copy;
  }

  // Type 10 (TextDisplay): clamp to 4000 chars and avoid empty content
  if (copy.type === 10) {
    const txt = clipTextSafe(String(copy.content ?? ''), 4000);
    copy.content = txt.trim() ? txt : '\u200b';
    return copy;
  }

  if (Array.isArray(copy.components)) {
    copy.components = sanitizeRuntimeV2Node(copy.components);
  }
  return copy;
}

function collectEmojiTokensFromObject(value, bucket = {}) {
  if (typeof value === 'string') {
    for (const m of value.matchAll(CUSTOM_EMOJI_RE)) {
      bucket[m[3]] = m[0];
    }
    return bucket;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectEmojiTokensFromObject(item, bucket);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectEmojiTokensFromObject(v, bucket);
  }
  return bucket;
}

async function resolveSpecEmojis(client, spec, allowSync = true) {
  if (!spec) return spec;
  const rawTokens = collectEmojiTokensFromObject(spec);
  if (!Object.keys(rawTokens).length) return spec;
  const resolved = await resolveAllEmojisInFields(client, rawTokens, allowSync);
  const swap = (val) => {
    if (typeof val === 'string') {
      return val.replace(CUSTOM_EMOJI_RE, (full, _a, _n, owoId) => resolved[owoId] || full);
    }
    if (Array.isArray(val)) return val.map(swap);
    if (val && typeof val === 'object') {
      const o = {};
      for (const [k, v] of Object.entries(val)) o[k] = swap(v);
      return o;
    }
    return val;
  };
  return swap(spec);
}

function hasLocalAttachmentUrl(spec) {
  return /(?:attachment|blob):\/\//i.test(JSON.stringify(spec || {}));
}

function sanitizeSubstitutedClassicEmbed(emb, fallbackColor) {
  const e = { ...emb };
  if (typeof e.color !== 'number') e.color = fallbackColor;
  if (e.color === 16777215) e.color = 16777214; // Avoid Discord treating 0xFFFFFF as no-color/dark grey
  if (e.thumbnail && isBrokenLocalMediaUrl(e.thumbnail.url)) delete e.thumbnail;
  if (e.image && isBrokenLocalMediaUrl(e.image.url)) delete e.image;
  if (e.author) {
    if (!String(e.author.name || '').trim()) delete e.author;
    else {
      e.author = { ...e.author, name: clipTextSafe(e.author.name, 256) };
      if (isBrokenLocalMediaUrl(e.author.icon_url)) delete e.author.icon_url;
    }
  }
  if (e.title) e.title = clipTextSafe(e.title, 256);
  if (e.description) e.description = clipTextSafe(e.description, 4096);
  if (e.footer) {
    if (!String(e.footer.text || '').trim()) delete e.footer;
    else {
      e.footer = { ...e.footer, text: clipTextSafe(e.footer.text, 2048) };
      if (isBrokenLocalMediaUrl(e.footer.icon_url)) delete e.footer.icon_url;
    }
  }
  if (Array.isArray(e.fields)) {
    e.fields = e.fields
      .filter(f => f && (String(f.name || '').trim() || String(f.value || '').trim()))
      .slice(0, 25)
      .map(f => ({
        ...f,
        name: clipTextSafe(String(f.name || '').trim() || '\u200b', 256),
        value: clipTextSafe(String(f.value || '').trim() || '\u200b', 1024),
      }));
  }
  return e;
}

function renderCustomSpecPayload(spec, tokens, userId, fallbackColor) {
  const whUsername = spec.username
    ? clipTextSafe(applyPlaceholdersMap(spec.username, tokens), 80)
    : null;
  const whAvatar = spec.avatar_url
    ? String(applyPlaceholdersMap(spec.avatar_url, tokens) || '').trim()
    : null;
  const webhookMeta = (whUsername || whAvatar)
    ? {
        ...(whUsername ? { username: whUsername } : {}),
        ...(whAvatar && /^https?:\/\//i.test(whAvatar) ? { avatar_url: whAvatar } : {}),
      }
    : null;

  if (spec.mode === 'v2') {
    const substituted = applyPlaceholdersMap(spec.components, tokens);
    return {
      components: sanitizeRuntimeV2Node(substituted),
      flags: COMPONENTS_V2_FLAG,
      allowedMentions: { users: [userId], repliedUser: false },
      ...(webhookMeta ? { _webhook: webhookMeta } : {}),
    };
  }
  const payload = {
    allowedMentions: { users: [userId], repliedUser: false },
    ...(webhookMeta ? { _webhook: webhookMeta } : {}),
  };
  if (spec.content) payload.content = clipTextSafe(applyPlaceholdersMap(spec.content, tokens), 2000);
  if (spec.embeds?.length) {
    payload.embeds = applyPlaceholdersMap(spec.embeds, tokens)
      .map(e => sanitizeSubstitutedClassicEmbed(e, fallbackColor));
  }
  return payload;
}

async function getOrCreateChannelWebhook(client, targetChannel) {
  const isThread = typeof targetChannel.isThread === 'function' && targetChannel.isThread();
  const baseChannel = isThread ? targetChannel.parent : targetChannel;
  if (!baseChannel || typeof baseChannel.fetchWebhooks !== 'function') return null;

  const cached = channelWebhookCache.get(baseChannel.id);
  if (cached?.id && cached?.token) {
    return { ...cached, threadId: isThread ? targetChannel.id : null, baseChannelId: baseChannel.id };
  }

  const hooks = await baseChannel.fetchWebhooks().catch(() => null);
  let hook = hooks?.find(w => w.owner?.id === client.user?.id && w.token)
    || hooks?.find(w => w.name === 'Dike Customizer' && w.token);

  if (!hook && typeof baseChannel.createWebhook === 'function') {
    hook = await baseChannel.createWebhook({ name: 'Dike Customizer' }).catch(() => null);
  }
  if (!hook?.id || !hook?.token) return null;

  channelWebhookCache.set(baseChannel.id, { id: hook.id, token: hook.token });
  return { id: hook.id, token: hook.token, threadId: isThread ? targetChannel.id : null, baseChannelId: baseChannel.id };
}

async function sendCustomPayload(client, channel, payload, replyMsgId = null) {
  const { _webhook, ...rest } = payload;

  if (_webhook) {
    const wh = await getOrCreateChannelWebhook(client, channel);
    if (wh) {
      const isV2 = ((Number(rest.flags) || 0) & COMPONENTS_V2_FLAG) === COMPONENTS_V2_FLAG;
      const query = new URLSearchParams({ wait: 'true' });
      if (isV2) query.set('with_components', 'true');
      if (wh.threadId) query.set('thread_id', wh.threadId);

      const body = {
        ...rest,
        allowed_mentions: { parse: [] },
        ...(_webhook.username ? { username: _webhook.username } : {}),
        ...(_webhook.avatar_url ? { avatar_url: _webhook.avatar_url } : {}),
      };
      delete body.allowedMentions;
      delete body.reply;

      try {
        const sentRaw = await client.rest.post(Routes.webhook(wh.id, wh.token), { query, body });
        if (sentRaw?.id) {
          return {
            id: sentRaw.id,
            delete: () => client.rest.delete(
              Routes.webhookMessage(wh.id, wh.token, sentRaw.id),
              wh.threadId ? { query: new URLSearchParams({ thread_id: wh.threadId }) } : undefined
            ),
          };
        }
      } catch (err) {
        if (err?.code === 10015 || err?.status === 404) {
          channelWebhookCache.delete(wh.baseChannelId);
        }
        console.warn('[OwoCustom] Webhook send fallback to bot send:', err?.rawError ? JSON.stringify(err.rawError) : (err?.message || err));
      }
    }
  }

  const botPayload = { ...rest };
  if (replyMsgId) {
    botPayload.reply = { messageReference: replyMsgId, failIfNotExists: false };
    botPayload.allowedMentions = { ...(botPayload.allowedMentions || {}), repliedUser: false };
  }
  return channel.send(botPayload);
}

function buildHuntSendPayload(guild, user, member, channel, parsed, oCfg = null) {
  const cfg = DB.getConfig(guild.id);
  oCfg = oCfg || getOwnerOwoConfig(guild.id);
  const spec = parsed.hasGems
    ? (oCfg.hunt_with_gems_json || null)
    : (oCfg.hunt_no_gems_json || oCfg.hunt_with_gems_json || null);

  const randomGif = pickRandomGif(oCfg.gifs);
  const tokens = {
    user: `<@${user.id}>`,
    username: member?.displayName || user.globalName || user.username,
    prefix: parsed.prefix || '🌱',
    icon: parsed.prefix || '🌱',
    gems: parsed.gems || '',
    animals: parsed.animals || '',
    team: parsed.team || '',
    xp: parsed.xp || '0',
    extra: parsed.extra || '',
    channel: `<#${channel.id}>`,
    random_gif: randomGif,
  };

  if (spec) {
    return renderCustomSpecPayload(spec, tokens, user.id, getEmbedColor(cfg));
  }

  const lead = parsed.prefix || getEmoji(cfg, 'huntSpam') || '🌱';
  const lines = [
    parsed.hasGems && parsed.gems
      ? `${lead}  |  <@${user.id}>, empowered by ${parsed.gems}`
      : `${lead}  |  <@${user.id}>`,
    `You found: ${parsed.animals || '*Nothing*'}`,
  ];
  if (parsed.team || (parsed.xp && parsed.xp !== '0')) {
    lines.push(`${parsed.team ? `${parsed.team} ` : ''}gained **${parsed.xp} xp**!`);
  }
  if (parsed.extra) lines.push(parsed.extra);

  const embed = { description: lines.join('\n'), color: getEmbedColor(cfg) };
  if (randomGif) embed.thumbnail = { url: randomGif };

  return { embeds: [embed], allowedMentions: { users: [user.id], repliedUser: false } };
}

const BATTLE_EMOJI_TOKEN_RE = /<a?:[a-zA-Z0-9_]+:\d+>|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*/gu;

function isBlankEmojiToken(token) {
  return /^<a?:(?:blank|empty|space|none):\d+>$|^<a?:[^:]+:427371936482328596>$/i.test(String(token || '').trim());
}

function extractBattleEmojiList(str) {
  const matches = String(str || '').match(BATTLE_EMOJI_TOKEN_RE) || [];
  return matches.filter(t => !isBlankEmojiToken(t));
}

function parseBattleTeamField(rawValue) {
  const lines = String(rawValue || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  const pets = [];
  let current = null;

  for (const line of lines) {
    const headerMatch = line.match(/^(?:\*{1,2}|__)?(?:L\.?|Lv\.?|Lvl\.?)\s*(\d+)(?:\*{1,2}|__)?\s*(.*)$/i);
    if (headerMatch) {
      let rest = (headerMatch[2] || '').replace(/^[\s\u200B-\u200F\u2060\uFEFF\u2800\u3164]+/, '');
      while (true) {
        const blankLead = rest.match(/^(<a?:[a-zA-Z0-9_]+:\d+>)([\s\S]*)$/);
        if (blankLead && isBlankEmojiToken(blankLead[1])) {
          rest = (blankLead[2] || '').replace(/^[\s\u200B-\u200F\u2060\uFEFF\u2800\u3164]+/, '');
          continue;
        }
        break;
      }

      let emoji = '';
      const emojiProbe = rest.replace(/^[\s*_~\u200B-\u200F\u2060\uFEFF\u2800\u3164]+/, '');
      const emojiLead = emojiProbe.match(/^(?:(<a?:[a-zA-Z0-9_]+:\d+>)|(\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*))(.*)$/u);
      if (emojiLead && !isBlankEmojiToken(emojiLead[1])) {
        emoji = emojiLead[1] || emojiLead[2] || '';
        rest = (emojiLead[3] || '').replace(/^[\s*_~\u200B-\u200F\u2060\uFEFF\u2800\u3164]+/, '');
      }

      let buffs = '';
      const customTail = rest.match(/^([\s\S]*?)((?:\s*<a?:[a-zA-Z0-9_]+:\d+>)+)\s*$/);
      if (customTail) {
        buffs = extractBattleEmojiList(customTail[2]).join('');
        rest = customTail[1].trim();
      } else {
        const uniTail = rest.match(/^([\s\S]*?)\s+((?:(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*)\s*)+)$/u);
        if (uniTail) {
          buffs = extractBattleEmojiList(uniTail[2]).join('');
          rest = uniTail[1].trim();
        }
      }

      const name = rest.replace(/^(?:\*\*|__)(.+)(?:\*\*|__)$/, '$1').trim();
      current = {
        level: headerMatch[1],
        lvl: `L. ${headerMatch[1]}`,
        emoji,
        name,
        buffs,
        hp: '0',
        wp: '0',
        hp_tag: '`0 HP`',
        wp_tag: '`0 WP`',
        tier: '',
        weapon: '',
        passive: '',
        tier_passive: '',
        gear: '',
      };
      pets.push(current);
      continue;
    }

    const statsMatch = line.match(/^`?\s*([\d,]+)\s*HP\s*`?\s*`?\s*([\d,]+)\s*WP\s*`?(.*)$/i);
    if (statsMatch && current) {
      const hp = statsMatch[1].replace(/,/g, '');
      const wp = statsMatch[2].replace(/,/g, '');
      const gearEmojis = extractBattleEmojiList(statsMatch[3] || '');
      let tier = '';
      let weapon = '';
      let passive = '';
      if (gearEmojis.length >= 3) {
        tier = gearEmojis[0];
        weapon = gearEmojis[1];
        passive = gearEmojis.slice(2).join('');
      } else if (gearEmojis.length === 2) {
        tier = gearEmojis[0];
        weapon = gearEmojis[1];
      } else if (gearEmojis.length === 1) {
        weapon = gearEmojis[0];
      }
      current.hp = hp;
      current.wp = wp;
      current.hp_tag = `\`${hp} HP\``;
      current.wp_tag = `\`${wp} WP\``;
      current.tier = tier;
      current.weapon = weapon;
      current.passive = passive;
      current.tier_passive = [tier, passive].filter(Boolean).join('');
      current.gear = [tier, weapon, passive].filter(Boolean).join('');
    }
  }

  return pets;
}

function buildBattleSideTokens(sideAliases, petPrefixBuilders, pets) {
  const out = {};
  const list = Array.isArray(pets) ? pets : [];

  const emojis = list.map(p => p.emoji).filter(Boolean).join('');
  const names = list.map(p => p.name).filter(Boolean).join(' · ');
  const levels = list.map(p => p.level).filter(Boolean).join(' · ');
  const lvls = list.map(p => p.lvl).filter(Boolean).join(' · ');
  const tiers = list.map(p => p.tier).filter(Boolean).join('');
  const weapons = list.map(p => p.weapon).filter(Boolean).join('');
  const passives = list.map(p => p.passive).filter(Boolean).join('');
  const tierPassives = list.map(p => p.tier_passive).filter(Boolean).join(' ');
  const gear = list.map(p => p.gear).filter(Boolean).join(' ');
  const buffs = list.map(p => p.buffs).filter(Boolean).join('');
  const totalHp = String(list.reduce((sum, p) => sum + (parseInt(p.hp, 10) || 0), 0));
  const totalWp = String(list.reduce((sum, p) => sum + (parseInt(p.wp, 10) || 0), 0));
  const count = String(list.length);

  for (const s of sideAliases) {
    out[`${s}_emojis`] = emojis;
    out[`${s}_icons`] = emojis;
    out[`${s}_names`] = names;
    out[`${s}_levels`] = levels;
    out[`${s}_lvls`] = lvls;
    out[`${s}_tiers`] = tiers;
    out[`${s}_weapon_tiers`] = tiers;
    out[`${s}_weapons`] = weapons;
    out[`${s}_passives`] = passives;
    out[`${s}_weapon_passives`] = passives;
    out[`${s}_tier_passives`] = tierPassives;
    out[`${s}_tiers_passives`] = tierPassives;
    out[`${s}_tier_passive`] = tierPassives;
    out[`${s}_gear`] = gear;
    out[`${s}_weapons_full`] = gear;
    out[`${s}_buffs`] = buffs;
    out[`${s}_statuses`] = buffs;
    out[`${s}_hp`] = totalHp;
    out[`${s}_hp_total`] = totalHp;
    out[`${s}_wp`] = totalWp;
    out[`${s}_wp_total`] = totalWp;
    out[`${s}_count`] = count;
  }

  for (let i = 0; i < 3; i++) {
    const p = list[i] || null;
    const n = i + 1;
    const prefixes = petPrefixBuilders(n);
    for (const px of prefixes) {
      out[`${px}_level`] = p?.level || '';
      out[`${px}_lvl`] = p?.lvl || '';
      out[`${px}_emoji`] = p?.emoji || '';
      out[`${px}_icon`] = p?.emoji || '';
      out[`${px}_name`] = p?.name || '';
      out[`${px}_display`] = p ? (p.emoji || p.name || '') : '';
      out[`${px}_buffs`] = p?.buffs || '';
      out[`${px}_status`] = p?.buffs || '';
      out[`${px}_hp`] = p?.hp || '';
      out[`${px}_wp`] = p?.wp || '';
      out[`${px}_hp_tag`] = p?.hp_tag || '';
      out[`${px}_wp_tag`] = p?.wp_tag || '';
      out[`${px}_tier`] = p?.tier || '';
      out[`${px}_weapon_tier`] = p?.tier || '';
      out[`${px}_weapon`] = p?.weapon || '';
      out[`${px}_passive`] = p?.passive || '';
      out[`${px}_weapon_passive`] = p?.passive || '';
      out[`${px}_tier_passive`] = p?.tier_passive || '';
      out[`${px}_gear`] = p?.gear || '';
    }
  }

  return out;
}

function buildBattleSendPayload(guild, user, member, channel, parsed, oCfg = null) {
  const cfg = DB.getConfig(guild.id);
  oCfg = oCfg || getOwnerOwoConfig(guild.id);
  const byOutcome = parsed.outcomeKey === 'win'
    ? oCfg.battle_win_json
    : parsed.outcomeKey === 'loss'
      ? oCfg.battle_loss_json
      : oCfg.battle_tie_json;
  const spec = byOutcome || oCfg.battle_json || null;

  const outcomeColor = parsed.outcomeKey === 'win'
    ? COLOR_SUCCESS
    : parsed.outcomeKey === 'loss'
      ? COLOR_DANGER
      : COLOR_MUTED;
  const randomGif = pickRandomGif(oCfg.gifs);
  const avatar = parsed.avatar || (member || user).displayAvatarURL?.({ extension: 'png', size: 256 }) || '';
  const displayName = member?.displayName || user.globalName || user.username;

  const team1Pets = parseBattleTeamField(parsed.team1_value);
  const team2Pets = parseBattleTeamField(parsed.team2_value);

  const tokens = {
    user: `<@${user.id}>`,
    username: displayName,
    avatar,
    outcome: parsed.outcome || 'Battle',
    result: parsed.result || '',
    turns: parsed.turns || '0',
    xp: parsed.xp || '0',
    streak: parsed.streak || '',
    streak_num: parsed.streak_num || '0',
    team1_name: parsed.team1_name || displayName,
    player_team_name: parsed.team1_name || displayName,
    my_name: parsed.team1_name || displayName,
    team1_value: parsed.team1_value || '',
    player_team: parsed.team1_value || '',
    team2_name: parsed.team2_name || 'Enemy Team',
    enemy_team_name: parsed.team2_name || 'Enemy Team',
    enemy_name: parsed.team2_name || 'Enemy Team',
    team2_value: parsed.team2_value || '',
    enemy_team: parsed.team2_value || '',
    channel: `<#${channel.id}>`,
    random_gif: randomGif,
    ...buildBattleSideTokens(['team1', 'my', 'my_team', 'player_team'], n => [`p${n}`, `pet${n}`, `team1_pet${n}`], team1Pets),
    ...buildBattleSideTokens(['team2', 'enemy', 'enemy_team'], n => [`e${n}`, `enemy${n}`, `team2_pet${n}`], team2Pets),
  };

  if (spec) {
    return renderCustomSpecPayload(spec, tokens, user.id, outcomeColor);
  }

  const embed = {
    author: {
      name: `${displayName} goes into battle!`,
      ...(avatar ? { icon_url: avatar } : {}),
    },
    color: outcomeColor,
    fields: [
      { name: clipTextSafe(tokens.team1_name, 256), value: clipTextSafe(tokens.team1_value || '\u200b', 1024), inline: true },
      { name: clipTextSafe(tokens.team2_name, 256), value: clipTextSafe(tokens.team2_value || '\u200b', 1024), inline: true },
    ],
    footer: { text: parsed.result || `${parsed.outcome} in ${parsed.turns} turns` },
  };
  if (randomGif) embed.thumbnail = { url: randomGif };

  return { embeds: [embed], allowedMentions: { users: [user.id], repliedUser: false } };
}

function matchPendingReq(map, ttlMs, owoMsg, owoName) {
  const list = pruneMapList(map, owoMsg.channel.id, ttlMs, Date.now());
  if (!list.length) return null;

  const refId = owoMsg.reference?.messageId || null;
  const interUserId = owoMsg.interaction?.user?.id || owoMsg.interactionMetadata?.user?.id || null;
  const mentionOwner = OWNER_ID && owoMsg.content?.includes(`<@${OWNER_ID}>`);
  const parsedNameNorm = normName(owoName);

  for (let i = list.length - 1; i >= 0; i--) {
    const req = list[i];
    if (req.consumed) continue;
    if (req.owoMessageId && req.owoMessageId === owoMsg.id) return req;
    if (refId) {
      if (req.messageId === refId) return req;
      continue;
    }
    if (interUserId) {
      if (req.userId === interUserId) return req;
      continue;
    }
    if (mentionOwner && req.userId === OWNER_ID) return req;
    if (parsedNameNorm && req.aliases.has(parsedNameNorm)) return req;
  }
  return null;
}

async function resolveOwnerActor(client, guild, req) {
  const ownerUser = req.user || client.users.cache.get(req.userId)
    || await client.users.fetch(req.userId).catch(() => null);
  if (!ownerUser) return null;
  const ownerMember = req.member || guild.members.cache.get(req.userId)
    || await guild.members.fetch(req.userId).catch(() => null);
  return { ownerUser, ownerMember };
}

async function handleOwOHuntCustomMessage(client, message) {
  if (!message?.guild || !message.author?.bot || message.author.id !== OWO_BOT_ID) return false;
  if (!OWNER_ID) return false;

  const oCfg = getOwnerOwoConfig(message.guild.id);
  if (!oCfg.hunt_enabled) return false;

  const list = pruneMapList(pendingOwnerHunts, message.channel.id, HUNT_TRIGGER_TTL_MS, Date.now());
  if (!list.length) return false;

  const full = message.partial ? await message.fetch().catch(() => null) : message;
  if (!full?.content) return false;

  const parsed = parseOwOHuntMessage(full.content);
  if (!parsed) return false;
  if (parsed.hasGems && !parsed.animals) {
    console.warn('[OwoCustom] Gem hunt parsed without animals. Raw:', JSON.stringify(full.content));
  }

  const req = matchPendingReq(pendingOwnerHunts, HUNT_TRIGGER_TTL_MS, full, parsed.owoName);
  if (!req || req.consumed) return false;
  req.consumed = true;
  pruneMapList(pendingOwnerHunts, full.channel.id, HUNT_TRIGGER_TTL_MS, Date.now());

  // Details & emojis are extracted in memory now — delete OwO's original message immediately.
  const deletePromise = oCfg.delete_owo
    ? full.delete().catch(err => {
        console.warn('[OwoCustom] Delete OwO hunt msg skipped:', err?.message || err);
      })
    : Promise.resolve();

  const [resolvedFields, actor] = await Promise.all([
    resolveAllEmojisInFields(
      client,
      {
        prefix: parsed.prefix,
        gems: parsed.gems,
        animals: parsed.animals,
        team: parsed.team,
        extra: parsed.extra,
      },
      oCfg.auto_sync_emojis
    ),
    resolveOwnerActor(client, full.guild, req),
  ]);

  if (!actor) {
    await deletePromise;
    return false;
  }

  const activeSpecKey = parsed.hasGems
    ? (oCfg.hunt_with_gems_json ? 'hunt_with_gems_json' : null)
    : (oCfg.hunt_no_gems_json ? 'hunt_no_gems_json' : (oCfg.hunt_with_gems_json ? 'hunt_with_gems_json' : null));
  let resolvedCfg = oCfg;
  if (activeSpecKey && oCfg[activeSpecKey]) {
    const syncedSpec = await resolveSpecEmojis(client, oCfg[activeSpecKey], oCfg.auto_sync_emojis);
    resolvedCfg = { ...oCfg, [activeSpecKey]: syncedSpec };
  }

  const payload = buildHuntSendPayload(full.guild, actor.ownerUser, actor.ownerMember, full.channel, { ...parsed, ...resolvedFields }, resolvedCfg);

  const [sent] = await Promise.all([
    sendCustomPayload(client, full.channel, payload, oCfg.reply_to_user ? req.messageId : null).catch(err => {
      console.error('[OwoCustom] Hunt send error:', err?.rawError ? JSON.stringify(err.rawError) : (err?.message || err));
      return null;
    }),
    deletePromise,
  ]);
  if (!sent) return false;

  if (oCfg.auto_delete_sec > 0) {
    setTimeout(() => { sent.delete().catch(() => {}); }, oCfg.auto_delete_sec * 1000).unref?.();
  }
  return true;
}

async function handleOwOBattleCustomMessage(client, message, isUpdate = false) {
  if (!message?.guild || !message.author?.bot || message.author.id !== OWO_BOT_ID) return false;
  if (!OWNER_ID) return false;

  const oCfg = getOwnerOwoConfig(message.guild.id);
  if (!oCfg.battle_enabled) return false;

  const list = pruneMapList(pendingOwnerBattles, message.channel.id, BATTLE_TRIGGER_TTL_MS, Date.now());
  if (!list.length) return false;

  const full = message.partial ? await message.fetch().catch(() => null) : message;
  if (!full || processingBattleIds.has(full.id)) return false;

  const parsed = parseOwOBattleMessage(full);
  if (!parsed) return false;

  const req = matchPendingReq(pendingOwnerBattles, BATTLE_TRIGGER_TTL_MS, full, parsed.owoName);
  if (!req || req.consumed) return false;

  if (!req.owoMessageId) req.owoMessageId = full.id;

  // Battle still animating turns -> pre-warm Portal emojis in background so finish is instant!
  if (!parsed.finished) {
    if (!isUpdate && oCfg.auto_sync_emojis) {
      void resolveAllEmojisInFields(
        client,
        {
          team1_name: parsed.team1_name,
          team1_value: parsed.team1_value,
          team2_name: parsed.team2_name,
          team2_value: parsed.team2_value,
        },
        true
      ).catch(() => {});
    }
    return false;
  }

  req.consumed = true;
  processingBattleIds.add(full.id);
  pruneMapList(pendingOwnerBattles, full.channel.id, BATTLE_TRIGGER_TTL_MS, Date.now());

  try {
    // Finished battle details & emojis are extracted in memory now — delete OwO's message immediately.
    const deletePromise = oCfg.delete_owo
      ? full.delete().catch(err => {
          console.warn('[OwoCustom] Delete OwO battle msg skipped:', err?.message || err);
        })
      : Promise.resolve();

    const [resolvedFields, actor] = await Promise.all([
      resolveAllEmojisInFields(
        client,
        {
          team1_name: parsed.team1_name,
          team1_value: parsed.team1_value,
          team2_name: parsed.team2_name,
          team2_value: parsed.team2_value,
        },
        oCfg.auto_sync_emojis
      ),
      resolveOwnerActor(client, full.guild, req),
    ]);

    if (!actor) {
      await deletePromise;
      return false;
    }

    const byOutcomeKey = parsed.outcomeKey === 'win'
      ? (oCfg.battle_win_json ? 'battle_win_json' : (oCfg.battle_json ? 'battle_json' : null))
      : parsed.outcomeKey === 'loss'
        ? (oCfg.battle_loss_json ? 'battle_loss_json' : (oCfg.battle_json ? 'battle_json' : null))
        : (oCfg.battle_tie_json ? 'battle_tie_json' : (oCfg.battle_json ? 'battle_json' : null));
    let resolvedCfg = oCfg;
    if (byOutcomeKey && oCfg[byOutcomeKey]) {
      const syncedSpec = await resolveSpecEmojis(client, oCfg[byOutcomeKey], oCfg.auto_sync_emojis);
      resolvedCfg = { ...oCfg, [byOutcomeKey]: syncedSpec };
    }

    if (parseBattleTeamField(resolvedFields.team1_value).some(p => !p.emoji)
        || parseBattleTeamField(resolvedFields.team2_value).some(p => !p.emoji)) {
      console.warn('[OwoCustom] Battle pet parsed without emoji.', {
        team1: parsed.team1_value,
        team2: parsed.team2_value,
      });
    }

    const payload = buildBattleSendPayload(full.guild, actor.ownerUser, actor.ownerMember, full.channel, { ...parsed, ...resolvedFields }, resolvedCfg);

    const [sent] = await Promise.all([
      sendCustomPayload(client, full.channel, payload, oCfg.reply_to_user ? req.messageId : null).catch(err => {
        console.error('[OwoCustom] Battle send error:', err?.rawError ? JSON.stringify(err.rawError) : (err?.message || err));
        return null;
      }),
      deletePromise,
    ]);
    if (!sent) return false;

    if (oCfg.auto_delete_sec > 0) {
      setTimeout(() => { sent.delete().catch(() => {}); }, oCfg.auto_delete_sec * 1000).unref?.();
    }
    return true;
  } finally {
    setTimeout(() => processingBattleIds.delete(full.id), 30_000).unref?.();
  }
}

function buildOwoCustomStatusPanel(guild, cfg = null, extraNotice = null) {
  cfg = cfg || DB.getConfig(guild.id);
  const oCfg = getOwnerOwoConfig(guild.id);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const yes = getEmoji(cfg, 'checkBlk');
  const no = getEmoji(cfg, 'cross');
  const cachedCount = Object.keys(DB.getHuntEmojiCache()).length;

  const fmtSpec = (spec, fallbackLabel) => (spec ? `Custom \`${spec.mode.toUpperCase()}\`` : fallbackLabel);

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`oc:toggle:${guild.id}:hunt_enabled`)
      .setLabel(`Hunt: ${oCfg.hunt_enabled ? 'ON' : 'OFF'}`)
      .setStyle(oCfg.hunt_enabled ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`oc:toggle:${guild.id}:battle_enabled`)
      .setLabel(`Battle: ${oCfg.battle_enabled ? 'ON' : 'OFF'}`)
      .setStyle(oCfg.battle_enabled ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`oc:toggle:${guild.id}:delete_owo`)
      .setLabel(`Delete OwO: ${oCfg.delete_owo ? 'ON' : 'OFF'}`)
      .setStyle(oCfg.delete_owo ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`oc:toggle:${guild.id}:auto_sync_emojis`)
      .setLabel(`Sync Emojis: ${oCfg.auto_sync_emojis ? 'ON' : 'OFF'}`)
      .setStyle(oCfg.auto_sync_emojis ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`oc:toggle:${guild.id}:reply_to_user`)
      .setLabel(`Reply: ${oCfg.reply_to_user ? 'ON' : 'OFF'}`)
      .setStyle(oCfg.reply_to_user ? ButtonStyle.Primary : ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`oc:modal:${guild.id}:hunt_with_gems`)
      .setLabel('Hunt JSON')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`oc:modal:${guild.id}:battle`)
      .setLabel('Battle JSON')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`oc:vars:${guild.id}`)
      .setLabel('Variables')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`oc:test:${guild.id}:battle`)
      .setLabel('Test Battle')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`oc:clear_emojis:${guild.id}`)
      .setLabel(`Delete Synced (${cachedCount})`)
      .setStyle(ButtonStyle.Danger)
      .setDisabled(cachedCount === 0),
  );

  const bodyLines = [
    `${oCfg.hunt_enabled ? yes : no}   **Hunt Customizer** ⋮ **${oCfg.hunt_enabled ? 'ON' : 'OFF'}** *(With Gems: ${fmtSpec(oCfg.hunt_with_gems_json, 'Default')} · No Gems: ${fmtSpec(oCfg.hunt_no_gems_json, 'Fallback')})*`,
    `${oCfg.battle_enabled ? yes : no}   **Battle Customizer** ⋮ **${oCfg.battle_enabled ? 'ON' : 'OFF'}** *(Default: ${fmtSpec(oCfg.battle_json, 'Default')} · W/L/T: ${oCfg.battle_win_json ? 'W' : '-'}/${oCfg.battle_loss_json ? 'L' : '-'}/${oCfg.battle_tie_json ? 'T' : '-'})*`,
    `${oCfg.delete_owo ? yes : no}   **Delete OwO Msg** ⋮ **${oCfg.delete_owo ? 'Yes' : 'No'}** · **Reply** ⋮ **${oCfg.reply_to_user ? 'Yes' : 'No'}** · **Auto-Del** ⋮ ${oCfg.auto_delete_sec > 0 ? `**${oCfg.auto_delete_sec}s**` : 'Off'}`,
    `${oCfg.auto_sync_emojis ? yes : no}   **Portal Emoji Auto-Sync** ⋮ **${oCfg.auto_sync_emojis ? 'ON' : 'OFF'}** (\`${cachedCount}\` cached \`${SYNC_PREFIX}*\`)`,
    `${sp}   **GIF Pool** ⋮ **${oCfg.gifs.length}** GIF(s)`,
  ];
  if (extraNotice) bodyLines.push('', extraNotice);

  return v2Panel({
    title: spacedTitle(cfg, 'Owner OwO Hunt & Battle Customizer', 'sword'),
    subtitle: spacedSubtitle(cfg, 'Upload JSON, Auto-Sync Portal Emojis & Replace OwO Messages'),
    sections: [
      bodyLines.join('\n'),
      `${loopDivider(cfg)}\n-# Use \`/owo-custom upload-json\` to upload \`.json\` files for Hunt (With/No Gems) or Battle (Default/Win/Loss/Tie).`,
    ],
    innerRows: [row1, row2],
    footer: 'Restricted strictly to the Bot Owner',
    accentColor: getEmbedColor(cfg),
  });
}

async function showOwoCustomJsonModal(interaction, variant) {
  const meta = VARIANT_META[variant] || VARIANT_META.hunt_with_gems;
  const oCfg = getOwnerOwoConfig(interaction.guild.id);
  const currentJson = oCfg[meta.field];
  const existingStr = currentJson
    ? JSON.stringify(currentJson.mode === 'v2'
        ? { flags: COMPONENTS_V2_FLAG, components: currentJson.components }
        : { ...(currentJson.content ? { content: currentJson.content } : {}), ...(currentJson.embeds?.length ? { embeds: currentJson.embeds } : {}) })
    : '';

  const isBattle = variant.startsWith('battle');
  const placeholder = isBattle
    ? '{"embeds":[{"author":{"name":"{username} goes into battle!","icon_url":"{avatar}"},"fields":[{"name":"{team1_name}","value":"{team1_value}","inline":true},{"name":"{team2_name}","value":"{team2_value}","inline":true}],"footer":{"text":"{result}"}}]}'
    : '{"embeds":[{"title":"{username}\'s Hunt","description":"{prefix} | {user}, empowered by {gems}\\nYou found: {animals}\\n{team} gained {xp} xp!"}]}';

  const modal = new ModalBuilder()
    .setCustomId(`oc:modal:${variant}`)
    .setTitle(`Custom JSON — ${meta.label}`.slice(0, 45));

  const jsonInput = new TextInputBuilder()
    .setCustomId('json_payload')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(4000)
    .setPlaceholder(placeholder);
  if (existingStr && existingStr.length <= 4000) {
    jsonInput.setValue(existingStr);
  }

  modal.addLabelComponents(
    new LabelBuilder()
      .setLabel(`Paste Discord Embed / V2 JSON (${meta.label})`.slice(0, 45))
      .setTextInputComponent(jsonInput)
  );
  return interaction.showModal(modal);
}

async function handleOwoCustomModalSubmit(interaction) {
  if (!interaction.customId?.startsWith('oc:modal:')) return false;
  if (!isOwner(interaction.user.id)) {
    await replyV2(interaction, v2Notice('❌ Owner OwO Customizer is restricted to the Bot Owner.', COLOR_DANGER), { ephemeral: true });
    return true;
  }
  const variant = interaction.customId.slice('oc:modal:'.length);
  const meta = VARIANT_META[variant] || VARIANT_META.hunt_with_gems;
  const rawJson = interaction.fields.getTextInputValue('json_payload');
  const parsed = parseAndSanitizeReminderJson(rawJson, interaction.guild.id);
  if (!parsed.ok) {
    await replyV2(interaction, v2Notice(`❌ ${parsed.error}`, COLOR_DANGER), { ephemeral: true });
    return true;
  }
  saveOwnerOwoConfig(interaction.guild.id, {
    [meta.field]: parsed.spec,
    [meta.toggleField]: true,
  });
  await replyV2(
    interaction,
    v2Notice(`✅ Saved custom **${parsed.spec.mode.toUpperCase()}** JSON for **${meta.label}** and enabled it!`, COLOR_SUCCESS),
    { ephemeral: true, guildId: interaction.guild.id }
  );
  return true;
}

function buildSampleHunt() {
  return {
    prefix: '🌱',
    hasGems: true,
    gems: '♦️`[16/25]` 🔴`[32/50]` ❤️`[32/50]`',
    animals: '🐝 🐛 🐌 🐁',
    team: '🦊 🐱 🐼',
    xp: '41',
    extra: '',
  };
}

function buildSampleBattle(outcomeKey = 'win') {
  const isWin = outcomeKey === 'win';
  const isLoss = outcomeKey === 'loss';
  return {
    owoName: 'Zky',
    avatar: '',
    outcomeKey,
    outcome: isWin ? 'Won' : isLoss ? 'Lost' : 'Tie',
    turns: isWin ? '14' : isLoss ? '5' : '24',
    xp: isWin ? '200' : isLoss ? '50' : '100',
    streak: isLoss ? 'Streak ended at 96' : 'Streak: 241',
    streak_num: isLoss ? '96' : '241',
    team1_name: 'My Team',
    team1_value:
      'L. 51 🐺 Wolf ✨\n`1724 HP` `908 WP` 🏅 ⚔️ 🛡️\n' +
      'L. 49 🐟 Fish\n`500 HP` `10 WP` 🎖️ 🪄 💥\n' +
      'L. 51 🦊 Fox\n`1010 HP` `571 WP` 🏆 🗡️ 🌀',
    team2_name: 'Enemy Team',
    team2_value:
      'L. 32 🐼 Panda 🌿\n`0 HP` `18 WP` 🏅 🪓 💚\n' +
      'L. 32 🦊 RedPanda\n`0 HP` `82 WP` 🎖️ 🏹 🔥\n' +
      'L. 32 🦇 Bat\n`0 HP` `1196 WP` 🏆 🪄 ⚡',
    result: isWin
      ? 'You won in 14 turns! | +200 xp | Streak: 241'
      : isLoss
        ? 'You lost in 5 turns! | +50 xp | Streak ended at 96'
        : "It's a tie in 24 turns! | +100 xp | Streak: 108",
  };
}

async function handleOwoCustomButton(interaction) {
  if (!interaction.isButton() || !interaction.customId?.startsWith('oc:')) return false;
  if (!isOwner(interaction.user.id)) {
    await replyV2(interaction, v2Notice('❌ Owner OwO Customizer is restricted strictly to the Bot Owner.', COLOR_DANGER), { ephemeral: true });
    return true;
  }

  const parts = interaction.customId.split(':');
  const action = parts[1];
  const guildId = parts[2];
  if (!interaction.guild || interaction.guild.id !== guildId) return true;

  if (action === 'toggle') {
    const field = parts[3];
    const cur = getOwnerOwoConfig(guildId);
    if (!['hunt_enabled', 'battle_enabled', 'delete_owo', 'auto_sync_emojis', 'reply_to_user'].includes(field)) return true;
    saveOwnerOwoConfig(guildId, { [field]: !cur[field] });
    await interaction.update(v2Payload(buildOwoCustomStatusPanel(interaction.guild), {
      allowedMentions: { parse: [] },
      guildId,
    })).catch(() => {});
    return true;
  }

  if (action === 'modal') {
    const variant = VARIANT_META[parts[3]] ? parts[3] : 'hunt_with_gems';
    await showOwoCustomJsonModal(interaction, variant);
    return true;
  }

  if (action === 'vars') {
    const cfg = DB.getConfig(guildId);
    await replyV2(interaction, v2Panel({
      title: 'OwO Hunt & Battle JSON Variables',
      sections: [
        `**Hunt Placeholders:**\n` +
        `• \`{user}\` (` + '@Mention' + `) · \`{username}\` · \`{prefix}\` / \`{icon}\` · \`{gems}\` · \`{animals}\` · \`{team}\` · \`{xp}\` · \`{extra}\``,

        `${loopDivider(cfg)}\n` +
        `**Battle General:**\n` +
        `• \`{user}\` · \`{username}\` · \`{avatar}\` · \`{outcome}\` *(Won/Lost/Tie)* · \`{result}\` · \`{turns}\` · \`{xp}\` · \`{streak}\` · \`{streak_num}\`\n` +
        `• \`{team1_name}\` / \`{team1_value}\` · \`{team2_name}\` / \`{team2_value}\``,

        `${loopDivider(cfg)}\n` +
        `**Team Aggregates** *(replace \`team1_\` with \`my_\` or \`team2_\` / \`enemy_\`)*:\n` +
        `• \`{team1_tier_passives}\` / \`{my_tier_passives}\` · \`{enemy_tier_passives}\` — Tiers & passives grouped together\n` +
        `• \`{team1_tiers}\` / \`{my_tiers}\` · \`{team1_weapons}\` · \`{team1_passives}\` · \`{team1_gear}\` *(Tier+Wpn+Passive)*\n` +
        `• \`{team1_emojis}\` · \`{team1_levels}\` / \`{team1_lvls}\` · \`{team1_names}\` · \`{team1_buffs}\`\n` +
        `• \`{team1_hp}\` · \`{team1_wp}\` · \`{team1_count}\` *(same \`team2_*\` / \`enemy_*\` for enemies)*`,

        `${loopDivider(cfg)}\n` +
        `**Per-Pet Placeholders** *(\`p1_\`..\`p3_\` for yours, \`e1_\`..\`e3_\` for enemy)*:\n` +
        `• \`{p1_level}\` *(51)* · \`{p1_lvl}\` *(L. 51)* · \`{p1_emoji}\` · \`{p1_name}\` · \`{p1_buffs}\`\n` +
        `• \`{p1_hp}\` · \`{p1_wp}\` · \`{p1_hp_tag}\` · \`{p1_wp_tag}\`\n` +
        `• \`{p1_tier}\` · \`{p1_weapon}\` · \`{p1_passive}\` · \`{p1_tier_passive}\` · \`{p1_gear}\`\n\n` +
        `**Shared & Webhook:** \`{channel}\` · \`{random_gif}\` · Root \`"username"\` & \`"avatar_url"\` send via Webhook!`,
      ],
      footer: 'Supports standard Discord { content, embeds } JSON (Discohook) or Components V2 JSON',
      accentColor: getEmbedColor(cfg),
    }), { ephemeral: true, allowedMentions: { parse: [] }, guildId });
    return true;
  }

  if (action === 'test') {
    const mode = parts[3] === 'hunt' ? 'hunt' : 'battle';
    const oCfg = getOwnerOwoConfig(guildId);
    const activeKey = mode === 'hunt'
      ? (oCfg.hunt_with_gems_json ? 'hunt_with_gems_json' : null)
      : (oCfg.battle_win_json ? 'battle_win_json' : (oCfg.battle_json ? 'battle_json' : null));
    let resolvedCfg = oCfg;
    if (activeKey && oCfg[activeKey]) {
      const synced = await resolveSpecEmojis(interaction.client, oCfg[activeKey], oCfg.auto_sync_emojis);
      resolvedCfg = { ...oCfg, [activeKey]: synced };
    }
    const payload = mode === 'hunt'
      ? buildHuntSendPayload(interaction.guild, interaction.user, interaction.member, interaction.channel, buildSampleHunt(), resolvedCfg)
      : buildBattleSendPayload(interaction.guild, interaction.user, interaction.member, interaction.channel, buildSampleBattle('win'), resolvedCfg);
    let sendErr = null;
    const sent = await sendCustomPayload(interaction.client, interaction.channel, payload).catch(err => {
      sendErr = err?.rawError ? JSON.stringify(err.rawError) : (err?.message || 'Unknown send error');
      return null;
    });
    await replyV2(
      interaction,
      v2Notice(
        sent ? `✅ Sent **${mode === 'hunt' ? 'Hunt' : 'Battle'}** Customizer preview in this channel!` : `❌ Failed sending preview: \`${sendErr}\``,
        sent ? COLOR_SUCCESS : COLOR_DANGER
      ),
      { ephemeral: true }
    );
    return true;
  }

  if (action === 'clear_emojis') {
    await interaction.deferReply({ ephemeral: true });
    const res = await clearAllSyncedPortalEmojis(interaction.client);
    if (!res.ok) {
      await replyV2(interaction, v2Notice(`❌ ${res.error}`, COLOR_DANGER), { ephemeral: true });
      return true;
    }
    await replyV2(
      interaction,
      v2Notice(
        `✅ Deleted **${res.deleted}**/${res.found} auto-synced \`${SYNC_PREFIX}*\` emojis from Developer Portal & cleared **${res.clearedCacheCount}** cache entries.` +
        (res.failed ? `\n⚠️ Failed to delete **${res.failed}** emoji(s).` : '') +
        `\n• Remaining Portal emojis: **${res.remainingPortalTotal} / 2,000**`,
        COLOR_SUCCESS
      ),
      { ephemeral: true, guildId }
    );
    return true;
  }

  return true;
}

module.exports = {
  SYNC_PREFIX,
  VARIANT_META,
  getOwnerOwoConfig,
  saveOwnerOwoConfig,
  hasLocalAttachmentUrl,
  sanitizeRuntimeV2Node,
  resolveSpecEmojis,
  hasPendingBattleInChannel,
  recordOwnerHuntTrigger,
  recordOwnerBattleTrigger,
  parseOwOHuntMessage,
  parseOwOBattleMessage,
  parseBattleTeamField,
  fetchPortalEmojiInventory,
  clearAllSyncedPortalEmojis,
  buildHuntSendPayload,
  buildBattleSendPayload,
  sendCustomPayload,
  buildSampleHunt,
  buildSampleBattle,
  handleOwOHuntCustomMessage,
  handleOwOBattleCustomMessage,
  buildOwoCustomStatusPanel,
  showOwoCustomJsonModal,
  handleOwoCustomModalSubmit,
  handleOwoCustomButton,
  downloadAttachmentText,
  parseAndSanitizeReminderJson,
};
