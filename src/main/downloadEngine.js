'use strict';
/**
 * Jiv download engine (v0.14.0), I/O side: runs one segmented download.
 *  - `request(url, { headers })` is injected: Electron's net.request bound to the tab's session in the app (so cookies,
 *    the proxy and Tor's fail-closed proxy apply), a Node http client in unit tests.
 *  - Data goes to `<final>.jivpart` with positional writes; the segment table (durable positions only) is persisted by
 *    the downloads manager so a crash or restart resumes where the disk really was.
 *  - Resume re-checks the validator (strong ETag / Last-Modified); a changed file restarts from zero.
 *  - Retries with back-off, rotates through mirror URLs, honours per-download and global speed limits.
 */
const fs = require('fs');
const S = require('../shared/segmentedDownload');

const FLUSH_BYTES = 1024 * 1024; // persist progress at most every 1 MB per segment
const STALL_MS = 30000;

/**
 * @param o.url, o.mirrors[]
 * @param o.partPath
 * @param o.connections
 * @param o.request (url, {headers}) => Promise<{status, headers, stream: AsyncIterable<Buffer>, abort()}>
 * @param o.state   restored engine state or null
 * @param o.limiters () => TokenBucket[]  speed limiters (per-download, global)
 * @param o.onProgress ({received, total, segments})
 * @param o.onPersist (state)
 * @param o.maxRetries
 */
class EngineDownload {
  constructor(o) {
    this.o = o;
    this.urls = [o.url, ...(o.mirrors || [])];
    this.partPath = o.partPath;
    this.connections = S.clampConnections(o.connections, 4);
    this.maxRetries = o.maxRetries ?? 6;
    const st = o.state && S.restoreState(o.state);
    this.size = st ? st.size : 0;
    this.ranged = st ? !!st.ranged : false;
    this.validator = st ? st.validator : null;
    this.segments = st ? st.segments : [];
    this.resumed = !!st;
    this.fd = null;
    this.stopped = false;
    this.failures = 0;
    this.active = new Set(); // abort handles
    this.closed = new Promise((r) => { this._closedResolve = r; });
  }

  state() {
    return S.serializeState({ partPath: this.partPath, size: this.size, ranged: this.ranged, validator: this.validator, connections: this.connections, mirrors: this.urls.slice(1), segments: this.segments });
  }
  received() { return this.ranged ? S.durableBytes(this.segments) : (this.segments[0] ? Math.min(this.segments[0].pos, this.segments[0].durable ?? this.segments[0].pos) : 0); }
  persist() { try { this.o.onPersist && this.o.onPersist(this.state()); } catch { /* ignore */ } }

  async probe() {
    for (let i = 0; i < this.urls.length; i++) {
      const url = S.pickSource(this.urls, this.failures);
      try {
        const res = await this.o.request(url, { headers: { Range: 'bytes=0-0', 'Accept-Encoding': 'identity' } });
        try { return { url, ...S.probeResult(res) }; } finally { try { res.abort(); } catch { /* */ } }
      } catch (e) { this.failures++; if (i === this.urls.length - 1) throw e; }
    }
    throw new Error('No download source');
  }

  /** Probe + decide fresh start vs resume. Returns { restarted: boolean }. */
  async prepare() {
    const p = await this.probe();
    if (!p.ok) { const e = new Error(`Server returned HTTP ${p.status}`); e.status = p.status; throw e; }
    let restarted = false;
    const haveFile = fs.existsSync(this.partPath);
    if (this.resumed && this.segments.length && haveFile) {
      const same = p.ranged && this.ranged && p.size === this.size && S.validatorMatches(this.validator, p.validator);
      if (!same) { restarted = true; this.segments = []; }
    } else if (this.resumed) { restarted = true; this.segments = []; }
    if (!this.segments.length) {
      this.size = p.size; this.ranged = p.ranged; this.validator = p.validator;
      // no ranges: one connection; with a known size its end is checked, so a cut connection is retried from zero
      this.segments = p.ranged && p.size ? S.planSegments(p.size, this.connections) : [{ start: 0, end: p.size ? p.size - 1 : -1, pos: 0, durable: 0 }];
    }
    this.fd = await fs.promises.open(this.partPath, haveFile && !restarted && this.resumed ? 'r+' : 'w');
    if (restarted) await this.fd.truncate(0);
    if (!p.ranged) { this.segments = [{ start: 0, end: -1, pos: 0, durable: 0 }]; await this.fd.truncate(0); }
    this.persist();
    return { restarted, probe: p };
  }

  /** Run until complete. Resolves { ok } or rejects with the last error; resolves { paused: true } when paused. */
  async run() {
    this.stopped = false; this.paused = false;
    const n = this.ranged && this.size ? Math.min(this.connections, this.segments.length || 1) : 1;
    const workers = [];
    for (let i = 0; i < Math.max(1, n); i++) workers.push(this.worker());
    const results = await Promise.allSettled(workers);
    try { if (this.fd) { await this.fd.sync(); } } catch { /* */ }
    this.persist();
    if (this.paused) return { paused: true };
    const bad = results.find((r) => r.status === 'rejected');
    if (bad) throw bad.reason;
    if (this.ranged && this.size && this.segments.some((s) => !S.isDone(s))) throw new Error('Download ended before all segments finished');
    return { ok: true };
  }

  pause() { this.paused = true; this.stopAll(); }
  cancel() { this.cancelled = true; this.stopAll(); }
  stopAll() {
    this.stopped = true;
    for (const a of this.active) { try { a(); } catch { /* */ } }
    this.active.clear();
  }

  nextSegment() {
    const free = this.segments.find((s) => !s.running && !S.isDone(s));
    if (free) return free;
    if (!this.ranged) return null;
    return S.splitSlowest(this.segments);
  }

