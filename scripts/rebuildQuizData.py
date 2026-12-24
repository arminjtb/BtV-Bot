#!/usr/bin/env python3
"""Reconstruye data/quiz/btv*.json con lecturas y significados limpios.

Fuente principal: Jitendex (base local de Kotoba, derivada de JMdict) en
~/.local/share/kotoba/dictionaries.db. Para términos que no están en Jitendex
(nombres propios, expresiones, obras, equipos) usa un caché de Jisho API
(scripts/quizFallbackCache.json) o consulta Jisho si falta.

Uso:
  python3 scripts/rebuildQuizData.py [--db RUTA] [--quiz-dir RUTA] [--dry-run]
"""
import argparse
import glob
import json
import os
import re
import sqlite3
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DB = os.path.expanduser("~/.local/share/kotoba/dictionaries.db")
DEFAULT_QUIZ_DIR = os.path.join(ROOT, "data", "quiz")
DEFAULT_FALLBACK = os.path.join(ROOT, "scripts", "quizFallbackCache.json")

MAX_COMMENT_LEN = 165
MAX_GLOSSES = 6
JP_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]")


def node_text(node):
    if isinstance(node, str):
        return node
    if isinstance(node, list):
        return "".join(node_text(x) for x in node)
    if isinstance(node, dict):
        if node.get("tag") == "rt":
            return ""
        return node_text(node.get("content"))
    return ""


def extract_glosses(defs_json):
    try:
        data = json.loads(defs_json)
    except Exception:
        return []
    out = []

    def walk(node):
        if isinstance(node, dict):
            payload = node.get("data") or {}
            if payload.get("content") == "glossary":
                content = node.get("content")
                items = content if isinstance(content, list) else [content]
                for item in items:
                    if isinstance(item, dict) and item.get("tag") == "li":
                        text = re.sub(r"\s+", " ", node_text(item)).strip()
                        if text:
                            out.append(text)
                return
            for value in node.values():
                if isinstance(value, (list, dict)):
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(data)
    return out


def extract_jisho_glosses(results):
    out = []
    for item in results[:2]:
        for sense in (item.get("senses") or [])[:3]:
            for gloss in sense.get("english_definitions") or []:
                gloss = re.sub(r"\s+", " ", str(gloss)).strip()
                if gloss:
                    out.append(gloss)
    return out


def format_comment(glosses):
    picked = []
    seen = set()
    for gloss in glosses:
        gloss = re.sub(r"\s+", " ", str(gloss)).strip()
        if not gloss or gloss.lower() in seen:
            continue
        # Evita basura tipo "content / tag" o glosas solo en japonés
        if JP_RE.search(gloss):
            continue
        seen.add(gloss.lower())
        trial = picked + [gloss]
        if len(" / ".join(trial)) > MAX_COMMENT_LEN:
            if not picked:
                picked = [gloss[: MAX_COMMENT_LEN - 1].rstrip() + "…"]
            break
        picked = trial
        if len(picked) >= MAX_GLOSSES:
            break
    return " / ".join(picked)


def redirect_target(defs_json):
    try:
        data = json.loads(defs_json)
        target = data[1][0]
        if isinstance(target, str) and target.strip():
            return target.strip()
    except Exception:
        pass
    return None


