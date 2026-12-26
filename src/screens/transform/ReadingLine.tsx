/** the slow readings now sounding: file and position, refreshed from the reader without re-rendering Clatter */
import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { SlowReader } from './slowReader';

export function ReadingLine({ reader }: { reader: MutableRefObject<SlowReader | null> }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!el.current) return;
      const list = reader.current?.info() ?? [];
      el.current.textContent = list.length
        ? list.map((r) => `${r.name} · ${r.pos.toFixed(2)} s · ${r.state === 'edge' ? `waiting ${Math.round(r.waited)} s before ${r.point?.toFixed(2)} s` : r.state === 'cross' ? `crossing ${r.point?.toFixed(2)} s` : r.state === 'approach' ? `slowing before ${r.point?.toFixed(2)} s` : `${Math.round((100 * (r.pos - r.from)) / Math.max(1e-6, r.to - r.from))}%`}`).join('   ·   ')
        : 'no slow reading sounding';
    }, 250);
    return () => window.clearInterval(id);
  }, [reader]);
  return <div ref={el} className="label" style={{ textTransform: 'none', letterSpacing: 0, fontSize: 12 }}>no slow reading sounding</div>;
}
