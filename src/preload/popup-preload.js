'use strict';
// Preload for the floating popover view (trusted local page). Three channels only.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('jp', {
  on: (cb) => ipcRenderer.on('popup:data', (_e, d) => cb(d)),
  action: (a) => ipcRenderer.send('popup:action', a),
  resize: (h) => ipcRenderer.send('popup:resize', h),
});
