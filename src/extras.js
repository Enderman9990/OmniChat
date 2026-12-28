// The toolbox: prompts, schedules, tool permissions, backup, ranking and app
// options.
import * as store from './store.js';
import { $, escapeHtml } from './dom.js';
import { initBackup, autoBackup, exportBackup, importBackup } from './backup.js';
import { initUpdates, checkForUpdate } from './updates.js';
import { initSlashMenu } from './slash-menu.js';
import { selectSegment, slidePill } from './appearance.js';
import { passed, dayKey } from './schedule.js';

let app; // hooks supplied by app.js

/* ---------- toolbox ---------- */

let tab = 'prompts';

export function openToolbox(next = 'prompts') {
  app.closeOverlays();
  tab = next;
  $('#toolOverlay').classList.add('open');
  renderTool();
}

function promptsPanel(body, prefs) {
  body.innerHTML = `<p class="tool-note">Type <kbd>/</kbd> at the start of a message to insert one.</p>
    ${prefs.prompts.map((p) => `<div class="tool-row spot"><i class="ph-fill ph-lightning lead"></i>
      <div class="tool-text"><strong>/${escapeHtml(p.title)}</strong><span>${escapeHtml(p.text)}</span></div>
      <button class="icon-btn" data-remove="${p.id}" title="Delete"><i class="ph ph-trash"></i></button></div>`).join('')}
    <form class="tool-form" id="promptForm">
      <input name="title" placeholder="Short name" maxlength="30" required spellcheck="false">
      <textarea name="text" rows="3" placeholder="The prompt text" required></textarea>
      <button class="btn primary"><i class="ph-bold ph-plus"></i> Save prompt</button>
    </form>`;
}

function schedulePanel(body, prefs) {
  body.innerHTML = `<p class="tool-note">Each runs once a day while OmniChat is open or in the tray, and answers in a new chat. It can search the web, and cannot change anything.</p>
    ${prefs.schedules.map((s) => `<div class="tool-row spot"><i class="ph-fill ph-clock lead"></i>
      <div class="tool-text"><strong>${escapeHtml(s.title)}</strong><span>${escapeHtml(s.time)} ${s.days === 'weekdays' ? 'on weekdays' : 'every day'} · ${escapeHtml(s.prompt)}</span></div>
      <label class="check" title="On or off"><input type="checkbox" data-schedule="${escapeHtml(s.id)}" ${s.on ? 'checked' : ''}></label>
      <button class="icon-btn" data-run-now="${escapeHtml(s.id)}" title="Run now"><i class="ph ph-play"></i></button>
      <button class="icon-btn" data-unschedule="${escapeHtml(s.id)}" title="Delete"><i class="ph ph-trash"></i></button></div>`).join('')}
    <form class="tool-form" id="scheduleForm">
      <input name="title" placeholder="Name, such as Morning news" maxlength="40" required spellcheck="false">
      <textarea name="text" rows="3" placeholder="What to ask, such as: Summarize today's top tech news" required></textarea>
      <div class="schedule-when"><input type="time" name="time" value="08:00" required><select name="days"><option value="daily">Every day</option><option value="weekdays">Weekdays</option></select>
      <button class="btn primary"><i class="ph-bold ph-plus"></i> Add schedule</button></div>
    </form>`;
}

function backupPanel(body) {
  body.innerHTML = `<div class="tool-card spot"><strong><i class="ph-fill ph-download-simple"></i>Export</strong><span>All chats, prompts, rankings and preferences in one file.</span>
      <label class="check"><input type="checkbox" id="backupKeys">Include my API keys (saved as readable text)</label>
      <button class="btn primary" id="backupExport"><i class="ph ph-download-simple"></i> Export backup</button></div>
    <div class="tool-card spot"><strong><i class="ph-fill ph-upload-simple"></i>Restore</strong><span>Adds the chats from a backup to the ones here. Nothing is deleted.</span>
      <input type="file" id="backupFile" accept=".json" hidden>
      <button class="btn" id="backupImport"><i class="ph ph-upload-simple"></i> Choose backup file</button></div>
    <div class="tool-card spot"><strong><i class="ph-fill ph-clock"></i>Automatic backup</strong><span id="backupWhere">Off. A daily copy of your chats, without API keys, in a folder you pick. The last seven days are kept.</span>
      <button class="btn" id="backupFolder"><i class="ph ph-folder-open"></i> Choose folder</button>
      <button class="btn" id="backupOff" hidden><i class="ph ph-x"></i> Turn off</button></div>`;
  showBackupFolder('get');
}

