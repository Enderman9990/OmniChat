'use strict';

// A GPU process that keeps dying moves Linux to software drawing.
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGpuGuard } = require('../gpu');

let failed = false;
const check = (name, value) => {
  if (value !== true) failed = true;
  console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value));
};

app.whenReady().then(async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-gpu-'));
  let quits = 0;
  let version = '1.0.0';
  const fake = { getPath: () => folder, getVersion: () => version, quit: () => { quits += 1; } };
  const starts = [];
  const guard = (argv, platform = 'linux') => createGpuGuard({
    app: fake, platform, argv: ['/tmp/.mount_x/omnichat', ...argv], execPath: '/tmp/.mount_x/omnichat', wait: 50,
    env: { APPIMAGE: '/home/me/OmniChat.AppImage', APPDIR: '/tmp/.mount_x', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' },
    restart: async (target, args) => { starts.push({ target, args }); }
  });
  const crash = { type: 'GPU', reason: 'crashed', exitCode: 133 };
  const level = () => JSON.parse(fs.readFileSync(path.join(folder, 'gpu.json'), 'utf8')).level;
  try {
    check('a healthy start is left alone', guard([]).start() === false);

    const once = guard([]);
    once.gone(crash);
    check('one crash is remembered at once', level() === 1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    check('and forgotten when the app carries on', (level() === 0 && starts.length === 0) || level());

    const twice = guard(['--kept']);
    twice.gone(crash);
    twice.gone(crash);
    const [first] = starts;
    check('a second restarts the AppImage itself', (first?.target === '/home/me/OmniChat.AppImage' && quits === 1) || starts);
    check('in software, through XWayland', ['--kept', '--omni-gpu=1', '--disable-gpu', '--disable-gpu-compositing', '--ozone-platform=x11'].every((arg) => first.args.includes(arg)) && !first.args.includes('--in-process-gpu'));
    check('and the crash is in the log', /GPU process gone: crashed, exit code 133/.test(fs.readFileSync(path.join(folder, 'gpu.log'), 'utf8')));

    check('the next start goes there by itself', guard([]).start() === true);
    const software = guard(first.args);
    check('which does not restart again', software.start() === false);
    software.gone(crash);
    software.gone(crash);
    const last = starts.at(-1);
    check('if that dies too, there is no GPU process', (last.args.includes('--in-process-gpu') && last.args.filter((arg) => arg.startsWith('--omni-gpu=')).join() === '--omni-gpu=2' && last.args.filter((arg) => arg === '--disable-gpu').length === 1) || last);

    version = '1.0.1';
    check('a new version tries the graphics card again', guard([]).start() === false);

    const before = starts.length;
    const windows = guard([], 'win32');
    windows.gone(crash);
    windows.gone(crash);
    check('Windows and macOS are only logged', starts.length === before && windows.start() === false);
  } catch (error) {
    check(error.message, false);
  }
  fs.rmSync(folder, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
});
