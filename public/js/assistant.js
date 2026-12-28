// The Claude side panel. Messages go to the Compass server, which runs
// Claude Code in the background. This file only shows the conversation and
// polls for progress, so it works the same in a browser or a desktop shell.

import { api } from './api.js';
import { renderMarkdown } from './markdown.js';
import { cue } from './sound.js';
import { confirmDialog, html, raw, toast, toastError } from './ui.js';

const POLL_MS = 400;
let panel;
let logEl;
let statusEl;
let actionsEl;
let input;
let sendBtn;
let stopBtn;
let convo = { runs: [], actions: [] };
let status = null;
let loaded = null;
let polling = false;

export const isOpen = () => document.body.classList.contains('assistant-open');

export function initAssistant() {
  panel = document.getElementById('assistant');
  panel.innerHTML = String(html`
    <header class="assistant-head">
      <div>
        <h2>Claude</h2>
        <p class="assistant-status small muted">Checking Claude Code...</p>
      </div>
      <div class="row gap-s">
        <button class="btn btn-small btn-ghost" data-act="new" title="Start a new conversation">New chat</button>
        <button class="btn btn-small btn-ghost" data-act="close" aria-label="Close panel" title="Close (Esc)">✕</button>
      </div>
    </header>
    <div class="assistant-log" aria-live="polite"></div>
    <div class="assistant-actions"></div>
    <form class="assistant-compose" autocomplete="off">
      <textarea name="prompt" rows="3" maxlength="20000" placeholder="Ask Claude to plan, reschedule or log something" aria-label="Message to Claude"></textarea>
      <div class="row gap-s">
        <span class="muted small grow">Enter to send, Shift+Enter for a new line</span>
        <button type="button" class="btn btn-small" data-act="stop" hidden>Stop</button>
        <button type="submit" class="btn btn-small btn-primary">Send</button>
      </div>
    </form>`);
  logEl = panel.querySelector('.assistant-log');
  statusEl = panel.querySelector('.assistant-status');
  actionsEl = panel.querySelector('.assistant-actions');
  input = panel.querySelector('textarea');
  sendBtn = panel.querySelector('button[type=submit]');
  stopBtn = panel.querySelector('[data-act=stop]');

  panel.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    try {
      if (act === 'close') closeAssistant();
      else if (act === 'new') await newConversation();
      else if (act === 'stop') await cancelRun(el.dataset.id);
      else if (act === 'cancel') await cancelRun(el.dataset.id);
      else if (act === 'action') await send({ action: el.dataset.id });
      else if (act === 'recheck') await refreshStatus(true);
    } catch (err) {
      toastError(err);
    }
  });
  panel.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitInput();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submitInput();
    }
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAssistant();
  });
  document.getElementById('open-assistant').addEventListener('click', () => toggleAssistant());

  // If Claude is mid-answer (say, after a page reload), reopen and keep following it.
  load().then(() => {
    if (unfinished().length) openAssistant();
  });
}

function load() {
  loaded ??= (async () => {
    try {
      convo = await api.get('/api/assistant/conversation');
    } catch (err) {
      toastError(err);
    }
    renderAll();
    changed();
    if (unfinished().length) follow();
  })();
  return loaded;
}

const unfinished = () => convo.runs.filter((r) => r.status === 'running' || r.status === 'queued');

/** Task ids Claude is planning now or will plan next. */
export function busyTaskIds() {
  return new Map(unfinished().filter((r) => r.meta?.task_id).map((r) => [r.meta.task_id, r.status]));
}

// Lets views show "Claude is planning" and refresh when a run ends.
function changed() {
  window.dispatchEvent(new CustomEvent('compass:assistant'));
}

export async function openAssistant({ action, params, prompt } = {}) {
  if (!isOpen()) cue('open');
  document.body.classList.add('assistant-open');
  panel.hidden = false;
  await load();
  if (!status || status.problem) refreshStatus(!!status);
  if (action || prompt) return send(action ? { action, params } : { prompt });
  input.focus();
  return true;
}

