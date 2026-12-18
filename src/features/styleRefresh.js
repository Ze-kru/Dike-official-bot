'use strict';

const DB = require('../../db');
const { postOrRefreshSelfRoles } = require('./selfRoles');
const { updateDonationLeaderboard } = require('./donations');
const { postBumpLeaderboard } = require('./bump');
const { refreshLotteryBoard } = require('./lottery');
const { postOrRefreshServerStats } = require('./serverStats');
const { refreshBoosterPerksMessage } = require('./boosts');
const { postOrRefreshStaticPanel } = require('./serverPanels');
const { refreshGiveawayMessage } = require('./giveaways');

/**
 * Quietly edits every tracked live board & static panel in place to match the guild's
 * current embed_style (`gothic` | `softwhite` | `minimal`) with zero pings.
 */
async function refreshAllPanelsDetailed(client, guild) {
  const cfg = DB.getConfig(guild.id);
  const updated = [];
  const missing = [];
  const failed = [];

  try {
    const sr = await postOrRefreshSelfRoles(guild);
    if (sr?.action === 'updated') updated.push('Self-Roles');
    else if (sr?.action === 'missing_channel' || sr?.action === 'missing_message') missing.push('Self-Roles');
  } catch (err) {
    console.error('[StyleRefresh] Self-Roles:', err.message);
    failed.push('Self-Roles');
  }

  try {
    if (cfg?.donation_lb_message_id && (cfg?.donation_lb_channel_id || cfg?.donation_channel_id)) {
      const lbMsg = await updateDonationLeaderboard(client, guild);
      if (lbMsg) updated.push('Donation LB');
      else missing.push('Donation LB');
    }
  } catch (err) {
    console.error('[StyleRefresh] Donation LB:', err.message);
    failed.push('Donation LB');
  }

  try {
    if (cfg?.bump_board_channel_id && cfg?.bump_board_message_id) {
      await postBumpLeaderboard(guild, cfg, 'weekly');
      updated.push('Bump LB');
    }
  } catch (err) {
    console.error('[StyleRefresh] Bump LB:', err.message);
    failed.push('Bump LB');
  }

  try {
    if (cfg?.lottery_board_channel_id && cfg?.lottery_board_message_id) {
      await refreshLotteryBoard(guild, cfg, { editInPlace: true });
      updated.push('Lottery Board');
    }
  } catch (err) {
    console.error('[StyleRefresh] Lottery Board:', err.message);
    failed.push('Lottery Board');
  }

  try {
    if (cfg?.server_stats_channel_id && cfg?.server_stats_message_id) {
      const statsMsg = await postOrRefreshServerStats(guild, cfg.server_stats_channel_id);
      if (statsMsg) updated.push('Server Stats');
      else missing.push('Server Stats');
    }
  } catch (err) {
    console.error('[StyleRefresh] Server Stats:', err.message);
    failed.push('Server Stats');
  }

  try {
    if (cfg?.boost_perks_channel_id && cfg?.boost_perks_message_id) {
      if (await refreshBoosterPerksMessage(guild)) updated.push('Booster Perks');
      else missing.push('Booster Perks');
    }
  } catch (err) {
    console.error('[StyleRefresh] Booster Perks:', err.message);
    failed.push('Booster Perks');
  }

  for (const [panelType, label] of [
    ['roadmap', 'Roadmap'],
    ['roleinfo', 'Role Info'],
    ['donationperks', 'Donation Perks'],
    ['rules', 'Rules'],
    ['hunt', 'Hunt Event'],
    ['monthly', 'Monthly Event'],
    ['bump', 'Bump Event'],
    ['grinder', 'Grinder Event'],
    ['economy', 'Economy'],
  ]) {
    try {
      const res = await postOrRefreshStaticPanel(guild, panelType);
      if (res?.action === 'updated') updated.push(label);
      else if (res?.action === 'missing_channel' || res?.action === 'missing_message') missing.push(label);
    } catch (err) {
      console.error(`[StyleRefresh] ${label}:`, err.message);
      failed.push(label);
    }
  }

  let giveawayCount = 0;
  try {
    const liveGwys = DB.getGuildGiveaways(guild.id).filter(g => g.status === 'active' && g.message_id);
    for (const g of liveGwys) {
      const ok = await refreshGiveawayMessage(guild, g);
      if (ok) giveawayCount++;
    }
    if (giveawayCount > 0) updated.push(`Active Giveaways (${giveawayCount})`);
  } catch (err) {
    console.error('[StyleRefresh] Giveaways:', err.message);
  }

  return { updated, missing, failed, giveawayCount };
}

async function refreshAllLiveBoards(client, guild) {
  const { updated } = await refreshAllPanelsDetailed(client, guild);
  return updated;
}

module.exports = {
  refreshAllLiveBoards,
  refreshAllPanelsDetailed,
};
