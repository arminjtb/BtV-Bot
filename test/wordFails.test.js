import { test } from "node:test";
import assert from "node:assert/strict";
import wordFails from "../lib/wordFails.js";
import fallosCommand from "../commands/slash/fallos.js";
import fallosEvent from "../events/fallos.js";
import nativeQuiz from "../lib/nativeQuiz.js";

class FakeDb {
  constructor() { this.docs = new Map(); }
  clone(v) { return v == null ? v : structuredClone(v); }
  insertOne(doc) {
    if (this.docs.has(doc._id)) throw new Error("dup");
    this.docs.set(doc._id, this.clone(doc));
    return Promise.resolve({ insertedId: doc._id });
  }
  findOne(filter = {}) {
    for (const doc of this.docs.values()) {
      if (this.matches(doc, filter)) return Promise.resolve(this.clone(doc));
    }
    return Promise.resolve(null);
  }
  matches(doc, filter = {}) {
    return Object.entries(filter).every(([k, v]) => {
      if (v && typeof v === "object" && !(v instanceof Date)) {
        if ("$lte" in v) return doc[k] instanceof Date && doc[k].getTime() <= new Date(v.$lte).getTime();
        if ("$ne" in v) return doc[k] !== v.$ne;
        if ("$in" in v) return v.$in.map(String).includes(String(doc[k]));
      }
      return doc[k] === v;
    });
  }
  updateOne(filter, update, options = {}) {
    let doc = null;
    for (const candidate of this.docs.values()) {
      if (this.matches(candidate, filter)) { doc = candidate; break; }
    }
    if (!doc) {
      if (!options.upsert) return Promise.resolve({ matchedCount: 0 });
      doc = { _id: filter._id, ...this.clone(update.$setOnInsert || {}) };
      this.docs.set(doc._id, doc);
    }
    Object.assign(doc, this.clone(update.$set || {}));
    for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (Number(doc[k]) || 0) + v;
    return Promise.resolve({ matchedCount: 1 });
  }
  findOneAndUpdate(filter, update, options = {}) {
    for (const doc of this.docs.values()) {
      if (this.matches(doc, filter)) {
        Object.assign(doc, this.clone(update.$set || {}));
        for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (Number(doc[k]) || 0) + v;
        return Promise.resolve(options.returnDocument === "before" ? this.clone(doc) : this.clone(doc));
      }
    }
    return Promise.resolve(null);
  }
  find(filter = {}) {
    const docs = [...this.docs.values()].filter(d => this.matches(d, filter)).map(d => this.clone(d));
    const cursor = {
      sort() { return cursor; },
      limit(n) { docs.splice(n); return cursor; },
      toArray() { return Promise.resolve(docs); }
    };
    return cursor;
  }
  deleteMany(filter = {}) {
    let n = 0;
    for (const [id, doc] of [...this.docs.entries()]) {
      if (this.matches(doc, filter)) { this.docs.delete(id); n += 1; }
    }
    return Promise.resolve({ deletedCount: n });
  }
}

function item(word, reading, kind = "fallo", meaning = "meaning") {
  return { question: word, answers: [reading], meaning, kind };
}

test("fallos: wordFailKey agrupa por palabra + lectura normalizada", () => {
  assert.equal(wordFails.wordFailKey("思う", ["おもう"]), wordFails.wordFailKey("思う", ["オモウ"]));
  assert.notEqual(wordFails.wordFailKey("思う", ["おもう"]), wordFails.wordFailKey("思う", ["おもい"]));
  assert.notEqual(wordFails.wordFailKey("思う", ["おもう"]), wordFails.wordFailKey("想う", ["おもう"]));
});

