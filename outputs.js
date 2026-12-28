// Output files: TXT (one segment per line), SRT (short cues, see subtitles.js)
// and RTL DOCX (paragraphs split at pauses >= 1.5 s).
import { buildCues } from './subtitles.js';

export const FORMATS = [
  { k: 'txt',  label: 'TXT',  mime: 'text/plain;charset=utf-8' },
  { k: 'srt',  label: 'SRT',  mime: 'application/x-subrip;charset=utf-8' },
  { k: 'docx', label: 'DOCX', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
];

// Same as fmt_time_srt in whisper_ui.py (milliseconds truncated, not rounded)
export function fmtTimeSrt(t) {
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const ms = Math.floor((s % 1) * 1000);
  const p = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)},${p(ms, 3)}`;
}

export function buildTxt(segs) {
  return segs.map(s => s.text.trim()).join('\n');
}

export function buildSrt(segs) {
  return buildCues(segs).map((c, i) => `${i + 1}\n${fmtTimeSrt(c.start)} --> ${fmtTimeSrt(c.end)}\n${c.text}\n`).join('\n');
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

export async function buildOutput(kind, segments, language) {
  const segs = segments.filter(s => s.text.trim());   // a line emptied by the user is left out
  const f = FORMATS.find(x => x.k === kind);
  if (kind === 'docx') return buildDocx(segs, language);
  return new Blob([kind === 'srt' ? buildSrt(segs) : buildTxt(segs)], { type: f.mime });
}
