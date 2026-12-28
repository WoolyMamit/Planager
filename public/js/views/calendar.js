// Calendar: one page with three views of time. Month and Week show what is
// booked. Routine shows your usual week: the fixed schedule Claude plans
// around, and the task hours it may book sessions in.

import { html, raw } from '../ui.js';
import * as month from './month.js';
import * as week from './week.js';

const MODES = ['month', 'week', 'routine'];
let lastMode = 'month';

/** The Month | Week | Routine switch. `anchor` is the date the other views should open on. */
export function modeSwitch(mode, anchor) {
  const links = [
    ['month', 'Month', `#/calendar/month/${anchor.slice(0, 7)}`],
    ['week', 'Week', `#/calendar/week/${anchor}`],
    ['routine', 'Routine', '#/calendar/routine'],
  ];
  return html`<nav class="seg-links" aria-label="Calendar view">${links.map(
    ([m, label, href]) => html`<a href="${href}" ${m === mode ? raw('aria-current="page"') : ''}>${label}</a>`,
  )}</nav>`;
}

export async function render(root, ctx) {
  const [first, ...rest] = ctx.params;
  const explicit = MODES.includes(first);
  const mode = explicit ? first : lastMode;
  lastMode = mode;
  const params = explicit ? rest : ctx.params;
  if (mode === 'month') return month.render(root, { ...ctx, params });
  return week.render(root, { ...ctx, params, mode });
}

export function leave() {
  month.leave();
  week.leave();
}
