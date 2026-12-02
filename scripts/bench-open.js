'use strict';
/**
 * v0.13 opening-speed bench against the local MOCK Kite and the paper engine – no real orders, no real keys.
 *  1. fire jitter: the open queue's coarse timer + event-loop spin vs the target instant (09:15:00.000 stand-in)
 *  2. place latency: REST POST /orders to the mock over a pre-warmed keep-alive TLS connection (mock RTT configurable)
 *  3. fill → exit legs: Quick scalp target LIMIT + SL-M sent after the entry fill (paper, in-process)
 *  4. failover switch: entry REJECTED (margin) → backup entry sent (paper, in-process)
 *
 *   node scripts/bench-open.js [--runs 20] [--rtt 0-0] [--out bench-open.json]
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const { startMockKite } = require('./mock-kite');
const { Kite } = require('../src/main/trading/kite');
const { OpenQueue } = require('../src/shared/trading/openQueue');
const Q = require('../src/shared/trading/scalp');
const qa = require('../src/shared/trading/qaFaults');
const { Executor } = require('../src/main/trading/executor');
const { PaperBroker } = require('../src/shared/trading/paperBroker');
const { RiskGuard } = require('../src/shared/trading/riskGuard');
const { createDesk } = require('../src/main/trading/desk');
const market = require('../src/shared/trading/market');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const RUNS = Number(arg('runs', 20)); const RTT = String(arg('rtt', '0-0')).split('-').map(Number); const OUT = arg('out', '');
const hr = () => Number(process.hrtime.bigint()) / 1e6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = (xs) => { const s = xs.slice().sort((a, b) => a - b); const q = (p) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; const r3 = (x) => Math.round(x * 1000) / 1000; return { n: s.length, min: r3(s[0]), p50: r3(q(0.5)), p90: r3(q(0.9)), max: r3(s[s.length - 1]) }; };

async function fireJitter() {
  const out = [];
  for (let i = 0; i < RUNS; i++) {
    await new Promise((done) => {
      const at = Date.now() + 120; const q = new OpenQueue({ fire: async () => { const t = Date.now(); const frac = performance.timeOrigin + performance.now(); out.push(frac - at); q.stop(); done(t); return { ok: true, order_id: 'x' }; } });
      q.add({ order: { tradingsymbol: 'SAIL', exchange: 'NSE', transaction_type: 'BUY', quantity: 1, order_type: 'LIMIT', price: 164, product: 'MIS' }, at });
    });
  }
  return stats(out);
}
async function placeLatency() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivbench-'));
  const mk = await startMockKite({ port: 0, wsPort: 0, rtt: RTT, fillMs: [0, 0], dir, seed: false, ticks: false, openAt: 0 });
  const k = new Kite({ apiKey: mk.MOCK.apiKey, accessToken: mk.MOCK.accessToken, root: mk.root, ca: mk.ca });
  market.setQaMarketOpen(true);
  try {
    await k.call('GET', '/user/profile').catch(() => null); // pre-warm (as the queue does ~1.5 s before 09:15)
    const xs = [];
    for (let i = 0; i < RUNS; i++) { const t0 = hr(); await k.placeOrder('regular', { exchange: 'NSE', tradingsymbol: 'SAIL', transaction_type: 'BUY', quantity: 1, order_type: 'LIMIT', price: 164, product: 'MIS', tag: 'bench' + i }); xs.push(hr() - t0); await sleep(110); }
    return stats(xs);
  } finally { k.destroy(); await mk.close(); market.setQaMarketOpen(null); }
}
function rig(faults) {
  market.setQaMarketOpen(true);
  const guard = new RiskGuard({ maxQty: 5000, maxOrderValue: 5e6, maxOrdersPerDay: 5000 });
  const paper = new PaperBroker({ faults: faults ? (o) => qa.faultFor(o) : null }); let sc = null;
  const exec = new Executor({ guard, paper, onUpdate: (u, t) => { if (sc) sc.onOrderUpdate(u, u.tag || (t && t.order && t.order.tag)); } });
  const desk = createDesk({ exec, guard, paper });
  const px = { SAIL: 164, SBIN: 812.35, TCS: 3120.4 }; for (const [k, v] of Object.entries(px)) paper.setTick('NSE:' + k, { last_price: v });
  sc = new Q.Scalper({ place: (o, { exit, role, scalpId, ltp }) => desk.placePaced(o, { source: 'scalp', exit, ltp, meta: { scalpId, role } }), cancel: (id) => exec.cancel(id), quote: (ex, s) => ({ ltp: paper.ltp.get('NSE:' + s), tickSize: s === 'SAIL' ? 0.01 : 0.05, lot: 1, tick: { last_price: paper.ltp.get('NSE:' + s), ohlc: {} } }) });
  return { sc, paper };
}
async function fillToExit() {
  const xs = []; const acks = [];
  for (let i = 0; i < RUNS; i++) { const r = rig(false); const s = r.sc.add({ tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5, side: 'BUY' }); await r.sc.start(s.id); await sleep(2); const v = r.sc.get(s.id); if (v.cur && v.cur.latency) { xs.push(v.cur.latency.fillToSentMs); if (v.cur.latency.fillToAckMs != null) acks.push(v.cur.latency.fillToAckMs); } await sleep(150); }
  return { sent: stats(xs), acked: acks.length ? stats(acks) : null };
}
async function switchTime() {
  // TCS margin-reject fault → SAIL 1000 (≤ the primary's ₹500 stop and above break-even). The old SBIN backup at 50 shares was below
  // break-even, so no switch was ever sampled.
  const xs = [];
  for (let i = 0; i < RUNS; i++) { const r = rig(true); const s = r.sc.add({ tradingsymbol: 'TCS', tick: 0.05, qty: 1000, profit: 0.5, sl: 0.5, side: 'BUY', backups: [{ tradingsymbol: 'SAIL', tick: 0.01 }] }); await r.sc.start(s.id); await sleep(2); const v = r.sc.get(s.id); if (v.switches[0] && v.switches[0].switchMs != null) xs.push(v.switches[0].switchMs); await sleep(150); }
  if (!xs.length) throw new Error('failover bench: no switch was sampled – the backup was skipped; fix the scenario');
  return stats(xs);
}
(async () => {
  const keep = setInterval(() => {}, 1000); // the open queue's timers are unref'd
  const res = { at: new Date().toISOString(), node: process.version, runs: RUNS, rtt: RTT };
  res.fireJitterMs = await fireJitter();
  res.placeLatencyMs = await placeLatency();
  res.fillToExitMs = await fillToExit();
  res.failoverSwitchMs = await switchTime();
  console.log(JSON.stringify(res, null, 2));
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(res, null, 2));
  clearInterval(keep); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
