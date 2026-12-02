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
  assert.deepEqual(await fileSha256(file, '', { root: dir }), { sha256, match: null });
  assert.deepEqual(await fileSha256(file, sha256.toUpperCase(), { root: dir }), { sha256, match: true });
  assert.deepEqual(await fileSha256(file, '0'.repeat(64), { root: dir }), { sha256, match: false });
  await assert.rejects(fileSha256(file, 'bad', { root: dir }), /64-character/);
  await assert.rejects(fileSha256(dir, '', { root: dir }), /Could not verify/);
  await assert.rejects(fileSha256(path.join(dir, 'missing'), '', { root: dir }), /Could not verify/);
});

test('treats a missing checksum the same as a blank one (just calculate)', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jiv-download-checksum-blank-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.txt');
  await fs.writeFile(file, 'abc');
  const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const { fileSha256 } = require('../../src/shared/downloadTools');
  assert.deepEqual(await fileSha256(file, undefined, { root: dir }), { sha256, match: null });
  assert.deepEqual(await fileSha256(file, null, { root: dir }), { sha256, match: null });
});

test('refuses to hash a file outside the download folder, a symlink, or a missing root', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jiv-download-root-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'jiv-download-out-'));
  t.after(() => Promise.all([fs.rm(root, { recursive: true, force: true }), fs.rm(outside, { recursive: true, force: true })]));
  const inside = path.join(root, 'Documents', 'ok.txt');
  await fs.mkdir(path.join(root, 'Documents'));
  await fs.writeFile(inside, 'abc');
  const foreign = path.join(outside, 'secret.txt');
  await fs.writeFile(foreign, 'abc');
  const { fileSha256 } = require('../../src/shared/downloadTools');
  const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.deepEqual(await fileSha256(inside, sha256, { root }), { sha256, match: true });
  await assert.rejects(fileSha256(foreign, '', { root }), /not in your download folder/);
  await assert.rejects(fileSha256(inside, '', { }), /Could not verify/);
  await assert.rejects(fileSha256(inside, '', { root: path.join(root, 'missing-dir') }), /Could not verify/);
  const link = path.join(root, 'link.txt');
  try {
    await fs.symlink(foreign, link);
  } catch (err) {
    if (err && err.code === 'EPERM') return; // Windows without symlink privilege
    throw err;
  }
  await assert.rejects(fileSha256(link, '', { root }), /Could not verify/);
});

test('batch queue starts only up to the concurrency limit and keeps the rest pending', () => {
  const { createBatchQueue } = require('../../src/shared/downloadTools');
  const q = createBatchQueue();
  const urls = Array.from({ length: 50 }, (_, i) => ({ url: 'https://example.com/f' + i }));
  q.enqueue(urls);
  const first = q.take({ running: 0, max: 3, canStart: true });
  assert.equal(first.length, 3);
  assert.equal(q.pendingCount(), 47);
  assert.equal(q.launchingCount(), 3);
  assert.deepEqual(q.take({ running: 0, max: 3, canStart: true }), [], 'no more launches until will-download slots free');
  q.launched(3);
  assert.deepEqual(q.take({ running: 3, max: 3, canStart: true }), []);
  q.launched(0); // no-op
  const next = q.take({ running: 2, max: 3, canStart: true });
  assert.equal(next.length, 1);
  assert.equal(q.pendingCount(), 46);
  assert.deepEqual(q.take({ running: 0, max: 8, canStart: false }), [], 'closed download window starts nothing');
});
