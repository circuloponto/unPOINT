/**
 * SoundMagic: the spectral processes after Michael Norris's SoundMagic Spectral, played live. The selected library sound
 * loops through one process at a time while its controls are moved. It plays in unPOINT's own audio, through the FX channel
 * of this screen (the dock in the corner), so more processes can follow it and takes can be recorded from there.
 * The same engine renders the effects of the SoundMagic family in the chain (src/dsp/soundmagic/engine.js).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { fxIn } from '../../audio/fxChannel';
import { Button, Select, Slider } from '../../components/ui';
import { renderSoundMagic } from '../../dsp/soundmagic/effects';
import { FX, params } from '../../dsp/soundmagic/engine';
import engineSrc from '../../dsp/soundmagic/engine.js?raw';
import { parseScale, saveScale, scaleText, show } from '../../dsp/soundmagic/scale';
import type { Values } from '../../dsp/types';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const KEY = 'unpoint.soundmagic';
/** the controls every process shares: "Surprise me" leaves them alone */
const SHARED = new Set(['fft', 'rand', 'bright', 'lo', 'hi', 'fb', 'mix', 'gain', 'scale']);
const defaults = (id: string): Values => { const q = params(id); const v: Values = {}; for (const p of q.p) v[p[0]] = p[5]; for (const s of q.s) v[s[0]] = s[2]; return v; };
interface Kept { id: string; vals: Record<string, Values> }
const read = (): Kept => {
  try { const o = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null; if (o && typeof o.id === 'string' && FX.some((f) => f.id === o.id) && o.vals && typeof o.vals === 'object') return o; } catch { /* unreadable */ }
  return { id: FX[0].id, vals: {} };
};

/** the engine file becomes the audio worklet: its export line is taken off and a processor is put around it */
const registered = new WeakMap<AudioContext, Promise<void>>();
function register(ctx: AudioContext): Promise<void> {
  let p = registered.get(ctx);
  if (!p) {
    const code = `${engineSrc.replace(/^export\s*\{[^}]*\};?\s*$/m, '')}
registerProcessor('soundmagic', class extends AudioWorkletProcessor {
  constructor() { super(); this.e = new Engine(sampleRate); this.z = new Float32Array(128); this.port.onmessage = (m) => { const d = m.data; if (d.t === 'die') this.dead = true; else if (d.t === 'set') this.e.set(d.id, d.v, d.scale); }; }
  process(i, o) {
    if (this.dead) return false;
    const out = o[0], n = out[0].length; if (this.z.length !== n) this.z = new Float32Array(n);
    const a = i[0] || [], l = a[0] || this.z, r = a[1] || l;
    this.e.process(l, r, out[0], out[1] || new Float32Array(n), n);
    return true;
  }
});`;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    p = ctx.audioWorklet.addModule(url);
    registered.set(ctx, p);
  }
  return p;
}

