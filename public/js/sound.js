// What Compass sounds like: the ship of the era you use, close by, a very quiet
// sea under her, things heard across the water now and then, and a small sound
// under each press, page and dialog. All of it follows the theme and the time
// of day. The sounds are made by art/sound.py.
//
// The ship is what you hear: a creak or a lap of water every few seconds, each
// one a separate sound, so it never settles into noise or repeats. Wood creaks,
// steel does not. The Overview is out on deck. The other pages are below: the
// ship as near as before, the sea farther off.

import { eraOf, SKIES, skyFor } from './sea.js';

/** Interface sounds, and how many versions of each there are for every era. */
export const CUES = { press: 3, toggle: 1, page: 3, open: 1, close: 1, done: 1, error: 1 };
/** The ship's own sounds, close by, and how many versions of each there are. */
export const NEAR = { creak: 8, timber: 8, rope: 4, knock: 4, lap: 8, canvas: 2, bubbles: 4, clink: 4, hull: 3 };
/** Far-off sounds, and how many versions of each there are. */
export const FAR = { gull: 5, songbird: 3, owl: 3, chain: 2, fish: 3, church: 3, shipbell: 3, buoy: 2, foghorn: 2, liner: 2, horn: 2, whale: 3, sonar: 2, morse: 3, dial: 2 };

/** What each ship does by herself, how likely each is, and the seconds between. */
export const SHIPS = {
  caravel: { wooden: true, every: [1.6, 4.6], sounds: { creak: 6, lap: 4, rope: 1, knock: 1 } },
  tallship: { wooden: true, every: [1.4, 4.2], sounds: { timber: 6, creak: 2, rope: 2, lap: 2, knock: 2, canvas: 1 } },
  steamship: { wooden: false, every: [2.4, 6], sounds: { lap: 4, bubbles: 3, hull: 1 } },
  radar: { wooden: false, every: [3, 7], sounds: { lap: 4, clink: 3, hull: 1 } },
  satellite: { wooden: false, every: [3, 7.5], sounds: { lap: 4, clink: 2, hull: 1 } },
};

/** What can be heard across the water in each era at each time of day, and how likely each is. */
export const HEARD = {
  caravel: {
    dawn: { songbird: 4, church: 2, gull: 1 },
    day: { gull: 4, church: 1, fish: 1 },
    dusk: { church: 3, gull: 1, fish: 1 },
    night: { owl: 4, fish: 1 },
  },
  tallship: {
    dawn: { shipbell: 2, gull: 3 },
    day: { gull: 4, shipbell: 1, chain: 1 },
    dusk: { shipbell: 3, gull: 1, chain: 1 },
    night: { shipbell: 3, buoy: 1, fish: 1 },
  },
  steamship: {
    dawn: { gull: 3, buoy: 1 },
    day: { gull: 3, liner: 1, fish: 1 },
    dusk: { liner: 2, buoy: 1, gull: 1 },
    night: { whale: 3, foghorn: 1, buoy: 1 },
  },
  radar: {
    dawn: { morse: 3, gull: 2, dial: 1 },
    day: { morse: 3, gull: 2, dial: 2, sonar: 1 },
    dusk: { sonar: 2, dial: 2, morse: 1, horn: 1 },
    night: { sonar: 4, morse: 1, foghorn: 1, dial: 1 },
  },
  satellite: {
    dawn: { gull: 3, fish: 1, buoy: 1 },
    day: { gull: 4, horn: 1, fish: 1 },
    dusk: { horn: 1, buoy: 2, gull: 1 },
    night: { buoy: 2, foghorn: 1, whale: 1 },
  },
};

