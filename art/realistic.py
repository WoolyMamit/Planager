"""Satellite, today: rendered, not drawn. Needs Blender's Python module (pip install bpy).

  python realistic.py film <dawn|day|dusk|night> <folder> [first last step]   the Overview film, frame by frame
  python realistic.py still <dawn|day|dusk|night> <file> [scale]         one frame of it

The sea is a sum of thousands of waves (a wind spectrum, by Fourier transform)
whose periods all divide the length of the film, so it loops without a seam.
Where the water folds over itself it breaks, and the foam it leaves stays on that
patch of water and thins out over a few seconds.
The ship floats: each frame she takes the height and slope of the water under
her hull.
"""

import math
import os
import sys

import bpy
import numpy as np

SECONDS, FPS = 10, 30
TILE, N = 240.0, 512
SIZE = (1280, 320)


# ---------- the sea ----------

class Sea:
    def __init__(self, wind=9.0, swell=1.35, chop=0.72, seed=11, heading=math.pi + 0.35, height=0.34):
        """swell and height: standard deviation, in meters, of the long waves and of the wind's."""
        g = 9.81
        rng = np.random.default_rng(seed)
        k1 = 2 * np.pi * np.fft.fftfreq(N, TILE / N)
        self.kx, self.ky = np.meshgrid(k1, k1, indexing='ij')
        k = np.hypot(self.kx, self.ky)
        k[0, 0] = 1
        th = np.arctan2(self.ky, self.kx) - heading
        omega = np.sqrt(g * k)
        base = 2 * np.pi / SECONDS
        self.w = np.maximum(1, np.round(omega / base)) * base
        big = wind ** 2 / g
        wind_sea = np.exp(-1 / (k * big) ** 2) / k ** 4 * np.clip(np.cos(th), 0, 1) ** 2.2 * np.exp(-(k * 0.30) ** 2)
        k0 = 2 * np.pi / 120
        long_swell = np.exp(-((k - k0) / (k0 * 0.20)) ** 2) * np.clip(np.cos(th + 0.35), 0, 1) ** 30
        for part in (wind_sea, long_swell):
            part[0, 0] = 0
        P = wind_sea * height ** 2 / wind_sea.sum() + long_swell * swell ** 2 / long_swell.sum()
        self.h0 = (rng.standard_normal((N, N)) + 1j * rng.standard_normal((N, N))) * np.sqrt(P / 2)
        self.k, self.chop, self.broke = k, chop, {}
        self.grid = np.linspace(0, TILE, N, endpoint=False) - TILE / 2

    def at(self, t):
        """Heights, sideways displacement, and how far the surface folds over (foam)."""
        h = self.h0 * np.exp(-1j * self.w * t)
        f = lambda a: np.real(np.fft.ifft2(a)) * N * N * math.sqrt(2)
        z = f(h)
        dx = -f(1j * self.kx / self.k * h) * self.chop * -1
        dy = -f(1j * self.ky / self.k * h) * self.chop * -1
        jxx = 1 + np.gradient(dx, TILE / N, axis=0)
        jyy = 1 + np.gradient(dy, TILE / N, axis=1)
        jxy = np.gradient(dx, TILE / N, axis=1)
        return z, dx, dy, jxx * jyy - jxy ** 2

    def foam(self, t, start=0.76, soft=0.16, last=2.4, step=1 / 6):
        """White water: 1 where a crest is breaking now, fading where one broke before.

        It belongs to the water, not to the wave, so it is left behind as the crest
        runs on. The sea repeats, so its past does too, and the film still loops."""
        old = np.zeros((N, N), np.float32)
        for i in range(int(3 * last / step)):
            ago = i * step
            key = round(((t - ago) % SECONDS) * 3000) % (SECONDS * 3000)
            if key not in self.broke:
                j = self.at(key / 3000)[3]
                self.broke[key] = np.clip((start - j) / soft, 0, 1).astype(np.float16)
            rise = min(1.0, (ago + 0.12) / 0.3)  # a cap opens up, it does not pop
            old = np.maximum(old, self.broke[key] * rise * math.exp(-ago / last))
        return old

    def ride(self, z, length=52, beam=14):
        """Heave (m), pitch and roll (degrees) of a hull over the origin."""
        gx, gy = np.meshgrid(self.grid, self.grid, indexing='ij')
        m = (np.abs(gx) < length / 2) & (np.abs(gy) < beam)
        X = np.column_stack([np.ones(m.sum()), gx[m], gy[m]])
        a, b, c = np.linalg.lstsq(X, z[m], rcond=None)[0]
        return a, math.degrees(math.atan(b)), math.degrees(math.atan(c))


# ---------- materials ----------

def nodes(mat):
    return mat.node_tree.nodes, mat.node_tree.links


