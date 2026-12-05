'use strict';
// Bridge for the Jiv mascot view (trusted local file): state in, drag/click out. Nothing else.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('jiv', {
  onState: (cb) => ipcRenderer.on('mascot:state', (_e, s) => cb(s)),
  drag: (dx, dy) => ipcRenderer.send('mascot:drag', { dx: Number(dx) || 0, dy: Number(dy) || 0 }),
  dragEnd: () => ipcRenderer.send('mascot:dragEnd'),
  click: () => ipcRenderer.send('mascot:click'),
});
