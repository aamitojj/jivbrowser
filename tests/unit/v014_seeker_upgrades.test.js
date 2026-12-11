'use strict';
// v0.14.0 Seeker upgrades: Privacy Shield, Jiv download engine, sleeping tabs, extra gestures (integration checks).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const shield = require('../../src/shared/privacyShield');
const sleeping = require('../../src/shared/sleepingTabs');
const seg = require('../../src/shared/segmentedDownload');
const gestures = require('../../src/shared/gestures');
const settings = require('../../src/shared/browserSettings');
const { EngineDownload } = require('../../src/main/downloadEngine');
const { startRangeServer, nodeRequest } = require('../helpers/rangeServer');

test('v014 shield: off by default, legacy ad-block switch means standard, private windows strict', () => {
  assert.strictEqual(shield.effective({}).level, 'off');
  assert.strictEqual(shield.effective({ adblock: true }).level, 'standard');
  const p = shield.effective({}, { privateWindow: true });
  assert.strictEqual(p.level, 'strict'); assert.ok(p.fingerprint && p.blockThirdPartyCookies);
  assert.strictEqual(shield.effective({ adblock: true, privacyShield: { level: 'off' } }).level, 'standard');
  assert.strictEqual(shield.effective({ adblock: true, privacyShield: shield.normalize({}, { level: 'off' }) }).level, 'off');
});

test('v014 shield: unwraps known redirect wrappers only to absolute http(s) targets', () => {
  assert.strictEqual(shield.unwrapRedirect('https://www.google.com/url?q=https://example.com/a'), 'https://example.com/a');
  assert.strictEqual(shield.unwrapRedirect('https://l.facebook.com/l.php?u=javascript:alert(1)'), null);
  assert.strictEqual(shield.unwrapRedirect('https://example.com/url?q=https://x.com'), null);
});

test('v014 sleeping tabs: never sleeps active, pinned, media, forms or trading tabs', () => {
  const cfg = sleeping.normalize();
  const base = { url: 'https://example.com', lastActive: 1, created: 1 };
  assert.strictEqual(sleeping.blockReason(base, cfg), null);
  assert.strictEqual(sleeping.blockReason({ ...base, active: true }, cfg), 'active');
  assert.strictEqual(sleeping.blockReason({ ...base, pinned: true }, cfg), 'pinned');
  assert.strictEqual(sleeping.blockReason({ ...base, mediaPlaying: true }, cfg), 'media');
  assert.strictEqual(sleeping.blockReason({ ...base, dirtyForm: true }, cfg), 'unsaved-form');
  assert.strictEqual(sleeping.blockReason({ ...base, url: 'https://kite.zerodha.com/dashboard' }, cfg), 'trading');
  const picked = sleeping.pickToSleep([{ id: 1, ...base }, { id: 2, ...base, active: true }], cfg, { level: 'normal' }, 60 * 60000);
  assert.deepStrictEqual(picked.map((t) => t.id), [1]);
});

test('v014 settings: download engine defaults and clamps survive the merge with main', () => {
  const d = settings.merge({}, {}).downloads;
  assert.strictEqual(d.segmentedEngine, true);
  assert.strictEqual(d.engineConnections, 4);
  assert.strictEqual(d.speedLimitKBps, 0);
  assert.ok('categoryFolders' in d && 'schedule' in d, 'v0.13 download settings kept');
});

test('v014 gestures: rocker defaults and sanitised maps', () => {
  assert.deepStrictEqual({ ...gestures.ROCKER_DEFAULTS }, { leftThenRight: 'forward', rightThenLeft: 'back' });
  assert.ok(!gestures.validateAction('nope'));
  assert.ok(gestures.validateAction('back'));
});

test('v014 engine: segmented download over Range completes and matches the source', async () => {
  const srv = await startRangeServer({ size: 3 * 1024 * 1024 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-eng-'));
  try {
    const part = path.join(dir, 'file.bin.jivpart');
    const e = new EngineDownload({ url: srv.url, partPath: part, connections: 4, request: nodeRequest, limiters: () => [] });
    await e.prepare();
    const r = await e.run();
    await e.close();
    assert.deepStrictEqual(r, { ok: true });
    assert.ok(seg.planSegments(3 * 1024 * 1024, 4).length > 1);
    assert.ok(srv.state.requests.filter((r) => r.range && r.range !== 'bytes=0-0').length >= 2, 'used several connections');
    assert.ok(Buffer.compare(fs.readFileSync(part), srv.data) === 0);
  } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v014 engine: servers without Range support (known and unknown size) finish once instead of re-downloading forever', async () => {
  const http = require('node:http');
  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits++;
    if (req.url === '/nolen') { res.writeHead(200, {}); return res.end(Buffer.alloc(1024, 1)); }
    res.writeHead(200, { 'content-length': 300000 }); res.end(Buffer.alloc(300000, 2));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-eng-'));
  try {
    for (const [u, size] of [['/nolen', 1024], ['/len', 300000]]) {
      hits = 0;
      const part = path.join(dir, u.slice(1) + '.jivpart');
      const e = new EngineDownload({ url: `http://127.0.0.1:${srv.address().port}${u}`, partPath: part, connections: 4, request: nodeRequest, limiters: () => [] });
      await e.prepare();
      const r = await Promise.race([e.run(), new Promise((res) => setTimeout(() => res('timeout'), 5000))]);
      await e.close();
      assert.deepStrictEqual(r, { ok: true }, u);
      assert.strictEqual(fs.statSync(part).size, size, u + ' size');
      assert.ok(hits <= 2, `${u}: one probe + one download (got ${hits})`);
    }
  } finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
