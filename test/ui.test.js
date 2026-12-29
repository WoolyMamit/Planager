// Pure helpers from the interface: reading and writing times and lengths.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { duration, html, nextDue, parseDuration, ruleText } from '../public/js/ui.js';
import { createTask } from '../src/core/tasks.js';
import { addDays } from '../src/core/time.js';
import { openDb } from '../src/db.js';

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

describe('the next one of a repeating task', () => {
  it('is due when the form says it is, on any date', () => {
    const db = openDb(':memory:');
    for (let day = '2027-01-01'; day < '2028-03-02'; day = addDays(day, 1)) {
      for (const [n, unit] of [[1, 'day'], [2, 'week'], [1, 'month'], [7, 'month'], [14, 'month']]) {
        const t = createTask(db, { title: 'x', due_date: day, repeat_every: n, repeat_unit: unit });
        assert.equal(nextDue(day, n, unit), t.repeat_next, `${day} + ${n} ${unit}`);
      }
    }
    db.close();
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
