#!/usr/bin/env python3
"""Imagen de resultado del quiz de Hanny.
- Aprobado: tarjeta Hanny con el arte del nivel enmarcado y un gran 合格 (sorpresa).
- No superado: tarjeta Hanny distinta (papel wasm/honeycomb, acento ciruela) SIN el arte del nivel.
- noquiz: se conserva el diseño legacy de "未受験".
"""
import sys, io, argparse, urllib.request, os, math
from PIL import Image, ImageDraw, ImageFont, ImageFilter

if sys.platform == "win32":
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FONTS_DIR = os.path.normpath(os.path.join(BASE_DIR, "..", "fonts"))
sys.path.insert(0, BASE_DIR)

from generate_hanny_card import make_canvas, has_jp, W, H
from generate_duel_card import (
    PAPER, PAPER_DARK, INK, INK_SOFT, MUTED, GOLD,
    hex_rgb, mix, serif, mincho, sans, jp_sans, fit, hexagon, draw_hex,
    load_avatar, spaced, spaced_width, SCALE, SDraw
)

SHIPPORI = os.path.join(FONTS_DIR, "ShipporiMincho-Bold.ttf")
NOTO_JP = os.path.join(FONTS_DIR, "NotoSansJP-Medium.ttf")
DEJAVU_BOLD = os.path.join(FONTS_DIR, "DejaVuSans-Bold.ttf")
DEJAVU_REG = os.path.join(FONTS_DIR, "DejaVuSans.ttf")
PLAYFAIR = os.path.join(FONTS_DIR, "PlayfairDisplay-Variable.ttf")


def font_file(path, size):
    try:
        return ImageFont.truetype(path, int(size))
    except Exception:
        return ImageFont.truetype(DEJAVU_BOLD, int(size))


def truncate(draw, text, font, max_width):
    text = str(text or "")
    if draw.textlength(text, font=font) <= max_width:
        return text
    s = text
    while len(s) > 1 and draw.textlength(s + "…", font=font) > max_width:
        s = s[:-1]
    return s.rstrip() + "…"


# ── Utilidades legacy (noquiz) ─────────────────────────────────────────────
def load_avatar_legacy(url):
    if not url or url == "none":
        return None
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=8) as r:
            return Image.open(io.BytesIO(r.read())).convert("RGBA")
    except Exception:
        return None


def draw_styled_text(draw, canvas, pos, text, font, fill, glow=False):
    if glow:
        glow_img = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        glow_draw = ImageDraw.Draw(glow_img)
        glow_color = (*fill[:3], 150) if len(fill) > 3 else (*fill, 150)
        glow_draw.text(pos, text, font=font, fill=glow_color)
        glow_img = glow_img.filter(ImageFilter.GaussianBlur(radius=7))
        canvas.paste(glow_img, (0, 0), glow_img)
    shadow_img = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    shadow_draw = ImageDraw.Draw(shadow_img)
    shadow_draw.text((pos[0] + 2, pos[1] + 2), text, font=font, fill=(0, 0, 0, 220))
    shadow_img = shadow_img.filter(ImageFilter.GaussianBlur(radius=2))
    canvas.paste(shadow_img, (0, 0), shadow_img)
    draw.text(pos, text, font=font, fill=fill)


