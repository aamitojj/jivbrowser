'use strict';

const market = require('./market');
const ind = require('./indicators');

const OPEN = 9 * 60 + 15;
const CLOSE = 15 * 60 + 30;
const BUCKETS = (CLOSE - OPEN) / 5;
const LIMIT = 60;
const round = (n) => Number.isFinite(n) ? Math.round(n * 100) / 100 : null;

function lastCompletedSession(now) {
  for (let day = 0; day < 14; day++) {
    const t = market.ist(now - day * 86400000);
    if (t.dow !== 0 && t.dow !== 6 && !market.isHoliday(t.date) && (day > 0 || t.min >= CLOSE + 15)) return t.date;
  }
  return null;
}

function summarize(daily, intraday, session) {
  const days = daily.filter((c) => market.ist(c.time * 1000).date <= session);
  const c = days.at(-1);
  if (!c || market.ist(c.time * 1000).date !== session) return null;
  const closes = days.map((d) => d.close);
  const avg20 = ind.last(ind.sma(closes, 20));
  const past = days.slice(-21, -1);
  const avgVolume = past.length === 20 ? past.reduce((sum, d) => sum + d.volume, 0) / 20 : null;
  const byDay = new Map();
  for (const bar of intraday) {
    const t = market.ist(bar.time * 1000);
    const bucket = (t.min - OPEN) / 5;
    if (t.date > session || !Number.isInteger(bucket) || bucket < 0 || bucket >= BUCKETS || !(bar.volume >= 0)) continue;
    if (!byDay.has(t.date)) byDay.set(t.date, new Map());
    byDay.get(t.date).set(bucket, bar.volume);
  }
  const samples = [...byDay.entries()].filter(([, bars]) => bars.size === BUCKETS).sort(([a], [b]) => b.localeCompare(a)).slice(0, 10);
  const cumulative = Array(BUCKETS + 1).fill(0);
  if (samples.length >= 3) {
    for (let i = 0; i < BUCKETS; i++) {
      cumulative[i + 1] = cumulative[i] + samples.reduce((sum, [, bars]) => sum + bars.get(i), 0) / samples.length;
    }
  }
  return {
    session, close: c.close, high: c.high, low: c.low, volume: c.volume,
    sma20: round(avg20), atr: round(ind.last(ind.atr(days))), rsi: round(ind.last(ind.rsi(closes))),
    relativeVolume: avgVolume > 0 ? round(c.volume / avgVolume) : null,
    baselineSessions: samples.length, cumulative: samples.length >= 3 ? cumulative.map(Math.round) : [],
  };
}

function observe(study, tick, now) {
  if (!study || !tick || !(tick.last_price > 0) || market.status(now, 'NSE').session !== 'open') return null;
  const session = lastCompletedSession(now);
  const ts = Number(tick.exchange_timestamp);
  if (study.session !== session || !Number.isFinite(ts) || now - ts > 30000 || ts > now + 2000) return null;
  const t = market.ist(ts);
  if (t.date !== market.ist(now).date || t.min < OPEN || t.min >= CLOSE) return null;
  const slot = (t.min + t.sec / 60 - OPEN) / 5;
  const i = Math.floor(slot);
  const values = study.cumulative;
  const expected = values[i] + (values[i + 1] - values[i]) * (slot - i);
  const volumePace = slot >= 1 && expected > 0 && tick.volume_traded > 0 ? round(tick.volume_traded / expected) : null;
  return {
    at: ts, price: tick.last_price, volumePace,
    range: tick.last_price > study.high ? 'Above prior high' : tick.last_price < study.low ? 'Below prior low' : 'Inside prior range',
  };
}

module.exports = { LIMIT, lastCompletedSession, summarize, observe };
