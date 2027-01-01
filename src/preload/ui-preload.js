'use strict';
// Bridge for the browser chrome UI (trusted, local file). Whitelisted channels only.
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set(['itr:fill', 'itr:status', 'aimode:get', 'aimode:set', 'challenge:recheck', 'aiBackup:status', 'aiBackup:save', 'aiBackup:toggle', 'aiBackup:move', 'aiBackup:testAll',
  'overlay:set', 'tabs:new', 'tabs:close', 'tabs:activate', 'tabs:navigate', 'tabs:back', 'tabs:forward', 'tabs:reload', 'tabs:list', 'tabs:devtools',
  'settings:get', 'settings:save', 'providers:presets', 'providers:save', 'providers:delete', 'providers:setActive', 'providers:listModels', 'providers:test',
  'detect:run', 'profile:schema', 'profile:get', 'profile:save', 'profile:delete', 'kb:stats', 'kb:search', 'kb:guides',
  'agent:scan', 'agent:plan', 'agent:fill', 'agent:clear', 'agent:click', 'agent:focus', 'help:guide', 'chat:send', 'trading:chatConfirm', 'trading:chatCancel', 'research:run', 'open:external',
  'pageExport:scan', 'pageExport:use',
  'files:ingest', 'files:pick', 'files:list', 'files:remove', 'import:propose', 'profile:merge', 'interview:next', 'interview:answer',
  'update:status', 'update:check', 'update:download', 'update:install', 'update:verifyFile', 'update:installFile',
  'checklist:get', 'checklist:tick', 'reminders:list', 'reminders:add', 'reminders:remove', 'reminders:toggle', 'alerts:get',
  'templates:count', 'templates:clear', 'app:info', 'trading:open',
  // v0.7.1 Connect Zerodha card (secrets go renderer → main only; replies are masked status) – must match shared/trading/kiteChannels.js
  'providers:testPlain', 'ai:tiles', 'ai:localInfo', 'ai:pull', 'ai:pullCancel', // v0.7.2 Connect AI
  'providers:bulkAdd', 'providers:revealKey', 'providers:setTier', 'aiFeatures:get', 'aiFeatures:save', // v0.13 keys: bulk paste, Show, Free/Paid label, per-feature defaults
  'trading:kiteStatus', 'trading:kiteSaveKeys', 'trading:kiteLogin', 'trading:kiteTest', 'trading:kiteLogout', 'trading:kiteClearKeys', 'trading:kitePublicIp',
  'mascot:set', 'mascot:reset', 'usca:info', 'usca:checkTick', 'usca:ticks',
  'slots:config', 'slots:save', 'slots:setTelegramToken', 'slots:start', 'slots:stop', 'slots:status', 'slots:tabs', 'slots:open', 'slots:focus', 'slots:read', 'slots:refreshWaitTimes', 'slots:clearHistory',
  'capture:page', 'capture:record', 'capture:new', 'capture:arm', 'capture:analyze', 'capture:export', 'capture:pickFolder', 'capture:import', 'capture:refillPlan',
  'agent:start', 'agent:stop', 'agent:pause', 'agent:resume', 'agent:respond', 'agent:status', 'agent:allowDomains', 'audit:list', 'audit:clear',
  'lock:status', 'lock:set', 'lock:unlock', 'lock:now', 'lock:touch', 'upload:prepare', 'upload:pick',
  'jivsearch:start', 'jivsearch:poll', 'jivsearch:cancel', 'jivsearch:open', 'jivsearch:config', // v0.10 Jiv Search (no AI)
  'tor:status', 'tor:newIdentity', 'tor:circuit', 'tor:open', // v0.10 Tor windows
  // v0.4 everyday browser
  'downloads:cancel', 'downloads:clear', 'downloads:discard', 'downloads:resume', 'downloads:show', 'downloads:pauseAll', 'downloads:resumeAll', 'downloads:copyLink', 'downloads:powerStatus', 'downloads:trayExplain', 'downloads:parallelRestartHint', 'downloads:parallelStatus',
  'shield:menu', 'shield:info', 'shield:siteToggle', 'sleep:status', 'sleep:wakeAll', // v0.14
  'adblock:info', 'adblock:set', 'bookmarks:export', 'bookmarks:import', 'bookmarks:op', 'bookmarks:toggle', 'bookmarks:tree', 'browser:get', 'browser:info', 'browser:reset', 'browser:save', 'clear:run', 'default:set', 'default:status', 'downloads:keep', 'downloads:list', 'downloads:open', 'downloads:pause', 'downloads:pickDir', 'downloads:remove', 'downloads:retry', 'extensions:add', 'extensions:list', 'extensions:remove', 'extensions:setEnabled', 'find:start', 'find:stop', 'groups:create', 'groups:menu', 'groups:update', 'history:clear', 'history:closed', 'history:delete', 'history:deleteUrl', 'history:search', 'importer:detect', 'importer:run', 'incognito:open', 'incognito:shareProfile', 'infobar:respond', 'jiv:openAiSettings', 'menu:app', 'omnibox:suggest', 'page:action', 'page:openInternal', 'passwords:delete', 'passwords:list', 'passwords:removeNever', 'passwords:respond', 'popup:hide', 'popup:show', 'popup:update', 'reader:get', 'search:get', 'search:remoteSuggest', 'search:remove', 'search:save', 'search:setDefault', 'sites:clear', 'sites:list', 'sites:reset', 'sites:set', 'startup:useCurrent', 'tabs:closed', 'tabs:duplicate', 'tabs:home', 'tabs:menu', 'tabs:move', 'tabs:mute', 'tabs:open', 'tabs:pin', 'tabs:reopen', 'tabs:stop', 'theme:set', 'warning:back', 'warning:proceed', 'zoom:set',
]);
const EVENTS = new Set(['aimode:changed', 'dock:toggle', 'ai:switched', 'ai:activity', 'tabs:update', 'page:loaded', 'notice', 'startup', 'detect:done', 'research:progress', 'research:done', 'update:status', 'alerts',
  'slots:status', 'slots:found', 'slots:attention', 'capture:auto', 'ds160:status', 'agent:update', 'agent:approve', 'agent:ask', 'agent:open', 'audit:changed', 'lock:status', 'files:progress', 'upload:status', 'menu:about',
  'groups:update', 'infobar', 'infobar:close', 'find:open', 'find:result', 'find:close', 'zoom:changed', 'omnibox:focus', 'tabsearch:open', 'bookmark:star', 'bookmarks:changed',
  'popup:action', 'popup:closed', 'downloads:changed', 'downloads:started', 'theme', 'browser:settings', 'fullscreen', 'menu:route', 'group:rename', 'ai:pullProgress', 'tor:status']);

contextBridge.exposeInMainWorld('aib', {
  invoke: (ch, ...args) => (INVOKE.has(ch) ? ipcRenderer.invoke(ch, ...args) : Promise.reject(new Error('blocked channel ' + ch))),
  on: (ch, cb) => { if (EVENTS.has(ch)) ipcRenderer.on(ch, (_e, payload) => cb(payload)); },
  viewport: (rect) => ipcRenderer.send('layout:viewport', rect),
});
