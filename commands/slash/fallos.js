import { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import config from "../../lib/config.js";
import wordFails from "../../lib/wordFails.js";

function ephemeral(content) {
  return { content, flags: 64 };
}

function displayNameOf(user) {
  if (String(user.id) === String(config.UMARU.ownerId)) return "お兄ちゃん";
  return user.globalName || user.displayName || user.username || `Usuario ${String(user.id).slice(-4)}`;
}

export default {
  data: new SlashCommandBuilder()
    .setName("fallos")
    .setDescription("Palabras que has fallado en quizzes y duelos: ranking, tu lista y exportación")
    .addSubcommand(sub =>
      sub.setName("ranking").setDescription("Las palabras más falladas del servidor (anónimo)")
    )
    .addSubcommand(sub =>
      sub.setName("mias").setDescription("Tus palabras falladas ordenadas por veces fallada (solo tú las ves)")
    )
    .addSubcommand(sub =>
      sub
        .setName("de")
        .setDescription("Palabras falladas de otro miembro (solo lo ves tú)")
        .addUserOption(opt =>
          opt.setName("miembro").setDescription("Miembro del que quieres ver sus fallos").setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName("borrar").setDescription("Borra tu historial de palabras falladas")
    ),

  async execute(interaction) {
    const db = interaction.client?.db;
    if (!db) return interaction.reply(ephemeral("La base de datos no está disponible ahora mismo."));

    const sub = interaction.options.getSubcommand(true);
    const userId = String(interaction.user.id);

    try {
      if (sub === "ranking") {
        await interaction.deferReply();
        const ranking = await wordFails.getGlobalWordFailureRanking(db, { page: 0 });
        const message = wordFails.buildRankingMessage(ranking);
        return interaction.editReply({ embeds: message.embeds, components: message.components });
      }

      if (sub === "mias") {
        await interaction.deferReply({ flags: 64 });
        const list = await wordFails.listUserWordFails(db, userId);
        if (list.length === 0) {
          return interaction.editReply({ content: "Todavía no tienes palabras falladas registradas. ¡Sigue así! ✨" });
        }
        const embed = wordFails.buildFailListEmbed(list, { title: `📚 Tus palabras falladas (${list.length})` });
        const row = wordFails.buildExportRow({ userId });
        return interaction.editReply({ embeds: [embed], components: [row] });
      }

      if (sub === "de") {
        const target = interaction.options.getUser("miembro", true);
        await interaction.deferReply({ flags: 64 });
        const list = await wordFails.listUserWordFails(db, target.id);
        const name = displayNameOf(target);
        if (list.length === 0) {
          return interaction.editReply({ content: `**${name}** no tiene palabras falladas registradas.` });
        }
        const embed = wordFails.buildFailListEmbed(list, { title: `📚 Palabras falladas de ${name} (${list.length})` });
        const components = String(target.id) === userId ? [wordFails.buildExportRow({ userId })] : [];
        return interaction.editReply({ embeds: [embed], components });
      }

      if (sub === "borrar") {
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`fallos:wipe:${userId}`)
            .setEmoji("🗑️")
            .setLabel("Sí, borrar todo")
            .setStyle(ButtonStyle.Danger)
        );
        return interaction.reply({
          content: "¿Seguro? Esto borra **todo tu historial de palabras falladas** y no se puede deshacer.",
          flags: 64,
          components: [row]
        });
      }

      return interaction.reply(ephemeral("Subcomando desconocido."));
    } catch (err) {
      console.error("[fallos] Error:", err?.message || err);
      const payload = ephemeral("❌ No pude procesar el comando; intenta de nuevo.");
      if (interaction.deferred || interaction.replied) return interaction.followUp(payload).catch(() => {});
      return interaction.reply(payload).catch(() => {});
    }
  }
};
