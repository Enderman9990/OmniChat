'use strict';

// Chromium quits the whole app ("GPU process isn't usable") when its GPU
// process keeps dying, which some Linux graphics drivers cause. Crashes are
// logged, and Linux then restarts with less and less asked of the driver.
const fs = require('node:fs');
const path = require('node:path');
const jsonFile = require('./json-file');
const updater = require('./updater');

const MARK = '--omni-gpu=';
// Level 1 draws in software, through XWayland on a Wayland desktop. Level 2
// also has no separate GPU process left to die.
function flags(level, env) {
  const wayland = (env.XDG_SESSION_TYPE === 'wayland' || env.WAYLAND_DISPLAY) && env.DISPLAY;
  return [`${MARK}${level}`, '--disable-gpu', '--disable-gpu-compositing', ...(wayland ? ['--ozone-platform=x11'] : []), ...(level > 1 ? ['--in-process-gpu'] : [])];
}

function createGpuGuard({ app, platform = process.platform, env = process.env, argv = process.argv, execPath = process.execPath, restart = updater.restartLinux, wait = 120000 }) {
  const folder = () => app.getPath('userData');
  const note = () => path.join(folder(), 'gpu.json');
  const running = Number(argv.find((arg) => arg.startsWith(MARK))?.slice(MARK.length)) || 0;
  let crashes = 0;
  let recovered = null;

  // A new version tries the graphics card again.
  const saved = () => {
    const data = jsonFile.load(note());
    return data.version === app.getVersion() ? Number(data.level) || 0 : 0;
  };
  const save = (level) => {
    fs.mkdirSync(folder(), { recursive: true });
    jsonFile.save(note(), { level, version: app.getVersion() });
  };
  const log = (text) => {
    console.warn(text);
    try {
      fs.mkdirSync(folder(), { recursive: true });
      fs.appendFileSync(path.join(folder(), 'gpu.log'), `${new Date().toISOString()} ${text}\n`);
    } catch { /* the console has it */ }
  };

  function relaunch(level) {
    const own = env.APPIMAGE && env.APPDIR && execPath.startsWith(env.APPDIR);
    const kept = argv.slice(1).filter((arg) => !arg.startsWith(MARK) && !flags(2, env).includes(arg) && !/^--(enable-logging|log-file)=/.test(arg));
    // Chromium reads these before any code of the app runs, so they are arguments.
    const args = [...kept, ...flags(level, env), '--enable-logging=file', `--log-file=${path.join(folder(), 'gpu-chromium.log')}`];
    log(`Restarting with ${flags(level, env).join(' ')}`);
    restart(own ? env.APPIMAGE : execPath, args).catch((error) => log(`Could not restart: ${error.message}`));
  }

  return {
    // Answers whether a restart is under way, so this copy should just leave.
    start() {
      if (platform !== 'linux' || saved() <= running) return false;
      relaunch(Math.min(saved(), 2));
      return true;
    },
    gone(details) {
      if (details.reason === 'clean-exit') return;
      log(`${details.type} process gone: ${details.reason}, exit code ${details.exitCode}${details.name ? `, ${details.name}` : ''} (OmniChat ${app.getVersion()}, Chromium ${process.versions.chrome}, GPU level ${running})`);
      if (platform !== 'linux' || details.type !== 'GPU' || details.reason === 'killed' || running >= 2) return;
      crashes += 1;
      // Saved at once, as Chromium may end the app before anything else runs.
      if (crashes === 1) {
        const before = saved();
        save(running + 1);
        recovered = setTimeout(() => save(before), wait);
        recovered.unref?.();
      } else if (crashes === 2) {
        clearTimeout(recovered);
        relaunch(running + 1);
        app.quit();
      }
    }
  };
}

module.exports = { createGpuGuard, flags };
