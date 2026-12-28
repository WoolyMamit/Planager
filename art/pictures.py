"""The project pictures: ten subjects, each drawn in every era's own medium.

  python pictures.py <era> <subject> <file>
"""

import functools
import math
import sys

import numpy as np

import banners as B
from engrave import Engraving, cumulus
from illuminate import AZURE, GOLD, LAPIS, ROSE, VELLUM, VERMILION, Illumination, nebuly, rinceaux, sun_face, castle
from paint import P, Sheet, ellipse, hexrgb, mix, move, normals, resample, ribbon, smooth, spiral
from poster import CREAM, MUSTARD, NAVY, RED, TEAL, Poster, rays, star
from sealife import anemone, bubbles, coral, fish, kelp, pebbles, scallop, snail
from ships import anchor, box, rose, scroll_cloud

W, H = 400, 225
SCALE = 1.6
SUBJECTS = ['lighthouse', 'ship', 'compass', 'chart', 'whale', 'anchor', 'wave', 'harbor', 'stars', 'sextant']
STYLE = {'caravel': 'book', 'tallship': 'print', 'steamship': 'story', 'radar': 'poster'}


def sheet(style, seed):
    return {
        'book': lambda: Illumination(W, H, SCALE, seed=seed), 'print': lambda: Engraving(W, H, SCALE, seed=seed, period=2.6),
        'story': lambda: Sheet(W, H, SCALE, paper='#f3e8d0', seed=seed), 'poster': lambda: Poster(W, H, SCALE, seed=seed),
    }[style]()


# ---------- grounds ----------

def sky(sh, style, horizon, mood='day', sun=None, heaps=()):
    """Sky in the era's manner down to the horizon, with a sun or moon."""
    x0, y0, x1 = -12, -12, W + 12
    full = P(x0, y0, x1, y0, x1, horizon + 4, x0, horizon + 4)
    if style == 'story':
        a, b, c = {'day': ('#f1e8d0', '#bccbcb', '#93a9b4'), 'dusk': ('#efcf98', '#d98f6c', '#9a8094'), 'night': ('#31435d', '#5a7188', '#24344d')}[mood]
        sh.wash(full, a, to=b, angle=90, edge=0, flow=0.25, bloom=0.05)
        for _ in range(5):
            r = sh.rng
            sh.wash(ellipse(r.uniform(0, W), r.uniform(0, horizon), r.uniform(50, 120), r.uniform(10, 26)), c, alpha=r.uniform(0.2, 0.45), soft=9, flow=0.4)
        if mood == 'night':
            for _ in range(70):
                sh.wash(ellipse(sh.rng.uniform(0, W), sh.rng.uniform(0, horizon), sh.rng.choice([0.6, 0.9, 1.5], p=[0.6, 0.3, 0.1]), n=9), '#f7ecd0', edge=0)
        if sun:
            sh.lift(ellipse(*sun, 30), 0.4, 14)
            sh.shape(ellipse(*sun, 15), '#f5e8c4' if mood == 'night' else '#e99a68' if mood == 'dusk' else '#f3d48e', 1.0, to='#f6e2ae', angle=-60)
            if mood != 'night':
                for i in range(24):
                    a = math.pi * i / 12
                    sh.ink([(sun[0] + math.cos(a) * 19, sun[1] + math.sin(a) * 19), (sun[0] + math.cos(a) * (23 + 5 * (i % 2)), sun[1] + math.sin(a) * (23 + 5 * (i % 2)))], 0.8, alpha=0.7)
        cc = {'day': ('#faf3e2', '#b7c3c4'), 'dusk': ('#f7d9ad', '#c78672'), 'night': ('#8796a4', '#4c6076')}[mood]
        for i, (x, y, w) in enumerate(heaps):
            scroll_cloud(sh, x, y, w, *cc, seed=i + 3, line=0.85)
    elif style == 'print':
        x, y = sh.xs, sh.ys
        lowf = sh.low[:sh.H, :sh.W]
        t = {'day': 0.46, 'dusk': 0.56, 'night': 0.78}[mood]
        tone = t * (1 - 0.72 * np.clip(y / horizon, 0, 1)) + 0.05 * lowf + (0.22 if mood == 'night' else 0)
        if sun:
            tone = tone * (1 - 0.95 * np.exp(-(np.hypot(x - sun[0], y - sun[1]) / 46) ** 2))
        r = np.random.default_rng(3)
        puffs = [(cx + a * w * 0.36, cy - (1 - a * a) * w * 0.13 * r.uniform(0.3, 1), w * 0.11 * r.uniform(0.7, 1.3)) for cx, cy, w in heaps for a in r.uniform(-1, 1, 15)]
        phase = y / 2.6 + 0.2 * lowf
        c = {'day': '#a9c6d0', 'dusk': '#e3a98a', 'night': '#6f8bab'}[mood]
        tint = np.broadcast_to(hexrgb(c), x.shape + (3,)).copy()
        if puffs:
            d = cumulus(sh, puffs)
            on = ~np.isnan(d)
            tone = np.where(on, np.nan_to_num(d) + (0.2 if mood == 'night' else 0), tone)
            phase = np.where(on, (y * 0.93 + x * 0.37) / 2.6 + 0.3 * lowf, phase)
            tint[on] = hexrgb('#fbf5e6')
        sh.tone(B.field_box(sh), (y < horizon + 4).astype(np.float32), np.clip(tone, 0, 0.92), tint, phase=phase)
        if mood == 'night':
            for _ in range(50):
                sx, sy = r.uniform(0, W), r.uniform(0, horizon)
                Sheet.wash(sh, ellipse(sx, sy, r.choice([0.8, 1.3]), n=8), '#fbf3dc', edge=0)
        if sun:
            Sheet.wash(sh, ellipse(*sun, 13), '#fbf3dc' if mood == 'night' else '#f6d79a' if mood == 'day' else '#ef9c62', edge=0.2)
            sh.ink(ellipse(*sun, 13), 0.95, closed=True)
            for i in range(44):
                a = 2 * math.pi * i / 44
                sh.ink([(sun[0] + math.cos(a) * 17, sun[1] + math.sin(a) * 17), (sun[0] + math.cos(a) * (25 + 8 * (i % 2)), sun[1] + math.sin(a) * (25 + 8 * (i % 2)))], 0.65, taper=(1, 0.1), alpha=0.7)
    elif style == 'book':
        top, low = {'day': ('#2b5a94', '#e9eede'), 'dusk': ('#9c3527', '#f1b27c'), 'night': ('#14234f', '#33588f')}[mood]
        t = np.clip((B.sh_rows(sh) / horizon - 0.38) / 0.62, 0, 1)[:, None, None] ** 1.1
        sh.rgb[:] = (hexrgb(sh.rich(top)) * (1 - t) + hexrgb(low) * t) * (1 + 0.02 * sh.grain[:sh.H, :sh.W, None] + 0.02 * sh.low[:sh.H, :sh.W, None])
        if mood == 'night':
            for gx in range(8):
                for gy in range(int(horizon / 40)):
                    x, y, q = gx * 56 + 28 * (gy % 2) + 6, 18 + gy * 38, 5 if (gx + gy) % 3 == 0 else 3.4
                    sh.shape(np.array([(x + math.cos(math.pi * i / 6) * (q if i % 2 == 0 else q * 0.38), y + math.sin(math.pi * i / 6) * (q if i % 2 == 0 else q * 0.38)) for i in range(12)]), GOLD, 0.4)
        else:
            for i in range(max(1, int(horizon * 0.62 / 40))):
                rinceaux(sh, -20 + i * 19, W + 30, 20 + i * 42, 15, seed=i + 3)
        for x, y, w in heaps:
            nebuly(sh, x, y, w, 3, dusk={'day': 0, 'dusk': 0.5, 'night': 0.85}[mood])
        if sun:
            sun_face(sh, *sun, 19 if mood != 'night' else 21, moon=mood == 'night')
    else:
        c = {'day': ['#efdfbb', '#a9c4bd'], 'dusk': [RED, '#95241a'], 'night': [NAVY, '#1f3a45']}[mood]
        s = sun or (W * 0.5, horizon)
        rays(sh, *s, c, 28, 700, turn=0.4)
        if sun:
            sh.flat(ellipse(*s, 34, n=70), {'day': RED, 'dusk': MUSTARD, 'night': CREAM}[mood])


