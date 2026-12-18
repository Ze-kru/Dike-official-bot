'use strict';

const { ComponentType } = require('discord.js');
const DB = require('../../db');
const {
  COLOR_SUCCESS, COLOR_DANGER, COLOR_WARNING,
} = require('../constants');
const {
  fmt, fmtDuration, stripMarkup, parseAmount, AMOUNT_TOKEN_REGEX, parseOwOConfirmation,
  getEmoji, getStyleEmoji, isMinimalStyle, getBanner, getEmbedColor, spacedTitle, spacedSubtitle, loopDivider,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Payload, sendV2,
} = require('../v2');

const vouchTimers          = new Map();
const unbanTimers          = new Map();
const editWatchers         = new Map();
const processedOwOMessages = new Set();

function getPayoutChannels(guildId, cfg) {
  if (Array.isArray(cfg?.payout_channel_ids)) return cfg.payout_channel_ids;
  return cfg?.payout_channel_id ? [cfg.payout_channel_id] : [];
}

function setPayoutChannels(guildId, list) {
  DB.setConfigField(guildId, 'payout_channel_ids', list);
}

function isPayoutChannel(guildId, cfg, channelId) {
  return getPayoutChannels(guildId, cfg).includes(channelId);
}

async function sendLog(guild, cfg, components) {
  if (!cfg?.log_channel_id) return;
  const ch = guild.channels.cache.get(cfg.log_channel_id)
    || await guild.channels.fetch(cfg.log_channel_id).catch(() => null);
  if (ch) await sendV2(ch, components, { allowedMentions: { parse: [] } });
}

function checkVouch(message, guildId) {
  const content  = message.content || '';
  const playerId = message.author.id;

  const mentionRegex = /<@!?(\d{17,20})>/g;
  const mentioned    = new Set([...content.matchAll(mentionRegex)].map(m => m[1]));
  if (!mentioned.size) return null;

  const amounts = [...stripMarkup(content).matchAll(AMOUNT_TOKEN_REGEX)]
    .map(m => parseAmount(m[1].trim()))
    .filter(a => a !== null && a > 0);

  if (!amounts.length) return null;

  for (const staffId of mentioned) {
    for (const amount of amounts) {
      const match = DB.findMatch(guildId, playerId, staffId, amount);
      if (match) return match;
    }
  }
  return null;
}

