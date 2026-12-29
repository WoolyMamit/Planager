"""Cold War poster: how the 1950s told you to keep watch.

Four flat inks on cheap paper. No outlines: a form is a light side and a dark
side with a hard edge between, everything leans, and rays do the shouting. The
inks print a little out of register, over a coarse dot screen.
"""

import math

import numpy as np
from scipy import ndimage as nd

from paint import P, Sheet, ellipse, hexrgb, mix, resample, ribbon, smooth

NAVY, RED, CREAM, TEAL, MUSTARD = '#16252f', '#c23321', '#efdfbb', '#2f6769', '#dfa23a'
W, H = 1440, 320
WAVES = [(300, 4, 92), (380, 6.5, 70), (480, 9, 48), (620, 11, 16)]


class Poster(Sheet):
    def __init__(self, w, h, scale=1.5, paper=CREAM, seed=1, wrap=False):
        super().__init__(w, h, scale, paper, seed, wrap)

    def flat(self, polys, color, alpha=1.0, worn=0.05):
        """One solid ink, slightly starved where the roller skipped."""
        polys = [polys] if np.ndim(polys[0][0]) == 0 else list(polys)
        m, box = self._mask(polys)
        if m is None:
            return self
        if self.clips:
            m = m * self.clips[-1][box]
        g, mid, low = (n[:self.H, :self.W][box] for n in (self.grain, self.mid, self.low))
        skip = np.clip((g * 0.6 + mid * 0.8 + low * 0.5 - 2.1) * 0.5, 0, 0.5)
        c = hexrgb(color) * (1 + worn * 0.35 * g[..., None] + worn * 0.4 * mid[..., None])
        c = c * (1 - skip[..., None]) + hexrgb(CREAM) * skip[..., None]
        self._lay(box, m * alpha, c)
        return self

    INKS = [NAVY, RED, '#8f2418', CREAM, TEAL, '#a9c4bd', MUSTARD, '#7d9a92', '#1f4a50']

    def nearest(self, color):
        c = hexrgb(color)
        d = [((c - hexrgb(i)) * np.array([1.0, 1.1, 0.8])) for i in self.INKS]
        return self.INKS[int(np.argmin([(v @ v) + 0.6 * (np.ptp(c) - np.ptp(hexrgb(i))) ** 2 for v, i in zip(d, self.INKS)]))]

    def wash(self, polys, color, to=None, glaze=False, alpha=1.0, soft=0.0, angle=90, **_):
        """The other media's drawing, in this one's inks: a flat, and its shadow side as dots."""
        if glaze or soft:
            return self
        polys = [polys] if np.ndim(polys[0][0]) == 0 else list(polys)
        self.flat(polys, self.nearest(color), 1.0 if alpha > 0.4 else 0.0)
        if to is not None and self.nearest(to) != self.nearest(color) and alpha > 0.4:
            q = np.vstack([np.asarray(p, float) for p in polys])
            lo, hi = q.min(0), q.max(0)
            a = math.radians(angle)
            mid, half = (lo + hi) / 2, (hi - lo) / 2 * [math.cos(a), math.sin(a)]
            self.dots(polys, self.nearest(to), mid + half, mid - half * 0.35, 3.4)
        return self

    def ink(self, pts, width=1.1, taper=(1, 1), color=None, alpha=0.92, closed=False, jitter=0.0):
        if closed or width < 0.95:
            return self  # a poster has no outlines
        return Sheet.ink(self, pts, width * 1.25, (1, 1), NAVY if color is None or hexrgb(color).mean() < 0.4 else color, 1.0, False, 0.0)

    def _lay(self, box, m, c):
        m = m[..., None]
        a0 = self.a[box][..., None]
        a1 = m + a0 * (1 - m)
        self.rgb[box] = np.where(a1 > 1e-4, (c * m + self.rgb[box] * a0 * (1 - m)) / np.maximum(a1, 1e-4), self.rgb[box])
        self.a[box] = a1[..., 0]

    def dots(self, polys, color, frm, to, size=4.2, power=1.0):
        """A dot screen inside the shape, from full at `frm` to nothing at `to` (points)."""
        polys = [polys] if np.ndim(polys[0][0]) == 0 else list(polys)
        m, box = self._mask(polys)
        if m is None:
            return self
        if self.clips:
            m = m * self.clips[-1][box]
        ys, xs = np.mgrid[box[0], box[1]].astype(np.float32) / self.s
        a, b = self._px([frm, to]) / self.s
        v = b - a
        t = np.clip(((xs - a[0]) * v[0] + (ys - a[1]) * v[1]) / (v @ v), 0, 1) ** power
        c, s = math.cos(math.radians(22)), math.sin(math.radians(22))
        u, w = (xs * c + ys * s) / size, (-xs * s + ys * c) / size
        d = np.hypot(u - np.round(u), w - np.round(w))
        rad = 0.74 * np.sqrt(1 - t)
        cov = np.clip((rad - d) * size * self.s / 1.3 + 0.5, 0, 1) * (t < 0.999)
        self._lay(box, m * cov, np.broadcast_to(hexrgb(color), m.shape + (3,)))
        return self


