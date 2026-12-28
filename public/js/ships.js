// One ship per maritime era, drawn for the Overview banner and the theme
// cards. All face right and sit with their waterline at y = 0 and their middle
// at x = 0, so they can ride a wave. Light comes from the right, where the sun
// is, so the left of every form is in shade. Elements with class "lit" are
// lamps and windows: they glow at dusk and at night.

let uid = 0;
const n = (v) => (Math.round(v * 10) / 10).toString();
const line = (x1, y1, x2, y2) => `M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}`;

/** A square sail filled by wind from astern: both sides belly to the right. */
function squareSail(x, top, bottom, wTop, wBottom, belly) {
  const h = bottom - top;
  const l = x - wTop / 2;
  const r = x + wTop / 2;
  const lb = x - wBottom / 2;
  const rb = x + wBottom / 2;
  return `M${n(l)} ${n(top)}L${n(r)} ${n(top)}C${n(r + belly)} ${n(top + h * 0.28)} ${n(rb + belly)} ${n(bottom - h * 0.24)} ${n(rb)} ${n(bottom)}Q${n(x + belly * 0.7)} ${n(bottom - h * 0.2)} ${n(lb)} ${n(bottom)}C${n(lb + belly * 0.6)} ${n(bottom - h * 0.3)} ${n(l + belly * 0.6)} ${n(top + h * 0.3)} ${n(l)} ${n(top)}Z`;
}

/** Shade that falls off to the right, for the side of a hull away from the sun. */
const shadeDef = (id, strength = 0.4) =>
  `<linearGradient id="${id}"><stop offset="0" stop-color="#000" stop-opacity="${strength}"/><stop offset="0.6" stop-color="#000" stop-opacity="0"/></linearGradient>`;

/** Ratlines: the rope ladders from the rail up to a mast top. */
function shrouds(x, topY, railY, spread) {
  let d = '';
  for (const k of [-1, -0.55, 0.55, 1]) d += line(x, topY, x + spread * k, railY);
  for (let i = 1; i < 6; i++) {
    const y = topY + ((railY - topY) * (i + 0.6)) / 6.6;
    const w = (spread * (y - topY)) / (railY - topY);
    d += line(x - w, y, x - w * 0.55, y) + line(x + w * 0.55, y, x + w, y);
  }
  return d;
}

// ---------- 1700s: a full-rigged ship ----------

