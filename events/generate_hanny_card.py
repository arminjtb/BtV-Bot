#!/usr/bin/env python3
"""Tarjetas Hanny para rankings y listas: /duelo ranking, /ranking, /mis-personajes, /inmersion-activa."""
import sys, os, json, math, random
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from generate_duel_card import (
    PAPER, PAPER_DARK, INK, INK_SOFT, MUTED, GOLD,
    hex_rgb, mix, serif, mincho, sans, jp_sans, fit, hexagon, draw_hex, spaced,
    SCALE, SDraw
)

W, H = 1200, 630


def truncate(draw, text, font, max_width):
    text = str(text or "")
    if draw.textlength(text, font=font) <= max_width:
        return text
    s = text
    while len(s) > 1 and draw.textlength(s + "…", font=font) > max_width:
        s = s[:-1]
    return s.rstrip() + "…"


def has_jp(text):
    return any(ord(ch) > 0x2e80 for ch in str(text or ""))


def name_font(text, size, max_width, draw):
    maker = (lambda s: mincho(s)) if has_jp(text) else (lambda s: serif(s, 620))
    f = fit(maker, str(text), max_width, size, 13)
    return f


def make_canvas(accent, seed=11, width=None, height=None):
    cw = int(width or W)
    ch = int(height or H)
    accent_soft = mix(accent, PAPER, 0.74)
    accent_deep = mix(accent, INK, 0.38)
    canvas = Image.new("RGBA", (cw * SCALE, ch * SCALE), (*PAPER, 255))
    rng = random.Random(seed)

    tex = Image.new("RGBA", (cw * SCALE, ch * SCALE), (0, 0, 0, 0))
    td = SDraw(tex)
    for _ in range(int(2400 * cw * ch / (W * H))):
        x, y = rng.uniform(0, cw), rng.uniform(0, ch)
        r = rng.choice([0.6, 0.7, 0.9, 1.2])
        tone = rng.choice([(120, 96, 66, 14), (255, 255, 255, 22), (184, 140, 62, 12)])
        td.ellipse((x - r, y - r, x + r, y + r), fill=tone)
    for _ in range(int(40 * cw * ch / (W * H))):
        x, y = rng.uniform(0, cw), rng.uniform(0, ch)
        ln = rng.uniform(18, 64)
        td.line((x, y, x + ln, y + rng.uniform(-2, 2)), fill=(143, 110, 70, 15), width=1)
    canvas = Image.alpha_composite(canvas, tex)

    honey = Image.new("RGBA", (cw * SCALE, ch * SCALE), (0, 0, 0, 0))
    hd = SDraw(honey)
    r = 36
    dx = math.sqrt(3) * r
    dy = 1.5 * r
    for row in range(-1, int(ch / dy) + 2):
        for col in range(-1, int(cw / dx) + 2):
            cx = col * dx + (dx / 2 if row % 2 else 0)
            cy = row * dy
            pts = hexagon(cx, cy, r)
            hd.line(pts + [pts[0]], fill=(170, 136, 86, 24), width=1)
    canvas = Image.alpha_composite(canvas, honey)

    wash = Image.new("RGBA", (cw * SCALE, ch * SCALE), (0, 0, 0, 0))
    wd = SDraw(wash)
    wd.ellipse((-150, -170, 380, 230), fill=(*accent, 26))
    wd.ellipse((cw - 300, ch - 210, cw + 200, ch + 180), fill=(*accent, 22))
    canvas = Image.alpha_composite(canvas, wash)

    frame = Image.new("RGBA", (cw * SCALE, ch * SCALE), (0, 0, 0, 0))
    fd = SDraw(frame)
    fd.rounded_rectangle((18, 18, cw - 18, ch - 18), radius=22, outline=(*INK, 210), width=2)
    fd.rounded_rectangle((27, 27, cw - 27, ch - 27), radius=16, outline=(*GOLD, 150), width=1)
    for (cx, cy) in [(18, 18), (cw - 18, 18), (18, ch - 18), (cw - 18, ch - 18)]:
        draw_hex(fd, cx, cy, 9, fill=PAPER, outline=INK, width=2)
        draw_hex(fd, cx, cy, 3.5, fill=GOLD)
    canvas = Image.alpha_composite(canvas, frame)

    draw = SDraw(canvas)
    return canvas, draw, accent, accent_soft, accent_deep


