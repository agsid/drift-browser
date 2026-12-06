'use strict';
const $ = (s) => document.querySelector(s);
const send = (c, ...a) => window.drift.send(c, ...a);
const EMOJIS = ['🏠', '💼', '🎮', '📚', '🎵', '🧪', '✈️', '💻', '🎨', '🛒', '📷', '🍿', '⚽', '🌙', '🔥', '⭐', '🚀', '🧠', '💬', '📈', '🌱', '🐱', '☕', '❤️'];
const ACCENTS = ['#8b7cf6', '#f2765a', '#3fb6a8', '#e5b94e', '#5aa0f2', '#e06bb3', '#7bc96f', '#ef4444', '#a3a3a3'];
const BGS = ['#141318', '#0b0b0d', '#101722', '#141a1c', '#1b1418', '#121a14', '#1e1b16', '#1c1c1f'];
const VIEWS = ['tabs', 'media', 'downloads', 'history'];
const X_SVG = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';

let S = null;
let dragId = null;
let view = 'tabs';
let lastWs = null;
let lastBlocked = 0;
let seenDownloads = 0;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n.toLocaleString());

function letter(t) {
  return el('span', 'letter', (hostOf(t.url) || t.title || '•')[0].toUpperCase());
}
function favicon(t) {
  if (t.loading) return el('span', 'spin');
  if (t.favicon) {
    const img = el('img', 'fav');
    img.src = t.favicon;
    img.onerror = () => img.replaceWith(letter(t));
    return img;
  }
  return letter(t);
}
function prettyUrl(u) {
  if (!u) return '';
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) return u;
    return x.hostname.replace(/^www\./, '') + (x.pathname === '/' ? '' : x.pathname) + x.search + x.hash;
  } catch { return u; }
}

// ------------------------------------------------------------------ render
function render() {
  if (!S) return;
  const ws = S.workspaces.find((w) => w.id === S.activeWs) || S.workspaces[0];
  const active = S.tabs.find((t) => t.id === S.activeId);
  const root = document.documentElement.style;
  root.setProperty('--accent', ws?.color || '#8b7cf6');
  root.setProperty('--bg', S.bg);

  const collapsed = !S.sidebar && !S.overlay;
  const cl = document.body.classList;
  cl.toggle('collapsed', collapsed);
  cl.toggle('peek', !!S.overlay && !S.sidebar); // hover-expanded from the collapsed strip
  cl.toggle('right', S.sidebarRight);
  cl.toggle('hidden-mode', S.collapsedStyle === 'hidden');
  cl.toggle('no-winctl', !S.showWinControls);
  cl.toggle('close-always', S.closeButton === 'always');
  if (!collapsed) root.setProperty('--sidebar', `${S.sidebarWidth}px`);
  if (collapsed) { $('#shieldPanel').hidden = true; $('#themePanel').hidden = true; }

  // url bar
  const url = $('#url');
  if (document.activeElement !== url) url.value = prettyUrl(active?.url || '');
  $('#back').disabled = !S.canBack;
  $('#fwd').disabled = !S.canFwd;
  $('#reload').classList.toggle('loading', !!active?.loading);
  $('#loadbar').classList.toggle('on', !!active?.loading);
  $('#devBadge').hidden = !S.dev;
  $('#devBadge').textContent = S.dev === 'file' ? 'FILE' : 'DEV';
  $('#devBadge').title = S.dev ? `Local development: ${S.dev}` : '';

  // shields
  const up = S.shieldsUp || !S.host;
  const shield = $('#shield');
  shield.classList.toggle('off', !up);
  $('#shieldCount').textContent = S.blocked && up ? fmt(S.blocked) : '';
  if (S.blocked > lastBlocked && up) { shield.classList.remove('bump'); void shield.offsetWidth; shield.classList.add('bump'); }
  lastBlocked = S.blocked;
  $('#shieldPanel').classList.toggle('off', !up);
  $('#spHost').textContent = S.host || 'New Tab';
  $('#spState').textContent = !S.host ? 'Shields protect every site' : up ? 'Shields are UP' : 'Shields are DOWN for this site';
  $('#spToggle').checked = up;
  $('#spToggle').disabled = !S.host;
  $('#spPage').textContent = fmt(S.blocked);
  $('#spTotal').textContent = fmt(S.totalBlocked);
  const sel = $('#spSearch');
  if (!sel.options.length) for (const [k, name] of Object.entries(S.searchEngines)) sel.append(new Option(name, k));
  sel.value = S.search;
  $('#spLists').textContent = !S.engineReady ? 'Filter lists loading…'
    : S.listsUpdated ? `Lists updated ${new Date(S.listsUpdated).toLocaleDateString()}` : 'Filter lists active';

  // workspace
  $('#wsIcon').textContent = ws?.icon || '✦';
  const title = $('#wsTitle');
  if (title.contentEditable !== 'true') title.textContent = ws?.name || '';
  if (lastWs && lastWs !== S.activeWs) { const t = $('#tabs'); t.classList.remove('ws-in'); void t.offsetWidth; t.classList.add('ws-in'); }
  lastWs = S.activeWs;

  if (!dragId) {
    reconcile($('#essentials'), S.tabs.filter((x) => x.pinned), essNode, true);
    // the space Essentials take when shown (rows of 4: 48px tall, 6px apart), kept while collapsed
    { const rows = Math.ceil(S.tabs.filter((x) => x.pinned).length / 4); document.documentElement.style.setProperty('--ess-h', `${rows * 48 + Math.max(0, rows - 1) * 6}px`); }
    reconcile($('#tabs'), S.tabs.filter((x) => !x.pinned && x.wsId === S.activeWs), tabNode, false);
  }
  renderWorkspaces();
  renderDownloads();
  renderTheme(ws);

  // badges
  const playing = S.tabs.some((t) => t.audible);
  $('#mediaBadge').classList.toggle('on', playing);
  $('#mediaBadge').classList.toggle('pulse', playing);
  const activeDl = S.downloads.filter((d) => d.state === 'progressing').length;
  $('#dlBadge').classList.toggle('on', activeDl > 0 || S.downloads.length > seenDownloads);
}

