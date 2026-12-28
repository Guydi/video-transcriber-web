"""Compare the web transcriber's outputs with the local tool's (see web_vs_local_test_plan.md).

Usage:
  python compare.py --local DIR_OR_BASE --web DIR_OR_BASE [--ref reference.txt]
                    [--bench bench.json] [--local-times local_times.json] [--out report.md]

DIR_OR_BASE is the path without extension, e.g. results/local/lecture -> lecture.txt/.srt/.json.
Needs: pip install jiwer
"""
import argparse, json, re, sys, difflib, unicodedata
from pathlib import Path

try:
    import jiwer
except ImportError:
    sys.exit("pip install jiwer")

# ── Hebrew normalizer, after ivrit.ai's evaluate_model.py: strip niqqud and
# punctuation, unify quotes/geresh, collapse spaces. ───────────────────────────
NIQQUD = re.compile(r"[\u0591-\u05C7]")
def normalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text)
    text = NIQQUD.sub("", text)
    text = text.replace("״", '"').replace("׳", "'").replace("–", "-").replace("—", "-")
    text = re.sub(r"[^\w\s'\"%]", " ", text)            # punctuation -> space
    text = re.sub(r"(?<!\w)['\"]|['\"](?!\w)", " ", text)  # quotes not inside a word (keep צ'ק, צה"ל)
    return re.sub(r"\s+", " ", text).strip().lower()

def read(base, ext):
    p = Path(f"{base}.{ext}")
    return p.read_text(encoding="utf-8") if p.exists() else None

def parse_srt(s):
    segs = []
    for block in re.split(r"\n\s*\n", s.strip()):
        lines = block.strip().splitlines()
        if len(lines) < 3: continue
        m = re.match(r"(\d+):(\d+):(\d+),(\d+) --> (\d+):(\d+):(\d+),(\d+)", lines[1])
        if not m: continue
        g = list(map(int, m.groups()))
        segs.append({"start": g[0]*3600+g[1]*60+g[2]+g[3]/1000, "end": g[4]*3600+g[5]*60+g[6]+g[7]/1000, "text": " ".join(lines[2:])})
    return segs

def wer_cer(ref, hyp):
    r, h = normalize(ref), normalize(hyp)
    if not r: return None, None
    return jiwer.wer(r, h), jiwer.cer(r, h)

def loops(text, min_rep=3):
    """Phrases of 1-8 words repeated min_rep+ times in a row."""
    w = normalize(text).split(); found = []
    for n in range(1, 9):
        i = 0
        while i + n * min_rep <= len(w):
            reps = 1
            while w[i+reps*n:i+(reps+1)*n] == w[i:i+n]: reps += 1
            if reps >= min_rep: found.append((" ".join(w[i:i+n]), reps)); i += reps * n
            else: i += 1
    return found

def missing(a_segs, b_segs, min_len=5.0):
    """Stretches >= min_len s where A has text and B has none."""
    out = []
    for s in a_segs:
        if s["end"] - s["start"] < min_len: continue
        overlap = sum(max(0, min(s["end"], t["end"]) - max(s["start"], t["start"])) for t in b_segs)
        if overlap < 0.2 * (s["end"] - s["start"]): out.append(s)
    return out

def drift(a_segs, b_segs):
    """Start-time difference between segments matched by text similarity."""
    diffs = []
    for s in a_segs:
        best, score = None, 0.6
        for t in b_segs:
            if abs(t["start"] - s["start"]) > 30: continue
            r = difflib.SequenceMatcher(None, normalize(s["text"]), normalize(t["text"])).ratio()
            if r > score: best, score = t, r
        if best: diffs.append(abs(best["start"] - s["start"]))
    return (sum(diffs)/len(diffs), max(diffs), len(diffs)) if diffs else (None, None, 0)

def word_diff(a, b, limit=60):
    aw, bw = normalize(a).split(), normalize(b).split()
    rows = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, aw, bw, autojunk=False).get_opcodes():
        if op == "equal": continue
        kind = {"replace": "substitution", "delete": "deletion (missing in web)", "insert": "insertion (extra in web)"}[op]
        ctx = " ".join(aw[max(0, i1-4):i1])
        rows.append(f"| {kind} | …{ctx} | ~~{' '.join(aw[i1:i2])}~~ | **{' '.join(bw[j1:j2])}** |")
        if len(rows) >= limit: rows.append("| … | | | |"); break
    return rows

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--local", required=True); ap.add_argument("--web", required=True)
    ap.add_argument("--ref"); ap.add_argument("--bench"); ap.add_argument("--local-times")
    ap.add_argument("--out", default="report.md")
    a = ap.parse_args()
    lt, wt = read(a.local, "txt"), read(a.web, "txt")
    ls, ws = parse_srt(read(a.local, "srt") or ""), parse_srt(read(a.web, "srt") or "")
    md = [f"# Comparison: {Path(a.web).name}", ""]
    if lt and wt:
        w, c = wer_cer(lt, wt)
        md += ["## Local vs web", f"- WER: **{w:.3f}**, CER: **{c:.3f}** (normalized, local as reference)", ""]
    if a.ref:
        ref = Path(a.ref).read_text(encoding="utf-8")
        md += ["## Accuracy vs reference", "| version | WER | CER |", "|---|---|---|"]
        for name, txt in (("local", lt), ("web", wt)):
            if txt: w, c = wer_cer(ref, txt); md.append(f"| {name} | {w:.3f} | {c:.3f} |")
        md.append("")
    md += ["## Hallucination loops (phrase repeated 3+ times in a row)"]
    for name, txt in (("local", lt), ("web", wt)):
        if txt: l = loops(txt); md.append(f"- {name}: {len(l)}" + (f" — e.g. {l[:3]}" if l else ""))
    md.append("")
    if ls and ws:
        md += ["## Missing content (≥5 s with text in one version only)",
               f"- in local, missing in web: {len(missing(ls, ws))}", f"- in web, missing in local: {len(missing(ws, ls))}", ""]
        mean, mx, n = drift(ls, ws)
        md += ["## Timestamp drift (segment starts, matched by text)",
               f"- matched {n} segments; mean {mean:.2f} s, max {mx:.2f} s" if n else "- no segments matched", ""]
    lj, wj = read(a.local, "json"), read(a.web, "json")
    if lj and wj:
        lw, ww = json.loads(lj), json.loads(wj)
        md += ["## Word timestamps", f"- local words: {len(lw)}, web words: {len(ww)}", ""]
    if lt and wt:
        md += ["## Word-level differences (local → web)", "| type | context | local | web |", "|---|---|---|---|", *word_diff(lt, wt), ""]
    if a.bench:
        b = json.loads(Path(a.bench).read_text(encoding="utf-8"))
        md += ["## Timing (web, from bench.json)", "| file | device | dtype | audio s | extract s | model load s | transcribe s | total s | RTF |", "|---|---|---|---|---|---|---|---|---|"]
        for r in b.get("runs", []):
            md.append(f"| {r.get('file')} | {r.get('device')} | {json.dumps(r.get('dtype'))} | {r.get('audioSeconds')} | {r.get('extractSeconds')} | "
                      f"{r.get('modelLoadSeconds')} | {r.get('transcribeSeconds')} | {r.get('totalSeconds')} | {r.get('rtfTotal')} |" + (f" ERROR {r['error']}" if r.get("error") else ""))
        md.append("")
    if a.local_times:
        md += ["## Timing (local)", "```", Path(a.local_times).read_text(encoding="utf-8"), "```"]
    Path(a.out).write_text("\n".join(md), encoding="utf-8")
    print(f"wrote {a.out}")

if __name__ == "__main__":
    main()
