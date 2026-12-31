// Settings: how Compass looks and sounds, reminders, Canvas, your name, a few
// general options and backups first.
// Then, under Claude (optional): the Ask Claude connection, how Claude plans
// and the map of you (Claude's notes about you). Your fixed schedule and task
// hours live in Calendar, Routine.

import { api } from '../api.js';
import { openAssistant } from '../assistant.js';
import { leaveOutCourse } from '../canvas.js';
import { openBannerPicker } from '../pictures.js';
import { ERAS, seaCard, SKIES } from '../sea.js';
import { cue, tryTime, tryVolume } from '../sound.js';
import {
  applyAppearance, confirmDialog, fmtDate, fmtTime, html, onActions, openDialog, option, plural, raw, toast, toastError, todayISO,
} from '../ui.js';

const MODELS = [['', 'Claude Code default'], ['sonnet', 'Sonnet'], ['opus', 'Opus'], ['haiku', 'Haiku (fastest, lightest on limits)']];
const WEB_MODES = [['budget', 'Budget estimates only'], ['always', 'Every message'], ['off', 'Never']];

const AUTH_LABEL = {
  oauth_token: 'with your Claude account',
  'claude.ai': 'with your Claude account',
  api_key: 'with an API key (billed per use)',
  api_key_helper: 'with an API key helper (billed per use)',
  third_party: 'through a cloud account (billed there)',
};

const isReady = (st) => st && st.installed && st.logged_in && st.subscription;

function setupSteps() {
  return html`
    <ol class="steps">
      <li>Install Claude Code (see the Claude Code docs for your system).</li>
      <li>In a terminal, run <code>claude auth login</code> and pick your Claude account (Pro or Max), not the Console option. Check with <code>claude auth status --text</code>.</li>
      <li>Press <strong>Check again</strong>, then press <strong>Ask Claude</strong> at the top right, or press <strong>C</strong>.</li>
    </ol>
    <p class="muted small">Compass only starts Claude when Claude Code is signed in with your Claude subscription, so the panel uses your plan's limits and is never billed per use. It also keeps API keys and cloud account settings in your environment away from Claude Code.</p>`;
}

function claudeCodeStatus(st) {
  if (!st) return html`<p class="muted small">Checking Claude Code...</p>`;
  const badge = !st.installed
    ? ['badge-warn', 'Not found']
    : !st.logged_in
      ? ['badge-warn', 'Not signed in']
      : !st.subscription
        ? ['badge-warn', 'Not your subscription']
        : ['badge-ok', 'Ready'];
  return html`
    <p><span class="badge ${badge[0]}">${badge[1]}</span>
      ${st.installed ? html` <span class="muted small">Claude Code ${st.version ?? ''}${st.logged_in ? `, signed in ${AUTH_LABEL[st.auth_method] ?? ''}` : ''}</span>` : ''}</p>
    ${st.problem ? html`<p class="text-danger small">${st.problem}</p>` : ''}
    ${isReady(st)
      ? html`<details><summary>Setup steps and details</summary>
          <dl class="cc-status"><dt>Command</dt><dd><code>${st.path}</code></dd></dl>
          ${setupSteps()}</details>`
      : setupSteps()}`;
}

const noMd = (s) => s.replace(/\.md$/i, '');

function bannerLabel(ref) {
  if (ref.startsWith('file:')) return 'your own image';
  const sky = ref.slice(4);
  return SKIES.includes(sky) ? `the sea, always at ${sky === 'day' ? 'midday' : sky}` : 'the sea, at the time of day outside';
}
const obsidianLink = (fullPath) => `obsidian://open?path=${encodeURIComponent(fullPath)}`;
const when = (at) => `${fmtDate(at.slice(0, 10), { month: 'short', day: 'numeric' })} ${fmtTime(at)}`;

