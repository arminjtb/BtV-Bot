const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
} = require("discord.js");
const axios = require("../../lib/http.js");
const config = require("../../lib/config.js");
const ntToggle = require("../../lib/nihongoTrackerToggle.js");

const { CLUB_URL, API_BASE, CLUB_ID } = config;
const POLL_MS  = 5 * 60 * 1000; // 5 minutos
const VOTING_STATE_ID = "voting-poller";
const VOTING_STATE_KIND = "votingPoller";

// ─── Colores por status ───────────────────────────────────────────────────────
const STATUS_COLORS = {
  setup:        0xF59E0B,
  voting:       0x3B82F6,
  voting_open:  0x3B82F6,
  consumption:  0x10B981,
  finished:     0x6B7280,
};

const STATUS_LABELS = {
  setup:        "⚙️ En configuración",
  voting:       "🗳️ Votación abierta",
  voting_open:  "🗳️ Votación abierta",
  consumption:  "📺 En consumo",
  finished:     "✅ Finalizada",
};

const MEDIA_LABELS = {
  anime:      "🎌 Anime",
  manga:      "📚 Manga",
  reading:    "📖 Reading",
  vn:         "🎮 Visual Novel",
  video_game: "🕹️ Video Game",
  movie:      "🎬 Movie",
  tv_show:    "📺 TV Show",
  audio:      "🎧 Audio",
};

// ─── Helpers ──────────────────────────────────────────────────────────────────
function formatDate(iso) {
  return `<t:${Math.floor(new Date(iso).getTime() / 1000)}:R>`;
}

function buildVotingEmbed(voting) {
  const color  = STATUS_COLORS[voting.status] ?? 0x5865F2;
  const status = STATUS_LABELS[voting.status] ?? voting.status;
  const type   = MEDIA_LABELS[voting.mediaType] ?? voting.mediaType;

  // ── Ordenar candidatos por votos ──────────────────────────────────────────
  const sorted = [...voting.candidates].sort(
    (a, b) => (b.votes?.length ?? 0) - (a.votes?.length ?? 0)
  );

  const totalVotes = sorted.reduce((s, c) => s + (c.votes?.length ?? 0), 0);

  // ── Barra de progreso ─────────────────────────────────────────────────────
  function bar(count) {
    if (totalVotes === 0) return "░░░░░░░░░░ 0%";
    const pct  = count / totalVotes;
    const fill = Math.round(pct * 10);
    return `${"█".repeat(fill)}${"░".repeat(10 - fill)} ${Math.round(pct * 100)}%`;
  }

  const candidateFields = sorted.map((c, i) => {
    const medal = i === 0 && totalVotes > 0 ? "🥇 " : `${i + 1}. `;
    const votes = c.votes?.length ?? 0;
    return {
      name:   `${medal}${c.title}`,
      value:  `${bar(votes)} — **${votes}** voto${votes !== 1 ? "s" : ""}`,
      inline: false,
    };
  });

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`🗳️ ${voting.title}`)
    .setDescription(
      [
        voting.description ? `*${voting.description}*` : null,
        ``,
        `**Tipo:** ${type}`,
        `**Estado:** ${status}`,
        `**Inicio votación:** ${formatDate(voting.votingStartDate)}`,
        `**Cierre votación:** ${formatDate(voting.votingEndDate)}`,
        `**Consumo:** ${formatDate(voting.consumptionStartDate)} → ${formatDate(voting.consumptionEndDate)}`,
        ``,
        `**Total votos: ${totalVotes}**`,
      ]
        .filter(l => l !== null)
        .join("\n")
    )
    .addFields(
      candidateFields.length > 0
        ? candidateFields
        : [{ name: "Sin candidatos aún", value: "—" }]
    )
    .setFooter({ text: `ID: ${voting._id} • Vota en: ${CLUB_URL}` })
    .setTimestamp();

  return embed;
}

function refreshButton() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("voting_refresh")
      .setLabel("🔄 Actualizar")
      .setStyle(ButtonStyle.Secondary)
  );
}

// ─── Fetch votings ────────────────────────────────────────────────────────────
async function fetchVotings() {
  const { data } = await axios.get(`${API_BASE}/clubs/${CLUB_ID}/votings`);
  const list = data?.votings ?? data ?? [];
  return list.filter(v => v.isActive && v.status !== "setup");
}

// ─── Estado persistente ───────────────────────────────────────────────────────
async function loadVotingState(db) {
  if (!db) return null;
  return db.findOne({ _id: VOTING_STATE_ID, kind: VOTING_STATE_KIND });
}

async function saveVotingState(db, channelId, messages) {
  if (!db) return;
  await db.updateOne(
    { _id: VOTING_STATE_ID },
    {
      $set: {
        kind: VOTING_STATE_KIND,
        channelId,
        messages,
        updatedAt: new Date()
      }
    },
    { upsert: true }
  );
}

async function cleanupOldChannel(client, oldState, newChannelId) {
  if (!oldState?.channelId || oldState.channelId === newChannelId) return;
  const oldChannel = await client.channels.fetch(oldState.channelId).catch(() => null);
  if (!oldChannel?.isTextBased()) return;

  for (const messageId of Object.values(oldState.messages || {})) {
    const message = await oldChannel.messages.fetch(messageId).catch(() => null);
    if (message) await message.delete().catch(() => {});
  }
}

