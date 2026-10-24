'use strict';
// Bridge for the browser chrome UI (trusted, local file). Whitelisted channels only.
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
  'overlay:set', 'tabs:new', 'tabs:close', 'tabs:activate', 'tabs:navigate', 'tabs:back', 'tabs:forward', 'tabs:reload', 'tabs:list', 'tabs:devtools',
  'settings:get', 'settings:save', 'providers:presets', 'providers:save', 'providers:delete', 'providers:setActive', 'providers:listModels', 'providers:test',
  'detect:run', 'profile:schema', 'profile:get', 'profile:save', 'profile:delete', 'kb:stats', 'kb:search', 'kb:guides',
  'agent:scan', 'agent:plan', 'agent:fill', 'agent:clear', 'agent:click', 'agent:focus', 'chat:send', 'research:run', 'open:external',
]);
const EVENTS = new Set(['tabs:update', 'page:loaded', 'notice', 'startup', 'detect:done', 'research:progress', 'research:done']);

contextBridge.exposeInMainWorld('aib', {
  invoke: (ch, ...args) => (INVOKE.has(ch) ? ipcRenderer.invoke(ch, ...args) : Promise.reject(new Error('blocked channel ' + ch))),
  on: (ch, cb) => { if (EVENTS.has(ch)) ipcRenderer.on(ch, (_e, payload) => cb(payload)); },
  viewport: (rect) => ipcRenderer.send('layout:viewport', rect),
});
