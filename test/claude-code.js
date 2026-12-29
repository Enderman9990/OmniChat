// Claude Code in the app, against a stand-in tool and made-up chats in a
// temporary home folder. No real chat is read and nothing is billed: npm test
const { app, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const root = process.env.ROOT ? path.resolve(process.env.ROOT) : path.join(__dirname, '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-claude-test-'));
const home = path.join(T, 'home');
const work = path.join(T, 'project');
const put = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
};
fs.mkdirSync(work, { recursive: true });

// The stand-in speaks the tool's own protocol: one tool call that needs a yes.
const STANDIN = `
// type:"local-jsx",name:"hooks",description:"Manage hooks"
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('9.9.9 (Stand-in)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'login') {
  fs.rmSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'signed-out'), { force: true });
  process.exit(0);
}
if (args[0] === 'auth') {
  const out = fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'signed-out'));
  console.log(JSON.stringify({ loggedIn: !out }));
  process.exit(out ? 1 : 0);
}
const out = (row) => process.stdout.write(JSON.stringify(row) + '\\n');
let buffered = '', prompt = '';
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  const lines = buffered.split('\\n');
  buffered = lines.pop();
  for (const line of lines.filter(Boolean)) {
    const row = JSON.parse(line);
    if (row.type === 'control_request' && row.request.subtype === 'side_question') { out({ type: 'control_response', response: { subtype: 'success', request_id: row.request_id, response: { response: 'On the side: ' + row.request.question + (row.request.history ? ' (after ' + row.request.history.length + ')' : '') } } }); continue; }
    if (row.type === 'control_request' && row.request.subtype === 'get_usage') { out({ type: 'control_response', response: { subtype: 'success', request_id: row.request_id, response: { subscription_type: 'pro', rate_limits: { limits: [{ kind: 'session', group: 'session', percent: 96.7, resets_at: '2026-12-26T18:20:00Z' }, { kind: 'weekly_all', group: 'weekly', percent: 10, resets_at: '2027-01-02T15:00:00Z' }] } } } }); continue; }
    if (row.type === 'control_request') out({ type: 'control_response', response: { subtype: 'success', request_id: row.request_id, response: { account: { subscriptionType: 'Claude Pro' }, commands: [{ name: 'compact', description: 'Shorten the chat' }, { name: 'context', description: 'Show what is used' }, { name: 'config', description: 'A screen' }] } } });
    if (row.type === 'user') {
      fs.appendFileSync(path.join(process.cwd(), 'pids.txt'), process.pid + ' ');
      prompt = typeof row.message.content === 'string' ? row.message.content : row.message.content.map((block) => block.text || block.type).join(' ');
      fs.writeFileSync(path.join(process.cwd(), 'prompt.txt'), prompt);
      fs.writeFileSync(path.join(process.cwd(), 'args.json'), JSON.stringify(args));
      // Each chat still being answered has a session of its own, as the real tool's do.
      out({ type: 'system', subtype: 'init', session_id: prompt === 'wait' ? require('crypto').randomUUID() : '33333333-3333-4333-8333-333333333333', model: 'stand-in' });
      out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } });
      out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Weighing it.' } } });
      if (prompt === 'wait') out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'w1', name: 'Write' } } });
      if (prompt === 'wait') out({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"file_path":"page.html","content":"<h1>Half writ' } } });
      if (prompt === '/newthing') { out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: "/newthing isn't available in this environment." } } }); return out({ type: 'result', subtype: 'success', is_error: false, result: 'done' }); }
      if (prompt === 'wait') return out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'server_tool_use', name: 'web_search' } } });
      out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Working on **it**.' } } });
      if (prompt === 'helper') {
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'h1', name: 'Task', input: { description: 'Check the docs' } }] } });
        out({ type: 'assistant', parent_tool_use_id: 'h1', message: { content: [{ type: 'tool_use', id: 'h2', name: 'Bash', input: { command: 'ls docs' } }] } });
        out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'h1', content: 'Found it' }] } });
      }
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: 'made.txt' } }] } });
      out({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'made.txt' } } });
    } else if (row.type === 'control_response') {
      const allowed = row.response.response.behavior === 'allow';
      if (allowed) fs.writeFileSync(path.join(process.cwd(), 'made.txt'), 'ok');
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: !allowed }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const windows = process.platform === 'win32';
for (const folder of ['Desktop', 'Downloads']) fs.mkdirSync(path.join(home, folder), { recursive: true });
const bin = windows ? path.join(T, 'bin') : path.join(home, '.local', 'bin');
if (windows) put(path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'), STANDIN);
else {
  put(path.join(T, 'standin.js'), STANDIN);
  put(path.join(bin, 'claude'), `#!/bin/sh\n# type:"local-jsx",name:"hooks",description:"Manage hooks"\nELECTRON_RUN_AS_NODE=1 exec '${process.execPath}' '${path.join(T, 'standin.js')}' "$@"\n`, 0o755);
}

// Two chats from the command line, one of them also known to the desktop app.
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '44444444-4444-4444-8444-444444444444'];
const row = (data) => JSON.stringify(data);
const chat = (id, lines) => put(path.join(T, 'config', 'projects', 'p', `${id}.jsonl`), `${lines.join('\n')}\n`);
chat(ids[0], [
  row({ type: 'user', cwd: work, message: { role: 'user', content: '<system-reminder>hidden</system-reminder>Fix the bug' } }),
  row({ type: 'assistant', message: { model: 'claude-opus-5-6', content: [{ type: 'text', text: 'Looking.' }] } }),
  row({ type: 'assistant', message: { model: 'claude-opus-5-6', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }),
  row({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: 'src/cart.js', old_string: 'const total = 0;\nreturn total;', new_string: 'const total = items.reduce((sum, i) => sum + i.price, 0);\nreturn total;' } },
    { type: 'tool_use', id: 'd1', name: 'TodoWrite', input: { todos: [{ content: 'Find the bug', status: 'completed' }, { content: 'Fix the total', status: 'in_progress' }, { content: 'Run the tests', status: 'pending' }] } }] } }),
  row({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'ok' }, { type: 'tool_result', tool_use_id: 'd1', content: 'ok' }] } }),
  'half a li'
]);
chat(ids[1], [row({ type: 'user', cwd: work, message: { content: 'Second' } }), row({ type: 'custom-title', customTitle: 'Named <b>chat</b>' })]);
chat(ids[2], [row({ type: 'user', cwd: work, message: { content: 'Put away' } })]);
const appData = windows ? path.join(T, 'roaming') : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.config');
const sessions = path.join(appData, 'Claude', 'claude-code-sessions', 'a', 'o');
put(path.join(sessions, 'local_1.json'), row({ cliSessionId: ids[0], cwd: work, title: 'From the desktop app', model: 'claude-sonnet-5-6', effort: 'high', lastActivityAt: Date.now() + 1000 }));
put(path.join(sessions, 'local_2.json'), row({ cliSessionId: ids[2], cwd: work, title: 'Archived', isArchived: true }));

