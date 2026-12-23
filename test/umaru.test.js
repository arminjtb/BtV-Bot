import { test } from "node:test";
import assert from "node:assert/strict";
import umaru from "../lib/umaru.js";
import config from "../lib/config.js";

const REQUIRED_CATEGORIES = [
  "quizPromiseConfirm", "quizNag", "quizNag1", "quizNag2", "quizNag3", "quizDone", "quizPass", "quizRedeem",
  "duelChallenge", "duelAccepted", "duelCancelled",
  "duelWin", "duelLoss", "duelDraw", "duelUpset", "duelStreak",
  "duelCasualWin", "duelCasualLoss", "duelCasualDraw"
];
const ALLOWED_VARS = new Set(["target", "opponent", "rating", "delta", "streak", "count"]);
const ROLE_KEYS = ["none", "btv1", "btv2", "btv3", "btv4", "btv5", "btv6", "btv7", "btv8", "btv9"];

test("umaru: base de frases grande, un trato por cada Hanny y sin placeholders raros", () => {
  let total = 0;
  for (const category of REQUIRED_CATEGORIES) {
    assert.ok(umaru.PHRASES[category], `falta categoría ${category}`);
    for (const tone of ROLE_KEYS) {
      const lines = umaru.PHRASES[category][tone];
      assert.ok(Array.isArray(lines) && lines.length >= 8, `${category}/${tone} tiene pocas frases`);
      total += lines.length;
      for (const line of lines) {
        assert.ok(line.includes("{target}"), `${category}/${tone}: falta {target} en "${line}"`);
        const vars = [...line.matchAll(/\{([a-zA-Z_]+)\}/g)].map(m => m[1]);
        for (const v of vars) assert.ok(ALLOWED_VARS.has(v), `variable desconocida {${v}} en ${category}`);
      }
    }
  }
  assert.ok(total >= 2000, `esperaba >= 2000 frases, hay ${total}`);
});

test("umaru: cada nivel de Hanny tiene su propio tono temático", () => {
  assert.equal(umaru.getHannyLevel([]), 0);
  assert.equal(umaru.toneForLevel(0), "none");
  assert.equal(umaru.toneForLevel(1), "btv1");
  assert.equal(umaru.toneForLevel(4), "btv4");
  assert.equal(umaru.toneForLevel(8), "btv8");
  assert.equal(umaru.toneForLevel(9), "btv9");

  const redHanny = ["1499962921235517530"];
  assert.equal(umaru.getHannyLevel(redHanny), 4);
  assert.equal(umaru.toneForMember(redHanny), "btv4");
  assert.equal(umaru.toneForMember(["1499963714181267557"]), "btv9");
  assert.equal(umaru.toneForMember(["1499963600104587344"]), "btv8");
  assert.equal(umaru.toneForMember(["1380328037840715797"]), "btv1");
  assert.equal(umaru.toneForMember([]), "none");
});

test("umaru: cada rol habla de su tema (dorado/rey/negro/etc.)", () => {
  umaru.resetPhraseBags();
  const gold = [];
  for (let i = 0; i < 40; i += 1) gold.push(umaru.phraseFor({ category: "quizPass", tone: "btv8", userId: "42" }));
  assert.ok(gold.some(line => /輝き|光|黄金|ゴールデン/.test(line)));
  assert.ok(gold.every(line => /輝き|光|黄金|ゴールデン/.test(line)));

  const king = [];
  for (let i = 0; i < 40; i += 1) king.push(umaru.phraseFor({ category: "quizPass", tone: "btv9", userId: "42" }));
  assert.ok(king.every(line => /王|陛下|玉座|臣下/.test(line)));

  const blackText = umaru.umaru?.PHRASES?.quizPass?.btv5?.[0] || umaru.PHRASES.quizPass.btv5[0];
  assert.match(blackText, /漆黒|闇|ブラック/);
  const redText = umaru.PHRASES.quizPass.btv4[0];
  assert.match(redText, /紅蓮|情熱|レッド/);
});

test("umaru: al owner siempre se le dice お兄ちゃん; a otros se les menciona", () => {
  const ownerId = "515723984398974988";
  assert.equal(String(config.UMARU.ownerId), ownerId);
  assert.equal(umaru.targetFor(ownerId), "お兄ちゃん");
  assert.equal(umaru.targetFor("123"), "<@123>");

  umaru.resetPhraseBags();
  const line = umaru.phraseFor({ category: "quizNag", tone: "btv4", userId: ownerId, vars: { count: 12 } });
  assert.ok(line.includes("お兄ちゃん"));
  assert.ok(!line.includes("<@515723984398974988>"));
  assert.ok(/レッド|紅蓮|情念|情熱|闘志|燃え|赤|熱|炎|火/.test(line));

  const other = umaru.phraseFor({ category: "quizNag", tone: "btv4", userId: "999", vars: { count: 5 } });
  assert.ok(other.includes("<@999>"));
  assert.ok(!other.includes("お兄ちゃん"));
  assert.ok(!/\{[a-zA-Z_]+\}/.test(line + other));
});

test("umaru: las bolsas no repiten frases hasta agotar la lista", () => {
  umaru.resetPhraseBags();
  const list = umaru.PHRASES.quizNag.btv4;
  const withFixedCount = [];
  for (let i = 0; i < list.length; i += 1) {
    withFixedCount.push(umaru.renderPhrase("quizNag", "btv4", { target: "<@42>", count: 7 }));
  }
  assert.equal(new Set(withFixedCount).size, list.length);
});

test("umaru: quizRedeem tiene 10 mensajes de redención por rol y llaman お兄ちゃん al owner", () => {
  const ownerId = "515723984398974988";
  for (const tone of ROLE_KEYS) {
    const list = umaru.PHRASES.quizRedeem[tone];
    assert.equal(list.length, 10, `${tone} debería tener 10 frases de redención`);
    assert.equal(new Set(list).size, 10, `${tone} tiene frases repetidas`);
    for (const line of list) {
      assert.ok(line.includes("{target}"), `falta {target} en ${line}`);
      assert.match(line, /罪|償|許|汚名|チャラ/, `no suena a redención: ${line}`);
    }
  }
  umaru.resetPhraseBags();
  const line = umaru.phraseFor({ category: "quizRedeem", tone: "btv4", userId: ownerId });
  assert.ok(line.includes("お兄ちゃん"));
  assert.match(line, /レッド|紅蓮|情熱/);
});