export function tallShip({ sail = ['#b79f73', '#f7ecd0'], hull = ['#2a1a12', '#6b432a'], band = '#d9b46c', rope = '#1d1410', flag = '#a8322a', sea = '#0f3f5e', lamp = '#ffd98a' } = {}) {
  const u = `ts${(uid += 1)}`;
  const masts = [
    { x: -62, top: -150, sails: [[-138, -120, 24, 30], [-118, -92, 34, 41], [-89, -50, 45, 47]], b: 7 },
    { x: 2, top: -186, sails: [[-176, -156, 26, 33], [-154, -124, 37, 47], [-121, -83, 52, 61], [-79, -36, 66, 68]], b: 10 },
    { x: 64, top: -170, sails: [[-160, -142, 24, 30], [-140, -112, 34, 43], [-109, -75, 47, 55], [-71, -35, 59, 60]], b: 9 },
  ];
  let spars = '';
  let sails = '';
  let seams = '';
  for (const m of masts) {
    spars += line(m.x, -20, m.x, m.top);
    for (const [t, b, wt, wb] of m.sails) {
      sails += squareSail(m.x + 1, t, b, wt, wb, m.b);
      spars += line(m.x - wt / 2 - 4, t, m.x + wt / 2 + 5, t);
      for (const k of [-0.25, 0.05, 0.33]) seams += `M${n(m.x + wt * k)} ${n(t + 1)}Q${n(m.x + wt * k + m.b * 0.9)} ${n((t + b) / 2)} ${n(m.x + wb * k + 1)} ${n(b - (b - t) * 0.12)}`;
    }
  }
  // A headsail: luff along its stay, a full foot, a hollow after edge.
  const jib = (x1, y1, x2, y2, x3, y3) => `M${x1} ${y1}Q${n((x1 + x2) / 2 + 4)} ${n((y1 + y2) / 2 - 3)} ${x2} ${y2}Q${n((x2 + x3) / 2 + 3)} ${n((y2 + y3) / 2 + 7)} ${x3} ${y3}Q${n((x1 + x3) / 2 + 12)} ${n((y1 + y3) / 2)} ${x1} ${y1}Z`;
  const hullPath = 'M-124 -45L-119 -12Q-116 6 -104 20L96 20Q114 6 126 -32Q112 -27 96 -25Q30 -17 -40 -21Q-78 -24 -86 -33Q-104 -36 -124 -45Z';
  return `<defs>
      <linearGradient id="${u}s"><stop offset="0" stop-color="${sail[0]}"/><stop offset="0.62" stop-color="${sail[1]}"/><stop offset="1" stop-color="${sail[1]}"/></linearGradient>
      <linearGradient id="${u}h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hull[1]}"/><stop offset="0.7" stop-color="${hull[0]}"/></linearGradient>
      <clipPath id="${u}c"><path d="${hullPath}"/></clipPath>${shadeDef(`${u}d`)}
    </defs>
    <path d="M-92 -84L-62 -100L-62 -46L-112 -44Q-98 -64 -92 -84Z" fill="url(#${u}s)"/>
    <path d="${line(-62, -100, -94, -83)}${line(-60, -44, -115, -43)}" stroke="${rope}" stroke-width="1.8" fill="none"/>
    <path d="${masts.map((m) => shrouds(m.x, m.top * 0.52, -24, 17)).join('')}" stroke="${rope}" stroke-width="0.6" opacity="0.7" fill="none"/>
    <path d="${line(64, -168, 172, -58)}${line(64, -140, 158, -54)}${line(64, -110, 140, -46)}${line(2, -184, 64, -138)}${line(2, -150, 64, -98)}${line(-62, -148, 2, -112)}${line(-62, -148, -118, -44)}${line(2, -184, -62, -128)}" stroke="${rope}" stroke-width="0.7" opacity="0.75" fill="none"/>
    <path d="${spars}" stroke="${rope}" stroke-width="2.3" stroke-linecap="round" fill="none"/>
    <path d="${sails}" fill="url(#${u}s)"/>
    <path d="${seams}" stroke="${sail[0]}" stroke-width="0.7" opacity="0.6" fill="none"/>
    <path d="${jib(88, -140, 168, -60, 124, -58)}" fill="url(#${u}s)"/><path d="${jib(92, -112, 146, -53, 106, -42)}" fill="url(#${u}s)"/>
    <path d="M88 -140Q124 -88 124 -58M92 -112Q111 -77 106 -42" stroke="${sail[0]}" stroke-width="0.8" fill="none"/>
    <path d="M110 -31L174 -60" stroke="${hull[1]}" stroke-width="3.6" stroke-linecap="round"/>
    <path d="${hullPath}" fill="url(#${u}h)"/>
    <g clip-path="url(#${u}c)">
      <path d="M-126 -30Q-100 -14 -40 -9Q40 -4 126 -18L126 -9Q40 5 -40 0Q-100 -5 -126 -20Z" fill="${band}"/>
      <path d="M-80 -9h7v6h-7zM-60 -7.4h7v6h-7zM-40 -6.2h7v6h-7zM-20 -5.3h7v6h-7zM0 -5h7v6h-7zM20 -5.4h7v6h-7zM40 -6.4h7v6h-7zM60 -8h7v6h-7zM80 -10h7v6h-7z" fill="${hull[0]}"/>
      <path d="M-126 -46H126V22H-126Z" fill="url(#${u}d)"/>
      <path d="M-126 7H126V22H-126Z" fill="${sea}" opacity="0.55"/>
    </g>
    <path d="M-86 -33Q-104 -36 -124 -45M-86 -33Q-78 -24 -40 -21Q30 -17 96 -25Q112 -27 126 -32" stroke="${band}" stroke-width="1.6" fill="none"/>
    <g class="lit" fill="${lamp}"><path d="M-119 -35l5 1.6v6l-4.3 -1.4zM-111 -32.4l5 1.4v6l-5 -1.4zM-103 -30l5 1.2v5.6l-5 -1.2z"/><circle cx="-124" cy="-51" r="2.6"/></g>
    <path d="M-124 -49V-45" stroke="${rope}" stroke-width="1.4"/>
    <path d="M2 -186Q13 -192 24 -186T46 -187Q34 -181 24 -181.5T2 -180Z" fill="${flag}"/>
    <path d="M-62 -150Q-53 -155 -45 -150T-28 -151Q-37 -146 -45 -146.5T-62 -145Z" fill="${flag}"/>`;
}

