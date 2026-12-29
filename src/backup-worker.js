// Makes a backup on a thread of its own (see chores.js), so a big planner or a
// slow USB stick never holds up the app. It only reads the planner: anything
// written here would look to the app like a change made by Claude.

import { parentPort, workerData } from 'node:worker_threads';
import { openDb } from './db.js';
import { backupNow, dailyBackup } from './restore.js';

const db = openDb(workerData.file);
try {
  parentPort.postMessage({ done: workerData.now ? backupNow(db) : dailyBackup(db) });
} catch (err) {
  parentPort.postMessage({ error: err.message });
} finally {
  db.close();
}