// sea: how loud it is. tone: hertz above which it is muffled. pace: how much
// longer the ship waits between one creak and the next, and ship: how loud she
// is. every: seconds between far-off sounds. rate, cue and level are for the
// interface: how high it sounds, how bright and how loud. Night is two
// semitones down, and hushed.
export const TIMES = {
  dawn: { sea: 0.7, tone: 5200, pace: 1.15, ship: 0.85, every: [18, 42], rate: 1.06, cue: 9000, level: 0.9 },
  day: { sea: 1, tone: 9000, pace: 1, ship: 1, every: [20, 50], rate: 1, cue: 12000, level: 1 },
  dusk: { sea: 0.85, tone: 3400, pace: 1.1, ship: 0.95, every: [20, 50], rate: 0.944, cue: 4200, level: 0.85 },
  night: { sea: 0.55, tone: 1700, pace: 1.5, ship: 0.75, every: [25, 60], rate: 0.89, cue: 2400, level: 0.6 },
};
const BELOW = { sea: 0.5, tone: 1500 };
const OPEN_AIR = { sea: 1, tone: 16000 };

const OVERLAP = 0.5; // TAIL in art/sound.py: how much longer a loop's file is than the loop
const LEAVE_MS = 4000; // another window: the sea fades out, unless you asked it not to
// A computer will not go to sleep while something plays, so an untouched
// Compass goes quiet by itself: sooner in front of you than when you asked it
// to play along with other work.
const UNTOUCHED_MS = { here: 10 * 60_000, away: 60 * 60_000 };

let set = { on: false, ambience: 0, effects: 0, away: false };
let era = null;
let page = 'overview';
let preview = null; // a time of day being tried out in Settings
let rig = null; // the audio graph, only while sound is on
let left = false; // the window is not in use
let untouched = false;

const gainOf = (volume) => (volume / 100) ** 2; // so half way along sounds about half as loud
const between = (a, b) => a + Math.random() * (b - a);
export const skyNow = () => preview ?? skyFor(new Date().getHours());
const wantsSea = () => set.on && set.ambience > 0 && !untouched && (!left || set.away);

// ---------- the audio graph ----------

function build() {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const gain = (value, to) => {
    const g = ctx.createGain();
    g.gain.value = value;
    g.connect(to);
    return g;
  };
  const muffle = (to) => {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 0.4;
    f.frequency.value = 16000;
    f.connect(to);
    return f;
  };
  const ambience = gain(0, ctx.destination);
  const ship = gain(1, ambience);
  const outside = gain(1, ambience);
  const deck = muffle(outside);
  const sea = gain(1, deck);
  const sky = muffle(sea);
  const effects = gain(gainOf(set.effects), ctx.destination);
  return { ctx, ambience, ship, outside, deck, sea, sky, effects, voice: muffle(effects), loops: [], cues: null, era: null, loading: null, hello: false, timer: null, creak: null, nap: null, last: {}, side: 1 };
}

async function load(name, ctx) {
  const res = await fetch(`/sound/${name}.ogg`);
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  return ctx.decodeAudioData(await res.arrayBuffer());
}
// The sea has nothing in it above 12 kHz, so half the usual rate halves its memory.
const loadAmbience = (name) => load(name, new OfflineAudioContext(2, 1, 24000));

/**
 * Where to loop a buffer, in seconds. Its last half second is its first half
 * second again, and packing the file changed the two a little differently, so
 * the end is blended into the beginning. Then the join cannot be heard.
 */
function joinEnds(buffer) {
  const rate = buffer.sampleRate;
  const length = Math.round(buffer.duration - OVERLAP);
  const from = Math.round((OVERLAP / 8) * rate);
  const n = Math.round((OVERLAP / 2) * rate);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const x = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) x[from + i] += (x[from + length * rate + i] - x[from + i]) * (1 - i / n);
  }
  return { loopStart: from / rate, loopEnd: from / rate + length };
}