// Update tab/essential nodes in place (keyed by id) instead of rebuilding: cheaper, and
// lets new tabs animate in without every tab re-animating on each update.
const nodes = new Map();
function reconcile(box, list, make, pinned) {
  const keep = new Set(list.map((t) => `${pinned ? 'e' : 't'}${t.id}`));
  for (const n of [...box.children]) {
    if (!keep.has(n.dataset.key)) { nodes.delete(n.dataset.key); n.remove(); }
  }
  let prev = null;
  for (const t of list) {
    const key = `${pinned ? 'e' : 't'}${t.id}`;
    let n = nodes.get(key);
    const sig = JSON.stringify([t.title, t.favicon, t.loading, t.audible, t.muted, t.discarded, t.id === S.activeId, t.url]);
    if (!n) {
      n = make(t);
      n.dataset.key = key;
      n.dataset.sig = sig;
      if (S && box.childElementCount) n.classList.add('enter');
      n.addEventListener('animationend', () => n.classList.remove('enter'), { once: true });
      nodes.set(key, n);
    } else if (n.dataset.sig !== sig) {
      const fresh = make(t);
      fresh.dataset.key = key;
      fresh.dataset.sig = sig;
      n.replaceWith(fresh);
      nodes.set(key, fresh);
      n = fresh;
    }
    const want = prev ? prev.nextSibling : box.firstChild;
    if (want !== n) box.insertBefore(n, want);
    prev = n;
  }
}

function tabEvents(node, t) {
  node.dataset.id = t.id;
  node.title = `${t.title}\n${t.url}${t.discarded ? '\n(unloaded to save memory — click to reload)' : ''}`;
  node.addEventListener('mousedown', (e) => { if (e.button === 0 && !e.target.closest('.close')) send('activate', t.id); });
  node.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(node, t.id); });
  node.addEventListener('contextmenu', (e) => { e.preventDefault(); send('tabMenu', t.id); });
  node.draggable = true;
  node.addEventListener('dragstart', (e) => {
    dragId = t.id;
    e.dataTransfer.effectAllowed = 'move';
    node.classList.add('dragging');
    $('#essentials').classList.add('drop-target');
  });
  node.addEventListener('dragend', endDrag);
}
function closeTab(node, id) {
  if (node.classList.contains('ess')) return send('close', id); // an Essential stays: it's only unloaded
  node.classList.add('leave');
  setTimeout(() => send('close', id), 160);
}
function essNode(t) {
  const n = el('div', `ess${t.id === S.activeId ? ' active' : ''}`);
  n.append(favicon(t));
  if (t.audible) n.append(el('i', 'dotplay'));
  tabEvents(n, t);
  return n;
}
function tabNode(t) {
  const n = el('div', `tab${t.id === S.activeId ? ' active' : ''}${t.discarded ? ' zzz' : ''}`);
  n.append(favicon(t), el('span', 'title', t.title || 'Untitled'));
  if (t.audible || t.muted) n.append(el('span', 'audio', t.muted ? '🔇' : '🔊'));
  const close = el('button', 'close');
  close.innerHTML = X_SVG;
  close.title = 'Close (Ctrl+W)';
  close.addEventListener('click', (e) => { e.stopPropagation(); closeTab(n, t.id); });
  n.append(close);
  tabEvents(n, t);
  return n;
}

