import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import compare from "../lib/compare.js";
import { generateCompareCard, cleanupCompareCard } from "../lib/compareCard.js";

const A = "111";
const B = "222";
const C = "333";

function match({ id, mode = "ranked", deck = "btv1", players = [A, B], scores, finishedAt, status = "completed" }) {
  return {
    _id: `duel-match:${id}`,
    kind: "duelMatch",
    matchId: id,
    mode,
    deck,
    playerIds: players.map(String),
    status,
    finishedAt: new Date(finishedAt),
    result: status === "completed" ? {
      scores: Object.fromEntries(Object.entries(scores).map(([k, v]) => [String(k), v])),
      finishedAt: new Date(finishedAt)
    } : null
  };
}

function profile(overrides = {}) {
  return {
    id: A,
    username: "A",
    avatarUrl: null,
    roleName: "ハニー",
    level: 1,
    accent: "#C99A2E",
    rating: 1000,
    peak: 1000,
    rank: 2,
    totalPlayers: 5,
    games: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    streak: 0,
    bestStreak: 0,
    ...overrides
  };
}

test("comparar: cara a cara calcula victorias, empates, rachas y mayor paliza", () => {
  const matches = [
    match({ id: "m1", mode: "casual", deck: "btv1", scores: { [A]: 20, [B]: 19 }, finishedAt: "2026-12-20T10:00:00Z" }),
    match({ id: "m2", mode: "casual", deck: "btv2", scores: { [A]: 15, [B]: 25 }, finishedAt: "2026-12-21T10:00:00Z" }),
    match({ id: "m3", mode: "ranked", deck: "btv3", scores: { [A]: 18, [B]: 18 }, finishedAt: "2026-12-22T10:04:00Z" }),
    match({ id: "m4", mode: "ranked", deck: "btv5", players: [A, B, C], scores: { [A]: 10, [B]: 20, [C]: 15 }, finishedAt: "2026-12-23T10:00:00Z" }),
    match({ id: "m5", mode: "ranked", deck: "btv4", scores: { [A]: 21, [B]: 20 }, finishedAt: "2026-12-24T10:00:00Z" }),
    // Partida pendiente o de otros jugadores no deben contar
    match({ id: "m6", status: "ready", scores: { [A]: 20, [B]: 0 }, finishedAt: "2026-12-24T11:00:00Z" }),
    match({ id: "m7", players: [B, C], scores: { [B]: 20, [C]: 0 }, finishedAt: "2026-12-24T12:00:00Z" })
  ];
  const h2h = compare.computeHeadToHead(matches, A, B, { timeZone: "America/Mexico_City" });
  assert.equal(h2h.total, 5);
  assert.equal(h2h.winsA, 2);
  assert.equal(h2h.winsB, 2);
  assert.equal(h2h.draws, 1);
  assert.deepEqual(h2h.ranked, { total: 3, winsA: 1, winsB: 1, draws: 1 });
  assert.deepEqual(h2h.casual, { total: 2, winsA: 1, winsB: 1, draws: 0 });
  // Racha actual: A ganó el más reciente
  assert.deepEqual(h2h.currentStreak, { player: "a", count: 1 });
  // Mejor racha: B ganó m2 y m4 seguidos (2), aunque m3 fue empate entre medias (corta la racha)
  assert.equal(h2h.bestStreak.a, 1);
  assert.equal(h2h.bestStreak.b, 1);
  // Mayor paliza: m2 (B 25–15, diff 10)
  assert.equal(h2h.biggestWin.player, "b");
  assert.equal(h2h.biggestWin.diff, 10);
  assert.equal(h2h.biggestWin.deck, "btv2");
  assert.equal(h2h.biggestWin.mode, "casual");
  // Recientes: los 3 últimos, más nuevo primero, conserva jugadores
  assert.deepEqual(h2h.recent.map(r => r.matchId), ["m5", "m4", "m3"]);
  assert.equal(h2h.recent[0].scoreA, 21);
  assert.equal(h2h.recent[0].scoreB, 20);
  assert.equal(h2h.recent[0].playersCount, 2);
  assert.equal(h2h.recent[1].playersCount, 3);
  assert.equal(h2h.recent[1].deck, "btv5");
  assert.equal(h2h.recent[2].winner, "draw");
  assert.match(h2h.recent[0].dateText, /^\d+ \w+$/);
});

test("comparar: racha cara a cara consecutiva y sin enfrentamientos", () => {
  const matches = [
    match({ id: "a1", scores: { [A]: 20, [B]: 10 }, finishedAt: "2026-12-01T10:00:00Z" }),
    match({ id: "a2", scores: { [A]: 20, [B]: 12 }, finishedAt: "2026-12-02T10:00:00Z" }),
    match({ id: "a3", scores: { [A]: 20, [B]: 13 }, finishedAt: "2026-12-03T10:00:00Z" }),
    match({ id: "a4", scores: { [A]: 11, [B]: 20 }, finishedAt: "2026-12-04T10:00:00Z" })
  ];
  const h2h = compare.computeHeadToHead(matches, A, B);
  assert.equal(h2h.bestStreak.a, 3);
  assert.equal(h2h.bestStreak.b, 1);
  assert.deepEqual(h2h.currentStreak, { player: "b", count: 1 });
  assert.equal(h2h.biggestWin.player, "a");
  assert.equal(h2h.biggestWin.diff, 10);
  assert.equal(h2h.recent.length, 3);

  const none = compare.computeHeadToHead([], A, B);
  assert.equal(none.total, 0);
  assert.equal(none.biggestWin, null);
  assert.deepEqual(none.currentStreak, { player: null, count: 0 });
  assert.deepEqual(none.recent, []);
});

