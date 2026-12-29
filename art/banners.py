"""The Overview banner of each drawn era: a still plate, four sliding waves and the ship.

Everything is in the banner's own pixels, 1440 by 320, waterline measured up
from the bottom. The page slides the waves and floats the ship (sea.js, sea.css).
"""

import math

import numpy as np

from engrave import Engraving, cumulus
from illuminate import (AZURE, GOLD, LAPIS, LEAF, ROSE, VELLUM, VERMILION, Illumination, nebuly, rinceaux, serpent, sun_face, castle)
from paint import P, Sheet, ellipse, hexrgb, mix, normals, resample, ribbon, smooth, spiral
from ships import SHIPS

W, H = 1440, 320
# length, height, height above the bottom. The third carries the ship. Same numbers as sea.js.
WAVES = [(300, 4, 92), (380, 6.5, 70), (480, 9, 48), (620, 11, 16)]
GRADE = {'dawn': (1.0, 0.95, 0.90), 'day': (1, 1, 1), 'dusk': (0.99, 0.87, 0.78), 'night': (0.60, 0.67, 0.82)}


def sh_rows(sh):
    return np.arange(sh.H, dtype=np.float32) / sh.s


def field_box(sh):
    return (slice(0, sh.H), slice(0, sh.W))


def ramp(v, a, b):
    t = np.clip((v - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def grade(sh, sky, amount=1.0):
    sh.rgb = np.clip(sh.rgb * (1 - amount + amount * np.array(GRADE[sky], np.float32)), 0, 1)
    return sh


# ---------- 1700s: copperplate ----------

def lighthouse_print(sh, x, y, k=1.0, lit=False):
    with sh.at(x, y, k):
        land = smooth(P(-150, 8, -118, -4, -84, -10, -52, -24, -18, -31, 16, -30, 44, -22, 80, -14, 130, -8, 220, -2, 260, 8), n=8)
        sh.wash(np.vstack([land, [[260, 14], [-150, 14]]]), '#8b9474', to='#a89f7c', angle=0)
        sh.ink(land, 1.0)
        r = np.random.default_rng(2)
        for _ in range(26):
            bx = r.uniform(-60, 120)
            by = np.interp(bx, land[:, 0], land[:, 1])
            sh.ink(smooth(P(bx, by + 2, bx + 5, by + 7, bx + 4, by + 13), n=4), 0.6, alpha=0.7)
        tower = np.array([[-7, -30], [-4.2, -78], [4.2, -78], [7, -30]])
        sh.wash(tower, '#f4ecd6', to='#8f8672', angle=0)
        sh.ink(tower, 1.0, closed=True)
        for i in (0, 2):
            t0, t1 = 0.12 + i * 0.22, 0.12 + (i + 1) * 0.22
            w0, w1 = 7 - 2.8 * t0, 7 - 2.8 * t1
            sh.shape(np.array([[-w0, -30 - 48 * t0], [w0, -30 - 48 * t0], [w1, -30 - 48 * t1], [-w1, -30 - 48 * t1]]), '#b0533c', 0.6)
        sh.shape(np.array([[-6, -78], [6, -78], [6, -81], [-6, -81]]), '#4a4038', 0.7)
        sh.shape(np.array([[-3.6, -81], [3.6, -81], [3.6, -90], [-3.6, -90]]), '#f8e7a8', 0.7)
        sh.shape(P(-5, -90, 0, -98, 5, -90), '#4a4038', 0.7)
        for i in range(3):
            sh.shape(np.array([[24 + i * 17, -26 + i * 3], [24 + i * 17, -37 + i * 3], [37 + i * 17, -37 + i * 3], [37 + i * 17, -24 + i * 3]]), '#efe2c0', 0.7)
            sh.shape(np.array([[22 + i * 17, -37 + i * 3], [30.5 + i * 17, -45 + i * 3], [39 + i * 17, -37 + i * 3]]), '#a9583e', 0.7)


def print_plate(sky):
    sh = Engraving(W, H, 1.5, seed=7, period=3.1)
    x, y = sh.xs, sh.ys
    box, full = field_box(sh), np.ones((sh.H, sh.W), np.float32)
    horizon = H - 100
    low, mid = (n[:sh.H, :sh.W] for n in (sh.low, sh.mid))
    # the plate fades out towards the words on the left, as vignettes did
    edge = ramp(x + 10 * low, 380, 1010) ** 1.4
    sx, sy = {'dawn': (1185, 196), 'day': (1210, 66), 'dusk': (1230, 188), 'night': (1190, 72)}[sky]
    sun = np.hypot(x - sx, y - sy)
    base = {'dawn': (0.42, 0.10), 'day': (0.50, 0.14), 'dusk': (0.60, 0.16), 'night': (0.74, 0.44)}[sky]
    tone = base[0] + (base[1] - base[0]) * np.clip(y / horizon, 0, 1) ** 1.3
    tone = tone * (1 - 0.94 * np.exp(-(sun / {'dawn': 120, 'day': 95, 'dusk': 130, 'night': 70}[sky]) ** 2)) + 0.05 * low
    r = np.random.default_rng(5)
    heaps = []
    for cx, cy, s in ((700, 168, 1.0), (905, 58, 0.62), (1385, 142, 1.25), (1060, 200, 0.55)):
        for i in range(17):
            a = r.uniform(-1, 1)
            heaps.append((cx + a * 92 * s, cy - (1 - a * a) * 34 * s * r.uniform(0.2, 1), 27 * s * r.uniform(0.6, 1.25)))
    clouds = cumulus(sh, heaps, (-0.35 if sx > 900 else 0.4, -0.75))
    inside = ~np.isnan(clouds)
    shade = {'dawn': 1.0, 'day': 0.9, 'dusk': 1.15, 'night': 1.35}[sky]
    tone = np.where(inside, np.nan_to_num(clouds) * shade + (0.22 if sky == 'night' else 0), tone)
    phase = y / 3.1 + 0.22 * low + 0.05 * mid
    phase = np.where(inside, (y * 0.93 + x * 0.37) / 3.1 + 0.3 * low, phase)
    blue = {'dawn': '#e8c9b0', 'day': '#a9c6d0', 'dusk': '#e3a98a', 'night': '#6f8bab'}[sky]
    tint = np.where(inside[..., None], hexrgb({'dawn': '#fbe6cf', 'day': '#fbf5e6', 'dusk': '#f6cfb0', 'night': '#b9c6d6'}[sky]), hexrgb(blue))
    strength = np.clip(edge * (0.55 + 0.4 * (1 - y / H)), 0, 1)[..., None]
    sh.tone(box, full, np.clip(tone, 0, 0.92) * edge, 1 - strength * (1 - tint), phase=phase, cross=True)
    if sky == 'night':
        for _ in range(170):
            px, py = r.uniform(560, W), r.uniform(4, horizon - 14)
            if inside[int(py * sh.s), int(px * sh.s)] or edge[int(py * sh.s), int(px * sh.s)] < 0.4:
                continue
            q = r.choice([0.8, 1.0, 1.9], p=[0.55, 0.35, 0.10])
            star = np.array([[math.cos(math.pi * i / 4) * (q if i % 2 == 0 else q * 0.4) * 1.5 + px, math.sin(math.pi * i / 4) * (q if i % 2 == 0 else q * 0.4) * 1.5 + py] for i in range(8)])
            Sheet.wash(sh, star, '#fbf3dc', edge=0)
        Sheet.wash(sh, ellipse(sx, sy, 19), '#fbf3dc', edge=0.1)
        with sh.ruled(-30, 0.8), sh.inside(ellipse(sx, sy, 19)):
            sh.wash(ellipse(sx - 9, sy - 3, 19), '#77797a')
        sh.ink(ellipse(sx, sy, 19), 0.9, closed=True)
    else:
        for i in range(64):  # rays
            a = 2 * math.pi * i / 64
            r0, r1 = (24, 40 + 13 * (i % 2) + 7 * (i % 4 == 0))
            if sy + math.sin(a) * r1 < horizon - 1:
                sh.ink([(sx + math.cos(a) * r0, sy + math.sin(a) * r0), (sx + math.cos(a) * r1, sy + math.sin(a) * r1)], 0.7, taper=(1, 0.1), alpha=0.7)
        Sheet.wash(sh, ellipse(sx, sy, 18), {'dawn': '#f6c98f', 'day': '#f9e6ac', 'dusk': '#ef9c62'}[sky], edge=0.2)
        sh.ink(ellipse(sx, sy, 18), 0.95, closed=True)
    # far water
    m = (y > horizon).astype(np.float32)
    water = np.clip(0.42 + 0.14 * np.sin(x / 23 + 5 * low) + (0.24 if sky == 'night' else 0), 0, 0.9)
    glint = np.exp(-((x - sx) / (16 + (y - horizon) * 0.9)) ** 2) * (np.sin(y * 1.7 + 3 * mid) > -0.3)
    water = np.where(sky == 'day', water, water * (1 - 0.9 * glint))
    sh.tone(box, m, water * edge, 1 - strength * (1 - hexrgb('#7fa39e' if sky != 'night' else '#58788f')), phase=(y + 0.8 * np.sin(x / 13 + 2 * low)) / 3.1)
    lighthouse_print(sh, 1330, horizon + 4, 0.92)
    # two far sails and some gulls
    for fx, k in ((655, 0.17), (1035, 0.12)):
        with sh.at(fx, horizon + 1, k):
            for q in (P(-30, -30, -26, -150, 30, -36), P(34, -34, 30, -170, 92, -40)):
                sh.wash(q, '#f4ead0')
                sh.ink(q, 0.8, closed=True)
            sh.shape(P(-70, -26, 110, -30, 86, 0, -52, 0), '#4a3a2c', 0.8)
    if sky != 'night':
        for gx, gy, k in ((800, 116, 1), (832, 100, 0.8), (772, 98, 0.7), (1128, 40, 0.8)):
            sh.ink(smooth(P(gx - 9 * k, gy - 3 * k, gx - 4 * k, gy - 5 * k, gx, gy, gx + 4 * k, gy - 5 * k, gx + 10 * k, gy - 2 * k), n=5), 1.0)
    sh.laid()
    return sh


def print_wave(i, sky):
    L, A, base = WAVES[i]
    tall = base + A * 2 + 8
    sh = Engraving(L, tall, 1.5, paper=None, seed=20 + i, period=[2.5, 2.8, 3.1, 3.5][i], wrap=True)
    x, y = sh.xs, sh.ys
    low, mid = (n[:sh.H, :sh.W] for n in (sh.low, sh.mid))
    k = 2 * math.pi / L
    crest = A + 4 - A * np.sin(k * x)
    d = y - crest
    m = np.clip(d * sh.s + 0.5, 0, 1)
    # lines follow the crest and flatten with depth. The lee side is in shade
    flat = np.exp(-np.clip(d, 0, None) / 46)
    n_small = 8 + 2 * i
    small = np.sin(n_small * k * x + 1.4 * low) * (1.3 + i * 0.35)
    p = sh.period
    phase = (y + (A * np.sin(k * x)) * flat - small * (0.4 + 0.6 * flat)) / p
    lee = 0.5 + 0.5 * np.cos(k * x + 0.7)
    dark = 0.30 + 0.34 * lee * flat + 0.10 * (1 - flat) + 0.09 * low + 0.11 * np.sin(n_small * k * x + 1.4 * low + 0.6)
    foam = np.clip(1 - d / (2.2 + 2.2 * (1 + np.sin(5 * k * x + 2 * mid)) * (0.6 + 0.2 * i)), 0, 1)
    dark = np.clip(dark, 0.10, 0.86) * (1 - foam) + (0.22 if sky == 'night' else 0) * (1 - foam)
    sea = ['#8fb3ae', '#7fa8a4', '#6f9c9a', '#5f8f90'][i]
    if sky == 'night':
        sea = mix(sea, '#3f6284', 0.6)
    elif sky == 'dusk':
        sea = mix(sea, '#c08a72', 0.35)
    elif sky == 'dawn':
        sea = mix(sea, '#d8b59a', 0.25)
    sh.tint_strength = 0.62
    sh.tone(field_box(sh), m, dark, hexrgb(sea), phase=phase)
    line = np.column_stack([np.linspace(-6, L + 6, 160), A + 4 - A * np.sin(k * np.linspace(-6, L + 6, 160))])
    sh.ink(line, 1.15, taper=(1, 1), jitter=0)
    r = np.random.default_rng(i)
    for _ in range(int(L / 22)):  # broken crests
        cx, cd = r.uniform(0, L), r.uniform(5, tall * 0.62)
        w = r.uniform(9, 22)
        for dx in (-L, 0, L):
            q = np.linspace(-1, 1, 14)
            px = cx + dx + q * w
            py = A + 4 - A * np.sin(k * px) * math.exp(-cd / 46) + cd - (1 - q * q) * w * 0.16
            sh.ink(np.column_stack([px, py]), 1.1)
            Sheet.ink(sh, np.column_stack([px, py + 1.7]), 1.6, color='#f3ead2', alpha=0.8)
    return sh


def print_ship(sky):
    sh = Engraving(420, 236, 2, paper=None, seed=4, period=2.6)
    with sh.at(200, 214, 0.93), sh.ruled(6, 1):
        SHIPS['tallship'](sh)
    return grade(sh, sky, 0.75)


# ---------- 1400s: illuminated page ----------

def book_plate(sky):
    sh = Illumination(W, H, 1.5, seed=3)
    horizon = H - 98
    top, low = {'dawn': ('#c98a7c', '#f6e3c4'), 'day': ('#2b5a94', '#e9eede'), 'dusk': ('#9c3527', '#f1b27c'), 'night': ('#14234f', '#33588f')}[sky]
    ys = np.clip(sh_rows(sh) / horizon, 0, 1)
    t = np.clip((ys - 0.34) / 0.66, 0, 1)[:, None, None] ** 1.15  # solid above, white at the horizon
    sh.rgb[:] = (hexrgb(sh.rich(top)) * (1 - t) + hexrgb(low) * t) * (1 + 0.02 * sh.grain[:sh.H, :sh.W, None] + 0.022 * sh.low[:sh.H, :sh.W, None])
    r = np.random.default_rng(8)
    if sky == 'night':
        for gx in range(19):
            for gy in range(4):
                x, y = gx * 80 + 40 * (gy % 2) + r.normal(0, 7), 24 + gy * 45 + r.normal(0, 5)
                q0 = 6.2 if (gx + gy) % 3 == 0 else 4.2
                sh.shape(np.array([(x + math.cos(math.pi * i / 6) * (q0 if i % 2 == 0 else q0 * 0.38), y + math.sin(math.pi * i / 6) * (q0 if i % 2 == 0 else q0 * 0.38)) for i in range(12)]), GOLD, 0.45)
                for a in range(0, 360, 90):
                    p = (x + 21 * math.cos(math.radians(a + 45)), y + 13 * math.sin(math.radians(a + 45)))
                    sh.gild(ellipse(*p, 0.95, n=8))
    else:
        for i, y in enumerate((22, 66, 110)):
            rinceaux(sh, -20 + i * 19, W + 30, y, 16, seed=i + 3)
    pos = {'dawn': (1160, 176, 25), 'day': (1174, 60, 32), 'dusk': (1180, 184, 27), 'night': (1190, 66, 28)}[sky]
    sun_face(sh, *pos, moon=sky == 'night')
    for cx, cy, w, k in ((640, 62, 200, 3), (1000, 44, 130, 2)):
        nebuly(sh, cx, cy, w, k, dusk={'day': 0, 'dawn': 0.25, 'dusk': 0.5, 'night': 0.85}[sky])
    # far sea, and what is on it
    sh.wash(np.array([[-10, horizon], [W + 10, horizon], [W + 10, H + 9], [-10, H + 9]]), {'night': '#1d3f6e', 'dusk': '#4f6f8c'}.get(sky, '#5d95ac'), edge=0)
    for i in range(3):
        xs = np.linspace(-5, W + 5, 400)
        sh.ink(np.column_stack([xs, horizon + 5 + i * 7 + 1.8 * np.sin(xs / 7 + i * 2)]), 0.9, color='#e9efe6', alpha=0.7, taper=(1, 1))
    # roofs that stand out against each sky
    castle(sh, 1326, horizon + 4, 0.80, lit=sky in ('dusk', 'night'), roofs={'day': (VERMILION, LAPIS), 'night': (VERMILION, AZURE)}.get(sky, (LAPIS, VERMILION)))
    serpent(sh, 752, horizon + 8, 0.92)
    return sh


def book_wave(i, sky):
    L, A, base = WAVES[i]
    tall = base + A * 2 + 14
    sh = Illumination(L, tall, 1.5, paper=None, seed=30 + i, wrap=True)
    k = 2 * math.pi / L
    xs = np.linspace(-L, 2 * L, 480)
    y0 = A + 10
    crest = lambda x, d=0: y0 - A * np.sin(k * x) * math.exp(-d / 70) + d
    body = ['#5f97b0', '#3f7aa2', '#2b6391', '#214f7d'][i]
    green = ['#7fb3a8', '#5a9a98', '#3f8184', '#2f6a78'][i]
    if sky == 'night':
        body, green = mix(body, '#142b5c', 0.55), mix(green, '#142b5c', 0.5)
    if sky == 'dusk':
        body, green = mix(body, '#5a4a78', 0.3), mix(green, '#a0705e', 0.25)
    sh.wash(np.vstack([np.column_stack([xs, crest(xs)]), [[2 * L, tall + 9], [-L, tall + 9]]]), body, to=green, angle=90, edge=0)
    white = '#eef1e6' if sky != 'night' else '#b9cbe0'
    step = 9.5 + i * 1.5
    small = [10, 10, 12, 14][i]
    for row in range(1, int(tall / step) + 1):  # combed rows of little waves
        d = row * step
        y = crest(xs, d) + (2.0 + i * 0.35) * np.sin(small * k * xs + row * 1.9)
        sh.ink(np.column_stack([xs, y]), 1.25, color=white, alpha=0.85, taper=(1, 1), jitter=0)
        sh.ink(np.column_stack([xs, y + 2.7]), 0.7, color='#16335c', alpha=0.6, taper=(1, 1), jitter=0)
    # a comb of curls along the crest
    curls = [7, 8, 8, 9][i]
    R = [6.5, 7.6, 9.0, 10.5][i]
    for c in range(-1, curls + 2):
        x = (c + 0.5) * L / curls
        y = float(crest(np.array([x]))[0])
        slope = -math.degrees(math.atan(A * k * math.cos(k * x)))
        with sh.at(x, y, R / 10, slope):
            curl = np.vstack([smooth(P(-15, 3, -10, -5, -2, -10, 7, -9, 12, -3, 10, 3, 4, 4, 1, 0, 4, -3), n=7), smooth(P(4, -3, 3, 2, 8, 6, 15, 4), n=5), [[15, 9], [-15, 9]]])
            sh.wash(curl, body, to=white, angle=-90, edge=0)
            sh.ink(smooth(P(-15, 3, -10, -5, -2, -10, 7, -9, 12, -3, 10, 3, 4, 4, 1, 0, 4, -3), n=8), 1.35, taper=(0.6, 0.4))
            sh.ink(smooth(P(-12, 4, -8, -2, -1, -6, 5, -6, 8.5, -2), n=6), 1.0, color=white, alpha=0.95)
    return sh


def book_ship(sky):
    sh = Illumination(330, 246, 2, paper=None, seed=4)
    with sh.at(150, 222, 1.06):
        SHIPS['caravel'](sh)
    return grade(sh, sky, 0.6)


# ---------- 1900s: storybook plate, ink and watercolor ----------

# Cut open at the waterline: the ship above, the garden below.
STORY_WAVES = [(320, 3.5, 152), (400, 5, 144), (520, 7, 136), (640, 7, 122)]
STORY_LOW = 78  # the sliding water hangs this far above the bottom


def story_plate(sky):
    from sealife import anemone, bubbles, coral, crab, fish, kelp, octopus, pebbles, scallop, snail, starfish
    from ships import scroll_cloud
    sh = Sheet(W, H, 1.5, paper='#f3e8d0', seed=9)
    line = H - 140
    skies = {
        'dawn': ('#f3e3c8', '#eebfa0', '#c9b9c6'), 'day': ('#f1e8d0', '#c4d0cf', '#93a9b4'),
        'dusk': ('#eec98f', '#d98f6c', '#8d7f95'), 'night': ('#33455f', '#5d7488', '#24344d'),
    }[sky]
    sea = {'dawn': ('#c5cdb4', '#8fa593'), 'day': ('#bccdbd', '#86a396'), 'dusk': ('#b7b393', '#7d8d7d'), 'night': ('#5a7480', '#33505c')}[sky]
    dark = 0.38 if sky == 'night' else 0.0
    # sky, laid wet so the clouds bleed
    sh.wash(P(-30, -30, W + 30, -30, W + 30, line + 20, -30, line + 20), skies[0], to=skies[1], angle=90, edge=0, flow=0.22, bloom=0.05)
    r = np.random.default_rng(4)
    for _ in range(11):
        cx, cy, q = r.uniform(420, W), r.uniform(6, line - 20), r.uniform(60, 170)
        sh.wash(ellipse(cx, cy, q, q * r.uniform(0.18, 0.34), r.uniform(-8, 8)), skies[2], alpha=r.uniform(0.18, 0.42), soft=11, flow=0.4, bloom=0.08)
    sx, sy = {'dawn': (1260, 140), 'day': (1262, 48), 'dusk': (1254, 146), 'night': (1262, 52)}[sky]
    if sky == 'night':
        for _ in range(120):
            sh.wash(ellipse(r.uniform(430, W), r.uniform(4, line - 26), r.choice([0.7, 1.0, 1.6], p=[0.6, 0.3, 0.1]), n=10), '#f7ecd0', edge=0, alpha=0.9)
        sh.lift(ellipse(sx, sy, 40), 0.35, 14)
        moon = np.vstack([ellipse(sx, sy, 19, n=60)[-14:], ellipse(sx, sy, 19, n=60)[:46]])
        sh.shape(moon, '#f5e8c4', 1.0, to='#e3cf9c')
        with sh.inside(ellipse(sx, sy, 19)):
            sh.wash(ellipse(sx - 10, sy - 4, 18), '#8a97a2', glaze=True, alpha=0.7, soft=1)
    else:
        sh.lift(ellipse(sx, sy, 60), 0.5, 20, '#fbeec8' if sky != 'dusk' else '#f6cf8a')
        for i in range(28):
            a = 2 * math.pi * i / 28
            b = 27 + (9 if i % 2 else 3)
            if sy + math.sin(a) * b < line - 6:
                sh.ink([(sx + math.cos(a) * 24, sy + math.sin(a) * 24), (sx + math.cos(a) * b, sy + math.sin(a) * b)], 0.8, taper=(0.8, 0.2), alpha=0.7)
        sh.shape(ellipse(sx, sy, 20), {'dawn': '#f0b383', 'day': '#f3d48e', 'dusk': '#e27f56'}[sky], 1.0, to='#f6e2ae', angle=-60)
    cc = {'dawn': ('#fbeedd', '#e0aFa0'.lower()), 'day': ('#faf3e2', '#b7c3c4'), 'dusk': ('#f7d9ad', '#c78672'), 'night': ('#8796a4', '#4c6076')}[sky]
    for x, y, w, sd in ((560, 78, 190, 3), (760, 40, 120, 5), (1400, 100, 170, 8)):
        scroll_cloud(sh, x, y, w, cc[0], cc[1], seed=sd, n=6, line=0.85)
    # the water, seen from inside
    top = np.column_stack([np.linspace(-20, W + 20, 60), np.full(60, line - 4.0)])
    sh.wash(np.vstack([top, [[W + 20, H + 20], [-20, H + 20]]]), sea[0], to=sea[1], angle=90, edge=0, flow=0.26, bloom=0.06)
    for _ in range(9):
        cx = r.uniform(430, W)
        sh.wash(ellipse(cx, r.uniform(line + 30, H - 30), r.uniform(60, 150), r.uniform(12, 26)), mix(sea[1], '#5f8288', 0.5), alpha=0.30, soft=12, flow=0.4)
    for _ in range(4):  # shafts of light
        x0 = r.uniform(620, W - 60)
        sh.lift(P(x0, line, x0 + 34, line, x0 - 36, H - 20, x0 - 100, H - 20), 0.13 if sky != 'night' else 0.05, 7, '#f6efcf')
    weed = [mix(c, '#2f4a55', dark) for c in ('#b3bb97', '#9fb096', '#c0c29a', '#a0b3a8', '#adb79f')]
    # the garden, thinning out towards the words
    plants = [
        (P(598, 330, 588, 292, 606, 256, 596, 222), 15, 2, 1), (P(628, 330, 642, 290, 630, 252, 652, 214), 19, 0, -1), (P(700, 330, 690, 300, 706, 272), 12, 3, 1),
        (P(884, 330, 902, 286, 884, 244, 904, 204), 18, 1, -1), (P(918, 330, 912, 296, 930, 262, 922, 236), 13, 3, 1),
        (P(1118, 330, 1104, 292, 1122, 256, 1110, 218), 16, 2, 1),
        (P(1332, 330, 1348, 286, 1326, 240, 1350, 200), 21, 1, 1), (P(1376, 330, 1366, 290, 1386, 250, 1372, 212), 17, 0, -1), (P(1420, 330, 1436, 280, 1414, 236), 16, 4, 1),
    ]
    for i, (sp, w, c, curl) in enumerate(plants):
        kelp(sh, sp, w, weed[c], seed=i + 11, curl=curl, line=0.95)
    stones = lambda x: H - 27 + 5 * math.sin(x / 61) + 3 * math.sin(x / 23) + (46 * ((560 - x) / 100) ** 2 if x < 560 else 0)
    pebbles(sh, stones, 470, W + 20, H + 6, 15, seed=6, width=0.8, dark=dark)
    with sh.at(1238, H - 17, 0.62):
        octopus(sh, *(mix(c, '#3a4a5c', dark * 0.8) for c in ('#c4705c', '#e6b196', '#8d4438')))
    for x, y, k, rot, flip, col, back, fin in (
        (770, 236, 0.60, -7, False, '#c98f4f', '#8a5a34', '#d9a866'), (842, 268, 0.42, 5, False, '#c98f4f', '#8a5a34', '#d9a866'),
        (1022, 226, 0.50, 4, True, '#8ea39a', '#50695f', '#9db3a4'), (1068, 262, 0.36, -4, True, '#8ea39a', '#50695f', '#9db3a4'), (988, 268, 0.33, 2, True, '#8ea39a', '#50695f', '#9db3a4'),
        (1386, 222, 0.0, 0, False, '#c98f4f', '#8a5a34', '#d9a866'),
    ):
        if k:
            with sh.at(x, y, k, rot, flip):
                fish(sh, mix(col, '#3a5060', dark), mix('#ecd6a2', '#5a7080', dark), mix(back, '#22323f', dark), fin=mix(fin, '#3a5060', dark), seed=int(x))
    with sh.at(742, H - 9, 0.52):
        snail(sh)
    with sh.at(1160, H - 7, 0.55, 8):
        scallop(sh)
    with sh.at(1306, H - 6, 0.44, 0, True):
        snail(sh, '#c9a3b4', '#efd9cf', '#8a5f78')
    coral(sh, 664, H - 14, 44, mix('#cf5f55', '#4a3a55', dark), seed=5)
    coral(sh, 1078, H - 12, 40, mix('#cf5f55', '#4a3a55', dark), seed=9)
    anemone(sh, 846, H - 14, 9, seed=2)
    anemone(sh, 1140, H - 17, 8, '#e0a15c', seed=4)
    with sh.at(968, H - 9, 0.50):
        crab(sh)
    with sh.at(1010, H - 5, 0.62, 20):
        starfish(sh)
    bubbles(sh, 800, 226, 6, 40, seed=3, size=2.4)
    bubbles(sh, 1204, 250, 7, 62, seed=5, size=2.6)
    # back to bare paper on the left
    x = np.arange(sh.W, dtype=np.float32)[None, :] / sh.s
    y = np.arange(sh.H, dtype=np.float32)[:, None] / sh.s
    low = sh.low[:sh.H, :sh.W]
    keep = ramp(x + 26 * low + 10 * np.sin(y / 30), 360, 640)[..., None]
    paper = hexrgb('#f3e8d0') * (1 + 0.012 * sh.grain[:sh.H, :sh.W, None] + 0.014 * low[..., None])
    sh.rgb = sh.rgb * keep + paper * (1 - keep)
    sh.age(speckle=0.5)
    return sh


def story_wave(i, sky):
    L, A, base = STORY_WAVES[i]
    tall = base - STORY_LOW + A * 2 + 12
    sh = Sheet(L, tall, 1.5, paper=None, seed=40 + i, wrap=True)
    k = 2 * math.pi / L
    xs = np.linspace(-L, 2 * L, 480)
    y0 = A + 11
    col = {'dawn': ['#aebcb6', '#a3b5ad', '#94aca4', '#8aa79f'], 'day': ['#a3b9b8', '#94afae', '#83a5a3', '#789d9b'], 'dusk': ['#a99a94', '#978f8c', '#878a88', '#798681'], 'night': ['#48606f', '#3f5969', '#375264', '#304b5d']}[sky][i]
    crest = lambda x, d=0.0: y0 - A * np.sin(k * x) * math.exp(-d / 60) + d
    deep = min(tall - y0 - 3, 30 + i * 9)
    poly = np.vstack([np.column_stack([xs, crest(xs)]), np.column_stack([xs[::-1], np.full(len(xs), tall + 6.0)])])
    sh.wash(poly, col, edge=0, alpha=[0.97, 0.95, 0.90, 0.62][i], fade=(0, y0 + deep * 0.2, 0, y0 + deep * 0.92), flow=0.16)
    for q in range(1, 6 + i):  # flowing contour lines under the crest
        d = q * (3.4 + i * 0.5)
        n = 3 + (q + i) % 3
        for c in range(n):
            a = (c + 0.5 * (q % 2)) * L / n
            span = L / n * (0.72 - 0.05 * q)
            px = np.linspace(a, a + span, 40)
            for off in (-L, 0, L):
                sh.ink(np.column_stack([px + off, crest(px, d) + 1.2 * np.sin(px * k * 6 + q)]), 0.8, alpha=max(0.12, 0.72 - q * 0.10))
    for c in range([5, 5, 6, 6][i]):  # crests that roll over
        x = (c + 0.35 + 0.18 * math.sin(c * 2.4)) * L / [5, 5, 6, 6][i]
        R = [5.5, 6.5, 8.5, 9.0][i] * (0.85 + 0.25 * math.sin(c * 1.7 + 1))
        for off in (-L, 0, L):
            y = float(crest(x))
            with sh.at(x + off, y + 1.0, R / 10, -math.degrees(math.atan(A * k * math.cos(k * x)))):
                top = smooth(P(30, 3, 16, -4, 4, -11, -8, -11, -14, -5, -12, 1, -6, 2, -4, -2, -8, -4), n=8)
                sh.wash(np.vstack([top[:-14], [[-2, 7], [30, 7]]]), mix('#f5edd8', '#8fa5b4', 0.6 if sky == 'night' else 0), to=col, angle=60, edge=0.2)
                sh.ink(top, 1.35)
                for g in range(3):
                    sh.ink(smooth(P(27 - g * 3, 5 + g * 2, 12, 0 + g * 2.4, 0, -5 + g * 2.6, -7 + g * 1.5, -5 + g * 2.8), n=6), 0.75, alpha=0.7)
    sh.ink(np.column_stack([xs, crest(xs)]), 1.05, taper=(1, 1), jitter=0.0)
    return sh


def story_ship(sky):
    sh = Sheet(500, 172, 2, paper=None, seed=4)
    with sh.at(300, 146, 0.80):
        SHIPS['steamship'](sh, smoke=False)  # hers moves, so it is a layer of its own
    return grade(sh, sky, 0.7)


def story_puff(sky):
    """One curl of coal smoke, 64 across."""
    sh = Sheet(64, 64, 2, paper=None, seed=12)
    for i, (x, y, r) in enumerate(((33, 24, 17), (22, 40, 15), (43, 41, 14))):
        q = ellipse(x, y, r, r * 0.92)
        for _ in range(3):  # laid on until nothing shows through
            sh.wash(q, '#e0d8c8', to='#96938d', angle=100, edge=0, flow=0.15)
        sh.ink(q, 1.5, closed=True)
        sh.ink(spiral(x, y, r * 0.70, r * 0.12, 1.3, start=2.6 + i, n=50), 1.1, alpha=0.8, taper=(0.2, 0.3))
    return grade(sh, sky, 0.7)


from poster import poster_plate, poster_puff, poster_ship, poster_wave  # noqa: E402  1950s

DRAWN = {
    'caravel': (book_plate, book_wave, book_ship), 'tallship': (print_plate, print_wave, print_ship),
    'steamship': (story_plate, story_wave, story_ship), 'radar': (poster_plate, poster_wave, poster_ship),
}
SHIP_BOX = {'caravel': (330, 246, 150, 222), 'tallship': (420, 236, 200, 214), 'steamship': (500, 172, 300, 146), 'radar': (430, 250, 215, 224)}
# Smoke, the same numbers as in public/js/sea.js: funnel tops from the ship's middle,
# how many puffs from each, how far they go, and their size.
PUFFS = {'steamship': story_puff, 'radar': poster_puff}
SMOKE = {'steamship': ([(-58.5, -95), (-23.3, -95), (11.9, -95), (47.1, -95)], 8, (-165, -42), 38), 'radar': ([(-47, -149)], 11, (-200, -44), 54)}
PUFF_PATH = {  # when, how far astern, how far up, how big
    'steamship': [(0, 0, -0.12, 0.33), (0.14, 0.004, 0.07, 0.38), (0.28, 0.03, 0.27, 0.48), (0.42, 0.12, 0.47, 0.62), (0.58, 0.32, 0.67, 0.8), (0.78, 0.65, 0.85, 1), (1, 1, 1, 1.2)],
    'radar': [(0, 0, -0.3, 0.46), (0.1, 0.005, 0.08, 0.52), (0.2, 0.04, 0.3, 0.62), (0.34, 0.15, 0.5, 0.8), (0.52, 0.36, 0.69, 1), (0.74, 0.66, 0.86, 0.7), (1, 1, 1, 0)],
}
LAYOUT = {'steamship': (STORY_WAVES, STORY_LOW)}


def preview(era, sky):
    """What the page will show at one moment."""
    from PIL import Image
    plate, wave, ship = DRAWN[era]
    k = 1.5
    img = lambda s: Image.fromarray((np.clip(np.dstack([s.rgb, s.a]), 0, 1) * 255 + 0.5).astype(np.uint8))
    out = img(plate(sky)).convert('RGBA')
    bw, bh, bx, by = SHIP_BOX[era]
    waves, low = LAYOUT.get(era, (WAVES, 0))
    for i, (L, A, base) in enumerate(waves):
        if i == 2:
            if era in SMOKE:
                puff = img(PUFFS[era](sky))
                funnels, n, (dx, dy), size = SMOKE[era]
                for j, (fx, fy) in enumerate(funnels):
                    for q in range(n):
                        f = ((q + 0.5) / n + j * 0.37) % 1
                        gx, gy, g = (float(np.interp(f, *zip(*[(p[0], p[c]) for p in PUFF_PATH[era]]))) for c in (1, 2, 3))
                        d = max(2, round(size * g * k))
                        p = puff.resize((d, d), Image.LANCZOS)
                        if era != 'radar':
                            p.putalpha(p.getchannel('A').point(lambda v: round(v * min(1, 2.4 * (1 - f)))))
                        out.alpha_composite(p, (round((W * 0.70 + fx + dx * gx) * k - d / 2), round((H - waves[2][2] + 2 + fy + dy * gy) * k - d / 2)))
            s = img(ship(sky)).resize((round(bw * k), round(bh * k)), Image.LANCZOS)
            out.alpha_composite(s, (round((W * 0.70 - bx) * k), round((H - waves[2][2] + 2 - by) * k)))
        t = img(wave(i, sky))
        for x in range(-1, W // L + 2):
            px = round((x * L - (i * 97) % L) * k)
            tile = t
            if px <= -t.width:
                continue
            if px < 0:
                tile = t.crop((-px, 0, t.width, t.height))
                px = 0
            if tile.width and px < out.width:
                out.alpha_composite(tile, (px, out.height - round(low * k) - t.height))
    return out.convert('RGB')


if __name__ == '__main__':
    import sys
    preview(sys.argv[1], sys.argv[2]).save(sys.argv[3])
