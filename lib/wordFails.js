// Palabras falladas en quizzes/duelos: registro histórico por usuario+palabra, reportes de
// partida con botón "Fallos al DM", ranking global anónimo y exportación a .txt/.tsv.
//
// Colecciones (misma colección btv):
//   _id: "word-fail:<userId>:<hash>"    kind: "wordFail"
//     { userId, wordKey, word, reading, meaning, wrongCount, missedCount, lastAt, lastMode }
//   _id: "fallo-report:<token>"         kind: "quizMistakeReport"
//     { token, userId, deck, mode, score, maxScore, items[], createdAt, expiresAt }
import crypto from "crypto";
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";
import quizBank from "./quizBank.js";

export const WORD_FAIL_KIND = "wordFail";
export const WORD_FAIL_PREFIX = "word-fail:";
export const MISTAKE_REPORT_KIND = "quizMistakeReport";
export const MISTAKE_REPORT_PREFIX = "fallo-report:";
export const REPORT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const REPORT_COLOR = 0xd9a23b;
export const RANK_PER_PAGE = 15;

function truncate(text, max = 90) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function wordFailKey(questionText, answers = []) {
  const word = String(questionText || "").trim();
  const primary = Array.isArray(answers) && answers.length > 0 ? String(answers[0] || "").trim() : "";
  const normalized = primary ? quizBank.normalizeQuizAnswer(primary) : "";
  return `${word}|${normalized}`;
}

export function wordFailDocId(userId, key) {
  const hash = crypto.createHash("sha1").update(String(key)).digest("hex").slice(0, 16);
  return `${WORD_FAIL_PREFIX}${String(userId)}:${hash}`;
}

export function normalizeMistakeItem(item) {
  const word = String(item?.question ?? item?.word ?? "").trim();
  const answers = Array.isArray(item?.answers)
    ? item.answers.map(a => String(a))
    : String(item?.reading || "").split("/").map(s => s.trim()).filter(Boolean);
  const reading = answers.join(" / ");
  const meaning = String(item?.meaning ?? item?.comment ?? "").trim();
  const kind = item?.kind === "sin-respuesta" ? "sin-respuesta" : "fallo";
  return { key: wordFailKey(word, answers), word, reading, meaning, kind };
}

function toFailDoc(doc) {
  const wrongCount = Number(doc.wrongCount) || 0;
  const missedCount = Number(doc.missedCount) || 0;
  return { ...doc, wrongCount, missedCount, total: wrongCount + missedCount };
}

async function findWordFails(db, filter) {
  if (!db || typeof db.find !== "function") return [];
  let cursor = db.find(filter);
  if (cursor && typeof cursor.toArray === "function") return await cursor.toArray();
  if (Array.isArray(cursor)) return cursor;
  return [];
}

// Suma fallos al histórico. En duelos los "sin respuesta" NO suman (solo fallos escritos);
// en modos individuales suman fallos escritos y "sin respuesta".
export async function recordWordFails(db, { userId, items = [], mode = "oficial", now = new Date() }) {
  if (!db || !userId || !Array.isArray(items)) return 0;
  const uid = String(userId);
  let recorded = 0;
  for (const raw of items) {
    const item = normalizeMistakeItem(raw);
    if (!item.word) continue;
    const inc = {};
    if (item.kind === "fallo") inc.wrongCount = 1;
    else if (mode !== "duel") inc.missedCount = 1;
    if (Object.keys(inc).length === 0) continue;
    await db.updateOne(
      { _id: wordFailDocId(uid, item.key) },
      {
        $set: {
          kind: WORD_FAIL_KIND,
          userId: uid,
          wordKey: item.key,
          word: item.word,
          reading: item.reading,
          meaning: item.meaning,
          lastAt: now,
          updatedAt: now,
          lastMode: mode
        },
        $inc: inc,
        $setOnInsert: { createdAt: now }
      },
      { upsert: true }
    );
    recorded += 1;
  }
  return recorded;
}

export async function getWordFailMap(db, userId, keys = null) {
  const map = new Map();
  if (!db || !userId) return map;
  const docs = await findWordFails(db, { kind: WORD_FAIL_KIND, userId: String(userId) });
  const filter = Array.isArray(keys) ? new Set(keys) : null;
  for (const raw of docs) {
    const doc = toFailDoc(raw);
    if (filter && !filter.has(doc.wordKey)) continue;
    map.set(doc.wordKey, doc);
  }
  return map;
}

