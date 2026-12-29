// Motor de quiz nativo de Umaru: duelos 2-4 jugadores y quiz individual de Hanny.
import { AttachmentBuilder } from "discord.js";
import config from "./config.js";
import umaru from "./umaru.js";
import duel from "./duel.js";
import { LEVEL_CONFIG, getLevelConfig, expectedRules } from "./quizLevels.js";
import quizBank from "./quizBank.js";
import { generateQuestionCard, cleanupQuestionCard } from "./questionCard.js";
import { accentForLevel } from "./duelCard.js";
import { announceDuelResult } from "./duelAnnounce.js";
import { awardSoloQuizPass, sendSoloQuizFail } from "./soloAward.js";
import achievements from "./achievements.js";
import { announceUnlocked } from "./achievementAnnounce.js";
import wordFails from "./wordFails.js";

export const QUIZ_SCORE_LIMIT = 20;
export const SOLO_SCORE_LIMIT = 50;
export const NORMAL_TIME_MS = 8000;
export const GRACE_MS = 2000;
export const SUDDEN_START_MS = 8000;
export const SUDDEN_MIN_MS = 3000;
export const SUDDEN_STEP_MS = 1000;
export const NEXT_QUESTION_DELAY_MS = 1500;
export const FEEDBACK_PAUSE_MS = 2200;

const sessions = new Map(); // channelId -> session

export function getSession(channelId) {
  return sessions.get(String(channelId)) || null;
}

export function getSessionByMatch(matchId) {
  for (const session of sessions.values()) {
    if (session.type === "duel" && String(session.matchId) === String(matchId)) return session;
  }
  return null;
}

export function resetNativeQuizSessions() {
  for (const session of sessions.values()) clearSessionTimers(session);
  sessions.clear();
}

function clearSessionTimers(session) {
  const curr = session.current;
  if (curr?.timer) clearTimeout(curr.timer);
  if (curr?.graceTimer) clearTimeout(curr.graceTimer);
  if (session.nextTimer) clearTimeout(session.nextTimer);
  if (curr) {
    curr.timer = null;
    curr.graceTimer = null;
  }
  session.nextTimer = null;
}

function deckLabel(deck) {
  return String(deck || "btv1").toUpperCase();
}

function levelForDeck(deck) {
  return getLevelConfig(deck)?.level || 1;
}

function playerLabel(session, id) {
  const sid = String(id);
  const player = session.players.get(sid);
  return player?.name || session.names?.get(sid) || umaru.targetFor(sid, config.UMARU.ownerId);
}

async function resolvePlayerProfile(guild, id) {
  const sid = String(id);
  if (sid === String(config.UMARU.ownerId)) {
    return { name: "お兄ちゃん", accent: accentForLevel(9).accent };
  }
  const member = await guild?.members?.fetch?.(sid).catch(() => null);
  const level = member ? umaru.getHannyLevel(member) : 0;
  const name = member?.displayName || member?.user?.globalName || member?.user?.username || `Usuario ${sid.slice(-4)}`;
  return { name, accent: accentForLevel(level).accent };
}

function scoreboardLines(session) {
  if (session.type === "solo" || session.type === "practice") {
    const player = [...session.players.values()][0];
    const cfg = getLevelConfig(session.deck);
    if (session.custom) {
      const misses = `${player.wrong || 0}${session.maxMissed ? `/${session.maxMissed}` : ""}`;
      return [
        `🧪 **Quiz libre ${deckLabel(session.deck)} · ${cfg?.label || ""}** · ${playerLabel(session, player.id)}`,
        `Aciertos: **${player.score}/${session.maxScore}** · Fallos: **${misses}** · No cuenta para rol`
      ];
    }
    if (session.type === "practice") {
      return [
        `🎯 **Práctica ${deckLabel(session.deck)} · ${cfg?.label || ""}** · ${playerLabel(session, player.id)}`,
        `Aciertos: **${player.score}/${session.maxScore}** · Fallos: **${player.wrong || 0}**`
      ];
    }
    return [
      `📚 **Quiz ${deckLabel(session.deck)} · ${cfg?.label || ""}** · ${playerLabel(session, player.id)}`,
      `Puntuación: **${player.score}/${session.maxScore}** · Fallos: **${player.wrong}/${session.maxMissed}**`
    ];
  }
  const ordered = session.order
    .map(id => session.players.get(id))
    .filter(Boolean)
    .sort((a, b) => (b.score - a.score) || String(a.id).localeCompare(String(b.id)));
  const modeLabel = session.mode === "ranked" ? "ranked" : "casual";
  return [
    `⚔️ **Duelo ${modeLabel} · ${deckLabel(session.deck)} · a ${session.maxScore} puntos**`,
    ...ordered.map(p => `▫️ ${playerLabel(session, p.id)}: **${p.score || 0}/${session.maxScore}** pts`)
  ];
}