def sea(sh, style, sky_kind, rows=((0, 60, 0.5), (1, 40, 0.55), (2, 18, 0.6)), shift=0):
    """The era's own waves, from its banner. rows: wave, height of its crest above the bottom, scale."""
    era = {v: k for k, v in STYLE.items()}[style]
    if style == 'story' and rows[0][0] == 0:  # its water is painted thin, so it needs some behind it
        c = {'day': ('#a9bfba', '#86a39d'), 'dusk': ('#b3a095', '#858a84'), 'night': ('#456070', '#2f4a5b')}[sky_kind]
        top = H - rows[0][1] + 6
        Sheet.wash(sh, P(-9, top, W + 9, top, W + 9, H + 9, -9, H + 9), c[0], to=c[1], edge=0, flow=0.22)
    for n, (i, up, k) in enumerate(rows):
        t = tile(era, i, sky_kind)
        y = H - up
        for x in range(-1, int(W / (t.w * k)) + 2):
            sh.paste(t, x * t.w * k + ((n * 137 + shift) % (t.w * k)) - t.w * k * 0.5, y, k)
        bottom = y + t.h * k
        if bottom < H:
            c = t.rgb[-6:, :].mean((0, 1)) if t.a[-1].mean() > 0.5 else None
            if c is not None:
                Sheet.wash(sh, P(-9, bottom - 1, W + 9, bottom - 1, W + 9, H + 9, -9, H + 9), c, edge=0)


@functools.lru_cache(maxsize=None)
def tile(era, i, kind):
    return B.DRAWN[era][1](i, kind)


def under(sh, style, floor=True):
    """Below the surface: water, weed and stones, in the era's manner."""
    if style == 'poster':
        rays(sh, W * 0.5, -40, [TEAL, '#28595d'], 34, 500, turn=0.3)
        sh.flat(np.vstack([smooth(P(-10, 200, 70, 190, 160, 200, 260, 188, 410, 202), n=8), [[410, 240], [-10, 240]]]), NAVY)
        return
    a, b = {'story': ('#bccdbd', '#7f9f93'), 'print': ('#dfe6d8', '#8fb0a8'), 'book': ('#7fb0c0', '#2b6391')}[style]
    sh.wash(P(-20, -20, W + 20, -20, W + 20, H + 20, -20, H + 20), a, to=b, angle=90, edge=0, flow=0.28, bloom=0.06)
    if style == 'book':
        for i in range(18):
            xs = np.linspace(-5, W + 5, 160)
            sh.ink(np.column_stack([xs, 10 + i * 12 + 2.2 * np.sin(xs / 9 + i * 2)]), 0.9, color='#eef1e6', alpha=0.5, taper=(1, 1))
    for i, (q, w, c) in enumerate(((P(46, 240, 34, 180, 58, 120, 40, 62), 22, 1), (P(84, 240, 98, 190, 80, 150, 96, 112), 16, -1), (P(352, 240, 368, 176, 342, 116, 362, 56), 24, 1), (P(316, 240, 304, 196, 322, 160, 310, 128), 16, -1))):
        kelp(sh, q, w, seed=i + 3, curl=c)
    if floor:
        pebbles(sh, lambda x: 196 + 5 * math.sin(x / 40), -10, W + 10, H + 6, 17, seed=6)