def rays(sh, x, y, colors, n=26, R=1700, clip=None, turn=0.0):
    for i in range(n):
        a0, a1 = 2 * math.pi * (i + turn) / n, 2 * math.pi * (i + 1 + turn) / n
        sh.flat(np.array([[x, y], [x + math.cos(a0) * R, y + math.sin(a0) * R], [x + math.cos(a1) * R, y + math.sin(a1) * R]]), colors[i % len(colors)])


def star(x, y, r, turn=-90, k=0.40):
    return np.array([(x + math.cos(math.radians(turn + i * 36)) * r * (1 if i % 2 == 0 else k), y + math.sin(math.radians(turn + i * 36)) * r * (1 if i % 2 == 0 else k)) for i in range(10)])


INKS = {  # two ray inks, the disc, the far shore, searchlights
    'dawn': (['#e7b35c', '#efdfbb'], '#c23321', '#8a5a48', None),
    'day': (['#efdfbb', '#a9c4bd'], '#c23321', '#2f6769', None),
    'dusk': (['#c23321', '#95241a'], '#e7b35c', '#3b1a1c', None),
    'night': (['#16252f', '#1f3a45'], '#efdfbb', '#0e1a22', CREAM),
}
CX, CY = 1052, 84  # the scanner, where everything points


def poster_plate(sky):
    ink, disc, shore, beam = INKS[sky]
    sh = Poster(W, H, 1.5, paper=ink[0], seed=6)
    horizon = H - 98
    rays(sh, CX, CY, ink, 30, turn=0.35)
    # the scope: rings, cross hairs, the swept quarter
    for i, r in enumerate((232, 174, 116, 58)):
        sh.flat(ellipse(CX, CY, r, n=160), disc if sky != 'dusk' else MUSTARD, alpha=0.0 if i else (0.92 if sky in ('day', 'dawn') else 0.9 if sky == 'dusk' else 0.0))
    ring = {'night': TEAL, 'dusk': '#c23321'}.get(sky, CREAM)
    if sky == 'night':
        sh.flat(ellipse(CX, CY, 232, n=160), '#1d4a4f')
        sh.dots(ellipse(CX, CY, 232, n=160), '#2f7f78', (CX, CY), (CX + 236, CY - 40), 5)
        ring = '#7fc0a8'
    for r in (232, 174, 116, 58):
        q = ellipse(CX, CY, r, n=180)
        sh.flat(ribbon(np.vstack([q, q[:1]]), 1.5), ring)
    for a in range(0, 360, 30):
        c, s = math.cos(math.radians(a)), math.sin(math.radians(a))
        sh.flat(ribbon(resample([(CX + c * 214, CY + s * 214), (CX + c * 232, CY + s * 232)], 3), 1.7), ring)
    # contacts on the scope
    for x, y, r in ((890, 60, 5), (1220, 30, 6), (940, 176, 4)):
        sh.flat(ellipse(x, y, r, n=20), CREAM if sky in ('dusk', 'night') else NAVY)
        q = ellipse(x, y, r * 2.1, n=40)
        sh.flat(ribbon(np.vstack([q, q[:1]]), 0.9), CREAM if sky in ('dusk', 'night') else NAVY)
    if beam:
        for x0, a, w in ((1360, -112, 6.0), (1392, -78, 5.0), (700, -64, 5.5)):
            c0, c1 = math.radians(a - w), math.radians(a + w)
            poly = np.array([[x0, horizon], [x0 + math.cos(c0) * 420, horizon + math.sin(c0) * 420], [x0 + math.cos(c1) * 420, horizon + math.sin(c1) * 420]])
            sh.dots(poly, beam, (x0, horizon), (x0 + math.cos(math.radians(a)) * 380, horizon + math.sin(math.radians(a)) * 380), 4.4, 0.7)
        r = np.random.default_rng(3)
        for _ in range(34):
            x, y = r.uniform(600, W), r.uniform(8, horizon - 40)
            if math.hypot(x - CX, y - CY) > 246:
                sh.flat(star(x, y, r.choice([2.6, 4.2])), CREAM)
    # patrol planes, wing to wing, on the side the words never reach
    for x, y in ((1326, 58), (1364, 40), (1364, 80), (1402, 22), (1402, 98)):
        col = CREAM if sky in ('dusk', 'night') else NAVY
        with sh.at(x, y, 0.50, -9):
            sh.flat(P(34, 0, 12, -4, 4, -26, -6, -26, 0, -4, -18, -3, -24, -11, -30, -11, -27, 0, -30, 11, -24, 11, -18, 3, 0, 4, -6, 26, 4, 26, 12, 4), col)
            sh.flat(P(-34, -1.2, -120, -0.4, -120, 0.4, -34, 1.2), col, alpha=0.7)
    # the shore: works, masts and a second scanner
    hill = np.array([[W + 10, horizon + 6], [W + 10, horizon - 62], [1418, horizon - 66], [1384, horizon - 48], [1352, horizon - 44], [1318, horizon - 22], [1270, horizon - 14], [1216, horizon + 6]])
    sh.flat(hill, shore)
    for x, top in ((1352, -84), (1424, -104)):
        for s in (-1, 1):
            sh.flat(ribbon(resample([(x + s * 9, horizon - 44), (x, horizon + top)], 3), 1.3), shore)
        for k in range(4):
            y = horizon - 52 + k * (top + 52) / 4.6
            sh.flat(ribbon(resample([(x - 8 + k * 1.8, y), (x + 8 - k * 1.8, y)], 3), 1.0), shore)
        sh.flat(np.vstack([ellipse(x, horizon + top - 3, 15, 15, 0, 40)[2:19], ellipse(x, horizon + top - 3, 15, 7, 0, 40)[2:19][::-1]]), shore)
    sh.flat(np.array([[-10, horizon], [W + 10, horizon], [W + 10, H + 10], [-10, H + 10]]), NAVY if sky != 'night' else '#0e1a22')
    # ships in line astern
    for x, k in ((640, 0.24), (742, 0.18)):
        with sh.at(x, horizon + 2, k):
            sh.flat([P(-150, -30, -140, 4, 120, 4, 160, -44), P(-70, -28, -70, -66, 40, -66, 40, -28), P(-20, -64, -20, -100, 24, -100, 24, -64), P(-60, -60, -60, -96, -42, -96, -42, -60), P(0, -98, 3, -150, 7, -98)], shore if sky != 'dusk' else '#3b1a1c')
    return sh


