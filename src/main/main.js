'use strict';
// Drift — a Zen-style privacy browser built on Electron (Chromium).
const {
  app, BaseWindow, WebContentsView, ipcMain, session, Menu, clipboard,
  protocol, net, shell, dialog, nativeTheme, nativeImage, ClipboardItem,
} = require('electron');
const school = require('./school');
const passwords = require('./passwords');
const updater = require('./updater');
const importer = require('./importer');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

// src/main -> project root, then into src/preload and src/renderer.
const SRC = path.join(__dirname, '..');
const preload = (name) => path.join(SRC, 'preload', `${name}.js`);
const page = (name) => path.join(SRC, 'renderer', name);
const { FiltersEngine, Request } = require('@ghostery/adblocker');
const { parse: parseDomain } = require('tldts');
const { ElectronChromeExtensions } = require('electron-chrome-extensions');
const { installChromeWebStore, uninstallExtension } = require('electron-chrome-web-store');

app.setName('Drift');
app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
// Saved passwords and cookies are locked with the system keyring, so the keyring may ask
// to be unlocked once per login. Chromium only picks the keyring by itself on GNOME/KDE;
// on other desktops (Hyprland, Sway…) it would quietly fall back to a fixed key, so the
// Secret Service (GNOME Keyring, KeePassXC, KWallet 6) is asked for by name.
if (process.platform === 'linux' && !app.commandLine.hasSwitch('password-store')) {
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
}
protocol.registerSchemesAsPrivileged([
  { scheme: 'drift', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const USER = app.getPath('userData');
const STATE_FILE = path.join(USER, 'state.json');
const ENGINE_CACHE = path.join(USER, 'adblock-engine.bin');
const HISTORY_FILE = path.join(USER, 'history.json');
// "Force dark on every site" is a Chromium feature that must be set before startup.
let forceDarkActive = false;
try {
  if (JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).settings?.forceDark) {
    app.commandLine.appendSwitch('enable-features', 'WebContentsForceDark');
    forceDarkActive = true;
  }
} catch { /* first run */ }

// ---- startup log + graphics fallback -----------------------------------------
// drift.log in the profile folder (%APPDATA%\Drift on Windows) records startup info and
// errors, so a problem on someone else's computer can be diagnosed from the file.
const LOG_FILE = path.join(USER, 'drift.log');
function dlog(...parts) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (p instanceof Error ? p.stack : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
  try {
    fs.mkdirSync(USER, { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 512 * 1024) fs.renameSync(LOG_FILE, `${LOG_FILE}.old`);
    fs.appendFileSync(LOG_FILE, line);
  } catch { /* logging must never break the app */ }
}
process.on('uncaughtException', (e) => { dlog('[main] uncaught', e); });
process.on('unhandledRejection', (e) => { dlog('[main] unhandled rejection', e instanceof Error ? e : String(e)); });

// Some graphics drivers (mostly on Windows) leave Chromium's GPU compositor drawing a
// black window. When the GPU process fails, Drift remembers it and restarts with
// hardware acceleration off. Run with --disable-gpu (or delete the file) to control it.
const NO_GPU_FLAG = path.join(USER, 'gpu-disabled');
const noGpu = fs.existsSync(NO_GPU_FLAG) || process.argv.includes('--disable-gpu');
if (noGpu) app.disableHardwareAcceleration();
app.on('child-process-gone', (_e, d) => {
  dlog('[main] child process gone', { type: d.type, reason: d.reason, exitCode: d.exitCode });
  if (d.type === 'GPU' && !noGpu && d.reason !== 'clean-exit') {
    try { fs.writeFileSync(NO_GPU_FLAG, `GPU process ${d.reason} (exit ${d.exitCode}) on ${new Date().toISOString()}\n`); } catch { /* ignore */ }
    dlog('[main] turning hardware acceleration off and restarting');
    app.relaunch();
    app.exit(0);
  }
});
dlog('[main] start', { version: app.getVersion(), electron: process.versions.electron, platform: process.platform, release: require('os').release(), arch: process.arch, packaged: app.isPackaged, noGpu });

const NEWTAB = 'drift://newtab/';
const SIDEBAR_COMPACT = 64;

const SEARCH = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s', suggest: 'https://duckduckgo.com/ac/?type=list&q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s', suggest: 'https://search.brave.com/api/suggest?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s', suggest: 'https://suggestqueries.google.com/complete/search?client=firefox&q=%s' },
};
const WS_COLORS = ['#8b7cf6', '#f2765a', '#3fb6a8', '#e5b94e', '#5aa0f2', '#e06bb3', '#7bc96f'];

// ---------------------------------------------------------------- state
let win = null;
// Set once the window starts closing: from then on, tabs going away is shutdown, not the
// user closing them, so nothing is removed from the saved session.
let quitting = false;
let ui = null;
const tabs = new Map();          // id -> tab
const wcToTab = new Map();       // webContents id -> tab
const tabOf = (wc) => wcToTab.get(wc.id);
let order = [];                  // tab ids, display order
let nextId = 1;
let activeId = null;
let workspaces = [];
let activeWs = null;
const lastActive = {};           // workspace id -> tab id
const closedTabs = [];
const downloads = [];
let settings = {
  search: 'google', sidebar: true, totalBlocked: 0, listsUpdated: 0,
  bg: '#141318', darkMode: true, forceDark: false,
  // view
  sidebarWidth: 264, sidebarRight: false, gap: 8, radius: 10,
  collapsedStyle: 'icons', hoverExpand: true, showWinControls: true,
  closeButton: 'hover', newTabPosition: 'end', newTabOpens: 'popup',
  // privacy
  blockAds: true, blockCookies: true, stripParams: true, gpc: true,
  // performance / dev
  unloadAfter: 30, devRing: true, suggestions: true, islandMedia: true,
  school: fs.existsSync(school.appDataFile()), schoolSource: fs.existsSync(school.appDataFile()) ? 'app' : 'wilton', schoolIsland: true,
  passwordsOffer: true, islandBuddy: true, breakEvery: 40,
  buddyShape: 'Ball', buddyEyes: 'Slant', buddyColor: '#f3f2f8', buddyGlow: true,
};
const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const isBool = (v) => typeof v === 'boolean';
const intIn = (lo, hi) => (v) => Number.isInteger(v) && v >= lo && v <= hi;
const oneOf = (...xs) => (v) => xs.includes(v);
const SCHEMA = {
  search: (v) => !!SEARCH[v], sidebar: isBool, bg: isColor, darkMode: isBool, forceDark: isBool,
  sidebarWidth: intIn(200, 420), sidebarRight: isBool, gap: intIn(0, 24), radius: intIn(0, 24),
  collapsedStyle: oneOf('icons', 'hidden'), hoverExpand: isBool, showWinControls: isBool,
  closeButton: oneOf('hover', 'always'), newTabPosition: oneOf('end', 'next'), newTabOpens: oneOf('popup', 'page'),
  blockAds: isBool, blockCookies: isBool, stripParams: isBool, gpc: isBool,
  unloadAfter: oneOf(0, 10, 30, 60, 120), devRing: isBool, suggestions: isBool, islandMedia: isBool,
  school: isBool, schoolSource: oneOf('app', 'wilton'), schoolIsland: isBool, passwordsOffer: isBool,
  islandBuddy: isBool, breakEvery: oneOf(0, 20, 30, 40, 60),
  buddyShape: oneOf('Ball', 'Cube', 'Pill', 'Hexagon', 'Hex flat'), buddyEyes: oneOf('Slant', 'Dots', 'Squares', 'Sleepy', 'Tall'),
  buddyColor: isColor, buddyGlow: isBool,
};
let extensions = null;
let overlay = false;   // collapsed sidebar temporarily expanded over the page
let menuOpen = false;
let shieldsOff = new Set();      // site hostnames with shields down
let htmlFullscreen = false;
let engine = null;

const hostOf = (u) => {
  try {
    const h = new URL(u).hostname;
    return h.replace(/^www\./, '');
  } catch { return ''; }
};
const isWeb = (u) => /^(https?|wss?):/i.test(u);
// Glow drawn on the page's own edge for local dev pages. It sits above the page but
// ignores the mouse, and only its opacity animates (cheap: no repainting).
const DEV_CSS = `
html::after {
  content: "" !important; position: fixed !important; inset: 0 !important; z-index: 2147483647 !important;
  pointer-events: none !important; will-change: opacity;
  box-shadow:
    inset 0 0 0 2px rgba(255, 140, 20, .95),
    inset 0 0 14px 4px rgba(255, 150, 30, .75),
    inset 0 0 42px 10px rgba(255, 120, 0, .45),
    inset 0 0 90px 18px rgba(255, 90, 0, .22) !important;
  animation: drift-dev-glow 3.2s ease-in-out infinite !important;
}
@keyframes drift-dev-glow { 0%, 100% { opacity: 1; } 50% { opacity: .6; } }`;
async function applyDevGlow(t) {
  const wc = t.view?.webContents;
  if (!wc) return;
  const want = settings.devRing && (!!devHost(wc.getURL()) || !!t.device);
  if (want && !t.devCssKey) t.devCssKey = await wc.insertCSS(DEV_CSS).catch(() => null);
  else if (!want && t.devCssKey) { wc.removeInsertedCSS(t.devCssKey).catch(() => {}); t.devCssKey = null; }
}
// Local development pages get the glowing "dev" ring.
function devHost(u) {
  try {
    const x = new URL(u);
    if (x.protocol === 'file:') return 'file';
    if (!/^https?:$/.test(x.protocol)) return null;
    const h = x.hostname;
    if (h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '[::1]' || h === '0.0.0.0'
      || h.endsWith('.local') || h.endsWith('.test') || /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h)) return x.host;
  } catch { /* not a URL */ }
  return null;
}

// ---------------------------------------------------------------- Google sign-in
// Google refuses sign-in from Electron-based browsers ("This browser or app may not be
// secure"), but accepts Firefox. On accounts.google.com only, Drift presents as Firefox.
const FIREFOX_UA = {
  win32: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0',
  darwin: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0',
}[process.platform] || 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';
const isGoogleSignIn = (u) => /^https:\/\/accounts\.google\.com(\/|$)/i.test(u || '');
let chromeUA = '';

// ---------------------------------------------------------------- privacy: tracking params
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'mc_cid', 'mc_eid', 'yclid',
  'twclid', 'igshid', 'igsh', '_hsenc', '_hsmi', 'mkt_tok', 'oly_anon_id', 'oly_enc_id',
  'vero_id', '_openstat', 'ttclid', 'ref_src', 's_cid', 'si', 'spm', '__s',
]);
function stripTracking(u) {
  try {
    const url = new URL(u);
    let changed = false;
    for (const k of [...url.searchParams.keys()]) {
      // "si" is only a tracker on YouTube/Spotify links; avoid breaking other sites.
      if (k === 'si' && !/(youtube\.com|youtu\.be|spotify\.com)$/.test(url.hostname)) continue;
      if (k.startsWith('utm_') || TRACKING_PARAMS.has(k)) { url.searchParams.delete(k); changed = true; }
    }
    return changed ? url.toString() : u;
  } catch { return u; }
}

// ---------------------------------------------------------------- privacy: ad/tracker engine
async function loadEngine(force = false) {
  try {
    if (!force && fs.existsSync(ENGINE_CACHE)) {
      try {
        engine = FiltersEngine.deserialize(fs.readFileSync(ENGINE_CACHE));
        push();
        const ageDays = (Date.now() - fs.statSync(ENGINE_CACHE).mtimeMs) / 864e5;
        if (ageDays < 3) return;
      } catch { /* cache from an older engine version: rebuild */ }
    }
    const fresh = await FiltersEngine.fromPrebuiltFull((...a) => fetch(...a));
    fs.writeFileSync(ENGINE_CACHE, fresh.serialize());
    engine = fresh;
    settings.listsUpdated = Date.now();
    save();
    if (force) toast({ type: 'success', title: 'Filter lists updated', description: 'Latest ad & tracker lists loaded' });
  } catch (e) {
    console.error('[drift] could not download filter lists:', e.message);
    if (force) toast({ type: 'error', title: 'Could not update filter lists', description: 'Check your connection and try again' });
  }
  push();
}

const TYPE = {
  mainFrame: 'main_frame', subFrame: 'sub_frame', stylesheet: 'stylesheet', script: 'script',
  image: 'image', font: 'font', object: 'object', xhr: 'xmlhttprequest', ping: 'ping',
  cspReport: 'csp_report', media: 'media', webSocket: 'websocket', other: 'other',
};

// The page a request belongs to (for third-party checks and per-site shields).
function topUrlFor(d) {
  const t = wcToTab.get(d.webContentsId);
  if (t) return t.pendingUrl || t.url;
  try { return d.frame?.top?.url || d.referrer || ''; } catch { return d.referrer || ''; }
}

