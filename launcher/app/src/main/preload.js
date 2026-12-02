'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tf', {
  init: () => ipcRenderer.invoke('init'),
  status: () => ipcRenderer.invoke('status'),
  statusInterval: () => ipcRenderer.invoke('statusInterval'),
  action: (nick, repair = false) => ipcRenderer.invoke('action', { nick, repair }),
  onProgress: (cb) => ipcRenderer.on('progress', (_e, d) => cb(d)),
  onState: (cb) => ipcRenderer.on('state', (_e, d) => cb(d)),
  win: (cmd) => ipcRenderer.send('win', cmd),
  openLogs: () => ipcRenderer.send('openLogs'),
  openGameDir: () => ipcRenderer.send('openGameDir'),
  theme: () => ipcRenderer.invoke('theme'),
  onTheme: (cb) => ipcRenderer.on('theme', (_e, d) => cb(d)),
  onUpdated: (cb) => ipcRenderer.on('updated', (_e, d) => cb(d)),
  setMemory: (v) => ipcRenderer.invoke('setMemory', v),
});
