// The in-app assistant, driven against a fake `claude` command.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Assistant, billingProblem, childEnv, defaultWorkDir, findClaude } from '../src/assistant.js';
import { UserError } from '../src/core/errors.js';
import { updateSettings } from '../src/core/settings.js';
import { openDb } from '../src/db.js';
import { createServer } from '../src/server.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planager-assistant-'));
let db;
let assistant;
let log;
let n = 0;

const readLog = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

function makeAssistant(extraEnv = {}) {
  return new Assistant(db, {
    workDir: path.join(dir, `work-${n}`),
    env: { ...process.env, ANTHROPIC_API_KEY: 'sk-should-not-leak', FAKE_CLAUDE_LOG: log, ...extraEnv },
  });
}

async function waitFor(id, a = assistant) {
  for (let i = 0; i < 200; i++) {
    const run = a.getRun(id);
    if (run.status !== 'running' && run.status !== 'queued') return run;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('run did not finish');
}

const textOf = (run) => run.events.filter((e) => e.type === 'text').map((e) => e.text).join('');

beforeEach(() => {
  n += 1;
  db = openDb(path.join(dir, `db-${n}.db`));
  log = path.join(dir, `log-${n}.jsonl`);
  updateSettings(db, { assistant: { claude_path: FAKE } });
  assistant = makeAssistant();
});

after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('finding Claude Code', () => {
  it('uses a configured path only if it exists', () => {
    assert.equal(findClaude({ configured: FAKE }), FAKE);
    assert.equal(findClaude({ configured: path.join(dir, 'nope', 'claude') }), null);
  });

  it('searches PATH', () => {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    fs.writeFileSync(path.join(bin, name), '');
    fs.chmodSync(path.join(bin, name), 0o755);
    assert.equal(findClaude({ env: { PATH: bin }, home: dir }), path.join(bin, name));
  });

  it('keeps API keys and cloud provider switches out of the child environment', () => {
    const env = childEnv({
      PATH: '/bin', ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'y', CLAUDE_CODE_USE_BEDROCK: '1', claude_code_use_vertex: '1', OTHER: 'z',
    });
    assert.deepEqual(env, { PATH: '/bin', OTHER: 'z' });
  });

  it('keeps its working folder next to the usual planner, old name or new', () => {
    const home = path.join(dir, 'home');
    assert.equal(defaultWorkDir(path.join(home, '.compass', 'compass.db'), home), path.join(home, '.compass', 'assistant'));
    assert.equal(defaultWorkDir(path.join(home, '.planager', 'planager.db'), home), path.join(home, '.planager', 'assistant'));
    assert.match(defaultWorkDir(path.join(dir, 'demo.db'), home), /[\\/]\.compass[\\/]assistant-[0-9a-f]{8}$/);
  });

  it('settings reject a relative claude path', () => {
    assert.throws(() => updateSettings(db, { assistant: { claude_path: 'claude' } }), UserError);
    assert.throws(() => updateSettings(db, { assistant: { model: 'sonnet; rm -rf' } }), UserError);
  });
});

describe('status', () => {
  it('reports version and sign-in', async () => {
    const s = await assistant.status();
    assert.equal(s.installed, true);
    assert.equal(s.version, '9.9.9');
    assert.equal(s.logged_in, true);
    assert.equal(s.problem, null);
  });

  it('says how to sign in when logged out', async () => {
    const s = await makeAssistant({ FAKE_CLAUDE_LOGGED_OUT: '1' }).status();
    assert.equal(s.installed, true);
    assert.equal(s.logged_in, false);
    assert.match(s.problem, /claude auth login/);
  });

  it('reports a missing install', async () => {
    updateSettings(db, { assistant: { claude_path: path.join(dir, 'missing', 'claude') } });
    const s = await assistant.status({ refresh: true });
    assert.equal(s.installed, false);
    assert.match(s.problem, /No runnable file/);
  });
});

describe('billing', () => {
  const sub = { api_provider: 'firstParty' };
  it('accepts only a Claude subscription sign-in', () => {
    assert.equal(billingProblem({ ...sub, auth_method: 'claude.ai' }), null);
    assert.equal(billingProblem({ ...sub, auth_method: 'oauth_token' }), null);
    // A stored Console key that is not in use does not count against it.
    assert.equal(billingProblem({ ...sub, auth_method: 'oauth_token', api_key_source: '/login managed key' }), null);
  });

  it('refuses keys, cloud providers and anything it does not know', () => {
    assert.match(billingProblem({ ...sub, auth_method: 'api_key', api_key_source: 'ANTHROPIC_API_KEY' }), /API key .*settings\.json/);
    assert.match(billingProblem({ ...sub, auth_method: 'api_key', api_key_source: '/login managed key' }), /Console account/);
    assert.match(billingProblem({ ...sub, auth_method: 'api_key_helper' }), /apiKeyHelper/);
    assert.match(billingProblem({ auth_method: 'third_party', api_provider: 'bedrock' }), /Amazon Bedrock/);
    assert.match(billingProblem({ auth_method: 'claude.ai', api_provider: 'vertex' }), /Google Cloud/);
    assert.match(billingProblem({ ...sub, auth_method: 'something_new' }), /cannot confirm/);
    assert.match(billingProblem({ auth_method: 'claude.ai' }), /did not say which account/);
    assert.match(billingProblem({}), /will not start Claude/);
  });

  it('reports a sign-in that bills per use as a problem', async () => {
    const s = await makeAssistant({ FAKE_AUTH_METHOD: 'api_key', FAKE_API_KEY_SOURCE: 'ANTHROPIC_API_KEY' }).status();
    assert.equal(s.logged_in, true);
    assert.equal(s.subscription, false);
    assert.match(s.problem, /API key/);
    const ok = await assistant.status();
    assert.equal(ok.subscription, true);
  });

  it('never starts a run that would bill an API key or a cloud account', async () => {
    for (const env of [
      { FAKE_AUTH_METHOD: 'api_key', FAKE_API_KEY_SOURCE: 'ANTHROPIC_API_KEY' },
      { FAKE_AUTH_METHOD: 'api_key_helper' },
      { FAKE_AUTH_METHOD: 'third_party', FAKE_API_PROVIDER: 'bedrock' },
      { FAKE_AUTH_METHOD: 'brand_new_method' },
    ]) {
      const a = makeAssistant(env);
      const first = a.start({ prompt: 'plan please' });
      const queued = a.start({ prompt: 'and this' });
      for (const id of [first.id, queued.id]) {
        const run = await waitFor(id, a);
        assert.equal(run.status, 'error', JSON.stringify(env));
        assert.match(run.events.at(-1).text, /will not start Claude/);
      }
    }
    assert.ok(!fs.existsSync(log), 'Claude Code was never run with a prompt');
  });

  it('stops a run whose first message shows an API key, before it answers', async () => {
    const a = makeAssistant({ FAKE_INIT_KEY_SOURCE: 'ANTHROPIC_API_KEY' });
    const started = Date.now();
    const run = await waitFor(a.start({ prompt: 'plan please' }).id, a);
    assert.equal(run.status, 'error');
    assert.match(run.events.at(-1).text, /^Stopped\. Claude Code found an Anthropic API key/);
    assert.equal(textOf(run), '');
    assert.ok(Date.now() - started < 4000, 'stopped right away, not after the fake would have answered');
    // The next run checks the sign-in afresh.
    assert.equal(a.statusCache, null);
  });

  it('honors a cancel that arrives while the sign-in is being checked', async () => {
    const run = assistant.start({ prompt: 'plan please' });
    assistant.cancel(run.id);
    const done = await waitFor(run.id);
    assert.equal(done.status, 'cancelled');
    assert.ok(!fs.existsSync(log), 'Claude Code was never run with a prompt');
  });
});

describe('runs', () => {
  it('streams text and tool activity, with locked-down flags', async () => {
    const started = assistant.start({ prompt: 'plan please' });
    assert.equal(started.status, 'running');
    const run = await waitFor(started.id);
    assert.equal(run.status, 'done');
    assert.equal(textOf(run), 'Let me check.Scheduled 2 sessions.');
    const tool = run.events.find((e) => e.type === 'tool');
    assert.equal(tool.label, 'Schedule 2 work sessions');
    assert.deepEqual(run.events.find((e) => e.type === 'tool_done'), { type: 'tool_done', id: 't1', ok: true });
    assert.equal(run.result.ok, true);

    const [call] = readLog();
    assert.equal(call.prompt, 'plan please');
    assert.equal(call.sawApiKey, false);
    const a = call.args;
    for (const f of ['-p', '--strict-mcp-config', '--include-partial-messages', '--disable-slash-commands']) assert.ok(a.includes(f), f);
    assert.equal(a[a.indexOf('--tools') + 1], 'Read');
    assert.equal(a[a.indexOf('--add-dir') + 1], db.filesDir);
    assert.equal(a[a.indexOf('--allowedTools') + 1], 'mcp__compass');
    assert.ok(!a.includes('WebSearch'), 'a typed message gets no web search by default');
    assert.equal(a[a.indexOf('--disallowedTools') + 1], 'WebFetch');
    assert.equal(a[a.indexOf('--permission-mode') + 1], 'dontAsk');
    assert.ok(!a.includes('--resume'));
    const mcp = JSON.parse(fs.readFileSync(a[a.indexOf('--mcp-config') + 1], 'utf8'));
    assert.equal(mcp.mcpServers.compass.env.COMPASS_DB, path.resolve(db.file));
    assert.match(fs.readFileSync(a[a.indexOf('--append-system-prompt-file') + 1], 'utf8'), /planning assistant/);
  });

  it('resumes the same session for follow-ups, and starts fresh on request', async () => {
    const first = await waitFor(assistant.start({ prompt: 'one' }).id);
    await waitFor(assistant.start({ prompt: 'two' }).id);
    await waitFor(assistant.start({ prompt: 'three', new_conversation: true }).id);
    const [a, b, c] = readLog().map((l) => l.args);
    assert.ok(!a.includes('--resume'));
    assert.equal(b[b.indexOf('--resume') + 1], first.session_id);
    assert.ok(!c.includes('--resume'));
    assert.equal(assistant.getConversation().runs.length, 1);
  });

  it('does not carry a stopped run\'s session into a new chat', async () => {
    const old = assistant.start({ prompt: 'HANG' });
    assistant.reset();
    // Claude Code's init event for the old run can arrive after the reset.
    assistant.handle(assistant.getRunObject(old.id), { type: 'system', subtype: 'init', session_id: 'old-session' }, { streamed: new Set() });
    assert.equal(assistant.getConversation().session_id, null);
    await waitFor(old.id);
    await waitFor(assistant.start({ prompt: 'fresh' }).id);
    assert.ok(!readLog().at(-1).args.includes('--resume'));
  });

  it('does not leave a run stuck when its folder cannot be written', () => {
    const blocker = path.join(dir, `file-${n}`);
    fs.writeFileSync(blocker, '');
    const a = new Assistant(db, { workDir: path.join(blocker, 'sub'), env: process.env });
    assert.throws(() => a.start({ prompt: 'x' }), /Could not prepare/);
    assert.equal(a.getConversation().runs.length, 0);
    assert.equal(a.getConversation().active_run_id, null);
  });

  it('passes the model setting', async () => {
    updateSettings(db, { assistant: { model: 'sonnet' } });
    await waitFor(assistant.start({ prompt: 'hi' }).id);
    const [{ args }] = readLog();
    assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
  });

  it('runs quick actions with a label instead of the long prompt', async () => {
    const run = await waitFor(assistant.start({ action: 'plan_week' }).id);
    assert.equal(run.label, 'Plan my week');
    assert.equal(run.prompt, null);
    assert.match(readLog()[0].prompt, /next 7 days/);
    assert.throws(() => assistant.start({ action: 'nope' }), UserError);
  });

  it('queues messages sent while Claude is busy, and Stop ends the running one', async () => {
    const run = assistant.start({ prompt: 'HANG' });
    try {
      const second = assistant.start({ prompt: 'again' });
      const third = assistant.start({ prompt: 'and again' });
      assert.equal(second.status, 'queued');
      assert.deepEqual(assistant.getConversation().queued_run_ids, [second.id, third.id]);
      assert.equal(assistant.cancel(third.id).status, 'cancelled');
      await new Promise((r) => setTimeout(r, 300));
      assistant.cancel(run.id);
      const done = await waitFor(run.id);
      assert.equal(done.status, 'cancelled');
      assert.match(textOf(done), /Thinking/);
      // The queued message starts once the first one stops, in the same conversation.
      const after = await waitFor(second.id);
      assert.equal(after.status, 'done');
      assert.equal(readLog().length, 2);
      assert.equal(assistant.getRun(third.id).status, 'cancelled');
      assert.equal(assistant.getConversation().active_run_id, null);
    } finally {
      assistant.shutdown();
    }
  });

  it('plans one task with its id and shows the task as busy', async () => {
    const { createTask } = await import('../src/core/tasks.js');
    const task = createTask(db, { title: 'Write report', due_date: '2030-01-10' });
    const blocker = assistant.start({ prompt: 'HANG' });
    try {
      const run = assistant.start({ action: 'plan_task', params: { task_id: task.id } });
      assert.equal(run.label, 'Plan: Write report');
      assert.deepEqual(assistant.getConversation().busy_tasks.map((b) => [b.task_id, b.status]), [[task.id, 'queued']]);
      assert.throws(() => assistant.start({ action: 'plan_task', params: { task_id: 9999 } }), /not found/i);
      assert.throws(() => assistant.start({ action: 'plan_task', params: {} }), UserError);
      assistant.cancel(blocker.id);
      await waitFor(run.id);
      assert.ok(readLog().at(-1).prompt.startsWith(`Plan task ${task.id} in Compass`));
      assert.deepEqual(assistant.getConversation().busy_tasks, []);
    } finally {
      assistant.shutdown();
    }
  });

  it('gives web search to budget estimates by default, and follows the setting', async () => {
    const webArgs = (args) => ({
      tools: args[args.indexOf('--tools') + 1],
      allowed: args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--disallowedTools')),
    });
    const est = await waitFor(assistant.start({ action: 'estimate_budget' }).id);
    assert.equal(est.meta.web, true);
    let call = readLog().at(-1);
    assert.deepEqual(webArgs(call.args), { tools: 'Read,WebSearch', allowed: ['mcp__compass', 'WebSearch'] });
    assert.match(call.prompt, /at least three different sources/);
    assert.match(call.prompt, /plain average/);

    await waitFor(assistant.start({ action: 'plan_week' }).id);
    assert.deepEqual(webArgs(readLog().at(-1).args), { tools: 'Read', allowed: ['mcp__compass'] });

    updateSettings(db, { assistant: { web_search: 'off' } });
    await waitFor(assistant.start({ action: 'estimate_budget' }).id);
    call = readLog().at(-1);
    assert.deepEqual(webArgs(call.args), { tools: 'Read', allowed: ['mcp__compass'] });
    assert.match(call.prompt, /no web access/);

    updateSettings(db, { assistant: { web_search: 'always' } });
    await waitFor(assistant.start({ prompt: 'what does a bus pass cost here?' }).id);
    assert.deepEqual(webArgs(readLog().at(-1).args), { tools: 'Read,WebSearch', allowed: ['mcp__compass', 'WebSearch'] });

    assert.throws(() => updateSettings(db, { assistant: { web_search: 'sometimes' } }), UserError);
    assert.ok(readLog().every((c) => !c.args.includes('WebFetch') || c.args[c.args.indexOf('WebFetch') - 1] === '--disallowedTools'));
  });

  it('explains sign-in failures and crashes', async () => {
    const auth = await waitFor(assistant.start({ prompt: 'FAIL_AUTH' }).id);
    assert.equal(auth.status, 'error');
    assert.match(auth.events.at(-1).text, /claude auth login/);
    const crash = await waitFor(assistant.start({ prompt: 'CRASH' }).id);
    assert.equal(crash.status, 'error');
    assert.match(crash.events.at(-1).text, /something broke/);
  });

  it('keeps a good answer when Claude Code also prints junk', async () => {
    const run = await waitFor(assistant.start({ prompt: 'MALFORMED' }).id);
    assert.equal(run.status, 'done', JSON.stringify(run.events));
    assert.equal(run.result.text, 'Still fine.');
    assert.deepEqual(run.result.denied, []);
    assert.equal(textOf(run), 'Still fine.');
    assert.ok(run.events.every((e) => e.type !== 'text' || typeof e.text === 'string'));
    // The fake sends a good init line, then one with a shell-looking session id.
    // Only the plain id is kept for --resume.
    assert.match(assistant.getConversation().session_id, /^[\w-]+$/);
    const follow = await waitFor(assistant.start({ prompt: 'Next' }).id);
    assert.equal(follow.status, 'done');
    const args = readLog().at(-1).args;
    assert.match(args[args.indexOf('--resume') + 1], /^[\w-]+$/);
  });

  it('times out a run that never finishes', async () => {
    const a = new Assistant(db, { workDir: path.join(dir, `work-t${n}`), timeoutMs: 200, env: process.env });
    const run = await waitFor(a.start({ prompt: 'HANG' }).id, a);
    assert.equal(run.status, 'error');
    assert.equal(run.events.filter((e) => e.type === 'error').length, 1);
    assert.match(run.events.at(-1).text, /Stopped after/);
  });

  it('pages events with after', async () => {
    const run = await waitFor(assistant.start({ prompt: 'x' }).id);
    const page = assistant.getRun(run.id, 2);
    assert.equal(page.next, run.events.length);
    assert.equal(page.events.length, run.events.length - 2);
  });
});

describe('HTTP routes', () => {
  it('starts and polls a run over the API', async () => {
    // The Host check needs the port up front, so find a free one first.
    const probe = net.createServer();
    await new Promise((r) => probe.listen(0, '127.0.0.1', r));
    const { port } = probe.address();
    await new Promise((r) => probe.close(r));
    const real = createServer(db, port, { assistant });
    await new Promise((r) => real.listen(port, '127.0.0.1', r));
    const base = `http://127.0.0.1:${port}`;
    try {
      const status = await (await fetch(`${base}/api/assistant/status`)).json();
      assert.equal(status.version, '9.9.9');
      const res = await fetch(`${base}/api/assistant/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'over http' }),
      });
      const started = await res.json();
      assert.equal(res.status, 200);
      let run;
      for (let i = 0; i < 100; i++) {
        run = await (await fetch(`${base}/api/assistant/runs/${started.id}`)).json();
        if (run.status !== 'running') break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(run.status, 'done');
      const convo = await (await fetch(`${base}/api/assistant/conversation`)).json();
      assert.equal(convo.runs.length, 1);
      assert.ok(convo.actions.some((a) => a.id === 'weekly_review'));
      const bad = await fetch(`${base}/api/assistant/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(bad.status, 400);
    } finally {
      await new Promise((r) => real.close(r));
    }
  });
});
