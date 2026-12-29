/**
 * Breathing loop: a looped region you play in real time. The loaded sound loops inside a region whose size (and
 * place) follow the pointer: drag up to open the region, down to close it. A smaller region repeats faster, so an
 * impact accelerates as it shrinks and slows as it opens, like something breathing. Both edges of the region fade.
 */
import { fxIn } from '../../audio/fxChannel';
import { useEffect, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { onsets } from '../../dsp/recipeFx';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const VERSION = 2;
const loaded = new WeakSet<AudioContext>();
type Anchor = 'start' | 'centre' | 'end';

/** the part of a channel under a frequency, with no delay (filtered forwards, then backwards) */
function lowOf(x: Float32Array, sr: number, hz: number) {
  const y = new Float32Array(x.length);
  const w = (2 * Math.PI * Math.min(hz, sr * 0.45)) / sr;
  const cs = Math.cos(w);
  const al = Math.sin(w) / (2 * Math.SQRT1_2);
  const a0 = 1 + al;
  const b0 = (1 - cs) / 2 / a0, b1 = (1 - cs) / a0, a1 = (-2 * cs) / a0, a2 = (1 - al) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  x1 = 0; x2 = 0; y1 = 0; y2 = 0;
  for (let i = y.length - 1; i >= 0; i--) {
    const u = y[i];
    const v = b0 * u + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = u; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}

export function BreathView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [buf, setBuf] = useState<AudioBuffer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [size, setSize] = useState(1); // 0..1 on a log scale between the smallest loop and the whole sound
  const [pos, setPos] = useState(0); // anchor position, 0..1 of the sound
  const [anchor, setAnchor] = useState<Anchor>('centre');
  const [followX, setFollowX] = useState(true);
  const [minMs, setMinMs] = useState(4);
  const [maxPct, setMaxPct] = useState(100);
  const [fadeIn, setFadeIn] = useState(20);
  const [fadeOut, setFadeOut] = useState(60);
  const [smooth, setSmooth] = useState(25);
  const [rate, setRate] = useState(1);
  const [rev, setRev] = useState(false);
  const [gain, setGain] = useState(0.8);
  const [spring, setSpring] = useState(0);
  // living loop: everything at 0 is the exact loop
  const [life, setLife] = useState(100);
  const [float, setFloat] = useState(0);
  const [wobble, setWobble] = useState(40);
  const [hold, setHold] = useState(false);
  const [edge, setEdge] = useState('wrap');
  const [drift, setDrift] = useState(0);
  const [wander, setWander] = useState(0);
  const [split, setSplit] = useState(false);
  const [xover, setXover] = useState(200);
  const [ratio, setRatio] = useState('1');
  const [glide, setGlide] = useState(0);
  const [glideCh, setGlideCh] = useState(0);
  const [events, setEvents] = useState(0);
  const [accent, setAccent] = useState('0');
  const [react, setReact] = useState(0);
  const [reso, setReso] = useState(0);
  const [resoHz, setResoHz] = useState(110);
  const [erode, setErode] = useState(0);
  const [freeze, setFreeze] = useState(0);
  const [scatter, setScatter] = useState(0);
  const [throws, setThrows] = useState(0);
  const [conv, setConv] = useState(0);
  const convs = useRef<{ c: ConvolverNode; g: GainNode }[] | null>(null);
  const convWhich = useRef(0);
  const convAmt = useRef(0);
  const [head, setHead] = useState(0);
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const node = useRef<AudioWorkletNode | null>(null);
  const rec = useRef<TapRecorder | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const peaks = useRef<Float32Array | null>(null);
  const springRaf = useRef(0);
  const dragging = useRef(false);

  const dur = buf?.duration ?? 0;
  const zoneS = 0;
  const zoneE = dur;
  /** region in seconds for the current size, position and anchor */
  const region = (sz = size, ps = pos) => {
    const zl = Math.max(0.005, zoneE - zoneS);
    const full = zl * (maxPct / 100);
    const min = Math.min(full, minMs / 1000);
    const len = min * Math.pow(full / Math.max(min, 1e-6), sz);
    const at = zoneS + ps * zl;
    let a = anchor === 'start' ? at : anchor === 'centre' ? at - len / 2 : at - len;
    a = Math.max(zoneS, Math.min(zoneE - len, a));
    return { a, b: a + len, len };
  };
  const send = (m: object) => node.current?.port.postMessage(m);
  const lf = life / 100;
  const living = () => ({
    type: 'set',
    float: (Math.min(100, hold ? Math.max(float, 60) : float) / 100) * lf,
    wobble: wobble / 100,
    pend: edge === 'pendulum',
    drift: (drift / 100) * lf,
    wander: (wander / 100) * lf,
    split,
    ratio: lf > 0 ? Number(ratio) : 1,
    glide: glide * lf,
    glideCh: (glideCh / 100) * lf,
    events: (events / 100) * lf,
    accent: lf > 0 ? Number(accent) : 0,
    react: (react / 100) * lf,
    reso: (reso / 100) * lf,
    resoHz,
    erode: (erode / 100) * lf,
    freeze: (freeze / 100) * lf,
    scatter: (scatter / 100) * lf,
    throwCh: (throws / 100) * lf,
  });
  /** the bass of the sound, for the bass and clicks split */
  const pushLow = (b: AudioBuffer) => {
    const lo = Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => lowOf(b.getChannelData(c), b.sampleRate, xover));
    node.current?.port.postMessage({ type: 'lo', lo }, lo.map((c) => c.buffer));
  };

  // the audio node
  useEffect(() => {
    let dead = false;
    void (async () => {
      const ctx = await engine.ensure();
      if (!loaded.has(ctx)) { await ctx.audioWorklet.addModule(`/breath-worklet.js?v=${VERSION}`); loaded.add(ctx); }
      if (dead) return;
      const n = new AudioWorkletNode(ctx, 'breath-processor', { numberOfOutputs: 2, outputChannelCount: [2, 2] });
      n.port.onmessage = (e: MessageEvent) => { if (e.data.type === 'pos') setHead(e.data.pos); };
      n.connect(fxIn('breath', ctx), 0);
      // convolution: the second output (the clicks) goes through two convolvers that take turns
      convs.current = [0, 1].map(() => {
        const c = ctx.createConvolver();
        const g = ctx.createGain();
        g.gain.value = 0;
        n.connect(c, 1);
        c.connect(g);
        g.connect(fxIn('breath', ctx));
        return { c, g };
      });
      node.current = n;
      setMsg(null);
    })();
    return () => {
      dead = true;
      node.current?.disconnect();
      node.current = null;
      convs.current?.forEach((x) => { x.c.disconnect(); x.g.disconnect(); });
      convs.current = null;
    };
  }, []);

  // load the selected sound into the node
  useEffect(() => {
    let dead = false;
    setBuf(null);
    peaks.current = null;
    if (!sound) return;
    void getBuffer(sound.id).then((b) => {
      if (dead || !b) return;
      setBuf(b);
      const n = 1200;
      const p = new Float32Array(n);
      const d = b.getChannelData(0);
      const per = Math.max(1, Math.floor(d.length / n));
      for (let i = 0; i < n; i++) { let m = 0; for (let j = i * per; j < Math.min(d.length, (i + 1) * per); j++) m = Math.max(m, Math.abs(d[j])); p[i] = m; }
      peaks.current = p;
    });
    return () => { dead = true; };
  }, [sound?.id]);
  useEffect(() => {
    if (!buf) return;
    let tries = 0;
    const put = () => {
      if (!node.current) { if (tries++ < 50) window.setTimeout(put, 100); return; }
      const ch = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => buf.getChannelData(c).slice());
      node.current.port.postMessage({ type: 'load', ch, sr: buf.sampleRate }, ch.map((c) => c.buffer));
      const r = region(1, 0);
      send({ type: 'set', a: r.a, b: r.b });
      send({ type: 'set', fi: fadeIn / 1000, fo: fadeOut / 1000, rate, rev, gain, smooth: smooth / 1000 });
      send(living());
      if (buf.duration <= 600) {
        const at = onsets(buf.getChannelData(0), buf.sampleRate, 0.6, Math.round(0.03 * buf.sampleRate));
        send({ type: 'slices', at: Float64Array.from(at) });
      }
      if (split) pushLow(buf);
    };
    put();
  }, [buf]); // eslint-disable-line react-hooks/exhaustive-deps

  // living loop controls
  useEffect(() => { send(living()); }, [life, float, wobble, hold, edge, drift, wander, split, ratio, glide, glideCh, events, accent, react, reso, resoHz, erode, freeze, scatter, throws]); // eslint-disable-line react-hooks/exhaustive-deps
  // the bass, worked out again a moment after the split or its frequency changes
  useEffect(() => {
    if (!buf || !split) return;
    const id = window.setTimeout(() => pushLow(buf), 250);
    return () => window.clearTimeout(id);
  }, [buf, split, xover]); // eslint-disable-line react-hooks/exhaustive-deps
  // convolution: every 7 seconds a new piece of the same sound becomes the colour the clicks ring with
  const convOn = conv > 0 && lf > 0;
  useEffect(() => {
    const amt = (conv / 100) * lf;
    convAmt.current = amt;
    const cv = convs.current;
    if (!cv) return;
    const ctx = cv[0].c.context;
    cv[convWhich.current].g.gain.setTargetAtTime(amt, ctx.currentTime, 0.1);
    if (amt <= 0) cv[1 - convWhich.current].g.gain.setTargetAtTime(0, ctx.currentTime, 0.1);
  }, [conv, lf]);
  useEffect(() => {
    const cv = convs.current;
    if (!cv || !buf || !convOn) return;
    const ctx = cv[0].c.context;
    const swap = () => {
      const w = 1 - convWhich.current;
      try {
        const n = Math.max(64, Math.round((0.05 + Math.random() * 0.45) * buf.sampleRate));
        const at = Math.floor(Math.random() * Math.max(1, buf.length - n));
        const ir = ctx.createBuffer(2, n, ctx.sampleRate);
        for (let c = 0; c < 2; c++) {
          const src = buf.getChannelData(Math.min(c, buf.numberOfChannels - 1));
          const d = ir.getChannelData(c);
          for (let j = 0; j < n; j++) d[j] = at + j < src.length ? src[at + j] * Math.min(1, j / 64) * Math.pow(1 - j / n, 2) : 0;
        }
        cv[w].c.buffer = ir;
      } catch { return; }
      convWhich.current = w;
      cv[w].g.gain.setTargetAtTime(convAmt.current, ctx.currentTime, 0.4);
      cv[1 - w].g.gain.setTargetAtTime(0, ctx.currentTime, 0.4);
    };
    swap();
    const id = window.setInterval(swap, 7000);
    return () => window.clearInterval(id);
  }, [buf, convOn]);

  // push controls
  useEffect(() => { const r = region(); send({ type: 'set', a: r.a, b: r.b }); }, [size, pos, anchor, minMs, maxPct, dur]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { send({ type: 'set', fi: fadeIn / 1000, fo: fadeOut / 1000, rate, rev, gain, smooth: smooth / 1000 }); }, [fadeIn, fadeOut, rate, rev, gain, smooth]);
  useEffect(() => { send({ type: 'set', playing }); }, [playing]);
  useEffect(() => () => { send({ type: 'set', playing: false }); window.cancelAnimationFrame(springRaf.current); }, []);

  // space bar plays and stops
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.code === 'Space' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'BUTTON') { e.preventDefault(); setPlaying((p) => !p); }
      if (e.key === 'Escape') setPlaying(false);
      if (e.code === 'KeyF' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA' && !e.metaKey && !e.ctrlKey) setHold(true);
    };
    const ku = (e: KeyboardEvent) => { if (e.code === 'KeyF') setHold(false); };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); };
  }, []);

  // the waveform with the loop region drawn on it
  const drawWave = (c: HTMLCanvasElement | null, v0: number, v1: number, showZone: boolean) => {
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const W = c.width;
    const H = c.height;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    const d = buf?.getChannelData(0);
    if (!d || !dur) return;
    const x2s = (x: number) => v0 + (x / W) * (v1 - v0);
    const s2x = (t: number) => ((t - v0) / (v1 - v0)) * W;
    g.fillStyle = '#2a2a2a';
    for (let x = 0; x < W; x++) {
      const i0 = Math.max(0, Math.floor(x2s(x) * buf!.sampleRate));
      const i1 = Math.min(d.length, Math.max(i0 + 1, Math.floor(x2s(x + 1) * buf!.sampleRate)));
      const step = Math.max(1, Math.floor((i1 - i0) / 64));
      let m = 0;
      for (let i = i0; i < i1; i += step) m = Math.max(m, Math.abs(d[i]));
      const h = m * H * 0.46;
      g.fillRect(x, H / 2 - h, 1, h * 2);
    }
    if (showZone) {
      g.fillStyle = 'rgba(0,0,0,0.62)';
      g.fillRect(0, 0, s2x(zoneS), H);
      g.fillRect(s2x(zoneE), 0, W - s2x(zoneE), H);
      g.fillStyle = '#ffb000';
      g.fillRect(s2x(zoneS), 0, 2, H);
      g.fillRect(s2x(zoneE) - 2, 0, 2, H);
    }
    const r = region();
    g.fillStyle = 'rgba(0,255,156,0.22)';
    g.fillRect(s2x(r.a), 0, Math.max(1, s2x(r.b) - s2x(r.a)), H);
    g.fillStyle = '#00ff9c';
    g.fillRect(s2x(r.a), 0, 2, H);
    g.fillRect(s2x(r.b) - 1, 0, 2, H);
    if (playing && head >= v0 && head <= v1) { g.fillStyle = '#fff'; g.fillRect(s2x(head), 0, 1, H); }
  };
  useEffect(() => {
    drawWave(canvas.current, 0, dur, false);
  }, [buf, size, pos, anchor, minMs, maxPct, head, playing, dur]); // eslint-disable-line react-hooks/exhaustive-deps

  const fromPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setSize(Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height)));
    if (followX) setPos(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    window.cancelAnimationFrame(springRaf.current);
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    setPlaying(true);
    fromPointer(e);
  };
  const up = () => {
    dragging.current = false;
    if (spring <= 0) return;
    const from = size;
    const t0 = performance.now();
    const step = () => {
      if (dragging.current) return;
      const u = Math.min(1, (performance.now() - t0) / spring);
      setSize(from + (1 - from) * (1 - Math.pow(1 - u, 2)));
      if (u < 1) springRaf.current = window.requestAnimationFrame(step);
    };
    springRaf.current = window.requestAnimationFrame(step);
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
    const s = await addRendered({ channels: take.channels, sampleRate: take.sampleRate, name: `${sound?.name ?? 'sound'}_breath`, parents: sound ? [sound.id] : [], tags: sound ? [...sound.tags] : [], recipe: [{ module: 'Breathing loop (played)', params: { fadeIn, fadeOut, minMs, rate } }] });
    useApp.getState().setLibraryTab('TRANSF');
    setMsg({ text: `saved ${s.name} to the library` });
  };

  const pc = (v: number) => (v === 0 ? 'off' : `${v}%`);
  /* presets: every parameter of the instrument (not the sound), kept in this browser */
  const params: Record<string, [unknown, (v: never) => void]> = {
    size: [size, setSize], pos: [pos, setPos], anchor: [anchor, setAnchor], followX: [followX, setFollowX], minMs: [minMs, setMinMs], maxPct: [maxPct, setMaxPct],
    fadeIn: [fadeIn, setFadeIn], fadeOut: [fadeOut, setFadeOut], smooth: [smooth, setSmooth], rate: [rate, setRate], rev: [rev, setRev], gain: [gain, setGain], spring: [spring, setSpring],
    life: [life, setLife], float: [float, setFloat], wobble: [wobble, setWobble], edge: [edge, setEdge], drift: [drift, setDrift], wander: [wander, setWander],
    split: [split, setSplit], xover: [xover, setXover], ratio: [ratio, setRatio], glide: [glide, setGlide], glideCh: [glideCh, setGlideCh], events: [events, setEvents], accent: [accent, setAccent],
    react: [react, setReact], reso: [reso, setReso], resoHz: [resoHz, setResoHz], erode: [erode, setErode], freeze: [freeze, setFreeze], scatter: [scatter, setScatter], throws: [throws, setThrows], conv: [conv, setConv],
  };
  const [presets, setPresets] = useState<{ name: string; s: Record<string, unknown> }[]>(() => {
    try { const v = JSON.parse(localStorage.getItem('unpoint.breath.presets') ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  });
  const [presetName, setPresetName] = useState('');
  const [keepRegion, setKeepRegion] = useState(false);
  const keepPresets = (next: typeof presets) => {
    setPresets(next);
    try { localStorage.setItem('unpoint.breath.presets', JSON.stringify(next)); } catch { setMsg({ text: 'the browser would not store the presets', error: true }); }
  };
  const savePreset = () => {
    const name = presetName.trim();
    if (!name) { setMsg({ text: 'give the preset a name first', error: true }); return; }
    const snap = Object.fromEntries(Object.entries(params).map(([k, [v]]) => [k, v]));
    keepPresets([...presets.filter((x) => x.name !== name), { name, s: snap }].sort((x, y) => x.name.localeCompare(y.name)));
    setMsg({ text: `preset "${name}" stored` });
  };
  const loadPreset = (name: string) => {
    const pr = presets.find((x) => x.name === name);
    if (!pr) return;
    for (const [k, v] of Object.entries(pr.s)) {
      if (!(k in params) || v === undefined || v === null) continue;
      if (keepRegion && (k === 'size' || k === 'pos' || k === 'anchor')) continue;
      params[k][1](v as never);
    }
    setPresetName(name);
    setMsg({ text: `preset "${name}" loaded` });
  };
  const deletePreset = () => {
    const name = presetName.trim();
    if (!presets.some((x) => x.name === name)) return;
    keepPresets(presets.filter((x) => x.name !== name));
    setMsg({ text: `preset "${name}" deleted` });
  };

  const mechanical = () => {
    setFloat(0); setDrift(0); setWander(0); setGlide(0); setGlideCh(0); setEvents(0); setAccent('0'); setRatio('1');
    setReact(0); setReso(0); setErode(0); setFreeze(0); setScatter(0); setThrows(0); setConv(0);
  };
  const r = region();
  return (
    <ScreenFrame
      title="Breathing loop"
      subtitle="instrument · loop region you play with the pointer"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button active={playing} onClick={() => setPlaying(!playing)}>{playing ? '■ Stop (space)' : '▶ Play (space)'}</Button>
            <Button active={recording} onClick={toggleRec}>{recording ? '■ Stop · save to library' : '● Record performance → library'}</Button>
          </div>
          {!sound && <div style={{ color: 'var(--danger)', fontSize: 13 }}>select a sound in the library first</div>}
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Press anywhere on the waveform and drag. Left and right moves the loop region freely along the sound; the height sets how wide it is: near the top it is wide, near the bottom it is narrow. A short region repeats fast, so an impact speeds up as you shrink it and slows as you open it again; at a few milliseconds it turns into a tone. The fades soften both edges of the region.
          </span>
          <canvas
            ref={canvas}
            width={1200}
            height={260}
            onPointerDown={down}
            onPointerMove={(e) => dragging.current && fromPointer(e)}
            onPointerUp={up}
            style={{ width: '100%', height: 260, border: '1px solid var(--line-strong)', touchAction: 'none', cursor: 'crosshair' }}
          />
          <div style={{ fontSize: 12 }}>loop {Math.round(r.len * 1000)} ms · repeats {r.len > 0 ? (rate / r.len).toFixed(r.len < 0.1 ? 0 : 1) : 0} per second · from {r.a.toFixed(3)} s to {r.b.toFixed(3)} s of {dur.toFixed(2)} s</div>
          <Panel title={`Presets · ${presets.length}`} aside={<span className="label">every parameter, not the sound</span>}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select value={presets.some((x) => x.name === presetName) ? presetName : ''} onChange={(e) => e.target.value && loadPreset(e.target.value)} aria-label="load a preset" style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '8px 10px' }}>
                <option value="">{presets.length ? 'load a preset…' : 'no presets yet'}</option>
                {presets.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
              </select>
              <input value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder="preset name" style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '8px 10px', width: 170, fontFamily: 'inherit' }} />
              <Button small primary onClick={savePreset}>save</Button>
              <Button small disabled={!presets.some((x) => x.name === presetName.trim())} onClick={deletePreset}>delete</Button>
              <Button small active={keepRegion} onClick={() => setKeepRegion(!keepRegion)} title="on: loading a preset leaves the loop's size and position where they are">{keepRegion ? 'loading keeps the region' : 'loading moves the region'}</Button>
            </div>
          </Panel>
          <Panel title="Region">
            <Slider label="Size (also set by dragging up and down)" value={Math.round(size * 1000)} min={0} max={1000} step={1} format={() => `${Math.round(r.len * 1000)} ms`} onChange={(v) => setSize(v / 1000)} />
            <Slider label="Position" value={Math.round(pos * 1000)} min={0} max={1000} step={1} format={() => `${(pos * dur).toFixed(2)} s`} onChange={(v) => setPos(v / 1000)} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Position is the region's</span>
              <Select value={anchor} onChange={(v) => setAnchor(v as Anchor)} options={[{ value: 'start', label: 'start (shrinks towards it: for impacts)' }, { value: 'centre', label: 'centre (breathes around it)' }, { value: 'end', label: 'end' }]} />
              <Button small active={followX} onClick={() => setFollowX(!followX)}>{followX ? 'Position follows pointer' : 'Position stays put'}</Button>
            </div>
            <Slider label="Smallest loop" value={minMs} min={1} max={300} step={1} format={(v) => `${v} ms`} onChange={setMinMs} />
            <Slider label="Largest loop (share of the sound)" value={maxPct} min={5} max={100} step={1} format={(v) => `${v}%`} onChange={setMaxPct} />
            <Slider label="Release: spring back to the largest loop" value={spring} min={0} max={4000} step={50} format={(v) => (v === 0 ? 'stay where you let go' : `${v} ms`)} onChange={setSpring} />
          </Panel>
          <Panel title="Fades and smoothing">
            <Slider label="Fade in at the start of the region" value={fadeIn} min={0} max={1000} step={1} format={(v) => `${v} ms`} onChange={setFadeIn} />
            <Slider label="Fade out at the end of the region" value={fadeOut} min={0} max={1000} step={1} format={(v) => `${v} ms`} onChange={setFadeOut} />
            <Slider label="Region smoothing (how fast it follows the pointer)" value={smooth} min={2} max={500} step={1} format={(v) => `${v} ms`} onChange={setSmooth} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>The fades are never longer than the region itself: when it gets very small they shrink with it.</span>
          </Panel>
          <Panel title="Living loop" aside={<Button small onClick={mechanical}>Mechanical (all off)</Button>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
              With everything at 0 the loop is exact, the same every pass. Each control below lets it move a little. Life scales all of them at once.
            </span>
            <Slider label="Life (scales everything below)" value={life} min={0} max={100} step={1} format={pc} onChange={setLife} />
            <Slider label="Float: how loosely the playhead holds to the exact loop" value={float} min={0} max={100} step={1} format={(v) => (v === 0 ? 'mechanical' : `${v}%`)} onChange={setFloat} />
            <Slider label="Wobble: how much the floating playhead wanders" value={wobble} min={0} max={100} step={1} format={pc} onChange={setWobble} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Button small active={hold} onPointerDown={() => setHold(true)} onPointerUp={() => setHold(false)} onPointerLeave={() => setHold(false)}>Hold to float (or hold F)</Button>
              <span className="label">At the edge</span>
              <Select value={edge} onChange={setEdge} options={[{ value: 'wrap', label: 'jump back to the start' }, { value: 'pendulum', label: 'turn around (pendulum)' }]} />
            </div>
          </Panel>
          <Panel title="Each pass a little different">
            <Slider label="Drift: level and brightness change from pass to pass" value={drift} min={0} max={100} step={1} format={pc} onChange={setDrift} />
            <Slider label="Wander zone: how far outside the region a pass may start" value={wander} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off' : `${v}% of the loop`)} onChange={setWander} />
            <Slider label="Small glide on most passes" value={glide} min={0} max={50} step={1} format={(v) => (v === 0 ? 'off' : `up to ${v} cents`)} onChange={setGlide} />
            <Slider label="Large glide (3 to 12 semitones): how often" value={glideCh} min={0} max={50} step={1} format={pc} onChange={setGlideCh} />
            <Slider label="A pass is skipped, reversed or repeated in pieces: how often" value={events} min={0} max={50} step={1} format={pc} onChange={setEvents} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Accent</span>
              <Select value={accent} onChange={setAccent} options={[{ value: '0', label: 'none' }, { value: '3', label: 'every 3rd pass' }, { value: '5', label: 'every 5th pass' }, { value: '7', label: 'every 7th pass' }]} />
            </div>
          </Panel>
          <Panel title="Bass and clicks">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Button small active={split} onClick={() => setSplit(!split)}>{split ? 'split: bass stays steady, clicks move' : 'not split: the whole sound moves'}</Button>
              <span className="label">Clicks loop length</span>
              <Select value={ratio} onChange={setRatio} options={[{ value: '1', label: 'same as the bass' }, { value: '0.99', label: '99% (slow phasing)' }, { value: '0.8', label: '80% (4 against 5)' }, { value: '0.75', label: '75% (3 against 4)' }, { value: '0.5', label: '50%' }]} />
            </div>
            <Slider label="Split at" value={xover} min={60} max={600} step={5} format={(v) => `${v} Hz`} onChange={setXover} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
              When split, skips, reverses, repeats, scatter, erode and throws touch the clicks only. The bass floats and drifts much less.
            </span>
          </Panel>
          <Panel title="Behaviours (best one or two at a time)">
            <Slider label="React: each click ducks the bass and dips its pitch (needs the split)" value={react} min={0} max={100} step={1} format={pc} onChange={setReact} />
            <Slider label="Resonate: clicks ring tuned resonators" value={reso} min={0} max={100} step={1} format={pc} onChange={setReso} />
            <Slider label="Resonate: lowest note" value={resoHz} min={40} max={440} step={1} format={(v) => `${v} Hz`} onChange={setResoHz} />
            <Slider label="Erode: each pass wears the sound down" value={erode} min={0} max={100} step={1} format={pc} onChange={setErode} />
            <div><Button small onClick={() => send({ type: 'heal' })}>Heal: bring the original sound back</Button></div>
            <Slider label="Freeze: now and then a moment is held as a drone" value={freeze} min={0} max={100} step={1} format={pc} onChange={setFreeze} />
            <Slider label="Scatter: at a transient, jump to another one" value={scatter} min={0} max={100} step={1} format={pc} onChange={setScatter} />
            <Slider label="Throws: one pass is sent to an echo: how often" value={throws} min={0} max={50} step={1} format={pc} onChange={setThrows} />
            <Slider label="Convolution: clicks ring with a piece of the same sound" value={conv} min={0} max={100} step={1} format={pc} onChange={setConv} />
          </Panel>
          <Panel title="Playback">
            <Slider label="Speed and pitch" value={rate} min={0.1} max={4} step={0.01} format={(v) => `×${v.toFixed(2)}`} onChange={setRate} />
            <Slider label="Volume" value={Math.round(gain * 100)} min={0} max={150} step={1} format={(v) => `${v}%`} onChange={(v) => setGain(v / 100)} />
            <Button small active={rev} onClick={() => setRev(!rev)}>{rev ? 'playing backwards' : 'playing forwards'}</Button>
          </Panel>
        </>
      }
    />
  );
}
