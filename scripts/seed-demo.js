#!/usr/bin/env node
// Fills a database with sample data so you can try Compass.
//   COMPASS_DB=./demo.db npm run demo-data
// Refuses to touch a database that already has tasks.

import { openDb } from '../src/db.js';
import { addTransaction, createBill, payBill, setEstimates } from '../src/core/budget.js';
import { addCheckin, createProject, logProjectProgress } from '../src/core/projects.js';
import { createRecurring } from '../src/core/recurring.js';
import { createBlock, findFreeSlots, scheduleSessions, updateBlock } from '../src/core/schedule.js';
import { updateSettings } from '../src/core/settings.js';
import { createTask, updateTask } from '../src/core/tasks.js';
import { addDays, currentMonth, todayLocal, weekdayKey } from '../src/core/time.js';

const db = openDb();
if (db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n > 0) {
  console.error(`${db.file} already has tasks. Point COMPASS_DB at a new file to seed demo data.`);
  process.exit(1);
}

const today = todayLocal();
const month = currentMonth();
const d = (n) => addDays(today, n);

updateSettings(db, {
  budget_profile: { location: 'Columbus, Ohio, USA', monthly_income: 4800, household: '1 adult, 1 cat, one car', notes: 'Cook most nights. Drive to the office three days a week.' },
});

// A fixed schedule: office days and a weekly class.
createRecurring(db, { title: 'Office', freq: 'weekly', weekdays: ['mon', 'tue', 'thu'], start_time: '09:00', end_time: '17:00', start_date: d(-30) });
createRecurring(db, { title: 'Pottery class', freq: 'weekly', weekdays: ['wed'], start_time: '18:30', end_time: '20:00', start_date: d(-30) });
createRecurring(db, { title: 'Pay bills and review budget', freq: 'monthly', month_week: -1, month_weekday: 'sun', start_time: '10:00', end_time: '10:45', start_date: d(-30) });

const site = createProject(db, { title: 'Launch portfolio site', description: 'Get freelance leads by spring. Three solid case studies beat ten thin ones.', target_date: d(40) });
const spanish = createProject(db, { title: 'Get comfortable speaking Spanish', description: 'Hold a 20 minute conversation without switching to English. No finish line, just steady practice.' });
addCheckin(db, spanish.id, { note: 'Ordered dinner entirely in Spanish. Froze on the bill.', date: d(-9) });
addCheckin(db, spanish.id, { note: 'Two conversation sessions this week. Past tense still shaky.', date: d(-2) });
const fund = createProject(db, { title: 'Emergency fund', target_value: 5000, unit: 'USD', target_date: d(150) });
logProjectProgress(db, fund.id, { set: 1850 });

const t1 = createTask(db, {
  title: 'Write case study: checkout redesign',
  description: 'Write the checkout redesign case study for the portfolio site.\n\n- Problem, constraints, what I tried, results\n- Use the before/after screenshots\n- About 1200 words, plain language',
  estimate_minutes: 180, due_date: d(6), priority: 1, project_id: site.id,
});
createTask(db, { title: 'Pick a domain and hosting', description: 'Compare two or three hosts. Static site, custom domain, HTTPS.', estimate_minutes: 45, due_date: d(3), project_id: site.id });
createTask(db, { title: 'Collect three testimonials', project_id: site.id });
createTask(db, { title: 'File quarterly estimated taxes', description: 'Use last quarter income. Pay online before the deadline.', estimate_minutes: 90, due_date: d(9), priority: 1 });
createTask(db, { title: 'Renew passport', due_date: d(20), priority: 3 });
createTask(db, { title: 'Clean out garage', estimate_minutes: 240, priority: 4 });
for (const [title, mine, real, claude] of [['Write About page', 60, 110, null], ['Fix invoice template', 30, 40, 45], ['Prepare client pitch deck', 120, 200, 180]]) {
  const t = createTask(db, { title, estimate_minutes: mine });
  updateTask(db, t.id, { status: 'done', actual_minutes: real, claude_estimate_minutes: claude });
}

createBlock(db, { kind: 'event', title: 'Dinner with Sam', start: `${d(1)}T19:00`, end: `${d(1)}T21:00` });
createBlock(db, { kind: 'event', title: 'Dentist', start: `${d(4)}T08:00`, end: `${d(4)}T08:45` });

