'use strict';
/**
 * v0.13 QA scenario for the simulated opening (local mock Kite + PAPER in an unpackaged QA build only – never in a
 * packaged app): pre-open auction data per symbol and broker faults that exercise the backup-trade failover.
 *
 *  - PREOPEN: gap of the indicative equilibrium price (IEP) vs yesterday's close and the buy/sell quantity ratio.
 *  - FAULTS:  'margin' / 'circuit' / 'freeze' rejects with Zerodha's real wording, or a slow fill (a LIMIT entry that
 *             does not fill for slowFillMs). Applied to entry orders only (exits are never faulted).
 * The texts mirror what Kite returns in the order postback `status_message` (support.zerodha.com, Kite Connect docs).
 */
const PREOPEN = Object.freeze({
  SAIL: { gapPct: 0.45, ratio: 1.5 }, SBIN: { gapPct: 0.35, ratio: 1.3 }, INFY: { gapPct: -0.9, ratio: 0.6 }, RELIANCE: { gapPct: 2.8, ratio: 2.2 },
  TCS: { gapPct: -0.2, ratio: 1.0 }, HDFCBANK: { gapPct: 0.3, ratio: 1.1 }, BHARTIARTL: { gapPct: -0.4, ratio: 0.8 },
});
const FAULTS = Object.freeze({ TCS: { reject: 'margin' }, HDFCBANK: { reject: 'circuit' }, BHARTIARTL: { slowFillMs: 30000 } });

const r2 = (x) => Math.round(x * 100) / 100;
function rejectText(kind, { price = 0, qty = 0, side = 'BUY' } = {}) {
  const need = r2(price * qty * 0.2 + 1500.75); const have = r2(Math.max(0, need * 0.42));
  if (kind === 'margin') return `Insufficient funds. Required margin is ${need.toFixed(2)} but available margin is ${have.toFixed(2)}. Check the orderbook for open orders.`;
  if (kind === 'circuit') return side === 'BUY' ? `Your order price is higher than the current upper circuit limit of ${r2(price * 0.995).toFixed(2)}. Place an order within the daily range.` : `Your order price is lower than the current lower circuit limit of ${r2(price * 1.005).toFixed(2)}. Place an order within the daily range.`;
  if (kind === 'freeze') return 'Quantity exceeds the freeze limit. Split the order into smaller quantities (freeze limit for this script).';
  return 'RMS: order rejected.';
}
const isExit = (o) => /^SL/.test(String(o.order_type || '')) || /exit|tgt|stop/i.test(String(o.role || ''));
/** Decide the fault for one order: null | { reject: text } | { slowFillMs }. */
function faultFor(o, table = FAULTS) {
  if (!o || isExit(o)) return null; const f = table[String(o.tradingsymbol || '').toUpperCase()]; if (!f) return null;
  if (f.reject) return { reject: rejectText(f.reject, { price: Number(o.price) || Number(o.ltp) || 0, qty: Number(o.quantity) || 0, side: o.transaction_type }), kind: f.reject };
  if (f.slowFillMs) return { slowFillMs: f.slowFillMs };
  return null;
}
/** IEP from yesterday's close and the gap, on the tick. */
function iepOf(prevClose, sym, tick = 0.05, table = PREOPEN) { const p = table[sym]; if (!p) return prevClose; return Math.round((prevClose * (1 + p.gapPct / 100)) / tick) * tick; }
function qtys(sym, table = PREOPEN, base = 50000) { const p = table[sym]; const r = p ? p.ratio : 1; return { buy: Math.round(base * Math.sqrt(r)), sell: Math.round(base / Math.sqrt(r)) }; }
module.exports = { PREOPEN, FAULTS, rejectText, faultFor, iepOf, qtys };
