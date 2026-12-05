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

test('Trade calculates with a failing AI provider and uses saved candles only in read-only views', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-offline-trade-'));
  const store = new Store(dir, null);
  const at = Date.parse('2026-12-04T03:41:00Z');
  const inst = { instrument_token: 12345, exchange: 'NSE', tradingsymbol: 'FIXTURE', tick_size: 0.05 };
  const savedAt = at - 86400000;
  const candles = Array.from({ length: 60 }, (_, i) => ({
    time: Math.floor(savedAt / 1000) - (59 - i) * 86400,
    open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 500,
  }));
  const key = JSON.stringify([inst.instrument_token, inst.exchange, inst.tradingsymbol, 'day', 365]);
  store.writeJson('trade-history.json', { [key]: { candles, at: savedAt } });
  store.writeJson('trading.json', {
    tradeAi: 'assist', tomorrow: { rows: [], includeEod: true }, watchlists: [{ name: 'Test', items: [inst] }],
    closing: { at: savedAt, ai: { ok: true }, rows: [
      { symbol: 'WEAK', score: 10, gapRisk: 'low', side: 'BUY', aiNote: 'AI note' },
      { symbol: 'STRONG', score: 50, gapRisk: 'low', side: 'BUY' },
    ] },
  });
  let aiCalls = 0;
  const electron = {
    BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} },
    dialog: {}, Notification: Object.assign(function () { return { show() {} }; }, { isSupported: () => false }),
    session: {}, screen: {}, globalShortcut: {}, shell: {},
  };
  const app = createTrading({
    store, electron, userData: dir, now: () => at, aiAssisted: () => true,
    activeProvider: () => ({ name: 'Offline test' }),
    providers: { chat() { aiCalls++; throw new Error('AI is offline'); } },
  });
  t.after(() => { app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  app._internals.useInstruments([inst]);
  assert.equal(app.H.tradeAi().level, 'suggest');
  assert.equal(app.H.profitCalc({ tradingsymbol: inst.tradingsymbol, entry: 100, profit: 50 }).stop, 99);
  assert.equal((await app.H.profitPlan({})).ranking, 'rules');
  assert.equal((await app.H.closing({ rebuild: true })).rows[0].symbol, 'STRONG');
  assert.equal((await app.H.closing()).rows[1].aiNote, undefined);
  assert.equal((await app.H.scalpReview()).rules.wins, 0);
  app._internals.onTicks([{ instrument_token: inst.instrument_token, last_price: 101, ohlc: { open: 101, close: 100 }, recv_ts: at - 60000 }]);
  assert.equal((await app.H.preopen()).rows.length, 0);
  app._internals.onTicks([{ instrument_token: inst.instrument_token, last_price: 101, ohlc: { open: 101, close: 100 }, recv_ts: at }]);
  assert.equal((await app.H.preopen()).rows[0].gapPct, 1);
  const chart = await app.H.chart({ token: inst.instrument_token });
  assert.equal(chart.savedAt, savedAt);
  assert.equal(chart.sma20.at(-1).value, 150.5);
  const result = await app.H.backtest({ rule: { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, quantity: 1, conditions: [] } });
  assert.equal(result.savedAt, savedAt);
  await assert.rejects(app.H.chart({ token: inst.instrument_token, interval: '5minute' }), /Log in to Kite/);
  await assert.rejects(app.H.history({ token: inst.instrument_token, interval: 'day', days: 365 }), /Log in to Kite/);
  assert.equal(aiCalls, 0);
  // Let the application's debounced preferences write finish before removing the profile.
  await new Promise((resolve) => setTimeout(resolve, 450));
});

