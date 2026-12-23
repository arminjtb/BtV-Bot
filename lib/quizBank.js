// Banco de preguntas nativo de Umaru (decks btv1..btv9 importados de los CSV de Kotoba/Kansai).
import fs from "fs";

const deckCache = new Map();

const BASE_ROMAJI = {
  a: "あ", i: "い", u: "う", e: "え", o: "お",
  ka: "か", ki: "き", ku: "く", ke: "け", ko: "こ",
  sa: "さ", shi: "し", si: "し", su: "す", se: "せ", so: "そ",
  ta: "た", chi: "ち", ti: "ち", tsu: "つ", tu: "つ", te: "て", to: "と",
  na: "な", ni: "に", nu: "ぬ", ne: "ね", no: "の",
  ha: "は", hi: "ひ", fu: "ふ", hu: "ふ", he: "へ", ho: "ほ",
  ma: "ま", mi: "み", mu: "む", me: "め", mo: "も",
  ya: "や", yu: "ゆ", yo: "よ",
  ra: "ら", ri: "り", ru: "る", re: "れ", ro: "ろ",
  wa: "わ", wo: "を", wi: "うぃ", we: "うぇ",
  ga: "が", gi: "ぎ", gu: "ぐ", ge: "げ", go: "ご",
  za: "ざ", ji: "じ", zi: "じ", zu: "ず", ze: "ぜ", zo: "ぞ",
  da: "だ", di: "ぢ", du: "づ", de: "で", do: "ど",
  ba: "ば", bi: "び", bu: "ぶ", be: "べ", bo: "ぼ",
  pa: "ぱ", pi: "ぴ", pu: "ぷ", pe: "ぺ", po: "ぽ",
  kya: "きゃ", kyu: "きゅ", kyo: "きょ",
  sha: "しゃ", shu: "しゅ", sho: "しょ", sya: "しゃ", syu: "しゅ", syo: "しょ",
  ja: "じゃ", ju: "じゅ", jo: "じょ", jya: "じゃ", jyu: "じゅ", jyo: "じょ",
  cha: "ちゃ", chu: "ちゅ", cho: "ちょ", cya: "ちゃ", cyu: "ちゅ", cyo: "ちょ",
  nya: "にゃ", nyu: "にゅ", nyo: "にょ",
  hya: "ひゃ", hyu: "ひゅ", hyo: "ひょ",
  bya: "びゃ", byu: "びゅ", byo: "びょ",
  pya: "ぴゃ", pyu: "ぴゅ", pyo: "ぴょ",
  mya: "みゃ", myu: "みゅ", myo: "みょ",
  rya: "りゃ", ryu: "りゅ", ryo: "りょ",
  gya: "ぎゃ", gyu: "ぎゅ", gyo: "ぎょ",
  fa: "ふぁ", fi: "ふぃ", fe: "ふぇ", fo: "ふぉ", vu: "ゔ",
  "": ""
};

export function katakanaToHiragana(text) {
  return String(text ?? "").replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

export function romajiToHiragana(input) {
  let s = String(input ?? "").toLowerCase().trim();
  s = s
    .replace(/ā/g, "aa").replace(/ī/g, "ii").replace(/ū/g, "uu").replace(/ē/g, "ee").replace(/ō/g, "ou")
    .replace(/[^a-z']/g, "");
  let out = "";
  for (let i = 0; i < s.length;) {
    if (s[i] === "n" && s[i + 1] === "'") { out += "ん"; i += 2; continue; }
    if (s[i] === "n" && i === s.length - 1) { out += "ん"; i += 1; continue; }
    // n antes de consonante que no sea y/vocal => ん
    if (s[i] === "n" && i + 1 < s.length && /[bcdfghjklmnpqrstvwxyz]/.test(s[i + 1]) && s[i + 1] !== "y") {
      out += "ん";
      i += 1;
      continue;
    }
    // tch => っ + ch...
    if (s.startsWith("tch", i)) { out += "っ"; i += 1; continue; }
    // consonante doble => っ
    if (i + 1 < s.length && s[i] === s[i + 1] && /[bcdfghjklmnpqrstvwxyz]/.test(s[i]) && s[i] !== "n") {
      out += "っ";
      i += 1;
      continue;
    }
    let matched = false;
    for (const len of [3, 2, 1]) {
      const chunk = s.slice(i, i + len);
      if (BASE_ROMAJI[chunk] != null) {
        out += BASE_ROMAJI[chunk];
        i += len;
        matched = true;
        break;
      }
    }
    if (!matched) {
      // Carácter desconocido: lo ignoramos (apóstrofes, etc.)
      i += 1;
    }
  }
  return out;
}

export function normalizeQuizAnswer(text) {
  const raw = String(text ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (!raw) return "";
  if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(raw)) {
    return katakanaToHiragana(raw);
  }
  return romajiToHiragana(raw);
}

function deckPath(deckShortName) {
  const deck = String(deckShortName || "").toLowerCase();
  if (!/^btv[1-9]$/.test(deck)) return null;
  return new URL(`../data/quiz/${deck}.json`, import.meta.url);
}

export function loadDeck(deckShortName) {
  const deck = String(deckShortName || "").toLowerCase();
  if (deckCache.has(deck)) return deckCache.get(deck);
  const url = deckPath(deck);
  if (!url) return null;
  if (!fs.existsSync(url)) return null;
  const raw = JSON.parse(fs.readFileSync(url, "utf8"));
  const questions = raw.map((item, index) => {
    const answers = Array.isArray(item.answers) ? item.answers : [];
    const normalizedAnswers = [...new Set(answers.map(normalizeQuizAnswer).filter(Boolean))];
    return {
      id: `${deck}:${index}`,
      question: String(item.question || ""),
      answers,
      normalizedAnswers,
      comment: String(item.comment || ""),
      instructions: String(item.instructions || "")
    };
  }).filter(q => q.question && q.normalizedAnswers.length > 0);
  deckCache.set(deck, questions);
  return questions;
}

export function getDeckSize(deckShortName) {
  return loadDeck(deckShortName)?.length || 0;
}

export function isCorrectAnswer(question, userAnswer) {
  if (!question || !Array.isArray(question.normalizedAnswers)) return false;
  const normalized = normalizeQuizAnswer(userAnswer);
  if (!normalized) return false;
  return question.normalizedAnswers.includes(normalized);
}

export function drawQuestion(deckShortName, usedIds = new Set(), rng = Math.random) {
  const deck = loadDeck(deckShortName);
  if (!deck || deck.length === 0) return null;
  let pool = deck.filter(q => !usedIds.has(q.id));
  if (pool.length === 0) {
    usedIds.clear();
    pool = deck;
  }
  const index = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
  const question = pool[index];
  usedIds.add(question.id);
  return question;
}

export function revealAnswers(question) {
  return (question?.answers || []).join(" / ");
}

export function questionMeaning(question, maxLength = 180) {
  const raw = String(question?.comment || "").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  return raw.length > maxLength ? `${raw.slice(0, maxLength - 1).trimEnd()}…` : raw;
}

export default {
  loadDeck,
  getDeckSize,
  drawQuestion,
  isCorrectAnswer,
  revealAnswers,
  questionMeaning,
  normalizeQuizAnswer,
  romajiToHiragana,
  katakanaToHiragana
};
