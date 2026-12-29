// Mensaje de bienvenida fijado del canal #torbox: explica qué es, qué acepta y enlaza la lista
// de hosters permitidos. Se guarda en Mongo (torbox:intro) para no duplicarlo en cada reinicio y
// se vuelve a publicar si alguien lo borra.
import { EmbedBuilder } from "discord.js";

export const TORBOX_INTRO_ID = "torbox:intro";
export const TORBOX_INTRO_KIND = "torboxIntro";
export const TORBOX_INTRO_VERSION = 4;
export const TORBOX_HOSTERS_URL = "https://torbox.app/hosters";
export const TORBOX_TOPIC = "Descargas rápidas con TorBox: magnets, links de hosters y archivos .torrent · hosts: https://torbox.app/hosters";

// Aviso grande y aparte (embed rojo) para que nadie mande torrents de trackers privados.
export function buildTorboxWarningEmbed() {
  return new EmbedBuilder()
    .setColor(0xed4245)
    .setDescription(
      "# 🚫 NO DESCARGAR TORRENTS DE TRACKERS PRIVADOS\n" +
      "**Como Avistaz o AnimeBytes.**"
    );
}

export function buildTorboxIntroEmbed() {
  return new EmbedBuilder()
    .setColor(0x3b82f6)
    .setTitle("📦 TorBox · descargas rápidas")
    .setDescription(
      "En este canal puedes descargar archivos **muy rápido** con **TorBox**: se bajan en la nube " +
      "y el bot te devuelve un link de descarga directo. Tú mandas el enlace o el archivo y aquí se hace todo."
    )
    .addFields(
      {
        name: "¿Qué puedes mandar?",
        value: [
          "🧲 **Magnets** de torrent",
          "🌐 **Links de hosters** (MediaFire, Mega, 1Fichier, Archive.org…)",
          "📄 **Archivos `.torrent`** adjuntos",
          "📚 Hasta **10 cosas en un mismo mensaje** (también puedes responder a un mensaje con links escribiendo «descarga esto»)."
        ].join("\n"),
        inline: false
      },
      {
        name: "Hosts permitidos",
        value: `Solo funcionan links de hosts soportados por TorBox. Consulta la lista actualizada aquí: [torbox.app/hosters](${TORBOX_HOSTERS_URL})`,
        inline: false
      },
      {
        name: "Cómo funciona",
        value: [
          "Tu mensaje se borra y queda una tarjeta con el **progreso**. Si mandas varios links, van en cola y se procesan de uno en uno.",
          "Al terminar aparece el **link de descarga**. El link dura unas horas; si caduca, pulsa **🔗 Nuevo link** en ese mensaje.",
          "Si TorBox está saturado o falla, el bot reintenta solo (o pulsa **🔁 Reintentar**). También puedes cancelar con **🛑 Cancelar**."
        ].join("\n"),
        inline: false
      }
    )
    .setFooter({ text: "TorBox · BtV" });
}

function buildIntroPayload() {
  return { embeds: [buildTorboxIntroEmbed(), buildTorboxWarningEmbed()], allowedMentions: { parse: [] } };
}

// Publica (si hace falta) el mensaje de bienvenida, lo fija y actualiza el topic del canal.
export async function ensureTorboxIntro(client, options = {}) {
  const channelId = String(options.channelId || process.env.TORBOX_CHANNEL_ID || "");
  const db = client?.db;
  if (!channelId || !db) return { ok: false, reason: "missing" };

  let channel = null;
  try {
    channel = await client.channels?.fetch?.(channelId);
  } catch {}
  if (!channel) channel = client.channels?.cache?.get?.(channelId) || null;
  if (!channel?.isTextBased?.()) return { ok: false, reason: "channel" };

  // Topic del canal (mejor esfuerzo; si al bot le falta permiso, se ignora).
  if (options.topic !== false && typeof channel.setTopic === "function" && channel.topic !== TORBOX_TOPIC) {
    await channel.setTopic(TORBOX_TOPIC).catch(err => {
      console.warn("[torboxIntro] No pude actualizar el topic:", err?.message || err);
    });
  }

  const stored = await db.findOne({ _id: TORBOX_INTRO_ID, kind: TORBOX_INTRO_KIND }).catch(() => null);
  let message = null;
  if (stored?.messageId) {
    message = await channel.messages?.fetch?.(stored.messageId).catch(() => null);
  }
  if (message) {
    // Si cambió el diseño de la bienvenida (p. ej. se añadió el aviso grande), editamos el
    // mensaje existente en vez de publicar otro.
    if (Number(stored?.version || 1) !== TORBOX_INTRO_VERSION) {
      const edited = await message.edit?.(buildIntroPayload()).then(() => true).catch(err => {
        console.warn("[torboxIntro] No pude actualizar la bienvenida:", err?.message || err);
        return false;
      });
      if (edited) {
        await db.updateOne(
          { _id: TORBOX_INTRO_ID },
          { $set: { version: TORBOX_INTRO_VERSION, updatedAt: new Date() } }
        ).catch(() => {});
      }
    }
    if (!message.pinned) await message.pin?.().catch(() => {});
    return { ok: true, messageId: message.id, reused: true };
  }

  const sent = await channel.send(buildIntroPayload()).catch(err => {
    console.warn("[torboxIntro] No pude publicar la bienvenida:", err?.message || err);
    return null;
  });
  if (!sent) return { ok: false, reason: "send" };

  await db.updateOne(
    { _id: TORBOX_INTRO_ID },
    {
      $set: {
        kind: TORBOX_INTRO_KIND,
        channelId,
        messageId: sent.id,
        version: TORBOX_INTRO_VERSION,
        updatedAt: new Date()
      }
    },
    { upsert: true }
  ).catch(err => console.warn("[torboxIntro] No pude guardar el mensaje:", err?.message || err));

  await sent.pin?.().catch(err => {
    console.warn("[torboxIntro] No pude fijar la bienvenida:", err?.message || err);
  });

  return { ok: true, messageId: sent.id, reused: false };
}

export default { TORBOX_INTRO_ID, TORBOX_INTRO_KIND, TORBOX_INTRO_VERSION, TORBOX_HOSTERS_URL, TORBOX_TOPIC, buildTorboxWarningEmbed, buildTorboxIntroEmbed, ensureTorboxIntro };
