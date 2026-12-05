'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { marketBrief, briefCommentary } = require('../../src/shared/trading/marketBrief');

const at = Date.parse('2026-12-04T10:12:00+05:30');
const seconds = (text) => Date.parse(text + '+05:30') / 1000;
const bar = (time, close, volume = 1) => ({ time, open: close, high: close, low: close, close, volume });
const input = { instrument: { exchange: 'NSE', tradingsymbol: 'TEST' }, at, session: { label: 'Market open' }, daily: [], intraday: [] };

test('brief marks stale or untimed quotes and preserves their actual exchange and trade times', () => {
  const tick = { last_price: 100, exchange_timestamp: at - 120000, last_trade_time: at - 180000 };
  const r = marketBrief({ ...input, tick });
  assert.deepEqual(r.quote, { price: 100, timestamp: at - 120000, lastTrade: at - 180000, status: 'Older than one minute' });
  assert.equal(marketBrief({ ...input, tick: { last_price: 100 } }).quote.status, 'Time unavailable');
  assert.equal(marketBrief(input).daily, null);
});

test('intraday indicators exclude unfinished bars and earlier sessions', () => {
  const yesterday = seconds('2026-12-03T13:00:00');
  const today = seconds('2026-12-04T10:00:00');
  const intraday = [...Array.from({ length: 15 }, (_, i) => bar(yesterday + i * 300, 300)),
    bar(today, 100), bar(today + 300, 110), bar(today + 600, 500)];
  const r = marketBrief({ ...input, intraday, daily: [bar(yesterday, 140)] });
  assert.equal(r.daily.date, '2026-12-03');
  assert.equal(r.daily.sma20, null);
  assert.equal(r.intraday.date, '2026-12-04');
  assert.equal(r.intraday.count, 2);
  assert.equal(r.intraday.rsi14, null);
  assert.equal(r.intraday.vwap, 105);
  assert.equal(r.intraday.through, (today + 600) * 1000);
});

test('commentary must be concise text without numeric figures', () => {
  assert.equal(briefCommentary(' Momentum has strengthened. '), 'Momentum has strengthened.');
  assert.equal(briefCommentary('The price could rise 10%.'), '');
  assert.equal(briefCommentary(''), '');
});
