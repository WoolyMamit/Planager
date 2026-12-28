"""Copperplate engraving, hand tinted: how the 1700s printed its ships.

Nothing here is filled. Every tone is ruled lines that swell where it is dark,
with a second set crossing them in the deepest parts, and a thin wash of color
laid over the print afterwards, as print sellers did.
"""

import math

import numpy as np
from scipy import ndimage as nd

from paint import P, Sheet, ellipse, hexrgb, mix, normals, resample, ribbon, smooth

BLACK = (0.16, 0.12, 0.095)
LAID = '#efe5cc'


class Engraving(Sheet):
    """The same drawing commands as Sheet, printed instead of painted."""

    def __init__(self, w, h, scale=2.0, paper=LAID, seed=1, tint=0.42, period=2.7, ink=BLACK, wrap=False):
        super().__init__(w, h, scale, paper, seed, wrap)
        self.paper = hexrgb(paper or LAID)
        self.tint_strength, self.period, self.black = tint, period, hexrgb(ink)
        self.rule = [(24.0, 1.0, 0.0)]
        ys, xs = np.mgrid[0:self.H, 0:self.W].astype(np.float32)
        self.xs, self.ys = xs / self.s, ys / self.s

    def ruled(self, angle, spacing=1.0, bow=0.0):
        """Within the block, tone is ruled at this angle. bow bends the lines around a form."""
        sheet = self

        class _Rule:
            def __enter__(self_inner):
                sheet.rule.append((angle, spacing, bow))

            def __exit__(self_inner, *_):
                sheet.rule.pop()
        return _Rule()

    def lines(self, dark, phase, period_px):
        """Coverage of ink for a tone, as lines along phase = a whole number."""
        tri = np.abs((phase % 1.0) - 0.5) * 2  # 0 at the middle of a line
        thick = np.clip(dark, 0, 1) ** 0.85 * 0.94
        aa = 1.6 / max(period_px, 1)
        return np.clip((thick - tri) / aa + 0.5, 0, 1) * (dark > 0.035)

    def tone(self, box, m, dark, tint=None, angle=None, spacing=None, bow=None, phase=None, cross=True):
        """Lay a tone (0 to 1) inside a mask: ruled, crossed where it is dark, and tinted."""
        r = self.rule[-1]
        angle = r[0] if angle is None else angle
        spacing = (r[1] if spacing is None else spacing) * self.period
        bow = r[2] if bow is None else bow
        x, y = self.xs[box], self.ys[box]
        low = self.low[:self.H, :self.W][box]
        a = math.radians(angle)
        u, v = x * math.cos(a) + y * math.sin(a), -x * math.sin(a) + y * math.cos(a)
        if phase is None:
            if bow and (m > 0.3).any():
                c, w = u[m > 0.3].mean(), max(np.ptp(u[m > 0.3]) / 2, 1)
                v = v + bow * ((u - c) / w) ** 2
            phase = v / spacing + 0.10 * low
        cov = self.lines(dark, phase, spacing * self.s)
        if cross:
            a2 = math.radians(angle + 58)
            v2 = -x * math.sin(a2) + y * math.cos(a2)
            cov = np.maximum(cov, self.lines(np.clip((dark - 0.5) * 1.5, 0, 0.8), v2 / spacing + 0.1 * low, spacing * self.s))
        ground = np.broadcast_to(self.paper, m.shape + (3,))
        if tint is not None:
            t = self.tint_strength * np.clip(1 + 0.22 * low + 0.10 * self.mid[:self.H, :self.W][box], 0.4, 1.5)[..., None]
            ground = ground * (1 - t) + ground * tint * t
        c = ground * (1 - cov[..., None] * 0.93) + self.black * cov[..., None] * 0.93
        self._lay(box, m, c)
        return self

    def _lay(self, box, m, c):
        m = m[..., None]
        a0 = self.a[box][..., None]
        a1 = m + a0 * (1 - m)
        self.rgb[box] = np.where(a1 > 1e-4, (c * m + self.rgb[box] * a0 * (1 - m)) / np.maximum(a1, 1e-4), self.rgb[box])
        self.a[box] = a1[..., 0]

    def wash(self, polys, color, to=None, angle=90, span=None, glaze=False, alpha=1.0, fade=None, soft=0.0, **_):
        polys = [polys] if np.ndim(polys[0][0]) == 0 else list(polys)
        m, box = self._mask(polys, pad=3 + int(soft * self.s * 3))
        if m is None:
            return self
        if soft:
            m = nd.gaussian_filter(m, soft * self.s)
        if self.clips:
            m = m * self.clips[-1][box]
        x, y = self.xs[box], self.ys[box]
        c = np.broadcast_to(hexrgb(color), m.shape + (3,))
        if to is not None:
            a = math.radians(angle)
            g = x * math.cos(a) + y * math.sin(a)
            inside = g[m > 0.2] if (m > 0.2).any() else g
            t = np.clip((g - inside.min()) / max(np.ptp(inside), 1e-3), 0, 1)[..., None]
            c = c * (1 - t) + hexrgb(to) * t
        lum = c @ np.array([0.3, 0.55, 0.15], np.float32)
        dark = np.clip((0.90 - lum) * 1.0, 0, 0.72)
        if glaze:  # a shadow over what is already printed: a second, finer ruling
            r = self.rule[-1]
            a = math.radians(r[0] + (58 if soft == 0 else 0) + 34)
            v = -x * math.sin(a) + y * math.cos(a)
            cov = self.lines(dark * alpha * np.clip(m * 1.4, 0, 1), v / (self.period * r[1]) + 0.1 * self.low[:self.H, :self.W][box], self.period * r[1] * self.s) * (m > 0.02)
            self.rgb[box] = self.rgb[box] * (1 - cov[..., None] * 0.9) + self.black * cov[..., None] * 0.9
            return self
        tint = c / np.maximum(c.max(-1, keepdims=True), 1e-3)
        # too slight to rule: left white, or cut solid
        if (m > 0.5).any() and nd.distance_transform_edt(m > 0.5).max() / self.s < self.period * 0.95:
            solid = 0.78 if dark[m > 0.5].mean() > 0.42 else 0.0
            ground = self.paper * (1 - self.tint_strength * 1.3 + self.tint_strength * 1.3 * tint)
            self._lay(box, m * alpha, ground * (1 - solid) + self.black * solid)
            return self
        return self.tone(box, m * alpha, dark, tint)

    def ink(self, pts, width=1.1, taper=(0.35, 0.35), color=None, alpha=0.92, closed=False, jitter=0.10):
        c = hexrgb(color) if color is not None else self.black
        if c.mean() < 0.62:
            c = self.black
        return super().ink(pts, width * 0.86, taper, c, alpha, closed, jitter)

    def tinted(self, polys, color, strength=0.5, soft=6.0):
        """Color washed over the finished print, without lines."""
        polys = [polys] if np.ndim(polys[0][0]) == 0 else list(polys)
        m, box = self._mask(polys, pad=int(soft * self.s * 3) + 3)
        if m is None:
            return self
        m = nd.gaussian_filter(m, soft * self.s) * strength * np.clip(1 + 0.25 * self.low[:self.H, :self.W][box], 0.3, 1.4)
        self.rgb[box] = self.rgb[box] * (1 - m[..., None] * (1 - hexrgb(color)))
        return self

    def laid(self, amount=1.0):
        """The mould's wires show in the paper."""
        wires = 1 - 0.022 * amount * (np.sin(self.ys * 2 * math.pi / 1.9) > 0.55)
        chains = 1 - 0.045 * amount * np.exp(-((self.xs % 27) - 13.5) ** 2 / 0.35)
        self.rgb *= (wires * chains)[..., None]
        return self


# ---------- sky and water, ruled as whole fields ----------

def cumulus(sh, puffs, light=(-0.6, -0.8)):
    """Heaped clouds as a tone: white where the light falls. puffs: (x, y, r)."""
    d = np.full((sh.H, sh.W), np.nan, np.float32)
    top = np.full((sh.H, sh.W), -np.inf, np.float32)
    for x, y, r in puffs:
        dx, dy = (sh.xs - x) / r, (sh.ys - y) / (r * 0.82)
        q = dx * dx + dy * dy
        z = np.sqrt(np.clip(1 - q, 0, 1)) * r + r * 0.2
        lit = -(dx * light[0] + dy * light[1])
        t = np.clip(0.06 + 0.42 * lit + 0.18 * (1 - np.sqrt(np.clip(1 - q, 0, 1))), 0, 0.62)
        up = (q < 1) & (z > top)
        d[up], top[up] = t[up], z[up]
    return d