// ---------- 1400s: a caravel, inked like the pictures on old charts ----------

export function caravel({ ink = '#3d2a1a', paper = '#f7ecd0', shade = '#dcc592', hull = ['#7a4f2c', '#a9743f'], mark = '#a63d2a', sea = '#5d8a88', lamp = '#e9a93a' } = {}) {
  const u = `cv${(uid += 1)}`;
  const hullPath = 'M-112 -62L-104 -24Q-100 4 -78 20L74 20Q96 6 112 -40Q92 -34 74 -31Q20 -20 -26 -24L-44 -27L-46 -40L-72 -44L-74 -54Z';
  // Lateen: a triangle hung from one long slanted yard.
  const lateen = (ax, ay, bx, by, cx, cy, belly) => `M${ax} ${ay}L${bx} ${by}Q${n((bx + cx) / 2 + belly)} ${n((by + cy) / 2)} ${cx} ${cy}Q${n((ax + cx) / 2 + belly * 0.4)} ${n((ay + cy) / 2 - 8)} ${ax} ${ay}Z`;
  const rose = [];
  for (let i = 0; i < 8; i++) {
    const long = i % 2 === 0;
    const r = long ? 17 : 9.5;
    rose.push(`<path transform="rotate(${i * 45})" d="M0 ${-r}L2.9 -3.6L0 0Z" fill="${mark}"/><path transform="rotate(${i * 45})" d="M0 ${-r}L-2.9 -3.6L0 0Z" fill="none" stroke="${mark}" stroke-width="0.8"/>`);
  }
  return `<defs>
      <linearGradient id="${u}s"><stop offset="0" stop-color="${shade}"/><stop offset="0.6" stop-color="${paper}"/></linearGradient>
      <linearGradient id="${u}h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hull[1]}"/><stop offset="1" stop-color="${hull[0]}"/></linearGradient>
      <clipPath id="${u}c"><path d="${hullPath}"/></clipPath>${shadeDef(`${u}d`)}
    </defs>
    <g fill="none" stroke="${ink}" stroke-width="0.9" opacity="0.8"><path d="${line(8, -150, 108, -42)}${line(8, -150, -106, -62)}${line(70, -118, 112, -44)}${shrouds(8, -96, -26, 20)}${shrouds(-66, -88, -50, 11)}"/></g>
    <g fill="none" stroke="${ink}" stroke-linecap="round"><path d="${line(8, -22, 8, -156)}${line(70, -30, 70, -122)}${line(-66, -48, -66, -116)}" stroke-width="3"/></g>
    <g stroke="${ink}" stroke-width="1.5" stroke-linejoin="round" fill="url(#${u}s)">
      <path d="${squareSail(72, -110, -50, 54, 58, 13)}"/>
      <path d="${lateen(-28, -44, 52, -158, 44, -34, 26)}"/>
      <path d="${lateen(-104, -64, -48, -126, -46, -52, 15)}"/>
    </g>
    <g fill="none" stroke="${ink}" stroke-width="0.6" opacity="0.55"><path d="M-8 -72Q18 -66 50 -66M8 -96Q26 -90 56 -92M22 -118Q34 -113 57 -118M-90 -80Q-72 -76 -42 -76M50 -92Q76 -88 103 -92M48 -72Q76 -67 106 -72"/></g>
    <g transform="translate(37 -80)">${rose.join('')}<circle r="21" fill="none" stroke="${mark}" stroke-width="1.1"/></g>
    <path d="M-32 -38L56 -164M-108 -58L-44 -130M42 -110H102" stroke="${ink}" stroke-width="2.6" stroke-linecap="round" fill="none"/>
    <path d="M100 -36L140 -62" stroke="${ink}" stroke-width="3" stroke-linecap="round"/>
    <path d="${hullPath}" fill="url(#${u}h)" stroke="${ink}" stroke-width="1.8" stroke-linejoin="round"/>
    <g clip-path="url(#${u}c)" fill="none" stroke="${ink}">
      <path d="M-114 -34Q-60 -10 0 -10T116 -26M-110 -22Q-60 2 0 1T116 -13M-104 -10Q-50 12 0 11T116 0" stroke-width="0.9" opacity="0.7"/>
      <path d="M-114 -42Q-60 -18 0 -17.5T116 -34" stroke="${mark}" stroke-width="2.6"/>
      <path d="M-114 8H116V22H-114Z" fill="${sea}" stroke="none" opacity="0.45"/>
      <path d="M-114 -64H116V22H-114Z" fill="url(#${u}d)" stroke="none" opacity="0.7"/>
    </g>
    <g class="lit" fill="${lamp}" stroke="${ink}" stroke-width="0.8"><path d="M-100 -46h7v7h-7zM-88 -44h7v7h-7z"/><circle cx="-112" cy="-68" r="3"/></g>
    <path d="M8 -156Q-2 -163 -12 -157T-34 -158Q-22 -151 -12 -151.5T8 -150Z" transform="matrix(-1 0 0 1 16 0)" fill="${mark}" stroke="${ink}" stroke-width="0.8"/>`;
}

