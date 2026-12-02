'use strict';
// Java ставится автоматически из официальных рантаймов Mojang (по-файлово, с sha1).
// Для 1.20.1 компонент — java-runtime-gamma (Java 17).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { getJson, syncFiles } = require('./http');

const RUNTIME_INDEX =
  'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';

function platformKeys() {
  const { platform, arch } = process;
  if (platform === 'win32') {
    if (arch === 'arm64') return ['windows-arm64', 'windows-x64'];
    if (arch === 'ia32') return ['windows-x86'];
    return ['windows-x64'];
  }
  if (platform === 'darwin') return arch === 'arm64' ? ['mac-os-arm64', 'mac-os'] : ['mac-os'];
  return arch === 'ia32' ? ['linux-i386'] : ['linux'];
}

function javaExecutable(dir) {
  if (process.platform === 'win32') return path.join(dir, 'bin', 'java.exe');
  if (process.platform === 'darwin') return path.join(dir, 'jre.bundle', 'Contents', 'Home', 'bin', 'java');
  return path.join(dir, 'bin', 'java');
}

async function ensureJava(root, component, { full = false, progress } = {}) {
  const dir = path.join(root, 'runtime', component);
  const exe = javaExecutable(dir);
  const marker = path.join(dir, '.taskforce-installed');
  if (!full && fs.existsSync(marker) && fs.existsSync(exe)) return exe;

  const index = await getJson(RUNTIME_INDEX);
  let entry = null;
  for (const key of platformKeys()) {
    const list = index[key] && index[key][component];
    if (list && list.length) { entry = list[0]; break; }
  }
  if (!entry) throw new Error(`Java (${component}) недоступна для этой ОС`);

  const manifest = await getJson(entry.manifest.url);
  const files = [];
  const links = [];
  for (const [rel, info] of Object.entries(manifest.files)) {
    const dest = path.join(dir, rel);
    if (info.type === 'directory') await fsp.mkdir(dest, { recursive: true });
    else if (info.type === 'link') links.push({ dest, target: info.target });
    else if (info.type === 'file') {
      const raw = info.downloads.raw;
      files.push({ url: raw.url, dest, sha1: raw.sha1, size: raw.size, executable: info.executable });
    }
  }
  await syncFiles(files, { full: true, concurrency: 12, progress });

  if (process.platform !== 'win32') {
    for (const f of files) if (f.executable) await fsp.chmod(f.dest, 0o755).catch(() => {});
    for (const l of links) {
      await fsp.mkdir(path.dirname(l.dest), { recursive: true });
      await fsp.rm(l.dest, { force: true });
      await fsp.symlink(l.target, l.dest).catch(() => {});
    }
  }
  if (!fs.existsSync(exe)) throw new Error('Java установилась некорректно');
  await fsp.writeFile(marker, JSON.stringify({ component, version: entry.version && entry.version.name }));
  return exe;
}

module.exports = { ensureJava, javaExecutable, platformKeys };
