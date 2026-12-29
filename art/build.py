"""Paints every drawn picture Compass ships into public/art/<era>/.

  python build.py [era ...]        needs numpy, scipy, pillow and pycairo

  <sky>.webp            the banner behind everything, for dawn, day, dusk and night
  <sky>-wave0..3.webp   one length of each sliding wave
  <sky>-ship.webp       the ship
  <sky>-puff.webp       one puff of her smoke, if she has funnels
  veil.webp             bare paper that covers the scene where the words stand
  <sky>-card.webp       the same at a glance, for choosing a theme or a sky
  page.webp             the paper behind the whole app
  <subject>.webp        the project pictures

The modern era is rendered, not drawn: see realistic.py.
"""

import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np

import banners as B
import pictures
from engrave import Engraving
from paint import Sheet, hexrgb

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'art')


def veil(era):
    """Paper, solid on the left, gone by the right edge. 900 by 320."""
    if era == 'tallship':
        sh = Engraving(900, B.H, 1.0, seed=2)
        sh.laid()
    else:
        sh = Sheet(900, B.H, 1.0, paper='#f3e8d0', seed=9)
        sh.rgb *= 1 + 0.012 * sh.grain[:sh.H, :sh.W, None] + 0.014 * sh.low[:sh.H, :sh.W, None]
    x = np.arange(sh.W, dtype=np.float32)[None, :]
    sh.a = np.broadcast_to(1 - B.ramp(x + 22 * sh.low[:sh.H, :sh.W], 360, 720), sh.a.shape).copy()
    return sh


def page(era):
    """The sheet the whole app is laid on, 1600 by 1000. Quiet: text sits on it."""
    from paint import P, ellipse, mix, smooth, spiral
    W, H = 1600, 1000
    if era == 'tallship':
        sh = Engraving(W, H, 1.0, paper='#e9dec4', seed=5)
        sh.laid(0.9)
        sh.age(1.2, speckle=0.6, vignette=0.35)
    elif era == 'caravel':
        sh = Sheet(W, H, 1.0, paper='#ecdcb4', seed=7)
        for (cx, cy), n in (((1230, 220), 32), ((260, 800), 32)):  # the winds of a sea chart
            for i in range(n):
                a = 2 * np.pi * i / n
                sh.ink([(cx, cy), (cx + np.cos(a) * 1900, cy + np.sin(a) * 1900)], 0.8, color=('#9a3a24', '#5a3c1c', '#2f6f66', '#5a3c1c')[i % 4], alpha=0.16, taper=(1, 1))
        sh.age(1.0, speckle=0.9, vignette=0.5, warm='#d9b678')
    elif era == 'steamship':
        from sealife import kelp
        sh = Sheet(W, H, 1.0, paper='#ece3cb', seed=9)
        r = np.random.default_rng(3)
        for _ in range(16):
            sh.wash(ellipse(r.uniform(0, W), r.uniform(0, H), r.uniform(160, 380), r.uniform(80, 200), r.uniform(0, 90)), ['#c9d3bf', '#c4d0d0', '#e3cfae', '#d9d6bd'][r.integers(4)], alpha=0.42, soft=60, flow=0.4)
        weed = Sheet(W, H, 1.0, paper=None, seed=4)
        for q, w, c in ((P(40, 1040, 10, 860, 90, 700, 34, 540, 96, 430), 74, 1), (P(150, 1040, 190, 900, 130, 780, 190, 680), 52, -1), (P(1560, 1040, 1600, 880, 1512, 720, 1574, 560, 1500, 440), 78, -1), (P(1440, 1040, 1400, 920, 1470, 810, 1420, 700), 54, 1)):
            kelp(weed, q, w, seed=int(w), curl=c, line=1.6)
        sh.paste(weed, 0, 0, alpha=0.30)
        sh.age(1.3, speckle=0.8, vignette=0.3)
    else:
        from poster import Poster, rays
        sh = Poster(W, H, 1.0, paper='#111d26', seed=8)
        sh.mid -= 9  # no worn spots under the text
        rays(sh, 1250, -60, ['#111d26', '#15242e'], 40, 2200)
    return sh


def paint(job):
    era, what = job
    folder = os.path.join(OUT, era)
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f'{what}.webp')
    if what in pictures.SUBJECTS:
        pictures.picture(era, what).save(path, 80)
    elif what == 'veil':
        veil(era).save(path, 84)
    elif what == 'page':
        page(era).save(path, 62)
    elif what.endswith('-card'):
        im = B.preview(era, what[:-5])
        k, h = 1.5, B.H * 1.5
        cx, w = (0.70 if era != 'steamship' else 0.735) * B.W * k, h * 1.5
        im.crop((round(cx - w / 2), 0, round(cx + w / 2), round(h))).resize((480, 320), 1).save(path, quality=80, method=6)
    else:
        sky, _, part = what.partition('-')
        plate, wave, ship = B.DRAWN[era]
        if not part:
            plate(sky).save(path, 80)
        elif part == 'ship':
            ship(sky).save(path, 86)
        elif part == 'puff':
            B.PUFFS[era](sky).save(path, 86)
        else:
            wave(int(part[4:]), sky).save(path, 82)
    return f'{era}/{what}', os.path.getsize(path)


def jobs(eras):
    for era in eras:
        yield era, 'page'
        if era in ('tallship', 'steamship'):
            yield era, 'veil'
        for sky in B.GRADE:
            yield era, sky
            yield era, f'{sky}-card'
            yield era, f'{sky}-ship'
            if era in B.PUFFS:
                yield era, f'{sky}-puff'
            for i in range(4):
                yield era, f'{sky}-wave{i}'
        for name in pictures.SUBJECTS:
            yield era, name


if __name__ == '__main__':
    eras = sys.argv[1:] or list(B.DRAWN)
    total = 0
    with ProcessPoolExecutor(int(os.environ.get('JOBS', '3'))) as pool:
        for name, size in pool.map(paint, jobs(eras)):
            total += size
    print(f'{len(list(jobs(eras)))} pictures, {total / 1e6:.1f} MB')
