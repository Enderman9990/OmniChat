'use strict';

const { app, BrowserWindow, ipcMain, shell, Menu, dialog, session, Tray, globalShortcut, nativeImage, net, systemPreferences, screen, clipboard, Notification, protocol } = require('electron');
const { createNim, SCHEME: NIM } = require('./nim');
const { createWhisper } = require('./whisper');
const { syncServers } = require('./claude-code/antigravity');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const updater = require('./updater');
const { createGpuGuard } = require('./gpu');
const shortcuts = require('./shortcuts');
const { cleanOld } = require('./cleanup');
const security = require('./security');
const { quietRead } = require('./websearch');
const { canonical, inside, isNetwork } = require('./paths');
const { createClaudeCode, toolView } = require('./claude-code');
const { createCodex } = require('./claude-code/codex');
const { createAntigravity } = require('./claude-code/antigravity');
const { createAgent, stopAll, snapshot, risk, parseServers, startsProgram } = require('./agent');
const { createRunner } = require('./runner');
const { guard } = require('./webguard');
const { createHash } = require('node:crypto');
const { createKeys } = require('./keys');
const selection = require('./selection');
const { library } = require('./library');
const { createLocalModels } = require('./local-models');
const windowSize = require('./window-size');
const keyring = require('./keyring');
const jsonFile = require('./json-file');
const { createSplash } = require('./splash');
const vault = require('./vault');
const spotify = require('./spotify').createSpotify();

// A desktop Chromium does not know is given no keyring, even with one installed.
if (process.platform === 'linux' && !app.commandLine.hasSwitch('password-store') && keyring.desktop(process.env) === 'other') {
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
}
let sizing = { size: 'auto', scale: 1 };
let resize = () => {};
const workspace = require('./workspace');
const path = require('node:path');

// The UI is served from loopback rather than file:// so Puter.js sign-in gets a
// real web origin. The port is fixed because localStorage is keyed by origin.
const PORT = 47615;
const ORIGIN = `http://127.0.0.1:${PORT}`;
// Where the app's own page asks for NVIDIA. Only it is told.
const NIM_HOST = require('node:crypto').randomBytes(16).toString('hex');
protocol.registerSchemesAsPrivileged([{ scheme: NIM, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
// Without this, a run from source shows Electron's own icon.
const ICON = path.join(__dirname, 'assets/icon.png');

const ROUTES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/preview.html': 'src/preview.html',
  '/src/styles.css': 'src/styles.css',
  '/src/app.js': 'src/app.js',
  '/src/providers.js': 'src/providers.js',
  '/src/dom.js': 'src/dom.js',
  '/src/backup.js': 'src/backup.js',
  '/src/updates.js': 'src/updates.js',
  '/src/slash-menu.js': 'src/slash-menu.js',
  '/src/reply.js': 'src/reply.js',
  '/src/local-model.js': 'src/local-model.js',
  '/src/message-view.js': 'src/message-view.js',
  '/src/attachments.js': 'src/attachments.js',
  '/src/key-settings.js': 'src/key-settings.js',
  '/src/catalog-window.js': 'src/catalog-window.js',
  '/src/palette.js': 'src/palette.js',
  '/src/drawer.js': 'src/drawer.js',
  '/src/whats-new.js': 'src/whats-new.js',
  '/src/workspace.js': 'src/workspace.js',
  '/src/spotify.js': 'src/spotify.js',
  '/src/claude-code.js': 'src/claude-code.js',
  '/src/claude-pane.js': 'src/claude-pane.js',
  '/src/beat.js': 'src/beat.js',
  '/src/puter-bridge.js': 'src/puter-bridge.js',
  '/src/markdown.js': 'src/markdown.js',
  '/src/store.js': 'src/store.js',
  '/src/appearance.js': 'src/appearance.js',
  '/src/canvas.js': 'src/canvas.js',
  '/src/voice.js': 'src/voice.js',
  '/src/files.js': 'src/files.js',
  '/src/catalog.js': 'src/catalog.js',
  '/src/extras.js': 'src/extras.js',
  '/src/documents.js': 'src/documents.js',
  '/src/tools.js': 'src/tools.js',
  '/src/projects.js': 'src/projects.js',
  '/src/schedule.js': 'src/schedule.js',
  '/src/ollama-library.js': 'src/ollama-library.js',
  '/vendor/pdf.mjs': 'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs',
  '/vendor/pdf.worker.mjs': 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  '/vendor/mammoth.js': 'node_modules/mammoth/mammoth.browser.min.js',
  '/vendor/marked.js': 'node_modules/marked/lib/marked.umd.js',
  '/vendor/purify.js': 'node_modules/dompurify/dist/purify.min.js',
  '/vendor/highlight.js': 'node_modules/@highlightjs/cdn-assets/highlight.min.js'
};

// Puter's script gets its own origin, which can load these two files only.
const PUTER_ROUTES = {
  '/puter.html': 'src/puter.html',
  '/src/puter-frame.js': 'src/puter-frame.js'
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8'
};

let mainWindow = null;
let server = null;
const popups = new Set();
let cancelSignIn = null;

// Puter's own "sign in with the system browser" flow: the site asks the user to
// share the account, then redirects to a one-off local address with the token.
function signInWithBrowser() {
  cancelSignIn?.();
  const state = crypto.randomBytes(32).toString('base64url');
  return new Promise((resolve) => {
    const finish = (token) => {
      clearTimeout(timer);
      callbackServer.close();
      cancelSignIn = null;
      resolve(token);
    };
    const callbackServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const token = url.searchParams.get('token');
      if (url.pathname !== '/' || url.searchParams.get('state') !== state || !token) {
        res.writeHead(400).end('Invalid sign-in callback.');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
        .end('<body style="background:#090A0D;color:#E6E8EC;font:16px sans-serif;text-align:center;padding-top:20vh">Signed in. You can close this tab and return to OmniChat.</body>');
      popups.forEach((popup) => popup.close());
      showWindow();
      finish(token);
    });
    const timer = setTimeout(() => finish(null), 5 * 60 * 1000);
    cancelSignIn = () => finish(null);
    callbackServer.once('error', () => finish(null));
    callbackServer.listen(0, '127.0.0.1', () => {
      const callback = new URL(`http://127.0.0.1:${callbackServer.address().port}/`);
      callback.searchParams.set('state', state);
      const signIn = new URL('https://puter.com/');
      signIn.searchParams.set('action', 'authme');
      signIn.searchParams.set('redirectURL', callback.href);
      shell.openExternal(signIn.href).catch(() => finish(null));
    });
  });
}
let tray = null;
let quitting = false;
let onClose = 'ask'; // 'ask', 'tray' or 'quit'
let closeAsked = false;
const isMac = process.platform === 'darwin';
const isLinux = process.platform === 'linux';
// Win+Space cannot be taken from Windows, so it uses Alt+Space there. macOS and
// Linux desktops may keep Cmd/Super+Space for themselves without saying so, so
// the older combination stays registered beside it.
const HOTKEY = isMac ? 'Command+Space' : isLinux ? 'Super+Space' : 'Alt+Space';
const BACKUP_HOTKEY = 'CommandOrControl+Shift+Space';
const ASK_HOTKEY = 'Alt+Shift+Space';

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// The hotkey shows the window, or puts it away when it is already in front.
function toggleWindow() {
  if (mainWindow?.isVisible() && mainWindow.isFocused()) mainWindow.minimize();
  else showWindow();
}

// Opens with whatever is highlighted in the app that was in front.
let capturing = false;
async function askSelection() {
  if (capturing || !mainWindow) return;
  capturing = true;
  try {
    let text = '';
    let note = '';
    // macOS only lets an app press Copy once it is allowed under Accessibility.
    if (isMac && !systemPreferences.isTrustedAccessibilityClient(true)) note = 'Allow OmniChat under System Settings, Privacy and Security, Accessibility, then try again.';
    else if (!mainWindow.isFocused()) text = await selection.capture({ clipboard, platform: process.platform });
    showWindow();
    mainWindow.webContents.send('ask:selection', { text, note });
  } catch (error) {
    console.warn('Could not read the selection', error.message);
    showWindow();
  } finally {
    capturing = false;
  }
}

const runningNote = () => {
  const folder = path.join(app.getPath('appData'), 'omnichat');
  fs.mkdirSync(folder, { recursive: true });
  return path.join(folder, `running-${app.getVersion()}.txt`);
};

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets/icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('OmniChat');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open OmniChat', click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]));
  tray.on('click', showWindow);
}

