#!/usr/bin/env python3
"""Tarjeta PNG de resultado de duelo ranked (ganador o perdedor).
Estética Hanny: papel washi, panal, tinta marrón, acento del rol y Elo/puesto."""
import sys, os, json, math
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from generate_duel_card import (
    PAPER, PAPER_DARK, INK, INK_SOFT, MUTED, GOLD,
    hex_rgb, mix, serif, mincho, sans, jp_sans, fit, hexagon, draw_hex,
    spaced, spaced_width, SCALE, SDraw, load_avatar
)
from generate_hanny_card import make_canvas, draw_header, draw_footer, has_jp

W, H = 1200, 630

WIN_COLOR = (58, 128, 84)
LOSS_COLOR = (158, 62, 62)
DRAW_COLOR = (128, 108, 86)


def truncate(draw, text, font, max_width):
    text = str(text or "")
    if draw.textlength(text, font=font) <= max_width:
        return text
    s = text
    while len(s) > 1 and draw.textlength(s + "…", font=font) > max_width:
        s = s[:-1]
    return s.rstrip() + "…"


def outcome_style(outcome):
    if outcome == "win":
        return "VICTORIA", WIN_COLOR
    if outcome == "loss":
        return "DERROTA", LOSS_COLOR
    return "EMPATE", DRAW_COLOR


def delta_text(value):
    n = int(value or 0)
    return f"+{n}" if n > 0 else str(n)


