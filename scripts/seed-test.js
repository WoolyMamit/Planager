#!/usr/bin/env node
// Fills a separate test planner with a student's month: the assignment files
// in samples/assignments attached to tasks, a class and job schedule, projects, a
// budget with work left for Claude, and the sample map of you. It never
// touches your real planner.
//
//   npm run test-data                   create it (refuses if it already has tasks)
//   npm run test-data -- --fresh        delete the test planner and start over
//   npm run test-data -- --empty-map    map folder set up, but no notes in it
//   npm run test-data -- --map <folder> put the sample notes in another folder,
//                                       such as one inside your Obsidian vault
//   npm run test-app                    open the app on the test planner
//
// The test planner lives in ~/.compass-test unless COMPASS_TEST_ROOT says otherwise.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataHome, defaultDbPath, legacyDbPath, openDb, transaction } from '../src/db.js';
import * as breaks from '../src/core/breaks.js';
import * as budget from '../src/core/budget.js';
import * as files from '../src/core/files.js';
import * as projects from '../src/core/projects.js';
import { appendToNote } from '../src/core/map.js';
import * as recurring from '../src/core/recurring.js';
import * as schedule from '../src/core/schedule.js';
import * as settings from '../src/core/settings.js';
import * as tasks from '../src/core/tasks.js';
import * as time from '../src/core/time.js';

const c = { ...breaks, ...budget, ...files, ...projects, ...recurring, ...schedule, ...settings, ...tasks, ...time };
export const MARKER = '.compass-test';
// Test folders made before the rename carry this one.
const OLD_MARKER = '.planager-test';
const SAMPLES = fileURLToPath(new URL('../samples/', import.meta.url));

/** Where the test planner lives. Shared with scripts/test-app.js. */
export function testPaths(env = process.env) {
  const root = path.resolve(env.COMPASS_TEST_ROOT || env.PLANAGER_TEST_ROOT || path.join(os.homedir(), '.compass-test'));
  const old = path.join(root, 'planager.db');
  return { root, db: fs.existsSync(old) ? old : path.join(root, 'compass.db'), map: path.join(root, 'Map of you') };
}

/** Refuses folders that hold, or could hold, real data. */
export function checkRoot(root, env = process.env) {
  const home = path.resolve(os.homedir());
  const real = defaultDbPath({ env, home });
  const norm = (p) => (process.platform === 'linux' ? p : p.toLowerCase());
  const inside = (child, parent) => norm(child) === norm(parent) || norm(child).startsWith(norm(parent) + path.sep);
  if (norm(root) === norm(path.parse(root).root) || norm(root) === norm(home)) throw new Error(`${root} is too broad for a test planner. Pick a folder of its own.`);
  const homes = [dataHome(home), path.dirname(legacyDbPath(home))];
  if (inside(real, root) || homes.some((h) => inside(root, h) || inside(h, root))) {
    throw new Error(`${root} holds your real planner (${real}). Pick another folder for COMPASS_TEST_ROOT.`);
  }
}

function parseArgs(argv) {
  const opts = { fresh: false, emptyMap: false, map: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fresh') opts.fresh = true;
    else if (a === '--empty-map') opts.emptyMap = true;
    else if (a === '--map') {
      if (!argv[i + 1]) throw new Error('--map needs a folder');
      opts.map = argv[++i];
    } else throw new Error(`Unknown option ${a}. Options: --fresh, --empty-map, --map <folder>`);
  }
  return opts;
}

/** Clears or claims the test folder. Only a folder this script made is ever deleted. */
function prepareRoot(root, { fresh }) {
  const marked = [MARKER, OLD_MARKER].some((m) => fs.existsSync(path.join(root, m)));
  if (fs.existsSync(root)) {
    if (!fs.statSync(root).isDirectory()) throw new Error(`${root} is a file`);
    const empty = fs.readdirSync(root).length === 0;
    if (!marked && !empty) {
      throw new Error(`${root} already has files that this script did not make. Set COMPASS_TEST_ROOT to an empty or new folder.`);
    }
    if (fresh && marked) fs.rmSync(root, { recursive: true, force: true });
  }
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, MARKER), 'Made by npm run test-data. "npm run test-data -- --fresh" deletes this whole folder.\n');
}

const hasMarkdown = (dir) =>
  fs.existsSync(dir) && fs.readdirSync(dir, { recursive: true }).some((f) => String(f).toLowerCase().endsWith('.md'));

function copyTree(from, to) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(dest, { recursive: true });
      copyTree(src, dest);
    } else fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
  }
}

