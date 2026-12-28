"""What lives in the water, and what lies on the bottom."""

import math

import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.spatial import Voronoi

from paint import INK, P, ellipse, hexrgb, mix, move, normals, resample, ribbon, smooth, spiral

PEBBLES = ['#dcc594', '#cfd1ae', '#e5d5b2', '#dcbfae', '#cdc3c6', '#c2cab0', '#e8dcbc', '#d3b598', '#d9d2c0', '#e2cdb4']
KELP = ['#b3bb97', '#9fb096', '#c0c29a', '#a0b3a8', '#adb79f']


def chaikin(p, k=3):
    p = np.asarray(p, float)
    for _ in range(k):
        q = np.roll(p, -1, 0)
        p = np.column_stack([p * 0.75 + q * 0.25, p * 0.25 + q * 0.75]).reshape(-1, 2)
    return p


def round_off(cell, r):
    """Halfway between the cell it has to fill and the oval a stone would like to be."""
    c = cell.mean(0)
    p = resample(np.vstack([chaikin(cell, 3), chaikin(cell, 3)[:1]]), 41)[:-1]
    d = p - c
    a = np.arctan2(d[:, 1], d[:, 0])
    u, sv, vt = np.linalg.svd(d - d.mean(0), full_matrices=False)
    ax = sv / math.sqrt(len(p) / 2)
    q = d @ vt.T
    k = 1 / np.sqrt((q[:, 0] / ax[0]) ** 2 + (q[:, 1] / ax[1]) ** 2)
    return c + d * (0.45 + 0.55 * k)[:, None] * (1 + 0.02 * np.sin(3 * a + r.uniform(0, 6)))[:, None]


def pebbles(sh, top, x0, x1, bottom, size=20, colors=PEBBLES, seed=3, width=0.95, dark=0.0):
    """A sea floor of stones packed edge to edge. top(x): where it begins."""
    r = np.random.default_rng(seed)
    pts = []
    y = min(top(x) for x in np.linspace(x0, x1, 40)) - size
    row = 0
    while y < bottom + size * 2:
        depth = np.clip((y - top((x0 + x1) / 2)) / max(bottom - top((x0 + x1) / 2), 1), 0, 1)
        step = size * (0.72 + 0.75 * depth)
        for x in np.arange(x0 - step * 2 + (row % 2) * step / 2, x1 + step * 2, step):
            pts.append((x + r.normal(0, step * 0.17), y + r.normal(0, step * 0.12)))
        y += step * 0.58
        row += 1
    pts = np.array(pts)
    vor = Voronoi(pts)
    for i in np.argsort(pts[:, 1]):
        reg = vor.regions[vor.point_region[i]]
        if -1 in reg or len(reg) < 4:
            continue
        cell = vor.vertices[reg]
        c = cell.mean(0)
        if c[1] < top(c[0]) or np.abs(cell - c).max() > size * 4:
            continue
        cell = round_off(c + (cell - c) * r.uniform(0.95, 1.02), r)
        col = mix(colors[r.integers(len(colors))], '#3d4a4a', dark)
        sh.shape(cell, col, width, to=mix(col, '#7d6a4a', 0.28), angle=70, edge=0.5, pool=2.2, flow=0.12)
        if r.random() < 0.35:
            a = np.linspace(3.6, 5.0, 8)
            rad = np.abs(cell - c).max(0) * 0.62
            sh.ink(np.column_stack([c[0] + np.cos(a) * rad[0], c[1] + np.sin(a) * rad[1]]), 0.5, alpha=0.5)