async function showBackupFolder(action) {
  const folder = await window.omni?.backup?.folder(action);
  const where = $('#backupWhere');
  if (!where || folder === undefined) return;
  where.textContent = folder
    ? `On: a copy of your chats, without API keys, is saved daily to ${folder}. The last seven days are kept.`
    : 'Off. A daily copy of your chats, without API keys, in a folder you pick. The last seven days are kept.';
  $('#backupOff').hidden = !folder;
  if (action === 'pick') autoBackup();
}

function rankingPanel(body, prefs) {
  const table = {};
  for (const { winner, loser } of Object.values(prefs.votes)) {
    (table[winner] ||= [0, 0])[0] += 1;
    (table[loser] ||= [0, 0])[1] += 1;
  }
  const rows = Object.entries(table).sort(([, a], [, b]) => b[0] / (b[0] + b[1]) - a[0] / (a[0] + a[1]) || b[0] - a[0]);
  body.innerHTML = rows.length
    ? rows.map(([model, [wins, losses]], i) => `<div class="tool-row spot rank">
        <b>${i + 1}</b><div class="tool-text"><strong>${escapeHtml(model)}</strong><span>${wins} won, ${losses} lost</span>
        <div class="meter"><i style="width:${Math.round((wins / (wins + losses)) * 100)}%"></i></div></div>
        <em>${Math.round((wins / (wins + losses)) * 100)}%</em></div>`).join('')
    : '<div class="list-empty">No votes yet. Turn on Arena, ask something, then press "Prefer this" under the better answer.</div>';
}

