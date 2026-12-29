import { test } from "node:test";
import assert from "node:assert/strict";
import reminders from "../lib/reminders.js";
import recordatorioCommand from "../commands/slash/recordatorio.js";
import poller from "../events/reminderPoller.js";

// 2026-12-29 12:00:00 en México (UTC-6) = 18:00 UTC
const NOW = new Date("2026-12-29T18:00:00Z");
const TZ = "America/Mexico_City";

function iso(input, now = NOW) {
  const res = reminders.parseReminderTime(input, { now, timeZone: TZ });
  assert.equal(res.ok, true, `debería parsear "${input}": ${res.error}`);
  return res.date.toISOString();
}

function bad(input, now = NOW) {
  const res = reminders.parseReminderTime(input, { now, timeZone: TZ });
  assert.equal(res.ok, false, `debería rechazar "${input}"`);
  return res;
}

test("recordatorio: tiempos relativos flexibles", () => {
  assert.equal(iso("30m"), "2026-12-29T18:30:00.000Z");
  assert.equal(iso("3h"), "2026-12-29T21:00:00.000Z");
  assert.equal(iso("45s"), "2026-12-29T18:00:45.000Z");
  assert.equal(iso("1d"), "2026-12-30T18:00:00.000Z");
  assert.equal(iso("1w"), "2027-01-05T18:00:00.000Z");
  assert.equal(iso("1d 12h"), "2026-12-31T06:00:00.000Z");
  assert.equal(iso("1d12h"), "2026-12-31T06:00:00.000Z");
  assert.equal(iso("2h30m"), "2026-12-29T20:30:00.000Z");
  assert.equal(iso("en 2 horas"), "2026-12-29T20:00:00.000Z");
  assert.equal(iso("dentro de 2 dias"), "2026-12-31T18:00:00.000Z");
  assert.equal(iso("1 hora y 30 minutos"), "2026-12-29T19:30:00.000Z");
  assert.equal(iso("media hora"), "2026-12-29T18:30:00.000Z");
  assert.equal(iso("un dia"), "2026-12-30T18:00:00.000Z");
  assert.equal(iso("2 semanas"), "2027-01-12T18:00:00.000Z");
  assert.equal(iso("1,5h"), "2026-12-29T19:30:00.000Z");
  assert.equal(iso("1 mes"), "2027-01-28T18:00:00.000Z");
});

test("recordatorio: fechas DD/MM/YY, DD/MM/YYYY, ISO y palabras, con hora opcional", () => {
  // 18:30 en México = 00:30 UTC del día siguiente
  assert.equal(iso("05/01/27 18:30"), "2027-01-06T00:30:00.000Z");
  assert.equal(iso("1/1/27"), "2027-01-01T15:00:00.000Z"); // sin hora => 09:00 local
  assert.equal(iso("25/12/2027"), "2027-12-25T15:00:00.000Z");
  assert.equal(iso("31/12/2026 23:59"), "2027-01-01T05:59:00.000Z");
  assert.equal(iso("2026-12-31 18:30"), "2027-01-01T00:30:00.000Z");
  assert.equal(iso("2026/12/31"), "2026-12-31T15:00:00.000Z");
  // Sin año: si ya pasó este año, se asume el siguiente.
  assert.equal(iso("25/12"), "2027-12-25T15:00:00.000Z");
  assert.equal(iso("30/12"), "2026-12-30T15:00:00.000Z");
  // Palabras
  assert.equal(iso("hoy 18:30"), "2026-12-30T00:30:00.000Z");
  assert.equal(iso("mañana 9:00"), "2026-12-30T15:00:00.000Z");
  assert.equal(iso("manana 9:00"), "2026-12-30T15:00:00.000Z");
  assert.equal(iso("pasado mañana"), "2026-12-31T15:00:00.000Z");
  // Hora suelta: hoy si aún no pasa, mañana si ya pasó.
  assert.equal(iso("18:30"), "2026-12-30T00:30:00.000Z");
  assert.equal(iso("a las 8 pm"), "2026-12-30T02:00:00.000Z");
  assert.equal(iso("09:00"), "2026-12-30T15:00:00.000Z");
  assert.equal(iso("01/01/2027 a las 6 pm"), "2027-01-02T00:00:00.000Z");
});

