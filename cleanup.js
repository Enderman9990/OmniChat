'use strict';

// After an update, older copies of OmniChat left on this computer are deleted to
// free space. A file is removed only when it is certainly OmniChat and older
// than the running one; shortcuts, the running copy and newer copies stay.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { isNewer } = require('./updater');
const jsonFile = require('./json-file');

// Names our downloads can have, with the " (1)" a browser adds to a repeat.
const NAMES = {
  win32: /^OmniChat( ?\(\d+\)| - Copy[^.]*)?\.exe$/i,
  linux: /^OmniChat-linux-x86_64( ?\(\d+\))?\.AppImage$/,
  darwin: /^OmniChat( \d+)?\.app$/
};

// Downloads that only install. Their version cannot be read, so one goes when it
// was saved before the running copy was made: an earlier version had to be.
const INSTALLERS = {
  linux: /^OmniChat-linux-amd64( ?\(\d+\))?\.deb$/,
  darwin: /^OmniChat-mac-arm64(( ?\(\d+\))| \d+|-\d+)?\.(dmg|zip)$/
};

// The version Windows reads from each file, or '' for one that is not OmniChat.
const exeVersions = (files) => new Promise((resolve) => {
  const script = '$env:OMNI_FILES -split "`n" | ForEach-Object { $v = (Get-Item -LiteralPath $_ -ErrorAction SilentlyContinue).VersionInfo; if ($v.ProductName -eq \'OmniChat\') { $v.ProductVersion } else { \'\' } }';
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 60000, env: { ...process.env, OMNI_FILES: files.join('\n') } },
    (error, stdout) => resolve(error ? files.map(() => '') : stdout.replace(/\r/g, '').split('\n').slice(0, files.length)));
});

// An older bundle of this app, by its own Info.plist.
function bundleVersions(bundles) {
  return bundles.map((bundle) => {
    try {
      const plist = fs.readFileSync(path.join(bundle, 'Contents', 'Info.plist'), 'utf8');
      const value = (key) => new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(plist)?.[1];
      return value('CFBundleIdentifier') === 'app.omnichat.desktop' ? value('CFBundleShortVersionString') || '' : '';
    } catch {
      return '';
    }
  });
}

// An AppImage carries no version that can be read without running it. The app
// notes each copy it runs from; an unknown one counts as older only when its file
// is older than the running one.
function appImageVersions(files, { current, known }) {
  const mine = fs.statSync(current).mtimeMs;
  // A file saved after the running one is never older, whatever was there before.
  return files.map((file) => (fs.statSync(file).mtimeMs < mine ? known[file] || '0' : ''));
}

function sizeOf(target) {
  const info = fs.lstatSync(target);
  if (!info.isDirectory()) return info.size;
  return fs.readdirSync(target).reduce((sum, name) => sum + sizeOf(path.join(target, name)), 0);
}

const olderDownload = (file, current) => {
  const info = fs.lstatSync(file);
  return info.isFile() && info.mtimeMs < fs.statSync(current).mtimeMs;
};

const same = (a, b, platform) => (platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase());

/**
 * @param {{ platform: string, current: string, version: string, folders: string[], note: string,
 *   read?: (files: string[]) => Promise<string[]>|string[] }} options
 *   current is the running copy, folders are searched (not their subfolders),
 *   note is the file that remembers copies and the last version cleaned for.
 * @returns {Promise<{ removed: string[], freed: number }>}
 */
async function cleanOld({ platform, current, version, folders, note, read }) {
  const nothing = { removed: [], freed: 0 };
  const name = NAMES[platform];
  if (!name || !current) return nothing;
  const state = jsonFile.load(note, {});
  const known = state.copies || {};
  known[current] = version;
  const due = state.cleaned !== version;
  const removed = [];
  let freed = 0;
  let kept = false;
  const remove = (file) => {
    try {
      const size = sizeOf(file);
      fs.rmSync(file, { recursive: fs.lstatSync(file).isDirectory(), force: false });
      removed.push(file);
      freed += size;
      delete known[file];
    } catch (error) {
      kept = true; // in use, or not ours to delete: the next start tries again
      console.warn('An older copy stays', error.message);
    }
  };
  if (due) {
    // What an unfinished update left beside the running copy.
    [`${current}.update`, `${current}.previous`].filter((file) => fs.existsSync(file)).forEach(remove);
    const installer = INSTALLERS[platform];
    const found = new Set(Object.keys(known));
    for (const folder of new Set([path.dirname(current), ...folders])) {
      try {
        for (const file of fs.readdirSync(folder)) {
          const full = path.join(folder, file);
          if (name.test(file)) found.add(full);
          else if (installer?.test(file) && olderDownload(full, current)) remove(full);
        }
      } catch { /* no such folder */ }
    }
    const candidates = [...found].filter((file) => {
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      // A link is someone's shortcut. A renamed copy the app ran from still counts.
      return info && !info.isSymbolicLink() && !same(path.resolve(file), path.resolve(current), platform)
        && (platform === 'darwin' ? info.isDirectory() : info.isFile());
    });
    const versions = !candidates.length ? []
      : await (read ? read(candidates) : platform === 'win32' ? exeVersions(candidates)
        : platform === 'darwin' ? bundleVersions(candidates) : appImageVersions(candidates, { current, known }));
    candidates.forEach((file, i) => {
      const theirs = String(versions[i] || '').trim();
      if (theirs && isNewer(version, theirs)) remove(file);
    });
  }
  for (const file of Object.keys(known)) if (!fs.existsSync(file)) delete known[file];
  try {
    jsonFile.save(note, { cleaned: kept ? state.cleaned : version, copies: known });
  } catch (error) {
    console.warn(error.message);
  }
  return { removed, freed };
}

module.exports = { cleanOld };
