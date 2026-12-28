// The eras, their colors and the built-in pictures: what the server accepts
// and what the page can draw have to be the same lists.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { autoPreset, drawPreset, picture, PRESETS } from '../public/js/art.js';
import { ERAS, FILMED, seaCard, seaScene, SKIES, skyFor } from '../public/js/sea.js';
import { ART_PRESETS } from '../src/core/images.js';
import { THEMES } from '../src/core/settings.js';

const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const art = (name) => fileURLToPath(new URL(`../public/art/${name}`, import.meta.url));
const used = (markup) => [...markup.matchAll(/\/art\/([\w/.-]+)/g)].map((m) => m[1]);

/** Width and height of a WebP picture, from its header. */
function sizeOf(name) {
  const b = fs.readFileSync(art(name));
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  if (kind === 'VP8L') return [(b.readUInt16LE(21) & 0x3fff) + 1, ((b.readUInt32LE(21) >> 14) & 0x3fff) + 1];
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}

describe('eras', () => {
  it('are the same in Settings, on the server and in the stylesheet', () => {
    assert.deepEqual(ERAS.map((e) => e.id), THEMES);
    for (const id of THEMES) assert.ok(css.includes(`[data-theme='${id}'] {`), id);
  });

  it('each show a ship on the sea at every time of day, with every picture there', () => {
    for (const era of THEMES) {
      for (const sky of SKIES) {
        const scene = seaScene({ era, sky });
        assert.match(scene, new RegExp(`sea-${era}.*sky-${sky}`));
        assert.ok(era === 'satellite' ? scene.includes('<video') === FILMED.includes(sky) : scene.includes('sea-ship'), `${era} ${sky}`);
        assert.doesNotMatch(scene, /NaN|undefined/);
        for (const file of [...used(scene), ...used(seaCard(era, sky))]) assert.ok(fs.statSync(art(file)).size > 400, file);
      }
    }
    for (let h = 0; h < 24; h++) assert.ok(SKIES.includes(skyFor(h)), String(h));
  });

  it('are painted to the sizes the page slides them at', () => {
    for (const era of THEMES.filter((id) => id !== 'satellite')) {
      const scene = seaScene({ era, sky: 'day' });
      const waves = [...scene.matchAll(/url\(\/art\/([\w/-]+\.webp)\) [\d.]+px 0\/(\d+)px (\d+)px repeat-x/g)];
      assert.equal(waves.length, 4, era);
      for (const [, file, w, h] of waves) {
        const [pw, ph] = sizeOf(file);
        assert.ok(Math.abs(pw / w - ph / h) < 0.03, `${file} is ${pw} by ${ph}, shown at ${w} by ${h}`);
      }
      const [, file, w, h] = /src="\/art\/([\w/-]+-ship\.webp)"[^>]*width="(\d+)" height="(\d+)"/.exec(scene);
      assert.deepEqual(sizeOf(file), [w * 2, h * 2], file);
    }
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

  it('exist in the style of every era', () => {
    for (const era of THEMES) for (const [id] of PRESETS) assert.ok(fs.existsSync(art(used(drawPreset(id, era))[0])), `${era} ${id}`);
    for (let seed = 1; seed < 40; seed++) assert.ok(PRESETS.some(([id]) => id === autoPreset(seed)));
  });

  it('chosen before the nautical redesign still show one of the new ones', () => {
    for (const [old, now] of [['planet', 'lighthouse'], ['comet', 'whale'], ['galaxy', 'anchor'], ['trails', 'sextant'], ['nonsense', 'lighthouse']]) {
      assert.equal(picture(`art:${old}`, 5), picture(`art:${now}`, 5), old);
    }
  });
});
