require("dotenv").config({ quiet: true });

function envString(name, fallback = "") {
  const value = process.env[name];
  if (value == null) return fallback;
  const trimmed = String(value).trim();
  return trimmed || fallback;
}

function envInt(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = envString(name, "");
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  const int = Math.trunc(value);
  if (int < min || int > max) return fallback;
  return int;
}

function envList(name, fallback = []) {
  const raw = envString(name, "");
  if (!raw) return fallback;
  return raw.split(",").map(item => item.trim()).filter(Boolean);
}

function envIntList(name, fallback = []) {
  const raw = envString(name, "");
  if (!raw) return fallback;
  const values = raw.split(",")
    .map(item => Number(item.trim()))
    .filter(n => Number.isFinite(n) && n > 0)
    .map(n => Math.trunc(n));
  if (values.length === 0) return fallback;
  return [...new Set(values)].sort((a, b) => a - b);
}

const API_BASE = envString("API_BASE", "https://nihongotracker.app/api").replace(/\/+$/, "");
const CLUB_ID = envString("NIHONGO_CLUB_ID", "6951b8e3319c4aea0d5d2b2d");
const CLUB_URL = envString("NIHONGO_CLUB_URL", `https://nihongotracker.app/clubs/${CLUB_ID}`);

const CHANNELS = Object.freeze({
  characterAnnounce: envString("CHARACTER_EVENT_CHANNEL_ID", "1364570564320296971"),
  clubLogMirror: envString("CLUB_LOG_MIRROR_CHANNEL_ID", "1499984174763741355"),
  quizCongrats: envString("QUIZ_CONGRATS_CHANNEL_ID", "1364570564320296971"),
  testEvent: envString("TEST_EVENT_CHANNEL_ID", "1476707434780164177"),
  quizEntry: envString("QUIZ_ENTRY_CHANNEL_ID", "1464692992781717841"),
  quizTargets: Object.freeze(envList("QUIZ_TARGET_CHANNEL_IDS", ["1464692992781717841", "1499999880897364150", "1476707434780164177"]))
});

const ROLES = Object.freeze({
  redHanny: envString("RED_HANNY_ROLE_ID", "1499962921235517530")
});

const TIME_ZONES = Object.freeze({
  spain: envString("SPAIN_TIME_ZONE", "Europe/Madrid"),
  mexico: envString("MEXICO_TIME_ZONE", "America/Mexico_City"),
  japan: envString("JAPAN_TIME_ZONE", "Asia/Tokyo")
});

const HTTP_TIMEOUT_MS = envInt("HTTP_TIMEOUT_MS", 15000, { min: 1000, max: 120000 });
const HTTP_MAX_REDIRECTS = envInt("HTTP_MAX_REDIRECTS", 3, { min: 0, max: 10 });

const KOREADER = Object.freeze({
  host: envString("KOREADER_HOST", "0.0.0.0"),
  port: envInt("KOREADER_PORT", 3939, { min: 1, max: 65535 }),
  novelChannelId: envString("KOREADER_NOVEL_CHANNEL_ID", ""),
  mangaChannelId: envString("KOREADER_MANGA_CHANNEL_ID", ""),
  serverUrl: envString("KOREADER_SERVER_URL", "")
});

const UMARU = Object.freeze({
  ownerId: envString("OWNER_ID", "515723984398974988"),
  quizNagStages: Object.freeze(envIntList("UMARU_QUIZ_NAG_STAGES", [50, 100, 150])),
  quizNagRepeatEvery: envInt("UMARU_QUIZ_NAG_REPEAT_EVERY", 150, { min: 1, max: 100000 }),
  quizPromiseRoleId: envString("QUIZ_PROMISE_ROLE_ID", ""),
  quizPromiseRoleName: envString("QUIZ_PROMISE_ROLE_NAME", "FE@ SIN QUIZ"),
  quizAccessRoleId: envString("QUIZ_PROMISE_ACCESS_ROLE_ID", "1380328037840715797"),
  quizEntryChannelId: envString("QUIZ_ENTRY_CHANNEL_ID", "1464692992781717841"),
  returnDays: envInt("UMARU_RETURN_DAYS", 7, { min: 1, max: 365 })
});

const DUEL = Object.freeze({
  channelIds: Object.freeze(envList("DUEL_CHANNEL_IDS", ["1499999880897364150"])),
  ttlMs: envInt("DUEL_TTL_MINUTES", 20, { min: 1, max: 240 }) * 60000,
  baseRating: envInt("DUEL_ELO_BASE", 1000, { min: 100, max: 5000 }),
  k: envInt("DUEL_ELO_K", 32, { min: 1, max: 200 }),
  kPlacement: envInt("DUEL_ELO_K_PLACEMENT", 40, { min: 1, max: 200 }),
  placementGames: envInt("DUEL_ELO_PLACEMENT_GAMES", 10, { min: 0, max: 100 }),
  maxPlayers: envInt("DUEL_MAX_PLAYERS", 4, { min: 2, max: 4 })
});

module.exports = {
  API_BASE,
  OWNER_ID: UMARU.ownerId,
  UMARU,
  DUEL,
  CLUB_ID,
  CLUB_URL,
  CHANNELS,
  ROLES,
  TIME_ZONES,
  SPAIN_TIME_ZONE: TIME_ZONES.spain,
  MEXICO_TIME_ZONE: TIME_ZONES.mexico,
  JAPAN_TIME_ZONE: TIME_ZONES.japan,
  HTTP_TIMEOUT_MS,
  HTTP_MAX_REDIRECTS,
  KOREADER
};
