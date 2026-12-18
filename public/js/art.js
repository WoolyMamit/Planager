// Built-in art for the Overview banner and project cards. Every picture is
// drawn here as SVG from a seed, so a project keeps the same picture between
// visits and nothing is downloaded. The presets match ART_PRESETS in
// src/core/images.js. A picture you chose yourself is an <img> instead.

export const PRESETS = [
  ['planet', 'Ringed planet'],
  ['nebula', 'Nebula'],
  ['moon', 'Moon phases'],
  ['constellation', 'Constellation'],
  ['comet', 'Comet'],
  ['aurora', 'Aurora'],
  ['compass', 'Compass rose'],
  ['trails', 'Star trails'],
  ['galaxy', 'Spiral galaxy'],
];
const HUES = [212, 262, 192, 318, 28, 168, 284, 236, 8, 148];
const W = 400;
const H = 225;

let uid = 0;
const f = (n) => (Math.round(n * 10) / 10).toString();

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

const svg = (body, { w = W, h = H, align = 'xMidYMid' } = {}) =>
  `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="${align} slice" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${body}</svg>`;

function backdrop(u, hue, { top = 7, bottom = 15, sat = 45 } = {}) {
  return `<defs><linearGradient id="${u}bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="hsl(${hue} ${sat}% ${top}%)"/>
      <stop offset="1" stop-color="hsl(${(hue + 24) % 360} ${sat - 8}% ${bottom}%)"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#${u}bg)"/>`;
}

/** A four-pointed glint. */
const sparkle = (x, y, s, fill, extra = '') =>
  `<path ${extra} fill="${fill}" d="M${f(x)} ${f(y - s)}Q${f(x)} ${f(y)} ${f(x + s)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y + s)}Q${f(x)} ${f(y)} ${f(x - s)} ${f(y)}Q${f(x)} ${f(y)} ${f(x)} ${f(y - s)}Z"/>`;

/** Background stars. Some twinkle when screen effects are on. */
function stars(r, n, { w = W, h = H, max = 1.25, glints = 3, tint = 220, top = 0, bottom = h } = {}) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const x = r() * w;
    const y = top + r() * (bottom - top);
    const size = 0.25 + r() ** 3 * max;
    const o = 0.3 + r() * 0.7;
    const color = r() < 0.18 ? `hsl(${tint} 80% 85%)` : r() < 0.1 ? 'hsl(40 90% 85%)' : '#fff';
    const tw = r() < 0.22 ? ` class="tw" style="animation-delay:${f(r() * 5)}s"` : '';
    out += `<circle${tw} cx="${f(x)}" cy="${f(y)}" r="${f(size)}" fill="${color}" opacity="${f(o)}"/>`;
  }
  for (let i = 0; i < glints; i++) {
    const x = r() * w;
    const y = top + r() * (bottom - top) * 0.8;
    const s = 3 + r() * 4;
    out += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(s * 1.6)}" fill="hsl(${tint} 90% 85%)" opacity="0.12"/>`;
    out += sparkle(x, y, s, '#fff', `class="tw" style="animation-delay:${f(r() * 5)}s" opacity="0.9"`);
  }
  return out;
}

function glow(u, x, y, radius, color, opacity = 0.35) {
  return `<radialGradient id="${u}g${f(x)}"><stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>
    <circle cx="${f(x)}" cy="${f(y)}" r="${f(radius)}" fill="url(#${u}g${f(x)})"/>`;
}

