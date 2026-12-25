#!/usr/bin/env python3
"""Tarjeta PNG de comparativa cara a cara entre dos miembros (/comparar).
Estética Hanny: papel washi, panal, tinta marrón, acentos de rol y marcador de enfrentamientos."""
import sys, os, json, re
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from generate_duel_card import (
    PAPER, PAPER_DARK, INK, INK_SOFT, MUTED, GOLD,
    hex_rgb, mix, serif, mincho, sans, jp_sans, fit, hexagon, draw_hex,
    spaced, spaced_width, SCALE, SDraw, load_avatar
)
from generate_hanny_card import make_canvas, has_jp

W, H = 1200, 880
NUMERIC_VALUE = re.compile(r"^[#0-9%+\-]+$")
MID_DASH = "–"


def truncate(draw, text, font, max_width):
    text = str(text or "")
    if draw.textlength(text, font=font) <= max_width:
        return text
    s = text
    while len(s) > 1 and draw.textlength(s + "…", font=font) > max_width:
        s = s[:-1]
    return s.rstrip() + "…"


def paste_avatar(canvas, avatar_url, username, cx, cy, outer_r, accent):
    accent_deep = mix(accent, INK, 0.38)
    accent_soft = mix(accent, PAPER, 0.78)
    draw = SDraw(canvas)
    draw_hex(draw, cx, cy, outer_r + 8, fill=INK)
    draw_hex(draw, cx, cy, outer_r + 2, fill=accent)
    draw_hex(draw, cx, cy, outer_r - 4, fill=PAPER)
    draw_hex(draw, cx, cy, outer_r - 8, fill=accent_soft)
    ar = outer_r - 14
    avatar = load_avatar(avatar_url)
    if avatar:
        side = min(avatar.width, avatar.height)
        avatar = avatar.crop(((avatar.width - side) // 2, (avatar.height - side) // 2,
                              (avatar.width + side) // 2, (avatar.height + side) // 2))
        avatar = avatar.resize((ar * 2 * SCALE, ar * 2 * SCALE), Image.LANCZOS)
        mask = Image.new("L", (ar * 2 * SCALE, ar * 2 * SCALE), 0)
        md = SDraw(mask)
        md.polygon([(ar + (x - ar), ar + (y - ar)) for (x, y) in hexagon(ar, ar, ar - 2)], fill=255)
        canvas.paste(avatar, ((cx - ar) * SCALE, (cy - ar) * SCALE), mask)
    else:
        initial = (str(username or "?").strip()[:1] or "?").upper()
        draw = SDraw(canvas)
        if has_jp(initial):
            draw.text((cx, cy - 2), initial, font=mincho(56), fill=INK, anchor="mm")
        else:
            draw.text((cx, cy - 3), initial, font=serif(58, 700), fill=INK, anchor="mm")
    return accent_deep


def draw_player_block(canvas, player, cx, accent):
    draw = SDraw(canvas)
    accent_deep = mix(accent, INK, 0.38)
    name = str(player.get("username") or "Alguien")
    role = str(player.get("roleName") or "見習い")
    rating = int(player.get("rating") or 1000)
    rank = player.get("rank")
    total = player.get("totalPlayers")

    # Segundo plano suave para distinguir a cada lado
    draw.ellipse((cx - 236, 100, cx + 236, 294), fill=mix(accent, PAPER, 0.90))
    paste_avatar(canvas, player.get("avatarUrl"), name, cx, 170, 54, accent)
    draw = SDraw(canvas)

    nf = fit(lambda s: mincho(s) if has_jp(name) else serif(s, 650), name, 420, 31, 15, step=1)
    draw.text((cx, 250), truncate(draw, name, nf, 420), font=nf, fill=INK, anchor="mm")

    rank_text = f"#{int(rank)} de {int(total)}" if rank else "sin ranked"
    sub = f"{role} · Elo {rating} · {rank_text}"
    sf = fit(lambda s: jp_sans(s) if has_jp(s) else sans(s, True), sub, 440, 14, 10, step=1)
    # Rol en color, resto en tinta suave
    role_font = jp_sans(14) if has_jp(role) else sans(14, True)
    role_w = draw.textlength(role, font=role_font)
    rest = f" · Elo {rating} · {rank_text}"
    rest_font = sans(14, True)
    rest_w = draw.textlength(rest, font=rest_font)
    if role_w + rest_w > 450:
        sf = fit(lambda s: jp_sans(s) if has_jp(s) else sans(s, True), sub, 450, 14, 10, step=1)
        draw.text((cx, 280), truncate(draw, sub, sf, 450), font=sf, fill=INK_SOFT, anchor="mm")
    else:
        total_w = role_w + rest_w
        start = cx - total_w / 2
        draw.text((start, 280), role, font=role_font, fill=accent_deep, anchor="lm")
        draw.text((start + role_w, 280), rest, font=rest_font, fill=INK_SOFT, anchor="lm")


def draw_split_bar(draw, h2h, accent_a, accent_b):
    total = int(h2h.get("total") or 0)
    if total <= 0:
        return
    x0, x1 = 180, 1020
    y0, y1 = 448, 462
    width = x1 - x0
    draw.rounded_rectangle((x0, y0, x1, y1), radius=7, fill=PAPER_DARK, outline=(*INK, 70), width=1)
    draws = int(h2h.get("draws") or 0)
    wins_a = int(h2h.get("winsA") or 0)
    wins_b = int(h2h.get("winsB") or 0)
    draw_color = mix(MUTED, PAPER_DARK, 0.25)
    cursor = 0
    for count, color in ((wins_a, accent_a), (draws, draw_color), (wins_b, accent_b)):
        if count <= 0:
            continue
        sx = x0 + width * cursor / total
        ex = x0 + width * (cursor + count) / total
        cursor += count
        if ex - sx < 2:
            ex = sx + 2
        draw.rounded_rectangle((sx, y0, min(ex, x1), y1), radius=7, fill=color)


def render_rows(draw, rows, accent_a, accent_b):
    accent_a_deep = mix(accent_a, INK, 0.38)
    accent_b_deep = mix(accent_b, INK, 0.38)
    spaced(draw, W / 2, 494, "COMPARATIVA", sans(10, True), MUTED, spacing=3.0, anchor="m")
    draw.line((150, 510, 1050, 510), fill=(*GOLD, 130), width=1)
    start_y, step = 530, 33
    for i, row in enumerate(rows):
        y = start_y + i * step
        if i > 0:
            draw.line((170, y - step / 2, 1030, y - step / 2), fill=(*INK, 22), width=1)
        spaced(draw, W / 2, y - 7, str(row.get("label") or ""), sans(10, True), MUTED, spacing=2.0, anchor="m")
        for side, anchor_x, anchor, accent_deep in (("a", 500, "rm", accent_a_deep), ("b", 700, "lm", accent_b_deep)):
            value = str(row.get(side) or "—")
            better = row.get("better")
            font = serif(26, 680) if NUMERIC_VALUE.match(value) else sans(16, True)
            font = fit(lambda s: (serif(s, 680) if NUMERIC_VALUE.match(value) else sans(s, True)), value, 230, 26 if NUMERIC_VALUE.match(value) else 16, 12)
            if better == side:
                color = accent_deep
            elif better in ("a", "b"):
                color = INK_SOFT
            else:
                color = INK
            draw.text((anchor_x, y), value, font=font, fill=color, anchor=anchor)
            if better == side:
                w = draw.textlength(value, font=font)
                hx = (anchor_x - w - 16) if side == "a" else (anchor_x + w + 16)
                hex_fill = accent_a if side == "a" else accent_b
                draw_hex(draw, hx, y, 4.5, fill=hex_fill, outline=INK, width=1)


def recent_summary_text(h2h, a_name, b_name):
    parts = []
    streak = h2h.get("currentStreak") or {}
    if streak.get("player") and int(streak.get("count") or 0) > 0:
        who = a_name if streak["player"] == "a" else b_name
        parts.append(f"Racha H2H: {who} +{int(streak['count'])}")
    big = h2h.get("biggestWin")
    if big:
        who = a_name if big.get("player") == "a" else b_name
        hi = max(int(big.get("scoreA") or 0), int(big.get("scoreB") or 0))
        lo = min(int(big.get("scoreA") or 0), int(big.get("scoreB") or 0))
        deck = f" · {str(big.get('deck') or '').upper()}" if big.get("deck") else ""
        parts.append(f"Mayor paliza: {who} {hi}–{lo}{deck}")
    return " · ".join(parts)


def draw_breakdown_text(h2h):
    ranked = h2h.get("ranked") or {}
    casual = h2h.get("casual") or {}
    parts = []
    if int(ranked.get("total") or 0) > 0:
        parts.append(f"Ranked {int(ranked.get('winsA') or 0)}–{int(ranked.get('winsB') or 0)}")
    if int(casual.get("total") or 0) > 0:
        parts.append(f"Casual {int(casual.get('winsA') or 0)}–{int(casual.get('winsB') or 0)}")
    return " · ".join(parts)


def build_compare(data):
    a = data.get("a") or {}
    b = data.get("b") or {}
    h2h = data.get("h2h") or {}
    rows = data.get("rows") or []

    accent_a = hex_rgb(a.get("accent"), (201, 154, 46))
    accent_b = hex_rgb(b.get("accent"), (201, 154, 46))
    # Si ambos tienen el mismo rol/acento, B usa un tono azulado para distinguir el marcador.
    if accent_b == accent_a:
        accent_b = (74, 130, 166)
    accent_a_deep = mix(accent_a, INK, 0.38)
    accent_b_deep = mix(accent_b, INK, 0.38)

    canvas, draw, accent, accent_soft, accent_deep = make_canvas(accent_a, seed=97, width=W, height=H)

    # ── Cabecera ───────────────────────────────────────────────────────────
    draw_hex(draw, 70, 54, 20, fill=accent_a, outline=INK, width=3)
    draw_hex(draw, 70, 54, 11, fill=PAPER, outline=accent_a_deep, width=1)
    draw_hex(draw, 70, 54, 4.5, fill=accent_a_deep)
    draw.text((102, 26), "Cara a cara", font=serif(32, 680), fill=INK)
    spaced(draw, 104, 70, "BTV · KOTOBA DUELS · COMPARAR MIEMBROS", sans(11, True), MUTED, spacing=2.4)
    spaced(draw, W - 64, 44, "ENFRENTAMIENTOS", sans(12, True), MUTED, spacing=3.0, anchor="r")
    draw.line((64, 96, W - 64, 96), fill=(*GOLD, 150), width=1)

    # ── Jugadores ──────────────────────────────────────────────────────────
    draw_player_block(canvas, a, 300, accent_a)
    draw_player_block(canvas, b, 900, accent_b)
    draw = SDraw(canvas)

    # Emblema VS central
    draw_hex(draw, 600, 162, 46, fill=mix(GOLD, PAPER, 0.86), outline=(*GOLD, 180), width=2)
    draw_hex(draw, 600, 162, 38, fill=None, outline=(*INK, 60), width=1)
    vs_font = serif(38, 700)
    draw.text((600, 160), "VS", font=vs_font, fill=INK, anchor="mm")
    spaced(draw, 600, 218, "CARA A CARA", sans(10, True), MUTED, spacing=2.6, anchor="m")

    # ── Marcador de enfrentamientos ────────────────────────────────────────
    total = int(h2h.get("total") or 0)
    wins_a = int(h2h.get("winsA") or 0)
    wins_b = int(h2h.get("winsB") or 0)
    draws = int(h2h.get("draws") or 0)
    band_y0, band_y1 = 300, 430
    draw.rounded_rectangle((120, band_y0, W - 120, band_y1), radius=24,
                           fill=mix(GOLD, PAPER, 0.88), outline=(*GOLD, 170), width=2)

    draw_hex(draw, 300, 318, 4.5, fill=accent_a, outline=INK, width=1)
    draw_hex(draw, 900, 318, 4.5, fill=accent_b, outline=INK, width=1)

    num_font_a = fit(lambda s: serif(s, 700), str(wins_a), 220, 82, 40, step=2)
    num_font_b = fit(lambda s: serif(s, 700), str(wins_b), 220, 82, 40, step=2)
    draw.text((300, 352), str(wins_a), font=num_font_a, fill=accent_a_deep, anchor="mm")
    draw.text((900, 352), str(wins_b), font=num_font_b, fill=accent_b_deep, anchor="mm")
    spaced(draw, 300, 404, "VICTORIAS", sans(10, True), MUTED, spacing=2.2, anchor="m")
    spaced(draw, 900, 404, "VICTORIAS", sans(10, True), MUTED, spacing=2.2, anchor="m")

    if total > 0:
        draw.text((600, 346), "—", font=serif(54, 650), fill=MUTED, anchor="mm")
        duel_word = "duelo" if total == 1 else "duelos"
        cap = f"de {total} {duel_word}"
        if draws > 0:
            cap += f" · {draws} empate" + ("s" if draws != 1 else "")
        cf = fit(lambda s: sans(s, True), cap, 240, 13, 10, step=1)
        draw.text((600, 398), cap, font=cf, fill=INK_SOFT, anchor="mm")
        draw_split_bar(draw, h2h, accent_a, accent_b)
        # Leyenda bajo la barra
        left_label = f"{wins_a} victoria" + ("s" if wins_a != 1 else "")
        right_label = f"{wins_b} victoria" + ("s" if wins_b != 1 else "")
        draw.text((180, 474), left_label, font=sans(12, True), fill=accent_a_deep, anchor="lm")
        center_label = f"{draws} empate" + ("s" if draws != 1 else "")
        draw.text((600, 474), center_label, font=sans(12, True), fill=INK_SOFT if draws else MUTED, anchor="mm")
        draw.text((1020, 474), right_label, font=sans(12, True), fill=accent_b_deep, anchor="rm")
    else:
        draw.text((600, 344), "Aún no se enfrentan", font=serif(26, 640), fill=INK_SOFT, anchor="mm")
        draw.text((600, 396), "sin enfrentamientos directos", font=sans(13, True), fill=MUTED, anchor="mm")

    # ── Tabla comparativa ──────────────────────────────────────────────────
    render_rows(draw, rows, accent_a, accent_b)

    # ── Últimos enfrentamientos ────────────────────────────────────────────
    draw.line((64, 730, W - 64, 730), fill=(*GOLD, 120), width=1)
    title_text = "ÚLTIMOS ENFRENTAMIENTOS"
    spaced(draw, 64, 741, title_text, sans(10, True), MUTED, spacing=2.2)
    title_full_w = 64 + spaced_width(draw, title_text, sans(10, True), 2.2) + 20
    breakdown = draw_breakdown_text(h2h)
    right_edge = W - 64
    if breakdown:
        bf = sans(12, True)
        bw = draw.textlength(breakdown, font=bf)
        draw.text((right_edge, 740), breakdown, font=bf, fill=INK_SOFT, anchor="ra")
        right_edge -= bw + 24
    summary = recent_summary_text(h2h, str(a.get("username") or "A"), str(b.get("username") or "B"))
    if summary:
        sf = sans(12)
        available = max(80, right_edge - title_full_w)
        draw.text((right_edge, 740), truncate(draw, summary, sf, available), font=sf, fill=MUTED, anchor="ra")

    recent = h2h.get("recent") or []
    if not recent:
        draw.text((W / 2, 788), "Todavía no se han enfrentado.", font=serif(24, 640), fill=INK_SOFT, anchor="mm")
        draw.text((W / 2, 822), "Rétalos con /duelo retar para abrir su historial.", font=sans(13, True), fill=MUTED, anchor="mm")
    else:
        name_a = str(a.get("username") or "A")
        name_b = str(b.get("username") or "B")
        name_font_a = fit(lambda s: jp_sans(s) if has_jp(name_a) else sans(s, True), name_a, 170, 15, 10, step=1)
        name_font_b = fit(lambda s: jp_sans(s) if has_jp(name_b) else sans(s, True), name_b, 170, 15, 10, step=1)
        for i, item in enumerate(recent[:3]):
            y = 768 + i * 28
            draw_hex(draw, 76, y, 4, fill=GOLD)
            mode_label = "Ranked" if item.get("mode") == "ranked" else "Casual"
            deck_label = str(item.get("deck") or "").upper() or "BTV"
            players = int(item.get("playersCount") or 2)
            left = f"{item.get('dateText') or '—'} · {mode_label} · {deck_label}"
            if players > 2:
                left += f" · {players} jug."
            draw.text((92, y), left, font=sans(12, True), fill=MUTED, anchor="lm")

            winner = item.get("winner")
            score_text = f"  {int(item.get('scoreA') or 0)} {MID_DASH} {int(item.get('scoreB') or 0)}  "
            score_font = sans(15, True)
            score_w = draw.textlength(score_text, font=score_font)
            a_w = draw.textlength(name_a, font=name_font_a)
            b_w = draw.textlength(name_b, font=name_font_b)
            total_w = a_w + score_w + b_w
            sx = W - 64 - total_w
            color_a = accent_a_deep if winner == "a" else (INK_SOFT if winner == "draw" else MUTED)
            color_b = accent_b_deep if winner == "b" else (INK_SOFT if winner == "draw" else MUTED)
            draw.text((sx, y), name_a, font=name_font_a, fill=color_a, anchor="lm")
            draw.text((sx + a_w + score_w / 2, y), score_text, font=score_font, fill=INK, anchor="mm")
            draw.text((sx + a_w + score_w, y), name_b, font=name_font_b, fill=color_b, anchor="lm")

    # ── Pie ────────────────────────────────────────────────────────────────
    draw.line((64, 841, W - 64, 841), fill=(*GOLD, 110), width=1)
    spaced(draw, 64, 847, "BTV · HANNY DUELS · CARA A CARA", sans(9, True), MUTED, spacing=2.2)
    draw.text((W - 64, 846), "comparar · /comparar", font=sans(11), fill=MUTED, anchor="ra")

    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(data.get("outputPath"), "PNG")
    print("Success")


if __name__ == "__main__":
    payload = json.loads(sys.argv[1])
    build_compare(payload)