def paint(name, color, rough=0.45, metal=0.0, wear=0.25, rust=0.0, emit=0.0, scale=0.35, bump=0.0):
    """Painted steel: uneven, a little dirty, rust running down if asked."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    n, l = nodes(mat)
    b = n['Principled BSDF']
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    co = n.new('ShaderNodeTexCoord')
    noise = n.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = scale
    noise.inputs['Detail'].default_value = 8
    l.new(co.outputs['Object'], noise.inputs['Vector'])
    ramp = n.new('ShaderNodeMapRange')
    ramp.inputs['From Min'].default_value, ramp.inputs['From Max'].default_value = 0.3, 0.75
    l.new(noise.outputs['Fac'], ramp.inputs['Value'])
    ramp.inputs['To Min'].default_value, ramp.inputs['To Max'].default_value = 1 - wear, 1 + wear * 0.4
    mul = n.new('ShaderNodeVectorMath')
    mul.operation = 'SCALE'
    mul.inputs[0].default_value = color
    l.new(ramp.outputs[0], mul.inputs['Scale'])
    last = mul.outputs[0]
    if rust:
        streak = n.new('ShaderNodeTexNoise')
        stretch = n.new('ShaderNodeVectorMath')
        stretch.operation = 'MULTIPLY'
        stretch.inputs[1].default_value = (1.3, 1.3, 0.10)
        l.new(co.outputs['Object'], stretch.inputs[0])
        l.new(stretch.outputs[0], streak.inputs['Vector'])
        streak.inputs['Detail'].default_value = 6
        lim = n.new('ShaderNodeMapRange')
        lim.inputs['From Min'].default_value, lim.inputs['From Max'].default_value = 0.60 - rust * 0.12, 0.78
        l.new(streak.outputs['Fac'], lim.inputs['Value'])
        mix = n.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        l.new(lim.outputs[0], mix.inputs[0])
        l.new(last, mix.inputs[6])
        mix.inputs[7].default_value = (0.12, 0.045, 0.02, 1)
        last = mix.outputs[2]
    l.new(last, b.inputs['Base Color'])
    if bump:
        wave = n.new('ShaderNodeTexWave')
        wave.inputs['Scale'].default_value = bump
        wave.wave_profile = 'SIN'
        l.new(co.outputs['Object'], wave.inputs['Vector'])
        bn = n.new('ShaderNodeBump')
        bn.inputs['Distance'].default_value = 0.10
        l.new(wave.outputs['Fac'], bn.inputs['Height'])
        l.new(bn.outputs[0], b.inputs['Normal'])
    if emit:
        b.inputs['Emission Color'].default_value = (*color, 1)
        b.inputs['Emission Strength'].default_value = emit
    return mat


RUST, DARK_RUST = (0.17, 0.055, 0.018), (0.055, 0.020, 0.010)


def weathered(name, color, ship, kind='steel', rough=0.5, age=1.0):
    """Paint that has been to sea for years. Dirt is placed by where it is on the ship:

    hull    rust running from the scuppers and the anchor, repainted patches, fender
            scuffs, plates dished in between the frames, salt and weed at the waterline
    house   rust and dirt running from under each deck edge
    funnel  soot from the top down
    box     each one its own fading, dirt, scrapes and rusty edges
    """
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    n, l = nodes(mat)
    b = n['Principled BSDF']

    def put(v, socket):
        if isinstance(v, bpy.types.NodeSocket):
            l.new(v, socket)
        elif isinstance(v, tuple) and len(v) == 3 and socket.type == 'RGBA':
            socket.default_value = (*v, 1)
        else:
            socket.default_value = v

    def m(op, a, b=0.0, clamp=False):
        q = n.new('ShaderNodeMath')
        q.operation, q.use_clamp = op, clamp
        put(a, q.inputs[0])
        put(b, q.inputs[1])
        return q.outputs[0]

    def ramp(v, lo, hi, a=0.0, b=1.0):
        q = n.new('ShaderNodeMapRange')
        q.interpolation_type = 'SMOOTHSTEP'
        for i, x in enumerate((v, lo, hi, a, b)):
            put(x, q.inputs[i])
        return q.outputs[0]

    def noise(vec, stretch=(1, 1, 1), scale=1.0, detail=5, rough=0.6):
        s = n.new('ShaderNodeVectorMath')
        s.operation = 'MULTIPLY'
        put(vec, s.inputs[0])
        s.inputs[1].default_value = stretch
        q = n.new('ShaderNodeTexNoise')
        q.inputs['Scale'].default_value = scale
        q.inputs['Detail'].default_value = detail
        q.inputs['Roughness'].default_value = rough
        l.new(s.outputs[0], q.inputs['Vector'])
        return q.outputs['Fac']

    def mix(f, a, b, how='MIX'):
        q = n.new('ShaderNodeMix')
        q.data_type, q.blend_type = 'RGBA', how
        put(f, q.inputs[0])
        put(a, q.inputs[6])
        put(b, q.inputs[7])
        return q.outputs[2]

    def rand(v):
        q = n.new('ShaderNodeTexWhiteNoise')
        q.noise_dimensions = '1D'
        put(v, q.inputs['W'])
        return q.outputs['Value']

    where = n.new('ShaderNodeTexCoord')
    where.object = ship  # places on the ship, whichever part this is
    at = where.outputs['Object']
    xyz = n.new('ShaderNodeSeparateXYZ')
    l.new(at, xyz.inputs[0])
    x, y, z = xyz.outputs
    times = lambda *v: v[0] if len(v) == 1 else m('MULTIPLY', v[0], times(*v[1:]))

    blotch = noise(at, scale=0.22, detail=6)
    grain = noise(at, scale=2.6, detail=6, rough=0.7)
    runs = noise(at, (2.2, 2.2, 0.10), detail=5)       # everything that runs, runs down
    fine = noise(at, (6.0, 6.0, 0.22), detail=3)
    c = mix(ramp(blotch, 0.35, 0.68, 0.0, 0.34 * age), color, tuple(v * 0.45 + 0.13 for v in color))   # chalky, faded
    c = mix(ramp(grain, 0.42, 0.72, 0.0, 0.30 * age), c, tuple(v * 0.45 for v in color))
    rust = 0.0
    height = m('MULTIPLY', grain, 0.03)

    if kind == 'hull':
        # patches touched up with whatever paint was aboard: plates of 5.3 by 1.9 m
        cell = m('ADD', m('FLOOR', m('DIVIDE', m('ADD', x, 200), 5.3)), m('MULTIPLY', m('FLOOR', m('DIVIDE', m('ADD', z, 20), 1.9)), 37.0))
        pick = rand(cell)
        c = mix(times(m('GREATER_THAN', pick, 0.80), ramp(grain, 0.30, 0.42), 0.55), c, tuple(v * 1.7 + 0.012 for v in color))
        c = mix(times(m('LESS_THAN', pick, 0.14), 0.45), c, tuple(v * 0.5 for v in color))
        # plates dished between frames, and the welds round them
        rib = m('ABSOLUTE', m('SINE', m('MULTIPLY', x, math.pi / 2.1)))
        row = m('ABSOLUTE', m('SINE', m('MULTIPLY', z, math.pi / 1.9)))
        dish = m('MULTIPLY', m('MULTIPLY', rib, row), ramp(noise(at, scale=0.13, detail=2), 0.35, 0.65, 0.25, 1.0))
        height = m('ADD', height, m('MULTIPLY', dish, -0.09))
        seam = m('MAXIMUM', ramp(m('ABSOLUTE', m('SUBTRACT', m('FRACT', m('DIVIDE', m('ADD', x, 200), 5.3)), 0.5)), 0.488, 0.498), 0.0)
        c = mix(times(seam, 0.4), c, DARK_RUST)
        # rust below each scupper, some long, some short
        part = m('DIVIDE', m('ADD', x, 200), 6.35)
        lot, off = rand(m('FLOOR', part)), m('MULTIPLY', m('ABSOLUTE', m('SUBTRACT', m('FRACT', part), 0.5)), 6.35)
        fall = m('SUBTRACT', 4.7, z)
        wide = m('ADD', 0.22, m('MULTIPLY', fall, 0.10))
        drip = times(ramp(m('ADD', off, m('MULTIPLY', m('SUBTRACT', fine, 0.5), 0.9)), wide, 0.02),
                     ramp(m('DIVIDE', fall, m('ADD', 1.4, m('MULTIPLY', lot, 4.0))), 1.0, 0.1), ramp(lot, 0.05, 0.5, 0.45, 1.0))
        # the anchor drags and weeps
        weep = times(ramp(m('ADD', m('ABSOLUTE', m('SUBTRACT', x, 40.0)), m('MULTIPLY', m('SUBTRACT', fine, 0.5), 2.0)), 1.5, 0.2), ramp(z, 6.4, 5.4), ramp(z, -0.5, 3.0, 0.4, 1.0))
        general = times(ramp(runs, 0.57, 0.72), ramp(blotch, 0.42, 0.60), 0.8)
        rust = m('MAXIMUM', m('MAXIMUM', drip, weep), general)
        # bare steel and primer where tugs and quays have rubbed
        band = times(ramp(z, 1.6, 2.3), ramp(z, 4.3, 3.6))
        scuff = times(band, ramp(noise(at, (0.16, 0.16, 3.2), detail=5), 0.55, 0.66), ramp(noise(at, scale=0.09, detail=1), 0.42, 0.55))
        c = mix(times(scuff, 0.75), c, (0.012, 0.012, 0.013))
        flake = times(ramp(noise(at, (0.7, 0.7, 1.0), scale=1.3, detail=7, rough=0.72), 0.60, 0.64), ramp(z, 5.5, 0.5, 0.35, 1.0))
        c = mix(times(flake, 0.8), c, (0.20, 0.075, 0.045))
        # the waterline: dried salt above, weed and slime where she is always wet
        tide = m('ADD', z, m('MULTIPLY', m('SUBTRACT', runs, 0.5), 1.6))
        c = mix(times(ramp(tide, 0.5, 0.9), ramp(tide, 2.6, 1.0), 0.30), c, (0.42, 0.42, 0.38))
        c = mix(times(ramp(tide, 0.55, -0.4), 0.42), c, (0.035, 0.040, 0.016))
    elif kind == 'house':
        level = m('FRACT', m('DIVIDE', m('SUBTRACT', z, 8.23), 2.65))   # 1 just under a deck edge
        under = ramp(level, 0.25, 0.98)
        rust = m('MAXIMUM', times(under, ramp(runs, 0.52, 0.66), 0.9), times(ramp(fine, 0.66, 0.74), under, 0.8))
        c = mix(times(ramp(m('ADD', runs, m('MULTIPLY', under, 0.10)), 0.44, 0.70), 0.42), c, (0.20, 0.17, 0.12))
        c = mix(times(ramp(z, 19.0, 6.0), ramp(x, -33.0, -40.0), 0.35), c, (0.10, 0.09, 0.08))  # soot that blew back
    elif kind == 'funnel':
        rust = times(ramp(runs, 0.52, 0.66), 0.8)
        c = mix(ramp(m('ADD', z, m('MULTIPLY', m('SUBTRACT', runs, 0.5), 7.0)), 12.5, 17.5, 0.0, 0.88), c, (0.012, 0.011, 0.010))
    elif kind == 'box':
        info = n.new('ShaderNodeObjectInfo')
        lot = info.outputs['Random']
        c = mix(m('MULTIPLY', lot, 0.34 * age), c, tuple(v * 0.40 + 0.12 for v in color))  # years of sun
        shade = n.new('ShaderNodeHueSaturation')
        put(m('ADD', 0.45, m('MULTIPLY', rand(m('MULTIPLY', lot, 91.0)), 0.60)), shade.inputs['Value'])
        put(c, shade.inputs['Color'])
        c = shade.outputs['Color']
        g = n.new('ShaderNodeSeparateXYZ')
        l.new(where.outputs['Generated'], g.inputs[0])
        edge = lambda v, w: ramp(m('ABSOLUTE', m('SUBTRACT', v, 0.5)), 0.5 - w, 0.5)
        rim = m('MAXIMUM', edge(g.outputs[2], 0.10), edge(g.outputs[0], 0.045))
        bad = ramp(rand(m('MULTIPLY', lot, 37.0)), 0.45, 1.0, 0.25, 1.0)
        rust = m('MAXIMUM', times(rim, ramp(grain, 0.44, 0.60), bad), times(ramp(g.outputs[2], 0.1, 1.0), ramp(runs, 0.54, 0.68), bad))
        c = mix(times(ramp(runs, 0.45, 0.7), 0.35), c, (0.07, 0.06, 0.05))
        # corrugated steel, with a dent or two
        wave = m('SINE', m('MULTIPLY', x, 2 * math.pi / 0.56))
        height = m('ADD', m('MULTIPLY', wave, 0.035), m('MULTIPLY', ramp(noise(at, scale=0.45, detail=1), 0.60, 0.80), -0.10))
        c = mix(ramp(wave, -0.2, -1.0, 0.0, 0.45), c, tuple(v * 0.35 for v in color))
    else:
        rust = times(ramp(grain, 0.50, 0.66), ramp(blotch, 0.35, 0.6), 0.9)

    rusty = mix(ramp(grain, 0.35, 0.65), RUST, DARK_RUST)
    c = mix(m('MULTIPLY', rust, min(1.0, 0.85 * age), True), c, rusty)
    put(c, b.inputs['Base Color'])
    put(m('ADD', rough, m('MULTIPLY', rust, 0.35), True), b.inputs['Roughness'])
    bn = n.new('ShaderNodeBump')
    bn.inputs['Distance'].default_value = 1.0
    bn.inputs['Strength'].default_value = 0.8
    put(height, bn.inputs['Height'])
    l.new(bn.outputs[0], b.inputs['Normal'])
    return mat


def water(deep=(0.004, 0.030, 0.042), shallow=(0.012, 0.13, 0.14)):
    mat = bpy.data.materials.new('water')
    mat.use_nodes = True
    n, l = nodes(mat)
    b = n['Principled BSDF']
    b.inputs['Roughness'].default_value = 0.055
    b.inputs['IOR'].default_value = 1.333
    att = n.new('ShaderNodeAttribute')
    att.attribute_name = 'crest'
    mix = n.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.inputs[6].default_value, mix.inputs[7].default_value = (*deep, 1), (*shallow, 1)
    l.new(att.outputs['Fac'], mix.inputs[0])
    # ripples too small for the mesh. The fourth dimension runs in a circle, so they loop too.
    geo = n.new('ShaderNodeNewGeometry')
    ripple = n.new('ShaderNodeTexNoise')
    ripple.noise_dimensions = '4D'
    ripple.name = 'ripple'
    ripple.inputs['Scale'].default_value = 0.85
    ripple.inputs['Detail'].default_value = 7
    ripple.inputs['Roughness'].default_value = 0.62
    l.new(geo.outputs['Position'], ripple.inputs['Vector'])
    bn = n.new('ShaderNodeBump')
    bn.inputs['Strength'].default_value = 0.55
    bn.inputs['Distance'].default_value = 0.32
    l.new(ripple.outputs['Fac'], bn.inputs['Height'])
    l.new(bn.outputs[0], b.inputs['Normal'])
    # foam where the surface folds, and around the hull
    foam = n.new('ShaderNodeAttribute')
    foam.attribute_name = 'foam'
    lace = n.new('ShaderNodeTexNoise')
    lace.inputs['Scale'].default_value = 0.9
    lace.inputs['Detail'].default_value = 9
    lace.inputs['Roughness'].default_value = 0.7
    # the pattern is fixed to the water, so take off how far the wave has carried it
    drift = n.new('ShaderNodeAttribute')
    drift.attribute_name = 'drift'
    rest = n.new('ShaderNodeVectorMath')
    rest.operation = 'SUBTRACT'
    l.new(geo.outputs['Position'], rest.inputs[0])
    l.new(drift.outputs['Vector'], rest.inputs[1])
    l.new(rest.outputs[0], lace.inputs['Vector'])
    # the sea is one tile laid over and over: gusts, bigger than a tile, hide it
    gust = n.new('ShaderNodeTexNoise')
    gust.inputs['Scale'].default_value = 0.011
    gust.inputs['Detail'].default_value = 3
    l.new(rest.outputs[0], gust.inputs['Vector'])
    gusts = n.new('ShaderNodeMapRange')
    gusts.inputs['From Min'].default_value, gusts.inputs['From Max'].default_value = 0.36, 0.60
    gusts.inputs['To Min'].default_value, gusts.inputs['To Max'].default_value = 0.45, 1.0
    l.new(gust.outputs['Fac'], gusts.inputs['Value'])
    blown = n.new('ShaderNodeMath')
    blown.operation = 'MULTIPLY'
    l.new(foam.outputs['Fac'], blown.inputs[0])
    l.new(gusts.outputs[0], blown.inputs[1])
    clock = n.new('ShaderNodeValue')
    clock.name = 'clock'
    add = n.new('ShaderNodeMath')
    add.operation = 'MULTIPLY_ADD'
    l.new(blown.outputs[0], add.inputs[0])
    add.inputs[1].default_value = 1.0
    l.new(lace.outputs['Fac'], add.inputs[2])
    lim = n.new('ShaderNodeMapRange')
    lim.inputs['From Min'].default_value, lim.inputs['From Max'].default_value = 0.80, 1.06

    def calc(op, a, b=0.0, clamp=False):
        q = n.new('ShaderNodeMath')
        q.operation, q.use_clamp = op, clamp
        for i, v in enumerate((a, b)):
            if isinstance(v, (int, float)):
                q.inputs[i].default_value = v
            else:
                l.new(v, q.inputs[i])
        return q.outputs[0]
    # white water along the hull and a wake astern (the ship lies along x, 92 by 15 m)
    turn = n.new('ShaderNodeVectorRotate')
    turn.rotation_type = 'Z_AXIS'
    turn.inputs['Angle'].default_value = math.radians(7)
    l.new(geo.outputs['Position'], turn.inputs[0])
    xyz = n.new('ShaderNodeSeparateXYZ')
    l.new(turn.outputs[0], xyz.inputs[0])
    x, y = xyz.outputs[0], calc('ABSOLUTE', xyz.outputs[1])
    ahead = calc('MAXIMUM', calc('SUBTRACT', x, 12.0), 0.0)
    side = calc('SUBTRACT', y, calc('SUBTRACT', 7.4, calc('MULTIPLY', calc('POWER', ahead, 2.0), 0.0056)))
    along = calc('MULTIPLY', calc('LESS_THAN', x, 48.5), calc('GREATER_THAN', x, -47.0))
    skirt = calc('MULTIPLY', along, calc('SUBTRACT', 0.62, calc('MULTIPLY', calc('MAXIMUM', side, 0.0), 0.17), True))
    behind = calc('MAXIMUM', calc('SUBTRACT', -45.0, x), 0.0)
    trail = calc('MULTIPLY', calc('GREATER_THAN', behind, 0.01), calc('SUBTRACT', calc('SUBTRACT', 0.60, calc('MULTIPLY', behind, 0.0045)), calc('MULTIPLY', calc('MAXIMUM', calc('SUBTRACT', y, 5.0), 0.0), 0.10), True))
    wake = n.new('ShaderNodeValue')  # set to 0 where there is no ship
    wake.name, wake.outputs[0].default_value = 'wake', 1.0
    # the bow throws water aside: thick at the stem, a line that spreads aft
    aft = calc('MAXIMUM', calc('SUBTRACT', 46.0, x), 0.0)
    line = calc('ABSOLUTE', calc('SUBTRACT', side, calc('MULTIPLY', aft, 0.13)))
    thrown = calc('MULTIPLY', along, calc('SUBTRACT', calc('SUBTRACT', 0.80, calc('MULTIPLY', aft, 0.0085)), calc('MULTIPLY', line, 0.30), True))
    # its foam streams aft. Two copies, each sliding 5 s and fading in and out, so it loops
    flow = []
    for shift in (0.0, 0.5):
        phase = calc('FRACT', calc('ADD', calc('DIVIDE', clock.outputs[0], 5.0), shift))
        move = n.new('ShaderNodeCombineXYZ')
        l.new(calc('ADD', calc('MULTIPLY', phase, 17.0), shift * 90), move.inputs[0])
        slid = n.new('ShaderNodeVectorMath')
        l.new(turn.outputs[0], slid.inputs[0])
        l.new(move.outputs[0], slid.inputs[1])
        churn = n.new('ShaderNodeTexNoise')
        churn.inputs['Scale'].default_value = 0.55
        churn.inputs['Detail'].default_value = 8
        churn.inputs['Roughness'].default_value = 0.68
        l.new(slid.outputs[0], churn.inputs['Vector'])
        flow.append(calc('MULTIPLY', churn.outputs['Fac'], calc('SUBTRACT', 1.0, calc('ABSOLUTE', calc('SUBTRACT', calc('MULTIPLY', phase, 2.0), 1.0)))))
    hers = calc('ADD', calc('ADD', flow[0], flow[1]), calc('MAXIMUM', calc('MAXIMUM', skirt, trail), thrown))
    l.new(calc('MAXIMUM', add.outputs[0], calc('MULTIPLY', wake.outputs[0], hers)), lim.inputs['Value'])
    white = n.new('ShaderNodeBsdfDiffuse')
    white.inputs['Color'].default_value = (0.78, 0.83, 0.85, 1)
    ms = n.new('ShaderNodeMixShader')
    l.new(mix.outputs[2], b.inputs['Base Color'])
    l.new(lim.outputs[0], ms.inputs[0])
    l.new(b.outputs[0], ms.inputs[1])
    l.new(white.outputs[0], ms.inputs[2])
    l.new(ms.outputs[0], n['Material Output'].inputs[0])
    return mat


# ---------- objects ----------

def add_mesh(name, verts, faces, mat=None, smooth=False, parent=None):
    m = bpy.data.meshes.new(name)
    m.from_pydata([tuple(map(float, v)) for v in verts], [], faces)
    m.update()
    o = bpy.data.objects.new(name, m)
    bpy.context.scene.collection.objects.link(o)
    if mat:
        for x in (mat if isinstance(mat, list) else [mat]):
            m.materials.append(x)
    if smooth:
        m.polygons.foreach_set('use_smooth', [True] * len(m.polygons))
    if parent:
        o.parent = parent
    return o


def cube(x0, x1, y0, y1, z0, z1, mat, parent=None, bevel=0.0, name='box'):
    v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    c = ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
    v = [tuple(a - b for a, b in zip(p, c)) for p in v]
    o = add_mesh(name, v, [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)], mat, parent=parent)
    o.location = c
    if bevel:
        b = o.modifiers.new('b', 'BEVEL')
        b.width, b.segments = bevel, 2
    return o


def tube(points, r, mat, parent=None, name='tube', fill=8):
    c = bpy.data.curves.new(name, 'CURVE')
    c.dimensions, c.bevel_depth, c.bevel_resolution = '3D', r, fill // 4
    s = c.splines.new('POLY')
    s.points.add(len(points) - 1)
    for p, q in zip(s.points, points):
        p.co = (*q, 1)
    o = bpy.data.objects.new(name, c)
    bpy.context.scene.collection.objects.link(o)
    c.materials.append(mat)
    if parent:
        o.parent = parent
    return o


def ball(x, y, z, r, mat, parent=None, squash=1.0, seg=24):
    v, f = [], []
    for i in range(seg // 2 + 1):
        a = math.pi * i / (seg // 2)
        for j in range(seg):
            b = 2 * math.pi * j / seg
            v.append((r * math.sin(a) * math.cos(b), r * math.sin(a) * math.sin(b), r * math.cos(a) * squash))
    for i in range(seg // 2):
        for j in range(seg):
            f.append((i * seg + j, (i + 1) * seg + j, (i + 1) * seg + (j + 1) % seg, i * seg + (j + 1) % seg))
    o = add_mesh('ball', v, f, mat, smooth=True, parent=parent)
    o.location = (x, y, z)
    return o


def cylinder(x, y, z0, z1, r0, r1, mat, parent=None, seg=32, smooth=True):
    v = [(math.cos(2 * math.pi * j / seg) * r, math.sin(2 * math.pi * j / seg) * r, z) for r, z in ((r0, 0), (r1, z1 - z0)) for j in range(seg)]
    f = [(j, (j + 1) % seg, seg + (j + 1) % seg, seg + j) for j in range(seg)] + [tuple(range(seg))[::-1], tuple(range(seg, 2 * seg))]
    o = add_mesh('cyl', v, f, mat, parent=parent)
    if smooth:
        for p in o.data.polygons[:seg]:
            p.use_smooth = True
    o.location = (x, y, z0)
    return o


def hull_half(x, z):
    """Half the hull's breadth."""
    h = np.clip((z + 4.4) / 9, 0, 1)
    nose = 41.0 + 7.4 * h ** 1.5
    half = 7.4 * (1 - 0.16 * (1 - h) ** 4)
    if x > 17:
        half *= max(0.0, 1 - np.clip((x - 17) / (nose - 17), 0, 1) ** (2.0 + 0.9 * h)) ** (0.95 - 0.25 * h)
    if x < -34:
        half *= 1 - 0.32 * (1 - h) * np.clip((-34 - x) / 12, 0, 1)
    return half


