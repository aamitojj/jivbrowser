'use strict';

const TRACKERS = new Set([
  'dclid', 'fbclid', 'gclid', 'gbraid', 'igshid', 'mc_cid', 'mc_eid', 'mkt_tok', 'msclkid',
  'oly_anon_id', 'oly_enc_id', 'rb_clickid', 's_cid', 'ttclid', 'twclid', 'vero_conv', 'vero_id',
  'wbraid', 'yclid', '_ga', '_gl', '_hsenc', '_hsmi',
]);
const SENSITIVE = /(^|[_-])(auth|token|signature|sig|signed|state|code|credential|policy|key-pair-id)([_-]|$)|^(authtoken|accesstoken|refreshtoken|idtoken)$|^x-(amz|goog)-/i;

function stripTrackingParams(input) {
  if (typeof input !== 'string') return null;
  const url = /^(https?:\/\/[^?#]+)\?([^#]+)(#.*)?$/i.exec(input);
  if (!url) return null;
  const parts = url[2].split('&');
  const keys = [];
  for (const part of parts) {
    let key;
    try { key = decodeURIComponent(part.split('=', 1)[0]).toLowerCase(); } catch { return null; }
    if (SENSITIVE.test(key)) return null;
    keys.push(key);
  }
  const kept = parts.filter((_, i) => !keys[i].startsWith('utm_') && !TRACKERS.has(keys[i]));
  if (kept.length === parts.length) return null;
  return url[1] + (kept.length ? '?' + kept.join('&') : '') + (url[3] || '');
}

module.exports = { stripTrackingParams };