function appPanel(body, prefs) {
  body.innerHTML = `<div class="tool-card spot"><strong><i class="ph-fill ph-app-window"></i>Window</strong>
      <label class="check"><input type="checkbox" data-pref="hotkey" ${prefs.hotkey ? 'checked' : ''}>Open OmniChat from anywhere with ${{ darwin: 'Cmd', linux: 'Super' }[window.omni?.platform] || 'Alt'}+Space</label>
      <label class="check"><input type="checkbox" data-pref="askHotkey" ${prefs.askHotkey ? 'checked' : ''}>Highlight text anywhere, then press ${window.omni?.platform === 'darwin' ? 'Option' : 'Alt'}+Shift+Space to ask about it</label>
      <label class="check"><input type="checkbox" data-pref="trashOld" ${prefs.trashOld ? 'checked' : ''}>After an update, move older copies of OmniChat to the ${window.omni?.platform === 'win32' ? 'Recycle Bin' : 'Trash'}</label>
      <label class="pick" ${window.omni?.platform === 'linux' ? 'hidden' : ''}>When I close the window<select data-on-close>${Object.entries({ ask: 'Ask me', tray: 'Keep running in the tray', quit: 'Quit' }).map(([value, label]) => `<option value="${value}" ${prefs.onClose === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <span id="hotkeyNote"></span></div>
    <div class="tool-card spot"><strong><i class="ph-fill ph-frame-corners"></i>Size</strong>
      <label class="pick">Text and controls<select data-size>${Object.entries({ auto: 'Auto (fits your screen)', small: 'Small', normal: 'Normal', large: 'Large', custom: 'Custom' }).map(([value, label]) => `<option value="${value}" ${prefs.uiSize === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <details class="size-more" ${prefs.uiSize === 'custom' ? 'open' : ''}><summary><i class="ph ph-sliders-horizontal"></i>Advanced: <span id="sizeValue">${Math.round(prefs.uiScale * 100)}%</span></summary>
        <input type="range" data-scale min="70" max="160" step="5" value="${Math.round(prefs.uiScale * 100)}" aria-label="Exact size">
        <button class="btn" id="sizeReset"><i class="ph ph-arrow-counter-clockwise"></i> Reset to Auto</button></details></div>
    <div class="tool-card spot"><strong><i class="ph-fill ph-spotify-logo"></i>Spotify</strong>
      ${window.omni?.platform === 'linux' ? '<span>The Spotify player works on Windows and macOS. Linux is not supported.</span>'
  : `<label class="check"><input type="checkbox" data-pref="spotify" ${prefs.spotify ? 'checked' : ''}>Show a small player in the sidebar while Spotify is open</label>
      <label class="check"><input type="checkbox" data-pref="spotifyBeat" ${prefs.spotifyBeat ? 'checked' : ''}>Move its lines to the music</label>
      <span>The lines follow this computer's sound, which is only measured here, never saved or sent.${window.omni?.platform === 'darwin' ? ' macOS 14.2 or newer asks once for permission to record system audio.' : ''}</span>`}</div>
    <div class="tool-card spot"><strong><i class="ph-fill ph-microphone"></i>Voice input</strong>
      <label class="pick">Microphone<select data-mic><option value="">System default</option></select></label>
      <label class="pick">Voice model<select data-voice>${Object.entries({ small: 'More accurate (190 MB)', base: 'Light (60 MB)' }).map(([value, label]) => `<option value="${value}" ${prefs.voiceQuality === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <span>Speech is turned into text on this computer, in about 100 languages. The download happens the first time you use the mic.</span></div>
    <div class="tool-card spot"><strong><i class="ph-fill ph-sparkle"></i>Updates</strong><span id="versionLine">Version ${escapeHtml(app.version || 'unknown')}</span>
      <label class="check"><input type="checkbox" data-pref="autoUpdateCheck" ${prefs.autoUpdateCheck ? 'checked' : ''}>Check GitHub for a new version at startup</label>
      <button class="btn" id="updateCheck"><i class="ph ph-arrows-clockwise"></i> Check now</button></div>`;
  listMicrophones();
}

const PANELS = { prompts: promptsPanel, schedule: schedulePanel, backup: backupPanel, ranking: rankingPanel, app: appPanel };

function renderTool() {
  selectSegment($('#toolTabs'), $(`#toolTabs [data-tool="${tab}"]`));
  PANELS[tab]($('#toolBody'), app.prefs);
}

// Device names are only given out once the app has microphone permission.
async function listMicrophones() {
  const select = $('[data-mic]');
  if (!select) return;
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && !['default', 'communications'].includes(d.deviceId));
  devices.forEach((d, i) => select.add(new Option(d.label || `Microphone ${i + 1}`, d.deviceId)));
  select.value = app.prefs.mic;
  if (select.value !== app.prefs.mic) select.value = '';
}

/* ---------- permissions ---------- */

const MODES = [
  ['review', 'Ask first', 'ph-shield-check', 'Searches and reads by itself. Shows every file change, command and app for you to allow.'],
  ['auto', 'Auto', 'ph-lightning', 'Also writes files in the workspace without asking. Commands and apps still ask.'],
  ['full', 'Full access', 'ph-warning', 'Never asks, even to delete. A web page the model reads could trick it into running something.'],
  ['read', 'Read only', 'ph-eye', 'Reads your workspace and searches the web. Asks before reading anything else. Nothing is changed.'],
  ['off', 'Off', 'ph-prohibit', 'Plain chat without tools.']
];
// Claude Code's own, the same choices as under its text box.
const CLAUDE_MODES = [
  ['manual', 'Ask first', 'ph-shield-check', 'Asks before changing files or running commands.'],
  ['plan', 'Plan only', 'ph-eye', 'Reads and plans. Nothing is changed.'],
  ['acceptEdits', 'Accept edits', 'ph-pencil-simple', 'Changes files without asking. Commands still ask.'],
  ['auto', 'Auto', 'ph-lightning', 'Claude Code decides what is safe to do without asking.'],
  ['bypassPermissions', 'Full access', 'ph-warning', 'Never asks, even to delete.']
];
// Codex and Antigravity, with the choices under their own text boxes.
const CODEX_MODES = CLAUDE_MODES.map((mode) => (mode[0] === 'auto' ? ['auto', 'Auto', 'ph-lightning', 'Codex decides what is safe to do without asking.'] : mode));
const AGY_MODES = [['manual', 'Safe tools only', 'ph-shield-check', 'Uses only the tools Antigravity counts as safe.'], ...CODEX_MODES.slice(1).map(([id, label, icon, note]) => [id, label, icon, note.replace('Codex', 'Antigravity')])];
// The views that are a tool on this computer, each with its own saved choice.
const TOOL_MODES = { claude: CLAUDE_MODES, codex: CODEX_MODES, antigravity: AGY_MODES };
const fieldOf = (kind) => (kind === 'chat' ? 'chatMode' : 'mode');

// The button in the title bar says what the view on show may do.
export async function showAgentMode(info) {
  const state = info || await window.omni?.agent?.info();
  if (!state) return;
  const mode = state[fieldOf(document.body.dataset.brand)];
  const [, label] = MODES.find(([id]) => id === mode);
  $('#agentLabel').textContent = `Tools: ${label}`;
  $('#agentBtn').classList.toggle('active', mode !== 'off');
}

function renderRules(state) {
  const claude = mcpKind === 'claude';
  const own = TOOL_MODES[mcpKind];
  const chosen = own ? app.prefs[`${mcpKind}Mode`] : state[fieldOf(mcpKind)];
  const choices = (own || MODES).map(([id, label, icon, note]) => `<button type="button" class="mode${chosen === id ? ' selected' : ''}" data-mode="${id}"><i class="${chosen === id ? 'ph-fill' : 'ph'} ${icon}"></i><span><b>${label}</b><small>${note}</small></span></button>`).join('');
  const rest = own ? '' : `<div class="tool-card spot"><strong><i class="ph-fill ph-folder-open"></i>Workspace</strong><span>${escapeHtml(state.workspace)}</span>
      <button type="button" class="btn" data-workspace><i class="ph ph-folder-open"></i> Choose folder</button></div>`;
  $('#mcpRules').innerHTML = `<div class="tool-card spot"><strong><i class="ph-fill ph-shield-check"></i>Permissions</strong>${choices}
      ${own ? '' : '<span>Deleting is allowed except in Read only. Formatting a drive is always refused.</span>'}</div>${rest}
    <div class="tool-card spot"><strong><i class="ph-fill ph-key"></i>Variables</strong>
      <label class="pick">Variables commands and code may see<input type="text" id="passEnv" spellcheck="false" placeholder="MY_PROJECT_PATH" value="${escapeHtml((state.passEnv || []).join(', '))}"></label>
      ${claude ? `<label class="check"><input type="checkbox" id="claudeEnv" ${state.claudeEnv ? 'checked' : ''}>Give Claude Code my Anthropic, AWS, Azure and Google sign-in variables</label>` : ''}
      <span>Keys and passwords are kept from commands unless listed here. This stops them being handed down only: a command can still read sign-ins saved in files, such as ~/.aws or ~/.config/gh.</span></div>`;
}

async function changeAgent(change) {
  // A change that needs a yes waits on its own window; say so.
  const waiting = change && setTimeout(() => app.toast('Answer the Allow window to finish this change.'), 700);
  const before = change ? null : (await window.omni.agent.info())?.workspace;
  const state = change ? await window.omni.agent.set(change) : await window.omni.agent.pickWorkspace();
  clearTimeout(waiting);
  // Opening another folder is coding work.
  if (before && state?.workspace && state.workspace !== before) app.openCode();
  if (!state) return;
  if (state.error) return app.toast(`Not saved: ${state.error}`);
  showAgentMode(state);
  renderRules(state);
}

function chooseMode(mode) {
  if (!TOOL_MODES[mcpKind]) return changeAgent({ [fieldOf(mcpKind)]: mode });
  app.prefs[`${mcpKind}Mode`] = mode;
  app.persistPrefs();
  const select = (app.prefs.codeTool || 'claude') === mcpKind && $('#ccMode');
  if (select) {
    select.value = mode;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return window.omni.agent.info().then(renderRules);
}

/* ---------- MCP servers, a list for each view ---------- */

const MCP = {
  chat: ['chatServers', 'For Chat', 'Tools for the regular chat. Web search, files, commands and apps are built in.'],
  code: ['servers', 'For Code', 'Tools for Code mode, on top of the built-in ones.'],
  claude: ['claudeServers', 'For Claude Code', 'Added to the servers Claude Code already has in its own settings.'],
  codex: ['codexServers', 'For Codex', 'Added to the servers Codex already has in its own settings, for chats in OmniChat.'],
  antigravity: ['antigravityServers', 'For Antigravity', 'Antigravity has one list for this computer, so these are saved in it, with names starting omnichat-. Its terminal sees them too.']
};
let mcpKind = 'chat';

async function showMcp(kind) {
  mcpKind = kind;
  const state = await window.omni?.agent?.info();
  if (!state) return;
  const [field, title, about] = MCP[kind];
  selectSegment($('#mcpTabs'), $(`#mcpTabs [data-mcp="${kind}"]`));
  $('#mcpTitle').textContent = title;
  $('#mcpAbout').textContent = about;
  $('#mcpServers').value = state[field] || '';
  renderRules(state);
}

function initMcp() {
  const close = () => $('#mcpOverlay').classList.remove('open');
  const open = async () => {
    app.closeOverlays();
    $('#mcpOverlay').classList.add('open');
    // It opens on the list of the view it was opened from.
    await showMcp(document.body.classList.contains('claude') ? app.prefs.codeTool || 'claude' : app.prefs.mode === 'code' ? 'code' : 'chat');
    requestAnimationFrame(() => slidePill($('#mcpTabs')));
  };
  $('#mcpBtn').addEventListener('click', open);
  $('#agentBtn').addEventListener('click', open);
  $('#mcpRules').addEventListener('click', (event) => {
    const mode = event.target.closest('[data-mode]');
    if (mode) chooseMode(mode.dataset.mode);
    else if (event.target.closest('[data-workspace]')) changeAgent();
  });
  $('#mcpRules').addEventListener('change', (event) => {
    if (event.target.id === 'passEnv') changeAgent({ passEnv: event.target.value });
    if (event.target.id === 'claudeEnv') changeAgent({ claudeEnv: event.target.checked });
  });
  $('#mcpClose').addEventListener('click', close);
  $('#mcpOverlay').addEventListener('pointerdown', (event) => { if (event.target === event.currentTarget) close(); });
  $('#mcpTabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-mcp]');
    if (button) showMcp(button.dataset.mcp);
  });
  $('#mcpSave').addEventListener('click', async () => {
    const [field] = MCP[mcpKind];
    const text = $('#mcpServers').value;
    const waiting = setTimeout(() => app.toast('Answer the Allow window to finish this change.'), 700);
    const state = await window.omni.agent.set({ [field]: text });
    clearTimeout(waiting);
    app.toast(state.error ? `Not saved: ${state.error}` : state[field] === text ? 'Servers saved' : 'Not saved');
  });
}

/* ---------- size and keyring ---------- */

function setSize(size, scale) {
  if (size !== app.prefs.uiSize || scale !== app.prefs.uiScale) {
    app.prefs.uiSize = size;
    app.prefs.uiScale = scale;
    app.persistPrefs();
  }
  window.omni?.setSize(size, scale);
}

// Looked for quietly: only a Linux computer that cannot encrypt keys hears of it.
async function offerKeyring() {
  if (app.prefs.keyringAsked) return;
  const found = await window.omni?.keyring.status();
  if (!found) return;
  const where = { kde: 'KDE', gnome: 'a GNOME-style desktop', other: 'a desktop without one of its own' }[found.desktop];
  $('#keyringText').textContent = `This computer has no system keyring, so API keys are not saved and have to be typed again each time you start OmniChat. To keep them, for ${where}, install ${found.wallet}${found.command ? ' by pasting this into a terminal:' : ' with your software manager.'}`;
  $('#keyringCommand').textContent = found.command;
  $('#keyringRow').hidden = !found.command;
  $('#keyringInstall').hidden = !found.canInstall;
  $('#keyringOverlay').classList.add('open');
}

function bindKeyring() {
  const close = () => $('#keyringOverlay').classList.remove('open');
  $('#keyringLater').addEventListener('click', close);
  $('#keyringNever').addEventListener('click', () => {
    app.prefs.keyringAsked = true;
    app.persistPrefs();
    close();
  });
  $('#keyringCopy').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('#keyringCommand').textContent);
    app.toast('Copied');
  });
  $('#keyringInstall').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    const done = await window.omni.keyring.install();
    button.disabled = false;
    if (!done) return app.toast('Not installed. You can paste the command into a terminal instead.');
    close();
    app.toast('Installed. Log out and back in to start using it.');
  });
}

