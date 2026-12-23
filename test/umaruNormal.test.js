import { test } from "node:test";
import assert from "node:assert/strict";
import umaru from "../lib/umaru.js";
import config from "../lib/config.js";
import {
  HOLIDAYS,
  getActiveHoliday,
  holidayCategory,
  holidayGreetingDocId,
  claimHolidayGreeting,
  normalToneFor
} from "../lib/umaruCalendar.js";
import birthdays from "../lib/birthdays.js";
import cumpleanos from "../commands/slash/cumpleanos.js";
import { shouldSkipUmaruNormalMessage } from "../events/umaruNormal.js";

const OWNER_ID = "515723984398974988";
const ROLE_KEYS = ["none", "btv1", "btv2", "btv3", "btv4", "btv5", "btv6", "btv7", "btv8", "btv9"];
const ALL_TONES = ["owner", ...ROLE_KEYS];

class FakeDb {
  constructor() {
    this.docs = new Map();
  }
  async findOne(filter) {
    const doc = this.docs.get(filter._id);
    return doc ? structuredClone(doc) : null;
  }
  async updateOne(filter, update, options = {}) {
    const existing = this.docs.get(filter._id);
    if (!existing && options.upsert) {
      const fresh = { _id: filter._id, ...(update.$setOnInsert || {}), ...(update.$set || {}) };
      this.docs.set(filter._id, structuredClone(fresh));
      return { upsertedCount: 1, modifiedCount: 1 };
    }
    if (!existing) return { upsertedCount: 0, modifiedCount: 0 };
    Object.assign(existing, update.$set || {});
    return { upsertedCount: 0, modifiedCount: 1 };
  }
  async deleteOne(filter) {
    return { deletedCount: this.docs.delete(filter._id) ? 1 : 0 };
  }
}

test("festivos: la ventana cubre el día completo en Japón y México (Navidad)", () => {
  assert.equal(getActiveHoliday(new Date("2026-12-24T14:59:59Z")), null);
  const start = getActiveHoliday(new Date("2026-12-24T15:00:00Z"));
  assert.equal(start?.holiday.id, "christmas");
  assert.equal(start?.year, 2026);
  const end = getActiveHoliday(new Date("2026-12-26T05:59:59Z"));
  assert.equal(end?.holiday.id, "christmas");
  assert.equal(getActiveHoliday(new Date("2026-12-26T06:00:00Z")), null);
});

test("festivos: Golden Week funciona como rango y hay 16 festivos", () => {
  assert.equal(HOLIDAYS.length, 16);
  const gwStart = getActiveHoliday(new Date("2027-04-28T15:00:00Z"));
  assert.equal(gwStart?.holiday.id, "golden_week");
  const gwEnd = getActiveHoliday(new Date("2027-05-06T05:59:59Z"));
  assert.equal(gwEnd?.holiday.id, "golden_week");
  assert.equal(getActiveHoliday(new Date("2027-05-07T06:00:00Z")), null);
});

test("umaru normal: 10 frases por festivo y por tono, incluyendo owner, sin repetir ni placeholders", () => {
  const categories = [
    ...HOLIDAYS.map(holiday => holidayCategory(holiday)),
    "birthday",
    "birthdayReminder"
  ];
  for (const category of categories) {
    assert.ok(umaru.PHRASES[category], `falta categoría ${category}`);
    for (const tone of ALL_TONES) {
      const list = umaru.PHRASES[category][tone];
      assert.ok(Array.isArray(list), `${category}/${tone} no existe`);
      assert.equal(list.length, 10, `${category}/${tone} debe tener 10 frases`);
      assert.equal(new Set(list).size, 10, `${category}/${tone} tiene frases repetidas`);
      for (const line of list) {
        assert.ok(line.includes("{target}"), `${category}/${tone} sin {target}: ${line}`);
        assert.ok(!/\{(?!target\})[a-zA-Z_]+\}/.test(line), `${category}/${tone} tiene placeholder raro: ${line}`);
      }
    }
  }
});

