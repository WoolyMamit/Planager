// The Claude side panel. Messages go to the Planager server, which runs
// Claude Code in the background. This file only shows the conversation and
// polls for progress, so it works the same in a browser or a desktop shell.

import { api } from './api.js';
import { renderMarkdown } from './markdown.js';
import { html, raw, toastError } from './ui.js';

const POLL_MS = 400;
let panel;
let logEl;
let statusEl;
let actionsEl;
let input;
let sendBtn;
let stopBtn;
let convo = { runs: [], actions: [], active_run_id: null };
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
        <p class="assistant-status small muted">Checking Claude Code…</p>
      </div>
      <div class="row gap-s">
        <button class="btn btn-small btn-ghost" data-act="new" title="Start a new conversation">New chat</button>
        <button class="btn btn-small btn-ghost" data-act="close" aria-label="Close panel" title="Close (Esc)">✕</button>
      </div>
    </header>
    <div class="assistant-log" aria-live="polite"></div>
    <div class="assistant-actions"></div>
    <form class="assistant-compose" autocomplete="off">
      <textarea name="prompt" rows="3" maxlength="20000" placeholder="Ask Claude to plan, reschedule, or log something…" aria-label="Message to Claude"></textarea>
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
      else if (act === 'stop') await api.post(`/api/assistant/runs/${convo.active_run_id}/cancel`);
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
    if (convo.active_run_id) openAssistant();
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
    if (convo.active_run_id) follow(convo.active_run_id);
  })();
  return loaded;
}

export async function openAssistant({ action, prompt } = {}) {
  document.body.classList.add('assistant-open');
  panel.hidden = false;
  await load();
  if (!status || status.problem) refreshStatus(!!status);
  if (action || prompt) {
    if (convo.active_run_id) return toastError(new Error('Claude is still answering. Wait for it or press Stop.'));
    await send(action ? { action } : { prompt });
  } else input.focus();
}

export function closeAssistant() {
  document.body.classList.remove('assistant-open');
  panel.hidden = true;
  document.getElementById('open-assistant').focus();
}

export function toggleAssistant() {
  if (isOpen()) closeAssistant();
  else openAssistant();
}

async function refreshStatus(refresh = false) {
  statusEl.textContent = 'Checking Claude Code…';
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
    statusEl.textContent = `Claude Code ${status.version} · ${status.model ? `model: ${status.model}` : 'default model'}`;
  }
}

async function newConversation() {
  convo = await api.post('/api/assistant/conversation/reset');
  renderAll();
  input.focus();
}

function submitInput() {
  const text = input.value.trim();
  if (!text || convo.active_run_id) return;
  send({ prompt: text }).then((ok) => {
    if (ok) input.value = '';
  });
}

async function send(body) {
  try {
    const run = await api.post('/api/assistant/runs', body);
    convo.runs.push(run);
    convo.active_run_id = run.id;
    renderAll();
    follow(run.id);
    return true;
  } catch (err) {
    toastError(err);
    if (/not found|not signed in/i.test(err.message)) refreshStatus(true);
    return false;
  }
}

async function follow(id) {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const run = convo.runs.find((r) => r.id === id);
      if (!run) break;
      let page;
      try {
        page = await api.get(`/api/assistant/runs/${id}`, { after: run.events.length });
      } catch {
        await sleep(2000); // server restarting or busy: keep trying
        continue;
      }
      const { events, ...rest } = page;
      Object.assign(run, rest);
      run.events.push(...events);
      if (events.length || run.status !== 'running') renderRun(run);
      if (run.status !== 'running') {
        convo.active_run_id = null;
        renderControls();
        if (run.status === 'error') refreshStatus(true);
        break;
      }
      await sleep(POLL_MS);
    }
  } finally {
    polling = false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- rendering ----------

function renderAll() {
  if (!convo.runs.length) {
    logEl.innerHTML = String(html`
      <div class="assistant-empty">
        <p>Claude can read and change your tasks, calendar, goals and budget here. It works only through Planager's tools: it cannot see your files or browse the web.</p>
        <p class="muted small">Messages run on your Claude subscription through Claude Code and count toward its usage limits.</p>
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
  const running = !!convo.active_run_id;
  stopBtn.hidden = !running;
  sendBtn.disabled = running;
  actionsEl.innerHTML = running
    ? ''
    : String(html`${(convo.actions ?? []).map((a) => html`<button class="btn btn-small chip-btn" data-act="action" data-id="${a.id}">${a.label}</button>`)}`);
}

const TOOL_ICON = { ok: '✓', err: '✕', run: '•', stopped: '–' };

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
  const you = run.label
    ? html`<div class="msg msg-user"><span class="badge badge-claude">Quick action</span> ${run.label}</div>`
    : html`<div class="msg msg-user">${run.prompt}</div>`;
  return `<div class="turn" data-run="${run.id}">${you}${parts.join('')}</div>`;
}
