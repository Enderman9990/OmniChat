// Voice to text: record, then transcribe on this computer with Whisper. The
// browser's Web Speech API is not used, because Electron has no speech service
// behind it.
let session = null;

// Whisper reads 16 kHz mono WAV. The samples are taken straight from the
// microphone, so nothing has to be encoded and then decoded again.
export function toWav(chunks) {
  const samples = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  chunks.reduce((at, chunk) => { samples.set(chunk, at); return at + chunk.length; }, 0);
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const word = (at, text) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  word(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  word(8, 'WAVEfmt ');
  [[16, 16, 4], [20, 1, 2], [22, 1, 2], [24, 16000, 4], [28, 32000, 4], [32, 2, 2], [34, 16, 2]]
    .forEach(([at, value, size]) => view[size === 4 ? 'setUint32' : 'setUint16'](at, value, true));
  word(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return view.buffer;
}

export function initVoice({ button, bars, onText, toast, device, model, engine = window.omni?.voice }) {
  // The first click says what will be downloaded; the next one gets it.
  let offered = '';

  // Answers whether a recording can start now.
  async function ready() {
    if (!engine) return toast('Voice input works in the desktop app.');
    const state = await engine.status(model());
    if (state?.ready) return true;
    if (!state?.supported) return toast('Voice input has no download for this computer.');
    if (offered !== model()) {
      offered = model();
      return toast(`Voice input needs a one-time download of about ${state.megabytes} MB. Click the mic again to get it.`);
    }
    button.disabled = true;
    toast('Downloading voice input…');
    engine.onProgress((percent) => { button.title = `Downloading voice input: ${percent}%`; });
    try {
      const done = await engine.setup(model());
      toast(done?.ok ? 'Voice input is ready. Click the mic and speak.' : `Download failed: ${done?.output || 'try again'}`);
    } finally {
      button.disabled = false;
      button.title = 'Voice to text';
    }
  }

  async function start() {
    if (!await ready()) return;
    let media;
    try {
      const chosen = device();
      media = await navigator.mediaDevices.getUserMedia({ audio: chosen ? { deviceId: { ideal: chosen } } : true });
    } catch {
      return toast('Microphone unavailable. Allow it in your system privacy settings.');
    }

    const current = session = { media, chunks: [], peak: 0 };
    current.audio = new AudioContext({ sampleRate: 16000 });
    await current.audio.resume();
    const analyser = current.audio.createAnalyser();
    analyser.fftSize = 2048;
    const source = current.audio.createMediaStreamSource(media);
    source.connect(analyser);
    // It only runs while connected to the output, which it leaves silent.
    current.tap = current.audio.createScriptProcessor(4096, 1, 1);
    current.tap.onaudioprocess = (event) => current.chunks.push(event.inputBuffer.getChannelData(0).slice());
    source.connect(current.tap).connect(current.audio.destination);
    const wave = new Uint8Array(analyser.fftSize);
    const levels = new Uint8Array(analyser.frequencyBinCount);
    // A timer, not animation frames: those pause when the window is hidden.
    const sample = () => {
      analyser.getByteTimeDomainData(wave);
      for (const value of wave) current.peak = Math.max(current.peak, Math.abs(value - 128));
      analyser.getByteFrequencyData(levels);
      [...bars.children].forEach((bar, i) => {
        bar.style.transform = `scaleY(${0.15 + (levels[i * 6 + 2] / 255) * 0.85})`;
      });
    };
    current.timer = setInterval(sample, 50);

    button.classList.add('recording');
    bars.classList.add('live');
    button.title = 'Listening. Click again when you are done.';
  }

  async function stop() {
    const current = session;
    session = null;
    button.classList.remove('recording');
    button.title = 'Voice to text';
    bars.classList.remove('live');
    clearInterval(current.timer);
    const name = current.media.getAudioTracks()[0]?.label || 'the microphone';
    // The last block is handed over once it is full.
    await new Promise((resolve) => setTimeout(resolve, 300));
    current.tap.onaudioprocess = null;
    current.media.getTracks().forEach((track) => track.stop());
    current.audio.close();

    // Say which microphone was silent, so another one can be picked.
    if (current.peak <= 2) return toast(`No sound from ${name}. Unmute it, or pick another in Toolbox, App.`);

    button.disabled = true;
    button.title = 'Transcribing…';
    button.innerHTML = '<i class="ph ph-circle-notch spin"></i>';
    try {
      const said = await engine.transcribe(model(), toWav(current.chunks));
      if (said?.error) throw new Error(said.error);
      const text = (said?.text || '').trim();
      if (text) onText(text);
      else toast(`No words recognised from ${name}. Speak closer and try again.`);
    } catch (error) {
      console.warn('Transcription failed', error);
      toast(`Transcription failed: ${error?.message || 'try again'}`);
    } finally {
      button.disabled = false;
      button.title = 'Voice to text';
      button.innerHTML = '<i class="ph ph-microphone"></i>';
    }
  }

  let starting = false;
  button.addEventListener('click', async () => {
    if (starting) return;
    if (session) return stop();
    starting = true;
    try {
      await start();
    } catch (error) {
      console.warn('Recording failed', error);
      session?.media.getTracks().forEach((track) => track.stop());
      session?.audio?.close();
      session = null;
      toast('Recording could not start. Try again, or pick another microphone in Toolbox, App.');
    } finally {
      starting = false;
    }
  });
}