function planet(u, r, hue) {
  const cx = 250 + r() * 40;
  const cy = 112 + r() * 16;
  const R = 50 + r() * 14;
  const tilt = -10 - r() * 14;
  let bands = '';
  for (let i = 0; i < 6; i++) {
    const y = cy - R + (i + 0.5) * ((2 * R) / 6) + (r() - 0.5) * 6;
    bands += `<ellipse cx="${f(cx)}" cy="${f(y)}" rx="${f(R * 1.1)}" ry="${f(2 + r() * 5)}" fill="hsl(${(hue + (i % 2 ? 24 : -12)) % 360} 55% ${i % 2 ? 72 : 38}%)" opacity="${f(0.18 + r() * 0.2)}"/>`;
  }
  return `${backdrop(u, hue)}${stars(r, 90, { tint: hue })}
    <defs>
      <radialGradient id="${u}p" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stop-color="hsl(${hue} 70% 74%)"/><stop offset="0.55" stop-color="hsl(${hue} 52% 44%)"/><stop offset="1" stop-color="hsl(${hue} 60% 16%)"/></radialGradient>
      <radialGradient id="${u}s" cx="0.3" cy="0.28" r="0.85"><stop offset="0.5" stop-color="#02040e" stop-opacity="0"/><stop offset="1" stop-color="#02040e" stop-opacity="0.85"/></radialGradient>
      <linearGradient id="${u}r" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="hsl(${(hue + 40) % 360} 60% 80%)" stop-opacity="0.15"/><stop offset="0.5" stop-color="hsl(${(hue + 40) % 360} 70% 85%)" stop-opacity="0.85"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 60% 80%)" stop-opacity="0.2"/></linearGradient>
      <clipPath id="${u}c"><circle cx="${f(cx)}" cy="${f(cy)}" r="${f(R)}"/></clipPath>
      <clipPath id="${u}front"><rect x="${f(cx - 220)}" y="${f(cy)}" width="440" height="220"/></clipPath>
    </defs>
    ${glow(u, cx, cy, R * 1.7, `hsl(${hue} 80% 65%)`, 0.28)}
    <g transform="rotate(${f(tilt)} ${f(cx)} ${f(cy)})">
      <ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(R * 2)}" ry="${f(R * 0.42)}" fill="none" stroke="url(#${u}r)" stroke-width="7"/>
      <ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(R * 2.25)}" ry="${f(R * 0.5)}" fill="none" stroke="url(#${u}r)" stroke-width="1.6" opacity="0.7"/>
      <circle cx="${f(cx)}" cy="${f(cy)}" r="${f(R)}" fill="url(#${u}p)"/>
      <g clip-path="url(#${u}c)">${bands}</g>
      <circle cx="${f(cx)}" cy="${f(cy)}" r="${f(R)}" fill="url(#${u}s)"/>
      <g clip-path="url(#${u}front)">
        <ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(R * 2)}" ry="${f(R * 0.42)}" fill="none" stroke="url(#${u}r)" stroke-width="7"/>
        <ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(R * 2.25)}" ry="${f(R * 0.5)}" fill="none" stroke="url(#${u}r)" stroke-width="1.6" opacity="0.7"/>
      </g>
    </g>
    <ellipse cx="${f(cx - 140)}" cy="${f(cy - 40)}" rx="70" ry="22" fill="none" stroke="hsl(${hue} 60% 80%)" stroke-opacity="0.18" stroke-dasharray="2 5"/>
    <circle cx="${f(cx - 205)}" cy="${f(cy - 35)}" r="6" fill="hsl(${(hue + 180) % 360} 25% 78%)"/>`;
}

function nebula(u, r, hue) {
  let clouds = '';
  const colors = [hue, (hue + 50) % 360, (hue + 320) % 360];
  for (let i = 0; i < 9; i++) {
    const c = colors[i % 3];
    clouds += `<ellipse cx="${f(60 + r() * 280)}" cy="${f(50 + r() * 125)}" rx="${f(40 + r() * 80)}" ry="${f(20 + r() * 45)}" fill="hsl(${c} 75% ${f(45 + r() * 20)}%)" opacity="${f(0.25 + r() * 0.35)}" transform="rotate(${f(-30 + r() * 60)} 200 112)"/>`;
  }
  let dust = '';
  for (let i = 0; i < 3; i++) {
    dust += `<ellipse cx="${f(100 + r() * 200)}" cy="${f(80 + r() * 70)}" rx="${f(50 + r() * 60)}" ry="${f(6 + r() * 12)}" fill="#03050d" opacity="0.55" transform="rotate(${f(-25 + r() * 50)} 200 112)"/>`;
  }
  return `${backdrop(u, (hue + 200) % 360, { top: 4, bottom: 9 })}
    <defs>
      <filter id="${u}b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="16"/></filter>
      <filter id="${u}d" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="7"/></filter>
    </defs>
    ${stars(r, 60, { tint: hue, glints: 0 })}
    <g filter="url(#${u}b)">${clouds}</g>
    <g filter="url(#${u}d)">${dust}</g>
    ${stars(r, 90, { tint: hue, glints: 4, max: 1 })}`;
}

