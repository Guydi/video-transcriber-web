// Quick checks without a browser or a model: node tools/test.mjs
import assert from 'node:assert/strict';
import { SR, FRAME, frameEnergy, speechLevel, nextCut, collapseRepeats, collapseLines, findPauses } from '../speech.js';
import { buildCues, estimateWords, LIMITS } from '../subtitles.js';
import { zip } from '../save.js';
import { readFile } from 'node:fs/promises';

// Speech-like sound: syllables with short pauses. Noise: steady hiss.
const make = (sec, fn) => Float32Array.from({ length: sec * SR }, (_, i) => fn(i / SR));
const speech = amp => make(28, t => (t % 0.7 < 0.45 ? amp : amp * 0.05) * Math.sin(2 * Math.PI * 180 * t) * 1.41);
const noise = rms => make(28, () => (Math.random() * 2 - 1) * rms * 1.73);
const heard = pcm => { const e = frameEnergy(pcm); return speechLevel(e, 0, e.length) !== Infinity; };

for (const amp of [0.2, 0.02, 0.004, 0.002]) assert(heard(speech(amp)), `speech at ${amp} must reach the model`);
assert(!heard(make(28, () => 0)), 'digital silence is skipped');
assert(!heard(noise(0.0005)) && !heard(noise(0.004)), 'faint steady noise is skipped');

// A quiet speaker after a loud one, with hardly any pauses in the recording
const two = new Float32Array(56 * SR); two.set(speech(0.3)); two.set(speech(0.01), 28 * SR);
const e2 = frameEnergy(two);
assert(speechLevel(e2, 280, 560) !== Infinity, 'a quiet speaker is not measured against a loud one');

// Cuts always move forward and never exceed 30 s
const e = frameEnergy(two);
for (let p = 0; p < two.length;) { const n = nextCut(e, p, two.length); assert(n > p && n - p <= 30 * SR); p = n; }

const words = s => s.split(' ').map(word => ({ word })), text = w => w.map(x => x.word).join(' ');
const same = s => assert.equal(text(collapseRepeats(words(s))), s);
same('לא, לא, לא, זה לא נכון'); same('כן כן כן כן כן'); same('לאט לאט לאט לאט'); same('עוד פעם עוד פעם עוד פעם');
assert.equal(text(collapseRepeats(words(Array(9).fill('תודה').join(' ')))), 'תודה');
assert.equal(text(collapseRepeats(words(Array(5).fill('תודה רבה לכם').join(' ')))), 'תודה רבה לכם');
const lines = n => Array.from({ length: n }, (_, i) => ({ start: i, text: 'כן.' }));
assert.equal(collapseLines(lines(3)).length, 3); assert.equal(collapseLines(lines(8)).length, 1);

// Pauses are found between syllable groups, not inside them
const gap = new Float32Array(60000).fill(0); gap.set(speech(0.2).subarray(0, 16000)); gap.set(speech(0.2).subarray(0, 16000), 40000);
const ge = frameEnergy(gap), gp = findPauses(ge, 0, ge.length, speechLevel(ge, 0, ge.length));
assert(gp.some(([a, b]) => a < 1.2 && b > 2.3), 'the long pause is found');

// Subtitles: the shared cases (also used by the Python version), and the rules on each
const { cases } = JSON.parse(await readFile(new URL('./subtitle-cases.json', import.meta.url)));
for (const c of cases) {
  const cues = buildCues(c.segments), round = x => Math.round(x * 1000) / 1000;
  assert.deepEqual(cues.map(q => ({ start: round(q.start), end: round(q.end), text: q.text })), c.cues, c.name);
  assert.equal(cues.map(q => q.text).join(' ').replace(/\s+/g, ' '), c.segments.map(s => s.text).join(' '), 'no word is lost');
  cues.forEach((q, i) => {
    const l = q.text.split('\n'); assert(l.length <= 2 && (l.every(x => x.length <= LIMITS.line) || !q.text.includes(' ')));
    assert(q.end > q.start && (!i || q.start >= cues[i - 1].start));
  });
}
assert.equal(estimateWords({ start: 0, end: 1, text: '  ' }).length, 0);
assert((await zip([{ name: 'א.txt', blob: new Blob(['x']) }])).size > 100);
console.log('ok');
