// Built-in pictures for projects. Each is drawn here as SVG from a seed, so a
// project keeps the same picture between visits and nothing is downloaded. The
// names match ART_PRESETS in src/core/images.js. A picture you chose yourself
// is an <img> instead. The Overview banner has its own file, sea.js.

import { boxShip, caravel, liner, tallShip } from './ships.js';

export const PRESETS = [
  ['lighthouse', 'Lighthouse'],
  ['ship', 'Under sail'],
  ['compass', 'Compass rose'],
  ['chart', 'Sea chart'],
  ['whale', 'Whale'],
  ['anchor', 'Anchor'],
  ['wave', 'Great wave'],
  ['harbor', 'Harbor lights'],
  ['stars', 'By the stars'],
  ['sextant', 'Sextant'],
];
/** Pictures chosen before the nautical redesign, and what each became. */
const RENAMED = { planet: 'lighthouse', nebula: 'wave', moon: 'harbor', constellation: 'stars', comet: 'whale', aurora: 'chart', trails: 'sextant', galaxy: 'anchor' };

const W = 400;
const H = 225;
let uid = 0;
const f = (n) => (Math.round(n * 10) / 10).toString();

// sky top, sky low | sun | far sea, near sea | land | foam | accent
const COLORS = [
  ['#173a5e', '#f0a06b', '#ffe6b0', '#4e6f8c', '#12304e', '#1d2f47', '#ffe9d2', '#e2603f'],
  ['#2d7fae', '#dff0ea', '#fff6d8', '#4c9bb4', '#125a7a', '#3c6f6b', '#ffffff', '#e8a33c'],
  ['#2a1b46', '#e0705a', '#ffd896', '#7a4260', '#24203f', '#1d1833', '#ffd9c2', '#f2b04a'],
  ['#0a1a38', '#3a6590', '#f4f7ff', '#234a72', '#091c36', '#07142a', '#cfe2f7', '#efc56c'],
  ['#1c5a5c', '#e9d9a4', '#fff2c6', '#4a8c86', '#144a50', '#274d48', '#fbf5df', '#c94c33'],
  ['#5b7f95', '#f3e2d0', '#ffffff', '#7fa1ac', '#2f5568', '#4d6470', '#ffffff', '#c2452f'],
  ['#5c2433', '#eda35c', '#ffe3a3', '#96504a', '#3a2030', '#2b1622', '#ffe0bd', '#f0b658'],
  ['#0e3b45', '#8fcfc0', '#f7ffef', '#3a8b8b', '#0b3a44', '#123038', '#eafff6', '#ff9b62'],
];
const palette = (s) => {
  const [top, low, sun, far, near, land, foam, accent] = COLORS[Math.abs(s) % COLORS.length];
  return { top, low, sun, far, near, land, foam, accent };
};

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

function hashText(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return h >>> 0;
}

// ---------- shared pieces ----------

