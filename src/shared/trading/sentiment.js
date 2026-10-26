'use strict';
/**
 * Offline, rules-based headline sentiment for Indian equities (always available, no network, no AI).
 * Lexicon of weighted phrases (longest match first), negation ("not", "no", "fails to"), intensifiers
 * ("sharply", "record"), category priors (e.g. regulatory = negative) and recency decay for the aggregate.
 * score ∈ [-1, 1]. It is a heuristic – it will misread sarcasm, mixed headlines and context.
 */
const LEX = [
  // strong positive
  ['record profit', 3], ['record high', 2.5], ['all-time high', 2.5], ['beats estimates', 2.5], ['beat estimates', 2.5], ['profit jumps', 2.5], ['profit surges', 3], ['profit soars', 3], ['net profit rises', 2], ['strong results', 2.5], ['upgrade', 2], ['upgraded', 2], ['target price raised', 2], ['raises target', 2], ['buy rating', 1.5], ['bags order', 2], ['wins order', 2], ['order win', 2], ['secures order', 2], ['letter of award', 1.5], ['bonus issue', 1.5], ['buyback', 1.5], ['special dividend', 1.5], ['dividend', 0.8], ['stock split', 0.8], ['approval', 1], ['usfda approval', 2], ['capacity expansion', 1.2], ['expansion', 0.8], ['acquires', 0.8], ['stake buy', 1], ['promoter buys', 1.5], ['promoters increase stake', 1.5], ['margin expansion', 1.5], ['revenue growth', 1.2], ['turnaround', 1.5], ['debt free', 1.5], ['reduces debt', 1.2], ['rating upgrade', 2], ['outperform', 1.5], ['rallies', 1.5], ['surges', 1.5], ['soars', 1.8], ['jumps', 1.2], ['gains', 0.8], ['rises', 0.7], ['higher', 0.5], ['strong', 0.8], ['robust', 1], ['growth', 0.6], ['profit', 0.4], ['bullish', 1.2], ['upper circuit', 2], ['breakout', 1], ['inclusion', 1],
  // strong negative
  ['net loss', -2], ['loss widens', -2.5], ['profit falls', -2], ['profit drops', -2], ['profit declines', -2], ['profit plunges', -3], ['misses estimates', -2.5], ['miss estimates', -2.5], ['weak results', -2.5], ['downgrade', -2], ['downgraded', -2], ['target price cut', -2], ['cuts target', -2], ['sell rating', -1.5], ['show cause', -2], ['penalty', -1.5], ['fine', -1], ['sebi order', -2], ['sebi bans', -3], ['ban', -1.5], ['fraud', -3], ['raid', -2.5], ['income tax search', -2.5], ['ed raid', -3], ['tax demand', -1.5], ['gst notice', -1.2], ['default', -2.5], ['insolvency', -3], ['nclt', -1.5], ['resigns', -1.5], ['resignation', -1.5], ['auditor resigns', -3], ['pledge', -1], ['pledged shares', -1.5], ['promoter sells', -1.5], ['stake sale', -1], ['offer for sale', -0.8], ['block deal', 0], ['lower circuit', -2], ['plunges', -2], ['plummets', -2.5], ['crashes', -2.5], ['tanks', -2], ['slumps', -1.8], ['falls', -1], ['drops', -1], ['declines', -0.9], ['slips', -0.8], ['lower', -0.5], ['weak', -1], ['concern', -0.8], ['probe', -1.5], ['lawsuit', -1.2], ['recall', -1.5], ['warning letter', -2], ['import alert', -2], ['strike', -1], ['fire at', -1.5], ['shutdown', -1.5], ['margin pressure', -1.5], ['rating downgrade', -2], ['asm framework', -1], ['surveillance', -0.8], ['bearish', -1.2], ['exclusion', -1],
];
const LEX_SORTED = LEX.map(([p, w]) => [p, w, p.split(' ').length]).sort((a, b) => b[2] - a[2] || b[0].length - a[0].length);
const NEG = /\b(not|no|never|fails? to|without|denies|denied|unlikely|barely)\b/;
const INTENS = /\b(sharply|massive|huge|record|biggest|multi-?year|steep|strong(ly)?)\b/;
const CAT_PRIOR = { regulatory: -0.6, pledge: -0.4, order_win: 0.5, buyback: 0.5, bonus: 0.3, dividend: 0.2, credit_rating: 0, management: -0.1 };

