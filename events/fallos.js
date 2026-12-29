// Botones de /fallos y de los reportes de palabras falladas (DM, exportación, ranking, borrar).
import { Events } from "discord.js";
import wordFails from "../lib/wordFails.js";

function ephemeral(content) {
  return { content, flags: 64 };
}

async function handleDm(interaction, db, token) {
  if (!db) return interaction.reply(ephemeral("La base de datos no está disponible."));
  const report = await wordFails.getMistakeReport(db, token);
  if (!report) {
    return interaction.reply(ephemeral("Este reporte ya expiró o no existe. Vuelve a hacer el quiz/duelo para generar uno nuevo."));
  }
  if (String(report.userId) !== String(interaction.user.id)) {
    return interaction.reply(ephemeral("Este botón no es tuyo."));
  }
  await interaction.deferReply({ flags: 64 });
  const statsMap = await wordFails.getWordFailMap(db, report.userId);
  const payload = wordFails.buildReportDmPayload(report, statsMap);
  let sent = false;
  try {
    const user = await interaction.client.users.fetch(report.userId);
    await user.send(payload);
    sent = true;
  } catch (err) {
    console.warn("[fallos] No pude enviar el DM:", err?.message || err);
  }
  if (sent) {
    return interaction.editReply({ content: "📬 Te mandé tus palabras falladas por DM." }).catch(() => {});
  }
  // Fallback: si tiene los DM cerrados, se muestra aquí mismo en efímero (solo lo ve él).
  return interaction.editReply({
    content: "⚠️ No pude mandarte DM (tienes los mensajes directos del servidor cerrados). Aquí tienes la lista, solo tú la ves; si activas los DM del servidor te llegará bonita:",
    embeds: payload.embeds,
    components: payload.components
  }).catch(() => {});
}

async function handleExport(interaction, db, scope, ref) {
  if (!db) return interaction.reply(ephemeral("La base de datos no está disponible."));
  let items = [];
  if (scope === "run") {
    const report = await wordFails.getMistakeReport(db, ref);
    if (!report) return interaction.reply(ephemeral("Este reporte ya expiró o no existe."));
    if (String(report.userId) !== String(interaction.user.id)) return interaction.reply(ephemeral("Este botón no es tuyo."));
    const statsMap = await wordFails.getWordFailMap(db, report.userId);
    items = (report.items || []).map(item => ({
      word: item.word,
      reading: item.reading,
      meaning: item.meaning,
      count: Number(statsMap.get(item.key)?.total) || 0
    }));
  } else {
    const userId = String(ref || "");
    if (userId !== String(interaction.user.id)) return interaction.reply(ephemeral("Este botón no es tuyo."));
    const docs = await wordFails.listUserWordFails(db, userId);
    items = docs.map(doc => ({ word: doc.word, reading: doc.reading, meaning: doc.meaning, count: doc.total }));
  }
  if (items.length === 0) return interaction.reply(ephemeral("No hay palabras para exportar."));
  const inGuild = Boolean(interaction.guildId);
  await interaction.deferReply(inGuild ? { flags: 64 } : {});
  const files = wordFails.buildExportAttachments(items);
  return interaction.editReply({
    content: `📄 Exportación lista: **${items.length}** palabra(s).\n-# \`fallos.txt\`: lista legible · \`fallos-anki.tsv\`: 4 columnas (palabra, lectura, significado, veces fallada) para Anki.`,
    files
  }).catch(() => {});
}

async function handleRank(interaction, db, page) {
  if (!db) return interaction.reply(ephemeral("La base de datos no está disponible."));
  const ranking = await wordFails.getGlobalWordFailureRanking(db, { page: Number(page) || 0 });
  const message = wordFails.buildRankingMessage(ranking);
  await interaction.update({ embeds: message.embeds, components: message.components }).catch(() => {});
}

async function handleWipe(interaction, db, userId) {
  if (String(userId) !== String(interaction.user.id)) return interaction.reply(ephemeral("Este botón no es tuyo."));
  if (!db) return interaction.reply(ephemeral("La base de datos no está disponible."));
  await interaction.deferUpdate().catch(() => {});
  const deleted = await wordFails.deleteUserWordFails(db, userId);
  await interaction.editReply({
    content: `🗑️ Listo, borré tu historial de fallos (${deleted} ${deleted === 1 ? "palabra" : "palabras"}).`,
    embeds: [],
    components: []
  }).catch(() => {});
}

export default {
  name: Events.InteractionCreate,
  async execute(interaction) {
    if (!interaction.isButton()) return;
    const customId = String(interaction.customId || "");
    if (!customId.startsWith("fallos:")) return;
    const db = interaction.client?.db;
    const parts = customId.split(":");
    const action = parts[1];
    try {
      if (action === "dm") return await handleDm(interaction, db, parts[2]);
      if (action === "export") return await handleExport(interaction, db, parts[2], parts[3]);
      if (action === "rank") return await handleRank(interaction, db, parts[2]);
      if (action === "wipe") return await handleWipe(interaction, db, parts[2]);
    } catch (err) {
      console.error("[fallos] Error manejando botón:", err?.message || err);
      const payload = ephemeral("❌ No pude procesar el botón; intenta de nuevo.");
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(payload).catch(() => {});
      } else if (!interaction.replied) {
        await interaction.followUp(payload).catch(() => {});
      }
    }
  }
};
