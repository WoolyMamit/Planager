// Runs Claude Code (the `claude` command) in the background so Claude can plan
// from inside Compass on your Claude subscription. Each message is one
// `claude -p` process. Follow-up messages resume the same Claude Code session.
//
// Claude gets the Compass tools plus Read, and Read only reaches the folder
// that holds task attachments. WebSearch is added when the settings allow it
// for the message (by default only budget estimates). Shell, edit and WebFetch
// are switched off, other MCP servers are ignored, and anything not allowed is
// denied without asking. One message runs at a time. Later ones wait in a queue.

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { mcpServerEntry, nodeModeEnv } from './tool-server.js';
import { dataHome, legacyDbPath } from './db.js';
import { NotFoundError, UserError } from './core/errors.js';
import { getProject } from './core/projects.js';
import { getSettings } from './core/settings.js';
import { getTask } from './core/tasks.js';
import { int } from './core/validate.js';
import { ASSISTANT_ACTIONS, ASSISTANT_SYSTEM_PROMPT } from './prompts.js';

const RUN_TIMEOUT_MS = 15 * 60_000;
const STATUS_TTL_MS = 30_000;
const KEEP_RUNS = 40;
const MAX_PROMPT = 20_000;
const MAX_QUEUE = 10;
// Claude Code's session ids are UUIDs. Anything else is not passed back to it as
// --resume: on Windows a .cmd launcher runs through cmd.exe, where quoting is leaky.
const SESSION_ID = /^[\w-]{1,128}$/;

// Removed from Claude Code's environment so it signs in with your Claude
// subscription instead of quietly billing an API key or a cloud account
// (Amazon, Google, Microsoft) set up for something else.
export const STRIPPED_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
];

// Sign-in methods "claude auth status" reports for a Claude subscription. Any
// other method, including one this version of Compass has never seen, is
// refused, so a run is never billed per use.
const SUBSCRIPTION_AUTH = ['claude.ai', 'oauth_token'];
// Key sources in a run's first message that always win over a subscription.
const OVERRIDING_KEY_SOURCES = ['ANTHROPIC_API_KEY', 'apiKeyHelper'];
const PROVIDERS = { bedrock: 'Amazon Bedrock', vertex: 'Google Cloud', foundry: 'Microsoft Foundry' };
const RELOGIN = 'Run "claude auth login" in a terminal and choose your Claude account.';

/**
 * Why Claude Code, signed in as described, would not use your Claude
 * subscription. Null when it would. Takes the fields status() reports.
 */
export function billingProblem({ auth_method: method, api_provider: provider, api_key_source: source } = {}) {
  if (SUBSCRIPTION_AUTH.includes(method) && provider === 'firstParty') return null;
  const lead = 'Compass will not start Claude';
  if (provider && provider !== 'firstParty') {
    return `${lead}: Claude Code is set up to use ${PROVIDERS[provider] ?? provider}, which bills that account instead of your Claude subscription. Remove that setting from ~/.claude/settings.json.`;
  }
  if (method === 'api_key' && source === '/login managed key') {
    return `${lead}: Claude Code is signed in with an Anthropic Console account, which is billed per use. ${RELOGIN}`;
  }
  if (method === 'api_key') {
    return `${lead}: Claude Code found an Anthropic API key in its settings and would bill it per use instead of your Claude subscription. Remove ANTHROPIC_API_KEY from the "env" section of ~/.claude/settings.json.`;
  }
  if (method === 'api_key_helper') {
    return `${lead}: Claude Code's settings have an apiKeyHelper, so it would bill an API key per use instead of your Claude subscription. Remove apiKeyHelper from ~/.claude/settings.json.`;
  }
  if (!provider) return `${lead}: Claude Code did not say which account it bills. Update it with "claude update", then check again.`;
  return `${lead}: Claude Code reports the sign-in "${method}", which Compass cannot confirm is your Claude subscription. ${RELOGIN}`;
}

