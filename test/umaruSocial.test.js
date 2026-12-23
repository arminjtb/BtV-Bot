import { test } from "node:test";
import assert from "node:assert/strict";
import umaru from "../lib/umaru.js";
import config from "../lib/config.js";
import memberTime from "../lib/memberTime.js";
import social from "../lib/umaruSocial.js";
import horaCommand from "../commands/slash/hora.js";
import umaruNormal from "../events/umaruNormal.js";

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

test("frases sociales: 17 categorías, 10 frases por tono (incluido owner) y placeholders válidos", () => {
  const categories = [
    "mentionReply", "returnAfterAbsence", "reactTired", "reactThanks", "reactCheer", "reactPraise",
    "reactLaugh", "reactGreeting", "serverAnniversary", "lateNight", "dailyMorning", "dailyAfternoon",
    "dailyEvening", "dailyWeekend", "dailyThursday", "praiseJapanese", "praiseEnglish"
  ];
  for (const category of categories) {
    assert.ok(umaru.PHRASES[category], `falta ${category}`);
    for (const tone of ALL_TONES) {
      const list = umaru.PHRASES[category][tone];
      assert.ok(Array.isArray(list), `${category}/${tone} no existe`);
      assert.equal(list.length, 10, `${category}/${tone} debe tener 10 frases`);
      assert.equal(new Set(list).size, 10, `${category}/${tone} tiene repetidas`);
      for (const line of list) {
        assert.ok(line.includes("{target}"), `${category}/${tone} sin {target}`);
        assert.ok(!/\{(?!target\}|days\}|years\}|time\}|word\})[a-zA-Z_]+\}/.test(line), `${category}/${tone} placeholder raro: ${line}`);
      }
    }
  }
  umaru.resetPhraseBags();
  const ownerLine = umaru.phraseFor({ category: "returnAfterAbsence", tone: "owner", userId: OWNER_ID, vars: { days: 9 } });
  assert.ok(ownerLine.includes("お兄ちゃん"));
  assert.ok(ownerLine.includes("9"));
});

test("frases sociales: referencias Undertale, España/Japón y fin de semana/jueves presentes", () => {
  const all = category => Object.values(umaru.PHRASES[category]).flat().join("\n");
  assert.match(all("returnAfterAbsence"), /sins crawling|bad time|Determination|Underground|Sans/i);
  assert.match(all("lateNight"), /vives en España/i);
  assert.match(all("lateNight"), /vives en Japón/i);
  assert.match(all("dailyWeekend"), /Disfruta el fin de semana/i);
  assert.match(all("dailyThursday"), /Feliz jueves/i);
});

test("hora del miembro: guardar desfase, calcular hora local, formatear y borrar", async () => {
  const db = new FakeDb();
  const now = new Date("2026-01-01T12:00:00Z");
  const doc = await memberTime.setMemberTime(db, "42", { hour: 3, minute: 0, now });
  assert.equal(doc.offsetMinutes, -540);
  assert.equal(memberTime.formatOffset(doc.offsetMinutes), "UTC-9");
  const parts = memberTime.getMemberLocalParts(now, doc);
  assert.equal(parts.hour, 3);
  assert.equal(parts.timeText, "03:00");
  assert.equal(parts.source, "custom");
  assert.equal(memberTime.isLateMinutes(parts.totalMinutes), true);
  assert.equal(memberTime.isLateMinutes(60), true);
  assert.equal(memberTime.isLateMinutes(6 * 60), false);

  assert.equal(await memberTime.clearMemberTime(db, "42"), true);
  assert.equal(await memberTime.getMemberTime(db, "42"), null);
  const fallback = memberTime.getMemberLocalParts(now, null);
  assert.equal(fallback.source, "default");
});

test("comando /hora: poner, ver y borrar", async () => {
  const db = new FakeDb();
  function fakeInteraction(sub, ints = {}) {
    return {
      user: { id: "42" },
      client: { db },
      replies: [],
      options: {
        getSubcommand: () => sub,
        getInteger: name => ints[name]
      },
      async reply(payload) { this.replies.push(payload); return payload; }
    };
  }
  const put = fakeInteraction("poner", { hora: 23, minuto: 30 });
  await horaCommand.execute(put);
  assert.match(put.replies[0].content, /Tu hora local quedó guardada/);
  assert.ok(await memberTime.getMemberTime(db, "42"));

  const see = fakeInteraction("ver");
  await horaCommand.execute(see);
  assert.match(see.replies[0].content, /UTC/);

  const del = fakeInteraction("borrar");
  await horaCommand.execute(del);
  assert.match(del.replies[0].content, /borré tu hora local/);
});

