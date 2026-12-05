'use strict';
/**
 * The one IPC wrapper for the browser UI (main window). Order: sender must be the main window → PIN-lock activity →
 * AI-mode gate → handler.
 *
 * AI-mode gate: a channel listed in aiMode.AI_CHANNELS is refused ONLY while the global mode is Normal. Until v0.9.0 the
 * wrapper threw for those channels whenever the mode object existed – i.e. even with the toolbar showing "AI on" –
 * so chat, page scan/fill, provider tests and Jiv ITR fill all answered "AI is off (Normal mode)".
 * The gate never looks at provider keys: a missing key is the handler's business, never reported as "AI is off".
 */
const aiModeLib = require('../shared/aiMode');

/** Throws AiModeOffError when `ch` needs AI-assisted mode and the mode is Normal. `mode` = createAiMode() instance. */
function assertChannelAllowed(mode, ch, args) {
  if (!aiModeLib.requiresAssisted(ch, args)) return;
  if (!mode || !mode.isAssisted()) throw new aiModeLib.AiModeOffError();
}

function createHandle({ ipcMain, getWin, getLock, getAiMode }) {
  return function handle(ch, fn) {
    ipcMain.handle(ch, async (e, ...args) => {
      const win = getWin();
      if (!win || e.sender !== win.webContents) throw new Error('forbidden');
      const lock = getLock(); if (lock && !ch.startsWith('lock:')) lock.touch();
      assertChannelAllowed(getAiMode(), ch, args);
      return fn(...args);
    });
  };
}
module.exports = { createHandle, assertChannelAllowed };