export async function listUserWordFails(db, userId) {
  if (!db || !userId) return [];
  const docs = await findWordFails(db, { kind: WORD_FAIL_KIND, userId: String(userId) });
  return docs.map(toFailDoc).sort((a, b) => (b.total - a.total) || (String(a.word) < String(b.word) ? -1 : String(a.word) > String(b.word) ? 1 : 0));
}

export async function deleteUserWordFails(db, userId) {
  if (!db || !userId) return 0;
  const uid = String(userId);
  if (typeof db.deleteMany === "function") {
    const res = await db.deleteMany({ kind: WORD_FAIL_KIND, userId: uid });
    return res?.deletedCount ?? 0;
  }
  if (typeof db.deleteOne === "function") {
    const docs = await findWordFails(db, { kind: WORD_FAIL_KIND, userId: uid });
    let count = 0;
    for (const doc of docs) {
      await db.deleteOne({ _id: doc._id });
      count += 1;
    }
    return count;
  }
  return 0;
}

// Guarda el reporte de una partida (items de un usuario). Si no hay items devuelve null.
export async function saveMistakeReport(db, {
  userId,
  guildId = null,
  channelId = null,
  mode = "oficial",
  deck = "btv1",
  items = [],
  score = 0,
  maxScore = 0,
  now = new Date()
}) {
  if (!db || !userId) return null;
  const normalized = (Array.isArray(items) ? items : []).map(normalizeMistakeItem).filter(item => item.word);
  if (normalized.length === 0) return null;
  await recordWordFails(db, { userId, items: normalized, mode, now });
  const token = crypto.randomBytes(6).toString("hex");
  const doc = {
    _id: `${MISTAKE_REPORT_PREFIX}${token}`,
    kind: MISTAKE_REPORT_KIND,
    token,
    userId: String(userId),
    guildId: guildId ? String(guildId) : null,
    channelId: channelId ? String(channelId) : null,
    mode,
    deck: String(deck || "btv1").toLowerCase(),
    score: Number(score) || 0,
    maxScore: Number(maxScore) || 0,
    items: normalized,
    createdAt: new Date(now),
    expiresAt: new Date(new Date(now).getTime() + REPORT_TTL_MS)
  };
  await db.insertOne(doc);
  return doc;
}

export async function getMistakeReport(db, token, { now = new Date() } = {}) {
  if (!db || typeof db.findOne !== "function") return null;
  const t = String(token || "").trim().toLowerCase();
  if (!/^[a-f0-9]{6,32}$/.test(t)) return null;
  const doc = await db.findOne({ _id: `${MISTAKE_REPORT_PREFIX}${t}`, kind: MISTAKE_REPORT_KIND });
  if (!doc) return null;
  if (doc.expiresAt && new Date(doc.expiresAt).getTime() <= new Date(now).getTime()) return null;
  return doc;
}

// ─── Botones y embeds ────────────────────────────────────────────────────────

export function buildMistakesButton(token) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`fallos:dm:${token}`)
      .setLabel("Fallos al DM")
      .setEmoji("📬")
      .setStyle(ButtonStyle.Secondary)
  );
}

export function reportModeLabel(report) {
  const deck = String(report?.deck || "btv1").toUpperCase();
  const mode = {
    oficial: "Quiz oficial",
    libre: "Quiz libre",
    practica: "Práctica",
    duel: "Duelo"
  }[report?.mode] || "Quiz";
  return `${deck} · ${mode}`;
}

function reportLine(item, count) {
  const reading = item.reading ? `（${item.reading}）` : "";
  const meaning = item.meaning ? ` — ${truncate(item.meaning, 110)}` : "";
  const times = count > 0 ? ` · fallada ${count} ${count === 1 ? "vez" : "veces"}` : "";
  return `• **${item.word}**${reading}${meaning}${times}`;
}

