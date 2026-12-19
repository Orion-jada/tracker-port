#!/usr/bin/env python3
"""Generate the synthetic physics lab video for the Tracker Port tutorial.

Creates assets/ball-toss-tutorial.mp4 (960x540, 30 fps, 60 frames = 2.00 s)
with exact SI physics at 200.0 px/m and origin at (110.0, 420.0):

  - 1.00 m calibration meter stick: (120.0, 478.0) to (320.0, 478.0) -> 200.0 px/m
  - Orange Ball (Track 1, 0.25 kg): spring launch on frames 0..4, pure ballistic
    free flight on frames 5..38 (vx = +1.50 m/s, vy0 = +5.30 m/s, ay = -9.81 m/s^2),
    elastic bounce (e = 0.65) on the tabletop at frame ~38.08, second free-flight
    arc on frames 39..59.
  - Blue Ball (Track 2, 0.35 kg): synchronous 1D vertical toss at x = 745.0 px
    with the exact same y(t) as Orange Ball, demonstrating independence of x and y
    motion in Compare mode and Center-of-Mass motion in System mode.
  - Green Spring-Mass (Track 3, 0.15 kg): vertical simple harmonic oscillator at
    x = 870.0 px, y_eq = 240.0 px, A = 0.450 m (90 px), f = 1.250 Hz (T = 0.800 s,
    2.50 full cycles across 60 frames), demonstrating Sinusoidal curve fitting.

Pass --benchmark to generate the separate 1080p 120 fps browser benchmark.
Requires only Python 3 stdlib and ffmpeg on PATH.
"""
from __future__ import annotations

import math
import subprocess
import sys
from pathlib import Path

WIDTH = 960
HEIGHT = 540
FPS = 30
FRAME_COUNT = 60

# Exact calibration geometry
PIXELS_PER_METER = 200.0
ORIGIN_X = 110.0
ORIGIN_Y = 420.0
TABLE_Y = 434.0  # Orange ball (r=14) rests directly on tabletop at y=420

RULER_AX = 120.0
RULER_BX = 320.0
RULER_Y = 478.0

# Exact physics constants
G = 9.81
LAUNCH_FRAME = 5
LAUNCH_Y0_M = 0.120  # 24 px above tabletop at release
ORANGE_VX_M_S = 1.50
ORANGE_VY0_M_S = 5.30
RESTITUTION = 0.65

BLUE_X_PX = 745.0
SPRING_X_PX = 870.0
SPRING_ANCHOR_Y_PX = 72.0
SPRING_EQ_Y_PX = 240.0
SPRING_AMP_M = 0.450
SPRING_FREQ_HZ = 1.250

# Solve exact impact time after launch: 0.120 + 5.30*tau - 0.5*9.81*tau^2 = 0
TAU_BOUNCE = (
    ORANGE_VY0_M_S + math.sqrt(ORANGE_VY0_M_S**2 + 2.0 * G * LAUNCH_Y0_M)
) / G
VY_IN_BOUNCE = ORANGE_VY0_M_S - G * TAU_BOUNCE
VY_OUT_BOUNCE = -RESTITUTION * VY_IN_BOUNCE

# Compact 5x7 pixel font for crisp lab markings
FONT_5X7: dict[str, list[str]] = {
    "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "3": ["01110", "10001", "00001", "00110", "00001", "10001", "01110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    "C": ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "F": ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
    "G": ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
    "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    "M": ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "P": ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    "V": ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    "X": ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
    "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
    "m": ["00000", "00000", "11010", "10101", "10101", "10001", "10001"],
    "s": ["00000", "00000", "01111", "10000", "01110", "00001", "11110"],
    ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
    "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
    "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
    ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
    "·": ["00000", "00000", "00000", "00100", "00000", "00000", "00000"],
    " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
}


def clamp_byte(v: float) -> int:
    if v <= 0.0:
        return 0
    if v >= 255.0:
        return 255
    return int(v + 0.5)


