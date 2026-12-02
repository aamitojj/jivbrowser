'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function batchUrls(input) {
  const pattern = typeof input === 'string' && input.length <= 4096 ? input.trim() : '';
  const match = /^(https?:\/\/[^/?#[\]@]+\/[^#[\]]*)\[(\d{1,9})-(\d{1,9})\]([^#[\]]*)$/i.exec(pattern);
  if (!match || /[\\\r\n\t]/.test(pattern)) throw new Error('Enter an HTTP or HTTPS URL with one range, such as file[001-020].zip.');
  const [, before, first, last, after] = match;
  const from = Number(first);
  const to = Number(last);
  if (to < from || to - from >= 50) throw new Error('Enter an ascending range of up to 50 links.');
  const pad = first.startsWith('0') || last.startsWith('0') ? Math.max(first.length, last.length) : 0;
  return Array.from({ length: to - from + 1 }, (_, i) => {
    try {
      const url = new URL(before + String(from + i).padStart(pad, '0') + after);
      if (url.username || url.password) throw new Error();
      return url.href;
    } catch {
      throw new Error('Enter a valid download URL without credentials.');
    }
  });
}

async function fileSha256(filePath, expected) {
  const checksum = typeof expected === 'string' && expected.length <= 256 ? expected.trim().toLowerCase() : null;
  if (checksum === null || (checksum && !/^[a-f0-9]{64}$/.test(checksum))) {
    throw new Error('Enter a 64-character SHA-256 checksum or leave the field blank.');
  }
  let file;
  try {
    if (!(await fs.promises.lstat(filePath)).isFile()) throw new Error();
    file = await fs.promises.open(filePath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0));
    const before = await file.stat();
    if (!before.isFile()) throw new Error();
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    const after = await file.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error();
    const sha256 = hash.digest('hex');
    return { sha256, match: checksum ? sha256 === checksum : null };
  } catch {
    throw new Error('Could not verify this file. It may have moved, changed, or become unreadable.');
  } finally {
    if (file) await file.close();
  }
}

const CATEGORIES = new Map(Object.entries({
  Documents: ['.csv', '.doc', '.docx', '.epub', '.odt', '.pdf', '.ppt', '.pptx', '.rtf', '.txt', '.xls', '.xlsx'],
  Images: ['.avif', '.bmp', '.gif', '.heic', '.jpeg', '.jpg', '.png', '.tiff', '.webp'],
  Video: ['.avi', '.m4v', '.mkv', '.mov', '.mp4', '.mpeg', '.ogv', '.webm'],
  Audio: ['.aac', '.flac', '.m4a', '.mp3', '.ogg', '.opus', '.wav'],
  Archives: ['.7z', '.bz2', '.gz', '.rar', '.tar', '.xz', '.zip'],
}).flatMap(([folder, extensions]) => extensions.map((ext) => [ext, folder])));

function downloadCategory(filename) {
  return CATEGORIES.get(path.extname(filename).toLowerCase()) || null;
}

module.exports = { batchUrls, fileSha256, downloadCategory };
