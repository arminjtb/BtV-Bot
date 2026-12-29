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

test("torbox: startJob encola y createRemoteJob sube el .torrent a TorBox y guarda fileName/hash", async () => {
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
      async insertOne(doc) { docs.push(doc); return { insertedId: doc._id }; },
      async updateOne(filter, update) {
        const doc = docs.find(d => d._id === filter._id);
        if (doc) Object.assign(doc, update.$set || {});
        return { matchedCount: doc ? 1 : 0 };
      }
    };
    const buffer = Buffer.from("d4:infod4:name4:testee");
    const result = await torboxDownloads.startJob(db, {
      guildId: "g", channelId: "c", userId: "u", username: "Tester",
      type: "torrent", fileBuffer: buffer, fileName: "cosa.torrent", hash: "bb".repeat(20)
    });
    assert.equal(result.duplicate, false);
    assert.equal(result.job.state, "queued");
    assert.equal(calls.length, 0);
    assert.equal(docs.length, 1);

    // La cola la consume después: createRemoteJob hace la llamada real a TorBox.
    const created = await torboxDownloads.createRemoteJob(db, result.job);
    assert.equal(created.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].filename, "cosa.torrent");
    assert.equal(created.job.state, "downloading");
    assert.equal(created.job.remoteId, 42);
    assert.equal(created.job.fileName, "cosa.torrent");
    assert.equal(created.job.name, "cosa");
    assert.equal(created.job.hash, "aa".repeat(20));
    assert.equal(docs.length, 1);

    // Mismo archivo otra vez (mismo hash) → duplicado, sin crear otro job.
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
  assert.equal(docs.get(TORBOX_INTRO_ID).version, 4);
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

// ─── Cola, límites de TorBox y reintentos (29 dic 2026) ─────────────────────

function makeMemoryDb() {
  const docs = new Map();
  function matches(doc, filter = {}) {
    for (const [key, cond] of Object.entries(filter)) {
      if (key === "$or") {
        if (!cond.some(sub => matches(doc, sub))) return false;
        continue;
      }
      const value = doc[key];
      if (cond === null) {
        if (value != null) return false;
        continue;
      }
      if (cond && typeof cond === "object" && !(cond instanceof Date)) {
        if ("$ne" in cond && value === cond.$ne) return false;
        if ("$exists" in cond) {
          if (cond.$exists ? value === undefined : value !== undefined) return false;
        }
        if ("$lte" in cond) {
          if (value == null) return false;
          const a = value instanceof Date ? value.getTime() : value;
          const b = cond.$lte instanceof Date ? cond.$lte.getTime() : cond.$lte;
          if (!(a <= b)) return false;
        }
        continue;
      }
      if (value !== cond) return false;
    }
    return true;
  }
  return {
    docs,
    async findOne(filter) {
      for (const d of docs.values()) if (matches(d, filter)) return d;
      return null;
    },
    async insertOne(doc) { docs.set(doc._id, doc); return { insertedId: doc._id }; },
    async updateOne(filter, update) {
      let doc = null;
      for (const d of docs.values()) if (matches(d, filter)) { doc = d; break; }
      if (!doc) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(doc, update.$set || {});
      for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (Number(doc[k]) || 0) + v;
      return { matchedCount: 1, modifiedCount: 1 };
    },
    find(filter) {
      const list = [...docs.values()].filter(d => matches(d, filter));
      const cursor = {
        sort(spec) {
          const [[field, dir]] = Object.entries(spec);
          const val = x => (x[field] instanceof Date ? x[field].getTime() : x[field]);
          list.sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * (dir || 1));
          return cursor;
        },
        limit(n) { list.splice(n); return cursor; },
        async toArray() { return list.map(d => ({ ...d })); }
      };
      return cursor;
    }
  };
}