function startServer() {
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      const pathname = (req.url || '/').split('?')[0];
      const routes = { [`127.0.0.1:${PORT}`]: ROUTES, [`localhost:${PORT}`]: PUTER_ROUTES }[req.headers.host];
      const file = routes && Object.hasOwn(routes, pathname) ? routes[pathname] : null;

      if (!file) {
        res.writeHead(404).end();
        return;
      }

      fs.readFile(path.join(__dirname, file), (error, data) => {
        if (error) {
          res.writeHead(500).end();
          return;
        }
        const headers = {
          'Content-Type': MIME[path.extname(file)],
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        };
        // Previewed HTML stays in an opaque origin even if opened directly.
        if (pathname === '/preview.html') headers['Content-Security-Policy'] = 'sandbox allow-scripts';
        // Nothing may put the app inside a page of its own.
        else if (pathname === '/') headers['Content-Security-Policy'] = "frame-ancestors 'none'";
        res.writeHead(200, headers).end(data);
      });
    });
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', resolve);
  });
}

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isPuterUrl(value) {
  if (value === 'about:blank') return true;
  const url = parseUrl(value);
  return !!url && url.protocol === 'https:' && (url.hostname === 'puter.com' || url.hostname.endsWith('.puter.com'));
}

function openExternally(value) {
  const url = security.externalUrl(value);
  if (url) shell.openExternal(url).catch((error) => console.warn(error.message));
  return url;
}

const POPUP_OPTIONS = {
  width: 520,
  height: 660, // leaves room for the sign-in help bar below it
  frame: true,
  autoHideMenuBar: true,
  backgroundColor: '#ffffff',
  webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, webviewTag: false }
};

