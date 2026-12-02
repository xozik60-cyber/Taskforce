'use strict';
// Загрузки: ретраи, проверка sha1/size, атомарная запись (.part → rename), пул параллельности.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const UA = 'TaskForceLauncher/1.0';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, { timeoutMs = 20000, retries = 2 } = {}) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (i < retries) await sleep(700 * (i + 1));
    }
  }
  throw lastErr;
}

function sha1File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    fs.createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** Файл существует и совпадает по size (и sha1, если full=true). */
async function fileMatches(file, { sha1, size } = {}, full = true) {
  let st;
  try { st = await fsp.stat(file); } catch { return false; }
  if (!st.isFile()) return false;
  if (size != null && st.size !== size) return false;
  if (full && sha1) return (await sha1File(file)) === String(sha1).toLowerCase();
  return true;
}

/**
 * Скачать url → dest. Проверяет size/sha1, при несовпадении — повтор.
 * onBytes(delta) — для прогресса (при неудачной попытке отдаёт отрицательную дельту).
 */
async function download(url, dest, { sha1, size, onBytes, retries = 3 } = {}) {
  if (!url) throw new Error(`Нет URL для ${path.basename(dest)}`);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let counted = 0;
    let stall = null, ac = null;
    try {
      // сторож: если 30 с не приходит ни байта — обрываем и пробуем заново (иначе загрузка «зависает»)
      ac = new AbortController();
      const kick = () => { clearTimeout(stall); stall = setTimeout(() => ac.abort(new Error('Загрузка зависла (нет данных 30 с)')), 30000); };
      kick();
      const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: ac.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} ${url}`);
      const hash = crypto.createHash('sha1');
      let got = 0;
      const tap = new Transform({
        transform(chunk, _enc, cb) {
          hash.update(chunk);
          got += chunk.length;
          counted += chunk.length;
          kick();
          if (onBytes) onBytes(chunk.length);
          cb(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body), tap, fs.createWriteStream(tmp));
      if (size != null && got !== size) throw new Error(`Размер не совпал (${got} ≠ ${size}): ${url}`);
      const digest = hash.digest('hex');
      if (sha1 && digest !== String(sha1).toLowerCase()) throw new Error(`Хэш не совпал: ${url}`);
      clearTimeout(stall);
      await fsp.rename(tmp, dest);
      return digest;
    } catch (e) {
      lastErr = e;
      if (ac && ac.signal.aborted && ac.signal.reason) lastErr = ac.signal.reason;
      if (onBytes && counted) onBytes(-counted);
      clearTimeout(stall);
      await fsp.rm(tmp, { force: true }).catch(() => {});
      if (attempt < retries) await sleep(1000 * (attempt + 1));
    }
  }
  throw lastErr;
}

async function runPool(items, limit, fn) {
  let next = 0;
  let firstErr = null;
  const worker = async () => {
    while (next < items.length && !firstErr) {
      const i = next++;
      try { await fn(items[i], i); } catch (e) { firstErr = firstErr || e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (firstErr) throw firstErr;
}

/**
 * Пакетная загрузка: [{url, dest, sha1, size}]. Сначала отбирает то, чего нет/что битое,
 * потом качает с общим прогрессом. full=false → быстрая проверка (только size).
 * progress(fraction 0..1, doneFiles, totalFiles)
 */
async function syncFiles(list, { full = false, concurrency = 4, progress } = {}) {
  const need = [];
  await runPool(list, 16, async (it) => {
    if (!(await fileMatches(it.dest, it, full))) need.push(it);
  });
  if (!need.length) { if (progress) progress(1, 0, 0); return 0; }
  const totalBytes = need.reduce((s, it) => s + (it.size || 0), 0) || 1;
  let doneBytes = 0;
  let doneFiles = 0;
  let lastTick = 0;
  const tick = (force) => {
    const now = Date.now();
    if (!progress || (!force && now - lastTick < 120)) return;
    lastTick = now;
    progress(Math.min(1, doneBytes / totalBytes), doneFiles, need.length);
  };
  await runPool(need, concurrency, async (it) => {
    await download(it.url, it.dest, {
      sha1: it.sha1, size: it.size,
      onBytes: (d) => { doneBytes += d; tick(false); },
    });
    doneFiles++;
    tick(false);
  });
  tick(true);
  return need.length;
}

module.exports = { getJson, sha1File, fileMatches, download, runPool, syncFiles, UA };