function makeFakeClient(db) {
  const channels = new Map();
  function addChannel(id) {
    const store = new Map();
    let seq = 0;
    const ch = {
      id,
      sent: [],
      store,
      isTextBased: () => true,
      async send(payload) {
        seq += 1;
        const msg = {
          id: `msg-${seq}`,
          payload,
          edits: [],
          deleted: false,
          async edit(p) { this.edits.push(p); this.payload = p; return this; },
          async delete() { this.deleted = true; }
        };
        ch.sent.push(msg);
        store.set(msg.id, msg);
        return msg;
      },
      messages: { async fetch(id) { return store.get(id) || null; } }
    };
    channels.set(id, ch);
    return ch;
  }
  return {
    db,
    addChannel,
    channels: { async fetch(id) { return channels.get(id) || null; } }
  };
}

test("torbox: isRemoteFinished no da por terminado un webdl en processing y detecta fallos", () => {
  const processing = { download_state: "processing", download_present: true, download_finished: true, progress: 1 };
  assert.equal(torboxDownloads.isRemoteFinished(processing, "web"), false);
  assert.equal(torboxDownloads.isRemoteFinished({ download_state: "completed", download_present: true, progress: 1 }, "web"), true);
  assert.equal(torboxDownloads.isRemoteFinished({ download_state: "expired", download_present: false, progress: 1 }, "web"), false);
  assert.equal(torboxDownloads.isRemoteFinished({ download_state: "downloading", download_present: true, progress: 0.4 }, "web"), false);
  assert.equal(torboxDownloads.isRemoteFinished({ download_state: "uploading (no peers)", download_present: true, download_finished: true }, "torrent"), true);
  assert.equal(torboxDownloads.isRemoteFailed({ download_state: "expired" }), true);
  assert.equal(torboxDownloads.isRemoteFailed({ download_state: "failed (Mediafire Download)" }), true);
  assert.equal(torboxDownloads.isRemoteFailed({ download_state: "completed" }), false);
});

test("torbox: errores de creación se clasifican (ACTIVE_LIMIT, hoster, 5xx con backoff)", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  const active = torboxDownloads.classifyCreateFailure({ message: "x", torboxCode: "ACTIVE_LIMIT", httpStatus: 429 }, 1, now);
  assert.equal(active.retryable, true);
  assert.equal(active.queueReason, "active_limit");
  assert.equal(active.nextAttemptAt.getTime() - now.getTime(), 60000);

  const rate = torboxDownloads.classifyCreateFailure({ message: "slow", torboxCode: "RATE_LIMIT_EXCEEDED", httpStatus: 429, retryAfterSec: 120 }, 1, now);
  assert.equal(rate.queueReason, "rate_limit");
  assert.equal(rate.nextAttemptAt.getTime() - now.getTime(), 120000);

  const host = torboxDownloads.classifyCreateFailure({ message: "daily", torboxCode: "DOWNLOAD_LIMIT_REACHED", httpStatus: 429 }, 1, now);
  assert.equal(host.queueReason, "host_limit");
  assert.equal(host.nextAttemptAt.getTime() - now.getTime(), 24 * 3600 * 1000);

  const perm = torboxDownloads.classifyCreateFailure({ message: "big", torboxCode: "DOWNLOAD_TOO_LARGE", httpStatus: 400 }, 1, now);
  assert.equal(perm.retryable, false);

  const transient1 = torboxDownloads.classifyCreateFailure({ message: "TorBox respondió 500", httpStatus: 500 }, 1, now);
  assert.equal(transient1.retryable, true);
  assert.equal(transient1.queueReason, "transient");
  assert.equal(transient1.nextAttemptAt.getTime() - now.getTime(), 10000);

  const transient2 = torboxDownloads.classifyCreateFailure({ message: "500", httpStatus: 500 }, 2, now);
  assert.equal(transient2.nextAttemptAt.getTime() - now.getTime(), 30000);

  const exhausted = torboxDownloads.classifyCreateFailure(
    { message: "500", httpStatus: 500 },
    torboxDownloads.CREATE_TRANSIENT_DELAYS_SEC.length,
    now
  );
  assert.equal(exhausted.retryable, false);
});

