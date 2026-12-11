'use strict';
/**
 * Jiv download engine (v0.14.0): multi-connection segmented HTTP downloads, pure logic.
 *
 *  - plans byte-range segments and re-splits the segment that would finish last when a connection frees up
 *  - only bytes confirmed written to disk count as done (a crash never leaves a hole that is marked done)
 *  - validators (strong ETag / Last-Modified) are checked on resume; a changed file restarts from zero
 *  - per-download and global speed limits (token bucket), exponential back-off with jitter, mirror rotation
 *  - persistence format for resume after a crash or restart
 * The I/O (network, files) lives in src/main/downloadEngine.js. Pure module: no Electron.
 */

const MIN_SPLIT = 512 * 1024;          // don't split pieces smaller than 512 KB
const MIN_SEGMENTED_SIZE = 1024 * 1024; // files under 1 MB use one connection

function clampConnections(n, fallback = 4) {
  const v = Math.round(Number(n));
  return [1, 2, 4, 6, 8].includes(v) ? v : fallback;
}

/** Initial segments: equal pieces, one per connection (fewer for small files). */
function planSegments(size, connections) {
  size = Math.max(0, Math.floor(Number(size) || 0));
  if (!size) return [{ start: 0, end: -1, pos: 0, durable: 0 }]; // unknown size: one open-ended stream
  let n = clampConnections(connections);
  n = Math.max(1, Math.min(n, Math.floor(size / MIN_SPLIT) || 1));
  if (size < MIN_SEGMENTED_SIZE) n = 1;
  const out = [];
  const piece = Math.floor(size / n);
  for (let i = 0; i < n; i++) {
    const start = i * piece;
    const end = i === n - 1 ? size - 1 : start + piece - 1;
    out.push({ start, end, pos: start, durable: start });
  }
  return out;
}

const remaining = (s) => (s.end < 0 ? Infinity : Math.max(0, s.end - s.pos + 1));
// an open-ended segment (size unknown, no ranges) is done once its stream ended cleanly (`complete`)
const isDone = (s) => !!s.complete || (s.end >= 0 && s.pos > s.end);

/**
 * Give a free connection part of the running segment that would finish last (remaining / speed).
 * Mutates segments. Returns the new segment or null.
 */
function splitSlowest(segments, { minSplit = MIN_SPLIT } = {}) {
  const running = segments.filter((s) => s.running && s.end >= 0 && remaining(s) >= 2 * minSplit);
  if (!running.length) return null;
  const speeds = segments.filter((s) => s.running && s.speed > 0).map((s) => s.speed).sort((a, b) => a - b);
  const median = speeds.length ? speeds[Math.floor(speeds.length / 2)] : 0;
  const finish = (s) => remaining(s) / Math.max(1, s.speed || median || 1);
  let best = running[0];
  for (const s of running) if (finish(s) > finish(best)) best = s;
  const rem = remaining(best);
  const vOld = best.speed || 0; const vNew = median || vOld;
  let frac = vOld > 0 && vNew > 0 ? vNew / (vOld + vNew) : 0.5;
  frac = Math.min(0.9, Math.max(0.1, frac));
  const newLen = Math.max(minSplit, Math.min(rem - minSplit, Math.floor(rem * frac)));
  const mid = best.end - newLen + 1;
  const seg = { start: mid, end: best.end, pos: mid, durable: mid };
  best.end = mid - 1;
  segments.splice(segments.indexOf(best) + 1, 0, seg);
  return seg;
}

/** Bytes really on disk. */
function durableBytes(segments) {
  let n = 0;
  for (const s of segments || []) n += Math.max(0, Math.min(s.pos, s.durable ?? s.pos) - s.start);
  return n;
}
function receivedBytes(segments) {
  let n = 0;
  for (const s of segments || []) n += Math.max(0, s.pos - s.start);
  return n;
}

/** Parse "bytes 0-0/12345" → { start, end, total } (total null when "*"). */
function parseContentRange(v) {
  const m = /^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(String(v || ''));
  if (!m) return null;
  return { start: Number(m[1]), end: Number(m[2]), total: m[3] === '*' ? null : Number(m[3]) };
}

const header = (h, name) => {
  if (!h) return undefined;
  const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
  const v = k ? h[k] : undefined;
  return Array.isArray(v) ? v[0] : v;
};