test("fallos: recordWordFails suma fallos y sin-respuesta; en duelos solo fallos escritos", async () => {
  const db = new FakeDb();
  const items = [item("思う", "おもう", "fallo"), item("行く", "いく", "sin-respuesta")];
  assert.equal(await wordFails.recordWordFails(db, { userId: "u1", items, mode: "oficial" }), 2);
  let list = await wordFails.listUserWordFails(db, "u1");
  assert.equal(list.length, 2);
  const omou = list.find(d => d.word === "思う");
  const iku = list.find(d => d.word === "行く");
  assert.equal(omou.wrongCount, 1);
  assert.equal(omou.missedCount, 0);
  assert.equal(iku.wrongCount, 0);
  assert.equal(iku.missedCount, 1);
  assert.equal(iku.total, 1);

  // Mismo fallo otra vez en quiz libre -> wrongCount sube (agrupado por palabra+lectura).
  await wordFails.recordWordFails(db, { userId: "u1", items: [item("思う", "おもう", "fallo")], mode: "libre" });
  // Duelo: sin-respuesta NO suma; fallo escrito SÍ.
  await wordFails.recordWordFails(db, {
    userId: "u1",
    items: [item("行く", "いく", "sin-respuesta"), item("思う", "おもう", "fallo")],
    mode: "duel"
  });
  list = await wordFails.listUserWordFails(db, "u1");
  const omou2 = list.find(d => d.word === "思う");
  const iku2 = list.find(d => d.word === "行く");
  assert.equal(omou2.wrongCount, 3);
  assert.equal(omou2.total, 3);
  assert.equal(iku2.missedCount, 1, "el sin-respuesta de duelo no se suma");
  assert.equal(iku2.total, 1);
  // Ordenado por total descendente.
  assert.deepEqual(list.map(d => d.word), ["思う", "行く"]);
});

test("fallos: reporte de partida con token, TTL 30 días y stats registradas", async () => {
  const db = new FakeDb();
  const now = new Date("2026-12-29T12:00:00Z");
  const report = await wordFails.saveMistakeReport(db, {
    userId: "77", guildId: "g1", channelId: "c1", mode: "libre", deck: "btv2",
    items: [item("思う", "おもう", "fallo", "to think"), item("猫", "ねこ", "sin-respuesta", "cat")],
    score: 3, maxScore: 10, now
  });
  assert.match(report.token, /^[a-f0-9]{12}$/);
  assert.equal(report._id, `fallo-report:${report.token}`);
  assert.equal(report.expiresAt.toISOString(), new Date(now.getTime() + wordFails.REPORT_TTL_MS).toISOString());
  assert.equal(report.items[0].key, wordFails.wordFailKey("思う", ["おもう"]));
  assert.equal(report.items[0].kind, "fallo");
  assert.equal(report.items[1].kind, "sin-respuesta");
  assert.equal((await wordFails.listUserWordFails(db, "77")).length, 2);

  const found = await wordFails.getMistakeReport(db, report.token, { now });
  assert.equal(found.token, report.token);
  const expired = await wordFails.getMistakeReport(db, report.token, { now: new Date(now.getTime() + wordFails.REPORT_TTL_MS + 1) });
  assert.equal(expired, null);
  assert.equal(await wordFails.getMistakeReport(db, "no-hex"), null);
  assert.equal(await wordFails.getMistakeReport(db, "abcdef123456", { now }), null);

  // Sin fallos no hay reporte.
  assert.equal(await wordFails.saveMistakeReport(db, { userId: "77", items: [], now }), null);
});

test("fallos: ranking global agregado, anónimo y paginado", async () => {
  const db = new FakeDb();
  await wordFails.recordWordFails(db, { userId: "a", items: [item("思う", "おもう", "fallo"), item("思う", "おもう", "fallo")], mode: "oficial" });
  await wordFails.recordWordFails(db, { userId: "b", items: [item("思う", "おもう", "fallo")], mode: "duel" });
  await wordFails.recordWordFails(db, { userId: "b", items: [item("猫", "ねこ", "fallo")], mode: "oficial" });
  await wordFails.recordWordFails(db, { userId: "c", items: [item("猫", "ねこ", "fallo"), item("猫", "ねこ", "fallo")], mode: "practica" });

  const ranking = await wordFails.getGlobalWordFailureRanking(db, { page: 0, perPage: 15 });
  assert.equal(ranking.total, 2);
  assert.equal(ranking.pages, 1);
  assert.equal(ranking.entries[0].word, "思う");
  assert.equal(ranking.entries[0].total, 3);
  assert.equal(ranking.entries[0].people, 2);
  assert.equal(ranking.entries[1].word, "猫");
  assert.equal(ranking.entries[1].total, 3);
  assert.equal(ranking.entries[1].people, 2);
  const message = wordFails.buildRankingMessage(ranking);
  const embed = message.embeds[0].toJSON();
  assert.match(embed.description, /思う/);
  assert.match(embed.description, /3\*\* fallos/);
  assert.match(embed.description, /2 personas/);
  assert.ok(!embed.description.includes("<@a>") && !embed.description.includes('"a"'), "sin nombres");

  const paged = await wordFails.getGlobalWordFailureRanking(db, { page: 1, perPage: 1 });
  assert.equal(paged.pages, 2);
  assert.equal(paged.entries.length, 1);
  const msg = wordFails.buildRankingMessage(paged);
  assert.equal(msg.components.length, 1);
  const ids = msg.components[0].components.map(c => c.data.custom_id);
  assert.deepEqual(ids, ["fallos:rank:0", "fallos:rank:1"]);
  // El botón "Anterior" en página 1 está deshabilitado.
  assert.equal(msg.components[0].components[0].data.disabled, false);
  assert.equal(msg.components[0].components[1].data.disabled, true);
});

