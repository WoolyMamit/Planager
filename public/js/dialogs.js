// Dialogs shared by several views: tasks, the "how long did it take" prompt,
// calendar blocks and recurring events. Finding time and running late are in
// reschedule.js, semesters and breaks in semester.js.

import { api } from './api.js';
import { planTask } from './assistant.js';
import { offerNextSlot } from './reschedule.js';
import { cue } from './sound.js';
import {
  bindDropZone, confirmDialog, duration, fileSize, fmtDate, fmtRange, html, nextDue, openDialog, option, parseDuration,
  PRIORITY, raw, ruleText, toast, toastError, todayISO,
} from './ui.js';

const blankToNull = (v) => (v === '' || v === undefined ? null : v);
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 20;
const READABLE = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|ts|py|rb|go|rs|java|c|cpp|h|sh|sql|log|ini|toml|png|jpe?g|gif|webp|pdf)$/i;

function fileRow(f, { pending = false } = {}) {
  const unreadable = !READABLE.test(f.name);
  return html`
    <li class="file ${unreadable ? 'file-unreadable' : ''}">
      <span class="file-name">${pending ? f.name : html`<a href="${api.fileUrl(f.id)}" target="_blank" rel="noopener">${f.name}</a>`}</span>
      <span class="file-meta">${fileSize(f.size)}${pending ? ' · not uploaded yet' : ''}${unreadable ? ' · Claude cannot read this type' : ''}</span>
      <button type="button" class="icon-btn" data-remove-file="${pending ? `p${f.key}` : f.id}" aria-label="Remove ${f.name}">✕</button>
    </li>`;
}

// ---------- a task that repeats ----------

const REPEAT_UNITS = { day: ['day', 'days'], week: ['week', 'weeks'], month: ['month', 'months'] };

/** Reads as a sentence: "Repeats On a schedule, Every 1 week, Next one due Jan 22". */
function repeatRow(t) {
  const on = t.repeat_every ? t.repeat_from : '';
  return html`
    <div class="grid-3" data-repeat-row>
      <label>Repeats<select name="repeat_from">${option('', 'Never', on)}${option('due', 'On a schedule', on)}${option('done', 'After I finish it', on)}</select></label>
      <label data-when="due done"><span data-word></span>
        <span class="inline-field"><input type="number" name="repeat_every" min="1" max="365" value="${t.repeat_every ?? 1}" class="narrow" />
          <select name="repeat_unit">${Object.keys(REPEAT_UNITS).map((u) => option(u, REPEAT_UNITS[u][1], t.repeat_unit ?? 'week'))}</select></span></label>
      <label data-when="due">Next one due<input type="date" name="repeat_next" value="${t.repeat_next ?? ''}" /></label>
    </div>`;
}

/**
 * Keeps "Next one due" in step with the rule. Moving the due date of a task
 * that already repeats (an extension, say) leaves the next one where it was.
 */
function bindRepeat(dlg, task) {
  const f = (name) => dlg.querySelector(`[name=${name}]`);
  const show = () => {
    const mode = f('repeat_from').value;
    dlg.querySelectorAll('[data-repeat-row] [data-when]').forEach((el) => (el.hidden = !mode || !el.dataset.when.includes(mode)));
    dlg.querySelector('[data-word]').textContent = mode === 'done' ? 'Wait' : 'Every';
    const one = Number(f('repeat_every').value) === 1;
    for (const o of f('repeat_unit').options) o.textContent = REPEAT_UNITS[o.value][one ? 0 : 1];
  };
  const count = () => {
    const [due, n] = [f('due_date').value, Number(f('repeat_every').value)];
    f('repeat_next').value = f('repeat_from').value === 'due' && due && n >= 1 && n <= 365 ? nextDue(due, n, f('repeat_unit').value) : '';
  };
  let chosen = !!task.repeat_next;
  for (const name of ['repeat_from', 'repeat_every', 'repeat_unit']) {
    f(name).addEventListener('input', () => {
      chosen = false;
      show();
      count();
    });
  }
  f('repeat_next').addEventListener('input', () => (chosen = !!f('repeat_next').value));
  f('due_date').addEventListener('change', () => {
    if (!chosen) return count();
    const [due, n] = [f('due_date').value, Number(f('repeat_every').value)];
    let next = f('repeat_next').value;
    while (due && n >= 1 && next <= due) next = nextDue(next, n, f('repeat_unit').value);
    f('repeat_next').value = next;
  });
  show();
}

