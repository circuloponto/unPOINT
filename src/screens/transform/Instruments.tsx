/**
 * Three more instruments that open as their own views of Transform:
 *  - Phonogène keyboard: the selected sound played at pitch from the computer keyboard, the screen keys or a MIDI keyboard
 *  - Micromontage: a step grid of tiny particles taken from positions in the sound, auditioned and committed to the library
 *  - Waveset panel: a waveset-length map of the sound with the waveset operations on it, preview and commit
 */
import { fxIn, viewId } from '../../audio/fxChannel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { moduleById } from '../../dsp/modules';
import { bufferToAudio, getAudio } from '../../dsp/render';
import type { Audio, Channels, ParamDef, Values } from '../../dsp/types';
import { cubic } from '../../dsp/util';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

type Msg = { text: string; error?: boolean } | null;
const MessageLine = ({ m }: { m: Msg }) => (m ? <div style={{ color: m.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{m.text}</div> : null);

/** plays raw channels once through the engine's master chain */
async function playChannels(ch: Channels, sr: number): Promise<AudioBufferSourceNode> {
  const ctx = await engine.ensure();
  const buf = ctx.createBuffer(ch.length, ch[0].length, sr);
  ch.forEach((d, c) => buf.copyToChannel(d as Float32Array<ArrayBuffer>, c));
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(fxIn(viewId(), ctx));
  src.start();
  return src;
}

// ------------------------------------------------------------------ Phonogène

const KEYS = 'awsedftgyhujkolp';
const WHITE = new Set([0, 2, 4, 5, 7, 9, 11]);

export function PhonogeneView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [buf, setBuf] = useState<AudioBuffer | null>(null);
  const [octave, setOctave] = useState(0);
  const [loop, setLoop] = useState(true);
  const [reverse, setReverse] = useState(false);
  const [rel, setRel] = useState(120);
  const [start, setStart] = useState(0);
  const [midiOn, setMidiOn] = useState(false);
  const [down, setDown] = useState<number[]>([]);
  const voices = useRef(new Map<number, { src: AudioBufferSourceNode; g: GainNode }>());
  const rev = useRef<AudioBuffer | null>(null);
  const live = useRef({ buf, loop, reverse, rel, start, octave });
  live.current = { buf, loop, reverse, rel, start, octave };

  useEffect(() => {
    let dead = false;
    rev.current = null;
    if (!sound) { setBuf(null); return; }
    void getBuffer(sound.id).then((b) => { if (!dead) setBuf(b); });
    return () => { dead = true; };
  }, [sound?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const noteOn = async (note: number) => {
    const L = live.current;
    if (!L.buf || voices.current.has(note)) return;
    const ctx = await engine.ensure();
    let b = L.buf;
    if (L.reverse) {
      if (!rev.current || rev.current.length !== b.length) {
        const r = ctx.createBuffer(b.numberOfChannels, b.length, b.sampleRate);
        for (let c = 0; c < b.numberOfChannels; c++) r.copyToChannel(Float32Array.from(b.getChannelData(c)).reverse() as Float32Array<ArrayBuffer>, c);
        rev.current = r;
      }
      b = rev.current;
    }
    const src = ctx.createBufferSource();
    src.buffer = b;
    src.loop = L.loop;
    src.playbackRate.value = Math.pow(2, (note - 60 + L.octave * 12) / 12);
    const g = ctx.createGain();
    g.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
    g.gain.setValueAtTime(0, ctx.currentTime);
    g.gain.linearRampToValueAtTime(0.5, ctx.currentTime + 0.01);
    src.connect(g).connect(fxIn('phono', ctx));
    src.start(0, (L.start / 100) * b.duration);
    src.onended = () => { if (voices.current.get(note)?.src === src) voices.current.delete(note); setDown((d) => d.filter((n) => n !== note)); };
    voices.current.set(note, { src, g });
    setDown((d) => [...d, note]);
  };
  const noteOff = async (note: number) => {
    const v = voices.current.get(note);
    if (!v) return;
    const ctx = await engine.ensure();
    const r = live.current.rel / 1000;
    v.g.gain.cancelScheduledValues(ctx.currentTime);
    v.g.gain.setValueAtTime(v.g.gain.value, ctx.currentTime);
    v.g.gain.linearRampToValueAtTime(0, ctx.currentTime + r);
    v.src.stop(ctx.currentTime + r + 0.02);
    voices.current.delete(note);
    setDown((d) => d.filter((n) => n !== note));
  };

  useEffect(() => {
    const dn = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') return;
      const i = KEYS.indexOf(e.key.toLowerCase());
      if (i >= 0) { e.preventDefault(); void noteOn(60 + i); }
    };
    const up = (e: KeyboardEvent) => { const i = KEYS.indexOf(e.key.toLowerCase()); if (i >= 0) void noteOff(60 + i); };
    window.addEventListener('keydown', dn);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', dn); window.removeEventListener('keyup', up); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { voices.current.forEach((v) => { try { v.src.stop(); } catch { /* already stopped */ } }); voices.current.clear(); }, []);

  const enableMidi = async () => {
    if (!('requestMIDIAccess' in navigator)) return;
    try {
      const access = await navigator.requestMIDIAccess();
      const handler = (e: MIDIMessageEvent) => {
        const d = e.data;
        if (!d || d.length < 3) return;
        const cmd = d[0] & 0xf0;
        if (cmd === 0x90 && d[2] > 0) void noteOn(d[1]);
        else if (cmd === 0x80 || (cmd === 0x90 && d[2] === 0)) void noteOff(d[1]);
      };
      const attach = () => access.inputs.forEach((i) => (i.onmidimessage = handler));
      attach();
      access.onstatechange = attach;
      setMidiOn(true);
    } catch { setMidiOn(false); }
  };

  const notes = Array.from({ length: 25 }, (_, i) => 48 + i);
  return (
    <ScreenFrame
      title="Phonogène"
      subtitle="instrument · the sound played from a keyboard"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button active={loop} onClick={() => setLoop(!loop)} title="hold a key and the sound repeats for as long as you hold it">Loop {loop ? 'on' : 'off'}</Button>
            <Button active={reverse} onClick={() => setReverse(!reverse)} title="play the sound backwards">Reverse {reverse ? 'on' : 'off'}</Button>
            <Button active={midiOn} onClick={enableMidi} title="listen to a connected MIDI keyboard (middle C plays the sound at its original speed)">{midiOn ? 'MIDI listening' : 'Use MIDI keyboard'}</Button>
          </div>
          {!sound && <div className="placeholder">pick a sound from the library: it becomes the instrument</div>}
          {sound && (
            <>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
                Each key plays <b>{sound.name}</b> at a different speed, like a tape keyboard: middle C (key “a”) is the original speed, each step up is a semitone, so pitch and duration change together. Keys: a w s e d f t g y h u j k o l p. Everything goes through the limiter. To keep a performance, play it into the Collect screen's recorder.
              </span>
              <div style={{ display: 'flex', position: 'relative', height: 150, userSelect: 'none' }}>
                {notes.filter((n) => WHITE.has(n % 12)).map((n) => (
                  <div
                    key={n}
                    onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); void noteOn(n); }}
                    onPointerUp={() => void noteOff(n)}
                    onPointerLeave={() => void noteOff(n)}
                    style={{ flex: 1, border: '1px solid var(--line-strong)', background: down.includes(n) ? 'var(--accent)' : 'var(--text)', color: '#000', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', fontSize: 10, paddingBottom: 4, cursor: 'pointer' }}
                  >
                    {n === 60 ? 'C·1×' : KEYS[n - 60] ?? ''}
                  </div>
                ))}
                {notes.filter((n) => !WHITE.has(n % 12)).map((n) => {
                  const whites = notes.filter((x) => WHITE.has(x % 12));
                  const left = (whites.filter((x) => x < n).length / whites.length) * 100;
                  return (
                    <div
                      key={n}
                      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); void noteOn(n); }}
                      onPointerUp={() => void noteOff(n)}
                      onPointerLeave={() => void noteOff(n)}
                      style={{ position: 'absolute', top: 0, height: '60%', left: `${left - 1.7}%`, width: `${100 / whites.length * 0.6}%`, background: down.includes(n) ? 'var(--accent)' : '#111', border: '1px solid var(--line-strong)', cursor: 'pointer', color: 'var(--text)', fontSize: 9, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}
                    >
                      {KEYS[n - 60] ?? ''}
                    </div>
                  );
                })}
              </div>
              <Panel title="Keyboard">
                <Slider label="Octave" value={octave} min={-3} max={3} step={1} format={(v) => (v > 0 ? `+${v}` : `${v}`)} onChange={setOctave} />
                <Slider label="Start point in the sound" value={start} min={0} max={95} step={1} format={(v) => `${v}%`} onChange={setStart} />
                <Slider label="Release" value={rel} min={5} max={2000} step={5} format={(v) => `${v} ms`} onChange={setRel} />
              </Panel>
            </>
          )}
        </>
      }
    />
  );
}

