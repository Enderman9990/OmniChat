// The pane beside a Claude Code chat: tabs for files, for what is being written
// and for side chats, with an edge that is dragged to share out the window.
import { $, escapeHtml, toast } from './dom.js';
import { renderMarkdown } from './markdown.js';

const PREVIEWED = /\.(html?|svg|md)$/i;
const ICON = { file: 'ph-file-text', live: 'ph-pencil-simple', side: 'ph-chats-circle', text: 'ph-git-diff' };
let host = null; // { prefs, persistPrefs, ask(question, history), save(request), leave(element) }
let tabs = [];
let selected = null;
let count = 0;

const current = () => tabs.find((tab) => tab.id === selected);
export const paneOpen = () => $('#ccPane').classList.contains('open');

function setOpen(open) {
  $('#ccPane').classList.toggle('open', open);
  $('#ccPane').inert = !open;
}

function renderTabs() {
  $('#ccTabs').innerHTML = tabs.map((tab) => `<div class="cc-tab${tab.id === selected ? ' active' : ''}" data-tab="${tab.id}">
    <button type="button" role="tab" aria-selected="${tab.id === selected}" title="${escapeHtml(tab.path || tab.name || tab.title)}"><i class="${tab.id === selected ? 'ph-fill' : 'ph'} ${ICON[tab.kind]}"></i><span>${escapeHtml(tab.title)}</span></button>
    <button type="button" class="cc-tab-close" title="Close tab"><i class="ph ph-x"></i></button></div>`).join('');
}

const leaf = (name) => String(name).split(/[\\/]/).filter(Boolean).pop() || 'file';
const unsaved = (tab) => tab.kind === 'file' && (tab.saved === null || tab.draft !== tab.saved || tab.name !== tab.rel);
const titled = (tab) => (tab.title = `${leaf(tab.name)}${unsaved(tab) ? ' •' : ''}`);

// A page or a document can be seen as it looks; its text can always be edited.
// Where the file is, and opening it in whatever this computer uses for it.
const WHERE = '<button type="button" class="act" data-reveal title="Show the file in its folder"><i class="ph ph-folder-open"></i><span>Show in folder</span></button><button type="button" class="act" data-openwith title="Open with this computer\'s own program"><i class="ph ph-arrow-square-out"></i><span>Open</span></button>';
const sized = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

// A file that is not text: a picture or a sound is shown, anything else is described.
function viewBody(tab) {
  const tag = tab.type?.split('/')[0];
  const shown = tag === 'image' ? '<img class="cc-media" alt="">' : tag ? `<${tag} class="cc-media" controls></${tag}>`
    : `<div class="cc-nofile"><i class="ph ${tab.folder ? 'ph-folder' : 'ph-file'}"></i><b></b><span></span><p>This cannot be shown here. Show it in its folder, or open it with a program on this computer.</p></div>`;
  $('#ccPaneBody').innerHTML = `<div class="cc-pane-tools"><span class="cc-space"></span>${WHERE}</div>${shown}`;
  if (tab.data) {
    $('#ccPaneBody .cc-media').src = tab.data;
    return;
  }
  $('#ccPaneBody .cc-nofile b').textContent = leaf(tab.name);
  $('#ccPaneBody .cc-nofile span').textContent = `${tab.folder ? 'Folder' : sized(tab.size)} · ${tab.path}`;
}