test("torbox: reintentos de link con backoff y ventana de 24 h", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  const first = torboxDownloads.classifyLinkFailure({ message: "404", httpStatus: 404 }, 1, now, {});
  assert.equal(first.retryable, true);
  assert.equal(first.nextAttemptAt.getTime() - now.getTime(), 15000);

  const slow = torboxDownloads.classifyLinkFailure({ message: "404", httpStatus: 404, retryAfterSec: 300 }, 1, now, {});
  assert.equal(slow.nextAttemptAt.getTime() - now.getTime(), 300000);

  const perm = torboxDownloads.classifyLinkFailure({ message: "bad", httpStatus: 403 }, 1, now, {});
  assert.equal(perm.retryable, false);

  const expiredJob = { linkDeadlineAt: new Date(now.getTime() - 1000) };
  const late = torboxDownloads.classifyLinkFailure({ message: "404", httpStatus: 404 }, 3, now, expiredJob);
  assert.equal(late.retryable, false);

  const atDeadline = torboxDownloads.classifyLinkFailure({ message: "404", httpStatus: 404 }, 3, now, { linkDeadlineAt: now });
  assert.equal(atDeadline.retryable, false);
});

test("torbox: cola de creación con ACTIVE_LIMIT mantiene el job y lo reprograma", async () => {
  const original = torbox.createWebDownload;
  try {
    const db = makeMemoryDb();
    const now = new Date(Date.now() + 5000);
    const { job } = await torboxDownloads.startJob(db, {
      guildId: "g", channelId: "c", userId: "u", username: "Tester",
      type: "web", magnet: "https://hoster.example/a.rar"
    });
    const due = await torboxDownloads.nextQueuedJob(db, now);
    assert.equal(due._id, job._id);

    torbox.createWebDownload = async () => {
      const err = new Error("Max active downloads reached");
      err.torboxCode = "ACTIVE_LIMIT";
      err.httpStatus = 429;
      throw err;
    };
    const result = await torboxDownloads.createRemoteJob(db, job);
    assert.equal(result.ok, false);
    const failure = torboxDownloads.classifyCreateFailure(result.error, 1, now);
    const updated = await torboxDownloads.recordCreateFailure(db, job, failure, now);
    assert.equal(updated.state, "queued");
    assert.equal(updated.queueReason, "active_limit");
    assert.equal(updated.done, false);
    assert.equal(updated.nextAttemptAt.getTime(), now.getTime() + 60000);
    assert.equal(await torboxDownloads.nextQueuedJob(db, now), null);
    assert.ok(await torboxDownloads.nextQueuedJob(db, new Date(now.getTime() + 61000)));

    // Cuando ya hay cupo, la cola lo crea en TorBox.
    torbox.createWebDownload = async () => ({ webdownload_id: 777 });
    const job2 = db.docs.get(job._id);
    job2.nextAttemptAt = now;
    const okResult = await torboxDownloads.createRemoteJob(db, job2);
    assert.equal(okResult.ok, true);
    assert.equal(okResult.job.remoteId, 777);
    assert.equal(okResult.job.state, "downloading");
    assert.equal(okResult.job.error, null);
  } finally {
    torbox.createWebDownload = original;
  }
});

