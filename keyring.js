'use strict';

// Linux only: which keyring Chromium should be told to use. It only picks one by
// itself on desktops it knows, and on KDE it looks for KWallet alone.
const fs = require('node:fs');
const path = require('node:path');

function desktop(env) {
  const name = `${env.XDG_CURRENT_DESKTOP || ''}:${env.DESKTOP_SESSION || ''}`;
  if (/kde|plasma/i.test(name)) return 'kde';
  return /gnome|unity|xfce|cinnamon|deepin|pantheon|ukui/i.test(name) ? 'gnome' : 'other';
}

const onPath = (env) => (bin) => String(env.PATH || '').split(':')
  .some((dir) => fs.existsSync(path.posix.join(dir, bin)));

// The value for --password-store, or '' to leave the choice to Chromium.
function store(env, has = onPath(env)) {
  const kind = desktop(env);
  if (kind === 'other') return 'gnome-libsecret';
  const wallet = ['kwalletd6', 'kwalletd5', 'kwalletd'].some(has);
  return kind === 'kde' && !wallet && has('gnome-keyring-daemon') ? 'gnome-libsecret' : '';
}

module.exports = { desktop, store };
