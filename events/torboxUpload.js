import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, Events } from "discord.js";
import axios from "../lib/http.js";
import torbox from "../lib/torbox.js";
import torboxDownloads from "../lib/torboxDownloads.js";

const WARNING_TTL_MS = 12000;
const ERROR_EMBED_TTL_MS = 45000;
const MAX_TORRENT_BYTES = 5 * 1024 * 1024;
const MAX_ITEMS = torbox.MAX_ITEMS_PER_MESSAGE || 10;

function toEmbed(data) {
  const embed = new EmbedBuilder()
    .setColor(data.color)
    .setTitle(data.title)
    .setDescription(data.description)
    .setFooter({ text: data.footer })
    .setTimestamp();

  if (data.fields?.length) embed.addFields(data.fields);
  if (data.url) embed.setURL(data.url);
  return embed;
}

function buildCancelRow(jobId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`torboxCancel:${jobId}`)
      .setLabel("Cancelar")
      .setEmoji("🛑")
      .setStyle(ButtonStyle.Danger)
  );
}

// Manda un aviso corto y se autodestruye — el canal debe quedar limpio salvo por las descargas
// activas, así que ni los avisos de error se quedan pegados.
async function sendWarning(channel, content, ttlMs = WARNING_TTL_MS) {
  const msg = await channel.send({ content }).catch(() => null);
  if (msg) {
    const timer = setTimeout(() => msg.delete().catch(() => {}), ttlMs);
    timer.unref?.();
  }
}

function listAttachments(message) {
  const attachments = message.attachments;
  if (!attachments) return [];
  if (typeof attachments.values === "function") return [...attachments.values()];
  return Array.isArray(attachments) ? attachments : [];
}

async function downloadTorrentAttachment(attachment) {
  const url = attachment?.url || attachment?.attachment;
  if (!url) throw new Error("sin URL");
  if (Number(attachment?.size) > MAX_TORRENT_BYTES) throw new Error("pesa más de 5 MB");
  const res = await axios.get(url, {
    responseType: "arraybuffer",
    timeout: 20000,
    maxContentLength: MAX_TORRENT_BYTES + 1024
  });
  const buffer = Buffer.from(res.data);
  if (buffer.length === 0 || buffer[0] !== 0x64) throw new Error("no es un .torrent válido");
  if (buffer.length > MAX_TORRENT_BYTES) throw new Error("pesa más de 5 MB");
  return buffer;
}

async function fetchReplyContent(message) {
  const refId = message.reference?.messageId;
  if (!refId) return "";
  const referenced = await message.channel?.messages?.fetch?.(refId).catch(() => null);
  return String(referenced?.content || "");
}

// Mensaje para un link de hoster no soportado (o desactivado temporalmente).
export function describeHostRejection(check, mention = "") {
  const prefix = mention ? `${mention} ` : "";
  if (!check || check.invalid) return `${prefix}Ese link no es válido.`;
  if (check.hoster && !check.supported) {
    const note = check.note ? ` (${String(check.note).slice(0, 120)})` : "";
    return `${prefix}**${check.hosterName || check.host}** no está disponible en TorBox ahora mismo${note}. Hosts permitidos: ${torbox.HOSTERS_PAGE_URL}`;
  }
  return `${prefix}\`${check.host}\` no está en la lista de hosts permitidos por TorBox. Mira cuáles sí: ${torbox.HOSTERS_PAGE_URL}`;
}

// Los embeds de error (link roto, API caída, etc.) se borran solos para no ensuciar el canal.
function scheduleErrorCleanup(db, jobId, message) {
  const timer = setTimeout(async () => {
    await message.delete?.().catch(() => {});
    await torboxDownloads.markDone(db, jobId, { errorDismissed: true }).catch(() => {});
  }, ERROR_EMBED_TTL_MS);
  timer.unref?.();
}

