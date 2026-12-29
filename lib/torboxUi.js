// Helpers de presentación (discord.js) para las tarjetas de TorBox: embed + botones según el
// estado del job. Los comparten events/torboxUpload.js, events/torboxPoller.js y los handlers
// de botones.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";

export function toEmbed(data) {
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

export function buildCancelRow(jobId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`torboxCancel:${jobId}`)
      .setLabel("Cancelar")
      .setEmoji("🛑")
      .setStyle(ButtonStyle.Danger)
  );
}

export function buildRetryRow(jobId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`torboxRetry:${jobId}`)
      .setLabel("Reintentar")
      .setEmoji("🔁")
      .setStyle(ButtonStyle.Primary)
  );
}

export function buildFinishedRow(jobId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`torboxLink:${jobId}`)
      .setLabel("Nuevo link")
      .setEmoji("🔗")
      .setStyle(ButtonStyle.Primary)
  );
}

// Botones que van debajo de la tarjeta según el estado del job.
export function componentsForJob(job) {
  if (!job) return [];

  if (job.done) {
    if (job.cancelled) return [];
    if (job.downloadUrl) return [buildFinishedRow(job._id)];
    if (job.canRetry) return [buildRetryRow(job._id)];
    return [];
  }

  if (job.state === "queued" && (job.queueReason === "host_limit" || job.queueReason === "cooldown")) {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`torboxRetry:${job._id}`)
          .setLabel("Reintentar")
          .setEmoji("🔁")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`torboxCancel:${job._id}`)
          .setLabel("Cancelar")
          .setEmoji("🛑")
          .setStyle(ButtonStyle.Danger)
      )
    ];
  }

  if (job.state === "error" && job.canRetry) return [buildRetryRow(job._id)];
  return [buildCancelRow(job._id)];
}