async function applyBan(client, entry) {
  try {
    const guild = client.guilds.cache.get(entry.guild_id);
    if (!guild) { DB.markBanned(entry.id); return; }
    const cfg = DB.getConfig(entry.guild_id);

    const banRoleId = cfg?.ban_role_id;
    if (!banRoleId) { DB.markBanned(entry.id); return; }

    const member  = await guild.members.fetch(entry.player_id).catch(() => null);
    if (!member) { DB.markBanned(entry.id); return; }
    const banRole = guild.roles.cache.get(banRoleId);
    if (!banRole) { DB.markBanned(entry.id); return; }

    DB.markBanned(entry.id);

    const banDuration    = DB.getBanDuration(entry.guild_id);
    const banDurationStr = fmtDuration(banDuration);
    const alreadyBanned  = member.roles.cache.has(banRole.id);
    const baseUnbanAt    = Date.now() + banDuration;

    if (alreadyBanned) {
      const existing = DB.findUnbanForPlayer(entry.guild_id, entry.player_id);
      if (existing) {
        const newUnbanAt = existing.unban_at + banDuration;
        DB.extendUnban(existing.id, newUnbanAt);
        if (unbanTimers.has(existing.id)) {
          clearTimeout(unbanTimers.get(existing.id));
          unbanTimers.delete(existing.id);
        }
        scheduleUnban(client, {
          id: existing.id, guild_id: entry.guild_id, player_id: entry.player_id,
          player_name: entry.player_name, role_id: banRoleId, unban_at: newUnbanAt,
        });

        const newUnbanStr = `<t:${Math.floor(newUnbanAt / 1000)}:F>`;
        await sendLog(guild, cfg, v2Panel({
          title: `${getEmoji(cfg, 'cross')}  Reward Ban Extended`,
          body:
            `**Player** ⋮ <@${entry.player_id}>\n` +
            `**Staff** ⋮ <@${entry.staff_id}>\n` +
            `**Amount** ⋮ ${fmt(entry.amount)} cowoncy\n` +
            `**Reason** ⋮ No vouch in 12h (+${banDurationStr})\n` +
            `**New Expiry** ⋮ ${newUnbanStr}` +
            (entry.payout_message_url ? `\n**Payment** ⋮ [Jump to message](${entry.payout_message_url})` : ''),
          footer: `Logged <t:${Math.floor(Date.now() / 1000)}:f>`,
          accentColor: COLOR_DANGER,
        }));
      } else {
        const unbanId = DB.addUnban({
          guildId: entry.guild_id, playerId: entry.player_id,
          playerName: entry.player_name, roleId: banRoleId, unbanAt: baseUnbanAt,
        });
        scheduleUnban(client, {
          id: unbanId, guild_id: entry.guild_id, player_id: entry.player_id,
          player_name: entry.player_name, role_id: banRoleId, unban_at: baseUnbanAt,
        });

        const unbanStr = `<t:${Math.floor(baseUnbanAt / 1000)}:F>`;
        await sendLog(guild, cfg, v2Panel({
          title: `${getEmoji(cfg, 'cross')}  Reward Ban Re-Timed`,
          body:
            `**Player** ⋮ <@${entry.player_id}>\n` +
            `**Staff** ⋮ <@${entry.staff_id}>\n` +
            `**Amount** ⋮ ${fmt(entry.amount)} cowoncy\n` +
            `**Reason** ⋮ Orphaned ban re-timed (${banDurationStr})\n` +
            `**Expires** ⋮ ${unbanStr}` +
            (entry.payout_message_url ? `\n**Payment** ⋮ [Jump to message](${entry.payout_message_url})` : ''),
          footer: `Logged <t:${Math.floor(Date.now() / 1000)}:f>`,
          accentColor: COLOR_WARNING,
        }));
      }
    } else {
      await member.roles.add(banRole, 'No vouch within 12 hours').catch(err =>
        console.error(`[Ban] Failed adding ban role:`, err.message)
      );

      const unbanId = DB.addUnban({
        guildId: entry.guild_id, playerId: entry.player_id,
        playerName: entry.player_name, roleId: banRoleId, unbanAt: baseUnbanAt,
      });
      scheduleUnban(client, {
        id: unbanId, guild_id: entry.guild_id, player_id: entry.player_id,
        player_name: entry.player_name, role_id: banRoleId, unban_at: baseUnbanAt,
      });

      const unbanStr = `<t:${Math.floor(baseUnbanAt / 1000)}:F>`;

      await sendV2(member, v2Panel({
        title: `${getEmoji(cfg, 'cross')}  Reward Ban Applied`,
        subtitle: `**${guild.name}**`,
        body:
          `You received the **Reward Ban** role.\n\n` +
          `**Reason** ⋮ Missed 12h vouch window\n` +
          `**Amount** ⋮ ${fmt(entry.amount)} cowoncy from <@${entry.staff_id}>\n` +
          `**Expires** ⋮ ${unbanStr}\n\n` +
          `This ban will lift automatically after **${banDurationStr}**.` +
          (entry.payout_message_url ? `\n\n[Jump to payment](${entry.payout_message_url})` : ''),
        accentColor: COLOR_DANGER,
      }));

      await sendLog(guild, cfg, v2Panel({
        title: `${getEmoji(cfg, 'cross')}  Reward Ban Applied`,
        body:
          `**Player** ⋮ <@${entry.player_id}>\n` +
          `**Staff** ⋮ <@${entry.staff_id}>\n` +
          `**Amount** ⋮ ${fmt(entry.amount)} cowoncy\n` +
          `**Reason** ⋮ No vouch in 12h\n` +
          `**Expires** ⋮ ${unbanStr}` +
          (entry.payout_message_url ? `\n**Payment** ⋮ [Jump to message](${entry.payout_message_url})` : ''),
        footer: `Logged <t:${Math.floor(Date.now() / 1000)}:f>`,
        accentColor: COLOR_DANGER,
      }));
    }
  } catch (err) {
    console.error('[Ban] Error:', err);
  }
}

