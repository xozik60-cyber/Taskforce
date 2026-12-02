'use strict';
// Минимальная распаковка zip/jar (store + deflate) — нужна для natives LWJGL. Без внешних зависимостей.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');

function readEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Не zip-архив');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Битый central directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    out.push({ name, method, compSize, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function entryData(buf, e) {
  const nameLen = buf.readUInt16LE(e.local + 26);
  const extraLen = buf.readUInt16LE(e.local + 28);
  const start = e.local + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return raw;
  if (e.method === 8) return zlib.inflateRawSync(raw);
  throw new Error(`Неподдерживаемое сжатие ${e.method} (${e.name})`);
}

/** Распаковать архив в dir, пропуская записи, для которых skip(name) === true. */
async function extract(file, dir, skip = () => false) {
  const buf = await fsp.readFile(file);
  const root = path.resolve(dir);
  for (const e of readEntries(buf)) {
    if (e.name.endsWith('/') || skip(e.name)) continue;
    const dest = path.resolve(root, e.name);
    if (!dest.startsWith(root + path.sep)) continue; // zip-slip
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.writeFile(dest, entryData(buf, e));
  }
}

module.exports = { extract, readEntries };
