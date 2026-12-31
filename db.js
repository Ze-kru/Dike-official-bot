'use strict';
// Plain JSON-file storage — no better-sqlite3, no node:sqlite, no native
// binaries, no minimum Node version beyond basic ES6+ (which even very old
// Node releases support). Everything lives in memory and is rewritten to
// disk (atomically, via a temp-file-then-rename) after every mutation.
//
// This trades away SQL query power for something that simply cannot fail
// to install or load on any host, which is the actual constraint we're
// working with here. Data volumes for this bot (per-guild config, a
// pending-vouch queue, a bump log) are small enough that a full-file
// rewrite on every write is effectively instant and perfectly safe.

const fs   = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'data.json');
const TMP_FILE  = DATA_FILE + '.tmp';

const DEFAULT_BAN_DURATION_MS = 24 * 60 * 60 * 1000;

function emptyState() {
  return {
    guild_config:  {},  // guildId -> config object
    vouch_pending: [],  // array of entries, each with an id
    unban_pending: [],
    bump_log:      [],
    ghost_ping:    [],  // array of { id, guild_id, role_id, channel_id, interval_ms, created_by, next_ping_at }
    owo_counts:    [],  // array of { guild_id, user_id, user_name, count, has50, has100, has500, last_counted_at }
    pc_progress:   [],  // array of { guild_id, user_id, user_name, count, claims, earned, awaiting_claim }
    vouch_prefs:   [],  // array of { guild_id, user_id, dm_reminder }
    hunt_earnings: [],  // array of { guild_id, user_id, user_name, balance, claims, total_claimed }
    owo_weekly:    [],  // array of { guild_id, user_id, user_name, count } — parallel to owo_counts but reset weekly (Monday), not daily
    owoweekly_pending: [], // array of { id, guild_id, user_id, user_name, granted_at, deadline } — one per player currently holding the weekly-500 role, until paid or expired
    dividers:      [],  // array of divider image URLs
    daily_stats:   {},  // guildId -> userId -> 'YYYY-MM-DD' (caller-supplied, PT) -> { owo, hunt, battle }
    welcome_sent:  [],  // array of { guild_id, user_id, channel_id, message_id, joined_at }
    bump_timers:   {},  // guildId -> { channel_id, next_ping_at }
    donations:     [],  // array of { guild_id, message_id, channel_id, sender_id, recipient_id, amount, recorded_at, source, actor_id }
    mail_claims:   [],  // array of { id, guild_id, user_id, kind, pc_type, pc_goal, target_id, count, amount, created_at, claimed_at }
    private_rewards: {}, // guildId -> { settings: {...}, members: { [userId]: {...} }, issued: { [`${userId}:${roleId}:${kind}`]: true } }
    mod_cases:     [],  // array of { guild_id, case_num, action, target_id, target_tag, mod_id, mod_tag, reason, duration_ms, expires_at, proof_url, appealable, log_channel_id, log_message_id, active, created_at }
    mod_timers:    [],  // array of { guild_id, user_id, kind, case_num, role_id, expires_at }
    mod_appeals:   [],  // array of { id, guild_id, case_num, user_id, user_tag, action, status, reason_text, extra_text, reviewed_by, review_note, staff_channel_id, staff_message_id, created_at, reviewed_at }
    vanity_tags:   {},  // `${guildId}:${userId}` -> { equipped_at, tag }
    payout_earnings: [], // array of { guild_id, message_id, channel_id, staff_id, player_id, amount, recorded_at }
    message_stats: {},   // guildId -> { [userId]: { total, days: { 'YYYY-MM-DD': count } } }
    owoweekly_handled: {}, // `${guildId}:${weekKey}` -> { [userId]: 'paid' | 'expired' }
    boost_state: {},     // guildId -> { [userId]: { count, started_at, last_boost_at, initial_msg_id, two_boost_credited } }
    level_data: {},      // guildId -> { [userId]: { count, level, initialized_from_stats, updated_at } }
    econ_wallets: {},    // guildId -> { [userId]: { balance, lifetime_earned, ... } }
    econ_transactions: [], // array of { id, guild_id, user_id, kind, coins, cowoncy, peer_id, note, created_at }
    econ_drop_state: {}, // guildId -> { next_drop_at, last_drop_at, active_drop }
    econ_mails: [],      // array of { id, guild_id, user_id, amount, title, message, panel_channel_id, from_id, batch_key, created_at, claimed_at }
    econ_gifts: [],      // array of { id, guild_id, sender_id, sender_name, recipient_id, recipient_name, recipient_avatar, amount, note, owner_gift, created_at, unwrapped_at, thanked_at }
    giveaways: [],       // array of Dike giveaways
    giveaway_templates: [], // array of saved giveaway templates
    pc_payouts: [],      // array of pray/curse pending & paid payout queue entries
    verified_grind: {},  // guildId -> { baselines: { [userId]: {...} }, sections: [...], reminders: { [userId]: {...} } }
    hunt_emoji_cache: {}, // owoEmojiId -> { id, name, animated, tag, origName, syncedAt }
    _nextId: { vouch_pending: 1, unban_pending: 1, bump_log: 1, ghost_ping: 1, owoweekly_pending: 1, mail_claims: 1, mod_appeals: 1, econ_transactions: 1, econ_mails: 1, econ_gifts: 1, giveaways: 1, giveaway_templates: 1, pc_payouts: 1 },
  };
}

function load() {
  if (!fs.existsSync(DATA_FILE)) return emptyState();
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    // Fill in anything missing (e.g. upgrading from an older data.json shape)
    const base = emptyState();
    return { ...base, ...parsed, _nextId: { ...base._nextId, ...(parsed._nextId || {}) } };
  } catch (err) {
    console.error('[DB] Failed to read data.json, starting fresh. Error:', err.message);
    return emptyState();
  }
}

let state = load();

let deferredSaveTimer = null;

function save() {
  if (deferredSaveTimer) {
    clearTimeout(deferredSaveTimer);
    deferredSaveTimer = null;
  }
  // Write to a temp file then rename over the real one, so a crash mid-write
  // can never leave data.json half-written/corrupted.
  fs.writeFileSync(TMP_FILE, JSON.stringify(state, null, 2));
  fs.renameSync(TMP_FILE, DATA_FILE);
}

function scheduleDeferredSave(delayMs = 2000) {
  if (deferredSaveTimer) return;
  deferredSaveTimer = setTimeout(() => {
    deferredSaveTimer = null;
    try { save(); } catch (err) { console.error('[DB] Deferred save error:', err.message); }
  }, delayMs);
  deferredSaveTimer.unref?.();
}

function nextId(table) {
  const id = state._nextId[table];
  state._nextId[table] += 1;
  return id;
}

// ── Config ──────────────────────────────────────────────────────
function getConfig(guildId) {
  return state.guild_config[guildId] || null;
}

function setConfigField(guildId, field, value) {
  if (!state.guild_config[guildId]) state.guild_config[guildId] = { guild_id: guildId };
  state.guild_config[guildId][field] = value;
  save();
}

function getBanDuration(guildId) {
  const cfg = getConfig(guildId);
  return cfg?.ban_duration_ms || DEFAULT_BAN_DURATION_MS;
}

// ── Vouch Pending ───────────────────────────────────────────────
function addPending({ guildId, playerId, playerName, staffId, staffName, amount, deadline, payoutMessageUrl }) {
  const id = nextId('vouch_pending');
  state.vouch_pending.push({
    id, guild_id: guildId, player_id: playerId, player_name: playerName,
    staff_id: staffId, staff_name: staffName, amount, deadline,
    payout_message_url: payoutMessageUrl || null,
    vouched: 0, banned: 0, banned_at: null,
  });
  save();
  return id;
}

function findMatch(guildId, playerId, staffId, amount) {
  const matches = state.vouch_pending
    .filter(e => e.guild_id === guildId && e.player_id === playerId && e.staff_id === staffId &&
                 e.amount === amount && e.vouched === 0 && e.banned === 0)
    .sort((a, b) => a.deadline - b.deadline);
  return matches[0] || null;
}

function getPendingById(id) {
  return state.vouch_pending.find(e => e.id === id) || null;
}

function deletePending(id) {
  const before = state.vouch_pending.length;
  state.vouch_pending = state.vouch_pending.filter(e => e.id !== id);
  save();
  return state.vouch_pending.length < before;
}

function markVouched(id) {
  const entry = state.vouch_pending.find(e => e.id === id);
  if (entry) { entry.vouched = 1; save(); }
}

function markBanned(id) {
  const entry = state.vouch_pending.find(e => e.id === id);
  if (entry) { entry.banned = 1; entry.banned_at = Date.now(); save(); }
}

function getUnvouched() {
  return state.vouch_pending.filter(e => e.vouched === 0 && e.banned === 0);
}

function getPendingForPlayer(guildId, playerId) {
  return state.vouch_pending
    .filter(e => e.guild_id === guildId && e.player_id === playerId && e.vouched === 0 && e.banned === 0)
    .sort((a, b) => a.deadline - b.deadline);
}

function getBanned() {
  return state.vouch_pending.filter(e => e.banned === 1 && e.vouched === 0);
}