export function SoundMagicView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [kept, setKept] = useState<Kept>(read);
  const [scale, setScale] = useState(scaleText);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const node = useRef<AudioWorkletNode | null>(null);
  const src = useRef<AudioBufferSourceNode | null>(null);
  const want = useRef(false);

  const fx = FX.find((f) => f.id === kept.id) ?? FX[0];
  const q = useMemo(() => params(fx.id), [fx.id]);
  const vals = useMemo(() => ({ ...defaults(fx.id), ...(kept.vals[fx.id] ?? {}) }), [fx.id, kept.vals]);
  const cents = useMemo(() => parseScale(scale), [scale]);

  const keep = (k: Kept) => { setKept(k); try { localStorage.setItem(KEY, JSON.stringify(k)); } catch { /* storage full */ } };
  const setVal = (k: string, x: number | string) => keep({ ...kept, vals: { ...kept.vals, [fx.id]: { ...vals, [k]: x } } });

  /** every change of process, value or scale goes to the running engine */
  useEffect(() => {
    node.current?.port.postMessage({ t: 'set', id: fx.id, v: vals, scale: cents });
  }, [fx.id, vals, cents]);

  const stopSource = () => {
    const s = src.current;
    src.current = null;
    if (s) { try { s.stop(); } catch { /* not started */ } try { s.disconnect(); } catch { /* gone */ } }
  };
  const stop = () => { want.current = false; stopSource(); setPlaying(false); };

  const start = async (id: string) => {
    want.current = true;
    try {
      const ctx = await engine.ensure();
      await register(ctx);
      if (!node.current) {
        const n = new AudioWorkletNode(ctx, 'soundmagic', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
        n.connect(fxIn('soundmagic', ctx));
        node.current = n;
      }
      node.current.port.postMessage({ t: 'set', id: fx.id, v: vals, scale: cents });
      const b = await getBuffer(id);
      if (!b) { setMsg({ text: 'could not load that sound', error: true }); return; }
      if (!want.current) return;
      stopSource();
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.loop = true;
      s.connect(node.current);
      s.start();
      src.current = s;
      setPlaying(true);
      setMsg(null);
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : 'the audio could not start', error: true });
    }
  };

  /** another sound chosen in the library while playing: it takes the place of the one that loops */
  const soundId = sound?.id;
  useEffect(() => {
    if (want.current && soundId) void start(soundId);
  }, [soundId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Escape (and the space bar, which sends it) stops every instrument; leaving the screen ends the engine */
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') stop(); };
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('keydown', esc);
      want.current = false;
      stopSource();
      const n = node.current;
      node.current = null;
      if (n) { try { n.port.postMessage({ t: 'die' }); n.disconnect(); } catch { /* already gone */ } }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const surprise = () => {
    const v: Values = { ...vals };
    for (const p of q.p) if (!SHARED.has(p[0])) { const steps = Math.round((p[3] - p[2]) / p[4]); v[p[0]] = +(p[2] + Math.round(Math.random() * steps) * p[4]).toFixed(4); }
    for (const s of q.s) if (!SHARED.has(s[0])) v[s[0]] = s[3][Math.floor(Math.random() * s[3].length)][0];
    keep({ ...kept, vals: { ...kept.vals, [fx.id]: v } });
  };
  const reset = () => { const rest = { ...kept.vals }; delete rest[fx.id]; keep({ ...kept, vals: rest }); };

  /** the whole selected sound through the process, as a new sound in the library */
  const render = async () => {
    if (!sound) { setMsg({ text: 'select a sound in the library first', error: true }); return; }
    setBusy(true);
    setMsg({ text: 'rendering…' });
    try {
      const b = await getBuffer(sound.id);
      if (!b) throw new Error('could not load that sound');
      saveScale(scale);
      const ch = Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c));
      await new Promise((r) => setTimeout(r, 30)); // lets "rendering…" show before the work starts
      const out = renderSoundMagic({ ch, sr: b.sampleRate }, fx.id, vals, fx.cat === 'Smoothing' || fx.cat === 'Sustaining' ? 4 : 1.5);
      const s = await addRendered({ channels: out, sampleRate: b.sampleRate, name: `${sound.name}_${fx.id}`, parents: [sound.id], tags: [], recipe: [{ module: fx.name, params: vals }] });
      useApp.getState().setLibraryTab('TRANSF');
      setMsg({ text: `saved ${s.name} to the library` });
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : 'the render failed', error: true });
    }
    setBusy(false);
  };

  const usesScale = q.s.some((s) => s[0] === 'scale');
  return (
    <ScreenFrame
      title="SoundMagic"
      subtitle="instrument · spectral processes after Michael Norris's SoundMagic Spectral, played on the selected sound"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button primary disabled={!sound && !playing} onClick={() => (playing ? stop() : sound && void start(sound.id))}>{playing ? '■ Stop' : '▶ Play the selected sound'}</Button>
            <Select value={fx.id} onChange={(id) => keep({ ...kept, id })} options={FX.map((f) => ({ value: f.id, label: `${f.cat} · ${f.name}` }))} />
            <Button onClick={surprise} title="random values for this process; FFT size, mix, gain and the other shared controls stay">⚄ Surprise me</Button>
            <Button onClick={reset}>Back to the defaults</Button>
            <Button disabled={!sound || busy} onClick={() => void render()} title="the whole selected sound through this process, saved as a new sound">Render to the library</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>{fx.about}</span>
          {usesScale && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">My scale, in cents above the base</span>
              <input className="input" style={{ minWidth: 280, flex: '1 1 280px' }} value={scale} onChange={(e) => { setScale(e.target.value); saveScale(e.target.value); }} placeholder="0 200 400 700 900" />
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{cents.length ? `${cents.length} pitches per octave · used when Scale is "My scale"` : 'write numbers between 0 and 1199'}</span>
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px 22px', alignItems: 'end' }}>
            {q.s.map(([k, label, , options]) => (
              <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="label">{label}</span>
                <Select value={String(vals[k])} onChange={(x) => setVal(k, x)} options={options.map(([value, lab]) => ({ value, label: lab }))} />
              </div>
            ))}
            {q.p.map(([k, label, min, max, step, , unit]) => (
              <Slider key={k} label={label} min={min} max={max} step={step} value={Number(vals[k])} format={(x) => show(unit, x)} onChange={(x) => setVal(k, x)} />
            ))}
          </div>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            The sound is cut into overlapping windows, each window is turned into bins, the process changes the bins, and the result is turned back into sound. A larger FFT size gives finer pitch and a smoother result but answers later (about one window of delay). Changing the FFT size or the process starts the engine afresh. Every process is also an effect in the SoundMagic family of the chain, the FX docks and the random chains. The instrument plays through this screen's FX channel (the dock in the corner).
          </span>
        </>
      }
    />
  );
}
