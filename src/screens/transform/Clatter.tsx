/**
 * Clatter: after the BEAST Clatter multi-sample gesture generator (BEASTtools v1.0, GPL-3.0-or-later, modified
 * version: see NOTICE.md). Two banks, each filled by uploading a folder of sound files. Sounds are triggered at
 * random (automatically, or by moving over the field), and every trigger gets its own random transposition, its own
 * panoramic trajectory across the stereo field, and its own random amount of reverb.
 */
import { useEffect, useRef, useState } from 'react';
import { decodeBlob } from '../../audio/buffers';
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
  const L = useRef({ norm, target, banks, mix, pitch, pitchOn, trajOn, width, revMin, revMax, revTime, maxVoices });
  L.current = { norm, target, banks, mix, pitch, pitchOn, trajOn, width, revMin, revMax, revTime, maxVoices };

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
    const dur = item.buf.duration / rateX;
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
    g.gain.value = (0.45 + 0.55 * (1 - y)) * fix;
    const pan = ctx.createStereoPanner();
    const t0 = ctx.currentTime + 0.004;
    pan.pan.setValueAtTime(curve[0], t0);
    pan.pan.setValueCurveAtTime(curve, t0, Math.max(0.02, dur));
    const dry = ctx.createGain();
    dry.gain.value = 1 - wet * 0.5;
    const send = ctx.createGain();
    send.gain.value = wet;
    src.connect(g).connect(pan);
    pan.connect(dry).connect(engine.input ?? ctx.destination);
    pan.connect(send).connect(getReverb(ctx));
    src.start(t0);
    voices.current++;
    live.current.add(src);
    src.onended = () => {
      voices.current--;
      live.current.delete(src);
      [src, g, pan, dry, send].forEach((n) => n.disconnect());
    };
    setLast(`${item.name} · ${semis >= 0 ? '+' : ''}${semis.toFixed(1)} st · ${TRAJ.find((t) => t[0] === kind)?.[1]} · reverb ${Math.round(wet * 100)}%`);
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
          {bankPanel('P')}
          {bankPanel('Q')}
          <Panel title="Triggering">
            <Slider label="Triggers per second" value={rate} min={0.2} max={40} step={0.1} format={(v) => `${v}/s`} onChange={setRate} />
            <Slider label="Timing looseness" value={loose} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setLoose} />
            <Slider label="Share drawn from bank Q (when both are loaded)" value={mix} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setMix} />
            <Slider label="Maximum overlapping sounds" value={maxVoices} min={1} max={64} step={1} onChange={setMaxVoices} />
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
