'use strict';
/**
 * Compose Chromium --enable-features / --disable-features for Jiv.
 *
 * Parallel downloading (IDM-style multi-connection) is Chromium's own
 * download::features::kParallelDownloading. Official sources (Chrome 156 /
 * Electron 45):
 *   https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/components/download/public/common/download_features.cc
 *   https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/components/download/internal/common/parallel_download_utils.cc
 *   https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/chrome/browser/about_flags.cc
 *   Flag UI: chrome://flags/#enable-parallel-downloading
 *   CLI: --enable-features=ParallelDownloading
 *
 * Desktop default in Chromium 156: FEATURE_DISABLED_BY_DEFAULT (Android: enabled).
 * Chromium sends HTTP Range requests (default ~3 connections, min slice ~1.3 MB)
 * only when it decides the response is suitable; single-stream / no-Range /
 * DRM / auth-oddity responses stay one connection. Jiv never builds its own
 * multipart stack, never spoofs UA, and never strips cookies for this.
 *
 * Feature flags must be applied before app.ready(). Changing the setting needs
 * a restart. Throughput gain is not guaranteed — it depends on the server and
 * the network; the main win is often better use of available bandwidth when
 * the server supports ranges.
 */

const PARALLEL_FEATURE = 'ParallelDownloading';

const PARALLEL_SOURCES = Object.freeze([
  'https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/components/download/public/common/download_features.cc',
  'https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/components/download/internal/common/parallel_download_utils.cc',
  'https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/chrome/browser/about_flags.cc',
  'https://www.chromium.org/developers/how-tos/run-chromium-with-flags/',
]);

function splitFeatures(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Merge feature names into an --enable-features value without duplicates; stable order. */
const baseName = (f) => String(f).split(/[<:]/)[0].trim();
/** Merge feature entries into an --enable-features value without duplicates (by feature name); stable order.
 * Entries keep their parameters (Feature:param/value — Chromium's documented field-trial-param syntax). An entry
 * already on the command line wins over one Jiv adds. */
function mergeEnableFeatures(existing, add = []) {
  const out = [];
  const seen = new Set();
  for (const f of [...splitFeatures(existing), ...add]) {
    const name = baseName(f);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(String(f).trim());
  }
  return out.join(',');
}

function removeFeatures(existing, remove = []) {
  const ban = new Set(remove.map((x) => String(x).toLowerCase()));
  return splitFeatures(existing).filter((f) => !ban.has(baseName(f).toLowerCase())).join(',');
}

/**
 * Decide the enable-features string after applying Jiv's parallel-download pref.
 * `existingEnable` is whatever was already on the command line (may be '').
 * Returns { enableFeatures, parallelRequested, parallelApplied, needsRestartNote }.
 */
// Chromium default parallel request count is 3 (parallel_download_utils.cc kParallelRequestCount); the documented
// feature param is "request_count" (parallel_download_configs.h kParallelRequestCountFinchKey).
const DEFAULT_CONNECTIONS = 3; const CONNECTION_CHOICES = Object.freeze([3, 4, 6, 8]);
function clampConnections(n) { const v = Math.round(Number(n)); return CONNECTION_CHOICES.includes(v) ? v : DEFAULT_CONNECTIONS; }
function parallelEntry(connections) { const c = clampConnections(connections); return c === DEFAULT_CONNECTIONS ? PARALLEL_FEATURE : `${PARALLEL_FEATURE}:request_count/${c}`; }
/** Connections actually requested by an --enable-features value (null when the feature is not enabled). */
function connectionsIn(enable) {
  const e = splitFeatures(enable).find((f) => baseName(f) === PARALLEL_FEATURE);
  if (!e) return null;
  const m = /(?:^|[:/])request_count\/(\d+)/.exec(e.slice(PARALLEL_FEATURE.length));
  return m ? Number(m[1]) : DEFAULT_CONNECTIONS;
}

function planEarlyFlags({ existingEnable = '', parallelAccelerated = false, connections = DEFAULT_CONNECTIONS } = {}) {
  let enable = existingEnable;
  const parallelRequested = !!parallelAccelerated;
  if (parallelRequested) {
    enable = mergeEnableFeatures(enable, [parallelEntry(connections)]);
  } else {
    // Ensure we do not leave a stale ParallelDownloading if the user turned it off
    // and something else had added it only via our previous launch — we don't strip
    // user-supplied CLI ParallelDownloading from outside; only avoid adding it.
    enable = removeFeatures(enable, []); // no-op strip; turning off = simply don't add
  }
  const applied = splitFeatures(enable).some((f) => baseName(f) === PARALLEL_FEATURE);
  return {
    enableFeatures: enable,
    parallelRequested,
    parallelApplied: parallelRequested && applied,
    connectionsRequested: clampConnections(connections),
    connectionsApplied: parallelRequested && applied ? connectionsIn(enable) : null,
    featureName: PARALLEL_FEATURE,
    sources: PARALLEL_SOURCES,
  };
}

/** Read parallelConnections from a raw settings.json object (pre-Store). */
function connectionsFromSettingsJson(json) {
  try { const d = json && json.browser && json.browser.downloads; return clampConnections(d && d.parallelConnections); } catch { return DEFAULT_CONNECTIONS; }
}

/**
 * What the settings page shows: what you asked for vs what this running session actually uses. Chromium decides per
 * download whether a server qualifies (HTTP/1.1 or HTTP/2, GET, Content-Length >= ~1.3 MB, Accept-Ranges, ETag or
 * Last-Modified); Jiv cannot see that decision, so it never claims a given server was accelerated.
 */
function parallelStatus({ setting = false, connections = DEFAULT_CONNECTIONS, plan = null } = {}) {
  const active = !!(plan && plan.parallelApplied);
  const activeConnections = active ? (plan.connectionsApplied || DEFAULT_CONNECTIONS) : 0;
  const want = !!setting; const wantConn = clampConnections(connections);
  const restartNeeded = want !== active || (want && active && wantConn !== activeConnections);
  const text = !want && !active ? 'Off.'
    : want && active && !restartNeeded ? `On in this session: up to ${activeConnections} connections per large download when the server supports ranges.`
      : want ? `Restart Jiv Browser to apply${active ? ` (this session uses ${activeConnections} connections)` : ' (not active in this session yet)'}.`
        : 'Turned off — restart Jiv Browser to stop using parallel downloads (still on in this session).';
  return { setting: want, connections: wantConn, activeThisSession: active, activeConnections, restartNeeded, text };
}

/** Read parallelAccelerated from a raw settings.json object (pre-Store). */
function parallelFromSettingsJson(json) {
  try {
    const b = json && json.browser;
    const d = b && b.downloads;
    return !!(d && d.parallelAccelerated);
  } catch { return false; }
}

module.exports = {
  PARALLEL_FEATURE, PARALLEL_SOURCES,
  splitFeatures, mergeEnableFeatures, removeFeatures,
  planEarlyFlags, parallelFromSettingsJson, connectionsFromSettingsJson, parallelStatus, connectionsIn, clampConnections,
  DEFAULT_CONNECTIONS, CONNECTION_CHOICES,
};
