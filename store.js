// Finished transcripts, kept in this browser only (IndexedDB) so that closing the page
// by mistake loses nothing. Text and corrections are kept, never the video or audio.
export const KEEP_DAYS = 30;

let opened = null;
const db = () => opened ??= new Promise((resolve, reject) => {
  const r = indexedDB.open('transcriber', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('transcripts', { keyPath: 'key' });
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
async function run(mode, fn) {
  const tx = (await db()).transaction('transcripts', mode), req = fn(tx.objectStore('transcripts'));
  return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(req.result); tx.onerror = tx.onabort = () => reject(tx.error); });
}

// record: { key, name, lang, duration, savedAt, segments }
export const putTranscript = record => run('readwrite', s => s.put(record));
export const deleteTranscript = key => run('readwrite', s => s.delete(key));

// Newest first. Those not touched for KEEP_DAYS are deleted.
export async function listTranscripts() {
  const all = await run('readonly', s => s.getAll()), limit = Date.now() - KEEP_DAYS * 86400000;
  for (const r of all) if (r.savedAt < limit) await deleteTranscript(r.key);
  return all.filter(r => r.savedAt >= limit).sort((a, b) => b.savedAt - a.savedAt);
}
