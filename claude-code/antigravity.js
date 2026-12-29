'use strict';

// Antigravity inside OmniChat, driven through `agy` in its headless mode: one
// line of JSON in for a message, events out. Headless it cannot stop to ask, so
// a tool that needs a yes is refused unless the chosen permissions allow it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCli, lines, parse, folderGone, skillsIn, typedCommand } = require('./cli');

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODES = { plan: ['--mode', 'plan'], manual: [], acceptEdits: ['--mode', 'accept-edits'], auto: ['--mode', 'auto'], bypassPermissions: ['--dangerously-skip-permissions'] };
// The terminal's commands (its reference, 2026) that only its own screen has.
const TERMINAL = [
  ['agents', 'Agents'], ['agy-customizations', 'Customize Antigravity'], ['artifact', 'Review artifacts'], ['browser', 'Do a task in the browser'], ['changelog', 'What changed'],
  ['config', 'Settings'], ['context', 'What fills the context'], ['credits', 'AI credits'], ['feedback', 'Send feedback'], ['goal', 'Work toward a goal'], ['hooks', 'Hooks'],
  ['keybindings', 'Keyboard shortcuts'], ['learn', 'Save what was learned'], ['logout', 'Sign out'], ['mcp', 'MCP servers'], ['permissions', 'Permission rules'],
  ['rewind', 'Go back to an earlier point'], ['schedule', 'Run a task later'], ['statusline', 'Status line'], ['swarm', 'Many agents on one task'], ['tasks', 'Background tasks'],
  ['theme', 'Colors'], ['thinking', 'Show full thinking'], ['voice', 'Voice input']
];

const rows = (text) => String(text ?? '').replace(/\r/g, '').replace(/\n$/, '').split('\n');
const pick = (object, ...keys) => {
  for (const key of keys) if (object?.[key] !== undefined && object[key] !== '') return object[key];
  return undefined;
};

/** A tool step as a card: a command, a file change with its lines, a read or a search. */
function toolOf(id, step) {
  const info = step.tool_info || {};
  const name = String(info.name || step.tool_name || 'tool');
  const given = info.parameters || {};
  const file = pick(given, 'TargetFile', 'AbsolutePath', 'FilePath', 'file_path', 'path', 'DirectoryPath', 'SearchPath');
  const command = pick(given, 'CommandLine', 'command');
  const chunks = given.ReplacementChunks || (given.TargetContent !== undefined || given.ReplacementContent !== undefined ? [given] : []);
  const whole = pick(given, 'CodeContent', 'content');
  let verb = name;
  let target = command ?? file ?? pick(given, 'Query', 'query', 'Url', 'url', 'Pattern', 'Instruction') ?? '';
  let all = [];
  if (/invoke_?subagent/i.test(name)) {
    const asked = Array.isArray(given.Subagents) ? given.Subagents : [given];
    verb = 'Agent';
    target = asked.map((one) => pick(one || {}, 'Role', 'TypeName', 'TaskName', 'Prompt') || '').filter(Boolean).join(', ');
    all = asked.map((one) => pick(one || {}, 'Prompt')).filter(Boolean).map((line) => ['', rows(line)[0]]);
  } else if (command !== undefined) {
    verb = 'Run';
    if (rows(command).length > 1) all = rows(command).map((line) => ['', line]);
  } else if (chunks.length) {
    verb = 'Update';
    all = chunks.flatMap((chunk) => [...(chunk.TargetContent ? rows(chunk.TargetContent).map((line) => ['-', line]) : []),
      ...(chunk.ReplacementContent ? rows(chunk.ReplacementContent).map((line) => ['+', line]) : [])]);
  } else if (file && whole !== undefined) {
    verb = 'Write';
    all = rows(whole).map((line) => ['+', line]);
  } else if (/view|read|list/i.test(name)) verb = 'Read';
  else if (/grep|search|find|codebase/i.test(name)) verb = /web/i.test(name) ? 'Search the web' : 'Search';
  else if (/url|fetch|browser/i.test(name)) verb = 'Fetch';
  const shown = all.slice(0, 40).map(([sign, line]) => [sign, line.slice(0, 300)]);
  if (all.length > 40) shown.push(['', `… ${all.length - 40} more lines`]);
  const tool = { id, name, verb, target: rows(target)[0].slice(0, 200), lines: shown, added: all.filter(([s]) => s === '+').length, removed: all.filter(([s]) => s === '-').length,
    done: step.state === 'DONE', failed: !!info.error };
  if (tool.done && Number.isFinite(step.duration_seconds)) tool.ms = step.duration_seconds * 1000;
  const output = info.error?.message || (verb === 'Run' && tool.done ? String(info.output || '').trim() : '');
  if (output) tool.output = rows(output).slice(0, 40).join('\n');
  return tool;
}