test("fallos: embeds del reporte con fallada N veces, secciones y troceo", () => {
  const report = {
    token: "abcdef123456", userId: "77", deck: "btv3", mode: "duel", score: 12, maxScore: 20,
    items: [
      { key: "思う|おもう", word: "思う", reading: "おもう", meaning: "to think", kind: "fallo" },
      { key: "猫|ねこ", word: "猫", reading: "ねこ", meaning: "cat", kind: "sin-respuesta" }
    ]
  };
  const statsMap = new Map([
    ["思う|おもう", { total: 3 }],
    ["猫|ねこ", { total: 1 }]
  ]);
  const embeds = wordFails.buildReportEmbeds(report, statsMap);
  assert.equal(embeds.length, 1);
  const json = embeds[0].toJSON();
  assert.equal(json.color, 0xd9a23b);
  assert.match(json.title, /Tus palabras falladas/);
  assert.match(json.description, /BTV3 · Duelo/);
  assert.match(json.description, /❌ \*\*Fallaste\*\* \(1\)/);
  assert.match(json.description, /⏳ \*\*Sin respuesta\*\* \(1\)/);
  assert.match(json.description, /思う.*fallada 3 veces/);
  assert.match(json.description, /猫.*fallada 1 vez/);
  assert.equal(json.footer.text, "BtV · Palabras falladas");

  const payload = wordFails.buildReportDmPayload(report, statsMap);
  assert.match(payload.content, /^<@77> /);
  assert.equal(payload.embeds.length, 1);
  assert.equal(payload.components[0].components[0].data.custom_id, "fallos:export:run:abcdef123456");

  // Muchas palabras -> varios embeds sin pasar el límite de descripción.
  const many = Array.from({ length: 160 }, (_, i) => ({
    key: `w${i}|r${i}`, word: `言葉${i}`, reading: `よみ${i}`, meaning: "un significado bastante largo para ocupar espacio en el embed", kind: "fallo"
  }));
  const big = wordFails.buildReportEmbeds({ ...report, items: many }, new Map());
  assert.ok(big.length > 1);
  for (const embed of big) assert.ok(embed.toJSON().description.length < 4096);

  // Botón de los mensajes finales.
  const row = wordFails.buildMistakesButton("tok123");
  assert.equal(row.components[0].data.custom_id, "fallos:dm:tok123");
});

test("fallos: exportación .txt legible y .tsv para Anki", () => {
  const items = [
    { word: "思う", reading: "おもう", meaning: "to think / to consider", count: 3 },
    { word: "猫", reading: "ねこ", meaning: "cat", count: 1 },
    { word: "改行", reading: "かいぎょう", meaning: "line\tbreak\nhere", count: 0 }
  ];
  const { fallosTxt, ankiTsv, count } = wordFails.buildExportTexts(items);
  assert.equal(count, 3);
  assert.equal(fallosTxt, [
    "思う（おもう） — to think / to consider · 3 fallos",
    "猫（ねこ） — cat · 1 fallo",
    "改行（かいぎょう） — line break here · 0 fallos"
  ].join("\n") + "\n");
  assert.equal(ankiTsv, [
    "思う\tおもう\tto think / to consider\t3",
    "猫\tねこ\tcat\t1",
    "改行\tかいぎょう\tline break here\t0"
  ].join("\n") + "\n");

  const files = wordFails.buildExportAttachments(items);
  assert.equal(files.length, 2);
  assert.equal(files[0].name, "fallos.txt");
  assert.equal(files[1].name, "fallos-anki.tsv");
});