function setupPrivacy(ses) {
  ses.webRequest.onBeforeRequest((d, cb) => {
    if (!isWeb(d.url)) return cb({});
    if (d.resourceType === 'mainFrame') {
      const clean = settings.stripParams ? stripTracking(d.url) : d.url;
      return cb(clean !== d.url ? { redirectURL: clean } : {});
    }
    if (!engine || !settings.blockAds) return cb({});
    const top = topUrlFor(d);
    if (!top || shieldsOff.has(hostOf(top))) return cb({});
    const { match, redirect } = engine.match(Request.fromRawDetails({
      url: d.url, sourceUrl: top, type: TYPE[d.resourceType] || 'other',
    }));
    if (match || redirect) {
      // Count each blocked URL once per page: some ad scripts retry blocked requests in a loop.
      const t = wcToTab.get(d.webContentsId);
      const seen = t ? t.blockedUrls : null;
      if (!seen || !seen.has(d.url)) {
        if (seen) { seen.add(d.url); t.blocked = seen.size; }
        settings.totalBlocked++;
        push(); save();
      }
      return cb(redirect ? { redirectURL: redirect.dataUrl } : { cancel: true });
    }
    cb({});
  });

  const thirdParty = (d) => {
    if (!settings.blockCookies) return false;
    const top = topUrlFor(d);
    if (!top || !isWeb(top) || shieldsOff.has(hostOf(top))) return false;
    const a = parseDomain(d.url).domain;
    const b = parseDomain(top).domain;
    return !!a && !!b && a !== b;
  };

  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    const h = d.requestHeaders;
    if (settings.gpc) h['Sec-GPC'] = '1';
    if (isGoogleSignIn(d.url)) {
      for (const k of Object.keys(h)) if (/^sec-ch-ua/i.test(k) || k.toLowerCase() === 'user-agent') delete h[k];
      h['User-Agent'] = FIREFOX_UA;
    }
    if (d.resourceType !== 'mainFrame' && thirdParty(d)) {
      for (const k of Object.keys(h)) if (k.toLowerCase() === 'cookie') delete h[k];
    }
    cb({ requestHeaders: h });
  });

  ses.webRequest.onHeadersReceived((d, cb) => {
    if (d.resourceType === 'mainFrame' || !d.responseHeaders || !thirdParty(d)) return cb({});
    const h = d.responseHeaders;
    for (const k of Object.keys(h)) if (k.toLowerCase() === 'set-cookie') delete h[k];
    cb({ responseHeaders: h });
  });

  // Cosmetic filtering: element-hiding CSS + scriptlets, fetched by the tab preload.
  ipcMain.on('drift:cosmetics', (e, url) => {
    e.returnValue = null;
    if (!engine || !settings.blockAds || !/^https?:/.test(url)) return;
    const t = wcToTab.get(e.sender.id);
    const top = t ? (t.pendingUrl || t.url) : url;
    if (shieldsOff.has(hostOf(top))) return;
    const { hostname, domain } = parseDomain(url);
    try {
      const { styles, scripts } = engine.getCosmeticsFilters({
        url, hostname, domain: domain || hostname,
        getBaseRules: true, getInjectionRules: true, getExtendedRules: false,
        getRulesFromHostname: true, getRulesFromDOM: false,
      });
      e.returnValue = { styles, scripts };
    } catch { /* ignore */ }
  });

  // Permissions: never granted silently.
  const decisions = new Map();
  const ALWAYS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
  const ASK = {
    media: 'use your camera or microphone', geolocation: 'know your location',
    notifications: 'show notifications', 'clipboard-read': 'read your clipboard',
    midi: 'use MIDI devices', midiSysex: 'use MIDI devices', openExternal: 'open an external app',
    'display-capture': 'capture your screen', 'idle-detection': 'know when you are idle',
  };
  ses.setPermissionRequestHandler(async (wc, perm, cb, details) => {
    if (ALWAYS.has(perm)) return cb(true);
    if (!ASK[perm]) return cb(false);
    let origin;
    try { origin = new URL(details.requestingUrl).origin; } catch { return cb(false); }
    let what = ASK[perm];
    if (perm === 'media') {
      const m = details.mediaTypes || [];
      what = m.includes('video') && m.includes('audio') ? 'use your camera and microphone'
        : m.includes('video') ? 'use your camera' : m.includes('audio') ? 'use your microphone' : what;
    }
    const key = `${origin}|${perm}|${(details.mediaTypes || []).join(',')}`;
    if (decisions.has(key)) return cb(decisions.get(key));
    const opts = {
      type: 'question', buttons: ['Block', 'Allow'], defaultId: 0, cancelId: 0,
      message: `${new URL(origin).host} wants to ${what}`,
      detail: 'Your choice is remembered until Drift is closed.',
    };
    let res;
    try { res = await dialog.showMessageBox(win, opts); } catch { res = await dialog.showMessageBox(opts); }
    const ok = res.response === 1;
    decisions.set(key, ok);
    cb(ok);
  });
  ses.setPermissionCheckHandler((wc, perm, origin) => {
    if (ALWAYS.has(perm)) return true;
    for (const [k, v] of decisions) if (k.startsWith(`${origin}|${perm}|`)) return v;
    return false;
  });

  // Downloads go straight to ~/Downloads with a unique name.
  ses.on('will-download', (e, item) => {
    const dir = app.getPath('downloads');
    const name = item.getFilename();
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    let p = path.join(dir, name);
    for (let n = 1; fs.existsSync(p); n++) p = path.join(dir, `${base} (${n})${ext}`);
    item.setSavePath(p);
    const d = { id: `${Date.now()}${Math.random()}`, name: path.basename(p), path: p, state: 'progressing', received: 0, total: item.getTotalBytes() };
    downloads.unshift(d);
    downloads.splice(30);
    item.on('updated', (_, state) => { d.state = state; d.received = item.getReceivedBytes(); d.total = item.getTotalBytes(); push(); });
    item.once('done', (_, state) => {
      d.state = state; d.received = d.total; push();
      if (state === 'completed') toast({ type: 'success', title: 'Download complete', description: d.name, button: { title: 'Open', onClick: () => shell.openPath(p) } });
      else if (state === 'interrupted') toast({ type: 'error', title: 'Download failed', description: d.name });
    });
    push();
    toast({ type: 'info', title: 'Downloading', description: d.name });
  });
}

// ---------------------------------------------------------------- tabs
function toUrl(text) {
  text = (text || '').trim();
  if (!text) return null;
  if (/^(https?|file|drift|about|chrome|data):/i.test(text)) return text;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
  if (!/\s/.test(text) && /^[^\s/?#]+\.[a-z][a-z0-9-]+(:\d+)?([/?#].*)?$/i.test(text)) return `https://${text}`;
  return SEARCH[settings.search].url.replace('%s', encodeURIComponent(text));
}

function createTab({ url = NEWTAB, wsId, pinned = false, title, favicon = null, activate: act = true, lazy = false, index, pinUrl, pinTitle } = {}) {
  const t = {
    id: nextId++, url, title: title || (url === NEWTAB ? 'New Tab' : url), favicon,
    wsId: pinned ? null : (wsId ?? activeWs), pinned, loading: false, blocked: 0, blockedUrls: new Set(),
    view: null, canBack: false, canFwd: false, audible: false, muted: false, pendingUrl: null,
  };
  if (pinned) { t.pinUrl = pinUrl || url; t.pinTitle = pinTitle || t.title; }
  tabs.set(t.id, t);
  if (index == null || index < 0) order.push(t.id); else order.splice(index, 0, t.id);
  if (!lazy) ensureView(t);
  if (act) activate(t.id);
  push(); save();
  return t;
}

function ensureView(t) {
  if (t.view) return;
  const view = new WebContentsView({
    webPreferences: {
      preload: preload('tab'),
      sandbox: true, contextIsolation: true, nodeIntegrationInSubFrames: true, spellcheck: true,
    },
  });
  if (typeof view.setBorderRadius === 'function') view.setBorderRadius(settings.radius);
  view.setVisible(false);
  win.contentView.addChildView(view);
  raiseIsland();
  t.view = view;
  const wc = view.webContents;
  wcToTab.set(wc.id, t);
  t.discarded = false;
  extensions?.addTab(wc, win);

  wc.setWindowOpenHandler(({ url, disposition }) => {
    // Real popups (OAuth logins, etc.) keep window.opener; everything else becomes a tab.
    if (disposition === 'new-window') {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, width: 520, height: 680 } };
    }
    createTab({ url, wsId: t.wsId ?? activeWs, activate: disposition !== 'background-tab', index: order.indexOf(t.id) + 1 });
    return { action: 'deny' };
  });

  const sync = () => {
    t.url = wc.getURL() || t.url;
    t.pendingUrl = null;
    t.canBack = wc.navigationHistory.canGoBack();
    t.canFwd = wc.navigationHistory.canGoForward();
    push(); save();
  };
  wc.on('did-start-navigation', (e, u, inPlace, isMain) => {
    const url = e.url ?? u;
    const main = e.isMainFrame ?? isMain;
    const same = e.isSameDocument ?? inPlace;
    if (main && !same) {
      t.pendingUrl = url; t.blocked = 0; t.blockedUrls.clear(); push();
      // Switch the page's own user agent for Google sign-in, and back afterwards.
      const want = isGoogleSignIn(url) ? FIREFOX_UA : chromeUA;
      if (want && wc.getUserAgent() !== want) wc.setUserAgent(want);
    }
  });
  wc.on('did-navigate', (_, url) => {
    sync(); recordVisit(t, url);
    if (t.device) { t.emuKey = null; layout(); }   // make sure emulation survived the navigation
  });
  wc.on('did-navigate-in-page', sync);
  wc.on('did-start-loading', () => { t.loading = true; push(); });
  wc.on('dom-ready', () => { t.devCssKey = null; applyDevGlow(t); });
  wc.on('did-stop-loading', () => { t.loading = false; sync(); });
  wc.on('page-title-updated', (_, title) => { t.title = title; updateVisitTitle(t.url, title); push(); save(); });
  wc.on('page-favicon-updated', (_, favs) => {
    t.favicon = favs[0] || null;
    const h = history.find((x) => x.url === t.url);
    if (h && !h.favicon && t.favicon) { h.favicon = t.favicon; saveHistory(); }
    push(); save();
  });
  wc.on('audio-state-changed', (e) => { t.audible = !!e.audible; if (t.audible) t.hadMedia = true; push(); });
  wc.on('context-menu', (_, p) => pageMenu(t, p));
  wc.on('before-input-event', (e, input) => { if (handleKey(input)) e.preventDefault(); });
  wc.on('found-in-page', (_, r) => ui.webContents.send('found', { active: r.activeMatchOrdinal, total: r.matches }));
  wc.on('enter-html-full-screen', () => { htmlFullscreen = true; win.setFullScreen(true); layout(); });
  wc.on('leave-html-full-screen', () => { htmlFullscreen = false; win.setFullScreen(false); layout(); });
  wc.on('render-process-gone', () => { t.title = '💥 Tab crashed — reload'; t.loading = false; push(); });
  wc.on('did-fail-load', (_, code, desc, url, isMain) => {
    if (!isMain || code === -3) return; // -3 = aborted (e.g. user navigated away)
    const html = errorPage(url, desc);
    wc.executeJavaScript(`document.open();document.write(${JSON.stringify(html)});document.close();`).catch(() => {});
  });

  wc.loadURL(t.url).catch(() => {});
  layout();
}

