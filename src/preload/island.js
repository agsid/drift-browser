'use strict';
// Bridge for the island (buddy, toasts, media pill, class countdown, copied notes).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('islandApi', {
  onToast: (fn) => ipcRenderer.on('toast', (_e, t) => fn(t)),
  onMedia: (fn) => ipcRenderer.on('media', (_e, m) => fn(m)),
  onSchool: (fn) => ipcRenderer.on('school', (_e, s) => fn(s)),
  onConfig: (fn) => ipcRenderer.on('config', (_e, c) => fn(c)),
  onPointer: (fn) => ipcRenderer.on('pointer', (_e, x, y) => fn(x, y)),
  hideBuddy: () => ipcRenderer.send('island:hideBuddy'),
  action: (id) => ipcRenderer.send('island:action', id),
  media: (id, action) => ipcRenderer.send('island:media', id, action),
  size: (w, h) => ipcRenderer.send('island:size', w, h),
  screenshot: () => ipcRenderer.send('island:screenshot'),
  hideMedia: () => ipcRenderer.send('island:hideMedia'),
});
