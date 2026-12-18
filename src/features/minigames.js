'use strict';

const crypto = require('node:crypto');
const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_WARNING, COLOR_DANGER } = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, parseEmojiObject, isMinimalStyle,
  spacedTitle, spacedSubtitle, loopDivider, hasCommandAccess,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, sendV2, replyV2,
} = require('../v2');

const DICE_COOLDOWN_MS = 5_000;
const TIMER_REFRESH_MS = 5_000;

// In-memory state per channel (covers both 'lobby' pre-start and 'active' live games)
const activeDiceGames = new Map();  // channelId -> game
const activeGuessGames = new Map(); // channelId -> game

function randomIntInclusive(min, max) {
  return crypto.randomInt(min, max + 1);
}

function formatClock(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatElapsedDetailed(ms) {
  const secFloat = Math.max(0, ms / 1000);
  if (secFloat < 60) return `${secFloat.toFixed(1)}s`;
  const totalSec = Math.floor(secFloat);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ${secs}s`;
}

function parseNumberRange(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return null;

  const twoPart = cleaned.match(/^(-?\d+)\s*(?:-|to|\.\.|~|,)\s*(-?\d+)$/i);
  if (twoPart) {
    const min = Number(twoPart[1]);
    const max = Number(twoPart[2]);
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min >= max) return null;
    if (max - min > 1_000_000_000) return null;
    return { min, max };
  }

  const single = cleaned.match(/^(\d+)$/);
  if (single) {
    const max = Number(single[1]);
    if (!Number.isSafeInteger(max) || max <= 1 || max > 1_000_000_000) return null;
    return { min: 1, max };
  }

  return null;
}

function parseSlowmodeSeconds(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return 0;
  const s = String(raw).trim().toLowerCase();
  if (s === '0' || s === 'off' || s === 'none') return 0;
  const match = s.match(/^(\d+)\s*([smh]?)$/);
  if (!match) return null;
  const val = Number(match[1]);
  const unit = match[2] || 's';
  const secs = unit === 'h' ? val * 3600 : unit === 'm' ? val * 60 : val;
  if (!Number.isFinite(secs) || secs < 0 || secs > 21600) return null;
  return secs;
}

// ── Roll the Dice (Read-Only Channel Button Game) ───────────────

function buildDiceComponents(game) {
  const cfg = DB.getConfig(game.guildId);
  const mg = getEmoji(cfg, 'minigame');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const gw = getEmoji(cfg, 'giveaway');
  const gift = getEmoji(cfg, 'gift');
  const cr = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');
  const cross = getEmoji(cfg, 'cross');

  const isLobby = game.phase === 'lobby';
  const elapsedMs = game.startedAt ? ((game.ended ? game.endedAt : Date.now()) - game.startedAt) : 0;
  const clockStr = formatClock(elapsedMs);
  const startUnix = game.startedAt ? Math.floor(game.startedAt / 1000) : null;

  let subtitle;
  let statusLine;
  let rows = [];
  let footer;
  let accent = getEmbedColor(cfg);

  if (game.winnerId) {
    subtitle = 'Game Finished';
    statusLine = `${gw}   **Winner** ⋮ <@${game.winnerId}> *(Final Time: **${formatElapsedDetailed(elapsedMs)}**)*`;
    footer = `Roll the Dice • Final duration: ${formatElapsedDetailed(elapsedMs)}`;
    accent = COLOR_SUCCESS;
  } else if (game.cancelled) {
    subtitle = 'Game Cancelled';
    statusLine = `${cross}   **Cancelled**${game.startedAt ? ` *(Ran for **${formatElapsedDetailed(elapsedMs)}**)*` : ''}`;
    footer = 'Roll the Dice • Cancelled by staff';
    accent = COLOR_DANGER;
  } else if (isLobby) {
    subtitle = 'Waiting for Staff to Start';
    statusLine = `${st}   **Status** ⋮ Waiting for players — staff can press **Start Game** below!`;
    footer = 'Roll the Dice • 5 second cooldown between each roll';
    rows = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`mg:dice:begin:${game.channelId}:${game.id}`)
          .setLabel('Start Game')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`mg:dice:cancel:${game.channelId}:${game.id}`)
          .setLabel('Cancel')
          .setStyle(ButtonStyle.Danger)
      ),
    ];
  } else {
    subtitle = 'Tap below every 5s to hit the winning number';
    statusLine = `${st}   **Timer** ⋮ \`${clockStr}\` *(started <t:${startUnix}:R>)*`;
    footer = '5 second cooldown between each roll';
    const rollBtn = new ButtonBuilder()
      .setCustomId(`mg:dice:roll:${game.channelId}:${game.id}`)
      .setLabel('Roll the Dice')
      .setStyle(ButtonStyle.Primary);
    const btnEmoji = parseEmojiObject(mg);
    if (btnEmoji) {
      try { rollBtn.setEmoji(btnEmoji); } catch (_) {}
    }
    rows = [new ActionRowBuilder().addComponents(rollBtn)];
  }

  if (game.ended && !isLobby) {
    const doneBtn = new ButtonBuilder()
      .setCustomId(`mg:dice:done:${game.channelId}:${game.id}`)
      .setLabel(game.winnerId ? 'Game Won' : 'Game Cancelled')
      .setStyle(game.winnerId ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(true);
    const btnEmoji = parseEmojiObject(mg);
    if (btnEmoji) {
      try { doneBtn.setEmoji(btnEmoji); } catch (_) {}
    }
    rows = [new ActionRowBuilder().addComponents(doneBtn)];
  }

  const minimal = isMinimalStyle(cfg);
  const body = minimal
    ? `**prize**  ·  **${game.prize}**   |   **range**  ·  **${fmt(game.min)} – ${fmt(game.max)}**\n` +
      `**winning number**  ·  **${fmt(game.winningNumber)}**\n` +
      `${statusLine}` +
      (!isLobby ? `\n**total rolls**  ·  **${fmt(game.totalRolls)}**` : '')
    : `${gift}   **Prize** ⋮ **${game.prize}**\n` +
      `${sp}   **Number Range** ⋮ **${fmt(game.min)} – ${fmt(game.max)}**\n` +
      `${cr}   **Winning Number** ⋮ **${fmt(game.winningNumber)}**\n` +
      `${statusLine}\n` +
      (!isLobby ? `${sp}   **Total Rolls** ⋮ **${fmt(game.totalRolls)}**\n` : '') +
      `\n${loopDivider(cfg)}`;

  return v2Panel({
    title: minimal ? `${mg}   **roll the dice**` : spacedTitle(cfg, 'Roll the Dice', 'minigame'),
    subtitle: minimal ? subtitle.toLowerCase() : spacedSubtitle(cfg, subtitle),
    body,
    footer: minimal ? footer.toLowerCase() : footer,
    innerRows: rows,
    dividers: !minimal,
    accentColor: accent,
  });
}

function startDiceTimerInterval(client, game) {
  if (game.timerInterval) clearInterval(game.timerInterval);
  game.timerInterval = setInterval(async () => {
    if (game.ended || game.phase !== 'active') {
      clearInterval(game.timerInterval);
      game.timerInterval = null;
      return;
    }
    const guild = client.guilds.cache.get(game.guildId);
    const ch = guild?.channels.cache.get(game.channelId)
      || await guild?.channels.fetch(game.channelId).catch(() => null);
    if (!ch?.messages) return;
    const msg = ch.messages.cache.get(game.messageId)
      || await ch.messages.fetch(game.messageId).catch(() => null);
    if (!msg) return;
    await msg.edit(v2Payload(buildDiceComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })).catch(() => {});
  }, TIMER_REFRESH_MS);
  game.timerInterval.unref?.();
}