// Codex and Antigravity have stand-ins beside Claude Code's.
for (const name of ['codex', 'agy']) put(path.join(bin, `${name}.js`), fs.readFileSync(path.join(__dirname, 'standins', `${name}.js`), 'utf8'));
for (const name of ['codex-home', 'agy-home']) put(path.join(T, name, 'signed-out'), '');

Object.assign(process.env, {
  CODEX_HOME: path.join(T, 'codex-home'), AGY_HOME: path.join(T, 'agy-home'), CODEX_PROJECT: work,
  HOME: home, USERPROFILE: home, APPDATA: path.join(T, 'roaming'), LOCALAPPDATA: path.join(T, 'local'),
  CLAUDE_CONFIG_DIR: path.join(T, 'config'), XDG_CONFIG_HOME: path.join(home, '.config'),
  PATH: `${bin}${path.delimiter}${process.env.PATH}`
});

let failed = 0;
const check = (name, value) => (value === true || (failed += 1), console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const { createClaudeCode, toolView } = require(path.join(root, 'claude-code'));

async function tool() {
  const winBits = require(path.join(root, 'claude-code', 'windows'));
  const macBits = require(path.join(root, 'claude-code', 'mac'));
  const linuxBits = require(path.join(root, 'claude-code', 'linux'));
  const where = { home: '/h', env: { PATH: '' } };
  const has = (list, end) => list.some((item) => item.replace(/\\/g, '/').endsWith(end));
  check('each system looks in its own places', has(winBits.cliPlaces(where), '.local/bin/claude.exe') && has(winBits.desktopData(where), 'AppData/Roaming/Claude')
    && has(macBits.cliPlaces(where), '/opt/homebrew/bin/claude') && has(macBits.desktopData(where), 'Library/Application Support/Claude')
    && has(linuxBits.cliPlaces(where), '/usr/bin/claude') && has(linuxBits.desktopData(where), '.config/Claude'));

  const code = createClaudeCode();
  const status = await code.status();
  check('it knows when the tool is signed in', status.signedIn === true || status);
  put(path.join(T, 'config', 'signed-out'), '');
  check('and when it is not', (await code.status()).signedIn === false);
  code.login();
  await wait(2500);
  check('signing in runs without a window', (await code.status()).signedIn === true);
  code.endLogin();
  check('the installed tool is found', status.found && status.version === '9.9.9' || status);
  const chats = code.chats();
  check('chats of the command line and the desktop app are listed, newest first, without archived ones',
    chats.map((c) => c.title).join('|') === 'From the desktop app|Named <b>chat</b>' && chats[0].source === 'Desktop app' && chats[0].effort === 'high' && chats[1].source === 'Command line' || chats);
  const messages = await code.read(ids[0]);
  check('a chat reads back without the hidden notes', messages.length === 2 && messages[0].text === 'Fix the bug' && messages[1].parts[0].text === 'Looking.' && messages[1].parts[1].tool.verb === 'Run' && messages[1].parts[1].tool.target === 'ls' || messages);
  const change = toolView('e', 'Edit', { file_path: 'a.js', old_string: 'one\ntwo\nthree', new_string: 'one\n2\n2b\nthree' });
  check('an edit shows only the lines it changes', change.verb === 'Update' && change.added === 2 && change.removed === 1 && change.lines.map((l) => l.join('')).join() === '-two,+2,+2b' || change);
  check('only a chat id is read', (await code.read('../../x')).length === 0);

  const flags = code.flags({ model: '--evil', effort: 'huge', mode: 'nonsense', id: 'x', fork: true, addDirs: ['-rf'], disallowed: '--x', instructions: '--y' }).join(' ');
  check('odd values never become options', !/evil|huge|nonsense|resume|fork|-rf|--x|--y|dangerously/.test(flags) && flags.includes('--permission-mode manual') || flags);
  const full = code.flags({ model: 'opus', effort: 'max', mode: 'bypassPermissions', id: ids[0], fork: true });
  check('chosen options are passed on', ['--model opus', '--effort max', '--allow-dangerously-skip-permissions', `--resume ${ids[0]}`, '--fork-session'].every((part) => full.join(' ').includes(part)) || full);

  const events = [];
  const made = path.join(work, 'made.txt');
  const denied = await code.send({ cwd: work, prompt: 'go' }, { event: (e) => events.push(e), ask: async () => false });
  check('a refused tool does nothing', denied.ok && !fs.existsSync(made) && events.some((e) => e.type === 'tool' && e.tool.failed) || [denied, events]);
  events.length = 0;
  const allowed = await code.send({ cwd: work, prompt: 'go', id: ids[0] }, { event: (e) => events.push(e), ask: async () => true });
  const said = events.filter((e) => e.type !== 'doing');
  check('an allowed one runs and the reply arrives', allowed.ok && fs.existsSync(made) && said.map((e) => e.type).join() === 'start,thought,text,tool,tool' && said[4].tool.done === true || [allowed, events]);
  const did = events.filter((e) => e.type === 'doing').map((e) => e.name).join();
  check('it says what the model is doing, step by step', did === 'thinking,Write,asking,thinking' || did);
  fs.rmSync(made, { force: true });
  const waiting = code.send({ cwd: work, prompt: 'wait' }, { event: () => {}, ask: async () => false });
  await wait(1500);
  check('one message at a time', (await code.send({ cwd: work, prompt: 'go' }, {})).ok === false);
  code.stop();
  check('Stop ends it', (await waiting).stopped === true);
  const pids = () => fs.readFileSync(path.join(work, 'pids.txt'), 'utf8').trim().split(' ');
  fs.rmSync(path.join(work, 'pids.txt'));
  const listed = await code.warm({ cwd: work });
  check('it lists every command before anything is sent', listed.slice(0, 4).map((c) => c.name).join() === 'compact,context,config,hooks' && listed[3].terminal === true || listed);
  // Too few could be read from this stand-in, so the known ones fill in.
  check('a copy that cannot be read still offers the usual commands', ['theme', 'rewind'].every((name) => listed.some((c) => c.name === name && c.terminal)) || listed.length);
  const script = fs.readFileSync(code.terminalScript({ cwd: work, id: ids[0] }, '/hooks'), 'utf8');
  check('a terminal command opens the same chat with it typed', script.includes(`--resume ${ids[0]}`) && script.includes('/hooks') && script.includes(work) || script);
  check('nothing else can be put into that script', ['/hooks & calc', '/hooks "x', 'calc', '/hooks\ncalc'].every((bad) => code.terminalScript({ cwd: work }, bad) === null));
  const quiet = { event: () => {}, ask: async () => true };
  const one = await code.send({ cwd: work, prompt: 'go' }, quiet);
  await code.send({ cwd: work, prompt: 'go', id: one.id }, quiet);
  check('one running tool answers the messages that follow', pids().length === 2 && pids()[0] === pids()[1] || pids());
  await code.send({ cwd: work, prompt: 'go', id: one.id, effort: 'high' }, quiet);
  check('a changed setting starts a new one', pids()[2] !== pids()[1] || pids());
  const rows = [];
  await code.send({ cwd: work, prompt: 'helper' }, { event: (e) => { if (e.type === 'tool' && e.tool.id === 'h1') rows.push(JSON.parse(JSON.stringify(e.tool))); }, ask: async () => true });
  check('a helper agent has its own row, with the step it is on', rows.some((r) => r.verb === 'Agent' && r.output === 'Run ls docs' && !r.done) && rows.at(-1).done === true || rows);
  code.stop();
  fs.rmSync(made, { force: true });
  check('a folder that is gone is said so', /gone/.test((await code.send({ cwd: path.join(T, 'none'), prompt: 'go' }, {})).error));
}

app.setPath('userData', path.join(T, 'ud'));
app.setPath('documents', T);
BrowserWindow.prototype.show = function () {};
BrowserWindow.prototype.maximize = function () {};
let main = null;
let approvals = 0;
let approval = null; // the last question's scale and size, beside the app's
app.on('browser-window-created', (_e, win) => {
  if (main) {
    win.webContents.once('did-finish-load', async () => {
      await wait(1200);
      if (win.isDestroyed()) return;
      approvals += 1;
      approval = { scale: win.webContents.getZoomFactor(), app: main.webContents.getZoomFactor(), width: win.getBounds().width };
      win.webContents.executeJavaScript("document.getElementById('allow').click()");
    });
    return;
  }
  main = win;
  win.webContents.once('did-finish-load', () => tool().then(() => ui(win))
    .catch((e) => { failed += 1; console.log('HARNESS FAIL', e.message); })
    .finally(() => {
      try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 3 }); } catch { /* still in use */ }
      app.exit(failed ? 1 : 0);
    }));
});