// ---------- 1900s: an ocean liner, drawn like a travel poster ----------

export function liner({ hull = '#16171c', trim = '#e7d3a1', house = ['#cfc3a8', '#fbf4e2'], funnel = ['#8f3b23', '#cf6a35'], cap = '#17181d', boot = '#8c2f24', rope = '#15161a', lamp = '#ffd98a' } = {}) {
  const u = `ln${(uid += 1)}`;
  const hullPath = 'M-184 -40Q-186 -22 -160 -2L-146 20H164L172 -46Q150 -42 120 -40Z';
  const funnels = [-66, -22, 22, 66];
  let f = '';
  for (const x of funnels) {
    f += `<path d="M${x - 11} -74L${x - 18} -124H${x + 6}L${x + 13} -74Z" fill="url(#${u}f)"/><path d="M${x - 16.2} -112L${x - 18} -124H${x + 6}L${x + 7.8} -112Z" fill="${cap}"/><path d="M${x - 4} -124v-5" stroke="${cap}" stroke-width="2.4"/>`;
  }
  const ports = (y, a, b) => `M${a} ${y}H${b}`;
  let boats = '';
  for (let x = -104; x <= 92; x += 21.8) boats += `M${n(x)} -76q8 5.4 16 0z`;
  return `<defs>
      <linearGradient id="${u}f"><stop offset="0" stop-color="${funnel[0]}"/><stop offset="0.65" stop-color="${funnel[1]}"/></linearGradient>
      <linearGradient id="${u}w"><stop offset="0" stop-color="${house[0]}"/><stop offset="0.7" stop-color="${house[1]}"/></linearGradient>
      <clipPath id="${u}c"><path d="${hullPath}"/></clipPath>${shadeDef(`${u}d`)}
    </defs>
    <path d="M132 -44L136 -150M-138 -42L-146 -146" stroke="${rope}" stroke-width="2.6" stroke-linecap="round"/>
    <path d="M136 -148L170 -46M136 -148L-146 -144L-182 -42M136 -132L104 -72M-145 -130L-112 -62" stroke="${rope}" stroke-width="0.7" fill="none" opacity="0.8"/>
    ${f}
    <path d="M-120 -58H112L118 -40H-124Z" fill="url(#${u}w)"/>
    <path d="M-108 -73H98L104 -58H-112Z" fill="url(#${u}w)"/>
    <path d="M78 -86H100L104 -73H74Z" fill="url(#${u}w)"/>
    <path d="M-120 -58H112M-108 -73H98M76 -86H102" stroke="${rope}" stroke-width="1" opacity="0.55"/>
    <path d="${boats}" fill="${house[1]}" stroke="${rope}" stroke-width="0.7"/>
    <g class="lit" stroke="${lamp}" fill="none"><path d="${ports(-66, -106, 96)}" stroke-width="4" stroke-dasharray="4 4.6"/><path d="${ports(-49, -116, 108)}" stroke-width="4.6" stroke-dasharray="2.6 4.4"/><path d="M80 -80H98" stroke-width="4" stroke-dasharray="5 1.6"/></g>
    <path d="${hullPath}" fill="${hull}"/>
    <g clip-path="url(#${u}c)">
      <path d="M-190 6H180V24H-190Z" fill="${boot}"/>
      <path d="M-190 -60H180V24H-190Z" fill="url(#${u}d)"/>
      <path d="M-184 -33Q0 -33 172 -39" stroke="${trim}" stroke-width="2.4" fill="none"/>
      <g class="lit" stroke="${lamp}" fill="none" stroke-linecap="round"><path d="M-164 -21H156" stroke-width="2.8" stroke-dasharray="0.1 8.4"/><path d="M-154 -10H158" stroke-width="2.8" stroke-dasharray="0.1 8.4"/></g>
    </g>
    <path d="M-184 -40Q-20 -37 120 -40Q150 -42 172 -46" stroke="${trim}" stroke-width="1.8" fill="none"/>
    <circle class="lit" cx="136" cy="-128" r="2.6" fill="${lamp}"/>
    <path d="M-146 -146l-26 4 2.4 11 24.6 -4z" fill="${boot}"/>`;
}

