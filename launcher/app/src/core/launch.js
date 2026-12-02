'use strict';
// Сборка командной строки и запуск игры.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { allowed } = require('./minecraft');

function autoMemoryMb() {
  const gb = os.totalmem() / 1024 ** 3;
  if (gb >= 15) return 6144;
  if (gb >= 7) return 4096;
  return 3072;
}

function substitute(str, vars) {
  return str.replace(/\$\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
}

function expandArgs(list, vars, features) {
  const out = [];
  for (const a of list || []) {
    if (typeof a === 'string') { out.push(substitute(a, vars)); continue; }
    if (!allowed(a.rules, features)) continue;
    const vals = Array.isArray(a.value) ? a.value : [a.value];
    for (const v of vals) out.push(substitute(v, vars));
  }
  return out;
}

/**
 * ctx: { root, gameDir, version (resolved), libs, launchJar, nativesDir, javaExe,
 *        profile {name, uuid, accessToken, userType, xuid}, server {host, port},
 *        connectMode 'quickplay'|'legacy'|'none', memoryMb, extraJvmArgs[] }
 */
function buildCommand(ctx) {
  const { root, gameDir, version, libs, launchJar, nativesDir, profile, server } = ctx;
  const sep = path.delimiter;
  const cp = [];
  const seen = new Set();
  for (const l of libs) {
    if (l.legacyNative || seen.has(l.dest)) continue;
    seen.add(l.dest); cp.push(l.dest);
  }
  cp.push(launchJar);

  const mode = server && server.host ? (ctx.connectMode || 'quickplay') : 'none';
  const features = {
    is_demo_user: false,
    has_custom_resolution: false,
    has_quick_plays_support: false,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: mode === 'quickplay',
    is_quick_play_realms: false,
  };
  const serverAddr = server && server.host ? `${server.host}:${server.port || 25565}` : '';

  const vars = {
    auth_player_name: profile.name,
    auth_uuid: profile.uuid.replace(/-/g, ''),
    auth_access_token: profile.accessToken,
    auth_xuid: profile.xuid || '0',
    clientid: '0',
    user_type: profile.userType,
    user_properties: '{}',
    version_name: version.id,
    version_type: 'release',
    game_directory: gameDir,
    assets_root: path.join(root, 'assets'),
    game_assets: path.join(root, 'assets'),
    assets_index_name: version.assetIndex.id,
    natives_directory: nativesDir,
    library_directory: path.join(root, 'libraries'),
    classpath_separator: sep,
    classpath: cp.join(sep),
    launcher_name: 'TaskForce',
    launcher_version: '1.0',
    quickPlayMultiplayer: serverAddr,
    quickPlayPath: path.join(gameDir, 'quickPlay.log'),
  };

  const jvm = [`-Xmx${ctx.memoryMb}M`, '-Xms1024M', ...(ctx.extraJvmArgs || [])];
  if (process.platform === 'darwin') jvm.push('-XstartOnFirstThread');
  if (version.arguments && version.arguments.jvm && version.arguments.jvm.length) {
    jvm.push(...expandArgs(version.arguments.jvm, vars, features));
  } else {
    jvm.push(`-Djava.library.path=${nativesDir}`, '-cp', vars.classpath);
  }
  const log = version.logging && version.logging.client;
  if (log && log.argument && log.file) {
    jvm.push(log.argument.replace('${path}', path.join(root, 'assets', 'log_configs', log.file.id)));
  }

  let game;
  if (version.arguments && version.arguments.game) game = expandArgs(version.arguments.game, vars, features);
  else game = substitute(version.minecraftArguments || '', vars).split(' ').filter(Boolean);
  if (mode === 'legacy') game.push('--server', server.host, '--port', String(server.port || 25565));

  return { args: [...jvm, version.mainClass, ...game], classpath: cp };
}

function launch(javaExe, args, { cwd, logFile, onExit }) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const out = fs.openSync(logFile, 'w');
  const child = spawn(javaExe, args, { cwd, windowsHide: true, detached: false, stdio: ['ignore', out, out] });
  child.on('close', (code) => { try { fs.closeSync(out); } catch { /* */ } if (onExit) onExit(code); });
  child.on('error', (e) => { if (onExit) onExit(-1, e); });
  return child;
}

module.exports = { buildCommand, launch, autoMemoryMb, expandArgs, substitute };
