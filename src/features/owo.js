'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../../db');
const { OWNER_ID, COLOR_WEEKLY, COLOR_MUTED, COLOR_SUCCESS } = require('../constants');
const {
  fmt, nf, fmtDuration, longSetTimeout, getEmoji, getStyleEmoji, isSoftStyle, isMinimalStyle, getBanner, getEmbedColor,
  spacedTitle, spacedSubtitle, loopDivider, stripMarkdownEmphasis, reactWithCustomEmoji, parseEmojiObject,
  getPTDateParts, dayKey, todayKey, weekKey, listDayKeys, getStatRangeKeys,
  getCurrentPTMonday, getNextOwoResetAt, isMondayInPT,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Section, v2Thumbnail, v2Text, v2Separator, v2Media, v2Container, v2Payload, sendV2,
} = require('../v2');
const { runHuntPayoutAnnouncements } = require('./huntAnnounce');
const { postOrRefreshServerStats } = require('./serverStats');
const { buildVouchPromptCard } = require('./vouch');
const { syncDaily500IfEligible } = require('./economy');

const OWO_COOLDOWN_MS         = 10_000;
const HUNT_STAT_COOLDOWN_MS   = 15_000;
const BATTLE_STAT_COOLDOWN_MS = 15_000;
const MILESTONES              = [50, 100, 500];

const HUNT_CMD_REGEX   = /^(?:owo|w)\s*(?:hunt|catch|h)\b/i;
const BATTLE_CMD_REGEX = /^(?:owo|w)\s*(?:battle|fight|b)\b/i;
const OWO_VERIFY_REGEX = /are you a real human|real human\?|complete (?:your|this|the) captcha|captcha to verify|verify that you are human|please complete this within \d+\s+min|result in a ban|owobot\.com\/captcha|you have been banned for|macros or botting|ten minutes have alread/i;
const OWO_VERIFY_COMPACT_REGEX = /(?:areyouarealhuman|completeyourcaptcha|captchatoverify|verifythatyouarehuman|mayresultinaban|owobotcomcaptcha|youhavebeenbannedfor|macrosorbotting|minuteshavealread)/;

const VERIFY_HOMOGLYPHS = {
  '\u0430': 'a', '\u0410': 'A',
  '\u0435': 'e', '\u0415': 'E',
  '\u0456': 'i', '\u0406': 'I',
  '\u043E': 'o', '\u041E': 'O',
  '\u0440': 'p', '\u0420': 'P',
  '\u0441': 'c', '\u0421': 'C',
  '\u0443': 'y', '\u0423': 'Y',
  '\u0445': 'x', '\u0425': 'X',
  '\u043A': 'k', '\u041A': 'K',
  '\u043C': 'm', '\u041C': 'M',
  '\u043D': 'h', '\u041D': 'H',
  '\u0442': 't', '\u0422': 'T',
  '\u0432': 'b', '\u0412': 'B',
  '\u03B1': 'a', '\u03B5': 'e', '\u03BF': 'o', '\u03C1': 'p', '\u03C5': 'u', '\u03B9': 'i',
  '\u026A': 'i', '\u0261': 'g', '\u0131': 'i', '\u0455': 's', '\u0405': 'S',
};

const reactedVerifyMsgs = new Set();

function normalizeOwOVerifyText(raw) {
  let s = String(raw || '').normalize('NFKC');
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u034F\u061C\u180E\u0300-\u036F]/g, '');
  s = stripMarkdownEmphasis(s);
  s = s.replace(/[^\u0000-\u007F]/g, ch => VERIFY_HOMOGLYPHS[ch] || ch);
  return s.replace(/\s+/g, ' ').trim();
}