/** Lines removed and added between two versions of a note, with long unchanged stretches folded. */
function lineDiff(before, after) {
  const a = before == null ? [] : before.replace(/\n$/, '').split('\n');
  const b = after == null ? [] : after.replace(/\n$/, '').split('\n');
  const n = a.length;
  const m = b.length;
  if (n * m > 4e6) return [...a.map((l) => ['-', l]), ...b.map((l) => ['+', l])];
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) out.push([' ', a[i++], j++]);
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['-', a[i++]]);
    else out.push(['+', b[j++]]);
  }
  while (i < n) out.push(['-', a[i++]]);
  while (j < m) out.push(['+', b[j++]]);
  // Fold runs of more than 6 unchanged lines down to 2 on each side.
  const folded = [];
  for (let k = 0; k < out.length; ) {
    if (out[k][0] !== ' ') {
      folded.push(out[k++]);
      continue;
    }
    let end = k;
    while (end < out.length && out[end][0] === ' ') end++;
    const run = out.slice(k, end);
    if (run.length > 6) folded.push(...run.slice(0, 2), ['…', `${run.length - 4} unchanged lines`], ...run.slice(-2));
    else folded.push(...run);
    k = end;
  }
  return folded;
}

function showChange(c) {
  const lines = lineDiff(c.before, c.after);
  const cls = { '+': 'd-add', '-': 'd-del', ' ': 'd-same', '…': 'd-fold' };
  openDialog({
    title: noMd(c.label),
    wide: true,
    cancelLabel: 'Close',
    body: html`
      <p class="muted small">${when(c.at)}. ${c.reason}</p>
      <p class="small">${c.before == null ? 'A new note.' : c.after == null ? 'The whole note was deleted.' : html`<span class="d-legend d-del">Removed</span> <span class="d-legend d-add">Added</span>`}</p>
      <pre class="code map-diff">${lines.map(([k, t]) => html`<span class="${cls[k]}">${k === '…' ? t : `${k} ${t}`}</span>`)}</pre>`,
  });
}

// ---------- reminders and backups ----------

function remindersCard(r, desk) {
  return html`
    <section class="card" data-section="reminders">
      <header class="card-head"><h2>Reminders</h2>
        ${desk.reminders ? html`<button class="btn btn-small" type="button" data-action="example">Show me one</button>` : ''}</header>
      <fieldset class="plain-set" ${desk.reminders ? '' : raw('disabled')}>
        <label class="check"><input type="checkbox" name="start" ${r.start ? raw('checked') : ''} /> 10 minutes before a class, an event or a work session</label>
        <label class="check"><input type="checkbox" name="due" ${r.due ? raw('checked') : ''} /> The evening before something is due</label>
        <label class="check"><input type="checkbox" name="bills" ${r.bills ? raw('checked') : ''} /> The day a bill is due</label>
      </fieldset>
      ${desk.reminders
        ? html`<p class="muted small">Compass stays by the clock when you close its window, so it can remind you. Right-click its icon there to quit.</p>`
        : html`<p class="muted small">${desk.test ? 'The test planner gives no reminders.' : desk.desktop ? 'This computer has nothing that shows notifications.' : 'Reminders come from the desktop app (npm start).'}</p>`}
      ${desk.can_open_at_login ? html`<label class="check"><input type="checkbox" name="login" ${desk.opens_at_login ? raw('checked') : ''} /> Start with this computer, as an icon by the clock</label>` : ''}
    </section>`;
}

// ---------- Canvas ----------

function courseRow(c, projects) {
  const places = projects.some((p) => p.id === c.project_id) || !c.project_id ? projects : [...projects, { id: c.project_id, title: c.project_title }];
  return html`
    <li>
      <span><strong>${c.code}</strong> <span class="muted small">${c.use ? plural(c.open_tasks, 'open due date') : 'Left out'}</span></span>
      <select data-course="${c.id}" aria-label="Project for ${c.code}">
        ${option('', 'No project', c.use ? c.project_id : 'out')}
        ${places.map((p) => option(p.id, p.title, c.use ? c.project_id : 'out'))}
        ${option('new', `New project: ${c.code}`, '-')}
        ${option('out', 'Leave out', c.use ? '-' : 'out')}
      </select>
    </li>`;
}