function norm(s) { return ' ' + String(s || '').toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9%' -]/g, ' ').replace(/\s+/g, ' ').trim() + ' '; }
/** Score one text. returns {score, raw, hits:[{phrase, w}]} */
function scoreText(text, { category } = {}) {
  let t = norm(text); let raw = 0; const hits = [];
  for (const [p, w] of LEX_SORTED) {
    const needle = ' ' + p + ' '; let i = t.indexOf(needle);
    while (i !== -1) {
      const before = t.slice(Math.max(0, i - 25), i); let ww = w;
      if (NEG.test(before)) ww = -w * 0.8;
      if (INTENS.test(before + t.slice(i, i + needle.length + 15))) ww *= 1.3;
      raw += ww; hits.push({ phrase: p, w: +ww.toFixed(2) });
      t = t.slice(0, i) + ' ' + '#'.repeat(needle.length - 2) + ' ' + t.slice(i + needle.length); // consume (no double-count of sub-phrases)
      i = t.indexOf(needle);
    }
  }
  // percentage moves "up 8%" / "down 5%"
  const pm = t.match(/\b(up|gains?|rises?|jumps?|surges?)\s+(\d{1,2}(\.\d)?)\s?%/); if (pm) { raw += Math.min(2, Number(pm[2]) / 4); hits.push({ phrase: pm[0].trim(), w: +Math.min(2, Number(pm[2]) / 4).toFixed(2) }); }
  const nm = t.match(/\b(down|falls?|drops?|slips?|declines?|plunges?)\s+(\d{1,2}(\.\d)?)\s?%/); if (nm) { raw -= Math.min(2, Number(nm[2]) / 4); hits.push({ phrase: nm[0].trim(), w: -(+Math.min(2, Number(nm[2]) / 4).toFixed(2)) }); }
  if (category && CAT_PRIOR[category]) { raw += CAT_PRIOR[category]; hits.push({ phrase: 'category:' + category, w: CAT_PRIOR[category] }); }
  const score = Math.tanh(raw / 3);
  return { score: +score.toFixed(3), raw: +raw.toFixed(2), hits, label: label(score) };
}
const label = (s) => (s >= 0.25 ? 'positive' : s <= -0.25 ? 'negative' : 'neutral');
/** Aggregate items (each {title, detail?, ts, official, category}). Recency half-life (hours), official weight 1.5. */
function aggregate(items, { now = Date.now(), halfLifeH = 48, maxAgeDays = 14 } = {}) {
  let wsum = 0; let s = 0; const scored = [];
  for (const it of items || []) {
    if (it.ts && now - it.ts > maxAgeDays * 86400e3) continue;
    const r = scoreText(`${it.title}. ${it.kind === 'news' ? '' : it.detail || ''}`, { category: it.category });
    const ageH = it.ts ? Math.max(0, (now - it.ts) / 3600e3) : halfLifeH * 2;
    const w = Math.pow(0.5, ageH / halfLifeH) * (it.official ? 1.5 : 1) * (r.hits.length ? 1 : 0.3);
    wsum += w; s += w * r.score; scored.push({ id: it.id, title: it.title, score: r.score, label: r.label, weight: +w.toFixed(3), hits: r.hits.slice(0, 6) });
  }
  const score = wsum ? s / wsum : 0;
  const pos = scored.filter((x) => x.label === 'positive').length; const neg = scored.filter((x) => x.label === 'negative').length;
  return { score: +score.toFixed(3), label: label(score), n: scored.length, positive: pos, negative: neg, neutral: scored.length - pos - neg, items: scored.sort((a, b) => b.weight - a.weight), method: 'offline lexicon (heuristic)' };
}
/** Build a privacy-safe payload for optional AI scoring: headlines + public metadata only. */
function aiPayload(symbol, items, max = 25) { return { symbol, headlines: (items || []).slice(0, max).map((i) => ({ title: String(i.title).slice(0, 220), source: i.source, date: i.ts ? new Date(i.ts).toISOString().slice(0, 10) : i.eventDate || null, official: !!i.official, category: i.category })) }; }
module.exports = { scoreText, aggregate, aiPayload, LEX, label };
