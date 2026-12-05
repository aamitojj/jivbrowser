#!/usr/bin/env node
'use strict';
// Usage: node scripts/sign-update.js <installer.exe> [version]  -> writes <installer.exe>.sig.json
const fs = require('fs'); const path = require('path');
const { signFile, versionFromName } = require('../src/shared/updateVerify');
const file = process.argv[2];
if (!file) { console.error('usage: sign-update.js <file> [version]'); process.exit(2); }
const version = process.argv[3] || versionFromName(path.basename(file)) || require('../package.json').version;
const keyPath = process.env.JIV_SIGNING_KEY || path.join(__dirname, '..', 'keys', 'update_signing_ed25519.pem');
const sig = signFile(fs.readFileSync(file), { file: path.basename(file), version }, fs.readFileSync(keyPath, 'utf8'));
fs.writeFileSync(file + '.sig.json', JSON.stringify(sig, null, 2) + '\n');
console.log('Signed', path.basename(file), 'v' + version, 'sha256', sig.sha256);
