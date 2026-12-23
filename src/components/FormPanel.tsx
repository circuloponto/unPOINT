/**
 * The form editor for Clatter: arcs drawn over time, archetypes that fill them, and sections (the meta structure).
 * It only produces axis values (see lib/form.ts); Clatter applies them to its own settings.
 */
import { useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { AXES, AXIS_KEYS, ARCHETYPES, TEMPLATES, applyArchetype, asReturn, axesAt, axisColor, defaultSpec, fromTemplate, newSection, totalSecs, simplify, valueAt } from '../lib/form';
import type { Axes, Axis, FormSpec, Pt, Section } from '../lib/form';
import { Button, Slider } from './ui';

const W = 1000;
const H = 250;
const TOP = 20;
const BOT = H - 24;
const PAD = 8;

const input: React.CSSProperties = { background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '3px 6px', fontFamily: 'inherit', fontSize: 12 };
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

interface Props {
  spec: FormSpec;
  setSpec: (f: FormSpec) => void;
  running: boolean;
  setRunning: (b: boolean) => void;
  /** called about every 120 ms while the form runs, and with null when it stops */
  onShape: (a: Axes | null, section?: string) => void;
  stopRef: MutableRefObject<(() => void) | null>;
}

export function FormPanel({ spec, setSpec, running, setRunning, onShape, stopRef }: Props) {
  const [active, setActive] = useState(false);
  const [axis, setAxis] = useState<Axis>('density');
  const [showAll, setShowAll] = useState(true);
  const [sel, setSel] = useState(0);
  const [pos, setPos] = useState<{ t: number; si: number; lt: number; axes: Axes } | null>(null);
  const [note, setNote] = useState('');
  const undo = useRef<FormSpec | null>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const shapeRef = useRef(onShape);
  shapeRef.current = onShape;
  const svg = useRef<SVGSVGElement | null>(null);
  const drag = useRef<{ si: number; i: number } | null>(null);

  const total = totalSecs(spec);
  const si0 = Math.min(sel, spec.sections.length - 1);

  const commit = (next: FormSpec, remember = true) => {
    if (remember) undo.current = specRef.current;
    specRef.current = next;
    setSpec(next);
  };
  const setSection = (i: number, patch: Partial<Section>) => commit({ ...spec, sections: spec.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) });

  /* ---------- running ---------- */
  useEffect(() => {
    stopRef.current = () => setActive(false);
    return () => { stopRef.current = null; };
  }, [stopRef]);
  useEffect(() => {
    if (!active) return;
    const t0 = performance.now();
    let ended = false;
    const tick = () => {
      if (ended) return;
      const f = specRef.current;
      const tot = totalSecs(f);
      let t = (performance.now() - t0) / 1000;
      if (t >= tot) {
        if (f.loop) t %= tot;
        else { ended = true; setActive(false); return; }
      }
      const r = axesAt(f, t);
      shapeRef.current(r.axes, f.sections[r.si]?.name);
      setPos({ t, si: r.si, lt: r.lt, axes: r.axes });
    };
    tick();
    const id = window.setInterval(tick, 120);
    return () => { window.clearInterval(id); shapeRef.current(null); setPos(null); };
  }, [active]);

  const start = () => {
    if (!active && !running) setRunning(true);
    setActive(!active);
  };

  /* ---------- the canvas ---------- */
  const starts: number[] = [];
  { let c = 0; for (const s of spec.sections) { starts.push(c); c += s.secs; } }
  const xOf = (si: number, lt: number) => PAD + ((starts[si] + lt * spec.sections[si].secs) / total) * (W - 2 * PAD);
  const yOf = (v: number) => TOP + (1 - v) * (BOT - TOP);
  const at = (e: React.PointerEvent | React.MouseEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  };
  const sectionAt = (x: number) => {
    const tt = ((x - PAD) / (W - 2 * PAD)) * total;
    let i = 0;
    while (i < spec.sections.length - 1 && tt >= starts[i] + spec.sections[i].secs) i++;
    return { i, lt: clamp((tt - starts[i]) / spec.sections[i].secs) };
  };
  const hit = (x: number, y: number): { si: number; i: number } | null => {
    let bs = -1;
    let bi = -1;
    let bd = 11;
    for (let si = 0; si < spec.sections.length; si++) {
      const pts = spec.sections[si].c[axis];
      for (let i = 0; i < pts.length; i++) {
        const d = Math.hypot(xOf(si, pts[i][0]) - x, yOf(pts[i][1]) - y);
        if (d < bd) { bd = d; bs = si; bi = i; }
      }
    }
    return bs < 0 ? null : { si: bs, i: bi };
  };

  const stroke = useRef<{ base: Section[]; pts: [number, number][] } | null>(null);
  const timeOf = (x: number) => clamp(((x - PAD) / (W - 2 * PAD)) * total, 0, total);
  /** a value from a height; close to the middle it snaps to it, so "your setting" is easy to hit */
  const valOf = (y: number) => { const v = clamp(1 - (y - TOP) / (BOT - TOP)); return Math.abs(v - 0.5) < 0.025 ? 0.5 : v; };

  /** lays the stroke over the axis: what was drawn replaces the curve under it, the rest stays */
  const paint = (final: boolean) => {
    const st = stroke.current;
    if (!st) return;
    const pts = [...st.pts].sort((a, b) => a[0] - b[0]);
    const tmin = pts[0][0];
    const tmax = pts[pts.length - 1][0];
    const strokeAt = (t: number) => {
      if (t <= pts[0][0]) return pts[0][1];
      for (let i = 1; i < pts.length; i++) {
        if (t <= pts[i][0]) { const [x0, y0] = pts[i - 1]; const [x1, y1] = pts[i]; return x1 > x0 ? y0 + ((y1 - y0) * (t - x0)) / (x1 - x0) : y1; }
      }
      return pts[pts.length - 1][1];
    };
    const sections = st.base.map((sec, i) => {
      const a = starts[i];
      const b = a + sec.secs;
      if (tmax < a || tmin > b) return sec;
      const old = sec.c[axis];
      const kept = old.filter((p) => { const g = a + p[0] * sec.secs; return g < tmin || g > tmax; });
      const fresh: Pt[] = pts.filter((q) => q[0] >= a && q[0] <= b).map((q) => [clamp((q[0] - a) / sec.secs), q[1]] as Pt);
      const edges: Pt[] = [];
      if (tmin <= a && tmax >= a) edges.push([0, strokeAt(a)]);
      if (tmin <= b && tmax >= b) edges.push([1, strokeAt(b)]);
      const all = [...kept, ...fresh, ...edges].sort((p, q) => p[0] - q[0]);
      if (!all.length || all[0][0] > 0) all.unshift([0, valueAt(old, 0)]);
      if (all[all.length - 1][0] < 1) all.push([1, valueAt(old, 1)]);
      let out: Pt[] = [];
      for (const p of all) {
        if (out.length && p[0] - out[out.length - 1][0] < 1e-4) out[out.length - 1] = [out[out.length - 1][0], p[1]];
        else out.push([p[0], p[1]]);
      }
      out[0] = [0, out[0][1]];
      out[out.length - 1] = [1, out[out.length - 1][1]];
      if (final && out.length > 2) out = simplify(out, 0.012);
      return { ...sec, c: { ...sec.c, [axis]: out } };
    });
    const next = { ...specRef.current, sections };
    specRef.current = next;
    setSpec(next);
  };

  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    const { x, y } = at(e);
    undo.current = specRef.current;
    if (e.altKey || e.button === 2) {
      // delete the point under the pointer
      const h = hit(x, y);
      if (h) {
        const pts = spec.sections[h.si].c[axis];
        if (h.i > 0 && h.i < pts.length - 1) commit({ ...spec, sections: spec.sections.map((q, j) => (j === h.si ? { ...q, c: { ...q.c, [axis]: pts.filter((_, k) => k !== h.i) } } : q)) }, false);
      }
      return;
    }
    if (e.shiftKey) {
      // move one point exactly
      const h = hit(x, y);
      if (h) { drag.current = h; setSel(h.si); svg.current?.setPointerCapture(e.pointerId); return; }
    }
    // the default: draw. Press and drag, and whatever you draw becomes the curve under it
    setSel(sectionAt(x).i);
    stroke.current = { base: specRef.current.sections, pts: [[timeOf(x), valOf(y)]] };
    paint(false);
    svg.current?.setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const { x, y } = at(e);
    if (stroke.current) {
      stroke.current.pts.push([timeOf(x), valOf(y)]);
      paint(false);
      return;
    }
    const d = drag.current;
    if (!d) return;
    const f = specRef.current;
    const v = valOf(y);
    const sec = f.sections[d.si];
    const pts = sec.c[axis].map((p) => [p[0], p[1]] as Pt);
    const last = pts.length - 1;
    const lt = clamp((timeOf(x) - starts[d.si]) / sec.secs);
    pts[d.i] = [d.i === 0 ? 0 : d.i === last ? 1 : clamp(lt, pts[d.i - 1][0] + 0.004, pts[d.i + 1][0] - 0.004), v];
    const sections = f.sections.map((s2, j) => (j === d.si ? { ...s2, c: { ...s2.c, [axis]: pts } } : s2));
    // the end of a section and the start of the next are one point unless the next section starts with a jump
    const tie = (j: number, k: number) => {
      const t = sections[j];
      const q = t.c[axis].map((p) => [p[0], p[1]] as Pt);
      q[k] = [q[k][0], v];
      sections[j] = { ...t, c: { ...t.c, [axis]: q } };
    };
    if (d.i === 0 && d.si > 0 && !sec.cut) tie(d.si - 1, sections[d.si - 1].c[axis].length - 1);
    if (d.i === last && d.si < sections.length - 1 && !sections[d.si + 1].cut) tie(d.si + 1, 0);
    const next = { ...f, sections };
    specRef.current = next;
    setSpec(next);
  };
  const up = () => {
    if (stroke.current) { paint(true); stroke.current = null; }
    drag.current = null;
  };

  /* ---------- editing the structure ---------- */
  const setTotal = (v: number) => {
    const k = clamp(v, 8, 3600) / total;
    commit({ ...spec, sections: spec.sections.map((s) => ({ ...s, secs: Math.max(2, Math.round(s.secs * k * 10) / 10) })) });
  };
  const addSection = () => {
    const name = String.fromCharCode(65 + (spec.sections.length % 26));
    commit({ ...spec, sections: [...spec.sections, { ...newSection(name, 30), cut: true }] });
    setSel(spec.sections.length);
  };
  const move1 = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= spec.sections.length) return;
    const s = [...spec.sections];
    [s[i], s[j]] = [s[j], s[i]];
    commit({ ...spec, sections: s });
    setSel(j);
  };
  const remove = (i: number) => {
    if (spec.sections.length < 2) return;
    commit({ ...spec, sections: spec.sections.filter((_, j) => j !== i) });
    setSel(Math.max(0, i - 1));
  };
  const makeReturn = (i: number) => {
    const s = spec.sections[i];
    const base = s.name.replace(/[′″‴]+$/, '');
    const n = spec.sections.filter((x) => x.name.startsWith(base)).length;
    const name = base + (n === 1 ? '′' : n === 2 ? '″' : `${'′'.repeat(1)}${n}`);
    const next = [...spec.sections];
    next.splice(i + 1, 0, asReturn(s, name));
    commit({ ...spec, sections: next });
    setSel(i + 1);
  };

  const cur = spec.sections[si0];
  const plotW = W - 2 * PAD;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
        A form moves Clatter's own settings over time. Each axis is a curve: the dashed middle line is exactly the setting you have made elsewhere, the top pushes it to its maximum and the bottom to its minimum. A new form is flat, so it changes nothing until you shape it. Choose a meta structure, then change any section's archetype or simply draw over the graph with the mouse.
      </span>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button primary={!active} active={active} onClick={start}>{active ? '■ stop the form' : '▶ run the form'}</Button>
        <label style={{ fontSize: 12 }}>
          piece length{' '}
          <input type="number" style={{ ...input, width: 70 }} min={8} max={3600} value={Math.round(total)} onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 8) setTotal(v); }} /> s ({mmss(total)})
        </label>
        <Button small active={spec.loop} onClick={() => commit({ ...spec, loop: !spec.loop }, false)} title="when the piece reaches its end it starts again from the beginning">{spec.loop ? 'loop: on' : 'loop: off (stops at the end)'}</Button>
        <Button small disabled={!undo.current} onClick={() => { if (undo.current) { const u = undo.current; undo.current = specRef.current; specRef.current = u; setSpec(u); } }} title="undoes the last change to the form (press again to redo)">↶ undo</Button>
        <Button small onClick={() => commit({ ...spec, sections: spec.sections.map((q) => ({ ...q, c: { ...q.c, [axis]: [[0, 0.5], [1, 0.5]] as Pt[] } })) })} title="flattens the axis you are drawing, everywhere">flatten this axis</Button>
        <Button small onClick={() => { commit(defaultSpec()); setSel(0); setNote(''); }} title="back to one flat section">reset all</Button>
      </div>

      <Slider label="Intensity: how far the whole form may move your settings (lower is gentler)" value={Math.round(spec.intensity * 100)} min={5} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => commit({ ...spec, intensity: v / 100 }, false)} />

      <div>
        <div className="label" style={{ marginBottom: 4 }}>meta structure (replaces the sections)</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {TEMPLATES.map((t) => (
            <Button key={t.id} small title={t.about} onClick={() => { commit({ ...fromTemplate(t, total, spec.loop), intensity: spec.intensity }); setSel(0); setNote(`${t.label}: ${t.about}`); }}>{t.label}</Button>
          ))}
        </div>
        {note && <div style={{ fontSize: 12, marginTop: 4, color: 'var(--fg-dim)' }}>{note}</div>}
      </div>

      <div>
        <div className="label" style={{ marginBottom: 4 }}>axis (the one you are drawing)</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {AXES.map(([k, label, about]) => (
            <Button key={k} small active={axis === k} onClick={() => setAxis(k)} title={about}>
              <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: axisColor(k), marginRight: 5 }} />
              {label}{pos ? ` ${Math.round(pos.axes[k] * 100)}` : ''}
            </Button>
          ))}
          <Button small active={showAll} onClick={() => setShowAll(!showAll)} title="draw the other axes faintly behind">{showAll ? 'other axes shown' : 'other axes hidden'}</Button>
        </div>
        <div style={{ fontSize: 12, marginTop: 4, color: 'var(--fg-dim)' }}>{AXES.find((a) => a[0] === axis)?.[2]}</div>
      </div>

      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: 'auto', background: '#050505', border: '1px solid var(--line-strong)', touchAction: 'none', cursor: 'crosshair', userSelect: 'none' }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onContextMenu={(e) => e.preventDefault()}
      >
        {spec.sections.map((s, i) => (
          <g key={i}>
            <rect x={xOf(i, 0)} y={0} width={(s.secs / total) * plotW} height={H} fill={i === si0 ? 'rgba(0,255,156,0.08)' : i % 2 ? 'rgba(255,255,255,0.035)' : 'transparent'} />
            <line x1={xOf(i, 0)} x2={xOf(i, 0)} y1={0} y2={H} stroke={s.cut && i > 0 ? 'var(--danger)' : 'var(--line-strong)'} strokeDasharray={s.cut && i > 0 ? '' : '3 4'} />
            <text x={xOf(i, 0) + 5} y={13} fill="#fff" fontSize={12} fontFamily="inherit">{s.name}{s.arc ? ` · ${ARCHETYPES.find((a) => a.id === s.arc)?.label ?? ''}` : ''}</text>
            <text x={xOf(i, 0) + 5} y={H - 8} fill="#888" fontSize={10} fontFamily="inherit">{mmss(starts[i])}</text>
          </g>
        ))}
        <line x1={PAD} x2={W - PAD} y1={yOf(0.5)} y2={yOf(0.5)} stroke="#555" strokeDasharray="5 5" />
        <text x={W - PAD - 4} y={yOf(0.5) - 4} fill="#777" fontSize={10} textAnchor="end" fontFamily="inherit">your settings</text>
        {showAll && AXIS_KEYS.filter((k) => k !== axis).map((k) => (
          <polyline key={k} fill="none" stroke={axisColor(k)} strokeOpacity={0.28} strokeWidth={1} points={spec.sections.flatMap((s, i) => s.c[k].map((p) => `${xOf(i, p[0])},${yOf(p[1])}`)).join(' ')} />
        ))}
        {spec.sections.map((s, i) => (
          <polyline key={i} fill="none" stroke={axisColor(axis)} strokeWidth={2.2} points={s.c[axis].map((p) => `${xOf(i, p[0])},${yOf(p[1])}`).join(' ')} />
        ))}
        {spec.sections.map((s, i) => s.c[axis].map((p, k) => (
          <circle key={`${i}-${k}`} cx={xOf(i, p[0])} cy={yOf(p[1])} r={5} fill="#000" stroke={axisColor(axis)} strokeWidth={2} />
        )))}
        {pos && <line x1={xOf(pos.si, pos.lt)} x2={xOf(pos.si, pos.lt)} y1={0} y2={H} stroke="var(--accent)" strokeWidth={2} />}
      </svg>
      <div style={{ fontSize: 12, color: 'var(--fg-dim)' }}>
        {pos ? `now: ${spec.sections[pos.si]?.name} · ${mmss(pos.t)} / ${mmss(total)}` : 'press and drag on the graph to draw the curve of the chosen axis (near the middle line it snaps to your setting). Shift-drag moves a single point, Alt-click or right-click deletes one. A red section edge is a jump.'}
        {running ? '' : active ? '' : ' Running the form also starts Clatter.'}
      </div>

      <div className="label">sections</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {spec.sections.map((s, i) => (
          <div key={i} onClick={() => setSel(i)} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '4px 6px', border: `1px solid ${i === si0 ? 'var(--accent)' : 'var(--line-strong)'}` }}>
            <input style={{ ...input, width: 84 }} value={s.name} onChange={(e) => setSection(i, { name: e.target.value })} aria-label="section name" />
            <input type="number" style={{ ...input, width: 62 }} min={2} value={Math.round(s.secs * 10) / 10} onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 2) setSection(i, { secs: v }); }} aria-label="section length in seconds" /> s
            <select style={input} value={s.arc} onChange={(e) => { if (e.target.value) commit({ ...spec, sections: spec.sections.map((x, j) => (j === i ? applyArchetype(x, e.target.value, x.amp) : x)) }); }} title="fills every axis of this section with the archetype's contour">
              <option value="">archetype…</option>
              {ARCHETYPES.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
            </select>
            <label style={{ fontSize: 11 }} title="how far the archetype moves the settings from yours (re-applies the archetype)">
              strength{' '}
              <input type="range" min={0.1} max={1} step={0.05} value={s.amp} disabled={!s.arc} onChange={(e) => commit({ ...spec, sections: spec.sections.map((x, j) => (j === i && x.arc ? applyArchetype(x, x.arc, Number(e.target.value)) : x)) })} style={{ width: 80, verticalAlign: 'middle' }} />
            </label>
            <Button small disabled={!s.arc} onClick={() => commit({ ...spec, sections: spec.sections.map((x, j) => (j === i ? applyArchetype(x, x.arc, x.amp, 0.8) : x)) })} title="the same archetype again, with the points moved a little">⟳ vary</Button>
            {i > 0 && <Button small active={s.cut} onClick={() => setSection(i, { cut: !s.cut })} title="a jump: this section starts at its own values, not where the previous one ended">{s.cut ? 'jump' : 'joined'}</Button>}
            <Button small onClick={() => makeReturn(i)} title="a copy of this section after it, changed a little, with more variation: a return">↺ return</Button>
            <Button small disabled={i === 0} onClick={() => move1(i, -1)}>↑</Button>
            <Button small disabled={i === spec.sections.length - 1} onClick={() => move1(i, 1)}>↓</Button>
            <Button small disabled={spec.sections.length < 2} onClick={() => remove(i)}>✕</Button>
          </div>
        ))}
        <div><Button small onClick={addSection}>+ section</Button></div>
      </div>
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
        The form shapes the sounds that are triggered from now on; sounds already playing finish as they were. Recurrence only matters in Memory mode and the noise axes only when noise processing is allowed. Escape stops everything, the form included. Current section: {cur?.name} ({cur ? valueAt(cur.c[axis], 0.5).toFixed(2) : ''} in the middle of the {AXES.find((a) => a[0] === axis)?.[1]} axis).
      </span>
    </div>
  );
}