function fileBody(tab) {
  const both = PREVIEWED.test(tab.name);
  const looks = both && tab.view !== 'code';
  const switcher = both ? `<button type="button" class="act${looks ? ' on' : ''}" data-view="preview"><i class="ph ph-play"></i><span>Preview</span></button><button type="button" class="act${looks ? '' : ' on'}" data-view="code"><i class="ph ph-code"></i><span>Code</span></button>` : '';
  const content = !looks ? '<textarea class="cc-code cc-edit" spellcheck="false" aria-label="File text"></textarea>'
    : /\.md$/i.test(tab.name) ? `<div class="markdown cc-doc">${renderMarkdown(tab.draft)}</div>` : '';
  $('#ccPaneBody').innerHTML = `<div class="cc-pane-tools"><input class="cc-name" spellcheck="false" aria-label="File name" title="Name in the chat's folder; change it to rename">
    <button type="button" class="act" data-save title="Save to the workspace (Ctrl+S)"${unsaved(tab) ? '' : ' disabled'}><i class="ph ph-floppy-disk"></i><span>Save</span></button></div>
    <div class="cc-pane-tools">${switcher}<span class="cc-space"></span>${tab.saved === null ? '' : WHERE}<button type="button" class="act" data-copy><i class="ph ph-copy"></i><span>Copy</span></button></div>${content}`;
  $('#ccPaneBody .cc-name').value = tab.name;
  if (!looks) $('#ccPaneBody .cc-edit').value = tab.draft;
  if (content) return;
  // A page runs shut off from the app, as the chat's own preview does.
  const frame = document.createElement('iframe');
  frame.className = 'cc-frame';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.title = 'Preview';
  frame.addEventListener('load', () => frame.contentWindow.postMessage(tab.draft, '*'), { once: true });
  frame.src = '/preview.html';
  $('#ccPaneBody').appendChild(frame);
}

function edited(tab) {
  tab.force = false;
  tab.discard = false;
  titled(tab);
  renderTabs();
  $('#ccPaneBody [data-save]').disabled = !unsaved(tab);
}

async function save(tab) {
  if (!unsaved(tab)) return;
  // A text box keeps plain line ends; the file keeps the kind it had.
  const text = tab.saved?.includes('\r\n') ? tab.draft.replace(/\r?\n/g, '\r\n') : tab.draft;
  const done = await host.save({ cwd: tab.cwd, name: tab.name, from: tab.saved === null ? null : tab.rel, text, base: tab.saved, force: tab.force });
  if (done.confirm) {
    tab.force = true;
    return toast(`${done.confirm} Press Save again to replace it.`);
  }
  if (done.error) return toast(done.error);
  Object.assign(tab, { rel: done.rel, name: done.rel, path: done.path, saved: text, draft: text, force: false });
  titled(tab);
  renderTabs();
  if (selected === tab.id) renderBody();
  return toast(`Saved ${done.rel}`);
}

function liveText({ tool }) {
  if (tool.live !== undefined) return escapeHtml(tool.live);
  return tool.lines.map(([sign, text]) => `<span class="${sign === '+' ? 'add' : sign === '-' ? 'del' : ''}">${escapeHtml(`${sign} ${text}`)}</span>`).join('\n');
}

function liveBody(tab) {
  if (!$('#ccPaneBody .cc-written')) $('#ccPaneBody').innerHTML = '<div class="cc-pane-tools"><strong></strong></div><pre class="cc-code cc-written"></pre>';
  $('#ccPaneBody strong').textContent = `${tab.tool.done ? 'Wrote' : 'Writing'} ${tab.tool.target || ''}`;
  const box = $('#ccPaneBody .cc-written');
  box.innerHTML = liveText(tab);
  box.scrollTop = box.scrollHeight;
}

function sideThread(tab) {
  const thread = $('#ccPaneBody .cc-side-thread');
  thread.innerHTML = tab.history.map((turn) => `<div class="message user"><div class="bubble" dir="auto">${escapeHtml(turn.question)}</div></div>
    <div class="message assistant"><div class="markdown" dir="auto">${turn.response === null ? '<em>Thinking…</em>' : renderMarkdown(turn.response)}</div></div>`).join('')
    || '<p class="cc-none">Ask something on the side. It uses what this chat knows and is not added to it.</p>';
  thread.scrollTop = thread.scrollHeight;
}

function sideBody(tab) {
  $('#ccPaneBody').innerHTML = `<div class="cc-side-thread"></div>
    <div class="dock cc-side-dock"><textarea rows="1" placeholder="Ask on the side"></textarea><button type="button" class="send-btn" title="Send"><i class="ph-fill ph-arrow-circle-up"></i></button></div>`;
  sideThread(tab);
  $('#ccPaneBody textarea').value = tab.draft;
}

