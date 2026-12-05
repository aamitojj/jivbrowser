'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const study = require('../../src/shared/trading/stockStudy');

const stamp = (day, time) => Date.parse(day + 'T' + time + ':00+05:30');
const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07'];
const daily = days.map((d, i) => ({ time: stamp(d, '00:00') / 1000, open: 100, high: 110, low: 95, close: 100 + i, volume: 750 }));
function candles(day, count, volume) {
  return Array.from({ length: count }, (_, i) => ({ time: stamp(day, '09:15') / 1000 + i * 300, volume }));
}

test('studies the latest completed trading session, skipping current incomplete data and weekends', () => {
  assert.equal(study.lastCompletedSession(stamp('2026-12-05', '15:45')), '2026-12-04');
  assert.equal(study.lastCompletedSession(stamp('2026-12-07', '10:00')), '2026-12-04');
  assert.equal(study.lastCompletedSession(stamp('2026-12-07', '15:45')), '2026-12-07');
  assert.equal(study.summarize(daily.slice(0, 3), [], '2026-12-04'), null);
  assert.equal(study.summarize(daily, [], '2026-12-04').close, 103);
});

test('compares fresh exchange volume to the same time in complete historic sessions', () => {
  const intraday = [...days.slice(0, 3).flatMap((d) => candles(d, 75, 10)), ...candles(days[3], 2, 999), ...candles(days[4], 75, 999)];
  const result = study.summarize(daily, intraday, '2026-12-04');
  assert.equal(result.baselineSessions, 3);
  assert.deepEqual(result.cumulative.slice(0, 3), [0, 10, 20]);
  const now = stamp('2026-12-07', '09:25');
  const tick = { exchange_timestamp: now, last_price: 112, volume_traded: 40 };
  assert.deepEqual(study.observe(result, tick, now), { at: now, price: 112, volumePace: 2, range: 'Above prior high' });
  assert.equal(study.observe(result, { ...tick, exchange_timestamp: now - 31000 }, now), null);
  assert.equal(study.observe({ ...result, session: '2026-12-03' }, tick, now), null);
  assert.equal(study.observe(result, { ...tick, exchange_timestamp: stamp('2026-12-07', '15:35') }, stamp('2026-12-07', '15:35')), null);
  assert.deepEqual(study.summarize(daily, candles(days[0], 75, 10), '2026-12-04').cumulative, []);
});

test('next-session selection compares relative volume across share prices using only completed data', () => {
  const { volumeCandidate } = require('../../src/shared/trading/tomorrow');
  const inst = { exchange: 'NSE', tradingsymbol: 'TEST' };
  for (const price of [5, 50, 5000]) {
    const candles = Array.from({ length: 22 }, (_, i) => ({ time: Date.UTC(2026, 10, 1 + i) / 1000,
      close: price * (i >= 20 ? 1.01 : 1), volume: i === 20 ? 250 : 100 }));
    assert.equal(volumeCandidate(inst, candles, '2026-11-21').relativeVolume, 2.5);
    assert.equal(volumeCandidate(inst, candles, '2026-11-23'), null);
    assert.equal(volumeCandidate(inst, candles.slice(2), '2026-11-21'), null);
  }
});

test('automation requires volume above both baselines and handles unordered or duplicate session data', () => {
  const { volumeCandidate } = require('../../src/shared/trading/tomorrow');
  const inst = { exchange: 'NSE', tradingsymbol: 'TEST' };
  const bars = Array.from({ length: 21 }, (_, i) => ({ time: Date.UTC(2026, 10, i + 1) / 1000, close: i === 20 ? 101 : 100, volume: i < 10 ? 100 : 200 }));
  const pick = (rows) => volumeCandidate(inst, rows, '2026-11-21');
  assert.equal(pick(bars), null);
  bars[20].volume = 300;
  assert.equal(pick([...bars].reverse()).recentVolume, 1.5);
  assert.equal(pick([...bars, bars[20]]), null);
  assert.equal(pick([{ ...bars[0], volume: 0 }, ...bars.slice(1)]), null);
});
