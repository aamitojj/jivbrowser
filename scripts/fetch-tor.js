#!/usr/bin/env node
'use strict';
/**
 * Download the official Tor "expert bundle" (tor + pluggable transports + geoip) for Jiv's Tor windows.
 *
 *   node scripts/fetch-tor.js [win-x64|linux-x64]        → vendor/tor/<id>/{tor,data,docs}
 *
 * Source: The Tor Project, https://dist.torproject.org/torbrowser/<TOR_VERSION>/ (mirror: archive.torproject.org).
 * The version and SHA-256 are pinned in src/shared/torConfig.js and were taken from that release's
 * sha256sums-signed-build.txt, whose GPG signature (Tor Browser Developers, EF6E 286D DA85 EA2A 4BA7 DE68 4E2C 6E87 9329 8290)
 * was verified when the pin was updated. The build fails if the download does not match the pinned hash.
 * electron-builder copies vendor/tor/win-x64 to resources/tor (package.json build.extraResources).
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const T = require('../src/shared/torConfig');

const id = process.argv[2] || 'win-x64';
if (!T.BUNDLES[id]) { console.error(`Unknown bundle "${id}". Use one of: ${Object.keys(T.BUNDLES).join(', ')}`); process.exit(2); }
const root = path.join(__dirname, '..', 'vendor', 'tor', id);
const stamp = path.join(root, '.jiv-tor-version');

function get(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': 'jiv-browser-build' }, timeout: 60000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume(); const next = new URL(res.headers.location, url);
        if (next.protocol !== 'https:') { reject(new Error('refusing non-https redirect')); return; }
        resolve(get(next.href, redirects - 1)); return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode} for ${url}`)); return; }
      const chunks = []; let n = 0;
      res.on('data', (c) => { n += c.length; if (n > 200 * 1024 * 1024) { req.destroy(new Error('download too large')); return; } chunks.push(c); });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function main() {
  const want = `${T.TOR_VERSION} ${T.BUNDLES[id].sha256}`;
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === want && fs.existsSync(path.join(root, 'tor', T.BUNDLES[id].exe))) {
    console.log(`Tor expert bundle ${T.TOR_VERSION} (${id}) already in ${root}`); return;
  }
  let buf = null; let lastErr = null;
  for (const url of [T.bundleUrl(id), T.ARCHIVE_URL(id)]) {
    try { console.log(`Downloading ${url}`); buf = await get(url); break; } catch (e) { lastErr = e; console.warn(`  failed: ${e.message}`); }
  }
  if (!buf) throw lastErr || new Error('download failed');
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha !== T.BUNDLES[id].sha256) throw new Error(`SHA-256 mismatch for ${T.BUNDLES[id].file}: got ${sha}, pinned ${T.BUNDLES[id].sha256}`);
  console.log(`SHA-256 OK ${sha}`);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  const tgz = path.join(root, '..', `${id}.tar.gz`);
  fs.writeFileSync(tgz, buf);
  execFileSync('tar', ['-xzf', tgz, '-C', root], { stdio: 'inherit' });
  fs.rmSync(tgz, { force: true });
  if (!fs.existsSync(path.join(root, 'tor', T.BUNDLES[id].exe))) throw new Error('bundle layout changed: tor/' + T.BUNDLES[id].exe + ' missing');
  fs.writeFileSync(stamp, want + '\n');
  console.log(`Tor expert bundle ${T.TOR_VERSION} (${id}) → ${root}`);
}
main().catch((e) => { console.error(`fetch-tor: ${e.message}`); process.exit(1); });
