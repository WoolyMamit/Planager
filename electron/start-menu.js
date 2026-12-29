// The Start menu entry on Windows: opens Compass without a terminal, and gives
// its notifications their name and picture. No Electron in here, so it can be
// tested anywhere.

import path from 'node:path';

const win = path.win32;

/** The shortcut Compass wants, for shell.writeShortcutLink. */
export function shortcut({ electron, appDir, icon, appId }) {
  return { target: electron, args: `"${appDir}"`, cwd: appDir, description: 'Compass: Guiding Your Way', icon, iconIndex: 0, appUserModelId: appId };
}

const same = (a, b) => win.normalize(String(a ?? '')).toLowerCase() === win.normalize(String(b ?? '')).toLowerCase();

/**
 * What to do about the Start menu. `read` returns a shortcut's details, or null
 * when there is none. Gives { file, operation } when one has to be written, and
 * null when it is fine as it is. Another program's "Compass" is left alone.
 */
export function shortcutToWrite(programs, want, read) {
  for (const name of ['Compass.lnk', 'Compass Planner.lnk']) {
    const file = win.join(programs, name);
    const have = read(file);
    if (!have) return { file, operation: 'create' };
    if (have.appUserModelId !== want.appUserModelId) continue;
    const fine = same(have.target, want.target) && same(have.cwd, want.cwd) && same(have.icon, want.icon) && have.args === want.args;
    return fine ? null : { file, operation: 'replace' };
  }
  return null;
}

/** For app.setLoginItemSettings. Electron puts the quotes around a path with spaces itself. */
export const loginItem = ({ electron, appDir }) => ({ path: electron, args: [appDir, '--tray'] });
