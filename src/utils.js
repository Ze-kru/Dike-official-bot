'use strict';

const { OWNER_ID, EMOJIS, DEFAULT_BANNERS, DEFAULT_EMBED_COLOR, SOFT_WHITE_COLOR, MINIMAL_EMBED_COLOR, DEFAULT_WELCOME_COLOR } = require('./constants');

const fmt = (n) => Math.round(n).toLocaleString('en-US');
const nf  = (n) => Number(n || 0).toLocaleString('en-US');

function getEmoji(cfg, key) {
  return cfg?.emojis?.[key] || EMOJIS[key] || '';
}

function isCustomEmojiBound(cfg, key) {
  return /^<a?:\w+:\d{17,20}>$/.test(getEmoji(cfg, key));
}

function parseEmojiObject(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const m = s.match(/^<(a)?:(\w+):(\d{17,20})>$/);
  if (m) return { id: m[3], name: m[2], animated: !!m[1] };
  return s;
}

function swordDivider(cfg) {
  if (isMinimalStyle(cfg)) return '';
  if (isCustomEmojiBound(cfg, 'swordL') && isCustomEmojiBound(cfg, 'swordM') && isCustomEmojiBound(cfg, 'swordR')) {
    return `${getEmoji(cfg, 'swordL')}${getEmoji(cfg, 'swordM')}${getEmoji(cfg, 'swordR')}`;
  }
  return `───   ${getEmoji(cfg, 'sparkle')}   ───`;
}

function getStyle(cfg) {
  if (cfg?.embed_style === 'softwhite') return 'softwhite';
  if (cfg?.embed_style === 'minimal') return 'minimal';
  return 'gothic';
}

function isSoftStyle(cfg) {
  return getStyle(cfg) === 'softwhite';
}

function isMinimalStyle(cfg) {
  return getStyle(cfg) === 'minimal';
}

function isModSystemEnabled(cfg) {
  return cfg?.mod_system_enabled !== false;
}

// Style-aware emoji lookup:
// - softwhite: white bunnies/bows/ribbons
// - minimal: clean monochrome static icons matching Zuko minimal aesthetic
// - gothic: default monochrome gothic icons
function getStyleEmoji(cfg, gothicKey, softKey = null) {
  if (isMinimalStyle(cfg)) {
    const minimalMap = {
      crown:           'seal',
      vouched:         'checkBlk',
      yey:             'sparkle',
      noted:           'scroll',
      kittybow:        'sparkle',
      twinkle:         'starOut',
      ribbonW:         'sparkle',
      loop:            'starOut',
      bumpWave:        'bump',
      bumpReady:       'bump',
      swirlL:          'sparkle',
      swirlR:          'starOut',
      wingL:           'sparkle',
      wingR:           'sparkle',
      fabledBox:       'gift',
      fabledStar:      'starOut',
      zheart:          'sparkle',
      zsip:            'sparkle',
      utilityBoosting: 'whiteBoost',
      ggGiveaway:      'giveaway2',
    };
    const mapped = minimalMap[gothicKey] || gothicKey;
    return getEmoji(cfg, mapped);
  }
  if (isSoftStyle(cfg)) {
    if (softKey && EMOJIS[softKey] !== undefined) return getEmoji(cfg, softKey);
    const softMap = {
      sparkle:   'softBowTwin',
      starOut:   'softHeartPearl',
      crown:     'softBunnyHeart',
      milestone: 'softBunnyLove',
      seal:      'vouched',
      sword:     'softBowSatin',
      pcevent:   'softHeartLace',
      lotto:     'softBowPearl',
      coin:      'softStarGlow',
      lockS:     'softHeartWire',
      distorted: 'softBunnyLine',
      updates:   'softStarsTrio',
      bumpWave:  'softBunnyPop',
      bumpReady: 'softFlare',
    };
    const mapped = softMap[gothicKey] || gothicKey;
    return getEmoji(cfg, mapped);
  }
  return getEmoji(cfg, gothicKey);
}