test('market refresh reads the saved watchlist and keeps REST snapshots outside the live tick path', async (t) => {
  const { Kite } = require('../../src/main/trading/kite');
  const { TickerConn } = require('../../src/main/trading/tickerConn');
  const timesync = require('../../src/main/trading/timesync');
  const time = Date.parse('2026-12-04T05:00:00Z');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-market-refresh-'));
  const store = new Store(dir, null);
  const first = { instrument_token: 12345, exchange: 'NSE', tradingsymbol: 'FIRST' };
  const second = { instrument_token: 54321, exchange: 'NSE', tradingsymbol: 'SECOND' };
  const items = [first, second];
  fs.writeFileSync(path.join(dir, 'trading-instruments.json'), JSON.stringify({ day: '2026-12-04', list: items }));
  store.writeJson('trading.json', { watchlists: [{ name: 'Main', items }, { name: 'Duplicate', items: [first] }] });
  store.writeSecretJson('trading-secrets.bin', { apiKey: 'key', accessToken: 'token', expiresAt: time + 3600000 });
  t.mock.method(TickerConn.prototype, 'connect', () => {});
  t.mock.method(timesync, 'measure', async () => ({}));
  let requestCount = 0;
  let pending;
  t.mock.method(Kite.prototype, 'quote', (keys) => {
    assert.deepEqual(keys, ['NSE:FIRST', 'NSE:SECOND']);
    requestCount++;
    if (requestCount === 2) return Promise.reject(new Error('Network unavailable'));
    return new Promise((resolve) => { pending = resolve; });
  });
  const electron = {
    BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} },
    dialog: {}, Notification: Object.assign(function () { return { show() {} }; }, { isSupported: () => false }),
    session: {}, screen: {}, globalShortcut: {}, shell: {},
  };
  const app = createTrading({ store, electron, userData: dir, now: () => time, SMOKE: true });
  t.after(() => { app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  t.mock.method(app._internals.pro(), 'start', () => {});
  app.start();
  const pendingRead = app.H.marketRefresh();
  assert.equal(app.H.marketRefresh(), pendingRead);
  pending({
    'NSE:FIRST': { instrument_token: 12345, last_price: 110, ohlc: { close: 100 }, timestamp: '2026-12-04 10:30:00' },
    'NSE:SECOND': { instrument_token: 98765, last_price: 200, ohlc: { close: 100 } },
  });
  assert.deepEqual(await pendingRead, { status: 'partial', quotes: [
    { instrument_token: 12345, last_price: 110, change_pct: 10, timestamp: '2026-12-04 10:30:00', fetchedAt: time },
  ] });
  assert.equal((await app.H.analyse({ token: 12345 })).data.quote, null);
  assert.deepEqual(await app.H.marketRefresh(), { status: 'unavailable', quotes: [] });
  const reconnect = app.H.marketRefresh();
  pending({
    'NSE:FIRST': { instrument_token: 12345, last_price: 120, ohlc: { close: 100 } },
    'NSE:SECOND': { instrument_token: 54321, last_price: 210 },
  });
  const recovered = await reconnect;
  assert.equal(recovered.status, 'updated');
  assert.equal(recovered.quotes[0].last_price, 120);
  assert.equal(recovered.quotes[1].change_pct, null);
});