/** Hands one task to Claude to plan. Queues behind anything Claude is already doing. */
export const planTask = (taskId) => openAssistant({ action: 'plan_task', params: { task_id: taskId } });

export function closeAssistant() {
  cue('close');
  document.body.classList.remove('assistant-open');
  panel.hidden = true;
  document.getElementById('open-assistant').focus();
}

export function toggleAssistant() {
  if (isOpen()) closeAssistant();
  else openAssistant();
}

async function refreshStatus(refresh = false) {
  statusEl.textContent = 'Checking Claude Code...';
  try {
    status = await api.get('/api/assistant/status', { refresh: refresh ? 1 : undefined });
  } catch (err) {
    status = { problem: err.message };
  }
  renderStatus();
}

function renderStatus() {
  if (!status) return;
  if (status.problem) {
    statusEl.innerHTML = String(html`<span class="text-danger">${status.problem}</span>
      <a href="#/settings" class="link">Set up</a> · <button class="link" data-act="recheck">Check again</button>`);
  } else {
    statusEl.textContent = `Claude Code ${status.version} · ${status.model ? `model ${status.model}` : 'default model'}`;
  }
}

async function newConversation() {
  if (unfinished().length && !(await confirmDialog('Stop what Claude is doing and clear the waiting messages?', { confirmLabel: 'Stop and clear' }))) return;
  convo = await api.post('/api/assistant/conversation/reset');
  renderAll();
  changed();
  input.focus();
}

function submitInput() {
  const text = input.value.trim();
  if (!text) return;
  // Clear at once, so a second Enter cannot send it twice. Give it back if sending fails.
  input.value = '';
  send({ prompt: text }).then((ok) => {
    if (!ok && !input.value) input.value = text;
  });
}

async function send(body) {
  try {
    const run = await api.post('/api/assistant/runs', body);
    convo.runs.push(run);
    renderAll();
    changed();
    if (run.status === 'queued') toast('Claude is busy. Your message is next in line.');
    follow();
    return true;
  } catch (err) {
    toastError(err);
    if (/not found|not signed in/i.test(err.message)) refreshStatus(true);
    return false;
  }
}

async function cancelRun(id) {
  const run = await api.post(`/api/assistant/runs/${id}/cancel`);
  const mine = convo.runs.find((r) => r.id === run.id);
  if (mine && run.status === 'cancelled') {
    Object.assign(mine, { status: run.status });
    mine.events = [];
    await refreshRun(mine);
    renderControls();
    changed();
  }
}

async function refreshRun(run) {
  const page = await api.get(`/api/assistant/runs/${run.id}`, { after: run.events.length });
  const { events, ...rest } = page;
  const before = run.status;
  Object.assign(run, rest);
  run.events.push(...events);
  if (events.length || run.status !== before) renderRun(run);
  return run.status !== before;
}