async function createDiceLobby(interaction, { channel, min, max, winningNumber, prize }) {
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'vouched');

  if (activeDiceGames.has(channel.id)) {
    return replyV2(
      interaction,
      v2Notice(`${cross}   A Roll the Dice game is already open or running in <#${channel.id}>. Stop or cancel it first.`, COLOR_DANGER),
      { ephemeral: true }
    );
  }

  const targetNum = winningNumber !== null && winningNumber !== undefined
    ? winningNumber
    : randomIntInclusive(min, max);

  const game = {
    id: crypto.randomBytes(4).toString('hex'),
    guildId: interaction.guild.id,
    channelId: channel.id,
    messageId: null,
    startedBy: interaction.user.id,
    min,
    max,
    winningNumber: targetNum,
    prize,
    phase: 'lobby', // 'lobby' -> 'active'
    startedAt: null,
    endedAt: null,
    totalRolls: 0,
    winnerId: null,
    cancelled: false,
    ended: false,
    cooldowns: new Map(),
    timerInterval: null,
  };

  activeDiceGames.set(channel.id, game);

  const sent = await sendV2(channel, buildDiceComponents(game), {
    allowedMentions: { parse: [] },
    guildId: interaction.guild.id,
  });
  if (!sent) {
    activeDiceGames.delete(channel.id);
    return replyV2(
      interaction,
      v2Notice(`${cross}   Failed to post the Roll the Dice preview in <#${channel.id}> (check bot permissions).`, COLOR_DANGER),
      { ephemeral: true }
    );
  }

  game.messageId = sent.id;
  return replyV2(
    interaction,
    v2Notice(
      `${check}   Posted **Roll the Dice** preview in <#${channel.id}>! Ping your role if needed, then press **Start Game** when ready.`,
      COLOR_SUCCESS
    ),
    { ephemeral: true }
  );
}