def generate_legacy(bg_path, avatar_url, role_name, passed, score, max_score, username, out_path, mode=None):
    """Diseño anterior, solo se usa para mode=noquiz (未受験)."""
    Wl, Hl = 1280, 720
    accent = (255, 205, 120) if mode == "noquiz" else ((140, 255, 240) if passed else (255, 100, 100))
    bg = Image.open(bg_path).convert("RGBA")
    bg_ratio, target_ratio = bg.width / bg.height, Wl / Hl
    if bg_ratio > target_ratio:
        new_w = int(target_ratio * bg.height)
        bg = bg.crop(((bg.width - new_w) // 2, 0, (bg.width + new_w) // 2, bg.height))
    else:
        new_h = int(bg.width / target_ratio)
        bg = bg.crop((0, (bg.height - new_h) // 2, bg.width, (bg.height + new_h) // 2))
    bg = bg.resize((Wl, Hl), Image.LANCZOS)
    overlay = Image.new("RGBA", (Wl, Hl), (0, 0, 0, 160))
    canvas = Image.alpha_composite(bg, overlay)
    draw = ImageDraw.Draw(canvas)
    av = load_avatar_legacy(avatar_url)
    if av:
        av = av.resize((85, 85), Image.LANCZOS)
        canvas.paste(av, (50, 50), av if av.mode == "RGBA" else None)
    draw_styled_text(draw, canvas, (150, 50), username, font_file(DEJAVU_BOLD, 28), (255, 255, 255))
    draw_styled_text(draw, canvas, (150, 85), f"Current level: {role_name}", font_file(NOTO_JP, 18), accent, glow=True)
    f_rol = font_file(NOTO_JP, 70)
    tw = draw.textlength(role_name, font=f_rol)
    draw_styled_text(draw, canvas, ((Wl - tw) // 2, Hl // 2 - 110), role_name, f_rol, (255, 255, 255))
    kanji = "未受験" if mode == "noquiz" else ("合格" if passed else "失敗")
    f_k = font_file(NOTO_JP, 165)
    kw = draw.textlength(kanji, font=f_k)
    draw_styled_text(draw, canvas, ((Wl - kw) // 2, Hl // 2), kanji, f_k, accent, glow=True)
    footer_txt = "Quiz: pending | Access: provisional" if mode == "noquiz" else f"Score: {score} | Max Score: {max_score}"
    fw = draw.textlength(footer_txt, font=font_file(DEJAVU_REG, 22))
    draw_styled_text(draw, canvas, ((Wl - fw) // 2, Hl - 75), footer_txt, font_file(DEJAVU_REG, 22), (255, 255, 255, 180))
    canvas.convert("RGB").save(out_path, "PNG")
    print(f"Success: {out_path}")


# ── Nuevo diseño: helpers ────────────────────────────────────────────────
def crop_cover(img, width, height):
    ratio = max(width / img.width, height / img.height)
    new_w, new_h = max(1, int(img.width * ratio)), max(1, int(img.height * ratio))
    img = img.resize((new_w, new_h), Image.LANCZOS)
    left = (new_w - width) // 2
    top = (new_h - height) // 2
    return img.crop((left, top, left + width, top + height))


def paste_hex_avatar(canvas, avatar_url, username, cx, cy, outer_r=94):
    draw = SDraw(canvas)
    accent = hex_rgb("#C99A2E")
    accent_deep = mix(accent, INK, 0.38)
    accent_soft = mix(accent, PAPER, 0.78)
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
            draw.text((cx, cy - 2), initial, font=mincho(72), fill=INK, anchor="mm")
        else:
            draw.text((cx, cy - 3), initial, font=serif(76, 700), fill=INK, anchor="mm")
    draw = SDraw(canvas)
    inner = hexagon(cx, cy, ar + 2)
    draw.line(inner + [inner[0]], fill=(255, 255, 255, 130), width=2)
    return accent, accent_deep


def draw_header(draw, title, subtitle, right_label, accent, accent_deep, light=False, right_light=None):
    fg = (255, 250, 238) if light else INK
    soft = (241, 231, 211) if light else MUTED
    right_is_light = light if right_light is None else right_light
    right_soft = (241, 231, 211) if right_is_light else MUTED
    draw_hex(draw, 66, 54, 19, fill=accent, outline=INK, width=3)
    draw_hex(draw, 66, 54, 10, fill=PAPER, outline=accent_deep, width=1)
    draw_hex(draw, 66, 54, 4.2, fill=accent_deep)
    draw.text((96, 28), title, font=serif(31, 680), fill=fg)
    sub_font = jp_sans(11) if has_jp(subtitle) else sans(11, True)
    spaced(draw, 98, 70, subtitle, sub_font, soft, spacing=2.4)
    right_font = jp_sans(12) if has_jp(right_label) else sans(11, True)
    spaced(draw, W - 64, 44, right_label, right_font, right_soft, spacing=2.8, anchor="r")
    draw.line((64, 96, W - 64, 96), fill=(*(GOLD if not light else (255, 224, 150)), 150), width=1)


def draw_footer(draw, left_text, right_text, accent, light=False, right_light=None):
    soft = (241, 231, 211) if light else MUTED
    right_is_light = light if right_light is None else right_light
    right_soft = (241, 231, 211) if right_is_light else MUTED
    # La línea y el texto van por encima del marco inferior para no pisar los bordes.
    draw.line((64, 566, W - 64, 566), fill=(*(GOLD if not light else (255, 224, 150)), 110), width=1)
    left_font = jp_sans(11) if has_jp(left_text) else sans(10, True)
    spaced(draw, 64, 578, left_text, left_font, soft, spacing=2.2)
    right_font = jp_sans(13) if has_jp(right_text) else sans(12)
    draw.text((W - 64, 576), right_text, font=right_font, fill=right_soft, anchor="ra")


# ── Aprobado (sorpresa con arte del nivel) ───────────────────────────────
def generate_win(bg_path, avatar_url, role_name, score, max_score, username, out_path):
    """Opción 1: arte full-bleed con viñeta cálida (sin marco interior) y arte integrado."""
    accent = hex_rgb("#C99A2E")
    bg = Image.open(bg_path).convert("RGBA")
    bg = crop_cover(bg, W * SCALE, H * SCALE)

    # Viñeta cálida: más oscuro a la izquierda para leer el texto, arte limpio a la derecha.
    grad = Image.new("L", (W * SCALE, 1), 0)
    for x in range(W * SCALE):
        t = x / (W * SCALE)
        grad.putpixel((x, 0), int(205 * max(0, 1 - t * 1.25) ** 1.5))
    grad = grad.resize((W * SCALE, H * SCALE))
    dark = Image.new("RGBA", (W * SCALE, H * SCALE), (14, 9, 6, 255))
    dark.putalpha(grad)
    canvas = Image.alpha_composite(bg, dark)

    vg = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    vd = SDraw(vg)
    vd.rectangle((0, 0, W, 108), fill=(14, 9, 6, 120))
    vd.rectangle((0, H - 64, W, H), fill=(14, 9, 6, 130))
    canvas = Image.alpha_composite(canvas, vg)

    draw = SDraw(canvas)
    draw.rounded_rectangle((18, 18, W - 18, H - 18), radius=22, outline=(*GOLD, 210), width=2)
    draw.rounded_rectangle((27, 27, W - 27, H - 27), radius=16, outline=(*PAPER, 90), width=1)

    # Avatar y bloque de identidad a la izquierda
    accent, accent_deep = paste_hex_avatar(canvas, avatar_url, username, 196, 265, 82)
    draw = SDraw(canvas)
    name = str(username or "Alguien")
    nf = fit(lambda s: font_file(SHIPPORI, int(s)) if has_jp(name) else serif(s, 650), name, 320, 36, 16)
    draw.text((196, 391), truncate(draw, name, nf, 320), font=nf, fill=(255, 250, 238), anchor="mm")

    role = str(role_name or "見習い")
    rf = fit(lambda s: font_file(SHIPPORI, int(s)) if has_jp(role) else serif(s, 620), role, 300, 28, 14)
    draw.text((196, 431), role, font=rf, fill=(255, 224, 150), anchor="mm")
    rw = draw.textlength(role, font=rf)
    draw.line((196 - rw / 2 - 38, 431, 196 - rw / 2 - 12, 431), fill=(*GOLD, 200), width=1)
    draw.line((196 + rw / 2 + 12, 431, 196 + rw / 2 + 38, 431), fill=(*GOLD, 200), width=1)

    pill_font = sans(13, True)
    pill_text = "NIVEL SUPERADO"
    pill_w = spaced_width(draw, pill_text, pill_font, 2.0) + 42
    p0 = 196 - pill_w / 2
    draw.rounded_rectangle((p0, 455, p0 + pill_w, 487), radius=16, fill=(255, 232, 176))
    spaced(draw, 196, 464, pill_text, pill_font, (42, 30, 22), spacing=2.0, anchor="m")

    # 合格 gigante integrado sobre el arte
    kf = font_file(SHIPPORI, 158)
    kx, ky = 790, 312
    draw.text((kx + 5, ky + 6), "合格", font=kf, fill=(16, 10, 6), anchor="mm")
    draw.text((kx, ky), "合格", font=kf, fill=(255, 231, 166), anchor="mm",
              stroke_width=5 * SCALE, stroke_fill=(42, 30, 22))

    draw_header(draw, "Hanny Quiz", "BTV · NIVEL SUPERADO", "合格 / PASSED", accent, accent_deep, light=True)
    draw_footer(draw, "BTV · HANNY QUIZ", "おめでとう！ · nivel superado", accent, light=True)
    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(out_path, "PNG")
    print(f"Success: {out_path}")


# ── No superado (diseño propio, SIN el arte sorpresa) ────────────────────
def generate_fail(avatar_url, role_name, score, max_score, username, out_path, mode=None):
    cancelled = mode == "cancelled"
    accent = hex_rgb("#8E3B46")  # ciruela
    canvas, draw, accent, accent_soft, accent_deep = make_canvas(accent, seed=97)
    draw_header(draw, "Hanny Quiz", "BTV · RESULTADO DEL QUIZ", "QUIZ CANCELADO" if cancelled else "NO SUPERADO", accent, accent_deep)

    accent, accent_deep = paste_hex_avatar(canvas, avatar_url, username, 196, 214, 92)
    draw = SDraw(canvas)
    name = str(username or "Alguien")
    nf = fit(lambda s: font_file(SHIPPORI, int(s)) if has_jp(name) else serif(s, 650), name, 320, 34, 16)
    draw.text((196, 356), truncate(draw, name, nf, 320), font=nf, fill=INK, anchor="mm")

    role = str(role_name or "見習い")
    rf = fit(lambda s: mincho(s), role, 300, 28, 14)
    draw.text((196, 398), role, font=rf, fill=accent_deep, anchor="mm")
    rw = draw.textlength(role, font=rf)
    draw.line((196 - rw / 2 - 40, 398, 196 - rw / 2 - 12, 398), fill=(*GOLD, 160), width=1)
    draw.line((196 + rw / 2 + 12, 398, 196 + rw / 2 + 40, 398), fill=(*GOLD, 160), width=1)

    pill_font = sans(12 if cancelled else 13, True)
    pill_text = "QUIZ CANCELADO" if cancelled else "NO SUPERADO"
    pill_w = spaced_width(draw, pill_text, pill_font, 2.0) + 42
    p0 = 196 - pill_w / 2
    draw.rounded_rectangle((p0, 424, p0 + pill_w, 456), radius=16, fill=accent)
    spaced(draw, 196, 433, pill_text, pill_font, (255, 252, 244), spacing=2.0, anchor="m")

    spaced(draw, 196, 488, "PUNTUACIÓN", sans(10, True), MUTED, spacing=2.4, anchor="m")
    draw.text((196, 524), f"{score}/{max_score}", font=serif(42, 700), fill=accent_deep, anchor="mm")

    # Panel derecho
    x0, x1 = 392, 1140
    draw.line((x0, 104, x1, 104), fill=(*GOLD, 110), width=1)
    spaced(draw, x0, 124, "RESULTADO", sans(11, True), MUTED, spacing=3.0)
    spaced(draw, x1, 124, "PUEDES REINTENTARLO", sans(9, True), MUTED, spacing=2.0, anchor="r")

    # Kanji de no superado / cancelado
    big_text = "中止" if cancelled else "不合格"
    kf = font_file(SHIPPORI, 156 if cancelled else 138)
    kx, ky = (x0 + x1) / 2, 276
    draw.text((kx + 4, ky + 4), big_text, font=kf, fill=mix(accent, PAPER, 0.72), anchor="mm")
    draw.text((kx, ky), big_text, font=kf, fill=mix(accent_deep, INK, 0.45), anchor="mm")
    draw.line((kx - 190, 368, kx + 190, 368), fill=(*accent, 170), width=2)

    if cancelled:
        draw.text((kx, 402), "Quiz cancelado", font=serif(30, 620), fill=INK, anchor="mm")
        draw.text((kx, 440), "Puedes intentarlo de nuevo cuando quieras", font=jp_sans(16), fill=INK_SOFT, anchor="mm")
    else:
        draw.text((kx, 402), "Puedes intentarlo de nuevo", font=serif(30, 620), fill=INK, anchor="mm")
        draw.text((kx, 440), "¡No te rindas! もう一度頑張ろう", font=jp_sans(17), fill=INK_SOFT, anchor="mm")

    # Caja de puntuación
    box_w, box_h = 260, 72
    bx0, bx1 = kx - box_w / 2, kx + box_w / 2
    by0, by1 = 468, 468 + box_h
    draw.rounded_rectangle((bx0, by0, bx1, by1), radius=18, fill=mix(accent, PAPER, 0.86),
                           outline=(*accent_deep, 140), width=2)
    spaced(draw, bx0 + 22, by0 + 14, "PUNTUACIÓN", sans(9, True), MUTED, spacing=2.0)
    draw.text((bx1 - 22, by0 + 38), f"{score}/{max_score}", font=serif(36, 700), fill=accent_deep, anchor="rm")
    draw_hex(draw, bx0 + 16, by0 + 36, 5, fill=accent)

    for i, cx in enumerate((kx - 60, kx, kx + 60)):
        draw_hex(draw, cx, 554 + (0 if i == 1 else -5), 8,
                 fill=(*accent_soft, 255) if i == 1 else None,
                 outline=(*accent_deep, 90), width=1)

    draw_footer(draw, "BTV · HANNY QUIZ", "vuelve a intentarlo cuando quieras", accent)
    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(out_path, "PNG")
    print(f"Success: {out_path}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("bg_path"); p.add_argument("avatar_url"); p.add_argument("role_name")
    p.add_argument("passed"); p.add_argument("score", type=int)
    p.add_argument("max_score", type=int); p.add_argument("username"); p.add_argument("output_path")
    p.add_argument("mode", nargs="?", default=None)
    a = p.parse_args()
    passed = a.passed.lower() == "true"
    if a.mode == "noquiz":
        generate_legacy(a.bg_path, a.avatar_url, a.role_name, passed, a.score, a.max_score, a.username, a.output_path, a.mode)
    elif a.mode == "cancelled":
        generate_fail(a.avatar_url, a.role_name, a.score, a.max_score, a.username, a.output_path, mode="cancelled")
    elif passed:
        generate_win(a.bg_path, a.avatar_url, a.role_name, a.score, a.max_score, a.username, a.output_path)
    else:
        generate_fail(a.avatar_url, a.role_name, a.score, a.max_score, a.username, a.output_path)
