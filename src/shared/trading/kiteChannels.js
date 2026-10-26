'use strict';
/** Main-window IPC channels for the "Zerodha (Kite Connect)" Settings card → trading host handler names. Kept tiny on purpose. */
const KITE_MAIN_CHANNELS = Object.freeze({
  'trading:kiteStatus': 'connStatus',
  'trading:kiteSaveKeys': 'saveKeys',
  'trading:kiteLogin': 'login',
  'trading:kiteTest': 'kiteTest',
  'trading:kiteLogout': 'logout',
  'trading:kiteClearKeys': 'clearKeys',
  'trading:kitePublicIp': 'publicIp',
});
module.exports = { KITE_MAIN_CHANNELS };
