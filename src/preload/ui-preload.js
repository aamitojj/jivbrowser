'use strict';
// Bridge for the browser chrome UI (trusted, local file). Whitelisted channels only.
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
  'overlay:set', 'tabs:new', 'tabs:close', 'tabs:activate', 'tabs:navigate', 'tabs:back', 'tabs:forward', 'tabs:reload', 'tabs:list', 'tabs:devtools',
  'settings:get', 'settings:save', 'providers:presets', 'providers:save', 'providers:delete', 'providers:setActive', 'providers:listModels', 'providers:test',
  'detect:run', 'profile:schema', 'profile:get', 'profile:save', 'profile:delete', 'kb:stats', 'kb:search', 'kb:guides',
  'agent:scan', 'agent:plan', 'agent:fill', 'agent:clear', 'agent:click', 'agent:focus', 'chat:send', 'research:run', 'open:external',
  'files:ingest', 'files:pick', 'files:list', 'files:remove', 'import:propose', 'profile:merge', 'interview:next', 'interview:answer',
  'update:status', 'update:check', 'update:download', 'update:install', 'update:verifyFile', 'update:installFile',
  'checklist:get', 'checklist:tick', 'reminders:list', 'reminders:add', 'reminders:remove', 'reminders:toggle', 'alerts:get',
  'templates:count', 'templates:clear', 'app:info',
  'mascot:set', 'mascot:reset', 'usca:info', 'usca:checkTick', 'usca:ticks',
  'slots:config', 'slots:save', 'slots:setTelegramToken', 'slots:start', 'slots:stop', 'slots:status',
  'capture:page', 'capture:record', 'capture:new', 'capture:arm', 'capture:analyze', 'capture:export', 'capture:pickFolder', 'capture:import', 'capture:refillPlan',
  'agent:start', 'agent:stop', 'agent:pause', 'agent:resume', 'agent:respond', 'agent:status', 'agent:allowDomains', 'audit:list', 'audit:clear',
  'lock:status', 'lock:set', 'lock:unlock', 'lock:now', 'lock:touch', 'upload:prepare', 'upload:pick',
]);
const EVENTS = new Set(['tabs:update', 'page:loaded', 'notice', 'startup', 'detect:done', 'research:progress', 'research:done', 'update:status', 'alerts',
  'slots:status', 'slots:found', 'slots:attention', 'capture:auto', 'ds160:status', 'agent:update', 'agent:approve', 'agent:ask', 'agent:open', 'audit:changed', 'lock:status', 'files:progress', 'upload:status', 'menu:about']);

contextBridge.exposeInMainWorld('aib', {
  invoke: (ch, ...args) => (INVOKE.has(ch) ? ipcRenderer.invoke(ch, ...args) : Promise.reject(new Error('blocked channel ' + ch))),
  on: (ch, cb) => { if (EVENTS.has(ch)) ipcRenderer.on(ch, (_e, payload) => cb(payload)); },
  viewport: (rect) => ipcRenderer.send('layout:viewport', rect),
});