const gradient = (id, a, b, { x2 = 0, y2 = 1 } = {}) => `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;

function sky(u, p, horizon) {
  return `<defs>${gradient(`${u}k`, p.top, p.low)}<radialGradient id="${u}g"><stop offset="0" stop-color="${p.sun}" stop-opacity="0.8"/><stop offset="1" stop-color="${p.sun}" stop-opacity="0"/></radialGradient></defs><rect width="${W}" height="${horizon}" fill="url(#${u}k)"/>`;
}
const sunAt = (u, p, x, y, r) => `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r * 4)}" fill="url(#${u}g)"/><circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="${p.sun}"/>`;

/** One wave across the picture, filled to the bottom, with a broken line of foam. */
function swell(y, height, length, shift, color, foam, o = 0.6) {
  let d = '';
  for (let x = -length + shift; x < W + length; x += length) d += `${d ? '' : `M${f(x)} ${y}`}q${f(length / 4)} ${f(-height * 2)} ${f(length / 2)} 0t${f(length / 2)} 0`;
  return `<path d="${d}V${H}H0Z" fill="${color}"/><path d="${d}" fill="none" stroke="${foam}" stroke-opacity="${o}" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="${f(length * 0.3)} ${f(length * 0.42)}"/>`;
}
const mix = (a, b, t) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')}`;
const sea = (p, y, r, { height = 5 } = {}) =>
  `<rect y="${y}" width="${W}" height="${H - y}" fill="${p.far}"/>${[0, 1, 2].map((i) => swell(y + 14 + i * 24, height + i * 1.6, 120 + i * 44, r() * 100, mix(p.far, p.near, (i + 1) / 3), p.foam, 0.35 + i * 0.12)).join('')}`;

function cloud(x, y, w, color, o) {
  const h = w * 0.2;
  return `<path transform="translate(${f(x)} ${f(y)})" opacity="${o}" fill="${color}" d="M${f(-w / 2)} 0Q${f(-w * 0.44)} ${f(-h * 0.7)} ${f(-w * 0.26)} ${f(-h * 0.55)}Q${f(-w * 0.16)} ${f(-h * 1.5)} ${f(w * 0.02)} ${f(-h * 1.1)}Q${f(w * 0.16)} ${f(-h * 1.7)} ${f(w * 0.27)} ${f(-h * 0.7)}Q${f(w * 0.42)} ${f(-h * 0.8)} ${f(w / 2)} 0Q0 ${f(h * 0.26)} ${f(-w / 2)} 0Z"/>`;
}

function starField(r, n, bottom) {
  let out = '';
  for (let i = 0; i < n; i++) out += `<circle cx="${f(r() * W)}" cy="${f(r() * bottom)}" r="${f(0.4 + r() ** 3 * 1.4)}" fill="#fff" opacity="${f(0.35 + r() * 0.6)}"/>`;
  return out;
}

// ---------- the pictures ----------

function lighthouse(u, r, p) {
  const x = 262 + r() * 40;
  return `${sky(u, p, 170)}<defs>${gradient(`${u}b`, p.sun, p.sun, { x2: 1, y2: 0 })}<linearGradient id="${u}l"><stop offset="0" stop-color="${p.sun}" stop-opacity="0"/><stop offset="1" stop-color="${p.sun}" stop-opacity="0.6"/></linearGradient>
      <linearGradient id="${u}t"><stop offset="0" stop-color="#b9ae9d"/><stop offset="0.65" stop-color="#fff8ea"/></linearGradient></defs>
    ${sunAt(u, p, 82, 128, 17)}${cloud(150, 52, 150, p.low, 0.5)}${cloud(356, 84, 120, p.low, 0.4)}
    <path d="M${f(x)} 45L-20 8V112Z" fill="url(#${u}l)"/>
    ${sea(p, 148, r)}
    <path d="M${f(x - 150)} 225Q${f(x - 104)} 168 ${f(x - 60)} 164Q${f(x - 40)} 146 ${f(x - 16)} 147Q${f(x + 40)} 140 ${f(x + 74)} 156Q${f(x + 124)} 152 420 176V225Z" fill="${p.land}"/>
    <path d="M${f(x - 60)} 164Q${f(x - 40)} 146 ${f(x - 16)} 147Q${f(x + 40)} 140 ${f(x + 74)} 156Q${f(x + 124)} 152 420 176" fill="none" stroke="${p.low}" stroke-opacity="0.5" stroke-width="2.4"/>
    <path d="M${f(x - 17)} 150L${f(x - 10)} 62H${f(x + 10)}L${f(x + 17)} 150Z" fill="url(#${u}t)"/>
    <path d="M${f(x - 15.4)} 130L${f(x - 13.6)} 108H${f(x + 13.6)}L${f(x + 15.4)} 130ZM${f(x - 12)} 87L${f(x - 10.6)} 69H${f(x + 10.6)}L${f(x + 12)} 87Z" fill="${p.accent}"/>
    <path d="M${f(x - 15)} 62H${f(x + 15)}V57H${f(x - 15)}ZM${f(x - 12)} 36Q${f(x)} 20 ${f(x + 12)} 36Z" fill="${p.land}"/>
    <path d="M${f(x - 9)} 36H${f(x + 9)}V57H${f(x - 9)}Z" fill="${p.sun}"/><path d="M${f(x)} 36V57M${f(x)} 27V17" stroke="${p.land}" stroke-width="2"/>
    <path d="M${f(x + 26)} 152V130L${f(x + 43)} 118L${f(x + 60)} 130V155Z" fill="#efe4d0"/><path d="M${f(x + 22)} 132L${f(x + 43)} 114L${f(x + 64)} 132Z" fill="${p.accent}"/><path d="M${f(x + 38)} 136h9v9h-9z" fill="${p.sun}"/>
    ${swell(212, 6, 150, r() * 90, p.near, p.foam, 0.7)}`;
}

function ship(u, r, p, s) {
  const draw = [tallShip, caravel, tallShip, liner, tallShip, boxShip][Math.abs(s) % 6];
  const x = 196 + r() * 24;
  return `${sky(u, p, 160)}${sunAt(u, p, x + 104, 118, 24)}${cloud(80, 60, 160, p.low, 0.5)}${cloud(330, 44, 130, p.low, 0.4)}
    ${sea(p, 142, r)}<g transform="translate(${f(x)} 187) scale(${draw === tallShip || draw === caravel ? 0.9 : 0.86}) rotate(-2)">${draw({ sea: p.near })}</g>${swell(191, 5, 170, r() * 100, mix(p.far, p.near, 0.8), p.foam, 0.7)}${swell(212, 6, 210, r() * 100, p.near, p.foam, 0.5)}`;
}

/** The 32-point rose, as engravers drew it: long points over short, half in shade. */
function compass(u, r, p) {
  const cx = 200;
  const cy = 113;
  const point = (deg, long, wide, light, dark) => `<g transform="rotate(${f(deg)} ${cx} ${cy})"><path d="M${cx} ${cy - long}L${cx + wide} ${cy - wide}L${cx} ${cy}Z" fill="${dark}"/><path d="M${cx} ${cy - long}L${cx - wide} ${cy - wide}L${cx} ${cy}Z" fill="${light}"/></g>`;
  let ticks = '';
  for (let i = 0; i < 72; i++) ticks += `<path transform="rotate(${i * 5} ${cx} ${cy})" d="M${cx} ${cy - 93}v${i % 2 ? 4 : 8}"/>`;
  let rhumbs = '';
  for (let i = 0; i < 32; i++) rhumbs += `<path transform="rotate(${i * 11.25} ${cx} ${cy})" d="M${cx} ${cy - 101}V-200"/>`;
  const tilt = -14 + r() * 28;
  return `<defs>${gradient(`${u}k`, p.near, mix(p.far, p.near, 0.35), { x2: 1 })}</defs><rect width="${W}" height="${H}" fill="url(#${u}k)"/>
    <g stroke="${p.foam}" stroke-opacity="0.22">${rhumbs}</g>
    <g transform="rotate(${f(tilt)} ${cx} ${cy})">
      <circle cx="${cx}" cy="${cy}" r="101" fill="${p.land}" fill-opacity="0.55" stroke="${p.sun}" stroke-width="2"/><circle cx="${cx}" cy="${cy}" r="81" fill="none" stroke="${p.sun}" stroke-opacity="0.6"/>
      <g stroke="${p.sun}" stroke-width="1.3">${ticks}</g>
      ${[22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5].map((d) => point(d, 50, 7, p.far, p.top)).join('')}
      ${[45, 135, 225, 315].map((d) => point(d, 66, 11, p.low, mix(p.accent, '#000000', 0.25))).join('')}
      ${[0, 90, 180, 270].map((d) => point(d, 84, 14, p.foam, p.accent)).join('')}
      <circle cx="${cx}" cy="${cy}" r="8" fill="${p.sun}" stroke="${p.land}" stroke-width="2"/>
    </g>`;
}

/** Islands with depth contours and a dotted route to an X. */
function chart(u, r, p) {
  const blob = (cx, cy, size, turn, squash) => {
    const pts = [];
    for (let i = 0; i < 11; i++) {
      const a = (Math.PI * 2 * i) / 11;
      const q = size * (1 + 0.2 * Math.sin(2 * a + turn) + 0.12 * Math.sin(3 * a + turn * 2.3) + 0.06 * Math.sin(5 * a + turn));
      pts.push([cx + Math.cos(a) * q * 1.25, cy + Math.sin(a) * q * squash]);
    }
    let d = `M${f((pts[0][0] + pts[10][0]) / 2)} ${f((pts[0][1] + pts[10][1]) / 2)}`;
    pts.forEach(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % 11];
      d += `Q${f(x)} ${f(y)} ${f((x + nx) / 2)} ${f((y + ny) / 2)}`;
    });
    return `${d}Z`;
  };
  const paper = '#f1e3bf';
  const water = mix(p.far, '#dfe9d8', 0.62);
  const islands = [[96 + r() * 26, 76 + r() * 14, 34, r() * 6, 0.8], [300 + r() * 24, 138 + r() * 14, 46, r() * 6, 0.72], [214 + r() * 20, 34 + r() * 8, 13, r() * 6, 0.8], [168 + r() * 20, 186, 15, r() * 6, 0.7]];
  let grid = '';
  for (let x = 40; x < W; x += 60) grid += `M${x} 0V${H}`;
  for (let y = 22; y < H; y += 60) grid += `M0 ${y}H${W}`;
  const [a, b] = islands;
  const from = [a[0] + 54, a[1] + 26];
  const to = [b[0] - 10, b[1] - 6];
  return `<rect width="${W}" height="${H}" fill="${water}"/>
    ${[2.1, 1.7, 1.34].map((k, i) => islands.map(([x, y, s, t, q]) => `<path d="${blob(x, y, s * k, t, q)}" fill="${mix(water, '#ffffff', 0.13 * (i + 1))}" stroke="${p.near}" stroke-opacity="0.25"/>`).join('')).join('')}
    <path d="${grid}" stroke="${p.near}" stroke-opacity="0.2" fill="none"/>
    ${islands.map(([x, y, s, t, q]) => `<path d="${blob(x, y, s, t, q)}" fill="${paper}" stroke="#4b3319" stroke-width="1.8"/>`).join('')}
    <path d="M${f(b[0] - 26)} ${f(b[1] + 12)}l11 -17l10 13l8 -9l14 15M${f(a[0] - 18)} ${f(a[1] + 6)}l9 -14l10 13" fill="none" stroke="#4b3319" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M${f(from[0])} ${f(from[1])}C${f(from[0] + 60)} ${f(from[1] + 66)} ${f(to[0] - 96)} ${f(to[1] - 74)} ${f(to[0])} ${f(to[1])}" fill="none" stroke="${p.accent}" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="1 9"/>
    <path d="M${f(to[0] - 8)} ${f(to[1] - 8)}l16 16m0 -16l-16 16" stroke="${p.accent}" stroke-width="4.6" stroke-linecap="round"/>
    <g transform="translate(352 46)" stroke="#4b3319"><circle r="25" fill="${paper}" fill-opacity="0.75" stroke-width="1.4"/>${[0, 90, 180, 270].map((d) => `<path transform="rotate(${d})" d="M0 -31L5.5 -5.5L0 0Z" fill="${p.accent}" stroke-width="0.8"/><path transform="rotate(${d})" d="M0 -31L-5.5 -5.5L0 0Z" fill="${paper}" stroke-width="0.8"/>`).join('')}</g>`;
}

