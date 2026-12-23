import { test } from "node:test";
import assert from "node:assert/strict";
import { runWishlistCheck } from "../lib/steamWishlist.js";

const STEAM_ID = "76561197960287930";
const CONFIG = { cc: "MX", apiKey: null, pollMinutes: 360, defaultThreshold: 20 };

class FakeDb {
  constructor() {
    this.docs = new Map();
  }

  seed(doc) {
    this.docs.set(doc._id, structuredClone(doc));
    return this;
  }

  async findOne(query) {
    const doc = this.docs.get(query._id);
    return doc ? structuredClone(doc) : null;
  }

  async updateOne(filter, update, options = {}) {
    let doc = this.docs.get(filter._id);
    const inserted = !doc;

    if (!doc) {
      if (!options.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      doc = { _id: filter._id, ...(update.$setOnInsert || {}) };
      this.docs.set(filter._id, doc);
    }

    if (!inserted && update.$set) {
      doc = { ...doc, ...update.$set };
      this.docs.set(filter._id, doc);
    } else if (inserted) {
      Object.assign(doc, update.$set || {});
    }

    return {
      matchedCount: inserted ? 0 : 1,
      modifiedCount: inserted ? 0 : 1,
      upsertedCount: inserted ? 1 : 0
    };
  }

  async deleteMany(filter) {
    const ids = filter?._id?.$in || [];
    for (const id of ids) this.docs.delete(id);
  }
}

function makeLink(discordId, threshold = 20) {
  return { discordId, steamId: STEAM_ID, threshold };
}

function seedLink(db, discordId, threshold = 20) {
  db.seed({
    _id: `steam-user:${discordId}`,
    kind: "steamUser",
    discordId,
    steamId: STEAM_ID,
    steamName: "Gabe Newell",
    threshold,
    linkedAt: new Date("2025-01-01T00:00:00.000Z")
  });
}

function priceOption(discount) {
  const final = Math.round(1000 * (100 - discount) / 100);
  return {
    discount_pct: String(discount),
    final_price_in_cents: final,
    original_price_in_cents: 1000,
    formatted_final_price: `$${(final / 100).toFixed(2)}`,
    formatted_original_price: "$10.00"
  };
}

function createSteamHttp({ discount100 = 30, discount101 = 10, wishlistMode = "items" } = {}) {
  const calls = [];
  const state = { storeCalls: 0 };
  const http = {
    calls,
    state,
    async get(url, options = {}) {
      calls.push({ url, params: options.params || null });
      if (url.includes("IWishlistService/GetWishlist/v1/")) {
        if (wishlistMode === "private") return { data: { response: {} } };
        return { data: { response: { items: [{ appid: 100 }, { appid: 101 }] } } };
      }
      if (url.includes("IWishlistService/GetWishlistItemCount/v1/")) {
        return { data: { response: { count: wishlistMode === "private" ? 2 : 0 } } };
      }
      if (url.includes("IStoreBrowseService/GetItems/v1/")) {
        state.storeCalls += 1;
        const payload = JSON.parse(options.params.input_json);
        const storeItems = payload.ids.map(({ appid }) => ({
          success: 1,
          appid,
          name: `Juego ${appid}`,
          store_url_path: `app/${appid}/Juego_${appid}`,
          best_purchase_option: priceOption(appid === 100 ? discount100 : discount101)
        }));
        return { data: { response: { store_items: storeItems } } };
      }
      throw new Error(`URL inesperada: ${url}`);
    }
  };
  return http;
}

function makeClient(db, sendImpl) {
  const sent = [];
  const client = {
    db,
    sent,
    users: {
      async fetch(discordId) {
        return {
          id: discordId,
          async send(payload) {
            if (sendImpl) await sendImpl(payload, discordId);
            sent.push(payload);
            return { id: "dm" };
          }
        };
      }
    }
  };
  return client;
}

test("runWishlistCheck: guarda estado, manda DM solo al superar umbral y no repite", async () => {
  const db = new FakeDb();
  seedLink(db, "discord1");
  const http = createSteamHttp({ discount100: 30, discount101: 10 });
  const client = makeClient(db);
  const link = makeLink("discord1");

  const first = await runWishlistCheck(client, link, { config: CONFIG, http });
  assert.equal(first.ok, true);
  assert.equal(first.error, null);
  assert.equal(first.wishlistCount, 2);
  assert.equal(first.deals.length, 1);
  assert.equal(first.deals[0].appId, 100);
  assert.equal(first.deals[0].discountPercent, 30);
  assert.equal(first.sent, true);
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0].embeds.length, 1);

