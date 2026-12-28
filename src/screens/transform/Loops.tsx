/**
 * Vinyl loops: in the manner of Otomo Yoshihide's turntable loops. A folder of sounds is dropped in; a short portion
 * of one of them is cut at random and looped. Up to five such loops play together, each as its own layer. Every loop
 * is given a designated life, counted in whole repetitions of its own length, and when that is over it is replaced by
 * a new cut. Nothing is quantised to a grid, so whatever regularity appears comes from the loops' lengths and lives
 * (an optional "affinity" nudges new lengths toward simple ratios of the loops already playing).
 *
 * To keep the loops tellable apart: each layer has its own place in the stereo field and, optionally, its own band of
 * the spectrum, a fresh cut is chosen among several candidates for being unlike the loops that are still playing, and
 * every layer is drawn in its own colour with its waveform and a playhead.
 */
import { fxIn } from '../../audio/fxChannel';
import { useEffect, useRef, useState } from 'react';
import { engine } from '../../audio/engine';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel, Slider } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { describe } from '../../lib/voice';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';
import { filesOf, trimSilence, unzip } from '../compose/Auto';
import { buildFx, drawFx, FX, type FxNode } from './Clatter';

const AUDIO = /\.(wav|aif|aiff|aifc|mp3|flac|ogg|m4a|aac|opus)$/i;
const HUES = ['#00ff9c', '#ffb02e', '#5ec8ff', '#ff5e8a', '#c58bff'];
const PANS = [-0.7, 0.7, -0.25, 0.25, 0];
const REG = [150, 400, 1000, 2500, 6000];
const RATIOS = [1, 2, 0.5, 1.5, 2 / 3, 4 / 3, 0.75, 3, 1 / 3];
const WINDOW = 180;
const LANE = 74;

const rr = (a: number, b: number) => a + Math.random() * (b - a);
const logr = (a: number, b: number) => Math.exp(rr(Math.log(a), Math.log(b)));

interface Item { name: string; buf: AudioBuffer; mono: Float32Array }

interface Loop {
  name: string;
  t0: number;
  tEnd: number;
  realLen: number;
  reps: number;
  rate: number;
  st: number;
  reverse: boolean;
  ms: number;
  fx: string;
  cent: number;
  flat: number;
  peaks: Float32Array;
  src: AudioBufferSourceNode;
  nodes: AudioNode[];
  osc: OscillatorNode[];
}

interface Layer {
  lg: GainNode;
  cur: Loop | null;
  next: Loop | null;
  mute: boolean;
  solo: boolean;
  lives: number[];
  lens: number[];
}

interface Settings {
  layers: number; minLoop: number; maxLoop: number; lifeMin: number; lifeMax: number; speed: number;
  reverse: number; fx: number; affinity: number; snap: boolean; sepReg: boolean; stagger: number;
}

/** best p/q (small numbers) for a length ratio, with how far off it is, in percent */
function ratioText(x: number): string {
  let best = '';
  let err = 1e9;
  for (let q = 1; q <= 8; q++) {
    const p = Math.round(x * q);
    if (p < 1 || p > 16) continue;
    const e = Math.abs(p / q - x) / x;
    if (e < err - 1e-9) { err = e; best = `${p}/${q}`; }
  }
  return `${best} (${err < 0.0005 ? '±0' : (err * 100).toFixed(1) + '%'})`;
}

