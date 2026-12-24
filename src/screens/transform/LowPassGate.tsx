/**
 * Low Pass Gate instrument: strike pads (or keys) that open a filter and a VCA together along a drawn envelope.
 * Every strike is its own little voice, so hits overlap and ring out naturally. The envelope curve can be drawn by
 * hand or started from a vactrol / natural / pluck / swell shape. Performances are recorded to the library with the
 * same tap recorder as the scrub deck, from after the limiter, so the take is what you heard.
 */
import { fxIn } from '../../audio/fxChannel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const N = 96; // points in the drawn envelope
const KEYS = 'asdfghjk';
const PENTA = [0, 2, 4, 7, 9, 12, 14, 16];

type Shape = 'vactrol' | 'natural' | 'pluck' | 'swell';

/** control level 0..1 over the ring time, for the preset shapes */
function shapeOf(kind: Shape, damp: number, attackMs: number, memory: number): Float32Array {
  const R = damp * 4;
  const out = new Float32Array(N);
  const att = attackMs / 1000;
  for (let i = 0; i < N; i++) {
    const t = (i / (N - 1)) * R;
    if (kind === 'swell') {
      const u = i / (N - 1);
      out[i] = Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.15)), 2) * (u < 0.87 ? 1 : 0);
      continue;
    }
    const tf = kind === 'vactrol' ? damp * 0.22 : kind === 'pluck' ? damp * 0.12 : damp * 0.6;
    const ts = kind === 'vactrol' ? damp * 1.6 : damp * 0.6;
    const m = kind === 'vactrol' ? memory : 0;
    const rise = 1 - Math.exp(-t / Math.max(0.0005, att * (kind === 'natural' || kind === 'pluck' ? 0.3 : 1)));
    out[i] = Math.min(1, Math.exp(-t / tf) * (1 - m * 0.35) + m * 0.7 * Math.exp(-t / ts)) * (kind === 'pluck' ? 1 : rise);
  }
  // the first point is always closed so a strike never clicks; the curve rises from there
  out[0] = Math.min(out[0], 0.02);
  return out;
}