test("torbox: recordLinkFailure reintenta y retryJob rearma error/link", async () => {
  const db = makeMemoryDb();
  const now = new Date("2026-12-29T12:00:00Z");
  const { job } = await torboxDownloads.startJob(db, {
    guildId: "g", channelId: "c", userId: "u", username: "Tester",
    type: "web", magnet: "https://hoster.example/a.rar"
  });
  const pending = await torboxDownloads.markLinkPending(db, job, { id: 5, name: "a.rar", size: 1234 }, now);
  assert.equal(pending.state, "link_pending");
  assert.equal(pending.linkDeadlineAt.getTime(), now.getTime() + torboxDownloads.LINK_RETRY_WINDOW_MS);
  assert.equal(pending.progress, 1);

  const failure = torboxDownloads.classifyLinkFailure({ message: "404", httpStatus: 404 }, 1, now, pending);
  const retry = await torboxDownloads.recordLinkFailure(db, pending, failure, now);
  assert.equal(retry.state, "link_pending");
  assert.equal(retry.linkAttempts, 1);
  assert.equal(retry.nextLinkAt.getTime(), now.getTime() + 15000);
  assert.equal(retry.done, false);

  const timeout = { ...retry, linkDeadlineAt: new Date(now.getTime() - 1) };
  const finalFailure = torboxDownloads.classifyLinkFailure({ message: "404", httpStatus: 404 }, 2, now, timeout);
  const errored = await torboxDownloads.recordLinkFailure(db, timeout, finalFailure, now);
  assert.equal(errored.state, "error");
  assert.equal(errored.done, true);
  assert.equal(errored.canRetry, true);

  const rearmed = await torboxDownloads.retryJob(db, errored, now);
  assert.equal(rearmed.state, "link_pending");
  assert.equal(rearmed.done, false);
  assert.equal(rearmed.linkAttempts, 0);
  assert.equal(rearmed.nextLinkAt.getTime(), now.getTime());
});

test("torbox: matchRemote encuentra webdl por URL original y requestDownloadUrl elige zip/file_id", async () => {
  const job = { type: "web", remoteId: null, magnet: "https://h/a" };
  assert.equal(torboxDownloads.matchRemote(job, [{ id: 5, original_url: "https://h/a" }]).id, 5);

  const original = torbox.requestWebDownloadLink;
  const calls = [];
  torbox.requestWebDownloadLink = async (args) => { calls.push(args); return "u"; };
  try {
    await torboxDownloads.requestDownloadUrl(job, { id: 5, files: [{ id: 0 }] });
    await torboxDownloads.requestDownloadUrl(job, { id: 5, files: [{ id: 1 }, { id: 2 }] });
    await torboxDownloads.requestDownloadUrl(job, { id: 5, files: [] });
    assert.deepEqual(calls[0], { webId: 5, fileId: 0 });
    assert.deepEqual(calls[1], { webId: 5, zip: true });
    assert.deepEqual(calls[2], { webId: 5, zip: true });
  } finally {
    torbox.requestWebDownloadLink = original;
  }
});

test("torbox: tarjetas de cola, espera de link y error con botón", () => {
  const queued = torboxDownloads.buildJobEmbedData({
    type: "web", username: "T", state: "queued", queueReason: "active_limit",
    nextAttemptAt: new Date(Date.now() + 60000), error: "Max active downloads", name: "a.rar"
  });
  assert.match(queued.description, /lugar libre/);
  assert.match(queued.description, /<t:\d+:R>/);

  const pending = torboxDownloads.buildJobEmbedData({
    type: "web", username: "T", state: "link_pending", linkAttempts: 2,
    nextLinkAt: new Date(Date.now() + 300000), error: "404", name: "a.rar"
  });
  assert.match(pending.title, /⏳/);
  assert.match(pending.description, /Intento 3/);

  const err = torboxDownloads.buildJobEmbedData({
    type: "web", username: "T", state: "error", error: "Max active downloads reached",
    errorCode: "ACTIVE_LIMIT", canRetry: true, name: "a.rar"
  });
  assert.match(err.description, /descargas activas/);
  assert.match(err.description, /Reintentar/);
});

