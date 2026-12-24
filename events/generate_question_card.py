#!/usr/bin/env python3
"""Imagen de pregunta del quiz nativo: palabra grande + marcador en esquinas (1-4 jugadores)."""
import sys, os, json, math
from PIL import Image, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from generate_duel_card import (
    PAPER, PAPER_DARK, INK, INK_SOFT, MUTED, GOLD,
    hex_rgb, mix, serif, sans, jp_sans, fit, hexagon, draw_hex, spaced, SDraw
)
from generate_hanny_card import make_canvas, has_jp

W, H = 1200, 630
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FONTS_DIR = os.path.normpath(os.path.join(BASE_DIR, "..", "fonts"))
WORD_FONT = os.path.join(FONTS_DIR, "ShipporiMincho-Bold.ttf")
WORD_FONT_FALLBACK = os.path.join(FONTS_DIR, "NotoSansJP-Medium.ttf")


def load_font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.truetype(WORD_FONT_FALLBACK, size)


def fit_word(draw, text, max_width=1040, start=220, minimum=72):
    size = start
    while size > minimum:
        f = load_font(WORD_FONT, int(size))
        if draw.textlength(text, font=f) <= max_width:
            return f
        size -= 4
    return load_font(WORD_FONT, minimum)


def truncate(draw, text, font, max_width):
    text = str(text or "")
    if draw.textlength(text, font=font) <= max_width:
        return text
    s = text
    while len(s) > 1 and draw.textlength(s + "…", font=font) > max_width:
        s = s[:-1]
    return s.rstrip() + "…"


def chip_positions(count):
    # (x, y) de la esquina superior izquierda de cada chip
    cw, ch = 264, 66
    left, right = 54, W - 54 - cw
    top, bottom = 88, 498
    if count <= 1:
        return [(left, top)]
    if count == 2:
        return [(left, top), (right, top)]
    if count == 3:
        return [(left, top), (right, top), (left, bottom)]
    return [(left, top), (right, top), (left, bottom), (right, bottom)]


def draw_player_chip(draw, x, y, w, h, player, accent_default, score_limit=0):
    name = str(player.get("name") or "Jugador")
    score = int(player.get("score") or 0)
    score_text = f"{score}/{int(score_limit)}" if score_limit else str(score)
    accent = hex_rgb(player.get("accent"), accent_default)
    accent_deep = mix(accent, INK, 0.38)
    leader = bool(player.get("leader"))

    fill = mix(accent, PAPER, 0.78 if leader else 0.86)
    outline = GOLD if leader else (*accent_deep, 150)
    draw.rounded_rectangle((x, y, x + w, y + h), radius=16, fill=fill,
                           outline=outline, width=3 if leader else 2)

    # Hexágono con inicial / marca
    cx, cy = x + 32, y + h / 2
    draw_hex(draw, cx, cy, 16, fill=accent, outline=INK, width=2)
    initial = (name.strip()[:1] or "?").upper()
    if has_jp(initial):
        draw.text((cx, cy - 1), initial, font=load_font(WORD_FONT, 15), fill=(255, 252, 244), anchor="mm")
    else:
        draw.text((cx, cy - 1), initial, font=sans(13, True), fill=(255, 252, 244), anchor="mm")

    # Nombre
    name_font = fit(lambda s: load_font(WORD_FONT, int(s)) if has_jp(name) else serif(s, 650),
                    name, w - 145, 24, 12)
    draw.text((x + 58, y + h / 2 - 1), truncate(draw, name, name_font, w - 145),
              font=name_font, fill=INK, anchor="lm")

    # Puntos a la derecha (x/total si hay meta)
    if score_limit:
        score_font = fit(lambda s: serif(s, 700), score_text, 68, 28, 15)
    else:
        score_font = fit(lambda s: serif(s, 700), str(score), 58, 34, 20)
    draw.text((x + w - 18, y + h / 2 - 3), score_text, font=score_font, fill=accent_deep, anchor="rm")
    draw.text((x + w - 18, y + h - 12), "PTS", font=sans(8, True), fill=MUTED, anchor="rm")

    if leader:
        draw.text((x + 58, y + 9), "LÍDER", font=sans(8, True), fill=GOLD, anchor="lm")


REVEAL_GREEN = (42, 122, 78)
REVEAL_RED = (172, 56, 50)


