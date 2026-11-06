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
function mergeEnableFeatures(existing, add = []) {
  const out = [];
  const seen = new Set();
  for (const f of [...splitFeatures(existing), ...add]) {
    const name = String(f).split('<')[0].trim(); // strip Finch params if any
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out.join(',');
}

function removeFeatures(existing, remove = []) {
  const ban = new Set(remove.map((x) => String(x).toLowerCase()));
  return splitFeatures(existing).filter((f) => !ban.has(f.split('<')[0].toLowerCase())).join(',');
}

/**
 * Decide the enable-features string after applying Jiv's parallel-download pref.
 * `existingEnable` is whatever was already on the command line (may be '').
 * Returns { enableFeatures, parallelRequested, parallelApplied, needsRestartNote }.
 */
function planEarlyFlags({ existingEnable = '', parallelAccelerated = false } = {}) {
  let enable = existingEnable;
  const parallelRequested = !!parallelAccelerated;
  if (parallelRequested) {
    enable = mergeEnableFeatures(enable, [PARALLEL_FEATURE]);
  } else {
    // Ensure we do not leave a stale ParallelDownloading if the user turned it off
    // and something else had added it only via our previous launch — we don't strip
    // user-supplied CLI ParallelDownloading from outside; only avoid adding it.
    enable = removeFeatures(enable, []); // no-op strip; turning off = simply don't add
  }
  const applied = splitFeatures(enable).some((f) => f.split('<')[0] === PARALLEL_FEATURE);
  return {
    enableFeatures: enable,
    parallelRequested,
    parallelApplied: parallelRequested && applied,
    featureName: PARALLEL_FEATURE,
    sources: PARALLEL_SOURCES,
  };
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
  planEarlyFlags, parallelFromSettingsJson,
};