function readRepeatRow(v, task) {
  if (!v.repeat_from) return task.repeat_every ? { repeat_every: null } : {};
  const n = Number(v.repeat_every);
  if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error('Repeats: enter a whole number from 1 to 365.');
  if (v.repeat_from === 'due' && !v.due_date) throw new Error('Pick a due date. A task on a schedule counts from it.');
  return { repeat_from: v.repeat_from, repeat_every: n, repeat_unit: v.repeat_unit, ...(v.repeat_from === 'due' && v.repeat_next ? { repeat_next: v.repeat_next } : {}) };
}

/**
 * New or existing task. A new task can be saved on its own, or saved and
 * handed to Claude to plan. Files picked for a new task upload after it saves.
 */
export async function openTaskDialog({ id = null, defaults = {}, onSaved } = {}) {
  const [task, projects] = await Promise.all([
    id ? api.get(`/api/tasks/${id}`) : Promise.resolve({ priority: 2, ...defaults }),
    api.get('/api/projects', { status: 'active' }),
  ]);
  // A finished project is not in the active list. Keep it as a choice for a
  // task that belongs to it, or saving the task would unlink it.
  const projectChoices = projects.map((g) => [g.id, g.title]);
  if (task.project_id && !projectChoices.some(([pid]) => pid === task.project_id)) {
    const own = task.project_title ?? (await api.get(`/api/projects/${task.project_id}`).catch(() => null))?.title;
    if (own) projectChoices.push([task.project_id, `${own} (not active)`]);
  }
  let files = task.files ?? [];
  const pending = [];
  let seq = 0;
  const open = !id || task.status === 'open';
  // Canvas says the hour something is due. Your own tasks are due by the end of the day.
  const hour = !!(task.due_time || task.canvas);

  const body = html`
    <label>Title<input name="title" required maxlength="200" value="${task.title ?? ''}" autofocus /></label>
    <label>What needs doing
      <textarea name="description" rows="5" maxlength="20000" placeholder="What does done look like? Constraints, steps you already know.">${task.description ?? ''}</textarea></label>
    <div class="field-label">Files</div>
    <div class="drop-zone" tabindex="0" role="button" aria-label="Attach files">
      <span>Drop files here, or click to attach</span>
    </div>
    <ul class="file-list"></ul>
    <div class="grid-3">
      <label><span>Due date <small>(optional)</small></span><span class="due-field"><input type="date" name="due_date" value="${task.due_date ?? ''}" />
        ${hour ? html`<input type="time" name="due_time" value="${task.due_time ?? ''}" aria-label="Due time" />` : ''}</span></label>
      <label><span>Your estimate <small>(optional)</small></span>
        <input name="estimate" value="${task.estimate_minutes ? duration(task.estimate_minutes) : ''}" placeholder="e.g. 3h or 90" inputmode="text" /></label>
      <label>Priority<select name="priority">${[1, 2, 3, 4].map((p) => option(p, PRIORITY[p], task.priority))}</select></label>
    </div>
    ${open ? repeatRow(task) : ''}
    <div class="grid-3">
      <label>Project<select name="project_id">${option('', 'None', task.project_id)}${projectChoices.map(([pid, title]) => option(pid, title, task.project_id))}</select></label>
      ${id ? html`<label>Status<select name="status">${['open', 'done', 'dropped'].map((s) => option(s, s[0].toUpperCase() + s.slice(1), task.status))}</select></label>` : ''}
      ${id ? html`<label><span>Actual time <small>(when finished)</small></span>
        <input name="actual" value="${task.actual_minutes ? duration(task.actual_minutes) : ''}" placeholder="e.g. 4h 15m" /></label>` : ''}
    </div>
    ${id && task.claude_estimate_minutes
      ? html`<p class="estimate-note"><span class="tag tag-claude">Claude's estimate ${duration(task.claude_estimate_minutes)}</span> ${task.estimate_note}</p>`
      : ''}
    ${id
      ? html`<label><span>Work plan <small>(steps, yours or Claude's)</small></span>
          <textarea name="plan" rows="${task.plan ? 8 : 3}" class="mono">${task.plan ?? ''}</textarea></label>`
      : ''}
  `;

  const buttons = open
    ? [
        // Save comes first, so Enter saves. It still shows on the right.
        { label: 'Save', value: 'save', cls: 'btn-primary order-last' },
        { label: id ? 'Save and re-plan with Claude' : 'Save and plan with Claude', value: 'plan', cls: 'btn-claude' },
      ]
    : [{ label: 'Save', value: 'save', cls: 'btn-primary' }];

  const { dlg } = openDialog({
    title: id ? 'Edit task' : 'New task',
    body,
    wide: true,
    buttons,
    extraActions: id ? html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>` : '',
    onSubmit: async (v, action) => {
      const payload = {
        title: v.title,
        description: v.description,
        due_date: blankToNull(v.due_date),
        ...(hour ? { due_time: blankToNull(v.due_time) } : {}),
        estimate_minutes: parseDuration(v.estimate),
        priority: Number(v.priority),
        project_id: blankToNull(v.project_id) && Number(v.project_id),
        ...(open ? readRepeatRow(v, task) : {}),
      };
      if (id) {
        payload.status = v.status;
        payload.plan = v.plan;
        payload.actual_minutes = parseDuration(v.actual);
      }
      if (payload.estimate_minutes !== null && payload.estimate_minutes < 5) throw new Error('An estimate under 5 minutes is not worth planning. Leave it empty instead.');
      const saved = id ? await api.patch(`/api/tasks/${id}`, payload) : await api.post('/api/tasks', payload);
      const failed = [];
      for (const f of pending) {
        try {
          await api.upload(`/api/tasks/${saved.id}/files`, f.file);
        } catch (err) {
          failed.push(`${f.name}: ${err.message}`);
        }
      }
      if (failed.length) {
        toast(`Saved, but some files did not attach. ${failed.join(' ')}`, { tone: 'danger' });
        onSaved?.(saved);
        return;
      }
      if (action === 'plan') {
        toast('Saved. Claude is planning it now.');
        planTask(saved.id);
      } else toast(saved.next_task ? `Task saved. The next one is due ${fmtDate(saved.next_task.due_date)}.` : id ? 'Task saved' : 'Task added');
      onSaved?.(saved);
    },
    onOpen: (d, close) => {
      d.querySelector('[data-delete]')?.addEventListener('click', async () => {
        if (!(await confirmDialog(`Delete "${task.title}", its sessions and its files?${task.canvas || (task.repeat_every && open) ? ' It will not come back.' : ''}`))) return;
        await api.del(`/api/tasks/${id}`);
        close();
        toast('Task deleted');
        onSaved?.(null);
      });
    },
  });

  if (open) bindRepeat(dlg, task);
  const list = dlg.querySelector('.file-list');
  const renderFiles = () => {
    list.innerHTML = String(html`${files.map((f) => fileRow(f))}${pending.map((f) => fileRow(f, { pending: true }))}`);
  };
  renderFiles();

  bindDropZone(dlg.querySelector('.drop-zone'), async (picked) => {
    for (const file of picked) {
      if (files.length + pending.length >= MAX_FILES) {
        toastError(new Error(`A task can have at most ${MAX_FILES} files.`));
        break;
      }
      if (file.size === 0) {
        toastError(new Error(`${file.name} is empty.`));
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        toastError(new Error(`${file.name} is over 25 MB.`));
        continue;
      }
      if (!id) {
        pending.push({ key: ++seq, name: file.name, size: file.size, file });
        continue;
      }
      try {
        await api.upload(`/api/tasks/${id}/files`, file);
      } catch (err) {
        toastError(new Error(`${file.name}: ${err.message}`));
      }
    }
    if (id) files = await api.get(`/api/tasks/${id}/files`);
    renderFiles();
  });

  list.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-remove-file]');
    if (!btn) return;
    const key = btn.dataset.removeFile;
    if (key.startsWith('p')) {
      pending.splice(pending.findIndex((f) => `p${f.key}` === key), 1);
    } else {
      const f = files.find((x) => String(x.id) === key);
      if (!(await confirmDialog(`Remove ${f.name} from this task? The copy Compass keeps is deleted.`, { confirmLabel: 'Remove' }))) return;
      try {
        await api.del(`/api/files/${key}`);
        files = await api.get(`/api/tasks/${id}/files`);
      } catch (err) {
        toastError(err);
      }
    }
    renderFiles();
  });
}

