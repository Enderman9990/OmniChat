'use strict';

// Where Windows keeps Claude Code, and how to start it there.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const list = (folder) => {
  try {
    return fs.readdirSync(folder);
  } catch {
    return [];
  }
};

// The desktop app's data: the plain installer, the Store package, and the
// per-install folder newer builds use.
function desktopData({ home, env }) {
  const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return [
    path.join(roaming, 'Claude'),
    ...list(path.join(local, 'Packages')).filter((name) => /^Claude_/i.test(name)).map((name) => path.join(local, 'Packages', name, 'LocalCache', 'Roaming', 'Claude')),
    ...list(path.join(local, 'Claude-Data')).map((name) => path.join(local, 'Claude-Data', name))
  ];
}

// The command line tool: its own installer, npm, or anywhere on PATH.
function cliPlaces({ home, env }) {
  const folders = [
    path.join(home, '.local', 'bin'),
    ...String(env.PATH || env.Path || '').split(';').filter(Boolean),
    path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm'),
    path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links')
  ];
  return folders.flatMap((folder) => [
    path.join(folder, 'claude.exe'),
    // npm's claude.cmd needs a shell, so what it points at is started instead.
    path.join(folder, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    path.join(folder, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  ]);
}

// The PATH as it is now: an installer changes it, and a running app keeps the old one.
function freshPath({ env }) {
  const keys = ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'];
  const read = (key) => new Promise((resolve) => {
    execFile('reg.exe', ['query', key, '/v', 'Path'], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
      resolve(error ? '' : /\sPath\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(stdout)?.[1].trim() || '');
    });
  });
  const names = Object.fromEntries(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]));
  return Promise.all(keys.map(read)).then((found) => found.join(';').replace(/%([^%;]+)%/g, (all, name) => names[name.toUpperCase()] ?? all));
}

const executable = 'claude.exe';
const extraPath = () => [];

module.exports = { desktopData, cliPlaces, executable, extraPath, freshPath };
