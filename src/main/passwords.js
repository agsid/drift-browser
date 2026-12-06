'use strict';
// Saved passwords. The whole vault is one file encrypted with the operating system's
// keyring through Electron's safeStorage (GNOME Keyring / KWallet on Linux, DPAPI on
// Windows, Keychain on macOS). Nothing is saved when only Chromium's fixed-key fallback
// ("basic_text") is available, because that would be plain text in disguise.
const fs = require('fs');
const crypto = require('crypto');
const { safeStorage } = require('electron');

let file = null;
let vault = null; // [{ id, origin, username, password, created, updated, used }]

function init(path) { file = path; }

// Why passwords can't be stored right now, or '' when they can.
function unavailableReason() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return 'No system keyring is available to lock saved passwords.';
    if (process.platform === 'linux') {
      const backend = safeStorage.getSelectedStorageBackend();
      if (backend === 'basic_text' || backend === 'unknown') return 'No system keyring (GNOME Keyring or KWallet) was found, so saved passwords couldn\'t be locked.';
    }
    return '';
  } catch (e) { return `Keyring error: ${e.message}`; }
}

function load() {
  if (vault) return vault;
  if (unavailableReason()) throw new Error(unavailableReason());
  try {
    vault = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
    if (!Array.isArray(vault)) vault = [];
  } catch (e) {
    if (e.code === 'ENOENT') vault = [];
    else throw new Error('Saved passwords could not be unlocked with the keyring.');
  }
  return vault;
}

function persist() {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(vault)), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Only scheme + host + port: a login saved on https://a.com never fills on http://a.com.
function originOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch { return null; }
}

function forOrigin(origin) {
  return load().filter((c) => c.origin === origin).sort((a, b) => (b.used || b.updated) - (a.used || a.updated));
}

// Returns 'new', 'update' (same user, different password) or 'same'.
function compare(origin, username, password) {
  const c = load().find((x) => x.origin === origin && x.username === username);
  if (!c) return 'new';
  return c.password === password ? 'same' : 'update';
}

function upsert(origin, username, password) {
  load();
  const now = Date.now();
  const c = vault.find((x) => x.origin === origin && x.username === username);
  if (c) { c.password = password; c.updated = now; }
  else vault.push({ id: crypto.randomUUID(), origin, username, password, created: now, updated: now, used: 0 });
  persist();
}

function touch(id) {
  const c = load().find((x) => x.id === id);
  if (c) { c.used = Date.now(); persist(); }
  return c || null;
}

function get(id) { return load().find((x) => x.id === id) || null; }

function remove(id) {
  load();
  const n = vault.length;
  vault = vault.filter((x) => x.id !== id);
  if (vault.length !== n) persist();
}

// The list for the settings page: no passwords in it.
function list() {
  return load().map(({ id, origin, username, updated, used }) => ({ id, origin, username, updated, used }))
    .sort((a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username));
}

// A strong random password: 20 characters, letters/digits/symbols, no look-alikes.
function generate(len = 20) {
  const sets = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '-_!@#$%*?'];
  const all = sets.join('');
  const pick = (s) => s[crypto.randomInt(s.length)];
  const chars = sets.map(pick);
  while (chars.length < len) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

// ---------------------------------------------------------------- CSV import/export
// Chrome, Brave, Edge, Firefox, Safari, Bitwarden and 1Password all export a CSV with a
// header row; the column names vary, so they're matched loosely.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

function importCsv(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  if (rows.length < 2) return { added: 0, updated: 0, skipped: 0 };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const iUrl = col('url', 'login_uri', 'website', 'web site', 'login url', 'origin');
  const iUser = col('username', 'login_username', 'user', 'login', 'email', 'login name');
  const iPass = col('password', 'login_password');
  if (iUrl < 0 || iPass < 0) throw new Error('This CSV doesn\'t have url and password columns.');
  load();
  let added = 0;
  let updated = 0;
  let skipped = 0;
  const now = Date.now();
  for (const r of rows.slice(1)) {
    const origin = originOf((r[iUrl] || '').trim());
    const username = iUser >= 0 ? (r[iUser] || '').trim() : '';
    const password = r[iPass] || '';
    if (!origin || !password) { skipped++; continue; }
    const c = vault.find((x) => x.origin === origin && x.username === username);
    if (c) { if (c.password !== password) { c.password = password; c.updated = now; updated++; } else skipped++; }
    else { vault.push({ id: crypto.randomUUID(), origin, username, password, created: now, updated: now, used: 0 }); added++; }
  }
  persist();
  return { added, updated, skipped };
}

function exportCsv() {
  const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
  return ['name,url,username,password', ...load().map((c) => [new URL(c.origin).hostname, c.origin, c.username, c.password].map(q).join(','))].join('\n');
}

module.exports = { init, unavailableReason, originOf, forOrigin, compare, upsert, touch, get, remove, list, generate, importCsv, exportCsv };
