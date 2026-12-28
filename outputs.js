// Output files, in the same formats as the local tool (whisper_ui.py):
// TXT (one segment per line), SRT, RTL DOCX (paragraphs split at pauses >= 1.5 s)
// and word-level JSON [{start, end, word}].

export const FORMATS = [
  { k: 'txt',  label: 'TXT',  desc: 'טקסט רגיל',     mime: 'text/plain;charset=utf-8' },
  { k: 'srt',  label: 'SRT',  desc: 'כתוביות',        mime: 'application/x-subrip;charset=utf-8' },
  { k: 'docx', label: 'DOCX', desc: 'מסמך Word',      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  { k: 'json', label: 'JSON', desc: 'תזמון לכל מילה', mime: 'application/json;charset=utf-8' },
];

// Same as fmt_time_srt in whisper_ui.py (milliseconds truncated, not rounded)
export function fmtTimeSrt(t) {
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const ms = Math.floor((s % 1) * 1000);
  const p = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)},${p(ms, 3)}`;
}

// split_segment() from whisper_ui.py: long segments are cut every max_words words.
export function splitSegment(seg, maxWords = 20) {
  if (!seg.words || seg.words.length <= maxWords) return [seg];
  const out = [];
  for (let i = 0; i < seg.words.length; i += maxWords) {
    const w = seg.words.slice(i, i + maxWords);
    out.push({ start: w[0].start, end: w.at(-1).end, text: w.map(x => x.word.trim()).join(' '), words: w });
  }
  return out;
}

export function buildTxt(segs) {
  return segs.map(s => s.text.trim()).join('\n');
}

export function buildSrt(segs) {
  const lines = [];
  segs.forEach((s, i) => lines.push(String(i + 1), `${fmtTimeSrt(s.start)} --> ${fmtTimeSrt(s.end)}`, s.text.trim(), ''));
  return lines.join('\n');
}

export function buildJson(segs) {
  const words = [];
  const r3 = x => Math.round(x * 1000) / 1000;
  for (const s of segs) for (const w of (s.words || []))
    words.push({ start: r3(w.start), end: r3(w.end), word: w.word.trim() });
  return JSON.stringify(words, null, 2);
}

export async function buildDocx(segs, language = 'he') {
  const { Document, Packer, Paragraph, TextRun, AlignmentType } = await import('./vendor/docx/docx.mjs');
  const PAUSE = 1.5, isHeb = language === 'he';
  const groups = []; let cur = [];
  segs.forEach((s, i) => {
    cur.push(s);
    const last = i === segs.length - 1;
    const gap = last ? 0 : segs[i + 1].start - s.end;
    if (last || gap >= PAUSE) { groups.push(cur); cur = []; }
  });
  const paras = groups.map(g => new Paragraph({
    bidirectional: isHeb,
    alignment: isHeb ? AlignmentType.RIGHT : AlignmentType.LEFT,
    spacing: { after: 160, before: 0 },          // 8pt after, as in the local tool
    children: [new TextRun({
      text: g.map(s => s.text.trim()).join(' '),
      size: 24,                                   // 12pt (half-points)
      font: isHeb ? 'David' : 'Calibri',
      rightToLeft: isHeb,
    })],
  }));
  const margin = 1417;                            // 2.5 cm in twips
  const doc = new Document({
    sections: [{ properties: { page: { margin: { top: margin, bottom: margin, left: margin, right: margin } } }, children: paras }],
  });
  return Packer.toBlob(doc);
}

export async function buildOutput(kind, segs, language) {
  const f = FORMATS.find(x => x.k === kind);
  if (kind === 'docx') return buildDocx(segs, language);
  const text = kind === 'txt' ? buildTxt(segs) : kind === 'srt' ? buildSrt(segs) : buildJson(segs);
  return new Blob([text], { type: f.mime });
}
