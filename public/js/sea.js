// The Overview banner: a ship of the chosen maritime era riding the waves
// under a sky that follows the time of day.
//
// The motion is real, not a random bob. The wave under the ship is a sine wave
// sliding past it, and the ship's rise, fall and pitch use the same sine, so
// she climbs each crest bow first and drops into the trough behind it
// (keyframes in styles.css: sea-slide, sea-heave, sea-pitch).
//
// It is built to cost next to nothing: only whole layers move, with transforms
// the graphics chip does on its own, and nothing is redrawn while it runs.

import { boxShip, caravel, liner, radarShip, smoke, tallShip } from './ships.js';

/** The themes: one per era of maritime technology, oldest first. */
export const ERAS = [
  { id: 'caravel', name: 'Caravel', when: '1400s', tech: 'Magnetic compass and portolan chart' },
  { id: 'tallship', name: 'Tall Ship', when: '1700s', tech: 'Sextant and chronometer' },
  { id: 'steamship', name: 'Steamship', when: '1900s', tech: 'Iron, coal and the engine telegraph' },
  { id: 'radar', name: 'Radar', when: '1950s', tech: 'Cathode-ray scopes' },
  { id: 'satellite', name: 'Satellite', when: 'today', tech: 'GPS and electronic charts' },
];
export const DEFAULT_ERA = 'tallship';

export const SKIES = ['dawn', 'day', 'dusk', 'night'];
export function skyFor(hour) {
  if (hour >= 5 && hour < 9) return 'dawn';
  if (hour >= 9 && hour < 17) return 'day';
  if (hour >= 17 && hour < 21) return 'dusk';
  return 'night';
}

// sky top, middle, horizon | sun or moon | far sea, then four waves front to
// back | foam | land | cloud
const pal = (text) => {
  const [top, mid, low, sun, far, w1, w2, w3, w4, foam, land, cloud] = text.split(' ').map((c) => `#${c}`);
  return { top, mid, low, sun, far, waves: [w1, w2, w3, w4], foam, land, cloud };
};
const PALETTES = {
  tallship: {
    dawn: pal('27365f 8a6a8c f6b487 fff0cf b98a86 6d6a86 48597c 2b4468 172c4a ffe2c4 5a5070 e0a196'),
    day: pal('2f74ab 7fb9d8 e3efe6 fffbe6 6fb0c4 4590ad 2b7596 175a7d 0d3d5c ffffff 6f9a98 f6fbfb'),
    dusk: pal('20194a 803a68 f58a4f ffe09a a4556a 6c3d66 452f5f 2a2550 171736 ffc7a0 3c2a50 c9607a'),
    night: pal('060d24 122550 2f5480 f2f6ff 31557e 1f426a 163356 0d2341 071529 b9d4f2 0e1f3d 233f6c'),
  },
  caravel: {
    dawn: pal('f0d2ae f4dfc0 f9ecd6 c4552f c9cdb4 a9c0ae 8aae9f 67938b 4b7a75 fbf5e3 d8b98a f9ecd6'),
    day: pal('f0e0b6 f3e6c3 f8efd8 c9772e b9cdb8 9dbdae 7faaa0 5f918c 467875 fbf5e3 d9c08a fbf3dd'),
    dusk: pal('e4bd8c ebcca0 f4dfbf b5452a b9b79a 9aae9c 7b9b90 5a817c 416a68 f7ebcf c7a06c f0d6ae'),
    night: pal('bdb898 cbc5a7 dcd5ba f9f3e0 93a79d 7d978f 64837f 4a6b6b 355354 f1ead2 a89a74 d5ceb1'),
  },
  steamship: {
    dawn: pal('d98d52 eeb775 f8e1b4 c9482f 6d9a8d 4d837d 346a6b 215056 14373e f8e6bf 8e6b4b fbecc9'),
    day: pal('6fa9a4 a9cbb6 f3e6c2 e8873a 5d9a98 3f7f84 2a666e 194c57 0f353f fbf3dc 6f8c78 fbf3dc'),
    dusk: pal('6d2530 b1452f ea9142 f9d684 8a4a3c 5e3a3e 3f2f3b 2a2531 191823 f4b56a 3f2024 cf6a38'),
    night: pal('10121c 1e2437 3b4a5e f4e2b4 33485a 273c4c 1c2e3c 13212d 0b151e d6c69a 0d1018 2c3547'),
  },
  radar: {
    day: pal('031511 052019 0a3527 7dffb2 06281d 062a1f 05241a 041c14 03130e 7dffb2 1f6b49 0b3a2a'),
  },
  satellite: {
    dawn: pal('7c9fd0 c7c2dc fbdcc6 fff3dc 8fb4cc 6a9dbb 4b83a5 30688b 1d4c6b ffffff 8aa7a6 fff1e6'),
    day: pal('5fb4e0 a5d8ee e6f5f8 ffffff 5cb3cf 3a9bbd 2484a8 156a8d 0d4f6d ffffff 7fb59e ffffff'),
    dusk: pal('2d3d73 8a6f9f f5a98a ffe6b8 7d86ac 5a7199 405b84 2a456c 192f50 ffe0cc 4c5573 e59a96'),
    night: pal('081428 10294a 23507b eaf4ff 215078 183f62 11304d 0b2138 061424 cfe6ff 0b1d33 1b3f66'),
  },
};
const paletteFor = (era, sky) => PALETTES[era][sky] ?? PALETTES[era].day;

