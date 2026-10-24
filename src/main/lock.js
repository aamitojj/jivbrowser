'use strict';
/**
 * Profile auto-lock. After N minutes without activity (or on demand) the profile can't be read or used by
 * forms, the agent or analysis until the user enters their PIN. The PIN is stored only as a scrypt hash.
 * Note: this is an app-level lock; the data at rest stays encrypted with the OS key (DPAPI) as before.
 * Windows Hello is NOT implemented (Electron has no Windows Hello API on Windows); PIN only.
 */
const crypto = require('crypto');

function hashPin(pin, salt) { return crypto.scryptSync(String(pin), Buffer.from(salt, 'hex'), 32).toString('hex'); }
const validPin = (pin) => /^\d{4,12}$/.test(String(pin || ''));

function createLock(store, onChange = () => {}) {
  let last = Date.now(); let fails = 0; let coolUntil = 0; let timer = null;
  const cfg = () => ({ enabled: false, minutes: 10, salt: '', hash: '', ...(store.getSettings().lock || {}) });
  const save = (l) => { const s = store.getSettings(); s.lock = l; store.saveSettings(s); };
  const status = () => { const c = cfg(); return { enabled: c.enabled && !!c.hash, hasPin: !!c.hash, minutes: c.minutes, locked: !!store.locked, windowsHello: false, cooldownSec: Math.max(0, Math.ceil((coolUntil - Date.now()) / 1000)) }; };
  function lockNow() { const c = cfg(); if (!c.hash) return { ...status(), error: 'Set a PIN first.' }; store.locked = true; onChange(status()); return status(); }
  function touch() { last = Date.now(); }
  function setPin({ pin, current, minutes, enabled }) {
    const c = cfg();
    if (store.locked) return { ...status(), error: 'Unlock first.' };
    if (c.hash && pin !== undefined && !crypto.timingSafeEqual(Buffer.from(hashPin(current || '', c.salt), 'hex'), Buffer.from(c.hash, 'hex'))) return { ...status(), error: 'Current PIN is wrong.' };
    if (pin !== undefined) {
      if (pin === '') { c.hash = ''; c.salt = ''; c.enabled = false; } else {
        if (!validPin(pin)) return { ...status(), error: 'PIN must be 4–12 digits.' };
        c.salt = crypto.randomBytes(16).toString('hex'); c.hash = hashPin(pin, c.salt);
      }
    }
    if (minutes !== undefined) c.minutes = Math.min(240, Math.max(1, Number(minutes) || 10));
    if (enabled !== undefined) c.enabled = !!enabled && !!c.hash;
    save(c); onChange(status()); return status();
  }
  function unlock(pin) {
    const c = cfg();
    if (!store.locked) return status();
    if (Date.now() < coolUntil) return { ...status(), error: `Too many attempts. Wait ${status().cooldownSec} s.` };
    const ok = c.hash && validPin(pin) && crypto.timingSafeEqual(Buffer.from(hashPin(pin, c.salt), 'hex'), Buffer.from(c.hash, 'hex'));
    if (!ok) { fails++; if (fails >= 5) { coolUntil = Date.now() + 30000 * Math.min(8, fails - 4); } return { ...status(), error: 'Wrong PIN.' }; }
    fails = 0; store.locked = false; touch(); onChange(status()); return status();
  }
  function startTimer() {
    clearInterval(timer);
    if (cfg().enabled && cfg().hash) store.locked = true; // locked at start
    timer = setInterval(() => { const c = cfg(); if (c.enabled && c.hash && !store.locked && Date.now() - last > c.minutes * 60000) lockNow(); }, 15000);
    if (timer.unref) timer.unref();
  }
  return { status, lockNow, touch, setPin, unlock, startTimer, _hashPin: hashPin };
}

module.exports = { createLock, hashPin, validPin };
