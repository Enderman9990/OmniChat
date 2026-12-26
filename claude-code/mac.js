'use strict';

// Where macOS keeps Claude Code, and how to start it there.
const path = require('node:path');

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

const executable = 'claude';
// Tools it runs (git, node) are looked up on PATH too.
const extraPath = ({ home }) => usual(home);

module.exports = { desktopData, cliPlaces, executable, extraPath };
