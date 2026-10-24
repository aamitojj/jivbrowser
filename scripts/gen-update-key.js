#!/usr/bin/env node
'use strict';
// Generates the Ed25519 release-signing key pair. The PRIVATE key goes to keys/ (gitignored, never packaged);
// the PUBLIC key is embedded in the app (src/main/update-public-keys.json). Run once per publisher.
// For real releases keep the private key offline (hardware token / CI secret), not on a dev machine.
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const root = path.join(__dirname, '..');
const priv = path.join(root, 'keys', 'update_signing_ed25519.pem');
const pubFile = path.join(root, 'src', 'main', 'update-public-keys.json');
if (fs.existsSync(priv) && !process.argv.includes('--force')) { console.log('Key exists:', priv, '(use --force to replace)'); process.exit(0); }
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.mkdirSync(path.dirname(priv), { recursive: true });
fs.writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const id = crypto.createHash('sha256').update(pem).digest('hex').slice(0, 16);
fs.writeFileSync(pubFile, JSON.stringify({ note: 'Trusted Jiv Browser update signing keys (Ed25519, public only).', keys: [{ id, pem, created: new Date().toISOString() }] }, null, 2) + '\n');
console.log('Wrote', priv, 'and', pubFile, 'key id', id);