test("umaru normal: el owner recibe tono especial con お兄ちゃん; los demás su tono Hanny", () => {
  umaru.resetPhraseBags();
  assert.equal(normalToneFor(["1499962921235517530"], OWNER_ID), "owner");
  assert.equal(normalToneFor(["1499962921235517530"], "123"), "btv4");
  assert.equal(normalToneFor([], "123"), "none");

  const ownerLine = umaru.phraseFor({ category: "holiday_christmas", tone: "owner", userId: OWNER_ID });
  assert.ok(ownerLine.includes("お兄ちゃん"));
  assert.ok(!ownerLine.includes(`<@${OWNER_ID}>`));

  const otherLine = umaru.phraseFor({ category: "holiday_christmas", tone: "btv4", userId: "999" });
  assert.ok(otherLine.includes("<@999>"));
  assert.ok(!otherLine.includes("お兄ちゃん"));

  const lines = [];
  for (let i = 0; i < 10; i += 1) {
    lines.push(umaru.phraseFor({ category: "holiday_tanabata", tone: "btv4", userId: "999" }));
  }
  assert.equal(new Set(lines).size, 10);
});

test("festivos: la felicitación se reserva una sola vez por miembro y festivo", async () => {
  const db = new FakeDb();
  const args = {
    userId: "123",
    guildId: "g1",
    channelId: "c1",
    holiday: { id: "christmas" },
    year: 2026
  };
  assert.equal(await claimHolidayGreeting(db, args), true);
  assert.equal(await claimHolidayGreeting(db, args), false);
  assert.ok(await db.findOne({ _id: holidayGreetingDocId("123", "christmas", 2026) }));
});

test("cumpleaños: validación, guardar, ver, borrar y no me interesa", async () => {
  const db = new FakeDb();
  assert.equal(birthdays.validateBirthday(29, 2).valid, true);
  assert.equal(birthdays.validateBirthday(30, 2).valid, false);
  assert.equal(birthdays.validateBirthday(31, 4).valid, false);
  assert.equal(birthdays.validateBirthday(1, 13).valid, false);

  const saved = await birthdays.setBirthday(db, "42", { day: 7, month: 7 });
  assert.equal(saved.day, 7);
  assert.equal(saved.month, 7);
  assert.equal(birthdays.formatBirthday(saved), "7 de julio");
  assert.ok(await birthdays.getBirthday(db, "42"));

  await birthdays.declineBirthday(db, "42");
  const declined = await birthdays.getBirthday(db, "42");
  assert.equal(declined.declined, true);
  assert.equal(birthdays.isBirthdayMatch(declined, "07-07"), false);

  const cleared = await birthdays.clearBirthday(db, "42");
  assert.equal(cleared, true);
  assert.equal(await birthdays.getBirthday(db, "42"), null);
});

test("cumpleaños: ventana Japón -> México y reserva única de la felicitación", async () => {
  const doc = { day: 25, month: 12, declined: false };
  assert.equal(birthdays.getActiveBirthday(doc, new Date("2026-12-24T14:59:59Z")), null);
  assert.equal(birthdays.getActiveBirthday(doc, new Date("2026-12-24T15:00:00Z"))?.year, 2026);
  assert.equal(birthdays.getActiveBirthday(doc, new Date("2026-12-26T05:59:59Z"))?.year, 2026);
  assert.equal(birthdays.getActiveBirthday(doc, new Date("2026-12-26T06:00:00Z")), null);

  const db = new FakeDb();
  assert.equal(await birthdays.claimBirthdayGreeting(db, { userId: "42", guildId: "g", channelId: "c", year: 2026 }), true);
  assert.equal(await birthdays.claimBirthdayGreeting(db, { userId: "42", guildId: "g", channelId: "c", year: 2026 }), false);
});