function extractOwOText(message) {
  const parts = [];
  if (message.content) parts.push(message.content);
  for (const emb of (message.embeds || [])) {
    if (emb.title) parts.push(emb.title);
    if (emb.description) parts.push(emb.description);
    if (emb.footer?.text) parts.push(emb.footer.text);
    for (const f of (emb.fields || [])) {
      if (f.name) parts.push(f.name);
      if (f.value) parts.push(f.value);
    }
  }
  const walk = (comps) => {
    if (!Array.isArray(comps)) return;
    for (const c of comps) {
      if (!c) continue;
      if (typeof c.content === 'string') parts.push(c.content);
      if (typeof c.label === 'string') parts.push(c.label);
      if (c.accessory) walk([c.accessory]);
      if (Array.isArray(c.components)) walk(c.components);
    }
  };
  if (Array.isArray(message.components)) {
    walk(message.components.map(c => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
  }
  return parts.join('\n');
}

async function handleOwOVerificationMessage(message, cfg) {
  if (!message?.guild) return false;
  if (reactedVerifyMsgs.has(message.id)) return true;

  const full = message.partial ? await message.fetch().catch(() => null) : message;
  if (!full) return false;

  const text = normalizeOwOVerifyText(extractOwOText(full));
  if (!text) return false;

  const compact = text.toLowerCase().replace(/[^a-z0-9]/g, '');
  const matched = OWO_VERIFY_REGEX.test(text) || OWO_VERIFY_COMPACT_REGEX.test(compact);
  if (!matched) return false;

  const ok = await reactWithCustomEmoji(full, cfg, 'modNoPerms', '⚠️');
  if (ok) {
    reactedVerifyMsgs.add(full.id);
    if (reactedVerifyMsgs.size > 500) {
      reactedVerifyMsgs.delete(reactedVerifyMsgs.values().next().value);
    }
  }
  return ok;
}

const owoCooldowns        = new Map();
const huntStatCooldowns   = new Map();
const battleStatCooldowns = new Map();
const owoWeeklyTimers     = new Map();

let owoResetTimer = null;

function countStatCommand(cooldownMap, cooldownMs, guildId, userId, metric) {
  const key  = `${guildId}:${userId}`;
  const last = cooldownMap.get(key) || 0;
  if (Date.now() - last < cooldownMs) return;
  cooldownMap.set(key, Date.now());
  DB.addStatEvent(guildId, userId, todayKey(), metric);
}

function milestoneMessage(milestone, displayName, cfg) {
  const icon = getEmoji(cfg, 'milestone');
  if (milestone === 50)  return `${icon} | ${displayName}, you just reached **50** daily OwOs!`;
  if (milestone === 100) return `${icon} | ${displayName}, you just reached **100** daily OwOs! keep grinding.`;
  if (milestone === 500) return `${icon} | ${displayName}, you just reached **500** daily OwOs! You are now one of the top grinders in server, keep up the grind to stay on top and earn **top grinder role**.`;
  return null;
}

async function handleOwoSay(message, cfg) {
  const guildId = message.guild.id;
  const userId  = message.author.id;

  if (DB.isCategoryIgnored(guildId, 'owotracking', message.channel.id)) return;

  const key  = `${guildId}:${userId}`;
  const last = owoCooldowns.get(key) || 0;
  if (Date.now() - last < OWO_COOLDOWN_MS) return;

  owoCooldowns.set(key, Date.now());

  const tKey  = todayKey();
  const wKey  = weekKey();
  const entry = DB.incrementOwo(guildId, userId, message.author.username, tKey);
  DB.incrementOwoWeekly(guildId, userId, message.author.username, wKey);
  DB.addStatEvent(guildId, userId, tKey, 'owo');

  let member = message.member;
  for (const milestone of MILESTONES) {
    const flag = milestone === 50 ? 'has50' : milestone === 100 ? 'has100' : 'has500';
    if (entry.count >= milestone && !entry[flag]) {
      DB.markOwoMilestone(guildId, userId, milestone);
      const text = milestoneMessage(milestone, `**${message.author.username}**`, cfg);
      if (text) await message.reply({ content: text }).catch(() => {});

      const roleField = milestone === 50 ? 'daily50_role_id' : milestone === 100 ? 'daily100_role_id' : 'daily500_role_id';
      const roleId = cfg?.[roleField];
      if (roleId) {
        const role = message.guild.roles.cache.get(roleId)
          || await message.guild.roles.fetch(roleId).catch(() => null);
        if (!member) member = await message.guild.members.fetch(userId).catch(() => null);
        if (role && member && !member.roles.cache.has(role.id)) {
          await member.roles.add(role).catch(err => console.error(`[Owo] Failed awarding ${roleField} to ${userId}:`, err.message));
        }
      }
    }
  }
}

async function runOwoResetForGuild(guild, resetAt = Date.now()) {
  const cfg        = DB.getConfig(guild.id);
  const currentDay = todayKey(resetAt);

  const allRows    = DB.getOwoLeaderboard(guild.id);
  const rows       = allRows.filter(r => !r.last_counted_day || r.last_counted_day < currentDay);
  const qualifiers = rows.filter(r => r.count >= 500).slice(0, 3);
  const newTopgIds = new Set(qualifiers.map(q => q.user_id));

  if (cfg?.daily50_role_id || cfg?.daily100_role_id || cfg?.daily500_role_id || cfg?.topg_role_id) {
    await guild.members.fetch().catch(err => console.error(`[Owo] members.fetch failed:`, err.message));
  }

  for (const [label, roleId] of [
    ['daily50',  cfg?.daily50_role_id],
    ['daily100', cfg?.daily100_role_id],
    ['daily500', cfg?.daily500_role_id],
  ]) {
    if (!roleId) continue;
    const role = guild.roles.cache.get(roleId) || await guild.roles.fetch(roleId).catch(() => null);
    if (!role) continue;
    for (const member of [...role.members.values()]) {
      await member.roles.remove(role, 'Daily OwO reset').catch(err =>
        console.error(`[Owo] Failed lifting ${label} from ${member.id}:`, err.message)
      );
    }
  }

  if (cfg?.topg_role_id) {
    const role = guild.roles.cache.get(cfg.topg_role_id) || await guild.roles.fetch(cfg.topg_role_id).catch(() => null);
    if (role) {
      for (const member of [...role.members.values()]) {
        if (!newTopgIds.has(member.id)) {
          await member.roles.remove(role, 'Daily top grinder update').catch(() => {});
        }
      }
      for (const q of qualifiers) {
        if (role.members.has(q.user_id)) continue;
        const member = await guild.members.fetch(q.user_id).catch(() => null);
        if (member) await member.roles.add(role, 'Daily top grinder').catch(() => {});
      }
    }
  }

  if (rows.length && cfg?.owolb_channel_id) {
    const ch = guild.channels.cache.get(cfg.owolb_channel_id)
      || await guild.channels.fetch(cfg.owolb_channel_id).catch(() => null);
    if (ch) {
      const showVerified = cfg?.verified_grind_enabled !== false;
      const yestDate = new Date(resetAt);
      yestDate.setUTCDate(yestDate.getUTCDate() - 1);
      const yestKey   = dayKey(getPTDateParts(yestDate.getTime()));
      const estIcon   = getEmoji(cfg, 'estimate');
      const top10     = rows.slice(0, 10);
      const rankIcons = [getEmoji(cfg, 'crown'), getEmoji(cfg, 'sparkle'), getEmoji(cfg, 'starOut')];
      const lines     = top10.map((r, i) => {
        const icon = i < 3 ? rankIcons[i] : `\`${String(i + 1).padStart(2, '0')}.\``;
        const v = showVerified ? DB.getVerifiedGrindSummaryForDays(guild.id, r.user_id, [yestKey]) : null;
        const vLine = v && v.sectionCount > 0
          ? `\n> ${estIcon} \`${nf(v.totalRegistered)}\` registered · **${v.sectionCount}** sec`
          : '';
        return `${icon}   <@${r.user_id}>   ⋮   **${nf(r.count)}** ${showVerified ? 'typed ' : ''}OwO${r.count !== 1 ? 's' : ''}${vLine}`;
      });
      await sendV2(ch, v2Panel({
        title: spacedTitle(cfg, "Yesterday's Top Grinders", 'crown'),
        subtitle: spacedSubtitle(cfg, 'Daily Milestone Recap'),
        bannerUrl: getBanner(cfg, 'leaderboard'),
        dividerUrl: getBanner(cfg, 'divider'),
        body: lines.join('\n'),
        footer: `Reset <t:${Math.floor(resetAt / 1000)}:f>`,
        accentColor: getEmbedColor(cfg),
      }), { allowedMentions: { parse: [] } });
    }
  }

  DB.clearOwoCounts(guild.id);
  DB.resetVerifiedGrindForPeriod(guild.id, currentDay);
  DB.setConfigField(guild.id, 'owo_last_reset_day', currentDay);
  if (cfg?.server_stats_channel_id) {
    await postOrRefreshServerStats(guild, cfg.server_stats_channel_id).catch(() => {});
  }
  console.log(`[Owo] Daily reset complete — guild ${guild.id}: ${rows.length} cleared, ${qualifiers.length} topg`);
}

async function executeOwoWeeklyExpiry(client, entry) {
  try {
    const guild = client.guilds.cache.get(entry.guild_id);
    if (!guild) { DB.deleteOwoWeeklyPending(entry.id); return; }
    const cfg = DB.getConfig(entry.guild_id);

    const member = await guild.members.fetch(entry.user_id).catch(() => null);
    const role   = cfg?.owoweekly_role_id
      ? (guild.roles.cache.get(cfg.owoweekly_role_id) || await guild.roles.fetch(cfg.owoweekly_role_id).catch(() => null))
      : null;
    if (member && role && member.roles.cache.has(role.id)) {
      await member.roles.remove(role, 'Weekly 500+ OwO role duration expired, unpaid').catch(() => {});
    }

    if (cfg?.owoweekly_log_channel_id) {
      const ch = guild.channels.cache.get(cfg.owoweekly_log_channel_id)
        || await guild.channels.fetch(cfg.owoweekly_log_channel_id).catch(() => null);
      if (ch) {
        await sendV2(ch, v2Panel({
          title: '⏱️  Weekly 500+ Role Expired',
          body: `**Player** ⋮ <@${entry.user_id}>\n**Reason** ⋮ Duration elapsed without \`/weekly-paid\``,
          footer: `Expired <t:${Math.floor(Date.now() / 1000)}:f>`,
          accentColor: COLOR_MUTED,
        }), { allowedMentions: { parse: [] } });
      }
    }

    DB.markOwoWeeklyHandled(entry.guild_id, entry.user_id, weekKey(entry.granted_at || Date.now()), 'expired');
    DB.deleteOwoWeeklyPending(entry.id);
    owoWeeklyTimers.delete(entry.id);
  } catch (err) {
    console.error('[OwoWeekly] Expiry error:', err);
  }
}

function scheduleOwoWeeklyExpiry(client, entry) {
  if (owoWeeklyTimers.has(entry.id)) clearTimeout(owoWeeklyTimers.get(entry.id));
  const delay = Math.max(entry.deadline - Date.now(), 0);
  const timer = longSetTimeout(() => executeOwoWeeklyExpiry(client, entry), delay);
  owoWeeklyTimers.set(entry.id, timer);
}

function cancelOwoWeeklyExpiry(id) {
  if (owoWeeklyTimers.has(id)) {
    clearTimeout(owoWeeklyTimers.get(id));
    owoWeeklyTimers.delete(id);
  }
}

async function runWeeklyOwoResetForGuild(client, guild, resetAt = Date.now()) {
  const cfg         = DB.getConfig(guild.id);
  const currentWeek = weekKey(resetAt);
  const allRows     = DB.getOwoWeeklyLeaderboard(guild.id);
  const rows        = allRows.filter(r => !r.last_week_key || r.last_week_key < currentWeek);
  const qualifiers  = rows.filter(r => r.count >= 500);

  if (cfg?.owoweekly_role_id && qualifiers.length) {
    await guild.members.fetch().catch(err => console.error(`[OwoWeekly] members.fetch failed:`, err.message));
    const role = guild.roles.cache.get(cfg.owoweekly_role_id)
      || await guild.roles.fetch(cfg.owoweekly_role_id).catch(() => null);
    if (role) {
      const durationMs = DB.getOwoWeeklyDuration(guild.id);
      for (const q of qualifiers) {
        if (DB.getOwoWeeklyPendingForPlayer(guild.id, q.user_id)) continue;
        const member = await guild.members.fetch(q.user_id).catch(() => null);
        if (!member) continue;
        await member.roles.add(role, 'Weekly 500+ OwOs').catch(() => {});
        const deadline = Date.now() + durationMs;
        const id = DB.addOwoWeeklyPending({
          guildId: guild.id, userId: q.user_id, userName: q.user_name, deadline,
        });
        scheduleOwoWeeklyExpiry(client, {
          id, guild_id: guild.id, user_id: q.user_id, user_name: q.user_name, deadline,
        });
      }
    }
  }

  if (cfg?.owolb_channel_id) {
    const ch = guild.channels.cache.get(cfg.owolb_channel_id)
      || await guild.channels.fetch(cfg.owolb_channel_id).catch(() => null);
    if (ch) {
      const rankIcons = [getEmoji(cfg, 'crown'), getEmoji(cfg, 'sparkle'), getEmoji(cfg, 'starOut')];
      const body = qualifiers.length
        ? qualifiers.slice(0, 25).map((r, i) => {
            const icon = i < 3 ? rankIcons[i] : `\`${String(i + 1).padStart(2, '0')}.\``;
            return `${icon}   <@${r.user_id}>   ⋮   **${nf(r.count)}** OwO${r.count !== 1 ? 's' : ''}`;
          }).join('\n')
        : `${getEmoji(cfg, 'sparkle')}   No one reached 500 OwOs this week.`;
      await sendV2(ch, v2Panel({
        title: spacedTitle(cfg, 'Weekly Grinders — 500+ OwOs', 'milestone'),
        subtitle: spacedSubtitle(cfg, 'Weekly Leaderboard'),
        bannerUrl: getBanner(cfg, 'leaderboard'),
        dividerUrl: getBanner(cfg, 'divider'),
        body,
        footer: `${qualifiers.length} player${qualifiers.length !== 1 ? 's' : ''} qualified this week`,
        accentColor: COLOR_WEEKLY,
      }), { allowedMentions: { parse: [] } });
    }
  }

  DB.clearOwoWeekly(guild.id);
  const monParts = getCurrentPTMonday(resetAt);
  const prevMon = new Date(Date.UTC(monParts.y, monParts.m - 1, monParts.d - 7));
  const prevWeek = dayKey({ y: prevMon.getUTCFullYear(), m: prevMon.getUTCMonth() + 1, d: prevMon.getUTCDate() });
  DB.pruneOwoWeeklyHandled(guild.id, [currentWeek, prevWeek]);
  DB.setConfigField(guild.id, 'owo_last_reset_week', currentWeek);

  await sendWeeklyGrinderResetDm(client, guild, resetAt).catch(err =>
    console.error(`[OwoWeekly] Failed sending owner grinder payout DM for ${guild.id}:`, err.message)
  );
}

const LB_MONTH_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function buildWeeklyGrinderResetDmData(guild, resetAt = Date.now()) {
  const cfg = DB.getConfig(guild.id);
  const nowMon = getCurrentPTMonday(resetAt);
  const prevMonDate = new Date(Date.UTC(nowMon.y, nowMon.m - 1, nowMon.d - 7));
  const prevSunDate = new Date(Date.UTC(nowMon.y, nowMon.m - 1, nowMon.d - 1));
  const prevMonParts = { y: prevMonDate.getUTCFullYear(), m: prevMonDate.getUTCMonth() + 1, d: prevMonDate.getUTCDate() };
  const prevSunParts = { y: prevSunDate.getUTCFullYear(), m: prevSunDate.getUTCMonth() + 1, d: prevSunDate.getUTCDate() };

  const startCmd = `-${LB_MONTH_ABBR[prevMonParts.m - 1]} ${prevMonParts.d}`;
  const endCmd = `-${LB_MONTH_ABBR[prevSunParts.m - 1]} ${prevSunParts.d}`;
  const lbCommand = `-lb ${startCmd} ${endCmd}`;
  const lbRowoCommand = `-lb ${startCmd} ${endCmd} rowo`;
  const prevWeekKeys = listDayKeys(prevMonParts, prevSunParts);

  const userIds = new Set(DB.getVerifiedGrindUserIdsForDays(guild.id, prevWeekKeys));
  const typedMap = DB.getAllGuildOwoCountsForKeys(guild.id, prevWeekKeys);
  for (const uid of typedMap.keys()) userIds.add(uid);

  const standings = [];
  for (const uid of userIds) {
    const v = DB.getVerifiedGrindSummaryForDays(guild.id, uid, prevWeekKeys);
    const typed = typedMap.get(uid) || 0;
    if ((v?.totalRegistered || 0) > 0) {
      standings.push({
        id: uid,
        rowo: v.totalRegistered || 0,
        sections: v.sectionCount || 0,
        typed,
      });
    }
  }
  standings.sort((a, b) => b.rowo - a.rowo || b.typed - a.typed);

  const est = getEmoji(cfg, 'estimate') || '📊';
  const cw = getEmoji(cfg, 'cowoncy') || '🪙';
  const ok = getEmoji(cfg, 'checkBlk') || '✅';
  const no = getEmoji(cfg, 'cross') || '❌';
  const top10 = standings.slice(0, 10);

  const topLines = top10.length
    ? top10.map((r, i) => {
        const rank = i + 1;
        let note;
        if (rank === 1) {
          note = r.rowo >= 3500 ? `${ok} **1.5M** ${cw}` : `${no} *below 3,500 rOwO*`;
        } else if (rank === 2) {
          note = r.rowo >= 3500 ? `${ok} **1M** ${cw}` : `${no} *below 3,500 rOwO*`;
        } else {
          note = r.rowo >= 1000 ? `${ok} *Roll eligible (1,000+)*` : `${no} *below 1,000 rOwO*`;
        }
        return `\`${String(rank).padStart(2, '0')}.\` <@${r.id}> — ${est} **${nf(r.rowo)}** rOwO · ${note}`;
      }).join('\n')
    : '*No verified Registered OwO sections recorded last week.*';

  const startTs = Math.floor(Date.UTC(prevMonParts.y, prevMonParts.m - 1, prevMonParts.d, 12) / 1000);
  const endTs = Math.floor(Date.UTC(prevSunParts.y, prevSunParts.m - 1, prevSunParts.d, 12) / 1000);
  const weekRangeLabel = `<t:${startTs}:D> – <t:${endTs}:D>`;

  const panels = v2Panel({
    title: spacedTitle(cfg, 'Weekly Grinder Event Reset', 'crown'),
    subtitle: spacedSubtitle(cfg, `${guild.name} · Payout Reminder`),
    sections: [
      `**Quick Leaderboard Commands**\n` +
      `• Week: ${weekRangeLabel}\n` +
      `• Command: \`${lbCommand}\` *(tap **Sort: rOwO**)*\n` +
      `• Direct rOwO sort: \`${lbRowoCommand}\``,
      `**Top 10 Registered OwO (${standings.length} grinders)**\n${topLines}\n\n` +
      `-# #1: **1.5M** & #2: **1M** (min **3,500 rOwO**) · Run \`w roll 10\` 3x for **#3–#10** (**250K / 150K / 100K**, min **1,000 rOwO**, reroll 1–2/repeats)`,
    ],
    footer: `Weekly reset <t:${Math.floor(resetAt / 1000)}:f>`,
    accentColor: COLOR_WEEKLY,
  });

  return {
    lbCommand,
    lbRowoCommand,
    prevWeekKeys,
    standings,
    panels,
  };
}

async function sendWeeklyGrinderResetDm(client, guild, resetAt = Date.now()) {
  const cfg = DB.getConfig(guild.id);
  const currentWeek = weekKey(resetAt);
  if (cfg?.grinder_dm_last_week === currentWeek) return false;
  if (cfg?.verified_grind_enabled === false) return false;

  const ownerId = OWNER_ID || guild.ownerId;
  if (!ownerId) return false;

  const data = buildWeeklyGrinderResetDmData(guild, resetAt);
  const hasGrinderSetup = Boolean(cfg?.panel_grinder_channel_id || cfg?.owolb_channel_id || cfg?.hunt_announce_channel_id);
  if (!hasGrinderSetup && !data.standings.length) return false;

  const owner = await client.users.fetch(ownerId).catch(() => null);
  if (!owner) return false;

  const sent = await sendV2(owner, data.panels, { allowedMentions: { parse: [] } }).catch(() => null);
  if (!sent) return false;

  DB.setConfigField(guild.id, 'grinder_dm_last_week', currentWeek);
  console.log(`[OwoWeekly] Sent grinder payout DM to ${ownerId} for guild ${guild.id} (${data.lbCommand})`);
  return true;
}

async function runOwoReset(client, resetAt = Date.now()) {
  console.log('[Owo] Running daily reset across all guilds...');
  for (const guild of client.guilds.cache.values()) {
    await runOwoResetForGuild(guild, resetAt).catch(err => console.error(`[Owo] Reset failed for ${guild.id}:`, err));
  }

  const cutoff = new Date(resetAt);
  cutoff.setUTCDate(cutoff.getUTCDate() - 60);
  const cutoffKey = dayKey(getPTDateParts(cutoff.getTime()));
  DB.pruneDailyStats(cutoffKey);
  DB.pruneMessageStats(cutoffKey);
  DB.pruneVerifiedGrindSections(cutoffKey);
  DB.pruneWelcomeSent();

  if (isMondayInPT(resetAt)) {
    for (const guild of client.guilds.cache.values()) {
      await runWeeklyOwoResetForGuild(client, guild, resetAt).catch(err => console.error(`[OwoWeekly] Reset failed for ${guild.id}:`, err));
    }
    await runHuntPayoutAnnouncements(client, resetAt);
  }
}

async function catchUpOwoResets(client) {
  const curDay  = todayKey();
  const curWeek = weekKey();
  for (const guild of client.guilds.cache.values()) {
    const cfg = DB.getConfig(guild.id);
    if (cfg?.owo_last_reset_day !== curDay) {
      const hasOldDaily = DB.getOwoLeaderboard(guild.id).some(r => !r.last_counted_day || r.last_counted_day < curDay);
      const hasDailyRoles = !!(cfg?.daily50_role_id || cfg?.daily100_role_id || cfg?.daily500_role_id || cfg?.topg_role_id);
      if (hasOldDaily || (cfg?.owo_last_reset_day && hasDailyRoles)) {
        await runOwoResetForGuild(guild, Date.now()).catch(err => console.error('[Owo] Catch-up error:', err));
      } else {
        DB.setConfigField(guild.id, 'owo_last_reset_day', curDay);
      }
    }
    if (cfg?.owo_last_reset_week !== curWeek) {
      const hasOldWeekly = DB.getOwoWeeklyLeaderboard(guild.id).some(r => !r.last_week_key || r.last_week_key < curWeek);
      if (hasOldWeekly) {
        await runWeeklyOwoResetForGuild(client, guild, Date.now()).catch(err => console.error('[OwoWeekly] Catch-up error:', err));
      } else {
        DB.setConfigField(guild.id, 'owo_last_reset_week', curWeek);
      }
    }
  }
}

function scheduleOwoReset(client) {
  if (owoResetTimer) clearTimeout(owoResetTimer);
  const nextAt = getNextOwoResetAt();
  const delay  = Math.max(nextAt - Date.now(), 1000);
  console.log(`[Owo] Next daily reset: ${new Date(nextAt).toISOString()} (in ${fmtDuration(delay)})`);
  owoResetTimer = longSetTimeout(async () => {
    await runOwoReset(client, nextAt);
    scheduleOwoReset(client);
  }, delay);
}

async function restoreOwoWeeklyTimers(client) {
  const owoWeeklyPending = DB.getAllOwoWeeklyPending();
  let restored = 0, expired = 0;
  for (const e of owoWeeklyPending) {
    if (e.deadline <= Date.now()) { await executeOwoWeeklyExpiry(client, e); expired++; }
    else { scheduleOwoWeeklyExpiry(client, e); restored++; }
  }
  console.log(`🔔 Timers — owoweekly role: ${restored} active, ${expired} expired`);
}

// ── -s Stats Card (Mobile & PC clean Components V2) ──────────────
const STATS_PERIOD_LABEL = { today: 'Today', week: 'This Week', month: 'This Month', lastmonth: 'Last Month' };

function buildStatsRow(activeMode, showPrevMonth, disabled = false, cfg = null) {
  const minimal = isMinimalStyle(cfg);
  const modes = minimal
    ? [['today', 'today'], ['week', 'week'], ['month', 'month']]
    : [['today', 'Today'], ['week', 'Week'], ['month', 'Month']];
  if (showPrevMonth) modes.push(['lastmonth', minimal ? 'prev month' : 'Prev Month']);
  const activeStyle = (isSoftStyle(cfg) || minimal) ? ButtonStyle.Primary : ButtonStyle.Danger;
  return new ActionRowBuilder().addComponents(
    modes.map(([id, label]) =>
      new ButtonBuilder().setCustomId(`stats_${id}`).setLabel(label)
        .setStyle(id === activeMode ? activeStyle : ButtonStyle.Secondary)
        .setDisabled(disabled)
    )
  );
}

function buildStatsComponents(guildId, targetUser, mode, showPrevMonth, disabled = false) {
  const cfg        = DB.getConfig(guildId);
  const minimal    = isMinimalStyle(cfg);
  const keys       = getStatRangeKeys(mode);
  const totals     = DB.getStatsForDays(guildId, targetUser.id, keys);
  const row        = buildStatsRow(mode, showPrevMonth, disabled, cfg);
  const period     = STATS_PERIOD_LABEL[mode] || 'Today';
  const sp         = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const verifiedOn = cfg?.verified_grind_enabled !== false;
  const estIcon    = getEmoji(cfg, 'estimate');
  const regSummary = verifiedOn ? DB.getVerifiedGrindSummaryForDays(guildId, targetUser.id, keys) : null;

  if (minimal) {
    const regLine = verifiedOn
      ? `\n**registered owo**  ·  \`${nf(regSummary?.totalRegistered || 0)}\` ${estIcon}`
      : '';
    return [v2Container([
      v2Section(
        [
          `**${targetUser.username}'s stats**`,
          `-# ${period.toLowerCase()}`,
        ],
        v2Thumbnail(targetUser.displayAvatarURL({ extension: 'png', size: 256 }))
      ),
      v2Separator(false, 1),
      v2Text(
        `**owo**  ·  \`${nf(totals.owo)}\`   |   **hunt**  ·  \`${nf(totals.hunt)}\`   |   **battle**  ·  \`${nf(totals.battle)}\`` +
        regLine
      ),
      v2Separator(false, 1),
      v2Text(`-# for detailed info, run \`-profile\``),
      v2Separator(true, 1),
      row.toJSON(),
    ], getEmbedColor(cfg))];
  }

  const regLine    = verifiedOn
    ? `\n${sp}   **Registered OwO**   ⋮   \`${nf(regSummary?.totalRegistered || 0)}\` ${estIcon}`
    : '';

  return [v2Container([
    v2Section(
      [
        `## ${spacedTitle(cfg, `${targetUser.username}'s Stats`, 'crown')}`,
        `> ${spacedSubtitle(cfg, period)}`,
      ],
      v2Thumbnail(targetUser.displayAvatarURL({ extension: 'png', size: 256 }))
    ),
    v2Separator(true, 1),
    v2Text(
      `${sp}   **OwO**   ⋮   \`${nf(totals.owo)}\`\n` +
      `${sp}   **Hunt**   ⋮   \`${nf(totals.hunt)}\`\n` +
      `${sp}   **Battle**   ⋮   \`${nf(totals.battle)}\`` +
      regLine +
      `\n\n${loopDivider(cfg)}`
    ),
    v2Separator(true, 1),
    v2Text(`-# ${sp} For detailed information, type \`-profile\``),
    v2Separator(true, 1),
    row.toJSON(),
  ], getEmbedColor(cfg))];
}

async function sendStatsCard(message, targetUser, initialMode, showPrevMonth) {
  let mode = initialMode;
  const sent = await sendV2(message.channel, buildStatsComponents(message.guild.id, targetUser, mode, showPrevMonth));
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 120_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== message.author.id) {
      return i.reply({ content: "This isn't your stat card — run `-s` yourself to get your own.", ephemeral: true }).catch(() => {});
    }
    mode = i.customId.slice('stats_'.length);
    await i.update(v2Payload(buildStatsComponents(message.guild.id, targetUser, mode, showPrevMonth))).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(buildStatsComponents(message.guild.id, targetUser, mode, showPrevMonth, true))).catch(() => {});
  });
}

