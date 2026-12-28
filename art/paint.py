"""Ink and watercolor on old paper.

A small painting engine for Compass's pictures, after the storybook plates of
the 1900s to 1920s: a fine sepia line around everything, thin washes that pool
at their edges and settle into the paper, and dense organic pattern.

Shapes are lists of points in picture units. Pigment follows the usual model
for watercolor rendering: a wash of color C where the pigment is d times as
dense shows as C * (1 - (1 - C) * (d - 1)).
"""

import math

import cairo
import numpy as np
from scipy import ndimage as nd

INK = (0.235, 0.165, 0.115)


def hexrgb(c):
    if isinstance(c, str):
        c = c.lstrip('#')
        return np.array([int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)], np.float32)
    return np.asarray(c, np.float32)


def mix(a, b, t):
    return hexrgb(a) * (1 - t) + hexrgb(b) * t


# ---------- geometry ----------

def P(*xy):
    return np.asarray(xy, float).reshape(-1, 2)


def smooth(pts, closed=False, n=10):
    """A Catmull-Rom curve through the points."""
    p = np.asarray(pts, float).reshape(-1, 2)
    if closed:
        q = np.vstack([p[-1], p, p[0], p[1]])
    else:
        q = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    t = np.linspace(0, 1, n, endpoint=False)[:, None]
    out = []
    for i in range(1, len(q) - 2):
        a, b, c, d = q[i - 1], q[i], q[i + 1], q[i + 2]
        out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t ** 2 + (3 * b - a - 3 * c + d) * t ** 3))
    out = np.vstack(out)
    return out if closed else np.vstack([out, p[-1]])


def resample(pts, n):
    p = np.asarray(pts, float)
    s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
    t = np.linspace(0, s[-1], n)
    return np.column_stack([np.interp(t, s, p[:, 0]), np.interp(t, s, p[:, 1])])


def normals(p):
    d = np.gradient(p, axis=0)
    d /= np.maximum(np.hypot(d[:, 0], d[:, 1])[:, None], 1e-9)
    return np.column_stack([-d[:, 1], d[:, 0]])


def ribbon(center, left, right=None):
    """The outline of a band around a line. Widths may vary along it."""
    c = np.asarray(center, float)
    right = left if right is None else right
    nrm = normals(c)
    lo = np.broadcast_to(np.asarray(left, float), len(c))[:, None]
    hi = np.broadcast_to(np.asarray(right, float), len(c))[:, None]
    return np.vstack([c + nrm * lo, (c - nrm * hi)[::-1]])


def move(p, dx=0, dy=0, scale=1.0, rot=0.0, flip=False):
    q = np.asarray(p, float).copy()
    if flip:
        q[:, 0] *= -1
    c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))
    return q @ np.array([[c, s], [-s, c]]) * scale + [dx, dy]


def ellipse(cx, cy, rx, ry=None, rot=0, n=48):
    t = np.linspace(0, 2 * math.pi, n, endpoint=False)
    return move(np.column_stack([np.cos(t) * rx, np.sin(t) * (rx if ry is None else ry)]), cx, cy, 1, rot)


def spiral(cx, cy, r0, r1, turns, start=0.0, n=90, power=1.0):
    t = np.linspace(0, 1, n)
    r = r0 + (r1 - r0) * t ** power
    a = start + turns * 2 * math.pi * t
    return np.column_stack([cx + np.cos(a) * r, cy + np.sin(a) * r])


# ---------- the sheet ----------