test("recordatorio: rechaza fechas pasadas, inválidas y demasiado lejanas", () => {
  assert.match(bad("28/12/2026").error, /ya pasó|pronto/);
  assert.match(bad("25/12/26").error, /ya pasó|pronto/);
  assert.match(bad("5s").error, /ya pasó|pronto/);
  assert.match(bad("31/02/2026").error, /no existe/);
  assert.match(bad("31/13/2026").error, /no existe/);
  assert.match(bad("0m").error, /No entendí|ya pasó/);
  assert.match(bad("abc").error, /No entendí/);
  assert.match(bad("").error, /Falta el tiempo/);
  assert.match(bad("01/01/2040").error, /demasiado lejos/);
  assert.match(bad("25/12/2026 25:00").error, /hora|entendí/);
});

test("recordatorio: embed lindo con campos, footer y mención", () => {
  const reminder = {
    reminderId: "abc12345",
    userId: "77",
    content: "Sacar la basura",
    remindAt: new Date("2026-12-29T18:30:00Z"),
    createdAt: new Date("2026-12-29T18:00:00Z")
  };
  const embed = reminders.buildReminderEmbed(reminder).toJSON();
  assert.equal(embed.color, 0xd9a23b);
  assert.match(embed.title, /recordatorio/i);
  assert.match(embed.description, /Sacar la basura/);
  const fieldNames = embed.fields.map(f => f.name);
  assert.ok(fieldNames.includes("🕒 Programado para"));
  assert.ok(fieldNames.includes("🆔 ID"));
  const scheduled = embed.fields.find(f => f.name === "🕒 Programado para").value;
  const unix = Math.floor(new Date("2026-12-29T18:30:00Z").getTime() / 1000);
  assert.ok(scheduled.includes(`<t:${unix}:F>`) && scheduled.includes(`<t:${unix}:R>`));
  assert.equal(embed.footer.text, "BtV · Recordatorios");
  assert.ok(embed.timestamp);

  const payload = reminders.buildReminderPayload(reminder);
  assert.match(payload.content, /^<@77> /);
  assert.deepEqual(payload.allowedMentions, { parse: [], users: ["77"] });
  assert.equal(payload.embeds.length, 1);
});

class FakeDb {
  constructor() { this.docs = new Map(); }
  insertOne(doc) {
    if (this.docs.has(doc._id)) throw new Error("dup");
    this.docs.set(doc._id, structuredClone(doc));
    return Promise.resolve({ insertedId: doc._id });
  }
  findOne(filter) {
    for (const doc of this.docs.values()) {
      if (this.matches(doc, filter)) return Promise.resolve(structuredClone(doc));
    }
    return Promise.resolve(null);
  }
  matches(doc, filter = {}) {
    return Object.entries(filter).every(([k, v]) => {
      if (v && typeof v === "object" && !(v instanceof Date)) {
        if ("$lte" in v) return doc[k] instanceof Date && doc[k].getTime() <= new Date(v.$lte).getTime();
        if ("$ne" in v) return doc[k] !== v.$ne;
      }
      return doc[k] === v;
    });
  }
  updateOne(filter, update) {
    for (const doc of this.docs.values()) {
      if (this.matches(doc, filter)) {
        Object.assign(doc, structuredClone(update.$set || {}));
        return Promise.resolve({ matchedCount: 1 });
      }
    }
    return Promise.resolve({ matchedCount: 0 });
  }
  findOneAndUpdate(filter, update) {
    for (const doc of this.docs.values()) {
      if (this.matches(doc, filter)) {
        Object.assign(doc, structuredClone(update.$set || {}));
        return Promise.resolve(structuredClone(doc));
      }
    }
    return Promise.resolve(null);
  }
  find(filter = {}) {
    const docs = [...this.docs.values()].filter(d => this.matches(d, filter)).map(d => structuredClone(d));
    const cursor = {
      sort(spec) {
        const [key, dir] = Object.entries(spec)[0];
        docs.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * dir);
        return cursor;
      },
      limit(n) { docs.splice(n); return cursor; },
      toArray() { return Promise.resolve(docs); }
    };
    return cursor;
  }
  async countDocuments(filter) {
    return [...this.docs.values()].filter(d => this.matches(d, filter)).length;
  }
}

