// ---- durable storage for the browser page (injected into the page script by build-browser.mjs; runs inside its closure) ----
// Layers, newest data wins:
//   1. localStorage        the engine's own save (fast, ~5 MB, lost when the person clears site data)
//   2. IndexedDB 'state'   a mirror of every save (bigger quota, survives a localStorage failure)
//   3. IndexedDB 'archive' permanent history: every closed trade, dead agent and event, appended as they happen (never trimmed)
//   4. a backup file       "Back up now" downloads one; "Auto-save to a file" keeps one on disk up to date (Chrome/Edge)
// The page also asks the browser to mark this storage persistent so it is not evicted when the disk is low.
const BACKUP_AT = 'jarvis-arena-lastbackup-v1';
const st = { savedAt: 0, bytes: 0, archRows: 0, persisted: null, idbOk: true, fileState: 'off', fileName: '', fileAt: 0, restored: '' };
let dbp = null, fileHandle = null, latestJson = '', lastFileAt = 0, fileBusy = false, pendingRestore = null;
const idbOpen = () => dbp || (dbp = new Promise((res, rej) => {
  try {
    const r = indexedDB.open('jarvis-arena', 1);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv'); if (!d.objectStoreNames.contains('archive')) d.createObjectStore('archive', { autoIncrement: true }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error || new Error('indexedDB error')); r.onblocked = () => rej(new Error('indexedDB blocked'));
  } catch (e) { rej(e); }
}).catch(e => { dbp = null; throw e; }));
const idbTx = async (store, mode, fn) => {
  const d = await idbOpen();
  return new Promise((res, rej) => { const tx = d.transaction(store, mode); const out = fn(tx.objectStore(store)); tx.oncomplete = () => res(out && 'result' in out ? out.result : undefined); tx.onerror = tx.onabort = () => rej(tx.error || new Error('indexedDB transaction failed')); });
};
const kvGet = k => idbTx('kv', 'readonly', s => s.get(k));
const kvSet = (k, v) => idbTx('kv', 'readwrite', s => s.put(v, k));
const kvDel = k => idbTx('kv', 'readwrite', s => s.delete(k));
const lastBackup = () => { try { return Number(localStorage.getItem(BACKUP_AT)) || 0; } catch { return 0; } };
const markBackup = t => { try { localStorage.setItem(BACKUP_AT, String(t)); } catch {} };
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const savedAtOf = raw => { try { const d = JSON.parse(raw); return d && Array.isArray(d.agents) ? (d.savedAt || 1) : -1; } catch { return -1; } };

// Called by onMsg for every engine save. localStorage is tried by the caller; this mirrors it and reports whether the copy is safe somewhere.
function mirrorState(json) {
  latestJson = json; st.savedAt = Date.now(); st.bytes = json.length;
  const p = kvSet('state', json).then(() => { st.idbOk = true; return true; }, () => { st.idbOk = false; return false; });
  writeFileSoon();
  return p;
}
// Archive rows from the engine (JSON strings, one per row).
function archAppend(rows) {
  if (!Array.isArray(rows) || !rows.length) return;
  idbTx('archive', 'readwrite', s => { for (const r of rows) s.add(r); }).then(() => { st.archRows += rows.length; }, () => { st.idbOk = false; });
}

// At start-up: take the newest of localStorage and IndexedDB, ask for persistent storage, load counters and the file handle.
async function storageInit() {
  if (String(env.FRESH) === '1') { try { await kvDel('state'); } catch {} }
  else {
    let raw = null; try { raw = await kvGet('state'); } catch { st.idbOk = false; }
    const a = saved ? savedAtOf(saved) : -1, b = typeof raw === 'string' ? savedAtOf(raw) : -1;
    if (b > a && b > 0) { saved = raw; st.restored = 'Recovered your agents from this browser\u2019s backup copy (the main copy was missing or older).'; try { localStorage.setItem(KEY, raw); } catch {} }
    else if (a > b && a > 0) { try { await kvSet('state', saved); } catch {} }
  }
  try { if (navigator.storage && navigator.storage.persist) st.persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist()); } catch {}
  try { st.archRows = await idbTx('archive', 'readonly', s => s.count()); } catch {}
  try { fileHandle = (await kvGet('fileHandle')) || null; if (fileHandle) { st.fileName = fileHandle.name; st.fileState = (await fileHandle.queryPermission({ mode: 'readwrite' })) === 'granted' ? 'on' : 'needs-permission'; } } catch { fileHandle = null; }
}

