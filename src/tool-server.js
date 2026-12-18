// How the Ask Claude panel starts Compass's tool server (src/mcp.js). Claude
// Code runs it as an MCP server and calls its tools to read and change the
// planner. It runs on the same program that runs Compass: Node in a terminal,
// or the desktop app's own binary told to act as Node.

import { fileURLToPath } from 'node:url';

export const MCP_ENTRY = fileURLToPath(new URL('./mcp.js', import.meta.url));

/** Makes the desktop app's binary behave as plain Node for a child process. Empty under Node. */
export const nodeModeEnv = () => (process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {});

/** The MCP server entry Claude Code gets in its config. */
export function mcpServerEntry(dbPath) {
  return { command: process.execPath, args: [MCP_ENTRY], env: { COMPASS_DB: dbPath, ...nodeModeEnv() } };
}
