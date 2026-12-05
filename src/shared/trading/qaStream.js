'use strict';
/**
 * Mock-Kite opening tick path (QA only). A slow ±₹0.15 drift plus rare ±₹0.55 bursts that hold, then fade.
 * A ₹0.50 target can fill during a burst; a ₹0.50 stop is not walked through on every half-cycle of a sine
 * (the v0.12 ±₹0.60 / 16 s sine hit both the target and the stop every cycle, so a mid-fill was ~50/50).
 * Burst direction is random – not biased against a just-filled scalp.
 */
const DEFAULTS = Object.freeze({
  ampSlow: 0.15, slowPeriodMs: 40000, noiseTicks: 2,
  burstAmp: 0.55, burstHoldMs: 4000, fadeAfterMs: 2500, fadeTo: 0.4, restMs: 2000, burstChance: 0.45,
});

function stepBurst(prev, at, rand, o = {}) {
  const hold = o.burstHoldMs ?? DEFAULTS.burstHoldMs; const rest = o.restMs ?? DEFAULTS.restMs;
  if (prev && at < prev.until) return prev;
  const r = typeof rand === 'function' ? rand : Math.random;
  if (r() < (o.burstChance ?? DEFAULTS.burstChance)) return { dir: r() < 0.5 ? 1 : -1, amp: o.burstAmp ?? DEFAULTS.burstAmp, started: at, until: at + hold };
  return { dir: 0, amp: 0, started: at, until: at + rest };
}

function pxAt({ anchor, tick = 0.05, at, t0, burst = null, rand, noiseTicks = DEFAULTS.noiseTicks, ampSlow = DEFAULTS.ampSlow, slowPeriodMs = DEFAULTS.slowPeriodMs, fadeAfterMs = DEFAULTS.fadeAfterMs, fadeTo = DEFAULTS.fadeTo } = {}) {
  const t = tick > 0 ? tick : 0.05; const a0 = t0 != null ? t0 : at;
  const slow = ampSlow * Math.sin((2 * Math.PI * (at - a0)) / slowPeriodMs);
  const age = burst && burst.amp ? at - burst.started : 0;
  const fade = !burst || !burst.amp ? 0 : (age < fadeAfterMs ? 1 : fadeTo);
  const r = typeof rand === 'function' ? rand : Math.random;
  const noise = Math.round((r() * 2 - 1) * noiseTicks) * t;
  const raw = Number(anchor) + slow + (burst ? burst.dir * burst.amp * fade : 0) + noise;
  return Math.max(t, Math.round(raw / t) * t);
}

module.exports = { DEFAULTS, stepBurst, pxAt };