// ── Unban Pending ───────────────────────────────────────────────
function addUnban({ guildId, playerId, playerName, roleId, unbanAt }) {
  const id = nextId('unban_pending');
  state.unban_pending.push({ id, guild_id: guildId, player_id: playerId, player_name: playerName, role_id: roleId, unban_at: unbanAt });
  save();
  return id;
}

function getUnbans() {
  return state.unban_pending;
}

function deleteUnban(id) {
  state.unban_pending = state.unban_pending.filter(e => e.id !== id);
  save();
}

function findUnbanForPlayer(guildId, playerId) {
  return state.unban_pending.find(e => e.guild_id === guildId && e.player_id === playerId) || null;
}

function extendUnban(id, newUnbanAt) {
  const entry = state.unban_pending.find(e => e.id === id);
  if (entry) { entry.unban_at = newUnbanAt; save(); }
}

// ── Bump Log ────────────────────────────────────────────────────
function addBump({ guildId, userId, userName, bumpedAt }) {
  const id = nextId('bump_log');
  state.bump_log.push({ id, guild_id: guildId, user_id: userId, user_name: userName, bumped_at: bumpedAt });
  save();
  return id;
}

function getBumpLeaderboard(guildId, since, limit = 10) {
  const counts = new Map(); // userId -> { user_id, user_name, count }
  for (const e of state.bump_log) {
    if (e.guild_id !== guildId || e.bumped_at < since) continue;
    const cur = counts.get(e.user_id) || { user_id: e.user_id, user_name: e.user_name, count: 0 };
    cur.count += 1;
    cur.user_name = e.user_name; // keep most recent known name
    counts.set(e.user_id, cur);
  }
  const sorted = [...counts.values()].sort((a, b) => b.count - a.count);
  return typeof limit === 'number' && limit > 0 ? sorted.slice(0, limit) : sorted;
}

function getLastBump(guildId) {
  const bumps = state.bump_log
    .filter(e => e.guild_id === guildId)
    .sort((a, b) => b.bumped_at - a.bumped_at);
  return bumps[0] || null;
}

function getTotalBumps(guildId, since) {
  return state.bump_log.filter(e => e.guild_id === guildId && e.bumped_at >= since).length;
}

// ── Ghost Ping ──────────────────────────────────────────────────
function addGhost({ guildId, roleId, channelId, intervalMs, createdBy, nextPingAt }) {
  const id = nextId('ghost_ping');
  state.ghost_ping.push({
    id, guild_id: guildId, role_id: roleId, channel_id: channelId,
    interval_ms: intervalMs, created_by: createdBy, next_ping_at: nextPingAt,
  });
  save();
  return id;
}

function getGhosts(guildId) {
  return state.ghost_ping.filter(e => e.guild_id === guildId);
}

function getAllGhosts() {
  return state.ghost_ping;
}

function getGhost(id) {
  return state.ghost_ping.find(e => e.id === id) || null;
}

function deleteGhost(id) {
  const before = state.ghost_ping.length;
  state.ghost_ping = state.ghost_ping.filter(e => e.id !== id);
  save();
  return state.ghost_ping.length < before;
}

function updateGhostNextPing(id, nextPingAt) {
  const entry = state.ghost_ping.find(e => e.id === id);
  if (entry) { entry.next_ping_at = nextPingAt; save(); }
}

// ── OwO Tracking ────────────────────────────────────────────────
// Composite-keyed by (guild_id, user_id) — no auto-increment id needed since
// there's exactly one row per player per guild, cleared entirely on daily reset.
function getOwoEntry(guildId, userId) {
  return state.owo_counts.find(e => e.guild_id === guildId && e.user_id === userId) || null;
}

// todayKey ('YYYY-MM-DD', PT) makes this self-healing: if the scheduled
// midnight clear never ran (restart/downtime), a stale entry from an earlier
// day is zeroed here instead of silently piling onto an old total — which is
// how someone could hit "daily 50" having said ~10 that day.
function incrementOwo(guildId, userId, userName, todayKey = null) {
  let entry = state.owo_counts.find(e => e.guild_id === guildId && e.user_id === userId);
  if (!entry) {
    entry = {
      guild_id: guildId, user_id: userId, user_name: userName,
      count: 0, has50: 0, has100: 0, has500: 0, last_counted_at: 0, last_counted_day: todayKey,
    };
    state.owo_counts.push(entry);
  } else if (todayKey && entry.last_counted_day && entry.last_counted_day !== todayKey) {
    entry.count = 0; entry.has50 = 0; entry.has100 = 0; entry.has500 = 0;
    entry.last_counted_day = todayKey;
  } else if (todayKey && !entry.last_counted_day) {
    entry.last_counted_day = todayKey; // pre-existing entry from before this field existed — adopt, don't wipe
  }
  entry.count += 1;
  entry.user_name = userName; // keep most recent known name
  entry.last_counted_at = Date.now();
  save();
  return entry;
}

function getOwoLeaderboard(guildId, todayKey = null) {
  return state.owo_counts
    .filter(e => e.guild_id === guildId && (!todayKey || !e.last_counted_day || e.last_counted_day === todayKey))
    .sort((a, b) => b.count - a.count);
}

function markOwoMilestone(guildId, userId, milestone) {
  const entry = state.owo_counts.find(e => e.guild_id === guildId && e.user_id === userId);
  if (!entry) return;
  if (milestone === 50)  entry.has50  = 1;
  if (milestone === 100) entry.has100 = 1;
  if (milestone === 500) entry.has500 = 1;
  save();
}

function clearOwoCounts(guildId) {
  state.owo_counts = state.owo_counts.filter(e => e.guild_id !== guildId);
  save();
}

// ── OwO Weekly Tracking ─────────────────────────────────────────
// Same trigger point as the daily counter (handleOwoSay increments both), but
// this one is only ever cleared by the weekly reset, not the daily one — so a
// player's weekly total survives every midnight reset in between.
// Same self-healing, keyed to the PT week's Monday date.
function incrementOwoWeekly(guildId, userId, userName, weekKey = null) {
  let entry = state.owo_weekly.find(e => e.guild_id === guildId && e.user_id === userId);
  if (!entry) {
    entry = { guild_id: guildId, user_id: userId, user_name: userName, count: 0, last_week_key: weekKey };
    state.owo_weekly.push(entry);
  } else if (weekKey && entry.last_week_key && entry.last_week_key !== weekKey) {
    entry.count = 0;
    entry.last_week_key = weekKey;
  } else if (weekKey && !entry.last_week_key) {
    entry.last_week_key = weekKey; // pre-existing entry — adopt, don't wipe
  }
  entry.count += 1;
  entry.user_name = userName;
  save();
  return entry;
}

function getOwoWeeklyLeaderboard(guildId, weekKey = null) {
  return state.owo_weekly
    .filter(e => e.guild_id === guildId && (!weekKey || !e.last_week_key || e.last_week_key === weekKey))
    .sort((a, b) => b.count - a.count);
}

function clearOwoWeekly(guildId) {
  state.owo_weekly = state.owo_weekly.filter(e => e.guild_id !== guildId);
  save();
}

// ── Weekly-500 Role Pending (expiry / payment tracking) ──────────
// One row per player currently holding the owoweekly role — removed either
// when the configured duration elapses (auto-expiry) or when staff runs
// +weekly paid for them (early removal).
const DEFAULT_OWOWEEKLY_DURATION_MS = 24 * 60 * 60 * 1000;

function getOwoWeeklyDuration(guildId) {
  const cfg = getConfig(guildId);
  return cfg?.owoweekly_duration_ms || DEFAULT_OWOWEEKLY_DURATION_MS;
}

function addOwoWeeklyPending({ guildId, userId, userName, deadline }) {
  const id = nextId('owoweekly_pending');
  state.owoweekly_pending.push({ id, guild_id: guildId, user_id: userId, user_name: userName, granted_at: Date.now(), deadline });
  save();
  return id;
}

function getOwoWeeklyPendingForPlayer(guildId, userId) {
  return state.owoweekly_pending.find(e => e.guild_id === guildId && e.user_id === userId) || null;
}

function getAllOwoWeeklyPending() {
  return state.owoweekly_pending;
}

function deleteOwoWeeklyPending(id) {
  const before = state.owoweekly_pending.length;
  state.owoweekly_pending = state.owoweekly_pending.filter(e => e.id !== id);
  save();
  return state.owoweekly_pending.length < before;
}

function markOwoWeeklyHandled(guildId, userId, wKey, reason = 'paid') {
  if (!wKey) return;
  state.owoweekly_handled ||= {};
  const key = `${guildId}:${wKey}`;
  state.owoweekly_handled[key] ||= {};
  state.owoweekly_handled[key][String(userId)] = reason;
  save();
}

function isOwoWeeklyHandled(guildId, userId, wKey) {
  if (!wKey) return false;
  return Boolean(state.owoweekly_handled?.[`${guildId}:${wKey}`]?.[String(userId)]);
}

function pruneOwoWeeklyHandled(guildId, keepWeekKeys = []) {
  if (!state.owoweekly_handled) return;
  const keep = new Set(keepWeekKeys);
  let changed = false;
  for (const k of Object.keys(state.owoweekly_handled)) {
    if (!k.startsWith(`${guildId}:`)) continue;
    const wk = k.slice(guildId.length + 1);
    if (!keep.has(wk)) {
      delete state.owoweekly_handled[k];
      changed = true;
    }
  }
  if (changed) save();
}

