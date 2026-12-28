'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omni', {
  platform: process.platform,
  nimHost: process.argv.find((arg) => arg.startsWith('--omni-nim='))?.slice('--omni-nim='.length),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  togglePin: () => ipcRenderer.invoke('window:toggle-pin'),
  close: () => ipcRenderer.invoke('window:close'),
  version: () => ipcRenderer.invoke('app:version'),
  setSize: (size, scale) => ipcRenderer.invoke('window:size', size, scale),
  spotify: {
    state: () => ipcRenderer.invoke('spotify:state'),
    control: (action, seconds) => ipcRenderer.invoke('spotify:control', action, seconds),
    cover: () => ipcRenderer.invoke('spotify:cover'),
    listen: () => ipcRenderer.invoke('spotify:listen')
  },
  keyring: {
    status: () => ipcRenderer.invoke('keyring:status'),
    install: () => ipcRenderer.invoke('keyring:install')
  },
  files: {
    list: () => ipcRenderer.invoke('files:list'),
    use: (folder) => ipcRenderer.invoke('files:use', folder),
    read: (name) => ipcRenderer.invoke('files:read', name),
    write: (name, text, changed) => ipcRenderer.invoke('files:write', name, text, changed),
    editors: () => ipcRenderer.invoke('files:editors'),
    openIn: (editor, files) => ipcRenderer.invoke('files:open', editor, files),
    onChange: (listener) => ipcRenderer.on('files:changed', () => listener())
  },
  configure: (options) => ipcRenderer.invoke('app:configure', options),
  signInWithBrowser: () => ipcRenderer.invoke('auth:browser'),
  keys: {
    set: (name, value, base) => ipcRenderer.sendSync('keys:set', name, value, base),
    // Written by the main process: readable keys never come to the page.
    saveBackup: (text) => ipcRenderer.invoke('backup:save', text)
  },
  code: {
    run: (lang, code, kind) => ipcRenderer.invoke('code:run', { lang, code, kind }),
    external: (lang, code, kind) => ipcRenderer.invoke('code:external', { lang, code, kind }),
    download: (lang) => ipcRenderer.invoke('code:download', lang),
    stop: () => ipcRenderer.invoke('code:stop'),
    input: (text) => ipcRenderer.invoke('code:input', text),
    endInput: () => ipcRenderer.invoke('code:end'),
    onOutput: (listener) => ipcRenderer.on('code:output', (_event, text) => listener(text)),
    onProgress: (listener) => ipcRenderer.on('code:progress', (_event, text) => listener(text))
  },
  claude: {
    status: (again, tool) => ipcRenderer.invoke('claude:status', again === true, tool),
    chats: (tool) => ipcRenderer.invoke('claude:chats', tool),
    read: (id, tool) => ipcRenderer.invoke('claude:read', id, tool),
    models: (tool) => ipcRenderer.invoke('claude:models', tool),
    background: (id, tool) => ipcRenderer.invoke('claude:background', id, tool),
    stopBackground: (id, processId, tool) => ipcRenderer.invoke('claude:background-stop', id, processId, tool),
    diff: (cwd) => ipcRenderer.invoke('claude:diff', cwd),
    folder: (tool) => ipcRenderer.invoke('claude:folder', tool),
    workspace: (tool) => ipcRenderer.invoke('claude:workspace', tool),
    send: (options) => ipcRenderer.invoke('claude:send', options),
    stop: (chat) => ipcRenderer.invoke('claude:stop', chat),
    warm: (options) => ipcRenderer.invoke('claude:warm', options),
    usage: (tool) => ipcRenderer.invoke('claude:usage', tool),
    terminal: (options, command) => ipcRenderer.invoke('claude:terminal', options, command),
    aside: (options, question, history) => ipcRenderer.invoke('claude:aside', options, question, history),
    file: (cwd, name) => ipcRenderer.invoke('claude:file', cwd, name),
    reveal: (cwd, name) => ipcRenderer.invoke('claude:reveal', cwd, name),
    open: (cwd, name) => ipcRenderer.invoke('claude:open', cwd, name),
    made: (cwd, since) => ipcRenderer.invoke('claude:made', cwd, since),
    save: (request) => ipcRenderer.invoke('claude:save', request),
    login: (tool) => ipcRenderer.invoke('claude:login', tool),
    loginState: (tool) => ipcRenderer.invoke('claude:login-state', tool),
    cancelLogin: (tool) => ipcRenderer.invoke('claude:login-cancel', tool),
    onEvent: (listener) => ipcRenderer.on('claude:event', (_event, data) => listener(data))
  },
  agent: {
    info: () => ipcRenderer.invoke('agent:info'),
    list: (kind) => ipcRenderer.invoke('agent:list', kind),
    call: (name, args, kind, chat) => ipcRenderer.invoke('agent:call', name, args, kind, chat),
    cancel: (chat) => ipcRenderer.invoke('agent:cancel', chat),
    undo: (id) => ipcRenderer.invoke('agent:undo', id),
    set: (change) => ipcRenderer.invoke('agent:set', change),
    pickWorkspace: () => ipcRenderer.invoke('agent:workspace')
  },
  notify: (title, body, chat) => ipcRenderer.invoke('app:notify', title, body, chat),
  onOpenChat: (callback) => { ipcRenderer.on('app:open-chat', (_event, id) => callback(id)); },
  backup: {
    folder: (action) => ipcRenderer.invoke('backup:folder', action),
    auto: (text) => ipcRenderer.invoke('backup:auto', text)
  },
  ollamaLibrary: () => ipcRenderer.invoke('ollama:library'),
  ollama: {
    status: () => ipcRenderer.invoke('ollama:status'),
    start: () => ipcRenderer.invoke('ollama:start'),
    setup: () => ipcRenderer.invoke('ollama:setup'),
    cancel: () => ipcRenderer.invoke('ollama:cancel'),
    onProgress: (listener) => ipcRenderer.on('ollama:progress', (_event, text) => listener(text))
  },
  voice: {
    status: (model) => ipcRenderer.invoke('voice:status', model),
    setup: (model) => ipcRenderer.invoke('voice:setup', model),
    transcribe: (model, audio) => ipcRenderer.invoke('voice:transcribe', model, audio),
    onProgress: (listener) => {
      ipcRenderer.removeAllListeners('voice:progress');
      ipcRenderer.on('voice:progress', (_event, percent) => listener(percent));
    }
  },
  onPropose: (show, done) => {
    ipcRenderer.on('file:propose', (_event, file) => show(file));
    ipcRenderer.on('file:done', () => done());
  },
  answerProposal: (id, yes) => ipcRenderer.invoke('file:answer', id, yes),
  onClosing: (callback) => { ipcRenderer.on('app:closing', () => callback()); },
  answerClose: (choice) => ipcRenderer.invoke('app:close-answer', choice),
  onAsk: (callback) => { ipcRenderer.on('ask:selection', (_event, data) => callback(data)); },
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateProgress: (callback) => { ipcRenderer.on('update:progress', (_event, percent) => callback(Number(percent))); },
  onMaximizeChange: (callback) => {
    ipcRenderer.on('window:maximized', (_event, maximized) => callback(Boolean(maximized)));
  }
});
