'use strict';
// Оркестратор: «Установить» / «Играть». Все шаги идемпотентны, поэтому «Играть» = быстрая проверка + запуск.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { getJson } = require('./http');
const { ensureJava } = require('./java');
const mc = require('./minecraft');
const { ensureForge, forgeId, isForgeInstalled } = require('./forge');
const { syncPack, validateManifest } = require('./pack');
const { getProfile } = require('./auth');
const { buildCommand, launch, autoMemoryMb } = require('./launch');

// Весовые доли этапов для общего прогресса
const WEIGHTS = { Java: 0.15, Minecraft: 0.2, Forge: 0.2, 'Ресурсы': 0.2, 'Сборка': 0.25 };
const ORDER = ['Java', 'Minecraft', 'Forge', 'Ресурсы', 'Сборка'];

class Core {
  constructor(config, root, { onProgress = () => {}, log = () => {} } = {}) {
    this.config = config;
    this.root = root;
    this.gameDir = path.join(root, 'game');
    this.onProgress = onProgress;
    this.log = log;
    this.stateFile = path.join(root, 'install.json');
    this.child = null;
  }

  readState() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { return null; }
  }

  isInstalled() {
    const s = this.readState();
    return !!(s && s.forgeId && s.javaExe && fs.existsSync(s.javaExe) && fs.existsSync(mc.versionJsonPath(this.root, s.forgeId)));
  }

  /** Адрес сервера: из манифеста сборки (можно менять без пересборки лаунчера) или из конфига. */
  server(manifest) {
    const s = (manifest && manifest.server) || {};
    const c = this.config.server || {};
    return { host: s.host || c.host, port: Number(s.port || c.port || 25565) };
  }

  async fetchManifest() {
    const cache = path.join(this.root, 'manifest.json');
    try {
      const m = validateManifest(await getJson(this.config.manifestUrl));
      await fsp.mkdir(this.root, { recursive: true });
      await fsp.writeFile(cache, JSON.stringify(m));
      return { manifest: m, offline: false };
    } catch (e) {
      this.log(`manifest: ${e.message}`);
      try { return { manifest: validateManifest(JSON.parse(await fsp.readFile(cache, 'utf8'))), offline: true }; } catch { /* */ }
      throw new Error('Нет связи с сервером обновлений. Проверьте интернет.');
    }
  }

  progress(stage, fraction) {
    const i = ORDER.indexOf(stage);
    let total = 0;
    for (let k = 0; k < i; k++) total += WEIGHTS[ORDER[k]];
    total += (WEIGHTS[stage] || 0) * Math.max(0, Math.min(1, fraction));
    this.onProgress({ stage, percent: Math.round(total * 100) });
  }

  /** Полная установка/обновление. full=true — перепроверить хэши всего. */
  async install({ full = false } = {}) {
    await fsp.mkdir(this.gameDir, { recursive: true });
    const { manifest, offline } = await this.fetchManifest();
    const prev = this.readState();
    const p = (s, f) => this.progress(s, f);

    // 1. Java (компонент берём из ванильного version json)
    p('Java', 0);
    const vanilla = await mc.fetchVanillaJson(this.root, manifest.minecraft);
    const component = (vanilla.javaVersion && vanilla.javaVersion.component) || 'java-runtime-gamma';
    const javaExe = await ensureJava(this.root, component, { full, progress: (f) => p('Java', f) });
    p('Java', 1);

    // 2. Ванилла (нужна установщику Forge)
    if (full || !isForgeInstalled(this.root, manifest.minecraft, manifest.forge)) {
      const vanillaResolved = await mc.resolveVersion(this.root, manifest.minecraft);
      await mc.installVersion(this.root, vanillaResolved, {
        full, progress: (s, f) => p('Minecraft', s === 'Minecraft' ? f * 0.3 : 0.3 + f * 0.7),
      });
    }
    p('Minecraft', 1);

    // 3. Forge
    const forgeChanged = !prev || prev.forgeId !== forgeId(manifest.minecraft, manifest.forge);
    const id = await ensureForge(this.root, {
      mc: manifest.minecraft, forge: manifest.forge,
      installerUrl: manifest.forgeInstallerUrl, installerSha1: manifest.forgeInstallerSha1,
    }, javaExe, { force: full && !offline, progress: p, log: this.log });
    if (forgeChanged) this.log(`forge: ${id}`);

    // 4. Библиотеки/ассеты Forge-версии
    const version = await mc.resolveVersion(this.root, id);
    const res = await mc.installVersion(this.root, version, {
      full, progress: (s, f) => (s === 'Ресурсы' ? p('Ресурсы', f) : p('Forge', 1)),
    });

    // 5. Сборка
    if (!offline || full) {
      const r = await syncPack(this.gameDir, manifest, path.join(this.root, 'pack-state.json'), { full, progress: p });
      this.log(`pack: скачано ${r.downloaded}, удалено ${r.removed.length}`);
    }
    p('Сборка', 1);

    await fsp.writeFile(this.stateFile, JSON.stringify({
      packVersion: manifest.packVersion, forgeId: id, javaExe, updatedAt: new Date().toISOString(),
    }, null, 2));
    return { manifest, version, javaExe, ...res };
  }

  async play(nick) {
    if (this.child) throw new Error('Игра уже запущена');
    const { manifest, version, javaExe, libs, launchJar, nativesDir } = await this.install({ full: false });
    const profile = getProfile(nick, this.config.auth || 'offline');
    const memoryMb = this.config.memory === 'auto' || !this.config.memory ? autoMemoryMb() : Number(this.config.memory);
    const { args } = buildCommand({
      root: this.root, gameDir: this.gameDir, version, libs, launchJar, nativesDir, javaExe, profile,
      server: this.server(manifest), connectMode: this.config.connectMode, memoryMb,
      extraJvmArgs: this.config.extraJvmArgs,
    });
    this.log(`launch: ${javaExe} ${args.map((a) => (a.length > 200 ? `${a.slice(0, 200)}…` : a)).join(' ')}`);
    return new Promise((resolve) => {
      const started = Date.now();
      this.child = launch(javaExe, args, {
        cwd: this.gameDir,
        logFile: path.join(this.root, 'logs', 'game-latest.log'),
        onExit: (code) => {
          this.child = null;
          this.onExit && this.onExit({ code, seconds: Math.round((Date.now() - started) / 1000) });
        },
      });
      resolve({ pid: this.child.pid });
    });
  }
}

module.exports = { Core };
