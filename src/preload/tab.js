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
    school: () => ipcRenderer.invoke('settings:school'),
    schoolEdit: (a) => ipcRenderer.invoke('settings:schoolEdit', a),
    schoolResync: () => ipcRenderer.invoke('settings:schoolResync'),
    browsers: () => ipcRenderer.invoke('settings:browsers'),
    importFrom: (id, what) => ipcRenderer.invoke('settings:import', id, what),
    update: () => ipcRenderer.invoke('settings:update'),
    updateCheck: () => ipcRenderer.invoke('settings:updateCheck'),
    updateInstall: () => ipcRenderer.invoke('settings:updateInstall'),
    passwords: () => ipcRenderer.invoke('settings:passwords'),
    passwordReveal: (id) => ipcRenderer.invoke('settings:passwordReveal', id),
    passwordCopy: (id) => ipcRenderer.invoke('settings:passwordCopy', id),
    passwordDelete: (id) => ipcRenderer.invoke('settings:passwordDelete', id),
    passwordsImport: () => ipcRenderer.invoke('settings:passwordsImport'),
    passwordsExport: () => ipcRenderer.invoke('settings:passwordsExport'),
  });
}

// Tiny API for Drift's own new tab page.
if (location.protocol === 'drift:') {
  contextBridge.exposeInMainWorld('driftNewtab', {
    navigate: (text) => ipcRenderer.send('newtab:navigate', text),
    info: () => ipcRenderer.invoke('newtab:info'),
    school: () => ipcRenderer.invoke('newtab:school'),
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

// Where the pointer is, for the island buddy's eyes (coordinates only, throttled; the
// browser converts them to the island's own).
if (window === window.top) {
  let last = 0;
  window.addEventListener('pointermove', (e) => {
    const now = Date.now();
    if (now - last < 33) return;
    last = now;
    ipcRenderer.send('drift:pointer', e.clientX, e.clientY);
  }, { passive: true, capture: true });
}

// Password manager, page side. Runs in every frame of web pages; the browser decides
// which site a frame belongs to, so nothing here can ask for another site's logins.
// - first time a login field is focused: ask the browser to offer a saved login (island)
// - a login form is sent: hand the username + password to the browser to offer saving
// - "Fill" from the island / context menu: the browser sends this frame its login
if (/^https?:/.test(location.href)) {
  const isPw = (el) => el instanceof HTMLInputElement && el.type === 'password';
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const TEXTY = new Set(['text', 'email', 'tel', 'url', '']);
  // The username box: the last visible text-like input before the password box.
  const userFieldFor = (pw) => {
    const scope = pw.form || document;
    let best = null;
    for (const i of scope.querySelectorAll('input')) {
      if (i === pw) break;
      if (TEXTY.has(i.type) && visible(i) && !i.disabled && !i.readOnly) best = i;
    }
    return best;
  };
  const hasPw = () => [...document.querySelectorAll('input[type=password]')].some(visible);
  let offered = false;
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (offered || !(el instanceof HTMLInputElement)) return;
    const loginy = isPw(el) || (TEXTY.has(el.type) && /user|email|login|account|identifier/i.test(`${el.name} ${el.id} ${el.autocomplete}`));
    if (loginy && hasPw()) { offered = true; ipcRenderer.send('pw:focus'); }
  }, true);

  const setValue = (el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  ipcRenderer.on('pw:fill', (_e, cred) => {
    const a = document.activeElement;
    const pw = isPw(a) && visible(a) ? a : [...document.querySelectorAll('input[type=password]')].find(visible);
    if (!pw || !cred) return;
    const u = isPw(a) ? userFieldFor(pw) : (a instanceof HTMLInputElement && TEXTY.has(a.type) ? a : userFieldFor(pw));
    if (u && cred.username) setValue(u, cred.username);
    setValue(pw, cred.password);
    lastSent = `${cred.username}\0${cred.password}`; // already saved: don't offer to save it again
  });

  let lastSent = '';
  const capture = () => {
    const pw = [...document.querySelectorAll('input[type=password]')].find((i) => i.value && visible(i));
    if (!pw) return;
    const u = userFieldFor(pw);
    const sig = `${u ? u.value : ''}\0${pw.value}`;
    if (sig === lastSent) return;
    lastSent = sig;
    ipcRenderer.send('pw:submitted', u ? u.value : '', pw.value);
  };
  document.addEventListener('submit', capture, true);
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element && e.target.closest('button, input[type=submit], input[type=button], [role=button]');
    if (b) setTimeout(capture, 0);
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && isPw(e.target)) capture(); }, true);
}
