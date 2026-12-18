#!/usr/bin/env node
// Stands in for the real `claude` command in tests. It prints the same kinds
// of stream-json lines Claude Code does. What it does depends on the prompt:
//   FAIL_AUTH  result event with a sign-in error
//   CRASH      exit 2 with stderr text and no result
//   HANG       start answering, then never finish (for cancel tests)
//   MALFORMED  junk and wrongly typed events around a good answer
//   anything else: one tool call, then a short answer
// FAKE_CLAUDE_LOG, if set, gets one JSON line per run: the args and whether an
// API key reached the process.
// FAKE_AUTH_METHOD, FAKE_API_PROVIDER and FAKE_API_KEY_SOURCE change what
// "auth status" reports. FAKE_INIT_KEY_SOURCE puts an apiKeySource in the
// run's first message, the way a real run started on an API key does.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';

const args = process.argv.slice(2);
const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

if (args[0] === '--version') {
  console.log('9.9.9 (Claude Code)');
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  const loggedIn = !process.env.FAKE_CLAUDE_LOGGED_OUT;
  console.log(JSON.stringify({
    loggedIn,
    authMethod: loggedIn ? (process.env.FAKE_AUTH_METHOD ?? 'claude.ai') : 'none',
    apiProvider: process.env.FAKE_API_PROVIDER ?? 'firstParty',
    ...(process.env.FAKE_API_KEY_SOURCE ? { apiKeySource: process.env.FAKE_API_KEY_SOURCE } : {}),
  }));
  process.exit(loggedIn ? 0 : 1);
}

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;

const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
if (process.env.FAKE_CLAUDE_LOG) {
  fs.appendFileSync(
    process.env.FAKE_CLAUDE_LOG,
    `${JSON.stringify({ args, prompt, sawApiKey: 'ANTHROPIC_API_KEY' in process.env, cwd: process.cwd() })}\n`,
  );
}

const sessionId = flag('--resume') ?? randomUUID();
out({
  type: 'system', subtype: 'init', session_id: sessionId, model: flag('--model') ?? 'claude-test',
  apiKeySource: process.env.FAKE_INIT_KEY_SOURCE ?? 'none', mcp_servers: [{ name: 'planager', status: 'connected' }],
});
// A real run would now call the API. Give the parent time to stop us first.
if (process.env.FAKE_INIT_KEY_SOURCE) await new Promise((r) => setTimeout(r, 5000));

function message(id, blocks) {
  out({ type: 'stream_event', event: { type: 'message_start', message: { id, role: 'assistant', content: [] } } });
  for (const b of blocks) {
    if (b.type === 'text') {
      for (const piece of b.pieces) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } } });
    }
  }
  out({ type: 'assistant', message: { id, role: 'assistant', content: blocks.map((b) => (b.type === 'text' ? { type: 'text', text: b.pieces.join('') } : b)) } });
  out({ type: 'stream_event', event: { type: 'message_stop' } });
}

if (prompt.includes('CRASH')) {
  process.stderr.write('something broke inside the fake\n');
  process.exit(2);
}
if (prompt.includes('FAIL_AUTH')) {
  out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', session_id: sessionId, num_turns: 1 });
  process.exit(1);
}
if (prompt.includes('MALFORMED')) {
  out({ type: 'system', subtype: 'init', session_id: '" & calc & "', mcp_servers: [] });
  process.stdout.write('not json\nnull\n[1]\n{"type":"assistant","message":{"content":"text"}}\n');
  out({ type: 'assistant', message: { id: 'm0', content: [null, { type: 'tool_use' }, { type: 'text', text: { not: 'text' } }] } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 42 } } });
  out({ type: 'user', message: { content: [null, { type: 'tool_result', is_error: true, content: [null] }] } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Still fine.' } } });
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Still fine.', permission_denials: 'none' }));
  process.exit(0);
}
if (prompt.includes('HANG')) {
  out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Thinking about it' } } });
  setInterval(() => {}, 1000);
} else {
  message('m1', [
    { type: 'text', pieces: ['Let me ', 'check.'] },
    { type: 'tool_use', id: 't1', name: 'mcp__planager__schedule_sessions', input: { sessions: [{}, {}] } },
  ]);
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '{"ok":true}' }] }] } });
  message('m2', [{ type: 'text', pieces: ['Scheduled ', '2 sessions.'] }]);
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Scheduled 2 sessions.', session_id: sessionId, num_turns: 2, duration_ms: 5, total_cost_usd: 0.001, permission_denials: [] });
}