/**
 * Marks a task done and asks how long it really took. Claude compares these
 * times with the estimates the next time it plans. Resolves true if marked done.
 */
export function openDoneDialog(task, { onSaved } = {}) {
  return new Promise((resolve) => {
    const guess = task.actual_minutes ?? (task.done_minutes || task.effective_estimate_minutes || null);
    const hints = [
      task.estimate_minutes && `your estimate ${duration(task.estimate_minutes)}`,
      task.claude_estimate_minutes && `Claude's ${duration(task.claude_estimate_minutes)}`,
      task.done_minutes && `${duration(task.done_minutes)} in sessions marked done`,
    ].filter(Boolean);
    let done = false;
    const { dlg } = openDialog({
      title: 'Mark done',
      body: html`
        <p><strong>${task.title}</strong></p>
        <label>How long did it really take, in total?
          <input name="actual" value="${guess ? duration(guess) : ''}" placeholder="e.g. 2h 45m" autofocus /></label>
        <p class="muted small">${hints.length ? html`For reference: ${hints.join(', ')}. ` : ''}Real times show how your estimates run, so later ones fit better.</p>`,
      buttons: [
        { label: 'Done, no time', value: 'skip' },
        { label: 'Save time and mark done', value: 'save', cls: 'btn-primary' },
      ],
      onSubmit: async (v, action) => {
        const patch = { status: 'done' };
        if (action === 'save') {
          const m = parseDuration(v.actual);
          if (!m) throw new Error('Enter a time, or choose "Done, no time".');
          patch.actual_minutes = m;
        }
        const { next_task: next } = await api.patch(`/api/tasks/${task.id}`, patch);
        done = true;
        cue('done');
        toast(next ? `Done. The next one is due ${fmtDate(next.due_date)}.` : 'Done. Its future sessions were cleared.');
      },
    });
    dlg.addEventListener('close', () => {
      resolve(done);
      onSaved?.(done);
    });
  });
}