// What the usage command answers, whatever its exact shape: anything with a
// name and how much is left or used.
function limitsOf(value, group = '', out = []) {
  if (Array.isArray(value)) value.forEach((item) => limitsOf(item, group, out));
  else if (value && typeof value === 'object') {
    const label = String(pick(value, 'group', 'group_name', 'name', 'model_group', 'label') || group);
    const span = String(pick(value, 'limit', 'window', 'limit_name', 'type') || '');
    let used = Number(pick(value, 'used_percent', 'percent_used', 'usedPercent'));
    const left = Number(pick(value, 'remaining_percent', 'percent_remaining', 'remainingPercent'));
    const fraction = Number(pick(value, 'remaining_fraction', 'remainingFraction'));
    if (!Number.isFinite(used) && Number.isFinite(left)) used = 100 - left;
    if (!Number.isFinite(used) && Number.isFinite(fraction)) used = 100 - fraction * 100;
    if (Number.isFinite(used)) out.push({ name: [group || label, span].filter(Boolean).join(' · ') || 'Limit', percent: Math.round(used), resets: String(pick(value, 'reset_time', 'resets_at', 'resetTime', 'reset') || '') });
    else for (const item of Object.values(value)) if (item && typeof item === 'object') limitsOf(item, label, out);
  }
  return out;
}

/** @param {{ store: string }} options store is the file the app keeps these chats in. */
// Puts OmniChat's servers in Antigravity's list, beside the person's own, which
// are left as they are. A list that cannot be read is not written over.
const OURS = 'omnichat-';
function syncServers(home, list) {
  const file = path.join(home, '.gemini', 'config', 'mcp_config.json');
  const found = fs.existsSync(file);
  if (!found && !Object.keys(list).length) return;
  const text = found ? fs.readFileSync(file, 'utf8') : '';
  const data = text.trim() ? JSON.parse(text) : {};
  const theirs = Object.entries(data.mcpServers || {}).filter(([name]) => !name.startsWith(OURS));
  const mine = Object.entries(list).map(([name, { command, args, env }]) => [OURS + name, { command, ...(args ? { args: args.map(String) } : {}), ...(env ? { env } : {}) }]);
  if (!mine.length && theirs.length === Object.keys(data.mcpServers || {}).length) return;
  const next = `${JSON.stringify({ ...data, mcpServers: Object.fromEntries([...theirs, ...mine]) }, null, 2)}\n`;
  if (next === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next, { mode: 0o600 });
}

