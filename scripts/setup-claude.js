#!/usr/bin/env node
// Registers Compass as an MCP server in Claude Desktop's config.
//   npm run setup-claude             add/replace the entry (backs up the old file)
//   npm run setup-claude -- --print  only print the JSON to paste yourself
//   npm run setup-claude -- --config /path/to/claude_desktop_config.json

import { claudeConfigPath, installIntoClaudeConfig, mcpServerEntry, SERVER_NAME } from '../src/claude-config.js';
import { defaultDbPath } from '../src/db.js';

const args = process.argv.slice(2);
const configIdx = args.indexOf('--config');
const file = configIdx >= 0 ? args[configIdx + 1] : claudeConfigPath();
const dbPath = defaultDbPath();

if (args.includes('--print')) {
  console.log(JSON.stringify({ mcpServers: { [SERVER_NAME]: mcpServerEntry(dbPath) } }, null, 2));
  console.log(`\nMerge that into: ${file}`);
  process.exit(0);
}

try {
  const { backup, entry, replaced_old: replacedOld } = installIntoClaudeConfig(dbPath, file);
  console.log(`Added "${SERVER_NAME}" to ${file}`);
  if (replacedOld) console.log('Removed the old "planager" entry it replaces. Claude Desktop will ask permission for each tool again.');
  if (backup) console.log(`Previous config backed up to ${backup}`);
  console.log(`  command: ${entry.command}`);
  console.log(`  args:    ${entry.args.join(' ')}`);
  console.log(`  data:    ${dbPath}`);
  console.log('\nNext: fully quit Claude Desktop (not just close the window) and reopen it.');
  console.log('Then ask Claude: "Use Compass to plan my week", or pick the "plan_my_tasks" prompt from the + menu.');
} catch (err) {
  console.error(`Could not update ${file}: ${err.message}`);
  console.error('Run with --print and paste the entry in by hand.');
  process.exit(1);
}