test('Stock Study combines watchlists and manual symbols and saves broker history without submitting orders', async (t) => {
  const { Kite } = require('../../src/main/trading/kite');
  const { TickerConn } = require('../../src/main/trading/tickerConn');
  const timesync = require('../../src/main/trading/timesync');
  const time = Date.parse('2026-12-04T16:00:00+05:30');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-stock-study-'));
  const store = new Store(dir, null);
  const recent = { instrument_token: 12345, exchange: 'NSE', tradingsymbol: 'FIRST', instrument_type: 'EQ' };
  const manual = { instrument_token: 128083204, exchange: 'BSE', tradingsymbol: 'SECOND', instrument_type: 'EQ' };
  fs.writeFileSync(path.join(dir, 'trading-instruments.json'), JSON.stringify({ day: '2026-12-04', list: [recent, manual] }));
  store.writeJson('trading.json', { watchlists: [{ name: 'Main', items: [recent] }] });
  store.writeJson('trading-stock-study.json', { outcomes: { 'BSE:SECOND': [{
    session: '2026-12-04', at: Date.parse('2026-12-04T09:20:00+05:30'), side: 'BUY', band: 'Opening',
    exchange: 'BSE', reference: 100, atr: 4, tickSize: 0.05, status: 'pending',
  }] } });
  store.writeSecretJson('trading-secrets.bin', { apiKey: 'key', accessToken: 'token', expiresAt: time + 3600000 });
  t.mock.method(TickerConn.prototype, 'connect', () => {});
  t.mock.method(timesync, 'measure', async () => ({}));
  const reads = [];
  t.mock.method(Kite.prototype, 'historical', async (token, interval) => {
    reads.push([token, interval]);
    return interval === 'day' ? [['2026-12-04T00:00:00+05:30', 100, 108, 99, 104, 10000]] : [['2026-12-04T09:25:00+05:30', 100, 103, 100, 102, 100]];
  });
  const electron = {
    BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} },
    dialog: {}, Notification: Object.assign(function () { return { show() {} }; }, { isSupported: () => false }),
    session: {}, screen: {}, globalShortcut: {}, shell: {},
  };
  const app = createTrading({ store, electron, userData: dir, now: () => time, SMOKE: true });
  t.after(() => { app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  t.mock.method(app._internals.pro(), 'start', () => {});
  app.start();
  assert.deepEqual(app.H.studyStatus().rows.map((r) => r.item.tradingsymbol), ['FIRST']);
  assert.deepEqual(app.H.studyEdit({ symbol: manual }).rows.map((r) => r.item.tradingsymbol), ['SECOND', 'FIRST']);
  const refreshed = app.H.studyRefresh();
  assert.equal(refreshed.progress.running, true);
  await app.H.studyRefresh();
  const deadline = Date.now() + 5000;
  while (app.H.studyStatus().progress.running && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.equal(app.H.studyStatus().progress.running, false);
  assert.deepEqual(reads, [[manual.instrument_token, 'day'], [manual.instrument_token, '5minute'], [recent.instrument_token, 'day'], [recent.instrument_token, '5minute']]);
  assert.deepEqual(app.H.studyStatus().rows.map((r) => r.snapshot.close), [104, 104]);
  assert.equal(store.readJson('trading-stock-study.json', {}).studies['BSE:SECOND'][0].session, '2026-12-04');
  const evidence = app.H.studyResults({ symbol: manual });
  assert.equal(evidence.rows[0].status, 'target');
  assert.equal(evidence.groups[0].count, 1);
  assert.equal(evidence.groups[0].avgR, null);
  assert.equal(store.readJson('trading-stock-study.json', {}).outcomes['BSE:SECOND'][0].status, 'target');
  assert.deepEqual(await app.H.orders(), []);
  assert.deepEqual(app.H.studyEdit({ watchlists: false }).rows.map((r) => r.item.tradingsymbol), ['SECOND']);
});

test('daily CSV import persists and serves offline charts without feeding intraday history or signals', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-study-csv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir, null);
  const at = Date.parse('2026-12-04T16:00:00+05:30');
  const stock = { instrument_token: 12345, exchange: 'NSE', tradingsymbol: 'FIRST', instrument_type: 'EQ' };
  store.writeJson('trading.json', { watchlists: [{ name: 'Main', items: [stock] }] });
  const filePath = path.join(dir, 'daily.csv');
  let picked = { canceled: true, filePaths: [] };
  const electron = {
    BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} },
    dialog: { showOpenDialog: async () => picked }, Notification: Object.assign(function () {}, { isSupported: () => false }),
    session: {}, screen: {}, globalShortcut: {}, shell: {},
  };
  const openApp = () => {
    const app = createTrading({ store, electron, userData: dir, now: () => at, SMOKE: true });
    app._internals.useInstruments([stock]);
    return app;
  };
  const app = openApp();
  assert.deepEqual(await app.H.studyImport(), { canceled: true });
  picked = { canceled: false, filePaths: [filePath] };

  const baseline = Array.from({ length: 37 }, (_, day) => new Date(Date.UTC(2026, 9, 28 + day)))
    .filter((date) => date.getUTCDay() > 0 && date.getUTCDay() < 6)
    .map((date) => `${date.toISOString().slice(0, 10)},EQ,100,110,90,105,100,FIRST`);
  fs.writeFileSync(filePath, ['DATE,SERIES,OPEN,HIGH,LOW,CLOSE,VOLUME,SYMBOL',
    '04-Dec-2026,EQ,100,110,90,107,300,FIRST',
    '04-Dec-2026,EQ,100,110,90,108,250,FIRST',
    '07-Dec-2026,EQ,100,110,90,109,300,FIRST',
    '04-Dec-2026,EQ,100,110,90,109,300,OTHER',
    '04-Dec-2026,BE,100,110,90,109,300,FIRST',
    '04-Dec-2026,EQ,100,90,110,109,300,FIRST',
    '31-Nov-2026,EQ,100,110,90,109,300,FIRST',
    ...baseline].join('\r\n'));
  const result = await app.H.studyImport();
  assert.equal(result.symbols, 1);
  assert.equal(result.ignored, 5 + baseline.filter((row) => /2026-11-(10|24)/.test(row)).length);
  assert.equal(result.state.rows[0].snapshot.relativeVolume, 2.5);
  assert.equal(result.state.rows[0].snapshot.baselineSessions, 0);
  assert.equal(result.state.rows[0].live, null);
  assert.deepEqual(app.H.studyResults({ symbol: stock }).rows, []);

  const reopened = openApp();
  const chart = await reopened.H.chart({ token: stock.instrument_token });
  assert.equal(chart.source, 'CSV');
  assert.equal(chart.savedAt, at);
  assert.equal(chart.candles.at(-1).close, 108);
  assert.equal(chart.candles.at(-1).time, Date.UTC(2026, 11, 4) / 1000);
  await assert.rejects(reopened.H.chart({ token: stock.instrument_token, interval: '5minute' }), /Kite/);
  await assert.rejects(reopened.H.history({ token: stock.instrument_token, interval: 'day' }), /Kite/);

  fs.writeFileSync(filePath, 'TradDt,TckrSymb,SctySrs,OpnPric,HghPric,LwPric,ClsPric,TtlTradgVol\n2026-12-04,FIRST,EQ,100,110,90,109,400\n');
  const updated = await reopened.H.studyImport();
  assert.equal(updated.candles, 1);
  assert.equal(updated.state.rows[0].snapshot.relativeVolume, 4);
  assert.equal((await reopened.H.chart({ token: stock.instrument_token })).candles.length, chart.candles.length);

  fs.writeFileSync(filePath, 'Symbol,Date,Open,High,Low,Close,Volume\nOTHER,2026-12-04,100,110,90,105,200\n');
  await assert.rejects(reopened.H.studyImport(), /No completed-session candles matched/);
  assert.equal(openApp().H.studyStatus().rows[0].snapshot.close, 109);
});