  async worker() {
    for (;;) {
      if (this.stopped) return;
      const seg = this.nextSegment();
      if (!seg) return;
      seg.running = true;
      try { await this.segment(seg); } finally { seg.running = false; seg.speed = 0; }
    }
  }

  async segment(seg) {
    let attempt = 0;
    while (!this.stopped && (seg.end < 0 || seg.pos <= seg.end)) {
      try {
        await this.fetchInto(seg);
        attempt = 0;
        if (seg.end < 0) { if (!this.stopped) seg.complete = true; break; } // open-ended stream finished (v0.14 fix: was re-fetched forever)
      } catch (e) {
        if (this.stopped) return;
        if (e.restart) continue;
        if (e.fatal || ++attempt > this.maxRetries) throw e;
        this.failures++; // rotate to the next mirror on the next try
        await new Promise((r) => setTimeout(r, S.backoffMs(attempt)));
        if (!this.ranged) { seg.pos = 0; seg.durable = 0; await this.fd.truncate(0); }
      }
    }
  }

  async fetchInto(seg) {
    const url = S.pickSource(this.urls, this.failures);
    const headers = { 'Accept-Encoding': 'identity' };
    if (this.ranged) {
      headers.Range = seg.end >= 0 ? `bytes=${seg.pos}-${seg.end}` : `bytes=${seg.pos}-`;
      if (this.validator && this.validator.etag) headers['If-Range'] = this.validator.etag;
      else if (this.validator && this.validator.lastModified) headers['If-Range'] = this.validator.lastModified;
    }
    const res = await this.o.request(url, { headers });
    const abort = () => { try { res.abort(); } catch { /* */ } };
    this.active.add(abort);
    try {
      if (res.status >= 400) { const e = new Error(`Server returned HTTP ${res.status}`); e.status = res.status; e.fatal = [401, 403, 404, 410].includes(res.status) && this.urls.length === 1; throw e; }
      if (this.ranged) {
        if (res.status !== 206) { const e = new Error('Server stopped supporting resume'); e.fatal = true; throw e; }
        const cr = S.parseContentRange(headerOf(res.headers, 'content-range'));
        if (cr && cr.start !== seg.pos) { const e = new Error('Server returned the wrong byte range'); throw e; }
        if (cr && cr.total != null && this.size && cr.total !== this.size) { const e = new Error('The file changed on the server'); e.fatal = true; throw e; }
      }
      let pending = []; let pendingLen = 0; let pendingStart = seg.pos;
      let lastData = Date.now(); let lastPersist = seg.durable; let speedAt = Date.now(); let speedBytes = 0;
      const flush = async () => {
        if (!pendingLen) return;
        const buf = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingLen);
        await this.fd.write(buf, 0, buf.length, pendingStart);
        seg.durable = pendingStart + buf.length;
        pending = []; pendingLen = 0; pendingStart = seg.durable;
        if (seg.durable - lastPersist >= FLUSH_BYTES) { lastPersist = seg.durable; this.persist(); }
      };
      const limiters = () => (this.o.limiters ? this.o.limiters() : []);
      const stall = setInterval(() => { if (Date.now() - lastData > STALL_MS) { abort(); } }, 5000);
      try {
        for await (const chunk0 of res.stream) {
          if (this.stopped) break;
          let chunk = Buffer.isBuffer(chunk0) ? chunk0 : Buffer.from(chunk0);
          lastData = Date.now();
          // never write past the segment end (a server may ignore the end of the range)
          if (seg.end >= 0 && seg.pos + chunk.length > seg.end + 1) chunk = chunk.subarray(0, seg.end + 1 - seg.pos);
          let off = 0;
          while (off < chunk.length) {
            if (this.stopped) break;
            let allowed = chunk.length - off;
            // Peek how much every limiter allows, then consume only that much from each (no double-charging).
            const ls = limiters();
            for (const l of ls) { l.refill(Date.now()); if (l.limit) allowed = Math.min(allowed, Math.floor(l.tokens)); }
            if (allowed <= 0) {
              let wait = 20;
              for (const l of limiters()) wait = Math.max(wait, l.waitMs(16 * 1024));
              await new Promise((r) => setTimeout(r, Math.min(wait, 1000)));
              continue;
            }
            for (const l of ls) if (l.limit) l.tokens -= allowed;
            const piece = chunk.subarray(off, off + allowed);
            if (!pendingLen) pendingStart = seg.pos;
            pending.push(piece); pendingLen += piece.length;
            seg.pos += piece.length; off += piece.length;
            speedBytes += piece.length;
            if (pendingLen >= 512 * 1024) await flush();
          }
          const now = Date.now();
          if (now - speedAt >= 1000) { seg.speed = speedBytes / ((now - speedAt) / 1000); speedAt = now; speedBytes = 0; }
          this.o.onProgress && this.o.onProgress({ received: this.received(), total: this.size, segments: this.segments });
          if (seg.end >= 0 && seg.pos > seg.end) break;
        }
      } finally { clearInterval(stall); }
      await flush();
      if (this.stopped) return;
      if (seg.end >= 0 && seg.pos <= seg.end) throw new Error('Connection closed early');
    } finally { this.active.delete(abort); abort(); }
  }

  async close() {
    this.stopAll();
    if (this.fd) { try { await this.fd.sync(); } catch { /* */ } try { await this.fd.close(); } catch { /* */ } this.fd = null; }
    this._closedResolve();
  }
}

function headerOf(h, name) {
  if (!h) return undefined;
  const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
  const v = k ? h[k] : undefined;
  return Array.isArray(v) ? v[0] : v;
}

module.exports = { EngineDownload };
