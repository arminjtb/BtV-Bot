import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import torbox from "../lib/torbox.js";
import torboxDownloads from "../lib/torboxDownloads.js";
import { buildTorboxIntroEmbed, ensureTorboxIntro, TORBOX_INTRO_ID, TORBOX_TOPIC } from "../lib/torboxIntro.js";
import { describeHostRejection } from "../events/torboxUpload.js";

test("torbox: extractLinks acepta magnets y links, deduplica, limpia puntuación y corta a 10", () => {
  const urls = Array.from({ length: 12 }, (_, i) => `https://example.com/file${i}.zip`).join(" ");
  const links = torbox.extractLinks(urls);
  assert.equal(links.length, 10);
  assert.ok(links.every(l => l.type === "web"));

  const mixed = torbox.extractLinks(
    "magnet:?xt=urn:btih:ABCDEF0123456789ABCDEF0123456789ABCDEF01&dn=uno " +
    "magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01&dn=dup " +
    "(https://x.com/a.zip). https://x.com/a.zip https://x.com/b.zip,"
  );
  assert.equal(mixed.length, 3);
  assert.equal(mixed[0].type, "torrent");
  assert.equal(mixed[1].value, "https://x.com/a.zip");
  assert.equal(mixed[2].value, "https://x.com/b.zip");
  assert.equal(torbox.MAX_ITEMS_PER_MESSAGE, 10);
});

test("torbox: extractTorrentInfoHash calcula el SHA-1 del diccionario info", () => {
  const info = "d6:lengthi123e4:name4:teste";
  const torrent = Buffer.from(`d8:announce8:http://x4:info${info}e`);
  const expected = crypto.createHash("sha1").update(Buffer.from(info)).digest("hex");
  assert.equal(torbox.extractTorrentInfoHash(torrent), expected);
  assert.equal(torbox.extractTorrentInfoHash(Buffer.from("no es bencode")), null);
  assert.equal(torbox.extractTorrentInfoHash(Buffer.from("d4:name4:teste")), null);
  assert.equal(torbox.extractTorrentInfoHash(Buffer.alloc(0)), null);
});

test("torbox: isTorrentAttachment detecta por extensión o content-type", () => {
  assert.equal(torbox.isTorrentAttachment({ name: "Ubuntu.torrent" }), true);
  assert.equal(torbox.isTorrentAttachment({ name: "COSA.TORRENT" }), true);
  assert.equal(torbox.isTorrentAttachment({ name: "archivo.bin", contentType: "application/x-bittorrent" }), true);
  assert.equal(torbox.isTorrentAttachment({ name: "foto.png", contentType: "image/png" }), false);
  assert.equal(torbox.isTorrentAttachment(null), false);
});

test("torbox: findHosterForUrl valida dominio, subdominios y estado del hoster", () => {
  const hosters = [
    { name: "MediaFire", domains: ["mediafire.com"], status: true, note: null },
    { name: "Rapidgator", domains: ["rapidgator.net", "rg.to"], status: false, note: "Temporalmente desactivado" }
  ];
  const ok = torbox.findHosterForUrl("https://www.mediafire.com/file/abc/x.zip", hosters);
  assert.equal(ok.supported, true);
  assert.equal(ok.hosterName, "MediaFire");
  assert.equal(ok.host, "www.mediafire.com");

  const sub = torbox.findHosterForUrl("https://sub.mediafire.com/dl", hosters);
  assert.equal(sub.supported, true);

  const off = torbox.findHosterForUrl("https://rapidgator.net/file/123", hosters);
  assert.equal(off.supported, false);
  assert.equal(off.hosterName, "Rapidgator");
  assert.equal(off.note, "Temporalmente desactivado");

  const unknown = torbox.findHosterForUrl("https://not-a-hoster.example/x.bin", hosters);
  assert.equal(unknown.supported, false);
  assert.equal(unknown.hoster, null);
  assert.equal(unknown.host, "not-a-hoster.example");

  const invalid = torbox.findHosterForUrl("no-es-url", hosters);
  assert.equal(invalid.invalid, true);
  assert.equal(invalid.supported, false);
});