test("regreso tras ausencia: primera vez no saluda, tras 8 días sí con días exactos", async () => {
  const db = new FakeDb();
  const day = 86400000;
  const t0 = new Date("2026-02-01T12:00:00Z");
  const first = await social.touchLastSeen(db, "42", { now: t0, minDays: 7 });
  assert.equal(first.isReturning, false);
  const nextDay = await social.touchLastSeen(db, "42", { now: new Date(t0.getTime() + day), minDays: 7 });
  assert.equal(nextDay.isReturning, false);
  const back = await social.touchLastSeen(db, "42", { now: new Date(t0.getTime() + 10 * day + 3600000), minDays: 7 });
  assert.equal(back.isReturning, true);
  assert.equal(back.days, 9);
  const after = await social.touchLastSeen(db, "42", { now: new Date(t0.getTime() + 11 * day), minDays: 7 });
  assert.equal(after.isReturning, false);
});

test("aniversario en el servidor: se activa en la misma fecha y años correctos", () => {
  const member = { joinedAt: new Date("2025-05-10T12:00:00Z") };
  assert.equal(social.getActiveServerAnniversary(member, new Date("2026-05-09T12:00:00Z")), null);
  const hit = social.getActiveServerAnniversary(member, new Date("2026-05-10T20:00:00Z"));
  assert.equal(hit.years, 1);
  assert.equal(hit.year, 2026);
  const hit2 = social.getActiveServerAnniversary(member, new Date("2027-05-10T20:00:00Z"));
  assert.equal(hit2.years, 2);
});

test("reservas sociales: una tirada diaria, fin de semana global, elogio y madrugada una vez", async () => {
  const db = new FakeDb();
  const now = new Date("2026-03-07T12:00:00Z");
  assert.equal(await social.claimDailyRoll(db, { userId: "42", dateKey: "2026-03-07", now }), true);
  assert.equal(await social.claimDailyRoll(db, { userId: "42", dateKey: "2026-03-07", now }), false);
  assert.equal(await social.claimDailyRoll(db, { userId: "43", dateKey: "2026-03-07", now }), true);

  assert.equal(await social.claimWeekendGreeting(db, { dateKey: "2026-03-07", userId: "42", guildId: "g", now }), true);
  assert.equal(await social.claimWeekendGreeting(db, { dateKey: "2026-03-07", userId: "43", guildId: "g", now }), false);

  assert.equal(await social.claimDailyPraise(db, { userId: "42", dateKey: "2026-03-07", now }), true);
  assert.equal(await social.claimDailyPraise(db, { userId: "42", dateKey: "2026-03-07", now }), false);

  assert.equal(await social.claimLateNight(db, { userId: "42", dateKey: "2026-03-07", now }), true);
  assert.equal(await social.claimLateNight(db, { userId: "42", dateKey: "2026-03-07", now }), false);
});

test("menciones/replies: detecta mención y reply, respeta cooldown", () => {
  social.resetSocialCooldowns();
  const botId = "999";
  assert.equal(social.isMentionOrReplyToBot({ mentions: { users: new Map([[botId, {}]]) } }, botId), true);
  assert.equal(social.isMentionOrReplyToBot({ mentions: { users: new Map() }, reference: { messageId: "m1" }, mentions: { repliedUser: { id: botId } } }, botId), true);
  assert.equal(social.isMentionOrReplyToBot({ mentions: { users: new Map() } }, botId), false);

  assert.equal(social.canReplyToMention("42", 1000), true);
  social.markMentionReply("42", 1000);
  assert.equal(social.canReplyToMention("42", 1000 + social.MENTION_COOLDOWN_MS - 1), false);
  assert.equal(social.canReplyToMention("42", 1000 + social.MENTION_COOLDOWN_MS), true);
});

test("reacciones emocionales y elogios de idioma: detectan ejemplos correctos", () => {
  assert.equal(social.detectReactionCategory("疲れた… hoy fue un día largo"), "reactTired");
  assert.equal(social.detectReactionCategory("estoy cansado"), "reactTired");
  assert.equal(social.detectReactionCategory("ありがとう!"), "reactThanks");
  assert.equal(social.detectReactionCategory("gracias por la ayuda"), "reactThanks");
  assert.equal(social.detectReactionCategory("頑張るぞ"), "reactCheer");
  assert.equal(social.detectReactionCategory("すごい!"), "reactPraise");
  assert.equal(social.detectReactionCategory("jajaja qué bueno"), "reactLaugh");
  assert.equal(social.detectReactionCategory("www"), "reactLaugh");
  assert.equal(social.detectReactionCategory("おはよう"), "reactGreeting");
  assert.equal(social.detectReactionCategory("mensaje normal sin nada"), null);

  assert.equal(social.detectPraiseLanguage("今日はいい天気"), "praiseJapanese");
  assert.equal(social.detectPraiseLanguage("<@123> hello everyone how are you"), "praiseEnglish");
  assert.equal(social.detectPraiseLanguage("hola, ¿cómo están todos?"), null);
  assert.equal(social.detectPraiseLanguage("jeje ok"), null);

  // Enlaces, embeds y el nombre del autor en japonés no cuentan como japonés escrito.
  assert.equal(social.detectPraiseLanguage("https://youtu.be/abc 日本語のタイトル"), "praiseJapanese");
  assert.equal(social.detectPraiseLanguage("[日本語の動画](https://youtu.be/abc)"), null);
  assert.equal(social.detectPraiseLanguage("https://例え.jp/日本語"), null);
  assert.equal(social.detectPraiseLanguage("今日はいい天気", { authorNames: ["ゆうと"] }), "praiseJapanese");
  assert.equal(social.detectPraiseLanguage("ゆうと", { authorNames: ["ゆうと"] }), null);

  // Reacciones: usa la palabra real que escribió el usuario, no una fija.
  assert.deepEqual(social.detectReaction("jajaja qué bueno"), { category: "reactLaugh", word: "jajaja" });
  assert.deepEqual(social.detectReaction("www"), { category: "reactLaugh", word: "www" });
  assert.deepEqual(social.detectReaction("草"), { category: "reactLaugh", word: "草" });
  assert.deepEqual(social.detectReaction("<:草:12345>"), null);
  assert.equal(social.detectReactionCategory("mira https://ejemplo.com/草"), null);
});

