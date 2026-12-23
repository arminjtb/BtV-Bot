#!/usr/bin/env python3
"""Tarjetas de logros Hanny: medalla individual (anuncio) y lista (/logros).

Uso: python3 generate_achievement_card.py JSON
JSON: { "mode": "single"|"list", "outputPath": "...", ... }
"""
import sys, os, json, math, random
from PIL import Image, ImageDraw, ImageChops, ImageOps, ImageFilter

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_DIR = os.path.normpath(os.path.join(BASE_DIR, ".."))
ASSETS_DIR = os.path.join(REPO_DIR, "assets", "logros")
sys.path.insert(0, BASE_DIR)
from generate_duel_card import (
    PAPER, PAPER_DARK, INK, INK_SOFT, MUTED, GOLD,
    hex_rgb, mix, serif, mincho, sans, jp_sans, fit, hexagon, draw_hex,
    spaced, SCALE, SDraw
)

TIER_META = {
    "bronze": dict(key="bronce", label="Bronce", color="#B0703F", seed=11,
                   dark=(68, 38, 20), mid=(180, 116, 68), light=(255, 220, 178)),
    "silver": dict(key="plata", label="Plata", color="#93979C", seed=22,
                   dark=(62, 66, 74), mid=(154, 160, 168), light=(247, 250, 255)),
    "gold": dict(key="oro", label="Oro", color="#C99A2E", seed=33,
                 dark=(104, 68, 12), mid=(206, 158, 48), light=(255, 244, 188)),
}

# zoom = fracciones del bbox original; extra = multiplicador de zoom extra
ART = {
    "kyankyan": dict(file="kyankyan.png", kind="white", zoom=(0.10, 0.00, 0.95, 0.62)),
    "maid": dict(file="maid.png", kind="white", zoom=(0.18, 0.00, 0.96, 0.58)),
    "dragon": dict(file="dragon.png", kind="white", zoom=(0.32, 0.10, 0.92, 0.64)),
    "desuko": dict(file="desuko.png", kind="white", zoom=(0.00, 0.00, 1.00, 0.60)),
    "magician": dict(file="magician.png", kind="white", zoom=(0.10, 0.00, 0.92, 0.70)),
    "yonige": dict(file="yonige.png", kind="white", extra=1.0, zoom=(0.00, 0.08, 0.58, 0.66)),
    "hanny-king": dict(file="hanny-king.png", kind="alpha", zoom=(0.22, 0.00, 0.75, 0.58)),
    "hanny": dict(file="hanny.png", kind="alpha", pixel=True, extra=1.0, zoom=(0.00, 0.00, 1.00, 0.86)),
}
EXTRA_ZOOM = 0.80


def has_jp(text):
    return any(ord(ch) > 0x2e80 for ch in str(text or ""))


def auto_bbox(im):
    if im.mode != "RGBA":
        im = im.convert("RGBA")
    rgb = im.convert("RGB")
    diff = ImageChops.difference(rgb, Image.new("RGB", im.size, (255, 255, 255))).convert("L")
    mask = diff.point(lambda v: 255 if v > 28 else 0)
    a = im.getchannel("A").point(lambda v: 255 if v > 30 else 0)
    mask = ImageChops.multiply(mask, a)
    return mask.getbbox() or (0, 0, im.width, im.height)


