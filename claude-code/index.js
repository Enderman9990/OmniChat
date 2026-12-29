'use strict';

// Claude Code inside OmniChat: finds the installed tool, lists the chats that
// its command line and desktop app saved, and runs it. What differs between
// systems is in windows.js, mac.js and linux.js.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { childEnv: safeEnv, isSecret, sharedNames } = require('../security');
const { followSignIn } = require('./cli');

const SYSTEMS = { win32: './windows', darwin: './mac', linux: './linux' };
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODES = ['plan', 'manual', 'acceptEdits', 'auto', 'bypassPermissions'];
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDGE = 256 * 1024; // enough of a chat's start and end to name it

const list = (folder) => {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
};
const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};
const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n') : '');
// What Claude Code adds around a message is not what the person typed.
const typed = (content) => textOf(content).replace(/<(system-reminder|command-[a-z-]+|local-command-[a-z-]+)>[\s\S]*?<\/\1>/g, '').trim();

const LINES = 40; // of a change or an output; the rest is counted
const rows = (text) => String(text ?? '').replace(/\r/g, '').replace(/\n$/, '').split('\n');
function capped(lines) {
  const out = lines.slice(0, LINES).map(([sign, text]) => [sign, text.slice(0, 300)]);
  if (lines.length > LINES) out.push(['', `… ${lines.length - LINES} more lines`]);
  return out;
}