// ---- backup file on disk (File System Access API; Chrome and Edge) ----
function writeFileSoon() { if (fileHandle && st.fileState === 'on' && Date.now() - lastFileAt > 60000) writeFile(false); }
async function writeFile(force) {
  if (!fileHandle || !latestJson || fileBusy) return;
  fileBusy = true;
  try {
    if ((await fileHandle.queryPermission({ mode: 'readwrite' })) !== 'granted') { st.fileState = 'needs-permission'; return; }
    const w = await fileHandle.createWritable(); await w.write(latestJson); await w.close();
    lastFileAt = Date.now(); st.fileAt = lastFileAt; st.fileState = 'on'; markBackup(lastFileAt);
  } catch (e) { st.fileState = 'error'; st.fileErr = e.message || String(e); }
  finally { fileBusy = false; }
}
async function chooseFile() {
  try {
    const h = await window.showSaveFilePicker({ suggestedName: 'jarvis-arena-autosave.json', types: [{ description: 'Arena backup (JSON)', accept: { 'application/json': ['.json'] } }] });
    fileHandle = h; st.fileName = h.name; st.fileState = 'on'; try { await kvSet('fileHandle', h); } catch {}
    toEngine({ type: 'save' }); await new Promise(r => setTimeout(r, 700)); await writeFile(true);
  } catch (e) { if (e && e.name !== 'AbortError') { st.fileState = 'error'; st.fileErr = e.message || String(e); } }
}
async function reenableFile() {
  try { if (fileHandle && (await fileHandle.requestPermission({ mode: 'readwrite' })) === 'granted') { st.fileState = 'on'; toEngine({ type: 'save' }); await new Promise(r => setTimeout(r, 700)); await writeFile(true); } } catch (e) { st.fileState = 'error'; st.fileErr = e.message || String(e); }
}
async function stopFile() { fileHandle = null; st.fileState = 'off'; st.fileName = ''; try { await kvDel('fileHandle'); } catch {} }

// ---- downloads ----
function saveBlob(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 8000); }
async function freshState() { // ask the engine to save now, then read the newest copy we hold
  toEngine({ type: 'save' }); await new Promise(r => setTimeout(r, 700));
  let best = latestJson || ''; try { const ls = localStorage.getItem(KEY); if (ls && savedAtOf(ls) >= savedAtOf(best)) best = ls; } catch {}
  if (!best) { try { best = (await kvGet('state')) || ''; } catch {} }
  return best;
}
async function backupNow() {
  const raw = await freshState(); if (!raw) return 'Nothing to back up yet: the arena has not saved. Try again in a few seconds.';
  saveBlob(new Blob([raw], { type: 'application/json' }), 'jarvis-arena-backup-' + stamp() + '.json'); markBackup(Date.now());
  return 'Backup downloaded (' + (raw.length / 1048576).toFixed(2) + ' MB). Keep it somewhere outside this browser.';
}
async function downloadHistory() {
  toEngine({ type: 'save' }); await new Promise(r => setTimeout(r, 700));
  const d = await idbOpen(), parts = []; let n = 0;
  await new Promise((res, rej) => {
    const cur = d.transaction('archive', 'readonly').objectStore('archive').openCursor(); let buf = [];
    cur.onsuccess = () => { const c = cur.result; if (c) { buf.push(c.value); n++; if (buf.length >= 20000) { parts.push(buf.join('\n') + '\n'); buf = []; } c.continue(); } else { if (buf.length) parts.push(buf.join('\n') + '\n'); res(); } };
    cur.onerror = () => rej(cur.error);
  });
  if (!n) return 'The history archive is empty so far: it fills as agents trade and die.';
  saveBlob(new Blob(parts, { type: 'application/x-ndjson' }), 'jarvis-arena-history-' + stamp() + '.ndjson');
  return 'History downloaded: ' + n.toLocaleString() + ' rows (one JSON object per line: trades, dead agents, events).';
}
// ---- restore ----
async function readRestore(file) {
  const text = await file.text(); let d; try { d = JSON.parse(text); } catch { return { ok: false, msg: 'That file is not valid JSON, so it cannot be a backup.' }; }
  if (d && d.state && !Array.isArray(d.agents)) d = typeof d.state === 'string' ? JSON.parse(d.state) : d.state;
  if (!d || !Array.isArray(d.agents) || !d.agents.length || !Number.isFinite(d.startedAt)) return { ok: false, msg: 'That file is not an arena backup (no agents found). Use a file from "Back up now" or the auto-save file.' };
  pendingRestore = JSON.stringify(d);
  return { ok: true, msg: 'Backup from ' + (d.savedAt ? new Date(d.savedAt).toLocaleString() : 'an unknown time') + ': ' + d.agents.length + ' agents, ' + (d.graveyard || []).length + ' in the graveyard. Press "Replace the arena with this backup" to use it.' };
}
async function applyRestore() {
  if (!pendingRestore) return;
  resetting = true; // stop the running engine from saving over it
  try { localStorage.setItem(KEY, pendingRestore); } catch {}
  try { await kvSet('state', pendingRestore); } catch {}
  location.reload();
}

