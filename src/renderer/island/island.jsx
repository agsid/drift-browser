// Drift island: one black shape at the top center of the page that morphs between
//  - the buddy: a little ball with eyes that watches your cursor, and the time. Hover or
//    click it for the date, your next class, a focus timer and the screenshot button.
//  - a media pill while something plays (hover or click it for track info and controls)
//  - a class countdown during school
//  - toasts and "Copied" notes, which grow out of the pill and shrink back into it
// The view is resized to what is showing (island:size in main.js), so the rest of the
// page stays clickable.
import { createRoot } from 'react-dom/client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EyeTracker } from './EyeTracker';
import './island.css';

const api = window.islandApi;
// Room around the shape for its shadow. The small pills get less, because the view's
// transparent margin still catches clicks meant for the page underneath.
const PAD = { big: [48, 36], small: [40, 32] };
const BOX = { pill: [200, 36], open: [360, 140], school: [200, 36], buddy: [112, 36], talk: [250, 36], home: [340, 0] };
const NOTE_W = 340;

const fmt = (s) => {
  if (!s || !isFinite(s)) return '0:00';
  s = Math.floor(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

const Icon = ({ d, fill }) => <svg viewBox="0 0 24 24" className={fill ? 'fill' : ''}><path d={d} /></svg>;
const I = {
  play: 'M8 5.5v13l10.5-6.5z',
  pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
  prev: 'M6 5h2v14H6zM19 5v14l-9.5-7z',
  next: 'M16 5h2v14h-2zM5 5v14l9.5-7z',
  back: 'M12 5a7 7 0 1 1-6.6 4.7M5 4v5h5',
  fwd: 'M12 5a7 7 0 1 0 6.6 4.7M19 4v5h-5',
  shot: 'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M9 12h6M12 9v6',
  note: 'M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  success: 'M5 12.5l4.5 4.5L19 7.5',
  error: 'M7 7l10 10M17 7L7 17',
  warning: 'M12 7v6M12 16.5v.5',
  info: 'M12 11v6M12 7.5v.5',
  timer: 'M12 8v5l3 2M9 2h6M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zM12 15v2',
  clip: 'M9 4h6v3H9zM8 5.5H6.5A1.5 1.5 0 0 0 5 7v12.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V7a1.5 1.5 0 0 0-1.5-1.5H16M9 13l2 2 4-4',
};

function Eq({ paused }) {
  return <span className={`eq${paused ? ' paused' : ''}`}><i /><i /><i /><i /></span>;
}

function Art({ m, big }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [m.art, m.favicon]);
  const src = !broken && (m.art || m.favicon);
  return (
    <span className={`art${big ? ' big' : ''}${m.art && !broken ? '' : ' fav'}`}>
      {src ? <img src={src} alt="" onError={() => setBroken(true)} /> : <Icon d={I.note} />}
    </span>
  );
}

function Media({ m }) {
  const act = (a) => (e) => { e.stopPropagation(); api.media(m.id, a); };
  const pct = m.duration ? Math.min(100, (m.time / m.duration) * 100) : 0;
  return (
    <>
      <div className="layer mini">
        <Art m={m} />
        <span className="mt">{m.title}</span>
        <Eq paused={m.paused} />
      </div>
      <div className="layer full">
        <div className="row">
          <button className="go" onClick={act('open')} title="Go to tab">
            <Art m={m} big />
            <span className="meta"><b>{m.title}</b><span>{m.artist}</span></span>
          </button>
          <button className="snap" onClick={(e) => { e.stopPropagation(); api.screenshot(); }} title="Screenshot an area">
            <Icon d={I.shot} />
          </button>
        </div>
        {m.duration > 0 && (
          <div className="bar">
            <span>{fmt(m.time)}</span>
            <div className="track"><i style={{ width: `${pct}%` }} /></div>
            <span>{fmt(m.duration)}</span>
          </div>
        )}
        <div className="ctl">
          <button onClick={act('prev')} title="Previous"><Icon d={I.prev} fill /></button>
          <button onClick={act('back')} title="Back 10s"><Icon d={I.back} /></button>
          <button className="pp" onClick={act('toggle')} title={m.paused ? 'Play' : 'Pause'}>
            <Icon d={m.paused ? I.play : I.pause} fill />
          </button>
          <button onClick={act('forward')} title="Forward 10s"><Icon d={I.fwd} /></button>
          <button onClick={act('next')} title="Next"><Icon d={I.next} fill /></button>
        </div>
      </div>
    </>
  );
}

function Note({ t, innerRef, onButton }) {
  const kind = t.lock ? 'lock' : t.clip ? 'clip' : I[t.type] ? t.type : 'info';
  return (
    <div className="layer note">
      <div ref={innerRef} className="note-in" key={t.key}>
        <div className="nhead">
          <span className={`badge ${kind}`}><Icon d={I[kind]} /></span>
          <span className="ntext">
            <b>{t.title}</b>
            {t.description && !t.clip?.img && <span>{t.description}</span>}
          </span>
          {t.button && <button className="nbtn" onClick={onButton}>{t.button.title}</button>}
        </div>
        {t.clip?.text && <div className="clip-text">{t.clip.text}</div>}
        {t.clip?.img && (
          <div className="clip-shot">
            <img src={t.clip.img} alt="" />
            {t.description && <span>{t.description}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

// Class countdown: only when nothing plays.
function School({ s, now }) {
  const left = Math.max(0, s.seconds - (now - s.at) / 1000);
  const mins = Math.ceil(left / 60);
  const span = s.state === 'in' && s.progress < 1 ? (s.seconds / (1 - s.progress)) : 0;
  const pct = span ? Math.min(100, (1 - left / span) * 100) : 0;
  return (
    <div className="layer school-l">
      <span className="sdot" style={{ background: s.color || '#a78bfa' }}>{s.dayLabel}</span>
      <span className="mt">{s.state === 'in' ? s.name : `${s.name} next`}</span>
      <span className="sleft">{mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`}</span>
      {s.state === 'in' && <i className="sbar" style={{ width: `${pct}%` }} />}
    </div>
  );
}

const clock = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
const mmss = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const greeting = (d) => { const h = d.getHours(); return h < 5 ? 'Up late?' : h < 12 ? 'Good morning!' : h < 17 ? 'Good afternoon!' : h < 21 ? 'Good evening!' : 'Almost bedtime!'; };

// A soft two-note chime for the end of a focus timer (made here, no sound files).
function chime() {
  try {
    const ac = new AudioContext();
    [[660, 0], [880, 0.18]].forEach(([f, at]) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, ac.currentTime + at);
      g.gain.linearRampToValueAtTime(0.12, ac.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + at + 0.6);
      o.connect(g).connect(ac.destination);
      o.start(ac.currentTime + at); o.stop(ac.currentTime + at + 0.65);
    });
    setTimeout(() => ac.close(), 1200);
  } catch { /* no audio */ }
}

// The buddy: always there when nothing else is.
function Buddy({ now, timerEnd, talking, onTalk, look }) {
  const left = timerEnd ? timerEnd - now : 0;
  return (
    <div className="layer buddy-l">
      <EyeTracker size={24} shape={look.shape} eyes={look.eyes} eyeScale={1.25} follow={70} bounce={30} external reach={320} onTalk={onTalk} />
      {!talking && (timerEnd
        ? <span className="bt timer"><Icon d={I.timer} />{mmss(left)}</span>
        : <span className="bt">{clock(new Date(now))}</span>)}
    </div>
  );
}

// Hovered or clicked: the buddy's home card.
function Home({ now, school, timerEnd, startTimer, stopTimer, breakIn, innerRef, look }) {
  const d = new Date(now);
  return (
    <div className="layer home-l">
      <div ref={innerRef} className="home-in">
        <div className="hrow">
          <EyeTracker size={40} shape={look.shape} eyes={look.eyes} eyeScale={1.2} follow={70} bounce={30} external reach={320} />
          <div className="hhead">
            <b>{greeting(d)}</b>
            <span>{d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</span>
          </div>
          <button className="snap" onClick={(e) => { e.stopPropagation(); api.screenshot(); }} title="Screenshot an area (Ctrl+Shift+X)"><Icon d={I.shot} /></button>
        </div>
        {school?.summary && <div className="hline"><span className="hdot" style={{ background: school.color || '#a78bfa' }} />{school.summary}</div>}
        <div className="hfocus">
          <span className="hlabel"><Icon d={I.timer} />Focus timer</span>
          {timerEnd ? (
            <>
              <span className="hcount">{mmss(timerEnd - now)}</span>
              <button className="chip on" onClick={(e) => { e.stopPropagation(); stopTimer(); }}>Stop</button>
            </>
          ) : [5, 15, 25].map((m) => (
            <button key={m} className="chip" onClick={(e) => { e.stopPropagation(); startTimer(m); }}>{m} min</button>
          ))}
        </div>
        {breakIn != null && <div className="hfoot">Next stretch break in {breakIn} min</div>}
      </div>
    </div>
  );
}

function App() {
  const [media, setMedia] = useState(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(null);
  const [noteH, setNoteH] = useState(48);
  const [homeH, setHomeH] = useState(150);
  const [sch, setSch] = useState(null);
  const [cfg, setCfg] = useState({ buddy: true });
  const [now, setNow] = useState(Date.now());
  const [timerEnd, setTimerEnd] = useState(0);
  const [talking, setTalking] = useState(false);
  const noteRef = useRef(null);
  const homeRef = useRef(null);
  const timer = useRef(0);
  const leave = useRef(0);
  const sent = useRef('0x0');
  const shrink = useRef(0);
  const lastNote = useRef(null); // kept on screen while the shape shrinks back

  const startNoteTimer = (ms) => { clearTimeout(timer.current); timer.current = setTimeout(() => setNote(null), ms); };
  const showNote = (t) => {
    const duration = t.duration ?? (t.button ? 6000 : 3500);
    setNote({ ...t, key: Math.random(), duration });
    startNoteTimer(duration);
  };

  useEffect(() => {
    api.onMedia((m) => { setMedia(m); if (!m) setOpen(false); });
    api.onSchool((v) => setSch(v));
    api.onConfig((c) => setCfg(c));
    api.onToast(showNote);
    // the pointer over the page, relayed by the browser, for the buddy's eyes
    api.onPointer((x, y) => window.dispatchEvent(new CustomEvent('drift-pointer', { detail: x == null ? null : { x, y } })));
  }, []);

  // one clock for the time, the countdowns and the focus timer
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), timerEnd ? 1000 : 5000);
    return () => clearInterval(id);
  }, [timerEnd]);
  useEffect(() => {
    if (!timerEnd || now < timerEnd) return;
    setTimerEnd(0);
    chime();
    showNote({ type: 'success', title: 'Time\'s up! Great focus 🎉', description: 'Take a little break: stretch, get some water, look out the window.', duration: 9000 });
  }, [now, timerEnd]);

  // Fit the shape to the note's and the home card's content (late images included).
  const fitTo = (ref, set, on) => () => {
    const el = ref.current;
    if (!on || !el) return undefined;
    const fit = () => set(Math.ceil(el.getBoundingClientRect().height));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  };
  useLayoutEffect(fitTo(noteRef, setNoteH, note), [note]);

  const pill = sch?.pill;
  const schoolOn = pill && pill.seconds - (now - pill.at) / 1000 > 0;
  if (note) lastNote.current = note;
  const state = note ? 'note'
    : media ? (open ? 'open' : 'pill')
      : schoolOn ? 'school'
        : cfg.buddy ? (open ? 'home' : talking ? 'talk' : 'buddy')
          : 'none';
  useLayoutEffect(fitTo(homeRef, setHomeH, state === 'home'), [state]);
  const [bw, bh] = state === 'note' ? [NOTE_W, noteH] : state === 'home' ? [BOX.home[0], homeH] : BOX[state] || [120, 36];
  const [padX, padY] = ['note', 'open', 'home'].includes(state) ? PAD.big : PAD.small;

  // Size the view: grow at once, shrink once the morph has finished.
  useEffect(() => {
    const w = state === 'none' ? 0 : bw + padX;
    const h = state === 'none' ? 0 : bh + padY;
    const key = `${w}x${h}`;
    clearTimeout(shrink.current);
    if (key === sent.current) return;
    const [pw, ph] = sent.current.split('x').map(Number);
    const send = () => { sent.current = key; api.size(w, h); };
    if (w >= pw && h >= ph) send();
    else shrink.current = setTimeout(send, state === 'none' ? 420 : 560);
  }, [state, bw, bh, padX, padY]);

  // Hovering opens the card after a short pause, so moving the cursor across the top of
  // the page doesn't pop it open over what you were about to click.
  const hover = useRef(0);
  const enter = () => {
    clearTimeout(leave.current);
    clearTimeout(hover.current);
    if (note) clearTimeout(timer.current); // reading it: keep it up
    else if (media || (cfg.buddy && !schoolOn)) hover.current = setTimeout(() => setOpen(true), open ? 0 : 350);
  };
  const exit = () => {
    clearTimeout(hover.current);
    leave.current = setTimeout(() => setOpen(false), 260);
    if (note) startNoteTimer(1600);
  };
  const radius = state === 'open' || state === 'home' ? 26 : state === 'note' ? 22 : 18;
  // The buddy's look from Settings; the eyes are dark on a light body and light on a dark one.
  const body = /^#[0-9a-f]{6}$/i.test(cfg.color || '') ? cfg.color : '#f3f2f8';
  const lum = (() => { const n = parseInt(body.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; })();
  const look = { shape: cfg.shape || 'Ball', eyes: cfg.eyes || 'Slant' };
  const tone = { '--buddy-body': body, '--buddy-eye': lum > 0.55 ? '#0b0a0f' : '#ffffff' };
  const breakIn = cfg.breakAt ? Math.max(1, Math.round((cfg.breakAt - now) / 60000)) : null;

  return (
    <>
    {/* a soft colored glow under the shape, fully faded out inside the view's margin */}
    <div className={`glow ${state}${cfg.glow === false ? ' off' : ''}`} style={{ width: Math.max(0, bw - 8), height: Math.max(0, bh - 8), borderRadius: radius }} />
    <div
      className={`island ${state}`}
      style={{ width: bw, height: bh, borderRadius: radius, ...tone }}
      onMouseEnter={enter}
      onMouseLeave={exit}
      onClick={() => { if (state === 'pill' || state === 'buddy') setOpen(true); }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (state === 'pill' || state === 'open') api.hideMedia();
        else if (state === 'buddy' || state === 'home') api.hideBuddy();
      }}
    >
      {media && <Media m={media} />}
      {schoolOn && !media && <School s={pill} now={now} />}
      {cfg.buddy && !media && !schoolOn && (
        <>
          <Buddy look={look} now={now} timerEnd={timerEnd} talking={talking} onTalk={(v) => { if (v) clearTimeout(hover.current); setTalking(v); }} />
          {state === 'home' && (
            <Home
              look={look} now={now} school={sch} timerEnd={timerEnd} breakIn={breakIn} innerRef={homeRef}
              startTimer={(m) => { setTimerEnd(Date.now() + m * 60000); setNow(Date.now()); }}
              stopTimer={() => setTimerEnd(0)}
            />
          )}
        </>
      )}
      {(note || lastNote.current) && (
        <Note
          t={note || lastNote.current}
          innerRef={noteRef}
          onButton={(e) => { e.stopPropagation(); if (note?.button) api.action(note.button.id); setNote(null); }}
        />
      )}
    </div>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
