"""Satellite, today: the project pictures, rendered. Needs bpy, like realistic.py.

  python realistic_pictures.py <subject> <file.png> <textures folder> [scale] [samples]

The textures folder holds chart.png and dial.png, two of the drawn pictures at
a larger size (textures.py paints them).
"""

import math
import os
import sys

import bpy
import numpy as np

import realistic as R
from realistic import add_mesh, ball, camera, cargo_ship, cube, cylinder, nodes, paint, pour, stage, tube

SIZE = (640, 360)


def afloat(kind, sea, t, scale, samples, wake=0.0, caps=False):
    s, sky, sea, me, wet, wrap, X, Y = stage(kind, size=SIZE, scale=scale, samples=samples, sea=sea)
    wet.node_tree.nodes['wake'].outputs[0].default_value = wake
    z = pour(me, wet, sea, wrap, X, Y, t, caps=caps)
    return s, sky, sea, z


def studio(scale, samples, exposure=0.0, world=(0.10, 0.12, 0.15), strength=0.6):
    """An indoor set: no sky, soft daylight from a window on the left."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine, s.cycles.device = 'CYCLES', 'CPU'
    s.cycles.samples, s.cycles.use_denoising = samples, True
    s.render.resolution_x, s.render.resolution_y = round(SIZE[0] * scale), round(SIZE[1] * scale)
    s.view_settings.view_transform, s.view_settings.look = 'AgX', 'AgX - Medium High Contrast'
    s.view_settings.exposure = exposure
    w = bpy.data.worlds.new('w')
    s.world = w
    w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (*world, 1)
    w.node_tree.nodes['Background'].inputs[1].default_value = strength
    return s


def window(loc, look, size=1.6, energy=90, color=(1.0, 0.93, 0.82)):
    d = bpy.data.lights.new('window', 'AREA')
    d.energy, d.color, d.size = energy, color, size
    o = bpy.data.objects.new('window', d)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    v = np.array(look, float) - np.array(loc, float)
    o.rotation_euler = (math.atan2(math.hypot(v[0], v[1]), -v[2]), 0, math.atan2(v[1], v[0]) - math.pi / 2)
    return o


def metal(name, color, rough=0.22, wear=0.35, scale=6.0):
    m = paint(name, color, rough, 1.0, wear=wear, scale=scale)
    n, l = nodes(m)
    b = n['Principled BSDF']
    noise = next(x for x in n if x.type == 'TEX_NOISE')
    r = n.new('ShaderNodeMapRange')
    r.inputs['To Min'].default_value, r.inputs['To Max'].default_value = rough * 0.7, rough * 2.3
    l.new(noise.outputs['Fac'], r.inputs['Value'])
    l.new(r.outputs[0], b.inputs['Roughness'])
    return m


def image_mat(path, rough=0.75, bump=0.0):
    m = bpy.data.materials.new('image')
    m.use_nodes = True
    n, l = nodes(m)
    t = n.new('ShaderNodeTexImage')
    t.image = bpy.data.images.load(os.path.abspath(path))
    l.new(t.outputs[0], n['Principled BSDF'].inputs['Base Color'])
    n['Principled BSDF'].inputs['Roughness'].default_value = rough
    return m


def wood(dark=(0.055, 0.024, 0.012), light=(0.16, 0.075, 0.035), scale=1.6):
    m = bpy.data.materials.new('wood')
    m.use_nodes = True
    n, l = nodes(m)
    b = n['Principled BSDF']
    co = n.new('ShaderNodeTexCoord')
    st = n.new('ShaderNodeVectorMath')
    st.operation = 'MULTIPLY'
    st.inputs[1].default_value = (0.55, 7.0, 1.0)
    l.new(co.outputs['Object'], st.inputs[0])
    t = n.new('ShaderNodeTexNoise')
    t.inputs['Scale'].default_value, t.inputs['Detail'].default_value, t.inputs['Distortion'].default_value = scale, 9, 0.8
    l.new(st.outputs[0], t.inputs['Vector'])
    r = n.new('ShaderNodeValToRGB')
    r.color_ramp.elements[0].position, r.color_ramp.elements[1].position = 0.32, 0.70
    r.color_ramp.elements[0].color, r.color_ramp.elements[1].color = (*dark, 1), (*light, 1)
    l.new(t.outputs['Fac'], r.inputs[0])
    l.new(r.outputs[0], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.38
    bn = n.new('ShaderNodeBump')
    bn.inputs['Distance'].default_value = 0.01
    l.new(t.outputs['Fac'], bn.inputs['Height'])
    l.new(bn.outputs[0], b.inputs['Normal'])
    return m


def sheet(path, w, h, x=0, y=0, z=0.004, rot=0.0, curl=0.05, n=40):
    """A sheet of paper with a picture on it, not quite flat."""
    v, f = [], []
    r = np.random.default_rng(3)
    for i in range(n + 1):
        for j in range(n + 1):
            a, b = i / n, j / n
            edge = max(abs(a - 0.5), abs(b - 0.5)) * 2
            v.append(((a - 0.5) * w, (b - 0.5) * h, z + curl * max(0, edge - 0.72) ** 2 * 3 + 0.003 * math.sin(a * 9) * math.sin(b * 7)))
    for i in range(n):
        for j in range(n):
            k = i * (n + 1) + j
            f.append((k, k + n + 1, k + n + 2, k + 1))
    o = add_mesh('sheet', v, f, image_mat(path), smooth=True)
    uv = o.data.uv_layers.new()
    for poly in o.data.polygons:
        for li in poly.loop_indices:
            vi = o.data.loops[li].vertex_index
            uv.data[li].uv = ((vi // (n + 1)) / n, (vi % (n + 1)) / n)
    o.location, o.rotation_euler = (x, y, 0), (0, 0, math.radians(rot))
    return o


def slab(points, z0, z1, mat, bevel=0.0, smooth=False):
    """A flat shape cut out of plate."""
    p = np.asarray(points, float)
    if (np.roll(p[:, 0], -1) * p[:, 1] - p[:, 0] * np.roll(p[:, 1], -1)).sum() > 0:
        p = p[::-1]
    n = len(p)
    v = [(x, y, z0) for x, y in p] + [(x, y, z1) for x, y in p]
    f = [tuple(range(n))[::-1], tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    o = add_mesh('slab', v, f, mat)
    if bevel:
        b = o.modifiers.new('b', 'BEVEL')
        b.width, b.segments, b.limit_method = bevel, 2, 'ANGLE'
    return o


def ring(x, y, z, r, w, mat, axis='z', seg=72):
    t = np.linspace(0, 2 * math.pi, seg + 1)
    pts = {'z': [(x + r * math.cos(a), y + r * math.sin(a), z) for a in t], 'y': [(x + r * math.cos(a), y, z + r * math.sin(a)) for a in t], 'x': [(x, y + r * math.cos(a), z + r * math.sin(a)) for a in t]}[axis]
    return tube(pts, w, mat, fill=16)


def focus(cam, dist, f=2.0):
    cam.data.dof.use_dof = True
    cam.data.dof.focus_distance, cam.data.dof.aperture_fstop = dist, f


# ---------- at sea ----------

def ship(tex, scale, samples):
    s, k, sea, z = afloat('dusk', R.Sea(wind=9.5, swell=1.1, height=0.44, chop=1.0), 2.2, scale, samples, wake=1.0, caps=True)
    R.BowWave().pour(sea, *sea.at(2.2)[:3], 2.2)
    v = cargo_ship(0.5)
    up, pitch, roll = sea.ride(z)
    v.location = (0, 0, up)
    v.rotation_euler = (0, math.radians(-pitch * 0.6), math.radians(-7))
    camera(s, (112, -118, 13), (6, 0, 10), fov=36)


def wave(tex, scale, samples):
    # a storm sea with the low sun shining through the crests
    s, k, sea, z = afloat('dawn', R.Sea(wind=15, swell=1.6, height=1.7, chop=1.32, seed=int(os.environ.get('WAVE', 7))), 3.0, scale, samples)
    s.view_settings.exposure = 0.35
    camera(s, (0, -40, 4.4), (18, 20, 3.0), fov=40)


def rock(cx, cy, r, h, seed=1, mat=None):
    """A weathered islet."""
    g = np.random.default_rng(seed)
    n, m = 96, 48
    ph = g.uniform(0, 6.28, (7, 3))
    v, f = [], []
    for i in range(m + 1):
        t = i / m
        for j in range(n):
            a = 2 * math.pi * j / n
            w = 1 + 0.20 * math.sin(2 * a + ph[0, 0]) + 0.12 * math.sin(5 * a + ph[1, 0]) + 0.07 * math.sin(11 * a + ph[2, 0] + 4 * t) + 0.05 * math.sin(23 * a + ph[3, 0] - 9 * t)
            rad = r * (1 - t ** 1.9 * 0.62) * w
            z = -5 + (h + 5) * (t ** 0.75) * (1 + 0.05 * math.sin(7 * a + ph[4, 0])) + 0.5 * math.sin(13 * a + 17 * t) * (1 - t)
            if t > 0.93:
                rad *= max(0.0, 1 - (t - 0.93) / 0.07)
                z = -5 + (h + 5) * (0.947 + 0.02 * math.sin(3 * a))
            v.append((cx + rad * math.cos(a), cy + rad * math.sin(a), z))
    for i in range(m):
        for j in range(n):
            f.append((i * n + j, i * n + (j + 1) % n, (i + 1) * n + (j + 1) % n, (i + 1) * n + j))
    o = add_mesh('rock', v, f, mat, smooth=True)
    sub = o.modifiers.new('s', 'SUBSURF')
    sub.levels = sub.render_levels = 2
    tx = bpy.data.textures.new('crag', 'CLOUDS')
    tx.noise_scale, tx.noise_depth = 2.6, 6
    d = o.modifiers.new('d', 'DISPLACE')
    d.texture, d.strength, d.texture_coords = tx, 2.4, 'GLOBAL'
    return o


def lighthouse(tex, scale, samples):
    s, k, sea, z = afloat('dusk', R.Sea(swell=0.8, height=0.40), 1.0, scale, samples)
    stone = paint('stone', (0.085, 0.072, 0.058), 0.9, wear=0.65, scale=0.5, bump=0)
    rock(26, 40, 34, 12, 3, stone)
    white = paint('white', (0.66, 0.64, 0.58), 0.5, wear=0.2, rust=0.35, scale=0.4)
    red = paint('red', (0.36, 0.045, 0.03), 0.5, wear=0.3, scale=0.4)
    dark = paint('dark', (0.03, 0.03, 0.035), 0.4)
    x, y, b, h = 24, 38, 10.4, 30
    for i in range(5):
        z0, z1 = b + i * h / 5, b + (i + 1) * h / 5
        cylinder(x, y, z0, z1, 4.3 - 0.36 * i, 4.3 - 0.36 * (i + 1), red if i % 2 else white, seg=48)
    cylinder(x, y, b + h, b + h + 0.7, 3.7, 3.7, dark, seg=48)
    ring(x, y, b + h + 1.7, 3.6, 0.07, dark)
    ring(x, y, b + h + 1.2, 3.6, 0.05, dark)
    for i in range(20):
        a = 2 * math.pi * i / 20
        tube([(x + 3.6 * math.cos(a), y + 3.6 * math.sin(a), b + h + 0.7), (x + 3.6 * math.cos(a), y + 3.6 * math.sin(a), b + h + 1.7)], 0.05, dark)
    lamp = paint('lamp', (1.0, 0.72, 0.36), emit=26, wear=0)
    cylinder(x, y, b + h + 1.2, b + h + 3.2, 0.9, 0.9, lamp)
    for i in range(10):
        a = 2 * math.pi * i / 10
        tube([(x + 1.9 * math.cos(a), y + 1.9 * math.sin(a), b + h + 0.7), (x + 1.9 * math.cos(a), y + 1.9 * math.sin(a), b + h + 4)], 0.07, dark)
    cylinder(x, y, b + h + 4.0, b + h + 5.9, 2.35, 0.25, red, seg=40)
    ball(x, y, b + h + 6.2, 0.4, dark)
    for i in range(3):
        cube(x - 0.45, x + 0.45, y - 4.4 + i * 0.5, y - 3.2, b + 5 + i * 8, b + 6.7 + i * 8, dark)
    cube(x + 7, x + 17, y - 4, y + 4, 9.2, 15.2, white, bevel=0.1)
    add_mesh('roof', [(x + 6, y - 5, 15), (x + 18, y - 5, 15), (x + 18, y + 5, 15), (x + 6, y + 5, 15), (x + 6, y, 19.4), (x + 18, y, 19.4)], [(0, 1, 5, 4), (2, 3, 4, 5), (1, 2, 5), (3, 0, 4)], red)
    glow = paint('pane', (1.0, 0.66, 0.30), emit=7, wear=0)
    for i in range(3):
        cube(x + 8.6 + i * 2.9, x + 9.9 + i * 2.9, y - 4.06, y - 3.9, 11.4, 13.3, glow)
    camera(s, (-34, -92, 8), (12, 20, 21), fov=38)


def whale(tex, scale, samples):
    s, k, sea, z = afloat('dusk', R.Sea(swell=0.7, height=0.34, seed=8), 4.0, scale, samples)
    skin = paint('skin', (0.020, 0.024, 0.030), 0.16, wear=0.6, scale=1.1)
    span, n, m = 5.6, 81, 13
    half = span / 2
    top, low = [], []
    for i in range(n):
        u = i / (n - 1) * 2 - 1
        a = abs(u)
        x = u * half
        lead = 0.15 + 1.35 * a ** 1.35 - 0.95 * a ** 4      # the edge that swept up from the stock
        trail = 0.92 + 0.62 * a ** 0.8 - 0.55 * math.exp(-(u / 0.055) ** 2) + 0.05 * math.sin(a * 21) * a
        chord = max(trail - lead, 0.0) * (1 - a ** 9)
        droop = -0.75 * a ** 2.2
        for j in range(m):
            v = j / (m - 1)
            th = 0.17 * (1 - 0.75 * a) * math.sin(math.pi * min(1, v * 0.96 + 0.02)) ** 0.7
            back = -0.42 * (lead + chord * v) ** 1.6
            top.append((x, back - th, lead + chord * v + droop))
            low.append((x, back + th, lead + chord * v + droop))
    f = []
    for off, turn in ((0, False), (n * m, True)):
        for i in range(n - 1):
            for j in range(m - 1):
                q = (off + i * m + j, off + (i + 1) * m + j, off + (i + 1) * m + j + 1, off + i * m + j + 1)
                f.append(q[::-1] if turn else q)
    fl = add_mesh('fluke', top + low, f, skin, smooth=True)
    stock, fs = [], []
    rows, seg = 24, 28
    for i in range(rows):
        t = i / (rows - 1)
        z0 = -4.6 + t * 5.4
        rx, ry = 1.05 * (1 - t) ** 0.9 + 0.20 + 0.42 * max(0, t - 0.78) * 4, 1.25 * (1 - t) ** 0.8 + 0.20
        for j in range(seg):
            a = 2 * math.pi * j / seg
            stock.append((rx * math.cos(a), 0.55 * (1 - t) ** 1.6 + ry * math.sin(a), z0))
    for i in range(rows - 1):
        for j in range(seg):
            fs.append((i * seg + j, i * seg + (j + 1) % seg, (i + 1) * seg + (j + 1) % seg, (i + 1) * seg + j))
    st = add_mesh('stock', stock, fs, skin, smooth=True)
    root = bpy.data.objects.new('tail', None)
    s.collection.objects.link(root)
    for o in (fl, st):
        o.parent = root
        sub = o.modifiers.new('s', 'SUBSURF')
        sub.levels = sub.render_levels = 1
    i0 = R.N // 2
    root.location, root.rotation_euler, root.scale = (0, 0, float(z[i0, i0]) + 3.0), (math.radians(-6), 0, math.radians(16)), (1.55, 1.55, 1.55)
    drop = paint('drop', (0.75, 0.8, 0.82), 0.05, wear=0)
    g = np.random.default_rng(4)
    for _ in range(260):  # water streaming off
        u = g.uniform(-1, 1)
        x = u * 4.0
        z0 = float(z[i0, i0]) + 3.0 + 1.5 * (0.2 + 1.1 * abs(u) ** 1.4) - g.exponential(1.1)
        if z0 > float(z[i0, i0]) + 0.1:
            ball(x + g.normal(0, 0.12), g.normal(-0.3, 0.25), z0, g.uniform(0.012, 0.045), drop, seg=8)
    camera(s, (-8, -29, 3.6), (0.6, 0, 3.1), fov=35)


def stars(tex, scale, samples):
    s, k, sea, z = afloat('night', R.Sea(swell=0.5, height=0.22), 0.0, scale, samples)
    w = s.world.node_tree
    n, l = w.nodes, w.links
    # a band of milky way, and far more stars than the banner has
    bg = n['Background']
    old = bg.inputs[0].links[0].from_socket
    co = n.new('ShaderNodeTexCoord')
    rot = n.new('ShaderNodeVectorRotate')
    rot.rotation_type = 'EULER_XYZ'
    rot.inputs['Rotation'].default_value = (math.radians(12), math.radians(52), math.radians(24))
    l.new(co.outputs['Generated'], rot.inputs[0])
    sep = n.new('ShaderNodeSeparateXYZ')
    l.new(rot.outputs[0], sep.inputs[0])

    def calc(op, a, b=0.0, clamp=False):
        q = n.new('ShaderNodeMath')
        q.operation, q.use_clamp = op, clamp
        for i, v in enumerate((a, b)):
            if isinstance(v, (int, float)):
                q.inputs[i].default_value = v
            else:
                l.new(v, q.inputs[i])
        return q.outputs[0]
    band = calc('POWER', calc('SUBTRACT', 1.0, calc('MULTIPLY', calc('ABSOLUTE', sep.outputs['Z']), 2.4), True), 2.4)
    dust = n.new('ShaderNodeTexNoise')
    dust.inputs['Scale'].default_value, dust.inputs['Detail'].default_value, dust.inputs['Roughness'].default_value = 3.4, 12, 0.66
    l.new(rot.outputs[0], dust.inputs['Vector'])
    cloud = n.new('ShaderNodeMapRange')
    cloud.inputs['From Min'].default_value, cloud.inputs['From Max'].default_value = 0.38, 0.78
    l.new(dust.outputs['Fac'], cloud.inputs['Value'])
    glow = calc('MULTIPLY', calc('MULTIPLY', band, cloud.outputs[0]), 0.16)
    total = None
    for size, cut, power in ((260, 0.085, 7.0), (110, 0.050, 9.0)):
        v = n.new('ShaderNodeTexVoronoi')
        v.inputs['Scale'].default_value = size
        l.new(co.outputs['Generated'], v.inputs['Vector'])
        c = n.new('ShaderNodeSeparateColor')
        l.new(v.outputs['Color'], c.inputs[0])
        q = calc('MULTIPLY', calc('LESS_THAN', v.outputs['Distance'], cut), calc('MULTIPLY', calc('POWER', c.outputs[0], power), 2.6))
        total = q if total is None else calc('ADD', total, q)
    comb = n.new('ShaderNodeCombineColor')
    for i, t in enumerate((0.92, 0.88, 1.12)):
        l.new(calc('ADD', total, calc('MULTIPLY', glow, t)), comb.inputs[i])
    plus = n.new('ShaderNodeMix')
    plus.data_type, plus.blend_type = 'RGBA', 'ADD'
    plus.inputs[0].default_value = 1
    l.new(old, plus.inputs[6])
    l.new(comb.outputs[0], plus.inputs[7])
    l.new(plus.outputs[2], bg.inputs[0])
    # a yacht under sail, lit from her cabin
    hullm = paint('hull', (0.05, 0.06, 0.08), 0.3)
    cloth = paint('cloth', (0.62, 0.60, 0.55), 0.8, wear=0.1)
    n2, l2 = nodes(cloth)
    n2['Principled BSDF'].inputs['Emission Color'].default_value = (1.0, 0.70, 0.40, 1)
    n2['Principled BSDF'].inputs['Emission Strength'].default_value = 0.022
    xs = np.linspace(-6, 6.8, 22)
    v, f = [], []
    for x in xs:
        w0 = 1.75 * max(0.0, 1 - max(0, (x + 1) / 7.8) ** 2.2) * (1 - 0.25 * max(0, (-x - 3) / 3))
        for y, zz in ((-w0, 1.25 + 0.02 * x * x), (-w0 * 0.75, 0.1), (0, -0.7), (w0 * 0.75, 0.1), (w0, 1.25 + 0.02 * x * x)):
            v.append((x, y, zz))
    for i in range(len(xs) - 1):
        for j in range(4):
            f.append((i * 5 + j, (i + 1) * 5 + j, (i + 1) * 5 + j + 1, i * 5 + j + 1))
        f.append((i * 5, i * 5 + 4, (i + 1) * 5 + 4, (i + 1) * 5))
    f.append((0, 1, 2, 3, 4))
    parts = [add_mesh('yacht', v, f, hullm, smooth=False)]
    parts.append(cube(-3, 2.2, -0.9, 0.9, 1.3, 2.1, hullm))
    parts.append(cube(-2.2, 1.6, -0.93, 0.93, 1.55, 1.85, paint('cabin', (1.0, 0.66, 0.32), emit=9, wear=0)))
    parts.append(tube([(0.8, 0, 1.3), (0.8, 0, 16.5)], 0.09, paint('mast', (0.5, 0.5, 0.5), 0.3, 0.8)))

    def cloth_mesh(a, b, c, belly, k=16):
        a, b, c = (np.array(q, float) for q in (a, b, c))
        vv, ff = [], []
        for i in range(k + 1):
            for j in range(k + 1 - i):
                u, q = i / k, j / k
                p = a * (1 - u - q) + b * u + c * q
                vv.append(p + np.array([0, belly * 4 * (u * (1 - u - q) + q * (1 - u - q) + u * q) * 0.6, 0]))
        at = lambda i, j: sum(k + 1 - q for q in range(i)) + j
        for i in range(k):
            for j in range(k - i):
                ff.append((at(i, j), at(i + 1, j), at(i, j + 1)))
                if j < k - i - 1:
                    ff.append((at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)))
        return add_mesh('sail', vv, ff, cloth, smooth=True)
    parts += [cloth_mesh((0.6, 0, 2.6), (-5.4, 0, 2.9), (0.75, 0, 16.2), -1.0), cloth_mesh((6.4, 0, 1.9), (1.1, 0, 2.4), (0.9, 0, 15.4), -1.1)]
    root = bpy.data.objects.new('boat', None)
    s.collection.objects.link(root)
    for o in parts:
        o.parent = root
    root.location, root.rotation_euler = (-11, 26, 0.2), (math.radians(7), 0, math.radians(-14))
    s.view_settings.exposure = 1.5
    camera(s, (0, -22, 3.2), (0, 40, 16.5), fov=62)


def harbor(tex, scale, samples):
    s, k, sea, z = afloat('night', R.Sea(swell=0.02, height=0.045, wind=4, chop=0.5), 0.0, scale, samples)
    s.view_settings.exposure = 1.0
    g = np.random.default_rng(12)
    quay = paint('quay', (0.12, 0.11, 0.10), 0.85, wear=0.4)
    cube(-150, 150, 60, 200, -3, 1.6, quay)
    walls = [paint(f'wall{i}', c, 0.8, wear=0.3) for i, c in enumerate([(0.32, 0.17, 0.10), (0.42, 0.33, 0.21), (0.20, 0.24, 0.26), (0.40, 0.23, 0.17), (0.30, 0.30, 0.27), (0.46, 0.38, 0.29)])]
    roofs = [paint(f'roof{i}', c, 0.8, wear=0.3) for i, c in enumerate([(0.10, 0.035, 0.025), (0.05, 0.05, 0.06)])]
    panes = [paint('warm', (1.0, 0.62, 0.27), emit=1.5, wear=0), paint('warmer', (1.0, 0.72, 0.42), emit=2.3, wear=0), paint('unlit', (0.015, 0.02, 0.03), 0.1)]
    x = -78
    while x < 82:
        w, h = g.uniform(6.5, 10), g.uniform(11, 21)
        y = 66 + g.uniform(-0.6, 0.6)
        cube(x, x + w, y, y + 12, 1.6, 1.6 + h, walls[g.integers(6)])
        r = g.uniform(2.5, 4.2)
        add_mesh('roof', [(x - 0.3, y - 0.4, 1.6 + h), (x + w + 0.3, y - 0.4, 1.6 + h), (x + w + 0.3, y + 12, 1.6 + h), (x - 0.3, y + 12, 1.6 + h), (x + w / 2, y - 0.4, 1.6 + h + r), (x + w / 2, y + 12, 1.6 + h + r)], [(0, 1, 4), (1, 2, 5, 4), (2, 3, 5), (3, 0, 4, 5)], roofs[g.integers(2)])
        cols = int(w // 2.4)
        for fl in range(int((h - 2) // 3.1)):
            for c in range(cols):
                px = x + w * (c + 0.5) / cols
                cube(px - 0.52, px + 0.52, y - 0.05, y + 0.1, 3.6 + fl * 3.1, 5.3 + fl * 3.1, panes[g.choice(3, p=[0.34, 0.16, 0.50])])
        x += w + 0.15
    for x in range(-72, 80, 16):  # street lamps
        tube([(x, 62.5, 1.6), (x, 62.5, 6.4)], 0.09, quay)
        ball(x, 62.5, 6.6, 0.34, panes[1], seg=12)
        d = bpy.data.lights.new('lamp', 'POINT')
        d.energy, d.color, d.shadow_soft_size = 420, (1.0, 0.68, 0.36), 0.3
        o = bpy.data.objects.new('lamp', d)
        o.location = (x, 61.6, 6.6)
        s.collection.objects.link(o)
    white = paint('gel', (0.62, 0.62, 0.60), 0.25, wear=0.1)
    navy = paint('gelnavy', (0.03, 0.06, 0.12), 0.25, wear=0.1)
    for i, (bx, by, L, m) in enumerate(((-40, 52, 11, white), (-20, 47, 13, navy), (4, 53, 10, white), (24, 45, 14, white), (47, 52, 11, navy), (-62, 47, 12, white))):
        xs = np.linspace(-L / 2, L / 2, 16)
        v, f = [], []
        for x in xs:
            t = (x + L / 2) / L
            w0 = L * 0.15 * max(0.0, 1 - max(0, (t - 0.45) / 0.55) ** 2.3)
            for y, zz in ((-w0, 1.3 + 0.7 * t * t), (-w0 * 0.7, -0.4), (w0 * 0.7, -0.4), (w0, 1.3 + 0.7 * t * t)):
                v.append((x, y, zz))
        for q in range(15):
            for j in range(3):
                f.append((q * 4 + j, (q + 1) * 4 + j, (q + 1) * 4 + j + 1, q * 4 + j + 1))
            f.append((q * 4 + 3, (q + 1) * 4 + 3, (q + 1) * 4, q * 4))
        f.append((0, 1, 2, 3))
        o = add_mesh('boat', v, f, m)
        o.location, o.rotation_euler = (bx, by, 0), (0, 0, math.radians(g.uniform(60, 120)))
        cube(bx - 1.1, bx + 1.1, by - 1.6, by + 1.6, 1.4, 2.5, white, bevel=0.2)
        tube([(bx, by + 0.4, 1.4), (bx, by + 0.4, 1.4 + L * 1.25)], 0.08, white)
        for sx in (-1, 1):
            tube([(bx + sx * 1.4, by, 1.6), (bx, by + 0.4, 1.4 + L * 1.2)], 0.018, white)
        if i % 2 == 0:
            cube(bx - 1.13, bx + 1.13, by - 1.0, by + 1.0, 1.8, 2.2, panes[0])
    camera(s, (-6, -8, 7), (2, 60, 8.2), fov=58)


# ---------- on the chart table ----------

def table(tex):
    top = cube(-3, 3, -3, 3, -0.12, 0, wood(), name='table')
    return top


def compass_at(x, y, tex, r=0.52, turn=0):
    """A brass box compass under glass."""
    brass = metal('brass', (0.62, 0.40, 0.14))
    prof = [(0.0, 0.0), (r * 0.96, 0.0), (r * 1.04, 0.03), (r * 1.06, 0.10), (r * 1.03, 0.17), (r * 1.08, 0.19), (r * 1.08, 0.235), (r * 0.98, 0.245), (r * 0.93, 0.225), (r * 0.93, 0.15), (0, 0.15)]
    seg, v, f = 96, [], []
    for q, z in prof:
        for j in range(seg):
            a = 2 * math.pi * j / seg
            v.append((x + q * math.cos(a), y + q * math.sin(a), z))
    for i in range(len(prof) - 1):
        for j in range(seg):
            f.append((i * seg + j, i * seg + (j + 1) % seg, (i + 1) * seg + (j + 1) % seg, (i + 1) * seg + j))
    o = add_mesh('case', v, f, brass, smooth=True)
    b = o.modifiers.new('b', 'BEVEL')
    b.width, b.segments = 0.006, 2
    a = np.linspace(0, 2 * math.pi, 96, endpoint=False)
    R0 = r * 0.935
    face = add_mesh('face', [(R0 * math.cos(q), R0 * math.sin(q), 0) for q in a], [tuple(range(96))], image_mat(os.path.join(tex, 'dial.png')))
    uv = face.data.uv_layers.new()
    for li in range(96):
        uv.data[li].uv = (0.5 + 0.5 * math.cos(a[li]), 0.5 + 0.5 * math.sin(a[li]))
    face.location, face.rotation_euler = (x, y, 0.158), (0, 0, math.radians(turn))
    m = face.data.materials[0]
    n, l = nodes(m)
    n['Principled BSDF'].inputs['Roughness'].default_value = 0.6
    red, blue = metal('needle red', (0.55, 0.03, 0.02), 0.3), metal('needle blue', (0.04, 0.07, 0.16), 0.3)
    c, sn = math.cos(math.radians(turn + 118)), math.sin(math.radians(turn + 118))
    for d, mat in ((1, red), (-1, blue)):
        p = np.array([[0, -0.035], [d * r * 0.72, 0], [0, 0.035]])
        slab(np.column_stack([x + p[:, 0] * c - p[:, 1] * sn, y + p[:, 0] * sn + p[:, 1] * c]), 0.182, 0.192, mat)
    ball(x, y, 0.194, 0.034, brass, squash=0.7)
    glass = bpy.data.materials.new('glass')
    glass.use_nodes = True
    gb = glass.node_tree.nodes['Principled BSDF']
    gb.inputs['Transmission Weight'].default_value, gb.inputs['Roughness'].default_value, gb.inputs['IOR'].default_value = 1.0, 0.0, 1.12
    cylinder(x, y, 0.212, 0.224, r * 0.93, r * 0.93, glass, seg=96)
    ring(x, y + r * 1.26, 0.11, r * 0.17, 0.026, brass)
    cylinder(x, y + r * 1.09, 0.07, 0.15, 0.05, 0.05, brass)


def compass(tex, scale, samples):
    s = studio(scale, samples, 0.35)
    table(tex)
    sheet(os.path.join(tex, 'chart.png'), 3.6, 2.02, -0.25, 0.35, rot=11)
    compass_at(0.0, 0.0, tex, 0.52, -18)
    window((-2.6, 1.7, 2.3), (0, 0, 0), 1.5, 105)
    window((2.4, -1.4, 1.8), (0, 0, 0), 1.2, 16, (0.75, 0.86, 1.0))
    c = camera(s, (0.55, -1.95, 1.5), (0.02, 0.03, 0.10), lens=52)
    focus(c, 2.38, 2.2)


def chart(tex, scale, samples):
    s = studio(scale, samples, 0.35)
    table(tex)
    sheet(os.path.join(tex, 'chart.png'), 3.4, 1.91, 0, 0.08, rot=-7, curl=0.09)
    brass, steel = metal('brass', (0.62, 0.40, 0.14)), metal('steel', (0.55, 0.56, 0.58), 0.18)
    # dividers stepping off a distance
    hinge = np.array([0.34, 0.10, 0.10])
    for dx, dy in ((-0.62, -0.30), (-0.26, -0.62)):
        tip = np.array([0.34 + dx, 0.10 + dy, 0.012])
        a, b = hinge, hinge * 0.35 + tip * 0.65
        tube([tuple(a), tuple(b)], 0.024, brass)
        o = tube([tuple(b), tuple(tip)], 0.012, steel)
    ball(*hinge, 0.055, brass)
    cylinder(hinge[0], hinge[1], 0.05, 0.155, 0.046, 0.046, brass)
    # a pencil
    d = np.array([math.cos(math.radians(28)), math.sin(math.radians(28)), 0])
    p0 = np.array([0.72, -0.62, 0.034])
    pencil = paint('pencil', (0.52, 0.30, 0.02), 0.35, wear=0.1)
    tube([tuple(p0), tuple(p0 + d * 0.85)], 0.027, pencil)
    tube([tuple(p0 - d * 0.10), tuple(p0)], 0.016, paint('cedar', (0.45, 0.27, 0.14), 0.7))
    tube([tuple(p0 - d * 0.135), tuple(p0 - d * 0.10)], 0.006, paint('lead', (0.02, 0.02, 0.02), 0.5))
    compass_at(-1.02, 0.62, tex, 0.27, 20)
    window((-2.6, 1.9, 2.0), (0, 0, 0), 1.4, 110)
    window((2.4, -1.4, 1.8), (0, 0, 0), 1.2, 14, (0.75, 0.86, 1.0))
    c = camera(s, (0.28, -2.05, 1.55), (0.02, -0.05, 0.0), lens=46)
    focus(c, 2.45, 3.2)


def sextant(tex, scale, samples):
    s = studio(scale, samples, 0.4)
    table(tex)
    sheet(os.path.join(tex, 'chart.png'), 3.6, 2.02, 0.5, 0.7, rot=-16)
    brass, dark = metal('brass', (0.62, 0.40, 0.14)), metal('bronze', (0.16, 0.10, 0.05), 0.32)
    silver = metal('silver', (0.72, 0.72, 0.70), 0.14)
    glass = paint('mirror', (0.75, 0.80, 0.82), 0.03, 1.0, wear=0)
    wood_ = wood((0.03, 0.012, 0.006), (0.09, 0.04, 0.02), 4)
    k, top = 0.0088, np.array([0.0, 0.66])
    at = lambda deg, r: top + r * k * np.array([math.sin(math.radians(deg)), -math.cos(math.radians(deg))])
    arc = lambda a, b, r, n=60: np.array([at(d, r) for d in np.linspace(a, b, n)])
    z = 0.10
    for d in (-33, 33):
        a, b = at(d, 0), at(d, 146)
        n = np.array([-(b - a)[1], (b - a)[0]]) / np.hypot(*(b - a)) * 0.034
        slab([a + n, b + n, b - n, a - n], z, z + 0.035, dark, 0.006)
    for a, b, r in ((-31, 31, 66), (-32, 32, 104)):
        slab(np.vstack([arc(a, b, r + 3), arc(b, a, r - 3)]), z, z + 0.03, dark, 0.005)
    for i in range(3):
        q = at(-15 + i * 15, 85)
        ring(q[0], q[1], z + 0.016, 0.12, 0.014, dark)
    slab(np.vstack([arc(-37, 37, 158), arc(37, -37, 134)]), z, z + 0.05, brass, 0.006)
    slab(np.vstack([arc(-35, 35, 155), arc(35, -35, 145)]), z + 0.05, z + 0.053, silver)
    black = paint('mark', (0.02, 0.02, 0.02), 0.6)
    for i in range(66):
        d = -33 + i * 66 / 65
        L = 5.5 if i % 5 else 9
        a, b, w = at(d, 154.5), at(d, 154.5 - L), at(d + 0.16, 154.5) - at(d, 154.5)
        slab([a, a + w, b + w, b], z + 0.0532, z + 0.0545, black)
    a, b = at(9, -10), at(9, 160)
    n = np.array([-(b - a)[1], (b - a)[0]]) / np.hypot(*(b - a))
    slab([a + n * 0.036, b + n * 0.052, b - n * 0.052, a - n * 0.036], z + 0.058, z + 0.082, brass, 0.006)
    foot = at(9, 156)
    slab([foot + n * 0.12 + [0.02, 0.09], foot - n * 0.12 + [-0.02, 0.09], foot - n * 0.12 - [0.02, 0.09], foot + n * 0.12 - [-0.02, 0.09]], z + 0.06, z + 0.11, brass, 0.012)
    cylinder(foot[0] + 0.19, foot[1] + 0.02, z + 0.02, z + 0.13, 0.055, 0.055, dark)
    cylinder(top[0], top[1], z - 0.01, z + 0.12, 0.10, 0.10, brass)
    slab([top + [-0.10, 0.02], top + [0.10, 0.05], top + [0.10, 0.075], top + [-0.10, 0.045]], z + 0.10, z + 0.32, glass)
    slab([top + [-0.115, 0.045], top + [0.115, 0.078], top + [0.115, 0.095], top + [-0.115, 0.06]], z + 0.09, z + 0.335, brass)
    # telescope
    p, q = np.array([-1.02, 0.12]), np.array([-0.30, 0.34])
    for t0, t1, r0, m in ((0.0, 0.14, 0.088, dark), (0.12, 0.72, 0.070, brass), (0.70, 1.0, 0.086, brass), (0.98, 1.04, 0.094, dark)):
        a, b = p + (q - p) * t0, p + (q - p) * t1
        tube([(a[0], a[1], z + 0.16), (b[0], b[1], z + 0.16)], r0, m, fill=24)
    slab([(-0.36, 0.26), (-0.18, 0.31), (-0.20, 0.37), (-0.38, 0.32)], z, z + 0.12, dark, 0.006)
    for i, c in enumerate(((0.30, 0.02, 0.015), (0.03, 0.12, 0.05), (0.28, 0.13, 0.02))):
        x0, y0 = 0.36 + i * 0.085, 0.30 - i * 0.03
        shade = paint(f'shade{i}', c, 0.05, wear=0)
        o = cylinder(x0, y0, 0, 0.018, 0.085, 0.085, shade, seg=40)
        o.rotation_euler, o.location = (math.radians(90), 0, math.radians(70)), (x0, y0, z + 0.17)
        ring_ = ring(0, 0, 0, 0.088, 0.010, brass, 'y')
        ring_.rotation_euler, ring_.location = (0, 0, math.radians(70)), (x0 + 0.004, y0, z + 0.17)
    cube(-0.12, 0.22, -0.24, -0.12, z - 0.09, z - 0.005, wood_, bevel=0.03)
    window((-2.4, 2.0, 2.2), (0, 0, 0), 1.5, 125)
    window((2.4, -1.2, 1.6), (0, 0, 0), 1.2, 22, (0.75, 0.86, 1.0))
    c = camera(s, (0.30, -2.15, 1.95), (0.0, 0.05, 0.05), lens=50)
    focus(c, 2.85, 3.0)


def anchor(tex, scale, samples):
    s, k, sea, z = afloat('dusk', R.Sea(swell=0.10, height=0.10, wind=5), 0.0, scale, samples)
    s.view_settings.exposure = 0.45
    # a beach running into the water
    n = 160
    gx, gy = np.meshgrid(np.linspace(-34, 34, n), np.linspace(-26, 34, n), indexing='ij')
    g = np.random.default_rng(2)
    h = 1.25 - np.clip(gy + 6, -30, 40) * 0.095 + 0.05 * np.sin(gx * 1.7 + 2 * np.sin(gy * 0.5)) * np.exp(-((gy + 3) / 8) ** 2) + 0.10 * np.sin(gx * 0.31 + 1) + 0.03 * np.sin(gy * 3.1 + gx * 0.6)
    hump = lambda x, y, r, a: a * np.exp(-((gx - x) ** 2 + (gy - y) ** 2) / r ** 2)
    h = h + hump(0.6, -5.4, 1.5, 0.22) + hump(-2.0, -4.4, 1.2, 0.18)
    sand = paint('sand', (0.33, 0.235, 0.15), 0.85, wear=0.25, scale=1.3)
    nn, l = nodes(sand)
    grit = nn.new('ShaderNodeTexNoise')
    grit.inputs['Scale'].default_value, grit.inputs['Detail'].default_value = 34, 6
    co = next(x for x in nn if x.type == 'TEX_COORD')
    l.new(co.outputs['Object'], grit.inputs['Vector'])
    bn = nn.new('ShaderNodeBump')
    bn.inputs['Distance'].default_value = 0.03
    l.new(grit.outputs['Fac'], bn.inputs['Height'])
    l.new(bn.outputs[0], nn['Principled BSDF'].inputs['Normal'])
    idx = np.arange(n * n).reshape(n, n)
    add_mesh('beach', np.stack([gx, gy, h], -1).reshape(-1, 3), np.stack([idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]], -1).reshape(-1, 4).tolist(), sand, smooth=True)
    iron = paint('iron', (0.050, 0.036, 0.030), 0.62, 0.55, wear=0.7, rust=0.9, scale=2.4)
    root = bpy.data.objects.new('anchor', None)
    s.collection.objects.link(root)
    tube([(0, 0, -1.55), (0, 0, 1.75)], 0.115, iron, root, fill=16)
    t = np.linspace(-1.12, 1.12, 30)
    arms = [(1.45 * math.sin(a), 0, -1.75 + 1.45 * (1 - math.cos(a)) * 0.92) for a in t]
    c = tube(arms, 0.13, iron, root, fill=16)
    for i, p in enumerate(c.data.splines[0].points):
        p.radius = 1.25 - 0.75 * abs(t[i] / 1.12) ** 1.5
    for sgn in (-1, 1):
        x, zz = arms[-1][0] * sgn, arms[-1][2]
        o = slab([(-0.30, -0.12), (0.0, 0.42), (0.30, -0.12), (0, -0.24)], -0.035, 0.035, iron, 0.02)
        o.parent = root
        o.location, o.rotation_euler = (x * 0.955, 0, zz - 0.10), (math.radians(90), 0, 0)
        o.rotation_euler = (math.radians(68), 0, math.radians(90 * sgn))
        o.location = (x * 0.93, 0, zz - 0.02)
    tube([(-0.0, -1.15, 1.38), (0, 1.15, 1.38)], 0.075, iron, root, fill=16)
    for y in (-1.15, 1.15):
        ball(0, y, 1.38, 0.15, iron, root)
    rg = ring(0, 0, 2.02, 0.27, 0.052, iron, 'y')
    rg.parent = root
    root.location, root.rotation_euler = (-0.3, -5.0, 2.72), (math.radians(-28), math.radians(24), math.radians(30))
    # chain trailing off
    path = [(0.95, -4.3), (1.6, -5.2), (2.6, -5.9), (3.9, -6.0), (5.3, -5.5), (7.0, -5.6)]
    pts = np.array(path)
    q = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(pts, axis=0).T))])
    for i, d in enumerate(np.arange(0, q[-1], 0.30)):
        x, y = np.interp(d, q, pts[:, 0]), np.interp(d, q, pts[:, 1])
        x1, y1 = np.interp(d + 0.1, q, pts[:, 0]), np.interp(d + 0.1, q, pts[:, 1])
        zz = 1.25 - (y + 6) * 0.095 + 0.09
        L = [(0.21 * math.cos(a) * (1.0), 0.115 * math.sin(a), 0) for a in np.linspace(0, 2 * math.pi, 25)]
        o = tube(L, 0.034, iron)
        o.location, o.rotation_euler = (x, y, zz), (math.radians(80 if i % 2 else 12), 0, math.atan2(y1 - y, x1 - x))
    window((7, -17, 7), (0, -5, 2), 5.0, 900, (1.0, 0.80, 0.62))
    camera(s, (3.6, -15.2, 2.7), (0.75, -5.0, 2.35), fov=45)


DRAW = {'lighthouse': lighthouse, 'ship': ship, 'compass': compass, 'chart': chart, 'whale': whale, 'anchor': anchor, 'wave': wave, 'harbor': harbor, 'stars': stars, 'sextant': sextant}

if __name__ == '__main__':
    name, out, tex, *rest = sys.argv[1:]
    DRAW[name](tex, float(rest[0]) if rest else 1.0, int(rest[1]) if len(rest) > 1 else 96)
    s = bpy.context.scene
    s.render.filepath = os.path.abspath(out)
    bpy.ops.render.render(write_still=True)