test("recordatorio de cumpleaños: probabilidades 1/5, 1/10, ... y reinicio tras avisar", async () => {
  const db = new FakeDb();
  const sequence = [0, 0.9, 0.1, 0, 0.15, 0.05];
  let index = 0;
  const rng = () => sequence[index++] ?? 0;
  const opts = { rng, firstMin: 2, firstMax: 2, repeatMin: 2, repeatMax: 2 };

  // Mensaje 1: aún no llega al umbral (2).
  const r1 = await birthdays.recordBirthdayReminderMessage(db, "42", opts);
  assert.equal(r1.shouldRemind, false);
  // Mensaje 2: umbral alcanzado, tira 0.9 >= 1/5 -> no avisa.
  const r2 = await birthdays.recordBirthdayReminderMessage(db, "42", opts);
  assert.equal(r2.shouldRemind, false);
  assert.equal(r2.probability, 1 / 5);
  // Mensaje 3: tira 0.1 < 1/5 -> primer aviso; reinicia contador.
  const r3 = await birthdays.recordBirthdayReminderMessage(db, "42", opts);
  assert.equal(r3.shouldRemind, true);
  assert.equal(r3.reminderCount, 1);

  // Dos mensajes para volver al umbral; el segundo tira 0.15 >= 1/10 -> no avisa.
  assert.equal((await birthdays.recordBirthdayReminderMessage(db, "42", opts)).shouldRemind, false);
  const secondTry = await birthdays.recordBirthdayReminderMessage(db, "42", opts);
  assert.equal(secondTry.shouldRemind, false);
  assert.equal(secondTry.probability, 1 / 10);
  // Siguiente mensaje: 0.05 < 1/10 -> segundo aviso.
  const later = await birthdays.recordBirthdayReminderMessage(db, "42", opts);
  assert.equal(later.shouldRemind, true);
  assert.equal(later.reminderCount, 2);

  assert.equal(birthdays.birthdayReminderProbability(0), 1 / 5);
  assert.equal(birthdays.birthdayReminderProbability(1), 1 / 10);
  assert.equal(birthdays.birthdayReminderProbability(2), 1 / 15);
  assert.equal(birthdays.birthdayReminderProbability(99), 1 / 20);
});

test("comando /cumpleanos: poner, no-me-interesa y validación", async () => {
  const db = new FakeDb();
  function fakeInteraction(sub, ints = {}) {
    return {
      user: { id: "777" },
      client: { db },
      replies: [],
      options: {
        getSubcommand: () => sub,
        getInteger: name => ints[name]
      },
      async reply(payload) { this.replies.push(payload); return payload; }
    };
  }

  const bad = fakeInteraction("poner", { dia: 31, mes: 4 });
  await cumpleanos.execute(bad);
  assert.equal(bad.replies[0].flags, 64);
  assert.match(bad.replies[0].content, /entre 1 y 30/);

  const good = fakeInteraction("poner", { dia: 25, mes: 12 });
  await cumpleanos.execute(good);
  assert.match(good.replies[0].content, /25 de diciembre/);
  assert.equal((await birthdays.getBirthday(db, "777")).month, 12);

  const decline = fakeInteraction("no-me-interesa");
  await cumpleanos.execute(decline);
  assert.match(decline.replies[0].content, /no volveré a recordártelo/i);
  assert.equal((await birthdays.getBirthday(db, "777")).declined, true);

  const see = fakeInteraction("ver");
  await cumpleanos.execute(see);
  assert.match(see.replies[0].content, /No quieres que te recuerde/);
});

test("evento normal: salta DMs, bots, canal de quiz y admins", () => {
  assert.equal(shouldSkipUmaruNormalMessage({ guild: null, author: { bot: false }, channel: { id: "1" } }), true);
  assert.equal(shouldSkipUmaruNormalMessage({ guild: {}, author: { bot: true }, channel: { id: "1" } }), true);
  assert.equal(shouldSkipUmaruNormalMessage({
    guild: {}, author: { bot: false }, channel: { id: config.CHANNELS.quizEntry }
  }), true);
  assert.equal(shouldSkipUmaruNormalMessage({
    guild: {}, author: { bot: false }, channel: { id: "normal-channel" }
  }), false);
});