function loopDivider(cfg) {
  if (isMinimalStyle(cfg)) return '';
  if (isSoftStyle(cfg)) {
    const l = getEmoji(cfg, 'loop');
    return `.  ${l}  .  ｡  ${l}  .  ｡  ${l}  .`;
  }
  if (isCustomEmojiBound(cfg, 'loop')) {
    const l = getEmoji(cfg, 'loop');
    return `${l}   ·   ${l}   ·   ${l}`;
  }
  return '·   ⌒⌒   ·   ⌒⌒   ·';
}

// Zuko 1-to-1 plain minimal formatting helpers
function plainHeader(cfg, title, iconKey = 'sparkle', trailKey = null) {
  const icon = iconKey ? getEmoji(cfg, iconKey) : '';
  const trail = trailKey ? getEmoji(cfg, trailKey) : '';
  const left = icon ? `${icon}   ` : '';
  const right = trail ? `   ${trail}` : '';
  return `${left}**${title}**${right}`;
}

function plainLine(cfg, iconKey, label, value) {
  const icon = iconKey ? getEmoji(cfg, iconKey) : '·';
  return `${icon}   **${label}**  ·  ${value}`;
}

function plainSub(text) {
  return `-# ${text}`;
}

function plainDivider(cfg) {
  const loop = getEmoji(cfg, 'loop');
  if (isCustomEmojiBound(cfg, 'loop')) {
    return `.  ${loop}  ｡  ${loop}  ｡  ${loop}  .`;
  }
  return '·   ⌒   ·   ⌒   ·';
}

function spacedTitle(cfg, title, iconKey = 'crown') {
  if (isMinimalStyle(cfg)) {
    const icon = iconKey ? getStyleEmoji(cfg, iconKey) : '';
    return `${icon ? `${icon}   ` : ''}**${title}**`;
  }
  if (isSoftStyle(cfg)) {
    const swirl = getEmoji(cfg, 'swirlL');
    const bow   = getEmoji(cfg, 'softBowSatin');
    const icon  = getStyleEmoji(cfg, iconKey);
    const bun   = getEmoji(cfg, 'softBunnyHeart');
    return `${swirl}  ${bow}   ·   *${title}*   ${icon} ${bun}  ₊˚`;
  }
  return `${getEmoji(cfg, 'braceL')} ${getEmoji(cfg, iconKey)} ${getEmoji(cfg, 'braceR')}   ~~~   ***${title}***   ${getEmoji(cfg, 'sparkle')}`;
}

function spacedSubtitle(cfg, text) {
  if (isMinimalStyle(cfg)) {
    return String(text || '');
  }
  if (isSoftStyle(cfg)) {
    const heart   = getEmoji(cfg, 'softHeartPearl');
    const twinkle = getEmoji(cfg, 'twinkle');
    return `${heart}  ₊ ˚   *${text}*   .  ${twinkle}`;
  }
  return `${getEmoji(cfg, 'ribbonW')}   ·   *${text}*   ${getEmoji(cfg, 'twinkle')}`;
}

const SOFTWHITE_KEPT_DEFAULT_BANNERS = new Set(['roles', 'welcome']);

function getBanner(cfg, key) {
  const OLD_ROLES_BANNER = 'https://i.postimg.cc/SxLNhmgj/roles-banner.png';
  const storedRaw = cfg?.banners?.[key];
  const stored = (key === 'roles' && storedRaw === OLD_ROLES_BANNER)
    ? DEFAULT_BANNERS.roles
    : storedRaw;

  if (isMinimalStyle(cfg)) {
    // Keep welcome and self-roles banners; strip other decorative banners unless overridden
    if (key === 'welcome' || key === 'roles') {
      const minMap = cfg?.banners_minimal;
      if (minMap && Object.prototype.hasOwnProperty.call(minMap, key)) {
        return minMap[key] || null;
      }
      return stored || DEFAULT_BANNERS[key] || null;
    }
    const minMap = cfg?.banners_minimal;
    if (minMap && Object.prototype.hasOwnProperty.call(minMap, key)) {
      return minMap[key] || null;
    }
    return null;
  }
  if (isSoftStyle(cfg)) {
    const softMap = cfg?.banners_softwhite;
    if (softMap && Object.prototype.hasOwnProperty.call(softMap, key)) {
      return softMap[key] || null;
    }
    if (SOFTWHITE_KEPT_DEFAULT_BANNERS.has(key)) {
      return stored || DEFAULT_BANNERS[key] || null;
    }
    return null;
  }
  return stored || DEFAULT_BANNERS[key] || null;
}