// Embeds del reporte de una partida (se parten en varios si son muchas palabras).
export function buildReportEmbeds(report, statsMap = new Map()) {
  const items = Array.isArray(report?.items) ? report.items : [];
  const fallos = items.filter(it => it.kind !== "sin-respuesta");
  const missing = items.filter(it => it.kind === "sin-respuesta");
  const sections = [];
  if (fallos.length > 0) sections.push({ header: `❌ **Fallaste** (${fallos.length})`, items: fallos });
  if (missing.length > 0) sections.push({ header: `⏳ **Sin respuesta** (${missing.length})`, items: missing });

  const countFor = item => {
    const stat = statsMap?.get?.(item.key);
    return stat ? Number(stat.total) || 0 : 0;
  };

  const MAX_DESC = 3500;
  const chunks = [];
  let current = [];
  let currentLen = 0;
  const flush = () => {
    if (current.length === 0) return;
    chunks.push(current);
    current = [];
    currentLen = 0;
  };
  for (const section of sections) {
    let headerInChunk = false;
    for (const item of section.items) {
      const text = reportLine(item, countFor(item));
      const needHeader = !headerInChunk;
      const addition = text.length + 1 + (needHeader ? section.header.length + 1 : 0);
      if (currentLen + addition > MAX_DESC && current.length > 0) {
        flush();
        headerInChunk = false;
      }
      if (!headerInChunk) {
        current.push(section.header);
        currentLen += section.header.length + 1;
        headerInChunk = true;
      }
      current.push(text);
      currentLen += text.length + 1;
    }
  }
  flush();

  const scoreText = report?.maxScore > 0 ? ` · ${report.score ?? 0}/${report.maxScore}` : "";
  const title = "📬 Tus palabras falladas";
  const embeds = [];
  for (let i = 0; i < chunks.length && i < 10; i += 1) {
    const intro = i === 0 ? `**${reportModeLabel(report)}**${scoreText}\n` : "";
    const embed = new EmbedBuilder()
      .setColor(REPORT_COLOR)
      .setTitle(i === 0 ? title : `${title} (cont.)`)
      .setDescription(`${intro}${chunks[i].join("\n")}`.trim())
      .setFooter({ text: "BtV · Palabras falladas" });
    embeds.push(embed);
  }
  if (chunks.length > 10) {
    embeds[embeds.length - 1].setFooter({ text: "BtV · Palabras falladas · lista recortada" });
  }
  return embeds;
}

export function buildExportRow({ runToken = null, userId = null } = {}) {
  const customId = runToken ? `fallos:export:run:${runToken}` : `fallos:export:all:${userId}`;
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(customId)
      .setLabel("Exportar .txt + .tsv")
      .setEmoji("📄")
      .setStyle(ButtonStyle.Secondary)
  );
}

export function buildReportDmPayload(report, statsMap = new Map()) {
  const userId = String(report.userId);
  return {
    content: `<@${userId}> 📬 Aquí tienes tus palabras falladas:`,
    embeds: buildReportEmbeds(report, statsMap),
    components: [buildExportRow({ runToken: report.token })],
    allowedMentions: { parse: [], users: [userId] }
  };
}

// ─── Ranking ────────────────────────────────────────────────────────────────

export async function getGlobalWordFailureRanking(db, { page = 0, perPage = RANK_PER_PAGE } = {}) {
  const docs = await findWordFails(db, { kind: WORD_FAIL_KIND });
  const groups = new Map();
  for (const raw of docs) {
    const doc = toFailDoc(raw);
    if (!doc.wordKey || doc.total <= 0) continue;
    const group = groups.get(doc.wordKey) || {
      key: doc.wordKey,
      word: doc.word,
      reading: doc.reading || "",
      meaning: doc.meaning || "",
      total: 0,
      users: new Set()
    };
    group.total += doc.total;
    group.users.add(String(doc.userId));
    if (!group.meaning && doc.meaning) group.meaning = doc.meaning;
    if (!group.reading && doc.reading) group.reading = doc.reading;
    groups.set(doc.wordKey, group);
  }
  const entries = [...groups.values()]
    .map(g => ({ key: g.key, word: g.word, reading: g.reading, meaning: g.meaning, total: g.total, people: g.users.size }))
    .sort((a, b) => (b.total - a.total) || (b.people - a.people) || (String(a.word) < String(b.word) ? -1 : String(a.word) > String(b.word) ? 1 : 0));
  const total = entries.length;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const safePage = Math.min(Math.max(0, Math.trunc(Number(page) || 0)), pages - 1);
  return {
    entries: entries.slice(safePage * perPage, safePage * perPage + perPage),
    total,
    page: safePage,
    pages,
    perPage
  };
}

