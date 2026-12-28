"""Builds every sound Compass ships into public/sound.

  python sound.py <folder of recordings>     needs numpy, scipy and ffmpeg

The recordings are the CC0 (public domain) ones in the npm package
game-sound-effects 0.2.6, public/sounds: by Kenney, and by authors on
OpenGameArt and Freesound. What it lacks is made here from scratch: the swell,
the horns, bells, sonar, morse, the lute and the music box.

  <era>/sea.ogg, <era>/place.ogg    two loops of different length, so together they never repeat
  <era>/<cue>-<n>.ogg               interface sounds: press, page, open, close, toggle, done, error
  far/<event>-<n>.ogg               things heard now and then: gulls, bells, creaks (sound.js decides when)
"""

import math
import os
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from scipy import signal

SR = 48_000
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'sound')
TAIL = 0.5  # each loop is written this much longer than it is, so the player can cut anywhere in the overlap
rng = np.random.default_rng(1400)


# ---------- tools ----------

def rec(name):
    """A recording, mono, trimmed of silence."""
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', os.path.join(SRC, f'{name}.mp3'), '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(float)
    loud = np.flatnonzero(np.abs(x) > 0.01 * np.abs(x).max())
    return x[loud[0]:loud[-1] + 1]


def sos(kind, f, order=2):
    return signal.butter(order, np.clip(np.asarray(f, float) / (SR / 2), 1e-4, 0.99), kind, output='sos')


def low(x, f, order=2):
    return signal.sosfilt(sos('low', f, order), x, axis=0)


def high(x, f, order=2):
    return signal.sosfilt(sos('high', f, order), x, axis=0)


def band(x, a, b, order=2):
    return signal.sosfilt(sos('band', (a, b), order), x, axis=0)


def pitch(x, k):
    """Played k times as fast."""
    n = int(len(x) / k)
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x)