function renderWorkspaces() {
  const box = $('#wslist');
  const sig = JSON.stringify([S.workspaces, S.activeWs]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.replaceChildren();
  for (const w of S.workspaces) {
    const b = el('button', `ws${w.id === S.activeWs ? ' active' : ''}`, w.icon);
    b.style.setProperty('--c', w.color);
    b.title = w.name;
    b.addEventListener('click', () => send('switchWs', w.id));
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); send('wsMenu', w.id); });
    box.append(b);
  }
}

// ------------------------------------------------------------------ theme panel
function swatchRow(box, colors, current, onPick) {
  box.replaceChildren();
  const cur = (current || '').toLowerCase();
  for (const c of colors) {
    const b = el('button', `sw${c === cur ? ' on' : ''}`);
    b.style.setProperty('--c', c);
    b.title = c;
    b.addEventListener('click', () => onPick(c));
    box.append(b);
  }
  const custom = el('label', `sw custom${colors.includes(cur) ? '' : ' on'}`);
  custom.title = 'Pick any color';
  const input = el('input');
  input.type = 'color';
  input.value = cur || '#888888';
  input.addEventListener('input', () => onPick(input.value));
  custom.append(input);
  box.append(custom);
}
function renderTheme(ws) {
  if ($('#themePanel').hidden || document.activeElement?.type === 'color') return;
  swatchRow($('#accentSwatches'), ACCENTS, ws?.color, (c) => send('updateWs', { id: S.activeWs, color: c }));
  swatchRow($('#bgSwatches'), BGS, S.bg, (c) => send('set', 'bg', c));
  $('#tpDark').checked = S.darkMode;
}

// ------------------------------------------------------------------ views: switcher
function go(name) {
  if (!VIEWS.includes(name)) return;
  const from = VIEWS.indexOf(view);
  const to = VIEWS.indexOf(name);
  view = name;
  document.querySelectorAll('.view').forEach((v) => {
    const i = VIEWS.indexOf(v.dataset.view);
    v.classList.toggle('on', i === to);
    v.classList.toggle('left', i < to);
  });
  document.querySelectorAll('.switcher button').forEach((b) => b.classList.toggle('on', b.dataset.go === name));
  $('.switcher .pill').style.transform = `translateX(${to * 100}%)`;
  if (name === 'history') { send('history', $('#histSearch').value); }
  if (name === 'media') pollMedia();
  if (name === 'downloads') { seenDownloads = S?.downloads.length || 0; render(); }
  void from;
}
document.querySelectorAll('.switcher button').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

