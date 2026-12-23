// Estado de las situaciones sociales de Umaru: regresos, aniversarios, saludos diarios,
// elogios por idioma, reacciones a palabras clave y menciones.
import config from "./config.js";
import { getLocalDateParts } from "./umaruCalendar.js";

export const LAST_SEEN_PREFIX = "umaru-last-seen:";
export const DAILY_ROLL_PREFIX = "umaru-daily-roll:";
export const WEEKEND_GREETING_PREFIX = "umaru-daily-weekend:";
export const DAILY_PRAISE_PREFIX = "umaru-daily-praise:";
export const LATE_NIGHT_PREFIX = "umaru-late-night:";
export const ANNIVERSARY_PREFIX = "umaru-anniversary:";

export const DAILY_GREETING_PROBABILITY = 0.15;
export const DAILY_PRAISE_PROBABILITY = 0.12;
export const LATE_NIGHT_PROBABILITY = 0.15;
export const REACTION_PROBABILITY = 0.15;
export const MENTION_COOLDOWN_MS = 10 * 60 * 1000;
export const REACTION_COOLDOWN_MS = 30 * 60 * 1000;
export const SPONTANEOUS_CHANNEL_COOLDOWN_MS = 2 * 60 * 1000;
export const SPONTANEOUS_USER_COOLDOWN_MS = 10 * 60 * 1000;

async function claimOnce(db, _id, kind, fields, now) {
  if (!db || typeof db.updateOne !== "function") return false;
  try {
    const result = await db.updateOne(
      { _id },
      { $setOnInsert: { kind, ...fields, createdAt: now } },
      { upsert: true }
    );
    return Number(result?.upsertedCount || 0) === 1 || Boolean(result?.upsertedId);
  } catch (err) {
    if (err?.code === 11000) return false;
    throw err;
  }
}

// ── Regreso tras ausencia ────────────────────────────────────────────────