function whale(u, r, p) {
  const x = 208 + r() * 20;
  const body = mix(p.land, '#000814', 0.2);
  return `${sky(u, p, 170)}${sunAt(u, p, x + 118, 74, 18)}${cloud(74, 60, 150, p.low, 0.5)}
    ${sea(p, 146, r)}
    <path d="M${f(x - 24)} 205Q${f(x - 12)} 150 ${f(x - 7)} 108Q${f(x - 30)} 104 ${f(x - 62)} 72Q${f(x - 84)} 52 ${f(x - 112)} 53Q${f(x - 92)} 34 ${f(x - 58)} 41Q${f(x - 22)} 48 ${f(x)} 76Q${f(x + 22)} 48 ${f(x + 58)} 41Q${f(x + 92)} 34 ${f(x + 112)} 53Q${f(x + 84)} 52 ${f(x + 62)} 72Q${f(x + 30)} 104 ${f(x + 7)} 108Q${f(x + 12)} 150 ${f(x + 26)} 205Z" fill="${body}"/>
    <path d="M${f(x)} 76Q${f(x + 22)} 48 ${f(x + 58)} 41Q${f(x + 92)} 34 ${f(x + 112)} 53Q${f(x + 88)} 47 ${f(x + 60)} 54Q${f(x + 26)} 63 ${f(x + 4)} 92Q${f(x + 9)} 150 ${f(x + 26)} 205H${f(x + 14)}Q${f(x + 2)} 150 ${f(x)} 76Z" fill="${p.low}" opacity="0.32"/>
    <path d="M${f(x - 40)} 66Q${f(x - 20)} 80 ${f(x - 8)} 98M${f(x + 44)} 66Q${f(x + 22)} 80 ${f(x + 8)} 98" stroke="${p.foam}" stroke-opacity="0.3" stroke-width="1.6" fill="none"/>
    <g fill="${p.foam}"><path d="M${f(x - 66)} 186Q${f(x - 54)} 164 ${f(x - 40)} 172Q${f(x - 34)} 154 ${f(x - 20)} 168Q${f(x)} 152 ${f(x + 18)} 168Q${f(x + 34)} 152 ${f(x + 44)} 172Q${f(x + 60)} 164 ${f(x + 70)} 186Z" opacity="0.92"/>
    ${[[-88, 92, 2.4], [-70, 116, 3.2], [88, 96, 2.6], [68, 120, 3], [-46, 132, 2.2], [48, 136, 2.4], [-104, 128, 1.8], [106, 124, 1.8]].map(([dx, y, q]) => `<circle cx="${f(x + dx)}" cy="${y}" r="${q}" opacity="0.8"/>`).join('')}</g>
    ${swell(188, 6, 160, r() * 90, mix(p.far, p.near, 0.8), p.foam, 0.7)}${swell(211, 6, 210, r() * 90, p.near, p.foam, 0.5)}`;
}

