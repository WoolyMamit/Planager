import { api } from '../api.js';
import { openAssistant } from '../assistant.js';
import { openRecurringDialog } from '../dialogs.js';
import { applyAppearance, copyText, html, onActions, option, raw, todayISO, toast } from '../ui.js';

const THEMES = [
  ['verdigris', 'Verdigris', 'Night teal, brass and lamplight. Claude in red neon.'],
  ['neon', 'Red neon', 'Oxblood dark with neon signs. Claude in gold.'],
  ['parchment', 'Parchment', 'Light paper and ink, easiest to read in daylight'],
];

const DAYS = [
  ['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'],
  ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday'],
];

let draft = null; // availability being edited, so add/remove doesn't need a save each time

const MODELS = [['', 'Claude Code default'], ['sonnet', 'Sonnet'], ['opus', 'Opus'], ['haiku', 'Haiku (fastest, lightest on limits)']];
const WEB_MODES = [['budget', 'Budget estimates only'], ['always', 'Every message'], ['off', 'Never']];

const AUTH_LABEL = { oauth_token: 'with your Claude account', 'claude.ai': 'with your Claude account', api_key: 'with an API key (billed per use)' };

function claudeCodeStatus(st) {
  if (!st) return html`<p class="muted small">Checking Claude Code...</p>`;
  const badge = !st.installed ? ['badge-warn', 'Not found'] : !st.logged_in ? ['badge-warn', 'Not signed in'] : ['badge-ok', 'Ready'];
  return html`
    <p><span class="badge ${badge[0]}">${badge[1]}</span></p>
    ${st.problem ? html`<p class="text-danger small">${st.problem}</p>` : ''}
    ${st.installed
      ? html`<dl class="cc-status">
          <dt>Version</dt><dd>${st.version ?? 'unknown'}</dd>
          <dt>Command</dt><dd><code>${st.path}</code></dd>
          <dt>Signed in</dt><dd>${st.logged_in ? `yes, ${AUTH_LABEL[st.auth_method] ?? st.auth_method ?? 'unknown method'}` : 'no'}</dd>
        </dl>`
      : ''}`;
}

const totalHours = (av) =>
  Object.values(av).flat().reduce((sum, [s, e]) => {
    const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    return sum + (m(e) - m(s));
  }, 0) / 60;

