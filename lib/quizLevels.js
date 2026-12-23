// Niveles del quiz de Kotoba y validación de reportes.
// Compartido por events/quizHandler.js (quizzes normales) y lib/duel.js (duelos ranked/casual).
import config from "../lib/config.js";

export const KOTOBA_BOT_ID = "251239170058616833";

export const QUIZ_RULES = Object.freeze({
  participants: 1,
  scoreLimit: 50,
  noDelay: true,
  maxMissedQuestions: 5,
  hardcore: true,
  answerTimeLimit: 10,
  effect: "antiocr"
});

export const LEVEL_CONFIG = Object.freeze({
  btv1: { level: 1, roleId: "1380328037840715797", label: "ハニー" },
  btv2: { level: 2, roleId: "1499959078137499648", label: "グリーンハニー" },
  btv3: { level: 3, roleId: "1499962514216321024", label: "ブルーハニー" },
  btv4: { level: 4, roleId: "1499962921235517530", label: "レッドハニー" },
  btv5: { level: 5, roleId: "1499963073459392532", label: "ブラックハニー" },
  btv6: { level: 6, roleId: "1499963271808155821", label: "凶悪ハニー" },
  btv7: { level: 7, roleId: "1499963432835874888", label: "スーパーハニー" },
  btv8: { level: 8, roleId: "1499963600104587344", label: "ゴールデンハニー" },
  btv9: { level: 9, roleId: "1499963714181267557", label: "ハニーキング" }
});

export function getLevelConfig(deckShortName) {
  return LEVEL_CONFIG[deckShortName] || null;
}

export function expectedRules(level) {
  return {
    scoreLimit: level === 1 ? 25 : QUIZ_RULES.scoreLimit,
    maxMissedQuestions: level === 1 ? 5 : level <= 6 ? 10 : QUIZ_RULES.maxMissedQuestions
  };
}

export function buildKotobaCommand(deckShortName) {
  const cfg = getLevelConfig(deckShortName) || LEVEL_CONFIG.btv1;
  const { scoreLimit, maxMissedQuestions } = expectedRules(cfg.level);
  return `k!quiz ${Object.keys(LEVEL_CONFIG).find(k => LEVEL_CONFIG[k] === cfg)} ${scoreLimit} hardcore nd atl=10 mmq=${maxMissedQuestions} effect=antiocr`;
}

// En duelos no usamos hardcore (un fallo no debe eliminar al jugador) ni nd/nodelay
// (no queremos que gane solo quien responde más rápido).
export function expectedDuelRules(level) {
  // En duelos siempre son 25 puntos, sin importar el nivel del deck.
  const { maxMissedQuestions } = expectedRules(level);
  return { scoreLimit: 25, maxMissedQuestions };
}

export function buildDuelKotobaCommand(deckShortName) {
  const cfg = getLevelConfig(deckShortName) || LEVEL_CONFIG.btv1;
  const { scoreLimit, maxMissedQuestions } = expectedDuelRules(cfg.level);
  return `k!quiz ${Object.keys(LEVEL_CONFIG).find(k => LEVEL_CONFIG[k] === cfg)} ${scoreLimit} atl=10 mmq=${maxMissedQuestions} effect=antiocr`;
}

function scoreMap(data) {
  const map = new Map();
  for (const entry of data?.scores || []) {
    if (entry?.user != null) map.set(String(entry.user), Number(entry.score) || 0);
  }
  return map;
}

// Validación de un quiz individual (comportamiento previo de quizHandler).
export function validateSoloQuiz(data, level) {
  const { scoreLimit, maxMissedQuestions } = expectedRules(level);
  const settings = data?.settings || {};
  const inline = settings.inlineSettings || {};
  const participant = data?.participants?.[0];
  const score = participant ? (scoreMap(data).get(String(participant._id)) ?? 0) : 0;
  const checks = [
    data?.participants?.length === QUIZ_RULES.participants,
    (settings.scoreLimit ?? inline.scoreLimit) === scoreLimit,
    score >= scoreLimit,
    (settings.effect ?? inline.effect) === QUIZ_RULES.effect,
    (settings.maxMissedQuestions ?? inline.maxMissedQuestions) === maxMissedQuestions
  ];
  return { ok: checks.every(Boolean), score, expectedScoreLimit: scoreLimit, checks };
}

// Validación estricta para duelos (2 a 4 jugadores): mismas reglas duras, sin exigir nodelay y 10s máximo.
export function validateDuelQuiz(data, level, expectedParticipants = 2) {
  const settings = data?.settings || {};
  const { scoreLimit, maxMissedQuestions } = expectedDuelRules(level);
  const inline = settings.inlineSettings || {};
  const maxPlayers = config.DUEL?.maxPlayers || 4;
  const expected = Math.max(2, Math.min(maxPlayers, Math.trunc(Number(expectedParticipants)) || 2));
  const participantCount = data?.participants?.length ?? 0;
  const checks = [
    participantCount === expected,
    new Set((data?.participants || []).map(p => p?.discordUser?.id).filter(Boolean)).size === expected,
    (settings.scoreLimit ?? inline.scoreLimit) === scoreLimit,
    (settings.effect ?? inline.effect) === QUIZ_RULES.effect,
    (settings.maxMissedQuestions ?? inline.maxMissedQuestions) === maxMissedQuestions,
    settings.isConquest === false,
    (settings.answerTimeLimitInMs ?? (inline.answerTimeLimit != null ? inline.answerTimeLimit * 1000 : null)) <= 10000,
    (settings.answerTimeLimitInMs ?? (inline.answerTimeLimit != null ? inline.answerTimeLimit * 1000 : null)) > 0
  ];
  return {
    ok: checks.every(Boolean),
    expectedScoreLimit: scoreLimit,
    expectedMaxMissedQuestions: maxMissedQuestions,
    scores: scoreMap(data)
  };
}
