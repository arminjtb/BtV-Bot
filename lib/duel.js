// Duelos de Kotoba (2 a 4 jugadores) con Elo.
// Colecciones (misma colección btv):
//   _id: "duel-match:<id>", kind: "duelMatch"
//   _id: "duel-elo:<discordId>", kind: "duelElo"
import crypto from "crypto";
import config from "./config.js";
import { getLevelConfig, validateDuelQuiz, buildDuelKotobaCommand } from "./quizLevels.js";

export const DUEL_MATCH_KIND = "duelMatch";
export const DUEL_ELO_KIND = "duelElo";
export const DUEL_MATCH_PREFIX = "duel-match:";
export const DUEL_ELO_PREFIX = "duel-elo:";
export const MATCH_MODES = Object.freeze(["ranked", "casual"]);
export const MAX_DUEL_PLAYERS = config.DUEL.maxPlayers;

export function matchDocId(id) {
  return `${DUEL_MATCH_PREFIX}${id}`;
}

export function eloDocId(discordId) {
  return `${DUEL_ELO_PREFIX}${discordId}`;
}

export function opponentIdsOf(match) {
  if (Array.isArray(match?.opponentIds) && match.opponentIds.length > 0) {
    return match.opponentIds.map(String);
  }
  if (match?.opponentId) return [String(match.opponentId)];
  return [];
}

export function playerIdsOf(match) {
  if (Array.isArray(match?.playerIds) && match.playerIds.length > 0) {
    return match.playerIds.map(String);
  }
  return [match?.challengerId, ...opponentIdsOf(match)].filter(Boolean).map(String);
}

export function defaultElo(discordId, baseRating = config.DUEL.baseRating) {
  return {
    _id: eloDocId(String(discordId)),
    kind: DUEL_ELO_KIND,
    discordId: String(discordId),
    rating: baseRating,
    peak: baseRating,
    games: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    streak: 0,
    bestStreak: 0,
    lastMatchAt: null,
    createdAt: null,
    updatedAt: null
  };
}

export async function getElo(db, discordId) {
  if (!db || !discordId) return defaultElo(discordId);
  const doc = await db.findOne({ _id: eloDocId(String(discordId)), kind: DUEL_ELO_KIND });
  return doc ? { ...defaultElo(discordId), ...doc } : defaultElo(discordId);
}

export function expectedScore(ratingA, ratingB) {
  return 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
}

export function kFactorFor(games) {
  return Number(games) < config.DUEL.placementGames ? config.DUEL.kPlacement : config.DUEL.k;
}

// outcomeA: 1 = gana A, 0.5 = empate, 0 = gana B.
export function computeElo({ ratingA, ratingB, gamesA = 0, gamesB = 0, outcomeA }) {
  const expectedA = expectedScore(ratingA, ratingB);
  const expectedB = 1 - expectedA;
  const kA = kFactorFor(gamesA);
  const kB = kFactorFor(gamesB);
  const outcomeB = 1 - outcomeA;
  const deltaA = Math.round(kA * (outcomeA - expectedA));
  const deltaB = Math.round(kB * (outcomeB - expectedB));
  return {
    deltaA,
    deltaB,
    newRatingA: Math.max(100, ratingA + deltaA),
    newRatingB: Math.max(100, ratingB + deltaB),
    expectedA,
    expectedB,
    kA,
    kB
  };
}

function pairScore(id, ids, scores) {
  const total = ids.length - 1;
  if (total <= 0) return 0.5;
  let sum = 0;
  const mine = scores.get(id) ?? 0;
  for (const other of ids) {
    if (other === id) continue;
    const theirs = scores.get(other) ?? 0;
    sum += mine > theirs ? 1 : mine < theirs ? 0 : 0.5;
  }
  return sum / total;
}

function outcomeFromScore(score) {
  if (score >= 1) return 1;
  if (score <= 0) return 0;
  return 0.5;
}

