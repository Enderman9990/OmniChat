'use strict';

// Where Linux keeps Claude Code, and how to start it there.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const desktopData = ({ home, env }) => [path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude')];

// Node version managers put the tool under the version that installed it.
function nvm(home) {
  const root = path.join(home, '.nvm', 'versions', 'node');
  try {
    return fs.readdirSync(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((version) => path.join(root, version, 'bin'));
  } catch {
    return [];
  }
}

const usual = (home) => [
  path.join(home, '.local', 'bin'),
  path.join(home, '.claude', 'local'),
  path.join(home, '.npm-global', 'bin'),
  '/usr/local/bin',
  '/usr/bin',
  ...nvm(home)
];

const cliPlaces = ({ home, env }) => [...String(env.PATH || '').split(':').filter(Boolean), ...usual(home)]
  .map((folder) => path.join(folder, 'claude'));

// The PATH a new terminal would have now, which may name a folder added since.
const freshPath = ({ env }) => new Promise((resolve) => {
  execFile(env.SHELL || '/bin/sh', ['-ilc', 'printf "\\n%s" "$PATH"'], { timeout: 5000 }, (error, stdout) => resolve(error ? '' : String(stdout).split('\n').pop()));
});

const executable = 'claude';
const extraPath = ({ home }) => usual(home);

module.exports = { desktopData, cliPlaces, executable, extraPath, freshPath };