# ---------- subjects ----------

def lighthouse(sh, st):
    sky(sh, st, 168, 'dusk' if st in ('story', 'poster') else 'day', (78, 116) if st != 'poster' else (268, 48), ((150, 58, 110), (350, 96, 90)) if st != 'poster' else ())
    if st == 'poster':
        for a in (176, 158):
            c0, c1 = math.radians(a - 5), math.radians(a + 5)
            sh.dots(np.array([[268, 48], [268 + math.cos(c0) * 420, 48 + math.sin(c0) * 420], [268 + math.cos(c1) * 420, 48 + math.sin(c1) * 420]]), CREAM, (268, 48), (-90, 90), 4.4, 0.7)
    sea(sh, st, 'dusk' if st in ('story', 'poster') else 'day', ((0, 72, 0.55), (1, 56, 0.6)))
    rock = smooth(P(96, 232, 130, 196, 176, 176, 214, 170, 232, 160, 300, 157, 330, 168, 372, 172, 420, 190, 420, 232), n=9)
    sh.shape(np.vstack([rock]), '#8c8a68', 1.2, to='#6e5f4a', angle=90)
    r = np.random.default_rng(4)
    for _ in range(26):
        x, y = r.uniform(150, 396), r.uniform(182, 222)
        sh.ink(smooth(P(x - 10, y + 5, x - 4, y - 4, x + 3, y, x + 9, y - 5, x + 14, y + 4), n=5), 0.8, alpha=0.8)
    tw = lambda t: 19 - 8 * t
    x0, y0, y1 = 268, 160, 66
    sh.shape(np.array([[x0 - tw(0), y0], [x0 - tw(1), y1], [x0 + tw(1), y1], [x0 + tw(0), y0]]), '#f4ead0', 1.2, to='#cdbb95', angle=0)
    for i in range(3):
        a, b = 0.10 + i * 0.32, 0.26 + i * 0.32
        ya, yb = y0 + (y1 - y0) * a, y0 + (y1 - y0) * b
        sh.shape(np.array([[x0 - tw(a), ya], [x0 - tw(b), yb], [x0 + tw(b), yb], [x0 + tw(a), ya]]), '#b8402f', 0.9, to='#8d3024', angle=0)
    for i in range(3):
        sh.shape(smooth(P(x0 - 2.4, 141 - i * 30, x0 - 2.4, 134 - i * 30, x0, 131.5 - i * 30, x0 + 2.4, 134 - i * 30, x0 + 2.4, 141 - i * 30), True, 4), '#f4cd74', 0.7)
    sh.shape(P(x0 - 17, y1, x0 + 17, y1, x0 + 17, y1 - 5, x0 - 17, y1 - 5), '#4a4038', 0.9)
    sh.shape(P(x0 - 9, y1 - 5, x0 + 9, y1 - 5, x0 + 9, y1 - 26, x0 - 9, y1 - 26), '#f4cd74', 0.9)
    for k in (-4.5, 0, 4.5):
        sh.ink([(x0 + k, y1 - 5), (x0 + k, y1 - 26)], 0.8, taper=(1, 1))
    sh.shape(np.vstack([smooth(P(x0 - 12, y1 - 26, x0 - 8, y1 - 36, x0, y1 - 41, x0 + 8, y1 - 36, x0 + 12, y1 - 26), n=6)]), '#b8402f', 1.0)
    sh.ink([(x0, y1 - 41), (x0, y1 - 52)], 1.1, taper=(1, 0.8))
    for i in range(-3, 4):
        sh.ink([(x0 + i * 5.2, y1 - 5), (x0 + i * 5.2, y1 - 11)], 0.6)
    sh.shape(P(306, 166, 306, 142, 346, 142, 346, 170), '#f0e3c4', 1.0, to='#cdb994', angle=0)
    sh.shape(P(300, 143, 326, 122, 352, 143), '#b8603f', 1.0)
    sh.shape(P(320, 168, 320, 152, 330, 152, 330, 169), '#5d4030', 0.8)
    if st != 'poster':
        for q in ((-1, 0.62), (-1, 0.30)):
            for d in (0, 1):
                sh.ink([(x0 - 14, y1 - 17 + d * 3), (x0 - 120 * q[1] - 40, y1 - 32 + q[1] * 40 + d * 26)], 0.7, alpha=0.35)
    sea(sh, st, 'dusk' if st in ('story', 'poster') else 'day', ((2, 20, 0.62),), 60)


def ship(sh, st):
    era = {v: k for k, v in STYLE.items()}[st]
    kind = {'story': 'dusk', 'print': 'day', 'book': 'day', 'poster': 'dusk'}[st]
    sky(sh, st, 160, 'dusk' if kind == 'dusk' else 'day', {'story': (322, 124), 'print': (330, 60), 'book': (340, 58), 'poster': (212, 74)}[st], ((70, 66, 110), (330, 84, 90)) if st in ('story', 'print') else ())
    k = {'story': 0.72, 'print': 0.86, 'book': 0.80, 'poster': 0.80}[st]
    bw, bh, bx, by = B.SHIP_BOX[era]
    sea(sh, st, kind, ((0, 74, 0.6), (1, 58, 0.7)))
    sh.paste(B.DRAWN[era][2](kind), 200 - bx * k + (18 if st == 'story' else 0), 186 - by * k, k)
    sea(sh, st, kind, ((2, 44, 0.8), (3, 20, 0.7)) if st != 'story' else ((2, 46, 0.8), (3, 34, 0.8)), 90)


