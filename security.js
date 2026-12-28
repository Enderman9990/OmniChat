'use strict';

// The rules at the app's edges: what may leave for the browser, what a child
// process is told, what each permission mode may do, and what the page may send.

const fs = require('node:fs');
const path = require('node:path');

// A link the app may hand to the system, or null. No program schemes, no file
// paths, and no name and password tucked into the address.
function externalUrl(value) {
  const text = String(value || '');
  if (!text || text.length > 4096) return null;
  try {
    const url = new URL(text);
    if (url.protocol === 'mailto:') return url.href;
    return ['https:', 'http:'].includes(url.protocol) && url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// Variables are passed on in layers: what a program needs to run at all, then
// the names the user listed. Anything that looks like a credential stays here
// unless the user listed it and said yes to that. This limits what is inherited
// only: a program can still read sign-ins saved in files, such as ~/.aws or
// ~/.config/gh.
const BASE_ENV = new Set(('PATH PATHEXT SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC TEMP TMP TMPDIR HOME USERPROFILE HOMEDRIVE HOMEPATH APPDATA LOCALAPPDATA PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 '
  + 'COMMONPROGRAMFILES COMMONPROGRAMFILES(X86) COMMONPROGRAMW6432 ALLUSERSPROFILE PUBLIC COMPUTERNAME USERDOMAIN USERNAME USER LOGNAME SHELL LANG LANGUAGE TZ TERM DISPLAY WAYLAND_DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS '
  + 'NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE PROCESSOR_IDENTIFIER OS PSMODULEPATH HTTP_PROXY HTTPS_PROXY NO_PROXY ALL_PROXY NODE_EXTRA_CA_CERTS SSL_CERT_FILE SSL_CERT_DIR JAVA_HOME GOPATH GOROOT CARGO_HOME RUSTUP_HOME DOTNET_ROOT ANDROID_HOME NVM_DIR NVM_HOME NVM_SYMLINK').split(' '));

const SECRET = /TOKEN|SECRET|PASS|CREDENTIAL|(^|_)(API_?)?KEYS?($|_)|APIKEY|_AUTH($|_)|^(AWS|AZURE|DOCKER)_|^DATABASE_URL$|CONNECTION_?STRING/i;
const isSecret = (name) => !BASE_ENV.has(String(name).toUpperCase()) && SECRET.test(String(name));

// The names the user lets commands and code see, in Chat, Code and Claude Code
// alike. Secret-looking ones are here only after a yes (see agent.set).
let shared = [];
const share = (names) => { shared = [...names]; };
const sharedNames = () => [...shared];
const nameList = (value) => [...new Set((Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/))
  .filter((name) => /^[A-Za-z_][\w()]{0,127}$/.test(name)))].slice(0, 100);

/**
 * @param {object} [extra] set for this one process
 * @param {string[]} [allow] names the user lets through for it
 */
function childEnv(extra = {}, allow = [], source = process.env) {
  const wanted = new Set(allow.map((name) => String(name).toUpperCase()));
  const env = {};
  for (const [name, value] of Object.entries(source)) {
    const upper = name.toUpperCase();
    if (BASE_ENV.has(upper) || /^(LC|XDG)_/.test(upper) || wanted.has(upper)) env[name] = value;
  }
  return { ...env, ...extra };
}
// For commands and code: the base plus the user's list.
const commandEnv = (extra, source = process.env) => childEnv(extra, shared, source);

// Names only, for the question the user answers. Values are never shown.
function envSummary(allow = shared, source = process.env) {
  const wanted = new Set(allow.map((name) => String(name).toUpperCase()));
  const names = Object.keys(source);
  const passed = names.filter((name) => wanted.has(name.toUpperCase()));
  const kept = names.filter((name) => isSecret(name) && !wanted.has(name.toUpperCase()));
  const some = (list) => `${list.slice(0, 8).join(', ')}${list.length > 8 ? ` and ${list.length - 8} more` : ''}`;
  return [passed.length ? `Variables passed on from your list: ${some(passed)}` : 'No variables from your list are passed on.',
    kept.length ? `Secrets kept from it: ${some(kept)}` : ''].filter(Boolean).join('\n');
}

// One argument for a .cmd file, which only cmd.exe can start. A quote or a
// percent sign cannot be passed to it safely, so it is refused.
function cmdArgument(value) {
  const text = String(value);
  if (/["%\r\n]/.test(text)) throw new Error('An argument for a .cmd program cannot contain quotes, % or line breaks.');
  return `"${text.replace(/(\\+)$/, '$1$1')}"`;
}

// The program and arguments to start, never a line for a shell to take apart.
function launch(command, args = [], env = process.env, platform = process.platform) {
  const list = args.map(String);
  if (platform !== 'win32') return { file: command, args: list, options: {} };
  const found = () => {
    const extensions = path.extname(command) ? [''] : String(env.PATHEXT || env.Pathext || '.COM;.EXE;.BAT;.CMD').split(';');
    const folders = /[\\/]/.test(command) ? [''] : String(env.Path || env.PATH || '').split(';');
    for (const folder of folders) {
      for (const extension of extensions) {
        const file = folder ? path.join(folder, command + extension) : command + extension;
        if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
      }
    }
    return command;
  };
  const file = found();
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args: list, options: {} };
  return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${[file, ...list].map(cmdArgument).join(' ')}"`], options: { windowsVerbatimArguments: true } };
}

// What each mode of Chat or Code may do without asking. 'workspace' means only
// inside the workspace, and asks outside it. network is the model's own web
// search and page reading; opening a page in the browser is exec.
const SCOPES = {
  review: { read: 'workspace', write: 'ask', delete: 'ask', exec: 'ask', network: 'allow' },
  auto: { read: 'workspace', write: 'workspace', delete: 'ask', exec: 'ask', network: 'allow' },
  full: { read: 'allow', write: 'allow', delete: 'allow', exec: 'allow', network: 'allow' },
  read: { read: 'workspace', write: 'deny', delete: 'deny', exec: 'deny', network: 'allow' },
  off: { read: 'deny', write: 'deny', delete: 'deny', exec: 'deny', network: 'deny' }
};
// 'allow', 'ask' or 'deny'. An unknown mode gets the most careful one.
function decide(mode, scope, isInside = true) {
  const rule = (SCOPES[mode] || SCOPES.review)[scope] || 'ask';
  if (rule === 'workspace') return isInside ? 'allow' : 'ask';
  return rule;
}
// Files here are run by Git, editors and Claude Code by themselves, so writing
// one is as good as running a command.
const RUNS_BY_ITSELF = /(^|[\\/])\.(git|claude|vscode|idea|husky)([\\/]|$)/i;

// What the page may send with each request: s string, n number, b boolean,
// o object, a array, x anything; ? may be left out. A channel not listed here
// cannot be registered.
const CHANNELS = {
  'window:minimize': '', 'window:maximize': '', 'window:toggle-pin': '', 'window:close': '', 'window:size': 's? n?',
  'app:close-answer': 's?', 'app:version': '', 'app:notify': 's s? s?', 'app:configure': 'o',
  'file:answer': 's b', 'backup:save': 's', 'backup:folder': 's?', 'backup:auto': 's',
  'spotify:state': '', 'spotify:control': 's n?', 'spotify:cover': '', 'spotify:listen': '',
  'keyring:status': '', 'keyring:install': '', 'auth:browser': '',
  'voice:status': 's', 'voice:setup': 's', 'voice:transcribe': 's x',
  'ollama:status': '', 'ollama:start': '', 'ollama:cancel': '', 'ollama:setup': '', 'ollama:library': '',
  'agent:info': '', 'agent:list': 's?', 'agent:call': 's o? s? s?', 'agent:cancel': 's?', 'agent:undo': 's', 'agent:set': 'o', 'agent:workspace': '',
  'files:use': 's?', 'files:list': '', 'files:read': 's', 'files:write': 's s x?', 'files:editors': '', 'files:open': 's a?',
  'code:run': 'o', 'code:external': 'o', 'code:download': 's', 'code:stop': '', 'code:input': 's', 'code:end': '',
  'update:check': '', 'update:install': '',
  'claude:status': 'b? s?', 'claude:chats': 's?', 'claude:read': 's s?', 'claude:folder': 's?', 'claude:workspace': 's?', 'claude:models': 's?', 'claude:background': 's s?', 'claude:background-stop': 's s s?', 'claude:diff': 's', 'claude:warm': 'o', 'claude:aside': 'o s a?',
  'claude:usage': 's?', 'claude:terminal': 'o s', 'claude:file': 's s', 'claude:reveal': 's s', 'claude:open': 's s', 'claude:made': 's n', 'claude:save': 'o',
  'claude:send': 'o', 'claude:stop': 's?', 'claude:login': 's?', 'claude:login-state': 's?', 'claude:login-cancel': 's?'
};
const TYPES = {
  s: (v) => typeof v === 'string' && v.length <= 32 * 1024 * 1024,
  n: (v) => Number.isFinite(v),
  b: (v) => typeof v === 'boolean',
  o: (v) => !!v && typeof v === 'object' && !Array.isArray(v),
  a: (v) => Array.isArray(v) && v.length <= 10000,
  x: () => true
};
function validArgs(channel, args) {
  if (!Object.hasOwn(CHANNELS, channel)) return false;
  const shape = CHANNELS[channel].split(' ').filter(Boolean);
  if (args.length > shape.length) return false;
  return shape.every((type, i) => (args[i] === undefined || args[i] === null ? type.endsWith('?') : TYPES[type[0]](args[i])));
}

module.exports = { externalUrl, childEnv, commandEnv, envSummary, isSecret, share, sharedNames, nameList, launch, cmdArgument, decide, SCOPES, RUNS_BY_ITSELF, CHANNELS, validArgs };
