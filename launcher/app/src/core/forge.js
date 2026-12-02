'use strict';
// Forge ставится штатным установщиком в headless-режиме: java -jar installer.jar --installClient <dir>
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const { download, fileMatches } = require('./http');
const { versionJsonPath } = require('./minecraft');

const FORGE_MAVEN = 'https://maven.minecraftforge.net/net/minecraftforge/forge';

function forgeId(mc, forge) { return `${mc}-forge-${forge}`; }

function isForgeInstalled(root, mc, forge) {
  const full = `${mc}-${forge}`;
  const clientLib = path.join(root, 'libraries', 'net', 'minecraftforge', 'forge', full, `forge-${full}-client.jar`);
  return fs.existsSync(versionJsonPath(root, forgeId(mc, forge))) && fs.existsSync(clientLib);
}

async function ensureForge(root, { mc, forge, installerUrl, installerSha1 }, javaExe, { force = false, progress = () => {}, log = () => {} } = {}) {
  const id = forgeId(mc, forge);
  if (!force && isForgeInstalled(root, mc, forge)) return id;

  const full = `${mc}-${forge}`;
  const url = installerUrl || `${FORGE_MAVEN}/${full}/forge-${full}-installer.jar`;
  const installer = path.join(root, 'cache', `forge-${full}-installer.jar`);
  progress('Forge', 0);
  if (!(await fileMatches(installer, { sha1: installerSha1 }, true))) {
    await download(url, installer, { sha1: installerSha1 });
  }

  // Установщик требует launcher_profiles.json в целевой папке
  const profiles = path.join(root, 'launcher_profiles.json');
  if (!fs.existsSync(profiles)) await fsp.writeFile(profiles, JSON.stringify({ profiles: {}, version: 3 }));

  const logFile = path.join(root, 'logs', 'forge-install.log');
  await fsp.mkdir(path.dirname(logFile), { recursive: true });
  const out = fs.createWriteStream(logFile);

  await new Promise((resolve, reject) => {
    const p = spawn(javaExe, ['-Djava.awt.headless=true', '-jar', installer, '--installClient', root], {
      cwd: root, windowsHide: true,
    });
    let lines = 0;
    let tail = [];
    const onData = (buf) => {
      out.write(buf);
      for (const line of buf.toString().split(/\r?\n/)) {
        if (!line.trim()) continue;
        lines++;
        tail.push(line); if (tail.length > 15) tail.shift();
        log(line);
        // Установщик не даёт процентов — оцениваем по числу строк (~обычно 300–600)
        progress('Forge', Math.min(0.95, lines / 500));
      }
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', reject);
    p.on('close', (code) => {
      out.end();
      if (code === 0 && isForgeInstalled(root, mc, forge)) resolve();
      else reject(new Error(`Установщик Forge завершился с кодом ${code}\n${tail.join('\n')}`));
    });
  });
  progress('Forge', 1);
  return id;
}

module.exports = { ensureForge, forgeId, isForgeInstalled };
