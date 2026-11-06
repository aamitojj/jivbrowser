'use strict';
/**
 * v0.7.6 — Download manager polish, keyboard/keypad catalogue, mouse gestures,
 * keep-awake / tray power policy. Pure unit tests (no Electron GUI).
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stats = require('../../src/shared/downloadStats');
const gestures = require('../../src/shared/gestures');
const shortcuts = require('../../src/shared/shortcuts');
const powerPol = require('../../src/shared/downloadPowerPolicy');
const chromiumFeatures = require('../../src/shared/chromiumFeatures');
const BS = require('../../src/shared/browserSettings');
const { createDownloadPower } = require('../../src/main/downloadPower');
const { createDownloads } = require('../../src/main/downloads');
const { BrowserData } = require('../../src/main/browserData');
const { Store } = require('../../src/main/store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-dl-'));

// ---------------- downloadStats ----------------
test('downloadStats: speed, stall, ETA, filters, search, concurrent clamp', () => {
  assert.strictEqual(stats.clampConcurrent(0), 1);
  assert.strictEqual(stats.clampConcurrent(99), 10);
  assert.strictEqual(stats.clampConcurrent('x'), 3);

  let s = [];
  s = stats.pushSample(s, 1000, 0);
  s = stats.pushSample(s, 2000, 100000);
  assert.ok(Math.abs(stats.speedFromSamples(s, 2000) - 100000) < 1);
  assert.match(stats.fmtSpeed(1500), /KB\/s/);
  assert.strictEqual(stats.fmtSpeed(0), 'Stalled');
  assert.strictEqual(stats.fmtSpeed(null), '');

  // stall: no progress across window
  s = stats.pushSample([], 1000, 50);
  s = stats.pushSample(s, 3000, 50);
  assert.strictEqual(stats.speedFromSamples(s, 3000), 0);

  assert.strictEqual(stats.etaSec(1000, 100), 10);
  assert.strictEqual(stats.etaSec(1000, 0), null);
  assert.match(stats.fmtEta(90), /min/);

  const items = [
    { state: 'progressing', filename: 'a.zip', url: 'https://a.example/a.zip' },
    { state: 'completed', filename: 'b.pdf', url: 'https://b.example/b.pdf' },
    { state: 'interrupted', filename: 'c.bin', url: 'https://c.example/c.bin' },
    { state: 'dangerous', filename: 'd.exe', url: 'https://d.example/d.exe' },
    { state: 'queued', filename: 'e.dat', url: 'https://e.example/e.dat' },
  ];
  assert.strictEqual(stats.filterByStatus(items, 'active').length, 2);
  assert.strictEqual(stats.filterByStatus(items, 'completed').length, 2);
  assert.strictEqual(stats.filterByStatus(items, 'failed').length, 1);
  assert.ok(stats.matchQuery(items[0], 'a.zip'));
  assert.ok(!stats.matchQuery(items[0], 'zzz'));

  const enriched = stats.withStats({ state: 'queued', received: 0, total: 10 }, []);
  assert.strictEqual(enriched.speedLabel, 'Waiting in queue');
});

// ---------------- shortcuts ----------------
test('shortcuts: catalogue searchable; normalizeAccel; conflicts; no remapping yet', () => {
  const all = shortcuts.list();
  assert.ok(all.length >= 20);
  assert.ok(all.some((r) => /numpad|Zoom/i.test(r.action + r.keys)));
  assert.ok(shortcuts.list({ q: 'download' }).some((r) => /Downloads/i.test(r.action)));
  assert.strictEqual(shortcuts.normalizeAccel('ctrl+j'), 'Ctrl+J');
  assert.strictEqual(shortcuts.normalizeAccel('j'), null, 'plain letter refused');
  assert.strictEqual(shortcuts.normalizeAccel('Ctrl+Shift+Y'), 'Ctrl+Shift+Y');
  const conflicts = shortcuts.findConflicts({ a: 'Ctrl+J', b: 'ctrl+j', c: 'Ctrl+T' });
  assert.strictEqual(conflicts.length, 1);
  assert.deepStrictEqual(shortcuts.sanitizeCustom({ anything: 'Ctrl+X' }), {});
});

// ---------------- gestures ----------------
test('gestures: threshold, directions, two-stroke, allowlist, protected pages', () => {
  assert.strictEqual(gestures.recognize([{ x: 0, y: 0 }, { x: 5, y: 0 }], { thresholdPx: 40 }), null);
  assert.strictEqual(gestures.recognize([{ x: 100, y: 100 }, { x: 20, y: 100 }], { thresholdPx: 40 }).action, 'back');
  assert.strictEqual(gestures.recognize([{ x: 0, y: 0 }, { x: 80, y: 0 }], { thresholdPx: 40 }).action, 'forward');
  assert.strictEqual(gestures.recognize([{ x: 0, y: 100 }, { x: 0, y: 20 }], { thresholdPx: 40 }).action, 'scrollTop');
  assert.strictEqual(gestures.recognize([{ x: 0, y: 0 }, { x: 0, y: 80 }], { thresholdPx: 40 }).action, 'scrollBottom');

  // down then right → closeTab
  const pts = [{ x: 0, y: 0 }, { x: 0, y: 60 }, { x: 60, y: 60 }];
  assert.strictEqual(gestures.recognize(pts, { thresholdPx: 40 }).action, 'closeTab');
  // up then down → reload
  assert.strictEqual(gestures.recognize([{ x: 0, y: 80 }, { x: 0, y: 20 }, { x: 0, y: 90 }], { thresholdPx: 40 }).action, 'reload');

  assert.strictEqual(gestures.validateAction('back'), 'back');
  assert.strictEqual(gestures.validateAction('submit'), null);
  assert.strictEqual(gestures.validateAction('confirmOrder'), null);

  assert.strictEqual(gestures.pageAllowsGestures('https://example.com/', { enabled: false }), false);
  assert.strictEqual(gestures.pageAllowsGestures('jiv://settings', { enabled: true }), false);
  assert.strictEqual(gestures.pageAllowsGestures('https://ceac.state.gov/x', { enabled: true, isProtectedVisaHost: () => true }), false);
  assert.strictEqual(gestures.pageAllowsGestures('https://accounts.google.com/', { enabled: true, isNoActHost: () => true }), false);
  assert.strictEqual(gestures.pageAllowsGestures('https://shop.example/checkout/pay', { enabled: true }), false);
  assert.strictEqual(gestures.pageAllowsGestures('https://example.com/', { enabled: true }), true);

  const cfg = gestures.sanitizeConfig({ enabled: true, thresholdPx: 999 }, gestures.defaults());
  assert.strictEqual(cfg.thresholdPx, 120);
});

// ---------------- downloadPowerPolicy ----------------
test('downloadPowerPolicy: blocker only for transferring + AC/battery rules; close vs quit', () => {
  assert.strictEqual(powerPol.shouldBlockSleep({ enabled: false, onBattery: false, allowOnBattery: false, activeTransferring: true }), false);
  assert.strictEqual(powerPol.shouldBlockSleep({ enabled: true, onBattery: false, allowOnBattery: false, activeTransferring: true }), true);
  assert.strictEqual(powerPol.shouldBlockSleep({ enabled: true, onBattery: true, allowOnBattery: false, activeTransferring: true }), false);
  assert.strictEqual(powerPol.shouldBlockSleep({ enabled: true, onBattery: true, allowOnBattery: true, activeTransferring: true }), true);
  assert.strictEqual(powerPol.shouldBlockSleep({ enabled: true, onBattery: false, allowOnBattery: false, activeTransferring: false }), false);
  assert.strictEqual(powerPol.countTransferring([{ state: 'progressing' }, { state: 'queued' }, { state: 'paused' }]), 1);
  assert.strictEqual(powerPol.closeAction({ continueInTray: true, isQuiting: false, hasTray: true }), 'hide');
  assert.strictEqual(powerPol.closeAction({ continueInTray: true, isQuiting: true, hasTray: true }), 'quit');
  assert.strictEqual(powerPol.closeAction({ continueInTray: false, isQuiting: false, hasTray: true }), 'quit');
});

test('downloadPower: starts/stops prevent-app-suspension; releases on battery/suspend/idle', () => {
  const started = new Set();
  let nextId = 1;
  const blocker = {
    start(type) { assert.strictEqual(type, 'prevent-app-suspension'); const id = nextId++; started.add(id); return id; },
    stop(id) { started.delete(id); },
    isStarted(id) { return started.has(id); },
  };
  const handlers = {};
  const monitor = {
    isOnBatteryPower: () => false,
    on(ev, fn) { handlers[ev] = fn; },
  };
  let list = [{ state: 'progressing' }];
  let settings = { downloadPower: { keepAwakeWhileDownloading: true, keepAwakeOnBattery: false, continueInTray: false } };
  const dp = createDownloadPower({
    powerSaveBlocker: blocker, powerMonitor: monitor,
    getSettings: () => settings, getDownloads: () => list,
  });
  dp.attachMonitor();
  let st = dp.sync();
  assert.ok(st.want && st.blockerId != null && blocker.isStarted(st.blockerId));

  // pause / idle
  list = [{ state: 'paused' }];
  st = dp.sync();
  assert.ok(!st.want);
  assert.strictEqual(st.blockerId, null);

  // resume transferring on AC
  list = [{ state: 'progressing' }];
  st = dp.sync();
  assert.ok(st.blocking || blocker.isStarted(st.blockerId));

  // on battery without allow → release
  handlers['on-battery']();
  st = dp.sync();
  assert.ok(!st.want);

  // allow on battery
  settings = { downloadPower: { keepAwakeWhileDownloading: true, keepAwakeOnBattery: true, continueInTray: false } };
  st = dp.sync();
  assert.ok(st.want);

  // suspend releases
  handlers.suspend();
  assert.strictEqual(dp.status().blocking, false);
  handlers.resume();
  st = dp.sync();
  assert.ok(st.want);

  dp.release();
  assert.strictEqual(dp.status().blocking, false);
});

// ---------------- downloads manager (queue, danger, reconcile, clear) ----------------
test('downloads: queue pauses extras; danger gate; reconcile orphans; clear keeps files decision items', () => {
  const dir = tmp();
  const store = new Store(dir, null);
  const data = new BrowserData(store, { ephemeral: false });
  const settings = { downloads: { dir, ask: false, maxConcurrent: 1 } };
  // Fake DownloadItem
  function fakeItem({ name, bytes = 1000, url = 'https://cdn.example/' + name }) {
    let paused = false; let received = 0; let state = 'progressing';
    const listeners = { updated: [], done: [] };
    const item = {
      getFilename: () => name,
      getURL: () => url,
      getMimeType: () => 'application/octet-stream',
      getTotalBytes: () => bytes,
      getReceivedBytes: () => received,
      isPaused: () => paused,
      canResume: () => paused,
      pause: () => { paused = true; },
      resume: () => { paused = false; },
      cancel: () => { state = 'cancelled'; listeners.done.forEach((fn) => fn(null, 'cancelled')); },
      setSavePath: (p) => { item._path = p; },
      getSavePath: () => item._path,
      getState: () => state,
      on: (ev, fn) => { if (ev === 'updated') listeners.updated.push(fn); },
      once: (ev, fn) => { if (ev === 'done') listeners.done.push(fn); },
      _tick(n) { received = n; listeners.updated.forEach((fn) => fn(null, 'progressing')); },
      _finish() { state = 'completed'; received = bytes; listeners.done.forEach((fn) => fn(null, 'completed')); },
    };
    return item;
  }
  const ses = { on(ev, fn) { ses._wd = fn; } };
  const dl = createDownloads({
    data, getSettings: () => settings, getDir: () => dir,
    verdict: () => ({}), onChange: () => {}, onStarted: () => {},
    incognito: false, dialog: null, win: () => null,
    clipboard: { writeText: () => {} },
  });
  dl.attach(ses);

  const wc = { getURL: () => 'https://example.com/', isDestroyed: () => false, downloadURL: () => {} };
  const a = fakeItem({ name: 'one.bin' });
  ses._wd(null, a, wc);
  assert.strictEqual(data.listDownloads()[0].state, 'progressing');

  const b = fakeItem({ name: 'two.bin' });
  ses._wd(null, b, wc);
  const states = data.listDownloads().map((d) => d.state).sort();
  assert.ok(states.includes('queued'), 'second download queued when maxConcurrent=1');
  assert.ok(b.isPaused(), 'queued item paused');

  // dangerous exe held as .unconfirmed
  const exe = fakeItem({ name: 'Setup.exe', url: 'https://cdn.example/Setup.exe' });
  settings.downloads.maxConcurrent = 5;
  ses._wd(null, exe, wc);
  assert.ok(String(exe.getSavePath()).endsWith('.unconfirmed'));
  const exRec = data.listDownloads().find((d) => d.filename === 'Setup.exe');
  assert.ok(exRec.danger);

  // open refused while dangerous
  exe._finish();
  const after = data.listDownloads().find((d) => d.filename === 'Setup.exe');
  assert.strictEqual(after.state, 'dangerous');
  assert.strictEqual(dl.open(after.id), false);

  // reconcile orphans
  data.upsertDownload({ id: 'orphan1', filename: 'x', url: 'https://x', path: path.join(dir, 'x'), state: 'progressing', received: 1, total: 2, start: Date.now() });
  dl.reconcile();
  assert.strictEqual(data.listDownloads().find((d) => d.id === 'orphan1').state, 'interrupted');

  // clear keeps dangerous
  const before = data.listDownloads().length;
  dl.clear();
  assert.ok(data.listDownloads().some((d) => d.state === 'dangerous'));
  assert.ok(data.listDownloads().length <= before);
});

// ---------------- browserSettings merge ----------------
test('browserSettings: downloads.maxConcurrent, mouseGestures, downloadPower sanitised', () => {
  const d = BS.defaults();
  assert.strictEqual(d.downloads.maxConcurrent, 3);
  assert.strictEqual(d.mouseGestures.enabled, false);
  assert.strictEqual(d.downloadPower.keepAwakeWhileDownloading, false);
  assert.strictEqual(d.downloadPower.continueInTray, false);
  const m = BS.merge(d, { downloads: { maxConcurrent: 99 }, mouseGestures: { enabled: true, thresholdPx: 10 }, downloadPower: { keepAwakeWhileDownloading: true, keepAwakeOnBattery: true, continueInTray: true } });
  assert.strictEqual(m.downloads.maxConcurrent, 10);
  assert.strictEqual(m.mouseGestures.enabled, true);
  assert.strictEqual(m.mouseGestures.thresholdPx, 16);
  assert.strictEqual(m.downloadPower.keepAwakeWhileDownloading, true);
  assert.strictEqual(m.downloadPower.continueInTray, true);
});


// ---------------- Chromium ParallelDownloading (native feature flag) ----------------
test('chromiumFeatures: merge enable-features without dropping others; parallel opt-in plan', () => {
  assert.strictEqual(chromiumFeatures.PARALLEL_FEATURE, 'ParallelDownloading');
  assert.ok(chromiumFeatures.PARALLEL_SOURCES.some((u) => /download_features\.cc/.test(u)));
  assert.strictEqual(
    chromiumFeatures.mergeEnableFeatures('Foo,Bar', ['ParallelDownloading', 'Foo']),
    'Foo,Bar,ParallelDownloading'
  );
  const off = chromiumFeatures.planEarlyFlags({ existingEnable: 'SomeOtherFeature', parallelAccelerated: false });
  assert.strictEqual(off.parallelApplied, false);
  assert.ok(!off.enableFeatures.includes('ParallelDownloading') || off.enableFeatures === 'SomeOtherFeature');
  assert.strictEqual(off.enableFeatures, 'SomeOtherFeature');
  const on = chromiumFeatures.planEarlyFlags({ existingEnable: 'SomeOtherFeature', parallelAccelerated: true });
  assert.strictEqual(on.parallelApplied, true);
  assert.deepStrictEqual(chromiumFeatures.splitFeatures(on.enableFeatures).sort(), ['ParallelDownloading', 'SomeOtherFeature'].sort());
  assert.strictEqual(chromiumFeatures.parallelFromSettingsJson({ browser: { downloads: { parallelAccelerated: true } } }), true);
  assert.strictEqual(chromiumFeatures.parallelFromSettingsJson({ browser: { downloads: {} } }), false);
  assert.strictEqual(chromiumFeatures.parallelFromSettingsJson(null), false);
});

test('browserSettings: parallelAccelerated defaults off and sanitises', () => {
  assert.strictEqual(BS.defaults().downloads.parallelAccelerated, false);
  const m = BS.merge(BS.defaults(), { downloads: { parallelAccelerated: true } });
  assert.strictEqual(m.downloads.parallelAccelerated, true);
  const m2 = BS.merge(m, { downloads: { parallelAccelerated: false, maxConcurrent: 4 } });
  assert.strictEqual(m2.downloads.parallelAccelerated, false);
  assert.strictEqual(m2.downloads.maxConcurrent, 4);
});