/** Everything moves to where the settings, the page and the hour say it should be. */
function tune(seconds = 2) {
  if (!rig) return;
  const t = TIMES[skyNow()];
  const at = page === 'overview' || preview ? OPEN_AIR : BELOW;
  const now = rig.ctx.currentTime;
  const go = (param, value, s = seconds) => param.setTargetAtTime(value, now, s / 3);
  go(rig.sky.frequency, t.tone);
  go(rig.deck.frequency, at.tone);
  go(rig.sea.gain, t.sea);
  go(rig.outside.gain, at.sea);
  go(rig.ship.gain, t.ship);
  go(rig.ambience.gain, wantsSea() ? gainOf(set.ambience) : 0);
  go(rig.effects.gain, gainOf(set.effects) * t.level, 0.1);
  go(rig.voice.frequency, t.cue, 0.1);
}

function stopLoops(seconds) {
  const { ctx, loops } = rig;
  for (const { src, vol } of loops) {
    vol.gain.setTargetAtTime(0, ctx.currentTime, seconds / 3);
    src.stop(ctx.currentTime + seconds * 1.6);
  }
  rig.loops = [];
}

/** Brings in the sounds of an era, the old sea fading under the new one. */
async function moveTo(next) {
  const r = rig;
  if (r.loading === next) return; // on its way
  r.loading = next;
  try {
    await bringIn(r, next, () => rig === r && r.loading === next);
  } finally {
    if (r.loading === next) r.loading = null;
  }
}

/** here: false once something newer was asked for. */
async function bringIn(r, next, here) {
  if (r.era !== next) {
    const cues = {};
    await Promise.all(Object.entries(CUES).map(async ([name, n]) => {
      cues[name] = await Promise.all(Array.from({ length: n }, (_, i) => load(`${next}/${name}-${i + 1}`, r.ctx)));
    }));
    if (!here()) return;
    const greeting = r.era ? 'page' : r.hello ? 'toggle' : null;
    r.cues = cues;
    r.era = next;
    stopLoops(2);
    if (greeting) cue(greeting);
  }
  if (r.loops.length || !wantsSea()) return;
  const [sea, place] = await Promise.all([loadAmbience(`${next}/sea`), loadAmbience(`${next}/place`)]);
  if (!here() || r.loops.length) return;
  const now = r.ctx.currentTime;
  for (const buffer of [sea, place]) {
    const src = r.ctx.createBufferSource();
    const vol = r.ctx.createGain();
    const { loopStart, loopEnd } = joinEnds(buffer);
    Object.assign(src, { buffer, loop: true, loopStart, loopEnd });
    vol.gain.setValueAtTime(0, now);
    vol.gain.setTargetAtTime(1, now, 0.9);
    src.connect(vol).connect(r.sky);
    src.start(now, between(loopStart, loopEnd));
    r.loops.push({ src, vol });
  }
}

// ---------- now and then ----------

/** One of the names, by weight, and not the last one again if there is a choice. */
export function pick(weights, last, roll = Math.random()) {
  let names = Object.keys(weights);
  if (names.length > 1) names = names.filter((n) => n !== last);
  let at = roll * names.reduce((sum, n) => sum + weights[n], 0);
  return names.find((n) => (at -= weights[n]) < 0) ?? names.at(-1);
}

/** Plays one version of a sound at a random strength. pan: -1 left to 1 right. Resolves to its length. */
async function sound(r, folder, name, versions, to, pan) {
  const buffer = await loadAmbience(`${folder}/${name}-${1 + Math.floor(Math.random() * versions)}`);
  if (rig !== r || !wantsSea()) return 0;
  const { ctx } = r;
  const src = ctx.createBufferSource();
  const vol = ctx.createGain();
  const side = ctx.createStereoPanner();
  src.buffer = buffer;
  src.playbackRate.value = between(0.94, 1.06);
  vol.gain.value = between(0.5, 1);
  side.pan.value = pan;
  src.connect(vol).connect(side).connect(to);
  src.start();
  return buffer.duration;
}

function listenAgain(wait) {
  clearTimeout(rig.timer);
  rig.timer = setTimeout(faroff, wait * 1000);
}

