'use strict';
/**
 * US visa slot watcher. Watches ONE tab: the user's own logged-in scheduling page.
 *  - passive (default when started): re-reads the DOM of the page the user loaded (no network requests) and
 *    parses every page the user navigates to.
 *  - auto reload is restricted to the local smoke-test fixture; production is passive only.
 * Stops immediately on a captcha / login page / warning / error. Never confirms a booking, never solves captchas,
 * never calls internal APIs, never uses other accounts or proxies.
 */
const { Notification } = require('electron');
const slots = require('../shared/slots');
const bridge = require('./bridge');

function createSlotMonitor(ctx) {
  // ctx: {store, win(), getTab(id), activeTab(), activateTab(id), send, SMOKE}
  const passiveMs = ctx.SMOKE ? 400 : 15000;
  let st = { running: false };
  const timers = new Set();
  const later = (fn, delay) => { const t = setTimeout(() => { timers.delete(t); fn(); }, delay); timers.add(t); };
  let listeners = [];
  let refreshPromise = null;
  const clear = () => { timers.forEach(clearTimeout); timers.clear(); };
  const cfg = () => slots.sanitize(ctx.store.getSettings().slots || {}, { testMode: !!ctx.SMOKE });
  const pub = () => { const s = status(); ctx.send('slots:status', s); return s; };
  const log = (msg) => { st.log = [{ t: Date.now(), msg }, ...(st.log || [])].slice(0, 30); };

  function status() {
    const c=cfg(); const settings=ctx.store.getSettings();
    const h=slots.cleanHistory(settings.slotsHistory || []);
    const s={ ...st,config:c,insights:slots.slotInsights(c,h,Date.now(),settings.slotsWaitSnapshot) }; delete s.wc; delete s.generation; delete s.pendingLoad;
    if(settings.slotsHistory && JSON.stringify(h)!==JSON.stringify(settings.slotsHistory)) { settings.slotsHistory=h; ctx.store.saveSettings(settings); }
    return s;
  }
  function clearHistory() { const settings=ctx.store.getSettings(); settings.slotsHistory=[]; ctx.store.saveSettings(settings); return pub(); }
  async function refreshWaitTimes() {
    if(refreshPromise) return refreshPromise;
    refreshPromise=(async()=>{
      try {
        const res=await fetch(slots.WAIT_SOURCE,{ redirect:'error', signal:AbortSignal.timeout(12000), headers:{Accept:'text/html'} });
        if(!res.ok) throw new Error('Official public page returned HTTP '+res.status);
        if(Number(res.headers.get('content-length'))>3000000) throw new Error('Official response is too large.');
        const snapshot=slots.parseOfficialWaitHtml(await res.text());
        const settings=ctx.store.getSettings();
        const previous=slots.cleanWaitSnapshot(settings.slotsWaitSnapshot);
        if(previous && snapshot.asOf<previous.asOf) throw new Error('The fetched publication is older than the saved snapshot.');
        settings.slotsWaitSnapshot=snapshot; ctx.store.saveSettings(settings);
        return {ok:true,status:pub()};
      } catch(e) { return {ok:false,error:'Unable to refresh published estimates. Existing snapshot retained. '+String(e.message||e).slice(0,180),status:status()}; }
      finally { refreshPromise=null; }
    })();
    return refreshPromise;
  }

  function stop(reason, kind = 'stopped') {
    clear();
    if (st.wc && !st.wc.isDestroyed()) for (const [event, fn] of listeners) st.wc.removeListener(event, fn);
    listeners = [];
    if (st.running) { st.running = false; st.stoppedReason = reason || 'Stopped by you.'; st.stopKind = kind; log(st.stoppedReason); }
    return pub();
  }

  function start({ tabId, mode } = {}) {
    if (mode === 'auto' && !ctx.SMOKE) return { ok: false, error: 'Automatic site reload is disabled. Open and refresh the calendar yourself; Jiv can read the displayed dates.' };
    const c = cfg();
    if (mode === 'auto' && c.mode !== 'auto') return { ok: false, error: 'Automatic reloading is off. Read the warning in the slot finder and tick the acknowledgement first.' };
    const tab = tabId ? ctx.getTab(tabId) : ctx.activeTab();
    if (!tab) return { ok: false, error: 'Open your scheduling page (usvisascheduling.com) in a tab and log in yourself first.' };
    const wc = tab.view?.webContents;
    if (!wc || wc.isDestroyed()) return { ok: false, error: 'The visa tab is closed or sleeping. Open it before starting.' };
    const host = slots.schedulingHost(wc.getURL());
    if (!host && !ctx.SMOKE) return { ok: false, error: 'Select an open official HTTPS visa scheduling tab and sign in yourself.' };
    if (ctx.isPaused && ctx.isPaused(tab.id)) return { ok: false, error: 'Unlock Jiv or complete the verification yourself before starting.' };
    if (st.running) stop('Restarted.');
    const m = ctx.SMOKE && mode === 'auto' ? 'auto' : 'passive';
    st = { running: true, mode: m, tabId: tab.id, host: host || 'local fixture', generation: 0, stage: 'starting', startedAt: Date.now(), checks: 0, failures: 0, reloads: 0, matches: [], lastResult: 'starting', log: [], wc, budget: slots.budget(ctx.store.getSettings().slotsBudget) };
    log(`Watching ${host} (${m === 'auto' ? `auto reload about every ${c.intervalMin} min` : 'passive: no reloads'}).`);
    const run = st;
    const on = (event, fn) => { listeners.push([event, fn]); wc.on(event, fn); };
    const live = () => st === run && run.running;
    const reset = (url) => {
      if (!live()) return;
      if (!ctx.SMOKE && !slots.schedulingHost(url)) return stop('The watched tab left the official scheduling site.', 'left_site');
      run.generation++; run.stage = 'loading'; run.lastResult = 'loading'; run.calendars = []; run.noSlots = false; pub();
    };
    const loaded = () => { if (live()) later(() => { if (live()) check('load'); }, 300); };
    on('did-start-navigation', (d, url, _samePage, isMainFrame) => {
      // Current Electron uses a details object; tolerate the older positional signature.
      if (d?.isMainFrame ?? isMainFrame) reset(d?.url || url);
    });
    on('did-finish-load', loaded);
    on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) { reset(url); loaded(); } });
    on('destroyed', () => { if (live()) stop('The watched tab was closed or suspended.', 'tab_closed'); });
    on('render-process-gone', () => { if (live()) stop('The visa tab crashed. Reopen it yourself.', 'tab_closed'); });
    check('start');
    passiveLoop();
    if (m === 'auto') scheduleReload(c);
    return { ok: true, status: pub() };
  }

  function passiveLoop() { if (!st.running) return; const run = st; later(async () => { if (st !== run || !run.running) return; await check('dom'); if (st === run) passiveLoop(); }, passiveMs); }

  function scheduleReload(c) {
    if (!st.running || st.mode !== 'auto') return;
    const delay = slots.nextDelayMs(c, st.failures);
    st.nextReloadAt = Date.now() + delay; pub();
    const run = st;
    later(() => {
      if (st !== run || !st.running) return;
      if (ctx.isPaused && ctx.isPaused(st.tabId)) return stop('Stopped: the profile is locked or the page shows a verification check.', 'paused');
      const c2 = cfg();
      if (slots.inQuietHours(c2)) { log('Quiet hours: skipped a reload.'); return scheduleReload(c2); }
      const s = ctx.store.getSettings(); const b = slots.budget(s.slotsBudget);
      if (b.count >= c2.maxChecksPerDay) return stop(`Daily limit of ${c2.maxChecksPerDay} automatic reloads reached. Resume tomorrow or check manually.`, 'limit');
      b.count++; s.slotsBudget = b; ctx.store.saveSettings(s); st.budget = b;
      if (!st.wc || st.wc.isDestroyed()) return stop('The watched tab was closed.');
      st.reloads++; log('Reloaded the page.');
      st.wc.reload();
      scheduleReload(c2);
    }, delay);
  }

  async function check(why) {
    if (!st.running) return;
    if (st.busy) { if (why === 'load') st.pendingLoad = true; return; }
    if (ctx.isPaused && ctx.isPaused(st.tabId)) return stop('Stopped: the profile is locked or the page shows a verification check.', 'paused');
    if (!st.wc || st.wc.isDestroyed()) return stop('The watched tab was closed.');
    if (st.wc.isLoading()) return;
    const run = st;
    const watchedUrl = run.wc.getURL();
    const generation = run.generation;
    if (!ctx.SMOKE && !slots.schedulingHost(watchedUrl)) return stop('The watched tab left the official scheduling site.', 'left_site');
    const current = () => st === run && run.running && run.generation === generation && !run.wc.isDestroyed() && !run.wc.isLoading() && run.wc.getURL() === watchedUrl && !(ctx.isPaused && ctx.isPaused(run.tabId));
    run.busy = true;
    try {
      // Inspect only the browser's already-observed response; never make an additional portal request.
      const httpStatus = ctx.responseStatus ? ctx.responseStatus(run.wc) : 0;
      const headerState = slots.classify({ httpStatus });
      const p = headerState.state === 'ok' ? { ...await bridge.probe(run.wc, { sameOriginOnly: true }), httpStatus } : { httpStatus, readable: false };
      if (!current()) return;
      const cls = slots.classify(p); const verdict = cls.state;
      st.checks++; st.lastCheck = Date.now(); st.lastResult = verdict; st.stage = slots.journeyStage(p);
      if (verdict === 'challenge') { attention(`${cls.reason} Jiv stopped watching and will not solve or bypass it. Do not restart for a while.`); return stop(`Stopped: ${cls.reason}`, 'challenge'); }
      if (verdict === 'logged_out') { attention('You are logged out of the scheduling site. Jiv stopped watching. Log in yourself, then start again.'); return stop('Stopped: login page.', 'logged_out'); }
      if (verdict === 'error') { st.failures++; log(`Page error (${st.failures}).`); if (st.failures >= 3) { attention('The scheduling site keeps returning errors. Jiv stopped watching.'); return stop('Stopped: repeated errors.', 'error'); } return pub(); }
      if (p?.readable === false) { st.lastResult = 'unreadable'; return pub(); }
      st.failures = 0;
      const scan = await bridge.slotScan(run.wc);
      if (!current()) return;
      // No dates or history from a missing, partial or contradictory read.
      if (!scan || scan.readable === false || !Array.isArray(scan.calendars)) {
        run.lastResult = run.stage = 'unreadable'; run.calendars = []; run.noSlots = false;
        if (why !== 'dom') log('Calendar could not be read; availability is unknown.');
        return pub();
      }
      const c = cfg();
      const today = ctx.SMOKE ? undefined : slots.indiaDate();
      const matches = slots.findMatches(scan.calendars, c, { today });
      // Store only normalized dates/cities/types, never full page contents, URLs or credentials.
      // Record visible dates independently of date preferences so historic sightings can be re-filtered.
      const observed = slots.findMatches(scan.calendars, { ...c, from:'', to:'', wantOfc:true, wantInterview:true, posts:slots.POSTS.map((p)=>p.id), planning:{} }, { today });
      if (observed.length && !ctx.SMOKE) {
        const settings = ctx.store.getSettings();
        const next = slots.recordHistory(settings.slotsHistory, observed, c.planning.visa);
        if (JSON.stringify(next) !== JSON.stringify(settings.slotsHistory)) { settings.slotsHistory = next; ctx.store.saveSettings(settings); }
      }
      st.calendars = scan.calendars.map((x) => ({ kind: ['ofc', 'interview'].includes(x.kind) ? x.kind : 'unknown', location: slots.postFor(x.location), count: (x.dates || []).length, first: (x.dates || [])[0]?.date || null }));
      st.noSlots = scan.noSlots;
      st.lastResult = slots.calendarState(scan, matches);
      st.stage = slots.journeyStage(p, scan);
      if (matches.length) return await found(matches);
      if (why !== 'dom') log({ unreadable: 'Calendar could not be read.', unverified: 'Date shown but location or appointment type could not be verified.', no_slots: 'Page says no appointments available.', no_calendar: 'No readable calendar on this page yet.', no_match: 'No visible dates match your preferences.' }[st.lastResult] || 'Checked calendar.');
      pub();
    } catch { if (current()) { st.lastResult = 'unreadable'; run.stage = 'unreadable'; log('Could not read the visible calendar. Try again from the portal.'); pub(); } } finally { run.busy = false; if (st === run && run.running && run.pendingLoad) { run.pendingLoad = false; later(() => { if (st === run && run.running) check('load'); }, 0); } }
  }

  function attention(msg) {
    ctx.send('slots:attention', { message: msg });
    try { if (Notification.isSupported()) new Notification({ title: 'Jiv Browser – slot watcher stopped', body: msg }).show(); } catch { /* ignore */ }
    const w = ctx.win(); if (w) w.flashFrame(true);
  }

  async function found(matches) {
    const c = cfg(); const m = matches[0]; const run = st;
    st.matches = matches.slice(0, 10).map(({ kind, post, date }) => ({ kind, post, date }));
    stop(`Found: ${m.kind} ${m.date} at ${m.post}.`, 'found');
    let pre = null;
    if (ctx.SMOKE && c.preselect && m.ref && st.wc && !st.wc.isDestroyed()) { try { pre = await bridge.slotSelect(st.wc, m.ref); } catch (e) { pre = { ok: false, error: e.message }; } }
    if (st !== run) return;
    st.preselected = pre;
    const w = ctx.win();
    if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); w.flashFrame(true); w.setAlwaysOnTop(true); setTimeout(() => { if (!w.isDestroyed()) w.setAlwaysOnTop(false); }, 1500); }
    ctx.activateTab(st.tabId);
    if (c.desktop) { try { if (Notification.isSupported()) new Notification({ title: 'US visa slot found', body: slots.notifyText(m) }).show(); } catch { /* ignore */ } }
    ctx.send('slots:found', { matches: st.matches, preselected: pre, sound: c.sound, note: m.kind === 'interview' ? slots.pairingNote(m.date) : '' });
    const result = await notifyRemote(c, m);
    if (st === run) { st.webhook = result; pub(); }
  }

  async function notifyRemote(c, m) {
    const text = slots.notifyText(m);
    try {
      if (c.webhook.kind === 'webhook') {
        const r = await fetch(c.webhook.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(10000) });
        return { ok: r.ok, kind: 'webhook', status: r.status };
      }
      if (c.webhook.kind === 'telegram') {
        const token = ctx.store.getKey('telegram-bot');
        if (!token || !c.webhook.chatId) return { ok: false, kind: 'telegram', error: 'Telegram bot token or chat id missing' };
        const r = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: c.webhook.chatId, text }), signal: AbortSignal.timeout(10000) });
        return { ok: r.ok, kind: 'telegram', status: r.status };
      }
    } catch (e) { return { ok: false, kind: c.webhook.kind, error: e.message }; }
    return null;
  }

  async function readNow() {
    if (!st.running) return { ok: false, error: 'Start watching your visa tab first.', status: status() };
    if (st.busy || st.wc.isLoading()) return { ok: false, error: 'The page is loading or a read is already in progress. Try again shortly.', status: status() };
    await check('manual');
    return { ok: true, status: status() };
  }
  return { start, stop, status, check, readNow, watching: (id) => st.running && st.tabId === id, refreshWaitTimes, clearHistory };
}

module.exports = { createSlotMonitor };