export async function touchLastSeen(db, discordId, { now = new Date(), minDays = config.UMARU.returnDays } = {}) {
  if (!db || !discordId) return { isReturning: false, days: 0 };
  const _id = `${LAST_SEEN_PREFIX}${discordId}`;
  const existing = await db.findOne({ _id });
  await db.updateOne(
    { _id },
    {
      $set: { kind: "umaruLastSeen", discordId: String(discordId), lastSeenAt: now, updatedAt: now },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );
  if (!existing?.lastSeenAt) return { isReturning: false, days: 0 };
  const gap = Math.max(0, new Date(now).getTime() - new Date(existing.lastSeenAt).getTime());
  const days = Math.floor(gap / 86400000);
  return { isReturning: days >= Math.max(1, Number(minDays) || 7), days };
}

// ── Aniversario en el servidor ───────────────────────────────────────────

export function getActiveServerAnniversary(member, now = new Date()) {
  const joinedRaw = member?.joinedAt;
  if (!joinedRaw) return null;
  const joinedAt = new Date(joinedRaw);
  if (!Number.isFinite(joinedAt.getTime())) return null;

  const joinParts = getLocalDateParts(joinedAt, config.TIME_ZONES.mexico);
  const japan = getLocalDateParts(now, config.TIME_ZONES.japan);
  const mexico = getLocalDateParts(now, config.TIME_ZONES.mexico);

  const check = parts => {
    if (parts.monthDay !== joinParts.monthDay) return null;
    const years = parts.year - joinParts.year;
    if (years < 1) return null;
    return { year: parts.year, years };
  };

  const japanHit = check(japan);
  if (japanHit) return { ...japanHit, matchedIn: "japan" };
  const mexicoHit = check(mexico);
  if (mexicoHit) return { ...mexicoHit, matchedIn: "mexico" };
  return null;
}

export async function claimServerAnniversaryGreeting(db, { userId, guildId, channelId, year, now = new Date() }) {
  return claimOnce(
    db,
    `${ANNIVERSARY_PREFIX}${year}:${userId}`,
    "umaruAnniversaryGreeting",
    {
      discordId: String(userId),
      guildId: guildId ? String(guildId) : null,
      channelId: channelId ? String(channelId) : null,
      year,
      greetedAt: now
    },
    now
  );
}

// ── Reservas únicas (una vez al día / por miembro / por día) ─────────────

export async function claimDailyRoll(db, { userId, dateKey, now = new Date() }) {
  return claimOnce(
    db,
    `${DAILY_ROLL_PREFIX}${dateKey}:${userId}`,
    "umaruDailyRoll",
    { discordId: String(userId), dateKey },
    now
  );
}

export async function claimWeekendGreeting(db, { dateKey, userId, guildId, now = new Date() }) {
  return claimOnce(
    db,
    `${WEEKEND_GREETING_PREFIX}${dateKey}`,
    "umaruWeekendGreeting",
    { discordId: String(userId), guildId: guildId ? String(guildId) : null, dateKey, greetedAt: now },
    now
  );
}

export async function claimDailyPraise(db, { userId, dateKey, now = new Date() }) {
  return claimOnce(
    db,
    `${DAILY_PRAISE_PREFIX}${dateKey}:${userId}`,
    "umaruDailyPraise",
    { discordId: String(userId), dateKey },
    now
  );
}

export async function claimLateNight(db, { userId, dateKey, now = new Date() }) {
  return claimOnce(
    db,
    `${LATE_NIGHT_PREFIX}${dateKey}:${userId}`,
    "umaruLateNight",
    { discordId: String(userId), dateKey, greetedAt: now },
    now
  );
}

// ── Menciones / replies con cooldown en memoria ──────────────────────────

const mentionCooldowns = new Map();
const reactionCooldowns = new Map();
const channelReplyCooldowns = new Map();
const userReplyCooldowns = new Map();

export function resetSocialCooldowns() {
  mentionCooldowns.clear();
  reactionCooldowns.clear();
  channelReplyCooldowns.clear();
  userReplyCooldowns.clear();
}

// Evita ráfagas de respuestas espontáneas en el mismo canal o hacia el mismo miembro.
export function markBotReply(userId, channelId, nowMs = Date.now()) {
  if (userId) userReplyCooldowns.set(String(userId), nowMs);
  if (channelId) channelReplyCooldowns.set(String(channelId), nowMs);
}

export function canSendSpontaneous(userId, channelId, nowMs = Date.now(), {
  channelCooldownMs = SPONTANEOUS_CHANNEL_COOLDOWN_MS,
  userCooldownMs = SPONTANEOUS_USER_COOLDOWN_MS
} = {}) {
  const lastChannel = channelReplyCooldowns.get(String(channelId));
  if (lastChannel != null && nowMs - lastChannel < channelCooldownMs) return false;
  const lastUser = userReplyCooldowns.get(String(userId));
  if (lastUser != null && nowMs - lastUser < userCooldownMs) return false;
  return true;
}

export function canReplyToMention(userId, nowMs = Date.now(), cooldownMs = MENTION_COOLDOWN_MS) {
  const last = mentionCooldowns.get(String(userId));
  return last == null || nowMs - last >= cooldownMs;
}

export function markMentionReply(userId, nowMs = Date.now()) {
  mentionCooldowns.set(String(userId), nowMs);
}

export function canReactToMood(userId, nowMs = Date.now(), cooldownMs = REACTION_COOLDOWN_MS) {
  const last = reactionCooldowns.get(String(userId));
  return last == null || nowMs - last >= cooldownMs;
}

export function markMoodReaction(userId, nowMs = Date.now()) {
  reactionCooldowns.set(String(userId), nowMs);
}

export function isMentionOrReplyToBot(message, botId) {
  if (!message || !botId) return false;
  if (message.mentions?.users?.has?.(botId)) return true;
  if (message.mentions?.repliedUser?.id === botId) return true;
  if (message.reference?.messageId && message.mentions?.repliedUser?.id === botId) return true;
  return false;
}

// ── Detección de reacciones emocionales ──────────────────────────────────

export const REACTION_DEFS = Object.freeze([
  { category: "reactLaugh", pattern: /(?:www+|ｗｗｗ+|草|jajaja+|lol\b)/i },
  { category: "reactTired", pattern: /(?:疲れた|つかれた|眠い|ねむい|estoy cansad[oa]|estoy agotad[oa]|me siento cansad[oa]|cansad[oa]|agotad[oa])/i },
  { category: "reactThanks", pattern: /(?:ありがとう|ありがと|arigatou|gracias)/i },
  { category: "reactCheer", pattern: /(?:頑張る|がんばる|頑張って|がんばって|ganbatte|ganbaru|ánimo|animo|voy a esforzarme)/i },
  { category: "reactPraise", pattern: /(?:すごい|すごーい|sugoi|increíble|increible|genial|brutal|qué crack|que crack)/i },
  { category: "reactGreeting", pattern: /(?:おはよう|おはよ|ohayou|ohayo|こんにちは|こんばんは|konnichiwa|konbanwa)/i }
]);

export function detectReaction(text, options = {}) {
  const content = stripMentionsAndUrls(text, options);
  if (!content) return null;
  for (const def of REACTION_DEFS) {
    const match = content.match(def.pattern);
    if (match) {
      return { category: def.category, word: match[0] };
    }
  }
  return null;
}

export function detectReactionCategory(text, options = {}) {
  return detectReaction(text, options)?.category ?? null;
}

// ── Detección de japonés / inglés para elogiar ───────────────────────────

const JAPANESE_SCRIPT = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/u;
const ENGLISH_TOKENS = new Set([
  "the", "and", "you", "are", "is", "am", "was", "were", "my", "your", "hello", "hi", "hey",
  "thanks", "thank", "love", "like", "want", "need", "good", "great", "cool", "nice", "what",
  "why", "how", "where", "when", "this", "that", "with", "for", "have", "has", "can", "will",
  "just", "very", "really", "because", "but", "please", "sorry", "today", "tomorrow", "friend",
  "hello", "okay", "yes", "i'm", "you're", "it's", "don't"
]);
const STRONG_ENGLISH_TOKENS = new Set([
  "the", "and", "you", "are", "is", "my", "your", "hello", "hi", "hey", "thanks", "thank",
  "love", "what", "why", "how", "where", "when", "this", "that", "with", "for", "have", "has",
  "can", "will", "really", "because", "please", "sorry", "today", "tomorrow", "friend"
]);

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function stripMentionsAndUrls(text, options = {}) {
  const authorNames = Array.isArray(options) ? options : (options.authorNames || []);
  let content = String(text ?? "");
  // Enlaces markdown [texto](url), autolinks y URLs sueltas: se eliminan completos
  // para que un link con texto japonés (o su embed) no cuente como escritura propia.
  content = content
    .replace(/\[[^\]]*\]\((?:https?:\/\/|www\.|<)[^)]*\)/gi, " ")
    .replace(/<(?:https?:\/\/|mailto:)[^>]*>/gi, " ")
    .replace(/(?:https?:\/\/|www\.)\S+/gi, " ")
    .replace(/<a?:[^:>]+:\d+>/g, " ")
    .replace(/<@[!&]?\d+>/g, " ")
    .replace(/<#\d+>/g, " ")
    .replace(/<t:\d+(?::[A-Za-z])?>/g, " ")
    // Quita el nombre del autor (si está en japonés) para no confundirlo con texto escrito.
    .replace(/\s+/g, " ");
  for (const rawName of authorNames) {
    const name = String(rawName ?? "").trim();
    if (name.length < 2) continue;
    content = content.replace(new RegExp(escapeRegExp(name), "gi"), " ");
  }
  return content.replace(/\s+/g, " ").trim();
}

