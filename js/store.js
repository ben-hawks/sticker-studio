// Persistence: small settings in localStorage, the project (with images) in IndexedDB.
const DB = 'sticker-studio', STORE = 'kv';

function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idb(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => res(req?.result); tx.onerror = () => rej(tx.error);
  });
}
export const saveProject = p => idb('readwrite', s => s.put(p, 'project'));
export const loadProject = () => idb('readonly', s => s.get('project'));

export function loadSettings(key) {
  try { return JSON.parse(localStorage.getItem('ss.' + key)) || {}; } catch { return {}; }
}
export function saveSettings(key, v) {
  try { localStorage.setItem('ss.' + key, JSON.stringify(v)); } catch {}
}