function textBody(tab) {
  $('#ccPaneBody').innerHTML = `<div class="markdown cc-doc">${renderMarkdown(tab.text)}</div>`;
}

function renderBody() {
  const tab = current();
  const body = $('#ccPaneBody');
  body.innerHTML = '';
  if (!tab) return;
  ({ file: fileBody, view: viewBody, live: liveBody, side: sideBody, text: textBody })[tab.kind](tab);
}

function select(id) {
  selected = id;
  renderTabs();
  renderBody();
}

function show(tab) {
  if (!tabs.includes(tab)) tabs.push(tab);
  select(tab.id);
  setOpen(true);
}

async function close(id, element) {
  const closing = tabs.find((tab) => tab.id === id);
  if (closing && unsaved(closing) && !closing.discard) {
    closing.discard = true;
    return toast('Not saved. Press × again to throw the changes away.');
  }
  await host.leave(element);
  const at = tabs.findIndex((tab) => tab.id === id);
  if (at < 0) return;
  tabs.splice(at, 1);
  if (id !== selected) return renderTabs();
  if (tabs.length) return select(tabs[Math.min(at, tabs.length - 1)].id);
  select(null);
  setOpen(false);
}

export function openFileTab(cwd, found) {
  if (found.text === undefined) {
    const view = tabs.find((item) => item.kind === 'view' && item.path === found.path) || { id: `tab-${count += 1}`, kind: 'view' };
    Object.assign(view, { cwd, ...found, name: found.rel, title: leaf(found.rel) });
    return show(view);
  }
  const tab = tabs.find((item) => item.kind === 'file' && item.path === found.path) || { id: `tab-${count += 1}`, kind: 'file', path: found.path };
  // Edits not yet saved are never written over by opening the file again.
  if (tab.saved === undefined || !unsaved(tab)) Object.assign(tab, { cwd, rel: found.rel, name: found.rel, saved: found.text, draft: found.text });
  titled(tab);
  show(tab);
}

// Text that is not a file yet, such as a block of code from a reply.
export function openDraft(cwd, name, text) {
  const tab = { id: `tab-${count += 1}`, kind: 'file', path: null, cwd, rel: name, name, saved: null, draft: text, view: 'code' };
  titled(tab);
  show(tab);
}

// Something the app has to show, written as markdown: a diff, the commands, usage.
export function openText(title, text) {
  const tab = tabs.find((item) => item.kind === 'text' && item.title === title) || { id: `tab-${count += 1}`, kind: 'text', title };
  tab.text = text;
  show(tab);
}

export function openLive(tool) {
  const tab = tabs.find((item) => item.kind === 'live') || { id: `tab-${count += 1}`, kind: 'live' };
  Object.assign(tab, { tool, title: (tool.target || tool.verb).split(/[\\/]/).pop() });
  show(tab);
}

// The open writing tab follows the file as it grows.
export function updateLive(tool) {
  const tab = tabs.find((item) => item.kind === 'live');
  if (!tab) return;
  const renamed = tab.tool.id !== tool.id || !tab.tool.target;
  Object.assign(tab, { tool, title: (tool.target || tool.verb).split(/[\\/]/).pop() });
  if (renamed) renderTabs();
  if (selected === tab.id) liveBody(tab);
}

async function askSide(tab, question) {
  const turn = { question, response: null };
  tab.history.push(turn);
  tab.draft = '';
  if (tab.history.length === 1) tab.title = question.slice(0, 28);
  select(tab.id);
  const answered = tab.history.slice(0, -1).filter((item) => item.response !== null && !item.failed);
  const answer = await host.ask(question, answered.map(({ question: q, response }) => ({ question: q, response })));
  turn.response = answer.ok ? answer.text : answer.error;
  turn.failed = !answer.ok;
  if (selected === tab.id && tabs.includes(tab)) sideThread(tab);
}

export function openSide(question) {
  // An unused side chat is taken again.
  const tab = tabs.find((item) => item.kind === 'side' && !item.history.length) || { id: `tab-${count += 1}`, kind: 'side', title: 'Side chat', history: [], draft: '' };
  show(tab);
  if (question) askSide(tab, question);
  else $('#ccPaneBody textarea').focus();
}

