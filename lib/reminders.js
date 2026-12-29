// Recordatorios personales (/recordatorio): parseo flexible de tiempos, almacenamiento en Mongo,
// entrega con mención + embed y poller. Doc: _id: "recordatorio:<id>", kind: "recordatorio".
import crypto from "crypto";
import { EmbedBuilder } from "discord.js";
import config from "./config.js";

export const REMINDER_KIND = "recordatorio";
export const REMINDER_PREFIX = "recordatorio:";
export const REMINDER_COLOR = 0xd9a23b;
export const MAX_REMINDERS_PER_USER = 25;
export const MIN_REMINDER_MS = 10 * 1000;
export const MAX_REMINDER_MS = 5 * 365 * 24 * 60 * 60 * 1000;
const DEFAULT_HOUR = 9; // si solo ponen fecha sin hora

const HELP_TIME = "Ejemplos: `30m`, `3h`, `1d`, `1w`, `1d 12h`, `2h30m`, `en 2 horas`, `25/12/26 18:30`, `25/12/2026`, `2026-12-31 09:00`, `mañana 9:00`.";

// ─── Zona horaria ────────────────────────────────────────────────────────────

const formatterCache = new Map();
function zonedFormatter(timeZone) {
  if (!formatterCache.has(timeZone)) {
    formatterCache.set(timeZone, new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    }));
  }
  return formatterCache.get(timeZone);
}

export function getZonedParts(date = new Date(), timeZone = config.TIME_ZONES.mexico) {
  const parts = zonedFormatter(timeZone).formatToParts(new Date(date));
  const get = type => Number(parts.find(p => p.type === type)?.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second")
  };
}

// Convierte una fecha/hora "de pared" en la zona indicada al instante UTC correspondiente.
export function zonedDateTime({ year, month, day, hour = 0, minute = 0, second = 0 }, timeZone = config.TIME_ZONES.mexico) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const p = getZonedParts(new Date(guess), timeZone);
  const guessAsZoned = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offset = guessAsZoned - guess;
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - offset);
}

function addDays(year, month, day, offset) {
  const d = new Date(Date.UTC(year, month - 1, day + offset));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function buildZonedIfValid(ymd, hour, minute, timeZone) {
  if (!ymd || !Number.isInteger(ymd.year) || !Number.isInteger(ymd.month) || !Number.isInteger(ymd.day)) return null;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  const date = zonedDateTime({ ...ymd, hour, minute }, timeZone);
  const p = getZonedParts(date, timeZone);
  if (p.year !== ymd.year || p.month !== ymd.month || p.day !== ymd.day || p.hour !== hour || p.minute !== minute) return null;
  return date;
}

// ─── Parseo de tiempos ───────────────────────────────────────────────────────

const REL_UNITS = Object.freeze({
  s: "s", seg: "s", segs: "s", segundo: "s", segundos: "s",
  m: "m", min: "m", mins: "m", minuto: "m", minutos: "m",
  h: "h", hr: "h", hrs: "h", hora: "h", horas: "h",
  d: "d", dia: "d", dias: "d",
  w: "w", sem: "w", sems: "w", semana: "w", semanas: "w",
  mes: "mo", meses: "mo",
  a: "y", ano: "y", anos: "y"
});

const REL_UNIT_MS = Object.freeze({
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
  mo: 30 * 24 * 60 * 60 * 1000,
  y: 365 * 24 * 60 * 60 * 1000
});

function parseRelativeMs(raw) {
  let text = normalizeText(raw).replace(/^(?:en|dentro de)\s+/, "").replace(/[.!]+$/, "").trim();
  if (!text) return null;
  const re = /(\d+(?:[.,]\d+)?|un|una|uno|medio|media)\s*([a-z]+)/g;
  let total = 0;
  let count = 0;
  let last = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    const between = text.slice(last, match.index).trim();
    if (between && between !== "y" && between !== ",") return null;
    const rawNumber = match[1];
    const value = rawNumber === "un" || rawNumber === "una" || rawNumber === "uno"
      ? 1
      : rawNumber === "medio" || rawNumber === "media"
        ? 0.5
        : Number(rawNumber.replace(",", "."));
    const unit = REL_UNITS[match[2]];
    if (!Number.isFinite(value) || value <= 0 || !unit) return null;
    total += value * REL_UNIT_MS[unit];
    count += 1;
    last = re.lastIndex;
  }
  if (count === 0 || text.slice(last).trim() !== "") return null;
  return total;
}

