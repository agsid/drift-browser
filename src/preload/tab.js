'use strict';
// Runs in every web page and iframe before page scripts: applies cosmetic ad filters.
const { ipcRenderer, webFrame, contextBridge } = require('electron');

try {
  if (/^https?:/.test(location.href)) {
    const r = ipcRenderer.sendSync('drift:cosmetics', location.href);
    if (r) {
      if (r.styles) webFrame.insertCSS(r.styles, { cssOrigin: 'user' });
      for (const s of r.scripts || []) webFrame.executeJavaScript(s).catch(() => {});
    }
  }
} catch { /* never break the page */ }

// Google sign-in: hide the Chrome-only properties so the page matches the Firefox user
// agent Drift sends there (see main.js). Runs before Google's own scripts.
if (location.hostname === 'accounts.google.com') {
  webFrame.executeJavaScript(`(() => {
    try { delete Navigator.prototype.userAgentData; } catch {}
    Object.defineProperty(Navigator.prototype, 'vendor', { get: () => '', configurable: true });
    try { delete window.chrome; } catch {}
  })()`).catch(() => {});
}

// Settings page API (only on drift://settings).
if (location.href.startsWith('drift://settings')) {
  contextBridge.exposeInMainWorld('driftSettings', {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (k, v) => ipcRenderer.invoke('settings:set', k, v),
    ws: (action) => ipcRenderer.invoke('settings:ws', action),
    unshield: (host) => ipcRenderer.invoke('settings:unshield', host),
    clearData: () => ipcRenderer.invoke('settings:clearData'),
    updateLists: () => ipcRenderer.invoke('settings:updateLists'),
    restart: () => ipcRenderer.send('settings:restart'),
    extensions: () => ipcRenderer.invoke('settings:extensions'),
    removeExtension: (id) => ipcRenderer.invoke('settings:removeExtension', id),
    openWebStore: () => ipcRenderer.send('settings:openWebStore'),
    clearHistory: () => ipcRenderer.invoke('settings:clearHistory'),
    toast: (t) => ipcRenderer.send('settings:toast', t),
  });
}

// Tiny API for Drift's own new tab page.
if (location.protocol === 'drift:') {
  contextBridge.exposeInMainWorld('driftNewtab', {
    navigate: (text) => ipcRenderer.send('newtab:navigate', text),
    info: () => ipcRenderer.invoke('newtab:info'),
  });
}

// Tell the browser when the user copies text, so the island can show what was copied.
// Only in the top frame, and never from password fields.
if (window === window.top && /^(https?|file):/.test(location.href)) {
  document.addEventListener('copy', () => {
    try {
      const el = document.activeElement;
      let text = '';
      if (el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type !== 'password'))) {
        text = (el.value || '').slice(el.selectionStart || 0, el.selectionEnd || 0);
      } else if (!(el && el.tagName === 'INPUT')) {
        text = String(window.getSelection() || '');
      }
      if (text.trim()) ipcRenderer.send('drift:copied', text.slice(0, 300));
    } catch { /* never break the page */ }
  }, true);
}