  const stateDoc = db.docs.get("steam-state:discord1");
  assert.equal(stateDoc.kind, "steamWishlistState");
  assert.equal(stateDoc.discordId, "discord1");
  assert.equal(stateDoc.steamId, STEAM_ID);
  assert.equal(stateDoc.items["100"].notifiedDiscount, 30);
  assert.equal(stateDoc.items["100"].lastDiscount, 30);
  assert.ok(stateDoc.items["100"].notifiedAt instanceof Date);
  assert.equal(stateDoc.items["101"].notifiedDiscount, null);
  assert.equal(stateDoc.items["101"].lastDiscount, 10);

  const linkDoc = db.docs.get("steam-user:discord1");
  assert.equal(linkDoc.kind, "steamUser");
  assert.equal(linkDoc.lastError, null);
  assert.equal(linkDoc.wishlistCount, 2);
  assert.ok(linkDoc.lastCheckedAt instanceof Date);
  assert.equal(linkDoc.linkedAt.getTime(), new Date("2025-01-01T00:00:00.000Z").getTime());

  const second = await runWishlistCheck(client, link, { config: CONFIG, http });
  assert.equal(second.ok, true);
  assert.equal(second.deals.length, 0);
  assert.equal(second.sent, false);
  assert.equal(client.sent.length, 1);

  const forced = await runWishlistCheck(client, link, { config: CONFIG, http, forceNotify: true });
  assert.equal(forced.ok, true);
  assert.equal(forced.deals.length, 1);
  assert.equal(forced.sent, true);
  assert.equal(client.sent.length, 2);
  assert.match(client.sent[1].embeds[0].data.title, /Prueba/);
});

test("runWishlistCheck: reutiliza priceCache entre usuarios", async () => {
  const db = new FakeDb();
  seedLink(db, "discord1");
  seedLink(db, "discord2");
  const http = createSteamHttp({ discount100: 30, discount101: 10 });
  const client = makeClient(db);
  const cache = new Map();

  const first = await runWishlistCheck(client, makeLink("discord1"), {
    config: CONFIG,
    http,
    priceCache: cache
  });
  assert.equal(first.ok, true);
  assert.equal(http.state.storeCalls, 1);
  assert.equal(cache.size, 2);
  assert.equal(cache.get("100").discountPercent, 30);

  const second = await runWishlistCheck(client, makeLink("discord2"), {
    config: CONFIG,
    http,
    priceCache: cache
  });
  assert.equal(second.ok, true);
  assert.equal(second.deals.length, 1);
  assert.equal(second.deals[0].appId, 100);
  assert.equal(http.state.storeCalls, 1);
  assert.equal(client.sent.length, 2);
  assert.ok(db.docs.get("steam-state:discord2"));
});

test("runWishlistCheck: si falla el DM revierte lo notificado y permite reintentar", async () => {
  const db = new FakeDb();
  seedLink(db, "discord1");
  const http = createSteamHttp({ discount100: 30, discount101: 10 });

  const failingClient = makeClient(db, async () => {
    throw new Error("DMs cerrados");
  });
  const failed = await runWishlistCheck(failingClient, makeLink("discord1"), { config: CONFIG, http });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "STEAM_DM_FAILED");
  assert.match(failed.error, /DM/);
  assert.equal(failed.deals.length, 1);
  assert.equal(failed.sent, false);
  assert.equal(failingClient.sent.length, 0);

  const stateAfterFail = db.docs.get("steam-state:discord1");
  assert.equal(stateAfterFail.items["100"].notifiedDiscount, null);
  assert.equal(stateAfterFail.items["100"].notifiedAt, null);
  assert.equal(stateAfterFail.items["100"].lastDiscount, 30);
  assert.match(db.docs.get("steam-user:discord1").lastError, /DM/);

  const retryClient = makeClient(db);
  const retried = await runWishlistCheck(retryClient, makeLink("discord1"), { config: CONFIG, http });
  assert.equal(retried.ok, true);
  assert.equal(retried.sent, true);
  assert.equal(retried.deals.length, 1);
  assert.equal(retryClient.sent.length, 1);
  assert.equal(db.docs.get("steam-state:discord1").items["100"].notifiedDiscount, 30);
  assert.equal(db.docs.get("steam-user:discord1").lastError, null);
});

test("runWishlistCheck: wishlist privada devuelve error amable y lo guarda en el vínculo", async () => {
  const db = new FakeDb();
  seedLink(db, "discord1");
  const http = createSteamHttp({ wishlistMode: "private" });
  const client = makeClient(db);

  const result = await runWishlistCheck(client, makeLink("discord1"), { config: CONFIG, http });
  assert.equal(result.ok, false);
  assert.equal(result.code, "STEAM_WISHLIST_PRIVATE");
  assert.match(result.error, /privada/);
  assert.equal(result.sent, false);
  assert.deepEqual(result.deals, []);
  assert.equal(result.wishlistCount, null);
  assert.match(db.docs.get("steam-user:discord1").lastError, /privada/);
  assert.equal(db.docs.get("steam-state:discord1"), undefined);
  assert.equal(client.sent.length, 0);
});
