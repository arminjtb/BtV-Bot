#!/usr/bin/env python3
"""Tarjeta de perfil Hanny (/perfil): nivel, siguiente rol, Elo/ranking de duelos y datos sociales."""
import sys, os, json, math
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from generate_duel_card import (
    PAPER, PAPER_DARK, INK, INK_SOFT, MUTED, GOLD,
    hex_rgb, mix, serif, mincho, sans, jp_sans, fit, hexagon, draw_hex,
    spaced, spaced_width, SCALE, SDraw, load_avatar
)
from generate_hanny_card import make_canvas, has_jp

W, H = 1200, 630
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FONTS_DIR = os.path.normpath(os.path.join(BASE_DIR, "..", "fonts"))
SHIPPORI = os.path.join(FONTS_DIR, "ShipporiMincho-Bold.ttf")


def font_file(path, size):
    try:
        return ImageFont.truetype(path, int(size))
    except Exception:
        return ImageFont.truetype(os.path.join(FONTS_DIR, "DejaVuSans-Bold.ttf"), int(size))


def truncate(draw, text, font, max_width):
    text = str(text or "")
    if draw.textlength(text, font=font) <= max_width:
        return text
    s = text
    while len(s) > 1 and draw.textlength(s + "…", font=font) > max_width:
        s = s[:-1]
    return s.rstrip() + "…"


