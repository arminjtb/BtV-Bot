// Sistema de logros Hanny (24 medallas: bronce/plata/oro).
// Colección compartida `btv`, un documento por usuario:
//   _id: "logro:<discordId>", kind: "achievement"
import config from "./config.js";

export const ACHIEVEMENT_KIND = "achievement";
export const ACHIEVEMENT_PREFIX = "logro:";
export const TIERS = Object.freeze(["bronze", "silver", "gold"]);
export const TIER_LABELS = Object.freeze({ bronze: "Bronce", silver: "Plata", gold: "Oro" });
export const DEFAULT_COUNTERS = Object.freeze({
  messages: 0,
  vcSeconds: 0,
  duelsPlayed: 0,
  duelsWon: 0,
  correct: 0,
  fastCorrect: 0,
  streakBest: 0,
  activityBest: 0
});

// Categorías en el orden en que se muestran en /logros.
// `counter` es la clave dentro de doc.counters que decide los desbloqueos.
export const CATEGORIES = [
  {
    key: "messages", counter: "messages", slug: "kyankyan",
    category: "MENSAJES ESCRITOS", jp: "きゃんきゃん", es: "KyanKyan",
    thresholds: [100, 1000, 10000],
    descs: ["Escribe 100 mensajes en el servidor", "Escribe 1,000 mensajes en el servidor", "Escribe 10,000 mensajes en el servidor"],
    values: ["100 / 100", "1,000 / 1,000", "10,000 / 10,000"]
  },
  {
    key: "vc", counter: "vcSeconds", slug: "maid",
    category: "TIEMPO EN VC", jp: "メイドさん", es: "Maid-san",
    thresholds: [3600, 36000, 360000],
    descs: ["Pasa 1 hora en llamada de voz", "Pasa 10 horas en llamada de voz", "Pasa 100 horas en llamada de voz"],
    values: ["1h / 1h", "10h / 10h", "100h / 100h"]
  },
  {
    key: "duelsPlayed", counter: "duelsPlayed", slug: "dragon",
    category: "DUELOS JUGADOS", jp: "ドラゴン女", es: "Dragon Girl",
    thresholds: [1, 10, 50],
    descs: ["Juega 1 duelo", "Juega 10 duelos", "Juega 50 duelos"],
    values: ["1 / 1", "10 / 10", "50 / 50"]
  },
  {
    key: "duelsWon", counter: "duelsWon", slug: "desuko",
    category: "DUELOS GANADOS", jp: "デス子", es: "Desuko",
    thresholds: [1, 10, 50],
    descs: ["Gana 1 duelo", "Gana 10 duelos", "Gana 50 duelos"],
    values: ["1 / 1", "10 / 10", "50 / 50"]
  },
  {
    key: "correct", counter: "correct", slug: "magician",
    category: "PREGUNTAS CORRECTAS", jp: "まじしゃん", es: "Magician",
    thresholds: [100, 1000, 10000],
    descs: ["Acierta 100 preguntas", "Acierta 1,000 preguntas", "Acierta 10,000 preguntas"],
    values: ["100 / 100", "1,000 / 1,000", "10,000 / 10,000"]
  },
  {
    key: "speed", counter: "fastCorrect", slug: "yonige",
    category: "VELOCIDAD", jp: "夜逃げちゃん", es: "Yonige-chan",
    thresholds: [10, 50, 200],
    descs: ["Acierta 10 respuestas en 3 segundos o menos", "Acierta 50 respuestas en 3 segundos o menos", "Acierta 200 respuestas en 3 segundos o menos"],
    values: ["10 / 10", "50 / 50", "200 / 200"]
  },
  {
    key: "streak", counter: "streakBest", slug: "hanny-king",
    category: "RACHA DE VICTORIAS", jp: "ハニーキング", es: "Hanny King",
    thresholds: [3, 5, 10],
    descs: ["Gana 3 duelos seguidos", "Gana 5 duelos seguidos", "Gana 10 duelos seguidos"],
    values: ["3 / 3", "5 / 5", "10 / 10"]
  },
  {
    key: "activity", counter: "activityBest", slug: "hanny",
    category: "CONSTANCIA", jp: "ハニー", es: "Hanny",
    thresholds: [3, 7, 30],
    descs: ["Activo 3 días seguidos", "Activo 7 días seguidos", "Activo 30 días seguidos"],
    values: ["3 / 3", "7 / 7", "30 / 30"]
  }
];

