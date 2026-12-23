import { SlashCommandBuilder, AttachmentBuilder, EmbedBuilder } from "discord.js";
import config from "../../lib/config.js";
import achievements from "../../lib/achievements.js";
import { generateLogrosCard, cleanupAchievementCard } from "../../lib/achievementCard.js";

const TIER_ICON = { bronze: "🥉", silver: "🥈", gold: "🥇" };

function fallbackText(payload) {
  const lines = payload.categories.map(cat => {
    const unlocked = cat.tiers.filter(t => t.unlocked);
    const top = unlocked.length > 0 ? unlocked[unlocked.length - 1] : null;
    const icon = top ? (TIER_ICON[top.tier] || "🏅") : "▫️";
    const rankText = top ? ` (${top.tier === "gold" ? "Oro" : top.tier === "silver" ? "Plata" : "Bronce"})` : " (vacío)";
    return `**${cat.category}** · ${cat.jp} (${cat.es}) — ${icon}${rankText}\n${cat.progressText}`;
  });
  return lines.join("\n");
}

export default {
  data: new SlashCommandBuilder()
    .setName("logros")
    .setDescription("Muestra las medallas de logros Hanny y tu progreso")
    .addUserOption(opt =>
      opt
        .setName("miembro")
        .setDescription("Miembro cuyos logros quieres ver")
        .setRequired(false)
    ),

  async execute(interaction) {
    if (!interaction.guild) {
      return interaction.reply({ content: "Los logros solo funcionan dentro del servidor.", flags: 64 });
    }
    await interaction.deferReply();
    const targetUser = interaction.options.getUser("miembro") || interaction.user;
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!member) {
      return interaction.editReply({ content: "No pude encontrar a ese miembro en el servidor." });
    }

    const db = interaction.client?.db || null;
    const doc = await achievements.getAchievementDoc(db, targetUser.id);
    const isOwner = String(targetUser.id) === String(config.UMARU.ownerId);
    const username = isOwner
      ? "お兄ちゃん"
      : (member.displayName || targetUser.globalName || targetUser.username || `Usuario ${String(targetUser.id).slice(-4)}`);
    const payload = achievements.buildLogrosCardData({ doc, username });

    let cardPath = null;
    try {
      cardPath = await generateLogrosCard(payload);
      const file = new AttachmentBuilder(cardPath, { name: "logros-hanny.png" });
      await interaction.editReply({ files: [file] });
      return;
    } catch (err) {
      console.warn("[logros] No pude generar la tarjeta:", err?.message || err);
    } finally {
      cleanupAchievementCard(cardPath);
    }

    const embed = new EmbedBuilder()
      .setColor(0xC99A2E)
      .setTitle("🏅 Logros Hanny")
      .setDescription(
        `**${username}** · **${payload.unlockedCount}/${payload.total}** medallas\n\n` +
        fallbackText(payload)
      )
      .setFooter({ text: "BTV · Logros · inmersión · quizzes · duelos" });
    await interaction.editReply({ embeds: [embed] });
  }
};
