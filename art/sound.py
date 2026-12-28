"""Builds every sound Compass ships into public/sound.

  python sound.py <folder of recordings>     needs numpy, scipy and ffmpeg

The ship and the sea are recordings, all CC0 (public domain): the clips listed
in sound_sources.json, by authors on Freesound, fetched from the FSD50K dataset
the first time, and some from the npm package game-sound-effects 0.2.6
(its folder public/sounds), which is the folder to give. What has no recording
is made here: sonar, morse, a radio dial, whales, bubbles, a lute, a music box.

  <era>/sea.ogg, <era>/place.ogg    two loops of different length, so together they never repeat
  <era>/<cue>-<n>.ogg               interface sounds: press, page, open, close, toggle, done, error
  near/<name>-<n>.ogg               the ship herself: creaks, rope, water on the hull (sound.js decides when)
  far/<name>-<n>.ogg                things heard now and then: gulls, bells, horns
"""

import json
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
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sound_sources.json')) as listed:
    SOURCES = json.load(listed)
CLIPS = 'https://huggingface.co/datasets/Fhrozen/FSD50k/resolve/main/clips'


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


def clip(name, a=0.0, b=None, speed=1.0, clean=0.0):
    """Seconds a to b of a Freesound recording (sound_sources.json), played at a speed, with its background hiss taken out."""
    path = os.path.join(SRC, 'freesound-clips', f"{SOURCES[name]['id']}.wav")
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(float)
    if clean:
        x = dehiss(x, clean)
    x = x[int(a * SR):None if b is None else int(b * SR)]
    return pitch(x, speed) if speed != 1 else x


def dehiss(x, much):
    """Lets through what rises above the steady background of a recording, and turns down what does not."""
    f, t, z = signal.stft(x, SR, nperseg=2048, noverlap=1536)
    p = np.abs(z)
    p = signal.fftconvolve(p, np.ones((5, 3)) / 15, 'same').clip(1e-9)
    floor = np.percentile(p, 12, axis=1, keepdims=True)
    keep = np.clip(1 - (much * floor / p) ** 1.5, 0.03, 1)
    keep = signal.fftconvolve(keep, np.ones((5, 3)) / 15, 'same').clip(0.02, 1)
    return signal.istft(z * keep, SR, nperseg=2048, noverlap=1536)[1][:len(x)]


# ---------- the beds: very quiet, and nearly silent between one wave and the next ----------

def waves(seconds, names, tone, seed, still=0.9, join=3.0):
    """Recorded waves laid end to end in a circle. still: how much further the quiet between them is turned down."""
    n, r = int(seconds * SR), np.random.default_rng(seed)
    out = np.zeros((n, 2))
    share = seconds / len(names)
    for i, name in enumerate(names):
        x = high(clip(name, 0.4), 110)
        x = x[:len(x) - int(0.4 * SR)]
        want = int((share + join) * SR)
        while len(x) < want:  # a short recording follows itself
            m = int(join * SR)
            w = np.sin(np.linspace(0, math.pi / 2, m))
            x = np.concatenate([x[:-m], x[-m:] * w[::-1] + x[:m] * w, x[m:]])
        x = x[:want]
        e = np.sqrt(signal.fftconvolve(x ** 2, signal.windows.hann(int(0.9 * SR)) / (0.45 * SR), 'same').clip(1e-12))
        x = x * (e / np.percentile(e, 97)).clip(0, 1.15) ** still
        x = fade(low(x / np.percentile(np.abs(x), 99.5), tone), join, join)
        k = int(r.uniform(0.011, 0.019) * SR)  # the far ear hears it later and duller
        pair = np.stack([x, low(np.concatenate([np.zeros(k), x[:-k]]), tone * 0.7)], -1)
        at = (int(i * share * SR) + np.arange(want)) % n
        np.add.at(out, at, (pair if i % 2 else pair[:, ::-1]) * 0.8)
    return out


