'use strict';

const DB = require('../../db');
const { COLOR_WEEKLY, EMOJIS } = require('../constants');
const {
  getPTDateParts, buildNclDates, getCurrentPTMonday,
  getEmoji, getStyleEmoji, getBanner, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const { v2Panel, sendV2 } = require('../v2');

const huntAnnounceInFlight = new Set();

function buildHuntPayoutMessage(a, b, cfg = null) {
  const coin = getEmoji(cfg, 'cowoncy') || EMOJIS.cowoncy;
  const twk = getStyleEmoji(cfg, 'twinkle', 'softStarsTrio') || EMOJIS.twinkle;
  const dragon = getStyleEmoji(cfg, 'dragon', 'softBunnyLove') || EMOJIS.dragon;

  return (
    `# HUNT PAYOUT DAY! ${coin}\n\n` +
    `All those who have got the <@&1544212965098786846> role today are eligible for the weekly hunt rewards as mentioned in\n` +
    `<#1518628251482980485> - ${twk}\n` +
    `All eligible players should open the hunt ticket from\n` +
    `<#1518260962711572480> and claim their rewards for hunting animals in our server.\n\n` +
    `Type the following commands after opening the ticket for hunt payout and wait for the staffs to pay you.\n\n` +
    `* \`ncl l g c f h d -g -s -a ${a} -b ${b}\`\n` +
    `* \`ncl l g c f h d -ng -s -a ${a} -b ${b}\`\n\n` +
    `**${dragon} | Happy hunting, and enjoy your rewards!**\n` +
    `|| <@&1518502678248816680> || || <@&1541698481813463111> ||\n\n` +
    `-# note :\n` +
    `-# • you will only be able to open weekly tickets till Wednesday`
  );
}

function buildHuntPayoutComponents(guildId, a, b) {
  const cfg = DB.getConfig(guildId);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const coin = getEmoji(cfg, 'cowoncy');
  const twk = getStyleEmoji(cfg, 'twinkle', 'softStarsTrio');
  const dragon = getStyleEmoji(cfg, 'dragon', 'softBunnyLove');

  const body =
    `${sp}   All those who have got the <@&1544212965098786846> role today are eligible for the weekly hunt rewards as mentioned in <#1518628251482980485> ${twk}\n` +
    `${sp}   All eligible players should open the hunt ticket from <#1518260962711572480> and claim their rewards for hunting animals in our server.\n\n` +
    `Type the following commands after opening the ticket for hunt payout and wait for the staffs to pay you.\n\n` +
    `* \`ncl l g c f h d -g -s -a ${a} -b ${b}\`\n` +
    `* \`ncl l g c f h d -ng -s -a ${a} -b ${b}\`\n\n` +
    `**${dragon} | Happy hunting, and enjoy your rewards!**\n` +
    `|| <@&1518502678248816680> || || <@&1541698481813463111> ||\n\n` +
    `${loopDivider(cfg)}`;

  return v2Panel({
    title: spacedTitle(cfg, `HUNT PAYOUT DAY! ${coin}`, 'sword'),
    subtitle: spacedSubtitle(cfg, 'Weekly Hunt Rewards'),
    bannerUrl: getBanner(cfg, 'hunt'),
    dividerUrl: getBanner(cfg, 'divider'),
    body,
    footer: 'note : • you will only be able to open weekly tickets till Wednesday',
    accentColor: getEmbedColor(cfg),
  });
}

function buildWeeklyLbComponents(guildId, currentWeekKey = null) {
  const cfg  = DB.getConfig(guildId);
  const rows = DB.getOwoWeeklyLeaderboard(guildId, currentWeekKey).slice(0, 15);
  const okIcon = getEmoji(cfg, 'checkBlk');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  let body;
  if (!rows.length) {
    body = `${sp}   No OwOs tracked yet this week.`;
  } else {
    const rankIcons = [getEmoji(cfg, 'lb1'), getEmoji(cfg, 'lb2'), getEmoji(cfg, 'lb3')];
    body = rows.map((r, i) => {
      const medal = i < 3 ? rankIcons[i] : `\`${(i + 1).toString().padStart(2, ' ')}.\``;
      const hl = i < 3 ? '**' : '';
      return `${medal} ${hl}<@${r.user_id}> ⋮ **${r.count}** OwO${r.count !== 1 ? 's' : ''}${r.count >= 500 ? ` ${okIcon}` : ''}${hl}`;
    }).join('\n');
  }
  return v2Panel({
    title: spacedTitle(cfg, 'Current Weekly Grinders', 'milestone'),
    subtitle: spacedSubtitle(cfg, 'Weekly 500+ Tracking'),
    body: `${body}\n\n${loopDivider(cfg)}`,
    footer: '500+ OwOs qualified this week',
    accentColor: typeof cfg?.embed_color === 'number' ? cfg.embed_color : COLOR_WEEKLY,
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
    await sendV2(ch, buildHuntPayoutComponents(guild.id, a, b), {
      allowedMentions: { roles: ['1518502678248816680', '1541698481813463111'] },
    });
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
  buildHuntPayoutComponents,
  buildWeeklyLbComponents,
  postHuntPayoutAnnouncement,
  runHuntPayoutAnnouncements,
  catchUpHuntPayoutAnnouncements,
  sendV2,
};