const TOOL_LABELS = {
  get_planner_context: () => 'Check today and your settings',
  list_tasks: () => 'Read your tasks',
  create_task: (i) => `Create task "${i.title ?? ''}"`,
  update_task: (i) =>
    i.plan ? 'Save a plan of attack'
    : i.status ? `Mark a task ${i.status}`
    : i.estimate_minutes ? 'Save a time estimate'
    : 'Update a task',
  get_schedule: () => 'Read your calendar',
  find_free_slots: () => 'Find free time',
  schedule_sessions: (i) => {
    const n = Array.isArray(i.sessions) ? i.sessions.length : 0;
    return n ? `Schedule ${n} work session${n === 1 ? '' : 's'}` : 'Schedule work sessions';
  },
  add_event: (i) => `Add "${i.title ?? 'event'}" to the calendar`,
  update_block: (i) => (i.status ? `Mark a session ${i.status}` : 'Change a calendar block'),
  remove_blocks: () => 'Remove calendar blocks',
  list_projects: () => 'Read your projects',
  create_project: (i) => `Create project "${i.title ?? ''}"`,
  get_budget_summary: () => 'Read your budget',
  add_transaction: () => 'Log a transaction',
  get_task: () => 'Read the task',
  read_task_file: () => 'Read an attached file',
  WebSearch: (i) => `Search the web: ${String(i.query ?? '').slice(0, 120)}`,
  Read: (i) => `Read ${String(i.file_path ?? 'a file').split(/[\\/]/).pop().replace(/^[0-9a-z]+-/, '')}`,
  get_estimation_history: () => 'Check your estimate track record',
  list_recurring_events: () => 'Read your recurring events',
  add_recurring_event: (i) => `Add recurring "${i.title ?? 'event'}"`,
  skip_recurring_occurrence: () => 'Skip one occurrence',
  get_project: () => 'Read the project',
  update_project: () => 'Update a project',
  add_project_checkin: () => 'Add a project check-in',
  set_budget_estimates: (i) => `Save ${Array.isArray(i.estimates) ? i.estimates.length : ''} budget estimates`.replace('  ', ' '),
  update_budget_profile: () => 'Update your budget profile',
  get_spending_history: () => 'Read past spending',
  list_transactions: () => 'Read the ledger',
  categorize_transactions: (i) => `Categorize ${Array.isArray(i.items) ? i.items.length : ''} ledger entries`.replace('  ', ' '),
};

function toolLabel(fullName, input = {}) {
  const name = fullName.replace(/^mcp__compass__/, '');
  const fn = TOOL_LABELS[name];
  return fn ? fn(input ?? {}) : name.replaceAll('_', ' ');
}

function isExecutable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    // .js files are started with Node, so they need not be executable themselves.
    if (process.platform !== 'win32' && !/\.[cm]?js$/i.test(file)) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds the claude command. Looks at the configured path, then PATH, then the
 * usual install folders (an app launched from a desktop icon often has a
 * shorter PATH than your terminal).
 */
export function findClaude({ configured = '', env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (configured) return isExecutable(configured) ? configured : null;
  const names = platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const pathDirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const extra =
    platform === 'win32'
      ? [path.join(home, '.local', 'bin'), env.APPDATA && path.join(env.APPDATA, 'npm')]
      : [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin'];
  for (const dir of [...pathDirs, ...extra.filter(Boolean)]) {
    for (const name of names) {
      const file = path.join(dir, name);
      if (isExecutable(file)) return file;
    }
  }
  return null;
}

/** How to start a given claude file. A .cmd (npm install on Windows) needs cmd.exe. */
function commandFor(file, args) {
  if (/\.[cm]?js$/i.test(file)) return { command: process.execPath, args: [file, ...args], shell: false };
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    const quote = (a) => `"${String(a).replaceAll('"', '""')}"`;
    return { command: quote(file), args: args.map(quote), shell: true };
  }
  return { command: file, args, shell: false };
}

export function childEnv(env = process.env) {
  // Inside the desktop app, a claude installed as a .js file runs on the app's binary acting as Node.
  const out = { ...env, ...nodeModeEnv() };
  for (const key of Object.keys(out)) if (STRIPPED_ENV.includes(key.toUpperCase())) delete out[key];
  return out;
}

function capture(file, args, { timeout = 15_000, env } = {}) {
  const { command, args: argv, shell } = commandFor(file, args);
  return new Promise((resolve) => {
    execFile(command, argv, { timeout, env, shell, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr), error: err });
    });
  });
}

