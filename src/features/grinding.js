'use strict';

const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_WARNING, COLOR_DANGER } = require('../constants');
const { getEmoji, spacedTitle, loopDivider } = require('../utils');
const { v2Panel, sendV2 } = require('../v2');

const GRIND_TEN_MS             = 10 * 60 * 1000;
const GRIND_FIFTEEN_MS         = 15 * 60 * 1000;
const GRIND_TWENTY_MS          = 20 * 60 * 1000;
const GRIND_IDLE_RESET_MS      = 2 * 60 * 1000;
const GRIND_LOG_TZ             = 'Asia/Kolkata';
const GRIND_LOG_MIN_MS         = 60 * 1000;
const GRIND_STOP_LOG_MS        = 5 * 60 * 1000;

const grindSessions = new Map();

const grindEnabled       = (guildId) => DB.getConfig(guildId)?.grind_enabled !== false;
const grindAlertEnabled  = (guildId) => DB.getConfig(guildId)?.grind_alert_enabled !== false;
const getGrindLogChannel = (guildId) => DB.getConfig(guildId)?.grind_log_channel_id || null;

function setGrindLogChannel(guildId, channelId) {
  DB.setConfigField(guildId, 'grind_log_channel_id', channelId || null);
}

function clearGuildGrindSessions(guildId) {
  for (const k of [...grindSessions.keys()]) {
    if (k.startsWith(guildId + ':')) grindSessions.delete(k);
  }
}

function fmtGrindTime(ms) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: GRIND_LOG_TZ, day: '2-digit', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date(ms));
  const g = (t) => parts.find(x => x.type === t)?.value;
  return `${g('day')} ${g('month')} ${g('year')} ${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}`;
}

function fmtGrindDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), sec = total % 60;
  if (h) return `${h}h ${m}m ${sec}s`;
  if (m) return `${m}m ${sec}s`;
  return `${sec}s`;
}

async function logGrindSession(client, session) {
  if (!session || session.logged) return;
  if (!grindEnabled(session.guildId)) return;
  session.logged = true;
  const duration = session.lastActionAt - session.startedAt;
  if (duration < GRIND_LOG_MIN_MS) return;

  const logChannelId = getGrindLogChannel(session.guildId);
  if (!logChannelId) return;
  const guild = client.guilds.cache.get(session.guildId);
  if (!guild) return;
  const ch = guild.channels.cache.get(logChannelId)
    || await guild.channels.fetch(logChannelId).catch(() => null);
  if (!ch) return;

  const color = duration >= GRIND_TWENTY_MS ? COLOR_DANGER
              : duration >= GRIND_FIFTEEN_MS ? COLOR_WARNING
              : COLOR_SUCCESS;

  const cfg = DB.getConfig(session.guildId);
  const sp  = getEmoji(cfg, 'sparkle');
  await sendV2(ch, v2Panel({
    title: spacedTitle(cfg, 'Grind Session Logged', 'scroll'),
    body:
      `${sp}   **Player** ⋮ <@${session.userId}>\n` +
      `${sp}   **Channel** ⋮ <#${session.channelId}>\n` +
      `${sp}   **Commands** ⋮ **${session.commandCount}**\n` +
      `${sp}   **Duration** ⋮ **${fmtGrindDuration(duration)}**\n` +
      `${sp}   **Window** ⋮ \`${fmtGrindTime(session.startedAt)}\` — \`${fmtGrindTime(session.lastActionAt)}\`\n\n` +
      `${loopDivider(cfg)}\n` +
      `[First message](${session.firstUrl})  ·  [Last message](${session.lastUrl})`,
    accentColor: color,
  }), { allowedMentions: { parse: [] } });
}