export function detectPraiseLanguage(text, options = {}) {
  const content = stripMentionsAndUrls(text, options);
  if (!content) return null;
  if (JAPANESE_SCRIPT.test(content)) return "praiseJapanese";
  const tokens = content.toLowerCase().match(/[a-z']+/g) || [];
  if (tokens.length === 0) return null;
  const englishCount = tokens.filter(token => ENGLISH_TOKENS.has(token)).length;
  const hasStrong = tokens.some(token => STRONG_ENGLISH_TOKENS.has(token));
  if (hasStrong && englishCount >= 2) return "praiseEnglish";
  return null;
}

export default {
  LAST_SEEN_PREFIX,
  DAILY_ROLL_PREFIX,
  WEEKEND_GREETING_PREFIX,
  DAILY_PRAISE_PREFIX,
  LATE_NIGHT_PREFIX,
  ANNIVERSARY_PREFIX,
  DAILY_GREETING_PROBABILITY,
  DAILY_PRAISE_PROBABILITY,
  LATE_NIGHT_PROBABILITY,
  REACTION_PROBABILITY,
  MENTION_COOLDOWN_MS,
  REACTION_COOLDOWN_MS,
  SPONTANEOUS_CHANNEL_COOLDOWN_MS,
  SPONTANEOUS_USER_COOLDOWN_MS,
  markBotReply,
  canSendSpontaneous,
  touchLastSeen,
  getActiveServerAnniversary,
  claimServerAnniversaryGreeting,
  claimDailyRoll,
  claimWeekendGreeting,
  claimDailyPraise,
  claimLateNight,
  resetSocialCooldowns,
  canReplyToMention,
  markMentionReply,
  canReactToMood,
  markMoodReaction,
  isMentionOrReplyToBot,
  REACTION_DEFS,
  detectReactionCategory,
  detectReaction,
  stripMentionsAndUrls,
  detectPraiseLanguage
};