def blend_pixel(buf: bytearray, x: int, y: int, r: float, g: float, b: float, a: float) -> None:
    if x < 0 or x >= WIDTH or y < 0 or y >= HEIGHT or a <= 0.0:
        return
    idx = (y * WIDTH + x) * 3
    if a >= 1.0:
        buf[idx] = clamp_byte(r)
        buf[idx + 1] = clamp_byte(g)
        buf[idx + 2] = clamp_byte(b)
    else:
        inv = 1.0 - a
        buf[idx] = clamp_byte(buf[idx] * inv + r * a)
        buf[idx + 1] = clamp_byte(buf[idx + 1] * inv + g * a)
        buf[idx + 2] = clamp_byte(buf[idx + 2] * inv + b * a)


def fill_rect(
    buf: bytearray,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    color: tuple[int, int, int],
    alpha: float = 1.0,
) -> None:
    rx0 = max(0, x0)
    ry0 = max(0, y0)
    rx1 = min(WIDTH, x1)
    ry1 = min(HEIGHT, y1)
    r, g, b = color
    if alpha >= 1.0:
        row = bytes((r, g, b)) * (rx1 - rx0)
        for y in range(ry0, ry1):
            start = (y * WIDTH + rx0) * 3
            buf[start : start + len(row)] = row
    else:
        for y in range(ry0, ry1):
            for x in range(rx0, rx1):
                blend_pixel(buf, x, y, r, g, b, alpha)


def draw_line_aa(
    buf: bytearray,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    thickness: float,
    color: tuple[int, int, int],
    alpha: float = 1.0,
) -> None:
    dx = x1 - x0
    dy = y1 - y0
    seg_len_sq = dx * dx + dy * dy
    half = thickness * 0.5
    pad = int(math.ceil(half + 1.5))
    min_x = max(0, int(math.floor(min(x0, x1))) - pad)
    max_x = min(WIDTH - 1, int(math.ceil(max(x0, x1))) + pad)
    min_y = max(0, int(math.floor(min(y0, y1))) - pad)
    max_y = min(HEIGHT - 1, int(math.ceil(max(y0, y1))) + pad)
    r, g, b = color
    for y in range(min_y, max_y + 1):
        py = y + 0.5
        for x in range(min_x, max_x + 1):
            px = x + 0.5
            if seg_len_sq < 1e-9:
                dist = math.hypot(px - x0, py - y0)
            else:
                t = ((px - x0) * dx + (py - y0) * dy) / seg_len_sq
                if t < 0.0:
                    t = 0.0
                elif t > 1.0:
                    t = 1.0
                dist = math.hypot(px - (x0 + t * dx), py - (y0 + t * dy))
            cov = half + 0.5 - dist
            if cov > 0.0:
                blend_pixel(buf, x, y, r, g, b, alpha * min(1.0, cov))


def draw_text(
    buf: bytearray,
    x: int,
    y: int,
    text: str,
    color: tuple[int, int, int],
    scale: int = 1,
    alpha: float = 1.0,
) -> None:
    r, g, b = color
    cx = x
    for ch in text:
        glyph = FONT_5X7.get(ch, FONT_5X7.get(ch.upper(), FONT_5X7[" "]))
        for gy, row in enumerate(glyph):
            for gx, bit in enumerate(row):
                if bit == "1":
                    for sy in range(scale):
                        for sx in range(scale):
                            blend_pixel(buf, cx + gx * scale + sx, y + gy * scale + sy, r, g, b, alpha)
        cx += 6 * scale


