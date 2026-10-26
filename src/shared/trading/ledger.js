'use strict';
/**
 * Portfolio ledger + Indian tax P&L (NOT TAX ADVICE – verify with a CA / Zerodha Console tax P&L).
 * Imports Zerodha Console CSVs: tradebook (equity / F&O), P&L statement, funds ledger.
 * Classification (Income-tax Act, rates as kept by Budget 2026 for FY 2026-27):
 *  - Equity bought & sold the same day → intraday = SPECULATIVE business income (slab rate).
 *  - Delivery, listed equity held ≤ 12 months → STCG @ 20% (sec 111A); > 12 months → LTCG @ 12.5% above ₹1.25 lakh/FY (sec 112A), no indexation.
 *    (Sales before 23 Jul 2024: 15% / 10%.)  Grandfathering (FMV 31 Jan 2018) is NOT applied.
 *  - F&O → NON-SPECULATIVE business income (slab); turnover = sum of absolute P&L per trade (ICAI guidance).
 *  - Charges: all deductible for business income; for capital gains STT is NOT deductible (brokerage etc. are).
 *  - Bonus shares: cost NIL, holding period from allotment. Splits: quantity × ratio, cost ÷ ratio, date kept.
 */
const charges = require('./charges');
const LABEL = 'Not tax advice – estimates for your own records. Verify with Zerodha Console ▸ Reports ▸ Tax P&L and a chartered accountant.';
const DAY = 86400e3;