/* ---------- native options ---------- */

export async function applyNative() {
  const result = await window.omni?.configure({ hotkey: app.prefs.hotkey, onClose: app.prefs.onClose, ask: app.prefs.askHotkey, cleanOld: app.prefs.trashOld });
  if ((app.prefs.hotkey && result && !result.hotkeyOk) || (app.prefs.askHotkey && result && !result.askOk)) app.toast('A global shortcut is taken by another program.');
}

/* ---------- sign in through the web browser ---------- */

async function browserSignIn() {
  app.toast('Finish signing in in your browser, then allow OmniChat.');
  const token = await window.omni?.signInWithBrowser();
  if (!token || !window.puter) return;
  app.stop(); // the request still waiting on the popup cannot finish
  window.puter.setAuthToken(token);
  app.toast('Signed in. Press Regenerate or send your message again.');
}

/* ---------- start ---------- */

export async function initExtras(hooks) {
  app = hooks;
  initMcp();
  initBackup(hooks);
  initUpdates(hooks);
  initSlashMenu(hooks.prefs);
  $('#toolBtn').addEventListener('click', () => openToolbox());
  showAgentMode();
  $('#toolClose').addEventListener('click', app.closeOverlays);
  $('#toolOverlay').addEventListener('pointerdown', (event) => {
    if (event.target === event.currentTarget) app.closeOverlays();
  });
  $('#toolTabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-tool]');
    if (!button) return;
    tab = button.dataset.tool;
    renderTool();
  });
  const body = $('#toolBody');
  body.addEventListener('submit', (event) => {
    event.preventDefault();
    if (event.target.id === 'scheduleForm') {
      const fields = event.target.elements;
      const title = fields.title.value.trim();
      const prompt = fields.text.value.trim();
      const time = fields.time.value;
      if (!title || !prompt || !time) return;
      // A time already gone today waits for tomorrow.
      const now = new Date();
      app.prefs.schedules.push({ id: store.uid(), title, prompt, time, days: fields.days.value, model: app.model().id, on: true, last: passed(time, now) ? dayKey(now) : '' });
      app.persistPrefs();
      return renderTool();
    }
    const title = event.target.elements.title.value.trim().replace(/^\//, '');
    const text = event.target.elements.text.value.trim();
    if (!title || !text) return;
    app.prefs.prompts.push({ id: store.uid(), title, text });
    app.persistPrefs();
    renderTool();
  });
  body.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove]');
    const unschedule = event.target.closest('[data-unschedule]');
    const now = event.target.closest('[data-run-now]');
    if (now) {
      app.closeOverlays();
      app.runSchedule(app.prefs.schedules.find((s) => s.id === now.dataset.runNow));
    } else if (unschedule) {
      app.prefs.schedules = app.prefs.schedules.filter((s) => s.id !== unschedule.dataset.unschedule);
      app.persistPrefs();
      renderTool();
    } else if (remove) {
      app.prefs.prompts = app.prefs.prompts.filter((p) => p.id !== remove.dataset.remove);
      app.persistPrefs();
      renderTool();
    } else if (event.target.closest('#backupExport')) exportBackup();
    else if (event.target.closest('#backupFolder')) showBackupFolder('pick');
    else if (event.target.closest('#backupOff')) showBackupFolder('off');
    else if (event.target.closest('#backupImport')) $('#backupFile').click();
    else if (event.target.closest('#updateCheck')) checkForUpdate(true);
    else if (event.target.closest('#sizeReset')) {
      setSize('auto', 1);
      renderTool();
    }
  });
  body.addEventListener('input', (event) => {
    if ('scale' in event.target.dataset) $('#sizeValue').textContent = `${event.target.value}%`;
  });
  body.addEventListener('change', (event) => {
    if (event.target.id === 'backupFile' && event.target.files[0]) return importBackup(event.target.files[0]);
    // Applied on letting go, so the slider does not move while it is dragged.
    if ('scale' in event.target.dataset) {
      setSize('custom', event.target.value / 100);
      $('[data-size]').value = 'custom';
      return;
    }
    if ('size' in event.target.dataset) return setSize(event.target.value, app.prefs.uiScale);
    if ('onClose' in event.target.dataset) {
      app.prefs.onClose = event.target.value;
      app.persistPrefs();
      return applyNative();
    }
    if ('voice' in event.target.dataset) {
      app.prefs.voiceQuality = event.target.value;
      return app.persistPrefs();
    }
    if ('mic' in event.target.dataset) {
      app.prefs.mic = event.target.value;
      return app.persistPrefs();
    }
    if (event.target.dataset.schedule) {
      const schedule = app.prefs.schedules.find((s) => s.id === event.target.dataset.schedule);
      schedule.on = event.target.checked;
      // Switching one back on does not make up for the time already gone today.
      if (schedule.on && passed(schedule.time, new Date())) schedule.last = dayKey(new Date());
      return app.persistPrefs();
    }
    const { pref } = event.target.dataset;
    if (!pref) return;
    app.prefs[pref] = event.target.checked;
    app.persistPrefs();
    if (pref === 'spotify') app.spotify?.shown();
    if (pref === 'spotifyBeat') app.spotify?.beat();
    if (pref !== 'autoUpdateCheck') applyNative();
  });

  document.querySelectorAll('[data-browser-signin]').forEach((button) => button.addEventListener('click', browserSignIn));
  bindKeyring();

  setSize(app.prefs.uiSize, app.prefs.uiScale);
  offerKeyring();
  app.version = await window.omni?.version();
  applyNative();
  if (app.prefs.autoUpdateCheck) checkForUpdate(false);
}