def compass(sh, st):
    cx, cy = 200, 113
    if st == 'poster':
        rays(sh, cx, cy, [RED, '#95241a'], 32, 400, turn=0.5)
    elif st == 'book':
        sh.wash(P(-9, -9, W + 9, -9, W + 9, H + 9, -9, H + 9), LAPIS, edge=0)
        for i in range(6):
            rinceaux(sh, -20 + i * 13, W + 30, 18 + i * 39, 15, seed=i + 5)
    else:
        sh.wash(P(-9, -9, W + 9, -9, W + 9, H + 9, -9, H + 9), '#efe2c4' if st == 'print' else '#c9d2c0', to=None if st == 'print' else '#9fb3a8', edge=0, flow=0.28)
        for i in range(32):
            a = math.pi * i / 16
            sh.ink([(cx + math.cos(a) * 104, cy + math.sin(a) * 104), (cx + math.cos(a) * 330, cy + math.sin(a) * 330)], 0.6, alpha=0.5, taper=(1, 1))
    paper = '#f6ecd2'
    sh.shape(ellipse(cx, cy, 103, n=120), '#c99a45' if st != 'poster' else MUSTARD, 1.3, to='#e6c479' if st != 'poster' else None, angle=-60)
    sh.shape(ellipse(cx, cy, 94, n=120), paper, 1.1)
    for i in range(72):
        a = 2 * math.pi * i / 72
        L = 8 if i % 6 == 0 else 4.5
        sh.ink([(cx + math.cos(a) * 92, cy + math.sin(a) * 92), (cx + math.cos(a) * (92 - L), cy + math.sin(a) * (92 - L))], 1.0 if i % 6 == 0 else 0.98, taper=(1, 1))
    sh.ink(ellipse(cx, cy, 80, n=120), 0.8, closed=True)
    d, l = ('#3f5f5e', '#a9c2b4') if st != 'book' else (LAPIS, '#9fc0dc')
    for ring, long, wide, dark, light in ((22.5, 56, 0.12, '#8a6a3a', '#e3cf9c'), (45, 66, 0.17, d, l), (0, 80, 0.19, '#a93a28', '#f0c9a8')):
        n = 8 if ring == 22.5 else 4
        for i in range(n):
            a = i * 360 / n + ring
            for s, col in ((-1, light), (1, dark)):
                sh.shape(move(np.array([[0, 0], [0, -long], [s * long * wide, -long * wide * 1.1]]), cx, cy, 1, a), col, 0.9)
    sh.shape(ellipse(cx, cy, 9), '#e6c479', 1.0)
    sh.shape(ellipse(cx, cy, 3.6), '#a93a28', 0.8)
    fleur = smooth(P(0, -18, 4.6, -9, 3, -3, 9, -8, 10, -2, 5, 2, 0, 2, -5, 2, -10, -2, -9, -8, -3, -3, -4.6, -9), True, 5)
    sh.shape(move(fleur, cx, cy - 88, 0.8), '#a93a28' if st != 'book' else GOLD, 0.9)


def chart(sh, st):
    water, land = {'story': ('#c3d0c2', '#ead9ae'), 'print': ('#efe5cc', '#efe5cc'), 'book': (VELLUM, '#e8d6a4'), 'poster': (TEAL, CREAM)}[st]
    if st != 'print':
        sh.wash(P(-9, -9, W + 9, -9, W + 9, H + 9, -9, H + 9), water, edge=0, flow=0.25)
    pts = [(80, 40), (318, 176)]
    for (cx, cy), n in zip(pts, (16, 16)):
        for i in range(n):
            a = 2 * math.pi * i / n
            sh.ink([(cx, cy), (cx + math.cos(a) * 520, cy + math.sin(a) * 520)], 1.0 if st == 'poster' else 0.6, color={'book': ['#a5402c', '#3f7a5c', '#4a3018'][i % 3], 'poster': '#a9c4bd'}.get(st), alpha=0.5, taper=(1, 1))

    def isle(cx, cy, size, turn, squash=0.8, seed=1):
        r = np.random.default_rng(seed)
        a = np.linspace(0, 2 * math.pi, 26, endpoint=False)
        q = size * (1 + 0.20 * np.sin(2 * a + turn) + 0.11 * np.sin(3 * a + turn * 2.3) + r.normal(0, 0.045, 26))
        return np.column_stack([cx + np.cos(a) * q * 1.25, cy + np.sin(a) * q * squash])
    isles = [(96, 122, 42, 1.0, 0.85, 2), (300, 74, 50, 2.6, 0.72, 5), (212, 34, 13, 0.4, 0.8, 7), (196, 184, 17, 3.0, 0.7, 9), (376, 150, 20, 4.4, 0.9, 11)]
    for q in isles:
        for k, al in ((1.55, 0.5), (1.34, 0.65), (1.16, 0.8)) if st != 'book' else ():
            c = smooth(isle(q[0], q[1], q[2] * k, *q[3:]), True, 5)
            if st == 'poster':
                sh.flat(ribbon(np.vstack([c, c[:1]]), 0.7), '#a9c4bd')
            elif st == 'story':
                sh.wash(c, mix(water, '#7fa3a0', al * 0.45), edge=0.5)
                sh.ink(c, 0.5, closed=True, alpha=0.4)
            else:
                sh.ink(c, 0.55, closed=True, alpha=al)
        c = smooth(isle(*q), True, 6)
        sh.shape(c, {'book': [LAPIS, VERMILION, '#6b8454', GOLD, ROSE][isles.index(q)]}.get(st, land), 1.3, to={'story': '#c9b27e', 'print': '#c9b68c'}.get(st))
        if st == 'book':
            sh.ink(np.array([q[0], q[1]]) + (c - [q[0], q[1]]) * 0.86, 0.9, color='#fbf3dd', closed=True, alpha=0.85)
    ink2 = '#fbf3dd' if st == 'book' else None
    for x, y, s in ((84, 122, 1.0), (104, 116, 1.25), (120, 126, 0.9), (290, 72, 1.3), (312, 66, 1.0), (330, 78, 0.9)):
        sh.ink(smooth(P(x - 9 * s, y + 7 * s, x - 3 * s, y - 2 * s, x, y - 7 * s, x + 4 * s, y - 1 * s, x + 9 * s, y + 7 * s), n=4), 1.1, color=ink2, taper=(1, 1))
        for k in range(3):
            sh.ink([(x + (1 + k * 2.2) * s, y + (-4 + k * 3.4) * s), (x + (0.5 + k * 1.4) * s, y + (3 + k * 1.5) * s)], 0.6, color=ink2, alpha=0.8)
    route = smooth(P(146, 138, 176, 158, 214, 148, 236, 118, 250, 100), n=16)
    for i in range(0, len(route) - 2, 5):
        sh.ink(route[i:i + 3], 2.2, color=RED if st != 'poster' else MUSTARD, taper=(1, 1))
    for s in (-1, 1):
        sh.ink([(262 - 6, 90 - 6 * s), (262 + 6, 90 + 6 * s)], 3.0, color=RED if st != 'poster' else MUSTARD, taper=(1, 1))
    with sh.at(0, 0):
        rose(sh, 352, 42, 27, '#a93a28', '#f0c9a8')
    era = {v: k for k, v in STYLE.items()}[st]
    bw, bh, bx, by = B.SHIP_BOX[era]
    sh.paste(B.DRAWN[era][2]('day'), 168 - bx * 0.22, 140 - by * 0.22, 0.22)
    if st == 'print':
        sh.laid()
    for d in (5, 9):
        q = P(d, d, W - d, d, W - d, H - d, d, H - d)
        sh.ink(q, 1.3 if d == 5 else 0.6, closed=True) if st != 'poster' else (sh.flat(ribbon(resample(np.vstack([q, q[:1]]), 200), 1.3), CREAM) if d == 5 else None)


