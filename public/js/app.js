import { api } from './api.js';
import { initAssistant, isOpen as assistantOpen, toggleAssistant } from './assistant.js';
import { openTaskDialog } from './dialogs.js';
import { initSearch } from './search.js';
import { applySound, initSound, setPage } from './sound.js';
import { applyAppearance, hasUnsaved, putDrafts, setCurrency, takeDrafts, toast, toastError, todayISO } from './ui.js';
import * as calendar from './views/calendar.js';
import * as money from './views/money.js';
import * as overview from './views/overview.js';
import * as projects from './views/projects.js';
import * as searchView from './views/search.js';
import * as settingsView from './views/settings.js';
import * as tasks from './views/tasks.js';

const VIEWS = { overview, calendar, tasks, projects, money, settings: settingsView, search: searchView };
const ORDER = ['overview', 'calendar', 'tasks', 'projects', 'money', 'settings'];
const BEARINGS = { overview: 0, calendar: 45, tasks: 100, projects: 150, money: 205, settings: 260, search: 310 };
// Addresses from earlier versions still land in the right place.
const OLD = { month: ['calendar', 'month'], week: ['calendar', 'week'], budget: ['money', 'month'], today: ['overview'], goals: ['projects'] };
const main = document.getElementById('main');
let settings = null;
let currentView = null;
let rendering = null;
let lastVersion = null;
let lastCanvas = null; // looks at Canvas that brought something new
let pendingUpdate = false;
let shownHash = null;
let searchBox = null;

async function reloadSettings() {
  settings = await api.get('/api/settings');
  setCurrency(settings.currency);
  applyAppearance(settings.appearance);
  applySound(settings);
}

function parseRoute() {
  let [name = 'overview', ...params] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (OLD[name]) [name, params] = [OLD[name][0], [...OLD[name].slice(1), ...params]];
  return { name: VIEWS[name] ? name : 'overview', params };
}

async function render() {
  const { name, params } = parseRoute();
  if (currentView && currentView !== name) VIEWS[currentView].leave?.();
  const sameView = currentView === name;
  if (!sameView) setPage(name);
  currentView = name;
  document.querySelectorAll('[data-view]').forEach((a) => {
    a.classList.toggle('active', a.dataset.view === name);
    if (a.dataset.view === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });

  // The compass in the corner swings to the page's bearing.
  document.documentElement.style.setProperty('--bearing', `${BEARINGS[name] ?? 0}deg`);

  // Render off-screen, then swap, so a refresh never flashes an empty page.
  const el = document.createElement('div');
  el.className = `view view-${name}`;
  const job = (rendering = (async () => {
    try {
      await VIEWS[name].render(el, { params, settings, rerender: render, reloadSettings, search: searchBox });
    } catch (err) {
      el.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'card text-danger';
      p.textContent = `Could not load this page: ${err.message}`;
      el.append(p);
    }
  })());
  await job;
  if (job !== rendering) return; // a newer render started meanwhile
  const scroll = sameView ? main.scrollTop : 0;
  const focused = sameView ? focusedControl() : null;
  // The same page drawn again keeps what you were typing.
  if (sameView && shownHash === location.hash) putDrafts(el, takeDrafts(main));
  shownHash = location.hash;
  main.replaceChildren(el);
  main.scrollTop = scroll;
  if (focused) main.querySelector(focused)?.focus({ preventScroll: true });
  pendingUpdate = false;
  document.getElementById('update-pill').hidden = true;
}

/** True while the user is typing or has a dialog open: don't yank the page. */
// A pointer held down means a drag (or a text selection) is under way. Redrawing
// the view under it would drop the drag, so a refresh from Claude waits.
let pointerHeld = false;
document.addEventListener('pointerdown', () => (pointerHeld = true), true);
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => (pointerHeld = false), true);
window.addEventListener('blur', () => (pointerHeld = false));

function busy() {
  if (pointerHeld) return true;
  if (document.querySelector('dialog[open]')) return true;
  const a = document.activeElement;
  if (a && main.contains(a) && a.matches('input:not([type=checkbox]):not([type=radio]), textarea, select') && a.value) return true;
  // Something typed and not saved, even if the cursor is elsewhere by now.
  return hasUnsaved(main);
}

