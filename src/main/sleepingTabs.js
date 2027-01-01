'use strict';
/**
 * Sleeping tabs (v0.14.0), main-process side. A sleeping tab's WebContentsView is closed (its renderer process is freed)
 * after saving the navigation history, title, mute state and scroll position. Activating the tab re-creates the view,
 * restores the history and puts the scroll position back.
 *
 * Page state comes from the tab preload (sleep:state / sleep:capture): unsaved form input, playing <video>/<audio>,
 * a beforeunload handler. The policy (what may sleep, idle time, memory pressure) is in shared/sleepingTabs.js.
 */
const P = require('../shared/sleepingTabs');

function createSleepingTabs({ tabs, ordered, activeTabId, busyTab = () => false, getConfig, wcOf, snapshotTab, createTab, ipcMain, isTabSender, app, pushTabs, intervalMs = 60000, now = () => Date.now() }) {
  const captureWaiters = new Map();
  let token = 0;
  let lastPressure = { level: 'normal', freeRatio: 1, browserMB: 0 };

  ipcMain.on('sleep:state', (e, s) => {
    if (!isTabSender(e) || !s || typeof s !== 'object') return;
    const t = [...tabs.values()].find((x) => wcOf(x) === e.sender);
    if (!t) return;
    if (typeof s.dirtyForm === 'boolean') t.dirtyForm = s.dirtyForm;
    if (typeof s.mediaPlaying === 'boolean') t.mediaPlaying = s.mediaPlaying;
  });
  ipcMain.on('sleep:captured', (e, m) => {
    if (!isTabSender(e) || !m) return;
    const w = captureWaiters.get(m.token);
    if (w && w.wc === e.sender) { captureWaiters.delete(m.token); w.resolve(m); }
  });

  function capture(wc) {
    return new Promise((resolve) => {
      const tk = ++token;
      const timer = setTimeout(() => { captureWaiters.delete(tk); resolve(null); }, 800);
      captureWaiters.set(tk, { wc, resolve: (m) => { clearTimeout(timer); resolve(m); } });
      try { wc.send('sleep:capture', tk); } catch { clearTimeout(timer); captureWaiters.delete(tk); resolve(null); }
    });
  }

  function pressure() {
    let sys = null; let metrics = null;
    try { sys = process.getSystemMemoryInfo(); } catch { sys = null; }
    try { metrics = app && app.getAppMetrics ? app.getAppMetrics() : null; } catch { metrics = null; }
    lastPressure = P.memoryPressure(sys, metrics);
    return lastPressure;
  }

  function describe(t) {
    const wc = wcOf(t);
    let url = ''; let loading = false; let crashed = !!t.crashed; let devTools = false; let audible = !!t.audible;
    if (wc) {
      try { url = wc.getURL(); } catch { url = ''; }
      try { loading = wc.isLoading(); } catch { loading = false; }
      try { devTools = wc.isDevToolsOpened(); } catch { devTools = false; }
      try { audible = audible || wc.isCurrentlyAudible(); } catch { /* */ }
    } else if (t.sleepSnap) url = t.sleepSnap.url || '';
    return {
      id: t.id, url, active: t.id === activeTabId(), pinned: !!t.pinned, neverSleep: !!t.neverSleep || busyTab(t.id), sleeping: !wc,
      audible, mediaPlaying: !!t.mediaPlaying, dirtyForm: !!t.dirtyForm, beforeUnload: !!t.beforeUnload,
      loading, crashed, devTools, lastActive: t.lastActive || t.created, created: t.created,
    };
  }

  async function sleep(t) {
    const wc = wcOf(t);
    if (!wc) return false;
    const cfg = getConfig();
    if (P.blockReason(describe(t), cfg)) return false;
    const cap = await capture(wc);
    if (wcOf(t) !== wc) return false; // closed meanwhile
    if (cap) { t.dirtyForm = !!cap.dirtyForm; t.mediaPlaying = !!cap.mediaPlaying; t.beforeUnload = !!cap.beforeUnload; }
    // re-check with fresh page state and current active tab
    if (P.blockReason(describe(t), cfg)) return false;
    if (t.id === activeTabId()) return false;
    const snap = snapshotTab(t);
    if (!snap) return false;
    t.sleepSnap = { ...snap, scroll: cap ? { x: Number(cap.x) || 0, y: Number(cap.y) || 0 } : null };
    t.sleeping = true; t.sleptAt = now();
    try { t.view.setVisible(false); } catch { /* */ }
    try { wc.close(); } catch { /* */ }
    t.view = null;
    pushTabs();
    return true;
  }

  function wake(t) {
    if (!t || t.view) return false;
    const snap = t.sleepSnap;
    t.sleeping = false;
    createTab(null, { reuseTab: t, restore: snap && snap.entries && snap.entries.length ? snap : undefined, background: true, muted: !!(snap && snap.muted) });
    const wc = wcOf(t);
    if (wc && snap && snap.scroll && (snap.scroll.x || snap.scroll.y)) {
      const send = () => { try { if (!wc.isDestroyed()) wc.send('sleep:restoreScroll', snap.scroll); } catch { /* */ } };
      wc.once('did-finish-load', send);
      wc.once('did-stop-loading', send);
    }
    t.sleepSnap = null;
    t.lastActive = now();
    pushTabs();
    return true;
  }

  async function tick() {
    const cfg = getConfig();
    if (!cfg.enabled) return [];
    const pr = pressure();
    const list = ordered().map((t) => ({ t, d: describe(t) }));
    const chosen = P.pickToSleep(list.map((x) => x.d), cfg, pr, now());
    const slept = [];
    for (const d of chosen) {
      const t = tabs.get(d.id);
      if (t && await sleep(t)) slept.push(d.id);
    }
    return slept;
  }

  let timer = null;
  function start() { if (!timer) { timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); timer.unref?.(); } }
  function stop() { clearInterval(timer); timer = null; }

  function status() {
    const all = ordered();
    return {
      config: getConfig(),
      sleeping: all.filter((t) => !t.view).length,
      total: all.length,
      pressure: pressure(),
      idleLimitMinutes: Math.round(P.idleLimitMs(getConfig(), lastPressure) / 60000),
    };
  }

  return { sleep, wake, tick, start, stop, status, describe, pressure };
}

module.exports = { createSleepingTabs };
