'use strict';
// School schedule: which class is on now and how long is left.
// A JavaScript port of the School Schedule app's engine (school_schedule/core.py), using the
// same data format, so Drift and the app always agree on the letter day and bell times.
const fs = require('fs');
const os = require('os');
const path = require('path');

const PALETTE = ['#4F8EF7', '#E5534B', '#3FB950', '#D29922', '#A371F7', '#F778BA',
  '#39C5CF', '#F0883E', '#8B949E', '#2EA043', '#BC8CFF', '#FF7B72'];

// The School Schedule app's data file on this computer, if it's installed.
function appDataFile() {
  let base;
  if (process.platform === 'win32') base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  else if (process.platform === 'darwin') base = path.join(os.homedir(), 'Library', 'Application Support');
  else base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'school-schedule', 'data.json');
}

const hm = (h, m = 0) => h * 60 + m;
const t = (s) => { const [h, m] = s.split(':').map(Number); return hm(h, m); };

// Wilton High School bell times per rotation day (A-D): the same table the School Schedule
// app uses. Each row is [block, start, end, part?]; a row's position is its class slot.
const WILTON_ROWS = {
  A: [['3', '08:20', '09:46'], ['1', '09:53', '11:19'], ['7', '11:26', '13:22'], ['5', '13:29', '14:55']],
  B: [['2', '08:20', '09:03', '1/2'], ['2', '09:03', '09:46', '2/2'], ['4', '09:53', '11:19'],
    ['6', '11:26', '13:22'], ['8', '13:29', '14:55']],
  C: [['1', '08:20', '09:39'], ['3', '09:46', '11:05'], ['ADV', '11:12', '11:37'],
    ['5', '11:44', '13:29'], ['7', '13:36', '14:55']],
  D: [['4', '08:20', '09:46'], ['2', '09:53', '10:36', '1/2'], ['2', '10:36', '11:19', '2/2'],
    ['8', '11:26', '13:22'], ['6', '13:29', '14:55']],
};
// The known real week (the letters run backwards and skip around, so later dates are
// worked out from these and can be corrected with "Today is…").
const WILTON_DAYMAP = { '2026-11-16': 'B', '2026-11-17': 'A', '2026-11-18': 'D', '2026-11-19': 'C', '2026-11-20': 'B' };

function wilton() {
  const letters = ['A', 'B', 'C', 'D'];
  const classes = [];
  for (let i = 1; i <= 8; i++) classes.push({ key: `b${i}`, name: `Block ${i}`, colorHex: PALETTE[(i - 1) % PALETTE.length] });
  classes.push({ key: 'adv', name: 'Advisory', colorHex: '#8B949E' });
  const key = (b) => (b === 'ADV' ? 'adv' : `b${b}`);
  const schedules = {};
  const plans = [];
  letters.forEach((L, idx) => {
    const n = idx + 1;
    schedules[`regular:${n}`] = WILTON_ROWS[L].map((r, i) => {
      const p = { name: `Block ${r[0]}`, start: t(r[1]), end: t(r[2]), kind: 'class', slot: i + 1 };
      if (r[3]) p.part = r[3];
      return p;
    });
    plans.push({ day: n, slots: WILTON_ROWS[L].map((r) => key(r[0])) });
  });
  schedules.regular = schedules['regular:1'].map((p) => ({ ...p }));
  schedules.short = [];
  schedules.advisory = [];
  const dayMap = {};
  for (const [d, l] of Object.entries(WILTON_DAYMAP)) dayMap[d] = letters.indexOf(l) + 1;
  return {
    version: 2,
    school: {
      name: 'Wilton High School', weekdays: [0, 1, 2, 3, 4], schoolDaysOnly: true,
      rotationLength: 4, rotationStep: -1, dayLabels: letters, anchorDate: '2026-11-16', anchorDay: 2,
      classPeriodCount: 5, dayMap, schedules, daysOff: [], yearEnd: null, advisoryEnabled: false,
      advisoryWeekday: 2, shortDays: [], lunch: { enabled: false, classSlot: 4, waves: [], wavePerDay: [0] },
    },
    classes,
    plans,
  };
}

// Fill in anything a data file leaves out, from the Wilton defaults.
function normalize(data) {
  const base = wilton();
  const d = data && typeof data === 'object' ? data : {};
  return {
    ...base,
    ...d,
    school: { ...base.school, ...(d.school || {}), lunch: { ...base.school.lunch, ...(d.school?.lunch || {}) } },
    classes: Array.isArray(d.classes) ? d.classes : base.classes,
    plans: Array.isArray(d.plans) ? d.plans : base.plans,
  };
}

