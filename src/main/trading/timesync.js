'use strict';
/** Clock offset vs NTP (SNTP over UDP 123), with an HTTPS Date-header fallback. Shown in the UI so you know your PC clock is right before the open. */
const dgram = require('dgram');
const https = require('https');
const { ntpOffset } = require('../../shared/trading/planner');
const NTP_EPOCH = 2208988800;
function readTs(buf, off) { return (buf.readUInt32BE(off) - NTP_EPOCH) * 1000 + (buf.readUInt32BE(off + 4) * 1000) / 2 ** 32; }
function sntp(host = 'time.google.com', timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4'); const pkt = Buffer.alloc(48); pkt[0] = 0x1b; let t0 = 0;
    const tm = setTimeout(() => { s.close(); reject(new Error('NTP timeout')); }, timeoutMs);
    s.on('error', (e) => { clearTimeout(tm); s.close(); reject(e); });
    s.on('message', (m) => { const t3 = Date.now(); clearTimeout(tm); s.close(); try { const t1 = readTs(m, 32); const t2 = readTs(m, 40); resolve({ ...ntpOffset(t0, t1, t2, t3), source: 'ntp:' + host }); } catch (e) { reject(e); } });
    t0 = Date.now(); s.send(pkt, 123, host);
  });
}
function httpDate(url = 'https://api.kite.trade/') {
  return new Promise((resolve, reject) => {
    const t0 = Date.now(); const req = https.request(url, { method: 'HEAD', timeout: 4000 }, (res) => { const t3 = Date.now(); res.resume(); const d = Date.parse(res.headers.date); if (!d) return reject(new Error('no Date header')); const mid = d + 500; resolve({ offset: mid - (t0 + t3) / 2, delay: t3 - t0, source: 'http-date (±1s)' }); });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject); req.end();
  });
}
async function measure() { try { return await sntp(); } catch { try { return await sntp('time.windows.com'); } catch { return httpDate(); } } }
module.exports = { measure, sntp, httpDate, readTs };
