'use strict';

const market = require('./market');
const charges = require('./charges');

const BAR = 5 * 60 * 1000;
const HOLD_BARS = 12;
const NOTIONAL = 25000;
const SLIPPAGE = 0.0005;
const MIN_SAMPLE = 12;
const HISTORY_LIMIT = 120;
const round = (n) => Math.round(n * 100) / 100;

function capture(snapshot, observation, item) {
  if (!snapshot || !observation || !Number.isFinite(observation.price) || !(snapshot.atr > 0)) return null;
  const side = observation.range === 'Above prior high' ? 'BUY' : observation.range === 'Below prior low' ? 'SELL' : null;
  if (!side) return null;
  const time = market.ist(observation.at);
  return {
    session: time.date, at: observation.at, side, reference: observation.price, atr: snapshot.atr,
    exchange: item.exchange, tickSize: Number(item.tick_size) > 0 ? Number(item.tick_size) : 0.05,
    band: time.min < 10 * 60 + 30 ? 'Opening' : time.min < 13 * 60 + 30 ? 'Midday' : 'Afternoon',
    volumePace: observation.volumePace, status: 'pending',
  };
}

function append(history, signal) {
  if (!signal || history.some((x) => x.session === signal.session && x.side === signal.side)) return history;
  return [...history, signal].slice(-HISTORY_LIMIT);
}

function settle(signal, intraday) {
  const first = (Math.floor(signal.at / BAR) + 1) * BAR;
  const end = Date.parse(signal.session + 'T15:30:00+05:30');
  if (first >= end) return { ...signal, status: 'no-entry' };
  const byTime = new Map(intraday.map((bar) => [bar.time * 1000, bar]));
  const opening = byTime.get(first);
  if (!opening) return null;
  const dir = signal.side === 'BUY' ? 1 : -1;
  const tick = signal.tickSize;
  const adverse = (price, side) => Math.max(tick, (side === 1 ? Math.ceil(price * (1 + SLIPPAGE) / tick - 1e-9)
    : Math.floor(price * (1 - SLIPPAGE) / tick + 1e-9)) * tick);
  const entry = adverse(opening.open, dir);
  const qty = Math.floor(NOTIONAL / entry);
  const risk = Math.ceil(Math.max(signal.atr * 0.25, entry * 0.0035) / tick) * tick;
  const stop = entry - dir * risk;
  const target = entry + dir * risk * 2;
  if (!qty || !(stop > 0 && target > 0)) return { ...signal, status: 'no-entry' };

  const position = { ...signal, entryAt: first, entry: round(entry), stop: round(stop), target: round(target), qty };
  function finish(status, price, exitAt) {
    const exit = adverse(price, -dir);
    const { net, total } = charges.calc({ segment: 'equity_intraday', exchange: signal.exchange, qty, buy: dir > 0 ? entry : exit, sell: dir > 0 ? exit : entry });
    return { ...position, status, exit: round(exit), exitAt, net, fees: total, netR: round(net / (risk * qty)) };
  }

  const until = Math.min(end, first + HOLD_BARS * BAR);
  for (let at = first; at < until; at += BAR) {
    const bar = byTime.get(at);
    if (!bar) return null;
    const stopAtOpen = dir * (bar.open - stop) <= 0;
    const targetAtOpen = dir * (bar.open - target) >= 0;
    if (stopAtOpen) return finish('stop', bar.open, at);
    if (targetAtOpen) return finish('target', target, at);
    const epsilon = tick / 10000;
    const hitStop = dir * ((dir > 0 ? bar.low : bar.high) - stop) <= epsilon;
    const hitTarget = dir * ((dir > 0 ? bar.high : bar.low) - target) >= -epsilon;
    if (hitStop && hitTarget) return { ...position, status: 'ambiguous', exitAt: at + BAR };
    if (hitStop) return finish('stop', stop, at + BAR);
    if (hitTarget) return finish('target', target, at + BAR);
    if (at + BAR === until) return finish('timeout', bar.close, until);
  }
  return null;
}

function review(history, intraday, through) {
  return history.map((row) => {
    if (row.status !== 'pending' || row.session > through) return row;
    const next = settle(row, intraday);
    if (next) return next;
    const age = Date.parse(through) - Date.parse(row.session);
    return age > 16 * 86400000 ? { ...row, status: 'missing' } : row;
  });
}

function summarize(history) {
  const resolved = history.filter((x) => Number.isFinite(x.netR));
  return {
    count: resolved.length,
    wins: resolved.filter((x) => x.net > 0).length,
    target: resolved.filter((x) => x.status === 'target').length,
    stop: resolved.filter((x) => x.status === 'stop').length,
    timeout: resolved.filter((x) => x.status === 'timeout').length,
    unresolved: history.length - resolved.length,
    avgR: resolved.length >= MIN_SAMPLE ? round(resolved.reduce((sum, r) => sum + r.netR, 0) / resolved.length) : null,
  };
}

module.exports = { MIN_SAMPLE, capture, append, review, summarize };