def draw_sphere(
    buf: bytearray,
    cx: float,
    cy: float,
    radius: float,
    base_rgb: tuple[float, float, float],
    ring_rgb: tuple[float, float, float],
    dot_rgb: tuple[float, float, float],
) -> None:
    """Render an antialiased 3D-shaded sphere with a high-contrast fiducial target."""
    pad = int(math.ceil(radius + 2.0))
    x0 = max(0, int(math.floor(cx)) - pad)
    x1 = min(WIDTH - 1, int(math.ceil(cx)) + pad)
    y0 = max(0, int(math.floor(cy)) - pad)
    y1 = min(HEIGHT - 1, int(math.ceil(cy)) + pad)

    # Light direction normalized: upper-left front
    lx, ly, lz = -0.45, -0.55, 0.70356
    br, bg, bb = base_rgb
    rr, rg, rb = ring_rgb
    dr, dg, db = dot_rgb
    r_inv = 1.0 / radius
    offsets = (-0.333333, 0.0, 0.333333)

    for py in range(y0, y1 + 1):
        for px in range(x0, x1 + 1):
            # Fast bounding check before 3x3 supersampling
            dx0 = (px + 0.5) - cx
            dy0 = (py + 0.5) - cy
            d0 = math.hypot(dx0, dy0)
            if d0 > radius + 1.2:
                continue

            acc_r = 0.0
            acc_g = 0.0
            acc_b = 0.0
            hits = 0

            for oy in offsets:
                ny = ((py + 0.5 + oy) - cy) * r_inv
                for ox in offsets:
                    nx = ((px + 0.5 + ox) - cx) * r_inv
                    dist_sq = nx * nx + ny * ny
                    if dist_sq >= 1.0:
                        continue
                    hits += 1
                    dist = math.sqrt(dist_sq)
                    nz = math.sqrt(1.0 - dist_sq)

                    # Fiducial pattern on front face for subpixel template lock
                    if dist < 0.24:
                        sr, sg, sb = dr, dg, db
                    elif 0.44 < dist < 0.62:
                        sr, sg, sb = rr, rg, rb
                    elif (abs(nx) < 0.075 and 0.24 <= dist <= 0.76) or (
                        abs(ny) < 0.075 and 0.24 <= dist <= 0.76
                    ):
                        sr, sg, sb = rr, rg, rb
                    else:
                        sr, sg, sb = br, bg, bb

                    # Diffuse + subtle rim + crisp specular highlight
                    ndotl = max(0.0, nx * lx + ny * ly + nz * lz)
                    shade = 0.34 + 0.68 * ndotl
                    # Half-vector for Blinn-Phong specular
                    hx, hy, hz = lx, ly, lz + 1.0
                    h_len = math.sqrt(hx * hx + hy * hy + hz * hz)
                    ndoth = max(0.0, (nx * hx + ny * hy + nz * hz) / h_len)
                    spec = (ndoth**26) * 85.0
                    rim = ((1.0 - nz) ** 2.6) * 24.0

                    acc_r += min(255.0, sr * shade + spec + rim)
                    acc_g += min(255.0, sg * shade + spec + rim)
                    acc_b += min(255.0, sb * shade + spec + rim)

            if hits > 0:
                inv_hits = 1.0 / hits
                blend_pixel(
                    buf,
                    px,
                    py,
                    acc_r * inv_hits,
                    acc_g * inv_hits,
                    acc_b * inv_hits,
                    hits / 9.0,
                )


def draw_shadow(buf: bytearray, cx: float, height_px: float, ball_radius: float) -> None:
    """Soft contact shadow on the tabletop directly beneath a ball."""
    h_frac = max(0.0, min(1.0, height_px / 320.0))
    rx = ball_radius * (1.05 + 0.85 * h_frac)
    ry = 3.2 + 2.2 * h_frac
    strength = 0.44 * (1.0 - 0.72 * h_frac)
    cy = TABLE_Y + 3.0
    x0 = max(0, int(cx - rx - 2))
    x1 = min(WIDTH - 1, int(cx + rx + 2))
    y0 = max(int(TABLE_Y), int(cy - ry - 1))
    y1 = min(HEIGHT - 1, int(cy + ry + 1))
    for y in range(y0, y1 + 1):
        dy = (y - cy) / ry
        for x in range(x0, x1 + 1):
            dx = (x - cx) / rx
            d2 = dx * dx + dy * dy
            if d2 < 1.0:
                a = strength * (1.0 - d2) ** 1.6
                blend_pixel(buf, x, y, 8.0, 10.0, 14.0, a)


