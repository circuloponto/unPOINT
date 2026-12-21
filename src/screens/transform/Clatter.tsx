/**
 * Clatter: a stereo port of the BEAST Clatter multi-sample gesture generator (BEASTtools v1.0, GPL-3.0-or-later,
 * modified version: see NOTICE.md). Two banks of library sounds (P and Q), a scrub field that triggers sounds as the
 * pointer moves (random / drunk / counter / tiles), a metronome, buffer range, transposition range, and a Copycat
 * that records the gesture (which sounds, in what rhythm) and plays it back alone or together with new gestures.
 */
import { useEffect, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

type Mode = 'random' | 'drunk' | 'counter' | 'tiles' | 'off';
type Copy = 'idle' | 'read' | 'readplay' | 'play';
interface Ev { dt: number; bank: 'P' | 'Q'; i: number; rate: number; pan: number; gain: number }

export function ClatterView() {
  const setView = useApp((s) => s.setView);
  const sounds = useApp((s) => s.sounds);
  const selected = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [bankP, setBankP] = useState<string[]>([]);
  const [bankQ, setBankQ] = useState<string[]>([]);
  const [bank, setBank] = useState<'P' | 'Q'>('P');
  const [mode, setMode] = useState<Mode>('random');
  const [rangeSize, setRangeSize] = useState(100);
  const [rangeCentre, setRangeCentre] = useState(50);
  const [jump, setJump] = useState(3);
  const [step, setStep] = useState(24);
  const [octaves, setOctaves] = useState(0);
  const [spread, setSpread] = useState(80);
  const [metro, setMetro] = useState(false);
  const [bpm, setBpm] = useState(120);
  const [div, setDiv] = useState(2);
  const [copy, setCopy] = useState<Copy>('idle');
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [lit, setLit] = useState(-1);
  const bufs = useRef(new Map<string, AudioBuffer>());
  const tape = useRef<Ev[]>([]);
  const lastT = useRef(0);
  const pos = useRef(0);
  const lastPt = useRef<{ x: number; y: number } | null>(null);
  const acc = useRef(0);
  const rec = useRef<TapRecorder | null>(null);
  const L = useRef({ bankP, bankQ, bank, mode, rangeSize, rangeCentre, jump, step, octaves, spread, copy });
  L.current = { bankP, bankQ, bank, mode, rangeSize, rangeCentre, jump, step, octaves, spread, copy };

  const nameOf = (id: string) => sounds.find((s) => s.id === id)?.name ?? id;
  const bankIds = (b: 'P' | 'Q') => (b === 'P' ? L.current.bankP : L.current.bankQ);

  useEffect(() => {
    let dead = false;
    for (const id of [...bankP, ...bankQ]) if (!bufs.current.has(id)) void getBuffer(id).then((b) => { if (!dead && b) bufs.current.set(id, b); });
    return () => { dead = true; };
  }, [bankP, bankQ]);

  const play = async (b: 'P' | 'Q', i: number, rate: number, pan: number, gain: number, record = true) => {
    const ids = bankIds(b);
    const id = ids[i];
    const buf = id ? bufs.current.get(id) : undefined;
    if (!buf) return;
    const ctx = await engine.ensure();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    const t = ctx.currentTime + 0.003;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    src.connect(g).connect(p).connect(engine.input ?? ctx.destination);
    src.start(t);
    src.onended = () => { src.disconnect(); g.disconnect(); p.disconnect(); };
    if (record && (L.current.copy === 'read' || L.current.copy === 'readplay')) {
      const now = performance.now();
      tape.current.push({ dt: tape.current.length ? now - lastT.current : 0, bank: b, i, rate, pan, gain });
      lastT.current = now;
    }
  };

  /** the range of the bank the random / drunk / counter modes may use */
  const rangeOf = (n: number) => {
    const size = Math.max(1, Math.round((L.current.rangeSize / 100) * n));
    const lo = Math.max(0, Math.min(n - size, Math.round((L.current.rangeCentre / 100) * n - size / 2)));
    return [lo, lo + size - 1] as const;
  };

  const trigger = (x: number, y: number, tiles?: number) => {
    const l = L.current;
    const ids = bankIds(l.bank);
    const n = ids.length;
    if (!n) return;
    let i: number;
    if (l.mode === 'tiles' && tiles !== undefined) i = tiles;
    else {
      const [lo, hi] = rangeOf(n);
      if (l.mode === 'random') i = lo + Math.floor(Math.random() * (hi - lo + 1));
      else if (l.mode === 'drunk') { pos.current = Math.max(lo, Math.min(hi, (pos.current || lo) + Math.round((Math.random() * 2 - 1) * l.jump))); i = pos.current; }
      else { pos.current = pos.current + 1 > hi || pos.current + 1 < lo ? lo : pos.current + 1; i = pos.current; }
    }
    const rate = Math.pow(2, (Math.random() * 2 - 1) * l.octaves);
    const pan = Math.max(-1, Math.min(1, (x * 2 - 1) * (l.spread / 100)));
    void play(l.bank, i, rate, pan, 0.4 + 0.6 * (1 - y));
    setLit(i);
    window.setTimeout(() => setLit(-1), 90);
  };

  const field = useRef<HTMLDivElement>(null);
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    const l = L.current;
    if (l.mode === 'off' || l.mode === 'tiles') return;
    const prev = lastPt.current;
    lastPt.current = { x: e.clientX, y: e.clientY };
    if (!prev) return;
    acc.current += Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
    if (acc.current >= l.step) { acc.current = 0; trigger(x, y); }
  };
  const tileDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const l = L.current;
    if (l.mode !== 'tiles') return;
    const n = bankIds(l.bank).length;
    if (!n) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const i = Math.floor(y * rows) * cols + Math.floor(x * cols);
    if (i < n) trigger(x, y, i);
  };
  const tileMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const l = L.current;
    if (l.mode !== 'tiles') return move(e);
    const n = bankIds(l.bank).length;
    if (!n) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const i = Math.floor(y * rows) * cols + Math.floor(x * cols);
    if (i < n && i !== lit && x >= 0 && x <= 1 && y >= 0 && y <= 1) trigger(x, y, i);
  };

  // metronome
  useEffect(() => {
    if (!metro) return;
    const per = 60000 / bpm / div;
    const id = window.setInterval(() => { if (L.current.mode !== 'tiles' && L.current.mode !== 'off') trigger(Math.random(), Math.random()); }, per);
    return () => window.clearInterval(id);
  }, [metro, bpm, div]); // eslint-disable-line react-hooks/exhaustive-deps

  // copycat playback
  useEffect(() => {
    if (copy !== 'readplay' && copy !== 'play') return;
    let dead = false;
    let timer = 0;
    let k = 0;
    const next = () => {
      if (dead || !tape.current.length) return;
      const ev = tape.current[k % tape.current.length];
      void play(ev.bank, ev.i, ev.rate, ev.pan, ev.gain, false);
      k++;
      const dt = tape.current[k % tape.current.length].dt || 120;
      timer = window.setTimeout(next, Math.max(5, k % tape.current.length === 0 ? 400 : dt));
    };
    timer = window.setTimeout(next, 50);
    return () => { dead = true; window.clearTimeout(timer); };
  }, [copy]); // eslint-disable-line react-hooks/exhaustive-deps

  // the BEAST key commands: u i o p = mode, , . = bank, a s d f q = copycat
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT') return;
      const k = e.key.toLowerCase();
      if (k === 'u') setMode('random');
      else if (k === 'i') setMode('drunk');
      else if (k === 'o') setMode('counter');
      else if (k === 'p') setMode('tiles');
      else if (k === ',') setBank('P');
      else if (k === '.') setBank('Q');
      else if (k === 'a') setCopy('read');
      else if (k === 's') setCopy('readplay');
      else if (k === 'd') setCopy('play');
      else if (k === 'f') setCopy('idle');
      else if (k === 'q') { tape.current = []; setCopy('idle'); }
    };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  }, []);

  const addSel = (to: 'P' | 'Q') => { if (selected) (to === 'P' ? setBankP : setBankQ)((b) => (b.includes(selected.id) ? b : [...b, selected.id])); };
  const addAll = (to: 'P' | 'Q') => {
    const ids = sounds.filter((s) => !selected || s.kind === selected.kind).slice(0, 400).map((s) => s.id);
    (to === 'P' ? setBankP : setBankQ)((b) => [...new Set([...b, ...ids])]);
  };

  const toggleRec = async () => {
    if (!recording) {
      await engine.ensure();
      if (!engine.heard) return;
      rec.current = new TapRecorder();
      await rec.current.start(engine.heard);
      setRecording(true);
      return;
    }
    const take = rec.current?.stop();
    rec.current = null;
    setRecording(false);
    if (!take) { setMsg({ text: 'nothing was recorded', error: true }); return; }
    const first = sounds.find((s) => s.id === (bankP[0] ?? bankQ[0]));
    const s = await addRendered({ channels: take.channels, sampleRate: take.sampleRate, name: `${first?.name ?? 'clatter'}_clatter`, parents: [...bankP, ...bankQ].slice(0, 8), tags: first ? [...first.tags] : [], recipe: [{ module: 'Clatter (played)', params: { mode, octaves, bpm, div } }] });
    useApp.getState().setLibraryTab('TRANSF');
    setMsg({ text: `saved ${s.name} to the library` });
  };

  const ids = bank === 'P' ? bankP : bankQ;
  const cols = Math.ceil(Math.sqrt(Math.max(1, ids.length)));
  const rows = Math.ceil(Math.max(1, ids.length) / cols);
  return (
    <ScreenFrame
      title="Clatter"
      subtitle="BEAST · multi-sample gesture generator"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button active={bank === 'P'} onClick={() => setBank('P')}>Bank P ( , )</Button>
            <Button active={bank === 'Q'} onClick={() => setBank('Q')}>Bank Q ( . )</Button>
            <Button active={recording} onClick={toggleRec}>{recording ? '■ Stop · save to library' : '● Record performance → library'}</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Fill a bank with sounds from the library, then move the pointer over the field: sounds are triggered as you move. Modes: u random, i drunk (wanders by a few sounds), o counter (in load order), p tiles (each sound has a tile that sounds when the pointer enters it). Left to right in the field pans the sound, top to bottom lowers its loudness. Copycat records what you do and plays it back: a records quietly, s records while playing, d plays the recording, f stops, q forgets it.
          </span>
          <div
            ref={field}
            onPointerMove={tileMove}
            onPointerDown={tileDown}
            onPointerLeave={() => { lastPt.current = null; }}
            style={{ position: 'relative', height: 300, border: '1px solid var(--line-strong)', background: '#0a0a0a', display: 'grid', gridTemplateColumns: mode === 'tiles' ? `repeat(${cols}, 1fr)` : '1fr', gridTemplateRows: mode === 'tiles' ? `repeat(${rows}, 1fr)` : '1fr', touchAction: 'none', cursor: mode === 'off' ? 'default' : 'crosshair' }}
          >
            {mode === 'tiles' ? (
              ids.map((id, i) => (
                <div key={id} style={{ border: '1px solid #222', background: lit === i ? 'var(--accent)' : 'transparent', color: lit === i ? '#000' : 'var(--text)', fontSize: 10, overflow: 'hidden', padding: 3, pointerEvents: 'none' }}>{nameOf(id)}</div>
              ))
            ) : (
              <div style={{ alignSelf: 'center', justifySelf: 'center', color: 'var(--muted, #777)', pointerEvents: 'none' }}>{mode === 'off' ? 'scrub field off' : `scrub field · ${mode}${lit >= 0 ? ` · ${nameOf(ids[lit] ?? '')}` : ''}`}</div>
            )}
          </div>
          <Panel title={`Bank ${bank} · ${ids.length} sounds`} aside={<span className="label">{bankP.length} in P · {bankQ.length} in Q</span>}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button small onClick={() => addSel(bank)} title="adds the sound selected in the library to the shown bank">+ selected sound</Button>
              <Button small onClick={() => addAll(bank)} title="adds the sounds of the selected sound's kind (up to 400)">+ all of the same kind</Button>
              <Button small onClick={() => (bank === 'P' ? setBankP([]) : setBankQ([]))}>Clear bank</Button>
            </div>
            <div style={{ maxHeight: 110, overflow: 'auto', fontSize: 12, lineHeight: 1.5 }}>{ids.map((id) => nameOf(id)).join(' · ') || 'empty: select a sound in the library and press "+ selected sound"'}</div>
          </Panel>
          <Panel title="Scrubscreen">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Mode</span>
              <Select value={mode} onChange={(v) => setMode(v as Mode)} options={[{ value: 'random', label: 'random (u)' }, { value: 'drunk', label: 'drunk (i)' }, { value: 'counter', label: 'counter (o)' }, { value: 'tiles', label: 'tiles (p)' }, { value: 'off', label: 'off' }]} />
            </div>
            <Slider label="Pointer distance per trigger" value={step} min={4} max={200} step={1} format={(v) => `${v} px`} onChange={setStep} />
            <Slider label="Buffer range: size" value={rangeSize} min={1} max={100} step={1} format={(v) => `${v}% of the bank`} onChange={setRangeSize} />
            <Slider label="Buffer range: centre" value={rangeCentre} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setRangeCentre} />
            <Slider label="Drunk jump size" value={jump} min={1} max={50} step={1} format={(v) => `±${v}`} onChange={setJump} />
            <Slider label="Transposition range" value={octaves} min={0} max={2} step={0.05} format={(v) => `±${v} oct`} onChange={setOctaves} />
            <Slider label="Pan spread" value={spread} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setSpread} />
          </Panel>
          <Panel title="Metronome">
            <Button active={metro} onClick={() => setMetro(!metro)}>{metro ? 'Metronome on' : 'Metronome off'}</Button>
            <Slider label="Tempo" value={bpm} min={20} max={240} step={1} format={(v) => `${v} bpm`} onChange={setBpm} />
            <Slider label="Beat division" value={div} min={1} max={4} step={1} format={(v) => `×${v}`} onChange={setDiv} />
          </Panel>
          <Panel title="Copycat" aside={<span className="label">{copy} · {tape.current.length} events</span>}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button small active={copy === 'read'} onClick={() => setCopy('read')}>a · read only</Button>
              <Button small active={copy === 'readplay'} onClick={() => setCopy('readplay')}>s · read and play back</Button>
              <Button small active={copy === 'play'} onClick={() => setCopy('play')}>d · play back</Button>
              <Button small onClick={() => setCopy('idle')}>f · off</Button>
              <Button small onClick={() => { tape.current = []; setCopy('idle'); }}>q · forget</Button>
            </div>
          </Panel>
        </>
      }
    />
  );
}
