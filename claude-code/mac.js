'use strict';

// Where macOS keeps Claude Code, and how to start it there.
const path = require('node:path');
const { execFile } = require('node:child_process');

const desktopData = ({ home }) => [path.join(home, 'Library', 'Application Support', 'Claude')];

// An app opened from the Dock gets a bare PATH, so the usual folders are named.
const usual = (home) => [
  path.join(home, '.local', 'bin'),
  path.join(home, '.claude', 'local'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  path.join(home, '.npm-global', 'bin')
];

const cliPlaces = ({ home, env }) => [...usual(home), ...String(env.PATH || '').split(':').filter(Boolean)]
  .map((folder) => path.join(folder, 'claude'));

// The PATH a new terminal would have now, which may name a folder added since.
const freshPath = ({ env }) => new Promise((resolve) => {
  execFile(env.SHELL || '/bin/sh', ['-ilc', 'printf "\\n%s" "$PATH"'], { timeout: 5000 }, (error, stdout) => resolve(error ? '' : String(stdout).split('\n').pop()));
});

const executable = 'claude';
// Tools it runs (git, node) are looked up on PATH too.
const extraPath = ({ home }) => usual(home);

module.exports = { desktopData, cliPlaces, executable, extraPath, freshPath };
