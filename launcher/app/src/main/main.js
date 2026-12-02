'use strict';
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { Core } = require('../core');
const { getStatus } = require('../core/status');
const { validateNick } = require('../core/auth');
const theme = require('../core/theme');
const appupdate = require('../core/appupdate');
const BOOT = global.tfBoot || { version: '0', builtinVersion: '0', appDir: null, markBootOk() {} };

const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'launcher.config.json'), 'utf8'));
const DEFAULT_MEMORY = config.memory || 'auto';

function dataRoot() {
  const name = config.dataDirName || 'TaskForce';
  if (process.platform === 'win32') return path.join(app.getPath('appData'), `.${name.toLowerCase()}`);
  if (process.platform === 'darwin') return path.join(app.getPath('appData'), name);
  return path.join(app.getPath('home'), `.${name.toLowerCase()}`);
}

const ROOT = dataRoot();
const SETTINGS = path.join(ROOT, 'launcher-settings.json');
const LOG = path.join(ROOT, 'logs', 'launcher.log');

function log(line) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${line}\n`);
  } catch { /* */ }
}
function readSettings() { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; } }
function writeSettings(s) { fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2)); }

let win;
let busy = false;
const send = (ch, data) => win && !win.isDestroyed() && win.webContents.send(ch, data);

const core = new Core(config, ROOT, { onProgress: (p) => send('progress', p), log });
core.onExit = ({ code, seconds }) => {
  log(`game exit code=${code} after ${seconds}s`);
  if (win && !win.isDestroyed()) { win.show(); win.focus(); }
  // Падение в первые секунды — почти всегда ошибка запуска, показываем
  send('state', { phase: 'ready', error: code !== 0 && seconds < 120 ? 'Игра закрылась с ошибкой' : null });
};

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 720, resizable: false, maximizable: false, frame: false,
    backgroundColor: '#000000', show: false, title: 'TaskForce',
    icon: path.join(__dirname, '..', 'renderer', 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => { win.show(); BOOT.markBootOk(); });
  // свежее оформление с GitHub: если поменялось — окно обновится на лету
  win.webContents.once('did-finish-load', async () => {
    try { if (await theme.refresh(config, ROOT, log)) send('theme', await theme.loadCached(ROOT)); } catch (e) { log(`theme: ${e.message}`); }
    // новая версия самого лаунчера: скачать и, когда игрок ничего не делает, перезапуститься в неё
    try {
      const ver = await appupdate.check({ config, appDir: BOOT.appDir, currentVersion: BOOT.version, builtinVersion: BOOT.builtinVersion, log });
      if (ver) {
        send('updated', ver);
        const tryRestart = () => {
          if (busy || core.child) { setTimeout(tryRestart, 5000); return; }
          app.relaunch(); app.exit(0);
        };
        setTimeout(tryRestart, 1500);
      }
    } catch (e) { log(`appupdate: ${e.message}`); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}

ipcMain.handle('init', () => ({
  nick: readSettings().nick || '',
  installed: core.isInstalled(),
  brand: config.brand,
  serverName: (config.server && config.server.name) || config.brand,
  running: !!core.child,
  memory: readSettings().memory || 'auto',
}));

ipcMain.handle('setMemory', (_e, v) => {
  const ok = v === 'auto' || /^\d{4,5}$/.test(String(v));
  if (ok) writeSettings({ ...readSettings(), memory: String(v) });
  return ok;
});

ipcMain.handle('status', async () => {
  let server = core.server(null);
  try { server = core.server(JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'))); } catch { /* */ }
  return getStatus({ ...server, httpUrl: config.status && config.status.httpUrl });
});

ipcMain.handle('theme', () => theme.loadCached(ROOT));

ipcMain.handle('statusInterval', () => Math.max(10, (config.status && config.status.intervalSec) || 30));

ipcMain.handle('action', async (_e, { nick, repair }) => {
  if (busy || core.child) return { ok: false };
  const nickErr = validateNick(nick);
  if (nickErr && !repair) return { ok: false, error: nickErr };
  busy = true;
  try {
    if (nick) writeSettings({ ...readSettings(), nick });
    const mem = readSettings().memory;
    core.config.memory = mem && mem !== 'auto' ? Number(mem) : DEFAULT_MEMORY;   // память из настроек лаунчера
    if (repair || !core.isInstalled()) {
      send('state', { phase: 'installing' });
      await core.install({ full: !!repair });
      // После установки кнопка становится «Играть» — запуск по следующему нажатию
      send('state', { phase: 'ready', installed: true });
      return { ok: true };
    }
    send('state', { phase: 'launching' });
    await core.play(nick);
    send('state', { phase: 'running' });
    if (config.closeOnLaunch !== false) setTimeout(() => win && !win.isDestroyed() && win.hide(), 1500);
    return { ok: true };
  } catch (e) {
    log(`error: ${e.stack || e}`);
    send('state', { phase: 'ready' });
    return { ok: false, error: e.message.split('\n')[0] };
  } finally {
    busy = false;
  }
});

ipcMain.on('win', (_e, cmd) => {
  if (!win) return;
  if (cmd === 'min') win.minimize();
  if (cmd === 'close') { if (core.child) win.hide(); else app.quit(); }
});
ipcMain.on('openLogs', () => { fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true }); shell.openPath(path.join(ROOT, 'logs')); });
ipcMain.on('openGameDir', () => { fs.mkdirSync(path.join(ROOT, 'game'), { recursive: true }); shell.openPath(path.join(ROOT, 'game')); });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => { if (!core.child) app.quit(); });
}
