#!/usr/bin/env python3
"""Genera la tarjeta PNG de perfil de duelos (/duelo estado).
Estética Hanny: papel washi, panal geométrico, tinta marrón y acentos de miel."""
import sys, os, io, json, math, random, urllib.request
from PIL import Image, ImageDraw, ImageFont, ImageFilter

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FONTS_DIR = os.path.normpath(os.path.join(BASE_DIR, '..', 'fonts'))

def font_path(names, fallback):
    for name in names:
        p = os.path.join(FONTS_DIR, name)
        if os.path.exists(p):
            return p
    return fallback

FONT_PLAYFAIR = font_path(['PlayfairDisplay-Variable.ttf'], '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf')
FONT_MINCHO = font_path(['ShipporiMincho-Bold.ttf', 'NotoSansJP-Medium.ttf'], '/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc')
FONT_SERIF_FALLBACK = '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf'
FONT_NOTO = font_path(['NotoSansJP-Medium.ttf'], 'arial.ttf')

# Supersampling: dibujamos todo al doble y al final reducimos con LANCZOS
# para que hexágonos, marcos y líneas tengan bordes suaves (sin pixelado).
SCALE = 2

class SDraw:
    """Envoltorio de ImageDraw que trabaja en coordenadas lógicas y las escala."""
    def __init__(self, img):
        self._d = ImageDraw.Draw(img)

    def _xy(self, xy):
        s = SCALE
        if isinstance(xy, (list, tuple)):
            if xy and isinstance(xy[0], (list, tuple)):
                return [(p[0] * s, p[1] * s) for p in xy]
            return tuple(v * s for v in xy)
        return xy

    def _w(self, width):
        return max(1, int(round(width * SCALE)))

    def line(self, xy, fill=None, width=1, joint=None):
        return self._d.line(self._xy(xy), fill=fill, width=self._w(width), joint=joint)

    def polygon(self, xy, fill=None, outline=None, width=1):
        return self._d.polygon(self._xy(xy), fill=fill, outline=outline, width=self._w(width))

    def ellipse(self, xy, fill=None, outline=None, width=1):
        return self._d.ellipse(self._xy(xy), fill=fill, outline=outline, width=self._w(width))

    def rectangle(self, xy, fill=None, outline=None, width=1):
        return self._d.rectangle(self._xy(xy), fill=fill, outline=outline, width=self._w(width))

    def rounded_rectangle(self, xy, radius=0, fill=None, outline=None, width=1, **kw):
        return self._d.rounded_rectangle(self._xy(xy), radius=radius * SCALE, fill=fill,
                                         outline=outline, width=self._w(width), **kw)

    def arc(self, xy, start, end, fill=None, width=1):
        return self._d.arc(self._xy(xy), start, end, fill=fill, width=self._w(width))

    def point(self, xy, fill=None):
        return self._d.point(self._xy(xy), fill=fill)

    def text(self, xy, text, font=None, fill=None, anchor=None, **kw):
        return self._d.text(self._xy(xy), text, font=font, fill=fill, anchor=anchor, **kw)

    def textlength(self, text, font=None, **kw):
        return self._d.textlength(text, font=font, **kw) / SCALE

    def textbbox(self, xy, text, font=None, **kw):
        box = self._d.textbbox(self._xy(xy), text, font=font, **kw)
        return tuple(v / SCALE for v in box)

_font_cache = {}
def _cache(key, maker):
    if key not in _font_cache:
        _font_cache[key] = maker()
    return _font_cache[key]

def serif(size, weight=700):
    px = max(1, int(round(size * SCALE)))
    def make():
        if FONT_PLAYFAIR.endswith('DejaVuSerif-Bold.ttf'):
            return ImageFont.truetype(FONT_SERIF_FALLBACK, px)
        f = ImageFont.truetype(FONT_PLAYFAIR, px)
        try:
            f.set_variation_by_axes([weight])
        except Exception:
            pass
        return f
    return _cache(('serif', size, weight), make)

def mincho(size):
    px = max(1, int(round(size * SCALE)))
    return _cache(('mincho', size), lambda: ImageFont.truetype(FONT_MINCHO, px))