test("torbox: mensaje de hoster rechazado incluye la página de hosts", () => {
  const disabled = describeHostRejection({ invalid: false, host: "rapidgator.net", hosterName: "Rapidgator", hoster: {}, supported: false, note: "Temporalmente desactivado" }, "<@1>");
  assert.match(disabled, /Rapidgator/);
  assert.match(disabled, /Temporalmente desactivado/);
  assert.match(disabled, /https:\/\/torbox\.app\/hosters/);
  const unknown = describeHostRejection({ invalid: false, host: "ejemplo.com", hoster: null, hosterName: null, supported: false }, "");
  assert.match(unknown, /ejemplo\.com/);
  assert.match(unknown, /https:\/\/torbox\.app\/hosters/);
});

test("torbox: buildJobEmbedData distingue archivo .torrent de magnet", () => {
  const base = { progress: 0.5, state: "downloading", username: "Tester", size: 1024 * 1024, downloadSpeed: 1024 };
  const fileEmbed = torboxDownloads.buildJobEmbedData({ ...base, type: "torrent", fileName: "Ubuntu.torrent", name: "Ubuntu" });
  assert.equal(fileEmbed.title, "Ubuntu");
  assert.ok(fileEmbed.fields.some(f => f.name === "Tipo" && f.value.includes(".torrent")));
  const magnetEmbed = torboxDownloads.buildJobEmbedData({ ...base, type: "torrent", name: "Magnet" });
  assert.ok(magnetEmbed.fields.some(f => f.name === "Tipo" && f.value.includes("Torrent")));
  const errorEmbed = torboxDownloads.buildJobEmbedData({ type: "web", username: "Tester", state: "error", error: "Host no soportado" });
  assert.match(errorEmbed.title, /Host no soportado|❌/);
});

test("torbox: startJob con archivo .torrent lo sube a TorBox y guarda fileName/hash", async () => {
  const original = torbox.createTorrentFromFile;
  const calls = [];
  torbox.createTorrentFromFile = async (buffer, filename) => {
    calls.push({ buffer, filename });
    return { torrent_id: 42, hash: "aa".repeat(20) };
  };
  try {
    const docs = [];
    const db = {
      async findOne(filter) {
        return docs.find(doc =>
          doc.kind === filter.kind &&
          (filter.done?.$ne !== true || doc.done !== true) &&
          (!filter.type || doc.type === filter.type) &&
          (!filter.hash || doc.hash === filter.hash) &&
          (!filter.fileKey || doc.fileKey === filter.fileKey) &&
          (!filter.magnet || doc.magnet === filter.magnet)
        ) || null;
      },
      async insertOne(doc) { docs.push(doc); return { insertedId: doc._id }; }
    };
    const buffer = Buffer.from("d4:infod4:name4:testee");
    const result = await torboxDownloads.startJob(db, {
      guildId: "g", channelId: "c", userId: "u", username: "Tester",
      type: "torrent", fileBuffer: buffer, fileName: "cosa.torrent", hash: "bb".repeat(20)
    });
    assert.equal(result.duplicate, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].filename, "cosa.torrent");
    assert.equal(result.job.state, "downloading");
    assert.equal(result.job.remoteId, 42);
    assert.equal(result.job.fileName, "cosa.torrent");
    assert.equal(result.job.name, "cosa");
    assert.equal(result.job.hash, "aa".repeat(20));
    assert.equal(docs.length, 1);

    // Mismo archivo otra vez (mismo hash) → duplicado, sin subirlo de nuevo.
    const dup = await torboxDownloads.startJob(db, {
      guildId: "g", channelId: "c", userId: "u", username: "Tester",
      type: "torrent", fileBuffer: buffer, fileName: "cosa.torrent", hash: "aa".repeat(20)
    });
    assert.equal(dup.duplicate, true);
    assert.equal(calls.length, 1);
  } finally {
    torbox.createTorrentFromFile = original;
  }
});

test("torbox: bienvenida explica qué acepta y enlaza la página de hosts", () => {
  const json = buildTorboxIntroEmbed().toJSON();
  assert.match(json.title, /TorBox/);
  assert.match(json.description, /TorBox/);
  const allText = [json.description, ...(json.fields || []).map(f => `${f.name}\n${f.value}`)].join("\n");
  assert.match(allText, /magnets/i);
  assert.match(allText, /\.torrent/);
  assert.match(allText, /https:\/\/torbox\.app\/hosters/);
  assert.match(allText, /10 cosas/);
  assert.match(allText, /Cancelar/);
});

