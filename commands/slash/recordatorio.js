import { SlashCommandBuilder, ChannelType, EmbedBuilder } from "discord.js";
import reminders from "../../lib/reminders.js";

function ephemeral(content) {
  return { content, flags: 64 };
}

function ephemeralEmbed(embed) {
  return { embeds: [embed], flags: 64 };
}

function truncate(text, max = 80) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function buildCreatedEmbed(reminder) {
  const unix = Math.floor(new Date(reminder.remindAt).getTime() / 1000);
  return new EmbedBuilder()
    .setColor(reminders.REMINDER_COLOR)
    .setTitle("⏰ Recordatorio programado")
    .setDescription(`> 📌 ${String(reminder.content).replace(/\n/g, "\n> ")}`)
    .addFields(
      { name: "🕒 Cuándo", value: `<t:${unix}:F> · <t:${unix}:R>`, inline: false },
      { name: "📍 Canal", value: `<#${reminder.channelId}>`, inline: true },
      { name: "🆔 ID", value: `\`${reminder.reminderId}\``, inline: true }
    )
    .setFooter({ text: "BtV · Recordatorios · puedes cancelarlo con /recordatorio cancelar" });
}

function buildListEmbed(list) {
  const lines = list.map(r => {
    const unix = Math.floor(new Date(r.remindAt).getTime() / 1000);
    return `\`${r.reminderId}\` · <t:${unix}:R> (<t:${unix}:f>) — ${truncate(r.content, 90)} · <#${r.channelId}>`;
  });
  return new EmbedBuilder()
    .setColor(reminders.REMINDER_COLOR)
    .setTitle(`⏰ Tens ${list.length} recordatorio${list.length === 1 ? "" : "s"} pendiente${list.length === 1 ? "" : "s"}`)
    .setDescription(lines.join("\n"))
    .setFooter({ text: "BtV · Recordatorios · cancela con /recordatorio cancelar id:<id>" });
}

function buildCancelEmbed(reminder) {
  const unix = Math.floor(new Date(reminder.remindAt).getTime() / 1000);
  return new EmbedBuilder()
    .setColor(0x95a5a6)
    .setTitle("🗑️ Recordatorio cancelado")
    .setDescription(`> 📌 ${truncate(reminder.content, 300)}`)
    .addFields(
      { name: "🕒 Iba a sonar", value: `<t:${unix}:F> · <t:${unix}:R>`, inline: false },
      { name: "🆔 ID", value: `\`${reminder.reminderId}\``, inline: true }
    )
    .setFooter({ text: "BtV · Recordatorios" });
}