test('stock research shares saved public evidence through the active AI provider and survives a feed outage', async (t) => {
  const { NewsService } = require('../../src/main/trading/newsHost');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-research-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir, null);
  const symbol = { exchange: 'NSE', tradingsymbol: 'ABC', instrument_token: 12345 };
  store.writeJson('trading.json', { watchlists: [{ name: 'Study', items: [symbol] }] });
  const at = Date.parse('2026-12-04T12:00:00+05:30');
  let offline = false;
  t.mock.method(NewsService.prototype, 'forSymbol', async () => {
    if (offline) throw new Error('offline');
    return { items: [{ title: 'Results published', source: 'NSE', official: true, ts: at }], errors: [] };
  });
  const app = createTrading({ store, electron: { ipcMain: {}, session: {}, screen: {} }, userData: dir, now: () => at,
    activeProvider: () => ({ name: 'test' }), providers: { chat: async (_provider, _key, messages) => {
      assert.match(messages[1].content, /Results published/);
      assert.match(messages[1].content, /unknown/);
      return { text: 'Research explained' };
    } } });
  assert.equal((await app.H.studyResearch({ symbol })).report.event, true);
  offline = true;
  assert.equal((await app.H.studyResearch({ symbol })).error, 'offline');
  assert.equal((await app.H.studyResearch({ symbol, explain: true })).ai.text, 'Research explained');
  assert.equal(store.readJson('stock-study-research.json', {})['NSE:ABC'].at, at);
});

test('pre-market manual preview holds a stock on an announced results day', async (t) => {
  const { NewsService } = require('../../src/main/trading/newsHost');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-order-preview-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir, null);
  const day = '2026-12-04';
  store.writeJson('trading.json', { tomorrow: { forDate: day, rows: [{ symbol: 'ABC', exchange: 'NSE', lv: {} }] } });
  t.mock.method(NewsService.prototype, 'forSymbol', async () => ({ items: [{ title: 'Quarterly results', source: 'NSE', category: 'results', eventDate: day }], errors: [] }));
  const app = createTrading({ store, electron: { ipcMain: {}, session: {}, screen: {} }, userData: dir, now: () => Date.parse(day + 'T08:00:00+05:30') });
  t.after(() => app.stop());
  const preview = await app.H.profitPlan({ symbols: 'NSE:ABC', reviewNews: true });
  assert.match(preview.newsReview[0].hold, /event|results/i);
  assert.equal(preview.newsReview[0].headlines[0].title, 'Quarterly results');
  assert.ok(preview.reviewId);
  assert.deepEqual(preview.candidates, []);
});

