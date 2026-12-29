'use strict';

// Codex inside OmniChat, driven through `codex app-server`, the protocol its own
// apps use: one program answers every chat. It tells what it does as items,
// which are turned into the same events the Claude Code view understands.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCli, lines, parse, folderGone, typedCommand } = require('./cli');

// The app's permission choices in Codex's words.
const MODES = {
  manual: ['untrusted', 'workspace-write'],
  plan: ['on-request', 'read-only'],
  acceptEdits: ['on-request', 'workspace-write'],
  auto: ['never', 'workspace-write'],
  bypassPermissions: ['never', 'danger-full-access']
};
// Codex's terminal commands (its documentation, 2026). Those the app cannot do
// itself are opened in its terminal; so is any command added later.
const TERMINAL = [
  ['agents', 'Agent command center'], ['apps', 'Browse connectors'], ['archive', 'Archive this session'], ['config', 'Terminal preferences'], ['debug-config', 'Config diagnostics'],
  ['experimental', 'Experimental features'], ['fast', 'Fast service tier'], ['feedback', 'Send feedback'], ['fork', 'Fork this chat'], ['goal', 'A goal for the task'],
  ['hooks', 'Lifecycle hooks'], ['import', 'Import a setup from another tool'], ['keymap', 'Keyboard shortcuts'], ['logout', 'Sign out'], ['mcp', 'MCP tools'],
  ['memories', 'Memory settings'], ['mention', 'Attach a file'], ['plan', 'Plan mode'], ['plugins', 'Browse and install plugins'], ['ps', 'Background terminals'],
  ['rename', 'Rename this chat'], ['statusline', 'Status line fields'], ['theme', 'Syntax theme'], ['vim', 'Vim mode'], ['worktree', 'Chat in a Git worktree']
];
const OWN = [['compact', 'Summarize the chat to free up room'], ['review', 'Review your uncommitted changes'], ['init', 'Write an AGENTS.md for this project']];
const INIT = 'Create an AGENTS.md file for this project: a short guide for coding agents on how it is laid out, built and tested. If one exists, improve it.';

const rows = (text) => String(text ?? '').replace(/\r/g, '').replace(/\n$/, '').split('\n');
const firstLine = (text) => rows(text)[0].slice(0, 200);
function view(id, name, verb, target, all = []) {
  const shown = all.slice(0, 40).map(([sign, line]) => [sign, String(line).slice(0, 300)]);
  if (all.length > 40) shown.push(['', `… ${all.length - 40} more lines`]);
  return { id, name, verb, target: firstLine(target), lines: shown, added: all.filter(([s]) => s === '+').length, removed: all.filter(([s]) => s === '-').length, done: false, failed: false };
}

// A file change: a unified diff for an edit, the whole text for a new or gone file.
function changeLines(change) {
  const kind = change.kind?.type || change.kind;
  const all = rows(change.diff);
  if (!all.some((line) => line.startsWith('@@'))) return all.map((line) => [kind === 'delete' ? '-' : '+', line]);
  return all.filter((line) => /^[+-](?![+-]{2} )/.test(line)).map((line) => [line[0], line.slice(1)]);
}

/** A Codex item as the cards of the chat: none, one, or one for each file changed. */
function toolsOf(item) {
  const failed = item.status === 'failed' || item.status === 'declined';
  const done = item.status !== 'inProgress';
  const state = (tool) => Object.assign(tool, { done, failed });
  if (item.type === 'commandExecution') {
    const tool = state(view(item.id, 'Bash', 'Run', item.command, rows(item.command).length > 1 ? rows(item.command).map((line) => ['', line]) : []));
    tool.failed ||= done && item.exitCode > 0;
    if (done && item.durationMs != null) tool.ms = item.durationMs;
    if (done && item.aggregatedOutput) tool.output = rows(item.aggregatedOutput.trim()).slice(0, 40).join('\n');
    return [tool];
  }
  if (item.type === 'fileChange') {
    return (item.changes || []).map((change, i) => state(view(`${item.id}:${i}`, 'Edit', (change.kind?.type || change.kind) === 'add' ? 'Write' : 'Update', change.path, changeLines(change))));
  }
  if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') {
    const tool = state(view(item.id, item.tool, item.server ? `${item.server}: ${item.tool}` : item.tool, JSON.stringify(item.arguments ?? {})));
    if (item.error?.message) Object.assign(tool, { failed: true, output: item.error.message });
    return [tool];
  }
  if (item.type === 'collabAgentToolCall' && item.tool === 'spawnAgent') return (item.receiverThreadIds || []).map((agent) => ({ ...state(view(`helper:${agent}`, 'Agent', 'Agent', item.prompt || '')), done: false, failed }));
  if (item.type === 'webSearch') return [{ ...view(item.id, 'WebSearch', 'Search the web', item.query || ''), done: true }];
  if (item.type === 'contextCompaction') return [{ ...view(item.id, 'Compact', 'Shortened the chat', ''), done: true }];
  return [];
}
const thoughtOf = (item) => [...(item.summary || []), ...(item.content || [])].join('\n\n');
const planTool = (id, plan) => view(id, 'TodoWrite', 'Update to-dos', '', plan.map((step) => [step.status === 'completed' ? 'done' : step.status === 'inProgress' ? 'now' : 'next', step.step]));

