/**
 * The weather's energy over the last 30 s, as a thin line (high = dense, loud, close). Drawn from a ref in
 * requestAnimationFrame, so playing does not re-render the panel.
 */
import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';

const SPAN = 30000;
const H = 40;

export function WeatherLine({ log }: { log: MutableRefObject<{ at: number; e: number }[]> }) {
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = cv.current;
      if (!c) return;
      const w = c.clientWidth || 400;
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(H * dpr); }
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, H);
      g.fillStyle = '#111';
      g.fillRect(0, 0, w, H);
      g.fillStyle = '#333';
      g.fillRect(0, H / 2, w, 1);
      const pts = log.current;
      if (!pts.length) {
        g.fillStyle = '#777';
        g.font = '11px ui-monospace, monospace';
        g.textBaseline = 'middle';
        g.fillText('press play to see the weather move', 8, H / 2);
        return;
      }
      // the newest point sits at the right edge
      const end = pts[pts.length - 1].at;
      g.strokeStyle = '#7fc8ff';
      g.lineWidth = 1.5;
      g.beginPath();
      let first = true;
      for (const p of pts) {
        const x = w - ((end - p.at) / SPAN) * w;
        if (x < 0) continue;
        const y = H - 3 - p.e * (H - 6);
        if (first) { g.moveTo(x, y); first = false; } else g.lineTo(x, y);
      }
      g.stroke();
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [log]);
  return <canvas ref={cv} style={{ width: '100%', height: H, display: 'block' }} aria-label="the weather's energy over the last 30 seconds" />;
}
