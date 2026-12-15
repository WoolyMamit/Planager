// Small UI toolkit: safe HTML templating, formatting, dialogs, toasts.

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

export const fmtRange = (b) => `${fmtTime(b.start)}–${fmtTime(b.end)}`;

export function duration(mins) {
  if (mins == null) return '';
  if (mins === 0) return '0h';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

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

export function dueChip(due, status = 'open') {
  if (!due) return '';
  const diff = Math.round((parseISODate(due) - parseISODate(todayISO())) / 86400000);
  const cls = status !== 'open' ? '' : diff < 0 ? 'chip-danger' : diff <= 2 ? 'chip-warn' : '';
  return html`<span class="chip ${cls}" title="Due ${fmtDate(due)}">Due ${relativeDay(due)}</span>`;
}

export const PRIORITY = { 1: 'High', 2: 'Medium', 3: 'Low', 4: 'Someday' };

export function progressBar(fraction, { tone = '' } = {}) {
  const pct = Math.round(Math.max(0, Math.min(1, fraction || 0)) * 100);
  return html`<div class="progress ${tone ? `progress-${tone}` : ''}" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>`;
}

// ---------- forms ----------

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
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = message;
  host.append(el);
  setTimeout(() => el.classList.add('out'), 3200);
  setTimeout(() => el.remove(), 3600);
}

export const toastError = (err) => toast(err?.message ?? String(err), { tone: 'danger' });

// ---------- dialogs ----------

/**
 * Opens a modal form. `onSubmit(values, submitter)` may return a promise; if it
 * throws, the error is shown in the dialog and it stays open.
 */
export function openDialog({ title, body, submitLabel = 'Save', onSubmit, extraActions = '', wide = false, onOpen }) {
  const dlg = document.createElement('dialog');
  dlg.className = wide ? 'wide' : '';
  dlg.innerHTML = String(html`
    <form method="dialog" novalidate>
      <header><h2>${title}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <div class="dialog-body">${body}</div>
      <p class="form-error" hidden></p>
      <footer>
        <div class="footer-left">${extraActions}</div>
        <button type="button" class="btn" data-close>Cancel</button>
        ${onSubmit ? html`<button type="submit" class="btn btn-primary" value="submit">${submitLabel}</button>` : ''}
      </footer>
    </form>`);
  document.body.append(dlg);
  const form = dlg.querySelector('form');
  const errorEl = dlg.querySelector('.form-error');
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('[data-close]')) close();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!onSubmit) return close();
    errorEl.hidden = true;
    const btns = form.querySelectorAll('button');
    btns.forEach((b) => (b.disabled = true));
    try {
      const result = await onSubmit(formValues(form), e.submitter, form);
      if (result !== false) close();
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.hidden = false;
    } finally {
      btns.forEach((b) => (b.disabled = false));
    }
  });
  dlg.showModal();
  onOpen?.(dlg, close);
  dlg.querySelector('input:not([type=hidden]), textarea, select')?.focus();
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
