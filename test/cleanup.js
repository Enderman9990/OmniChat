'use strict';

// Deleting older copies, only ever inside a temporary folder made here.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cleanOld } = require('../cleanup');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-cleanup-'));
let count = 0;
const ok = (value, label) => {
  assert.ok(value, label);
  count += 1;
  console.log('PASS', label);
};
function make(file, age = 0, text = 'x'.repeat(100)) {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  const at = new Date(Date.now() - age * 86400000);
  fs.utimesSync(full, at, at);
  return full;
}
const there = (file) => fs.existsSync(file);
// Stands in for the Trash: what is moved there can still be found.
const binned = [];
const trash = async (file) => {
  const to = path.join(root, 'trash', String(binned.length));
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(file, to);
  binned.push({ file, to });
};
const plist = (id, version) => `<plist><dict>\n<key>CFBundleIdentifier</key>\n<string>${id}</string>\n<key>CFBundleShortVersionString</key>\n<string>${version}</string>\n</dict></plist>`;

async function windows() {
  const current = make('win/run/OmniChat.exe');
  const versions = { 'OmniChat (1).exe': '2.0.6', 'OmniChat.exe': '2.0.7.0', 'OmniChat (2).exe': '2.0.9', 'OmniChat (3).exe': '2.0.8', 'OmniChat (4).exe': '' };
  const files = Object.fromEntries(Object.keys(versions).map((name) => [name, make(`win/down/${name}`)]));
  const other = make('win/down/Photo.exe');
  const shortcut = make('win/desk/OmniChat.lnk');
  const unfinished = make('win/run/OmniChat.exe.update');
  const options = {
    platform: 'win32', current, version: '2.0.8', folders: [path.join(root, 'win/down'), path.join(root, 'win/desk'), path.join(root, 'win/none')],
    note: path.join(root, 'win/copies.json'), trash, read: (list) => list.map((file) => versions[path.basename(file)])
  };
  ok((await cleanOld({ ...options, trash: undefined })).removed.length === 0 && there(files['OmniChat (1).exe']), 'with no Trash to move to, nothing is touched');
  const { removed, freed } = await cleanOld(options);
  ok(binned.length === 3 && binned.every((item) => there(item.to)), 'older copies are moved, not erased');
  ok(!there(files['OmniChat (1).exe']) && !there(files['OmniChat.exe']), 'older exes are deleted');
  ok(there(files['OmniChat (2).exe']) && there(files['OmniChat (3).exe']), 'a newer copy and one of the same version stay');
  ok(there(files['OmniChat (4).exe']), 'a file that is not OmniChat stays, whatever its name');
  ok(there(current) && there(other) && there(shortcut), 'the running copy, other programs and shortcuts stay');
  ok(!there(unfinished), 'an unfinished update is deleted');
  ok(removed.length === 3 && freed === 300, 'what was freed is counted');
  const later = make('win/down/OmniChat.exe');
  await cleanOld(options);
  ok(there(later), 'it happens once per version');
  await cleanOld({ ...options, version: '2.0.9' });
  ok(!there(later) && !there(files['OmniChat (3).exe']), 'and again after the next update');
}

async function mac() {
  const bundle = (folder, id, version) => {
    make(`${folder}/Contents/Info.plist`, 0, plist(id, version));
    return path.join(root, folder);
  };
  const current = bundle('mac/apps/OmniChat.app', 'app.omnichat.desktop', '2.0.8');
  fs.utimesSync(current, new Date(), new Date());
  const old = bundle('mac/down/OmniChat.app', 'app.omnichat.desktop', '2.0.6');
  const stranger = bundle('mac/down/OmniChat 2.app', 'com.someone.else', '1.0.0');
  const oldDmg = make('mac/down/OmniChat-mac-arm64.dmg', 30);
  const oldZip = make('mac/down/OmniChat-mac-arm64 (1).zip', 30);
  const newDmg = make('mac/down/OmniChat-mac-arm64-2.dmg', -1);
  const previous = bundle('mac/apps/OmniChat.app.previous', 'app.omnichat.desktop', '2.0.7');
  await cleanOld({ platform: 'darwin', current, version: '2.0.8', folders: [path.join(root, 'mac/down')], note: path.join(root, 'mac/copies.json'), trash });
  ok(!there(old) && !there(previous), 'an older app bundle and the one an update set aside are deleted');
  ok(there(current) && there(stranger), 'the running app and another maker\'s app stay');
  ok(!there(oldDmg) && !there(oldZip) && there(newDmg), 'older installers are deleted, a later download stays');
}

async function linux() {
  const current = make('linux/run/OmniChat-linux-x86_64.AppImage', 2);
  const old = make('linux/down/OmniChat-linux-x86_64.AppImage', 30);
  const later = make('linux/down/OmniChat-linux-x86_64 (1).AppImage', 0);
  const deb = make('linux/down/OmniChat-linux-amd64.deb', 30);
  const other = make('linux/down/Editor.AppImage', 30);
  const link = path.join(root, 'linux/down/OmniChat-linux-x86_64 (2).AppImage');
  try {
    fs.symlinkSync(other, link);
  } catch { /* Windows without the right to make links */ }
  const options = { platform: 'linux', current, version: '2.0.8', folders: [path.join(root, 'linux/down')], note: path.join(root, 'linux/copies.json'), trash };
  await cleanOld(options);
  ok(!there(old) && !there(deb), 'an older AppImage and package are deleted');
  ok(there(current) && there(later) && there(other), 'a later download and other programs stay');
  if (fs.lstatSync(link, { throwIfNoEntry: false })) ok(there(link), 'a link stays');
}

// The built exe says who it is, so this reads it the way the app does.
async function builtExe() {
  const built = path.join(__dirname, '..', 'dist', 'OmniChat.exe');
  if (process.platform !== 'win32' || !there(built)) return;
  const current = make('real/run/OmniChat.exe');
  const copy = path.join(root, 'real/down/OmniChat (1).exe');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(built, copy);
  const fake = make('real/down/OmniChat.exe');
  await cleanOld({ platform: 'win32', current, version: '99.0.0', folders: [path.dirname(copy)], note: path.join(root, 'real/copies.json'), trash });
  ok(!there(copy) && there(fake), 'Windows names the built exe as OmniChat, so an older one is deleted');
}

(async () => {
  try {
    await windows();
    await mac();
    await linux();
    await builtExe();
    console.log(`${count} passed`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().then(() => process.exit(0), (error) => {
  console.error(error.message);
  process.exit(1);
});