// media
let mediaTimer = null;
function pollMedia() {
  clearTimeout(mediaTimer);
  if (view !== 'media') return;
  send('media');
  mediaTimer = setTimeout(pollMedia, 1500);
}
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M11 17l-5-5 5-5M18 17l-5-5 5-5"/></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="M13 17l5-5-5-5M6 17l5-5-5-5"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M6 5l9 7-9 7zM18 5v14"/></svg>',
  vol: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4zM16 9a4 4 0 0 1 0 6"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4zM22 9l-6 6M16 9l6 6"/></svg>',
};
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
window.drift.on('media', (items) => {
  const box = $('#mediaList');
  const sig = JSON.stringify(items.map((m) => [m.id, m.title, m.tabTitle, m.art, m.paused, m.muted]));
  if (box.dataset.sig === sig) {
    // just move the progress bars
    for (const m of items) { const b = box.querySelector(`[data-mid="${m.id}"] .bar i`); if (b && m.duration) b.style.width = `${(m.time / m.duration) * 100}%`; }
    return;
  }
  box.dataset.sig = sig;
  box.replaceChildren();
  if (!items.length) { box.append(el('div', 'empty', 'Nothing playing.\nPlay a video or song in any tab and it shows up here.')); return; }
  for (const m of items) {
    const card = el('div', `media${m.paused ? '' : ' playing'}`);
    card.dataset.mid = m.id;
    const top = el('div', 'top');
    const art = m.art ? Object.assign(el('img', 'art'), { src: m.art }) : el('div', 'art', '♪');
    const meta = el('div', 'meta');
    meta.append(el('b', '', m.title || m.tabTitle));
    const sub = el('small');
    if (m.favicon) sub.append(Object.assign(el('img'), { src: m.favicon }));
    if (!m.paused) { const eq = el('span', 'eq'); eq.innerHTML = '<i></i><i></i><i></i>'; sub.append(eq); }
    sub.append(document.createTextNode(m.artist || m.host));
    meta.append(sub);
    top.append(art, meta);
    top.title = 'Go to tab';
    top.addEventListener('click', () => { send('activate', m.id); go('tabs'); });
    const bar = el('div', 'bar');
    bar.innerHTML = `<i style="width:${m.duration ? (m.time / m.duration) * 100 : 0}%"></i>`;
    bar.title = m.duration ? `${mmss(m.time)} / ${mmss(m.duration)}` : '';
    const controls = el('div', 'controls');
    const btn = (html, title, fn, cls = 'icon') => { const b = el('button', cls); b.innerHTML = html; b.title = title; b.addEventListener('click', fn); return b; };
    controls.append(
      btn(m.muted ? ICON.mute : ICON.vol, m.muted ? 'Unmute' : 'Mute', () => { send('mediaMute', m.id); setTimeout(() => send('media'), 100); }),
      btn(ICON.back, 'Back 10s', () => send('media', { id: m.id, do: 'back' })),
      btn(m.paused ? ICON.play : ICON.pause, m.paused ? 'Play' : 'Pause', () => send('media', { id: m.id, do: 'toggle' }), 'play'),
      btn(ICON.fwd, 'Forward 10s', () => send('media', { id: m.id, do: 'forward' })),
      btn(ICON.next, 'Next', () => send('media', { id: m.id, do: 'next' })),
    );
    card.append(top, bar, controls);
    box.append(card);
  }
});

// downloads
function renderDownloads() {
  const box = $('#dlList');
  const sig = JSON.stringify(S.downloads);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.replaceChildren();
  if (!S.downloads.length) { box.append(el('div', 'empty', 'No downloads yet.\nFiles save to your Downloads folder.')); return; }
  for (const d of S.downloads) {
    const n = el('div', 'row');
    const pct = d.total ? Math.round((d.received / d.total) * 100) : null;
    const status = d.state === 'progressing' ? (pct != null ? `${pct}% · ${(d.received / 1e6).toFixed(1)} of ${(d.total / 1e6).toFixed(1)} MB` : 'Downloading…')
      : d.state === 'completed' ? `Done · ${(d.total / 1e6).toFixed(1)} MB` : d.state === 'interrupted' ? 'Failed' : d.state;
    const txt = el('div', 'txt');
    txt.append(el('b', '', d.name), el('small', '', status));
    if (d.state === 'progressing') { const bar = el('div', 'bar'); bar.innerHTML = `<i style="width:${pct || 0}%"></i>`; txt.append(bar); }
    n.append(el('span', '', d.state === 'completed' ? '📄' : '⬇️'), txt);
    n.title = 'Click to open · right-click to show in folder';
    n.addEventListener('click', () => send('openDownload', d.id));
    n.addEventListener('contextmenu', (e) => { e.preventDefault(); send('showDownload', d.id); });
    box.append(n);
  }
}
$('#dlClear').addEventListener('click', () => send('clearDownloads'));

