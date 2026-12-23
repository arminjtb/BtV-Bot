import { SlashCommandBuilder, AttachmentBuilder, EmbedBuilder } from "discord.js";
import config from "../../lib/config.js";
import umaru from "../../lib/umaru.js";
import duel from "../../lib/duel.js";
import birthdays from "../../lib/birthdays.js";
import { LEVEL_CONFIG } from "../../lib/quizLevels.js";
import { accentForLevel, accentColorInt } from "../../lib/duelCard.js";
import { generateProfileCard, cleanupProfileCard } from "../../lib/profileCard.js";

function formatJoined(member) {
  if (!member?.joinedAt) return "—";
  try {
    return new Intl.DateTimeFormat("es-MX", {
      dateStyle: "long",
      timeZone: config.TIME_ZONES.mexico
    }).format(new Date(member.joinedAt));
  } catch {
    return new Date(member.joinedAt).toISOString().slice(0, 10);
  }
}

export async function buildProfileData({ db, guild, user, member }) {
  const userId = String(user.id);
  const isOwner = userId === String(config.UMARU.ownerId);
  const level = umaru.getHannyLevel(member);
  const roleName = level > 0 ? (LEVEL_CONFIG[`btv${level}`]?.label || umaru.HANNY_ROLES.find(r => r.level === level)?.name || "見習い") : "見習い";
  const nextRole = level >= 9 ? null : (LEVEL_CONFIG[`btv${level + 1}`]?.label || umaru.HANNY_ROLES.find(r => r.level === level + 1)?.name || "");
  const displayName = isOwner ? "お兄ちゃん" : (member?.displayName || user.globalName || user.username || `Usuario ${userId.slice(-4)}`);

  const elo = db ? await duel.getElo(db, userId).catch(() => duel.defaultElo(userId)) : duel.defaultElo(userId);
  let rank = null;
  let totalPlayers = 0;
  if (db) {
    const all = await duel.getRanking(db, 1000).catch(() => []);
    const index = all.findIndex(doc => String(doc.discordId) === userId);
    rank = index >= 0 ? index + 1 : null;
    totalPlayers = all.length;
  }

  let birthdayText = "Sin registrar";
  if (db) {
    const bday = await birthdays.getBirthday(db, userId).catch(() => null);
    if (bday?.declined) birthdayText = "No quiere recordatorios";
    else if (bday?.day && bday?.month) birthdayText = birthdays.formatBirthday(bday);
  }

  const theme = accentForLevel(level);
  const data = {
    username: displayName,
    avatarUrl: user.displayAvatarURL?.({ extension: "png", size: 256 }) || null,
    roleName,
    level,
    nextRoleName: nextRole || "",
    accent: theme.accent,
    accent2: theme.accent2,
    rating: Number(elo.rating) || 1000,
    peak: Number(elo.peak) || Number(elo.rating) || 1000,
    rank,
    totalPlayers,
    games: Number(elo.games) || 0,
    wins: Number(elo.wins) || 0,
    losses: Number(elo.losses) || 0,
    draws: Number(elo.draws) || 0,
    streak: Number(elo.streak) || 0,
    bestStreak: Number(elo.bestStreak) || 0,
    birthdayText,
    joinedText: formatJoined(member)
  };
  return data;
}

export default {
  data: new SlashCommandBuilder()
    .setName("perfil")
    .setDescription("Muestra tu tarjeta de perfil Hanny (o la de otro miembro)")
    .addUserOption(opt =>
      opt
        .setName("miembro")
        .setDescription("Miembro cuyo perfil quieres ver")
        .setRequired(false)
    ),

  async execute(interaction) {
    if (!interaction.guild) {
      return interaction.reply({ content: "El perfil solo funciona dentro del servidor.", flags: 64 });
    }
    await interaction.deferReply();
    const targetUser = interaction.options.getUser("miembro") || interaction.user;
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!member) {
      return interaction.editReply({ content: "No pude encontrar a ese miembro en el servidor." });
    }

    const data = await buildProfileData({
      db: interaction.client?.db || null,
      guild: interaction.guild,
      user: targetUser,
      member
    });

    let cardPath = null;
    try {
      cardPath = await generateProfileCard(data);
      const file = new AttachmentBuilder(cardPath, { name: "perfil-hanny.png" });
      await interaction.editReply({ files: [file] });
      return;
    } catch (err) {
      console.warn("[perfil] No pude generar la tarjeta:", err?.message || err);
    } finally {
      cleanupProfileCard(cardPath);
    }

    // Fallback en texto si falla la imagen
    const embed = new EmbedBuilder()
      .setColor(accentColorInt(data.level))
      .setTitle(`🎴 Perfil Hanny · ${data.roleName}`)
      .setDescription(
        `**${data.username}** · Nivel Hanny **${data.level}/9**` +
        (data.level >= 9 ? " · ¡Nivel máximo!" : ` · Siguiente: **${data.nextRoleName || "—"}**`) + "\n" +
        `Elo **${data.rating}**${data.rank ? ` · Puesto **#${data.rank}** de ${data.totalPlayers}` : ""}\n` +
        `${data.games} partidas (${data.wins}V ${data.losses}D ${data.draws}E) · racha ${data.streak}` +
        ` · cumpleaños: ${data.birthdayText} · miembro desde ${data.joinedText}`
      );
    return interaction.editReply({ embeds: [embed] });
  }
};
