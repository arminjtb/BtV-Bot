import { SlashCommandBuilder, AttachmentBuilder, EmbedBuilder } from "discord.js";
import umaru from "../../lib/umaru.js";
import duel from "../../lib/duel.js";
import { accentColorInt } from "../../lib/duelCard.js";
import { buildProfileData } from "./perfil.js";
import { buildCompareData, getCompletedMatchesBetween } from "../../lib/compare.js";
import { generateCompareCard, cleanupCompareCard } from "../../lib/compareCard.js";

function ephemeral(content) {
  return { content, flags: 64 };
}

function fallbackEmbed(data) {
  const { a, b, h2h } = data;
  const rankedLine = h2h.ranked?.total > 0
    ? `\nRanked: **${h2h.ranked.winsA}–${h2h.ranked.winsB}**${h2h.ranked.draws ? ` (${h2h.ranked.draws} emp.)` : ""}`
    : "";
  const casualLine = h2h.casual?.total > 0
    ? `\nCasual: **${h2h.casual.winsA}–${h2h.casual.winsB}**${h2h.casual.draws ? ` (${h2h.casual.draws} emp.)` : ""}`
    : "";
  const h2hLine = h2h.total > 0
    ? `**Cara a cara:** ${a.username} **${h2h.winsA}** — **${h2h.winsB}** ${b.username} (${h2h.total} duelo${h2h.total === 1 ? "" : "s"}${h2h.draws ? `, ${h2h.draws} empate${h2h.draws === 1 ? "" : "s"}` : ""})${rankedLine}${casualLine}`
    : "**Cara a cara:** todavía no se han enfrentado.";
  const sideLines = (p) => {
    const rank = p.rank ? `#${p.rank} de ${p.totalPlayers}` : "sin ranked";
    const rate = p.games > 0 ? `${Math.round((p.wins / p.games) * 100)}%` : "—";
    return `**${p.username}** · ${p.roleName} · Elo **${p.rating}** (pico ${p.peak}) · ${rank}\n` +
      `Récord ranked: ${p.wins}V ${p.losses}D ${p.draws}E · winrate ${rate} · racha ${p.streak > 0 ? `+${p.streak}` : p.streak}`;
  };
  const recentLines = (h2h.recent || []).map(item => {
    const winner = item.winner === "draw"
      ? "empate"
      : `${item.winner === "a" ? a.username : b.username} ganó`;
    return `• ${item.dateText} · ${item.mode === "ranked" ? "Ranked" : "Casual"} · ${String(item.deck || "").toUpperCase()} · **${item.scoreA}–${item.scoreB}** (${winner})`;
  });
  const embed = new EmbedBuilder()
    .setColor(accentColorInt(a.level))
    .setTitle(`⚔️ ${a.username} vs ${b.username}`)
    .setDescription(`${h2hLine}\n\n${sideLines(a)}\n\n${sideLines(b)}` +
      (recentLines.length ? `\n\n**Últimos enfrentamientos**\n${recentLines.join("\n")}` : ""));
  return embed;
}

export default {
  data: new SlashCommandBuilder()
    .setName("comparar")
    .setDescription("Compara cara a cara a dos miembros: Elo, récords y enfrentamientos directos")
    .addUserOption(opt =>
      opt
        .setName("miembro")
        .setDescription("Primer miembro a comparar")
        .setRequired(true)
    )
    .addUserOption(opt =>
      opt
        .setName("rival")
        .setDescription("Segundo miembro a comparar")
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!interaction.guild) {
      return interaction.reply(ephemeral("La comparación solo funciona dentro del servidor."));
    }
    const userA = interaction.options.getUser("miembro");
    const userB = interaction.options.getUser("rival");
    if (String(userA.id) === String(userB.id)) {
      return interaction.reply(ephemeral("Elige a dos miembros distintos para comparar."));
    }

    await interaction.deferReply();

    const guild = interaction.guild;
    const [memberA, memberB] = await Promise.all([
      guild.members.fetch(userA.id).catch(() => null),
      guild.members.fetch(userB.id).catch(() => null)
    ]);
    if (!memberA || !memberB) {
      return interaction.editReply({ content: "No pude encontrar a uno de los dos miembros en el servidor." });
    }

    const db = interaction.client?.db || null;
    const [profileA, profileB] = await Promise.all([
      buildProfileData({ db, guild, user: userA, member: memberA }),
      buildProfileData({ db, guild, user: userB, member: memberB })
    ]);
    const matches = await getCompletedMatchesBetween(db, userA.id, userB.id).catch(err => {
      console.warn("[comparar] No pude leer los duelos:", err?.message || err);
      return [];
    });

    const data = buildCompareData({
      a: { ...profileA, id: String(userA.id) },
      b: { ...profileB, id: String(userB.id) },
      matches
    });

    let cardPath = null;
    try {
      cardPath = await generateCompareCard(data);
      const file = new AttachmentBuilder(cardPath, { name: "comparar.png" });
      await interaction.editReply({ files: [file] });
      return;
    } catch (err) {
      console.warn("[comparar] No pude generar la tarjeta:", err?.message || err);
    } finally {
      cleanupCompareCard(cardPath);
    }

    return interaction.editReply({ embeds: [fallbackEmbed(data)] });
  }
};
