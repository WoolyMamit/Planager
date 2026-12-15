#!/usr/bin/env node
// Fills a database with sample data so you can try Planager.
//   PLANAGER_DB=./demo.db npm run demo-data
// Refuses to touch a database that already has tasks.

import { openDb } from '../src/db.js';
import { addTransaction, createBill, payBill, updateCategory, listCategories } from '../src/core/budget.js';
import { createGoal, logGoalProgress } from '../src/core/goals.js';
import { createBlock, scheduleSessions, findFreeSlots } from '../src/core/schedule.js';
import { createTask, updateTask } from '../src/core/tasks.js';
import { addDays, currentMonth, todayLocal } from '../src/core/time.js';

const db = openDb();
if (db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n > 0) {
  console.error(`${db.file} already has tasks. Point PLANAGER_DB at a new file to seed demo data.`);
  process.exit(1);
}

const today = todayLocal();
const month = currentMonth();
const d = (n) => addDays(today, n);

const site = createGoal(db, { title: 'Launch portfolio site', description: 'Get freelance leads by February', target_date: d(40) });
const fund = createGoal(db, { title: 'Emergency fund', kind: 'numeric', target_value: 5000, unit: 'USD', target_date: d(150) });
logGoalProgress(db, fund.id, { set: 1850 });
createGoal(db, { title: 'Run 100 miles this quarter', kind: 'numeric', target_value: 100, unit: 'miles', current_value: 34 });

const t1 = createTask(db, { title: 'Write case study: checkout redesign', estimate_minutes: 180, due_date: d(6), priority: 1, goal_id: site.id });
createTask(db, { title: 'Pick a domain and hosting', estimate_minutes: 45, due_date: d(3), goal_id: site.id });
createTask(db, { title: 'Collect three testimonials', estimate_minutes: 60, goal_id: site.id });
createTask(db, { title: 'File quarterly estimated taxes', estimate_minutes: 90, due_date: d(9), priority: 1 });
createTask(db, { title: 'Renew passport', due_date: d(20), priority: 3 });
createTask(db, { title: 'Clean out garage', estimate_minutes: 240, priority: 4 });
const done = createTask(db, { title: 'Book dentist appointment', estimate_minutes: 15 });
updateTask(db, done.id, { status: 'done' });

createBlock(db, { kind: 'event', title: 'Dinner with Sam', start: `${d(1)}T19:00`, end: `${d(1)}T21:00` });
createBlock(db, { kind: 'event', title: 'Dentist', start: `${d(4)}T10:00`, end: `${d(4)}T11:00` });

// A couple of sessions "Claude" planned for the first task.
const free = findFreeSlots(db, d(1), d(6)).days.flatMap((day) => day.free_slots).filter((s) => s.minutes >= 90);
if (free.length >= 2) {
  const plus = (dt, m) => {
    const [h, mi] = dt.slice(11).split(':').map(Number);
    const t = h * 60 + mi + m;
    return `${dt.slice(0, 11)}${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  scheduleSessions(db, [
    { task_id: t1.id, start: free[0].start, end: plus(free[0].start, 90), notes: 'Outline the problem, constraints, and results; pull screenshots.' },
    { task_id: t1.id, start: free[1].start, end: plus(free[1].start, 90), notes: 'Write the full draft and send to a friend for feedback.' },
  ]);
  updateTask(db, t1.id, {
    plan: '1. Session 1: outline problem / approach / results, gather screenshots and metrics.\n2. Session 2: write the draft, then ask for feedback.\nRemaining polish fits in 15 minutes after feedback.',
  });
}

const cat = Object.fromEntries(listCategories(db).map((c) => [c.name, c.id]));
updateCategory(db, cat.Groceries, { monthly_limit: 450 });
updateCategory(db, cat['Dining out'], { monthly_limit: 150 });
updateCategory(db, cat.Entertainment, { monthly_limit: 80 });
updateCategory(db, cat.Transportation, { monthly_limit: 200 });
updateCategory(db, cat.Housing, { monthly_limit: 1650 });
updateCategory(db, cat.Utilities, { monthly_limit: 180 });
const rent = createBill(db, { name: 'Rent', amount: 1650, due_day: 1, category: 'Housing' });
createBill(db, { name: 'Phone', amount: 45, due_day: 18, category: 'Utilities' });
createBill(db, { name: 'Internet', amount: 60, due_day: 22, category: 'Utilities' });
payBill(db, rent.id, { month });

const first = `${month}-01`;
const inMonth = (n) => {
  const day = addDays(first, n);
  return day <= today ? day : today;
};
addTransaction(db, { amount: 3200, category: 'Income', date: inMonth(0), description: 'Paycheck' });
addTransaction(db, { amount: 86.4, category: 'Groceries', date: inMonth(1), description: 'Weekly shop' });
addTransaction(db, { amount: 112.15, category: 'Groceries', date: inMonth(7), description: 'Weekly shop' });
addTransaction(db, { amount: 64, category: 'Dining out', date: inMonth(4), description: 'Birthday dinner' });
addTransaction(db, { amount: 48.5, category: 'Transportation', date: inMonth(5), description: 'Gas' });
addTransaction(db, { amount: 95, category: 'Entertainment', date: inMonth(9), description: 'Concert tickets' });
addTransaction(db, { amount: 23.8, category: 'Dining out', date: inMonth(12), description: 'Lunch' });

console.log(`Demo data written to ${db.file}`);