def poster_wave(i, sky):
    L, A, base = WAVES[i]
    tall = base + A * 2 + 16
    sh = Poster(L, tall, 1.5, paper=None, seed=50 + i, wrap=True)
    k = 2 * math.pi / L
    y0 = A + 13
    xs = np.linspace(-L, 2 * L, 500)
    dark = {'dawn': [TEAL, '#28595d', '#1f4a50', NAVY], 'day': ['#4f8783', TEAL, '#235457', NAVY], 'dusk': ['#6b2a26', '#4c2023', '#331b20', '#1a1518'], 'night': ['#1f3f49', '#1a3540', '#152b36', '#0e1a22']}[sky][i]
    light = {'dawn': '#e7b35c', 'day': CREAM, 'dusk': '#d9512f', 'night': '#5fa394'}[sky]
    crest = lambda x: y0 - A * np.sin(k * x)
    sh.flat(np.vstack([np.column_stack([xs, crest(xs)]), [[2 * L, tall + 8], [-L, tall + 8]]]), dark)
    n = [6, 6, 6, 6][i]
    for c in range(-n, 2 * n):  # cut-paper crests: a lit blade and its shadow
        x = (c + 0.5) * L / n
        w, h = L / n * 0.62, [6, 8, 11, 13][i] * (1.0 if c % 2 == 0 else 0.72)
        y, y1, y2 = (float(crest(np.array(v))) for v in (x, x - w * 0.62, x + w * 0.9))
        blade = np.vstack([smooth([(x - w * 0.62, y1 + 1), (x - w * 0.2, y - h * 0.45), (x + w * 0.10, y - h)], n=7), smooth([(x + w * 0.10, y - h), (x + w * 0.22, y - h * 0.15), (x + w * 0.9, y2 + 1)], n=7), smooth([(x + w * 0.9, y2 + 1), (x + w * 0.2, y + h * 0.35), (x - w * 0.62, y1 + 1)], n=7)])
        sh.flat(blade, dark)
        lit = np.vstack([smooth([(x - w * 0.62, y1 + 1), (x - w * 0.2, y - h * 0.45), (x + w * 0.10, y - h)], n=7), smooth([(x + w * 0.10, y - h), (x - w * 0.02, y - h * 0.05), (x - w * 0.62, y1 + 1)], n=7)])
        sh.flat(lit, light)
        d = 13 + (c % 3) * 9 + i * 2
        q = np.linspace(0, 1, 14)
        sl = np.column_stack([x - w * 0.5 + q * w * 1.05, crest(x - w * 0.5 + q * w * 1.05) * 0.5 + y0 * 0.5 + d])
        sh.flat(ribbon(sl, np.sin(q * math.pi) * (1.0 + i * 0.25) + 0.05), light, alpha=0.75)
    return sh