def hull_mesh(mats, parent):
    """A 92 m cargo hull from cross sections: flared bow, square stern."""
    xs = np.concatenate([np.linspace(-46, -36, 8), np.linspace(-32, 18, 14), np.linspace(21, 48.5, 24)])
    zs = np.array([-4.4, -3.6, -2.2, -0.6, 0.55, 0.62, 1.8, 3.2, 4.6, 6.0, 7.6, 9.2])
    rows = []
    for x in xs:
        top = 4.7 + (3.9 * np.clip((x - 27) / 21, 0, 1) ** 1.2 if x > 27 else 0) + (1.0 * np.clip((-38 - x) / 8, 0, 1))
        ring = []
        for z in zs:
            zz = min(z, top)
            ring.append((x, hull_half(x, zz), zz))
        rows.append(ring)
    v, f, mi = [], [], []
    nz = len(zs)
    for side in (1, -1):
        base = len(v)
        for ring in rows:
            v += [(x, y * side, z) for x, y, z in ring]
        for i in range(len(rows) - 1):
            for j in range(nz - 1):
                a, b, c, d = base + i * nz + j, base + (i + 1) * nz + j, base + (i + 1) * nz + j + 1, base + i * nz + j + 1
                f.append((a, b, c, d) if side < 0 else (d, c, b, a))
                mi.append(1 if zs[j + 1] <= 0.6 else 0)
    n = len(rows) * nz
    for i in range(len(rows) - 1):  # deck
        a, b = i * nz + nz - 1, (i + 1) * nz + nz - 1
        f.append((a, b, n + b, n + a))
        mi.append(2)
    f += [tuple(range(0, nz)) + tuple(range(n + nz - 1, n - 1, -1))]
    mi.append(0)
    o = add_mesh('hull', v, f, mats, parent=parent)
    o.data.polygons.foreach_set('material_index', mi)
    for p, m in zip(o.data.polygons, mi):
        p.use_smooth = m < 2
    return o