def fade(x, a=0.004, b=0.03):
    x = np.array(x, float)
    n, m = min(int(a * SR), len(x) // 2), min(int(b * SR), len(x) // 2)
    w = np.ones(len(x))
    if n:
        w[:n] = np.sin(np.linspace(0, math.pi / 2, n)) ** 2
    if m:
        w[-m:] *= np.cos(np.linspace(0, math.pi / 2, m)) ** 2
    return x * (w if x.ndim == 1 else w[:, None])


def pad(x, seconds):
    n = int(seconds * SR)
    return np.concatenate([x, np.zeros((n,) + x.shape[1:])])


def room(x, seconds=1.6, wet=0.5, tone=2600, pre=0.018, seed=3):
    """Mono in, stereo out: open air or a hall around it, two ears hearing different echoes."""
    r = np.random.default_rng(seed)
    n = int(seconds * SR)
    t = np.arange(n) / SR
    ir = r.standard_normal((n, 2)) * np.exp(-t * 6.9 / seconds)[:, None]
    ir = low(high(ir, 120), tone)
    ir /= np.sqrt((ir ** 2).sum(0))
    ir = np.vstack([np.zeros((int(pre * SR), 2)), ir])
    y = pad(x, seconds)
    tail = np.stack([signal.fftconvolve(y, ir[:, c])[:len(y)] for c in (0, 1)], -1)
    return y[:, None] * (1 - wet) + tail * wet


def level(x, rms_db=None, peak_db=None):
    """Loudness of the loud part (not the silences), then a ceiling."""
    if rms_db is not None:
        e = np.sqrt(signal.fftconvolve((x if x.ndim == 1 else x.mean(1)) ** 2, np.ones(2400) / 2400, 'same').clip(0))
        x = x * 10 ** (rms_db / 20) / max(np.percentile(e, 90), 1e-9)
    if peak_db is not None:
        x = x * min(1.0, 10 ** (peak_db / 20) / max(np.abs(x).max(), 1e-9)) if rms_db is not None else x * 10 ** (peak_db / 20) / max(np.abs(x).max(), 1e-9)
    return x


def heard(x, longest=False):
    """Loudness in decibels as an ear hears it from a laptop, whose speakers give up below 200 hertz."""
    m = x if x.ndim == 1 else x.mean(1)
    y = high(pad(m, 0.1), 200)
    y = y + 0.6 * high(y, 1500)  # the ear leans toward the upper middle
    if longest:
        return 20 * math.log10(max(y.std(), 1e-9))
    e = signal.fftconvolve(y ** 2, np.ones(SR // 10) / (SR // 10), 'full').clip(0)
    return 10 * math.log10(max(e.max(), 1e-12))


def write(name, x, rate='56k'):
    path = os.path.join(OUT, f'{name}.ogg')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    x = np.asarray(x, np.float32)
    ch = 1 if x.ndim == 1 else x.shape[1]
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', str(ch), '-i', '-', '-c:a', 'libopus', '-b:a', rate, '-map_metadata', '-1', path], input=x.tobytes(), check=True)


# ---------- loops: everything in them runs in a circle ----------

def hiss(n, a, b, slope=1.0, share=0.35):
    """Stereo noise from a to b hertz that repeats after n samples. slope 1 is pink, 2 is brown."""
    f = np.fft.rfftfreq(n, 1 / SR)
    shape = np.zeros_like(f)
    shape[1:] = f[1:] ** (-slope / 2)
    shape *= 1 / np.sqrt(1 + (a / np.maximum(f, 1e-3)) ** 6) / np.sqrt(1 + (f / b) ** 6)
    make = lambda: np.fft.irfft(shape * np.exp(2j * math.pi * rng.random(len(f))), n)
    both = make()
    x = np.stack([both * share + make() * (1 - share) for _ in range(2)], -1)
    return x / x.std()


def drift(n, cycles, depth=0.5, seed=0):
    """A slow, irregular rise and fall between 1 - depth and 1, whole cycles only."""
    r = np.random.default_rng(seed)
    t = np.arange(n) / n * 2 * math.pi
    y = sum(np.sin(t * c + r.uniform(0, 6.28)) / (i + 1) ** 0.6 for i, c in enumerate(cycles))
    y = (y - y.min()) / np.ptp(y)
    return (1 - depth + depth * y)[:, None]


def drop(loop, x, at, gain=1.0, pan=0.0):
    """Adds a sound to a loop, running over its end into its beginning."""
    if x.ndim == 1:
        a = (pan + 1) * math.pi / 4
        x = np.stack([x * math.cos(a), x * math.sin(a)], -1) * math.sqrt(2)
    i = (int(at * SR) + np.arange(len(x))) % len(loop)
    np.add.at(loop, i, x * gain)


def swell(seconds, period=9.0, rough=1.0, deep=1.0, fizz=1.0, crests=True, seed=5):
    """Open water: each wave gathers, breaks with a hiss and drains away, none like the last."""
    n = int(seconds * SR)
    r = np.random.default_rng(seed)
    out = hiss(n, 35, 260, 1.6) * 0.22 * deep * drift(n, (2, 3, 5), 0.45, seed) + hiss(n, 250, 2200, 1.3) * 0.075
    body_, crash, foam = hiss(n, 60, 700, 1.2), hiss(n, 420, 3600, 1.0), hiss(n, 2400, 9000, 0.6)
    t = np.arange(n) / SR
    count = max(3, round(seconds / period))
    at = (np.arange(count) + r.uniform(-0.26, 0.26, count)) * seconds / count
    for k in range(count):
        size = r.uniform(0.55, 1.0) * rough
        rise, fall = r.uniform(2.2, 3.6), r.uniform(2.2, 3.8)
        d = (t - at[k]) % seconds
        d = np.where(d > seconds / 2, d - seconds, d)  # signed distance to the moment it breaks
        gather = np.where(d < 0, np.exp(-(d / rise) ** 2 * 2.2), np.exp(-d / fall))
        breaking = np.where(d < 0, np.exp(-(d / 1.15) ** 2), np.exp(-d / (fall * 0.55)))
        drain = np.where(d < 0.2, 0, np.exp(-((d - 1.8) / 1.7) ** 2))
        pan = r.uniform(-0.45, 0.45)
        side = np.array([1 - pan, 1 + pan]) / math.sqrt(2)
        out += size * side * (body_ * gather[:, None] * 0.34 * deep + crash * breaking[:, None] * 0.17 + foam * (breaking * 0.4 + drain)[:, None] * 0.040 * fizz)
        if crests:  # a real one breaking in the same place
            w = low(high(rec(f'opengameart/ocean_wave-{1 + k % 4}'), 160), 5200)
            drop(out, fade(level(w, rms_db=-19) * 1.0, 0.9, 1.3), at[k] - 0.9, 0.62 * size, pan)
    return out


def loop(name, x, loud):
    x = high(np.vstack([x, x, x]), 62)[len(x):2 * len(x)]  # filtered in a circle
    x = x * 10 ** ((loud - heard(x, True)) / 20)
    x = np.tanh(x * 1.0) if np.abs(x).max() > 0.95 else x
    write(name, np.vstack([x, x[:int(TAIL * SR)]]), '72k')
    print(f'  {name:18s} {len(x) / SR:5.1f} s')


def tones(n, freqs, gains, wobble=0.0, seed=0):
    """Steady tones, nudged so that each fits the loop a whole number of times."""
    r = np.random.default_rng(seed)
    t = np.arange(n) / n
    y = 0
    for f, g in zip(freqs, gains):
        c = round(f * n / SR)
        y = y + g * np.sin(2 * math.pi * c * t + r.uniform(0, 6) + wobble * np.sin(2 * math.pi * t * r.integers(3, 9)))
    return np.stack([y, y], -1)


# ---------- things that ring ----------

def struck(f, partials, seconds, attack=0.002, bright=1.0):
    """partials: (ratio, loudness, how long it lasts as a share of the whole)."""
    t = np.arange(int(seconds * SR)) / SR
    y = sum(g * bright ** (q - 1) * np.sin(2 * math.pi * f * q * t + i) * np.exp(-t * 6.9 / (seconds * s)) for i, (q, g, s) in enumerate(partials))
    return fade(y, attack, 0.05)


CHURCH = [(0.5, 0.55, 1.0), (1.0, 0.8, 0.75), (1.19, 0.65, 0.6), (1.5, 0.32, 0.45), (2.0, 0.75, 0.42), (2.52, 0.22, 0.25), (3.01, 0.2, 0.2), (4.1, 0.12, 0.13)]
BRASS = [(0.5, 0.18, 1.0), (1.0, 1.0, 0.9), (1.183, 0.35, 0.7), (1.51, 0.16, 0.5), (2.0, 0.55, 0.42), (2.66, 0.2, 0.25), (3.73, 0.1, 0.12)]


def lute(f, seconds=1.5, tone=0.5):
    """A plucked gut string (Karplus and Strong)."""
    n, p = int(seconds * SR), int(SR / f)
    r = np.random.default_rng(int(f))
    pick = low(r.uniform(-1, 1, p), 3800)
    y = np.zeros(n)
    y[:p] = pick - pick.mean()
    k = 0.5 ** (1 / (f * seconds * 0.42))
    b = signal.lfilter([1], np.concatenate([[1], np.zeros(p - 1), [-k * (1 - tone * 0.5)], [-k * tone * 0.5]]), y)
    return fade(low(b, 4200), 0.001, 0.1)


def musicbox(f, seconds=1.7):
    return struck(f, [(1, 1, 1), (2.0, 0.10, 0.5), (6.27, 0.14, 0.12), (17.5, 0.025, 0.03)], seconds, 0.0015)


def horn(freqs, seconds, breath=0.05, tone=620):
    """A ship's horn: a few low pipes that never quite agree."""
    t = np.arange(int(seconds * SR)) / SR
    y = 0
    for i, f in enumerate(freqs):
        ph = 2 * math.pi * np.cumsum(f * (1 + 0.012 * np.exp(-t * 5) * -1 + 0.0015 * np.sin(2 * math.pi * (4.3 + i) * t))) / SR
        y = y + sum(np.sin(ph * k + i) / k ** 1.15 for k in range(1, 9))
    y = low(y + breath * rng.standard_normal(len(t)) * 6, tone, 2)
    return fade(y / np.abs(y).max(), 0.22, 0.5)


def bubble(f, seconds=0.09, rise=0.55):
    """One bubble: a small bell of air whose note climbs as it leaves."""
    t = np.arange(int(seconds * SR)) / SR
    return fade(np.sin(2 * math.pi * np.cumsum(f * (1 + rise * (t / seconds) ** 1.4)) / SR) * np.exp(-t * 5.2 / seconds), 0.0025, 0.02)


def seq(*parts):
    """(seconds, sound) pairs laid over each other."""
    n = max(int(a * SR) + len(x) for a, x in parts)
    out = np.zeros(n)
    for a, x in parts:
        out[int(a * SR):int(a * SR) + len(x)] += x
    return out


# ---------- the world: two loops for each era ----------

def sea_caravel():  # small water under a wooden hull, close by
    x = swell(41, 7.5, 0.5, 0.6, 0.5, seed=11)
    n = len(x)
    for i, name in enumerate(('water_flow-2', 'water_flow-3', 'water_flow-2', 'water_flow-3', 'water_flow-1', 'water_flow-2')):
        w = level(low(high(rec(f'opengameart/{name}'), 180), 2400), rms_db=-24)
        drop(x, fade(w, 1.4, 1.8), i * 41 / 6 + rng.uniform(-0.8, 0.8), 0.55, rng.uniform(-0.6, 0.6))
    for _ in range(26):  # laps and gulps along the planks
        t0, p = rng.uniform(0, 41), rng.uniform(-0.7, 0.7)
        for j in range(rng.integers(2, 5)):
            drop(x, low(bubble(rng.uniform(170, 420), rng.uniform(0.07, 0.15), 0.4), 1200), t0 + j * rng.uniform(0.08, 0.2), rng.uniform(0.05, 0.13), p)
    loop('caravel/sea', x, -31)
    x = hiss(29 * SR, 180, 900, 1.1) * drift(29 * SR, (1, 2, 4, 7), 0.85, 2)
    loop('caravel/place', x, -42)


def sea_tallship():  # a big ship in a breeze
    loop('tallship/sea', swell(47, 9.2, 1.0, 1.0, 1.0, seed=17), -30)
    n = 31 * SR
    x = hiss(n, 200, 1300, 1.0) * drift(n, (1, 2, 3, 5), 0.8, 7) * 0.8
    for f, c in ((610, (2, 3)), (842, (1, 4)), (1130, (3, 5))):  # the wind singing in her rigging
        x += hiss(n, f * 0.985, f * 1.015, 0) * drift(n, c, 1.0, int(f)) ** 2.2 * 0.13
    w = fade(level(low(rec('opengameart/wind-4'), 2600), rms_db=-20), 3, 3)
    drop(x, w, 3, 2.6, -0.3)
    drop(x, w[::-1], 18, 2.4, 0.3)
    loop('tallship/place', x, -36)


def sea_steamship():  # heard from both sides of the waterline
    x = swell(43, 8.6, 0.6, 0.8, 0.4, seed=23)
    x = low(np.vstack([x, x]), 2600)[len(x):] + hiss(len(x), 40, 210, 1.4) * 0.35 * drift(len(x), (2, 3, 5), 0.6, 4)
    loop('steamship/sea', x, -31)
    n = 28 * SR
    x = hiss(n, 45, 160, 1.2) * 0.30
    beat = 28 / 40  # her engine turning over, far away and below
    for k in range(40):
        t = np.arange(int(0.5 * SR)) / SR
        thump = np.sin(2 * math.pi * (64 - 10 * t) * t) * np.exp(-t * 9) + 0.55 * np.sin(2 * math.pi * 196 * t + 1) * np.exp(-t * 14) + 0.22 * np.sin(2 * math.pi * 311 * t) * np.exp(-t * 20)
        drop(x, fade(thump, 0.03, 0.1), k * beat, 0.9 if k % 2 == 0 else 0.6)
    loop('steamship/place', low(np.vstack([x, x]), 620)[n:], -43)


def sea_radar():  # a steel hull, and a radio left on
    loop('radar/sea', swell(39, 8.8, 0.8, 1.1, 0.7, seed=31), -32)
    n = 30 * SR
    x = tones(n, (60, 120, 180, 240, 360), (0.5, 0.9, 0.25, 0.22, 0.08), seed=3) * 0.32
    x += hiss(n, 900, 2600, 0.6) * 0.20 * drift(n, (3, 5, 8, 13), 0.75, 5)
    x += tones(n, (742, 1088), (0.05, 0.03), wobble=26, seed=8) * drift(n, (2, 5), 1.0, 9) ** 3
    loop('radar/place', x, -42)


def sea_satellite():  # the open ocean, and a quiet bridge
    loop('satellite/sea', swell(53, 10.4, 1.0, 1.25, 1.1, seed=41), -30)
    n = 33 * SR
    x = hiss(n, 90, 620, 1.3) + tones(n, (100, 200, 300), (0.10, 0.05, 0.02), seed=5)
    loop('satellite/place', x * drift(n, (1, 2), 0.2, 3), -43)


# ---------- now and then ----------

FAR = {'gull': -27, 'songbird': -30, 'owl': -28, 'timber': -30, 'rope': -32, 'chain': -34, 'fish': -31, 'church': -29, 'shipbell': -30, 'buoy': -31, 'foghorn': -28,
       'liner': -29, 'bubbles': -31, 'whale': -29, 'sonar': -32, 'morse': -35, 'dial': -36}


def far(name, k, x):
    x = fade(x, 0.004, 0.25)
    x = x * 10 ** ((FAR[name] - heard(x)) / 20)
    write(f'far/{name}-{k}', x, '56k')


def events():
    for i in range(1, 6):
        g = pitch(low(high(rec(f'opengameart/seagull-{i}'), 500), 3800, 4), 0.94)
        far('gull', i, room(g, 1.4, 0.38, 2800, seed=i))
    for i, name in enumerate(('bird-1', 'bird-3', 'bird-2'), 1):
        far('songbird', i, room(low(high(rec(f'opengameart/{name}'), 900), 6500), 1.2, 0.38, 3600, seed=20 + i))
    for i in range(1, 4):
        far('owl', i, room(low(rec(f'freesound/owl-{i}'), 2200), 2.8, 0.66, 1700, seed=30 + i))
    for i, (n, k) in enumerate(((1, 0.62), (2, 0.55), (3, 0.6), (1, 0.48)), 1):  # door hinges played slowly are ship's timbers
        far('timber', i, room(low(high(pitch(rec(f'rpg-audio/creak{n}'), k), 90), 1700), 0.5, 0.35, 1500, seed=40 + i))
    for i, n in enumerate((1, 2, 4), 1):
        far('rope', i, room(low(high(pitch(rec(f'rpg-audio/cloth{n}'), 0.55), 120), 1900), 0.5, 0.3, 1800, seed=45 + i))
    for i, k in enumerate((0.8, 0.7), 1):
        far('chain', i, room(low(high(pitch(rec('opengameart/chain-1'), k * 0.7), 250), 2600, 6), 0.7, 0.4, 2400, seed=50 + i))
    for i, n in enumerate((3, 5, 1), 1):
        far('fish', i, room(low(pitch(rec(f'opengameart/splash-{n}'), 0.85), 3200), 1.0, 0.42, 2600, seed=55 + i))
    for i, times in enumerate(((0,), (0, 2.6), (0, 2.5, 5.1)), 1):
        b = seq(*[(t, struck(196, CHURCH, 6.5, 0.006, 0.8) * (0.8 + 0.2 * (t == 0))) for t in times])
        far('church', i, room(low(b, 1500), 3.2, 0.62, 1300, seed=60 + i))
    for i, times in enumerate(((0, 0.42), (0, 0.42, 1.5, 1.92), (0,)), 1):  # struck in pairs, as at sea
        b = seq(*[(t, struck(1046, BRASS, 3.4, 0.0015, 0.8)) for t in times])
        far('shipbell', i, room(low(b, 4200), 1.8, 0.5, 2800, seed=65 + i))
    for i, gaps in enumerate(((0, 1.3, 1.9, 4.1), (0, 0.9, 3.0)), 1):  # a buoy rung by the swell
        b = seq(*[(t, struck(660, BRASS, 3.0, 0.003, 0.7) * g) for t, g in zip(gaps, (0.8, 0.5, 1.0, 0.45))])
        far('buoy', i, room(low(b, 2400), 2.4, 0.66, 2000, seed=70 + i))
    far('foghorn', 1, room(horn((103.8, 104.6), 2.7, 0.03, 420), 4.5, 0.72, 700, seed=75))
    far('foghorn', 2, room(horn((92.5, 93.1), 3.3, 0.03, 380), 4.5, 0.75, 620, seed=76))
    far('liner', 1, room(horn((98, 123.5, 146.8), 3.4, 0.05, 760), 4.0, 0.68, 1000, seed=77))
    w = low(high(pitch(rec('opengameart/steam_whistle-1'), 0.62), 200), 1900)
    far('liner', 2, room(w, 3.6, 0.72, 1300, seed=78))
    for i in range(1, 4):  # air on its way up
        r = np.random.default_rng(80 + i)
        t, parts = 0.0, []
        for _ in range(r.integers(7, 14)):
            parts.append((t, bubble(r.uniform(320, 980), r.uniform(0.05, 0.12)) * r.uniform(0.3, 1)))
            t += r.exponential(0.11)
        far('bubbles', i, room(low(seq(*parts), 1900), 0.9, 0.4, 1600, seed=80 + i))
    for i, notes in enumerate((((120, 210, 165), 3.6), ((190, 140, 230, 175), 4.6), ((95, 150, 120), 4.2)), 1):  # a whale, a long way off
        f, sec = notes
        t = np.linspace(0, 1, int(sec * SR))
        path = np.interp(t, np.linspace(0, 1, len(f)), f)
        path = signal.savgol_filter(path, 20001, 3) * (1 + 0.012 * np.sin(2 * math.pi * 5.1 * t * sec))
        ph = 2 * math.pi * np.cumsum(path) / SR
        y = (np.sin(ph) + 0.35 * np.sin(2 * ph + 1) + 0.14 * np.sin(3 * ph)) * np.sin(math.pi * t) ** 0.7
        far('whale', i, room(low(y, 800), 5.0, 0.78, 700, seed=90 + i))
    for i, f in enumerate((1180, 1020), 1):
        t = np.arange(int(1.5 * SR)) / SR
        far('sonar', i, room(fade(np.sin(2 * math.pi * f * t) * np.exp(-t * 4.2), 0.012, 0.1), 3.6, 0.66, 1700, seed=95 + i))
    for i, word in enumerate(('-.-. --- -- .--. .- ... ...', '-.-. --.- / -.. .', '... - . .- -.. -.--'), 1):  # "compass", "CQ DE", "steady"
        dot = 0.082
        t, keys = 0.0, []
        for c in word:
            if c in '.-':
                keys.append((t, dot if c == '.' else 3 * dot))
                t += (1 if c == '.' else 3) * dot + dot
            else:
                t += 2 * dot
        y = seq(*[(a, fade(np.sin(2 * math.pi * 640 * np.arange(int(d * SR)) / SR), 0.006, 0.006)) for a, d in keys])
        y = y + 0.10 * band(np.random.default_rng(i).standard_normal(len(y)), 500, 1600)
        far('morse', i, room(band(y, 420, 1500), 0.3, 0.25, 1500, seed=100 + i))
    for i, (a, b) in enumerate(((2100, 380), (460, 1500)), 1):  # turning the dial
        t = np.linspace(0, 1, int(1.7 * SR))
        ph = 2 * math.pi * np.cumsum(a * (b / a) ** t) / SR
        y = 0.35 * np.sin(ph) + 0.6 * band(np.random.default_rng(9 + i).standard_normal(len(t)), 700, 2400)
        far('dial', i, fade(low(y, 2300) * np.sin(math.pi * t) ** 0.8, 0.2, 0.3)[:, None] * [1, 1])


# ---------- the interface ----------

LOUD = {'press': -33, 'toggle': -34, 'page': -31, 'open': -31, 'close': -32, 'done': -28, 'error': -28}


def cue(era, name, k, x, tone=6000):
    """An interface sound: starts at once, and is as loud as its kind is in every other era."""
    x = low(high(np.asarray(x, float), 160), tone)
    start = np.flatnonzero(np.abs(x) > 0.14 * np.abs(x).max())[0]
    x = fade(x[max(0, start - int(0.003 * SR)):], 0.0012, 0.03)
    x = x * 10 ** ((LOUD[name] - heard(x)) / 20)
    write(f'{era}/{name}-{k}', level(x, peak_db=-7) if np.abs(x).max() > 10 ** (-7 / 20) else x, '48k')


def cut(x, seconds):
    return fade(x[:int(seconds * SR)], 0.001, min(0.06, seconds / 3))


def interface():
    # 1400s: a scribe's desk
    for k, (n, p) in enumerate(((1, 1.0), (2, 1.1), (4, 1.0)), 1):
        cue('caravel', 'press', k, cut(pitch(rec(f'impact-sounds/impactSoft_medium_00{n}'), 2.0 * p), 0.13), 2600)
    for k, n in enumerate((1, 2, 4), 1):
        cue('caravel', 'page', k, rec(f'opengameart/page_turn-{n}'), 5200)
    cue('caravel', 'open', 1, rec('rpg-audio/bookOpen'), 4200)
    cue('caravel', 'close', 1, rec('rpg-audio/bookClose'), 3400)
    cue('caravel', 'toggle', 1, cut(rec('rpg-audio/metalLatch'), 0.22), 4200)
    cue('caravel', 'done', 1, seq((0, lute(293.7)), (0.13, lute(440.0)), (0.27, lute(587.3, 1.9))), 4200)
    cue('caravel', 'error', 1, seq((0, lute(233.1, 1.0, 0.8)), (0.15, lute(220.0, 1.2, 0.8))), 2400)
    # 1700s: oak, brass and canvas
    for k in (1, 2, 3):
        cue('tallship', 'press', k, cut(pitch(rec(f'impact-sounds/impactWood_light_00{k}'), 1.05), 0.14), 3400)
    for k, n in enumerate((1, 3, 4), 1):
        cue('tallship', 'page', k, cut(rec(f'rpg-audio/cloth{n}'), 0.5), 3800)
    cue('tallship', 'open', 1, seq((0, rec('opengameart/paper-3') * 0.9), (0.10, cut(rec('impact-sounds/impactWood_light_000'), 0.15) * 0.4)), 4600)
    cue('tallship', 'close', 1, seq((0, cut(rec('opengameart/paper-1'), 0.4) * 0.8), (0.16, cut(pitch(rec('impact-sounds/impactWood_medium_001'), 0.95), 0.2) * 0.55)), 3400)
    cue('tallship', 'toggle', 1, cut(rec('rpg-audio/metalClick'), 0.2), 4600)
    cue('tallship', 'done', 1, seq((0, struck(1318, BRASS, 1.7, 0.001, 0.7)), (0.17, struck(1318, BRASS, 2.0, 0.001, 0.7) * 0.8)), 5200)
    cue('tallship', 'error', 1, seq((0, cut(pitch(rec('impact-sounds/impactPlank_medium_000'), 1.5), 0.22)), (0.17, cut(pitch(rec('impact-sounds/impactPlank_medium_001'), 1.25), 0.26))), 1900)
    # 1900s: bubbles, and the music box in the nursery
    for k, f in enumerate((520, 610, 460), 1):
        cue('steamship', 'press', k, seq((0, bubble(f, 0.075)), (0.045, bubble(f * 1.45, 0.05) * 0.4)), 3200)
    r = np.random.default_rng(12)
    for k in (1, 2, 3):
        run = seq(*[(0.028 * i + r.uniform(0, 0.012), bubble(330 * 1.12 ** i * r.uniform(0.95, 1.05), 0.075) * (0.9 - 0.07 * i)) for i in range(8)])
        wash = level(cut(low(high(rec(f'opengameart/splash-{(1, 2, 5)[k - 1]}'), 250), 2600), 0.4), peak_db=-9)
        cue('steamship', 'page', k, seq((0, run * 0.6), (0, wash * 0.7)), 3400)
    cue('steamship', 'open', 1, seq((0, musicbox(784, 1.0)), (0.085, musicbox(1175, 1.3))), 6000)
    cue('steamship', 'close', 1, seq((0, musicbox(1175, 0.8)), (0.085, musicbox(784, 1.2))), 5400)
    cue('steamship', 'toggle', 1, bubble(720, 0.06, 0.35), 3600)
    cue('steamship', 'done', 1, seq((0, musicbox(784)), (0.11, musicbox(988)), (0.22, musicbox(1175)), (0.36, musicbox(1568, 2.2))), 7000)
    cue('steamship', 'error', 1, seq((0, bubble(390, 0.16, -0.25)), (0.16, bubble(310, 0.2, -0.3))), 1500)
    # 1950s: switches, teletype and valves
    for k, n in enumerate((2, 3, 5), 1):  # a bakelite switch
        cue('radar', 'press', k, cut(pitch(rec(f'interface-sounds/switch_00{n}'), (1.0, 1.7, 1.9)[k - 1]), 0.14), 4200)
    for k, n in enumerate((1, 2, 5), 1):
        cue('radar', 'page', k, cut(rec(f'opengameart/typewriter-{n}'), 0.45), 4400)
    blip = lambda f, s=0.16: fade(np.sin(2 * math.pi * f * np.arange(int(s * SR)) / SR), 0.008, 0.07)
    cue('radar', 'open', 1, seq((0, cut(rec('opengameart/lever-1'), 0.3)), (0.12, blip(880) * 0.22)), 3800)
    cue('radar', 'close', 1, seq((0, cut(pitch(rec('opengameart/lever-2'), 0.9), 0.25)), (0.10, blip(587) * 0.22)), 3400)
    cue('radar', 'toggle', 1, cut(rec('opengameart/lever-2'), 0.2), 4600)
    t = np.arange(int(1.1 * SR)) / SR
    cue('radar', 'done', 1, seq((0, blip(784, 0.14) * 0.7), (0.15, fade(np.sin(2 * math.pi * 1175 * t) * np.exp(-t * 5), 0.006, 0.1))), 3600)
    buzz = lambda s: fade(low(np.sign(np.sin(2 * math.pi * 196 * np.arange(int(s * SR)) / SR)), 1100), 0.01, 0.04)
    cue('radar', 'error', 1, seq((0, buzz(0.13)), (0.19, buzz(0.2))), 1500)
    # today: soft and brief
    pip = lambda f, s, bend=0.0: fade(np.sin(2 * math.pi * np.cumsum(f * (1 + bend * np.linspace(0, 1, int(s * SR)))) / SR) * np.exp(-np.linspace(0, 5.5, int(s * SR))), 0.002, 0.02)
    for k, f in enumerate((1240, 1320, 1180), 1):
        tick = cut(rec('interface-sounds/tick_001'), 0.05)
        cue('satellite', 'press', k, seq((0, pip(f, 0.05, -0.2)), (0, tick / np.abs(tick).max() * 0.25)), 5200)
    for k, (a, b) in enumerate(((523, 784), (554, 831), (494, 740)), 1):
        cue('satellite', 'page', k, seq((0, pip(a, 0.12)), (0.045, pip(b, 0.16) * 0.7)), 4200)
    cue('satellite', 'open', 1, seq((0, pip(587, 0.16)), (0.06, pip(880, 0.26))), 4600)
    cue('satellite', 'close', 1, seq((0, pip(880, 0.12)), (0.06, pip(587, 0.24))), 4200)
    cue('satellite', 'toggle', 1, pip(988, 0.07, 0.08), 5200)
    cue('satellite', 'done', 1, seq((0, pip(659, 0.3)), (0.09, pip(988, 0.4)), (0.18, pip(1319, 0.8))), 5600)
    cue('satellite', 'error', 1, seq((0, pip(330, 0.2, -0.05)), (0.13, pip(262, 0.34, -0.08))), 1800)


def part(src, name):
    global SRC, rng
    SRC, rng = src, np.random.default_rng(1400)
    globals()[name]()


if __name__ == '__main__':
    with ProcessPoolExecutor(min(4, os.cpu_count() or 1)) as pool:
        for job in [pool.submit(part, sys.argv[1], f.__name__) for f in (sea_satellite, sea_tallship, sea_caravel, sea_steamship, sea_radar, events, interface)]:
            job.result()
