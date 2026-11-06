'use strict';
/**
 * Applies downloadPowerPolicy with Electron powerSaveBlocker + powerMonitor.
 * Only prevent-app-suspension (never prevent-display-sleep). Releases on every
 * idle / pause / cancel / complete / error / quit / suspend path.
 */
const policy = require('../shared/downloadPowerPolicy');

function createDownloadPower({ powerSaveBlocker, powerMonitor, getSettings, getDownloads, log }) {
  let blockerId = null;
  let onBattery = false;
  let suspended = false;
  const note = (m) => { try { log && log(m); } catch { /* ignore */ } };

  function readPower() {
    const s = (getSettings() && getSettings().downloadPower) || {};
    return policy.sanitize(s, policy.defaults());
  }

  function activeTransferring() {
    try {
      const list = typeof getDownloads === 'function' ? getDownloads() : [];
      return policy.countTransferring(list) > 0;
    } catch { return false; }
  }

  function sync() {
    const cfg = readPower();
    const want = !suspended && policy.shouldBlockSleep({
      enabled: cfg.keepAwakeWhileDownloading,
      onBattery,
      allowOnBattery: cfg.keepAwakeOnBattery,
      activeTransferring: activeTransferring(),
    });
    if (want && (blockerId == null || !powerSaveBlocker.isStarted(blockerId))) {
      try {
        blockerId = powerSaveBlocker.start('prevent-app-suspension');
        note('power: blocker on');
      } catch (e) { blockerId = null; note('power: blocker failed ' + (e && e.message)); }
    } else if (!want && blockerId != null) {
      try { if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId); } catch { /* ignore */ }
      blockerId = null;
      note('power: blocker off');
    }
    return { want, blockerId, onBattery, suspended, cfg };
  }

  function release() {
    if (blockerId != null) {
      try { if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId); } catch { /* ignore */ }
      blockerId = null;
    }
  }

  function attachMonitor() {
    if (!powerMonitor || typeof powerMonitor.on !== 'function') return;
    try { onBattery = !!powerMonitor.isOnBatteryPower(); } catch { onBattery = false; }
    powerMonitor.on('on-battery', () => { onBattery = true; sync(); });
    powerMonitor.on('on-ac', () => { onBattery = false; sync(); });
    powerMonitor.on('suspend', () => {
      suspended = true;
      release(); // OS is sleeping — do not claim we keep working
      note('power: suspend — blocker released; downloads pause with the OS');
    });
    powerMonitor.on('resume', () => {
      suspended = false;
      note('power: resume');
      sync();
    });
  }

  function status() {
    return {
      onBattery, suspended,
      blocking: blockerId != null && powerSaveBlocker.isStarted(blockerId),
      blockerId,
      cfg: readPower(),
      activeTransferring: activeTransferring(),
    };
  }

  return { sync, release, attachMonitor, status, _setBatteryForTest: (v) => { onBattery = !!v; }, _setSuspendedForTest: (v) => { suspended = !!v; } };
}

module.exports = { createDownloadPower };
