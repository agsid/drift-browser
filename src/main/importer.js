'use strict';
// Import history and bookmarks from other browsers installed on this computer.
// Chromium browsers keep bookmarks as JSON and history in SQLite; Firefox-based browsers
// (Firefox, Zen, Floorp, LibreWolf) keep both in places.sqlite. The databases are locked
// while the browser runs, so they're copied to a temp file first. Passwords aren't read
// from other browsers' files (they're encrypted per-browser): import them from a CSV export.
const fs = require('fs');
const os = require('os');
const path = require('path');
const url = require('url');

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const ROAMING = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');

const CHROMIUM = process.platform === 'win32' ? [
  ['Brave', path.join(LOCAL, 'BraveSoftware', 'Brave-Browser', 'User Data')],
  ['Chrome', path.join(LOCAL, 'Google', 'Chrome', 'User Data')],
  ['Edge', path.join(LOCAL, 'Microsoft', 'Edge', 'User Data')],
  ['Vivaldi', path.join(LOCAL, 'Vivaldi', 'User Data')],
  ['Opera', path.join(ROAMING, 'Opera Software', 'Opera Stable')],
  ['Chromium', path.join(LOCAL, 'Chromium', 'User Data')],
] : process.platform === 'darwin' ? [
  ['Brave', path.join(HOME, 'Library/Application Support/BraveSoftware/Brave-Browser')],
  ['Chrome', path.join(HOME, 'Library/Application Support/Google/Chrome')],
  ['Edge', path.join(HOME, 'Library/Application Support/Microsoft Edge')],
  ['Arc', path.join(HOME, 'Library/Application Support/Arc/User Data')],
  ['Vivaldi', path.join(HOME, 'Library/Application Support/Vivaldi')],
] : [
  ['Brave', path.join(HOME, '.config/BraveSoftware/Brave-Browser')],
  ['Brave', path.join(HOME, '.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser')],
  ['Chrome', path.join(HOME, '.config/google-chrome')],
  ['Chrome', path.join(HOME, '.var/app/com.google.Chrome/config/google-chrome')],
  ['Chromium', path.join(HOME, '.config/chromium')],
  ['Chromium', path.join(HOME, '.var/app/org.chromium.Chromium/config/chromium')],
  ['Edge', path.join(HOME, '.config/microsoft-edge')],
  ['Vivaldi', path.join(HOME, '.config/vivaldi')],
  ['Opera', path.join(HOME, '.config/opera')],
];

const FIREFOX = process.platform === 'win32' ? [
  ['Firefox', path.join(ROAMING, 'Mozilla', 'Firefox')],
  ['Zen', path.join(ROAMING, 'zen')],
  ['Floorp', path.join(ROAMING, 'Floorp')],
  ['LibreWolf', path.join(ROAMING, 'librewolf')],
] : process.platform === 'darwin' ? [
  ['Firefox', path.join(HOME, 'Library/Application Support/Firefox')],
  ['Zen', path.join(HOME, 'Library/Application Support/zen')],
] : [
  ['Firefox', path.join(HOME, '.mozilla/firefox')],
  ['Firefox', path.join(HOME, '.var/app/org.mozilla.firefox/.mozilla/firefox')],
  ['Zen', path.join(HOME, '.zen')],
  ['Zen', path.join(HOME, '.var/app/app.zen_browser.zen/.zen')],
  ['Floorp', path.join(HOME, '.floorp')],
  ['LibreWolf', path.join(HOME, '.librewolf')],
];

const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };

function chromiumProfiles(name, root) {
  const out = [];
  let names = {};
  try { names = JSON.parse(fs.readFileSync(path.join(root, 'Local State'), 'utf8')).profile?.info_cache || {}; } catch { /* no Local State */ }
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch { return out; }
  for (const d of dirs) {
    if (!(d === 'Default' || /^Profile \d+$/.test(d) || root.includes('Opera'))) continue;
    const dir = root.includes('Opera') && d !== 'Default' ? root : path.join(root, d);
    if (!exists(path.join(dir, 'History')) && !exists(path.join(dir, 'Bookmarks'))) continue;
    out.push({ id: `chromium:${dir}`, kind: 'chromium', browser: name, profile: names[d]?.name || d, dir });
    if (root.includes('Opera')) break;
  }
  return out;
}

