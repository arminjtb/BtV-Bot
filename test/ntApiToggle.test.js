const { test } = require("node:test");
const assert = require("node:assert/strict");
const ntToggle = require("../lib/nihongoTrackerToggle.js");

class FakeDb {
  constructor() { this.docs = new Map(); }
  async findOne(filter) {
    return this.docs.get(filter._id) ? structuredClone(this.docs.get(filter._id)) : null;
  }
  async updateOne(filter, update, options = {}) {
    let doc = this.docs.get(filter._id);
    if (!doc) {
      if (!options.upsert) return { matchedCount: 0 };
      doc = { _id: filter._id, ...structuredClone(update.$setOnInsert || {}) };
    }
    Object.assign(doc, structuredClone(update.$set || {}));
    this.docs.set(filter._id, doc);
    return { matchedCount: 1, modifiedCount: 1 };
  }
}

test("ntApiToggle: por defecto apagado y persiste el estado entre reinicios lógicos", async () => {
  const db = new FakeDb();
  let snap = await ntToggle.load(db);
  assert.equal(snap.enabled, false);
  assert.equal(ntToggle.isEnabled(), false);
  assert.equal(ntToggle.DOC_ID, "nt-api-toggle");

  const on = await ntToggle.setEnabledPersisted(true, { updatedBy: "admin1" });
  assert.equal(on.changed, true);
  assert.equal(on.enabled, true);
  assert.equal(ntToggle.isEnabled(), true);

  const stored = db.docs.get(ntToggle.DOC_ID);
  assert.equal(stored.kind, "ntApiToggle");
  assert.equal(stored.enabled, true);
  assert.equal(stored.updatedBy, "admin1");

  // Reinicio lógico: sigue encendido.
  snap = await ntToggle.load(db);
  assert.equal(snap.enabled, true);
  assert.equal(ntToggle.isEnabled(), true);

  // Apagar también persiste.
  const off = await ntToggle.setEnabledPersisted(false, { updatedBy: "admin1" });
  assert.equal(off.changed, true);
  await ntToggle.load(db);
  assert.equal(ntToggle.isEnabled(), false);

  // Sin DB (tests): se comporta como memoria.
  await ntToggle.load(null);
  assert.equal(ntToggle.isEnabled(), false);
});
