// UI and queue: one drop zone, then a card per file with its language, a queue with per-file and bulk cancel, live
// progress with time estimates, and finished transcripts to save as TXT/SRT/DOCX or ZIP.
import { BRAND } from './brand.js';
import { LANGS } from './models.js';
import { FORMATS, buildOutput } from './outputs.js';
import { openEditor } from './editor.js';
import { KEEP_DAYS, putTranscript, deleteTranscript, listTranscripts } from './store.js';
import { extractAudio } from './audio.js';
import { saveFile, zip } from './save.js';
import { Engine, detectDevice, dtypeFor, sizeFor, isDownloaded } from './engine.js';

const VERSION = '2.2.0';
const params = new URLSearchParams(location.search);
const BENCH = params.get('bench') === '1';

// ── Branding ────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
$('wordmark').textContent = BRAND.wordmark;
if (BRAND.logo) { $('logo').src = BRAND.logo; $('logo').alt = BRAND.logoAlt; $('logo').hidden = false; }
$('app-name').textContent = BRAND.appName;
$('app-sub').textContent = BRAND.subtitle;
$('credit').textContent = BRAND.credit;
$('version').textContent = `גרסה ${VERSION}`;
if (BRAND.helpUrl) { const a = $('help-link'); a.href = BRAND.helpUrl; a.textContent = BRAND.helpText; a.hidden = false; }
if (BENCH) $('bench').hidden = false;

// ── Helpers ─────────────────────────────────────────────────────────────────
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const stemOf = n => n.includes('.') ? n.slice(0, n.lastIndexOf('.')) : n;
const extOf  = n => n.includes('.') ? n.slice(n.lastIndexOf('.') + 1).toUpperCase() : '';
function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) return '—';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
let toastTimer = null;
function showToast(text) {
  const t = $('toast'); t.textContent = text; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 4500);
}
function getMediaDuration(file) {
  return new Promise(resolve => {
    const el = (file.type || '').startsWith('audio') ? new Audio() : document.createElement('video');
    el.preload = 'metadata';
    const url = URL.createObjectURL(file);
    el.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(el.duration || null); };
    el.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    el.src = url;
  });
}

// ── What this computer can do ───────────────────────────────────────────────
let cap = { device: 'wasm', f16: false };
// Same rule as asr-worker.js: several threads only when the page is cross-origin isolated
const cpuThreads = () => self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
function deviceText(c, threads = cpuThreads()) {
  if (c.device !== 'webgpu') return `עיבוד: מעבד, ${threads === 1 ? 'תהליכון אחד' : `${threads} תהליכונים`} (${c.reason})`;
  const a = c.adapter || {}, name = a.description || [a.vendor, a.architecture].filter(Boolean).join(' ');
  return 'עיבוד: כרטיס מסך' + (name ? ` (${name})` : '');
}
// Why the graphics card isn't used (reason from detectDevice), and what to do about it
function noGpuText(reason) {
  if (reason === 'forced') return 'זה נבחר בכתובת הדף. כדי לחזור למצב הרגיל, מחקו ממנה את device=wasm.';
  if (reason === 'no-webgpu') return 'הדפדפן הזה לא תומך בעבודה עם כרטיס המסך. פתחו את הכלי ב-Chrome או ב-Edge מעודכנים.';
  const edge = /Edg\//.test(navigator.userAgent), br = edge ? 'edge' : 'chrome';
  // Pages can't link to chrome:// or edge:// addresses, so offer to copy them
  const addr = p => `<bdi dir="ltr">${br}://${p}</bdi>`;
  const toggle = edge ? 'את האפשרות של האצת הגרפיקה (<bdi dir="ltr">Use graphics acceleration when available</bdi>)'
    : 'את "שימוש בהאצת עיבוד גרפי כשהאפשרות זמינה" (באנגלית: <bdi dir="ltr">Use graphics acceleration when available</bdi>)';
  return `סיבה נפוצה היא שהאצת הגרפיקה כבויה בדפדפן.
    <details><summary>איך מפעילים אותה</summary><ol>
      <li>העתיקו את הכתובת ${addr('settings/system')} <button class="btn l mini" type="button" data-copy="${br}://settings/system">העתקה</button></li>
      <li>פתחו לשונית חדשה, הדביקו את הכתובת בשורת הכתובת ולחצו Enter.</li>
      <li>הפעילו ${toggle}.</li>
      <li>לחצו על "הפעלה מחדש" ליד האפשרות. כל חלונות הדפדפן ייסגרו וייפתחו שוב, לכן שמרו קודם עבודה פתוחה.</li>
      <li>חזרו לכאן. אם ההודעה הזאת נעלמה, כרטיס המסך בשימוש.</li>
    </ol>
    אם האפשרות כבר פעילה, עדכנו את מנהל ההתקן של כרטיס המסך, או בדקו מה כתוב ליד WebGPU בכתובת ${addr('gpu')}.</details>`;
}
$('cap-warning').addEventListener('click', async e => {
  const text = e.target.closest('[data-copy]')?.dataset.copy; if (!text) return;
  try { await navigator.clipboard.writeText(text); showToast('הכתובת הועתקה'); } catch { showToast('לא ניתן להעתיק. סמנו את הכתובת והעתיקו ידנית'); }
});
const capReady = detectDevice().then(c => {
  cap = c;
  $('device-line').textContent = deviceText(c).replace('עיבוד: ', '');
  syncDownloadNote();
  const warn = $('cap-warning');
  if (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) {
    warn.innerHTML = '<strong>הכלי מיועד למחשב.</strong> בטלפון ובטאבלט התמלול איטי מאוד ועלול להיעצר. פתחו את הכלי במחשב, ב-Chrome או ב-Edge.';
    warn.hidden = false;
  } else if (c.device === 'wasm') {
    warn.innerHTML = '<strong>התמלול ירוץ על המעבד ולא על כרטיס המסך, ולכן יהיה איטי</strong> (בדרך כלל יותר מאורך הקובץ). ' + noGpuText(c.reason);
    warn.hidden = false;
  }
  return c;
});