export function seed({ argv = [], env = process.env } = {}) {
  const opts = parseArgs(argv);
  const paths = testPaths(env);
  checkRoot(paths.root, env);
  prepareRoot(paths.root, opts);

  const db = openDb(paths.db);
  try {
    if (db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n > 0) {
      throw new Error(`The test planner in ${paths.root} already has data. Run "npm run test-data -- --fresh" to start over.`);
    }
    const mapFolder = opts.map ? path.resolve(opts.map.replace(/^~(?=$|[\\/])/, os.homedir())) : paths.map;
    let copied = false;
    transaction(db, () => {
      copied = fill(db, { mapFolder, emptyMap: opts.emptyMap });
    });
    // The notes are copied outside the transaction's reach, so only after it commits.
    if (copied) {
      copyTree(path.join(SAMPLES, 'map'), mapFolder);
      recordObservation(db);
    }
    return { ...paths, mapFolder, copiedMap: copied };
  } finally {
    db.close();
  }
}

// One change in "Claude's changes" so See change and Undo have something to show.
function recordObservation(db) {
  appendToNote(db, {
    path: 'Work/Focus.md',
    text: '- Observed (sample): the last four finished tasks took about 1.4 times the estimate in total. Math and history ran over the most.',
    reason: 'Sample change from the test data, so Undo has something to show',
  });
}