class QuizRebuilder:
    def __init__(self, db_path, fallback_path):
        self.conn = sqlite3.connect(db_path)
        self.conn.row_factory = sqlite3.Row
        self.fallback_path = fallback_path
        self.fallback = {}
        if os.path.exists(fallback_path):
            with open(fallback_path, encoding="utf-8") as fh:
                self.fallback = json.load(fh)
        self.fallback_dirty = False
        self.stats = {
            "questions": 0,
            "resolved_exact": 0,
            "resolved_redirect": 0,
            "resolved_fallback": 0,
            "unresolved": 0,
            "answers_changed": 0,
            "comments_changed": 0,
            "empty_comments": 0,
        }

    def fetch_jisho(self, term):
        url = "https://jisho.org/api/v1/search/words?keyword=" + urllib.parse.quote(term)
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (BtV-Bot quiz cleanup)"})
        for attempt in range(3):
            try:
                with urllib.request.urlopen(request, timeout=15) as response:
                    payload = json.load(response)
                return payload.get("data") or []
            except Exception:
                if attempt == 2:
                    return None
                time.sleep(1 + attempt)
        return None

    def entries_for(self, term):
        rows = self.conn.execute(
            "select term, reading, tags, score, seq, defs from entries "
            "where term=? and seq>=0 and reading!='' order by score desc, seq asc, reading asc",
            (term,),
        ).fetchall()
        return rows

    def resolve(self, term):
        current = term
        for _ in range(3):
            rows = self.entries_for(current)
            if rows:
                return current, rows
            redirect = self.conn.execute(
                "select defs from entries where term=? and seq<0 order by score desc limit 1",
                (current,),
            ).fetchone()
            if not redirect:
                return None, []
            target = redirect_target(redirect["defs"])
            if not target or target == current:
                return None, []
            current = target
        return None, []

    @staticmethod
    def choose_readings(rows):
        star = [r for r in rows if "★" in (r["tags"] or "") and r["score"] >= 100]
        if star:
            selected = star
        else:
            best = sorted(rows, key=lambda r: (-r["score"], r["seq"], r["reading"]))[0]
            same_entry = [r for r in rows if r["seq"] == best["seq"]]
            max_score = max(r["score"] for r in same_entry)
            # Variantes de la misma entrada (p. ej. 十戒: じっかい/じゅっかい)
            selected = [r for r in same_entry if r["score"] >= max_score - 3]
        selected = sorted(selected, key=lambda r: (-r["score"], r["seq"], r["reading"]))
        readings = []
        for row in selected:
            reading = (row["reading"] or "").strip()
            if reading and reading not in readings:
                readings.append(reading)
        return readings, selected

    def build_comment(self, selected, term, old_comment):
        ordered = sorted(selected, key=lambda r: (-r["score"], r["seq"], r["reading"]))
        for row in ordered:
            comment = format_comment(extract_glosses(row["defs"]))
            if comment:
                return comment
        # Fallback por Jisho (términos ausentes en Jitendex o sin glosas)
        cached = self.fallback.get(term)
        if cached and cached.get("jisho"):
            comment = format_comment(extract_jisho_glosses(cached["jisho"]))
            if comment:
                return comment
        results = self.fetch_jisho(term)
        if results is not None:
            self.fallback[term] = {"jisho": results[:3]}
            self.fallback_dirty = True
            comment = format_comment(extract_jisho_glosses(results))
            if comment:
                return comment
        # Último recurso: limpiar el comment viejo
        if old_comment and "content / tag" not in old_comment and not JP_RE.search(old_comment):
            return re.sub(r"\s+", " ", old_comment).strip()[:MAX_COMMENT_LEN]
        return old_comment or ""

    def rebuild_question(self, item):
        self.stats["questions"] += 1
        term = str(item.get("question") or "")
        old_answers = [str(a) for a in (item.get("answers") or [])]
        old_comment = str(item.get("comment") or "")

        resolved_term, rows = self.resolve(term)
        if rows:
            readings, selected = self.choose_readings(rows)
            if resolved_term == term:
                self.stats["resolved_exact"] += 1
            else:
                self.stats["resolved_redirect"] += 1
            comment = self.build_comment(selected, term, old_comment)
            if not comment:
                self.stats["empty_comments"] += 1
            answers = readings or old_answers
        else:
            # Término fuera de Jitendex: conservar lecturas existentes y usar Jisho
            self.stats["resolved_fallback"] += 1
            answers = old_answers
            cached = self.fallback.get(term)
            if cached is None:
                results = self.fetch_jisho(term)
                if results is not None:
                    self.fallback[term] = {"jisho": results[:3]}
                    self.fallback_dirty = True
                    cached = self.fallback[term]
            comment = ""
            if cached and cached.get("jisho"):
                comment = format_comment(extract_jisho_glosses(cached["jisho"]))
            if not comment:
                self.stats["unresolved"] += 1
                if old_comment and "content / tag" not in old_comment and not JP_RE.search(old_comment):
                    comment = re.sub(r"\s+", " ", old_comment).strip()[:MAX_COMMENT_LEN]
                else:
                    comment = old_comment

        if answers != old_answers:
            self.stats["answers_changed"] += 1
        if comment != old_comment:
            self.stats["comments_changed"] += 1
        if not comment:
            self.stats["empty_comments"] += 1

        return {
            "question": term,
            "answers": answers,
            "comment": comment,
            "instructions": item.get("instructions") or "Type the reading!",
            "renderAs": item.get("renderAs") or "Image",
        }

    def rebuild_deck(self, path):
        with open(path, encoding="utf-8") as fh:
            deck = json.load(fh)
        rebuilt = [self.rebuild_question(item) for item in deck]
        return rebuilt

    def save_fallback(self):
        if not self.fallback_dirty:
            return
        with open(self.fallback_path, "w", encoding="utf-8") as fh:
            json.dump(self.fallback, fh, ensure_ascii=False, indent=1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", default=DEFAULT_DB)
    parser.add_argument("--quiz-dir", default=DEFAULT_QUIZ_DIR)
    parser.add_argument("--fallback", default=DEFAULT_FALLBACK)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--out-dir", default=None)
    args = parser.parse_args()

    if not os.path.exists(args.db):
        print(f"No existe la base de Jitendex: {args.db}", file=sys.stderr)
        return 1

    rebuilder = QuizRebuilder(args.db, args.fallback)
    paths = sorted(glob.glob(os.path.join(args.quiz_dir, "btv*.json")))
    if not paths:
        print(f"No encontré decks en {args.quiz_dir}", file=sys.stderr)
        return 1

    out_dir = args.out_dir or args.quiz_dir
    if args.out_dir and not args.dry_run:
        os.makedirs(out_dir, exist_ok=True)

    for path in paths:
        name = os.path.basename(path)
        rebuilt = rebuilder.rebuild_deck(path)
        if not args.dry_run:
            target = os.path.join(out_dir, name)
            with open(target, "w", encoding="utf-8") as fh:
                json.dump(rebuilt, fh, ensure_ascii=False, separators=(",", ":"))
                fh.write("\n")
        print(f"{name}: {len(rebuilt)} preguntas")

    rebuilder.save_fallback()
    print(json.dumps(rebuilder.stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