function anchor(u, r, p) {
  const metal = `url(#${u}m)`;
  return `<defs>${gradient(`${u}k`, p.far, p.near)}<linearGradient id="${u}m"><stop offset="0" stop-color="${mix(p.foam, p.near, 0.55)}"/><stop offset="0.7" stop-color="${p.foam}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#${u}k)"/>
    <g fill="${p.foam}" opacity="0.12"><path d="M40 -10L150 -10L60 240H-60ZM200 -10H252L210 240H128ZM306 -10H380L360 240H262Z"/></g>
    <path d="M-10 212Q80 190 170 206T420 196V235H-10Z" fill="${p.land}"/>
    <g transform="translate(200 112) rotate(${f(-15 + r() * 30)})">
      <path d="M-68 34Q-56 80 0 84Q56 80 68 34L82 52L88 22L56 34L66 40Q50 62 8 65V-46H-8V65Q-50 62 -66 40L-56 34L-88 22L-82 52Z" fill="${metal}"/>
      <path d="M-44 -40H44V-27H-44Z" fill="${metal}"/><circle cx="-46" cy="-33.5" r="8" fill="${metal}"/><circle cx="46" cy="-33.5" r="8" fill="${metal}"/>
      <circle cy="-66" r="17" fill="none" stroke="${metal}" stroke-width="8"/>
      <path d="M0 -84C62 -102 84 -52 34 -12S-62 28 -26 60S64 78 96 118" fill="none" stroke="${mix(p.accent, '#000000', 0.35)}" stroke-width="9.5" stroke-linecap="round"/>
      <path d="M0 -84C62 -102 84 -52 34 -12S-62 28 -26 60S64 78 96 118" fill="none" stroke="${p.accent}" stroke-width="7" stroke-linecap="round" stroke-dasharray="7 4"/>
    </g>
    <g fill="${p.foam}" opacity="0.55">${[[60, 60, 4], [72, 84, 2.6], [340, 50, 5], [328, 78, 3], [352, 96, 2.2], [92, 128, 3.2], [318, 140, 2.6]].map(([x, y, q]) => `<circle cx="${x}" cy="${y}" r="${q}" fill="none" stroke="${p.foam}" stroke-width="1.4"/>`).join('')}</g>`;
}

