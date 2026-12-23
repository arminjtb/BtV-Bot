import { SlashCommandBuilder, PermissionFlagsBits } from "discord.js";
import { isBotAdmin } from "../../lib/adminAuth.js";
import config from "../../lib/config.js";
import { forceQuizPromise } from "../../lib/quizPromiseFlow.js";
import { generateNoQuizImage, cleanupTempImage } from "../../events/imageGenerator.js";

export default {
  data: new SlashCommandBuilder()
    .setName("suspender")
    .setDescription("Deja a un miembro fuera del club y lo obliga a volver a pasar el quiz de Hanny")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addUserOption(o =>
      o.setName("miembro")
        .setDescription("Miembro que deberá volver a aprobar el quiz de Hanny")
        .setRequired(true)
    )
    .addStringOption(o =>
      o.setName("motivo")
        .setDescription("Motivo opcional de la suspensión")
        .setRequired(false)
        .setMaxLength(200)
    ),

  async execute(interaction) {
    if (!isBotAdmin(interaction)) {
      return interaction.reply({ content: "No tienes permiso para usar este comando.", flags: 64 });
    }
    if (!interaction.guild) {
      return interaction.reply({ content: "Este comando solo funciona dentro del servidor.", flags: 64 });
    }

    const targetUser = interaction.options.getUser("miembro", true);
    const reason = interaction.options.getString("motivo")?.trim() || null;

    await interaction.deferReply();

    let imagePath = null;
    try {
      const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      if (!member) {
        return interaction.editReply({ content: "No pude encontrar a ese miembro en el servidor." });
      }

      const result = await forceQuizPromise({
        member,
        guild: interaction.guild,
        db: interaction.client?.db,
        adminId: interaction.user.id,
        channelId: interaction.channelId,
        reason
      });

      const isOwner = String(targetUser.id) === String(config.UMARU.ownerId);
      const userName = isOwner
        ? "お兄ちゃん"
        : (member.displayName || member.user?.username || targetUser.username || "Alguien");

      const lines = [
        `📝 **¡SIN QUIZ!** ${userName} ha sido dejado fuera del club y deberá volver a aprobar el quiz de **${result.accessRole.name}** para redimirse.`
      ];
      if (reason) lines.push(`-# Motivo: ${reason}`);
      if (result.promiseRoleId) {
        lines.push(`-# Acceso provisional con **${result.accessRole.name}** y el rol **FE@ SIN QUIZ**. Umaru le recordará el quiz a los 50, 100 y 150 mensajes (y luego cada 150).`);
      } else {
        lines.push(`-# ⚠️ No pude ponerle el rol feo (permisos del bot), pero la promesa quedó guardada y Umaru le recordará el quiz.`);
      }
      if (result.warnings.length > 0) {
        lines.push(`-# ⚠️ ${result.warnings.length} problema(s) de permisos: ${result.warnings.join(" · ")}`);
      }

      try {
        imagePath = await generateNoQuizImage({
          avatarUrl: targetUser.displayAvatarURL?.({ extension: "png", size: 256 }),
          roleName: result.accessRole.name,
          username: userName
        });
      } catch (err) {
        console.warn("[suspender] No pude generar la imagen de no quiz:", err.message);
        imagePath = null;
      }

      const payload = {
        content: lines.join("\n"),
        allowedMentions: { parse: [], users: isOwner ? [] : [String(targetUser.id)] }
      };
      if (imagePath) payload.files = [imagePath];

      await interaction.editReply(payload);
    } catch (err) {
      console.error("[suspender] Error:", err);
      await interaction.editReply({ content: `❌ ${err.message || "No pude suspender al miembro."}` });
    } finally {
      if (imagePath) cleanupTempImage(imagePath);
    }
  }
};
