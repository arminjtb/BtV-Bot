import { test } from "node:test";
import assert from "node:assert/strict";
import characters from "../lib/characters.js";

class EventDb {
  constructor(docs = []) {
    this.docs = new Map(docs.map(doc => [String(doc._id), structuredClone(doc)]));
  }

  matches(doc, filter) {
    return Object.entries(filter).every(([key, value]) => {
      if (value && typeof value === "object" && !Array.isArray(value)) return true;
      return doc[key] === value;
    });
  }

  async findOne(filter) {
    for (const doc of this.docs.values()) {
      if (this.matches(doc, filter)) return structuredClone(doc);
    }
    return null;
  }

  async updateOne(filter, update, options = {}) {
    let doc = null;
    for (const candidate of this.docs.values()) {
      if (this.matches(candidate, filter)) {
        doc = candidate;
        break;
      }
    }
    if (!doc) {
      if (!options.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      doc = { _id: filter._id, ...(update.$setOnInsert || {}) };
      this.docs.set(String(doc._id), doc);
      Object.assign(doc, update.$set || {});
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    Object.assign(doc, update.$set || {});
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }
}

function activeEvent() {
  return {
    _id: "character-event:test",
    kind: "dailyCharacterEvent",
    status: "active",
    characterId: "character-1",
    characterName: "Erika",
    workTitle: "Obra",
    challenge: { contentType: "anime", amount: 1, unit: "episodes", tag: "general" },
    startAt: new Date("2026-01-01T00:00:00.000Z"),
    deadline: new Date("2026-01-02T00:00:00.000Z")
  };
}

test("completeEvent: solo un proceso puede completar el evento activo", async () => {
  const event = activeEvent();
  const db = new EventDb([
    event,
    { _id: "character-1", kind: "character", claimed: false }
  ]);

  const winnerA = { discordId: "user-a", username: "alice" };
  const winnerB = { discordId: "user-b", username: "bob" };

  assert.equal(await characters.completeEvent(db, event, winnerA), true);
  assert.equal(await characters.completeEvent(db, event, winnerB), false);

  const storedEvent = await db.findOne({ _id: event._id });
  assert.equal(storedEvent.status, "completed");
  assert.equal(storedEvent.winnerDiscordId, "user-a");
  assert.equal((await db.findOne({ _id: "character-1" })).claimed, true);
  const owned = await db.findOne({ _id: "character-owned:character-1" });
  assert.equal(owned.discordId, "user-a");
  assert.equal(owned.eventId, event._id);
});

test("expireEvent: no expira un evento ya completado y no marca al personaje", async () => {
  const event = activeEvent();
  const db = new EventDb([
    event,
    { _id: "character-1", kind: "character", claimed: false }
  ]);

  assert.equal(await characters.completeEvent(db, event, { discordId: "user-a" }), true);
  assert.equal(await characters.expireEvent(db, event), false);
  assert.equal((await db.findOne({ _id: event._id })).status, "completed");
});

test("expireEvent: expira una sola vez el evento activo", async () => {
  const event = activeEvent();
  const db = new EventDb([event, { _id: "character-1", kind: "character", claimed: false }]);

  assert.equal(await characters.expireEvent(db, event), true);
  assert.equal(await characters.expireEvent(db, event), false);

  assert.equal((await db.findOne({ _id: event._id })).status, "expired");
  assert.equal((await db.findOne({ _id: "character-1" })).claimed, false);
});
