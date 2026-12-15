// REST routes for the web UI. Each handler receives (db, { params, query, body, assistant })
// and returns JSON-serializable data, or a promise of it.

import * as budget from './core/budget.js';
import * as goals from './core/goals.js';
import { getCalendar, monthSummary } from './core/overview.js';
import * as schedule from './core/schedule.js';
import { getSettings, updateSettings } from './core/settings.js';
import * as tasks from './core/tasks.js';
import { currentMonth } from './core/time.js';
import { claudeSetupInfo } from './claude-config.js';
import { dataVersion } from './db.js';

const bool = (v) => v === 'true' || v === '1';

export const routes = [
  ['GET', '/api/health', () => ({ ok: true, app: 'planager' })],
  ['GET', '/api/version', (db) => ({ version: dataVersion(db) })],

  ['GET', '/api/calendar', (db, { query }) => getCalendar(db, query.start, query.end)],
  ['GET', '/api/summary', (db, { query }) => monthSummary(db, query.month || currentMonth())],

  ['GET', '/api/tasks', (db, { query }) =>
    tasks.listTasks(db, { status: query.status || 'open', unscheduledOnly: bool(query.unscheduled), goalId: query.goal_id || null })],
  ['POST', '/api/tasks', (db, { body }) => tasks.createTask(db, body)],
  ['GET', '/api/tasks/:id', (db, { params }) => tasks.getTask(db, params.id)],
  ['PATCH', '/api/tasks/:id', (db, { params, body }) => tasks.updateTask(db, params.id, body)],
  ['DELETE', '/api/tasks/:id', (db, { params }) => tasks.deleteTask(db, params.id)],

  ['GET', '/api/blocks', (db, { query }) => schedule.listBlocks(db, query.start, query.end)],
  ['POST', '/api/blocks', (db, { body }) => schedule.createBlock(db, body)],
  ['PATCH', '/api/blocks/:id', (db, { params, body }) => schedule.updateBlock(db, params.id, body)],
  ['DELETE', '/api/blocks/:id', (db, { params }) => schedule.deleteBlock(db, params.id)],
  ['POST', '/api/blocks/clear', (db, { body }) =>
    schedule.removeBlocks(db, { from: body.start_date, to: body.end_date, onlyClaude: body.only_claude !== false })],
  ['GET', '/api/free-slots', (db, { query }) => schedule.findFreeSlots(db, query.start, query.end)],

  ['GET', '/api/goals', (db, { query }) => goals.listGoals(db, { status: query.status || 'all' })],
  ['POST', '/api/goals', (db, { body }) => goals.createGoal(db, body)],
  ['GET', '/api/goals/:id', (db, { params }) => goals.getGoal(db, params.id)],
  ['PATCH', '/api/goals/:id', (db, { params, body }) => goals.updateGoal(db, params.id, body)],
  ['POST', '/api/goals/:id/progress', (db, { params, body }) => goals.logGoalProgress(db, params.id, body)],
  ['DELETE', '/api/goals/:id', (db, { params }) => goals.deleteGoal(db, params.id)],

  ['GET', '/api/budget', (db, { query }) => budget.budgetSummary(db, query.month || currentMonth())],
  ['GET', '/api/categories', (db, { query }) => budget.listCategories(db, { includeArchived: bool(query.archived) })],
  ['POST', '/api/categories', (db, { body }) => budget.createCategory(db, body)],
  ['PATCH', '/api/categories/:id', (db, { params, body }) => budget.updateCategory(db, params.id, body)],
  ['DELETE', '/api/categories/:id', (db, { params }) => budget.deleteCategory(db, params.id)],
  ['GET', '/api/transactions', (db, { query }) => budget.listTransactions(db, query.month || currentMonth())],
  ['POST', '/api/transactions', (db, { body }) => budget.addTransaction(db, body)],
  ['PATCH', '/api/transactions/:id', (db, { params, body }) => budget.updateTransaction(db, params.id, body)],
  ['DELETE', '/api/transactions/:id', (db, { params }) => budget.deleteTransaction(db, params.id)],
  ['GET', '/api/bills', (db, { query }) => budget.listBills(db, query.month || currentMonth(), { includeInactive: true })],
  ['POST', '/api/bills', (db, { body }) => budget.createBill(db, body)],
  ['PATCH', '/api/bills/:id', (db, { params, body }) => budget.updateBill(db, params.id, body)],
  ['DELETE', '/api/bills/:id', (db, { params }) => budget.deleteBill(db, params.id)],
  ['POST', '/api/bills/:id/pay', (db, { params, body }) => budget.payBill(db, params.id, body)],

  ['GET', '/api/settings', (db) => getSettings(db)],
  ['PATCH', '/api/settings', (db, { body }) => updateSettings(db, body)],
  ['GET', '/api/claude-setup', (db) => claudeSetupInfo(db.file)],

  // In-app assistant (Claude Code running in the background).
  ['GET', '/api/assistant/status', (db, { assistant, query }) => assistant.status({ refresh: bool(query.refresh) })],
  ['GET', '/api/assistant/conversation', (db, { assistant }) => assistant.getConversation()],
  ['POST', '/api/assistant/conversation/reset', (db, { assistant }) => assistant.reset()],
  ['POST', '/api/assistant/runs', (db, { assistant, body }) => assistant.start(body)],
  ['GET', '/api/assistant/runs/:id', (db, { assistant, params, query }) => assistant.getRun(params.id, query.after)],
  ['POST', '/api/assistant/runs/:id/cancel', (db, { assistant, params }) => assistant.cancel(params.id)],
].map(([method, pattern, handler]) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}$`);
  return { method, re, keys, handler };
});

export function matchRoute(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(pathname);
    if (m) return { handler: r.handler, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
  }
  return null;
}
