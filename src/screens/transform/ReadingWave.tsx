/**
 * Slow reading: one file's waveform with its change points (vertical marks, height = strength; hand-made ones in
 * yellow) and where the readings of it are now. Follows the newest reading unless a file is pinned. A click adds a
 * point; a click on a mark removes it. Hand-made changes are kept in the session.
 */
import { useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { SlowReader } from './slowReader';
import type { Item } from './Clatter';
import { pointsOf } from '../../lib/soundmap/analyse';
import { HAND_TOL, mergePoints } from '../../lib/reader';
import type { HandPts } from '../../lib/reader';

const H = 110;
const peaksCache = new WeakMap<AudioBuffer, { w: number; lo: Float32Array; hi: Float32Array }>();
function peaks(b: AudioBuffer, w: number) {
  const c = peaksCache.get(b);
  if (c && c.w === w) return c;
  const lo = new Float32Array(w), hi = new Float32Array(w);
  const per = b.length / w;
  for (let ch = 0; ch < b.numberOfChannels; ch++) {
    const d = b.getChannelData(ch);
    for (let x = 0; x < w; x++) {
      const a = Math.floor(x * per), e = Math.min(d.length, Math.floor((x + 1) * per));
      for (let i = a; i < e; i++) { if (d[i] < lo[x]) lo[x] = d[i]; if (d[i] > hi[x]) hi[x] = d[i]; }
    }
  }
  const out = { w, lo, hi };
  peaksCache.set(b, out);
  return out;
}

export function ReadingWave({ reader, hand, setHand }: {
  reader: MutableRefObject<SlowReader | null>;
  hand: Record<string, HandPts>;
  setHand: (f: (h: Record<string, HandPts>) => Record<string, HandPts>) => void;
}) {
  const cv = useRef<HTMLCanvasElement>(null);
  const [pin, setPin] = useState<Item | null>(null);
  const [names, setNames] = useState<{ key: string; item: Item }[]>([]);
  const shown = useRef<Item | null>(null);
  const handRef = useRef(hand);
  handRef.current = hand;
  const pinRef = useRef(pin);
  pinRef.current = pin;

  useEffect(() => {
    let raf = 0;
    let lastNames = '';
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const info = reader.current?.info() ?? [];
      // the files now being read, for pinning (only re-rendered when the list changes)
      const uniq = [...new Map(info.map((r) => [r.item.sourceId + '|' + r.item.buf.length, r.item])).entries()].map(([key, item]) => ({ key, item }));
      const sig = uniq.map((u) => u.key).join(',');
      if (sig !== lastNames) { lastNames = sig; setNames(uniq); }
      const item = pinRef.current ?? (info.length ? info[info.length - 1].item : shown.current);
      shown.current = item;
      const c = cv.current;
      if (!c) return;
      const w = c.clientWidth || 600;
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(H * dpr); }
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = '#050505';
      g.fillRect(0, 0, w, H);
      if (!item) { g.fillStyle = '#666'; g.font = '12px sans-serif'; g.fillText('the file of the newest slow reading shows here', 10, H / 2); return; }
      const b = item.buf;
      const pk = peaks(b, Math.round(w));
      const mid = H / 2;
      let amp = 0;
      for (let x = 0; x < pk.w; x++) amp = Math.max(amp, -pk.lo[x], pk.hi[x]);
      const k = (H / 2 - 4) / Math.max(1e-6, amp);
      g.fillStyle = '#3a5a78';
      for (let x = 0; x < pk.w; x++) g.fillRect(x, mid - pk.hi[x] * k, 1, Math.max(1, (pk.hi[x] - pk.lo[x]) * k));
      const auto = pointsOf(item.sourceId, b);
      const pts = mergePoints(auto ?? [], handRef.current[item.sourceId]);
      for (const p of pts) {
        const x = (p.t / b.duration) * w;
        const h = 8 + (H - 8) * p.s;
        g.fillStyle = p.hand ? '#ffd34d' : '#ff8a5c';
        g.fillRect(x - 1, H - h, 2, h);
      }
      for (const r of info) if (r.item === item) {
        const x = (r.pos / b.duration) * w;
        g.fillStyle = '#3ddc84';
        g.fillRect(x - 1, 0, 2, H);
      }
      g.fillStyle = '#aaa';
      g.font = '11px ui-monospace, monospace';
      g.fillText(`${item.name} · ${b.duration.toFixed(1)} s · ${auto === null ? 'finding points…' : `${pts.length} points`}`, 6, 13);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [reader]);

  const click = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const item = shown.current;
    const c = cv.current;
    if (!item || !c) return;
    const r = c.getBoundingClientRect();
    const t = ((e.clientX - r.left) / r.width) * item.buf.duration;
    const tolT = (6 / r.width) * item.buf.duration;
    const id = item.sourceId;
    const pts = mergePoints(pointsOf(id, item.buf) ?? [], hand[id]);
    const near = pts.find((p) => Math.abs(p.t - t) <= tolT);
    setHand((h) => {
      const cur = h[id] ?? { add: [], del: [] };
      let next: HandPts;
      if (near) next = near.hand ? { ...cur, add: cur.add.filter((x) => Math.abs(x - near.t) > 1e-6) } : { ...cur, del: [...cur.del, near.t] };
      // a new point; if an analysed point was removed here before, it simply comes back
      else if (cur.del.some((d) => Math.abs(d - t) < HAND_TOL)) next = { ...cur, del: cur.del.filter((d) => Math.abs(d - t) >= HAND_TOL) };
      else next = { ...cur, add: [...cur.add, Number(t.toFixed(3))] };
      return { ...h, [id]: next };
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
        <span className="label">show</span>
        <button onClick={() => setPin(null)} style={{ fontSize: 11, background: pin ? '#111' : '#2a3a2a', color: '#ddd', border: '1px solid #333', padding: '1px 6px', cursor: 'pointer' }}>newest reading</button>
        {names.map((n) => (
          <button key={n.key} onClick={() => setPin(n.item)} style={{ fontSize: 11, background: pin === n.item ? '#2a3a2a' : '#111', color: '#ddd', border: '1px solid #333', padding: '1px 6px', cursor: 'pointer' }}>{n.item.name}</button>
        ))}
      </div>
      <canvas ref={cv} onClick={click} style={{ width: '100%', height: H, display: 'block', cursor: 'crosshair' }} />
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>orange: change points found (height = strength) · yellow: yours · green: where it is being read · click to add a point, click a mark to remove it</span>
    </div>
  );
}
