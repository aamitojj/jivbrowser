'use strict';
/**
 * Downloads (Chrome-style): progress, pause/resume/cancel, open / show in folder, queue limit,
 * speed / ETA, and dangerous-file handling. Risky types (exe, msi, js, …) or files from
 * look-alike sites are saved under a ".unconfirmed" name and stay unusable until the user
 * picks Keep or Discard. Only user actions in the UI / jiv://downloads can open files; the
 * AI agent has no access.
 *
 * Concurrent downloads: new items above maxConcurrent are paused immediately and marked
 * "queued"; finishing / cancelling / user-pausing frees a slot. Electron does not expose
 * cross-restart byte-range resume for arbitrary URLs, so orphans after a restart become
 * "interrupted" and Retry starts a fresh download of the original URL.
 */
const fs = require('fs');
const path = require('path');
const { shell, clipboard: electronClipboard } = require('electron');
const net = require('../shared/netutil');
const stats = require('../shared/downloadStats');
const { canStartDownload } = require('../shared/downloadSchedule');
const { batchUrls, fileSha256, downloadCategory, createBatchQueue } = require('../shared/downloadTools');
const SEG = require('../shared/segmentedDownload');
const { EngineDownload } = require('./downloadEngine');

function createDownloads({ data, getSettings, getDir, verdict, onChange, onStarted, incognito, dialog, win, clipboard, engineRequest, tor = false }) {
  const live = new Map(); // id -> { item, samples, queued, userPaused }
  let seq = Date.now();
  const reserved = new Set();
  const batchQueue = createBatchQueue();
  const pathKey = (p) => process.platform === 'win32' ? p.toLowerCase() : p;
  let verifying = false;
  const clip = clipboard || electronClipboard;

  const uniquePath = (dir, name) => {
    const ext = path.extname(name); const base = name.slice(0, name.length - ext.length);
    let p = path.join(dir, name); let i = 1;
    while (reserved.has(pathKey(p)) || fs.existsSync(p) || fs.existsSync(p + '.unconfirmed')) p = path.join(dir, `${base} (${i++})${ext}`);
    return p;
  };
  const rec = (id) => data.listDownloads().find((d) => d.id === id);
  const maxConcurrent = () => stats.clampConcurrent(getSettings().downloads && getSettings().downloads.maxConcurrent, 3);

  const schedule = () => incognito ? null : getSettings().downloads?.schedule;
  const withinSchedule = () => canStartDownload(schedule());

  const enrich = (r) => {
    if (!r) return r;
    const L = live.get(r.id);
    const record = stats.withStats(r, L && L.samples, Date.now());
    if (record.state === 'queued' && !withinSchedule()) record.scheduledStart = schedule().start;
    return record;
  };
  const save = (r) => { data.upsertDownload(r); onChange(enrich(r)); };

  function activeRunningCount() {
    let n = 0;
    for (const [id, L] of live) {
      if (L.queued || L.userPaused) continue;
      const r = rec(id);
      if (r && r.state === 'progressing') n++;
    }
    return n;
  }

  function launchBatch() {
    if (!withinSchedule()) return;
    const items = batchQueue.take({ running: activeRunningCount(), max: maxConcurrent(), canStart: true });
    for (const it of items) {
      if (!it || !it.wc || it.wc.isDestroyed()) { batchQueue.launched(1); continue; }
      try { it.wc.downloadURL(it.url); } catch { batchQueue.launched(1); }
    }
  }

  function pump() {
    if (!withinSchedule()) return;
    const max = maxConcurrent();
    for (const [id, L] of live) {
      if (activeRunningCount() >= max) break;
      if (!L.queued || !L.item) continue;
      try {
        if (typeof L.item.isDestroyed === 'function' && L.item.isDestroyed()) { live.delete(id); continue; }
      } catch { live.delete(id); continue; }
      L.queued = false;
      L.userPaused = false;
      const r = rec(id);
      if (r) { r.state = 'progressing'; r.queued = false; r.paused = false; save(r); }
      try { if (L.item.isPaused() || L.item.canResume()) L.item.resume(); } catch { /* ignore */ }
    }
    pumpEngines();
    launchBatch();
  }


  // ======================= v0.14 Jiv download engine =======================
  const globalLimiter = new SEG.TokenBucket(0);
  const engineEnabled = () => !!engineRequest && !tor && !!(getSettings().downloads && getSettings().downloads.segmentedEngine);
  const engineSettings = () => (getSettings().downloads || {});
  const refreshGlobalLimit = () => globalLimiter.setLimit((Number(engineSettings().speedLimitKBps) || 0) * 1024);
  const isEngine = (L) => !!(L && L.engineRecord);


  function newEngineRecord({ url, pageUrl, name, dir }) {
    const danger = net.downloadDanger(name, { sourceVerdict: (verdict(url) || verdict(pageUrl) || {}).level });
    let d = dir;
    if (!incognito && !danger && getSettings().downloads.categoryFolders) {
      const category = downloadCategory(name);
      if (category) d = path.join(dir, category);
    }
    try { fs.mkdirSync(d, { recursive: true }); } catch { d = dir; }
    let finalPath = uniquePath(d, name);
    if (getSettings().downloads.ask && dialog && !incognito) {
      const picked = dialog.showSaveDialogSync(win(), { defaultPath: finalPath });
      if (!picked) return null;
      finalPath = picked;
    }
    reserved.add(pathKey(finalPath));
    const id = 'd' + (seq++).toString(36);
    const r = { id, url, pageUrl, filename: path.basename(finalPath), path: finalPath, mime: '', state: 'progressing', received: 0, total: 0, start: Date.now(), danger: danger || '', paused: false, queued: false, engine: true };
    return r;
  }

  async function takeOver(item, wc) {
    const url = item.getURL();
    let name = net.safeFileName(item.getFilename());
    const pageUrl = wc && !wc.isDestroyed() ? wc.getURL() : '';
    const r = newEngineRecord({ url, pageUrl, name, dir: getDir() });
    if (!r) return;
    r.mime = item.getMimeType() || '';
    const overLimit = !withinSchedule() || activeRunningCount() >= maxConcurrent();
    const L = { engine: null, samples: [], queued: overLimit, userPaused: false, engineRecord: true };
    live.set(r.id, L);
    if (overLimit) { L.queued = true; r.state = 'queued'; r.paused = true; r.queued = true; }
    save(r);
    onStarted && onStarted(enrich(r));
    if (!overLimit) runEngine(r.id, null);
  }

  /** Start (or resume) the engine for a record. `state` = persisted engine state for resume. */
  async function runEngine(id, state) {
    const r = rec(id); const L = live.get(id);
    if (!r || !L) return;
    refreshGlobalLimit();
    const partPath = r.path + '.jivpart';
    const perDl = new SEG.TokenBucket((Number(r.speedLimitKBps) || 0) * 1024);
    L.limiter = perDl;
    const eng = new EngineDownload({
      url: r.url, mirrors: r.mirrors || [], partPath, connections: r.connections || engineSettings().engineConnections || 4,
      request: engineRequest, state: state || r.engineState || null, maxRetries: engineSettings().autoRetry === false ? 1 : 6,
      limiters: () => [perDl, globalLimiter],
      onProgress: ({ received, total, segments }) => {
        const cur = rec(id); if (!cur) return;
        cur.received = received; if (total) cur.total = total;
        cur.segments = segments.map((s) => ({ start: s.start, end: s.end, pos: s.pos, running: !!s.running }));
        L.samples = stats.pushSample(L.samples, Date.now(), received);
        const now = Date.now();
        if (now - (L.lastSave || 0) > 250) { L.lastSave = now; save(cur); }
      },
      onPersist: (st) => { const cur = rec(id); if (cur) { cur.engineState = st; data.upsertDownload(cur); } },
    });
    L.engine = eng;
    try {
      const prep = await eng.prepare();
      const cur = rec(id);
      if (cur) { cur.total = eng.size || cur.total; cur.resumable = !!(eng.ranged && eng.validator); if (prep.restarted && state) cur.restartedFromZero = true; save(cur); }
      const res = await eng.run();
      if (res && res.paused) { await eng.close(); return; }
      await eng.close();
      await finishEngine(id, 'completed');
    } catch (e) {
      await eng.close();
      if (L.userPaused || L.queued) return;
      await finishEngine(id, 'interrupted', e && e.message);
    }
  }

  async function finishEngine(id, state, error) {
    const r = rec(id); const L = live.get(id);
    if (!r) return;
    const partPath = r.path + '.jivpart';
    if (state === 'completed') {
      let dest = r.danger ? r.path + '.unconfirmed' : r.path;
      if (!r.danger && fs.existsSync(dest)) dest = uniquePath(path.dirname(r.path), path.basename(r.path));
      try { fs.renameSync(partPath, dest); } catch (e) { state = 'interrupted'; error = e.message; }
      if (state === 'completed' && r.danger) { r.state = 'dangerous'; }
      else if (state === 'completed') { if (dest !== r.path) { r.path = dest; r.filename = path.basename(dest); } r.state = 'completed'; }
    }
    if (state === 'interrupted') { r.state = 'interrupted'; r.error = String(error || '').slice(0, 200); r.resumableEngine = !!(r.engineState && r.engineState.ranged && fs.existsSync(partPath)); }
    reserved.delete(pathKey(r.path));
    r.end = Date.now(); r.paused = false; r.queued = false;
    if (L) live.delete(id);
    save(r);
    pumpEngines();
    pump();
  }

  function pumpEngines() {
    if (!withinSchedule()) return;
    for (const [id, L] of live) {
      if (activeRunningCount() >= maxConcurrent()) break;
      if (!L.queued || !L.engineRecord || L.engine) continue;
      L.queued = false;
      const r = rec(id); if (r) { r.state = 'progressing'; r.queued = false; r.paused = false; save(r); }
      runEngine(id, null);
    }
  }

  function enginePause(id) {
    const L = live.get(id); if (!isEngine(L)) return false;
    L.userPaused = true; L.queued = false;
    if (L.engine) L.engine.pause();
    const r = rec(id); if (r) { r.state = 'paused'; r.paused = true; r.queued = false; save(r); }
    pumpEngines(); pump();
    return true;
  }
  function engineResume(id) {
    const r = rec(id); if (!r) return false;
    let L = live.get(id);
    if (!L) { L = { samples: [], queued: false, userPaused: false, engineRecord: true }; live.set(id, L); }
    L.userPaused = false;
    if (!withinSchedule() || activeRunningCount() >= maxConcurrent()) {
      L.queued = true; r.state = 'queued'; r.paused = true; r.queued = true; save(r); return true;
    }
    L.queued = false;
    r.state = 'progressing'; r.paused = false; r.queued = false; save(r);
    // wait until the paused run has closed its file before reopening the partial file
    const prev = L.engine; L.engine = null;
    Promise.resolve(prev && prev.closed).catch(() => {}).then(() => { if (live.get(id) === L && !L.userPaused && !L.queued) runEngine(id, r.engineState || null); });
    return true;
  }
  function engineCancel(id) {
    const L = live.get(id); const r = rec(id);
    if (L && L.engine) { L.engine.cancel(); L.engine.close().catch(() => {}); }
    live.delete(id);
    if (r) {
      try { fs.unlinkSync(r.path + '.jivpart'); } catch { /* none */ }
      reserved.delete(pathKey(r.path));
      r.state = 'cancelled'; r.paused = false; r.queued = false; r.end = Date.now(); delete r.engineState; save(r);
    }
    pumpEngines(); pump();
    return true;
  }
  // ==========================================================================

  function attach(ses) {
    if (!incognito) setInterval(() => { if (live.size || batchQueue.pendingCount()) pump(); }, 15_000).unref();
    ses.on('will-download', (ev, item, wc) => {
      batchQueue.launched(1);
      if (engineEnabled() && /^https?:/i.test(item.getURL())) {
        // v0.14 Jiv download engine takes over http(s) downloads (segmented, resumable). Blob/data/file stay with Chromium.
        try { if (ev && typeof ev.preventDefault === 'function') ev.preventDefault(); } catch { /* */ }
        try { item.cancel(); } catch { /* */ }
        takeOver(item, wc).catch(() => {});
        return;
      }
      const id = 'd' + (seq++).toString(36);
      const name = net.safeFileName(item.getFilename());
      const src = item.getURL();
      const pageUrl = wc && !wc.isDestroyed() ? wc.getURL() : '';
      const danger = net.downloadDanger(name, { sourceVerdict: (verdict(src) || verdict(pageUrl) || {}).level });
      const root = getDir();
      let dir = root;
      if (!incognito && !danger && getSettings().downloads.categoryFolders) {
        const category = downloadCategory(name);
        if (category) dir = path.join(root, category);
      }
      try { fs.mkdirSync(dir, { recursive: true }); } catch { dir = root; }
      let finalPath = uniquePath(dir, name);
      if (getSettings().downloads.ask && dialog && !incognito) {
        const picked = dialog.showSaveDialogSync(win(), { defaultPath: finalPath });
        if (!picked) { item.cancel(); return; }
        finalPath = picked; dir = path.dirname(picked);
      }
      item.setSavePath(danger ? finalPath + '.unconfirmed' : finalPath);
      reserved.add(pathKey(finalPath));

      const overLimit = !withinSchedule() || activeRunningCount() >= maxConcurrent();
      const L = { item, samples: [], queued: overLimit, userPaused: false };
      live.set(id, L);
      const r = {
        id, url: src, pageUrl, filename: path.basename(finalPath), path: finalPath,
        mime: item.getMimeType(), state: overLimit ? 'queued' : 'progressing',
        received: 0, total: item.getTotalBytes(), start: Date.now(),
        danger: danger || '', paused: false, queued: overLimit,
      };
      save(r);
      onStarted && onStarted(enrich(r));
      if (overLimit) {
        try { item.pause(); } catch { /* ignore */ }
      }

      let last = 0;
      item.on('updated', (_ev, state) => {
        const cur = rec(id) || r;
        cur.received = item.getReceivedBytes();
        cur.total = item.getTotalBytes();
        const paused = item.isPaused();
        L.samples = stats.pushSample(L.samples, Date.now(), cur.received);
        if (L.queued) {
          cur.state = 'queued'; cur.paused = true; cur.queued = true;
        } else if (state === 'interrupted') {
          cur.state = 'interrupted'; cur.paused = false; cur.queued = false;
        } else if (paused || L.userPaused) {
          cur.state = 'paused'; cur.paused = true; cur.queued = false;
        } else {
          cur.state = 'progressing'; cur.paused = false; cur.queued = false;
        }
        const now = Date.now();
        if (now - last > 250 || cur.state !== 'progressing') { last = now; save(cur); }
      });
      item.once('done', (_ev, state) => {
        reserved.delete(pathKey(finalPath));
        live.delete(id);
        const cur = rec(id) || r;
        cur.received = item.getReceivedBytes(); cur.end = Date.now();
        cur.paused = false; cur.queued = false;
        if (state === 'completed') cur.state = cur.danger ? 'dangerous' : 'completed';
        else cur.state = state === 'cancelled' ? 'cancelled' : 'interrupted';
        if (cur.state !== 'completed' && cur.state !== 'dangerous') {
          try { fs.unlinkSync(item.getSavePath()); } catch { /* none */ }
        }
        save(cur);
        pump();
      });
    });
  }

  /** After restart: anything still "progressing/paused/queued" in history is no longer live. */
  function reconcile() {
    for (const d of data.listDownloads()) {
      if (!['progressing', 'paused', 'queued'].includes(d.state)) continue;
      if (live.has(d.id)) continue;
      if (d.engine && d.engineState && SEG.restoreState(d.engineState) && fs.existsSync(d.path + '.jivpart') && engineEnabled()) {
        // v0.14: a Jiv-engine download keeps its partial file; it comes back paused (or resumes if it was running)
        const wasRunning = d.state === 'progressing' || d.state === 'queued';
        d.state = wasRunning ? 'queued' : 'paused'; d.paused = true; d.queued = wasRunning; d.resumableEngine = true;
        delete d.end;
        live.set(d.id, { samples: [], queued: wasRunning, userPaused: !wasRunning, engineRecord: true });
        data.upsertDownload(d);
        continue;
      }
      d.state = 'interrupted';
      d.paused = false;
      d.queued = false;
      d.end = Date.now();
      data.upsertDownload(d);
    }
    onChange(null);
    setTimeout(() => pump(), 0).unref?.();
  }

  /** App exit: stop engine downloads and persist durable segment positions so the next start can resume. */
  function shutdownEngines() {
    for (const [id, L] of live) {
      if (!L.engineRecord) continue;
      if (L.engine) { try { L.engine.stopAll(); } catch { /* */ } }
      const r = rec(id);
      if (r && L.engine) { try { r.engineState = L.engine.state(); data.upsertDownload(r); } catch { /* */ } }
    }
  }

  const act = {
    shutdownEngines,
    list: () => data.listDownloads().map(enrich),
    pause(id) {
      const L = live.get(id);
      if (L && L.engineRecord) return enginePause(id);
      if (!L || !L.item) return false;
      L.userPaused = true; L.queued = false;
      try { L.item.pause(); } catch { /* ignore */ }
      const r = rec(id); if (r) { r.state = 'paused'; r.paused = true; r.queued = false; save(r); }
      pump();
      return true;
    },
    resume(id) {
      const rr = rec(id);
      if (rr && rr.engine) return engineResume(id);
      const L = live.get(id); if (!L || !L.item) return false;
      L.userPaused = false;
      if (!withinSchedule() || activeRunningCount() >= maxConcurrent()) {
        L.queued = true;
        const r = rec(id); if (r) { r.state = 'queued'; r.paused = true; r.queued = true; save(r); }
        return true;
      }
      L.queued = false;
      try { if (L.item.canResume()) L.item.resume(); else if (L.item.isPaused()) L.item.resume(); } catch { /* ignore */ }
      const r = rec(id); if (r) { r.state = 'progressing'; r.paused = false; r.queued = false; save(r); }
      return true;
    },
    cancel(id) {
      const L = live.get(id);
      const re = rec(id);
      if ((L && L.engineRecord) || (re && re.engine && ['paused', 'interrupted', 'queued'].includes(re.state))) return engineCancel(id);
      if (L && L.item) {
        try { L.item.cancel(); } catch { /* ignore */ }
        return true;
      }
      const r = rec(id); if (r && r.state === 'dangerous') return act.discard(id);
      return true;
    },
    keep(id) {
      const r = rec(id); if (!r || r.state !== 'dangerous') return false;
      // never overwrite a file that appeared at the final name while this one waited for Keep/Discard
      let dest = r.path;
      if (reserved.has(pathKey(dest)) || fs.existsSync(dest)) { dest = uniquePath(path.dirname(r.path), path.basename(r.path)); }
      try { fs.renameSync(r.path + '.unconfirmed', dest); } catch (e) { return { error: e.message }; }
      r.path = dest; r.filename = path.basename(dest);
      r.state = 'completed'; r.kept = true; save(r); return true;
    },
    discard(id) {
      const r = rec(id); if (!r) return false;
      try { fs.unlinkSync(r.path + '.unconfirmed'); } catch { /* none */ }
      r.state = 'cancelled'; r.discarded = true; save(r); return true;
    },
    open(id) {
      const r = rec(id);
      if (!r || r.state !== 'completed' || !fs.existsSync(r.path)) return false;
      shell.openPath(r.path); return true;
    },
    show(id) {
      const r = rec(id); if (!r) return false;
      if (fs.existsSync(r.path)) shell.showItemInFolder(r.path);
      else if (fs.existsSync(r.path + '.unconfirmed')) shell.showItemInFolder(r.path + '.unconfirmed');
      else shell.openPath(path.dirname(r.path));
      return true;
    },
    remove(id) {
      if (live.has(id)) return false;
      const d = rec(id); if (d && d.state === 'dangerous') act.discard(id); // do not leave an orphaned .unconfirmed file behind
      data.removeDownload(id); onChange(null); return true;
    },
    clear() {
      // "Clear completed" removes only completed rows; failed/cancelled/interrupted stay so Retry history is kept
      for (const d of [...data.listDownloads()]) {
        if (d.state !== 'completed' || live.has(d.id)) continue;
        data.removeDownload(d.id);
      }
      onChange(null); return true;
    },
    clearCompleted() { return act.clear(); },
    pauseAll() {
      for (const [id, L] of live) {
        if (L.userPaused || L.queued) continue;
        const r = rec(id); if (!r || r.state !== 'progressing') continue;
        act.pause(id);
      }
      return true;
    },
    resumeAll() {
      for (const [id] of live) {
        const r = rec(id);
        if (!r) continue;
        if (r.state === 'paused') act.resume(id);
      }
      pump();
      return true;
    },
    copyLink(id) {
      const r = rec(id); if (!r || !r.url) return false;
      try { clip.writeText(String(r.url)); return true; } catch { return false; }
    },
    retry(id, wc) {
      const r = rec(id);
      if (!r || !r.url || !wc || (wc.isDestroyed && wc.isDestroyed())) return false;
      if (!/^https?:/i.test(r.url)) return false; // blob: URLs die with their page; file: retries are not needed
      if (r.engine && r.engineState && r.resumableEngine !== false && fs.existsSync(r.path + '.jivpart')) return engineResume(id); // continue where it stopped
      try { wc.downloadURL(r.url); return true; } catch { return false; }
    },
    /** v0.14: per-download speed limit in KB/s (0 = unlimited). */
    setSpeedLimit(id, kbps) {
      const r = rec(id); if (!r) return false;
      const n = Math.max(0, Math.min(10_000_000, Math.round(Number(kbps) || 0)));
      r.speedLimitKBps = n;
      const L = live.get(id); if (L && L.limiter) L.limiter.setLimit(n * 1024);
      save(r); return true;
    },
    /** v0.14: mirror links for the same file; tried in turn when a source fails. */
    setMirrors(id, mirrors) {
      const r = rec(id); if (!r) return false;
      const list = (Array.isArray(mirrors) ? mirrors : String(mirrors || '').split(/\s+/)).map((u) => String(u).trim()).filter((u) => /^https?:\/\//i.test(u) && u !== r.url);
      r.mirrors = [...new Set(list)].slice(0, 10);
      const L = live.get(id); if (L && L.engine) L.engine.urls = [r.url, ...r.mirrors];
      save(r); return r.mirrors;
    },
    addBatch(pattern, wc) {
      if (!wc || wc.isDestroyed()) throw new Error('Open Downloads to start a batch.');
      const urls = batchUrls(pattern);
      batchQueue.enqueue(urls.map((url) => ({ url, wc })));
      launchBatch();
      const started = urls.length - batchQueue.pendingCount();
      return { started, queued: batchQueue.pendingCount(), total: urls.length };
    },
    async checksum(id, expected) {
      const r = rec(id);
      if (!r || r.state !== 'completed') throw new Error('Choose a completed download to verify.');
      if (verifying) throw new Error('Wait for the current checksum to finish.');
      verifying = true;
      try { return await fileSha256(r.path, expected, { root: getDir() }); }
      finally { verifying = false; }
    },
    active: () => activeRunningCount(),
    liveCount: () => live.size,
    reconcile,
    pump,
    /** v0.14: Settings → Downloads speed limit changed: apply it to running engine downloads now. */
    refreshGlobalLimit: () => { try { refreshGlobalLimit(); } catch { /* */ } },
    onSuspend() {
      for (const [id] of live) {
        const r = rec(id);
        if (!r || r.state !== 'progressing') continue;
        r.suspendedAt = Date.now();
        save(r);
      }
    },
    onResume() {
      for (const [id, L] of [...live.entries()]) {
        const r = rec(id); if (!r || !L.item) continue;
        let state = null;
        try { state = typeof L.item.getState === 'function' ? L.item.getState() : null; } catch { state = null; }
        if (state === 'interrupted' || r.state === 'interrupted') {
          let ok = false;
          try { ok = !!(L.item.canResume && L.item.canResume()); } catch { ok = false; }
          if (ok && !L.userPaused && (!withinSchedule() || activeRunningCount() >= maxConcurrent())) {
            L.queued = true; r.state = 'queued'; r.paused = true; r.queued = true; delete r.suspendedAt; save(r); continue;
          }
          if (ok && !L.userPaused) {
            try {
              L.queued = false;
              L.item.resume();
              r.state = 'progressing'; r.paused = false; r.queued = false;
              delete r.suspendedAt;
              save(r);
              continue;
            } catch { /* fall through */ }
          }
          live.delete(id);
          r.state = 'interrupted'; r.paused = false; r.queued = false;
          r.end = Date.now();
          delete r.suspendedAt;
          save(r);
        } else if (r.suspendedAt) {
          delete r.suspendedAt; save(r);
        }
      }
      pump();
    },
  };
  return { attach, ...act };
}

module.exports = { createDownloads };