async function ui(win) {
  const js = (code) => win.webContents.executeJavaScript(`(async()=>{const $=(s)=>document.querySelector(s);const $$=(s)=>[...document.querySelectorAll(s)];const wait=(ms)=>new Promise(r=>setTimeout(r,ms));${code}})()`, true);
  const shot = async (name) => { if (!process.env.SHOTS) return; await wait(900); await win.webContents.capturePage(); await wait(300); fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  await wait(2500);
  fs.rmSync(path.join(sessions, 'local_1.json'));
  check('the switch is hidden in Chat', await js(`$('[data-appmode="chat"]').click(); return $('#claudeSwitch').hidden`));
  check('and shown in Code', await js(`$('[data-appmode="code"]').click(); await wait(100); return !$('#claudeSwitch').hidden`));
  await js(`$('#claudeBtn').click(); await wait(2500);`);
  check('the icon changes and the name stays', await js(`await wait(800); document.getAnimations().forEach((x)=>{try{x.finish()}catch{}}); return $$('.brand-name > span').length === 2 && getComputedStyle($('.brand-claude')).opacity === '1' && getComputedStyle($$('.brand-name > span')[1]).opacity === '1'`));
  check('it shows the version and no choice of copies', await js(`return $('#ccUses').textContent === 'v9.9.9' && !$('.cc-choose') && !$('#cc').innerText.includes('It works in') || $('#ccUses').textContent`));
  check('the view turns into Claude Code', await js(`return document.body.classList.contains('claude') && getComputedStyle($('#thread').parentElement).display === 'none' && getComputedStyle($('#cc')).display !== 'none'`));
  check('its chats are listed, names shown as text', await js(`return $$('.cc-chat').length === 2 && !$('#ccList b b') || $('#ccList').innerHTML`));
  check('models, effort and permissions can be chosen', await js(`return $('#ccModel').options.length >= 5 && $('#ccEffort').options.length === 6 && $('#ccMode').options.length === 5`));
  check('the Spotify player stays in this view', await js(`const card = $('.spotify'); return !card || getComputedStyle(card).display !== 'none'`));
  await shot('claude-home');
  put(path.join(T, 'config', 'signed-out'), '');
  await js(`$('#ccRefresh').click(); for (let i = 0; i < 100 && !$('#ccThread [data-cc-login]'); i += 1) await wait(100);`);
  await shot('claude-signin');
  check('signed out, it offers one button to sign in', await js(`return !!$('#ccThread [data-cc-login]') || $('#ccThread').innerText`));
  fs.rmSync(path.join(T, 'config', 'signed-out'));
  await js(`$('#ccRefresh').click(); for (let i = 0; i < 100 && $('#ccThread [data-cc-login]'); i += 1) await wait(100);`);
  check('and the offer goes once signed in', await js(`return !$('#ccThread [data-cc-login]') && !!$('.cc-chat')`));
  await js(`$('[data-chat="${ids[0]}"]').click(); await wait(800); $('#ccEffort').value='high';`);
  check('opening a chat shows it with its own settings', await js(`return $('#ccThread').innerText.includes('Fix the bug') && $('#ccModel').value === 'claude-opus-5-6' || [$('#ccEffort').value, $('#ccModel').value]`));
  await shot('claude-chat');
  put(path.join(work, 'src', 'cart.js'), 'const total = 1;\n');
  await js(`$('.cc-open').click(); await wait(900);`);
  check('a file of the chat opens beside it', await js(`return $('#ccPane').classList.contains('open') && $('#ccPaneBody .cc-edit').value.includes('const total') && $('.cc-tab.active').innerText.includes('cart.js') || $('#ccPane').innerText`));
  await shot('claude-side');
  await js(`$('#ccPaneClose').click(); await wait(400);`);
  check('nothing outside the folder is read', await js(`return !!(await window.omni.claude.file(${JSON.stringify(work)}, '../home/x')).error`));
  await js(`$('#ccInput').focus(); await wait(2500); $('#ccInput').value='/co'; $('#ccInput').dispatchEvent(new Event('input')); await wait(400);`);
  await shot('claude-commands');
  check('typing / offers the commands', await js(`return ['compact', 'context'].every((name) => $('#ccCommands [data-command="' + name + '"]')) && $('#ccCommands').classList.contains('open') || $('#ccCommands').innerHTML`));
  await js(`$('#ccInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));`);
  check('Tab takes one', await js(`return $('#ccInput').value === '/compact ' && !$('#ccCommands').classList.contains('open') || $('#ccInput').value`));
  await js(`$('#ccInput').value='go'; $('#ccSend').click(); await wait(5000);`);
  check('the approval window is at the app\'s scale', !!approval && Math.abs(approval.scale - approval.app) < 0.01 && Math.abs(approval.width - 640 * approval.app) <= 2 || approval);
  check('the thinking can be read', await js(`return $('.cc-thought')?.textContent.includes('Weighing it.') || $('#ccThread').innerHTML.slice(0, 300)`));
  check('a message is sent, asked about and answered', await js(`return $('#ccThread').innerText.includes('Working on it.') && !!$('#ccThread .cc-tool') && $('#ccSend').title === 'Send' || $('#ccThread').innerText`) === true && approvals === 1 && fs.existsSync(path.join(work, 'made.txt')));
  check('a run of steps is told in one line, and the to-dos stay in view', await js(`const s=$('#ccThread .cc-steps > summary');return !!s && /edited cart\\.js/i.test(s.textContent) && /ran a command/i.test(s.textContent) && $('#ccThread .cc-tasks').textContent.includes('1 of 3 done') && !$('#ccThread .cc-steps').open || $('#ccThread').innerHTML.slice(0, 600)`));
  check('and the line opens to the steps', await js(`$('#ccThread .cc-steps > summary').click(); await wait(300); return $('#ccThread .cc-steps').open && $$('#ccThread .cc-steps .cc-tool').length >= 2`));
  await js(`$('#ccMoreBtn').click(); await wait(600);`);
  await shot('claude-more');
  const args = JSON.parse(fs.readFileSync(path.join(work, 'args.json'), 'utf8')).join(' ');
  check('with what was chosen', args.includes(`--resume ${ids[0]}`) && args.includes('--effort high') && args.includes('--permission-mode manual') || args);
  await js(`$('#ccNew').click(); await wait(400); $('#ccInput').value='wait'; $('#ccSend').click(); await wait(2500);`);
  await shot('claude-doing');
  check('while it works, it shows what it is doing and for how long', await js(`return !$('#ccDoing').hidden && $('#ccDoing').innerText.includes('Searching the web') && /\\ds/.test($('#ccDoing em').textContent) || $('#ccDoing').innerText`));
  const spaces = path.join(T, 'OmniChat Claude');
  check('a new chat gets a workspace of its own', fs.readdirSync(spaces).length === 1 && await js(`return $('#ccFolder').title.includes('OmniChat Claude') && !!$('#ccChange')`) === true || fs.readdirSync(spaces));
  check('what it is writing shows as it arrives', await js(`return $('#ccThread .cc-live')?.textContent.includes('<h1>Half writ') && $('#ccThread').innerText.includes('page.html') || $('#ccThread').innerText`));
  check('and so does its thinking', await js(`return $('.cc-thought').textContent.includes('Weighing it.')`));
  await js(`$('#ccDoing button').click(); await wait(900);`);
  await shot('claude-live');
  check('pressing the line shows the file being written beside the chat', await js(`return $('#ccPane').classList.contains('open') && $('#ccPaneBody .cc-written').textContent.includes('<h1>Half writ') && $('#ccPaneBody strong').textContent.includes('page.html') || $('#ccPane').innerText`));
  await js(`$('#ccSend').click(); await wait(1200);`);
  check('the line goes when it stops', await js(`return $('#ccDoing').hidden && $('#ccSend').title === 'Send'`));
  const startOne = () => js(`$('#ccNew').click(); await wait(400); $('#ccInput').value='wait'; $('#ccSend').click(); await wait(2500);`);
  await startOne();
  await js(`$('#ccNew').click(); await wait(500);`);
  check('another chat can be opened while one is being answered', await js(`return $('#ccSend').title === 'Send' && $('#ccDoing').hidden && $$('#ccList .cc-spin').length === 1 || $('#ccList').innerText`));
  await js(`$('#ccInput').value='wait'; $('#ccSend').click(); await wait(2500);`);
  check('and each has a reply of its own going', await js(`return $('#ccSend').title === 'Stop' && $$('#ccList .cc-spin').length === 2 || $('#ccList').innerHTML.slice(0, 500)`));
  await js(`$('#ccSend').click(); await wait(1500);`);
  check('stopping one leaves the other running', await js(`return $('#ccSend').title === 'Send' && $$('#ccList .cc-spin').length === 1 || $('#ccList').innerHTML.slice(0, 500)`));
  await js(`$('#ccList .cc-spin').closest('[data-chat]').click(); await wait(700);`);
  check('going back shows the reply still being written', await js(`return $('#ccSend').title === 'Stop' && !$('#ccDoing').hidden && $('.cc-thought').textContent.includes('Weighing it.') || $('#ccThread').innerText`));
  await js(`$('#ccSend').click(); await wait(1500);`);
  const key = async (keyCode) => {
    win.webContents.focus();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    await wait(300);
  };
  const type = (text) => js(`const i = $('#ccInput'); i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input'));`);
  const idle = () => js(`for (let i = 0; i < 80 && $('#ccSend').title !== 'Send'; i += 1) await wait(100);`);
  await js(`$('[data-chat="${ids[0]}"]').click(); await wait(600);`);
  await type('plain words'); await key('Enter'); await wait(1500); await idle();
  check('Enter sends a message', await js(`return $('#ccInput').value === '' && $('#ccThread').innerText.includes('plain words') || $('#ccInput').value`));
  await type('/comp'); await key('Enter'); await wait(1500); await idle();
  check('Enter runs the highlighted command at once', await js(`return $('#ccInput').value === '' && [...document.querySelectorAll('#ccThread .message.user .bubble')].at(-1).textContent === '/compact' || $('#ccInput').value`));
  await type('/help'); await key('Enter');
  check('/help lists the commands and leaves the box empty', await js(`return $('#ccInput').value === '' && !$('#ccAside').hidden && $('#ccAside').innerText.includes('/btw') || $('#ccInput').value`));
  await type('/btw what was that'); await key('Enter'); await wait(1500);
  check('/btw answers on the side, outside the chat', await js(`return $('#ccPane').innerText.includes('On the side: what was that') && !$('#ccThread').innerText.includes('On the side') && $('#ccPane').classList.contains('open') || $('#ccPane').innerText`));
  await js(`const box = $('#ccPaneBody textarea'); box.value = 'and then?'; box.dispatchEvent(new Event('input', { bubbles: true })); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await wait(1200);`);
  check('a side chat takes follow-ups that remember it', await js(`return $('#ccPane').innerText.includes('On the side: and then? (after 1)') || $('#ccPane').innerText`));
  await js(`$('.cc-tool .cc-open').click(); await wait(900);`);
  check('a file opens in a second tab', await js(`return $$('.cc-tab').length === 2 && !!$('#ccPaneBody .cc-code') || $('#ccTabs').innerText`));
  const widths = () => js(`return [$('#ccPane').getBoundingClientRect().width, $('.main').getBoundingClientRect().width]`);
  await js(`await wait(600);`);
  // A Linux computer with no keyring is told so once, over everything: it would take the drag.
  // A build machine's screen is small, and at full size the panes have no width
  // to trade, so these drags are done with the app drawn smaller.
  const zoomWas = win.webContents.getZoomFactor();
  win.webContents.setZoomFactor(0.7);
  await js(`await wait(700); $('#ccPane').getBoundingClientRect(); document.getAnimations().forEach((x) => { try { x.finish(); } catch { /* endless */ } }); await wait(300);`);
  const before = await widths();
  const edge = await js(`$('#keyringOverlay').style.display = 'none'; const r = $('#ccResize').getBoundingClientRect(); return { x: Math.round(r.left + 3), y: Math.round(r.top + 200) }`);
  // Sent through the debugger: a hidden window drops ordinary mouse input.
  win.webContents.debugger.attach();
  const mouse = (type, x, buttons) => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y: edge.y, button: 'left', buttons, clickCount: 1 });
  await mouse('mousePressed', edge.x, 1);
  for (const step of [40, 80, 120]) await mouse('mouseMoved', edge.x - step, 1);
  await mouse('mouseReleased', edge.x - 120, 0);
  win.webContents.debugger.detach();
  await wait(700);
  const hit = await js(`const e = document.elementFromPoint(${edge.x}, ${edge.y}); return e && (e.id || e.className)`);
  const after = await widths();
  check('dragging the edge shares out the window', after[0] > before[0] + 60 && after[1] < before[1] - 60 || [before, after, edge, hit]);
  const cart = path.join(work, 'src', 'cart.js');
  const field = (selector, value) => js(`const box = $('${selector}'); box.value = ${JSON.stringify(value)}; box.dispatchEvent(new Event('input', { bubbles: true }));`);
  const press = () => js(`$('#ccPaneBody [data-save]').click(); await wait(700);`);
  await field('#ccPaneBody .cc-edit', 'const total = 2;\n');
  await press();
  check('an edited file is saved to the workspace', fs.readFileSync(cart, 'utf8') === 'const total = 2;\n' || fs.readFileSync(cart, 'utf8'));
  await field('#ccPaneBody .cc-name', 'src/basket.js');
  await press();
  check('renaming it moves the file', fs.existsSync(path.join(work, 'src', 'basket.js')) && !fs.existsSync(cart) && await js(`return $('.cc-tab.active').innerText.includes('basket.js')`) === true);
  put(path.join(work, 'taken.js'), 'keep me');
  await field('#ccPaneBody .cc-name', 'taken.js');
  await press();
  check('another file is not replaced without asking', fs.readFileSync(path.join(work, 'taken.js'), 'utf8') === 'keep me');
  await field('#ccPaneBody .cc-name', 'src/basket.js');
  const refused = await js(`const ask = (name) => window.omni.claude.save({ cwd: ${JSON.stringify(work)}, name, text: 'x', base: null }); return Promise.all(['../out.js', '.git/hooks/pre-commit', '.claude/settings.json'].map(ask))`);
  check('nothing is saved outside the folder or into .git and .claude', refused.every((answer) => answer.error) && !fs.existsSync(path.join(T, 'out.js')) && !fs.existsSync(path.join(work, '.git')) || refused);
  await js(`const reply = $('#ccThread .message.assistant .cc-reply'); reply.insertAdjacentHTML('beforeend', '<div class="code-block" data-lang="python"><div class="code-head"><button type="button" data-action="copy">Copy</button></div><pre><code>print(1)</code></pre></div>'); const copy = reply.querySelector('.code-block [data-action="copy"]'); copy.insertAdjacentHTML('beforebegin', '<button type="button" data-keep>Save</button>'); reply.querySelector('[data-keep]').click(); await wait(700);`);
  await press();
  check('a block of code can be saved as a file', fs.existsSync(path.join(work, 'snippet.py')) && fs.readFileSync(path.join(work, 'snippet.py'), 'utf8') === 'print(1)' || await js(`return $('#ccPane').innerText`));
  await js(`$('.cc-tab.active .cc-tab-close').click(); await wait(600);`);
  const side = () => js(`return [$('#sidebar').getBoundingClientRect().width, $('.main').getBoundingClientRect().width]`);
  // On a small screen the side pane would give up the width first, so it is put away.
  await js(`$('#ccPane').classList.remove('open'); $('#sidebar').getBoundingClientRect(); document.getAnimations().forEach((x) => { try { x.finish(); } catch { /* endless */ } }); await wait(300);`);
  const narrow = await side();
  const grip = await js(`$('#keyringOverlay').style.display = 'none'; const r = $('#sideResize').getBoundingClientRect(); return { x: Math.round(r.left + 3), y: Math.round(r.top + 300) }`);
  win.webContents.debugger.attach();
  const pull = (type, x, buttons) => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y: grip.y, button: 'left', buttons, clickCount: 1 });
  await pull('mousePressed', grip.x, 1);
  for (const step of [30, 60, 90]) await pull('mouseMoved', grip.x + step, 1);
  await pull('mouseReleased', grip.x + 90, 0);
  win.webContents.debugger.detach();
  await wait(700);
  await js(`$('#sidebar').getBoundingClientRect(); document.getAnimations().forEach((x) => { try { x.finish(); } catch { /* endless */ } }); await wait(300);`);
  const wide = await side();
  check('dragging the sidebar wider leaves the chat less room', wide[0] > narrow[0] + 60 && wide[1] < narrow[1] - 40 || [narrow, wide]);
  await shot('claude-edit');
  await js(`$('#sideResize').dispatchEvent(new MouseEvent('dblclick')); $('#sidebar').getBoundingClientRect(); document.getAnimations().forEach((x) => { try { x.finish(); } catch { /* endless */ } }); await wait(300);`);
  const back = () => js(`$('#ccPane').classList.add('open'); $('#sidebar').getBoundingClientRect(); document.getAnimations().forEach((x) => { try { x.finish(); } catch { /* endless */ } }); await wait(300);`);
  check('a double click puts it back', Math.abs((await side())[0] - narrow[0]) <= 2 || await side());
  win.webContents.setZoomFactor(zoomWas);
  await js(`await wait(700);`);
  await back();
  check('the text box stays inside the window beside the pane', await js(`const r = $('#cc .dock').getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= $('#ccPane').getBoundingClientRect().left + 1 || [r.bottom, innerHeight, r.right]`));
  await shot('claude-btw');
  await js(`$('.cc-tab.active .cc-tab-close').click(); await wait(600);`);
  check('closing a tab goes to the other', await js(`return $$('.cc-tab').length === 1 && !!$('#ccPaneBody textarea')`));
  await js(`$('.cc-tab-close').click(); await wait(800);`);
  check('closing the last one closes the pane', await js(`return !$('#ccPane').classList.contains('open')`));
  await js(`$('#ccAsideClose').click();`);
  // A build machine may have animations switched off; this check is about them.
  win.webContents.debugger.attach();
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  check('closing eases out, then it is gone', await js(`const card = $('#ccAside'); getComputedStyle(card).opacity;
    const moving = card.getAnimations().map((x) => x.transitionProperty);
    card.getAnimations().forEach((x) => x.finish());
    return ['opacity', 'translate', 'display'].every((name) => moving.includes(name)) && getComputedStyle(card).display === 'none' || [moving, getComputedStyle(card).display]`));
  win.webContents.debugger.detach();
  await js(`const data = new DataTransfer(); data.items.add(new File(['a note'], 'note.txt', { type: 'text/plain' })); $('#cc').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })); await wait(400);`);
  check('a dropped file is attached', await js(`return $('#ccFiles').innerText.includes('note.txt') || $('#ccFiles').innerHTML`));
  await type('read it'); await key('Enter'); await wait(1500); await idle();
  const got = fs.readFileSync(path.join(work, 'prompt.txt'), 'utf8');
  check('and goes with the message', got.includes('a note') && got.includes('read it') || got);
  check('replies have Copy and Try again', await js(`return !!$('#ccThread .message.assistant:last-child [data-cc="retry"]') && !!$('#ccThread [data-cc="edit"]')`));
  await js(`for (let i = 0; i < 80 && $('#ccPlan').hidden; i += 1) await wait(100);`);
  check('the plan and what is used show at the top', await js(`return $('#ccPlan').innerText.trim() === 'Claude Pro · 5h 97% · week 10%' || $('#ccPlan').innerText`));
  await js(`$('#ccPlan').click(); await wait(2500);`);
  await shot('claude-usage');
  check('a click shows each limit and when it resets', await js(`return $$('#ccAside .cc-limit').length === 2 && /resets/.test($('#ccAside').innerText) || $('#ccAside').innerText`));
  await js(`$('#ccAsideClose').click();`);
  check('the side panel button works here too', await js(`return getComputedStyle($('#canvasBtn')).display !== 'none'`));
  await js(`$('#mcpBtn').click(); await wait(900);`);
  check('MCP has its own labelled button and opens on this view\'s list', await js(`return $('#mcpBtn').textContent.trim() === 'MCP' && $('#mcpOverlay').classList.contains('open') && $('#mcpTitle').textContent === 'For Claude Code' || $('#mcpTitle').textContent`));
  await shot('claude-mcp');
  const list = JSON.stringify({ mcpServers: { calc: { command: 'node', args: ['--version'] } } });
  await js(`$('#mcpServers').value = ${JSON.stringify(list)}; $('#mcpSave').click(); for (let i = 0; i < 80; i += 1) { if ((await window.omni.agent.info()).claudeServers) break; await wait(100); }`);
  check('saving it leaves Chat\'s and Code\'s lists alone', await js(`const s = await window.omni.agent.info(); return !!s.claudeServers && !s.servers && !s.chatServers || s`));
  await js(`$('[data-mcp="chat"]').click(); await wait(500);`);
  check('and each tab shows its own', await js(`return $('#mcpServers').value === '' && $('#mcpTitle').textContent === 'For Chat'`));
  await js(`$('#mcpClose').click(); await wait(400); $('#ccInput').value='with servers'; $('#ccSend').click(); await wait(4000);`);
  const flagged = JSON.parse(fs.readFileSync(path.join(work, 'args.json'), 'utf8'));
  const at = flagged.indexOf('--mcp-config');
  check('Claude Code is started with its list', at > 0 && JSON.parse(fs.readFileSync(flagged[at + 1], 'utf8')).mcpServers.calc.command === 'node' || flagged);
  await js(`$('#mcpBtn').click(); await wait(700); $('[data-mcp="claude"]').click(); await wait(400); $('#mcpRules [data-mode="plan"]').click(); await wait(500);`);
  check('Claude Code\'s permissions are chosen there too', await js(`return $('#ccMode').value === 'plan' && $('#mcpRules .mode.selected').dataset.mode === 'plan' && !$('[data-tool="tools"]') || $('#ccMode').value`));
  await shot('claude-rules');
  await js(`$('#mcpRules [data-mode="manual"]').click(); await wait(300); $('[data-mcp="chat"]').click(); await wait(500); $('#mcpRules [data-mode="off"]').click(); await wait(700);`);
  check('Chat and Code keep their own permissions', await js(`const s = await window.omni.agent.info(); return s.chatMode === 'off' && s.mode === 'review' && (await window.omni.agent.list('chat')).length === 0 && (await window.omni.agent.list('code')).length > 0 || s`));
  await js(`$('#mcpRules [data-mode="review"]').click(); await wait(900); $('#mcpClose').click(); await wait(400); $('#filesBtn').click(); await wait(1500);`);
  check('the workspace panel shows the chat\'s folder', await js(`return getComputedStyle($('#filesBtn')).display !== 'none' && $('#wsOverlay').classList.contains('open') && $('#wsRoot').textContent.endsWith('project') || $('#wsRoot').textContent`));
  await js(`for (const name of ['made.txt', 'taken.js']) { $('#wsList [data-file="' + name + '"]').click(); await wait(400); }`);
  await shot('claude-workspace');
  check('several files open as tabs, ready for the editor', await js(`return $$('#wsTabs .ws-tab').length === 2 || $('#wsTabs').innerText`));
  await js(`$('#wsOverlay').classList.remove('open');`);
  put(path.join(work, 'model.glb'), Buffer.from([103, 108, 84, 70, 0, 0, 1, 2]));
  put(path.join(work, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEhQAAAABJRU5ErkJggg==', 'base64'));
  const { shell } = require('electron');
  const shown = [];
  shell.showItemInFolder = (file) => shown.push(file);
  await js(`$('#ccInput').value='make things'; $('#ccSend').click(); await wait(4000);`);
  check('the files a reply made are listed, however they were made', await js(`const list = $$('#ccThread .message.assistant').at(-1).querySelector('.cc-files'); return !!list && list.innerText.includes('args.json') || $('#ccThread').innerText.slice(-600)`));
  const link = (name) => js(`const reply = $$('#ccThread .message.assistant').at(-1); reply.insertAdjacentHTML('beforeend', '<a href="${name}">open</a>'); reply.lastElementChild.click(); await wait(900);`);
  await link('dot.png');
  check('a picture is shown', await js(`const img = $('#ccPaneBody img.cc-media'); return !!img && img.naturalWidth === 1 || $('#ccPaneBody').innerText`));
  await link('model.glb');
  check('a file that cannot be read says where it is', await js(`return $('#ccPaneBody .cc-nofile b').textContent === 'model.glb' || $('#ccPaneBody').innerText`));
  await shot('claude-anyfile');
  await js(`$('#ccPaneBody [data-reveal]').click(); await wait(500);`);
  check('and can be shown in its folder', shown.length === 1 && shown[0].endsWith('model.glb') || shown);
  check('a network address is never touched', await js(`const a = await window.omni.claude.reveal(${JSON.stringify(work)}, '//server/share/x'); return !!a.error`) === true && shown.length === 1);
  // Linux starts a real terminal program, so this is left to the other two.
  if (process.platform !== 'linux') {
    const opened = [];
    const openPath = shell.openPath;
    shell.openPath = async (file) => { opened.push(fs.readFileSync(file, 'utf8')); return ''; };
    await js(`$('#ccInput').value='/newthing'; $('#ccSend').click(); await wait(4000);`);
    check('a command only the terminal has, new ones too, is opened there', opened.length === 1 && opened[0].includes('/newthing') && await js(`return $$('#ccThread .message.assistant').at(-1).innerText.includes('works only in')`) === true || [opened, await js(`return $('#ccThread').innerText.slice(-400)`)]);
    shell.openPath = openPath;
  }
  check('the page cannot name another folder', await js(`return (await window.omni.claude.send({ prompt: 'go', cwd: ${JSON.stringify(T)} })).ok === false`));
  await js(`$('#claudeBtn').click(); await wait(1200);`);
  check('switching back brings the usual view', await js(`return !document.body.classList.contains('claude') && getComputedStyle($('#cc')).display === 'none' && getComputedStyle($('#input')).display !== 'none'`));
  await shot('claude-back');
  await js(`$('#claudeBtn').click(); await wait(800); $('[data-appmode="chat"]').click(); for (let i = 0; i < 60 && document.body.classList.contains('claude'); i += 1) await wait(100);`);
  await js(`$('[data-appmode="code"]').click(); await wait(300); $('#claudeBtn').click(); await wait(1500);`);
  await new Promise((resolve) => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
  await wait(3000);
  check('the app opens where it was left', await js(`return document.body.classList.contains('claude')`));
  // With the desktop app installed as well, there is still nothing to choose.
  put(path.join(appData, 'Claude', 'claude-code', '1.0.0', windows ? 'claude.exe' : 'claude'), '#!/bin/sh\necho 1.0.0\n', 0o755);
  await js(`$('#ccRefresh').click(); await wait(2500);`);
  check('both installed asks nothing and lists every chat', await js(`return !$('.cc-choose') && $$('.cc-chat').length === 2 && $('#ccUses').textContent === 'v9.9.9' || $('#ccThread').innerText`));
  await js(`$('[data-appmode="chat"]').click(); await wait(400);`);
  check('choosing Chat leaves it', await js(`return !document.body.classList.contains('claude') && $('#claudeSwitch').hidden`));
  await others(js, shot);
}

// The Code button offers the three tools; Codex and Antigravity sign in and answer.
async function others(js, shot) {
  const until = (test) => `for (let i = 0; i < 100 && !(${test}); i += 1) await wait(100);`;
  await js(`$('[data-appmode="code"]').click(); await wait(400);`);
  await shot('code-picker');
  check('Code alone opens no picker', await js(`return $('#toolPop').hidden`));
  check('the arrow offers the three tools by name', await js(`$('#toolCaret').click(); return !$('#toolPop').hidden && $$('[data-tool-pick]').map((b) => b.innerText.trim()).join() === 'Claude Code,Codex,Antigravity' || $('#toolPop').innerText`));
  check('a click elsewhere leaves the usual Code view', await js(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); return $('#toolPop').hidden && !document.body.classList.contains('claude')`));
  for (const [id, name, signedOut, made] of [['codex', 'Codex', 'codex-home', 'made-by-codex.txt'], ['antigravity', 'Antigravity', 'agy-home', 'made-by-agy.txt']]) {
    await js(`$('[data-appmode="code"]').click(); await wait(200); $('[data-tool-pick="${id}"]').click(); ${until("document.body.classList.contains('claude') && $('#ccThread [data-cc-login]')")}`);
    await shot(`${id}-signin`);
    check(`${name}'s models are in the menu`, await js(`${until("$('#ccModel').options.length > 1")} return $('#ccModel').options.length > 1 && /stand-in/i.test($('#ccModel').textContent) || $('#ccModel').textContent`));
    check(`${name} is named as itself and offers to sign in`, await js(`return $('.cc-head strong').textContent === '${name}' && $('#claudeBtn').textContent.includes('${name}') && !!$('#ccThread [data-cc-login]') && !$('#cc').innerText.includes('Claude') || $('#cc').innerText`));
    if (id === 'codex') {
      const at = (file) => path.join(T, signedOut, file);
      const start = `$('#ccThread [data-cc-login]').click(); ${until("$('#ccThread [data-cc-link]:not([hidden])')")}`;
      fs.writeFileSync(at('stall'), '');
      await js(start);
      check('a waiting sign-in offers its page and a way out', await js(`return $('#ccThread [data-cc-link]').href === 'https://auth.example.com/go?x=1' && !!$('#ccThread [data-cc-cancel]')`));
      check('Cancel puts the button back', await js(`$('#ccThread [data-cc-cancel]').click(); await wait(300); return !$('#ccThread [data-cc-login]').disabled && !$('#ccThread [data-cc-link]')`));
      await js(start);
      fs.writeFileSync(at('refuse'), '');
      check('a sign-in that stops says why instead of waiting', await js(`${until("!$('#ccThread [data-cc-cancel]')")} return !$('#ccThread [data-cc-login]').disabled && /port is busy/.test($('.toast').textContent) || $('.toast')?.textContent`));
      fs.rmSync(at('refuse'));
      fs.rmSync(at('stall'));
    }
    await js(`$('#ccThread [data-cc-login]').click(); ${until("!$('#ccThread [data-cc-login]')")}`);
    check(`${name} signs in from that button`, !fs.existsSync(path.join(T, signedOut, 'signed-out')));
    await js(`$('#ccNew').click(); await wait(600); $('#ccInput').value='go'; $('#ccSend').click(); ${until("$('#ccSend').title === 'Send' && $('#ccThread .cc-files')")}`);
    await shot(`${id}-chat`);
    check(`${name} answers and shows what it edited`, await js(`return /\\+2/.test($('#ccThread .cc-files')?.textContent) && $('#ccThread .cc-files').textContent.includes('${made}') || $('#ccThread').innerText`));
    if (id === 'codex') check('a background command is shown, with the time each command took', await js(`${until("!$('#ccBg').hidden")} return $('#ccBg').innerText.includes('npm run dev') && /4s/.test($('#ccThread').textContent) || [$('#ccBg').innerText, $('#ccThread').innerText]`));
    await js(`$('#ccInput').value='/skills'; $('#ccSend').click(); ${until("$('#ccPaneBody .cc-doc')")}`);
    check(`${name}'s commands open beside the chat`, await js(`return $('#ccPane').classList.contains('open') && $('#ccPaneBody .cc-doc').textContent.includes('/usage') || $('#ccPane').innerText`));
    await js(`$('#ccPaneClose').click(); await wait(300); $('#claudeBtn').click(); await wait(800);`);
  }
  // Taken away, it says so and how to install it, as Claude Code does.
  fs.rmSync(path.join(bin, 'codex.js'));
  await js(`$('#claudeBtn').click(); await wait(800); $('#toolCaret').click(); await wait(200); $('[data-tool-pick="codex"]').click(); await wait(1500); $('#ccRefresh').click(); ${until("$('#ccThread .cc-setup')")}`);
  await shot('codex-missing');
  check('a tool that is not installed says so, with the official command', await js(`return $('#ccThread').innerText.includes("isn't on this computer") && /chatgpt\\.com\\/codex\\/install/.test($('#ccThread .cc-setup')?.textContent) || $('#ccThread').innerText`));
}

app.on('window-all-closed', () => {});
require(path.join(root, 'main.js'));
