'use strict';
// Bridge for the island (toasts, media pill, copied notes).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('islandApi', {
  onToast: (fn) => ipcRenderer.on('toast', (_e, t) => fn(t)),
  onMedia: (fn) => ipcRenderer.on('media', (_e, m) => fn(m)),
  action: (id) => ipcRenderer.send('island:action', id),
  media: (id, action) => ipcRenderer.send('island:media', id, action),
  size: (w, h) => ipcRenderer.send('island:size', w, h),
  screenshot: () => ipcRenderer.send('island:screenshot'),
  hideMedia: () => ipcRenderer.send('island:hideMedia'),
});
