"""Gouache and gold leaf on vellum: how the 1400s painted its books and sea charts."""

import math

import numpy as np
from scipy import ndimage as nd

from paint import P, Sheet, ellipse, hexrgb, mix, move, normals, resample, ribbon, smooth, spiral

VELLUM, LAPIS, AZURE, VERMILION, LEAF, ROSE = '#f0e2c2', '#234b85', '#7ba3c4', '#b93d24', '#6b8454', '#d6958a'
GOLD = '#d9a733'
GILT = ['#d9a733', '#d9a64c', '#f3cf78', '#f2c75f', '#f3d079', '#e3c77f', '#f0c566', '#d6a24e', '#c18a3a', '#f4cd74']
OUTLINE = (0.23, 0.13, 0.08)


class Illumination(Sheet):
    """Flat body color, an even brown line, white highlights, and gold where the drawing says gold."""

    def __init__(self, w, h, scale=2.0, paper=VELLUM, seed=1, wrap=False):
        super().__init__(w, h, scale, paper, seed, wrap)

    def wash(self, polys, color, to=None, glaze=False, edge=0.2, **k):
        if not glaze and any(np.allclose(hexrgb(color), hexrgb(g), atol=0.004) for g in GILT):
            return self.gild(polys)
        k.update(flow=0.035, bloom=0.03, grain=0.035, pool=1.2)
        k.pop('clip', None)
        if glaze:
            return super().wash(polys, color, to=to, glaze=True, edge=0, **k)
        # medieval color is clean and strong: push the storybook tints towards it
        return super().wash(polys, self.rich(color), to=None if to is None else self.rich(to), edge=edge * 0.4, **k)

    @staticmethod
    def rich(c):
        c = hexrgb(c)
        g = c.mean()
        return np.clip(g + (c - g) * 1.10, 0, 1)

    def gild(self, polys):
        polys = [polys] if np.ndim(polys[0][0]) == 0 else list(polys)
        m, box = self._mask(polys)
        if m is None:
            return self
        if self.clips:
            m = m * self.clips[-1][box]
        ys, xs = np.mgrid[box[0], box[1]].astype(np.float32) / self.s
        low, mid, gr = (n[:self.H, :self.W][box] for n in (self.low, self.mid, self.grain))
        shine = 0.5 + 0.5 * np.sin((xs * 0.8 + ys * 0.55) / 17 + 1.3 * low)
        shine = np.clip(shine ** 3 + 0.12 * mid + 0.05 * gr, 0, 1)[..., None]
        c = hexrgb('#b98422') * (1 - shine) + hexrgb('#fbe59a') * shine
        dist = nd.distance_transform_edt(m > 0.5) / self.s
        rim = np.exp(-dist / 0.8)[..., None] * 0.45  # red clay shows where the leaf wore thin
        c = c * (1 - rim) + hexrgb('#8f4a1c') * rim
        m = m[..., None]
        a0 = self.a[box][..., None]
        a1 = m + a0 * (1 - m)
        self.rgb[box] = np.where(a1 > 1e-4, (c * m + self.rgb[box] * a0 * (1 - m)) / np.maximum(a1, 1e-4), self.rgb[box])
        self.a[box] = a1[..., 0]
        return self

    def ink(self, pts, width=1.1, taper=(0.35, 0.35), color=None, alpha=0.92, closed=False, jitter=0.07):
        return super().ink(pts, width * 1.08, tuple(max(t, 0.55) for t in taper), OUTLINE if color is None else color, alpha, closed, jitter)


def nebuly(sh, cx, cy, w, rows=3, dusk=0.0):
    """The scalloped cloud band of medieval painting, white edges inside blue ones."""
    tones = ['#f7f3e6', '#c9dbea', '#8db4d8', '#5c8cc0']
    if dusk:
        tones = [mix(t, '#e79a72' if dusk < 0.8 else '#1c3468', dusk * (0.55 if dusk < 0.8 else 0.6)) for t in tones]
    for k in range(rows):
        f = 1 - k * 0.24
        ww, hh = w * f, 40 * f * (0.7 + w / 700)
        ring = resample(np.vstack([ellipse(cx, cy, ww / 2, hh / 2, n=200), ellipse(cx, cy, ww / 2, hh / 2, n=200)[:1]]), 361)[:-1]
        n = max(8, int(np.hypot(*np.diff(ring, axis=0).T).sum() / 21))
        out = ring - [cx, cy]
        out /= np.hypot(out[:, 0] / (ww / 2), out[:, 1] / (hh / 2))[:, None] * np.array([ww / 2, hh / 2])
        nrm = np.column_stack([out[:, 0] * hh, out[:, 1] * ww])
        nrm /= np.hypot(nrm[:, 0], nrm[:, 1])[:, None]
        lobe = np.abs(np.sin(np.linspace(0, math.pi * n, 360, endpoint=False))) ** 0.7
        cloud = ring + nrm * (lobe * 7.5 * (0.7 + 0.3 * f))[:, None]
        sh.wash(cloud, tones[min(rows - 1 - k + (4 - rows), 3)])
        sh.ink(cloud, 1.0, color='#2c4f86' if dusk < 0.8 else '#dfe6ee', alpha=0.85, closed=True)
        sh.ink(np.array([(cx, cy)]) + (cloud - [cx, cy]) * 0.93, 0.8, color='#fbf8ee', alpha=0.8, closed=True)