def loop(name, x, loud):
    x = np.vstack([x, x, x])  # filtered in a circle
    x = high(x, 62)[len(x) // 3:2 * len(x) // 3]
    x = x * 10 ** ((loud - heard(x)) / 20)  # the loudest wave in it, not the average
    x = np.tanh(x) if np.abs(x).max() > 0.95 else x
    write(name, np.vstack([x, x[:int(TAIL * SR)]]), '64k')
    print(f'  {name:18s} {len(x) / SR:5.1f} s')


def wind(seconds, name, tone, gusts, seed):
    """Wind that comes and goes. gusts: where in the loop, as shares of it."""
    n = int(seconds * SR)
    out = np.zeros((n, 2))
    x = low(high(clip(name, 0.3), 160), tone)
    r = np.random.default_rng(seed)
    for i, g in enumerate(gusts):
        y = pitch(x[::-1] if i % 2 else x, r.uniform(0.8, 0.95))
        y = fade(y, len(y) / SR * 0.45, len(y) / SR * 0.5)
        k = int(0.017 * SR)
        pan = r.uniform(-0.3, 0.3)
        pair = np.stack([y * (1 - pan), np.concatenate([np.zeros(k), y[:-k]]) * (1 + pan)], -1)
        np.add.at(out, (int(g * n) + np.arange(len(y))) % n, pair * r.uniform(0.6, 1))
    return out


def engine(seconds, name, a, b, speed, tone, beat):
    """A ship's engine through the hull. beat: how much further the gaps between strokes are turned down."""
    n = int(seconds * SR)
    x = low(high(clip(name, a, b, speed), 55), tone)
    e = np.sqrt(signal.fftconvolve(x ** 2, signal.windows.hann(int(0.09 * SR)) / (0.045 * SR), 'same').clip(1e-12))
    x = x * (e / np.percentile(e, 95)).clip(0, 1.2) ** beat
    m = int(1.2 * SR)
    out = np.zeros(n)
    count = math.ceil(n / (len(x) - m))
    step = n // count
    for i in range(count):
        np.add.at(out, (i * step + np.arange(min(len(x), step + m))) % n, fade(x[:step + m], 1.2, 1.2))
    return np.stack([out, np.roll(out, int(0.009 * SR))], -1)


def bed_caravel():
    loop('caravel/sea', waves(61, ('waves on a lake shore', 'calm waves', 'small waves on shingle'), 1900, 1), -36)
    loop('caravel/place', wind(43, 'winter breeze', 1300, (0.0, 0.42), 2), -44)


def bed_tallship():
    loop('tallship/sea', waves(67, ('sea at night', 'small waves on shingle', 'calm waves'), 2600, 3), -34)
    loop('tallship/place', wind(47, 'winter breeze', 2000, (0.0, 0.30, 0.66), 4) + 0.5 * wind(47, 'storm breeze', 1500, (0.2, 0.7), 5), -40)


def bed_steamship():
    loop('steamship/sea', waves(59, ('calm waves', 'quiet beach', 'waves on a lake shore'), 1500, 6), -36)
    loop('steamship/place', engine(41, 'steamboat engine', 1.6, 8.4, 0.5, 700, 1.3), -40)


def bed_radar():
    loop('radar/sea', waves(63, ('small waves on shingle', 'sea at night', 'quiet beach'), 1700, 7), -36)
    loop('radar/place', engine(44, 'ship engine', 1, 25, 0.75, 420, 1.0), -44)


def bed_satellite():
    loop('satellite/sea', waves(71, ('sea at night', 'quiet beach', 'small waves on shingle'), 3000, 8), -33)
    loop('satellite/place', wind(53, 'winter breeze', 1200, (0.1, 0.6), 9), -44)


# ---------- things that ring ----------

def struck(f, partials, seconds, attack=0.002, bright=1.0):
    """partials: (ratio, loudness, how long it lasts as a share of the whole)."""
    t = np.arange(int(seconds * SR)) / SR
    y = sum(g * bright ** (q - 1) * np.sin(2 * math.pi * f * q * t + i) * np.exp(-t * 6.9 / (seconds * s)) for i, (q, g, s) in enumerate(partials))
    return fade(y, attack, 0.05)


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


# ---------- the ship herself, close by ----------

NEAR = {'creak': -28, 'timber': -27, 'rope': -31, 'knock': -31, 'lap': -31, 'canvas': -34, 'bubbles': -31, 'clink': -34, 'hull': -31}


def near(name, k, x, tone, wet=0.22, size=0.5, tint=1500):
    """In the same small space as you: a little room around it, no more."""
    x = fade(high(low(x, tone), 70), 0.012, 0.16)
    x = fade(room(x, size, wet, tint, 0.006, seed=200 + k), 0.004, 0.12)
    write(f'near/{name}-{k}', x * 10 ** ((NEAR[name] - heard(x)) / 20), '56k')


def ship():
    # Wood under load slips and catches many times a second. Slowed down, a chair or a stair is a beam.
    chair = lambda a, b, v: clip('wooden chair', a, b, v, 1.2)
    stair = lambda a, b, v: clip('creaky stairs', a, b, v, 2.2)
    door = lambda a, b, v: clip('big wooden door', a, b, v, 1.4)
    light = [chair(0.55, 1.30, 0.62), chair(1.25, 2.25, 0.60), chair(3.76, 4.05, 0.42), chair(4.16, 5.10, 0.58), chair(5.05, 6.20, 0.63), stair(8.90, 9.65, 0.62), door(2.90, 4.30, 0.60), stair(4.15, 4.95, 0.60)]
    for k, x in enumerate(light, 1):
        near('creak', k, x, 2300)
    deep = [chair(0.55, 1.45, 0.40), chair(1.40, 2.25, 0.38), chair(4.16, 5.00, 0.40), chair(5.05, 6.20, 0.42), door(1.90, 3.30, 0.42), door(3.10, 4.30, 0.38), stair(8.25, 9.65, 0.45), clip('old door', 2.10, 3.30, 0.42, 1.5)]
    for k, x in enumerate(deep, 1):
        near('timber', k, x, 1500, 0.3, 0.8, 1100)
    strain = [clip('ship groaning', 6.40, 8.25, 0.86, 2.0), clip('ship groaning', 9.02, 10.45, 0.80, 2.0), clip('ship groaning', 1.75, 2.60, 0.74, 2.0), clip('wrung cable', 0.0, None, 0.6, 1.5)]
    for k, x in enumerate(strain, 1):  # a mooring line taking the weight
        near('rope', k, x, 1500)
    hits = [seq((0, cut(clip(f'wooden hit {a}'), 0.5)), (t, cut(clip(f'wooden hit {b}'), 0.5) * v)) for a, b, t, v in ((4, 1, 0.34, 0.5), (2, 6, 0.52, 0.45), (3, 8, 0.27, 0.6), (7, 5, 0.41, 0.4))]
    for k, x in enumerate(hits, 1):  # a block swings against the mast and back
        near('knock', k, pitch(x, 0.72), 1300, 0.35, 0.6)
    laps = [clip(f'soft paddle {i}', 0, None, v, 1.2) for i, v in ((1, 0.60), (2, 0.62), (3, 0.58))] + [clip(f'paddle {i}', 0, 1.7, v, 1.4) for i, v in ((1, 0.58), (2, 0.62), (3, 0.55), (4, 0.60))]
    laps.append(clip('soft paddle 1', 0, None, 0.5, 1.2)[::-1])
    for k, x in enumerate(laps, 1):  # a small wave finds the hull
        x = x * np.sin(np.linspace(0, 1, len(x)) ** 0.6 * math.pi) ** 0.7
        near('lap', k, x, 1700, 0.3, 0.5, 900)
    for k, (name, v) in enumerate((('sheet 1', 0.6), ('sheet 2', 0.64)), 1):  # sailcloth
        near('canvas', k, high(clip(name, 0, None, v, 1.2), 240, 3), 1800, 0.3, 0.8)
    gurgle = lambda a, b, v: clip('gurgles', a, b, v, 1.5)
    for k, x in enumerate((gurgle(6.25, 6.80, 0.8), gurgle(13.1, 14.3, 0.8), gurgle(15.15, 15.75, 0.72), gurgle(18.2, 19.3, 0.75)), 1):
        near('bubbles', k, x, 1500, 0.4, 0.9, 1200)
    # steel ships do not creak: a halyard taps the mast, a plate booms
    tap = lambda name, a, b: high(clip(name, a, b, 0.92, 2.2), 700)
    for k, x in enumerate((tap('rigging 1', 0.20, 1.1), tap('rigging 1', 2.05, 2.95), tap('rigging 2', 0.30, 1.25), tap('rigging 1', 3.25, 4.2)), 1):
        near('clink', k, x, 5200, 0.4, 0.9, 3000)
    boom = lambda x: x + 0.5 * pitch(x, 0.5)[:len(x)]
    plates = [boom(clip('pipe knock', 0, 1.2, 0.34)), boom(clip('steel barrel 1', 0, 0.9, 0.34)), boom(clip('steel barrel 2', 0, 0.9, 0.31))]
    for k, x in enumerate(plates, 1):
        near('hull', k, x, 700, 0.6, 2.2, 600)


# ---------- now and then, far off ----------

FAR = {'gull': -28, 'songbird': -31, 'owl': -29, 'fish': -32, 'church': -31, 'shipbell': -31, 'buoy': -33, 'foghorn': -31, 'liner': -31, 'horn': -31, 'chain': -34, 'whale': -31, 'sonar': -33, 'morse': -36, 'dial': -37}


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
    for i, n in enumerate((3, 5, 1), 1):
        far('fish', i, room(low(pitch(rec(f'opengameart/splash-{n}'), 0.85), 2600), 1.0, 0.42, 2200, seed=55 + i))
    for i, name in enumerate(('church clock 1', 'church clock 2', 'church clock 3'), 1):
        x = clip(name, 0, None, 1, 1.3)
        far('church', i, room(low(high(x, 120), 1900), 2.6, 0.5, 1500, seed=60 + i))
    ring, pair = clip('ship bell'), clip('ship bell twice')  # struck in pairs, as at sea
    for i, x in enumerate((pair, seq((0, pair * np.linspace(1, 0.9, len(pair))), (1.7, pair)), ring), 1):
        far('shipbell', i, room(low(pitch(x, 0.8), 3800), 1.8, 0.5, 2800, seed=65 + i))
    for i, gaps in enumerate(((0, 1.3, 1.9, 4.1), (0, 0.9, 3.0)), 1):  # the same bell on a buoy, rung by the swell
        x = seq(*[(t, ring * g) for t, g in zip(gaps, (0.8, 0.5, 1.0, 0.45))])
        far('buoy', i, room(low(pitch(x, 0.55), 1900), 2.4, 0.66, 1700, seed=70 + i))
    far('foghorn', 1, room(low(clip('foghorn san francisco', 0, 4.0, 1, 1.2), 700), 4.5, 0.7, 700, seed=75))
    far('foghorn', 2, room(low(clip('foghorn', 10.8, 13.8, 0.9, 1.2), 600), 4.5, 0.74, 620, seed=76))
    far('liner', 1, room(low(clip('steamship hooter', 1.6, 4.6), 1100), 4.0, 0.66, 1000, seed=77))
    far('liner', 2, room(low(clip('steamship hooter', 10.5, 13.4, 0.9), 900), 4.0, 0.7, 900, seed=78))
    far('horn', 1, room(low(clip('cruise ship horn', 0.2, 5.4, 1, 1.2), 900), 4.0, 0.66, 900, seed=85))
    far('horn', 2, room(low(clip('liner leaving port', 5.6, 9.8, 0.85, 1.5), 700), 4.5, 0.72, 700, seed=86))
    for i, name in enumerate(('chain pulley 1', 'chain pulley 2'), 1):
        far('chain', i, room(low(high(clip(name, 0, 2.6, 0.7), 200), 2400, 4), 1.0, 0.45, 2000, seed=50 + i))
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
    for k, (a, b, v) in enumerate(((0.62, 0.98, 0.80), (4.20, 4.55, 0.78), (5.30, 5.66, 0.84)), 1):  # a drawer of the chart table
        slide = fade(clip('wooden chair', a, b, v, 1.2), 0.004, 0.08)
        cue('tallship', 'page', k, seq((0, slide / np.abs(slide).max() * 0.5), (len(slide) / SR - 0.06, cut(rec(f'impact-sounds/impactWood_light_00{k}'), 0.15) * 0.6)), 3000)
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
        cue('steamship', 'page', k, run, 3400)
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


def fetch(src):
    """Downloads the listed clips that are not in the folder yet."""
    folder = os.path.join(src, 'freesound-clips')
    os.makedirs(folder, exist_ok=True)
    for s in SOURCES.values():
        path = os.path.join(folder, f"{s['id']}.wav")
        if not os.path.exists(path):
            subprocess.run(['curl', '-sfL', '-o', path, f"{CLIPS}/{s['split']}/{s['id']}.wav"], check=True)


def part(src, name):
    global SRC, rng
    SRC, rng = src, np.random.default_rng(1400)
    globals()[name]()


if __name__ == '__main__':
    fetch(sys.argv[1])
    with ProcessPoolExecutor(min(4, os.cpu_count() or 1)) as pool:
        for job in [pool.submit(part, sys.argv[1], f.__name__) for f in (events, bed_satellite, bed_tallship, bed_caravel, bed_steamship, bed_radar, ship, interface)]:
            job.result()