function fakeReplyInteraction({ sub, options = {}, userId = "55", db, guildId = "g1" }) {
  const calls = [];
  return {
    calls,
    commandName: "fallos",
    user: { id: userId },
    guildId,
    client: { db },
    options: {
      getSubcommand: () => sub,
      getUser: name => options[name] ?? null
    },
    async reply(payload) { calls.push({ kind: "reply", payload }); return payload; },
    async deferReply(opts = {}) { calls.push({ kind: "defer", payload: opts }); },
    async editReply(payload) { calls.push({ kind: "edit", payload }); return payload; },
    async followUp(payload) { calls.push({ kind: "followUp", payload }); return payload; }
  };
}

test("fallos: comando con subcomandos y ejecución de mias/de/ranking/borrar", async () => {
  const json = fallosCommand.data.toJSON();
  assert.equal(json.name, "fallos");
  assert.deepEqual(json.options.map(o => o.name), ["ranking", "mias", "de", "borrar"]);
  const deOpt = json.options.find(o => o.name === "de").options.find(o => o.name === "miembro");
  assert.equal(deOpt.required, true);

  const db = new FakeDb();
  await wordFails.recordWordFails(db, { userId: "55", items: [item("思う", "おもう", "fallo")], mode: "oficial" });
  await wordFails.recordWordFails(db, { userId: "66", items: [item("猫", "ねこ", "fallo")], mode: "oficial" });

  // mias
  const mias = fakeReplyInteraction({ sub: "mias", db });
  await fallosCommand.execute(mias);
  const miasEdit = mias.calls.find(c => c.kind === "edit").payload;
  assert.equal(mias.calls[0].payload.flags, 64);
  assert.match(miasEdit.embeds[0].toJSON().title, /Tus palabras falladas/);
  assert.equal(miasEdit.components[0].components[0].data.custom_id, "fallos:export:all:55");

  // de otro miembro
  const de = fakeReplyInteraction({ sub: "de", db, options: { miembro: { id: "66", username: "Otro" } } });
  await fallosCommand.execute(de);
  const deEdit = de.calls.find(c => c.kind === "edit").payload;
  assert.match(deEdit.embeds[0].toJSON().title, /Otro/);
  assert.equal(deEdit.components.length, 0);

  // ranking público
  const rank = fakeReplyInteraction({ sub: "ranking", db });
  await fallosCommand.execute(rank);
  assert.equal(rank.calls[0].kind, "defer");
  const rankEdit = rank.calls.find(c => c.kind === "edit").payload;
  assert.match(rankEdit.embeds[0].toJSON().title, /Palabras más falladas/);

  // borrar -> confirmación con botón
  const borrar = fakeReplyInteraction({ sub: "borrar", db });
  await fallosCommand.execute(borrar);
  assert.equal(borrar.calls[0].payload.flags, 64);
  assert.equal(borrar.calls[0].payload.components[0].components[0].data.custom_id, "fallos:wipe:55");

  // sin fallos
  const empty = fakeReplyInteraction({ sub: "mias", db, userId: "99" });
  await fallosCommand.execute(empty);
  assert.match(empty.calls.find(c => c.kind === "edit").payload.content, /Todavía no tienes/);
});

function fakeButtonInteraction({ customId, userId = "77", db, guildId = "g1", dmSendError = null }) {
  const calls = [];
  const dmMessages = [];
  const interaction = {
    calls,
    dmMessages,
    isButton: () => true,
    customId,
    user: { id: userId },
    guildId,
    client: {
      db,
      users: {
        fetch: async () => ({
          send: async payload => {
            if (dmSendError) throw new Error(dmSendError);
            dmMessages.push(payload);
            return { id: "dm1" };
          }
        })
      }
    },
    async reply(payload) { calls.push({ kind: "reply", payload }); return payload; },
    async deferReply(opts = {}) { calls.push({ kind: "defer", payload: opts }); },
    async editReply(payload) { calls.push({ kind: "edit", payload }); return payload; },
    async followUp(payload) { calls.push({ kind: "followUp", payload }); return payload; },
    async deferUpdate() { calls.push({ kind: "deferUpdate" }); },
    async update(payload) { calls.push({ kind: "update", payload }); return payload; }
  };
  return interaction;
}