function scheduleVouchDeadline(client, entry) {
  if (vouchTimers.has(entry.id)) clearTimeout(vouchTimers.get(entry.id));
  const remaining = entry.deadline - Date.now();
  if (remaining <= 0) { applyBan(client, entry); return; }
  const t = setTimeout(() => {
    vouchTimers.delete(entry.id);
    const fresh = DB.getUnvouched().find(e => e.id === entry.id);
    if (fresh) applyBan(client, fresh);
  }, remaining);
  vouchTimers.set(entry.id, t);
}

function cancelVouchDeadline(id) {
  if (vouchTimers.has(id)) { clearTimeout(vouchTimers.get(id)); vouchTimers.delete(id); }
}

async function executeUnban(client, entry) {
  try {
    const guild = client.guilds.cache.get(entry.guild_id);
    if (!guild) { DB.deleteUnban(entry.id); return; }
    const member = await guild.members.fetch(entry.player_id).catch(() => null);
    const role   = guild.roles.cache.get(entry.role_id);
    if (member && role && member.roles.cache.has(role.id)) {
      await member.roles.remove(role, 'Reward ban expired').catch(() => {});
    }
    const cfg = DB.getConfig(entry.guild_id);
    await sendLog(guild, cfg, v2Panel({
      title: `${getEmoji(cfg, 'seal')}  Reward Ban Lifted`,
      body: `**Player** ⋮ <@${entry.player_id}>\n**Reason** ⋮ Ban duration served`,
      footer: `Logged <t:${Math.floor(Date.now() / 1000)}:f>`,
      accentColor: COLOR_SUCCESS,
    }));
    DB.deleteUnban(entry.id);
    unbanTimers.delete(entry.id);
  } catch (err) { console.error('[Unban] Error:', err); }
}

function scheduleUnban(client, entry) {
  if (unbanTimers.has(entry.id)) clearTimeout(unbanTimers.get(entry.id));
  const remaining = entry.unban_at - Date.now();
  if (remaining <= 0) { executeUnban(client, entry); return; }
  const t = setTimeout(() => executeUnban(client, entry), remaining);
  unbanTimers.set(entry.id, t);
}

async function confirmVouch(message, match, cfg) {
  DB.markVouched(match.id);
  cancelVouchDeadline(match.id);
  editWatchers.delete(message.id);

  await message.react(getEmoji(cfg, 'vouched')).catch(() => {});

  await sendLog(message.guild, cfg, v2Panel({
    title: `${getEmoji(cfg, 'seal')}  Vouch Confirmed`,
    body:
      `**Player** ⋮ <@${match.player_id}>\n` +
      `**Staff** ⋮ <@${match.staff_id}>\n` +
      `**Amount** ⋮ ${fmt(match.amount)} cowoncy\n` +
      `**Message** ⋮ [Jump to vouch](${message.url})`,
    footer: `Logged <t:${Math.floor(Date.now() / 1000)}:f>`,
    accentColor: COLOR_SUCCESS,
  }));
}

async function recordConfirmedPayout(client, message, guild, cfg, owo) {
  processedOwOMessages.add(message.id);
  if (processedOwOMessages.size > 2000) {
    const first = processedOwOMessages.values().next().value;
    processedOwOMessages.delete(first);
  }

  DB.recordPayoutEarning({
    guildId: guild.id,
    messageId: message.id,
    channelId: message.channel.id,
    staffId: owo.staffId,
    playerId: owo.playerId,
    amount: owo.amount,
    recordedAt: message.createdTimestamp || Date.now(),
  });

  const staffMember  = await guild.members.fetch(owo.staffId).catch(() => null);
  const staffName    = staffMember?.user?.username || owo.staffId;
  const playerMember = await guild.members.fetch(owo.playerId).catch(() => null);
  const playerName   = playerMember?.user?.username || owo.playerId;

  const deadline = Date.now() + 12 * 60 * 60 * 1000;
  const id = DB.addPending({
    guildId: guild.id, playerId: owo.playerId, playerName,
    staffId: owo.staffId, staffName, amount: owo.amount,
    deadline, payoutMessageUrl: message.url,
  });
  scheduleVouchDeadline(client, {
    id, guild_id: guild.id, player_id: owo.playerId, player_name: playerName,
    staff_id: owo.staffId, amount: owo.amount, deadline, payout_message_url: message.url,
  });

  if (DB.getVouchReminder(guild.id, owo.playerId) && playerMember?.user) {
    await sendV2(playerMember.user, v2Panel({
      title: '💰  Payment Received',
      subtitle: `**${guild.name}**`,
      body:
        `**Staff** ⋮ ${staffName}\n` +
        `**Amount** ⋮ ${fmt(owo.amount)} cowoncy\n\n` +
        `Please vouch within **12 hours** to avoid a reward ban.\n` +
        `[Jump to payment](${message.url})`,
      footer: `Deadline <t:${Math.floor(deadline / 1000)}:R>`,
      accentColor: getEmbedColor(cfg),
    })).catch(() => {});
  }

  return true;
}