function firefoxProfiles(name, root) {
  const out = [];
  const seen = new Set();
  const add = (dir, label) => {
    if (seen.has(dir) || !exists(path.join(dir, 'places.sqlite'))) return;
    seen.add(dir);
    out.push({ id: `firefox:${dir}`, kind: 'firefox', browser: name, profile: label, dir });
  };
  try {
    const ini = fs.readFileSync(path.join(root, 'profiles.ini'), 'utf8');
    for (const block of ini.split(/\n(?=\[)/)) {
      const get = (k) => (block.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1]?.trim();
      const p = get('Path');
      if (!p) continue;
      add(get('IsRelative') === '0' ? p : path.join(root, p), get('Name') || p);
    }
  } catch { /* no profiles.ini */ }
  for (const base of [root, path.join(root, 'Profiles')]) {
    try { for (const d of fs.readdirSync(base)) add(path.join(base, d), d); } catch { /* none */ }
  }
  return out;
}

// Every browser profile on this computer that has something to import.
function detect() {
  const out = [];
  for (const [n, r] of CHROMIUM) if (exists(r)) out.push(...chromiumProfiles(n, r));
  for (const [n, r] of FIREFOX) if (exists(r)) out.push(...firefoxProfiles(n, r));
  return out;
}

// Open a (possibly locked) SQLite database read-only. The browser may be running and
// holding it: first try a copy (with its journal files); if the copy is refused (Windows
// locks the files of a running Chromium browser), open it in place in SQLite's "immutable"
// mode, which reads without taking any locks.
function withDb(file, fn) {
  const { DatabaseSync } = require('node:sqlite');
  const tmp = path.join(os.tmpdir(), `drift-import-${process.pid}-${Date.now()}.sqlite`);
  const extras = ['-wal', '-shm', '-journal'];
  let db = null;
  try {
    fs.copyFileSync(file, tmp);
    for (const ext of extras) if (exists(file + ext)) fs.copyFileSync(file + ext, tmp + ext);
    db = new DatabaseSync(tmp);
    db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get();
  } catch {
    try { db?.close(); } catch { /* not open */ }
    db = null;
  }
  try {
    if (!db) {
      try {
        db = new DatabaseSync(`${url.pathToFileURL(file).href}?immutable=1`, { readOnly: true });
      } catch (e) {
        const err = new Error('locked');
        err.cause = e;
        throw err;
      }
    }
    return fn(db);
  } finally {
    try { db?.close(); } catch { /* already closed */ }
    for (const f of [tmp, ...extras.map((x) => tmp + x)]) fs.rmSync(f, { force: true });
  }
}

const web = (u) => typeof u === 'string' && /^https?:\/\//.test(u);

function history(p, limit = 5000) {
  if (p.kind === 'chromium') {
    const f = path.join(p.dir, 'History');
    if (!exists(f)) return [];
    // last_visit_time: microseconds since 1601-01-01 (converted to ms since 1970 in SQL: too big for a JS number).
    return withDb(f, (db) => db.prepare('SELECT url, title, last_visit_time / 1000 - 11644473600000 AS t FROM urls WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT ?').all(limit))
      .filter((r) => web(r.url)).map((r) => ({ url: r.url, title: r.title || r.url, time: Number(r.t) }));
  }
  const f = path.join(p.dir, 'places.sqlite');
  // last_visit_date: microseconds since 1970.
  return withDb(f, (db) => db.prepare('SELECT url, title, last_visit_date / 1000 AS t FROM moz_places WHERE last_visit_date IS NOT NULL AND hidden = 0 ORDER BY last_visit_date DESC LIMIT ?').all(limit))
    .filter((r) => web(r.url)).map((r) => ({ url: r.url, title: r.title || r.url, time: Number(r.t) }));
}

// [{ url, title, bar }] — bar: on the bookmarks toolbar.
function bookmarks(p) {
  const out = [];
  if (p.kind === 'chromium') {
    const f = path.join(p.dir, 'Bookmarks');
    if (!exists(f)) return out;
    const roots = JSON.parse(fs.readFileSync(f, 'utf8')).roots || {};
    const walk = (node, bar, folder) => {
      if (!node) return;
      if (node.type === 'url' && web(node.url)) out.push({ url: node.url, title: node.name || node.url, bar, folder });
      for (const c of node.children || []) walk(c, bar, node.type === 'folder' && node.name ? node.name : folder);
    };
    walk(roots.bookmark_bar, true, '');
    walk(roots.other, false, '');
    walk(roots.synced, false, '');
    return out;
  }
  const f = path.join(p.dir, 'places.sqlite');
  return withDb(f, (db) => {
    const toolbar = db.prepare("SELECT id FROM moz_bookmarks WHERE guid = 'toolbar_____'").get()?.id;
    const rows = db.prepare('SELECT b.parent AS parent, b.title AS btitle, p.url AS url, p.title AS ptitle FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk WHERE b.type = 1').all();
    return rows.filter((r) => web(r.url)).map((r) => ({ url: r.url, title: r.btitle || r.ptitle || r.url, bar: r.parent === toolbar, folder: '' }));
  });
}

module.exports = { detect, history, bookmarks };