def fittings(root, rng, white, dark, iron, galv, rope, hole, orange):
    """What a working ship carries, and what the work has done to it."""
    skin = lambda x, z, s: s * (hull_half(x, z) + 0.02)
    # rail along the main deck, a few stanchions knocked out of true
    for s in (-1, 1):
        posts = [(x, s * (hull_half(x, 4.7) - 0.12)) for x in np.arange(-26.5, 27, 1.9)]
        tops = [(x + rng.normal(0, 0.05), y + rng.normal(0, 0.07), 5.75 + rng.normal(0, 0.03)) for x, y in posts]
        for (x, y), t in zip(posts, tops):
            tube([(x, y, 4.65), t], 0.035, white, root)
        tube(tops, 0.035, white, root)
        tube([((p[0] + t[0]) / 2, (p[1] + t[1]) / 2, 5.2) for p, t in zip(posts, tops)], 0.025, white, root)
        # rubbing strake, dented, and the scuppers the rust runs from
        tube([(x, skin(x, 4.35, s) + s * rng.normal(0, 0.03), 4.35 + rng.normal(0, 0.03)) for x in np.arange(-45, 30, 2.5)], 0.13, iron, root)
        for i in range(-7, 5):
            x = (i + 0.5) * 6.35 - 200 % 6.35
            if -44 < x < 28:
                y = skin(x, 4.62, s)
                cube(x - 0.28, x + 0.28, y - 0.05, y + 0.05, 4.48, 4.72, hole, root)
        # draft marks at bow, midships and stern
        for x in (-43.5, 0.0, 37.0):
            for i in range(7):
                z = 0.9 + i * 0.45
                y = skin(x, z, s)
                cube(x - 0.16, x + 0.16, y - 0.03, y + 0.03, z, z + 0.2, white, root)
        # anchor, hauled up tight in its pipe
        ax, az = 40.0, 5.6
        ay = skin(ax, az, s)
        ball(ax, ay - s * 0.15, az + 0.55, 0.62, hole, root)
        tube([(ax, ay, az + 0.7), (ax, ay + s * 0.22, az - 1.0)], 0.17, iron, root)
        tube([(ax - 0.95, ay + s * 0.24, az - 0.25), (ax - 0.75, ay + s * 0.24, az - 0.95), (ax, ay + s * 0.22, az - 1.2), (ax + 0.75, ay + s * 0.24, az - 0.95), (ax + 0.95, ay + s * 0.24, az - 0.25)], 0.17, iron, root)
        # gangway stowed along the rail, with its net
        y = s * 7.25
        cube(-25.5, -14.5, y - 0.12, y + 0.12, 5.1, 5.65, galv, root)
        # coils of mooring line and bollards, fore and aft
        for x, z in ((34.0, 6.2), (36.5, 6.9), (-43.5, 5.2)):
            y = s * (hull_half(x, 4.7) - 1.1)
            for d in (-0.35, 0.35):
                cylinder(x + d, y, z, z + 0.8, 0.2, 0.22, iron, root, 12)
            tube([(x + 1.4 + 0.5 * math.cos(a), y + 0.5 * math.sin(a), z + 0.12 + a * 0.018) for a in np.arange(0, 25, 0.5)], 0.07, rope, root)
        # liferafts, a lifebuoy on each deck, floodlights, whip aerials
        for x in (-30.2, -31.9):
            cylinder(x, s * 7.0, 8.3, 9.4, 0.45, 0.45, white, root, 14)
        for z in (9.6, 12.3, 15.0):
            ball(-27.75, s * 5.0, z, 0.38, orange, root, 1.0).scale = (0.2, 1, 1)
        tube([(-37.4, s * 5.4, 22.7), (-37.4 + rng.normal(0, 0.15), s * 5.5, 28.0 + s)], 0.03, white, root)
        tube([(-33.5, 0, 30.5), (-28.6, s * 6.0, 22.8)], 0.02, dark, root)
        # stairs up the back of the house, zigzag
        for i in range(4):
            z = 8.3 + i * 2.65
            a, b = (-40.9, -39.7) if i % 2 else (-39.7, -40.9)
            for d in (0.0, 0.9):
                tube([(a, s * 4.6, z + d), (b, s * 4.6, z + 2.65 + d)], 0.05, galv, root)
        cube(-41.2, -39.4, s * 4.6 - 0.5, s * 4.6 + 0.5, 13.5, 13.6, galv, root)
        # air conditioners bolted on afterwards, and vents along the deck
        for x, z in ((-29.4, 10.7), (-37.1, 13.3), (-32.5, 16.0)):
            cube(x, x + 0.9, s * 6.0, s * 6.45, z - 0.25, z + 0.35, galv, root)
        for x in (-26.0, -25.0, 34.4):
            z = 4.7 if x < 0 else 6.2
            cylinder(x, s * 5.4, z, z + 1.5, 0.16, 0.16, galv, root, 10)
            ball(x, s * 5.4, z + 1.55, 0.32, galv, root, 0.7, 12)
    # lashing bridges between the bays, with their rods
    for bay in range(10):
        x = -23.4 + bay * 6.35 - 0.15
        tall = 8.9 if bay in (0, 9) else 11.4
        for y in (-6.75, -3.95, 3.95, 6.75):
            cube(x - 0.07, x + 0.07, y - 0.07, y + 0.07, 4.7, tall, iron, root)
        cube(x - 0.10, x + 0.10, -6.8, 6.8, 8.75, 8.88, galv, root)
        for s in (-1, 1):
            if 0 < bay < 9:
                for side in (-1, 1):
                    tube([(x, s * 6.72, 6.1), (x + side * 2.4, s * 6.50, 8.7)], 0.03, galv, root)
    # hatch covers show as a joint along the coaming
    for x in np.arange(-24, 34, 6.35):
        cube(x - 0.05, x + 0.05, -6.68, 6.68, 4.7, 6.1, iron, root)
    # uptakes out of the funnel, uneven and burnt
    for x, y, h, r in ((-43.9, -0.8, 19.6, 0.36), (-43.2, 0.7, 19.9, 0.40), (-42.6, -0.2, 19.1, 0.20), (-42.5, 1.1, 19.0, 0.16)):
        cylinder(x, y, 18.3, h, r, r, hole, root, 14)
    # stores crane abaft the house, ladder up the mast, an ensign frayed by the wind
    cylinder(-40.4, -5.0, 8.2, 12.2, 0.28, 0.22, orange, root, 14)
    tube([(-40.4, -5.0, 12.0), (-44.6, -5.6, 13.6)], 0.14, orange, root)
    tube([(-44.6, -5.6, 13.5), (-44.6, -5.6, 10.4)], 0.025, dark, root)
    for z in np.arange(23, 30, 0.6):
        tube([(-33.9, -0.22, z), (-33.9, 0.22, z)], 0.025, galv, root)
    tube([(-45.6, 0, 5.6), (-46.6, 0, 9.4)], 0.05, white, root)