def rinceaux(sh, x0, x1, y, amp=15, color=GOLD, seed=1, alpha=1.0, step=46):
    """Gold vine scrolls, the ground pattern of the great Paris workshops."""
    r = np.random.default_rng(seed)
    n = int((x1 - x0) / step)
    xs = np.linspace(x0, x0 + n * step, n * 14)
    ph = r.uniform(0, 6)
    stem = np.column_stack([xs, y + amp * 0.42 * np.sin((xs - x0) / step * math.pi + ph)])
    gold = '#e0b54a'
    sh.ink(stem, 1.25, color=gold, alpha=alpha, taper=(1, 1))
    for i in range(n):
        j = min(i * 14 + 7, len(stem) - 1)
        side = 1 if math.sin((stem[j][0] - x0) / step * math.pi + ph) < 0 else -1
        R = amp * r.uniform(0.80, 1.0)
        c = stem[j] + [R * 0.35, side * R * 1.02]
        s = spiral(c[0], c[1], R, R * 0.12, 1.45, start=-side * math.pi / 2, n=60)
        if side < 0:
            s[:, 0] = 2 * c[0] - s[:, 0]
        sh.ink(s, 1.05, color=gold, alpha=alpha, taper=(1, 0.6))
        for k in range(4, 50, 7):  # leaves
            d = s[k] - c
            d /= max(np.hypot(*d), 1e-6)
            q = s[k] + d * 3.0
            leaf = move(smooth(P(-2.6, 0, 0, -1.6, 3.4, 0, 0, 1.6), True, 4), *q, 1, math.degrees(math.atan2(d[1], d[0])) + 24)
            sh.gild(leaf) if alpha > 0.9 else sh.wash(leaf, gold, alpha=alpha, edge=0)
        sh.gild(ellipse(*s[-1], 2.2, n=14))


