'use strict';
/**
 * Packaged-build lockdown (v0.11.0). Runs first thing in main.js, before any window, trading host or DevTools server exists.
 * In a packaged (installed / portable) build:
 *  - QA-only environment hooks are removed from process.env: the local mock Kite (JIV_KITE_MOCK_*) and the QA switches
 *    (JIV_QA_*: market-open override, PAPER seed) and the design-capture hooks (JIV_CAPTURE_*). The trading host also refuses them when app.isPackaged (mockAllowed).
 *  - Debug entry points are refused: --remote-debugging-port/-pipe/-address, --remote-allow-origins and --inspect*.
 *    The switches are removed and the app exits before it is ready, so no DevTools/inspector port is ever opened.
 * Unpackaged (dev / QA) runs are untouched.
 */
const QA_ENV = /^(JIV_KITE_MOCK_|JIV_QA_|JIV_CAPTURE_)/;
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins', 'inspect', 'inspect-brk', 'inspect-port', 'inspect-publish-uid'];

function lockdownPackaged({ isPackaged, env = process.env, argv = process.argv, commandLine = null, exit = (code) => process.exit(code), log = console.error } = {}) {
  if (isPackaged !== false && isPackaged !== true) isPackaged = true; // unknown ⇒ treat as packaged (fail closed)
  if (!isPackaged) return { packaged: false, stripped: [], debug: [] };
  const stripped = Object.keys(env).filter((k) => QA_ENV.test(k)); for (const k of stripped) delete env[k];
  const has = (s) => (commandLine && commandLine.hasSwitch && commandLine.hasSwitch(s)) || argv.some((a) => a === '--' + s || String(a).startsWith('--' + s + '='));
  const debug = DEBUG_SWITCHES.filter(has);
  if (debug.length) {
    for (const s of debug) { try { if (commandLine && commandLine.removeSwitch) commandLine.removeSwitch(s); } catch { /* ignore */ } }
    log(`Jiv Browser: refusing to start with debugging switches in a release build (${debug.map((s) => '--' + s).join(', ')}).`);
    exit(1);
  }
  return { packaged: true, stripped, debug };
}
module.exports = { lockdownPackaged, QA_ENV, DEBUG_SWITCHES };
