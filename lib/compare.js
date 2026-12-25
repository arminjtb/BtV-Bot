// Comparativa cara a cara entre dos miembros: Elo, récords y enfrentamientos directos.
import config from "./config.js";
import duel from "./duel.js";

export const H2H_MODES = Object.freeze({ ranked: "ranked", casual: "casual" });

function emptyTally() {
  return { total: 0, winsA: 0, winsB: 0, draws: 0 };
}

function addTally(tally, winner) {
  tally.total += 1;
  if (winner === "a") tally.winsA += 1;
  else if (winner === "b") tally.winsB += 1;
  else tally.draws += 1;
}

export function formatShortDate(value, timeZone = config.TIME_ZONES.mexico) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat("es-MX", {
      day: "numeric",
      month: "short",
      timeZone
    }).format(date).replace(/\./g, "").trim();
  } catch {
    return date.toISOString().slice(5, 10);
  }
}

export function formatStreak(value) {
  const n = Math.trunc(Number(value) || 0);
  return n > 0 ? `+${n}` : String(n);
}

export function formatRecord({ wins = 0, losses = 0, draws = 0 } = {}) {
  return `${Number(wins) || 0}–${Number(losses) || 0}–${Number(draws) || 0}`;
}

export function winratePercent(games, wins) {
  const g = Number(games) || 0;
  if (g <= 0) return null;
  return Math.round(((Number(wins) || 0) / g) * 100);
}

// Calcula el historial cara a cara entre A y B a partir de partidas completadas.
export function computeHeadToHead(matches, idA, idB, { timeZone = config.TIME_ZONES.mexico } = {}) {
  const a = String(idA);
  const b = String(idB);
  const entries = [];
  for (const match of matches || []) {
    if (!match || match.status !== "completed" || !match.result) continue;
    const players = duel.playerIdsOf(match).map(String);
    if (!players.includes(a) || !players.includes(b)) continue;
    const scores = match.result.scores || {};
    const scoreA = Number(scores[a] ?? 0) || 0;
    const scoreB = Number(scores[b] ?? 0) || 0;
    const winner = scoreA > scoreB ? "a" : scoreB > scoreA ? "b" : "draw";
    const finishedAt = match.finishedAt || match.result.finishedAt || null;
    entries.push({
      matchId: match.matchId || null,
      mode: match.mode === "ranked" ? "ranked" : "casual",
      deck: String(match.deck || "").toLowerCase() || null,
      playersCount: players.length,
      scoreA,
      scoreB,
      winner,
      finishedAt,
      dateText: formatShortDate(finishedAt, timeZone)
    });
  }
  // Cronológico ascendente (más viejo primero) para rachas; luego se invierte para "recientes".
  entries.sort((x, y) => {
    const tx = x.finishedAt ? new Date(x.finishedAt).getTime() : 0;
    const ty = y.finishedAt ? new Date(y.finishedAt).getTime() : 0;
    return tx - ty;
  });

  const overall = emptyTally();
  const ranked = emptyTally();
  const casual = emptyTally();
  let runA = 0;
  let runB = 0;
  let bestA = 0;
  let bestB = 0;
  let biggestWin = null;
  for (const entry of entries) {
    addTally(overall, entry.winner);
    addTally(entry.mode === "ranked" ? ranked : casual, entry.winner);
    if (entry.winner === "a") {
      runA += 1;
      runB = 0;
      bestA = Math.max(bestA, runA);
    } else if (entry.winner === "b") {
      runB += 1;
      runA = 0;
      bestB = Math.max(bestB, runB);
    } else {
      runA = 0;
      runB = 0;
    }
    if (entry.winner !== "draw") {
      const diff = Math.abs(entry.scoreA - entry.scoreB);
      if (!biggestWin || diff > biggestWin.diff) {
        biggestWin = {
          player: entry.winner,
          diff,
          scoreA: entry.scoreA,
          scoreB: entry.scoreB,
          deck: entry.deck,
          mode: entry.mode,
          dateText: entry.dateText
        };
      }
    }
  }

  const currentStreak = { player: null, count: 0 };
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const winner = entries[i].winner;
    if (winner === "draw") break;
    if (!currentStreak.player) currentStreak.player = winner;
    if (currentStreak.player !== winner) break;
    currentStreak.count += 1;
  }

  const recent = entries.slice(-3).reverse();
  return {
    total: overall.total,
    winsA: overall.winsA,
    winsB: overall.winsB,
    draws: overall.draws,
    ranked,
    casual,
    currentStreak,
    bestStreak: { a: bestA, b: bestB },
    biggestWin,
    recent,
    lastMatchAt: entries.length > 0 ? entries[entries.length - 1].finishedAt : null,
    entries
  };
}