// ------------------------------------------------------------------ Micromontage

interface Cell { on: boolean; pitch: number; level: number }
const ROWS = 8;
const emptyGrid = (steps: number): Cell[][] => Array.from({ length: ROWS }, () => Array.from({ length: steps }, () => ({ on: false, pitch: 0, level: 0.8 })));

function renderMicro(a: Audio, grid: Cell[][], stepMs: number, partMs: number, shuffle: number): Audio {
  const steps = grid[0].length;
  const stepN = Math.round((stepMs / 1000) * a.sr);
  const L = Math.max(16, Math.round((partMs / 1000) * a.sr));
  const n = a.ch[0].length;
  const total = steps * stepN + L * 2;
  const out: Channels = a.ch.map(() => new Float32Array(total));
  const win = Float32Array.from({ length: L }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / L));
  grid.forEach((row, r) => {
    const from = Math.floor((r / ROWS) * Math.max(1, n - L));
    row.forEach((cell, s) => {
      if (!cell.on) return;
      const ratio = Math.pow(2, cell.pitch / 12);
      const at = s * stepN + Math.round((Math.sin((s + 1) * 12.9898 + r * 78.233) * 43758.5453 % 1) * stepN * shuffle * 0.5);
      for (let c = 0; c < out.length; c++) {
        const d = a.ch[c];
        for (let k = 0; k < L; k++) {
          const p = from + k * ratio;
          if (p >= n - 1) break;
          const dst = Math.max(0, at) + k;
          if (dst < total) out[c][dst] += cubic(d, p) * win[k] * cell.level;
        }
      }
    });
  });
  let pk = 0;
  for (const d of out) for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i]));
  const g = pk > 0.95 ? 0.9 / pk : 1;
  return { ch: out.map((d) => (g === 1 ? d : d.map((x) => x * g))), sr: a.sr };
}

