import { test } from "node:test";
import assert from "node:assert/strict";
import quizPromise from "../lib/quizPromise.js";
import { buildPromisePrompt } from "../lib/quizPromiseFlow.js";

class FakeDb {
  constructor() { this.docs = new Map(); }
  clone(v) { return v == null ? v : structuredClone(v); }
  async findOne(filter) {
    const doc = this.docs.get(filter._id);
    if (!doc) return null;
    for (const [k, v] of Object.entries(filter)) if (k !== "_id" && doc[k] !== v) return null;
    return this.clone(doc);
  }
  async updateOne(filter, update, options = {}) {
    let doc = this.docs.get(filter._id);
    const inserted = !doc;
    if (!doc) {
      if (!options.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      doc = { _id: filter._id, ...(update.$setOnInsert || {}) };
      this.docs.set(filter._id, doc);
    }
    for (const [k, v] of Object.entries(update.$set || {})) doc[k] = v;
    for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (Number(doc[k]) || 0) + v;
    return { matchedCount: inserted ? 0 : 1, modifiedCount: 1, upsertedCount: inserted ? 1 : 0 };
  }
  async findOneAndUpdate(filter, update, options = {}) {
    const doc = await this.findOne(filter);
    if (!doc) return null;
    await this.updateOne({ _id: doc._id }, update, options);
    return this.findOne({ _id: doc._id });
  }
  find(filter = {}) {
    const matches = doc => Object.entries(filter).every(([k, v]) => {
      if (v && typeof v === "object" && !(v instanceof Date)) {
        if ("$lte" in v) {
          const actual = doc[k];
          return actual instanceof Date && actual.getTime() <= new Date(v.$lte).getTime();
        }
        if ("$ne" in v) return doc[k] !== v.$ne;
        return true;
      }
      return doc[k] === v;
    });
    const docs = [...this.docs.values()].filter(matches).map(d => this.clone(d));
    const cursor = {
      limit() { return cursor; },
      sort() { return cursor; },
      async toArray() { return docs; }
    };
    return cursor;
  }
}

test("quizPromise: recordatorios por etapas (1.º, 2.º y límite final) sin repetir", async () => {
  const db = new FakeDb();
  const now = new Date("2026-12-22T12:00:00Z");
  await quizPromise.startPromise(db, { discordId: "42", guildId: "g", channelId: "c", promiseRoleId: "feo", accessRoleId: "hanny", now });
  const pending = await quizPromise.isPending(db, "42");
  assert.equal(pending.status, "pending");
  assert.equal(pending.promiseRoleId, "feo");

  const opts = { stages: [50, 100, 150], now };
  for (let i = 1; i < 50; i += 1) {
    assert.equal((await quizPromise.recordPendingMessage(db, "42", opts)).shouldNag, false, `mensaje ${i}`);
  }
  let r = await quizPromise.recordPendingMessage(db, "42", opts);
  assert.equal(r.shouldNag, true);
  assert.equal(r.count, 50);
  assert.equal(r.stage, 1);
  assert.equal(r.threshold, 50);

  for (let i = 51; i < 100; i += 1) {
    assert.equal((await quizPromise.recordPendingMessage(db, "42", opts)).shouldNag, false, `mensaje ${i}`);
  }
  r = await quizPromise.recordPendingMessage(db, "42", opts);
  assert.equal(r.shouldNag, true);
  assert.equal(r.count, 100);
  assert.equal(r.stage, 2);

  for (let i = 101; i < 150; i += 1) {
    assert.equal((await quizPromise.recordPendingMessage(db, "42", opts)).shouldNag, false, `mensaje ${i}`);
  }
  r = await quizPromise.recordPendingMessage(db, "42", opts);
  assert.equal(r.shouldNag, true);
  assert.equal(r.count, 150);
  assert.equal(r.stage, 3);

  // Tras el límite de 150 sigue insistiendo cada 150 mensajes (300, 450, ...).
  for (let i = 151; i < 300; i += 1) {
    assert.equal((await quizPromise.recordPendingMessage(db, "42", opts)).shouldNag, false, `mensaje ${i}`);
  }
  r = await quizPromise.recordPendingMessage(db, "42", opts);
  assert.equal(r.shouldNag, true);
  assert.equal(r.count, 300);
  assert.equal(r.stage, 3);
  assert.equal(r.threshold, 300);

  for (let i = 301; i < 450; i += 1) {
    assert.equal((await quizPromise.recordPendingMessage(db, "42", opts)).shouldNag, false, `mensaje ${i}`);
  }
  r = await quizPromise.recordPendingMessage(db, "42", opts);
  assert.equal(r.shouldNag, true);
  assert.equal(r.count, 450);
  assert.equal(r.stage, 3);
  assert.equal(r.threshold, 450);
});

test("quizPromise: solo se completa una vez y deja de molestar", async () => {
  const db = new FakeDb();
  await quizPromise.startPromise(db, { discordId: "7", guildId: "g", channelId: "c" });
  const first = await quizPromise.completePromise(db, "7");
  assert.equal(first.status, "completed");
  const second = await quizPromise.completePromise(db, "7");
  assert.equal(second, null);
  assert.equal(await quizPromise.isPending(db, "7"), null);
  const r = await quizPromise.recordPendingMessage(db, "7", { stages: [1] });
  assert.equal(r.shouldNag, false);
});

test("quizPromise: el panel menciona al owner como お兄ちゃん y trae dos botones", () => {
  const ownerPanel = buildPromisePrompt({ id: "515723984398974988" });
  assert.ok(ownerPanel.content.includes("お兄ちゃん"));
  assert.ok(!ownerPanel.content.includes("<@515723984398974988>"));
  assert.equal(ownerPanel.components[0].components.length, 2);
  const ids = ownerPanel.components[0].components.map(c => c.data.custom_id);
  assert.deepEqual(ids, ["quizpromise:help:515723984398974988", "quizpromise:later:515723984398974988"]);

  const userPanel = buildPromisePrompt({ id: "123" });
  assert.ok(userPanel.content.includes("<@123>"));
  assert.ok(!userPanel.content.includes("お兄ちゃん"));
});

test("quizPromise: el botón 'Lo haré después' da acceso, rol feo y guarda la promesa", async () => {
  const { handleQuizPromiseInteraction } = await import("../lib/quizPromiseFlow.js");
  const quizPromise = (await import("../lib/quizPromise.js")).default;
  const config = (await import("../lib/config.js")).default;
  const db = new FakeDb();

  const roles = new Map([
    [config.UMARU.quizAccessRoleId, { id: config.UMARU.quizAccessRoleId, name: "ハニー" }],
    ["feo-role", { id: "feo-role", name: "FE@ SIN QUIZ" }]
  ]);
  const memberRoles = new Set();
  const member = {
    id: "515723984398974988",
    roles: {
      cache: { has: id => memberRoles.has(id) },
      add: async id => { memberRoles.add(id); },
      remove: async id => { memberRoles.delete(id); }
    }
  };
  const guild = {
    id: "g1",
    roles: {
      cache: { get: id => roles.get(id), values: () => roles.values() },
      create: async () => { throw new Error("no debería crear si ya existe"); }
    },
    members: { fetch: async () => member }
  };
  let edited = null;
  const interaction = {
    customId: "quizpromise:later:515723984398974988",
    user: { id: "515723984398974988" },
    guild,
    client: { db },
    channelId: "c1",
    deferReply: async () => {},
    editReply: async payload => { edited = payload; }
  };

  const handled = await handleQuizPromiseInteraction(interaction);
  assert.equal(handled, true);
  assert.ok(memberRoles.has(config.UMARU.quizAccessRoleId));
  assert.ok(memberRoles.has("feo-role"));
  const pending = await quizPromise.isPending(db, "515723984398974988");
  assert.equal(pending.status, "pending");
  assert.equal(pending.promiseRoleId, "feo-role");
  assert.ok(edited.content.includes("お兄ちゃん"));
  assert.ok(!edited.content.includes("<@515723984398974988>"));
});

test("quizPromise: startPromise guarda origen admin, motivo y roles previos", async () => {
  const db = new FakeDb();
  const now = new Date("2026-12-22T12:00:00Z");
  await quizPromise.startPromise(db, {
    discordId: "99",
    guildId: "g",
    channelId: "c",
    promiseRoleId: "feo",
    accessRoleId: "hanny",
    source: "admin",
    forcedBy: "admin-1",
    reason: "prueba",
    previousRoleIds: ["hanny", "btv4"],
    now
  });
  const pending = await quizPromise.isPending(db, "99");
  assert.equal(pending.source, "admin");
  assert.equal(pending.forcedBy, "admin-1");
  assert.equal(pending.reason, "prueba");
  assert.deepEqual(pending.previousRoleIds, ["hanny", "btv4"]);
  const completed = await quizPromise.completePromise(db, "99", { now });
  assert.equal(completed.status, "completed");
  assert.equal(completed.source, "admin");
});

test("quizPromise: parseDuration entiende s/m/h/d/w, compuestos y rechaza basura", () => {
  assert.equal(quizPromise.parseDuration("30m"), 30 * 60 * 1000);
  assert.equal(quizPromise.parseDuration("1h"), 60 * 60 * 1000);
  assert.equal(quizPromise.parseDuration("1d"), 24 * 60 * 60 * 1000);
  assert.equal(quizPromise.parseDuration("1w"), 7 * 24 * 60 * 60 * 1000);
  assert.equal(quizPromise.parseDuration("45s"), 45 * 1000);
  assert.equal(quizPromise.parseDuration(" 1d 12h "), 36 * 60 * 60 * 1000);
  assert.equal(quizPromise.parseDuration("2h30m"), 2.5 * 60 * 60 * 1000);
  assert.equal(quizPromise.parseDuration("1.5h"), 90 * 60 * 1000);
  for (const bad of ["", "   ", "abc", "0d", "-1d", "1x", "d1", "1 d x", "1d 1", null, undefined]) {
    assert.equal(quizPromise.parseDuration(bad), null, `debería rechazar: ${JSON.stringify(bad)}`);
  }
});

test("quizPromise: forceQuizPromise quita TODOS los roles Hanny (incluido ハニー) y deja solo FE@ SIN QUIZ", async () => {
  const { forceQuizPromise } = await import("../lib/quizPromiseFlow.js");
  const umaru = (await import("../lib/umaru.js")).default;
  const config = (await import("../lib/config.js")).default;
  const db = new FakeDb();
  const accessId = config.UMARU.quizAccessRoleId;
  const btv2 = umaru.HANNY_ROLES[1].roleId;
  const btv4 = umaru.HANNY_ROLES[3].roleId;
  const roles = new Map([
    [accessId, { id: accessId, name: "ハニー" }],
    ["feo-role", { id: "feo-role", name: "FE@ SIN QUIZ" }]
  ]);
  const memberRoles = new Set([accessId, btv2, btv4]);
  const member = {
    id: "77",
    displayName: "Test",
    user: { username: "Test" },
    roles: {
      cache: { has: id => memberRoles.has(id) },
      add: async id => { memberRoles.add(id); },
      remove: async id => { memberRoles.delete(id); }
    }
  };
  const guild = {
    id: "g1",
    roles: {
      cache: { get: id => roles.get(id), values: () => roles.values(), has: id => roles.has(id) },
      create: async () => { throw new Error("no debería crear"); }
    }
  };

  const res = await forceQuizPromise({
    member,
    guild,
    db,
    adminId: "admin-1",
    channelId: "c1",
    reason: "prueba",
    now: new Date("2026-12-22T12:00:00Z")
  });

  assert.equal(memberRoles.has(accessId), false, "ハニー no debe quedarse");
  assert.equal(memberRoles.has("feo-role"), true);
  assert.equal(memberRoles.has(btv2), false);
  assert.equal(memberRoles.has(btv4), false);
  assert.deepEqual([...res.removedRoleIds].sort(), [accessId, btv2, btv4].sort());
  assert.equal(res.suspendedUntil, null);

  const pending = await quizPromise.isPending(db, "77");
  assert.equal(pending.status, "pending");
  assert.equal(pending.source, "admin");
  assert.equal(pending.forcedBy, "admin-1");
  assert.equal(pending.reason, "prueba");
  assert.equal(pending.promiseRoleId, "feo-role");
  assert.equal(pending.accessRoleId, accessId);
  assert.equal(pending.suspendedUntil, null);
  assert.deepEqual(pending.previousRoleIds, [accessId, btv2, btv4]);
});

test("quizPromise: suspensión con time guarda suspendedUntil y vencida devuelve acceso sin quiz", async () => {
  const { forceQuizPromise, releaseExpiredSuspensions, buildSuspendedPrompt } = await import("../lib/quizPromiseFlow.js");
  const umaru = (await import("../lib/umaru.js")).default;
  const config = (await import("../lib/config.js")).default;
  const db = new FakeDb();
  const now = new Date("2026-12-29T12:00:00Z");
  const accessId = config.UMARU.quizAccessRoleId;
  const btv3 = umaru.HANNY_ROLES[2].roleId;
  const roles = new Map([
    [accessId, { id: accessId, name: "ハニー" }],
    [btv3, { id: btv3, name: "ブルーハニー" }],
    ["feo-role", { id: "feo-role", name: "FE@ SIN QUIZ" }]
  ]);
  const memberRoles = new Set([accessId, btv3]);
  const member = {
    id: "88",
    displayName: "Test",
    user: { username: "Test" },
    roles: {
      cache: { has: id => memberRoles.has(id) },
      add: async id => { memberRoles.add(id); },
      remove: async id => { memberRoles.delete(id); }
    }
  };
  const sent = [];
  const quizChannel = {
    id: "quiz-entry",
    isTextBased: () => true,
    async send(payload) { sent.push(payload); return { id: "m1" }; }
  };
  const guild = {
    id: "g1",
    roles: {
      cache: { get: id => roles.get(id), values: () => roles.values(), has: id => roles.has(id) },
      create: async () => { throw new Error("no debería crear"); }
    },
    members: { fetch: async () => member },
    channels: { cache: new Map([["quiz-entry", quizChannel]]), fetch: async () => quizChannel }
  };

  const res = await forceQuizPromise({
    member, guild, db, adminId: "admin-1", channelId: "c1",
    reason: "reflexión", durationMs: 24 * 60 * 60 * 1000, now
  });
  assert.equal(res.suspendedUntil.toISOString(), "2026-12-30T12:00:00.000Z");
  assert.equal(memberRoles.has(accessId), false);
  assert.equal(memberRoles.has(btv3), false);
  assert.equal(memberRoles.has("feo-role"), true);
  const pending = await quizPromise.isPending(db, "88");
  assert.equal(pending.suspendedUntil.toISOString(), "2026-12-30T12:00:00.000Z");

  const prompt = buildSuspendedPrompt(member, { suspendedUntil: res.suspendedUntil });
  assert.match(prompt.content, /<@88>/);
  assert.match(prompt.content, /<t:\d+:R>/);
  assert.equal(prompt.components[0].components[0].data.custom_id, "quizpromise:help:88");

  const client = {
    db,
    guilds: { cache: new Map([["g1", guild]]), fetch: async () => guild }
  };

  // Antes de vencer: no se libera.
  let out = await releaseExpiredSuspensions(client, { now: new Date(now.getTime() + 60 * 1000) });
  assert.equal(out.released.length, 0);
  assert.equal(memberRoles.has(accessId), false);
  assert.equal((await quizPromise.isPending(db, "88"))?.status, "pending");

  // Al vencer: recupera ハニー y ブルーハニー, pierde FE@ SIN QUIZ, promesa completada y aviso.
  out = await releaseExpiredSuspensions(client, { now: new Date(now.getTime() + 24 * 60 * 60 * 1000) });
  assert.equal(out.released.length, 1);
  assert.equal(out.released[0].userId, "88");
  assert.equal(memberRoles.has(accessId), true);
  assert.equal(memberRoles.has(btv3), true);
  assert.equal(memberRoles.has("feo-role"), false);
  const after = await quizPromise.getPromise(db, "88");
  assert.equal(after.status, "completed");
  assert.equal(after.completedBy, "timeout");
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /Suspensión cumplida/);
  assert.match(sent[0].content, /<@88>/);

  // Una segunda pasada ya no hace nada.
  out = await releaseExpiredSuspensions(client, { now: new Date(now.getTime() + 48 * 60 * 60 * 1000) });
  assert.equal(out.released.length, 0);
  assert.equal(sent.length, 1);
});

test("suspender: comando admin con opción miembro obligatoria y opción time opcional", async () => {
  const mod = await import("../commands/slash/suspender.js");
  const json = mod.default.data.toJSON();
  assert.equal(json.name, "suspender");
  const memberOpt = json.options.find(o => o.name === "miembro");
  assert.ok(memberOpt);
  assert.equal(memberOpt.required, true);
  const timeOpt = json.options.find(o => o.name === "time");
  assert.ok(timeOpt);
  assert.equal(timeOpt.type, 3);
  assert.ok(!timeOpt.required);
});