// ── -lb Leaderboards (Mobile & PC clean Components V2) ──────────
const LB_TITLES = { today: 'Daily', yesterday: "Yesterday's", week: 'Weekly', month: 'Monthly', lastmonth: 'Last Month', daterange: 'Custom Range' };
const lbCache = new Map();
const lbMembersFetchedAt = new Map();

function clearOwoLbCache(guildId) {
  const prefix = `${guildId}:`;
  for (const key of [...lbCache.keys()]) {
    if (key.startsWith(prefix)) lbCache.delete(key);
  }
}

function sortLeaderboardRows(rows, sortBy = 'owo') {
  const list = [...(rows || [])];
  if (sortBy === 'rowo') {
    list.sort((a, b) =>
      ((b.verified?.totalRegistered || 0) - (a.verified?.totalRegistered || 0))
      || (b.owo - a.owo)
      || ((b.hunt + b.battle) - (a.hunt + a.battle))
    );
  } else {
    list.sort((a, b) =>
      (b.owo - a.owo)
      || ((b.verified?.totalRegistered || 0) - (a.verified?.totalRegistered || 0))
      || ((b.hunt + b.battle) - (a.hunt + a.battle))
    );
  }
  return list;
}

async function collectLeaderboardRows(guild, mode, customKeys = null, sortBy = 'owo') {
  const cfg = DB.getConfig(guild.id);
  const verifiedOn = cfg?.verified_grind_enabled !== false;
  const ck = mode === 'daterange'
    ? `${guild.id}:daterange:${(customKeys || []).join(',')}`
    : `${guild.id}:${mode}`;
  const cached = lbCache.get(ck);
  if (cached && Date.now() - cached.at < 30_000) return sortLeaderboardRows(cached.rows, sortBy);

  if (Date.now() - (lbMembersFetchedAt.get(guild.id) || 0) > 10 * 60 * 1000) {
    lbMembersFetchedAt.set(guild.id, Date.now());
    await guild.members.fetch().catch(() => {});
  }

  const keys  = customKeys || getStatRangeKeys(mode);
  const names = new Map();
  for (const m of guild.members.cache.values()) if (!m.user.bot) names.set(m.id, m.user.username);
  for (const r of [...DB.getOwoLeaderboard(guild.id), ...DB.getOwoWeeklyLeaderboard(guild.id)]) {
    if (!names.has(r.user_id)) names.set(r.user_id, r.user_name || r.username || r.user_id);
  }
  if (verifiedOn) {
    for (const uid of DB.getVerifiedGrindUserIdsForDays(guild.id, keys)) {
      if (!names.has(uid)) names.set(uid, uid);
    }
  }

  const rows = [];
  for (const [id, name] of names) {
    const t = DB.getStatsForDays(guild.id, id, keys);
    const v = verifiedOn ? DB.getVerifiedGrindSummaryForDays(guild.id, id, keys) : null;
    if ((t.owo || 0) + (t.hunt || 0) + (t.battle || 0) > 0 || (v && v.sectionCount > 0)) {
      rows.push({
        id,
        name,
        owo: t.owo || 0,
        hunt: t.hunt || 0,
        battle: t.battle || 0,
        ...(v ? { verified: v } : {}),
      });
    }
  }
  lbCache.set(ck, { at: Date.now(), rows });
  return sortLeaderboardRows(rows, sortBy);
}

