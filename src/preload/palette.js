'use strict';
// Bridge for the Ctrl+T search overlay.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('palette', {
  onOpen: (fn) => ipcRenderer.on('open', (_e, d) => fn(d)),
  query: (q) => ipcRenderer.invoke('palette:query', q),
  suggest: (q) => ipcRenderer.invoke('palette:suggest', q),
  go: (r) => ipcRenderer.send('palette:go', r),
  close: () => ipcRenderer.send('palette:close'),
});