function statusLines(session, timeLimit) {
  const curr = session.current;
  if (!curr) return [];
  const lines = [];
  if (session.suddenDeath && session.type === "duel") {
    lines.push(`💀 **MUERTE SÚBITA · Ronda ${session.sdRound}** · ⏱️ ${Math.round(timeLimit / 1000)}s`);
  }
  if (curr.resolved) {
    const correctNames = [...curr.correctIds].map(id => playerLabel(session, id));
    const wrongNames = [...curr.wrongIds].map(id => playerLabel(session, id));
    lines.push(correctNames.length > 0
      ? `✅ **Aciertos:** ${correctNames.join(", ")} (+1)`
      : "➖ **Nadie acertó**");
    if (wrongNames.length > 0) lines.push(`❌ **Fallos:** ${wrongNames.join(", ")}`);
    lines.push(`📖 **Respuesta:** ${quizBank.revealAnswers(curr.question)}`);
    const meaning = quizBank.questionMeaning(curr.question);
    if (meaning) lines.push(`💡 **Significado:** ${meaning}`);
    return lines;
  }
  if (session.phase === "grace") {
    const first = curr.firstCorrectId ? playerLabel(session, curr.firstCorrectId) : null;
    const others = [...curr.correctIds].filter(id => id !== curr.firstCorrectId).map(id => playerLabel(session, id));
    const wrongNames = [...curr.wrongIds].map(id => playerLabel(session, id));
    if (first) lines.push(`✅ **${first} acertó primero** — 2s de gracia para los demás.`);
    if (others.length > 0) lines.push(`✅ También acertó: ${others.join(", ")}.`);
    if (wrongNames.length > 0) lines.push(`❌ Falló: ${wrongNames.join(", ")}.`);
    return lines;
  }
  const wrongNames = [...(curr.wrongIds || [])].map(id => playerLabel(session, id));
  if (session.type === "solo" || session.type === "practice") {
    lines.push(`⏱️ Responde escribiendo la lectura en este canal (${Math.round(timeLimit / 1000)}s).`);
  } else {
    lines.push(`⏱️ Escriban la lectura en este canal (${Math.round(timeLimit / 1000)}s).`);
  }
  if (wrongNames.length > 0) lines.push(`❌ Falló: ${wrongNames.join(", ")}.`);
  return lines;
}

function buildQuestionContent(session, timeLimit) {
  return [...scoreboardLines(session), ...statusLines(session, timeLimit)].join("\n");
}

async function deleteMessageQuietly(message) {
  if (!message || typeof message.delete !== "function") return false;
  try {
    await message.delete();
    return true;
  } catch {
    return false;
  }
}


async function deleteAnswerMessage(session, message) {
  if (!message || typeof message.delete !== "function") return;
  try {
    await message.delete();
  } catch {
    if (!session.warnedDelete) {
      session.warnedDelete = true;
      await session.channel?.send?.({
        content: "⚠️ No tengo permiso para borrar las respuestas; dale **Gestionar mensajes** al bot para que el quiz no se vaya hacia arriba.",
        allowedMentions: { parse: [] }
      }).catch(() => {});
    }
  }
}

async function retireQuestionMessage(message) {
  if (!message) return;
  const deleted = await deleteMessageQuietly(message);
  if (!deleted) {
    await message.edit?.({ content: "⏭️", attachments: [], files: [] }).catch(() => {});
  }
}

async function updateQuestionContent(session) {
  const curr = session.current;
  if (!curr || !session.questionMessage) return;
  const timeLimit = curr.timeLimit || NORMAL_TIME_MS;
  await session.questionMessage.edit({
    content: buildQuestionContent(session, timeLimit)
  }).catch(() => {});
}

function playersForCard(session) {
  return [...session.players.values()].map(p => ({
    name: p.name,
    score: p.score || 0,
    accent: p.accent
  }));
}

async function revealQuestionCard(session, correct) {
  const curr = session.current;
  if (!curr || !session.questionMessage) return;
  const timeLimit = curr.timeLimit || NORMAL_TIME_MS;
  const oldPath = session.questionFile;
  let newPath = null;
  try {
    newPath = await generateQuestionCard({
      question: curr.question.question,
      answer: quizBank.revealAnswers(curr.question),
      result: correct ? "correct" : "wrong",
      deckLabel: deckLabel(session.deck),
      accent: accentForLevel(levelForDeck(session.deck)).accent,
      suddenDeath: session.suddenDeath && session.type === "duel",
      timeLimit,
      scoreLimit: session.maxScore,
      players: playersForCard(session)
    });
    const file = new AttachmentBuilder(newPath, { name: "respuesta.png" });
    await session.questionMessage.edit({
      content: buildQuestionContent(session, timeLimit),
      files: [file],
      attachments: []
    });
    session.questionFile = newPath;
    if (oldPath) cleanupQuestionCard(oldPath);
  } catch (err) {
    if (newPath) cleanupQuestionCard(newPath);
    console.error("[nativeQuiz] No pude mostrar la tarjeta de respuesta:", err?.message || err);
    await updateQuestionContent(session);
  }
}

