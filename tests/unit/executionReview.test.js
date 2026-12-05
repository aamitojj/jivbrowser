'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { executionReview } = require('../../src/shared/trading/executionReview');
test('review uses filled quantities, signed side and one row per order and session', () => {
  const order = { order_id: 'a', tradingsymbol: 'TEST', order_timestamp: '2026-12-04 10:00:00', filled_quantity: 3, quantity: 6, average_price: 102, transaction_type: 'BUY', exchange: 'NSE', product: 'MIS' };
  const refs = new Map([['a', 100], ['b', 100]]);
  const rows = executionReview([order, order, { ...order, order_id: 'b', transaction_type: 'SELL' }, { ...order, order_id: 'c', filled_quantity: 0 }], refs, '2026-12-04');
  assert.deepEqual(rows.map((x) => x.slip), [6, -6]);
  assert.ok(rows[0].fees > 0);
  assert.equal(executionReview([order], refs, '2026-12-03').length, 0);
  assert.equal(executionReview([order], new Map(), '2026-12-04')[0].slip, null);
});
