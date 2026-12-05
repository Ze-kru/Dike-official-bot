'use strict';

const DB = require('../../db');
const { DEFAULT_DIVIDERS } = require('../constants');
const { longSetTimeout, tryDelete, fmtDuration, getEmoji, getEmbedColor, spacedTitle, spacedSubtitle } = require('../utils');
const { v2Panel, v2Notice, sendV2 } = require('../v2');

let voiceLib = null;
try {
  voiceLib = require('@discordjs/voice');
} catch (err) {
  console.warn('[VC] @discordjs/voice not available — /vc join disabled.');
}

const ghostTimers      = new Map();
const lastDividerSent  = new Map();
const vcReconnectState = new Map(); // guildId -> { attempts, timer }

// ── Dividers (-d) ───────────────────────────────────────────────
function initDefaultDividers() {
  if (DB.getDividers().length === 0) {
    DB.setDividers(DEFAULT_DIVIDERS);
    console.log('[DB] Initialized default dividers');
  }
}

async function handleDividerCommand(message, args) {
  const dividers = DB.getDividers();
  if (!dividers.length) return sendV2(message.channel, v2Notice('❌ No dividers available.'));

  const picked = parseInt(args[0], 10);
  let divider;
  if (args[0] && Number.isInteger(picked)) {
    if (picked < 1 || picked > dividers.length) {
      return sendV2(message.channel, v2Notice(`❌ Pick a number from 1 to ${dividers.length}.`));
    }
    divider = dividers[picked - 1];
  } else {
    const lastIdx = lastDividerSent.get(message.channel.id);
    let idx;
    do { idx = Math.floor(Math.random() * dividers.length); } while (dividers.length > 1 && idx === lastIdx);
    divider = dividers[idx];
    lastDividerSent.set(message.channel.id, idx);
  }
  return message.channel.send(divider).catch(() => {});
}

// ── Ghost Ping (/ghost) ─────────────────────────────────────────
async function fireGhost(client, entry) {
  try {
    const guild = client.guilds.cache.get(entry.guild_id);
    if (!guild) { DB.deleteGhost(entry.id); ghostTimers.delete(entry.id); return; }

    const channel = guild.channels.cache.get(entry.channel_id)
      || await guild.channels.fetch(entry.channel_id).catch(() => null);
    const role = guild.roles.cache.get(entry.role_id)
      || await guild.roles.fetch(entry.role_id).catch(() => null);

    if (channel && role) {
      const sent = await channel.send({
        content: `<@&${entry.role_id}>`,
        allowedMentions: { roles: [entry.role_id] },
      }).catch(() => null);
      if (sent) await tryDelete(sent);
    }
  } catch (err) {
    console.error(`[Ghost] Error firing #${entry.id}:`, err);
  }

  const fresh = DB.getGhost(entry.id);
  if (!fresh) { ghostTimers.delete(entry.id); return; }
  const nextAt = Date.now() + fresh.interval_ms;
  DB.updateGhostNextPing(entry.id, nextAt);
  scheduleGhost(client, { ...fresh, next_ping_at: nextAt });
}

function scheduleGhost(client, entry) {
  if (ghostTimers.has(entry.id)) clearTimeout(ghostTimers.get(entry.id));
  const remaining = entry.next_ping_at - Date.now();
  const t = longSetTimeout(() => {
    ghostTimers.delete(entry.id);
    const fresh = DB.getGhost(entry.id);
    if (fresh) fireGhost(client, fresh);
  }, remaining);
  ghostTimers.set(entry.id, t);
}

function cancelGhost(id) {
  if (ghostTimers.has(id)) { clearTimeout(ghostTimers.get(id)); ghostTimers.delete(id); }
}

function restoreGhostTimers(client) {
  const ghosts = DB.getAllGhosts();
  for (const g of ghosts) scheduleGhost(client, g);
  console.log(`🔔 Timers — ghost ping: ${ghosts.length} active`);
}

function buildGhostListComponents(guildId) {
  const cfg    = DB.getConfig(guildId);
  const ghosts = DB.getGhosts(guildId);
  const sp     = getEmoji(cfg, 'sparkle');
  if (!ghosts.length) {
    return v2Panel({ title: spacedTitle(cfg, 'Ghost Pings', 'distorted'), body: `${sp}   No active ghost pings.`, accentColor: getEmbedColor(cfg) });
  }
  const now = Date.now();
  const lines = ghosts.map(g => {
    const remaining = g.next_ping_at - now;
    const nextStr = remaining > 0 ? fmtDuration(remaining) : 'due now';
    return `${sp}   \`#${g.id}\` <@&${g.role_id}> in <#${g.channel_id}> — every **${fmtDuration(g.interval_ms)}** · next in *${nextStr}*`;
  });
  return v2Panel({
    title: spacedTitle(cfg, `Ghost Pings — ${ghosts.length}`, 'distorted'),
    subtitle: spacedSubtitle(cfg, 'Scheduled Role Pings'),
    body: lines.join('\n'),
    footer: `Updated <t:${Math.floor(now / 1000)}:t>`,
    accentColor: getEmbedColor(cfg),
  });
}

