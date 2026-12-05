'use strict';
const test = require('node:test'); const assert = require('node:assert');
const CF = require('../../src/shared/chromiumFeatures');
const NE = require('../../src/shared/netErrors');
const BS = require('../../src/shared/browserSettings');

test('parallel entry uses the documented request_count param only when not default', () => {
  assert.strictEqual(CF.planEarlyFlags({ parallelAccelerated: true, connections: 3 }).enableFeatures, 'ParallelDownloading');
  const p = CF.planEarlyFlags({ parallelAccelerated: true, connections: 6, existingEnable: 'Foo,Bar:x/1' });
  assert.deepStrictEqual(p.enableFeatures.split(','), ['Foo', 'Bar:x/1', 'ParallelDownloading:request_count/6']);
  assert.strictEqual(p.connectionsApplied, 6); assert.strictEqual(p.parallelApplied, true);
});
test('off adds nothing; invalid counts clamp to 3', () => {
  const p = CF.planEarlyFlags({ parallelAccelerated: false, connections: 8, existingEnable: 'Foo' });
  assert.strictEqual(p.enableFeatures, 'Foo'); assert.strictEqual(p.connectionsApplied, null);
  for (const v of [0, 2, 5, 10, 100, 'x', null, -1]) assert.strictEqual(CF.clampConnections(v), 3);
});
test('existing command-line ParallelDownloading wins and is not duplicated', () => {
  const p = CF.planEarlyFlags({ parallelAccelerated: true, connections: 8, existingEnable: 'ParallelDownloading:request_count/4' });
  assert.strictEqual(p.enableFeatures, 'ParallelDownloading:request_count/4');
  assert.strictEqual(p.connectionsApplied, 4);
  assert.strictEqual(CF.connectionsIn('A,ParallelDownloading'), 3); assert.strictEqual(CF.connectionsIn('A'), null);
});
test('settings.json readers', () => {
  assert.strictEqual(CF.connectionsFromSettingsJson({ browser: { downloads: { parallelConnections: 8 } } }), 8);
  assert.strictEqual(CF.connectionsFromSettingsJson({ browser: { downloads: { parallelConnections: 7 } } }), 3);
  assert.strictEqual(CF.connectionsFromSettingsJson(null), 3);
});
test('status: requested vs active vs restart needed', () => {
  const plan = (on, n) => CF.planEarlyFlags({ parallelAccelerated: on, connections: n });
  let s = CF.parallelStatus({ setting: false, plan: plan(false) }); assert.strictEqual(s.restartNeeded, false); assert.match(s.text, /^Off/);
  s = CF.parallelStatus({ setting: true, connections: 6, plan: plan(true, 6) }); assert.strictEqual(s.restartNeeded, false); assert.strictEqual(s.activeConnections, 6);
  s = CF.parallelStatus({ setting: true, connections: 8, plan: plan(true, 6) }); assert.strictEqual(s.restartNeeded, true); assert.match(s.text, /uses 6/);
  s = CF.parallelStatus({ setting: true, connections: 4, plan: plan(false) }); assert.strictEqual(s.restartNeeded, true); assert.strictEqual(s.activeThisSession, false);
  s = CF.parallelStatus({ setting: false, plan: plan(true, 3) }); assert.strictEqual(s.restartNeeded, true); assert.match(s.text, /still on/);
});
test('browser settings sanitize parallelConnections', () => {
  assert.strictEqual(BS.merge({}).downloads.parallelConnections, 3);
  assert.strictEqual(BS.merge({ downloads: { parallelConnections: 8 } }).downloads.parallelConnections, 8);
  assert.strictEqual(BS.merge({ downloads: { parallelConnections: 64 } }).downloads.parallelConnections, 3);
});
test('net errors: aborted / blocked-by-client / non-errors are never shown', () => {
  for (const c of [-3, -20, 0, 1, 'x', undefined]) assert.strictEqual(NE.describe(c), null);
  assert.strictEqual(NE.shouldShow({ isMain: true, code: -3 }), false);
});
test('net errors: classified with the real Chromium name', () => {
  const cases = { '-105': 'dns', '-106': 'offline', '-118': 'timeout', '-102': 'connection', '-201': 'certificate', '-107': 'tls', '-27': 'blocked', '-320': 'http', '-999': 'other' };
  for (const [c, k] of Object.entries(cases)) assert.strictEqual(NE.describe(Number(c), 'ERR_SOMETHING').kind, k, c);
  assert.strictEqual(NE.describe(-105, 'ERR_NAME_NOT_RESOLVED').name, 'ERR_NAME_NOT_RESOLVED');
  assert.strictEqual(NE.describe(-105, '<script>').name, 'error -105');
});
test('net errors: subframes and navigations that became downloads are suppressed', () => {
  assert.strictEqual(NE.shouldShow({ isMain: false, code: -105 }), false);
  assert.strictEqual(NE.shouldShow({ isMain: true, code: -105, downloadAt: 1000, now: 3000 }), false);
  assert.strictEqual(NE.shouldShow({ isMain: true, code: -105, downloadAt: 1000, now: 7000 }), true);
  assert.strictEqual(NE.shouldShow({ isMain: true, code: -105 }), true);
});
test('open-in-another-browser only accepts plain https and reports the browser actually used', async () => {
  const OB = require('../../src/main/openBrowser');
  for (const u of ['http://127.0.0.1:18732/', 'file:///etc/passwd', 'javascript:alert(1)', 'https://u:p@x.test/']) {
    const r = await OB.openInChromeOrEdge(u, { platform: 'linux', exists: () => true, run: () => { throw new Error('must not run'); } });
    assert.strictEqual(r.ok, false);
  }
  let opened = null;
  const r = await OB.openInChromeOrEdge('https://x.test/a', { platform: 'linux', exists: () => false, shell: { openExternal: async (u) => { opened = u; } } });
  assert.deepStrictEqual([r.ok, r.browser, opened], [true, 'your default browser', 'https://x.test/a']);
});
