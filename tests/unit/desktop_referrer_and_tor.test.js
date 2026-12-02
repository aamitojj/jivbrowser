'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { trimReferrer } = require('../../src/shared/linkPrivacy');
const { configureTorProxy, proxyConfig } = require('../../src/shared/torConfig');

test('cross-site referrer cleaning preserves only the origin and drops secure-to-insecure referrers', () => {
  const referrer = 'https://example.com:8443/account?private=1';
  assert.equal(trimReferrer(referrer, 'https://another.example/', () => true), 'https://example.com:8443/');
  assert.equal(trimReferrer(referrer, 'http://another.example/', () => true), '');
  assert.equal(trimReferrer(referrer, 'https://example.com/', () => false), null);
  assert.equal(trimReferrer('file:///example', 'https://another.example/', () => true), null);
});

test('Tor startup awaits both fixed proxies and closes old sockets only after each proxy is set', async () => {
  const completed = [];
  let finish;
  const delayed = new Promise((resolve) => { finish = resolve; });
  const setup = configureTorProxy([
    { setProxy: (value) => { assert.deepEqual(value, proxyConfig(43210)); return delayed; }, closeAllConnections: () => completed.push('tab') },
    { setProxy: (value) => assert.deepEqual(value, proxyConfig(43210)), closeAllConnections: () => completed.push('chrome') },
  ], 43210);
  await Promise.resolve();
  assert.deepEqual(completed, ['chrome']);
  finish();
  await setup;
  assert.deepEqual(completed, ['chrome', 'tab']);
});

test('Tor startup propagates proxy failures without treating the session as ready', async () => {
  await assert.rejects(configureTorProxy([{
    setProxy: async () => { throw new Error('proxy unavailable'); },
    closeAllConnections: () => assert.fail('The proxy was never configured'),
  }], 43210), /proxy unavailable/);
});
