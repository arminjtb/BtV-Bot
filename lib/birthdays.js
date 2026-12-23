// Cumpleaños de los miembros y recordatorios de Umaru.
// Doc cumpleaños: _id: "cumple:<discordId>", kind: "birthday" | { declined: true }.
// Doc recordatorio: _id: "cumple-recordatorio:<discordId>", kind: "birthdayReminder".
import { getLocalDateParts } from "./umaruCalendar.js";
import config from "./config.js";

export const BIRTHDAY_PREFIX = "cumple:";
export const BIRTHDAY_KIND = "birthday";
export const BIRTHDAY_REMINDER_PREFIX = "cumple-recordatorio:";
export const BIRTHDAY_REMINDER_KIND = "birthdayReminder";
export const BIRTHDAY_GREETING_PREFIX = "umaru-birthday:";
export const BIRTHDAY_GREETING_KIND = "umaruBirthdayGreeting";

export const MONTH_NAMES = Object.freeze([
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"
]);

// Probabilidad de aviso por mensaje elegible según cuántos avisos ya se enviaron:
// 1/5 el primero, 1/10 el segundo, luego 1/15 y 1/20.
export const REMINDER_PROBABILITIES = Object.freeze([1 / 5, 1 / 10, 1 / 15, 1 / 20]);

export const REMINDER_THRESHOLDS = Object.freeze({
  firstMin: 15,
  firstMax: 40,
  repeatMin: 30,
  repeatMax: 80
});

export function birthdayDocId(discordId) {
  return `${BIRTHDAY_PREFIX}${discordId}`;
}

export function birthdayReminderDocId(discordId) {
  return `${BIRTHDAY_REMINDER_PREFIX}${discordId}`;
}

