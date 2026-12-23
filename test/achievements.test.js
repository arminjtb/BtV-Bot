import { test } from "node:test";
import assert from "node:assert/strict";
import achievements from "../lib/achievements.js";
import { buildLogrosCardData, buildSingleCardData } from "../lib/achievements.js";

class FakeDb {
  constructor() { this.docs = new Map(); }
  clone(v) { return v == null ? v : structuredClone(v); }
  getPath(obj, path) {
    return path.split(".").reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
  }
  setPath(obj, path, value) {
    const parts = path.split(".");
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i];
      if (cur[k] == null || typeof cur[k] !== "object") cur[k] = {};
      cur = cur[k];
    }
    cur[parts[parts.length - 1]] = value;
  }
  incPath(obj, path, delta) {
    const cur = Number(this.getPath(obj, path)) || 0;
    this.setPath(obj, path, cur + delta);
  }
  matchesFilter(doc, filter) {
    for (const [key, expected] of Object.entries(filter)) {
      const actual = this.getPath(doc, key);
      if (expected && typeof expected === "object" && !(expected instanceof Date)) {
        if ("$exists" in expected) {
          const exists = actual !== undefined && actual !== null;
          if (exists !== Boolean(expected.$exists)) return false;
          continue;
        }
        if ("$ne" in expected) {
          if (actual === expected.$ne) return false;
          continue;
        }
      }
      if (actual !== expected) return false;
    }
    return true;
  }
  applyUpdate(doc, update) {
    for (const [path, value] of Object.entries(update.$set || {})) this.setPath(doc, path, this.clone(value));
    for (const [path, value] of Object.entries(update.$inc || {})) this.incPath(doc, path, value);
  }
  async findOne(filter) {
    for (const doc of this.docs.values()) {
      if (this.matchesFilter(doc, filter)) return this.clone(doc);
    }
    return null;
  }
  async updateOne(filter, update, options = {}) {
    let doc = null;
    for (const candidate of this.docs.values()) {
      if (this.matchesFilter(candidate, filter)) { doc = candidate; break; }
    }
    if (!doc) {
      if (!options.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      doc = { _id: filter._id };
      for (const [path, value] of Object.entries(update.$setOnInsert || {})) this.setPath(doc, path, this.clone(value));
      this.applyUpdate(doc, update);
      this.docs.set(doc._id, doc);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    this.applyUpdate(doc, update);
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }
  async findOneAndUpdate(filter, update, options = {}) {
    let doc = null;
    for (const candidate of this.docs.values()) {
      if (this.matchesFilter(candidate, filter)) { doc = candidate; break; }
    }
    if (!doc) return null;
    const before = this.clone(doc);
    this.applyUpdate(doc, update);
    return options.returnDocument === "before" ? before : this.clone(doc);
  }
}

test("hay 24 logros (8 categorías × 3 rangos) con ids únicos", () => {
  assert.equal(achievements.ACHIEVEMENTS.length, 24);
  assert.equal(new Set(achievements.ACHIEVEMENTS.map(a => a.id)).size, 24);
  for (const a of achievements.ACHIEVEMENTS) {
    assert.ok(a.jp && a.es && a.category && a.desc && a.valueText);
    assert.ok(a.slug);
    assert.ok(a.index >= 1 && a.index <= 24);
  }
});

test("mensajes: bronce a los 100, sin duplicar medallas", async () => {
  const db = new FakeDb();
  let unlocked = [];
  for (let i = 0; i < 99; i++) unlocked.push(...await achievements.recordMessage(db, "u1", { now: new Date("2026-12-01T18:00:00Z") }));
  assert.equal(unlocked.length, 0);
  unlocked = await achievements.recordMessage(db, "u1", { now: new Date("2026-12-01T18:00:00Z") });
  assert.deepEqual(unlocked.map(a => a.id), ["messages_bronze"]);
  // día siguiente: no vuelve a desbloquear bronce y avanza constancia
  const again = await achievements.recordMessage(db, "u1", { now: new Date("2026-12-02T18:00:00Z") });
  assert.equal(again.some(a => a.id === "messages_bronze"), false);
  const doc = await achievements.getAchievementDoc(db, "u1");
  assert.equal(doc.counters.messages, 101);
  assert.equal(doc.activity.streak, 2);
  assert.ok(doc.unlocked.messages_bronze);
});

test("constancia: racha de días activos y corte al saltarse un día", async () => {
  const db = new FakeDb();
  const day = (d) => new Date(`2026-12-${String(d).padStart(2, "0")}T18:00:00Z`);
  await achievements.recordMessage(db, "u2", { now: day(1) });
  await achievements.recordMessage(db, "u2", { now: day(1) });
  await achievements.recordMessage(db, "u2", { now: day(2) });
  const unlocked = await achievements.recordMessage(db, "u2", { now: day(3) });
  assert.ok(unlocked.some(a => a.id === "activity_bronze"));
  const doc = await achievements.getAchievementDoc(db, "u2");
  assert.equal(doc.activity.streak, 3);
  assert.equal(doc.activity.best, 3);
  await achievements.recordMessage(db, "u2", { now: day(5) });
  const doc2 = await achievements.getAchievementDoc(db, "u2");
  assert.equal(doc2.activity.streak, 1);
  assert.equal(doc2.activity.best, 3);
});

test("respuestas correctas y velocidad (<=3s)", async () => {
  const db = new FakeDb();
  let unlocked = [];
  for (let i = 0; i < 10; i++) unlocked.push(...await achievements.recordCorrectAnswer(db, "u3", { fast: true, now: new Date("2026-12-01T18:00:00Z") }));
  assert.ok(unlocked.some(a => a.id === "speed_bronze"));
  assert.equal(unlocked.some(a => a.id === "correct_bronze"), false);
  for (let i = 0; i < 90; i++) unlocked.push(...await achievements.recordCorrectAnswer(db, "u3", { fast: false, now: new Date("2026-12-01T18:05:00Z") }));
  assert.ok(unlocked.some(a => a.id === "correct_bronze"));
  const doc = await achievements.getAchievementDoc(db, "u3");
  assert.equal(doc.counters.correct, 100);
  assert.equal(doc.counters.fastCorrect, 10);
});

test("duelos: jugados, ganados y racha de victorias", async () => {
  const db = new FakeDb();
  const play = async (winnerId) => achievements.recordDuelResult(db, {
    players: ["a", "b"], winnerId, draw: false
  }, { now: new Date("2026-12-01T18:00:00Z") });
  const allA = [];
  const allB = [];
  for (let i = 0; i < 3; i++) {
    const res = await play("a");
    allA.push(...res.a);
    allB.push(...res.b);
  }
  assert.ok(allA.some(x => x.id === "duelsWon_bronze"));
  assert.ok(allA.some(x => x.id === "duelsPlayed_bronze"));
  assert.ok(allA.some(x => x.id === "streak_bronze"));
  assert.ok(allB.some(x => x.id === "duelsPlayed_bronze"));
  const docB = await achievements.getAchievementDoc(db, "b");
  assert.equal(docB.streak.current, 0);
  const docA = await achievements.getAchievementDoc(db, "a");
  assert.equal(docA.streak.current, 3);
  assert.equal(docA.streak.best, 3);
  // perder corta la racha
  await play("b");
  const docA2 = await achievements.getAchievementDoc(db, "a");
  assert.equal(docA2.streak.current, 0);
  assert.equal(docA2.streak.best, 3);
});

test("VC: segundos acumulados desbloquean 1h", async () => {
  const db = new FakeDb();
  let unlocked = await achievements.recordVoiceSeconds(db, "u4", 1800);
  assert.equal(unlocked.length, 0);
  unlocked = await achievements.recordVoiceSeconds(db, "u4", 1800);
  assert.deepEqual(unlocked.map(a => a.id), ["vc_bronze"]);
  const doc = await achievements.getAchievementDoc(db, "u4");
  assert.equal(doc.counters.vcSeconds, 3600);
});

test("payload de tarjeta /logros y tarjeta individual", async () => {
  const db = new FakeDb();
  for (let i = 0; i < 100; i++) await achievements.recordMessage(db, "u5", { now: new Date("2026-12-01T18:00:00Z") });
  const doc = await achievements.getAchievementDoc(db, "u5");
  const payload = buildLogrosCardData({ doc, username: "お兄ちゃん" });
  assert.equal(payload.mode, "list");
  assert.equal(payload.total, 24);
  assert.equal(payload.unlockedCount, 1);
  assert.equal(payload.categories.length, 8);
  const msg = payload.categories.find(c => c.slug === "kyankyan");
  assert.equal(msg.tiers[0].unlocked, true);
  assert.equal(msg.progressText, "Progreso: 100 / 1,000");
  const single = buildSingleCardData(achievements.achievementById("messages_bronze"));
  assert.equal(single.mode, "single");
  assert.equal(single.tier, "bronze");
  assert.equal(single.desc, "Escribe 100 mensajes en el servidor");
  assert.equal(single.indexText, "01 / 24");
});

test("texto de anuncio público de logros", async () => {
  const { achievementAnnouncementText } = await import("../lib/achievementAnnounce.js");
  const text = achievementAnnouncementText({
    username: "お兄ちゃん",
    unlocked: [{ ...achievements.achievementById("messages_bronze") }]
  });
  assert.match(text, /お兄ちゃん/);
  assert.match(text, /KyanKyan/);
  assert.match(text, /Bronce/);
});