def sans(size, bold=False):
    names = ['DejaVuSans-Bold.ttf', 'DejaVuSans.ttf'] if bold else ['DejaVuSans.ttf']
    path = font_path(names, 'arial.ttf')
    px = max(1, int(round(size * SCALE)))
    return _cache(('sans', size, bold), lambda: ImageFont.truetype(path, px))

def jp_sans(size):
    px = max(1, int(round(size * SCALE)))
    return _cache(('jp_sans', size), lambda: ImageFont.truetype(FONT_NOTO, px))

INK = (42, 30, 22)
INK_SOFT = (92, 74, 58)
MUTED = (128, 108, 86)
PAPER = (246, 239, 224)
PAPER_DARK = (236, 225, 203)
GOLD = (184, 140, 62)

def hex_rgb(value, default=(217, 162, 59)):
    try:
        v = str(value or '').lstrip('#')
        if len(v) == 6:
            return tuple(int(v[i:i + 2], 16) for i in (0, 2, 4))
    except Exception:
        pass
    return default

def mix(c1, c2, t):
    return tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))

def load_avatar(url):
    if not url or url == 'none':
        return None
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=8) as r:
            return Image.open(io.BytesIO(r.read())).convert('RGBA')
    except Exception:
        return None

def fit(font_maker, text, max_width, start, min_size=12, step=1):
    """font_maker(size) -> font. Devuelve la fuente más grande que quepa."""
    size = start
    probe = SDraw(Image.new('RGB', (16, 16)))
    while size > min_size:
        f = font_maker(size)
        if probe.textlength(text, font=f) <= max_width:
            return f
        size -= step
    return font_maker(min_size)

def hexagon(cx, cy, r):
    return [(cx + r * math.cos(math.radians(60 * i - 30)),
             cy + r * math.sin(math.radians(60 * i - 30))) for i in range(6)]

def draw_hex(d, cx, cy, r, fill=None, outline=None, width=1):
    pts = hexagon(cx, cy, r)
    d.polygon(pts, fill=fill)
    if outline:
        d.line(pts + [pts[0]], fill=outline, width=width, joint="curve")

def spaced(draw, x, y, text, font, fill, spacing=2.4, anchor="l"):
    widths = [draw.textlength(ch, font=font) for ch in text]
    total = sum(widths) + spacing * max(0, len(text) - 1)
    if anchor == "r":
        x -= total
    elif anchor == "m":
        x -= total / 2
    for ch, w in zip(text, widths):
        draw.text((x, y), ch, font=font, fill=fill)
        x += w + spacing
    return total

def spaced_width(draw, text, font, spacing=2.4):
    return sum(draw.textlength(ch, font=font) for ch in text) + spacing * max(0, len(text) - 1)

