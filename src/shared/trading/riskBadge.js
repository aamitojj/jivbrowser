'use strict';
/**
 * Smallcap Risk Badge – one score from public data flags: ASM/GSM stage, circuit band, series (BE/T2T/SME),
 * delivery %, liquidity (avg traded value, spread), promoter pledge %, recent price/volume spike.
 * Data flags, not advice.
 */
const LABEL = 'Data flags, not advice';
const SEBI_WARNING = 'SEBI: Beware of stock tips on WhatsApp / Telegram / social media. Do not trade on unsolicited tips or "guaranteed return" claims. Only SEBI-registered advisers/RAs may give investment advice – check their registration on sebi.gov.in (Intermediaries ▸ Registered). Pump-and-dump schemes target small, illiquid stocks.';

/** d = {surv (string e.g. 'ASM Stage 2' / 'GSM Stage 1'), band (circuit %), series, deliveryPct, avgTradedValue (₹/day), spreadPct, pledgePct, chg5dPct, volRatio, upperCircuitDays} */
function score(d = {}) {
  const f = []; const add = (code, w, text) => f.push({ code, w, text });
  const surv = String(d.surv || '');
  if (/GSM/i.test(surv)) { const st = Number((surv.match(/(?:stage|st)\s*([0-9IV]+)/i) || [])[1]) || 1; add('gsm', 40 + Math.min(4, st) * 5, `Under GSM surveillance (${surv}) – trade-for-trade/limited trading.`); }
  else if (/ASM/i.test(surv)) { const st = Number((surv.match(/stage\s*([0-9]+)/i) || [])[1]) || 1; add('asm', 18 + Math.min(4, st) * 6, `Under ASM (${surv}) – higher margins, price-band limits.`); }
  const band = Number(d.band);
  if (band > 0 && band <= 2) add('band', 22, `Tight ${band}% circuit band – can lock in circuit for days.`);
  else if (band === 5) add('band', 14, '5% circuit band.');
  else if (band === 10) add('band', 6, '10% circuit band.');
  const ser = String(d.series || '').toUpperCase();
  if (ser === 'BE' || ser === 'BZ' || ser === 'T2T') add('series', 18, `Trade-for-trade series (${ser}) – no intraday, every buy is delivery.`);
  else if (ser === 'SM' || ser === 'ST' || ser === 'SME') add('series', 20, 'SME platform – lot-based, thin, high-risk.');
  if (d.deliveryPct != null) { if (d.deliveryPct < 20) add('delivery', 12, `Low delivery ${Number(d.deliveryPct).toFixed(0)}% – mostly speculative churn.`); }
  const atv = Number(d.avgTradedValue);
  if (d.avgTradedValue != null) { if (atv < 1e7) add('liquidity', 18, `Very illiquid: avg traded value ₹${(atv / 1e5).toFixed(1)} L/day.`); else if (atv < 5e7) add('liquidity', 9, `Thin: avg traded value ₹${(atv / 1e7).toFixed(2)} Cr/day.`); }
  if (d.spreadPct != null && d.spreadPct > 0.5) add('spread', d.spreadPct > 1.5 ? 12 : 6, `Wide bid-ask spread ${Number(d.spreadPct).toFixed(2)}%.`);
  if (d.pledgePct != null) { if (d.pledgePct >= 50) add('pledge', 20, `Promoters pledged ${Number(d.pledgePct).toFixed(0)}% of holding.`); else if (d.pledgePct >= 20) add('pledge', 10, `Promoter pledge ${Number(d.pledgePct).toFixed(0)}%.`); }
  if (d.chg5dPct != null && Math.abs(d.chg5dPct) >= 20) add('spike', 14, `Price moved ${d.chg5dPct > 0 ? '+' : ''}${Number(d.chg5dPct).toFixed(0)}% in 5 days.`);
  if (d.volRatio != null && d.volRatio >= 4) add('volume', 10, `Volume ${Number(d.volRatio).toFixed(1)}× the 20-day average.`);
  if (d.upperCircuitDays >= 3) add('circuits', 14, `Hit upper circuit on ${d.upperCircuitDays} of the last 10 days.`);
  const s = Math.min(100, f.reduce((a, x) => a + x.w, 0));
  const level = s >= 60 ? 'extreme' : s >= 35 ? 'high' : s >= 15 ? 'medium' : 'low';
  return { score: s, level, flags: f.sort((a, b) => b.w - a.w), label: LABEL, missing: ['pledgePct', 'deliveryPct', 'avgTradedValue', 'surv'].filter((k) => d[k] == null) };
}
/** Inputs from daily candles: avg traded value (20d), 5-day change, volume ratio, upper-circuit days. */
function fromCandles(c, band) {
  if (!c || c.length < 6) return {};
  const last = c.slice(-20); const atv = last.reduce((a, x) => a + x.close * (x.volume || 0), 0) / last.length;
  const v20 = c.slice(-21, -1).reduce((a, x) => a + (x.volume || 0), 0) / Math.max(1, Math.min(20, c.length - 1));
  const l = c[c.length - 1]; const p5 = c[c.length - 6].close;
  let uc = 0; if (band > 0) for (let i = Math.max(1, c.length - 10); i < c.length; i++) if ((c[i].close / c[i - 1].close - 1) * 100 >= band - 0.15) uc++;
  return { avgTradedValue: Math.round(atv), chg5dPct: +((l.close / p5 - 1) * 100).toFixed(2), volRatio: v20 ? +((l.volume || 0) / v20).toFixed(2) : null, upperCircuitDays: uc };
}
function spreadPct(depth) { const b = depth && depth.buy && depth.buy[0]; const s = depth && depth.sell && depth.sell[0]; if (!b || !s || !(b.price > 0) || !(s.price > 0)) return null; return +(((s.price - b.price) / ((s.price + b.price) / 2)) * 100).toFixed(3); }

