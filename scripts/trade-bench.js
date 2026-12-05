'use strict';
/**
 * Jiv Trade latency benchmark against the local MOCK Kite (scripts/mock-kite.js) – no real orders, no real keys.
 * Measures machine time from the user's click (IPC arrives in main) to what the user sees, BEFORE (v0.10.0
 * code paths, reproduced faithfully below) vs AFTER (v0.11.0 desk / optimistic UI). Human think time
 * (2nd click, confirm dialogs) is excluded and listed separately.
 *
 *   node scripts/trade-bench.js [--runs 7] [--rtt 20-60] [--out /workspace/out/jiv-v0110-bench] [--skip-idle]
 */
const fs = require('fs');
const path = require('path');
const { startMockKite } = require('./mock-kite');
const { Kite } = require('../src/main/trading/kite');
const { Executor } = require('../src/main/trading/executor');
const { TickerConn } = require('../src/main/trading/tickerConn');
const { RiskGuard } = require('../src/shared/trading/riskGuard');
const { PaperBroker } = require('../src/shared/trading/paperBroker');
const { createDesk } = require('../src/main/trading/desk');
const market = require('../src/shared/trading/market');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const RUNS = Number(arg('runs', 7)); const RTT = String(arg('rtt', '20-60')).split('-').map(Number); const OUT = arg('out', '/workspace/out/jiv-v0110-bench');
const SKIP_IDLE = process.argv.includes('--skip-idle');
const ONLY = arg('only', ''); const want = (n) => !ONLY || ONLY.split(',').includes(String(n));
// a Wednesday 11:00 IST: the market-hours logic (regular vs AMO variety) must see an open market
const OPEN_TIME = Date.UTC(2026, 10, 18, 5, 30, 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000; // ms, sub-ms precision
const med = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const p90 = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(0.9 * s.length) - 1)] : null; };
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