function waitForReveal() {
  return new Promise(resolve => setTimeout(resolve, FEEDBACK_PAUSE_MS));
}

async function sendQuestion(session) {
  const question = quizBank.drawQuestion(session.deck, session.usedQuestionIds);
  if (!question) {
    await finishSessionError(session, "No hay preguntas disponibles para este deck.");
    return;
  }
  clearSessionTimers(session);
  session.current = {
    question,
    correctIds: new Set(),
    wrongIds: new Set(),
    answered: new Map(),
    firstCorrectAt: null,
    firstCorrectId: null,
    startedAt: null,
    resolved: false,
    timer: null,
    graceTimer: null
  };
  session.phase = "question";
  const timeLimit = session.suddenDeath && session.type === "duel"
    ? session.sdTimerMs
    : (session.timeLimitMs || NORMAL_TIME_MS);
  session.current.timeLimit = timeLimit;

  const oldMessage = session.questionMessage;
  const oldPath = session.questionFile;

  // 1) Generar la tarjeta nueva mientras todavía se ve la anterior (sin hueco visible).
  let newPath = null;
  try {
    newPath = await generateQuestionCard({
      question: question.question,
      deckLabel: deckLabel(session.deck),
      accent: accentForLevel(levelForDeck(session.deck)).accent,
      suddenDeath: session.suddenDeath && session.type === "duel",
      timeLimit,
      scoreLimit: session.maxScore,
      players: playersForCard(session)
    });
  } catch (err) {
    console.error("[nativeQuiz] No pude generar la imagen de la pregunta:", err?.message || err);
    if (newPath) cleanupQuestionCard(newPath);
    newPath = null;
  }

  if (!sessions.has(session.channelId)) {
    if (newPath) cleanupQuestionCard(newPath);
    return;
  }

  // 2) Retirar la anterior y esperar a que Discord confirme que ya no está antes de enviar la nueva.
  if (oldMessage) await retireQuestionMessage(oldMessage);
  if (oldPath) cleanupQuestionCard(oldPath);
  if (oldMessage && session.questionMessage === oldMessage) {
    session.questionMessage = null;
    session.questionFile = null;
  }

  if (!sessions.has(session.channelId)) {
    if (newPath) cleanupQuestionCard(newPath);
    return;
  }

  // 3) Mostrar la nueva pregunta (solo cuando la anterior ya desapareció).
  let sent = false;
  if (newPath) {
    try {
      const file = new AttachmentBuilder(newPath, { name: "pregunta.png" });
      const payload = {
        content: buildQuestionContent(session, timeLimit),
        files: [file],
        allowedMentions: { parse: [], users: [] }
      };
      session.questionMessage = await session.channel.send(payload);
      session.questionFile = newPath;
      sent = true;
    } catch (err) {
      console.error("[nativeQuiz] No pude enviar la pregunta con imagen:", err?.message || err);
      cleanupQuestionCard(newPath);
      newPath = null;
    }
  }

  if (!sent) {
    const payload = {
      content: `${buildQuestionContent(session, timeLimit)}

**${question.question}**`,
      allowedMentions: { parse: [], users: [] }
    };
    try {
      session.questionMessage = await session.channel.send(payload);
      session.questionFile = null;
      sent = true;
    } catch (err) {
      console.error("[nativeQuiz] No pude enviar la pregunta:", err?.message || err);
      await finishSessionError(session, "No pude enviar la pregunta del quiz.");
      return;
    }
  }

  if (session.phase !== "question") return;
  session.current.startedAt = Date.now();
  session.current.timer = setTimeout(() => {
    resolveQuestion(session, "timeout").catch(err => console.error("[nativeQuiz] timeout error:", err));
  }, timeLimit);
}

function scheduleNextQuestion(session, delayMs = NEXT_QUESTION_DELAY_MS) {
  if (!sessions.has(session.channelId)) return;
  clearSessionTimers(session);
  session.phase = "between";
  session.nextTimer = setTimeout(() => {
    if (!sessions.has(session.channelId)) return;
    sendQuestion(session).catch(err => console.error("[nativeQuiz] next question error:", err));
  }, delayMs);
}

function allActiveCorrect(session, curr) {
  if (session.suddenDeath && session.type === "duel") {
    const candidates = [...session.suddenDeathPlayers].filter(id => !curr.wrongIds.has(id));
    return candidates.length > 0 && candidates.every(id => curr.correctIds.has(id));
  }
  return [...session.players.keys()].every(id => curr.correctIds.has(id));
}