def build_result(data):
    accent = hex_rgb(data.get("accent"), (201, 154, 46))
    canvas, draw, accent, accent_soft, accent_deep = make_canvas(accent, seed=91)
    label, outcome_color = outcome_style(str(data.get("outcome") or "draw"))
    custom_label = str(data.get("resultLabel") or "").strip()
    if custom_label:
        label = custom_label

    deck_label = str(data.get("deckLabel") or "BTV")
    mode_label = str(data.get("modeLabel") or "Ranked")
    role_name = str(data.get("roleName") or "見習い")
    username = str(data.get("username") or "Unknown")
    score = int(data.get("score") or 0)

    x0, x1 = 392, 1140

    # Cabecera propia (sin duplicar etiquetas ni solapar el título)
    draw_hex(draw, 70, 54, 20, fill=accent, outline=INK, width=3)
    draw_hex(draw, 70, 54, 11, fill=PAPER, outline=accent_deep, width=1)
    draw_hex(draw, 70, 54, 4.5, fill=accent_deep)
    header_title = "Resultado de duelo"
    title_font = mincho(31) if has_jp(header_title) else serif(32, 680)
    draw.text((102, 24), header_title, font=title_font, fill=INK)
    spaced(draw, 104, 68, f"BTV · KOTOBA DUELS · {deck_label.upper()} · {mode_label.upper()}", sans(11, True), MUTED, spacing=2.4)
    spaced(draw, x1, 40, "RANKED ELO" if mode_label.lower() == "ranked" else "CASUAL", sans(12, True), MUTED, spacing=3.0, anchor="r")
    draw.line((64, 96, W - 64, 96), fill=(*GOLD, 150), width=1)

    # ── Columna izquierda: avatar, nombre, rol, resultado y puntos ──────────
    pcx = 206
    acy = 224
    draw_hex(draw, pcx, acy, 122, fill=INK)
    draw_hex(draw, pcx, acy, 116, fill=accent)
    draw_hex(draw, pcx, acy, 108, fill=PAPER)
    draw_hex(draw, pcx, acy, 103, fill=accent_soft)

    avatar = load_avatar(data.get("avatarUrl"))
    ar = 97
    if avatar:
        side = min(avatar.width, avatar.height)
        avatar = avatar.crop(((avatar.width - side) // 2, (avatar.height - side) // 2,
                             (avatar.width + side) // 2, (avatar.height + side) // 2))
        avatar = avatar.resize((ar * 2 * SCALE, ar * 2 * SCALE), Image.LANCZOS)
        mask = Image.new("L", (ar * 2 * SCALE, ar * 2 * SCALE), 0)
        md = SDraw(mask)
        md.polygon([(ar + (x - ar), ar + (y - ar)) for (x, y) in hexagon(ar, ar, ar - 2)], fill=255)
        canvas.paste(avatar, ((pcx - ar) * SCALE, (acy - ar) * SCALE), mask)
        draw = SDraw(canvas)
    else:
        initial = (username.strip()[:1] or "?").upper()
        if has_jp(initial):
            draw.text((pcx, acy - 2), initial, font=mincho(86), fill=INK, anchor="mm")
        else:
            draw.text((pcx, acy - 4), initial, font=serif(92, 700), fill=INK, anchor="mm")

    inner_ring = hexagon(pcx, acy, 101)
    draw.line(inner_ring + [inner_ring[0]], fill=(255, 255, 255, 130), width=2)

    name_font = fit(lambda s: mincho(s) if has_jp(username) else serif(s, 650), username, 320, 36, 16)
    draw.text((pcx, 386), truncate(draw, username, name_font, 320), font=name_font, fill=INK, anchor="mm")

    role_font = fit(lambda s: mincho(s), role_name, 280, 29, 14)
    draw.text((pcx, 426), role_name, font=role_font, fill=accent_deep, anchor="mm")
    role_w = draw.textlength(role_name, font=role_font)
    draw.line((pcx - role_w / 2 - 44, 426, pcx - role_w / 2 - 13, 426), fill=(*GOLD, 180), width=1)
    draw.line((pcx + role_w / 2 + 13, 426, pcx + role_w / 2 + 44, 426), fill=(*GOLD, 180), width=1)
    draw_hex(draw, pcx - role_w / 2 - 50, 426, 4.2, fill=accent)
    draw_hex(draw, pcx + role_w / 2 + 50, 426, 4.2, fill=accent)

    # Píldora de resultado
    pill_font = sans(15, True)
    pill_w = spaced_width(draw, label, pill_font, 2.6) + 54
    pill_h = 34
    px0 = pcx - pill_w / 2
    py0 = 455
    draw.rounded_rectangle((px0, py0, px0 + pill_w, py0 + pill_h), radius=17, fill=outcome_color)
    spaced(draw, pcx, py0 + 9, label, pill_font, (255, 252, 244), spacing=2.6, anchor="m")

    spaced(draw, pcx, 512, "PUNTOS DEL DUELO", sans(10, True), MUTED, spacing=2.2, anchor="m")
    draw.text((pcx, 543), str(score), font=serif(42, 700), fill=accent_deep, anchor="mm")

    # ── Columna derecha: Elo actual + cambio + puesto ───────────────────────

    is_casual = mode_label.lower() != "ranked"
    opponent = str(data.get("opponentName") or "—")

    if is_casual:
        spaced(draw, x0, 102, "PUNTOS DEL DUELO", sans(11, True), MUTED, spacing=3.0)
        score_font = fit(lambda s: serif(s, 700), str(score), 420, 124, 52, step=2)
        draw.text((x0 - 3, 104), str(score), font=score_font, fill=INK)
        score_w = draw.textlength(str(score), font=score_font)
        draw.line((x0, 252, x0 + min(score_w, 320), 252), fill=(*accent, 230), width=3)
        draw.text((x0, 266), "Duelo casual", font=serif(34, 700), fill=accent_deep)
        draw.text((x0 + 240, 278), "sin cambios de Elo", font=sans(14), fill=MUTED, anchor="lm")

        vline_x = 852
        draw.line((vline_x, 102, vline_x, 312), fill=(*GOLD, 110), width=1)
        draw_hex(draw, vline_x + 20, 108, 5, fill=accent)
        spaced(draw, x1, 102, "MODO", sans(11, True), MUTED, spacing=3.0, anchor="r")
        casual_font = fit(lambda s: serif(s, 700), "CASUAL", 250, 62, 34)
        draw.text((x1, 158), "CASUAL", font=casual_font, fill=INK, anchor="rm")
        draw.text((x1, 207), "sin Elo ni ranking", font=sans(14), fill=MUTED, anchor="rm")
        spaced(draw, x1, 232, "RESULTADO", sans(10, True), MUTED, spacing=2.2, anchor="r")
        pill_font = sans(17, True)
        pill_w = draw.textlength(label, font=pill_font) + 38
        mx0 = x1 - pill_w
        my0 = 252
        draw.rounded_rectangle((mx0, my0, x1, my0 + 34), radius=17, fill=outcome_color)
        draw.text(((mx0 + x1) / 2, my0 + 16), label, font=pill_font, fill=(255, 252, 244), anchor="mm")
        draw.text((x1, 294), "No altera tus puntos", font=sans(12), fill=INK_SOFT, anchor="rm")

        draw.line((x0, 332, x1, 332), fill=(*GOLD, 110), width=1)
        stats = [
            ("RESULTADO", label, outcome_color, lambda s: serif(s, 650)),
            ("OPONENTE", opponent, INK_SOFT, lambda s: jp_sans(s) if has_jp(opponent) else sans(s, True)),
            ("MODO", "Casual", INK, lambda s: sans(s, True)),
            ("DECK", deck_label.upper(), accent_deep, lambda s: serif(s, 650)),
        ]
        fit_labels = {"OPONENTE", "RESULTADO", "MODO", "DECK"}
    else:
        before = int(data.get("ratingBefore") or 0)
        after = int(data.get("ratingAfter") if data.get("ratingAfter") is not None else before)
        delta = int(data.get("delta") if data.get("delta") is not None else after - before)
        delta_color = WIN_COLOR if delta > 0 else LOSS_COLOR if delta < 0 else MUTED

        spaced(draw, x0, 102, "ELO ACTUAL", sans(11, True), MUTED, spacing=3.0)
        elo_font = fit(lambda s: serif(s, 700), str(after), 420, 124, 52, step=2)
        draw.text((x0 - 3, 104), str(after), font=elo_font, fill=INK)
        elo_w = draw.textlength(str(after), font=elo_font)
        draw.line((x0, 252, x0 + min(elo_w, 320), 252), fill=(*accent, 230), width=3)

        delta_font = serif(34, 700)
        delta_label = f"{delta_text(delta)} ELO"
        draw.text((x0, 266), delta_label, font=delta_font, fill=delta_color)
        dw = draw.textlength(delta_label, font=delta_font)
        draw.text((x0 + dw + 18, 278), f"antes {before}", font=sans(14), fill=MUTED, anchor="lm")

        vline_x = 852
        draw.line((vline_x, 102, vline_x, 312), fill=(*GOLD, 110), width=1)
        draw_hex(draw, vline_x + 20, 108, 5, fill=accent)
        spaced(draw, x1, 102, "PUESTO ACTUAL", sans(11, True), MUTED, spacing=3.0, anchor="r")

        rank_before = data.get("rankBefore")
        rank_after = data.get("rankAfter")
        total_after = data.get("totalAfter") or data.get("totalPlayers")
        if rank_after is not None:
            rank_text = f"#{int(rank_after)}"
            sub_text = f"de {int(total_after)}" if total_after else "en el ranking"
        else:
            rank_text = "—"
            sub_text = "sin partida ranked"
        rank_font = fit(lambda s: serif(s, 700), rank_text, 250, 82, 36)
        draw.text((x1, 158), rank_text, font=rank_font, fill=INK, anchor="rm")
        draw.text((x1, 207), sub_text, font=sans(14), fill=MUTED, anchor="rm")

        rank_change = data.get("rankDelta")
        if rank_change is None and rank_before is not None and rank_after is not None:
            rank_change = int(rank_before) - int(rank_after)
        if rank_after is None:
            move_text, move_color = "—", MUTED
        elif rank_before is None:
            move_text, move_color = "NUEVO", accent_deep
        else:
            rc = int(rank_change or 0)
            if rc > 0:
                move_text, move_color = f"▲ +{rc}", WIN_COLOR
            elif rc < 0:
                move_text, move_color = f"▼ {rc}", LOSS_COLOR
            else:
                move_text, move_color = "= 0", MUTED

        spaced(draw, x1, 232, "MOVIMIENTO", sans(10, True), MUTED, spacing=2.2, anchor="r")
        move_font = sans(17, True)
        move_w = draw.textlength(move_text, font=move_font) + 38
        mx0 = x1 - move_w
        my0 = 252
        draw.rounded_rectangle((mx0, my0, x1, my0 + 34), radius=17, fill=move_color)
        draw.text(((mx0 + x1) / 2, my0 + 16), move_text, font=move_font, fill=(255, 252, 244), anchor="mm")

        if rank_before is not None and rank_after is not None:
            pos_line = f"antes #{int(rank_before)} → ahora #{int(rank_after)}"
        elif rank_after is not None:
            pos_line = f"sin puesto → ahora #{int(rank_after)}"
        elif rank_before is not None:
            pos_line = f"antes #{int(rank_before)} → sin puesto"
        else:
            pos_line = "sin puesto en el ranking"
        draw.text((x1, 294), pos_line, font=sans(12), fill=INK_SOFT, anchor="rm")

        draw.line((x0, 332, x1, 332), fill=(*GOLD, 110), width=1)

        stats = [
            ("ELO ANTES", str(before), INK, lambda s: serif(s, 650)),
            ("ELO AHORA", str(after), accent_deep, lambda s: serif(s, 650)),
            ("CAMBIO", delta_text(delta), delta_color, lambda s: serif(s, 650)),
            ("OPONENTE", opponent, INK_SOFT, lambda s: jp_sans(s) if has_jp(opponent) else sans(s, True)),
        ]
        fit_labels = {"OPONENTE"}

    col_w = (x1 - x0) / 4
    for i, (stat_label, value, color, maker) in enumerate(stats):
        cx0 = x0 + i * col_w
        if i > 0:
            draw.line((cx0, 350, cx0, 436), fill=(*INK, 32), width=1)
        spaced(draw, cx0 + 16, 352, stat_label, sans(10, True), MUTED, spacing=2.4)
        if stat_label in fit_labels:
            vf = fit(maker, value, col_w - 34, 26, 13)
            draw.text((cx0 + 16, 392), truncate(draw, value, vf, col_w - 34), font=vf, fill=color, anchor="lm")
        else:
            draw.text((cx0 + 14, 373), value, font=maker(44), fill=color)
        draw_hex(draw, cx0 + 22, 438, 3.0, fill=(*accent, 190))

    # Nota inferior
    spaced(draw, x0, 468, "RESULTADO DEL DUELO", sans(11, True), MUTED, spacing=2.6)
    draw.text((x0 - 2, 486), "¡El Elo ya está actualizado!" if mode_label.lower() == "ranked" else "Duelo casual: el Elo no cambia.",
              font=serif(26, 620), fill=INK)

    draw_footer(draw, "BtV · HONEY DUEL CLUB", "solo quizzes de Hanny cuentan para el Elo", accent)
    canvas.resize((W, H), Image.LANCZOS).convert("RGB").save(data.get("outputPath"), "PNG")


if __name__ == "__main__":
    payload = json.loads(sys.argv[1])
    build_result(payload)
    print("Success")
