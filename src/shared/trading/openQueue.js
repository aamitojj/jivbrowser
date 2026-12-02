'use strict';
/**
 * Market-open queue: orders the user queued before 09:15 are fired at 09:15:00.000 IST by the
 * NTP-corrected clock (trueNow = local clock + measured offset), instead of waiting for the first tick.
 *
 * Retries are bounded, visible (state 'retrying', attempt n/3, reason) and only when the order provably
 * was NOT accepted: a local rate-gate refusal, Kite HTTP 429, a "market not open yet" rejection, or a
 * connection that never opened. On an ambiguous failure (timeout / reset after sending) the queue first
 * reconciles by the order's unique tag via the order book and never re-sends an order that reached Kite.
 */
const IST = 5.5 * 3600e3;
/** Next 09:15:00.000 IST (weekday) at or after t (epoch ms). Holidays are not known here – the market check still applies at fire time. */
function nextOpen(t, { h = 9, m = 15 } = {}) {
  const d = new Date(t + IST); let at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m, 0, 0) - IST;
  if (at <= t) at += 86400e3;
  for (let i = 0; i < 7; i++) { const wd = new Date(at + IST).getUTCDay(); if (wd !== 0 && wd !== 6) break; at += 86400e3; }
  return at;
}
const RETRYABLE = (r) => !!r && (r.code === 'rate' || r.code === 'hours' || r.status === 429 || r.notSent === true || /market.*(not open|closed)|not.*open yet|pre-?open/i.test(String(r.reason || '')));
const AMBIGUOUS = (r) => !!r && r.ambiguous === true;

