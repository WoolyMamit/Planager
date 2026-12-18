// Whether this folder's dependencies are installed. Getting new code without
// running npm install (a plain git pull, for example) leaves some missing, and
// the app cannot start.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_DIR = fileURLToPath(new URL('..', import.meta.url));

/** Dependencies named in package.json that have no folder in node_modules. */
export function missingDependencies(dir = APP_DIR) {
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return [];
  }
  return Object.keys(pkg.dependencies ?? {}).filter((name) => !fs.existsSync(path.join(dir, 'node_modules', ...name.split('/'), 'package.json')));
}

/** Stops with a plain instruction when something is missing. */
export function requireDependencies(dir = APP_DIR) {
  const missing = missingDependencies(dir);
  if (!missing.length) return;
  console.error(
    `Compass cannot start yet: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not installed.\n` +
      'In this folder, run:\n\n  npm install\n\nthen try again.',
  );
  process.exit(1);
}