async function stopDiceGame(interaction, channel) {
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'vouched');
  const game = activeDiceGames.get(channel.id);
  if (!game || game.ended) {
    return replyV2(interaction, v2Notice(`${cross}   No active Roll the Dice game in <#${channel.id}>.`, COLOR_DANGER), { ephemeral: true });
  }

  game.ended = true;
  game.cancelled = true;
  game.endedAt = Date.now();
  if (game.timerInterval) {
    clearInterval(game.timerInterval);
    game.timerInterval = null;
  }
  activeDiceGames.delete(channel.id);

  if (game.messageId) {
    const msg = channel.messages.cache.get(game.messageId)
      || await channel.messages.fetch(game.messageId).catch(() => null);
    if (msg) {
      await msg.edit(v2Payload(buildDiceComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })).catch(() => {});
    }
  }

  return replyV2(interaction, v2Notice(`${check}   Cancelled Roll the Dice in <#${channel.id}>.`, COLOR_SUCCESS), { ephemeral: true });
}

async function handleDiceButton(interaction) {
  const parts = interaction.customId.split(':');
  // mg:dice:begin|cancel|roll:channelId:gameId
  const action = parts[2];
  const channelId = parts[3];
  const gameId = parts[4];
  const game = activeDiceGames.get(channelId);
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const gw = getEmoji(cfg, 'giveaway');
  const gift = getEmoji(cfg, 'gift');
  const mg = getEmoji(cfg, 'minigame');
  const warn = getEmoji(cfg, 'warn');
  const closeIcon = getStyleEmoji(cfg, 'distorted', 'softBunnyShy');

  if (!game || game.id !== gameId || game.ended) {
    return replyV2(interaction, v2Notice(`${cross}   This Roll the Dice game has already ended.`, COLOR_DANGER), { ephemeral: true });
  }

  if (action === 'begin' || action === 'cancel') {
    if (interaction.user.id !== game.startedBy) {
      return replyV2(
        interaction,
        v2Notice(`${cross}   Only <@${game.startedBy}> (who started this minigame) can press this button.`, COLOR_DANGER),
        { ephemeral: true, allowedMentions: { parse: [] } }
      );
    }
    if (action === 'cancel') {
      game.ended = true;
      game.cancelled = true;
      game.endedAt = Date.now();
      activeDiceGames.delete(channelId);
      await interaction.update(v2Payload(buildDiceComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })).catch(() => {});
      return true;
    }
    if (game.phase !== 'lobby') {
      return replyV2(interaction, v2Notice(`${cross}   This game has already started!`, COLOR_DANGER), { ephemeral: true });
    }
    game.phase = 'active';
    game.startedAt = Date.now();
    await interaction.update(v2Payload(buildDiceComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })).catch(() => {});
    startDiceTimerInterval(interaction.client, game);
    return true;
  }

  if (action !== 'roll' || game.phase !== 'active') return false;

  const now = Date.now();
  const lastRoll = game.cooldowns.get(interaction.user.id) || 0;
  const remainingMs = (lastRoll + DICE_COOLDOWN_MS) - now;
  if (remainingMs > 0) {
    const secLeft = (remainingMs / 1000).toFixed(1);
    return replyV2(
      interaction,
      v2Notice(`${warn}   **Too early!** Try again in **${secLeft}s**.`, COLOR_WARNING),
      { ephemeral: true }
    );
  }

  game.cooldowns.set(interaction.user.id, now);
  game.totalRolls += 1;
  const rolled = randomIntInclusive(game.min, game.max);

  if (rolled === game.winningNumber) {
    game.ended = true;
    game.endedAt = now;
    game.winnerId = interaction.user.id;
    if (game.timerInterval) {
      clearInterval(game.timerInterval);
      game.timerInterval = null;
    }
    activeDiceGames.delete(channelId);

    const elapsedText = formatElapsedDetailed(game.endedAt - game.startedAt);

    await replyV2(
      interaction,
      v2Notice(`${gw}   You rolled **${fmt(rolled)}** — exact hit! You won **${game.prize}**!`, COLOR_SUCCESS),
      { ephemeral: true }
    );

    if (interaction.message) {
      await interaction.message.edit(
        v2Payload(buildDiceComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })
      ).catch(() => {});
    }

    const ch = interaction.channel
      || interaction.guild.channels.cache.get(channelId)
      || await interaction.guild.channels.fetch(channelId).catch(() => null);
    if (ch?.isTextBased?.()) {
      await sendV2(
        ch,
        v2Panel({
          title: spacedTitle(cfg, 'Roll the Dice Winner', 'giveaway'),
          subtitle: spacedSubtitle(cfg, `Stopped at ${elapsedText}`),
          body:
            `${gw}   <@${interaction.user.id}> hit the winning number **${fmt(rolled)}**!\n\n` +
            `${gift}   **Prize** ⋮ **${game.prize}**\n` +
            `${mg}   **Total Rolls** ⋮ **${fmt(game.totalRolls)}** · **Time** ⋮ **${elapsedText}**`,
          footer: `Roll the Dice • ${interaction.guild.name}`,
          accentColor: COLOR_SUCCESS,
        }),
        { allowedMentions: { parse: [], users: [interaction.user.id] }, guildId: game.guildId }
      );
    }
    return true;
  }

  await replyV2(
    interaction,
    v2Notice(
      `${mg}   You rolled **${fmt(rolled)}** *(need **${fmt(game.winningNumber)}**)* — next roll in **5.0s**.`,
      getEmbedColor(cfg)
    ),
    { ephemeral: true }
  );

  // Close roll alert (±1 off winning number) — public message in channel
  if (Math.abs(rolled - game.winningNumber) === 1) {
    const ch = interaction.channel
      || interaction.guild.channels.cache.get(channelId)
      || await interaction.guild.channels.fetch(channelId).catch(() => null);
    if (ch?.isTextBased?.()) {
      await ch.send({
        content: `${closeIcon}   <@${interaction.user.id}> rolled **${fmt(rolled)}** — **so close** to **${fmt(game.winningNumber)}**! ${closeIcon}`,
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
  }

  return true;
}

// ── Guess the Number (Public Pre-Start Lobby + Unlock-on-Start + Lock-on-Win) ─

function buildGuessPublicComponents(game) {
  const cfg = DB.getConfig(game.guildId);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const gw = getEmoji(cfg, 'giveaway');
  const gift = getEmoji(cfg, 'gift');
  const lock = getEmoji(cfg, 'lock');
  const unlock = getEmoji(cfg, 'unlock');
  const cross = getEmoji(cfg, 'cross');

  const isLobby = game.phase === 'lobby';
  const elapsedMs = game.startedAt ? ((game.ended ? game.endedAt : Date.now()) - game.startedAt) : 0;
  const clockStr = formatClock(elapsedMs);
  const startUnix = game.startedAt ? Math.floor(game.startedAt / 1000) : null;
  const slowText = game.slowmodeSec > 0 ? `${game.slowmodeSec}s` : 'Off';

  let subtitle;
  let statusLine;
  let rows = [];
  let footer;
  let accent = getEmbedColor(cfg);

  if (game.winnerId) {
    subtitle = `${lock} Channel Locked`;
    statusLine = `${gw}   **Winner** ⋮ <@${game.winnerId}> · **Number** ⋮ **${fmt(game.winningNumber)}** *(in ${formatElapsedDetailed(elapsedMs)})*`;
    footer = `Guess the Number • Won in ${formatElapsedDetailed(elapsedMs)}`;
    accent = COLOR_SUCCESS;
  } else if (game.cancelled) {
    subtitle = `${lock} Cancelled`;
    statusLine = `${cross}   **Cancelled by Staff**${game.startedAt ? ` *(Ran for ${formatElapsedDetailed(elapsedMs)})*` : ''}`;
    footer = 'Guess the Number • Cancelled by staff';
    accent = COLOR_DANGER;
  } else if (isLobby) {
    subtitle = `${lock} Waiting for Staff to Start`;
    statusLine = `${st}   **Status** ⋮ Waiting for players — channel unlocks when staff presses **Start Game**!`;
    footer = 'Guess the Number • First exact number wins and locks chat';
    rows = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`mg:gtn:begin:${game.channelId}:${game.id}`)
          .setLabel('Start Game')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`mg:gtn:cancel:${game.channelId}:${game.id}`)
          .setLabel('Cancel')
          .setStyle(ButtonStyle.Danger)
      ),
    ];
  } else {
    subtitle = `${unlock} Channel Unlocked — Type your guesses below`;
    statusLine = `${st}   **Timer** ⋮ \`${clockStr}\` *(started <t:${startUnix}:R>)*`;
    footer = 'First exact number wins and automatically locks the channel';
  }

  const minimal = isMinimalStyle(cfg);
  return v2Panel({
    title: minimal ? `${getEmoji(cfg, 'minigame')}   **guess the number**` : spacedTitle(cfg, 'Guess the Number', 'minigame'),
    subtitle: minimal ? subtitle.toLowerCase() : spacedSubtitle(cfg, subtitle),
    body: minimal
      ? `**prize**  ·  **${game.prize}**   |   **range**  ·  **${fmt(game.min)} – ${fmt(game.max)}**   |   **slowmode**  ·  **${slowText.toLowerCase()}**\n` +
        `${statusLine}` +
        (!isLobby ? `\n**guesses**  ·  **${fmt(game.totalGuesses)}**` : '')
      : `${gift}   **Prize** ⋮ **${game.prize}**\n` +
        `${sp}   **Number Range** ⋮ **${fmt(game.min)} – ${fmt(game.max)}**\n` +
        `${sp}   **Slowmode** ⋮ **${slowText}**\n` +
        `${statusLine}\n` +
        (!isLobby ? `${sp}   **Guesses So Far** ⋮ **${fmt(game.totalGuesses)}**\n` : '') +
        `\n${loopDivider(cfg)}`,
    footer: minimal ? footer.toLowerCase() : footer,
    innerRows: rows,
    dividers: !minimal,
    accentColor: accent,
  });
}

