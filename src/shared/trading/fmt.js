'use strict';
// v0.12 QA round 2 (#5): one price format everywhere – "₹1,599.10" (Indian grouping, always 2 decimals, '–' when unknown).
// src/renderer/trading/ui.js has the same function as J.rupee / J.inr (renderer scripts cannot require); a test keeps them identical.
function inr(x, d = 2) { const v = Number(x); if (x == null || x === '' || !Number.isFinite(v)) return '–'; return v.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }); }
function rupee(x, d = 2) { const s = inr(x, d); if (s === '–') return s; return (s.startsWith('-') ? '−₹' + s.slice(1) : '₹' + s); }
module.exports = { inr, rupee };