test("recordatorio: crear, listar, contar, cancelar y obtener pendientes", async () => {
  const db = new FakeDb();
  const r1 = await reminders.createReminder(db, {
    userId: "1", guildId: "g", channelId: "c1", content: "primero",
    remindAt: new Date("2026-12-29T18:10:00Z"), now: NOW
  });
  const r2 = await reminders.createReminder(db, {
    userId: "1", guildId: "g", channelId: "c2", content: "segundo",
    remindAt: new Date("2026-12-29T18:20:00Z"), now: NOW
  });
  await reminders.createReminder(db, {
    userId: "2", guildId: "g", channelId: "c1", content: "otro usuario",
    remindAt: new Date("2026-12-29T18:05:00Z"), now: NOW
  });
  assert.match(r1.reminderId, /^[a-f0-9]{8}$/);
  assert.equal(r1._id, `recordatorio:${r1.reminderId}`);

  const pending = await reminders.listPendingReminders(db, "1");
  assert.deepEqual(pending.map(r => r.content), ["primero", "segundo"]);
  assert.equal(await reminders.countPendingReminders(db, "1"), 2);

  const cancelled = await reminders.cancelReminder(db, "1", r1.reminderId);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(await reminders.cancelReminder(db, "1", r1.reminderId), null);
  assert.equal(await reminders.cancelReminder(db, "2", r2.reminderId), null, "no puede cancelar de otro usuario");
  assert.deepEqual((await reminders.listPendingReminders(db, "1")).map(r => r.content), ["segundo"]);

  const due = await reminders.getDueReminders(db, new Date("2026-12-29T18:15:00Z"));
  assert.deepEqual(due.map(r => r.content), ["otro usuario"]);
  const dueLater = await reminders.getDueReminders(db, new Date("2026-12-29T18:25:00Z"));
  assert.deepEqual(dueLater.map(r => r.content).sort(), ["otro usuario", "segundo"].sort());
});

test("recordatorio: deliverReminder menciona al usuario con embed y marca sent", async () => {
  const db = new FakeDb();
  const reminder = await reminders.createReminder(db, {
    userId: "77", guildId: "g", channelId: "c1", content: "Comprar leche",
    remindAt: new Date("2026-12-29T18:00:00Z"), now: NOW
  });
  const sent = [];
  const channel = {
    id: "c1",
    isTextBased: () => true,
    async send(payload) { sent.push(payload); return { id: "m1" }; }
  };
  const client = {
    db,
    channels: { cache: new Map([["c1", channel]]), fetch: async () => channel }
  };
  const res = await reminders.deliverReminder(client, reminder, { now: new Date("2026-12-29T18:00:05Z") });
  assert.equal(res.sent, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /<@77>/);
  assert.equal(sent[0].embeds.length, 1);
  const stored = await db.findOne({ _id: reminder._id });
  assert.equal(stored.status, "sent");
  assert.equal(stored.messageId, "m1");
  assert.ok(stored.sentAt instanceof Date);

  // No se vuelve a enviar (ya no está pending).
  const again = await reminders.deliverReminder(client, reminder, { now: new Date("2026-12-29T18:00:10Z") });
  assert.equal(again.sent, false);
  assert.equal(sent.length, 1);
});