export function MicromontageView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [steps, setSteps] = useState(16);
  const [grid, setGrid] = useState<Cell[][]>(() => emptyGrid(16));
  const [sel, setSel] = useState<[number, number] | null>(null);
  const [stepMs, setStepMs] = useState(120);
  const [partMs, setPartMs] = useState(90);
  const [shuffle, setShuffle] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const playing = useRef<AudioBufferSourceNode | null>(null);

  const resize = (n: number) => {
    setSteps(n);
    setGrid((g) => g.map((row) => Array.from({ length: n }, (_, i) => row[i] ?? { on: false, pitch: 0, level: 0.8 })));
  };
  const cell = sel ? grid[sel[0]][sel[1]] : null;
  const edit = (patch: Partial<Cell>) => {
    if (!sel) return;
    setGrid((g) => g.map((row, r) => row.map((c, s) => (r === sel[0] && s === sel[1] ? { ...c, ...patch } : c))));
  };
  const make = async () => {
    if (!sound) return null;
    const a = await getAudio(sound.id);
    if (!a) return null;
    return renderMicro(a, grid, stepMs, partMs, shuffle / 100);
  };
  const audition = async () => {
    if (!sound) return;
    setBusy(true);
    try {
      playing.current?.stop();
      const r = await make();
      if (r) { playing.current = await playChannels(r.ch, r.sr); setMsg({ text: `auditioning ${grid.flat().filter((c) => c.on).length} particles` }); }
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'failed', error: true }); }
    setBusy(false);
  };
  const commit = async () => {
    if (!sound) return;
    setBusy(true);
    try {
      const r = await make();
      if (r) {
        const s = await addRendered({ channels: r.ch, sampleRate: r.sr, name: `${sound.name}_micro`, parents: [sound.id], tags: [...sound.tags], recipe: [{ module: 'Micromontage', params: { steps, stepMs, partMs, shuffle } }] });
        useApp.getState().setLibraryTab('TRANSF');
        setMsg({ text: `committed ${s.name} to the library` });
      }
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'failed', error: true }); }
    setBusy(false);
  };
  const random = () => setGrid(emptyGrid(steps).map((row) => row.map((c) => ({ ...c, on: Math.random() < 0.18, pitch: [0, 0, 0, 5, 7, 12, -12][Math.floor(Math.random() * 7)] }))));

  return (
    <ScreenFrame
      title="Micromontage"
      subtitle="instrument · a grid of tiny pieces of the sound"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button primary disabled={busy || !sound} onClick={audition}>▶ Audition</Button>
            <Button disabled={busy || !sound} onClick={commit}>▸ Commit → library</Button>
            <Button onClick={random}>Scatter randomly</Button>
            <Button onClick={() => { setGrid(emptyGrid(steps)); setSel(null); }}>Clear</Button>
          </div>
          <MessageLine m={msg} />
          {!sound && <div className="placeholder">pick a sound from the library: its pieces fill the rows</div>}
          {sound && (
            <>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
                Each row takes tiny pieces from a different place in <b>{sound.name}</b> (top row = the start, bottom row = the end). Click a square to put a piece on that beat; click a lit square again to select it and give it its own pitch and level. Plays left to right, one column per step.
              </span>
              <div style={{ display: 'grid', gridTemplateColumns: `repeat(${steps}, 1fr)`, gap: 2 }}>
                {grid.map((row, r) => row.map((c, s) => (
                  <div
                    key={`${r}-${s}`}
                    onClick={() => {
                      if (!c.on) { setSel([r, s]); setGrid((g) => g.map((rr, ri) => rr.map((cc, si) => (ri === r && si === s ? { ...cc, on: true } : cc)))); }
                      else if (sel && sel[0] === r && sel[1] === s) setGrid((g) => g.map((rr, ri) => rr.map((cc, si) => (ri === r && si === s ? { ...cc, on: false } : cc))));
                      else setSel([r, s]);
                    }}
                    title={c.on ? `row ${r + 1}, step ${s + 1}: ${c.pitch} st` : 'empty'}
                    style={{ height: 26, cursor: 'pointer', border: sel && sel[0] === r && sel[1] === s ? '1px solid var(--text)' : '1px solid var(--line)', background: c.on ? 'var(--accent)' : s % 4 === 0 ? '#1a1a1a' : '#0d0d0d', opacity: c.on ? 0.35 + c.level * 0.65 : 1 }}
                  />
                )))}
              </div>
              <Panel title={cell ? `Selected piece · row ${sel![0] + 1}, step ${sel![1] + 1}` : 'Selected piece'}>
                {cell ? (
                  <>
                    <Slider label="Pitch" value={cell.pitch} min={-24} max={24} step={1} format={(v) => `${v > 0 ? '+' : ''}${v} st`} onChange={(v) => edit({ pitch: v })} />
                    <Slider label="Level" value={Math.round(cell.level * 100)} min={5} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => edit({ level: v / 100 })} />
                  </>
                ) : <span className="label">click a square</span>}
              </Panel>
              <Panel title="Grid">
                <Slider label="Steps" value={steps} min={4} max={64} step={1} onChange={resize} />
                <Slider label="Step length" value={stepMs} min={20} max={800} step={5} format={(v) => `${v} ms`} onChange={setStepMs} />
                <Slider label="Piece length" value={partMs} min={5} max={600} step={5} format={(v) => `${v} ms`} onChange={setPartMs} />
                <Slider label="Timing looseness" value={shuffle} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setShuffle} />
              </Panel>
            </>
          )}
        </>
      }
    />
  );
}

