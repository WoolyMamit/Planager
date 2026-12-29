"""The five ships, one per era. Each sails to the right, waterline at y=0, her middle at x=0."""

import math

import numpy as np

from paint import INK, P, ellipse, hexrgb, mix, move, normals, resample, ribbon, smooth, spiral

CREAM, SHADE = '#f4ead0', '#cdbb95'


def between(a, b, t):
    return np.asarray(a) * (1 - t) + np.asarray(b) * t


def sail(sh, tl, tr, bl, br, belly=9, foot=5, color=CREAM, shade=SHADE, seams=6, reef=True, width=1.0):
    """A square sail full of wind from the left, given its four corners."""
    n = 16
    t = np.linspace(0, 1, n)
    bow = np.sin(math.pi * t) ** 0.9 * belly
    left = between(np.array(tl), np.array(bl), t[:, None]) + np.column_stack([bow * 0.8, 0 * t])
    right = between(np.array(tr), np.array(br), t[:, None]) + np.column_stack([bow * 1.25, 0 * t])
    bottom = between(np.array(br), np.array(bl), t[:, None]) + np.column_stack([0 * t, -np.sin(math.pi * t) * foot])
    poly = np.vstack([left[::-1], between(np.array(tl), np.array(tr), t[:, None]), right, bottom])
    sh.wash(poly, color, to=mix(color, shade, 0.35), angle=100, edge=0.35, flow=0.10)
    with sh.inside(poly):
        sh.wash(np.vstack([left - [6, 0], (left + (right - left) * (0.30 + 0.05 * np.sin(t * 5))[:, None])[::-1]]), shade, glaze=True, alpha=0.62, soft=2.2)
        sh.wash(np.vstack([left - [6, 0], (left + (right - left) * 0.13)[::-1]]), '#b9a887', glaze=True, alpha=0.4, soft=1.2)
    for i in range(1, seams + 1):
        f = i / (seams + 1)
        c = left + (right - left) * f
        c[:, 1] -= foot * math.sin(math.pi * f) * t
        sh.ink(c, 0.42, alpha=0.5, taper=(1, 0.6))
    if reef:
        k = 4
        a, b = left[k], right[k]
        q = between(a, b, t[:, None])
        sh.ink(q, 0.5, alpha=0.6)
        for i in range(1, n - 1, 2):
            sh.ink([q[i], q[i] + [0.4, 3.4]], 0.5, alpha=0.65)
    sh.ink(poly, width, closed=True)


def spar(sh, a, b, w=2.4, color='#7a4f2a', taper=0.55):
    c = resample([a, b], 14)
    t = np.linspace(-1, 1, 14)
    sh.shape(ribbon(c, w / 2 * (1 - (1 - taper) * np.abs(t) ** 2)), color, 0.75, edge=0.3)


def mast(sh, x0, y0, x1, y1, w=3.4, color='#8a5b32'):
    c = resample([(x0, y0), (x1, y1)], 12)
    sh.shape(ribbon(c, np.linspace(w / 2, w / 5, 12)), color, 0.75, to='#5f3b1f', angle=0, edge=0.2)


def pennant(sh, x, y, length=24, h=5, color='#b8402f', fork=True):
    t = np.linspace(0, 1, 26)
    mid = np.column_stack([x + t * length, y + np.sin(t * 7) * 2.0 * t])
    poly = ribbon(mid, h / 2 * (1 - 0.25 * t))
    if fork:
        poly = np.vstack([poly[:26], [mid[-6]], poly[26:]])
    sh.shape(poly, color, 0.8, edge=0.4)


def shrouds(sh, top, feet, rows=9):
    lines = [resample([top, f], 20) for f in feet]
    for q in lines:
        sh.ink(q, 0.5, alpha=0.75, taper=(1, 1))
    for i in range(rows):
        k = 19 - i
        sh.ink([lines[0][k], lines[-1][k]], 0.38, alpha=0.55)


def band(top, frm, to):
    """The strip of hull between two depths under the sheer line."""
    return np.vstack([top + [0, frm], (top + [0, to])[::-1]])