// ---- the panel ----
function buildDataPanel() {
  const btn = document.createElement('button'); btn.type = 'button'; btn.id = 'dataBtn'; btn.textContent = 'Data & backup'; btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', 'dataPanel');
  document.getElementById('dlBtn').after(btn);
  const p = document.createElement('form'); p.id = 'dataPanel'; p.noValidate = true; p.onsubmit = e => e.preventDefault();
  p.innerHTML = '<span class="hint" id="dStatus" role="status" aria-live="polite" style="flex-basis:100%"></span>' +
    '<span class="sep"></span><button type="button" id="dBackup">Back up now</button><button type="button" id="dHist">Download full history</button>' +
    '<label class="filebtn" for="dFile" style="cursor:pointer;border:1px solid var(--line);border-radius:6px;padding:4px 10px;font:12px var(--display)">Restore from a backup\u2026</label><input id="dFile" type="file" accept=".json,application/json" style="display:none;min-width:0">' +
    '<button type="button" id="dApply" style="display:none">Replace the arena with this backup</button>' +
    '<span class="sep"></span><button type="button" id="dAuto">Auto-save to a file\u2026</button><button type="button" id="dReauto" style="display:none">Re-enable auto-save</button><button type="button" id="dStop" style="display:none">Stop auto-save</button>' +
    '<span id="dMsg" role="status" aria-live="polite" style="color:var(--accent)"></span>' +
    '<span class="hint" style="flex-basis:100%">What is kept: the arena\u2019s state is saved in this browser every few seconds (two copies). Every trade, dead agent and event is also appended to a permanent history that is never trimmed, so you can study them later. The history stays when you press Reset. Browsers can still lose site data (clearing cookies, a low disk), so keep a file backup too.</span>';
  bar.append(p);
  const $ = id => document.getElementById(id), msg = t => { $('dMsg').textContent = t || ''; };
  btn.onclick = () => { p.classList.toggle('on'); btn.setAttribute('aria-expanded', String(p.classList.contains('on'))); refresh(); };
  $('dBackup').onclick = async () => { msg('Saving\u2026'); msg(await backupNow()); refresh(); };
  $('dHist').onclick = async () => { msg('Reading the history\u2026'); try { msg(await downloadHistory()); } catch (e) { msg('Could not read the history: ' + e.message); } };
  $('dFile').onchange = async e => { const f = e.target.files && e.target.files[0]; if (!f) return; const r = await readRestore(f); msg(r.msg); $('dApply').style.display = r.ok ? '' : 'none'; e.target.value = ''; };
  $('dApply').onclick = applyRestore;
  const fsOk = typeof window.showSaveFilePicker === 'function';
  $('dAuto').onclick = async () => { if (!fsOk) { msg('This browser cannot keep a file up to date by itself. Use Chrome or Edge, or press "Back up now" now and then.'); return; } await chooseFile(); msg(st.fileState === 'error' ? 'Could not set that up: ' + (st.fileErr || 'unknown error') : st.fileState === 'on' ? 'Auto-save is on: ' + st.fileName : ''); refresh(); };
  $('dReauto').onclick = async () => { await reenableFile(); refresh(); };
  $('dStop').onclick = async () => { await stopFile(); refresh(); };
  const ago = t => { if (!t) return 'never'; const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 90 ? s + ' s ago' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 172800 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
  function refresh() {
    const lb = lastBackup(), stale = !lb || Date.now() - lb > 864e5;
    const parts = ['Saved ' + ago(st.savedAt) + ' (' + (st.bytes / 1048576).toFixed(2) + ' MB)', st.idbOk ? 'second copy kept' : 'second copy NOT working', 'history: ' + st.archRows.toLocaleString() + ' rows',
      st.persisted === true ? 'storage marked persistent' : st.persisted === false ? 'storage not protected from clean-up by the browser' : 'persistence unknown', 'file backup: ' + (st.fileState === 'on' ? 'auto-saving to ' + st.fileName + ' (' + ago(st.fileAt) + ')' : st.fileState === 'needs-permission' ? 'auto-save paused, press Re-enable' : st.fileState === 'error' ? 'auto-save error' : 'last download ' + ago(lb))];
    $('dStatus').textContent = parts.join(' \u00b7 ');
    $('dReauto').style.display = st.fileState === 'needs-permission' ? '' : 'none'; $('dStop').style.display = st.fileState === 'on' || st.fileState === 'needs-permission' ? '' : 'none'; $('dAuto').style.display = fsOk && st.fileState === 'off' ? '' : 'none';
    btn.textContent = 'Data & backup' + (stale && st.fileState !== 'on' && st.savedAt ? ' \u26a0' : ''); btn.title = stale && st.fileState !== 'on' ? 'No file backup in the last 24 hours' : '';
  }
  setInterval(refresh, 3000); refresh();
  if (st.restored) banner(st.restored);
  window.__ARENA_STORAGE__ = { st, refresh, backupNow, downloadHistory, idbTx, kvGet };
}