def draw_launcher(buf: bytearray, cx: float, top_y: float) -> None:
    """Compact brass-and-steel mechanical spring launcher on the tabletop."""
    base_y = int(TABLE_Y)
    x_i = int(round(cx))
    # Housing base sitting on tabletop
    fill_rect(buf, x_i - 16, base_y - 6, x_i + 16, base_y, (72, 82, 96))
    fill_rect(buf, x_i - 16, base_y - 6, x_i + 16, base_y - 5, (112, 124, 142))
    # Plunger shaft from base up to top_y
    plunger_top = min(base_y - 6, int(round(top_y)))
    if plunger_top < base_y - 6:
        fill_rect(buf, x_i - 3, plunger_top, x_i + 3, base_y - 6, (158, 166, 178))
    # Launch cradle plate
    fill_rect(buf, x_i - 12, plunger_top - 3, x_i + 12, plunger_top + 1, (206, 166, 92))
    fill_rect(buf, x_i - 12, plunger_top - 3, x_i + 12, plunger_top - 2, (238, 206, 134))


def draw_spring(buf: bytearray, cx: float, top_y: float, bottom_y: float) -> None:
    """Crisp helical lab spring connecting the stand arm to the oscillating bob."""
    coils = 11
    amp = 9.0
    stem = 10.0
    draw_line_aa(buf, cx, top_y, cx, top_y + stem, 2.0, (176, 186, 200))
    draw_line_aa(buf, cx, bottom_y - stem, cx, bottom_y, 2.0, (176, 186, 200))
    y_start = top_y + stem
    y_end = bottom_y - stem
    span = max(12.0, y_end - y_start)
    pts: list[tuple[float, float]] = [(cx, y_start)]
    for i in range(coils * 2):
        frac = (i + 0.5) / (coils * 2)
        side = amp if (i % 2 == 0) else -amp
        pts.append((cx + side, y_start + frac * span))
    pts.append((cx, y_end))
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        draw_line_aa(buf, ax, ay, bx, by, 1.9, (186, 198, 214), 0.95)


