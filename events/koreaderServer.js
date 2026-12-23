import express from "express";
import { EmbedBuilder, AttachmentBuilder } from "discord.js";
import config from "../lib/config.js";

const PORT = config.KOREADER.port;
const HOST = config.KOREADER.host;
const TARGET_CHANNEL_ID = config.KOREADER.novelChannelId;

// Canales distintos para captura de novela vs manga.
// Si no configuras las variables de entorno, ambas caen al mismo canal de arriba.
const SCREENSHOT_CHANNELS = {
  novela: config.KOREADER.novelChannelId,
  manga: config.KOREADER.mangaChannelId || config.KOREADER.novelChannelId,
};

const MAX_TEXT_LENGTH = 1800; // deja margen dentro del límite de 4096 de un embed
const MAX_IMAGE_MB = 8; // límite de subida normal de Discord (sin Nitro)
const MAX_IMAGE_BYTES = MAX_IMAGE_MB * 1024 * 1024;
const MAX_IMAGE_BASE64_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 8;

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 30;

export function isValidKoreaderToken(token) {
  return typeof token === "string" && /^[a-f0-9]{48}$/i.test(token);
}

function getRequestToken(req) {
  const headerToken = req.get?.("x-koreader-token");
  const bodyToken = req.body?.token;
  const candidate = headerToken || bodyToken;
  return isValidKoreaderToken(candidate) ? candidate : null;
}

export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) return { mime: "image/png", ext: "png" };
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (buffer.subarray(0, 6).toString("ascii") === "GIF87a" || buffer.subarray(0, 6).toString("ascii") === "GIF89a") {
    return { mime: "image/gif", ext: "gif" };
  }
  if (buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

export function decodeScreenshotBase64(imageBase64) {
  if (typeof imageBase64 !== "string") return { error: "missing image", status: 400 };

  const cleaned = imageBase64
    .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "")
    .replace(/\s+/g, "");

  if (!cleaned || cleaned.length > MAX_IMAGE_BASE64_LENGTH) {
    return { error: "image too large", status: 413 };
  }
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    return { error: "invalid image", status: 400 };
  }

  const buffer = Buffer.from(cleaned, "base64");
  if (buffer.byteLength === 0) return { error: "invalid image", status: 400 };
  if (buffer.byteLength > MAX_IMAGE_BYTES) return { error: "image too large", status: 413 };

  const type = detectImageType(buffer);
  if (!type) return { error: "unsupported image format", status: 400 };
  return { buffer, type };
}

function createRateLimiter({ windowMs = RATE_LIMIT_WINDOW_MS, max = RATE_LIMIT_MAX } = {}) {
  const hits = new Map();
  return function rateLimit(req, res, next) {
    const now = Date.now();
    const key = req.ip || req.socket?.remoteAddress || "unknown";

    if (hits.size > 1000) {
      for (const [ip, entry] of hits) {
        if (now >= entry.resetAt) hits.delete(ip);
      }
    }

    let entry = hits.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;

    if (entry.count > max) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      return res.status(429).json({ error: "too many requests" });
    }
    return next();
  };
}

function finitePercent(percent) {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return undefined;
  return Math.max(0, Math.min(100, percent));
}

function cleanText(value, maxLength = 256) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function addMetaFields(embed, { title, author, chapter, percent }) {
  const meta = {
    title: cleanText(title),
    author: cleanText(author),
    chapter: cleanText(chapter),
    percent: finitePercent(percent)
  };
  if (meta.title) embed.addFields({ name: "📖 Libro", value: meta.title, inline: true });
  if (meta.author) embed.addFields({ name: "✍️ Autor", value: meta.author, inline: true });
  if (meta.chapter) embed.addFields({ name: "🔖 Capítulo", value: meta.chapter, inline: true });
  if (meta.percent !== undefined) {
    embed.addFields({ name: "📊 Progreso", value: `${meta.percent.toFixed(1)}%`, inline: true });
  }
}

function buildBaseEmbed({ discordUsername, discordAvatar, footerText }) {
  return new EmbedBuilder()
    .setColor(0x5865F2)
    .setAuthor({
      name: cleanText(discordUsername) || "Usuario desconocido",
      iconURL: discordAvatar || undefined,
    })
    .setFooter({ text: footerText })
    .setTimestamp(new Date());
}

function buildHighlightEmbed({ text, title, author, chapter, percent, discordUsername, discordAvatar }) {
  const embed = buildBaseEmbed({ discordUsername, discordAvatar, footerText: "📱 enviado desde KOReader" })
    .setDescription(`||${text}||`);
  addMetaFields(embed, { title, author, chapter, percent });
  return embed;
}

function buildScreenshotEmbed({ title, author, chapter, percent, discordUsername, discordAvatar }) {
  const embed = buildBaseEmbed({ discordUsername, discordAvatar, footerText: "📱 captura desde KOReader" });
  addMetaFields(embed, { title, author, chapter, percent });
  return embed;
}

async function findToken(client, token) {
  if (!token) return null;
  try {
    return await client.db.findOne({ _id: `koreader-token:${token}`, kind: "koreaderToken" });
  } catch (err) {
    console.error("[koreaderServer] Error consultando token:", err.message);
    return null;
  }
}