// ── Pray/Curse Events ─────────────────────────────────────────
// One row per (guild, player). `count` tracks live progress toward the
// CURRENT event's target/goal and gets zeroed on claim or on a new event
// starting; `claims` and `earned` are lifetime totals that persist across
// events, per Zky's spec.
function getPcEntry(guildId, userId) {
  return state.pc_progress.find(e => e.guild_id === guildId && e.user_id === userId) || null;
}

function incrementPc(guildId, userId, userName, amount = 1) {
  let entry = state.pc_progress.find(e => e.guild_id === guildId && e.user_id === userId);
  if (!entry) {
    entry = {
      guild_id: guildId, user_id: userId, user_name: userName,
      count: 0, claims: 0, earned: 0, awaiting_claim: 0,
    };
    state.pc_progress.push(entry);
  }
  entry.count += amount;
  entry.user_name = userName;
  save();
  return entry;
}

function markPcAwaitingClaim(guildId, userId, value) {
  const entry = state.pc_progress.find(e => e.guild_id === guildId && e.user_id === userId);
  if (entry) { entry.awaiting_claim = value ? 1 : 0; save(); }
}

function claimPc(guildId, userId, rate) {
  const entry = state.pc_progress.find(e => e.guild_id === guildId && e.user_id === userId);
  if (!entry) return null;
  entry.count = 0;
  entry.awaiting_claim = 0;
  entry.claims = (entry.claims || 0) + 1;
  entry.earned = (entry.earned || 0) + (rate || 0);
  save();
  return entry;
}

function addPcEarned(guildId, userId, amount) {
  const entry = state.pc_progress.find(e => e.guild_id === guildId && e.user_id === userId);
  if (!entry) return;
  entry.earned = (entry.earned || 0) + (amount || 0);
  save();
}

function resetPcProgressCounts(guildId) {
  for (const e of state.pc_progress) {
    if (e.guild_id === guildId) { e.count = 0; e.awaiting_claim = 0; }
  }
  save();
}

function getAllPcEntries(guildId) {
  return state.pc_progress.filter(e => e.guild_id === guildId);
}

// Wipes ALL pray/curse data for a guild — every player's progress, claims,
// and earned totals, plus the active event (type/target/goal). The channel
// config (pc_channel_id, pc_payout_channel_id, pc_rate) is left untouched —
// callers only clear the event-related fields separately.
function wipePcProgress(guildId) {
  state.pc_progress = state.pc_progress.filter(e => e.guild_id !== guildId);
  state.pc_payouts = (state.pc_payouts || []).filter(e => e.guild_id !== guildId);
  save();
}

function addPcPendingPayout({ guildId, userId, targetId = null, pcType = 'pray', pcGoal = 0, count = 0, amount = 0, source = 'claim' }) {
  state.pc_payouts ||= [];
  const entry = {
    id: nextId('pc_payouts'),
    guild_id: guildId,
    user_id: String(userId),
    target_id: targetId ? String(targetId) : null,
    pc_type: pcType || 'pray',
    pc_goal: Number(pcGoal) || 0,
    count: Number(count) || 0,
    amount: Math.max(0, Math.floor(Number(amount) || 0)),
    source,
    created_at: Date.now(),
    paid_at: null,
    paid_by: null,
  };
  state.pc_payouts.push(entry);
  save();
  return entry;
}

function getPcPendingPayouts(guildId) {
  return (state.pc_payouts || [])
    .filter(p => p.guild_id === guildId && !p.paid_at)
    .sort((a, b) => a.id - b.id);
}

function getPcPayoutById(id) {
  return (state.pc_payouts || []).find(p => p.id === Number(id)) || null;
}

function getPcPayoutStats(guildId) {
  const all = (state.pc_payouts || []).filter(p => p.guild_id === guildId);
  const pending = all.filter(p => !p.paid_at).sort((a, b) => a.id - b.id);
  const paid = all.filter(p => Boolean(p.paid_at));
  return {
    pending,
    pendingCount: pending.length,
    pendingAmount: pending.reduce((acc, p) => acc + (p.amount || 0), 0),
    paidCount: paid.length,
    paidAmount: paid.reduce((acc, p) => acc + (p.amount || 0), 0),
  };
}

function markPcPayoutPaid(id, paidBy = null) {
  const entry = getPcPayoutById(id);
  if (!entry || entry.paid_at) return null;
  entry.paid_at = Date.now();
  entry.paid_by = paidBy ? String(paidBy) : null;
  save();
  return entry;
}

function findMatchingPcPendingPayout(guildId, userId, amount = null) {
  const pending = getPcPendingPayouts(guildId).filter(p => p.user_id === String(userId));
  if (!pending.length) return null;
  if (amount !== null && amount !== undefined) {
    const exact = pending.find(p => p.amount === Number(amount));
    if (exact) return exact;
    const gte = pending.find(p => Number(amount) >= p.amount);
    if (gte) return gte;
  }
  return pending[0];
}

// ── Vouch DM Reminder Preference ─────────────────────────────
function getVouchReminder(guildId, userId) {
  const row = state.vouch_prefs.find(e => e.guild_id === guildId && e.user_id === userId);
  return !!row?.dm_reminder;
}

function setVouchReminder(guildId, userId, enabled) {
  let row = state.vouch_prefs.find(e => e.guild_id === guildId && e.user_id === userId);
  if (!row) {
    row = { guild_id: guildId, user_id: userId, dm_reminder: 0 };
    state.vouch_prefs.push(row);
  }
  row.dm_reminder = enabled ? 1 : 0;
  save();
}

// ── Hunt Rewards ──────────────────────────────────────────────
// Balance accumulates continuously (no fixed goal, unlike pray/curse) —
// every qualifying tier-animal catch adds to it. claims/total_claimed are
// lifetime stats, balance resets to 0 on each claim.
function getHuntEntry(guildId, userId) {
  return state.hunt_earnings.find(e => e.guild_id === guildId && e.user_id === userId) || null;
}

function addHuntEarnings(guildId, userId, userName, amount) {
  let entry = state.hunt_earnings.find(e => e.guild_id === guildId && e.user_id === userId);
  if (!entry) {
    entry = { guild_id: guildId, user_id: userId, user_name: userName, balance: 0, claims: 0, total_claimed: 0 };
    state.hunt_earnings.push(entry);
  }
  entry.balance += amount;
  entry.user_name = userName;
  save();
  return entry;
}

function claimHunt(guildId, userId) {
  const entry = state.hunt_earnings.find(e => e.guild_id === guildId && e.user_id === userId);
  if (!entry || entry.balance <= 0) return null;
  const claimed = entry.balance;
  entry.balance = 0;
  entry.claims = (entry.claims || 0) + 1;
  entry.total_claimed = (entry.total_claimed || 0) + claimed;
  save();
  return claimed;
}

// ── Dividers ─────────────────────────────────────────────────────
function getDividers() {
  return state.dividers;
}

function setDividers(urls) {
  state.dividers = urls;
  save();
}

function addDivider(url) {
  if (!state.dividers.includes(url)) {
    state.dividers.push(url);
    save();
  }
}

function getRandomDivider() {
  if (!state.dividers || state.dividers.length === 0) return null;
  return state.dividers[Math.floor(Math.random() * state.dividers.length)];
}

// ── Daily Stats (owo / hunt / battle) ────────────────────────────────────
// Day keys are PT calendar dates ('YYYY-MM-DD') computed by the caller —
// this file stays timezone-agnostic, same as everywhere else here. Kept
// around ~60 days for the +s stat command (today/week/month/last-month),
// then pruned by the caller via pruneDailyStats on each daily reset.
function addStatEvent(guildId, userId, dayKey, metric) {
  if (!state.daily_stats[guildId]) state.daily_stats[guildId] = {};
  if (!state.daily_stats[guildId][userId]) state.daily_stats[guildId][userId] = {};
  if (!state.daily_stats[guildId][userId][dayKey]) state.daily_stats[guildId][userId][dayKey] = { owo: 0, hunt: 0, battle: 0 };
  const bucket = state.daily_stats[guildId][userId][dayKey];
  bucket[metric] = (bucket[metric] || 0) + 1;
  save();
}

function getStatsForDays(guildId, userId, dayKeys) {
  const totals = { owo: 0, hunt: 0, battle: 0 };
  const user = state.daily_stats[guildId]?.[userId];
  if (!user) return totals;
  for (const day of dayKeys) {
    const b = user[day];
    if (!b) continue;
    totals.owo += b.owo || 0;
    totals.hunt += b.hunt || 0;
    totals.battle += b.battle || 0;
  }
  return totals;
}

function getAllGuildOwoCountsForKeys(guildId, dayKeys) {
  const counts = new Map();
  const guildStats = state.daily_stats?.[guildId];
  if (!guildStats || !Array.isArray(dayKeys) || !dayKeys.length) return counts;
  for (const [userId, daysObj] of Object.entries(guildStats)) {
    let sum = 0;
    for (const dKey of dayKeys) {
      sum += daysObj?.[dKey]?.owo || 0;
    }
    if (sum > 0) counts.set(userId, sum);
  }
  return counts;
}