def build_background(rate: int = FPS) -> bytearray:
    """Render static matte physics lab wall, bench, ring stand, and 1.00 m meter stick."""
    buf = bytearray(WIDTH * HEIGHT * 3)

    # 1. Studio wall gradient with soft radial spotlight (low contrast for clean tracking)
    table_i = int(TABLE_Y)
    for y in range(table_i):
        vy = (y - 190.0) / 360.0
        for x in range(WIDTH):
            vx = (x - 450.0) / 560.0
            vig = max(0.0, 1.0 - 0.36 * (vx * vx + vy * vy))
            r = 25.0 + 18.0 * vig
            g = 31.0 + 21.0 * vig
            b = 40.0 + 25.0 * vig
            idx = (y * WIDTH + x) * 3
            buf[idx] = clamp_byte(r)
            buf[idx + 1] = clamp_byte(g)
            buf[idx + 2] = clamp_byte(b)

    # 2. Subtle architectural backboard grid (every 0.20 m = 40 px from origin)
    for gx in range(int(ORIGIN_X) % 40, WIDTH, 40):
        major = (gx - int(ORIGIN_X)) % 200 == 0
        alpha = 0.085 if major else 0.038
        fill_rect(buf, gx, 0, gx + 1, table_i, (215, 226, 242), alpha)
    for gy in range(int(ORIGIN_Y) % 40, table_i, 40):
        major = (int(ORIGIN_Y) - gy) % 200 == 0
        alpha = 0.085 if major else 0.038
        fill_rect(buf, 0, gy, WIDTH, gy + 1, (215, 226, 242), alpha)

    # 3. Subtle reference origin mark at (110, 420) on wall
    ox, oy = int(ORIGIN_X), int(ORIGIN_Y)
    draw_line_aa(buf, ox - 10, oy, ox + 10, oy, 1.2, (160, 174, 196), 0.35)
    draw_line_aa(buf, ox, oy - 10, ox, oy + 10, 1.2, (160, 174, 196), 0.35)

    # 4. Lab bench tabletop (y = 434..540)
    for y in range(table_i, HEIGHT):
        t = (y - table_i) / max(1, HEIGHT - table_i)
        r = 46.0 - 15.0 * t
        g = 43.0 - 14.0 * t
        b = 41.0 - 13.0 * t
        fill_rect(buf, 0, y, WIDTH, y + 1, (clamp_byte(r), clamp_byte(g), clamp_byte(b)))
    # Crisp tabletop bevel highlight right at y = 434
    fill_rect(buf, 0, table_i, WIDTH, table_i + 2, (124, 128, 138))
    fill_rect(buf, 0, table_i + 2, WIDTH, table_i + 3, (28, 30, 34))

    # 5. Lab ring stand for the Green Spring-Mass oscillator (far right)
    rod_x = 924
    # Heavy cast-iron base plate on bench
    fill_rect(buf, 848, table_i - 8, 938, table_i, (58, 64, 74))
    fill_rect(buf, 848, table_i - 8, 938, table_i - 7, (98, 106, 120))
    # Vertical steel rod
    fill_rect(buf, rod_x - 3, 52, rod_x + 3, table_i - 8, (108, 118, 132))
    fill_rect(buf, rod_x - 2, 52, rod_x, table_i - 8, (148, 158, 172))
    # Horizontal top support arm to SPRING_X_PX
    arm_y = int(SPRING_ANCHOR_Y_PX)
    fill_rect(buf, int(SPRING_X_PX) - 8, arm_y - 5, rod_x + 5, arm_y + 1, (102, 112, 126))
    fill_rect(buf, int(SPRING_X_PX) - 8, arm_y - 5, rod_x + 5, arm_y - 4, (150, 160, 174))
    # Clamp boss on vertical rod
    fill_rect(buf, rod_x - 7, arm_y - 9, rod_x + 7, arm_y + 5, (74, 82, 94))
    # Hook eyelet at SPRING_X_PX
    fill_rect(buf, int(SPRING_X_PX) - 3, arm_y, int(SPRING_X_PX) + 3, arm_y + 5, (188, 196, 210))

    # 6. Physical 1.00 m calibration meter stick mounted cleanly on bench front
    # Exact endpoints: (120.0, 478.0) to (320.0, 478.0) -> 200.0 px = 1.000 m
    ax = int(RULER_AX)
    bx = int(RULER_BX)
    ry = int(RULER_Y)
    bar_h = 18
    top = ry - bar_h // 2
    bot = top + bar_h
    # Drop shadow behind meter stick
    fill_rect(buf, ax - 3, top + 3, bx + 5, bot + 4, (10, 12, 16), 0.55)
    # Stick body border
    fill_rect(buf, ax - 2, top - 1, bx + 2, bot + 1, (22, 24, 28))
    # Alternating 10 cm (20 px) high-contrast yellow & dark-charcoal decimeter bands
    for dec in range(10):
        x0 = ax + dec * 20
        x1 = x0 + 20
        if dec % 2 == 0:
            fill_rect(buf, x0, top, x1, bot, (234, 184, 34))
            # 5 cm midpoint tick
            fill_rect(buf, x0 + 10, top, x0 + 11, top + 6, (30, 32, 36))
        else:
            fill_rect(buf, x0, top, x1, bot, (34, 37, 42))
            fill_rect(buf, x0 + 10, top, x0 + 11, top + 6, (226, 228, 232))
    # Bright crisp calibration end-cap hairlines right at x = 120 and x = 320
    for ex in (ax, bx):
        fill_rect(buf, ex - 1, top - 6, ex + 1, bot + 6, (244, 246, 250))
        fill_rect(buf, ex - 2, ry - 2, ex + 3, ry + 3, (244, 246, 250))
        fill_rect(buf, ex - 1, ry - 1, ex + 2, ry + 2, (24, 26, 30))
    # Clean "1.00 m" label centered under meter stick
    draw_text(buf, ax + 68, bot + 10, "1.00 m", (236, 238, 244), scale=2, alpha=0.92)

    # 7. Subtle studio lab slate in top-left corner (far outside motion paths)
    draw_text(buf, 22, 18, f"BALL TOSS LAB · {rate} FPS", (176, 188, 206), scale=1, alpha=0.65)
    draw_text(buf, 22, 31, "CALIBRATION BAR 1.00 m", (138, 150, 168), scale=1, alpha=0.52)

    return buf


