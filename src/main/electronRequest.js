'use strict';
/**
 * HTTP GET through Electron's network stack bound to a browsing session, so downloads use that session's cookies,
 * proxy (Tor included) and certificate checks. Returns the shape the download engine expects.
 */
function electronRequest(ses, { referrer = '', userAgent = '' } = {}) {
  const { net } = require('electron');
  return (url, { headers = {} } = {}) => new Promise((resolve, reject) => {
    let req;
    try { req = net.request({ url, method: 'GET', session: ses, credentials: 'include', redirect: 'follow' }); } catch (e) { return reject(e); }
    for (const [k, v] of Object.entries(headers)) { try { req.setHeader(k, v); } catch { /* ignore */ } }
    if (referrer && /^https?:/i.test(referrer)) { try { req.setHeader('Referer', referrer); } catch { /* */ } }
    if (userAgent) { try { req.setHeader('User-Agent', userAgent); } catch { /* */ } }
    let done = false;
    req.on('response', (res) => { done = true; resolve({ status: res.statusCode, headers: res.headers, stream: res, abort: () => { try { req.abort(); } catch { /* */ } } }); });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
    req.on('abort', () => { if (!done) { done = true; reject(new Error('aborted')); } });
    req.end();
  });
}
module.exports = { electronRequest };