def whale(sh, st):
    kind = 'dusk' if st == 'poster' else 'day'
    sky(sh, st, 150, kind, (66, 62) if st != 'poster' else (210, 120), ((352, 122, 84),) if st in ('story', 'print', 'book') else ())
    sea(sh, st, kind, ((0, 80, 0.55), (1, 62, 0.62)))
    back, belly = {'book': ('#3f6f9f', '#f0e2c2'), 'poster': (NAVY, CREAM)}.get(st, ('#5f7f8a', '#e6dcc0'))
    body = np.vstack([smooth(P(112, 214, 122, 172, 150, 122, 190, 78, 236, 46, 276, 34, 300, 44, 306, 58), n=10), smooth(P(306, 58, 292, 72, 270, 92, 250, 124, 236, 160, 230, 214), n=10)])
    sh.wash(body, back, to=mix(back, '#22323f', 0.35), angle=200, edge=0.5)
    under_ = np.vstack([smooth(P(300, 62, 276, 66, 246, 88, 222, 122, 206, 164, 200, 214), n=10), smooth(P(230, 214, 236, 160, 250, 124, 270, 92, 292, 72, 306, 58), n=10)])
    sh.wash(under_, belly, to=mix(belly, '#b9a887', 0.5), angle=180, edge=0.4)
    with sh.inside(under_):
        for i in range(9):
            t = (i + 1) / 10
            a = smooth(P(300, 62, 276, 66, 246, 88, 222, 122, 206, 164, 200, 214), n=10)
            b = smooth(P(306, 58, 292, 72, 270, 92, 250, 124, 236, 160, 230, 214), n=10)
            sh.ink(a * (1 - t) + b * t, 1.0 if st == 'poster' else 0.75, taper=(1, 1), alpha=0.8)
    sh.ink(smooth(P(300, 62, 276, 66, 246, 88, 222, 122, 206, 164, 200, 214), n=10), 0.95, taper=(1, 1))
    fin = smooth(P(214, 128, 244, 142, 268, 172, 272, 190, 252, 182, 226, 164, 204, 148), True, 8)
    sh.shape(fin, mix(back, '#22323f', 0.2), 1.2)
    for i in range(3):
        sh.ink(smooth(P(222 + i * 4, 140 + i * 6, 244 + i * 3, 154 + i * 6, 260, 176 + i * 3), n=5), 0.6, alpha=0.6)
    sh.shape(ellipse(262, 74, 3.2), '#f6edd2', 0.9)
    sh.wash(ellipse(262.6, 74, 1.6), '#1d1510', edge=0)
    r = np.random.default_rng(3)
    if st != 'poster':
        for _ in range(24):
            t = r.uniform(0, 1)
            i = int(t * 50) + 6
            q = body[i] + [r.uniform(6, 22), r.uniform(6, 22)]
            sh.wash(ellipse(*q, r.uniform(0.8, 2.0), n=10), mix(back, '#e6dcc0', 0.6), alpha=0.8, edge=0)
    sh.ink(body, 1.3, closed=True)
    white = {'poster': CREAM}.get(st, '#f7f0de')
    for i, (x, y, q) in enumerate(((104, 196, 15), (122, 184, 13), (138, 198, 15), (238, 194, 14), (252, 182, 11), (266, 198, 15), (90, 206, 11), (282, 206, 12))):
        sh.shape(ellipse(x, y, q, q * 0.8), white, 0.9, to=None if st == 'poster' else '#c3d0cc')
        if st != 'poster':
            sh.ink(spiral(x, y, q * 0.7, 1, 1.2, start=3 + i, n=30), 0.7, alpha=0.7)
    for i in range(16):
        a = r.uniform(-2.7, -0.4)
        d = r.uniform(26, 74)
        x, y = 180 + math.cos(a) * d * 1.5, 190 + math.sin(a) * d
        if not (120 < x < 300 and y < 190 and x > 130 + (214 - y) * 0.6 and x < 330 - (y - 40) * 0.4):
            sh.shape(ellipse(x, y, r.uniform(1.2, 3.2), n=14), white, 0.6)
    sea(sh, st, kind, ((2, 34, 0.7),), 40)


