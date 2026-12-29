#!/usr/bin/env node
// npm start: opens the Compass desktop app and gives the terminal back, so
// closing the terminal does not close Compass. If this folder's dependencies
// are not installed, says to run npm install instead of failing with an error
// about a missing "electron" command.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_DIR, requireDependencies } from '../src/deps.js';

requireDependencies();
// The first time, this downloads Electron's program (about 100 MB).
const { default: electron } = await import('electron');
const port = Number(process.env.COMPASS_PORT || process.env.PLANAGER_PORT) || 4747;

const answers = async () => {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
    return ['compass', 'planager'].includes((await r.json()).app);
  } catch {
    return false;
  }
};

// Whatever it prints before its window opens, in case it never does.
const log = path.join(os.tmpdir(), 'compass-start.log');
const out = fs.openSync(log, 'w');
const child = spawn(electron, [APP_DIR, ...process.argv.slice(2)], { detached: true, stdio: ['ignore', out, out], windowsHide: false });
let ended = null;
child.on('error', (err) => (ended = { why: err.message }));
child.on('exit', (code, signal) => (ended = { code, why: signal ? `stopped by ${signal}` : `error code ${code}` }));
child.unref();

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = Date.now() + 60_000;
let open = false;
while (!open && !ended && Date.now() < until) {
  open = await answers();
  if (!open) await wait(250);
}
// If it was already running, this copy asked the first one to show its window and left.
if (!open && ended?.code === 0) open = await answers();
fs.closeSync(out);

if (open) {
  console.log('Compass is open. You can close this terminal.');
  process.exit(0);
}
console.error(ended ? `Compass did not open (${ended.why}).` : 'Compass is running but has not finished opening. It may be showing a message in a window of its own.');
const said = fs.readFileSync(log, 'utf8').trim();
if (said) console.error(said.split('\n').slice(-15).join('\n'));
process.exit(1);