export default {
  name: Events.MessageCreate,

  async execute(message, client) {
    if (message.author.bot) return;
    if (!message.guild) return;
    if (String(message.channel.id) !== String(process.env.TORBOX_CHANNEL_ID || "")) return;

    const db = client.db;
    if (!db) return;

    if (!torbox.isConfigured()) {
      await message.delete().catch(() => {});
      await sendWarning(message.channel, "⚠️ TorBox no está configurado (`TORBOX_API_KEY` falta en el `.env`).");
      return;
    }

    const mention = `<@${message.author.id}>`;

    // 1) Adjuntos .torrent (se descargan antes de borrar el mensaje).
    const torrentAttachments = listAttachments(message).filter(torbox.isTorrentAttachment);
    const fileItems = [];
    const attachmentErrors = [];
    for (const attachment of torrentAttachments) {
      try {
        const buffer = await downloadTorrentAttachment(attachment);
        fileItems.push({
          kind: "file",
          fileName: attachment.name || attachment.filename || "archivo.torrent",
          buffer,
          hash: torbox.extractTorrentInfoHash(buffer)
        });
      } catch (err) {
        attachmentErrors.push(`${attachment.name || "archivo"}: ${err?.message || "no se pudo leer"}`);
      }
    }

    // 2) Links del mensaje + links del mensaje respondido (reply).
    const replyContent = await fetchReplyContent(message);
    const combinedText = replyContent ? `${message.content || ""}\n${replyContent}` : String(message.content || "");
    const linkItems = torbox.extractLinks(combinedText, 100).map(item => ({ kind: item.type, value: item.value }));
    const totalFound = linkItems.length + fileItems.length;
    const items = [...linkItems, ...fileItems].slice(0, MAX_ITEMS);

    if (items.length === 0) {
      await message.delete().catch(() => {});
      if (attachmentErrors.length) {
        await sendWarning(message.channel, `${mention} No pude leer: ${attachmentErrors.join("; ")}`);
      } else {
        await sendWarning(message.channel, `${mention} este canal solo acepta magnets, links de hosters o archivos \`.torrent\`.`);
      }
      return;
    }

    await message.delete().catch(() => {});
    if (attachmentErrors.length) {
      await sendWarning(message.channel, `${mention} No pude leer: ${attachmentErrors.join("; ")}`);
    }
    if (totalFound > MAX_ITEMS) {
      await sendWarning(message.channel, `${mention} Encontré ${totalFound} cosas; solo proceso las primeras ${MAX_ITEMS}.`);
    }

    const username = message.member?.displayName || message.author.username;

    for (const item of items) {
      let payload;
      if (item.kind === "file") {
        payload = { magnet: null, type: "torrent", fileBuffer: item.buffer, fileName: item.fileName, hash: item.hash };
      } else if (item.kind === "web") {
        // Validación local de hosters (lista con caché de 24 h). Si la lista no está disponible,
        // se deja pasar y TorBox decide.
        const check = await torbox.checkHoster(item.value).catch(() => null);
        if (check && !check.supported) {
          await sendWarning(message.channel, describeHostRejection(check, mention));
          continue;
        }
        payload = { magnet: item.value, type: "web" };
      } else {
        payload = { magnet: item.value, type: "torrent" };
      }

      const { job, duplicate } = await torboxDownloads.startJob(db, {
        guildId: message.guild.id,
        channelId: message.channel.id,
        userId: message.author.id,
        username,
        ...payload
      });

      if (duplicate) {
        await sendWarning(message.channel, `${mention} eso ya se está descargando.`);
        continue;
      }

      const embed = toEmbed(torboxDownloads.buildJobEmbedData(job));
      const sent = await message.channel.send({
        embeds: [embed],
        components: job.state === "error" ? [] : [buildCancelRow(job._id)]
      }).catch(() => null);
      if (sent) {
        await torboxDownloads.setMessageId(db, job._id, sent.id);
        if (job.state === "error") scheduleErrorCleanup(db, job._id, sent);
      }
    }
  }
};