// Elo para 2-4 jugadores (estilo ranking multijugador):
//   S_i = promedio de resultados contra cada rival (1 victoria, 0.5 empate, 0 derrota)
//   E_i = promedio de probabilidad esperada contra cada rival
//   Δ_i = round(K_i * (S_i - E_i))
// Con 2 jugadores coincide exactamente con computeElo.
export function computeMultiElo({ players }) {
  const ids = players.map(p => String(p.id));
  const scores = new Map(players.map(p => [String(p.id), Number(p.score) || 0]));
  const out = {};
  for (const player of players) {
    const id = String(player.id);
    const s = pairScore(id, ids, scores);
    let expected = 0;
    for (const other of players) {
      if (String(other.id) === id) continue;
      expected += expectedScore(Number(player.rating), Number(other.rating)) / (players.length - 1);
    }
    const k = kFactorFor(player.games);
    const delta = Math.round(k * (s - expected));
    out[id] = {
      delta,
      newRating: Math.max(100, Number(player.rating) + delta),
      expected,
      score: s,
      outcome: outcomeFromScore(s),
      k
    };
  }
  return out;
}

function nextEloDoc(current, { rating, outcome, now }) {
  const games = (Number(current.games) || 0) + 1;
  const wins = (Number(current.wins) || 0) + (outcome === 1 ? 1 : 0);
  const draws = (Number(current.draws) || 0) + (outcome === 0.5 ? 1 : 0);
  const losses = (Number(current.losses) || 0) + (outcome === 0 ? 1 : 0);
  let streak = Number(current.streak) || 0;
  if (outcome === 1) streak = streak > 0 ? streak + 1 : 1;
  else if (outcome === 0) streak = streak < 0 ? streak - 1 : -1;
  // Empate: la racha se congela.
  return {
    rating,
    peak: Math.max(Number(current.peak) || config.DUEL.baseRating, rating),
    games,
    wins,
    losses,
    draws,
    streak,
    bestStreak: Math.max(Number(current.bestStreak) || 0, streak),
    lastMatchAt: now,
    updatedAt: now
  };
}

export async function createMatch(db, { challengerId, opponentId, opponentIds, guildId, channelId, deck = "btv1", mode = "ranked", scoreLimit = null, now = new Date(), ttlMs = config.DUEL.ttlMs }) {
  const a = String(challengerId);
  const rawOpponents = [
    ...(Array.isArray(opponentIds) ? opponentIds : []),
    ...(opponentId ? [opponentId] : [])
  ].map(String).filter(Boolean);
  const opponents = [...new Set(rawOpponents)];
  if (opponents.length === 0) return { ok: false, error: "opponents" };
  if (opponents.includes(a)) return { ok: false, error: "self" };
  if (opponents.length + 1 > MAX_DUEL_PLAYERS) return { ok: false, error: "too-many" };
  if (!MATCH_MODES.includes(mode)) return { ok: false, error: "mode" };
  if (!getLevelConfig(deck)) return { ok: false, error: "deck" };

  const playerIds = [a, ...opponents].sort();
  await expireStaleMatches(db, now);
  const existing = await db.findOne({
    kind: DUEL_MATCH_KIND,
    status: { $in: ["pending", "ready"] },
    playerIds: { $in: playerIds },
    guildId: String(guildId),
    expiresAt: { $gt: now }
  });
  if (existing) return { ok: false, error: "busy", existing };

  const id = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
  const doc = {
    _id: matchDocId(id),
    kind: DUEL_MATCH_KIND,
    matchId: id,
    mode,
    deck,
    scoreLimit: mode === "casual"
      ? Math.max(1, Math.min(30, Math.trunc(Number(scoreLimit) || 20)))
      : 20,
    guildId: String(guildId),
    channelId: String(channelId),
    challengerId: a,
    opponentId: opponents[0],
    opponentIds: opponents,
    acceptedIds: [],
    playerIds,
    status: "pending",
    createdAt: now,
    expiresAt: new Date(now.getTime() + ttlMs),
    acceptedAt: null,
    finishedAt: null,
    result: null
  };
  await db.insertOne(doc);
  return { ok: true, match: doc };
}

export async function getMatch(db, matchId) {
  if (!db || !matchId) return null;
  return db.findOne({ _id: matchDocId(matchId), kind: DUEL_MATCH_KIND });
}