function moon(u, r, hue) {
  const cx = 280 + r() * 30;
  const cy = 92 + r() * 12;
  const R = 54;
  let craters = '';
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2;
    const d = r() * R * 0.8;
    craters += `<circle cx="${f(cx + Math.cos(a) * d)}" cy="${f(cy + Math.sin(a) * d)}" r="${f(2 + r() * 9)}" fill="hsl(${hue} 12% 40%)" opacity="${f(0.16 + r() * 0.16)}"/>`;
  }
  const shadowShift = R * (0.55 + r() * 0.5);
  let phases = '';
  [0.25, 0.7, 1.1, 1.5, 2.3].forEach((k, i) => {
    const x = 40 + i * 34;
    const y = 192;
    phases += `<circle cx="${x}" cy="${y}" r="9" fill="hsl(${hue} 15% 86%)"/><circle cx="${f(x + k * 9)}" cy="${y}" r="9.4" fill="#060a18" clip-path="url(#${u}ph${i})"/>
      <clipPath id="${u}ph${i}"><circle cx="${x}" cy="${y}" r="9"/></clipPath>`;
  });
  return `${backdrop(u, hue, { top: 5, bottom: 11 })}${stars(r, 80, { tint: hue })}
    <defs>
      <radialGradient id="${u}m" cx="0.38" cy="0.35" r="0.75"><stop offset="0" stop-color="hsl(${hue} 18% 94%)"/><stop offset="1" stop-color="hsl(${hue} 12% 64%)"/></radialGradient>
      <clipPath id="${u}mc"><circle cx="${f(cx)}" cy="${f(cy)}" r="${R}"/></clipPath>
      <filter id="${u}sb"><feGaussianBlur stdDeviation="3"/></filter>
    </defs>
    ${glow(u, cx, cy, R * 2.1, `hsl(${hue} 60% 85%)`, 0.22)}
    <circle cx="${f(cx)}" cy="${f(cy)}" r="${R}" fill="url(#${u}m)"/>
    <g clip-path="url(#${u}mc)">${craters}<circle cx="${f(cx + shadowShift)}" cy="${f(cy - 4)}" r="${R + 4}" fill="#050916" opacity="0.88" filter="url(#${u}sb)"/></g>
    <line x1="24" y1="210" x2="200" y2="210" stroke="hsl(${hue} 40% 70%)" stroke-opacity="0.25"/>
    ${phases}`;
}

function constellation(u, r, hue) {
  let grid = '';
  for (let i = 1; i <= 5; i++) {
    grid += `<circle cx="200" cy="520" r="${200 + i * 70}" fill="none" stroke="hsl(${hue} 50% 70%)" stroke-opacity="0.1" stroke-dasharray="3 6"/>`;
  }
  for (let i = -3; i <= 3; i++) {
    grid += `<line x1="200" y1="520" x2="${f(200 + i * 160)}" y2="-40" stroke="hsl(${hue} 50% 70%)" stroke-opacity="0.08"/>`;
  }
  const pts = Array.from({ length: 7 }, () => [60 + r() * 290, 40 + r() * 140]).sort((a, b) => a[0] - b[0]);
  let lines = '';
  for (let i = 1; i < pts.length; i++) {
    lines += `<line x1="${f(pts[i - 1][0])}" y1="${f(pts[i - 1][1])}" x2="${f(pts[i][0])}" y2="${f(pts[i][1])}"/>`;
  }
  const b = pts[2 + Math.floor(r() * 3)];
  const tip = [b[0] + 20 + r() * 40, b[1] + (r() < 0.5 ? -1 : 1) * (30 + r() * 30)];
  lines += `<line x1="${f(b[0])}" y1="${f(b[1])}" x2="${f(tip[0])}" y2="${f(tip[1])}"/>`;
  let nodes = '';
  for (const [x, y] of [...pts, tip]) {
    const s = 1.8 + r() * 1.6;
    nodes += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(s * 3.2)}" fill="hsl(${hue} 90% 80%)" opacity="0.14"/><circle cx="${f(x)}" cy="${f(y)}" r="${f(s)}" fill="#fff"/>`;
  }
  return `${backdrop(u, hue, { top: 6, bottom: 14 })}${grid}${stars(r, 100, { tint: hue, glints: 2 })}
    <g stroke="hsl(${hue} 70% 82%)" stroke-opacity="0.55" stroke-width="1">${lines}</g>${nodes}`;
}