function canvasCard(c, projects) {
  if (!c.connected) {
    return html`
      <section class="card" data-section="canvas">
        <header class="card-head"><h2>Canvas</h2></header>
        <p>Puts the due dates your teachers post into Tasks, and keeps them up to date.</p>
        <ol class="steps">
          <li>In Canvas, open <strong>Calendar</strong>.</li>
          <li>Press <strong>Calendar Feed</strong>, in the column on the right.</li>
          <li>Copy the address it shows and paste it here.</li>
        </ol>
        <form class="map-folder" data-form="canvas">
          <label><span>Calendar Feed address <small>(private, like a password)</small></span>
            <input name="address" placeholder="https://yourschool.instructure.com/feeds/calendars/user_....ics" autocomplete="off" spellcheck="false" /></label>
          <button class="btn btn-primary" type="submit">Connect</button>
        </form>
      </section>`;
  }
  return html`
    <section class="card" data-section="canvas">
      <header class="card-head"><h2>Canvas</h2>
        <button class="btn btn-small" type="button" data-action="canvas-check">Check now</button></header>
      <p><span class="badge ${c.error ? 'badge-warn' : 'badge-ok'}">${c.error ? 'Not answering' : 'Connected'}</span>
        <span class="muted small">${c.host}${c.checked_at ? `, last read ${backupWhen(c.checked_at)}` : ''}</span></p>
      ${c.error ? html`<p class="text-danger small">${c.error}</p>` : ''}
      ${c.courses.length
        ? html`<ul class="canvas-courses">${c.courses.map((x) => courseRow(x, projects))}</ul>`
        : html`<p class="empty">Nothing in Canvas is still due. A course shows up here once it has started and something is posted. Compass looks every two hours.</p>`}
      <p class="muted small">Canvas does not say what you handed in, so tick tasks off here. Things a teacher only puts on the calendar, without a due date, do not come in.</p>
      <div class="row gap-s end"><button class="btn btn-small btn-ghost-danger" type="button" data-action="canvas-off">Disconnect</button></div>
    </section>`;
}

const REASONS = { daily: 'Daily', manual: 'You made this one', 'before-update': 'Before an update', 'before-restore': 'Before a restore' };
const SHOWN = 5;
let allBackups = false;

function backupDay(at) {
  const day = at.slice(0, 10);
  const word = day === todayISO() ? 'Today' : fmtDate(day, { weekday: 'short', month: 'short', day: 'numeric', year: day.slice(0, 4) === todayISO().slice(0, 4) ? undefined : 'numeric' });
  return `${word}, ${fmtTime(at)}`;
}

/** "today at 9:12 AM", "on Mon, Dec 28 at 9:14 PM" */
const backupWhen = (at) => (at.slice(0, 10) === todayISO() ? `today at ${fmtTime(at)}` : `on ${backupDay(at).replace(/, ([^,]*)$/, ' at $1')}`);

function backupsCard(b, desk) {
  const list = allBackups ? b.backups : b.backups.slice(0, SHOWN);
  const two = b.second;
  return html`
    <section class="card" data-section="backups">
      <header class="card-head"><h2>Backups</h2>
        <button class="btn btn-small" type="button" data-action="backup-now">Back up now</button></header>
      <form class="map-folder" data-form="backup">
        <label><span>Second copy in <small>(optional: a USB stick or a cloud folder)</small></span>
          <input name="folder" value="${two?.folder ?? ''}" placeholder="E:\\ or ~/OneDrive" spellcheck="false" /></label>
        ${desk.desktop ? html`<button class="btn" type="button" data-action="pick-folder">Choose folder</button>` : ''}
        <button class="btn btn-primary" type="submit">Save</button>
      </form>
      ${two ? html`<p class="small ${two.there ? 'muted' : 'text-warn'}">${two.there ? '' : 'That folder is not there right now. '}${two.copied_at ? `The last copy went there ${backupWhen(two.copied_at)}.` : 'No copy there yet.'}</p>` : ''}
      ${b.backups.length
        ? html`<ul class="backup-list">${list.map((x) => html`
            <li><span>${backupDay(x.at)}</span>
              <span class="muted small">${REASONS[x.reason] ?? (x.reason.startsWith('before-v') ? 'Before an update' : x.reason)}${x.place === 'here' ? '' : x.other_computer ? `, from ${x.place}` : ', in the second folder'}</span>
              <button class="btn btn-small" type="button" data-action="restore" data-name="${x.name}" data-place="${x.place}">Restore</button></li>`)}</ul>
          ${b.backups.length > SHOWN ? html`<button class="link small" type="button" data-action="all-backups">${allBackups ? 'Show fewer' : `Show all ${b.backups.length}`}</button>` : ''}`
        : html`<p class="empty">The first daily backup is made a few seconds after Compass opens.</p>`}
    </section>`;
}