def metal_plate(slug, tier_key, size):
    """Devuelve un cuadrado RGBA con el monstruo bañado en el metal del rango."""
    meta = TIER_META[tier_key]
    art = ART[slug]
    im = Image.open(os.path.join(ASSETS_DIR, art["file"])).convert("RGBA")
    bbox = auto_bbox(im)
    bx0, by0, bx1, by1 = bbox
    bw, bh = bx1 - bx0, by1 - by0
    zx0, zy0, zx1, zy1 = art["zoom"]
    ez = art.get("extra", EXTRA_ZOOM)
    zcx, zcy = (zx0 + zx1) / 2.0, (zy0 + zy1) / 2.0
    zw, zh = (zx1 - zx0) * ez, (zy1 - zy0) * ez
    box = (int(bx0 + bw * max(0.0, zcx - zw / 2)), int(by0 + bh * max(0.0, zcy - zh / 2)),
           int(bx0 + bw * min(1.0, zcx + zw / 2)), int(by0 + bh * min(1.0, zcy + zh / 2)))
    crop = im.crop(box)

    flat = Image.new("RGBA", crop.size, (255, 255, 255, 255))
    flat.alpha_composite(crop)
    flat = flat.convert("RGB")
    side = min(flat.width, flat.height)
    lx, ly = (flat.width - side) // 2, (flat.height - side) // 2
    sq = flat.crop((lx, ly, lx + side, ly + side)).resize(
        (size, size), Image.NEAREST if art.get("pixel") else Image.LANCZOS)

    gray = ImageOps.autocontrast(sq.convert("L"), cutoff=2)
    plate = ImageOps.colorize(gray, black=meta["dark"], white=meta["light"], mid=meta["mid"], midpoint=170)

    lin = Image.linear_gradient("L").rotate(45, expand=False).resize((size, size))
    shade = lin.point(lambda v: int(255 - v * 0.58))
    plate = ImageChops.multiply(plate, Image.merge("RGB", (shade, shade, shade)))
    plate = plate.point(lambda v: min(255, int(v * 1.22)))

    band = Image.linear_gradient("L").rotate(45, expand=False).resize((size, size))
    reflect = band.point(lambda v: 255 if 95 <= v <= 135 else 150)
    reflect = reflect.filter(ImageFilter.GaussianBlur(max(1, size * 0.035)))
    plate = ImageChops.multiply(plate, Image.merge("RGB", (reflect, reflect, reflect)))
    plate = plate.point(lambda v: min(255, int(v * 1.16)))

    rad = Image.radial_gradient("L").resize((size, size))
    vig = rad.point(lambda v: int(255 - v * 0.40))
    plate = ImageChops.multiply(plate, Image.merge("RGB", (vig, vig, vig)))

    sheen = Image.new("L", (size, size), 0)
    sd = ImageDraw.Draw(sheen)
    sd.polygon([(size * 0.06, 0), (size * 0.38, 0), (size * 0.06, size * 0.80), (-size * 0.26, size * 0.80)], fill=170)
    sd.polygon([(size * 0.48, 0), (size * 0.56, 0), (size * 0.24, size * 0.80), (size * 0.16, size * 0.80)], fill=90)
    sheen = sheen.filter(ImageFilter.GaussianBlur(max(1, size * 0.022)))
    white = Image.new("RGB", (size, size), (255, 255, 255))
    plate = Image.composite(white, plate, sheen)

    plate = ImageOps.autocontrast(plate, cutoff=1)
    plate = plate.point(lambda v: min(255, int(v * 1.06)))
    return plate.convert("RGBA")


