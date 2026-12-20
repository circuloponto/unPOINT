import { useEffect, useRef, useState } from 'react';
import { engine } from '../audio/engine';
import { Waveform } from './Waveform';

export interface Region {
  start: number;
  end: number;
}
export type Tool = 'loop' | 'trim';

const MIN_LEN = 0.005;
const HANDLE_PX = 8;

function niceStep(duration: number): number {
  const raw = duration / 10;
  for (const s of [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]) if (s >= raw) return s;
  return 600;
}

type Drag =
  | { kind: 'new'; tool: Tool; anchor: number; moved: boolean; startX: number }
  | { kind: 'handle'; tool: Tool; edge: 'start' | 'end' }
  | { kind: 'scrub' };

/**
 * Waveform with a time ruler, playhead and two editable regions:
 *  - loop (accent colour), and trim (orange, outside of it is dimmed).
 * Drag on the waveform to draw a region for the active tool, drag a region's edge to adjust it,
 * click to move the playhead, shift-drag to scrub the playhead.
 */
export function WaveEditor({
  duration,
  peaks,
  loop,
  trim,
  tool,
  onLoop,
  onTrim,
  height = 300,
}: {
  duration: number;
  peaks?: Float32Array;
  loop: Region | null;
  trim: Region | null;
  tool: Tool;
  onLoop: (r: Region | null) => void;
  onTrim: (r: Region | null) => void;
  height?: number;
}) {
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [playhead, setPlayhead] = useState(0);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setPlayhead(engine.position());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const timeAt = (clientX: number) => {
    const r = area.current!.getBoundingClientRect();
    return Math.min(duration, Math.max(0, ((clientX - r.left) / r.width) * duration));
  };

  const setRegion = (tool: Tool, r: Region | null) => (tool === 'loop' ? onLoop(r) : onTrim(r));
  const current = (tool: Tool) => (tool === 'loop' ? loop : trim);

  const hitHandle = (clientX: number): { tool: Tool; edge: 'start' | 'end' } | null => {
    const r = area.current!.getBoundingClientRect();
    const px = (t: number) => r.left + (t / duration) * r.width;
    // the active tool's handles win when handles overlap
    const order: Tool[] = tool === 'loop' ? ['loop', 'trim'] : ['trim', 'loop'];
    for (const t of order) {
      const reg = current(t);
      if (!reg) continue;
      if (Math.abs(clientX - px(reg.start)) <= HANDLE_PX) return { tool: t, edge: 'start' };
      if (Math.abs(clientX - px(reg.end)) <= HANDLE_PX) return { tool: t, edge: 'end' };
    }
    return null;
  };

  const onDown = (e: React.PointerEvent) => {
    if (duration <= 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const t = timeAt(e.clientX);
    if (e.shiftKey) {
      drag.current = { kind: 'scrub' };
      engine.seek(t);
      return;
    }
    const h = hitHandle(e.clientX);
    if (h) {
      drag.current = { kind: 'handle', ...h };
      return;
    }
    drag.current = { kind: 'new', tool, anchor: t, moved: false, startX: e.clientX };
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) {
      // cursor hint
      const h = hitHandle(e.clientX);
      (e.currentTarget as HTMLElement).style.cursor = h ? 'ew-resize' : 'crosshair';
      return;
    }
    const t = timeAt(e.clientX);
    if (d.kind === 'scrub') {
      engine.seek(t);
    } else if (d.kind === 'handle') {
      const reg = current(d.tool);
      if (!reg) return;
      if (d.edge === 'start') setRegion(d.tool, { start: Math.min(t, reg.end - MIN_LEN), end: reg.end });
      else setRegion(d.tool, { start: reg.start, end: Math.max(t, reg.start + MIN_LEN) });
    } else {
      if (!d.moved && Math.abs(e.clientX - d.startX) < 3) return;
      d.moved = true;
      const a = Math.min(d.anchor, t);
      const b = Math.max(d.anchor, t);
      if (b - a >= MIN_LEN) setRegion(d.tool, { start: a, end: b });
    }
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'new' && !d.moved) engine.seek(d.anchor);
  };

  const step = duration > 0 ? niceStep(duration) : 1;
  const ticks: number[] = [];
  for (let t = 0; t < duration; t += step) ticks.push(t);
  const pct = (t: number) => `${(t / Math.max(duration, 1e-9)) * 100}%`;

  const regionBox = (r: Region, color: string, fill: string, label: string) => (
    <>
      <div
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: pct(r.start),
          width: pct(r.end - r.start),
          background: fill,
          pointerEvents: 'none',
        }}
      />
      {[r.start, r.end].map((t, i) => (
        <div
          key={i}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: pct(t),
            width: 2,
            marginLeft: -1,
            background: color,
            pointerEvents: 'none',
          }}
        />
      ))}
      <span
        className="label"
        style={{ position: 'absolute', top: 4, left: pct(r.start), marginLeft: 6, color, pointerEvents: 'none' }}
      >
        {label} {r.start.toFixed(2)} → {r.end.toFixed(2)} s
      </span>
    </>
  );

  return (
    <div>
      <div
        style={{
          position: 'relative',
          height: 24,
          border: '1px solid var(--line-strong)',
          borderBottom: 0,
          background: 'var(--bg-raised)',
        }}
      >
        {ticks.map((t) => (
          <span
            key={t}
            className="label"
            style={{
              position: 'absolute',
              left: pct(t),
              top: 0,
              bottom: 0,
              paddingLeft: 6,
              borderLeft: '1px solid var(--line-strong)',
              lineHeight: '24px',
              fontSize: 11,
            }}
          >
            {step < 1 ? t.toFixed(1) : t}s
          </span>
        ))}
      </div>
      <div
        ref={area}
        style={{ position: 'relative', touchAction: 'none', cursor: 'crosshair', userSelect: 'none' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <Waveform peaks={peaks} height={height} bright />
        {trim && (
          <>
            <div
              style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: pct(trim.start), background: 'rgba(0,0,0,0.65)', pointerEvents: 'none' }}
            />
            <div
              style={{ position: 'absolute', top: 0, bottom: 0, left: pct(trim.end), right: 0, background: 'rgba(0,0,0,0.65)', pointerEvents: 'none' }}
            />
          </>
        )}
        {loop && regionBox(loop, 'var(--accent)', 'rgba(0,255,156,0.08)', 'loop')}
        {trim && regionBox(trim, 'var(--warn)', 'rgba(255,156,58,0.06)', 'trim')}
        {duration > 0 && (
          <div
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: pct(playhead),
              width: 1,
              background: '#fff',
              pointerEvents: 'none',
            }}
          />
        )}
      </div>
    </div>
  );
}
