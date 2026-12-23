import { test } from "node:test";
import assert from "node:assert/strict";
import duel from "../lib/duel.js";
import { validateDuelQuiz, buildKotobaCommand, buildDuelKotobaCommand } from "../lib/quizLevels.js";

class FakeDb {
  constructor() { this.docs = new Map(); }
  clone(v) { return v == null ? v : structuredClone(v); }
  matches(doc, filter) {
    return Object.entries(filter).every(([key, expected]) => {
      const actual = doc[key];
      if (expected && typeof expected === "object" && !Array.isArray(expected) && !(expected instanceof Date)) {
        if ("$in" in expected) {
          if (Array.isArray(actual)) return actual.some(v => expected.$in.map(String).includes(String(v)));
          return expected.$in.map(String).includes(String(actual));
        }
        if ("$gt" in expected) return new Date(actual).getTime() > new Date(expected.$gt).getTime();
        if ("$lte" in expected) return new Date(actual).getTime() <= new Date(expected.$lte).getTime();
        if ("$ne" in expected) return actual !== expected.$ne;
        return true;
      }
      if (Array.isArray(actual) && Array.isArray(expected)) {
        return actual.length === expected.length && actual.every((v, i) => String(v) === String(expected[i]));
      }
      if (Array.isArray(actual) && !Array.isArray(expected)) {
        return actual.map(String).includes(String(expected));
      }
      return actual === expected || (actual != null && expected != null && String(actual) === String(expected) && typeof actual !== "object");
    });
  }
  async findOne(filter) {
    for (const doc of this.docs.values()) if (this.matches(doc, filter)) return this.clone(doc);
    return null;
  }
  async insertOne(doc) {
    if (this.docs.has(doc._id)) throw Object.assign(new Error("dup"), { code: 11000 });
    this.docs.set(doc._id, this.clone(doc));
    return { insertedId: doc._id };
  }
  async updateOne(filter, update, options = {}) {
    let doc = null;
    for (const candidate of this.docs.values()) {
      if (this.matches(candidate, filter)) { doc = candidate; break; }
    }
    if (!doc) {
      if (!options.upsert || !filter._id) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      doc = { _id: filter._id, ...this.clone(update.$setOnInsert || {}) };
      this.docs.set(doc._id, doc);
      Object.assign(doc, this.clone(update.$set || {}));
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    Object.assign(doc, this.clone(update.$set || {}));
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }
  async updateMany(filter, update) {
    let modifiedCount = 0;
    for (const doc of this.docs.values()) {
      if (this.matches(doc, filter)) {
        Object.assign(doc, this.clone(update.$set || {}));
        modifiedCount += 1;
      }
    }
    return { matchedCount: modifiedCount, modifiedCount };
  }
  async findOneAndUpdate(filter, update, options = {}) {
    let doc = null;
    for (const candidate of this.docs.values()) {
      if (this.matches(candidate, filter)) { doc = candidate; break; }
    }
    if (!doc) return null;
    const before = this.clone(doc);
    Object.assign(doc, this.clone(update.$set || {}));
    for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (Number(doc[k]) || 0) + v;
    for (const [k, v] of Object.entries(update.$addToSet || {})) {
      if (!Array.isArray(doc[k])) doc[k] = [];
      const values = v && typeof v === "object" && Array.isArray(v.$each) ? v.$each : [v];
      for (const value of values) {
        if (!doc[k].map(String).includes(String(value))) doc[k].push(value);
      }
    }
    return options.returnDocument === "before" ? before : this.clone(doc);
  }
  find(filter) {
    let docs = [...this.docs.values()].filter(d => this.matches(d, filter)).map(d => this.clone(d));
    const cursor = {
      sort(spec) {
        const entries = Object.entries(spec);
        docs.sort((a, b) => {
          for (const [key, dir] of entries) {
            if (a[key] < b[key]) return -1 * dir;
            if (a[key] > b[key]) return 1 * dir;
          }
          return 0;
        });
        return cursor;
      },
      limit(n) { docs = docs.slice(0, n); return cursor; },
      async toArray() { return docs.map(d => structuredClone(d)); }
    };
    return cursor;
  }
}

function report({ deck = "btv1", scores = [25, 10], userIds = ["u1", "u2"], effect = "antiocr", mmq = 5, limit = 25, atl = 10000 } = {}) {
  return {
    participants: userIds.map((id, i) => ({ _id: `p${i + 1}`, discordUser: { id, username: `user${i + 1}` } })),
    scores: scores.map((score, i) => ({ user: `p${i + 1}`, score })),
    settings: {
      isConquest: false,
      scoreLimit: limit,
      effect,
      maxMissedQuestions: mmq,
      answerTimeLimitInMs: atl,
      newQuestionDelayAfterUnansweredInMs: 0,
      newQuestionDelayAfterAnsweredInMs: 0,
      additionalAnswerWaitTimeInMs: 0,
      inlineSettings: { effect, maxMissedQuestions: mmq, scoreLimit: limit, answerTimeLimit: atl / 1000 }
    },
    decks: [{ shortName: deck }]
  };
}

async function setupMatch(db, opts = {}) {
  const now = opts.now || new Date();
  const created = await duel.createMatch(db, {
    challengerId: "u1", opponentId: "u2", guildId: "g1", channelId: "c1", deck: opts.deck || "btv1", mode: opts.mode || "ranked", now
  });
  assert.equal(created.ok, true);
  const accepted = await duel.acceptMatch(db, created.match.matchId, "u2", now);
  assert.equal(accepted.status, "ready");
  return created.match;
}

test("duelo: Elo esperado, K de colocación y empate", () => {
  const r = duel.computeElo({ ratingA: 1000, ratingB: 1000, gamesA: 0, gamesB: 0, outcomeA: 1 });
  assert.equal(r.deltaA, 20);
  assert.equal(r.deltaB, -20);
  assert.equal(r.kA, 40);
  assert.equal(duel.expectedScore(1000, 1000), 0.5);
  assert.equal(duel.kFactorFor(10), 32);
  assert.equal(duel.kFactorFor(9), 40);

  const draw = duel.computeElo({ ratingA: 1200, ratingB: 1000, gamesA: 20, gamesB: 20, outcomeA: 0.5 });
  assert.ok(draw.deltaA < 0 && draw.deltaA > -20);
  assert.ok(draw.deltaB > 0 && draw.deltaB < 20);
});

test("duelo: ranked completo actualiza Elo, guarda resultado y no cuenta doble", async () => {
  const db = new FakeDb();
  const now = new Date("2026-12-22T10:00:00Z");
  const match = await setupMatch(db, { now });
  const data = report();

  // Antes de aceptar no se puede resolver (no está ready).
  const created2 = await duel.createMatch(db, { challengerId: "u3", opponentId: "u4", guildId: "g1", channelId: "c1", deck: "btv1", mode: "ranked", now });
  assert.equal(created2.ok, true);
  const early = await duel.resolveQuizReport(db, { data: report({ userIds: ["u3", "u4"] }), deckShortName: "btv1", guildId: "g1", channelId: "c1", now });
  assert.equal(early.handled, false);

  const result = await duel.resolveQuizReport(db, { data, deckShortName: "btv1", guildId: "g1", channelId: "c1", reportUrl: "https://kotobaweb.com/dashboard/game_reports/x", now });
  assert.equal(result.handled, true);
  assert.equal(result.resolved, true);
  assert.equal(result.winnerId, "u1");
  assert.equal(result.loserId, "u2");
  assert.equal(result.elo.u1.before, 1000);
  assert.equal(result.elo.u1.after, 1020);
  assert.equal(result.elo.u2.after, 980);
  assert.equal(result.elo.u1.delta, 20);
  // Posiciones antes/después (jugadores nuevos: sin puesto antes, aparecen después).
  assert.equal(result.elo.u1.rankBefore, null);
  assert.equal(result.elo.u1.rankAfter, 1);
  assert.equal(result.elo.u1.totalBefore, 0);
  assert.equal(result.elo.u1.totalAfter, 2);
  assert.equal(result.elo.u2.rankAfter, 2);
  assert.equal(result.elo.u1.rankDelta, null);

  const stored = await db.findOne({ _id: duel.matchDocId(match.matchId) });
  assert.equal(stored.status, "completed");
  assert.equal(stored.result.winnerId, "u1");

  const elo1 = await db.findOne({ _id: duel.eloDocId("u1") });
  assert.equal(elo1.kind, "duelElo");
  assert.equal(elo1.rating, 1020);
  assert.equal(elo1.games, 1);
  assert.equal(elo1.wins, 1);
  assert.equal(elo1.streak, 1);
  const elo2 = await db.findOne({ _id: duel.eloDocId("u2") });
  assert.equal(elo2.losses, 1);
  assert.equal(elo2.streak, -1);

  const again = await duel.resolveQuizReport(db, { data, deckShortName: "btv1", guildId: "g1", channelId: "c1", now });
  assert.equal(again.handled, false);
  assert.equal((await db.findOne({ _id: duel.eloDocId("u1") })).games, 1);
});

test("duelo: reglas incorrectas o deck distinto no cuentan y marcan el reto como inválido", async () => {
  const db = new FakeDb();
  const now = new Date();
  await setupMatch(db, { now });
  const badRules = report({ effect: "none" });
  const result = await duel.resolveQuizReport(db, { data: badRules, deckShortName: "btv1", guildId: "g1", channelId: "c1", now });
  assert.equal(result.handled, true);
  assert.equal(result.invalid, true);
  assert.equal(result.reason, "rules");
  assert.equal(await db.findOne({ _id: duel.eloDocId("u1") }), null);
  const stored = await db.findOne({ kind: "duelMatch", channelId: "c1" });
  assert.equal(stored.status, "invalid");

  const now2 = new Date(now.getTime() + 1000);
  const match2 = await setupMatch(db, { now: now2, deck: "btv2" });
  const mismatch = await duel.resolveQuizReport(db, { data: report({ deck: "btv1" }), deckShortName: "btv1", guildId: "g1", channelId: "c1", now: now2 });
  assert.equal(mismatch.invalid, true);
  assert.equal(mismatch.reason, "deck-mismatch");
  assert.equal((await db.findOne({ _id: match2._id })).status, "invalid");
});

test("duelo: empate, casual sin Elo, busy/cancelar y expiración", async () => {
  const db = new FakeDb();
  const now = new Date("2026-12-22T10:00:00Z");
  await setupMatch(db, { now });
  const busy = await duel.createMatch(db, { challengerId: "u1", opponentId: "u3", guildId: "g1", channelId: "c1", deck: "btv1", mode: "ranked", now });
  assert.equal(busy.ok, false);
  assert.equal(busy.error, "busy");

  const draw = await duel.resolveQuizReport(db, { data: report({ scores: [10, 10] }), deckShortName: "btv1", guildId: "g1", channelId: "c1", now });
  assert.equal(draw.draw, true);
  assert.equal(draw.winnerId, null);
  assert.equal((await duel.getElo(db, "u1")).rating, 1000);
  assert.equal((await duel.getElo(db, "u1")).draws, 1);

  // Casual no toca Elo.
  const casual = await setupMatch(db, { now: new Date(now.getTime() + 1000), mode: "casual" });
  const before = await duel.getElo(db, "u1");
  const casualResult = await duel.resolveQuizReport(db, { data: report({ scores: [5, 25] }), deckShortName: "btv1", guildId: "g1", channelId: "c1", now: new Date(now.getTime() + 1000) });
  assert.equal(casualResult.resolved, true);
  assert.equal(casualResult.elo, null);
  assert.equal(casualResult.winnerId, "u2");
  assert.deepEqual(await duel.getElo(db, "u1"), before);
  assert.equal(casual.mode, "casual");

  // Cancelar y expirar.
  const pending = await duel.createMatch(db, { challengerId: "u1", opponentId: "u3", guildId: "g1", channelId: "c1", deck: "btv1", mode: "ranked", now });
  const cancelled = await duel.cancelMatch(db, pending.match.matchId, "u1", now);
  assert.equal(cancelled.status, "cancelled");
  await duel.createMatch(db, { challengerId: "u1", opponentId: "u3", guildId: "g1", channelId: "c1", deck: "btv1", mode: "ranked", now });
  const expired = await duel.expireStaleMatches(db, new Date(now.getTime() + 25 * 60 * 1000));
  assert.equal(expired, 1);

  const ranking = await duel.getRanking(db, 10);
  assert.equal(ranking.length, 2);
  assert.equal(ranking[0].rating, 1000);
});

test("duelo: validación estricta y comando de Kotoba por nivel", () => {
  assert.equal(validateDuelQuiz(report(), 1).ok, true);
  assert.equal(validateDuelQuiz(report({ atl: 16000 }), 1).ok, false);
  assert.equal(validateDuelQuiz(report({ scores: [10, 10], limit: 25 }), 1).ok, true);
  assert.equal(validateDuelQuiz(report({ deck: "btv2", limit: 50, mmq: 10 }), 2).ok, false);
  assert.equal(validateDuelQuiz(report({ deck: "btv2", limit: 25, mmq: 10 }), 2).ok, true);
  assert.equal(buildKotobaCommand("btv1"), "k!quiz btv1 25 hardcore nd atl=10 mmq=5 effect=antiocr");
  assert.equal(buildKotobaCommand("btv2"), "k!quiz btv2 50 hardcore nd atl=10 mmq=10 effect=antiocr");
  assert.equal(buildKotobaCommand("btv9"), "k!quiz btv9 50 hardcore nd atl=10 mmq=5 effect=antiocr");

  // Duelos: sin hardcore y sin nodelay.
  assert.equal(buildDuelKotobaCommand("btv1"), "k!quiz btv1 25 atl=10 mmq=5 effect=antiocr");
  assert.equal(buildDuelKotobaCommand("btv2"), "k!quiz btv2 25 atl=10 mmq=10 effect=antiocr");
  assert.equal(buildDuelKotobaCommand("btv9"), "k!quiz btv9 25 atl=10 mmq=5 effect=antiocr");
  for (const deck of ["btv1", "btv5", "btv9"]) {
    assert.ok(!buildDuelKotobaCommand(deck).includes("hardcore"));
    assert.ok(!/\bnd\b/.test(buildDuelKotobaCommand(deck)));
  }

  // En duelos ya se permiten delays (no gana automáticamente el más rápido).
  const withDelays = report();
  withDelays.settings.newQuestionDelayAfterUnansweredInMs = 2000;
  withDelays.settings.newQuestionDelayAfterAnsweredInMs = 1500;
  withDelays.settings.additionalAnswerWaitTimeInMs = 1000;
  assert.equal(validateDuelQuiz(withDelays, 1).ok, true);
});

test("duelo: 3-4 jugadores, todos aceptan y Elo multijugador", async () => {
  const db = new FakeDb();
  const now = new Date("2026-12-22T11:00:00Z");
  const created = await duel.createMatch(db, {
    challengerId: "u1", opponentIds: ["u2", "u3", "u4"], guildId: "g1", channelId: "c1", deck: "btv1", mode: "ranked", now
  });
  assert.equal(created.ok, true);
  assert.deepEqual(created.match.opponentIds, ["u2", "u3", "u4"]);
  assert.deepEqual(created.match.playerIds, ["u1", "u2", "u3", "u4"]);

  const tooMany = await duel.createMatch(db, {
    challengerId: "x1", opponentIds: ["x2", "x3", "x4", "x5"], guildId: "g1", channelId: "c1", deck: "btv1", mode: "ranked", now
  });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.error, "too-many");

  const self = await duel.createMatch(db, {
    challengerId: "x1", opponentIds: ["x1", "x2"], guildId: "g1", channelId: "c1", deck: "btv1", mode: "ranked", now
  });
  assert.equal(self.ok, false);
  assert.equal(self.error, "self");

  const a2 = await duel.acceptMatch(db, created.match.matchId, "u2", now);
  assert.equal(a2.status, "pending");
  assert.deepEqual(a2.acceptedIds, ["u2"]);
  const a3 = await duel.acceptMatch(db, created.match.matchId, "u3", now);
  assert.equal(a3.status, "pending");
  // Un participante que no fue retado no puede aceptar.
  assert.equal(await duel.acceptMatch(db, created.match.matchId, "u1", now), null);
  assert.equal(await duel.acceptMatch(db, created.match.matchId, "u9", now), null);

  // Mientras falte alguien, el reporte no resuelve el duelo.
  const early = await duel.resolveQuizReport(db, {
    data: report({ userIds: ["u1", "u2", "u3", "u4"], scores: [25, 20, 10, 5] }),
    deckShortName: "btv1", guildId: "g1", channelId: "c1", now
  });
  assert.equal(early.handled, false);

  const a4 = await duel.acceptMatch(db, created.match.matchId, "u4", now);
  assert.equal(a4.status, "ready");
  assert.deepEqual(a4.acceptedIds.sort(), ["u2", "u3", "u4"]);

  // Un rank con empate en el último lugar para probar S/E promediados.
  const data = report({ userIds: ["u1", "u2", "u3", "u4"], scores: [25, 15, 10, 10] });
  const result = await duel.resolveQuizReport(db, {
    data, deckShortName: "btv1", guildId: "g1", channelId: "c1", reportUrl: "https://kotobaweb.com/dashboard/game_reports/multi", now
  });
  assert.equal(result.handled, true);
  assert.equal(result.resolved, true);
  assert.equal(result.players.length, 4);
  assert.equal(result.winnerId, "u1");
  assert.equal(result.loserId, null);
  assert.equal(result.draw, false);
  assert.equal(result.placements.u1, 1);
  assert.equal(result.placements.u2, 2);
  assert.equal(result.placements.u3, 3);
  assert.equal(result.placements.u4, 3);
  assert.deepEqual(result.ranking, ["u1", "u2", "u3", "u4"]);
  assert.equal(result.outcomes.u1, 1);
  assert.equal(result.outcomes.u2, 0.5);
  assert.equal(result.outcomes.u3, 0.5);
  assert.equal(result.outcomes.u4, 0.5);

  // Todos empiezan en 1000 con 40 de K en colocación: u1 gana a los 3 (S=1, E=0.5 -> +20).
  assert.equal(result.elo.u1.delta, 20);
  assert.equal(result.elo.u1.after, 1020);
  assert.ok(result.elo.u2.delta > 0, "u2 segundo con 15 pts debe ganar Elo");
  assert.ok(result.elo.u3.delta < 0, "los últimos con 10 pts deben perder Elo");
  assert.equal(result.elo.u3.delta, result.elo.u4.delta);

  const elo1 = await db.findOne({ _id: duel.eloDocId("u1") });
  assert.equal(elo1.games, 1);
  assert.equal(elo1.wins, 1);
  assert.equal(elo1.rating, 1020);
  const elo3 = await db.findOne({ _id: duel.eloDocId("u3") });
  assert.equal(elo3.draws, 1);
  assert.equal(elo3.streak, 0);

  const stored = await db.findOne({ _id: duel.matchDocId(created.match.matchId) });
  assert.equal(stored.status, "completed");
  assert.equal(Object.keys(stored.result.scores).length, 4);
});

