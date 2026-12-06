'use strict';

const crypto = require('node:crypto');
const DB = require('../../db');
const { COLOR_SUCCESS, COLOR_WARNING, COLOR_DANGER } = require('../constants');
const {
  fmt, getEmoji, getStyleEmoji, getEmbedColor, parseEmojiObject,
  spacedTitle, spacedSubtitle, loopDivider, hasCommandAccess, isOwnerOrAdmin,
} = require('../utils');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  v2Panel, v2Notice, v2Payload, sendV2, replyV2,
} = require('../v2');

const DICE_COOLDOWN_MS = 5_000;
const TIMER_REFRESH_MS = 5_000;

// In-memory state per channel
const activeDiceGames = new Map();   // channelId -> game
const activeGuessGames = new Map();  // channelId -> game
const pendingGuessForms = new Map(); // token -> config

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
  const cr = getStyleEmoji(cfg, 'crown', 'softBunnyHeart');

  const elapsedMs = (game.ended ? game.endedAt : Date.now()) - game.startedAt;
  const clockStr = formatClock(elapsedMs);
  const startUnix = Math.floor(game.startedAt / 1000);

  let statusLine;
  if (game.winnerId) {
    statusLine = `${gw}   **Winner** ⋮ <@${game.winnerId}> *(Final Time: **${formatElapsedDetailed(elapsedMs)}**)*`;
  } else if (game.cancelled) {
    statusLine = `${getEmoji(cfg, 'cross')}   **Stopped** *(Ran for **${formatElapsedDetailed(elapsedMs)}**)*`;
  } else {
    statusLine = `${st}   **Timer** ⋮ \`${clockStr}\` *(started <t:${startUnix}:R>)*`;
  }

  const body =
    `${gw}   **Prize** ⋮ **${game.prize}**\n` +
    `${sp}   **Number Range** ⋮ **${fmt(game.min)} – ${fmt(game.max)}**\n` +
    `${cr}   **Winning Number** ⋮ **${fmt(game.winningNumber)}**\n` +
    `${statusLine}\n` +
    `${sp}   **Total Rolls** ⋮ **${fmt(game.totalRolls)}**\n\n` +
    `${loopDivider(cfg)}`;

  const rollBtn = new ButtonBuilder()
    .setCustomId(`mg:dice:roll:${game.channelId}:${game.id}`)
    .setLabel(game.winnerId ? 'Game Won' : game.cancelled ? 'Game Stopped' : 'Roll the Dice')
    .setStyle(game.winnerId ? ButtonStyle.Success : game.cancelled ? ButtonStyle.Secondary : ButtonStyle.Primary)
    .setDisabled(Boolean(game.ended));

  const btnEmoji = parseEmojiObject(mg);
  if (btnEmoji) {
    try { rollBtn.setEmoji(btnEmoji); } catch (_) {}
  }

  const accent = game.winnerId ? COLOR_SUCCESS : game.cancelled ? COLOR_DANGER : getEmbedColor(cfg);

  return v2Panel({
    title: spacedTitle(cfg, 'Roll the Dice', 'minigame'),
    subtitle: spacedSubtitle(cfg, game.ended ? 'Game Finished' : 'Tap below every 5s to hit the winning number'),
    body,
    footer: game.ended
      ? `Game #${game.id} • Final duration: ${formatElapsedDetailed(elapsedMs)}`
      : '5.0s cooldown per player • Rolling 1 off alerts the chat',
    innerRows: [new ActionRowBuilder().addComponents(rollBtn)],
    accentColor: accent,
  });
}