class OpenQueue {
  constructor({ now = () => Date.now(), offset = () => 0, qaOpenAt = () => null, prewarm = null, prewarmMs = 1500, fire, reconcile = async () => null, onChange = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, spin = (fn) => setImmediate(fn), maxAttempts = 3, retryGapMs = 150, lateLimitMs = 60000 } = {}) {
    Object.assign(this, { now, offset, qaOpenAt, prewarm, prewarmMs, fire, reconcile, onChange, setTimer, clearTimer, spin, maxAttempts, retryGapMs, lateLimitMs });
    this.items = []; this.timer = null; this.seq = 0;
  }
  trueNow() { return this.now() + (Number(this.offset()) || 0); }
  /** The next open: 09:15:00.000 IST, or the QA simulated open (JIV_QA_OPEN_IN, unpackaged mock builds only). */
  defaultAt() { const q = Number(this.qaOpenAt && this.qaOpenAt()); return q > this.trueNow() ? q : nextOpen(this.trueNow()); }
  add({ order, at, variety = 'regular', label = '', mode = 'paper', scalp = null }) {
    if (!order || !order.tradingsymbol) throw new Error('Nothing to queue.');
    const when = Number(at) || this.defaultAt();
    if (when <= this.trueNow()) throw new Error('That time has already passed.');
    const id = 'q' + (this.now() % 1e9).toString(36) + (++this.seq).toString(36);
    const tag = ('jivq' + id).replace(/[^a-z0-9]/gi, '').slice(0, 20);
    const it = { id, tag, mode, order: { ...order, tag }, variety, at: when, state: 'queued', attempts: 0, label: String(label || '').slice(0, 60), log: [], ...(scalp ? { scalp: String(scalp) } : {}) };
    this.items.push(it); this.arm(); this.onChange(this.list()); return it;
  }
  remove(id) { const it = this.items.find((x) => x.id === id); if (!it || !['queued', 'retrying'].includes(it.state)) return false; it.state = 'removed'; this.arm(); this.onChange(this.list()); return true; }
  clear() { for (const it of this.items) if (['queued', 'retrying'].includes(it.state)) it.state = 'removed'; this.arm(); this.onChange(this.list()); }
  pending() { return this.items.filter((x) => ['queued', 'retrying'].includes(x.state)); }
  list() { return this.items.filter((x) => x.state !== 'removed').slice(-50).map((x) => ({ id: x.id, tag: x.tag, mode: x.mode, at: x.at, state: x.state, attempts: x.attempts, order: x.order, label: x.label, result: x.result || null, firedAt: x.firedAt || null, ackMs: x.ackMs != null ? x.ackMs : null, log: x.log.slice(-6) })); }
  /** earliest due time among pending items */
  nextAt() { let a = Infinity; for (const it of this.pending()) a = Math.min(a, it.retryAt || it.at); return a; }
  arm() {
    if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
    if (this.pwTimer) { this.clearTimer(this.pwTimer); this.pwTimer = null; }
    const at = this.nextAt(); if (at === Infinity) return;
    // v0.13 speed: ~1.5 s before the open re-warm the broker sockets and re-sync the pacing gate, so 09:15:00.000 pays no handshake
    if (this.prewarm && at - this.trueNow() > 300) { this.pwTimer = this.setTimer(() => { this.pwTimer = null; try { const p = this.prewarm(at); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ } }, Math.max(0, at - this.trueNow() - this.prewarmMs)); if (this.pwTimer && this.pwTimer.unref) this.pwTimer.unref(); }
    // coarse timer to ~25 ms before, then spin on the event loop so we fire within ~1 ms of the target
    const coarse = Math.max(0, at - this.trueNow() - 25);
    this.timer = this.setTimer(() => { this.timer = null; this.spinUntil(at); }, coarse);
    if (this.timer && this.timer.unref) this.timer.unref();
  }
  spinUntil(at) { if (this.trueNow() >= at) { this.fireDue(); return; } this.spin(() => this.spinUntil(at)); }
  async fireDue() {
    const t = this.trueNow(); const due = this.pending().filter((it) => (it.retryAt || it.at) <= t && !it.busy);
    await Promise.all(due.map((it) => this.fireOne(it)));
    this.arm();
  }
  async fireOne(it) {
    it.busy = true; it.attempts++; it.retryAt = null; const t0 = this.trueNow(); if (!it.firedAt) it.firedAt = t0;
    if (t0 - it.at > this.lateLimitMs) { it.state = 'expired'; it.result = { ok: false, reason: `Missed the open by more than ${Math.round(this.lateLimitMs / 1000)} s (Jiv was not running / PC asleep) – not sent.` }; it.busy = false; this.onChange(this.list()); return; }
    let r; try { r = await this.fire(it); } catch (e) { r = { ok: false, reason: e.message }; }
    it.ackMs = Math.round(this.trueNow() - it.at); it.busy = false;
    if (r && r.ok) { it.state = 'sent'; it.result = r; it.log.push(`sent ${r.order_id || ''} at +${it.ackMs} ms`); this.onChange(this.list()); return; }
    if (AMBIGUOUS(r)) {
      let found = null; try { found = await this.reconcile(it); } catch { found = null; }
      if (found) { it.state = 'sent'; it.result = { ok: true, order_id: found.order_id, reconciled: true }; it.log.push('reached Zerodha (found by tag after a timeout)'); this.onChange(this.list()); return; }
      it.log.push(`attempt ${it.attempts}: ${r.reason} – not found in the order book`);
      if (it.attempts < this.maxAttempts) { it.state = 'retrying'; it.retryAt = this.trueNow() + this.retryGapMs * it.attempts; this.onChange(this.list()); return; }
    } else if (RETRYABLE(r) && it.attempts < this.maxAttempts) {
      it.state = 'retrying'; it.retryAt = this.trueNow() + this.retryGapMs * it.attempts; it.log.push(`attempt ${it.attempts}/${this.maxAttempts}: ${r.reason} – retrying in ${this.retryGapMs * it.attempts} ms`); this.onChange(this.list()); return;
    }
    it.state = 'failed'; it.result = r || { ok: false, reason: 'failed' }; it.log.push(`failed: ${(r && r.reason) || 'unknown'}`); this.onChange(this.list());
  }
  stop() { if (this.timer) this.clearTimer(this.timer); this.timer = null; }
  toJSON() { return this.pending().map((x) => ({ id: x.id, tag: x.tag, mode: x.mode, order: x.order, variety: x.variety, at: x.at, label: x.label, ...(x.scalp ? { scalp: x.scalp } : {}) })); }
  restore(list) { for (const x of list || []) if (x && x.order && !x.scalp && x.at > this.trueNow()) this.items.push({ ...x, state: 'queued', attempts: 0, log: [] }); this.arm(); }
}
module.exports = { OpenQueue, nextOpen, RETRYABLE };