// One loop follows every unfinished run: the running one closely, the queued ones now and then.
async function follow() {
  if (polling) return;
  polling = true;
  let tick = 0;
  try {
    while (unfinished().length) {
      let statusChanged = false;
      for (const run of unfinished()) {
        if (run.status === 'queued' && tick % 4 !== 0) continue;
        try {
          if (await refreshRun(run)) statusChanged = true;
        } catch {
          await sleep(2000); // server restarting or busy: keep trying
        }
      }
      if (statusChanged) {
        renderControls();
        changed();
        if (convo.runs.some((r) => r.status === 'error')) refreshStatus(true);
      }
      tick += 1;
      await sleep(POLL_MS);
    }
  } finally {
    polling = false;
    renderControls();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- rendering ----------

function renderAll() {
  if (!convo.runs.length) {
    logEl.innerHTML = String(html`
      <div class="assistant-empty">
        <p>Claude can read and change your tasks, calendar, projects and budget here. It reads files you attach to tasks and nothing else on your computer, and it cannot browse the web.</p>
        <p class="muted small">Messages run on your Claude subscription through Claude Code and count toward its usage limits. Send more while Claude works and they wait their turn.</p>
      </div>`);
  } else {
    logEl.innerHTML = convo.runs.map(runHtml).join('');
  }
  renderControls();
  logEl.scrollTop = logEl.scrollHeight;
}

function renderRun(run) {
  const nearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 80;
  const el = logEl.querySelector(`[data-run="${run.id}"]`);
  if (el) el.outerHTML = runHtml(run);
  else renderAll();
  if (nearBottom) logEl.scrollTop = logEl.scrollHeight;
}

function renderControls() {
  const running = convo.runs.find((r) => r.status === 'running');
  const waiting = convo.runs.filter((r) => r.status === 'queued').length;
  stopBtn.hidden = !running;
  stopBtn.dataset.id = running?.id ?? '';
  sendBtn.textContent = running ? 'Queue' : 'Send';
  actionsEl.innerHTML = String(html`
    ${waiting ? html`<span class="muted small">${waiting} waiting</span>` : ''}
    ${(convo.actions ?? []).map((a) => html`<button class="btn btn-small chip-btn" data-act="action" data-id="${a.id}">${a.label}</button>`)}`);
}

const TOOL_ICON = { ok: '✓', err: '✕', run: '•', stopped: '-' };

function toolLine(t) {
  return String(html`<li class="tool tool-${t.state}"><span class="tool-icon" aria-hidden="true">${TOOL_ICON[t.state]}</span>${t.label}${
    t.error ? html`<small class="tool-error">${t.error}</small>` : ''}</li>`);
}

function toolGroup(tools, running) {
  if (!running && tools.length > 3) {
    const failed = tools.filter((t) => t.state === 'err').length;
    return String(html`<details class="tools"><summary>${tools.length} steps${failed ? html`, <span class="text-danger">${failed} failed</span>` : ''}</summary>
      <ul>${tools.map((t) => raw(toolLine(t)))}</ul></details>`);
  }
  return `<ul class="tools">${tools.map(toolLine).join('')}</ul>`;
}

function runHtml(run) {
  const running = run.status === 'running';
  const done = new Map(run.events.filter((e) => e.type === 'tool_done').map((e) => [e.id, e]));
  const parts = [];
  let text = '';
  let tools = [];
  const flushText = () => {
    if (text.trim()) parts.push(`<div class="msg msg-claude md">${renderMarkdown(text)}</div>`);
    text = '';
  };
  const flushTools = () => {
    if (tools.length) parts.push(toolGroup(tools, running));
    tools = [];
  };
  for (const e of run.events) {
    if (e.type === 'text') {
      flushTools();
      text += e.text;
    } else if (e.type === 'tool') {
      flushText();
      const d = done.get(e.id);
      tools.push({ label: e.label, state: d ? (d.ok ? 'ok' : 'err') : running ? 'run' : 'stopped', error: d?.error });
    } else if (e.type === 'error' || e.type === 'notice') {
      flushText();
      flushTools();
      parts.push(String(html`<div class="msg ${e.type === 'error' ? 'msg-error' : 'msg-notice'}">${e.text}</div>`));
    }
  }
  flushText();
  flushTools();
  if (running) parts.push('<div class="typing" aria-label="Claude is working"><span></span><span></span><span></span></div>');
  if (run.status === 'queued') {
    parts.push(String(html`<div class="msg msg-notice">Waiting for Claude to finish the message above.
      <button class="link" data-act="cancel" data-id="${run.id}">Remove</button></div>`));
  }
  const you = run.label
    ? html`<div class="msg msg-user"><span class="tag tag-claude">Action</span> ${run.label}</div>`
    : html`<div class="msg msg-user">${run.prompt}</div>`;
  return `<div class="turn turn-${run.status}" data-run="${run.id}">${you}${parts.join('')}</div>`;
}
