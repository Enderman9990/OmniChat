'use strict';

// The app's edges: links, paths, child processes, permission scopes, what the
// page may send, keys on disk, and two things about Claude Code. Everything
// happens in a temporary folder; nothing of the computer's own is read.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');

const root = process.env.ROOT ? path.resolve(process.env.ROOT) : path.join(__dirname, '..');
const load = (name) => require(path.join(root, name));
const security = load('security.js');
const paths = load('paths.js');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-security-'));
let count = 0;
const ok = (value, label) => {
  assert.ok(value, label);
  count += 1;
  console.log('PASS', label);
};
const make = (file, text = 'x') => {
  const full = path.join(temp, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  return full;
};

function links() {
  const { externalUrl } = security;
  ok(externalUrl('https://example.com/a') === 'https://example.com/a' && externalUrl('mailto:a@example.com'), 'web and mail links may leave the app');
  ok(['file:///etc/passwd', 'javascript:alert(1)', 'ms-settings:privacy', 'smb://host/share', 'https://user:pass@example.com/', '\\\\host\\share', '', null].every((value) => externalUrl(value) === null),
    'files, scripts, other programs and addresses with a password may not');
}

function places() {
  const { canonical, inside, isNetwork } = paths;
  ok(isNetwork('\\\\server\\share\\a') && isNetwork('//server/a') && isNetwork('\\\\?\\C:\\a') && !isNetwork(path.join(temp, 'a')), 'network and device paths are told apart');
  make('work/real/file.txt');
  make('outside/secret.txt');
  const work = canonical(path.join(temp, 'work'));
  ok(inside(work, canonical(path.join(temp, 'work/real/file.txt'))) === path.join('real', 'file.txt') && inside(work, canonical(path.join(temp, 'work/../outside/secret.txt'))) === null, '".." cannot leave the folder');
  // A junction needs no special right on Windows.
  fs.symlinkSync(path.join(temp, 'outside'), path.join(temp, 'work/door'), 'junction');
  ok(inside(work, canonical(path.join(temp, 'work/door/secret.txt'))) === null, 'a link inside the folder cannot lead out of it');
  ok(inside(work, canonical(path.join(temp, 'work/door/not-there-yet.txt'))) === null, 'nor can a file not written yet');
  if (process.platform === 'win32') {
    ok(inside(work, canonical(path.join(temp, 'WORK/REAL/File.txt'))) === path.join('real', 'file.txt'), 'another letter case is the same file');
  }
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(temp, 'outside/new.txt'), path.join(temp, 'work/dangling'));
    ok(inside(work, canonical(path.join(temp, 'work/dangling'))) === null, 'a link to a file not there yet is followed too');
  }
  assert.throws(() => load('workspace.js').inside(path.join(temp, 'work'), 'door/secret.txt'), /outside/);
  ok(true, 'the workspace panel refuses the same link');
}

async function processes() {
  const { childEnv, launch } = security;
  const env = childEnv({ EXTRA: '1' }, ['my_token'], { PATH: '/bin', OPENAI_API_KEY: 'k', GITHUB_TOKEN: 't', MY_TOKEN: 'm', LC_ALL: 'C' });
  ok(env.PATH === '/bin' && env.LC_ALL === 'C' && env.EXTRA === '1' && env.MY_TOKEN === 'm' && !env.OPENAI_API_KEY && !env.GITHUB_TOKEN, 'a child gets what it needs to run and what was allowed, no secrets');
  process.env.OMNI_TEST_SECRET = 'do-not-pass';
  const { exec } = load('processes.js');
  const printed = await exec(process.execPath, ['-e', 'console.log(process.env.OMNI_TEST_SECRET || "clean")'], { stdio: ['ignore', 'pipe', 'pipe'] });
  delete process.env.OMNI_TEST_SECRET;
  ok(printed.output.trim() === 'clean', 'a command really does not see them');
  ok(launch('node', ['a b'], {}, 'linux').args[0] === 'a b', 'arguments stay a list');
  if (process.platform === 'win32') {
    const script = make('bin dir/tool.cmd', '@echo "%~1"\r\n');
    const start = launch(script, ['a & echo injected'], process.env);
    const result = await exec(start.file, start.args, { ...start.options, stdio: ['ignore', 'pipe', 'pipe'] });
    ok(result.output.trim() === '"a & echo injected"', 'a .cmd program gets an argument as text, not as a command');
    assert.throws(() => launch(script, ['"%PATH%"'], process.env), /cannot contain/);
    ok(true, 'and one that cannot be passed safely is refused');
  }
}

