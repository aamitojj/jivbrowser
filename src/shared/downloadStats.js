'use strict';
/**
 * Pure helpers for the download manager: speed / ETA from byte samples, status filters,
 * search matching, and display formatting. No Electron / filesystem access.
 */

const FILTERS = ['all', 'active', 'completed', 'failed'];
const ACTIVE = new Set(['progressing', 'paused', 'queued']);
const FAILED = new Set(['interrupted', 'cancelled']);
const COMPLETED = new Set(['completed', 'dangerous']); // dangerous is finished but held

function clampConcurrent(n, fallback = 3) {
  const x = Number(n);
  if (!Number.isFinite(x)) return fallback;
  return Math.max(1, Math.min(10, Math.round(x)));
}

/** Keep a short sliding window of { t, b } samples for speed estimates. */
function pushSample(samples, now, received, maxSamples = 10) {
  const list = Array.isArray(samples) ? samples.slice() : [];
  const b = Math.max(0, Number(received) || 0);
  const t = Number(now) || Date.now();
  const last = list[list.length - 1];
  if (last && t - last.t < 80 && b === last.b) return list;
  list.push({ t, b });
  while (list.length > maxSamples) list.shift();
  // drop samples older than ~4s so a stall shows up quickly
  while (list.length > 2 && t - list[0].t > 4000) list.shift();
  return list;
}

/**
 * Bytes/sec over the sample window. null = not enough data yet;
 * 0 = stalled (no progress recently).
 */
function speedFromSamples(samples, now = Date.now()) {
  if (!Array.isArray(samples) || samples.length < 2) return null;
  const a = samples[0];
  const b = samples[samples.length - 1];
  const dt = (b.t - a.t) / 1000;
  if (dt < 0.25) return null;
  const db = b.b - a.b;
  if (db < 0) return null;
  if (db === 0) {
    // no progress across the window, or the latest sample is stale
    if (now - b.t > 1500 || dt >= 1) return 0;
    return null;
  }
  return db / dt;
}

function etaSec(remainingBytes, speedBps) {
  const rem = Number(remainingBytes);
  const sp = Number(speedBps);
  if (!Number.isFinite(rem) || rem < 0 || !Number.isFinite(sp) || sp <= 0) return null;
  return rem / sp;
}

function fmtSpeed(bps) {
  if (bps == null) return '';
  if (bps <= 0) return 'Stalled';
  const n = Number(bps);
  if (n < 1024) return `${Math.round(n)} B/s`;
  const u = ['KB/s', 'MB/s', 'GB/s'];
  let x = n / 1024; let i = 0;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x < 10 ? x.toFixed(1) : Math.round(x)} ${u[i]}`;
}

function fmtEta(sec) {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '';
  if (sec < 1.5) return 'About a second left';
  if (sec < 60) return `About ${Math.round(sec)} s left`;
  if (sec < 3600) {
    const m = Math.floor(sec / 60); const s = Math.round(sec % 60);
    return s ? `About ${m} min ${s} s left` : `About ${m} min left`;
  }
  const h = Math.floor(sec / 3600); const m = Math.round((sec % 3600) / 60);
  return m ? `About ${h} h ${m} min left` : `About ${h} h left`;
}

function matchQuery(item, q) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return true;
  const hay = `${item.filename || ''} ${item.url || ''} ${item.pageUrl || ''}`.toLowerCase();
  return hay.includes(s);
}

function filterByStatus(items, filter) {
  const f = FILTERS.includes(filter) ? filter : 'all';
  if (f === 'all') return items.slice();
  if (f === 'active') return items.filter((d) => ACTIVE.has(d.state));
  if (f === 'completed') return items.filter((d) => COMPLETED.has(d.state));
  if (f === 'failed') return items.filter((d) => FAILED.has(d.state));
  return items.slice();
}

/** Enrich a download record with speedBps / etaSec / speedLabel / etaLabel for the UI. */
function withStats(rec, samples, now = Date.now()) {
  const r = { ...rec };
  if (r.state !== 'progressing' && r.state !== 'queued') {
    r.speedBps = null; r.etaSec = null; r.speedLabel = ''; r.etaLabel = '';
    return r;
  }
  if (r.state === 'queued') {
    r.speedBps = null; r.etaSec = null; r.speedLabel = 'Waiting in queue'; r.etaLabel = '';
    return r;
  }
  const speed = speedFromSamples(samples, now);
  r.speedBps = speed;
  r.speedLabel = fmtSpeed(speed);
  const total = Number(r.total) || 0;
  const received = Number(r.received) || 0;
  const rem = total > 0 ? Math.max(0, total - received) : null;
  r.etaSec = rem == null ? null : etaSec(rem, speed);
  r.etaLabel = total > 0 ? fmtEta(r.etaSec) : (speed === 0 ? 'Stalled' : (speed == null ? 'Size unknown' : ''));
  return r;
}

module.exports = {
  FILTERS, ACTIVE, FAILED, COMPLETED,
  clampConcurrent, pushSample, speedFromSamples, etaSec,
  fmtSpeed, fmtEta, matchQuery, filterByStatus, withStats,
};
