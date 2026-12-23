import { test } from "node:test";
import assert from "node:assert/strict";
import featureToggles from "../lib/featureToggles.js";

class FakeDb {
  constructor() {
    this.docs = new Map();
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

    const before = JSON.stringify(doc);
    Object.assign(doc, update.$set || {});
    return {
      matchedCount: inserted ? 0 : 1,
      modifiedCount: !inserted && before !== JSON.stringify(doc) ? 1 : 0,
      upsertedCount: inserted ? 1 : 0
    };
  }
}

test("featureToggles: carga con logs activos y personajes desactivados por defecto", async () => {
  const db = new FakeDb();
  const snapshot = await featureToggles.load(db);

  assert.equal(snapshot.loaded, true);
  assert.deepEqual(snapshot.features, { logs: true, personajes: false });
  assert.equal(featureToggles.isEnabled("logs"), true);
  assert.equal(featureToggles.isEnabled("personajes"), false);
  assert.equal(featureToggles.DOC_ID, "feature-toggles");
});

test("featureToggles: desactivar persiste y sobrevive a un reinicio lógico", async () => {
  const db = new FakeDb();
  await featureToggles.load(db);

  const result = await featureToggles.setEnabled("logs", false, { updatedBy: "admin1" });
  assert.equal(result.changed, true);
  assert.equal(result.enabled, false);
  assert.equal(result.resumeAfterMs, 0);
  assert.equal(featureToggles.isEnabled("logs"), false);
  assert.equal(featureToggles.isEnabled("personajes"), false);

  const stored = db.docs.get(featureToggles.DOC_ID);
  assert.equal(stored.features.logs, false);
  assert.equal(stored.features.personajes, false);
  assert.equal(stored.updatedBy, "admin1");
  assert.ok(stored.disabledAt.logs);

  await featureToggles.load(db);
  assert.equal(featureToggles.isEnabled("logs"), false);
  assert.equal(featureToggles.isEnabled("personajes"), false);
  assert.equal(featureToggles.getLogsSkipBefore(), null);
});

test("featureToggles: reactivar calcula resumeAfterMs y fija logsSkipBefore", async () => {
  const db = new FakeDb();
  await featureToggles.load(db);
  await featureToggles.setEnabled("logs", false);
  await featureToggles.setEnabled("personajes", false);

  const old = new Date(Date.now() - 5000).toISOString();
  const doc = db.docs.get(featureToggles.DOC_ID);
  doc.disabledAt.logs = old;
  doc.disabledAt.personajes = old;

  await featureToggles.load(db);
  const beforeEnable = Date.now();
  const logsResult = await featureToggles.setEnabled("logs", true);

  assert.equal(logsResult.changed, true);
  assert.equal(logsResult.enabled, true);
  assert.ok(logsResult.resumeAfterMs >= 4000 && logsResult.resumeAfterMs < 60_000);
  assert.equal(featureToggles.isEnabled("logs"), true);

  const skipBefore = featureToggles.getLogsSkipBefore();
  assert.ok(skipBefore instanceof Date);
  assert.ok(skipBefore.getTime() >= beforeEnable);
  assert.equal(featureToggles.getSnapshot().disabledAt.logs, undefined);

  const personajesResult = await featureToggles.setEnabled("personajes", true);
  assert.equal(personajesResult.changed, true);
  assert.ok(personajesResult.resumeAfterMs >= 4000);
  assert.equal(featureToggles.getLogsSkipBefore().getTime(), skipBefore.getTime());

  const stored = db.docs.get(featureToggles.DOC_ID);
  assert.equal(stored.features.logs, true);
  assert.equal(stored.features.personajes, true);
  assert.equal(stored.disabledAt.logs, undefined);
  assert.equal(stored.disabledAt.personajes, undefined);
  assert.ok(stored.logsSkipBefore);

  await featureToggles.load(db);
  assert.equal(featureToggles.isEnabled("logs"), true);
  assert.equal(featureToggles.isEnabled("personajes"), true);
  assert.ok(featureToggles.getLogsSkipBefore() instanceof Date);
});

test("featureToggles: valores repetidos no cambian nada y nombres inválidos fallan", async () => {
  await featureToggles.load(new FakeDb());

  const same = await featureToggles.setEnabled("logs", true);
  assert.equal(same.changed, false);
  assert.equal(same.enabled, true);
  assert.equal(same.resumeAfterMs, 0);

  await assert.rejects(() => featureToggles.setEnabled("otro", false), /Evento desconocido/);
  assert.equal(featureToggles.isEnabled("otro"), false);

  const snapshot = await featureToggles.load(null);
  assert.equal(snapshot.loaded, true);
  assert.equal(featureToggles.isEnabled("logs"), true);
});
