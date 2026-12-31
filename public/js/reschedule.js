// Finding time and moving it without dragging: Find time for a task, Running
// late for the rest of today, the next free slot after a skip, and ending a
// session early. Each one shows its proposal first. Nothing is booked or moved
// until you press the button.

import { api } from './api.js';
import { cue } from './sound.js';
import { addDays, dueChip, duration, fmtDate, fmtRange, html, nowISO, openDialog, parseDuration, plural, raw, toast, toastError, todayISO } from './ui.js';

const longDay = (date) => fmtDate(date, { weekday: 'long' });
const minutesOf = (from, to) => (Number(to.slice(0, 2)) - Number(from.slice(0, 2))) * 60 + Number(to.slice(3, 5)) - Number(from.slice(3, 5));

/** One time you can change: the weekday spelled out, then date, start and end. */
function slotRow(s, { removable = true } = {}) {
  const [date, start, end] = [s.start.slice(0, 10), s.start.slice(11, 16), s.end.slice(11, 16)];
  return html`
    <li class="slot-row">
      <span class="slot-day">${longDay(date)}</span>
      <input type="date" data-date value="${date}" aria-label="Date" />
      <input type="time" data-start value="${start}" aria-label="Start" /><span>to</span><input type="time" data-end value="${end}" aria-label="End" />
      <span class="slot-length muted small" ${removable ? '' : raw('hidden')}>${duration(minutesOf(start, end === '00:00' ? '24:00' : end))}</span>
      ${removable ? html`<button type="button" class="btn btn-small btn-ghost" data-remove>Remove</button>` : ''}
    </li>`;
}

function readRow(row) {
  const [date, start, end] = ['date', 'start', 'end'].map((k) => row.querySelector(`[data-${k}]`).value);
  if (!date || !start || !end) throw new Error('Fill in the date, the start and the end, or remove that line.');
  return { start: `${date}T${start}`, end: end === '00:00' ? `${addDays(date, 1)}T00:00` : `${date}T${end}` };
}

/** Keeps the weekday and the length next to a row right while it is edited. */
function followRow(row) {
  const [date, start, end] = ['date', 'start', 'end'].map((k) => row.querySelector(`[data-${k}]`).value);
  if (date) row.querySelector('.slot-day').textContent = longDay(date);
  const m = start && end ? minutesOf(start, end === '00:00' ? '24:00' : end) : 0;
  row.querySelector('.slot-length').textContent = m > 0 ? duration(m) : '';
}

// ---------- find time ----------

let spreadOut = false;

/** Proposes sessions for a task in your free task hours. */
export async function openFindTime(taskId, { onSaved } = {}) {
  let found = await api.get(`/api/tasks/${taskId}/find-time`, { spread: spreadOut });
  const { dlg } = openDialog({
    title: `Find time: ${found.title}`,
    wide: true,
    body: html`
      <div class="find-bar">
        <label>Time needed<input name="need" value="${duration(found.minutes)}" data-need /></label>
        <div class="segmented" role="radiogroup" aria-label="When">
          <label><input type="radio" name="when" value="soon" ${spreadOut ? '' : raw('checked')} />As soon as possible</label>
          <label><input type="radio" name="when" value="spread" ${spreadOut ? raw('checked') : ''} />Spread out</label>
        </div>
        ${dueChip(found.due_date, 'open', found.due_time)}
      </div>
      <ul class="slot-rows"></ul>
      <p class="find-short text-warn" hidden></p>
      <div><button type="button" class="btn btn-small" data-add>+ Add a time</button></div>
      ${found.late.length ? html`<label class="check"><input type="checkbox" name="instead" checked />
        <span>Take out ${found.late.length === 1 ? 'the session that is' : `the ${found.late.length} sessions that are`} too late: ${found.late.map((s) => `${fmtDate(s.start.slice(0, 10))}, ${fmtRange(s)}`).join(' and ')}</span></label>` : ''}`,
    submitLabel: 'Book it',
    onSubmit: async () => {
      const instead = dlg.querySelector('[name=instead]')?.checked ? found.late.map((s) => s.id) : [];
      const booked = await api.post(`/api/tasks/${taskId}/sessions`, { sessions: [...rows.children].map(readRow), instead });
      toast(`Booked ${plural(booked.length, 'session')}.${instead.length ? ` ${instead.length === 1 ? 'The late one is' : 'The late ones are'} gone.` : ''}`);
      await onSaved?.();
    },
  });
  const rows = dlg.querySelector('.slot-rows');
  const note = dlg.querySelector('.find-short');
  const submit = dlg.querySelector('[type=submit]');
  const count = () => {
    const n = rows.children.length;
    submit.textContent = n ? `Book ${plural(n, 'session')}` : 'Book it';
  };
  const draw = () => {
    rows.innerHTML = String(html`${found.sessions.map((s) => slotRow(s))}`);
    const before = found.due_date && found.due_date >= todayISO() ? ' before it is due' : ' in the next two weeks';
    note.hidden = !found.short_minutes;
    note.textContent = found.sessions.length ? `${duration(found.short_minutes)} more does not fit into your task hours${before}.` : `Your task hours have no free time${before}.`;
    count();
  };
  draw();

  let ticket = 0;
  const again = async () => {
    const mine = (ticket += 1);
    try {
      const minutes = parseDuration(dlg.querySelector('[data-need]').value);
      const next = await api.get(`/api/tasks/${taskId}/find-time`, { minutes, spread: spreadOut });
      if (mine !== ticket) return; // a later choice won
      found = next;
      draw();
    } catch (err) {
      toastError(err);
    }
  };
  dlg.addEventListener('change', (e) => {
    if (e.target.name === 'when') spreadOut = e.target.value === 'spread';
    if (e.target.name === 'when' || e.target.name === 'need') again();
  });
  dlg.addEventListener('keydown', (e) => {
    // Enter after typing the time needed looks again. It does not book yet.
    if (e.key === 'Enter' && e.target.name === 'need') {
      e.preventDefault();
      again();
    }
  });
  rows.addEventListener('input', (e) => followRow(e.target.closest('.slot-row')));
  rows.addEventListener('click', (e) => {
    if (!e.target.closest('[data-remove]')) return;
    e.target.closest('.slot-row').remove();
    count();
  });
  dlg.querySelector('[data-add]').addEventListener('click', () => {
    const last = rows.lastElementChild?.querySelector('[data-date]').value;
    const date = last ? addDays(last, 1) : todayISO();
    rows.insertAdjacentHTML('beforeend', String(slotRow({ start: `${date}T18:00`, end: `${date}T19:00` })));
    rows.lastElementChild.querySelector('[data-date]').focus();
    count();
  });
}

