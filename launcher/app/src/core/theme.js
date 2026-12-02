'use strict';
// Оформление лаунчера с GitHub: картинки и ссылки меняются без переустановки.
// В репозитории сборки лежит launcher/theme.json (его делает tools/make-theme.js):
//   { "version": "...", "telegram": "https://…", "discord": "https://…",
//     "files": { "map": { "name": "map.jpg", "sha1": "…", "size": 123 }, "emblem": { … } } }
// Картинки скачиваются в <данные лаунчера>/theme/ и показываются сразу; при следующем запуске — из кэша.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { getJson, fileMatches, download } = require('./http');

const SLOTS = ['map', 'emblem'];
const MAX_BYTES = 15 * 1024 * 1024;
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };

function themeUrlFrom(config) {
  if (config.themeUrl) return config.themeUrl;
  if (!config.manifestUrl) return null;
  return config.manifestUrl.replace(/[^/]+$/, 'launcher/theme.json');
}

const safeLink = (u) => typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null;
const safeName = (n) => typeof n === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(n) && MIME[path.extname(n).toLowerCase()] ? n : null;

/** Тема из кэша: ссылки + картинки как data:-URL (CSP окна разрешает только data: и свои файлы). */
async function loadCached(root) {
  const dir = path.join(root, 'theme');
  let t;
  try { t = JSON.parse(await fsp.readFile(path.join(dir, 'theme.json'), 'utf8')); } catch { return null; }
  const out = { telegram: safeLink(t.telegram), discord: safeLink(t.discord), images: {} };
  for (const slot of SLOTS) {
    const f = t.files && t.files[slot];
    const name = f && safeName(f.name);
    if (!name) continue;
    try {
      const buf = await fsp.readFile(path.join(dir, name));
      if (buf.length > MAX_BYTES) continue;
      out.images[slot] = `data:${MIME[path.extname(name).toLowerCase()]};base64,${buf.toString('base64')}`;
    } catch { /* нет файла */ }
  }
  return out;
}

/** Скачать свежую тему. Возвращает true, если что-то поменялось. */
async function refresh(config, root, log = () => {}) {
  const url = themeUrlFrom(config);
  if (!url) return false;
  let t;
  try { t = await getJson(url, { timeoutMs: 10000, retries: 1 }); } catch (e) { log(`theme: ${e.message}`); return false; }
  if (!t || typeof t !== 'object') return false;
  const dir = path.join(root, 'theme');
  const base = url.replace(/[^/]+$/, '');
  let changed = false;
  for (const slot of SLOTS) {
    const f = t.files && t.files[slot];
    const name = f && safeName(f.name);
    if (!name || !/^[0-9a-f]{40}$/i.test(f.sha1 || '') || !(f.size > 0 && f.size <= MAX_BYTES)) continue;
    const dest = path.join(dir, name);
    if (await fileMatches(dest, f, true)) continue;
    try { await download(base + encodeURIComponent(name), dest, { sha1: f.sha1, size: f.size }); changed = true; }
    catch (e) { log(`theme: ${name}: ${e.message}`); return false; }
  }
  let old = '';
  try { old = await fsp.readFile(path.join(dir, 'theme.json'), 'utf8'); } catch { /* */ }
  const now = JSON.stringify(t);
  if (now !== old) { await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(path.join(dir, 'theme.json'), now); changed = true; }
  return changed;
}

module.exports = { loadCached, refresh, themeUrlFrom };
