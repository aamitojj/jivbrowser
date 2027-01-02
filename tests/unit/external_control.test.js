'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createControlBridge, parseOrigins } = require('../../src/main/controlBridge');
const { createControlBrowser } = require('../../src/main/controlBrowser');

test('only exact explicit website origins can be authorized', () => {
  assert.deepEqual(parseOrigins('https://example.com, https://example.com/ http://localhost:8000'), ['https://example.com', 'http://localhost:8000']);
  for (const s of ['', 'file:///tmp', 'https://user:pass@example.com', 'https://example.com/path', 'https://example.com?x=1', '*']) assert.throws(() => parseOrigins(s));
});

test('HTTP MCP handshake, bearer auth, origin check, read-only scope, limits and revocation', async () => {
  let now = 0; let allowed = true; let calls = 0;
  const bridge = createControlBridge({ port: 0, now: () => now, allowed: () => allowed, execute: async (_name, args, scope) => { calls++; return { url: scope.checkUrl(args.url) }; } });
  const pair = await bridge.start({ origins: 'https://example.com' });
  try {
    assert.equal(bridge.status().token, undefined);
    const request = (body, headers = {}) => fetch(pair.endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + pair.token, ...headers }, body: JSON.stringify(body) });
    const rpc = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });
    assert.equal((await request(rpc('tools/list'), { authorization: 'Bearer wrong' })).status, 401);
    assert.equal((await request(rpc('tools/list'), { origin: 'https://evil.example' })).status, 403);
    const init = await (await request(rpc('initialize', { protocolVersion: '2025-06-18' }))).json();
    assert.equal(init.result.protocolVersion, '2025-06-18');
    const list = await (await request(rpc('tools/list'))).json();
    assert.ok(list.result.tools.some(t => t.name === 'jiv_open'));
    assert.ok(!list.result.tools.some(t => t.name === 'jiv_fill'));
    const open = url => rpc('tools/call', { name: 'jiv_open', arguments: { url } });
    assert.equal((await (await request(open('https://example.com/path'))).json()).result.isError, undefined);
    assert.equal((await (await request(open('https://example.com.evil.test'))).json()).result.isError, true);
    assert.equal((await (await request(rpc('tools/call', { name: 'jiv_open', arguments: { url: 'https://example.com', arbitrary: true } }))).json()).error.code, -32602);
    assert.equal(calls, 2);
    allowed = false; assert.equal((await request(rpc('ping'))).status, 401); allowed = true;
    now = 31 * 60 * 1000; assert.equal((await request(rpc('ping'))).status, 401);
  } finally { bridge.stop(); }
  assert.equal(bridge.status().enabled, false);
});

test('stop/restart issues a new credential; active operation cannot reply after revocation', async () => {
  let finish; let entered;
  const started = new Promise(r => { entered = r; });
  const bridge = createControlBridge({ port: 0, execute: async (_name, _args, scope) => { entered(); await new Promise(r => { finish = r; }); scope.check(); return { secret: 'not returned' }; } });
  const a = await bridge.start({ origins: 'https://example.com' });
  const call = fetch(a.endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + a.token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'jiv_tabs' } }) }).catch(() => null);
  await started; bridge.stop(); finish(); await call;
  await new Promise(r => setImmediate(r));
  const b = await bridge.start({ origins: 'https://example.com' });
  assert.notEqual(a.token, b.token); bridge.stop();
});

function fixture() {
  class WC extends EventEmitter {
    url = 'about:blank';
    isDestroyed() { return false; }
    isLoading() { return false; }
    getURL() { return this.url; }
    getTitle() { return 'Fixture'; }
    async loadURL(url) { this.url = url; this.emit('did-start-navigation'); }
  }
  const wc = new WC(); let approved = true; let challenged = false; let clickCount = 0; let filled = 0;
  let page = { url: 'https://example.com/', textSample: 'hello', fields: [{ fid: 'a', label: 'Name', kind: 'text', value: 'secret value' }, { fid: 'p', kind: 'password', label: 'Password', value: 'password' }], buttons: [{ bid: 'next', text: 'Next', type: 'button' }, { bid: 'final', text: 'Pay', type: 'submit' }], hasCaptcha: false };
  const control = createControlBrowser({
    createTab: () => ({ id: 1 }), getWc: () => wc, danger: () => false, challenge: () => challenged,
    approve: async () => typeof approved === 'function' ? approved() : approved,
    bridge: { extractPage: async () => page, scrollPage: async () => {}, fillPage: async (_wc, items) => { filled++; return items.map(i => ({ fid: i.fid, ok: true })); }, clickButton: async () => { clickCount++; return { ok: true }; } }
  });
  const scope = { check() {}, checkUrl(url) { if (new URL(url).origin !== 'https://example.com') throw new Error('outside scope'); return url; } };
  const run = (name, args) => control.execute(name, args, scope);
  return { control, run, wc, page, approve: v => { approved = v; }, challenge: v => { challenged = v; }, counts: () => [filled, clickCount] };
}
test('browser adapter shares only authorized controlled tabs, hides field values, requires safe local confirmation', async () => {
  const f = fixture();
  assert.deepEqual(await f.run('jiv_tabs', {}), []);
  await assert.rejects(f.run('jiv_read', { tabId: 99 }), /controlled tab/i);
  await f.run('jiv_open', { url: 'https://example.com/' });
  const r = await f.run('jiv_read', { tabId: 1 });
  assert.equal(r.fields.length, 1); assert.ok(!JSON.stringify(r).includes('secret value'));
  const a = { tabId: 1, revision: r.revision };
  await assert.rejects(f.run('jiv_fill', { ...a, items: [{ fid: 'p', value: 'x' }] }), /blocked/);
  await assert.rejects(f.run('jiv_click', { ...a, bid: 'final' }), /manual/);
  f.approve(false); await assert.rejects(f.run('jiv_click', { ...a, bid: 'next' }), /declined/);
  assert.deepEqual(f.counts(), [0, 0]);
  f.approve(true); assert.deepEqual(await f.run('jiv_fill', { ...a, items: [{ fid: 'a', value: 'Alice' }] }), { filled: 1, failed: [] });
  await assert.rejects(f.run('jiv_click', { ...a, bid: 'next' }), /read/i);
  const r2 = await f.run('jiv_read', { tabId: 1 });
  f.approve(() => { f.wc.emit('did-start-navigation'); return true; });
  await assert.rejects(f.run('jiv_click', { tabId: 1, revision: r2.revision, bid: 'next' }), /changed/);
  f.challenge(true); await assert.rejects(f.run('jiv_read', { tabId: 1 }), /verification/);
  f.challenge(false); f.wc.url = 'https://evil.example/'; assert.deepEqual(await f.run('jiv_tabs', {}), []);
  f.control.stop();
  assert.deepEqual(f.counts(), [1, 0]);
});
