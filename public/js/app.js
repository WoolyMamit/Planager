import { api } from './api.js';
import { initAssistant, isOpen as assistantOpen, toggleAssistant } from './assistant.js';
import { openBlockDialog, openTaskDialog } from './dialogs.js';
import { applyAppearance, setCurrency, toast, todayISO } from './ui.js';
import * as budget from './views/budget.js';
import * as goals from './views/goals.js';
import * as month from './views/month.js';
import * as settingsView from './views/settings.js';
import * as tasks from './views/tasks.js';
import * as week from './views/week.js';

const VIEWS = { month, week, tasks, goals, budget, settings: settingsView };
const main = document.getElementById('main');
let settings = null;
let currentView = null;
let rendering = null;
let lastVersion = null;
let pendingUpdate = false;

async function reloadSettings() {
  settings = await api.get('/api/settings');
  setCurrency(settings.currency);
  applyAppearance(settings.appearance);
}

function parseRoute() {
  const [name = 'month', ...params] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return { name: VIEWS[name] ? name : 'month', params };
}

async function render() {
  const { name, params } = parseRoute();
  if (currentView && currentView !== name) VIEWS[currentView].leave?.();
  const sameView = currentView === name;
  currentView = name;
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === name));

  // Render off-screen, then swap, so a refresh never flashes an empty page.
  const el = document.createElement('div');
  el.className = `view view-${name}`;
  const job = (rendering = (async () => {
    try {
      await VIEWS[name].render(el, { params, settings, rerender: render, reloadSettings });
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
  main.replaceChildren(el);
  main.scrollTop = scroll;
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
  return !!a && main.contains(a) && a.matches('input:not([type=checkbox]):not([type=radio]), textarea, select') && !!a.value;
}

// Claude writes to the database from another process. Poll a cheap version
// counter and refresh when it changes.
async function poll() {
  try {
    const { version } = await api.get('/api/version');
    if (lastVersion !== null && version !== lastVersion) {
      if (busy()) {
        pendingUpdate = true;
        document.getElementById('update-pill').hidden = false;
      } else {
        await render();
        if (!assistantOpen()) toast('Updated by Claude'); // the open panel already shows what changed
      }
    }
    lastVersion = version;
    if (pendingUpdate && !busy()) await render();
    document.body.classList.remove('offline');
  } catch {
    document.body.classList.add('offline');
  }
}

function bindShell() {
  window.addEventListener('hashchange', render);
  document.getElementById('update-pill').addEventListener('click', render);
  document.getElementById('quick-task').addEventListener('click', () => openTaskDialog({ onSaved: render }));
  document.getElementById('quick-event').addEventListener('click', () => openBlockDialog({ date: todayISO(), onSaved: render }));
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
    if (e.key === 'n') {
      e.preventDefault();
      openTaskDialog({ onSaved: render });
    }
    if (e.key === 'c') {
      e.preventDefault();
      toggleAssistant();
      return;
    }
    const nav = { m: 'month', w: 'week', t: 'tasks', g: 'goals', b: 'budget', s: 'settings' }[e.key];
    if (nav) location.hash = `#/${nav}`;
  });
  // Claude started or finished something: views that show its progress refresh.
  window.addEventListener('planager:assistant', () => {
    if (['tasks', 'week'].includes(currentView) && !busy()) render();
  });
  // The sidebar clock.
  const tick = () => {
    const d = new Date();
    document.querySelector('.clock-time').textContent = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    document.querySelector('.clock-date').textContent = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  };
  tick();
  setInterval(tick, 15_000);
  // Refresh "today" markers if the app stays open past midnight.
  let day = todayISO();
  setInterval(() => {
    if (todayISO() !== day && !busy()) {
      day = todayISO();
      render();
    }
  }, 60_000);
}

async function start() {
  await reloadSettings();
  bindShell();
  initAssistant();
  await render();
  lastVersion = (await api.get('/api/version')).version;
  setInterval(poll, 3000);
}

start().catch((err) => {
  main.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'card text-danger';
  p.textContent = `Planager could not start: ${err.message}. Is the server still running?`;
  main.append(p);
});
