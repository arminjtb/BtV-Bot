import fs from "fs";
import { SlashCommandBuilder, PermissionFlagsBits } from "discord.js";
import config from "../../lib/config.js";

const UPDATES_FILE = new URL("../../data/updates.md", import.meta.url);
const MAX_CONTENT = 2000;

// Divide el texto en bloques <= 2000 caracteres respetando secciones (---) y líneas.
export function splitUpdateMessage(text, limit = MAX_CONTENT) {
  const normalized = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  if (normalized.length <= limit) return [normalized];

  const sections = normalized.split(/\n(?=---\s*\n)/);
  const chunks = [];
  let current = "";

  const pushCurrent = () => {
    if (current.trim()) chunks.push(current.trim());
    current = "";
  };

  const appendLine = (line) => {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length <= limit) {
      current = candidate;
      return;
    }
    pushCurrent();
    if (line.length <= limit) {
      current = line;
      return;
    }
    // Línea demasiado larga: cortar en trozos de `limit`.
    for (let i = 0; i < line.length; i += limit) {
      chunks.push(line.slice(i, i + limit));
    }
  };

  for (const section of sections) {
    const sectionText = section.trim();
    if (!sectionText) continue;
    if (`${current}\n${sectionText}`.trim().length <= limit) {
      current = current ? `${current}\n${sectionText}` : sectionText;
      continue;
    }
    pushCurrent();
    if (sectionText.length <= limit) {
      current = sectionText;
      continue;
    }
    for (const line of sectionText.split("\n")) appendLine(line);
  }
  pushCurrent();
  return chunks;
}

export function readUpdatesMessage(fileUrl = UPDATES_FILE) {
  return fs.readFileSync(fileUrl, "utf8");
}

export default {
  data: new SlashCommandBuilder()
    .setName("updates")
    .setDescription("Publica las novedades más recientes de Umaru y el servidor")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction) {
    if (String(interaction.user?.id) !== String(config.UMARU.ownerId)) {
      return interaction.reply({ content: "Solo el owner puede usar este comando.", flags: 64 });
    }

    let text;
    try {
      text = readUpdatesMessage();
    } catch (err) {
      console.error("[updates] No pude leer data/updates.md:", err.message);
      return interaction.reply({ content: "❌ No pude cargar las novedades en este momento.", flags: 64 });
    }

    const chunks = splitUpdateMessage(text);
    if (chunks.length === 0) {
      return interaction.reply({ content: "No hay novedades para mostrar ahora mismo.", flags: 64 });
    }

    const payloadFor = content => ({ content, allowedMentions: { parse: [] } });

    if (!interaction.deferred && !interaction.replied) {
      await interaction.reply(payloadFor(chunks[0]));
    } else {
      await interaction.editReply(payloadFor(chunks[0]));
    }
    for (let i = 1; i < chunks.length; i += 1) {
      await interaction.followUp(payloadFor(chunks[i]));
    }
  }
};
