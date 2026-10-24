'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { Store } = require('../../src/main/store');
const { runRefresh, htmlToText } = require('../../src/main/refresh');

test('store fallback encryption round-trip; files are not plaintext', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aib-'));
  const st = new Store(dir, null);
  assert.strictEqual(st.encryptionMode, 'fallback');
  st.setKey('openai', 'sk-VERYSECRET'); st.saveProfile({ passportNumber: 'Z999' });
  assert.strictEqual(st.getKey('openai'), 'sk-VERYSECRET'); assert.strictEqual(st.getProfile().passportNumber, 'Z999');
  for (const f of ['secrets.bin', 'profile.bin']) { const raw = fs.readFileSync(path.join(dir, f)).toString('latin1'); assert.ok(!raw.includes('VERYSECRET') && !raw.includes('Z999')); }
  st.setKey('openai', null); assert.strictEqual(st.getKey('openai'), null);
  fs.rmSync(dir, { recursive: true });
});

test('store uses OS safeStorage when available', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aib-'));
  const fake = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(Buffer.from(s).toString('base64')), decryptString: (b) => Buffer.from(b.toString(), 'base64').toString() };
  const st = new Store(dir, fake); st.setKey('x', 'k1');
  assert.strictEqual(st.encryptionMode, 'os'); assert.strictEqual(st.getKey('x'), 'k1');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'secrets.bin')).subarray(0, 3).toString(), 'OS1');
  fs.rmSync(dir, { recursive: true });
});

test('refresh detects baseline, unchanged and changed pages', async () => {
  let version = 1;
  const kb = { officialSources: () => [{ label: 'Fees', url: 'https://example.gov/fees' }] };
  const fetch = async () => ({ ok: true, status: 200, text: async () => `<html><script>x()</script><h1>Fees</h1><p>Visa fee is ${version === 1 ? '$185' : '$250'}</p></html>` });
  let r = await runRefresh({ kb, guides: ['US'], cache: {}, fetch });
  assert.strictEqual(r.results[0].status, 'new-baseline');
  r = await runRefresh({ kb, guides: ['US'], cache: r.cache, fetch });
  assert.strictEqual(r.results[0].status, 'unchanged');
  version = 2;
  let prompt = '';
  r = await runRefresh({ kb, guides: ['US'], cache: r.cache, fetch, summarize: async (p) => { prompt = p; return 'Fee rose to $250'; } });
  assert.strictEqual(r.results[0].status, 'changed'); assert.ok(r.results[0].diff.added.some((l) => l.includes('$250')));
  assert.strictEqual(r.results[0].summary, 'Fee rose to $250'); assert.match(prompt, /<untrusted/);
  assert.ok(!htmlToText('<script>evil()</script>hi').includes('evil'));
});
