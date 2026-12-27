'use strict';

// Linux keyrings: the right one is chosen, and the key vault says whether one
// works. KEYRING=none or KEYRING=present says which the real computer should be.
'use strict';

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(process.env.ROOT || path.join(__dirname, '..'));
if (process.env.VAULT_STORE) app.commandLine.appendSwitch('password-store', process.env.VAULT_STORE);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-keyring-'));
app.setPath('userData', profile);
BrowserWindow.prototype.show = function () {};
BrowserWindow.prototype.maximize = function () {};

let failed = false;
const check = (name, value) => {
  if (value !== true) failed = true;
  console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value));
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.once('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', async () => {
    try {
      const js = (code) => win.webContents.executeJavaScript(`(async()=>{const $=(s)=>document.querySelector(s);${code}})()`);
      await wait(2500);
      const vault = require(path.join(root, 'vault.js'));
      const real = vault.status();
      if (process.env.KEYRING === 'none') check('a computer without a keyring is told so', real === false);
      else if (process.env.KEYRING === 'present') check('a keyring is found and encrypts', real === true);
      else if (process.platform !== 'linux') check('only Linux is checked', real === null);
      else console.log('NOTE keyring works here:', real);
      check('there is no keyring prompt', await js("return $('#keyringOverlay') === null") === true);

      const { store } = require(path.join(root, 'keyring.js'));
      const has = (...bins) => (bin) => bins.includes(bin);
      check('an unknown desktop is pointed at a keyring', store({ XDG_CURRENT_DESKTOP: 'i3' }, has()) === 'gnome-libsecret' && store({}, has()) === 'gnome-libsecret');
      check('a known desktop is left alone', store({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }, has()) === '' && store({ XDG_CURRENT_DESKTOP: 'XFCE' }, has()) === '');
      check('KDE keeps KWallet', store({ XDG_CURRENT_DESKTOP: 'KDE' }, has('kwalletd6', 'gnome-keyring-daemon')) === '');
      check('KDE without KWallet uses the keyring it has', store({ XDG_CURRENT_DESKTOP: 'KDE' }, has('gnome-keyring-daemon')) === 'gnome-libsecret');
      const text = await js("return $('#keyStore').textContent");
      check('the key vault says what was found', real === null ? text.includes('system keychain') : text.includes(real ? 'your system keyring' : 'No working keyring') || text);
    } catch (error) {
      check(error.message, false);
    }
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* still in use; the system clears it */ }
    app.exit(failed ? 1 : 0);
  });
});
require(path.join(root, 'main.js'));