// Guarda las preguntas en las que cada jugador no puntuó (fallo escrito o sin respuesta).
function recordQuestionMistakes(session, curr) {
  if (!session.mistakes) session.mistakes = new Map();
  const q = curr.question || {};
  for (const player of session.players.values()) {
    const id = String(player.id);
    if (curr.correctIds.has(id)) continue;
    const kind = curr.wrongIds.has(id) ? "fallo" : "sin-respuesta";
    const item = {
      key: wordFails.wordFailKey(q.question, q.answers),
      word: q.question,
      reading: Array.isArray(q.answers) ? q.answers.join(" / ") : "",
      meaning: q.comment || "",
      kind
    };
    const list = session.mistakes.get(id) || [];
    list.push(item);
    session.mistakes.set(id, list);
  }
}

function sessionMistakeMode(session) {
  if (session.type === "duel") return "duel";
  if (session.type === "practice") return "practica";
  if (session.custom) return "libre";
  return "oficial";
}

// Registra el histórico de fallos y crea un reporte por jugador con fallos en esta partida.
// Devuelve Map<userId, token>.
async function saveSessionMistakes(session) {
  const tokens = new Map();
  const db = session.client?.db;
  if (!db) return tokens;
  const mode = sessionMistakeMode(session);
  for (const player of session.players.values()) {
    const id = String(player.id);
    const items = session.mistakes?.get?.(id) || [];
    if (items.length === 0) continue;
    try {
      const report = await wordFails.saveMistakeReport(db, {
        userId: id,
        guildId: session.guild?.id || session.channel?.guild?.id || null,
        channelId: session.channelId,
        mode,
        deck: session.deck,
        items,
        score: player.score || 0,
        maxScore: session.maxScore || 0
      });
      if (report?.token) tokens.set(id, report.token);
    } catch (err) {
      console.warn("[nativeQuiz] No pude guardar los fallos:", err?.message || err);
    }
  }
  return tokens;
}

async function resolveQuestion(session, reason = "timeout") {
  const curr = session.current;
  if (!curr || curr.resolved) return;
  if (!sessions.has(session.channelId)) return;
  curr.resolved = true;
  clearSessionTimers(session);
  session.phase = "resolving";

  for (const id of curr.correctIds) {
    const player = session.players.get(id);
    if (player) player.score = (player.score || 0) + 1;
  }
  recordQuestionMistakes(session, curr);
  let soloFailed = false;
  if (session.type === "solo" || session.type === "practice") {
    const player = [...session.players.values()][0];
    if (!curr.correctIds.has(player.id)) {
      player.wrong = (player.wrong || 0) + 1;
      if (session.maxMissed != null && player.wrong >= session.maxMissed) soloFailed = true;
    }
  }
  await revealQuestionCard(session, curr.correctIds.size > 0);

  if (session.type === "solo" || session.type === "practice") {
    const player = [...session.players.values()][0];
    if (player.score >= session.maxScore) {
      await waitForReveal();
      if (!sessions.has(session.channelId)) return;
      if (session.custom) await finishCustom(session, true);
      else if (session.type === "practice") await finishPractice(session);
      else await finishSolo(session, true);
      return;
    }
    if (soloFailed) {
      await waitForReveal();
      if (!sessions.has(session.channelId)) return;
      if (session.custom) await finishCustom(session, false);
      else if (session.type === "practice") await finishPractice(session);
      else await finishSolo(session, false);
      return;
    }
    scheduleNextQuestion(session, FEEDBACK_PAUSE_MS);
    return;
  }

  // ── Duelo ──────────────────────────────────────────────────────────────
  if (session.suddenDeath) {
    const candidates = new Set(session.suddenDeathPlayers);
    const correctInRound = [...curr.correctIds].filter(id => candidates.has(id));
    const wrongInRound = [...curr.wrongIds].filter(id => candidates.has(id));
    for (const id of wrongInRound) candidates.delete(id);

    if (correctInRound.length === 1) {
      await waitForReveal();
      if (!sessions.has(session.channelId)) return;
      await finishDuel(session, correctInRound[0]);
      return;
    }
    if (correctInRound.length > 1) {
      session.suddenDeathPlayers = new Set(correctInRound);
      session.sdTimerMs = Math.max(SUDDEN_MIN_MS, session.sdTimerMs - SUDDEN_STEP_MS);
      session.sdRound += 1;
      scheduleNextQuestion(session, FEEDBACK_PAUSE_MS);
      return;
    }

    if (candidates.size === 1) {
      await waitForReveal();
      if (!sessions.has(session.channelId)) return;
      await finishDuel(session, [...candidates][0]);
      return;
    }
    if (candidates.size === 0) {
      // Ambos fallaron a la vez: siguen los candidatos originales.
      session.suddenDeathPlayers = new Set(session.suddenDeathPlayers);
    } else {
      session.suddenDeathPlayers = candidates;
    }
    session.sdTimerMs = Math.max(SUDDEN_MIN_MS, session.sdTimerMs - SUDDEN_STEP_MS);
    session.sdRound += 1;
    scheduleNextQuestion(session, FEEDBACK_PAUSE_MS);
    return;
  }

  const maxScore = Math.max(...[...session.players.values()].map(p => p.score || 0));
  if (maxScore >= session.maxScore) {
    const top = [...session.players.values()].filter(p => (p.score || 0) === maxScore).map(p => p.id);
    if (top.length === 1) {
      await waitForReveal();
      if (!sessions.has(session.channelId)) return;
      await finishDuel(session, top[0]);
      return;
    }
    // Empate en la cima: muerte súbita entre los empatados.
    session.suddenDeath = true;
    session.sdRound = 1;
    session.sdTimerMs = SUDDEN_START_MS;
    session.suddenDeathPlayers = new Set(top);
    await session.channel.send({
      content: `💀 **¡Empate en ${maxScore} puntos!** Comienza la **MUERTE SÚBITA** entre ${top.map(id => playerLabel(session, id)).join(" y ")}.\nEl tiempo empieza en 8s y baja 1s por ronda; responder mal elimina.`,
      allowedMentions: { parse: [], users: [] }
    }).catch(() => {});
    scheduleNextQuestion(session, FEEDBACK_PAUSE_MS);
    return;
  }

  scheduleNextQuestion(session, FEEDBACK_PAUSE_MS);
}