def paste_medal(canvas, draw, slug, tier_key, cx, cy, rad, locked=False, rim=True):
    """Dibuja una moneda-medalla centrada en (cx, cy) con radio rad (unidades lógicas)."""
    meta = TIER_META[tier_key]
    light, mid, dark = meta["light"], meta["mid"], meta["dark"]
    S = SCALE

    if rim:
        # sombra
        sh = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        shd = ImageDraw.Draw(sh)
        shd.ellipse(((cx - rad - 4) * S, (cy - rad + 10) * S, (cx + rad + 4) * S, (cy + rad + 16) * S),
                    fill=(42, 30, 22, 70))
        sh = sh.filter(ImageFilter.GaussianBlur(max(1, rad * 0.045 * S)))
        canvas.alpha_composite(sh)
        draw.ellipse((cx - rad - 22, cy - rad - 22, cx + rad + 22, cy + rad + 22), fill=dark, outline=INK, width=3)
        draw.ellipse((cx - rad - 18, cy - rad - 18, cx + rad + 18, cy + rad + 18), fill=mid)
        draw.arc((cx - rad - 18, cy - rad - 18, cx + rad + 18, cy + rad + 18), 190, 320, fill=light, width=5)
        draw.arc((cx - rad - 18, cy - rad - 18, cx + rad + 18, cy + rad + 18), 20, 140,
                 fill=mix(mid, dark, 0.55), width=5)
        n = 72
        for i in range(n):
            ang = 2 * math.pi * i / n
            px = cx + math.cos(ang) * (rad + 11)
            py = cy + math.sin(ang) * (rad + 11)
            col = light if math.cos(ang - math.pi * 1.25) > 0.15 else mix(mid, dark, 0.35)
            draw.ellipse((px - 1.7, py - 1.7, px + 1.7, py + 1.7), fill=col)
        draw.ellipse((cx - rad, cy - rad, cx + rad, cy + rad), fill=mix(mid, dark, 0.35))
    else:
        draw.ellipse((cx - rad - 5, cy - rad - 5, cx + rad + 5, cy + rad + 5), fill=dark, outline=INK, width=2)
        draw.ellipse((cx - rad - 2, cy - rad - 2, cx + rad + 2, cy + rad + 2), fill=mid)

    size = int(rad * 2 * S)
    plate = metal_plate(slug, tier_key, size)
    if locked:
        # medalla apagada: gris y desvanecida hacia el papel
        gray = ImageOps.grayscale(plate.convert("RGB")).convert("RGB")
        paper_rgb = Image.new("RGB", (size, size), PAPER)
        plate = Image.blend(gray, paper_rgb, 0.58).convert("RGBA")

    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    canvas.paste(plate, (int((cx - rad) * S), int((cy - rad) * S)), mask)

    draw.ellipse((cx - rad, cy - rad, cx + rad, cy + rad), outline=INK, width=3 if rim else 2)
    if rim:
        draw.arc((cx - rad + 6, cy - rad + 6, cx + rad - 6, cy + rad - 6), 195, 325, fill=light, width=3)
        draw.arc((cx - rad + 6, cy - rad + 6, cx + rad - 6, cy + rad - 6), 25, 155,
                 fill=mix(dark, INK, 0.4), width=3)
        draw_hex(draw, cx, cy - rad - 22, 13, fill=mid, outline=INK, width=2)
        draw_hex(draw, cx, cy - rad - 22, 6, fill=light)


def textured_canvas(W, H, accent, seed):
    canvas = Image.new("RGBA", (W * SCALE, H * SCALE), (*PAPER, 255))
    rng = random.Random(seed)
    tex = Image.new("RGBA", (W * SCALE, H * SCALE), (0, 0, 0, 0))
    td = SDraw(tex)
    for _ in range(int(W * H / 280)):
        x, y = rng.uniform(0, W), rng.uniform(0, H)
        r = rng.choice([0.6, 0.7, 0.9, 1.2])
        tone = rng.choice([(120, 96, 66, 14), (255, 255, 255, 22), (184, 140, 62, 12)])
        td.ellipse((x - r, y - r, x + r, y + r), fill=tone)
    canvas = Image.alpha_composite(canvas, tex)

    honey = Image.new("RGBA", (W * SCALE, H * SCALE), (0, 0, 0, 0))
    hd = SDraw(honey)
    r = 36
    dx, dy = math.sqrt(3) * r, 1.5 * r
    for row in range(-1, int(H / dy) + 2):
        for col in range(-1, int(W / dx) + 2):
            cx = col * dx + (dx / 2 if row % 2 else 0)
            cy = row * dy
            pts = hexagon(cx, cy, r)
            hd.line(pts + [pts[0]], fill=(170, 136, 86, 22), width=1)
    canvas = Image.alpha_composite(canvas, honey)

    wash = Image.new("RGBA", (W * SCALE, H * SCALE), (0, 0, 0, 0))
    wd = SDraw(wash)
    wd.ellipse((-180, -220, 420, 320), fill=(*accent, 26))
    wd.ellipse((W - 280, H - 400, W + 260, H + 170), fill=(*accent, 24))
    canvas = Image.alpha_composite(canvas, wash)

    frame = Image.new("RGBA", (W * SCALE, H * SCALE), (0, 0, 0, 0))
    fd = SDraw(frame)
    fd.rounded_rectangle((18, 18, W - 18, H - 18), radius=22, outline=(*INK, 210), width=2)
    fd.rounded_rectangle((27, 27, W - 27, H - 27), radius=16, outline=(*GOLD, 150), width=1)
    for (cx, cy) in [(18, 18), (W - 18, 18), (18, H - 18), (W - 18, H - 18)]:
        draw_hex(fd, cx, cy, 9, fill=PAPER, outline=INK, width=2)
        draw_hex(fd, cx, cy, 3.5, fill=GOLD)
    canvas = Image.alpha_composite(canvas, frame)
    return canvas, SDraw(canvas)