// ---------- running late ----------

const LATE = [[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour']];
let lateBy = 30;

const dayWord = (date) => (date === todayISO() ? 'today' : date === addDays(todayISO(), 1) ? 'tomorrow' : fmtDate(date));

function moveRow(m) {
  const day = m.start.slice(0, 10);
  if (m.no_room) return html`<li><span class="late-title">${m.title}</span><span class="late-to text-warn">No free time in the next two weeks. It stays at ${fmtRange(m)}.</span></li>`;
  if (!m.changed) return html`<li class="muted"><span class="late-title">${m.title}</span><span class="late-to">Stays at ${fmtRange(m)}</span></li>`;
  return html`
    <li>
      <span class="late-title">${m.title}</span>
      <span class="late-from">${fmtRange(m.from)}</span>
      <span class="late-to">${m.other_day ? html`${dayWord(day)}, ` : ''}${fmtRange(m)}${m.after_due ? html` <span class="chip chip-danger">After it is due</span>` : ''}</span>
    </li>`;
}

/** Shows the rest of today 15, 30 or 60 minutes later, and moves it when you agree. */
export async function openRunningLate({ onSaved } = {}) {
  let late = await api.get('/api/late', { minutes: lateBy });
  if (!late.moves.length) return toast('No sessions left today, so there is nothing to move.');
  const changed = () => late.moves.filter((m) => m.changed);
  const { dlg } = openDialog({
    title: 'Running late',
    body: html`
      <div class="segmented" role="radiogroup" aria-label="How late">
        ${LATE.map(([n, label]) => html`<label><input type="radio" name="late" value="${n}" ${n === lateBy ? raw('checked') : ''} />${label}</label>`)}
      </div>
      <ul class="late-rows"></ul>`,
    submitLabel: 'Move them',
    onSubmit: async () => {
      const moves = changed().map(({ id, start, end }) => ({ id, start, end }));
      await api.post('/api/late', { moves });
      toast(`Moved ${plural(moves.length, 'session')}.`);
      await onSaved?.();
    },
  });
  const draw = () => {
    dlg.querySelector('.late-rows').innerHTML = String(html`${late.moves.map(moveRow)}`);
    const submit = dlg.querySelector('[type=submit]');
    submit.textContent = changed().length ? `Move ${plural(changed().length, 'session')}` : 'Nothing to move';
    submit.disabled = !changed().length;
  };
  draw();
  dlg.addEventListener('change', async (e) => {
    if (e.target.name !== 'late') return;
    lateBy = Number(e.target.value);
    try {
      const next = await api.get('/api/late', { minutes: lateBy });
      if (next.minutes !== lateBy) return; // a later choice won
      late = next;
      draw();
    } catch (err) {
      toastError(err);
    }
  });
}

// ---------- done, skipped, finish now ----------

/** True while a planned session is going on. */
export const isRunning = (b, now = nowISO()) => (b.kind === 'task' || b.kind === undefined) && b.status === 'planned' && b.start <= now && now < b.end;

/** After a skip: offers the next free time for that session, if it still needs one. */
export async function offerNextSlot(id, title, { onSaved } = {}) {
  const { slot } = await api.get(`/api/blocks/${id}/next-slot`);
  if (!slot) return toast('Marked skipped. That time is free again.');
  const { dlg } = openDialog({
    title: `Skipped: ${title}`,
    body: html`
      <p>Book it for the next free time?</p>
      <ul class="slot-rows">${slotRow(slot, { removable: false })}</ul>
      ${slot.after_due ? html`<p><span class="chip chip-danger">After it is due</span></p>` : ''}`,
    submitLabel: 'Book it',
    cancelLabel: 'Not now',
    onSubmit: async () => {
      const b = await api.post(`/api/blocks/${id}/again`, readRow(dlg.querySelector('.slot-row')));
      toast(`Booked for ${fmtDate(b.start.slice(0, 10))}, ${fmtRange(b)}.`);
      await onSaved?.();
    },
  });
  dlg.querySelector('.slot-rows').addEventListener('input', (e) => followRow(e.target.closest('.slot-row')));
}

const SAID = { done: 'Session marked done', planned: 'Back to planned' };

/** Records what became of a session. `redraw` shows it, and runs again if a skipped one is booked anew. */
export async function markSession({ id, status, title }, redraw) {
  await api.patch(`/api/blocks/${id}`, { status });
  if (status === 'done') cue('done');
  await redraw?.();
  if (status === 'skipped') await offerNextSlot(id, title, { onSaved: redraw });
  else toast(SAID[status]);
}

/** Ends the running session now. */
export async function finishSession(id, redraw) {
  const b = await api.post(`/api/blocks/${id}/finish`);
  cue('done');
  await redraw?.();
  toast(b.freed_minutes ? `Finished. ${duration(b.freed_minutes)} is free again.` : 'Finished.');
}