function wave(u, r, p) {
  const deep = p.near;
  const mid = mix(p.far, p.near, 0.45);
  return `${sky(u, p, H)}${sunAt(u, p, 306, 84, 25)}
    <path d="M0 176Q80 150 170 170T400 158V225H0Z" fill="${p.far}"/>
    <g transform="translate(318 158) scale(0.17) rotate(-5)">${tallShip({ sea: p.far })}</g>
    <path d="M400 172Q330 160 290 182L280 225H400Z" fill="${mid}"/>
    <path d="M-10 225V92Q40 20 128 22Q214 26 240 88Q206 62 178 78Q206 84 214 108Q186 92 166 108Q140 132 170 170Q210 206 300 200L320 225Z" fill="${deep}"/>
    <path d="M-10 128Q34 52 118 46Q160 44 188 62Q150 60 128 88Q104 128 140 172Q160 196 210 208L190 225H150Q92 190 88 138Q84 100 108 66Q58 78 30 128Q14 164 26 225H-10Z" fill="${mid}"/>
    <path d="M-10 170Q14 104 70 84Q40 120 44 166Q46 200 62 225H-10Z" fill="${p.far}" opacity="0.75"/>
    <path d="M128 22Q214 26 240 88Q232 80 222 77Q230 96 224 104Q216 92 206 90Q216 104 214 108Q200 97 188 98Q196 88 178 78Q186 74 196 74Q178 58 160 60Q168 50 184 52Q160 36 134 40Q140 30 152 30Q140 24 128 22Z" fill="${p.foam}"/>
    <g fill="${p.foam}">${[[250, 72, 3.4], [262, 92, 2.4], [240, 54, 2.8], [228, 118, 2.6], [270, 64, 1.8], [246, 108, 2], [212, 40, 2.4], [198, 126, 2.2]].map(([x, y, q]) => `<circle cx="${x}" cy="${y}" r="${q}"/>`).join('')}</g>
    ${swell(206, 7, 140, r() * 80, deep, p.foam, 0.75)}`;
}

