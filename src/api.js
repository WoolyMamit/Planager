// REST routes for the web UI. Each handler receives (db, { params, query, body, assistant, chores, canvas, desktop })
// and returns JSON-serializable data. One that changes the planner runs inside a
// transaction. A route marked `free` does not, and may return a promise.

import * as breaks from './core/breaks.js';
import * as budget from './core/budget.js';
import { newsSeen, setCourse } from './core/canvas.js';
import { UserError } from './core/errors.js';
import * as files from './core/files.js';
import * as images from './core/images.js';
import * as projects from './core/projects.js';
import * as map from './core/map.js';
import * as recurring from './core/recurring.js';
import { getCalendar, monthSummary } from './core/overview.js';
import * as planning from './core/planning.js';
import * as schedule from './core/schedule.js';
import { search } from './core/search.js';
import * as semesters from './core/semesters.js';
import { getSettings, updateSettings } from './core/settings.js';
import * as tasks from './core/tasks.js';
import { currentMonth } from './core/time.js';
import { dataVersion } from './db.js';
import { isThere, listBackups, restoreBackup } from './restore.js';

const bool = (v) => v === 'true' || v === '1';

const backupsNow = async (db) => listBackups(db, { there: await isThere(getSettings(db).backup.folder) });

/** What only the desktop app can do: its window, the tray, a folder picker. In a browser these say so. */
const needsDesktop = (fn) => (db, ctx) => {
  if (!ctx.desktop) throw new UserError('Only the desktop app can do that.');
  return fn(ctx.desktop, ctx.body);
};

function decodeParam(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new UserError('malformed %-escape in the URL');
  }
}

export const routes = [
  // `tray` is true when the window is closed and nothing is going on, so an update may close the app (src/update.js).
  ['GET', '/api/health', (db, { desktop, assistant }) => ({ ok: true, app: 'compass', ...(desktop?.inTray() && !assistant?.active ? { tray: true } : {}) })],
  // `canvas` counts looks at Canvas that changed something. The version only sees changes from other programs.
  ['GET', '/api/version', (db, { canvas }) => ({ version: dataVersion(db), canvas: canvas?.changes ?? 0 })],

  ['GET', '/api/calendar', (db, { query }) => getCalendar(db, query.start, query.end)],
  ['GET', '/api/search', (db, { query }) => search(db, query.q, { limit: query.limit === undefined ? 5 : Number(query.limit) })],
  ['GET', '/api/summary', (db, { query }) => monthSummary(db, query.month || currentMonth())],

  ['GET', '/api/tasks', (db, { query }) =>
    tasks.listTasks(db, { status: query.status || 'open', unscheduledOnly: bool(query.unscheduled), projectId: query.project_id || null, limit: query.limit })],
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
  // Find time: a proposal, and booking what was accepted of it.
  ['GET', '/api/tasks/:id/find-time', (db, { params, query }) => planning.proposeSessions(db, params.id, { minutes: query.minutes, spread: bool(query.spread) })],
  ['POST', '/api/tasks/:id/sessions', (db, { params, body }) => planning.bookSessions(db, params.id, body.sessions, { instead: body.instead })],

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
  ['POST', '/api/blocks/:id/finish', (db, { params }) => planning.finishNow(db, params.id)],
  ['GET', '/api/blocks/:id/next-slot', (db, { params }) => planning.nextSlotFor(db, params.id)],
  ['POST', '/api/blocks/:id/again', (db, { params, body }) => planning.bookAgain(db, params.id, body)],
  // Running late: what the rest of today would look like, and moving it that way.
  ['GET', '/api/late', (db, { query }) => planning.lateProposal(db, { minutes: query.minutes ?? 30 })],
  ['POST', '/api/late', (db, { body }) => planning.applyMoves(db, body.moves)],
  ['GET', '/api/free-slots', (db, { query }) => schedule.findFreeSlots(db, query.start, query.end)],

  ['GET', '/api/breaks', (db) => breaks.listBreaks(db)],
  ['POST', '/api/breaks', (db, { body }) => breaks.createBreak(db, body)],
  ['PATCH', '/api/breaks/:id', (db, { params, body }) => breaks.updateBreak(db, params.id, body)],
  ['DELETE', '/api/breaks/:id', (db, { params }) => breaks.deleteBreak(db, params.id)],
  ['GET', '/api/semesters', (db) => semesters.listSemesters(db)],
  ['POST', '/api/semesters', (db, { body }) => semesters.saveSemester(db, null, body)],
  ['GET', '/api/semesters/:id', (db, { params }) => semesters.getSemester(db, params.id)],
  ['PATCH', '/api/semesters/:id', (db, { params, body }) => semesters.saveSemester(db, params.id, body)],
  ['DELETE', '/api/semesters/:id', (db, { params }) => semesters.deleteSemester(db, params.id)],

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

  // Canvas: the connection, looking now, which course goes where, and what is new. No answer holds the address.
  ['GET', '/api/canvas', (db, { canvas }) => canvas.status()],
  ['POST', '/api/canvas/connect', async (db, { canvas, body }) => {
    const found = await canvas.connect(body.address);
    return { ...canvas.status(), found };
  }, { free: true }],
  ['POST', '/api/canvas/check', async (db, { canvas }) => {
    const found = await canvas.check();
    return { ...canvas.status(), found };
  }, { free: true }],
  ['DELETE', '/api/canvas', (db, { canvas }) => canvas.disconnect()],
  ['PATCH', '/api/canvas/courses/:id', (db, { canvas, params, body }) => ({ ...setCourse(db, params.id, body), ...canvas.status() })],
  ['POST', '/api/canvas/seen', (db) => newsSeen(db)],

  ['GET', '/api/backups', (db) => backupsNow(db)],
  ['POST', '/api/backups', async (db, { chores }) => {
    const { missed, second } = await chores.backup({ now: true });
    return { ...(await backupsNow(db)), missed: [...new Set([...(missed ?? []), ...(second?.missed ?? [])])] };
  }, { free: true }],
  ['POST', '/api/backups/restore', (db, { body, assistant }) => {
    if (assistant?.active) throw new UserError('Claude is still working on a reply. Wait for it or press Stop, then restore.');
    return restoreBackup(db, body);
  }, { free: true }],

  // The desktop app: what it can do here, and asking it to.
  ['GET', '/api/desktop', (db, { desktop }) => desktop?.status() ?? { desktop: false }],
  ['POST', '/api/desktop/reminder', needsDesktop((desktop) => desktop.showExample()), { free: true }],
  ['POST', '/api/desktop/folder', needsDesktop((desktop, body) => desktop.pickFolder(body)), { free: true }],
  ['POST', '/api/desktop/login', needsDesktop((desktop, body) => desktop.openAtLogin(!!body.on)), { free: true }],
  ['POST', '/api/desktop/quit', needsDesktop((desktop) => desktop.quitFromTray()), { free: true }],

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
  return { method, pattern, re, keys, handler, raw: !!opts.raw, free: !!opts.free };
});

export function matchRoute(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(pathname);
    if (m) return { handler: r.handler, raw: r.raw, free: r.free, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeParam(m[i + 1])])) };
  }
  return null;
}
