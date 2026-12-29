// One day's schedule as a list, shared by Today and the calendar's day panel.
// Work sessions get labeled Done and Skipped buttons, and the one going on now
// gets Finish now. Clicking an item opens it.

import { openBlockDialog, openOccurrenceDialog } from './dialogs.js';
import { finishSession, isRunning, markSession } from './reschedule.js';
import { fmtRange, html } from './ui.js';

export function blockClass(b) {
  if (b.kind === 'recurring') return 'item-recurring';
  if (b.kind === 'event') return 'item-event';
  return `item-session ${b.source === 'claude' ? 'item-claude' : ''} status-${b.status}`;
}

export const blockTitle = (b) => (b.kind === 'task' ? b.task_title || b.title : b.title);

/** Blocks and repeating events that touch `date`, in time order. */
export function itemsOn(cal, date) {
  return [...cal.blocks, ...cal.recurring].filter((b) => {
    const s = b.start.slice(0, 10);
    const e = b.end.slice(0, 10);
    if (s > date || e < date) return false;
    // An event ending at midnight does not spill into the next day.
    return !(e === date && s !== date && b.end.slice(11) === '00:00');
  }).sort((a, b) => a.start.localeCompare(b.start));
}

export function sessionButtons(b) {
  if (b.kind !== 'task') return '';
  return b.status === 'planned'
    ? html`${isRunning(b)
        ? html`<button class="btn btn-small" data-action="finish-now" data-id="${b.id}" title="Ends it now and frees the rest of its time">Finish now</button>`
        : html`<button class="btn btn-small" data-action="block-status" data-status="done" data-id="${b.id}">Done</button>`}
           <button class="btn btn-small btn-ghost" data-action="block-status" data-status="skipped" data-id="${b.id}" title="Frees the time so it can be planned again">Skipped</button>`
    : html`<span class="tag ${b.status === 'done' ? 'tag-ok' : ''}">${b.status}</span>
           <button class="btn btn-small btn-ghost" data-action="block-status" data-status="planned" data-id="${b.id}">Undo</button>`;
}

export function agendaItem(b) {
  const task = b.kind === 'task' && b.task_title && b.title && b.title !== b.task_title ? b.title : '';
  return html`
    <li class="agenda-item ${blockClass(b)}">
      <button class="agenda-main" data-action="${b.kind === 'recurring' ? 'edit-repeat' : 'edit-block'}" data-id="${b.id}">
        <span class="agenda-time">${fmtRange(b)}</span>
        <span class="agenda-title">${blockTitle(b)}${b.source === 'claude' ? html` <span class="tag tag-claude">Claude</span>` : ''}${b.pinned ? html` <span class="tag">pinned</span>` : ''}${b.kind === 'recurring' ? html` <span class="tag">repeats</span>` : ''}</span>
        ${task || b.notes ? html`<span class="agenda-notes">${task}${task && b.notes ? ': ' : ''}${b.notes}</span>` : ''}
      </button>
      ${b.kind === 'task' ? html`<div class="agenda-actions">${sessionButtons(b)}</div>` : ''}
    </li>`;
}

/** Click handlers for agendaItem. `cal` is a function returning the calendar data on screen. */
export function agendaHandlers(cal, rerender) {
  return {
    'block-status': (el) => {
      const block = cal().blocks.find((b) => String(b.id) === el.dataset.id);
      return markSession({ id: el.dataset.id, status: el.dataset.status, title: blockTitle(block) }, rerender);
    },
    'finish-now': (el) => finishSession(el.dataset.id, rerender),
    'edit-block': (el) => {
      const block = cal().blocks.find((b) => String(b.id) === el.dataset.id);
      if (block) openBlockDialog({ block, onSaved: rerender });
    },
    'edit-repeat': (el) => {
      const occ = cal().recurring.find((o) => o.id === el.dataset.id);
      if (occ) openOccurrenceDialog(occ, { onSaved: rerender });
    },
  };
}