def build(data):
    W, H = 1200, 630
    accent = hex_rgb(data.get('accent'), (217, 162, 59))
    accent_soft = mix(accent, PAPER, 0.72)
    accent_deep = mix(accent, INK, 0.38)

    # ── Fondo: papel washi con textura y panal tenue ───────────────────────
    canvas = Image.new('RGBA', (W * SCALE, H * SCALE), (*PAPER, 255))
    rng = random.Random(7)
    tex = Image.new('RGBA', (W * SCALE, H * SCALE), (0, 0, 0, 0))
    td = SDraw(tex)
    for _ in range(2600):
        x, y = rng.uniform(0, W), rng.uniform(0, H)
        r = rng.choice([0.6, 0.7, 0.9, 1.2])
        tone = rng.choice([(120, 96, 66, 14), (255, 255, 255, 22), (184, 140, 62, 12)])
        td.ellipse((x - r, y - r, x + r, y + r), fill=tone)
    for _ in range(46):
        x, y = rng.uniform(0, W), rng.uniform(0, H)
        ln = rng.uniform(18, 70)
        td.line((x, y, x + ln, y + rng.uniform(-2, 2)), fill=(143, 110, 70, 16), width=1)
    canvas = Image.alpha_composite(canvas, tex)

    # Panal geométrico de fondo
    honey = Image.new('RGBA', (W * SCALE, H * SCALE), (0, 0, 0, 0))
    hd = SDraw(honey)
    r = 34
    dx = math.sqrt(3) * r
    dy = 1.5 * r
    for row in range(-1, int(H / dy) + 2):
        for col in range(-1, int(W / dx) + 2):
            cx = col * dx + (dx / 2 if row % 2 else 0)
            cy = row * dy
            pts = hexagon(cx, cy, r)
            hd.line(pts + [pts[0]], fill=(170, 136, 86, 26), width=1)
    canvas = Image.alpha_composite(canvas, honey)

    # Lavado de color suave y racimo de panal en esquinas
    wash = Image.new('RGBA', (W * SCALE, H * SCALE), (0, 0, 0, 0))
    wd = SDraw(wash)
    wd.ellipse((-140, -160, 390, 250), fill=(*accent, 26))
    wd.ellipse((880, 400, 1390, 800), fill=(*accent, 22))
    canvas = Image.alpha_composite(canvas, wash)

    cluster = Image.new('RGBA', (W * SCALE, H * SCALE), (0, 0, 0, 0))
    cd = SDraw(cluster)
    # panal decorativo inferior derecha
    for (cx, cy, fill) in [(1150, 596, (*accent, 46)), (1110, 575, (*accent, 30)), (1150, 554, None),
                           (1070, 617, (*accent, 24)), (1110, 638, None)]:
        pts = hexagon(cx, cy, 25)
        if fill:
            cd.polygon(pts, fill=fill)
        cd.line(pts + [pts[0]], fill=(*accent_deep, 80), width=2)
    # panal superior izquierda
    for (cx, cy, fill) in [(58, 70, (*accent, 42)), (98, 91, None), (58, 112, (*accent, 28)), (18, 91, None)]:
        pts = hexagon(cx, cy, 23)
        if fill:
            cd.polygon(pts, fill=fill)
        cd.line(pts + [pts[0]], fill=(*accent_deep, 70), width=2)
    canvas = Image.alpha_composite(canvas, cluster)
    draw = SDraw(canvas)

    # ── Marco doble con esquinas de hexágono ───────────────────────────────
    frame = Image.new('RGBA', (W * SCALE, H * SCALE), (0, 0, 0, 0))
    fd = SDraw(frame)
    fd.rounded_rectangle((18, 18, W - 18, H - 18), radius=22, outline=(*INK, 210), width=2)
    fd.rounded_rectangle((27, 27, W - 27, H - 27), radius=16, outline=(*GOLD, 150), width=1)
    for (cx, cy) in [(18, 18), (W - 18, 18), (18, H - 18), (W - 18, H - 18)]:
        draw_hex(fd, cx, cy, 9, fill=PAPER, outline=INK, width=2)
        draw_hex(fd, cx, cy, 3.5, fill=GOLD)
    canvas = Image.alpha_composite(canvas, frame)
    draw = SDraw(canvas)

    # ── Columna izquierda: avatar hexagonal + identidad ────────────────────
    pcx = 206
    # sombra suave
    sh = Image.new('RGBA', (W * SCALE, H * SCALE), (0, 0, 0, 0))
    sd = SDraw(sh)
    sd.polygon(hexagon(pcx, 206 + 10, 122), fill=(42, 30, 22, 46))
    sh = sh.filter(ImageFilter.GaussianBlur(radius=7 * SCALE))
    canvas = Image.alpha_composite(canvas, sh)
    draw = SDraw(canvas)

    draw_hex(draw, pcx, 206, 122, fill=INK)
    draw_hex(draw, pcx, 206, 116, fill=accent)
    draw_hex(draw, pcx, 206, 108, fill=PAPER)
    draw_hex(draw, pcx, 206, 103, fill=accent_soft)

    avatar = load_avatar(data.get('avatarUrl'))
    ar = 97
    if avatar:
        side = min(avatar.width, avatar.height)
        avatar = avatar.crop(((avatar.width - side) // 2, (avatar.height - side) // 2,
                             (avatar.width + side) // 2, (avatar.height + side) // 2))
        avatar = avatar.resize((ar * 2 * SCALE, ar * 2 * SCALE), Image.LANCZOS)
        mask = Image.new('L', (ar * 2 * SCALE, ar * 2 * SCALE), 0)
        md = SDraw(mask)
        md.polygon([(ar + (x - ar) , ar + (y - ar)) for (x, y) in hexagon(ar, ar, ar - 2)], fill=255)
        canvas.paste(avatar, ((pcx - ar) * SCALE, (206 - ar) * SCALE), mask)
    else:
        initial = (str(data.get('username') or '?').strip()[:1] or '?').upper()
        draw.text((pcx, 200), initial, font=serif(92, 700), fill=INK, anchor="mm")
    draw = SDraw(canvas)
    # anillo fino interior
    inner_ring = hexagon(pcx, 206, 101)
    draw.line(inner_ring + [inner_ring[0]], fill=(255, 255, 255, 130), width=2)
    # pequeñas marcas de hexágonos en las esquinas del avatar
    for ang in range(0, 360, 60):
        sx = pcx + 132 * math.cos(math.radians(ang - 30))
        sy = 206 + 132 * math.sin(math.radians(ang - 30))
        draw.ellipse((sx - 3.2, sy - 3.2, sx + 3.2, sy + 3.2), fill=GOLD)

    # Nombre
    username = str(data.get('username') or 'Unknown')
    if any(ord(ch) > 127 for ch in username):
        name_font = fit(lambda s: mincho(s), username, 296, 33, 16)
    else:
        name_font = fit(lambda s: serif(s, 650), username, 296, 37, 16)
    draw.text((pcx, 372), username, font=name_font, fill=INK, anchor="mm")

    # Rol de Hanny
    role_name = str(data.get('roleName') or '見習い')
    role_font = fit(lambda s: mincho(s), role_name, 270, 30, 14)
    role_w = draw.textlength(role_name, font=role_font)
    draw.text((pcx, 420), role_name, font=role_font, fill=accent_deep, anchor="mm")
    # adorno fino a los lados del rol
    side_y = 421
    draw.line((pcx - role_w / 2 - 46, side_y, pcx - role_w / 2 - 14, side_y), fill=(*GOLD, 180), width=1)
    draw.line((pcx + role_w / 2 + 14, side_y, pcx + role_w / 2 + 46, side_y), fill=(*GOLD, 180), width=1)
    draw_hex(draw, pcx - role_w / 2 - 52, side_y, 4.5, fill=accent)
    draw_hex(draw, pcx + role_w / 2 + 52, side_y, 4.5, fill=accent)

    spaced(draw, pcx, 448, "HONEY RANK", sans(11, True), MUTED, spacing=3.0, anchor="m")

    # Racha
    streak = int(data.get('streak') or 0)
    best = max(0, int(data.get('bestStreak') or 0))
    streak_text = f"RACHA  {'+' if streak > 0 else ''}{streak}"
    st_font = sans(12, True)
    st_w = spaced_width(draw, streak_text, st_font, 1.8)
    best_text = f"MEJOR  +{best}"
    b_w = spaced_width(draw, best_text, st_font, 1.8)
    gap = 26
    start_x = pcx - (st_w + gap + b_w) / 2
    streak_color = accent_deep if streak > 0 else (INK_SOFT if streak < 0 else MUTED)
    spaced(draw, start_x, 484, streak_text, st_font, streak_color, spacing=1.8)
    draw_hex(draw, start_x + st_w + gap / 2, 491, 3.2, fill=GOLD)
    spaced(draw, start_x + st_w + gap, 484, best_text, st_font, MUTED, spacing=1.8)

    # Panal decorativo bajo el perfil
    for i, cx in enumerate((pcx - 30, pcx, pcx + 30)):
        draw_hex(draw, cx, 558 + (0 if i == 1 else -6), 11,
                 fill=(*accent_soft, 255) if i == 1 else None,
                 outline=(*accent_deep, 120), width=1)

    # ── Columna derecha ────────────────────────────────────────────────────
    x0, x1 = 392, 1140

    # Cabecera
    spaced(draw, x0, 54, "HONEY DUEL RECORD", sans(12, True), MUTED, spacing=3.2)
    spaced(draw, x1, 54, "RANKED ELO", sans(12, True), MUTED, spacing=3.2, anchor="r")
    draw.line((x0, 80, x1, 80), fill=(*GOLD, 150), width=1)

    # Elo gigante
    spaced(draw, x0, 102, "ELO RATING", sans(11, True), MUTED, spacing=3.0)
    rating = int(data.get('rating') or 1000)
    peak = int(data.get('peak') or rating)
    elo_font = fit(lambda s: serif(s, 700), str(rating), 420, 120, 52, step=2)
    draw.text((x0 - 3, 108), str(rating), font=elo_font, fill=INK)
    # subrayado de acento
    elo_w = draw.textlength(str(rating), font=elo_font)
    draw.line((x0, 251, x0 + min(elo_w, 320), 251), fill=(*accent, 230), width=3)
    draw.text((x0 + 2, 262), f"PICO  {peak}", font=sans(14, True), fill=INK_SOFT)

    # Puesto
    vline_x = 934
    draw.line((vline_x, 102, vline_x, 246), fill=(*GOLD, 110), width=1)
    rx = x1
    draw_hex(draw, vline_x + 20, 108, 5, fill=accent)
    spaced(draw, rx, 102, "PUESTO", sans(11, True), MUTED, spacing=3.0, anchor="r")
    rank = data.get('rank')
    total = data.get('totalPlayers')
    if rank:
        rank_text = f"#{int(rank)}"
        sub_text = f"de {int(total)}" if total else "en el ranking"
    else:
        rank_text = "—"
        sub_text = "sin partidas ranked"
    rank_font = fit(lambda s: serif(s, 700), rank_text, 210, 78, 34)
    draw.text((rx, 172), rank_text, font=rank_font, fill=INK, anchor="rm")
    draw.text((rx, 234), sub_text, font=sans(14), fill=MUTED, anchor="rm")

    # Línea divisoria
    draw.line((x0, 300, x1, 300), fill=(*GOLD, 110), width=1)

    # Estadísticas (columnas editoriales)
    games = int(data.get('games') or 0)
    wins = int(data.get('wins') or 0)
    losses = int(data.get('losses') or 0)
    draws = int(data.get('draws') or 0)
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
            draw.line((cx0, 316, cx0, 396), fill=(*INK, 32), width=1)
        spaced(draw, cx0 + 18, 312, label, sans(11, True), MUTED, spacing=2.6)
        draw.text((cx0 + 16, 338), value, font=serif(48, 650), fill=color)
        draw_hex(draw, cx0 + 24, 400, 3.2, fill=(*accent, 190))

    # Tasa de victoria con celdas de panal
    winrate = round(wins / games * 100) if games > 0 else 0
    spaced(draw, x0, 426, "TASA DE VICTORIA", sans(11, True), MUTED, spacing=2.6)
    draw.text((x0 - 2, 442), f"{winrate}%", font=serif(46, 700), fill=accent_deep)
    spaced(draw, x1, 428, f"{wins}V · {losses}D · {draws}E", sans(12, True), MUTED, spacing=1.6, anchor="r")

    cells = 10
    filled = min(cells, max(0, round(winrate / 10))) if games > 0 else 0
    cell_r = 17
    step = 43
    total_w = (cells - 1) * step + math.sqrt(3) * cell_r
    start_cx = x0 + (x1 - x0) - total_w + (math.sqrt(3) * cell_r) / 2
    cell_cy = 494
    for i in range(cells):
        cx = start_cx + i * step
        if i < filled:
            draw_hex(draw, cx, cell_cy, cell_r, fill=accent, outline=accent_deep, width=2)
            draw_hex(draw, cx, cell_cy, cell_r - 6, outline=(255, 255, 255, 80), width=1)
        else:
            draw_hex(draw, cx, cell_cy, cell_r, fill=PAPER_DARK, outline=(*INK, 55), width=1)

    # Pie
    draw.line((x0, 552, x1, 552), fill=(*GOLD, 110), width=1)
    spaced(draw, x0, 570, "BtV · KOTOBA DUELS", sans(11, True), MUTED, spacing=2.6)
    draw.text((x1, 570), "solo quizzes de Hanny cuentan para el Elo", font=sans(13), fill=MUTED, anchor="ra")

    out = data.get('outputPath')
    canvas.resize((W, H), Image.LANCZOS).convert('RGB').save(out, 'PNG')
    print(f"Success: {out}")

if __name__ == '__main__':
    payload = json.loads(sys.argv[1])
    build(payload)