// Sessions "Claude" planned for the first task, one of which you moved (so it is pinned).
const free = findFreeSlots(db, d(1), d(6)).days.flatMap((day) => day.free_slots).filter((s) => s.minutes >= 90);
if (free.length >= 2) {
  const plus = (dt, m) => {
    const [h, mi] = dt.slice(11).split(':').map(Number);
    const t = h * 60 + mi + m;
    return `${dt.slice(0, 11)}${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  const { created } = scheduleSessions(db, [
    { task_id: t1.id, start: free[0].start, end: plus(free[0].start, 90), notes: 'Steps 1 and 2: outline and screenshots' },
    { task_id: t1.id, start: free[1].start, end: plus(free[1].start, 90), notes: 'Steps 3 and 4: draft and feedback request' },
  ]);
  updateBlock(db, created[1].id, { start: plus(free[1].start, 30), end: plus(free[1].start, 120) });
  updateTask(db, t1.id, {
    claude_estimate_minutes: 240,
    estimate_note: 'Your writing tasks have run about 1.6x your estimates, and this one has research and screenshots on top.',
    plan: '1. Outline problem, constraints and results (session 1)\n2. Pull the before/after screenshots and metrics (session 1)\n3. Write the full draft (session 2)\n4. Send to a friend for feedback (session 2)\n5. Polish after feedback (not yet scheduled, about 30 minutes)',
  });
}

const rent = createBill(db, { name: 'Rent', amount: 1450, due_day: 1, category: 'Housing' });
createBill(db, { name: 'Car insurance', amount: 112, due_day: 12, category: 'Insurance' });
createBill(db, { name: 'Phone', amount: 45, due_day: 18, category: 'Phone and internet' });
createBill(db, { name: 'Internet', amount: 60, due_day: 22, category: 'Phone and internet' });
payBill(db, rent.id, { month });

setEstimates(db, [
  { category: 'Groceries', amount: 380, note: 'One adult cooking most nights, Columbus prices' },
  { category: 'Dining out', amount: 120, note: 'A few meals out a month' },
  { category: 'Transportation', amount: 160, note: 'Gas for three office days a week plus errands' },
  { category: 'Utilities', amount: 140, note: 'Electric and gas for a one bedroom, winter heating' },
  { category: 'Health', amount: 40, note: 'Co-pays and pharmacy' },
  { category: 'Personal care', amount: 35, note: 'Haircut and toiletries' },
  { category: 'Subscriptions', amount: 30, note: 'Two streaming services' },
  { category: 'Entertainment', amount: 60, note: 'A concert or a couple of movies' },
  { category: 'Shopping', amount: 80, note: 'Clothes and household items' },
  { category: 'Gifts and giving', amount: 100, note: 'December holidays' },
  { category: 'Savings', amount: 500, note: 'Toward the emergency fund' },
]);

const first = `${month}-01`;
const inMonth = (n) => {
  const day = addDays(first, n);
  return day <= today ? day : today;
};
addTransaction(db, { amount: 2400, category: 'Income', date: inMonth(0), description: 'Paycheck' });
addTransaction(db, { amount: 86.4, category: 'Groceries', date: inMonth(1), description: 'Weekly shop' });
addTransaction(db, { amount: 112.15, category: 'Groceries', date: inMonth(7), description: 'Weekly shop' });
addTransaction(db, { amount: 64, category: 'Dining out', date: inMonth(4), description: 'Birthday dinner' });
addTransaction(db, { amount: 48.5, category: 'Transportation', date: inMonth(5), description: 'Gas' });
addTransaction(db, { amount: 95, category: 'Entertainment', date: inMonth(9), description: 'Concert tickets' });
addTransaction(db, { amount: 23.8, date: inMonth(12), description: 'Lunch with team' });
addTransaction(db, { amount: 14.99, date: inMonth(10), description: 'STREAMFLIX monthly' });
addTransaction(db, { amount: 41.2, date: inMonth(11), description: 'Pharmacy' });

console.log(`Demo data written to ${db.file} (${weekdayKey(today)} ${today})`);
