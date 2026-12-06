'use strict';

const DB = require('../../db');
const { postOrRefreshSelfRoles } = require('./selfRoles');
const { updateDonationLeaderboard } = require('./donations');
const { postBumpLeaderboard } = require('./bump');
const { refreshLotteryBoard } = require('./lottery');
const { postOrRefreshServerStats } = require('./serverStats');
const { refreshBoosterPerksMessage } = require('./boosts');
const { postOrRefreshStaticPanel } = require('./serverPanels');

/**
 * Quietly edits every tracked live board in place to match the guild's
 * current embed_style (`gothic` | `softwhite`) with zero pings.
 */
async function refreshAllLiveBoards(client, guild) {
  const cfg = DB.getConfig(guild.id);
  const results = [];

  try {
    const sr = await postOrRefreshSelfRoles(guild);
    if (sr?.action === 'updated') results.push('Self-Roles');
  } catch (err) {
    console.error('[StyleRefresh] Self-Roles:', err.message);
  }

  try {
    if (cfg?.donation_lb_message_id && (cfg?.donation_lb_channel_id || cfg?.donation_channel_id)) {
      const lbMsg = await updateDonationLeaderboard(client, guild);
      if (lbMsg) results.push('Donation LB');
    }
  } catch (err) {
    console.error('[StyleRefresh] Donation LB:', err.message);
  }

  try {
    if (cfg?.bump_board_channel_id && cfg?.bump_board_message_id) {
      await postBumpLeaderboard(guild, cfg, 'weekly');
      results.push('Bump LB');
    }
  } catch (err) {
    console.error('[StyleRefresh] Bump LB:', err.message);
  }

  try {
    if (cfg?.lottery_board_channel_id && cfg?.lottery_board_message_id) {
      await refreshLotteryBoard(guild, cfg, { editInPlace: true });
      results.push('Lottery Board');
    }
  } catch (err) {
    console.error('[StyleRefresh] Lottery Board:', err.message);
  }

  try {
    if (cfg?.server_stats_channel_id && cfg?.server_stats_message_id) {
      const statsMsg = await postOrRefreshServerStats(guild, cfg.server_stats_channel_id);
      if (statsMsg) results.push('Server Stats');
    }
  } catch (err) {
    console.error('[StyleRefresh] Server Stats:', err.message);
  }

  try {
    if (await refreshBoosterPerksMessage(guild)) {
      results.push('Booster Perks');
    }
  } catch (err) {
    console.error('[StyleRefresh] Booster Perks:', err.message);
  }

  try {
    const rm = await postOrRefreshStaticPanel(guild, 'roadmap');
    if (rm?.action === 'updated') results.push('Roadmap');
  } catch (err) {
    console.error('[StyleRefresh] Roadmap:', err.message);
  }

  try {
    const ri = await postOrRefreshStaticPanel(guild, 'roleinfo');
    if (ri?.action === 'updated') results.push('Role Info');
  } catch (err) {
    console.error('[StyleRefresh] Role Info:', err.message);
  }

  try {
    const rl = await postOrRefreshStaticPanel(guild, 'rules');
    if (rl?.action === 'updated') results.push('Rules');
  } catch (err) {
    console.error('[StyleRefresh] Rules:', err.message);
  }

  return results;
}

module.exports = {
  refreshAllLiveBoards,
};