def draw_header(draw, title, subtitle, right_label, accent, accent_deep):
    # Hexágono con gota de miel
    draw_hex(draw, 70, 66, 20, fill=accent, outline=INK, width=3)
    draw_hex(draw, 70, 66, 11, fill=PAPER, outline=accent_deep, width=1)
    draw_hex(draw, 70, 66, 4.5, fill=accent_deep)
    title_font = mincho(31) if has_jp(title) else serif(33, 680)
    draw.text((102, 38), title, font=title_font, fill=INK)
    spaced(draw, 104, 78, subtitle, jp_sans(11) if has_jp(subtitle) else sans(11, True), MUTED, spacing=2.4)
    spaced(draw, W - 70, 50, right_label, sans(11, True), MUTED, spacing=2.8, anchor="r")
    draw.line((64, 104, W - 64, 104), fill=(*GOLD, 150), width=1)


def draw_footer(draw, left_text, right_text, accent):
    draw.line((64, 582, W - 64, 582), fill=(*GOLD, 110), width=1)
    spaced(draw, 64, 597, left_text, sans(11, True), MUTED, spacing=2.2)
    draw.text((W - 64, 595), right_text, font=sans(13), fill=MUTED, anchor="ra")


def rank_hex(draw, cx, cy, r, rank, accent):
    if rank == 1:
        fill, text_fill = accent, INK
    elif rank == 2:
        fill, text_fill = (196, 190, 178), INK
    elif rank == 3:
        fill, text_fill = (192, 137, 96), (255, 250, 240)
    else:
        fill, text_fill = PAPER_DARK, INK_SOFT
    draw_hex(draw, cx, cy, r, fill=fill, outline=INK if rank <= 3 else (*INK, 70), width=2 if rank <= 3 else 1)
    label = str(rank)
    f = fit(lambda s: serif(s, 700), label, r * 1.5, int(r * 1.25), 9)
    draw.text((cx, cy - 1), label, font=f, fill=text_fill, anchor="mm")


def card_duel_ranking(data):
    accent = hex_rgb(data.get("accent"), (201, 154, 46))
    canvas, draw, accent, accent_soft, accent_deep = make_canvas(accent, seed=21)
    entries = (data.get("entries") or [])[:10]
    total = data.get("totalPlayers") or len(entries)
    draw_header(draw, "Honey Duel Ranking", "BTV · KOTOBA DUELS · RANKED ELO", f"TOP {len(entries)}", accent, accent_deep)
    # encabezados de columna
    spaced(draw, 128, 114, "JUGADOR", sans(10, True), MUTED, spacing=2.2)
    spaced(draw, 650, 114, "PARTIDAS", sans(10, True), MUTED, spacing=2.2)
    spaced(draw, W - 70, 114, "ELO", sans(10, True), MUTED, spacing=2.2, anchor="r")

    top = 134
    row_h = 43
    band_color = mix(accent, PAPER, 0.80)
    for i, entry in enumerate(entries):
        rank = int(entry.get("rank") or i + 1)
        y = top + i * row_h
        if rank <= 3:
            draw.rounded_rectangle((68, y, W - 68, y + row_h - 4), radius=12, fill=band_color,
                                   outline=(*GOLD, 90), width=1)
        rank_hex(draw, 94, y + 19, 14, rank, accent)
        name = str(entry.get("name") or "Unknown")
        nf = name_font(name, 24, 470, draw)
        draw.text((122, y + 19), truncate(draw, name, nf, 470), font=nf, fill=INK, anchor="lm")
        detail = str(entry.get("detail") or "")
        df = sans(12)
        draw.text((650, y + 19), truncate(draw, detail, df, 380), font=df, fill=INK_SOFT, anchor="lm")
        elo_font = serif(28, 700)
        draw.text((W - 70, y + 18), str(entry.get("elo") or ""), font=elo_font, fill=accent_deep, anchor="rm")
        if i < len(entries) - 1:
            draw.line((74, y + row_h - 2, W - 74, y + row_h - 2), fill=(*INK, 26), width=1)

    draw_footer(draw, "BtV · HONEY DUEL CLUB", "solo quizzes de Hanny dan Elo", accent)
    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(data.get("outputPath"), "PNG")