def sun_face(sh, x, y, r, moon=False):
    """Sol or Luna, gilded, with straight and flaming rays."""
    if not moon:
        for i in range(24):
            a = 2 * math.pi * i / 24
            c, s = math.cos(a), math.sin(a)
            if i % 2:
                ray = np.array([[-r * 0.13, r * 0.98], [0, r * 1.62], [r * 0.13, r * 0.98]])
            else:
                t = np.linspace(0, 1, 16)
                mid = np.column_stack([np.sin(t * 6.3) * r * 0.10 * (1 - t * 0.3), r * (0.98 + t * 0.95)])
                ray = ribbon(mid, r * 0.15 * (1 - t) + 0.3)
            q = np.column_stack([x + ray[:, 0] * c - ray[:, 1] * s, y + ray[:, 0] * s + ray[:, 1] * c])
            sh.shape(q, GOLD if i % 2 == 0 else VERMILION, 0.8)
    disc = ellipse(x, y, r)
    if moon:
        outer = smooth(P(x + r * 0.62, y - r * 1.05, x - r * 0.35, y - r * 0.98, x - r, y - r * 0.1, x - r * 0.5, y + r * 0.88, x + r * 0.62, y + r * 0.98), n=12)
        inner = smooth(P(x + r * 0.62, y + r * 0.98, x + r * 0.1, y + r * 0.72, x + r * 0.02, y + r * 0.5, x + r * 0.13, y + r * 0.42, x + r * 0.02, y + r * 0.31, x + r * 0.13, y + r * 0.22, x + r * 0.05, y + r * 0.12, x + r * 0.33, y + r * 0.03, x + r * 0.05, y - r * 0.28, x + r * 0.12, y - r * 0.65, x + r * 0.62, y - r * 1.05), n=8)
        sh.shape(np.vstack([outer, inner]), GOLD, 1.1)
        sh.ink(smooth(P(x - r * 0.3, y - r * 0.14, x - r * 0.14, y - r * 0.22, x + r * 0.03, y - r * 0.14), n=5), 1.0)
        sh.ink(smooth(P(x - r * 0.28, y - r * 0.12, x - r * 0.13, y - r * 0.05, x + r * 0.02, y - r * 0.12), n=5), 0.8)
        sh.wash(ellipse(x - r * 0.1, y - r * 0.13, r * 0.055), '#3a2212')
        sh.wash(ellipse(x - r * 0.28, y + r * 0.22, r * 0.17), '#d9764a', alpha=0.5, soft=0.8)
        return
    sh.shape(disc, GOLD, 1.2)
    for s in (-1, 1):
        ex = x + s * r * 0.36
        sh.shape(smooth(P(ex - r * 0.2, y - r * 0.16, ex, y - r * 0.28, ex + r * 0.2, y - r * 0.16, ex, y - r * 0.08), True, 5), '#fbf3dd', 0.8)
        sh.wash(ellipse(ex, y - r * 0.18, r * 0.075), '#3a2212')
        sh.ink(smooth(P(ex - r * 0.24, y - r * 0.34, ex, y - r * 0.46, ex + r * 0.24, y - r * 0.36), n=5), 0.9)
        sh.wash(ellipse(x + s * r * 0.55, y + r * 0.22, r * 0.17), '#d9764a', alpha=0.55, soft=0.8)
    sh.ink(smooth(P(x - r * 0.04, y - r * 0.2, x - r * 0.02, y + r * 0.1, x - r * 0.13, y + r * 0.22, x + r * 0.1, y + r * 0.24), n=6), 0.9)
    sh.shape(smooth(P(x - r * 0.26, y + r * 0.46, x, y + r * 0.41, x + r * 0.26, y + r * 0.46, x, y + r * 0.58), True, 5), VERMILION, 0.8)


def town(sh, x, y, k=1.0, lit=False):
    """A walled harbor town on its rock."""
    with sh.at(x, y, k):
        rock = smooth(P(-128, 10, -112, -8, -88, -14, -74, -30, -44, -34, -20, -44, 26, -46, 58, -38, 82, -26, 108, -22, 132, 0, 150, 10), n=8)
        sh.shape(rock, LEAF, 1.1, to='#a9884e', angle=90)
        r = np.random.default_rng(5)
        for _ in range(11):
            bx = r.uniform(-90, 110)
            by = np.interp(bx, rock[:, 0], rock[:, 1]) + r.uniform(8, 18)
            sh.ink(smooth(P(bx - 7, by + 3, bx - 3, by - 3, bx + 2, by, bx + 6, by - 4, bx + 9, by + 3), n=5), 0.8)
        wall = np.array([[-52, -30], [-52, -58], [66, -58], [66, -30]])
        sh.shape(wall, '#ecdcb8', 1.0, to='#cbb288', angle=0)
        for i in range(12):
            cube = np.array([[-52 + i * 10, -58], [-52 + i * 10, -63], [-46.5 + i * 10, -63], [-46.5 + i * 10, -58]])
            sh.shape(cube, '#ecdcb8', 0.8)
        for by in (-51, -44, -37):
            for bx in range(-50 + (by % 2) * 5, 62, 11):
                sh.ink([(bx, by), (bx + 7, by)], 0.5, alpha=0.55)
        win = '#f4cd74' if lit else '#3a2a1c'
        for tx, w, top, roof, col in ((-52, 18, -88, 20, VERMILION), (-20, 14, -100, 26, LAPIS), (8, 24, -118, 32, VERMILION), (40, 14, -94, 22, LAPIS), (66, 18, -84, 19, VERMILION)):
            sh.shape(np.array([[tx - w / 2, -40], [tx - w / 2, top], [tx + w / 2, top], [tx + w / 2, -40]]), '#f3e6c8', 1.0, to='#c9b087', angle=0)
            sh.shape(np.array([[tx - w / 2 - 2.5, top], [tx, top - roof], [tx + w / 2 + 2.5, top]]), col, 1.0)
            for q in (0.35, 0.68):
                sh.ink([(tx - w / 2 * (1 - q) - 1, top - roof * q), (tx + w / 2 * (1 - q) + 1, top - roof * q)], 0.5, color='#f7efdc', alpha=0.7)
            sh.ink([(tx, top - roof), (tx, top - roof - 9)], 0.9)
            sh.shape(P(tx, top - roof - 9, tx + 9, top - roof - 6.5, tx, top - roof - 4), GOLD, 0.6)
            for wy in range(int(top) + 9, -62, 15):
                sh.shape(smooth(P(tx - 2, wy + 6, tx - 2, wy, tx, wy - 2.4, tx + 2, wy, tx + 2, wy + 6), True, 3), win, 0.6)
        gate = np.vstack([smooth(P(-6, -30, -6, -43, 1, -50, 8, -43, 8, -30), n=5)])
        sh.shape(gate, '#4a2d1a', 0.9)