def vertical_toss_y_m(frame: float) -> float:
    """Exact height (m above tabletop ball-center level) for Orange & Blue balls."""
    if frame < LAUNCH_FRAME:
        # Smooth spring push from y = 0.00 m to y = 0.120 m before release at frame 5
        if frame <= 1:
            return 0.0
        u = (frame - 1) / float(LAUNCH_FRAME - 1)  # 0.25, 0.5, 0.75 at frames 2, 3, 4
        return LAUNCH_Y0_M * (u * u)
    tau = (frame - LAUNCH_FRAME) / float(FPS)
    if tau <= TAU_BOUNCE:
        return LAUNCH_Y0_M + ORANGE_VY0_M_S * tau - 0.5 * G * tau * tau
    u = tau - TAU_BOUNCE
    return max(0.0, VY_OUT_BOUNCE * u - 0.5 * G * u * u)


def orange_ball_px(frame: float) -> tuple[float, float]:
    y_m = vertical_toss_y_m(frame)
    if frame <= LAUNCH_FRAME:
        x_m = 0.0
    else:
        tau = (frame - LAUNCH_FRAME) / float(FPS)
        x_m = ORANGE_VX_M_S * tau
    return (ORIGIN_X + x_m * PIXELS_PER_METER, ORIGIN_Y - y_m * PIXELS_PER_METER)


def blue_ball_px(frame: float) -> tuple[float, float]:
    y_m = vertical_toss_y_m(frame)
    return (BLUE_X_PX, ORIGIN_Y - y_m * PIXELS_PER_METER)


def spring_bob_px(frame: float) -> tuple[float, float]:
    t = frame / float(FPS)
    dy_m = SPRING_AMP_M * math.sin(2.0 * math.pi * SPRING_FREQ_HZ * t)
    return (SPRING_X_PX, SPRING_EQ_Y_PX - dy_m * PIXELS_PER_METER)