def cargo_ship(lights=0.0, seed=5):
    root = bpy.data.objects.new('ship', None)
    bpy.context.scene.collection.objects.link(root)
    rng = np.random.default_rng(seed)
    navy = weathered('navy', (0.018, 0.055, 0.10), root, 'hull', 0.42)
    red = weathered('antifouling', (0.20, 0.036, 0.026), root, 'hull', 0.62)
    deck = weathered('deck', (0.10, 0.035, 0.028), root, 'steel', 0.8)
    white = weathered('white', (0.60, 0.59, 0.54), root, 'house', 0.48)
    funnel = weathered('funnel', (0.018, 0.055, 0.10), root, 'funnel', 0.5)
    band = weathered('band', (0.60, 0.59, 0.54), root, 'funnel', 0.5)
    dark = weathered('dark', (0.03, 0.035, 0.04), root, 'steel', 0.6)
    iron = weathered('iron', (0.05, 0.028, 0.02), root, 'steel', 0.85)
    galv = weathered('galv', (0.20, 0.20, 0.19), root, 'steel', 0.6)
    rope = paint('rope', (0.30, 0.24, 0.14), 0.95, wear=0.5, scale=3)
    hole = paint('hole', (0.004, 0.004, 0.005), 0.9, wear=0)
    glass = paint('glass', (0.012, 0.02, 0.025), 0.06, wear=0.05)
    orange = paint('orange', (0.55, 0.12, 0.02), 0.4)
    lamp = paint('lamp', (1.0, 0.78, 0.45), emit=lights * 5, wear=0) if lights else glass
    hull_mesh([navy, red, deck], root)
    # hatch coaming and boxes: 11 bays, 5 across, up to 4 high
    cube(-24, 33, -6.6, 6.6, 4.6, 6.1, dark, root)
    pal = [(0.30, 0.045, 0.03), (0.02, 0.10, 0.22), (0.05, 0.16, 0.12), (0.38, 0.13, 0.03), (0.40, 0.40, 0.38), (0.10, 0.11, 0.13), (0.03, 0.20, 0.28), (0.34, 0.24, 0.05), (0.20, 0.06, 0.08)]
    boxes = [weathered(f'box{i}', c, root, 'box', 0.55) for i, c in enumerate(pal)]
    for bay in range(9):
        x0 = -23.4 + bay * 6.35
        tall = [3, 4, 4, 4, 3, 4, 4, 3, 2][bay]
        for col in range(5):
            y0 = -6.4 + col * 2.57
            for k in range(tall - (rng.random() < 0.28)):
                sx, sy = rng.normal(0, 0.05), rng.normal(0, 0.03)  # nobody lands a box dead square
                z0 = 6.15 + k * 2.62
                cube(x0 + sx, x0 + sx + 6.05, y0 + sy, y0 + sy + 2.44, z0, z0 + 2.55, boxes[rng.integers(len(boxes))], root, 0.05)
    # accommodation aft
    cube(-41, -27.5, -6.8, 6.8, 4.6, 8.2, white, root, 0.08)
    cube(-39.5, -28, -6.0, 6.0, 8.2, 19.4, white, root, 0.08)
    cube(-38.8, -27.4, -8.4, 8.4, 19.4, 19.75, white, root, 0.04)
    cube(-37.8, -28.4, -6.2, 6.2, 19.75, 22.7, white, root, 0.1)
    cube(-38, -28.2, -6.35, 6.35, 20.7, 22.0, glass if not lights else lamp, root)
    for f in range(4):
        z = 9.3 + f * 2.65
        cube(-39.8, -27.7, -6.25, 6.25, z - 1.05, z - 0.93, white, root)
        for i in range(7):
            on = lights and rng.random() < 0.6
            cube(-38.6 + i * 1.5, -37.9 + i * 1.5, -6.06, 6.06, z, z + 0.85, lamp if on else glass, root)
    for z in (11.8, 14.4, 17.1, 19.9, 22.9):  # rails
        for s in (-1, 1):
            y = s * (8.3 if z > 19 and z < 21 else 6.2)
            tube([(-39.6, y, z + 0.6), (-27.9, y, z + 0.6)], 0.035, white, root)
            tube([(-39.6, y, z + 0.3), (-27.9, y, z + 0.3)], 0.025, white, root)
    # funnel, mast, scanners, satellite domes, lifeboat
    cube(-45, -41.6, -2.4, 2.4, 5, 17.6, funnel, root, 0.35)
    cube(-45.05, -41.55, -2.45, 2.45, 13.4, 15.2, band, root, 0.35)
    cube(-44.6, -42, -1.8, 1.8, 17.6, 18.5, dark, root, 0.2)
    cylinder(-33.5, 0, 22.7, 31.5, 0.42, 0.20, white, root)
    for z, w in ((26.0, 2.5), (28.4, 1.8)):
        cube(-33.7, -33.3, -w, w, z, z + 0.28, white, root)
        cube(-34.2, -33.9, -w * 0.9, w * 0.9, z + 0.5, z + 0.8, white, root)
    ball(-36.4, 3.4, 24.6, 1.45, white, root)
    ball(-36.4, -3.4, 24.6, 1.45, white, root)
    ball(-31, 4.2, 23.8, 0.8, white, root)
    for s in (-1, 1):
        cylinder(-36.4, 3.4 * s, 22.7, 23.6, 0.6, 0.6, white, root)
        ball(-33.8, 7.5 * s, 11.7, 1.35, orange, root, 0.8).scale = (2.6, 1, 1)
        for x in (-36, -31.6):
            tube([(x, 6 * s, 14.6), (x, 7.6 * s, 14.9), (x, 7.6 * s, 12.6)], 0.10, white, root)
    # foremast, bow rail, anchor windlass
    cylinder(40.5, 0, 7.6, 17, 0.28, 0.16, white, root)
    cube(40.3, 40.7, -1.4, 1.4, 14.4, 14.6, white, root)
    cube(35.5, 39.5, -2.8, 2.8, 7.2, 8.8, dark, root, 0.2)
    edge = [(x, y, z) for x, y, z in ((33.5, 6.2, 6.1), (37, 5.6, 7.0), (41, 4.3, 8.0), (45, 2.5, 8.6), (47.8, 0.6, 8.7))]
    for s in (-1, 1):
        for up in (0.5, 1.0):
            tube([(x, y * s, z + up) for x, y, z in edge], 0.035, white, root)
        for x, y, z in edge:
            tube([(x, y * s, z), (x, y * s, z + 1.0)], 0.03, white, root)
    fittings(root, rng, white=white, dark=dark, iron=iron, galv=galv, rope=rope, hole=hole, orange=orange)
    if lights:
        for p, c in (((-33.5, 0, 31.7), (1, 0.95, 0.85)), ((40.5, 0, 17.1), (1, 0.95, 0.85)), ((-33, -8.5, 20.4), (0.1, 1.0, 0.25))):
            ball(*p, 0.30, paint('nav', c, emit=lights * 40, wear=0), root)
        for x in np.linspace(-20, 30, 4):
            d = bpy.data.lights.new('deck', 'POINT')
            d.energy, d.color, d.shadow_soft_size = 1500 * lights, (1.0, 0.75, 0.45), 0.4
            o = bpy.data.objects.new('deck', d)
            o.parent = root
            o.location = (x, -9.5, 17)
            bpy.context.scene.collection.objects.link(o)
        d = bpy.data.lights.new('house', 'POINT')
        d.energy, d.color = 2600 * lights, (1.0, 0.78, 0.5)
        o = bpy.data.objects.new('house', d)
        o.parent = root
        o.location = (-25.5, -11, 14)
        bpy.context.scene.collection.objects.link(o)
    return root


