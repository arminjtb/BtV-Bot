import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";

export const DEFAULT_BOOKMARK_EMOJI = "🔖";
export const BOOKMARK_KIND = "bookmark";
export const BOOKMARK_PREFIX = "bookmark:";

function normalizeEmoji(value) {
  return String(value ?? "").replace(/[\uFE0E\uFE0F]/g, "");
}

export function getBookmarkEmojiConfig(raw = process.env.BOOKMARK_EMOJI) {
  const value = String(raw ?? "").trim() || DEFAULT_BOOKMARK_EMOJI;

  const custom = /^<(a?):([^:>]+):(\d+)>$/.exec(value);
  if (custom) {
    return {
      raw: value,
      kind: "custom",
      name: custom[2],
      id: custom[3],
      animated: custom[1] === "a"
    };
  }

  if (/^\d{15,25}$/.test(value)) {
    return {
      raw: value,
      kind: "custom",
      name: null,
      id: value,
      animated: false
    };
  }

  return {
    raw: value,
    kind: "unicode",
    name: null,
    id: null,
    animated: false
  };
}

export function matchesBookmarkEmoji(emoji, config = getBookmarkEmojiConfig()) {
  if (!emoji || !config) return false;

  if (config.kind === "custom") {
    if (!emoji.id) return false;
    return String(emoji.id) === String(config.id);
  }

  if (emoji.id) return false;
  return normalizeEmoji(emoji.name) === normalizeEmoji(config.raw);
}

export function bookmarkDocId(discordId, messageId) {
  return `${BOOKMARK_PREFIX}${discordId}:${messageId}`;
}

export function buildMessageUrl({ guildId, channelId, messageId }) {
  if (!channelId || !messageId) return null;
  return `https://discord.com/channels/${guildId || "@me"}/${channelId}/${messageId}`;
}

export function buildMessageUrlFromMessage(message) {
  return buildMessageUrl({
    guildId: message.guildId || message.guild?.id || null,
    channelId: message.channelId || message.channel?.id || null,
    messageId: message.id
  });
}

function collectionValues(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (typeof collection.values === "function") return [...collection.values()];
  return [];
}

function authorNameOf(author) {
  return String(
    author?.globalName ||
    author?.displayName ||
    author?.username ||
    author?.tag ||
    "Desconocido"
  );
}

function authorAvatarOf(author) {
  try {
    return author?.displayAvatarURL?.({ extension: "png", size: 128 }) || null;
  } catch {
    return null;
  }
}

export function buildBookmarkRecord(message, discordId, now = new Date()) {
  const timestamp = now instanceof Date ? now : new Date(now);
  const { id, author, content } = message;
  const guildId = message.guildId || message.guild?.id || null;
  const channelId = message.channelId || message.channel?.id || null;
  const messageUrl = buildMessageUrlFromMessage(message);

  return {
    _id: bookmarkDocId(discordId, id),
    kind: BOOKMARK_KIND,
    discordId,
    guildId,
    channelId,
    messageId: id,
    messageUrl,
    authorId: author?.id || null,
    authorName: authorNameOf(author),
    authorAvatar: authorAvatarOf(author),
    contentPreview: String(content || "").replace(/\s+/g, " ").trim().slice(0, 300),
    attachmentCount: collectionValues(message.attachments).length,
    embedCount: collectionValues(message.embeds).length,
    messageCreatedAt: message.createdAt ? new Date(message.createdAt) : null,
    bookmarkedAt: timestamp,
    dmSent: false,
    dmError: null,
    dmStatus: "pending",
    pendingAt: timestamp,
    dmAttempts: 1,
    updatedAt: timestamp
  };
}

export function buildBookmarkDM(message, user, { bookmarkedAt = new Date() } = {}) {
  const authorName = authorNameOf(message.author);
  const avatar = authorAvatarOf(message.author);
  const guildName = message.guild?.name || null;
  const channelName = message.channel?.name || null;
  const channelLabel = channelName ? `#${channelName}` : (message.channelId ? "canal" : null);
  const context = [guildName ? `**${guildName}**` : null, channelLabel]
    .filter(Boolean)
    .join(" · ") || "Discord";

  const url = buildMessageUrlFromMessage(message);
  const content = String(message.content || "").trim();
  const attachments = collectionValues(message.attachments);
  const embeds = collectionValues(message.embeds);
  const stickers = collectionValues(message.stickers);

  const extraLines = [];
  if (attachments.length > 0) {
    const shown = attachments.slice(0, 5).map(attachment => {
      const label = String(attachment.name || "archivo").replace(/[[\]]/g, "");
      return `[${label}](${attachment.url})`;
    });
    const more = attachments.length > 5 ? ` (+${attachments.length - 5} más)` : "";
    extraLines.push(`📎 ${shown.join(" · ")}${more}`);
  }
  if (stickers.length > 0) {
    const names = stickers.map(sticker => sticker.name || "sticker").join(", ");
    extraLines.push(`Sticker: ${names}`);
  }
  if (embeds.length > 0) {
    extraLines.push(`📋 Incluye ${embeds.length} embed(s) original(es).`);
  }

  const extraText = extraLines.join("\n");
  let bodyText = content && extraText
    ? `${content}\n${extraText}`
    : content || extraText || "*(mensaje sin texto)*";

  const header = `En ${context}`;
  const maxDescription = 3900;
  const allowance = maxDescription - header.length - 2;
  if (bodyText.length > allowance) {
    bodyText = allowance > 1 ? `${bodyText.slice(0, allowance - 1)}…` : "";
  }

  const description = bodyText ? `${header}\n\n${bodyText}` : header;
  const timestamp = bookmarkedAt instanceof Date ? bookmarkedAt : new Date(bookmarkedAt);

  const embed = new EmbedBuilder()
    .setColor(0xFEE75C)
    .setTitle("🔖 Mensaje guardado")
    .setDescription(description)
    .setAuthor(avatar ? { name: authorName, iconURL: avatar } : { name: authorName })
    .setFooter({ text: "Libro de marcadores · /bookmarks para ver tu lista" })
    .setTimestamp(timestamp);

  if (url) embed.setURL(url);

  const components = [];
  if (url) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setURL(url)
        .setLabel("Ir al mensaje")
    );
    components.push(row);
  }

  const payload = {
    embeds: [embed],
    allowedMentions: { parse: [] }
  };
  if (components.length > 0) payload.components = components;
  return payload;
}
