/**
 * Breathing loop: a looped region you play in real time. The loaded sound loops inside a region whose size (and
 * place) follow the pointer: drag up to open the region, down to close it. A smaller region repeats faster, so an
 * impact accelerates as it shrinks and slows as it opens, like something breathing. Both edges of the region fade.
 */
import { useEffect, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const VERSION = 1;
const loaded = new WeakSet<AudioContext>();
type Anchor = 'start' | 'centre' | 'end';

export function BreathView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [buf, setBuf] = useState<AudioBuffer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [size, setSize] = useState(1); // 0..1 on a log scale between the smallest loop and the whole sound
  const [pos, setPos] = useState(0); // anchor position, 0..1 of the sound
  const [zone, setZone] = useState<[number, number]>([0, 1]); // the part of the sound being played with, 0..1
  const [anchor, setAnchor] = useState<Anchor>('start');
  const [followX, setFollowX] = useState(false);
  const [minMs, setMinMs] = useState(4);
  const [maxPct, setMaxPct] = useState(100);
  const [fadeIn, setFadeIn] = useState(20);
  const [fadeOut, setFadeOut] = useState(60);
  const [smooth, setSmooth] = useState(25);
  const [rate, setRate] = useState(1);
  const [rev, setRev] = useState(false);
  const [gain, setGain] = useState(0.8);
  const [spring, setSpring] = useState(0);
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
  const zoneS = zone[0] * dur;
  const zoneE = zone[1] * dur;
  /** region in seconds for the current size, position and anchor, always inside the chosen zone */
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

  // the audio node
  useEffect(() => {
    let dead = false;
    void (async () => {
      const ctx = await engine.ensure();
      if (!loaded.has(ctx)) { await ctx.audioWorklet.addModule(`/breath-worklet.js?v=${VERSION}`); loaded.add(ctx); }
      if (dead) return;
      const n = new AudioWorkletNode(ctx, 'breath-processor', { outputChannelCount: [2] });
      n.port.onmessage = (e: MessageEvent) => { if (e.data.type === 'pos') setHead(e.data.pos); };
      n.connect(engine.input ?? ctx.destination);
      node.current = n;
      setMsg(null);
    })();
    return () => {
      dead = true;
      node.current?.disconnect();
      node.current = null;
    };
  }, []);

  // load the selected sound into the node
  useEffect(() => {
    let dead = false;
    setBuf(null);
    setZone([0, 1]);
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
    };
    put();
  }, [buf]); // eslint-disable-line react-hooks/exhaustive-deps

  // push controls
  useEffect(() => { const r = region(); send({ type: 'set', a: r.a, b: r.b }); }, [size, pos, anchor, minMs, maxPct, dur, zone]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { send({ type: 'set', fi: fadeIn / 1000, fo: fadeOut / 1000, rate, rev, gain, smooth: smooth / 1000 }); }, [fadeIn, fadeOut, rate, rev, gain, smooth]);
  useEffect(() => { send({ type: 'set', playing }); }, [playing]);
  useEffect(() => () => { send({ type: 'set', playing: false }); window.cancelAnimationFrame(springRaf.current); }, []);

  // space bar plays and stops
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.code === 'Space' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'BUTTON') { e.preventDefault(); setPlaying((p) => !p); }
      if (e.key === 'Escape') setPlaying(false);
    };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  }, []);

  // pictures: the whole sound with the zone, and the zone enlarged as the playing surface
  const sel = useRef<HTMLCanvasElement>(null);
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
    drawWave(sel.current, 0, dur, true);
    drawWave(canvas.current, zoneS, Math.max(zoneS + 0.005, zoneE), false);
  }, [buf, size, pos, anchor, minMs, maxPct, head, playing, dur, zone]); // eslint-disable-line react-hooks/exhaustive-deps

  // choosing the zone: drag on the whole sound to select; drag a yellow edge to adjust it; double-click for everything
  const selDrag = useRef<null | { kind: 'new' | 'l' | 'r'; at: number }>(null);
  const selT = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  };
  const selDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dur) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const t = selT(e);
    const px = 10 / e.currentTarget.getBoundingClientRect().width;
    if (Math.abs(t - zone[0]) < px) selDrag.current = { kind: 'l', at: t };
    else if (Math.abs(t - zone[1]) < px) selDrag.current = { kind: 'r', at: t };
    else { selDrag.current = { kind: 'new', at: t }; setZone([t, Math.min(1, t + 0.002)]); }
  };
  const selMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = selDrag.current;
    if (!d) return;
    const t = selT(e);
    const gap = Math.min(0.5, 0.01 / Math.max(0.05, dur));
    if (d.kind === 'l') setZone(([, z1]) => [Math.min(t, z1 - gap), z1]);
    else if (d.kind === 'r') setZone(([z0]) => [z0, Math.max(t, z0 + gap)]);
    else setZone([Math.min(d.at, t), Math.max(d.at, t, Math.min(d.at, t) + gap)]);
  };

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
            Choose any zone of the sound by dragging on the upper waveform, then press on the large one and drag: up opens the loop region, down closes it (with "Position follows pointer" left and right moves it inside the zone too). A short region repeats fast, so an impact speeds up as you shrink it and slows as you open it again; at a few milliseconds it turns into a tone. The fades soften both edges of the region.
          </span>
          <span className="label">1 · choose the zone to play with: drag on the sound (drag a yellow edge to adjust, double-click for the whole sound)</span>
          <canvas
            ref={sel}
            width={1200}
            height={110}
            onPointerDown={selDown}
            onPointerMove={selMove}
            onPointerUp={() => { selDrag.current = null; }}
            onDoubleClick={() => setZone([0, 1])}
            style={{ width: '100%', height: 110, border: '1px solid var(--line-strong)', touchAction: 'none', cursor: 'col-resize' }}
          />
          <div style={{ fontSize: 12 }}>zone {zoneS.toFixed(3)} s to {zoneE.toFixed(3)} s ({Math.round((zoneE - zoneS) * 1000)} ms)</div>
          <span className="label">2 · play the zone: press and drag, up opens the loop region, down closes it</span>
          <canvas
            ref={canvas}
            width={1200}
            height={260}
            onPointerDown={down}
            onPointerMove={(e) => dragging.current && fromPointer(e)}
            onPointerUp={up}
            style={{ width: '100%', height: 260, border: '1px solid var(--line-strong)', touchAction: 'none', cursor: 'ns-resize' }}
          />
          <div style={{ fontSize: 12 }}>loop {Math.round(r.len * 1000)} ms · repeats {r.len > 0 ? (rate / r.len).toFixed(r.len < 0.1 ? 0 : 1) : 0} per second · from {r.a.toFixed(3)} s to {r.b.toFixed(3)} s of {dur.toFixed(2)} s</div>
          <Panel title="Region">
            <Slider label="Size (also set by dragging up and down)" value={Math.round(size * 1000)} min={0} max={1000} step={1} format={() => `${Math.round(r.len * 1000)} ms`} onChange={(v) => setSize(v / 1000)} />
            <Slider label="Position" value={Math.round(pos * 1000)} min={0} max={1000} step={1} format={() => `${(pos * dur).toFixed(2)} s`} onChange={(v) => setPos(v / 1000)} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Position is the region's</span>
              <Select value={anchor} onChange={(v) => setAnchor(v as Anchor)} options={[{ value: 'start', label: 'start (shrinks towards it: for impacts)' }, { value: 'centre', label: 'centre (breathes around it)' }, { value: 'end', label: 'end' }]} />
              <Button small active={followX} onClick={() => setFollowX(!followX)}>{followX ? 'Position follows pointer' : 'Position stays put'}</Button>
            </div>
            <Slider label="Smallest loop" value={minMs} min={1} max={300} step={1} format={(v) => `${v} ms`} onChange={setMinMs} />
            <Slider label="Largest loop (share of the zone)" value={maxPct} min={5} max={100} step={1} format={(v) => `${v}%`} onChange={setMaxPct} />
            <Slider label="Release: spring back to the largest loop" value={spring} min={0} max={4000} step={50} format={(v) => (v === 0 ? 'stay where you let go' : `${v} ms`)} onChange={setSpring} />
          </Panel>
          <Panel title="Fades and smoothing">
            <Slider label="Fade in at the start of the region" value={fadeIn} min={0} max={1000} step={1} format={(v) => `${v} ms`} onChange={setFadeIn} />
            <Slider label="Fade out at the end of the region" value={fadeOut} min={0} max={1000} step={1} format={(v) => `${v} ms`} onChange={setFadeOut} />
            <Slider label="Region smoothing (how fast it follows the pointer)" value={smooth} min={2} max={500} step={1} format={(v) => `${v} ms`} onChange={setSmooth} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>The fades are never longer than the region itself: when it gets very small they shrink with it.</span>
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