async function main() {
  const mock = await startMockKite({ rtt: RTT, keepAliveMs: 15000, seed: false, ticks: false, dir: '/tmp/jiv-mock-kite-bench' });
  const { MOCK } = mock;
  const kite = new Kite({ apiKey: MOCK.apiKey, accessToken: MOCK.accessToken, root: mock.root, ca: mock.ca });
  // v0.10.0 Kite client throttle (min gap between calls of a bucket), for the BEFORE read paths
  class LegacyKite extends Kite { async throttle(bucket, minGapMs) { if (!minGapMs) return; this.gaps = this.gaps || {}; const last = this.gaps[bucket] || 0; const wait = last + minGapMs - this.now(); this.gaps[bucket] = Math.max(this.now(), last + minGapMs); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); } }
  const lk = new LegacyKite({ apiKey: MOCK.apiKey, accessToken: MOCK.accessToken, root: mock.root, ca: mock.ca }); await lk.warmMany(2);
  const guard = new RiskGuard({ marketHoursOnly: false, maxQty: 100000, maxOrderValue: 1e9, maxOrdersPerDay: 4000, maxPerMin: 300, maxDailyLoss: 0, dupWindowMs: 0 });
  const waiters = new Map(); // order_id -> [{statuses, resolve}]
  const exec = new Executor({ guard, paper: new PaperBroker(), kite: () => kite, mode: () => 'live', now: () => Date.now(), onUpdate: (u) => { const w = waiters.get(String(u.order_id)) || []; for (const x of w.slice()) if (x.statuses.includes(u.status)) { x.resolve(now()); w.splice(w.indexOf(x), 1); } } });
  const statusAt = new Map(); // "id:STATUS" -> first time seen
  const seen = new Map(); // order_id -> last status from WS (orders not placed through exec)
  const ticker = new TickerConn({ apiKey: MOCK.apiKey, accessToken: MOCK.accessToken, url: mock.ws, onText: (m) => { if (m.type === 'order') { seen.set(String(m.data.order_id), m.data.status); if (!statusAt.has(m.data.order_id + ':' + m.data.status)) statusAt.set(m.data.order_id + ':' + m.data.status, now()); exec.onKiteOrder(m.data); const w = waiters.get(String(m.data.order_id)) || []; for (const x of w.slice()) if (x.statuses.includes(m.data.status)) { x.resolve(now()); w.splice(w.indexOf(x), 1); } } }, onTicks: (ts) => onTicks(ts) });
  let tickHook = null; const onTicks = (ts) => { if (tickHook) tickHook(ts); };
  ticker.subscribe([738561, 408065, 2953217, 779521, 341249, 2714625], 'quote'); ticker.connect();
  const waitFor = (id, statuses, timeout = 3000) => new Promise((resolve) => { for (const st of statuses) if (statusAt.has(id + ':' + st)) return resolve(statusAt.get(id + ':' + st)); const t = setTimeout(() => resolve(null), timeout); const l = waiters.get(String(id)) || []; l.push({ statuses, resolve: (v) => { clearTimeout(t); resolve(v); } }); waiters.set(String(id), l); });
  while (ticker.state !== 'connected') await sleep(20);
  await kite.warmMany(4);
  const desk = createDesk({ exec, guard, paper: new PaperBroker(), kite: () => kite, live: () => true, now: () => Date.now(), marketNow: () => OPEN_TIME, marketProtection: () => -1, ltpOf: (ex, s2) => ltp(s2) });
  let qn = 1; const order = (sym = 'INFY', side = 'BUY', type = 'MARKET', extra = {}) => ({ exchange: 'NSE', tradingsymbol: sym, transaction_type: side, quantity: (qn = (qn % 50) + 1), product: 'MIS', order_type: type, validity: 'DAY', tag: 'bench', ...(type === 'MARKET' ? { market_protection: -1 } : {}), ...extra });
  const ltp = (sym) => mock.state.ltp.get(mock.INSTRUMENTS.find((i) => i.tradingsymbol === sym).instrument_token);
  const results = [];
  const record = (action, variant, xs, note = '') => { results.push({ action, variant, n: xs.length, median: r1(med(xs)), p90: r1(p90(xs)), min: r1(Math.min(...xs)), note }); console.log(`${action.padEnd(34)} ${variant.padEnd(7)} median ${String(r1(med(xs))).padStart(7)} ms  p90 ${String(r1(p90(xs))).padStart(7)} ms  (n=${xs.length}) ${note}`); };
  const rest = () => sleep(1100); // keep the guard/rate windows clean between runs

  // ---------- 1) place a MARKET order (warm socket) ----------
  if (want(1)) { const ack = { before: [], after: [] }; const shown = { before: [], after: [] };
    for (let i = 0; i < RUNS; i++) {
      for (const v of ['before', 'after']) {
        const t0 = now(); const r = await exec.place(order(), { variety: 'regular', source: 'manual', ltp: ltp('INFY') }); const tAck = now(); if (!r.ok) throw new Error('place ' + r.reason);
        const tFill = await waitFor(r.order_id, ['COMPLETE']); if (tFill == null) throw new Error('no fill postback');
        ack[v].push(tAck - t0);
        // before: trd:order → Orders tab render() → GET /orders → row shows COMPLETE. after: optimistic blotter updates straight from the WS postback.
        if (v === 'before') { await lk.orders(); shown.before.push(now() - t0); } else shown.after.push(tFill - t0);
        await rest();
      }
    }
    record('Place MARKET → ack ("Placed in N ms")', 'before', ack.before); record('Place MARKET → ack ("Placed in N ms")', 'after', ack.after);
    record('Place MARKET → fill shown', 'before', shown.before, 'fill via WS, then Orders tab re-fetches /orders'); record('Place MARKET → fill shown', 'after', shown.after, 'WS postback updates the row directly');
  }

  // ---------- 2) cancel an open LIMIT order ----------
  if (want(2)) { const xs = { before: [], after: [] };
    for (let i = 0; i < RUNS; i++) for (const v of ['before', 'after']) {
      const r = await exec.place(order('TCS', 'BUY', 'LIMIT', { price: Math.round(ltp('TCS') * 0.9 * 10) / 10 }), { variety: 'regular' }); await waitFor(r.order_id, ['OPEN'], 500);
      const t0 = now(); await exec.cancel(r.order_id);
      if (v === 'before') { await lk.orders(); xs.before.push(now() - t0); } else xs.after.push(now() - t0); // before: render() → GET /orders
      await rest();
    }
    record('Cancel open order → shown cancelled', 'before', xs.before, 'DELETE, then render() re-fetches /orders'); record('Cancel open order → shown cancelled', 'after', xs.after, 'DELETE ack updates the row (WS confirms)');
  }

  // ---------- 3) modify price of an open LIMIT order ----------
  if (want(3)) { const xs = { before: [], after: [] };
    for (let i = 0; i < RUNS; i++) for (const v of ['before', 'after']) {
      const px = Math.round(ltp('HDFCBANK') * 0.9 * 10) / 10; const r = await exec.place(order('HDFCBANK', 'BUY', 'LIMIT', { price: px }), { variety: 'regular' }); await waitFor(r.order_id, ['OPEN'], 500);
      const t0 = now();
      if (v === 'before') { // v0.10.0 had no Modify in the UI: cancel, then place a new order, then the Orders tab re-fetches
        await exec.cancel(r.order_id); const r2 = await exec.place(order('HDFCBANK', 'BUY', 'LIMIT', { price: Math.round((px + 0.5) * 10) / 10 }), { variety: 'regular' }); await lk.orders(); xs.before.push(now() - t0); await exec.cancel(r2.order_id).catch(() => {});
      } else { const m = await exec.modify(r.order_id, { price: Math.round((px + 0.5) * 10) / 10 }, { source: 'manual' }); if (!m.ok) throw new Error('modify failed: ' + m.reason); xs.after.push(now() - t0); await exec.cancel(r.order_id).catch(() => {}); }
      await rest();
    }
    record('Modify open order price → shown', 'before', xs.before, 'no Modify in v0.10.0 UI: cancel + new order + re-fetch'); record('Modify open order price → shown', 'after', xs.after, 'one PUT, optimistic');
  }

  // ---------- 4) exit one position that has a protective SL ----------
  if (want(4)) { const xs = { before: [], after: [], beforeUnsafe: [] };
    for (let i = 0; i < RUNS; i++) for (const v of ['before', 'beforeUnsafe', 'after']) {
      mock.reset(); exec.tracked.clear(); mock.setPosition('RELIANCE', 5, 'MIS'); mock.addOrder({ exchange: 'NSE', tradingsymbol: 'RELIANCE', transaction_type: 'SELL', quantity: 5, product: 'MIS', order_type: 'SL-M', trigger_price: Math.round(ltp('RELIANCE') * 0.95 * 10) / 10, tag: 'sl' });
      await sleep(30); const pos = { exchange: 'NSE', tradingsymbol: 'RELIANCE', product: 'MIS', quantity: 5 };
      const t0 = now();
      if (v === 'after') { const r = await desk.exitOne(pos); if (!r.exits[0] || !r.exits[0].ok) throw new Error('exitOne failed ' + JSON.stringify(r)); xs.after.push(now() - t0); }
      else {
        if (v === 'before') { // safe equivalent in v0.10.0: cancel the SL from Orders (DELETE + re-fetch), then Exit from Positions
          const ords = await lk.orders(); const sl = ords.find((o) => o.status === 'TRIGGER PENDING'); await exec.cancel(sl.order_id, { variety: 'regular' }); await lk.orders();
        }
        // Exit button: IPC search → order window (2nd click, human time excluded) → disciplineWarn → placeOrder
        const r = await exec.place({ exchange: 'NSE', tradingsymbol: 'RELIANCE', transaction_type: 'SELL', quantity: 5, product: 'MIS', order_type: 'MARKET', validity: 'DAY', tag: 'jivmanual', market_protection: -1 }, { variety: 'regular', source: 'manual', exit: false, ltp: ltp('RELIANCE') });
        if (!r.ok) throw new Error('before exit failed ' + r.reason); (v === 'before' ? xs.before : xs.beforeUnsafe).push(now() - t0);
      }
      await rest();
    }
    record('Exit 1 position (+ its SL) → exit acked', 'before', xs.before, 'cancel SL in Orders, then Exit → order window → 2nd click (+human time)');
    record('Exit 1 position (SL left open!)', 'before', xs.beforeUnsafe, 'v0.10.0 Exit button alone: leaves the SL-M live (can open a reverse position)');
    record('Exit 1 position (+ its SL) → exit acked', 'after', xs.after, 'one click: read orders‖positions, cancel SL, exit');
  }

  // ---------- 5) exit all: 5 positions, 3 protective SLs ----------
  const setupAll = async () => { mock.reset(); exec.tracked.clear(); const ps = [['RELIANCE', 5], ['INFY', -3], ['SBIN', 10], ['TCS', 2], ['HDFCBANK', -4]]; for (const [s, q] of ps) mock.setPosition(s, q, 'MIS'); for (const [s, q] of ps.slice(0, 3)) mock.addOrder({ exchange: 'NSE', tradingsymbol: s, transaction_type: q > 0 ? 'SELL' : 'BUY', quantity: Math.abs(q), product: 'MIS', order_type: 'SL-M', trigger_price: Math.round(ltp(s) * (q > 0 ? 0.95 : 1.05) * 10) / 10, tag: 'sl' }); await sleep(30); };
  if (want(5)) { const xs = { before: [], after: [] }; const fills = { before: [], after: [] }; const RUNS_ALL = Math.max(3, Math.ceil(RUNS / 2));
    for (let i = 0; i < RUNS_ALL; i++) for (const v of ['before', 'after']) {
      await setupAll(); let exits;
      if (v === 'before') {
        guard.setLimits({ exitMaxOps: 3, maxOps: 3 }); // v0.10.0 guard: 3 ops/s for everything
        const t0 = now(); exits = await legacyExitAll({ exec, guard, kite: lk }); xs.before.push(now() - t0);
        const ts = await Promise.all(exits.map((e) => waitFor(e.order_id, ['COMPLETE']))); if (ts.includes(null)) throw new Error('missing fill before ' + JSON.stringify(exits.map((e) => [e.order_id, seen.get(String(e.order_id)), mock.state.orders.get(String(e.order_id)) && mock.state.orders.get(String(e.order_id)).status])) + ' ticker ' + ticker.state); fills.before.push(Math.max(...ts) - t0);
        guard.setLimits({ exitMaxOps: 8, maxOps: 3 });
      } else {
        const t0 = now(); const r = await desk.exitAll({ source: 'exitAll' }); exits = r.exits; xs.after.push(now() - t0);
        if (exits.some((e) => !e.ok)) throw new Error('exitAll failed ' + JSON.stringify(exits));
        const ts = await Promise.all(exits.map((e) => waitFor(e.order_id, ['COMPLETE']))); if (ts.includes(null)) throw new Error('missing fill after ' + JSON.stringify(exits)); fills.after.push(Math.max(...ts) - t0);
      }
      if (exits.length !== 5) throw new Error(v + ' exits ' + exits.length);
      await sleep(2100);
    }
    record('Exit ALL (5 pos, 3 SLs) → all exits acked', 'before', xs.before, 'sequential, 340 ms sleeps, ≤3/s'); record('Exit ALL (5 pos, 3 SLs) → all exits acked', 'after', xs.after, 'parallel through the 8/s gate');
    record('Exit ALL (5 pos, 3 SLs) → all fills seen', 'before', fills.before); record('Exit ALL (5 pos, 3 SLs) → all fills seen', 'after', fills.after);
  }

  // ---------- 6) cancel all (6 open orders) ----------
  if (want(6)) { const xs = { before: [], after: [] };
    for (let i = 0; i < Math.max(3, Math.ceil(RUNS / 2)); i++) for (const v of ['before', 'after']) {
      mock.reset(); exec.tracked.clear(); for (const s of ['RELIANCE', 'INFY', 'SBIN', 'TCS', 'HDFCBANK', 'BHARTIARTL']) mock.addOrder({ exchange: 'NSE', tradingsymbol: s, transaction_type: 'BUY', quantity: 1, product: 'MIS', order_type: 'LIMIT', price: Math.round(ltp(s) * 0.9 * 10) / 10, tag: 'x' }); await sleep(30);
      const t0 = now();
      if (v === 'before') { guard.setLimits({ exitMaxOps: 3 }); await legacyCancelAll({ exec, guard, kite: lk }); guard.setLimits({ exitMaxOps: 8 }); xs.before.push(now() - t0); }
      else { const r = await desk.cancelAll(); if (r.cancelled.some((c) => !c.ok)) throw new Error('cancelAll'); xs.after.push(now() - t0); }
      await sleep(2100);
    }
    record('Cancel ALL (6 open orders)', 'before', xs.before, 'v0.10.0: only inside Exit All, sequential ≤3/s'); record('Cancel ALL (6 open orders)', 'after', xs.after, 'panic button, parallel');
  }

  // ---------- 7) pre-open queue: orders fire at 09:15:00.000 ----------
  if (want(7)) { const xs = { before: [], after: [] }; mock.reset(); exec.tracked.clear();
    for (let i = 0; i < Math.max(3, Math.ceil(RUNS / 2)); i++) for (const v of ['before', 'after']) {
      const T = Date.now() + 1500; mock.opts.openAt = T;
      if (v === 'before') { // v0.10.0 planner local mode: fires on the first qualifying tick after the open. Kite streams ~1 tick/s per instrument; phase is random.
        const phase = Math.random() * 1000; const tickTimer = setTimeout(() => { mock.tick(true); const iv = setInterval(() => mock.tick(true), 1000); setTimeout(() => clearInterval(iv), 3000); }, T - Date.now() + phase);
        const done = new Promise((resolve) => { tickHook = async (ts) => { if (Date.now() < T) return; tickHook = null; const r = await exec.place(order('SBIN', 'BUY', 'MARKET'), { variety: 'regular', source: 'plan', ltp: ltp('SBIN') }); resolve({ r, t: Date.now() }); }; });
        const { r, t } = await done; clearTimeout(tickTimer); if (!r.ok) throw new Error('before preopen ' + r.reason); xs.before.push(t - T);
      } else {
        const it = desk.queue.add({ order: order('SBIN', 'BUY', 'MARKET'), at: T, mode: 'live' });
        for (;;) { await sleep(10); const x = desk.queue.list().find((q) => q.id === it.id); if (x && ['sent', 'failed', 'expired'].includes(x.state)) { if (x.state !== 'sent') throw new Error('queue ' + JSON.stringify(x)); xs.after.push(x.ackMs); break; } }
      }
      await sleep(1200);
    }
    mock.opts.openAt = 0;
    record('Pre-open order at 09:15:00 → Kite ack (ms after open)', 'before', xs.before, 'waits for the first tick after the open'); record('Pre-open order at 09:15:00 → Kite ack (ms after open)', 'after', xs.after, 'NTP-timed fire at 09:15:00.000');
  }

  // ---------- 8) first order after 18 s idle (server closes idle sockets after 15 s) ----------
  if (!SKIP_IDLE && want(8)) { const xs = { before: [], after: [] };
    for (const v of ['before', 'after']) {
      await kite.warm(); const c0 = kite.netStats.connects;
      if (v === 'after') desk.keepWarm(8000);
      await sleep(18000); // v0.10.0 pinged every 20 s (live only) → socket closed by the server at 15 s
      const t0 = now(); const r = await exec.place(order('INFY'), { variety: 'regular', ltp: ltp('INFY') }); xs[v].push(now() - t0); if (!r.ok) throw new Error('idle place ' + r.reason);
      desk.stopWarm(); console.log(`  idle ${v}: new TLS connections during idle+order: ${kite.netStats.connects - c0}`);
      await rest();
    }
    record('Place after 18 s idle → ack', 'before', xs.before, 'keep-alive ping every 20 s: socket expired, fresh TLS handshake'); record('Place after 18 s idle → ack', 'after', xs.after, 'ping every 8 s keeps ≥2 sockets warm');
  }

  ticker.close(); kite.destroy(); lk.destroy(); await mock.close();
  const out = { at: new Date().toISOString(), rttMs: RTT, runs: RUNS, node: process.version, mock: { keepAliveMs: 15000, rateLimit: 10 }, results, stats: mock.stats };
  fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, 'bench.json'), JSON.stringify(out, null, 2));
  fs.writeFileSync(path.join(OUT, 'bench.md'), toMd(out)); console.log('\nwrote', path.join(OUT, 'bench.md'));
}

