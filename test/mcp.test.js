// End-to-end: start the real MCP server over stdio, the way Claude Desktop does.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planager-mcp-'));
const dbFile = path.join(dir, 'test.db');
const serverPath = fileURLToPath(new URL('../src/mcp.js', import.meta.url));
let client;

const call = async (name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content[0].text;
  return { isError: !!res.isError, text, data: res.isError ? null : JSON.parse(text) };
};

// A day far enough ahead that "now" never matters, on a weekday with availability.
const future = new Date();
future.setDate(future.getDate() + 14);
while (future.getDay() !== 6) future.setDate(future.getDate() + 1); // Saturday
const day = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}`;

describe('MCP server', () => {
  before(async () => {
    client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [serverPath], env: { ...process.env, PLANAGER_DB: dbFile }, stderr: 'pipe' }),
    );
  });

  after(async () => {
    await client?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists the tools and prompts', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'add_event', 'add_transaction', 'create_goal', 'create_task', 'find_free_slots', 'get_budget_summary',
      'get_planner_context', 'get_schedule', 'list_goals', 'list_tasks', 'remove_blocks', 'schedule_sessions',
      'update_block', 'update_goal_progress', 'update_task',
    ]);
    const { prompts } = await client.listPrompts();
    assert.deepEqual(prompts.map((p) => p.name).sort(), ['plan_my_tasks', 'reschedule_missed', 'weekly_review']);
    const prompt = await client.getPrompt({ name: 'plan_my_tasks', arguments: { days: '5' } });
    assert.match(prompt.messages[0].content.text, /next 5 days/);
  });

  it('runs a planning round trip', async () => {
    const ctx = await call('get_planner_context');
    assert.ok(ctx.data.availability.sat.length > 0);

    const task = await call('create_task', { title: 'Draft blog post', estimate_minutes: 120, due_date: day });
    assert.equal(task.data.needs_scheduling, true);

    const free = await call('find_free_slots', { start_date: day, end_date: day });
    const slot = free.data.days[0].free_slots[0];
    assert.ok(slot.minutes >= 120, 'default Saturday availability has a 3h morning window');

    const bad = await call('schedule_sessions', {
      sessions: [{ task_id: task.data.id, start: `${day}T07:00`, end: `${day}T08:00` }],
    });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /outside availability/);

    const startH = Number(slot.start.slice(11, 13));
    const at = (h, m = '00') => `${day}T${String(h).padStart(2, '0')}:${m}`;
    const good = await call('schedule_sessions', {
      sessions: [
        { task_id: task.data.id, start: at(startH), end: at(startH + 1), notes: 'Outline' },
        { task_id: task.data.id, start: at(startH + 1, '15'), end: at(startH + 2, '15'), notes: 'Draft' },
      ],
    });
    assert.equal(good.isError, false, good.text);
    assert.equal(good.data.created.length, 2);

    const updated = await call('update_task', { id: task.data.id, plan: '1. Outline\n2. Draft' });
    assert.equal(updated.data.remaining_minutes, 0);
    assert.equal(updated.data.plan, '1. Outline\n2. Draft');

    const sched = await call('get_schedule', { start_date: day, end_date: day });
    assert.equal(sched.data.length, 2);
    assert.equal(sched.data[0].source, 'claude');

    const cleared = await call('remove_blocks', { start_date: day, end_date: day });
    assert.equal(cleared.data.removed.length, 2);
  });

  it('logs money and reports a budget', async () => {
    const t = await call('add_transaction', { amount: '18.25', category: 'dining out', description: 'Lunch' });
    assert.equal(t.data.amount_cents, 1825);
    const unknown = await call('add_transaction', { amount: 5, category: 'Coffee' });
    assert.equal(unknown.isError, true);
    const s = await call('get_budget_summary');
    assert.equal(s.data.expense_cents, 1825);
  });
});