export async function expireStaleMatches(db, now = new Date()) {
  if (!db || typeof db.updateMany !== "function") return 0;
  const result = await db.updateMany(
    { kind: DUEL_MATCH_KIND, status: { $in: ["pending", "ready"] }, expiresAt: { $lte: now } },
    { $set: { status: "expired", finishedAt: now } }
  );
  return result?.modifiedCount || 0;
}

// Cada retado debe aceptar. El duelo pasa a "ready" cuando ya aceptaron todos.
export async function acceptMatch(db, matchId, userId, now = new Date()) {
  if (typeof db.findOneAndUpdate !== "function") return null;
  const uid = String(userId);
  let match = await db.findOneAndUpdate(
    {
      _id: matchDocId(matchId),
      kind: DUEL_MATCH_KIND,
      status: "pending",
      opponentIds: uid,
      expiresAt: { $gt: now }
    },
    { $addToSet: { acceptedIds: uid }, $set: { updatedAt: now } },
    { returnDocument: "after" }
  );
  if (!match) return null;

  const accepted = new Set([String(match.challengerId), ...(match.acceptedIds || []).map(String)]);
  const pending = opponentIdsOf(match).filter(id => !accepted.has(id));
  if (pending.length > 0) return match;

  const ready = await db.findOneAndUpdate(
    { _id: matchDocId(matchId), kind: DUEL_MATCH_KIND, status: "pending" },
    { $set: { status: "ready", acceptedAt: now, readyAt: now, updatedAt: now } },
    { returnDocument: "after" }
  );
  return ready || await getMatch(db, matchId);
}

export async function cancelMatch(db, matchId, userId, now = new Date()) {
  if (typeof db.findOneAndUpdate !== "function") return null;
  return db.findOneAndUpdate(
    {
      _id: matchDocId(matchId),
      kind: DUEL_MATCH_KIND,
      status: { $in: ["pending", "ready"] },
      playerIds: String(userId)
    },
    { $set: { status: "cancelled", finishedAt: now, cancelledBy: String(userId), updatedAt: now } },
    { returnDocument: "after" }
  );
}

function displayTarget(userId) {
  return String(userId) === String(config.UMARU.ownerId) ? "お兄ちゃん" : `<@${userId}>`;
}

