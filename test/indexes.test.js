import { test } from "node:test";
import assert from "node:assert/strict";
import indexes from "../lib/indexes.js";

test("indexes: incluye el índice único parcial del evento activo y crea todos los índices", async () => {
  const active = indexes.INDEX_SPECS.find(spec => spec.name === "one_active_daily_character_event");
  assert.ok(active);
  assert.equal(active.unique, true);
  assert.deepEqual(active.partialFilterExpression, { kind: "dailyCharacterEvent", status: "active" });

  const calls = [];
  const result = await indexes.ensureIndexes({
    async createIndex(key, options) { calls.push({ key, options }); }
  });
  assert.equal(result.created, indexes.INDEX_SPECS.length);
  assert.equal(result.failed, 0);
  assert.equal(calls.length, indexes.INDEX_SPECS.length);
});

test("indexes: continúa si un índice falla", async () => {
  const result = await indexes.ensureIndexes({
    async createIndex(key, options) {
      if (options.name === "link_username") throw new Error("duplicados");
    }
  });
  assert.equal(result.failed, 1);
  assert.equal(result.created, indexes.INDEX_SPECS.length - 1);
});
