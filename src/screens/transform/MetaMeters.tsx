/**
 * Metastable's four nodes as horizontal meters: centre = 0, marks at the tipping points (±0.35). A meter lights up
 * for a moment when its node tips. Drawn from refs in requestAnimationFrame, so playing does not re-render the panel.
 */
import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import { NODES } from '../../lib/metastable';
import type { MetaState } from '../../lib/metastable';

const ROW = 18;
const LABEL = 70;
const FLIP = 0.35;
const LIT_MS = 400;

export function MetaMeters({ meta, tipAt, lastFlip }: {
  meta: MutableRefObject<MetaState | null>;
  tipAt: MutableRefObject<number[]>;
  lastFlip: MutableRefObject<{ node: number; dir: 1 | -1; at: number } | null>;
}) {
  const cv = useRef<HTMLCanvasElement>(null);
  const line = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = cv.current;
      if (!c) return;
      const w = c.clientWidth || 400;
      const h = ROW * NODES.length;
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const now = performance.now();
      const m = meta.current;
      const bw = w - LABEL - 8;
      const cx = LABEL + bw / 2;
      NODES.forEach((name, i) => {
        const y = i * ROW;
        const lit = now - tipAt.current[i] < LIT_MS;
        g.fillStyle = lit ? '#ffd34d' : '#aaa';
        g.font = '11px ui-monospace, monospace';
        g.textBaseline = 'middle';
        g.fillText(name, 0, y + ROW / 2);
        g.fillStyle = lit ? '#3a3010' : '#111';
        g.fillRect(LABEL, y + 3, bw, ROW - 6);
        // tipping marks and the centre
        g.fillStyle = '#555';
        for (const v of [-FLIP, FLIP]) g.fillRect(cx + (v * bw) / 2, y + 2, 1, ROW - 4);
        g.fillStyle = '#333';
        g.fillRect(cx, y + 2, 1, ROW - 4);
        const x = m ? Math.max(-1, Math.min(1, m.x[i])) : 0;
        g.fillStyle = lit ? '#ffd34d' : m && m.side[i] > 0 ? '#3ddc84' : '#7fc8ff';
        const a = cx, b = cx + (x * bw) / 2;
        g.fillRect(Math.min(a, b), y + 5, Math.max(1, Math.abs(b - a)), ROW - 10);
      });
      const f = lastFlip.current;
      if (line.current) line.current.textContent = f ? `${NODES[f.node]} tipped ${f.dir > 0 ? 'up' : 'down'} · ${Math.round((now - f.at) / 1000)} s ago` : 'no tip yet';
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [meta, tipAt, lastFlip]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <canvas ref={cv} style={{ width: '100%', height: ROW * NODES.length, display: 'block' }} />
      <span ref={line} className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>no tip yet</span>
    </div>
  );
}
