'use strict';
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');

// CI's Windows build has the packaged Electron runtime installed. The fast Linux/unit-only
// job deliberately skips the Electron binary download; exercise the actual CDP path on Windows.
test('real Electron hidden CV field reaches a local HTTP portal (Windows)', { skip: process.platform !== 'win32', timeout: 90000 }, async () => {
  const electron = require('electron');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  // Windows may hold the newly extracted electron.exe open for antivirus scanning.
  // Retry only failure to launch (not a failing smoke or timeout).
  let result;
  for (let i = 0; i < 8; i++) {
    result = spawnSync(electron, [path.join(__dirname, '../control-upload-electron.js'), '--disable-gpu'], { encoding: 'utf8', timeout: 50000, windowsHide: true, env });
    if (result.error?.code !== 'EBUSY') break;
    await new Promise(r => setTimeout(r, 1500));
  }
  assert.equal(result.status, 0, String(result.error || '') + '\n' + result.stdout + '\n' + result.stderr);
  assert.match(result.stdout, /Real Electron document upload smoke passed/);
});