// A saved chat's turns as the view's messages.
function messagesOf(thread) {
  const messages = [];
  const reply = () => {
    if (messages.at(-1)?.role !== 'assistant') messages.push({ role: 'assistant', parts: [] });
    return messages.at(-1).parts;
  };
  for (const turn of thread?.turns || []) {
    for (const item of turn.items || []) {
      if (item.type === 'userMessage') messages.push({ role: 'user', text: (item.content || []).filter((part) => part.type === 'text').map((part) => part.text).join('\n') });
      else if (item.type === 'agentMessage') reply().push({ text: item.text });
      else if (item.type === 'reasoning') { if (thoughtOf(item)) reply().push({ thought: thoughtOf(item), id: `saved-${item.id}` }); } else if (item.type === 'plan') reply().push({ text: item.text });
      else for (const tool of toolsOf(item)) reply().push({ tool: { ...tool, done: true } });
    }
  }
  return messages.filter((message) => message.role === 'user' || message.parts.length).slice(-200);
}

const limitName = (window, fallback) => {
  const mins = window.windowDurationMins;
  if (mins === 10080) return 'Week';
  return mins ? `${Math.round(mins / 60)}-hour limit` : fallback;
};

function createCodex(options = {}) {
  const cli = createCli({ exe: 'codex', npm: ['@openai', 'codex', 'bin', 'codex.js'], own: /^(CODEX|OPENAI)_/i, ...options });
  const codexHome = cli.env.CODEX_HOME || path.join(cli.home, '.codex');
  let server = null;
  const turns = new Map(); // thread id -> the reply being written there
  const chatThreads = new Map(); // app chat -> thread
  const loaded = new Set(); // threads this server holds open
  const folders = new Set(); // where listed chats ran
  let skills = []; // as last listed

  // The one app-server, started when first needed.
  function connect() {
    if (server) return server.ready;
    if (!cli.locate()) return Promise.reject(new Error('Codex was not found on this computer.'));
    const child = cli.spawn(['app-server']);
    const s = { child, pending: new Map(), next: 1, errors: '' };
    server = s;
    s.write = (message) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`); };
    s.request = (method, params, timeout = 60000) => new Promise((resolve, reject) => {
      const id = s.next++;
      const timer = setTimeout(() => { s.pending.delete(id); reject(new Error(`Codex did not answer (${method}).`)); }, timeout);
      timer.unref?.();
      s.pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      s.write({ id, method, params });
    });
    lines(child.stdout, (line) => {
      const message = parse(line);
      if (!message) return;
      if (message.method && message.id !== undefined) return void answer(s, message);
      if (message.method) return heard(message.method, message.params || {});
      const waiting = s.pending.get(message.id);
      if (!waiting) return;
      s.pending.delete(message.id);
      if (message.error) waiting.reject(new Error(String(message.error.message || 'Codex refused.')));
      else waiting.resolve(message.result || {});
    });
    child.stderr.on('data', (chunk) => { s.errors = (s.errors + chunk).slice(-2000); });
    child.stdin.on('error', () => {});
    const closed = () => {
      if (server !== s) return;
      server = null;
      loaded.clear();
      const why = new Error(s.errors.trim().slice(-600) || 'Codex stopped.');
      for (const waiting of s.pending.values()) waiting.reject(why);
      for (const [thread, turn] of turns) finish(thread, turn, { ok: false, error: why.message });
    };
    child.on('error', (error) => { s.errors = error.message; closed(); });
    child.on('close', closed);
    s.ready = s.request('initialize', { clientInfo: { name: 'omnichat', title: 'OmniChat', version: '1' }, capabilities: { experimentalApi: true } }).then(() => {
      s.write({ method: 'initialized', params: {} });
      return s;
    });
    s.ready.catch(() => cli.kill(child));
    return s.ready;
  }

  // Codex asks before it runs a command or changes a file.
  async function answer(s, message) {
    const { method, params = {}, id } = message;
    const turn = turnOf(params.threadId || params.conversationId);
    const legacy = method === 'execCommandApproval' || method === 'applyPatchApproval';
    if (!['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method) && !legacy) {
      return s.write({ id, error: { code: -32601, message: 'Not supported here' } });
    }
    let tool = 'Bash';
    let input = { command: Array.isArray(params.command) ? params.command.join(' ') : String(params.command || params.reason || 'a command') };
    if (method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval') {
      const item = turn?.items.get(params.itemId);
      const changes = item?.changes || Object.entries(params.fileChanges || {}).map(([file, change]) => ({ path: file, diff: change.unified_diff || change.content || '', kind: change.type }));
      const all = changes.flatMap((change) => changeLines(change));
      tool = 'Edit';
      input = { file_path: changes[0]?.path || params.grantRoot || '', old_string: all.filter(([sign]) => sign === '-').map(([, line]) => line).join('\n'),
        new_string: all.filter(([sign]) => sign === '+').map(([, line]) => line).join('\n') };
    }
    turn?.event({ type: 'doing', name: 'asking' });
    const allowed = turn ? await turn.ask(tool, input).catch(() => false) : false;
    s.write({ id, result: { decision: legacy ? (allowed ? 'approved' : 'denied') : (allowed ? 'accept' : 'decline') } });
  }

  function finish(thread, turn, result) {
    if (turns.get(thread) !== turn) return;
    turns.delete(thread);
    turn.resolve({ id: thread, ...result });
  }

  // A reply's own thread, or one of the agents it started.
  const turnOf = (thread) => turns.get(thread) || [...turns.values()].find((turn) => turn.helpers?.has(thread));

  function helper(turn, agent, more) {
    turn.helpers ||= new Map();
    const card = turn.helpers.get(agent) || { ...view(`helper:${agent}`, 'Agent', 'Agent', ''), done: false, failed: false, steps: [] };
    turn.helpers.set(agent, card);
    const { title, status, step } = more;
    if (title) card.target = rows(title)[0].slice(0, 200);
    if (step) card.steps = [...card.steps.filter((line) => line !== step), step].slice(-6);
    if (status) Object.assign(card, { done: status === 'completed' || status === 'shutdown', failed: status === 'errored', stopped: status === 'interrupted' });
    card.output = card.steps.join('\n');
    turn.event({ type: 'tool', tool: { ...card } });
  }

  // What one of those agents is doing. Its words stay with it.
  function helperSaid(turn, agent, method, params) {
    if (method === 'turn/completed') return helper(turn, agent, { status: params.turn?.status === 'failed' ? 'errored' : params.turn?.status || 'completed' });
    if (method !== 'item/started') return;
    const [tool] = toolsOf({ ...params.item, status: 'inProgress' });
    if (tool) helper(turn, agent, { step: `${tool.verb} ${tool.target}`.trim() });
  }

  // What the server reports while a reply is made.
  function heard(method, params) {
    const turn = turns.get(params.threadId);
    if (!turn) {
      const parent = turnOf(params.threadId);
      if (parent) helperSaid(parent, params.threadId, method, params);
      return;
    }
    if (method === 'item/started' || method === 'item/completed') {
      const { item } = params;
      if (item.type === 'subAgentActivity') {
        return helper(turn, item.agentThreadId, { title: item.agentPath, status: item.kind === 'completed' ? 'completed' : item.kind === 'interrupted' ? 'interrupted' : '' });
      }
      if (item.type === 'collabAgentToolCall') {
        const states = item.agentsStates || {};
        for (const agent of new Set([...(item.receiverThreadIds || []), ...Object.keys(states)])) {
          helper(turn, agent, { title: item.tool === 'spawnAgent' ? item.prompt : '', status: states[agent]?.status });
        }
        return;
      }
    }
    const { event } = turn;
    const doing = (name, target) => event({ type: 'doing', name, target });
    if (method === 'item/agentMessage/delta' || method === 'item/plan/delta') {
      if (turn.streamed && turn.streamed !== params.itemId) event({ type: 'text', text: '\n\n' });
      turn.streamed = params.itemId;
      event({ type: 'text', text: params.delta });
    } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      turn.thought.add(params.itemId);
      event({ type: 'thought', text: params.delta });
    } else if (method === 'item/commandExecution/outputDelta') {
      // What a running command has written so far, its latest part.
      const item = turn.items.get(params.itemId);
      if (!item) return;
      item.written = `${item.written || ''}${params.delta}`.slice(-4000);
      event({ type: 'tool', tool: { ...toolsOf(item)[0], output: rows(item.written).slice(-40).join('\n') } });
    } else if (method === 'item/started' || method === 'item/completed') {
      const { item } = params;
      turn.items.set(item.id, item);
      const done = method === 'item/completed';
      if (item.type === 'reasoning') {
        if (!done) doing('thinking');
        else if (!turn.thought.has(item.id) && thoughtOf(item)) event({ type: 'thought', text: thoughtOf(item) });
      } else if (item.type === 'agentMessage') {
        if (!done) doing('writing');
        else if (turn.streamed !== item.id && item.text) { turn.streamed = item.id; event({ type: 'text', text: item.text }); }
      } else {
        for (const tool of toolsOf(done ? { status: 'completed', ...item } : { ...item, status: item.status || 'inProgress' })) {
          event({ type: 'tool', tool });
          if (!done) doing(tool.name === 'Edit' ? 'Edit' : tool.name, tool.target);
          else doing('thinking');
        }
      }
    } else if (method === 'turn/plan/updated') {
      event({ type: 'tool', tool: { ...planTool(`plan-${params.turnId}`, params.plan || []), done: true } });
    } else if (method === 'turn/started') {
      turn.turnId = params.turn?.id || turn.turnId;
    } else if (method === 'error' && params.error?.message && !params.willRetry) {
      turn.error = params.error.message;
    } else if (method === 'turn/completed') {
      const status = params.turn?.status;
      if (status === 'failed') {
        const said = String(params.turn.error?.message || turn.error || 'Codex could not finish.').slice(0, 600);
        const signedOut = /not (logged|signed) in|401|codex login/i.test(said);
        return finish(params.threadId, turn, { ok: false, signedOut, error: signedOut ? 'Codex is not signed in yet. Sign in first.' : said });
      }
      finish(params.threadId, turn, status === 'interrupted' ? { ok: false, stopped: true } : { ok: true });
    }
  }

  const modelOf = (options) => (/^[\w.\/:-]+$/.test(String(options.model || '')) && !String(options.model).startsWith('-') ? options.model : undefined);
  const threadParams = (options) => {
    const [approvalPolicy, sandbox] = MODES[options.mode] || MODES.manual;
    return { cwd: options.cwd, model: modelOf(options), approvalPolicy, sandbox, developerInstructions: String(options.instructions || '') || undefined, config: servers(options.mcpServers) };
  };
  function servers(list) {
    const entries = Object.entries(list || {}).map(([name, { command, args = [], env = {} }]) => [name, { command, args: args.map(String), env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, String(value)])) }]);
    return entries.length ? { mcp_servers: Object.fromEntries(entries) } : undefined;
  }
  const sandboxPolicy = (options) => {
    const sandbox = (MODES[options.mode] || MODES.manual)[1];
    if (sandbox === 'danger-full-access') return { type: 'dangerFullAccess' };
    if (sandbox === 'read-only') return { type: 'readOnly', networkAccess: false };
    return { type: 'workspaceWrite', writableRoots: [options.cwd, ...(options.addDirs || [])], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  };

  // The thread of this chat, held open by the server.
  async function threadFor(s, options) {
    const known = options.id || chatThreads.get(options.chat);
    if (known && loaded.has(known)) return { id: known };
    const answer = known ? await s.request('thread/resume', { threadId: known, ...threadParams(options) })
      : await s.request('thread/start', threadParams(options));
    const id = answer.thread?.id || known;
    loaded.add(id);
    chatThreads.set(options.chat, id);
    return { id, model: answer.model || answer.thread?.model };
  }

  // What is typed, as Codex takes it: a skill, a saved prompt, or plain words.
  function input(options) {
    let text = String(options.prompt);
    const [, name, rest = ''] = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text) || [];
    const extra = [];
    const skill = name && skills.find((item) => item.name === name);
    if (skill) {
      extra.push({ type: 'skill', name: skill.name, path: skill.path });
      text = rest || `Use the ${skill.name} skill.`;
    } else if (name?.startsWith('prompts:')) {
      try {
        text = fs.readFileSync(path.join(codexHome, 'prompts', `${path.basename(name.slice(8))}.md`), 'utf8').replace(/^---[\s\S]*?\n---\n/, '').replaceAll('$ARGUMENTS', rest);
      } catch { /* sent as typed */ }
    } else if (name === 'init') text = INIT;
    for (const file of (options.files || []).slice(0, 10)) {
      if (file.image) extra.push({ type: 'image', url: `data:${String(file.type)};base64,${String(file.data)}` });
      else text += `\n\nAttached file ${String(file.name)}:\n\n${String(file.data).slice(0, 200000)}`;
    }
    return [{ type: 'text', text, text_elements: [] }, ...extra];
  }

  async function send(options, { event, ask }) {
    const cwd = String(options.cwd || '');
    if (folderGone(cwd)) return { ok: false, error: `The folder of this chat is gone: ${cwd || 'none chosen'}` };
    try {
      const s = await connect();
      const thread = await threadFor(s, options);
      if (turns.has(thread.id)) return { ok: false, error: 'Codex is still working on the last message.' };
      event({ type: 'start', id: thread.id, model: thread.model });
      const done = new Promise((resolve) => turns.set(thread.id, { chat: options.chat, event, ask, resolve, items: new Map(), thought: new Set() }));
      const turn = turns.get(thread.id);
      const command = /^\/(compact|review)\b/.exec(String(options.prompt))?.[1];
      try {
        if (command === 'compact') {
          event({ type: 'doing', name: 'compacting' });
          await s.request('thread/compact/start', { threadId: thread.id });
        } else if (command === 'review') {
          turn.turnId = (await s.request('review/start', { threadId: thread.id, target: { type: 'uncommittedChanges' }, delivery: 'inline' })).turn?.id;
        } else {
          const [approvalPolicy] = MODES[options.mode] || MODES.manual;
          const started = await s.request('turn/start', { threadId: thread.id, input: input(options), cwd, approvalPolicy, sandboxPolicy: sandboxPolicy(options),
            model: modelOf(options), effort: options.effort || undefined, summary: 'auto' });
          turn.turnId ||= started.turn?.id;
        }
      } catch (error) {
        finish(thread.id, turn, { ok: false, error: error.message });
      }
      return done;
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  // One chat's reply, or with no name every one of them.
  function stop(chat) {
    for (const [thread, turn] of [...turns]) {
      if (chat !== undefined && turn.chat !== chat) continue;
      if (server && turn.turnId) server.request('turn/interrupt', { threadId: thread, turnId: turn.turnId }).catch(() => {});
      finish(thread, turn, { ok: false, stopped: true });
    }
    if (chat === undefined && server) {
      cli.kill(server.child);
      server = null;
      loaded.clear();
    }
  }

  async function chats() {
    try {
      const s = await connect();
      const { data = [] } = await s.request('thread/list', { limit: 100, sortKey: 'updated_at', sortDirection: 'desc' });
      return data.filter((thread) => thread.preview || thread.name).map((thread) => {
        folders.add(thread.cwd);
        return { id: thread.id, title: String(thread.name || rows(thread.preview)[0]).slice(0, 120), cwd: thread.cwd, model: thread.model || '', effort: thread.reasoningEffort || '',
          updated: Number(thread.updatedAt || thread.createdAt || 0) * 1000, source: 'Codex' };
      });
    } catch {
      return [];
    }
  }

  async function read(id) {
    try {
      const s = await connect();
      return messagesOf((await s.request('thread/read', { threadId: String(id), includeTurns: true })).thread);
    } catch {
      return [];
    }
  }

  async function status(again) {
    if (again) {
      await cli.lookAgain();
      stop();
    }
    if (!cli.locate()) return { found: false };
    const said = await cli.run(['login', 'status']);
    const unknown = /unrecognized|unexpected argument/i.test(said.errors);
    return { found: true, path: cli.locate(), version: await cli.version(), signedIn: unknown ? null : said.code === 0 };
  }

  // Commands Codex left running in this chat.
  async function background(id) {
    if (!server || !loaded.has(id)) return [];
    try {
      const { data = [] } = await server.request('thread/backgroundTerminals/list', { threadId: id }, 15000);
      return data.map((item) => ({ process: String(item.processId), command: firstLine(item.command) }));
    } catch {
      return []; // an older Codex has no such list
    }
  }
  async function stopBackground(id, processId) {
    if (!server || !loaded.has(id)) return false;
    return server.request('thread/backgroundTerminals/terminate', { threadId: id, processId: String(processId) }, 15000).then((answer) => !!answer.terminated, () => false);
  }

  async function models() {
    try {
      const s = await connect();
      const { data = [] } = await s.request('model/list', {});
      return data.filter((model) => !model.hidden).map((model) => [model.model || model.id, model.displayName || model.model || model.id]);
    } catch {
      return [];
    }
  }

  async function usage() {
    try {
      const s = await connect();
      const answer = await s.request('account/rateLimits/read', {});
      const snapshot = answer.rateLimits || {};
      const limits = [['primary', 'Short limit'], ['secondary', 'Long limit']].flatMap(([key, fallback]) => {
        const window = snapshot[key];
        if (!window || !Number.isFinite(window.usedPercent)) return [];
        return [{ name: limitName(window, fallback), percent: Math.round(window.usedPercent), resets: window.resetsAt ? new Date(window.resetsAt * 1000).toISOString() : '' }];
      });
      return { plan: String(snapshot.planType || ''), limits };
    } catch {
      return null;
    }
  }

  // Skills (plugins bring theirs), saved prompts, and the terminal's commands.
  async function warm(options) {
    if (!cli.locate() || folderGone(String(options.cwd || ''))) return [];
    try {
      const s = await connect();
      const { data = [] } = await s.request('skills/list', { cwds: [options.cwd], forceReload: true });
      skills = data.flatMap((entry) => entry.skills || []).filter((skill) => skill.enabled !== false)
        .map((skill) => ({ name: String(skill.name), about: String(skill.shortDescription || skill.description || '').slice(0, 160), hint: '', path: skill.path }));
    } catch {
      skills = []; // an older Codex without skills
    }
    let prompts = [];
    try {
      prompts = fs.readdirSync(path.join(codexHome, 'prompts')).filter((name) => name.endsWith('.md'))
        .map((name) => ({ name: `prompts:${name.slice(0, -3)}`, about: 'Your saved prompt', hint: '' }));
    } catch { /* none saved */ }
    const taken = new Set([...skills, ...prompts].map((item) => item.name));
    return [...OWN.map(([name, about]) => ({ name, about, hint: '' })), ...skills.map(({ name, about, hint }) => ({ name, about, hint })), ...prompts,
      ...TERMINAL.filter(([name]) => !taken.has(name)).map(([name, about]) => ({ name, about, hint: '', terminal: true }))];
  }

  // A side question, asked in a throwaway chat that may only read.
  async function aside(options, question, history = []) {
    try {
      const s = await connect();
      const { thread } = await s.request('thread/start', { cwd: options.cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true });
      let text = '';
      const done = new Promise((resolve) => turns.set(thread.id, { chat: `aside:${thread.id}`, items: new Map(), thought: new Set(), resolve,
        ask: async () => false, event: (e) => { if (e.type === 'text') text += e.text; } }));
      const before = history.slice(-10).map((turn) => `Q: ${turn.question}\nA: ${turn.response}`).join('\n');
      await s.request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: before ? `${before}\n\nQ: ${question}` : String(question), text_elements: [] }] });
      const result = await done;
      return result.ok && text ? { ok: true, text } : { ok: false, error: result.error || 'No answer came.' };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  function terminalScript(options, typed) {
    if (!typedCommand(typed)) return null;
    return cli.terminalScript(String(options.cwd || ''), [...(options.id ? ['resume', String(options.id).replace(/[^\w-]/g, '')] : []), typed]);
  }

  return { status, chats, read, send, stop, warm, aside, usage, models, background, stopBackground, terminalScript, folders: () => [...folders], login: () => cli.login(['login']), endLogin: cli.endLogin, loginState: cli.loginState };
}

module.exports = { createCodex, toolsOf, messagesOf };