def kelp(sh, spine, width=16, color=None, seed=1, ruffle=1.0, curl=1, veins=True, glaze=0.0, line=1.05):
    """A broad blade with a rippled edge, a midrib, and a tip that rolls up."""
    r = np.random.default_rng(seed)
    color = KELP[seed % len(KELP)] if color is None else color
    p = smooth(spine, n=14)
    if curl:
        d = p[-1] - p[-4]
        a = math.atan2(d[1], d[0])
        side = 1 if curl > 0 else -1
        R = width * 0.62 * abs(curl)
        c = p[-1] + R * np.array([math.cos(a + side * math.pi / 2), math.sin(a + side * math.pi / 2)])
        t = np.linspace(0, 1, 46)
        ang = a - side * math.pi / 2 + side * t * 2 * math.pi * 1.12
        rad = R * (1 - 0.78 * t)
        p = np.vstack([p, np.column_stack([c[0] + np.cos(ang) * rad, c[1] + np.sin(ang) * rad])[1:]])
    p = resample(p, 220)
    t = np.linspace(0, 1, len(p))
    base = width * 0.5 * np.clip(t * 7 + 0.25, 0, 1) * np.clip((1 - t) * 1.9, 0.05, 1) ** 0.8
    L = np.hypot(*np.diff(p, axis=0).T).sum()
    waves = L / (width * 1.7)

    def side_width(ph):
        w = np.sin(2 * math.pi * (waves * t + ph)) + 0.32 * np.sin(2 * math.pi * (waves * 2.3 * t + ph * 2.3))
        return base * (1 + 0.24 * ruffle * w)
    lo, hi = side_width(r.random()), side_width(r.random())
    poly = ribbon(p, lo, hi)
    for part in (slice(0, len(p)), slice(len(p), None)):
        poly[part] = gaussian_filter1d(poly[part], 2.2, axis=0, mode='nearest')
    sh.wash(poly, color, to=mix(color, '#5e7d78', 0.45), angle=r.choice([60, 90, 120]), edge=0.5, pool=3, flow=0.22, alpha=1 - glaze)
    # one side of the blade lies in shade
    half = np.vstack([p, (p - normals(p) * hi[:, None])[::-1]])
    sh.wash(half, mix(color, '#8fa39a', 0.35), glaze=True, alpha=0.38, edge=0.2)
    sh.ink(poly, line, closed=True)
    sh.ink(p[4:-6], line * 0.9, taper=(1, 0.2))
    if veins:
        nrm = normals(p)
        for i in range(10, len(p) - 46, 9):
            for s, w in ((1, lo), (-1, -hi)):
                a, b = p[i], p[min(i + 9, len(p) - 1)] + nrm[i] * w[i] * 0.72
                sh.ink(smooth([a, (a + b) / 2 + nrm[i] * w[i] * 0.12, b], n=4), 0.45, alpha=0.45)
    return poly


def fish(sh, color='#c98f4f', belly='#ecd6a2', back='#8a5a34', size=1.0, scales=True, seed=1, fin='#d9a866'):
    """Swims to the right, about 100 long, centered on its middle."""
    up = smooth(P(50, 1, 40, -9, 24, -16, 4, -18, -16, -13, -33, -6, -42, -4), n=9)
    lo = smooth(P(-42, 4, -32, 7, -14, 14, 6, 18, 26, 14, 41, 8, 50, 1), n=9)
    tail = smooth(P(-39, -4, -50, -15, -64, -22, -60, -9, -57, 0, -61, 10, -66, 21, -50, 14, -39, 4), n=8)
    dorsal = smooth(P(22, -15, 14, -27, 2, -30, -14, -26, -27, -15, -24, -8, 0, -15, 20, -14), n=8)
    anal = smooth(P(-6, 15, -14, 25, -28, 21, -30, 7, -16, 11), n=8)
    for f in (tail, dorsal, anal):
        sh.shape(f, fin, 1.0, to=mix(fin, back, 0.4), angle=0)
    for i in range(9):
        a = P(-40, -3 + i * 0.75)[0]
        b = resample(tail, 60)[11 + i * 4]
        sh.ink(smooth([a, (a + b) / 2 + [0, (i - 4) * 0.5], b], n=4), 0.55, alpha=0.65)
        b = resample(dorsal, 60)[4 + i * 3]
        sh.ink([(18 - i * 5, -13), b], 0.5, alpha=0.6)
    body = np.vstack([up, lo])
    sh.wash(body, color, to=belly, angle=90, edge=0.5)
    sh.wash(np.vstack([up, smooth(P(-42, 0, -10, -3, 26, -4, 50, 1), n=8)]), back, glaze=True, alpha=0.45, edge=0.2)
    if scales:
        for i in range(17):
            for j in range(9):
                x = 26 - i * 4.1 - (j % 2) * 2
                h = np.interp(x, [-42, -16, 6, 26], [3.5, 12.5, 16.5, 14])
                y = -h + (j + 0.5) * 2 * h / 9
                q = np.linspace(-1.25, 1.25, 7)
                sh.ink(np.column_stack([x - np.cos(q) * 2.3, y + np.sin(q) * h / 8.2]), 0.5, alpha=0.6)
    sh.ink(body, 1.15, closed=True)
    sh.ink(smooth(P(30, -13, 24, -2, 29, 12), n=6), 1.0)
    sh.shape(smooth(P(20, 3, 8, 8, 4, 15, 14, 14, 23, 8), True, 6), fin, 0.9)
    for i in range(4):
        sh.ink([(20, 5), (7 + i * 3, 12.5 + (i % 2))], 0.45, alpha=0.6)
    sh.shape(ellipse(38, -4, 3.6), '#f6edd2', 0.9)
    sh.wash(ellipse(38.6, -4, 1.7), '#2b211a', edge=0)
    sh.ink(smooth(P(50, 1.5, 46, 4, 42, 4.5), n=5), 0.9)


