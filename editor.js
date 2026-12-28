// The correction panel of a finished file: a player and the text, line by line.
// Built only when the user opens it.
const VIDEO_RE = /\.(mp4|mkv|mov|m4v|webm|avi|wmv|flv|mpg|mpeg|ts)$/i;

// item: { name, file|null, lang, segments }. onChange() runs after every correction.
// Returns { el, close }.
export function openEditor(item, { fmtTime, onChange }) {
  const el = document.createElement('div'); el.className = 'editor';
  const media = document.createElement('div'); media.className = 'ed-media';
  const list = document.createElement('div'); list.className = 'ed-list'; list.dir = item.lang === 'he' ? 'rtl' : 'ltr';
  el.append(media, list);
  let player = null, url = null, active = null;

  function note(text, button) {
    const p = document.createElement('p'); p.className = 'hint'; p.textContent = text;
    media.replaceChildren(p);
    if (button) media.append(button);
  }
  function dropPlayer() {
    if (player) { player.pause(); player.removeAttribute('src'); player.load(); player = null; }
    if (url) { URL.revokeObjectURL(url); url = null; }
  }
  function showPlayer() {
    dropPlayer();
    if (!item.file) {   // reopened from the saved list: the file itself is never stored
      const input = document.createElement('input'); input.type = 'file'; input.hidden = true; input.accept = 'video/*,audio/*,.mkv';
      input.addEventListener('change', () => { if (input.files[0]) { item.file = input.files[0]; showPlayer(); } });
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn l mini'; b.textContent = 'בחירת הקובץ';
      b.addEventListener('click', () => input.click());
      note(`כדי לשמוע תוך כדי תיקון, בחרו שוב את הקובץ ${item.name}. אפשר גם לתקן בלי לשמוע.`, b); media.append(input);
      return;
    }
    const isVideo = (item.file.type || '').startsWith('video') || VIDEO_RE.test(item.file.name);
    player = document.createElement(isVideo ? 'video' : 'audio');
    player.controls = true; player.preload = 'metadata'; player.playsInline = true;
    player.addEventListener('error', () => { dropPlayer(); note('הדפדפן לא יכול לנגן את סוג הקובץ הזה. אפשר לתקן בלי הנגן.'); }, { once: true });
    player.addEventListener('timeupdate', follow);
    url = URL.createObjectURL(item.file); player.src = url;
    media.replaceChildren(player);
  }

  // Marks the line being played, and keeps it in view unless the user is typing
  function follow() {
    const t = player?.currentTime ?? 0;
    const i = item.segments.findLastIndex(s => s.start <= t + 0.05);
    const row = list.children[i]; if (row === active) return;
    active?.classList.remove('on'); active = row || null; active?.classList.add('on');
    if (active && !player.paused && !list.contains(document.activeElement))
      list.scrollTop = active.offsetTop - list.clientHeight / 2;
  }

  item.segments.forEach((seg, i) => {
    const row = document.createElement('div'); row.className = 'ed-row';
    const time = document.createElement('button'); time.type = 'button'; time.className = 'ed-time';
    time.textContent = fmtTime(seg.start); time.title = 'השמעה מכאן'; time.setAttribute('aria-label', `השמעה מ-${fmtTime(seg.start)}`);
    time.addEventListener('click', () => { if (player) { player.currentTime = seg.start; player.play().catch(() => {}); } else media.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
    const text = document.createElement('div'); text.className = 'ed-text'; text.textContent = seg.text;
    try { text.contentEditable = 'plaintext-only'; } catch { text.contentEditable = 'true'; }
    text.setAttribute('role', 'textbox'); text.setAttribute('aria-label', `שורה ${i + 1}`); text.spellcheck = true;
    text.addEventListener('input', () => { seg.text = text.textContent.replace(/\s+/g, ' ').trim(); onChange(); });
    text.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); row.nextElementSibling?.querySelector('.ed-text').focus(); }
    });
    row.append(time, text); list.append(row);
  });

  showPlayer();
  return { el, close() { dropPlayer(); el.remove(); } };
}
