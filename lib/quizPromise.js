// Promesa de "haré el quiz después": estado en Mongo + rol feo temporal.
// Documento canónico: _id: "quiz-promise:<discordId>", kind: "quizPromise".
import config from "./config.js";

export const QUIZ_PROMISE_KIND = "quizPromise";
export const QUIZ_PROMISE_PREFIX = "quiz-promise:";
export const MAX_SUSPENSION_MS = 365 * 24 * 60 * 60 * 1000;

const DURATION_UNITS = Object.freeze({
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000
});

// Convierte duraciones tipo "30m", "1h", "1d", "1w" o compuestas ("1d 12h", "2h30m") a ms.
// Devuelve null si el texto no es una duración válida.
export function parseDuration(input) {
  const raw = String(input ?? "").trim().toLowerCase();
  if (!raw) return null;
  const re = /(\d+(?:\.\d+)?)\s*([smhdw])/g;
  let total = 0;
  let lastIndex = 0;
  let count = 0;
  let match;
  while ((match = re.exec(raw)) !== null) {
    const between = raw.slice(lastIndex, match.index);
    if (between.trim() !== "") return null;
    const value = Number(match[1]);
    const unit = DURATION_UNITS[match[2]];
    if (!Number.isFinite(value) || value <= 0 || !unit) return null;
    total += value * unit;
    lastIndex = re.lastIndex;
    count += 1;
  }
  if (count === 0 || raw.slice(lastIndex).trim() !== "") return null;
  if (!Number.isFinite(total) || total <= 0) return null;
  return Math.round(total);
}

export function quizPromiseDocId(discordId) {
  return `${QUIZ_PROMISE_PREFIX}${discordId}`;
}

export async function getPromise(db, discordId) {
  if (!db || !discordId) return null;
  return db.findOne({ _id: quizPromiseDocId(String(discordId)), kind: QUIZ_PROMISE_KIND });
}

export async function isPending(db, discordId) {
  const doc = await getPromise(db, discordId);
  return doc?.status === "pending" ? doc : null;
}