test("comparar: filas comparativas marcan al líder de cada métrica", () => {
  const a = profile({ id: A, rating: 1050, peak: 1100, rank: 1, games: 4, wins: 3, losses: 1, draws: 0, streak: 2 });
  const b = profile({ id: B, rating: 980, peak: 1020, rank: 4, games: 4, wins: 1, losses: 3, draws: 0, streak: -1 });
  const rows = compare.buildCompareRows(a, b, {});
  const byLabel = Object.fromEntries(rows.map(r => [r.label, r]));
  assert.equal(byLabel.ELO.better, "a");
  assert.equal(byLabel.PUESTO.a, "#1 de 5");
  assert.equal(byLabel.PUESTO.b, "#4 de 5");
  assert.equal(byLabel.PUESTO.better, "a");
  assert.equal(byLabel["RÉCORD (V–D–E)"].a, "3–1–0");
  assert.equal(byLabel["RÉCORD (V–D–E)"].b, "1–3–0");
  assert.equal(byLabel.WINRATE.a, "75%");
  assert.equal(byLabel.WINRATE.b, "25%");
  assert.equal(byLabel.RACHA.a, "+2");
  assert.equal(byLabel.RACHA.b, "-1");
  assert.equal(byLabel["PICO ELO"].better, "a");

  const c = profile({ id: A, rank: null, games: 0, wins: 0, losses: 0, draws: 0 });
  const d = profile({ id: B, rank: 3, games: 2, wins: 1, losses: 1, draws: 0, streak: 1 });
  const rows2 = Object.fromEntries(compare.buildCompareRows(c, d, {}).map(r => [r.label, r]));
  assert.equal(rows2.PUESTO.a, "Sin ranked");
  assert.equal(rows2.PUESTO.better, "b");
  assert.equal(rows2.WINRATE.a, "—");
  assert.equal(rows2.WINRATE.b, "50%");
  assert.equal(rows2.WINRATE.better, "b");
  assert.equal(rows2.RACHA.better, "b");
});

test("comparar: tarjeta PNG se genera con enfrentamientos y sin ellos", async () => {
  const a = profile({ id: A, username: "お兄ちゃん", roleName: "ハニーキング", accent: "#B8862B", rating: 962, peak: 1020, rank: 4, games: 3, wins: 0, losses: 2, draws: 1, streak: -2 });
  const b = profile({ id: B, username: "Hanny", roleName: "ハニー", accent: "#5E9B6E", rating: 1020, peak: 1020, rank: 2, games: 1, wins: 1, losses: 0, draws: 0, streak: 1 });
  const matches = [
    match({ id: "m1", mode: "casual", scores: { [A]: 20, [B]: 19 }, finishedAt: "2026-12-20T10:00:00Z" }),
    match({ id: "m2", mode: "ranked", players: [A, B, C], scores: { [A]: 13, [B]: 20, [C]: 12 }, finishedAt: "2026-12-21T10:00:00Z" })
  ];
  const dataWith = compare.buildCompareData({ a, b, matches });
  const dataWithout = compare.buildCompareData({ a, b, matches: [] });
  let p1 = null;
  let p2 = null;
  try {
    p1 = await generateCompareCard(dataWith);
    p2 = await generateCompareCard(dataWithout);
    assert.ok(fs.existsSync(p1) && fs.statSync(p1).size > 20000);
    assert.ok(fs.existsSync(p2) && fs.statSync(p2).size > 20000);
    assert.notDeepEqual(fs.readFileSync(p1), fs.readFileSync(p2));
  } finally {
    cleanupCompareCard(p1);
    cleanupCompareCard(p2);
  }
});

test("comparar: getCompletedMatchesBetween filtra por ambos jugadores y estado", async () => {
  const docs = [
    match({ id: "x1", scores: { [A]: 20, [B]: 10 }, finishedAt: "2026-12-01T10:00:00Z" }),
    match({ id: "x2", players: [A, C], scores: { [A]: 20, [C]: 10 }, finishedAt: "2026-12-02T10:00:00Z" }),
    match({ id: "x3", status: "ready", scores: { [A]: 20, [B]: 10 }, finishedAt: "2026-12-03T10:00:00Z" })
  ];
  const fakeDb = {
    find(filter) {
      const rows = docs.filter(doc => {
        if (filter.kind && doc.kind !== filter.kind) return false;
        if (filter.status && doc.status !== filter.status) return false;
        if (filter.playerIds?.$in) {
          return doc.playerIds.some(id => filter.playerIds.$in.map(String).includes(String(id)));
        }
        return true;
      });
      const cursor = {
        sort() { return cursor; },
        async toArray() { return rows.map(r => ({ ...r })); }
      };
      return cursor;
    }
  };
  const found = await compare.getCompletedMatchesBetween(fakeDb, A, B);
  assert.deepEqual(found.map(m => m.matchId), ["x1"]);
});

test("comparar: comando /comparar registrado con dos opciones de usuario", async () => {
  const { default: comparar } = await import("../commands/slash/comparar.js");
  const json = comparar.data.toJSON();
  assert.equal(json.name, "comparar");
  const optionNames = json.options.map(o => o.name).sort();
  assert.deepEqual(optionNames, ["miembro", "rival"]);
  assert.ok(json.options.every(o => o.type === 6 && o.required === true));
});