// ── Queue ───────────────────────────────────────────────────────────────────
let queueItems = [], isRunning = false, globalStop = false, idCounter = 0, current = null;
const engine = new Engine();
const startBtn = $('start-btn'), stopBtn = $('stop-btn'), queueList = $('queue-list'), fileInput = $('file-input');

function addFiles(files) {
  if (!isRunning) globalStop = false;
  for (const file of files) {
    if (queueItems.some(x => x.state === 'waiting' && x.name === file.name && x.size === file.size)) continue;
    const item = { id: idCounter++, file, name: file.name, size: file.size, duration: null,
                   lang: 'he', state: 'waiting', timer: null };
    queueItems.push(item); renderItem(item);
    getMediaDuration(file).then(d => { item.duration = d && isFinite(d) ? d : null; setText(`dur-${item.id}`, item.duration ? fmtTime(item.duration) : '—'); });
  }
  syncButtons();
}

$('drop').addEventListener('click', () => fileInput.click());
$('drop').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
fileInput.addEventListener('change', () => { addFiles([...fileInput.files]); fileInput.value = ''; });
document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drag-over'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag-over'); });
document.addEventListener('drop', async e => {
  e.preventDefault(); document.body.classList.remove('drag-over');
  addFiles(await filesFromDrop(e.dataTransfer));
});