function comet(u, r, hue) {
  const hx = 300 + r() * 50;
  const hy = 45 + r() * 30;
  const tx = 20 + r() * 40;
  const ty = 175 + r() * 40;
  const dx = hx - tx;
  const dy = hy - ty;
  const len = Math.hypot(dx, dy);
  const nx = -dy / len;
  const ny = dx / len;
  const wide = 34;
  return `${backdrop(u, hue, { top: 5, bottom: 12 })}${stars(r, 110, { tint: hue, glints: 2 })}
    <defs>
      <linearGradient id="${u}t" gradientUnits="userSpaceOnUse" x1="${f(hx)}" y1="${f(hy)}" x2="${f(tx)}" y2="${f(ty)}">
        <stop offset="0" stop-color="hsl(${hue} 80% 88%)" stop-opacity="0.95"/><stop offset="0.4" stop-color="hsl(${hue} 70% 65%)" stop-opacity="0.45"/><stop offset="1" stop-color="hsl(${hue} 70% 55%)" stop-opacity="0"/></linearGradient>
      <linearGradient id="${u}i" gradientUnits="userSpaceOnUse" x1="${f(hx)}" y1="${f(hy)}" x2="${f(tx - 30)}" y2="${f(ty - 40)}">
        <stop offset="0" stop-color="hsl(200 90% 85%)" stop-opacity="0.8"/><stop offset="1" stop-color="hsl(200 90% 70%)" stop-opacity="0"/></linearGradient>
      <filter id="${u}bl" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="3.5"/></filter>
    </defs>
    <path filter="url(#${u}bl)" fill="url(#${u}t)" d="M${f(hx)} ${f(hy)}Q${f((hx + tx) / 2 + nx * wide * 0.4)} ${f((hy + ty) / 2 + ny * wide * 0.4)} ${f(tx + nx * wide)} ${f(ty + ny * wide)}L${f(tx - nx * wide * 0.4)} ${f(ty - ny * wide * 0.4)}Q${f((hx + tx) / 2 - nx * 6)} ${f((hy + ty) / 2 - ny * 6)} ${f(hx)} ${f(hy)}Z"/>
    <path fill="url(#${u}i)" opacity="0.8" d="M${f(hx)} ${f(hy - 1.5)}L${f(tx - 30)} ${f(ty - 46)}L${f(tx - 24)} ${f(ty - 34)}Z"/>
    ${glow(u, hx, hy, 22, `hsl(${hue} 90% 85%)`, 0.6)}
    <circle cx="${f(hx)}" cy="${f(hy)}" r="3.6" fill="#fff"/>`;
}

function ridge(r, { base, rough, color, w = W, h = H, step = 25 }) {
  let d = `M0 ${h}L0 ${f(base + (r() - 0.5) * rough)}`;
  let prev = [0, base];
  for (let x = step; x <= w + step; x += step) {
    const y = base + (r() - 0.5) * rough;
    d += `Q${f(prev[0] + step / 2)} ${f(Math.min(prev[1], y) - r() * rough * 0.4)} ${f(x)} ${f(y)}`;
    prev = [x, y];
  }
  return `<path fill="${color}" d="${d}L${w + step} ${h}Z"/>`;
}