// ── Persistent Voice Connection (/vc join) ──────────────────────
function scheduleVcReconnect(client, guildId) {
  const cfg = DB.getConfig(guildId);
  const channelId = cfg?.vc_channel_id;
  if (!channelId) return;

  const state = vcReconnectState.get(guildId) || { attempts: 0, timer: null };
  if (state.timer) return;

  const delay = Math.min(5_000 * Math.pow(2, state.attempts), 60_000);
  state.attempts = Math.min(state.attempts + 1, 5);
  state.timer = setTimeout(async () => {
    state.timer = null;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;
    const latestCfg = DB.getConfig(guildId);
    if (!latestCfg?.vc_channel_id) return;
    const ch = guild.channels.cache.get(latestCfg.vc_channel_id)
      || await guild.channels.fetch(latestCfg.vc_channel_id).catch(() => null);
    if (ch && ch.isVoiceBased?.()) {
      connectToVoice(client, guild, ch.id);
    }
  }, delay);
  vcReconnectState.set(guildId, state);
}

function connectToVoice(client, guild, channelId) {
  if (!voiceLib) return null;
  const { joinVoiceChannel, VoiceConnectionStatus, getVoiceConnection } = voiceLib;

  const prevState = vcReconnectState.get(guild.id);
  if (prevState?.timer) { clearTimeout(prevState.timer); prevState.timer = null; }

  const existing = getVoiceConnection(guild.id);
  if (existing && existing.joinConfig.channelId !== channelId) {
    try { existing.destroy(); } catch (_) {}
  }

  const connection = joinVoiceChannel({
    channelId,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: false,
  });

  connection.on(VoiceConnectionStatus.Ready, () => {
    vcReconnectState.set(guild.id, { attempts: 0, timer: null });
    console.log(`[VC] Connected & Ready in guild ${guild.id} (channel ${channelId})`);
  });

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    console.log(`[VC] Disconnected in guild ${guild.id} — scheduling reconnect`);
    try {
      await Promise.race([
        voiceLib.entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        voiceLib.entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
    } catch {
      try { connection.destroy(); } catch (_) {}
      scheduleVcReconnect(client, guild.id);
    }
  });

  connection.on(VoiceConnectionStatus.Destroyed, () => {
    const cfg = DB.getConfig(guild.id);
    if (cfg?.vc_channel_id === channelId) {
      scheduleVcReconnect(client, guild.id);
    }
  });

  connection.on('error', err => console.error(`[VC] Connection error in guild ${guild.id}:`, err.message));
  return connection;
}

function restoreVoiceAndStartWatchdog(client) {
  if (voiceLib) {
    for (const guild of client.guilds.cache.values()) {
      const cfg = DB.getConfig(guild.id);
      if (cfg?.vc_channel_id) {
        const ch = guild.channels.cache.get(cfg.vc_channel_id);
        if (ch && ch.isVoiceBased?.()) {
          console.log(`[VC] Joining ${ch.name} in guild ${guild.id}`);
          connectToVoice(client, guild, ch.id);
        } else {
          DB.setConfigField(guild.id, 'vc_channel_id', undefined);
        }
      }
    }
  }

  setInterval(() => {
    client.user?.setStatus('dnd');
    if (!voiceLib) return;
    for (const guild of client.guilds.cache.values()) {
      const cfg = DB.getConfig(guild.id);
      if (!cfg?.vc_channel_id) continue;
      const conn = voiceLib.getVoiceConnection(guild.id);
      if (!conn || conn.state.status === voiceLib.VoiceConnectionStatus.Destroyed) {
        scheduleVcReconnect(client, guild.id);
      }
    }
  }, 2 * 60 * 1000).unref?.();
}

module.exports = {
  hasVoiceLib: () => !!voiceLib,
  initDefaultDividers,
  handleDividerCommand,
  scheduleGhost,
  cancelGhost,
  restoreGhostTimers,
  buildGhostListComponents,
  connectToVoice,
  restoreVoiceAndStartWatchdog,
};