function mapCard(m) {
  const set = !!m.folder;
  const ready = set && !m.error;
  return html`
    <section class="card" id="map">
      <header class="card-head">
        <h2>Map of you</h2>
        ${ready ? html`<span class="badge badge-ok">${plural(m.notes.length, 'note')}</span>` : ''}
      </header>
      ${set ? '' : html`<p class="muted small">Notes Claude keeps about how you live and work. It reads them when it plans and edits them as it learns. Pick a folder in your Obsidian vault to browse them there.</p>`}
      <form class="map-folder" data-form="map">
        <label><span>Folder <small>(leave empty to turn the map off)</small></span>
          <input name="folder" value="${m.folder}" placeholder="~/Documents/My vault/About me" spellcheck="false" /></label>
        <button class="btn btn-primary" type="submit">${set ? 'Save' : 'Use this folder'}</button>
      </form>
      ${m.error ? html`<p class="text-danger small">${m.error}</p>` : ''}
      ${ready ? html`
        <div class="row gap-s">
          <button class="btn btn-claude" type="button" data-action="map-interview">Get to know me</button>
          ${m.notes.length ? html`<button class="btn btn-claude" type="button" data-action="map-tidy">Tidy my map</button>` : ''}
        </div>
        ${m.notes.length
          ? html`<ul class="map-notes">${m.notes.map((n) => html`
              <li><a href="${obsidianLink(n.full_path)}" title="Open in Obsidian">${noMd(n.path)}</a>
                ${n.description ? html`<span class="muted small">${n.description}</span>` : ''}</li>`)}</ul>`
          : html`<div class="empty-state"><p>No notes yet</p><p class="muted">Press Get to know me and answer a few questions, or tell Claude about yourself in Ask Claude.</p></div>`}` : ''}
      ${m.changes.length ? html`
        <h3>Claude's changes</h3>
        <ul class="map-changes">${m.changes.map((c) => html`
          <li class="${c.undone ? 'is-undone' : ''}">
            <span class="map-when muted small">${when(c.at)}</span>
            <span class="map-what">${c.full_path && c.action !== 'delete' ? html`<a href="${obsidianLink(c.full_path)}">${noMd(c.label)}</a>` : noMd(c.label)}
              ${c.reason ? html`<span class="muted small">${c.reason}</span>` : ''}</span>
            <span class="map-acts">
              ${c.undone ? html`<span class="tag">Undone</span>` : ''}
              <button class="btn btn-small" type="button" data-action="map-see" data-id="${c.id}">See change</button>
              ${c.undoable ? html`<button class="btn btn-small" type="button" data-action="map-undo" data-id="${c.id}">Undo</button>` : ''}
            </span>
          </li>`)}</ul>` : ''}
    </section>`;
}

let shownPart = null; // the part of the page last jumped to, so a redraw does not jump again

