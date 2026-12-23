import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import {
  BOOKMARK_KIND,
  BOOKMARK_PREFIX,
  bookmarkDocId,
  getBookmarkEmojiConfig
} from "../../lib/bookmark.js";

const PAGE_SIZE = 10;

function truncate(value, max) {
  const text = String(value ?? "");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function formatTimestamp(date) {
  const ms = new Date(date).getTime();
  if (!Number.isFinite(ms)) return "";
  return `<t:${Math.floor(ms / 1000)}:d>`;
}

async function handleList(interaction) {
  const db = interaction.client.db;
  const discordId = interaction.user.id;
  const requestedPage = Math.max(1, interaction.options.getInteger("pagina") || 1);
  const filter = { kind: BOOKMARK_KIND, discordId };

  const total = await db.countDocuments(filter);
  if (total === 0) {
    const emoji = getBookmarkEmojiConfig().raw;
    const embed = new EmbedBuilder()
      .setColor(0xFEE75C)
      .setTitle("🔖 Tus mensajes guardados")
      .setDescription(`Todavía no tienes mensajes guardados.\nReacciona con ${emoji} al mensaje que quieras guardar y te lo enviaré por DM.`);
    return interaction.editReply({ embeds: [embed] });
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  const records = await db.find(filter)
    .sort({ bookmarkedAt: -1 })
    .skip((page - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .toArray();

  const embed = new EmbedBuilder()
    .setColor(0xFEE75C)
    .setTitle("🔖 Tus mensajes guardados");

  if (records.length === 0) {
    embed.setDescription(`No hay marcadores en la página ${page}. Total: ${totalPages} página(s).`);
  } else {
    for (const record of records) {
      const author = record.authorName || "Desconocido";
      const when = formatTimestamp(record.bookmarkedAt);
      const preview = record.contentPreview
        ? truncate(record.contentPreview, 200)
        : "*(mensaje sin texto)*";
      const link = record.messageUrl ? ` · [Ir al mensaje](${record.messageUrl})` : "";
      embed.addFields({
        name: truncate(`${author}${when ? ` · ${when}` : ""}`, 256),
        value: truncate(`${preview}${link}\n\`${record.messageId}\``, 1024),
        inline: false
      });
    }
  }

  embed.setFooter({
    text: `Página ${page}/${totalPages} · ${total} marcador(es) · usa /bookmarks eliminar para borrar uno`
  });

  return interaction.editReply({ embeds: [embed] });
}

async function handleDelete(interaction) {
  const db = interaction.client.db;
  const discordId = interaction.user.id;
  const rawId = interaction.options.getString("id", true).trim();

  let docId = rawId;
  if (rawId.startsWith(BOOKMARK_PREFIX)) {
    if (!rawId.startsWith(`${BOOKMARK_PREFIX}${discordId}:`)) {
      return interaction.editReply({ content: "Ese marcador no pertenece a tu lista." });
    }
  } else {
    docId = bookmarkDocId(discordId, rawId);
  }

  const record = await db.findOne({ _id: docId });
  if (!record || record.discordId !== discordId) {
    return interaction.editReply({ content: "No encontré ese marcador en tu lista." });
  }

  await db.deleteOne({ _id: docId, discordId });
  const summary = record.contentPreview
    ? ` (**${truncate(record.authorName || "Desconocido", 80)}**: ${truncate(record.contentPreview, 120)})`
    : ` (${truncate(record.authorName || "Desconocido", 80)})`;
  return interaction.editReply({ content: `🗑️ Marcador eliminado${summary}.` });
}

export default {
  data: new SlashCommandBuilder()
    .setName("bookmarks")
    .setDescription("Administra tus mensajes guardados con la reacción de marcador")
    .addSubcommand(sub =>
      sub.setName("listar")
        .setDescription("Lista tus mensajes guardados")
        .addIntegerOption(o =>
          o.setName("pagina")
            .setDescription("Página a mostrar")
            .setMinValue(1)
        )
    )
    .addSubcommand(sub =>
      sub.setName("eliminar")
        .setDescription("Elimina un mensaje guardado")
        .addStringOption(o =>
          o.setName("id")
            .setDescription("ID del marcador o del mensaje")
            .setRequired(true)
            .setAutocomplete(true)
        )
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: 64 });
    const subcommand = interaction.options.getSubcommand();

    try {
      if (subcommand === "listar") return await handleList(interaction);
      if (subcommand === "eliminar") return await handleDelete(interaction);
      return interaction.editReply({ content: "Subcomando no reconocido." });
    } catch (err) {
      console.error("[bookmarks] Error en comando:", err);
      return interaction.editReply({ content: "No pude completar la operación. Inténtalo de nuevo." }).catch(() => {});
    }
  },

  async autocomplete(interaction) {
    try {
      const focused = interaction.options.getFocused(true);
      const query = String(focused.value || "").trim().toLowerCase();
      const db = interaction.client.db;
      if (!db) return interaction.respond([]);

      const records = await db.find({ kind: BOOKMARK_KIND, discordId: interaction.user.id })
        .sort({ bookmarkedAt: -1 })
        .limit(50)
        .toArray();

      const choices = records
        .filter(record => {
          if (!query) return true;
          return String(record.messageId || "").toLowerCase().includes(query) ||
            String(record.contentPreview || "").toLowerCase().includes(query) ||
            String(record.authorName || "").toLowerCase().includes(query);
        })
        .slice(0, 25)
        .map(record => {
          const date = formatTimestamp(record.bookmarkedAt);
          const preview = record.contentPreview || "(sin texto)";
          return {
            name: truncate(`${record.authorName || "Desconocido"}${date ? ` · ${date}` : ""}: ${preview}`, 100),
            value: String(record.messageId)
          };
        });

      await interaction.respond(choices);
    } catch (err) {
      console.error("[bookmarks] Error en autocomplete:", err);
      if (!interaction.responded) await interaction.respond([]).catch(() => {});
    }
  }
};