export function LpgView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [src, setSrc] = useState<'sound' | 'noise' | 'saw'>('sound');
  const [pitchMode, setPitchMode] = useState<'same' | 'scale'>('scale');
  const [saw, setSaw] = useState(110);
  const [damp, setDamp] = useState(450);
  const [attack, setAttack] = useState(3);
  const [memory, setMemory] = useState(0.45);
  const [fmin, setFmin] = useState(80);
  const [fmax, setFmax] = useState(9000);
  const [mode, setMode] = useState<'both' | 'lp' | 'vca'>('both');
  const [env, setEnv] = useState<Float32Array>(() => shapeOf('vactrol', 450, 3, 0.45));
  const [custom, setCustom] = useState(false);
  const [autoOn, setAutoOn] = useState(false);
  const [rate, setRate] = useState(3);
  const [loose, setLoose] = useState(20);
  const [vary, setVary] = useState(40);
  const [down, setDown] = useState<number[]>([]);
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const buf = useRef<AudioBuffer | null>(null);
  const noiseBuf = useRef<AudioBuffer | null>(null);
  const rec = useRef<TapRecorder | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ src, pitchMode, saw, damp, env, fmin, fmax, mode });
  live.current = { src, pitchMode, saw, damp, env, fmin, fmax, mode };

  // presets follow the knobs until the curve is drawn by hand
  useEffect(() => { if (!custom) setEnv(shapeOf('vactrol', damp / 1000, attack, memory)); }, [damp, attack, memory, custom]);
  useEffect(() => {
    let dead = false;
    buf.current = null;
    if (sound) void getBuffer(sound.id).then((b) => { if (!dead) buf.current = b; });
    return () => { dead = true; };
  }, [sound?.id]);

  const strike = async (pad: number, vel = 1) => {
    const L = live.current;
    const ctx = await engine.ensure();
    if (!noiseBuf.current) {
      const nb = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = nb.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      noiseBuf.current = nb;
    }
    const when = ctx.currentTime + 0.005;
    const R = Math.max(0.05, (L.damp / 1000) * 4);
    const semis = L.pitchMode === 'scale' ? PENTA[pad % PENTA.length] : 0;
    let source: AudioScheduledSourceNode;
    if (L.src === 'saw') {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = L.saw * Math.pow(2, semis / 12);
      source = o;
    } else {
      const b = ctx.createBufferSource();
      const sb = L.src === 'sound' ? buf.current : noiseBuf.current;
      if (!sb) { setMsg({ text: 'pick a sound from the library, or choose noise / saw as the source', error: true }); return; }
      b.buffer = sb;
      b.loop = true;
      b.playbackRate.value = L.src === 'sound' ? Math.pow(2, semis / 12) : 1;
      source = b;
    }
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.5;
    const g = ctx.createGain();
    g.gain.value = 0;
    const lo = Math.log(L.fmin);
    const hi = Math.log(Math.max(L.fmax, L.fmin * 1.5));
    const M = 160;
    const gainCurve = new Float32Array(M);
    const freqCurve = new Float32Array(M);
    for (let i = 0; i < M; i++) {
      const x = (i / (M - 1)) * (N - 1);
      const a = Math.floor(x);
      const c = Math.max(0, Math.min(1, L.env[a] + (L.env[Math.min(N - 1, a + 1)] - L.env[a]) * (x - a)));
      gainCurve[i] = L.mode === 'lp' ? 1 : Math.pow(c, 1.25) * vel;
      freqCurve[i] = L.mode === 'vca' ? 20000 : Math.exp(lo + (hi - lo) * Math.pow(c, 0.8));
    }
    if (L.mode === 'lp') for (let i = 0; i < M; i++) gainCurve[i] = Math.pow(Math.max(0, Math.min(1, freqCurve[i] > 0 ? (Math.log(freqCurve[i]) - lo) / (hi - lo) : 0)), 3) * vel;
    lp.frequency.setValueAtTime(freqCurve[0], when);
    lp.frequency.setValueCurveAtTime(freqCurve, when, R);
    g.gain.setValueCurveAtTime(gainCurve, when, R);
    source.connect(lp).connect(g).connect(fxIn('lpg', ctx));
    if (source instanceof AudioBufferSourceNode && L.src !== 'saw') source.start(when, Math.random() * (source.buffer ? Math.max(0, source.buffer.duration - 0.1) : 0));
    else source.start(when);
    source.stop(when + R + 0.05);
    source.onended = () => { source.disconnect(); lp.disconnect(); g.disconnect(); };
    setDown((d) => [...d, pad]);
    window.setTimeout(() => setDown((d) => d.filter((x, i) => !(x === pad && i === d.indexOf(pad)))), 140);
  };

  useEffect(() => {
    const dn = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT') return;
      const i = KEYS.indexOf(e.key.toLowerCase());
      if (i >= 0) { e.preventDefault(); void strike(i, 0.55 + Math.random() * 0.45); }
    };
    window.addEventListener('keydown', dn);
    return () => window.removeEventListener('keydown', dn);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // automatic strikes
  useEffect(() => {
    if (!autoOn) return;
    let next = performance.now();
    let n = 0;
    const timer = window.setInterval(() => {
      if (performance.now() >= next) {
        void strike(n++ % 8, 1 - (vary / 100) * Math.random() * 0.8);
        const per = 1000 / rate;
        next += per * (1 + ((Math.random() * 2 - 1) * loose) / 100 * 0.5);
      }
    }, 10);
    return () => window.clearInterval(timer);
  }, [autoOn, rate, loose, vary]); // eslint-disable-line react-hooks/exhaustive-deps

  // envelope canvas
  useEffect(() => {
    const c = canvas.current;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const css = getComputedStyle(document.documentElement);
    g.fillStyle = css.getPropertyValue('--bg') || '#000';
    g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = css.getPropertyValue('--accent') || '#00ff9c';
    g.lineWidth = 2;
    g.beginPath();
    env.forEach((v, i) => { const x = (i / (N - 1)) * c.width; const y = c.height - 2 - v * (c.height - 4); if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); });
    g.stroke();
  }, [env]);
  const drag = useRef(false);
  const draw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (N - 1));
    const v = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
    setCustom(true);
    setEnv((old) => {
      const o = Float32Array.from(old);
      for (let k = -2; k <= 2; k++) { const j = i + k; if (j >= 0 && j < N) o[j] = v; }
      return o;
    });
  };
  const preset = (k: Shape) => { setCustom(true); setEnv(shapeOf(k, damp / 1000, attack, memory)); };

  const toggleRec = async () => {
    if (!recording) {
      const tap = engine.heard;
      if (!tap) { await engine.ensure(); }
      const t2 = engine.heard;
      if (!t2) return;
      rec.current = new TapRecorder();
      await rec.current.start(t2);
      setRecording(true);
      return;
    }
    const take = rec.current?.stop();
    rec.current = null;
    setRecording(false);
    if (!take) { setMsg({ text: 'nothing was recorded', error: true }); return; }
    const s = await addRendered({ channels: take.channels, sampleRate: take.sampleRate, name: `${sound?.name ?? src}_lpg`, parents: sound && src === 'sound' ? [sound.id] : [], tags: sound ? [...sound.tags] : [], recipe: [{ module: 'Low pass gate (played)', params: { damp, attack, memory, fmin, fmax, mode, source: src } }] });
    useApp.getState().setLibraryTab('TRANSF');
    setMsg({ text: `saved ${s.name} to the library` });
  };

  const pads = useMemo(() => Array.from({ length: 8 }, (_, i) => i), []);
  return (
    <ScreenFrame
      title="Low pass gate"
      subtitle="instrument · struck, organic envelopes"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button active={autoOn} onClick={() => setAutoOn(!autoOn)}>Auto-strike {autoOn ? 'on' : 'off'}</Button>
            <Button active={recording} onClick={toggleRec}>{recording ? '■ Stop · save to library' : '● Record performance → library'}</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Hit a pad (or keys a s d f g h j k). The strike opens a low-pass filter and a volume control together along the curve below, then they close by themselves, so a continuous sound turns into struck objects. Where you click a pad sets how hard the strike is: near the top is hardest. Strikes overlap, so each rings out on its own.
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 6 }}>
            {pads.map((i) => (
              <div
                key={i}
                onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); void strike(i, 0.35 + 0.65 * (1 - (e.clientY - r.top) / r.height)); }}
                style={{ height: 120, border: '1px solid var(--line-strong)', background: down.includes(i) ? 'var(--accent)' : '#111', color: down.includes(i) ? '#000' : 'var(--text)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 6, cursor: 'pointer', userSelect: 'none' }}
              >
                {KEYS[i]}
              </div>
            ))}
          </div>
          <Panel title="Envelope · draw it" aside={<span className="label">{custom ? 'hand-drawn' : 'from the knobs'} · ring time {((damp * 4) / 1000).toFixed(2)} s</span>}>
            <canvas
              ref={canvas}
              width={720}
              height={130}
              style={{ width: '100%', height: 130, border: '1px solid var(--line-strong)', touchAction: 'none', cursor: 'crosshair' }}
              onPointerDown={(e) => { drag.current = true; e.currentTarget.setPointerCapture(e.pointerId); draw(e); }}
              onPointerMove={(e) => drag.current && draw(e)}
              onPointerUp={() => (drag.current = false)}
            />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button small onClick={() => { setCustom(false); }}>Vactrol (follow knobs)</Button>
              <Button small onClick={() => preset('natural')}>Natural</Button>
              <Button small onClick={() => preset('pluck')}>Pluck</Button>
              <Button small onClick={() => preset('swell')}>Swell</Button>
            </div>
            <Slider label="Damp (ring time ÷ 4)" value={damp} min={10} max={4000} step={5} format={(v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v} ms`)} onChange={setDamp} />
            <Slider label="Attack (vactrol)" value={attack} min={0.2} max={40} step={0.1} format={(v) => `${v} ms`} onChange={setAttack} />
            <Slider label="Lamp memory (vactrol)" value={Math.round(memory * 100)} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => setMemory(v / 100)} />
          </Panel>
          <Panel title="Sound and gate">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Source</span>
              <Select value={src} onChange={(v) => setSrc(v as typeof src)} options={[{ value: 'sound', label: sound ? `the selected sound (${sound.name}), looped` : 'the selected sound (none selected)' }, { value: 'noise', label: 'white noise' }, { value: 'saw', label: 'sawtooth tone' }]} />
              <span className="label">Pads play</span>
              <Select value={pitchMode} onChange={(v) => setPitchMode(v as typeof pitchMode)} options={[{ value: 'scale', label: 'a pentatonic scale' }, { value: 'same', label: 'the same pitch' }]} />
              <span className="label">Gate acts on</span>
              <Select value={mode} onChange={(v) => setMode(v as typeof mode)} options={[{ value: 'both', label: 'filter and volume' }, { value: 'lp', label: 'filter only' }, { value: 'vca', label: 'volume only' }]} />
            </div>
            {src === 'saw' && <Slider label="Tone pitch" value={saw} min={30} max={880} step={1} format={(v) => `${v} Hz`} onChange={setSaw} />}
            <Slider label="Closed cutoff" value={fmin} min={30} max={2000} step={5} format={(v) => `${v} Hz`} onChange={setFmin} />
            <Slider label="Open cutoff" value={fmax} min={800} max={20000} step={50} format={(v) => `${v} Hz`} onChange={setFmax} />
          </Panel>
          <Panel title="Auto-strike">
            <Slider label="Strikes per second" value={rate} min={0.2} max={20} step={0.1} format={(v) => `${v}/s`} onChange={setRate} />
            <Slider label="Timing looseness" value={loose} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setLoose} />
            <Slider label="Strike strength variation" value={vary} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setVary} />
          </Panel>
        </>
      }
    />
  );
}