function parseHexColor(raw) {
  if (!raw) return null;
  const hex = String(raw).trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return parseInt(hex, 16);
}

function formatHexColor(num) {
  return `#${Number(num).toString(16).padStart(6, '0').toUpperCase()}`;
}

function getEmbedColor(cfg) {
  if (typeof cfg?.embed_color === 'number') return cfg.embed_color;
  const st = getStyle(cfg);
  if (st === 'minimal') return MINIMAL_EMBED_COLOR;
  if (st === 'softwhite') return SOFT_WHITE_COLOR;
  return DEFAULT_EMBED_COLOR;
}

function getWelcomeColor(cfg) {
  return typeof cfg?.welcome_embed_color === 'number' ? cfg.welcome_embed_color : DEFAULT_WELCOME_COLOR;
}

function isOwner(userId) {
  return !!OWNER_ID && userId === OWNER_ID;
}

function isOwnerOrAdmin(member) {
  if (!member) return false;
  if (isOwner(member.id)) return true;
  if (member.guild?.ownerId && member.id === member.guild.ownerId) return true;
  return member.permissions?.has('Administrator') || false;
}

function isAuthorized(member, cfg) {
  if (!member) return false;
  if (isOwnerOrAdmin(member)) return true;
  if (cfg?.staff_role_id && member.roles?.cache?.has(cfg.staff_role_id)) return true;
  return false;
}

function isBossLockAuthorized(member, cfg) {
  if (!member) return false;
  if (isAuthorized(member, cfg)) return true;
  if (cfg?.boss_role_id && member.roles?.cache?.has(cfg.boss_role_id)) return true;
  const extra = cfg?.command_access?.['boss-lock'];
  if (Array.isArray(extra) && extra.some(rid => member.roles?.cache?.has(rid))) return true;
  return false;
}

const GRANTABLE_COMMANDS = Object.freeze({
  sticky:          { label: '-sticky', desc: 'Create/remove sticky messages' },
  template:        { label: '/template', desc: 'Create, edit, preview, send & delete templates' },
  say:             { label: '/say', desc: 'Send a message as Dike' },
  'boss-lock':     { label: '/boss-lock · -bl/-bu', desc: 'Lock/unlock server for Guild Boss' },
  d:               { label: '-d', desc: 'Post divider image' },
  hunt:            { label: '-hunt', desc: 'Start/unlock/stop hunt events' },
  v:               { label: '-v', desc: 'Send vouch reminder cards' },
  pending:         { label: '-pending / -vs', desc: 'List pending vouches' },
  banned:          { label: '-banned', desc: 'List active reward-banned players' },
  paid:            { label: '-paid', desc: 'Manually log vouch payment' },
  vouched:         { label: '-vouched', desc: 'Manually mark pending vouch done' },
  'vouch-clear':   { label: '/vouch-clear', desc: 'Clear a pending vouch entry' },
  'daily-check':   { label: '/daily-check · -dailycheck', desc: 'Run daily OwO role check' },
  'weekly-check':  { label: '/weekly-check · -weeklycheck', desc: 'Run weekly 500+ OwO check' },
  'weekly-paid':   { label: '/weekly-paid · -weekly paid', desc: 'Mark weekly 500+ reward paid' },
  w:               { label: '-w / -winner', desc: 'Announce giveaway winners & ticket claim notice' },
  giveaway:        { label: '/giveaway · -gstart/-gdrop', desc: 'Create and manage giveaways & instant drops' },
  minigame:        { label: '/minigame', desc: 'Host Roll the Dice & Guess the Number minigames' },
  spending:        { label: '/spending · -spending', desc: 'View total server payout spending' },
  whois:           { label: '/whois', desc: 'Inspect member info, roles & earnings' },
  'announce-test': { label: '/announce-test', desc: 'Preview Monday hunt payout announcement' },
  'pc-payout':     { label: '/pc-payout · -pcpayout', desc: 'Interactive Pray/Curse payout queue menu' },
  ahelp:           { label: '/ahelp · -ahelp', desc: 'View staff/admin command menu' },
});

