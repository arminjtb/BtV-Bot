// Avatar / mood de Umaru: elige una imagen aleatoria de una categoría según
// la hora (escuela, casa, noche, temporada), el rango Hanny de quien le habla
// y el contenido del mensaje. Usa avatar por servidor (members.editMe) para
// no tocar el avatar global del bot y evita repetir imagen hasta agotar bolsa.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import config from "./config.js";
import umaru, { getHannyLevel } from "./umaru.js";
import { stripMentionsAndUrls } from "./umaruSocial.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const AVATAR_STATE_ID = "umaru-avatar-state";
export const AVATAR_STATE_KIND = "umaruAvatarState";
export const AVATAR_BASE_DIR = path.join(__dirname, "..", "assets", "umaru_avatars");

export const AVATAR_FOLDERS = Object.freeze({
  school: "01_uniforme_escolar",
  home: "02_casa_chibi",
  love: "03_amor_owner",
  scared_high: "04_asustada_rango_alto",
  respectful: "05_respetuosa_seria",
  christmas: "06_navidad",
  halloween: "07_halloween",
  sleepy: "09_dormida_madrugada",
  eating: "10_comiendo",
  angry: "11_enojada",
  sad: "12_triste",
  gaming: "13_jugando",
  birthday: "15_cumpleanos_fiesta",
  neutral: "16_neutral_default"
});

export const OVERRIDE_TTL_MS = Object.freeze({
  love: 30 * 60 * 1000,
  scared_high: 15 * 60 * 1000,
  respectful: 15 * 60 * 1000,
  neutral: 10 * 60 * 1000,
  angry: 10 * 60 * 1000,
  sad: 10 * 60 * 1000,
  eating: 10 * 60 * 1000,
  gaming: 10 * 60 * 1000,
  birthday: 15 * 60 * 1000
});

const DEFAULT_TIME_ZONE = process.env.UMARU_AVATAR_TIME_ZONE || config.TIME_ZONES.mexico;
const DEFAULT_MIN_INTERVAL_MS = Math.max(5000, Number(process.env.UMARU_AVATAR_MIN_INTERVAL_MS) || 15000);
const DEFAULT_TICK_MS = Math.max(15000, Number(process.env.UMARU_AVATAR_TICK_MS) || 60000);

const dateTimeFormatters = new Map();
function formatterFor(timeZone) {
  if (!dateTimeFormatters.has(timeZone)) {
    dateTimeFormatters.set(timeZone, new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short"
    }));
  }
  return dateTimeFormatters.get(timeZone);
}