function aurora(u, r, hue) {
  const a = 130 + (hue % 50);
  let curtains = '';
  for (let i = 0; i < 3; i++) {
    const y0 = 55 + i * 22 + r() * 15;
    let top = `M-20 ${f(y0)}`;
    let bottom = '';
    const pts = [];
    for (let x = 0; x <= W + 40; x += 40) pts.push([x, y0 + Math.sin(x / 60 + r() * 6) * (14 + r() * 10)]);
    for (const [x, y] of pts) top += `L${f(x)} ${f(y)}`;
    for (const [x, y] of pts.slice().reverse()) bottom += `L${f(x)} ${f(y + 55 + r() * 25)}`;
    curtains += `<path d="${top}${bottom}Z" fill="url(#${u}a${i})" opacity="${f(0.55 + r() * 0.3)}"/>
      <linearGradient id="${u}a${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${(a + 120 + i * 20) % 360} 80% 70%)" stop-opacity="0"/><stop offset="0.45" stop-color="hsl(${(a + i * 14) % 360} 85% 62%)" stop-opacity="0.9"/><stop offset="1" stop-color="hsl(${a} 85% 55%)" stop-opacity="0"/></linearGradient>`;
  }
  return `${backdrop(u, 228, { top: 4, bottom: 12 })}${stars(r, 90, { tint: a, glints: 2, bottom: 150 })}
    <defs><filter id="${u}bl" x="-10%" y="-30%" width="120%" height="160%"><feGaussianBlur stdDeviation="6"/></filter>
      <pattern id="${u}stripes" width="6" height="10" patternUnits="userSpaceOnUse"><rect width="2" height="10" fill="#fff" opacity="0.5"/></pattern>
      <mask id="${u}mk"><rect width="100%" height="100%" fill="#fff" opacity="0.75"/><rect width="100%" height="100%" fill="url(#${u}stripes)"/></mask></defs>
    <g filter="url(#${u}bl)" mask="url(#${u}mk)">${curtains}</g>
    ${ridge(r, { base: 178, rough: 40, color: 'hsl(230 35% 9%)' })}
    ${ridge(r, { base: 198, rough: 24, color: 'hsl(230 40% 4%)', step: 18 })}`;
}

function compass(u, r, hue) {
  const cx = 200;
  const cy = 112;
  const R = 98;
  let ticks = '';
  for (let i = 0; i < 72; i++) {
    const a = (i * 5 * Math.PI) / 180;
    const len = i % 9 === 0 ? 10 : i % 3 === 0 ? 6 : 3;
    ticks += `<line x1="${f(cx + Math.sin(a) * (R - 2))}" y1="${f(cy - Math.cos(a) * (R - 2))}" x2="${f(cx + Math.sin(a) * (R - 2 - len))}" y2="${f(cy - Math.cos(a) * (R - 2 - len))}"/>`;
  }
  const point = (deg, len, width, light, dark) => {
    const a = (deg * Math.PI) / 180;
    const tip = [cx + Math.sin(a) * len, cy - Math.cos(a) * len];
    const left = [cx + Math.sin(a - Math.PI / 2) * width, cy - Math.cos(a - Math.PI / 2) * width];
    const right = [cx + Math.sin(a + Math.PI / 2) * width, cy - Math.cos(a + Math.PI / 2) * width];
    return `<path fill="${light}" d="M${f(cx)} ${f(cy)}L${f(tip[0])} ${f(tip[1])}L${f(left[0])} ${f(left[1])}Z"/><path fill="${dark}" d="M${f(cx)} ${f(cy)}L${f(tip[0])} ${f(tip[1])}L${f(right[0])} ${f(right[1])}Z"/>`;
  };
  let rose = '';
  for (const d of [45, 135, 225, 315]) rose += point(d, R * 0.58, R * 0.1, `hsl(${hue} 40% 72%)`, `hsl(${hue} 35% 38%)`);
  for (const d of [0, 90, 180, 270]) rose += point(d, R * 0.9, R * 0.13, 'hsl(42 70% 76%)', 'hsl(36 45% 40%)');
  const spin = f(-8 + r() * 16);
  return `${backdrop(u, hue, { top: 6, bottom: 13 })}${stars(r, 70, { tint: hue, glints: 2 })}
    ${glow(u, cx, cy, R * 1.25, 'hsl(42 80% 70%)', 0.16)}
    <g transform="rotate(${spin} ${cx} ${cy})">
      <g fill="none" stroke="hsl(42 55% 70%)" stroke-opacity="0.75">
        <circle cx="${cx}" cy="${cy}" r="${R}" stroke-width="1.4"/><circle cx="${cx}" cy="${cy}" r="${R - 16}" stroke-opacity="0.35"/>
        <circle cx="${cx}" cy="${cy}" r="${R * 0.62}" stroke-dasharray="1 4"/>
        <g stroke-width="1">${ticks}</g>
      </g>
      ${rose}
      <circle cx="${cx}" cy="${cy}" r="5" fill="hsl(42 70% 76%)"/><circle cx="${cx}" cy="${cy}" r="2" fill="#0a0f1f"/>
      <text x="${cx}" y="${f(cy - R - 6)}" text-anchor="middle" font-family="Marcellus SC, Georgia, serif" font-size="13" fill="hsl(42 70% 80%)">N</text>
    </g>`;
}