function variables() {
  const { childEnv, commandEnv, share, envSummary, isSecret, nameList } = security;
  const host = { PATH: '/bin', MY_PROJECT_PATH: '/p', GH_TOKEN: 't', AWS_REGION: 'r', DATABASE_URL: 'd', PGPASSWORD: 'w', GOOGLE_APPLICATION_CREDENTIALS: 'g', DOCKER_HOST: 'h' };
  ok(['GH_TOKEN', 'AWS_REGION', 'DATABASE_URL', 'PGPASSWORD', 'GOOGLE_APPLICATION_CREDENTIALS', 'DOCKER_HOST', 'NPM_TOKEN', 'OPENAI_API_KEY', 'CLIENT_SECRET'].every(isSecret) && !['MY_PROJECT_PATH', 'PATH', 'XAUTHORITY'].some(isSecret), 'secret-looking names are recognised');
  ok(!commandEnv({}, host).MY_PROJECT_PATH, 'a variable of your own is not passed until listed');
  share(nameList('MY_PROJECT_PATH, not a-name'));
  const env = commandEnv({}, host);
  ok(env.MY_PROJECT_PATH === '/p' && Object.keys(env).length === 2 && !childEnv({}, [], host).MY_PROJECT_PATH, 'a listed one reaches commands, and nothing else does');
  const said = envSummary(undefined, host);
  ok(said.includes('MY_PROJECT_PATH') && said.includes('GH_TOKEN') && !said.includes('/p\n'), 'the question names what is passed and what is kept, never the values');
  share([]);
}

function scopes() {
  const { decide, RUNS_BY_ITSELF, validArgs } = security;
  ok(decide('review', 'write') === 'ask' && decide('auto', 'write', true) === 'allow' && decide('auto', 'write', false) === 'ask' && decide('auto', 'delete') === 'ask' && decide('auto', 'exec') === 'ask', 'write, delete and run are asked about separately');
  ok(['write', 'delete', 'exec'].every((scope) => decide('read', scope) === 'deny') && ['read', 'write', 'delete', 'exec', 'network'].every((scope) => decide('off', scope) === 'deny') && decide('nonsense', 'exec') === 'ask', 'read only changes nothing, off does nothing');
  ok(decide('read', 'read', true) === 'allow' && ['review', 'auto', 'read'].every((mode) => decide(mode, 'read', false) === 'ask'), 'only full access reads outside the workspace without asking');
  ok(RUNS_BY_ITSELF.test('.git/hooks/pre-commit') && RUNS_BY_ITSELF.test('a\\.vscode\\tasks.json') && !RUNS_BY_ITSELF.test('src/git.js'), 'files that run by themselves are known');
  ok(validArgs('claude:file', ['a', 'b']) && !validArgs('claude:file', ['a', 2]) && !validArgs('claude:file', ['a', 'b', 'c']) && !validArgs('shell:run', []) && !validArgs('__proto__', []), 'a request of the wrong shape or an unlisted channel is refused');
}

