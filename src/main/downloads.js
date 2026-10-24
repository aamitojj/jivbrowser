'use strict';
/**
 * Downloads (Chrome-style): progress, pause/resume/cancel, open / show in folder, and
 * dangerous-file handling: risky types (exe, msi, js, …) or files from look-alike sites are
 * saved under a ".unconfirmed" name and stay unusable until the user picks Keep or Discard.
 * Only user actions in the UI / jiv://downloads can open files; the AI agent has no access.
 */
const fs = require('fs');
const path = require('path');
const { shell } = require('electron');
const net = require('../shared/netutil');

function createDownloads({ data, getSettings, getDir, verdict, onChange, onStarted, incognito, dialog, win }) {
  const live = new Map(); // id -> DownloadItem
  let seq = Date.now();

  const uniquePath = (dir, name) => {
    const ext = path.extname(name); const base = name.slice(0, name.length - ext.length);
    let p = path.join(dir, name); let i = 1;
    while (fs.existsSync(p) || fs.existsSync(p + '.unconfirmed')) p = path.join(dir, `${base} (${i++})${ext}`);
    return p;
  };
  const rec = (id) => data.listDownloads().find((d) => d.id === id);
  const save = (r) => { data.upsertDownload(r); onChange(r); };

  function attach(ses) {
    ses.on('will-download', (_e, item, wc) => {
      const id = 'd' + (seq++).toString(36);
      const name = net.safeFileName(item.getFilename());
      const src = item.getURL();
      const pageUrl = wc && !wc.isDestroyed() ? wc.getURL() : '';
      const danger = net.downloadDanger(name, { sourceVerdict: (verdict(src) || verdict(pageUrl) || {}).level });
      let dir = getDir();
      try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
      let finalPath = uniquePath(dir, name);
      if (getSettings().downloads.ask && dialog && !incognito) {
        const picked = dialog.showSaveDialogSync(win(), { defaultPath: finalPath });
        if (!picked) { item.cancel(); return; }
        finalPath = picked; dir = path.dirname(picked);
      }
      item.setSavePath(danger ? finalPath + '.unconfirmed' : finalPath);
      live.set(id, item);
      const r = { id, url: src, pageUrl, filename: path.basename(finalPath), path: finalPath, mime: item.getMimeType(), state: 'progressing', received: 0, total: item.getTotalBytes(), start: Date.now(), danger: danger || '', paused: false };
      save(r);
      onStarted && onStarted(r);
      let last = 0;
      item.on('updated', (_ev, state) => {
        r.received = item.getReceivedBytes(); r.total = item.getTotalBytes(); r.paused = item.isPaused();
        r.state = state === 'interrupted' ? 'interrupted' : (r.paused ? 'paused' : 'progressing');
        const now = Date.now(); if (now - last > 250 || r.state !== 'progressing') { last = now; save(r); }
      });
      item.once('done', (_ev, state) => {
        live.delete(id);
        r.received = item.getReceivedBytes(); r.end = Date.now(); r.paused = false;
        if (state === 'completed') r.state = r.danger ? 'dangerous' : 'completed';
        else r.state = state === 'cancelled' ? 'cancelled' : 'interrupted';
        if (r.state !== 'completed' && r.state !== 'dangerous') { try { fs.unlinkSync(item.getSavePath()); } catch { /* none */ } }
        save(r);
      });
    });
  }

  const act = {
    list: () => data.listDownloads(),
    pause(id) { const it = live.get(id); if (it) it.pause(); return true; },
    resume(id) { const it = live.get(id); if (it && it.canResume()) it.resume(); return true; },
    cancel(id) { const it = live.get(id); if (it) it.cancel(); else { const r = rec(id); if (r && r.state === 'dangerous') act.discard(id); } return true; },
    /** User chose "Keep" for a flagged file: rename it to the real name. */
    keep(id) {
      const r = rec(id); if (!r || r.state !== 'dangerous') return false;
      try { fs.renameSync(r.path + '.unconfirmed', r.path); } catch (e) { return { error: e.message }; }
      r.state = 'completed'; r.kept = true; save(r); return true;
    },
    discard(id) {
      const r = rec(id); if (!r) return false;
      try { fs.unlinkSync(r.path + '.unconfirmed'); } catch { /* none */ }
      r.state = 'cancelled'; r.discarded = true; save(r); return true;
    },
    open(id) { const r = rec(id); if (!r || r.state !== 'completed' || !fs.existsSync(r.path)) return false; shell.openPath(r.path); return true; },
    show(id) { const r = rec(id); if (!r) return false; if (fs.existsSync(r.path)) shell.showItemInFolder(r.path); else shell.openPath(path.dirname(r.path)); return true; },
    remove(id) { if (live.has(id)) return false; data.removeDownload(id); onChange(null); return true; },
    clear() { data.clearDownloads(); onChange(null); return true; },
    retry(id, wc) { const r = rec(id); if (r && wc) wc.downloadURL(r.url); return true; },
    active: () => live.size,
  };
  return { attach, ...act };
}

module.exports = { createDownloads };