function startGuessTimerInterval(client, game) {
  if (game.timerInterval) clearInterval(game.timerInterval);
  game.timerInterval = setInterval(async () => {
    if (game.ended || game.phase !== 'active') {
      clearInterval(game.timerInterval);
      game.timerInterval = null;
      return;
    }
    const guild = client.guilds.cache.get(game.guildId);
    const ch = guild?.channels.cache.get(game.channelId)
      || await guild?.channels.fetch(game.channelId).catch(() => null);
    if (!ch?.messages) return;
    const msg = ch.messages.cache.get(game.messageId)
      || await ch.messages.fetch(game.messageId).catch(() => null);
    if (!msg) return;
    await msg.edit(v2Payload(buildGuessPublicComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })).catch(() => {});
  }, TIMER_REFRESH_MS);
  game.timerInterval.unref?.();
}

async function createGuessLobby(interaction, { channel, min, max, winningNumber, prize, slowmodeSec }) {
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'vouched');
  const gift = getEmoji(cfg, 'gift');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const lock = getEmoji(cfg, 'lock');

  if (activeGuessGames.has(channel.id)) {
    return replyV2(
      interaction,
      v2Notice(`${cross}   A Guess the Number game is already open or running in <#${channel.id}>. Stop or cancel it first.`, COLOR_DANGER),
      { ephemeral: true }
    );
  }

  const secretNumber = winningNumber !== null && winningNumber !== undefined
    ? winningNumber
    : randomIntInclusive(min, max);

  const game = {
    id: crypto.randomBytes(4).toString('hex'),
    guildId: interaction.guild.id,
    channelId: channel.id,
    messageId: null,
    starterId: interaction.user.id,
    min,
    max,
    winningNumber: secretNumber,
    prize,
    slowmodeSec,
    prevSlowmode: channel.rateLimitPerUser || 0,
    phase: 'lobby', // 'lobby' -> 'active'
    startedAt: null,
    endedAt: null,
    totalGuesses: 0,
    winnerId: null,
    cancelled: false,
    ended: false,
    timerInterval: null,
  };

  activeGuessGames.set(channel.id, game);

  const sent = await sendV2(channel, buildGuessPublicComponents(game), {
    allowedMentions: { parse: [] },
    guildId: interaction.guild.id,
  });

  if (!sent) {
    activeGuessGames.delete(channel.id);
    return replyV2(
      interaction,
      v2Notice(`${cross}   Failed to post the Guess the Number preview in <#${channel.id}> (check bot permissions).`, COLOR_DANGER),
      { ephemeral: true }
    );
  }

  game.messageId = sent.id;

  // Always DM the staff member who created the GTN game with the secret winning number as a reminder
  const dmSent = await sendV2(interaction.user, v2Panel({
    title: spacedTitle(cfg, 'Guess the Number Reminder', 'lock'),
    subtitle: spacedSubtitle(cfg, interaction.guild.name),
    body:
      `${lock}   **Secret Winning Number** ⋮ **${fmt(secretNumber)}**\n` +
      `${sp}   **Channel** ⋮ <#${channel.id}>\n` +
      `${sp}   **Range** ⋮ **${fmt(min)} – ${fmt(max)}**\n` +
      `${gift}   **Prize** ⋮ **${prize}**`,
    footer: 'Keep this private until someone guesses correctly',
    accentColor: getEmbedColor(cfg),
  })).catch(() => null);

  const dmLine = dmSent
    ? 'Sent your DM reminder with the secret winning number.'
    : `Your DMs are closed — secret winning number: ||**${fmt(secretNumber)}**||`;

  return replyV2(
    interaction,
    v2Notice(
      `${check}   Posted **Guess the Number** preview in <#${channel.id}>! ${dmLine}\nPress **Start Game** on the panel when players are ready.`,
      COLOR_SUCCESS
    ),
    { ephemeral: true }
  );
}