function fill(db, { mapFolder, emptyMap }) {
  const today = c.todayLocal();
  const month = c.currentMonth();
  const d = (n) => c.addDays(today, n);
  const label = (n) => c.dayLabel(d(n));
  const file = (name) => ({ name, data: fs.readFileSync(path.join(SAMPLES, 'assignments', name)) });

  // ---------- who this is ----------
  c.updateSettings(db, {
    budget_profile: {
      location: 'Madison, Wisconsin, USA',
      monthly_income: 1450,
      household: 'College student sharing a 3 bedroom apartment with two roommates. No car.',
      notes: 'Library job about $580 a month after tax. Parents send $870 on the 1st toward rent and food. On the campus meal plan for lunches only. Bikes or takes the bus.',
    },
    // When Claude may plan work. Classes and shifts are blocked below. The
    // evening ranges deliberately include the club, family call and roommate
    // dinner, which only the map of you mentions.
    availability: {
      mon: [['08:00', '12:00'], ['13:00', '17:30'], ['18:00', '22:00']],
      tue: [['08:00', '12:00'], ['13:00', '17:30'], ['18:00', '22:00']],
      wed: [['08:00', '12:00'], ['13:00', '17:30'], ['18:00', '22:00']],
      thu: [['08:00', '12:00'], ['13:00', '17:30'], ['18:00', '22:00']],
      fri: [['08:00', '15:30']],
      sat: [['14:30', '21:00']],
      sun: [['10:00', '21:00']],
    },
    planning: { max_session_minutes: 90, min_session_minutes: 25, buffer_minutes: 10, max_planned_minutes_per_day: 240, preferences: '' },
    week_start: 'mon',
  });

  // ---------- fixed schedule ----------
  const since = d(-70);
  for (const [title, weekdays, start_time, end_time] of [ // classes stop during breaks, the job does not
    ['HIST 210 lecture', ['mon', 'wed'], '10:00', '11:15'],
    ['MATH 221 lecture', ['mon', 'wed', 'fri'], '13:00', '13:50'],
    ['CHEM 101 lecture', ['tue', 'thu'], '09:30', '10:45'],
    ['CS 150 lecture', ['tue', 'thu'], '12:30', '13:45'],
    ['CHEM 101 lab', ['thu'], '14:00', '16:50'],
    ['Library shift', ['fri'], '16:00', '21:00'],
    ['Library shift', ['sat'], '10:00', '14:00'],
  ]) {
    c.createRecurring(db, { title, freq: 'weekly', weekdays, start_time, end_time, start_date: since, pauses: !title.includes('shift') });
  }
  c.createBreak(db, { title: 'Long weekend', start_date: d(15), end_date: d(18) });

  // ---------- projects ----------
  // One per course, plus the efforts outside class. A task belongs to at most one.
  const course = {};
  for (const [code, title, description, final] of [
    ['MATH 221', 'MATH 221 Calculus II', 'Problem sets every week, graded on completion and accuracy. Final is cumulative.', 26],
    ['CHEM 101', 'CHEM 101 General Chemistry', 'The class at risk this term. Lab reports lose points on graphs.', 27],
    ['HIST 210', 'HIST 210 Modern Europe', 'Two essays and weekly response papers.', 24],
    ['CS 150', 'CS 150 Intro to Programming', 'Two projects and weekly labs in Python.', 29],
    ['PSYC 100', 'PSYC 100 Intro Psychology', 'Readings before each lecture, two exams.', 25],
    ['BUS 230', 'BUS 230 Business Communication', 'Group presentation is a third of the grade.', 28],
    ['SPAN 102', 'SPAN 102 Elementary Spanish II', 'Needs a B or better for the Seville program.', 23],
  ]) {
    course[code] = c.createProject(db, { title, description, target_date: d(final) });
  }
  c.addCheckin(db, course['CHEM 101'].id, { note: 'Midterm came back a B minus. Everything else is an A or A minus so far.', date: d(-20) });
  c.addCheckin(db, course['CHEM 101'].id, { note: 'Lab 3 report lost points on the graph again.', date: d(-6) });
  c.addCheckin(db, course['HIST 210'].id, { note: 'Response paper 3 got an A.', date: d(-6) });
  const robotics = c.createProject(db, { title: 'Robotics club', description: 'Newsletter editor this year. Competition season starts in February.' });
  const half = c.createProject(db, {
    title: 'Run a half marathon',
    description: 'Spring race. Progress is the longest run so far.',
    target_value: 21.1, unit: 'km', target_date: d(120),
  });
  c.logProjectProgress(db, half.id, { set: 12 });
  const abroad = c.createProject(db, {
    title: 'Study abroad in Seville',
    description: 'Summer program. Save the deposit and travel money, apply for the scholarship, and keep SPAN 102 at a B or better.',
    target_value: 2500, unit: 'USD', target_date: d(100),
  });
  c.logProjectProgress(db, abroad.id, { set: 900 });

  // ---------- tasks with files ----------
  const task = (input, files = []) => {
    const t = c.createTask(db, input);
    for (const f of files) c.addTaskFile(db, t.id, file(f));
    return t;
  };
  task({
    title: 'HIST 210 Essay 2',
    description: 'Prompt and rubric attached. Pick one of the three questions.',
    estimate_minutes: 360, due_date: d(12), priority: 1, project_id: course['HIST 210'].id,
  }, ['HIST210_Essay2_Prompt.pdf', 'HIST210_Essay2_Rubric.png']);
  task({
    title: 'CHEM 101 Lab 4 report',
    description: 'Titration lab. Data from my group is in the CSV.',
    estimate_minutes: 180, due_date: d(5), priority: 1, project_id: course['CHEM 101'].id,
  }, ['CHEM101_Lab4_Report_Guidelines.md', 'CHEM101_Lab4_Titration_Data.csv']);
  const math = task({
    title: 'MATH 221 Problem Set 6',
    description: '',
    due_date: d(3), priority: 1, project_id: course['MATH 221'].id,
  }, ['MATH221_Problem_Set_6.pdf']);
  task({
    title: 'CS 150 Project 2',
    description: `The spec was posted on ${label(-5)}. The due date here is the final deadline.`,
    estimate_minutes: 600, due_date: d(16), priority: 2, project_id: course['CS 150'].id,
  }, ['CS150_Project2_Spec.md', 'cs150_project2_starter.py']);
  task({
    title: 'PSYC 100 readings for weeks 13 and 14',
    description: 'Due date is the first week 14 lecture.',
    due_date: d(8), priority: 2, project_id: course['PSYC 100'].id,
  }, ['PSYC100_Readings_Weeks13-14.txt']);
  task({
    title: 'BUS 230 presentation: my slides',
    description: 'Group presentation in class on the due date. Brief attached.',
    estimate_minutes: 240, due_date: d(13), priority: 2, project_id: course['BUS 230'].id,
  }, ['BUS230_Group_Presentation_Brief.docx']);
  task({
    title: 'Prepare for SPAN 102 oral exam',
    description: 'Exam is on the due date. Need a B or better in this class for Seville.',
    due_date: d(14), priority: 1, project_id: course['SPAN 102'].id,
  }, ['SPAN102_Oral_Exam_Prep.md']);
  task({
    title: 'Write robotics newsletter blurb',
    description: 'Competition recap for the December issue.',
    estimate_minutes: 30, due_date: d(6), priority: 3, project_id: robotics.id,
  }, ['Robotics_Club_Newsletter_Draft.md']);

  // ---------- tasks without files ----------
  c.createTask(db, {
    title: 'Study abroad scholarship essay',
    description: '750 words on why this program. Covers half the cost if I get it.',
    estimate_minutes: 240, due_date: d(21), priority: 1, project_id: abroad.id,
  });
  c.createTask(db, {
    title: 'Register for spring classes',
    description: 'Registration opens at 7:00. Backup list: SPAN 201, CHEM 102, one gen ed.',
    estimate_minutes: 30, due_date: d(2), priority: 1,
  });
  c.createTask(db, {
    title: 'HIST 210 response paper',
    description: 'One page on the week\'s reading. A new one is due every week.',
    estimate_minutes: 90, due_date: d(4), priority: 2, project_id: course['HIST 210'].id, repeat_every: 1, repeat_unit: 'week',
  });
  c.createTask(db, { title: 'Email landlord about the radiator', estimate_minutes: 15, priority: 2 });
  c.createTask(db, { title: "Sell last semester's textbooks", priority: 4 });

  // Finished work, so Claude can see how estimates usually go.
  for (const [title, mine, real, code] of [
    ['HIST 210 response paper 3', 90, 140, 'HIST 210'],
    ['CHEM 101 prelab 4', 60, 75, 'CHEM 101'],
    ['MATH 221 Problem Set 5', 120, 190, 'MATH 221'],
    ['CS 150 lab 7', 90, 85, 'CS 150'],
  ]) {
    const t = c.createTask(db, { title, estimate_minutes: mine, project_id: course[code].id });
    c.updateTask(db, t.id, { status: 'done', actual_minutes: real });
  }

  // A session Claude planned for yesterday that nobody has confirmed yet.
  c.createBlock(db, {
    kind: 'task', task_id: math.id, start: `${d(-1)}T19:00`, end: `${d(-1)}T20:30`,
    notes: 'Problems 1 to 4',
  }, { source: 'claude' });

  // ---------- events ----------
  c.createBlock(db, { kind: 'event', title: 'MATH 221 study group', start: `${d(2)}T19:00`, end: `${d(2)}T20:30` });
  c.createBlock(db, { kind: 'event', title: 'Dentist', start: `${d(9)}T08:30`, end: `${d(9)}T09:15` });
  c.createBlock(db, { kind: 'event', title: 'BUS 230 group rehearsal', start: `${d(11)}T19:00`, end: `${d(11)}T20:30`, notes: 'Library group room C' });

  // ---------- money ----------
  // Bills already due this month are paid, except renters insurance, which is
  // left overdue (once its day has passed) so the overdue state shows.
  const dayOfMonth = Number(today.slice(8));
  for (const [name, amount, due_day, category] of [
    ['Rent (my share)', 640, 1, 'Housing'],
    ['Internet (my share)', 22, 5, 'Phone and internet'],
    ['Renters insurance', 11, 12, 'Insurance'],
    ['Phone', 35, 18, 'Phone and internet'],
    ['Music streaming', 5.99, 20, 'Subscriptions'],
  ]) {
    const bill = c.createBill(db, { name, amount, due_day, category });
    if (due_day <= dayOfMonth && name !== 'Renters insurance') c.payBill(db, bill.id, { month });
  }

  // Only dates up to today, so nothing shows up in the future.
  const on = (day, input) => {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    if (date <= today) c.addTransaction(db, { ...input, date });
  };
  on(1, { amount: 870, category: 'Income', description: 'Transfer from parents' });
  on(2, { amount: 287.5, category: 'Income', description: 'Library payroll' });
  on(16, { amount: 287.5, category: 'Income', description: 'Library payroll' });
  on(3, { amount: 54.2, category: 'Groceries', description: 'Weekly shop' });
  on(10, { amount: 61.85, category: 'Groceries', description: 'Weekly shop' });
  on(4, { amount: 24, category: 'Transportation', description: 'Bus pass, monthly' });
  // Left for Claude to sort.
  on(5, { amount: 87.45, description: 'CAMPUS BOOKSTORE #12' });
  on(8, { amount: 46, description: 'VENMO *J.ROOMMATE' });
  on(11, { amount: 23.18, description: 'UBER EATS' });
  on(14, { amount: 6.75, description: 'SQ *BEAN THERE CAFE' });
  on(15, { amount: 31.2, description: 'PAYPAL *ETSY ORDER' });

  // ---------- map of you ----------
  if (fs.existsSync(mapFolder) && !fs.statSync(mapFolder).isDirectory()) throw new Error(`${mapFolder} is a file, not a folder`);
  fs.mkdirSync(path.dirname(mapFolder), { recursive: true });
  c.updateSettings(db, { map: { folder: mapFolder } });
  if (emptyMap) return false;
  if (hasMarkdown(mapFolder)) {
    console.log(`${mapFolder} already has notes, so the sample notes were not copied in.`);
    return false;
  }
  return true;
}

function main() {
  try {
    const { root, db, mapFolder, copiedMap } = seed({ argv: process.argv.slice(2) });
    console.log(`Test planner ready in ${root}`);
    console.log(`  database:   ${db}`);
    console.log(`  map of you: ${mapFolder}${copiedMap ? ' (5 sample notes)' : ''}`);
    console.log('Open it with: npm run test-app');
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
