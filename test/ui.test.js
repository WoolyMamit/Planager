// Pure helpers from the interface: reading and writing times and lengths.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { duration, html, parseDuration, ruleText } from '../public/js/ui.js';

describe('lengths of time', () => {
  it('reads the ways people type them', () => {
    for (const [text, minutes] of [['90', 90], ['1.5h', 90], ['1h 30m', 90], ['1h30', 90], ['1:30', 90], ['0:45', 45], ['2 hours', 120], ['45 min', 45], ['', null], ['  ', null]]) {
      assert.equal(parseDuration(text), minutes, text);
    }
    for (const bad of ['soon', '1:75', 'h', '-5', '1h 30m later']) assert.throws(() => parseDuration(bad), /length of time/, bad);
  });

  it('writes back what it reads', () => {
    for (const m of [5, 45, 60, 95, 600]) assert.equal(parseDuration(duration(m)), m);
  });
});

describe('repeating event rules', () => {
  it('writes the times the way the computer does, and leaves the rest alone', () => {
    const text = ruleText('Every week on Mon, Wed, 13:00-13:50');
    assert.match(text, /^Every week on Mon, Wed, /);
    const one = new Date(2000, 0, 1, 13, 0).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    assert.ok(text.includes(`${one} - `), text);
    assert.equal(ruleText('No times here'), 'No times here');
  });
});

describe('html templates', () => {
  it('escapes values but not nested templates', () => {
    assert.equal(String(html`<p>${'<b>'}${html`<i>${'&'}</i>`}${false}${[1, 2]}</p>`), '<p>&lt;b&gt;<i>&amp;</i>12</p>');
  });
});