function lbDateLabel(mode, customKeys = null) {
  const keys = customKeys || getStatRangeKeys(mode);
  const ts = (k) => { const [y, m, d] = k.split('-').map(Number); return Math.floor(Date.UTC(y, m - 1, d, 12) / 1000); };
  if (keys.length === 1) return `<t:${ts(keys[0])}:D>`;
  return `<t:${ts(keys[0])}:D> – <t:${ts(keys[keys.length - 1])}:D>`;
}

function buildLeaderboardComponents(guildId, mode, rows, page, disabled = false, customKeys = null, highlightedUserId = null, sortBy = 'owo') {
  const cfg          = DB.getConfig(guildId);
  const minimal      = isMinimalStyle(cfg);
  const verifiedOn   = cfg?.verified_grind_enabled !== false;
  const activeSort   = verifiedOn && sortBy === 'rowo' ? 'rowo' : 'owo';
  const showVerified = verifiedOn && (mode !== 'today' || activeSort === 'rowo');
  const pageSize     = 8;
  const totalPages   = Math.max(1, Math.ceil(rows.length / pageSize));
  const sum          = (k) => rows.reduce((a, r) => a + r[k], 0);
  const rankIcons    = [
    getEmoji(cfg, 'lb1'),
    getEmoji(cfg, 'lb2'),
    getEmoji(cfg, 'lb3'),
  ];
  const estIcon  = getEmoji(cfg, 'estimate');

  const slice = rows.slice(page * pageSize, page * pageSize + pageSize);
  const lines = slice.length
    ? slice.map((r, i) => {
        const rank = page * pageSize + i;
        const icon = rank < 3 ? rankIcons[rank] : `\`${String(rank + 1).padStart(2, '0')}.\``;
        const namePart = r.id === highlightedUserId
          ? (minimal ? `› **${r.name}** *(you)*` : `➤ ***${r.name}*** *(You)*`)
          : `**${r.name}**`;
        if (!showVerified) {
          return `${icon}   ${namePart}\n${minimal ? '·' : '›'} \`${nf(r.owo)}\` owo · \`${nf(r.hunt)}\` hunt · \`${nf(r.battle)}\` battle`;
        }
        const v = r.verified;
        if (activeSort === 'rowo') {
          if (v && v.sectionCount > 0) {
            const secChips = v.sections.slice(0, 4).map(s => `+${nf(s.registered)}`).join(' · ');
            const moreTxt = v.sections.length > 4 ? ` *+${v.sections.length - 4}*` : '';
            return `${icon}   ${namePart}\n` +
              `${minimal ? '·' : '›'} ${estIcon} **\`${nf(v.totalRegistered)}\` rOwO** · **${v.sectionCount}** sec` +
              (secChips ? `\n-# ${secChips}${moreTxt}` : '') +
              `\n${minimal ? '·' : '›'} \`${nf(r.owo)}\` typed owo · \`${nf(r.hunt)}\` hunt · \`${nf(r.battle)}\` battle`;
          }
          return `${icon}   ${namePart}\n` +
            `${minimal ? '·' : '›'} ${estIcon} \`0\` rOwO · \`${nf(r.owo)}\` typed owo · \`${nf(r.hunt)}\` hunt · \`${nf(r.battle)}\` battle`;
        }
        let vLine;
        if (v && v.sectionCount > 0) {
          const secChips = v.sections.slice(0, 4).map(s => `+${nf(s.registered)}`).join(' · ');
          const moreTxt = v.sections.length > 4 ? ` *+${v.sections.length - 4}*` : '';
          vLine =
            `\n${minimal ? '·' : '›'} ${estIcon} \`${nf(v.totalRegistered)}\` registered · **${v.sectionCount}** sec` +
            (secChips ? `\n-# ${secChips}${moreTxt}` : '');
        } else {
          vLine = `\n${minimal ? '·' : '›'} ${estIcon} ${minimal ? '*no verified sections*' : '*No verified sections*'}`;
        }
        return `${icon}   ${namePart}\n${minimal ? '·' : '›'} \`${nf(r.owo)}\` typed owo · \`${nf(r.hunt)}\` hunt · \`${nf(r.battle)}\` battle${vLine}`;
      }).join('\n\n')
    : (minimal ? 'no activity tracked yet' : `${getStyleEmoji(cfg, 'sparkle', 'softStarsTrio')}   No activity tracked yet.`);

  const actionButtons = [
    new ButtonBuilder().setCustomId('lb_myrank').setLabel(minimal ? 'my rank' : 'My Rank').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
  ];
  if (verifiedOn) {
    const sortBtn = new ButtonBuilder()
      .setCustomId('lb_sort')
      .setLabel(activeSort === 'rowo' ? (minimal ? 'sort: owo' : 'Sort: OwO') : (minimal ? 'sort: rowo' : 'Sort: rOwO'))
      .setStyle(activeSort === 'rowo' ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled);
    const estObj = parseEmojiObject(estIcon);
    if (estObj) sortBtn.setEmoji(estObj);
    actionButtons.push(sortBtn);
  }
  const myRank = new ActionRowBuilder().addComponents(...actionButtons);
  const nav = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('lb_first').setLabel(minimal ? '«' : '⏮').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page === 0),
    new ButtonBuilder().setCustomId('lb_prev').setLabel(minimal ? '‹' : '◀').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page === 0),
    new ButtonBuilder().setCustomId('lb_page').setLabel(`${page + 1}/${totalPages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId('lb_next').setLabel(minimal ? '›' : '▶').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page >= totalPages - 1),
    new ButtonBuilder().setCustomId('lb_last').setLabel(minimal ? '»' : '⏭').setStyle(ButtonStyle.Secondary).setDisabled(disabled || page >= totalPages - 1),
  );

  let verifiedHeaderLine = '';
  if (showVerified) {
    let vTotal = 0, vSec = 0;
    for (const r of rows) {
      if (!r.verified) continue;
      vTotal += r.verified.totalRegistered || 0;
      vSec += r.verified.sectionCount || 0;
    }
    verifiedHeaderLine = minimal
      ? `\n-# **verified**  ·  ${estIcon} \`${nf(vTotal)}\` registered · ${vSec} sec`
      : `\n> **Verified** ⋮ ${estIcon} \`${nf(vTotal)}\` registered · **${vSec}** section${vSec === 1 ? '' : 's'}`;
  }

  if (minimal) {
    const inner = [
      v2Text(
        `${getEmoji(cfg, 'seal')}   **${LB_TITLES[mode].toLowerCase()} leaderboard**${activeSort === 'rowo' ? '  ·  *sorted by rowo*' : ''}\n` +
        `-# **${showVerified ? 'typed' : 'totals'}**  ·  \`${nf(sum('owo'))}\` owo · \`${nf(sum('hunt'))}\` hunt · \`${nf(sum('battle'))}\` battle` +
        verifiedHeaderLine +
        `\n-# **date**  ·  ${lbDateLabel(mode, customKeys)}`
      ),
      v2Separator(false, 1),
      v2Text(lines),
      v2Separator(true, 1),
      myRank.toJSON(),
      v2Text(`-# updated <t:${Math.floor(Date.now() / 1000)}:t>  ·  ${rows.length} tracked`),
    ];
    return [v2Container(inner, getEmbedColor(cfg)), nav.toJSON()];
  }

  const inner = [];
  if (getBanner(cfg, 'leaderboard')) {
    inner.push(v2Media(getBanner(cfg, 'leaderboard')));
    inner.push(v2Separator(true, 1));
  }
  inner.push(
    v2Text(
      `## ${spacedTitle(cfg, `${LB_TITLES[mode]} Leaderboard${activeSort === 'rowo' ? ' · rOwO' : ''}`, 'crown')}\n` +
      `> **${showVerified ? 'Typed' : 'Totals'}** ⋮ \`${nf(sum('owo'))}\` owo · \`${nf(sum('hunt'))}\` hunt · \`${nf(sum('battle'))}\` battle` +
      verifiedHeaderLine +
      `\n> **Date** ⋮ ${lbDateLabel(mode, customKeys)}`
    ),
    myRank.toJSON(),
    v2Separator(true, 1),
    v2Text(`### ${getStyleEmoji(cfg, 'swirlL', 'softBowSatin')}   ·   *Rankings*   ${getStyleEmoji(cfg, 'twinkle', 'softStarsTrio')}\n\n${lines}`),
    getBanner(cfg, 'divider') ? v2Media(getBanner(cfg, 'divider')) : v2Separator(true, 1),
    v2Text(`-# Updated <t:${Math.floor(Date.now() / 1000)}:t> · ${rows.length} tracked`),
  );

  return [v2Container(inner, getEmbedColor(cfg)), nav.toJSON()];
}