test("evento normal: responde a mención y a regreso tras ausencia", async () => {
  const db = new FakeDb();
  const originalRandom = Math.random;
  Math.random = () => 1; // evita que salgan saludos/recordatorios aleatorios en esta prueba
  try {
    const makeMessage = (content, mentionsBot = false, member = { id: "42", roles: { cache: new Map() }, joinedAt: new Date("2026-01-01T12:00:00Z") }) => {
      const replies = [];
      return {
        replies,
        guild: { id: "g1", members: { fetch: async () => member } },
        channel: { id: "normal-channel" },
        author: { id: "42", bot: false },
        member,
        content,
        mentions: { users: new Map(mentionsBot ? [["b1", {}]] : []) },
        async reply(payload) { replies.push(payload); return payload; }
      };
    };
    const client = { db, user: { id: "b1" } };

    const mentionMessage = makeMessage("<@b1> hola", true);
    await umaruNormal.execute(mentionMessage, client);
    assert.equal(mentionMessage.replies.length, 1);
    assert.ok(mentionMessage.replies[0].content.includes("<@42>"));
    assert.deepEqual(mentionMessage.replies[0].allowedMentions, { parse: [], users: ["42"] });

    // Simulamos que su última vez fue hace 8 días.
    db.docs.set("umaru-last-seen:42", {
      _id: "umaru-last-seen:42",
      lastSeenAt: new Date(Date.now() - 8 * 86400000)
    });
    const returnMessage = makeMessage("hola de nuevo");
    await umaruNormal.execute(returnMessage, client);
    assert.equal(returnMessage.replies.length, 1);
    assert.match(returnMessage.replies[0].content, /8/);
  } finally {
    Math.random = originalRandom;
  }
});

test("frases sociales: solo el owner recibe trato cariñoso; los demás tonos son neutrales", () => {
  const categories = [
    "mentionReply", "returnAfterAbsence", "reactTired", "reactThanks", "reactCheer", "reactPraise",
    "reactLaugh", "reactGreeting", "serverAnniversary", "lateNight", "dailyMorning", "dailyAfternoon",
    "dailyEvening", "dailyWeekend", "dailyThursday", "praiseJapanese", "praiseEnglish"
  ];
  const sweet = /大好き|愛して|甘い|優しさ|恋人|ぎゅっ|ちゅっ|kiss|sweetheart|darling|precious/i;
  for (const category of categories) {
    for (const tone of ROLE_KEYS) {
      for (const line of umaru.PHRASES[category][tone]) {
        assert.ok(!sweet.test(line), `${category}/${tone} suena demasiado cariñoso: ${line}`);
      }
    }
  }
  const ownerLines = Object.values(umaru.PHRASES.mentionReply.owner).flat();
  assert.ok(ownerLines.some(line => line.includes("大好き")));
  for (const category of Object.keys(umaru.PHRASES).filter(c => c.startsWith("holiday_") || c === "birthday" || c === "birthdayReminder")) {
    for (const tone of ROLE_KEYS) {
      for (const line of umaru.PHRASES[category][tone]) {
        assert.ok(!sweet.test(line), `${category}/${tone} suena demasiado cariñoso: ${line}`);
      }
    }
  }
});

test("cooldown espontáneo: evita ráfagas por usuario y por canal", () => {
  social.resetSocialCooldowns();
  const now = 100000;
  assert.equal(social.canSendSpontaneous("42", "chan", now), true);
  social.markBotReply("42", "chan", now);
  assert.equal(social.canSendSpontaneous("42", "chan", now + 1000), false);
  assert.equal(social.canSendSpontaneous("43", "chan", now + 1000), false); // canal en cooldown
  assert.equal(social.canSendSpontaneous("43", "chan2", now + 1000), true); // otro canal, otro usuario
  assert.equal(social.canSendSpontaneous("42", "chan2", now + 1000), false); // usuario en cooldown
  assert.equal(social.canSendSpontaneous("43", "chan", now + social.SPONTANEOUS_CHANNEL_COOLDOWN_MS), true);
  assert.equal(social.canSendSpontaneous("42", "chan2", now + social.SPONTANEOUS_USER_COOLDOWN_MS), true);
});