let uid = 0;
const n = (v) => (Math.round(v * 10) / 10).toString();

/** A small seeded random number generator (mulberry32). */
function rng(seed) {
  let a = (seed * 2654435761) >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- waves ----------

/** The top of a sine wave as smooth curves. The shape at x = 0 is rising. */
function waveLine(length, height, base, from, to) {
  const q = length / 4;
  const c = q / (Math.PI / 2);
  const start = Math.floor(from / length) * length;
  let d = `M${n(start)} ${n(base)}`;
  for (let x = start; x < to; x += length) {
    const y = (k) => n(base - height * k);
    const at = (dx) => n(x + dx);
    // Four quarter waves, each a curve that follows a sine to within a hair.
    d += `C${at(0.5123 * c)} ${y(0.5123)} ${at(1.0023 * c)} ${y(1)} ${at(q)} ${y(1)}`;
    d += `C${at(2 * q - 1.0023 * c)} ${y(1)} ${at(2 * q - 0.5123 * c)} ${y(0.5123)} ${at(2 * q)} ${y(0)}`;
    d += `C${at(2 * q + 0.5123 * c)} ${y(-0.5123)} ${at(2 * q + 1.0023 * c)} ${y(-1)} ${at(3 * q)} ${y(-1)}`;
    d += `C${at(4 * q - 1.0023 * c)} ${y(-1)} ${at(4 * q - 0.5123 * c)} ${y(-0.5123)} ${at(4 * q)} ${y(0)}`;
  }
  return d;
}

/** Length along one full wave, so foam dashes repeat exactly once per wave. */
function arcLength(length, height) {
  let sum = 0;
  let px = 0;
  let py = 0;
  for (let i = 1; i <= 200; i++) {
    const x = (length * i) / 200;
    const y = height * Math.sin((2 * Math.PI * i) / 200);
    sum += Math.hypot(x - px, y - py);
    [px, py] = [x, y];
  }
  return sum;
}

const LEFT = 1040; // how far each layer reaches to either side of the ship
const RIGHT = 1120;
// Back to front. The third is the wave that carries the ship.
const WAVES = [
  { length: 300, height: 4, base: 82, seconds: 15 },
  { length: 380, height: 6.5, base: 62, seconds: 11 },
  { length: 480, height: 9, base: 42, seconds: 7.5 },
  { length: 620, height: 11, base: 13, seconds: 6.2 },
];
export const SHIP_WAVE = WAVES[2];

// ---------- the sea's own clock ----------

// Moving water costs the graphics chip a little all the time, and a laptop its
// battery. So the sea rests while the banner is scrolled out of sight, and once
// Compass has not been the window in use for a while. Its clock stops with it.
const AWAY_MS = 30_000;
let restedAt = null;
let lost = 0;
let away = false;
let inView = true;
let watcher = null;
let timer = null;

const seaTime = () => (restedAt ?? globalThis.performance?.now() ?? 0) - lost;

function settle() {
  const resting = away || !inView;
  if (resting === (restedAt !== null)) return;
  if (resting) restedAt = performance.now();
  else {
    lost += performance.now() - restedAt;
    restedAt = null;
  }
  document.documentElement.dataset.sea = resting ? 'resting' : 'moving';
}

function leaveSoon() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    away = true;
    settle();
  }, AWAY_MS);
}