def render_frame(bg: bytearray, frame: float, index: int) -> bytearray:
    buf = bytearray(bg)

    ox, oy = orange_ball_px(frame)
    bx, by = blue_ball_px(frame)
    sx, sy = spring_bob_px(frame)

    # 1. Mechanical launchers (retract back to rest after frame 5)
    if frame <= LAUNCH_FRAME:
        launcher_top = oy + 14.0
    elif frame <= LAUNCH_FRAME + 3:
        frac = (frame - LAUNCH_FRAME) / 3.0
        launcher_top = (ORIGIN_Y - LAUNCH_Y0_M * PIXELS_PER_METER + 14.0) * (1.0 - frac) + (
            TABLE_Y - 6.0
        ) * frac
    else:
        launcher_top = TABLE_Y - 6.0
    draw_launcher(buf, ORIGIN_X, launcher_top)
    draw_launcher(buf, BLUE_X_PX, launcher_top)

    # 2. Tabletop shadows
    draw_shadow(buf, ox, max(0.0, ORIGIN_Y - oy), 14.0)
    draw_shadow(buf, bx, max(0.0, ORIGIN_Y - by), 13.0)
    draw_shadow(buf, sx, max(0.0, ORIGIN_Y - sy), 13.0)

    # 3. Helical spring connecting stand to green bob
    draw_spring(buf, sx, SPRING_ANCHOR_Y_PX + 4.0, sy - 13.0)

    # 4. Three high-contrast physics spheres with fiducial targets
    # Orange Ball (primary tossed ball)
    draw_sphere(
        buf,
        ox,
        oy,
        14.0,
        base_rgb=(245.0, 114.0, 52.0),
        ring_rgb=(36.0, 24.0, 22.0),
        dot_rgb=(252.0, 250.0, 246.0),
    )
    # Blue Ball (synchronous vertical toss)
    draw_sphere(
        buf,
        bx,
        by,
        13.0,
        base_rgb=(64.0, 148.0, 242.0),
        ring_rgb=(244.0, 248.0, 255.0),
        dot_rgb=(20.0, 34.0, 56.0),
    )
    # Green Spring-Mass (harmonic oscillator)
    draw_sphere(
        buf,
        sx,
        sy,
        13.0,
        base_rgb=(44.0, 194.0, 118.0),
        ring_rgb=(20.0, 44.0, 32.0),
        dot_rgb=(246.0, 252.0, 248.0),
    )

    # 5. Subtle frame index slate in top-right corner
    draw_text(buf, WIDTH - 108, 18, f"FRAME {index:02d}", (166, 178, 196), scale=1, alpha=0.62)
    t_s = frame / float(FPS)
    draw_text(buf, WIDTH - 108, 31, f"T {t_s:0.3f} s", (134, 146, 164), scale=1, alpha=0.52)

    return buf


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    benchmark = "--benchmark" in sys.argv
    rate = 120 if benchmark else FPS
    count = 180 if benchmark else FRAME_COUNT
    out_path = root / "assets" / ("benchmark-120.mp4" if benchmark else "ball-toss-tutorial.mp4")
    out_path.parent.mkdir(parents=True, exist_ok=True)

    bg = build_background(rate)

    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-video_size",
        f"{WIDTH}x{HEIGHT}",
        "-framerate",
        str(rate),
        "-i",
        "pipe:0",
        "-an",
        *(["-vf", "scale=1920:1080"] if benchmark else []),
        "-c:v",
        "libx264",
        "-preset",
        "slow",
        "-crf",
        "16",
        "-pix_fmt",
        "yuv420p",
        "-g",
        "60" if benchmark else "15",
        "-bf",
        "0",
        "-movflags",
        "+faststart",
        str(out_path),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    assert proc.stdin is not None
    try:
        for frame in range(count):
            proc.stdin.write(render_frame(bg, frame * FPS / rate, frame))
    finally:
        proc.stdin.close()
    rc = proc.wait()
    if rc != 0:
        sys.exit(rc)

    size_kb = out_path.stat().st_size / 1024.0
    if benchmark:
        print(f"Wrote {out_path} ({size_kb:.1f} KiB, 1920x1080 @ {rate} fps, {count} frames)")
        return
    print(f"Wrote {out_path} ({size_kb:.1f} KiB, {WIDTH}x{HEIGHT} @ {FPS} fps, {FRAME_COUNT} frames)")
    print(f"  Meter stick: ({RULER_AX}, {RULER_Y}) -> ({RULER_BX}, {RULER_Y}) = 1.00 m ({PIXELS_PER_METER} px/m)")
    print(f"  Orange launch (frame {LAUNCH_FRAME}): {orange_ball_px(LAUNCH_FRAME)}, bounce tau={TAU_BOUNCE:.4f}s (frame {LAUNCH_FRAME + TAU_BOUNCE * FPS:.2f})")
    print(f"  Blue launch   (frame {LAUNCH_FRAME}): {blue_ball_px(LAUNCH_FRAME)}")
    print(f"  Spring start  (frame 0): {spring_bob_px(0)}, f={SPRING_FREQ_HZ} Hz, T={1/SPRING_FREQ_HZ:.3f} s, A={SPRING_AMP_M} m")


if __name__ == "__main__":
    main()
