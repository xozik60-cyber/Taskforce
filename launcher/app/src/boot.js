'use strict';
// Загрузчик: запускает самую свежую проверенную версию лаунчера.
// Обновления лежат в <данные>/app/<версия>/ (их качает core/appupdate.js), указатель — app/current.txt.
// Если обновлённая версия дважды подряд не смогла открыть окно — откат на встроенную.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BUILTIN = path.join(__dirname, '..');
const builtinVersion = (() => { try { return fs.readFileSync(path.join(__dirname, 'app-version.txt'), 'utf8').trim(); } catch { return '0'; } })();

function dataRoot() {
  let name = 'TaskForce';
  try { name = JSON.parse(fs.readFileSync(path.join(BUILTIN, 'launcher.config.json'), 'utf8')).dataDirName || name; } catch { /* */ }
  if (process.platform === 'win32') return path.join(app.getPath('appData'), `.${name.toLowerCase()}`);
  if (process.platform === 'darwin') return path.join(app.getPath('appData'), name);
  return path.join(app.getPath('home'), `.${name.toLowerCase()}`);
}

function readJson(p, def) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; } }

function pickUpdate(appDir) {
  try {
    const cur = fs.readFileSync(path.join(appDir, 'current.txt'), 'utf8').trim();
    if (!/^[A-Za-z0-9._-]+$/.test(cur)) return null;
    const dir = path.join(appDir, cur);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'app.json'), 'utf8'));
    if (!(String(meta.version) > builtinVersion)) return null;            // встроенная новее — обновление не нужно
    if (readJson(path.join(appDir, 'bad.json'), []).includes(meta.version)) return null;
    for (const f of meta.files) {                                          // целостность всех файлов
      const buf = fs.readFileSync(path.join(dir, f.path));
      if (crypto.createHash('sha1').update(buf).digest('hex') !== f.sha1) return null;
    }
    return { dir, version: meta.version };
  } catch { return null; }
}

const appDir = path.join(dataRoot(), 'app');
let chosen = pickUpdate(appDir);
if (chosen) {
  // страховка: метка снимается, когда окно показано (main.js → markBootOk)
  const pending = path.join(appDir, 'pending.json');
  const old = readJson(pending, {});
  const tries = old.version === chosen.version ? old.tries || 0 : 0;
  if (tries >= 2) {
    const bad = readJson(path.join(appDir, 'bad.json'), []);
    bad.push(chosen.version);
    try { fs.writeFileSync(path.join(appDir, 'bad.json'), JSON.stringify(bad)); fs.unlinkSync(pending); } catch { /* */ }
    chosen = null;
  } else {
    try { fs.writeFileSync(pending, JSON.stringify({ version: chosen.version, tries: tries + 1 })); } catch { /* */ }
  }
}

global.tfBoot = {
  builtinDir: BUILTIN, builtinVersion, appDir,
  version: chosen ? chosen.version : builtinVersion,
  fromUpdate: !!chosen,
  markBootOk() { try { fs.unlinkSync(path.join(appDir, 'pending.json')); } catch { /* */ } },
};
require(path.join(chosen ? chosen.dir : BUILTIN, 'src', 'main', 'main.js'));