function displayList(ids) {
  const items = ids.map(displayTarget);
  if (items.length <= 1) return items[0] || "";
  if (items.length === 2) return `${items[0]} y ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

export function buildDuelInstructions(match) {
  const ranked = match.mode === "ranked";
  const players = playerIdsOf(match);
  const target = Number(match.scoreLimit) || 20;
  return {
    command: null,
    text:
      `El **quiz nativo de Umaru** comenzará automáticamente en este canal.\n` +
      `Solo deben responder ${displayList(players)} escribiendo la lectura de la palabra (hiragana, katakana o romaji). ` +
      (ranked
        ? `Modo **ranked**: 20 puntos, 8s por pregunta, 2s de gracia tras la primera respuesta correcta y muerte súbita si hay empate.`
        : `Modo **casual**: ${target} puntos para ganar; no afecta al Elo.`)
  };
}

export async function findOpenMatchForPlayers(db, { guildId, channelId, playerIds, now = new Date() }) {
  const ids = playerIds.map(String).sort();
  return db.findOne({
    kind: DUEL_MATCH_KIND,
    status: "ready",
    guildId: String(guildId),
    channelId: String(channelId),
    playerIds: ids,
    expiresAt: { $gt: now }
  });
}

function participantScoreMap(data) {
  const scoreByParticipant = new Map();
  for (const entry of data?.scores || []) {
    if (entry?.user != null) scoreByParticipant.set(String(entry.user), Number(entry.score) || 0);
  }
  const result = new Map();
  for (const participant of data?.participants || []) {
    const discordId = participant?.discordUser?.id;
    if (!discordId) continue;
    result.set(String(discordId), scoreByParticipant.get(String(participant._id)) ?? 0);
  }
  return result;
}

function rankInfoFromOrdered(docs, discordId) {
  const id = String(discordId);
  const index = docs.findIndex(doc => String(doc.discordId) === id);
  return { rank: index >= 0 ? index + 1 : null, total: docs.length };
}

// Procesa un reporte de Kotoba con 2 a 4 participantes.
// Devuelve { handled: false } si no es un duelo registrado.
export async function resolveQuizReport(db, { data, deckShortName, guildId, channelId, reportUrl = null, now = new Date() }) {
  const participants = data?.participants || [];
  if (participants.length < 2 || participants.length > MAX_DUEL_PLAYERS) return { handled: false };
  const playerIds = participants.map(p => String(p?.discordUser?.id || "")).filter(Boolean);
  if (playerIds.length !== participants.length) return { handled: false };
  if (new Set(playerIds).size !== playerIds.length) return { handled: false };
  if (!guildId || !channelId) return { handled: false };

  const sortedIds = [...playerIds].sort();
  const open = await findOpenMatchForPlayers(db, { guildId, channelId, playerIds: sortedIds, now });
  if (!open) return { handled: false };

  const levelCfg = getLevelConfig(deckShortName);
  const validation = levelCfg ? validateDuelQuiz(data, levelCfg.level, sortedIds.length) : { ok: false };
  if (!levelCfg || deckShortName !== open.deck || !validation.ok) {
    if (typeof db.findOneAndUpdate === "function") {
      await db.findOneAndUpdate(
        { _id: open._id, status: "ready" },
        { $set: { status: "invalid", finishedAt: now, invalidReason: !levelCfg ? "deck" : deckShortName !== open.deck ? "deck-mismatch" : "rules" } },
        { returnDocument: "after" }
      );
    }
    return { handled: true, invalid: true, reason: !levelCfg ? "deck" : deckShortName !== open.deck ? "deck-mismatch" : "rules", match: open };
  }

  const claimed = typeof db.findOneAndUpdate === "function"
    ? await db.findOneAndUpdate(
        { _id: open._id, kind: DUEL_MATCH_KIND, status: "ready" },
        { $set: { status: "resolving", updatedAt: now } },
        { returnDocument: "after" }
      )
    : open;
  if (!claimed) return { handled: true, resolved: false, reason: "already-resolved", match: open };

  const scoreMap = participantScoreMap(data);
  const scores = {};
  for (const id of sortedIds) scores[id] = scoreMap.get(id) ?? 0;

  const placements = {};
  for (const id of sortedIds) {
    placements[id] = 1 + sortedIds.filter(other => scores[other] > scores[id]).length;
  }
  const ranking = [...sortedIds].sort((a, b) => (scores[b] - scores[a]) || a.localeCompare(b));
  const topScore = Math.max(...sortedIds.map(id => scores[id]));
  const bottomScore = Math.min(...sortedIds.map(id => scores[id]));
  const winners = sortedIds.filter(id => scores[id] === topScore);
  const losers = sortedIds.filter(id => scores[id] === bottomScore);
  const draw = winners.length > 1;
  const winnerId = winners.length === 1 ? winners[0] : null;
  const loserId = bottomScore < topScore && losers.length === 1 ? losers[0] : null;

  const outcomes = {};
  let elo = null;
  if (open.mode === "ranked") {
    const docs = {};
    for (const id of sortedIds) docs[id] = await getElo(db, id);
    const rankingBefore = await getRanking(db, 100000);
    const computed = computeMultiElo({
      players: sortedIds.map(id => ({
        id,
        rating: Number(docs[id].rating),
        games: Number(docs[id].games) || 0,
        score: scores[id]
      }))
    });
    elo = { upset: null };
    for (const id of sortedIds) {
      const before = Number(docs[id].rating);
      const result = computed[id];
      outcomes[id] = result.outcome;
      const next = nextEloDoc(docs[id], { rating: result.newRating, outcome: result.outcome, now });
      await db.updateOne(
        { _id: docs[id]._id },
        {
          $set: { ...next, kind: DUEL_ELO_KIND, discordId: docs[id].discordId },
          $setOnInsert: { createdAt: now }
        },
        { upsert: true }
      );
      elo[id] = {
        before,
        after: result.newRating,
        delta: result.newRating - before,
        streak: next.streak,
        expected: result.expected,
        score: result.score
      };
    }
    const rankingAfter = await getRanking(db, 100000);
    for (const id of sortedIds) {
      const beforeRank = rankInfoFromOrdered(rankingBefore, id);
      const afterRank = rankInfoFromOrdered(rankingAfter, id);
      const rankDelta = beforeRank.rank != null && afterRank.rank != null
        ? beforeRank.rank - afterRank.rank
        : null;
      elo[id] = {
        ...elo[id],
        rankBefore: beforeRank.rank,
        rankAfter: afterRank.rank,
        totalBefore: beforeRank.total,
        totalAfter: afterRank.total,
        rankDelta
      };
    }
    if (winnerId) {
      const winnerBefore = elo[winnerId].before;
      const hadStrongerOpponent = sortedIds.some(id => id !== winnerId && elo[id].before >= winnerBefore + 100);
      elo.upset = hadStrongerOpponent ? winnerId : null;
    }
  } else {
    for (const id of sortedIds) {
      outcomes[id] = outcomeFromScore(pairScore(id, sortedIds, new Map(Object.entries(scores))));
    }
  }

  const result = {
    draw,
    winnerId,
    loserId,
    scores,
    outcomes,
    placements,
    ranking,
    elo,
    reportUrl,
    finishedAt: now
  };
  const completed = typeof db.findOneAndUpdate === "function"
    ? await db.findOneAndUpdate(
        { _id: open._id, status: "resolving" },
        { $set: { status: "completed", result, finishedAt: now, updatedAt: now } },
        { returnDocument: "after" }
      )
    : { ...open, status: "completed", result };

  return {
    handled: true,
    resolved: true,
    invalid: false,
    match: completed || { ...open, result },
    matchId: open.matchId,
    mode: open.mode,
    deck: open.deck,
    players: sortedIds,
    scores,
    outcomes,
    placements,
    ranking,
    draw,
    winnerId,
    loserId,
    elo,
    reportUrl
  };
}

// Finaliza un duelo nativo con los puntajes obtenidos por el quiz propio del bot.
export async function finishNativeDuel(db, { matchId, scores: rawScores, winnerOverride = null, now = new Date() }) {
  if (!db || !matchId) return { handled: false, reason: "missing" };
  const open = await getMatch(db, matchId);
  if (!open) return { handled: false, reason: "not-found" };
  if (open.status !== "ready") return { handled: false, reason: "not-ready", match: open };

  const sortedIds = playerIdsOf(open).map(String).sort();
  const scores = {};
  for (const id of sortedIds) {
    const value = rawScores && typeof rawScores === "object" ? (rawScores[id] ?? rawScores[String(id)] ?? 0) : 0;
    scores[id] = Math.max(0, Math.trunc(Number(value) || 0));
  }

  const topScore = Math.max(...sortedIds.map(id => scores[id]));
  const override = winnerOverride != null && sortedIds.includes(String(winnerOverride)) ? String(winnerOverride) : null;
  // En muerte súbita puede haber empate en puntos: el override decide el ganador y el desempate para Elo.
  const effectiveScores = override
    ? Object.fromEntries(sortedIds.map(id => [id, id === override ? topScore + 1 : scores[id]]))
    : scores;
  const placements = {};
  for (const id of sortedIds) {
    placements[id] = 1 + sortedIds.filter(other => effectiveScores[other] > effectiveScores[id]).length;
  }
  const ranking = [...sortedIds].sort((a, b) => (effectiveScores[b] - effectiveScores[a]) || a.localeCompare(b));
  const bottomScore = Math.min(...sortedIds.map(id => scores[id]));
  const winners = override ? [override] : sortedIds.filter(id => scores[id] === topScore);
  const losers = sortedIds.filter(id => scores[id] === bottomScore);
  const draw = !override && winners.length > 1;
  const winnerId = override || (winners.length === 1 ? winners[0] : null);
  let loserId = bottomScore < topScore && losers.length === 1 ? losers[0] : null;
  if (override) {
    const others = sortedIds.filter(id => id !== override);
    if (others.length === 1) loserId = others[0];
    else {
      const minOther = Math.min(...others.map(id => scores[id]));
      const bottomOthers = others.filter(id => scores[id] === minOther);
      loserId = bottomOthers.length === 1 ? bottomOthers[0] : null;
    }
  }

  const outcomes = {};
  let elo = null;
  if (open.mode === "ranked") {
    const docs = {};
    for (const id of sortedIds) docs[id] = await getElo(db, id);
    const rankingBefore = await getRanking(db, 100000);
    const computed = computeMultiElo({
      players: sortedIds.map(id => ({
        id,
        rating: Number(docs[id].rating),
        games: Number(docs[id].games) || 0,
        score: effectiveScores[id]
      }))
    });
    elo = { upset: null };
    for (const id of sortedIds) {
      const before = Number(docs[id].rating);
      const result = computed[id];
      outcomes[id] = result.outcome;
      const next = nextEloDoc(docs[id], { rating: result.newRating, outcome: result.outcome, now });
      await db.updateOne(
        { _id: docs[id]._id },
        {
          $set: { ...next, kind: DUEL_ELO_KIND, discordId: docs[id].discordId },
          $setOnInsert: { createdAt: now }
        },
        { upsert: true }
      );
      elo[id] = {
        before,
        after: result.newRating,
        delta: result.newRating - before,
        streak: next.streak,
        expected: result.expected,
        score: result.score
      };
    }
    const rankingAfter = await getRanking(db, 100000);
    for (const id of sortedIds) {
      const beforeRank = rankInfoFromOrdered(rankingBefore, id);
      const afterRank = rankInfoFromOrdered(rankingAfter, id);
      const rankDelta = beforeRank.rank != null && afterRank.rank != null
        ? beforeRank.rank - afterRank.rank
        : null;
      elo[id] = {
        ...elo[id],
        rankBefore: beforeRank.rank,
        rankAfter: afterRank.rank,
        totalBefore: beforeRank.total,
        totalAfter: afterRank.total,
        rankDelta
      };
    }
    if (winnerId) {
      const winnerBefore = elo[winnerId].before;
      const hadStrongerOpponent = sortedIds.some(id => id !== winnerId && elo[id].before >= winnerBefore + 100);
      elo.upset = hadStrongerOpponent ? winnerId : null;
    }
  } else {
    for (const id of sortedIds) {
      outcomes[id] = outcomeFromScore(pairScore(id, sortedIds, new Map(Object.entries(effectiveScores))));
    }
  }

  const resolvedResult = {
    draw,
    winnerId,
    loserId,
    scores,
    outcomes,
    placements,
    ranking,
    elo,
    reportUrl: null,
    finishedAt: now
  };

  const completed = typeof db.findOneAndUpdate === "function"
    ? await db.findOneAndUpdate(
        { _id: open._id, kind: DUEL_MATCH_KIND, status: "ready" },
        { $set: { status: "completed", result: resolvedResult, finishedAt: now, updatedAt: now } },
        { returnDocument: "after" }
      )
    : { ...open, status: "completed", result: resolvedResult };
  if (!completed) return { handled: true, resolved: false, reason: "already-resolved", match: open };

  return {
    handled: true,
    resolved: true,
    invalid: false,
    match: completed,
    matchId: open.matchId,
    mode: open.mode,
    deck: open.deck,
    players: sortedIds,
    scores,
    outcomes,
    placements,
    ranking,
    draw,
    winnerId,
    loserId,
    elo,
    reportUrl: null
  };
}

export async function getRanking(db, limit = 10) {
  if (!db || typeof db.find !== "function") return [];
  let cursor = db.find({ kind: DUEL_ELO_KIND }).sort({ rating: -1, games: -1 });
  if (typeof cursor.limit === "function") cursor = cursor.limit(limit);
  return cursor.toArray();
}

export default {
  DUEL_MATCH_KIND,
  DUEL_ELO_KIND,
  MAX_DUEL_PLAYERS,
  matchDocId,
  eloDocId,
  opponentIdsOf,
  playerIdsOf,
  defaultElo,
  getElo,
  expectedScore,
  kFactorFor,
  computeElo,
  computeMultiElo,
  createMatch,
  getMatch,
  expireStaleMatches,
  acceptMatch,
  cancelMatch,
  buildDuelInstructions,
  findOpenMatchForPlayers,
  resolveQuizReport,
  finishNativeDuel,
  getRanking
};
