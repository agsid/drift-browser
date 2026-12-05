// Drift island: one black shape at the top center of the page that morphs between
//  - a media pill while something plays (hover or click it for track info, controls
//    and the screenshot button)
//  - toasts and "Copied" notes, which grow out of the pill and shrink back into it
// The view is resized to what is showing (island:size in main.js), so the rest of the
// page stays clickable.
import { createRoot } from 'react-dom/client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './island.css';

const api = window.islandApi;
const PAD_X = 40; // room around the shape for its shadow
const PAD_Y = 28;
const BOX = { pill: [200, 36], open: [360, 140] };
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
  const kind = t.clip ? 'clip' : I[t.type] ? t.type : 'info';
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

function App() {
  const [media, setMedia] = useState(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState(null);
  const [noteH, setNoteH] = useState(48);
  const noteRef = useRef(null);
  const timer = useRef(0);
  const leave = useRef(0);
  const sent = useRef('0x0');
  const shrink = useRef(0);
  const lastNote = useRef(null); // kept on screen while the shape shrinks back

  const startTimer = (ms) => { clearTimeout(timer.current); timer.current = setTimeout(() => setNote(null), ms); };

  useEffect(() => {
    api.onMedia((m) => { setMedia(m); if (!m) setOpen(false); });
    api.onToast((t) => {
      const duration = t.duration ?? (t.button ? 6000 : 3500);
      setNote({ ...t, key: Math.random(), duration });
      startTimer(duration);
    });
  }, []);

  // Fit the shape to the note's content.
  // (a ResizeObserver, so a screenshot preview that loads late still fits)
  useLayoutEffect(() => {
    const el = noteRef.current;
    if (!note || !el) return undefined;
    const fit = () => setNoteH(Math.ceil(el.getBoundingClientRect().height));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [note]);

  if (note) lastNote.current = note;
  const state = note ? 'note' : media ? (open ? 'open' : 'pill') : 'none';
  const [bw, bh] = state === 'note' ? [NOTE_W, noteH] : BOX[state] || [120, 36];

  // Size the view: grow at once, shrink once the morph has finished.
  useEffect(() => {
    const w = state === 'none' ? 0 : bw + PAD_X;
    const h = state === 'none' ? 0 : bh + PAD_Y;
    const key = `${w}x${h}`;
    clearTimeout(shrink.current);
    if (key === sent.current) return;
    const [pw, ph] = sent.current.split('x').map(Number);
    const send = () => { sent.current = key; api.size(w, h); };
    if (w >= pw && h >= ph) send();
    else shrink.current = setTimeout(send, state === 'none' ? 420 : 560);
  }, [state, bw, bh]);

  const enter = () => {
    clearTimeout(leave.current);
    if (note) clearTimeout(timer.current); // reading it: keep it up
    else if (media) setOpen(true);
  };
  const exit = () => {
    leave.current = setTimeout(() => setOpen(false), 260);
    if (note) startTimer(1600);
  };
  const radius = state === 'open' ? 28 : state === 'note' ? 24 : 18;

  return (
    <div
      className={`island ${state}`}
      style={{ width: bw, height: bh, borderRadius: radius }}
      onMouseEnter={enter}
      onMouseLeave={exit}
      onClick={() => { if (state === 'pill') setOpen(true); }}
      onContextMenu={(e) => { e.preventDefault(); if (state === 'pill' || state === 'open') api.hideMedia(); }}
      title={state === 'pill' ? 'Right-click to hide' : undefined}
    >
      {media && <Media m={media} />}
      {(note || lastNote.current) && (
        <Note
          t={note || lastNote.current}
          innerRef={noteRef}
          onButton={(e) => { e.stopPropagation(); if (note?.button) api.action(note.button.id); setNote(null); }}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
