'use strict';
/**
 * Global Normal / AI-assisted mode (main-process enforced). Pure: no Electron.
 *
 * - Normal (default on fresh install and after migration): no outbound AI request, no page reading by the Jiv
 *   Agent, no form scan/fill, no auto capture, no DS-160 page helper. The explicitly started local visa calendar reader works without AI. Ordinary browsing,
 *   passwords, downloads, gestures and the separate Jiv Trade order/risk controls are untouched.
 * - AI-assisted: the user MAY ask Jiv; nothing runs on every page by itself.
 *
 * Switching to Normal bumps an epoch, aborts every registered AbortController and runs onNormal hooks, so a reply
 * that arrives after the switch is dropped (stale callback) and nothing it asked for is executed. Requests already
 * on the wire are cancelled best effort; Jiv cannot erase what a provider already received.
 */

const MODES = Object.freeze(['normal', 'assisted']);

// IPC channels that need AI-assisted mode. Everything else (tabs, downloads, passwords, settings, Stop buttons,
// trading order/risk/Zerodha controls) works in Normal mode.
const AI_CHANNELS = Object.freeze(new Set([
  'chat:send', 'agent:start', 'agent:resume', 'agent:respond', 'agent:scan', 'agent:plan', 'agent:fill', 'agent:click', 'agent:focus', 'itr:fill',
  'capture:analyze', 'capture:refillPlan', 'research:run', 'import:propose',
  'providers:test', 'providers:testPlain', 'providers:listModels', 'aiBackup:testAll',
]));
/** Channels that are AI only for some arguments (capture:arm(true) arms auto capture; arm(false) must always work). */
function requiresAssisted(ch, args) {
  if (AI_CHANNELS.has(ch)) return true;
  if (ch === 'capture:arm') return !!(args && args[0]);
  return false;
}

class AiModeOffError extends Error {
  constructor(what) {
    super(`AI is off (Normal mode)${what ? ` — ${what} was not run` : ''}. Turn on AI-assisted mode with the Normal / AI switch in the toolbar.`);
    this.code = 'AI_MODE_OFF'; this.plain = true;
  }
}

/** Old settings had no mode: everyone starts in Normal; AI-assisted needs a recorded explicit consent. */
function migrate(raw) {
  const m = raw && typeof raw === 'object' ? raw : {};
  const consentAt = typeof m.consentAt === 'string' && !Number.isNaN(Date.parse(m.consentAt)) ? m.consentAt : null;
  const mode = m.mode === 'assisted' && consentAt ? 'assisted' : 'normal';
  return { mode, consentAt };
}

function createAiMode({ load, save, now = () => new Date().toISOString() } = {}) {
  let st = migrate(load ? load() : null);
  let epoch = 1;
  const ctrls = new Set();
  const normalHooks = []; const changeHooks = [];
  const isAssisted = () => st.mode === 'assisted';
  const get = () => ({ mode: st.mode, consentAt: st.consentAt, assisted: isAssisted() });
  function assert(what) { if (!isAssisted()) throw new AiModeOffError(what); }

  /** opts.consent must be true (an explicit user decision) to turn AI on. */
  function set(mode, opts = {}) {
    if (!MODES.includes(mode)) throw new Error('bad mode');
    if (mode === st.mode) return get();
    if (mode === 'assisted') {
      if (opts.consent !== true) throw new Error('AI-assisted mode needs your explicit consent.');
      st = { mode, consentAt: st.consentAt || now() };
    } else {
      st = { ...st, mode };
    }
    epoch += 1;
    if (mode === 'normal') {
      for (const c of [...ctrls]) { try { c.abort(new AiModeOffError()); } catch { /* ignore */ } }
      ctrls.clear();
      for (const h of normalHooks) { try { h(); } catch { /* keep going: every hook must run */ } }
    }
    if (save) save({ ...st });
    for (const h of changeHooks) { try { h(get()); } catch { /* ignore */ } }
    return get();
  }

  /** Token for a callback that must not run after a mode change. */
  const token = () => epoch;
  const current = (tok) => tok === epoch && isAssisted();

  /** An AbortSignal that aborts when Normal mode is chosen (optionally chained to an outer signal). */
  function signal(outer) {
    const c = new AbortController();
    ctrls.add(c);
    if (outer) { if (outer.aborted) c.abort(outer.reason); else outer.addEventListener('abort', () => c.abort(outer.reason), { once: true }); }
    return { signal: c.signal, done: () => ctrls.delete(c) };
  }

  /** Run an AI operation: refused in Normal, aborted on switch, and its result dropped if the mode changed meanwhile. */
  async function run(what, fn, outer) {
    assert(what);
    const tok = token(); const s = signal(outer);
    try {
      const r = await fn(s.signal);
      if (!current(tok)) throw new AiModeOffError(what);
      return r;
    } finally { s.done(); }
  }

  return { get, isAssisted, assert, set, token, current, signal, run, onNormal: (f) => normalHooks.push(f), onChange: (f) => changeHooks.push(f), _pending: () => ctrls.size };
}

module.exports = { MODES, AI_CHANNELS, requiresAssisted, AiModeOffError, migrate, createAiMode };
