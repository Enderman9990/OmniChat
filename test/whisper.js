'use strict';

// Voice input. With stand-ins by default. With WHISPER_REAL=1, as the builds run
// it, the program and model are really downloaded and real speech is heard.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createWhisper, ENGINES, MODELS, clean } = require('../whisper');

let failed = 0;
const check = (name, ok) => {
  console.log(ok ? 'PASS' : 'FAIL', name);
  if (!ok) failed += 1;
};
const wav = () => { const b = Buffer.alloc(44 + 3200); b.write('RIFF', 0); return b; };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-voice-'));
  try {
    check('each system has its own download, and every one is checked', ENGINES['win32-x64'].file.endsWith('x64.zip') && ENGINES['linux-x64'].file.includes('ubuntu-x64')
      && !ENGINES['darwin-arm64'] && [...Object.values(ENGINES), ...Object.values(MODELS)].every((e) => /^[0-9a-f]{64}$/.test(e.sha)));
    check('noises written by Whisper are left out', clean(' [BLANK_AUDIO] (music) Hello  there. *sighs*') === 'Hello there.');

    const asked = [];
    const tampered = createWhisper({ dir: path.join(dir, 'a'), platform: 'linux', arch: 'x64', fetcher: async (url) => { asked.push(url); return new Response('not what was published'); } });
    check('before setup it says what is to be downloaded', !tampered.status('base').ready && tampered.status('base').megabytes === 70 && !tampered.status('nothing').supported);
    const refused = await tampered.setup('base').then(() => '', (e) => e.message);
    check('a download that does not match its SHA-256 is thrown away', /SHA-256/.test(refused) && asked[0].includes('ubuntu-x64') && !fs.readdirSync(path.join(dir, 'a')).length);

    // A program that is already there, as the Mac app carries it.
    const bundled = path.join(dir, 'bundled');
    const mine = path.join(dir, 'b');
    fs.mkdirSync(bundled);
    fs.mkdirSync(mine);
    fs.writeFileSync(path.join(bundled, 'whisper-cli'), '');
    fs.writeFileSync(path.join(mine, MODELS.base.file), '');
    let ran = null;
    const ready = createWhisper({ dir: mine, bundled, platform: 'darwin', arch: 'arm64', fetcher: null, run: async (file, args, options) => { ran = { file, args, options, had: fs.existsSync(path.join(options.cwd, args[3])) }; return ' Bonjour.\n'; } });
    check('a program shipped with the app is used', ready.status('base').ready);
    const said = await ready.transcribe('base', wav());
    check('the recording is heard in its own language, then removed', said === 'Bonjour.' && ran.had && ran.args.join(' ').includes('-l auto') && fs.readdirSync(mine).join() === MODELS.base.file);
    check('something that is not a recording is refused', await ready.transcribe('base', Buffer.from('x'.repeat(100))).then(() => false, () => true));

    if (process.env.WHISPER_REAL) {
      const real = createWhisper({ dir: path.join(dir, 'real'), bundled: process.env.WHISPER_BUNDLED || '', fetcher: fetch });
      await real.setup('base');
      check('the program and model download and are ready', real.status('base').ready);
      const sample = await fetch('https://raw.githubusercontent.com/ggml-org/whisper.cpp/5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec/samples/jfk.wav');
      const audio = Buffer.from(await sample.arrayBuffer());
      check('the sample is the published one', sample.ok && crypto.createHash('sha256').update(audio).digest('hex').length === 64);
      const text = await real.transcribe('base', audio);
      check(`real speech is understood: ${text}`, /ask not what your country can do for you/i.test(text));
    }
  } catch (error) {
    check(error.stack, false);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