async function sendOwoLeaderboard(message, mode = 'today', customKeys = null, initialSortBy = 'owo') {
  const verifiedOn = DB.getConfig(message.guild.id)?.verified_grind_enabled !== false;
  let sortBy       = verifiedOn && initialSortBy === 'rowo' ? 'rowo' : 'owo';
  let rows         = await collectLeaderboardRows(message.guild, mode, customKeys, sortBy);
  const totalPages = Math.max(1, Math.ceil(rows.length / 8));
  let page = 0;
  let highlightedUserId = null;

  const sent = await sendV2(
    message.channel,
    buildLeaderboardComponents(message.guild.id, mode, rows, page, false, customKeys, highlightedUserId, sortBy),
    { allowedMentions: { parse: [] } }
  );
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 180_000 });
  collector.on('collect', async (i) => {
    if (i.customId === 'lb_myrank') {
      const idx = rows.findIndex(r => r.id === i.user.id);
      if (idx === -1) {
        return i.reply({ content: `You're not on the ${LB_TITLES[mode].toLowerCase()} leaderboard yet.`, ephemeral: true }).catch(() => {});
      }
      page = Math.floor(idx / 8);
      highlightedUserId = i.user.id;
      await i.update(v2Payload(buildLeaderboardComponents(message.guild.id, mode, rows, page, false, customKeys, highlightedUserId, sortBy), { allowedMentions: { parse: [] } })).catch(() => {});
      const v = verifiedOn ? rows[idx].verified : null;
      const vPart = v && v.sectionCount > 0
        ? ` | ${nf(v.totalRegistered)} rOwO (${v.sectionCount} sections)`
        : '';
      return i.followUp({
        content: `You're **#${idx + 1}** of ${rows.length} (${sortBy === 'rowo' ? 'rOwO order' : 'OwO order'}) — \`${nf(rows[idx].owo)}\` ${mode !== 'today' && verifiedOn ? 'typed ' : ''}owo · \`${nf(rows[idx].hunt)}\` hunt · \`${nf(rows[idx].battle)}\` battle${vPart}`,
        ephemeral: true,
      }).catch(() => {});
    }
    if (i.user.id !== message.author.id) {
      return i.reply({ content: "This isn't your leaderboard — run `-lb` to sort or page your own.", ephemeral: true }).catch(() => {});
    }
    if (i.customId === 'lb_sort') {
      sortBy = sortBy === 'rowo' ? 'owo' : 'rowo';
      rows = sortLeaderboardRows(rows, sortBy);
      page = 0;
    } else if (i.customId === 'lb_first') page = 0;
    else if (i.customId === 'lb_prev') page = Math.max(0, page - 1);
    else if (i.customId === 'lb_next') page = Math.min(totalPages - 1, page + 1);
    else if (i.customId === 'lb_last') page = totalPages - 1;
    await i.update(v2Payload(buildLeaderboardComponents(message.guild.id, mode, rows, page, false, customKeys, highlightedUserId, sortBy), { allowedMentions: { parse: [] } })).catch(() => {});
  });

  collector.on('end', () => {
    sent.edit(v2Payload(buildLeaderboardComponents(message.guild.id, mode, rows, page, true, customKeys, highlightedUserId, sortBy), { allowedMentions: { parse: [] } })).catch(() => {});
  });
}

