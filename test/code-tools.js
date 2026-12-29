// Codex and Antigravity inside the app, against stand-ins in a temporary home.
// Nothing is signed in to and nothing is billed: node test/code-tools.js
const path = require('path'), fs = require('fs'), os = require('os');
const root = path.join(__dirname, '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-tools-test-'));
const [home, work, bin, codexHome, agyHome] = ['home', 'project', 'bin', 'codex', 'agy'].map((name) => {
  const folder = path.join(T, name);
  fs.mkdirSync(folder, { recursive: true });
  return folder;
});
for (const [from, to] of [['codex.js', path.join(bin, 'codex.js')], ['agy.js', path.join(bin, 'agy.js')]]) fs.copyFileSync(path.join(__dirname, 'standins', from), to);
const env = { ...process.env, PATH: bin, Path: bin, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, CODEX_HOME: codexHome, AGY_HOME: agyHome, CODEX_PROJECT: work };

let failed = 0;
const check = (name, value) => (value === true || (failed += 1), console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value)));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const { createCodex } = require(path.join(root, 'claude-code', 'codex'));
const { createAntigravity, toolOf, limitsOf } = require(path.join(root, 'claude-code', 'antigravity'));
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

async function codex() {
  const tool = createCodex({ env, home });
  put(path.join(codexHome, 'signed-out'), '');
  const out = await tool.status();
  check('Codex is found, and knows it is signed out', out.found && out.version === '9.9.9' && out.signedIn === false || out);
  tool.login();
  await wait(2000);
  check('its sign-in runs without a window', (await tool.status()).signedIn === true);
  tool.endLogin();
  const chats = await tool.chats();
  check('its chats are listed', chats.length === 1 && chats[0].title === 'Fix the total' && tool.folders()[0] === work || chats);
  const messages = await tool.read('t-1');
  check('a chat reads back with its edits', messages[0].text === 'Fix the total' && messages[1].parts[1].tool.added === 2 && messages[1].parts[1].tool.removed === 1 || messages);
  const events = [];
  const asked = [];
  const made = path.join(work, 'made-by-codex.txt');
  const hooks = (yes) => ({ event: (e) => events.push(e), ask: async (name, input) => { asked.push([name, input]); return yes; } });
  const denied = await tool.send({ cwd: work, chat: 'a', prompt: 'go', mode: 'manual' }, hooks(false));
  check('a refused change is not made', denied.ok && !fs.existsSync(made) && events.some((e) => e.type === 'tool' && e.tool.failed) || [denied, events]);
  events.length = 0;
  const allowed = await tool.send({ cwd: work, chat: 'a', id: 't-1', prompt: 'go', mode: 'manual' }, hooks(true));
  check('an allowed one is made', allowed.ok && allowed.id === 't-1' && fs.existsSync(made) || [allowed, events]);
  check('the reply, its thinking and +2 −1 are reported', events.some((e) => e.type === 'thought') && events.some((e) => e.type === 'text' && e.text === 'Working on it.')
    && events.some((e) => e.type === 'tool' && e.tool.added === 2 && e.tool.removed === 1) && events.some((e) => e.type === 'doing' && e.name === 'thinking') || events);
  check('the question shows the change', asked.at(-1)[0] === 'Edit' && asked.at(-1)[1].new_string === 'new\nmore' || asked.at(-1));
  const helper = events.filter((e) => e.type === 'tool' && e.tool.id === 'helper:t-2').at(-1)?.tool;
  check('a helper agent has its own row, with its task, its step and whether it is done', helper?.verb === 'Agent' && helper.target === 'Check the docs' && helper.output === 'Run ls docs' && helper.done === true || helper);
  const command = events.filter((e) => e.type === 'tool' && e.tool.id === 'x1').map((e) => e.tool);
  check('a command shows its output as it runs, and how long it took', command[1].output === 'running tests' && !command[1].done && command.at(-1).ms === 4200 || command);
  const behind = await tool.background('t-1');
  check('background commands are listed and can be stopped', behind[0].command === 'npm run dev' && await tool.stopBackground('t-1', behind[0].process) === true && (await tool.background('t-1')).length === 0 || behind);
  const commands = await tool.warm({ cwd: work });
  check('skills and terminal commands are listed', commands.some((c) => c.name === 'deploy') && commands.some((c) => c.name === 'compact') && commands.some((c) => c.name === 'plugins' && c.terminal) || commands);
  await tool.send({ cwd: work, chat: 'a', id: 't-1', prompt: '/deploy now', mode: 'plan' }, hooks(true));
  const turn = JSON.parse(fs.readFileSync(path.join(codexHome, 'turn.json'), 'utf8'));
  check('a skill is sent as a skill, and Plan only may not write', turn.input[1].type === 'skill' && turn.input[0].text === 'now' && turn.sandboxPolicy.type === 'readOnly' || turn);
  check('/compact shortens the chat', (await tool.send({ cwd: work, chat: 'a', id: 't-1', prompt: '/compact' }, hooks(true))).ok === true);
  const waiting = tool.send({ cwd: work, chat: 'a', id: 't-1', prompt: 'wait' }, hooks(true));
  await wait(800);
  tool.stop('a');
  check('Stop ends it', (await waiting).stopped === true);
  const usage = await tool.usage();
  check('usage shows both limits', usage.plan === 'plus' && usage.limits.map((l) => `${l.name} ${l.percent}`).join() === '5-hour limit 42,Week 7' || usage);
  check('models come from Codex', (await tool.models())[0][0] === 'gpt-stand-in');
  check('only a slash command reaches a terminal', tool.terminalScript({ cwd: work }, '/plugins & calc') === null && fs.readFileSync(tool.terminalScript({ cwd: work }, '/plugins'), 'utf8').includes('/plugins'));
  tool.stop();
}