function harbor(u, r, p) {
  const water = 158;
  let houses = '';
  let lights = '';
  let x = -14;
  while (x < 330) {
    const w = 22 + r() * 18;
    const h = 30 + r() * 44 * (1 - Math.abs(x - 130) / 420);
    const c = mix(p.land, [p.accent, p.low, p.far, p.sun][Math.floor(r() * 4)], 0.2 + r() * 0.24);
    houses += `<path d="M${f(x)} ${water}V${f(water - h)}L${f(x + w / 2)} ${f(water - h - 13)}L${f(x + w)} ${f(water - h)}V${water}Z" fill="${c}"/><path d="M${f(x + w * 0.62)} ${water}V${f(water - h - 7)}L${f(x + w)} ${f(water - h)}V${water}Z" fill="#fff" opacity="0.07"/>`;
    for (let wy = water - h + 9; wy < water - 9; wy += 13) for (const k of [0.24, 0.6]) if (r() < 0.62) lights += `<path d="M${f(x + w * k)} ${f(wy)}h4.6v6h-4.6z"/>`;
    x += w + 1;
  }
  let glints = '';
  for (let i = 0; i < 26; i++) glints += `<path d="M${f(r() * 330)} ${f(water + 8 + r() * 50)}h${f(6 + r() * 14)}"/>`;
  const boat = (bx, by, s, hull) => `<g transform="translate(${bx} ${by}) scale(${s})"><path d="M0 -8V-64" stroke="${p.land}" stroke-width="3"/><path d="M4 -60Q30 -34 34 -14H4Z" fill="${p.foam}"/><path d="M-4 -54Q-20 -30 -24 -14H-4Z" fill="${mix(p.foam, p.low, 0.4)}"/><path d="M-36 -9H42Q36 10 22 12H-22Q-34 8 -36 -9Z" fill="${hull}"/><path d="M-36 -9H42L40.5 -4H-35Z" fill="${p.foam}"/></g>`;
  return `${sky(u, p, water)}${starField(r, 34, 70)}${sunAt(u, p, 336, 52, 15)}
    <path d="M-10 ${water}V116Q60 78 130 96Q190 70 250 106Q330 104 410 138V${water}Z" fill="${mix(p.land, p.low, 0.35)}"/>
    ${houses}<g fill="${p.sun}">${lights}</g>
    <path d="M0 ${water}H334V${water + 7}H0Z" fill="${mix(p.land, '#000000', 0.3)}"/>
    <rect y="${water + 7}" width="${W}" height="${H - water}" fill="${p.near}"/><path d="M334 ${water}H${W}V${water + 7}H334Z" fill="${p.far}"/>
    <g stroke="${p.sun}" stroke-width="2.4" stroke-linecap="round" opacity="0.55">${glints}</g>
    ${boat(256, 196, 0.86, p.accent)}${boat(352, 190, 0.62, mix(p.accent, p.near, 0.4))}
    ${swell(212, 4, 150, r() * 90, mix(p.near, '#000814', 0.25), p.foam, 0.45)}`;
}