// ---------------------------------------------------------------- dates
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseIso = (s) => {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayOnly = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const weekday = (d) => (d.getDay() + 6) % 7; // Monday = 0, like Python

// ---------------------------------------------------------------- engine
function isDayOff(data, d) {
  const key = iso(d);
  for (const r of data.school.daysOff || []) {
    const s = r.start;
    const e = r.end || r.start;
    if (s && e && s <= key && key <= e) return true;
  }
  return !!(data.school.yearEnd && key > data.school.yearEnd);
}

function isSchoolDay(data, d) {
  const sc = data.school;
  if (sc.schoolDaysOnly !== false && !sc.weekdays.includes(weekday(d))) return false;
  return !isDayOff(data, d);
}

function dayNumber(data, d) {
  const sc = data.school;
  const len = Math.max(1, Number(sc.rotationLength) || 1);
  if (len === 1) return 1;
  const dmap = sc.dayMap || {};
  if (dmap[iso(d)] != null) return ((Number(dmap[iso(d)]) - 1) % len + len) % len + 1;
  const anchors = Object.entries(dmap).map(([k, v]) => [parseIso(k), Number(v)]);
  anchors.push([parseIso(sc.anchorDate), Number(sc.anchorDay)]);
  const valid = anchors.filter((a) => a[0]).sort((a, b) => a[0] - b[0]);
  if (!valid.length) return 1;
  const before = valid.filter((a) => a[0] <= d);
  const [adate, aday] = before.length ? before[before.length - 1] : valid[0];
  let count = 0;
  let cur = adate;
  if (d >= adate) {
    while (cur < d && count < 5000) { if (isSchoolDay(data, cur)) count++; cur = addDays(cur, 1); }
  } else {
    while (cur > d && count > -5000) { cur = addDays(cur, -1); if (isSchoolDay(data, cur)) count--; }
  }
  const step = Number(sc.rotationStep) < 0 ? -1 : 1;
  return (((aday - 1 + step * count) % len) + len) % len + 1;
}

function dayLabel(data, n) {
  const labels = data.school.dayLabels || [];
  return n > 0 && n <= labels.length ? labels[n - 1] : String(n);
}

function dayType(data, d) {
  const sc = data.school;
  if (!isSchoolDay(data, d)) return 'off';
  if ((sc.shortDays || []).includes(iso(d))) return 'short';
  if (sc.advisoryEnabled && weekday(d) === sc.advisoryWeekday) return 'advisory';
  return 'regular';
}

const classByKey = (data, key) => data.classes.find((c) => c.key === key) || null;

function classForSlot(data, d, slot) {
  const dn = dayNumber(data, d);
  const plan = data.plans.find((p) => p.day === dn);
  return plan && slot > 0 && slot <= plan.slots.length ? classByKey(data, plan.slots[slot - 1]) : null;
}

function periodsFor(data, d) {
  const dt = dayType(data, d);
  if (dt === 'off') return [];
  const sched = data.school.schedules || {};
  const dn = dayNumber(data, d);
  const base = sched[`${dt}:${dn}`]?.length ? sched[`${dt}:${dn}`]
    : sched[dt]?.length ? sched[dt]
      : sched[`regular:${dn}`] || sched.regular || [];
  const lunch = data.school.lunch || {};
  const wavesOn = lunch.enabled && lunch.waves?.length;
  const out = [];
  for (const p of [...base].sort((a, b) => a.start - b.start)) {
    if (wavesOn && p.kind === 'lunch') continue;
    const q = { ...p, classKey: null, color: null };
    if (p.kind === 'class' && p.slot) {
      const c = classForSlot(data, d, p.slot);
      if (c) Object.assign(q, { name: c.name + (p.part ? ` (${p.part})` : ''), classKey: c.key, color: c.colorHex });
      if (wavesOn && p.slot === lunch.classSlot) {
        const per = lunch.wavePerDay?.length ? lunch.wavePerDay[(dn - 1) % lunch.wavePerDay.length] : 0;
        const w = lunch.waves[Math.min(per, lunch.waves.length - 1)];
        Object.assign(q, { name: `${q.name} (lunch wave ${w.name})`, start: w.start, end: w.end });
      }
    }
    out.push(q);
  }
  return out.sort((a, b) => a.start - b.start);
}

function nextSchoolDay(data, d, limit = 30) {
  for (let i = 1; i <= limit; i++) { const n = addDays(d, i); if (isSchoolDay(data, n)) return n; }
  return null;
}

// What's happening right now: before / in / between / after / off.
function nowState(data, now = new Date()) {
  const d = dayOnly(now);
  const secs = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const ps = periodsFor(data, d);
  const slim = (p) => p && { name: p.name, start: p.start, end: p.end, kind: p.kind, color: p.color };
  const st = {
    state: 'off', current: null, next: null, seconds: 0, progress: 0,
    periods: ps.map(slim), dayLabel: ps.length ? dayLabel(data, dayNumber(data, d)) : null,
    dayType: dayType(data, d), school: data.school.name, nextDate: null, nextLabel: null, nextFirst: null,
  };
  if (ps.length) {
    if (secs < ps[0].start * 60) return { ...st, state: 'before', next: slim(ps[0]), seconds: ps[0].start * 60 - secs };
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      const nxt = ps[i + 1] || null;
      if (p.start * 60 <= secs && secs < p.end * 60) {
        const span = (p.end - p.start) * 60;
        return { ...st, state: 'in', current: slim(p), next: slim(nxt), seconds: p.end * 60 - secs, progress: span ? (secs - p.start * 60) / span : 1 };
      }
      if (nxt && p.end * 60 <= secs && secs < nxt.start * 60) return { ...st, state: 'between', next: slim(nxt), seconds: nxt.start * 60 - secs };
    }
    st.state = 'after';
  }
  const nd = nextSchoolDay(data, d);
  if (nd) {
    const nps = periodsFor(data, nd);
    st.nextDate = iso(nd);
    st.nextLabel = nps.length ? dayLabel(data, dayNumber(data, nd)) : null;
    st.nextFirst = slim(nps[0]) || null;
  }
  return st;
}

module.exports = { appDataFile, wilton, normalize, nowState, dayNumber, dayLabel, isSchoolDay, iso, PALETTE };
