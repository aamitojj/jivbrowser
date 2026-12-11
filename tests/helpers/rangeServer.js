'use strict';
// Local HTTP server for download-engine tests: Range support (optional), ETag, throttling, flaky connections, mirrors.
const http = require('node:http');
const crypto = require('node:crypto');

function startRangeServer({ size = 3 * 1024 * 1024, ranges = true, etag = '"v1"', chunkDelayMs = 0, chunkSize = 64 * 1024, dropAfterBytes = 0, status = 200 } = {}) {
  const data = crypto.randomBytes(size);
  const state = { etag, dropAfterBytes, requests: [], ranges, status };
  const server = http.createServer((req, res) => {
    state.requests.push({ url: req.url, range: req.headers.range || null, ifRange: req.headers['if-range'] || null });
    if (state.status !== 200) { res.writeHead(state.status); res.end(); return; }
    let start = 0; let end = data.length - 1; let partial = false;
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (m && state.ranges) {
      start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), data.length - 1);
      if (req.headers['if-range'] && req.headers['if-range'] !== state.etag) { start = 0; end = data.length - 1; }
      else partial = true;
    }
    const headers = { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': state.ranges ? 'bytes' : 'none', ETag: state.etag, 'Content-Length': String(end - start + 1) };
    if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${data.length}`;
    res.writeHead(partial ? 206 : 200, headers);
    let pos = start; let sent = 0;
    const pump = () => {
      if (res.destroyed) return;
      if (pos > end) { res.end(); return; }
      if (state.dropAfterBytes && sent >= state.dropAfterBytes) { res.destroy(); return; }
      const n = Math.min(chunkSize, end - pos + 1);
      res.write(data.subarray(pos, pos + n)); pos += n; sent += n;
      if (chunkDelayMs) setTimeout(pump, chunkDelayMs); else setImmediate(pump);
    };
    pump();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    resolve({ url: `http://127.0.0.1:${port}/file.bin`, data, state, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) });
  }));
}

/** Node http request adapter matching EngineDownload's injected `request`. */
function nodeRequest(url, { headers = {} } = {}) {
  const http_ = url.startsWith('https:') ? require('node:https') : require('node:http');
  return new Promise((resolve, reject) => {
    const req = http_.get(url, { headers }, (res) => {
      resolve({ status: res.statusCode, headers: res.headers, stream: res, abort: () => { try { res.destroy(); req.destroy(); } catch { /* */ } } });
    });
    req.on('error', reject);
  });
}

module.exports = { startRangeServer, nodeRequest };
