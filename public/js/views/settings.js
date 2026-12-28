// Settings: how Compass looks, your name and a few general options first.
// Then, under Claude (optional): the Ask Claude connection, how Claude plans
// and the map of you (Claude's notes about you). Your fixed schedule and task
// hours live in Calendar, Routine.

import { api } from '../api.js';
import { openAssistant } from '../assistant.js';
import { openBannerPicker } from '../pictures.js';
import { ERAS, seaCard, SKIES } from '../sea.js';
import { cue, tryTime, tryVolume } from '../sound.js';
import {
  applyAppearance, fmtDate, fmtTime, html, onActions, openDialog, option, plural, raw, toast, toastError,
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

export async function render(root, { rerender, reloadSettings }) {
  const [settings, mapInfo] = await Promise.all([api.get('/api/settings'), api.get('/api/map')]);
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

  onActions(root, {
    'cc-recheck': () => showStatus(true),
    'cc-open': () => openAssistant(),
    banner: () => openBannerPicker(settings.appearance.banner, settings.appearance.theme, async () => {
      await reloadSettings();
      rerender();
    }),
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