# ---------- light ----------

SKIES = {
    #        sun height, bearing, sky, exposure, cloud cover, cloud tint, lamps
    'dawn': dict(sun=6.5, turn=62, sky=0.12, disc=0.35, cover=0.46, cloud=(1.0, 0.72, 0.58), lamps=0.3, ev=0.3),
    'day': dict(sun=34, turn=-140, sky=0.075, disc=0.55, cover=0.50, cloud=(1.0, 1.0, 1.0), lamps=0, ev=0.15),
    'dusk': dict(sun=1.6, turn=26, sky=0.15, disc=0.16, cover=0.44, cloud=(0.95, 0.40, 0.26), lamps=0.55, ev=0.25),
    'night': dict(sun=None, turn=28, sky=1.0, disc=0, cover=0.55, cloud=(0.10, 0.13, 0.20), lamps=1.0, ev=0.9),
}


def heavens(kind):
    k = SKIES[kind]
    s = bpy.context.scene
    w = bpy.data.worlds.new('sky')
    s.world = w
    w.use_nodes = True
    n, l = w.node_tree.nodes, w.node_tree.links
    bg = n['Background']
    co = n.new('ShaderNodeTexCoord')
    sep = n.new('ShaderNodeSeparateXYZ')
    l.new(co.outputs['Generated'], sep.inputs[0])

    def math_node(op, a, b=None, clamp=False):
        q = n.new('ShaderNodeMath')
        q.operation, q.use_clamp = op, clamp
        for i, v in enumerate((a, b)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                q.inputs[i].default_value = v
            else:
                l.new(v, q.inputs[i])
        return q.outputs[0]
    if k['sun'] is not None:
        sky = n.new('ShaderNodeTexSky')
        sky.sky_type = 'MULTIPLE_SCATTERING'
        sky.sun_elevation, sky.sun_rotation = math.radians(k['sun']), math.radians(k['turn'])
        sky.sun_intensity = k['disc']
        sky.sun_size = math.radians(0.8)
        up = n.new('ShaderNodeVectorMath')
        up.operation = 'SCALE'
        up.inputs['Scale'].default_value = k['sky']
        l.new(sky.outputs[0], up.inputs[0])
        base = up.outputs[0]
    else:
        ramp = n.new('ShaderNodeValToRGB')
        ramp.color_ramp.elements[0].color = (0.020, 0.034, 0.060, 1)
        ramp.color_ramp.elements[1].color = (0.0025, 0.005, 0.014, 1)
        ramp.color_ramp.elements[1].position = 0.55
        l.new(math_node('ABSOLUTE', sep.outputs['Z']), ramp.inputs[0])
        stars = n.new('ShaderNodeTexVoronoi')
        stars.inputs['Scale'].default_value = 210
        l.new(co.outputs['Generated'], stars.inputs['Vector'])
        dot = math_node('LESS_THAN', stars.outputs['Distance'], 0.075)
        pick = n.new('ShaderNodeSeparateColor')
        l.new(stars.outputs['Color'], pick.inputs[0])
        bright = math_node('MULTIPLY', math_node('POWER', pick.outputs[0], 7.0), 1.1)
        lit = math_node('MULTIPLY', dot, bright)
        plus = n.new('ShaderNodeMix')
        plus.data_type, plus.blend_type = 'RGBA', 'ADD'
        plus.inputs[0].default_value = 1
        l.new(ramp.outputs[0], plus.inputs[6])
        comb = n.new('ShaderNodeCombineColor')
        for i in range(3):
            l.new(lit, comb.inputs[i])
        l.new(comb.outputs[0], plus.inputs[7])
        base = plus.outputs[2]
    # clouds on a flat layer overhead, thinning out towards the horizon haze
    div = math_node('ADD', math_node('MAXIMUM', sep.outputs['Z'], 0.0), 0.035)
    flat = n.new('ShaderNodeCombineXYZ')
    l.new(math_node('DIVIDE', sep.outputs['X'], div), flat.inputs[0])
    l.new(math_node('DIVIDE', sep.outputs['Y'], div), flat.inputs[1])
    fluff = n.new('ShaderNodeTexNoise')
    fluff.inputs['Scale'].default_value = 0.42
    fluff.inputs['Detail'].default_value = 11
    fluff.inputs['Roughness'].default_value = 0.56
    fluff.inputs['Distortion'].default_value = 0.25
    off = n.new('ShaderNodeVectorMath')
    off.inputs[1].default_value = (3.1, 7.7, 1.3)
    l.new(flat.outputs[0], off.inputs[0])
    l.new(off.outputs[0], fluff.inputs['Vector'])
    cover = n.new('ShaderNodeMapRange')
    cover.inputs['From Min'].default_value, cover.inputs['From Max'].default_value = k['cover'], k['cover'] + 0.22
    l.new(fluff.outputs['Fac'], cover.inputs['Value'])
    veil = math_node('MULTIPLY', cover.outputs[0], math_node('MULTIPLY', sep.outputs['Z'], 30.0, True))
    veil = math_node('MULTIPLY', veil, 0.86)
    mix = n.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    l.new(veil, mix.inputs[0])
    l.new(base, mix.inputs[6])
    level = {'dawn': 0.62, 'day': 0.95, 'dusk': 0.36, 'night': 0.085}[kind]
    thick = n.new('ShaderNodeMapRange')  # thick clouds are grayer below
    thick.inputs['From Min'].default_value, thick.inputs['From Max'].default_value = k['cover'] + 0.05, k['cover'] + 0.38
    thick.inputs['To Min'].default_value, thick.inputs['To Max'].default_value = level, level * 0.5
    l.new(fluff.outputs['Fac'], thick.inputs['Value'])
    tint = n.new('ShaderNodeVectorMath')
    tint.operation = 'SCALE'
    tint.inputs[0].default_value = k['cloud']
    l.new(thick.outputs[0], tint.inputs['Scale'])
    l.new(tint.outputs[0], mix.inputs[7])
    l.new(mix.outputs[2], bg.inputs[0])
    bg.inputs[1].default_value = 1.0
    if kind == 'night':
        d = bpy.data.lights.new('moon', 'SUN')
        d.energy, d.color, d.angle = 0.28, (0.72, 0.82, 1.0), math.radians(0.9)
        o = bpy.data.objects.new('moon', d)
        o.rotation_euler = (math.radians(48), 0, math.radians(-35))  # over the camera's shoulder
        s.collection.objects.link(o)
    s.view_settings.exposure = k['ev']
    return k


# ---------- the film ----------

def stage(kind, size=SIZE, samples=40, scale=1.0, threads=0, sea=None):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.cycles.device = 'CPU'
    s.cycles.samples, s.cycles.use_denoising = samples, True
    s.cycles.max_bounces, s.cycles.glossy_bounces, s.cycles.diffuse_bounces = 5, 4, 2
    s.cycles.sample_clamp_indirect = 4
    s.render.use_persistent_data = True
    s.render.resolution_x, s.render.resolution_y = round(size[0] * scale), round(size[1] * scale)
    s.view_settings.view_transform = 'AgX'
    s.view_settings.look = 'AgX - Medium High Contrast'
    if threads:
        s.render.threads_mode, s.render.threads = 'FIXED', threads
    k = heavens(kind)
    sea = sea or Sea()
    g = sea.grid
    gx, gy = np.meshgrid(g, g, indexing='ij')
    # one tile of water, closed at its far edges, laid out over and over
    n = N + 1
    idx = np.arange(n * n).reshape(n, n)
    faces = np.stack([idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]], -1).reshape(-1, 4)
    me = bpy.data.meshes.new('sea')
    me.vertices.add(n * n)
    me.loops.add(faces.size)
    me.polygons.add(len(faces))
    me.loops.foreach_set('vertex_index', faces.ravel())
    me.polygons.foreach_set('loop_start', np.arange(0, faces.size, 4))
    me.polygons.foreach_set('use_smooth', np.ones(len(faces), bool))
    me.attributes.new('foam', 'FLOAT', 'POINT')
    me.attributes.new('crest', 'FLOAT', 'POINT')
    me.attributes.new('drift', 'FLOAT_VECTOR', 'POINT')
    me.update()
    wet = water()
    me.materials.append(wet)
    wrap = lambda a: np.pad(a, ((0, 1), (0, 1)), mode='wrap')
    ax = np.append(g, TILE / 2)
    X, Y = np.meshgrid(ax, ax, indexing='ij')
    for i in range(-3, 4):
        for j in range(-2, 16):
            o = bpy.data.objects.new('sea', me)
            o.location = (i * TILE, j * TILE, 0)
            s.collection.objects.link(o)
    return s, k, sea, me, wet, wrap, X, Y


