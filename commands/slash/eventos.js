import { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } from "discord.js";
import featureToggles from "../../lib/featureToggles.js";
import ntToggle from "../../lib/nihongoTrackerToggle.js";
import characters from "../../lib/characters.js";
import { isBotAdmin } from "../../lib/adminAuth.js";

const FEATURE_KEYS = featureToggles.FEATURE_KEYS;

function formatDuration(ms) {
  if (!ms || ms <= 0) return "0 min";
  const totalMinutes = Math.round(ms / 60000);
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
}

function challengeLabel(challenge) {
  if (!challenge) return null;
  const units = {
    episodes: "episodios",
    pages: "páginas",
    chars: "caracteres",
    minutes: "minutos"
  };
  const typeLabels = {
    anime: "anime",
    manga: "manga",
    vn: "novela visual",
    reading: "lectura"
  };
  const unit = units[challenge.unit] || challenge.unit;
  const amount = Number(challenge.amount || 0).toLocaleString("es-MX");
  const type = typeLabels[challenge.contentType] || challenge.contentType;
  const tag = challenge.tag && challenge.tag !== "general" ? ` (tag \`${challenge.tag}\`)` : "";
  return `${amount} ${unit} de ${type}${tag}`;
}

async function getActiveEventSafe(client) {
  if (!client?.db) return null;
  try {
    return await characters.getActiveEvent(client.db);
  } catch {
    return null;
  }
}

function featureStatusLine(name) {
  const enabled = featureToggles.isEnabled(name);
  if (!enabled) return "🔴 Desactivado";
  if (!ntToggle.isEnabled()) return "🟡 Activado, pero bloqueado porque `/nt-api` está apagado";
  return "🟢 Activado";
}

async function buildStatusEmbed(client) {
  const ntEnabled = ntToggle.isEnabled();
  const embed = new EmbedBuilder()
    .setColor(ntEnabled ? 0x5865F2 : 0x6B7280)
    .setTitle("⚙️ Eventos del bot")
    .setDescription(
      "Interruptores independientes para **logs** y **personajes**.\n" +
      "El estado se guarda en Mongo y se recuerda al reiniciar.\n\n" +
      (ntEnabled
        ? "Interruptor maestro `/nt-api`: 🟢 activado."
        : "Interruptor maestro `/nt-api`: 🔴 apagado (bloquea todo lo que use la API, aunque el evento esté activado).")
    );

  for (const name of FEATURE_KEYS) {
    const def = featureToggles.FEATURE_DEFS[name];
    embed.addFields({
      name: def.label,
      value: `${featureStatusLine(name)}\n${def.description}`,
      inline: false
    });
  }

  const active = await getActiveEventSafe(client);
  if (active) {
    const deadline = Math.floor(new Date(active.deadline).getTime() / 1000);
    const frozen = !featureToggles.isEnabled("personajes");
    embed.addFields({
      name: "🎭 Evento de personaje activo",
      value:
        `**${active.characterName}** de *${active.workTitle}*\n` +
        `Reto: ${challengeLabel(active.challenge) || "—"}\n` +
        `Termina <t:${deadline}:R>${frozen ? " · ⏸️ pausado (personajes desactivado)" : ""}`,
      inline: false
    });
  } else {
    embed.addFields({ name: "🎭 Evento de personaje activo", value: "Ninguno en este momento.", inline: false });
  }

  embed.setFooter({
    text: "/eventos solo controla logs y personajes. /nt-api sigue siendo el interruptor maestro de la API."
  });
  return embed;
}