function splitCsvLine(l) { const out = []; let cur = ''; let q = false; for (let i = 0; i < l.length; i++) { const c = l[i]; if (c === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; } else if (c === ',' && !q) { out.push(cur.trim()); cur = ''; } else cur += c; } out.push(cur.trim()); return out; }
/** CSV text → {head, rows} starting at the first line that looks like a header containing `want` (regex). */
function table(text, want) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const hi = lines.findIndex((l) => want.test(l)); if (hi < 0) return null;
  const head = splitCsvLine(lines[hi]).map((h) => h.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_&.%]/g, ''));
  const rows = []; for (const l of lines.slice(hi + 1)) { if (!l.trim()) continue; const c = splitCsvLine(l); if (c.every((x) => !x)) continue; const o = {}; head.forEach((h, i) => { o[h] = c[i] == null ? '' : c[i]; }); rows.push(o); }
  return { head, rows };
}
const num = (x) => { const v = Number(String(x == null ? '' : x).replace(/[,₹\s]/g, '')); return Number.isFinite(v) ? v : 0; };
function dateOf(s) { const t = String(s || '').trim(); let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`; m = t.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/); if (m) return `${m[3]}-${m[2]}-${m[1]}`; const p = Date.parse(t); return Number.isFinite(p) ? new Date(p + 5.5 * 3600e3).toISOString().slice(0, 10) : null; }

/** Detect & parse any supported Console CSV. Returns {kind:'tradebook'|'pnl'|'ledger', rows, warnings}. */
function importCsv(text, name = '') {
  let t = table(text, /trade_date|trade date/i);
  if (t && t.head.includes('trade_type')) {
    const warnings = []; const rows = [];
    for (const r of t.rows) {
      const qty = num(r.quantity); const price = num(r.price); const date = dateOf(r.trade_date); const side = String(r.trade_type || '').toLowerCase();
      if (!r.symbol || !(qty > 0) || !(price >= 0) || !date || !['buy', 'sell'].includes(side)) { warnings.push(`Skipped row: ${JSON.stringify(r).slice(0, 80)}`); continue; }
      const seg = String(r.segment || '').toUpperCase(); const fo = /FO|NFO|BFO|F&O/.test(seg) || /(CE|PE|FUT)$/.test(String(r.symbol).toUpperCase()) && !!r.expiry_date;
      rows.push({ symbol: String(r.symbol).toUpperCase().trim(), isin: r.isin || '', date, time: r.order_execution_time || r.trade_time || '', exchange: (r.exchange || 'NSE').toUpperCase(), segment: fo ? 'FO' : 'EQ', series: (r.series || '').toUpperCase(), side: side.toUpperCase(), qty, price, tradeId: r.trade_id || '', orderId: r.order_id || '', expiry: r.expiry_date || '' });
    }
    return { kind: 'tradebook', rows, warnings, name };
  }
  t = table(text, /realized p&l|realised p&l|realized_p&l/i);
  if (t) { const rows = t.rows.filter((r) => r.symbol).map((r) => ({ symbol: String(r.symbol).toUpperCase(), isin: r.isin || '', qty: num(r.quantity), buyValue: num(r.buy_value), sellValue: num(r.sell_value), realized: num(r['realized_p&l'] || r['realised_p&l']), unrealized: num(r['unrealized_p&l'] || r['unrealised_p&l']), openQty: num(r.open_quantity) })); return { kind: 'pnl', rows, warnings: [], name }; }
  t = table(text, /posting_date|posting date/i);
  if (t) { const rows = t.rows.filter((r) => r.particulars || r.posting_date).map((r) => ({ date: dateOf(r.posting_date), particulars: r.particulars || '', voucher: r.voucher_type || '', debit: num(r.debit), credit: num(r.credit), balance: num(r.net_balance) })); return { kind: 'ledger', rows, warnings: [], name }; }
  throw new Error('Unrecognised CSV. Export a Tradebook, P&L or Ledger CSV from Zerodha Console.');
}

const fyOf = (date) => { const [y, m] = date.split('-').map(Number); const s = m >= 4 ? y : y - 1; return `FY${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const fyRange = (fy) => { const s = Number(fy.slice(2, 6)); return [`${s}-04-01`, `${s + 1}-03-31`]; };
function addMonths(date, n) { const d = new Date(date + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); }
/** Held "more than 12 months": sale date strictly after buy date + 12 months. */
const isLong = (buy, sell) => sell > addMonths(buy, 12);
function rates(sellDate) { return sellDate < '2024-07-23' ? { stcg: 0.15, ltcg: 0.1 } : { stcg: 0.2, ltcg: 0.125 }; }
const LTCG_EXEMPT = (fy) => (Number(fy.slice(2, 6)) >= 2024 ? 125000 : 100000);

/** corporate action subject → {type, ratio} e.g. "Bonus 1:1", "Face Value Split (Sub-Division) - From Rs 10/- Per Share To Rs 2/- Per Share", "Dividend - Rs 5 Per Share" */
function parseCorpAction(subject) {
  const s = String(subject || '');
  let m = s.match(/bonus\s*(\d+)\s*:\s*(\d+)/i); if (m) return { type: 'bonus', a: Number(m[1]), b: Number(m[2]) };
  m = s.match(/split.*?from\s*(?:rs\.?|re\.?|₹)\s*(\d+(?:\.\d+)?).*?to\s*(?:rs\.?|re\.?|₹)\s*(\d+(?:\.\d+)?)/i); if (m) return { type: 'split', ratio: Number(m[1]) / Number(m[2]) };
  m = s.match(/dividend.*?(?:rs\.?|re\.?|₹)\s*(\d+(?:\.\d+)?)/i); if (m) return { type: 'dividend', perShare: Number(m[1]) };
  return null;
}

function chargesFor(segment, side, price, qty, exchange, symbol) {
  let seg = segment; if (segment === 'FO') seg = /(CE|PE)$/.test(symbol) ? 'options' : 'futures';
  try { const c = charges.calc({ segment: seg, exchange: exchange === 'BSE' ? 'BSE' : 'NSE', [side === 'BUY' ? 'buy' : 'sell']: price, qty }); return { total: c.total, stt: c.stt }; } catch { return { total: 0, stt: 0 }; }
}

/**
 * Build the ledger from trades (+ corporate actions [{symbol,date,type,a,b,ratio,perShare}]).
 * Returns {pieces:[closed parts with class], lots:[open lots], timeline:{sym:[...]}, dividends, warnings}.
 */
function build(trades, actions = []) {
  const warnings = []; const pieces = []; const lots = new Map(); const timeline = {}; const dividends = [];
  const tl = (s, e) => { (timeline[s] = timeline[s] || []).push(e); };
  const eq = trades.filter((t) => t.segment === 'EQ'); const fo = trades.filter((t) => t.segment === 'FO');
  // ----- equity: by date, apply corporate actions, intraday match, then FIFO delivery -----
  const days = [...new Set(eq.map((t) => t.date).concat(actions.map((a) => a.date)))].sort();
  for (const d of days) {
    for (const a of actions.filter((x) => x.date === d)) {
      const L = lots.get(a.symbol) || []; const held = L.reduce((s, l) => s + l.qty, 0);
      if (a.type === 'split' && a.ratio > 0) { for (const l of L) { l.qty = +(l.qty * a.ratio).toFixed(6); l.price /= a.ratio; } tl(a.symbol, { date: d, kind: 'split', text: `Split ×${a.ratio}` }); }
      else if (a.type === 'bonus' && a.a > 0 && a.b > 0) { const q = Math.floor((held * a.a) / a.b); if (q > 0) { L.push({ symbol: a.symbol, qty: q, price: 0, date: d, bonus: true, chg: 0 }); lots.set(a.symbol, L); } tl(a.symbol, { date: d, kind: 'bonus', text: `Bonus ${a.a}:${a.b} → +${q} shares (cost nil)` }); }
      else if (a.type === 'dividend' && a.perShare > 0) { const amt = +(held * a.perShare).toFixed(2); if (held > 0) { dividends.push({ symbol: a.symbol, date: d, perShare: a.perShare, qty: held, amount: amt }); tl(a.symbol, { date: d, kind: 'dividend', text: `Dividend ₹${a.perShare}/sh × ${held} = ₹${amt}` }); } }
    }
    const bySym = new Map(); for (const t of eq.filter((x) => x.date === d)) { (bySym.get(t.symbol) || bySym.set(t.symbol, []).get(t.symbol)).push(t); }
    for (const [sym, ts] of bySym) {
      for (const t of ts) tl(sym, { date: d, time: t.time, kind: t.side.toLowerCase(), text: `${t.side} ${t.qty} @ ₹${t.price}`, qty: t.qty, price: t.price });
      const buys = ts.filter((t) => t.side === 'BUY'); const sells = ts.filter((t) => t.side === 'SELL');
      const B = buys.reduce((s, t) => s + t.qty, 0); const Sq = sells.reduce((s, t) => s + t.qty, 0);
      const avg = (a) => a.reduce((s, t) => s + t.qty * t.price, 0) / Math.max(1, a.reduce((s, t) => s + t.qty, 0));
      const ab = avg(buys); const as = avg(sells); const ex = (ts[0] && ts[0].exchange) || 'NSE';
      const iq = Math.min(B, Sq);
      const lastSell = sells.map((s) => s.time).filter(Boolean).sort().pop() || '';
      if (iq > 0) { const cb = chargesFor('equity_intraday', 'BUY', ab, iq, ex, sym); const cs = chargesFor('equity_intraday', 'SELL', as, iq, ex, sym); pieces.push({ cls: 'intraday', symbol: sym, qty: iq, buyDate: d, sellDate: d, buy: +ab.toFixed(4), sell: +as.toFixed(4), gross: +(iq * (as - ab)).toFixed(2), charges: +(cb.total + cs.total).toFixed(2), stt: cb.stt + cs.stt, time: lastSell }); }
      if (B > iq) { const q = B - iq; const c = chargesFor('equity_delivery', 'BUY', ab, q, ex, sym); const L = lots.get(sym) || []; L.push({ symbol: sym, qty: q, price: ab, date: d, chg: c.total - c.stt, stt: c.stt }); lots.set(sym, L); }
      if (Sq > iq) {
        let q = Sq - iq; const c = chargesFor('equity_delivery', 'SELL', as, q, ex, sym); const L = lots.get(sym) || []; const tot = q;
        while (q > 1e-9 && L.length) {
          const l = L[0]; const take = Math.min(q, l.qty); const share = take / l.qty; const buyChg = (l.chg || 0) * share;
          const long = isLong(l.date, d); const sellChg = (c.total - c.stt) * (take / tot);
          pieces.push({ cls: long ? 'ltcg' : 'stcg', symbol: sym, qty: take, buyDate: l.date, sellDate: d, buy: +l.price.toFixed(4), sell: +as.toFixed(4), gross: +(take * (as - l.price)).toFixed(2), charges: +(buyChg + sellChg).toFixed(2), stt: +(((l.stt || 0) * share) + c.stt * (take / tot)).toFixed(2), bonus: !!l.bonus, days: Math.round((Date.parse(d) - Date.parse(l.date)) / DAY), time: lastSell });
          l.qty -= take; l.chg -= buyChg; if (l.stt) l.stt -= l.stt * share; q -= take; if (l.qty <= 1e-9) L.shift();
        }
        if (q > 1e-9) warnings.push(`${sym}: sold ${q} more shares on ${d} than the imported buys – import older tradebooks (or the buy happened before your first file).`);
      }
    }
  }
  // ----- F&O: FIFO per contract, both directions -----
  const foBy = new Map(); for (const t of fo.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))) (foBy.get(t.symbol) || foBy.set(t.symbol, []).get(t.symbol)).push(t);
  for (const [sym, ts] of foBy) {
    const open = []; // {qty signed, price, date}
    for (const t of ts) {
      const c = chargesFor('FO', t.side, t.price, t.qty, t.exchange, sym); tl(sym, { date: t.date, time: t.time, kind: t.side.toLowerCase(), text: `${t.side} ${t.qty} @ ₹${t.price}` });
      let q = t.side === 'BUY' ? t.qty : -t.qty; const perChg = c.total / t.qty;
      while (q !== 0 && open.length && Math.sign(open[0].qty) !== Math.sign(q)) {
        const o = open[0]; const take = Math.min(Math.abs(q), Math.abs(o.qty)); const long = o.qty > 0;
        const gross = take * (long ? t.price - o.price : o.price - t.price);
        pieces.push({ cls: 'fno', symbol: sym, qty: take, buyDate: long ? o.date : t.date, sellDate: long ? t.date : o.date, buy: long ? o.price : t.price, sell: long ? t.price : o.price, gross: +gross.toFixed(2), charges: +((o.perChg + perChg) * take).toFixed(2), closeDate: t.date, time: t.time });
        o.qty += long ? -take : take; q += q > 0 ? -take : take; if (o.qty === 0) open.shift();
      }
      if (q !== 0) open.push({ qty: q, price: t.price, date: t.date, perChg });
    }
    if (open.length) for (const o of open) lots.set(sym, (lots.get(sym) || []).concat([{ symbol: sym, qty: o.qty, price: o.price, date: o.date, fo: true }]));
  }
  for (const k of Object.keys(timeline)) timeline[k].sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
  return { pieces, lots: [...lots.values()].flat().filter((l) => Math.abs(l.qty) > 1e-9), timeline, dividends, warnings };
}