def serpent(sh, x, y, k=1.0, color=LEAF, belly=GOLD, fin=VERMILION):
    """The beast mapmakers put where they had not been. Faces right; its loops rise out of y=0."""
    with sh.at(x, y, k):
        loops = [(-148, 26, 20, 7), (-92, 34, 34, 10), (-24, 38, 46, 13)]
        for cx, half, high, w in loops:
            t = np.linspace(0, math.pi, 60)
            c = np.column_stack([cx - np.cos(t) * half, 14 - np.sin(t) * high])
            body(sh, c, np.full(60, w), color, belly, fin)
        neck = smooth(P(28, 16, 34, -18, 52, -42, 62, -62, 58, -80, 66, -92), n=14)
        body(sh, neck, np.linspace(14, 7.5, len(neck)), color, belly, fin)
        tail = smooth(P(-190, 16, -198, -4, -212, -14, -206, -28), n=9)
        body(sh, tail, np.linspace(5, 1.5, len(tail)), color, belly, None)
        sh.shape(smooth(P(-206, -26, -220, -34, -214, -40, -204, -36, -194, -44, -196, -32), True, 5), fin, 0.9)
        head = smooth(P(56, -88, 58, -102, 72, -109, 86, -105, 102, -99, 113, -94, 109, -88, 95, -88, 106, -82, 98, -78, 82, -81, 68, -82), True, 7)
        for a, b in ((62, -106), (69, -109)):
            sh.shape(smooth(P(a, b + 6, a - 7, b - 3, a - 9, b - 13, a - 1, b - 5, a + 5, b + 2), True, 5), fin, 0.9)
        sh.shape(head, color, 1.15)
        sh.ink(smooth(P(110, -91, 96, -91, 84, -87), n=6), 1.0)
        sh.shape(ellipse(80, -98, 3.6), '#fbf3dd', 0.9)
        sh.wash(ellipse(81, -98, 1.6), '#2a180d')
        sh.ink(ellipse(106, -96, 1.0), 0.7, closed=True)
        for i in range(4):
            sh.shape(np.array([[90 + i * 5, -90.5], [92.5 + i * 5, -86], [95 + i * 5, -90.5]]), '#fbf3dd', 0.5)
        tongue = smooth(P(108, -86, 118, -84, 124, -88), n=5)
        sh.ink(tongue, 1.4, color=VERMILION)


def body(sh, c, w, color, belly, fin):
    n = normals(c)
    if n[len(c) // 2][1] > 0:
        n = -n
    if fin:
        pts = []
        m = max(5, int(np.hypot(*np.diff(c, axis=0).T).sum() / 9))
        for i in range(m + 1):
            j = min(int(i / m * (len(c) - 1)), len(c) - 1)
            pts.append(c[j] + n[j] * (w[j] + (5.5 if i % 2 else 0.5)))
        sh.shape(np.vstack([pts, c[::-1]]), fin, 0.8)
    poly = np.vstack([c + n * w[:, None], (c - n * w[:, None])[::-1]])
    sh.wash(poly, color)
    under = np.vstack([c - n * (w * 0.35)[:, None], (c - n * w[:, None])[::-1]])
    sh.wash(under, belly)
    sh.ink(c - n * (w * 0.35)[:, None], 0.8, taper=(1, 1))
    L = np.hypot(*np.diff(c, axis=0).T).sum()
    for i in range(int(L / 5.2)):
        j = min(int((i + 0.5) / (L / 5.2) * len(c)), len(c) - 1)
        for v in (0.72, 0.3, -0.05):
            p = c[j] + n[j] * w[j] * v
            t = np.array([n[j][1], -n[j][0]])
            sh.ink(smooth([p + n[j] * 1.8, p + t * 1.9, p - n[j] * 1.8], n=4), 0.6, color='#eef0d8', alpha=0.85)
        sh.ink([c[j] - n[j] * w[j] * 0.4, c[j] - n[j] * w[j] * 0.95], 0.5, alpha=0.6)
    sh.ink(poly, 1.15, closed=True)