// ---------- repeating events ----------

const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEKDAY_NAMES = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };
const ORDINALS = [[1, 'first'], [2, 'second'], [3, 'third'], [4, 'fourth'], [-1, 'last']];
const LONG_DAY = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };

function dayFacts(date) {
  const d = new Date(`${date}T12:00`);
  const key = WEEKDAY_KEYS[d.getDay()];
  const n = Math.ceil(d.getDate() / 7);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() < 7;
  return { key, dayOfMonth: d.getDate(), week: n > 4 || last ? -1 : n };
}

/** The repeat options, shared by the block dialog and the recurring event dialog. */
function repeatFields(r, { allowNever }) {
  const facts = dayFacts(r.start_date);
  const freq = r.freq ?? (allowNever ? '' : 'weekly');
  const days = r.weekdays?.length ? r.weekdays : [facts.key];
  const byWeekday = r.freq === 'monthly' && !r.month_day && r.month_week;
  // Claude can set any interval up to 52. Offer the rule's own, or saving would change it.
  const intervals = [...new Set([1, 2, 3, 4, 5, 6, 8, 12, r.interval ?? 1])].sort((a, b) => a - b);
  return html`
    <div class="grid-3">
      <label>Repeats<select name="freq">
        ${allowNever ? option('', 'Never', freq) : ''}
        ${option('daily', 'Daily', freq)}${option('weekly', 'Weekly', freq)}${option('monthly', 'Monthly', freq)}
      </select></label>
      <label data-repeat>Every
        <span class="inline-field"><select name="interval">${intervals.map((n) => option(n, n, r.interval ?? 1))}</select><span class="unit"></span></span></label>
      <label data-repeat><span>Until <small>(optional)</small></span><input type="date" name="end_date" value="${r.end_date ?? ''}" /></label>
    </div>
    <fieldset class="weekday-picks" data-repeat="weekly">
      <legend>On</legend>
      ${WEEKDAY_KEYS.map((k) => html`<label class="pick"><input type="checkbox" name="wd_${k}" ${days.includes(k) ? raw('checked') : ''} />${WEEKDAY_NAMES[k]}</label>`)}
    </fieldset>
    <fieldset class="month-mode" data-repeat="monthly">
      <legend>On</legend>
      <label class="pick"><input type="radio" name="month_mode" value="day" ${byWeekday ? '' : raw('checked')} />
        day <input type="number" name="month_day" min="1" max="31" value="${r.month_day ?? facts.dayOfMonth}" class="narrow" aria-label="Day of month" /></label>
      <label class="pick"><input type="radio" name="month_mode" value="weekday" ${byWeekday ? raw('checked') : ''} />
        the <select name="month_week" aria-label="Which week">${ORDINALS.map(([v, l]) => option(v, l, r.month_week ?? facts.week))}</select>
        <select name="month_weekday" aria-label="Weekday">${WEEKDAY_KEYS.map((k) => option(k, LONG_DAY[k], r.month_weekday ?? facts.key))}</select></label>
      <p class="muted small">Day 29, 30 or 31 falls on the last day in shorter months.</p>
    </fieldset>
    <label class="check" data-repeat><input type="checkbox" name="pauses" ${r.pauses ? raw('checked') : ''} /> Stops during breaks <small class="muted">(for classes)</small></label>`;
}