async function handleGuessButton(interaction) {
  const parts = interaction.customId.split(':');
  // mg:gtn:begin|cancel:channelId:gameId
  const action = parts[2];
  const channelId = parts[3];
  const gameId = parts[4];
  const game = activeGuessGames.get(channelId);
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');

  if (!game || game.id !== gameId || game.ended) {
    return replyV2(interaction, v2Notice(`${cross}   This Guess the Number game has already ended.`, COLOR_DANGER), { ephemeral: true });
  }

  if (interaction.user.id !== game.starterId) {
    return replyV2(
      interaction,
      v2Notice(`${cross}   Only <@${game.starterId}> (who started this minigame) can press this button.`, COLOR_DANGER),
      { ephemeral: true, allowedMentions: { parse: [] } }
    );
  }

  if (action === 'cancel') {
    game.ended = true;
    game.cancelled = true;
    game.endedAt = Date.now();
    activeGuessGames.delete(channelId);
    await interaction.update(v2Payload(buildGuessPublicComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })).catch(() => {});
    return true;
  }

  if (action !== 'begin' || game.phase !== 'lobby') return false;

  const guild = interaction.guild;
  const ch = interaction.channel
    || guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  if (!ch?.isTextBased?.()) {
    return replyV2(interaction, v2Notice(`${cross}   Target channel is no longer accessible.`, COLOR_DANGER), { ephemeral: true });
  }

  game.prevSlowmode = ch.rateLimitPerUser || 0;
  try {
    await ch.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: true }, { reason: 'Guess the Number started' });
    if (game.slowmodeSec !== game.prevSlowmode && typeof ch.setRateLimitPerUser === 'function') {
      await ch.setRateLimitPerUser(game.slowmodeSec, 'Guess the Number slowmode').catch(() => {});
    }
  } catch (err) {
    return replyV2(interaction, v2Notice(`${cross}   Could not unlock <#${ch.id}>: ${err.message}`, COLOR_DANGER), { ephemeral: true });
  }

  game.phase = 'active';
  game.startedAt = Date.now();
  await interaction.update(v2Payload(buildGuessPublicComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })).catch(() => {});
  startGuessTimerInterval(interaction.client, game);
  return true;
}

