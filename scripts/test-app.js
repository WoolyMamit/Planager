#!/usr/bin/env node
// Opens Planager on the test planner made by "npm run test-data", on its own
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
const port = process.env.PLANAGER_TEST_PORT || '4748';
console.log(`Test planner: ${db}`);
const child = spawn(process.execPath, [server, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, PLANAGER_DB: db, PLANAGER_PORT: port },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
