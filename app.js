// UI and queue. Follows the local tool's flow (whisper_ui.py): settings for new
// files, per-file settings, a queue with per-file and bulk cancel, live progress
// with time estimates, and TXT/SRT/DOCX/JSON outputs.
import { BRAND } from './brand.js';
import { MODELS, findModel } from './models.js';
import { FORMATS, buildOutput, splitSegment } from './outputs.js';
import { extractAudio } from './audio.js';
import { Engine, detectDevice, dtypeFor, sizeFor } from './engine.js';

const VERSION = '2.0.3';
const params = new URLSearchParams(location.search);
const BENCH = params.get('bench') === '1';
const CAN_PICK_DIR = 'showDirectoryPicker' in window;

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
const sameSettings = (a, b) => JSON.stringify(a) === JSON.stringify(b);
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
  return `סיבה נפוצה היא שהאצת הגרפיקה כבויה בדפדפן. כך מפעילים אותה:
    <ol>
      <li>העתיקו את הכתובת ${addr('settings/system')} <button class="btn l mini" type="button" data-copy="${br}://settings/system">העתקה</button></li>
      <li>פתחו לשונית חדשה, הדביקו את הכתובת בשורת הכתובת ולחצו Enter.</li>
      <li>הפעילו ${toggle}.</li>
      <li>לחצו על "הפעלה מחדש" ליד האפשרות. כל חלונות הדפדפן ייסגרו וייפתחו שוב, לכן שמרו קודם עבודה פתוחה.</li>
      <li>חזרו לכאן. אם ההודעה הזאת נעלמה, כרטיס המסך בשימוש.</li>
    </ol>
    אם האפשרות כבר פעילה, עדכנו את מנהל ההתקן של כרטיס המסך, או בדקו מה כתוב ליד WebGPU בכתובת ${addr('gpu')}.`;
}
$('cap-warning').addEventListener('click', async e => {
  const text = e.target.closest('[data-copy]')?.dataset.copy; if (!text) return;
  try { await navigator.clipboard.writeText(text); showToast('הכתובת הועתקה'); } catch { showToast('לא ניתן להעתיק. סמנו את הכתובת והעתיקו ידנית'); }
});
const capReady = detectDevice().then(c => {
  cap = c;
  $('device-line').textContent = deviceText(c);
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

// ── Default settings (remembered between visits) ────────────────────────────
const SAVE_OPTS = [
  { v: 'download', label: 'תיקיית ההורדות' },
  ...(CAN_PICK_DIR ? [{ v: 'folder', label: 'תיקייה שבוחרים' }] : []),
];
let saveDir = null;   // folder handle chosen this visit (browsers don't keep it between visits)

function initialDefaults() {
  const base = { lang: 'he', model: MODELS.he[0].value, txt: true, srt: true, docx: true, json: false, save: 'download', filter: true };
  try {
    const saved = JSON.parse(localStorage.getItem('transcriber-defaults') || 'null');
    if (saved && MODELS[saved.lang] && findModel(saved.model) && SAVE_OPTS.some(o => o.v === saved.save)) return { ...base, ...saved };
  } catch {}
  return base;
}
let defaults = initialDefaults();
function saveDefaults() { try { localStorage.setItem('transcriber-defaults', JSON.stringify(defaults)); } catch {} }

let uid = 0;
function settingsControls(s) {
  const n = `g${uid++}`;
  const langs = [['he', 'עברית'], ['en', 'English']].map(([v, t]) =>
    `<label class="ch"><input type="radio" name="${n}-lang" data-k="lang" value="${v}" ${s.lang === v ? 'checked' : ''}>${t}</label>`).join('');
  const models = MODELS[s.lang].map(m =>
    `<option value="${esc(m.value)}" ${m.value === s.model ? 'selected' : ''}>${esc(m.label)}</option>`).join('');
  const fmts = FORMATS.map(f =>
    `<label class="ch"><input type="checkbox" data-k="${f.k}" ${s[f.k] ? 'checked' : ''}>${f.label} <small>${f.desc}</small></label>`).join('');
  const saves = SAVE_OPTS.map(o => `<option value="${o.v}" ${s.save === o.v ? 'selected' : ''}>${o.label}</option>`).join('');
  const dir = s.save === 'folder'
    ? `<button type="button" class="lnk" data-act="pick-dir">${saveDir ? `תיקייה: ${esc(saveDir.name)} (להחלפה)` : 'בחירת תיקייה'}</button>` : '';
  return `
    <div class="field"><div class="field-label">שפת התמלול</div><div class="chs">${langs}</div></div>
    <label class="field"><span class="field-label">מודל</span><select data-k="model">${models}</select></label>
    <div class="field"><div class="field-label">פורמטים</div><div class="chs">${fmts}</div></div>
    <div class="field"><label class="field"><span class="field-label">שמירת התמלילים</span><select data-k="save">${saves}</select></label>${dir}</div>
    <label class="tgl"><input type="checkbox" role="switch" data-k="filter" ${s.filter ? 'checked' : ''}><span class="sw" aria-hidden="true"></span>
      <span>לדלג על קטעי שקט ולסנן חזרות (מונע "הזיות" כמו "תודה" שחוזר על עצמו)</span></label>`;
}

async function pickFolder() {
  try { saveDir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'transcripts' }); return true; }
  catch { return false; }
}

