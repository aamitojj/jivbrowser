'use strict';

const { csvRows } = require('./universe');
const market = require('./market');
const study = require('./stockStudy');

const MAX_BYTES = 5 * 1024 * 1024;
const KEEP_SESSIONS = 260;
const columns = {
  symbol: ['SYMBOL', 'TCKRSYMB'],
  exchange: ['EXCHANGE'],
  series: ['SERIES', 'SCTYSRS'],
  date: ['DATE', 'DATE1', 'TIMESTAMP', 'TRADDT'],
  open: ['OPEN', 'OPENPRICE', 'OPNPRIC'],
  high: ['HIGH', 'HIGHPRICE', 'HGHPRIC'],
  low: ['LOW', 'LOWPRICE', 'LWPRIC'],
  close: ['CLOSE', 'CLOSEPRICE', 'CLSPRIC'],
  volume: ['VOLUME', 'TTLTRDQNTY', 'TOTTRDQTY', 'TTLTRADGVOL'],
};
const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function dateKey(value = '') {
  const short = /^(\d{1,2})[- ]([A-Z]{3})[- ](\d{4})$/i.exec(value);
  if (short) {
    const month = months.indexOf(short[2].toUpperCase()) + 1;
    value = [short[3], String(month).padStart(2, '0'), short[1].padStart(2, '0')].join('-');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : null;
}

function read(text, activeKeys, at) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) throw new Error('Choose a CSV file no larger than 5 MB.');
  const rows = csvRows(text);
  if (!rows.length) throw new Error('The CSV has no daily candles.');
  const headers = new Map(Object.keys(rows[0]).map((key) => [key.toUpperCase().replace(/[^A-Z0-9]/g, ''), key]));
  const fields = Object.fromEntries(Object.entries(columns).map(([field, aliases]) =>
    [field, aliases.map((alias) => headers.get(alias)).find(Boolean)]));
  if (['symbol', 'date', 'open', 'high', 'low', 'close', 'volume'].some((key) => !fields[key])) {
    throw new Error('Expected Symbol, Date, Open, High, Low, Close and Volume columns.');
  }

  const completed = study.lastCompletedSession(at);
  const bySymbol = new Map();
  let ignored = 0;
  for (const row of rows) {
    const readField = (field) => (row[fields[field]] || '').toUpperCase();
    const exchange = readField('exchange') || 'NSE';
    const key = exchange + ':' + readField('symbol');
    const series = readField('series');
    const date = dateKey(readField('date'));
    if (!activeKeys.has(key) || (series && series !== 'EQ') || !date || !completed || date > completed || market.isHoliday(date)) {
      ignored++;
      continue;
    }
    const time = Date.parse(date + 'T00:00:00Z') / 1000;
    const { dow } = market.ist(time * 1000);
    const [open, high, low, close, volume] = ['open', 'high', 'low', 'close', 'volume'].map((field) => {
      const value = readField(field);
      return /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
    });
    if (dow === 0 || dow === 6 || ![open, high, low, close].every((price) => Number.isFinite(price) && price > 0)
        || high < Math.max(open, low, close) || low > Math.min(open, close) || !Number.isSafeInteger(volume) || volume < 0) {
      ignored++;
      continue;
    }
    if (!bySymbol.has(key)) bySymbol.set(key, new Map());
    bySymbol.get(key).set(time, { time, open, high, low, close, volume });
  }
  return { bySymbol, ignored };
}

function merge(previous, candles, at) {
  const daily = new Map((previous?.candles || []).map((bar) => [bar.time, bar]));
  for (const [time, bar] of candles) daily.set(time, bar);
  const ordered = [...daily.values()].sort((a, b) => a.time - b.time).slice(-KEEP_SESSIONS);
  const snapshots = ordered.slice(-20).map((bar) => ({
    ...study.summarize(ordered, [], market.ist(bar.time * 1000).date),
    source: 'CSV',
    updatedAt: at,
  }));
  return { candles: ordered, snapshots, at };
}

module.exports = { MAX_BYTES, read, merge };
