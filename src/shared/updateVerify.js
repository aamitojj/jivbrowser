'use strict';
/**
 * Verification of update packages that the user supplies ("Install update from file").
 * A package is accepted ONLY if one of these holds:
 *   1. ed25519  - a detached signature manifest (<file>.sig.json) verifies against a public key embedded in the app;
 *   2. feed     - its SHA-512 equals the sha512 listed for that file in latest.yml from the configured HTTPS update feed;
 *   3. checksum - the user pasted the publisher's SHA-256/SHA-512 and it matches (weaker: depends on where the user got it).
 * Downgrades are refused. Nothing in this module executes the file.
 */
const crypto = require('crypto');

const SIG_FORMAT = 'jiv-update-signature/1';

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sha512Base64 = (buf) => crypto.createHash('sha512').update(buf).digest('base64');
const sha512Hex = (buf) => crypto.createHash('sha512').update(buf).digest('hex');

function signedPayload({ file, version, size, sha256 }) {
  return Buffer.from(`${SIG_FORMAT}\n${file}\n${version}\n${size}\n${String(sha256).toLowerCase()}`, 'utf8');
}

/** Create a signature manifest (used by scripts/sign-update.js at release time). */
function signFile(buf, { file, version }, privateKeyPem) {
  const meta = { file, version, size: buf.length, sha256: sha256Hex(buf) };
  const signature = crypto.sign(null, signedPayload(meta), crypto.createPrivateKey(privateKeyPem)).toString('base64');
  return { format: SIG_FORMAT, ...meta, sha512: sha512Base64(buf), signature };
}

function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.+-]/), pb = String(b).replace(/^v/, '').split(/[.+-]/);
  for (let i = 0; i < 3; i++) { const d = (Number(pa[i]) || 0) - (Number(pb[i]) || 0); if (d) return Math.sign(d); }
  return 0;
}

/** Guess a version from a file name such as "Jiv Browser-Setup-0.3.0.exe". */
function versionFromName(name) { const m = /(\d+\.\d+\.\d+)(?:-[\w.]+)?(?=\.\w+$|[-_ ]|$)/.exec(String(name)); return m ? m[1] : null; }

function parseLatestYml(text) {
  const yaml = require('js-yaml');
  const y = yaml.load(String(text), { schema: yaml.JSON_SCHEMA });
  if (!y || typeof y !== 'object' || !y.version) throw new Error('latest.yml has no version');
  const files = Array.isArray(y.files) ? y.files : [];
  if (y.path && y.sha512 && !files.some((f) => f.url === y.path)) files.push({ url: y.path, sha512: y.sha512 });
  return { version: String(y.version), files, releaseNotes: y.releaseNotes || '', releaseDate: y.releaseDate || '' };
}

/**
 * @param {object} o
 * @param {Buffer} o.buf          package bytes
 * @param {string} o.fileName     base name of the package
 * @param {string} o.currentVersion
 * @param {object} [o.sigManifest]  parsed <file>.sig.json
 * @param {string[]} [o.publicKeys] PEM public keys trusted for ed25519
 * @param {object} [o.feed]       parsed latest.yml from the configured feed
 * @param {string} [o.userChecksum] hex sha256 / hex or base64 sha512 typed by the user
 * @returns {{ok:boolean, method?:string, version?:string, sha256:string, sha512:string, reasons:string[], warnings:string[]}}
 */
function verifyUpdatePackage(o) {
  const reasons = [], warnings = [];
  const buf = o.buf;
  const sha256 = sha256Hex(buf), sha512 = sha512Base64(buf);
  let method = null, version = null;
  const isExe = buf.subarray(0, 2).toString('latin1') === 'MZ';
  if (!isExe) reasons.push('The file is not a Windows executable installer (.exe).');

  if (o.sigManifest) {
    const m = o.sigManifest;
    if (m.format !== SIG_FORMAT) reasons.push('Signature file has an unknown format.');
    else if (m.size !== buf.length || String(m.sha256).toLowerCase() !== sha256) reasons.push('Signature file does not match this package (size/SHA-256 differ): the file was modified or is the wrong file.');
    else {
      const ok = (o.publicKeys || []).some((pem) => { try { return crypto.verify(null, signedPayload(m), crypto.createPublicKey(pem), Buffer.from(m.signature, 'base64')); } catch { return false; } });
      if (ok) { method = 'ed25519'; version = m.version; } else reasons.push('Signature is not from a trusted Jiv Browser release key.');
    }
  }
  if (!method && o.feed) {
    const hit = o.feed.files.find((f) => f.sha512 === sha512);
    if (hit) { method = 'feed'; version = o.feed.version; } else reasons.push(`SHA-512 does not match any file listed in the update feed (version ${o.feed.version}).`);
  }
  if (!method && o.userChecksum) {
    const c = String(o.userChecksum).trim();
    if (c.toLowerCase() === sha256 || c.toLowerCase() === sha512Hex(buf) || c === sha512) { method = 'checksum'; version = versionFromName(o.fileName); warnings.push('Verified only against a checksum you pasted. Make sure it came from the official release page.'); }
    else reasons.push('The checksum you entered does not match this file.');
  }
  if (!method && !o.sigManifest && !o.feed && !o.userChecksum) reasons.push('No signature file (.sig.json), no update feed and no checksum to verify against.');

  if (method) {
    version = version || versionFromName(o.fileName);
    if (!version) warnings.push('Could not determine the package version.');
    else if (o.currentVersion && cmpVersion(version, o.currentVersion) < 0) { reasons.push(`Package version ${version} is older than the installed ${o.currentVersion}; downgrades are refused.`); method = null; }
    else if (o.currentVersion && cmpVersion(version, o.currentVersion) === 0) warnings.push('This is the same version that is installed (reinstall/repair).');
  }
  return { ok: !!method && isExe, method, version, sha256, sha512, reasons, warnings };
}

module.exports = { verifyUpdatePackage, signFile, parseLatestYml, cmpVersion, versionFromName, sha256Hex, sha512Base64, SIG_FORMAT };