export function buildRankingMessage(ranking) {
  const { entries, total, page, pages, perPage } = ranking;
  const embed = new EmbedBuilder()
    .setColor(REPORT_COLOR)
    .setTitle("💥 Palabras más falladas")
    .setFooter({ text: `BtV · Palabras falladas · Página ${page + 1}/${pages} · ${total} palabra(s)` });
  if (!entries || entries.length === 0) {
    embed.setDescription("Todavía no hay palabras falladas registradas.");
    return { embeds: [embed], components: [] };
  }
  const lines = entries.map((entry, index) => {
    const pos = page * perPage + index + 1;
    const reading = entry.reading ? `（${entry.reading}）` : "";
    const meaning = entry.meaning ? ` — ${truncate(entry.meaning, 70)}` : "";
    const fallosLabel = entry.total === 1 ? "fallo" : "fallos";
    const peopleLabel = entry.people === 1 ? "persona" : "personas";
    return `**${pos}.** **${entry.word}**${reading}${meaning}\n   └ **${entry.total}** ${fallosLabel} · ${entry.people} ${peopleLabel}`;
  });
  embed.setDescription(lines.join("\n"));
  let components = [];
  if (pages > 1) {
    components = [new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`fallos:rank:${Math.max(0, page - 1)}`)
        .setLabel("◀ Anterior")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 0),
      new ButtonBuilder()
        .setCustomId(`fallos:rank:${Math.min(pages - 1, page + 1)}`)
        .setLabel("Siguiente ▶")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= pages - 1)
    )];
  }
  return { embeds: [embed], components };
}

export function buildFailListEmbed(items, { title = "📚 Tus palabras falladas" } = {}) {
  const embed = new EmbedBuilder()
    .setColor(REPORT_COLOR)
    .setTitle(title)
    .setFooter({ text: "BtV · Palabras falladas" });
  if (!items || items.length === 0) {
    embed.setDescription("Sin palabras falladas registradas.");
    return embed;
  }
  const shown = items.slice(0, 25);
  const lines = shown.map(item => {
    const reading = item.reading ? `（${item.reading}）` : "";
    const meaning = item.meaning ? ` — ${truncate(item.meaning, 55)}` : "";
    const count = Number(item.total ?? item.count ?? 0);
    return `• **${item.word}**${reading}${meaning} · **${count}** ${count === 1 ? "vez" : "veces"}`;
  });
  if (items.length > shown.length) lines.push(`… y ${items.length - shown.length} más (exporta la lista para verlas todas).`);
  embed.setDescription(lines.join("\n"));
  return embed;
}

// ─── Exportación .txt / .tsv ─────────────────────────────────────────────────

function cleanField(value) {
  return String(value ?? "").replace(/[\t\r\n]+/g, " ").trim();
}

export function buildExportTexts(items = []) {
  const list = (Array.isArray(items) ? items : [])
    .map(item => ({
      word: cleanField(item.word),
      reading: cleanField(item.reading),
      meaning: cleanField(item.meaning),
      count: Math.max(0, Number(item.count) || 0)
    }))
    .filter(item => item.word);
  const fallosLines = list.map(item => {
    const reading = item.reading ? `（${item.reading}）` : "";
    const meaning = item.meaning ? ` — ${item.meaning}` : "";
    return `${item.word}${reading}${meaning} · ${item.count} ${item.count === 1 ? "fallo" : "fallos"}`;
  });
  const tsvLines = list.map(item => [item.word, item.reading, item.meaning, String(item.count)].join("\t"));
  return {
    fallosTxt: fallosLines.length ? `${fallosLines.join("\n")}\n` : "",
    ankiTsv: tsvLines.length ? `${tsvLines.join("\n")}\n` : "",
    count: list.length
  };
}

export function buildExportAttachments(items = []) {
  const { fallosTxt, ankiTsv } = buildExportTexts(items);
  return [
    new AttachmentBuilder(Buffer.from(fallosTxt, "utf8"), { name: "fallos.txt" }),
    new AttachmentBuilder(Buffer.from(ankiTsv, "utf8"), { name: "fallos-anki.tsv" })
  ];
}

export default {
  WORD_FAIL_KIND,
  WORD_FAIL_PREFIX,
  MISTAKE_REPORT_KIND,
  MISTAKE_REPORT_PREFIX,
  REPORT_TTL_MS,
  REPORT_COLOR,
  RANK_PER_PAGE,
  wordFailKey,
  wordFailDocId,
  normalizeMistakeItem,
  recordWordFails,
  getWordFailMap,
  listUserWordFails,
  deleteUserWordFails,
  saveMistakeReport,
  getMistakeReport,
  buildMistakesButton,
  reportModeLabel,
  buildReportEmbeds,
  buildExportRow,
  buildReportDmPayload,
  getGlobalWordFailureRanking,
  buildRankingMessage,
  buildFailListEmbed,
  buildExportTexts,
  buildExportAttachments
};