def build_question(data):
    answer = str(data.get("answer") or "").strip()
    result = str(data.get("result") or "").strip().lower()
    revealed = bool(answer and result in ("correct", "wrong"))
    if revealed:
        accent = REVEAL_GREEN if result == "correct" else REVEAL_RED
    else:
        accent = hex_rgb(data.get("accent"), (201, 154, 46))
    canvas, draw, accent, accent_soft, accent_deep = make_canvas(accent, seed=67)
    if revealed:
        # Teñir suavemente el papel y el panal existentes, sin añadir cajas.
        tint = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        td = SDraw(tint)
        td.rectangle((0, 0, W, H), fill=(*accent, 16))
        td.ellipse((-180, -200, 520, 340), fill=(*accent, 44))
        td.ellipse((720, 320, 1420, 860), fill=(*accent, 40))
        canvas = Image.alpha_composite(canvas, tint)
        draw = SDraw(canvas)
    word = answer if revealed else str(data.get("question") or "")
    deck_label = str(data.get("deckLabel") or "BTV").upper()
    sudden = bool(data.get("suddenDeath"))
    time_limit = data.get("timeLimit")
    score_limit = int(data.get("scoreLimit") or 0)
    players = list(data.get("players") or [])

    # Cabecera
    spaced(draw, 64, 38, f"BTV QUIZ · {deck_label}", sans(12, True), MUTED, spacing=3.0)
    if revealed:
        right = "RESPUESTA"
        right_color = accent_deep
    else:
        right = "MUERTE SÚBITA" if sudden else "LECTURA"
        right_color = (158, 62, 62) if sudden else MUTED
    spaced(draw, W - 64, 38, right, sans(12, True), right_color, spacing=3.0, anchor="r")
    draw.line((64, 70, W - 64, 70), fill=(*accent_deep, 120) if revealed else (*GOLD, 150), width=1)

    # Palabra protagonista (centro, sin chocar con los marcadores)
    word_font = fit_word(draw, word)
    cy = 296
    # Sombra muy suave (color mezclado con el papel, sin alpha que se vuelva oscura al convertir a RGB).
    shadow_color = mix(accent if revealed else INK, PAPER, 0.86)
    draw.text((W / 2 + 2, cy + 3), word, font=word_font, fill=shadow_color, anchor="mm")
    draw.text((W / 2, cy), word, font=word_font, fill=accent_deep if revealed else INK, anchor="mm")

    half = min(390, max(140, draw.textlength(word, font=word_font) / 2))
    draw.line((W / 2 - half, 448, W / 2 + half, 448), fill=(*accent, 230), width=3)
    for dx in (-half - 18, half + 18):
        cx, cyh, r = W / 2 + dx, 448, 6
        pts = [(cx + r * math.cos(math.radians(60 * i - 30)),
                cyh + r * math.sin(math.radians(60 * i - 30))) for i in range(6)]
        draw.polygon(pts, fill=accent)

    # Marcador en las esquinas
    max_score = max([int(p.get("score") or 0) for p in players], default=0)
    enriched = []
    for p in players:
        item = dict(p)
        item["leader"] = max_score > 0 and int(p.get("score") or 0) == max_score
        enriched.append(item)
    positions = chip_positions(len(enriched))
    for (x, y), player in zip(positions, enriched):
        draw_player_chip(draw, x, y, 264, 66, player, accent, score_limit)

    # Pie / instrucción
    if revealed:
        footer = "¡Respuesta correcta!" if result == "correct" else "Sin respuesta correcta"
        footer_color = accent_deep
    elif sudden:
        footer = f"⚡ Muerte súbita · {int(time_limit / 1000) if time_limit else 8}s para responder"
        footer_color = (158, 62, 62)
    else:
        footer = "Responde con la lectura en hiragana, katakana o romaji"
        footer_color = INK_SOFT
    draw.text((W / 2, 518), footer, font=sans(17, True), fill=footer_color, anchor="mm")
    spaced(draw, 64, 592, "BtV · HONEY QUIZ ENGINE", sans(10, True), MUTED, spacing=2.4)
    draw.text((W - 64, 590), "kana / romaji válido", font=sans(12), fill=MUTED, anchor="ra")

    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(data.get("outputPath"), "PNG")


if __name__ == "__main__":
    payload = json.loads(sys.argv[1])
    build_question(payload)
    print("Success")