export function getZonedDateParts(date = new Date(), timeZone = DEFAULT_TIME_ZONE) {
  const parts = formatterFor(timeZone).formatToParts(new Date(date));
  const get = type => parts.find(p => p.type === type)?.value;
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  const weekdayName = get("weekday");
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekdayName);
  return {
    year, month, day, hour, minute, weekday,
    monthDay: `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    dateKey: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    minutes: hour * 60 + minute
  };
}

function isHalloweenSeason(parts) {
  if (parts.month === 10 && parts.day >= 15) return true;
  if (parts.month === 11 && parts.day <= 2) return true;
  return false;
}

function isChristmasSeason(parts) {
  if (parts.month === 12 && parts.day >= 1) return true;
  if (parts.month === 1 && parts.day <= 6) return true;
  return false;
}

function isUmaruBirthday(parts) {
  return parts.month === 9 && parts.day === 24;
}

export function resolveScheduleState(now = new Date(), { timeZone = DEFAULT_TIME_ZONE } = {}) {
  const p = getZonedDateParts(now, timeZone);
  if (isHalloweenSeason(p)) return { key: "halloween", reason: "season:halloween" };
  if (isChristmasSeason(p)) return { key: "christmas", reason: "season:christmas" };
  if (isUmaruBirthday(p)) return { key: "birthday", reason: "season:birthday" };

  const isWeekend = p.weekday === 0 || p.weekday === 6;
  const isSchool = !isWeekend && p.minutes >= 7 * 60 && p.minutes < 14 * 60 + 30;
  if (isSchool) return { key: "school", reason: "schedule:school" };

  const isLunch = p.minutes >= 12 * 60 + 30 && p.minutes < 13 * 60 + 30;
  const isDinner = p.minutes >= 19 * 60 && p.minutes < 20 * 60;
  if (isLunch || isDinner) return { key: "eating", reason: "schedule:eating" };

  const isNight = p.minutes >= 23 * 60 + 30 || p.minutes < 6 * 60;
  if (isNight) return { key: "sleepy", reason: "schedule:night" };

  return { key: "home", reason: "schedule:home" };
}

export function resolveAvatarState(now = new Date(), { override = null, timeZone = DEFAULT_TIME_ZONE } = {}) {
  const nowMs = new Date(now).getTime();
  if (override && override.key && Number(override.expiresAt) > nowMs) {
    return { key: override.key, reason: override.reason || "override", source: "override" };
  }
  return { ...resolveScheduleState(now, { timeZone }), source: "schedule" };
}

// ── Detección de ánimo por contenido ─────────────────────────────────────
const CONTENT_MOODS = Object.freeze([
  { key: "birthday", pattern: /(?:cumplea[ñn]os|birthday|誕生日|お誕生日|tarta|pastel)/i },
  { key: "sad", pattern: /(?:triste|llor(?:o|ar|ando)?|deprimid[oa]|me siento mal|sad|cry|悲しい|泣|つらい|辛い)/i },
  { key: "angry", pattern: /(?:enojad[oa]|rabia|molest[oa]|odio|est[úu]pid[oa]|idiota|ばか|バカ|ムカつく|怒)/i },
  { key: "eating", pattern: /(?:hambre|comer|comida|snack|chips|cola|ramen|お腹|おやつ|コーラ|ラーメン|食べ)/i },
  { key: "gaming", pattern: /(?:videojuego|jugar|gaming|manga|anime|ゲーム|漫画|マンガ|アニメ|プレイ)/i }
]);

export function detectContentMood(text) {
  const content = String(text ?? "").trim();
  if (!content) return null;
  for (const mood of CONTENT_MOODS) {
    if (mood.pattern.test(content)) return mood.key;
  }
  return null;
}

export function chooseInteractionMood({ isOwner, level = 0, text = "" }, now = new Date()) {
  const nowMs = new Date(now).getTime();
  const mk = (key, reason) => ({
    key,
    reason,
    ttlMs: OVERRIDE_TTL_MS[key] || 10 * 60 * 1000,
    expiresAt: nowMs + (OVERRIDE_TTL_MS[key] || 10 * 60 * 1000)
  });
  if (isOwner) return mk("love", "owner");
  if (level >= 7) return mk("scared_high", `rank:${level}`);
  const contentMood = detectContentMood(text);
  if (contentMood) return mk(contentMood, `content:${contentMood}`);
  if (level >= 5) return mk("respectful", `rank:${level}`);
  if (level === 4) return mk("neutral", `rank:${level}`);
  return mk("angry", `rank:${level}`);
}

export function isDirectInteraction(message, botId) {
  if (!message || !botId) return false;
  const id = String(botId);
  if (!message.guild) return true; // DM al bot
  if (message.mentions?.users?.has?.(id)) return true;
  if (message.mentions?.repliedUser?.id === id) return true;
  const content = String(message.content || "");
  if (content.includes(`<@${id}>`) || content.includes(`<@!${id}>`)) return true;
  return /\bumaru\b|うまる|ウマル|\bumr\b/i.test(content);
}

// ── Selección aleatoria sin repetición inmediata (bolsa) ─────────────────
export function shuffleWithRng(items, rng = Math.random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function pickFromBag({ files, bag = [], lastFile = null, rng = Math.random }) {
  if (!Array.isArray(files) || files.length === 0) return { file: null, bag: [] };
  let nextBag = (Array.isArray(bag) ? bag : []).filter(f => files.includes(f));
  if (nextBag.length === 0) nextBag = shuffleWithRng(files, rng);
  let file = nextBag.pop();
  if (files.length > 1 && file === lastFile) {
    if (nextBag.length === 0) {
      nextBag = shuffleWithRng(files.filter(f => f !== file), rng);
    }
    const alt = nextBag.pop();
    if (alt) {
      nextBag.unshift(file);
      file = alt;
    }
  }
  return { file, bag: nextBag };
}

export function listAvatarFiles(key, baseDir = AVATAR_BASE_DIR) {
  const folder = AVATAR_FOLDERS[key];
  if (!folder) return [];
  try {
    return fs.readdirSync(path.join(baseDir, folder))
      .filter(f => /\.(?:jpe?g|png|webp|gif)$/i.test(f))
      .sort();
  } catch {
    return [];
  }
}

const SKIP_CHANNEL_IDS = new Set([
  "1454975021662605344", // admins
  ...config.CHANNELS.quizTargets.map(String),
  String(config.CHANNELS.quizEntry || "")
]);

function shouldSkipMessage(message) {
  if (!message?.guild) return false; // DMs permitidos
  const channelId = String(message.channel?.id || "");
  if (channelId && SKIP_CHANNEL_IDS.has(channelId)) return true;
  const parentId = message.channel?.parentId ? String(message.channel.parentId) : "";
  if (parentId && SKIP_CHANNEL_IDS.has(parentId)) return true;
  return false;
}

export class UmaruAvatarManager {
  constructor(client, options = {}) {
    this.client = client;
    this.ownerId = String(options.ownerId || config.UMARU.ownerId);
    this.timeZone = options.timeZone || DEFAULT_TIME_ZONE;
    this.tickMs = options.tickMs ?? DEFAULT_TICK_MS;
    this.minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
    this.baseDir = options.baseDir || AVATAR_BASE_DIR;
    this.rng = options.rng || Math.random;
    this.now = options.now || (() => new Date());
    this.state = { current: null, override: null, bags: {}, lastFileByKey: {}, lastAppliedAt: null };
    this._queue = Promise.resolve();
    this._timer = null;
    this._retryTimer = null;
    this._started = false;
    this._lastWarning = 0;
  }

  async loadState() {
    try {
      const db = this.client?.db;
      if (db?.findOne) {
        const doc = await db.findOne({ _id: AVATAR_STATE_ID });
        if (doc) {
          this.state = {
            current: doc.current || null,
            override: doc.override || null,
            bags: doc.bags && typeof doc.bags === "object" ? doc.bags : {},
            lastFileByKey: doc.lastFileByKey && typeof doc.lastFileByKey === "object" ? doc.lastFileByKey : {},
            lastAppliedAt: doc.lastAppliedAt || null
          };
        }
      }
    } catch (err) {
      console.warn("[umaruAvatar] No pude cargar estado:", err?.message || err);
    }
  }

  async saveState() {
    try {
      const db = this.client?.db;
      if (!db?.updateOne) return;
      const payload = {
        kind: AVATAR_STATE_KIND,
        current: this.state.current,
        override: this.state.override,
        bags: this.state.bags,
        lastFileByKey: this.state.lastFileByKey,
        lastAppliedAt: this.state.lastAppliedAt,
        updatedAt: this.now()
      };
      await db.updateOne({ _id: AVATAR_STATE_ID }, { $set: payload }, { upsert: true });
    } catch (err) {
      console.warn("[umaruAvatar] No pude guardar estado:", err?.message || err);
    }
  }

  start() {
    if (this._started) return this._queue;
    this._started = true;
    this._queue = this._queue
      .then(async () => {
        await this.loadState();
        await this._tickInternal(this.now());
      })
      .catch(err => console.warn("[umaruAvatar] Error al iniciar:", err?.message || err));
    this._timer = setInterval(() => {
      this.tick().catch(() => {});
    }, this.tickMs);
    this._timer.unref?.();
    return this._queue;
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    if (this._retryTimer) clearTimeout(this._retryTimer);
    this._timer = null;
    this._retryTimer = null;
    this._started = false;
  }

  tick(now = this.now()) {
    this._queue = this._queue
      .then(() => this._tickInternal(now))
      .catch(err => console.warn("[umaruAvatar] Error en tick:", err?.message || err));
    return this._queue;
  }

  async _tickInternal(now = this.now()) {
    const nowMs = new Date(now).getTime();
    let dirty = false;
    if (this.state.override && Number(this.state.override.expiresAt) <= nowMs) {
      this.state.override = null;
      dirty = true;
    }
    let desired = resolveAvatarState(now, { override: this.state.override, timeZone: this.timeZone });
    if (!listAvatarFiles(desired.key, this.baseDir).length) {
      const fallback = listAvatarFiles("neutral", this.baseDir);
      if (!fallback.length) {
        this._warnThrottled("No hay imágenes de avatar disponibles");
        return;
      }
      desired = { ...desired, key: "neutral", reason: `${desired.reason}>fallback:neutral` };
    }
    if (this.state.current?.key === desired.key) {
      if (dirty) await this.saveState();
      return;
    }
    const lastApplied = Number(this.state.lastAppliedAt || 0);
    if (lastApplied && nowMs - lastApplied < this.minIntervalMs) {
      this._scheduleRetry(this.minIntervalMs - (nowMs - lastApplied));
      if (dirty) await this.saveState();
      return;
    }
    await this._applyDesired(desired, now);
  }

  _scheduleRetry(delayMs) {
    if (this._retryTimer) return;
    const wait = Math.max(1000, Math.min(delayMs, 5 * 60 * 1000));
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      this.tick().catch(() => {});
    }, wait);
    this._retryTimer.unref?.();
  }

  async _applyDesired(desired, now = this.now()) {
    const files = listAvatarFiles(desired.key, this.baseDir);
    if (!files.length) return false;
    const bag = this.state.bags?.[desired.key] || [];
    const lastFile = this.state.lastFileByKey?.[desired.key] || null;
    const picked = pickFromBag({ files, bag, lastFile, rng: this.rng });
    if (!picked.file) return false;
    const folder = AVATAR_FOLDERS[desired.key];
    const filePath = path.join(this.baseDir, folder, picked.file);
    let buffer;
    try {
      buffer = fs.readFileSync(filePath);
    } catch (err) {
      console.warn("[umaruAvatar] No pude leer imagen:", filePath, err?.message || err);
      return false;
    }
    const guilds = [...(this.client?.guilds?.cache?.values?.() || [])];
    if (!guilds.length) {
      this._warnThrottled("No hay guilds disponibles para aplicar avatar");
      return false;
    }
    let ok = 0;
    let firstError = null;
    for (const guild of guilds) {
      try {
        if (typeof guild.members?.editMe !== "function") continue;
        await guild.members.editMe({ avatar: buffer });
        ok += 1;
      } catch (err) {
        if (!firstError) firstError = err;
      }
    }
    if (ok === 0) {
      console.warn("[umaruAvatar] No pude cambiar el avatar:", firstError?.message || firstError || "sin guilds válidos");
      this._scheduleRetry(Math.max(this.minIntervalMs, 60000));
      return false;
    }
    const nowDate = new Date(now);
    this.state.current = {
      key: desired.key,
      file: picked.file,
      reason: desired.reason,
      appliedAt: nowDate.toISOString()
    };
    this.state.bags = { ...(this.state.bags || {}), [desired.key]: picked.bag };
    this.state.lastFileByKey = { ...(this.state.lastFileByKey || {}), [desired.key]: picked.file };
    this.state.lastAppliedAt = nowDate.getTime();
    await this.saveState();
    console.log(`[umaruAvatar] ${desired.key} -> ${picked.file} (${desired.reason})`);
    return true;
  }

  async setOverride(mood, { userId, now = this.now() } = {}) {
    if (!mood?.key) return;
    this.state.override = {
      key: mood.key,
      reason: mood.reason || "override",
      userId: userId ? String(userId) : null,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now).getTime() + Number(mood.ttlMs || 10 * 60 * 1000)
    };
    await this.saveState();
    await this.tick(now);
  }

  _warnThrottled(message) {
    const nowMs = Date.now();
    if (nowMs - this._lastWarning < 60000) return;
    this._lastWarning = nowMs;
    console.warn("[umaruAvatar]", message);
  }
}

let activeManager = null;

export function startUmaruAvatar(client, options = {}) {
  if (activeManager && activeManager.client === client) return activeManager;
  try { activeManager?.stop(); } catch {}
  const manager = new UmaruAvatarManager(client, options);
  activeManager = manager;
  manager.start();
  return manager;
}

export function getUmaruAvatarManager() {
  return activeManager;
}

export function stopUmaruAvatar() {
  try { activeManager?.stop(); } catch {}
  activeManager = null;
}

export async function handleUmaruAvatarMessage(message, client) {
  const manager = activeManager;
  if (!manager || !message || message.author?.bot) return false;
  try {
    if (shouldSkipMessage(message)) return false;
    const isOwner = String(message.author.id) === manager.ownerId;
    const botId = client?.user?.id;
    if (!isOwner && !isDirectInteraction(message, botId)) return false;
    if (!isOwner && message.guild && !botId) return false;
    const authorNames = [
      message.member?.displayName,
      message.author?.globalName,
      message.author?.username
    ].filter(Boolean);
    const text = stripMentionsAndUrls(message.content || "", { authorNames });
    let member = message.member;
    if (!member && message.guild?.members?.fetch) {
      member = await message.guild.members.fetch(message.author.id).catch(() => null);
    }
    const level = isOwner ? 9 : getHannyLevel(member);
    const now = manager.now();
    const mood = chooseInteractionMood({ isOwner, level, text }, now);
    if (!mood) return false;
    await manager.setOverride(mood, { userId: message.author.id, now });
    return true;
  } catch (err) {
    console.warn("[umaruAvatar] Error procesando mensaje:", err?.message || err);
    return false;
  }
}

export default {
  AVATAR_STATE_ID,
  AVATAR_STATE_KIND,
  AVATAR_BASE_DIR,
  AVATAR_FOLDERS,
  OVERRIDE_TTL_MS,
  getZonedDateParts,
  resolveScheduleState,
  resolveAvatarState,
  detectContentMood,
  chooseInteractionMood,
  isDirectInteraction,
  shuffleWithRng,
  pickFromBag,
  listAvatarFiles,
  UmaruAvatarManager,
  startUmaruAvatar,
  getUmaruAvatarManager,
  stopUmaruAvatar,
  handleUmaruAvatarMessage
};