async function stopGuessGame(interaction, channel) {
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'vouched');
  const game = activeGuessGames.get(channel.id);

  if (!game || game.ended) {
    return replyV2(interaction, v2Notice(`${cross}   No active Guess the Number game in <#${channel.id}>.`, COLOR_DANGER), { ephemeral: true });
  }

  const wasActive = game.phase === 'active';
  game.ended = true;
  game.cancelled = true;
  game.endedAt = Date.now();
  if (game.timerInterval) {
    clearInterval(game.timerInterval);
    game.timerInterval = null;
  }
  activeGuessGames.delete(channel.id);

  if (wasActive) {
    await channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { SendMessages: false }, { reason: 'Guess the Number stopped' }).catch(() => {});
    if (typeof channel.setRateLimitPerUser === 'function' && (channel.rateLimitPerUser || 0) !== (game.prevSlowmode || 0)) {
      await channel.setRateLimitPerUser(game.prevSlowmode || 0, 'Restore slowmode after Guess the Number').catch(() => {});
    }
  }

  if (game.messageId) {
    const msg = channel.messages.cache.get(game.messageId)
      || await channel.messages.fetch(game.messageId).catch(() => null);
    if (msg) {
      await msg.edit(v2Payload(buildGuessPublicComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })).catch(() => {});
    }
  }

  return replyV2(
    interaction,
    v2Notice(`${check}   Cancelled Guess the Number${wasActive ? ` and locked <#${channel.id}>` : ''}.`, COLOR_SUCCESS),
    { ephemeral: true }
  );
}