test("torbox: aviso grande prohíbe trackers privados (Avistaz, AnimeBytes)", async () => {
  const { buildTorboxWarningEmbed } = await import("../lib/torboxIntro.js");
  const json = buildTorboxWarningEmbed().toJSON();
  assert.equal(json.color, 0xed4245);
  assert.match(json.description, /NO DESCARGAR TORRENTS DE TRACKERS PRIVADOS/);
  assert.match(json.description, /Avistaz/);
  assert.match(json.description, /AnimeBytes/);
  // El mensaje de bienvenida lleva la info primero y el aviso después.
  const messages = new Map();
  const payloads = [];
  const channel = {
    id: "ch", topic: "x", isTextBased: () => true,
    messages: { async fetch() { return null; } },
    async send(payload) { payloads.push(payload); const m = { id: "m1", pinned: false, async pin() {} }; messages.set(m.id, m); return m; }
  };
  const docs = new Map();
  const db = { async findOne(f) { return docs.get(f._id) || null; }, async updateOne(f, u) { docs.set(f._id, { ...(docs.get(f._id) || {}), ...(u.$set || {}) }); } };
  await ensureTorboxIntro({ db, channels: { async fetch() { return channel; } } }, { channelId: "ch" });
  assert.equal(payloads[0].embeds.length, 2);
  assert.match(payloads[0].embeds[0].toJSON().title, /TorBox/);
  assert.match(payloads[0].embeds[1].toJSON().description, /NO DESCARGAR TORRENTS/);
});

test("torbox: ensureTorboxIntro edita la bienvenida existente si cambia la versión", async () => {
  const docs = new Map([[TORBOX_INTRO_ID, { messageId: "old" }]]); // sin version → v1
  const db = {
    async findOne(f) { return docs.get(f._id) || null; },
    async updateOne(f, u) { docs.set(f._id, { ...(docs.get(f._id) || {}), ...(u.$set || {}) }); }
  };
  const edits = [];
  const oldMessage = {
    id: "old", pinned: true,
    async edit(payload) { edits.push(payload); return this; },
    async pin() { this.pinned = true; }
  };
  let sends = 0;
  const channel = {
    id: "ch", topic: "x", isTextBased: () => true,
    messages: { async fetch(id) { return id === "old" ? oldMessage : null; } },
    async send() { sends += 1; return oldMessage; }
  };
  const res = await ensureTorboxIntro({ db, channels: { async fetch() { return channel; } } }, { channelId: "ch" });
  assert.equal(res.ok, true);
  assert.equal(res.reused, true);
  assert.equal(sends, 0);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].embeds.length, 2);
  assert.match(edits[0].embeds[0].toJSON().title, /TorBox/);
  assert.match(edits[0].embeds[1].toJSON().description, /NO DESCARGAR TORRENTS DE TRACKERS PRIVADOS/);
  assert.equal(docs.get(TORBOX_INTRO_ID).version, 3);
});

test("torbox: ensureTorboxIntro publica una vez, fija, guarda en Mongo y no duplica", async () => {
  const docs = new Map();
  const db = {
    async findOne(filter) { return docs.get(filter._id) || null; },
    async updateOne(filter, update) {
      docs.set(filter._id, { ...(docs.get(filter._id) || {}), ...(update.$set || {}) });
    }
  };
  const messages = new Map();
  const sentPayloads = [];
  const channel = {
    id: "ch",
    topic: null,
    isTextBased: () => true,
    async setTopic(topic) { this.topic = topic; },
    messages: { async fetch(id) { return messages.get(id) || null; } },
    async send(payload) {
      const msg = { id: "m1", payload, pinned: false, async pin() { this.pinned = true; } };
      messages.set(msg.id, msg);
      sentPayloads.push(payload);
      return msg;
    }
  };
  const client = { db, channels: { async fetch() { return channel; } } };

  const first = await ensureTorboxIntro(client, { channelId: "ch" });
  assert.equal(first.ok, true);
  assert.equal(first.reused, false);
  assert.equal(sentPayloads.length, 1);
  assert.equal(docs.get(TORBOX_INTRO_ID).messageId, "m1");
  assert.equal(messages.get("m1").pinned, true);
  assert.equal(channel.topic, TORBOX_TOPIC);

  const second = await ensureTorboxIntro(client, { channelId: "ch" });
  assert.equal(second.ok, true);
  assert.equal(second.reused, true);
  assert.equal(sentPayloads.length, 1);

  // Si borran el mensaje, se vuelve a publicar.
  messages.delete("m1");
  const third = await ensureTorboxIntro(client, { channelId: "ch" });
  assert.equal(third.ok, true);
  assert.equal(third.reused, false);
  assert.equal(sentPayloads.length, 2);
});