def pour(me, wet, sea, wrap, X, Y, t, caps=False):
    z, dx, dy, j = sea.at(t)
    foam = wrap(sea.foam(t)) if caps else np.clip((0.74 - wrap(j)) * 1.6, 0, 0.9)
    thick = 0.36 * foam ** 1.5 if caps else 0  # a breaking crest stands up: seen from low down, flat foam is nothing
    co = np.stack([X + wrap(dx), Y + wrap(dy), wrap(z) + thick], -1).astype(np.float32)
    me.vertices.foreach_set('co', co.ravel())
    me.attributes['drift'].data.foreach_set('vector', np.stack([wrap(dx), wrap(dy), wrap(z)], -1).astype(np.float32).ravel())
    me.attributes['foam'].data.foreach_set('value', foam.astype(np.float32).ravel())
    me.attributes['crest'].data.foreach_set('value', np.clip((wrap(z) - 0.2) / 4.6, 0, 1).astype(np.float32).ravel())
    me.update()
    a = 2 * math.pi * t / SECONDS
    wet.node_tree.nodes['ripple'].inputs['W'].default_value = 1.6 * math.sin(a)
    wet.node_tree.nodes['clock'].outputs[0].default_value = t
    return z


class BowWave:
    """The water she shoulders aside: a white ridge from the stem aft, tumbling as it goes."""
    TURN = math.radians(-7)

    def __init__(self):
        self.x = np.linspace(47.5, -47, 240)
        self.u = np.linspace(0, 1, 12)
        nx, nu = len(self.x), len(self.u)
        faces = [(i * nu + j, (i + 1) * nu + j, (i + 1) * nu + j + 1, i * nu + j + 1) for i in range(nx - 1) for j in range(nu - 1)]
        mat = bpy.data.materials.new('spray')
        mat.use_nodes = True
        n, l = nodes(mat)
        self.sides = []
        for s in (-1, 1):
            o = add_mesh('spray', np.zeros((nx * nu, 3)), faces, mat, smooth=True)
            o.data.attributes.new('white', 'FLOAT', 'POINT')
            o.rotation_euler[2] = self.TURN
            self.sides.append((s, o))
        b = n['Principled BSDF']
        b.inputs['Base Color'].default_value = (0.80, 0.85, 0.87, 1)
        b.inputs['Roughness'].default_value = 0.9
        a = n.new('ShaderNodeAttribute')
        a.attribute_name = 'white'
        # torn into froth, by a pattern that streams aft like the one in the wake
        self.clock = n.new('ShaderNodeValue')
        co = n.new('ShaderNodeTexCoord')

        def calc(op, *v):
            q = n.new('ShaderNodeMath')
            q.operation = op
            for i, w in enumerate(v):
                if isinstance(w, (int, float)):
                    q.inputs[i].default_value = w
                else:
                    l.new(w, q.inputs[i])
            return q.outputs[0]
        froth = []
        for shift in (0.0, 0.5):
            phase = calc('FRACT', calc('ADD', calc('DIVIDE', self.clock.outputs[0], 5.0), shift))
            move = n.new('ShaderNodeCombineXYZ')
            l.new(calc('MULTIPLY_ADD', phase, 25.0, shift * 90), move.inputs[0])
            slid = n.new('ShaderNodeVectorMath')
            l.new(co.outputs['Object'], slid.inputs[0])
            l.new(move.outputs[0], slid.inputs[1])
            tex = n.new('ShaderNodeTexNoise')
            tex.inputs['Scale'].default_value, tex.inputs['Detail'].default_value, tex.inputs['Roughness'].default_value = 1.1, 6, 0.7
            l.new(slid.outputs[0], tex.inputs['Vector'])
            froth.append(calc('MULTIPLY', tex.outputs['Fac'], calc('SUBTRACT', 1.0, calc('ABSOLUTE', calc('MULTIPLY_ADD', phase, 2.0, -1.0)))))
        torn = n.new('ShaderNodeMapRange')
        torn.inputs['From Min'].default_value, torn.inputs['From Max'].default_value = 0.78, 1.12
        l.new(calc('ADD', calc('ADD', froth[0], froth[1]), calc('MULTIPLY', a.outputs['Fac'], 0.62)), torn.inputs['Value'])
        l.new(calc('MULTIPLY', torn.outputs[0], calc('MINIMUM', calc('MULTIPLY', a.outputs['Fac'], 4.0), 1.0)), b.inputs['Alpha'])
        rng = np.random.default_rng(3)
        # ripples that run aft; each comes round a whole number of times in the film
        self.waves = [(rng.uniform(0.3, 2.0), rng.uniform(-2.5, 2.5), rng.uniform(0, 6.28)) for _ in range(26)]

    def tumble(self, x, v, t):
        base = 2 * math.pi / SECONDS
        out = 0
        for k, kv, p in self.waves:
            out = out + np.sin(k * x + kv * v + round(k * 5.0 / base) * base * t + p)
        return out / math.sqrt(len(self.waves) / 2)

    def pour(self, sea, z, dx, dy, t):
        self.clock.outputs[0].default_value = t
        c, q = math.cos(self.TURN), math.sin(self.TURN)
        x, u = np.meshgrid(self.x, self.u, indexing='ij')
        aft = 47.5 - x
        for s, o in self.sides:
            half = np.array([hull_half(v, 0.0) for v in self.x])[:, None]
            wide = 0.7 + 3.0 * (1 - np.exp(-aft / 14))
            y = half - 0.25 + u * wide
            wx, wy = x * c - y * s * q, x * q + y * s * c
            i, j = [np.round((w + TILE / 2) / (TILE / N)).astype(int) % N for w in (wx, wy)]
            i, j = [np.round((w - d[i, j] + TILE / 2) / (TILE / N)).astype(int) % N for w, d in ((wx, dx), (wy, dy))]
            rough = self.tumble(x, u * wide * 0.5 + s, t)
            high = (0.30 + 1.05 * np.exp(-((aft - 9) / 8) ** 2) + 0.35 * np.exp(-aft / 40)) * np.clip((aft - 1) / 7, 0, 1)
            shape = np.sin(np.pi * np.clip(0.30 + 0.70 * u, 0, 1)) ** 1.2
            up = z[i, j] - 0.10 + shape * high * np.clip(0.75 + 0.20 * rough, 0.2, 1.4)
            o.data.vertices.foreach_set('co', np.stack([x, y * s, up], -1).astype(np.float32).ravel())
            much = np.clip(1.25 - aft / 75, 0.25, 1) * np.clip(shape * 1.6, 0, 1) + 0.38 * self.tumble(x * 1.9 + 4, u * wide + s * 2, t) - 0.12
            o.data.attributes['white'].data.foreach_set('value', np.clip(much * np.clip((aft - 0.5) / 4, 0, 1), 0, 1).astype(np.float32).ravel())
            o.data.update()