def tall_ship(sh):
    """A full-rigged ship of the 1700s, all plain sail set."""
    fore, main, miz = 62, -2, -66
    for x, y in ((fore, -192), (main, -212), (miz, -166)):
        mast(sh, x, -28, x + 3, y)
    spar(sh, (104, -40), (182, -74), 4, '#8a5b32')
    # stays
    for a, b in (((63, -188), (178, -72)), ((63, -160), (160, -64)), ((0, -206), (62, -150)), ((-1, -168), (60, -98)), ((-64, -160), (-3, -116)), ((-3, -208), (-64, -120))):
        sh.ink([a, b], 0.42, alpha=0.7, taper=(1, 1))
    for x, y, w in ((fore, -120, 17), (main, -132, 19), (miz, -104, 15)):
        for s in (-1, 1):
            shrouds(sh, (x + 1, y), [(x + s * (4 + k * w / 4), -33) for k in range(5)])
    # headsails
    for a, b, c in (((66, -178), (174, -74), (96, -66)), ((65, -148), (150, -62), (90, -54)), ((64, -116), (126, -52), (84, -46))):
        edge1 = smooth([a, between(a, b, 0.5) + [-2, 3], b], n=9)
        edge2 = smooth([b, between(b, c, 0.5) + [0, 7], c], n=9)
        edge3 = smooth([c, between(c, a, 0.5) + [10, -2], a], n=9)
        poly = np.vstack([edge1, edge2, edge3])
        sh.wash(poly, CREAM, to=SHADE, angle=150, edge=0.35, flow=0.1)
        for i in range(1, 6):
            sh.ink([between(np.array(a), np.array(b), i / 6), between(np.array(c), np.array(b), i / 6) + [0, 3]], 0.4, alpha=0.45)
        sh.ink(poly, 0.95, closed=True)
    # square sails, highest first, so each lower one sets in front
    rig = {
        fore: [(-184, -164, 11, 15), (-162, -132, 16, 22), (-129, -92, 23, 29), (-89, -46, 29, 33)],
        main: [(-204, -181, 12, 17), (-178, -145, 18, 25), (-142, -100, 26, 32), (-97, -47, 32, 36)],
        miz: [(-158, -139, 9, 13), (-137, -111, 14, 19), (-108, -76, 19, 24)],
    }
    for x, levels in rig.items():
        for y0, y1, a, b in levels:
            sail(sh, (x - a, y0), (x + a, y0), (x - b, y1), (x + b, y1), belly=8 + b * 0.18, foot=4 + b * 0.1, seams=4 + b // 8)
            spar(sh, (x - a - 3, y0 - 1), (x + a + 3, y0 - 1), 2.3)
    # the fore-and-aft sail on the mizzen
    gaff = np.vstack([smooth(P(-67, -72, -92, -86, -112, -94), n=8), smooth(P(-112, -94, -112, -72, -122, -50), n=8), smooth(P(-122, -50, -94, -45, -68, -46), n=8)])
    sh.wash(gaff, CREAM, to=SHADE, angle=20, edge=0.35)
    for i in range(1, 6):
        sh.ink([between(np.array((-67, -72)), np.array((-112, -94)), i / 6), between(np.array((-68, -46)), np.array((-122, -50)), i / 6)], 0.4, alpha=0.5)
    sh.ink(gaff, 0.95, closed=True)
    spar(sh, (-65, -71), (-116, -96), 2.4)
    spar(sh, (-65, -45), (-128, -49), 2.8)
    for x, y in ((fore + 3, -192), (main + 3, -212), (miz + 3, -166)):
        pennant(sh, x, y, 26 if x == main + 3 else 18, 5)
    hull_wood(sh)


def hull_wood(sh):
    top = smooth(P(-130, -54, -112, -48, -104, -40, -70, -34, -30, -29, 10, -28, 50, -31, 84, -38, 108, -47, 120, -53), n=9)
    low = smooth(P(120, -53, 116, -36, 106, -18, 92, 0, 78, 14, 0, 18, -88, 15, -108, 2, -118, -14, -124, -34, -130, -54), n=9)
    hull = np.vstack([top, low[1:]])
    sh.wash(hull, '#6d4526', to='#3f2917', angle=90, edge=0.4)
    with sh.inside(hull):
        sh.wash(band(top, 9, 20), '#d6a24e', to='#b87f36', angle=0, edge=0.3)
        for d in (4, 9, 20, 25, 30, 35, 40, 45):
            sh.ink(top + [0, d], 0.55 if d not in (9, 20) else 0.95, alpha=0.8, taper=(1, 1))
        r = np.random.default_rng(4)
        for _ in range(60):
            i = r.integers(4, len(top) - 4)
            d = r.choice([20, 25, 30, 35, 40])
            sh.ink([top[i] + [0, d], top[i] + [0, d + 5]], 0.4, alpha=0.6)
        for i in range(13):
            x = -92 + i * 15
            y = np.interp(x, top[:, 0], top[:, 1])
            sh.shape(np.array([[x, y + 11.5], [x + 7, y + 11.2], [x + 7, y + 17.6], [x, y + 17.9]]), '#2c1c12', 0.6, edge=0)
            sh.shape(np.array([[x - 0.6, y + 11.4], [x + 7.6, y + 11], [x + 7.9, y + 8.2], [x - 0.6, y + 8.6]]), '#b4412f', 0.5, edge=0.1)
        sh.wash(np.array([[-140, -4], [130, -4], [130, 30], [-140, 30]]), '#8fb0a6', glaze=True, alpha=0.5, edge=0)
    # stern windows and carving
    for i in range(3):
        x = -121 + i * 8.5
        y = np.interp(x, top[:, 0], top[:, 1]) + 6
        sh.shape(smooth(P(x, y, x + 5.6, y + 1.4, x + 5.8, y + 9, x + 0.8, y + 8), True, 3), '#f3d079', 0.7)
        sh.ink([(x + 2.9, y + 0.8), (x + 3.2, y + 8.5)], 0.45)
    sh.ink(smooth(P(-129, -47, -122, -34, -112, -33), n=6), 1.2, color='#c18a3a')
    for k in range(4):
        sh.ink(spiral(-126 + k * 1.6, -40 + k * 5.4, 2.4, 0.3, 1.3, start=k, n=22), 0.75, color='#d9a64c')
    rail = top + [0, -4.5]
    for i in range(3, len(top) - 2, 3):
        sh.ink([top[i], rail[i]], 0.5)
    sh.ink(rail[1:], 0.9)
    sh.ink(hull, 1.35, closed=True)
    # lantern and figurehead
    sh.ink([(-130, -54), (-133, -64)], 1.0, taper=(1, 1))
    sh.shape(smooth(P(-136.5, -73, -129.5, -73, -130.5, -64, -135.5, -64), True, 4), '#f2c75f', 0.8)
    sh.ink([(-137, -73.5), (-133, -78), (-129, -73.5)], 0.9, taper=(1, 1))
    fig = smooth(P(112, -40, 121, -45, 128, -54, 126, -60, 131, -62, 132, -56, 127, -44, 118, -33), True, 6)
    sh.shape(fig, '#d9a64c', 0.9, to='#a8702c', angle=80)
    sh.ink(spiral(120, -39, 3.4, 0.4, 1.4, n=26), 0.7, color='#7a4a1e')


def box(sh, x, y, w, h, color, width=0.8, **k):
    sh.shape(np.array([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]), color, width, **k)


def windows(sh, x0, x1, y, step, size=1.5, color='#f4cd74', rnd=True):
    for x in np.arange(x0, x1, step):
        sh.shape(ellipse(x, y, size, n=12) if rnd else np.array([[x - size, y - size], [x + size, y - size], [x + size, y + size], [x - size, y + size]]), color, 0.45, edge=0)


def rose(sh, x, y, r, dark='#a93a28', light='#e2a08a', ring=True):
    """A small compass rose."""
    if ring:
        sh.ink(ellipse(x, y, r * 0.74), 0.7, closed=True, color=dark)
    for ring_i, (long, wide, turn) in enumerate(((0.8, 0.17, 45), (1.0, 0.2, 0))):
        for i in range(4):
            a = 90 * i + turn
            for s, col in ((-1, light), (1, dark)):
                sh.shape(move(np.array([[0, 0], [0, -r * long], [s * r * wide, -r * wide]]), x, y, 1, a), col, 0.5, edge=0.1)
    sh.shape(ellipse(x, y, r * 0.1), '#f0c566', 0.5)


def lateen(sh, x, low, high, clew, emblem=False, stripes=None):
    """A three-cornered sail on a long slanting yard."""
    f, h, c = (np.array(q, float) + [x, 0] for q in (low, high, clew))
    foot = smooth([c, between(c, f, 0.5) + [4, 9], f], n=10)
    leech = smooth([h, between(h, c, 0.5) + [9, 0], c], n=10)
    poly = np.vstack([np.vstack([f, h]), leech, foot])
    sh.wash(poly, CREAM, to=SHADE, angle=200, edge=0.4, flow=0.1)
    with sh.inside(poly):
        if stripes:
            for i in range(1, 9, 2):
                a, b = between(f, h, i / 9), between(f, h, (i + 1) / 9)
                e = c - f
                sh.wash(np.array([a, b, b + e, a + e]), stripes, alpha=0.75, edge=0.2)
        sh.wash(np.vstack([leech, (leech + [16, 6])[::-1]]), '#c2ad83', glaze=True, alpha=0.6, soft=3)
        for i in range(1, 10):
            a = between(f, h, i / 10)
            e = c - f
            sh.ink([a, a + e * 1.2], 0.42, alpha=0.5, taper=(1, 1))
        if emblem:
            m = (f * 0.33 + h * 0.30 + c * 0.37)
            rose(sh, m[0], m[1], 19)
    sh.ink(poly, 1.0, closed=True)
    e = (h - f) / np.hypot(*(h - f))
    spar(sh, f - e * 9, h + e * 11, 3.2)


def caravel(sh):
    """A three-masted lateen caravel of the 1400s."""
    for x, y in ((72, -128), (6, -178), (-62, -142)):
        mast(sh, x, -30, x + 4, y, 4)
    spar(sh, (92, -46), (138, -72), 3.6, '#8a5b32')
    for a, b in (((8, -170), (132, -68)), ((8, -170), (-60, -134)), ((-60, -134), (-104, -62)), ((75, -122), (134, -70))):
        sh.ink([a, b], 0.45, alpha=0.7, taper=(1, 1))
    for x, y in ((6, -120), (-62, -104), (72, -92)):
        for s in (-1, 1):
            shrouds(sh, (x + 2, y), [(x + s * (4 + k * 5), -32) for k in range(4)], 7)
    lateen(sh, 72, (38, -50), (-26, -138), (-34, -50))
    lateen(sh, 6, (52, -44), (-44, -186), (-56, -46), emblem=True)
    lateen(sh, -62, (30, -58), (-32, -146), (-40, -66), stripes='#c2614a')
    pennant(sh, 10, -178, 30, 6)
    pennant(sh, -58, -142, 20, 5, '#d9a64c')
    pennant(sh, 76, -128, 20, 5, '#d9a64c')
    top = np.vstack([smooth(P(-112, -72, -92, -68, -58, -64), n=8), smooth(P(-57, -46, -30, -34, 10, -30, 44, -33, 62, -38), n=8), smooth(P(63, -52, 84, -56, 108, -64), n=8)])
    low = smooth(P(108, -64, 104, -44, 92, -22, 74, 0, 56, 14, -60, 16, -86, 4, -100, -20, -108, -46, -112, -72), n=9)
    hull = np.vstack([top, low[1:-1]])
    sh.wash(hull, '#a9713c', to='#6b4123', angle=90, edge=0.45)
    with sh.inside(hull):
        for i, d in enumerate(range(5, 70, 6)):
            curve = smooth(P(-118, -66 + d, -60, -42 + d, 0, -30 + d, 60, -36 + d, 112, -60 + d), n=10)
            if i == 1:
                sh.wash(ribbon(curve, 2.6), '#a8402c', edge=0.2)
            sh.ink(curve, 0.55, alpha=0.8, taper=(1, 1))
        r = np.random.default_rng(3)
        for _ in range(46):
            x, d = r.uniform(-100, 95), r.choice(range(11, 62, 6))
            y = np.interp(x, [-118, -60, 0, 60, 112], [-66, -42, -30, -36, -60]) + d
            sh.ink([(x, y), (x, y + 6)], 0.42, alpha=0.6)
        for x in range(-84, 90, 21):
            sh.ink(smooth(P(x, -70, x - 1, -30, x + 2, 16), n=6), 1.3, alpha=0.5, taper=(1, 1))
        sh.wash(np.array([[-140, -3], [130, -3], [130, 30], [-140, 30]]), '#8fb0a6', glaze=True, alpha=0.5, edge=0)
    # castle windows and shields
    for i in range(3):
        sh.shape(smooth(P(-101 + i * 13, -60 + i * 1.2, -95 + i * 13, -60 + i * 1.2, -95 + i * 13, -51 + i, -101 + i * 13, -51 + i), True, 3), '#f3cf78', 0.7)
    for i in range(7):
        x = -44 + i * 15
        y = np.interp(x, [-57, -30, 10, 44, 62], [-46, -34, -30, -33, -38])
        sh.shape(ellipse(x, y + 1, 5.6), ['#c2614a', '#e3c77f', '#6f8f83'][i % 3], 0.85)
        sh.shape(ellipse(x, y + 1, 1.6), '#f4ead0', 0.5)
    for seg in (top[:17], top[17:50], top[50:]):
        rail = seg + [0, -7]
        for i in range(0, len(seg), 3):
            sh.ink([seg[i], rail[i]], 0.6)
        sh.ink(rail, 1.0, taper=(1, 1))
    sh.ink(hull, 1.35, closed=True)
    head = smooth(P(103, -58, 114, -64, 124, -75, 121, -85, 113, -84, 112, -78, 117, -78, 113, -69, 103, -66), True, 6)
    sh.shape(head, '#d9a64c', 0.95, to='#a8702c', angle=80)


def scroll_cloud(sh, x, y, w, color='#e9e1cf', shade='#a9b0ae', seed=1, n=6, line=0.9, alpha=1.0, drift=1):
    """A cloud or smoke drawn as curling scrolls."""
    r = np.random.default_rng(seed)
    puffs = []
    for i in range(n):
        f = (i + 0.5) / n
        rad = w * (0.10 + 0.13 * math.sin(math.pi * f) ** 0.8) * r.uniform(0.85, 1.15)
        puffs.append((x + (f - 0.5) * w * 0.86, y - rad * 0.55 - r.uniform(0, w * 0.03), rad))
    order = sorted(puffs, key=lambda q: -q[2])
    base = np.vstack([[x - w / 2, y], smooth(P(x - w * 0.3, y + w * 0.035, x, y + w * 0.02, x + w * 0.3, y + w * 0.035, x + w / 2, y), n=8)])
    for px, py, rad in order:
        sh.wash(ellipse(px, py, rad, rad * 0.86), color, to=shade, angle=90, edge=0.25, alpha=alpha, flow=0.2)
        sh.ink(ellipse(px, py, rad, rad * 0.86), line, closed=True)
    for px, py, rad in order:
        sh.wash(ellipse(px, py + 0.5, rad - line * 0.55, rad * 0.86 - line * 0.55), color, to=shade, angle=90, edge=0.1, alpha=alpha, flow=0.2)
    for px, py, rad in order:
        s = spiral(px + rad * 0.12 * drift, py, rad * 0.80, rad * 0.10, 1.35, start=math.pi * 1.08, n=60)
        s[:, 1] = py + (s[:, 1] - py) * 0.86
        if drift < 0:
            s[:, 0] = 2 * px - s[:, 0]
        sh.ink(s, line * 0.8, taper=(0.2, 0.3), alpha=0.8)


def steam(sh, x, y, color='#cfc6b6', shade='#8b8984', seed=1, reach=150, rise=26):
    """Funnel smoke: a long tapering ribbon that breaks into curls downwind."""
    t = np.linspace(0, 1, 90)
    r = np.random.default_rng(seed)
    ph = r.uniform(0, 6)
    mid = np.column_stack([x - t * reach, y - rise * np.sqrt(t) + np.sin(t * 9 + ph) * 5 * t])
    half = 3.4 + 12 * t ** 0.7 * np.clip((1 - t) * 3, 0, 1) ** 0.6 + 1.6 * np.sin(t * 24 + ph) * t
    body = ribbon(mid, np.maximum(half, 0.5))
    sh.wash(body, shade, to=color, angle=180, edge=0.35, flow=0.25)
    sh.ink(body, 0.9, closed=True)
    for i in range(5):
        k = 16 + i * 15
        q = spiral(mid[k, 0], mid[k, 1], half[k] * 0.74, half[k] * 0.12, 1.25, start=ph + i, n=40)
        sh.ink(q, 0.7, alpha=0.75, taper=(0.2, 0.3))
    for o in (-0.45, 0.4):
        sh.ink(mid[6:70] + normals(mid)[6:70] * (half[6:70] * o)[:, None], 0.5, alpha=0.5)


def liner(sh, smoke=True):
    """An ocean liner of the 1900s, four funnels raked back."""
    for i, x in enumerate((-70, -26, 18, 62) if smoke else ()):
        steam(sh, x - 9, -118, seed=i + 2, reach=130 + i * 26, rise=22 + i * 5)
    for x, y in ((-128, -148), (122, -156)):
        mast(sh, x, -40, x - 6, y, 3.6)
    for a, b in (((116, -152), (-134, -144)), ((116, -152), (168, -46)), ((-134, -144), (-166, -44)), ((116, -152), (78, -78)), ((-134, -144), (-92, -76))):
        sh.ink([a, b], 0.45, alpha=0.7, taper=(1, 1))
    for x in (-70, -26, 18, 62):
        f = np.array([[x - 11, -118], [x + 5, -118], [x + 11, -72], [x - 7, -72]])
        sh.shape(f, '#d99a4e', 1.0, to='#b26c33', angle=0, edge=0.4)
        sh.shape(np.array([[x - 11.4, -119.5], [x + 5.2, -119.5], [x + 7, -105], [x - 9.8, -105]]), '#3a2c25', 0.9)
        sh.ink([(x - 9, -100), (x + 7, -100)], 0.6, alpha=0.7)
        sh.ink([(x - 1.5, -72), (x - 5, -118)], 0.5, alpha=0.45)
    for i, (x0, x1, y, h) in enumerate(((-92, 88, -78, 10), (-112, 104, -68, 11), (-128, 118, -57, 12))):
        box(sh, x0, y, x1 - x0, h, '#f6eeda', 0.95, to='#d9ccb0')
        windows(sh, x0 + 6, x1 - 4, y + h * 0.55, 7.6 - i * 0.6, 1.45, rnd=i != 1)
        sh.ink([(x0 - 3, y), (x1 + 3, y)], 1.0, taper=(1, 1))
    box(sh, 72, -92, 20, 14, '#f6eeda', 0.9)
    windows(sh, 76, 91, -86, 5, 1.6, rnd=False)
    for i in range(7):
        x = -84 + i * 24
        b = smooth(P(x, -80, x + 3, -77, x + 12, -77, x + 15, -80), n=5)
        sh.shape(b, '#efe2c4', 0.7)
    top = smooth(P(-170, -52, -130, -46, -60, -44, 40, -44, 120, -48, 172, -60), n=10)
    low = smooth(P(172, -60, 166, -34, 154, 8, 150, 18, 0, 20, -132, 18, -150, 6, -158, -20, -170, -52), n=9)
    hull = np.vstack([top, low[1:]])
    sh.wash(hull, '#3b3a40', to='#25242a', angle=90, edge=0.3)
    with sh.inside(hull):
        sh.wash(band(top, 0, 5), '#f1e6cc', edge=0.1)
        sh.ink(top + [0, 5], 0.7)
        sh.wash(np.array([[-180, -4], [180, -4], [180, 30], [-180, 30]]), '#a3402f', to='#7d2c22', edge=0.1)
        for d in (13, 21):
            for x in np.arange(-146, 156, 8.4):
                y = np.interp(x, top[:, 0], top[:, 1]) + d
                sh.shape(ellipse(x, y, 1.55, n=12), '#f4cd74', 0.4, edge=0)
        for d in (17, 27, 34):
            sh.ink(top + [0, d], 0.5, alpha=0.5, color='#8d8677', taper=(1, 1))
    sh.ink(hull, 1.4, closed=True)
    sh.ink(smooth(P(160, -40, 157, -32, 160, -26, 163, -30), n=5), 1.2, color='#d9a64c')
    pennant(sh, -167, -66, 20, 8, '#b8402f', fork=False)
    sh.ink([(-167, -50), (-167, -70)], 0.9, taper=(1, 1))
    for (x0, x1, y0) in ((-166, -130, -51), (122, 170, -52)):
        c = resample([(x0, np.interp(x0, top[:, 0], top[:, 1])), (x1, np.interp(x1, top[:, 0], top[:, 1]))], 9)
        for q in c:
            sh.ink([q, q - [0, 5.5]], 0.5)
        sh.ink(c - [0, 5.5], 0.7, taper=(1, 1))


def lattice(sh, x, y0, y1, w0, w1, rows=7, color=INK):
    q = np.linspace(0, 1, rows + 1)
    L = [(x - (w0 * (1 - f) + w1 * f) / 2, y0 + (y1 - y0) * f) for f in q]
    R = [(x + (w0 * (1 - f) + w1 * f) / 2, y0 + (y1 - y0) * f) for f in q]
    for i in range(rows):
        for a, b in ((L[i], L[i + 1]), (R[i], R[i + 1])):
            sh.ink([a, b], 1.2, taper=(1, 1), color=color)
        for a, b in ((L[i], R[i + 1]), (R[i], L[i + 1]), (L[i + 1], R[i + 1])):
            sh.ink([a, b], 0.65, taper=(1, 1), color=color)


def radar_ship(sh):
    """A weather ship of the 1950s with her scanner turning."""
    # derricks aft
    for x, lean in ((-104, -26), (-104, 24)):
        spar(sh, (x, -46), (x + lean, -100), 2.4, '#b98d4f')
    mast(sh, -104, -40, -104, -118, 4)
    for a in ((-130, -100), (-80, -100)):
        sh.ink([(-104, -116), a], 0.5, taper=(1, 1))
    # scanner mast
    lattice(sh, 34, -82, -164, 20, 9)
    sh.shape(np.array([[24, -164], [45, -164], [43, -168], [26, -168]]), '#e9dfc6', 0.8)
    dish = smooth(P(14, -186, 20, -174, 34, -170, 49, -174, 56, -186, 46, -181, 34, -179, 23, -181), True, 6)
    sh.shape(dish, '#d98a5c', 1.0, to='#a9532f', angle=90)
    for k in range(6):
        x = 18 + k * 6.6
        sh.ink([(x, -184 + 4 * math.sin(math.pi * (k + 0.4) / 6)), (x + 0.6, -174 + 2.6 * math.sin(math.pi * (k + 0.4) / 6))], 0.45, alpha=0.6)
    sh.ink([(35, -180), (35, -190)], 0.8, taper=(1, 1))
    sh.shape(ellipse(35, -191, 2), '#f4cd74', 0.6)
    for a in ((120, -50), (-104, -118), (-30, -80)):
        sh.ink([(34, -164), a], 0.45, alpha=0.65, taper=(1, 1))
    # funnel, house, bridge
    sh.shape(np.array([[-36, -108], [-16, -108], [-12, -62], [-36, -62]]), '#dfc78f', 1.0, to='#b6905a', angle=0)
    box(sh, -36.6, -100, 21.4, 9, '#a9432f', 0.7)
    sh.shape(np.array([[-37, -111], [-15.4, -111], [-15.6, -106], [-36.6, -106]]), '#3a2c25', 0.8)
    steam(sh, -28, -112, seed=5, reach=92, rise=16)
    box(sh, -54, -66, 124, 22, '#f3ead2', 1.0, to='#d5cbb0')
    box(sh, 4, -84, 62, 19, '#f3ead2', 1.0, to='#d5cbb0')
    box(sh, 10, -98, 50, 15, '#f3ead2', 1.0, to='#d5cbb0')
    windows(sh, 16, 60, -91.5, 7.4, 2.4, '#a9c6bd', False)
    windows(sh, 12, 64, -74, 9, 2, '#f4cd74')
    windows(sh, -46, 68, -55, 10.5, 2, '#f4cd74')
    for x0, x1, y in ((-56, 72, -66), (2, 68, -84), (8, 62, -98)):
        sh.ink([(x0, y), (x1, y)], 1.1, taper=(1, 1))
    sh.shape(smooth(P(-50, -70, -47, -66, -30, -66, -27, -70), n=5), '#efe2c4', 0.8)
    top = smooth(P(-150, -46, -110, -42, -40, -42, 40, -43, 92, -50, 146, -66), n=10)
    low = smooth(P(146, -66, 136, -36, 118, -4, 106, 14, 0, 18, -118, 16, -138, 2, -146, -22, -150, -46), n=9)
    hull = np.vstack([top, low[1:]])
    sh.wash(hull, '#6f8a80', to='#4a625c', angle=90, edge=0.4)
    with sh.inside(hull):
        sh.wash(band(top, 0, 4.5), '#f1e6cc', edge=0.1)
        sh.ink(top + [0, 4.5], 0.7)
        sh.wash(np.array([[-180, -5], [180, -5], [180, 30], [-180, 30]]), '#9c4433', to='#74302a', edge=0.1)
        for d in (14, 24, 32):
            sh.ink(top + [0, d], 0.5, alpha=0.5, taper=(1, 1))
        for x in np.arange(-126, 116, 14):
            sh.shape(ellipse(x, np.interp(x, top[:, 0], top[:, 1]) + 11, 2, n=14), '#f4cd74', 0.5, edge=0)
    sh.ink(hull, 1.4, closed=True)
    rail = top - [0, 6]
    for i in list(range(1, 20, 3)) + list(range(38, len(top) - 1, 2)):
        sh.ink([top[i], rail[i]], 0.5)
    sh.ink(rail[1:20], 0.7, taper=(1, 1))
    sh.ink(rail[38:], 0.7, taper=(1, 1))
    anchor(sh, 118, -42, 0.30)
    sh.ink([(-148, -46), (-150, -66)], 0.9, taper=(1, 1))
    pennant(sh, -150, -63, 20, 8, '#b8402f', fork=False)


def anchor(sh, x, y, k=1.0, rope=False, color='#5c6664', light='#9aa5a0'):
    """An admiralty anchor, 100 tall at k=1, centered."""
    with sh.at(x, y, k):
        flukes = smooth(P(-44, 14, -40, 32, -22, 45, 0, 49, 22, 45, 40, 32, 44, 14), n=9)
        sh.shape(ribbon(flukes, 1.5 + 4.2 * np.sin(np.linspace(0, math.pi, len(flukes))) ** 0.8), color, 1.3, to=light, angle=-90)
        for s in (-1, 1):
            sh.shape(np.array([[s * 44, 0], [s * 56, 19], [s * 44, 17], [s * 33, 22]]), color, 1.2, to=light, angle=-90)
        sh.shape(ribbon(resample([(0, -34), (0, 46)], 12), np.linspace(3.2, 4.8, 12)), color, 1.2, to=light, angle=0)
        sh.shape(ribbon(resample([(-26, -24), (26, -24)], 9), 2.8), '#8a5b32', 1.1)
        for s in (-1, 1):
            sh.shape(ellipse(s * 28, -24, 4.4), '#8a5b32', 1.0)
        sh.ink(ellipse(0, -43, 8), 4.6, closed=True)
        sh.ink(ellipse(0, -43, 8), 2.4, closed=True, color=light, alpha=1)


def container_ship(sh):
    """A container ship of today, loaded with painted boxes."""
    colors = ['#c5654f', '#d9a45a', '#7f9f97', '#a9b98d', '#e4cfa2', '#8b6f78', '#d98f7c', '#5f7f86']
    r = np.random.default_rng(6)
    for col in range(12):
        x = -78 + col * 17.6
        tall = [4, 5, 5, 6, 5, 6, 6, 5, 5, 4, 4, 3][col]
        for k in range(tall):
            y = -57 - k * 9.6
            box(sh, x, y, 16.6, 9.2, colors[r.integers(len(colors))], 0.75, edge=0.3)
            for g in range(1, 6):
                sh.ink([(x + g * 2.8, y + 1.6), (x + g * 2.8, y + 7.6)], 0.35, alpha=0.5, taper=(1, 1))
    # the house aft
    box(sh, -146, -78, 20, 32, '#5f7f86', 0.95, to='#41606a')
    box(sh, -146.5, -72, 21, 7, '#f4ead0', 0.7)
    box(sh, -118, -124, 32, 78, '#f6eeda', 1.05, to='#dccfb2')
    for i in range(5):
        windows(sh, -112, -88, -112 + i * 12.5, 6.4, 1.7, '#f4cd74', False)
        sh.ink([(-120, -105 + i * 12.5), (-84, -105 + i * 12.5)], 0.6, taper=(1, 1))
    box(sh, -126, -136, 48, 13, '#f6eeda', 1.05, to='#dccfb2')
    windows(sh, -121, -80, -130, 6, 2.2, '#9dbdb8', False)
    sh.shape(ellipse(-112, -143, 7), '#f7f0de', 0.95, to='#cfc6ac')
    sh.shape(ellipse(-92, -141, 4.6), '#f7f0de', 0.85, to='#cfc6ac')
    sh.ink([(-101, -136), (-101, -168)], 1.4, taper=(1, 0.8))
    sh.ink([(-110, -157), (-92, -157)], 1.1, taper=(0.8, 0.8))
    sh.ink([(-107, -163), (-95, -163)], 0.8, taper=(0.8, 0.8))
    sh.shape(ellipse(-101, -170, 1.8), '#d9543f', 0.6)
    # foremast
    sh.ink([(150, -58), (150, -96)], 1.6, taper=(1, 0.8))
    sh.ink([(144, -86), (156, -86)], 1.0, taper=(0.8, 0.8))
    sh.shape(ellipse(150, -98, 1.9), '#f4cd74', 0.6)
    top = smooth(P(-158, -46, -120, -45, 0, -46, 100, -48, 140, -56, 172, -68), n=10)
    low = smooth(P(172, -68, 164, -42, 152, -12, 158, 4, 150, 16, 0, 20, -136, 18, -148, 0, -154, -22, -158, -46), n=9)
    hull = np.vstack([top, low[1:]])
    sh.wash(hull, '#4f7580', to='#2f525e', angle=90, edge=0.4)
    with sh.inside(hull):
        sh.wash(np.array([[-180, -6], [180, -6], [180, 30], [-180, 30]]), '#b6503c', to='#86352a', edge=0.1)
        sh.ink([(-180, -6), (180, -6)], 0.9, taper=(1, 1))
        for d in (6, 18, 29):
            sh.ink(top + [0, d], 0.5, alpha=0.5, taper=(1, 1))
        for i, x in enumerate(range(-40, 40, 9)):
            sh.ink(smooth(P(x, -22, x + 3, -26, x + 6, -22, x + 9, -22), n=5), 1.3, color='#e9dfc6', alpha=0.9)
    sh.ink(hull, 1.4, closed=True)
    rail = top - [0, 5.5]
    for i in range(36, len(top) - 1, 2):
        sh.ink([top[i], rail[i]], 0.5)
    sh.ink(rail[36:], 0.7, taper=(1, 1))
    anchor(sh, 146, -46, 0.26)


SHIPS = {'caravel': caravel, 'tallship': tall_ship, 'steamship': liner, 'radar': radar_ship, 'satellite': container_ship}