function bindSettings(container, getSettings, onChange) {
  container.addEventListener('click', async e => {
    if (e.target.closest('[data-act="pick-dir"]')) { if (await pickFolder()) onChange(); }
  });
  container.addEventListener('change', async e => {
    const k = e.target.dataset.k; if (!k) return;
    const s = getSettings();
    if (k === 'lang') { s.lang = e.target.value; s.model = MODELS[s.lang][0].value; }
    else if (k === 'model') s.model = e.target.value;
    else if (k === 'save') {
      if (e.target.value === 'folder' && !saveDir && !(await pickFolder())) { onChange(); return; }
      s.save = e.target.value;
    } else if (k === 'filter') s.filter = e.target.checked;
    else {
      s[k] = e.target.checked;
      if (!FORMATS.some(f => s[f.k])) { s[k] = true; showToast('צריך לבחור לפחות פורמט אחד'); }
    }
    onChange();
  });
}

function settingsSummary(s) {
  const model = findModel(s.model)?.short || s.model;
  const fmts = FORMATS.filter(f => s[f.k]).map(f => f.label).join(' ');
  const save = s.save === 'folder' ? (saveDir ? `תיקייה: ${saveDir.name}` : 'תיקייה שבוחרים') : 'הורדות';
  return [s.lang === 'he' ? 'עברית' : 'English', model, fmts, save, s.filter ? 'סינון הזיות' : null]
    .filter(Boolean).map(esc).join(' · ');
}

const defaultsEl = $('defaults');
function renderDefaults() { defaultsEl.innerHTML = settingsControls(defaults); }
bindSettings(defaultsEl, () => defaults, () => { saveDefaults(); renderDefaults(); syncApplyNotice(); queueItems.forEach(renderItemSettings); });
renderDefaults();

function syncApplyNotice() {
  const differing = queueItems.filter(x => x.state === 'waiting' && !sameSettings(x.settings, defaults));
  $('apply-notice').hidden = differing.length === 0;
  $('apply-text').textContent = differing.length === 1
    ? 'קובץ אחד ממתין בתור עם הגדרות שונות מאלו.'
    : `${differing.length} קבצים ממתינים בתור עם הגדרות שונות מאלו.`;
}
$('apply-btn').addEventListener('click', () => {
  for (const item of queueItems) if (item.state === 'waiting') { item.settings = structuredClone(defaults); renderItemSettings(item); }
  syncApplyNotice();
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
                   settings: structuredClone(defaults), state: 'waiting', timer: null, outputs: null };
    queueItems.push(item); renderItem(item);
    getMediaDuration(file).then(d => { item.duration = d && isFinite(d) ? d : null; setText(`dur-${item.id}`, item.duration ? fmtTime(item.duration) : '—'); });
  }
  syncButtons(); syncApplyNotice();
}

