'use strict';
const test = require('node:test');
const assert = require('node:assert');
const BS = require('../../src/shared/browserSettings');
const N = require('../../src/shared/netutil');

test('browser settings: safe defaults (DDG, HUD theme, HTTPS-first, ad blocker/extensions/address autofill off)', () => {
  const d = BS.defaults();
  assert.strictEqual(d.search.defaultId, 'duckduckgo');
  assert.strictEqual(d.theme, 'hud', 'v0.13: the red HUD look is the default');
  assert.strictEqual(d.httpsFirst, true);
  assert.strictEqual(d.safeBrowsing, true);
  assert.strictEqual(d.adblock, false);
  assert.strictEqual(d.extensions.enabled, false);
  assert.strictEqual(d.addressAutofill, false);
  assert.strictEqual(d.permDefaults.popups, 'block');
});

test('browser settings: merge keeps old values, validates new ones, rejects bad URLs / themes / perms', () => {
  let s = BS.merge(BS.defaults(), { theme: 'dark', homeUrl: 'https://example.com/', startup: { mode: 'pages', pages: ['https://a.example/', 'javascript:alert(1)'] } });
  assert.strictEqual(s.theme, 'dark');
  assert.strictEqual(s.homeUrl, 'https://example.com/');
  assert.deepStrictEqual(s.startup, { mode: 'pages', pages: ['https://a.example/'] });
  s = BS.merge(s, { theme: 'neon', homeUrl: 'javascript:alert(1)', startup: { mode: 'bogus' } });
  assert.strictEqual(s.theme, 'dark');
  assert.strictEqual(s.homeUrl, '');
  assert.strictEqual(s.startup.mode, 'pages');
  s = BS.merge(s, { permDefaults: { camera: 'allow', popups: 'allow', geolocation: 'block' } });
  assert.strictEqual(s.permDefaults.camera, 'ask', 'only pop-ups may default to allow');
  assert.strictEqual(s.permDefaults.popups, 'allow');
  assert.strictEqual(s.permDefaults.geolocation, 'block');
  s = BS.merge(s, { extensions: { enabled: true, paths: ['/x', 5] }, passwords: { offer: false } });
  assert.deepStrictEqual(s.extensions, { enabled: true, paths: ['/x'] });
  assert.deepStrictEqual(s.passwords, { offer: false, autofill: true });
  s = BS.merge(s, { spellLangs: ['../evil', 'fr-FR'] });
  assert.deepStrictEqual(s.spellLangs, ['fr-FR']);
  assert.strictEqual(BS.merge(null, {}).search.defaultId, 'duckduckgo');
});

test('netutil: sites, third-party, private hosts', () => {
  assert.strictEqual(N.siteOf('https://a.b.example.co.uk/x'), 'example.co.uk');
  assert.strictEqual(N.siteOf('https://www.google.com/'), 'google.com');
  assert.strictEqual(N.isThirdParty('https://ads.tracker.net/p.js', 'https://news.example.com/'), true);
  assert.strictEqual(N.isThirdParty('https://cdn.example.com/a.js', 'https://www.example.com/'), false);
  for (const h of ['localhost', '127.0.0.1', '192.168.1.5', '10.0.0.2', 'printer', 'box.local', 'site.test', '::1']) assert.ok(N.isPrivateHost(h), h);
  assert.ok(!N.isPrivateHost('example.com'));
});

test('netutil: HTTPS-first upgrades public http only, honours exceptions', () => {
  assert.ok(N.shouldUpgrade('http://example.com/a'));
  assert.ok(!N.shouldUpgrade('https://example.com/a'));
  assert.ok(!N.shouldUpgrade('http://127.0.0.1:8080/'));
  assert.ok(!N.shouldUpgrade('http://example.com:8080/'));
  assert.ok(!N.shouldUpgrade('http://example.com/', { enabled: false }));
  assert.ok(!N.shouldUpgrade('http://old.example/', { allowed: (h) => h === 'old.example' }));
  assert.strictEqual(N.upgraded('http://example.com/a?b=1'), 'https://example.com/a?b=1');
});

test('netutil: dangerous downloads and safe file names', () => {
  assert.match(N.downloadDanger('setup.EXE'), /\.exe/);
  assert.match(N.downloadDanger('notes.txt', { sourceVerdict: 'danger' }), /look-alike/);
  assert.strictEqual(N.downloadDanger('report.pdf'), '');
  assert.strictEqual(N.safeFileName('../../etc/passwd'), '.._.._etc_passwd');
  assert.strictEqual(N.safeFileName('CON.txt'), '_CON.txt');
  assert.strictEqual(N.safeFileName('a<b>:c?.pdf. '), 'a_b__c_.pdf');
  assert.strictEqual(N.safeFileName(''), 'download');
});