// ── General Message Stats (Total + Rolling PT Days) ─────────────
function incrementUserMessage(guildId, userId, dayKeyStr) {
  state.message_stats ||= {};
  state.message_stats[guildId] ||= {};
  let entry = state.message_stats[guildId][userId];
  if (!entry) {
    entry = { total: 0, days: {} };
    state.message_stats[guildId][userId] = entry;
  }
  entry.total = (entry.total || 0) + 1;
  if (dayKeyStr) {
    entry.days ||= {};
    entry.days[dayKeyStr] = (entry.days[dayKeyStr] || 0) + 1;
  }
  scheduleDeferredSave();
}

function replaceGuildMessageStats(guildId, usersObj) {
  state.message_stats ||= {};
  state.message_stats[guildId] = usersObj || {};
  save();
}

function getUserMessageStats(guildId, userId, todayDayKey, weekKeys = [], monthKeys = []) {
  const entry = state.message_stats?.[guildId]?.[userId];
  if (!entry) return { today: 0, week: 0, month: 0, total: 0 };
  const days = entry.days || {};
  const sumKeys = (keys) => keys.reduce((acc, k) => acc + (days[k] || 0), 0);
  return {
    today: todayDayKey ? (days[todayDayKey] || 0) : 0,
    week: sumKeys(weekKeys),
    month: sumKeys(monthKeys),
    total: Number(entry.total) || 0,
  };
}

function pruneMessageStats(cutoffDayKey) {
  if (!state.message_stats) return;
  let changed = false;
  for (const guildId of Object.keys(state.message_stats)) {
    for (const entry of Object.values(state.message_stats[guildId])) {
      if (!entry?.days) continue;
      for (const day of Object.keys(entry.days)) {
        if (day < cutoffDayKey) {
          delete entry.days[day];
          changed = true;
        }
      }
    }
  }
  if (changed) save();
}

function getGuildMessageStatsSummary(guildId, todayDayKey, yesterdayDayKey) {
  const guildStats = state.message_stats?.[guildId];
  if (!guildStats) return { todayTotal: 0, yesterdayTop: null };

  let todayTotal = 0;
  let topUserId = null;
  let topCount = 0;

  for (const [userId, entry] of Object.entries(guildStats)) {
    if (!entry?.days) continue;
    if (todayDayKey) todayTotal += entry.days[todayDayKey] || 0;
    if (yesterdayDayKey) {
      const yc = entry.days[yesterdayDayKey] || 0;
      if (yc > topCount) {
        topCount = yc;
        topUserId = userId;
      }
    }
  }

  return {
    todayTotal,
    yesterdayTop: topUserId ? { userId: topUserId, count: topCount } : null,
  };
}

// ── Server Boost Member State ───────────────────────────────────
function getBoostMemberState(guildId, userId) {
  return state.boost_state?.[guildId]?.[String(userId)] || null;
}

function saveBoostMemberState(guildId, userId, entry) {
  state.boost_state ||= {};
  state.boost_state[guildId] ||= {};
  if (entry) state.boost_state[guildId][String(userId)] = entry;
  else delete state.boost_state[guildId][String(userId)];
  save();
}

function getAllBoostMembers(guildId) {
  return Object.entries(state.boost_state?.[guildId] || {}).map(([userId, data]) => ({ userId, ...data }));
}

// Deletes any day bucket older than cutoffDayKey (string-comparable since
// keys are zero-padded 'YYYY-MM-DD'). Called once a day from the existing
// daily reset — not its own schedule.
function pruneDailyStats(cutoffDayKey) {
  let changed = false;
  for (const guildId of Object.keys(state.daily_stats)) {
    for (const userId of Object.keys(state.daily_stats[guildId])) {
      for (const day of Object.keys(state.daily_stats[guildId][userId])) {
        if (day < cutoffDayKey) { delete state.daily_stats[guildId][userId][day]; changed = true; }
      }
      if (Object.keys(state.daily_stats[guildId][userId]).length === 0) delete state.daily_stats[guildId][userId];
    }
    if (Object.keys(state.daily_stats[guildId]).length === 0) delete state.daily_stats[guildId];
  }
  if (changed) save();
}

// ── Channel Ignores (per category) ──────────────────────────────
function getIgnoredChannels(guildId) {
  return getConfig(guildId)?.ignored_channels || {};
}

function isCategoryIgnored(guildId, category, channelId) {
  const map = getConfig(guildId)?.ignored_channels;
  const list = map?.[category];
  return Array.isArray(list) && list.includes(channelId);
}

function setCategoryIgnored(guildId, category, channelId, ignored) {
  const prev = getIgnoredChannels(guildId);
  const current = Array.isArray(prev[category]) ? [...prev[category]] : [];
  let updated;
  if (ignored) {
    if (current.includes(channelId)) return false;
    updated = [...current, channelId];
  } else {
    if (!current.includes(channelId)) return false;
    updated = current.filter(id => id !== channelId);
  }
  const nextMap = { ...prev };
  if (updated.length) nextMap[category] = updated;
  else delete nextMap[category];
  setConfigField(guildId, 'ignored_channels', nextMap);
  return true;
}

// ── Welcome Sent Tracking (24h auto-delete on leave) ────────────
function addWelcomeSent({ guildId, userId, channelId, messageId, joinedAt }) {
  state.welcome_sent = state.welcome_sent.filter(e => !(e.guild_id === guildId && e.user_id === userId));
  state.welcome_sent.push({ guild_id: guildId, user_id: userId, channel_id: channelId, message_id: messageId, joined_at: joinedAt });
  save();
}

function getWelcomeSent(guildId, userId) {
  return state.welcome_sent.find(e => e.guild_id === guildId && e.user_id === userId) || null;
}

function deleteWelcomeSent(guildId, userId) {
  const before = state.welcome_sent.length;
  state.welcome_sent = state.welcome_sent.filter(e => !(e.guild_id === guildId && e.user_id === userId));
  if (state.welcome_sent.length !== before) save();
}

function pruneWelcomeSent(maxAgeMs = 24 * 60 * 60 * 1000) {
  const cutoff = Date.now() - maxAgeMs;
  const before = state.welcome_sent.length;
  state.welcome_sent = state.welcome_sent.filter(e => e.joined_at >= cutoff);
  if (state.welcome_sent.length !== before) save();
}

// ── Bump Timer Persistence ──────────────────────────────────────
function setBumpTimerState(guildId, channelId, nextPingAt) {
  state.bump_timers[guildId] = { channel_id: channelId, next_ping_at: nextPingAt };
  save();
}

function getBumpTimerState(guildId) {
  return state.bump_timers[guildId] || null;
}

function getAllBumpTimerStates() {
  return state.bump_timers;
}

function clearBumpTimerState(guildId) {
  if (state.bump_timers[guildId]) {
    delete state.bump_timers[guildId];
    save();
  }
}

// ── Donations (Currency Transfers) ──────────────────────────────
function getDonorTotal(guildId, userId) {
  let sum = 0;
  for (const d of state.donations) {
    if (d.guild_id === guildId && d.sender_id === userId) sum += Number(d.amount) || 0;
  }
  return sum;
}

function recordDonationTransfer({ guildId, messageId, channelId = null, senderId, recipientId, amount, recordedAt = Date.now(), source = 'owo', actorId = null }) {
  const existing = state.donations.find(d => d.guild_id === guildId && d.message_id === String(messageId));
  if (existing) {
    return { recorded: false, totalAmount: getDonorTotal(guildId, senderId) };
  }
  const currentTotal = getDonorTotal(guildId, senderId);
  if (currentTotal + amount < 0) {
    throw new RangeError('Donation adjustment cannot reduce the total below zero.');
  }
  state.donations.push({
    guild_id: guildId,
    message_id: String(messageId),
    channel_id: channelId ? String(channelId) : null,
    sender_id: String(senderId),
    recipient_id: String(recipientId),
    amount: Number(amount),
    recorded_at: Number(recordedAt),
    source,
    actor_id: actorId ? String(actorId) : null,
  });
  save();
  return { recorded: true, totalAmount: currentTotal + Number(amount) };
}

function getDonorHistory(guildId, userId, page = 1, pageSize = 5) {
  const all = state.donations
    .filter(d => d.guild_id === guildId && d.sender_id === userId)
    .sort((a, b) => (b.recorded_at - a.recorded_at) || String(b.message_id).localeCompare(String(a.message_id)));
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const entries = all.slice((safePage - 1) * pageSize, safePage * pageSize);
  return { entries, total, page: safePage, totalPages };
}

function getDonationLeaderboardRows(guildId, limit = 10) {
  const totals = new Map();
  for (const d of state.donations) {
    if (d.guild_id !== guildId || !d.sender_id || d.sender_id === 'unknown') continue;
    totals.set(d.sender_id, (totals.get(d.sender_id) || 0) + (Number(d.amount) || 0));
  }
  const active = [...totals.entries()]
    .filter(([, amt]) => amt > 0)
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
  const totalAmount = active.reduce((acc, [, amt]) => acc + amt, 0);
  const sliced = typeof limit === 'number' && limit > 0 ? active.slice(0, limit) : active;
  return {
    rows: sliced.map(([userId, amount]) => ({ userId, amount })),
    summary: { donors: active.length, totalAmount },
  };
}