$('add-btn').addEventListener('click', () => fileInput.click());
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
    <div class="q-settings"><span id="chips-${item.id}"></span><button class="lnk" type="button" id="edit-${item.id}">עריכה</button></div>
    <div class="q-edit" id="editor-${item.id}" hidden>
      <div class="fields" id="editor-fields-${item.id}"></div>
      <div style="margin-top:16px"><button class="btn mini" type="button" id="editor-done-${item.id}">סיום</button></div>
    </div>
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
  const editor = $(`editor-${item.id}`), fields = $(`editor-fields-${item.id}`);
  $(`edit-${item.id}`).addEventListener('click', () => { editor.hidden = !editor.hidden; if (!editor.hidden) fields.innerHTML = settingsControls(item.settings); });
  $(`editor-done-${item.id}`).addEventListener('click', () => { editor.hidden = true; });
  bindSettings(fields, () => item.settings, () => { fields.innerHTML = settingsControls(item.settings); renderItemSettings(item); syncApplyNotice(); });
  renderItemSettings(item);
}

function renderItemSettings(item) {
  const chips = $(`chips-${item.id}`); if (!chips) return;
  chips.textContent = ''; chips.insertAdjacentHTML('beforeend', settingsSummary(item.settings));
}
function lockItemSettings(item) { $(`edit-${item.id}`)?.remove(); const ed = $(`editor-${item.id}`); if (ed) ed.hidden = true; }

const setText = (id, t) => { const el = $(id); if (el) el.textContent = t; };
function setState(item, cls, label) { const el = $(`state-${item.id}`); if (el) { el.className = `q-state st-${cls}`; el.textContent = label; } }
function setBar(item, mode, pct) {
  const b = $(`bar-${item.id}`); if (!b) return;
  b.className = `bar ${mode || ''}`; if (pct !== undefined) b.firstElementChild.style.width = pct + '%';
}
function setDetail(item, html) { const d = $(`detail-${item.id}`); if (d) d.innerHTML = html; }
function setCard(item, cls) { const el = $(`qi-${item.id}`); if (el) el.className = `q-item ${cls || ''}`; }
function showRemove(item) { const b = $(`action-${item.id}`); if (b) { b.textContent = '✕'; b.className = 'q-x'; b.title = 'הסרה מהתור'; } }
function showCancel(item) { const b = $(`action-${item.id}`); if (b) { b.textContent = 'ביטול'; b.className = 'btn l mini'; b.title = ''; } }
function stopTimer(item) { if (item.timer) { clearInterval(item.timer); item.timer = null; } }

