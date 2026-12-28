// Built-in pictures for projects: ten subjects, each in the art of every era
// (painted by art/build.py, rendered by art/realistic_pictures.py). The names
// match ART_PRESETS in src/core/images.js. The Overview banner is in sea.js.

import { eraOf } from './sea.js';

export const PRESETS = [
  ['lighthouse', 'Lighthouse'],
  ['ship', 'Ship'],
  ['compass', 'Compass'],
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

const currentEra = () => eraOf(globalThis.document?.documentElement.dataset.theme);

/** The preset a project shows when no picture was chosen. */
export function autoPreset(seed) {
  return PRESETS[Math.abs(seed - 1) % PRESETS.length][0];
}

/** An <img> of a preset in an era's style, by default the one in use. */
export function drawPreset(preset, era = currentEra()) {
  const name = PRESETS.some(([id]) => id === preset) ? preset : RENAMED[preset] ?? 'lighthouse';
  return `<img src="/art/${eraOf(era)}/${name}.webp" alt="" loading="lazy" decoding="async" draggable="false" />`;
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
  return `<div class="art ${className}">${drawPreset(preset)}</div>`;
}

/** Your own image, by its 'file:<name>' reference. */
export const ownPicture = (ref, className = '') =>
  `<div class="art ${className}"><img src="/api/images/${encodeURIComponent(ref.slice(5))}" alt="" loading="lazy" decoding="async" /></div>`;