/** Turns Claude Code's raw failure text into something actionable. */
function explainFailure(text) {
  const t = String(text ?? '');
  if (/not logged in|\/login|invalid api key|authentication|oauth/i.test(t)) {
    return 'Claude Code is not signed in. Open a terminal, run "claude auth login", then try again.';
  }
  if (/unknown option|unknown argument/i.test(t)) {
    return 'Your Claude Code is too old for Compass. Run "claude update" in a terminal, then try again.';
  }
  if (/no conversation found/i.test(t)) return 'That conversation is no longer available. Start a new conversation.';
  if (/rate limit|usage limit|limit reached/i.test(t)) return `You have hit a Claude usage limit. ${t.trim()}`;
  return null;
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('\n');
  return '';
}

/**
 * Claude Code's working folder. Claude Code files its session transcripts by
 * folder, so each database gets its own: an "assistant" folder next to the
 * usual planner (~/.compass, or ~/.planager from before the rename), and
 * ~/.compass/assistant-<hash> for any other.
 */
export function defaultWorkDir(dbFile, home = os.homedir()) {
  const file = path.resolve(dbFile);
  for (const usual of [path.join(dataHome(home), 'compass.db'), legacyDbPath(home)]) {
    if (file === usual) return path.join(path.dirname(usual), 'assistant');
  }
  return path.join(dataHome(home), `assistant-${createHash('sha256').update(file).digest('hex').slice(0, 8)}`);
}

export class Assistant {
  /**
   * @param {object} db Compass database (db.file must be a real file: Claude
   *   Code starts its own copy of the Compass MCP server against it).
   * @param {object} [opts] workDir: Claude Code's working folder. env: base
   *   environment for the child. timeoutMs: per-message limit.
   */
  constructor(db, { workDir, env = process.env, timeoutMs = RUN_TIMEOUT_MS } = {}) {
    this.db = db;
    this.workDir = workDir ?? defaultWorkDir(db.file);
    this.env = env;
    this.timeoutMs = timeoutMs;
    this.runs = new Map();
    this.seq = 0;
    this.active = null;
    this.queue = [];
    this.statusCache = null;
    this.conversation = { session_id: null, run_ids: [] };
  }

  settings() {
    return getSettings(this.db).assistant;
  }

  locate() {
    return findClaude({ configured: this.settings().claude_path, env: this.env });
  }

  /** Is Claude Code installed and signed in? Cached briefly: each check starts two processes. */
  async status({ refresh = false } = {}) {
    if (!refresh && this.statusCache && Date.now() - this.statusCache.at < STATUS_TTL_MS) return this.statusCache.value;
    const { claude_path: configured, model } = this.settings();
    const file = this.locate();
    const value = {
      installed: !!file, path: file, configured_path: configured, model, version: null,
      logged_in: false, auth_method: null, api_provider: null, api_key_source: null, subscription: false, problem: null,
    };
    if (!file) {
      value.problem = configured
        ? `No runnable file at ${configured}. Fix the path or clear it to search automatically.`
        : 'Claude Code was not found. Install it, or enter the full path to the claude command below.';
    } else {
      const env = childEnv(this.env);
      const ver = await capture(file, ['--version'], { env });
      value.version = ver.code === 0 ? ver.stdout.trim().split(/\s+/)[0] : null;
      if (!value.version) value.problem = `Found ${file} but it did not run: ${(ver.stderr || ver.error?.message || '').trim().slice(0, 300)}`;
      else {
        const auth = await capture(file, ['auth', 'status', '--json'], { env });
        try {
          const info = JSON.parse(auth.stdout);
          value.logged_in = !!info.loggedIn;
          value.auth_method = info.authMethod ?? null;
          value.api_provider = info.apiProvider ?? null;
          value.api_key_source = info.apiKeySource ?? null;
        } catch {
          value.logged_in = false;
        }
        if (!value.logged_in) value.problem = 'Claude Code is installed but not signed in. Run "claude auth login" in a terminal.';
        else {
          value.problem = billingProblem(value);
          value.subscription = !value.problem;
        }
      }
    }
    this.statusCache = { at: Date.now(), value };
    return value;
  }