def snail(sh, color='#dd8f8c', light='#f3d3b6', stripe='#b5595c'):
    """A turban shell on its side, about 80 wide, sitting on y=0."""
    body = smooth(P(-34, -18, -26, -40, -2, -50, 24, -42, 38, -22, 34, -4, 16, 1, -6, 0, -22, -3), True, 9)
    sh.wash(body, light, to=color, angle=60, edge=0.6)
    lip = smooth(P(38, -22, 44, -12, 40, 0, 24, 3, 10, 1, 18, -8, 27, -18), True, 8)
    sp = spiral(-11, -22, 26, 1.5, 2.35, start=-0.5, n=150)
    sh.wash(np.vstack([resample(sp[:62], 40), resample(sp[58:104], 40)[::-1]]), stripe, glaze=True, alpha=0.30, edge=0.2)
    sh.ink(body, 1.2, closed=True)
    sh.ink(sp, 1.15, taper=(0.8, 0.3))
    for i in range(6, 120, 7):
        a, b = sp[i], sp[min(i + 63, 149)]
        sh.ink(smooth([a, (a + b) / 2 + [1.5, 1.5], b], n=4), 0.5, alpha=0.55)
    for k in range(5):
        sh.ink(smooth(P(12 + k * 5, -45 + k * 4.4, 17 + k * 5, -26 + k * 3, 14 + k * 4, -4 + k), n=6), 0.55, alpha=0.55)
    sh.shape(lip, '#f7dfc4', 1.1, to=color, angle=0)


def scallop(sh, color='#e3a58f', light='#f5dcc0'):
    """A fan shell, about 50 wide, hinge at the origin."""
    fan = [(0, 0)]
    for i in range(11):
        a = math.radians(-168 + i * 15.6)
        a2 = a + math.radians(7.8)
        fan += [(math.cos(a) * 27, math.sin(a) * 27), (math.cos(a2) * 29.5, math.sin(a2) * 29.5)]
    fan = np.vstack([[0, 0], smooth(fan[1:], n=5)])
    sh.shape(np.array([[-9, 3], [9, 3], [6, -5], [-6, -5]]), color, 0.9)
    sh.shape(fan, light, 1.1, to=color, angle=-90)
    for i in range(1, 11):
        a = math.radians(-168 + i * 15.6)
        sh.ink([(math.cos(a) * 3, math.sin(a) * 3), (math.cos(a) * 26, math.sin(a) * 26)], 0.7, taper=(1, 0.4))
    for rad in (12, 20):
        a = np.linspace(math.radians(-165), math.radians(-15), 24)
        sh.ink(np.column_stack([np.cos(a) * rad, np.sin(a) * rad]), 0.5, alpha=0.45)


