'use strict';

// MCP servers for Antigravity go into its one list, beside the person's own.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { syncServers } = require('../claude-code/antigravity');

let failed = 0;
const check = (name, ok) => {
  console.log(ok ? 'PASS' : 'FAIL', name);
  if (!ok) failed += 1;
};
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-mcp-'));
const file = path.join(home, '.gemini', 'config', 'mcp_config.json');
const listed = () => Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers).join();

syncServers(home, {});
check('with none to add, no file is made', !fs.existsSync(file));
syncServers(home, { files: { command: 'npx', args: ['-y', 'x'] } });
check('a server is added under our name', listed() === 'omnichat-files');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
data.mcpServers.mine = { command: 'node' };
fs.writeFileSync(file, JSON.stringify(data));
syncServers(home, { web: { command: 'node' } });
check('ours are replaced and theirs stay', listed() === 'mine,omnichat-web');
syncServers(home, {});
check('removing ours leaves theirs', listed() === 'mine');
fs.writeFileSync(file, '{ not json');
let refused = false;
try { syncServers(home, { web: { command: 'node' } }); } catch { refused = true; }
check('a list that cannot be read is not written over', refused && fs.readFileSync(file, 'utf8') === '{ not json');
fs.rmSync(home, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
