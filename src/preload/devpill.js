'use strict';
// Bridge for the Ctrl+D dev pill.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pill', {
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  do: (action) => ipcRenderer.send('devpill:do', action),
});