export async function handleQuizAnswerMessage(message) {
  if (!message?.guild || message.author?.bot) return false;
  const session = getSession(message.channel?.id);
  if (!session) return false;
  const userId = String(message.author.id);
  const player = session.players.get(userId);
  if (!player) return false;
  if (session.phase !== "question" && session.phase !== "grace") {
    await deleteAnswerMessage(session, message);
    return false;
  }
  const curr = session.current;
  if (!curr || curr.resolved) {
    await deleteAnswerMessage(session, message);
    return false;
  }
  if (curr.correctIds.has(userId)) {
    await deleteAnswerMessage(session, message);
    return false;
  }
  if (session.suddenDeath && session.type === "duel" && curr.wrongIds.has(userId)) {
    await deleteAnswerMessage(session, message);
    return false;
  }

  const isCorrect = quizBank.isCorrectAnswer(curr.question, message.content);
  curr.answered.set(userId, { correct: isCorrect, at: Date.now() });
  await deleteAnswerMessage(session, message);

  if (isCorrect) {
    curr.correctIds.add(userId);
    curr.wrongIds.delete(userId);
    // Logros: preguntas correctas + velocidad (<= 3s desde que se mostró la pregunta).
    const elapsedMs = curr.startedAt ? Date.now() - curr.startedAt : null;
    const fast = elapsedMs != null && elapsedMs >= 0 && elapsedMs <= 3000;
    achievements.recordCorrectAnswer(session.client?.db, userId, { fast })
      .then(unlocked => {
        if (unlocked.length > 0) {
          return announceUnlocked({ client: session.client, guild: session.guild || session.channel?.guild || null, userId, unlocked });
        }
      })
      .catch(err => console.error("[logros] Error registrando respuesta:", err?.message || err));
    if (!curr.firstCorrectAt) {
      curr.firstCorrectAt = Date.now();
      curr.firstCorrectId = userId;
      if (curr.timer) clearTimeout(curr.timer);
      curr.timer = null;
      if (session.phase === "question") session.phase = "grace";
      if (curr.graceTimer) clearTimeout(curr.graceTimer);
      curr.graceTimer = setTimeout(() => {
        resolveQuestion(session, "grace").catch(err => console.error("[nativeQuiz] grace error:", err));
      }, GRACE_MS);
    }
    await updateQuestionContent(session);
  } else {
    curr.wrongIds.add(userId);
    if (session.suddenDeath && session.type === "duel") {
      const remaining = [...session.suddenDeathPlayers].filter(id => !curr.wrongIds.has(id));
      if (session.suddenDeathPlayers.size >= 2 && remaining.length <= 1) {
        await updateQuestionContent(session);
        await resolveQuestion(session, "sudden-wrong");
        return true;
      }
    }
    await updateQuestionContent(session);
  }

  if (allActiveCorrect(session, curr)) {
    await resolveQuestion(session, "all-correct");
  }
  return true;
}