function parseClockToken(text) {
  const s = normalizeText(text)
    .replace(/^(?:a\s+las?|al\s+las?|a\s+la|@)\s*/, "")
    .replace(/^[,;]\s*/, "")
    .replace(/[.!]+$/, "")
    .trim();
  if (!s) return { hour: null, minute: 0 };
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(hs?|hrs?|horas?)?\s*(am|pm)?$/);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] != null ? Number(m[2]) : 0;
  const suffix = m[4];
  if (suffix === "pm" && hour < 12) hour += 12;
  if (suffix === "am" && hour === 12) hour = 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function finalizeReminderDate(date, now) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return { ok: false, error: "No pude calcular esa fecha." };
  }
  const ms = date.getTime() - new Date(now).getTime();
  if (ms < MIN_REMINDER_MS) {
    return { ok: false, error: "Esa fecha/hora ya pasó (o es demasiado pronto). Prueba con un tiempo futuro, ej. `10m`." };
  }
  if (ms > MAX_REMINDER_MS) {
    return { ok: false, error: "Eso queda demasiado lejos (máximo 5 años)." };
  }
  return { ok: true, date, ms };
}

// Acepta tiempos relativos (30m, 3h, 1d, 1w, 1d 12h, en 2 horas, media hora, un dia),
// fechas (25/12, 25/12/26, 25/12/2026, 2026-12-31) con hora opcional (18:30, a las 6 pm)
// y palabras (hoy, mañana, pasado mañana) además de hora suelta (18:30).
export function parseReminderTime(input, { now = new Date(), timeZone = config.TIME_ZONES.mexico } = {}) {
  const raw = String(input ?? "").trim();
  if (!raw) return { ok: false, error: `Falta el tiempo. ${HELP_TIME}` };
  const nowDate = new Date(now);

  // 1) Relativo
  const relMs = parseRelativeMs(raw);
  if (relMs != null) return finalizeReminderDate(new Date(nowDate.getTime() + relMs), nowDate);

  const text = normalizeText(raw).replace(/[.!]+$/, "").trim();
  const base = getZonedParts(nowDate, timeZone);
  let ymd = null;
  let rest = "";
  let hadYear = true;

  // 2) hoy / mañana / pasado mañana
  const natural = text.match(/^(pasado\s+manana|manana|hoy)(?=$|\s|,)/);
  if (natural) {
    const word = natural[1].replace(/\s+/g, " ");
    const offset = word === "hoy" ? 0 : word === "manana" ? 1 : 2;
    ymd = addDays(base.year, base.month, base.day, offset);
    rest = text.slice(natural[0].length).replace(/^[,]\s*/, "").trim();
  } else {
    // 3) YYYY-MM-DD / YYYY/MM/DD
    let m = text.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?=$|\s|,)/);
    if (m) {
      ymd = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
      rest = text.slice(m[0].length).replace(/^[,]\s*/, "").trim();
    } else {
      // 4) DD/MM[/YY[YY]]
      m = text.match(/^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2}|\d{4}))?(?=$|\s|,)/);
      if (m) {
        const day = Number(m[1]);
        const month = Number(m[2]);
        let year = m[3] ? Number(m[3]) : base.year;
        if (m[3] && m[3].length === 2) year = 2000 + year;
        hadYear = Boolean(m[3]);
        ymd = { year, month, day };
        rest = text.slice(m[0].length).replace(/^[,]\s*/, "").trim();
      }
    }
  }

  // 5) Solo hora (hoy o mañana)
  if (!ymd) {
    const clockOnly = parseClockToken(text);
    if (clockOnly && clockOnly.hour != null) {
      const today = { year: base.year, month: base.month, day: base.day };
      let candidate = buildZonedIfValid(today, clockOnly.hour, clockOnly.minute, timeZone);
      if (!candidate || candidate.getTime() <= nowDate.getTime() + 1000) {
        candidate = buildZonedIfValid(addDays(base.year, base.month, base.day, 1), clockOnly.hour, clockOnly.minute, timeZone);
      }
      if (!candidate) return { ok: false, error: "Esa hora no es válida." };
      return finalizeReminderDate(candidate, nowDate);
    }
    return { ok: false, error: `No entendí el tiempo \`${raw}\`. ${HELP_TIME}` };
  }

  // Hora del resto (si hay)
  let hour = DEFAULT_HOUR;
  let minute = 0;
  if (rest) {
    const clock = parseClockToken(rest);
    if (!clock) return { ok: false, error: `No entendí la hora \`${rest}\`. ${HELP_TIME}` };
    if (clock.hour != null) {
      hour = clock.hour;
      minute = clock.minute;
    }
  }

  let date = buildZonedIfValid(ymd, hour, minute, timeZone);
  if (!date) return { ok: false, error: "Esa fecha no existe en el calendario." };
  if (!hadYear && date.getTime() <= nowDate.getTime()) {
    // Sin año: si ya pasó este año, se asume el siguiente.
    date = buildZonedIfValid({ ...ymd, year: ymd.year + 1 }, hour, minute, timeZone);
    if (!date) return { ok: false, error: "Esa fecha no existe en el calendario." };
  }
  return finalizeReminderDate(date, nowDate);
}