function buildOwoHelpComponents(guildId = null) {
  const cfg = guildId ? DB.getConfig(guildId) : null;
  const sp  = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  return v2Panel({
    title: spacedTitle(cfg, 'How OwO Tracking Works', 'milestone'),
    subtitle: spacedSubtitle(cfg, 'Daily & Weekly Milestones'),
    sections: [
      `${sp}   **Benefits**\n› Track personal counts with \`owo my p\` or \`-s\`.\n› Unlock Daily (50 / 100 / 500 / Top Grinder) and Weekly (500+) roles.`,
      `${sp}   **How to Count**\n› Send \`owo\` or \`uwu\` on its own (10s cooldown).\n› Attached commands like \`owo h\` or \`owo hb\` count toward Hunt/Battle stats, not \`owo\` milestones.`,
      `${sp}   **Coverage**\n› Dike tracks every channel automatically unless an admin ignores a channel via \`/ignore\`.\n\n${loopDivider(cfg)}`,
    ],
    accentColor: getEmbedColor(cfg),
  });
}

function buildRegisteredOwoHelpComponents(guildId = null) {
  const cfg = guildId ? DB.getConfig(guildId) : null;
  const est = getEmoji(cfg, 'estimate') || getStyleEmoji(cfg, 'milestone') || '📊';
  const sp  = getStyleEmoji(cfg, 'sparkle', 'softFlare');

  if (isMinimalStyle(cfg)) {
    return v2Panel({
      title: `${est}   **how registered owo works**`,
      subtitle: 'used for server payouts & daily 500 rewards',
      sections: [
        `**where the count comes from**\n` +
        `· dike does **not** calculate or control your registered owo count.\n` +
        `· dike straight up reads what **owo bot** counted on its own leaderboard.\n` +
        `· if you doubt the count, check \`-s\` — dike's normal **owo** count will keep increasing, proving the issue isn't on dike's side.`,
        `**how to use \`w my owo l\`**\n` +
        `· type \`w my owo l\` **before** grinding to lock in your starting baseline.\n` +
        `· wait for dike's ${est} reaction or reply, then grind normally.\n` +
        `· type \`w my owo l\` **again** afterward to save the registered owos you gained.`,
        `**not counting? here's why & how to fix it**\n` +
        `· **switch channels** — move to another spam channel and test again.\n` +
        `· **still not counting? take a short break** — pause for a few minutes, then retry.\n` +
        `· **silent ban from owo** — owo bot gives a temporary silent ban when you spam (just like its level/xp ban); it wears off after a few minutes' break.`,
      ],
      footer: 'run -s to compare normal owo vs registered owo · run -owo for basic tracking',
      accentColor: getEmbedColor(cfg),
    });
  }

  return v2Panel({
    title: spacedTitle(cfg, 'How Registered OwO Works', 'milestone'),
    subtitle: spacedSubtitle(cfg, 'Verified Payouts & w my owo l Guide'),
    sections: [
      `${sp}   **Where the Count Comes From**\n` +
      `› Dike does **not** calculate your Registered OwO — it straight up reads the exact count recorded by **OwO bot**.\n` +
      `› All server payouts and Daily 500 rewards depend on this verified total.\n` +
      `› **Doubt the count?** Check \`-s\` — you'll see Dike's normal **OwO** count still increasing normally, proving it's not Dike's fault.`,
      `${sp}   **How to Use \`w my owo l\`**\n` +
      `› Run \`w my owo l\` **before** you start grinding to set your baseline.\n` +
      `› Wait for Dike's ${est} reaction or reply, then grind as usual.\n` +
      `› Run \`w my owo l\` **again** when done to save your Registered OwO progress.`,
      `${sp}   **Not Counting? (Silent OwO Ban Fix)**\n` +
      `› **Switch channels** first and try grinding there.\n` +
      `› **Still not increasing?** Take a **small break** for a few minutes and try again.\n` +
      `› **Why it happens:** Just like OwO's level/XP silent ban when you spam, OwO bot gives a temporary **silent ban** that stops counting your OwOs — it wears off after a few minutes' break.\n\n${loopDivider(cfg)}`,
    ],
    footer: 'Run -s to compare normal OwO vs Registered OwO · Run -owo for general tracking',
    accentColor: getEmbedColor(cfg),
  });
}

