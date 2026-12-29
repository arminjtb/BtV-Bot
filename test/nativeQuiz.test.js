import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import quizBank from "../lib/quizBank.js";
import nativeQuiz from "../lib/nativeQuiz.js";
import duel from "../lib/duel.js";
import { generateQuestionCard, cleanupQuestionCard } from "../lib/questionCard.js";
import { LEVEL_CONFIG } from "../lib/quizLevels.js";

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
      if (Array.isArray(actual) && !Array.isArray(expected)) return actual.map(String).includes(String(expected));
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
      for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (Number(doc[k]) || 0) + v;
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    Object.assign(doc, this.clone(update.$set || {}));
    for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (Number(doc[k]) || 0) + v;
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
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
      async toArray() { return docs; }
    };
    return cursor;
  }
}

test("quiz nativo: carga los 9 decks CSV y acepta hiragana, katakana y romaji", () => {
  for (let level = 1; level <= 9; level += 1) {
    const size = quizBank.getDeckSize(`btv${level}`);
    assert.ok(size > 100, `btv${level} tiene ${size} preguntas`);
  }
  const question = { normalizedAnswers: ["おもう"] };
  assert.equal(quizBank.isCorrectAnswer(question, "おもう"), true);
  assert.equal(quizBank.isCorrectAnswer(question, "オモウ"), true);
  assert.equal(quizBank.isCorrectAnswer(question, "omou"), true);
  assert.equal(quizBank.isCorrectAnswer(question, "OMOU"), true);
  assert.equal(quizBank.isCorrectAnswer(question, "おもわない"), false);

  const iu = { normalizedAnswers: ["いう", "ゆう"] };
  assert.equal(quizBank.isCorrectAnswer(iu, "いう"), true);
  assert.equal(quizBank.isCorrectAnswer(iu, "ゆう"), true);
  assert.equal(quizBank.isCorrectAnswer(iu, "iu"), true);
  assert.equal(quizBank.isCorrectAnswer(iu, "yuu"), true);
  assert.equal(quizBank.isCorrectAnswer(iu, "ゆー"), false);
  assert.equal(quizBank.normalizeQuizAnswer("gakkou"), "がっこう");
  assert.equal(quizBank.normalizeQuizAnswer("shinbun"), "しんぶん");
});

test("quiz nativo: imagen de pregunta se genera", async () => {
  const path = await generateQuestionCard({
    question: "胸襟を開く",
    deckLabel: "BTV8",
    accent: LEVEL_CONFIG.btv8 ? "#C99A2E" : "#C99A2E",
    suddenDeath: true,
    timeLimit: 6000
  });
  try {
    assert.ok(fs.existsSync(path));
    assert.ok(fs.statSync(path).size > 10000);
  } finally {
    cleanupQuestionCard(path);
  }
});

test("quiz nativo: tarjeta de respuesta se genera en verde y rojo", async () => {
  const correctPath = await generateQuestionCard({
    question: "思う",
    answer: "おもう",
    result: "correct",
    deckLabel: "BTV1",
    accent: "#C99A2E",
    players: [{ name: "お兄ちゃん", score: 1, accent: "#C99A2E" }]
  });
  const wrongPath = await generateQuestionCard({
    question: "思う",
    answer: "おもう",
    result: "wrong",
    deckLabel: "BTV1",
    accent: "#C99A2E",
    players: [{ name: "お兄ちゃん", score: 0, accent: "#C99A2E" }]
  });
  try {
    assert.ok(fs.existsSync(correctPath) && fs.statSync(correctPath).size > 10000);
    assert.ok(fs.existsSync(wrongPath) && fs.statSync(wrongPath).size > 10000);
    assert.notDeepEqual(fs.readFileSync(correctPath), fs.readFileSync(wrongPath));
  } finally {
    cleanupQuestionCard(correctPath);
    cleanupQuestionCard(wrongPath);
  }
});