const UNITS = { daily: ['day', 'days'], weekly: ['week', 'weeks'], monthly: ['month', 'months'] };

function syncRepeat(dlg) {
  const freq = dlg.querySelector('[name=freq]').value;
  const n = Number(dlg.querySelector('[name=interval]').value);
  const unit = dlg.querySelector('.unit');
  if (unit && UNITS[freq]) unit.textContent = UNITS[freq][n === 1 ? 0 : 1];
  dlg.querySelectorAll('[data-repeat]').forEach((el) => {
    const want = el.dataset.repeat;
    el.hidden = !freq || (want && want !== freq);
  });
}

function readRepeat(v) {
  const rule = { freq: v.freq, interval: Number(v.interval || 1), end_date: blankToNull(v.end_date), pauses: !!v.pauses };
  if (v.freq === 'weekly') {
    rule.weekdays = WEEKDAY_KEYS.filter((k) => v[`wd_${k}`]);
    if (!rule.weekdays.length) throw new Error('Pick at least one weekday.');
  }
  if (v.freq === 'monthly') {
    if (v.month_mode === 'weekday') Object.assign(rule, { month_day: null, month_week: Number(v.month_week), month_weekday: v.month_weekday });
    else Object.assign(rule, { month_day: Number(v.month_day), month_week: null, month_weekday: null });
  }
  return rule;
}