async function faroff() {
  const r = rig;
  if (!r || !wantsSea()) return;
  const sky = skyNow();
  r.last.far = pick(HEARD[r.era ?? era][sky], r.last.far);
  let wait = between(...TIMES[sky].every);
  // One sound missing is not worth a word, here and below.
  wait += await sound(r, 'far', r.last.far, FAR[r.last.far], r.deck, between(-0.7, 0.7)).catch(() => 0);
  if (rig === r) listenAgain(wait);
}

/** The ship works as she rolls: now on one side of you, now on the other. */
function creakAgain(wait) {
  const r = rig;
  clearTimeout(r.creak);
  r.creak = setTimeout(async () => {
    if (rig !== r || !wantsSea()) return;
    const { sounds, every } = SHIPS[r.era ?? era];
    const name = pick(sounds, Math.random() < 0.5 ? r.last.near : null); // two creaks running are fine, three rarely
    r.last.near = name;
    r.side = -r.side;
    await sound(r, 'near', name, NEAR[name], r.ship, r.side * between(0.1, 0.65)).catch(() => 0);
    if (rig === r) creakAgain(between(...every) * TIMES[skyNow()].pace);
  }, wait * 1000);
}

// ---------- the interface ----------

// A press often leads to more within the same moment: a dialog opens, a page
// turns, a task is done. Then the bigger sound takes over from the smaller one.
const RANK = { press: 0, toggle: 1, close: 1, open: 2, page: 2, done: 3, error: 3 };
const MOMENT_MS = 260;
let last = { at: -Infinity, rank: 0, stop: null };
let turn = 0;

/** True if a sound of this rank should be heard, ms after another one. */
export const outranks = (rank, before, ms) => ms > MOMENT_MS || rank >= before;

/** Plays an interface sound: press, toggle, page, open, close, done or error. */
export async function cue(name) {
  const r = rig;
  if (!r?.cues || !set.on || !set.effects) return;
  const asked = performance.now();
  if (!outranks(RANK[name], last.rank, asked - last.at)) return;
  if (asked - last.at <= MOMENT_MS) last.stop?.();
  last = { at: asked, rank: RANK[name], stop: null };
  if (r.ctx.state !== 'running') {
    await wake();
    if (rig !== r || r.ctx.state !== 'running' || performance.now() - asked > 300) return;
  }
  const { ctx } = r;
  const all = r.cues[name];
  const src = ctx.createBufferSource();
  const vol = ctx.createGain();
  src.buffer = all[turn++ % all.length];
  src.playbackRate.value = TIMES[skyNow()].rate * between(0.985, 1.015);
  src.connect(vol).connect(r.voice);
  src.start();
  if (last.at === asked) {
    last.stop = () => {
      vol.gain.setTargetAtTime(0, ctx.currentTime, 0.012);
      src.stop(ctx.currentTime + 0.1);
    };
  }
  rest();
}

// ---------- when to be heard ----------

/** An audio device costs a little even in silence, so it is let go when nothing plays. */
function rest() {
  if (!rig) return;
  clearTimeout(rig.nap);
  if (wantsSea()) return;
  const r = rig;
  r.nap = setTimeout(() => r.ctx.state === 'running' && r.ctx.suspend(), 4500);
}

async function wake() {
  if (!rig) return;
  rest();
  if (rig.ctx.state === 'suspended') await rig.ctx.resume().catch(() => {});
}

function settle(seconds) {
  if (!rig) return;
  tune(seconds);
  if (wantsSea()) {
    wake();
    moveTo(era).catch(() => {});
    creakAgain(between(0.8, 2));
    listenAgain(between(5, 10));
  } else {
    clearTimeout(rig.timer);
    clearTimeout(rig.creak);
    rest();
  }
}

