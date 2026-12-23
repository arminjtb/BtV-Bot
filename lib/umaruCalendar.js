// Festivos y fechas especiales de Umaru.
// Un festivo del día D está activo desde que empieza D en Japón hasta que termina D en México.
import fs from "fs";
import config from "./config.js";
import umaru from "./umaru.js";

export const HOLIDAYS = JSON.parse(
  fs.readFileSync(new URL("../data/umaruHolidays.json", import.meta.url), "utf8")
);
export const HOLIDAY_BY_ID = new Map(HOLIDAYS.map(holiday => [holiday.id, holiday]));

export const HOLIDAY_GREETING_PREFIX = "umaru-holiday:";
export const HOLIDAY_GREETING_KIND = "umaruHolidayGreeting";

const dateFormatters = new Map();

function formatterFor(timeZone) {
  if (!dateFormatters.has(timeZone)) {
    dateFormatters.set(
      timeZone,
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      })
    );
  }
  return dateFormatters.get(timeZone);
}

export function getLocalDateParts(date = new Date(), timeZone = config.TIME_ZONES.mexico) {
  const parts = formatterFor(timeZone).formatToParts(new Date(date));
  const get = type => parts.find(p => p.type === type)?.value;
  const year = Number(get("year"));
  const month = get("month");
  const day = get("day");
  return {
    year,
    month: Number(month),
    day: Number(day),
    monthDay: `${month}-${day}`,
    dateKey: `${year}-${month}-${day}`
  };
}

export function isHolidayOnMonthDay(holiday, monthDay) {
  if (!holiday || !monthDay) return false;
  if (holiday.date) return holiday.date === monthDay;
  if (holiday.start && holiday.end) {
    if (holiday.start <= holiday.end) return monthDay >= holiday.start && monthDay <= holiday.end;
    // Rango que cruza el cambio de año (por si se añade alguno en el futuro).
    return monthDay >= holiday.start || monthDay <= holiday.end;
  }
  return false;
}

// Devuelve el festivo activo (el primero de la lista si coinciden varios) y el año de esa edición.
export function getActiveHoliday(now = new Date()) {
  const japan = getLocalDateParts(now, config.TIME_ZONES.japan);
  const mexico = getLocalDateParts(now, config.TIME_ZONES.mexico);
  for (const holiday of HOLIDAYS) {
    if (isHolidayOnMonthDay(holiday, japan.monthDay)) {
      return { holiday, year: japan.year, matchedIn: "japan", japan, mexico };
    }
    if (isHolidayOnMonthDay(holiday, mexico.monthDay)) {
      return { holiday, year: mexico.year, matchedIn: "mexico", japan, mexico };
    }
  }
  return null;
}

export function holidayCategory(holidayOrId) {
  const id = typeof holidayOrId === "string" ? holidayOrId : holidayOrId?.id;
  return `holiday_${id}`;
}

// Tono para situaciones normales: el owner siempre recibe el tono especial "owner".
export function normalToneFor(memberOrRoles, userId, ownerId = config.UMARU.ownerId) {
  if (String(userId) === String(ownerId)) return "owner";
  return umaru.toneForMember(memberOrRoles);
}

export function holidayGreetingDocId(userId, holidayId, year) {
  return `${HOLIDAY_GREETING_PREFIX}${holidayId}:${year}:${userId}`;
}

// Reserva atómicamente la felicitación (una por miembro y festivo). Devuelve true si es la primera vez.
export async function claimHolidayGreeting(db, { userId, guildId, channelId, holiday, year, now = new Date() }) {
  if (!db || typeof db.updateOne !== "function") return false;
  const holidayId = typeof holiday === "string" ? holiday : holiday?.id;
  const _id = holidayGreetingDocId(String(userId), holidayId, year);
  try {
    const result = await db.updateOne(
      { _id },
      {
        $setOnInsert: {
          kind: HOLIDAY_GREETING_KIND,
          discordId: String(userId),
          guildId: guildId ? String(guildId) : null,
          channelId: channelId ? String(channelId) : null,
          holidayId,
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

export default {
  HOLIDAYS,
  HOLIDAY_BY_ID,
  HOLIDAY_GREETING_PREFIX,
  HOLIDAY_GREETING_KIND,
  getLocalDateParts,
  isHolidayOnMonthDay,
  getActiveHoliday,
  holidayCategory,
  normalToneFor,
  holidayGreetingDocId,
  claimHolidayGreeting
};