async function tryLogOwOConfirmation(client, message, guild) {
  if (processedOwOMessages.has(message.id)) return false;

  const owo = parseOwOConfirmation(message);
  if (!owo) return false;

  const cfg = DB.getConfig(guild.id);
  return recordConfirmedPayout(client, message, guild, cfg, owo);
}

function buildVouchStatusComponents(guildId, userId, disabled = false) {
  const cfg        = DB.getConfig(guildId);
  const pending    = DB.getPendingForPlayer(guildId, userId);
  const reminderOn = DB.getVouchReminder(guildId, userId);

  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st = getStyleEmoji(cfg, 'starOut', 'softStarGlow');

  const minimal = isMinimalStyle(cfg);
  const lines = pending.length
    ? pending.map(e =>
        `${minimal ? '·' : sp + '  '} **${fmt(e.amount)}** from <@${e.staff_id}>\n${minimal ? '-#' : '›'} ${minimal ? 'due' : 'Due'} <t:${Math.floor(e.deadline / 1000)}:R>` +
        (e.payout_message_url ? `  ·  [${minimal ? 'jump' : 'Jump'}](${e.payout_message_url})` : '')
      ).join('\n\n')
    : (minimal ? '*no pending vouches — all caught up*' : `${st}   No pending vouches right now. You are all caught up!`);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`vouch_reminder_toggle_${userId}`)
      .setLabel(minimal ? (reminderOn ? 'disable dm reminders' : 'enable dm reminders') : (reminderOn ? 'Disable DM Reminders' : 'Enable DM Reminders'))
      .setStyle(reminderOn ? ButtonStyle.Secondary : ButtonStyle.Success)
      .setDisabled(disabled)
  );

  return v2Panel({
    title: minimal ? `${getEmoji(cfg, 'seal')}   **your vouch status**` : spacedTitle(cfg, 'Your Vouch Status', 'seal'),
    subtitle: minimal ? 'payout accountability' : spacedSubtitle(cfg, 'Payout Accountability'),
    bannerUrl: getBanner(cfg, 'vouch'),
    dividerUrl: getBanner(cfg, 'divider'),
    body: minimal ? lines : `${lines}\n\n${loopDivider(cfg)}`,
    footer: minimal ? `dm reminders: ${reminderOn ? 'on' : 'off'}` : `DM reminders: ${reminderOn ? 'ON' : 'OFF'}`,
    innerRows: [row],
    dividers: !minimal,
    accentColor: getEmbedColor(cfg),
  });
}

async function sendVouchStatus(message) {
  const guildId = message.guild.id;
  const userId  = message.author.id;
  const sent = await sendV2(message.channel, buildVouchStatusComponents(guildId, userId), {
    allowedMentions: { parse: [] },
  });
  if (!sent) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 5 * 60 * 1000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== userId) {
      return i.reply({ content: "This isn't your vouch status — run `-vouch` to check your own.", ephemeral: true }).catch(() => {});
    }
    const newState = !DB.getVouchReminder(guildId, userId);
    DB.setVouchReminder(guildId, userId, newState);
    await i.update(v2Payload(buildVouchStatusComponents(guildId, userId), { allowedMentions: { parse: [] } })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(buildVouchStatusComponents(guildId, userId, true), { allowedMentions: { parse: [] } })).catch(() => {});
  });
}

