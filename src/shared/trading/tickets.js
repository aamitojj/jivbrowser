'use strict';
/**
 * Order tickets for chat trading. A ticket is what the user sees before anything is sent; it can only be executed
 * by confirm() with proof that the confirmation came from the user (origin 'user' + a real input event), never from
 * AI output, page/news text or an old ticket.
 *  - expires after ttlMs (default 2 min) · single use · bound to the surface (dock / trading window) it was shown in
 *  - a click must carry the ticket's random nonce; a typed "confirm" only binds to the LATEST ticket on that surface
 *    and only if no other message was sent after it
 *  - if the mode (paper/live) changed, or the price drifted more than driftPct, it is refused and must be re-quoted
 */
const crypto = require('crypto');

class TicketBook {
  constructor({ now = () => Date.now(), ttlMs = 120000, driftPct = 1, rand = (b) => crypto.randomBytes(b).toString('hex') } = {}) {
    this.now = now; this.ttlMs = ttlMs; this.driftPct = driftPct; this.rand = rand; this.tickets = new Map(); this.latest = new Map(); this.seq = 0;
  }
  create({ kind = 'orders', orders = [], mode = 'paper', surface = 'dock', summary = '', meta = {} }) {
    const id = `T-${(++this.seq).toString(36).toUpperCase()}${this.rand(2).toUpperCase()}`;
    const t = { id, nonce: this.rand(16), kind, orders: JSON.parse(JSON.stringify(orders)), mode, surface, summary, meta, createdAt: this.now(), expiresAt: this.now() + this.ttlMs, status: 'open' };
    this.tickets.set(id, t); this.latest.set(surface, id);
    if (this.tickets.size > 200) this.tickets.delete(this.tickets.keys().next().value);
    return t;
  }
  get(id) { return this.tickets.get(String(id || '').toUpperCase()); }
  /** Call for every user chat message that is NOT a confirm/reject: a typed "confirm" then no longer binds to the old ticket. */
  noteMessage(surface) { this.latest.delete(surface); }
  latestFor(surface) { const id = this.latest.get(surface); const t = id && this.tickets.get(id); return t && t.status === 'open' ? t : null; }
  /** Public view (no nonce) for logs / AI. */
  view(t) { if (!t) return null; const { nonce, ...rest } = t; void nonce; return { ...rest, leftMs: Math.max(0, t.expiresAt - this.now()) }; }
  expire() { const now = this.now(); for (const t of this.tickets.values()) if (t.status === 'open' && now > t.expiresAt) t.status = 'expired'; }
  /**
   * @param {{id?:string, nonce?:string, via:'click'|'text', origin:string, userInput:boolean, surface:string, mode:string, quoteOf?:(o)=>number|null}} c
   * @returns {{ok:true, ticket} | {ok:false, code, reason, ticket?, drift?}}
   */
  confirm(c = {}) {
    if (c.origin !== 'user') return { ok: false, code: 'not_user', reason: 'Only you can confirm an order – AI or page content cannot.' };
    if (!c.userInput) return { ok: false, code: 'no_input', reason: 'Confirmation must come from your own click or key press.' };
    let t;
    if (c.via === 'click') { t = this.get(c.id); if (!t) return { ok: false, code: 'unknown', reason: 'Unknown ticket.' }; if (!c.nonce || c.nonce !== t.nonce) return { ok: false, code: 'nonce', reason: 'Ticket check failed – ask for a fresh ticket.' }; }
    else if (c.via === 'text') {
      t = c.id ? this.get(c.id) : null; const latestId = this.latest.get(c.surface);
      if (!latestId) return { ok: false, code: 'stale', reason: 'There is no ticket waiting for confirmation here (a new message was sent after it, or it was already handled). Ask again for a fresh ticket.' };
      if (t && t.id !== latestId) return { ok: false, code: 'stale', reason: `"${c.id}" is not the latest ticket – only the most recent one can be confirmed by typing.` };
      t = this.tickets.get(latestId);
    } else return { ok: false, code: 'via', reason: 'Unknown confirmation method.' };
    if (!t) return { ok: false, code: 'unknown', reason: 'Unknown ticket.' };
    if (t.surface !== c.surface) return { ok: false, code: 'surface', reason: 'This ticket was shown in another window – confirm it there.' };
    if (t.status !== 'open') return { ok: false, code: t.status === 'expired' ? 'expired' : 'used', reason: t.status === 'expired' ? 'This ticket expired (2 minutes) – ask again for a fresh quote.' : `This ticket was already ${t.status}.`, ticket: t };
    if (this.now() > t.expiresAt) { t.status = 'expired'; return { ok: false, code: 'expired', reason: 'This ticket expired (2 minutes) – ask again for a fresh quote.', ticket: t }; }
    if (c.mode !== t.mode) { t.status = 'void'; return { ok: false, code: 'mode', reason: `Trading mode changed (${t.mode.toUpperCase()} → ${String(c.mode).toUpperCase()}) since the ticket was made – ask again.`, ticket: t }; }
    if (c.quoteOf) {
      const drift = [];
      for (const o of t.orders) { if (!(o.refLtp > 0)) continue; const q = Number(c.quoteOf(o)); if (!(q > 0)) continue; const d = ((q - o.refLtp) / o.refLtp) * 100; if (Math.abs(d) > this.driftPct) drift.push({ symbol: o.symbol, was: o.refLtp, now: q, pct: Math.round(d * 100) / 100 }); }
      if (drift.length) { t.status = 'requote'; return { ok: false, code: 'drift', reason: `Price moved more than ${this.driftPct}% since the quote (${drift.map((x) => `${x.symbol} ₹${x.was} → ₹${x.now}`).join(', ')}). Here is a fresh ticket.`, ticket: t, drift }; }
    }
    t.status = 'confirmed'; t.confirmedAt = this.now(); t.confirmedVia = c.via; if (this.latest.get(t.surface) === t.id) this.latest.delete(t.surface);
    return { ok: true, ticket: t };
  }
  cancel(id) { const t = this.get(id); if (!t || t.status !== 'open') return false; t.status = 'cancelled'; if (this.latest.get(t.surface) === t.id) this.latest.delete(t.surface); return true; }
  finish(id, results) { const t = this.get(id); if (t) { t.status = 'done'; t.results = results; } return t; }
}
module.exports = { TicketBook };