def big_anchor(sh, st):
    under(sh, st)
    rope = smooth(P(196, -10, 214, 16, 232, 34, 214, 58, 176, 72, 168, 100, 208, 118, 236, 142, 218, 172, 176, 178, 150, 196, 120, 200), n=14)
    with sh.at(200, 112, 1.35, -9):
        anchor(sh, 0, 0, 1.0, color='#5c6664' if st != 'poster' else NAVY, light='#a9b3aa' if st != 'poster' else NAVY)
    if st == 'poster':
        with sh.at(200, 112, 1.35, -9):
            sh.flat(ribbon(resample([(3.4, -34), (3.4, 40)], 9), 1.6), '#7d9a92')
    for part in (rope[30:78], rope[106:]):
        sh.shape(ribbon(part, 3.6), '#d9b777', 1.1, to='#a8803f')
        for i in range(0, len(part) - 3, 3):
            n = normals(part)[i]
            sh.ink([part[i] - n * 3.2, part[i + 2] + n * 3.2], 0.98 if st == 'poster' else 0.7, taper=(1, 1))
    if st in ('story', 'print', 'book'):
        for x, y, k, flip in ((90, 74, 0.42, False), (300, 86, 0.36, True), (118, 98, 0.28, False)):
            with sh.at(x, y, k, 0, flip):
                fish(sh, seed=x)
        with sh.at(286, 212, 0.55):
            snail(sh)
        coral(sh, 92, 212, 44, seed=5)
        bubbles(sh, 262, 108, 6, 60, size=2.6)
    else:
        for x, y, k in ((86, 70, 1), (112, 86, 0.8), (62, 92, 0.8), (320, 60, -1)):
            sh.flat(move(P(20, 0, 6, -7, -8, -4, -18, -9, -15, 0, -18, 9, -8, 4, 6, 7), x, y, abs(k), 0, k < 0), MUSTARD if k > 0 else CREAM)


def great_wave(sh, st):
    kind = 'dusk' if st == 'poster' else 'day'
    sky(sh, st, 190, kind, (322, 66) if st != 'poster' else (318, 84), ((230, 40, 90),) if st in ('story', 'print') else ())
    era = {v: k for k, v in STYLE.items()}[st]
    sea(sh, st, kind, ((0, 62, 0.6),))
    bw, bh, bx, by = B.SHIP_BOX[era]
    sh.paste(B.DRAWN[era][2](kind), 316 - bx * 0.30, 172 - by * 0.30, 0.30)
    sea(sh, st, kind, ((1, 50, 0.6),), 30)
    blue, deep, foam = {'story': ('#8fb0ae', '#4f7580', '#f7f0de'), 'print': ('#a9c4be', '#5f8f90', '#f3ead2'), 'book': ('#5f97b0', '#214f7d', '#f3f3e8'), 'poster': (TEAL, NAVY, CREAM)}[st]
    outer = smooth(P(-20, 150, 6, 88, 48, 42, 104, 20, 160, 26, 200, 54, 222, 88), n=12)
    inner = smooth(P(222, 88, 196, 74, 168, 78, 146, 98, 138, 130, 152, 164, 186, 190, 240, 206), n=12)
    mass = np.vstack([outer, inner, [[250, 240], [-20, 240]]])
    sh.wash(mass, blue, to=deep, angle=90, edge=0.5)
    with sh.inside(mass):
        o, q = resample(outer, 80), resample(np.vstack([inner[::-1][0:1] * 0 + [[-20, 236]], [[60, 236]], inner[::-1]]), 80)
        for i in range(1, 13):
            t = i / 13
            c = o * (1 - t) + q * t
            c[:, 0] += 6 * np.sin(np.linspace(0, 6, 80) + i)
            if i % 3 == 0:
                sh.shape(ribbon(c, 3.4 * np.sin(np.linspace(0.1, 3.0, 80)) + 0.4), foam if i % 2 else blue, 0.7, alpha=0.9)
            else:
                sh.ink(c, 1.0 if st == 'poster' else 0.9, alpha=0.75, taper=(0.4, 0.4))
    sh.ink(outer, 1.4)
    sh.ink(inner, 1.3)
    claw = smooth(P(92, 22, 132, 14, 170, 20, 206, 44, 232, 84, 240, 104, 228, 98, 224, 112, 214, 96, 206, 108, 198, 88, 186, 98, 184, 78, 168, 84, 170, 66, 152, 68, 158, 50, 138, 50, 146, 38, 122, 38, 128, 28), True, 6)
    sh.shape(claw, foam, 1.25, to=None if st == 'poster' else mix(foam, blue, 0.45), angle=100)
    if st != 'poster':
        for x, y, q in ((150, 30, 9), (176, 44, 10), (198, 64, 10), (214, 84, 8), (126, 26, 6)):
            sh.ink(spiral(x, y, q, 1.2, 1.3, start=2.4, n=34), 0.85, alpha=0.8)
    r = np.random.default_rng(5)
    for _ in range(26):
        a, d = r.uniform(-1.5, 0.9), r.uniform(18, 52)
        sh.shape(ellipse(222 + math.cos(a) * d, 84 + math.sin(a) * d, r.uniform(1.1, 3.0), n=14), foam, 0.6)
    sea(sh, st, kind, ((2, 30, 0.7),), 20)