async function sendPendingList(message) {
  const now        = Date.now();
  const cfg        = DB.getConfig(message.guild.id);
  const allPending = DB.getUnvouched().filter(e => e.guild_id === message.guild.id);
  const active     = allPending.filter(e => e.deadline > now);
  const grace      = allPending.filter(e => e.deadline <= now && e.deadline + 2 * 60 * 60 * 1000 > now);

  if (!active.length && !grace.length) {
    return sendV2(message.channel, v2Panel({
      title: spacedTitle(cfg, 'Pending Vouches', 'seal'),
      bannerUrl: getBanner(cfg, 'vouch'),
      dividerUrl: getBanner(cfg, 'divider'),
      body: `${getStyleEmoji(cfg, 'sparkle', 'softStarsTrio')}   No pending vouches! Everyone has vouched.`,
      accentColor: COLOR_SUCCESS,
    }));
  }

  const warnEmoji = getEmoji(cfg, 'warn');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const items = [
    ...active.map(e => {
      const left = e.deadline - now;
      const hrs  = Math.floor(left / 3_600_000);
      const mins = Math.floor((left % 3_600_000) / 60_000);
      return `${sp}   **#${e.id}** ⋮ <@${e.player_id}>\n› **${fmt(e.amount)}** from <@${e.staff_id}>  ·  *${hrs}h ${mins}m left*`;
    }),
    ...grace.map(e => {
      const overdue = Math.floor((now - e.deadline) / 60_000);
      return `${warnEmoji}   **#${e.id}** ⋮ <@${e.player_id}>\n› **${fmt(e.amount)}** from <@${e.staff_id}>  ·  *overdue ${overdue}m*`;
    }),
  ];

  const PAGE_SIZE  = 8;
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  let page = 0;

  const minimal = isMinimalStyle(cfg);
  const render = (p, disabled = false) => {
    const slice = items.slice(p * PAGE_SIZE, p * PAGE_SIZE + PAGE_SIZE);
    const outerRows = totalPages > 1 ? [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('pend_prev').setLabel(minimal ? '‹ prev' : '◀').setStyle(ButtonStyle.Secondary).setDisabled(disabled || p === 0),
      new ButtonBuilder().setCustomId('pend_page').setLabel(`${p + 1}/${totalPages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId('pend_next').setLabel(minimal ? 'next ›' : '▶').setStyle(ButtonStyle.Secondary).setDisabled(disabled || p >= totalPages - 1),
    )] : [];

    return v2Panel({
      title: minimal ? `${getEmoji(cfg, 'seal')}   **pending vouches (${active.length + grace.length})**` : spacedTitle(cfg, `Pending Vouches (${active.length + grace.length})`, 'seal'),
      subtitle: minimal ? `active ${active.length} · grace ${grace.length}` : spacedSubtitle(cfg, `Active: ${active.length} · Grace: ${grace.length}`),
      bannerUrl: getBanner(cfg, 'vouch'),
      dividerUrl: getBanner(cfg, 'divider'),
      body: slice.join('\n\n'),
      footer: minimal ? 'entries >2h overdue are hidden' : 'Entries >2h overdue are hidden (ban applied or processing).',
      outerRows,
      dividers: !minimal,
      accentColor: getEmbedColor(cfg),
    });
  };

  const sent = await sendV2(message.channel, render(page), { allowedMentions: { parse: [] } });
  if (!sent || totalPages <= 1) return;

  const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 120_000 });
  collector.on('collect', async (i) => {
    if (i.user.id !== message.author.id) return i.reply({ content: 'Run `-pending` yourself to page through.', ephemeral: true }).catch(() => {});
    if (i.customId === 'pend_prev') page = Math.max(0, page - 1);
    if (i.customId === 'pend_next') page = Math.min(totalPages - 1, page + 1);
    await i.update(v2Payload(render(page), { allowedMentions: { parse: [] } })).catch(() => {});
  });
  collector.on('end', () => {
    sent.edit(v2Payload(render(page, true), { allowedMentions: { parse: [] } })).catch(() => {});
  });
}

async function sendBannedList(message) {
  const now    = Date.now();
  const cfg    = DB.getConfig(message.guild.id);
  const unbans = DB.getUnbans().filter(e => e.guild_id === message.guild.id);
  const sp     = getEmoji(cfg, 'sparkle');
  if (!unbans.length) {
    return sendV2(message.channel, v2Panel({
      title: spacedTitle(cfg, 'Banned Players', 'lockS'),
      bannerUrl: getBanner(cfg, 'vouch'),
      dividerUrl: getBanner(cfg, 'divider'),
      body: `${sp}   No active reward bans right now.`,
      accentColor: getEmbedColor(cfg),
    }));
  }

  const lines = unbans.map(e => {
    const timeLeft = e.unban_at - now;
    if (timeLeft <= 0) return `${sp}   <@${e.player_id}> ⋮ *unban processing…*`;
    const hrs  = Math.floor(timeLeft / 3_600_000);
    const mins = Math.floor((timeLeft % 3_600_000) / 60_000);
    return `${sp}   <@${e.player_id}> ⋮ unban in **${hrs}h ${mins}m**`;
  });

  return sendV2(message.channel, v2Panel({
    title: spacedTitle(cfg, `Banned Players (${unbans.length})`, 'lockS'),
    bannerUrl: getBanner(cfg, 'vouch'),
    dividerUrl: getBanner(cfg, 'divider'),
    body: lines.join('\n'),
    footer: `Updated <t:${Math.floor(now / 1000)}:t>`,
    accentColor: getEmbedColor(cfg),
  }), { allowedMentions: { parse: [] } });
}

function buildVouchPromptCard(playerId, vouchChannelId, cfg = null) {
  const vouchCh = vouchChannelId ? `<#${vouchChannelId}>` : 'the vouch channel';
  const sp      = getEmoji(cfg, 'sparkle');
  if (isMinimalStyle(cfg)) {
    return v2Panel({
      title: `${getEmoji(cfg, 'seal')}   **reward paid  ·  vouch required**`,
      body:
        `<@${playerId}>, please vouch in ${vouchCh}\n\n` +
        `· mention the exact amount received\n` +
        `· ping the staff member who paid you`,
      dividers: false,
      accentColor: getEmbedColor(cfg),
    });
  }
  return v2Panel({
    title: spacedTitle(cfg, 'Reward Paid', 'seal'),
    subtitle: spacedSubtitle(cfg, 'Vouch Required'),
    body:
      `<@${playerId}>, **your reward has been paid!**\n` +
      `Please vouch in ${vouchCh}.\n\n` +
      `${sp}   Mention the exact amount received\n` +
      `${sp}   Ping the staff member who paid you`,
    accentColor: getEmbedColor(cfg),
  });
}

async function restoreVouchAndUnbanTimers(client) {
  const pending = DB.getUnvouched();
  let pRestored = 0, pExpired = 0;
  for (const e of pending) {
    if (e.deadline <= Date.now()) { await applyBan(client, e); pExpired++; }
    else { scheduleVouchDeadline(client, e); pRestored++; }
  }

  const unbans = DB.getUnbans();
  let uRestored = 0, uExpired = 0;
  for (const e of unbans) {
    if (e.unban_at <= Date.now()) { await executeUnban(client, e); uExpired++; }
    else { scheduleUnban(client, e); uRestored++; }
  }

  console.log(`🔔 Timers — vouch: ${pRestored} active, ${pExpired} expired | unban: ${uRestored} active, ${uExpired} expired`);
}

function watchVouchMessageForEdits(message) {
  const expiresAt = Date.now() + 5 * 60 * 1000;
  editWatchers.set(message.id, { message, guildId: message.guild.id, expiresAt });
  setTimeout(() => editWatchers.delete(message.id), 5 * 60 * 1000);
}

async function handleVouchMessageUpdate(newMessage) {
  if (!editWatchers.has(newMessage.id)) return;
  const watch = editWatchers.get(newMessage.id);
  if (Date.now() > watch.expiresAt) { editWatchers.delete(newMessage.id); return; }
  const full = newMessage.partial ? await newMessage.fetch().catch(() => null) : newMessage;
  if (!full) return;
  const cfg = DB.getConfig(newMessage.guild.id);
  if (DB.isCategoryIgnored(newMessage.guild.id, 'vouch', newMessage.channel.id)) return;
  const match = checkVouch(full, watch.guildId);
  if (match) await confirmVouch(full, match, cfg);
}

module.exports = {
  getPayoutChannels,
  setPayoutChannels,
  isPayoutChannel,
  checkVouch,
  confirmVouch,
  tryLogOwOConfirmation,
  scheduleVouchDeadline,
  cancelVouchDeadline,
  sendVouchStatus,
  sendPendingList,
  sendBannedList,
  buildVouchPromptCard,
  restoreVouchAndUnbanTimers,
  watchVouchMessageForEdits,
  handleVouchMessageUpdate,
};