function stars(u, r, p) {
  // Always night, whatever the project's colors: a small boat steering by a constellation.
  const q = { ...p, top: '#050c20', low: mix(p.top, '#24476f', 0.6), far: '#234a6e', near: '#071a30', sun: '#fff4d2', foam: '#cfe2f7' };
  const pts = [[78, 88], [118, 62], [160, 74], [198, 48], [246, 40], [268, 74], [232, 92]].map(([x, y]) => [x + (r() - 0.5) * 18, y + (r() - 0.5) * 16]);
  const link = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 3]].map(([a, b]) => `M${f(pts[a][0])} ${f(pts[a][1])}L${f(pts[b][0])} ${f(pts[b][1])}`).join('');
  const north = [330, 30];
  return `${sky(u, q, 170)}${starField(r, 110, 150)}
    <path d="M-20 60Q120 -20 420 110V146Q130 26 -20 104Z" fill="#fff" opacity="0.055"/>
    <path d="${link}" stroke="#cfe0ff" stroke-opacity="0.55" stroke-width="1.3" fill="none"/>
    ${pts.map(([x, y]) => `<circle cx="${f(x)}" cy="${f(y)}" r="6.5" fill="#cfe0ff" opacity="0.14"/><circle cx="${f(x)}" cy="${f(y)}" r="2.4" fill="#fff"/>`).join('')}
    <circle cx="${north[0]}" cy="${north[1]}" r="24" fill="url(#${u}g)"/><path d="M${north[0]} ${north[1] - 17}Q${north[0] + 1.6} ${north[1] - 1.6} ${north[0] + 17} ${north[1]}Q${north[0] + 1.6} ${north[1] + 1.6} ${north[0]} ${north[1] + 17}Q${north[0] - 1.6} ${north[1] + 1.6} ${north[0] - 17} ${north[1]}Q${north[0] - 1.6} ${north[1] - 1.6} ${north[0]} ${north[1] - 17}Z" fill="#fff"/>
    ${sea(q, 156, r, { height: 4 })}
    <g transform="translate(${f(146 + r() * 60)} 192) rotate(-4)"><path d="M0 -6V-74" stroke="#e8d9b8" stroke-width="2.6"/><path d="M4 -72Q40 -40 44 -14H4Z" fill="#f7ecd0"/><path d="M-4 -64Q-24 -34 -28 -14H-4Z" fill="#d8c8a2"/><path d="M-42 -9H52Q44 12 28 14H-26Q-40 8 -42 -9Z" fill="${p.accent}"/><circle cx="-34" cy="-15" r="3.2" fill="${q.sun}"/><circle cx="-34" cy="-15" r="11" fill="url(#${u}g)"/></g>
    ${swell(204, 5, 170, r() * 90, q.near, q.foam, 0.5)}`;
}

