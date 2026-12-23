import { SlashCommandBuilder } from "discord.js";
import memberTime from "../../lib/memberTime.js";

function ephemeral(content) {
  return { content, flags: 64 };
}

export default {
  data: new SlashCommandBuilder()
    .setName("hora")
    .setDescription("Dile a Umaru tu hora local para que sepa cuándo es tarde para ti")
    .addSubcommand(sub =>
      sub
        .setName("poner")
        .setDescription("Guarda tu hora local actual")
        .addIntegerOption(opt =>
          opt
            .setName("hora")
            .setDescription("Hora local actual (0-23)")
            .setMinValue(0)
            .setMaxValue(23)
            .setRequired(true)
        )
        .addIntegerOption(opt =>
          opt
            .setName("minuto")
            .setDescription("Minuto local actual (0-59)")
            .setMinValue(0)
            .setMaxValue(59)
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub.setName("ver").setDescription("Muestra la hora local que Umaru tiene guardada para ti")
    )
    .addSubcommand(sub =>
      sub.setName("borrar").setDescription("Borra tu hora local guardada")
    ),

  async execute(interaction) {
    const db = interaction.client?.db;
    if (!db) return interaction.reply(ephemeral("La base de datos no está disponible ahora mismo."));

    const userId = String(interaction.user.id);
    const subcommand = interaction.options.getSubcommand(true);

    try {
      if (subcommand === "poner") {
        const hour = interaction.options.getInteger("hora", true);
        const minute = interaction.options.getInteger("minuto") ?? 0;
        const doc = await memberTime.setMemberTime(db, userId, { hour, minute });
        const now = new Date();
        const parts = memberTime.getMemberLocalParts(now, doc);
        return interaction.reply(ephemeral(
          `🕒 ¡Listo! Tu hora local quedó guardada (**${memberTime.formatOffset(doc.offsetMinutes)}**). ` +
          `Ahora mismo son las **${parts.timeText}** para ti.`
        ));
      }

      if (subcommand === "ver") {
        const doc = await memberTime.getMemberTime(db, userId);
        const now = new Date();
        const parts = memberTime.getMemberLocalParts(now, doc);
        if (!doc) {
          return interaction.reply(ephemeral(
            `Aún no tengo tu hora local guardada; uso la hora de México por defecto. Para mayor precisión usa \`/hora poner\`.`
          ));
        }
        return interaction.reply(ephemeral(
          `🕒 Tienes guardada **${memberTime.formatOffset(doc.offsetMinutes)}**. Ahora mismo son las **${parts.timeText}** para ti.`
        ));
      }

      if (subcommand === "borrar") {
        const removed = await memberTime.clearMemberTime(db, userId);
        return interaction.reply(ephemeral(
          removed
            ? "🗑️ Listo, borré tu hora local. Volveré a usar la hora de México por defecto."
            : "No tenías una hora local guardada."
        ));
      }

      return interaction.reply(ephemeral("Subcomando no reconocido."));
    } catch (err) {
      console.error("[hora] Error:", err?.message || err);
      return interaction.reply(ephemeral(`❌ ${err.message || "No pude guardar tu hora local."}`));
    }
  }
};