export async function render(root, { rerender, reloadSettings }) {
  const [settings, claude, repeats] = await Promise.all([api.get('/api/settings'), api.get('/api/claude-setup'), api.get('/api/recurring')]);
  const look = settings.appearance;
  draft ??= structuredClone(settings.availability);
  const p = settings.planning;
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings.availability);

  root.innerHTML = String(html`
    <header class="page-head"><h1>Settings</h1></header>

    <section class="card" data-section="appearance">
      <header class="card-head"><h2>Appearance</h2></header>
      <div class="theme-picks" role="radiogroup" aria-label="Theme">
        ${THEMES.map(([id, name, note]) => html`
          <label class="theme-pick theme-swatch-${id} ${look.theme === id ? 'selected' : ''}">
            <input type="radio" name="theme" value="${id}" ${look.theme === id ? raw('checked') : ''} />
            <span class="swatch" aria-hidden="true"><span></span><span></span><span></span></span>
            <span class="theme-name">${name}</span>
            <span class="muted small">${note}</span>
          </label>`)}
      </div>
      <label class="check"><input type="checkbox" name="effects" ${look.effects ? raw('checked') : ''} />
        Atmosphere <small class="muted">(film grain, vignette and neon glow. Animation stops if your system asks for reduced motion.)</small></label>
    </section>

    <section class="card">
      <header class="card-head">
        <div>
          <h2>Fixed schedule</h2>
          <p class="muted small">Repeating time that is already spoken for: work, classes, the gym, a weekly call. Claude never plans over it. Skip a single day from the week view.</p>
        </div>
        <button class="btn" data-action="add-repeat">+ Repeating event</button>
      </header>
      ${repeats.length
        ? html`<ul class="repeat-list">${repeats.map((r) => html`
            <li>
              <button class="repeat-main" data-action="edit-repeat" data-id="${r.id}">
                <span class="repeat-title">${r.title}</span>
                <span class="muted small">${r.summary}${r.end_date ? `, until ${r.end_date}` : ''}</span>
              </button>
            </li>`)}</ul>`
        : html`<p class="empty">Nothing yet. Add your work hours, classes or anything else that repeats.</p>`}
    </section>

    <section class="card">
      <header class="card-head">
        <div>
          <h2>When can work be scheduled?</h2>
          <p class="muted small">Claude only schedules work sessions inside these windows, minus your fixed schedule and anything already on the calendar. ${totalHours(draft).toFixed(1)} hours per week before those come out.</p>
        </div>
      </header>
      <div class="avail">
        ${DAYS.map(([key, label]) => html`
          <div class="avail-row">
            <div class="avail-day">${label}</div>
            <div class="avail-ranges">
              ${(draft[key] ?? []).length
                ? draft[key].map(([s, e], i) => html`<span class="chip chip-session">${s}-${e}<button class="chip-x" data-action="remove-range" data-day="${key}" data-i="${i}" aria-label="Remove">✕</button></span>`)
                : html`<span class="muted small">Not available</span>`}
            </div>
            <form class="avail-add" data-form="range" data-day="${key}">
              <input type="time" name="start" required aria-label="${label} start" />
              <span>to</span>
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
        <label><span>Longest session <small>(min)</small></span><input type="number" name="max_session_minutes" min="10" max="600" value="${p.max_session_minutes}" /></label>
        <label><span>Shortest session <small>(min)</small></span><input type="number" name="min_session_minutes" min="5" max="600" value="${p.min_session_minutes}" /></label>
        <label><span>Break between blocks <small>(min)</small></span><input type="number" name="buffer_minutes" min="0" max="120" value="${p.buffer_minutes}" /></label>
        <label><span>Max planned per day <small>(min)</small></span><input type="number" name="max_planned_minutes_per_day" min="15" max="1440" value="${p.max_planned_minutes_per_day}" /></label>
      </div>
      <label><span>Preferences for Claude <small>(plain English, included every time Claude plans)</small></span>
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

    <form class="card" data-form="assistant" id="claude-code">
      <header class="card-head">
        <div>
          <h2>Claude in Planager (Claude Code)</h2>
          <p class="muted small">The <strong>Ask Claude</strong> panel runs Claude Code in the background on this computer, signed in with your Claude subscription. Claude gets Planager's tools and can read the files you attach to tasks. It has no shell, cannot open web pages and has no access to anything else on your computer. Each message counts toward your plan's usage limits.</p>
        </div>
      </header>
      <div class="cc-status-slot">${claudeCodeStatus(null)}</div>
      <ol class="steps">
        <li>Install Claude Code if you haven't (see the Claude Code docs for the installer for your system).</li>
        <li>Open a terminal and run <code>claude auth login</code>. Pick your Claude account (Pro or Max), not the Console option, and finish signing in in the browser window it opens. Check with <code>claude auth status --text</code>.</li>
        <li>Press <strong>Check again</strong> below, then open <strong>Ask Claude</strong> in the sidebar or press <strong>C</strong>.</li>
      </ol>
      <p class="muted small">Planager removes <code>ANTHROPIC_API_KEY</code> and <code>ANTHROPIC_AUTH_TOKEN</code> from Claude Code's environment so it always uses your subscription sign-in, never an API key you set for something else.</p>
      <div class="grid-3">
        <label>Model<select name="model">${MODELS.map(([v, l]) => option(v, l, settings.assistant.model))}${
          settings.assistant.model && !MODELS.some(([v]) => v === settings.assistant.model) ? option(settings.assistant.model, settings.assistant.model, settings.assistant.model) : ''}</select></label>
        <label class="span-2"><span>Path to claude <small>(leave empty to find it automatically)</small></span>
          <input name="claude_path" value="${settings.assistant.claude_path}" placeholder="Found automatically" spellcheck="false" /></label>
        <label>Web search<select name="web_search">${WEB_MODES.map(([v, l]) => option(v, l, settings.assistant.web_search))}</select></label>
        <p class="muted small span-2 web-note">Search runs on Anthropic's servers and Claude sees only the results, so nothing is downloaded to this computer. For budget estimates Claude averages at least three sources per category and lists them in each note. Searches contain your city and the item, never your income or files. Each search uses more of your limits, and with "Budget estimates only" a follow-up you type gets no search. Claude can never open a web page itself.</p>
      </div>
      <div class="row gap-s end">
        <button class="btn" type="button" data-action="cc-recheck">Check again</button>
        <button class="btn" type="button" data-action="cc-open">Open Ask Claude</button>
        <button class="btn btn-primary" type="submit">Save</button>
      </div>
    </form>

    <section class="card" id="claude">
      <header class="card-head">
        <div>
          <h2>Connect Claude Desktop <small class="muted">(optional)</small></h2>
          <p class="muted small">You can also plan from Claude Desktop. It runs Planager's MCP server in the background to read your tasks and free time and write sessions back. The conversation happens in Claude Desktop, and this app shows the results. This is separate from the Claude Code setup above.</p>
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
          <li>“Plan the ‘Launch portfolio site’ task. The brief is attached.”</li>
          <li>“I spent $64 on groceries and $18 on lunch today.”</li>
          <li>“Estimate my monthly budget from my profile.”</li>
          <li>“Run my weekly review.”</li>
        </ul>
      </details>
    </section>`);

  const statusSlot = root.querySelector('.cc-status-slot');
  const showStatus = async (refresh = false) => {
    statusSlot.innerHTML = String(claudeCodeStatus(null));
    try {
      statusSlot.innerHTML = String(claudeCodeStatus(await api.get('/api/assistant/status', { refresh: refresh ? 1 : undefined })));
    } catch (err) {
      statusSlot.innerHTML = String(html`<p class="text-danger small">${err.message}</p>`);
    }
  };
  showStatus();

  const appearance = root.querySelector('[data-section=appearance]');
  appearance.addEventListener('change', async () => {
    const next = { theme: appearance.querySelector('[name=theme]:checked').value, effects: appearance.querySelector('[name=effects]').checked };
    applyAppearance(next);
    appearance.querySelectorAll('.theme-pick').forEach((el) => el.classList.toggle('selected', el.querySelector('input').checked));
    try {
      await api.patch('/api/settings', { appearance: next });
      await reloadSettings();
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  });

  root.querySelector('[data-form=assistant]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api.patch('/api/settings', { assistant: { model: f.get('model'), claude_path: String(f.get('claude_path')).trim(), web_search: f.get('web_search') } });
      toast('Saved');
      await rerender();
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  });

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
    'add-repeat': () => openRecurringDialog({ date: todayISO(), onSaved: rerender }),
    'edit-repeat': (el) => openRecurringDialog({ rule: repeats.find((r) => String(r.id) === el.dataset.id), onSaved: rerender }),
    'cc-recheck': () => showStatus(true),
    'cc-open': () => openAssistant(),
  });
}

export function leave() {
  draft = null;
}