test("quiz nativo: iniciar, responder y detener quiz individual", async () => {
  nativeQuiz.resetNativeQuizSessions();
  const sent = [];
  const questionMessage = {
    id: "m1",
    edits: [],
    async edit(payload) { this.edits.push(payload); return this; }
  };
  const channel = { id: "chan-quiz-test", guild: { id: "g1" }, async send(payload) { sent.push(payload); return questionMessage; } };
  const member = {
    id: "u1",
    displayName: "Test",
    roles: { cache: new Map() },
    user: { username: "Test", displayAvatarURL: () => null }
  };
  const guild = {
    id: "g1",
    members: { fetch: async () => member },
    roles: { fetch: async () => null },
    channels: { fetch: async () => null }
  };
  const client = { db: new FakeDb(), users: { fetch: async () => null } };

  const started = await nativeQuiz.startSoloQuiz({ client, userId: "u1", deckShortName: "btv1", guild, channel });
  assert.equal(started.ok, true);
  const session = nativeQuiz.getSession("chan-quiz-test");
  assert.ok(session);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /Quiz BTV1/);
  assert.ok(sent[0].files?.length === 1);

  const answer = session.current.question.answers[0];
  const handled = await nativeQuiz.handleQuizAnswerMessage({
    guild: { id: "g1" },
    channel: { id: "chan-quiz-test" },
    author: { id: "u1", bot: false },
    content: answer
  });
  assert.equal(handled, true);
  assert.equal(session.players.get("u1").score, 1);

  const stopped = await nativeQuiz.stopByChannel("chan-quiz-test", "cancelado");
  assert.equal(stopped, true);
  assert.equal(nativeQuiz.getSession("chan-quiz-test"), null);
});

test("duelo nativo: finishNativeDuel calcula ganador, Elo y desempate de muerte súbita", async () => {
  const db = new FakeDb();
  const now = new Date("2026-12-22T12:00:00Z");
  const created = await duel.createMatch(db, {
    challengerId: "u1", opponentId: "u2", guildId: "g1", channelId: "c1",
    deck: "btv1", mode: "ranked", now
  });
  await duel.acceptMatch(db, created.match.matchId, "u2", now);
  const normal = await duel.finishNativeDuel(db, {
    matchId: created.match.matchId,
    scores: { u1: 25, u2: 18 },
    now
  });
  assert.equal(normal.resolved, true);
  assert.equal(normal.winnerId, "u1");
  assert.equal(normal.loserId, "u2");
  assert.equal(normal.elo.u1.after, 1020);
  assert.equal(normal.elo.u2.after, 980);
  assert.equal(normal.elo.u1.rankAfter, 1);

  const db2 = new FakeDb();
  const created2 = await duel.createMatch(db2, {
    challengerId: "a", opponentId: "b", guildId: "g1", channelId: "c1",
    deck: "btv1", mode: "ranked", now
  });
  await duel.acceptMatch(db2, created2.match.matchId, "b", now);
  const sudden = await duel.finishNativeDuel(db2, {
    matchId: created2.match.matchId,
    scores: { a: 25, b: 25 },
    winnerOverride: "b",
    now
  });
  assert.equal(sudden.draw, false);
  assert.equal(sudden.winnerId, "b");
  assert.equal(sudden.loserId, "a");
  assert.equal(sudden.scores.a, 25);
  assert.equal(sudden.scores.b, 25);
  assert.ok(sudden.elo.b.delta > 0);
  assert.ok(sudden.elo.a.delta < 0);
});

test("quiz nativo: se puede fallar y reintentar; si luego acierta cuenta el punto", async () => {
  nativeQuiz.resetNativeQuizSessions();
  const questionMessage = { id: "m1", async edit() { return this; }, async delete() {} };
  const channel = { id: "chan-retry-test", guild: { id: "g1" }, async send() { return questionMessage; } };
  const member = { id: "u1", displayName: "Test", roles: { cache: new Map() }, user: { username: "Test", displayAvatarURL: () => null } };
  const guild = { id: "g1", members: { fetch: async () => member }, roles: { fetch: async () => null }, channels: { fetch: async () => null } };
  const client = { db: new FakeDb(), users: { fetch: async () => null } };
  await nativeQuiz.startSoloQuiz({ client, userId: "u1", deckShortName: "btv1", guild, channel });
  const session = nativeQuiz.getSession("chan-retry-test");
  const answer = session.current.question.answers[0];
  const makeMsg = content => ({ guild: { id: "g1" }, channel: { id: "chan-retry-test" }, author: { id: "u1", bot: false }, content, async delete() {} });
  await nativeQuiz.handleQuizAnswerMessage(makeMsg("respuesta incorrecta"));
  assert.equal(session.players.get("u1").score, 0);
  assert.equal(session.players.get("u1").wrong, 0);
  await nativeQuiz.handleQuizAnswerMessage(makeMsg(answer));
  assert.equal(session.players.get("u1").score, 1);
  assert.equal(session.players.get("u1").wrong, 0);
  nativeQuiz.resetNativeQuizSessions();
});