// ---------- Tip check ----------
const CLAIMS = [
  ['guaranteed', /\b(guarantee[d]?|100\s*%\s*(sure|safe|profit)|sure[\s-]?shot|no\s*risk|risk[\s-]?free|fixed\s+return)/i, 30, '"Guaranteed / sure-shot / no-risk" – nobody can guarantee market returns.'],
  ['multibagger', /\b(multi[\s-]?bagger|\d+\s*x\s*(return|stock)?|double\s+(your\s+)?money|rocket|jackpot|🚀)/i, 18, 'Hype words ("multibagger", "10x", "rocket").'],
  ['urgency', /\b(buy\s+now|urgent|last\s+chance|before\s+it'?s?\s+too\s+late|hurry|today\s+only|don'?t\s+miss|limited\s+time|immediately)/i, 18, 'Urgency pressure ("buy now", "last chance").'],
  ['insider', /\b(insider|operator|inside\s+news|sources\s+say|big\s+news\s+coming|news\s+pending|hni\s+buying|fund\s+entry|bulk\s+buying\s+coming)/i, 25, 'Claims of operator / insider / secret news.'],
  ['circuit', /\b(upper\s+circuit|uc\s+(daily|lagega|pakka)|circuit\s+(daily|pakka|confirm))/i, 18, 'Promises of upper circuits.'],
  ['paid', /\b(premium\s+(group|channel|tips?)|vip\s+(group|channel)|join\s+(now|fast)|paid\s+(group|call)|subscription)/i, 12, 'Selling a paid "VIP/premium" group.'],
  ['target', /\b(target|tgt|tp)\s*[:\-–]?\s*₹?\s*(\d+(?:\.\d+)?)/i, 4, 'Gives a target price.'],
];
const STOP = new Set(['BUY', 'SELL', 'NSE', 'BSE', 'SL', 'TGT', 'TP', 'CMP', 'NOW', 'TARGET', 'STOPLOSS', 'STOP', 'LOSS', 'THE', 'AND', 'FOR', 'WITH', 'INTRADAY', 'SWING', 'BTST', 'STBT', 'UC', 'LC', 'VIP', 'HNI', 'FII', 'DII', 'IPO', 'SEBI', 'RS', 'INR', 'TODAY', 'JOIN', 'FREE', 'CALL', 'TIP', 'TIPS', 'STOCK', 'SHARE', 'NEWS', 'BIG', 'HURRY', 'URGENT', 'ADD', 'HOLD', 'EXIT', 'LONG', 'SHORT', 'TERM', 'AT', 'IN', 'ON', 'TO', 'OF', 'BE', 'IS', 'IT', 'A', 'I', 'MY', 'GET', 'WILL', 'X', 'NIFTY', 'SENSEX', 'MULTIBAGGER', 'ROCKET', 'JACKPOT', 'GUARANTEED', 'SURE', 'SHOT', 'PROFIT', 'RETURN', 'RETURNS', 'DAYS', 'WEEK', 'MONTH', 'ABOVE', 'BELOW', 'NEAR', 'ZONE', 'BUYING', 'SELLING', 'OPERATOR', 'INSIDER', 'GROUP', 'PREMIUM', 'CHANNEL', 'ONLY', 'LAST', 'CHANCE', 'MISS', 'DONT', 'PAKKA', 'LAGEGA', 'DAILY', 'CIRCUIT', 'UPPER', 'LOWER', 'SME']);
/** Parse a pasted tip. knownSymbols (Set or array) improves symbol detection. */
function parseTip(text, knownSymbols) {
  const t = String(text || '').slice(0, 5000); const known = knownSymbols ? new Set([...knownSymbols].map((s) => String(s).toUpperCase())) : null;
  const syms = new Set();
  for (const m of t.matchAll(/(?:NSE|BSE)\s*[:-]\s*([A-Z0-9&-]{2,20})|[#$]([A-Za-z][A-Za-z0-9&-]{1,19})/gi)) syms.add((m[1] || m[2]).toUpperCase());
  for (const m of t.matchAll(/\b([A-Z][A-Z0-9&-]{2,19})\b/g)) { const s = m[1]; if (STOP.has(s) || /^\d/.test(s)) continue; if (!known || known.has(s)) syms.add(s); }
  if (known) for (const s of [...syms]) if (!known.has(s) && !known.has('DEMO-' + s)) { /* keep explicit NSE:/# mentions even if unknown */ if (!new RegExp(`(?:NSE|BSE)\\s*[:\\-]\\s*${s.replace(/[-&]/g, '\\$&')}|[#$]${s.replace(/[-&]/g, '\\$&')}`, 'i').test(t)) syms.delete(s); }
  const claims = []; for (const [code, re, w, text2] of CLAIMS) { const m = t.match(re); if (m) claims.push({ code, w, text: text2, match: m[0].slice(0, 60), value: code === 'target' ? Number(m[2]) : undefined }); }
  const nums = (re) => { const m = t.match(re); return m ? Number(m[1]) : null; };
  const levels = { buy: nums(/(?:\b(?:buy|entry|cmp)\b[^\d\n]{0,25}?|@\s*)₹?\s*(\d+(?:\.\d+)?)/i), target: nums(/\b(?:target|tgt|tp)\s*[:\-–]?\s*₹?\s*(\d+(?:\.\d+)?)/i), sl: nums(/\b(?:sl|stop\s*loss|stoploss)\s*[:\-–]?\s*₹?\s*(\d+(?:\.\d+)?)/i) };
  const pct = nums(/(\d{2,4})\s*%\s*(?:return|profit|gain|upside)/i); if (pct) claims.push({ code: 'returnPct', w: pct >= 50 ? 20 : 8, text: `Promises ${pct}% returns.`, value: pct });
  const tipScore = Math.min(100, claims.reduce((a, c) => a + c.w, 0));
  return { symbols: [...syms].slice(0, 5), claims, levels, tipScore, tipLevel: tipScore >= 40 ? 'high' : tipScore >= 15 ? 'medium' : 'low', warning: SEBI_WARNING, label: LABEL };
}
module.exports = { score, fromCandles, spreadPct, parseTip, LABEL, SEBI_WARNING };
