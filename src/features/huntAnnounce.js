'use strict';

const DB = require('../../db');
const { COLOR_WEEKLY } = require('../constants');
const {
  getPTDateParts, buildNclDates, getCurrentPTMonday, getEmoji,
} = require('../utils');
const { v2Panel, sendV2 } = require('../v2');

const huntAnnounceInFlight = new Set();

// Feature 6: kept the hunt payout message identical for now.
function buildHuntPayoutMessage(a, b) {
  return (
    `# HUNT PAYOUT DAY! <a:hatao_money:1547937595126972477>\n\n` +
    `All those who have got the <@&1544212965098786846> role today are eligible for the weekly hunt rewards as mentioned in\n` +
    `<#1518628251482980485> - <a:hatao_popcorn:1542289116497059920>\n` +
    `All eligible players should open the hunt ticket from\n` +
    `<#1518260962711572480> and claim their rewards for hunting animals in our server.\n\n` +
    `Type the following commands after opening the ticket for hunt payout and wait for the staffs to pay you.\n\n` +
    `* \`ncl l g c f h d -g -s -a ${a} -b ${b}\`\n` +
    `* \`ncl l g c f h d -ng -s -a ${a} -b ${b}\`\n\n` +
    `**<:hatao_thatsit:1542322961485275216> | Happy hunting, and enjoy your rewards!**\n` +
    `|| <@&1518502678248816680> || || <@&1541698481813463111> ||\n\n` +
    `-# note :\n` +
    `-# • you will only be able to open weekly tickets till Wednesday`
  );
}

function buildWeeklyLbComponents(guildId, currentWeekKey = null) {
  const cfg  = DB.getConfig(guildId);
  const rows = DB.getOwoWeeklyLeaderboard(guildId, currentWeekKey).slice(0, 15);
  let body;
  if (!rows.length) {
    body = 'No OwOs tracked yet this week.';
  } else {
    const rankIcons = [getEmoji(cfg, 'lb1'), getEmoji(cfg, 'lb2'), getEmoji(cfg, 'lb3')];
    body = rows.map((r, i) => {
      const medal = i < 3 ? rankIcons[i] : `\`${(i + 1).toString().padStart(2, ' ')}.\``;
      const hl = i < 3 ? '**' : '';
      return `${medal} ${hl}<@${r.user_id}> — **${r.count}** OwO${r.count !== 1 ? 's' : ''}${r.count >= 500 ? ' ✅' : ''}${hl}`;
    }).join('\n');
  }
  return v2Panel({
    title: '📅 Current Weekly Grinders',
    body,
    footer: '✅ = 500+ this week',
    accentColor: COLOR_WEEKLY,
  });
}

async function postHuntPayoutAnnouncement(guild, mondayParts) {
  const cfg = DB.getConfig(guild.id);
  if (!cfg?.announce_channel_id) return false;
  const { a, b, key } = buildNclDates(mondayParts);
  if (cfg.hunt_announce_last === key) return false;
  const flightKey = `${guild.id}:${key}`;
  if (huntAnnounceInFlight.has(flightKey)) return false;
  huntAnnounceInFlight.add(flightKey);
  try {
    const ch = guild.channels.cache.get(cfg.announce_channel_id)
      || await guild.channels.fetch(cfg.announce_channel_id).catch(() => null);
    if (!ch) return false;
    await ch.send({ content: buildHuntPayoutMessage(a, b) });
    DB.setConfigField(guild.id, 'hunt_announce_last', key);
    console.log(`[HuntAnnounce] Posted in guild ${guild.id} (-a ${a} -b ${b})`);
    return true;
  } catch (err) {
    console.error(`[HuntAnnounce] Failed for guild ${guild.id}:`, err.message);
    return false;
  } finally {
    huntAnnounceInFlight.delete(flightKey);
  }
}

async function runHuntPayoutAnnouncements(client, resetAt) {
  const p = getPTDateParts(resetAt);
  for (const guild of client.guilds.cache.values()) {
    await postHuntPayoutAnnouncement(guild, p).catch(err => console.error(`[HuntAnnounce] guild ${guild.id}:`, err));
  }
}

async function catchUpHuntPayoutAnnouncements(client) {
  const mon = getCurrentPTMonday();
  if (mon.daysSinceMon > 2) return;
  for (const guild of client.guilds.cache.values()) {
    await postHuntPayoutAnnouncement(guild, mon).catch(err => console.error(`[HuntAnnounce] catch-up guild ${guild.id}:`, err));
  }
}

module.exports = {
  buildHuntPayoutMessage,
  buildWeeklyLbComponents,
  postHuntPayoutAnnouncement,
  runHuntPayoutAnnouncements,
  catchUpHuntPayoutAnnouncements,
  sendV2,
};
