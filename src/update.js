// `npm run update`: brings this copy of Compass up to date from GitHub.
// It refuses while Compass's window is open, and closes a Compass that only
// waits in the system tray. It backs up the database, only ever fast-forwards
// (never merges or overwrites your own commits), and reinstalls dependencies
// only when they changed.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { backupDatabase, backupFiles } from './backup.js';
import { defaultDbPath, openDb } from './db.js';
import { missingDependencies } from './deps.js';

/** A reason to stop that the person can act on. Printed without a stack trace. */
export class UpdateStop extends Error {}

function run(cmd, args, cwd, { inherit = false, shell = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: inherit ? 'inherit' : 'pipe', shell, windowsHide: true });
  if (r.error) {
    throw new UpdateStop(r.error.code === 'ENOENT' ? `${cmd} was not found. Install it, or add it to your PATH.` : `Could not run ${cmd}: ${r.error.message}`);
  }
  return { ok: r.status === 0, out: (r.stdout ?? '').trimEnd(), err: (r.stderr ?? '').trim() };
}

/** What answers on Compass's port: null when nothing of ours does. */
async function runningApp(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
    const health = await r.json();
    return ['compass', 'planager'].includes(health.app) ? health : null;
  } catch {
    return null;
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Asks a Compass in the tray to quit, and waits until its program is gone: Windows cannot replace files in use. */
async function closeFromTray(port) {
  let pid;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/desktop/quit`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return false;
    ({ pid } = await r.json());
  } catch {
    return false;
  }
  for (let i = 0; i < 60; i++) {
    if (!alive(pid) && !(await runningApp(port))) {
      // Its helper programs end a moment later, and Windows holds on to their files until then.
      if (process.platform === 'win32') await wait(1000);
      return true;
    }
    await wait(250);
  }
  return false;
}

export async function runUpdate({
  repoDir,
  dbFile = defaultDbPath(),
  port = Number(process.env.COMPASS_PORT || process.env.PLANAGER_PORT) || 4747,
  npm = 'npm',
  log = console.log,
} = {}) {
  const git = (...args) => run('git', args, repoDir);

  if (!git('rev-parse', '--is-inside-work-tree').ok) {
    throw new UpdateStop(
      'This Compass folder is not a git clone (it was probably downloaded as a ZIP), so it cannot update itself.\n' +
        'Clone it once with the git clone command in the README. Your data lives in your home folder (~/.compass, or ~/.planager from before the rename), not in this folder, so nothing is lost.',
    );
  }
  const app = await runningApp(port);
  if (app && !app.tray) {
    throw new UpdateStop('Compass is open. Close its window (or press Ctrl+C where npm run serve is running), then run npm run update again.');
  }
  // One that waits in the tray goes on giving reminders until there is something to install.
  const closeApp = async () => {
    if (!app) return;
    log('Closing Compass, which was waiting in the system tray.');
    if (!(await closeFromTray(port))) throw new UpdateStop('Compass did not close. Right-click its icon by the clock, pick Quit Compass, then run npm run update again.');
  };

  log('Checking GitHub for a newer version.');
  const fetched = git('fetch', '--quiet');
  if (!fetched.ok) throw new UpdateStop(`Could not reach GitHub:\n${fetched.err}`);
  if (!git('rev-parse', '--abbrev-ref', '@{u}').ok) {
    throw new UpdateStop('This copy does not follow a branch on GitHub, so there is nothing to update from. Run: git branch -u origin/<branch name>');
  }
  const from = git('rev-parse', 'HEAD').out;
  const to = git('rev-parse', '@{u}').out;
  const install = (backup = null) => {
    log('Installing dependencies (npm ci).');
    const installed = run(npm, ['ci'], repoDir, { inherit: true, shell: process.platform === 'win32' });
    if (!installed.ok) {
      throw new UpdateStop(`npm ci failed. Run npm ci yourself and read its error.${backup ? `\nYour data backup is at ${backup}` : ''}`);
    }
  };
  if (from === to) {
    // Code that arrived some other way (a plain git pull) can need packages that were never installed.
    if (missingDependencies(repoDir).length) {
      log('Already up to date, but some dependencies are missing.');
      await closeApp();
      install();
      return { updated: false, installed: true };
    }
    log('Already up to date.');
    return { updated: false };
  }
  if (!git('merge-base', '--is-ancestor', 'HEAD', '@{u}').ok) {
    throw new UpdateStop(
      'This copy has commits that are not on GitHub, so updating would mean merging them. Nothing was changed.\n' +
        'If you made those changes on purpose, update with git yourself. If not, ask for help before deleting anything.',
    );
  }

  // `npm install` (or `npm update` typed by mistake) rewrites package-lock.json. That edit is safe to drop.
  const changed = git('status', '--porcelain', '--untracked-files=no').out.split('\n').filter(Boolean).map((l) => l.slice(3));
  let restoredLock = false;
  if (changed.length === 1 && changed[0] === 'package-lock.json') {
    git('checkout', '--', 'package-lock.json');
    restoredLock = true;
    log('Reset package-lock.json, which npm had changed.');
  } else if (changed.length) {
    throw new UpdateStop(
      `These files were changed in this folder, and updating could overwrite them:\n  ${changed.join('\n  ')}\n` +
        'Nothing was changed. To set your edits aside and update anyway, run git stash, then npm run update again.',
    );
  }

  await closeApp();
  let backup = null;
  let missed = [];
  if (fs.existsSync(dbFile)) {
    const db = openDb(dbFile);
    try {
      backup = backupDatabase(db, { reason: 'before-update' });
      missed = backupFiles(db);
    } finally {
      db.close();
    }
    log(`Backed up your data, attachments and pictures to ${backup}`);
    if (missed.length) log(`These could not be copied, probably because they are open in another program: ${missed.join(', ')}`);
  }

  const merged = git('merge', '--ff-only', '--quiet', '@{u}');
  if (!merged.ok) throw new UpdateStop(`git could not update the files:\n${merged.err}`);

  const depsChanged = !!git('diff', '--name-only', from, to, '--', 'package.json', 'package-lock.json').out;
  const needInstall = depsChanged || restoredLock || !fs.existsSync(path.join(repoDir, 'node_modules')) || missingDependencies(repoDir).length > 0;
  if (needInstall) install(backup);

  const commits = git('log', '--oneline', '--no-decorate', '-n', '20', `${from}..${to}`).out;
  log(`\nUpdated. What changed:\n${commits.split('\n').map((l) => `  ${l.slice(l.indexOf(' ') + 1)}`).join('\n')}`);
  log('\nOpen Compass with: npm start');
  return { updated: true, from, to, backup, installed: needInstall };
}