export function formatReminderDateShort(date, timeZone = config.TIME_ZONES.mexico) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat("es-MX", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone
    }).format(d).replace(/\./g, "").replace(",", " ·");
  } catch {
    return d.toISOString().slice(0, 16).replace("T", " ");
  }
}

// ─── Mongo ──────────────────────────────────────────────────────────────────

export function reminderDocId(reminderId) {
  return `${REMINDER_PREFIX}${String(reminderId || "").toLowerCase()}`;
}

export async function createReminder(db, { userId, guildId = null, channelId, content, remindAt, now = new Date() }) {
  if (!db || typeof db.insertOne !== "function") throw new Error("La base de datos no está disponible.");
  const reminderId = crypto.randomBytes(4).toString("hex");
  const doc = {
    _id: reminderDocId(reminderId),
    kind: REMINDER_KIND,
    reminderId,
    userId: String(userId),
    guildId: guildId ? String(guildId) : null,
    channelId: String(channelId),
    content: String(content),
    remindAt: new Date(remindAt),
    status: "pending",
    createdAt: now,
    updatedAt: now,
    sentAt: null,
    messageId: null,
    error: null
  };
  await db.insertOne(doc);
  return doc;
}

export async function listPendingReminders(db, userId, { limit = MAX_REMINDERS_PER_USER } = {}) {
  if (!db || typeof db.find !== "function" || !userId) return [];
  let cursor = db.find({ kind: REMINDER_KIND, userId: String(userId), status: "pending" });
  if (cursor && typeof cursor.sort === "function") cursor = cursor.sort({ remindAt: 1 });
  if (cursor && typeof cursor.limit === "function") cursor = cursor.limit(limit);
  if (cursor && typeof cursor.toArray === "function") return await cursor.toArray();
  if (Array.isArray(cursor)) return cursor;
  return [];
}

export async function countPendingReminders(db, userId) {
  if (!db || !userId) return 0;
  if (typeof db.countDocuments === "function") {
    return db.countDocuments({ kind: REMINDER_KIND, userId: String(userId), status: "pending" });
  }
  const list = await listPendingReminders(db, userId, { limit: MAX_REMINDERS_PER_USER + 1 });
  return list.length;
}

