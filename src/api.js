// REST routes for the web UI. Each handler receives (db, { params, query, body, assistant })
// and returns JSON-serializable data, or a promise of it.

import * as budget from './core/budget.js';
import { UserError } from './core/errors.js';
import * as files from './core/files.js';
import * as images from './core/images.js';
import * as projects from './core/projects.js';
import * as map from './core/map.js';
import * as recurring from './core/recurring.js';
import { getCalendar, monthSummary } from './core/overview.js';
import * as schedule from './core/schedule.js';
import { search } from './core/search.js';
import { getSettings, updateSettings } from './core/settings.js';
import * as tasks from './core/tasks.js';
import { currentMonth } from './core/time.js';
import { claudeSetupInfo } from './claude-config.js';
import { dataVersion } from './db.js';

const bool = (v) => v === 'true' || v === '1';

function decodeParam(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new UserError('malformed %-escape in the URL');
  }
}

export const routes = [
  ['GET', '/api/health', () => ({ ok: true, app: 'compass' })],
  ['GET', '/api/version', (db) => ({ version: dataVersion(db) })],

  ['GET', '/api/calendar', (db, { query }) => getCalendar(db, query.start, query.end)],
  ['GET', '/api/search', (db, { query }) => search(db, query.q, { limit: query.limit === undefined ? 5 : Number(query.limit) })],
  ['GET', '/api/summary', (db, { query }) => monthSummary(db, query.month || currentMonth())],

  ['GET', '/api/tasks', (db, { query }) =>
    tasks.listTasks(db, { status: query.status || 'open', unscheduledOnly: bool(query.unscheduled), projectId: query.project_id || null })],
  ['POST', '/api/tasks', (db, { body }) => tasks.createTask(db, body)],
  ['GET', '/api/tasks/:id', (db, { params }) => tasks.getTask(db, params.id)],
  ['PATCH', '/api/tasks/:id', (db, { params, body }) => tasks.updateTask(db, params.id, body)],
  ['DELETE', '/api/tasks/:id', (db, { params }) => tasks.deleteTask(db, params.id)],
  ['GET', '/api/tasks/:id/files', (db, { params }) => files.listTaskFiles(db, params.id)],
  // Raw upload: the body is the file, its name is in ?name=.
  ['POST', '/api/tasks/:id/files', (db, { params, query, raw, headers }) =>
    files.addTaskFile(db, params.id, { name: query.name, data: raw, mime: headers['x-file-type'] }), { raw: true }],
  ['DELETE', '/api/files/:id', (db, { params }) => files.deleteTaskFile(db, params.id)],
  // Pictures for the banner and project cards. GET /api/images/<name> is served by server.js.
  ['POST', '/api/images', (db, { raw }) => images.saveImage(db, raw), { raw: true }],
  ['GET', '/api/estimation-history', (db) => tasks.estimationHistory(db)],

  ['GET', '/api/recurring', (db) => recurring.listRecurring(db)],
  ['POST', '/api/recurring', (db, { body }) => recurring.createRecurring(db, body)],
  ['GET', '/api/recurring/:id', (db, { params }) => recurring.getRecurring(db, params.id)],
  ['PATCH', '/api/recurring/:id', (db, { params, body }) => recurring.updateRecurring(db, params.id, body)],
  ['DELETE', '/api/recurring/:id', (db, { params }) => recurring.deleteRecurring(db, params.id)],
  ['POST', '/api/recurring/:id/skip', (db, { params, body }) => recurring.skipOccurrence(db, params.id, body.date, { restore: !!body.restore })],

  ['GET', '/api/blocks', (db, { query }) => schedule.listBlocks(db, query.start, query.end)],
  ['POST', '/api/blocks', (db, { body }) => schedule.createBlock(db, body)],
  ['PATCH', '/api/blocks/:id', (db, { params, body }) => schedule.updateBlock(db, params.id, body)],
  ['DELETE', '/api/blocks/:id', (db, { params }) => schedule.deleteBlock(db, params.id)],
  ['GET', '/api/sessions/unconfirmed', (db) => schedule.unconfirmedSessions(db, { openTasksOnly: true })],
  ['POST', '/api/blocks/clear', (db, { body }) =>
    schedule.removeBlocks(db, { from: body.start_date, to: body.end_date, onlyClaude: body.only_claude !== false })],
  ['GET', '/api/free-slots', (db, { query }) => schedule.findFreeSlots(db, query.start, query.end)],

  ['GET', '/api/projects', (db, { query }) => projects.listProjects(db, { status: query.status || 'all' })],
  ['POST', '/api/projects', (db, { body }) => projects.createProject(db, body)],
  ['GET', '/api/projects/:id', (db, { params }) => projects.getProject(db, params.id)],
  ['PATCH', '/api/projects/:id', (db, { params, body }) => projects.updateProject(db, params.id, body)],
  ['POST', '/api/projects/:id/progress', (db, { params, body }) => projects.logProjectProgress(db, params.id, body)],
  ['POST', '/api/projects/:id/checkins', (db, { params, body }) => projects.addCheckin(db, params.id, body)],
  ['DELETE', '/api/checkins/:id', (db, { params }) => projects.deleteCheckin(db, params.id)],
  ['DELETE', '/api/projects/:id', (db, { params }) => projects.deleteProject(db, params.id)],

  ['GET', '/api/budget', (db, { query }) => budget.budgetSummary(db, query.month || currentMonth())],
  ['GET', '/api/categories', (db, { query }) => budget.listCategories(db, { includeArchived: bool(query.archived) })],
  ['POST', '/api/categories', (db, { body }) => budget.createCategory(db, body)],
  ['PATCH', '/api/categories/:id', (db, { params, body }) => budget.updateCategory(db, params.id, body)],
  ['DELETE', '/api/categories/:id', (db, { params }) => budget.deleteCategory(db, params.id)],
  ['GET', '/api/transactions', (db, { query }) =>
    budget.listTransactions(db, query.month || currentMonth(), { uncategorized: bool(query.uncategorized), search: query.q || undefined })],
  ['POST', '/api/transactions/categorize', (db, { body }) => budget.categorizeTransactions(db, body.items)],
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

  // The map of you: Claude's notes about you, and its changes to them.
  ['GET', '/api/map', (db) => map.mapStatus(db)],
  ['GET', '/api/map/changes/:id', (db, { params }) => map.getChange(db, params.id)],
  ['POST', '/api/map/changes/:id/undo', (db, { params }) => map.undoChange(db, params.id)],

  // In-app assistant (Claude Code running in the background).
  ['GET', '/api/assistant/status', (db, { assistant, query }) => assistant.status({ refresh: bool(query.refresh) })],
  ['GET', '/api/assistant/conversation', (db, { assistant }) => assistant.getConversation()],
  ['POST', '/api/assistant/conversation/reset', (db, { assistant }) => assistant.reset()],
  ['POST', '/api/assistant/runs', (db, { assistant, body }) => assistant.start(body)],
  ['GET', '/api/assistant/runs/:id', (db, { assistant, params, query }) => assistant.getRun(params.id, query.after)],
  ['POST', '/api/assistant/runs/:id/cancel', (db, { assistant, params }) => assistant.cancel(params.id)],
].map(([method, pattern, handler, opts = {}]) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}$`);
  return { method, re, keys, handler, raw: !!opts.raw };
});

export function matchRoute(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(pathname);
    if (m) return { handler: r.handler, raw: r.raw, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeParam(m[i + 1])])) };
  }
  return null;
}