async function antigravity() {
  const tool = createAntigravity({ env, home, store: path.join(T, 'agy-chats.json') });
  put(path.join(agyHome, 'signed-out'), '');
  const out = await tool.status();
  check('Antigravity is found, and knows it is signed out', out.found && out.version === '1.9.9' && out.signedIn === false || out);
  tool.login();
  await wait(2000);
  check('its sign-in runs without a window', (await tool.status()).signedIn === true);
  tool.endLogin();
  const events = [];
  const result = await tool.send({ cwd: work, chat: 'b', prompt: '-rf is just text', mode: 'acceptEdits' }, { event: (e) => events.push(e), ask: async () => false });
  const run = JSON.parse(fs.readFileSync(path.join(agyHome, 'run.json'), 'utf8'));
  check('a message goes in as data, never as an option', result.ok && result.id === 'conv-1' && run.said === '-rf is just text' && run.args.join(' ') === '--input-format stream-json --output-format stream-json --mode accept-edits' || [result, run]);
  const tools = events.filter((e) => e.type === 'tool').map((e) => e.tool);
  check('a written file shows +2, a command its output', tools[0].verb === 'Write' && tools[0].added === 2 && tools[1].verb === 'Run' && tools[1].output === 'hi' || tools);
  check('the reply arrives in pieces, with thinking told', events.filter((e) => e.type === 'text').map((e) => e.text).join('') === 'All done.' && events.some((e) => e.name === 'thinking') || events);
  check('the chat is kept and reads back', tool.chats()[0].title === '-rf is just text' && tool.read('conv-1')[1].parts.length === 3 && tool.folders()[0] === work || tool.chats());
  check('odd values never become options', !/evil|--x|dangerously/.test(tool.args({ model: '--evil', effort: '--x', id: '-x', mode: 'nonsense' }).join(' ')));
  const edit = toolOf('e', { state: 'DONE', tool_info: { name: 'replace_file_content', parameters: { TargetFile: 'a.js', TargetContent: 'a', ReplacementContent: 'b\nc' } } });
  check('an edit shows +2 −1', edit.verb === 'Update' && edit.added === 2 && edit.removed === 1 || edit);
  put(path.join(home, '.gemini', 'config', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Look it over\n---\nBody');
  put(path.join(home, '.gemini', 'config', 'plugins', 'kit', 'skills', 'lint', 'SKILL.md'), '---\ndescription: Lint it\n---\n');
  const commands = await tool.warm({ cwd: work });
  check('skills, those of plugins included, are listed', ['review', 'lint'].every((name) => commands.some((c) => c.name === name && !c.terminal)) && commands.some((c) => c.name === 'permissions' && c.terminal) || commands);
  const usage = await tool.usage();
  check('usage is read', usage.plan === 'Pro' && usage.limits[0].percent === 20 || usage);
  check('models come from agy', (await tool.models())[0][0] === 'gemini-stand-in-medium');
  check('a limit is named by its models', limitsOf({ groups: [{ name: 'Gemini Models', buckets: [{ name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.87 }] }] })[0].name === 'Gemini Models \u00b7 weekly');
}

codex().then(antigravity).catch((error) => { failed += 1; console.log('HARNESS FAIL', error.stack); }).finally(() => {
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 3 }); } catch { /* still in use */ }
  process.exit(failed ? 1 : 0);
});