test("duelo: 3 jugadores casual no toca Elo y empate múltiple reparte", async () => {
  const db = new FakeDb();
  const now = new Date("2026-12-22T12:00:00Z");
  const created = await duel.createMatch(db, {
    challengerId: "a", opponentIds: ["b", "c"], guildId: "g1", channelId: "c1", deck: "btv2", mode: "casual", now
  });
  assert.equal(created.ok, true);
  await duel.acceptMatch(db, created.match.matchId, "b", now);
  const ready = await duel.acceptMatch(db, created.match.matchId, "c", now);
  assert.equal(ready.mode, "casual");
  const data = report({ deck: "btv2", limit: 25, mmq: 10, userIds: ["a", "b", "c"], scores: [20, 20, 20] });
  const result = await duel.resolveQuizReport(db, {
    data, deckShortName: "btv2", guildId: "g1", channelId: "c1", now
  });
  assert.equal(result.resolved, true);
  assert.equal(result.mode, "casual");
  assert.equal(result.elo, null);
  assert.equal(result.draw, true);
  assert.equal(result.winnerId, null);
  assert.equal(result.placements.a, 1);
  assert.equal(result.placements.b, 1);
  assert.equal(result.placements.c, 1);
  assert.equal(result.outcomes.a, 0.5);
  assert.equal(await db.findOne({ _id: duel.eloDocId("a") }), null);

  // Reporte con 3 participantes contra un duelo de 2 no debe contar como duelo.
  await setupMatch(db, { now: new Date(now.getTime() + 1000) });
  const mismatch = await duel.resolveQuizReport(db, {
    data: report({ userIds: ["u1", "u2", "u3"], scores: [25, 10, 5] }),
    deckShortName: "btv1", guildId: "g1", channelId: "c1", now: new Date(now.getTime() + 1000)
  });
  assert.equal(mismatch.handled, false);
});

