'use strict';

// macOS and Linux: the starting screen Windows shows while its portable exe
// unpacks, also used to show how far an update is. Windows has its own.
const { BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

function createSplash() {
  const image = fs.readFileSync(path.join(__dirname, 'assets/splash.bmp')).toString('base64');
  const page = `<!doctype html><meta charset="utf-8"><title>OmniChat</title><style>
body{margin:0;overflow:hidden;font:12px system-ui,sans-serif;color:#e8e9ee}
img{display:block;width:100vw;height:100vh}
#update{position:fixed;left:60px;right:60px;bottom:14px;text-align:center}
#track{margin-top:5px;height:4px;border-radius:999px;background:#22252e;overflow:hidden}
#bar{height:100%;width:0;background:#7c9cff}
</style><img src="data:image/bmp;base64,${image}" alt="Starting OmniChat">
<div id="update" hidden><span id="label"></span><div id="track"><div id="bar"></div></div></div>`;
  const win = new BrowserWindow({
    width: 420, height: 240, center: true, frame: false, resizable: false, maximizable: false, fullscreenable: false,
    show: false, backgroundColor: '#090A0D', title: 'OmniChat',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  win.once('ready-to-show', () => win.show());
  const loaded = win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
  let shown = -1;

  return {
    window: win,
    // Called for every piece of a download, so only a new number is drawn.
    progress(percent) {
      const value = Math.max(0, Math.min(100, Math.floor(percent) || 0));
      if (value === shown) return Promise.resolve();
      shown = value;
      const text = value < 100 ? `Updating ${value}%` : 'Installing the update';
      return loaded.then(() => win.webContents.executeJavaScript(
        `document.getElementById('update').hidden=false;document.getElementById('label').textContent=${JSON.stringify(text)};document.getElementById('bar').style.width='${value}%'`
      )).catch(() => {});
    },
    close() {
      if (!win.isDestroyed()) win.destroy();
    }
  };
}

module.exports = { createSplash };