// history
function dayLabel(t) {
  const d = new Date(t);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.floor((today - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}
window.drift.on('history', (items) => {
  const box = $('#histList');
  box.replaceChildren();
  if (!items.length) { box.append(el('div', 'empty', $('#histSearch').value ? 'No matches.' : 'No history yet.')); return; }
  let day = null;
  items.forEach((h, i) => {
    const label = dayLabel(h.time);
    if (label !== day) { box.append(el('div', 'day', label)); day = label; }
    const n = el('div', 'row');
    if (i < 12) { n.classList.add('enter'); n.style.animationDelay = `${i * 18}ms`; }
    const txt = el('div', 'txt');
    txt.append(el('b', '', h.title || h.url), el('small', '', `${new Date(h.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${hostOf(h.url)}`));
    const x = el('button', 'x');
    x.innerHTML = X_SVG;
    x.title = 'Remove from history';
    x.addEventListener('click', (e) => { e.stopPropagation(); send('historyRemove', h.url); });
    n.append(favicon({ favicon: h.favicon, url: h.url, title: h.title }), txt, x);
    n.title = h.url;
    n.addEventListener('click', () => { send('historyOpen', h.url); });
    box.append(n);
  });
});
let histTimer = null;
$('#histSearch').addEventListener('input', () => { clearTimeout(histTimer); histTimer = setTimeout(() => send('history', $('#histSearch').value), 120); });
$('#histClear').addEventListener('click', () => { if (confirm('Clear all browsing history?')) send('historyClear'); });
window.drift.on('history-changed', () => { if (view === 'history') send('history', $('#histSearch').value); });

// ------------------------------------------------------------------ drag & drop
function clearMarks() {
  document.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
}
function endDrag() {
  dragId = null;
  clearMarks();
  document.querySelectorAll('.dragging').forEach((n) => n.classList.remove('dragging'));
  $('#essentials').classList.remove('drop-target');
  render();
}
for (const [sel, pinned] of [['#tabs', false], ['#essentials', true]]) {
  const box = $(sel);
  box.addEventListener('dragover', (e) => {
    if (dragId == null) return;
    e.preventDefault();
    clearMarks();
    const target = e.target.closest('[data-id]');
    if (target && !pinned) {
      const r = target.getBoundingClientRect();
      target.classList.add(e.clientY > r.top + r.height / 2 ? 'drop-after' : 'drop-before');
    }
  });
  box.addEventListener('drop', (e) => {
    if (dragId == null) return;
    e.preventDefault();
    const target = e.target.closest('[data-id]');
    let after = true;
    if (target) {
      const r = target.getBoundingClientRect();
      after = pinned ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
    }
    const targetId = target ? Number(target.dataset.id) : null;
    if (targetId !== dragId) send('reorder', { id: dragId, targetId, after, pinned });
    endDrag();
  });
}

// ------------------------------------------------------------------ url bar
const url = $('#url');
url.addEventListener('focus', () => {
  const active = S?.tabs.find((t) => t.id === S.activeId);
  url.value = active?.url || '';
  requestAnimationFrame(() => url.select());
});
url.addEventListener('blur', render);
url.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && url.value.trim()) { send('navigate', url.value); url.blur(); }
  if (e.key === 'Escape') { url.blur(); send('focusPage'); }
});

// ------------------------------------------------------------------ buttons
document.querySelectorAll('[data-win]').forEach((b) => b.addEventListener('click', () => send('win', b.dataset.win)));
$('#back').addEventListener('click', () => send('back'));
$('#fwd').addEventListener('click', () => send('forward'));
$('#reload').addEventListener('click', () => send('reload'));
$('#newtab').addEventListener('click', () => send('newTab'));
$('#addWs').addEventListener('click', () => send('addWs'));
$('#settingsBtn').addEventListener('click', () => send('openSettings'));
$('#shield').addEventListener('click', () => { $('#shieldPanel').hidden = !$('#shieldPanel').hidden; $('#themePanel').hidden = true; });
$('#themeBtn').addEventListener('click', () => { $('#themePanel').hidden = !$('#themePanel').hidden; $('#shieldPanel').hidden = true; render(); });
$('#tpDark').addEventListener('change', (e) => send('set', 'darkMode', e.target.checked));
$('#tpAll').addEventListener('click', () => { $('#themePanel').hidden = true; send('openSettings'); });
$('#spToggle').addEventListener('change', () => send('toggleShields'));
$('#spSearch').addEventListener('change', (e) => send('setSearch', e.target.value));
$('#spUpdate').addEventListener('click', () => { $('#spLists').textContent = 'Updating…'; send('updateLists'); });
$('#tabs').addEventListener('dblclick', (e) => { if (!e.target.closest('[data-id]')) send('newTab'); });