test("quiz nativo: quiz libre con argumentos no cuenta para rol y respeta su configuración", async () => {
  nativeQuiz.resetNativeQuizSessions();
  const sent = [];
  const questionMessage = { id: "m1", async edit() { return this; }, async delete() {} };
  const channel = { id: "chan-custom-test", guild: { id: "g1" }, async send(payload) { sent.push(payload); return questionMessage; } };
  const member = { id: "u1", displayName: "Test", roles: { cache: new Map() }, user: { username: "Test", displayAvatarURL: () => null } };
  const guild = { id: "g1", members: { fetch: async () => member }, roles: { fetch: async () => null }, channels: { fetch: async () => null } };
  const client = { db: new FakeDb(), users: { fetch: async () => null } };
  const started = await nativeQuiz.startSoloQuiz({
    client, userId: "u1", deckShortName: "btv1", guild, channel,
    custom: { questions: 3, maxMissed: 2, timeMs: 5000 }
  });
  assert.equal(started.ok, true);
  assert.equal(started.custom, true);
  assert.equal(started.target, 3);
  assert.equal(started.maxMissed, 2);
  assert.equal(started.timeLimitMs, 5000);
  const session = nativeQuiz.getSession("chan-custom-test");
  assert.equal(session.custom, true);
  assert.equal(session.maxScore, 3);
  assert.equal(session.maxMissed, 2);
  assert.equal(session.timeLimitMs, 5000);
  assert.match(sent[0].content, /Quiz libre BTV1/);
  assert.match(sent[0].content, /No cuenta para rol/);
  assert.equal(await nativeQuiz.stopByChannel("chan-custom-test", "cancelado"), true);
});