async function processGuessNumberMessage(message) {
  if (!message?.guild || message.system || message.author?.bot || !message.channel?.id) return false;
  const game = activeGuessGames.get(message.channel.id);
  if (!game || game.ended || game.phase !== 'active') return false;

  const trimmed = String(message.content || '').trim();
  if (!/^-?\d+$/.test(trimmed)) return false;

  const guess = Number(trimmed);
  if (!Number.isSafeInteger(guess)) return false;

  if (guess >= game.min && guess <= game.max) {
    game.totalGuesses += 1;
  }

  if (guess !== game.winningNumber) return false;

  // Immediate lock & win state
  game.ended = true;
  game.endedAt = Date.now();
  game.winnerId = message.author.id;
  if (game.timerInterval) {
    clearInterval(game.timerInterval);
    game.timerInterval = null;
  }
  activeGuessGames.delete(message.channel.id);

  const guild = message.guild;
  const cfg = DB.getConfig(guild.id);
  const gw = getEmoji(cfg, 'giveaway');
  const gift = getEmoji(cfg, 'gift');
  const check = getEmoji(cfg, 'vouched');

  await message.channel.permissionOverwrites.edit(
    guild.roles.everyone,
    { SendMessages: false },
    { reason: 'Guess the Number winner found' }
  ).catch(() => {});

  if (typeof message.channel.setRateLimitPerUser === 'function' && (message.channel.rateLimitPerUser || 0) !== (game.prevSlowmode || 0)) {
    await message.channel.setRateLimitPerUser(game.prevSlowmode || 0, 'Restore slowmode after Guess the Number win').catch(() => {});
  }

  if (check) {
    await message.react(check).catch(() => {});
  }

  if (game.messageId) {
    const boardMsg = message.channel.messages.cache.get(game.messageId)
      || await message.channel.messages.fetch(game.messageId).catch(() => null);
    if (boardMsg) {
      await boardMsg.edit(
        v2Payload(buildGuessPublicComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })
      ).catch(() => {});
    }
  }

  // Plain-text congratulations message (not in an embed!)
  await message.channel.send({
    content: `${gw} Congratulations <@${message.author.id}>! You guessed the winning number **${fmt(game.winningNumber)}** and won **${game.prize}**! ${gift}`,
    allowedMentions: { parse: [], users: [message.author.id] },
  }).catch(() => {});

  return true;
}