export function LoopsView() {
  const setView = useApp((s) => s.setView);
  const selected = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [pool, setPool] = useState<Item[]>([]);
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [layers, setLayers] = useState(3);
  const [minLoop, setMinLoop] = useState(40);
  const [maxLoop, setMaxLoop] = useState(1500);
  const [lifeMin, setLifeMin] = useState(6);
  const [lifeMax, setLifeMax] = useState(40);
  const [speed, setSpeed] = useState(3);
  const [reverse, setReverse] = useState(20);
  const [fx, setFx] = useState(30);
  const [affinity, setAffinity] = useState(40);
  const [snap, setSnap] = useState(true);
  const [sepReg, setSepReg] = useState(true);
  const [stagger, setStagger] = useState(2);
  const [muted, setMuted] = useState<boolean[]>([false, false, false, false, false]);
  const [soloed, setSoloed] = useState<boolean[]>([false, false, false, false, false]);

  const S = useRef<Settings>({ layers, minLoop: minLoop / 1000, maxLoop: maxLoop / 1000, lifeMin, lifeMax, speed, reverse: reverse / 100, fx: fx / 100, affinity: affinity / 100, snap, sepReg, stagger });
  S.current = { layers, minLoop: minLoop / 1000, maxLoop: maxLoop / 1000, lifeMin, lifeMax, speed, reverse: reverse / 100, fx: fx / 100, affinity: affinity / 100, snap, sepReg, stagger };
  const poolRef = useRef<Item[]>([]);
  poolRef.current = pool;
  const L = useRef<Layer[]>([]);
  const bus = useRef<GainNode | null>(null);
  const timer = useRef<number | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const raf = useRef<number | null>(null);
  const t00 = useRef(0);
  const events = useRef<{ layer: number; t: number }[]>([]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const rec = useRef<TapRecorder | null>(null);
  const recParents = useRef<string[]>([]);

  const applyGains = () => {
    const anySolo = L.current.some((l) => l.solo);
    for (const l of L.current) {
      const on = anySolo ? l.solo : !l.mute;
      l.lg.gain.setTargetAtTime(on ? 1 : 0, l.lg.context.currentTime, 0.02);
    }
  };

  /** one new loop for layer `li`, starting at `at` */
  const makeLoop = (ctx: AudioContext, li: number, at: number): Loop | null => {
    const items = poolRef.current;
    if (!items.length) return null;
    const s = S.current;
    const others = L.current.filter((_, i) => i !== li).map((l) => l.next ?? l.cur).filter((x): x is Loop => !!x);
    let best: { score: number; it: Item; a: number; n: number; d: { cent: number; flat: number }; rms: number } | null = null;
    for (let k = 0; k < 6; k++) {
      const it = items[Math.floor(Math.random() * items.length)];
      const sr = it.buf.sampleRate;
      let len = logr(s.minLoop, Math.max(s.minLoop * 1.01, s.maxLoop));
      if (others.length && Math.random() < s.affinity) {
        const o = others[Math.floor(Math.random() * others.length)];
        len = o.realLen * RATIOS[Math.floor(Math.random() * RATIOS.length)] * (1 + rr(-0.012, 0.012));
      }
      len = Math.min(Math.max(len, s.minLoop), s.maxLoop, it.buf.duration * 0.98);
      let n = Math.max(64, Math.round(len * sr));
      if (n >= it.mono.length) n = it.mono.length - 1;
      if (n < 64) continue;
      let a = Math.floor(Math.random() * (it.mono.length - n));
      if (s.snap) {
        const near = (i: number) => {
          const w = Math.round(0.005 * sr);
          for (let d = 0; d < w; d++) {
            for (const j of [i + d, i - d]) if (j > 0 && j < it.mono.length - 1 && it.mono[j] <= 0 && it.mono[j + 1] > 0) return j;
          }
          return i;
        };
        const a2 = near(a);
        const e2 = near(Math.min(it.mono.length - 2, a + n));
        if (e2 - a2 >= 64) { a = a2; n = e2 - a2; }
      }
      let sum = 0;
      for (let i = a; i < a + n; i++) sum += it.mono[i] * it.mono[i];
      const rms = Math.sqrt(sum / n);
      if (rms < 0.004 && k < 5) continue;
      const d = describe(it.mono, sr, a, a + n);
      const dd = { cent: d?.cent ?? 9, flat: d?.flat ?? 0.5 };
      let score = 10;
      for (const o of others) score = Math.min(score, Math.abs(dd.cent - o.cent) + 2 * Math.abs(dd.flat - o.flat) + 0.4 * Math.abs(Math.log2((n / sr) / o.realLen)));
      if (!others.length) score = Math.random();
      if (!best || score > best.score) best = { score, it, a, n, d: dd, rms };
    }
    if (!best) return null;
    const { it, a, n } = best;
    const sr = it.buf.sampleRate;
    const rev = Math.random() < s.reverse;
    const buf = ctx.createBuffer(2, n, sr);
    const gain = Math.min(8, 0.12 / Math.max(1e-4, best.rms));
    const fade = Math.min(Math.floor(n / 4), Math.round(0.0025 * sr));
    const peaks = new Float32Array(300);
    for (let c = 0; c < 2; c++) {
      const src = it.buf.getChannelData(Math.min(c, it.buf.numberOfChannels - 1));
      const out = buf.getChannelData(c);
      for (let i = 0; i < n; i++) {
        let v = src[rev ? a + n - 1 - i : a + i] * gain;
        if (i < fade) v *= i / fade;
        else if (i >= n - fade) v *= (n - 1 - i) / fade;
        out[i] = Math.max(-0.98, Math.min(0.98, v));
        if (c === 0) { const b = Math.min(299, Math.floor((i / n) * 300)); const av = Math.abs(out[i]); if (av > peaks[b]) peaks[b] = av; }
      }
    }
    const st = rr(-s.speed, s.speed);
    const rate = Math.pow(2, st / 12);
    const realLen = n / sr / rate;
    const life = logr(s.lifeMin, Math.max(s.lifeMin * 1.01, s.lifeMax));
    const reps = Math.max(1, Math.round(life / realLen));
    const tEnd = at + reps * realLen;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.value = rate;
    const nodes: AudioNode[] = [src];
    const osc: OscillatorNode[] = [];
    let node: AudioNode = src;
    let fxText = '';
    if (Math.random() < s.fx) {
      const kind = FX[Math.floor(Math.random() * FX.length)][0];
      const spec = drawFx(kind);
      const f: FxNode = buildFx(ctx, spec, at);
      node.connect(f.input);
      node = f.output;
      nodes.push(...f.nodes);
      osc.push(...f.osc);
      fxText = spec.text;
    }
    if (s.sepReg) {
      const eq = ctx.createBiquadFilter();
      eq.type = 'peaking';
      eq.frequency.value = REG[li % 5];
      eq.Q.value = 0.8;
      eq.gain.value = 6;
      node.connect(eq);
      node = eq;
      nodes.push(eq);
    }
    const pan = ctx.createStereoPanner();
    const nl = Math.max(1, s.layers);
    pan.pan.value = nl === 1 ? 0 : PANS[li % 5];
    const g = ctx.createGain();
    g.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(1, at + 0.004);
    g.gain.setValueAtTime(1, Math.max(at + 0.005, tEnd - 0.004));
    g.gain.linearRampToValueAtTime(0, tEnd);
    node.connect(pan).connect(g).connect(L.current[li].lg);
    nodes.push(pan, g);
    src.start(at);
    src.stop(tEnd + 0.02);
    for (const o of osc) o.stop(tEnd + 0.05);
    src.onended = () => { for (const x of nodes) { try { x.disconnect(); } catch { /* already gone */ } } };
    recParents.current.push(it.name);
    return { name: it.name, t0: at, tEnd, realLen, reps, rate, st, reverse: rev, ms: Math.round((n / sr) * 1000), fx: fxText, cent: best.d.cent, flat: best.d.flat, peaks, src, nodes, osc };
  };

  const tick = () => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const now = ctx.currentTime;
    const s = S.current;
    L.current.forEach((l, i) => {
      if (l.next && now >= l.next.t0) {
        l.cur = l.next;
        l.next = null;
        events.current.push({ layer: i, t: l.cur.t0 });
        l.lives.push(l.cur.tEnd - l.cur.t0);
        l.lens.push(l.cur.realLen);
        if (l.lives.length > 12) { l.lives.shift(); l.lens.shift(); }
      }
      if (l.cur && now >= l.cur.tEnd) l.cur = null;
      if (i >= s.layers) return;
      if (!l.cur && !l.next) {
        const lp = makeLoop(ctx, i, Math.max(now + 0.05, t00.current + i * s.stagger));
        if (lp) l.next = lp;
      } else if (l.cur && !l.next && now + 0.2 >= l.cur.tEnd) {
        const lp = makeLoop(ctx, i, l.cur.tEnd);
        if (lp) l.next = lp;
      }
    });
  };

  const stop = () => {
    if (timer.current != null) { clearInterval(timer.current); timer.current = null; }
    for (const l of L.current) {
      for (const lp of [l.cur, l.next]) {
        if (!lp) continue;
        try { lp.src.stop(); } catch { /* not started */ }
        for (const o of lp.osc) { try { o.stop(); } catch { /* not started */ } }
        for (const x of lp.nodes) { try { x.disconnect(); } catch { /* already gone */ } }
      }
      try { l.lg.disconnect(); } catch { /* already gone */ }
    }
    L.current = [];
    try { bus.current?.disconnect(); } catch { /* already gone */ }
    bus.current = null;
    setRunning(false);
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;

  const start = async () => {
    if (!poolRef.current.length) { setMsg({ text: 'drop a folder of sounds first', error: true }); return; }
    const ctx = await engine.ensure();
    if (ctx.state === 'suspended') await ctx.resume();
    stop();
    ctxRef.current = ctx;
    const b = ctx.createGain();
    b.gain.value = 0.7;
    b.connect(fxIn('loops', ctx));
    bus.current = b;
    L.current = [0, 1, 2, 3, 4].map((i) => {
      const lg = ctx.createGain();
      lg.connect(b);
      return { lg, cur: null, next: null, mute: muted[i], solo: soloed[i], lives: [], lens: [] };
    });
    applyGains();
    events.current = [];
    recParents.current = [];
    t00.current = ctx.currentTime + 0.1;
    timer.current = window.setInterval(tick, 40);
    tick();
    setRunning(true);
    setMsg(null);
  };

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.key === 'Escape') stopRef.current();
    };
    window.addEventListener('keydown', kd);
    return () => { window.removeEventListener('keydown', kd); stopRef.current(); };
  }, []);

  useEffect(() => {
    L.current.forEach((l, i) => { l.mute = muted[i]; l.solo = soloed[i]; });
    applyGains();
  }, [muted, soloed]);

  // ---- drawing
  useEffect(() => {
    const draw = () => {
      raf.current = requestAnimationFrame(draw);
      const cv = canvas.current;
      if (!cv) return;
      const g = cv.getContext('2d');
      if (!g) return;
      const W = cv.width;
      const H = cv.height;
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
      const ctx = ctxRef.current;
      const now = ctx ? ctx.currentTime : 0;
      const nl = S.current.layers;
      g.font = '11px "IBM Plex Mono", monospace';
      for (let i = 0; i < 5; i++) {
        const y = i * LANE;
        const col = HUES[i];
        const l = L.current[i];
        const on = i < nl;
        g.strokeStyle = '#222';
        g.strokeRect(0.5, y + 0.5, W - 1, LANE - 3);
        const lp = l?.cur;
        g.globalAlpha = on ? 1 : 0.25;
        g.fillStyle = col;
        g.fillRect(0, y, 4, LANE - 2);
        if (lp) {
          const mid = y + 32;
          g.fillStyle = col;
          const pk = lp.peaks;
          const x0 = 12;
          const ww = W - 24;
          for (let b = 0; b < 300; b++) {
            const h = Math.max(1, pk[b] * 26);
            g.fillRect(x0 + (b / 300) * ww, mid - h, Math.max(1, ww / 300 - 0.5), h * 2);
          }
          const ph = (((now - lp.t0) / lp.realLen) % 1 + 1) % 1;
          g.fillStyle = '#fff';
          g.fillRect(x0 + ph * ww, y + 4, 2, 56);
          const done = Math.min(lp.reps, Math.max(0, Math.floor((now - lp.t0) / lp.realLen) + 1));
          g.fillStyle = '#ddd';
          g.fillText(`${lp.name.slice(0, 28)} · ${lp.ms} ms · ${lp.st >= 0 ? '+' : ''}${lp.st.toFixed(1)} st${lp.reverse ? ' · reversed' : ''}${lp.fx ? ' · ' + lp.fx : ''}`, 12, y + 70 - 4 - 56 + 12);
          g.fillStyle = col;
          g.fillText(`${done}/${lp.reps}`, W - 70, y + 14);
        } else {
          g.fillStyle = '#555';
          g.fillText(on ? 'waiting' : 'off', 12, y + 16);
        }
        g.globalAlpha = 1;
      }
      // the changes of the last three minutes, one row per layer
      const ry = 5 * LANE + 8;
      g.fillStyle = '#777';
      g.fillText(`changes, last ${WINDOW} s`, 4, ry + 8);
      for (let i = 0; i < 5; i++) {
        const y = ry + 14 + i * 12;
        g.strokeStyle = '#1a1a1a';
        g.beginPath(); g.moveTo(0, y + 5.5); g.lineTo(W, y + 5.5); g.stroke();
        g.fillStyle = HUES[i];
        for (const e of events.current) {
          const x = W - ((now - e.t) / WINDOW) * W;
          if (e.layer === i && x >= 0 && x <= W) g.fillRect(x, y, 2, 10);
        }
      }
      // what regularity there is
      let ty = ry + 14 + 5 * 12 + 16;
      g.fillStyle = '#aaa';
      const l0 = L.current[0]?.cur;
      for (let i = 0; i < nl; i++) {
        const l = L.current[i];
        if (!l) continue;
        const lv = l.lives;
        let txt = `layer ${i + 1}: `;
        if (lv.length >= 2) {
          const m = lv.reduce((a, b) => a + b, 0) / lv.length;
          const sd = Math.sqrt(lv.reduce((a, b) => a + (b - m) * (b - m), 0) / lv.length);
          txt += `lives ${m.toFixed(1)} s, spread ${(sd / m * 100).toFixed(0)}%`;
        } else txt += 'lives: not enough yet';
        if (l.cur) txt += ` · loop ${(l.cur.realLen * 1000).toFixed(0)} ms`;
        if (i > 0 && l.cur && l0) txt += ` · ÷ layer 1 ≈ ${ratioText(l.cur.realLen / l0.realLen)}`;
        g.fillStyle = HUES[i];
        g.fillText(txt, 8, ty);
        ty += 15;
      }
    };
    raf.current = requestAnimationFrame(draw);
    return () => { if (raf.current != null) cancelAnimationFrame(raf.current); };
  }, []);

  // ---- loading sounds
  const add = async (blobs: { name: string; blob: Blob }[]) => {
    setBusy(true);
    const out: Item[] = [];
    let bad = 0;
    for (const f of blobs) {
      try {
        const raw = await decodeBlob(f.blob);
        const b = trimSilence(raw, -60);
        const mono = new Float32Array(b.length);
        for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / b.numberOfChannels; }
        if (b.duration > 0.06) out.push({ name: f.name.replace(/\.[^.]+$/, ''), buf: b, mono });
      } catch { bad++; }
    }
    setPool((p) => [...p, ...out]);
    setBusy(false);
    setMsg({ text: `${out.length} sounds added${bad ? ` · ${bad} could not be read` : ''}`, error: !out.length && bad > 0 });
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const files = await filesOf(e.dataTransfer);
    const list: File[] = [];
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) list.push(...(await unzip(f)));
      else list.push(f);
    }
    await add(list.filter((f) => AUDIO.test(f.name)).map((f) => ({ name: f.name, blob: f })));
  };

  const addSelected = async () => {
    if (!selected) { setMsg({ text: 'select a sound in the library first', error: true }); return; }
    const b = await getBuffer(selected.id);
    if (!b) { setMsg({ text: 'could not load that sound', error: true }); return; }
    const mono = new Float32Array(b.length);
    for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / b.numberOfChannels; }
    setPool((p) => [...p, { name: selected.name, buf: b, mono }]);
    setMsg({ text: `${selected.name} added` });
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
    const s = await addRendered({
      channels: take.channels, sampleRate: take.sampleRate, name: 'vinyl_loops', parents: [], tags: [],
      recipe: [{ module: 'Vinyl loops (played)', params: { layers, sounds: poolRef.current.length, minLoop, maxLoop, lifeMin, lifeMax, affinity } }],
    });
    useApp.getState().setLibraryTab('TRANSF');
    setMsg({ text: `saved ${s.name} to the library` });
  };

  const bar = (i: number) => (
    <div key={i} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
      <span style={{ color: HUES[i], width: 56 }}>layer {i + 1}</span>
      <Button small active={muted[i]} onClick={() => setMuted((m) => m.map((v, k) => (k === i ? !v : v)))}>mute</Button>
      <Button small active={soloed[i]} onClick={() => setSoloed((m) => m.map((v, k) => (k === i ? !v : v)))}>solo</Button>
    </div>
  );

  return (
    <ScreenFrame
      title="Vinyl loops"
      subtitle="instrument · turntable loops that change on their own time"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => { stop(); setView('chain'); }}>← Chain</Button>
            {running ? <Button primary onClick={stop} title="Escape also does this">■ stop</Button> : <Button primary disabled={!pool.length || busy} onClick={() => void start()}>▶ start</Button>}
            <Button disabled={!running && !recording} active={recording} onClick={() => void toggleRec()}>{recording ? '■ stop recording and save' : '● record performance → library'}</Button>
            <Button disabled={!selected} onClick={() => void addSelected()}>+ selected library sound</Button>
            <Button disabled={!pool.length} onClick={() => setPool([])}>empty the pool</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => void onDrop(e)}
            style={{ border: '1px dashed var(--line-strong)', padding: 14, fontSize: 13, color: pool.length ? 'var(--fg)' : 'var(--fg-dim)' }}
          >
            {busy ? 'reading sounds…' : pool.length ? `${pool.length} sounds in the pool. Drop more folders or .zip files to add to it.` : 'Drop a folder of sounds (or a .zip) here'}
          </div>
          <canvas ref={canvas} width={960} height={5 * LANE + 8 + 14 + 5 * 12 + 16 + 5 * 15 + 10} style={{ width: '100%', border: '1px solid var(--line-strong)', background: '#000' }} />
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>{[0, 1, 2, 3, 4].slice(0, layers).map(bar)}</div>
          <Panel title="Loops">
            <Slider label="layers" value={layers} min={1} max={5} step={1} format={(v) => `${v}`} onChange={setLayers} />
            <Slider label="shortest loop" value={minLoop} min={10} max={1000} step={5} format={(v) => `${v} ms`} onChange={setMinLoop} />
            <Slider label="longest loop" value={maxLoop} min={50} max={6000} step={10} format={(v) => `${v} ms`} onChange={setMaxLoop} />
            <Slider label="a loop lives (shortest)" value={lifeMin} min={1} max={120} step={1} format={(v) => `${v} s`} onChange={setLifeMin} />
            <Slider label="a loop lives (longest)" value={lifeMax} min={2} max={300} step={1} format={(v) => `${v} s`} onChange={setLifeMax} />
            <Slider label="speed drift (turntable pitch)" value={speed} min={0} max={12} step={0.5} format={(v) => `±${v} st`} onChange={setSpeed} />
            <Slider label="reversed" value={reverse} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setReverse} />
            <Slider label="effect on a new loop" value={fx} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setFx} />
            <Slider label="affinity (lengths drift toward ratios of the others)" value={affinity} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setAffinity} />
            <Slider label="stagger the layers' entry" value={stagger} min={0} max={20} step={0.5} format={(v) => `${v} s`} onChange={setStagger} />
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />cut at zero crossings (fewer clicks at the loop point)</label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={sepReg} onChange={(e) => setSepReg(e.target.checked)} />give each layer its own register (a boost at a different frequency)</label>
          </Panel>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Each loop repeats a whole number of times and is replaced at the end of its own cycle, so the changes fall on the loops' own lengths and not on a grid. Affinity is the only thing pulling the lengths toward simple ratios: at 0 the lengths are entirely random. New cuts are picked, out of six tries, for sounding least like the loops still playing. Settings take effect on the next loop that is cut.
          </span>
        </>
      }
    />
  );
}