export const ACHIEVEMENTS = Object.freeze(CATEGORIES.flatMap((cat, catIndex) =>
  TIERS.map((tier, tierIndex) => ({
    id: `${cat.key}_${tier}`,
    key: cat.key,
    tier,
    tierLabel: TIER_LABELS[tier],
    threshold: cat.thresholds[tierIndex],
    category: cat.category,
    jp: cat.jp,
    es: cat.es,
    slug: cat.slug,
    desc: cat.descs[tierIndex],
    valueText: cat.values[tierIndex],
    index: tierIndex * CATEGORIES.length + catIndex + 1
  }))
));

const BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));

export function achievementById(id) {
  return BY_ID.get(id) || null;
}

export function achievementsForCategory(key) {
  return ACHIEVEMENTS.filter(a => a.key === key);
}

export function docId(discordId) {
  return `${ACHIEVEMENT_PREFIX}${String(discordId)}`;
}

export function defaultDoc(discordId) {
  return {
    _id: docId(discordId),
    kind: ACHIEVEMENT_KIND,
    discordId: String(discordId),
    counters: { ...DEFAULT_COUNTERS },
    streak: { current: 0, best: 0 },
    activity: { date: null, streak: 0, best: 0, totalDays: 0 },
    unlocked: {},
    createdAt: null,
    updatedAt: null
  };
}

function mergeDoc(discordId, raw) {
  const base = defaultDoc(discordId);
  if (!raw) return base;
  return {
    ...base,
    ...raw,
    counters: { ...base.counters, ...(raw.counters || {}) },
    streak: { ...base.streak, ...(raw.streak || {}) },
    activity: { ...base.activity, ...(raw.activity || {}) },
    unlocked: { ...(raw.unlocked || {}) }
  };
}

function hasDb(db) {
  return Boolean(db && typeof db.updateOne === "function" && typeof db.findOne === "function");
}

function hasJp(text) {
  return /[\u2e80-\u9fff\uff00-\uffef]/.test(String(text || ""));
}

function dateKeyInMexico(now) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: config.TIME_ZONES.mexico,
      year: "numeric", month: "2-digit", day: "2-digit"
    }).format(new Date(now));
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}

function previousDateKey(now) {
  return dateKeyInMexico(new Date(new Date(now).getTime() - 24 * 60 * 60 * 1000));
}

async function ensureDoc(db, userId, now) {
  await db.updateOne(
    { _id: docId(userId) },
    {
      $setOnInsert: {
        kind: ACHIEVEMENT_KIND,
        discordId: String(userId),
        counters: { ...DEFAULT_COUNTERS },
        streak: { current: 0, best: 0 },
        activity: { date: null, streak: 0, best: 0, totalDays: 0 },
        unlocked: {},
        createdAt: now
      }
    },
    { upsert: true }
  );
}

async function fetchDoc(db, userId) {
  const raw = await db.findOne({ _id: docId(userId) });
  return mergeDoc(userId, raw);
}

// Reclama de forma atómica las medallas alcanzadas de una categoría.
async function claimUnlocks(db, doc, key, now) {
  const newly = [];
  const t = new Date(now);
  const cat = CATEGORIES.find(c => c.key === key);
  if (!cat) return newly;
  const current = Number(doc.counters?.[cat.counter]) || 0;
  for (const def of achievementsForCategory(key)) {
    if (doc.unlocked?.[def.id]) continue;
    if (current < def.threshold) continue;
    const filter = { _id: docId(doc.discordId), [`unlocked.${def.id}`]: { $exists: false } };
    const res = await db.updateOne(
      filter,
      { $set: { [`unlocked.${def.id}`]: t, updatedAt: t } }
    );
    if (Number(res?.modifiedCount || 0) > 0) {
      newly.push({ ...def, unlockedAt: t });
    }
  }
  return newly;
}