def header(draw, W, title, subtitle, right_label, accent, accent_deep):
    draw_hex(draw, 78, 74, 22, fill=accent, outline=INK, width=3)
    draw_hex(draw, 78, 74, 12, fill=PAPER, outline=accent_deep, width=1)
    draw_hex(draw, 78, 74, 5, fill=accent_deep)
    draw.text((116, 42), title, font=mincho(36) if has_jp(title) else serif(34, 680), fill=INK)
    spaced(draw, 118, 90, subtitle, _sub_font(subtitle, 11), MUTED, spacing=2.6)
    spaced(draw, W - 76, 52, right_label, sans(12, True), MUTED, spacing=2.8, anchor="r")
    draw.line((64, 138, W - 64, 138), fill=(*GOLD, 150), width=1)


def _sub_font(text, size):
    return jp_sans(size) if has_jp(text) else sans(size, True)


def card_single(data):
    W, H = 1000, 1180
    tier_key = data["tier"]
    meta = TIER_META.get(tier_key, TIER_META["bronze"])
    accent = hex_rgb(meta["color"])
    accent_deep = mix(accent, INK, 0.42)
    canvas, draw = textured_canvas(W, H, accent, meta["seed"])
    header(draw, W, "Logros Hanny", "BTV · HANNY ACHIEVEMENTS", "BTV", accent, accent_deep)

    # pill de rango
    pw, ph = 168, 44
    px0, py0 = W - 64 - pw, 52
    draw.rounded_rectangle((px0, py0, px0 + pw, py0 + ph), radius=22, fill=accent, outline=INK, width=2)
    draw_hex(draw, px0 + 28, py0 + ph / 2, 9, fill=mix(accent, PAPER, 0.55), outline=INK, width=1)
    spaced(draw, px0 + 46, py0 + 16, meta["label"].upper(), sans(13, True), INK, spacing=2.6)

    cx, cy, rad = W // 2, 456, 218
    big = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    bd = SDraw(big)
    draw_hex(bd, cx, cy, rad + 78, fill=(*accent, 30), outline=(*accent, 64), width=2)
    draw_hex(bd, cx, cy, rad + 58, fill=(*PAPER, 140), outline=(*GOLD, 80), width=1)
    canvas.alpha_composite(big)
    paste_medal(canvas, draw, data["slug"], tier_key, cx, cy, rad)

    cat = data["category"]
    spaced(draw, W // 2, 730, cat, _sub_font(cat, 13), MUTED, spacing=3.2, anchor="mm")
    draw.text((W // 2, 776), data["jp"], font=mincho(66), fill=INK, anchor="mm")
    draw.text((W // 2, 832), data["es"], font=serif(25, 620), fill=INK_SOFT, anchor="mm")

    oy = 874
    draw.line((W // 2 - 150, oy, W // 2 - 18, oy), fill=(*GOLD, 150), width=1)
    draw.line((W // 2 + 18, oy, W // 2 + 150, oy), fill=(*GOLD, 150), width=1)
    draw_hex(draw, W // 2, oy, 7, fill=accent, outline=INK, width=1)

    desc = data["desc"]
    desc_font = mincho(23) if has_jp(desc) else fit(lambda s: serif(s, 560), desc, W - 220, 24, 15)
    draw.text((W // 2, 918), desc, font=desc_font, fill=INK_SOFT, anchor="mm")

    bx0, bx1, by = 170, W - 170, 1004
    spaced(draw, bx0, 962, "PROGRESO", sans(11, True), MUTED, spacing=2.6)
    draw.text((bx1, 960), data.get("value", ""), font=serif(16, 650), fill=INK, anchor="ra")
    draw.rounded_rectangle((bx0, by, bx1, by + 14), radius=7, fill=PAPER_DARK, outline=(*INK, 70), width=1)
    draw.rounded_rectangle((bx0, by, bx1, by + 14), radius=7, fill=accent, outline=accent_deep, width=1)
    draw_hex(draw, bx1 + 24, by + 7, 11, fill=accent, outline=INK, width=2)
    draw.text((bx1 + 24, by + 7), "✓", font=sans(12, True), fill=INK, anchor="mm")

    draw.line((64, 1082, W - 64, 1082), fill=(*GOLD, 110), width=1)
    spaced(draw, 64, 1102, "BTV · LOGROS", sans(11, True), MUTED, spacing=2.4)
    idx_text = data.get("indexText") or ""
    spaced(draw, W - 64, 1102, idx_text, sans(11, True), MUTED, spacing=2.4, anchor="r")
    draw.text((W // 2, 1104), "アチーブメント", font=jp_sans(12), fill=MUTED, anchor="mm")
    return canvas.convert("RGB").resize((W, H), Image.LANCZOS)


def card_list(data):
    cats = data.get("categories", [])
    W, H = 1300, 1640
    accent = hex_rgb("#C99A2E")
    accent_deep = mix(accent, INK, 0.42)
    canvas, draw = textured_canvas(W, H, accent, 44)
    title = "Logros Hanny"
    header(draw, W, title, "BTV · HANNY ACHIEVEMENTS", "BTV", accent, accent_deep)

    # usuario y contador
    username = data.get("username") or "Usuario"
    if has_jp(username):
        uf = fit(mincho, username, 760, 40, 18)
    else:
        uf = fit(lambda s: serif(s, 660), username, 760, 40, 18)
    draw.text((76, 162), username, font=uf, fill=INK)
    draw_hex(draw, 84, 242, 8, fill=accent, outline=INK, width=1)
    spaced(draw, 102, 232, "LOGROS DESBLOQUEADOS", sans(11, True), MUTED, spacing=2.6)

    total = int(data.get("total", 24))
    count = int(data.get("unlockedCount", 0))
    draw.text((W - 76, 158), "%d / %d" % (count, total), font=serif(58, 720), fill=INK, anchor="ra")
    spaced(draw, W - 78, 238, "MEDALLAS", sans(11, True), MUTED, spacing=2.8, anchor="r")
    draw.line((64, 278, W - 64, 278), fill=(*GOLD, 140), width=1)

    row_h = 152
    y = 300
    tier_order = ["bronze", "silver", "gold"]
    for cat in cats[:8]:
        tiers = cat.get("tiers", [])
        slugs = cat.get("slug", "hanny")
        # Un solo espacio por categoría: vacío o con la medalla de tu rango actual.
        unlocked_tiers = [t["tier"] for t in tiers if t.get("unlocked") and t.get("tier") in tier_order]
        top_tier = max(unlocked_tiers, key=lambda t: tier_order.index(t)) if unlocked_tiers else None
        mx, my, mr = 156, y + 62, 52
        if top_tier:
            paste_medal(canvas, draw, slugs, top_tier, mx, my, mr - 6, locked=False, rim=False)
            slot_label = TIER_META[top_tier]["label"].upper()
            slot_color = MUTED
        else:
            # espacio vacío (medalla aún no desbloqueada)
            draw.ellipse((mx - mr, my - mr, mx + mr, my + mr), fill=PAPER_DARK, outline=(*INK, 150), width=3)
            draw.ellipse((mx - mr + 10, my - mr + 10, mx + mr - 10, my + mr - 10), outline=(*GOLD, 90), width=1)
            draw_hex(draw, mx, my, 14, fill=None, outline=(*INK, 55), width=2)
            draw_hex(draw, mx, my, 5, fill=(*INK, 40))
            slot_label = "VACÍO"
            slot_color = MUTED
        spaced(draw, mx, y + 124, slot_label, sans(10, True), slot_color, spacing=2.2, anchor="mm")
        # textos
        tx = 430
        cnt = len(unlocked_tiers)
        spaced(draw, tx, y + 20, cat.get("category", ""), _sub_font(cat.get("category", ""), 11), MUTED, spacing=2.8)
        draw.text((tx, y + 40), cat.get("jp", ""), font=mincho(34), fill=INK)
        draw.text((tx, y + 92), cat.get("es", ""), font=serif(18, 600), fill=INK_SOFT)

        # barra de progreso al siguiente nivel / completado
        next_t = next((t for t in tiers if not t.get("unlocked")), None)
        bx0, bx1, by = 760, W - 130, y + 76
        if next_t:
            prog = max(0.0, min(1.0, float(next_t.get("ratio", 0))))
            gt = cat.get("progressText") or ("Progreso: %s / %s" % (_fmt_num(cat.get("current", 0)), _fmt_num(next_t.get("threshold", 0))))
        else:
            prog = 1.0
            gt = "¡Completado!"
        spaced(draw, bx0, y + 46, "SIGUIENTE" if next_t else "ESTADO", sans(10, True), MUTED, spacing=2.4)
        draw.text((bx1, y + 46), "%d/3" % cnt, font=serif(16, 660), fill=INK, anchor="ra")
        draw.rounded_rectangle((bx0, by, bx1, by + 12), radius=6, fill=PAPER_DARK, outline=(*INK, 70), width=1)
        fillw = int((bx1 - bx0) * prog)
        if fillw > 6:
            draw.rounded_rectangle((bx0, by, bx0 + fillw, by + 12), radius=6, fill=accent, outline=accent_deep, width=1)
        draw.text(((bx0 + bx1) // 2, y + 112), gt, font=serif(14, 560), fill=INK_SOFT, anchor="mm")

        draw.line((64, y + row_h - 14, W - 64, y + row_h - 14), fill=(*GOLD, 70), width=1)
        y += row_h

    draw.line((64, H - 88, W - 64, H - 88), fill=(*GOLD, 110), width=1)
    spaced(draw, 64, H - 70, "BTV · LOGROS", sans(11, True), MUTED, spacing=2.4)
    draw.text((W // 2, H - 66), "アチーブメント", font=jp_sans(12), fill=MUTED, anchor="mm")
    spaced(draw, W - 64, H - 70, data.get("footer", "inmersión · quizzes · duelos"), sans(11, True), MUTED,
           spacing=2.2, anchor="r")
    return canvas.convert("RGB").resize((W, H), Image.LANCZOS)


def _fmt_num(value):
    try:
        n = int(value)
    except Exception:
        return str(value)
    if n >= 3600 * 2:
        h = n / 3600.0
        return ("%.1f h" % h).rstrip("0").rstrip(".") + " h" if False else ("%.1f h" % h)
    return "{:,}".format(n)


def main():
    if len(sys.argv) < 2:
        raise SystemExit("Uso: generate_achievement_card.py JSON")
    data = json.loads(sys.argv[1])
    mode = data.get("mode", "single")
    img = card_list(data) if mode == "list" else card_single(data)
    out = data.get("outputPath")
    if not out:
        raise SystemExit("Falta outputPath")
    img.save(out, "PNG")


if __name__ == "__main__":
    main()