test("torbox: cola + poller completo — processing no finaliza, 404 reintenta y luego entrega el link con botón", async () => {
  const { processQueue, pollJobs, _resetQueueState } = await import("../events/torboxPoller.js");
  const prevKey = process.env.TORBOX_API_KEY;
  process.env.TORBOX_API_KEY = "test-key";
  _resetQueueState();

  const originals = {
    createWebDownload: torbox.createWebDownload,
    getWebDownloadList: torbox.getWebDownloadList,
    requestWebDownloadLink: torbox.requestWebDownloadLink
  };

  try {
    const db = makeMemoryDb();
    const client = makeFakeClient(db);
    const channel = client.addChannel("ch-torbox");

    // 1) Subida: el job queda en cola y se publica la tarjeta.
    const { job } = await torboxDownloads.startJob(db, {
      guildId: "g", channelId: "ch-torbox", userId: "u1", username: "Tester",
      type: "web", magnet: "https://hoster.example/a.rar"
    });
    const initial = await channel.send({
      embeds: [{ title: "x" }],
      components: []
    });
    await torboxDownloads.setMessageId(db, job._id, initial.id);
    assert.equal(job.state, "queued");

    // 2) La cola lo crea en TorBox.
    torbox.createWebDownload = async () => ({ webdownload_id: 100 });
    await processQueue(client);
    let saved = db.docs.get(job._id);
    assert.equal(saved.state, "downloading");
    assert.equal(saved.remoteId, 100);
    assert.equal(initial.edits.length, 1);

    // 3) TorBox sigue en "processing" (aunque progress=1 y download_present=true): NO se finaliza.
    torbox.getWebDownloadList = async () => ([{
      id: 100, name: "a.rar", size: 5000, download_state: "processing",
      download_present: true, download_finished: true, progress: 1, files: [{ id: 0 }]
    }]);
    let linkCalls = 0;
    torbox.requestWebDownloadLink = async () => { linkCalls += 1; return "https://cdn.example/a"; };
    await pollJobs(client);
    saved = db.docs.get(job._id);
    assert.equal(linkCalls, 0);
    assert.equal(saved.state, "processing");
    assert.equal(saved.done, false);
    assert.equal(channel.sent.length, 1, "no debe mandar tarjeta final todavía");

    // 4) TorBox completa; el primer requestdl da 404 → queda link_pending con reintento futuro.
    let listState = "completed";
    torbox.getWebDownloadList = async () => ([{
      id: 100, name: "a.rar", size: 5000, download_state: listState,
      download_present: true, download_finished: true, progress: 1, files: [{ id: 0 }]
    }]);
    torbox.requestWebDownloadLink = async () => {
      linkCalls += 1;
      const err = new Error("Request failed with status code 404");
      err.httpStatus = 404;
      throw err;
    };
    await pollJobs(client);
    saved = db.docs.get(job._id);
    assert.equal(linkCalls, 1);
    assert.equal(saved.state, "link_pending");
    assert.equal(saved.linkAttempts, 1);
    assert.equal(saved.done, false);
    assert.ok(saved.nextLinkAt.getTime() > Date.now(), "reintento programado al futuro");

    // Aún no toca el reintento → pollJobs no vuelve a pedir el link.
    await pollJobs(client);
    assert.equal(linkCalls, 1);

    // 5) Ya toca y esta vez TorBox responde el link → tarjeta final con mención y botón Nuevo link.
    saved.nextLinkAt = new Date(Date.now() - 1000);
    torbox.requestWebDownloadLink = async (args) => {
      linkCalls += 1;
      assert.deepEqual(args, { webId: 100, fileId: 0 });
      return "https://cdn.example/file?token=abc";
    };
    await pollJobs(client);
    saved = db.docs.get(job._id);
    assert.equal(linkCalls, 2);
    assert.equal(saved.done, true);
    assert.equal(saved.state, "completed");
    assert.equal(saved.downloadUrl, "https://cdn.example/file?token=abc");
    assert.equal(initial.deleted, true, "la tarjeta de progreso se reemplaza");
    const finalMsg = channel.sent[1];
    assert.equal(finalMsg.payload.content, "<@u1>");
    assert.match(finalMsg.payload.embeds[0].data.footer.text, /Nuevo link/);
    assert.equal(finalMsg.payload.components[0].components[0].data.custom_id, `torboxLink:${job._id}`);
  } finally {
    torbox.createWebDownload = originals.createWebDownload;
    torbox.getWebDownloadList = originals.getWebDownloadList;
    torbox.requestWebDownloadLink = originals.requestWebDownloadLink;
    if (prevKey == null) delete process.env.TORBOX_API_KEY;
    else process.env.TORBOX_API_KEY = prevKey;
    _resetQueueState();
  }
});

