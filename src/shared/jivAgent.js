'use strict';
/**
 * Jiv Agent: a ReAct-style tool-calling loop. The model proposes ONE action per turn; the guard decides
 * allow / block / ask-the-user; allowed actions run; the (untrusted) observation goes back to the model.
 * The user can pause or stop at any time. Pure logic: Electron specifics are injected (llm, exec, guard ctx).
 */
const { EventEmitter } = require('events');
const guard = require('./guard');
const { parseActions, SYSTEM, JSON_FALLBACK } = require('./agentTools');

class JivAgent extends EventEmitter {
  /**
   * @param {object} o
   *  llm(messages, {native, signal}) -> {text, toolCalls}; native=false means JSON-action fallback
   *  exec: {prepare(tool,args,ctx) -> args, run(tool,args,ctx) -> result}
   *  context() -> guard ctx {page, profile, kbData, settings, injectedUrls}
   *  audit(entry), approve({reason, tool, args}) -> Promise<boolean>, ask(question) -> Promise<string|null>
   */
  constructor(o) {
    super();
    Object.assign(this, { maxSteps: 30, native: true }, o);
    this.state = 'idle'; this.steps = []; this.stopped = false; this.paused = false; this.approvals = new Set(); this.run_id = null;
    this.parseJsonLoose = o.parseJsonLoose;
  }
  setState(s, note) { this.state = s; this.emit('state', { state: s, note, steps: this.steps }); }
  step(tool, args, status, note) { const s = { id: this.steps.length + 1, tool, args: guard.auditArgs({ args }), status, note: note || '', t: Date.now() }; this.steps.push(s); this.emit('step', s); return s; }
  update(s, status, note) { s.status = status; if (note != null) s.note = String(note).slice(0, 500); this.emit('step', s); }
  pause() { this.paused = true; this.setState('paused'); }
  resume() { this.paused = false; this.emit('resume'); }
  stop() { this.stopped = true; this.paused = false; if (this.ctrl) this.ctrl.abort(new Error('stopped')); this.emit('resume'); }
  async gate() { while (this.paused && !this.stopped) await new Promise((r) => this.once('resume', r)); }

  async run(goal) {
    this.run_id = `run-${Date.now().toString(36)}`; this.stopped = false; this.steps = []; this.approvals = new Set();
    const messages = [{ role: 'system', content: SYSTEM + (this.native ? '' : JSON_FALLBACK) }, { role: 'user', content: `GOAL: ${String(goal).slice(0, 2000)}` }];
    this.audit({ run: this.run_id, tool: 'start', decision: 'info', reason: `goal: ${String(goal).slice(0, 200)}` });
    let final = null;
    for (let i = 0; i < this.maxSteps && !this.stopped; i++) {
      await this.gate(); if (this.stopped) break;
      this.setState('thinking');
      let reply;
      this.ctrl = new AbortController();
      try { reply = await this.llm(messages, { native: this.native, signal: this.ctrl.signal }); } catch (e) {
        if (this.stopped) break;
        if (this.native && /tool|function/i.test(e.message)) { this.native = false; messages[0].content = SYSTEM + JSON_FALLBACK; i--; continue; }
        this.step('error', {}, 'error', e.message); this.setState('error', e.message); this.audit({ run: this.run_id, tool: 'llm', decision: 'error', reason: e.message });
        return { ok: false, error: e.message, steps: this.steps };
      }
      if (this.stopped) break;
      const acts = parseActions(reply, this.parseJsonLoose);
      if (!acts.length) { messages.push({ role: 'assistant', content: reply.text || '(empty)' }, { role: 'user', content: 'RESULT: no valid tool call. Reply with exactly one tool call.' }); continue; }
      const act = acts[0];
      messages.push({ role: 'assistant', content: JSON.stringify({ tool: act.tool, args: act.args }) });
      if (act.tool === 'finish') { final = String(act.args.answer || 'Done.'); this.step('finish', {}, 'done', final); break; }
      const result = await this.act(act);
      messages.push({ role: 'user', content: `RESULT ${act.tool}: ${JSON.stringify(result).slice(0, 12000)}` });
      if (this.stopped) break;
    }
    if (this.stopped) { this.setState('stopped', 'Stopped by you.'); this.audit({ run: this.run_id, tool: 'stop', decision: 'info', reason: 'stopped by user' }); return { ok: false, stopped: true, steps: this.steps }; }
    if (final == null) final = `Stopped after ${this.maxSteps} steps (limit).`;
    this.setState('done', final);
    this.audit({ run: this.run_id, tool: 'finish', decision: 'info', reason: final.slice(0, 300) });
    return { ok: true, answer: final, steps: this.steps };
  }

