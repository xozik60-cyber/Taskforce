'use strict';
// Синхронизация сборки (моды, конфиги, ресурспаки) по манифесту с проверкой sha1.
//
// Манифест (manifest.json):
// {
//   "packVersion": "2026.11.26-1",
//   "minecraft": "1.20.1",
//   "forge": "47.3.0",
//   "server": { "host": "play.example.ru", "port": 25565 },   // необязательно, перекрывает конфиг лаунчера
//   "managedDirs": ["mods"],                                   // лишние файлы отсюда удаляются
//   "files": [
//     { "path": "mods/xyz.jar", "url": "https://...", "sha1": "…", "size": 123 },
//     { "path": "options.txt", "url": "https://...", "sha1": "…", "size": 45, "overwrite": false }
//   ]
// }
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { sha1File, runPool, download } = require('./http');

function safeJoin(base, rel) {
  const root = path.resolve(base);
  const dest = path.resolve(root, rel);
  if (!dest.startsWith(root + path.sep)) throw new Error(`Недопустимый путь в манифесте: ${rel}`);
  return dest;
}

function validateManifest(m) {
  if (!m || typeof m !== 'object') throw new Error('Манифест пустой');
  for (const k of ['packVersion', 'minecraft', 'forge']) if (!m[k]) throw new Error(`В манифесте нет поля "${k}"`);
  if (!Array.isArray(m.files)) throw new Error('В манифесте нет списка files');
  for (const f of m.files) {
    if (!f.path || !f.url || !f.sha1) throw new Error(`Неполная запись в манифесте: ${JSON.stringify(f)}`);
  }
  return m;
}

async function walk(dir) {
  const out = [];
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

/**
 * gameDir — папка игры (mods/, config/ …). stateFile — кэш хэшей, чтобы не пересчитывать sha1 при каждом запуске.
 * full=true игнорирует кэш и перепроверяет всё.
 */
async function syncPack(gameDir, manifest, stateFile, { full = false, progress = () => {} } = {}) {
  let state = {};
  try { state = JSON.parse(await fsp.readFile(stateFile, 'utf8')); } catch { /* пусто */ }
  const newState = {};

  const need = [];
  progress('Сборка', 0);
  await runPool(manifest.files, 16, async (f) => {
    const dest = safeJoin(gameDir, f.path);
    const sha1 = f.sha1.toLowerCase();
    let st = null;
    try { st = await fsp.stat(dest); } catch { /* нет файла */ }
    if (st && f.overwrite === false) return; // пользовательский файл (options.txt и т.п.) — не трогаем
    if (st && st.isFile() && (f.size == null || st.size === f.size)) {
      const cached = state[f.path];
      if (!full && cached && cached.sha1 === sha1 && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        newState[f.path] = cached;
        return;
      }
      if ((await sha1File(dest)) === sha1) {
        newState[f.path] = { sha1, size: st.size, mtimeMs: st.mtimeMs };
        return;
      }
    }
    need.push({ ...f, dest, sha1 });
  });

  const total = need.reduce((s, f) => s + (f.size || 0), 0) || 1;
  let done = 0;
  await runPool(need, 6, async (f) => {
    await download(f.url, f.dest, { sha1: f.sha1, size: f.size, onBytes: (d) => { done += d; progress('Сборка', done / total); } });
    const st = await fsp.stat(f.dest);
    newState[f.path] = { sha1: f.sha1, size: st.size, mtimeMs: st.mtimeMs };
  });

  // Удаляем лишнее из управляемых папок (по умолчанию mods/)
  const keep = new Set(manifest.files.map((f) => safeJoin(gameDir, f.path)));
  const removed = [];
  for (const d of manifest.managedDirs || ['mods']) {
    for (const file of await walk(safeJoin(gameDir, d))) {
      if (!keep.has(path.resolve(file))) { await fsp.rm(file, { force: true }); removed.push(path.relative(gameDir, file)); }
    }
  }

  await fsp.mkdir(path.dirname(stateFile), { recursive: true });
  await fsp.writeFile(stateFile, JSON.stringify(newState));
  progress('Сборка', 1);
  return { downloaded: need.length, removed };
}

module.exports = { syncPack, validateManifest, safeJoin };