function startDiceTimerInterval(client, game) {
  if (game.timerInterval) clearInterval(game.timerInterval);
  game.timerInterval = setInterval(async () => {
    if (game.ended) {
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

async function startDiceGame(interaction, { channel, min, max, winningNumber, prize }) {
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'vouched');

  if (activeDiceGames.has(channel.id)) {
    return replyV2(
      interaction,
      v2Notice(`${cross}   A Roll the Dice game is already running in <#${channel.id}>. Stop it first with \`/minigame dice stop\`.`, COLOR_DANGER),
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
    startedAt: Date.now(),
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
      v2Notice(`${cross}   Failed to post the Roll the Dice board in <#${channel.id}> (check bot permissions).`, COLOR_DANGER),
      { ephemeral: true }
    );
  }

  game.messageId = sent.id;
  startDiceTimerInterval(interaction.client, game);

  return replyV2(
    interaction,
    v2Notice(
      `${check}   Started **Roll the Dice** in <#${channel.id}>!\n` +
      `• **Range** ⋮ **${fmt(min)} – ${fmt(max)}** · **Winning Number** ⋮ **${fmt(targetNum)}** · **Prize** ⋮ **${prize}**`,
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

  return replyV2(interaction, v2Notice(`${check}   Stopped Roll the Dice in <#${channel.id}>.`, COLOR_SUCCESS), { ephemeral: true });
}

async function handleDiceRollButton(interaction) {
  const parts = interaction.customId.split(':');
  // mg:dice:roll:channelId:gameId
  const channelId = parts[3];
  const gameId = parts[4];
  const game = activeDiceGames.get(channelId);
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const gw = getEmoji(cfg, 'giveaway');
  const tk = getEmoji(cfg, 'ticket');
  const mg = getEmoji(cfg, 'minigame');
  const warn = getEmoji(cfg, 'warn');
  const closeIcon = getStyleEmoji(cfg, 'distorted', 'softBunnyShy');

  if (!game || game.id !== gameId || game.ended) {
    return replyV2(interaction, v2Notice(`${cross}   This Roll the Dice game has already ended.`, COLOR_DANGER), { ephemeral: true });
  }

  const now = Date.now();
  const lastRoll = game.cooldowns.get(interaction.user.id) || 0;
  const remainingMs = (lastRoll + DICE_COOLDOWN_MS) - now;
  if (remainingMs > 0) {
    const secLeft = (remainingMs / 1000).toFixed(1);
    const readyUnix = Math.ceil((lastRoll + DICE_COOLDOWN_MS) / 1000);
    return replyV2(
      interaction,
      v2Notice(
        `${warn}   **Too early!** You must wait **${secLeft}s** before rolling again *(next roll at <t:${readyUnix}:T>)*.`,
        COLOR_WARNING
      ),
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
            `${tk}   **Prize** ⋮ **${game.prize}**\n` +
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
      `${mg}   You rolled **${fmt(rolled)}** *(need **${fmt(game.winningNumber)}**)* — next roll available in **5.0s**.`,
      getEmbedColor(cfg)
    ),
    { ephemeral: true }
  );

  // Close roll alert (within ±1 of winning number) — public, non-dismissable message in channel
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

// ── Guess the Number (Unlock-on-Start, Lock-on-Win) ─────────────

function buildGuessPublicComponents(game) {
  const cfg = DB.getConfig(game.guildId);
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const st = getStyleEmoji(cfg, 'starOut', 'softStarGlow');
  const gw = getEmoji(cfg, 'giveaway');
  const lock = getEmoji(cfg, 'lock');
  const unlock = getEmoji(cfg, 'unlock');

  const elapsedMs = (game.ended ? game.endedAt : Date.now()) - game.startedAt;
  const clockStr = formatClock(elapsedMs);
  const startUnix = Math.floor(game.startedAt / 1000);

  let statusLine;
  if (game.winnerId) {
    statusLine = `${gw}   **Winner** ⋮ <@${game.winnerId}> · **Number** ⋮ **${fmt(game.winningNumber)}** *(in ${formatElapsedDetailed(elapsedMs)})*`;
  } else if (game.cancelled) {
    statusLine = `${getEmoji(cfg, 'cross')}   **Stopped by Staff** *(Ran for ${formatElapsedDetailed(elapsedMs)})*`;
  } else {
    statusLine = `${st}   **Timer** ⋮ \`${clockStr}\` *(started <t:${startUnix}:R>)*`;
  }

  const slowText = game.slowmodeSec > 0 ? `${game.slowmodeSec}s` : 'Off';

  return v2Panel({
    title: spacedTitle(cfg, 'Guess the Number', 'minigame'),
    subtitle: spacedSubtitle(
      cfg,
      game.ended
        ? `${lock} Channel Locked`
        : `${unlock} Channel Unlocked — Type your guesses below`
    ),
    body:
      `${gw}   **Prize** ⋮ **${game.prize}**\n` +
      `${sp}   **Number Range** ⋮ **${fmt(game.min)} – ${fmt(game.max)}**\n` +
      `${sp}   **Slowmode** ⋮ **${slowText}**\n` +
      `${statusLine}\n` +
      `${sp}   **Guesses So Far** ⋮ **${fmt(game.totalGuesses)}**\n\n` +
      `${loopDivider(cfg)}`,
    footer: game.ended
      ? `Guess the Number • ${interactionFooter(game.guildId)}`
      : 'First exact number wins and automatically locks the channel',
    accentColor: game.winnerId ? COLOR_SUCCESS : game.cancelled ? COLOR_DANGER : getEmbedColor(cfg),
  });
}

function interactionFooter(guildId) {
  const cfg = DB.getConfig(guildId);
  return cfg?.embed_style === 'softwhite' ? 'Dike Soft White' : 'Dike';
}

function startGuessTimerInterval(client, game) {
  if (game.timerInterval) clearInterval(game.timerInterval);
  game.timerInterval = setInterval(async () => {
    if (game.ended) {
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

async function promptGuessGameSetup(interaction, { channel, min, max, winningNumber, prize, slowmodeSec }) {
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const sp = getStyleEmoji(cfg, 'sparkle', 'softFlare');
  const gw = getEmoji(cfg, 'giveaway');
  const lock = getEmoji(cfg, 'lock');

  if (activeGuessGames.has(channel.id)) {
    return replyV2(
      interaction,
      v2Notice(`${cross}   A Guess the Number game is already running in <#${channel.id}>. Stop it first with \`/minigame guess stop\`.`, COLOR_DANGER),
      { ephemeral: true }
    );
  }

  const secretNumber = winningNumber !== null && winningNumber !== undefined
    ? winningNumber
    : randomIntInclusive(min, max);

  const token = crypto.randomBytes(6).toString('hex');
  pendingGuessForms.set(token, {
    guildId: interaction.guild.id,
    channelId: channel.id,
    starterId: interaction.user.id,
    min,
    max,
    winningNumber: secretNumber,
    prize,
    slowmodeSec,
    expiresAt: Date.now() + 10 * 60 * 1000,
  });

  // Prune expired pending forms
  for (const [k, v] of pendingGuessForms) {
    if (v.expiresAt <= Date.now()) pendingGuessForms.delete(k);
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`mg:gtn:start:${token}`)
      .setLabel('Start Game & Unlock Channel')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`mg:gtn:cancel:${token}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );

  return replyV2(
    interaction,
    v2Panel({
      title: spacedTitle(cfg, 'Guess the Number Setup', 'minigame'),
      subtitle: spacedSubtitle(cfg, 'Only you can see the secret winning number'),
      body:
        `${sp}   **Channel** ⋮ <#${channel.id}>\n` +
        `${gw}   **Prize** ⋮ **${prize}**\n` +
        `${sp}   **Range** ⋮ **${fmt(min)} – ${fmt(max)}**\n` +
        `${lock}   **Secret Winning Number** ⋮ ||**${fmt(secretNumber)}**||\n` +
        `${sp}   **Slowmode** ⋮ **${slowmodeSec > 0 ? `${slowmodeSec}s` : 'Off'}**\n\n` +
        `Press **Start Game & Unlock Channel** when ready.`,
      innerRows: [row],
      accentColor: getEmbedColor(cfg),
    }),
    { ephemeral: true, allowedMentions: { parse: [] }, guildId: interaction.guild.id }
  );
}

async function handleGuessSetupButton(interaction) {
  const parts = interaction.customId.split(':');
  // mg:gtn:start|cancel:token
  const action = parts[2];
  const token = parts[3];
  const meta = pendingGuessForms.get(token);
  const cfg = DB.getConfig(interaction.guild.id);
  const cross = getEmoji(cfg, 'cross');
  const check = getEmoji(cfg, 'vouched');

  if (!meta || meta.expiresAt <= Date.now()) {
    pendingGuessForms.delete(token);
    return replyV2(interaction, v2Notice(`${cross}   This setup preview expired. Run \`/minigame guess start\` again.`, COLOR_DANGER), { ephemeral: true });
  }

  if (interaction.user.id !== meta.starterId && !isOwnerOrAdmin(interaction.member)) {
    return replyV2(interaction, v2Notice(`${cross}   Only <@${meta.starterId}> can start or cancel this setup.`, COLOR_DANGER), { ephemeral: true });
  }

  pendingGuessForms.delete(token);

  if (action === 'cancel') {
    await interaction.update(v2Payload(v2Notice(`${cross}   Guess the Number setup cancelled.`, COLOR_DANGER), { guildId: meta.guildId })).catch(() => {});
    return true;
  }

  if (activeGuessGames.has(meta.channelId)) {
    await interaction.update(v2Payload(v2Notice(`${cross}   A Guess the Number game is already active in <#${meta.channelId}>.`, COLOR_DANGER), { guildId: meta.guildId })).catch(() => {});
    return true;
  }

  const guild = interaction.guild;
  const ch = guild.channels.cache.get(meta.channelId)
    || await guild.channels.fetch(meta.channelId).catch(() => null);
  if (!ch?.isTextBased?.()) {
    await interaction.update(v2Payload(v2Notice(`${cross}   Target channel is no longer accessible.`, COLOR_DANGER), { guildId: meta.guildId })).catch(() => {});
    return true;
  }

  await interaction.deferUpdate();

  const prevSlowmode = ch.rateLimitPerUser || 0;
  try {
    await ch.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: true }, { reason: 'Guess the Number started' });
    if (meta.slowmodeSec !== prevSlowmode && typeof ch.setRateLimitPerUser === 'function') {
      await ch.setRateLimitPerUser(meta.slowmodeSec, 'Guess the Number slowmode').catch(() => {});
    }
  } catch (err) {
    await interaction.editReply(v2Payload(v2Notice(`${cross}   Could not unlock <#${ch.id}> or set slowmode: ${err.message}`, COLOR_DANGER), { guildId: meta.guildId })).catch(() => {});
    return true;
  }

  const game = {
    id: crypto.randomBytes(4).toString('hex'),
    guildId: meta.guildId,
    channelId: ch.id,
    messageId: null,
    starterId: meta.starterId,
    min: meta.min,
    max: meta.max,
    winningNumber: meta.winningNumber,
    prize: meta.prize,
    slowmodeSec: meta.slowmodeSec,
    prevSlowmode,
    startedAt: Date.now(),
    endedAt: null,
    totalGuesses: 0,
    winnerId: null,
    cancelled: false,
    ended: false,
    timerInterval: null,
  };

  activeGuessGames.set(ch.id, game);

  const sent = await sendV2(ch, buildGuessPublicComponents(game), {
    allowedMentions: { parse: [] },
    guildId: game.guildId,
  });

  if (!sent) {
    activeGuessGames.delete(ch.id);
    await ch.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false }, { reason: 'Guess the Number failed to start' }).catch(() => {});
    await interaction.editReply(v2Payload(v2Notice(`${cross}   Failed to post the Guess the Number panel in <#${ch.id}>.`, COLOR_DANGER), { guildId: meta.guildId })).catch(() => {});
    return true;
  }

  game.messageId = sent.id;
  startGuessTimerInterval(interaction.client, game);

  await interaction.editReply(v2Payload(v2Notice(
    `${check}   **Guess the Number** is live in <#${ch.id}>! Channel unlocked · Secret number: **${fmt(game.winningNumber)}**`,
    COLOR_SUCCESS
  ), { guildId: meta.guildId })).catch(() => {});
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

  game.ended = true;
  game.cancelled = true;
  game.endedAt = Date.now();
  if (game.timerInterval) {
    clearInterval(game.timerInterval);
    game.timerInterval = null;
  }
  activeGuessGames.delete(channel.id);

  await channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { SendMessages: false }, { reason: 'Guess the Number stopped' }).catch(() => {});
  if (typeof channel.setRateLimitPerUser === 'function' && (channel.rateLimitPerUser || 0) !== (game.prevSlowmode || 0)) {
    await channel.setRateLimitPerUser(game.prevSlowmode || 0, 'Restore slowmode after Guess the Number').catch(() => {});
  }

  if (game.messageId) {
    const msg = channel.messages.cache.get(game.messageId)
      || await channel.messages.fetch(game.messageId).catch(() => null);
    if (msg) {
      await msg.edit(v2Payload(buildGuessPublicComponents(game), { allowedMentions: { parse: [] }, guildId: game.guildId })).catch(() => {});
    }
  }

  return replyV2(interaction, v2Notice(`${check}   Stopped Guess the Number and locked <#${channel.id}>.`, COLOR_SUCCESS), { ephemeral: true });
}

async function processGuessNumberMessage(message) {
  if (!message?.guild || message.system || message.author?.bot || !message.channel?.id) return false;
  const game = activeGuessGames.get(message.channel.id);
  if (!game || game.ended) return false;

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
  const tk = getEmoji(cfg, 'ticket');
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

  // Plain-text congratulations message (not in an embed!) as requested
  await message.channel.send({
    content: `${gw} Congratulations <@${message.author.id}>! You guessed the winning number **${fmt(game.winningNumber)}** and won **${game.prize}**! ${tk}`,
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

    return startDiceGame(interaction, {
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

    return promptGuessGameSetup(interaction, {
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

  if (interaction.customId.startsWith('mg:dice:roll:')) {
    return handleDiceRollButton(interaction);
  }
  if (interaction.customId.startsWith('mg:gtn:')) {
    return handleGuessSetupButton(interaction);
  }
  return false;
}

module.exports = {
  handleMinigameSlash,
  handleMinigameButton,
  processGuessNumberMessage,
};