export function buildCompareRows(a, b, h2h) {
  const winrateA = winratePercent(a.games, a.wins);
  const winrateB = winratePercent(b.games, b.wins);
  const rows = [];
  const push = (label, valueA, valueB, better) => rows.push({ label, a: valueA, b: valueB, better: better || null });

  // Elo
  push("ELO", String(a.rating), String(b.rating), a.rating === b.rating ? null : a.rating > b.rating ? "a" : "b");

  // Puesto
  const rankText = p => (p.rank ? `#${p.rank} de ${p.totalPlayers}` : "Sin ranked");
  let betterRank = null;
  if (a.rank != null && b.rank != null) {
    if (a.rank !== b.rank) betterRank = a.rank < b.rank ? "a" : "b";
  } else if (a.rank != null) betterRank = "a";
  else if (b.rank != null) betterRank = "b";
  push("PUESTO", rankText(a), rankText(b), betterRank);

  // Récord ranked — mejor por winrate y, si empatan, por victorias.
  let betterRecord = null;
  if (winrateA != null || winrateB != null) {
    if (winrateA == null) betterRecord = "b";
    else if (winrateB == null) betterRecord = "a";
    else if (winrateA !== winrateB) betterRecord = winrateA > winrateB ? "a" : "b";
    else if (a.wins !== b.wins) betterRecord = a.wins > b.wins ? "a" : "b";
  }
  push("RÉCORD (V–D–E)", formatRecord(a), formatRecord(b), betterRecord);

  // Winrate
  let betterWinrate = null;
  if (winrateA != null || winrateB != null) {
    if (winrateA == null) betterWinrate = "b";
    else if (winrateB == null) betterWinrate = "a";
    else if (winrateA !== winrateB) betterWinrate = winrateA > winrateB ? "a" : "b";
  }
  push("WINRATE", winrateA == null ? "—" : `${winrateA}%`, winrateB == null ? "—" : `${winrateB}%`, betterWinrate);

  // Racha actual global (puede ser negativa)
  push("RACHA", formatStreak(a.streak), formatStreak(b.streak),
    a.streak === b.streak ? null : a.streak > b.streak ? "a" : "b");

  // Pico de Elo
  push("PICO ELO", String(a.peak), String(b.peak), a.peak === b.peak ? null : a.peak > b.peak ? "a" : "b");

  return rows;
}

export function buildCompareData({ a, b, matches = [], timeZone = config.TIME_ZONES.mexico }) {
  const h2h = computeHeadToHead(matches, a.id, b.id, { timeZone });
  const rows = buildCompareRows(a, b, h2h);
  return { a, b, h2h, rows };
}

export async function getCompletedMatchesBetween(db, idA, idB) {
  if (!db || typeof db.find !== "function" || !idA || !idB) return [];
  const a = String(idA);
  const b = String(idB);
  let cursor = db.find({
    kind: duel.DUEL_MATCH_KIND,
    status: "completed",
    playerIds: { $in: [a, b] }
  });
  if (cursor && typeof cursor.sort === "function") {
    cursor = cursor.sort({ finishedAt: 1 });
  }
  const docs = await cursor.toArray();
  return (docs || []).filter(doc => {
    const players = duel.playerIdsOf(doc).map(String);
    return players.includes(a) && players.includes(b);
  });
}

export default {
  formatShortDate,
  formatStreak,
  formatRecord,
  winratePercent,
  computeHeadToHead,
  buildCompareRows,
  buildCompareData,
  getCompletedMatchesBetween
};