  /**
   * Claude Code's flags. Built-in tools are off except Read, which (with
   * dontAsk) works only inside the working folder and the attachments
   * folder: everything else is denied without a prompt.
   */
  /** Should this run get web search? Decided once, when the message is prepared. */
  webSearchFor(action) {
    const mode = this.settings().web_search;
    return mode === 'always' || (mode === 'budget' && !!ASSISTANT_ACTIONS[action]?.web);
  }

  /**
   * Built-in tools: Read (confined to the attachments folder) and, when the
   * settings allow it for this run, WebSearch. WebSearch runs on Anthropic's
   * servers. WebFetch is never offered: it downloads pages from this computer,
   * so a page could get Claude to send planner data to any address.
   */
  buildArgs({ model, resume, web = false }) {
    const mcpFile = path.join(this.workDir, 'mcp.json');
    const promptFile = path.join(this.workDir, 'system-prompt.md');
    const tools = [this.db.filesDir ? 'Read' : null, web ? 'WebSearch' : null].filter(Boolean);
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--mcp-config', mcpFile,
      '--strict-mcp-config',
      '--tools', tools.join(','),
      ...(this.db.filesDir ? ['--add-dir', this.db.filesDir] : []),
      '--allowedTools', 'mcp__compass', ...(web ? ['WebSearch'] : []),
      '--disallowedTools', 'WebFetch',
      '--permission-mode', 'dontAsk',
      '--disable-slash-commands',
      '--append-system-prompt-file', promptFile,
      '--name', 'Compass',
    ];
    if (model) args.push('--model', model);
    if (resume) args.push('--resume', resume);
    return args;
  }

  /** Validates a request and builds the prompt. Throws UserError for bad input. */
  prepare({ prompt, action, params = {} }) {
    if (action) {
      const a = ASSISTANT_ACTIONS[action];
      if (!a) throw new UserError(`unknown action "${action}"`);
      const clean = {};
      let label = a.label;
      if (a.params?.includes('task_id')) {
        const t = getTask(this.db, int(params.task_id, 'task_id'), { withSessions: false });
        if (t.status !== 'open') throw new UserError(`"${t.title}" is ${t.status}, not open`);
        clean.task_id = t.id;
        label = `Plan: ${t.title}`;
      }
      if (a.params?.includes('project_id')) {
        const g = getProject(this.db, int(params.project_id, 'project_id'));
        clean.project_id = g.id;
        label = `Next steps: ${g.title}`;
      }
      if (params.month && /^\d{4}-\d{2}$/.test(params.month)) clean.month = params.month;
      const web = this.webSearchFor(action);
      return { text: a.prompt({ ...clean, web }), label, meta: { action, ...clean, web } };
    }
    const text = String(prompt ?? '').trim();
    if (!text) throw new UserError('Type a message first.');
    if (text.length > MAX_PROMPT) throw new UserError(`Message is too long (limit ${MAX_PROMPT} characters).`);
    return { text, label: null, meta: { web: this.webSearchFor(null) } };
  }

  /**
   * Starts one message, or queues it behind the one Claude is answering.
   * Returns the new run right away. Poll getRun for progress.
   */
  start({ prompt, action, params, new_conversation: fresh = false } = {}) {
    const { text, label, meta } = this.prepare({ prompt, action, params });
    if (!this.locate()) throw new UserError('Claude Code was not found. Install it, or set its path in Settings.');
    if (this.active && this.queue.length >= MAX_QUEUE) throw new UserError(`${MAX_QUEUE} messages are already waiting. Let Claude catch up first.`);
    if (fresh) this.reset();
    // Fail fast (and leave no run behind) if Claude Code's files cannot be written.
    if (!this.active) this.writeConfig();

    const run = {
      id: ++this.seq,
      label,
      prompt: label ? null : text,
      meta,
      status: this.active ? 'queued' : 'running',
      events: [],
      session_id: null,
      model: this.settings().model || null,
      result: null,
      started_at: new Date().toISOString(),
      finished_at: null,
    };
    this.runs.set(run.id, run);
    this.conversation.run_ids.push(run.id);
    this.prune();
    if (this.active) this.queue.push({ run, text });
    else this.launch(run, text);
    return this.publicRun(run);
  }

  writeConfig() {
    try {
      fs.mkdirSync(this.workDir, { recursive: true });
      if (this.db.filesDir) fs.mkdirSync(this.db.filesDir, { recursive: true });
      fs.writeFileSync(path.join(this.workDir, 'mcp.json'), JSON.stringify({ mcpServers: { compass: mcpServerEntry(path.resolve(this.db.file)) } }, null, 2));
      fs.writeFileSync(path.join(this.workDir, 'system-prompt.md'), ASSISTANT_SYSTEM_PROMPT);
    } catch (err) {
      throw new UserError(`Could not prepare Claude Code's settings in ${this.workDir}: ${err.message}`);
    }
  }

  /** Starts the next queued message, if any. */
  next() {
    while (!this.active && this.queue.length) {
      const { run, text } = this.queue.shift();
      if (run.status !== 'queued') continue;
      run.status = 'running';
      try {
        this.writeConfig();
      } catch (err) {
        this.fail(run, err.message);
        continue;
      }
      this.launch(run, text);
    }
  }

  launch(run, text) {
    const file = this.locate();
    if (!file) {
      this.fail(run, 'Claude Code was not found. Install it, or set its path in Settings.');
      return;
    }
    // Hold the slot while the sign-in is checked, so nothing else starts and a
    // cancel in the meantime is honored. Then start only on the subscription.
    const active = { run, child: null, cancelled: false, timedOut: false, blocked: null, stderr: '', timer: null };
    this.active = active;
    this.status().then(
      (st) => {
        if (this.active !== active) return;
        if (active.cancelled) return this.finish(active, {});
        if (!st.installed || !st.logged_in || !st.subscription) return this.finish(active, { failure: st.problem ?? 'Claude Code is not ready.' });
        this.spawnRun(active, file, text);
      },
      (err) => this.finish(active, { failure: `Could not check Claude Code's sign-in: ${err.message}` }),
    );
  }

  spawnRun(active, file, text) {
    const { run } = active;
    const { model } = this.settings();
    run.model = model || null;
    run.session_id = this.conversation.session_id;
    const { command, args, shell } = commandFor(file, this.buildArgs({ model, resume: run.session_id, web: !!run.meta?.web }));
    let child;
    try {
      child = spawn(command, args, { cwd: this.workDir, env: childEnv(this.env), shell, windowsHide: true });
    } catch (err) {
      this.finish(active, { failure: `Could not start Claude Code: ${err.message}` });
      return;
    }
    active.child = child;
    active.timer = setTimeout(() => {
      this.push(run, { type: 'error', text: `Stopped after ${Math.round(this.timeoutMs / 60000)} minutes without finishing.` });
      active.timedOut = true;
      this.kill(active);
    }, this.timeoutMs);

    const state = { messageId: null, streamed: new Set() };
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return; // not one of Claude Code's JSON lines
      }
      if (!event || typeof event !== 'object') return;
      try {
        this.handle(run, event, state, active);
      } catch (err) {
        console.error('[compass] could not read a Claude Code event:', err);
      }
    });
    child.stderr.on('data', (d) => {
      active.stderr = (active.stderr + d).slice(-8000);
    });
    child.on('error', (err) => {
      const msg = err.code === 'ENOENT' ? `Claude Code was not found at ${file}.` : `Could not start Claude Code: ${err.message}`;
      this.finish(active, { failure: msg });
    });
    child.on('close', (code, signal) => this.finish(active, { code, signal }));
    child.stdin.on('error', () => {}); // the process may exit before reading stdin
    child.stdin.end(text);
  }

  handle(run, e, state, active) {
    switch (e.type) {
      case 'system':
        if (e.subtype === 'init') {
          // Second line of defense: the sign-in check passed, but Claude Code
          // started with a key that wins over the subscription (added since).
          if (OVERRIDING_KEY_SOURCES.includes(e.apiKeySource) && active && !active.blocked) {
            const method = e.apiKeySource === 'apiKeyHelper' ? 'api_key_helper' : 'api_key';
            active.blocked = `Stopped. ${billingProblem({ auth_method: method, api_provider: 'firstParty', api_key_source: e.apiKeySource }).replace(/^Compass will not start Claude: /, '')} At most its first request reached that key.`;
            this.statusCache = null;
            this.kill(active);
            break;
          }
          if (typeof e.session_id === 'string' && SESSION_ID.test(e.session_id)) run.session_id = e.session_id;
          if (run.session_id && this.conversation.run_ids.includes(run.id)) this.conversation.session_id = run.session_id;
          run.model = e.model ?? run.model;
          const ours = (e.mcp_servers ?? []).find((s) => s.name === 'compass');
          if (ours && ours.status !== 'connected') {
            this.push(run, { type: 'error', text: `The Compass tools did not start (status: ${ours.status}). Claude cannot read or change your planner.` });
          }
        }
        break;
      case 'stream_event': {
        const ev = e.event ?? {};
        if (e.parent_tool_use_id) break;
        if (ev.type === 'message_start') state.messageId = ev.message?.id ?? null;
        else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string' && ev.delta.text) {
          state.streamed.add(state.messageId);
          this.push(run, { type: 'text', text: ev.delta.text });
        }
        break;
      }
      case 'assistant': {
        if (e.parent_tool_use_id) break;
        const msg = e.message ?? {};
        for (const block of Array.isArray(msg.content) ? msg.content : []) {
          if (!block || typeof block !== 'object') continue;
          // Text normally arrives as streamed deltas. Use the full message only if it did not.
          if (block.type === 'text' && typeof block.text === 'string' && block.text && !state.streamed.has(msg.id)) {
            this.push(run, { type: 'text', text: block.text });
          }
          if (block.type === 'tool_use') {
            const name = typeof block.name === 'string' ? block.name : 'unknown tool';
            this.push(run, { type: 'tool', id: block.id, name: name.replace(/^mcp__compass__/, ''), label: toolLabel(name, block.input) });
          }
        }
        break;
      }
      case 'user': {
        if (e.parent_tool_use_id) break;
        const content = e.message?.content;
        if (!Array.isArray(content)) break;
        for (const block of content) {
          if (block?.type !== 'tool_result') continue;
          const done = { type: 'tool_done', id: block.tool_use_id, ok: !block.is_error };
          if (block.is_error) done.error = toolResultText(block.content).slice(0, 400);
          this.push(run, done);
        }
        break;
      }
      case 'result': {
        const ok = !e.is_error && e.subtype === 'success';
        run.result = {
          ok,
          text: typeof e.result === 'string' ? e.result : '',
          turns: e.num_turns ?? null,
          duration_ms: e.duration_ms ?? null,
          cost_usd: e.total_cost_usd ?? null,
          denied: (Array.isArray(e.permission_denials) ? e.permission_denials : []).map((d) => d?.tool_name).filter((n) => typeof n === 'string'),
        };
        if (run.result.denied.length) {
          this.push(run, { type: 'notice', text: `Claude tried tools Compass does not allow: ${[...new Set(run.result.denied)].join(', ')}.` });
        }
        if (!ok) {
          const raw = run.result.text || e.subtype || 'Claude Code reported an error.';
          this.push(run, { type: 'error', text: explainFailure(raw) ?? raw });
        }
        break;
      }
      default:
        break;
    }
  }

  push(run, event) {
    run.events.push(event);
  }

  fail(run, text) {
    this.push(run, { type: 'error', text });
    run.status = 'error';
    run.finished_at = new Date().toISOString();
  }

  dropQueued(run, note = 'Removed from the queue.') {
    run.status = 'cancelled';
    run.finished_at = new Date().toISOString();
    this.push(run, { type: 'notice', text: note });
    this.queue = this.queue.filter((q) => q.run !== run);
  }

  finish(active, { code, signal, failure }) {
    if (this.active !== active) return; // already finished (error and close both fire)
    clearTimeout(active.timer);
    this.active = null;
    const { run } = active;
    if (active.cancelled) {
      this.push(run, { type: 'notice', text: 'Stopped.' });
      run.status = 'cancelled';
    } else if (active.timedOut) {
      run.status = 'error';
    } else if (active.blocked) {
      this.push(run, { type: 'error', text: active.blocked });
      run.status = 'error';
    } else if (failure) {
      this.push(run, { type: 'error', text: failure });
      run.status = 'error';
    } else if (!run.result) {
      const tail = active.stderr.trim().split('\n').slice(-6).join('\n');
      const why = explainFailure(tail) ?? (tail || `Claude Code exited (${signal ?? `code ${code}`}) without an answer.`);
      this.push(run, { type: 'error', text: why });
      run.status = 'error';
    } else {
      run.status = run.result.ok ? 'done' : 'error';
    }
    run.finished_at = new Date().toISOString();
    if (run.status === 'error') this.statusCache = null; // sign-in may have changed
    this.next();
  }

  kill(active) {
    const { child } = active;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32') {
      // Kill the whole tree: with a .cmd launcher the direct child is cmd.exe.
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
      return;
    }
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 3000).unref();
  }

  cancel(id) {
    const run = this.getRunObject(id);
    if (run.status === 'queued') {
      this.dropQueued(run);
      return this.publicRun(run);
    }
    if (!this.active || this.active.run !== run) return this.publicRun(run);
    this.active.cancelled = true;
    this.kill(this.active);
    return this.publicRun(run);
  }

  /** Forgets the conversation in the panel. Claude Code keeps its own copy of the session. */
  reset() {
    for (const { run } of [...this.queue]) this.dropQueued(run);
    if (this.active) {
      this.active.cancelled = true;
      this.kill(this.active);
    }
    this.conversation = { session_id: null, run_ids: [] };
    return this.getConversation();
  }

  prune() {
    this.conversation.run_ids = this.conversation.run_ids.slice(-KEEP_RUNS);
    const keep = new Set(this.conversation.run_ids);
    for (const id of [...this.runs.keys()]) {
      if (this.runs.size <= KEEP_RUNS) break;
      if (!keep.has(id)) this.runs.delete(id);
    }
  }

  getRunObject(id) {
    const run = this.runs.get(Number(id));
    if (!run) throw new NotFoundError('assistant run', id);
    return run;
  }

  publicRun(run, after = 0) {
    const from = Math.max(0, Number(after) || 0);
    const { events, ...rest } = run;
    return { ...rest, events: events.slice(from), next: events.length };
  }

  getRun(id, after) {
    return this.publicRun(this.getRunObject(id), after);
  }

  /** Tasks Claude is planning or will plan next, so the app can show it. */
  busyTasks() {
    const runs = [this.active?.run, ...this.queue.map((q) => q.run)].filter(Boolean);
    return runs.filter((r) => r.meta?.task_id).map((r) => ({ task_id: r.meta.task_id, run_id: r.id, status: r.status }));
  }

  getConversation() {
    return {
      session_id: this.conversation.session_id,
      active_run_id: this.active?.run.id ?? null,
      queued_run_ids: this.queue.map((q) => q.run.id),
      busy_tasks: this.busyTasks(),
      runs: this.conversation.run_ids.map((id) => this.publicRun(this.runs.get(id))),
      actions: Object.entries(ASSISTANT_ACTIONS).filter(([, a]) => a.quick).map(([id, a]) => ({ id, label: a.label })),
    };
  }

  /** Stops a running message when Compass shuts down. */
  shutdown() {
    this.queue = [];
    if (this.active) {
      this.active.cancelled = true;
      this.kill(this.active);
    }
  }
}
