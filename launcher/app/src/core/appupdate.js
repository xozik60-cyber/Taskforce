'use strict';
// Самообновление лаунчера с GitHub: launcher/app/app.json + файлы (их собирает tools/make-app.js).
// Новая версия качается в <данные>/app/<версия>/, проверяется по sha1 и включается через current.txt.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { getJson, fileMatches, download } = require('./http');

function appJsonUrl(config) {
  if (config.appUpdateUrl) return config.appUpdateUrl;
  if (!config.manifestUrl) return null;
  return config.manifestUrl.replace(/[^/]+$/, 'launcher/app/app.json');
}

const okPath = (p) => typeof p === 'string' && /^[A-Za-z0-9._/-]+$/.test(p) && !p.split('/').some((s) => s === '..' || s === '' || s === '.');
const folderOf = (v) => String(v).replace(/[^A-Za-z0-9._-]/g, '-');

/** Возвращает версию, если скачана новая; иначе null. */
async function check({ config, appDir, currentVersion, builtinVersion, log = () => {} }) {
  const url = appJsonUrl(config);
  if (!url || !appDir) return null;
  let meta;
  try { meta = await getJson(url, { timeoutMs: 10000, retries: 1 }); } catch (e) { log(`appupdate: ${e.message}`); return null; }
  const ver = meta && String(meta.version || '');
  if (!ver || !/^[A-Za-z0-9.:_-]+$/.test(ver) || !Array.isArray(meta.files) || !meta.files.length) return null;
  if (!(ver > currentVersion) || !(ver > builtinVersion)) return null;
  let bad = [];
  try { bad = JSON.parse(await fsp.readFile(path.join(appDir, 'bad.json'), 'utf8')); } catch { /* */ }
  if (bad.includes(ver)) return null;
  if (!meta.files.some((f) => f.path === 'src/main/main.js')) return null;
  const folder = folderOf(ver);
  const dir = path.join(appDir, folder);
  const base = url.replace(/[^/]+$/, '');
  for (const f of meta.files) {
    if (!okPath(f.path) || !/^[0-9a-f]{40}$/i.test(f.sha1 || '') || !(f.size >= 0)) { log(`appupdate: bad entry ${f.path}`); return null; }
    const dest = path.join(dir, ...f.path.split('/'));
    if (await fileMatches(dest, f, true)) continue;
    try { await download(base + f.path.split('/').map(encodeURIComponent).join('/'), dest, { sha1: f.sha1, size: f.size }); }
    catch (e) { log(`appupdate: ${f.path}: ${e.message}`); return null; }
  }
  await fsp.writeFile(path.join(dir, 'app.json'), JSON.stringify(meta));
  await fsp.writeFile(path.join(appDir, 'current.txt'), folder);
  log(`appupdate: ready ${ver}`);
  try {                                    // старые версии убрать (кроме новой и запущенной сейчас)
    for (const e of await fsp.readdir(appDir, { withFileTypes: true })) {
      if (e.isDirectory() && e.name !== folder && e.name !== folderOf(currentVersion)) await fsp.rm(path.join(appDir, e.name), { recursive: true, force: true });
    }
  } catch { /* */ }
  return ver;
}

module.exports = { check, appJsonUrl };