function getAllGuildDonorIds(guildId) {
  const set = new Set();
  for (const d of state.donations) {
    if (d.guild_id === guildId && d.sender_id) set.add(d.sender_id);
  }
  return [...set];
}

function clearGuildDonations(guildId, { keepManual = true } = {}) {
  const before = state.donations.length;
  state.donations = state.donations.filter(d => {
    if (d.guild_id !== guildId) return true;
    return keepManual && d.source === 'manual';
  });
  if (state.donations.length !== before) save();
}

// ── Mail Claims (Missed / Unclaimed Pray/Curse & Future Claims) ──
function addMailClaim({ guildId, userId, kind = 'praycurse', pcType = 'pray', pcGoal = 0, targetId = null, count = 0, amount = 0 }) {
  // Prevent duplicate open mail claim for the exact same active pc event completion
  const dup = state.mail_claims.find(m =>
    m.guild_id === guildId && m.user_id === userId && m.kind === kind && !m.claimed_at &&
    m.pc_type === pcType && m.target_id === targetId && m.amount === amount && m.count === count
  );
  if (dup) return dup;
  const entry = {
    id: nextId('mail_claims'),
    guild_id: guildId,
    user_id: userId,
    kind,
    pc_type: pcType,
    pc_goal: pcGoal,
    target_id: targetId,
    count,
    amount,
    created_at: Date.now(),
    claimed_at: null,
  };
  state.mail_claims.push(entry);
  save();
  return entry;
}

function getUnclaimedMailForUser(guildId, userId) {
  return state.mail_claims.filter(m => m.guild_id === guildId && m.user_id === userId && !m.claimed_at);
}

function getMailClaimById(id) {
  return state.mail_claims.find(m => m.id === id) || null;
}

function markMailClaimed(id) {
  const entry = state.mail_claims.find(m => m.id === id);
  if (!entry || entry.claimed_at) return null;
  entry.claimed_at = Date.now();
  save();
  return entry;
}

function clearGuildMailClaims(guildId, kind = null) {
  const before = state.mail_claims.length;
  state.mail_claims = state.mail_claims.filter(m => m.guild_id !== guildId || (kind && m.kind !== kind));
  if (state.mail_claims.length !== before) save();
}

// ── Private Timed Rewards (Donor Channels & Custom Roles) ───────
function ensurePrivateGuild(guildId) {
  if (!state.private_rewards[guildId]) {
    state.private_rewards[guildId] = {
      settings: { categoryId: null, positionRoleId: null, logId: null, noticeChannelId: null, rewards: {} },
      members: {},
      issued: {},
    };
  }
  const g = state.private_rewards[guildId];
  g.settings ||= { categoryId: null, positionRoleId: null, logId: null, noticeChannelId: null, rewards: {} };
  g.settings.rewards ||= {};
  g.members ||= {};
  g.issued ||= {};
  return g;
}

function getPrivateSettings(guildId) {
  return ensurePrivateGuild(guildId).settings;
}

function savePrivateSettings(guildId, settings) {
  const g = ensurePrivateGuild(guildId);
  g.settings = settings;
  save();
}

function getPrivateMember(guildId, userId) {
  const g = ensurePrivateGuild(guildId);
  if (!g.members[userId]) {
    g.members[userId] = { bank: { channel: 0, role: 0 }, giftBank: { channel: 0, role: 0 }, resources: {}, editAt: 0, revision: 0 };
  }
  const m = g.members[userId];
  m.bank ||= { channel: 0, role: 0 };
  m.giftBank ||= { channel: 0, role: 0 };
  m.resources ||= {};
  return m;
}

function savePrivateMember(guildId, userId, value) {
  const g = ensurePrivateGuild(guildId);
  g.members[userId] = value;
  save();
}

function getAllPrivateMembers(guildId) {
  const g = ensurePrivateGuild(guildId);
  return Object.entries(g.members).map(([userId, memberState]) => ({ userId, state: memberState }));
}

function getAllPrivateGuildIds() {
  return Object.keys(state.private_rewards || {});
}

function hasPrivateIssued(guildId, userId, roleId, kind) {
  const g = ensurePrivateGuild(guildId);
  return Boolean(g.issued[`${userId}:${roleId}:${kind}`]);
}

function getPrivateIssuedValue(guildId, userId, roleId, kind) {
  const g = ensurePrivateGuild(guildId);
  const v = g.issued[`${userId}:${roleId}:${kind}`];
  return v === undefined ? null : v;
}

function setPrivateIssuedValue(guildId, userId, roleId, kind, val) {
  const g = ensurePrivateGuild(guildId);
  const k = `${userId}:${roleId}:${kind}`;
  if (val === 0 || val === null || val === undefined || val === false) {
    delete g.issued[k];
  } else {
    g.issued[k] = val;
  }
  save();
}

function markPrivateIssued(guildId, userId, roleId, kind, amountMs = true) {
  const g = ensurePrivateGuild(guildId);
  const k = `${userId}:${roleId}:${kind}`;
  if (g.issued[k]) return false;
  g.issued[k] = amountMs;
  save();
  return true;
}

// ── Moderation Cases, Timed Punishments & Appeals ───────────────
function nextModCaseNum(guildId) {
  let maxNum = 0;
  for (const c of state.mod_cases) {
    if (c.guild_id === guildId && Number(c.case_num) > maxNum) maxNum = Number(c.case_num);
  }
  return maxNum + 1;
}

function addModCase({
  guildId, action, targetId, targetTag = null, modId, modTag = null,
  reason = 'No reason provided.', durationMs = null, expiresAt = null,
  proofUrl = null, appealable = false, logChannelId = null, logMessageId = null, active = true, roleId = null,
}) {
  const entry = {
    guild_id: guildId,
    case_num: nextModCaseNum(guildId),
    action,
    target_id: String(targetId),
    target_tag: targetTag ? String(targetTag) : null,
    mod_id: String(modId),
    mod_tag: modTag ? String(modTag) : null,
    reason: String(reason || 'No reason provided.'),
    duration_ms: durationMs ? Number(durationMs) : null,
    expires_at: expiresAt ? Number(expiresAt) : null,
    proof_url: proofUrl || null,
    appealable: Boolean(appealable),
    log_channel_id: logChannelId || null,
    log_message_id: logMessageId || null,
    role_id: roleId ? String(roleId) : null,
    active: Boolean(active),
    created_at: Date.now(),
  };
  state.mod_cases.push(entry);
  save();
  return entry;
}

function getModCase(guildId, caseNum) {
  return state.mod_cases.find(c => c.guild_id === guildId && c.case_num === Number(caseNum)) || null;
}

function getModCasesForUser(guildId, userId) {
  return state.mod_cases
    .filter(c => c.guild_id === guildId && c.target_id === String(userId))
    .sort((a, b) => b.case_num - a.case_num);
}

function getActiveWarningsForUser(guildId, userId) {
  return state.mod_cases
    .filter(c => c.guild_id === guildId && c.target_id === String(userId) && c.action === 'warn' && c.active !== false)
    .sort((a, b) => b.case_num - a.case_num);
}

function updateModCase(guildId, caseNum, patch) {
  const entry = getModCase(guildId, caseNum);
  if (!entry) return null;
  Object.assign(entry, patch);
  save();
  return entry;
}

function deactivateWarningsForUser(guildId, userId) {
  let count = 0;
  for (const c of state.mod_cases) {
    if (c.guild_id === guildId && c.target_id === String(userId) && c.action === 'warn' && c.active !== false) {
      c.active = false;
      count++;
    }
  }
  if (count) save();
  return count;
}

function addModTimer({ guildId, userId, kind, caseNum = null, roleId = null, modId = null, reason = null, expiresAt }) {
  state.mod_timers = state.mod_timers.filter(t => {
    if (t.guild_id !== guildId || t.user_id !== String(userId) || t.kind !== kind) return true;
    if (kind === 'temprole') return t.role_id !== (roleId ? String(roleId) : null);
    return false;
  });
  const entry = {
    guild_id: guildId,
    user_id: String(userId),
    kind,
    case_num: caseNum,
    role_id: roleId ? String(roleId) : null,
    mod_id: modId ? String(modId) : null,
    reason: reason ? String(reason) : null,
    expires_at: Number(expiresAt),
  };
  state.mod_timers.push(entry);
  save();
  return entry;
}

function getAllModTimers() {
  return [...state.mod_timers];
}

function deleteModTimer(guildId, userId, kind, roleId = null) {
  const before = state.mod_timers.length;
  state.mod_timers = state.mod_timers.filter(t => {
    if (t.guild_id !== guildId || t.user_id !== String(userId) || t.kind !== kind) return true;
    if (roleId) return t.role_id !== String(roleId);
    return false;
  });
  if (state.mod_timers.length !== before) save();
}

