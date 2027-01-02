'use strict';
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');

// CI's Windows build has the packaged Electron runtime installed. The fast Linux/unit-only
// job deliberately skips the Electron binary download; exercise the actual CDP path on Windows.
test('real Electron hidden CV field reaches a local HTTP portal (Windows)', { skip: process.platform !== 'win32', timeout: 60000 }, () => {
  const electron = require('electron');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(electron, [path.join(__dirname, '../control-upload-electron.js'), '--disable-gpu'], { encoding: 'utf8', timeout: 50000, windowsHide: true, env });
  assert.equal(result.status, 0, String(result.error || '') + '\n' + result.stdout + '\n' + result.stderr);
  assert.match(result.stdout, /Real Electron document upload smoke passed/);
});