export default {
  data: new SlashCommandBuilder()
    .setName("recordatorio")
    .setDescription("Pídele al bot que te recuerde algo con una mención y un embed")
    .addSubcommand(sub =>
      sub
        .setName("crear")
        .setDescription("Programa un recordatorio")
        .addStringOption(opt =>
          opt
            .setName("que")
            .setDescription("Qué quieres que te recuerde")
            .setRequired(true)
            .setMaxLength(500)
        )
        .addStringOption(opt =>
          opt
            .setName("cuando")
            .setDescription("Cuándo: 30m, 3h, 1d, 25/12/26, 25/12/2026, 2026-12-31 18:30, mañana 9:00…")
            .setRequired(true)
            .setMaxLength(100)
        )
        .addChannelOption(opt =>
          opt
            .setName("canal")
            .setDescription("Canal donde quieres recibir el recordatorio (por defecto este)")
            .setRequired(false)
            .addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.PublicThread,
              ChannelType.PrivateThread
            )
        )
    )
    .addSubcommand(sub =>
      sub.setName("lista").setDescription("Muestra tus recordatorios pendientes")
    )
    .addSubcommand(sub =>
      sub
        .setName("cancelar")
        .setDescription("Cancela uno de tus recordatorios pendientes")
        .addStringOption(opt =>
          opt
            .setName("id")
            .setDescription("ID del recordatorio (míralo con /recordatorio lista)")
            .setRequired(true)
            .setAutocomplete(true)
        )
    ),

  async execute(interaction) {
    const db = interaction.client?.db;
    if (!db) return interaction.reply(ephemeral("La base de datos no está disponible ahora mismo."));

    const subcommand = interaction.options.getSubcommand(true);
    const userId = String(interaction.user.id);

    try {
      if (subcommand === "crear") {
        const que = interaction.options.getString("que", true).trim();
        const cuando = interaction.options.getString("cuando", true).trim();
        if (!que) return interaction.reply(ephemeral("Escribe qué quieres que te recuerde."));

        const parsed = reminders.parseReminderTime(cuando, { now: new Date() });
        if (!parsed.ok) return interaction.reply(ephemeral(`❌ ${parsed.error}`));

        const channel = interaction.options.getChannel("canal") || interaction.channel;
        if (!channel || (typeof channel.isTextBased === "function" && !channel.isTextBased())) {
          return interaction.reply(ephemeral("Ese canal no sirve para enviar el recordatorio; elige un canal de texto."));
        }

        const pendingCount = await reminders.countPendingReminders(db, userId);
        if (pendingCount >= reminders.MAX_REMINDERS_PER_USER) {
          return interaction.reply(ephemeral(
            `Ya tienes **${reminders.MAX_REMINDERS_PER_USER}** recordatorios pendientes. Cancela alguno con \`/recordatorio cancelar\` antes de crear más.`
          ));
        }

        const reminder = await reminders.createReminder(db, {
          userId,
          guildId: interaction.guildId || interaction.guild?.id || null,
          channelId: channel.id,
          content: que,
          remindAt: parsed.date
        });

        return interaction.reply(ephemeralEmbed(buildCreatedEmbed(reminder)));
      }

      if (subcommand === "lista") {
        const list = await reminders.listPendingReminders(db, userId, { limit: reminders.MAX_REMINDERS_PER_USER });
        if (list.length === 0) {
          return interaction.reply(ephemeral("No tienes recordatorios pendientes. Crea uno con `/recordatorio crear`."));
        }
        return interaction.reply(ephemeralEmbed(buildListEmbed(list)));
      }

      if (subcommand === "cancelar") {
        const id = interaction.options.getString("id", true);
        const cancelled = await reminders.cancelReminder(db, userId, id);
        if (!cancelled) {
          return interaction.reply(ephemeral("No encontré un recordatorio pendiente tuyo con ese ID. Míralo con `/recordatorio lista`."));
        }
        return interaction.reply(ephemeralEmbed(buildCancelEmbed(cancelled)));
      }

      return interaction.reply(ephemeral("Subcomando desconocido."));
    } catch (err) {
      console.error("[recordatorio] Error:", err?.message || err);
      const payload = ephemeral("❌ No pude procesar el recordatorio; intenta de nuevo.");
      if (interaction.deferred || interaction.replied) return interaction.followUp(payload).catch(() => {});
      return interaction.reply(payload).catch(() => {});
    }
  },

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    if (focused.name !== "id") return interaction.respond([]).catch(() => {});
    const db = interaction.client?.db;
    if (!db) return interaction.respond([]).catch(() => {});
    const list = await reminders.listPendingReminders(db, interaction.user.id, { limit: reminders.MAX_REMINDERS_PER_USER }).catch(() => []);
    const query = String(focused.value || "").toLowerCase();
    const choices = list
      .filter(r =>
        !query ||
        String(r.reminderId).includes(query) ||
        String(r.content).toLowerCase().includes(query)
      )
      .slice(0, 25)
      .map(r => ({
        name: truncate(`${r.reminderId} · ${r.content} · ${reminders.formatReminderDateShort(r.remindAt)}`, 100),
        value: r.reminderId
      }));
    return interaction.respond(choices).catch(() => {});
  }
};
