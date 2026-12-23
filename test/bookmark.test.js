import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOOKMARK_KIND,
  bookmarkDocId,
  buildBookmarkDM,
  buildBookmarkRecord,
  buildMessageUrl,
  getBookmarkEmojiConfig,
  matchesBookmarkEmoji
} from "../lib/bookmark.js";
import bookmarkEvent from "../events/messageReactionAdd.js";

function makeMessage(overrides = {}) {
  const author = {
    id: "author1",
    username: "alice",
    globalName: "Alice",
    displayAvatarURL: () => "https://cdn.example/avatar.png"
  };
  return {
    id: "111111111111111111",
    guildId: "222222222222222222",
    channelId: "333333333333333333",
    guild: { id: "222222222222222222", name: "Club de Japonés" },
    channel: { id: "333333333333333333", name: "general" },
    author,
    content: "Hola **mundo**",
    attachments: [],
    embeds: [],
    stickers: [],
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides
  };
}

class EventFakeDb {
  constructor() {
    this.docs = new Map();
  }

  async findOne(query) {
    const doc = this.docs.get(query._id);
    return doc ? structuredClone(doc) : null;
  }

  async updateOne(filter, update, options = {}) {
    const existing = this.docs.get(filter._id);
    if (!existing) {
      if (!options.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      this.docs.set(filter._id, { _id: filter._id, ...(update.$set || {}) });
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }

    if (filter.dmSent && Object.prototype.hasOwnProperty.call(filter.dmSent, "$ne")) {
      if (existing.dmSent === filter.dmSent.$ne) {
        return { matchedCount: 1, modifiedCount: 0, upsertedCount: 0 };
      }
    }

    Object.assign(existing, update.$set || {});
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }
}

test("getBookmarkEmojiConfig: unicode, personalizado, animado y por ID", () => {
  assert.deepEqual(getBookmarkEmojiConfig(""), {
    raw: "🔖",
    kind: "unicode",
    name: null,
    id: null,
    animated: false
  });

  assert.deepEqual(getBookmarkEmojiConfig("🔖"), {
    raw: "🔖",
    kind: "unicode",
    name: null,
    id: null,
    animated: false
  });

  assert.deepEqual(getBookmarkEmojiConfig("<:marca:123456789012345678>"), {
    raw: "<:marca:123456789012345678>",
    kind: "custom",
    name: "marca",
    id: "123456789012345678",
    animated: false
  });

  assert.deepEqual(getBookmarkEmojiConfig("<a:marca:123456789012345678>"), {
    raw: "<a:marca:123456789012345678>",
    kind: "custom",
    name: "marca",
    id: "123456789012345678",
    animated: true
  });

  assert.equal(getBookmarkEmojiConfig("123456789012345678").kind, "custom");
  assert.equal(getBookmarkEmojiConfig("123456789012345678").id, "123456789012345678");
});

test("matchesBookmarkEmoji: unicode con/sin variation selector y emoji custom", () => {
  const unicode = getBookmarkEmojiConfig("❤️");
  assert.equal(matchesBookmarkEmoji({ name: "❤️", id: null }, unicode), true);
  assert.equal(matchesBookmarkEmoji({ name: "❤", id: null }, unicode), true);
  assert.equal(matchesBookmarkEmoji({ name: "🔖", id: null }, unicode), false);
  assert.equal(matchesBookmarkEmoji({ name: "❤", id: "123" }, unicode), false);

  const custom = getBookmarkEmojiConfig("<:marca:123456789012345678>");
  assert.equal(matchesBookmarkEmoji({ id: "123456789012345678", name: "marca" }, custom), true);
  assert.equal(matchesBookmarkEmoji({ id: "999", name: "marca" }, custom), false);
  assert.equal(matchesBookmarkEmoji({ id: null, name: "marca" }, custom), false);

  const byId = getBookmarkEmojiConfig("123456789012345678");
  assert.equal(matchesBookmarkEmoji({ id: "123456789012345678" }, byId), true);
  assert.equal(matchesBookmarkEmoji(null, custom), false);
});

test("buildBookmarkRecord y URLs: campos, preview y doc id", () => {
  const now = new Date("2026-03-04T05:06:07.000Z");
  const message = makeMessage({
    content: "  Hola\n\nmundo  ",
    attachments: [{ name: "a.png" }, { name: "b.png" }],
    embeds: [{ title: "uno" }]
  });

  const record = buildBookmarkRecord(message, "user1", now);
  assert.equal(record._id, "bookmark:user1:111111111111111111");
  assert.equal(record._id, bookmarkDocId("user1", "111111111111111111"));
  assert.equal(record.kind, BOOKMARK_KIND);
  assert.equal(record.discordId, "user1");
  assert.equal(record.guildId, "222222222222222222");
  assert.equal(record.channelId, "333333333333333333");
  assert.equal(record.messageId, "111111111111111111");
  assert.equal(
    record.messageUrl,
    "https://discord.com/channels/222222222222222222/333333333333333333/111111111111111111"
  );
  assert.equal(record.authorId, "author1");
  assert.equal(record.authorName, "Alice");
  assert.equal(record.authorAvatar, "https://cdn.example/avatar.png");
  assert.equal(record.contentPreview, "Hola mundo");
  assert.equal(record.attachmentCount, 2);
  assert.equal(record.embedCount, 1);
  assert.equal(record.messageCreatedAt.getTime(), new Date("2026-01-01T00:00:00.000Z").getTime());
  assert.equal(record.bookmarkedAt.getTime(), now.getTime());
  assert.equal(record.dmSent, false);
  assert.equal(record.dmStatus, "pending");
  assert.equal(record.dmAttempts, 1);
  assert.equal(record.updatedAt.getTime(), now.getTime());

  const longRecord = buildBookmarkRecord(makeMessage({ content: "a".repeat(400) }), "user1", now);
  assert.equal(longRecord.contentPreview.length, 300);

  assert.equal(
    buildMessageUrl({ guildId: null, channelId: "c1", messageId: "m1" }),
    "https://discord.com/channels/@me/c1/m1"
  );
  assert.equal(buildMessageUrl({ guildId: "g", channelId: null, messageId: "m" }), null);
});

test("buildBookmarkDM: embed, enlaces, adjuntos, resumen de embeds y botón", () => {
  const message = makeMessage({
    content: "Mensaje importante",
    attachments: [{ name: "foto[1].png", url: "https://cdn.example/foto.png" }],
    embeds: [{ title: "uno" }, { title: "dos" }],
    stickers: [{ name: "Cool" }]
  });

  const payload = buildBookmarkDM(message, { username: "tester" }, {
    bookmarkedAt: new Date("2026-03-04T05:06:07.000Z")
  });

  assert.equal(payload.embeds.length, 1);
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  const data = payload.embeds[0].data;
  assert.equal(data.title, "🔖 Mensaje guardado");
  assert.equal(data.author.name, "Alice");
  assert.equal(data.author.icon_url, "https://cdn.example/avatar.png");
  assert.equal(
    data.url,
    "https://discord.com/channels/222222222222222222/333333333333333333/111111111111111111"
  );
  assert.match(data.description, /Club de Japonés/);
  assert.match(data.description, /#general/);
  assert.match(data.description, /Mensaje importante/);
  assert.match(data.description, /https:\/\/cdn\.example\/foto\.png/);
  assert.match(data.description, /foto1\.png/);
  assert.match(data.description, /Sticker: Cool/);
  assert.match(data.description, /Incluye 2 embed\(s\) original\(es\)/);
  assert.match(data.footer.text, /\/bookmarks/);
  assert.equal(data.timestamp, "2026-03-04T05:06:07.000Z");

  const row = payload.components[0].toJSON();
  assert.equal(row.components[0].label, "Ir al mensaje");
  assert.equal(row.components[0].url, data.url);
  assert.equal(row.components[0].style, 5);
});

test("buildBookmarkDM: mensaje sin texto y truncado a 3900 caracteres", () => {
  const emptyPayload = buildBookmarkDM(makeMessage({ content: "" }), { username: "tester" });
  assert.match(emptyPayload.embeds[0].data.description, /\(mensaje sin texto\)/);

  const huge = buildBookmarkDM(makeMessage({ content: "x".repeat(5000) }), { username: "tester" });
  const description = huge.embeds[0].data.description;
  assert.ok(description.length <= 3900);
  assert.ok(description.endsWith("…"));
});

test("evento messageReactionAdd: guarda bookmark, manda DM y deduplica", async () => {
  const db = new EventFakeDb();
  const sent = [];
  const responses = [];
  const user = {
    id: "user1",
    bot: false,
    async send(payload) {
      sent.push(payload);
      return { id: "dm1" };
    }
  };
  const message = makeMessage({
    async react(emoji) {
      responses.push(emoji);
    }
  });
  const reaction = { emoji: { name: "🔖", id: null }, partial: false, message };
  const client = { db };

  const previousEmoji = process.env.BOOKMARK_EMOJI;
  process.env.BOOKMARK_EMOJI = "🔖";
  try {
    await bookmarkEvent.execute(reaction, user, client);

    assert.equal(sent.length, 1);
    assert.equal(sent[0].embeds.length, 1);
    assert.ok(sent[0].components.length === 1);

    const doc = db.docs.get("bookmark:user1:111111111111111111");
    assert.ok(doc);
    assert.equal(doc.dmSent, true);
    assert.equal(doc.dmStatus, "sent");
    assert.equal(doc.dmError, null);
    assert.ok(doc.dmSentAt instanceof Date);
    assert.equal(responses.length, 0);

    await bookmarkEvent.execute(reaction, user, client);
    assert.equal(sent.length, 1);

    await bookmarkEvent.execute({ ...reaction, emoji: { name: "⭐", id: null } }, user, client);
    assert.equal(sent.length, 1);
    assert.equal(db.docs.size, 1);

    await bookmarkEvent.execute(reaction, { ...user, bot: true }, client);
    assert.equal(sent.length, 1);
  } finally {
    if (previousEmoji === undefined) delete process.env.BOOKMARK_EMOJI;
    else process.env.BOOKMARK_EMOJI = previousEmoji;
  }
});

test("evento messageReactionAdd: emoji custom, ignora DMs y falla DM con ❌ y reintento", async () => {
  const db = new EventFakeDb();
  const responses = [];
  let attempts = 0;
  const user = {
    id: "user2",
    bot: false,
    async send() {
      attempts += 1;
      if (attempts === 1) throw new Error("DMs cerrados");
      return { id: "dm2" };
    }
  };
  const message = makeMessage({
    async react(emoji) {
      responses.push(emoji);
    }
  });
  const customReaction = {
    emoji: { name: "marca", id: "123456789012345678" },
    partial: false,
    message
  };
  const client = { db };

  const previousEmoji = process.env.BOOKMARK_EMOJI;
  process.env.BOOKMARK_EMOJI = "<:marca:123456789012345678>";
  try {
    await bookmarkEvent.execute(customReaction, user, client);

    assert.equal(attempts, 1);
    assert.deepEqual(responses, ["❌"]);
    const failed = db.docs.get("bookmark:user2:111111111111111111");
    assert.equal(failed.dmSent, false);
    assert.equal(failed.dmStatus, "failed");
    assert.match(failed.dmError, /DM/);

    await bookmarkEvent.execute(customReaction, user, client);
    assert.equal(attempts, 2);
    const retried = db.docs.get("bookmark:user2:111111111111111111");
    assert.equal(retried.dmSent, true);
    assert.equal(retried.dmStatus, "sent");
    assert.equal(retried.dmError, null);
    assert.equal(retried.dmAttempts, 2);

    const dmDb = new EventFakeDb();
    const dmMessage = makeMessage({ guildId: null, guild: null });
    await bookmarkEvent.execute(
      { emoji: { name: "marca", id: "123456789012345678" }, partial: false, message: dmMessage },
      user,
      { db: dmDb }
    );
    assert.equal(dmDb.docs.size, 0);
  } finally {
    if (previousEmoji === undefined) delete process.env.BOOKMARK_EMOJI;
    else process.env.BOOKMARK_EMOJI = previousEmoji;
  }
});