function hasCommandAccess(member, cfg, cmdKey) {
  if (!member) return false;
  if (isAuthorized(member, cfg)) return true;
  const key = String(cmdKey || '').toLowerCase();
  if (key === 'boss-lock' && cfg?.boss_role_id && member.roles?.cache?.has(cfg.boss_role_id)) return true;
  const allowedRoles = cfg?.command_access?.[key];
  if (Array.isArray(allowedRoles) && allowedRoles.some(rid => member.roles?.cache?.has(rid))) return true;
  return false;
}

async function tryDelete(msg) {
  try { if (msg?.deletable) await msg.delete(); } catch (_) {}
}

const AMOUNT_TOKEN_REGEX = /(?<![\w.])((?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*(?:mil(?:lion)?|m|k)?)\b/gi;

function stripMarkup(content) {
  return content
    .replace(/<a?:\w+:\d+>/g, ' ')
    .replace(/<@!?\d+>/g, ' ')
    .replace(/<@&\d+>/g, ' ')
    .replace(/<#\d+>/g, ' ')
    .replace(/<t:\d+(?::\w)?>/g, ' ');
}

function stripMarkdownEmphasis(content) {
  return content.replace(/[*_~]/g, '');
}

function parseAmount(str) {
  if (!str) return null;
  const clean = str.replace(/,/g, '').trim();
  const match = clean.match(/^(\d+\.\d+|\.\d+|\d+)\s*(k|mil(?:lion)?|m)?$/i);
  if (!match) return null;
  const value  = parseFloat(match[1]);
  const suffix = (match[2] || '').toLowerCase();
  if (suffix === 'k') return Math.round(value * 1_000);
  if (suffix === 'm' || suffix.startsWith('mil')) return Math.round(value * 1_000_000);
  return Number.isInteger(value) ? value : null;
}

function parseDuration(str) {
  if (!str) return null;
  const match = str.match(/^(\d+)\s*(w|wk|wks|week|weeks|d|day|days|h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)$/i);
  if (!match) return null;
  const value = parseInt(match[1], 10);
  const unit  = match[2].toLowerCase();
  if (unit.startsWith('w')) return value * 7 * 24 * 60 * 60 * 1000;
  if (unit.startsWith('d')) return value * 24 * 60 * 60 * 1000;
  if (unit.startsWith('h')) return value * 60 * 60 * 1000;
  if (unit.startsWith('m')) return value * 60 * 1000;
  if (unit.startsWith('s')) return value * 1000;
  return null;
}

function fmtDuration(ms) {
  if (ms > 0 && ms < 60_000) return `${Math.ceil(ms / 1000)}s`;
  const days = Math.floor(ms / 86_400_000);
  const hrs  = Math.floor((ms % 86_400_000) / 3_600_000);
  const mins = Math.floor((ms % 3_600_000) / 60_000);
  if (days > 0 && hrs > 0) return `${days}d ${hrs}h`;
  if (days > 0) return `${days}d`;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${mins}m`;
}

const MAX_TIMEOUT_MS = 2_147_483_000;
function longSetTimeout(fn, delayMs) {
  if (delayMs <= MAX_TIMEOUT_MS) return setTimeout(fn, Math.max(delayMs, 0));
  return setTimeout(() => longSetTimeout(fn, delayMs - MAX_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

// ── Pacific Time (OwO reset boundary) helpers ───────────────────
const MONTHS_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function getPTDateParts(atMs = Date.now()) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(atMs)).reduce((acc, x) => { acc[x.type] = x.value; return acc; }, {});
  return { y: parseInt(p.year, 10), m: parseInt(p.month, 10), d: parseInt(p.day, 10) };
}

function dayKey(p) {
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

function todayKey(atMs = Date.now()) {
  return dayKey(getPTDateParts(atMs));
}

function listDayKeys(startParts, endParts) {
  const keys = [];
  const cur = new Date(Date.UTC(startParts.y, startParts.m - 1, startParts.d));
  const end = new Date(Date.UTC(endParts.y, endParts.m - 1, endParts.d));
  while (cur <= end) {
    keys.push(`${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, '0')}-${String(cur.getUTCDate()).padStart(2, '0')}`);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return keys;
}

function getCurrentPTMonday(nowMs = Date.now()) {
  const { y, m, d } = getPTDateParts(nowMs);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const daysSinceMon = (dow + 6) % 7;
  const mon = new Date(Date.UTC(y, m - 1, d));
  mon.setUTCDate(mon.getUTCDate() - daysSinceMon);
  return { y: mon.getUTCFullYear(), m: mon.getUTCMonth() + 1, d: mon.getUTCDate(), daysSinceMon };
}

function weekKey(atMs = Date.now()) {
  const mon = getCurrentPTMonday(atMs);
  return `${mon.y}-${String(mon.m).padStart(2, '0')}-${String(mon.d).padStart(2, '0')}`;
}

function getStatRangeKeys(mode, atMs = Date.now()) {
  const today = getPTDateParts(atMs);
  if (mode === 'yesterday') {
    const yest = new Date(Date.UTC(today.y, today.m - 1, today.d));
    yest.setUTCDate(yest.getUTCDate() - 1);
    return [dayKey({ y: yest.getUTCFullYear(), m: yest.getUTCMonth() + 1, d: yest.getUTCDate() })];
  }
  if (mode === 'week') {
    const mon = getCurrentPTMonday(atMs);
    return listDayKeys({ y: mon.y, m: mon.m, d: mon.d }, today);
  }
  if (mode === 'month') {
    return listDayKeys({ y: today.y, m: today.m, d: 1 }, today);
  }
  if (mode === 'lastmonth') {
    let y = today.y, m = today.m - 1;
    if (m < 1) { m = 12; y -= 1; }
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return listDayKeys({ y, m, d: 1 }, { y, m, d: lastDay });
  }
  return [dayKey(today)];
}

function getNextOwoResetAt(fromMs = Date.now()) {
  const from = new Date(fromMs);
  const ptFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
  const parts = ptFmt.formatToParts(from).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  const ptHour = parts.hour === '24' ? 0 : parseInt(parts.hour, 10);
  const isPastMidnightToday = ptHour > 0 || parseInt(parts.minute, 10) > 0 || parseInt(parts.second, 10) > 0;

  let y = parseInt(parts.year, 10), m = parseInt(parts.month, 10), d = parseInt(parts.day, 10);
  if (isPastMidnightToday) {
    const next = new Date(Date.UTC(y, m - 1, d));
    next.setUTCDate(next.getUTCDate() + 1);
    y = next.getUTCFullYear(); m = next.getUTCMonth() + 1; d = next.getUTCDate();
  }

  for (const offsetHours of [7, 8]) {
    const candidateUTC = Date.UTC(y, m - 1, d, offsetHours, 0, 0);
    const check = ptFmt.formatToParts(new Date(candidateUTC)).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
    const checkHour = check.hour === '24' ? '00' : check.hour;
    if (parseInt(check.year) === y && parseInt(check.month) === m && parseInt(check.day) === d &&
        checkHour === '00' && check.minute === '00') {
      return candidateUTC;
    }
  }
  return Date.UTC(y, m - 1, d, 7, 0, 0);
}

function isMondayInPT(atMs = Date.now()) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }).format(new Date(atMs)) === 'Mon';
}

function isWednesdayInPT(atMs = Date.now()) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }).format(new Date(atMs)) === 'Wed';
}

function getNextMondayResetAt(fromMs = Date.now()) {
  let t = getNextOwoResetAt(fromMs);
  for (let i = 0; i < 8 && !isMondayInPT(t); i++) t = getNextOwoResetAt(t + 1000);
  return t;
}

function fmtNclDate(utcDate) {
  return `${utcDate.getUTCDate()} ${MONTHS_SHORT[utcDate.getUTCMonth()]} ${String(utcDate.getUTCFullYear()).slice(-2)}`;
}

function buildNclDates({ y, m, d }) {
  const mon = new Date(Date.UTC(y, m - 1, d));
  const prevMon = new Date(mon.getTime());
  prevMon.setUTCDate(prevMon.getUTCDate() - 7);
  return { a: fmtNclDate(prevMon), b: fmtNclDate(mon), key: `${y}-${m}-${d}` };
}

function getWeekStart() {
  const now = new Date();
  const day = now.getDay();
  const diff = now.getDate() - day + (day === 0 ? -6 : 1);
  const monday = new Date(now.setDate(diff));
  monday.setHours(0, 0, 0, 0);
  return monday.getTime();
}

function getMonthStart() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
}

function getDayStart() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function parseOwOConfirmation(message) {
  const sources = [message.content];
  for (const embed of message.embeds || []) {
    if (embed.description) sources.push(embed.description);
    if (embed.title) sources.push(embed.title);
    if (embed.fields) {
      for (const field of embed.fields) {
        if (field.value) sources.push(field.value);
        if (field.name) sources.push(field.name);
      }
    }
  }

  const patterns = [
    /<@!?(\d{17,20})>\s+sent\s+([\d,]+)\s+cowoncy\s+to\s+<@!?(\d{17,20})>/i,
    /<@!?(\d{17,20})>\s+sent\s+([\d,]+)\s+to\s+<@!?(\d{17,20})>/i,
    /<@!?(\d{17,20})>\s+give\s+([\d,]+)\s+cowoncy\s+to\s+<@!?(\d{17,20})>/i,
  ];

  for (const rawContent of sources) {
    if (!rawContent) continue;
    if (/\b(?:about to give|will give|to confirm this transaction)\b/i.test(rawContent)) continue;
    const content = stripMarkdownEmphasis(rawContent);
    for (const pattern of patterns) {
      const match = content.match(pattern);
      if (match) {
        return {
          staffId: match[1],
          amount: parseInt(match[2].replace(/,/g, ''), 10),
          playerId: match[3],
          source: content.substring(0, 80),
        };
      }
    }
  }
  return null;
}

async function reactWithCustomEmoji(message, cfg, emojiKey, fallbackEmoji = null) {
  const configured = getEmoji(cfg, emojiKey);
  if (configured) {
    try {
      await message.react(configured);
      return true;
    } catch (err) {
      const m = String(configured).match(/^<a?:(\w+):(\d{17,20})>$/);
      if (m) {
        const nameLower = m[1].toLowerCase();
        const guildEmoji = message.guild?.emojis?.cache?.find(e => e.name?.toLowerCase() === nameLower)
          || message.client?.emojis?.cache?.find(e => e.name?.toLowerCase() === nameLower);
        if (guildEmoji) {
          try {
            await message.react(guildEmoji);
            return true;
          } catch (_) {}
        }
      }
      console.warn(`[React] ${emojiKey} (${configured}) failed: ${err.message}. Tip: Discord reactions only allow server custom emojis or Unicode (not Portal App Emojis).`);
    }
  }
  if (fallbackEmoji) {
    try {
      await message.react(fallbackEmoji);
      return true;
    } catch (_) {}
  }
  return false;
}

module.exports = {
  fmt, nf, getEmoji, getStyle, isSoftStyle, isMinimalStyle, isModSystemEnabled, getStyleEmoji, isCustomEmojiBound, parseEmojiObject, swordDivider, loopDivider, spacedTitle, spacedSubtitle, getBanner,
  plainHeader, plainLine, plainSub, plainDivider,
  parseHexColor, formatHexColor, getEmbedColor, getWelcomeColor,
  isOwner, isOwnerOrAdmin, isAuthorized, isBossLockAuthorized, GRANTABLE_COMMANDS, hasCommandAccess, tryDelete, reactWithCustomEmoji,
  AMOUNT_TOKEN_REGEX, stripMarkup, stripMarkdownEmphasis,
  parseAmount, parseDuration, fmtDuration, longSetTimeout,
  getPTDateParts, dayKey, todayKey, weekKey, listDayKeys, getStatRangeKeys,
  getCurrentPTMonday, getNextOwoResetAt, isMondayInPT, isWednesdayInPT, getNextMondayResetAt,
  fmtNclDate, buildNclDates, getWeekStart, getMonthStart, getDayStart,
  parseOwOConfirmation,
};
