// Transcription worker: loads a Whisper model with transformers.js (WebGPU or
// WASM) and transcribes mono 16 kHz PCM in windows of up to 30 seconds.
//
// Messages in:  {type:'load', repo, device, dtype}
//               {type:'transcribe', id, pcm, language, filter}
//               {type:'cancel'}
// Messages out: {type:'downloading', loaded, total} {type:'loaded', ...}
//               {type:'progress', id, end, duration, text} {type:'done', id, segments, stats}
//               {type:'error', id, error}
import { pipeline, env } from './vendor/transformers/transformers.min.js';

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

const SR = 16000;
const FRAME = 1600;            // 0.1 s energy frames
const MAX_WIN = 30;            // Whisper's window, seconds
const MIN_CUT = 22;            // earliest point to look for a pause to cut at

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

function frameEnergy(pcm) {
  const n = Math.floor(pcm.length / FRAME), e = new Float32Array(n);
  const scale = pcm instanceof Float32Array ? 1 : 1 / 32768;
  for (let f = 0; f < n; f++) {
    let s = 0;
    for (let i = f * FRAME; i < (f + 1) * FRAME; i++) { const v = pcm[i] * scale; s += v * v; }
    e[f] = Math.sqrt(s / FRAME);
  }
  return e;
}

function speechThreshold(energy) {
  if (!energy.length) return 0;
  const sorted = Float32Array.from(energy).sort();
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  return Math.max(floor * 2.5, 0.004);
}

// Next window end (in samples): the quietest point between 22 and 30 s, so
// words are not cut in half and no overlap/merging is needed.
function nextCut(energy, start, total) {
  if (total - start <= MAX_WIN * SR) return total;
  const f0 = Math.ceil((start + MIN_CUT * SR) / FRAME), f1 = Math.floor((start + (MAX_WIN - 0.5) * SR) / FRAME);
  let best = f1, bestE = Infinity;
  for (let f = f0; f <= f1 && f + 1 < energy.length; f++) {
    const e = energy[f - 1] + energy[f] + energy[f + 1];
    if (e < bestE) { bestE = e; best = f; }
  }
  return Math.min(total, best * FRAME + FRAME / 2);
}

// ── Text clean-up (the optional hallucination filter) ───────────────────────
const norm = w => w.replace(/[.,!?;:"'״׳\-–]/g, '').trim();

// Collapse a phrase of 1-8 words repeated 3 or more times in a row to one copy.
function collapseRepeats(words) {
  let out = words;
  for (let n = 1; n <= 8; n++) {
    const res = [];
    let i = 0;
    while (i < out.length) {
      let reps = 1;
      while (i + (reps + 1) * n <= out.length &&
             out.slice(i + reps * n, i + (reps + 1) * n).every((w, k) => norm(w.word) === norm(out[i + k].word))) reps++;
      if (reps >= 3) { res.push(...out.slice(i, i + n)); i += reps * n; }
      else { res.push(out[i]); i++; }
    }
    out = res;
  }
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

async function transcribe({ id, pcm, language, filter }) {
  cancelled = false;
  const total = pcm.length, duration = total / SR;
  const energy = frameEnergy(pcm), thr = speechThreshold(energy);
  const stats = { windows: 0, skipped: 0, inferMs: [], wordTimestamps: 'estimated', threads: env.backends.onnx.wasm.numThreads || 1 };
  let segments = [];
  const t0 = performance.now();
  for (let pos = 0; pos < total;) {
    if (cancelled) return post({ type: 'error', id, error: 'בוטל' });
    const end = nextCut(energy, pos, total);
    const a = pos / SR, b = end / SR;
    let voiced = 0;
    for (let f = Math.floor(pos / FRAME); f < Math.floor(end / FRAME); f++) if (energy[f] > thr) voiced++;
    let lastText = '';
    if (end - pos < SR * 0.3 || (filter && voiced < 3)) {
      stats.skipped++;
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
  if (filter) segments = segments.map(s => ({ ...s, words: collapseRepeats(s.words) })).filter(s => s.words.length);
  for (const s of segments) s.text = s.words.map(w => w.word).join(' ');
  if (filter) {   // the same line three or more times in a row: keep one
    segments = segments.filter((s, i) => !(i >= 2 && norm(s.text) === norm(segments[i - 1].text) && norm(s.text) === norm(segments[i - 2].text)));
  }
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