let leaving = null;
let quiet = null;
function touched() {
  clearTimeout(quiet);
  quiet = setTimeout(() => {
    untouched = true;
    settle(4);
  }, set.away ? UNTOUCHED_MS.away : UNTOUCHED_MS.here);
  if (!untouched) return;
  untouched = false;
  settle(2);
}

/** Called with the settings whenever they load or change. */
export function applySound({ sound, appearance }) {
  const was = { ...set, era };
  set = { ...sound };
  era = eraOf(appearance?.theme);
  paint();
  if (!set.on) {
    if (!rig) return;
    const { ctx, timer, creak, nap } = rig;
    clearTimeout(timer);
    clearTimeout(creak);
    clearTimeout(nap);
    rig.ambience.gain.setTargetAtTime(0, ctx.currentTime, 0.12);
    rig = null;
    setTimeout(() => ctx.close(), 500);
    return;
  }
  const fresh = !rig;
  if (fresh) {
    rig = build();
    rig.hello = was.era !== null; // switched on just now, rather than Compass opening
  }
  if (!fresh && was.era === era && was.ambience === set.ambience && was.effects === set.effects && was.away === set.away) return;
  touched();
  moveTo(era).catch(() => {});
  settle(fresh ? 3 : 0.4);
}

/** Volume while a slider is being dragged, before it is saved. */
export function tryVolume(values) {
  Object.assign(set, values);
  settle(0.2);
}

/** The page in view: on deck for the Overview, below for the rest. */
export function setPage(name) {
  page = name;
  preview = null;
  tune();
}

/** Settings: hear a time of day now. null goes back to the hour it is. */
export function tryTime(sky) {
  preview = SKIES.includes(sky) ? sky : null;
  tune(0.8);
  if (rig && wantsSea()) listenAgain(1.2);
}

/** The speaker in the top bar, and the switch in Settings when it is on the page. */
function paint() {
  const b = document.getElementById('sound-toggle');
  b?.setAttribute('aria-pressed', String(set.on));
  if (b) b.title = set.on ? 'Turn sound off (M)' : 'Turn sound on (M)';
  const card = document.querySelector('[data-section=sound]');
  if (!card) return;
  card.querySelector('[name=on]').checked = set.on;
  card.querySelector('fieldset').disabled = !set.on;
}

export function initSound() {
  // Chromium holds back sound until the first press in a browser tab. The desktop window does not.
  for (const type of ['pointerdown', 'keydown', 'wheel']) {
    document.addEventListener(type, () => {
      touched();
      if (type !== 'wheel') wake();
    }, { capture: true, passive: true });
  }
  document.addEventListener('pointermove', () => untouched && touched(), { passive: true });
  window.addEventListener('blur', () => {
    clearTimeout(leaving);
    leaving = setTimeout(() => {
      left = true;
      settle(2);
    }, LEAVE_MS);
  });
  window.addEventListener('focus', () => {
    clearTimeout(leaving);
    if (!left) return;
    left = false;
    settle(2);
  });
  left = !document.hasFocus(); // opened behind another window
  if (left) settle(0.5);

  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const el = e.target.closest?.('button, summary, a[href], [role=option], .cell, .wk-block');
    if (!el || el.disabled) return;
    if (el.matches('a[href^="#"]') && el.getAttribute('href') !== location.hash) return; // the page turns instead
    cue('press');
  }, true);
  document.addEventListener('change', (e) => {
    if (e.isTrusted && e.target.matches('input[type=checkbox], input[type=radio], select')) cue('toggle');
  }, true);
  // Another page turns like one. Another task or day on the same page is only a press.
  const pageOf = () => location.hash.replace(/\/\d[\d-]*/g, '');
  let open = pageOf();
  window.addEventListener('hashchange', () => {
    cue(pageOf() === open ? 'press' : 'page');
    open = pageOf();
  });

  // The hour turns.
  let sky = skyNow();
  setInterval(() => {
    if (sky === skyNow()) return;
    sky = skyNow();
    tune(20);
  }, 60_000);
}
