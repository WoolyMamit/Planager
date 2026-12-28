// Sound: every era has a sound for everything the page can ask for, and the
// rules for what is heard when.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { SKIES } from '../public/js/sea.js';
import { CUES, FAR, HEARD, NEAR, outranks, pick, SHIPS, TIMES } from '../public/js/sound.js';
import { openDb } from '../src/db.js';
import { getSettings, THEMES, updateSettings } from '../src/core/settings.js';

const dir = new URL('../public/sound/', import.meta.url);

describe('sounds', () => {
  it('are all there, and nothing else is', () => {
    const wanted = Object.entries({ near: NEAR, far: FAR }).flatMap(([folder, names]) =>
      Object.entries(names).flatMap(([name, n]) => Array.from({ length: n }, (_, i) => `${folder}/${name}-${i + 1}.ogg`)));
    for (const era of THEMES) {
      wanted.push(`${era}/sea.ogg`, `${era}/place.ogg`);
      for (const [name, n] of Object.entries(CUES)) for (let i = 1; i <= n; i++) wanted.push(`${era}/${name}-${i}.ogg`);
    }
    const found = fs.readdirSync(dir, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).filter((f) => f.endsWith('.ogg'));
    assert.deepEqual(found.sort(), wanted.sort());
    for (const f of found) assert.equal(fs.readFileSync(new URL(f, dir)).toString('latin1', 0, 4), 'OggS', f);
  });

  it('differ with the era and the time of day', () => {
    assert.deepEqual(Object.keys(HEARD), THEMES);
    assert.deepEqual(Object.keys(TIMES), SKIES);
    const all = new Set();
    for (const era of THEMES) {
      assert.deepEqual(Object.keys(HEARD[era]), SKIES, era);
      for (const sky of SKIES) {
        const names = Object.keys(HEARD[era][sky]);
        assert.ok(names.length >= 2, `${era} ${sky}`);
        for (const n of names) assert.ok(FAR[n], `${era} ${sky}: ${n}`);
        all.add(JSON.stringify(HEARD[era][sky]));
      }
    }
    assert.equal(all.size, THEMES.length * SKIES.length);
    assert.ok(TIMES.night.rate < TIMES.day.rate && TIMES.night.level < TIMES.day.level && TIMES.night.sea < TIMES.day.sea);
  });

  it('creak only on a wooden ship', () => {
    assert.deepEqual(Object.keys(SHIPS), THEMES);
    assert.deepEqual(THEMES.filter((t) => SHIPS[t].wooden), ['caravel', 'tallship']);
    const wood = ['creak', 'timber', 'knock', 'rope', 'canvas'];
    for (const [era, { wooden, sounds, every }] of Object.entries(SHIPS)) {
      for (const n of Object.keys(sounds)) {
        assert.ok(NEAR[n], `${era}: ${n}`);
        if (!wooden) assert.ok(!wood.includes(n), `${era} is steel: ${n}`);
      }
      assert.equal(wooden, 'creak' in sounds, era);
      assert.ok(every[0] >= 1 && every[1] <= 10, era);
      for (const sky of SKIES) for (const n of wood) assert.ok(!(n in HEARD[era][sky]), `${era} ${sky}: ${n}`);
    }
  });

  it('are picked by weight and never twice running', () => {
    const weights = { gull: 3, chain: 1 };
    assert.equal(pick(weights, null, 0), 'gull');
    assert.equal(pick(weights, null, 0.74), 'gull');
    assert.equal(pick(weights, null, 0.76), 'chain');
    for (const roll of [0, 0.5, 0.999]) assert.equal(pick(weights, 'gull', roll), 'chain');
    assert.equal(pick({ owl: 1 }, 'owl', 0.5), 'owl');
  });

  it('give way to a bigger one in the same moment', () => {
    assert.ok(outranks(2, 0, 30)); // a dialog opens on a press
    assert.ok(!outranks(1, 3, 30)); // it closes on a finished task
    assert.ok(outranks(1, 3, 400));
  });
});

describe('sound settings', () => {
  const db = openDb(':memory:');

  it('start on, keep what is not sent, and refuse what is not a volume', () => {
    assert.deepEqual(getSettings(db).sound, { on: true, ambience: 60, effects: 60, away: false });
    assert.deepEqual(updateSettings(db, { sound: { on: false } }).sound, { on: false, ambience: 60, effects: 60, away: false });
    assert.deepEqual(updateSettings(db, { sound: { ambience: 0, effects: 100, away: true } }).sound, { on: false, ambience: 0, effects: 100, away: true });
    for (const bad of [{ ambience: -1 }, { ambience: 101 }, { effects: 50.5 }, { effects: '50' }, { ambience: null }, [], 'loud', null]) {
      assert.throws(() => updateSettings(db, { sound: bad }), /sound/, JSON.stringify(bad));
    }
    assert.equal(getSettings(db).sound.effects, 100);
  });
});