export async function startPromise(db, {
  discordId,
  guildId,
  channelId,
  promiseRoleId = null,
  accessRoleId = null,
  source = "join",
  forcedBy = null,
  reason = null,
  previousRoleIds = [],
  suspendedUntil = null,
  now = new Date()
}) {
  const id = quizPromiseDocId(String(discordId));
  await db.updateOne(
    { _id: id },
    {
      $set: {
        kind: QUIZ_PROMISE_KIND,
        discordId: String(discordId),
        guildId: guildId ? String(guildId) : null,
        channelId: channelId ? String(channelId) : null,
        status: "pending",
        source: source || "join",
        forcedBy: forcedBy ? String(forcedBy) : null,
        reason: reason || null,
        previousRoleIds: Array.isArray(previousRoleIds) ? previousRoleIds.map(String) : [],
        promiseRoleId: promiseRoleId || null,
        accessRoleId: accessRoleId || null,
        suspendedUntil: suspendedUntil ? new Date(suspendedUntil) : null,
        promisedAt: now,
        updatedAt: now,
        lastNagAt: null,
        nagCount: 0,
        messageCount: 0,
        completedAt: null
      },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );
  return getPromise(db, discordId);
}

// Para promesas de /suspender: el botón "Lo haré después" solo se desbloquea cuando pasa
// `suspendedUntil`. Sin fecha (o con fecha futura) queda bloqueado y obliga a hacer el quiz.
export function lateEntryGate(promise, now = new Date()) {
  const until = promise?.suspendedUntil ? new Date(promise.suspendedUntil) : null;
  const valid = until && Number.isFinite(until.getTime()) ? until : null;
  if (valid && valid.getTime() <= new Date(now).getTime()) {
    return { blocked: false, until: valid };
  }
  return { blocked: true, until: valid };
}

// Actualiza una promesa pendiente cuando el miembro vuelve a entrar con el botón
// (sin tocar su contador de mensajes/avisos ni su origen).
export async function grantPromiseAccess(db, discordId, { promiseRoleId = undefined, accessRoleId = undefined, now = new Date() } = {}) {
  if (!db || !discordId) return null;
  const $set = { updatedAt: now };
  if (promiseRoleId !== undefined) $set.promiseRoleId = promiseRoleId || null;
  if (accessRoleId !== undefined) $set.accessRoleId = accessRoleId || null;
  await db.updateOne({ _id: quizPromiseDocId(String(discordId)), status: "pending" }, { $set });
  return getPromise(db, discordId);
}

export async function completePromise(db, discordId, { now = new Date(), by = "quiz" } = {}) {
  if (!db || !discordId) return null;
  const id = quizPromiseDocId(String(discordId));
  if (typeof db.findOneAndUpdate === "function") {
    return db.findOneAndUpdate(
      { _id: id, kind: QUIZ_PROMISE_KIND, status: "pending" },
      { $set: { status: "completed", completedAt: now, completedBy: by, updatedAt: now } },
      { returnDocument: "after" }
    );
  }
  const existing = await getPromise(db, discordId);
  if (existing?.status !== "pending") return null;
  await db.updateOne(
    { _id: id, status: "pending" },
    { $set: { status: "completed", completedAt: now, completedBy: by, updatedAt: now } }
  );
  return getPromise(db, discordId);
}

// Suma un mensaje del usuario con promesa pendiente y decide si toca recordatorio.
// Etapas por defecto: 50 (primero), 100 (segundo) y 150 (límite); después sigue
// insistiendo cada `repeatEvery` mensajes (300, 450, ...) con el mismo tono furioso.
export async function recordPendingMessage(db, discordId, { stages = config.UMARU.quizNagStages, repeatEvery = config.UMARU.quizNagRepeatEvery, now = new Date() } = {}) {
  if (!db || !discordId) return { shouldNag: false };
  const id = quizPromiseDocId(discordId);
  const updated = typeof db.findOneAndUpdate === "function"
    ? await db.findOneAndUpdate(
        { _id: id, kind: QUIZ_PROMISE_KIND, status: "pending" },
        { $inc: { messageCount: 1 }, $set: { lastMessageAt: now } },
        { returnDocument: "after" }
      )
    : null;

  if (updated == null) {
    const existing = await getPromise(db, discordId);
    if (existing?.status !== "pending") return { shouldNag: false };
    const nextCount = (Number(existing.messageCount) || 0) + 1;
    await db.updateOne({ _id: id }, { $inc: { messageCount: 1 }, $set: { lastMessageAt: now } });
    return maybeNag(db, id, { ...existing, messageCount: nextCount }, { stages, repeatEvery, now });
  }
  return maybeNag(db, id, updated, { stages, repeatEvery, now });
}

async function maybeNag(db, id, doc, { stages, repeatEvery, now }) {
  const count = Number(doc.messageCount) || 0;
  const nagCount = Number(doc.nagCount) || 0;
  const thresholds = Array.isArray(stages) && stages.length > 0 ? stages : [50, 100, 150];
  let threshold;
  if (nagCount < thresholds.length) {
    threshold = thresholds[nagCount];
  } else {
    const last = thresholds[thresholds.length - 1];
    const extra = nagCount - thresholds.length + 1;
    threshold = last + extra * Math.max(1, Number(repeatEvery) || 150);
  }
  if (count < threshold) {
    return { shouldNag: false, count, nagCount };
  }
  const stage = Math.min(3, nagCount + 1);
  await db.updateOne(
    { _id: id, status: "pending" },
    { $set: { lastNagAt: now, updatedAt: now }, $inc: { nagCount: 1 } }
  );
  return { shouldNag: true, count, threshold, stage, nagCount: nagCount + 1, doc };
}

export function isQuizTargetChannel(channelId) {
  return config.CHANNELS.quizTargets.includes(String(channelId));
}

// Busca el rol feo configurado; si no existe y se puede, lo crea.
export async function resolvePromiseRole(guild, { create = true } = {}) {
  if (!guild?.roles) return null;
  const cache = guild.roles.cache;
  const configured = config.UMARU.quizPromiseRoleId;
  if (configured) {
    const role = cache?.get?.(configured) || (await guild.roles.fetch?.(configured).catch(() => null));
    if (role) return role;
    if (!create) return null;
    return null;
  }

  const wanted = String(config.UMARU.quizPromiseRoleName || "FE@ SIN QUIZ").toLowerCase();
  let role = cache ? [...cache.values()].find(r => String(r.name || "").trim().toLowerCase() === wanted) : null;
  if (role) return role;

  if (!create || typeof guild.roles.create !== "function") return null;
  try {
    role = await guild.roles.create({
      name: config.UMARU.quizPromiseRoleName || "FE@ SIN QUIZ",
      color: 0x95a5a6,
      reason: "Rol temporal para quienes posponen el quiz de entrada"
    });
    return role;
  } catch (err) {
    console.warn("[quizPromise] No pude crear el rol feo:", err.message);
    return null;
  }
}

export async function resolveAccessRole(guild) {
  if (!guild?.roles) return null;
  const id = config.UMARU.quizAccessRoleId;
  if (!id) return null;
  return guild.roles.cache?.get?.(id) || (await guild.roles.fetch?.(id).catch(() => null));
}

export default {
  QUIZ_PROMISE_KIND,
  QUIZ_PROMISE_PREFIX,
  MAX_SUSPENSION_MS,
  parseDuration,
  quizPromiseDocId,
  getPromise,
  isPending,
  startPromise,
  lateEntryGate,
  grantPromiseAccess,
  completePromise,
  recordPendingMessage,
  isQuizTargetChannel,
  resolvePromiseRole,
  resolveAccessRole
};