function attachContextMenu(win) {
  win.webContents.on('context-menu', (_event, params) => {
    const items = [];
    if (params.isEditable) {
      for (const word of params.dictionarySuggestions.slice(0, 4)) {
        items.push({ label: word, click: () => win.webContents.replaceMisspelling(word) });
      }
      if (items.length) items.push({ type: 'separator' });
      items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' });
    } else if (params.selectionText) {
      items.push({ role: 'copy' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}

function saveLogin() {
  session.defaultSession.flushStorageData();
  session.defaultSession.cookies.flushStore().catch(() => {});
}

// No page in the app, popups included, may grow a <webview> of its own.
app.on('web-contents-created', (_event, contents) => contents.on('will-attach-webview', (event) => event.preventDefault()));

function createWindow() {
  // Sized to the screen the pointer is on, which may not be the main one.
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const [minWidth, minHeight] = windowSize.minimum(area);
  mainWindow = new BrowserWindow({
    ...windowSize.opening(area),
    minWidth,
    minHeight,
    // macOS keeps its own traffic lights; elsewhere the page draws the buttons.
    ...(isMac ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 15 } } : { frame: false }),
    backgroundColor: '#090A0D',
    title: 'OmniChat',
    icon: ICON,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [`--omni-nim=${NIM_HOST}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false
    }
  });

  const contents = mainWindow.webContents;

  contents.setWindowOpenHandler(({ url }) => {
    if (isPuterUrl(url)) return { action: 'allow', overrideBrowserWindowOptions: POPUP_OPTIONS };
    openExternally(url);
    return { action: 'deny' };
  });

  contents.on('did-create-window', (child) => {
    popups.add(child);
    child.on('closed', () => {
      popups.delete(child);
      setTimeout(saveLogin, 1000);
    });
    child.setMenuBarVisibility(false);
    child.webContents.on('will-navigate', (event, url) => {
      if (parseUrl(url)?.protocol !== 'https:') event.preventDefault();
    });
    // Sign-in providers may open a further popup from inside the Puter window.
    child.webContents.setWindowOpenHandler(({ url }) => {
      const parsed = parseUrl(url);
      if (url === 'about:blank' || (parsed && parsed.protocol === 'https:')) {
        return { action: 'allow', overrideBrowserWindowOptions: POPUP_OPTIONS };
      }
      return { action: 'deny' };
    });
  });

  contents.on('will-navigate', (event, url) => {
    if (parseUrl(url)?.origin !== ORIGIN) {
      event.preventDefault();
      openExternally(url);
    }
  });

  attachContextMenu(mainWindow);

  // A smaller screen or resolution must not leave parts of the window off it.
  const refit = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
    const now = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
    mainWindow.setMinimumSize(...windowSize.minimum(now));
    const next = windowSize.inside(mainWindow.getBounds(), now);
    if (next) mainWindow.setBounds(next);
  };
  mainWindow.on('moved', refit);
  screen.on('display-metrics-changed', refit);
  screen.on('display-removed', refit);
  mainWindow.on('closed', () => {
    screen.removeListener('display-metrics-changed', refit);
    screen.removeListener('display-removed', refit);
  });

  const sendState = () => contents.send('window:maximized', mainWindow.isMaximized());
  mainWindow.on('maximize', sendState);
  mainWindow.on('unmaximize', sendState);
  contents.on('did-finish-load', sendState);
  // Text and controls are sized to the screen the window is on.
  const rescale = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const bounds = mainWindow.getBounds();
    const factor = windowSize.zoom(screen.getDisplayMatching(bounds).workArea, bounds.width, sizing.size, sizing.scale, bounds.height);
    if (Math.abs(contents.getZoomFactor() - factor) > 0.01) contents.setZoomFactor(factor);
  };
  resize = rescale;
  contents.on('did-finish-load', rescale);
  contents.once('did-finish-load', () => setTimeout(() => getAgent().warm(), 1500));
  for (const change of ['resize', 'moved', 'maximize', 'unmaximize']) mainWindow.on(change, rescale);
  screen.on('display-metrics-changed', rescale);
  mainWindow.on('closed', () => screen.removeListener('display-metrics-changed', rescale));
  mainWindow.on('close', (event) => {
    saveLogin();
    if (quitting || !tray || onClose === 'quit') return;
    event.preventDefault();
    if (onClose === 'tray') return mainWindow.hide();
    // Closing again while the question is up quits, in case the page is stuck.
    if (closeAsked) return setImmediate(() => app.quit());
    closeAsked = true;
    showWindow();
    mainWindow.webContents.send('app:closing');
  });
  // Fills the screen but leaves the taskbar; restoring gives the sized window.
  mainWindow.once('ready-to-show', () => {
    mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    app.quit();
  });

  mainWindow.loadURL(`${ORIGIN}/`);
}

// Only the app window may use the microphone or read the clipboard.
function restrictPermissions() {
  const own = (wc) => !!mainWindow && wc === mainWindow.webContents;
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (!own(wc)) return callback(false);
    // Hearing the computer for the Spotify player; allowListening decides what is given.
    if (permission === 'display-capture') return callback(details.isMainFrame && Date.now() < listenUntil);
    if (permission === 'media') {
      const audioOnly = !details.mediaTypes?.includes('video');
      // macOS has its own microphone prompt, which has to be asked for.
      if (audioOnly && isMac) return systemPreferences.askForMediaAccess('microphone').then(callback, () => callback(false));
      return callback(audioOnly);
    }
    callback(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission));
  });
  allowListening();
}

// The player's lines follow the computer's sound. Only the app's own page gets
// it, only just after asking, and never a picture of the screen: the picture
// that has to come along is of the page itself.
let listenUntil = 0;
function allowListening() {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const mine = mainWindow && request.frame === mainWindow.webContents.mainFrame && Date.now() < listenUntil;
    listenUntil = 0;
    callback(mine ? { video: request.frame, audio: 'loopback' } : {});
  });
}

// Only the app's own top frame, still on the app's own page, may ask for anything.
const ownFrame = (frame) => !!mainWindow && frame === mainWindow.webContents.mainFrame && parseUrl(frame.url)?.origin === ORIGIN;

function handleWindowControl(channel, action) {
  if (!Object.hasOwn(security.CHANNELS, channel)) throw new Error(`Unlisted channel ${channel}`);
  ipcMain.handle(channel, (event, ...args) => {
    if (!ownFrame(event.senderFrame) || !security.validArgs(channel, args)) return null;
    return action(mainWindow, ...args);
  });
}

handleWindowControl('window:minimize', (win) => win.minimize());
handleWindowControl('window:maximize', (win) => {
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});
handleWindowControl('window:toggle-pin', (win) => {
  win.setAlwaysOnTop(!win.isAlwaysOnTop());
  return win.isAlwaysOnTop();
});
handleWindowControl('window:close', (win) => win.close());
handleWindowControl('app:close-answer', (win, choice) => {
  closeAsked = false;
  if (choice === 'tray') win.hide();
  else if (choice === 'quit') setImmediate(() => app.quit());
});

// A code file a tool wants to write is shown in the app, with Apply or Decline.
// One at a time: another chat's waits its turn rather than declining this one.
let proposal = null;
let proposing = Promise.resolve();
function propose(details, owner) {
  const next = proposing.then(() => new Promise((resolve) => {
    if (!mainWindow) return resolve(false);
    const id = crypto.randomUUID();
    const answer = (yes) => {
      if (proposal?.id !== id) return;
      proposal = null;
      mainWindow?.webContents.send('file:done');
      resolve(yes);
    };
    proposal = { id, answer, owner };
    mainWindow.webContents.send('file:propose', { id, ...details.code });
  }));
  proposing = next.catch(() => {});
  return next;
}
handleWindowControl('file:answer', (_win, id, yes) => {
  if (proposal?.id === id) proposal.answer(yes === true);
});
// Anything else is asked in its own window, as is everything while the app is out of sight.
const askForTool = ({ chat, ...details }) => {
  const owner = chat ? `agent:${chat}` : 'agent';
  return details.code && mainWindow?.isVisible() && !mainWindow.isMinimized() ? propose(details, owner) : askUser(details, owner);
};
handleWindowControl('app:version', () => app.getVersion());
handleWindowControl('spotify:state', () => spotify.state());
handleWindowControl('spotify:control', (_win, action, seconds) => spotify.control(String(action), seconds));
handleWindowControl('spotify:cover', () => spotify.cover());
handleWindowControl('spotify:listen', () => {
  if (process.platform === 'linux') return false;
  listenUntil = Date.now() + 5000;
  return true;
});
handleWindowControl('window:size', (_window, size, scale) => {
  sizing = { size: String(size), scale: Number(scale) };
  resize();
});
handleWindowControl('keyring:status', () => {
  const found = vault.status();
  return found && { desktop: found.desktop, wallet: found.wallet, command: found.command, canInstall: !!found.run };
});
// The command is worked out here; the page only says yes.
handleWindowControl('keyring:install', () => new Promise((resolve) => {
  const run = vault.status()?.run;
  if (!run) return resolve(false);
  require('node:child_process').execFile(run[0], run.slice(1), { timeout: 600000, maxBuffer: 1 << 24 }, (error) => resolve(!error));
}));
// A backup that holds keys is written here, after a yes, so readable keys never
// reach the page.
handleWindowControl('backup:save', async (win, text) => {
  if (!await askUser({ title: 'Put your API keys in the backup?', text: 'They are saved in the file as readable text. Anyone who has the file can use them.',
    risk: { level: 'high', reason: 'Readable API keys' } })) return false;
  const data = JSON.parse(text);
  const settings = Object.fromEntries(Object.entries(data.settings || {}).filter(([, value]) => !String(value).startsWith('omni-key:')));
  data.settings = { ...settings, ...getKeys().all() };
  const picked = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), `omnichat-backup-${new Date().toISOString().slice(0, 10)}.json`), filters: [{ name: 'Backup', extensions: ['json'] }] });
  if (picked.canceled) return false;
  fs.writeFileSync(picked.filePath, JSON.stringify(data), { mode: 0o600 });
  return true;
});
handleWindowControl('auth:browser', () => signInWithBrowser());

let localModels = null;
const getLocalModels = () => (localModels ||= createLocalModels({
  dir: path.join(app.getPath('userData'), 'toolchains'),
  download: (progress, signal) => getRunner().downloadOllama(progress, signal),
  system: process.env.OMNI_OWN_OLLAMA !== '1'
}));
// Voice input, transcribed on this computer.
let whisper = null;
const getWhisper = () => (whisper ||= createWhisper({ dir: path.join(app.getPath('userData'), 'voice'), bundled: path.join(process.resourcesPath, 'bundled', 'whisper'), fetcher: (url, options) => net.fetch(url, options) }));
handleWindowControl('voice:status', (_win, model) => getWhisper().status(model));
handleWindowControl('voice:setup', async (_win, model) => {
  try {
    await getWhisper().setup(model, (percent) => mainWindow?.webContents.send('voice:progress', percent));
    return { ok: true };
  } catch (error) {
    return { ok: false, output: error.message };
  }
});
handleWindowControl('voice:transcribe', async (_win, model, audio) => {
  try {
    return { text: await getWhisper().transcribe(model, audio) };
  } catch (error) {
    console.warn('Transcription failed', error.message);
    return { error: error.message };
  }
});
handleWindowControl('ollama:status', () => getLocalModels().status());
handleWindowControl('ollama:start', () => getLocalModels().start());
handleWindowControl('ollama:cancel', () => getLocalModels().cancel());
handleWindowControl('ollama:setup', async () => {
  try {
    await getLocalModels().setup((value, unit) => mainWindow?.webContents.send('ollama:progress', `${value}${unit}`));
    return { ok: true };
  } catch (error) {
    return { ok: false, missing: error.missing, output: error.name === 'AbortError' ? 'Setup stopped.' : error.message };
  }
});
handleWindowControl('ollama:library', async () => {
  try {
    return { models: await library((url, options) => net.fetch(url, options)) };
  } catch (error) {
    return { error: `Could not get the list from ollama.com. ${error.message}` };
  }
});
handleWindowControl('app:notify', (win, title, body, chat) => {
  if (win.isFocused() || !Notification.isSupported()) return;
  const note = new Notification({ title: String(title).slice(0, 80), body: String(body).slice(0, 200), icon: ICON });
  note.on('click', () => {
    showWindow();
    if (chat) win.webContents.send('app:open-chat', String(chat));
  });
  note.show();
});

// A daily copy of the chats, in a folder you pick. It is chosen and kept here,
// so the page cannot name a place to write to. One file per weekday.
const backupNote = () => path.join(app.getPath('userData'), 'backup.json');
const backupFolder = () => jsonFile.load(backupNote()).folder || '';
handleWindowControl('backup:folder', async (win, action) => {
  if (action === 'off') jsonFile.save(backupNote(), {});
  if (action === 'pick') {
    const picked = await dialog.showOpenDialog(win, { title: 'Folder for automatic backups', properties: ['openDirectory', 'createDirectory'] });
    if (!picked.canceled) jsonFile.save(backupNote(), { folder: picked.filePaths[0] });
  }
  return backupFolder();
});
handleWindowControl('backup:auto', (_win, text) => {
  const folder = backupFolder();
  if (!folder) return false;
  const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date().getDay()];
  const file = path.join(folder, `omnichat-auto-backup-${day}.json`);
  try {
    fs.writeFileSync(`${file}.part`, String(text), { mode: 0o600 });
    fs.renameSync(`${file}.part`, file);
    return true;
  } catch (error) {
    console.warn('No automatic backup', error.message);
    return false;
  }
});

// API keys stay in this process. Answered in step, as saving settings is.
let keys = null;
const getKeys = () => (keys ||= createKeys({ file: path.join(app.getPath('userData'), 'keys.json') }));
ipcMain.on('keys:set', (event, name, value, base) => {
  const own = ownFrame(event.senderFrame) && typeof name === 'string' && typeof value === 'string';
  try {
    event.returnValue = own ? getKeys().set(String(name), String(value), String(base || '')) : null;
  } catch (error) {
    console.warn(error.message);
    event.returnValue = null;
  }
});

// Puts the keys into the app's own requests as they leave.
function addKeys() {
  protocol.handle(NIM, createNim({ origin: ORIGIN, host: NIM_HOST, keys: getKeys, fetch: (url, options) => net.fetch(url, options) }));
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
    const own = !!mainWindow && details.webContentsId === mainWindow.webContents.id && !details.frame?.parent;
    done({ requestHeaders: own ? getKeys().headers(details.url, details.requestHeaders) : details.requestHeaders });
  });
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['https://*/*'] }, (details, done) => {
    const own = !!mainWindow && details.webContentsId === mainWindow.webContents.id && !details.frame?.parent;
    done(own ? { responseHeaders: getKeys().readable(details.url, details.responseHeaders, ORIGIN) } : {});
  });
}

// Questions are asked one at a time, in a window the page cannot reach.
let asking = Promise.resolve();
let askWindow = null;
// Bumped by Stop, so questions still waiting their turn are dropped. Chat tools
// and Canvas code are stopped separately.
const stops = {};
let askOwner = null;
function stop(owner) {
  stops[owner] = (stops[owner] || 0) + 1;
  // 'agent' and 'claude' also cover each chat's own, such as 'claude:<chat>'.
  const covers = (other) => !!other && (other === owner || other.startsWith(`${owner}:`));
  if (covers(proposal?.owner)) proposal.answer(false);
  if (covers(askOwner)) askWindow?.close();
  stopAll(owner);
}
// Values come from the page, so only plain colours and numbers are accepted.
async function appTheme() {
  try {
    const [accent, rgb, t, still] = await mainWindow.webContents.executeJavaScript(
      "(() => { const r = document.documentElement; const v = (n) => r.style.getPropertyValue(n).trim(); return [v('--accent'), v('--accent-rgb'), v('--t'), r.classList.contains('reduce-motion')]; })()");
    if (!/^#[0-9a-f]{6}$/i.test(accent) || !/^[\d, ]{5,15}$/.test(rgb)) return null;
    return { accent, rgb, t: String(Number(t) || 1), still: still === true };
  } catch {
    return null;
  }
}

function raiseAsk() {
  if (!askWindow || askWindow.isDestroyed()) return;
  askWindow.show();
  askWindow.moveTop();
  askWindow.focus();
}

function askUser(details, owner = 'agent') {
  // Stopped since it was asked: by its own chat, or everything of its kind.
  const count = () => `${stops[owner] || 0}.${stops[owner.split(':')[0]] || 0}`;
  const asked = count();
  // An unanswered question holds up this one, so it is brought back into view.
  raiseAsk();
  const next = asking.then(() => appTheme()).then((theme) => new Promise((resolve) => {
    if (!mainWindow || asked !== count()) return resolve(false);
    // Over the app, not on the main screen while the app is on another.
    const over = mainWindow.getBounds();
    // At the app's own scale, and never larger than the screen it opens on.
    const scale = mainWindow.webContents.getZoomFactor();
    const area = screen.getDisplayMatching(over).workArea;
    const size = { width: Math.min(area.width, Math.round(640 * scale)), height: Math.min(area.height, Math.round(460 * scale)) };
    const place = { x: Math.round(over.x + (over.width - size.width) / 2), y: Math.round(over.y + (over.height - size.height) / 2) };
    // Tied to the app when it is on screen, so it cannot slip behind it. An
    // owned window of a hidden or minimised one would be hidden with it.
    const onScreen = mainWindow.isVisible() && !mainWindow.isMinimized();
    const win = new BrowserWindow({
      ...(onScreen ? { parent: mainWindow, ...place } : {}),
      alwaysOnTop: true, ...size, title: 'OmniChat approval', icon: ICON,
      backgroundColor: '#090A0D', autoHideMenuBar: true, frame: false, minimizable: false, maximizable: false, show: false,
      webPreferences: { preload: path.join(__dirname, 'approve-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, webviewTag: false }
    });
    let allowed = false;
    askWindow = win;
    askOwner = owner;
    win.webContents.ipc.handle('approval:details', () => ({ ...details, theme }));
    win.webContents.ipc.on('approval:answer', (_event, answer) => {
      allowed = answer === true;
      win.close();
    });
    const reveal = () => { if (!win.isDestroyed() && !win.isVisible()) { win.show(); win.flashFrame(true); } };
    win.once('ready-to-show', reveal);
    setTimeout(reveal, 2000); // in case the page never reports itself ready
    win.once('closed', () => {
      askWindow = null;
      askOwner = null;
      resolve(allowed);
    });
    win.webContents.once('did-finish-load', () => win.webContents.setZoomFactor(scale));
    win.loadFile(path.join(__dirname, 'approve.html'));
  }));
  asking = next.catch(() => {});
  return next;
}

let agent = null;
function getAgent() {
  agent ||= createAgent({
    file: path.join(app.getPath('userData'), 'agent.json'),
    home: path.join(app.getPath('documents'), 'OmniChat Workspace'),
    backups: path.join(app.getPath('userData'), 'replaced-files'),
    fetcher: guard(session.fromPartition('web-tools')),
    ask: askForTool,
    openExternal: async (url) => { if (!openExternally(url)) throw new Error('That address cannot be opened.'); },
    openPath: openFile
  });
  return agent;
}
handleWindowControl('agent:info', () => getAgent().info());
// The workspace panel. Every path is checked to be inside the workspace.
let panelFolder = ''; // a Claude chat's folder while the panel shows one
handleWindowControl('files:use', (_win, folder) => {
  panelFolder = folder && knownFolder(String(folder)) ? String(folder) : '';
  return !!panelFolder;
});
const inWorkspace = (action) => (_win, ...args) => {
  try {
    const root = panelFolder || getAgent().info().workspace;
    fs.mkdirSync(root, { recursive: true });
    return action(root, ...args);
  } catch (error) {
    return { error: error.message };
  }
};
// The open panel follows changes made outside, such as by the linked editor.
let watcher = null;
let watched = '';
let changedTimer = 0;
function watchWorkspace(root) {
  if (watched === root) return;
  watcher?.close();
  try {
    watcher = fs.watch(root, { recursive: true }, () => {
      clearTimeout(changedTimer);
      changedTimer = setTimeout(() => mainWindow?.webContents.send('files:changed'), 300);
    });
    watcher.on('error', () => {});
    watched = root;
  } catch (error) {
    console.warn(error.message);
  }
}
handleWindowControl('files:list', inWorkspace((root) => {
  const found = workspace.list(root);
  watchWorkspace(root);
  return found;
}));
handleWindowControl('files:read', inWorkspace((root, name) => workspace.read(root, name)));
handleWindowControl('files:write', inWorkspace((root, name, text, changed) => workspace.write(root, name, text, changed,
  // The replaced file is kept, as for the model's own changes.
  (full) => snapshot(path.join(app.getPath('userData'), 'replaced-files'), [full]))));
handleWindowControl('files:editors', () => workspace.editors().map((e) => e.name));
handleWindowControl('files:open', inWorkspace((root, editor, files) => {
  workspace.open(root, editor, Array.isArray(files) ? files.map(String) : []);
  return {};
}));
handleWindowControl('agent:list', (_win, kind) => getAgent().list(String(kind || 'code')));
handleWindowControl('agent:call', (_win, name, args, kind, chat) => getAgent().call(String(name), args, String(kind || 'code'), String(chat || '')));
// Running code from the Canvas. The page cannot run anything by itself: unless
// tools are on Full access, each new piece of code is shown for a yes first.
let runner = null;
const getRunner = () => (runner ||= createRunner({ dir: path.join(app.getPath('userData'), 'toolchains'), bundled: path.join(process.resourcesPath, 'bundled'), fetcher: (url, options) => net.fetch(url, options) }));
const allowedCode = new Set();
// Why the code may not run, or nothing when it may.
async function refusal(lang, code, kind) {
  const asked = stops.code;
  const stopped = { ok: false, output: 'Stopped.' };
  const state = await getRunner().status(lang);
  if (asked !== stops.code) return stopped;
  if (!state.supported) return { ok: false, output: 'This language cannot be run here.' };
  if (state.missing) return state;
  const key = createHash('sha256').update(`${lang}\n${code}`).digest('hex');
  if ((await getAgent().info())[kind === 'chat' ? 'chatMode' : 'mode'] !== 'full' && !allowedCode.has(key)) {
    if (!await askUser({ title: 'Run this code', text: `${code}\n\n${security.envSummary()}`, risk: { level: 'medium', reason: 'Runs on your computer, not in a sandbox' } }, 'code')) return asked === stops.code ? { ok: false, output: 'Not run.' } : stopped;
    allowedCode.add(key);
  }
  return asked !== stops.code ? stopped : null;
}

// The same question is asked before running in a terminal outside the app.
handleWindowControl('code:external', async (_win, request) => {
  const lang = String(request?.lang);
  const code = String(request?.code);
  getAgent(); // the list of variables code may see is loaded with its settings
  const refused = await refusal(lang, code, request?.kind);
  if (refused) return refused;
  const result = await getRunner().external(lang, code);
  if (!result.ok) return { ...result, failed: true };
  const failure = await openTerminal(result.script);
  return failure ? { ok: false, output: failure } : { ok: true };
});

// Claude Code, the tool installed on this computer, driven from the Code section.
// Codex and Antigravity are driven the same way; the page says which it means.
const CODE_TOOLS = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const codeTools = {};
const toolNamed = (name) => (Object.hasOwn(CODE_TOOLS, name) ? name : 'claude');
function getTool(name) {
  const tool = toolNamed(name);
  codeTools[tool] ||= tool === 'codex' ? createCodex() : tool === 'antigravity' ? createAntigravity({ store: path.join(app.getPath('userData'), 'antigravity-chats.json') })
    : createClaudeCode({ profile: () => getAgent().info().claudeEnv });
  return codeTools[tool];
}
const claudeFolders = new Set(); // folders picked here, besides those chats ran in
let fullAccessAllowed = false;
handleWindowControl('claude:status', (_win, again, tool) => getTool(tool).status(again === true));
handleWindowControl('claude:chats', (_win, tool) => getTool(tool).chats());
handleWindowControl('claude:read', (_win, id, tool) => getTool(tool).read(String(id)));
handleWindowControl('claude:background', (_win, id, tool) => getTool(tool).background?.(String(id)) || []);
handleWindowControl('claude:background-stop', (_win, id, processId, tool) => getTool(tool).stopBackground?.(String(id), String(processId)) || false);
handleWindowControl('claude:models', (_win, tool) => getTool(tool).models?.() || []);
// What changed in a chat's folder, for the side panel. Nothing the folder's Git
// settings name is run to make it.
handleWindowControl('claude:diff', (_win, cwd) => {
  if (!knownFolder(cwd)) return { error: 'That folder is not part of a chat.' };
  return new Promise((resolve) => {
    require('child_process').execFile('git', ['-c', 'core.fsmonitor=false', '-C', cwd, 'diff', '--no-ext-diff', '--no-textconv', 'HEAD'],
      { windowsHide: true, timeout: 30000, maxBuffer: 8 * MOST }, (error, stdout) => resolve(error ? { error: 'This folder has no Git history to compare with.' } : { text: stdout.slice(0, 200000) }));
  });
});
// A new chat gets a folder of its own unless another is chosen. An empty one
// that no chat used yet is taken again, so they do not pile up.
handleWindowControl('claude:workspace', async (_win, tool) => {
  const used = new Set((await getTool(tool).chats()).map((chat) => path.resolve(chat.cwd)));
  const day = new Date().toLocaleDateString('sv');
  try {
    for (let n = 1; ; n += 1) {
      const folder = path.join(app.getPath('documents'), `OmniChat ${toolNamed(tool) === 'claude' ? 'Claude' : CODE_TOOLS[tool]}`, n === 1 ? day : `${day}-${n}`);
      if (used.has(folder)) continue;
      fs.mkdirSync(folder, { recursive: true });
      if (fs.readdirSync(folder).length) continue;
      claudeFolders.add(folder);
      return folder;
    }
  } catch {
    return null;
  }
});
handleWindowControl('claude:folder', async (win, tool) => {
  const picked = await dialog.showOpenDialog(win, { title: `Folder for ${CODE_TOOLS[toolNamed(tool)]}`, properties: ['openDirectory', 'createDirectory'] });
  if (picked.canceled) return null;
  claudeFolders.add(picked.filePaths[0]);
  return picked.filePaths[0];
});
// It reads and changes files there, so the page may not name any folder it likes.
const knownFolder = (folder) => claudeFolders.has(folder) || Object.values(codeTools).some((tool) => (tool.folders ? tool.folders().includes(folder) : tool.chats().some((chat) => chat.cwd === folder)))
  || getTool('claude').chats().some((chat) => chat.cwd === folder);
// Claude Code reads its extra MCP servers from a file only this user can read,
// so that keys in it do not show in the list of running programs.
function claudeMcp() {
  const servers = parseServers(getAgent().info().claudeServers || '');
  if (!Object.keys(servers).length) return {};
  const body = JSON.stringify({ mcpServers: servers });
  const file = path.join(app.getPath('userData'), 'claude-mcp.json');
  fs.writeFileSync(file, body, { mode: 0o600 });
  return { mcpConfig: file, mcpHash: require('crypto').createHash('sha1').update(body).digest('hex') };
}
// Codex is handed its own with each chat; Antigravity reads a file.
function toolMcp(tool) {
  if (tool === 'codex') return { mcpServers: parseServers(getAgent().info().codexServers || '') };
  if (tool === 'antigravity') shareWithAntigravity();
  return tool === 'claude' || !tool ? claudeMcp() : {};
}
function shareWithAntigravity() {
  try {
    syncServers(app.getPath('home'), parseServers(getAgent().info().antigravityServers || ''));
  } catch (error) {
    console.warn('Antigravity keeps its server list', error.message);
  }
}
const cleanOptions = (request) => ({ ...request, mcpConfig: '', mcpHash: '', mcpServers: null, ...toolMcp(request?.tool), addDirs: (Array.isArray(request?.addDirs) ? request.addDirs : []).filter((folder) => claudeFolders.has(folder)) });
handleWindowControl('claude:warm', (_win, request) => {
  const options = cleanOptions(request);
  // Full access is asked about when something is sent, not before.
  if (!knownFolder(options.cwd) || (options.mode === 'bypassPermissions' && !fullAccessAllowed)) return [];
  return getTool(options.tool).warm(options);
});
handleWindowControl('claude:aside', (_win, request, question, history) => {
  const options = cleanOptions(request);
  if (!knownFolder(options.cwd) || (options.mode === 'bypassPermissions' && !fullAccessAllowed)) return { ok: false, error: 'Send a message in this chat first.' };
  return getTool(options.tool).aside(options, String(question), Array.isArray(history) ? history : []);
});
handleWindowControl('claude:usage', (_win, tool) => getTool(tool).usage());
// A command that needs Claude Code's own screen is opened there.
handleWindowControl('claude:terminal', (_win, request, typed) => {
  const options = cleanOptions(request);
  if (!knownFolder(options.cwd)) return 'Choose the folder for this chat first.';
  const script = getTool(options.tool).terminalScript(options, String(typed));
  return script ? openTerminal(script) : 'That command could not be opened.';
});
// Where a name leads within a chat's folders, links followed; null when outside.
function inChat(cwd, name) {
  const root = canonical(cwd);
  const asked = path.resolve(root, String(name));
  // A network address is not even looked up unless the chat's folder is on it.
  if (isNetwork(asked) && inside(root, asked) === null) return null;
  const target = canonical(asked);
  for (const folder of [root, ...[...claudeFolders].map((item) => canonical(item))]) {
    const rest = inside(folder, target);
    if (rest) return { root, target, rest };
  }
  return null;
}
const MOST = 1024 * 1024;
// A file of a chat's folder, shown in the side panel.
// What the side panel can show without it being text.
const MEDIA = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/mp4'
};
// A file named by a chat, wherever it is. Network addresses are never touched:
// asking about one can hand this computer's sign-in to whoever runs it.
function named(cwd, name) {
  const file = path.resolve(cwd, String(name));
  return isNetwork(file) || !fs.existsSync(file) ? null : canonical(file);
}
// A file of a chat's folder, shown in the side panel. Anything that cannot be
// shown there still says where it is.
handleWindowControl('claude:file', (_win, cwd, name) => {
  if (!knownFolder(cwd)) return { error: 'That folder is not part of a chat.' };
  try {
    const found = inChat(cwd, name);
    const file = found?.target || named(cwd, name);
    if (!file) return { error: 'That file is not there any more.' };
    const stat = fs.statSync(file);
    const rel = found ? path.relative(found.root, file).replace(/\\/g, '/') : file;
    const other = { rel, path: file, size: stat.size, folder: stat.isDirectory() };
    // Outside the chat's folders nothing is read; it can only be found and opened.
    if (!found || stat.isDirectory()) return other;
    const type = MEDIA[path.extname(file).slice(1).toLowerCase()];
    if (type) return stat.size > 30 * MOST ? other : { ...other, type, data: `data:${type};base64,${fs.readFileSync(file).toString('base64')}` };
    if (stat.size > MOST) return other;
    const text = fs.readFileSync(file, 'utf8');
    return text.includes('\0') ? other : { rel, path: file, text };
  } catch {
    return { error: 'That file is not there any more.' };
  }
});
handleWindowControl('claude:reveal', (_win, cwd, name) => {
  const file = knownFolder(cwd) && named(cwd, name);
  if (!file) return { error: 'That file is not there any more.' };
  shell.showItemInFolder(file);
  return {};
});
// Opens a file the way double-clicking it would. A program runs only on a yes.
handleWindowControl('claude:open', async (_win, cwd, name) => {
  const file = knownFolder(cwd) && named(cwd, name);
  if (!file) return { error: 'That file is not there any more.' };
  const program = !fs.statSync(file).isDirectory() && startsProgram(file);
  if ((program || !inChat(cwd, file)) && !await askUser({ title: program ? 'Run a program' : 'Open a file outside the workspace', text: file,
    ...(program ? { risk: { level: 'high', reason: 'Opening this file runs it on your computer' } } : {}) }, 'code')) return {};
  const failed = await shell.openPath(file);
  return failed ? { error: failed } : {};
});
// The files that appeared or changed while a reply was being made, however it
// made them (a command's output as much as an edit).
handleWindowControl('claude:made', (_win, cwd, since) => {
  if (!knownFolder(cwd)) return [];
  const skip = new Set(['node_modules', '.git', '.claude', '__pycache__', '.venv', 'venv', '.next']);
  const made = [];
  let seen = 0;
  const walk = (folder, prefix, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (made.length >= 50 || (seen += 1) > 5000) return;
      if (entry.isDirectory()) {
        if (depth < 8 && !skip.has(entry.name)) walk(path.join(folder, entry.name), `${prefix}${entry.name}/`, depth + 1);
      } else if (entry.isFile()) {
        const stat = fs.statSync(path.join(folder, entry.name), { throwIfNoEntry: false });
        if (stat && Math.max(stat.mtimeMs, stat.birthtimeMs) >= Number(since)) made.push(`${prefix}${entry.name}`);
      }
    }
  };
  walk(cwd, '', 0);
  return made;
});
// Saves what was edited in the side panel, under a new name if it was renamed.
// Anything that would be lost is asked about first (force says go ahead).
handleWindowControl('claude:save', (_win, request) => {
  const { cwd, name, from, text, base, force } = request || {};
  if (!knownFolder(cwd)) return { error: 'That folder is not part of a chat.' };
  if (typeof text !== 'string' || text.length > MOST) return { error: 'That is too large to save here.' };
  try {
    const to = inChat(cwd, String(name).trim());
    if (!to) return { error: 'Save it inside the chat\'s folder.' };
    // Files there are run by Git and by Claude Code themselves.
    if (to.rest.split(path.sep).some((part) => /^\.(git|claude)$/i.test(part))) return { error: 'Files in .git and .claude are not saved from here.' };
    const source = from ? inChat(cwd, from)?.target : null;
    const there = fs.existsSync(to.target);
    if (there && fs.statSync(to.target).isDirectory()) return { error: 'That name is a folder.' };
    if (!force && there && to.target !== source) return { confirm: 'A file with that name is there already.' };
    if (!force && source && fs.existsSync(source) && fs.readFileSync(source, 'utf8') !== base) return { confirm: 'The file changed since you opened it.' };
    fs.mkdirSync(path.dirname(to.target), { recursive: true });
    if (source && source !== to.target && fs.existsSync(source)) fs.renameSync(source, to.target);
    fs.writeFileSync(to.target, text);
    return { rel: path.relative(to.root, to.target).replace(/\\/g, '/'), path: to.target };
  } catch (error) {
    return { error: `It could not be saved (${error.code || error.message}).` };
  }
});
handleWindowControl('claude:send', async (win, request) => {
  const options = cleanOptions(request);
  if (!knownFolder(options.cwd)) return { ok: false, error: 'Choose the folder for this chat first.' };
  const chat = String(options.chat || '');
  const owner = `claude:${chat}`;
  const count = () => `${stops[owner] || 0}.${stops.claude || 0}`;
  const asked = count();
  const name = CODE_TOOLS[toolNamed(options.tool)];
  if (options.mode === 'bypassPermissions' && !fullAccessAllowed) {
    fullAccessAllowed = await askUser({ title: `Give ${name} full access?`, text: options.cwd, risk: { level: 'high', reason: 'It will change files and run commands without asking' } }, owner);
    if (!fullAccessAllowed) return { ok: false, error: 'Full access was not given.' };
  }
  if (asked !== count()) return { ok: false, stopped: true };
  return getTool(options.tool).send(options, {
    event: (event) => { if (!win.isDestroyed()) win.webContents.send('claude:event', { ...event, chat }); },
    ask: (tool, input) => {
      if (quietRead(tool, input)) return Promise.resolve(true);
      const command = typeof input.command === 'string' ? input.command : '';
      // A change is asked about as the lines it takes out and puts in.
      const view = toolView('', tool, input);
      const change = view.added || view.removed ? [view.target, ...view.lines.map(([sign, line]) => `${sign} ${line}`)].join('\n') : '';
      // Where it really leads, so a link or a short name cannot hide the target.
      const aimed = input.file_path || input.path || input.notebook_path;
      let where = '';
      try {
        where = typeof aimed === 'string' ? `Path: ${canonical(path.resolve(options.cwd, aimed))}` : command ? `In: ${canonical(options.cwd)}` : input.url ? `Goes to: ${input.url}` : '';
      } catch { where = `Path: ${aimed}`; }
      const passed = command ? security.envSummary() + (toolNamed(options.tool) === 'claude' && getAgent().info().claudeEnv ? '\nIts own sign-in variables are passed on too.' : '') : '';
      return askUser({ title: `${name} wants to use ${tool}`, text: [command || change || JSON.stringify(input, null, 2), where, passed].filter(Boolean).join('\n\n').slice(0, 20000),
        risk: command ? risk(command) : { level: 'medium', reason: 'Changes or reads something on this computer' } }, owner);
    }
  });
});
handleWindowControl('claude:stop', (_win, chat) => {
  stop(typeof chat === 'string' ? `claude:${chat}` : 'claude');
  for (const tool of Object.values(codeTools)) tool.stop(typeof chat === 'string' ? chat : undefined);
});
handleWindowControl('claude:login-state', (_win, tool) => getTool(tool).loginState());
handleWindowControl('claude:login-cancel', (_win, tool) => getTool(tool).endLogin());
handleWindowControl('claude:login', (_win, tool) => (getTool(tool).login() ? '' : `${CODE_TOOLS[toolNamed(tool)]} was not found on this computer.`));

// A Python file is started with the Python found here, not with whatever the
// computer has set for .py files, which can be wrong.
async function openFile(file) {
  if (/\.pyw?$/i.test(file)) {
    const result = await getRunner().external('python', '', file);
    if (result.ok) return openTerminal(result.script);
  }
  return shell.openPath(file);
}

async function openTerminal(script) {
  // Windows and macOS open a .cmd or .command file in a terminal by themselves.
  if (!isLinux) return shell.openPath(script);
  for (const [name, ...args] of [['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['xterm', '-e']]) {
    const started = await new Promise((resolve) => {
      const child = require('node:child_process').spawn(name, [...args, script], { detached: true, stdio: 'ignore' });
      child.once('error', () => resolve(false));
      child.once('spawn', () => { child.unref(); resolve(true); });
    });
    if (started) return '';
  }
  return 'No terminal program was found.';
}

handleWindowControl('code:run', async (_win, request) => {
  const lang = String(request?.lang);
  const code = String(request?.code);
  const refused = await refusal(lang, code, request?.kind);
  if (refused) return refused;
  // Shown as it arrives; a program printing without end is cut off.
  let sent = 0;
  const onData = (text) => {
    if (sent < 200000) mainWindow?.webContents.send('code:output', text);
    sent += text.length;
  };
  return getRunner().run(lang, code, { onData });
});
handleWindowControl('code:input', (_win, text) => getRunner().input(String(text).slice(0, 10000)));
handleWindowControl('code:end', () => getRunner().endInput());
handleWindowControl('agent:undo', (_win, id) => getAgent().undo(String(id)));
handleWindowControl('code:download', async (_win, lang) => {
  try {
    await getRunner().download(String(lang), (value, unit) => mainWindow?.webContents.send('code:progress', `${value}${unit}`));
    return { ok: true };
  } catch (error) {
    return { ok: false, output: error.message };
  }
});
handleWindowControl('code:stop', () => stop('code'));

// Stop: the open question is answered no and running commands are ended.
handleWindowControl('agent:cancel', (_win, chat) => {
  stop(chat ? `agent:${chat}` : 'agent');
});
handleWindowControl('agent:set', async (_win, change) => {
  try {
    const state = await getAgent().set({ mode: change?.mode, chatMode: change?.chatMode, servers: change?.servers, chatServers: change?.chatServers, claudeServers: change?.claudeServers, codexServers: change?.codexServers, antigravityServers: change?.antigravityServers });
    if (typeof change?.antigravityServers === 'string') shareWithAntigravity();
    return state;
  } catch (error) {
    return { ...getAgent().info(), error: error.message };
  }
});
handleWindowControl('agent:workspace', async (win) => {
  const picked = await dialog.showOpenDialog(win, { title: 'Workspace folder for tools', properties: ['openDirectory', 'createDirectory'] });
  return picked.canceled ? getAgent().info() : getAgent().set({ workspace: picked.filePaths[0] });
});

// The page asks here, so versions are compared in one place only.
handleWindowControl('update:check', async () => {
  try {
    const found = await updater.findUpdate(app.getVersion(), (url, options) => net.fetch(url, options));
    return { version: found?.version || null };
  } catch (error) {
    return { error: error.message };
  }
});

let updating = false;
async function installUpdate(win) {
  if (updating) return { status: 'busy' };
  updating = true;
  let splash = null;
  try {
    const fetcher = (url, options) => net.fetch(url, options);
    const target = updater.installTarget({
      packaged: app.isPackaged, platform: process.platform, arch: process.arch, execPath: process.execPath, env: process.env
    });
    const update = await updater.findUpdate(app.getVersion(), fetcher, target?.asset);
    if (!update) return { status: 'latest' };
    if (!target) return { status: 'manual', version: update.version };
    // Windows shows its own starting screen once the new exe unpacks.
    const onProgress = (percent) => {
      win.webContents.send('update:progress', percent);
      if (process.platform !== 'win32') (splash ||= createSplash()).progress(percent);
    };
    await updater.install(update, target, fetcher, onProgress, process.argv.slice(1));
    saveLogin();
    setTimeout(() => app.quit(), 300);
    return { status: 'restarting' };
  } catch (error) {
    splash?.close();
    return { status: 'error', message: error.message };
  } finally {
    updating = false;
  }
}
handleWindowControl('update:install', installUpdate);

handleWindowControl('app:configure', (_win, options) => {
  // A hidden window comes back on opening OmniChat again, even with no tray shown.
  onClose = ['tray', 'quit'].includes(options?.onClose) ? options.onClose : 'ask';
  globalShortcut.unregisterAll();
  let hotkeyOk = false;
  if (options?.hotkey === true) {
    hotkeyOk = globalShortcut.register(HOTKEY, toggleWindow);
    if (!hotkeyOk || process.platform !== 'win32') {
      hotkeyOk = globalShortcut.register(BACKUP_HOTKEY, toggleWindow) || hotkeyOk;
    }
  }
  // On unless the user turned it off.
  if (options?.cleanOld === true) removeOldCopies().catch((error) => console.warn('Older copies stay', error.message));
  const askOk = options?.ask === true && globalShortcut.register(ASK_HOTKEY, askSelection);
  return { hotkeyOk, askOk };
});

// Unless the user turned it off, older copies go to the Trash after an update.
async function removeOldCopies() {
  if (!app.isPackaged) return;
  const home = app.getPath('home');
  const extra = isMac ? ['/Applications', path.join(home, 'Applications')] : process.platform === 'linux' ? [path.join(home, 'Applications')] : [];
  const { removed, freed } = await cleanOld({
    trash: (file) => shell.trashItem(file),
    platform: process.platform, version: app.getVersion(),
    current: shortcuts.appPath({ packaged: true, platform: process.platform, execPath: process.execPath, env: process.env }),
    folders: [app.getPath('downloads'), app.getPath('desktop'), ...extra],
    note: path.join(app.getPath('userData'), 'copies.json')
  });
  if (!removed.length || !Notification.isSupported()) return;
  const body = `Moved ${removed.length} older ${removed.length === 1 ? 'copy' : 'copies'} of OmniChat to the ${process.platform === 'win32' ? 'Recycle Bin' : 'Trash'} (${Math.max(1, Math.round(freed / 1048576))} MB).`;
  new Notification({ title: 'OmniChat updated', body, icon: ICON }).show();
}

const gpu = createGpuGuard({ app });
app.on('child-process-gone', (_event, details) => gpu.gone(details));

if (gpu.start()) {
  app.exit(0);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('will-quit', () => {
    for (const tool of Object.values(codeTools)) tool.stop();
    for (const tool of Object.values(codeTools)) tool.endLogin();
  });
  app.on('activate', showWindow);
  app.on('before-quit', () => { quitting = true; });

app.whenReady().then(async () => {
    // Without an Edit menu, macOS has no copy, paste or quit shortcuts.
    Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
    // Up until the window is ready. The portable exe shows the same on Windows.
    const splash = app.isPackaged && process.platform !== 'win32' ? createSplash() : null;
    try {
      await startServer();
    } catch (error) {
      dialog.showErrorBox('OmniChat could not start', `Local port ${PORT} is unavailable.\n\n${error.message}`);
      app.quit();
      return;
    }
    restrictPermissions();
    addKeys();
    // macOS takes its Dock icon from the app bundle, which a source run lacks.
    if (isMac && !app.isPackaged) app.dock.setIcon(ICON);
    createWindow();
    if (splash) mainWindow.once('ready-to-show', () => splash.close());
    // A copy set up from the app comes back by itself.
    getLocalModels().start({ ownOnly: true }).catch(() => {});
    // MCP servers start now, so the first message does not wait for them.
    getAgent().list().catch(() => {});
    // Every start repoints the shortcuts, so they follow updates and a newer
    // copy that was downloaded by hand.
    try {
      shortcuts.sync({
        packaged: app.isPackaged, version: app.getVersion(), platform: process.platform, execPath: process.execPath, env: process.env,
        desktop: app.getPath('desktop'), home: app.getPath('home'), appData: app.getPath('appData'),
        userData: app.getPath('userData'), icon: path.join(__dirname, 'assets/icon.png'), shell
      });
    } catch (error) {
      console.warn('No shortcut', error.message);
    }
    // The portable exe reads this to open the running copy without unpacking again.
    if (process.env.PORTABLE_EXECUTABLE_FILE) {
      try {
        fs.writeFileSync(runningNote(), Buffer.from(process.execPath, 'utf16le'));
      } catch (error) {
        console.warn(error.message);
      }
    }
    try {
      createTray();
    } catch (error) {
      console.warn('No system tray', error.message);
    }
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    spotify.stop();
    globalShortcut.unregisterAll();
    agent?.close();
    watcher?.close();
    localModels?.stop();
    tray?.destroy();
    if (process.env.PORTABLE_EXECUTABLE_FILE) fs.rmSync(runningNote(), { force: true });
    saveLogin();
    server?.close();
  });
}
