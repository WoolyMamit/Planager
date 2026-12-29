// The Overview banner: a ship of the chosen maritime era riding the waves
// under a sky that follows the time of day, each era in the art of its time.
//
// Four eras are painted (art/build.py): a still plate, four waves that slide
// past and the ship. The motion is real, not a random bob: the wave under the
// ship is a sine wave, and her rise, fall and pitch use the same sine, so she
// climbs each crest bow first and drops into the trough behind it (sea.css).
// The modern era is a film (art/realistic.py) of a ship afloat on simulated
// water. Either way the page itself draws nothing while it runs.

/** The themes: one per era of maritime technology, oldest first. */
export const ERAS = [
  { id: 'caravel', name: 'Caravel', when: '1400s', art: 'Illuminated manuscript' },
  { id: 'tallship', name: 'Tall Ship', when: '1700s', art: 'Copperplate engraving' },
  { id: 'steamship', name: 'Steamship', when: '1900s', art: 'Storybook ink and watercolor' },
  { id: 'radar', name: 'Radar', when: '1950s', art: 'Propaganda poster' },
  { id: 'satellite', name: 'Satellite', when: 'today', art: 'Realistic' },
];
export const DEFAULT_ERA = 'steamship';
export const eraOf = (id) => (ERAS.some((e) => e.id === id) ? id : DEFAULT_ERA);

export const SKIES = ['dawn', 'day', 'dusk', 'night'];
export function skyFor(hour) {
  if (hour >= 5 && hour < 9) return 'dawn';
  if (hour >= 9 && hour < 17) return 'day';
  if (hour >= 17 && hour < 21) return 'dusk';
  return 'night';
}

// The same numbers as WAVES and SHIP_BOX in art/banners.py. Waves are listed
// back to front: length, height of the picture, seconds to pass, and how far
// above the bottom it hangs. The third one carries the ship. Smoke is SMOKE
// there: funnel tops from the ship's middle, puffs from each, how far they go.
const OPEN_SEA = (extra) => [
  { length: 300, tall: 100 + extra, seconds: 15 },
  { length: 380, tall: 83 + extra, seconds: 11 },
  { length: 480, tall: 66 + extra, seconds: 7.5 },
  { length: 620, tall: 38 + extra, seconds: 6.2 },
];
const SCENES = {
  caravel: { waves: OPEN_SEA(14), ship: { w: 330, h: 246, x: 150, y: 222, up: 46, heave: 10, pitch: 4.4 } },
  tallship: { waves: OPEN_SEA(8), ship: { w: 420, h: 236, x: 200, y: 214, up: 46, heave: 9, pitch: 3.4 } },
  // cut open at the waterline, so its thin waves hang above the sea floor
  steamship: {
    low: 78,
    waves: [{ length: 320, tall: 93, seconds: 15 }, { length: 400, tall: 88, seconds: 12 }, { length: 520, tall: 84, seconds: 8 }, { length: 640, tall: 70, seconds: 7 }],
    ship: { w: 500, h: 172, x: 300, y: 146, up: 134, heave: 6.5, pitch: 1.8 },
    smoke: { funnels: [[-58.5, -95], [-23.3, -95], [11.9, -95], [47.1, -95]], puffs: 8, dx: -165, dy: -42, size: 38, seconds: 10 },
  },
  radar: {
    waves: OPEN_SEA(16),
    ship: { w: 430, h: 250, x: 215, y: 224, up: 46, heave: 9, pitch: 2.8 },
    smoke: { funnels: [[-47, -149]], puffs: 11, dx: -200, dy: -44, size: 54, seconds: 9 },
  },
};
const LEFT = 1040; // how far each wave reaches to either side of the ship
const RIGHT = 1140;

const n = (v) => (Math.round(v * 100) / 100).toString();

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
let film = null;

const seaTime = () => (restedAt ?? globalThis.performance?.now() ?? 0) - lost;

function roll() {
  if (!film) return;
  if (restedAt === null) film.play().catch(() => {}); // refused or taken off the page: the still picture stays
  else film.pause();
}

function settle() {
  const resting = away || !inView;
  if (resting === (restedAt !== null)) return;
  if (resting) restedAt = performance.now();
  else {
    lost += performance.now() - restedAt;
    restedAt = null;
  }
  document.documentElement.dataset.sea = resting ? 'resting' : 'moving';
  roll();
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
      roll(); // a film starts once it is really on the page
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
  // A redraw of the page keeps the film that is already running.
  const next = scene?.querySelector('video') ?? null;
  if (next && film?.getAttribute('src') === next.getAttribute('src')) next.replaceWith(film);
  else {
    film?.pause();
    film = next;
    // Wherever it would be by now, as the painted seas are.
    film?.addEventListener('loadedmetadata', (e) => (e.target.currentTime = (seaTime() / 1000) % e.target.duration), { once: true });
  }
  if (scene) watcher.observe(scene);
}

/** Where in its cycle a wave is now, so a redraw of the page never makes the sea jump. */
const phase = (now, seconds) => `-${n((now / 1000) % seconds)}s`;

// ---------- the scene ----------