test("duelo: instrucciones y validación para varios jugadores", async () => {
  assert.equal(validateDuelQuiz(report({ userIds: ["u1", "u2", "u3"], scores: [25, 10, 5] }), 1, 3).ok, true);
  assert.equal(validateDuelQuiz(report({ userIds: ["u1", "u2", "u3"], scores: [25, 10, 5] }), 1, 2).ok, false);
  assert.equal(validateDuelQuiz(report({ userIds: ["u1", "u2", "u3", "u4"], scores: [25, 10, 5, 1] }), 1, 4).ok, true);
  assert.equal(validateDuelQuiz(report({ userIds: ["u1", "u2", "u3", "u4", "u5"], scores: [25, 10, 5, 1, 0] }), 1, 5).ok, false);
  assert.equal(validateDuelQuiz(report({ userIds: ["u1", "u2", "u3"], scores: [25, 10, 5], atl: 16000 }), 1, 3).ok, false);

  const created = await duel.createMatch(new FakeDb(), {
    challengerId: "515723984398974988", opponentIds: ["u2", "u3"], guildId: "g1", channelId: "c1", deck: "btv1", mode: "ranked"
  });
  const instructions = duel.buildDuelInstructions(created.match);
  assert.ok(instructions.text.includes("お兄ちゃん"));
  assert.ok(instructions.text.includes("<@u2>"));
  assert.ok(instructions.text.includes("<@u3>"));
  assert.ok(instructions.text.includes("y <@u3>"));
  assert.equal(instructions.command, null);
  assert.match(instructions.text, /quiz nativo/i);
  assert.match(instructions.text, /20 puntos/i);
  assert.match(instructions.text, /hiragana, katakana o romaji/i);
});