def card_club_ranking(data):
    accent = hex_rgb(data.get("accent"), (201, 154, 46))
    canvas, draw, accent, accent_soft, accent_deep = make_canvas(accent, seed=31)
    entries = (data.get("entries") or [])[:10]
    period = str(data.get("periodLabel") or "This Month")
    page = int(data.get("page") or 1)
    total_pages = int(data.get("totalPages") or 1)
    total_members = int(data.get("totalMembers") or len(entries))
    draw_header(draw, "Rankings del Club", f"NIHONGOTRACKER · {period.upper()} · PÁGINA {page} DE {total_pages}",
                f"TOP {len(entries)}", accent, accent_deep)

    col_x = [64, 612]
    col_w = 524
    top = 132
    row_h = 84
    band_color = mix(accent, PAPER, 0.80)
    for i, entry in enumerate(entries):
        rank = int(entry.get("rank") or i + 1)
        col = i // 5
        row = i % 5
        x0 = col_x[col]
        y = top + row * row_h
        if rank <= 3:
            draw.rounded_rectangle((x0, y + 2, x0 + col_w - 8, y + 74), radius=16, fill=band_color,
                                   outline=(*GOLD, 90), width=1)
        rank_hex(draw, x0 + 32, y + 40, 17, rank, accent)
        name = str(entry.get("name") or "Unknown")
        nf = name_font(name, 23, 330, draw)
        draw.text((x0 + 62, y + 27), truncate(draw, name, nf, 330), font=nf, fill=INK, anchor="lm")
        # nivel a la derecha
        level_txt = f"LV {entry.get('level', '?')}"
        lf = sans(10, True)
        lw = draw.textlength(level_txt, font=lf) + 20
        draw.rounded_rectangle((x0 + col_w - 22 - lw, y + 13, x0 + col_w - 22, y + 35), radius=11,
                               fill=PAPER, outline=(*GOLD, 130), width=1)
        draw.text((x0 + col_w - 22 - lw / 2, y + 24), level_txt, font=lf, fill=accent_deep, anchor="mm")
        # XP a la derecha
        xp_txt = str(entry.get("xp", "0"))
        draw.text((x0 + col_w - 22, y + 55), xp_txt, font=serif(23, 650), fill=INK, anchor="rm")
        detail = str(entry.get("detail") or "")
        draw.text((x0 + 62, y + 57), truncate(draw, detail, sans(12), 280), font=sans(12), fill=MUTED, anchor="lm")
        if row < 4:
            draw.line((x0 + 8, y + row_h - 2, x0 + col_w - 22, y + row_h - 2), fill=(*INK, 24), width=1)

    draw_footer(draw, f"PÁGINA {page} DE {total_pages} · {total_members} MIEMBROS", "BtV · NihongoTracker", accent)
    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(data.get("outputPath"), "PNG")


