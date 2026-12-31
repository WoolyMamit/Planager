// Small UI toolkit: safe HTML templating, formatting, dialogs, toasts.

import { cue } from './sound.js';

class Raw {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}

export const raw = (s) => new Raw(String(s));

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

function renderValue(v) {
  if (v == null || v === false || v === true) return '';
  if (Array.isArray(v)) return v.map(renderValue).join('');
  if (v instanceof Raw) return v.s;
  return esc(v);
}

/** Tagged template: interpolated values are escaped unless wrapped in raw() or html``. */
export function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += renderValue(values[i]);
  });
  return new Raw(out);
}

// ---------- formatting ----------

let currency = 'USD';
export const setCurrency = (c) => (currency = c || 'USD');

export function money(cents, { sign = false } = {}) {
  const v = (cents ?? 0) / 100;
  const f = new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 });
  const s = f.format(Math.abs(v));
  if (v < 0) return `−${s}`;
  return sign && v > 0 ? `+${s}` : s;
}

const pad = (n) => String(n).padStart(2, '0');
export const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayISO = () => isoDate(new Date());
export const nowISO = () => {
  const d = new Date();
  return `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function parseISODate(s) {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s, n) {
  const d = parseISODate(s);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

/** When the next one of a repeating task is due: n days, weeks or months on. The 31st becomes the last day of a shorter month. */
export function nextDue(due, n, unit) {
  if (unit !== 'month') return addDays(due, unit === 'week' ? n * 7 : n);
  const d = parseISODate(due);
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0);
  return isoDate(new Date(last.getFullYear(), last.getMonth(), Math.min(d.getDate(), last.getDate())));
}

export function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export const monthLabel = (month) =>
  parseISODate(`${month}-01`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

export function fmtDate(s, opts = { weekday: 'short', month: 'short', day: 'numeric' }) {
  if (!s) return '';
  return parseISODate(s).toLocaleDateString(undefined, opts);
}

export function fmtTime(dt) {
  const [h, m] = dt.slice(11, 16).split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** A repeating event's rule with its times written the way you write times. */
export const ruleText = (summary) =>
  String(summary ?? '').replace(/(\d\d:\d\d)-(\d\d:\d\d)$/, (_, s, e) => `${fmtTime(`2000-01-01T${s}`)} - ${fmtTime(`2000-01-01T${e}`)}`);

export const fmtRange = (b) => `${fmtTime(b.start)} - ${fmtTime(b.end)}`;

export function duration(mins) {
  if (mins == null) return '';
  if (mins === 0) return '0h';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/**
 * Reads what people type for a length of time: "90", "1.5h", "1h 30m",
 * "1h30", "1:30", "2 hours", "45 min". A bare number is minutes. Returns minutes, or null for
 * blank. Throws on anything it cannot read.
 */
export function parseDuration(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t);
  const short = t.match(/^(\d+)\s*(?::|h)\s*([0-5]\d)$/); // "1:30", "1h30"
  if (short) return Number(short[1]) * 60 + Number(short[2]);
  const m = t.match(/^(?:(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours))?\s*(?:(\d+)\s*(?:m|min|mins|minute|minutes))?$/);
  if (!m || (!m[1] && !m[2])) throw new Error(`Could not read "${text}" as a length of time. Try 90, 1.5h or 1h 30m.`);
  return Math.round(Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0));
}

export const fileSize = (bytes) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** "today", "tomorrow", "in 3 days", "2 days ago", else a short date */
export function relativeDay(date) {
  const diff = Math.round((parseISODate(date) - parseISODate(todayISO())) / 86400000);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  if (diff > 1 && diff < 7) return `in ${diff} days`;
  if (diff < 0) return `${-diff} days ago`;
  return fmtDate(date, { month: 'short', day: 'numeric' });
}

/** "in 3 days", "in 5 weeks", "in 4 months", "2 weeks ago" */
export function relativeDistance(date) {
  const diff = Math.round((parseISODate(date) - parseISODate(todayISO())) / 86400000);
  if (Math.abs(diff) <= 1) return relativeDay(date);
  if (Math.abs(diff) < 14) return diff > 0 ? `in ${diff} days` : `${-diff} days ago`;
  const n = Math.abs(diff) < 60 ? `${Math.round(Math.abs(diff) / 7)} weeks` : `${Math.round(Math.abs(diff) / 30)} months`;
  return diff > 0 ? `in ${n}` : `${n} ago`;
}

/** `time` is the hour it is due, when it has one. */
export function dueChip(due, status = 'open', time = null) {
  if (!due) return '';
  const diff = Math.round((parseISODate(due) - parseISODate(todayISO())) / 86400000);
  const over = diff < 0 || (time && `${due}T${time}` < nowISO());
  const cls = status !== 'open' ? '' : over ? 'chip-danger' : diff <= 2 ? 'chip-warn' : '';
  const hour = time ? `, ${fmtTime(`${due}T${time}`)}` : '';
  return html`<span class="chip ${cls}" title="Due ${fmtDate(due)}${hour}">Due ${relativeDay(due)}${hour}</span>`;
}

export const PRIORITY = { 1: 'High', 2: 'Medium', 3: 'Low', 4: 'Someday' };

export function progressBar(fraction, { tone = '' } = {}) {
  const pct = Math.round(Math.max(0, Math.min(1, fraction || 0)) * 100);
  return html`<div class="progress ${tone ? `progress-${tone}` : ''}" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>`;
}

// ---------- forms ----------

/** True when a text field under `root` holds something typed and not saved yet. */
export function hasUnsaved(root) {
  return [...root.querySelectorAll('textarea, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=search]):not([type=hidden])')]
    .some((el) => el.value !== el.defaultValue);
}

const startValue = (el) =>
  el.localName === 'select' ? ([...el.options].find((o) => o.defaultSelected) ?? el.options[0])?.value ?? '' : el.defaultValue;

/**
 * Half-typed fields in named forms under `root`, to put back after a redraw.
 * A form that was just submitted must reset itself first.
 */
export function takeDrafts(root) {
  return [...root.querySelectorAll('form[data-form] :is(textarea, select, input):not([type=checkbox]):not([type=radio]):not([type=file])')]
    .filter((el) => el.name && el.value !== startValue(el))
    .map((el) => ({ form: el.form.dataset.form, name: el.name, value: el.value, start: startValue(el) }));
}

/** Puts drafts back where the field still starts from the same saved value. */
export function putDrafts(root, drafts) {
  for (const d of drafts) {
    const el = root.querySelector(`form[data-form="${CSS.escape(d.form)}"]`)?.elements[d.name];
    if (el && !(el instanceof RadioNodeList) && startValue(el) === d.start) el.value = d.value;
  }
}

/** FormData -> plain object. Empty strings stay empty strings. */
export function formValues(form) {
  const out = {};
  for (const [k, v] of new FormData(form)) out[k] = typeof v === 'string' ? v.trim() : v;
  for (const el of form.querySelectorAll('input[type=checkbox][name]')) out[el.name] = el.checked;
  return out;
}

export const option = (value, label, selected) =>
  html`<option value="${value}" ${String(value) === String(selected ?? '') ? raw('selected') : ''}>${label}</option>`;

// ---------- toasts ----------

export function toast(message, { tone = '' } = {}) {
  let host = document.getElementById('toasts');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toasts';
    host.setAttribute('role', 'status');
    document.body.append(host);
  }
  if (tone === 'danger') cue('error');
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = message;
  host.append(el);
  // Longer messages, and problems above all, stay up long enough to read.
  const ms = Math.min(9000, Math.max(3200, 1200 + String(message).length * 55)) + (tone === 'danger' ? 2000 : 0);
  setTimeout(() => el.classList.add('out'), ms);
  setTimeout(() => el.remove(), ms + 400);
}

export const toastError = (err) => toast(err?.message ?? String(err), { tone: 'danger' });

// ---------- dialogs ----------

/**
 * Opens a modal form. `onSubmit(values, submitter)` may return a promise; if it
 * throws, the error is shown in the dialog and it stays open.
 */
export function openDialog({ title, body, submitLabel = 'Save', buttons = null, onSubmit, extraActions = '', wide = false, onOpen, cancelLabel = 'Cancel' }) {
  const dlg = document.createElement('dialog');
  dlg.className = wide === 'x' ? 'wide xwide' : wide ? 'wide' : '';
  dlg.innerHTML = String(html`
    <form method="dialog" novalidate>
      <header><h2>${title}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <div class="dialog-body">${body}</div>
      <p class="form-error" hidden></p>
      <footer>
        <div class="footer-left">${extraActions}</div>
        <button type="button" class="btn" data-close>${cancelLabel}</button>
        ${onSubmit
          ? buttons
            ? buttons.map((b) => html`<button type="submit" class="btn ${b.cls ?? ''}" value="${b.value}">${b.label}</button>`)
            : html`<button type="submit" class="btn btn-primary" value="submit">${submitLabel}</button>`
          : ''}
      </footer>
    </form>`);
  document.body.append(dlg);
  const form = dlg.querySelector('form');
  const errorEl = dlg.querySelector('.form-error');
  const close = () => dlg.close();
  dlg.addEventListener('close', () => {
    dlg.remove();
    cue('close');
  });
  // Cancel and the X close at once. Escape and a click outside are easy to do
  // by accident, so they ask first when something was typed.
  let asking = false;
  const leave = async () => {
    if (asking) return;
    if (hasUnsaved(form) || form.dataset.changed) {
      asking = true;
      const discard = await confirmDialog('Close without saving? What you typed here is lost.', { confirmLabel: 'Discard' });
      asking = false;
      if (!discard) return;
    }
    close();
  };
  dlg.addEventListener('cancel', (e) => {
    if (e.target !== dlg) return; // a file picker inside the dialog was cancelled
    e.preventDefault();
    leave();
  });
  // Selecting text and letting go outside the box also ends in a click on the
  // backdrop, so only a press that started there counts.
  let pressedOutside = false;
  dlg.addEventListener('pointerdown', (e) => (pressedOutside = e.target === dlg));
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) close();
    else if (e.target === dlg && pressedOutside) leave();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!onSubmit) return close();
    errorEl.hidden = true;
    const btns = form.querySelectorAll('button');
    btns.forEach((b) => (b.disabled = true));
    try {
      const result = await onSubmit(formValues(form), e.submitter?.value ?? 'submit', form, dlg);
      if (result !== false) close();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
      cue('error');
    } finally {
      btns.forEach((b) => (b.disabled = false));
    }
  });
  dlg.showModal();
  cue('open');
  onOpen?.(dlg, close);
  dlg.querySelector('[autofocus], input:not([type=hidden]):not([type=file]), textarea, select')?.focus();
  return { dlg, close };
}

export function confirmDialog(message, { confirmLabel = 'Delete', tone = 'danger' } = {}) {
  return new Promise((resolve) => {
    const { dlg } = openDialog({
      title: 'Are you sure?',
      body: html`<p>${message}</p>`,
      submitLabel: confirmLabel,
      onSubmit: () => resolve(true),
    });
    dlg.querySelector('[type=submit]').classList.add(tone === 'danger' ? 'btn-danger' : 'btn-primary');
    dlg.addEventListener('close', () => resolve(false));
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast('Copied to clipboard');
}

/** Delegated click handling: <button data-action="foo" data-id="3"> -> handlers.foo(el, event) */
export function onActions(root, handlers) {
  root.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || !root.contains(el)) return;
    const fn = handlers[el.dataset.action];
    if (!fn) return;
    e.preventDefault();
    try {
      await fn(el, e);
    } catch (err) {
      toastError(err);
    }
  });
}

// ---------- appearance ----------

/** Applies the theme and screen effects from settings.appearance. */
export function applyAppearance(appearance = {}) {
  const root = document.documentElement;
  root.dataset.theme = appearance.theme || 'steamship';
  root.dataset.effects = appearance.effects === false ? 'off' : 'on';
  // The desktop window paints this behind the page while it is being resized.
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue('--bg').trim();
}

// ---------- files ----------

/**
 * Makes an element accept dropped files and open a file picker on click.
 * Calls onFiles with an array of File objects.
 */
export function bindDropZone(zone, onFiles) {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.hidden = true;
  zone.append(input);
  input.addEventListener('change', () => {
    if (input.files.length) onFiles([...input.files]);
    input.value = '';
  });
  zone.addEventListener('click', (e) => {
    if (e.target === input || (e.target.closest('button, a') && e.target !== zone)) return;
    input.click();
  });
  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('dragging');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragging'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('dragging');
    const list = [...(e.dataTransfer?.files ?? [])];
    if (list.length) onFiles(list);
  });
}
