// The Claude Code, Codex and Antigravity view of the Code section: the chosen
// tool's chats, and a text bar with its options. The tools themselves run in the
// main process (claude-code/).
import { $, escapeHtml, toast } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { initPane, openFileTab, openDraft, openLive, updateLive, openSide, openText, resetPane, togglePane } from './claude-pane.js';
import { openCanvas, setCanvasOpen, runInWindow } from './canvas.js';
import { IMAGE_TYPES, MAX_TEXT_CHARS } from './files.js';

const MODELS = [['', 'Default model'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];
const EFFORTS = [['', 'Default effort'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max']];
const MODES = [['manual', 'Ask first'], ['plan', 'Plan only'], ['acceptEdits', 'Accept edits'], ['auto', 'Auto'], ['bypassPermissions', 'Full access']];
const INSTALL = 'https://code.claude.com/docs/en/setup';
const IDEAS = [
  ['ph-compass', 'Explain this project', 'Explain what this project does and how it is laid out.'],
  ['ph-bug', 'Find and fix a bug', 'Find a bug in this project and fix it.'],
  ['ph-git-diff', 'Review my changes', 'Review my uncommitted changes and point out problems.']
];

const EFFORT_NAMES = [['', 'Default effort'], ['minimal', 'Minimal'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high']];
// What differs between the three. Models of the last two are asked of the tool.
const TOOLS = {
  claude: { name: 'Claude Code', short: 'Claude', icon: 'ph-terminal-window', memory: 'CLAUDE.md', install: INSTALL, command: 'claude auth login', models: MODELS, efforts: EFFORTS, modes: MODES,
    about: "The Claude app's own sign-in is not shared with Claude Code.", missing: 'Install it, or the Claude desktop app, then look again.' },
  codex: { name: 'Codex', short: 'Codex', icon: 'ph-code-block', memory: 'AGENTS.md', install: 'https://developers.openai.com/codex/cli', command: 'codex login',
    models: [['', 'Default model']], efforts: EFFORT_NAMES, modes: MODES, about: 'Sign in with your ChatGPT account.', missing: 'Install the Codex command line, then look again.',
    setup: { win32: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"', other: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh' } },
  antigravity: { name: 'Antigravity', short: 'Antigravity', icon: 'ph-planet', memory: 'AGENTS.md', install: 'https://antigravity.google/docs/install', command: 'agy login',
    models: [['', 'Default model']], efforts: EFFORTS, modes: [['manual', 'Safe tools only'], ...MODES.slice(1)], about: 'Sign in with your Google account.', missing: 'Install the Antigravity command line (agy), then look again.',
    setup: { win32: 'irm https://antigravity.google/cli/install.ps1 | iex', other: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' } }
};
// How to install a tool that was not found. Nothing is run or bundled by the app.
function installSteps({ setup, install }) {
  const link = `<p><a href="${install}" target="_blank" rel="noopener noreferrer">Official install guide</a></p>`;
  if (!setup) return link;
  const windows = document.body.dataset.platform === 'win32';
  return `<p>Run this in ${windows ? 'PowerShell' : 'a terminal'}, then press Look again.</p><pre class="cc-out cc-setup">${escapeHtml(windows ? setup.win32 : setup.other)}</pre>
    <p><button type="button" class="btn" data-cc-setup><i class="ph ph-copy"></i> Copy</button> <button type="button" class="btn primary" data-cc-again><i class="ph ph-arrows-clockwise"></i> Look again</button></p>${link}`;
}

// Asked of the tool, so it spends less of the plan.
const LEAN = 'Keep usage low: read only what you need, do not re-read files you have seen, and answer briefly.';

// The heading a chat is listed under, like the app's own list.
function age(updated) {
  const day = new Date().setHours(0, 0, 0, 0);
  if (updated >= day) return 'Today';
  if (updated >= day - 86400000) return 'Yesterday';
  return updated >= day - 6 * 86400000 ? 'This week' : 'Older';
}

let app = null; // { prefs, persistPrefs }
let tool = 'claude'; // which of TOOLS is on show
const T = () => TOOLS[tool];
const pref = (name) => app.prefs[`${tool}${name}`];
let on = false;
let busy = false; // of the chat on show
let key = 'new-0'; // names the chat on show; it stays when the chat gets its id
let drafts = 0;
const runs = new Map(); // key -> the reply being written there
const keys = new Map(); // chat id -> the key it started under
let chats = [];
let current = null; // the open chat's id; null for a new one
let folder = '';
let signedOut = false;
let signInTries = 0; // waiting for a sign-in in the browser
let messages = [];
const addDirs = [];
let making = null; // the new workspace being made
let since = 0; // when the reply was asked for
let ticking = 0;
let thoughts = 0;
let attachedFiles = []; // to go with the next message
let asides = 0;
let writing = null; // the file being written, or last written
let used = null; // the plan and its limits, as last told
let usedAt = 0;
let commands = []; // Claude Code's slash commands
let marked = 0; // the one highlighted in their menu
let painting = 0;
let switching = 0;
const drawn = new Map(); // element -> the markup last put in it

function draw(selector, html) {
  const el = $(selector);
  if (drawn.get(el) === html) return false;
  drawn.set(el, html);
  el.innerHTML = html;
  return true;
}

const options = (list, value) => list.map(([id, label]) => `<option value="${escapeHtml(id)}"${id === value ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');

// claude-sonnet-5-6 reads as Sonnet 5.6.
const pretty = (model) => model.replace(/^claude-/, '').replace(/-(\d{1,2})(-(\d{1,2}))?(-\d{8})?/, (_, major, __, minor) => ` ${major}${minor ? `.${minor}` : ''}`).replace(/^./, (c) => c.toUpperCase());
const leaf = (dir) => dir.split(/[\\/]/).filter(Boolean).pop() || dir;
const api = () => window.omni?.claude;

function build() {
  document.body.insertAdjacentHTML('beforeend', `<div class="tool-pop" id="toolPop" role="menu" aria-label="Coding tools" hidden>${Object.entries(TOOLS)
    .map(([id, item]) => `<button type="button" role="menuitem" class="menu-item" data-tool-pick="${id}"><i class="ph ${item.icon}"></i><span>${item.name}</span></button>`).join('')}</div>`);
  // The title's icon gets a third shape, beside Chat and Code.
  $('.brand-logo').insertAdjacentHTML('beforeend', '<i class="ph-fill ph-terminal-window brand-claude"></i>');
  $('#appMode').insertAdjacentHTML('afterend',
    '<div class="app-mode no-drag" id="claudeSwitch" hidden><button type="button" id="claudeBtn" title="Coding tool: its chats and options" aria-pressed="false"><i class="ph ph-terminal-window"></i><span>Claude Code</span></button><button type="button" id="toolCaret" title="Choose Claude Code, Codex or Antigravity" aria-haspopup="menu"><i class="ph ph-caret-down"></i></button></div>');
  $('.sidebar-foot').insertAdjacentHTML('beforebegin', `<div class="cc-side" id="ccSide">
    <button class="new-chat spot" type="button" id="ccNew"><i class="ph-bold ph-plus"></i><span>New Claude chat</span></button>
    <label class="search"><i class="ph ph-magnifying-glass"></i><input id="ccSearch" type="text" placeholder="Search Claude chats" spellcheck="false"></label>
    <nav class="chat-list" id="ccList" aria-label="Claude Code chats"></nav>
  </div>`);
  $('.main').insertAdjacentHTML('beforeend', `<section class="cc" id="cc" aria-label="Claude Code">
    <div class="cc-head"><i class="ph-fill ph-terminal-window"></i><strong>Claude Code</strong><span class="cc-uses" id="ccUses"></span><button class="cc-uses cc-plan" type="button" id="ccPlan" title="Plan and usage" hidden></button><span class="cc-space"></span>
      <button class="icon-btn" type="button" id="ccSideBtn" title="Side pane: side chats and files"><i class="ph ph-sidebar-simple"></i></button>
      <button class="icon-btn" type="button" id="ccRefresh" title="Look again"><i class="ph ph-arrows-clockwise"></i></button></div>
    <div class="scroll" id="ccScroll"><div class="thread" id="ccThread"></div></div>
    <div class="composer-wrap">
      <div class="cc-more" id="ccMore"><div class="cc-more-box">
        <label class="pick">Another model (full name)<input id="ccCustom" spellcheck="false" placeholder="claude-opus-5-6"></label>
        <label class="pick">Tools it may not use<input id="ccBlocked" spellcheck="false" placeholder="Bash, WebFetch"></label>
        <label class="pick cc-wide">Extra instructions<textarea id="ccExtra" rows="2" placeholder="Added to Claude Code's own instructions"></textarea></label>
        <label class="cc-check"><input type="checkbox" class="check" id="ccFork"> Continue as a copy of this chat</label>
        <label class="cc-check"><input type="checkbox" class="check" id="ccLean"> Use less of my plan (short answers, low effort)</label>
        <button class="btn" type="button" id="ccAddDir"><i class="ph ph-folders"></i> Give another folder</button>
        <span class="cc-dirs" id="ccDirs"></span>
      </div></div>
      <div class="cc-aside" id="ccAside" hidden><div class="cc-aside-head"><i class="ph-fill ph-chat-circle-dots"></i><strong></strong><span class="cc-space"></span><button class="icon-btn" type="button" id="ccAsideClose" title="Close"><i class="ph ph-x"></i></button></div><div class="markdown" dir="auto"></div></div>
      <div class="cc-bg" id="ccBg" aria-label="Running in the background" hidden></div>
      <div class="cc-doing" id="ccDoing" role="status" hidden><button type="button" title="Show what is being written beside the chat"><i></i><span></span></button><em></em></div>
      <div class="slash-menu cc-commands" id="ccCommands" role="listbox"></div>
      <div class="folder-chip queued-chip" id="ccQueued" hidden><i class="ph-fill ph-clock"></i><span></span><button type="button" id="ccQueuedSend" title="Send now"><i class="ph ph-arrow-circle-up"></i></button><button type="button" id="ccQueuedRemove" title="Remove queued message"><i class="ph ph-x"></i></button></div>
      <div class="dock spot">
        <div class="cc-files" id="ccFiles"></div>
        <textarea id="ccInput" dir="auto" rows="1" placeholder="Ask Claude Code"></textarea>
        <div class="dock-row cc-row">
          <button class="icon-btn" type="button" id="ccAttach" title="Attach files or pictures"><i class="ph ph-paperclip"></i></button>
          <input type="file" id="ccPick" multiple hidden>
          <span class="cc-pill cc-where" id="ccFolder"><i class="ph ph-folder-open"></i><span></span></span>
          <button class="cc-pill" type="button" id="ccChange" title="Work in another folder"><i class="ph ph-arrows-left-right"></i> Change</button>
          <select id="ccModel" title="Model" aria-label="Model"></select>
          <select id="ccEffort" title="Effort" aria-label="Effort"></select>
          <select id="ccMode" title="What it may do" aria-label="Permissions"></select>
          <button class="icon-btn" type="button" id="ccMoreBtn" title="More options" aria-expanded="false"><i class="ph ph-sliders-horizontal"></i></button>
          <span class="cc-space"></span>
          <button class="send-btn" type="button" id="ccSend" title="Send"><i class="ph-fill ph-arrow-circle-up"></i></button>
        </div>
      </div>
    </div>
  </section>`);
}

function fillOptions(model = pref('Model'), effort = pref('Effort'), mode = pref('Mode')) {
  const { models, efforts, modes } = T();
  // A chat's own model may be a full name that is not in the short list.
  const known = !model || models.some(([id]) => id === model);
  $('#ccModel').innerHTML = options(known ? models : [...models, [model, pretty(model)]], model || '');
  $('#ccEffort').innerHTML = options(efforts, effort || '');
  $('#ccMode').innerHTML = options(modes, modes.some(([id]) => id === mode) ? mode : 'manual');
}

// One icon leaves to the left as the next rolls in from the right, as the
// title's icon does from Chat to Code.
function roll(el, classes) {
  el.dataset.next = classes;
  if (el.className === classes || el.dataset.rolling) return;
  const t = document.hidden || !el.offsetParent ? 0 : speed();
  if (!t) {
    el.className = classes;
    return;
  }
  el.dataset.rolling = '1';
  const away = el.animate([{ translate: '0 0', rotate: '0deg', opacity: 1 }, { translate: '-24px 0', rotate: '-90deg', opacity: 0 }], { duration: 220 * t, easing: 'ease-in', fill: 'forwards' });
  away.onfinish = () => {
    el.className = el.dataset.next;
    delete el.dataset.rolling;
    away.cancel();
    const spring = getComputedStyle(document.body).getPropertyValue('--spring').trim();
    el.animate([{ translate: '22px 0', rotate: '90deg', opacity: 0 }, { translate: '0 0', rotate: '0deg', opacity: 1 }], { duration: 550 * t, easing: spring });
  };
}

// The names and icons of the tool on show.
function brand() {
  const { name, short, icon } = T();
  $('.cc-head strong').textContent = name;
  roll($('.cc-head > i'), `ph-fill ${icon}`);
  $('#claudeBtn span').textContent = name;
  roll($('#claudeBtn i'), `${on ? 'ph-fill' : 'ph'} ${icon}`);
  roll($('.brand-claude'), `ph-fill ${icon} brand-claude`);
  $('#cc').setAttribute('aria-label', name);
  $('#ccNew span').textContent = `New ${short} chat`;
  $('#ccSearch').placeholder = `Search ${short} chats`;
  $('#ccInput').placeholder = `Ask ${name}`;
  $('#ccExtra').placeholder = `Added to ${name}'s own instructions`;
  $('#ccList').setAttribute('aria-label', `${name} chats`);
  // Only Claude Code takes these.
  for (const id of ['#ccBlocked', '#ccFork']) $(id).closest('label').hidden = tool !== 'claude';
  for (const item of document.querySelectorAll('[data-tool-pick]')) item.classList.toggle('active', item.dataset.toolPick === tool);
}

// Another tool: its own chats, commands, models and usage.
async function setTool(name) {
  if (!Object.hasOwn(TOOLS, name) || name === tool) return;
  tool = name;
  app.prefs.codeTool = name;
  app.persistPrefs();
  chats = [];
  commands = [];
  used = null;
  usedAt = 0;
  signedOut = false;
  making = null;
  signInTries += 1;
  $('#ccPlan').hidden = true;
  $('#ccCustom').value = '';
  drawn.clear();
  messages = [];
  brand();
  await openChat(null, false);
}

// A list that did not come is asked for again, so the menu is not left empty.
async function loadModels(tries = 3) {
  if (tool === 'claude' || T().models.length > 1) return;
  const asked = tool;
  const found = await api().models(asked).catch(() => []);
  if (!found?.length) {
    if (tries > 1) setTimeout(() => { if (tool === asked) loadModels(tries - 1); }, 4000);
    return;
  }
  TOOLS[asked].models = [['', 'Default model'], ...found];
  if (tool === asked) fillOptions($('#ccModel').value || pref('Model'), $('#ccEffort').value, $('#ccMode').value);
}

// The three tools, shown under the Code button.
function showPicker(open) {
  const pop = $('#toolPop');
  if (open) {
    const box = $('#appMode [data-appmode="code"]').getBoundingClientRect();
    pop.style.left = `${Math.round(box.left)}px`;
    pop.style.top = `${Math.round(box.bottom + 6)}px`;
  }
  pop.hidden = !open;
}

function showFolder() {
  $('#ccFolder span').textContent = folder ? leaf(folder) : 'New workspace';
  $('#ccFolder').title = folder || 'A folder is made for this chat';
}

// The saved chats, with any just started that is not saved yet.
function listed() {
  const saved = new Set(chats.map((chat) => chat.id));
  const started = [...runs.values()].filter((run) => run.tool === tool && !saved.has(run.id || run.key) && !saved.has(run.key)).map((run) => ({
    id: run.id || run.key, cwd: run.folder, title: run.messages.findLast((m) => m.role === 'user')?.text.slice(0, 80) || 'New chat', source: 'Command line', updated: run.since, model: '', effort: ''
  }));
  return [...started, ...chats];
}

function renderList() {
  const query = $('#ccSearch').value.trim().toLowerCase();
  const shown = listed().filter((chat) => !query || `${chat.title} ${chat.cwd}`.toLowerCase().includes(query));
  let heading = '';
  draw('#ccList', shown.map((chat) => {
    const label = age(chat.updated) === heading ? '' : `<div class="list-label">${heading = age(chat.updated)}</div>`;
    return `${label}<button type="button" class="chat-row cc-chat${chat.id === current ? ' active' : ''}" data-chat="${escapeHtml(chat.id)}" title="${escapeHtml(`${chat.cwd} (${chat.source})`)}">
    <i class="${runs.has(keys.get(chat.id) || chat.id) ? 'ph ph-circle-notch cc-spin' : `${chat.id === current ? 'ph-fill' : 'ph'} ${chat.source === 'Desktop app' ? 'ph-desktop' : 'ph-terminal'}`}"></i>
    <span class="chat-title">${escapeHtml(chat.title)}<small>${escapeHtml(leaf(chat.cwd))}</small></span></button>`;
  }).join('')
    || `<p class="cc-none">${chats.length ? 'No chat matches.' : `No ${T().name} chats yet.`}</p>`);
}

const ICONS = { Run: 'ph-terminal', Update: 'ph-pencil-simple', Write: 'ph-file-plus', Read: 'ph-file-text', Search: 'ph-magnifying-glass', Find: 'ph-magnifying-glass',
  'Search the web': 'ph-globe', Fetch: 'ph-globe', 'Update to-dos': 'ph-list-checks', Agent: 'ph-robot' };
const TODO = { done: 'ph-fill ph-check-circle', now: 'ph ph-circle-notch', next: 'ph ph-circle' };
const closed = new Set(); // tool calls the reader folded away
const timed = new Map(); // command id -> when it started, and how long it took
const clock = (ms) => (ms < 60000 ? `${Math.max(0, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60000)}m ${Math.round(ms / 1000) % 60}s`);

// A command's own seconds: counting while it runs, kept once it is done.
// What is worth a clock: a command, and a helper agent.
const TIMED = ['Run', 'Agent'];
function timeOf(tool) {
  if (!TIMED.includes(tool.verb)) return '';
  const seen = timed.get(tool.id);
  const running = !tool.done && !tool.failed && !tool.stopped;
  const ms = tool.ms ?? seen?.took;
  if (running && seen) return `<em class="cc-time" data-since="${seen.since}">${clock(Date.now() - seen.since)}</em>`;
  return ms >= 1000 ? `<em class="cc-time">${clock(ms)}</em>` : '';
}
function time(tool) {
  if (!TIMED.includes(tool.verb)) return;
  const seen = timed.get(tool.id);
  if (!seen) timed.set(tool.id, { since: Date.now() });
  else if (tool.done && seen.took === undefined) seen.took = Date.now() - seen.since;
}
const opened = new Set();

// One tool call, laid out as Claude Code does: what it does, to which file, and the change.
function toolCard(tool) {
  const todos = tool.verb === 'Update to-dos';
  const change = tool.lines.map(([sign, text]) => (TODO[sign] ? `<div class="cc-todo ${sign}"><i class="${TODO[sign]}"></i>${escapeHtml(text)}</div>`
    : `<div class="cc-line${sign === '+' ? ' add' : sign === '-' ? ' del' : ''}"><i>${sign}</i><span>${escapeHtml(text)}</span></div>`)).join('');
  const output = tool.live ? `<pre class="cc-out cc-live">${escapeHtml(tool.live)}</pre>` : tool.output ? `<pre class="cc-out">${escapeHtml(tool.output)}</pre>` : '';
  // Changes are shown at once; a command's output waits to be asked for.
  // A command still writing stays in view.
  const open = opened.has(tool.id) || (!closed.has(tool.id) && (tool.added || tool.removed || todos || tool.failed || tool.live || (!tool.done && !tool.stopped && tool.output)));
  const state = tool.failed ? 'ph-fill ph-x-circle' : tool.done ? 'ph-fill ph-check-circle' : tool.stopped ? 'ph ph-minus-circle' : 'ph ph-circle-notch cc-spin';
  const counts = `${tool.added ? `<em class="add">+${tool.added}</em>` : ''}${tool.removed ? `<em class="del">−${tool.removed}</em>` : ''}`;
  const beside = tool.live !== undefined ? `<button type="button" class="cc-open" data-live title="Watch beside the chat"><i class="ph ph-sidebar-simple"></i></button>`
    : FILE_VERBS.includes(tool.verb) && tool.target && !tool.failed
    ? `<button type="button" class="cc-open" data-file="${escapeHtml(tool.target)}" title="Open beside the chat"><i class="ph ph-sidebar-simple"></i></button><button type="button" class="cc-open" data-reveal="${escapeHtml(tool.target)}" title="Show in folder"><i class="ph ph-folder-open"></i></button>` : '';
  const head = `<i class="ph ${ICONS[tool.verb] || 'ph-toolbox'}"></i><b>${escapeHtml(tool.verb)}</b><span title="${escapeHtml(tool.target)}">${escapeHtml(tool.target)}</span>${tool.again > 1 ? `<em class="cc-time">run ${tool.again}</em>` : ''}${timeOf(tool)}${counts}${beside}<i class="${state} cc-state"></i>`;
  if (!change && !output) return `<div class="cc-tool${tool.failed ? ' failed' : ''}"><div class="cc-tool-head">${head}</div></div>`;
  return `<details class="cc-tool${tool.failed ? ' failed' : ''}" data-tool="${escapeHtml(tool.id)}"${open ? ' open' : ''}><summary class="cc-tool-head">${head}<i class="ph ph-caret-down cc-caret"></i></summary>
    <div class="cc-tool-body">${change ? `<div class="cc-diff">${change}</div>` : ''}${output}</div></details>`;
}

// Every file a reply made or changed, listed under it.
function filesCard(message) {
  const short = (name) => String(name).replace(/\\/g, '/').replace(`${folder.replace(/\\/g, '/')}/`, '');
  const written = message.parts.filter((part) => part.tool && !part.tool.failed && ['Write', 'Update'].includes(part.tool.verb) && part.tool.target).map((part) => part.tool.target);
  const names = [...new Set([...written, ...(message.files || [])].map(short))];
  if (!names.length) return '';
  const counts = {};
  for (const { tool } of message.parts) {
    if (!tool || tool.failed || !['Write', 'Update'].includes(tool.verb)) continue;
    const count = counts[short(tool.target)] ||= { added: 0, removed: 0 };
    count.added += tool.added || 0;
    count.removed += tool.removed || 0;
  }
  const badge = (added, removed) => `${added ? `<em class="add">+${added}</em>` : ''}${removed ? `<em class="del">−${removed}</em>` : ''}`;
  const sum = (key) => Object.values(counts).reduce((all, count) => all + count[key], 0);
  const row = (name) => `<div class="cc-file"><button type="button" data-file="${escapeHtml(name)}" title="Open"><i class="ph ph-file"></i><span>${escapeHtml(name)}</span>${badge(counts[name]?.added, counts[name]?.removed)}</button><button type="button" class="cc-open" data-reveal="${escapeHtml(name)}" title="Show in folder"><i class="ph ph-folder-open"></i></button></div>`;
  const id = `files-${message.parts.find((part) => part.tool)?.tool.id || names[0]}`;
  const more = names.length > 4 ? `<details class="cc-rest" data-tool="${escapeHtml(id)}"${opened.has(id) ? ' open' : ''}><summary>Show ${names.length - 4} more <i class="ph ph-caret-down cc-caret"></i></summary>${names.slice(4).map(row).join('')}</details>` : '';
  return `<div class="cc-files"><strong><i class="ph-fill ph-files"></i>${names.length === 1 ? '1 file' : `${names.length} files`}${badge(sum('added'), sum('removed'))}</strong>${names.slice(0, 4).map(row).join('')}${more}</div>`;
}

async function showInFolder(cwd, name) {
  const done = await api().reveal(cwd, name);
  if (done.error) toast(done.error);
}

async function openOutside(cwd, name) {
  const done = await api().open(cwd, name);
  if (done.error) toast(done.error);
}

// Shown beside the chat in a tab of its own, as the Claude app does.
async function openFile(name) {
  const found = await api().file(folder, name);
  if (found.error) return toast(found.error);
  setCanvasOpen(false);
  openFileTab(folder, found);
}

const FILE_VERBS = ['Read', 'Write', 'Update'];

// What the model is doing right now, in words.
const DOING = {
  background: ['ph-hourglass', 'Waiting for background work'], thinking: ['ph-brain', 'Thinking'], writing: ['ph-pencil-simple', 'Writing'], asking: ['ph-hand-palm', 'Waiting for your answer'], compacting: ['ph-arrows-in', 'Shortening the chat'],
  Bash: ['ph-terminal', 'Running a command'], PowerShell: ['ph-terminal', 'Running a command'], Read: ['ph-file-text', 'Reading a file'], Write: ['ph-file-plus', 'Writing a file'],
  Edit: ['ph-pencil-simple', 'Editing a file'], NotebookEdit: ['ph-pencil-simple', 'Editing a notebook'], Grep: ['ph-magnifying-glass', 'Searching the files'], Glob: ['ph-magnifying-glass', 'Finding files'],
  WebSearch: ['ph-globe', 'Searching the web'], web_search: ['ph-globe', 'Searching the web'], WebFetch: ['ph-globe', 'Reading a web page'], web_fetch: ['ph-globe', 'Reading a web page'],
  Task: ['ph-robot', 'Running a helper agent'], Agent: ['ph-robot', 'Running a helper agent'], TodoWrite: ['ph-list-checks', 'Updating to-dos'], Skill: ['ph-lightning', 'Using a skill']
};

function setDoing({ name, target, agent } = {}) {
  const [icon, words] = DOING[name] || (name ? ['ph-toolbox', `Using ${name}`] : ['ph-circle-notch', 'Working']);
  $('#ccDoing i').className = `ph ${icon}`;
  $('#ccDoing span').textContent = `${agent ? 'Helper agent: ' : ''}${words}${target ? ` · ${target}` : ''}`;
}

function tick() {
  const seconds = Math.round((Date.now() - since) / 1000);
  $('#ccDoing em').textContent = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  for (const el of document.querySelectorAll('#ccThread .cc-time[data-since]')) el.textContent = clock(Date.now() - Number(el.dataset.since));
}

// Commands left running behind the chat, each with a way to stop it.
let behind = []; // { process, command, since }
let looking = 0;
async function loadBackground() {
  clearTimeout(looking);
  const [id, asked] = [current, tool];
  const found = id ? await api().background(id, asked).catch(() => []) : [];
  if (id !== current || asked !== tool) return;
  behind = (found || []).map((item) => ({ ...item, since: behind.find((old) => old.process === item.process)?.since || Date.now() }));
  draw('#ccBg', behind.map((item) => `<div class="cc-bg-row"><i class="ph ph-terminal"></i><span title="${escapeHtml(item.command)}">${escapeHtml(item.command)}</span><em>${clock(Date.now() - item.since)}</em><button type="button" data-end="${escapeHtml(item.process)}" title="Stop this command"><i class="ph ph-x"></i></button></div>`).join(''));
  $('#ccBg').hidden = !behind.length;
  if (behind.length && on) looking = setTimeout(loadBackground, 2000);
}

const thoughtCard = (part) => `<details class="cc-tool cc-thought" data-tool="${part.id}"${opened.has(part.id) || (busy && messages.at(-1)?.parts?.at(-1) === part && !closed.has(part.id)) ? ' open' : ''}><summary class="cc-tool-head"><i class="ph ph-brain"></i><b>Thinking</b><span></span><i class="ph ph-caret-down cc-caret"></i></summary><div class="cc-tool-body"><pre class="cc-out">${escapeHtml(part.thought)}</pre></div></details>`;

const partCard = (part) => (part.tool ? toolCard(part.tool) : thoughtCard(part));
const many = (n, one, more) => (n === 1 ? one : `${n} ${more}`);

// The steps between two pieces of writing, told in one line that opens to them.
function steps(run) {
  if (run.length < 2) return run.map(partCard).join('');
  const tools = run.filter((part) => part.tool).map((part) => part.tool);
  const of = (...verbs) => tools.filter((tool) => verbs.includes(tool.verb));
  const edited = [...new Set(of('Update', 'Write').map((tool) => tool.target))];
  const said = [
    edited.length && `edited ${edited.length === 1 ? leaf(edited[0]) || 'a file' : `${edited.length} files`}`,
    of('Read').length && `read ${many(of('Read').length, 'a file', 'files')}`,
    of('Search', 'Find').length && 'searched code',
    of('Search the web', 'Fetch').length && 'searched the web',
    of('Run').length && `ran ${many(of('Run').length, 'a command', 'commands')}`,
    of('Agent').length && `used ${many(of('Agent').length, 'a helper agent', 'helper agents')}`
  ].filter(Boolean);
  const rest = tools.length - of('Update', 'Write', 'Read', 'Search', 'Find', 'Search the web', 'Fetch', 'Run', 'Agent').length;
  if (rest) said.push(`used ${many(rest, 'a tool', 'tools')}`);
  const failed = tools.filter((tool) => tool.failed).length;
  const running = tools.filter((tool) => !tool.done && !tool.failed && !tool.stopped).length;
  if (failed) said.push(`${failed} failed`);
  if (running) said.push(`${running} still running`);
  const line = said.join(', ') || 'thought it through';
  const total = (key) => tools.reduce((sum, tool) => sum + (tool[key] || 0), 0);
  const id = `steps-${run[0].tool?.id || run[0].id}`;
  // A command being watched stays in view.
  const open = opened.has(id) || (!closed.has(id) && tools.some((tool) => !tool.done && !tool.stopped && (tool.live !== undefined || tool.output)));
  return `<details class="cc-steps" data-tool="${escapeHtml(id)}"${open ? ' open' : ''}><summary><span>${escapeHtml(line[0].toUpperCase() + line.slice(1))}</span>${total('added') ? `<em class="add">+${total('added')}</em>` : ''}${total('removed') ? `<em class="del">−${total('removed')}</em>` : ''}${running ? '<i class="ph ph-circle-notch cc-spin"></i>' : ''}<i class="ph ph-caret-right cc-caret"></i></summary><div class="cc-steps-body">${run.map(partCard).join('')}</div></details>`;
}

// The newest to-do list of a reply, kept under it as Claude Code keeps it.
function todoCard(tool) {
  if (!tool?.lines.length) return '';
  const done = tool.lines.filter(([sign]) => sign === 'done').length;
  return `<div class="cc-files cc-tasks"><strong><i class="ph-fill ph-list-checks"></i>Tasks<small>${done} of ${tool.lines.length} done</small></strong>${tool.lines.map(([sign, text]) => `<div class="cc-todo ${sign}"><i class="${TODO[sign] || TODO.next}${sign === 'now' && busy ? ' cc-spin' : ''}"></i>${escapeHtml(text)}</div>`).join('')}</div>`;
}

function reply(message) {
  let html = '';
  let run = [];
  let todos = null;
  const runsOf = new Map(); // command -> how often it has been run in this reply
  for (const part of message.parts) {
    if (part.tool?.verb === 'Run') {
      runsOf.set(part.tool.target, (runsOf.get(part.tool.target) || 0) + 1);
      part.tool.again = runsOf.get(part.tool.target);
    }
    if (part.tool?.verb === 'Update to-dos') todos = part.tool;
    else if (part.text === undefined) run.push(part);
    else if (part.text.trim()) {
      html += `${steps(run)}<div class="reply"><div class="markdown" dir="auto">${renderMarkdown(part.text)}</div></div>`;
      run = [];
    }
  }
  const body = html + steps(run) + todoCard(todos) + filesCard(message);
  const error = message.error ? `<div class="error-card"><i class="ph-fill ph-warning-circle"></i><span>${escapeHtml(message.error)}</span></div>` : '';
  const login = /sign(ed)? ?in|log ?in|authenticat/i.test(message.error || '') ? LOGIN : '';
  return `${body}${error}${login}${message.stopped ? '<div class="stopped">Stopped</div>' : ''}`;
}

const LOGIN = '<button type="button" class="btn primary" data-cc-login><i class="ph ph-sign-in"></i> Sign in</button>';

function signIn() {
  return `<div class="empty"><h1>Sign in once</h1><p>Your browser opens, and the sign-in is remembered. ${T().about}</p><p>${LOGIN}</p>
    <p><small>Browser showed a code? Run <code>${T().command}</code> in a terminal instead.</small></p></div>`;
}

// Puts the sign-in page back as it was, ready for another try.
function signInAgain(why) {
  signInTries += 1;
  api().cancelLogin(tool);
  drawn.delete($('#ccThread'));
  renderThread();
  if (why) toast(why);
}

// The sign-in happens in the browser; this notices when it is done, or when
// the tool gave up, so the page never waits for nothing.
async function watchSignIn() {
  const turn = ++signInTries;
  for (let i = 0; i < 200 && turn === signInTries; i += 1) {
    await pause(1500);
    const state = await api().loginState(tool);
    const link = $('#ccThread [data-cc-link]');
    if (link && state?.url) {
      link.href = state.url;
      link.hidden = false;
    }
    const status = await api().status(false, tool);
    if (turn !== signInTries) return undefined;
    if (status.signedIn) {
      const arrive = await fadeOut('#ccThread');
      signedOut = false;
      renderThread();
      arrive();
      loadModels();
      return toast(`Signed in to ${T().name}.`);
    }
    if (state && !state.running) return signInAgain(state.error ? `Sign-in stopped: ${state.error}` : 'Sign-in finished, but you are not signed in. Try again.');
  }
  return turn === signInTries ? signInAgain('Sign-in timed out. Try again.') : undefined;
}

const actions = (list) => `<div class="msg-actions">${list.map(([action, icon, label]) => `<button type="button" class="act" data-cc="${action}" title="${label}"><i class="ph ${icon}"></i><span>${label}</span></button>`).join('')}</div>`;
const textOf = (message) => message.text ?? message.parts.filter((part) => part.text).map((part) => part.text).join('\n\n');

const bubble = (message, i) => (message.role === 'user'
  ? `<div class="message user" data-i="${i}"><div class="bubble" dir="auto">${escapeHtml(message.text)}</div>${actions([['edit', 'ph-pencil-simple', 'Edit'], ['copy', 'ph-copy', 'Copy']])}</div>`
  : `<div class="message assistant" data-i="${i}"><div class="cc-reply">${reply(message)}</div>${busy && i === messages.length - 1 ? ''
    : actions([['copy', 'ph-copy', 'Copy'], ...(i === messages.length - 1 ? [['retry', 'ph-arrows-clockwise', 'Try again']] : [])])}</div>`);

function renderThread() {
  const html = signedOut && !messages.length ? signIn() : messages.length ? messages.map(bubble).join('')
    : `<div class="empty"><h1>What should ${T().name} do?</h1>${folder ? '' : '<p>A new workspace is made for this chat. <b>Change</b> picks another folder.</p>'}
      <div class="suggestions">${IDEAS.map(([icon, label], i) => `<button type="button" data-idea="${i}"><i class="ph ${icon}"></i>${label}</button>`).join('')}</div></div>`;
  if (draw('#ccThread', html)) {
    addKeepButtons();
    $('#ccScroll').scrollTop = $('#ccScroll').scrollHeight;
  }
}

// Only the reply being written is redrawn, at most once a frame.
function paint() {
  if (painting) return;
  painting = requestAnimationFrame(() => {
    painting = 0;
    const scroll = $('#ccScroll');
    const bottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
    const last = $('#ccThread').lastElementChild?.querySelector('.cc-reply');
    if (last) last.innerHTML = reply(messages[messages.length - 1]);
    drawn.delete($('#ccThread'));
    addKeepButtons();
    // A box being filled stays at its newest line.
    for (const box of $('#ccThread').querySelectorAll('.cc-live, .cc-thought[open] .cc-out')) box.scrollTop = box.scrollHeight;
    if (bottom) scroll.scrollTop = scroll.scrollHeight;
  });
}

function setBusy(value) {
  busy = value;
  $('#ccSend').title = value ? 'Stop' : 'Send';
  $('#ccSend').firstElementChild.className = `ph-fill ${value ? 'ph-stop-circle' : 'ph-arrow-circle-up'}`;
  clearInterval(ticking);
  $('#ccDoing').hidden = !value;
  showQueued();
  if (!value) return;
  const run = runs.get(key);
  since = run?.since || Date.now();
  setDoing(run?.doing || undefined);
  tick();
  ticking = setInterval(tick, 1000);
}

// What is on show fades away before it is replaced. Gives back what brings the
// new content in; with motion off, or out of sight, nothing waits.
async function fadeOut(selector) {
  const el = $(selector);
  const t = document.hidden ? 0 : speed();
  if (!t) return () => {};
  const gone = el.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 6px' }], { duration: 130 * t, easing: 'ease-in', fill: 'forwards' });
  await pause(130 * t);
  return () => {
    gone.cancel();
    el.animate([{ opacity: 0, translate: '0 10px' }, { opacity: 1, translate: '0 0' }], { duration: 340 * t, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  };
}

async function openChat(id, fading = true) {
  const chat = listed().find((item) => item.id === id);
  key = chat ? keys.get(id) || id : `new-${drafts += 1}`;
  const run = runs.get(key);
  current = chat ? run?.id || (id === key && run ? null : id) : null;
  closeAside();
  resetPane();
  writing = run?.writing || null;
  attachedFiles = [];
  renderFiles();
  folder = chat ? chat.cwd : ''; // a new chat gets its own workspace
  fillOptions(chat?.model || pref('Model'), chat?.effort || pref('Effort'), pref('Mode'));
  $('#ccFork').checked = false;
  showFolder();
  renderList();
  const opening = key;
  const arrive = fading && on ? await fadeOut('#ccThread') : () => {};
  const found = run ? run.messages : chat ? await api().read(id, tool) : [];
  if (key !== opening) return arrive(); // another was opened meanwhile
  messages = found;
  setBusy(runs.has(key));
  renderThread();
  arrive();
  loadBackground();
}

async function loadChats() {
  const asked = tool;
  const found = await api().chats(asked);
  if (asked !== tool) return; // another tool was chosen meanwhile
  chats = found;
  renderList();
}

// Asked at most once in a while: it starts the tool to find out.
async function loadUsage(olderThan = 60000) {
  if (Date.now() - usedAt < olderThan) return;
  usedAt = Date.now();
  const asked = tool;
  const found = await api().usage(asked).catch(() => null);
  if (asked !== tool) return;
  used = found;
  const badge = $('#ccPlan');
  badge.hidden = !used || (!used.plan && !used.limits.length);
  if (badge.hidden) return;
  const high = used.limits.some((limit) => limit.percent >= 90);
  const short = used.limits.map((limit) => `${limit.name === '5-hour limit' ? '5h' : limit.name.toLowerCase()} ${limit.percent}%`);
  badge.innerHTML = `<i class="${high ? 'ph-fill ph-warning' : 'ph ph-gauge'}"></i>${escapeHtml([used.plan || 'API key', ...short].join(' · '))}`;
}

const resetsAt = (text) => {
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? '' : `resets ${date.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
};

async function showUsage() {
  showAside('Plan and usage', `*Asking ${T().name}…*`);
  const turn = ++asides;
  await loadUsage(5000);
  if (turn !== asides) return;
  if (!used) return showAside('Plan and usage', `${T().name} did not say. Are you signed in?`);
  showAside(used.plan || 'API key', used.limits.length ? '' : 'This sign-in has no plan limits to show.');
  if (used.limits.length) {
    $('#ccAside .markdown').innerHTML = used.limits.map((limit) => `<div class="cc-limit"><div><b>${escapeHtml(limit.name)}</b><span>${limit.percent}% used · ${escapeHtml(resetsAt(limit.resets))}</span></div>
      <div class="cc-meter"><i style="width:${Math.min(100, Math.max(0, limit.percent))}%"></i></div></div>`).join('');
  }
}

async function loadStatus(again) {
  const asked = tool;
  const status = await api().status(again, asked);
  if (asked !== tool) return;
  $('#cc').classList.toggle('missing', !status.found);
  signedOut = status.signedIn === false;
  if (!status.found) {
    draw('#ccUses', '<i class="ph ph-warning"></i>Not found');
    draw('#ccThread', `<div class="empty"><h1>${T().name} isn't on this computer</h1><p>${T().missing}</p>${installSteps(T())}</div>`);
    return;
  }
  draw('#ccUses', status.version ? `v${escapeHtml(status.version)}` : '');
  // The list of models does not wait for a sign-in.
  loadModels();
  if (signedOut) $('#ccPlan').hidden = true;
  else loadUsage();
  if (!busy) renderThread();
}

const refresh = (again) => Promise.all([loadChats(), loadStatus(again)]).catch((error) => toast(error.message));

async function chooseFolder() {
  const picked = await api().folder(tool);
  if (!picked) return;
  // A chat belongs to its folder, so another folder starts a new one.
  if (current || busy) {
    key = `new-${drafts += 1}`;
    current = null;
    messages = [];
    setBusy(false);
    renderList();
  }
  folder = picked;
  showFolder();
  renderThread();
}

// What a message is sent with, and what the tool is started with ahead of it.
const settings = () => ({
  tool, cwd: folder, id: current, chat: key, addDirs, model: $('#ccCustom').value.trim() || $('#ccModel').value,
  effort: $('#ccEffort').value || ($('#ccLean').checked ? 'low' : ''), mode: $('#ccMode').value,
  disallowed: $('#ccBlocked').value, instructions: [$('#ccExtra').value, $('#ccLean').checked ? LEAN : ''].filter(Boolean).join('\n')
});

// The folder to work in: the one on show, or else a new workspace.
async function ensureFolder() {
  if (folder) return folder;
  making ||= api().workspace(tool).finally(() => { making = null; });
  const made = await making;
  if (!folder && made) {
    folder = made;
    showFolder();
  }
  return folder;
}

// Started while the message is being typed, so the reply does not wait for it.
async function warm() {
  if (busy || signedOut || $('#ccFork').checked || !(await ensureFolder())) return;
  // Claude Code can take a while to start; last time's list is shown meanwhile.
  if (!commands.length) commands = pref('Commands') || [];
  showCommands();
  const asked = tool;
  const listed = await api().warm(settings());
  if (!listed?.length || asked !== tool) return;
  commands = listed;
  app.prefs[`${tool}Commands`] = listed;
  app.persistPrefs();
  showCommands();
}

// Claude Code only has these on its terminal screen; here the app does them.
const OWN = [['help', 'Every command'], ['resume', 'Search your chats'], ['model', 'Choose the model'], ['effort', 'Choose the effort'], ['permissions', 'Choose what it may do'],
  ['login', 'Sign in'], ['add-dir', 'Give it another folder'], ['clear', 'Start a new chat'], ['btw', 'Ask on the side, without adding to the chat', '<question>'], ['copy', 'Copy the last reply'],
  ['export', 'Save this chat as a file'], ['status', 'What is in use'], ['usage', 'Plan and how much is used'], ['memory', 'Show its project notes beside the chat'], ['diff', 'Show what changed, beside the chat'],
  ['skills', 'List skills and commands beside the chat'], ['new', 'Start a new chat'], ['exit', 'Back to the usual view']];
const RUN = {
  help: () => showAside('Commands', everyCommand().map((c) => `- **/${c.name}** ${c.about}`).join('\n')),
  btw: () => openSide(),
  copy: () => {
    const last = messages.findLast((message) => message.role === 'assistant');
    if (!last) return toast('There is no reply to copy yet.');
    navigator.clipboard.writeText(textOf(last)).then(() => toast('Copied'));
  },
  export: () => exportChat(),
  usage: () => showUsage(),
  status: () => showAside('Status', [`${T().name} ${$('#ccUses').textContent}`, `Folder: ${folder || 'a new workspace'}`, `Model: ${$('#ccModel').selectedOptions[0].text}`,
    `Effort: ${$('#ccEffort').selectedOptions[0].text}`, `Permissions: ${$('#ccMode').selectedOptions[0].text}`, `Chat: ${current || 'new'}`].map((line) => `- ${line}`).join('\n')),
  memory: () => (folder ? openFile(T().memory) : toast('This chat has no folder yet.')),
  diff: async () => {
    if (!(await ensureFolder())) return toast('A workspace folder could not be made.');
    const found = await api().diff(folder);
    if (found.error) return toast(found.error);
    setCanvasOpen(false);
    return openText('Changes', found.text ? `\`\`\`diff\n${found.text}\n\`\`\`` : 'Nothing has changed since the last commit.');
  },
  skills: async () => {
    if (!commands.length) await warm();
    setCanvasOpen(false);
    openText('Commands', everyCommand().map((c) => `- **/${c.name}** ${c.terminal ? '*(terminal)* ' : ''}${c.about}`).join('\n'));
  },
  new: () => openChat(null),
  exit: () => $('#claudeBtn').click(),
  resume: () => $('#ccSearch').focus(),
  model: () => openSelect('#ccModel'),
  effort: () => openSelect('#ccEffort'),
  permissions: () => openSelect('#ccMode'),
  login: () => signInNow(),
  'add-dir': () => $('#ccAddDir').click(),
  clear: () => openChat(null)
};
// The app's own take the place of ones that only say they need a terminal.
// Claude Code has its own /skills.
const owned = () => OWN.filter(([name]) => tool !== 'claude' || name !== 'skills');
const everyCommand = () => [...commands.filter((c) => !owned().some(([name]) => name === c.name)), ...owned().map(([name, about, hint = '']) => ({ name, about, hint }))];

function openSelect(id) {
  $(id).focus();
  try {
    $(id).showPicker();
  } catch { /* only allowed right after a key or a click */ }
}

function showAside(title, text) {
  $('#ccAside strong').textContent = title;
  $('#ccAside .markdown').innerHTML = renderMarkdown(text);
  $('#ccAside').hidden = false;
}

function closeAside() {
  asides += 1;
  $('#ccAside').hidden = true;
}

// A side question: it can be asked while the reply is still being written.
async function askOnTheSide(question, history) {
  if (!(await ensureFolder())) return { ok: false, error: 'A workspace folder could not be made.' };
  return api().aside(settings(), question, history).catch((error) => ({ ok: false, error: error.message }));
}

function sideQuestion(question) {
  $('#ccInput').value = '';
  grow();
  showCommands();
  setCanvasOpen(false);
  openSide(question);
}

function exportChat() {
  if (!messages.length) return toast('There is nothing to save yet.');
  const text = messages.map((message) => `## ${message.role === 'user' ? 'You' : T().short}\n\n${textOf(message)}`).join('\n\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
  link.download = `${tool}-chat.md`;
  link.click();
  URL.revokeObjectURL(link.href);
}

// A chip shrinks away before it goes.
async function leave(chip) {
  const t = speed();
  if (!t) return;
  const gone = chip.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.7 }], { duration: 170 * t, easing: 'ease-in', fill: 'forwards' }).finished.catch(() => {});
  // In a hidden window it never finishes, so the wait has an end.
  await Promise.race([gone, pause(200 * t)]);
}

function renderFiles() {
  $('#ccFiles').innerHTML = attachedFiles.map((file, i) => `<span class="pill" title="${escapeHtml(file.name)}"><i class="ph ${file.image ? 'ph-image' : 'ph-file-text'}"></i> ${escapeHtml(file.name)}<button type="button" data-file-at="${i}" title="Remove"><i class="ph ph-x"></i></button></span>`).join('');
}

async function attach(list) {
  for (const file of list) {
    if (attachedFiles.length >= 10) { toast('Up to ten files at a time.'); break; }
    const image = IMAGE_TYPES.includes(file.type);
    if (file.size > (image ? 5e6 : MAX_TEXT_CHARS * 4)) { toast(`${file.name} is too large.`); continue; }
    const data = image ? await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(file);
    }) : await file.text();
    if (!image && data.includes('\0')) { toast(`${file.name} is not text or a picture.`); continue; }
    attachedFiles.push({ name: file.name, type: file.type, image, data });
  }
  renderFiles();
}

async function signInNow() {
  const failed = await api().login(tool);
  if (failed) return toast(failed);
  for (const button of document.querySelectorAll('#ccThread [data-cc-login]')) {
    button.disabled = true;
    button.innerHTML = '<i class="ph ph-circle-notch cc-spin"></i> Waiting for your browser…';
    button.insertAdjacentHTML('afterend', ` <a class="btn" data-cc-link target="_blank" rel="noopener noreferrer" hidden><i class="ph ph-arrow-square-out"></i> Open sign-in page</a> <button type="button" class="btn" data-cc-cancel><i class="ph ph-x"></i> Cancel</button>`);
  }
  watchSignIn();
  return toast('Opening your browser to sign in…');
}

function matches() {
  const typed = /^\/([\w:-]*)$/.exec($('#ccInput').value)?.[1];
  if (typed === undefined) return [];
  const all = everyCommand();
  const rank = (c) => (c.name === typed ? 0 : c.name.startsWith(typed) ? 1 : 2);
  return all.filter((c) => c.name.includes(typed)).sort((a, b) => rank(a) - rank(b));
}

function showCommands() {
  const found = matches();
  marked = Math.min(marked, Math.max(0, found.length - 1));
  if (found.length) $('#ccCommands').innerHTML = found.map((c, i) => `<button type="button" role="option" class="menu-item${i === marked ? ' active' : ''}" data-command="${escapeHtml(c.name)}"><i class="ph ph-terminal"></i><span><b>/${escapeHtml(c.name)}</b> ${escapeHtml(c.hint)}<small>${c.terminal ? 'Opens in a terminal. ' : ''}${escapeHtml(c.about)}</small></span></button>`).join('');
  $('#ccCommands').classList.toggle('open', found.length > 0);
  $('#ccCommands .active')?.scrollIntoView({ block: 'nearest' });
}

function useCommand(name) {
  $('#ccInput').value = `/${name} `;
  showCommands();
  $('#ccInput').focus();
}

// Keys that move about the menu instead of the message; true when one did.
function commandKey(event) {
  const found = matches();
  if (!found.length) return false;
  const command = found[marked];
  if (event.key === 'Enter' && !event.shiftKey) {
    // One that takes words is completed first; any other is sent at once.
    if (command.hint && !RUN[command.name] && `/${command.name}` !== $('#ccInput').value) useCommand(command.name);
    else {
      $('#ccInput').value = `/${command.name}`;
      $('#ccCommands').classList.remove('open');
      return false;
    }
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') marked = (marked + (event.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length;
  else if (event.key === 'Tab') useCommand(command.name);
  else if (event.key === 'Escape') $('#ccInput').value = '';
  else return false;
  event.preventDefault();
  event.stopPropagation();
  showCommands();
  return true;
}

// A page the reply made is opened beside the chat.
function openMadePage(answer) {
  const page = answer.parts.findLast((part) => part.tool?.done && !part.tool.failed && ['Write', 'Update'].includes(part.tool.verb) && /\.(html?|svg)$/i.test(part.tool.target));
  if (page && on) openFile(page.tool.target);
}

async function openInTerminal(typed) {
  if (!(await ensureFolder())) return toast('A workspace folder could not be made.');
  const failed = await api().terminal(settings(), typed);
  return toast(failed || `Opened ${typed.split(' ')[0]} in ${T().name}'s terminal.`);
}

// Claude Code says itself when a command is only for its terminal, whatever
// version it is, so such a command is opened there and remembered.
async function sentToTerminal(prompt, answer) {
  const name = /^\/([\w-]+)/.exec(prompt)?.[1];
  if (!name || textOf(answer).trim().replace(/\.$/, '') !== `/${name} isn't available in this environment`) return;
  answer.parts = [{ text: `/${name} works only in Claude Code's terminal, so it was opened there.` }];
  const known = commands.find((command) => command.name === name);
  if (known) known.terminal = true;
  else commands.push({ name, about: '', hint: '', terminal: true });
  app.prefs.claudeCommands = commands;
  app.persistPrefs();
  renderThread();
  await openInTerminal(prompt);
}

// What is typed for the app itself, not for Claude: true when it was handled.
function ownCommand(prompt) {
  // /model opus and /effort high move the dropdowns, so they stay chosen.
  const set = /^\/(model|effort)\s+(\S+)$/.exec(prompt);
  const own = /^\/([\w-]+)$/.exec(prompt)?.[1];
  const name = /^\/([\w:-]+)(?=\s|$)/.exec(prompt)?.[1];
  // A command Codex or Antigravity added since is theirs to run, so it opens there.
  const newer = tool !== 'claude' && name && commands.length && !commands.some((c) => c.name === name);
  const screen = (newer || commands.some((c) => c.terminal && c.name === name)) && !Object.hasOwn(RUN, name);
  if (!set && !screen && !(own && Object.hasOwn(RUN, own))) return false;
  $('#ccInput').value = '';
  grow();
  showCommands();
  if (screen) {
    openInTerminal(prompt);
    return true;
  }
  if (!set) {
    RUN[own]();
    return true;
  }
  const [, what, value] = set;
  const select = $(what === 'model' ? '#ccModel' : '#ccEffort');
  const option = [...select.options].find((item) => item.value === value.toLowerCase());
  if (!option && what === 'effort') toast('No effort of that name.');
  else {
    if (option) select.value = option.value;
    if (what === 'model') $('#ccCustom').value = option ? '' : value;
    toast(`${what === 'model' ? 'Model' : 'Effort'} set to ${option?.text || value}.`);
  }
  return true;
}

const queued = new Map(); // chat key -> the message that waits for its reply to end

function queueMessage() {
  const text = $('#ccInput').value.trim();
  if (!text) return;
  queued.set(key, [queued.get(key), text].filter(Boolean).join('\n\n'));
  $('#ccInput').value = '';
  grow();
  showQueued();
}

function showQueued() {
  const held = queued.get(key);
  $('#ccQueued').hidden = !held;
  if (!held) return;
  $('#ccQueued span').textContent = `${busy ? 'Queued' : 'Not sent'}: ${held}`;
  $('#ccQueuedSend').hidden = busy;
}

// Sends what waited, unless something else has been typed meanwhile.
function sendQueued() {
  const held = queued.get(key);
  if (!held || busy || $('#ccInput').value.trim()) return;
  queued.delete(key);
  $('#ccInput').value = held;
  showQueued();
  send();
}

// From a click on a "reply ready" notification.
export function openClaude(id) {
  if (!on) $('#claudeBtn').click();
  openChat(id);
}

async function send() {
  const side = /^\/btw\s+([\s\S]+)/.exec($('#ccInput').value.trim());
  if (side) return sideQuestion(side[1]);
  if (busy) return api().stop(key);
  let prompt = $('#ccInput').value.trim();
  if (!prompt && attachedFiles.length) prompt = 'Look at the attached files.';
  if (!prompt) return;
  if (ownCommand(prompt)) return;
  const at = key;
  if (!(await ensureFolder())) return toast('A workspace folder could not be made. Choose one with Change.');
  if (key !== at) return; // another chat was opened meanwhile
  // Enter may have been pressed twice meanwhile.
  prompt = $('#ccInput').value.trim() || (attachedFiles.length ? prompt : '');
  if (busy || !prompt) return;
  const files = attachedFiles;
  attachedFiles = [];
  renderFiles();
  const answer = { role: 'assistant', parts: [] };
  messages.push({ role: 'user', text: files.length ? `${prompt}\n\n${files.map((file) => `[${file.name}]`).join(' ')}` : prompt }, answer);
  $('#ccInput').value = '';
  grow();
  showCommands();
  const run = { key, id: current, tool, folder, messages, since: Date.now(), doing: null, writing: null };
  runs.set(key, run);
  setBusy(true);
  renderList();
  renderThread();
  const began = run.since - 50;
  let result;
  try {
    result = await api().send({ ...settings(), prompt, files, fork: $('#ccFork').checked });
  } catch (error) {
    result = { ok: false, error: error.message };
  }
  if (result?.id) {
    run.id = result.id;
    keys.set(result.id, run.key);
  }
  for (const part of answer.parts) if (part.tool && !part.tool.done) part.tool.stopped = true;
  if (result?.stopped) answer.stopped = true;
  else if (!result?.ok) answer.error = result?.error || `${TOOLS[run.tool].name} did not answer.`;
  answer.files = await api().made(run.folder, began);
  runs.delete(run.key);
  if (!result?.stopped) {
    const said = answer.error || answer.parts.map((part) => part.text || '').join(' ');
    window.omni?.notify(TOOLS[run.tool].name, said.replace(/[#*`>]/g, ''), `claude:${run.id || run.key}`);
  }
  // Another chat may be on show by now; its view is left as it is.
  if (key === run.key) {
    $('#ccFork').checked = false;
    current = run.id || current;
    setBusy(false);
    renderThread();
    openMadePage(answer);
    if (tool === 'claude') await sentToTerminal(prompt, answer);
    if (result?.ok && !result.stopped) sendQueued();
  } else toast(`${TOOLS[run.tool].name} finished in another chat.`);
  loadBackground();
  loadUsage(30000);
  await loadChats();
}

// For the workspace panel: the folder of the chat on show, and its text box.
export const claudeFolder = async () => (await ensureFolder()) || '';
export function composeClaude(text) {
  $('#ccInput').value = text;
  grow();
  $('#ccInput').focus();
}

// A file Claude wrote is opened in the linked editor, as in Code mode.
async function openInEditor(path) {
  const editor = app.prefs.linkedEditor;
  if (!editor || !path || !window.omni.files) return;
  await window.omni.files.use(folder);
  await window.omni.files.openIn(editor, [path]);
}

function heard(event) {
  const run = runs.get(event.chat);
  const answer = run?.messages.at(-1);
  if (answer?.role !== 'assistant') return;
  const shown = run.key === key;
  if (event.type === 'start') {
    run.id = event.id;
    keys.set(event.id, run.key);
    if (shown) current = event.id;
    return run.tool === tool ? loadChats() : undefined;
  }
  if (event.type === 'doing') {
    run.doing = event;
    return shown ? setDoing(event) : undefined;
  }
  if (event.type === 'thought') {
    const last = answer.parts[answer.parts.length - 1];
    if (last?.thought !== undefined) last.thought += event.text;
    else answer.parts.push({ thought: event.text, id: `thought-${thoughts += 1}` });
  } else if (event.type === 'text') {
    const last = answer.parts[answer.parts.length - 1];
    if (last?.text !== undefined) last.text += event.text;
    else answer.parts.push({ text: event.text });
  } else if (event.type === 'tool') {
    time(event.tool);
    if (['Write', 'Update'].includes(event.tool.verb)) {
      run.writing = event.tool;
      if (shown) {
        writing = event.tool;
        updateLive(writing);
      }
    }
    // Sent once when it starts and again with its answer.
    const at = answer.parts.findIndex((part) => part.tool?.id === event.tool.id);
    if (shown && event.tool.done && !event.tool.failed && ['Write', 'Update'].includes(event.tool.verb)) openInEditor(event.tool.target);
    if (at < 0) answer.parts.push({ tool: event.tool });
    else answer.parts[at] = { tool: event.tool };
  }
  if (shown) paint();
}

function grow() {
  const input = $('#ccInput');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const speed = () => (document.documentElement.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches
  ? 0 : Number(getComputedStyle(document.documentElement).getPropertyValue('--t')) || 1);
// What changes between the two views. The player and the sidebar foot stay put.
const moving = () => [...document.querySelectorAll('.main > *, .sidebar-inner > :not(.spotify, .sidebar-foot)')].filter((el) => el.offsetParent !== null);
const fade = (frames, ms, extra) => moving().map((el) => el.animate(frames, { duration: ms, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', ...extra }));

function swap() {
  // What was open beside one view does not belong to the other.
  setCanvasOpen(false);
  // Entrance animations would all start again each time a view comes back.
  document.body.classList.add('switched');
  document.querySelectorAll('.message.enter').forEach((el) => el.classList.remove('enter'));
  document.body.classList.toggle('claude', on);
  if (!on) {
    window.omni.files?.use("");
    app.back();
  }
}

const EXTENSIONS = { javascript: 'js', typescript: 'ts', python: 'py', markdown: 'md', bash: 'sh', shell: 'sh', powershell: 'ps1', 'c++': 'cpp', csharp: 'cs', rust: 'rs', ruby: 'rb' };

// Every block of code in a reply can go into the workspace as a file.
function addKeepButtons() {
  for (const copy of $('#ccThread').querySelectorAll('.code-block [data-action="copy"]')) {
    if (copy.parentElement.querySelector('[data-keep]')) continue;
    copy.insertAdjacentHTML('beforebegin', '<button class="act" type="button" data-keep title="Name it and save it to the workspace"><i class="ph ph-floppy-disk"></i><span>Save</span></button>');
  }
}

async function keepBlock(block) {
  if (!(await ensureFolder())) return toast('A workspace folder could not be made.');
  const language = String(block.dataset.lang || '').toLowerCase();
  const extension = EXTENSIONS[language] || (/^[a-z0-9]{1,8}$/.test(language) ? language : 'txt');
  setCanvasOpen(false);
  openDraft(folder, `snippet.${extension}`, block.querySelector('code').textContent);
}

// The buttons on a block of code do what they do in the regular chat.
function codeAction(event) {
  const button = event.target.closest('.code-block [data-action], .code-block [data-keep]');
  if (!button) return;
  if (button.dataset.keep !== undefined) return keepBlock(button.closest('.code-block'));
  const block = button.closest('.code-block');
  const code = block.querySelector('code').textContent;
  const { action } = button.dataset;
  if (action === 'copy') navigator.clipboard.writeText(code).then(() => toast('Copied'));
  else if (action === 'canvas') openCanvas(code, block.dataset.lang);
  else if (action === 'run') runInWindow(code, block.dataset.lang);
  else if (action === 'preview') app.preview(button);
}

// The old view fades out, the new one is filled in, then it fades in.
async function show(value, at = true) {
  if (on === value) return;
  on = value;
  const turn = ++switching;
  $('#claudeBtn').setAttribute('aria-pressed', String(on));
  $('#claudeBtn').classList.toggle('active', on);
  $('#claudeBtn i').className = `${on ? 'ph-fill' : 'ph'} ${T().icon}`;
  const t = at && !document.hidden ? speed() : 0;
  const ready = on ? refresh() : null;
  let leaving = [];
  if (t) {
    leaving = fade([{ opacity: 1 }, { opacity: 0, translate: '0 6px' }], 120 * t, { fill: 'forwards' });
    // The chats are waited for a little, so they do not pop in afterwards.
    await Promise.all([pause(120 * t), ready && Promise.race([ready, pause(350)])]);
    if (turn !== switching) return leaving.forEach((animation) => animation.cancel());
  }
  swap();
  leaving.forEach((animation) => animation.cancel());
  if (t) fade([{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], 320 * t, { fill: 'backwards' });
}

// Called whenever Chat or Code is chosen.
export function syncClaude(mode) {
  const button = $('#claudeBtn');
  if (!button) return;
  $('#claudeSwitch').hidden = mode !== 'code';
  // At once: the page behind lays itself out for Chat straight away.
  if (mode !== 'code') {
    showPicker(false);
    show(false, false);
  }
}

// The pane's buttons, the side card's close, and the ways files are attached.
function listenForPanels() {
  $('#ccMoreBtn').addEventListener('click', () => {
    const open = $('#ccMore').classList.toggle('open');
    $('#ccMoreBtn').setAttribute('aria-expanded', String(open));
  });
  $('#ccSideBtn').addEventListener('click', togglePane);
  $('#ccBg').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-end]');
    if (!button) return;
    if (!(await api().stopBackground(current, button.dataset.end, tool))) toast('It could not be stopped.');
    loadBackground();
  });
  $('#ccDoing button').addEventListener('click', () => (writing ? openLive(writing) : toast('Nothing has been written yet.')));
  $('#ccAsideClose').addEventListener('click', closeAside);
  $('#ccPlan').addEventListener('click', showUsage);
  $('#ccAttach').addEventListener('click', () => $('#ccPick').click());
  $('#ccPick').addEventListener('change', (event) => {
    attach([...event.target.files]);
    event.target.value = '';
  });
  $('#ccFiles').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-file-at]');
    if (!button) return;
    const file = attachedFiles[button.dataset.fileAt];
    await leave(button.parentElement);
    attachedFiles = attachedFiles.filter((item) => item !== file);
    renderFiles();
  });
  $('#cc').addEventListener('dragover', (event) => event.preventDefault());
  $('#cc').addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    attach([...event.dataTransfer.files]);
  });
  $('#ccInput').addEventListener('paste', (event) => {
    if (!event.clipboardData.files.length) return;
    event.preventDefault();
    attach([...event.clipboardData.files]);
  });
}

export function initClaudeCode(host) {
  if (!api()) return;
  app = host;
  tool = Object.hasOwn(TOOLS, app.prefs.codeTool) ? app.prefs.codeTool : 'claude';
  build();
  initPane({ prefs: app.prefs, persistPrefs: app.persistPrefs, leave, ask: askOnTheSide, save: (request) => api().save(request), reveal: showInFolder, open: openOutside });
  fillOptions();
  brand();
  showFolder();
  api().onEvent(heard);
  // Kept, so the app opens next time where it was left.
  const remember = (value) => {
    app.prefs.claudeOn = value;
    app.persistPrefs();
    show(value);
  };
  $('#claudeBtn').addEventListener('click', () => remember(!on));
  // Choosing Chat or Code, even the one already lit, leaves this view.
  $('#appMode').addEventListener('click', (event) => {
    const chosen = event.target.closest('[data-appmode]');
    if (!chosen) return;
    if (on) remember(false);
    showPicker(false);
  });
  $('#toolCaret').addEventListener('click', () => showPicker($('#toolPop').hidden));
  $('#toolPop').addEventListener('click', async (event) => {
    const item = event.target.closest('[data-tool-pick]');
    if (!item) return;
    showPicker(false);
    if (!on) {
      await setTool(item.dataset.toolPick);
      return remember(true);
    }
    if (item.dataset.toolPick === tool) return undefined;
    const t = speed();
    const leaving = t ? fade([{ opacity: 1 }, { opacity: 0, translate: '0 6px' }], 120 * t, { fill: 'forwards' }) : [];
    if (t) await pause(120 * t);
    await setTool(item.dataset.toolPick);
    const ready = refresh();
    if (t) await Promise.race([ready, pause(350)]);
    leaving.forEach((animation) => animation.cancel());
    if (t) fade([{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], 320 * t, { fill: 'backwards' });
    return undefined;
  });
  // A click elsewhere, or Escape, leaves the usual Code view.
  window.addEventListener('pointerdown', (event) => {
    if (!$('#toolPop').hidden && !event.target.closest('#toolPop, #appMode, #toolCaret')) showPicker(false);
  }, true);
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || $('#toolPop').hidden) return;
    event.stopPropagation();
    showPicker(false);
  }, true);
  // Folding a change away, or open, is kept while the reply is redrawn.
  $('#ccThread').addEventListener('toggle', (event) => {
    const id = event.target.dataset?.tool;
    if (!id) return;
    (event.target.open ? opened : closed).add(id);
    (event.target.open ? closed : opened).delete(id);
  }, true);
  // Fetched as the pointer arrives, so the view opens already filled.
  $('#claudeBtn').addEventListener('pointerenter', () => { if (!on && !busy) refresh(); });
  $('#ccNew').addEventListener('click', () => openChat(null));
  $('#ccModel').addEventListener('pointerdown', () => loadModels(1));
  // The arrows turn once for each look.
  $('#ccRefresh').addEventListener('click', () => {
    const t = speed();
    if (t) $('#ccRefresh i').animate([{ rotate: '0deg' }, { rotate: '360deg' }], { duration: 600 * t, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  });
  $('#ccRefresh').addEventListener('click', () => refresh(true));
  $('#ccSearch').addEventListener('input', renderList);
  $('#ccList').addEventListener('click', (event) => {
    const row = event.target.closest('[data-chat]');
    if (row) openChat(row.dataset.chat);
  });
  $('#ccChange').addEventListener('click', chooseFolder);
  $('#ccSend').addEventListener('click', send);
  $('#ccQueuedSend').addEventListener('click', sendQueued);
  $('#ccQueuedRemove').addEventListener('click', () => {
    queued.delete(key);
    showQueued();
  });
  $('#ccInput').addEventListener('input', () => {
    grow();
    showCommands();
    if ($('#ccInput').value.startsWith('/') && !commands.length) warm();
  });
  $('#ccInput').addEventListener('focus', warm);
  $('#ccCommands').addEventListener('click', (event) => {
    const row = event.target.closest('[data-command]');
    if (row) useCommand(row.dataset.command);
  });
  $('#ccInput').addEventListener('keydown', (event) => {
    if (commandKey(event)) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      // While it is working, a message waits for the reply to end.
      if (!busy || $('#ccInput').value.startsWith('/btw ')) send();
      else queueMessage();
    }
  });
  listenForPanels();
  $('#ccLean').checked = !!app.prefs.leanUsage;
  $('#ccLean').addEventListener('change', (event) => {
    app.prefs.leanUsage = event.target.checked;
    app.persistPrefs();
  });
  for (const [id, name] of [['#ccModel', 'Model'], ['#ccEffort', 'Effort'], ['#ccMode', 'Mode']]) {
    $(id).addEventListener('change', (event) => {
      // Full access is chosen afresh each time the app is opened.
      if (event.target.value === 'bypassPermissions') return;
      app.prefs[`${tool}${name}`] = event.target.value;
      app.persistPrefs();
    });
  }
  $('#ccAddDir').addEventListener('click', async () => {
    const picked = await api().folder(tool);
    if (picked && !addDirs.includes(picked)) addDirs.push(picked);
    $('#ccDirs').innerHTML = addDirs.map((dir, i) => `<span class="pill" title="${escapeHtml(dir)}">${escapeHtml(leaf(dir))}<button type="button" data-dir="${i}" title="Remove"><i class="ph ph-x"></i></button></span>`).join('');
  });
  $('#ccDirs').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-dir]');
    if (!button) return;
    const dir = addDirs[button.dataset.dir];
    await leave(button.parentElement);
    if (addDirs.includes(dir)) addDirs.splice(addDirs.indexOf(dir), 1);
    button.parentElement.remove();
    [...$('#ccDirs').querySelectorAll('[data-dir]')].forEach((item, i) => { item.dataset.dir = i; });
  });
  $('#ccThread').addEventListener('click', async (event) => {
    if (event.target.closest('[data-live]')) {
      event.preventDefault();
      return writing && openLive(writing);
    }
    const file = event.target.closest('[data-file], [data-reveal]');
    if (file) {
      event.preventDefault(); // the card does not fold
      return file.dataset.reveal ? showInFolder(folder, file.dataset.reveal) : openFile(file.dataset.file);
    }
    // A link to a file of the folder opens beside the chat; web links open as usual.
    const link = event.target.closest('a[href]')?.getAttribute('href');
    if (link && !/^([a-z][a-z0-9+.-]+:|#)/i.test(link)) {
      event.preventDefault();
      return openFile(decodeURIComponent(link.split('#')[0]).replace(/:\d+$/, ''));
    }
    const idea = event.target.closest('[data-idea]');
    if (idea) {
      $('#ccInput').value = IDEAS[idea.dataset.idea][2];
      grow();
      return $('#ccInput').focus();
    }
    if (event.target.closest('[data-cc-login]')) return signInNow();
    if (event.target.closest('[data-cc-cancel]')) return signInAgain();
    if (event.target.closest('[data-cc-again]')) return refresh(true);
    if (event.target.closest('[data-cc-setup]')) return navigator.clipboard.writeText($('#ccThread .cc-setup').textContent).then(() => toast('Copied'));
    const act = event.target.closest('[data-cc]');
    if (act) {
      const at = Number(act.closest('.message').dataset.i);
      if (act.dataset.cc === 'copy') return navigator.clipboard.writeText(textOf(messages[at])).then(() => toast('Copied'));
      if (busy) return toast('Wait for the reply, or stop it first.');
      const asked = act.dataset.cc === 'edit' ? messages[at] : messages.slice(0, at).findLast((message) => message.role === 'user');
      if (!asked) return;
      $('#ccInput').value = asked.text;
      grow();
      return act.dataset.cc === 'retry' ? send() : $('#ccInput').focus();
    }
    codeAction(event);
  });
  // The shortcuts for the chat behind this view would act out of sight.
  $('#ccAside').addEventListener('click', codeAction);
  window.addEventListener('keydown', (event) => {
    if (!on) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      event.stopPropagation();
      openChat(null);
    } else if (event.key === 'Escape' && busy) {
      event.stopPropagation();
      api().stop(key);
    }
  }, true);
  syncClaude(app.prefs.mode);
  if (app.prefs.mode === 'code' && app.prefs.claudeOn) show(true, false);
}
