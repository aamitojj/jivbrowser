'use strict';
// Bridge for the Jiv Trading window (trusted local file). Only `trd:<name>` handlers registered by the main
// process exist, and each one checks that the caller is this window. No Kite call or secret is reachable here.
const { contextBridge, ipcRenderer } = require('electron');
const EVENTS = new Set(['trd:state', 'trd:queue', 'trd:ticks', 'trd:ticker', 'trd:order', 'trd:rule', 'trd:plan', 'trd:latency', 'trd:alert', 'trd:notice', 'trd:proposal', 'trd:warm', 'trd:clock', 'trd:news', 'trd:tomorrow', 'trd:discipline', 'trd:radar', 'trd:exits', 'trd:hotkey', 'trd:goal', 'trd:aiSwitch', 'trd:aiActivity', 'trd:scalp', 'trd:preopen', 'trd:closing']);
contextBridge.exposeInMainWorld('trd', {
  invoke: (name, arg) => (/^[a-zA-Z]{2,30}$/.test(name) ? ipcRenderer.invoke('trd:' + name, arg) : Promise.reject(new Error('blocked'))),
  on: (ch, cb) => { if (EVENTS.has(ch)) ipcRenderer.on(ch, (_e, p) => cb(p)); },
});
