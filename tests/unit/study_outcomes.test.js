'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const outcomes = require('../../src/shared/trading/studyOutcomes');

const stamp = (s) => Date.parse('2026-12-07T' + s + ':00+05:30');
const candle = (s, open, high, low, close = open) => ({ time: stamp(s) / 1000, open, high, low, close });
const add = (side, time = '09:20') => outcomes.capture({ atr: 4 }, {
  at: stamp(time), range: side === 'BUY' ? 'Above prior high' : 'Below prior low', price: 100, volumePace: 1.6,
}, { exchange: 'NSE', tick_size: 0.05 });

test('records the first observed qualifying signal per day and direction', () => {
  const first = add('BUY');
  const one = outcomes.append([], first);
  assert.equal(outcomes.append(one, add('BUY', '11:00')), one);
  const all = outcomes.append(one, add('SELL', '13:35'));
  assert.deepEqual(all.map((x) => [x.side, x.band]), [['BUY', 'Opening'], ['SELL', 'Afternoon']]);
  assert.equal(outcomes.capture({ atr: 4 }, { price: 100, range: 'Inside prior range' }, {}), null);
});

test('enters strictly after the signal bar and scores target after fees and adverse slippage', () => {
  const signal = add('BUY');
  const [out] = outcomes.review([signal], [candle('09:20', 100, 200, 50), candle('09:25', 100, 103, 100)], '2026-12-07');
  assert.equal(out.status, 'target');
  assert.equal(out.entryAt, stamp('09:25'));
  assert.equal(out.entry, 100.05);
  assert.equal(out.exitAt, stamp('09:30'));
  assert.ok(out.fees > 0 && out.net > 0 && out.netR < 2);
  assert.equal(outcomes.review([out], [], '2026-12-07')[0], out);
  assert.equal(outcomes.review([signal], [], '2026-12-04')[0], signal);
});

test('keeps dual-hit or missing data out of scores and uses gap-open fills for a stop', () => {
  const signal = add('SELL');
  const [ambiguous] = outcomes.review([signal], [candle('09:25', 100, 104, 96)], '2026-12-07');
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.netR, undefined);
  const [gap] = outcomes.review([signal], [candle('09:25', 100, 100.1, 99.8), candle('09:30', 105, 106, 104)], '2026-12-07');
  assert.equal(gap.status, 'stop');
  assert.ok(gap.exit > 105 && gap.netR < -1);
  assert.equal(outcomes.review([signal], [candle('09:30', 100, 104, 96)], '2026-12-07')[0].status, 'pending');
  assert.equal(outcomes.review([signal], [], '2026-12-24')[0].status, 'missing');
  assert.equal(outcomes.review([add('BUY', '15:25')], [], '2026-12-07')[0].status, 'no-entry');
});

test('ends a late trade at session close and requires enough resolved samples to rank', () => {
  const [out] = outcomes.review([add('BUY', '15:20')], [candle('15:25', 100, 100.15, 99.9, 100.1)], '2026-12-07');
  assert.equal(out.status, 'timeout');
  assert.equal(out.exitAt, stamp('15:30'));
  assert.equal(outcomes.summarize([out, { status: 'ambiguous' }]).avgR, null);
  const sample = Array.from({ length: outcomes.MIN_SAMPLE }, () => out);
  assert.equal(outcomes.summarize(sample).avgR, out.netR);
});