async function sendGrindAlert(message, session, minutesMark) {
  if (!grindEnabled(message.guild.id) || !grindAlertEnabled(message.guild.id)) return;
  const cfg = DB.getConfig(message.guild.id);
  const userId = message.author.id;
  const warnIcon = getEmoji(cfg, 'warn');
  const seriousIcon = getEmoji(cfg, 'bossAlert') || warnIcon;

  // Send milestone-style warning directly in the channel where the player is grinding
  const verifiedNote = cfg?.verified_grind_enabled !== false
    ? '\n\nRemember to type `w my owo l` to record your current grind section\nand check how many OwOs were actually registered!'
    : '';
  let channelMsg;
  if (minutesMark >= 20) {
    channelMsg =
      `${seriousIcon} | <@${userId}>\n\n` +
      `**SERIOUS WARNING:** You've been grinding continuously in <#${message.channel.id}> for **20 minutes**!\n` +
      `Please **switch channels or take a break immediately!**` +
      verifiedNote;
  } else if (minutesMark >= 15) {
    channelMsg =
      `${warnIcon} | <@${userId}>\n\n` +
      `You've been grinding in this channel for **15 minutes**! Please switch channels.` +
      verifiedNote;
  } else {
    channelMsg =
      `${warnIcon} | <@${userId}>\n\n` +
      `You've been grinding in this channel for **10 minutes**! Please switch channels.` +
      verifiedNote;
  }

  await message.reply({
    content: channelMsg,
    allowedMentions: { users: [userId], repliedUser: true },
  }).catch(() =>
    message.channel.send({
      content: channelMsg,
      allowedMentions: { users: [userId] },
    }).catch(() => {})
  );

  // Send log in grinder log channel (or fallback alert channel)
  const targetId = getGrindLogChannel(message.guild.id) || cfg?.grind_alert_channel_id;
  if (!targetId) return;
  const ch = message.guild.channels.cache.get(targetId)
    || await message.guild.channels.fetch(targetId).catch(() => null);
  if (!ch) return;

  const startTs  = Math.floor(session.startedAt / 1000);
  const markTs   = Math.floor(message.createdTimestamp / 1000);
  const isTwenty = minutesMark >= 20;
  const color    = isTwenty ? COLOR_DANGER : COLOR_WARNING;

  const sp = getEmoji(cfg, 'sparkle');
  const titleText = isTwenty
    ? 'Serious 20-Minute Grinding Warning'
    : `${minutesMark}-Minute Grinding Warning`;
  const leadLine = isTwenty
    ? `<@${userId}> — **20 minutes in the same channel! Switch channels / stop immediately.**\n\n`
    : `<@${userId}> warned to switch channels at the **${minutesMark}-minute** mark.\n\n`;

  await sendV2(ch, v2Panel({
    title: spacedTitle(cfg, titleText, isTwenty ? 'bossAlert' : 'warn'),
    body:
      leadLine +
      `${sp}   **Player** ⋮ <@${userId}>\n` +
      `${sp}   **Channel** ⋮ <#${message.channel.id}>\n` +
      `${sp}   **Duration** ⋮ **${minutesMark}+ minutes** (${session.commandCount} commands)\n\n` +
      `${loopDivider(cfg)}\n` +
      `[Started](${session.firstUrl}): <t:${startTs}:T>  ·  [${minutesMark}m Mark](${message.url}): <t:${markTs}:T>`,
    accentColor: color,
  }), { allowedMentions: isTwenty ? { users: [userId] } : { parse: [] } });
}

async function trackGrindSession(client, message) {
  const guildId = message.guild.id;
  if (!grindEnabled(guildId)) return;
  if (DB.isCategoryIgnored(guildId, 'grinding', message.channel.id)) return;

  const key = `${guildId}:${message.author.id}`;
  const now = message.createdTimestamp;
  let session = grindSessions.get(key);

  const switched = !!session && session.channelId !== message.channel.id;
  const idled    = !!session && !switched && (now - session.lastActionAt) > GRIND_IDLE_RESET_MS;

  if (!session || switched || idled) {
    if (session) await logGrindSession(client, session);
    grindSessions.set(key, {
      guildId,
      userId: message.author.id,
      channelId: message.channel.id,
      startedAt: now,
      lastActionAt: now,
      firstUrl: message.url,
      lastUrl: message.url,
      commandCount: 1,
      logged: false,
      alertedTen: false,
      alertedFifteen: false,
      alertedTwenty: false,
    });
    return;
  }

  session.lastActionAt = now;
  session.lastUrl = message.url;
  session.commandCount += 1;

  const elapsed = now - session.startedAt;
  if (elapsed >= GRIND_TWENTY_MS && !session.alertedTwenty) {
    session.alertedTen = true;
    session.alertedFifteen = true;
    session.alertedTwenty = true;
    await sendGrindAlert(message, session, 20);
  } else if (elapsed >= GRIND_FIFTEEN_MS && !session.alertedFifteen) {
    session.alertedTen = true;
    session.alertedFifteen = true;
    await sendGrindAlert(message, session, 15);
  } else if (elapsed >= GRIND_TEN_MS && !session.alertedTen) {
    session.alertedTen = true;
    await sendGrindAlert(message, session, 10);
  }
}

function startGrindSweeper(client) {
  setInterval(() => {
    if (!client.isReady()) return;
    const now = Date.now();
    for (const [key, session] of grindSessions) {
      if (now - session.lastActionAt >= GRIND_STOP_LOG_MS) {
        grindSessions.delete(key);
        logGrindSession(client, session);
      }
    }
  }, 30 * 1000).unref?.();
}

module.exports = {
  grindEnabled,
  grindAlertEnabled,
  getGrindLogChannel,
  setGrindLogChannel,
  clearGuildGrindSessions,
  trackGrindSession,
  startGrindSweeper,
};