/** Decide from the probe (Range: bytes=0-0) whether the server supports ranged, resumable downloads. */
function probeResult({ status, headers }) {
  const cr = parseContentRange(header(headers, 'content-range'));
  const etag = header(headers, 'etag');
  const lm = header(headers, 'last-modified');
  const strongEtag = etag && !/^W\//i.test(String(etag)) ? String(etag) : null;
  const encoding = String(header(headers, 'content-encoding') || '').toLowerCase();
  const ranged = status === 206 && !!cr && cr.total != null && (!encoding || encoding === 'identity');
  const size = ranged ? cr.total : (status === 200 ? Number(header(headers, 'content-length')) || 0 : 0);
  return {
    ok: status >= 200 && status < 300,
    status,
    ranged,
    size,
    // Resume needs ranges and a validator so a changed file is never stitched to old bytes.
    resumable: ranged && !!(strongEtag || lm),
    validator: strongEtag ? { etag: strongEtag } : lm ? { lastModified: String(lm) } : null,
    mime: String(header(headers, 'content-type') || '').split(';')[0].trim(),
  };
}

/** On resume: does the server's current validator match the one saved with the partial file? */
function validatorMatches(saved, current) {
  if (!saved || !current) return false;
  if (saved.etag && current.etag) return saved.etag === current.etag;
  if (saved.lastModified && current.lastModified) return saved.lastModified === current.lastModified;
  return false;
}

/** Token bucket for speed limits. limitBps 0 = unlimited. */
class TokenBucket {
  constructor(limitBps, now = Date.now()) { this.limit = Math.max(0, Number(limitBps) || 0); this.tokens = this.limit; this.last = now; }
  setLimit(bps, now = Date.now()) { this.refill(now); this.limit = Math.max(0, Number(bps) || 0); this.tokens = Math.min(this.tokens, this.limit); }
  refill(now) {
    if (!this.limit) return;
    const dt = Math.max(0, now - this.last) / 1000;
    this.tokens = Math.min(this.limit, this.tokens + dt * this.limit); // burst of at most 1 s
    this.last = now;
  }
  /** Take up to n bytes; returns how many are allowed now. */
  take(n, now = Date.now()) {
    if (!this.limit) return n;
    this.refill(now);
    const k = Math.max(0, Math.min(n, Math.floor(this.tokens)));
    this.tokens -= k;
    return k;
  }
  /** ms to wait until at least n bytes (or 1) are available. */
  waitMs(n = 1, now = Date.now()) {
    if (!this.limit) return 0;
    this.refill(now);
    const need = Math.min(n, this.limit) - this.tokens;
    return need <= 0 ? 0 : Math.ceil((need / this.limit) * 1000);
  }
}

/** Exponential back-off with jitter: ~1 s, 2 s, 4 s … capped at 30 s. */
function backoffMs(attempt, rnd = Math.random) {
  const base = Math.min(30000, 1000 * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.75 + rnd() * 0.5));
}

/** Next URL to try: mirrors in order after the failures so far, wrapping to the original. */
function pickSource(urls, failures) {
  const list = (urls || []).filter((u) => /^https?:\/\//i.test(String(u)));
  if (!list.length) return null;
  return list[failures % list.length];
}

/** Persisted engine state (kept inside the download record). Only durable positions are saved. */
function serializeState(e) {
  return {
    v: 1,
    partPath: e.partPath,
    size: e.size || 0,
    ranged: !!e.ranged,
    validator: e.validator || null,
    connections: clampConnections(e.connections),
    speedLimitKBps: Math.max(0, Math.round(Number(e.speedLimitKBps) || 0)),
    mirrors: (e.mirrors || []).filter((u) => /^https?:\/\//i.test(String(u))).slice(0, 10),
    segments: (e.segments || []).map((s) => { const p = Math.min(s.pos, s.durable ?? s.pos); return { start: s.start, end: s.end, pos: p, durable: p }; }),
    retries: e.retries || 0,
  };
}

/** Restore: segments must tile [0, size) without gaps or overlaps, else start again. */
function restoreState(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1 || typeof raw.partPath !== 'string') return null;
  const segs = Array.isArray(raw.segments) ? raw.segments.map((s) => ({ start: Number(s.start), end: Number(s.end), pos: Number(s.pos), durable: Number(s.durable ?? s.pos) })) : [];
  const size = Number(raw.size) || 0;
  if (raw.ranged && size > 0) {
    const sorted = [...segs].sort((a, b) => a.start - b.start);
    let expect = 0;
    for (const s of sorted) {
      if (s.start !== expect || s.end < s.start || s.pos < s.start || s.pos > s.end + 1) return null;
      expect = s.end + 1;
    }
    if (expect !== size) return null;
  }
  return { ...raw, size, segments: segs, mirrors: Array.isArray(raw.mirrors) ? raw.mirrors : [] };
}

module.exports = {
  MIN_SPLIT, MIN_SEGMENTED_SIZE, clampConnections, planSegments, splitSlowest, remaining, isDone, durableBytes, receivedBytes,
  parseContentRange, probeResult, validatorMatches, TokenBucket, backoffMs, pickSource, serializeState, restoreState,
};