export function birthdayGreetingDocId(discordId, year) {
  return `${BIRTHDAY_GREETING_PREFIX}${year}:${discordId}`;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

export function daysInMonth(month) {
  // Usamos un año bisiesto para permitir el 29 de febrero.
  return new Date(Date.UTC(2024, Number(month), 0)).getUTCDate();
}

export function validateBirthday(day, month) {
  const d = Number(day);
  const m = Number(month);
  if (!Number.isInteger(m) || m < 1 || m > 12) {
    return { valid: false, error: "El mes debe estar entre 1 y 12." };
  }
  const maxDay = daysInMonth(m);
  if (!Number.isInteger(d) || d < 1 || d > maxDay) {
    return { valid: false, error: `El día debe estar entre 1 y ${maxDay} para ${MONTH_NAMES[m - 1]}.` };
  }
  return { valid: true, day: d, month: m };
}

export function formatBirthday({ day, month }) {
  return `${Number(day)} de ${MONTH_NAMES[Number(month) - 1]}`;
}

export async function getBirthday(db, discordId) {
  if (!db || !discordId) return null;
  return db.findOne({ _id: birthdayDocId(String(discordId)) });
}

export async function setBirthday(db, discordId, { day, month, now = new Date() }) {
  const check = validateBirthday(day, month);
  if (!check.valid) throw new Error(check.error);
  await db.updateOne(
    { _id: birthdayDocId(String(discordId)) },
    {
      $set: {
        kind: BIRTHDAY_KIND,
        discordId: String(discordId),
        day: check.day,
        month: check.month,
        declined: false,
        updatedAt: now
      },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );
  if (typeof db.deleteOne === "function") {
    await db.deleteOne({ _id: birthdayReminderDocId(String(discordId)) }).catch(() => {});
  }
  return getBirthday(db, discordId);
}

export async function declineBirthday(db, discordId, { now = new Date() } = {}) {
  await db.updateOne(
    { _id: birthdayDocId(String(discordId)) },
    {
      $set: {
        kind: BIRTHDAY_KIND,
        discordId: String(discordId),
        day: null,
        month: null,
        declined: true,
        declinedAt: now,
        updatedAt: now
      },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );
  if (typeof db.deleteOne === "function") {
    await db.deleteOne({ _id: birthdayReminderDocId(String(discordId)) }).catch(() => {});
  }
  return getBirthday(db, discordId);
}

export async function clearBirthday(db, discordId) {
  if (typeof db.deleteOne !== "function") return false;
  const result = await db.deleteOne({ _id: birthdayDocId(String(discordId)) });
  await db.deleteOne({ _id: birthdayReminderDocId(String(discordId)) }).catch(() => {});
  return Number(result?.deletedCount || 0) > 0;
}

export function isBirthdayMatch(doc, monthDay) {
  if (!doc || doc.declined || !doc.day || !doc.month) return false;
  return `${pad2(doc.month)}-${pad2(doc.day)}` === monthDay;
}

// El cumpleaños sigue la misma ventana que los festivos: Japón primero, México al final.
export function getActiveBirthday(doc, now = new Date()) {
  if (!doc || doc.declined) return null;
  const japan = getLocalDateParts(now, config.TIME_ZONES.japan);
  const mexico = getLocalDateParts(now, config.TIME_ZONES.mexico);
  if (isBirthdayMatch(doc, japan.monthDay)) {
    return { year: japan.year, matchedIn: "japan", japan, mexico };
  }
  if (isBirthdayMatch(doc, mexico.monthDay)) {
    return { year: mexico.year, matchedIn: "mexico", japan, mexico };
  }
  return null;
}

export async function claimBirthdayGreeting(db, { userId, guildId, channelId, year, now = new Date() }) {
  if (!db || typeof db.updateOne !== "function") return false;
  const _id = birthdayGreetingDocId(String(userId), year);
  try {
    const result = await db.updateOne(
      { _id },
      {
        $setOnInsert: {
          kind: BIRTHDAY_GREETING_KIND,
          discordId: String(userId),
          guildId: guildId ? String(guildId) : null,
          channelId: channelId ? String(channelId) : null,
          year,
          greetedAt: now
        }
      },
      { upsert: true }
    );
    return Number(result?.upsertedCount || 0) === 1 || Boolean(result?.upsertedId);
  } catch (err) {
    if (err?.code === 11000) return false;
    throw err;
  }
}

export function birthdayReminderProbability(reminderCount) {
  const index = Math.min(
    Math.max(0, Math.trunc(Number(reminderCount) || 0)),
    REMINDER_PROBABILITIES.length - 1
  );
  return REMINDER_PROBABILITIES[index];
}

function randomInt(min, max, rng = Math.random) {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return lo + Math.floor(rng() * (hi - lo + 1));
}

// Suma un mensaje del miembro sin cumpleaños registrado y decide si toca recordatorio.
// Tras un número aleatorio de mensajes se tira la probabilidad (1/5, 1/10, ...) en cada mensaje.
export async function recordBirthdayReminderMessage(db, discordId, {
  now = new Date(),
  rng = Math.random,
  firstMin = REMINDER_THRESHOLDS.firstMin,
  firstMax = REMINDER_THRESHOLDS.firstMax,
  repeatMin = REMINDER_THRESHOLDS.repeatMin,
  repeatMax = REMINDER_THRESHOLDS.repeatMax
} = {}) {
  if (!db || !discordId) return { shouldRemind: false };
  const _id = birthdayReminderDocId(String(discordId));
  let doc = await db.findOne({ _id });
  if (!doc || doc.kind !== BIRTHDAY_REMINDER_KIND) {
    const fresh = {
      kind: BIRTHDAY_REMINDER_KIND,
      discordId: String(discordId),
      messageCount: 0,
      reminderCount: 0,
      nextThreshold: randomInt(firstMin, firstMax, rng),
      createdAt: now,
      updatedAt: now
    };
    await db.updateOne({ _id }, { $setOnInsert: fresh }, { upsert: true });
    doc = (await db.findOne({ _id })) || fresh;
  }

  const count = (Number(doc.messageCount) || 0) + 1;
  const threshold = Math.max(1, Number(doc.nextThreshold) || firstMin);
  if (count < threshold) {
    await db.updateOne({ _id }, { $set: { messageCount: count, updatedAt: now } });
    return { shouldRemind: false, count, threshold, reminderCount: Number(doc.reminderCount) || 0 };
  }

  const reminderCount = Number(doc.reminderCount) || 0;
  const probability = birthdayReminderProbability(reminderCount);
  const roll = rng();
  if (roll >= probability) {
    await db.updateOne({ _id }, { $set: { messageCount: count, updatedAt: now } });
    return { shouldRemind: false, count, threshold, reminderCount, probability, roll };
  }

  const nextThreshold = randomInt(repeatMin, repeatMax, rng);
  await db.updateOne(
    { _id },
    {
      $set: {
        messageCount: 0,
        reminderCount: reminderCount + 1,
        nextThreshold,
        lastReminderAt: now,
        updatedAt: now
      }
    }
  );
  return {
    shouldRemind: true,
    reminderCount: reminderCount + 1,
    probability,
    roll,
    nextThreshold
  };
}

export default {
  BIRTHDAY_PREFIX,
  BIRTHDAY_KIND,
  BIRTHDAY_REMINDER_PREFIX,
  BIRTHDAY_REMINDER_KIND,
  BIRTHDAY_GREETING_PREFIX,
  BIRTHDAY_GREETING_KIND,
  MONTH_NAMES,
  REMINDER_PROBABILITIES,
  REMINDER_THRESHOLDS,
  birthdayDocId,
  birthdayReminderDocId,
  birthdayGreetingDocId,
  daysInMonth,
  validateBirthday,
  formatBirthday,
  getBirthday,
  setBirthday,
  declineBirthday,
  clearBirthday,
  isBirthdayMatch,
  getActiveBirthday,
  claimBirthdayGreeting,
  birthdayReminderProbability,
  recordBirthdayReminderMessage
};