test("fallos: botón DM (dueño, ajeno, DM cerrado con fallback efímero)", async () => {
  const db = new FakeDb();
  const report = await wordFails.saveMistakeReport(db, {
    userId: "77", guildId: "g1", channelId: "c1", mode: "oficial", deck: "btv1",
    items: [item("思う", "おもう", "fallo", "to think")], score: 49, maxScore: 50
  });

  // Otro usuario: efímero y sin DM.
  const other = fakeButtonInteraction({ customId: `fallos:dm:${report.token}`, userId: "99", db });
  await fallosEvent.execute(other);
  assert.match(other.calls[0].payload.content, /no es tuyo/);
  assert.equal(other.dmMessages.length, 0);

  // Dueño: manda DM con mención, embed y botón de exportar.
  const owner = fakeButtonInteraction({ customId: `fallos:dm:${report.token}`, userId: "77", db });
  await fallosEvent.execute(owner);
  assert.equal(owner.calls[0].kind, "defer");
  assert.equal(owner.calls[0].payload.flags, 64);
  assert.equal(owner.dmMessages.length, 1);
  assert.match(owner.dmMessages[0].content, /^<@77>/);
  assert.equal(owner.dmMessages[0].embeds.length, 1);
  assert.equal(owner.dmMessages[0].components[0].components[0].data.custom_id, `fallos:export:run:${report.token}`);
  assert.match(owner.calls.find(c => c.kind === "edit").payload.content, /Te mandé/);

  // DM cerrado: fallback efímero con los embeds y botones.
  const closed = fakeButtonInteraction({ customId: `fallos:dm:${report.token}`, userId: "77", db, dmSendError: "Cannot send messages to this user" });
  await fallosEvent.execute(closed);
  const fallback = closed.calls.find(c => c.kind === "edit").payload;
  assert.match(fallback.content, /No pude mandarte DM/);
  assert.equal(fallback.embeds.length, 1);
  assert.equal(fallback.components[0].components[0].data.custom_id, `fallos:export:run:${report.token}`);

  // Token inválido/expirado.
  const bad = fakeButtonInteraction({ customId: "fallos:dm:deadbeef", userId: "77", db });
  await fallosEvent.execute(bad);
  assert.match(bad.calls[0].payload.content, /expiró/);
});

test("fallos: botón exportar (partida y todo), ranking y borrar", async () => {
  const db = new FakeDb();
  const report = await wordFails.saveMistakeReport(db, {
    userId: "77", guildId: "g1", channelId: "c1", mode: "oficial", deck: "btv1",
    items: [item("思う", "おもう", "fallo", "to think")], score: 49, maxScore: 50
  });

  // Exportar corrida
  const exp = fakeButtonInteraction({ customId: `fallos:export:run:${report.token}`, userId: "77", db });
  await fallosEvent.execute(exp);
  const expEdit = exp.calls.find(c => c.kind === "edit").payload;
  assert.equal(expEdit.files.length, 2);
  assert.equal(expEdit.files[0].name, "fallos.txt");
  assert.equal(expEdit.files[1].name, "fallos-anki.tsv");
  assert.match(expEdit.content, /1\*\* palabra/);

  // Exportar historial completo (después de otro fallo)
  await wordFails.recordWordFails(db, { userId: "77", items: [item("猫", "ねこ", "fallo", "cat")], mode: "oficial" });
  const expAll = fakeButtonInteraction({ customId: "fallos:export:all:77", userId: "77", db });
  await fallosEvent.execute(expAll);
  const allEdit = expAll.calls.find(c => c.kind === "edit").payload;
  assert.equal(allEdit.files[0].name, "fallos.txt");
  assert.match(allEdit.content, /2\*\* palabra/);

  // Otro usuario no puede exportar lo ajeno.
  const foreign = fakeButtonInteraction({ customId: `fallos:export:all:77`, userId: "88", db });
  await fallosEvent.execute(foreign);
  assert.match(foreign.calls[0].payload.content, /no es tuyo/);

  // Ranking page button actualiza el mensaje.
  const rank = fakeButtonInteraction({ customId: "fallos:rank:0", userId: "12", db });
  await fallosEvent.execute(rank);
  const updated = rank.calls.find(c => c.kind === "update").payload;
  assert.match(updated.embeds[0].toJSON().title, /Palabras más falladas/);

  // Borrar: ajeno no puede; dueño borra sus stats.
  const wipeForeign = fakeButtonInteraction({ customId: "fallos:wipe:77", userId: "88", db });
  await fallosEvent.execute(wipeForeign);
  assert.match(wipeForeign.calls[0].payload.content, /no es tuyo/);
  assert.equal((await wordFails.listUserWordFails(db, "77")).length, 2);

  const wipe = fakeButtonInteraction({ customId: "fallos:wipe:77", userId: "77", db });
  await fallosEvent.execute(wipe);
  const wiped = wipe.calls.find(c => c.kind === "edit").payload;
  assert.match(wiped.content, /borré tu historial/);
  assert.equal((await wordFails.listUserWordFails(db, "77")).length, 0);
});

