import { SlashCommandBuilder } from "discord.js";
import birthdays from "../../lib/birthdays.js";

function ephemeral(content) {
  return { content, flags: 64 };
}

export default {
  data: new SlashCommandBuilder()
    .setName("cumpleanos")
    .setDescription("Registra tu cumpleaños para que Umaru te felicite o pídele que no te recuerde")
    .addSubcommand(sub =>
      sub
        .setName("poner")
        .setDescription("Guarda el día y mes de tu cumpleaños")
        .addIntegerOption(opt =>
          opt
            .setName("dia")
            .setDescription("Día de tu cumpleaños (1-31)")
            .setMinValue(1)
            .setMaxValue(31)
            .setRequired(true)
        )
        .addIntegerOption(opt =>
          opt
            .setName("mes")
            .setDescription("Mes de tu cumpleaños (1-12)")
            .setMinValue(1)
            .setMaxValue(12)
            .setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName("ver").setDescription("Muestra el cumpleaños que tienes registrado")
    )
    .addSubcommand(sub =>
      sub.setName("borrar").setDescription("Borra tu cumpleaños registrado")
    )
    .addSubcommand(sub =>
      sub
        .setName("no-me-interesa")
        .setDescription("Deja de recibir recordatorios para registrar tu cumpleaños")
    ),

  async execute(interaction) {
    const db = interaction.client?.db;
    if (!db) return interaction.reply(ephemeral("La base de datos no está disponible ahora mismo."));

    const userId = String(interaction.user.id);
    const subcommand = interaction.options.getSubcommand(true);

    try {
      if (subcommand === "poner") {
        const day = interaction.options.getInteger("dia", true);
        const month = interaction.options.getInteger("mes", true);
        const check = birthdays.validateBirthday(day, month);
        if (!check.valid) return interaction.reply(ephemeral(`❌ ${check.error}`));

        const saved = await birthdays.setBirthday(db, userId, { day: check.day, month: check.month });
        return interaction.reply(ephemeral(
          `🎂 ¡Listo! Tu cumpleaños queda guardado el **${birthdays.formatBirthday(saved)}**. Umaru te felicitará ese día.`
        ));
      }

      if (subcommand === "ver") {
        const doc = await birthdays.getBirthday(db, userId);
        if (!doc) {
          return interaction.reply(ephemeral("Aún no tienes un cumpleaños registrado. Usa `/cumpleanos poner` cuando quieras."));
        }
        if (doc.declined) {
          return interaction.reply(ephemeral("No quieres que te recuerde tu cumpleaños. Si cambias de opinión, usa `/cumpleanos poner`."));
        }
        return interaction.reply(ephemeral(`🎂 Tu cumpleaños está guardado el **${birthdays.formatBirthday(doc)}**.`));
      }

      if (subcommand === "borrar") {
        const existed = await birthdays.clearBirthday(db, userId);
        return interaction.reply(ephemeral(
          existed
            ? "🗑️ Listo, borré tu cumpleaños. Si quieres volver a registrarlo, usa `/cumpleanos poner`."
            : "No tenías un cumpleaños registrado."
        ));
      }

      if (subcommand === "no-me-interesa") {
        await birthdays.declineBirthday(db, userId);
        return interaction.reply(ephemeral(
          "Entendido, no volveré a recordártelo. Si algún día cambias de opinión, usa `/cumpleanos poner`."
        ));
      }

      return interaction.reply(ephemeral("Subcomando no reconocido."));
    } catch (err) {
      console.error("[cumpleanos] Error:", err?.message || err);
      return interaction.reply(ephemeral("❌ No pude guardar tu cumpleaños ahora mismo. Intenta de nuevo."));
    }
  }
};