/** The liner's smoke, on its own layer so it can drift. Starts at the funnel tops (0, 0) and trails left. */
export function smoke(color = '#3a3634') {
  const u = `sm${(uid += 1)}`;
  return `<defs><linearGradient id="${u}"><stop offset="0" stop-color="${color}" stop-opacity="0"/><stop offset="0.55" stop-color="${color}" stop-opacity="0.34"/><stop offset="1" stop-color="${color}" stop-opacity="0.8"/></linearGradient></defs>
    <path fill="url(#${u})" d="M4 0Q-2 -13 -14 -11Q-20 -24 -36 -20Q-44 -35 -64 -30Q-76 -45 -100 -38Q-116 -53 -142 -44Q-164 -58 -190 -47Q-216 -60 -244 -47Q-276 -56 -306 -42Q-292 -34 -300 -24Q-268 -28 -250 -20Q-222 -28 -200 -17Q-174 -26 -154 -13Q-130 -22 -112 -9Q-90 -17 -74 -5Q-56 -12 -42 -2Q-26 -7 -16 2Q-6 -2 4 0Z"/>`;
}

// ---------- 1950s: a freighter with a radar mast, as light on a screen ----------

export function radarShip({ glow = '#7dffb2', fill = '#06251a', dim = '#2f8f63' } = {}) {
  const hullPath = 'M-168 -44L-160 -8Q-154 12 -142 20H142Q160 -6 178 -58L128 -46L118 -34H-92L-100 -44Z';
  const post = (x) => `${line(x, -34, x, -104)}${line(x, -100, x + 26, -52)}${line(x, -100, x - 26, -52)}${line(x - 5, -104, x + 5, -104)}`;
  let lattice = `${line(-40, -84, -33, -156)}${line(-20, -84, -27, -156)}`;
  for (let i = 0; i < 6; i++) {
    const y = -84 - i * 12;
    const w = 10 - i * 1.1;
    lattice += line(-30 - w, y, -30 + w - 1.1, y - 12) + line(-30 + w, y, -30 - w + 1.1, y - 12);
  }
  return `<g fill="${fill}" stroke="${glow}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">
      <path d="M12 -34V-46H104V-34ZM-88 -34V-46H-66V-34Z" stroke="${dim}"/>
      <path d="${post(44)}${post(88)}" fill="none" stroke="${dim}"/>
      <path d="M-62 -34V-62H6L10 -34Z"/><path d="M-54 -62V-76H0V-62Z"/><path d="M-46 -76V-88H-6L-2 -76Z"/>
      <path d="M-86 -34L-89 -86H-69L-66 -34Z"/><path d="M-88 -76H-68" fill="none"/>
      <path d="${lattice}" fill="none" stroke-width="1.1"/>
      <path d="${hullPath}"/>
      <path d="M-163 -26Q0 -18 168 -34" fill="none" stroke="${dim}"/>
      <path d="M-136 -44V-60M-136 -58L-112 -46M150 -51V-72L118 -36" fill="none" stroke="${dim}" stroke-width="1"/>
    </g>
    <g class="lit" fill="${glow}"><path d="M-42 -85h5v5h-5zM-33 -85h5v5h-5zM-24 -85h5v5h-5zM-15 -85h5v5h-5z"/><circle cx="-50" cy="-69" r="1.8"/><circle cx="-40" cy="-69" r="1.8"/><circle cx="-30" cy="-69" r="1.8"/><circle cx="-20" cy="-69" r="1.8"/><circle cx="-10" cy="-69" r="1.8"/><circle cx="-54" cy="-48" r="1.8"/><circle cx="-42" cy="-48" r="1.8"/><circle cx="-30" cy="-48" r="1.8"/><circle cx="-18" cy="-48" r="1.8"/><circle cx="-6" cy="-48" r="1.8"/></g>
    <g class="antenna" style="transform-origin:-30px -160px"><path d="M-52 -166Q-30 -156 -8 -166L-10 -159Q-30 -151 -50 -159Z" fill="${fill}" stroke="${glow}" stroke-width="1.5"/></g>
    <path d="M-30 -157V-160" stroke="${glow}" stroke-width="2"/>`;
}