test("fallos: quiz libre fallido crea reporte y pone botón Fallos al DM en el mensaje final", async () => {
  nativeQuiz.resetNativeQuizSessions();
  const db = new FakeDb();
  const sent = [];
  const questionMessage = {
    id: "m1",
    async edit(payload) { sent.push(payload); return this; },
    async delete() {}
  };
  let nextMessageId = 1;
  const channel = {
    id: "chan-mistake-test",
    guild: { id: "g1" },
    async send(payload) {
      sent.push(payload);
      return { ...questionMessage, id: `m${nextMessageId++}` };
    }
  };
  const member = { id: "u1", displayName: "Test", roles: { cache: new Map() }, user: { username: "Test", displayAvatarURL: () => null } };
  const guild = { id: "g1", members: { fetch: async () => member }, roles: { fetch: async () => null }, channels: { fetch: async () => null } };
  const client = { db, users: { fetch: async () => null } };

  const started = await nativeQuiz.startSoloQuiz({
    client, userId: "u1", deckShortName: "btv1", guild, channel,
    custom: { questions: 3, maxMissed: 1, timeMs: 2000 }
  });
  assert.equal(started.ok, true);
  const session = nativeQuiz.getSession("chan-mistake-test");
  // Respuesta incorrecta: el tiempo (2 s) agota la pregunta, falla 1 vez y termina el quiz libre.
  await nativeQuiz.handleQuizAnswerMessage({
    guild: { id: "g1" }, channel: { id: "chan-mistake-test" },
    author: { id: "u1", bot: false }, content: "respuesta incorrecta",
    async delete() {}
  });

  // Espera a que termine (2 s de tiempo + 2.2 s de pausa de revelado) y se guarde el reporte.
  const deadline = Date.now() + 8000;
  let report = null;
  while (Date.now() < deadline) {
    const docs = await db.find({ kind: "quizMistakeReport" }).toArray();
    if (docs.length > 0) { report = docs[0]; break; }
    await new Promise(r => setTimeout(r, 200));
  }
  assert.ok(report, "debería haberse creado el reporte de fallos");
  assert.equal(report.userId, "u1");
  assert.equal(report.mode, "libre");
  assert.equal(report.deck, "btv1");
  assert.equal(report.items.length, 1);
  assert.equal(report.items[0].kind, "fallo");

  const finalMessage = sent.filter(p => typeof p.content === "string" && p.content.includes("Quiz libre terminado")).pop();
  assert.ok(finalMessage, "mensaje final del quiz libre");
  assert.ok(finalMessage.components?.length === 1, "debe llevar el botón");
  assert.equal(finalMessage.components[0].components[0].data.custom_id, `fallos:dm:${report.token}`);

  // El histórico quedó registrado.
  const list = await wordFails.listUserWordFails(db, "u1");
  assert.equal(list.length, 1);
  assert.equal(list[0].wrongCount, 1);
  nativeQuiz.resetNativeQuizSessions();
});
