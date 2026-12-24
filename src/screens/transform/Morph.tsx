/**
 * Reel & Genes: a Morphagene-style instrument. A reel (the selected sound, plus anything you append or record) is cut
 * into splices; the machine plays short overlapping genes from the current splice. Live playback and the committed
 * render share the same gene planner (dsp/morph.ts), so a commit is what you heard.
 */
import { fxIn } from '../../audio/fxChannel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Recorder } from '../../audio/recorder';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { findGrains } from '../../dsp/granular';
import { DEFAULT_MORPH, newPlan, overlapOf, planGenes, renderMorph, spliceList } from '../../dsp/morph';
import type { MorphParams, PlanState } from '../../dsp/morph';
import { cubic } from '../../dsp/util';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

interface Reel { ch: Float32Array[]; sr: number }
type Msg = { text: string; error?: boolean } | null;

const resampleTo = (d: Float32Array, from: number, to: number) => {
  if (from === to) return d;
  const r = from / to;
  return Float32Array.from({ length: Math.floor(d.length / r) }, (_, i) => cubic(d, i * r));
};
const morphZone = (m: number) => (m < 0.25 ? 'gaps between genes' : m < 0.5 ? 'genes touch, then overlap' : m < 0.75 ? 'two to four layers' : m < 1 ? 'four layers, some at random pitch' : 'four layers, many random-pitch ghosts');