function createAntigravity({ store, ...options }) {
  const cli = createCli({ exe: 'agy', own: /^(AGY|GEMINI|GOOGLE|ANTIGRAVITY)_/i, ...options });
  const running = new Map(); // app chat -> the program answering it
  const gemini = path.join(cli.home, '.gemini');

  // agy does not document where it keeps a chat's messages, so the app keeps
  // the ones it took part in.
  const saved = () => {
    const list = parse((() => { try { return fs.readFileSync(store, 'utf8'); } catch { return ''; } })());
    return Array.isArray(list) ? list : [];
  };
  function keep(chat) {
    const list = [chat, ...saved().filter((item) => item.id !== chat.id)].slice(0, 100);
    try {
      fs.writeFileSync(store, JSON.stringify(list), { mode: 0o600 });
    } catch { /* the chat still works, it is only not listed later */ }
  }

  const chats = () => saved().map(({ messages: _messages, ...chat }) => ({ ...chat, source: 'Antigravity' }));
  const read = (id) => saved().find((chat) => chat.id === id)?.messages || [];
  const folders = () => saved().map((chat) => chat.cwd);

  const value = (text) => (/^[\w.\/:-]+$/.test(String(text || '')) && !String(text).startsWith('-') ? String(text) : '');
  function args(options) {
    const out = ['--input-format', 'stream-json', '--output-format', 'stream-json'];
    if (value(options.id)) out.push('--conversation', value(options.id));
    if (value(options.model)) out.push('--model', value(options.model));
    if (EFFORTS.includes(options.effort)) out.push('--effort', options.effort);
    out.push(...(MODES[options.mode] || []));
    for (const folder of options.addDirs || []) out.push('--add-dir', folder);
    return out;
  }

  // What is typed, with attached files: text goes along, pictures are saved where it can read them.
  function content(options) {
    let text = String(options.prompt);
    if (!options.id && options.instructions) text = `${options.instructions}\n\n${text}`;
    for (const file of (options.files || []).slice(0, 10)) {
      if (!file.image) text += `\n\nAttached file ${String(file.name)}:\n\n${String(file.data).slice(0, 200000)}`;
      else {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-picture-'));
        const to = path.join(folder, path.basename(String(file.name)) || 'picture.png');
        fs.writeFileSync(to, Buffer.from(String(file.data), 'base64'));
        text += `\n\nAttached picture: ${to}`;
      }
    }
    return text;
  }

  function send(options, { event }) {
    const cwd = String(options.cwd || '');
    if (running.has(options.chat)) return Promise.resolve({ ok: false, error: 'Antigravity is still working on the last message.' });
    if (!cli.locate()) return Promise.resolve({ ok: false, error: 'Antigravity was not found on this computer.' });
    if (folderGone(cwd)) return Promise.resolve({ ok: false, error: `The folder of this chat is gone: ${cwd || 'none chosen'}` });
    return new Promise((resolve) => {
      const child = cli.spawn(args(options), { cwd });
      const earlier = options.id ? saved().find((chat) => chat.id === options.id) : null;
      const answer = { role: 'assistant', parts: [] };
      let id = options.id || '';
      let errors = '';
      let result = null;
      let streamed = null;
      const text = (more) => {
        const last = answer.parts.at(-1);
        if (last?.text !== undefined) last.text += more;
        else answer.parts.push({ text: more });
        event({ type: 'text', text: more });
      };
      const heard = (line) => {
        const row = parse(line);
        if (row?.event === 'init') {
          id = row.conversation_id || id;
          event({ type: 'start', id, model: row.init?.model });
          event({ type: 'doing', name: 'thinking' });
        } else if (row?.event === 'step_update') {
          const step = row.step_update || {};
          if (step.step_type === 'agent_response') {
            if (step.text_delta) {
              if (streamed !== null && streamed !== step.step_index) text('\n\n');
              streamed = step.step_index;
              event({ type: 'doing', name: 'writing' });
              text(step.text_delta);
            } else if (step.state !== 'DONE') event({ type: 'doing', name: 'thinking' });
          } else if (step.step_type === 'tool') {
            const tool = toolOf(`${id}:${step.step_index}`, step);
            const at = answer.parts.findIndex((part) => part.tool?.id === tool.id);
            if (at < 0) answer.parts.push({ tool });
            else answer.parts[at] = { tool };
            event({ type: 'tool', tool });
            event({ type: 'doing', name: tool.done ? 'thinking' : tool.verb === 'Run' ? 'Bash' : tool.verb === 'Update' ? 'Edit' : tool.verb, target: tool.done ? undefined : tool.target });
          } else if (step.step_type === 'checkpoint') event({ type: 'doing', name: 'compacting' });
        } else if (row?.event === 'result') result = row.result || {};
      };
      lines(child.stdout, heard);
      child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-2000); });
      child.stdin.on('error', () => {});
      const end = (code) => {
        const run = running.get(options.chat);
        if (run?.child !== child) return;
        running.delete(options.chat);
        for (const part of answer.parts) if (part.tool && !part.tool.done) part.tool.stopped = true;
        if (!answer.parts.some((part) => part.text) && result?.response) text(result.response);
        // It goes on without a tool it may not use, and only says so to the side.
        if (/denied|permission/i.test(errors) && options.mode !== 'bypassPermissions') text(`${answer.parts.length ? '\n\n' : ''}*Some tools needed a yes and were refused. Choose Accept edits or Full access to allow them.*`);
        if (id && !run.stopped) {
          keep({ id, cwd, title: earlier?.title || rows(options.prompt)[0].slice(0, 120), model: options.model || '', effort: options.effort || '', updated: Date.now(),
            messages: [...(earlier?.messages || []), { role: 'user', text: String(options.prompt) }, answer].slice(-200) });
        }
        if (run.stopped) return resolve({ id: id || undefined, ok: false, stopped: true });
        const status = result?.status;
        if (status === 'SUCCESS' || (!status && code === 0)) return resolve({ id: id || undefined, ok: true });
        const said = String(result?.error?.message || result?.error || errors.trim() || `Antigravity stopped (${code}).`).slice(0, 600);
        const signedOut = /authentication required|not (logged|signed) in/i.test(said);
        resolve({ id: id || undefined, ok: false, signedOut, error: signedOut ? 'Antigravity is not signed in yet. Sign in first.' : said });
      };
      child.on('error', (error) => { errors = error.message; end(-1); });
      child.on('close', end);
      running.set(options.chat, { child, stopped: false });
      child.stdin.end(`${JSON.stringify({ event: 'user', message: { content: content(options) } })}\n`);
    });
  }

  function stop(chat) {
    for (const [name, run] of running) {
      if (chat !== undefined && name !== chat) continue;
      run.stopped = true;
      cli.kill(run.child);
    }
  }

  async function status(again) {
    if (again) await cli.lookAgain();
    if (!cli.locate()) return { found: false };
    let said = await cli.run(['login', '--status']);
    if (said.code && !/not signed in|unknown|not defined/i.test(`${said.errors}${said.out}`)) said = await cli.run(['login', '--status']);
    const unknown = /unknown (flag|command)|flag provided but not defined/i.test(`${said.errors}${said.out}`);
    return { found: true, path: cli.locate(), version: await cli.version(), signedIn: unknown ? null : said.code === 0 };
  }

  async function models() {
    let said = await cli.run(['models'], { timeout: 60000 });
    if (said.code || !/\t|\s{2}/.test(said.out)) said = await cli.run(['models'], { timeout: 60000 });
    return said.code ? [] : rows(said.out).map((line) => /^\s*([a-z0-9][\w.-]*-[\w.-]+)(?:\t|\s{2,})\s*(.+?)\s*$/i.exec(line)).filter(Boolean).map(([, id, name]) => [id, name]);
  }

  async function usage() {
    const said = await cli.run(['usage', '--json'], { timeout: 60000 });
    const answer = said.code ? null : parse(said.out);
    return answer ? { plan: String(pick(answer, 'plan', 'tier') || 'Antigravity'), limits: limitsOf(answer) } : null;
  }

  // Skills from every place agy looks, installed plugins' included, then the terminal's commands.
  async function warm(options) {
    const cwd = String(options.cwd || '');
    if (!cli.locate() || folderGone(cwd)) return [];
    const places = [path.join(cwd, '.agents', 'skills'), path.join(cwd, '.agent', 'skills'), path.join(gemini, 'config', 'skills'), path.join(cli.home, '.agents', 'skills'),
      path.join(gemini, 'antigravity-cli', 'skills'), path.join(gemini, 'skills')];
    const plugins = path.join(gemini, 'config', 'plugins');
    try {
      for (const name of fs.readdirSync(plugins)) places.push(path.join(plugins, name, 'skills'));
    } catch { /* none installed */ }
    const listed = parse((await cli.run(['plugin', 'list', '--json'], { cwd })).out);
    for (const plugin of Array.isArray(listed) ? listed : []) if (plugin?.enabled !== false && typeof plugin.path === 'string') places.push(path.join(plugin.path, 'skills'));
    const skills = new Map(places.flatMap(skillsIn).map(({ path: _path, ...skill }) => [skill.name, skill]));
    return [...skills.values(), ...TERMINAL.filter(([name]) => !skills.has(name)).map(([name, about]) => ({ name, about, hint: '', terminal: true }))];
  }

  // A side question: a separate run that may only plan, so it changes nothing.
  async function aside(options, question, history = []) {
    const before = history.slice(-10).map((turn) => `Q: ${turn.question}\nA: ${turn.response}`).join('\n');
    const said = await cli.run(['--mode', 'plan', `--print=${before ? `${before}\n\nQ: ` : ''}${String(question).slice(0, 8000)}`], { cwd: options.cwd, timeout: 180000 });
    return said.code === 0 && said.out.trim() ? { ok: true, text: said.out.trim() } : { ok: false, error: said.errors.trim().slice(0, 600) || 'No answer came.' };
  }

  function terminalScript(options, typed) {
    if (!typedCommand(typed)) return null;
    return cli.terminalScript(String(options.cwd || ''), [...(value(options.id) ? ['--conversation', value(options.id)] : []), `--prompt-interactive=${typed}`]);
  }

  return { status, chats, read, folders, send, stop, warm, aside, usage, models, terminalScript, args, login: () => cli.login(['login']), endLogin: cli.endLogin, loginState: cli.loginState };
}

module.exports = { createAntigravity, toolOf, limitsOf, syncServers };