// workspace rename / icon
const wsTitle = $('#wsTitle');
function startRename() {
  wsTitle.contentEditable = 'true';
  wsTitle.focus();
  document.getSelection().selectAllChildren(wsTitle);
}
function finishRename(save) {
  if (wsTitle.contentEditable !== 'true') return;
  wsTitle.contentEditable = 'false';
  if (save) send('updateWs', { id: S.activeWs, name: wsTitle.textContent });
  render();
}
wsTitle.addEventListener('dblclick', startRename);
wsTitle.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); finishRename(true); }
  if (e.key === 'Escape') finishRename(false);
});
wsTitle.addEventListener('blur', () => finishRename(true));
// Workspace icon: any emoji. First "character" as the eye sees it (handles 👨‍👩‍👧, flags, ✈️).
const firstGrapheme = (s) => {
  const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const { segment } of seg.segment(s.trim())) return segment;
  return '';
};
function pickEmoji(e) {
  if (!e) return;
  send('updateWs', { id: S.activeWs, icon: e });
  $('#emojiPanel').hidden = true;
}
const grid = $('#emojiGrid');
for (const e of EMOJIS) {
  const b = el('button', '', e);
  b.addEventListener('click', () => pickEmoji(e));
  grid.append(b);
}
$('#wsIcon').title = 'Change workspace emoji';
$('#wsIcon').addEventListener('click', () => {
  const p = $('#emojiPanel');
  p.hidden = !p.hidden;
  if (!p.hidden) { const i = $('#emojiInput'); i.value = ''; i.focus(); }
});
$('#emojiInput').addEventListener('input', (e) => {
  // Typing/pasting an emoji picks it straight away; plain letters wait for Enter.
  const g = firstGrapheme(e.target.value);
  if (g && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(g)) pickEmoji(g);
});
$('#emojiInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') pickEmoji(firstGrapheme(e.target.value));
  if (e.key === 'Escape') $('#emojiPanel').hidden = true;
});

// find in page
const findInput = $('#findInput');
function openFind() { $('#findbar').hidden = false; findInput.focus(); findInput.select(); }
function closeFind() { $('#findbar').hidden = true; $('#findCount').textContent = ''; send('stopFind'); send('focusPage'); }
findInput.addEventListener('input', () => {
  if (findInput.value) send('find', findInput.value, {}); else { send('stopFind'); $('#findCount').textContent = ''; }
});
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && findInput.value) send('find', findInput.value, { findNext: true, forward: !e.shiftKey });
  if (e.key === 'Escape') closeFind();
});
$('#findNext').addEventListener('click', () => findInput.value && send('find', findInput.value, { findNext: true, forward: true }));
$('#findPrev').addEventListener('click', () => findInput.value && send('find', findInput.value, { findNext: true, forward: false }));
$('#findClose').addEventListener('click', closeFind);

// ------------------------------------------------------------------ hover to expand
// The page moves over to make room, so the sidebar never covers it. Leaving the
// sidebar card (onto the page or the margin) collapses it again.
let hoverTimer = null;
function wantExpand() {
  if (!S || S.sidebar || !S.hoverExpand || S.overlay || hoverTimer) return;
  hoverTimer = setTimeout(() => { hoverTimer = null; send('hover', true); }, 140);
}
function cancelExpand() { clearTimeout(hoverTimer); hoverTimer = null; }
$('#sidebar').addEventListener('mouseenter', wantExpand);
document.addEventListener('mousemove', (e) => {
  // "Nothing" collapsed style: the card is off-screen, so watch the window edge instead.
  if (!S || S.sidebar || S.overlay || S.collapsedStyle !== 'hidden') return;
  const x = S.sidebarRight ? window.innerWidth - e.clientX : e.clientX;
  if (x <= 12) wantExpand(); else cancelExpand();
});
const busy = () => {
  const a = document.activeElement;
  return a && a !== document.body && (a.tagName === 'INPUT' || a.tagName === 'SELECT' || a.isContentEditable);
};
function collapseIfAway() {
  if (!S?.overlay || $('#sidebar').matches(':hover')) return;
  if (busy()) { document.activeElement.addEventListener('blur', () => setTimeout(collapseIfAway, 80), { once: true }); return; }
  send('hover', false);
}
$('#sidebar').addEventListener('mouseleave', () => {
  cancelExpand();
  if (S?.overlay) setTimeout(collapseIfAway, 350);
});
document.documentElement.addEventListener('mouseleave', () => { cancelExpand(); if (S?.overlay) setTimeout(collapseIfAway, 350); });
window.drift.on('menu-closed', () => setTimeout(collapseIfAway, 120));

// ------------------------------------------------------------------ messages from main
window.drift.on('state', (s) => { S = s; render(); });
window.drift.on('focus-url', () => { url.focus(); url.select(); });
window.drift.on('find-open', openFind);
window.drift.on('found', (r) => { $('#findCount').textContent = r.total ? `${r.active}/${r.total}` : '0/0'; });
window.drift.on('ws-rename', () => setTimeout(startRename, 50));
window.drift.on('go', go);
send('ready');

