'use strict';
const charges = require('./charges');

function executionReview(orders, references, date) {
  const rows = [];
  const seen = new Set();
  const deliverySales = new Set();
  for (const o of orders) {
    const id = String(o.order_id || '');
    const qty = Number(o.filled_quantity);
    const actual = Number(o.average_price);
    const stamp = o.exchange_update_timestamp || o.order_timestamp || '';
    if (!id || seen.has(id) || String(stamp).slice(0, 10) !== date || !(qty > 0 && actual > 0) || !['BUY', 'SELL'].includes(o.transaction_type)) continue;
    seen.add(id);
    const buy = o.transaction_type === 'BUY';
    const expected = Number(references.get(id)) || null;
    const slip = expected > 0 ? (actual - expected) * qty * (buy ? 1 : -1) : null;
    let fees = null;
    if (['NSE', 'BSE'].includes(o.exchange) && ['MIS', 'CNC'].includes(o.product)) {
      const segment = charges.segmentFor(o.exchange, o.product);
      const cost = charges.calc({ segment, exchange: o.exchange, qty, [buy ? 'buy' : 'sell']: actual });
      const dpKey = o.tradingsymbol;
      fees = cost.total - (cost.dp && deliverySales.has(dpKey) ? cost.dp : 0);
      if (cost.dp) deliverySales.add(dpKey);
    }
    rows.push({ symbol: o.tradingsymbol, side: o.transaction_type, qty, requested: o.quantity, actual, expected, slip, fees });
  }
  return rows;
}
module.exports = { executionReview };
