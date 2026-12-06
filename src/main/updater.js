'use strict';
// Updates from GitHub Releases (electron-updater). Drift checks a little after it starts and
// every few hours, downloads a new version in the background, and installs it the next time
// it's closed (or right away from the "Restart" button). Works for the Windows installer
// (NSIS) and the Linux AppImage; other builds (portable, unpacked dir, `npm start`) are
// told they can't update themselves.
const { app } = require('electron');

let updater = null;
let state = { status: 'idle', version: null, progress: 0, error: null, checked: 0 };
let notify = () => {};
let timer = null;

// Whether this copy of Drift can replace itself.
function supported() {
  if (process.env.DRIFT_UPDATE_URL) return true; // local test server
  if (!app.isPackaged) return false;
  if (process.platform === 'win32') return !process.env.PORTABLE_EXECUTABLE_DIR;
  if (process.platform === 'linux') return !!process.env.APPIMAGE;
  return false;
}

function set(patch) {
  state = { ...state, ...patch };
  notify(state);
}

function init(onChange) {
  notify = onChange || notify;
  if (!supported()) { set({ status: 'unsupported' }); return; }
  ({ autoUpdater: updater } = require('electron-updater'));
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.allowDowngrade = false;
  updater.logger = null;
  if (process.env.DRIFT_UPDATE_URL) {
    updater.forceDevUpdateConfig = true;
    updater.setFeedURL({ provider: 'generic', url: process.env.DRIFT_UPDATE_URL });
  }
  updater.on('checking-for-update', () => set({ status: 'checking', error: null }));
  updater.on('update-not-available', () => set({ status: 'latest', checked: Date.now() }));
  updater.on('update-available', (i) => set({ status: 'downloading', version: i.version, progress: 0, checked: Date.now() }));
  updater.on('download-progress', (p) => set({ status: 'downloading', progress: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version, progress: 100 }));
  updater.on('error', (e) => set({ status: 'error', error: String(e?.message || e).split('\n')[0].slice(0, 200) }));
  setTimeout(check, 15000);
  timer = setInterval(check, 4 * 3600 * 1000);
}

function check() {
  if (!updater || ['checking', 'downloading', 'ready'].includes(state.status)) return;
  updater.checkForUpdates().catch(() => { /* reported through 'error' */ });
}

// Close Drift, install the downloaded version and open it again.
function install() {
  if (!updater || state.status !== 'ready') return false;
  if (timer) clearInterval(timer);
  setImmediate(() => updater.quitAndInstall(true, true));
  return true;
}

module.exports = { init, check, install, supported, get state() { return state; } };
