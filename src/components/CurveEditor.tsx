import { useRef, useState } from 'react';
import { parseCurve } from '../dsp/dynamics';

const W = 300;
const H = 110;
const PAD = 6;

/** Breakpoint curve editor. Click empty space to add a point, drag to move, double-click a point to remove. */
export function CurveEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const pts = parseCurve(value);
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);

  const toXY = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    const y = ((e.clientY - r.top) / r.height) * H;
    return [Math.min(1, Math.max(0, (x - PAD) / (W - 2 * PAD))), Math.min(1, Math.max(0, 1 - (y - PAD) / (H - 2 * PAD)))];
  };
  const px = (p: [number, number]) => [PAD + p[0] * (W - 2 * PAD), PAD + (1 - p[1]) * (H - 2 * PAD)];
  const emit = (next: [number, number][]) =>
    onChange(JSON.stringify(next.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000])));

  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${px(p)[0].toFixed(1)},${px(p)[1].toFixed(1)}`).join(' ');

  return (
    <svg
      ref={svg}
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: '100%', height: H, border: '1px solid var(--line, #333)', background: 'var(--bg-raised)', touchAction: 'none', cursor: 'crosshair' }}
      onPointerDown={(e) => {
        if (drag !== null) return;
        const [x, y] = toXY(e);
        const next = [...pts, [x, y] as [number, number]].sort((a, b) => a[0] - b[0]);
        emit(next);
        setDrag(next.findIndex((p) => p[0] === x && p[1] === y));
        (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (drag === null) return;
        const [x, y] = toXY(e);
        const next = pts.slice();
        const lo = drag > 0 ? pts[drag - 1][0] : 0;
        const hi = drag < pts.length - 1 ? pts[drag + 1][0] : 1;
        next[drag] = [Math.min(hi, Math.max(lo, x)), y];
        emit(next);
      }}
      onPointerUp={() => setDrag(null)}
    >
      {[0.25, 0.5, 0.75].map((g) => (
        <line key={g} x1={PAD} x2={W - PAD} y1={PAD + g * (H - 2 * PAD)} y2={PAD + g * (H - 2 * PAD)} stroke="#222" strokeWidth={1} />
      ))}
      <path d={path} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
      {pts.map((p, i) => (
        <circle
          key={i}
          cx={px(p)[0]}
          cy={px(p)[1]}
          r={5}
          fill={drag === i ? 'var(--accent)' : 'var(--bg)'}
          stroke="var(--accent)"
          style={{ cursor: 'grab' }}
          onPointerDown={(e) => {
            e.stopPropagation();
            setDrag(i);
            svg.current!.setPointerCapture(e.pointerId);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (pts.length > 2) emit(pts.filter((_, j) => j !== i));
          }}
        />
      ))}
    </svg>
  );
}
