'use strict';
/**
 * Pure policy for "Keep awake while downloading" and "Keep downloading after
 * closing the window". No Electron APIs — unit-tested. Main process applies
 * powerSaveBlocker / Tray from these decisions.
 *
 * Honest limits (surfaced in Settings copy):
 * - prevent-app-suspension can let downloads continue with the screen off on
 *   many laptops, but lid-close, forced sleep, hibernate, OS policy and
 *   shutdown still win. Nothing runs when the PC is actually asleep or off.
 */

function defaults() {
  return {
    keepAwakeWhileDownloading: false, // opt-in
    keepAwakeOnBattery: false,        // separate, stronger opt-in
    continueInTray: false,            // opt-in; Quit always exits
  };
}

function sanitize(partial = {}, cur = {}) {
  const d = defaults();
  const c = { ...d, ...(cur && typeof cur === 'object' ? cur : {}) };
  const p = partial && typeof partial === 'object' ? partial : {};
  const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
  return {
    keepAwakeWhileDownloading: bool(p.keepAwakeWhileDownloading, c.keepAwakeWhileDownloading),
    keepAwakeOnBattery: bool(p.keepAwakeOnBattery, c.keepAwakeOnBattery),
    continueInTray: bool(p.continueInTray, c.continueInTray),
  };
}

/**
 * Should we hold prevent-app-suspension right now?
 * Only for actively transferring items (progressing, not queued/paused/dangerous).
 */
function shouldBlockSleep({ enabled, onBattery, allowOnBattery, activeTransferring }) {
  if (!enabled) return false;
  if (!activeTransferring) return false;
  if (onBattery && !allowOnBattery) return false;
  return true;
}

/** Count items that are actually moving bytes (not waiting, paused, or held). */
function countTransferring(list) {
  return (list || []).filter((d) => d && d.state === 'progressing').length;
}

/**
 * Window close behaviour.
 * - continueInTray false → normal close (quit)
 * - continueInTray true + user chose Quit → quit
 * - continueInTray true + window X / Alt+F4 → hide to tray (if any active or always? Chrome hides always when "continue")
 * We hide whenever the setting is on; tray menu has Show / Quit. First enable shows an explanation.
 */
function closeAction({ continueInTray, isQuiting, hasTray }) {
  if (isQuiting) return 'quit';
  if (continueInTray && hasTray) return 'hide';
  return 'quit';
}

module.exports = {
  defaults, sanitize, shouldBlockSleep, countTransferring, closeAction,
};
