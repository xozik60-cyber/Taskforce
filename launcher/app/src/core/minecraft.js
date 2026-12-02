'use strict';
// Ванильный Minecraft: version json, библиотеки, ассеты, natives, клиент. Плюс слияние с Forge (inheritsFrom).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { getJson, syncFiles, fileMatches, download } = require('./http');
const zip = require('./zip');

const VERSION_MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const RESOURCES = 'https://resources.download.minecraft.net';
const DEFAULT_MAVEN = 'https://libraries.minecraft.net/';

const OS_NAME = { win32: 'windows', darwin: 'osx', linux: 'linux' }[process.platform] || 'linux';

/* ---------- rules ---------- */
function ruleMatches(rule, features = {}) {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== OS_NAME) return false;
    if (rule.os.arch) {
      const arch = process.arch === 'ia32' ? 'x86' : process.arch;
      if (rule.os.arch !== arch) return false;
    }
  }
  if (rule.features) {
    for (const [k, v] of Object.entries(rule.features)) if (!!features[k] !== v) return false;
  }
  return true;
}

function allowed(rules, features) {
  if (!rules || !rules.length) return true;
  let ok = false;
  for (const r of rules) if (ruleMatches(r, features)) ok = r.action === 'allow';
  return ok;
}

/* ---------- maven ---------- */
function mavenPath(name) {
  let [coords, ext = 'jar'] = name.split('@');
  const [group, artifact, version, classifier] = coords.split(':');
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.${ext}`;
  return [...group.split('.'), artifact, version, file].join('/');
}

function libKey(name) {
  const [coords] = name.split('@');
  const p = coords.split(':');
  return `${p[0]}:${p[1]}${p[3] ? `:${p[3]}` : ''}`;
}

/* ---------- version json ---------- */
function versionDir(root, id) { return path.join(root, 'versions', id); }
function versionJsonPath(root, id) { return path.join(versionDir(root, id), `${id}.json`); }

async function fetchVanillaJson(root, id) {
  const file = versionJsonPath(root, id);
  if (fs.existsSync(file)) return JSON.parse(await fsp.readFile(file, 'utf8'));
  const manifest = await getJson(VERSION_MANIFEST);
  const v = manifest.versions.find((x) => x.id === id);
  if (!v) throw new Error(`Версия ${id} не найдена у Mojang`);
  await download(v.url, file, { sha1: v.sha1 });
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}

function mergeVersions(parent, child) {
  const seen = new Set();
  const libs = [];
  for (const l of [...(child.libraries || []), ...(parent.libraries || [])]) {
    const k = libKey(l.name);
    if (seen.has(k)) continue;
    seen.add(k);
    libs.push(l);
  }
  const pa = parent.arguments || {};
  const ca = child.arguments || {};
  return {
    ...parent,
    ...child,
    id: child.id,
    jar: child.jar || parent.jar || parent.id,
    mainClass: child.mainClass || parent.mainClass,
    libraries: libs,
    arguments: { game: [...(pa.game || []), ...(ca.game || [])], jvm: [...(pa.jvm || []), ...(ca.jvm || [])] },
    assetIndex: child.assetIndex || parent.assetIndex,
    assets: child.assets || parent.assets,
    downloads: child.downloads || parent.downloads,
    javaVersion: child.javaVersion || parent.javaVersion,
    logging: child.logging || parent.logging,
    inheritsFrom: undefined,
  };
}

/** Загрузить version json с учётом inheritsFrom (Forge → ванилла). */
async function resolveVersion(root, id) {
  const file = versionJsonPath(root, id);
  const json = fs.existsSync(file)
    ? JSON.parse(await fsp.readFile(file, 'utf8'))
    : await fetchVanillaJson(root, id);
  if (!json.inheritsFrom) return { ...json, jar: json.jar || json.id };
  const parent = await resolveVersion(root, json.inheritsFrom);
  return mergeVersions(parent, json);
}

/* ---------- libraries ---------- */
function nativeClassifier(lib) {
  if (!lib.natives) return null;
  const key = lib.natives[OS_NAME];
  if (!key) return null;
  return key.replace('${arch}', process.arch === 'ia32' ? '32' : '64');
}

/** Список библиотек: [{name, dest, url, sha1, size, native}] */
function collectLibraries(root, version) {
  const libDir = path.join(root, 'libraries');
  const out = [];
  for (const lib of version.libraries || []) {
    if (!allowed(lib.rules)) continue;
    const art = lib.downloads && lib.downloads.artifact;
    const isNativeJar = /:natives-/.test(lib.name);
    if (art) {
      const rel = art.path || mavenPath(lib.name);
      out.push({ name: lib.name, dest: path.join(libDir, rel), url: art.url, sha1: art.sha1, size: art.size, native: isNativeJar });
    } else if (!lib.downloads) {
      const rel = mavenPath(lib.name);
      const base = lib.url || DEFAULT_MAVEN;
      out.push({ name: lib.name, dest: path.join(libDir, rel), url: base.replace(/\/?$/, '/') + rel, native: isNativeJar });
    }
    // Старый формат natives + classifiers
    const cls = nativeClassifier(lib);
    if (cls && lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers[cls]) {
      const c = lib.downloads.classifiers[cls];
      out.push({ name: `${lib.name}:${cls}`, dest: path.join(libDir, c.path), url: c.url, sha1: c.sha1, size: c.size, native: true, legacyNative: true });
    }
  }
  return out;
}

/* ---------- install ---------- */
/**
 * Докачать всё для version (уже разрешённой): клиент, библиотеки, ассеты, логгинг, natives.
 * Библиотеки с пустым url (генерируются установщиком Forge) — только проверяются.
 */
async function installVersion(root, version, { full = false, progress = () => {} } = {}) {
  // клиент
  const clientJar = path.join(versionDir(root, version.jar), `${version.jar}.jar`);
  const client = version.downloads && version.downloads.client;

  // библиотеки
  const libs = collectLibraries(root, version);
  const missingLocal = [];
  const toDownload = [];
  for (const l of libs) {
    if (l.url) toDownload.push(l);
    else if (!(await fileMatches(l.dest, l, false))) missingLocal.push(l.name);
  }
  if (missingLocal.length) {
    const err = new Error(`Нет сгенерированных Forge-библиотек: ${missingLocal.slice(0, 3).join(', ')}`);
    err.code = 'FORGE_BROKEN';
    throw err;
  }
  if (client) toDownload.push({ url: client.url, dest: clientJar, sha1: client.sha1, size: client.size });

  // логгинг
  const log = version.logging && version.logging.client;
  if (log && log.file) {
    toDownload.push({ url: log.file.url, dest: path.join(root, 'assets', 'log_configs', log.file.id), sha1: log.file.sha1, size: log.file.size });
  }

  progress('Minecraft', 0);
  await syncFiles(toDownload, { full, progress: (f) => progress('Minecraft', f) });

  // ассеты
  const ai = version.assetIndex;
  const indexFile = path.join(root, 'assets', 'indexes', `${ai.id}.json`);
  if (!(await fileMatches(indexFile, ai, true))) await download(ai.url, indexFile, { sha1: ai.sha1, size: ai.size });
  const index = JSON.parse(await fsp.readFile(indexFile, 'utf8'));
  const assets = Object.values(index.objects).map((o) => ({
    url: `${RESOURCES}/${o.hash.slice(0, 2)}/${o.hash}`,
    dest: path.join(root, 'assets', 'objects', o.hash.slice(0, 2), o.hash),
    sha1: o.hash,
    size: o.size,
  }));
  progress('Ресурсы', 0);
  await syncFiles(assets, { full, concurrency: 16, progress: (f) => progress('Ресурсы', f) });

  // natives
  const nativesDir = path.join(versionDir(root, version.id), 'natives');
  await fsp.rm(nativesDir, { recursive: true, force: true });
  await fsp.mkdir(nativesDir, { recursive: true });
  for (const l of libs.filter((x) => x.native)) {
    await zip.extract(l.dest, nativesDir, (n) => n.startsWith('META-INF/') || n.endsWith('.class') || n.endsWith('.git') || n.endsWith('.sha1'));
  }

  // Для версий-наследников (Forge) кладём копию клиента под именем версии —
  // Forge исключает её из module path через -DignoreList=...,${version_name}.jar
  let launchJar = clientJar;
  if (version.id !== version.jar) {
    launchJar = path.join(versionDir(root, version.id), `${version.id}.jar`);
    if (!(await fileMatches(launchJar, client || {}, false))) {
      await fsp.mkdir(path.dirname(launchJar), { recursive: true });
      await fsp.copyFile(clientJar, launchJar);
    }
  }
  return { libs, launchJar, nativesDir };
}

module.exports = {
  resolveVersion, installVersion, collectLibraries, mergeVersions, fetchVanillaJson,
  allowed, mavenPath, libKey, versionDir, versionJsonPath, OS_NAME,
};