test("duelo: paleta temática por nivel de Hanny para la tarjeta", async () => {
  const { accentForLevel, accentColorInt } = await import("../lib/duelCard.js");
  assert.equal(accentForLevel(8).accent, "#C99A2E");
  assert.equal(accentForLevel(9).accent, "#B8862B");
  assert.equal(accentForLevel(4).accent, "#B8514B");
  assert.equal(accentForLevel(99).accent, accentForLevel(9).accent);
  assert.equal(accentColorInt(4), 0xb8514b);
});


test("duelo: tarjeta de resultado PNG se genera con Elo y puesto", async () => {
  const fs = await import("node:fs");
  const { generateDuelResultCard, cleanupDuelCard } = await import("../lib/duelCard.js");
  const path = await generateDuelResultCard({
    outcome: "win",
    username: "お兄ちゃん",
    roleName: "ハニーキング",
    ratingBefore: 1014,
    ratingAfter: 1042,
    delta: 28,
    rankBefore: 4,
    rankAfter: 2,
    totalAfter: 12,
    rankDelta: 2,
    score: 25,
    opponentName: "Geo",
    deckLabel: "BTV4",
    modeLabel: "Ranked",
    accent: "#B8862B"
  });
  try {
    assert.ok(fs.existsSync(path));
    assert.ok(fs.statSync(path).size > 10000);
    assert.ok(path.endsWith(".png"));
  } finally {
    cleanupDuelCard(path);
  }
});


test("duelo: casual permite elegir cantidad de preguntas/aciertos para ganar", async () => {
  const db = new FakeDb();
  const created = await duel.createMatch(db, {
    challengerId: "c1", opponentId: "c2", guildId: "g1", channelId: "c1",
    deck: "btv1", mode: "casual", scoreLimit: 7
  });
  assert.equal(created.ok, true);
  assert.equal(created.match.scoreLimit, 7);
  const instructions = duel.buildDuelInstructions(created.match);
  assert.match(instructions.text, /7 puntos para ganar/);
  assert.match(instructions.text, /no afecta al Elo/);

  const ranked = await duel.createMatch(new FakeDb(), {
    challengerId: "r1", opponentId: "r2", guildId: "g1", channelId: "c1",
    deck: "btv1", mode: "ranked", scoreLimit: 5
  });
  assert.equal(ranked.match.scoreLimit, 20);
});
