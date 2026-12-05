'use strict';
// Bridge for the area-screenshot layer.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snipApi', {
  onStart: (fn) => ipcRenderer.on('start', () => fn()),
  done: (rect) => ipcRenderer.send('snip:done', rect),
  cancel: () => ipcRenderer.send('snip:cancel'),
});