/** Watches the scene just drawn. Call it each time, with null when there is none. */
export function tendSea(scene) {
  if (!watcher) {
    watcher = new IntersectionObserver((entries) => {
      inView = entries.at(-1).isIntersecting;
      settle();
    });
    window.addEventListener('blur', leaveSoon);
    window.addEventListener('focus', () => {
      clearTimeout(timer);
      away = false;
      settle();
    });
    if (!document.hasFocus()) leaveSoon();
  }
  watcher.disconnect();
  if (scene) watcher.observe(scene);
}

/** Where in its cycle a layer is now, so a redraw of the page never makes the sea jump. */
const phase = (now, seconds) => `-${n(((now / 1000) % seconds) * 100) / 100}s`;

function waveLayer(i, p, era, now) {
  const { length, height, base, seconds } = WAVES[i];
  const u = `wv${(uid += 1)}`;
  const tall = base + height + 4;
  const top = height + 3;
  const shape = waveLine(length, height, top, -LEFT, RIGHT + length);
  const arc = arcLength(length, height);
  const color = p.waves[i];
  const next = p.waves[i + 1] ?? color;
  // Water texture: the same line again lower down, broken into short strokes.
  const ripple = (dy, on, off, o) =>
    `<path d="${waveLine(length, height * 0.7, top + dy, -LEFT, RIGHT + length)}" fill="none" stroke="${p.foam}" stroke-opacity="${o}" stroke-width="1.4" stroke-linecap="round" stroke-dasharray="${n(on)} ${n(arcLength(length, height * 0.7) - on)}" stroke-dashoffset="${n(-off)}"/>`;
  let crest;
  if (era === 'radar') {
    crest = `<path d="${shape}" fill="none" stroke="${p.foam}" stroke-width="${i > 1 ? 1.8 : 1.2}" stroke-opacity="${[0.3, 0.45, 0.85, 0.6][i]}"/>`;
  } else if (era === 'caravel') {
    crest = `<path d="${shape}" fill="none" stroke="#3d2a1a" stroke-width="${i > 1 ? 1.6 : 1.1}" stroke-opacity="${[0.4, 0.55, 0.8, 0.8][i]}"/>${ripple(8, length * 0.16, length * 0.08, 0.7)}${i > 1 ? ripple(17, length * 0.1, length * 0.5, 0.5) : ''}`;
  } else {
    crest = `<path d="${shape}" fill="none" stroke="${p.foam}" stroke-opacity="${[0.22, 0.26, 0.34, 0.2][i]}" stroke-width="1.3"/>
      <path d="${shape}" fill="none" stroke="${p.foam}" stroke-opacity="${[0.4, 0.5, 0.75, 0.45][i]}" stroke-width="${i > 1 ? 2.6 : 1.8}" stroke-linecap="round" stroke-dasharray="${n(arc * 0.2)} ${n(arc * 0.8)}" stroke-dashoffset="${n(-arc * 0.15)}"/>
      ${ripple(9, length * 0.12, length * 0.1, 0.2)}${i > 1 ? ripple(19, length * 0.08, length * 0.52, 0.16) : ''}`;
  }
  return `<div class="sea-wave" style="height:${n(tall)}px;left:-${LEFT}px;--len:-${length}px;--t:${seconds}s;--d:${phase(now, seconds)}">
    <svg width="${LEFT + RIGHT}" height="${n(tall)}" viewBox="${-LEFT} 0 ${LEFT + RIGHT} ${n(tall)}"><defs><linearGradient id="${u}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="${next}"/></linearGradient></defs>
      <path d="${shape}V${n(tall)}H${-LEFT - length}Z" fill="url(#${u})"/>${crest}</svg></div>`;
}

// ---------- skies ----------

const HORIZON = 92; // px above the bottom of the banner

function stars(r, count, color) {
  let out = '';
  for (let i = 0; i < count; i++) out += `<circle cx="${n(28 + r() * 72)}%" cy="${n(r() * 58)}%" r="${n(0.4 + r() ** 3 * 1.3)}" fill="${color}" opacity="${n(0.35 + r() * 0.65)}"/>`;
  return out;
}