def card_characters(data):
    accent = hex_rgb(data.get("accent"), (201, 154, 46))
    side_color = hex_rgb(data.get("sideAccent"), (142, 59, 70))
    canvas, draw, accent, accent_soft, accent_deep = make_canvas(accent, seed=41)
    entries = (data.get("entries") or [])[:10]
    owner = str(data.get("ownerName") or "Miembro")
    page = int(data.get("page") or 1)
    total_pages = int(data.get("totalPages") or 1)
    total = int(data.get("total") or len(entries))
    subtitle = f"COLECCIÓN DE {owner.upper()} · {total} EN TOTAL"
    draw_header(draw, "Colección de Personajes", subtitle[:80], f"PÁGINA {page}/{total_pages}", accent, accent_deep)

    col_x = [64, 612]
    col_w = 524
    top = 132
    row_h = 84
    for i, entry in enumerate(entries):
        col = i // 5
        row = i % 5
        x0 = col_x[col]
        y = top + row * row_h
        role = str(entry.get("role") or "side")
        main_role = role == "main"
        color = accent if main_role else side_color
        cx, cy = x0 + 28, y + 40
        draw_hex(draw, cx, cy, 17, fill=color if main_role else PAPER,
                 outline=INK if main_role else color, width=2)
        if main_role:
            draw_hex(draw, cx, cy, 7, fill=PAPER)
        else:
            draw_hex(draw, cx, cy, 16, outline=(*color, 150), width=1)
        # nombre
        name = str(entry.get("name") or "Desconocido")
        nf = mincho(23) if has_jp(name) else serif(24, 640)
        draw.text((x0 + 56, y + 23), truncate(draw, name, nf, 430), font=nf, fill=INK, anchor="lm")
        # obra
        work = str(entry.get("workTitle") or "")
        wf = jp_sans(13) if has_jp(work) else sans(13)
        draw.text((x0 + 56, y + 52), truncate(draw, work, wf, 390), font=wf, fill=INK_SOFT, anchor="lm")
        # etiqueta de rol
        role_txt = "PRINCIPAL" if main_role else "SECUNDARIO"
        spaced(draw, x0 + col_w - 22, y + 46, role_txt, sans(9, True), color, spacing=1.6, anchor="r")
        # numerito de página/posición
        pos = (page - 1) * 10 + i + 1
        draw.text((x0 + col_w - 22, y + 22), f"{pos:02d}", font=serif(17, 600), fill=MUTED, anchor="rm")
        if row < 4:
            draw.line((x0 + 8, y + row_h - 2, x0 + col_w - 22, y + row_h - 2), fill=(*INK, 24), width=1)

    draw_footer(draw, "BTV · PERSONAJES DEL CLUB", f"Página {page} de {total_pages}", accent)
    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(data.get("outputPath"), "PNG")


TYPE_COLORS = {
    "Anime": (184, 81, 75),
    "Manga": (74, 130, 166),
    "Lectura": (184, 134, 43),
    "Novela Visual": (142, 59, 70),
    "Videojuego": (94, 155, 110),
    "Película": (74, 65, 82),
    "Serie": (62, 142, 158),
    "Audio": (122, 90, 30),
}


def card_immersion(data):
    accent = hex_rgb(data.get("accent"), (201, 154, 46))
    canvas, draw, accent, accent_soft, accent_deep = make_canvas(accent, seed=51)
    entries = (data.get("entries") or [])[:10]
    total = int(data.get("total") or len(entries))
    draw_header(draw, "Inmersión Activa", "BTV · CLUB · ÚLTIMOS 21 DÍAS", "MÍN. 2 PERSONAS", accent, accent_deep)

    top = 122
    row_h = 45
    for i, entry in enumerate(entries):
        y = top + i * row_h
        type_label = str(entry.get("typeLabel") or "Contenido")
        color = TYPE_COLORS.get(type_label, accent_deep)
        draw_hex(draw, 82, y + 20, 10, fill=color, outline=INK, width=1)
        tf = sans(10, True)
        draw.text((100, y + 20), type_label.upper(), font=tf, fill=color, anchor="lm")
        title = str(entry.get("title") or "Desconocido")
        tfont = mincho(21) if has_jp(title) else serif(21, 620)
        draw.text((232, y + 20), truncate(draw, title, tfont, 470), font=tfont, fill=INK, anchor="lm")
        people = str(entry.get("peopleText") or "")
        pf = jp_sans(12) if has_jp(people) else sans(12)
        draw.text((W - 70, y + 20), truncate(draw, people, pf, 390), font=pf, fill=INK_SOFT, anchor="rm")
        if i < len(entries) - 1:
            draw.line((72, y + row_h - 3, W - 72, y + row_h - 3), fill=(*INK, 24), width=1)

    shown = len(entries)
    left = f"MOSTRANDO {shown} DE {total}" if total > shown else f"{total} GRUPO{'S' if total != 1 else ''} ACTIVO{'S' if total != 1 else ''}"
    draw_footer(draw, left, "BtV · Inmersión en grupo", accent)
    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(data.get("outputPath"), "PNG")


CARDS = {
    "duel_ranking": card_duel_ranking,
    "club_ranking": card_club_ranking,
    "characters": card_characters,
    "immersion": card_immersion,
}


if __name__ == "__main__":
    payload = json.loads(sys.argv[1])
    kind = payload.get("kind")
    if kind not in CARDS:
        raise SystemExit(f"kind inválido: {kind}")
    CARDS[kind](payload)
    print("Success")
