/**
 * Clatter: after the BEAST Clatter multi-sample gesture generator (BEASTtools v1.0, GPL-3.0-or-later, modified
 * version: see NOTICE.md). Two banks, each filled by uploading a folder of sound files. Sounds are triggered at
 * random (automatically, or by moving over the field), and every trigger gets its own random transposition, its own
 * panoramic trajectory across the stereo field, and its own random amount of reverb.
 */
import { useEffect, useRef, useState } from 'react';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { deck } from '../../audio/deck';
import { engine } from '../../audio/engine';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel, Slider } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

type Traj = 'LR' | 'RL' | 'swing' | 'circle' | 'walk' | 'fixed';
const TRAJ: [Traj, string][] = [['LR', 'left → right'], ['RL', 'right → left'], ['swing', 'swing back and forth'], ['circle', 'circling (2 turns)'], ['walk', 'random walk'], ['fixed', 'fixed random position']];
interface Item { name: string; buf: AudioBuffer; peak: number; rms: number }
type Norm = 'off' | 'peak' | 'loud';

function measure(buf: AudioBuffer) {
  let peak = 0;
  let sum = 0;
  let n = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; sum += d[i] * d[i]; }
    n += d.length;
  }
  return { peak, rms: Math.sqrt(sum / Math.max(1, n)) };
}
const AUDIO = /\.(wav|aif|aiff|mp3|flac|ogg|m4a|aac|opus)$/i;

type Fx = 'lowpass' | 'highpass' | 'bandpass' | 'echo' | 'distort' | 'crush' | 'tremolo' | 'ring';
const FX: [Fx, string][] = [['lowpass', 'low-pass'], ['highpass', 'high-pass'], ['bandpass', 'band-pass'], ['echo', 'echo'], ['distort', 'distortion'], ['crush', 'bit crush'], ['tremolo', 'tremolo'], ['ring', 'ring mod']];
const rr = (a: number, b: number) => a + Math.random() * (b - a);
const logr = (a: number, b: number) => Math.exp(rr(Math.log(a), Math.log(b)));

interface FxNode { input: AudioNode; output: AudioNode; nodes: AudioNode[]; osc: OscillatorNode[]; tail: number; text: string }

/** one effect with randomly drawn settings; its tail is how long it keeps sounding after the sound ends */
function makeFx(ctx: AudioContext, kind: Fx): FxNode {
  const mono = (n: AudioNode): FxNode => ({ input: n, output: n, nodes: [n], osc: [], tail: 0.05, text: '' });
  if (kind === 'lowpass' || kind === 'highpass' || kind === 'bandpass') {
    const f = ctx.createBiquadFilter();
    f.type = kind;
    const fc = kind === 'lowpass' ? logr(300, 9000) : kind === 'highpass' ? logr(200, 5000) : logr(250, 5000);
    f.frequency.value = fc;
    f.Q.value = kind === 'bandpass' ? rr(1.5, 9) : rr(0.5, 6);
    return { ...mono(f), text: `${kind === 'lowpass' ? 'LP' : kind === 'highpass' ? 'HP' : 'BP'} ${Math.round(fc)} Hz` };
  }
  if (kind === 'echo') {
    const input = ctx.createGain();
    const output = ctx.createGain();
    const d = ctx.createDelay(1);
    const fb = ctx.createGain();
    const wet = ctx.createGain();
    const time = rr(0.02, 0.32);
    const fbv = rr(0.2, 0.65);
    d.delayTime.value = time;
    fb.gain.value = fbv;
    wet.gain.value = rr(0.4, 0.9);
    input.connect(output);
    input.connect(d);
    d.connect(fb).connect(d);
    d.connect(wet).connect(output);
    return { input, output, nodes: [input, output, d, fb, wet], osc: [], tail: Math.min(2.5, time * (1 + 4 * fbv * 2)), text: `echo ${Math.round(time * 1000)} ms` };
  }
  if (kind === 'distort' || kind === 'crush') {
    const w = ctx.createWaveShaper();
    const n = 1024;
    const c = new Float32Array(n);
    let text = '';
    if (kind === 'distort') {
      const drive = rr(2, 14);
      for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(x * drive) / Math.tanh(drive * 0.6); }
      text = `distortion ×${drive.toFixed(0)}`;
    } else {
      const bits = Math.round(rr(3, 8));
      const q = Math.pow(2, bits);
      for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.round(x * q) / q; }
      text = `crush ${bits} bits`;
    }
    w.curve = c;
    const out = ctx.createGain();
    out.gain.value = 0.5;
    w.connect(out);
    return { input: w, output: out, nodes: [w, out], osc: [], tail: 0.05, text };
  }
  // tremolo and ring modulation: a gain driven by an oscillator
  const g = ctx.createGain();
  const o = ctx.createOscillator();
  const depth = ctx.createGain();
  if (kind === 'tremolo') {
    const hz = rr(3, 28);
    const dp = rr(0.4, 1);
    o.frequency.value = hz;
    g.gain.value = 1 - dp / 2;
    depth.gain.value = dp / 2;
    o.connect(depth).connect(g.gain);
    o.start();
    return { input: g, output: g, nodes: [g, depth], osc: [o], tail: 0.05, text: `tremolo ${hz.toFixed(0)} Hz` };
  }
  const hz = logr(40, 900);
  o.type = Math.random() < 0.5 ? 'sine' : 'square';
  o.frequency.value = hz;
  g.gain.value = 0;
  depth.gain.value = 1;
  o.connect(depth).connect(g.gain);
  o.start();
  return { input: g, output: g, nodes: [g, depth], osc: [o], tail: 0.05, text: `ring ${Math.round(hz)} Hz` };
}