// Another chat: its tabs go, but never a file with changes not yet saved.
export function resetPane() {
  tabs = tabs.filter(unsaved);
  select(tabs[0]?.id ?? null);
  setOpen(false);
}

export const togglePane = () => {
  if (paneOpen()) setOpen(false);
  else if (tabs.length) setOpen(true);
  else openSide();
};

function setWidth(width) {
  host.prefs.claudePaneWidth = Math.round(Math.max(300, width));
  document.documentElement.style.setProperty('--cc-pane-w', `${host.prefs.claudePaneWidth}px`);
}

function listenForResize() {
  const handle = $('#ccResize');
  handle.addEventListener('pointerdown', (event) => {
    handle.setPointerCapture(event.pointerId);
    $('#ccPane').classList.add('resizing');
  });
  handle.addEventListener('pointermove', (event) => {
    // The chat keeps at least a readable width.
    const most = window.innerWidth - $('.main').getBoundingClientRect().left - 360;
    if (handle.hasPointerCapture(event.pointerId)) setWidth(Math.min(window.innerWidth - event.clientX, most));
  });
  handle.addEventListener('lostpointercapture', () => {
    $('#ccPane').classList.remove('resizing');
    host.persistPrefs();
  });
}

function sendSide() {
  const tab = current();
  const question = $('#ccPaneBody textarea').value.trim();
  if (tab && question && tab.history.at(-1)?.response !== null) askSide(tab, question);
}

function listenToBody() {
  const body = $('#ccPaneBody');
  body.addEventListener('click', (event) => {
    const view = event.target.closest('[data-view]');
    if (view) {
      current().view = view.dataset.view;
      return renderBody();
    }
    if (event.target.closest('[data-reveal]')) return host.reveal(current().cwd, current().path);
    if (event.target.closest('[data-openwith]')) return host.open(current().cwd, current().path);
    if (event.target.closest('[data-save]')) return save(current());
    if (event.target.closest('[data-copy]')) return navigator.clipboard.writeText(current().draft).then(() => toast('Copied'));
    if (event.target.closest('.send-btn')) sendSide();
  });
  body.addEventListener('input', (event) => {
    const tab = current();
    if (event.target.matches('.cc-name')) tab.name = event.target.value;
    else if (event.target.matches('textarea')) tab.draft = event.target.value;
    else return;
    if (tab.kind === 'file') edited(tab);
  });
  body.addEventListener('keydown', (event) => {
    const tab = current();
    if (tab?.kind === 'file') {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        save(tab);
      } else if (event.key === 'Enter' && event.target.matches('.cc-name')) save(tab);
      else if (event.key === 'Tab' && !event.shiftKey && event.target.matches('.cc-edit')) {
        event.preventDefault();
        document.execCommand('insertText', false, '  ');
      }
      return;
    }
    if (!event.target.matches('textarea') || event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    sendSide();
  });
}

export function initPane(options) {
  host = options;
  $('.main').insertAdjacentHTML('afterend', `<aside class="cc-pane" id="ccPane" aria-label="Side pane" inert>
    <div class="cc-resize" id="ccResize" title="Drag to resize"></div>
    <div class="cc-pane-box">
      <div class="cc-pane-head"><div class="cc-tabs" id="ccTabs" role="tablist"></div>
        <button type="button" class="icon-btn" id="ccNewSide" title="New side chat"><i class="ph ph-plus"></i></button>
        <button type="button" class="icon-btn" id="ccPaneClose" title="Close pane"><i class="ph ph-x"></i></button></div>
      <div class="cc-pane-body" id="ccPaneBody"></div>
    </div>
  </aside>`);
  setWidth(host.prefs.claudePaneWidth);
  listenForResize();
  listenToBody();
  $('#ccTabs').addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (!tab) return;
    if (event.target.closest('.cc-tab-close')) close(tab.dataset.tab, tab);
    else select(tab.dataset.tab);
  });
  $('#ccNewSide').addEventListener('click', () => openSide());
  $('#ccPaneClose').addEventListener('click', () => setOpen(false));
}