function trails(u, r, hue) {
  const px = 300 + r() * 60;
  const py = 20 + r() * 30;
  let arcs = '';
  for (let i = 0; i < 90; i++) {
    const rad = 6 + r() * 360;
    const a0 = r() * Math.PI * 2;
    const len = (0.25 + r() * 0.6) * (rad < 60 ? 2.2 : 1);
    const x0 = px + Math.cos(a0) * rad;
    const y0 = py + Math.sin(a0) * rad;
    const x1 = px + Math.cos(a0 + len) * rad;
    const y1 = py + Math.sin(a0 + len) * rad;
    const color = r() < 0.25 ? `hsl(${hue} 70% 80%)` : r() < 0.15 ? 'hsl(35 85% 80%)' : '#fff';
    arcs += `<path d="M${f(x0)} ${f(y0)}A${f(rad)} ${f(rad)} 0 0 1 ${f(x1)} ${f(y1)}" stroke="${color}" stroke-opacity="${f(0.2 + r() * 0.6)}" stroke-width="${f(0.5 + r() * 0.9)}"/>`;
  }
  let trees = '';
  for (let i = 0; i < 9; i++) {
    const x = r() * W;
    const h = 14 + r() * 18;
    const y = 196 + r() * 8;
    trees += `<path d="M${f(x)} ${f(y - h)}L${f(x + h * 0.28)} ${f(y)}L${f(x - h * 0.28)} ${f(y)}Z"/>`;
  }
  return `${backdrop(u, hue, { top: 5, bottom: 16 })}
    <g fill="none" stroke-linecap="round">${arcs}</g>
    <circle cx="${f(px)}" cy="${f(py)}" r="1.6" fill="#fff"/>
    ${ridge(r, { base: 190, rough: 30, color: `hsl(${hue} 35% 7%)` })}
    <g fill="hsl(${hue} 40% 4%)">${trees}</g>
    ${ridge(r, { base: 208, rough: 10, color: `hsl(${hue} 40% 4%)`, step: 30 })}`;
}