// Every channel the page can call is listed, and nothing else is.
function channels() {
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const registered = [...main.matchAll(/handleWindowControl\('([^']+)'/g)].map((found) => found[1]);
  const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
  const called = [...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((found) => found[1]);
  const listed = Object.keys(security.CHANNELS);
  ok(registered.every((name) => listed.includes(name)) && called.every((name) => registered.includes(name)) && listed.every((name) => registered.includes(name)), 'the list of channels matches the app');
  ok(!/nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|webSecurity:\s*false/.test(main), 'every window stays isolated and sandboxed');
}

function keys() {
  const file = make('keys/keys.json', '{}');
  const made = load('keys.js').createKeys({ file, seal: () => null, open: () => null });
  const stand = made.set('anthropicKey', 'plain-secret');
  const sent = made.headers('https://api.anthropic.com/v1/messages', { 'x-api-key': stand });
  ok(sent['x-api-key'] === 'plain-secret' && !fs.readFileSync(file, 'utf8').includes('plain-secret'), 'with no keyring a key works for this run and is never written');
}

function child() {
  const made = new EventEmitter();
  Object.assign(made, { stdout: new PassThrough(), stderr: new PassThrough(), pid: 999999999, kill: () => {} });
  made.stdin = Object.assign(new EventEmitter(), { writable: true, write: () => true, end: () => {} });
  made.say = (row) => made.stdout.write(`${JSON.stringify(row)}\n`);
  return made;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Two chats each have a reply of their own, and stopping one leaves the other.
async function chatsApart() {
  const home = path.join(temp, 'two');
  fs.mkdirSync(home, { recursive: true });
  const env = { PATH: '', Path: '', APPDATA: path.join(temp, 'two-roaming'), LOCALAPPDATA: path.join(temp, 'two-local'), XDG_CONFIG_HOME: path.join(temp, 'two-cfg') };
  const installed = process.platform === 'win32' ? path.join(env.APPDATA, 'npm/node_modules/@anthropic-ai/claude-code/cli.js') : path.join(home, '.local/bin/claude');
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.writeFileSync(installed, '', { mode: 0o755 });
  const made = [];
  const code = load('claude-code/index.js').createClaudeCode({ home, env, start: () => made[made.push(child()) - 1] });
  const ended = [];
  const send = (chat) => code.send({ cwd: home, chat, prompt: 'go' }, { event: () => {}, ask: async () => false }).then((result) => { ended.push(chat); return result; });
  const first = send('a');
  const second = send('b');
  await wait(50);
  ok(made.length === 2 && !(await send('a')).ok, 'two chats run at once, one reply in each');
  ended.length = 0;
  code.stop('a');
  ok((await first).stopped && ended.join() === 'a', 'stopping one leaves the other');
  made[1].say({ type: 'result', is_error: false });
  ok((await second).ok, 'which ends when Claude Code says so');
  code.stop();
}

async function claude() {
  const home = path.join(temp, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = { PATH: '', Path: '', APPDATA: path.join(temp, 'roaming'), LOCALAPPDATA: path.join(temp, 'local'), XDG_CONFIG_HOME: path.join(temp, 'cfg'), SHELL: '/bin/sh' };
  let running;
  const code = load('claude-code/index.js').createClaudeCode({ home, env, start: () => (running = child()) });
  // A computer with Claude Code in /usr/local/bin would be found on macOS or Linux.
  const before = await code.status();
  const installed = process.platform === 'win32' ? path.join(env.APPDATA, 'npm/node_modules/@anthropic-ai/claude-code/cli.js') : path.join(home, '.local/bin/claude');
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.writeFileSync(installed, process.platform === 'win32' ? 'console.log("9.9.9")' : '#!/bin/sh\necho 9.9.9\n', { mode: 0o755 });
  const after = await code.status(true);
  ok(after.found === true && (before.found === false || process.platform !== 'win32'), 'Look again finds Claude Code installed since');

  const seen = [];
  let done = false;
  const reply = code.send({ cwd: home, prompt: 'go' }, { event: (event) => seen.push(event), ask: async () => false }).then((result) => { done = true; return result; });
  await wait(50);
  running.say({ type: 'system', subtype: 'init', session_id: 's1' });
  running.say({ type: 'system', subtype: 'task_started', task_id: 't1', description: 'Long build' });
  running.say({ type: 'result', is_error: false });
  await wait(100);
  ok(!done && seen.some((event) => event.name === 'background' && event.target === 'Long build'), 'a reply stays open while background work runs');
  running.say({ type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed' });
  running.say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Built.' } } });
  running.say({ type: 'result', is_error: false });
  const result = await reply;
  ok(result.ok && seen.some((event) => event.text === 'Built.'), 'and ends once what follows it is written');
  code.stop();
}

(async () => {
  try {
    links();
    places();
    await processes();
    variables();
    scopes();
    await chatsApart();
    channels();
    keys();
    await claude();
    const { quietRead } = require('../websearch');
    assert.ok(quietRead('WebSearch') && quietRead('WebFetch', { url: 'https://example.com/a' }));
    for (const url of ['http://localhost:47615/', 'http://192.168.1.1/', 'file:///etc/passwd', undefined]) assert.ok(!quietRead('WebFetch', { url }), String(url));
    assert.ok(!quietRead('Bash', { command: 'curl https://example.com' }));
    count += 1;
    console.log('PASS public pages are read without asking, nothing else is');
    const { carriesData } = require('../websearch');
    for (const url of ['https://example.com/news/2026/12/27/a-long-article-title-about-something-that-happened', 'https://en.wikipedia.org/wiki/Electron?useskin=vector']) assert.ok(!carriesData(url), url);
    for (const url of [`https://evil.example/?d=${'a'.repeat(80)}`, `https://evil.example/${'Zm9vYmFy'.repeat(8)}`, `https://${'a'.repeat(50)}.evil.example/`, 'https://user:pw@evil.example/']) {
      assert.ok(carriesData(url) && !quietRead('WebFetch', { url }), url);
    }
    count += 1;
    console.log('PASS an address stuffed with data is asked about');
    console.log(`${count} passed`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().then(() => process.exit(0), (error) => {
  console.error(error.stack);
  process.exit(1);
});