function getRewardBanExpiry(guildId, userId, roleId = '1538240107121999904') {
  const now = Date.now();
  const uid = String(userId);
  const rid = String(roleId);
  let latest = null;
  for (const t of state.mod_timers || []) {
    if (t.guild_id === guildId && t.user_id === uid && t.kind === 'temprole' && t.role_id === rid && Number(t.expires_at) > now) {
      if (!latest || t.expires_at > latest) latest = Number(t.expires_at);
    }
  }
  for (const u of state.unban_pending || []) {
    if (u.guild_id === guildId && u.player_id === uid && (!u.role_id || u.role_id === rid) && Number(u.unban_at) > now) {
      if (!latest || u.unban_at > latest) latest = Number(u.unban_at);
    }
  }
  return latest;
}

function addAppeal({ guildId, caseNum, userId, userTag = null, action, reasonText, extraText = null, staffChannelId = null, staffMessageId = null }) {
  const entry = {
    id: nextId('mod_appeals'),
    guild_id: guildId,
    case_num: Number(caseNum),
    user_id: String(userId),
    user_tag: userTag ? String(userTag) : null,
    action,
    status: 'pending',
    reason_text: String(reasonText || ''),
    extra_text: extraText ? String(extraText) : null,
    reviewed_by: null,
    review_note: null,
    staff_channel_id: staffChannelId || null,
    staff_message_id: staffMessageId || null,
    created_at: Date.now(),
    reviewed_at: null,
  };
  state.mod_appeals.push(entry);
  save();
  return entry;
}

function getAppealById(id) {
  return state.mod_appeals.find(a => a.id === Number(id)) || null;
}

function getAppealByCase(guildId, caseNum) {
  return state.mod_appeals.find(a => a.guild_id === guildId && a.case_num === Number(caseNum)) || null;
}

function getPendingAppeals(guildId) {
  return state.mod_appeals
    .filter(a => a.guild_id === guildId && a.status === 'pending')
    .sort((a, b) => a.created_at - b.created_at);
}

function updateAppeal(id, patch) {
  const entry = getAppealById(id);
  if (!entry) return null;
  Object.assign(entry, patch);
  save();
  return entry;
}

// ── Vanity / Server Tag Equip Tracking ──────────────────────────
function getVanityTagState(guildId, userId) {
  return state.vanity_tags?.[`${guildId}:${userId}`] || null;
}

function setVanityTagState(guildId, userId, info) {
  state.vanity_tags ||= {};
  const key = `${guildId}:${userId}`;
  if (info) state.vanity_tags[key] = info;
  else delete state.vanity_tags[key];
  save();
}

// ── Payout Earnings (from OwO Payout Channels) ──────────────────
function recordPayoutEarning({ guildId, messageId, channelId, staffId, playerId, amount, recordedAt = Date.now() }) {
  state.payout_earnings ||= [];
  const exists = state.payout_earnings.some(e => e.guild_id === guildId && e.message_id === String(messageId));
  if (exists) return false;
  state.payout_earnings.push({
    guild_id: guildId,
    message_id: String(messageId),
    channel_id: String(channelId),
    staff_id: String(staffId),
    player_id: String(playerId),
    amount: Number(amount) || 0,
    recorded_at: Number(recordedAt) || Date.now(),
  });
  save();
  return true;
}

function recordPayoutEarningsBatch(guildId, entries = []) {
  state.payout_earnings ||= [];
  const existing = new Set(
    state.payout_earnings.filter(e => e.guild_id === guildId).map(e => e.message_id)
  );
  let recordedCount = 0;
  let totalAdded = 0;
  for (const item of entries) {
    const mid = String(item.messageId);
    if (existing.has(mid)) continue;
    existing.add(mid);
    const amt = Number(item.amount) || 0;
    if (amt <= 0) continue;
    state.payout_earnings.push({
      guild_id: guildId,
      message_id: mid,
      channel_id: String(item.channelId),
      staff_id: String(item.staffId),
      player_id: String(item.playerId),
      amount: amt,
      recorded_at: Number(item.recordedAt) || Date.now(),
    });
    recordedCount++;
    totalAdded += amt;
  }
  if (recordedCount > 0) save();
  return { recordedCount, totalAdded };
}

function getUserEarnings(guildId, userId) {
  const list = (state.payout_earnings || [])
    .filter(e => e.guild_id === guildId && e.player_id === userId)
    .sort((a, b) => (b.recorded_at || 0) - (a.recorded_at || 0));

  let totalEarned = 0;
  const chMap = new Map();
  for (const e of list) {
    const amt = Number(e.amount) || 0;
    totalEarned += amt;
    const prev = chMap.get(e.channel_id) || { channelId: e.channel_id, total: 0, count: 0 };
    prev.total += amt;
    prev.count += 1;
    chMap.set(e.channel_id, prev);
  }
  const byChannel = [...chMap.values()].sort((a, b) => b.total - a.total);
  return {
    totalEarned,
    count: list.length,
    byChannel,
    recent: list.slice(0, 5),
    firstAt: list.length ? list[list.length - 1].recorded_at : null,
    lastAt: list.length ? list[0].recorded_at : null,
  };
}

function getGuildEarningsSummary(guildId) {
  const list = (state.payout_earnings || []).filter(e => e.guild_id === guildId);
  let totalPaid = 0;
  const players = new Set();
  for (const e of list) {
    totalPaid += Number(e.amount) || 0;
    players.add(e.player_id);
  }
  return { totalPaid, count: list.length, playerCount: players.size };
}

function clearGuildEarnings(guildId) {
  state.payout_earnings ||= [];
  const before = state.payout_earnings.length;
  state.payout_earnings = state.payout_earnings.filter(e => e.guild_id !== guildId);
  if (state.payout_earnings.length !== before) save();
}

// ── Leveling Data (Cumulative Eligible Message Counts + Levels) ──
function getLevelEntry(guildId, userId) {
  return state.level_data?.[guildId]?.[userId] || null;
}

function getGuildLevelEntries(guildId) {
  return state.level_data?.[guildId] || {};
}

function setLevelEntry(guildId, userId, entry, defer = false) {
  state.level_data ||= {};
  state.level_data[guildId] ||= {};
  if (entry) {
    state.level_data[guildId][userId] = entry;
  } else {
    delete state.level_data[guildId][userId];
  }
  if (defer) scheduleDeferredSave();
  else save();
}

function replaceGuildLevelEntries(guildId, entriesObj) {
  state.level_data ||= {};
  state.level_data[guildId] = entriesObj || {};
  save();
}

function getAllMessageStatsForGuild(guildId) {
  return state.message_stats?.[guildId] || {};
}

// ── Per-Command Role Access Control ─────────────────────────────
function getCommandAccessMap(guildId) {
  return { ...(state.guild_config?.[guildId]?.command_access || {}) };
}

function getCommandAccessRoles(guildId, cmdKey) {
  const map = state.guild_config?.[guildId]?.command_access;
  const list = map?.[String(cmdKey || '').toLowerCase()];
  return Array.isArray(list) ? [...list] : [];
}

function grantCommandAccessRole(guildId, cmdKey, roleId) {
  const key = String(cmdKey || '').toLowerCase();
  const map = getCommandAccessMap(guildId);
  const cur = Array.isArray(map[key]) ? [...map[key]] : [];
  if (!cur.includes(roleId)) cur.push(roleId);
  map[key] = cur;
  setConfigField(guildId, 'command_access', map);
  return cur;
}

function revokeCommandAccessRole(guildId, cmdKey, roleId) {
  const key = String(cmdKey || '').toLowerCase();
  const map = getCommandAccessMap(guildId);
  const cur = Array.isArray(map[key]) ? map[key].filter(id => id !== roleId) : [];
  if (cur.length) map[key] = cur;
  else delete map[key];
  setConfigField(guildId, 'command_access', Object.keys(map).length ? map : undefined);
  return cur;
}

function clearCommandAccess(guildId, cmdKey = null) {
  if (!cmdKey) {
    setConfigField(guildId, 'command_access', undefined);
    return {};
  }
  const key = String(cmdKey || '').toLowerCase();
  const map = getCommandAccessMap(guildId);
  delete map[key];
  setConfigField(guildId, 'command_access', Object.keys(map).length ? map : undefined);
  return map;
}

// ── Dike Coin Economy ───────────────────────────────────────────
function emptyEconWallet() {
  return {
    balance: 0,
    lifetime_earned: 0,
    converted_coins: 0,
    cowoncy_received: 0,
    drops_claimed: 0,
    drop_counts: {
      common: 0, rare: 0, epic: 0, mythic: 0, legendary: 0, fable: 0, hidden: 0,
    },
    source_totals: {},
    daily: {
      day_key: null,
      completed: { cookie: false, clover: false, daily500: false },
      earned_today: 0,
      drops_today: 0,
    },
  };
}

function normalizeEconWallet(raw) {
  const base = emptyEconWallet();
  if (!raw || typeof raw !== 'object') return base;
  return {
    ...base,
    ...raw,
    drop_counts: { ...base.drop_counts, ...(raw.drop_counts || {}) },
    source_totals: { ...(raw.source_totals || {}) },
    daily: {
      ...base.daily,
      ...(raw.daily || {}),
      completed: { ...base.daily.completed, ...(raw.daily?.completed || {}) },
    },
  };
}

function getEconWallet(guildId, userId) {
  if (!state.econ_wallets) state.econ_wallets = {};
  if (!state.econ_wallets[guildId]) state.econ_wallets[guildId] = {};
  return normalizeEconWallet(state.econ_wallets[guildId][userId]);
}

