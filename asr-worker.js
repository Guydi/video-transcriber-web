// Transcription worker: loads a Whisper model with transformers.js (WebGPU or
// WASM) and transcribes mono 16 kHz PCM in windows of up to 30 seconds.
//
// Messages in:  {type:'load', repo, device, dtype}
//               {type:'transcribe', id, pcm, language}
//               {type:'cancel'}
// Messages out: {type:'downloading', loaded, total} {type:'loaded', ...}
//               {type:'progress', id, end, duration, text} {type:'done', id, segments, stats}
//               {type:'error', id, error}
import { pipeline, env } from './vendor/transformers/transformers.min.js';
import { SR, FRAME, frameEnergy, nextCut, speechLevel, collapseRepeats, collapseLines } from './speech.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
// WebGPU needs the "asyncify" engine build. The CPU uses the plain build, which is half the size.
function setEngine(device) {
  const file = `./vendor/ort/ort-wasm-simd-threaded${device === 'webgpu' ? '.asyncify' : ''}`;
  env.backends.onnx.wasm.wasmPaths = {
    mjs:  new URL(`${file}.mjs`, import.meta.url).href,
    wasm: new URL(`${file}.wasm`, import.meta.url).href,
  };
}
if (self.crossOriginIsolated) env.backends.onnx.wasm.numThreads = Math.min(8, navigator.hardwareConcurrency || 4);

let asr = null, loadedKey = null, cancelled = false;

const post = (m, t) => self.postMessage(m, t || []);

async function load({ repo, device, dtype }) {
  const key = JSON.stringify([repo, device, dtype]);
  if (asr && loadedKey === key) return post({ type: 'loaded', seconds: 0, cached: true, device, dtype });
  if (asr) { try { await asr.dispose(); } catch {} asr = null; }
  setEngine(device);
  const files = {};
  let lastSent = 0;
  const t0 = performance.now();
  asr = await pipeline('automatic-speech-recognition', repo, {
    device, dtype,
    progress_callback: p => {
      if (p.status === 'progress' && p.file) {
        files[p.file] = { loaded: p.loaded || 0, total: p.total || 0 };
        const now = performance.now();
        if (now - lastSent > 300) {
          lastSent = now;
          let loaded = 0, total = 0;
          for (const f of Object.values(files)) { loaded += f.loaded; total += f.total; }
          post({ type: 'downloading', loaded, total });
        }
      }
    },
  });
  loadedKey = key;
  post({ type: 'loaded', seconds: (performance.now() - t0) / 1000, device, dtype });
}

// ── Audio helpers ────────────────────────────────────────────────────────────
function toFloat(pcm, a, b) {
  if (pcm instanceof Float32Array) return pcm.subarray(a, b);
  const out = new Float32Array(b - a);
  for (let i = a; i < b; i++) out[i - a] = pcm[i] / 32768;
  return out;
}

// ── Building segments from model output ────────────────────────────────────
function wordsFromSegment(text, s, e) {
  const toks = text.trim().split(/\s+/).filter(Boolean);
  const len = toks.reduce((a, t) => a + t.length, 0) || 1;
  let t = s; const out = [];
  for (const tok of toks) {
    const d = (e - s) * tok.length / len;
    out.push({ start: t, end: t + d, word: tok }); t += d;
  }
  return out;
}

// One window of up to 30 s -> segments with absolute times. Whisper's own
// segment timestamps are used; word times are estimated inside each segment.
async function runWindow(audio, language, offset, winEnd) {
  const r = await asr(audio, { language, task: 'transcribe', return_timestamps: true });
  return (r.chunks || []).map(c => {
    const s = offset + (c.timestamp[0] ?? 0);
    const e = c.timestamp[1] != null ? offset + c.timestamp[1] : winEnd;
    return { start: s, end: Math.max(s, e), text: c.text.trim() };
  }).filter(s => s.text);
}

async function transcribe({ id, pcm, language }) {
  cancelled = false;
  const total = pcm.length, duration = total / SR;
  const energy = frameEnergy(pcm);
  const stats = { windows: 0, skipped: 0, inferMs: [], wordTimestamps: 'estimated', threads: env.backends.onnx.wasm.numThreads || 1 };
  let segments = [];
  const t0 = performance.now();
  for (let pos = 0; pos < total;) {
    if (cancelled) return post({ type: 'error', id, error: 'בוטל' });
    const end = nextCut(energy, pos, total);
    const a = pos / SR, b = end / SR;
    const level = speechLevel(energy, Math.floor(pos / FRAME), Math.floor(end / FRAME));
    let lastText = '';
    if (level === Infinity) {
      stats.skipped++;   // silence: not sent to the model, and its time still counts
    } else {
      const ti = performance.now();
      const segs = await runWindow(toFloat(pcm, pos, end), language, a, b);
      stats.inferMs.push(Math.round(performance.now() - ti)); stats.windows++;
      segments.push(...segs); lastText = segs.map(s => s.text).join(' ');
    }
    pos = end;
    post({ type: 'progress', id, end: b, duration, text: lastText });
  }

  // Final segments, each with (estimated) word times
  segments = segments.map(s => ({ ...s, words: wordsFromSegment(s.text, s.start, s.end) }));
  segments = segments.map(s => ({ ...s, words: collapseRepeats(s.words) })).filter(s => s.words.length);
  for (const s of segments) s.text = s.words.map(w => w.word).join(' ');
  segments = collapseLines(segments);
  stats.totalMs = Math.round(performance.now() - t0);
  post({ type: 'done', id, segments, duration, stats });
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') await load(data);
    else if (data.type === 'transcribe') await transcribe(data);
    else if (data.type === 'cancel') cancelled = true;
  } catch (e) {
    post({ type: 'error', id: data.id, error: String(e?.message || e) });
  }
};