test("duelo nativo: anuncio de duelo de 3 envía tarjeta de los 3 puestos", async () => {
  const { announceDuelResult } = await import("../lib/duelAnnounce.js");
  const sends = [];
  const channel = { async send(payload) { sends.push(payload); return {}; } };
  const client = { users: { fetch: async () => null } };
  const result = {
    resolved: true,
    mode: "ranked",
    deck: "btv1",
    players: ["a", "b", "c"],
    ranking: ["a", "b", "c"],
    placements: { a: 1, b: 2, c: 3 },
    scores: { a: 20, b: 14, c: 8 },
    outcomes: { a: 1, b: 0.5, c: 0 },
    winnerId: "a",
    loserId: "c",
    elo: {
      a: { before: 1000, after: 1020, delta: 20, streak: 1, rankBefore: 1, rankAfter: 1, totalBefore: 3, totalAfter: 3, rankDelta: 0 },
      b: { before: 1000, after: 1000, delta: 0, streak: 0, rankBefore: 2, rankAfter: 2, totalBefore: 3, totalAfter: 3, rankDelta: 0 },
      c: { before: 1000, after: 980, delta: -20, streak: -1, rankBefore: 3, rankAfter: 3, totalBefore: 3, totalAfter: 3, rankDelta: 0 }
    }
  };
  await announceDuelResult({ channel, result, guild: null, client });
  assert.equal(sends.length, 4);
  assert.match(sends[0].content, /#1/);
  assert.match(sends[0].content, /#3/);
  const imageSends = sends.slice(1);
  assert.equal(imageSends.length, 3);
  assert.deepEqual(imageSends.map(s => s.files?.[0]?.name), ["duelo-puesto-1.png", "duelo-puesto-2.png", "duelo-puesto-3.png"]);
});

test("next quiz: elige el siguiente deck según el rol Hanny y prioriza promesa pendiente", async () => {
  const { nextDeckForMember } = await import("../commands/slash/next.js");
  const makeMember = roleId => ({ roles: { cache: new Map(roleId ? [[roleId, { id: roleId }]] : []) } });
  assert.equal(nextDeckForMember(makeMember(null), false), "btv1");
  assert.equal(nextDeckForMember(makeMember("1380328037840715797"), false), "btv2");
  assert.equal(nextDeckForMember(makeMember("1499962921235517530"), false), "btv5");
  assert.equal(nextDeckForMember(makeMember("1499963714181267557"), false), null);
  // Con promesa pendiente le toca btv1 aunque tenga el rol de acceso ハニー.
  assert.equal(nextDeckForMember(makeMember("1380328037840715797"), true), "btv1");
});

test("quiz nativo: significado de la pregunta y modo práctica sin roles ni Elo", async () => {
  assert.equal(quizBank.questionMeaning({ comment: "  to think / to consider  " }), "to think / to consider");
  assert.equal(quizBank.questionMeaning({ comment: "" }), "");
  assert.equal(quizBank.questionMeaning({ comment: "a".repeat(300) }, 40).length, 40);

  nativeQuiz.resetNativeQuizSessions();
  const questionMessage = { id: "m1", async edit() { return this; }, async delete() {} };
  const sent = [];
  const channel = { id: "chan-practice-test", guild: { id: "g1" }, async send(payload) { sent.push(payload); return questionMessage; } };
  const member = { id: "u1", displayName: "Test", roles: { cache: new Map() }, user: { username: "Test", displayAvatarURL: () => null } };
  const guild = { id: "g1", members: { fetch: async () => member }, roles: { fetch: async () => null }, channels: { fetch: async () => null } };
  const client = { db: new FakeDb(), users: { fetch: async () => null } };
  const started = await nativeQuiz.startPracticeQuiz({ client, userId: "u1", deckShortName: "btv1", guild, channel, questions: 3 });
  assert.equal(started.ok, true);
  assert.equal(started.target, 3);
  const session = nativeQuiz.getSession("chan-practice-test");
  assert.equal(session.type, "practice");
  assert.equal(session.maxScore, 3);
  assert.match(sent[0].content, /Práctica BTV1/);
  const answer = session.current.question.answers[0];
  await nativeQuiz.handleQuizAnswerMessage({ guild: { id: "g1" }, channel: { id: "chan-practice-test" }, author: { id: "u1", bot: false }, content: answer, async delete() {} });
  assert.equal(session.players.get("u1").score, 1);
  assert.equal(await nativeQuiz.stopPracticeByUser("u1"), true);
  assert.equal(nativeQuiz.getSession("chan-practice-test"), null);
});

test("perfil: tarjeta Hanny se genera y /ayuda devuelve secciones válidas", async () => {
  const { generateProfileCard, cleanupProfileCard } = await import("../lib/profileCard.js");
  const path = await generateProfileCard({
    username: "お兄ちゃん", roleName: "レッドハニー", level: 4, nextRoleName: "ブラックハニー",
    accent: "#B8514B", rating: 1042, peak: 1060, rank: 2, totalPlayers: 12,
    games: 24, wins: 15, losses: 7, draws: 2, streak: 3, bestStreak: 7,
    birthdayText: "7 de julio", joinedText: "10 de mayo de 2025"
  });
  try {
    assert.ok(fs.existsSync(path));
    assert.ok(fs.statSync(path).size > 10000);
  } finally {
    cleanupProfileCard(path);
  }
  const { buildHelpPayload } = await import("../commands/slash/ayuda.js");
  for (const section of ["main", "roles", "duelos", "inmersion", "social", "comandos"]) {
    const payload = buildHelpPayload(section, "42");
    assert.equal(payload.embeds.length, 1);
    assert.ok(payload.components.length >= 1);
    const ids = payload.components.flatMap(row => row.components.map(c => c.data.custom_id));
    assert.ok(ids.every(id => id.startsWith("ayuda:") && id.endsWith(":42")));
  }
});

test("quiz nativo: tarjeta de quiz cancelado se genera", async () => {
  const { generateQuizImage, cleanupTempImage } = await import("../events/imageGenerator.js");
  const path = await generateQuizImage({
    level: 1, avatarUrl: "none", roleName: "ハニー",
    passed: false, score: 18, maxScore: 50, username: "Test",
    mode: "cancelled"
  });
  try {
    assert.ok(path && fs.existsSync(path));
    assert.ok(fs.statSync(path).size > 10000);
  } finally {
    cleanupTempImage(path);
  }
});

test("quiz nativo: cancelar el quiz lo anuncia como cancelado con puntuación, fallos y botón Fallos al DM", async () => {
  nativeQuiz.resetNativeQuizSessions();
  const wordFails = (await import("../lib/wordFails.js")).default;
  const db = new FakeDb();
  const sent = [];
  const questionMessage = { id: "m-cancel", async edit() { return this; }, async delete() {} };
  const channel = { id: "chan-cancel-test", guild: { id: "g1" }, async send(payload) { sent.push(payload); return questionMessage; } };
  const member = { id: "u1", displayName: "Test", roles: { cache: new Map() }, user: { username: "Test", displayAvatarURL: () => null } };
  const guild = { id: "g1", members: { fetch: async () => member }, roles: { fetch: async () => null }, channels: { fetch: async () => null } };
  const client = { db, users: { fetch: async () => null } };

  async function startAndCancel(custom) {
    sent.length = 0;
    const started = await nativeQuiz.startSoloQuiz({ client, userId: "u1", deckShortName: "btv1", guild, channel, custom });
    assert.equal(started.ok, true);
    const session = nativeQuiz.getSession("chan-cancel-test");
    const player = session.players.get("u1");
    const q = session.current.question;
    player.score = custom ? 3 : 18;
    player.wrong = custom ? 1 : 4;
    session.mistakes.set("u1", [{
      key: wordFails.wordFailKey(q.question, q.answers),
      word: q.question,
      reading: q.answers.join(" / "),
      meaning: q.comment,
      kind: "fallo"
    }]);
    assert.equal(await nativeQuiz.stopSoloByUser("u1", "cancelado"), true);
    assert.equal(nativeQuiz.getSession("chan-cancel-test"), null);
    return session;
  }

  // Oficial: imagen "QUIZ CANCELADO" + mensaje con 18/50 y botón.
  await startAndCancel(null);
  const officialMsg = sent.find(p => /Quiz cancelado/.test(p.content || ""));
  assert.ok(officialMsg, "mensaje de quiz cancelado");
  assert.match(officialMsg.content, /18\/50/);
  assert.ok(Array.isArray(officialMsg.files) && officialMsg.files.length === 1, "debe incluir la tarjeta");
  const officialBtn = officialMsg.components?.[0]?.components?.[0]?.data?.custom_id;
  assert.match(officialBtn, /^fallos:dm:/);
  const reports1 = await db.find({ kind: "quizMistakeReport" }).toArray();
  assert.equal(reports1.length, 1);
  assert.equal(reports1[0].mode, "oficial");
  assert.equal(reports1[0].score, 18);
  assert.equal(reports1[0].maxScore, 50);
  const stats = await wordFails.listUserWordFails(db, "u1");
  assert.equal(stats.length, 1);
  assert.equal(stats[0].wrongCount, 1);

  // Libre: resumen cancelado con 3/10 y botón.
  await startAndCancel({ questions: 10, maxMissed: 3, timeMs: 5000 });
  const customMsg = sent.find(p => /Quiz libre cancelado/.test(p.content || ""));
  assert.ok(customMsg, "mensaje de quiz libre cancelado");
  assert.match(customMsg.content, /3\/10/);
  assert.match(customMsg.content, /Fallos: \*\*1\*\*/);
  assert.ok(customMsg.components?.length === 1);
  const reports2 = await db.find({ kind: "quizMistakeReport" }).toArray();
  assert.equal(reports2.length, 2);
  assert.equal(reports2[1].mode, "libre");
  assert.equal(reports2[1].maxScore, 10);
  nativeQuiz.resetNativeQuizSessions();
});
