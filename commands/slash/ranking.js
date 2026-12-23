const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, AttachmentBuilder } = require("discord.js");
const axios = require("../../lib/http.js");
const config = require("../../lib/config.js");

const { API_BASE, CLUB_ID, CLUB_URL } = config;
const ITEMS_PER_PAGE = 10;

const PERIOD_LABELS = {
  "week":     "This Week",
  "month":    "This Month",
  "all-time": "All Time"
};

const RANK_MEDALS = ["🥇", "🥈", "🥉"];

function formatNumber(n) {
  return Number(n).toLocaleString("en-US");
}

function formatHours(minutes) {
  return `${(minutes / 60).toFixed(1)}h`;
}

// La API devuelve { user, value, rank } y el tipo de métrica en `metric` (xp por defecto).
// Se mantiene compatibilidad con el formato viejo (totalXp/totalTime/totalLogs).
function metricInfo(data) {
  const metric = data?.metric || "xp";
  return {
    metric,
    label: metric === "time" ? "tiempo de inmersión" : "puntos de inmersión",
    format(value, entry) {
      const n = Number(value ?? 0) || 0;
      if (metric === "time") return formatHours(n);
      return `${formatNumber(n)} XP`;
    },
    valueOf(entry) {
      return entry?.value ?? entry?.totalXp ?? entry?.totalTime ?? 0;
    }
  };
}

async function fetchRankings(period = "month", page = 1) {
  const offset = (page - 1) * ITEMS_PER_PAGE;
  const { data } = await axios.get(`${API_BASE}/clubs/${CLUB_ID}/rankings`, {
    params: { period, limit: ITEMS_PER_PAGE, offset }
  });
  return data;
}

function buildEmbed({ rankings, period, page, totalPages, totalMembers, requestingUser, metricInfo: info }) {
  const periodLabel = PERIOD_LABELS[period] || "This Month";

  const lines = rankings.map((entry) => {
    const rank = entry.rank;
    const prefix = rank <= 3 ? RANK_MEDALS[rank - 1] : `\`${rank}\``;
    const username = entry.user?.username ?? "Unknown";
    const level = entry.user?.stats?.userLevel ?? "?";
    const points = info.format(info.valueOf(entry), entry);

    return `${prefix}  **${username}**  ·  Lv. ${level}\n` +
           `\u200b \u200b \u200b \u200b${points}  ·  ${info.label}`;
  });

  return new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle(`Rankings — ${periodLabel}`)
    .setDescription(lines.join("\n\n") || "No data for this period.")
    .setFooter({
      text: `Page ${page} of ${totalPages}  ·  ${totalMembers} members  ·  ${CLUB_URL}`,
      iconURL: requestingUser.displayAvatarURL({ dynamic: true })
    })
    .setTimestamp();
}

function buildComponents(period, page, totalPages) {
  const periodRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`ranking_period:${page}`)
      .setPlaceholder("Period")
      .addOptions([
        { label: "This Week",  value: "week",     default: period === "week" },
        { label: "This Month", value: "month",    default: period === "month" },
        { label: "All Time",   value: "all-time", default: period === "all-time" }
      ])
  );

  const rows = [periodRow];

  if (totalPages > 1) {
    rows.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`ranking_page:${period}`)
          .setPlaceholder(`Page ${page} of ${totalPages}`)
          .addOptions(
            Array.from({ length: totalPages }, (_, i) => ({
              label: `Page ${i + 1}`,
              value: String(i + 1),
              default: page === i + 1
            }))
          )
      )
    );
  }

  return rows;
}

async function sendRanking(interaction, period, page) {
  let data;
  try {
    data = await fetchRankings(period, page);
  } catch (err) {
    console.error("Rankings fetch error:", err.response?.status, err.response?.data);
    return interaction.editReply({ content: "Failed to fetch rankings." });
  }

  const rankings = data.rankings ?? [];
  const total = data.pagination?.total ?? rankings.length;
  const totalPages = Math.max(1, Math.ceil(total / ITEMS_PER_PAGE));
  const safePage = Math.min(page, totalPages);

  const info = metricInfo(data);
  const components = buildComponents(period, safePage, totalPages);
  const fallbackEmbed = buildEmbed({ rankings, period, page: safePage, totalPages, totalMembers: total, requestingUser: interaction.user, metricInfo: info });

  let cardApi = null;
  let cardPath = null;
  if (rankings.length > 0) {
    try {
      cardApi = await import("../../lib/hannyCards.js");
      cardPath = await cardApi.generateHannyCard("club_ranking", {
        periodLabel: PERIOD_LABELS[period] || "This Month",
        page: safePage,
        totalPages,
        totalMembers: total,
        entries: rankings.map((entry, index) => ({
          rank: entry.rank ?? ((safePage - 1) * ITEMS_PER_PAGE + index + 1),
          name: entry.user?.username ?? "Unknown",
          level: entry.user?.stats?.userLevel ?? "?",
          xp: info.format(info.valueOf(entry), entry),
          detail: info.label
        }))
      });
    } catch (err) {
      console.warn("[ranking] No pude generar la tarjeta:", err.message);
      cardPath = null;
    }
  }

  if (cardPath) {
    const file = new AttachmentBuilder(cardPath, { name: "club-ranking.png" });
    try {
      return await interaction.editReply({ files: [file], attachments: [], components });
    } finally {
      cardApi?.cleanupHannyCard(cardPath);
    }
  }
  return interaction.editReply({
    embeds: [fallbackEmbed],
    components
  });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("ranking")
    .setDescription("Show club rankings"),

  async execute(interaction) {
    await interaction.deferReply();
    await sendRanking(interaction, "month", 1);
  },

  async handleSelect(interaction) {
    await interaction.deferUpdate();
    const [action, param] = interaction.customId.split(":");
    const selected = interaction.values[0];

    if (action === "ranking_period") {
      await sendRanking(interaction, selected, parseInt(param) || 1);
    } else if (action === "ranking_page") {
      await sendRanking(interaction, param, parseInt(selected) || 1);
    }
  }
};