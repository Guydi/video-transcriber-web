// Pure helpers for asr-worker.js: where to cut the audio, what counts as silence,
// and cleaning up text that the model repeats. Checked by tools/test.mjs.
export const SR = 16000;
export const FRAME = 1600;     // 0.1 s energy frames
const MAX_WIN = 30;            // Whisper's window, seconds
const MIN_CUT = 22;            // earliest point to look for a pause to cut at

// Loudness (RMS, 0-1) of every 0.1 s
export function frameEnergy(pcm) {
  const n = Math.floor(pcm.length / FRAME), e = new Float32Array(n);
  const scale = pcm instanceof Float32Array ? 1 : 1 / 32768;
  for (let f = 0; f < n; f++) {
    let s = 0;
    for (let i = f * FRAME; i < (f + 1) * FRAME; i++) { const v = pcm[i] * scale; s += v * v; }
    e[f] = Math.sqrt(s / FRAME);
  }
  return e;
}

// Next window end (in samples): the quietest point between 22 and 30 s, so
// words are not cut in half and no overlap/merging is needed.
export function nextCut(energy, start, total) {
  if (total - start <= MAX_WIN * SR) return total;
  const f0 = Math.ceil((start + MIN_CUT * SR) / FRAME), f1 = Math.floor((start + (MAX_WIN - 0.5) * SR) / FRAME);
  let best = f1, bestE = Infinity;
  for (let f = f0; f <= f1 && f + 1 < energy.length; f++) {
    const e = energy[f - 1] + energy[f] + energy[f + 1];
    if (e < bestE) { bestE = e; best = f; }
  }
  return Math.min(total, best * FRAME + FRAME / 2);
}

// The loudness above which a frame may be speech, judged only inside this window
// (frames f0 to f1), so a quiet speaker isn't measured against a loud one.
// Infinity: nothing here stands out, so the window is silence or steady faint noise.
const NEAR_ZERO = 0.0008;      // about -62 dB
export function speechLevel(energy, f0, f1) {
  const s = Float32Array.from(energy.subarray(f0, f1)).sort();
  if (s.length < 3) return Infinity;
  const floor = s[Math.floor(s.length * 0.1)], peak = s[s.length - 3];
  if (peak < NEAR_ZERO || (peak < 0.01 && peak < floor * 2)) return Infinity;
  return Math.max(NEAR_ZERO, Math.min(floor * 2, peak * 0.1));
}

// ── Repetitions ─────────────────────────────────────────────────────────────
const norm = w => w.replace(/[.,!?;:"'״׳\-–]/g, '').trim();

// A stuck model repeats itself many times. People also repeat ("לא, לא, לא"), so only
// long runs are reduced to one copy: a word 6+ times, a phrase of 2-8 words 4+ times.
export function collapseRepeats(words) {
  let out = words;
  for (let n = 1; n <= 8; n++) {
    const min = n === 1 ? 6 : 4, res = [];
    let i = 0;
    while (i < out.length) {
      let reps = 1;
      while (i + (reps + 1) * n <= out.length &&
             out.slice(i + reps * n, i + (reps + 1) * n).every((w, k) => norm(w.word) === norm(out[i + k].word))) reps++;
      if (reps >= min) { res.push(...out.slice(i, i + n)); i += reps * n; }
      else { res.push(out[i]); i++; }
    }
    out = res;
  }
  return out;
}

// The same line 5 or more times in a row: keep the first
export function collapseLines(segments) {
  const out = [];
  for (let i = 0; i < segments.length;) {
    let j = i + 1;
    while (j < segments.length && norm(segments[j].text) === norm(segments[i].text)) j++;
    out.push(...segments.slice(i, j - i >= 5 ? i + 1 : j));
    i = j;
  }
  return out;
}

// Quiet spans of 0.3 s or more between frames f0 and f1, in seconds
export function findPauses(energy, f0, f1, level) {
  const out = [], sec = FRAME / SR;
  for (let f = f0; f < f1;) {
    if (energy[f] > level) { f++; continue; }
    let g = f; while (g < f1 && energy[g] <= level) g++;
    if (g - f >= 3) out.push([f * sec, g * sec]);
    f = g;
  }
  return out;
}
