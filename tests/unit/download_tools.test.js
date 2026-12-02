'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { batchUrls, fileSha256 } = require('../../src/shared/downloadTools');

test('expands numbered URLs, preserves padding and keeps the query string', () => {
  assert.deepEqual(batchUrls('https://example.com/file[008-010].zip?token=test'), [
    'https://example.com/file008.zip?token=test',
    'https://example.com/file009.zip?token=test',
    'https://example.com/file010.zip?token=test',
  ]);
  assert.deepEqual(batchUrls('http://example.com/file[9-10].zip'), [
    'http://example.com/file9.zip', 'http://example.com/file10.zip',
  ]);
  assert.equal(batchUrls('https://example.com/file[1-50]').length, 50);
});

test('rejects invalid, ambiguous and oversized batches before launching a download', () => {
  for (const input of [
    null, 'file:///thing[1-10]', 'https://example.com/file[1-51]', 'https://example.com/file[10-1]',
    'https://example.com/file[1-10][20-30]', 'https://mirror[1-10].example.com/file',
    'https://a:b@example.com/file[1-10]', 'https://example.com/file#fragment[1-10]',
    'https://exa mple.com/file[1-10]',
  ]) assert.throws(() => batchUrls(input), Error);
});

test('streams an existing file and distinguishes matching, mismatched and missing checksums', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jiv-download-checksum-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.txt');
  await fs.writeFile(file, 'abc');
  const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.deepEqual(await fileSha256(file, ''), { sha256, match: null });
  assert.deepEqual(await fileSha256(file, sha256.toUpperCase()), { sha256, match: true });
  assert.deepEqual(await fileSha256(file, '0'.repeat(64)), { sha256, match: false });
  await assert.rejects(fileSha256(file, 'bad'), /64-character/);
  await assert.rejects(fileSha256(dir, ''), /Could not verify/);
  await assert.rejects(fileSha256(path.join(dir, 'missing'), ''), /Could not verify/);
});