function trajectory(kind: Traj, n: number): Float32Array {
  const o = new Float32Array(n);
  const r = Math.random;
  const ph = r() * Math.PI * 2;
  const fixed = r() * 2 - 1;
  let w = r() * 2 - 1;
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    o[i] =
      kind === 'LR' ? -1 + 2 * u
      : kind === 'RL' ? 1 - 2 * u
      : kind === 'swing' ? Math.sin(ph + u * Math.PI * (1 + Math.floor(r() * 0)) * 2)
      : kind === 'circle' ? Math.sin(ph + u * Math.PI * 4)
      : kind === 'fixed' ? fixed
      : (w = Math.max(-1, Math.min(1, w + (r() * 2 - 1) * 0.25)));
  }
  return o;
}

export function ClatterView() {
  const setView = useApp((s) => s.setView);
  const [banks, setBanks] = useState<{ P: Item[]; Q: Item[] }>({ P: [], Q: [] });
  const [loading, setLoading] = useState<string | null>(null);
  const [mix, setMix] = useState(50); // share of triggers drawn from Q when both banks hold sounds
  const [rate, setRate] = useState(4);
  const [loose, setLoose] = useState(60);
  const [maxVoices, setMaxVoices] = useState(24);
  const [pitch, setPitch] = useState(12);
  const [pitchOn, setPitchOn] = useState(true);
  const [trajOn, setTrajOn] = useState<Record<Traj, boolean>>({ LR: true, RL: true, swing: true, circle: true, walk: true, fixed: true });
  const [width, setWidth] = useState(100);
  const [revMin, setRevMin] = useState(0);
  const [revMax, setRevMax] = useState(70);
  const [revTime, setRevTime] = useState(3);
  const sounds = useApp((st) => st.sounds);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [slice, setSlice] = useState(true);
  const [sliceMin, setSliceMin] = useState(60);
  const [sliceMax, setSliceMax] = useState(600);
  const [fxOn, setFxOn] = useState<Record<Fx, boolean>>({ lowpass: true, highpass: true, bandpass: true, echo: true, distort: true, crush: true, tremolo: true, ring: true });
  const [fxChance, setFxChance] = useState(50);
  const [fxMax, setFxMax] = useState(3);
  const [norm, setNorm] = useState<Norm>('loud');
  const [target, setTarget] = useState(-18);
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [last, setLast] = useState('');
  const rec = useRef<TapRecorder | null>(null);
  const voices = useRef(0);
  const live = useRef(new Set<AudioBufferSourceNode>());
  const reverb = useRef<{ conv: ConvolverNode; time: number } | null>(null);
  const lastPt = useRef<{ x: number; y: number } | null>(null);
  const acc = useRef(0);
  const L = useRef({ fxOn, fxChance, fxMax, slice, sliceMin, sliceMax, norm, target, banks, mix, pitch, pitchOn, trajOn, width, revMin, revMax, revTime, maxVoices });
  L.current = { fxOn, fxChance, fxMax, slice, sliceMin, sliceMax, norm, target, banks, mix, pitch, pitchOn, trajOn, width, revMin, revMax, revTime, maxVoices };

  const load = async (bank: 'P' | 'Q', files: FileList | null) => {
    if (!files || !files.length) return;
    const list = [...files].filter((f) => AUDIO.test(f.name) || f.type.startsWith('audio/')).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) { setMsg({ text: 'no audio files found in that folder', error: true }); return; }
    const out: Item[] = [];
    let bad = 0;
    for (let i = 0; i < list.length; i++) {
      setLoading(`bank ${bank}: decoding ${i + 1} / ${list.length}`);
      try { const buf = await decodeBlob(list[i]); out.push({ name: list[i].name, buf, ...measure(buf) }); } catch { bad++; }
    }
    setLoading(null);
    setBanks((b) => ({ ...b, [bank]: [...b[bank], ...out] }));
    setMsg({ text: `bank ${bank}: loaded ${out.length} sounds${bad ? `, ${bad} could not be decoded` : ''}` });
  };

  const addFromLibrary = async (bank: 'P' | 'Q') => {
    const chosen = sounds.filter((x) => picked.has(x.id));
    if (!chosen.length) { setMsg({ text: 'tick some library sounds first', error: true }); return; }
    const out: Item[] = [];
    for (let i = 0; i < chosen.length; i++) {
      setLoading(`bank ${bank}: loading ${i + 1} / ${chosen.length}`);
      const buf = await getBuffer(chosen[i].id);
      if (buf) out.push({ name: chosen[i].name, buf, ...measure(buf) });
    }
    setLoading(null);
    setBanks((b) => ({ ...b, [bank]: [...b[bank], ...out] }));
    setMsg({ text: `bank ${bank}: added ${out.length} library sounds` });
  };

  const getReverb = (ctx: AudioContext) => {
    const t = L.current.revTime;
    if (reverb.current && reverb.current.time === t) return reverb.current.conv;
    reverb.current?.conv.disconnect();
    const n = Math.floor(ctx.sampleRate * t);
    const ir = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
    }
    const conv = ctx.createConvolver();
    conv.buffer = ir;
    conv.connect(engine.input ?? ctx.destination);
    reverb.current = { conv, time: t };
    return conv;
  };

  const trigger = async (y = Math.random()) => {
    const l = L.current;
    const hasP = l.banks.P.length > 0;
    const hasQ = l.banks.Q.length > 0;
    if (!hasP && !hasQ) return;
    if (voices.current >= l.maxVoices) return;
    const pickQ = hasQ && (!hasP || Math.random() * 100 < l.mix);
    const bank = pickQ ? l.banks.Q : l.banks.P;
    const item = bank[Math.floor(Math.random() * bank.length)];
    const ctx = await engine.ensure();
    const semis = l.pitchOn ? (Math.random() * 2 - 1) * l.pitch : 0;
    const rateX = Math.pow(2, semis / 12);
    // only a portion of long sounds: a random slice of random length from a random place
    const total = item.buf.duration;
    let off = 0;
    let span = total;
    if (l.slice) {
      const want = (l.sliceMin + Math.random() * Math.max(0, l.sliceMax - l.sliceMin)) / 1000 * rateX;
      span = Math.min(total, Math.max(0.01, want));
      off = Math.random() * Math.max(0, total - span);
    }
    const dur = span / rateX;
    const kinds = TRAJ.map((t) => t[0]).filter((k) => l.trajOn[k]);
    const kind = kinds.length ? kinds[Math.floor(Math.random() * kinds.length)] : 'fixed';
    const curve = trajectory(kind, 128);
    for (let i = 0; i < curve.length; i++) curve[i] *= l.width / 100;
    const wet = (l.revMin + Math.random() * Math.max(0, l.revMax - l.revMin)) / 100;
    const src = ctx.createBufferSource();
    src.buffer = item.buf;
    src.playbackRate.value = rateX;
    const g = ctx.createGain();
    // every sound is levelled before it is triggered: to the same peak, or to the same loudness (RMS) without clipping
    const pk = Math.max(1e-6, item.peak);
    const fix = l.norm === 'peak' ? 0.9 / pk : l.norm === 'loud' ? Math.min(Math.pow(10, l.target / 20) / Math.max(1e-6, item.rms), 0.95 / pk) : 1;
    const level = (0.45 + 0.55 * (1 - y)) * fix;
    const fade = Math.min(0.02, dur / 3);
    const tg = ctx.currentTime + 0.004;
    g.gain.setValueAtTime(0, tg);
    g.gain.linearRampToValueAtTime(level, tg + (l.slice ? fade : 0.002));
    if (l.slice) {
      g.gain.setValueAtTime(level, tg + Math.max(fade, dur - fade));
      g.gain.linearRampToValueAtTime(0, tg + dur);
    }
    const pan = ctx.createStereoPanner();
    const t0 = ctx.currentTime + 0.004;
    pan.pan.setValueAtTime(curve[0], t0);
    pan.pan.setValueCurveAtTime(curve, t0, Math.max(0.02, dur));
    const dry = ctx.createGain();
    dry.gain.value = 1 - wet * 0.5;
    const send = ctx.createGain();
    send.gain.value = wet;
    // a random, optional chain of effects, in random order, each with its own random settings
    const pool = FX.map((f) => f[0]).filter((k) => l.fxOn[k]);
    const chain: FxNode[] = [];
    if (pool.length && Math.random() * 100 < l.fxChance) {
      const count = 1 + Math.floor(Math.random() * Math.min(l.fxMax, pool.length));
      pool.sort(() => Math.random() - 0.5);
      for (const k of pool.slice(0, count)) chain.push(makeFx(ctx, k));
    }
    src.connect(g);
    let tailNode: AudioNode = g;
    for (const f of chain) { tailNode.connect(f.input); tailNode = f.output; }
    tailNode.connect(pan);
    const tail = chain.reduce((m, f) => m + f.tail, 0);
    const oscs = chain.flatMap((f) => f.osc);
    oscs.forEach((o) => o.stop(t0 + dur + tail + 0.1));
    pan.connect(dry).connect(engine.input ?? ctx.destination);
    pan.connect(send).connect(getReverb(ctx));
    if (l.slice) src.start(t0, off, span);
    else src.start(t0);
    voices.current++;
    live.current.add(src);
    for (const o of oscs) live.current.add(o as unknown as AudioBufferSourceNode);
    src.onended = () => {
      voices.current--;
      live.current.delete(src);
      window.setTimeout(() => {
        [src, g, pan, dry, send, ...chain.flatMap((f) => f.nodes)].forEach((n) => n.disconnect());
        for (const o of oscs) live.current.delete(o as unknown as AudioBufferSourceNode);
      }, tail * 1000 + 150);
    };
    setLast(`${item.name} · ${semis >= 0 ? '+' : ''}${semis.toFixed(1)} st · ${TRAJ.find((t) => t[0] === kind)?.[1]} · reverb ${Math.round(wet * 100)}%${chain.length ? ` · chain: ${chain.map((f) => f.text).join(' → ')}` : ''}`);
  };

  // automatic random clattering
  useEffect(() => {
    if (!running) return;
    let alive = true;
    let timer = 0;
    const tick = () => {
      if (!alive) return;
      void trigger();
      const per = 1000 / rate;
      const j = 1 + ((Math.random() * 2 - 1) * loose) / 100 * 0.95;
      timer = window.setTimeout(tick, Math.max(8, per * j));
    };
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [running, rate, loose]); // eslint-disable-line react-hooks/exhaustive-deps

  /** silences everything at once: the auto-trigger, every sounding voice, the reverb tail and the scrub deck */
  const stopAll = () => {
    setRunning(false);
    for (const n of [...live.current]) { try { n.stop(); } catch { /* already stopped */ } }
    live.current.clear();
    if (reverb.current) { reverb.current.conv.disconnect(); reverb.current = null; }
    deck.release();
    deck.pause();
  };
  const stopRef = useRef(stopAll);
  stopRef.current = stopAll;
  useEffect(() => () => { stopRef.current(); }, []);
  useEffect(() => {
    const kd = (e: KeyboardEvent) => { if (e.key === 'Escape') stopRef.current(); };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  }, []);

  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!(e.buttons & 1)) { lastPt.current = null; return; }
    const r = e.currentTarget.getBoundingClientRect();
    const prev = lastPt.current;
    lastPt.current = { x: e.clientX, y: e.clientY };
    if (!prev) return;
    acc.current += Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
    if (acc.current >= 30) { acc.current = 0; void trigger((e.clientY - r.top) / r.height); }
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
    const s = await addRendered({ channels: take.channels, sampleRate: take.sampleRate, name: 'clatter', parents: [], tags: [], recipe: [{ module: 'Clatter (played)', params: { rate, pitch, revMax, banks: `${banks.P.length}+${banks.Q.length}` } }] });
    useApp.getState().setLibraryTab('TRANSF');
    setMsg({ text: `saved ${s.name} to the library` });
  };

  const bankPanel = (b: 'P' | 'Q') => (
    <Panel title={`Bank ${b} · ${banks[b].length} sounds`} aside={<Button small onClick={() => setBanks((x) => ({ ...x, [b]: [] }))}>Clear</Button>}>
      <label style={{ display: 'inline-block' }}>
        <input
          type="file"
          multiple
          // @ts-expect-error non-standard attribute that lets the browser pick a whole folder
          webkitdirectory=""
          style={{ display: 'none' }}
          onChange={(e) => { void load(b, e.target.files); e.target.value = ''; }}
        />
        <span className="btn" style={{ border: '1px solid var(--line-strong)', padding: '6px 12px', cursor: 'pointer', display: 'inline-block' }}>Upload a folder into bank {b}</span>
      </label>
      <label style={{ display: 'inline-block', marginLeft: 8 }}>
        <input type="file" multiple accept="audio/*" style={{ display: 'none' }} onChange={(e) => { void load(b, e.target.files); e.target.value = ''; }} />
        <span className="btn" style={{ border: '1px solid var(--line-strong)', padding: '6px 12px', cursor: 'pointer', display: 'inline-block' }}>or add files</span>
      </label>
      <Button small onClick={() => void addFromLibrary(b)} title="adds the sounds ticked in the library list below">+ ticked library sounds ({picked.size})</Button>
      <div style={{ maxHeight: 90, overflow: 'auto', fontSize: 12, lineHeight: 1.5, marginTop: 6 }}>{banks[b].map((i) => i.name).join(' · ') || 'empty'}</div>
    </Panel>
  );

  return (
    <ScreenFrame
      title="Clatter"
      subtitle="BEAST · random multi-sample gesture generator"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button active={running} onClick={() => setRunning(!running)}>{running ? '❚❚ Pause triggering' : '▶ Start clattering'}</Button>
            <Button onClick={stopAll} title="Escape also does this">■ STOP ALL AUDIO</Button>
            <Button active={recording} onClick={toggleRec}>{recording ? '■ Stop · save to library' : '● Record performance → library'}</Button>
          </div>
          {loading && <div style={{ fontSize: 13 }}>{loading}</div>}
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Upload a folder of sounds into bank P and/or bank Q. Start clattering: sounds are picked at random, and each one gets a random transposition, its own panoramic trajectory (sweeps, swings, circles, random walks) and a random amount of reverb. You can also trigger by pressing and dragging over the field below.
          </span>
          <div style={{ fontSize: 12, minHeight: 18 }}>{last && `last: ${last}`}</div>
          <div
            onPointerMove={move}
            onPointerUp={() => { lastPt.current = null; }}
            onPointerLeave={() => { lastPt.current = null; }}
            style={{ height: 160, border: '1px solid var(--line-strong)', background: '#0a0a0a', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#777', touchAction: 'none', cursor: 'crosshair' }}
          >
            press and drag here to trigger by hand (top of the field is louder)
          </div>
          <Panel title="Library" aside={<span className="label">{picked.size} ticked</span>}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="filter by name" style={{ background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '4px 8px' }} />
              <Button small onClick={() => setPicked(new Set(sounds.filter((x) => x.name.toLowerCase().includes(filter.toLowerCase())).map((x) => x.id)))}>tick all shown</Button>
              <Button small onClick={() => setPicked(new Set())}>untick all</Button>
            </div>
            <div style={{ maxHeight: 160, overflow: 'auto', fontSize: 12, lineHeight: 1.7 }}>
              {sounds.filter((x) => x.name.toLowerCase().includes(filter.toLowerCase())).map((x) => (
                <label key={x.id} style={{ display: 'block', cursor: 'pointer' }}>
                  <input type="checkbox" checked={picked.has(x.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(x.id)) n.delete(x.id); else n.add(x.id); return n; })} /> {x.name} <span className="label">{x.kind}</span>
                </label>
              ))}
            </div>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Tick sounds here, then press "+ ticked library sounds" in bank P or Q.</span>
          </Panel>
          {bankPanel('P')}
          {bankPanel('Q')}
          <Panel title="Triggering">
            <Slider label="Triggers per second" value={rate} min={0.2} max={40} step={0.1} format={(v) => `${v}/s`} onChange={setRate} />
            <Slider label="Timing looseness" value={loose} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setLoose} />
            <Slider label="Share drawn from bank Q (when both are loaded)" value={mix} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setMix} />
            <Slider label="Maximum overlapping sounds" value={maxVoices} min={1} max={64} step={1} onChange={setMaxVoices} />
          </Panel>
          <Panel title="Portion of each sound" aside={<Button small active={slice} onClick={() => setSlice(!slice)}>{slice ? 'on' : 'off: whole sounds'}</Button>}>
            <Slider label="Shortest portion" value={sliceMin} min={10} max={3000} step={5} format={(v) => `${v} ms`} onChange={(v) => { setSliceMin(v); if (v > sliceMax) setSliceMax(v); }} />
            <Slider label="Longest portion" value={sliceMax} min={10} max={5000} step={5} format={(v) => `${v} ms`} onChange={(v) => { setSliceMax(v); if (v < sliceMin) setSliceMin(v); }} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Each trigger plays a random piece of that length from a random place in the sound (short sounds play whole), with a tiny fade in and out.</span>
          </Panel>
          <Panel title="Random effect chain" aside={<span className="label">optional, new for every sound</span>}>
            <Slider label="Chance that a sound gets a chain" value={fxChance} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setFxChance} />
            <Slider label="Most effects in one chain" value={fxMax} min={1} max={5} step={1} onChange={setFxMax} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {FX.map(([k, label]) => (
                <Button key={k} small active={fxOn[k]} onClick={() => setFxOn((t) => ({ ...t, [k]: !t[k] }))}>{label}</Button>
              ))}
            </div>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>A sound that gets a chain draws 1 up to the maximum from the effects switched on, in random order, each with random settings. Only the switched-on effects can be drawn.</span>
          </Panel>
          <Panel title="Level matching">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button small active={norm === 'off'} onClick={() => setNorm('off')}>off</Button>
              <Button small active={norm === 'peak'} onClick={() => setNorm('peak')}>normalise peaks</Button>
              <Button small active={norm === 'loud'} onClick={() => setNorm('loud')}>match loudness (RMS)</Button>
            </div>
            {norm === 'loud' && <Slider label="Target loudness" value={target} min={-36} max={-6} step={1} format={(v) => `${v} dB RMS`} onChange={setTarget} />}
          </Panel>
          <Panel title="Random transposition" aside={<Button small active={pitchOn} onClick={() => setPitchOn(!pitchOn)}>{pitchOn ? 'on' : 'off'}</Button>}>
            <Slider label="Range (each trigger draws within ±)" value={pitch} min={0} max={36} step={0.5} format={(v) => `±${v} st`} onChange={setPitch} />
          </Panel>
          <Panel title="Panoramic trajectories (one chosen at random per sound)">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {TRAJ.map(([k, label]) => (
                <Button key={k} small active={trajOn[k]} onClick={() => setTrajOn((t) => ({ ...t, [k]: !t[k] }))}>{label}</Button>
              ))}
            </div>
            <Slider label="Stereo width" value={width} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setWidth} />
          </Panel>
          <Panel title="Random reverb">
            <Slider label="Reverb amount: minimum" value={revMin} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => { setRevMin(v); if (v > revMax) setRevMax(v); }} />
            <Slider label="Reverb amount: maximum" value={revMax} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => { setRevMax(v); if (v < revMin) setRevMin(v); }} />
            <Slider label="Reverb time" value={revTime} min={0.3} max={10} step={0.1} format={(v) => `${v} s`} onChange={setRevTime} />
          </Panel>
        </>
      }
    />
  );
}
