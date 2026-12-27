'use strict';

// The starting screen of macOS and Linux shows the picture, then an update's percentage.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

BrowserWindow.prototype.show = function () {};
let failed = false;
const check = (name, value) => {
  if (value !== true) failed = true;
  console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value));
};

app.whenReady().then(async () => {
  try {
    const splash = require(path.join(__dirname, '..', 'splash.js')).createSplash();
    await splash.progress(42.7);
    const js = (code) => splash.window.webContents.executeJavaScript(code);
    check('the starting picture is shown', await js("document.querySelector('img').naturalWidth") === 420);
    check('the percentage is shown', await js("document.getElementById('label').textContent") === 'Updating 42%');
    await splash.progress(100);
    check('then that it installs', await js("document.getElementById('label').textContent") === 'Installing the update');
    splash.close();
    check('it closes', splash.window.isDestroyed() === true);
  } catch (error) {
    check(error.message, false);
  }
  app.exit(failed ? 1 : 0);
});