/** FY tax report from build() output. */
function taxReport(led, fy) {
  const [a, b] = fyRange(fy); const ps = led.pieces.filter((p) => (p.closeDate || p.sellDate) >= a && (p.closeDate || p.sellDate) <= b);
  const g = (cls) => ps.filter((p) => p.cls === cls);
  const sumBy = (arr, f) => +arr.reduce((s, p) => s + f(p), 0).toFixed(2);
  const intr = g('intraday'); const st = g('stcg'); const lt = g('ltcg'); const fno = g('fno');
  // business income: all charges deductible; capital gains: STT not deductible
  const spec = { gross: sumBy(intr, (p) => p.gross), charges: sumBy(intr, (p) => p.charges), turnover: sumBy(intr, (p) => Math.abs(p.gross)), trades: intr.length };
  spec.net = +(spec.gross - spec.charges).toFixed(2);
  const fnoR = { gross: sumBy(fno, (p) => p.gross), charges: sumBy(fno, (p) => p.charges), turnover: sumBy(fno, (p) => Math.abs(p.gross)), trades: fno.length };
  fnoR.net = +(fnoR.gross - fnoR.charges).toFixed(2);
  const cg = (arr) => { const net = sumBy(arr, (p) => p.gross - (p.charges - (p.stt || 0))); return { gross: sumBy(arr, (p) => p.gross), expenses: sumBy(arr, (p) => p.charges - (p.stt || 0)), sttNotDeductible: sumBy(arr, (p) => p.stt || 0), net, trades: arr.length, preJul24: sumBy(arr.filter((p) => p.sellDate < '2024-07-23'), (p) => p.gross - (p.charges - (p.stt || 0))) }; };
  const stcg = cg(st); const ltcg = cg(lt);
  // set-off: STCL vs STCG then LTCG; LTCL vs LTCG only
  let s = stcg.net; let l = ltcg.net; if (s < 0) { l += s; s = 0; }
  const carryLtcl = l < 0 ? -l : 0; if (l < 0) l = 0;
  const exempt = Math.min(l, LTCG_EXEMPT(fy)); const taxableL = l - exempt;
  const r = rates(b);
  const est = { stcg: +(s * r.stcg).toFixed(0), ltcg: +(taxableL * r.ltcg).toFixed(0) };
  const dividends = sumBy(led.dividends.filter((d) => d.date >= a && d.date <= b), (d) => d.amount);
  return {
    fy, range: [a, b], speculative: spec, fno: fnoR, stcg, ltcg, ltcgExemption: exempt, ltcgTaxable: +taxableL.toFixed(2), stcgTaxable: +s.toFixed(2), carryForward: { ltcl: +carryLtcl.toFixed(2), speculativeLoss: spec.net < 0 ? -spec.net : 0, fnoLoss: fnoR.net < 0 ? -fnoR.net : 0 },
    taxEstimate: { ...est, note: `STCG ${r.stcg * 100}% · LTCG ${r.ltcg * 100}% above ₹${LTCG_EXEMPT(fy).toLocaleString('en-IN')} – before surcharge and 4% cess. Intraday (speculative) and F&O (non-speculative business) income are taxed at YOUR slab rate – add them to your ITR-3.` },
    dividends, pieces: ps, label: LABEL,
  };
}
/** Unrealised-loss lots that could offset this FY's gains. prices = {symbol: ltp}. today = 'YYYY-MM-DD'. */
function harvest(led, report, prices, today) {
  const out = []; const gainsST = report.stcgTaxable; const gainsLT = report.ltcgTaxable;
  for (const l of led.lots) {
    if (l.fo || !(l.qty > 0)) continue; const p = prices[l.symbol]; if (!(p > 0)) continue;
    const loss = (p - l.price) * l.qty; if (loss >= 0) continue; const long = isLong(l.date, today);
    const usable = long ? gainsLT : gainsST + gainsLT; const r = rates(today);
    const saved = Math.min(-loss, usable) * (long ? r.ltcg : r.stcg);
    out.push({ symbol: l.symbol, qty: l.qty, buy: +l.price.toFixed(2), ltp: p, buyDate: l.date, kind: long ? 'LTCL' : 'STCL', loss: +loss.toFixed(2), estTaxSaved: +Math.max(0, saved).toFixed(0), note: usable > 0 ? `Booking this ${long ? 'long' : 'short'}-term loss could offset ₹${Math.min(-loss, usable).toFixed(0)} of gains.` : 'No gains this FY to offset yet – a loss can be carried forward 8 years if you file on time.' });
  }
  return out.sort((x, y) => y.estTaxSaved - x.estTaxSaved || x.loss - y.loss);
}
/** Slippage: entries [{ts, tradingsymbol, side, expected, price, quantity}] */
function slippage(entries) {
  const rows = (entries || []).filter((e) => e.expected > 0 && e.price > 0).map((e) => { const sgn = e.side === 'BUY' ? 1 : -1; const per = (e.price - e.expected) * sgn; return { ts: e.ts, symbol: e.tradingsymbol, side: e.side, expected: e.expected, fill: e.price, qty: e.quantity, perUnit: +per.toFixed(2), cost: +(per * (e.quantity || 0)).toFixed(2), bps: +((per / e.expected) * 1e4).toFixed(1), orderType: e.order_type }; });
  const tot = rows.reduce((s, r) => s + r.cost, 0); const avgBps = rows.length ? +(rows.reduce((s, r) => s + r.bps, 0) / rows.length).toFixed(1) : 0;
  return { rows, totalCost: +tot.toFixed(2), avgBps, worst: rows.slice().sort((a, b) => b.cost - a.cost).slice(0, 5) };
}
/** Loss/profit by weekday × 30-min slot (IST) from closed pieces with a time, or journal rows {ts, pnl}. */
function heatmap(items) {
  const slots = []; for (let m = 9 * 60 + 15; m < 15 * 60 + 30; m += 30) slots.push(m);
  const grid = [0, 1, 2, 3, 4].map(() => slots.map(() => ({ pnl: 0, n: 0 })));
  for (const it of items || []) {
    let t = it.ts; if (!t && it.time) t = Date.parse(String(it.time).replace(' ', 'T') + (/[zZ+]/.test(it.time) ? '' : '+05:30'));
    if (!Number.isFinite(t)) continue; const d = new Date(t + 5.5 * 3600e3); const dow = d.getUTCDay() - 1; const m = d.getUTCHours() * 60 + d.getUTCMinutes();
    if (dow < 0 || dow > 4) continue; const si = Math.min(slots.length - 1, Math.max(0, Math.floor((m - slots[0]) / 30)));
    const pnl = it.pnl != null ? it.pnl : (it.gross || 0) - (it.charges || 0); grid[dow][si].pnl += pnl; grid[dow][si].n++;
  }
  for (const r of grid) for (const c of r) c.pnl = +c.pnl.toFixed(2);
  return { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], slots: slots.map((m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`), grid };
}
function csvCell(v) { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function reportCsv(rep) {
  const L = [['Jiv tax P&L', rep.fy, LABEL], [], ['Head', 'Gross', 'Charges/expenses', 'Net', 'Trades', 'Turnover']];
  L.push(['Intraday equity (speculative business)', rep.speculative.gross, rep.speculative.charges, rep.speculative.net, rep.speculative.trades, rep.speculative.turnover]);
  L.push(['F&O (non-speculative business)', rep.fno.gross, rep.fno.charges, rep.fno.net, rep.fno.trades, rep.fno.turnover]);
  L.push(['STCG 111A', rep.stcg.gross, rep.stcg.expenses, rep.stcg.net, rep.stcg.trades, '']);
  L.push(['LTCG 112A', rep.ltcg.gross, rep.ltcg.expenses, rep.ltcg.net, rep.ltcg.trades, '']);
  L.push(['LTCG exemption', '', '', rep.ltcgExemption, '', '']); L.push(['Dividends (other sources)', '', '', rep.dividends, '', '']);
  L.push([]); L.push(['Class', 'Symbol', 'Qty', 'Buy date', 'Sell date', 'Buy', 'Sell', 'Gross', 'Charges', 'STT']);
  for (const p of rep.pieces) L.push([p.cls, p.symbol, p.qty, p.buyDate, p.sellDate, p.buy, p.sell, p.gross, p.charges, p.stt || 0]);
  return L.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
module.exports = { importCsv, build, taxReport, harvest, slippage, heatmap, reportCsv, parseCorpAction, fyOf, fyRange, isLong, rates, LABEL, LTCG_EXEMPT };