// ------------------------------------------------------------------ Waveset panel

const WS_OPS = ['ws-omit', 'ws-repeat', 'ws-reverse', 'ws-shuffle', 'ws-average', 'ws-telescope', 'ws-multiply', 'ws-divide', 'ws-filter', 'ws-stretch'];

const defaultsOf = (params: ParamDef[]): Values => Object.fromEntries(params.map((p) => [p.id, p.kind === 'curve' ? '' : (p as { def: number | string }).def]));

/** length of each waveset (in ms) found on the mono sum, merged below `minLen` samples */
function wavesetLengths(a: Audio, minLen: number): number[] {
  const n = a.ch[0].length;
  const out: number[] = [];
  let last = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (const d of a.ch) m += d[i];
    if (i > 0 && prev < 0 && m >= 0 && i - last >= minLen) { out.push(((i - last) / a.sr) * 1000); last = i; }
    prev = m;
  }
  return out;
}

export function WavesetView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [opId, setOpId] = useState('ws-omit');
  const def = moduleById(opId);
  const [vals, setVals] = useState<Values>(() => (def ? defaultsOf(def.params) : {}));
  const [src, setSrc] = useState<Audio | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const playing = useRef<AudioBufferSourceNode | null>(null);

  useEffect(() => { if (def) setVals(defaultsOf(def.params)); }, [opId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let dead = false;
    setSrc(null);
    if (sound) void getBuffer(sound.id).then((b) => { if (!dead && b) setSrc(bufferToAudio(b)); });
    return () => { dead = true; };
  }, [sound?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const minLen = typeof vals.minLen === 'number' ? vals.minLen : 8;
  const lengths = useMemo(() => (src ? wavesetLengths(src, minLen) : []), [src, minLen]);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const W = c.width;
    const H = c.height;
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg') || '#000';
    ctx.fillRect(0, 0, W, H);
    if (!lengths.length) return;
    // one column per bucket of consecutive wavesets: the bar is the mean length (taller = longer = lower pitch)
    const per = Math.max(1, lengths.length / W);
    const maxL = Math.max(...lengths);
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#00ff9c';
    for (let x = 0; x < W; x++) {
      const a = Math.floor(x * per);
      const b = Math.min(lengths.length, Math.max(a + 1, Math.floor((x + 1) * per)));
      let s = 0;
      for (let i = a; i < b; i++) s += lengths[i];
      const h = Math.max(1, ((s / (b - a)) / maxL) * H);
      ctx.fillRect(x, H - h, 1, h);
    }
  }, [lengths]);

  const run = async (commit: boolean) => {
    if (!src || !def || !sound) return;
    setBusy(true);
    try {
      playing.current?.stop();
      const out = await def.process(src, vals, { warmth: 0, getAudio });
      if (commit) {
        const s = await addRendered({ channels: out.ch, sampleRate: out.sr, name: `${sound.name}_${def.id.replace(/-/g, '_')}`, parents: [sound.id], tags: [...sound.tags], recipe: [{ module: def.name, params: vals }] });
        useApp.getState().setLibraryTab('TRANSF');
        setMsg({ text: `committed ${s.name} to the library` });
      } else {
        playing.current = await playChannels(out.ch, out.sr);
        setMsg({ text: `auditioning ${def.name}: ${(out.ch[0].length / out.sr).toFixed(2)} s` });
      }
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'failed', error: true }); }
    setBusy(false);
  };

  return (
    <ScreenFrame
      title="Waveset panel"
      subtitle="distort · wavesets of the sound, up close"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Select value={opId} onChange={setOpId} options={WS_OPS.map((id) => ({ value: id, label: moduleById(id)?.name ?? id }))} />
            <Button primary disabled={busy || !src} onClick={() => void run(false)}>▶ Audition</Button>
            <Button disabled={busy || !src} onClick={() => void run(true)}>▸ Commit → library</Button>
          </div>
          <MessageLine m={msg} />
          {!sound && <div className="placeholder">pick a sound from the library</div>}
          {sound && (
            <>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
                A waveset is the stretch of sound between two upward zero crossings. The map shows the length of every waveset from the start to the end of <b>{sound.name}</b>: tall bars are long wavesets (low sound), short bars are short ones (high or noisy). {lengths.length} wavesets found. Choose an operation, set it, then audition.
              </span>
              <canvas ref={canvas} width={900} height={110} style={{ width: '100%', height: 110, border: '1px solid var(--line-strong)' }} />
              {def && (
                <Panel title={def.name} aside={<span className="label">{def.blurb}</span>}>
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>{def.about}</span>
                  {def.params.map((p) => {
                    if (p.kind === 'num') return <Slider key={p.id} label={p.label} value={vals[p.id] as number} min={p.min} max={p.max} step={p.step} format={p.fmt} onChange={(x) => setVals((v) => ({ ...v, [p.id]: x }))} />;
                    if (p.kind === 'sel') return (
                      <div key={p.id} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <span className="label">{p.label}</span>
                        <Select value={vals[p.id] as string} options={p.options} onChange={(x) => setVals((v) => ({ ...v, [p.id]: x }))} />
                      </div>
                    );
                    return null;
                  })}
                </Panel>
              )}
            </>
          )}
        </>
      }
    />
  );
}