// The lines an edit takes out and puts in, without those it leaves alone.
function changed(before, after) {
  const [a, b] = [rows(before), rows(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  return [...a.slice(start, a.length - end).map((line) => ['-', line]), ...b.slice(start, b.length - end).map((line) => ['+', line])];
}

const VERBS = { Bash: 'Run', PowerShell: 'Run', Edit: 'Update', MultiEdit: 'Update', NotebookEdit: 'Update', Write: 'Write', Read: 'Read', Grep: 'Search', Glob: 'Find',
  WebSearch: 'Search the web', WebFetch: 'Fetch', TodoWrite: 'Update to-dos', Task: 'Agent', Agent: 'Agent' };
const COMMANDS = ['Bash', 'PowerShell'];

/** A tool call as the page shows it: what is done, to what, and the lines of it. */
function toolView(id, name, input = {}) {
  const target = String(input.command || input.file_path || input.notebook_path || input.pattern || input.url || input.query || input.description || input.path || input.prompt || '');
  const view = { id, name, verb: VERBS[name] || name, target: rows(target)[0].slice(0, 200), lines: [], added: 0, removed: 0 };
  let lines = [];
  if (name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit') {
    lines = (input.edits || [input]).flatMap((part) => changed(part.old_string ?? '', part.new_string ?? part.new_source ?? ''));
  } else if (name === 'Write') lines = rows(input.content).map((line) => ['+', line]);
  else if (name === 'TodoWrite') lines = (input.todos || []).map((todo) => [todo.status === 'completed' ? 'done' : todo.status === 'in_progress' ? 'now' : 'next', String(todo.content || '')]);
  else if (COMMANDS.includes(name) && rows(input.command).length > 1) lines = rows(input.command).map((line) => ['', line]);
  view.added = lines.filter(([sign]) => sign === '+').length;
  view.removed = lines.filter(([sign]) => sign === '-').length;
  view.lines = capped(lines);
  return view;
}

// What a tool answered. Only a command's and a failure's are worth reading.
function answered(tool, part) {
  tool.done = true;
  tool.failed = !!part.is_error;
  if (tool.failed || COMMANDS.includes(tool.name)) {
    const text = textOf(part.content).trim();
    tool.output = text ? capped(rows(text).map((line) => ['', line])).map(([, line]) => line).join('\n') : '';
  }
  return tool;
}

// The first and last lines of a chat file, without reading all of a long one.
function edges(file, size) {
  const handle = fs.openSync(file, 'r');
  try {
    const read = (from, length) => {
      const buffer = Buffer.alloc(length);
      fs.readSync(handle, buffer, 0, length, from);
      return buffer.toString('utf8').split('\n');
    };
    if (size <= EDGE * 2) {
      const all = read(0, size);
      return [all, all];
    }
    return [read(0, EDGE).slice(0, -1), read(size - EDGE, EDGE).slice(1)];
  } finally {
    fs.closeSync(handle);
  }
}

function describe(file, size) {
  const [head, tail] = edges(file, size);
  let cwd = '';
  let first = '';
  for (const line of head) {
    const row = parse(line);
    if (!row) continue;
    cwd ||= row.cwd || '';
    if (row.type === 'user' && !row.isSidechain && !row.isMeta) first ||= typed(row.message?.content);
    if (cwd && first) break;
  }
  let title = '';
  let aiTitle = '';
  let model = '';
  for (let i = tail.length - 1; i >= 0 && !(title && model); i -= 1) {
    const row = parse(tail[i]);
    if (!row) continue;
    if (row.type === 'custom-title') title ||= row.customTitle;
    if (row.type === 'ai-title') aiTitle ||= row.aiTitle;
    if (row.type === 'assistant' && row.message?.model !== '<synthetic>') model ||= row.message?.model || '';
  }
  return { cwd, model, title: String(title || aiTitle || first.split('\n')[0]).slice(0, 120) };
}

/**
 * @param {{ platform?: string, home?: string, env?: object, start?: Function }} [options]
 *   given by the tests; the app uses this computer's own.
 */
// A reply held for background work ends on what Claude Code reports. Should every
// task be reported finished and nothing more be written, it ends shortly after.
const FOLLOW_UP = 15000;

function createClaudeCode({ platform = process.platform, home = os.homedir(), env = process.env, start = spawn, profile = () => false } = {}) {
  const system = SYSTEMS[platform] ? require(SYSTEMS[platform]) : null;
  const where = { home, env };
  const projects = () => path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
  const described = new Map(); // chat file -> what it said when last read
  let found = null;
  let signing = null;
  let signIn = null;

  // The copy the desktop app carries, newest version first.
  function bundled() {
    for (const data of system.desktopData(where)) {
      const root = path.join(data, 'claude-code');
      const versions = list(root).filter((entry) => entry.isDirectory() && /^\d+\./.test(entry.name))
        .map((entry) => entry.name).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of versions) {
        const file = search(path.join(root, version), 4);
        if (file) return file;
      }
    }
    return null;
  }
  function search(folder, depth) {
    const entries = list(folder);
    const here = entries.find((entry) => entry.isFile() && entry.name === system.executable);
    if (here) return path.join(folder, here.name);
    if (depth > 0) {
      for (const entry of entries.filter((item) => item.isDirectory())) {
        const file = search(path.join(folder, entry.name), depth - 1);
        if (file) return file;
      }
    }
    return null;
  }

  // The installed command line tool, or else the same program inside the desktop app.
  function locate() {
    if (found && isFile(found.file)) return found;
    found = null;
    if (!system) return null;
    const cli = system.cliPlaces(where).find(isFile);
    const file = cli || bundled();
    if (file) found = { file, source: cli ? 'Command line' : 'Desktop app' };
    return found;
  }

  function command(args) {
    const { file } = locate();
    // The same rules as for commands, plus Claude Code's own settings that are
    // not secrets. Sign-in variables go only if the user turned that on for it.
    const signIn = profile();
    const theirs = Object.keys(env).filter((name) => ['APPDIR', 'LD_LIBRARY_PATH', 'BROWSER', 'EDITOR', 'SSH_AUTH_SOCK'].includes(name)
      || (/^(ANTHROPIC|CLAUDE|CLOUD_ML|VERTEX|GOOGLE|AWS|AZURE|GIT|MSYS)_/i.test(name) && (signIn || !isSecret(name))));
    const childEnv = safeEnv({}, [...sharedNames(), ...theirs], env);
    // Said by a Claude Code that started this app; a new one would refuse.
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SSE_PORT', 'CLAUDE_CODE_CHILD_SESSION']) delete childEnv[name];
    // An AppImage's own folders would make the programs it starts, the browser
    // among them, look inside it.
    if (childEnv.APPDIR) {
      for (const name of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS']) {
        if (childEnv[name]) childEnv[name] = childEnv[name].split(':').filter((part) => !part.startsWith(childEnv.APPDIR)).join(':');
      }
    }
    const extra = [path.dirname(file), ...system.extraPath(where)];
    if (extra.length > 1) childEnv.PATH = [...extra, childEnv.PATH].filter(Boolean).join(path.delimiter);
    // A script is run by this app's own Node.
    if (file.endsWith('.js')) return [process.execPath, [file, ...args], { ...childEnv, ELECTRON_RUN_AS_NODE: '1' }];
    return [file, args, childEnv];
  }

  function version() {
    return new Promise((resolve) => {
      const [file, args, childEnv] = command(['--version']);
      try {
        execFile(file, args, { env: childEnv, timeout: 30000, windowsHide: true }, (error, stdout) => resolve(error ? '' : String(stdout).trim().split(' ')[0]));
      } catch {
        resolve(''); // Windows refuses a damaged program at once
      }
    });
  }

  // Whether the tool is signed in: true, false, or null when it cannot say.
  // The desktop app keeps its own sign-in, which the tool does not see.
  function signedIn() {
    return new Promise((resolve) => {
      const [file, args, childEnv] = command(['auth', 'status']);
      try {
        // Signed out is also a failing exit, so the answer is read either way.
        execFile(file, args, { env: childEnv, timeout: 30000, windowsHide: true }, (_error, stdout) => {
          const said = parse(String(stdout).trim())?.loggedIn;
          resolve(typeof said === 'boolean' ? said : null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  // What the desktop app knows about its chats, by the chat file's id.
  function desktopChats() {
    const chats = new Map();
    for (const data of system ? system.desktopData(where) : []) {
      const root = path.join(data, 'claude-code-sessions');
      for (const account of list(root)) {
        for (const org of list(path.join(root, account.name))) {
          const folder = path.join(root, account.name, org.name);
          for (const entry of list(folder)) {
            if (!/^local_.*\.json$/.test(entry.name)) continue;
            try {
              const row = JSON.parse(fs.readFileSync(path.join(folder, entry.name), 'utf8'));
              if (ID.test(row.cliSessionId)) chats.set(row.cliSessionId, row);
            } catch { /* half written */ }
          }
        }
      }
    }
    return chats;
  }

  function chatFiles() {
    const files = new Map();
    for (const project of list(projects()).filter((entry) => entry.isDirectory())) {
      const folder = path.join(projects(), project.name);
      for (const entry of list(folder)) {
        const id = entry.name.slice(0, -6);
        if (entry.isFile() && entry.name.endsWith('.jsonl') && ID.test(id)) files.set(id, path.join(folder, entry.name));
      }
    }
    return files;
  }

  function chats() {
    const desktop = desktopChats();
    const out = [];
    for (const [id, file] of chatFiles()) {
      let stat;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      let cached = described.get(file);
      if (!cached || cached.at !== stat.mtimeMs) {
        try {
          cached = { at: stat.mtimeMs, ...describe(file, stat.size) };
        } catch {
          continue;
        }
        described.set(file, cached);
      }
      const app = desktop.get(id);
      const title = app?.title || cached.title;
      if (!title || app?.isArchived) continue; // nothing was said, or it was put away
      out.push({
        id, title, cwd: app?.cwd || cached.cwd, model: app?.model || cached.model, effort: app?.effort || '', mode: app?.permissionMode || '',
        updated: Math.max(stat.mtimeMs, Number(app?.lastActivityAt) || 0), source: app ? 'Desktop app' : 'Command line'
      });
    }
    return out.sort((a, b) => b.updated - a.updated);
  }

  // One chat's messages, the latest ones of a very long one.
  async function read(id) {
    const file = ID.test(id) && chatFiles().get(id);
    if (!file) return [];
    const messages = [];
    const tools = new Map(); // waiting for their answers
    for (const line of (await fs.promises.readFile(file, 'utf8')).split('\n')) {
      const row = parse(line);
      if (!row || row.isSidechain || row.isMeta || (row.type !== 'user' && row.type !== 'assistant')) continue;
      const content = row.message?.content;
      if (row.type === 'user') {
        for (const part of Array.isArray(content) ? content : []) {
          if (part.type === 'tool_result' && tools.has(part.tool_use_id)) answered(tools.get(part.tool_use_id), part);
        }
        const text = typed(content);
        if (text) messages.push({ role: 'user', text });
        continue;
      }
      const parts = (Array.isArray(content) ? content : [{ type: 'text', text: content }]).flatMap((part) => {
        if (part.type === 'text' && String(part.text || '').trim()) return [{ text: String(part.text).trim() }];
        if (part.type === 'thinking' && part.thinking) return [{ thought: String(part.thinking), id: `saved-${messages.length}-${part.signature?.slice(0, 12) || part.thinking.length}` }];
        if (part.type !== 'tool_use') return [];
        const tool = toolView(part.id, part.name, part.input);
        tools.set(part.id, tool);
        return [{ tool }];
      });
      if (!parts.length) continue;
      // One reply is saved as several rows.
      const last = messages[messages.length - 1];
      if (last?.role === 'assistant') last.parts.push(...parts);
      else messages.push({ role: 'assistant', parts });
    }
    // Cut off before it answered; nothing is still running in a saved chat.
    for (const tool of tools.values()) tool.stopped = !tool.done;
    return messages.slice(-200);
  }

  // Pressed Look again: search afresh, the PATH as it is now included.
  async function lookAgain() {
    found = null;
    const now = await system?.freshPath?.(where).catch(() => '');
    if (now) {
      const both = [env.PATH || env.Path, now].filter(Boolean).join(platform === 'win32' ? ';' : ':');
      where.env = { ...env, PATH: both, ...(env.Path ? { Path: both } : {}) };
    }
  }

  async function status(again) {
    if (again) await lookAgain();
    if (!locate()) return { found: false };
    return { found: true, source: found.source, path: found.file, version: await version(), signedIn: await signedIn() };
  }

  function flags(options) {
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio'];
    if (showThinking) args.push('--thinking-display', 'summarized');
    // A value that starts with a dash would be read as another option.
    const value = (text) => {
      const clean = String(text || '').trim();
      return clean && !clean.startsWith('-') ? clean : '';
    };
    const add = (flag, text) => { if (value(text)) args.push(flag, value(text)); };
    add('--model', /^[\w.\[\]-]+$/.test(String(options.model || '')) ? options.model : '');
    if (EFFORTS.includes(options.effort)) args.push('--effort', options.effort);
    args.push('--permission-mode', MODES.includes(options.mode) ? options.mode : 'manual');
    // Without this flag the tool refuses that mode outright.
    if (options.mode === 'bypassPermissions') args.push('--allow-dangerously-skip-permissions');
    if (ID.test(options.id || '')) {
      args.push('--resume', options.id);
      if (options.fork) args.push('--fork-session');
    }
    for (const folder of options.addDirs || []) add('--add-dir', folder);
    add('--disallowedTools', options.disallowed);
    add('--append-system-prompt', options.instructions);
    // The app's own MCP list for Claude Code, on top of the tool's own settings.
    if (options.mcpConfig) args.push('--mcp-config', options.mcpConfig);
    return args;
  }

  // The running tool is kept between messages: starting one reads settings,
  // plugins, servers and the whole chat again before the first word. It is
  // replaced when the folder, a setting or the chat differs, and also when the
  // chat was written to elsewhere, so it never answers from an old copy.
  const procs = new Map(); // chat -> its own tool, so each chat can have a reply going
  const chatOf = (options) => String(options?.chat || '');
  const IDLE = 10 * 60000;
  let showThinking = true; // turned off for a copy too old to know the option
  let scanned = null; // the commands built into the program, once read
  const INTERNAL = ['pro-trial-expired', 'rate-limit-options', 'workflow-launch-exec', '__remote-workflow'];
  const DEFINED = [
    /type:"(?:local|local-jsx|prompt)",(?:[a-zA-Z]+:[^,{}()]{0,40},){0,4}?name:"([a-z][a-z0-9-]{1,30})"/g,
    /name:"([a-z][a-z0-9-]{1,30})",(?:[a-zA-Z]+:[^{}()]{0,80},){0,4}?type:"(?:local|local-jsx|prompt)"/g
  ];

  // Claude Code's commands as of 2.1.337, for a copy whose program cannot be read
  // this way. A command added later still works: see "isn't available" in the view.
  const KNOWN = 'access add-dir advisor agents artifacts auto-mode-setup autocompact autofix-pr background branch brief btw bug cd clear cloud-plugins color compact config context copy daemon design-consent design-login design-revoke desktop diff effort exit export extra-usage fast feedback focus fork goal heapdump help hooks ide import init insights install install-github-app install-slack-app list-agents login logout mcp memory mobile model output-style passes pause-memory permissions plan plugin powerup privacy-settings project recap release-notes reload-plugins reload-skills remote-control remote-env rename restart resume rewind scroll-speed session setup-bedrock setup-vertex skill-doctor skills status statusline stop subtask tasks team-onboarding teleport terminal-setup theme tui ultraplan ultrareview upgrade usage usage-credits use-case version voice web-setup wellbeing workflows'.split(' ');

  // Every command the installed program defines, read out of the program itself:
  // many are only for its terminal screen and are not in the list it reports.
  function builtins() {
    const file = locate()?.file;
    if (!file) return Promise.resolve([]);
    if (scanned?.file === file) return scanned.list;
    const list = new Promise((resolve) => {
      const found = new Map();
      let tail = '';
      const stream = fs.createReadStream(file, { encoding: 'latin1', highWaterMark: 1 << 20 });
      stream.on('data', (chunk) => {
        const text = tail + chunk;
        for (const pattern of DEFINED) {
          for (const match of text.matchAll(pattern)) {
            const about = /description:"([^"\\]{3,140})"/.exec(text.slice(match.index, match.index + 320))?.[1];
            if (!found.get(match[1])) found.set(match[1], about || '');
          }
        }
        tail = text.slice(-600);
      });
      stream.on('error', () => resolve([]));
      stream.on('end', () => {
        // Only a handful found means this copy is packed differently.
        if (found.size < 20) for (const name of KNOWN) if (!found.has(name)) found.set(name, '');
        resolve([...found].filter(([name]) => !INTERNAL.includes(name)).map(([name, about]) => ({ name, about })));
      });
    });
    scanned = { file, list };
    return list;
  }

  // What is being written into a tool, from its half-arrived input.
  function halfWritten(block) {
    const string = (pattern) => {
      const at = pattern.exec(block.json);
      if (!at) return '';
      const raw = /^(?:[^"\\]|\\u[0-9a-fA-F]{4}|\\[^u])*/.exec(block.json.slice(at.index + at[0].length))[0];
      return parse(`"${raw}"`) || '';
    };
    const text = string(/"(?:content|new_string|new_source|command|prompt|query)"\s*:\s*"/);
    const view = toolView(block.id, block.name, { file_path: string(/"file_path"\s*:\s*"/) || undefined, command: block.name === 'Bash' ? text : undefined });
    return { ...view, lines: [], added: 0, removed: 0, live: text.slice(-6000) };
  }

  const keyOf = (options) => JSON.stringify([options.cwd, flags({ ...options, id: null, fork: false }), options.mcpHash, sharedNames(), profile()]);

  function changedElsewhere(p) {
    if (!p.id) return false;
    const file = chatFiles().get(p.id);
    try {
      return !!file && fs.statSync(file).mtimeMs > p.seen + 3000;
    } catch {
      return false;
    }
  }

  // Ends the tool and whatever it started.
  function kill(child) {
    if (!child?.pid) return;
    if (platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill();
      }
    }
  }

  function drop(p) {
    if (!p) return;
    if (procs.get(p.chat) === p) procs.delete(p.chat);
    clearTimeout(p.idle);
    kill(p.child);
  }

  function finish(p, answer) {
    const { turn } = p;
    if (!turn) return;
    clearTimeout(turn.wait);
    p.turn = null;
    p.seen = Date.now();
    clearTimeout(p.idle);
    p.idle = setTimeout(() => { if (procs.get(p.chat) === p) drop(p); }, IDLE);
    p.idle.unref?.();
    turn.resolve({ id: p.id || undefined, ...answer });
  }

  async function permission(p, row) {
    const { tool_name: tool, input } = row.request;
    const turn = p.turn;
    turn?.event({ type: 'doing', name: 'asking' });
    const allowed = turn ? await turn.ask(tool, input || {}).catch(() => false) : false;
    if (procs.get(p.chat) !== p) return;
    p.write({ type: 'control_response', response: { subtype: 'success', request_id: row.request_id,
      response: allowed ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The user did not allow this.' } } });
  }

  function handle(p, row) {
    if (row.type === 'control_response') {
      const waiting = p.asides.get(row.response?.request_id);
      if (waiting) {
        p.asides.delete(row.response.request_id);
        const text = row.response.response?.response;
        return waiting(text ? { ok: true, text } : { ok: false, error: row.response.error || 'No answer came.' });
      }
      const commands = row.response?.response?.commands;
      if (Array.isArray(commands)) {
        p.listed(commands.map((c) => ({ name: String(c.name), about: String(c.description || '').slice(0, 160), hint: String(c.argumentHint || '') })));
      }
      return;
    }
    if (row.type === 'control_request') {
      if (row.request?.subtype === 'can_use_tool') permission(p, row);
      else p.write({ type: 'control_response', response: { subtype: 'error', request_id: row.request_id, error: 'Not supported here' } });
      return;
    }
    const { turn } = p;
    if (!turn) return;
    const { event } = turn;
    const doing = (name, more) => event({ type: 'doing', name, ...more });
    // What a helper agent says stays with it; only what it is busy with is told.
    if (row.parent_tool_use_id) {
      const used = row.type === 'assistant' && (row.message?.content || []).find((part) => part.type === 'tool_use');
      if (used) doing(used.name, { agent: true });
      const card = turn.tools.get(row.parent_tool_use_id);
      if (used && card && !card.done) {
        const step = toolView(used.id, used.name, used.input);
        card.steps = [...(card.steps || []), `${step.verb} ${step.target}`.trim()].slice(-6);
        card.output = card.steps.join('\n');
        event({ type: 'tool', tool: card });
      }
      return;
    }
    // Work left running in the background: the reply is not over until it is,
    // because Claude Code goes on writing when it finishes.
    if (row.type === 'system' && row.subtype === 'task_started') return void turn.tasks.set(row.task_id, String(row.description || ''));
    if (row.type === 'system' && row.subtype === 'task_notification') {
      turn.tasks.delete(row.task_id);
      // Should nothing more be written, the reply ends shortly after.
      if (turn.held && !turn.tasks.size) {
        clearTimeout(turn.wait);
        turn.wait = setTimeout(() => { if (p.turn === turn) finish(p, turn.held); }, FOLLOW_UP);
      }
      return;
    }
    if (turn.held && (row.type === 'assistant' || row.type === 'stream_event')) clearTimeout(turn.wait);
    if (row.type === 'system' && row.status === 'compacting') return doing('compacting');
    if (row.type === 'system' && row.subtype === 'init') {
      p.id = row.session_id;
      event({ type: 'start', id: p.id, model: row.model });
    } else if (row.type === 'stream_event') {
      const { type, delta, content_block: block } = row.event || {};
      if (type === 'content_block_delta' && delta?.type === 'text_delta') {
        turn.streamed = true;
        event({ type: 'text', text: delta.text });
      } else if (type === 'content_block_delta' && delta?.type === 'thinking_delta' && delta.thinking) event({ type: 'thought', text: delta.thinking });
      else if (type === 'content_block_delta' && delta?.type === 'input_json_delta') {
        const writing = turn.blocks.get(row.event.index);
        if (writing) {
          writing.json += delta.partial_json || '';
          event({ type: 'tool', tool: halfWritten(writing) });
        }
      }
      else if (type === 'content_block_start' && block) {
        if (block.type === 'thinking') doing('thinking');
        else if (block.type === 'text') {
          doing('writing');
          if (turn.streamed) event({ type: 'text', text: '\n\n' });
        } else if (block.name) {
          if (block.type === 'tool_use') turn.blocks.set(row.event.index, { id: block.id, name: block.name, json: '' });
          doing(block.name);
        }
      }
    } else if (row.type === 'assistant') {
      for (const part of row.message?.content || []) {
        if (part.type === 'tool_use') {
          const tool = toolView(part.id, part.name, part.input);
          turn.tools.set(part.id, tool);
          event({ type: 'tool', tool });
          doing(part.name, { target: tool.target });
        }
        // Some replies (a command's, a limit reached) arrive whole.
        else if (part.type === 'text' && !turn.streamed) event({ type: 'text', text: part.text });
      }
    } else if (row.type === 'user' && Array.isArray(row.message?.content)) {
      for (const part of row.message.content) {
        if (part.type === 'tool_result' && turn.tools.has(part.tool_use_id)) {
          event({ type: 'tool', tool: answered(turn.tools.get(part.tool_use_id), part) });
          doing('thinking');
        }
      }
    } else if (row.type === 'result') {
      if (!row.is_error && turn.tasks.size) {
        turn.held = { ok: true };
        clearTimeout(turn.wait);
        return doing('background', { target: [...turn.tasks.values()].pop() });
      }
      if (!row.is_error) return finish(p, { ok: true });
      const said = String(row.result || (row.errors || []).join('\n') || row.subtype);
      const signedOut = /not logged in|run \/login/i.test(said);
      finish(p, { ok: false, signedOut, error: signedOut ? 'Claude Code is not signed in yet.' : said.slice(0, 600) });
      drop(p); // start afresh after a failure
    }
  }

  // The tool for these settings and this chat: the one already there, or a new one.
  function open(options) {
    const key = keyOf(options);
    const chat = chatOf(options);
    const proc = procs.get(chat);
    if (proc && proc.key === key && proc.id === (options.id || null) && !options.fork && !changedElsewhere(proc)) return proc;
    drop(proc);
    const [file, args, childEnv] = command(flags(options));
    const child = start(file, args, { cwd: options.cwd, env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: platform !== 'win32' });
    const p = { child, key, chat, id: options.id || null, turn: null, errors: '', seen: Date.now(), asides: new Map(), asked: 0 };
    p.commands = new Promise((resolve) => {
      p.listed = resolve;
      setTimeout(resolve, 90000, []).unref?.();
    });
    p.write = (message) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`); };
    let buffered = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffered += chunk;
      const lines = buffered.split('\n');
      buffered = lines.pop();
      for (const line of lines) {
        const row = parse(line);
        if (row) handle(p, row);
      }
    });
    child.stderr.on('data', (chunk) => { p.errors = (p.errors + chunk).slice(-2000); });
    child.stdin.on('error', () => {}); // it closed first; the exit says why
    const closed = (code) => {
      if (procs.get(p.chat) === p) procs.delete(p.chat);
      clearTimeout(p.idle);
      p.listed([]);
      for (const waiting of p.asides.values()) waiting({ ok: false, error: 'Claude Code stopped before answering.' });
      p.asides.clear();
      // An older copy refuses the thinking option; it is started again without.
      if (showThinking && p.turn && !p.stopped && /unknown option[^\n]*thinking-display/i.test(p.errors)) {
        showThinking = false;
        const again = open(p.options);
        again.turn = p.turn;
        again.options = p.options;
        again.message = p.message;
        p.turn = null;
        again.write({ type: 'user', message: { role: 'user', content: again.message }, parent_tool_use_id: null, session_id: '' });
        return;
      }
      finish(p, p.stopped ? { ok: false, stopped: true } : { ok: false, error: (p.errors.trim() || `Claude Code stopped (${code}).`).slice(0, 600) });
    };
    child.on('error', (error) => {
      p.errors = error.message;
      closed(-1);
    });
    child.on('close', closed);
    procs.set(chat, p);
    p.write({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } });
    return p;
  }

  const folderGone = (cwd) => {
    try {
      return !fs.statSync(cwd).isDirectory();
    } catch {
      return true;
    }
  };

  /**
   * Starts the tool ahead of the first message.
   * @returns {Promise<{ name: string, about: string, hint: string }[]>} its slash commands
   */
  function warm(options) {
    const running = procs.get(chatOf(options));
    if (running?.turn) return running.commands;
    if (!locate() || folderGone(String(options.cwd || ''))) return Promise.resolve([]);
    const reported = open({ ...options, fork: false }).commands;
    return Promise.all([reported, builtins()]).then(([listed, built]) => (!listed.length ? [] : [...listed,
      ...built.filter((c) => !listed.some((item) => item.name === c.name)).map((c) => ({ ...c, hint: '', terminal: true }))]));
  }

  /**
   * A question on the side: answered from what the chat already holds, and not
   * added to it. It can be asked while a reply is being written.
   */
  function aside(options, question, history = []) {
    const running = procs.get(chatOf(options));
    if (!running?.turn && (!locate() || folderGone(String(options.cwd || '')))) return Promise.resolve({ ok: false, error: 'Claude Code was not found, or the folder is gone.' });
    const p = running?.turn ? running : open({ ...options, fork: false });
    const id = `aside-${p.asked += 1}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        p.asides.delete(id);
        resolve({ ok: false, error: 'No answer came.' });
      }, 180000);
      timer.unref?.();
      p.asides.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      // The side chat so far, so a follow-up is understood.
      const before = history.slice(-20).map((turn) => ({ question: String(turn?.question), response: String(turn?.response) }));
      p.write({ type: 'control_request', request_id: id, request: { subtype: 'side_question', question: String(question), ...(before.length && { history: before }) } });
    });
  }

  // What is typed, with any attached pictures and text files.
  function content(prompt, files) {
    if (!files?.length) return prompt;
    const blocks = files.slice(0, 10).map((file) => (file.image
      ? { type: 'image', source: { type: 'base64', media_type: String(file.type), data: String(file.data) } }
      : { type: 'text', text: `Attached file ${String(file.name)}:\n\n${String(file.data).slice(0, 200000)}` }));
    return [...blocks, { type: 'text', text: prompt }];
  }

  /**
   * Sends one message and reports the reply as it comes.
   * @param {object} options prompt, cwd, id, fork, model, effort, mode, addDirs, disallowed, instructions
   * @param {{ event: (event: object) => void, ask: (tool: string, input: object) => Promise<boolean> }} hooks
   * @returns {Promise<{ ok: boolean, id?: string, error?: string }>}
   */
  function send(options, { event, ask }) {
    if (procs.get(chatOf(options))?.turn) return Promise.resolve({ ok: false, error: 'Claude Code is still working on the last message.' });
    if (!locate()) return Promise.resolve({ ok: false, error: 'Claude Code was not found on this computer.' });
    const cwd = String(options.cwd || '');
    if (folderGone(cwd)) return Promise.resolve({ ok: false, error: `The folder of this chat is gone: ${cwd || 'none chosen'}` });
    return new Promise((resolve) => {
      const p = open(options);
      clearTimeout(p.idle);
      p.turn = { event, ask, resolve, streamed: false, tools: new Map(), tasks: new Map(), blocks: new Map() };
      p.options = options;
      p.message = content(String(options.prompt), options.files);
      p.write({ type: 'user', message: { role: 'user', content: p.message }, parent_tool_use_id: null, session_id: '' });
    });
  }

  // A script that opens Claude Code itself on this chat with one command typed,
  // for the commands that need its terminal screen.
  function terminalScript(options, typed) {
    const cwd = String(options.cwd || '');
    if (!locate() || folderGone(cwd) || !/^\/[a-z][a-z0-9-]*(?: [\w.:=\/-]+)*$/.test(typed)) return null;
    const windows = platform === 'win32';
    const quote = (text) => (windows ? `"${String(text).replace(/%/g, '%%')}"` : `'${String(text).replace(/'/g, "'\\''")}'`);
    const run = [`${found.file.endsWith('.js') ? 'node ' : ''}${quote(found.file)}`, ID.test(options.id || '') ? `--resume ${options.id}` : '', quote(typed)].filter(Boolean).join(' ');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-claude-')), windows ? 'claude.cmd' : platform === 'darwin' ? 'claude.command' : 'claude.sh');
    const lines = windows ? ['@echo off', 'chcp 65001 >nul', `cd /d ${quote(cwd)}`, run] : ['#!/bin/sh', `cd ${quote(cwd)} || exit 1`, run];
    fs.writeFileSync(file, `${lines.join(windows ? '\r\n' : '\n')}${windows ? '\r\n' : '\n'}`, { mode: 0o700 });
    return file;
  }

  // A limit as the tool reports it, named for a person.
  const limitName = (limit) => {
    if (limit.kind === 'session') return '5-hour limit';
    const model = limit.scope?.model?.display_name || limit.scope?.model?.id;
    return model ? `Week · ${model}` : limit.group === 'weekly' ? 'Week' : String(limit.kind).replace(/_/g, ' ');
  };

  /**
   * The plan and how much of it is used, asked of the tool itself; nothing is
   * sent to a model. It is started without settings, so no plugin or hook runs.
   * @returns {Promise<{ plan: string, limits: { name: string, percent: number, resets: string }[] } | null>}
   */
  function usage() {
    if (!locate()) return Promise.resolve(null);
    return new Promise((resolve) => {
      const [file, args, childEnv] = command(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--setting-sources', '']);
      const child = start(file, args, { cwd: os.tmpdir(), env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let buffered = '';
      let plan = '';
      const done = (value) => {
        clearTimeout(timer);
        child.kill();
        resolve(value);
      };
      const timer = setTimeout(done, 60000, null);
      child.on('error', () => done(null));
      child.on('close', () => done(null));
      child.stdin.on('error', () => {});
      child.stderr.resume();
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buffered += chunk;
        const lines = buffered.split('\n');
        buffered = lines.pop();
        for (const line of lines) {
          const row = parse(line);
          if (row?.type !== 'control_response') continue;
          const said = row.response?.response;
          if (row.response?.request_id === 'account') plan = String(said?.account?.subscriptionType || '');
          else {
            done(said ? {
              plan: plan || String(said.subscription_type || ''),
              limits: (said.rate_limits?.limits || []).filter((limit) => Number.isFinite(limit.percent))
                .map((limit) => ({ name: limitName(limit), percent: Math.round(limit.percent), resets: String(limit.resets_at || '') }))
            } : null);
          }
        }
      });
      child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'account', request: { subtype: 'initialize' } })}\n`);
      child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'usage', request: { subtype: 'get_usage', skip_behaviors: true } })}\n`);
    });
  }

  // One chat's reply, or with no name every one of them.
  function stop(chat) {
    for (const p of [...procs.values()]) {
      if (chat !== undefined && p.chat !== chat) continue;
      p.stopped = true;
      drop(p);
      finish(p, { ok: false, stopped: true });
      clearTimeout(p.idle);
    }
  }

  function endLogin() {
    signing?.kill();
    signing = null;
    signIn = null;
  }

  // The tool's own sign-in, run out of sight. It opens the browser itself.
  function login() {
    if (!locate()) return false;
    endLogin();
    const [file, args, childEnv] = command(['auth', 'login', '--claudeai']);
    delete childEnv.BROWSER; // so the computer's default browser is the one opened
    signing = start(file, args, { env: childEnv, windowsHide: true, stdio: 'pipe' });
    signIn = followSignIn(signing);
    return true;
  }

  return { status, login, endLogin, loginState: () => signIn, chats, read, send, warm, aside, stop, flags, builtins, terminalScript, usage };
}

module.exports = { createClaudeCode, toolView };
