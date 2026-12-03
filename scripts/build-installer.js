#!/usr/bin/env node
'use strict';
// Builds dist/Jiv-Browser-Setup-<version>.exe from dist/win-unpacked with the native makensis (NSIS 3.x),
// because electron-builder's own NSIS target needs wine on Linux. Then writes the update-feed files:
//   dist/latest.yml                         (electron-updater format: sha512 base64 + size)
//   dist/Jiv-Browser-Setup-<v>.exe.sig.json (detached Ed25519 signature, if a signing key is available)
// Nothing is uploaded or published.
const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const V = require('../src/shared/updateVerify');
const ROOT = path.join(__dirname, '..'); const DIST = path.join(ROOT, 'dist');
const { version } = require('../package.json');
const src = path.join(DIST, 'win-unpacked');
if (!fs.existsSync(path.join(src, 'Jiv Browser.exe'))) { console.error('Run "npm run dist:win" first (dist/win-unpacked missing).'); process.exit(1); }
const name = `Jiv-Browser-Setup-${version}.exe`; const out = path.join(DIST, name);
const makensis = process.env.MAKENSIS || 'makensis';
execFileSync(makensis, ['-V2', '-INPUTCHARSET', 'UTF8', `-DVERSION=${version}`, `-DSRCDIR=${src}`, `-DOUTFILE=${out}`, `-DICON=${path.join(ROOT, 'build', 'icon.ico')}`, `-DBUILDDIR=${path.join(ROOT, 'build')}`, path.join(ROOT, 'build', 'installer.nsi')], { stdio: 'inherit' });
const buf = fs.readFileSync(out);
const yml = `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${V.sha512Base64(buf)}\n    size: ${buf.length}\npath: ${name}\nsha512: ${V.sha512Base64(buf)}\nreleaseDate: '${new Date().toISOString()}'\nreleaseName: Jiv Browser ${version}\nreleaseNotes: |\n  See CHANGELOG / README for what changed in ${version}.\n`;
fs.writeFileSync(path.join(DIST, 'latest.yml'), yml);
const key = process.env.JIV_SIGNING_KEY || path.join(ROOT, 'keys', 'update_signing_ed25519.pem');
if (fs.existsSync(key)) {
  fs.writeFileSync(out + '.sig.json', JSON.stringify(V.signFile(buf, { file: name, version }, fs.readFileSync(key, 'utf8')), null, 2) + '\n');
  console.log('Signed', name, 'with', path.relative(ROOT, key));
} else console.warn('No signing key: dist/*.sig.json not written (update-from-file will need a checksum instead).');
fs.writeFileSync(out + '.sha256', `${V.sha256Hex(buf)}  ${name}\n`);
console.log('Built', path.relative(ROOT, out), (buf.length / 1048576).toFixed(1), 'MB; sha256', V.sha256Hex(buf));