test("recordatorio: deliverReminder marca failed si el canal no existe", async () => {
  const db = new FakeDb();
  const reminder = await reminders.createReminder(db, {
    userId: "77", guildId: "g", channelId: "fantasma", content: "x",
    remindAt: new Date("2026-12-29T18:00:00Z"), now: NOW
  });
  const client = { db, channels: { cache: new Map(), fetch: async () => null } };
  const res = await reminders.deliverReminder(client, reminder, { now: new Date("2026-12-29T18:00:05Z") });
  assert.equal(res.sent, false);
  const stored = await db.findOne({ _id: reminder._id });
  assert.equal(stored.status, "failed");
  assert.equal(stored.error, "channel-unavailable");
});

test("recordatorio: comando con subcomandos crear/lista/cancelar y autocomplete", async () => {
  const json = recordatorioCommand.data.toJSON();
  assert.equal(json.name, "recordatorio");
  assert.deepEqual(json.options.map(o => o.name), ["crear", "lista", "cancelar"]);
  const crear = json.options.find(o => o.name === "crear");
  const opts = Object.fromEntries(crear.options.map(o => [o.name, o]));
  assert.ok(opts.que.required && opts.cuando.required);
  assert.ok(!opts.canal.required);
  const cancelar = json.options.find(o => o.name === "cancelar");
  assert.equal(cancelar.options[0].name, "id");
  assert.equal(cancelar.options[0].autocomplete, true);

  const db = new FakeDb();
  const replies = [];
  const makeInteraction = (sub, options = {}, userId = "55") => ({
    commandName: "recordatorio",
    user: { id: userId },
    guildId: "g1",
    channel: { id: "chan-actual", isTextBased: () => true },
    channelId: "chan-actual",
    client: { db },
    options: {
      getSubcommand: () => sub,
      getString: name => options[name] ?? null,
      getChannel: name => options[name] ?? null
    },
    async reply(payload) { replies.push(payload); return payload; },
    async followUp(payload) { replies.push(payload); return payload; }
  });

  // crear
  await recordatorioCommand.execute(makeInteraction("crear", { que: "Estudiar kanji", cuando: "3h" }));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].flags, 64);
  assert.equal(replies[0].embeds.length, 1);
  assert.match(replies[0].embeds[0].toJSON().title, /Recordatorio programado/);
  const pending = await reminders.listPendingReminders(db, "55");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].content, "Estudiar kanji");
  assert.equal(pending[0].channelId, "chan-actual");
  const expectedMs = Date.now() + 3 * 3600 * 1000;
  assert.ok(Math.abs(pending[0].remindAt.getTime() - expectedMs) < 5000, "3h desde ahora");

  // crear con tiempo inválido
  await recordatorioCommand.execute(makeInteraction("crear", { que: "x", cuando: "cuando sea" }));
  assert.match(replies[1].content, /❌/);

  // lista
  await recordatorioCommand.execute(makeInteraction("lista", {}));
  const listEmbed = replies[2].embeds[0].toJSON();
  assert.match(listEmbed.description, /Estudiar kanji/);

  // autocomplete
  let choices = null;
  const acInteraction = {
    user: { id: "55" },
    client: { db },
    options: { getFocused: () => ({ name: "id", value: "" }), getString: () => null },
    respond: async c => { choices = c; }
  };
  await recordatorioCommand.autocomplete(acInteraction);
  assert.equal(choices.length, 1);
  assert.equal(choices[0].value, pending[0].reminderId);

  // cancelar
  await recordatorioCommand.execute(makeInteraction("cancelar", { id: pending[0].reminderId }));
  assert.equal((await reminders.listPendingReminders(db, "55")).length, 0);
  assert.match(replies[3].embeds[0].toJSON().title, /cancelado/);
});

test("recordatorio: poller es un evento clientReady once", () => {
  assert.equal(poller.name, "clientReady");
  assert.equal(poller.once, true);
  assert.equal(typeof poller.execute, "function");
});