def camera(s, loc, look, lens=None, fov=None):
    c = bpy.data.cameras.new('cam')
    o = bpy.data.objects.new('cam', c)
    s.collection.objects.link(o)
    o.location = loc
    d = np.array(look, float) - np.array(loc, float)
    o.rotation_euler = (math.atan2(math.hypot(d[0], d[1]), -d[2]), 0, math.atan2(d[1], d[0]) - math.pi / 2)
    if fov:
        c.angle = math.radians(fov)
    if lens:
        c.lens = lens
    c.clip_end = 20000
    s.camera = o
    return o


def film(kind, folder, first=0, last=None, scale=1.0, samples=12, threads=0, name='{:03d}.png', step=1):
    # a fresh breeze: enough wind for the crests to break
    sea = Sea(wind=9.5, swell=1.25, height=0.52, chop=1.12)
    s, k, sea, me, wet, wrap, X, Y = stage(kind, samples=samples, scale=scale, threads=threads, sea=sea)
    ship = cargo_ship(k['lamps'])
    ship.rotation_mode = 'XYZ'
    bow = BowWave()
    camera(s, (-58, -290, 11), (-58, 0, 9.5), fov=56)
    last = SECONDS * FPS if last is None else last
    for f in range(first, last, step):
        if last - first > 1 and os.path.exists(f'{folder}/{name.format(f)}'):
            continue  # a film can be stopped and taken up again
        z = pour(me, wet, sea, wrap, X, Y, f / FPS, caps=True)
        bow.pour(sea, *sea.at(f / FPS)[:3], f / FPS)
        up, pitch, roll = sea.ride(z)
        ship.location = (0, 0, up * 1.25)
        ship.rotation_euler = (math.radians(roll * 0.6), math.radians(-pitch * 0.62), math.radians(-7))
        s.render.filepath = f'{folder}/{name.format(f)}'
        bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    what, kind, out, *rest = sys.argv[1:]
    if what == 'film':
        a, b = (int(rest[0]), int(rest[1])) if len(rest) > 1 else (0, None)
        film(kind, out, a, b, step=int(rest[2]) if len(rest) > 2 else 1)
    else:
        film(kind, os.path.dirname(out) or '.', 0, 1, scale=float(rest[0]) if rest else 1.0, name=os.path.basename(out))
