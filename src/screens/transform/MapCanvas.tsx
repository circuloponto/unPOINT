/**
 * The sound map: every analysed capture is a dot, similar sounds close together. Hover plays a dot, click keeps or
 * unkeeps it, dragging through the map plays the nearest dots as the pointer passes. Colour: source, brightness or
 * noisiness. Size: duration. Sound starts only after a first click on the map, as browsers require.
 */
import { useEffect, useRef, useState } from 'react';
import { fxIn } from '../../audio/fxChannel';
import { engine } from '../../audio/engine';
import type { Capture } from '../../state/captures';
import { noisiness } from '../../lib/soundmap/features';

export type ColorBy = 'source' | 'brightness' | 'noisiness';
const H = 520;
import { MAX_VOICES } from '../../lib/soundmap/perform';
const HOVER_PX = 12;
const DRAG_PX = 40;

const hue = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 360; };

export function MapCanvas({ captures, colorBy, moving, onKeep, onHover, selected = [], onSelect, onPlay, recording, lit = [] }: {
  captures: Capture[]; colorBy: ColorBy; moving: boolean; onKeep: (c: Capture) => void; onHover?: (c: Capture | null) => void;
  /** shift-click selects (for "more like this" and "bridge") */
  selected?: string[]; onSelect?: (c: Capture) => void;
  /** every sound the map plays, with its start on the audio clock, so a performance can be recorded */
  onPlay?: (c: Capture, moving: boolean, t: number) => void;
  recording?: boolean;
  /** sounds Wander is playing now: a bright ring */
  lit?: string[];
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [w, setW] = useState(800);
  const [hover, setHover] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const last = useRef<string | null>(null);
  const down = useRef<{ x: number; y: number; id: string | null; moved: boolean } | null>(null);
  const voices = useRef<{ s: AudioBufferSourceNode; g: GainNode }[]>([]);

  const dots = captures.filter((c) => c.position && c.features);
  // ranges for size and colour, from the dots on the map
  const rng = (f: (c: Capture) => number) => {
    let lo = Infinity, hi = -Infinity;
    for (const c of dots) { const v = f(c); if (v < lo) lo = v; if (v > hi) hi = v; }
    return (v: number) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);
  };
  const durN = rng((c) => c.features!.dur_log);
  const brN = rng((c) => c.features!.bright_log);
  const PAD = 14;
  const xy = (c: Capture) => ({ x: PAD + c.position!.x * (w - 2 * PAD), y: PAD + (1 - c.position!.y) * (H - 2 * PAD) });
  const radius = (c: Capture) => 3 + 7 * durN(c.features!.dur_log);
  const color = (c: Capture) => {
    if (colorBy === 'brightness') { const t = brN(c.features!.bright_log); return `hsl(${230 - 190 * t}, 80%, ${45 + 20 * t}%)`; }
    if (colorBy === 'noisiness') { const t = noisiness(c.features!) / 100; return `hsl(${200 - 170 * t}, ${30 + 60 * t}%, 58%)`; }
    return `hsl(${hue(c.sourceName)}, 70%, 60%)`;
  };

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(300, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(w * dpr);
    c.height = Math.round(H * dpr);
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#050505';
    g.fillRect(0, 0, w, H);
    for (const d of dots) {
      const p = xy(d);
      const r = radius(d);
      g.beginPath();
      g.arc(p.x, p.y, r, 0, Math.PI * 2);
      g.fillStyle = color(d);
      g.globalAlpha = hover === d.id ? 1 : 0.8;
      g.fill();
      g.globalAlpha = 1;
      if (d.kept) { g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); }
      if (selected.includes(d.id)) { g.beginPath(); g.setLineDash([3, 3]); g.arc(p.x, p.y, r + 7, 0, Math.PI * 2); g.lineWidth = 2; g.strokeStyle = '#ffd34d'; g.stroke(); g.setLineDash([]); }
      if (lit.includes(d.id)) { g.beginPath(); g.arc(p.x, p.y, r + 5, 0, Math.PI * 2); g.lineWidth = 3; g.strokeStyle = '#3ddc84'; g.stroke(); }
      if (hover === d.id) { g.beginPath(); g.arc(p.x, p.y, r + 4, 0, Math.PI * 2); g.lineWidth = 1; g.strokeStyle = '#fff'; g.stroke(); }
    }
  });

  const nearest = (x: number, y: number, maxPx: number): Capture | null => {
    let best: Capture | null = null;
    let bd = Infinity;
    for (const d of dots) {
      const p = xy(d);
      const dist = Math.hypot(p.x - x, p.y - y) - radius(d);
      if (dist < bd) { bd = dist; best = d; }
    }
    return best && bd <= maxPx ? best : null;
  };

  const play = async (c: Capture) => {
    if (!armedRef.current) return;
    const ctx = await engine.ensure();
    const t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = moving ? c.bufferMoving : c.buffer;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(1, t + 0.005);
    s.connect(g).connect(fxIn('soundmap', ctx));
    s.start(t);
    onPlay?.(c, moving, t);
    const v = { s, g };
    voices.current.push(v);
    s.onended = () => { voices.current = voices.current.filter((x) => x !== v); };
    // too many at once: the oldest fade out quickly
    while (voices.current.length > MAX_VOICES) {
      const o = voices.current.shift()!;
      o.g.gain.cancelScheduledValues(t);
      o.g.gain.setTargetAtTime(0, t, 0.012);
      try { o.s.stop(t + 0.08); } catch { /* already stopped */ }
    }
  };
  useEffect(() => () => { for (const v of voices.current) { try { v.s.stop(); } catch { /* */ } } voices.current = []; }, []);

  const local = (e: React.PointerEvent) => { const r = cv.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const onMove = (e: React.PointerEvent) => {
    const p = local(e);
    if (down.current && Math.hypot(p.x - down.current.x, p.y - down.current.y) > 4) down.current.moved = true;
    const d = nearest(p.x, p.y, down.current ? DRAG_PX : HOVER_PX);
    setHover(d?.id ?? null);
    if ((d?.id ?? null) !== last.current) {
      last.current = d?.id ?? null;
      onHover?.(d);
      if (d) void play(d);
    }
  };
  const onDown = async (e: React.PointerEvent) => {
    const p = local(e);
    cv.current?.setPointerCapture(e.pointerId);
    down.current = { ...p, id: nearest(p.x, p.y, HOVER_PX)?.id ?? null, moved: false };
    if (e.shiftKey) {
      // shift-click selects instead of keeping
      const d = nearest(p.x, p.y, HOVER_PX);
      down.current.id = null;
      if (d) onSelect?.(d);
    }
    if (!armedRef.current) {
      down.current.id = null; // the click that turns sound on does not keep anything
      await engine.ensure();
      armedRef.current = true;
      setArmed(true);
      const d = nearest(p.x, p.y, HOVER_PX);
      if (d) { last.current = d.id; void play(d); }
    }
  };
  const onUp = () => {
    const d = down.current;
    down.current = null;
    if (d && !d.moved && d.id) { const c = dots.find((x) => x.id === d.id); if (c) onKeep(c); }
  };

  return (
    <div ref={wrap} style={{ position: 'relative', width: '100%' }}>
      <canvas
        ref={cv}
        style={{ width: w, height: H, display: 'block', cursor: hover ? 'pointer' : 'crosshair', touchAction: 'none', outline: recording ? '2px solid #e5484d' : undefined }}
        onPointerMove={onMove}
        onPointerDown={(e) => void onDown(e)}
        onPointerUp={onUp}
        onPointerLeave={() => { setHover(null); last.current = null; onHover?.(null); }}
      />
      {!armed && dots.length > 0 && (
        <div style={{ position: 'absolute', top: 8, left: 8, fontSize: 12, background: '#000c', padding: '4px 8px', pointerEvents: 'none' }}>click the map once to turn sound on</div>
      )}
    </div>
  );
}
