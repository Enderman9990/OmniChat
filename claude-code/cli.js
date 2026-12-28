'use strict';

// What the Codex and Antigravity tools share: finding the installed program,
// starting it with a clean environment, signing in and opening its terminal.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { childEnv: safeEnv, isSecret, sharedNames } = require('../security');

const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const folderGone = (cwd) => {
  try {
    return !fs.statSync(cwd).isDirectory();
  } catch {
    return true;
  }
};
/** Calls back with each whole line a stream writes. */
function lines(stream, heard) {
  let buffered = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffered += chunk;
    const whole = buffered.split('\n');
    buffered = whole.pop();
    for (const line of whole) if (line.trim()) heard(line);
  });
}

// What a running sign-in has said: the address it wants opened, and whether it
// is still waiting. A tool that stops early leaves its last words.
function followSignIn(child) {
  const state = { running: true, url: '', error: '' };
  let said = '';
  const heard = (data) => {
    said = (said + data).slice(-6000);
    state.url ||= /https:\/\/[^\s"'<>\x1b]+(?=\s)/.exec(said)?.[0] || '';
  };
  child.stdout?.on('data', heard);
  child.stderr?.on('data', heard);
  child.on('error', (error) => Object.assign(state, { running: false, error: error.message }));
  child.on('close', (code) => {
    state.running = false;
    const last = said.split('\n').map((line) => line.trim()).filter(Boolean).at(-1);
    if (code) state.error ||= (last || `it closed with code ${code}`).slice(0, 300);
  });
  return state;
}

/**
 * @param {{ exe: string, npm?: string[], own: RegExp, platform?: string, home?: string, env?: object, start?: Function }} options
 *   exe is the program's name, npm the script an npm install puts beside it, own
 *   the environment settings of the tool that are passed on (never its secrets).
 */
function createCli({ exe, npm, own, platform = process.platform, home = os.homedir(), env = process.env, start = spawn }) {
  const windows = platform === 'win32';
  let search = env;
  let found = null;
  let signing = null;
  let signIn = null;

  function places() {
    const local = search.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const folders = [
      ...String(search.PATH || search.Path || '').split(windows ? ';' : ':').filter(Boolean),
      path.join(home, '.local', 'bin'),
      // Where Codex's own installer puts it, which an app already open has not heard of.
      ...(windows && exe === 'codex' ? [path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin')] : []),
      ...(windows ? [path.join(local, exe, 'bin'), path.join(search.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm'), path.join(local, 'Microsoft', 'WinGet', 'Links')]
        : [path.join(home, '.npm-global', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'])
    ];
    // npm's .cmd needs a shell, so the script it points at is started instead.
    return folders.flatMap((folder) => [path.join(folder, windows ? `${exe}.exe` : exe), path.join(folder, `${exe}.js`), ...(npm ? [path.join(folder, 'node_modules', ...npm)] : [])]);
  }

  function locate() {
    if (found && isFile(found)) return found;
    found = places().find(isFile) || null;
    return found;
  }

  // Pressed Look again: an installer changes the PATH, and a running app keeps the old one.
  async function lookAgain() {
    found = null;
    if (!windows) return;
    const fresh = await require('./windows').freshPath({ env: search }).catch(() => '');
    if (fresh) search = { ...search, PATH: [search.PATH || search.Path, fresh].filter(Boolean).join(';'), ...(search.Path ? { Path: [search.Path, fresh].join(';') } : {}) };
  }

  function command(args) {
    const file = locate();
    const theirs = Object.keys(env).filter((name) => ['APPDIR', 'LD_LIBRARY_PATH', 'BROWSER', 'EDITOR', 'SSH_AUTH_SOCK'].includes(name) || (own.test(name) && !isSecret(name)));
    const childEnv = safeEnv({}, [...sharedNames(), ...theirs], env);
    if (file.endsWith('.js')) return [process.execPath, [file, ...args], { ...childEnv, ELECTRON_RUN_AS_NODE: '1' }];
    return [file, args, childEnv];
  }

  function spawnIt(args, options = {}) {
    const [file, all, childEnv] = command(args);
    return start(file, all, { env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: !windows, ...options });
  }

  // One short question to the program; the answer is its exit and what it wrote.
  function run(args, { timeout = 30000, cwd = os.tmpdir() } = {}) {
    return new Promise((resolve) => {
      if (!locate()) return resolve({ code: -1, out: '', errors: '' });
      const [file, all, childEnv] = command(args);
      try {
        execFile(file, all, { env: childEnv, cwd, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
          (error, out, errors) => resolve({ code: error ? Number(error.code) || 1 : 0, out: String(out), errors: String(errors) }));
      } catch (error) {
        resolve({ code: -1, out: '', errors: error.message }); // a damaged program is refused at once
      }
    });
  }

  const version = async () => /\d+\.\d+[\w.+-]*/.exec((await run(['--version'])).out)?.[0] || '';

  // Ends the program and whatever it started.
  function kill(child) {
    if (!child?.pid) return;
    if (windows) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill();
      }
    }
  }

  function endLogin() {
    kill(signing);
    signing = null;
    signIn = null;
  }

  // The tool's own sign-in, run out of sight. It opens the browser itself.
  function login(args = ['login']) {
    if (!locate()) return false;
    endLogin();
    const [file, all, childEnv] = command(args);
    delete childEnv.BROWSER; // so the computer's default browser is the one opened
    signing = start(file, all, { env: childEnv, windowsHide: true, stdio: 'pipe', detached: !windows });
    signIn = followSignIn(signing);
    return true;
  }

  // A script that opens the tool's own screen, for the commands that need it.
  function terminalScript(cwd, args) {
    if (!locate() || folderGone(cwd)) return null;
    const quote = (text) => (windows ? `"${String(text).replace(/%/g, '%%').replace(/"/g, '')}"` : `'${String(text).replace(/'/g, "'\\''")}'`);
    const run = [`${found.endsWith('.js') ? 'node ' : ''}${quote(found)}`, ...args.map(quote)].join(' ');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), `omnichat-${exe}-`)), windows ? `${exe}.cmd` : platform === 'darwin' ? `${exe}.command` : `${exe}.sh`);
    const script = windows ? ['@echo off', 'chcp 65001 >nul', `cd /d ${quote(cwd)}`, run] : ['#!/bin/sh', `cd ${quote(cwd)} || exit 1`, run];
    fs.writeFileSync(file, `${script.join(windows ? '\r\n' : '\n')}${windows ? '\r\n' : '\n'}`, { mode: 0o700 });
    return file;
  }

  return { home, env, locate, lookAgain, command, spawn: spawnIt, run, version, kill, login, endLogin, loginState: () => signIn, terminalScript };
}

// The skills in a folder, each a folder with a SKILL.md that names and describes it.
function skillsIn(folder) {
  let entries = [];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const file = path.join(folder, entry.name, 'SKILL.md');
    if (!isFile(file)) return [];
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(file, 'utf8').slice(0, 4000))?.[1] || '';
    const field = (name) => new RegExp(`^${name}:\\s*["']?(.*?)["']?\\s*$`, 'm').exec(head)?.[1] || '';
    if (field('disable-slash-command') === 'true') return [];
    return [{ name: field('name') || entry.name, about: field('description').slice(0, 160), hint: '', path: file }];
  });
}

// A command that may be typed into a terminal script: a slash command and plain words.
const typedCommand = (text) => /^\/[a-z][a-z0-9:_-]*(?: [\w.:=\/-]+)*$/i.test(text);

module.exports = { followSignIn, createCli, lines, parse, isFile, folderGone, skillsIn, typedCommand };
