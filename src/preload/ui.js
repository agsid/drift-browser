'use strict';
// Bridge for the sidebar UI only. Every message is prefixed "ui:" and checked in main.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('drift', {
  send: (channel, ...args) => ipcRenderer.send(`ui:${channel}`, ...args),
  on: (channel, fn) => ipcRenderer.on(channel, (_e, data) => fn(data)),
});

// Chrome extension toolbar buttons: <browser-action-list>
try {
  require('electron-chrome-extensions/browser-action').injectBrowserAction();
} catch (e) {
  console.error('[drift] extension toolbar unavailable:', e.message);
}
