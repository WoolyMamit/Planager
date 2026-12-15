#!/usr/bin/env node
// npm run update: updates this copy of Planager from GitHub. See src/update.js.
// Not the same as `npm update`, which is npm's own command for upgrading packages.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runUpdate, UpdateStop } from '../src/update.js';

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

try {
  await runUpdate({ repoDir });
} catch (err) {
  if (!(err instanceof UpdateStop)) throw err;
  console.error(`\n${err.message}`);
  process.exit(1);
}