def paste_avatar(canvas, avatar_url, username, cx, cy, outer_r=86, accent=None):
    accent = accent or hex_rgb("#C99A2E")
    accent_deep = mix(accent, INK, 0.38)
    accent_soft = mix(accent, PAPER, 0.78)
    draw = SDraw(canvas)
    draw_hex(draw, cx, cy, outer_r + 8, fill=INK)
    draw_hex(draw, cx, cy, outer_r + 2, fill=accent)
    draw_hex(draw, cx, cy, outer_r - 4, fill=PAPER)
    draw_hex(draw, cx, cy, outer_r - 8, fill=accent_soft)
    ar = outer_r - 14
    av = load_avatar(avatar_url)
    if av:
        side = min(av.width, av.height)
        av = av.crop(((av.width - side) // 2, (av.height - side) // 2,
                      (av.width + side) // 2, (av.height + side) // 2))
        av = av.resize((ar * 2 * SCALE, ar * 2 * SCALE), Image.LANCZOS)
        mask = Image.new("L", (ar * 2 * SCALE, ar * 2 * SCALE), 0)
        md = SDraw(mask)
        md.polygon([(ar + (x - ar), ar + (y - ar)) for (x, y) in hexagon(ar, ar, ar - 2)], fill=255)
        canvas.paste(av, ((cx - ar) * SCALE, (cy - ar) * SCALE), mask)
    else:
        initial = (str(username or "?").strip()[:1] or "?").upper()
        draw = SDraw(canvas)
        if has_jp(initial):
            draw.text((cx, cy - 2), initial, font=mincho(66), fill=INK, anchor="mm")
        else:
            draw.text((cx, cy - 3), initial, font=serif(70, 700), fill=INK, anchor="mm")
    return accent, accent_deep


def build_profile(data):
    accent = hex_rgb(data.get("accent"), "#C99A2E")
    canvas, draw, accent, accent_soft, accent_deep = make_canvas(accent, seed=73)

    # Cabecera
    draw_hex(draw, 66, 54, 19, fill=accent, outline=INK, width=3)
    draw_hex(draw, 66, 54, 10, fill=PAPER, outline=accent_deep, width=1)
    draw_hex(draw, 66, 54, 4.2, fill=accent_deep)
    draw.text((96, 28), "Perfil Hanny", font=mincho(31) if has_jp("Perfil Hanny") else serif(31, 680), fill=INK)
    spaced(draw, 98, 70, "BTV · CLUB DE INMERSIÓN · HANNY LEVEL", sans(11, True), MUTED, spacing=2.4)
    spaced(draw, W - 64, 44, "BTV", sans(12, True), MUTED, spacing=3.0, anchor="r")
    draw.line((64, 96, W - 64, 96), fill=(*GOLD, 150), width=1)

    # ── Columna izquierda ──────────────────────────────────────────────────
    paste_avatar(canvas, data.get("avatarUrl"), data.get("username"), 196, 206, 84, accent)
    draw = SDraw(canvas)
    name = str(data.get("username") or "Alguien")
    nf = fit(lambda s: font_file(SHIPPORI, int(s)) if has_jp(name) else serif(s, 650), name, 320, 34, 16)
    draw.text((196, 332), truncate(draw, name, nf, 320), font=nf, fill=INK, anchor="mm")

    role = str(data.get("roleName") or "見習い")
    rf = fit(lambda s: mincho(s), role, 300, 28, 14)
    draw.text((196, 374), role, font=rf, fill=accent_deep, anchor="mm")
    rw = draw.textlength(role, font=rf)
    draw.line((196 - rw / 2 - 38, 374, 196 - rw / 2 - 12, 374), fill=(*GOLD, 180), width=1)
    draw.line((196 + rw / 2 + 12, 374, 196 + rw / 2 + 38, 374), fill=(*GOLD, 180), width=1)

    # Progreso Hanny: 9 hexágonos
    level = max(0, min(9, int(data.get("level") or 0)))
    hex_start_x = 196 - (8 * 27) / 2
    for i in range(9):
        cx = hex_start_x + i * 27
        cy = 430
        if i < level:
            draw_hex(draw, cx, cy, 12, fill=accent, outline=INK, width=2)
            draw_hex(draw, cx, cy, 6, fill=PAPER)
        else:
            draw_hex(draw, cx, cy, 12, fill=PAPER_DARK, outline=(*INK, 70), width=1)
    spaced(draw, 196, 458, f"NIVEL HANNY {level}/9", sans(10, True), MUTED, spacing=2.2, anchor="m")
    next_role = str(data.get("nextRoleName") or "")
    next_text = "¡Nivel máximo!" if level >= 9 else f"Siguiente: {next_role}" if next_role else "Siguiente: —"
    nrf = jp_sans(15) if has_jp(next_text) else sans(14, True)
    draw.text((196, 492), truncate(draw, next_text, nrf, 330), font=nrf, fill=INK_SOFT, anchor="mm")

    # ── Columna derecha: Elo / ranking / stats ─────────────────────────────
    x0, x1 = 392, 1140
    rating = int(data.get("rating") or 1000)
    peak = int(data.get("peak") or rating)
    rank = data.get("rank")
    total = data.get("totalPlayers")
    ranked_played = int(data.get("games") or 0) > 0

    spaced(draw, x0, 112, "ELO ACTUAL", sans(11, True), MUTED, spacing=3.0)
    elo_font = fit(lambda s: serif(s, 700), str(rating), 360, 112, 48, step=2)
    draw.text((x0 - 3, 116), str(rating), font=elo_font, fill=INK)
    elo_w = draw.textlength(str(rating), font=elo_font)
    draw.line((x0, 246, x0 + min(elo_w, 280), 246), fill=(*accent, 230), width=3)
    draw.text((x0 + 2, 258), f"PICO  {peak}", font=sans(13, True), fill=INK_SOFT)

    vline_x = 800
    draw.line((vline_x, 112, vline_x, 246), fill=(*GOLD, 110), width=1)
    draw_hex(draw, vline_x + 20, 118, 5, fill=accent)
    spaced(draw, x1, 112, "PUESTO EN DUELOS", sans(11, True), MUTED, spacing=3.0, anchor="r")
    if ranked_played and rank:
        rank_text = f"#{int(rank)}"
        sub_text = f"de {int(total)}" if total else "en el ranking"
    elif ranked_played:
        rank_text = "—"
        sub_text = "fuera del top"
    else:
        rank_text = "—"
        sub_text = "sin partidas ranked"
    rank_font = fit(lambda s: serif(s, 700), rank_text, 220, 76, 34)
    draw.text((x1, 180), rank_text, font=rank_font, fill=INK, anchor="rm")
    draw.text((x1, 226), sub_text, font=sans(14), fill=MUTED, anchor="rm")

    draw.line((x0, 288, x1, 288), fill=(*GOLD, 110), width=1)

    # Fila 1: récord de duelos
    games = int(data.get("games") or 0)
    wins = int(data.get("wins") or 0)
    losses = int(data.get("losses") or 0)
    draws = int(data.get("draws") or 0)
    stats = [
        ("PARTIDAS", str(games), INK),
        ("VICTORIAS", str(wins), mix(accent_deep, (40, 110, 70), 0.35)),
        ("DERROTAS", str(losses), mix(accent_deep, (150, 50, 50), 0.35)),
        ("EMPATES", str(draws), INK_SOFT),
    ]
    col_w = (x1 - x0) / 4
    for i, (label, value, color) in enumerate(stats):
        cx0 = x0 + i * col_w
        if i > 0:
            draw.line((cx0, 304, cx0, 372), fill=(*INK, 32), width=1)
        spaced(draw, cx0 + 16, 302, label, sans(10, True), MUTED, spacing=2.2)
        draw.text((cx0 + 14, 322), value, font=serif(42, 650), fill=color)
        draw_hex(draw, cx0 + 22, 378, 3.0, fill=(*accent, 190))

    # Fila 2: racha, mejor racha, winrate, cumpleaños
    winrate = round(wins / games * 100) if games > 0 else 0
    streak = int(data.get("streak") or 0)
    streak_text = f"+{streak}" if streak > 0 else str(streak)
    best_streak = int(data.get("bestStreak") or 0)
    birthday = str(data.get("birthdayText") or "Sin registrar")
    row2 = [
        ("RACHA", streak_text, accent_deep if streak > 0 else INK_SOFT),
        ("MEJOR RACHA", f"+{best_streak}", INK_SOFT),
        ("WINRATE", f"{winrate}%", accent_deep),
        ("CUMPLEAÑOS", birthday, INK_SOFT),
    ]
    for i, (label, value, color) in enumerate(row2):
        cx0 = x0 + i * col_w
        if i > 0:
            draw.line((cx0, 400, cx0, 474), fill=(*INK, 28), width=1)
        spaced(draw, cx0 + 16, 398, label, sans(10, True), MUTED, spacing=2.2)
        if label == "CUMPLEAÑOS":
            vf = jp_sans(17) if has_jp(value) else sans(17, True)
            draw.text((cx0 + 16, 430), truncate(draw, value, vf, col_w - 32), font=vf, fill=color, anchor="lm")
        else:
            draw.text((cx0 + 14, 416), value, font=serif(34, 650), fill=color)
        draw_hex(draw, cx0 + 22, 476, 3.0, fill=(*accent, 170))

    # Nota de miembro desde
    draw.rounded_rectangle((x0, 494, x1, 548), radius=16, fill=mix(accent, PAPER, 0.86),
                           outline=(*GOLD, 120), width=1)
    joined = str(data.get("joinedText") or "—")
    spaced(draw, x0 + 18, 506, "MIEMBRO DESDE", sans(9, True), MUTED, spacing=2.0)
    jf = jp_sans(16) if has_jp(joined) else sans(16, True)
    draw.text((x0 + 18, 524), truncate(draw, joined, jf, x1 - x0 - 96), font=jf, fill=INK, anchor="lm")
    draw_hex(draw, x1 - 32, 521, 9, fill=accent, outline=INK, width=2)
    draw_hex(draw, x1 - 32, 521, 4, fill=PAPER)

    # Pie
    draw.line((64, 566, W - 64, 566), fill=(*GOLD, 110), width=1)
    spaced(draw, 64, 578, "BTV · HANNY PROFILE", sans(10, True), MUTED, spacing=2.2)
    draw.text((W - 64, 576), "inmersión · quizzes · duelos", font=sans(12), fill=MUTED, anchor="ra")

    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(data.get("outputPath"), "PNG")
    print("Success")


if __name__ == "__main__":
    payload = json.loads(sys.argv[1])
    build_profile(payload)