function wave(era, sky, i, now) {
  const { waves, low = 0 } = SCENES[era];
  const { length, tall, seconds } = waves[i];
  return `<div class="sea-wave" style="left:-${LEFT}px;width:${LEFT + RIGHT}px;bottom:${low}px;height:${tall}px;background:url(/art/${era}/${sky}-wave${i}.webp) ${n((LEFT + i * 97 * (i === 2 ? 0 : 1)) % length)}px 0/${length}px ${tall}px repeat-x;--len:-${length}px;--t:${seconds}s;--d:${phase(now, seconds)}"></div>`;
}

// How a puff goes: when, how far astern, how far up, and how big. The keyframes in
// sea.css have the same stops; these place the plume where nothing moves.
const PUFF_PATH = {
  steamship: [[0, 0, -0.12, 0.33], [0.14, 0.004, 0.07, 0.38], [0.28, 0.03, 0.27, 0.48], [0.42, 0.12, 0.47, 0.62], [0.58, 0.32, 0.67, 0.8], [0.78, 0.65, 0.85, 1], [1, 1, 1, 1.2]],
  radar: [[0, 0, -0.3, 0.46], [0.1, 0.005, 0.08, 0.52], [0.2, 0.04, 0.3, 0.62], [0.34, 0.15, 0.5, 0.8], [0.52, 0.36, 0.69, 1], [0.74, 0.66, 0.86, 0.7], [1, 1, 1, 0]],
};
function along(path, t) {
  const i = Math.max(1, path.findIndex((p) => p[0] >= t));
  const [a, b] = [path[i - 1], path[i]];
  const f = (t - a[0]) / (b[0] - a[0]);
  return a.map((v, j) => v + (b[j] - v) * f);
}

/** Smoke leaving the funnels, one puff after another. It is on the ship's own rocking layer, so it stays at the mouths. */
function smoke(era, sky, now) {
  const s = SCENES[era].smoke;
  if (!s) return '';
  return s.funnels
    .map(([x, y], j) =>
      Array.from({ length: s.puffs }, (_, i) => {
        const at = ((i + 0.5) / s.puffs + j * 0.37) % 1; // where it stands when nothing moves
        const k = 0.86 + 0.28 * ((i * 0.62 + j * 0.31) % 1); // no two alike
        const [, sx, sy, ss] = along(PUFF_PATH[era], at);
        return `<img class="sea-puff" src="/art/${era}/${sky}-puff.webp" alt="" draggable="false" width="${s.size}" height="${s.size}" style="left:${x - s.size / 2}px;top:${y - s.size / 2}px;--dx:${n(s.dx * (2 - k))}px;--dy:${n(s.dy * k)}px;--k:${n(k)};--sx:${n(s.dx * sx)}px;--sy:${n(s.dy * sy)}px;--ss:${n(ss)};--so:${era === 'radar' ? 1 : n(Math.min(1, 2.4 * (1 - at)))};--t:${s.seconds}s;--d:${phase(now + at * s.seconds * 1000, s.seconds)}" />`;
      }).join(''),
    )
    .join('');
}

const still = () => {
  const root = globalThis.document?.documentElement;
  return root ? root.dataset.effects === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches : false;
};

/**
 * Markup for the banner. sky: dawn, day, dusk or night.
 * Returns an HTML string for the html`` helper's raw().
 */
export function seaScene({ era = DEFAULT_ERA, sky = 'day', className = '' } = {}) {
  const e = eraOf(era);
  const k = SKIES.includes(sky) ? sky : 'day';
  const now = seaTime();
  const plate = `<img class="sea-plate" src="/art/${e}/${k}.webp" alt="" decoding="sync" draggable="false" />`;
  if (e === 'satellite') {
    return `<div class="sea sea-${e} sky-${k} ${className}" aria-hidden="true">${plate}${
      still() ? '' : `<video class="sea-plate" src="/art/${e}/${k}.webm" muted loop playsinline preload="auto" disablepictureinpicture tabindex="-1"></video>`
    }</div>`;
  }
  const { ship, waves } = SCENES[e];
  const s = waves[2].seconds;
  return `<div class="sea sea-${e} sky-${k} ${className}" aria-hidden="true">${plate}
    <div class="sea-anchor">
      ${wave(e, k, 0, now)}${wave(e, k, 1, now)}
      <div class="sea-ship" style="bottom:${ship.up}px;--heave:${ship.heave}px;--pitch:${ship.pitch}deg;--t:${s}s;--d:${phase(now, s)}"><div class="sea-pitch">${smoke(e, k, now)}<img src="/art/${e}/${k}-ship.webp" alt="" decoding="sync" draggable="false" width="${ship.w}" height="${ship.h}" style="left:-${ship.x}px;top:-${ship.y}px" /></div></div>
      ${wave(e, k, 2, now)}${wave(e, k, 3, now)}
    </div>
  </div>`;
}

/** A small still of the banner, for choosing one. */
export const seaCard = (era, sky = 'day') => `<img src="/art/${eraOf(era)}/${sky}-card.webp" alt="" loading="lazy" decoding="async" />`;