export function createKoreaderApp(client) {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "no-store");
    next();
  });

  const rateLimit = createRateLimiter();
  const highlightJson = express.json({ limit: "64kb", strict: true });
  const screenshotJson = express.json({ limit: `${MAX_IMAGE_MB * 1.5}mb`, strict: true });

  app.post("/koreader/highlight", rateLimit, highlightJson, async (req, res) => {
    try {
      const token = getRequestToken(req);
      if (!token) return res.status(401).json({ error: "invalid token" });

      const { text, title, author, chapter, percent } = req.body ?? {};
      if (typeof text !== "string" || !text.trim()) {
        return res.status(400).json({ error: "missing text" });
      }

      const link = await findToken(client, token);
      if (!link) return res.status(401).json({ error: "invalid token" });

      if (!TARGET_CHANNEL_ID) {
        console.error("[koreaderServer] KOREADER_NOVEL_CHANNEL_ID no está configurado.");
        return res.status(503).json({ error: "channel unavailable" });
      }

      const channel = await client.channels.fetch(TARGET_CHANNEL_ID).catch(() => null);
      if (!channel?.isTextBased()) {
        console.error(`[koreaderServer] Channel ${TARGET_CHANNEL_ID} not found or not text-based.`);
        return res.status(503).json({ error: "channel unavailable" });
      }

      const trimmedText = text.trim().slice(0, MAX_TEXT_LENGTH);

      const embed = buildHighlightEmbed({
        text: trimmedText,
        title,
        author,
        chapter,
        percent,
        discordUsername: link.discordUsername,
        discordAvatar: link.discordAvatar,
      });

      await channel.send({ embeds: [embed] });

      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error("[koreaderServer] Error:", err.message);
      return res.status(500).json({ error: "internal error" });
    }
  });

  app.post("/koreader/screenshot", rateLimit, screenshotJson, async (req, res) => {
    try {
      const token = getRequestToken(req);
      if (!token) return res.status(401).json({ error: "invalid token" });

      const { image_base64, title, author, chapter, percent, category, nsfw, spoiler } = req.body ?? {};

      const link = await findToken(client, token);
      if (!link) return res.status(401).json({ error: "invalid token" });

      const channelId = category === "manga" ? SCREENSHOT_CHANNELS.manga : SCREENSHOT_CHANNELS.novela;
      if (!channelId) {
        console.error("[koreaderServer] No hay canal configurado para capturas.");
        return res.status(503).json({ error: "channel unavailable" });
      }

      const decoded = decodeScreenshotBase64(image_base64);
      if (decoded.error) {
        return res.status(decoded.status).json({ error: decoded.error });
      }

      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased()) {
        console.error(`[koreaderServer] Channel ${channelId} not found or not text-based.`);
        return res.status(503).json({ error: "channel unavailable" });
      }

      // Nombre del archivo condicionado por la opción "spoiler" elegida en la Kindle
      const filename = spoiler ? `SPOILER_screenshot.${decoded.type.ext}` : `screenshot.${decoded.type.ext}`;
      const attachment = new AttachmentBuilder(decoded.buffer, { name: filename });

      // Personalizamos el Embed según si es NSFW o no
      const embedColor = nsfw ? 0xED4245 : 0x5865F2; // Rojo Discord vs Azul clásico
      const footerLabel = nsfw ? "🔞 Captura NSFW desde KOReader" : "📱 captura desde KOReader";

      const embed = buildBaseEmbed({
        discordUsername: link.discordUsername,
        discordAvatar: link.discordAvatar,
        footerText: footerLabel
      }).setColor(embedColor);

      if (nsfw) {
        embed.setTitle("⚠️ ALERTA: Contenido Adulto / Sensible (NSFW) ⚠️");
      }

      addMetaFields(embed, { title, author, chapter, percent });

      await channel.send({ embeds: [embed], files: [attachment] });

      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error("[koreaderServer] screenshot error:", err.message);
      return res.status(500).json({ error: "internal error" });
    }
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === "entity.too.large") {
      return res.status(413).json({ error: "payload too large" });
    }
    if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
      return res.status(400).json({ error: "invalid json" });
    }
    console.error("[koreaderServer] Error no controlado:", err?.message || err);
    return res.status(500).json({ error: "internal error" });
  });

  app.use((req, res) => res.status(404).json({ error: "not found" }));

  return app;
}

function startKoreaderServer(client) {
  const app = createKoreaderApp(client);
  const server = app.listen(PORT, HOST, () => {
    console.log(`[koreaderServer] Listening on ${HOST}:${PORT}`);
  });
  server.on("error", (err) => {
    client.koreaderServerStarted = false;
    console.error("[koreaderServer] Error del servidor:", err.message);
  });
  client.koreaderServer = server;
  return server;
}

export default {
  name: "clientReady",
  once: true,

  execute(client) {
    if (client.koreaderServerStarted) return;
    client.koreaderServerStarted = true;
    startKoreaderServer(client);
  },
};
