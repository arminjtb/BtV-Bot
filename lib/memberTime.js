// Hora local de cada miembro: si usa /hora, guardamos su desfase UTC en Mongo.
// Si no, usamos la zona horaria base del servidor (México por defecto).
import config from "./config.js";
import { getLocalDateParts } from "./umaruCalendar.js";

export const MEMBER_TIME_PREFIX = "hora:";
export const MEMBER_TIME_KIND = "memberTime";
export const LATE_START_HOUR = 1;
export const LATE_END_HOUR = 5;

export function memberTimeDocId(discordId) {
  return `${MEMBER_TIME_PREFIX}${discordId}`;
}

export async function getMemberTime(db, discordId) {
  if (!db || !discordId) return null;
  return db.findOne({ _id: memberTimeDocId(String(discordId)) });
}

export async function setMemberTime(db, discordId, { hour, minute = 0, now = new Date() }) {
  const h = Number(hour);
  const m = Number(minute);
  if (!Number.isInteger(h) || h < 0 || h > 23) throw new Error("La hora debe estar entre 0 y 23.");
  if (!Number.isInteger(m) || m < 0 || m > 59) throw new Error("El minuto debe estar entre 0 y 59.");

  const localTotal = h * 60 + m;
  const utcTotal = now.getUTCHours() * 60 + now.getUTCMinutes();
  let offsetMinutes = localTotal - utcTotal;
  while (offsetMinutes > 840) offsetMinutes -= 1440; // UTC+14 máximo
  while (offsetMinutes < -720) offsetMinutes += 1440; // UTC-12 mínimo

  await db.updateOne(
    { _id: memberTimeDocId(String(discordId)) },
    {
      $set: {
        kind: MEMBER_TIME_KIND,
        discordId: String(discordId),
        offsetMinutes,
        updatedAt: now
      },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );
  return getMemberTime(db, discordId);
}

export async function clearMemberTime(db, discordId) {
  if (typeof db?.deleteOne !== "function") return false;
  const result = await db.deleteOne({ _id: memberTimeDocId(String(discordId)) });
  return Number(result?.deletedCount || 0) > 0;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function fallbackLocalParts(now, timeZone) {
  const parts = getLocalDateParts(now, timeZone);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });
  const timeParts = formatter.formatToParts(new Date(now));
  const get = type => timeParts.find(p => p.type === type)?.value;
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  return {
    source: "default",
    offsetMinutes: null,
    timeZone,
    ...parts,
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
    weekday: new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay(),
    timeText: `${pad2(hour)}:${pad2(minute)}`
  };
}

export function getMemberLocalParts(now, timeDoc, fallbackTimeZone = config.TIME_ZONES.mexico) {
  if (timeDoc && Number.isFinite(Number(timeDoc.offsetMinutes))) {
    const offsetMinutes = Number(timeDoc.offsetMinutes);
    const shifted = new Date(new Date(now).getTime() + offsetMinutes * 60000);
    const year = shifted.getUTCFullYear();
    const month = shifted.getUTCMonth() + 1;
    const day = shifted.getUTCDate();
    const hour = shifted.getUTCHours();
    const minute = shifted.getUTCMinutes();
    const mm = pad2(month);
    const dd = pad2(day);
    return {
      source: "custom",
      offsetMinutes,
      year,
      month,
      day,
      monthDay: `${mm}-${dd}`,
      dateKey: `${year}-${mm}-${dd}`,
      hour,
      minute,
      totalMinutes: hour * 60 + minute,
      weekday: shifted.getUTCDay(),
      timeText: `${pad2(hour)}:${pad2(minute)}`
    };
  }
  return fallbackLocalParts(now, fallbackTimeZone);
}

export function formatOffset(offsetMinutes) {
  const value = Number(offsetMinutes) || 0;
  const sign = value >= 0 ? "+" : "-";
  const abs = Math.abs(value);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return minutes === 0 ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${pad2(minutes)}`;
}

export function isLateMinutes(totalMinutes, { startHour = LATE_START_HOUR, endHour = LATE_END_HOUR } = {}) {
  const minutes = ((Number(totalMinutes) % 1440) + 1440) % 1440;
  const hour = Math.floor(minutes / 60);
  return hour >= startHour && hour <= endHour;
}

export default {
  MEMBER_TIME_PREFIX,
  MEMBER_TIME_KIND,
  LATE_START_HOUR,
  LATE_END_HOUR,
  memberTimeDocId,
  getMemberTime,
  setMemberTime,
  clearMemberTime,
  getMemberLocalParts,
  formatOffset,
  isLateMinutes
};