export async function render(root, { params, rerender, reloadSettings }) {
  const [settings, mapInfo, desk, backups, canvas, projects] = await Promise.all([
    api.get('/api/settings'), api.get('/api/map'), api.get('/api/desktop'), api.get('/api/backups'), api.get('/api/canvas'), api.get('/api/projects', { status: 'active' }),
  ]);
  const look = settings.appearance;
  const heard = settings.sound;
  const p = settings.planning;

  root.innerHTML = String(html`
    <header class="page-head"><h1>Settings</h1></header>

    <section class="card" data-section="appearance">
      <header class="card-head"><h2>Appearance</h2></header>
      <div class="theme-picks" role="radiogroup" aria-label="Theme: an era of maritime technology">
        ${ERAS.map(({ id, name, when: era, art }) => html`
          <label class="theme-pick ${look.theme === id ? 'selected' : ''}">
            <input type="radio" name="theme" value="${id}" ${look.theme === id ? raw('checked') : ''} />
            <span class="theme-scene">${raw(seaCard(id, id === 'radar' ? 'dusk' : 'day'))}</span>
            <span class="theme-name">${name}, ${era}</span>
            <span class="theme-when">${art}</span>
          </label>`)}
      </div>
      <label class="check"><input type="checkbox" name="effects" ${look.effects ? raw('checked') : ''} /> Moving sea <small class="muted">(the ship rides the waves on Overview)</small></label>
      <div class="row gap-s wrap settings-banner">
        <span class="muted small">Overview picture: ${bannerLabel(look.banner)}</span>
        <button class="btn btn-small" type="button" data-action="banner">Change picture</button>
      </div>
    </section>

    <section class="card" data-section="sound">
      <header class="card-head"><h2>Sound</h2></header>
      <label class="check"><input type="checkbox" name="on" ${heard.on ? raw('checked') : ''} /> Sound on <small class="muted">(M, or Sound at the top)</small></label>
      <fieldset class="sound-set" ${heard.on ? '' : raw('disabled')}>
        <label class="slider"><span>Ship and sea</span>
          <input type="range" name="ambience" min="0" max="100" step="5" value="${heard.ambience}" /><output>${heard.ambience}%</output></label>
        <label class="slider"><span>Buttons and pages</span>
          <input type="range" name="effects" min="0" max="100" step="5" value="${heard.effects}" /><output>${heard.effects}%</output></label>
        <label class="check"><input type="checkbox" name="away" ${heard.away ? raw('checked') : ''} /> Keep the ship and sea playing while I use other windows</label>
        <div class="row gap-s wrap">
          <span>Listen to</span>
          <div class="segmented small" role="radiogroup" aria-label="Listen to a time of day">
          ${[['', 'Now'], ['dawn', 'Dawn'], ['day', 'Midday'], ['dusk', 'Dusk'], ['night', 'Night']].map(([sky, label]) => html`
            <label><input type="radio" name="hear" value="${sky}" ${sky === '' ? raw('checked') : ''} />${label}</label>`)}
          </div>
        </div>
      </fieldset>
    </section>

    ${remindersCard(settings.reminders, desk)}

    ${canvasCard(canvas, projects)}

    <form class="card" data-form="profile">
      <header class="card-head"><h2>You</h2></header>
      <label class="field-narrow"><span>Your name <small>(for the greeting on Overview)</small></span>
        <input name="name" maxlength="60" value="${settings.profile.name}" placeholder="First name" autocomplete="given-name" /></label>
      <div class="row gap-s end"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>

    <form class="card" data-form="general">
      <header class="card-head"><h2>General</h2></header>
      <div class="grid-3">
        <label>Week starts on<select name="week_start">${option('sun', 'Sunday', settings.week_start)}${option('mon', 'Monday', settings.week_start)}</select></label>
        <label>Currency<input name="currency" maxlength="3" value="${settings.currency}" pattern="[A-Za-z]{3}" /></label>
      </div>
      <div class="row gap-s end"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>

    ${backupsCard(backups, desk)}

    <header class="settings-group" id="claude-settings">
      <h2><span class="legend-mark"></span>Claude <small class="muted">(optional, Compass works without it)</small></h2>
    </header>

    <form class="card" data-form="assistant" id="claude-code">
      <header class="card-head">
        <div>
          <h2>Claude in Compass</h2>
          <p class="muted small">The Ask Claude panel runs Claude Code on this computer with your Claude subscription. It can use Compass and read files you attach to tasks, nothing else.</p>
        </div>
      </header>
      <div class="cc-status-slot">${claudeCodeStatus(null)}</div>
      <div class="grid-3">
        <label>Model<select name="model">${MODELS.map(([v, l]) => option(v, l, settings.assistant.model))}${
          settings.assistant.model && !MODELS.some(([v]) => v === settings.assistant.model) ? option(settings.assistant.model, settings.assistant.model, settings.assistant.model) : ''}</select></label>
        <label>Web search<select name="web_search">${WEB_MODES.map(([v, l]) => option(v, l, settings.assistant.web_search))}</select></label>
        <label><span>Path to claude <small>(empty finds it)</small></span>
          <input name="claude_path" value="${settings.assistant.claude_path}" placeholder="Found automatically" spellcheck="false" /></label>
      </div>
      <p class="muted small">Search runs on Anthropic's servers and Claude never opens a web page. Searches name your city and the item, never your income or files.</p>
      <div class="row gap-s end">
        <button class="btn" type="button" data-action="cc-recheck">Check again</button>
        <button class="btn" type="button" data-action="cc-open">Open Ask Claude</button>
        <button class="btn btn-primary" type="submit">Save</button>
      </div>
    </form>

    <form class="card" data-form="planning">
      <header class="card-head">
        <h2>How Claude plans</h2>
        <a class="btn btn-small" href="#/calendar/routine">Task hours and fixed schedule</a>
      </header>
      <div class="grid-4">
        <label><span>Longest session <small>(min)</small></span><input type="number" name="max_session_minutes" min="10" max="600" value="${p.max_session_minutes}" /></label>
        <label><span>Shortest session <small>(min)</small></span><input type="number" name="min_session_minutes" min="5" max="600" value="${p.min_session_minutes}" /></label>
        <label><span>Break between <small>(min)</small></span><input type="number" name="buffer_minutes" min="0" max="120" value="${p.buffer_minutes}" /></label>
        <label><span>Most per day <small>(min)</small></span><input type="number" name="max_planned_minutes_per_day" min="15" max="1440" value="${p.max_planned_minutes_per_day}" /></label>
      </div>
      <label><span>Preferences <small>(plain English, sent every time Claude plans)</small></span>
        <textarea name="preferences" rows="3" placeholder="e.g. I focus best on weekend mornings. Put admin tasks on weeknights.">${p.preferences}</textarea></label>
      <div class="row gap-s end"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>

    ${mapCard(mapInfo)}`);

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

  const sound = root.querySelector('[data-section=sound]');
  const soundNow = () => {
    const f = (name) => sound.querySelector(`[name=${name}]`);
    return { on: f('on').checked, ambience: Number(f('ambience').value), effects: Number(f('effects').value), away: f('away').checked };
  };
  sound.addEventListener('input', (e) => {
    if (e.target.type !== 'range') return;
    e.target.nextElementSibling.textContent = `${e.target.value}%`;
    tryVolume({ [e.target.name]: Number(e.target.value) });
  });
  sound.addEventListener('change', async (e) => {
    if (e.target.name === 'hear') return tryTime(e.target.value);
    if (e.target.name === 'effects') cue('press');
    try {
      await api.patch('/api/settings', { sound: soundNow() });
      await reloadSettings();
    } catch (err) {
      toastError(err);
    }
  });

  // #/settings/canvas opens the page at that card.
  if (params[0] && params[0] !== shownPart) {
    requestAnimationFrame(() => {
      const card = root.querySelector(`[data-section="${CSS.escape(params[0])}"]`);
      const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
      if (card) document.getElementById('main').scrollTop += card.getBoundingClientRect().top - top - 16;
    });
  }
  shownPart = params[0] ?? null;

  /** After anything you did with Canvas yourself. */
  const canvasDone = (found) => {
    window.dispatchEvent(new Event('compass:canvas'));
    if (found) {
      const parts = [found.added && plural(found.added, 'new due date'), found.changed && `${found.changed} changed`, found.gone && `${found.gone} gone`].filter(Boolean);
      toast(parts.length ? `From Canvas: ${parts.join(', ')}.` : 'Nothing new in Canvas.');
    }
    rerender();
  };
  root.querySelector('[data-form=canvas]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = e.target.querySelector('button');
    button.disabled = true;
    button.textContent = 'Asking Canvas...';
    try {
      const { found } = await api.post('/api/canvas/connect', { address: new FormData(e.target).get('address') });
      e.target.reset();
      const past = found.past ? ` ${found.past === 1 ? '1 was' : `${found.past} were`} due before today and left out.` : '';
      toast(`Connected. ${found.added ? `${plural(found.added, 'due date')} came in.` : 'Nothing in Canvas is still due. Compass keeps looking.'}${past}`);
      canvasDone();
    } catch (err) {
      toastError(err);
      button.disabled = false;
      button.textContent = 'Connect';
    }
  });
  root.querySelector('.canvas-courses')?.addEventListener('change', async (e) => {
    const { course: id } = e.target.dataset;
    const c = canvas.courses.find((x) => x.id === id);
    const to = e.target.value;
    try {
      if (to === 'out') {
        await leaveOutCourse({ id, name: c.code, count: c.open_tasks });
        return canvasDone();
      }
      const r = await api.patch(`/api/canvas/courses/${id}`, { project_id: to || null });
      // Taken back in: fetch what was left out.
      if (r.back) return canvasDone((await api.post('/api/canvas/check')).found);
      toast('Saved');
      canvasDone();
    } catch (err) {
      toastError(err);
      rerender();
    }
  });

  const reminders = root.querySelector('[data-section=reminders]');
  reminders.addEventListener('change', async (e) => {
    const { name, checked } = e.target;
    try {
      if (name === 'login') await api.post('/api/desktop/login', { on: checked });
      else await api.patch('/api/settings', { reminders: { [name]: checked } });
      await reloadSettings();
    } catch (err) {
      e.target.checked = !checked;
      toastError(err);
    }
  });

  const saveForm = (name, toPatch, message = 'Saved') =>
    root.querySelector(`[data-form=${name}]`).addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.patch('/api/settings', toPatch(new FormData(e.target)));
        await reloadSettings();
        toast(message);
        rerender();
      } catch (err) {
        toast(err.message, { tone: 'danger' });
      }
    });
  saveForm('assistant', (f) => ({ assistant: { model: f.get('model'), claude_path: String(f.get('claude_path')).trim(), web_search: f.get('web_search') } }));
  saveForm('planning', (f) => ({ planning: Object.fromEntries([...f].map(([k, v]) => [k, k === 'preferences' ? v : Number(v)])) }), 'Planning preferences saved');
  saveForm('profile', (f) => ({ profile: { name: String(f.get('name')).trim() } }), 'Name saved');
  saveForm('general', (f) => ({ week_start: f.get('week_start'), currency: String(f.get('currency')).toUpperCase() }));
  saveForm('map', (f) => ({ map: { folder: String(f.get('folder')).trim() } }), 'Map folder saved');

  /** Runs one backup and says what became of the second copy. */
  const backUp = async () => {
    const r = await api.post('/api/backups');
    if (r.missed.length) toast(`Backed up, but not these files, probably open in another program: ${r.missed.join(', ')}`, { tone: 'danger' });
    else toast(r.second ? (r.second.there ? 'Backed up here and in the second folder.' : 'Backed up here. The second folder is not there right now.') : 'Backed up.');
    rerender();
  };
  root.querySelector('[data-form=backup]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const folder = String(new FormData(e.target).get('folder')).trim();
    try {
      await api.patch('/api/settings', { backup: { folder } });
      await reloadSettings();
      if (folder) await backUp();
      else {
        toast('No second copy any more. The copies already there stay.');
        rerender();
      }
    } catch (err) {
      toastError(err);
    }
  });

  onActions(root, {
    'cc-recheck': () => showStatus(true),
    'cc-open': () => openAssistant(),
    banner: () => openBannerPicker(settings.appearance.banner, settings.appearance.theme, async () => {
      await reloadSettings();
      rerender();
    }),
    example: async () => {
      await api.post('/api/desktop/reminder');
      toast('Sent. If nothing shows up, notifications are off or on Do Not Disturb in your computer settings.');
    },
    'canvas-check': async (el) => {
      el.disabled = true;
      try {
        canvasDone((await api.post('/api/canvas/check')).found);
      } catch (err) {
        toastError(err);
        rerender();
      }
    },
    'canvas-off': async () => {
      if (!(await confirmDialog('Disconnect Canvas? Compass forgets the address. The tasks stay, and no longer follow what teachers change.', { confirmLabel: 'Disconnect' }))) return;
      await api.del('/api/canvas');
      toast('Canvas is disconnected.');
      canvasDone();
    },
    'backup-now': backUp,
    'pick-folder': async () => {
      const field = root.querySelector('[data-form=backup] [name=folder]');
      const { folder } = await api.post('/api/desktop/folder', { from: field.value.trim() });
      if (!folder) return;
      field.value = folder;
      field.form.requestSubmit(); // choosing it is the decision
    },
    'all-backups': () => {
      allBackups = !allBackups;
      rerender();
    },
    restore: async (el) => {
      const b = backups.backups.find((x) => x.name === el.dataset.name && x.place === el.dataset.place);
      const sure = await confirmDialog(`Put everything back to how it was ${backupWhen(b.at)}? What you changed since then goes. Compass keeps a copy of how it is now, so you can come back.`, { confirmLabel: 'Restore', tone: '' });
      if (!sure) return;
      const r = await api.post('/api/backups/restore', { name: b.name, place: b.place });
      await reloadSettings();
      location.hash = '#/overview';
      if (r.missing.length) toast(`Restored, but these files are gone: ${r.missing.join(', ')}`, { tone: 'danger' });
      else toast(`Restored. Everything is as it was ${backupWhen(b.at)}.`);
    },
    'map-interview': () => openAssistant({ action: 'map_interview' }),
    'map-tidy': () => openAssistant({ action: 'map_tidy' }),
    'map-see': async (el) => {
      try {
        showChange(await api.get(`/api/map/changes/${el.dataset.id}`));
      } catch (err) {
        toastError(err);
      }
    },
    'map-undo': async (el) => {
      try {
        const r = await api.post(`/api/map/changes/${el.dataset.id}/undo`);
        toast(r.deleted ? `Removed ${r.path}` : `Restored ${r.path}`);
        rerender();
      } catch (err) {
        toastError(err);
      }
    },
  });
}
