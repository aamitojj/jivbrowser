'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const slots = require('../../src/shared/slots');
const c = slots.sanitize({ posts: ['NEW DELHI'], from: '2027-01-01', to: '2027-12-31', wantOfc: true, wantInterview: true });
const calendar = (location, kind, date) => ({ location, kind, dates: [{ date, ref: 'a' }] });
test('valid calendar dates, city and type required; duplicates removed', () => {
  const candidates = [calendar('Delhi', 'interview', '2027-02-29'), calendar('Delhi', 'interview', '2027-02-28'), calendar('New Delhi', 'interview', '2027-02-28'), calendar('', 'interview', '2027-03-01'), calendar('Delhi', 'unknown', '2027-03-02'), calendar('Mumbai', 'ofc', '2027-03-03')];
  assert.deepEqual(slots.findMatches(candidates, c).map((x) => [x.date, x.post]), [['2027-02-28', 'NEW DELHI']]);
  assert.equal(slots.inRange('2028-02-29'), true);
  assert.equal(slots.inRange('2027-13-01'), false);
});
test('calendar status never equates unreadable or uncertain dates with no appointments', () => {
  assert.equal(slots.calendarState({ readable: false, calendars: [], noSlots: true }, []), 'unreadable');
  assert.equal(slots.calendarState({ readable: true, calendars: [], noSlots: false }, []), 'no_calendar');
  assert.equal(slots.calendarState({ readable: true, calendars: [], noSlots: true }, []), 'no_slots');
  assert.equal(slots.calendarState({ calendars: [calendar('', 'ofc', '2027-03-01')] }, []), 'unverified');
  assert.equal(slots.calendarState({ calendars: [calendar('Mumbai', 'ofc', '2027-03-01')] }, []), 'no_match');
  assert.equal(slots.calendarState({ calendars: [] }, [{}]), 'found');
});
function fakeMonitor(bridge) {
  const source = fs.readFileSync(path.join(__dirname, '../../src/main/slotMonitor.js'), 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(source, { module: mod, require: (p) => p === 'electron' ? { Notification: { isSupported: () => false } } : p === '../shared/slots' ? slots : bridge, setTimeout, clearTimeout, URL, Date, fetch });
  const wc = new EventEmitter();
  let url = 'https://www.usvisascheduling.com/calendar';
  let reloads = 0;
  Object.assign(wc, { getURL: () => url, isDestroyed: () => false, isLoading: () => false, reload: () => reloads++ });
  const settings = { slots: c };
  const events = [];
  const mon = mod.exports.createSlotMonitor({ store: { getSettings: () => settings, saveSettings: () => {} }, activeTab: () => ({ id: 1, view: { webContents: wc } }), win: () => null, send: (ch, data) => events.push({ ch, data }), activateTab: () => {} });
  return { mon, wc, setURL: (u) => { url = u; }, reloads: () => reloads, events };
}
const flush = () => new Promise((r) => setImmediate(r));
test('production rejects auto reload; passive mode detects without reloading', async () => {
  const x = fakeMonitor({ probe: async () => ({}), slotScan: async () => ({ calendars: [calendar('Delhi', 'interview', '2027-02-28')], readable: true }) });
  assert.equal(x.mon.start({ mode: 'auto' }).ok, false);
  assert.equal(x.mon.start({ mode: 'passive' }).ok, true);
  await flush();
  assert.equal(x.mon.status().stopKind, 'found');
  assert.equal(x.reloads(), 0);
  assert.equal(x.events.filter((e) => e.ch === 'slots:found').length, 1);
});
test('watcher stops on a verification challenge before scanning', async () => {
  let scans = 0;
  const x = fakeMonitor({ probe: async () => ({ hasCaptcha: true }), slotScan: async () => { scans++; } });
  x.mon.start();
  await flush();
  assert.equal(x.mon.status().stopKind, 'challenge');
  assert.equal(scans, 0);
});
test('watcher stops when tab leaves official domain', async () => {
  const x = fakeMonitor({ probe: async () => ({}), slotScan: async () => ({ calendars: [], readable: true }) });
  x.mon.start(); await flush();
  x.setURL('https://example.com/calendar');
  await x.mon.check('manual');
  assert.equal(x.mon.status().stopKind, 'left_site');
});
test('stale result from stopped run cannot trigger a notification after restart', async () => {
  let resolveOld; let calls = 0;
  const x = fakeMonitor({ probe: async () => ({}), slotScan: () => ++calls === 1 ? new Promise((r) => { resolveOld = r; }) : Promise.resolve({ calendars: [], readable: true }) });
  x.mon.start(); await flush(); x.mon.stop(); x.mon.start(); await flush();
  resolveOld({ calendars: [calendar('Delhi', 'interview', '2027-02-28')], readable: true });
  await flush();
  assert.equal(x.mon.status().running, true);
  assert.equal(x.events.filter((e) => e.ch === 'slots:found').length, 0);
  x.mon.stop();
});
test('both source and bundled calendar implement the visibility and fresh-scan guard', () => {
  for (const file of ['page-preload.js', 'page-preload.bundle.js']) {
    const s = fs.readFileSync(path.join(__dirname, '../../src/preload', file), 'utf8');
    assert.match(s, /function slotCandidate\(cell\)/);
    assert.match(s, /!slotCandidate\(cell\)/);
    assert.match(s, /slotScan\(\)\.calendars\.flatMap/);
  }
});