export function MorphView() {
  const setView = useApp((s) => s.setView);
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const sounds = useApp((s) => s.sounds);
  const [reel, setReel] = useState<Reel | null>(null);
  const [edges, setEdges] = useState<number[]>([0, 1]);
  const [p, setP] = useState<MorphParams>(DEFAULT_MORPH);
  const [sos, setSos] = useState(0);
  const [tool, setTool] = useState<'select' | 'add'>('select');
  const [playing, setPlaying] = useState(false);
  const [head, setHead] = useState<number | null>(null);
  const [secs, setSecs] = useState(20);
  const [auto, setAuto] = useState(8);
  const [append, setAppend] = useState('');
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  const dur = reel ? reel.ch[0].length / reel.sr : 0;
  const splices = useMemo(() => spliceList(edges), [edges]);
  const live = useRef({ p, splices, reel, edges });
  live.current = { p, splices, reel, edges };

  // load the selected sound as a fresh reel
  useEffect(() => {
    let dead = false;
    stop();
    setReel(null);
    if (!sound) return;
    void getBuffer(sound.id).then((b) => {
      if (dead || !b) return;
      const ch = Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c).slice());
      setReel({ ch, sr: b.sampleRate });
      setEdges([0, b.duration]);
      setP((q) => ({ ...q, organize: 1 }));
    });
    return () => { dead = true; };
  }, [sound?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- live player
  const player = useRef<{ timer: number; t0: number; st: PlanState; ctx: AudioContext; buf: AudioBuffer; rev: AudioBuffer; nodes: Set<AudioBufferSourceNode>; last: number } | null>(null);

  const start = async () => {
    const L = live.current;
    if (!L.reel || player.current) return;
    const ctx = await engine.ensure();
    const mk = (flip: boolean) => {
      const b = ctx.createBuffer(L.reel!.ch.length, L.reel!.ch[0].length, L.reel!.sr);
      L.reel!.ch.forEach((d, c) => b.copyToChannel((flip ? Float32Array.from(d).reverse() : d) as Float32Array<ArrayBuffer>, c));
      return b;
    };
    const buf = mk(false);
    const rev = mk(true);
    const D = buf.duration;
    const st = newPlan(Math.floor(Math.random() * 999));
    const t0 = ctx.currentTime + 0.06;
    const nodes = new Set<AudioBufferSourceNode>();
    const pl = { timer: 0, t0, st, ctx, buf, rev, nodes, last: 0 };
    const curve = Float32Array.from({ length: 48 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / 48));
    pl.timer = window.setInterval(() => {
      const now = ctx.currentTime - t0;
      const cur = live.current;
      const genes = planGenes(spliceList(cur.edges), cur.p, st, now + 0.2);
      for (const g of genes) {
        const when = Math.max(ctx.currentTime, t0 + g.at);
        const src = ctx.createBufferSource();
        src.buffer = g.reverse ? rev : buf;
        src.loop = true;
        src.loopStart = g.reverse ? D - g.b : g.a;
        src.loopEnd = g.reverse ? D - g.a : g.b;
        src.playbackRate.value = g.rate;
        const gn = ctx.createGain();
        gn.gain.value = 0;
        gn.gain.setValueCurveAtTime(curve.map((x) => x * g.gain), when, Math.max(0.004, g.dur));
        src.connect(gn).connect(fxIn('morph', ctx));
        const off = g.reverse ? D - g.src : g.src;
        src.start(when, Math.min(Math.max(0, off), D - 0.001));
        src.stop(when + g.dur + 0.02);
        nodes.add(src);
        src.onended = () => nodes.delete(src);
        pl.last = g.src;
      }
    }, 25);
    player.current = pl;
    setPlaying(true);
    const tick = window.setInterval(() => { if (!player.current) window.clearInterval(tick); else setHead(player.current.last); }, 90);
  };
  function stop() {
    const pl = player.current;
    if (!pl) return;
    window.clearInterval(pl.timer);
    pl.nodes.forEach((n) => { try { n.stop(); } catch { /* done */ } });
    player.current = null;
    setPlaying(false);
    setHead(null);
  }
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps
  // a new reel (appended / recorded) needs fresh buffers
  useEffect(() => { if (player.current) { stop(); void start(); } }, [reel]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- reel drawing
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const g = c.getContext('2d');
    if (!g) return;
    const W = c.width; const H = c.height;
    const css = getComputedStyle(document.documentElement);
    g.fillStyle = css.getPropertyValue('--bg') || '#000';
    g.fillRect(0, 0, W, H);
    if (!reel || dur <= 0) return;
    const accent = css.getPropertyValue('--accent') || '#00ff9c';
    const cur = Math.min(splices.length - 1, Math.max(0, Math.round(p.organize) - 1));
    if (splices[cur]) { g.fillStyle = 'rgba(0,255,156,0.12)'; g.fillRect((splices[cur][0] / dur) * W, 0, ((splices[cur][1] - splices[cur][0]) / dur) * W, H); }
    const d = reel.ch[0];
    g.fillStyle = accent;
    const per = d.length / W;
    for (let x = 0; x < W; x++) {
      let lo = 0; let hi = 0;
      const a = Math.floor(x * per); const b = Math.min(d.length, Math.floor((x + 1) * per) + 1);
      for (let i = a; i < b; i += Math.max(1, Math.floor((b - a) / 24))) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); }
      g.fillRect(x, H / 2 - hi * (H / 2), 1, Math.max(1, (hi - lo) * (H / 2)));
    }
    g.strokeStyle = '#ffb454';
    edges.slice(1, -1).forEach((e) => { const x = Math.round((e / dur) * W) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); });
    if (head !== null) { g.strokeStyle = '#fff'; const x = Math.round((head / dur) * W) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
  }, [reel, edges, splices, p.organize, head, dur]);

  const clickReel = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!reel) return;
    const r = e.currentTarget.getBoundingClientRect();
    const t = ((e.clientX - r.left) / r.width) * dur;
    if (tool === 'add') setEdges((es) => [...new Set([...es, t])].sort((x, y) => x - y));
    else {
      const i = splices.findIndex(([a, b]) => t >= a && t < b);
      if (i >= 0) setP((q) => ({ ...q, organize: i + 1 }));
    }
  };

  // ---------------------------------------------------------------- reel editing
  const equalSplices = () => setEdges(Array.from({ length: auto + 1 }, (_, i) => (i / auto) * dur));
  const transientSplices = () => {
    if (!reel) return;
    const m = reel.ch[0];
    const ons = findGrains(m, reel.sr, 18, 60).map((s) => s / reel.sr).filter((t) => t > 0.01 && t < dur - 0.01);
    setEdges([0, ...ons, dur]);
    setMsg({ text: `${ons.length + 1} splices at transients` });
  };
  const appendSound = async () => {
    if (!reel || !append) return;
    const b = await getBuffer(append);
    if (!b) return;
    const add = Array.from({ length: reel.ch.length }, (_, c) => resampleTo(b.getChannelData(Math.min(c, b.numberOfChannels - 1)), b.sampleRate, reel.sr));
    const ch = reel.ch.map((d, c) => { const o = new Float32Array(d.length + add[c].length); o.set(d); o.set(add[c], d.length); return o; });
    setEdges((es) => [...es.slice(0, -1), dur, dur + add[0].length / reel.sr].filter((v, i, a) => i === 0 || v > a[i - 1] + 0.001));
    setReel({ ch, sr: reel.sr });
    setMsg({ text: 'appended as a new splice' });
  };
  const rec = useRef<Recorder | null>(null);
  const toggleRec = async () => {
    if (!reel) return;
    if (!recording) {
      try { rec.current = new Recorder(); await rec.current.start(); setRecording(true); } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'could not start the microphone', error: true }); }
      return;
    }
    const take = await rec.current?.stop();
    rec.current = null;
    setRecording(false);
    if (!take) return;
    const b = await decodeBlob(take.blob);
    const nw = reel.ch.map((_, c) => resampleTo(b.getChannelData(Math.min(c, b.numberOfChannels - 1)), b.sampleRate, reel.sr));
    if (sos <= 0) {
      const ch = reel.ch.map((d, c) => { const o = new Float32Array(d.length + nw[c].length); o.set(d); o.set(nw[c], d.length); return o; });
      setEdges((es) => [...es.slice(0, -1), dur, dur + nw[0].length / reel.sr].filter((v, i, a) => i === 0 || v > a[i - 1] + 0.001));
      setReel({ ch, sr: reel.sr });
      setMsg({ text: 'recorded as a new splice at the end of the reel' });
    } else {
      const cur = splices[Math.min(splices.length - 1, Math.max(0, Math.round(p.organize) - 1))];
      const s0 = Math.round(cur[0] * reel.sr);
      const s1 = Math.round(cur[1] * reel.sr);
      const ch = reel.ch.map((d, c) => { const o = d.slice(); for (let i = s0; i < s1; i++) o[i] = d[i] * sos + (nw[c][i - s0] ?? 0); return o; });
      setReel({ ch, sr: reel.sr });
      setMsg({ text: `overdubbed onto splice ${Math.round(p.organize)} (old sound kept at ${Math.round(sos * 100)}%)` });
    }
  };

  const commit = async () => {
    if (!reel || !sound) return;
    setMsg({ text: 'rendering…' });
    try {
      const out = renderMorph(reel.ch, reel.sr, edges, p, secs, Math.floor(Math.random() * 999));
      const s = await addRendered({ channels: out, sampleRate: reel.sr, name: `${sound.name}_reel`, parents: [sound.id], tags: [...sound.tags], recipe: [{ module: 'Reel & Genes', params: { ...p, seconds: secs, splices: spliceList(edges).length } }] });
      useApp.getState().setLibraryTab('TRANSF');
      setMsg({ text: `committed ${s.name} (${secs} s) to the library` });
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'render failed', error: true }); }
  };

  const geneMs = (() => { const L = splices[Math.min(splices.length - 1, Math.max(0, Math.round(p.organize) - 1))]; const mx = L ? Math.min(12, L[1] - L[0]) : 1; return Math.max(8, mx * Math.pow(0.008 / mx, 1 - p.size) * 1000); })();
  const set = (patch: Partial<MorphParams>) => setP((q) => ({ ...q, ...patch }));
  const st12 = (r: number) => `${r >= 0 ? '+' : ''}${(12 * Math.log2(Math.max(0.02, Math.abs(r)))).toFixed(1)} st${r < 0 ? ' reverse' : ''}`;

  return (
    <ScreenFrame
      title="Reel & Genes"
      subtitle="instrument · Morphagene-style: a reel, splices and genes"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button primary disabled={!reel} onClick={() => (playing ? stop() : void start())}>{playing ? '■ Stop' : '▶ Play'}</Button>
            <Button disabled={!reel} onClick={commit} title="renders the machine for the length below with the current settings and saves it to the library">▸ Commit {secs} s → library</Button>
            <Slider inline label="Commit length" value={secs} min={2} max={180} step={1} format={(v) => `${v} s`} onChange={setSecs} />
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          {!sound && <div className="placeholder">pick a sound from the library: it becomes the reel</div>}
          {reel && (
            <>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
                The reel is divided into <b>{splices.length}</b> splice{splices.length === 1 ? '' : 's'} (orange lines). The machine plays <b>genes</b>, short windows of the current splice (lit green). Click a splice to choose it; use “Add splice” to click new markers in. This follows the Morphagene's controls as described in its manual; it is software, not the hardware, so edge cases will differ.
              </span>
              <canvas ref={canvas} width={1000} height={130} onClick={clickReel} style={{ width: '100%', height: 130, border: '1px solid var(--line-strong)', cursor: tool === 'add' ? 'crosshair' : 'pointer' }} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <Button active={tool === 'select'} onClick={() => setTool('select')}>Select splice</Button>
                <Button active={tool === 'add'} onClick={() => setTool('add')}>Add splice</Button>
                <Button onClick={() => setEdges((es) => (es.length > 2 ? [...es.slice(0, -2), es[es.length - 1]] : es))}>Remove last</Button>
                <Button onClick={() => setEdges([0, dur])}>One splice</Button>
                <Button onClick={transientSplices}>At transients</Button>
                <Slider inline label="Equal" value={auto} min={2} max={64} step={1} onChange={setAuto} />
                <Button onClick={equalSplices}>Cut equal</Button>
              </div>
              <Panel title="Genes">
                <Slider label="Gene size" value={Math.round(p.size * 100)} min={0} max={100} step={1} format={() => (geneMs >= 1000 ? `${(geneMs / 1000).toFixed(2)} s` : `${Math.round(geneMs)} ms`)} onChange={(v) => set({ size: v / 100 })} />
                <Slider label="Slide (where in the splice)" value={Math.round(p.slide * 100)} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => set({ slide: v / 100 })} />
                <Slider label="Morph" value={Math.round(p.morph * 100)} min={0} max={100} step={1} format={() => `${morphZone(p.morph)} · ×${overlapOf(p.morph).toFixed(2)}`} onChange={(v) => set({ morph: v / 100 })} />
                <Slider label="Vari-Speed" value={Math.round(p.vari * 100)} min={-200} max={200} step={1} format={() => st12(p.vari)} onChange={(v) => set({ vari: v / 100 })} />
                <Slider label="Scan (travel through the splice)" value={Math.round(p.scan * 100)} min={-200} max={200} step={1} format={(v) => (v === 0 ? 'frozen at Slide' : `${(v / 100).toFixed(2)} × Vari-Speed`)} onChange={(v) => set({ scan: v / 100 })} />
              </Panel>
              <Panel title="Organize">
                <Slider label="Splice" value={Math.min(p.organize, splices.length)} min={1} max={Math.max(1, splices.length)} step={1} format={(v) => `${v} of ${splices.length}`} onChange={(v) => set({ organize: v })} />
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span className="label">When a splice has played</span>
                  <Select value={p.orgMode} onChange={(v) => set({ orgMode: v as MorphParams['orgMode'] })} options={[{ value: 'hold', label: 'stay on it' }, { value: 'advance', label: 'go to the next splice' }, { value: 'random', label: 'jump to a random splice' }]} />
                </div>
              </Panel>
              <Panel title="Reel · sound on sound">
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <Button active={recording} onClick={toggleRec}>{recording ? '■ Stop recording' : '● Record microphone'}</Button>
                  <Slider inline label="SOS (old sound kept)" value={Math.round(sos * 100)} min={0} max={100} step={1} format={(v) => (v === 0 ? '0%: new splice' : `${v}%: overdub`)} onChange={(v) => setSos(v / 100)} />
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <Select value={append} onChange={setAppend} options={[{ value: '', label: 'append a library sound as a new splice…' }, ...sounds.map((s) => ({ value: s.id, label: s.name }))]} />
                  <Button disabled={!append} onClick={appendSound}>Append</Button>
                </div>
                <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>SOS 0% records a new splice at the end of the reel; above 0% the recording is mixed onto the current splice and the old sound stays at that level. Edits to the reel live in this view; commit renders what the machine plays.</span>
              </Panel>
            </>
          )}
        </>
      }
    />
  );
}