/** Flat-bottomed clouds in two tones, lit from the right. */
function cloud(x, y, w, color, opacity) {
  const h = w * 0.2;
  return `<svg x="${x}%" y="${y}%" overflow="visible"><path opacity="${opacity}" fill="${color}" d="M${n(-w / 2)} 0Q${n(-w * 0.44)} ${n(-h * 0.7)} ${n(-w * 0.26)} ${n(-h * 0.55)}Q${n(-w * 0.16)} ${n(-h * 1.5)} ${n(w * 0.02)} ${n(-h * 1.1)}Q${n(w * 0.16)} ${n(-h * 1.7)} ${n(w * 0.27)} ${n(-h * 0.7)}Q${n(w * 0.42)} ${n(-h * 0.8)} ${n(w / 2)} 0Q0 ${n(h * 0.26)} ${n(-w / 2)} 0Z"/></svg>`;
}

function gulls(x, y, color) {
  const one = (dx, dy, s) => `<path transform="translate(${dx} ${dy}) scale(${s})" d="M-9 -1Q-5 -6 0 0Q5 -6 9 -1"/>`;
  return `<svg x="${x}%" y="${y}%" overflow="visible"><g fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" opacity="0.75">${one(0, 0, 1)}${one(26, 10, 0.75)}${one(-18, 16, 0.6)}</g></svg>`;
}

/** A headland with a lighthouse, far off to the right. Its lamp guides you in after dark. */
function headland(p, dark, u) {
  return `<svg x="95%" y="100%" overflow="visible"><g transform="translate(0 -${HORIZON})">
      ${dark ? `<path d="M-14 -51L-420 -96L-420 -22Z" fill="url(#${u}beam)"/>` : ''}
      <path d="M-128 1Q-104 -7 -88 -9Q-70 -20 -48 -19Q-34 -27 -14 -26Q12 -29 34 -23Q62 -26 130 -16V4H-128Z" fill="${p.land}"/>
      <path d="M-19 -25L-17 -47H-11L-9 -25Z" fill="${p.cloud}"/><path d="M-18.4 -31.5L-17.8 -38H-10.2L-9.6 -31.5Z" fill="#a8322a"/>
      <path d="M-18 -47H-10V-55H-18Z" fill="${dark ? '#ffe9a8' : p.land}"/><path d="M-20 -54.5L-14 -61L-8 -54.5Z" fill="${p.land}"/>
    </g></svg>`;
}

function sun(p, sky, u, { x = 80, rays = false } = {}) {
  const night = sky === 'night';
  const up = { dawn: 22, day: 116, dusk: 12, night: 108 }[sky];
  const r = night ? 15 : sky === 'day' ? 17 : 27;
  let ray = '';
  if (rays && !night) {
    for (let i = 0; i < 15; i++) {
      const a = (-Math.PI * (i + 0.5)) / 15;
      ray += `<path d="M0 0L${n(Math.cos(a - 0.05) * 900)} ${n(Math.sin(a - 0.05) * 900)}L${n(Math.cos(a + 0.05) * 900)} ${n(Math.sin(a + 0.05) * 900)}Z"/>`;
    }
    ray = `<g fill="${p.cloud}" opacity="0.2">${ray}</g>`;
  }
  return `<svg x="${x}%" y="100%" overflow="visible"><g transform="translate(0 -${HORIZON + up})">${ray}
      <circle r="${n(r * 5.2)}" fill="url(#${u}glow)"/>
      ${night ? `<path transform="rotate(-24)" d="M0 -${r}A${r} ${r} 0 1 1 0 ${r}A${n(r * 1.25)} ${n(r * 1.25)} 0 0 0 0 -${r}Z" fill="${p.sun}"/>` : `<circle r="${r}" fill="${p.sun}"/>`}</g></svg>`;
}

/** The glitter path the sun or moon lays on the water. */
function glitter(p, x) {
  let out = '';
  [[2, 34], [8, 50], [14, 40], [21, 62], [29, 46], [37, 72]].forEach(([y, w], i) => (out += `<path d="M${n(-w / 2 + (i % 2) * 7)} ${y}h${w}"/>`));
  return `<svg x="${x}%" y="100%" overflow="visible"><g transform="translate(0 -${HORIZON})" stroke="${p.sun}" stroke-width="2" stroke-linecap="round" opacity="0.5">${out}</g></svg>`;
}

