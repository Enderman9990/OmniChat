// The real Claude Code of this computer, in a throwaway config folder and
// answered by a stand-in model on this computer: no account, nothing billed.
// Skipped where it is not installed, unless OMNI_REAL_CLAUDE says it must be.
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn } = require('child_process');
const { createClaudeCode } = require('../claude-code');

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-claude-cli-'));
let failed = 0;
const check = (name, value) => (value === true || (failed += 1), console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const work = path.join(T, 'project');
fs.mkdirSync(work);

// Asks to write ok.txt once per request that has no tool answer yet.
function answer(res, content, stop) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', { message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  content.forEach((block, index) => {
    const tool = block.type === 'tool_use';
    send('content_block_start', { index, content_block: tool ? { type: 'tool_use', id: block.id, name: block.name, input: {} } : { type: 'text', text: '' } });
    send('content_block_delta', { index, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } });
    send('content_block_stop', { index });
  });
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
  send('message_stop', {});
  res.end();
}

const target = path.join(work, 'ok.txt');
const model = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
    const request = JSON.parse(body);
    const last = [...request.messages].reverse().find((m) => m.role === 'user');
    const answered = JSON.stringify(last || '').includes('"tool_result"');
    const canWrite = (request.tools || []).some((t) => t.name === 'Write');
    if (canWrite && !answered) return answer(res, [{ type: 'tool_use', id: `toolu_${Date.now()}`, name: 'Write', input: { file_path: target, content: 'ok' } }], 'tool_use');
    answer(res, [{ type: 'text', text: 'done' }], 'end_turn');
  });
});