def coral(sh, x, y, height=46, color='#cf5f55', seed=1, spread=1.0, thick=3.4):
    """A branching red coral growing up from (x, y)."""
    r = np.random.default_rng(seed)
    polys = []

    def grow(p, a, length, w, depth):
        steps = 5
        pts = [np.array(p)]
        for _ in range(steps):
            a += r.normal(0, 0.10)
            pts.append(pts[-1] + length / steps * np.array([math.cos(a), math.sin(a)]))
        c = smooth(pts, n=5)
        polys.append((c, np.linspace(w, w * 0.66, len(c)), depth == 0))
        if depth:
            for s in ([-1, 1] if r.random() < 0.8 else [-1, 0.1, 1]):
                grow(pts[-1], a + s * r.uniform(0.32, 0.62) * spread, length * r.uniform(0.62, 0.82), w * 0.66, depth - 1)
    grow((x, y), -math.pi / 2 + r.normal(0, 0.08), height * 0.36, thick, 3)
    for c, w, _ in polys:
        sh.ink(ribbon(c, w / 2 + 0.55), 0.8, closed=True)
    for c, w, tip in polys:
        sh.wash([ribbon(c, w / 2 + 0.3), ellipse(*c[-1], w[-1] / 2 + (0.9 if tip else 0.3), n=14), ellipse(*c[0], w[0] / 2, n=14)], color, to=mix(color, '#f0b79c', 0.5), angle=-90, edge=0.3)
    for c, w, tip in polys:
        if tip:
            sh.ink(ellipse(*c[-1], w[-1] / 2 + 0.9, n=14)[4:14], 0.7)


def anemone(sh, x, y, size=16, color='#d8705f', seed=1, rays=17):
    """A sea flower: petals around a dark eye."""
    r = np.random.default_rng(seed)
    for ring, (rad, col) in enumerate(((1.0, color), (0.62, mix(color, '#f3cdb0', 0.55)))):
        for i in range(rays - ring * 5):
            a = 2 * math.pi * i / (rays - ring * 5) + ring * 0.2
            L = size * rad * r.uniform(0.86, 1.08)
            pet = np.array([[0, 0], [L * 0.55, -size * 0.10], [L, 0], [L * 0.55, size * 0.10]])
            sh.shape(move(smooth(pet, True, 5), x, y, 1, math.degrees(a)), col, 0.65, edge=0.3)
    sh.shape(ellipse(x, y, size * 0.2), '#e9c46e', 0.8)


def crab(sh, color='#a9b59a', dark='#6f7f72'):
    """Seen from the front, about 90 wide, standing on y=0."""
    for s in (1, -1):
        with sh.at(flip=s < 0):
            for i in range(4):
                a = 16 + i * 6.5
                leg = smooth(P(a, -16 + i * 2, a + 16 - i * 1.5, -25 + i * 6, a + 20 - i * 3, 0), n=8)
                sh.shape(ribbon(leg, np.linspace(2.6, 0.5, len(leg))), color, 0.85, to=dark, angle=90)
            arm = smooth(P(20, -20, 34, -28, 36, -38), n=8)
            sh.shape(ribbon(arm, 3.2), color, 0.9)
            claw = smooth(P(33, -38, 28, -50, 34, -60, 45, -57, 47, -46, 40, -50, 44, -40, 39, -36), True, 7)
            sh.shape(claw, color, 1.0, to='#d8a183', angle=-60)
    shell = smooth(P(-30, -20, -24, -34, -9, -39, 9, -39, 24, -34, 30, -20, 18, -9, 0, -6, -18, -9), True, 9)
    sh.shape(shell, color, 1.2, to=dark, angle=90)
    for x, y, q in ((-15, -22, 1.6), (15, -22, 1.6), (-8, -31, 1.3), (8, -31, 1.3), (0, -26, 1.9), (-21, -27, 1.1), (21, -27, 1.1)):
        sh.wash(ellipse(x, y, q, n=14), '#5b6a60', alpha=0.6, edge=0)
    sh.ink(smooth(P(-22, -17, -10, -14, 0, -16, 10, -14, 22, -17), n=6), 0.6, alpha=0.6)
    for s in (-1, 1):
        sh.ink([(s * 6, -38), (s * 7, -44)], 1.3, taper=(1, 1))
        sh.shape(ellipse(s * 7, -46, 2.2), '#f2e6c6', 0.8)
        sh.wash(ellipse(s * 7, -46, 0.9), '#241b15', edge=0)