/** A selector for the focused control on the page, so a redraw can put focus back. */
function focusedControl() {
  const a = document.activeElement;
  if (!a || a === main || !main.contains(a)) return null;
  const parts = ['data-action', 'data-id', 'data-date', 'data-status', 'data-filter', 'data-key', 'data-cat', 'data-tx', 'name', 'href']
    .filter((k) => a.hasAttribute(k))
    .map((k) => `[${k}="${CSS.escape(a.getAttribute(k))}"]`);
  return parts.length ? `${a.localName}${parts.join('')}` : null;
}

// Claude writes to the database from another process. Poll a cheap version
// counter and refresh when it changes.
async function poll() {
  try {
    const { version, canvas } = await api.get('/api/version');
    const fromCanvas = lastCanvas !== null && canvas !== lastCanvas;
    if ((lastVersion !== null && version !== lastVersion) || fromCanvas) {
      if (busy()) {
        const pill = document.getElementById('update-pill');
        pendingUpdate = true;
        pill.textContent = `${fromCanvas ? 'New from Canvas' : 'New changes from Claude'} · Refresh`;
        pill.hidden = false;
      } else {
        await render();
        if (fromCanvas) toast('New from Canvas');
        else if (!assistantOpen()) toast('Updated by Claude'); // the open panel already shows what changed
      }
    }
    lastVersion = version;
    lastCanvas = canvas;
    if (pendingUpdate && !busy()) await render();
    document.body.classList.remove('offline');
  } catch {
    document.body.classList.add('offline');
  }
}

async function toggleSound() {
  settings.sound.on = !settings.sound.on;
  applySound(settings);
  await api.patch('/api/settings', { sound: { on: settings.sound.on } }).catch(toastError);
}

function bindShell() {
  initSound();
  document.getElementById('sound-toggle').addEventListener('click', toggleSound);
  window.addEventListener('hashchange', render);
  document.getElementById('update-pill').addEventListener('click', render);
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    // Ctrl+K (Cmd+K on a Mac) works even while typing elsewhere. / only when not typing.
    if ((e.key === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey) || (e.key === '/' && !e.target.matches('input, textarea, select') && !e.ctrlKey && !e.metaKey && !e.altKey)) {
      e.preventDefault();
      searchBox?.focus();
      return;
    }
    if (e.target.matches('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'm') return toggleSound();
    if (e.key === 'n') {
      e.preventDefault();
      openTaskDialog({ onSaved: render });
    }
    if (e.key === 'c') {
      e.preventDefault();
      toggleAssistant();
      return;
    }
    const nav = ORDER[Number(e.key) - 1];
    if (nav) location.hash = `#/${nav}`;
  });
  // Claude started or finished something: views that show its progress refresh.
  window.addEventListener('compass:assistant', () => {
    if (['overview', 'tasks', 'calendar', 'projects'].includes(currentView) && !busy()) render();
  });
  // You looked at Canvas yourself, so what it brought is no news to the page.
  window.addEventListener('compass:canvas', () => (lastCanvas = null));
  // Refresh "today" markers past midnight, and the Overview's greeting and
  // sky when the hour changes.
  let day = todayISO();
  let hour = new Date().getHours();
  setInterval(() => {
    const h = new Date().getHours();
    const turned = todayISO() !== day || (currentView === 'overview' && h !== hour);
    if (turned && !busy()) {
      day = todayISO();
      hour = h;
      render();
    } else if (!busy()) VIEWS[currentView]?.tick?.(render);
  }, 60_000);
}

async function start() {
  await reloadSettings();
  bindShell();
  searchBox = initSearch();
  initAssistant();
  await render();
  ({ version: lastVersion, canvas: lastCanvas } = await api.get('/api/version'));
  setInterval(poll, 3000);
}

start().catch((err) => {
  main.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'card text-danger';
  p.textContent = `Compass could not start: ${err.message}. Close Compass and open it again.`;
  main.append(p);
});