function defs(p, u, stops) {
  return `<defs>
    <linearGradient id="${u}sky" x1="0" y1="0" x2="0" y2="1">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>
    <radialGradient id="${u}glow"><stop offset="0" stop-color="${p.sun}" stop-opacity="0.75"/><stop offset="0.3" stop-color="${p.sun}" stop-opacity="0.28"/><stop offset="1" stop-color="${p.sun}" stop-opacity="0"/></radialGradient>
    <linearGradient id="${u}beam"><stop offset="0" stop-color="#ffe9a8" stop-opacity="0"/><stop offset="1" stop-color="#ffe9a8" stop-opacity="0.42"/></linearGradient>
  </defs>`;
}
const farSea = (p) => `<svg y="100%" overflow="visible" width="100%"><rect y="-${HORIZON}" width="100%" height="${HORIZON}" fill="${p.far}"/></svg>`;

const BACKDROPS = {
  tallship(p, sky, r, u) {
    const night = sky === 'night';
    const c = (x, y, w, o) => cloud(x, y, w, p.cloud, o);
    return `${defs(p, u, [[0, p.top], [0.4, p.mid], [0.64, p.low]])}<rect width="100%" height="100%" fill="url(#${u}sky)"/>
      ${night ? stars(r, 90, '#fff') : ''}${sun(p, sky, u)}
      ${c(46, 30, 250, night ? 0.4 : 0.55)}${c(93, 22, 210, night ? 0.35 : 0.5)}${c(72, 50, 330, night ? 0.3 : 0.4)}${c(30, 46, 170, 0.3)}
      ${sky === 'day' || sky === 'dawn' ? gulls(47, 36, sky === 'day' ? '#35566b' : '#3c3658') : ''}
      ${farSea(p)}${glitter(p, 80)}${headland(p, sky === 'dusk' || night, u)}`;
  },
  steamship(p, sky, r, u) {
    // Flat bands and rays, as a printer would lay down a travel poster.
    const night = sky === 'night';
    return `${defs(p, u, [[0, p.top], [0.26, p.top], [0.26, p.mid], [0.47, p.mid], [0.47, p.low], [1, p.low]])}<rect width="100%" height="100%" fill="url(#${u}sky)"/>
      ${night ? stars(r, 46, p.sun) : ''}${sun(p, sky, u, { x: 84, rays: true })}
      ${cloud(40, 40, 230, p.cloud, night ? 0.4 : 0.6)}${cloud(97, 34, 200, p.cloud, night ? 0.4 : 0.55)}
      ${farSea(p)}${glitter(p, 84)}${headland(p, sky === 'dusk' || night, u)}`;
  },
  caravel(p, sky, r, u) {
    // An old chart: rhumb lines from a wind rose, an inked coast, a sun with a face of rays.
    const ink = '#3d2a1a';
    let rhumbs = '';
    for (let i = 0; i < 32; i++) {
      const a = (Math.PI * i) / 16;
      rhumbs += `<path d="M0 0L${n(Math.cos(a) * 1500)} ${n(Math.sin(a) * 1500)}" stroke="${i % 4 === 0 ? '#a63d2a' : i % 2 === 0 ? '#4b7a75' : ink}" stroke-opacity="${i % 4 === 0 ? 0.34 : 0.2}"/>`;
    }
    const night = sky === 'night';
    const up = { dawn: 34, day: 104, dusk: 30, night: 100 }[sky];
    let rays = '';
    for (let i = 0; i < 16; i++) rays += `<path transform="rotate(${i * 22.5})" d="${i % 2 ? 'M-2.4 -21Q3 -27 0 -34Q-3 -27 2.4 -21Z' : 'M-3.4 -20L0 -39L3.4 -20Z'}"/>`;
    return `${defs(p, u, [[0, p.top], [0.5, p.mid], [1, p.low]])}<rect width="100%" height="100%" fill="url(#${u}sky)"/>
      <svg x="40%" y="62%" overflow="visible"><g fill="none" stroke-width="0.9">${rhumbs}</g></svg>
      <svg x="83%" y="100%" overflow="visible"><g transform="translate(0 -${HORIZON + up})" stroke="${ink}" stroke-width="1.2">
        ${night ? `<path d="M8 -20A21 21 0 1 0 8 20A17 17 0 1 1 8 -20Z" fill="${p.sun}"/>` : `<g fill="${p.sun}">${rays}</g><circle r="17" fill="#f2c667"/><path d="M-6.5 -3q2.5 -2.5 5 0M2 -3q2.5 -2.5 5 0M-6 5.5q6 5 12 0M0 -2v4.5" fill="none"/>`}</g></svg>
      ${night ? [[52, 16], [60, 30], [70, 12], [93, 22], [47, 38], [76, 34]].map(([x, y]) => `<svg x="${x}%" y="${y}%" overflow="visible"><path d="M0 -6L1.5 -1.5L6 0L1.5 1.5L0 6L-1.5 1.5L-6 0L-1.5 -1.5Z" fill="${p.sun}" stroke="${ink}" stroke-width="0.8"/></svg>`).join('') : ''}
      ${farSea(p)}
      <svg y="100%" overflow="visible" width="100%"><path d="M0 -${HORIZON}H4000" stroke="${ink}" stroke-width="1.2" opacity="0.7"/></svg>
      <svg x="96%" y="100%" overflow="visible"><g transform="translate(0 -${HORIZON})" stroke="${ink}" stroke-width="1.3" stroke-linejoin="round">
        <path d="M-120 0Q-108 -9 -92 -8Q-80 -22 -60 -18Q-46 -32 -24 -26Q-2 -36 24 -24Q50 -28 120 -14V0Z" fill="${p.land}"/>
        <path d="M-92 -8q9 -1 14 5M-60 -18q12 2 16 13M-24 -26q12 4 14 18" fill="none" stroke-width="0.8" opacity="0.7"/>
        <path d="M-14 -27V-42H-8V-47L-4 -52L0 -47V-42H6V-27Z" fill="${p.low}"/></g></svg>
      ${sky === 'day' || sky === 'dawn' ? gulls(48, 30, ink) : ''}`;
  },
  radar(p, sky, r, u) {
    let rings = '';
    for (let i = 1; i <= 6; i++) rings += `<circle r="${i * 58}" stroke-opacity="${i % 2 ? 0.2 : 0.34}"/>`;
    let ticks = '';
    for (let i = 0; i < 72; i++) ticks += `<path transform="rotate(${i * 5})" d="M0 -290v${i % 6 === 0 ? 14 : 7}"/>`;
    let grid = '';
    for (let x = 0; x < 40; x++) grid += `<path d="M${x * 48} 0V400"/>`;
    for (let y = 0; y < 9; y++) grid += `<path d="M0 ${y * 48}H2000"/>`;
    const blips = [[-150, -96, 3.4], [118, -122, 4], [176, -58, 3], [-228, -60, 2.6], [60, -176, 2.8]].map(([x, y, s]) => `<ellipse cx="${x}" cy="${y}" rx="${s * 1.7}" ry="${s}" fill="${p.sun}"/><ellipse cx="${x - 9}" cy="${y + 3}" rx="${s * 1.2}" ry="${s * 0.7}" fill="${p.sun}" opacity="0.35"/>`).join('');
    return `<defs><radialGradient id="${u}bg" cx="0.68" cy="0.62" r="0.75"><stop offset="0" stop-color="${p.low}"/><stop offset="0.55" stop-color="${p.mid}"/><stop offset="1" stop-color="${p.top}"/></radialGradient></defs>
      <rect width="100%" height="100%" fill="url(#${u}bg)"/><g fill="none" stroke="${p.sun}" stroke-opacity="0.06">${grid}</g>
      <svg x="68%" y="100%" overflow="visible"><g transform="translate(0 -${HORIZON + 8})" fill="none" stroke="${p.sun}">${rings}<path d="M-350 0H350M0 -350V350" stroke-opacity="0.24"/><g stroke-opacity="0.45">${ticks}</g><g stroke="none">${blips}</g></g></svg>`;
  },
  satellite(p, sky, r, u) {
    const night = sky === 'night';
    const turbine = (x, s, a) => `<svg x="${x}%" y="100%" overflow="visible"><g transform="translate(0 -${HORIZON}) scale(${s})" stroke="${night ? '#8fb0cc' : '#ffffff'}" stroke-width="2.2" stroke-linecap="round"><path d="M0 0V-44"/>${[0, 120, 240].map((k) => `<path transform="translate(0 -44) rotate(${k + a})" d="M0 0V-23"/>`).join('')}</g></svg>`;
    const sat = (x, y, s, turn) => `<svg x="${x}%" y="${y}%" overflow="visible"><g transform="rotate(${turn}) scale(${s})"><path d="M-30 -7H-10V7H-30ZM10 -7H30V7H10Z" fill="#2f6fae" stroke="#dcebf7" stroke-width="1.4"/><path d="M-23.3 -7V7M-16.6 -7V7M16.6 -7V7M23.3 -7V7M-10 0H10" stroke="#dcebf7" stroke-width="1.1"/><path d="M-7 -8H7V8H-7Z" fill="#f4f8fb"/><path d="M-6 8L0 15L6 8Z" fill="#d8a53a"/></g></svg>`;
    return `${defs(p, u, [[0, p.top], [0.4, p.mid], [0.63, p.low]])}<rect width="100%" height="100%" fill="url(#${u}sky)"/>
      ${night ? stars(r, 70, '#fff') : ''}${sun(p, sky, u, { x: 90 })}${cloud(45, 44, 210, p.cloud, night ? 0.35 : 0.7)}${cloud(99, 42, 180, p.cloud, night ? 0.3 : 0.6)}
      ${farSea(p)}${glitter(p, 90)}${turbine(86.5, 0.8, 12)}${turbine(91, 1, 50)}${turbine(96, 0.72, 84)}
      ${sat(80, 17, 0.72, -18)}${sat(47, 21, 0.6, 14)}`;
  },
};