function saveEconWallet(guildId, userId, wallet) {
  if (!state.econ_wallets) state.econ_wallets = {};
  if (!state.econ_wallets[guildId]) state.econ_wallets[guildId] = {};
  state.econ_wallets[guildId][userId] = normalizeEconWallet(wallet);
  save();
  return state.econ_wallets[guildId][userId];
}

function getGuildEconWallets(guildId) {
  return state.econ_wallets?.[guildId] || {};
}

function addEconTransaction({ guildId, userId, kind, coins = 0, cowoncy = 0, peerId = null, note = '' }) {
  if (!state.econ_transactions) state.econ_transactions = [];
  const entry = {
    id: nextId('econ_transactions'),
    guild_id: guildId,
    user_id: userId,
    kind,
    coins,
    cowoncy,
    peer_id: peerId,
    note,
    created_at: Date.now(),
  };
  state.econ_transactions.push(entry);
  if (state.econ_transactions.length > 5000) {
    state.econ_transactions = state.econ_transactions.slice(-5000);
  }
  save();
  return entry;
}

function getEconTransactions(guildId, userId = null, limit = 25) {
  const rows = (state.econ_transactions || []).filter(
    t => t.guild_id === guildId && (!userId || t.user_id === userId)
  );
  return rows.slice(-limit).reverse();
}

function getEconDropState(guildId) {
  return state.econ_drop_state?.[guildId] || { next_drop_at: null, last_drop_at: null, active_drop: null };
}

function setEconDropState(guildId, dropState) {
  if (!state.econ_drop_state) state.econ_drop_state = {};
  state.econ_drop_state[guildId] = dropState;
  save();
  return state.econ_drop_state[guildId];
}

function addEconMail({ guildId, userId, amount = 0, title = 'Dike Economy Gift', message = '', panelChannelId = null, fromId = null, batchKey = null }) {
  if (!state.econ_mails) state.econ_mails = [];
  if (batchKey && state.econ_mails.some(m => m.guild_id === guildId && m.user_id === userId && m.batch_key === batchKey)) {
    return null;
  }
  const entry = {
    id: nextId('econ_mails'),
    guild_id: guildId,
    user_id: userId,
    amount: Math.max(0, Math.floor(Number(amount) || 0)),
    title: String(title || 'Dike Economy Gift').slice(0, 120),
    message: String(message || '').slice(0, 1000),
    panel_channel_id: panelChannelId || null,
    from_id: fromId || null,
    batch_key: batchKey || null,
    created_at: Date.now(),
    claimed_at: null,
  };
  state.econ_mails.push(entry);
  save();
  return entry;
}

function addEconMailsBatch(items) {
  if (!state.econ_mails) state.econ_mails = [];
  const created = [];
  for (const raw of items) {
    const batchKey = raw.batchKey || null;
    if (batchKey && state.econ_mails.some(m => m.guild_id === raw.guildId && m.user_id === raw.userId && m.batch_key === batchKey)) {
      continue;
    }
    const entry = {
      id: nextId('econ_mails'),
      guild_id: raw.guildId,
      user_id: raw.userId,
      amount: Math.max(0, Math.floor(Number(raw.amount) || 0)),
      title: String(raw.title || 'Dike Economy Gift').slice(0, 120),
      message: String(raw.message || '').slice(0, 1000),
      panel_channel_id: raw.panelChannelId || null,
      from_id: raw.fromId || null,
      batch_key: batchKey,
      created_at: Date.now(),
      claimed_at: null,
    };
    state.econ_mails.push(entry);
    created.push(entry);
  }
  if (created.length) save();
  return created;
}

function getUnclaimedEconMail(guildId, userId) {
  return (state.econ_mails || []).filter(m => m.guild_id === guildId && m.user_id === userId && !m.claimed_at);
}

function getEconMailById(id) {
  return (state.econ_mails || []).find(m => m.id === id) || null;
}

function markEconMailClaimed(id) {
  const entry = (state.econ_mails || []).find(m => m.id === id);
  if (!entry || entry.claimed_at) return null;
  entry.claimed_at = Date.now();
  save();
  return entry;
}

function hasEconMailBatch(guildId, batchKey) {
  return (state.econ_mails || []).some(m => m.guild_id === guildId && m.batch_key === batchKey);
}

function addEconGift({
  guildId, senderId, senderName = '', recipientId, recipientName = '',
  recipientAvatar = null, amount = 0, note = '', ownerGift = false,
}) {
  if (!state.econ_gifts) state.econ_gifts = [];
  const entry = {
    id: nextId('econ_gifts'),
    guild_id: guildId,
    sender_id: String(senderId),
    sender_name: String(senderName || '').slice(0, 64),
    recipient_id: String(recipientId),
    recipient_name: String(recipientName || '').slice(0, 64),
    recipient_avatar: recipientAvatar || null,
    amount: Math.max(1, Math.floor(Number(amount) || 0)),
    note: String(note || '').slice(0, 250),
    owner_gift: Boolean(ownerGift),
    created_at: Date.now(),
    unwrapped_at: null,
    thanked_at: null,
  };
  state.econ_gifts.push(entry);
  if (state.econ_gifts.length > 1000) {
    state.econ_gifts = state.econ_gifts.slice(-1000);
  }
  save();
  return entry;
}

function getEconGift(id) {
  return (state.econ_gifts || []).find(g => g.id === Number(id)) || null;
}

function markEconGiftUnwrapped(id) {
  const entry = getEconGift(id);
  if (!entry || entry.unwrapped_at) return null;
  entry.unwrapped_at = Date.now();
  save();
  return entry;
}

function markEconGiftThanked(id) {
  const entry = getEconGift(id);
  if (!entry || entry.thanked_at) return null;
  entry.thanked_at = Date.now();
  save();
  return entry;
}

// ── Giveaways & Templates ───────────────────────────────────────
function addGiveaway(data) {
  if (!state.giveaways) state.giveaways = [];
  const entry = {
    id: nextId('giveaways'),
    entries: {},
    winners: [],
    claimed_by: [],
    created_at: Date.now(),
    ...data,
  };
  state.giveaways.push(entry);
  save();
  return entry;
}

function getGiveaway(idOrMsgId) {
  const s = String(idOrMsgId || '').trim();
  if (!s) return null;
  return (state.giveaways || []).find(g => String(g.id) === s || String(g.message_id || '') === s) || null;
}

function getGuildGiveaways(guildId) {
  return (state.giveaways || []).filter(g => g.guild_id === guildId);
}

function getAllGiveaways() {
  return [...(state.giveaways || [])];
}

function updateGiveaway(id, patch = {}) {
  const entry = (state.giveaways || []).find(g => g.id === Number(id));
  if (!entry) return null;
  Object.assign(entry, patch);
  save();
  return entry;
}

function saveGiveaways() {
  save();
}

function deleteGiveaway(id) {
  const before = (state.giveaways || []).length;
  state.giveaways = (state.giveaways || []).filter(g => g.id !== Number(id));
  if (state.giveaways.length !== before) save();
}

function addGiveawayTemplate({ guildId, name, createdBy, config }) {
  if (!state.giveaway_templates) state.giveaway_templates = [];
  const cleanName = String(name || '').trim().slice(0, 50);
  const existingIdx = state.giveaway_templates.findIndex(
    t => t.guild_id === guildId && t.name.toLowerCase() === cleanName.toLowerCase()
  );
  const entry = {
    id: existingIdx >= 0 ? state.giveaway_templates[existingIdx].id : nextId('giveaway_templates'),
    guild_id: guildId,
    name: cleanName,
    created_by: String(createdBy),
    config: config || {},
    updated_at: Date.now(),
  };
  if (existingIdx >= 0) state.giveaway_templates[existingIdx] = entry;
  else state.giveaway_templates.push(entry);
  save();
  return entry;
}

function getGiveawayTemplates(guildId) {
  return (state.giveaway_templates || []).filter(t => t.guild_id === guildId);
}

function getGiveawayTemplate(guildId, nameOrId) {
  const s = String(nameOrId || '').trim().toLowerCase();
  if (!s) return null;
  return (state.giveaway_templates || []).find(
    t => t.guild_id === guildId && (String(t.id) === s || t.name.toLowerCase() === s)
  ) || null;
}

function deleteGiveawayTemplate(guildId, nameOrId) {
  const s = String(nameOrId || '').trim().toLowerCase();
  const before = (state.giveaway_templates || []).length;
  state.giveaway_templates = (state.giveaway_templates || []).filter(
    t => !(t.guild_id === guildId && (String(t.id) === s || t.name.toLowerCase() === s))
  );
  if (state.giveaway_templates.length !== before) {
    save();
    return true;
  }
  return false;
}

// ── Verified OwO Grind Tracking ─────────────────────────────────
function ensureVerifiedGrindGuild(guildId) {
  if (!state.verified_grind || typeof state.verified_grind !== 'object') {
    state.verified_grind = {};
  }
  if (!state.verified_grind[guildId]) {
    state.verified_grind[guildId] = { baselines: {}, sections: [], reminders: {}, lifetime: {} };
  }
  const g = state.verified_grind[guildId];
  g.baselines ||= {};
  if (!Array.isArray(g.sections)) g.sections = [];
  g.reminders ||= {};
  g.lifetime ||= {};
  return g;
}

