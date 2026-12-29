import { Events, PermissionsBitField } from "discord.js";
import torbox from "../lib/torbox.js";
import torboxDownloads from "../lib/torboxDownloads.js";
import { toEmbed, buildFinishedRow } from "../lib/torboxUi.js";
import { wakeQueue } from "./torboxPoller.js";

const LINK_PREFIX = "torboxLink:";
const RETRY_PREFIX = "torboxRetry:";

function canUseJob(interaction, job) {
  if (job.userId === interaction.user.id) return true;
  return Boolean(interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageMessages));
}

async function refreshFinishedMessage(interaction, job, url) {
  const channel = await interaction.client.channels.fetch(job.channelId).catch(() => null);
  if (!channel?.isTextBased?.()) return;
  const messageId = job.finishedMessageId || job.messageId;
  if (!messageId) return;
  const message = await channel.messages.fetch(messageId).catch(() => null);
  if (!message) return;
  const embedData = torboxDownloads.buildFinishedEmbedData({ ...job, downloadUrl: url }, url);
  await message.edit({ embeds: [toEmbed(embedData)], components: [buildFinishedRow(job._id)] }).catch(() => {});
}

export default {
  name: Events.InteractionCreate,

  async execute(interaction) {
    if (!interaction.isButton()) return;
    const customId = String(interaction.customId || "");
    const isLink = customId.startsWith(LINK_PREFIX);
    const isRetry = customId.startsWith(RETRY_PREFIX);
    if (!isLink && !isRetry) return;

    const db = interaction.client.db;
    if (!db) return;

    const jobId = customId.slice((isLink ? LINK_PREFIX : RETRY_PREFIX).length);
    const job = await db.findOne({ _id: jobId, kind: "torboxJob" });
    if (!job) {
      await interaction.reply({ content: "Esa descarga ya no existe.", flags: 64 }).catch(() => {});
      return;
    }

    if (!canUseJob(interaction, job)) {
      await interaction.reply({ content: "Solo quien la subió (o un mod) puede usar este botón.", flags: 64 }).catch(() => {});
      return;
    }

    if (isLink) {
      await interaction.deferReply({ flags: 64 }).catch(() => {});

      if (job.cancelled) {
        await interaction.editReply("Esa descarga fue cancelada.").catch(() => {});
        return;
      }
      if (job.remoteId == null) {
        await interaction.editReply("Esta descarga todavía no está lista en TorBox.").catch(() => {});
        return;
      }

      try {
        const raw = job.type === "web"
          ? await torbox.getWebDownloadList({ id: job.remoteId, bypassCache: true })
          : await torbox.getTorrentList({ id: job.remoteId, bypassCache: true });
        const remote = Array.isArray(raw) ? raw[0] : raw;
        if (!remote) {
          throw new Error("TorBox ya no tiene esta descarga (probablemente expiró). Vuelve a subirla.");
        }
        if (torboxDownloads.isRemoteFailed(remote)) {
          throw new Error("TorBox ya no tiene este archivo (marcado como expirado o eliminado). Vuelve a subirlo.");
        }
        if (!torboxDownloads.isRemoteFinished(remote, job.type)) {
          throw new Error("TorBox todavía está procesando esto; intenta de nuevo en un momento.");
        }

        const url = await torboxDownloads.requestDownloadUrl(job, remote);
        await torboxDownloads.setDownloadUrl(db, job._id, url);
        await refreshFinishedMessage(interaction, job, url);
        await interaction.editReply({
          content: `🔗 **Nuevo link listo** (abre la descarga por 3 h):\n${url}`
        }).catch(() => {});
      } catch (err) {
        await interaction.editReply({
          content: `⚠️ No pude generar el link: ${err?.message || "error desconocido"}`
        }).catch(() => {});
      }
      return;
    }

    // Reintentar (error o espera larga de un límite)
    const reset = await torboxDownloads.retryJob(db, job);
    if (!reset) {
      await interaction.reply({ content: "Esta descarga no se puede reintentar.", flags: 64 }).catch(() => {});
      return;
    }
    wakeQueue();
    await interaction.reply({ content: "🔁 Reintentando…", flags: 64 }).catch(() => {});
  }
};