function sextant(u, r, p) {
  const brass = '#d9ad5f';
  const dark = '#7d5a28';
  let ticks = '';
  for (let i = 0; i <= 30; i++) ticks += `<path transform="rotate(${f(-31 + i * 2.0667)})" d="M0 121v${i % 5 ? 6 : 11}"/>`;
  const arm = -16 + r() * 30;
  const arc = (R) => `${f(Math.sin((-33 * Math.PI) / 180) * -R)} ${f(Math.cos((33 * Math.PI) / 180) * R)}`;
  const left = (R) => `${f(Math.sin((-33 * Math.PI) / 180) * R)} ${f(Math.cos((33 * Math.PI) / 180) * R)}`;
  return `<defs>${gradient(`${u}k`, mix(p.near, '#000814', 0.3), p.far, { x2: 1 })}<linearGradient id="${u}b"><stop offset="0" stop-color="${dark}"/><stop offset="0.6" stop-color="#f0d394"/><stop offset="1" stop-color="${brass}"/></linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#${u}k)"/>
    <g fill="none" stroke="${p.foam}" stroke-opacity="0.16"><circle cx="204" cy="66" r="60"/><circle cx="204" cy="66" r="110"/><circle cx="204" cy="66" r="160"/><circle cx="204" cy="66" r="210"/><path d="M-20 178H420M204 -20V240"/></g>
    <g transform="translate(204 44)" fill="none" stroke-linecap="round">
      <path d="M0 0L${left(120)}M0 0L${arc(120)}" stroke="${dark}" stroke-width="13"/><path d="M0 0L${left(120)}M0 0L${arc(120)}" stroke="url(#${u}b)" stroke-width="9"/>
      <path d="M-34 52H34M-50 82Q0 96 50 82" stroke="${brass}" stroke-width="5"/>
      <path d="M${left(126)}A126 126 0 0 0 ${arc(126)}" stroke="${dark}" stroke-width="27" stroke-linecap="butt"/><path d="M${left(126)}A126 126 0 0 0 ${arc(126)}" stroke="url(#${u}b)" stroke-width="22" stroke-linecap="butt"/>
      <g stroke="#3a2710" stroke-width="1.5">${ticks}</g>
      <g transform="rotate(${f(arm)})"><path d="M0 -8V136" stroke="${dark}" stroke-width="9"/><path d="M0 -8V136" stroke="#f0d394" stroke-width="5"/><path d="M-13 126H13V148H-13Z" fill="${dark}" stroke="#f0d394" stroke-width="2"/><path d="M-8 -20H8V10H-8Z" fill="${p.foam}" stroke="${dark}" stroke-width="2"/></g>
      <circle r="9" fill="#f0d394" stroke="${dark}" stroke-width="3"/>
      <path d="M-60 26L-12 14" stroke="${dark}" stroke-width="7"/><path d="M-104 34L-34 20" stroke="${dark}" stroke-width="19" stroke-linecap="butt"/><path d="M-104 34L-34 20" stroke="url(#${u}b)" stroke-width="14" stroke-linecap="butt"/><path d="M-106 24L-102 45" stroke="#f0d394" stroke-width="6"/>
      <path d="M40 40L62 34L68 58L46 64Z" fill="${p.accent}" stroke="${dark}" stroke-width="2.4"/>
    </g>`;
}

const DRAW = { lighthouse, ship, compass, chart, whale, anchor, wave, harbor, stars, sextant };

/** The preset a project shows when no picture was chosen. */
export function autoPreset(seed) {
  return PRESETS[Math.abs(seed - 1) % PRESETS.length][0];
}

/** SVG markup for a preset. The same seed always gives the same picture. */
export function drawPreset(preset, seed = 1) {
  const draw = DRAW[preset] ?? DRAW[RENAMED[preset]] ?? DRAW.lighthouse;
  const s = Number.isFinite(seed) ? seed : hashText(seed);
  const body = draw(`a${(uid += 1)}`, rng(s * 7919 + 17), palette(s), s);
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${body}</svg>`;
}

/**
 * Markup for a project's picture reference: '' (built-in art picked by seed),
 * 'art:<preset>' or 'file:<name>'. Returns an HTML string for the html``
 * helper's raw().
 */
export function picture(ref, seed, className = '') {
  const value = String(ref ?? '');
  if (value.startsWith('file:')) return ownPicture(value, className);
  const preset = value.startsWith('art:') ? value.slice(4) : autoPreset(seed);
  return `<div class="art ${className}">${drawPreset(preset, seed)}</div>`;
}

/** Your own image, by its 'file:<name>' reference. */
export const ownPicture = (ref, className = '') =>
  `<div class="art ${className}"><img src="/api/images/${encodeURIComponent(ref.slice(5))}" alt="" loading="lazy" decoding="async" /></div>`;