// ─── Sync mensajes en el canal ────────────────────────────────────────────────
async function syncMessages(client, channel, votingMessages, state = {}) {
  // NihongoTracker desactivado: el poller sigue vivo pero no llama a la API.
  if (!ntToggle.isEnabled()) return;

  const db = client?.db;
  const messageIds = { ...(state?.messages || {}) };

  let votings;
  try {
    votings = await fetchVotings();
  } catch (err) {
    console.error("[voting] Error fetching:", err.message);
    return;
  }

  const row = refreshButton();

  try {
    for (const voting of votings) {
      const embed = buildVotingEmbed(voting);
      let existing = votingMessages.get(voting._id);

      // Tras un reinicio el Map está vacío: recuperamos el mensaje persistido.
      if (!existing && messageIds[voting._id]) {
        existing = await channel.messages.fetch(messageIds[voting._id]).catch(() => null);
        if (!existing) delete messageIds[voting._id];
        else votingMessages.set(voting._id, existing);
      }

      if (existing) {
        try {
          await existing.edit({ embeds: [embed], components: [row] });
        } catch {
          // Mensaje borrado — lo re-enviamos
          const msg = await channel.send({ embeds: [embed], components: [row] });
          votingMessages.set(voting._id, msg);
          messageIds[voting._id] = msg.id;
        }
      } else {
        const msg = await channel.send({ embeds: [embed], components: [row] });
        votingMessages.set(voting._id, msg);
        messageIds[voting._id] = msg.id;
      }
    }

    // Borra embeds de votaciones que ya no están activas
    for (const [id, msg] of [...votingMessages.entries()]) {
      if (!votings.find(v => v._id === id)) {
        try { await msg.delete(); } catch {}
        votingMessages.delete(id);
        delete messageIds[id];
      }
    }

    for (const id of Object.keys(messageIds)) {
      if (!votings.find(v => v._id === id)) {
        const stale = await channel.messages.fetch(messageIds[id]).catch(() => null);
        if (stale) await stale.delete().catch(() => {});
        delete messageIds[id];
      }
    }
  } finally {
    if (state && typeof state === "object") state.messages = messageIds;
    await saveVotingState(db, channel.id, messageIds).catch(err => {
      console.error("[voting] Error guardando estado:", err.message);
    });
  }
}

// ─── Poller ───────────────────────────────────────────────────────────────────
function startPoller(client, channel, votingMessages, state = {}) {
  if (client.votingPoller?.interval) {
    clearInterval(client.votingPoller.interval);
  }

  const interval = setInterval(() => {
    syncMessages(client, channel, votingMessages, state).catch(err => {
      console.error("[voting] Error en poller:", err.message);
    });
  }, POLL_MS);

  client.votingPoller = { channelId: channel.id, votingMessages, state, interval };
}

async function resumePoller(client) {
  const db = client?.db;
  if (!db) return false;
  if (client.votingPoller?.interval) return true;

  const state = await loadVotingState(db);
  if (!state?.channelId) return false;

  const channel = await client.channels.fetch(state.channelId).catch(() => null);
  if (!channel?.isTextBased()) {
    console.warn(`[voting] Canal ${state.channelId} no disponible; no se reanuda el poller.`);
    return false;
  }

  const votingMessages = new Map();
  startPoller(client, channel, votingMessages, state);
  await syncMessages(client, channel, votingMessages, state).catch(err => {
    console.error("[voting] Error al reanudar poller:", err.message);
  });
  console.log(`[voting] Poller reanudado en canal ${channel.id}`);
  return true;
}

async function cleanupPoller(client) {
  if (client.votingPoller?.interval) {
    clearInterval(client.votingPoller.interval);
  }
  client.votingPoller = null;
}

// ─── Slash Command ────────────────────────────────────────────────────────────
module.exports = {
  data: new SlashCommandBuilder()
    .setName("voting")
    .setDescription("Muestra y mantiene actualizadas las votaciones activas del club")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction) {
    await interaction.deferReply({ flags: 64 });

    const client = interaction.client;
    const channel = interaction.channel;
    const oldState = await loadVotingState(client.db);
    if (oldState?.channelId && oldState.channelId !== channel.id) {
      await cleanupOldChannel(client, oldState, channel.id);
    }

    const state = {
      channelId: channel.id,
      messages: oldState?.channelId === channel.id ? { ...(oldState.messages || {}) } : {}
    };
    const votingMessages = new Map(); // votingId → Message

    await syncMessages(client, channel, votingMessages, state);
    startPoller(client, channel, votingMessages, state);

    return interaction.editReply({
      content: `✅ Votaciones publicadas en ${channel}. Se actualizarán automáticamente cada 5 minutos.`,
    });
  },

  async handleRefresh(interaction) {
    await interaction.deferUpdate();

    const client = interaction.client;
    const poller = client.votingPoller;
    if (!poller) {
      await resumePoller(client);
      return;
    }

    const channel = await client.channels.fetch(poller.channelId).catch(() => null);
    if (!channel?.isTextBased()) return;
    await syncMessages(client, channel, poller.votingMessages, poller.state);
  },

  resumePoller,
  cleanupPoller,
  loadVotingState,
  saveVotingState
};