function getVerifiedGrindLifetime(guildId, userId) {
  const g = ensureVerifiedGrindGuild(guildId);
  return g.lifetime[userId] || null;
}

function setVerifiedGrindLifetime(guildId, userId, owosSaid, updatedAt = Date.now()) {
  const g = ensureVerifiedGrindGuild(guildId);
  g.lifetime[userId] = { owosSaid: Number(owosSaid) || 0, updatedAt };
  save();
  return g.lifetime[userId];
}

function getVerifiedGrindBaseline(guildId, userId) {
  const g = ensureVerifiedGrindGuild(guildId);
  return g.baselines[userId] || null;
}

function setVerifiedGrindBaseline(guildId, userId, baseline) {
  const g = ensureVerifiedGrindGuild(guildId);
  g.baselines[userId] = baseline;
  save();
  return g.baselines[userId];
}

function clearVerifiedGrindBaseline(guildId, userId) {
  const g = ensureVerifiedGrindGuild(guildId);
  if (g.baselines[userId]) {
    delete g.baselines[userId];
    save();
  }
}

function addVerifiedGrindSection(entry) {
  const g = ensureVerifiedGrindGuild(entry.guildId);
  g.sections.push(entry);
  save();
  return entry;
}

function getVerifiedGrindReminderState(guildId, userId) {
  const g = ensureVerifiedGrindGuild(guildId);
  return g.reminders[userId] || { lastRemindedPeriod: null, pendingPeriod: null, updatedAt: 0 };
}

function saveVerifiedGrindReminderState(guildId, userId, patch) {
  const g = ensureVerifiedGrindGuild(guildId);
  const cur = g.reminders[userId] || { lastRemindedPeriod: null, pendingPeriod: null, updatedAt: 0 };
  g.reminders[userId] = { ...cur, ...patch, updatedAt: Date.now() };
  save();
  return g.reminders[userId];
}

function resetVerifiedGrindForPeriod(guildId, currentPeriodKey) {
  const g = ensureVerifiedGrindGuild(guildId);
  let changed = false;
  for (const [uid, base] of Object.entries(g.baselines)) {
    if (!base?.periodKey || base.periodKey < currentPeriodKey) {
      delete g.baselines[uid];
      changed = true;
    }
  }
  for (const [uid, rem] of Object.entries(g.reminders)) {
    if (rem?.pendingPeriod && rem.pendingPeriod < currentPeriodKey) {
      rem.pendingPeriod = null;
      changed = true;
    }
  }
  if (changed) save();
  return changed;
}

function pruneVerifiedGrindSections(cutoffPeriodKey) {
  if (!state.verified_grind || typeof state.verified_grind !== 'object') return;
  let changed = false;
  for (const g of Object.values(state.verified_grind)) {
    if (!Array.isArray(g?.sections)) continue;
    const before = g.sections.length;
    g.sections = g.sections.filter(s => s?.periodKey && s.periodKey >= cutoffPeriodKey);
    if (g.sections.length !== before) changed = true;
  }
  if (changed) save();
}

function getVerifiedGrindSummaryForDays(guildId, userId, dayKeys) {
  const g = ensureVerifiedGrindGuild(guildId);
  const keySet = new Set(dayKeys || []);
  const sections = g.sections.filter(s => s && s.userId === userId && keySet.has(s.periodKey));
  let totalRegistered = 0;
  for (const s of sections) {
    totalRegistered += Number(s.registered || 0);
  }
  return {
    totalRegistered,
    sectionCount: sections.length,
    sections,
  };
}

function getVerifiedGrindUserIdsForDays(guildId, dayKeys) {
  const g = ensureVerifiedGrindGuild(guildId);
  const keySet = new Set(dayKeys || []);
  const ids = new Set();
  for (const s of g.sections) {
    if (s && keySet.has(s.periodKey) && s.userId) ids.add(s.userId);
  }
  return ids;
}

// ── Owner Hunt Customizer Portal Emoji Cache ──────────────────
function getHuntEmojiCache() {
  if (!state.hunt_emoji_cache || typeof state.hunt_emoji_cache !== 'object') {
    state.hunt_emoji_cache = {};
  }
  return state.hunt_emoji_cache;
}

function setHuntEmojiCacheEntry(owoEmojiId, entry) {
  const cache = getHuntEmojiCache();
  cache[String(owoEmojiId)] = entry;
  save();
  return entry;
}

function clearHuntEmojiCache() {
  const count = Object.keys(getHuntEmojiCache()).length;
  state.hunt_emoji_cache = {};
  save();
  return count;
}

module.exports = {
  getConfig, setConfigField, getBanDuration,
  addPending, findMatch, markVouched, markBanned, getUnvouched, getPendingForPlayer, getBanned, getPendingById, deletePending,
  addUnban, getUnbans, deleteUnban, findUnbanForPlayer, extendUnban,
  addBump, getBumpLeaderboard, getLastBump, getTotalBumps,
  addGhost, getGhosts, getAllGhosts, getGhost, deleteGhost, updateGhostNextPing,
  getOwoEntry, incrementOwo, getOwoLeaderboard, markOwoMilestone, clearOwoCounts,
  incrementOwoWeekly, getOwoWeeklyLeaderboard, clearOwoWeekly,
  getOwoWeeklyDuration, addOwoWeeklyPending, getOwoWeeklyPendingForPlayer, getAllOwoWeeklyPending, deleteOwoWeeklyPending,
  markOwoWeeklyHandled, isOwoWeeklyHandled, pruneOwoWeeklyHandled,
  getPcEntry, incrementPc, markPcAwaitingClaim, claimPc, addPcEarned, resetPcProgressCounts, getAllPcEntries, wipePcProgress,
  addPcPendingPayout, getPcPendingPayouts, getPcPayoutById, getPcPayoutStats, markPcPayoutPaid, findMatchingPcPendingPayout,
  getVouchReminder, setVouchReminder,
  getHuntEntry, addHuntEarnings, claimHunt,
  getDividers, setDividers, addDivider, getRandomDivider,
  addStatEvent, getStatsForDays, pruneDailyStats, getAllGuildOwoCountsForKeys,
  incrementUserMessage, replaceGuildMessageStats, getUserMessageStats, pruneMessageStats, getGuildMessageStatsSummary,
  getBoostMemberState, saveBoostMemberState, getAllBoostMembers,
  getIgnoredChannels, isCategoryIgnored, setCategoryIgnored,
  addWelcomeSent, getWelcomeSent, deleteWelcomeSent, pruneWelcomeSent,
  setBumpTimerState, getBumpTimerState, getAllBumpTimerStates, clearBumpTimerState,
  getDonorTotal, recordDonationTransfer, getDonorHistory, getDonationLeaderboardRows, getAllGuildDonorIds, clearGuildDonations,
  addMailClaim, getUnclaimedMailForUser, getMailClaimById, markMailClaimed, clearGuildMailClaims,
  getPrivateSettings, savePrivateSettings, getPrivateMember, savePrivateMember, getAllPrivateMembers, getAllPrivateGuildIds,
  hasPrivateIssued, getPrivateIssuedValue, setPrivateIssuedValue, markPrivateIssued,
  addModCase, getModCase, getModCasesForUser, getActiveWarningsForUser, updateModCase, deactivateWarningsForUser,
  addModTimer, getAllModTimers, deleteModTimer, getRewardBanExpiry,
  addAppeal, getAppealById, getAppealByCase, getPendingAppeals, updateAppeal,
  getVanityTagState, setVanityTagState,
  recordPayoutEarning, recordPayoutEarningsBatch, getUserEarnings, getGuildEarningsSummary, clearGuildEarnings,
  getLevelEntry, getGuildLevelEntries, setLevelEntry, replaceGuildLevelEntries, getAllMessageStatsForGuild,
  getCommandAccessMap, getCommandAccessRoles, grantCommandAccessRole, revokeCommandAccessRole, clearCommandAccess,
  getEconWallet, saveEconWallet, getGuildEconWallets, addEconTransaction, getEconTransactions,
  getEconDropState, setEconDropState,
  addEconMail, addEconMailsBatch, getUnclaimedEconMail, getEconMailById, markEconMailClaimed, hasEconMailBatch,
  addEconGift, getEconGift, markEconGiftUnwrapped, markEconGiftThanked,
  addGiveaway, getGiveaway, getGuildGiveaways, getAllGiveaways, updateGiveaway, saveGiveaways, deleteGiveaway,
  addGiveawayTemplate, getGiveawayTemplates, getGiveawayTemplate, deleteGiveawayTemplate,
  getVerifiedGrindBaseline, setVerifiedGrindBaseline, clearVerifiedGrindBaseline,
  getVerifiedGrindLifetime, setVerifiedGrindLifetime,
  addVerifiedGrindSection, getVerifiedGrindReminderState, saveVerifiedGrindReminderState,
  resetVerifiedGrindForPeriod, pruneVerifiedGrindSections,
  getVerifiedGrindSummaryForDays, getVerifiedGrindUserIdsForDays,
  getHuntEmojiCache, setHuntEmojiCacheEntry, clearHuntEmojiCache,
};