// ── On-Demand Daily & Weekly OwO Check Commands ─────────────────
async function runDailyOwoCheck(guild) {
  const cfg = DB.getConfig(guild.id);
  if (!cfg?.daily50_role_id && !cfg?.daily100_role_id && !cfg?.daily500_role_id) {
    return {
      ok: false,
      error: 'No daily OwO roles are configured yet. Set them up with `/setup owo daily50`, `daily100`, and `daily500` first.',
    };
  }

  await guild.members.fetch().catch(() => {});

  const tiers = [];
  for (const [milestone, field, label] of [
    [50, 'daily50_role_id', 'Daily 50'],
    [100, 'daily100_role_id', 'Daily 100'],
    [500, 'daily500_role_id', 'Daily 500'],
  ]) {
    const rid = cfg?.[field];
    const role = rid ? (guild.roles.cache.get(rid) || await guild.roles.fetch(rid).catch(() => null)) : null;
    tiers.push({ milestone, label, configured: Boolean(rid), role });
  }

  const tKey = todayKey();
  const counts = DB.getAllGuildOwoCountsForKeys(guild.id, [tKey]);
  for (const r of DB.getOwoLeaderboard(guild.id, tKey)) {
    counts.set(r.user_id, Math.max(counts.get(r.user_id) || 0, r.count || 0));
  }

  const awarded = [];
  let checkedQualifiers = 0;

  for (const [userId, count] of counts.entries()) {
    if (count < 50) continue;
    checkedQualifiers++;
    const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
    if (!member || member.user?.bot) continue;

    const givenRoles = [];
    for (const tier of tiers) {
      if (count >= tier.milestone && tier.role && !member.roles.cache.has(tier.role.id)) {
        const added = await member.roles.add(tier.role, `Daily OwO check catch-up (${count} OwOs today)`).then(() => true).catch(() => false);
        if (added) {
          givenRoles.push(`<@&${tier.role.id}>`);
          DB.markOwoMilestone(guild.id, userId, tier.milestone);
        }
      }
    }
    if (givenRoles.length) {
      awarded.push({ userId, count, roles: givenRoles });
    }
  }

  if (cfg?.verified_grind_enabled !== false) {
    for (const regUid of DB.getVerifiedGrindUserIdsForDays(guild.id, [tKey])) {
      try { syncDaily500IfEligible(guild, regUid); } catch (_) {}
    }
  }

  awarded.sort((a, b) => b.count - a.count);
  return {
    ok: true,
    today: tKey,
    totalTrackedToday: counts.size,
    checkedQualifiers,
    tiers,
    awarded,
  };
}

function buildDailyCheckPanel(guildId, res) {
  const cfg = DB.getConfig(guildId);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const tierStatus = res.tiers.map(t =>
    `${sp} **${t.label}** ⋮ ${t.role ? `<@&${t.role.id}>` : (t.configured ? '*Role missing*' : '*Not configured*')}`
  ).join('\n');

  const awardedText = res.awarded.length
    ? res.awarded.slice(0, 25).map(a => `• <@${a.userId}> (**${nf(a.count)}** OwOs) → ${a.roles.join(' ')}`).join('\n')
      + (res.awarded.length > 25 ? `\n*...+${res.awarded.length - 25} more players*` : '')
    : '*All qualifying players today already have their Daily 50 / 100 / 500 roles.*';

  return v2Panel({
    title: spacedTitle(cfg, 'Daily OwO Role Check', 'milestone'),
    subtitle: spacedSubtitle(cfg, `PT Date: ${res.today}`),
    body:
      `${tierStatus}\n\n` +
      `**Players Checked Today** ⋮ \`${res.totalTrackedToday}\` (**${res.checkedQualifiers}** with 50+)\n` +
      `**Missed Roles Awarded (${res.awarded.length})**\n${awardedText}`,
    footer: 'Checks daily 50, 100, and 500 OwO thresholds for today',
    accentColor: COLOR_SUCCESS,
  });
}

async function runWeeklyOwoCheck(client, guild) {
  const cfg = DB.getConfig(guild.id);
  if (!cfg?.owoweekly_role_id) {
    return {
      ok: false,
      error: 'Weekly 500+ role is not configured yet. Set it up with `/setup owo weeklyrole` first.',
    };
  }

  await guild.members.fetch().catch(() => {});
  const role = guild.roles.cache.get(cfg.owoweekly_role_id)
    || await guild.roles.fetch(cfg.owoweekly_role_id).catch(() => null);
  if (!role) {
    return { ok: false, error: 'Configured Weekly 500+ role no longer exists in this server.' };
  }

  const now = Date.now();
  const mon = getCurrentPTMonday(now);
  const curWeek = weekKey(now);
  const isAfterWednesday = mon.daysSinceMon >= 3; // Thu(3), Fri(4), Sat(5), Sun(6) PT

  const thisWeekKeys = getStatRangeKeys('week', now);
  const prevMonDate = new Date(Date.UTC(mon.y, mon.m - 1, mon.d - 7));
  const prevSunDate = new Date(Date.UTC(mon.y, mon.m - 1, mon.d - 1));
  const prevMonParts = { y: prevMonDate.getUTCFullYear(), m: prevMonDate.getUTCMonth() + 1, d: prevMonDate.getUTCDate() };
  const prevSunParts = { y: prevSunDate.getUTCFullYear(), m: prevSunDate.getUTCMonth() + 1, d: prevSunDate.getUTCDate() };
  const prevWeek = dayKey(prevMonParts);
  const prevWeekKeys = listDayKeys(prevMonParts, prevSunParts);

  const thisWeekCounts = DB.getAllGuildOwoCountsForKeys(guild.id, thisWeekKeys);
  for (const r of DB.getOwoWeeklyLeaderboard(guild.id, curWeek)) {
    thisWeekCounts.set(r.user_id, Math.max(thisWeekCounts.get(r.user_id) || 0, r.count || 0));
  }
  const prevWeekCounts = DB.getAllGuildOwoCountsForKeys(guild.id, prevWeekKeys);

  const removed = [];
  const removedIds = new Set();

  // Pass 1: Lift expired timers AND (after Wednesday) any non-lifted weekly 500+ roles
  const guildPending = DB.getAllOwoWeeklyPending().filter(e => e.guild_id === guild.id);
  for (const entry of guildPending) {
    const grantedMon = entry.granted_at ? getCurrentPTMonday(entry.granted_at) : null;
    const grantedBeforeThu = grantedMon ? grantedMon.daysSinceMon <= 2 : true;
    const grantedWeek = entry.granted_at ? weekKey(entry.granted_at) : prevWeek;
    const staleAfterWed = isAfterWednesday && (grantedWeek !== curWeek || grantedBeforeThu);

    if (entry.deadline <= now || staleAfterWed) {
      const member = guild.members.cache.get(entry.user_id) || await guild.members.fetch(entry.user_id).catch(() => null);
      if (member && member.roles.cache.has(role.id)) {
        const ok = await member.roles.remove(role, staleAfterWed
          ? 'Weekly check: non-lifted weekly 500+ role after Wednesday'
          : 'Weekly check: duration expired').then(() => true).catch(() => false);
        if (ok) {
          removed.push({ userId: entry.user_id, reason: staleAfterWed ? 'Non-lifted after Wednesday' : 'Duration expired' });
          removedIds.add(entry.user_id);
        }
      }
      cancelOwoWeeklyExpiry(entry.id);
      DB.deleteOwoWeeklyPending(entry.id);
      DB.markOwoWeeklyHandled(guild.id, entry.user_id, grantedWeek, 'expired');
    }
  }

  if (isAfterWednesday) {
    for (const member of [...role.members.values()]) {
      if (member.user?.bot || removedIds.has(member.id)) continue;
      const pending = DB.getOwoWeeklyPendingForPlayer(guild.id, member.id);
      const pendingGrantedAfterWed = pending?.granted_at
        && weekKey(pending.granted_at) === curWeek
        && getCurrentPTMonday(pending.granted_at).daysSinceMon >= 3
        && pending.deadline > now;
      if (pendingGrantedAfterWed) continue;

      const curCount = thisWeekCounts.get(member.id) || 0;
      if (curCount < 500) {
        const ok = await member.roles.remove(role, 'Weekly check: non-lifted weekly 500+ role after Wednesday').then(() => true).catch(() => false);
        if (ok) {
          removed.push({ userId: member.id, reason: 'Non-lifted after Wednesday' });
          removedIds.add(member.id);
          DB.markOwoWeeklyHandled(guild.id, member.id, prevWeek, 'expired');
        }
      }
    }
  }

  if (removed.length && cfg?.owoweekly_log_channel_id) {
    const logCh = guild.channels.cache.get(cfg.owoweekly_log_channel_id)
      || await guild.channels.fetch(cfg.owoweekly_log_channel_id).catch(() => null);
    if (logCh) {
      await sendV2(logCh, v2Panel({
        title: '⏱️  Weekly 500+ Roles Lifted (`/weekly-check`)',
        body: removed.slice(0, 25).map(r => `• <@${r.userId}> — ${r.reason}`).join('\n'),
        footer: `Checked <t:${Math.floor(now / 1000)}:f>`,
        accentColor: COLOR_MUTED,
      }), { allowedMentions: { parse: [] } });
    }
  }

  // Pass 2: During Mon–Wed post-reset window ONLY, catch up missed qualifiers from LAST completed week.
  // Never award the Weekly 500+ role for the current in-progress week before Monday reset!
  const durationMs = DB.getOwoWeeklyDuration(guild.id);
  const awarded = [];
  const awardedIds = new Set();

  if (!isAfterWednesday) {
    for (const [userId, count] of prevWeekCounts.entries()) {
      if (count < 500 || awardedIds.has(userId)) continue;
      if (DB.isOwoWeeklyHandled(guild.id, userId, prevWeek)) continue;
      const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
      if (!member || member.user?.bot) continue;
      if (member.roles.cache.has(role.id)) continue;

      const ok = await member.roles.add(role, `Weekly OwO check (${count} OwOs — Last Week catch-up)`).then(() => true).catch(() => false);
      if (!ok) continue;

      if (!DB.getOwoWeeklyPendingForPlayer(guild.id, userId)) {
        const deadline = now + durationMs;
        const id = DB.addOwoWeeklyPending({
          guildId: guild.id,
          userId,
          userName: member.user.username,
          deadline,
        });
        scheduleOwoWeeklyExpiry(client, {
          id,
          guild_id: guild.id,
          user_id: userId,
          user_name: member.user.username,
          deadline,
        });
      }
      awardedIds.add(userId);
      awarded.push({ userId, count, period: 'Last Week' });
    }
  }

  awarded.sort((a, b) => b.count - a.count);

  // Preview only: show players who have reached 500+ OwOs so far this week (awarded on Monday reset)
  const upcoming = [...thisWeekCounts.entries()]
    .filter(([, count]) => count >= 500)
    .map(([userId, count]) => ({ userId, count }))
    .sort((a, b) => b.count - a.count);

  const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  return {
    ok: true,
    roleId: role.id,
    ptDayName: dayNames[mon.daysSinceMon] || 'Today',
    isAfterWednesday,
    awarded,
    upcoming,
    removed,
  };
}