const clean = { ...process.env, CLAUDE_CONFIG_DIR: path.join(T, 'config'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL']) delete clean[name];

// Printed only when no terminal command is found, to see how this copy differs.
async function explain(code, status, env) {
  const platform = require(`../claude-code/${{ win32: 'windows', darwin: 'mac' }[process.platform] || 'linux'}`);
  const file = platform.cliPlaces({ home: os.homedir(), env, platform: process.platform }).find((item) => fs.existsSync(item));
  console.log('INFO version', status.version, 'found', (await code.builtins()).length, 'file', file, file && fs.statSync(file).size);
  if (!file) return;
  const text = fs.readFileSync(fs.realpathSync(file), 'latin1');
  for (const match of [...text.matchAll(/name:"(hooks|theme|rewind)"/g)].slice(0, 4)) console.log('INFO at', JSON.stringify(text.slice(match.index - 60, match.index + 60)));
}

async function chat() {
  const env = { ...clean, ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.address().port}`, ANTHROPIC_API_KEY: 'test-only-key' };
  const code = createClaudeCode({ env, profile: () => true });
  const status = await code.status();
  check('the installed tool is found and says its version', status.found && /^\d+\./.test(status.version) || status);
  const listed = await code.warm({ cwd: work, model: 'haiku', mode: 'manual' });
  check('it lists its slash commands', listed.some((c) => c.name === 'compact') || listed.slice(0, 3));
  const screen = listed.filter((c) => c.terminal).map((c) => c.name);
  check('the ones only its terminal has are read from the program itself', ['hooks', 'theme', 'rewind'].every((name) => listed.some((c) => c.name === name)) && screen.length > 20 || [listed.length, screen]);
  if (!screen.length) await explain(code, status, env);
  const used = await code.usage();
  check('it says what plan and usage there is', Array.isArray(used?.limits) || used);
  const events = [], asked = [];
  let allow = false;
  const hooks = { event: (e) => events.push(e), ask: async (tool) => { asked.push(tool); return allow; } };
  const options = { cwd: work, prompt: 'make ok.txt', model: 'haiku', effort: 'low', mode: 'manual' };
  const refused = await code.send(options, hooks);
  check('it asks before writing, and a no is kept to', refused.ok && asked.join() === 'Write' && !fs.existsSync(target) || [refused, asked]);
  allow = true;
  events.length = 0;
  const allowed = await code.send(options, hooks);
  check('a yes writes the file', allowed.ok && fs.readFileSync(target, 'utf8') === 'ok' || [allowed, asked]);
  check('the steps and the reply arrive as they happen', events.some((e) => e.type === 'tool' && e.tool.verb === 'Write' && e.tool.done) && events.some((e) => e.type === 'text') || events);
  check('the chat is listed', code.chats().some((c) => c.id === allowed.id && c.title) || code.chats());
  const messages = await code.read(allowed.id);
  check('and reads back with its change', messages.some((m) => m.parts?.some((p) => p.tool?.lines.some(([sign, text]) => sign === '+' && text === 'ok'))) || messages);
  const again = await code.send({ ...options, id: allowed.id, mode: 'acceptEdits' }, hooks);
  check('a chat is continued under the same id', again.ok && again.id === allowed.id || again);
  if (!again.ok) console.log('INFO events', JSON.stringify(events).slice(-1500));
  events.length = 0;
  const local = await code.send({ ...options, id: allowed.id, mode: 'plan', prompt: '/context' }, hooks);
  const follow = await code.aside({ ...options, id: allowed.id, mode: 'plan' }, 'and then?', [{ question: 'what did I ask', response: 'a file' }]);
  check('a side question with its history is answered', follow.ok && !!follow.text || follow);
  check('a slash command answers', local.ok && events.some((e) => e.type === 'text' && /context/i.test(e.text)) || [local, events]);
  code.stop();
}

// The sign-in itself, without an account. Only on a build machine: elsewhere it
// would open a browser in front of someone.
async function signIn() {
  const env = { ...clean, CLAUDE_CONFIG_DIR: path.join(T, 'signed-out') };
  const opened = path.join(T, 'opened.txt');
  if (process.platform === 'linux') {
    // A default browser of our own, which writes down what it is given.
    const browser = path.join(T, 'browser.sh');
    fs.writeFileSync(browser, `#!/bin/sh\necho "$1" >> '${opened}'\n`, { mode: 0o755 });
    fs.mkdirSync(path.join(T, 'data', 'applications'), { recursive: true });
    fs.writeFileSync(path.join(T, 'data', 'applications', 'omni-test.desktop'), `[Desktop Entry]\nType=Application\nName=Test\nExec=${browser} %u\nMimeType=x-scheme-handler/http;x-scheme-handler/https;\n`);
    fs.mkdirSync(path.join(T, 'cfg'), { recursive: true });
    fs.writeFileSync(path.join(T, 'cfg', 'mimeapps.list'), '[Default Applications]\nx-scheme-handler/http=omni-test.desktop\nx-scheme-handler/https=omni-test.desktop\ntext/html=omni-test.desktop\n');
    Object.assign(env, { XDG_DATA_HOME: path.join(T, 'data'), XDG_CONFIG_HOME: path.join(T, 'cfg'), BROWSER: 'false' });
    delete env.XDG_CURRENT_DESKTOP;
    delete env.DESKTOP_SESSION;
  }
  let child = null, said = '', used = null;
  const code = createClaudeCode({ env, start: (file, args, options) => {
    used = options.env;
    child = spawn(file, args, options);
    child.stdout.on('data', (d) => { said += d; });
    child.stderr.on('data', (d) => { said += d; });
    return child;
  } });
  check('a fresh setup is signed out', (await code.status()).signedIn === false);
  check('sign-in starts', code.login() === true);
  for (let i = 0; i < 60 && !/https:\/\//.test(said); i += 1) await wait(500);
  await wait(4000);
  check('it offers a sign-in link and keeps waiting without a terminal', /https:\/\//.test(said) && child.exitCode === null || [child.exitCode, said.replace(/https?:\S+/g, '<link>').slice(0, 300)]);
  check('nothing overrides the default browser', !('BROWSER' in used));
  if (process.platform === 'linux') {
    const url = fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8') : '';
    check('the default browser is the one that opens', /^https:\/\/\S*(claude|anthropic)/m.test(url) || url.slice(0, 80));
  }
  code.endLogin();
}

(async () => {
  const code = createClaudeCode({ env: clean });
  if (!(await code.status()).found) {
    if (process.env.OMNI_REAL_CLAUDE === 'required') check('Claude Code is installed', false);
    else console.log('SKIP Claude Code is not installed here');
    return;
  }
  await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
  await chat();
  if (process.env.CI) await signIn();
})().catch((error) => {
  failed += 1;
  console.log('HARNESS FAIL', error.message);
}).finally(async () => {
  model.close();
  await wait(1000);
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5 }); } catch { /* still in use */ }
  process.exit(failed ? 1 : 0);
});