function galaxy(u, r, hue) {
  const cx = 205;
  const cy = 112;
  let dots = '';
  for (let arm = 0; arm < 2; arm++) {
    for (let i = 0; i < 260; i++) {
      const t = (i / 260) * 3.4 * Math.PI;
      const rad = 7 * Math.exp(0.26 * t);
      const spread = 3 + rad * 0.16;
      const x = cx + Math.cos(t + arm * Math.PI) * rad + (r() - 0.5) * spread;
      const y = cy + (Math.sin(t + arm * Math.PI) * rad + (r() - 0.5) * spread) * 0.42;
      const far = rad / 150;
      dots += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(0.4 + r() * 1.1)}" fill="hsl(${f(hue + far * 40)} 70% ${f(85 - far * 20)}%)" opacity="${f(0.25 + r() * 0.65)}"/>`;
    }
  }
  return `${backdrop(u, hue, { top: 4, bottom: 10 })}${stars(r, 80, { tint: hue, glints: 2 })}
    <defs><filter id="${u}bl" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="10"/></filter></defs>
    <g transform="rotate(${f(-18 + r() * 12)} ${cx} ${cy})">
      <ellipse cx="${cx}" cy="${cy}" rx="130" ry="44" fill="hsl(${hue} 60% 50%)" opacity="0.22" filter="url(#${u}bl)"/>
      ${dots}
      ${glow(u, cx, cy, 46, 'hsl(40 90% 85%)', 0.75)}
      <ellipse cx="${cx}" cy="${cy}" rx="9" ry="5" fill="#fff" opacity="0.9"/>
    </g>`;
}

const DRAW = { planet, nebula, moon, constellation, comet, aurora, compass, trails, galaxy };

/** The preset a project shows when no picture was chosen. */
export function autoPreset(seed) {
  return PRESETS[Math.abs(seed - 1) % PRESETS.length][0];
}

/** SVG markup for a preset. The same seed always gives the same picture. */
export function drawPreset(preset, seed = 1) {
  const draw = DRAW[preset] ?? DRAW.planet;
  const u = `a${(uid += 1)}`;
  const s = Number.isFinite(seed) ? seed : hashText(seed);
  return svg(draw(u, rng(s * 7919 + 17), HUES[Math.abs(s) % HUES.length]));
}

/**
 * Markup for a stored picture reference: '' (built-in art picked by seed),
 * 'art:<preset>' or 'file:<name>'. Returns an HTML string for the html``
 * helper's raw().
 */
export function picture(ref, seed, className = '') {
  const value = String(ref ?? '');
  if (value.startsWith('file:')) {
    const name = encodeURIComponent(value.slice(5));
    return `<div class="art ${className}"><img src="/api/images/${name}" alt="" loading="lazy" decoding="async" /></div>`;
  }
  const preset = value.startsWith('art:') ? value.slice(4) : autoPreset(seed);
  const art = SKIES[preset] ? bannerArt({ sky: preset, seed }) : drawPreset(preset, seed);
  return `<div class="art ${className}">${art}</div>`;
}

// ---------- the Overview banner ----------

export const SKY_LABELS = [['dawn', 'Dawn'], ['day', 'Day'], ['dusk', 'Dusk'], ['night', 'Night']];

const SKIES = {
  dawn: { stops: ['hsl(232 48% 9%)', 'hsl(262 32% 20%)', 'hsl(14 62% 42%)'], stars: 70, planet: 206, rim: 'hsl(28 95% 72%)' },
  day: { stops: ['hsl(222 52% 11%)', 'hsl(214 46% 22%)', 'hsl(196 48% 36%)'], stars: 40, planet: 198, rim: 'hsl(190 90% 80%)' },
  dusk: { stops: ['hsl(244 46% 8%)', 'hsl(282 34% 18%)', 'hsl(332 52% 36%)'], stars: 120, planet: 268, rim: 'hsl(320 85% 78%)' },
  night: { stops: ['hsl(234 56% 4%)', 'hsl(230 46% 9%)', 'hsl(222 46% 17%)'], stars: 220, planet: 214, rim: 'hsl(205 90% 78%)' },
};

export function skyFor(hour) {
  if (hour >= 5 && hour < 10) return 'dawn';
  if (hour >= 10 && hour < 17) return 'day';
  if (hour >= 17 && hour < 20) return 'dusk';
  return 'night';
}

