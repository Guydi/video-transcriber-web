// Audio extraction in the browser: any video or audio file -> mono 16 kHz PCM.
// Small audio files go through Web Audio. Video and large files go through
// ffmpeg.wasm with the file mounted read-only (WORKERFS), so a 1-2 GB video is
// read from disk as needed instead of being copied into memory.
import { FFmpeg } from './vendor/ffmpeg/index.js';

const SR = 16000;
const WEBAUDIO_MAX_BYTES = 120 * 1024 * 1024;
const abs = p => new URL(p, import.meta.url).href;

async function viaWebAudio(file) {
  const buf = await file.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR });
  try {
    const ab = await ctx.decodeAudioData(buf);
    const n = ab.length, ch = ab.numberOfChannels;
    if (ch === 1) return ab.getChannelData(0).slice();
    const out = new Float32Array(n);
    for (let c = 0; c < ch; c++) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) out[i] += d[i] / ch; }
    return out;
  } finally { ctx.close(); }
}

// Returns { pcm: Int16Array|Float32Array, method, seconds }. onProgress(fraction|null).
// signal: AbortSignal; aborting terminates ffmpeg at once.
export async function extractAudio(file, { onProgress, signal } = {}) {
  const t0 = performance.now();
  const isAudio = (file.type || '').startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(file.name);
  if (isAudio && file.size <= WEBAUDIO_MAX_BYTES) {
    try {
      const pcm = await viaWebAudio(file);
      return { pcm, method: 'webaudio', seconds: (performance.now() - t0) / 1000 };
    } catch { /* some formats Web Audio can't read: fall through to ffmpeg */ }
  }
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError');

  const ff = new FFmpeg();
  const onAbort = () => ff.terminate();
  signal?.addEventListener('abort', onAbort);
  ff.on('progress', ({ progress }) => onProgress?.(progress > 0 && progress <= 1 ? progress : null));
  let log = [];
  ff.on('log', ({ message }) => { log.push(message); if (log.length > 40) log.shift(); });
  try {
    await ff.load({ coreURL: abs('./vendor/ffmpeg-core/ffmpeg-core.js'), wasmURL: abs('./vendor/ffmpeg-core/ffmpeg-core.wasm') });
    await ff.createDir('/in');
    await ff.mount('WORKERFS', { files: [file] }, '/in');
    const code = await ff.exec(['-hide_banner', '-nostdin', '-i', `/in/${file.name}`,
      '-vn', '-sn', '-dn', '-ac', '1', '-ar', String(SR), '-f', 's16le', '-acodec', 'pcm_s16le', '/out.pcm']);
    if (code !== 0) {
      const hint = log.filter(l => /error|invalid|no such|not found|does not contain/i.test(l)).slice(-2).join(' | ');
      throw new Error('לא ניתן לחלץ שמע מהקובץ' + (hint ? ` (${hint})` : ''));
    }
    const bytes = await ff.readFile('/out.pcm');
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    if (!pcm.length) throw new Error('בקובץ אין ערוץ שמע');
    return { pcm, method: 'ffmpeg', seconds: (performance.now() - t0) / 1000 };
  } catch (e) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try { ff.terminate(); } catch {}
  }
}
