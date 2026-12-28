// The eras, their colors and the built-in pictures: what the server accepts
// and what the page can draw have to be the same lists.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { autoPreset, drawPreset, picture, PRESETS } from '../public/js/art.js';
import { ERAS, seaScene, SKIES, skyFor } from '../public/js/sea.js';
import { ART_PRESETS } from '../src/core/images.js';
import { THEMES } from '../src/core/settings.js';

const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
/** Without the ids, which are numbered as the page draws. */
const plain = (svg) => svg.replace(/(id="|url\(#|href="#)[^")]+/g, '$1');
/** No number in the drawing came out as nonsense. */
const sound = (svg, what) => assert.doesNotMatch(svg, /NaN|undefined|Infinity|\[object/, what);

describe('eras', () => {
  it('are the same in Settings, on the server and in the stylesheet', () => {
    assert.deepEqual(ERAS.map((e) => e.id), THEMES);
    for (const id of THEMES) assert.ok(css.includes(`[data-theme='${id}'] {`), id);
  });

  it('each draw a ship on the sea at every time of day', () => {
    for (const era of THEMES) {
      for (const sky of SKIES) {
        const scene = seaScene({ era, sky, seed: 3 });
        assert.match(scene, new RegExp(`sea-${era}.*sky-${sky}`));
        assert.ok(scene.includes('sea-ship'), `${era} ${sky}`);
        sound(scene, `${era} ${sky}`);
      }
    }
    for (let h = 0; h < 24; h++) assert.ok(SKIES.includes(skyFor(h)), String(h));
  });

  // WCAG AA, 4.5 to 1, for every text color on every surface it can sit on.
  it('keep all text readable', () => {
    const light = (hex) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a, b) => {
      const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
      return (high + 0.05) / (low + 0.05);
    };
    for (const id of THEMES) {
      const at = css.indexOf(`[data-theme='${id}'] {`);
      const color = Object.fromEntries([...css.slice(at, css.indexOf('\n}', at)).matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]));
      const pairs = [['accent-ink', 'accent'], ['claude-ink', 'claude']];
      for (const text of ['fg', 'fg-strong', 'fg-dim', 'fg-faint', 'link', 'accent', 'claude', 'you', 'event', 'due', 'bill', 'project', 'warn', 'danger', 'ok']) {
        for (const surface of ['bg', 'panel', 'panel-top', 'panel-2', 'input-bg']) pairs.push([text, surface]);
      }
      for (const [text, surface] of pairs) {
        assert.ok(color[text] && color[surface], `${id} has --${text} and --${surface}`);
        const c = contrast(color[text], color[surface]);
        assert.ok(c >= 4.5, `${id}: --${text} on --${surface} is ${c.toFixed(2)}`);
      }
    }
  });
});

describe('built-in pictures', () => {
  it('are the same list on both sides', () => {
    assert.deepEqual([...PRESETS.map(([id]) => id), ...SKIES], ART_PRESETS);
  });

  it('draw for any project, the same way every time', () => {
    for (const [id] of PRESETS) {
      for (const seed of [1, 2, 7, 1234]) {
        sound(drawPreset(id, seed), `${id} ${seed}`);
        assert.equal(plain(drawPreset(id, seed)), plain(drawPreset(id, seed)), id);
      }
    }
    for (let seed = 1; seed < 40; seed++) assert.ok(PRESETS.some(([id]) => id === autoPreset(seed)));
  });

  it('chosen before the nautical redesign still show one of the new ones', () => {
    for (const [old, now] of [['planet', 'lighthouse'], ['comet', 'whale'], ['galaxy', 'anchor'], ['trails', 'sextant']]) {
      assert.equal(plain(picture(`art:${old}`, 5)), plain(picture(`art:${now}`, 5)), old);
    }
  });
});
