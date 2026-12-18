#!/usr/bin/env node
// npm start: opens the Compass desktop app. If this folder's dependencies are
// not installed, says to run npm install instead of failing with an error
// about a missing "electron" command.

import { spawn } from 'node:child_process';
import { APP_DIR, requireDependencies } from '../src/deps.js';

requireDependencies();
// The first time, this downloads Electron's program (about 100 MB).
const { default: electron } = await import('electron');
const child = spawn(electron, [APP_DIR, ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: false });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('close', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