class Sheet:
    """w by h picture units at `scale` pixels each. paper=None leaves it transparent."""

    wrap = False  # True for wave tiles, whose left and right edges have to meet

    def __init__(self, w, h, scale=2.0, paper='#f1e6cd', seed=1, wrap=False):
        self.w, self.h, self.s, self.wrap = w, h, scale, wrap
        self.W, self.H = round(w * scale), round(h * scale)
        self.rng = np.random.default_rng(seed)
        self.rgb = np.ones((self.H, self.W, 3), np.float32) * (hexrgb(paper) if paper is not None else hexrgb('#f1e6cd'))
        self.a = np.full((self.H, self.W), 1.0 if paper is not None else 0.0, np.float32)
        self.pad = 420  # washes read the noise from different places, never across its edge
        self.low = self._noise([(130, 1), (60, 0.55), (26, 0.3)])
        self.mid = self._noise([(14, 1), (6, 0.7), (3, 0.4)])
        self.grain = self._noise([(1.3, 1), (0.6, 0.8)])
        self.stack = [np.eye(3)]
        self.clips = []

    def _noise(self, octaves):
        H, W = self.H + self.pad, self.W + self.pad
        out = np.zeros((H, W), np.float32)
        for size, gain in octaves:
            px = max(size * self.s / 2.2, 0.6)
            k = max(1, int(px / 3))
            small = self.rng.standard_normal((H // k + 6, W // k + 6)).astype(np.float32)
            small = nd.gaussian_filter(small, px / k)
            big = nd.zoom(small, k, order=1)[:H, :W] if k > 1 else small[:H, :W]
            out += big / max(big.std(), 1e-6) * gain
        if self.wrap:
            f = min(self.pad, self.W)
            t = np.linspace(0, 1, f, dtype=np.float32)[None, :]
            out[:, :f] = out[:, :f] * t + out[:, self.W:self.W + f] * (1 - t)
        return out / out.std()

    # A small transform stack, so a creature can be drawn once and placed anywhere.
    def at(self, dx=0, dy=0, scale=1.0, rot=0.0, flip=False):
        c, s = math.cos(math.radians(rot)) * scale, math.sin(math.radians(rot)) * scale
        m = np.array([[c, -s, dx], [s, c, dy], [0, 0, 1]])
        if flip:
            m = m @ np.diag([-1, 1, 1])
        sheet = self

        class _Place:
            def __enter__(self_inner):
                sheet.stack.append(sheet.stack[-1] @ m)
                return sheet

            def __exit__(self_inner, *_):
                sheet.stack.pop()
        return _Place()

    def inside(self, *polys):
        """Everything painted in this block stays within the polygons."""
        sheet = self
        m, box = self._mask(polys)
        full = np.zeros((self.H, self.W), np.float32)
        if m is not None:
            full[box] = m
        if self.clips:
            full *= self.clips[-1]

        class _Clip:
            def __enter__(self_inner):
                sheet.clips.append(full)

            def __exit__(self_inner, *_):
                sheet.clips.pop()
        return _Clip()

    @property
    def k(self):
        """How much the current placement enlarges."""
        m = self.stack[-1]
        return math.sqrt(abs(np.linalg.det(m[:2, :2])))

    def _px(self, pts):
        m = self.stack[-1]
        p = np.asarray(pts, float).reshape(-1, 2)
        return (p @ m[:2, :2].T + m[:2, 2]) * self.s

    def _mask(self, polys, pad=3):
        """Antialiased coverage of the polygons, with the box it occupies."""
        px = [self._px(p) for p in polys]
        allp = np.vstack(px)
        x0, y0 = np.floor(allp.min(0) - pad).astype(int)
        x1, y1 = np.ceil(allp.max(0) + pad).astype(int)
        x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, self.W), min(y1, self.H)
        if x1 <= x0 or y1 <= y0:
            return None, None
        surf = cairo.ImageSurface(cairo.FORMAT_A8, int(x1 - x0), int(y1 - y0))
        ctx = cairo.Context(surf)
        ctx.set_fill_rule(cairo.FILL_RULE_WINDING)
        for p in px:
            ctx.move_to(*(p[0] - (x0, y0)))
            for q in p[1:]:
                ctx.line_to(*(q - (x0, y0)))
            ctx.close_path()
            ctx.fill()
        surf.flush()
        m = np.ndarray((y1 - y0, surf.get_stride()), np.uint8, surf.get_data())[:, :x1 - x0].astype(np.float32) / 255
        return m, (slice(y0, y1), slice(x0, x1))

    # ---------- pigment ----------

    def wash(self, polys, color, to=None, angle=90, span=None, edge=0.55, pool=2.4, flow=0.16, bloom=0.10, grain=0.05,
             glaze=False, alpha=1.0, fade=None, soft=0.0):
        """One area of color.

        to/angle/span: it runs into a second color. edge and pool: how much the
        pigment gathers at the rim, and over what width. glaze: transparent over
        what is there. fade: (x0, y0, x1, y1) dries out along that line. soft: a wet edge.
        """
        polys = [polys] if np.ndim(polys[0][0]) == 0 else list(polys)
        m, box = self._mask(polys, pad=3 + int(soft * self.s * 3))
        if m is None:
            return self
        if soft:
            m = nd.gaussian_filter(m, soft * self.s)
        if self.clips:
            m = m * self.clips[-1][box]
        ys, xs = np.mgrid[box[0], box[1]].astype(np.float32)
        r0, r1 = self.rng.integers(0, self.pad, 2)
        if self.wrap:
            r0 = r1 = 0
        low = self.low[box[0].start + r0:box[0].stop + r0, box[1].start + r1:box[1].stop + r1]
        mid = self.mid[box[0].start + r1:box[0].stop + r1, box[1].start + r0:box[1].stop + r0]
        gr = self.grain[box]
        c = np.broadcast_to(hexrgb(color), m.shape + (3,)).copy()
        if to is not None:
            a = math.radians(angle)
            g = (xs * math.cos(a) + ys * math.sin(a))
            inside = g[m > 0.2] if (m > 0.2).any() else g
            lo, hi = (inside.min(), inside.max()) if span is None else (span[0] * self.s, span[1] * self.s)
            t = np.clip((g - lo) / max(hi - lo, 1) + 0.07 * low, 0, 1)[..., None]
            c = c * (1 - t) + hexrgb(to) * t
        d = 1 + flow * low + bloom * mid + grain * gr
        if edge and not soft:
            dist = nd.distance_transform_edt(m > 0.5) / self.s
            d = d + edge * np.exp(-dist / (pool * min(1.0, max(0.35, self.k)))) - edge * 0.12
        c = np.clip(c * (1 - (1 - c) * (d[..., None] - 1)), 0, 1)
        if fade is not None:
            p = self._px([fade[:2], fade[2:]])
            v = p[1] - p[0]
            t = ((xs - p[0][0]) * v[0] + (ys - p[0][1]) * v[1]) / (v @ v)
            m = m * np.clip(1 - t + 0.10 * low * (t > 0) * (t < 1), 0, 1)
        m = (m * alpha)[..., None]
        old = self.rgb[box]
        if glaze:
            self.rgb[box] = old * (1 - m + m * c)
            self.a[box] = np.maximum(self.a[box], m[..., 0] * (1 - c.mean(-1)) * 1.6)
        else:
            a0 = self.a[box][..., None]
            a1 = m + a0 * (1 - m)
            self.rgb[box] = np.where(a1 > 1e-4, (c * m + old * a0 * (1 - m)) / np.maximum(a1, 1e-4), old)
            self.a[box] = a1[..., 0]
        return self

    def lift(self, polys, strength=0.6, soft=0.8, color='#fbf5e3'):
        """Pigment lifted back off, for highlights."""
        polys = [polys] if np.ndim(polys[0][0]) == 0 else list(polys)
        m, box = self._mask(polys, pad=int(4 * self.s + 3.6 * soft * self.s))
        if m is None:
            return self
        m = nd.gaussian_filter(m, soft * self.s) * strength * np.clip(1 + 0.25 * self.mid[:self.H, :self.W][box], 0, 1.4)
        m = np.clip(m, 0, 1)[..., None]
        self.rgb[box] = self.rgb[box] * (1 - m) + hexrgb(color) * m
        return self

    # ---------- ink ----------

    def ink(self, pts, width=1.1, taper=(0.35, 0.35), color=INK, alpha=0.92, closed=False, jitter=0.16):
        """A pen line that swells and thins. taper: width at each end, as a share of the full one."""
        color = INK if color is None else color
        p = np.asarray(pts, float).reshape(-1, 2)
        if closed:
            p = np.vstack([p, p[:1]])
        if len(p) < 2:
            return self
        length = np.hypot(*np.diff(p, axis=0).T).sum()
        n = int(np.clip(length * self.k * self.s / 3.5, 6, 900))
        p = resample(p, n)
        t = np.linspace(0, 1, n)
        if closed:
            w = np.ones(n)
        else:
            body = np.minimum(1, np.sin(np.pi * np.clip(t, 0, 1)) ** 0.55 * 1.05)
            w = body + (1 - body) * (taper[0] * (1 - t) + taper[1] * t)
        knots = self.rng.standard_normal(max(4, n // 9))
        w = w * (1 + jitter * np.interp(t, np.linspace(0, 1, len(knots)), knots))
        half = np.maximum(w, 0.12) * width / 2 / max(self.k, 1e-6)
        m, box = self._mask([ribbon(p, half)])
        if m is None:
            return self
        if self.clips:
            m = m * self.clips[-1][box]
        m = m * alpha * np.clip(0.94 + 0.10 * self.grain[:self.H, :self.W][box], 0.5, 1)
        m = m[..., None]
        a0 = self.a[box][..., None]
        a1 = m + a0 * (1 - m)
        self.rgb[box] = np.where(a1 > 1e-4, (hexrgb(color) * m + self.rgb[box] * a0 * (1 - m)) / np.maximum(a1, 1e-4), self.rgb[box])
        self.a[box] = a1[..., 0]
        return self

    def shape(self, pts, color, width=1.1, line=INK, **k):
        """A wash and the line around it."""
        self.wash(pts, color, **k)
        if width:
            self.ink(pts, width, closed=True, color=line)
        return self

    def paste(self, other, x, y, scale=1.0, flip=False, alpha=1.0):
        """Another sheet laid on this one, its top left corner at (x, y)."""
        from PIL import Image
        k = scale * self.s / other.s
        im = np.clip(np.dstack([other.rgb * other.a[..., None], other.a]), 0, 1)
        if flip:
            im = im[:, ::-1]
        w, h = max(1, round(other.W * k)), max(1, round(other.H * k))
        ch = [np.asarray(Image.fromarray(im[..., i]).resize((w, h), Image.LANCZOS)) for i in range(4)]
        px, py = round(x * self.s), round(y * self.s)
        x0, y0, x1, y1 = max(px, 0), max(py, 0), min(px + w, self.W), min(py + h, self.H)
        if x1 <= x0 or y1 <= y0:
            return self
        part = np.stack(ch, -1)[y0 - py:y1 - py, x0 - px:x1 - px] * alpha
        a1 = np.clip(part[..., 3:], 0, 1)
        box = (slice(y0, y1), slice(x0, x1))
        a0 = self.a[box][..., None]
        out = a1 + a0 * (1 - a1)
        self.rgb[box] = np.where(out > 1e-4, (part[..., :3] + self.rgb[box] * a0 * (1 - a1)) / np.maximum(out, 1e-4), self.rgb[box])
        self.a[box] = out[..., 0]
        return self

    # ---------- finishing ----------

    def age(self, amount=1.0, warm='#e9d3a2', speckle=1.0, vignette=0.0):
        """Old paper: fiber, a few specks, and darker towards the edges."""
        low, mid, grain = (n[:self.H, :self.W] for n in (self.low, self.mid, self.grain))
        fiber = 1 + 0.018 * amount * grain + 0.012 * amount * mid
        self.rgb *= fiber[..., None]
        blot = np.clip(low * 0.5 + mid * 0.15 - 0.55, 0, 1) * 0.10 * amount
        self.rgb = self.rgb * (1 - blot[..., None]) + self.rgb * hexrgb(warm) * blot[..., None]
        for _ in range(int(self.w * self.h / 2600 * speckle)):
            x, y = self.rng.uniform(0, self.w), self.rng.uniform(0, self.h)
            self.ink(ellipse(x, y, self.rng.uniform(0.15, 0.5), n=8), 0.5, closed=True, alpha=0.25, color='#6b4a2a') if self.a[int(y * self.s) % self.H, int(x * self.s) % self.W] > 0.9 else None
        if vignette:
            ys, xs = np.mgrid[0:self.H, 0:self.W].astype(np.float32)
            r = np.maximum(np.abs(xs / self.W - 0.5), np.abs(ys / self.H - 0.5)) * 2
            v = np.clip((r - 0.72) / 0.28 + 0.12 * low, 0, 1) ** 2 * vignette
            self.rgb = self.rgb * (1 - v[..., None]) + self.rgb * hexrgb(warm) * v[..., None]
        self.rgb = np.clip(self.rgb, 0, 1)
        return self

    def save(self, path, quality=82, size=None):
        from PIL import Image
        rgb = (np.clip(self.rgb, 0, 1) * 255 + 0.5).astype(np.uint8)
        if self.a.min() > 0.995:
            im = Image.fromarray(rgb)
        else:
            im = Image.fromarray(np.dstack([rgb, (np.clip(self.a, 0, 1) * 255 + 0.5).astype(np.uint8)]))
        if size:
            im = im.resize(size, Image.LANCZOS)
        im.save(path, **({'quality': quality, 'method': 6} if str(path).endswith('.webp') else {}))
        return im