function onActionClick(item) {
  if (['waiting', 'done', 'error', 'cancelled', 'stopped'].includes(item.state)) {
    item.state = 'removed'; queueItems = queueItems.filter(x => x !== item);
    $(`qi-${item.id}`)?.remove(); syncButtons(); syncApplyNotice();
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

function syncButtons() {
  startBtn.disabled = isRunning || !queueItems.some(x => x.state === 'waiting');
  stopBtn.disabled = !isRunning;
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

window.addEventListener('beforeunload', e => { if (isRunning) { e.preventDefault(); e.returnValue = ''; } });

function failItem(item, message) {
  item.state = 'error'; stopTimer(item);
  setState(item, 'error', 'שגיאה'); setBar(item, 'error', 100); setDetail(item, ''); showRemove(item); setCard(item, 'is-error');
  $(`result-${item.id}`).innerHTML = `<div class="q-log">${esc(message)}</div>`;
}

function friendlyError(e) {
  const m = String(e?.message || e);
  if (/out of memory|OOM|Aborted\(\)|allocation/i.test(m)) return 'אין מספיק זיכרון בדפדפן לקובץ הזה. סגרו לשוניות אחרות ונסו שוב, או בחרו את המודל הקל.';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return 'הורדת המודל נכשלה. בדקו את החיבור לאינטרנט ונסו שוב (מה שכבר ירד נשמר).';
  if (/QuotaExceeded|quota/i.test(m)) return 'אין מספיק מקום פנוי בדיסק כדי לשמור את המודל.';
  return m;
}

async function transcribeItem(item) {
  item.state = 'loading'; lockItemSettings(item); syncApplyNotice(); showCancel(item); setCard(item, 'is-running');
  const s = item.settings, model = findModel(s.model), bench = { file: item.name, sizeMB: +(item.size / 1048576).toFixed(1) };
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
    const load = await engine.load(s.model, cap, ev => {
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
    const res = await engine.transcribe(item.id, audio.pcm, s.lang === 'he' ? 'hebrew' : 'english', s.filter, msg => {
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
    const segs = res.segments.flatMap(x => splitSegment(x, 20));
    await finishItem(item, segs);
    const total = (performance.now() - t0) / 1000;
    Object.assign(bench, {
      transcribeSeconds: +transcribeSeconds.toFixed(1), totalSeconds: +total.toFixed(1),
      rtfTranscribe: +(transcribeSeconds / duration).toFixed(3), rtfTotal: +(total / duration).toFixed(3),
      windows: res.stats.windows, skippedWindows: res.stats.skipped, perWindowMs: res.stats.inferMs,
      wordTimestamps: res.stats.wordTimestamps, wasmThreads: res.stats.threads, segments: segs.length,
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

// ── Saving ──────────────────────────────────────────────────────────────────
async function uniqueName(dir, stem, kinds) {
  for (let n = 1; ; n++) {
    const base = n === 1 ? stem : `${stem} (${n})`;
    let taken = false;
    for (const k of kinds) { try { await dir.getFileHandle(`${base}.${k}`); taken = true; break; } catch {} }
    if (!taken) return base;
  }
}
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function finishItem(item, segs) {
  const s = item.settings, kinds = FORMATS.filter(f => s[f.k]).map(f => f.k), stem = stemOf(item.name);
  const outputs = [];
  for (const k of kinds) {
    try { outputs.push({ kind: k, blob: await buildOutput(k, segs, s.lang) }); }
    catch (e) { console.error(`${k} error`, e); }   // keep the other formats even if one fails
  }
  item.outputs = outputs; item.text = segs.map(x => x.text.trim()).join('\n');
  let where = 'נשמר בתיקיית ההורדות';
  if (s.save === 'folder' && saveDir) {
    try {
      if ((await saveDir.requestPermission?.({ mode: 'readwrite' })) === 'denied') throw new Error('denied');
      const base = await uniqueName(saveDir, stem, kinds);
      for (const o of outputs) {
        const fh = await saveDir.getFileHandle(`${base}.${o.kind}`, { create: true });
        const w = await fh.createWritable(); await w.write(o.blob); await w.close();
      }
      where = `נשמר בתיקייה: ${esc(saveDir.name)}`;
    } catch {
      outputs.forEach(o => download(o.blob, `${stem}.${o.kind}`));
      where = 'לא ניתן היה לשמור בתיקייה שנבחרה, ולכן הקבצים ירדו לתיקיית ההורדות';
    }
  } else {
    outputs.forEach(o => download(o.blob, `${stem}.${o.kind}`));
  }
  item.state = 'done'; setState(item, 'done', 'הושלם'); setBar(item, 'done', 100); setCard(item, 'is-done');
  setText(`eta-${item.id}`, '✓'); showRemove(item);
  setDetail(item, where);
  const result = $(`result-${item.id}`);
  result.innerHTML = '<div class="q-result"></div>';
  const row = result.firstChild;
  const addBtn = (label, fn, title) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn l mini'; b.textContent = label;
    if (title) b.title = title; b.addEventListener('click', fn); row.appendChild(b);
  };
  for (const o of outputs) addBtn(`הורדת ${o.kind.toUpperCase()}`, () => download(o.blob, `${stem}.${o.kind}`));
  addBtn('העתקת הטקסט', async () => { try { await navigator.clipboard.writeText(item.text); showToast('הטקסט הועתק'); } catch { showToast('לא ניתן להעתיק'); } });
  addBtn('הצגת הטקסט', () => {
    let pv = result.querySelector('.preview');
    if (pv) { pv.remove(); return; }
    pv = document.createElement('div'); pv.className = 'preview'; pv.textContent = item.text; result.appendChild(pv);
  });
}

// ── Bench mode (?bench=1) ───────────────────────────────────────────────────
const benchLog = { tool: `web ${VERSION}`, userAgent: navigator.userAgent, crossOriginIsolated: self.crossOriginIsolated,
                   hardwareConcurrency: navigator.hardwareConcurrency, deviceMemoryGB: navigator.deviceMemory ?? null, runs: [] };
capReady.then(c => { benchLog.capability = c; renderBench(); });
function addBench(r) { benchLog.runs.push({ at: new Date().toISOString(), ...r }); renderBench(); }
function renderBench() { if (BENCH) $('bench-log').textContent = JSON.stringify(benchLog, null, 2); }
$('bench-save').addEventListener('click', () => download(new Blob([JSON.stringify(benchLog, null, 2)], { type: 'application/json' }), 'bench.json'));

window.__transcriber = { benchLog, queueItems: () => queueItems };   // for automated tests
