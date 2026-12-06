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

// Where the pointer is, for the island buddy's eyes (coordinates only, throttled; the
// browser converts them to the island's own).
{
  let last = 0;
  window.addEventListener('pointermove', (e) => {
    const now = Date.now();
    if (now - last < 33) return;
    last = now;
    ipcRenderer.send('drift:pointer', e.clientX, e.clientY);
  }, { passive: true, capture: true });
}