export async function startDuelQuiz({ client, match, channel, guild = null }) {
  if (!match || !channel) return { ok: false, error: "missing" };
  const channelId = String(channel.id);
  if (sessions.has(channelId)) return { ok: false, error: "busy" };
  const players = duel.playerIdsOf(match);
  if (players.length < 2) return { ok: false, error: "players" };
  const profileGuild = guild || channel.guild || null;
  const profiles = new Map();
  await Promise.all(players.map(async id => {
    profiles.set(String(id), await resolvePlayerProfile(profileGuild, id));
  }));
  const session = {
    type: "duel",
    channelId,
    channel,
    guild: profileGuild,
    client,
    matchId: String(match.matchId),
    mode: match.mode,
    deck: match.deck,
    players: new Map(players.map(id => {
      const sid = String(id);
      const profile = profiles.get(sid) || { name: `Usuario ${sid.slice(-4)}`, accent: accentForLevel(0).accent };
      return [sid, { id: sid, score: 0, name: profile.name, accent: profile.accent }];
    })),
    order: players.map(String),
    maxScore: Math.max(1, Math.min(30, Number(match.scoreLimit) || QUIZ_SCORE_LIMIT)),
    phase: "starting",
    usedQuestionIds: new Set(),
    mistakes: new Map(),
    questionMessage: null,
    questionFile: null,
    current: null,
    nextTimer: null,
    suddenDeath: false,
    sdRound: 0,
    sdTimerMs: SUDDEN_START_MS,
    suddenDeathPlayers: new Set()
  };
  sessions.set(channelId, session);
  await sendQuestion(session);
  return { ok: true };
}

export async function startSoloQuiz({ client, userId, deckShortName, guild, channel, custom = null }) {
  if (!client || !guild || !channel) return { ok: false, error: "missing" };
  const channelId = String(channel.id);
  if (sessions.has(channelId)) return { ok: false, error: "busy" };
  const levelCfg = getLevelConfig(deckShortName);
  if (!levelCfg) return { ok: false, error: "deck" };
  if (!quizBank.loadDeck(deckShortName)) return { ok: false, error: "deck-data" };
  const isCustom = Boolean(custom && Number(custom.questions) > 0);
  const maxScore = isCustom
    ? Math.max(1, Math.min(50, Math.trunc(Number(custom.questions) || 10)))
    : SOLO_SCORE_LIMIT;
  const rawMissed = isCustom ? Number(custom.maxMissed) : NaN;
  const maxMissed = isCustom
    ? (Number.isFinite(rawMissed) && rawMissed > 0 ? Math.max(1, Math.min(50, Math.trunc(rawMissed))) : null)
    : expectedRules(levelCfg.level).maxMissedQuestions;
  const rawTimeMs = isCustom ? Number(custom.timeMs) : NaN;
  const timeLimitMs = isCustom && Number.isFinite(rawTimeMs) && rawTimeMs > 0
    ? Math.max(2000, Math.min(60000, Math.trunc(rawTimeMs)))
    : NORMAL_TIME_MS;
  const profile = await resolvePlayerProfile(guild, userId);
  const session = {
    type: "solo",
    channelId,
    channel,
    guild,
    client,
    userId: String(userId),
    deck: deckShortName,
    players: new Map([[String(userId), { id: String(userId), score: 0, wrong: 0, name: profile.name, accent: profile.accent }]]),
    order: [String(userId)],
    maxScore,
    maxMissed,
    custom: isCustom,
    timeLimitMs,
    phase: "starting",
    usedQuestionIds: new Set(),
    mistakes: new Map(),
    questionMessage: null,
    questionFile: null,
    current: null,
    nextTimer: null,
    suddenDeath: false,
    sdRound: 0,
    sdTimerMs: SUDDEN_START_MS,
    suddenDeathPlayers: new Set()
  };
  sessions.set(channelId, session);
  await sendQuestion(session);
  return { ok: true, custom: isCustom, target: maxScore, maxMissed, timeLimitMs };
}

export async function startPracticeQuiz({ client, userId, deckShortName, guild, channel, questions = 10 }) {
  if (!client || !guild || !channel) return { ok: false, error: "missing" };
  const channelId = String(channel.id);
  if (sessions.has(channelId)) return { ok: false, error: "busy" };
  const levelCfg = getLevelConfig(deckShortName);
  if (!levelCfg) return { ok: false, error: "deck" };
  if (!quizBank.loadDeck(deckShortName)) return { ok: false, error: "deck-data" };
  const profile = await resolvePlayerProfile(guild, userId);
  const target = Math.max(1, Math.min(50, Math.trunc(Number(questions) || 10)));
  const session = {
    type: "practice",
    channelId,
    channel,
    guild,
    client,
    userId: String(userId),
    deck: deckShortName,
    players: new Map([[String(userId), { id: String(userId), score: 0, wrong: 0, name: profile.name, accent: profile.accent }]]),
    order: [String(userId)],
    maxScore: target,
    maxMissed: null,
    phase: "starting",
    usedQuestionIds: new Set(),
    mistakes: new Map(),
    questionMessage: null,
    questionFile: null,
    current: null,
    nextTimer: null,
    suddenDeath: false,
    sdRound: 0,
    sdTimerMs: SUDDEN_START_MS,
    suddenDeathPlayers: new Set()
  };
  sessions.set(channelId, session);
  await sendQuestion(session);
  return { ok: true, target };
}

