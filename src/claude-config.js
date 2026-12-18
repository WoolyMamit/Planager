// Locating and editing Claude Desktop's MCP configuration file.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_NAME = 'compass';
/** The name Claude Desktop knew this server by before the rename. */
export const LEGACY_SERVER_NAME = 'planager';
export const MCP_ENTRY = fileURLToPath(new URL('./mcp.js', import.meta.url));

export function claudeConfigPath(platform = process.platform) {
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Claude', 'claude_desktop_config.json');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Claude', 'claude_desktop_config.json');
}

/**
 * The entry Claude Desktop needs. Uses the absolute path of the Node binary
 * running right now, because Claude Desktop does not load your shell profile
 * and often cannot find `node` on its own (nvm, Homebrew, Volta...).
 */
export function mcpServerEntry(dbPath) {
  return {
    command: process.execPath,
    args: [MCP_ENTRY],
    env: { COMPASS_DB: dbPath },
  };
}

export function readClaudeConfig(file = claudeConfigPath()) {
  if (!fs.existsSync(file)) return { exists: false, config: {} };
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return { exists: true, config: {} };
  return { exists: true, config: JSON.parse(text) };
}

export function claudeSetupInfo(dbPath) {
  const file = claudeConfigPath();
  const entry = mcpServerEntry(dbPath);
  let installed = false;
  let current = null;
  let error = null;
  let old_name = false;
  try {
    const { config } = readClaudeConfig(file);
    current = config?.mcpServers?.[SERVER_NAME] ?? null;
    installed = !!current && current.args?.[0] === entry.args[0];
    const legacy = config?.mcpServers?.[LEGACY_SERVER_NAME];
    // Set up before the rename: it still works, under the old name.
    if (!installed && isOurs(legacy)) {
      installed = true;
      old_name = true;
      current = legacy;
    }
  } catch (err) {
    error = `Could not read ${file}: ${err.message}`;
  }
  return {
    config_path: file,
    installed,
    old_name,
    current_entry: current,
    snippet: JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2),
    setup_command: 'npm run setup-claude',
    error,
  };
}

/** An entry that starts a copy of this app's MCP server, from any folder. */
function isOurs(entry) {
  const script = entry?.args?.[0];
  return typeof script === 'string' && /[\\/]src[\\/]mcp\.js$/.test(script);
}

/**
 * Adds or replaces the compass entry, keeping everything else and a backup.
 * The entry from before the rename is removed, so Claude Desktop does not
 * start two copies of the same tools.
 */
export function installIntoClaudeConfig(dbPath, file = claudeConfigPath()) {
  const { exists, config } = readClaudeConfig(file);
  let backup = null;
  if (exists) {
    backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, backup);
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const servers = { ...(config.mcpServers ?? {}) };
  const replacedOld = isOurs(servers[LEGACY_SERVER_NAME]);
  if (replacedOld) delete servers[LEGACY_SERVER_NAME];
  config.mcpServers = { ...servers, [SERVER_NAME]: mcpServerEntry(dbPath) };
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return { file, backup, entry: config.mcpServers[SERVER_NAME], replaced_old: replacedOld };
}
