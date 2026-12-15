import { api } from '../api.js';
import { copyText, html, onActions, option, toast } from '../ui.js';

const DAYS = [
  ['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'],
  ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday'],
];

let draft = null; // availability being edited, so add/remove doesn't need a save each time

const totalHours = (av) =>
  Object.values(av).flat().reduce((sum, [s, e]) => {
    const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    return sum + (m(e) - m(s));
  }, 0) / 60;

export async function render(root, { rerender, reloadSettings }) {
  const [settings, claude] = await Promise.all([api.get('/api/settings'), api.get('/api/claude-setup')]);
  draft ??= structuredClone(settings.availability);
  const p = settings.planning;
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings.availability);

  root.innerHTML = String(html`
    <header class="page-head"><h1>Settings</h1></header>

    <section class="card">
      <header class="card-head">
        <div>
          <h2>When can work be scheduled?</h2>
          <p class="muted small">Claude only schedules sessions inside these windows (unless you explicitly ask otherwise). Leave out work hours, commutes, and anything you never want planned over. ${totalHours(draft).toFixed(1)} hours per week.</p>
        </div>
      </header>
      <div class="avail">
        ${DAYS.map(([key, label]) => html`
          <div class="avail-row">
            <div class="avail-day">${label}</div>
            <div class="avail-ranges">
              ${(draft[key] ?? []).length
                ? draft[key].map(([s, e], i) => html`<span class="chip chip-session">${s}–${e}<button class="chip-x" data-action="remove-range" data-day="${key}" data-i="${i}" aria-label="Remove">✕</button></span>`)
                : html`<span class="muted small">Not available</span>`}
            </div>
            <form class="avail-add" data-form="range" data-day="${key}">
              <input type="time" name="start" required aria-label="${label} start" />
              <span>–</span>
              <input type="time" name="end" required aria-label="${label} end" />
              <button class="btn btn-small" type="submit">Add</button>
            </form>
          </div>`)}
      </div>
      <div class="row gap-s end">
        ${dirty ? html`<span class="muted small">Unsaved changes</span><button class="btn" data-action="reset-avail">Discard</button>` : ''}
        <button class="btn btn-primary" data-action="save-avail" ${dirty ? '' : 'disabled'}>Save availability</button>
      </div>
    </section>

    <form class="card" data-form="planning">
      <header class="card-head"><h2>How Claude should plan</h2></header>
      <div class="grid-4">
        <label>Longest session <small>(min)</small><input type="number" name="max_session_minutes" min="10" max="600" value="${p.max_session_minutes}" /></label>
        <label>Shortest session <small>(min)</small><input type="number" name="min_session_minutes" min="5" max="600" value="${p.min_session_minutes}" /></label>
        <label>Break between blocks <small>(min)</small><input type="number" name="buffer_minutes" min="0" max="120" value="${p.buffer_minutes}" /></label>
        <label>Max planned per day <small>(min)</small><input type="number" name="max_planned_minutes_per_day" min="15" max="1440" value="${p.max_planned_minutes_per_day}" /></label>
      </div>
      <label>Preferences for Claude <small>(plain English, included every time Claude plans)</small>
        <textarea name="preferences" rows="4" placeholder="e.g. I focus best on weekend mornings. Put admin tasks on weeknights. Never schedule more than one deep-work session on a weeknight.">${p.preferences}</textarea></label>
      <div class="row gap-s end"><button class="btn btn-primary" type="submit">Save planning preferences</button></div>
    </form>

    <form class="card" data-form="general">
      <header class="card-head"><h2>General</h2></header>
      <div class="grid-3">
        <label>Week starts on<select name="week_start">${option('sun', 'Sunday', settings.week_start)}${option('mon', 'Monday', settings.week_start)}</select></label>
        <label>Currency<input name="currency" maxlength="3" value="${settings.currency}" pattern="[A-Za-z]{3}" /></label>
      </div>
      <div class="row gap-s end"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>

    <section class="card" id="claude">
      <header class="card-head">
        <div>
          <h2>Connect Claude Desktop</h2>
          <p class="muted small">Claude Desktop runs Planager's MCP server in the background and uses it to read your tasks and free time and write sessions back. The conversation happens in Claude Desktop, and this app shows the results.</p>
        </div>
        <span class="badge ${claude.installed ? 'badge-ok' : 'badge-warn'}">${claude.installed ? 'Configured' : 'Not configured'}</span>
      </header>
      ${claude.error ? html`<p class="text-danger small">${claude.error}</p>` : ''}
      <ol class="steps">
        <li>In a terminal in the Planager folder, run <code>npm run setup-claude</code>. It adds Planager to <code>${claude.config_path}</code> and backs up the old file.</li>
        <li>Fully quit Claude Desktop (from the menu bar or tray, not just the window) and open it again.</li>
        <li>In a new chat, click <strong>+</strong> → <strong>Planager</strong> → <strong>plan_my_tasks</strong>, or just ask: “Use Planager to plan my week.” Claude asks permission the first time it uses each tool.</li>
      </ol>
      <details>
        <summary>Prefer to edit the config by hand?</summary>
        <p class="muted small">Merge this into <code>${claude.config_path}</code>:</p>
        <pre class="code">${claude.snippet}</pre>
        <button class="btn btn-small" data-action="copy-snippet">Copy</button>
      </details>
      <details>
        <summary>Things to ask Claude</summary>
        <ul class="examples">
          <li>“Plan my unscheduled tasks for the next 10 days. The tax return is the priority.”</li>
          <li>“I missed yesterday's sessions. Mark them skipped and reschedule.”</li>
          <li>“Break ‘Launch portfolio site’ into subtasks with estimates and link them to my portfolio goal.”</li>
          <li>“I spent $64 on groceries and $18 on lunch today.”</li>
          <li>“Run my weekly review.”</li>
        </ul>
      </details>
    </section>`);

  root.querySelectorAll('[data-form=range]').forEach((form) =>
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const s = f.get('start');
      const en = f.get('end');
      if (en <= s) return toast('End must be after start', { tone: 'danger' });
      const day = form.dataset.day;
      draft[day] = [...(draft[day] ?? []), [s, en]].sort((a, b) => a[0].localeCompare(b[0]));
      rerender();
    }),
  );

  root.querySelector('[data-form=planning]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const planning = Object.fromEntries([...f].map(([k, v]) => [k, k === 'preferences' ? v : Number(v)]));
    try {
      await api.patch('/api/settings', { planning });
      toast('Planning preferences saved');
      rerender();
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  });

  root.querySelector('[data-form=general]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api.patch('/api/settings', { week_start: f.get('week_start'), currency: String(f.get('currency')).toUpperCase() });
      await reloadSettings();
      toast('Saved');
      rerender();
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  });

  onActions(root, {
    'remove-range': (el) => {
      draft[el.dataset.day].splice(Number(el.dataset.i), 1);
      rerender();
    },
    'reset-avail': () => {
      draft = null;
      rerender();
    },
    'save-avail': async () => {
      await api.patch('/api/settings', { availability: draft });
      draft = null;
      toast('Availability saved');
      rerender();
    },
    'copy-snippet': () => copyText(claude.snippet),
  });
}

export function leave() {
  draft = null;
}