function buildFeatureEmbed(name, { changed, before, resumeAfterMs, extra }) {
  const def = featureToggles.FEATURE_DEFS[name];
  const enabled = featureToggles.isEnabled(name);
  const ntEnabled = ntToggle.isEnabled();
  const color = !enabled ? 0xED4245 : ntEnabled ? 0x57F287 : 0xF59E0B;

  const lines = [];
  lines.push(changed ? `Estado: ${before ? "ON" : "OFF"} → ${enabled ? "ON" : "OFF"}` : "Sin cambios.");
  if (ntEnabled) {
    lines.push(enabled ? "Se ejecutará normalmente." : "Queda en pausa hasta que lo vuelvas a activar.");
  } else {
    lines.push("⚠️ `/nt-api` está apagado, así que el evento no correrá aunque esté activado.");
  }

  if (enabled && changed && resumeAfterMs > 0) {
    lines.push(`Estuvo pausado ${formatDuration(resumeAfterMs)}.`);
  }

  if (extra) lines.push(extra);

  lines.push("*Este estado se guarda en Mongo y sobrevive reinicios.*");

  return new EmbedBuilder()
    .setColor(color)
    .setTitle(`${enabled ? "🟢" : "🔴"} ${def.label}: ${enabled ? "activado" : "desactivado"}`)
    .setDescription(lines.join("\n"));
}

export default {
  data: new SlashCommandBuilder()
    .setName("eventos")
    .setDescription("Activa o desactiva los logs del club y los eventos de personajes (persistente)")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption(o =>
      o.setName("evento")
        .setDescription("Evento a controlar. Sin elegir, muestra el estado de ambos")
        .addChoices(
          { name: "Logs del club", value: "logs" },
          { name: "Eventos de personajes", value: "personajes" }
        )
    )
    .addStringOption(o =>
      o.setName("accion")
        .setDescription("Activar, desactivar o ver estado. Sin elegir, alterna")
        .addChoices(
          { name: "Activar", value: "on" },
          { name: "Desactivar", value: "off" },
          { name: "Ver estado", value: "status" }
        )
    ),

  async execute(interaction) {
    if (!isBotAdmin(interaction)) {
      return interaction.reply({ content: "No tienes permiso para usar este comando.", flags: 64 });
    }

    const name = interaction.options.getString("evento");
    const action = interaction.options.getString("accion");

    if (!name || !FEATURE_KEYS.includes(name) || action === "status") {
      const embed = await buildStatusEmbed(interaction.client);
      return interaction.reply({ embeds: [embed], flags: 64 });
    }

    const before = featureToggles.isEnabled(name);
    const desired = action === "on" ? true : action === "off" ? false : !before;
    let result;

    try {
      result = await featureToggles.setEnabled(name, desired, { updatedBy: interaction.user.id });
    } catch (err) {
      console.error("[eventos] No pude guardar el estado:", err.message);
      return interaction.reply({
        content: "No pude guardar el estado en la base de datos. Inténtalo de nuevo.",
        flags: 64
      });
    }

    let extra = null;
    if (result.changed) {
      console.log(
        `[eventos] ${interaction.user.tag}: ${name} ${before ? "ON" : "OFF"} -> ${result.enabled ? "ON" : "OFF"}`
      );

      if (result.enabled && name === "logs") {
        extra = "Al reactivarlo se omitirán los logs viejos que quedaron pendientes durante la pausa.";
      }

      if (result.enabled && name === "personajes" && result.resumeAfterMs > 0) {
        try {
          const extended = await characters.extendActiveEventDeadline(interaction.client.db, result.resumeAfterMs);
          if (extended) {
            const until = Math.floor(new Date(extended.deadline).getTime() / 1000);
            extra = `Se extendió el plazo del evento activo de **${extended.characterName}** por el tiempo pausado; ahora termina <t:${until}:R>.`;
          }
        } catch (err) {
          console.error("[eventos] No pude extender el deadline del evento activo:", err.message);
          extra = "⚠️ No pude extender el plazo del evento activo; revisa los logs.";
        }
      }
    }

    const embed = buildFeatureEmbed(name, {
      changed: result.changed,
      before,
      resumeAfterMs: result.resumeAfterMs,
      extra
    });
    return interaction.reply({ embeds: [embed], flags: 64 });
  },

  buildStatusEmbed,
  buildFeatureEmbed
};