async function finishPractice(session) {
  clearSessionTimers(session);
  sessions.delete(session.channelId);
  await retireQuestionMessage(session.questionMessage);
  session.questionMessage = null;
  if (session.questionFile) cleanupQuestionCard(session.questionFile);
  session.questionFile = null;
  const player = [...session.players.values()][0];
  const total = (player.score || 0) + (player.wrong || 0);
  const accuracy = total > 0 ? Math.round((player.score / total) * 100) : 0;
  const tokens = await saveSessionMistakes(session);
  const reportToken = tokens.get(String(player.id)) || null;
  const payload = {
    content: `🎯 **Práctica terminada** — ${playerLabel(session, player.id)} · ${deckLabel(session.deck)}
` +
      `✅ Aciertos: **${player.score}** · ❌ Fallos: **${player.wrong || 0}** · Precisión: **${accuracy}%**`,
    allowedMentions: { parse: [] }
  };
  if (reportToken) payload.components = [wordFails.buildMistakesButton(reportToken)];
  await session.channel?.send?.(payload).catch(() => {});
}

async function finishCustom(session, passed) {
  clearSessionTimers(session);
  sessions.delete(session.channelId);
  await retireQuestionMessage(session.questionMessage);
  session.questionMessage = null;
  if (session.questionFile) cleanupQuestionCard(session.questionFile);
  session.questionFile = null;
  const player = [...session.players.values()][0];
  const total = (player.score || 0) + (player.wrong || 0);
  const accuracy = total > 0 ? Math.round((player.score / total) * 100) : 0;
  const status = passed ? "✅ Completado" : "❌ Límite de fallos alcanzado";
  const tokens = await saveSessionMistakes(session);
  const reportToken = tokens.get(String(player.id)) || null;
  const payload = {
    content: `🧪 **Quiz libre terminado** — ${playerLabel(session, player.id)} · ${deckLabel(session.deck)}
` +
      `${status} · Aciertos: **${player.score}/${session.maxScore}** · Fallos: **${player.wrong || 0}** · Precisión: **${accuracy}%**
No cuenta para rol ni promesa.`,
    allowedMentions: { parse: [] }
  };
  if (reportToken) payload.components = [wordFails.buildMistakesButton(reportToken)];
  await session.channel?.send?.(payload).catch(() => {});
}

async function finishDuel(session, winnerId) {
  clearSessionTimers(session);
  sessions.delete(session.channelId);
  await retireQuestionMessage(session.questionMessage);
  session.questionMessage = null;
  if (session.questionFile) cleanupQuestionCard(session.questionFile);
  session.questionFile = null;
  const scores = {};
  for (const [id, player] of session.players.entries()) scores[id] = player.score || 0;
  try {
    const result = await duel.finishNativeDuel(session.client?.db, {
      matchId: session.matchId,
      scores,
      winnerOverride: winnerId,
      now: new Date()
    });
    if (result?.resolved) {
      const guild = session.guild || session.channel?.guild || null;
      const mistakeTokens = await saveSessionMistakes(session);
      await announceDuelResult({
        channel: session.channel,
        result,
        guild,
        client: session.client,
        mistakeTokens
      });
      const unlockedByPlayer = await achievements.recordDuelResult(session.client?.db, result).catch(err => {
        console.error("[logros] Error registrando duelo:", err?.message || err);
        return {};
      });
      for (const [uid, unlocked] of Object.entries(unlockedByPlayer || {})) {
        if (Array.isArray(unlocked) && unlocked.length > 0) {
          await announceUnlocked({ client: session.client, guild, userId: uid, unlocked }).catch(() => {});
        }
      }
    } else if (!result?.resolved) {
      await session.channel.send({
        content: "⚠️ El duelo terminó pero no pude guardar el resultado (quizá ya se había cancelado o expiró).",
        allowedMentions: { parse: [] }
      }).catch(() => {});
    }
  } catch (err) {
    console.error("[nativeQuiz] Error finalizando duelo:", err?.message || err);
    await session.channel.send({
      content: "❌ Ocurrió un error al guardar el resultado del duelo.",
      allowedMentions: { parse: [] }
    }).catch(() => {});
  }
}