def starfish(sh, size=16, color='#d9995e'):
    star = []
    for i in range(10):
        a = math.pi * i / 5 - math.pi / 2
        q = size if i % 2 == 0 else size * 0.4
        star.append((math.cos(a) * q, math.sin(a) * q))
    star = smooth(star, True, 7)
    sh.shape(star, color, 1.0, to='#e8bd88', angle=60)
    for i in range(5):
        a = 2 * math.pi * i / 5 - math.pi / 2
        for k in range(1, 6):
            sh.wash(ellipse(math.cos(a) * size * 0.15 * k, math.sin(a) * size * 0.15 * k, 0.75, n=8), '#8d5a34', edge=0)


def octopus(sh, color='#c4705c', light='#e6b196', dark='#8d4438', seed=3):
    """All arms and patience. About 190 wide, sitting on y=0."""
    arms = [
        P(-14, -26, -40, -16, -66, -22, -84, -10, -98, -22, -90, -34, -80, -28),
        P(-10, -20, -28, -4, -52, 2, -74, -2, -86, 8, -76, 17, -66, 11),
        P(-4, -18, -10, 2, -24, 13, -42, 14, -50, 22, -40, 28, -33, 22),
        P(4, -18, 10, 2, 22, 14, 40, 15, 52, 22, 42, 29, 34, 23),
        P(10, -20, 30, -4, 54, 0, 72, -8, 88, 0, 82, 13, 70, 8),
        P(14, -26, 38, -20, 60, -32, 80, -30, 92, -46, 82, -58, 71, -50, 77, -42),
        P(-12, -32, -34, -40, -48, -60, -66, -62, -74, -76, -62, -84, -54, -74),
    ]
    for q in arms:
        c = smooth(q, n=16)
        w = np.linspace(9.2, 1.3, len(c))
        poly = ribbon(c, w)
        sh.wash(poly, color, to=dark, angle=100, edge=0.5)
        n = normals(c)
        side = -1 if q[-1][0] < 0 else 1
        for i in range(12, len(c) - 5, 5):
            p = c[i] + n[i] * w[i] * 0.55 * side
            sh.shape(ellipse(*p, max(w[i] * 0.27, 0.7), n=12), light, 0.5, edge=0.2)
        sh.ink(poly, 1.05, closed=True)
    head = smooth(P(-19, -22, -25, -44, -30, -70, -20, -96, 2, -106, 23, -96, 31, -70, 25, -44, 19, -22, 0, -15), True, 10)
    sh.wash(head, color, to=light, angle=-90, edge=0.5)
    sh.wash(smooth(P(-26, -48, -30, -72, -18, -96, -8, -98, -16, -72, -12, -46), True, 8), dark, glaze=True, alpha=0.35, soft=2)
    r = np.random.default_rng(seed)
    for _ in range(26):
        a, q = r.uniform(0, 6.28), r.uniform(0, 1) ** 0.5
        x, y = math.cos(a) * 21 * q, -72 + math.sin(a) * 26 * q
        sh.ink(ellipse(x, y, r.uniform(1.0, 2.7), n=14), 0.55, closed=True, alpha=0.6)
    sh.ink(head, 1.2, closed=True)
    for s in (-1, 1):
        sh.shape(ellipse(s * 13, -40, 6.6, 5.6), '#f3e2bd', 1.0)
        sh.wash(ellipse(s * 13, -40, 4.4, 1.5), '#2b1d16', edge=0)
        sh.ink(smooth(P(s * 5, -43, s * 13, -48, s * 21, -43), n=6), 0.9)


def bubbles(sh, x, y, n=7, rise=70, seed=1, size=3.2):
    r = np.random.default_rng(seed)
    for i in range(n):
        q = size * r.uniform(0.4, 1.2)
        bx, by = x + math.sin(i * 1.1) * 7 + r.normal(0, 2), y - rise * i / n
        sh.wash(ellipse(bx, by, q, n=20), '#f7f0dc', alpha=0.45, edge=0)
        sh.ink(ellipse(bx, by, q, n=24), 0.6, closed=True, alpha=0.75)
        a = np.linspace(3.4, 4.6, 6)
        sh.ink(np.column_stack([bx + np.cos(a) * q * 0.6, by + np.sin(a) * q * 0.6]), 0.5, alpha=0.6)