/** The banner sky: a planet on the right, a constellation, a star chart grid. */
export function bannerArt({ sky = 'night', seed = 1 } = {}) {
  const s = SKIES[sky] ?? SKIES.night;
  const r = rng(seed * 104729 + 3);
  const u = `b${(uid += 1)}`;
  const BW = 1400;
  const BH = 300;
  const px = 1215;
  const py = 470;
  const R = 330;
  let grid = '';
  for (let i = 1; i <= 6; i++) grid += `<circle cx="560" cy="980" r="${640 + i * 85}" fill="none" stroke="#cfd9ff" stroke-opacity="0.06" stroke-dasharray="2 9"/>`;
  for (let i = -5; i <= 5; i++) grid += `<line x1="560" y1="980" x2="${560 + i * 260}" y2="-60" stroke="#cfd9ff" stroke-opacity="0.045"/>`;
  const pts = [[690, 70], [752, 112], [818, 92], [880, 140], [948, 118], [1004, 62]].map(([x, y]) => [x + (r() - 0.5) * 30, y + (r() - 0.5) * 24]);
  let lines = '';
  for (let i = 1; i < pts.length; i++) lines += `<line x1="${f(pts[i - 1][0])}" y1="${f(pts[i - 1][1])}" x2="${f(pts[i][0])}" y2="${f(pts[i][1])}"/>`;
  let nodes = '';
  for (const [x, y] of pts) nodes += `<circle cx="${f(x)}" cy="${f(y)}" r="7" fill="#dfe8ff" opacity="0.1"/><circle cx="${f(x)}" cy="${f(y)}" r="${f(1.6 + r())}" fill="#fff"/>`;
  return svg(
    `<defs>
      <linearGradient id="${u}sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.stops[0]}"/><stop offset="0.62" stop-color="${s.stops[1]}"/><stop offset="1" stop-color="${s.stops[2]}"/></linearGradient>
      <radialGradient id="${u}pl" cx="0.32" cy="0.22" r="0.9"><stop offset="0" stop-color="hsl(${s.planet} 55% 46%)"/><stop offset="0.5" stop-color="hsl(${s.planet} 50% 20%)"/><stop offset="1" stop-color="hsl(${s.planet} 55% 6%)"/></radialGradient>
      <radialGradient id="${u}halo"><stop offset="0.82" stop-color="${s.rim}" stop-opacity="0.3"/><stop offset="1" stop-color="${s.rim}" stop-opacity="0"/></radialGradient>
      <linearGradient id="${u}read" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#03050c" stop-opacity="0.62"/><stop offset="0.5" stop-color="#03050c" stop-opacity="0.18"/><stop offset="1" stop-color="#03050c" stop-opacity="0"/></linearGradient>
      <filter id="${u}soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="6"/></filter>
    </defs>
    <rect width="${BW}" height="${BH}" fill="url(#${u}sky)"/>
    ${grid}
    ${stars(r, s.stars, { w: BW, h: BH, max: 1.4, glints: 5 })}
    <g stroke="#e4ecff" stroke-opacity="0.38" stroke-width="1.1">${lines}</g>${nodes}
    <circle cx="${px}" cy="${py}" r="${R + 40}" fill="url(#${u}halo)"/>
    <circle cx="${px}" cy="${py}" r="${R}" fill="url(#${u}pl)"/>
    <path d="M${px - R * 0.96} ${py - R * 0.28}A${R} ${R} 0 0 1 ${px + R * 0.3} ${py - R * 0.955}" fill="none" stroke="${s.rim}" stroke-width="5" stroke-opacity="0.55" filter="url(#${u}soft)"/>
    <path d="M${px - R * 0.96} ${py - R * 0.28}A${R} ${R} 0 0 1 ${px + R * 0.3} ${py - R * 0.955}" fill="none" stroke="${s.rim}" stroke-width="1.4" stroke-opacity="0.9"/>
    <ellipse cx="${px}" cy="${py - 8}" rx="${R * 1.55}" ry="${R * 0.2}" transform="rotate(-9 ${px} ${py})" fill="none" stroke="${s.rim}" stroke-opacity="0.28" stroke-width="2"/>
    <circle cx="1010" cy="196" r="13" fill="hsl(${s.planet} 18% 70%)"/><circle cx="1015" cy="193" r="13" fill="#050916" opacity="0.7"/>
    <rect width="${BW}" height="${BH}" fill="url(#${u}read)"/>`,
    { w: BW, h: BH, align: 'xMaxYMid' },
  );
}
