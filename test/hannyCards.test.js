import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import { generateHannyCard, cleanupHannyCard } from "../lib/hannyCards.js";

test("hannyCards: genera las tarjetas de rankings/listas y limpia los temporales", async () => {
  const cases = [
    ["duel_ranking", { totalPlayers: 2, entries: [
      { rank: 1, name: "お兄ちゃん", elo: 1042, detail: "3 partidas · 2V 1D 0E · racha +2" },
      { rank: 2, name: "Yuki", elo: 980, detail: "3 partidas · 1V 2D 0E · racha -2" }
    ] }],
    ["club_ranking", { periodLabel: "This Month", page: 1, totalPages: 1, totalMembers: 2, entries: [
      { rank: 1, name: "Yuki", level: 12, xp: "45,900", detail: "31.2h · 120 logs" }
    ] }],
    ["characters", { ownerName: "お兄ちゃん", page: 1, totalPages: 1, total: 2, entries: [
      { name: "竈門 炭治郎", workTitle: "鬼滅の刃", role: "main" },
      { name: "Miyuki Shirogane", workTitle: "Kaguya-sama", role: "side" }
    ] }],
    ["immersion", { total: 1, entries: [
      { typeLabel: "Novela Visual", title: "Summer Pockets", peopleText: "お兄ちゃん y Akira están jugando" }
    ] }]
  ];
  for (const [kind, data] of cases) {
    const file = await generateHannyCard(kind, data);
    assert.ok(fs.existsSync(file), `${kind}: no se generó`);
    const bytes = fs.readFileSync(file);
    assert.ok(bytes.length > 5000, `${kind}: imagen demasiado pequeña`);
    assert.equal(bytes.subarray(1, 4).toString(), "PNG");
    cleanupHannyCard(file);
    assert.equal(fs.existsSync(file), false, `${kind}: no se limpió`);
  }
});