async function finishSolo(session, passed) {
  clearSessionTimers(session);
  sessions.delete(session.channelId);
  await retireQuestionMessage(session.questionMessage);
  session.questionMessage = null;
  if (session.questionFile) cleanupQuestionCard(session.questionFile);
  session.questionFile = null;
  const player = [...session.players.values()][0];
  const tokens = await saveSessionMistakes(session);
  const reportToken = tokens.get(String(player.id)) || null;
  if (passed) {
    await awardSoloQuizPass({
      client: session.client,
      guild: session.guild,
      channel: session.channel,
      userId: session.userId,
      deckShortName: session.deck,
      score: player.score,
      reportToken
    }).catch(err => console.error("[nativeQuiz] Error otorgando quiz:", err?.message || err));
  } else {
    await sendSoloQuizFail({
      guild: session.guild,
      channel: session.channel,
      userId: session.userId,
      deckShortName: session.deck,
      score: player.score,
      wrong: player.wrong,
      reportToken
    }).catch(err => console.error("[nativeQuiz] Error anunciando fallo:", err?.message || err));
  }
}

async function finishSessionError(session, text) {
  clearSessionTimers(session);
  sessions.delete(session.channelId);
  await retireQuestionMessage(session.questionMessage);
  session.questionMessage = null;
  if (session.questionFile) cleanupQuestionCard(session.questionFile);
  session.questionFile = null;
  await session.channel?.send?.({ content: `⚠️ ${text}`, allowedMentions: { parse: [] } }).catch(() => {});
}

// Cancelar un quiz individual (oficial o libre) se anuncia como resultado fallido/cancelado:
// tarjeta de "QUIZ CANCELADO" con lo que llevaba (en oficial) o resumen (en libre), errores
// registrados en el histórico y botón de Fallos al DM si hubo fallos.
async function finishSoloCancelled(session) {
  clearSessionTimers(session);
  sessions.delete(session.channelId);
  await retireQuestionMessage(session.questionMessage);
  session.questionMessage = null;
  if (session.questionFile) cleanupQuestionCard(session.questionFile);
  session.questionFile = null;
  const player = [...session.players.values()][0];
  if (!player) return;
  const tokens = await saveSessionMistakes(session);
  const reportToken = tokens.get(String(player.id)) || null;
  if (session.custom) {
    const total = (player.score || 0) + (player.wrong || 0);
    const accuracy = total > 0 ? Math.round((player.score / total) * 100) : 0;
    const payload = {
      content: `🛑 **Quiz libre cancelado** — ${playerLabel(session, player.id)} · ${deckLabel(session.deck)}
` +
        `Aciertos: **${player.score || 0}/${session.maxScore}** · Fallos: **${player.wrong || 0}** · Precisión: **${accuracy}%**
No cuenta para rol ni promesa.`,
      allowedMentions: { parse: [] }
    };
    if (reportToken) payload.components = [wordFails.buildMistakesButton(reportToken)];
    await session.channel?.send?.(payload).catch(() => {});
    return;
  }
  await sendSoloQuizFail({
    guild: session.guild,
    channel: session.channel,
    userId: session.userId,
    deckShortName: session.deck,
    score: player.score || 0,
    wrong: player.wrong || 0,
    reportToken,
    cancelled: true
  }).catch(err => console.error("[nativeQuiz] Error anunciando cancelación:", err?.message || err));
}

async function stopSession(session, reason = "cancelado") {
  if (!session) return false;
  if (session.type === "solo") {
    await finishSoloCancelled(session);
    return true;
  }
  clearSessionTimers(session);
  sessions.delete(session.channelId);
  if (session.questionFile) cleanupQuestionCard(session.questionFile);
  session.questionFile = null;
  const message = session.questionMessage;
  if (message) {
    const label = session.type === "duel" ? "Duelo" : session.type === "practice" ? "Práctica" : "Quiz";
    await message.edit({
      content: `🛑 **${label} ${reason}.**`,
      attachments: [],
      files: []
    }).catch(() => {});
  }
  return true;
}

export async function stopByChannel(channelId, reason = "cancelado") {
  return stopSession(getSession(channelId), reason);
}

export async function stopByMatch(matchId, reason = "cancelado") {
  return stopSession(getSessionByMatch(matchId), reason);
}

export async function stopSoloByUser(userId, reason = "cancelado") {
  for (const session of [...sessions.values()]) {
    if (session.type === "solo" && session.userId === String(userId)) {
      return stopSession(session, reason);
    }
  }
  return false;
}

export async function stopPracticeByUser(userId, reason = "cancelado") {
  for (const session of [...sessions.values()]) {
    if (session.type === "practice" && session.userId === String(userId)) {
      return stopSession(session, reason);
    }
  }
  return false;
}

export default {
  QUIZ_SCORE_LIMIT,
  SOLO_SCORE_LIMIT,
  NORMAL_TIME_MS,
  GRACE_MS,
  SUDDEN_START_MS,
  SUDDEN_MIN_MS,
  SUDDEN_STEP_MS,
  getSession,
  getSessionByMatch,
  resetNativeQuizSessions,
  handleQuizAnswerMessage,
  startDuelQuiz,
  startSoloQuiz,
  startPracticeQuiz,
  stopByChannel,
  stopByMatch,
  stopSoloByUser,
  stopPracticeByUser
};