function buildWeeklyCheckPanel(guildId, res) {
  const cfg = DB.getConfig(guildId);
  const windowLabel = res.isAfterWednesday
    ? `${res.ptDayName} (PT) · Pre-reset preview & post-Wed cleanup`
    : `${res.ptDayName} (PT) · Mon–Wed catch-up window & this week preview`;

  const upcomingList = Array.isArray(res.upcoming) ? res.upcoming : [];
  const upcomingText = upcomingList.length
    ? upcomingList.slice(0, 25).map(u => `• <@${u.userId}> — **${nf(u.count)}** OwOs`).join('\n')
      + (upcomingList.length > 25 ? `\n*...+${upcomingList.length - 25} more players*` : '')
    : '*No players have reached 500+ OwOs yet this week.*';

  const awardedText = res.isAfterWednesday
    ? '*Mon–Wed missed-award window closed — upcoming qualifiers get the role at Monday reset.*'
    : (res.awarded.length
        ? res.awarded.slice(0, 25).map(a => `• <@${a.userId}> (**${nf(a.count)}** OwOs · ${a.period}) → <@&${res.roleId}>`).join('\n')
          + (res.awarded.length > 25 ? `\n*...+${res.awarded.length - 25} more players*` : '')
        : '*No missed Weekly 500+ role awards found from last week.*');

  const removedText = res.isAfterWednesday
    ? (res.removed.length
        ? res.removed.slice(0, 25).map(r => `• <@${r.userId}> — ${r.reason}`).join('\n')
          + (res.removed.length > 25 ? `\n*...+${res.removed.length - 25} more players*` : '')
        : '*No non-lifted Weekly 500+ roles remaining.*')
    : (res.removed.length
        ? res.removed.slice(0, 25).map(r => `• <@${r.userId}> — ${r.reason}`).join('\n')
        : '*Wednesday has not passed yet — post-Wednesday cleanup runs Thursday–Sunday PT.*');

  return v2Panel({
    title: spacedTitle(cfg, 'Weekly 500+ Role Check', 'milestone'),
    subtitle: spacedSubtitle(cfg, windowLabel),
    body:
      `**Weekly Role** ⋮ <@&${res.roleId}>\n\n` +
      `**Upcoming Monday Reset Qualifiers (${upcomingList.length})** *(Preview only)*\n${upcomingText}\n\n` +
      `**Missed Post-Reset Awards (${res.awarded.length})**\n${awardedText}\n\n` +
      `**Removed / Non-Lifted Check (${res.removed.length})**\n${removedText}`,
    footer: 'Roles award on Monday reset · Mon–Wed catches missed awards · Preview only before reset',
    accentColor: COLOR_WEEKLY,
  });
}

async function markWeeklyRewardPaid(guild, actorUser, channel, playerUser, amount) {
  const gid = guild.id;
  const cfg = DB.getConfig(gid);

  await sendV2(channel, buildVouchPromptCard(playerUser.id, cfg?.vouch_channel_id, cfg), {
    allowedMentions: { users: [playerUser.id] },
  });

  let roleRemoved = false;
  const pending = DB.getOwoWeeklyPendingForPlayer(gid, playerUser.id);
  if (pending) {
    DB.markOwoWeeklyHandled(gid, playerUser.id, weekKey(pending.granted_at || Date.now()), 'paid');
    cancelOwoWeeklyExpiry(pending.id);
    DB.deleteOwoWeeklyPending(pending.id);
  }
  const nowMon = getCurrentPTMonday();
  DB.markOwoWeeklyHandled(gid, playerUser.id, weekKey(), 'paid');
  if (nowMon.daysSinceMon <= 2) {
    const prevMon = new Date(Date.UTC(nowMon.y, nowMon.m - 1, nowMon.d - 7));
    const prevWk = dayKey({ y: prevMon.getUTCFullYear(), m: prevMon.getUTCMonth() + 1, d: prevMon.getUTCDate() });
    DB.markOwoWeeklyHandled(gid, playerUser.id, prevWk, 'paid');
  }
  if (cfg?.owoweekly_role_id) {
    const member = await guild.members.fetch(playerUser.id).catch(() => null);
    const role = guild.roles.cache.get(cfg.owoweekly_role_id)
      || await guild.roles.fetch(cfg.owoweekly_role_id).catch(() => null);
    if (member && role && member.roles.cache.has(role.id)) {
      await member.roles.remove(role, 'Weekly 500+ reward paid').catch(() => {});
      roleRemoved = true;
    }
  }

  if (cfg?.owoweekly_log_channel_id) {
    const ch = guild.channels.cache.get(cfg.owoweekly_log_channel_id)
      || await guild.channels.fetch(cfg.owoweekly_log_channel_id).catch(() => null);
    if (ch) {
      await sendV2(ch, v2Panel({
        title: '💰 Weekly 500+ Reward Paid',
        body:
          `**Player:** <@${playerUser.id}>\n` +
          `**Amount:** ${fmt(amount)}\n` +
          `**Paid by:** <@${actorUser.id}>\n` +
          `**Role removed:** ${roleRemoved ? 'Yes' : 'No (player didn\'t have it)'}`,
        footer: `Logged <t:${Math.floor(Date.now() / 1000)}:f>`,
        accentColor: COLOR_SUCCESS,
      }), { allowedMentions: { parse: [] } });
    }
  }

  return { roleRemoved, amount };
}

module.exports = {
  HUNT_CMD_REGEX,
  BATTLE_CMD_REGEX,
  HUNT_STAT_COOLDOWN_MS,
  BATTLE_STAT_COOLDOWN_MS,
  huntStatCooldowns,
  battleStatCooldowns,
  countStatCommand,
  handleOwoSay,
  scheduleOwoReset,
  catchUpOwoResets,
  restoreOwoWeeklyTimers,
  cancelOwoWeeklyExpiry,
  scheduleOwoWeeklyExpiry,
  handleOwOVerificationMessage,
  sendStatsCard,
  sortLeaderboardRows,
  collectLeaderboardRows,
  buildLeaderboardComponents,
  sendOwoLeaderboard,
  clearOwoLbCache,
  buildOwoHelpComponents,
  buildRegisteredOwoHelpComponents,
  buildWeeklyGrinderResetDmData,
  sendWeeklyGrinderResetDm,
  runDailyOwoCheck,
  buildDailyCheckPanel,
  runWeeklyOwoCheck,
  buildWeeklyCheckPanel,
  markWeeklyRewardPaid,
};
