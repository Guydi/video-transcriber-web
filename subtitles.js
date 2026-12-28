// Subtitle rules: turns transcript segments into cues of at most two short lines.
// No dependencies, so other tools can use this file as it is (see tools/subtitle-cases.json).
//
// segment: { start, end, text, pauses?: [[from, to], ...], words?: [{ start, end, word }] }
//   words   real word times, when the model gives them
//   pauses  quiet spans in the audio, used to estimate word times when it doesn't
// cue:     { start, end, text } with "\n" between the lines
export const LIMITS = { line: 42, seconds: 7, minSeconds: 1 };

const SENTENCE = /[.?!…]["'״׳)]*$/, CLAUSE = /[,;:–—]["'״׳)]*$/;
// Good words to start a line with, and words that shouldn't be left at the end of one
const OPENERS = new Set('אבל אולם אלא כי אז או אם כאשר כש וגם ואז ולכן לכן כלומר למשל כדי בגלל למרות and but or so because which that when while if then'.split(' '));
const GLUE = new Set('של את על עם אל לא גם כל זה הוא היא יש אין מה בין אחרי לפני the a an of to in on at for with and or not is are'.split(' '));
const bare = w => w.replace(/[.,!?;:"'״׳()…]/g, '').toLowerCase();

// Word times estimated by length. The longest pause is matched to the nearest word boundary,
// preferring punctuation; then the same is done on each side of it, and the words between
// two matches are spread evenly.
export function estimateWords({ start, end, text, pauses = [] }) {
  const toks = text.trim().split(/\s+/).filter(Boolean), out = [];
  const spread = (i0, i1, from, to, quiet) => {
    const at = [0]; for (let i = i0; i < i1; i++) at.push(at.at(-1) + toks[i].length + 1);
    const talk = to - from - quiet.reduce((s, [a, b]) => s + b - a, 0);
    for (const [a, b] of [...quiet].sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]))) {
      const before = quiet.filter(q => q[0] < a), after = quiet.filter(q => q[0] > a);
      const p = a - from - before.reduce((s, [x, y]) => s + y - x, 0);
      let best = 0, bestCost = Infinity;
      for (let i = 1; i < i1 - i0; i++) {
        const word = toks[i0 + i - 1], bonus = SENTENCE.test(word) ? 1.2 : CLAUSE.test(word) ? 0.7 : 0;
        const off = Math.abs(at[i] / at.at(-1) * talk - p); if (off > (bonus ? 2 : 1.2)) continue;
        const cost = off - bonus;
        if (cost < bestCost) { bestCost = cost; best = i; }
      }
      if (best) { spread(i0, i0 + best, from, a, before); spread(i0 + best, i1, b, to, after); return; }
    }
    for (let i = i0; i < i1; i++) {
      const t = k => from + (to - from) * at[k] / at.at(-1);
      out.push({ start: t(i - i0), end: t(i - i0 + 1), word: toks[i] });
    }
  };
  spread(0, toks.length, start, end, pauses.filter(([a, b]) => a > start && b < end));
  return out;
}

// How bad it is to cut between two words (0 = after a sentence)
function cutCost(a, b, withPause) {
  if (SENTENCE.test(a.word)) return 0;
  if (CLAUSE.test(a.word)) return 3;
  const gap = withPause ? b.start - a.end : 0;
  const c = gap >= 0.4 ? 2 : gap >= 0.2 ? 5 : OPENERS.has(bare(b.word)) ? 8 : 14;
  return c + (GLUE.has(bare(a.word)) ? 8 : 0);
}

// One or two lines of up to LIMITS.line characters; fits is false when that is impossible
function breakLines(words) {
  const join = w => w.map(x => x.word).join(' '), all = join(words);
  if (all.length <= LIMITS.line) return { fits: true, text: all };
  let best = null, bestCost = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = join(words.slice(0, i)), b = join(words.slice(i));
    if (a.length > LIMITS.line || b.length > LIMITS.line) continue;
    const cost = cutCost(words[i - 1], words[i], false) + Math.abs(a.length - b.length) * 0.3;
    if (cost < bestCost) { bestCost = cost; best = `${a}\n${b}`; }
  }
  return { fits: !!best, text: best || all };
}

// The cheapest way to cut one segment into cues
function splitWords(words) {
  const n = words.length, best = [{ cost: 0 }];
  for (let j = 1; j <= n; j++) {
    best[j] = { cost: Infinity };
    let gaps = 0;
    for (let i = j - 1; i >= 0; i--) {
      if (i < j - 1) { const g = words[i + 1].start - words[i].end; if (g >= 0.8) gaps += g * 8; }
      const lines = breakLines(words.slice(i, j));
      if (!lines.fits && j - i > 1) break;
      const sec = words[j - 1].end - words[i].start;
      const cost = best[i].cost + 6 + gaps + (i ? cutCost(words[i - 1], words[i], true) : 0) +
        Math.max(0, sec - LIMITS.seconds) * 6 + (n > j - i ? Math.max(0, LIMITS.minSeconds - sec) * 20 + (lines.text.length < 12 ? 8 : 0) : 0);
      if (cost < best[j].cost) best[j] = { cost, i, text: lines.text };
    }
  }
  const cues = [];
  for (let j = n; j > 0; j = best[j].i) cues.unshift({ start: words[best[j].i].start, end: words[j - 1].end, text: best[j].text });
  return cues;
}

// Segments are split but never joined, so the model's own boundaries are kept
export function buildCues(segments) {
  const cues = segments.flatMap(s => {
    const words = s.words?.length ? s.words.map(w => ({ ...w, word: w.word.trim() })) : estimateWords(s);
    const out = splitWords(words);
    if (out.length) { out[0].start = s.start; out.at(-1).end = s.end; }
    return out;
  });
  // Very short cues stay on screen a little longer, but never over the next one
  cues.forEach((c, i) => { c.end = Math.max(c.end, Math.min(c.start + LIMITS.minSeconds, cues[i + 1]?.start ?? Infinity)); });
  return cues;
}