// ── Shared Interaction Router ───────────────────────────────────

async function handleMinigameSlash(interaction) {
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  if (!hasCommandAccess(interaction.member, cfg, 'minigame')) {
    return replyV2(
      interaction,
      v2Notice(`${cross}   Only staff, admins, or authorized roles can run \`/minigame\`.`, COLOR_DANGER),
      { ephemeral: true }
    );
  }

  const group = interaction.options.getSubcommandGroup(true);
  const sub = interaction.options.getSubcommand(true);
  const ch = interaction.options.getChannel('channel') || interaction.channel;

  if (!ch?.isTextBased?.()) {
    return replyV2(interaction, v2Notice(`${cross}   Please select a valid text channel.`, COLOR_DANGER), { ephemeral: true });
  }

  if (group === 'dice') {
    if (sub === 'stop') return stopDiceGame(interaction, ch);

    const parsed = parseNumberRange(interaction.options.getString('range', true));
    if (!parsed) {
      return replyV2(
        interaction,
        v2Notice(`${cross}   Invalid range. Use formats like \`1-100\` or \`1-5999\` (min must be less than max).`, COLOR_DANGER),
        { ephemeral: true }
      );
    }
    const prize = interaction.options.getString('prize', true).trim();
    const winOpt = interaction.options.getInteger('winning_number');
    if (winOpt !== null && (winOpt < parsed.min || winOpt > parsed.max)) {
      return replyV2(
        interaction,
        v2Notice(`${cross}   Winning number (**${fmt(winOpt)}**) must fall inside **${fmt(parsed.min)} – ${fmt(parsed.max)}**.`, COLOR_DANGER),
        { ephemeral: true }
      );
    }

    return createDiceLobby(interaction, {
      channel: ch,
      min: parsed.min,
      max: parsed.max,
      winningNumber: winOpt,
      prize,
    });
  }

  if (group === 'guess') {
    if (sub === 'stop') return stopGuessGame(interaction, ch);

    const parsed = parseNumberRange(interaction.options.getString('range', true));
    if (!parsed) {
      return replyV2(
        interaction,
        v2Notice(`${cross}   Invalid range. Use formats like \`1-500\` or \`1-2000\`.`, COLOR_DANGER),
        { ephemeral: true }
      );
    }
    const prize = interaction.options.getString('prize', true).trim();
    const winOpt = interaction.options.getInteger('winning_number');
    if (winOpt !== null && (winOpt < parsed.min || winOpt > parsed.max)) {
      return replyV2(
        interaction,
        v2Notice(`${cross}   Secret winning number (**${fmt(winOpt)}**) must fall inside **${fmt(parsed.min)} – ${fmt(parsed.max)}**.`, COLOR_DANGER),
        { ephemeral: true }
      );
    }
    const slowSec = parseSlowmodeSeconds(interaction.options.getString('slowmode'));
    if (slowSec === null) {
      return replyV2(
        interaction,
        v2Notice(`${cross}   Invalid slowmode. Use seconds like \`5\`, \`10s\`, \`1m\`, or \`0\` (max 6h).`, COLOR_DANGER),
        { ephemeral: true }
      );
    }

    return createGuessLobby(interaction, {
      channel: ch,
      min: parsed.min,
      max: parsed.max,
      winningNumber: winOpt,
      prize,
      slowmodeSec: slowSec,
    });
  }
}

async function handleMinigameButton(interaction) {
  if (!interaction.isButton()) return false;
  if (!interaction.customId?.startsWith('mg:')) return false;

  if (interaction.customId.startsWith('mg:dice:')) {
    return handleDiceButton(interaction);
  }
  if (interaction.customId.startsWith('mg:gtn:')) {
    return handleGuessButton(interaction);
  }
  return false;
}

module.exports = {
  handleMinigameSlash,
  handleMinigameButton,
  processGuessNumberMessage,
};
