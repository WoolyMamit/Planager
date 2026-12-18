#!/usr/bin/env node
// Opens Compass on the test planner made by "npm run test-data", on its own
// port (4748) so it can run next to your real one.
//   npm run test-app
//   npm run test-app -- --no-open

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { testPaths } from './seed-test.js';

const { root, db } = testPaths();
if (!fs.existsSync(db)) {
  console.error(`No test planner in ${root}. Make one first with: npm run test-data`);
  process.exit(1);
}

const server = fileURLToPath(new URL('../src/server.js', import.meta.url));
const port = process.env.COMPASS_TEST_PORT || process.env.PLANAGER_TEST_PORT || '4748';
console.log(`Test planner: ${db}`);
const child = spawn(process.execPath, [server, ...process.argv.slice(2)], {
  stdio: 'inherit',
  // COMPASS_DB wins over PLANAGER_DB, so set both names: a stray one in your
  // environment must never point the test app at your real planner.
  env: { ...process.env, COMPASS_DB: db, PLANAGER_DB: db, COMPASS_PORT: port, PLANAGER_PORT: port },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