def harbor(sh, st):
    kind = 'night' if st in ('story', 'poster', 'book') else 'dusk'
    line = 150
    sky(sh, st, line, kind, (336, 40), {'story': ((120, 40, 110),), 'print': ((120, 40, 110),), 'book': ((58, 46, 86),)}.get(st, ()))
    r = np.random.default_rng(7)
    lit = '#f4cd74'
    if st == 'book':
        castle(sh, 200, line + 3, 0.70, lit=True, roofs=(VERMILION, AZURE))
    else:
        sh.shape(np.vstack([smooth(P(-12, 112, 50, 86, 120, 98, 190, 72, 270, 94, 340, 80, 412, 104), n=8), [[412, line + 8], [-12, line + 8]]]), '#5f7484' if kind == 'night' else '#a08a7a', 0.9)
        x = -8
        cols = ['#c98f6a', '#e3cf9c', '#a9b98d', '#8fa7a8', '#d9a58c', '#c9b3b4', '#b8603f'] if st != 'poster' else ['#1f4a50', TEAL, '#8f2418', RED, '#1f4a50', '#7d9a92']
        while x < 320:
            w, h = r.uniform(20, 34), r.uniform(34, 74) * (1 - abs(x - 150) / 520)
            c = cols[r.integers(len(cols))]
            if kind == 'night' and st == 'story':
                c = mix(c, '#33485f', 0.45)
            sh.shape(P(x, line + 4, x, line - h, x + w, line - h, x + w, line + 4), c, 0.95, to=mix(c, '#5a4636', 0.3) if st != 'poster' else None, angle=0)
            sh.shape(P(x - 2, line - h, x + w / 2, line - h - r.uniform(10, 18), x + w + 2, line - h), '#9a4a36' if st != 'poster' else NAVY, 0.95)
            for wy in np.arange(line - h + 9, line - 8, 13):
                for k in (0.28, 0.68):
                    if r.random() < 0.72:
                        sh.shape(P(x + w * k - 2.4, wy, x + w * k + 2.4, wy, x + w * k + 2.4, wy + 6.4, x + w * k - 2.4, wy + 6.4), lit, 0.6)
            x += w + 0.5
    sh.wash(P(-9, line + 4, W + 9, line + 4, W + 9, H + 9, -9, H + 9), {'story': '#405a6b', 'print': '#7f9a94', 'book': '#1d3f6e', 'poster': NAVY}[st], edge=0)
    sh.shape(P(-9, line, 330, line, 330, line + 8, -9, line + 8), '#8a7a62' if st != 'poster' else '#7d9a92', 0.9)
    for i in range(34):
        x, y = r.uniform(0, 330), r.uniform(line + 14, 210)
        L = r.uniform(5, 16)
        sh.ink([(x, y), (x + L, y)], 1.5, color=lit if st != 'poster' else MUSTARD, alpha=0.65)
    for bx, by, k, hull in ((250, 196, 1.0, '#b8402f'), (356, 184, 0.7, '#6f9c9a'), (120, 190, 0.62, '#d9a45a')):
        with sh.at(bx, by, k):
            sh.ink([(0, -8), (0, -70)], 2.0, taper=(1, 0.8))
            for poly, c in ((np.vstack([smooth(P(4, -66, 26, -44, 36, -14), n=6), [[4, -14]]]), '#f4ead0'), (np.vstack([smooth(P(-4, -58, -20, -36, -26, -14), n=6), [[-4, -14]]]), '#dccba4')):
                sh.shape(poly, c, 1.0)
            h = smooth(P(-38, -10, 44, -10, 38, 4, 24, 12, -22, 12, -34, 4), True, 4)
            sh.shape(h, hull, 1.1)
            sh.shape(P(-38, -10, 44, -10, 42.6, -5.6, -37, -5.6), '#f4ead0', 0.7)
    sea(sh, st, kind, ((2, 26, 0.62),) if st != 'story' else ((2, 30, 0.7),), 50)


def stars(sh, st):
    sky(sh, st, 178, 'night', None)
    if st == 'poster':
        r = np.random.default_rng(3)
        for _ in range(40):
            sh.flat(star(r.uniform(0, W), r.uniform(0, 150), r.choice([1.8, 2.6])), '#7d9a92')
    pts = np.array([(76, 92), (116, 64), (160, 76), (200, 50), (250, 42), (274, 76), (236, 96)], float)
    gold = GOLD if st == 'book' else MUSTARD if st == 'poster' else '#f3e3b4'
    links = [(0, 1), (1, 2), (2, 3), (3, 4), (4, 5), (5, 6), (6, 3)]
    for a, b in links:
        d = pts[b] - pts[a]
        u = d / np.hypot(*d)
        Sheet.ink(sh, [pts[a] + u * 9, pts[b] - u * 9], 1.3, taper=(1, 1), color=gold, alpha=0.85)
    big = lambda x, y, q: np.array([(x + math.cos(math.pi * i / 4 - math.pi / 2) * (q if i % 2 == 0 else q * 0.28), y + math.sin(math.pi * i / 4 - math.pi / 2) * (q if i % 2 == 0 else q * 0.28)) for i in range(8)])
    draw = (lambda p: sh.shape(p, GOLD, 0.7)) if st == 'book' else (lambda p: sh.flat(p, gold)) if st == 'poster' else (lambda p: Sheet.wash(sh, p, gold, edge=0.2))
    for x, y in pts:
        draw(big(x, y, 9))
    draw(big(340, 32, 24))
    draw(move(big(0, 0, 13), 340, 32, 1, 45))
    sea(sh, st, 'night', ((0, 58, 0.6), (1, 44, 0.66)))
    with sh.at(150, 186, 1.05, -4):
        sh.ink([(0, -8), (0, -84)], 2.2, taper=(1, 0.8))
        for poly, c in ((np.vstack([smooth(P(4, -80, 34, -50, 46, -15), n=8), [[4, -15]]]), '#f4ead0'), (np.vstack([smooth(P(-4, -70, -24, -42, -32, -15), n=8), [[-4, -15]]]), '#dccba4')):
            sh.shape(poly, c, 1.1)
        for i in range(1, 5):
            sh.ink([(4, -15 - i * 13), (4 + 42 * (1 - i / 5.4), -15 - i * 11)], 0.6, alpha=0.6)
        sh.shape(smooth(P(-46, -11, 56, -11, 48, 5, 30, 14, -28, 14, -42, 5), True, 5), '#a9603c' if st != 'poster' else RED, 1.2, to='#6b3d25' if st != 'poster' else None)
        sh.shape(P(-46, -11, 56, -11, 54, -6, -45, -6), '#f4ead0', 0.7)
        sh.shape(ellipse(-38, -20, 4), '#f4cd74', 0.8)
        sh.ink([(-38, -16), (-38, -11)], 1.0, taper=(1, 1))
    sea(sh, st, 'night', ((2, 32, 0.7),), 30)


