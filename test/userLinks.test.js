import { test } from "node:test";
import assert from "node:assert/strict";
import userLinks from "../lib/userLinks.js";

const {
  LINK_KIND,
  linkDocId,
  legacyLinkFilter,
  migrateLegacyLinks,
  findLink,
  upsertLink,
  setLinkedUsername
} = userLinks;

function matches(doc, query) {
  if (!query || typeof query !== "object") return true;
  for (const [key, cond] of Object.entries(query)) {
    if (key === "$or") {
      if (!cond.some(part => matches(doc, part))) return false;
      continue;
    }
    const value = doc[key];
    if (cond && typeof cond === "object" && !Array.isArray(cond)) {
      if (Object.prototype.hasOwnProperty.call(cond, "$exists")) {
        const exists = Object.prototype.hasOwnProperty.call(doc, key) && value !== undefined;
        if (exists !== cond.$exists) return false;
      }
      if (Object.prototype.hasOwnProperty.call(cond, "$ne")) {
        if (value === cond.$ne) return false;
      }
      if (Object.prototype.hasOwnProperty.call(cond, "$in")) {
        if (!cond.$in.includes(value)) return false;
      }
      continue;
    }
    if (value !== cond) return false;
  }
  return true;
}

class MemoryDb {
  constructor() {
    this.docs = new Map();
  }

  seed(doc) {
    this.docs.set(String(doc._id), structuredClone(doc));
    return this;
  }

  values() {
    return [...this.docs.values()];
  }

  async findOne(query, options = {}) {
    let matchesList = this.values().filter(doc => matches(doc, query));
    if (options.sort?.linkedAt) {
      matchesList = matchesList.sort((a, b) => new Date(b.linkedAt || 0) - new Date(a.linkedAt || 0));
    }
    return matchesList[0] ? structuredClone(matchesList[0]) : null;
  }

  find(query) {
    const list = this.values().filter(doc => matches(doc, query)).map(doc => structuredClone(doc));
    return { toArray: async () => list };
  }

  async updateOne(filter, update, options = {}) {
    const existing = await this.findOne(filter);
    const key = filter._id != null ? String(filter._id) : null;
    if (!existing) {
      if (!options.upsert || key == null) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      const inserted = { _id: filter._id, ...(update.$setOnInsert || {}), ...(update.$set || {}) };
      this.docs.set(key, inserted);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    const current = this.docs.get(key);
    const before = JSON.stringify(current);
    Object.assign(current, update.$set || {});
    return {
      matchedCount: 1,
      modifiedCount: before !== JSON.stringify(current) ? 1 : 0,
      upsertedCount: 0
    };
  }

  async deleteOne(filter) {
    const existing = await this.findOne(filter);
    if (!existing) return { deletedCount: 0 };
    this.docs.delete(String(existing._id));
    return { deletedCount: 1 };
  }

  async deleteMany(query) {
    let deletedCount = 0;
    for (const doc of this.values()) {
      if (matches(doc, query)) {
        this.docs.delete(String(doc._id));
        deletedCount += 1;
      }
    }
    return { deletedCount };
  }
}

test("userLinks: migra documentos legacy y conserva datos canónicos existentes", async () => {
  const db = new MemoryDb()
    .seed({
      _id: "old-object-id",
      discordId: "user1",
      apiKey: "secret-key",
      linkedAt: new Date("2025-01-01T00:00:00.000Z")
    })
    .seed({
      _id: "old-object-id-2",
      discordId: "user2",
      apiKey: "legacy-key",
      nihongoUsername: "legacy-name",
      linkedAt: new Date("2025-02-01T00:00:00.000Z")
    })
    .seed({
      _id: linkDocId("user2"),
      kind: LINK_KIND,
      discordId: "user2",
      nihongoUsername: "canonical-name",
      apiKey: null,
      linkedAt: new Date("2025-03-01T00:00:00.000Z")
    })
    .seed({
      _id: "owned1",
      kind: "characterOwned",
      characterId: "char1",
      discordId: "user3",
      wonAt: new Date("2025-01-01T00:00:00.000Z")
    });

  const migrated = await migrateLegacyLinks(db);
  assert.equal(migrated, 2);

  const user1 = await db.findOne({ _id: linkDocId("user1") });
  assert.equal(user1.kind, LINK_KIND);
  assert.equal(user1.discordId, "user1");
  assert.equal(user1.apiKey, "secret-key");
  assert.equal(db.docs.has("old-object-id"), false);

  const user2 = await db.findOne({ _id: linkDocId("user2") });
  assert.equal(user2.nihongoUsername, "canonical-name");
  assert.equal(user2.apiKey, "legacy-key");
  assert.equal(db.docs.has("old-object-id-2"), false);

  const owned = await db.findOne({ _id: "owned1" });
  assert.equal(owned.kind, "characterOwned");
  assert.equal(owned.apiKey, undefined);
});

test("userLinks: findLink migra de forma diferida y no toca otros documentos", async () => {
  const db = new MemoryDb()
    .seed({
      _id: "old",
      discordId: "user9",
      nihongoUsername: "alice",
      linkedAt: new Date("2025-01-01T00:00:00.000Z")
    })
    .seed({ _id: "other", kind: "discordLog", discordId: "user9", logId: "abc" });

  const found = await findLink(db, "user9");
  assert.equal(found._id, linkDocId("user9"));
  assert.equal(found.kind, LINK_KIND);
  assert.equal(found.nihongoUsername, "alice");
  assert.equal(db.docs.has("old"), false);
  assert.equal(db.docs.has("other"), true);

  assert.equal(await findLink(db, "missing"), null);
  assert.equal(legacyLinkFilter("user9").discordId, "user9");
});

test("userLinks: upsertLink crea/actualiza el vínculo canónico y limpia legacy duplicados", async () => {
  const db = new MemoryDb()
    .seed({ _id: "old-dup", discordId: "user1", apiKey: "old-key" })
    .seed({ _id: "owned", kind: "characterOwned", discordId: "user1", characterId: "c1" });

  const created = await upsertLink(db, "user1", { apiKey: "new-key", linkedAt: new Date("2026-01-01T00:00:00.000Z") });
  assert.equal(created._id, linkDocId("user1"));
  assert.equal(created.kind, LINK_KIND);
  assert.equal(created.apiKey, "new-key");
  assert.equal(db.docs.has("old-dup"), false);
  assert.equal(db.docs.has("owned"), true);

  await setLinkedUsername(db, "user1", "erika");
  assert.equal((await findLink(db, "user1")).nihongoUsername, "erika");

  const updated = await upsertLink(db, "user1", { apiKey: "newer-key", nihongoUsername: "erika" });
  assert.equal(updated.apiKey, "newer-key");
  assert.ok(updated.linkedAt instanceof Date);
  assert.ok(updated.linkedAt.getTime() > new Date("2026-01-01T00:00:00.000Z").getTime());
  assert.equal(db.values().filter(doc => doc.kind === LINK_KIND).length, 1);
  assert.equal((await db.findOne({ _id: "owned" })).apiKey, undefined);
});