  async act(act) {
    const s = this.step(act.tool, act.args, 'running');
    this.setState('working', act.tool);
    try {
      let args = act.args || {};
      // one-shot approvals (e.g. clicking a form-submit "Continue") are valid for this single action only
      const once = new Set();
      let ctx = await this.context(); ctx.approvals = this.approvals; ctx.onceApprovals = once;
      if (this.exec.prepare) args = await this.exec.prepare(act.tool, args, ctx);
      let v = guard.check({ tool: act.tool, args }, ctx);
      for (let k = 0; k < 4 && v.decision === 'approve'; k++) {
        this.update(s, 'needs-you', v.reason); this.setState('needs-you', v.reason);
        const yes = await this.approve({ reason: v.reason, tool: act.tool, args: guard.auditArgs({ args }) });
        this.audit({ run: this.run_id, tool: act.tool, args: guard.auditArgs({ args }), decision: yes ? 'approved' : 'declined', reason: v.reason });
        if (this.stopped) return { ok: false, error: 'stopped' };
        const host = guard.siteVerdict((ctx.page && ctx.page.url) || '', ctx.kbData, ctx.settings).host;
        if (yes) {
          if (v.approvalKey && v.approvalKey.startsWith('once|')) once.add(v.approvalKey);
          else if (v.approvalKey) this.approvals.add(v.approvalKey); // per-origin approvals persist for this task (reset in run())
          // a value can carry several sensitive keys: the user approved all of them for this site
          for (const n of (v.items && v.items.need) || []) for (const k of (n.sensitiveKeys || [n.profileKey])) this.approvals.add(`${host}|${k}`);
        } else if (v.approvalKey && v.approvalKey.startsWith('sens|') && v.items) {
          args = { ...args, items: v.items.ok }; // fill the non-sensitive values only
          if (!args.items.length) { this.update(s, 'blocked', 'You declined.'); return { ok: false, refused: 'user declined' }; }
        } else { this.update(s, 'blocked', 'You declined.'); return { ok: false, refused: 'user declined: ' + v.reason }; }
        this.setState('working', act.tool);
        ctx = await this.context(); ctx.approvals = this.approvals; ctx.onceApprovals = once;
        v = guard.check({ tool: act.tool, args }, ctx);
      }
      if (v.decision === 'block' || v.decision === 'approve') {
        this.update(s, 'blocked', v.reason); this.emit('blocked', { tool: act.tool, reason: v.reason });
        this.audit({ run: this.run_id, tool: act.tool, args: guard.auditArgs({ args }), decision: 'blocked', reason: v.reason });
        return { ok: false, blocked: true, reason: v.reason };
      }
      if (v.items && v.items.blocked && v.items.blocked.length) args = { ...args, items: v.items.ok.concat(v.items.need) };
      this.audit({ run: this.run_id, tool: act.tool, args: guard.auditArgs({ args }), decision: 'allowed', reason: v.reason || '' });
      if (act.tool === 'ask_user') {
        this.update(s, 'needs-you', args.question); this.setState('needs-you', args.question);
        const ans = await this.ask(String(args.question || ''));
        this.update(s, 'done', ans == null ? 'no answer' : 'answered');
        return { ok: true, answer: ans == null ? '(user did not answer)' : String(ans).slice(0, 2000) };
      }
      const r = await this.exec.run(act.tool, args, ctx);
      const skipped = v.items && v.items.blocked && v.items.blocked.length ? { skipped: v.items.blocked.map((b) => ({ fid: b.fid, reason: b.reason })) } : {};
      this.update(s, r && r.ok === false ? 'failed' : 'done', r && (r.note || r.error) ? (r.note || r.error) : '');
      return { ...r, ...skipped };
    } catch (e) {
      this.update(s, 'failed', e.message);
      this.audit({ run: this.run_id, tool: act.tool, decision: 'error', reason: e.message });
      return { ok: false, error: e.message };
    }
  }
}

module.exports = { JivAgent };