test('queued opening orders use the final news review before reaching execution', async (t) => {
  const { NewsService } = require('../../src/main/trading/newsHost');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-opening-review-'));
  const store = new Store(dir, null);
  const day = '2026-12-04';
  const open = Date.parse(day + 'T09:15:00+05:30');
  let at = open - 100000;
  const cases = {
    CLEAR: { items: [], errors: [] },
    EVENT: { items: [{ title: 'Results announced', category: 'results', eventDate: day }], errors: [] },
    OUTAGE: { items: [], errors: [{ source: 'NSE announcements' }] },
  };
  const pull = t.mock.method(NewsService.prototype, 'forSymbol', async ({ symbol }, options) => {
    assert.equal(options.force, true);
    return cases[symbol];
  });
  const app = createTrading({ store, electron: { ipcMain: {}, session: {}, screen: {} }, userData: dir, now: () => at });
  t.after(() => { app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { planner, exec, refreshOpeningNews, doActions } = app._internals;
  const sent = t.mock.method(exec, 'place', async () => ({ ok: true, order_id: 'paper-1' }));
  function arm(symbol, token) {
    const p = planner.create({ mode: 'local', exchange: 'NSE', tradingsymbol: symbol, instrument_token: token,
      side: 'BUY', product: 'MIS', qty: 1, checkOpeningNews: true, armedLive: false, notBefore: open,
      entry: { type: 'LIMIT', price: 100 }, stop: { trigger: 99 }, target: { price: 103 } });
    planner.arm(p.id);
    return p;
  }
  const plans = [arm('CLEAR', 1001), arm('EVENT', 1002), arm('OUTAGE', 1003)];
  refreshOpeningNews();
  refreshOpeningNews();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pull.mock.callCount(), 3);
  plans.push(arm('UNCHECKED', 1004));
  at = open;
  for (const p of plans) await doActions(planner.onTick({ instrument_token: p.instrument_token, last_price: 100 }));
  assert.equal(sent.mock.callCount(), 1);
  assert.equal(plans[0].state, 'entry_open');
  assert.match(plans[1].error, /results|event/i);
  assert.match(plans[2].error, /coverage incomplete/i);
  assert.match(plans[3].error, /did not finish/i);
});

test('plain-language profit goal creates a reviewed, single-use ticket without placing an order', async () => {
  const { TradeChat } = require('../../src/shared/trading/tradeChat');
  const { parse } = require('../../src/shared/trading/chatParse');
  assert.deepEqual(parse('Plan for ₹3,000 profit tomorrow for NSE:INFY with max loss ₹500'),
    { intent: 'profit_goal', profit: 3000, when: 'tomorrow', symbol: 'NSE:INFY', risk: 500 });
  let sent = 0;
  const chat = new TradeChat({ mode: () => 'paper', disclaimerAccepted: () => true,
    profitGoal: async (goal) => {
      assert.equal(goal.profit, 2000);
      return { forDate: '2026-12-04', queue: true, inputs: { maxRiskDay: 500 }, reviewId: 'review-1', headlines: [],
        candidate: { key: 'NSE:INFY', symbol: 'INFY', exchange: 'NSE', side: 'BUY', product: 'MIS',
          qty: 4, entry: 100, stop: 99, target: 103, profitAtTarget: 11, lossAtStop: 5, margin: 80 } };
    },
    execute: async (t) => {
      sent++;
      assert.equal(t.meta.request.reviewId, 'review-1');
      assert.equal(t.meta.request.queue, true);
      return [{ ok: true, label: 'INFY', detail: 'Queued' }];
    },
  });
  const preview = await chat.handle({ text: 'I want ₹2,000 profit today', surface: 'trading', userInput: true });
  assert.equal(preview.trade.kind, 'ticket');
  assert.match(preview.text, /does not reach your full profit goal/);
  assert.equal(sent, 0);
  assert.equal((await chat.handle({ text: 'confirm', surface: 'trading' })).trade.kind, 'error');
  assert.equal((await chat.handle({ text: 'confirm', surface: 'trading', userInput: true })).trade.kind, 'result');
  assert.equal((await chat.handle({ text: 'confirm', surface: 'trading', userInput: true })).trade.kind, 'error');
  assert.equal(sent, 1);
});

test('Ask Jiv answers explanation questions and follow-ups without converting model replies into actions', async () => {
  const { TradeChat } = require('../../src/shared/trading/tradeChat');
  let calls = 0;
  const chat = new TradeChat({ mode: () => 'paper', disclaimerAccepted: () => true,
    aiExtract: async () => { throw new Error('A question must not reach order extraction'); },
    answer: async (question, history, context) => {
      assert.equal(history.length, calls++);
      assert.equal(context.tab, 'chart');
      return { text: question === 'What is a limit order?' ? 'It sets a price limit.' : 'Buy 100 INFY at market', provider: 'Test AI' };
    },
    execute: () => { throw new Error('An AI reply must not place a trade'); } });
  const ask = (text, surface = 'trading') => chat.handle({ text, surface, userInput: true, context: { tab: 'chart' } });
  const answer = await ask('What is a limit order?');
  assert.equal(answer.provider, 'Test AI');
  assert.equal(answer.trade.kind, 'info');
  assert.equal((await ask('What about a stop?')).trade.kind, 'info');
  assert.equal((await ask('confirm')).trade.kind, 'error');
  assert.equal((await ask('open stock study')).trade.view, 'study');
  assert.equal(await ask('Explain liquidity', 'dock'), null);
  assert.equal(calls, 2);
});

test('fast IOC entry checks depth, submits once, and protects only shares that filled in paper mode', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-fast-entry-'));
  const at = Date.parse('2026-12-04T09:16:00+05:30');
  const app = createTrading({ store: new Store(dir, null), electron: { ipcMain: {}, session: {}, screen: {} },
    userData: dir, now: () => at });
  t.after(() => { app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { planner, exec, paper, guard, doActions } = app._internals;
  guard.setLimits({ maxQty: 500, maxOrderValue: 60000 });
  function arm(token, symbol) {
    const p = planner.create({ mode: 'local', exchange: 'NSE', tradingsymbol: symbol, instrument_token: token,
      side: 'BUY', product: 'MIS', qty: 500, armedLive: false, fastEntry: { maxSpreadPct: 0.35 },
      entry: { type: 'LIMIT', price: 100 }, stop: { trigger: 99 }, target: { price: 103 } });
    planner.arm(p.id);
    return p;
  }
  const p = arm(1000, 'LIMITED');
  const depth = { buy: [{ price: 99.9, quantity: 600 }], sell: [{ price: 100, quantity: 200 }, { price: 100.05, quantity: 300 }] };
  const tick = { instrument_token: 1000, last_price: 100, recv_ts: at, depth };
  paper.setTick('NSE:LIMITED', tick);
  const actions = planner.onTick(tick);
  assert.equal(actions[0].order.validity, 'IOC');
  assert.match(actions[0].order.tag, /^jivfast[a-f0-9]{12}$/);
  assert.deepEqual(planner.onTick(tick), []);
  await doActions(actions);
  assert.equal(p.filledQty, 200);
  assert.equal(paper.orders().find((o) => o.order_id === p.orders.entry).status, 'CANCELLED');
  assert.equal(p.state, 'protected');
  assert.equal(paper.orders().find((o) => o.order_id === p.orders.sl).quantity, 200);
  assert.equal(paper.orders().find((o) => o.order_id === p.orders.target).quantity, 200);
  assert.equal(p.timings.tickToSend, 0);
  assert.equal(p.timings.fillToStopSend, 0);

  const gap = arm(1001, 'GAP');
  const gapActs = planner.onTick({ ...tick, instrument_token: 1001, depth: { ...depth, sell: [{ price: 100.1, quantity: 500 }] } });
  assert.equal(gapActs[0].op, 'alert');
  assert.match(gap.error, /beyond your limit/);
  const stale = arm(1002, 'STALE');
  planner.onTick({ ...tick, instrument_token: 1002, recv_ts: at - 3000 });
  assert.match(stale.error, /stale/);
  const unknown = arm(1003, 'UNKNOWN');
  const send = t.mock.method(exec, 'place', async () => ({ ok: false, ambiguous: true }));
  await doActions(planner.onTick({ ...tick, instrument_token: 1003 }));
  assert.equal(unknown.state, 'entry_unknown');
  assert.deepEqual(planner.onTick({ ...tick, instrument_token: 1003 }), []);
  assert.equal(send.mock.callCount(), 1);
});
