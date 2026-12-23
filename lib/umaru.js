// Personalidad de Umaru: frases por categoría y rol de Hanny, sin repetición inmediata.
// Cada nivel tiene su propio trato temático:
//   none (sin rol) -> 新入り / ひよっこ
//   btv1 ハニー -> 見習い・甘い
//   btv2 グリーンハニー -> 新緑・若葉
//   btv3 ブルーハニー -> 蒼・冷静・湖
//   btv4 レッドハニー -> 紅蓮・情熱・闘志
//   btv5 ブラックハニー -> 漆黒・闇
//   btv6 凶悪ハニー -> 凶悪・ワル
//   btv7 スーパーハニー -> ヒーロー・超人
//   btv8 ゴールデンハニー -> 黄金・光・輝き
//   btv9 ハニーキング -> 王・陛下・玉座
import fs from "fs";
import config from "./config.js";

const readPhrases = relativePath => JSON.parse(fs.readFileSync(new URL(relativePath, import.meta.url), "utf8"));
const PHRASES = {
  ...readPhrases("../data/umaruPhrases.json"),
  ...readPhrases("../data/umaruHolidayPhrases.json"),
  ...readPhrases("../data/umaruBirthdayPhrases.json"),
  ...readPhrases("../data/umaruSocialPhrases.json")
};

// "owner" es un tono especial para el owner (お兄ちゃん), disponible en las categorías nuevas.
export const TONES = Object.freeze(["owner", "none", "btv1", "btv2", "btv3", "btv4", "btv5", "btv6", "btv7", "btv8", "btv9"]);

export const HANNY_ROLES = Object.freeze([
  { level: 1, roleId: "1380328037840715797", key: "btv1", name: "ハニー" },
  { level: 2, roleId: "1499959078137499648", key: "btv2", name: "グリーンハニー" },
  { level: 3, roleId: "1499962514216321024", key: "btv3", name: "ブルーハニー" },
  { level: 4, roleId: "1499962921235517530", key: "btv4", name: "レッドハニー" },
  { level: 5, roleId: "1499963073459392532", key: "btv5", name: "ブラックハニー" },
  { level: 6, roleId: "1499963271808155821", key: "btv6", name: "凶悪ハニー" },
  { level: 7, roleId: "1499963432835874888", key: "btv7", name: "スーパーハニー" },
  { level: 8, roleId: "1499963600104587344", key: "btv8", name: "ゴールデンハニー" },
  { level: 9, roleId: "1499963714181267557", key: "btv9", name: "ハニーキング" }
]);

const LEVEL_BY_ROLE = new Map(HANNY_ROLES.map(role => [role.roleId, role.level]));

function roleIdsOf(memberOrRoles) {
  if (!memberOrRoles) return [];
  if (Array.isArray(memberOrRoles)) {
    return memberOrRoles.map(role => (typeof role === "string" ? role : role?.id)).filter(Boolean);
  }
  if (memberOrRoles instanceof Set) return [...memberOrRoles];
  if (typeof memberOrRoles === "string") return [memberOrRoles];

  const cache = memberOrRoles.roles?.cache ?? memberOrRoles.cache;
  if (cache && typeof cache.keys === "function") return [...cache.keys()];
  const roles = memberOrRoles.roles;
  if (Array.isArray(roles)) {
    return roles.map(role => (typeof role === "string" ? role : role?.id)).filter(Boolean);
  }
  if (roles && typeof roles.some === "function") {
    const ids = [];
    for (const role of HANNY_ROLES) {
      if (roles.some(r => (typeof r === "string" ? r : r?.id) === role.roleId)) ids.push(role.roleId);
    }
    return ids;
  }
  return [];
}

export function getHannyLevel(memberOrRoles) {
  let level = 0;
  for (const roleId of roleIdsOf(memberOrRoles)) {
    const candidate = LEVEL_BY_ROLE.get(String(roleId)) || 0;
    if (candidate > level) level = candidate;
  }
  return level;
}

export function toneForLevel(level) {
  const n = Math.max(0, Math.min(9, Math.trunc(Number(level) || 0)));
  return n === 0 ? "none" : `btv${n}`;
}

export function toneForMember(memberOrRoles) {
  return toneForLevel(getHannyLevel(memberOrRoles));
}

export function targetFor(userId, ownerId = config.UMARU.ownerId) {
  return String(userId) === String(ownerId) ? "お兄ちゃん" : `<@${userId}>`;
}

export async function toneForUser(guild, userId, fallback = "none") {
  if (!guild || !userId) return fallback;
  let member = guild.members?.cache?.get?.(userId) || null;
  if (!member && typeof guild.members?.fetch === "function") {
    member = await guild.members.fetch(userId).catch(() => null);
  }
  if (!member) return fallback;
  return toneForMember(member);
}

// Bolsas de selección aleatoria por categoría+tono: no se repite una frase hasta agotar la lista.
const bags = new Map();

function shuffle(items, rng) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function resetPhraseBags() {
  bags.clear();
}

export function renderPhrase(category, tone, vars = {}, { rng = Math.random } = {}) {
  const safeTone = TONES.includes(tone) ? tone : "none";
  const list = PHRASES?.[category]?.[safeTone] || PHRASES?.[category]?.none;
  if (!Array.isArray(list) || list.length === 0) return null;

  const key = `${category}:${safeTone}`;
  let bag = bags.get(key);
  if (!bag || bag.length === 0) {
    bag = shuffle(list.map((_, index) => index), rng);
    bags.set(key, bag);
  }

  const index = bag.pop();
  let text = list[index];
  // Si la frase necesita {count} y no se pasó, se usa un valor genérico para no dejar el placeholder.
  const merged = { count: "?", ...vars };
  for (const [name, value] of Object.entries(merged)) {
    if (value == null) continue;
    text = text.replaceAll(`{${name}}`, String(value));
  }
  return text.replace(/\{[a-zA-Z_]+\}/g, "").trim();
}

export function phraseFor({ category, tone = "none", userId, ownerId = config.UMARU.ownerId, vars = {}, rng = Math.random }) {
  const target = vars.target ?? targetFor(userId, ownerId);
  return renderPhrase(category, tone, { ...vars, target }, { rng });
}

export default {
  PHRASES,
  TONES,
  HANNY_ROLES,
  getHannyLevel,
  toneForLevel,
  toneForMember,
  toneForUser,
  targetFor,
  renderPhrase,
  phraseFor,
  resetPhraseBags
};
