'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../../src/main/store');
const { createTrading } = require('../../src/main/trading/host');
const { createReadSnapshots } = require('../../src/shared/trading/readSnapshots');

test('read snapshots are bounded, expire, and keep the session and instrument separate', () => {
  let now = 1000;
  const store = createReadSnapshots(() => now, { max: 2, ttlMs: 50 });
  const first = store.save('market', { token: 10, date: 'today' }, { quote: 20 });
  const second = store.save('market', { token: 10, date: 'today' }, { quote: 30 });
  assert.deepEqual(store.get(first, 'market', { token: 10, date: 'today' }), { quote: 20 });
  assert.equal(store.get(first, 'market', { token: 11, date: 'today' }), null);
  assert.equal(store.get(first, 'market', { token: 10, date: 'tomorrow' }), null);
  assert.equal(store.get(first, 'execution', { token: 10, date: 'today' }), null);
  store.save('execution', { mode: 'paper' }, { rows: [] });
  assert.equal(store.get(first, 'market', { token: 10, date: 'today' }), null);
  now += 51;
  assert.equal(store.get(second, 'market', { token: 10, date: 'today' }), null);
});

test('Trade host serves quotes before AI and explains the same snapshot without rereading orders', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-read-snapshot-'));
  const store = new Store(dir, null);
  let now = Date.parse('2026-12-04T05:00:00Z');
  const sent = [];
  let deliver;
  const provider = { name: 'Test provider' };
  const electron = {
    BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} },
    dialog: {}, Notification: Object.assign(function () { return { show() {} }; }, { isSupported: () => false }),
    session: {}, screen: {}, globalShortcut: {}, shell: {},
  };
  const app = createTrading({
    store, electron, userData: dir, now: () => now, activeProvider: () => provider, aiAssisted: () => true,
    providers: { chat: (_provider, _key, messages) => new Promise((resolve) => { sent.push(messages); deliver = resolve; }) },
  });
  t.after(() => { app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const token = 12345;
  app._internals.useInstruments([{ instrument_token: token, exchange: 'NSE', tradingsymbol: 'FIXTURE', tick_size: 0.05 }]);
  app._internals.onTicks([{ instrument_token: token, last_price: 100, exchange_timestamp: now, recv_ts: now }]);
  const initial = await app.H.analyse({ token });
  assert.equal(initial.data.quote.price, 100);
  assert.equal(initial.needsHistory, true);
  assert.equal(sent.length, 0);
  const explanation = app.H.analyse({ token, snapshotId: initial.snapshotId });
  app._internals.onTicks([{ instrument_token: token, last_price: 120, exchange_timestamp: now, recv_ts: now }]);
  assert.equal((await app.H.analyse({ token })).data.quote.price, 120);
  assert.equal(JSON.parse(sent[0][1].content).quote.price, 100);
  deliver({ text: 'Momentum is uneven.' });
  assert.equal((await explanation).text, 'Momentum is uneven.');
  const refreshed = await app.H.analyse({ token, refresh: true });
  assert.equal(refreshed.data.quote.price, 120);
  assert.equal((await app.H.analyse({ token })).needsHistory, false);

  let orderReads = 0;
  let quantity = 2;
  app._internals.paper.orders = () => {
    orderReads++;
    return [{ order_id: 'paper-test', tradingsymbol: 'FIXTURE', transaction_type: 'BUY', quantity: 4, filled_quantity: quantity,
      average_price: 100, order_timestamp: '2026-12-04 10:00:00', exchange: 'NSE', product: 'MIS' }];
  };
  const review = await app.H.journal({ executionReview: true });
  assert.equal(review.rows[0].qty, 2);
  quantity = 4;
  const explain = app.H.journal({ executionReview: true, explain: true, snapshotId: review.snapshotId });
  assert.equal(orderReads, 1);
  assert.equal(JSON.parse(sent[1][1].content).partialFills, true);
  deliver({ text: 'Some orders filled partly.' });
  assert.equal((await explain).note, 'Some orders filled partly.');
  assert.equal((await app.H.journal({ executionReview: true })).rows[0].qty, 4);
  now += 11 * 60 * 1000;
  assert.match((await app.H.journal({ executionReview: true, explain: true, snapshotId: review.snapshotId })).note, /no longer available/);
  assert.equal(orderReads, 2);
});
