'use strict';

// Voice to text on this computer, with whisper.cpp. Nothing is installed until
// the mic is first used: then the program and a speech model are downloaded and
// checked against their SHA-256. It runs once for each recording and exits, so
// it holds no memory between them. The recording never leaves the computer.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { childEnv } = require('./security');

const ENGINE = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/';
// macOS has no published program, so its build makes one and ships it.
const ENGINES = {
  'win32-x64': { file: 'whisper-bin-x64.zip', sha: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b' },
  'win32-arm64': { file: 'whisper-bin-win-cpu-arm64.zip', sha: '4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd' },
  'linux-x64': { file: 'whisper-bin-ubuntu-x64.tar.gz', sha: 'a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd' },
  'linux-arm64': { file: 'whisper-bin-ubuntu-arm64.tar.gz', sha: 'da2e86ac058e1db0281167355428665b82c0d92e4506d186a3894bec55ceefef' },
};
const HUB = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/';
// Both understand about 100 languages.
const MODELS = {
  base: { file: 'ggml-base-q5_1.bin', sha: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898', megabytes: 60 },
  small: { file: 'ggml-small-q5_1.bin', sha: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb', megabytes: 190 }
};

// What Whisper writes for a noise that is not speech.
const clean = (text) => text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim();

function find(folder, name) {
  for (const entry of fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }) : []) {
    const full = path.join(folder, entry.name);
    const found = entry.isDirectory() ? find(full, name) : entry.name === name ? full : null;
    if (found) return found;
  }
  return null;
}

const exec = (file, args, options) => new Promise((resolve, reject) => {
  execFile(file, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
    if (error) reject(new Error(String(stderr || error.message).trim().slice(-300)));
    else resolve(stdout);
  });
});

/**
 * @param {{ dir: string, bundled?: string, fetcher: typeof fetch, platform?: string, arch?: string, run?: typeof exec }} options
 */
function createWhisper({ dir, bundled = '', fetcher, platform = process.platform, arch = process.arch, run = exec }) {
  const name = platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
  const engine = ENGINES[`${platform}-${arch}`];
  const ours = () => find(path.join(dir, 'engine'), name) || (bundled ? find(bundled, name) : null);
  const modelFile = (model) => path.join(dir, MODELS[model].file);

  function status(model) {
    if (!Object.hasOwn(MODELS, model)) return { supported: false };
    const program = ours();
    const ready = !!program && fs.existsSync(modelFile(model));
    const megabytes = (fs.existsSync(modelFile(model)) ? 0 : MODELS[model].megabytes) + (program ? 0 : 10);
    return { supported: !!(program || engine), ready, megabytes };
  }

  // Written beside its place and moved there only once it is known to be whole.
  async function save(url, sha, target, progress) {
    const part = `${target}.part`;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const response = await fetcher(url, { headers: { 'User-Agent': 'OmniChat' } });
    if (!response.ok) throw new Error(`The download failed (HTTP ${response.status}).`);
    const total = Number(response.headers.get('content-length')) || 0;
    const hash = crypto.createHash('sha256');
    const file = fs.openSync(part, 'w');
    let done = 0;
    let shown = -1;
    try {
      for await (const chunk of response.body) {
        hash.update(chunk);
        fs.writeSync(file, chunk);
        done += chunk.length;
        const percent = total ? Math.floor((done / total) * 100) : 0;
        if (percent !== shown) progress((shown = percent));
      }
    } catch (error) {
      fs.closeSync(file);
      fs.rmSync(part, { force: true });
      throw error;
    }
    fs.closeSync(file);
    if (hash.digest('hex') !== sha) {
      fs.rmSync(part, { force: true });
      throw new Error('The download did not match its SHA-256, so it was thrown away.');
    }
    fs.renameSync(part, target);
  }

  async function install(model, progress) {
    if (!ours()) {
      if (!engine) throw new Error('Voice input has no download for this computer.');
      const archive = path.join(dir, engine.file);
      await save(ENGINE + engine.file, engine.sha, archive, progress);
      const out = path.join(dir, 'engine.new');
      fs.rmSync(out, { recursive: true, force: true });
      fs.mkdirSync(out);
      // Windows' own tar opens zip files; another tar may come first on PATH.
      const tar = platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
      await exec(tar, ['-xf', archive, '-C', out], { timeout: 600000 });
      fs.rmSync(path.join(dir, 'engine'), { recursive: true, force: true });
      fs.renameSync(out, path.join(dir, 'engine'));
      fs.rmSync(archive, { force: true });
    }
    if (!fs.existsSync(modelFile(model))) await save(HUB + MODELS[model].file, MODELS[model].sha, modelFile(model), progress);
  }

  let installing = null;
  function setup(model, progress = () => {}) {
    if (!Object.hasOwn(MODELS, model)) return Promise.reject(new Error('No such voice model.'));
    installing ||= install(model, progress).finally(() => { installing = null; });
    return installing;
  }

  // Takes a 16 kHz mono WAV and answers with what was said, in its own language.
  async function transcribe(model, audio) {
    if (!status(model).ready) throw new Error('Voice input is not set up yet.');
    const bytes = Buffer.from(audio);
    if (bytes.length < 44 || bytes.length > 30 * 1024 * 1024 || bytes.toString('latin1', 0, 4) !== 'RIFF') throw new Error('That is not a recording.');
    const program = ours();
    const wav = path.join(dir, `speech-${crypto.randomBytes(6).toString('hex')}.wav`);
    fs.writeFileSync(wav, bytes, { mode: 0o600 });
    try {
      // Names are given from inside the folder: the program cannot open a path
      // with letters outside the system's code page on Windows.
      const threads = String(Math.min(4, require('node:os').availableParallelism()));
      const said = await run(program, ['-m', MODELS[model].file, '-f', path.basename(wav), '-l', 'auto', '-nt', '-np', '-t', threads], {
        cwd: dir, timeout: 300000, encoding: 'utf8',
        env: childEnv(platform === 'linux' ? { LD_LIBRARY_PATH: path.dirname(program) } : {})
      });
      return clean(said);
    } finally {
      fs.rmSync(wav, { force: true });
    }
  }

  return { status, setup, transcribe };
}

module.exports = { createWhisper, ENGINES, MODELS, clean };