function mergeUnlocked(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export async function addCounter(db, userId, counter, delta, { now = new Date(), categoryKey = null } = {}) {
  if (!hasDb(db) || !userId) return [];
  const inc = Math.trunc(Number(delta) || 0);
  if (inc === 0) return [];
  const id = String(userId);
  await ensureDoc(db, id, now);
  const updated = await db.findOneAndUpdate(
    { _id: docId(id) },
    { $inc: { [`counters.${counter}`]: inc }, $set: { updatedAt: now } },
    { returnDocument: "after" }
  );
  const doc = mergeDoc(id, updated || await fetchDoc(db, id));
  const key = categoryKey || CATEGORIES.find(c => c.counter === counter)?.key || null;
  if (!key) return [];
  return claimUnlocks(db, doc, key, now);
}

export async function touchActivity(db, userId, { now = new Date() } = {}) {
  if (!hasDb(db) || !userId) return [];
  const id = String(userId);
  await ensureDoc(db, id, now);
  const doc = await fetchDoc(db, id);
  const today = dateKeyInMexico(now);
  if (doc.activity.date === today) return [];
  const yesterday = previousDateKey(now);
  const streak = doc.activity.date === yesterday ? (Number(doc.activity.streak) || 0) + 1 : 1;
  const best = Math.max(Number(doc.activity.best) || 0, streak);
  const totalDays = (Number(doc.activity.totalDays) || 0) + 1;
  await db.updateOne(
    { _id: docId(id) },
    {
      $set: {
        "activity.date": today,
        "activity.streak": streak,
        "activity.best": best,
        "activity.totalDays": totalDays,
        "counters.activityBest": best,
        updatedAt: now
      }
    }
  );
  const fresh = await fetchDoc(db, id);
  return claimUnlocks(db, fresh, "activity", now);
}

export async function recordMessage(db, userId, { now = new Date() } = {}) {
  if (!hasDb(db) || !userId) return [];
  const a = await addCounter(db, userId, "messages", 1, { now, categoryKey: "messages" });
  const b = await touchActivity(db, userId, { now });
  return mergeUnlocked([...a, ...b]);
}

export async function recordCorrectAnswer(db, userId, { fast = false, now = new Date() } = {}) {
  if (!hasDb(db) || !userId) return [];
  const id = String(userId);
  await ensureDoc(db, id, now);
  const inc = { "counters.correct": 1 };
  if (fast) inc["counters.fastCorrect"] = 1;
  const updated = await db.findOneAndUpdate(
    { _id: docId(id) },
    { $inc: inc, $set: { updatedAt: now } },
    { returnDocument: "after" }
  );
  const doc = mergeDoc(id, updated || await fetchDoc(db, id));
  const a = await claimUnlocks(db, doc, "correct", now);
  const b = await claimUnlocks(db, doc, "speed", now);
  const c = await touchActivity(db, id, { now });
  return mergeUnlocked([...a, ...b, ...c]);
}

export async function recordDuelResult(db, result, { now = new Date() } = {}) {
  if (!hasDb(db) || !result?.players) return {};
  const players = result.players.map(String);
  const winnerId = result.winnerId != null ? String(result.winnerId) : null;
  const out = {};
  for (const id of players) {
    await ensureDoc(db, id, now);
    const doc = await fetchDoc(db, id);
    const win = winnerId === id;
    const currentStreak = win ? (Number(doc.streak.current) || 0) + 1 : 0;
    const bestStreak = Math.max(Number(doc.streak.best) || 0, currentStreak);
    const inc = { "counters.duelsPlayed": 1 };
    if (win) inc["counters.duelsWon"] = 1;
    await db.updateOne(
      { _id: docId(id) },
      {
        $inc: inc,
        $set: {
          "streak.current": currentStreak,
          "streak.best": bestStreak,
          "counters.streakBest": bestStreak,
          updatedAt: now
        }
      }
    );
    const fresh = await fetchDoc(db, id);
    const a = await claimUnlocks(db, fresh, "duelsPlayed", now);
    const b = await claimUnlocks(db, fresh, "duelsWon", now);
    const c = await claimUnlocks(db, fresh, "streak", now);
    const d = await touchActivity(db, id, { now });
    out[id] = mergeUnlocked([...a, ...b, ...c, ...d]);
  }
  return out;
}

export async function recordVoiceSeconds(db, userId, seconds, { now = new Date() } = {}) {
  if (!hasDb(db) || !userId) return [];
  const secs = Math.trunc(Number(seconds) || 0);
  if (secs <= 0) return [];
  return addCounter(db, userId, "vcSeconds", secs, { now, categoryKey: "vc" });
}

export async function getAchievementDoc(db, userId) {
  if (!hasDb(db) || !userId) return defaultDoc(userId);
  const raw = await db.findOne({ _id: docId(userId) }).catch(() => null);
  return mergeDoc(userId, raw);
}

export function formatCounter(value, counter) {
  const n = Math.max(0, Math.trunc(Number(value) || 0));
  if (counter === "vcSeconds") {
    if (n >= 3600) {
      const hours = n / 3600;
      const text = hours >= 10 ? hours.toFixed(0) : hours.toFixed(1);
      return `${text.replace(/\.0$/, "")} h`;
    }
    return `${Math.floor(n / 60)} min`;
  }
  return n.toLocaleString("en-US");
}

export function unlockedDefs(doc) {
  const unlocked = doc?.unlocked || {};
  return ACHIEVEMENTS
    .filter(a => unlocked[a.id])
    .map(a => ({ ...a, unlockedAt: unlocked[a.id] }))
    .sort((a, b) => new Date(b.unlockedAt).getTime() - new Date(a.unlockedAt).getTime());
}

export function achievementSummary(doc) {
  const unlocked = doc?.unlocked || {};
  const count = ACHIEVEMENTS.filter(a => unlocked[a.id]).length;
  return { unlockedCount: count, total: ACHIEVEMENTS.length };
}

export function buildLogrosCardData({ doc, username, footer = "inmersión · quizzes · duelos" }) {
  const unlocked = doc?.unlocked || {};
  const categories = CATEGORIES.map(cat => {
    const current = Number(doc?.counters?.[cat.counter]) || 0;
    const tiers = achievementsForCategory(cat.key).map(def => ({
      tier: def.tier,
      unlocked: Boolean(unlocked[def.id]),
      threshold: def.threshold,
      ratio: unlocked[def.id] ? 1 : Math.max(0, Math.min(1, current / def.threshold))
    }));
    const next = tiers.find(t => !t.unlocked);
    const progressText = next
      ? `Progreso: ${formatCounter(current, cat.counter)} / ${formatCounter(next.threshold, cat.counter)}`
      : "¡Completado!";
    return {
      category: cat.category,
      jp: cat.jp,
      es: cat.es,
      slug: cat.slug,
      current,
      tiers,
      progressText
    };
  });
  const { unlockedCount, total } = achievementSummary(doc);
  return {
    mode: "list",
    username: String(username || "Usuario"),
    total,
    unlockedCount,
    categories,
    footer
  };
}

export function buildSingleCardData(def, { unlockedAt = null } = {}) {
  const d = def?.id ? def : achievementById(def);
  if (!d) return null;
  return {
    mode: "single",
    slug: d.slug,
    tier: d.tier,
    category: d.category,
    jp: d.jp,
    es: d.es,
    desc: d.desc,
    value: d.valueText,
    indexText: `${String(d.index).padStart(2, "0")} / ${ACHIEVEMENTS.length}`,
    unlockedAt: unlockedAt ? new Date(unlockedAt).toISOString() : null
  };
}

export default {
  ACHIEVEMENT_KIND,
  ACHIEVEMENT_PREFIX,
  TIERS,
  TIER_LABELS,
  DEFAULT_COUNTERS,
  CATEGORIES,
  ACHIEVEMENTS,
  achievementById,
  achievementsForCategory,
  docId,
  defaultDoc,
  addCounter,
  touchActivity,
  recordMessage,
  recordCorrectAnswer,
  recordDuelResult,
  recordVoiceSeconds,
  getAchievementDoc,
  formatCounter,
  unlockedDefs,
  achievementSummary,
  buildLogrosCardData,
  buildSingleCardData
};