// ---------- today: a container ship ----------

export function boxShip({ hull = ['#0f3350', '#1d5f8a'], boot = '#a33b2e', house = ['#c9d6de', '#ffffff'], boxes = ['#d9603b', '#2f7f9e', '#e9b44c', '#c9d2d6', '#3c6e57', '#8c3f4d'], glass = '#12324a', lamp = '#ffe7a8' } = {}) {
  const u = `bx${(uid += 1)}`;
  const hullPath = 'M-190 -40L-186 -6Q-182 12 -172 20H170Q184 14 176 4Q186 -20 196 -54L150 -48L144 -40Z';
  // Stacks of containers: uneven tops, the same every time.
  const heights = [3, 4, 5, 5, 4, 5, 6, 5, 6, 5, 4, 5, 4, 3];
  let stack = '';
  heights.forEach((h, i) => {
    const x = -84 + i * 16.4;
    for (let k = 0; k < h; k++) {
      const c = boxes[(i * 5 + k * 3 + ((i * k) % 4)) % boxes.length];
      const y = -40 - (k + 1) * 9.4;
      stack += `<path d="M${n(x)} ${n(y)}h15.6v8.8h-15.6z" fill="${c}"/>`;
    }
  });
  let ribs = '';
  heights.forEach((h, i) => {
    const x = -84 + i * 16.4;
    for (const k of [3.9, 7.8, 11.7]) ribs += line(x + k, -40.6, x + k, -40 - h * 9.4);
  });
  return `<defs>
      <linearGradient id="${u}h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hull[1]}"/><stop offset="1" stop-color="${hull[0]}"/></linearGradient>
      <linearGradient id="${u}w"><stop offset="0" stop-color="${house[0]}"/><stop offset="0.75" stop-color="${house[1]}"/></linearGradient>
      <clipPath id="${u}c"><path d="${hullPath}"/></clipPath>${shadeDef(`${u}d`)}
    </defs>
    <path d="M-160 -40V-86H-140V-40Z" fill="${hull[1]}"/><path d="M-161 -78H-139V-70H-161Z" fill="${house[1]}"/>
    <path d="M-132 -40V-118H-98V-40Z" fill="url(#${u}w)"/><path d="M-140 -126H-88V-112H-140Z" fill="url(#${u}w)"/>
    <path d="M-137 -123H-90V-116H-137Z" fill="${glass}"/>
    <g class="lit" stroke="${lamp}" fill="none"><path d="M-128 -104H-101M-128 -93H-101M-128 -82H-101M-128 -71H-101M-128 -60H-101M-128 -49H-101" stroke-width="3" stroke-dasharray="3.4 2.6"/><path d="M-135 -119.5H-92" stroke-width="3" opacity="0.7"/></g>
    <path d="M-114 -126V-152M-122 -140H-106M-120 -147H-108" stroke="${house[0]}" stroke-width="2" stroke-linecap="round"/>
    <circle cx="-128" cy="-131" r="5.4" fill="${house[1]}"/><circle cx="-99" cy="-130" r="4" fill="${house[1]}"/>
    ${stack}<path d="${ribs}" stroke="#000" stroke-width="0.7" opacity="0.18"/>
    <path d="M-84 -40V-68.2H146V-40Z" fill="#000" opacity="0.07"/>
    <path d="M168 -50V-84M160 -78H176" stroke="${house[0]}" stroke-width="2.2" stroke-linecap="round"/>
    <path d="${hullPath}" fill="url(#${u}h)"/>
    <g clip-path="url(#${u}c)"><path d="M-196 5H200V24H-196Z" fill="${boot}"/><path d="M-196 -60H200V24H-196Z" fill="url(#${u}d)" opacity="0.7"/><path d="M-196 2.4H200" stroke="#fff" stroke-width="1.6" opacity="0.8"/></g>
    <path d="M-190 -40H144L150 -48L196 -54" stroke="#fff" stroke-width="1.4" fill="none" opacity="0.55"/>
    <circle class="lit" cx="168" cy="-85" r="2.4" fill="${lamp}"/>`;
}
