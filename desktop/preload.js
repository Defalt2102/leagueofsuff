'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('suff', {
  get: () => ipcRenderer.invoke('get'),
  start: (settings) => ipcRenderer.invoke('start', settings),
  stop: () => ipcRenderer.invoke('stop'),
  toggleOverlay: () => ipcRenderer.invoke('toggleOverlay'),
  onStatus: (fn) => ipcRenderer.on('status', (_e, s) => fn(s))
});