def poster_ship(sky):
    """Seen from low off her bow, so she towers."""
    sh = Poster(430, 250, 2, paper=None, seed=4)
    hot = sky in ('dusk', 'dawn')
    lit, mid, dark = (CREAM, '#7d9a92', NAVY) if not hot else ('#f3dfb4', '#8f8a78', NAVY)
    if sky == 'night':
        lit, mid = '#cfd6c0', '#4f7470'
    red = RED
    with sh.at(215, 224, 1.0):
        F = sh.flat
        # after mast and funnel
        F(P(-96, -52, -92, -128, -88, -128, -84, -52), dark)
        F(P(-122, -60, -90, -122, -87, -120, -116, -58), dark)
        F(P(-58, -66, -62, -132, -30, -138, -22, -66), red)
        F(P(-58, -66, -62, -132, -48, -134.6, -44, -66), '#8f2418')
        F(P(-62.6, -132, -63.6, -146, -30.4, -152.5, -29, -138), dark)
        F(P(-60.5, -112, -61.6, -122, -28, -127, -26.6, -117), lit)
        # upper works, each block lit from the bow
        F(P(-70, -44, -70, -78, 26, -90, 26, -44), mid)
        F(P(26, -44, 26, -90, 78, -82, 82, -50), lit)
        F(P(-6, -84, -6, -116, 32, -124, 32, -86), mid)
        F(P(32, -86, 32, -124, 68, -116, 70, -82), lit)
        F(P(4, -120, 4, -142, 33, -149, 33, -122), dark)
        F(P(33, -122, 33, -149, 60, -143, 61, -116), mid)
        F(P(-1, -141, -1, -147, 33, -155, 66, -147, 66, -141, 33, -149), lit)
        for i in range(5):  # bridge windows
            F(P(36.5 + i * 4.9, -128 + i * 1.0, 36.5 + i * 4.9, -139.5 + i * 1.0, 39.8 + i * 4.9, -139 + i * 1.0, 39.8 + i * 4.9, -127.4 + i * 1.0), MUSTARD if sky in ('night', 'dusk') else NAVY)
        for i in range(4):
            F(ellipse(-56 + i * 21, -61 - i * 2.6, 3.4, n=20), MUSTARD if sky in ('night', 'dusk') else NAVY)
            F(ellipse(38 + i * 10.5, -66 + i * 1.6, 3.1, n=20), NAVY)
        # the scanner
        for a, b in (((18, -150), (30, -196)), ((48, -150), (36, -196))):
            F(ribbon(resample([a, b], 3), 1.9), dark)
        for y in (-160, -171, -182):
            t = (y + 150) / -46
            F(ribbon(resample([(18 + 12 * t, y), (48 - 12 * t, y - 1)], 3), 1.2), dark)
            F(ribbon(resample([(18 + 12 * t, y), (48 - 12 * (t + 0.24), y - 11)], 3), 0.9), dark)
        dish = np.vstack([smooth(P(-4, -219, 8, -201, 32, -194, 58, -200, 72, -216), n=9), smooth(P(72, -216, 54, -209, 33, -206, 12, -210, -4, -219), n=9)])
        F(dish, red)
        F(np.vstack([smooth(P(34, -194.3, 58, -200, 72, -216), n=9), smooth(P(72, -216, 54, -209, 34, -206), n=9)]), '#8f2418')
        F(ribbon(resample([(33, -205), (34, -222)], 3), 1.2), dark)
        F(ellipse(34, -223, 3.2, n=18), MUSTARD)
        # hull: a dark flank, a lit bow, a red foot
        F(P(-176, -40, -166, 26, 120, 30, 132, -60, 104, -58, 0, -50), dark)
        F(P(132, -60, 120, 30, 150, 30, 160, 0, 176, -48, 190, -92, 160, -70), mid)
        F(P(118, 30, 126, -20, 131, -61, 160, -71, 190, -93, 176, -50, 163, -8, 152, 30), lit)
        F(P(-172, -12, -166, 26, 121, 30, 125, -8), '#0e1a22')
        F(P(120, 30, 125, -9, 164, -10, 153, 30), red)
        F(P(-168, 2, -166, 26, 121, 30, 123, 6), '#8f2418')
        F(P(-176, -40, -175.4, -34, 0, -43, 104, -51, 131, -54, 132, -60, 104, -58, 0, -50), lit)
        for turn, r, col in ((45, 8, '#8f2418'), (0, 13.5, red)):  # a compass star
            F(np.array([(148 + math.cos(math.radians(turn - 84 + i * 45)) * r * (1 if i % 2 == 0 else 0.30), -38 + math.sin(math.radians(turn - 84 + i * 45)) * r * (1 if i % 2 == 0 else 0.30)) for i in range(8)]), col)
        for i in range(8):
            F(ellipse(-146 + i * 31, -25 - i * 1.1, 2.7, n=18), MUSTARD if sky in ('night', 'dusk') else lit)
        # bow rail and jack
        F(ribbon(resample([(120, -62), (186, -101)], 4), 0.9), dark)
        for t in np.linspace(0, 1, 6):
            x, y = 120 + 66 * t, -62 - 39 * t
            F(ribbon(resample([(x, y), (x + 1, y + 9)], 3), 0.7), dark)
        F(ribbon(resample([(-172, -40), (-176, -70)], 3), 1.2), dark)
        F(P(-176, -70, -176, -56, -200, -52, -194, -60, -204, -68), red)
        # white water at the forefoot
        F(np.vstack([smooth(P(104, 26, 118, 6, 134, -2, 128, 8, 146, -8, 146, 4, 168, -10, 162, 6, 184, 2, 172, 14, 200, 18, 206, 26), n=5)]), CREAM if sky != 'night' else '#a9c4b4')
    return sh


def poster_puff(sky):
    """Smoke cut from paper: a dark round heap with one lit side. 64 across."""
    sh = Poster(64, 64, 2, paper=None, seed=5)
    body, lit = {'dawn': (NAVY, '#7d9a92'), 'day': (NAVY, '#7d9a92'), 'dusk': (NAVY, '#8f8a78'), 'night': ('#7d9a92', '#cfd6c0')}[sky]
    heap = ((22, 38, 15), (42, 39, 14), (33, 24, 16))
    for x, y, r in heap:
        sh.flat(ellipse(x, y, r, n=40), body)
    for x, y, r in heap[::2]:  # the light comes from the scanner, ahead of her
        a = np.linspace(-1.75, 0.35, 16)
        outer = np.column_stack([x + np.cos(a) * (r - 1.6), y + np.sin(a) * (r - 1.6)])
        inner = np.column_stack([x - 2.6 + np.cos(a) * (r - 3.4), y + 2.4 + np.sin(a) * (r - 3.4)])
        sh.flat(np.vstack([outer, inner[::-1]]), lit)
    return sh
