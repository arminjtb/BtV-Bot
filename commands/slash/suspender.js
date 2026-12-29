import { SlashCommandBuilder, PermissionFlagsBits } from "discord.js";
import { isBotAdmin } from "../../lib/adminAuth.js";
import config from "../../lib/config.js";
import quizPromise from "../../lib/quizPromise.js";
import { forceQuizPromise, buildSuspendedPrompt } from "../../lib/quizPromiseFlow.js";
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
    )
    .addStringOption(o =>
      o.setName("time")
        .setDescription("Suspensión temporal (ej. 30m, 1h, 1d, 1w): al cumplirse recupera el acceso sin quiz")
        .setRequired(false)
        .setMaxLength(32)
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
    const rawTime = interaction.options.getString("time")?.trim() || null;

    let durationMs = null;
    if (rawTime) {
      durationMs = quizPromise.parseDuration(rawTime);
      if (durationMs == null) {
        return interaction.reply({
          content: "⏱️ `time` inválido. Usa una duración como `30m`, `1h`, `1d` o `1w` (también compuestas: `1d 12h`).",
          flags: 64
        });
      }
      if (durationMs > quizPromise.MAX_SUSPENSION_MS) {
        return interaction.reply({
          content: "⏱️ `time` es demasiado largo (máximo 365 días).",
          flags: 64
        });
      }
    }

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
        reason,
        durationMs
      });

      // Aviso con el botón "Hacer quiz ahora" en el canal de entrada al quiz (el miembro vuelve
      // a ver ese canal al quedarse sin el rol ハニー).
      const quizChannelId = config.UMARU.quizEntryChannelId || config.CHANNELS.quizEntry;
      let promptSent = false;
      try {
        const quizChannel = await interaction.guild.channels.fetch(quizChannelId).catch(() => null);
        if (quizChannel?.isTextBased?.()) {
          await quizChannel.send(buildSuspendedPrompt(member, { suspendedUntil: result.suspendedUntil }));
          promptSent = true;
        }
      } catch (err) {
        console.warn("[suspender] No pude avisar en el canal del quiz:", err?.message || err);
      }

      const isOwner = String(targetUser.id) === String(config.UMARU.ownerId);
      const userName = isOwner
        ? "お兄ちゃん"
        : (member.displayName || member.user?.username || targetUser.username || "Alguien");

      const lines = [
        `📝 **¡SIN QUIZ!** ${userName} ha sido dejado fuera del club: se le quitaron sus roles Hanny y deberá volver a aprobar el quiz de **${result.accessRole.name}** para redimirse.`
      ];
      if (reason) lines.push(`-# Motivo: ${reason}`);
      if (result.suspendedUntil) {
        const unix = Math.floor(new Date(result.suspendedUntil).getTime() / 1000);
        lines.push(`-# El botón **Lo haré después** queda bloqueado hasta <t:${unix}:f> (<t:${unix}:R>): hasta entonces solo puede entrar aprobando el quiz; después podrá entrar con el botón (acceso provisional **${result.accessRole.name}** + **FE@ SIN QUIZ**, sin recuperar sus roles anteriores).`);
      } else {
        lines.push(`-# El botón **Lo haré después** queda bloqueado: debe aprobar el quiz para volver.`);
      }
      if (result.promiseRoleId) {
        lines.push(`-# Queda solo con el rol **FE@ SIN QUIZ** (sin roles Hanny). Umaru le recordará el quiz a los 50, 100 y 150 mensajes (y luego cada 150).`);
      } else {
        lines.push(`-# ⚠️ No pude ponerle el rol feo (permisos del bot), pero la promesa quedó guardada y Umaru le recordará el quiz.`);
      }
      if (promptSent) {
        lines.push(`-# Le dejé el aviso con el botón **Hacer quiz ahora** en <#${quizChannelId}>.`);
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