// ---------- the whole scene ----------

const SHIPS = {
  tallship: { draw: tallShip, scale: 1, heave: 9, pitch: 3.6 },
  caravel: { draw: caravel, scale: 1.02, heave: 10, pitch: 4.6 },
  steamship: { draw: liner, scale: 0.98, heave: 5, pitch: 1.3 },
  radar: { draw: radarShip, scale: 0.94, heave: 6.5, pitch: 2 },
  satellite: { draw: boxShip, scale: 0.96, heave: 4.5, pitch: 1.1 },
};

/** The era's ship alone, for theme cards. Same shape at any size. */
export function shipPicture(era, className = '') {
  const { draw } = SHIPS[era] ?? SHIPS[DEFAULT_ERA];
  return `<svg class="${className}" viewBox="-205 -198 410 218" aria-hidden="true" focusable="false">${draw()}</svg>`;
}

/**
 * Markup for the banner. sky: dawn, day, dusk or night. seed varies the stars.
 * Returns an HTML string for the html`` helper's raw().
 */
export function seaScene({ era = DEFAULT_ERA, sky = 'day', seed = 1, className = '' } = {}) {
  const e = SHIPS[era] ? era : DEFAULT_ERA;
  const k = SKIES.includes(sky) ? sky : 'day';
  const p = paletteFor(e, k);
  const u = `sk${(uid += 1)}`;
  const ship = SHIPS[e];
  const now = seaTime();
  const w = (v) => n(v * ship.scale);
  const extra = {
    steamship: [-84, -40, 4, 48].map((x) => `<svg class="sea-smoke" style="left:${x - 310}px;top:-186px" width="340" height="80" viewBox="-310 -64 340 80">${smoke(k === 'night' ? '#6d7686' : '#3b3532')}</svg>`).join(''),
    satellite: '<span class="sea-ping"></span><span class="sea-ping sea-ping-2"></span>',
  }[e] ?? '';
  return `<div class="sea sea-${e} sky-${k} ${className}">
    <svg class="sea-sky" width="100%" height="100%" aria-hidden="true" focusable="false">${BACKDROPS[e](p, k, rng(seed * 7919 + 17), u)}</svg>
    ${e === 'radar' ? `<div class="sea-sweep" style="--d:${phase(now, 5)}"></div>` : ''}
    <div class="sea-anchor" aria-hidden="true">
      ${waveLayer(0, p, e, now)}${waveLayer(1, p, e, now)}
      <div class="sea-ship" style="--heave:${ship.heave}px;--pitch:${ship.pitch}deg;--t:${SHIP_WAVE.seconds}s;--d:${phase(now, SHIP_WAVE.seconds)};bottom:${SHIP_WAVE.base}px"><div class="sea-pitch">
        ${extra}<svg style="left:${w(-205)}px;top:${w(-203)}px" width="${w(410)}" height="${w(228)}" viewBox="-205 -203 410 228">${ship.draw({ ...(e === 'radar' ? {} : { sea: p.waves[2] }) })}</svg>
      </div></div>
      ${waveLayer(2, p, e, now)}${waveLayer(3, p, e, now)}
    </div>
  </div>`;
}