def sextant(sh, st):
    if st == 'poster':
        rays(sh, 200, 30, [TEAL, '#28595d'], 30, 460, turn=0.5)
    elif st == 'book':
        sh.wash(P(-9, -9, W + 9, -9, W + 9, H + 9, -9, H + 9), '#8e3226', edge=0)
        for i in range(6):
            rinceaux(sh, -20 + i * 13, W + 30, 18 + i * 39, 15, seed=i + 9)
    else:
        sh.wash(P(-9, -9, W + 9, -9, W + 9, H + 9, -9, H + 9), '#efe2c4' if st == 'print' else '#d9cfb4', to=None if st == 'print' else '#b3b9a4', edge=0, flow=0.26)
        for i, q in enumerate((60, 100, 140, 180, 220)):
            sh.ink(ellipse(200, 36, q, n=120), 0.55, closed=True, alpha=0.4)
    brass, dark, pale = '#d3a24c', '#8a5f28', '#efd394'
    c0 = np.array([200.0, 36.0])
    at = lambda deg, r: c0 + r * np.array([math.sin(math.radians(deg)), math.cos(math.radians(deg))])
    arc = lambda a, b, r, n=60: np.array([at(d, r) for d in np.linspace(a, b, n)])
    for d in (-33, 33):
        sh.shape(ribbon(resample([c0, at(d, 146)], 12), 5), brass, 1.1, to=dark, angle=0)
    for a, b, r, w in ((-31, 31, 66, 3.2), (-32, 32, 104, 3.2)):
        sh.shape(ribbon(arc(a, b, r), w), brass, 1.0, to=pale, angle=0)
    for i in range(3):
        q = at(-15 + i * 15, 85)
        sh.shape(ribbon(np.vstack([ellipse(*q, 13), ellipse(*q, 13)[:1]]), 1.8), brass, 0.9)
    limb = np.vstack([arc(-36, 36, 158), arc(36, -36, 134)])
    sh.shape(limb, pale, 1.25, to=brass, angle=0)
    for i in range(61):
        d = -33 + i * 1.1
        sh.ink([at(d, 156), at(d, 156 - (9 if i % 5 == 0 else 5.5))], 0.98 if i % 5 == 0 else 0.6, taper=(1, 1))
    sh.shape(ribbon(resample([at(9, -12), at(9, 160)], 12), np.linspace(4.4, 6.2, 12)), pale, 1.15, to=brass, angle=0)
    foot = at(9, 158)
    sh.shape(move(P(-15, -12, 15, -12, 15, 12, -15, 12), *foot, 1, -9), brass, 1.1)
    sh.shape(move(P(-9, -6, 9, -6, 9, 5, -9, 5), *foot, 1, -9), '#f6ecd2', 0.8)
    sh.shape(ellipse(foot[0] + 20, foot[1] + 2, 7), dark, 1.0)
    sh.shape(ellipse(*c0, 12), brass, 1.2, to=pale)
    sh.shape(ellipse(*c0, 4), dark, 0.9)
    sh.shape(P(192, 2, 208, 2, 208, 34, 192, 34), '#a9c6bd', 1.1, to='#e8efe0')
    tel = lambda a, b, w0, w1, c: sh.shape(ribbon(resample([a, b], 8), np.linspace(w0, w1, 8)), c, 1.1, to=dark, angle=90)
    tel((82, 88), (150, 70), 8, 10, brass)
    tel((74, 90), (86, 87), 10.5, 10.5, pale)
    tel((146, 71), (156, 68.5), 12, 12, pale)
    sh.ink([(156, 72), (172, 80)], 2.6, taper=(1, 1))
    for i, c in enumerate(('#b8402f', '#5f8f7a', '#d9a45a')):
        sh.shape(move(P(-8, -12, 8, -12, 8, 12, -8, 12), 236 + i * 9, 80 + i * 6, 1, 28), c, 0.95)
    if st == 'story':
        kelp(sh, P(-6, 230, 22, 190, 12, 150, 40, 116), 20, seed=4)
        kelp(sh, P(410, 236, 378, 200, 392, 158, 362, 124), 20, seed=6, curl=-1)


DRAW = {'lighthouse': lighthouse, 'ship': ship, 'compass': compass, 'chart': chart, 'whale': whale, 'anchor': big_anchor, 'wave': great_wave, 'harbor': harbor, 'stars': stars, 'sextant': sextant}


def picture(era, name):
    st = STYLE[era]
    sh = sheet(st, SUBJECTS.index(name) + 3)
    DRAW[name](sh, st)
    if st == 'print' and name != 'chart':
        sh.laid()
    if st == 'story':
        sh.age(speckle=0.5)
    return sh


if __name__ == '__main__':
    era, name, out = sys.argv[1:]
    picture(era, name).save(out)