/** Create or edit a repeating event (blocked-out time that Claude plans around). */
export function openRecurringDialog({ rule = null, date, start = '09:00', end = '10:00', onSaved } = {}) {
  const r = rule ?? { title: '', freq: 'weekly', interval: 1, start_time: start, end_time: end, start_date: date, notes: '' };
  const { dlg } = openDialog({
    title: rule ? 'Edit repeating event' : 'New repeating event',
    wide: true,
    body: html`
      <label>Title<input name="title" required maxlength="200" value="${r.title}" placeholder="e.g. Work, Gym, Class" autofocus /></label>
      <div class="grid-3">
        <label>Starts<input type="time" name="start_time" required value="${r.start_time}" /></label>
        <label>Ends<input type="time" name="end_time" required value="${r.end_time}" /></label>
        <label>First day<input type="date" name="start_date" required value="${r.start_date}" /></label>
      </div>
      ${repeatFields(r, { allowNever: false })}
      <label>Notes<textarea name="notes" rows="2">${r.notes ?? ''}</textarea></label>
      ${rule?.skip_dates?.length ? html`<p class="muted small">Skipped: ${rule.skip_dates.map((d) => fmtDate(d)).join(', ')}</p>` : ''}
      <p class="muted small">Claude never schedules over this time. An end before the start means the next morning.</p>`,
    extraActions: rule ? html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete series</button>` : '',
    onSubmit: async (v) => {
      if (v.start_time === v.end_time) throw new Error('The end time is the same as the start.');
      const payload = { title: v.title, start_time: v.start_time, end_time: v.end_time, start_date: v.start_date, notes: v.notes, ...readRepeat(v) };
      if (rule) await api.patch(`/api/recurring/${rule.id}`, payload);
      else await api.post('/api/recurring', payload);
      toast(rule ? 'Repeating event saved' : 'Repeating event added');
      onSaved?.();
    },
    onOpen: (d, close) => {
      d.querySelectorAll('[name=freq], [name=interval]').forEach((el) => el.addEventListener('change', () => syncRepeat(d)));
      d.querySelector('[data-delete]')?.addEventListener('click', async () => {
        if (!(await confirmDialog(`Delete every occurrence of "${rule.title}"?`))) return;
        await api.del(`/api/recurring/${rule.id}`);
        close();
        toast('Deleted');
        onSaved?.();
      });
    },
  });
  syncRepeat(dlg);
}

/**
 * Task hours for one weekday: when Claude may book work sessions. Can copy the
 * same hours to other days. `order` lists the weekday keys in display order.
 */
export function openHoursDialog({ day, availability, order = WEEKDAY_KEYS, onSaved }) {
  let ranges = (availability[day] ?? []).map(([s, e]) => [s, e]);
  const { dlg } = openDialog({
    title: `Task hours on ${LONG_DAY[day]}`,
    body: html`
      <div class="hours-rows"></div>
      <button type="button" class="btn btn-small" data-add-range>+ Add hours</button>
      <fieldset class="weekday-picks">
        <legend>Use the same hours on</legend>
        ${order.filter((k) => k !== day).map((k) => html`<label class="pick"><input type="checkbox" name="copy_${k}" />${WEEKDAY_NAMES[k]}</label>`)}
      </fieldset>`,
    onSubmit: async (v) => {
      read();
      if (ranges.some(([s, e]) => !s || !e)) throw new Error('Fill in both times, or remove the empty row.');
      if (ranges.some(([s, e]) => e <= s)) throw new Error('Each end time must be after its start. Hours that run past midnight are not supported.');
      const sorted = [...ranges].sort((a, b) => a[0].localeCompare(b[0]));
      if (sorted.some((r, i) => i && r[0] < sorted[i - 1][1])) throw new Error('Two of these overlap. Merge them into one.');
      const next = structuredClone(availability);
      for (const k of [day, ...order.filter((k) => v[`copy_${k}`])]) next[k] = sorted.map((r) => [...r]);
      await api.patch('/api/settings', { availability: next });
      toast('Task hours saved');
      await onSaved?.();
    },
  });
  const rows = dlg.querySelector('.hours-rows');
  // Keep what was typed before rows are added or removed.
  const read = () => {
    ranges = [...rows.querySelectorAll('.hours-row')].map((r) => [r.querySelector('[data-s]').value, r.querySelector('[data-e]').value]);
  };
  const draw = () => {
    rows.innerHTML = String(ranges.length
      ? html`${ranges.map(([s, e], i) => html`
          <div class="hours-row">
            <input type="time" data-s value="${s}" aria-label="Start" /><span>to</span><input type="time" data-e value="${e}" aria-label="End" />
            <button type="button" class="btn btn-small btn-ghost" data-remove-range="${i}">Remove</button>
          </div>`)}`
      : html`<p class="empty">No task hours. Claude will not book anything on ${LONG_DAY[day]}s.</p>`);
  };
  dlg.querySelector('[data-add-range]').addEventListener('click', () => {
    read();
    const last = ranges.at(-1)?.[1];
    ranges.push(last && last < '23:00' ? [last, `${String(Math.min(23, Number(last.slice(0, 2)) + 2)).padStart(2, '0')}:${last.slice(3)}`] : ['18:00', '21:00']);
    draw();
    rows.querySelector('.hours-row:last-child [data-s]')?.focus();
  });
  rows.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-range]');
    if (!btn) return;
    read();
    ranges.splice(Number(btn.dataset.removeRange), 1);
    draw();
  });
  draw();
}

/** Click on one occurrence of a repeating event: skip that day, or edit the series. */
export async function openOccurrenceDialog(occ, { onSaved } = {}) {
  const rule = await api.get(`/api/recurring/${occ.recurring_id}`);
  openDialog({
    title: occ.title,
    body: html`
      <p>${fmtDate(occ.date, { weekday: 'long', month: 'long', day: 'numeric' })} · ${fmtRange(occ)}</p>
      <p class="muted">${ruleText(occ.summary)}</p>
      ${occ.notes ? html`<p>${occ.notes}</p>` : ''}`,
    buttons: [
      { label: 'Skip this day', value: 'skip' },
      { label: 'Edit series', value: 'edit', cls: 'btn-primary' },
    ],
    cancelLabel: 'Close',
    onSubmit: async (v, action) => {
      if (action === 'skip') {
        await api.post(`/api/recurring/${occ.recurring_id}/skip`, { date: occ.date });
        toast(`Skipped ${occ.title} on ${fmtDate(occ.date)}. That time is free now.`);
        onSaved?.();
      } else if (rule) {
        setTimeout(() => openRecurringDialog({ rule, onSaved }), 0);
      }
    },
  });
}

// ---------- calendar blocks ----------

const nextDay = (date) => {
  const d = new Date(`${date}T12:00`);
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 18:00 to 19:00, or the next half hour if that has already passed today. */
function usualTime(date) {
  const now = new Date();
  const next = Math.ceil((now.getHours() * 60 + now.getMinutes()) / 30) * 30;
  const from = date === todayISO() ? Math.min(23 * 60, Math.max(18 * 60, next)) : 18 * 60;
  const at = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return [at(from), at(Math.min(from + 60, 23 * 60 + 59))];
}

export async function openBlockDialog({ block = null, date, start = usualTime(date)[0], end = usualTime(date)[1], kind = 'event', taskId = null, onSaved } = {}) {
  const tasks = (await api.get('/api/tasks', { status: 'open' })).map((t) => [t.id, t.title]);
  // The session's own task stays a choice after it is finished.
  if (block?.task_id && !tasks.some(([id]) => id === block.task_id)) tasks.unshift([block.task_id, block.task_title]);
  const b = block ?? { kind, task_id: taskId, start: `${date}T${start}`, end: `${date}T${end}`, title: '', notes: '' };
  const body = html`
    ${block
      ? ''
      : html`<div class="segmented" role="radiogroup">
          <label><input type="radio" name="kind" value="event" ${b.kind === 'event' ? raw('checked') : ''} />Event</label>
          <label><input type="radio" name="kind" value="task" ${b.kind === 'task' ? raw('checked') : ''} />Work session</label>
        </div>`}
    <label data-for="task">Task<select name="task_id">${option('', 'Pick a task', b.task_id)}${tasks.map(([id, title]) => option(id, title, b.task_id))}</select></label>
    <label>Title <small data-for="task">(optional for a work session)</small><input name="title" maxlength="200" value="${b.title}" /></label>
    <div class="grid-3">
      <label>Date<input type="date" name="date" required value="${b.start.slice(0, 10)}" /></label>
      <label>Start<input type="time" name="start" required value="${b.start.slice(11, 16)}" /></label>
      <label>End<input type="time" name="end" required value="${b.end.slice(11, 16)}" /></label>
    </div>
    ${block ? '' : html`<div data-for="event">${repeatFields({ start_date: b.start.slice(0, 10) }, { allowNever: true })}</div>`}
    ${block
      ? html`<div class="grid-2">
          <label>Status<select name="status">${['planned', 'done', 'skipped'].map((s) => option(s, s[0].toUpperCase() + s.slice(1), b.status))}</select></label>
          ${b.kind === 'task'
            ? html`<label class="check"><input type="checkbox" name="pinned" ${b.pinned ? raw('checked') : ''} /> Pinned <small>(Claude will not move or remove it)</small></label>`
            : ''}
        </div>`
      : ''}
    <label>Notes<textarea name="notes" rows="3">${b.notes}</textarea></label>
    ${block?.source === 'claude' ? html`<p class="muted small">Scheduled by Claude${b.pinned ? ', then adjusted by you' : ''}.</p>` : ''}
  `;
  const { dlg } = openDialog({
    title: block ? (b.kind === 'event' ? 'Edit event' : 'Edit work session') : 'Add to calendar',
    body,
    wide: !block,
    extraActions: block ? html`<button type="button" class="btn btn-ghost-danger" data-delete>Delete</button>` : '',
    onSubmit: async (v) => {
      const k = block ? block.kind : v.kind;
      if (!block && k === 'event' && v.freq) {
        if (v.end === v.start) throw new Error('The end time is the same as the start.');
        await api.post('/api/recurring', {
          title: v.title, start_time: v.start, end_time: v.end, start_date: v.date, notes: v.notes, ...readRepeat(v),
        });
        toast('Repeating event added');
        onSaved?.();
        return;
      }
      if (k === 'event' && !v.title) throw new Error('Give the event a title.');
      if (k === 'task' && !v.task_id) throw new Error('Pick the task this session is for.');
      // Equal times would mean a full day. Nobody types that on purpose.
      if (v.start === v.end && !(block && b.start.slice(11, 16) === b.end.slice(11, 16))) throw new Error('The end time is the same as the start.');
      // An end time before the start means it runs past midnight.
      const endAt = v.end <= v.start ? `${nextDay(v.date)}T${v.end}` : `${v.date}T${v.end}`;
      const payload = { title: v.title, start: `${v.date}T${v.start}`, end: endAt, notes: v.notes };
      if (block) {
        payload.status = v.status;
        if (b.kind === 'task') Object.assign(payload, { pinned: !!v.pinned, task_id: Number(v.task_id) });
        if (!payload.title) delete payload.title;
        await api.patch(`/api/blocks/${block.id}`, payload);
      } else {
        await api.post('/api/blocks', { ...payload, kind: k, task_id: k === 'task' ? Number(v.task_id) : null });
      }
      if (block && b.kind === 'task' && v.status === 'skipped' && b.status !== 'skipped') {
        // Once this dialog is out of the way.
        setTimeout(() => offerNextSlot(block.id, block.task_title || block.title, { onSaved }).catch(toastError), 0);
      } else toast(block ? 'Saved' : 'Added to calendar');
      onSaved?.();
    },
    onOpen: (d, close) => {
      d.querySelector('[data-delete]')?.addEventListener('click', async () => {
        if (!(await confirmDialog(`Delete "${block.task_title || block.title}" on ${fmtDate(block.start.slice(0, 10))}?`))) return;
        await api.del(`/api/blocks/${block.id}`);
        close();
        toast('Removed');
        onSaved?.();
      });
    },
  });
  const sync = () => {
    const k = block ? block.kind : dlg.querySelector('[name=kind]:checked').value;
    dlg.querySelectorAll('[data-for=task]').forEach((el) => (el.hidden = k !== 'task'));
    dlg.querySelectorAll('[data-for=event]').forEach((el) => (el.hidden = k !== 'event'));
    if (!block) syncRepeat(dlg);
  };
  dlg.querySelectorAll('[name=kind]').forEach((r) => r.addEventListener('change', sync));
  dlg.querySelectorAll('[name=freq], [name=interval]').forEach((el) => el.addEventListener('change', sync));
  sync();
}