// A dropped folder adds the media files directly inside it, as in the local tool
const MEDIA_RE = /\.(mp4|mkv|mov|m4v|webm|avi|wmv|flv|mpg|mpeg|ts|mp3|wav|m4a|aac|ogg|opus|flac|wma)$/i;
async function filesFromDrop(dt) {
  const out = [], entries = [...dt.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  for (const en of entries) {
    if (en.isFile) out.push(await new Promise(r => en.file(r, () => r(null))));
    else if (en.isDirectory) {
      const kids = await new Promise(r => en.createReader().readEntries(r, () => r([])));
      for (const k of kids.filter(k => k.isFile && MEDIA_RE.test(k.name)).sort((a, b) => a.name.localeCompare(b.name)))
        out.push(await new Promise(r => k.file(r, () => r(null))));
    }
  }
  return out.filter(Boolean);
}

function renderItem(item) {
  const div = document.createElement('div');
  div.className = 'q-item'; div.id = `qi-${item.id}`;
  div.innerHTML = `
    <div class="q-head">
      <div class="q-title"><span class="q-name" title="${esc(item.name)}">${esc(stemOf(item.name))}</span><span class="q-ext">${esc(extOf(item.name))}</span></div>
      <span class="q-state st-waiting" id="state-${item.id}">ממתין</span>
      <button class="q-x" id="action-${item.id}" type="button" title="הסרה מהתור" aria-label="הסרה מהתור">✕</button>
    </div>
    <div class="q-lang" id="lang-${item.id}" role="radiogroup" aria-label="שפת התמלול"></div>
    <div class="q-stats">
      <div>אורך הקובץ: <span id="dur-${item.id}">—</span></div>
      <div>זמן עיבוד: <span id="elapsed-${item.id}">—</span></div>
      <div>נותר לעיבוד: <span id="eta-${item.id}">—</span></div>
    </div>
    <div class="bar" id="bar-${item.id}"><i></i></div>
    <div class="q-detail" id="detail-${item.id}" aria-live="polite"></div>
    <div id="result-${item.id}"></div>`;
  queueList.appendChild(div);
  $(`action-${item.id}`).addEventListener('click', () => onActionClick(item));
  $(`lang-${item.id}`).addEventListener('change', e => { item.lang = e.target.value; syncDownloadNote(); });
  renderLang(item);
}

// Can be changed while the file waits, then becomes plain text
function renderLang(item) {
  $(`lang-${item.id}`).innerHTML = item.state !== 'waiting' ? LANGS[item.lang].label : '<span class="seg">' + Object.entries(LANGS).map(([v, l]) =>
    `<label><input type="radio" name="lang-${item.id}" value="${v}" ${v === item.lang ? 'checked' : ''}>${l.label}</label>`).join('') + '</span>';
}

const setText = (id, t) => { const el = $(id); if (el) el.textContent = t; };
function setState(item, cls, label) { const el = $(`state-${item.id}`); if (el) { el.className = `q-state st-${cls}`; el.textContent = label; } syncZip(); }
function setBar(item, mode, pct) {
  const b = $(`bar-${item.id}`); if (!b) return;
  b.className = `bar ${mode || ''}`; if (pct !== undefined) b.firstElementChild.style.width = pct + '%';
}
function setDetail(item, html) { const d = $(`detail-${item.id}`); if (d) d.innerHTML = html; }
function setCard(item, cls) { const el = $(`qi-${item.id}`); if (el) el.className = `q-item ${cls || ''}`; }
function showRemove(item) { const b = $(`action-${item.id}`); if (b) { b.textContent = '✕'; b.className = 'q-x'; b.title = 'הסרה מהתור'; } }
function showCancel(item) { const b = $(`action-${item.id}`); if (b) { b.textContent = 'ביטול'; b.className = 'btn l mini'; b.title = ''; } }
function stopTimer(item) { if (item.timer) { clearInterval(item.timer); item.timer = null; } }

async function onActionClick(item) {
  if (['waiting', 'done', 'error', 'cancelled', 'stopped'].includes(item.state)) {
    if (item.keepTimer) await keep(item);   // a correction from the last half second
    if (isUnsaved(item) && !confirm(`התמלול של "${stemOf(item.name)}" עוד לא נשמר. להסיר אותו בכל זאת?`)) return;
    item.editor?.close();
    item.state = 'removed'; queueItems = queueItems.filter(x => x !== item);
    $(`qi-${item.id}`)?.remove(); syncButtons(); renderSaved();
  } else if (confirm(`לבטל את תמלול "${stemOf(item.name)}"?`)) {
    endItem(item, 'cancelled', 'בוטל');
  }
}

// Ends a running item at once (cancel or stop): the extraction and the model stop immediately.
function endItem(item, state, label) {
  item.state = state;
  item.abort?.abort(); engine.abort();
  stopTimer(item); setState(item, state, label); setBar(item, '', 0); setDetail(item, ''); showRemove(item); setCard(item);
}

startBtn.addEventListener('click', startQueue);
stopBtn.addEventListener('click', () => {
  if (!confirm('לעצור את כל התמלולים?')) return;
  globalStop = true;
  if (current && ['loading', 'running'].includes(current.state)) endItem(current, 'stopped', 'נעצר');
  syncButtons();
});

// The page starts as a drop zone only; the buttons appear with the cards
function syncButtons() {
  const waiting = queueItems.some(x => x.state === 'waiting');
  document.body.classList.toggle('has-files', queueItems.length > 0);
  startBtn.hidden = isRunning || !waiting;
  stopBtn.hidden = !isRunning;
  syncZip(); syncDownloadNote();
}

// Before a first start: say that the model will be downloaded, and how big it is
async function syncDownloadNote() {
  const note = $('download-note'), langs = new Set(queueItems.filter(x => x.state === 'waiting').map(x => x.lang));
  let mb = 0;
  if (!isRunning) for (const l of langs) if (!await isDownloaded(LANGS[l].model, cap)) mb += sizeFor(LANGS[l].model, cap);
  note.hidden = !mb || isRunning;
  note.textContent = `בפעם הראשונה יורד מודל התמלול, כ-${(mb / 1000).toFixed(1)}GB. ההורדה חד-פעמית.`;
}

async function startQueue() {
  if (isRunning) return;
  isRunning = true; globalStop = false; syncButtons();
  try { await navigator.storage?.persist?.(); } catch {}
  await capReady;
  while (!globalStop) {
    const item = queueItems.find(x => x.state === 'waiting');
    if (!item) break;
    current = item;
    await transcribeItem(item);
  }
  current = null; isRunning = false; syncButtons();
}

// Transcripts are kept in the browser (store.js); this is for when that failed or is still pending
const isUnsaved = item => item.state === 'done' && !item.stored && !item.downloaded;
window.addEventListener('beforeunload', e => { if (isRunning || queueItems.some(isUnsaved)) { e.preventDefault(); e.returnValue = ''; } });

function failItem(item, message) {
  item.state = 'error'; stopTimer(item);
  setState(item, 'error', 'שגיאה'); setBar(item, 'error', 100); setDetail(item, ''); showRemove(item); setCard(item, 'is-error');
  $(`result-${item.id}`).innerHTML = `<div class="q-log">${esc(message)}</div>`;
}

function friendlyError(e) {
  const m = String(e?.message || e);
  if (/out of memory|OOM|Aborted\(\)|allocation/i.test(m)) return 'אין מספיק זיכרון בדפדפן לקובץ הזה. סגרו לשוניות ותוכנות אחרות ונסו שוב.';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return 'הורדת המודל נכשלה. בדקו את החיבור לאינטרנט ונסו שוב (מה שכבר ירד נשמר).';
  if (/QuotaExceeded|quota/i.test(m)) return 'אין מספיק מקום פנוי בדיסק כדי לשמור את המודל.';
  return m;
}

async function transcribeItem(item) {
  item.state = 'loading'; renderLang(item); showCancel(item); setCard(item, 'is-running');
  const { model, whisper } = LANGS[item.lang], bench = { file: item.name, sizeMB: +(item.size / 1048576).toFixed(1) };
  const t0 = performance.now();
  item.timer = setInterval(() => setText(`elapsed-${item.id}`, fmtTime((performance.now() - t0) / 1000)), 1000);
  item.abort = new AbortController();
  try {
    // 1. Audio
    setState(item, 'loading', 'מחלץ שמע'); setBar(item, 'busy');
    setDetail(item, 'מחלץ את השמע מהקובץ...');
    const audio = await extractAudio(item.file, {
      signal: item.abort.signal,
      onProgress: p => { if (p != null) { setBar(item, '', Math.round(p * 100)); setDetail(item, `מחלץ את השמע מהקובץ... ${Math.round(p * 100)}%`); } },
    });
    if (item.state !== 'loading') return;
    const duration = audio.pcm.length / 16000;
    item.duration = duration; setText(`dur-${item.id}`, fmtTime(duration));
    Object.assign(bench, { audioSeconds: +duration.toFixed(1), extractMethod: audio.method, extractSeconds: +audio.seconds.toFixed(1) });

    // 2. Model
    setState(item, 'loading', 'טוען מודל'); setBar(item, 'busy'); setDetail(item, 'טוען את מודל התמלול...');
    const load = await engine.load(model, cap, ev => {
      if (ev.type !== 'downloading' || item.state !== 'loading') return;
      setState(item, 'loading', 'מוריד מודל');
      // Files start one after another, so the running total is low at first: use the known size
      const mb = Math.round(ev.loaded / 1048576), tot = Math.max(Math.round(ev.total / 1048576), sizeFor(model, cap));
      setBar(item, '', Math.min(99, Math.round(mb / tot * 100)));
      setDetail(item, `הורדה חד-פעמית של המודל בגרסה ל${cap.device === 'webgpu' ? 'כרטיס המסך' : 'מעבד'}: <span class="t">${mb.toLocaleString()} / ${tot.toLocaleString()} MB</span>. בפעמים הבאות הוא ייטען מהמחשב.`);
    });
    if (item.state !== 'loading') return;
    Object.assign(bench, { model: model.repo, device: cap.device, dtype: dtypeFor(model, cap), modelLoadSeconds: +(load.seconds || 0).toFixed(1), modelAlreadyLoaded: !!load.cached });

    // 3. Transcription
    item.state = 'running'; setState(item, 'running', 'מתמלל'); setBar(item, '', 0);
    setDetail(item, load.cached ? 'מתמלל...' : 'מתמלל... הקטע הראשון לוקח קצת יותר זמן.');
    const tStart = performance.now();
    const res = await engine.transcribe(item.id, audio.pcm, whisper, msg => {
      if (item.state !== 'running' || msg.type !== 'progress') return;
      const pct = Math.round(msg.end / msg.duration * 100);
      setBar(item, '', pct);
      const el = (performance.now() - tStart) / 1000;
      if (msg.end > 0) setText(`eta-${item.id}`, fmtTime((msg.duration - msg.end) / (msg.end / el)));
      setDetail(item, `<span class="t">${fmtTime(msg.end)} / ${fmtTime(msg.duration)}</span> · ${pct}%` +
        (msg.text ? `<span class="seg-text">${esc(msg.text)}</span>` : ''));
    });
    if (item.state !== 'running') return;
    const transcribeSeconds = (performance.now() - tStart) / 1000;

    // 4. Outputs
    item.segments = res.segments;
    finishItem(item);
    await keep(item);
    const total = (performance.now() - t0) / 1000;
    Object.assign(bench, {
      transcribeSeconds: +transcribeSeconds.toFixed(1), totalSeconds: +total.toFixed(1),
      rtfTranscribe: +(transcribeSeconds / duration).toFixed(3), rtfTotal: +(total / duration).toFixed(3),
      windows: res.stats.windows, skippedWindows: res.stats.skipped, perWindowMs: res.stats.inferMs,
      wasmThreads: res.stats.threads, segments: res.segments.length,
    });
    addBench(bench);
    // Enough detail in the finished card to diagnose speed from a screenshot
    $(`detail-${item.id}`).insertAdjacentHTML('beforeend',
      `<div>${esc(deviceText(cap, res.stats.threads))} · טעינת מודל ${fmtTime(load.seconds || 0)} · תמלול ${fmtTime(transcribeSeconds)} (פי ${(transcribeSeconds / duration).toFixed(2)} מאורך הקובץ)</div>`);
  } catch (e) {
    if (e?.name === 'AbortError' || ['cancelled', 'stopped', 'removed'].includes(item.state)) return;
    console.error(e);
    failItem(item, friendlyError(e));
    addBench({ ...bench, error: String(e?.message || e) });
    engine.abort();   // start clean for the next file
  } finally {
    stopTimer(item);
  }
}

// ── The finished transcript ─────────────────────────────────────────────────
function finishItem(item) {
  const stem = stemOf(item.name);
  item.state = 'done'; setState(item, 'done', 'הושלם'); setBar(item, 'done', 100); setCard(item, 'is-done');
  setText(`eta-${item.id}`, '✓'); showRemove(item);
  setDetail(item, `<div><span id="kept-${item.id}"></span> <button class="lnk" type="button" id="forget-${item.id}" hidden>מחיקה</button></div>`);
  $(`forget-${item.id}`).addEventListener('click', () => forget(item));

  const result = $(`result-${item.id}`);
  result.innerHTML = '<div class="q-result"></div>';
  const addBtn = (label, fn, cls = 'l') => {
    const b = document.createElement('button'); b.type = 'button'; b.className = `btn mini ${cls}`; b.textContent = label;
    b.addEventListener('click', () => fn(b)); result.firstChild.appendChild(b);
  };
  // Files are built on each click, so they always include the latest corrections
  const build = k => buildOutput(k, item.segments, item.lang);
  for (const f of FORMATS) addBtn(`הורדת ${f.label}`, () => save([item], `${stem}.${f.k}`, f.mime, () => build(f.k)));
  addBtn('העתקת הטקסט', async () => { try { await navigator.clipboard.writeText(await (await build('txt')).text()); showToast('הטקסט הועתק'); } catch { showToast('לא ניתן להעתיק'); } });
  addBtn('צפייה ותיקון', b => {
    if (item.editor) { item.editor.close(); item.editor = null; b.textContent = 'צפייה ותיקון'; return; }
    item.editor = openEditor(item, { fmtTime, onChange: () => { item.downloaded = false; keepSoon(item); } });
    result.append(item.editor.el); b.textContent = 'סגירת התיקון';
  });
}

async function save(items, name, mime, makeBlob) {
  try {
    const saved = await saveFile(name, mime, makeBlob); if (!saved) return;
    for (const x of items) x.downloaded = true;
    showToast(`הקובץ נשמר: ${saved}`);
  } catch (e) { console.error(e); showToast('השמירה נכשלה. נסו שוב או בחרו מקום אחר.'); }
}

// ── One ZIP for the whole queue ─────────────────────────────────────────────
// It holds what has finished so far, so the button and the line beside it say how much that is
function syncZip() {
  const n = (...states) => queueItems.filter(x => states.includes(x.state)).length;
  const all = queueItems.length, done = n('done'), left = n('waiting', 'loading', 'running'), failed = n('error'), stopped = n('cancelled', 'stopped');
  $('zip-btn').hidden = $('zip-text').hidden = !done;
  $('zip-btn').textContent = done < all ? `הורדת ${done} מתוך ${all} (ZIP)` : 'הורדת כל התמלולים (ZIP)';
  $('zip-btn').classList.toggle('l', left > 0);
  $('zip-text').textContent = [
    left ? `הסתיימו ${done} מתוך ${all}. קובץ ה-ZIP יכלול רק את מה שהסתיים עד עכשיו.` : 'כל התמלולים שהסתיימו, בכל הפורמטים.',
    failed ? `נכשלו: ${failed}.` : '', stopped ? `בוטלו או נעצרו: ${stopped}.` : '',
  ].filter(Boolean).join(' ');
}
$('zip-btn').addEventListener('click', () => {
  const items = queueItems.filter(x => x.state === 'done');   // what the button promised, even if more finish meanwhile
  const name = items.length === 1 ? stemOf(items[0].name) : `תמלולים ${new Date().toLocaleDateString('sv')}`;
  save(items, `${name}.zip`, 'application/zip', async () => {
    const files = [], used = new Set();
    for (const x of items) {
      const base = stemOf(x.name); let stem = base;   // two videos with the same name: "name (2)"
      for (let i = 2; used.has(stem.toLowerCase()); i++) stem = `${base} (${i})`;
      used.add(stem.toLowerCase());
      for (const f of FORMATS) files.push({ name: `${stem}.${f.k}`, blob: await buildOutput(f.k, x.segments, x.lang) });
    }
    return zip(files);
  });
});

// ── Kept in the browser ─────────────────────────────────────────────────────
async function keep(item) {
  clearTimeout(item.keepTimer); item.keepTimer = null;
  item.key ??= crypto.randomUUID();
  const version = item.version = (item.version || 0) + 1;
  try {
    await putTranscript({ key: item.key, name: item.name, lang: item.lang, duration: item.duration, savedAt: Date.now(), segments: item.segments });
    if (item.version === version) item.stored = true;
    showKept(item);
  } catch (e) {
    console.error(e); item.stored = false;
    setText(`kept-${item.id}`, 'התמלול לא נשמר בדפדפן. הורידו אותו לפני שסוגרים את הדף.');
  }
}
function showKept(item) {
  setText(`kept-${item.id}`, `נשמר בדפדפן הזה ל-${KEEP_DAYS} יום.`);
  const b = $(`forget-${item.id}`); if (b) b.hidden = false;
}
function keepSoon(item) {
  item.stored = false; item.version++;
  clearTimeout(item.keepTimer); item.keepTimer = setTimeout(() => keep(item), 500);
}
async function forget(item) {
  if (!confirm(`למחוק את התמלול של "${stemOf(item.name)}" מהדפדפן? אי אפשר לשחזר אותו.`)) return;
  clearTimeout(item.keepTimer);
  try { await deleteTranscript(item.key); } catch (e) { console.error(e); return showToast('המחיקה נכשלה. נסו שוב.'); }
  item.editor?.close(); item.state = 'removed'; queueItems = queueItems.filter(x => x !== item);
  $(`qi-${item.id}`)?.remove(); syncButtons();
}

// Earlier transcripts, closed by default and shown only when there are any
async function renderSaved() {
  let all = []; try { all = await listTranscripts(); } catch (e) { console.warn(e); }
  const list = all.filter(r => !queueItems.some(x => x.key === r.key));
  $('saved').hidden = !list.length; $('saved-count').textContent = list.length;
  $('saved-list').replaceChildren(...list.map(rec => {
    const row = document.createElement('div'); row.className = 's-row';
    row.innerHTML = `<span class="q-name">${esc(stemOf(rec.name))}</span><span class="hint">${esc(new Date(rec.savedAt).toLocaleDateString('he-IL'))}</span>
      <button class="lnk" type="button">פתיחה</button><button class="lnk" type="button">מחיקה</button>`;
    const [open, del] = row.querySelectorAll('button');
    open.addEventListener('click', () => {
      const item = { id: idCounter++, file: null, size: 0, timer: null, stored: true, state: 'done', ...rec };
      queueItems.push(item); renderItem(item); finishItem(item); syncButtons();
      $(`lang-${item.id}`).nextElementSibling.remove();   // processing times belong to the original run
      showKept(item); renderSaved();
      $(`qi-${item.id}`).scrollIntoView({ block: 'nearest' });
    });
    del.addEventListener('click', async () => {
      if (!confirm(`למחוק את התמלול של "${stemOf(rec.name)}" מהדפדפן? אי אפשר לשחזר אותו.`)) return;
      try { await deleteTranscript(rec.key); } catch { showToast('המחיקה נכשלה. נסו שוב.'); }
      renderSaved();
    });
    return row;
  }));
}
$('saved-clear').addEventListener('click', async () => {
  if (!confirm('למחוק מהדפדפן את כל התמלולים שברשימה? אי אפשר לשחזר אותם.')) return;
  try { for (const r of await listTranscripts()) if (!queueItems.some(x => x.key === r.key)) await deleteTranscript(r.key); }
  catch { showToast('המחיקה נכשלה. נסו שוב.'); }
  renderSaved();
});
renderSaved();
try { localStorage.removeItem('transcriber-defaults'); } catch {}   // settings of earlier versions

// ── How it works ────────────────────────────────────────────────────────────
$('about-btn').addEventListener('click', () => $('about').showModal());
$('about').addEventListener('click', e => { if (e.target === $('about') || e.target.closest('[data-close]')) $('about').close(); });

// ── Bench mode (?bench=1) ───────────────────────────────────────────────────
const benchLog = { tool: `web ${VERSION}`, userAgent: navigator.userAgent, crossOriginIsolated: self.crossOriginIsolated,
                   hardwareConcurrency: navigator.hardwareConcurrency, deviceMemoryGB: navigator.deviceMemory ?? null, runs: [] };
capReady.then(c => { benchLog.capability = c; renderBench(); });
function addBench(r) { benchLog.runs.push({ at: new Date().toISOString(), ...r }); renderBench(); }
function renderBench() { if (BENCH) $('bench-log').textContent = JSON.stringify(benchLog, null, 2); }
$('bench-save').addEventListener('click', () => saveFile('bench.json', 'application/json', () => new Blob([JSON.stringify(benchLog, null, 2)])));

window.__transcriber = { benchLog, queueItems: () => queueItems };   // for automated tests