/** v0.10.0 pro.js cancelAllOpen (live branch), reproduced: GET /orders, then one cancel at a time, waiting for the 3/s guard. */
async function legacyCancelAll({ exec, guard, kite }) {
  const out = []; const ids = new Set(exec.openTracked().map((t) => t.id));
  for (const o of (await kite.orders()) || []) if (['OPEN', 'TRIGGER PENDING', 'AMO REQ RECEIVED'].includes(o.status)) ids.add(String(o.order_id));
  for (const id of ids) { while (!guard.rateOk()) await sleep(120); guard.recordOp(); try { const ok = await exec.cancel(id); out.push({ id, ok: ok !== false }); } catch (e) { out.push({ id, ok: false, error: e.message }); } }
  return out;
}
/** v0.10.0 pro.js exitAllNow, reproduced: cancel all, refresh positions, then sequential exits with 340 ms sleeps and rate retries. */
async function legacyExitAll({ exec, guard, kite }) {
  await legacyCancelAll({ exec, guard, kite }); const pos = ((await kite.positions()) || {}).net || []; const exits = [];
  for (const p of pos) {
    const q = Number(p.quantity); if (!q) continue;
    const o = { exchange: p.exchange, tradingsymbol: p.tradingsymbol, transaction_type: q > 0 ? 'SELL' : 'BUY', quantity: Math.abs(q), product: p.product, order_type: 'MARKET', validity: 'DAY', tag: 'jivexitall', market_protection: -1 };
    const v = market.varietyNow(OPEN_TIME, p.exchange, { orderType: 'MARKET' });
    let r = null; for (let i = 0; i < 12; i++) { r = await exec.place(o, { variety: v.variety || 'regular', source: 'exitAll', exit: true, ltp: p.last_price, meta: { protective: true } }); if (r.ok || r.code !== 'rate') break; await sleep(350); }
    exits.push({ symbol: p.tradingsymbol, ok: r.ok, reason: r.reason, order_id: r.order_id });
    await sleep(340);
  }
  return exits;
}

function toMd(o) {
  const by = new Map(); for (const r of o.results) { if (!by.has(r.action)) by.set(r.action, {}); by.get(r.action)[r.variant] = r; }
  const rows = [...by.entries()].map(([a, v]) => { const b = v.before; const af = v.after; const sp = b && af && af.median > 0 ? (b.median / af.median).toFixed(1) + '×' : '–'; return `| ${a} | ${b ? b.median : '–'} (p90 ${b ? b.p90 : '–'}) | ${af ? af.median : '–'} (p90 ${af ? af.p90 : '–'}) | ${sp} | ${(af && af.note) || ''}${b && b.note ? ' · before: ' + b.note : ''} |`; });
  return `# Jiv Trade latency – mock Kite (RTT ${o.rttMs.join('–')} ms), ${o.at}\n\nMachine time from the click reaching the main process to the result the user sees; human time (2nd click, confirm dialogs) excluded. Medians in ms (p90).\n\n| Action | Before v0.10.0 | After v0.11.0 | Speed-up | Notes |\n|---|---|---|---|---|\n${rows.join('\n')}\n\nMock stats: ${JSON.stringify(o.stats)}\n`;
}

main().catch((e) => { console.error(e); process.exit(1); });
