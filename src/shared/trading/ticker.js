'use strict';
/**
 * Kite Connect v3 WebSocket binary packet parser (no dependencies).
 * Frame: int16 packet count, then per packet: int16 length + packet bytes. Big-endian.
 * Packet sizes: 8 (LTP), 28 (index quote), 32 (index full), 44 (quote), 184 (full with 5-level depth).
 * Prices are in paise (/100); CDS currency segment /1e7; BCD /1e4.
 * Docs: https://kite.trade/docs/connect/v3/websocket/
 */
const SEGMENT = { NSE: 1, NFO: 2, CDS: 3, BSE: 4, BFO: 5, BCD: 6, MCX: 7, MCXSX: 8, INDICES: 9 };

function divisorOf(token) {
  const seg = token & 0xff;
  if (seg === SEGMENT.CDS) return 10000000;
  if (seg === SEGMENT.BCD) return 10000;
  return 100;
}

function toView(buf) {
  if (buf instanceof DataView) return buf;
  if (buf instanceof ArrayBuffer) return new DataView(buf);
  if (ArrayBuffer.isView(buf)) return new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  throw new TypeError('binary frame expected');
}

/** Split a frame into packet DataViews. Returns [] for heartbeats (1 byte) or malformed frames. */
function splitPackets(buf) {
  const v = toView(buf);
  if (v.byteLength < 2) return [];
  const n = v.getInt16(0);
  const out = []; let off = 2;
  for (let i = 0; i < n; i++) {
    if (off + 2 > v.byteLength) break;
    const len = v.getInt16(off); off += 2;
    if (len <= 0 || off + len > v.byteLength) break;
    out.push(new DataView(v.buffer, v.byteOffset + off, len)); off += len;
  }
  return out;
}

function parsePacket(p, recvTs = Date.now()) {
  const len = p.byteLength;
  if (len < 8) return null;
  const token = p.getUint32(0);
  const seg = token & 0xff;
  const div = divisorOf(token);
  const i32 = (o) => p.getInt32(o);
  const price = (o) => i32(o) / div;
  const t = { instrument_token: token, segment: seg, tradable: seg !== SEGMENT.INDICES, last_price: price(4), recv_ts: recvTs };
  if (len === 8) { t.mode = 'ltp'; return t; }
  if (seg === SEGMENT.INDICES || len === 28 || len === 32) {
    if (len < 28) return t;
    t.mode = len >= 32 ? 'full' : 'quote';
    t.ohlc = { high: price(8), low: price(12), open: price(16), close: price(20) };
    t.change = price(24);
    t.change_pct = t.ohlc.close ? ((t.last_price - t.ohlc.close) / t.ohlc.close) * 100 : 0;
    if (len >= 32) t.exchange_timestamp = i32(28) * 1000;
    return t;
  }
  if (len < 44) return t;
  t.mode = 'quote';
  t.last_traded_quantity = i32(8);
  t.average_traded_price = price(12);
  t.volume_traded = i32(16);
  t.total_buy_quantity = i32(20);
  t.total_sell_quantity = i32(24);
  t.ohlc = { open: price(28), high: price(32), low: price(36), close: price(40) };
  t.change_pct = t.ohlc.close ? ((t.last_price - t.ohlc.close) / t.ohlc.close) * 100 : 0;
  if (len >= 184) {
    t.mode = 'full';
    t.last_trade_time = i32(44) * 1000;
    t.oi = i32(48); t.oi_day_high = i32(52); t.oi_day_low = i32(56);
    t.exchange_timestamp = i32(60) * 1000;
    const buy = []; const sell = [];
    for (let i = 0; i < 10; i++) {
      const o = 64 + i * 12;
      const e = { quantity: i32(o), price: price(o + 4), orders: p.getInt16(o + 8) };
      (i < 5 ? buy : sell).push(e);
    }
    t.depth = { buy, sell };
  }
  return t;
}

/** Parse one binary WebSocket message into ticks. */
function parseBinary(buf, recvTs = Date.now()) {
  return splitPackets(buf).map((p) => parsePacket(p, recvTs)).filter(Boolean);
}

/** Parse a text message (order postbacks, errors, broker messages). */
function parseText(s) {
  try { const m = JSON.parse(s); return m && typeof m === 'object' ? m : null; } catch { return null; }
}

/** Build a frame (used by tests and the paper simulator). packets: Buffer[] */
function buildFrame(packets) {
  const total = 2 + packets.reduce((a, p) => a + 2 + p.length, 0);
  const b = Buffer.alloc(total); b.writeInt16BE(packets.length, 0); let off = 2;
  for (const p of packets) { b.writeInt16BE(p.length, off); off += 2; p.copy(b, off); off += p.length; }
  return b;
}

/** Build a 184-byte full packet from a tick-like object (prices in rupees). For tests. */
function buildFullPacket(t) {
  const b = Buffer.alloc(184); const d = divisorOf(t.token); const px = (v) => Math.round(v * d);
  b.writeUInt32BE(t.token, 0); b.writeInt32BE(px(t.ltp), 4); b.writeInt32BE(t.ltq || 0, 8); b.writeInt32BE(px(t.atp || 0), 12);
  b.writeInt32BE(t.volume || 0, 16); b.writeInt32BE(t.tbq || 0, 20); b.writeInt32BE(t.tsq || 0, 24);
  b.writeInt32BE(px(t.open || 0), 28); b.writeInt32BE(px(t.high || 0), 32); b.writeInt32BE(px(t.low || 0), 36); b.writeInt32BE(px(t.close || 0), 40);
  b.writeInt32BE(t.ltt || 0, 44); b.writeInt32BE(t.oi || 0, 48); b.writeInt32BE(t.oiHigh || 0, 52); b.writeInt32BE(t.oiLow || 0, 56); b.writeInt32BE(t.exTs || 0, 60);
  const lv = [...(t.bids || []), ...Array(5).fill({ q: 0, p: 0, o: 0 })].slice(0, 5).concat([...(t.asks || []), ...Array(5).fill({ q: 0, p: 0, o: 0 })].slice(0, 5));
  lv.forEach((e, i) => { const o = 64 + i * 12; b.writeInt32BE(e.q, o); b.writeInt32BE(px(e.p), o + 4); b.writeInt16BE(e.o, o + 8); });
  return b;
}

module.exports = { SEGMENT, divisorOf, splitPackets, parsePacket, parseBinary, parseText, buildFrame, buildFullPacket };