export async function cancelReminder(db, userId, reminderId, now = new Date()) {
  if (!db || !userId || !reminderId) return null;
  const rid = String(reminderId).trim().toLowerCase().replace(/^#/, "");
  if (!/^[a-f0-9]{4,32}$/.test(rid)) return null;
  const doc = await db.findOne({ _id: reminderDocId(rid), kind: REMINDER_KIND, userId: String(userId) });
  if (!doc || doc.status !== "pending") return null;
  await db.updateOne(
    { _id: doc._id, status: "pending" },
    { $set: { status: "cancelled", cancelledAt: now, updatedAt: now } }
  );
  return { ...doc, status: "cancelled", cancelledAt: now };
}

export async function getDueReminders(db, now = new Date(), limit = 50) {
  if (!db || typeof db.find !== "function") return [];
  let cursor = db.find({ kind: REMINDER_KIND, status: "pending", remindAt: { $lte: new Date(now) } });
  if (cursor && typeof cursor.sort === "function") cursor = cursor.sort({ remindAt: 1 });
  if (cursor && typeof cursor.limit === "function") cursor = cursor.limit(limit);
  if (cursor && typeof cursor.toArray === "function") return await cursor.toArray();
  if (Array.isArray(cursor)) return cursor;
  return [];
}

// ─── Embeds ─────────────────────────────────────────────────────────────────

export function buildReminderEmbed(reminder) {
  const remindAt = new Date(reminder.remindAt);
  const unix = Math.floor(remindAt.getTime() / 1000);
  const created = reminder.createdAt ? new Date(reminder.createdAt) : null;
  const createdUnix = created && !Number.isNaN(created.getTime()) ? Math.floor(created.getTime() / 1000) : null;
  const content = String(reminder.content || "").trim() || "—";
  const embed = new EmbedBuilder()
    .setColor(REMINDER_COLOR)
    .setTitle("⏰ ¡Es hora de tu recordatorio!")
    .setDescription(`> 📌 ${content.replace(/\n/g, "\n> ")}`)
    .addFields({ name: "🕒 Programado para", value: `<t:${unix}:F> · <t:${unix}:R>`, inline: false })
    .setFooter({ text: "BtV · Recordatorios" })
    .setTimestamp(remindAt);
  if (reminder.reminderId) {
    embed.addFields({ name: "🆔 ID", value: `\`${reminder.reminderId}\``, inline: true });
  }
  if (createdUnix) {
    embed.addFields({ name: "📝 Creado", value: `<t:${createdUnix}:R>`, inline: true });
  }
  return embed;
}

export function buildReminderPayload(reminder) {
  const userId = String(reminder.userId);
  return {
    content: `<@${userId}> ⏰ ¡Tienes un recordatorio!`,
    embeds: [buildReminderEmbed(reminder)],
    allowedMentions: { parse: [], users: [userId] }
  };
}

// ─── Entrega (poller) ───────────────────────────────────────────────────────

export async function deliverReminder(client, reminder, { now = new Date() } = {}) {
  const db = client?.db;
  if (!db || !reminder) return { sent: false, reason: "missing" };

  let claimed = reminder;
  if (typeof db.findOneAndUpdate === "function" && reminder._id) {
    try {
      const doc = await db.findOneAndUpdate(
        { _id: reminder._id, kind: REMINDER_KIND, status: "pending" },
        { $set: { status: "sending", claimedAt: now, updatedAt: now } },
        { returnDocument: "after" }
      );
      if (!doc) return { sent: false, reason: "already" };
      claimed = doc;
    } catch (err) {
      console.warn("[reminderPoller] No pude reclamar el recordatorio:", err?.message || err);
    }
  }

  try {
    const channel = client.channels?.cache?.get?.(claimed.channelId)
      || await client.channels?.fetch?.(claimed.channelId).catch(() => null);
    if (!channel || typeof channel.send !== "function" || (channel.isTextBased && !channel.isTextBased())) {
      await db.updateOne(
        { _id: claimed._id },
        { $set: { status: "failed", error: "channel-unavailable", failedAt: now, updatedAt: now } }
      );
      return { sent: false, reason: "channel" };
    }
    const message = await channel.send(buildReminderPayload(claimed));
    await db.updateOne(
      { _id: claimed._id },
      { $set: { status: "sent", sentAt: now, messageId: message?.id || null, updatedAt: now } }
    );
    return { sent: true, messageId: message?.id || null };
  } catch (err) {
    await db.updateOne(
      { _id: claimed._id },
      { $set: { status: "failed", error: String(err?.message || err).slice(0, 200), failedAt: now, updatedAt: now } }
    ).catch(() => {});
    return { sent: false, reason: err?.message || String(err) };
  }
}

export default {
  REMINDER_KIND,
  REMINDER_PREFIX,
  REMINDER_COLOR,
  MAX_REMINDERS_PER_USER,
  MIN_REMINDER_MS,
  MAX_REMINDER_MS,
  getZonedParts,
  zonedDateTime,
  parseReminderTime,
  formatReminderDateShort,
  reminderDocId,
  createReminder,
  listPendingReminders,
  countPendingReminders,
  cancelReminder,
  getDueReminders,
  buildReminderEmbed,
  buildReminderPayload,
  deliverReminder
};