function errorPage(url, desc) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!doctype html><title>Can't reach page</title><body style="margin:0;height:100vh;display:grid;place-items:center;font-family:system-ui;background:#18171c;color:#ddd">
  <div style="max-width:460px;text-align:center"><div style="font-size:48px">🌫️</div><h2>Can't reach ${esc(hostOf(url) || url)}</h2>
  <p style="opacity:.6">${esc(desc)}</p><button onclick="location.reload()" style="margin-top:12px;padding:8px 18px;border-radius:8px;border:0;background:#8b7cf6;color:#fff;font-size:14px;cursor:pointer">Try again</button></div>`;
}

function visibleIds() {
  const pinned = order.filter((id) => tabs.get(id).pinned);
  const ws = order.filter((id) => { const t = tabs.get(id); return !t.pinned && t.wsId === activeWs; });
  return [...pinned, ...ws];
}

function activate(id) {
  const t = tabs.get(id);
  if (!t) return;
  if (!t.pinned && t.wsId !== activeWs) activeWs = t.wsId;
  ensureView(t);
  const prev = tabs.get(activeId);
  if (prev) prev.lastUsed = Date.now();
  if (prev && !prev.pinned && prev.id !== id) lastActive[`${activeWs}:prev`] = prev.id; // where closing an Essential goes back to
  activeId = id;
  t.lastUsed = Date.now();
  lastActive[activeWs] = id;
  extensions?.selectTab(t.view.webContents);
  for (const o of tabs.values()) {
    if (o.view) o.view.setVisible(o.id === id);
    if (o.devtoolsView) o.devtoolsView.setVisible(o.id === id);
  }
  if (pillOpen()) win.contentView.addChildView(devPill);
  raiseIsland();
  pillState();
  layout();
  if (ui && !ui.webContents.isFocused()) t.view.webContents.focus();
  push(); save();
}

function closeTab(id) {
  if (quitting || !win || win.isDestroyed()) return;
  const t = tabs.get(id);
  if (!t) return;
  // Closing an Essential doesn't remove it (only Ctrl+Shift+D or "Remove from Essentials"
  // does): it's unloaded and goes back to the page it was pinned with.
  if (t.pinned) return closeEssential(t);
  if (t.url && t.url !== NEWTAB) closedTabs.push({ url: t.url, wsId: t.wsId, pinned: t.pinned });
  const idx = order.indexOf(id);
  order.splice(idx, 1);
  tabs.delete(id);
  closeConsole(t);
  const wc = t.view?.webContents;
  if (t.view) win.contentView.removeChildView(t.view);
  if (wc && !wc.isDestroyed()) {
    wcToTab.delete(wc.id);
    extensions?.removeTab(wc);
    wc.close();
  }
  if (activeId === id) {
    const candidates = order.filter((i) => { const o = tabs.get(i); return !o.pinned && o.wsId === activeWs; });
    const next = candidates.find((i) => order.indexOf(i) >= idx) ?? candidates[candidates.length - 1];
    activeId = null;
    if (next != null) activate(next); else createTab();
  }
  push(); save();
}

function closeEssential(t) {
  if (activeId === t.id) {
    const others = order.filter((i) => { const o = tabs.get(i); return !o.pinned && o.wsId === activeWs; });
    const back = tabs.get(lastActive[`${activeWs}:prev`]);
    const next = back && !back.pinned && back.wsId === activeWs ? back.id : others[others.length - 1];
    if (next != null) activate(next); else createTab();
  }
  closeConsole(t);
  if (t.view) {
    const wc = t.view.webContents;
    wcToTab.delete(wc.id);
    win.contentView.removeChildView(t.view);
    if (!wc.isDestroyed()) { extensions?.removeTab(wc); wc.close(); }
    t.view = null;
  }
  if (t.pinUrl) { t.url = t.pinUrl; if (t.pinTitle) t.title = t.pinTitle; }
  t.loading = false; t.audible = false;
  push(); save();
}

function switchWorkspace(wsId) {
  if (!workspaces.find((w) => w.id === wsId)) return;
  activeWs = wsId;
  const last = tabs.get(lastActive[wsId]);
  if (last && (last.pinned || last.wsId === wsId)) return activate(last.id);
  const first = order.find((i) => tabs.get(i).wsId === wsId);
  if (first != null) activate(first); else createTab({ wsId });
}

function addWorkspace(rename = true) {
  const n = workspaces.length;
  const ws = { id: `w${Date.now()}`, name: `Space ${n + 1}`, icon: ['🏠', '💼', '🎮', '📚', '🎵', '🧪', '🚀'][n % 7], color: WS_COLORS[n % WS_COLORS.length] };
  workspaces.push(ws);
  if (!rename) { push(); save(); return; }
  switchWorkspace(ws.id);
  ui.webContents.send('ws-rename');
}

function deleteWorkspace(wsId) {
  if (workspaces.length <= 1) return;
  for (const id of [...order]) if (tabs.get(id)?.wsId === wsId) {
    const t = tabs.get(id);
    if (t.view) { wcToTab.delete(t.view.webContents.id); win.contentView.removeChildView(t.view); t.view.webContents.close(); }
    tabs.delete(id);
    order = order.filter((i) => i !== id);
  }
  workspaces = workspaces.filter((w) => w.id !== wsId);
  if (activeWs === wsId) { activeId = null; switchWorkspace(workspaces[0].id); }
  push(); save();
}

let contentRect = null;
let sbAnim = null;   // sidebar width while animating
function sidebarSpace() {
  if (sbAnim != null) return sbAnim;
  if (settings.sidebar || overlay) return settings.sidebarWidth;
  return settings.collapsedStyle === 'icons' ? SIDEBAR_COMPACT : Math.max(settings.gap, 6);
}
// Spring the page edge to its new spot over ~220ms (easeOutBack overshoots a little).
let animTimer = null;
function animateLayout() {
  clearInterval(animTimer);
  const from = contentRect ? (settings.sidebarRight ? win.getContentBounds().width - contentRect.x - contentRect.width : contentRect.x) : null;
  sbAnim = null;
  const to = sidebarSpace();
  if (from == null || from === to) { layout(); return; }
  const start = Date.now();
  const D = 240;
  const ease = (x) => 1 - (1 - x) ** 3; // ease-out, no overshoot (the page edge shouldn't wobble)
  animTimer = setInterval(() => {
    const k = Math.min(1, (Date.now() - start) / D);
    sbAnim = Math.round(from + (to - from) * ease(k));
    layout();
    if (k >= 1) { clearInterval(animTimer); sbAnim = null; layout(); }
  }, 16);
}
function layout() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  const g = settings.gap;
  const right = settings.sidebarRight;
  const full = settings.sidebarWidth;
  // Space the sidebar takes from the page: full, a favicon strip, or just an edge to hover.
  const sb = sidebarSpace();
  ui.setBounds({ x: 0, y: 0, width, height });
  const left = right ? g : sb;
  const rightGap = right ? sb : g;
  const b = htmlFullscreen
    ? { x: 0, y: 0, width, height }
    : { x: left, y: g, width: Math.max(0, width - left - rightGap), height: Math.max(0, height - g * 2) };
  contentRect = b;
  const t = tabs.get(activeId);
  if (t?.view) {
    let pageArea = b;
    if (t.devtoolsView && !htmlFullscreen) {
      const consoleH = Math.round(b.height * 0.38);
      pageArea = { ...b, height: b.height - consoleH - 6 };
      t.devtoolsView.setBounds({ x: b.x, y: b.y + pageArea.height + 6, width: b.width, height: consoleH });
    }
    let pb = pageArea;
    let scale = 1;
    const d = t.device && DEVICES[t.device];
    if (d && !htmlFullscreen) {
      const [dw, dh] = t.rotated ? [d.h, d.w] : [d.w, d.h];
      // Fill the available space (small breathing room), even if that means zooming in.
      scale = Math.min(1.75, (pageArea.width - 16) / dw, (pageArea.height - 16) / dh);
      const w = Math.round(dw * scale);
      const h = Math.round(dh * scale);
      pb = { x: pageArea.x + Math.round((pageArea.width - w) / 2), y: pageArea.y + Math.round((pageArea.height - h) / 2), width: w, height: h };
    }
    t.view.setBounds(pb);
    if (typeof t.view.setBorderRadius === 'function') t.view.setBorderRadius(htmlFullscreen ? 0 : d ? Math.round(36 * scale) : settings.radius);
    applyDevice(t, scale);
  }
  placePill();
  placeIsland();
  if (snipOpen() && tabs.get(activeId)?.view) snip.setBounds(tabs.get(activeId).view.getBounds());
}

// ---------------------------------------------------------------- UI sync + persistence
let pushTimer = null;
function push() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (ui && !ui.webContents.isDestroyed()) ui.webContents.send('state', snapshot());
  }, 16);
}

function snapshot() {
  const a = tabs.get(activeId);
  const host = a && isWeb(a.url) ? hostOf(a.url) : '';
  return {
    tabs: order.map((id) => {
      const t = tabs.get(id);
      return { id, title: t.title, url: t.url === NEWTAB ? '' : t.url, favicon: t.favicon, wsId: t.wsId, pinned: t.pinned, loading: t.loading, audible: t.audible, muted: t.muted, hadMedia: !!t.hadMedia && !!t.view, discarded: !t.view };
    }),
    activeId, activeWs, workspaces,
    sidebar: settings.sidebar, search: settings.search, searchEngines: Object.fromEntries(Object.entries(SEARCH).map(([k, v]) => [k, v.name])),
    totalBlocked: settings.totalBlocked, listsUpdated: settings.listsUpdated, engineReady: !!engine,
    host, shieldsUp: !shieldsOff.has(host), blocked: a?.blocked || 0,
    canBack: !!a?.canBack, canFwd: !!a?.canFwd,
    downloads,
    ...settings, forceDarkActive, overlay,
    dev: settings.devRing && a ? devHost(a.url) : null, contentRect,
  };
}

let saveTimer = null;
let stateWritten = false; // the final save on close; later saves would only lose tabs
function save() {
  if (saveTimer || quitting) return;
  saveTimer = setTimeout(() => { saveTimer = null; writeState(); }, 1000);
}
function writeState() {
  if (stateWritten) return;
  try {
    const data = {
      workspaces, activeWs, activeIndex: order.indexOf(activeId),
      tabs: order.map((id) => { const t = tabs.get(id); return { url: t.url, title: t.title, favicon: t.favicon, wsId: t.wsId, pinned: t.pinned, pinUrl: t.pinUrl, pinTitle: t.pinTitle }; }),
      settings: { ...settings, shieldsOff: [...shieldsOff] },
    };
    fs.mkdirSync(USER, { recursive: true });
    fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(data));
    fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
  } catch (e) { console.error('[drift] save failed:', e.message); }
}
function restoreState() {
  let data = null;
  try { data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { /* first run */ }
  if (data?.settings) {
    const { shieldsOff: off, ...rest } = data.settings;
    settings = { ...settings, ...rest };
    if (!('islandBuddy' in rest)) settings.schoolIsland = true; // class pill is on by default since the buddy
    shieldsOff = new Set(off || []);
  }
  applyTheme();
  workspaces = data?.workspaces?.length ? data.workspaces : [{ id: 'w1', name: 'Home', icon: '🏠', color: WS_COLORS[0] }];
  activeWs = workspaces.find((w) => w.id === data?.activeWs)?.id || workspaces[0].id;
  for (const t of data?.tabs || []) {
    if (!t.pinned && !workspaces.find((w) => w.id === t.wsId)) continue;
    createTab({ ...t, activate: false, lazy: true });
  }
  const active = order[data?.activeIndex];
  if (active != null) activate(active); else switchWorkspace(activeWs);
}

// ---------------------------------------------------------------- history
let history = [];
try { history = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { /* none yet */ }
let historyTimer = null;
function saveHistory() {
  if (historyTimer) return;
  historyTimer = setTimeout(() => {
    historyTimer = null;
    try { fs.writeFileSync(HISTORY_FILE, JSON.stringify(history)); } catch { /* ignore */ }
  }, 3000);
}
function recordVisit(t, url) {
  if (!isWeb(url)) return;
  const last = history[0];
  if (last && last.url === url && Date.now() - last.time < 60000) return;
  history.unshift({ url, title: t.title || url, favicon: t.favicon, time: Date.now() });
  if (history.length > 5000) history.length = 5000;
  saveHistory();
}
function updateVisitTitle(url, title) {
  const h = history.find((x) => x.url === url);
  if (h && Date.now() - h.time < 10 * 60000) { h.title = title; saveHistory(); }
}
function queryHistory(q) {
  q = (q || '').toLowerCase().trim();
  const out = [];
  for (const h of history) {
    if (!q || h.url.toLowerCase().includes(q) || (h.title || '').toLowerCase().includes(q)) out.push(h);
    if (out.length >= 200) break;
  }
  return out;
}

// ---------------------------------------------------------------- memory: unload idle tabs
// Background tabs that haven't been used for a while are unloaded (their page process
// is closed) and reload when you click them, like Chrome's Memory Saver.
function discardTab(t) {
  if (!t.view || t.id === activeId || t.devtoolsView) return;
  const wc = t.view.webContents;
  t.url = wc.getURL() || t.url;
  t.device = null; t.emuKey = null; t.emuUa = null;
  wcToTab.delete(wc.id);
  win.contentView.removeChildView(t.view);
  extensions?.removeTab(wc);
  wc.close();
  t.view = null;
  t.loading = false;
  t.audible = false;
  push();
}
setInterval(() => {
  if (!settings.unloadAfter) return;
  const cutoff = Date.now() - settings.unloadAfter * 60000;
  for (const t of tabs.values()) {
    if (t.view && t.id !== activeId && !t.audible && (t.lastUsed || 0) < cutoff) discardTab(t);
  }
}, 60000);

// ---------------------------------------------------------------- media controls
const MEDIA_JS = (action) => `(() => {
  const els = [...document.querySelectorAll('video, audio')];
  const m = els.find((x) => !x.paused) || els.find((x) => x.currentTime > 0) || els[0];
  const meta = navigator.mediaSession && navigator.mediaSession.metadata;
  if (m) {
    const a = ${JSON.stringify(action)};
    if (a === 'toggle') m.paused ? m.play() : m.pause();
    if (a === 'back') m.currentTime = Math.max(0, m.currentTime - 10);
    if (a === 'forward') m.currentTime = Math.min(m.duration || 1e9, m.currentTime + 10);
    if (a === 'prev') { const b = document.querySelector('.ytp-prev-button, [data-testid="control-button-skip-back"]'); if (b && m.currentTime < 3) b.click(); else m.currentTime = 0; }
    if (a === 'next') { const b = document.querySelector('.ytp-next-button, [data-testid="control-button-skip-forward"]'); if (b) b.click(); else m.currentTime = m.duration || m.currentTime; }
  }
  return {
    has: !!m, paused: m ? m.paused : true, time: m ? m.currentTime : 0, duration: m && isFinite(m.duration) ? m.duration : 0,
    title: meta && meta.title || '', artist: meta && meta.artist || '',
    art: meta && meta.artwork && meta.artwork.length ? meta.artwork[meta.artwork.length - 1].src : '',
  };
})()`;
async function mediaInfo(action = 'info') {
  const out = [];
  for (const id of order) {
    const t = tabs.get(id);
    if (!t.view || !(t.hadMedia || t.audible)) continue;
    const info = await t.view.webContents.executeJavaScript(MEDIA_JS(id === action.id ? action.do : 'info'), true).catch(() => null);
    if (info?.has || t.audible) out.push({ id, tabTitle: t.title, favicon: t.favicon, host: hostOf(t.url), muted: t.muted, audible: t.audible, ...info });
  }
  return out;
}

// ---------------------------------------------------------------- Ctrl+T search overlay
let palette = null;
function paletteOpen() { return !!palette && palette.getVisible(); }
async function openPalette() {
  if (!palette) {
    palette = new WebContentsView({
      webPreferences: { preload: preload('palette'), sandbox: true, contextIsolation: true },
    });
    palette.setBackgroundColor('#00000000');
    palette.setVisible(false);
    palette.webContents.loadFile(page('palette.html'));
    palette.webContents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && (input.control || input.meta) && ['t', 'l'].includes(input.key.toLowerCase())) e.preventDefault();
      else if (input.key !== 'Escape' && handleKey(input)) e.preventDefault();
    });
    palette.webContents.on('blur', () => setTimeout(() => { if (paletteOpen() && !palette.webContents.isFocused()) closePalette(); }, 50));
    await new Promise((r) => palette.webContents.once('did-finish-load', r));
  }
  if (paletteOpen()) return;
  // Snapshot of the page to show blurred behind the box (native views can't be CSS-blurred).
  let shot = null;
  const wc = activeWc();
  if (wc && contentRect) {
    try {
      const img = await wc.capturePage();
      shot = img.resize({ width: Math.max(1, Math.round(img.getSize().width / 3)) }).toJPEG(70).toString('base64');
    } catch { /* page not paintable */ }
  }
  const { width, height } = win.getContentBounds();
  palette.setBounds({ x: 0, y: 0, width, height });
  win.contentView.addChildView(palette);   // top-most
  palette.setVisible(true);
  palette.webContents.focus();
  const ws = workspaces.find((w) => w.id === activeWs);
  palette.webContents.send('open', {
    shot: shot && `data:image/jpeg;base64,${shot}`, rect: contentRect, radius: settings.radius,
    accent: ws?.color, bg: settings.bg, search: SEARCH[settings.search].name,
    top: topSites(), recent: recentSites(),
  });
}
function closePalette() {
  if (!paletteOpen()) return;
  palette.setVisible(false);
  activeWc()?.focus();
}
function topSites() {
  const by = new Map();
  for (const h of history.slice(0, 3000)) {
    let origin;
    try { origin = new URL(h.url).origin; } catch { continue; }
    const e = by.get(origin) || { url: `${origin}/`, title: hostOf(h.url), favicon: h.favicon, n: 0 };
    e.n++;
    if (!e.favicon && h.favicon) e.favicon = h.favicon;
    by.set(origin, e);
  }
  return [...by.values()].sort((a, b) => b.n - a.n).slice(0, 8);
}
function recentSites() {
  const seen = new Set();
  const out = [];
  for (const h of history) {
    if (seen.has(h.url)) continue;
    seen.add(h.url);
    out.push({ url: h.url, title: h.title, favicon: h.favicon });
    if (out.length >= 6) break;
  }
  return out;
}
async function fetchSuggestions(q) {
  const eng = SEARCH[settings.search];
  if (!settings.suggestions || !eng.suggest || !q.trim() || /^[a-z]+:\/\//i.test(q)) return [];
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 1500);
    const res = await net.fetch(eng.suggest.replace('%s', encodeURIComponent(q)), { signal: ctl.signal, credentials: 'omit' });
    clearTimeout(timer);
    const data = await res.json();
    const list = Array.isArray(data) ? data[1] : [];
    return (list || []).filter((x) => typeof x === 'string').slice(0, 5);
  } catch { return []; }
}
async function paletteQuery(q) {
  const ql = q.toLowerCase().trim();
  const results = [];
  const looksUrl = toUrl(q) && !toUrl(q).startsWith(SEARCH[settings.search].url.split('%s')[0]);
  if (looksUrl) results.push({ type: 'url', value: toUrl(q), title: q, hint: 'Visit' });
  results.push({ type: 'search', value: q, title: q, hint: `Search ${SEARCH[settings.search].name}` });
  for (const id of order) {
    const t = tabs.get(id);
    if (t.url === NEWTAB) continue;
    if (t.title.toLowerCase().includes(ql) || t.url.toLowerCase().includes(ql)) {
      results.push({ type: 'tab', value: id, title: t.title, url: t.url, favicon: t.favicon, hint: 'Switch to tab' });
    }
    if (results.length > 6) break;
  }
  const seen = new Set();
  if (ql) {
    let n = 0;
    for (const b of bookmarks) {
      if (n >= 4) break;
      if (!(b.title.toLowerCase().includes(ql) || b.url.toLowerCase().includes(ql))) continue;
      if ([...tabs.values()].some((t) => t.url === b.url)) continue;
      seen.add(b.url); n++;
      results.push({ type: 'url', value: b.url, title: b.title, url: b.url, favicon: null, hint: 'Bookmark' });
    }
  }
  for (const h of queryHistory(q)) {
    if (seen.has(h.url) || [...tabs.values()].some((t) => t.url === h.url)) continue;
    seen.add(h.url);
    results.push({ type: 'url', value: h.url, title: h.title, url: h.url, favicon: h.favicon, hint: 'History' });
    if (seen.size >= 5) break;
  }
  return results;
}

// ---------------------------------------------------------------- school schedule
// Source "app": the School Schedule app's own data file, read live (re-read when it changes).
// Source "wilton": Drift's own copy, started from the app's data on this computer when it's
// installed, otherwise from the built-in Wilton bell schedule. Only Drift's copy is edited here.
const SCHOOL_FILE = path.join(USER, 'school.json');
let schoolCache = { key: '', data: null };
function schoolFile() {
  return settings.schoolSource === 'app' && fs.existsSync(school.appDataFile()) ? school.appDataFile() : SCHOOL_FILE;
}
function schoolData() {
  const file = schoolFile();
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch { /* not there yet */ }
  const key = `${file}:${mtime}`;
  if (schoolCache.key !== key) {
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* missing or unreadable */ }
    if (!raw && file === SCHOOL_FILE) raw = seedSchool();
    schoolCache = { key, data: school.normalize(raw) };
  }
  return schoolCache.data;
}
function seedSchool() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(school.appDataFile(), 'utf8')); } catch { /* app not installed */ }
  raw = school.normalize(raw || school.wilton());
  writeSchool(raw);
  return raw;
}
function writeSchool(data) {
  fs.mkdirSync(USER, { recursive: true });
  fs.writeFileSync(SCHOOL_FILE, JSON.stringify(data, null, 2));
  schoolCache.key = '';
}
function schoolState() {
  if (!settings.school) return null;
  try { return school.nowState(schoolData()); } catch (e) { dlog('[school]', e); return null; }
}
// The settings page's editor: class names/colors, days off, and "today is…" (Drift's copy only).
function schoolEdit(a) {
  if (settings.schoolSource !== 'wilton') return false;
  const d = schoolData();
  const data = JSON.parse(JSON.stringify(d));
  if (Array.isArray(a.classes)) {
    for (const c of a.classes) {
      const cur = data.classes.find((x) => x.key === c.key);
      if (!cur) continue;
      if (typeof c.name === 'string' && c.name.trim()) cur.name = c.name.trim().slice(0, 40);
      if (isColor(c.colorHex)) cur.colorHex = c.colorHex;
    }
  }
  if (Array.isArray(a.daysOff)) {
    data.school.daysOff = a.daysOff
      .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.start) && (!r.end || /^\d{4}-\d{2}-\d{2}$/.test(r.end)))
      .map((r) => ({ start: r.start, end: r.end && r.end >= r.start ? r.end : r.start, name: String(r.name || '').slice(0, 40) }))
      .slice(0, 200);
  }
  if (typeof a.today === 'string') {
    const n = (data.school.dayLabels || []).indexOf(a.today) + 1;
    if (n > 0) data.school.dayMap = { ...(data.school.dayMap || {}), [school.iso(new Date())]: n };
  }
  writeSchool(data);
  pushSchool();
  return true;
}
function schoolInfo() {
  const appFile = school.appDataFile();
  const data = (() => { try { return schoolData(); } catch { return null; } })();
  return {
    appFound: fs.existsSync(appFile), appFile, file: schoolFile(),
    editable: settings.schoolSource === 'wilton',
    school: data && { name: data.school.name, dayLabels: data.school.dayLabels || [], daysOff: data.school.daysOff || [] },
    classes: data ? data.classes : [],
    state: schoolState(),
  };
}
let schoolKey = '';
const clockOf = (min) => { const h = Math.floor(min / 60); return `${((h + 11) % 12) + 1}:${String(min % 60).padStart(2, '0')}`; };
// One line about school for the buddy's home card.
function schoolSummary(st) {
  if (!st) return null;
  const day = st.dayLabel ? `${st.dayLabel} day` : '';
  if (st.state === 'in') return `${st.current?.name || 'Class'} until ${clockOf(st.current.end)}${st.next ? ` · then ${st.next.name}` : ' · last class!'}`;
  if (st.state === 'between') return `${st.next?.name || 'Class'} starts at ${clockOf(st.next.start)}`;
  if (st.state === 'before') return `${day ? `${day} · ` : ''}school starts at ${clockOf(st.next.start)} with ${st.next.name}`;
  if (!st.nextDate) return st.state === 'after' ? 'School\'s done for today 🎉' : 'No school today';
  const nd = new Date(`${st.nextDate}T00:00`);
  const tomorrow = school.iso(new Date(Date.now() + 864e5)) === st.nextDate;
  const when = tomorrow ? 'Tomorrow' : nd.toLocaleDateString('en-US', { weekday: 'long' });
  return `${st.state === 'after' ? 'School\'s done for today 🎉' : 'No school today'} · ${when} is ${st.nextLabel ? `a ${st.nextLabel} day` : 'a school day'}`;
}
async function pushSchool() {
  const st = schoolState();
  const pill = st && settings.schoolIsland && ['in', 'between'].includes(st.state)
    ? { state: st.state, name: (st.state === 'in' ? st.current?.name : st.next?.name) || 'Class', next: st.next?.name || null, seconds: st.seconds, progress: st.progress, dayLabel: st.dayLabel, color: (st.state === 'in' ? st.current?.color : st.next?.color) || null }
    : null;
  const out = st ? { pill, summary: schoolSummary(st), color: (st.current || st.next || st.nextFirst)?.color || null } : null;
  const key = JSON.stringify(out && { ...out, pill: pill && { ...pill, seconds: Math.floor(pill.seconds / 30), progress: 0 } });
  if (key === schoolKey) return;
  schoolKey = key;
  if (!island && !pill) return;
  await ensureIsland();
  island.webContents.send('school', out && { ...out, pill: pill && { ...pill, at: Date.now() } });
}
setInterval(pushSchool, 15000);

// ---------------------------------------------------------------- bookmarks (imported)
const BOOKMARKS_FILE = path.join(USER, 'bookmarks.json');
let bookmarks = [];
try { bookmarks = JSON.parse(fs.readFileSync(BOOKMARKS_FILE, 'utf8')); } catch { /* none yet */ }
function saveBookmarks() { try { fs.writeFileSync(BOOKMARKS_FILE, JSON.stringify(bookmarks)); } catch { /* ignore */ } }

// ---------------------------------------------------------------- changelog
// The entry for this version from CHANGELOG.md (shipped with the app): [text, ...].
function whatsNew(version = app.getVersion()) {
  try {
    const md = fs.readFileSync(path.join(app.getAppPath(), 'CHANGELOG.md'), 'utf8');
    const start = md.indexOf(`\n## ${version}`);
    if (start < 0) return [];
    const end = md.indexOf('\n## ', start + 4);
    const items = [];
    for (const line of md.slice(start, end < 0 ? undefined : end).split('\n').slice(2)) {
      if (line.startsWith('- ')) items.push(line.slice(2).trim());
      else if (/^\s+\S/.test(line) && items.length) items[items.length - 1] += ` ${line.trim()}`;
    }
    return items.map((x) => x.replace(/`/g, ''));
  } catch { return []; }
}

// ---------------------------------------------------------------- import from other browsers
// Each part is imported on its own, so a locked history file doesn't stop the bookmarks.
function importFrom(id, what) {
  const p = importer.detect().find((x) => x.id === id);
  if (!p) throw new Error('That browser profile wasn\'t found. Reopen Settings and try again.');
  const res = { history: 0, bookmarks: 0, essentials: 0, errors: [] };
  const why = (part, e) => {
    dlog(`[import] ${p.browser} ${part} failed`, e?.cause || e);
    const locked = e?.message === 'locked' || /EBUSY|EPERM|EACCES|locked|busy/i.test(String(e?.cause?.message || e?.message));
    res.errors.push(locked ? `${part}: ${p.browser} is using it. Close ${p.browser} completely and try again.` : `${part}: ${e?.message || e}`);
  };
  dlog('[import] start', { browser: p.browser, kind: p.kind, what });
  if (what.history) {
    try {
      const have = new Map(history.map((h) => [h.url, h]));
      for (const h of importer.history(p)) {
        if (!Number.isFinite(h.time)) continue;
        const cur = have.get(h.url);
        if (cur) { if (h.time > cur.time) cur.time = h.time; continue; }
        const e = { url: h.url, title: h.title, favicon: null, time: h.time };
        history.push(e); have.set(h.url, e); res.history++;
      }
      history.sort((a, b) => b.time - a.time);
      if (history.length > 5000) history.length = 5000;
      saveHistory();
    } catch (e) { why('History', e); }
  }
  if (what.bookmarks) {
    try {
      const have = new Set(bookmarks.map((b) => b.url));
      const bm = importer.bookmarks(p);
      for (const b of bm) {
        if (have.has(b.url)) continue;
        have.add(b.url);
        bookmarks.push({ url: b.url, title: b.title, folder: b.folder || '', from: p.browser });
        res.bookmarks++;
      }
      saveBookmarks();
      // The old bookmarks bar becomes Essentials (pinned, loaded when clicked).
      const pinned = new Set([...tabs.values()].filter((t) => t.pinned).map((t) => t.url));
      for (const b of bm.filter((x) => x.bar).slice(0, 24)) {
        if (pinned.has(b.url)) continue;
        pinned.add(b.url);
        createTab({ url: b.url, title: b.title, pinned: true, activate: false, lazy: true });
        res.essentials++;
      }
      push(); save();
    } catch (e) { why('Bookmarks', e); }
  }
  dlog('[import] done', { history: res.history, bookmarks: res.bookmarks, essentials: res.essentials, errors: res.errors.length });
  return res;
}

// ---------------------------------------------------------------- passwords
passwords.init(path.join(USER, 'passwords.vault'));
// Offers waiting for a click in the island: where they came from, checked again on use.
let keyringWarned = false;
function pwAvailable() {
  const why = passwords.unavailableReason();
  if (why && !keyringWarned) { keyringWarned = true; toast({ type: 'warning', title: 'Passwords can\'t be saved', description: why, duration: 6000 }); }
  return !why;
}
function fillFrame(frame, origin, cred) {
  if (!frame || frame.isDestroyed?.() || frame.origin !== origin) return;
  passwords.touch(cred.id);
  frame.send('pw:fill', { username: cred.username, password: cred.password });
}
function offerFill(frame) {
  const origin = passwords.originOf(frame.origin);
  if (!origin || !settings.passwordsOffer || passwords.unavailableReason()) return;
  let creds;
  try { creds = passwords.forOrigin(origin); } catch (e) { dlog('[passwords] unlock failed'); return; }
  if (!creds.length) return;
  const host = new URL(origin).host;
  if (creds.length === 1) {
    const c = creds[0];
    toast({ type: 'info', title: `Sign in as ${c.username || 'saved login'}?`, description: `Saved password for ${host}`, duration: 8000, lock: true, button: { title: 'Fill', onClick: () => fillFrame(frame, origin, passwords.get(c.id)) } });
  } else {
    toast({
      type: 'info', title: `${creds.length} saved logins for ${host}`, description: 'Choose one to fill', duration: 8000, lock: true,
      button: { title: 'Choose', onClick: () => Menu.buildFromTemplate(creds.map((c) => ({ label: c.username || '(no username)', click: () => fillFrame(frame, origin, passwords.get(c.id)) }))).popup({ window: win }) },
    });
  }
}
function offerSave(frame, username, password) {
  const origin = passwords.originOf(frame.origin);
  if (!origin || !password || !settings.passwordsOffer || !pwAvailable()) return;
  let kind;
  try { kind = passwords.compare(origin, username, password); } catch (e) { dlog('[passwords] unlock failed'); return; }
  if (kind === 'same') return;
  const host = new URL(origin).host;
  toast({
    type: 'info', lock: true, duration: 12000,
    title: kind === 'update' ? 'Update saved password?' : 'Save password?',
    description: `${username || 'No username'} · ${host}`,
    button: {
      title: kind === 'update' ? 'Update' : 'Save',
      onClick: () => {
        try { passwords.upsert(origin, username, password); toast({ type: 'success', title: kind === 'update' ? 'Password updated' : 'Password saved', description: host, lock: true }); }
        catch (e) { toast({ type: 'error', title: 'Couldn\'t save the password', description: e.message }); }
      },
    },
  });
}
// Copy a password, then clear it from the clipboard after 30 s (if it's still there).
function copySecret(secret, title) {
  clipboard.writeText(secret);
  toast({ type: 'success', title, description: 'Clears from the clipboard in 30 seconds', lock: true });
  setTimeout(() => { if (clipboard.readText() === secret) clipboard.writeText(''); }, 30000);
}

// ---------------------------------------------------------------- island (top center)
// One small transparent view at the top center of the page: sileo toasts, a media pill
// that expands on hover, and "copied" notes. The renderer reports the size it needs and
// the view is kept exactly that big, so it never blocks clicks on the page around it.
let island = null;
let islandReady = null;
let islandSize = { w: 0, h: 0 };
const toastActions = new Map();
function ensureIsland() {
  if (!island) {
    island = new WebContentsView({
      webPreferences: { preload: preload('island'), sandbox: true, contextIsolation: true },
    });
    island.setBackgroundColor('#00000000');
    island.setVisible(false);
    islandReady = new Promise((r) => island.webContents.once('did-finish-load', r));
    island.webContents.on('did-finish-load', () => { pushIslandConfig(); schoolKey = ''; pushSchool(); });
    island.webContents.loadFile(page('island/island.html'));
  }
  return islandReady;
}
// What the island needs to know about settings: the buddy, and when the next stretch break is.
let breakAt = 0;        // when the next "time to stretch" note is due (focused time only)
let lastFocusTick = Date.now();
function pushIslandConfig() {
  if (!island) return;
  island.webContents.send('config', {
    buddy: settings.islandBuddy, breakAt: settings.breakEvery ? breakAt : 0,
    shape: settings.buddyShape, eyes: settings.buddyEyes, color: settings.buddyColor, glow: settings.buddyGlow,
  });
}
// Count only the minutes Drift is in front; a break note when they add up.
const BREAK_LINES = [
  ['Stretch break! 🙆', 'Stand up, reach for the sky and wiggle your fingers.'],
  ['Eyes need a rest 👀', 'Look at something far away for 20 seconds.'],
  ['Water time 💧', 'Grab a sip of water and come right back.'],
  ['Shake it out! 🕺', 'Roll your shoulders and take three deep breaths.'],
];
setInterval(() => {
  const now = Date.now();
  const gap = now - lastFocusTick;
  lastFocusTick = now;
  if (!settings.breakEvery || !win || win.isDestroyed()) { breakAt = 0; return; }
  if (!win.isFocused()) { if (breakAt) breakAt += gap; return; } // paused while away
  if (!breakAt || gap > 5 * 60000) { breakAt = now + settings.breakEvery * 60000; pushIslandConfig(); return; }
  if (now >= breakAt) {
    const [title, description] = BREAK_LINES[Math.floor(Math.random() * BREAK_LINES.length)];
    toast({ type: 'info', title, description, duration: 10000 });
    breakAt = now + settings.breakEvery * 60000;
    pushIslandConfig();
  }
}, 30000);
// The page's pointer, for the buddy's eyes: in island coordinates, a few times a second at most.
let lastPointer = 0;
function relayPointer(view, x, y) {
  if (!island?.getVisible() || !view || !settings.islandBuddy) return;
  const now = Date.now();
  if (now - lastPointer < 30) return;
  lastPointer = now;
  const vb = view.getBounds();
  const ib = island.getBounds();
  const z = view.webContents.getZoomFactor?.() || 1;
  island.webContents.send('pointer', vb.x + x * z - ib.x, vb.y + y * z - ib.y);
}
function placeIsland() {
  if (!island || !win) return;
  const show = islandSize.w > 0 && !htmlFullscreen;
  if (show) {
    const [cw, ch] = win.getContentSize(); // content coordinates (getContentBounds is screen position on Windows)
    const r = contentRect || { x: 0, y: 0, width: cw, height: ch };
    const w = Math.min(islandSize.w, r.width);
    island.setBounds({ x: Math.round(r.x + (r.width - w) / 2), y: r.y, width: w, height: islandSize.h });
  }
  if (show && !island.getVisible()) win.contentView.addChildView(island);
  island.setVisible(show);
}
function raiseIsland() { if (island?.getVisible()) win.contentView.addChildView(island); }
const TOAST_SIZE = { w: 380, h: 200 };
async function toast(t) {
  if (!win || win.isDestroyed()) return;
  await ensureIsland();
  // Make room first: sileo measures and animates the toast as it mounts, which needs a
  // visible view of full size (the renderer keeps this size until the toasts are gone).
  if (!islandSize.w) {
    islandSize = { ...TOAST_SIZE };
    placeIsland();
    await new Promise((r) => setTimeout(r, 50));
  }
  if (t.button?.onClick) {
    const id = `${Date.now()}${Math.random()}`;
    toastActions.set(id, t.button.onClick);
    setTimeout(() => toastActions.delete(id), 60000);
    t = { ...t, button: { title: t.button.title, id } };
  }
  island.webContents.send('toast', t);
}
// "Copied" note. clip: { text } or { img: data URL }.
let lastClip = 0;
function copied(clip, extra = {}) {
  const now = Date.now();
  if (now - lastClip < 250 && !clip.img) return;
  lastClip = now;
  toast({ type: 'success', title: 'Copied', ...extra, clip });
}

// Media pill: the playing tab, or one paused in the last 30s (so it can be resumed).
let islandMediaKey = 'null';
async function islandMedia() {
  if (!win || win.isDestroyed()) return;
  if (![...tabs.values()].some((t) => t.view && (t.hadMedia || t.audible))) {
    if (islandMediaKey === 'null') return;
  }
  const list = await mediaInfo();
  const now = Date.now();
  for (const m of list) if (!m.paused) tabs.get(m.id).lastPlaying = now;
  const recent = (m) => now - (tabs.get(m.id)?.lastPlaying || 0) < 30000;
  const m = !settings.islandMedia ? null : list.find((x) => !x.paused) || list.filter(recent).sort((a, b) => tabs.get(b.id).lastPlaying - tabs.get(a.id).lastPlaying)[0] || null;
  const out = m && { id: m.id, title: m.title || m.tabTitle, artist: m.artist || m.host, art: m.art, favicon: m.favicon, paused: m.paused, time: m.time, duration: m.duration };
  const key = JSON.stringify(out);
  if (key === islandMediaKey) return;
  islandMediaKey = key;
  await ensureIsland();
  island.webContents.send('media', out);
}
setInterval(islandMedia, 1000);

// ---------------------------------------------------------------- dev pill (Ctrl+D)
// Phone / tablet emulation (the same Chrome DevTools Protocol calls DevTools' device
// mode uses) and a console docked under the page.
const DEVICES = {
  phone: {
    w: 390, h: 844, dpr: 3, label: 'iPhone 15',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  },
  tablet: {
    w: 820, h: 1180, dpr: 2, label: 'iPad Air',
    ua: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  },
};
let devPill = null;
const pillOpen = () => !!devPill && devPill.getVisible();
const PILL_W = 60;
const PILL_H = 372;

function placePill() {
  if (!devPill || !win) return;
  const { width, height } = win.getContentBounds();
  const rightEdge = settings.sidebarRight ? width - sidebarSpace() : width - settings.gap;
  devPill.setBounds({ x: rightEdge - PILL_W - 12, y: Math.round(height / 2 - PILL_H / 2), width: PILL_W, height: PILL_H });
}
function pillState() {
  const t = tabs.get(activeId);
  if (!devPill || !t) return;
  const d = t.device ? DEVICES[t.device] : null;
  devPill.webContents.send('state', {
    device: t.device || 'desktop', rotated: !!t.rotated, console: !!t.devtoolsView,
    size: d ? (t.rotated ? `${d.h}×${d.w}` : `${d.w}×${d.h}`) : '',
  });
}
// Screenshots go to the clipboard; the toast offers to save a copy to Downloads.
// Screenshots go to the clipboard (Electron 45's async, web-style ClipboardItem API),
// with a "Copied" note in the island that has a Save button.
async function deliverShot(img, title, wc) {
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([img.toPNG()], { type: 'image/png' }) })]);
  const { width, height } = img.getSize();
  const thumb = img.resize(width > height * 3 ? { height: 120 } : { width: 340, quality: 'good' }).toDataURL();
  copied({ img: thumb }, {
    title,
    description: `${width}×${height} · paste it anywhere`,
    button: {
      title: 'Save',
      onClick: () => {
        const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
        const file = path.join(app.getPath('downloads'), `Drift ${hostOf(wc.getURL()) || 'page'} ${stamp}.png`);
        fs.writeFileSync(file, img.toPNG());
        toast({ type: 'success', title: 'Saved to Downloads', description: path.basename(file), button: { title: 'Open', onClick: () => shell.openPath(file) } });
      },
    },
  });
}

async function screenshot(mode = 'visible', rect = null) {
  const t = tabs.get(activeId);
  const wc = t?.view?.webContents;
  if (!wc) return;
  try {
    let img;
    if (mode === 'full') {
      // Whole page, beyond what's on screen (DevTools protocol, like DevTools' "full size screenshot").
      const m = await cdp(wc, 'Page.getLayoutMetrics');
      const size = m?.cssContentSize || m?.contentSize;
      if (!size) throw new Error('page size unavailable');
      const shot = await cdp(wc, 'Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(Math.ceil(size.height), 16000), scale: 1 },
      });
      if (!t.device) { try { wc.debugger.detach(); } catch { /* not attached */ } }
      if (!shot?.data) throw new Error('capture failed');
      img = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'));
    } else {
      img = await wc.capturePage(rect || undefined);
    }
    if (img.isEmpty()) throw new Error('nothing captured');
    await deliverShot(img, mode === 'full' ? 'Full-page screenshot copied' : rect ? 'Area copied' : 'Screenshot copied', wc);
  } catch (e) { toast({ type: 'error', title: 'Screenshot failed', description: e.message }); }
}

// Area screenshot: a see-through layer over the page with a crosshair; drag a box
// (or click for the whole visible page), Esc to cancel.
let snip = null;
function snipOpen() { return !!snip && snip.getVisible(); }
function startSnip() {
  const t = tabs.get(activeId);
  if (!t?.view || !win) return;
  if (paletteOpen()) closePalette();
  if (!snip) {
    snip = new WebContentsView({
      webPreferences: { preload: preload('snip'), sandbox: true, contextIsolation: true },
    });
    snip.setBackgroundColor('#00000000');
    snip.webContents.loadFile(page('snip.html'));
    snip.webContents.on('blur', () => { if (snipOpen()) endSnip(); });
  }
  snip.setBounds(t.view.getBounds());
  if (typeof snip.setBorderRadius === 'function') snip.setBorderRadius(t.device ? 0 : settings.radius);
  win.contentView.addChildView(snip);
  snip.setVisible(true);
  snip.webContents.send('start');
  snip.webContents.focus();
}
function endSnip() {
  if (!snip) return;
  snip.setVisible(false);
  activeWc()?.focus();
}

function toggleDevPill() {
  if (!devPill) {
    devPill = new WebContentsView({
      webPreferences: { preload: preload('devpill'), sandbox: true, contextIsolation: true },
    });
    devPill.setBackgroundColor('#00000000');
    if (typeof devPill.setBorderRadius === 'function') devPill.setBorderRadius(PILL_W / 2);
    devPill.webContents.loadFile(page('devpill.html'));
    devPill.webContents.on('before-input-event', (e, input) => { if (handleKey(input)) e.preventDefault(); });
    devPill.webContents.once('did-finish-load', pillState);
    devPill.setVisible(false);
  }
  const show = !pillOpen();
  if (show) { win.contentView.addChildView(devPill); placePill(); raiseIsland(); }
  devPill.setVisible(show);
  pillState();
}

// The protocol session drops when a page reloads into a new process; when that happens
// forget what was applied so the next layout pass sets it up again.
async function cdp(wc, method, params) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach('1.3');
        wc.debugger.once('detach', () => {
          const t = wcToTab.get(wc.id);
          if (t?.device) { t.emuKey = null; setTimeout(layout, 50); }
        });
      }
      return await wc.debugger.sendCommand(method, params);
    } catch (e) {
      if (attempt === 1 || wc.isDestroyed()) return null;
      try { wc.debugger.detach(); } catch { /* already gone */ }
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  return null;
}
// Apply (or clear) emulation for a tab at the given on-screen scale.
async function applyDevice(t, scale) {
  const wc = t.view?.webContents;
  if (!wc) return;
  const d = t.device ? DEVICES[t.device] : null;
  const key = d ? `${t.device}|${t.rotated}|${scale.toFixed(3)}` : 'none';
  if ((t.emuKey || 'none') === key) return;
  const uaChanged = (t.emuUa || null) !== (d ? d.ua : null);
  t.emuKey = key;
  if (!d) {
    await cdp(wc, 'Emulation.clearDeviceMetricsOverride');
    await cdp(wc, 'Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp(wc, 'Emulation.setUserAgentOverride', { userAgent: wc.getUserAgent() });
    try { wc.debugger.detach(); } catch { /* not attached */ }
  } else {
    const [w, h] = t.rotated ? [d.h, d.w] : [d.w, d.h];
    await cdp(wc, 'Emulation.setDeviceMetricsOverride', {
      width: w, height: h, deviceScaleFactor: d.dpr, mobile: true, scale,
      screenOrientation: t.rotated ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
    });
    await cdp(wc, 'Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await cdp(wc, 'Emulation.setUserAgentOverride', { userAgent: d.ua, platform: 'iPhone' });
  }
  t.emuUa = d ? d.ua : null;
  // Sites pick their mobile/desktop layout from the user agent, so reload when it changes.
  if (uaChanged && isWeb(wc.getURL())) wc.reload();
}
function setDevice(device) {
  const t = tabs.get(activeId);
  if (!t?.view) return;
  if (device === 'rotate') { if (t.device) t.rotated = !t.rotated; } else { t.device = device === 'desktop' ? null : device; if (!t.device) t.rotated = false; }
  layout(); pillState(); applyDevGlow(t);
}

function closeConsole(t) {
  if (!t.devtoolsView) return;
  const v = t.devtoolsView;
  t.devtoolsView = null;
  try { t.view?.webContents.closeDevTools(); } catch { /* gone */ }
  win.contentView.removeChildView(v);
  if (!v.webContents.isDestroyed()) v.webContents.close();
  layout(); pillState();
}
function toggleConsole() {
  const t = tabs.get(activeId);
  if (!t?.view) return;
  if (t.devtoolsView) return closeConsole(t);
  // DevTools rendered into our own view, docked under the page.
  const v = new WebContentsView();
  if (typeof v.setBorderRadius === 'function') v.setBorderRadius(settings.radius);
  t.devtoolsView = v;
  win.contentView.addChildView(v);
  if (pillOpen()) win.contentView.addChildView(devPill);
  raiseIsland();
  const wc = t.view.webContents;
  wc.setDevToolsWebContents(v.webContents);
  wc.openDevTools({ mode: 'detach', activate: false });
  wc.once('devtools-opened', () => {
    // Open straight on the Console panel.
    v.webContents.executeJavaScript(`(async () => {
      for (let i = 0; i < 40; i++) {
        try { const m = await import('./ui/legacy/legacy.js'); m.InspectorView.InspectorView.instance().showPanel('console'); return; }
        catch { await new Promise((r) => setTimeout(r, 100)); }
      }
    })()`).catch(() => {});
  });
  wc.once('devtools-closed', () => { if (t.devtoolsView === v) closeConsole(t); });
  layout(); pillState();
}

// ---------------------------------------------------------------- menus + keys
function pageMenu(t, p) {
  const wc = t.view.webContents;
  const items = [];
  const sep = { type: 'separator' };
  const nextIdx = () => order.indexOf(t.id) + 1;
  if (p.misspelledWord) {
    for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    if (items.length) items.push(sep);
  }
  if (p.linkURL) {
    items.push(
      { label: 'Open Link in New Tab', click: () => createTab({ url: p.linkURL, activate: false, index: nextIdx() }) },
      { label: 'Copy Link', click: () => { const u = stripTracking(p.linkURL); clipboard.writeText(u); copied({ text: u }, { title: 'Link copied' }); } }, sep,
    );
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push(
      { label: 'Open Image in New Tab', click: () => createTab({ url: p.srcURL, activate: false, index: nextIdx() }) },
      { label: 'Copy Image', click: () => { wc.copyImageAt(p.x, p.y); copied({ text: p.srcURL }, { title: 'Image copied' }); } },
      { label: 'Save Image', click: () => wc.downloadURL(p.srcURL) }, sep,
    );
  }
  if (p.isEditable) {
    items.push(
      { label: 'Undo', click: () => wc.undo() }, { label: 'Redo', click: () => wc.redo() }, sep,
      { label: 'Cut', click: () => wc.cut() }, { label: 'Copy', click: () => wc.copy() },
      { label: 'Paste', click: () => wc.paste() }, { label: 'Select All', click: () => wc.selectAll() }, sep,
    );
    // Passwords: fill a saved login for this frame's site, or make up a strong password.
    const frame = p.frame;
    const origin = frame && passwords.originOf(frame.origin);
    const isPw = p.formControlType === 'input-password' || p.inputFieldType === 'password';
    if (origin && !passwords.unavailableReason()) {
      let creds = [];
      try { creds = passwords.forOrigin(origin); } catch { /* keyring locked */ }
      if (creds.length) items.push({ label: 'Fill Saved Login', submenu: creds.map((c) => ({ label: c.username || '(no username)', click: () => fillFrame(frame, origin, passwords.get(c.id)) })) });
      if (isPw) items.push({ label: 'Suggest Strong Password', click: () => wc.insertText(passwords.generate()) });
      if (creds.length || isPw) items.push(sep);
    }
  } else if (p.selectionText) {
    const q = p.selectionText.trim();
    items.push(
      { label: 'Copy', click: () => wc.copy() },
      { label: `Search for “${q.length > 24 ? `${q.slice(0, 24)}…` : q}”`, click: () => createTab({ url: SEARCH[settings.search].url.replace('%s', encodeURIComponent(q)), index: nextIdx() }) }, sep,
    );
  }
  items.push(
    { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
    { label: 'Reload', click: () => wc.reload() }, sep,
    { label: 'Screenshot…', accelerator: 'CmdOrCtrl+Shift+X', click: () => startSnip() },
    { label: 'Full-Page Screenshot', click: () => screenshot('full') }, sep,
    { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) },
  );
  const extItems = extensions ? extensions.getContextMenuItems(wc, p) : [];
  if (extItems.length) items.push(sep, ...extItems);
  Menu.buildFromTemplate(items).popup({ window: win });
}

function tabMenu(id) {
  const t = tabs.get(id);
  if (!t) return;
  const items = [
    { label: t.pinned ? 'Remove from Essentials' : 'Add to Essentials', accelerator: 'CmdOrCtrl+Shift+D', registerAccelerator: false, click: () => togglePin(id) },
    { label: t.muted ? 'Unmute Tab' : 'Mute Tab', click: () => { t.muted = !t.muted; t.view?.webContents.setAudioMuted(t.muted); push(); } },
    { label: 'Duplicate Tab', click: () => createTab({ url: t.url, wsId: t.wsId ?? activeWs, index: order.indexOf(id) + 1 }) },
    { label: 'Reload Tab', enabled: !!t.view, click: () => t.view?.webContents.reload() },
    { label: 'Copy Link', click: () => { clipboard.writeText(t.url); copied({ text: t.url }, { title: 'Link copied' }); } },
  ];
  if (!t.pinned && workspaces.length > 1) {
    items.push({
      label: 'Move to Workspace',
      submenu: workspaces.filter((w) => w.id !== t.wsId).map((w) => ({
        label: `${w.icon}  ${w.name}`,
        click: () => {
          t.wsId = w.id;
          if (activeId === id) { activeId = null; switchWorkspace(activeWs); }
          push(); save();
        },
      })),
    });
  }
  items.push(
    { type: 'separator' },
    { label: 'Close Tab', click: () => closeTab(id) },
    {
      label: 'Close Other Tabs',
      click: () => { for (const o of [...order]) { const x = tabs.get(o); if (o !== id && !x.pinned && x.wsId === activeWs) closeTab(o); } },
    },
  );
  popup(Menu.buildFromTemplate(items));
}

function wsMenu(wsId) {
  popup(Menu.buildFromTemplate([
    { label: 'Rename Workspace', click: () => { switchWorkspace(wsId); ui.webContents.send('ws-rename'); } },
    { type: 'separator' },
    { label: 'Delete Workspace', enabled: workspaces.length > 1, click: () => deleteWorkspace(wsId) },
  ]));
}

function togglePin(id) {
  const t = tabs.get(id);
  if (!t) return;
  t.pinned = !t.pinned;
  t.wsId = t.pinned ? null : activeWs;
  if (t.pinned) { t.pinUrl = t.url; t.pinTitle = t.title; } else { delete t.pinUrl; delete t.pinTitle; }
  toast({ type: 'info', title: t.pinned ? 'Added to Essentials' : 'Removed from Essentials', description: 'Ctrl+Shift+D', duration: 2200 });
  push(); save();
}

function activeWc() { return tabs.get(activeId)?.view?.webContents; }

function cycle(dir) {
  const ids = visibleIds();
  if (!ids.length) return;
  const i = ids.indexOf(activeId);
  activate(ids[(i + dir + ids.length) % ids.length]);
}

function toggleSidebar() { settings.sidebar = !settings.sidebar; overlay = false; push(); save(); animateLayout(); }

function setSetting(key, value) {
  if (!SCHEMA[key] || !SCHEMA[key](value)) return false;
  const prev = settings[key];
  settings[key] = value;
  applyTheme(); layout(); push(); save();
  if (key === 'devRing') for (const t of tabs.values()) applyDevGlow(t);
  if (key === 'islandMedia') islandMedia();
  if (key === 'islandBuddy' || key === 'breakEvery' || key.startsWith('buddy')) { if (key === 'breakEvery') breakAt = 0; ensureIsland().then(pushIslandConfig); }
  if (key === 'schoolIsland' || key === 'school') { schoolKey = ''; pushSchool(); }
  // Privacy changes take effect on the current page right away.
  if (['blockAds', 'blockCookies', 'stripParams', 'gpc'].includes(key) && prev !== value) {
    const wc = activeWc();
    if (wc && isWeb(wc.getURL())) wc.reload();
  }
  return true;
}

function setOverlay(on) {
  on = !!on && !settings.sidebar && settings.hoverExpand;
  if (on === overlay || (!on && menuOpen)) return;
  overlay = on;
  // The page shifts over to make room (no covering), with a little spring.
  push();
  animateLayout();
}

function openSettings() {
  const existing = order.find((id) => tabs.get(id).url.startsWith('drift://settings'));
  if (existing != null) activate(existing);
  else createTab({ url: 'drift://settings/', index: nextIndex() });
}

// Popup menus would otherwise collapse the hover sidebar the moment they open.
function popup(menu) {
  menuOpen = true;
  menu.popup({ window: win, callback: () => { menuOpen = false; ui.webContents.send('menu-closed'); } });
}
function applyTheme() {
  nativeTheme.themeSource = settings.darkMode ? 'dark' : 'light';
  if (win && !win.isDestroyed()) win.setBackgroundColor(settings.bg);
  if (ui) ui.setBackgroundColor(settings.bg);
}

function zoom(delta) {
  const wc = activeWc();
  if (!wc) return;
  wc.setZoomLevel(delta === 0 ? 0 : wc.getZoomLevel() + delta);
}

function nextIndex() {
  const a = tabs.get(activeId);
  return a && !a.pinned && a.wsId === activeWs ? order.indexOf(activeId) + 1 : undefined;
}

// Ctrl+T and the + button: the search popup or a plain new tab page, as the user picked.
function openNew() {
  if (settings.newTabOpens === 'page') return newTab();
  if (paletteOpen()) closePalette(); else openPalette();
}
function newTab() {
  createTab({ index: settings.newTabPosition === 'next' ? nextIndex() : undefined });
  setTimeout(() => ui.webContents.send('focus-url'), 30);
  ui.webContents.focus();
}

function handleKey(input) {
  if (input.type !== 'keyDown') return false;
  const c = input.control || input.meta;
  const s = input.shift;
  const a = input.alt;
  const k = input.key.toLowerCase();
  const wc = activeWc();
  if (c && !s && k === 't') { openNew(); return true; }
  if (c && s && k === 't') { const r = closedTabs.pop(); if (r) createTab({ url: r.url, wsId: r.wsId, pinned: r.pinned }); return true; }
  if (c && k === 'w') { closeTab(activeId); return true; }
  if ((c && k === 'l') || (a && k === 'd') || k === 'f6') { ui.webContents.focus(); ui.webContents.send('focus-url'); return true; }
  if ((c && k === 'r') || k === 'f5') { if (s) wc?.reloadIgnoringCache(); else wc?.reload(); return true; }
  if (c && k === 'tab') { cycle(s ? -1 : 1); return true; }
  if (c && !s && k === 'b') { toggleSidebar(); return true; }
  if (c && s && k === 's') { toggleShields(); return true; }
  if (a && k === 'arrowleft') { wc?.navigationHistory.goBack(); return true; }
  if (a && k === 'arrowright') { wc?.navigationHistory.goForward(); return true; }
  if (c && /^[1-9]$/.test(k)) { const ids = visibleIds(); const id = k === '9' ? ids[ids.length - 1] : ids[Number(k) - 1]; if (id != null) activate(id); return true; }
  if (k === 'f12' || (c && s && (k === 'i' || k === 'j'))) { toggleConsole(); return true; }
  if (c && (k === '=' || k === '+')) { zoom(0.5); return true; }
  if (c && k === '-') { zoom(-0.5); return true; }
  if (c && k === '0') { zoom(0); return true; }
  if (c && k === 'f') { ui.webContents.focus(); ui.webContents.send('find-open'); return true; }
  if (c && s && k === 'd') { togglePin(activeId); return true; }
  if (c && !s && k === 'd') { toggleDevPill(); return true; }
  if (c && s && k === 'x') { startSnip(); return true; }
  if (c && k === 'q') { app.quit(); return true; }
  if (c && k === ',') { openSettings(); return true; }
  if (k === 'escape' && wc?.isLoading()) { wc.stop(); return false; }
  return false;
}

function toggleShields() {
  const t = tabs.get(activeId);
  const host = t && isWeb(t.url) ? hostOf(t.url) : '';
  if (!host) return;
  if (shieldsOff.has(host)) shieldsOff.delete(host); else shieldsOff.add(host);
  const up = !shieldsOff.has(host);
  toast({ type: up ? 'success' : 'warning', title: up ? 'Shields up' : 'Shields down', description: up ? `Blocking ads & trackers on ${host}` : `Ads & trackers allowed on ${host}` });
  push(); save();
  t.view?.webContents.reload();
}

// ---------------------------------------------------------------- IPC from the sidebar UI
function setupIpc() {
  const on = (name, fn) => ipcMain.on(`ui:${name}`, (e, ...args) => {
    if (ui && e.sender === ui.webContents) fn(...args);
  });
  on('ready', () => push());
  on('navigate', (text) => {
    const url = toUrl(text);
    const wc = activeWc();
    if (url && wc) { wc.loadURL(url).catch(() => {}); wc.focus(); }
  });
  on('newTab', () => openNew());
  on('activate', (id) => activate(id));
  on('close', (id) => closeTab(id));
  on('back', () => activeWc()?.navigationHistory.goBack());
  on('forward', () => activeWc()?.navigationHistory.goForward());
  on('reload', () => { const wc = activeWc(); if (wc?.isLoading()) wc.stop(); else wc?.reload(); });
  on('focusPage', () => activeWc()?.focus());
  on('toggleSidebar', toggleSidebar);
  on('setTheme', (t) => { for (const [k, v] of Object.entries(t || {})) setSetting(k, v); });
  on('set', (k, v) => setSetting(k, v));
  on('hover', (v) => setOverlay(v));
  on('openSettings', openSettings);
  on('history', (q) => ui.webContents.send('history', queryHistory(q)));
  on('historyOpen', (url) => { if (isWeb(url)) createTab({ url, index: nextIndex() }); });
  on('historyRemove', (url) => { history = history.filter((h) => h.url !== url); saveHistory(); ui.webContents.send('history-changed'); });
  on('historyClear', () => { history = []; saveHistory(); ui.webContents.send('history-changed'); toast({ type: 'success', title: 'History cleared' }); });
  on('media', async (a) => ui.webContents.send('media', await mediaInfo(a || 'info')));
  on('mediaMute', (id) => { const t = tabs.get(id); if (t?.view) { t.muted = !t.muted; t.view.webContents.setAudioMuted(t.muted); push(); } });
  on('openWebStore', () => createTab({ url: 'https://chromewebstore.google.com/category/extensions', index: nextIndex() }));
  on('restart', () => { writeState(); app.relaunch(); app.exit(0); });
  on('tabMenu', tabMenu);
  on('wsMenu', wsMenu);
  on('switchWs', switchWorkspace);
  on('addWs', () => addWorkspace(true));
  on('updateWs', (u) => {
    const w = workspaces.find((x) => x.id === u.id);
    if (!w) return;
    if (typeof u.name === 'string' && u.name.trim()) w.name = u.name.trim().slice(0, 40);
    if (typeof u.icon === 'string' && u.icon.trim()) w.icon = u.icon.trim().slice(0, 16);
    if (isColor(u.color)) w.color = u.color;
    push(); save();
  });
  on('toggleShields', toggleShields);
  on('setSearch', (k) => setSetting('search', k));
  on('updateLists', () => loadEngine(true));
  on('find', (text, opts) => { const wc = activeWc(); if (wc && text) wc.findInPage(text, opts); else wc?.stopFindInPage('clearSelection'); });
  on('stopFind', () => activeWc()?.stopFindInPage('clearSelection'));
  on('reorder', ({ id, targetId, after, pinned }) => {
    const t = tabs.get(id);
    if (!t) return;
    if (!!pinned !== t.pinned) {
      if (pinned) { t.pinUrl = t.url; t.pinTitle = t.title; } else { delete t.pinUrl; delete t.pinTitle; }
    }
    t.pinned = !!pinned;
    t.wsId = t.pinned ? null : activeWs;
    order = order.filter((i) => i !== id);
    let idx = targetId != null ? order.indexOf(targetId) : -1;
    if (idx === -1) order.push(id); else order.splice(after ? idx + 1 : idx, 0, id);
    push(); save();
  });
  on('win', (action) => {
    if (action === 'close') win.close();
    else if (action === 'min') win.minimize();
    else if (action === 'max') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
  });
  on('openDownload', (id) => { const d = downloads.find((x) => x.id === id); if (d) shell.openPath(d.path); });
  on('showDownload', (id) => { const d = downloads.find((x) => x.id === id); if (d) shell.showItemInFolder(d.path); });
  on('clearDownloads', () => { for (let i = downloads.length - 1; i >= 0; i--) if (downloads[i].state !== 'progressing') downloads.splice(i, 1); push(); });

  const fromIsland = (e) => island && e.sender === island.webContents;
  ipcMain.on('island:action', (e, id) => {
    if (!fromIsland(e)) return;
    toastActions.get(id)?.();
    toastActions.delete(id);
  });
  ipcMain.on('island:size', (e, w, h) => {
    if (!fromIsland(e)) return;
    islandSize = { w: Math.max(0, Math.min(600, +w || 0)), h: Math.max(0, Math.min(400, +h || 0)) };
    placeIsland();
  });
  ipcMain.on('island:hideMedia', (e) => {
    if (!fromIsland(e)) return;
    setSetting('islandMedia', false);
    toast({ type: 'info', title: 'Media pill hidden', description: 'Turn it back on in Settings', button: { title: 'Undo', onClick: () => setSetting('islandMedia', true) } });
  });
  ipcMain.on('island:screenshot', (e) => { if (fromIsland(e)) startSnip(); });
  ipcMain.on('island:hideBuddy', (e) => {
    if (!fromIsland(e)) return;
    setSetting('islandBuddy', false);
    toast({ type: 'info', title: 'Buddy hidden', description: 'Bring it back in Settings › Look & Feel', button: { title: 'Undo', onClick: () => setSetting('islandBuddy', true) } });
  });
  // the pointer over a tab or the browser chrome, for the buddy's eyes
  ipcMain.on('drift:pointer', (e, x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (ui && e.sender === ui.webContents) return relayPointer(ui, x, y);
    const t = tabOf(e.sender);
    if (t && e.senderFrame === e.sender.mainFrame) relayPointer(t.view, x, y);
  });
  ipcMain.on('snip:done', async (e, r) => {
    if (!snip || e.sender !== snip.webContents) return;
    endSnip();
    const ok = r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width >= 4 && r.height >= 4;
    await new Promise((res) => setTimeout(res, 60)); // let the layer go before capturing
    screenshot('visible', ok ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null);
  });
  ipcMain.on('snip:cancel', (e) => { if (snip && e.sender === snip.webContents) endSnip(); });
  ipcMain.on('island:media', async (e, id, action) => {
    if (!fromIsland(e) || !tabs.has(id)) return;
    if (action === 'open') { activate(id); return; }
    if (!['toggle', 'back', 'forward', 'next', 'prev'].includes(action)) return;
    await mediaInfo({ id, do: action });
    setTimeout(islandMedia, 150);
  });
  // Text copied in a page (selection or text field).
  ipcMain.on('drift:copied', (e, text) => {
    if (![...tabs.values()].some((t) => t.view?.webContents === e.sender)) return;
    if (typeof text === 'string' && text.trim()) copied({ text: text.slice(0, 300) });
  });

  // From the dev pill only.
  ipcMain.on('devpill:do', (e, action) => {
    if (!devPill || e.sender !== devPill.webContents) return;
    if (['desktop', 'phone', 'tablet', 'rotate'].includes(action)) setDevice(action);
    else if (action === 'console') toggleConsole();
    else if (action === 'reload') { activeWc()?.reloadIgnoringCache(); toast({ type: 'info', title: 'Hard reload', description: 'Reloaded without cache' }); }
    else if (action === 'screenshot') startSnip();
    else if (action === 'close') toggleDevPill();
  });

  // From the Ctrl+T overlay only.
  const fromPalette = (e) => palette && e.sender === palette.webContents;
  ipcMain.handle('palette:query', async (e, q) => (fromPalette(e) ? paletteQuery(q || '') : []));
  ipcMain.handle('palette:suggest', async (e, q) => (fromPalette(e) ? fetchSuggestions(q || '') : []));
  ipcMain.on('palette:close', (e) => { if (fromPalette(e)) closePalette(); });
  ipcMain.on('palette:go', (e, r) => {
    if (!fromPalette(e) || !r) return;
    closePalette();
    if (r.type === 'tab') return activate(r.value);
    if (r.type === 'newtab') return newTab();
    const url = r.type === 'search' ? SEARCH[settings.search].url.replace('%s', encodeURIComponent(r.value)) : toUrl(r.value);
    if (url) createTab({ url, index: settings.newTabPosition === 'next' ? nextIndex() : undefined });
  });

  // From drift://settings only.
  const fromSettings = (e) => e.sender.getURL().startsWith('drift://settings');
  const settingsInfo = () => ({
    settings, workspaces, activeWs, forceDarkActive,
    searchEngines: Object.fromEntries(Object.entries(SEARCH).map(([k, v]) => [k, v.name])),
    shieldsOff: [...shieldsOff], engineReady: !!engine,
    version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome,
    whatsNew: whatsNew(),
  });
  ipcMain.handle('settings:get', (e) => (fromSettings(e) ? settingsInfo() : null));
  ipcMain.handle('settings:update', (e) => (fromSettings(e) ? updater.state : null));
  ipcMain.handle('settings:updateCheck', (e) => { if (fromSettings(e)) updater.check(); return fromSettings(e) ? updater.state : null; });
  ipcMain.handle('settings:updateInstall', (e) => (fromSettings(e) ? updater.install() : false));
  ipcMain.handle('settings:set', (e, k, v) => (fromSettings(e) ? setSetting(k, v) : false));
  ipcMain.handle('settings:ws', (e, a) => {
    if (!fromSettings(e) || !a) return null;
    const w = workspaces.find((x) => x.id === a.id);
    if (a.action === 'add') addWorkspace(false);
    else if (a.action === 'delete' && w) deleteWorkspace(w.id);
    else if (a.action === 'update' && w) {
      if (typeof a.name === 'string' && a.name.trim()) w.name = a.name.trim().slice(0, 40);
      if (typeof a.icon === 'string' && a.icon.trim()) w.icon = a.icon.trim().slice(0, 16);
      if (isColor(a.color)) w.color = a.color;
      push(); save();
    }
    return settingsInfo();
  });
  ipcMain.handle('settings:unshield', (e, host) => { if (fromSettings(e)) { shieldsOff.delete(host); push(); save(); } return fromSettings(e) ? settingsInfo() : null; });
  ipcMain.handle('settings:extensions', (e) => (fromSettings(e)
    ? session.defaultSession.extensions.getAllExtensions().map((x) => ({ id: x.id, name: x.name, version: x.version, description: x.manifest.description || '' }))
    : null));
  ipcMain.handle('settings:removeExtension', async (e, id) => {
    if (!fromSettings(e)) return false;
    const name = session.defaultSession.extensions.getExtension(id)?.name || 'Extension';
    try { await uninstallExtension(id, { session: session.defaultSession }); } catch { session.defaultSession.extensions.removeExtension(id); }
    toast({ type: 'info', title: 'Extension removed', description: name });
    return true;
  });
  ipcMain.on('settings:openWebStore', (e) => { if (fromSettings(e)) createTab({ url: 'https://chromewebstore.google.com/category/extensions' }); });
  ipcMain.handle('settings:clearHistory', (e) => { if (!fromSettings(e)) return false; history = []; saveHistory(); toast({ type: 'success', title: 'History cleared' }); return true; });
  ipcMain.on('settings:toast', (e, t) => { if (fromSettings(e) && t && typeof t.title === 'string') toast({ type: ['success', 'info', 'warning', 'error'].includes(t.type) ? t.type : 'success', title: t.title.slice(0, 120), description: typeof t.description === 'string' && t.description ? t.description.slice(0, 200) : undefined }); });
  ipcMain.handle('settings:clearData', async (e) => {
    if (!fromSettings(e)) return false;
    await session.defaultSession.clearCache();
    await session.defaultSession.clearStorageData();
    toast({ type: 'success', title: 'Browsing data cleared' });
    return true;
  });
  ipcMain.handle('settings:updateLists', async (e) => { if (fromSettings(e)) await loadEngine(true); return fromSettings(e) ? settingsInfo() : null; });
  ipcMain.on('settings:restart', (e) => { if (fromSettings(e)) { writeState(); app.relaunch(); app.exit(0); } });

  // From the built-in new tab page only.
  const fromNewtab = (e) => e.sender.getURL().startsWith('drift://');
  ipcMain.on('newtab:navigate', (e, text) => { if (fromNewtab(e)) { const url = toUrl(text); if (url) e.sender.loadURL(url); } });
  ipcMain.handle('newtab:info', (e) => (fromNewtab(e)
    ? { totalBlocked: settings.totalBlocked, search: SEARCH[settings.search].name, ws: workspaces.find((w) => w.id === activeWs), bg: settings.bg, school: schoolState() }
    : null));
  ipcMain.handle('newtab:school', (e) => (fromNewtab(e) ? schoolState() : null));

  // School schedule (settings page).
  ipcMain.handle('settings:school', (e) => (fromSettings(e) ? schoolInfo() : null));
  ipcMain.handle('settings:schoolEdit', (e, a) => (fromSettings(e) && a && typeof a === 'object' && schoolEdit(a) ? schoolInfo() : null));
  ipcMain.handle('settings:schoolResync', (e) => {
    if (!fromSettings(e)) return null;
    fs.rmSync(SCHOOL_FILE, { force: true });
    schoolCache.key = '';
    seedSchool();
    pushSchool();
    return schoolInfo();
  });

  // Import from other browsers.
  ipcMain.handle('settings:browsers', (e) => (fromSettings(e) ? importer.detect().map(({ id, browser, profile }) => ({ id, browser, profile })) : null));
  ipcMain.handle('settings:import', (e, id, what) => {
    if (!fromSettings(e) || typeof id !== 'string' || !what) return null;
    try {
      const r = importFrom(id, { history: !!what.history, bookmarks: !!what.bookmarks });
      return { ok: true, ...r };
    } catch (err) { dlog('[import] failed', err.message); return { ok: false, error: err.message }; }
  });

  // Passwords: the list never includes passwords; reveal/copy are per entry, settings page only.
  const pwList = () => { const why = passwords.unavailableReason(); if (why) return { available: false, reason: why, list: [] }; try { return { available: true, list: passwords.list() }; } catch (err) { return { available: false, reason: err.message, list: [] }; } };
  ipcMain.handle('settings:passwords', (e) => (fromSettings(e) ? pwList() : null));
  ipcMain.handle('settings:passwordReveal', (e, id) => (fromSettings(e) ? passwords.get(id)?.password ?? null : null));
  ipcMain.handle('settings:passwordCopy', (e, id) => { const c = fromSettings(e) && passwords.get(id); if (c) copySecret(c.password, 'Password copied'); return !!c; });
  ipcMain.handle('settings:passwordDelete', (e, id) => { if (fromSettings(e)) passwords.remove(id); return fromSettings(e) ? pwList() : null; });
  ipcMain.handle('settings:passwordsImport', async (e) => {
    if (!fromSettings(e)) return null;
    const r = await dialog.showOpenDialog(win, { title: 'Import passwords (CSV)', filters: [{ name: 'CSV', extensions: ['csv'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return { ...pwList(), result: null };
    try { return { ...pwList(), result: passwords.importCsv(fs.readFileSync(r.filePaths[0], 'utf8')), ...pwList() }; } catch (err) { return { ...pwList(), error: err.message }; }
  });
  ipcMain.handle('settings:passwordsExport', async (e) => {
    if (!fromSettings(e)) return null;
    const r = await dialog.showSaveDialog(win, { title: 'Export passwords', defaultPath: path.join(app.getPath('downloads'), 'Drift passwords.csv'), filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, passwords.exportCsv(), { mode: 0o600 });
    toast({ type: 'warning', title: 'Passwords exported', description: 'The file isn\'t encrypted: delete it when you\'re done', lock: true });
    return true;
  });

  // From web pages (any frame): a login field was focused, or a login form was sent.
  // The origin always comes from the frame the message came from, never from the page.
  ipcMain.on('pw:focus', (e) => { if (e.senderFrame && tabOf(e.sender)) offerFill(e.senderFrame); });
  ipcMain.on('pw:submitted', (e, username, password) => {
    if (!e.senderFrame || !tabOf(e.sender) || typeof password !== 'string' || password.length > 1000) return;
    offerSave(e.senderFrame, typeof username === 'string' ? username.slice(0, 200) : '', password);
  });
}

// ---------------------------------------------------------------- startup
function createWindow() {
  win = new BaseWindow({
    width: 1440, height: 920, minWidth: 640, minHeight: 420,
    frame: false, backgroundColor: '#141318', title: 'Drift', icon: path.join(SRC, 'assets', 'icon.png'),
  });
  ui = new WebContentsView({
    // Not sandboxed: the preload loads the extension toolbar element. The UI only loads Drift's own files.
    webPreferences: { preload: preload('ui'), sandbox: false, contextIsolation: true },
  });
  ui.setBackgroundColor('#141318');
  win.contentView.addChildView(ui);
  ui.webContents.loadFile(page('index.html'));
  ui.webContents.on('did-fail-load', (_e, code, desc, url) => dlog('[ui] load failed', { code, desc, url }));
  ui.webContents.on('preload-error', (_e, file, err) => dlog('[ui] preload error', file, err));
  ui.webContents.on('console-message', (e) => { if (e.level === 'error') dlog('[ui] console', e.message, `${e.sourceId}:${e.lineNumber}`); });
  ui.webContents.on('render-process-gone', (_e, d) => {
    dlog('[ui] renderer gone', d);
    if (d.reason !== 'clean-exit' && win && !win.isDestroyed()) ui.webContents.reload();
  });
  ui.webContents.once('did-finish-load', async () => {
    dlog('[ui] loaded', { gpu: app.getGPUFeatureStatus(), bounds: ui.getBounds(), window: win.getContentSize() });
  });
  ui.webContents.on('before-input-event', (e, input) => { if (handleKey(input)) e.preventDefault(); });
  win.on('resize', () => { layout(); if (paletteOpen()) { const { width, height } = win.getContentBounds(); palette.setBounds({ x: 0, y: 0, width, height }); } });
  win.on('blur', () => setOverlay(false));
  win.on('maximize', layout);
  win.on('unmaximize', layout);
  win.on('leave-full-screen', () => { htmlFullscreen = false; layout(); });
  win.on('close', () => { writeState(); quitting = true; stateWritten = true; });
  win.on('closed', () => { win = null; app.quit(); });

  restoreState();
  const urlArg = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => /^(https?:|file:|drift:)/.test(a));
  if (urlArg) createTab({ url: urlArg });
  layout();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_, argv) => {
    if (!win) return;
    const url = argv.find((a) => /^(https?:|file:|drift:)/.test(a));
    if (url) createTab({ url });
    win.focus();
  });

  app.whenReady().then(async () => {
    const ses = session.defaultSession;
    // Look like plain Chrome: hide the "Electron" and app tokens that sites fingerprint.
    const ua = ses.getUserAgent().replace(/ (Electron|Drift|drift-browser)\/\S+/g, '');
    app.userAgentFallback = ua;
    chromeUA = ua;
    ses.setUserAgent(ua);

    protocol.handle('drift', (req) => {
      const { hostname } = new URL(req.url);
      if (hostname === 'newtab') return net.fetch(pathToFileURL(page('newtab.html')).toString());
      if (hostname === 'settings') return net.fetch(pathToFileURL(page('settings.html')).toString());
      return new Response('Not found', { status: 404 });
    });

    Menu.setApplicationMenu(null);
    setupPrivacy(ses);
    setupIpc();
    extensions = new ElectronChromeExtensions({
      session: ses,
      createTab: async (details) => {
        const t = createTab({ url: details.url || NEWTAB, activate: details.active !== false, index: nextIndex() });
        ensureView(t);
        return [t.view.webContents, win];
      },
      selectTab: (wc) => { const t = wcToTab.get(wc.id); if (t) activate(t.id); },
      removeTab: (wc) => { if (quitting || wc.isDestroyed()) return; const t = wcToTab.get(wc.id); if (t) closeTab(t.id); },
      createWindow: async (details) => {
        const url = Array.isArray(details.url) ? details.url[0] : details.url;
        createTab({ url: url || NEWTAB });
        return win;
      },
    });
    ElectronChromeExtensions.handleCRXProtocol(ses);
    try { await installChromeWebStore({ session: ses }); } catch (e) { console.error('[drift] extensions:', e.message); }
    ses.on('extension-loaded', (_, ext) => toast({ type: 'success', title: 'Extension added', description: ext.name }));
    createWindow();
    loadEngine();
    // Just updated: say so once, with what's new.
    const ver = app.getVersion();
    if (settings.lastVersion && settings.lastVersion !== ver) {
      const news = whatsNew(ver);
      setTimeout(() => toast({ type: 'success', title: `Drift updated to ${ver} 🎉`, description: news[0] || 'See what\'s new in Settings.', duration: 12000, button: { title: 'What\'s new', onClick: () => createTab({ url: 'drift://settings/#about' }) } }), 3500);
    }
    if (settings.lastVersion !== ver) { settings.lastVersion = ver; save(); }
    // Updates: tell the user once a new version is downloaded and ready.
    let announced = null;
    updater.init((st) => {
      if (st.status !== 'ready' || announced === st.version) return;
      announced = st.version;
      toast({ type: 'success', title: `Drift ${st.version} is ready ✨`, description: 'It installs the next time you close Drift, or restart now.', duration: 15000, button: { title: 'Restart', onClick: () => updater.install() } });
    });
    if (settings.islandBuddy) setTimeout(() => ensureIsland(), 300); // the buddy is always there
  });

  app.on('before-quit', writeState);
  app.on('window-all-closed', () => app.quit());
}
