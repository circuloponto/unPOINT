import { useEffect, useRef, useState } from 'react';
import { deck } from '../../audio/deck';
import { engine } from '../../audio/engine';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { Waveform } from '../../components/Waveform';
import { getAudio } from '../../dsp/render';
import { ACT_LABEL, noteName, renderSketch } from '../../dsp/sketch';
import type { LinkKind, Rating, SketchLink, SketchNode, SketchResult } from '../../dsp/sketch';
import { uid } from '../../lib/format';
import { addRendered } from '../../lib/ingest';
import { encodeWav } from '../../lib/wav';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

type Tool = 'layer' | 'chain' | 'interact' | 'wander';
const TOOLS: { id: Tool; label: string; hint: string }[] = [
  { id: 'layer', label: 'Layer', hint: 'stack' },
  { id: 'chain', label: 'Chain', hint: 'arrow' },
  { id: 'interact', label: 'Interact', hint: 'acts on' },
  { id: 'wander', label: 'Wander', hint: 'random walk' },
];
const NW = 200;
const NH = 78;
const WHITE = [0, 2, 4, 5, 7, 9, 11];
const keyOptions = [{ value: '', label: 'none' }, ...Array.from({ length: 48 }, (_, i) => ({ value: String(36 + i), label: noteName(36 + i) }))];

export function Sketch({ modeSwitch }: { modeSwitch: React.ReactNode }) {
  const sketch = useApp((s) => s.sketch);
  const setSketch = useApp((s) => s.setSketch);
  const sounds = useApp((s) => s.sounds);
  const peaks = useApp((s) => s.peaks);
  const selectedLib = useApp((s) => s.selectedId);
  const addDiaryEntry = useApp((s) => s.addDiaryEntry);

  const [tool, setTool] = useState<Tool>('chain');
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [playing, setPlaying] = useState('');
  const [learn, setLearn] = useState<string | null>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number; sx: number; sy: number; moved: boolean } | null>(null);
  const latest = useRef<{ sketch: typeof sketch; tool: Tool; learn: string | null }>({ sketch, tool, learn: null });
  latest.current = { sketch, tool, learn };

  const soundOf = (id: string) => sounds.find((s) => s.id === id);
  const node = (id: string) => sketch.nodes.find((n) => n.id === id);
  const selNode = sketch.selNode ? node(sketch.selNode) : undefined;
  const selLink = sketch.links.find((l) => l.id === sketch.selLink);
  const patchNode = (id: string, patch: Partial<SketchNode>) => setSketch({ nodes: sketch.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });
  const patchLink = (id: string, patch: Partial<SketchLink>) => setSketch({ links: sketch.links.map((l) => (l.id === id ? { ...l, ...patch } : l)) });

  // ---- adding nodes
  const nextKey = (taken: (number | null)[]) => {
    for (let o = 48; o < 96; o += 12) for (const w of WHITE) if (!taken.includes(o + w)) return o + w;
    return null;
  };
  const addNode = (soundId: string, x: number, y: number) => {
    const s = latest.current.sketch;
    const n: SketchNode = { id: uid(), soundId, x: Math.max(0, x), y: Math.max(0, y), key: nextKey(s.nodes.map((m) => m.key)), level: 1, offset: 0 };
    setSketch({ nodes: [...s.nodes, n], selNode: n.id, selLink: null });
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/sound-id');
    if (!id) return;
    const r = fieldRef.current!.getBoundingClientRect();
    addNode(id, e.clientX - r.left - NW / 2, e.clientY - r.top - NH / 2);
  };
  const addSelected = () => {
    if (!selectedLib) return;
    const k = sketch.nodes.length;
    addNode(selectedLib, 30 + (k % 4) * 230, 30 + Math.floor(k / 4) * 120);
  };
  const removeNode = (id: string) => {
    const rest = sketch.nodes.filter((n) => n.id !== id);
    setSketch({ nodes: rest, links: sketch.links.filter((l) => l.from !== id && l.to !== id), selNode: null });
  };

  // Delete / Backspace removes the selected card or link (not while typing in a field)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const sk = latest.current.sketch;
      if (sk.selNode) {
        e.preventDefault();
        setSketch({ nodes: sk.nodes.filter((n) => n.id !== sk.selNode), links: sk.links.filter((l) => l.from !== sk.selNode && l.to !== sk.selNode), selNode: null });
      } else if (sk.selLink) {
        e.preventDefault();
        setSketch({ links: sk.links.filter((l) => l.id !== sk.selLink), selLink: null });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- clicking a node does what the tool says
  const nodeClick = (id: string) => {
    const s = latest.current.sketch;
    const t = latest.current.tool;
    setSketch({ selNode: id, selLink: null });
    if (t === 'chain' || t === 'interact') {
      if (pending && pending !== id) {
        const dup = s.links.find((l) => l.from === pending && l.to === id && l.kind === t);
        if (!dup) {
          const l: SketchLink = { id: uid(), from: pending, to: id, kind: t as LinkKind, gap: 0.2, join: 'plain', act: 'duck', amount: 0.8, rating: '', note: '' };
          setSketch({ links: [...s.links, l], selLink: l.id, selNode: null });
        }
        setPending(null);
      } else setPending(pending === id ? null : id);
    } else if (t === 'layer') {
      if (pending && pending !== id) {
        const a = s.nodes.find((n) => n.id === pending);
        const g = a?.group ?? uid();
        setSketch({ nodes: s.nodes.map((n) => (n.id === pending || n.id === id ? { ...n, group: g } : n)) });
        setPending(null);
      } else if (pending === id) {
        // clicking the same node again takes it out of its group
        const g = s.nodes.find((n) => n.id === id)?.group;
        const left = s.nodes.filter((n) => n.group === g && n.id !== id);
        setSketch({ nodes: s.nodes.map((n) => (n.id === id || (left.length === 1 && n.id === left[0].id) ? { ...n, group: undefined } : n)) });
        setPending(null);
      } else setPending(id);
    }
  };

  // ---- dragging nodes
  const down = (e: React.PointerEvent, n: SketchNode) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id: n.id, dx: e.clientX - n.x, dy: e.clientY - n.y, sx: e.clientX, sy: e.clientY, moved: false };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 4) d.moved = true;
    if (d.moved) patchNode(d.id, { x: Math.max(0, e.clientX - d.dx), y: Math.max(0, e.clientY - d.dy) });
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) nodeClick(d.id);
  };

  // ---- playing
  const load = async (r: SketchResult, label: string) => {
    const ctx = await engine.ensure();
    const a = r.audio;
    const buf = ctx.createBuffer(2, a.ch[0].length, a.sr);
    a.ch.forEach((d, c) => buf.copyToChannel(d as Float32Array<ArrayBuffer>, c));
    await deck.init();
    deck.load(buf);
    deck.seek(0);
    deck.play();
    setPlaying(label);
  };
  const run = async (opts: { from?: string | null; wander?: boolean }, label: string) => {
    setMessage(null);
    setBusy('rendering the sketch…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      const r = await renderSketch(latest.current.sketch, getAudio, opts);
      await load(r, label);
      setMessage({ text: `${r.description} · ${(r.audio.ch[0].length / r.audio.sr).toFixed(1)} s` });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    setBusy(null);
  };
  const play = () => run({ wander: tool === 'wander', from: tool === 'wander' ? sketch.selNode : null }, tool === 'wander' ? 'wander' : sketch.name);
  const trigger = (id: string) => run({ from: id }, soundOf(node(id)?.soundId ?? '')?.name ?? 'node');

  const recToLibrary = async () => {
    setMessage(null);
    setBusy('recording the sketch…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      const r = await renderSketch(sketch, getAudio, { wander: tool === 'wander', from: tool === 'wander' ? sketch.selNode : null });
      const s = await addRendered({ channels: r.audio.ch, sampleRate: r.audio.sr, name: sketch.name, parents: r.parents, kind: 'OBJ', recipe: [{ module: 'sketch', params: { nodes: sketch.nodes.length, links: sketch.links.length, mode: r.description } }] });
      useApp.getState().setLibraryTab('OBJ');
      setMessage({ text: `recorded ${s.name} to the library (OBJ)` });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    setBusy(null);
  };
  const exportStems = async () => {
    setMessage(null);
    setBusy('rendering stems…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      const r = await renderSketch(sketch, getAudio);
      r.stems.forEach((st, i) => {
        const nm = soundOf(node(st.name)?.soundId ?? '')?.name ?? st.name;
        const url = URL.createObjectURL(encodeWav(st.ch, r.audio.sr, [{ frame: st.start }]));
        const a = document.createElement('a');
        a.href = url;
        a.download = `${sketch.name}_stem${String(i + 1).padStart(2, '0')}_${nm}.wav`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      });
      setMessage({ text: `${r.stems.length} stems downloaded; every stem starts at 0 so they line up in a DAW, with a cue point where its sound begins` });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    setBusy(null);
  };

  // ---- MIDI keys trigger nodes
  const [midi, setMidi] = useState(false);
  useEffect(() => {
    let off: (() => void) | null = null;
    let dead = false;
    if (!('requestMIDIAccess' in navigator)) return;
    navigator.requestMIDIAccess().then((access) => {
      if (dead) return;
      const handler = (e: MIDIMessageEvent) => {
        const d = e.data;
        if (!d || d.length < 3 || (d[0] & 0xf0) !== 0x90 || d[2] === 0) return;
        const lr = latest.current.learn;
        if (lr) {
          const s0 = latest.current.sketch;
          setSketch({ nodes: s0.nodes.map((m) => (m.id === lr ? { ...m, key: d[1] } : m.key === d[1] ? { ...m, key: null } : m)) });
          setLearn(null);
          return;
        }
        const n = latest.current.sketch.nodes.find((m) => m.key === d[1]);
        if (n) void run({ from: n.id }, noteName(d[1]));
      };
      const attach = () => {
        access.inputs.forEach((i) => (i.onmidimessage = handler));
        setMidi(access.inputs.size > 0);
      };
      attach();
      access.onstatechange = attach;
      off = () => access.inputs.forEach((i) => (i.onmidimessage = null));
    }).catch(() => undefined);
    return () => {
      dead = true;
      off?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- drawing
  const center = (n: SketchNode) => ({ x: n.x + NW / 2, y: n.y + NH / 2 });
  const edge = (n: SketchNode, to: { x: number; y: number }) => {
    const c = center(n);
    const dx = to.x - c.x;
    const dy = to.y - c.y;
    const k = Math.min(dx === 0 ? Infinity : NW / 2 / Math.abs(dx), dy === 0 ? Infinity : NH / 2 / Math.abs(dy));
    return { x: c.x + dx * k, y: c.y + dy * k };
  };
  const groups = [...new Set(sketch.nodes.map((n) => n.group).filter(Boolean))] as string[];
  const width = Math.max(900, ...sketch.nodes.map((n) => n.x + NW + 40));
  const height = Math.max(560, ...sketch.nodes.map((n) => n.y + NH + 60));

  const counts = { works: 0, maybe: 0, no: 0 };
  for (const l of sketch.links) if (l.rating) counts[l.rating]++;
  const nameOf = (id: string) => soundOf(node(id)?.soundId ?? '')?.name ?? '?';

  const main = (
    <>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        {modeSwitch}
        <input className="input" value={sketch.name} onChange={(e) => setSketch({ name: e.target.value })} style={{ width: 180 }} />
        <span className="label">{sketch.nodes.length} objects · {sketch.links.length} links</span>
        <span style={{ flex: 1 }} />
        <Button primary disabled={!!busy} onClick={play}>▶ Play sketch</Button>
        <Button disabled={!!busy} onClick={recToLibrary}>● Rec → library</Button>
        <Button disabled={!!busy} onClick={exportStems}>Export stems</Button>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="label">tool</span>
        {TOOLS.map((t) => (
          <Button key={t.id} active={tool === t.id} onClick={() => { setTool(t.id); setPending(null); }}>
            {t.label} · {t.hint}
          </Button>
        ))}
        <Button disabled={!selectedLib} onClick={addSelected}>+ add library selection</Button>
      </div>
      <div style={{ overflow: 'auto', border: '1px solid var(--line-strong)', background: 'radial-gradient(#1d1d1d 1px, transparent 1px) 0 0 / 24px 24px' }}>
        <div ref={fieldRef} style={{ position: 'relative', width, height }} onDragOver={(e) => e.preventDefault()} onDrop={onDrop} onPointerDown={(e) => { if (e.target === e.currentTarget) { setPending(null); setSketch({ selNode: null, selLink: null }); } }}>
          {groups.map((g) => {
            const ms = sketch.nodes.filter((n) => n.group === g);
            const x0 = Math.min(...ms.map((n) => n.x)) - 10;
            const y0 = Math.min(...ms.map((n) => n.y)) - 22;
            const x1 = Math.max(...ms.map((n) => n.x + NW)) + 10;
            const y1 = Math.max(...ms.map((n) => n.y + NH)) + 10;
            return (
              <div key={g} style={{ position: 'absolute', left: x0, top: y0, width: x1 - x0, height: y1 - y0, border: '1px dashed var(--fg-dim)', pointerEvents: 'none' }}>
                <span className="label" style={{ position: 'absolute', top: 3, left: 6 }}>layer · {ms.length} objects</span>
              </div>
            );
          })}
          <svg width={width} height={height} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }}>
            <defs>
              <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" fill="var(--accent)" />
              </marker>
            </defs>
            {sketch.links.map((l) => {
              const a = node(l.from);
              const b = node(l.to);
              if (!a || !b) return null;
              const p1 = edge(a, center(b));
              const p2 = edge(b, center(a));
              const mx = (p1.x + p2.x) / 2;
              const my = (p1.y + p2.y) / 2;
              const on = l.id === sketch.selLink;
              const label = l.kind === 'chain' ? `CHAIN ${l.gap >= 0 ? '+' : '−'}${Math.abs(l.gap).toFixed(2)} S →` : `${ACT_LABEL[l.act].toUpperCase()} ↓`;
              const col = l.rating === 'no' ? '#ff5c5c' : on || l.rating === 'works' ? 'var(--accent)' : '#777';
              return (
                <g key={l.id}>
                  <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={col} strokeWidth={on ? 2 : 1} strokeDasharray={l.kind === 'interact' ? '6 5' : undefined} markerEnd="url(#arr)" />
                  <g style={{ pointerEvents: 'all', cursor: 'pointer' }} onClick={() => setSketch({ selLink: l.id, selNode: null })}>
                    <rect x={mx - 62} y={my - 10} width={124} height={20} fill="#000" stroke={col} />
                    <text x={mx} y={my + 4} fill={col} fontSize={10} textAnchor="middle" fontFamily="inherit">{label}</text>
                  </g>
                </g>
              );
            })}
          </svg>
          {sketch.nodes.map((n) => {
            const s = soundOf(n.soundId);
            const on = n.id === sketch.selNode;
            return (
              <div
                key={n.id}
                onPointerDown={(e) => down(e, n)}
                onPointerMove={move}
                onPointerUp={up}
                style={{
                  position: 'absolute',
                  left: n.x,
                  top: n.y,
                  width: NW,
                  height: NH,
                  boxSizing: 'border-box',
                  padding: '6px 8px',
                  background: 'var(--bg)',
                  border: `1px solid ${on || pending === n.id ? 'var(--accent)' : 'var(--line-strong)'}`,
                  boxShadow: pending === n.id ? '0 0 0 1px var(--accent)' : undefined,
                  cursor: 'grab',
                  touchAction: 'none',
                  userSelect: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <button
                  className="btn small"
                  title="remove this card (Delete key also works on the selected card)"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); removeNode(n.id); }}
                  style={{ position: 'absolute', top: 2, right: 2, padding: '0 6px', lineHeight: '16px', zIndex: 2 }}
                >
                  ×
                </button>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="label">{s?.kind ?? 'OBJ'}{n.key !== null ? ` · key ${noteName(n.key)}` : ''}</span>
                  <button className="btn small" style={{ padding: '0 6px' }} title="trigger this object and what it sets off" onPointerDown={(e) => e.stopPropagation()} onClick={() => trigger(n.id)}>▶</button>
                </div>
                <span style={{ color: on ? 'var(--accent)' : 'var(--fg)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s?.name ?? 'missing sound'}</span>
                <Waveform peaks={s ? peaks[s.id] : undefined} height={22} bright={on} />
              </div>
            );
          })}
          {!sketch.nodes.length && <div className="placeholder" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>drag sounds from the library onto the field</div>}
        </div>
      </div>
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>
        {tool === 'layer' && 'Layer: click one object, then another, to stack them so they play together. Click an object twice to take it out of its layer.'}
        {(tool === 'chain' || tool === 'interact') && `${tool === 'chain' ? 'Chain' : 'Interact'}: click the first object, then the one it leads to${tool === 'interact' ? ' (the first acts on the second)' : ''}.${pending ? ' Pick the second now.' : ''}`}
        {tool === 'wander' && 'Wander: select a start object, then Play sketch walks the links at random for the number of steps set on the right.'}
        {' · drag objects to move them · ▶ on an object plays it with everything it sets off'}
      </span>
      {(busy || message || playing) && (
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, color: message?.error ? '#ff5c5c' : 'var(--accent)' }}>
          {busy ?? message?.text}
          {!busy && playing && !message?.error ? ` · playing ${playing}` : ''}
        </span>
      )}
    </>
  );

  const ratings: Rating[] = ['works', 'maybe', 'no'];
  const right = (
    <>
      {selLink ? (
        <Panel title={`Link · ${selLink.kind}`} aside={<span className="label">selected</span>} accent>
          <span>{nameOf(selLink.from)}</span>
          <span style={{ color: 'var(--accent)' }}>→ {nameOf(selLink.to)}</span>
          {selLink.kind === 'chain' ? (
            <>
              <Slider label="Gap / overlap" min={-3} max={3} step={0.05} value={selLink.gap} format={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} s`} onChange={(v) => patchLink(selLink.id, { gap: v })} />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className="label">Join</span>
                <Select value={selLink.join} options={[{ value: 'plain', label: 'gap, no fade' }, { value: 'cross', label: 'crossfade' }]} onChange={(v) => patchLink(selLink.id, { join: v as SketchLink['join'] })} />
              </div>
            </>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span className="label">Acts by</span>
                <Select value={selLink.act} options={[{ value: 'duck', label: 'ducking it' }, { value: 'filter', label: 'loudness drives its filter' }, { value: 'convolve', label: 'convolving it' }, { value: 'ring', label: 'ring-modulating it' }]} onChange={(v) => patchLink(selLink.id, { act: v as SketchLink['act'] })} />
              </div>
              <Slider label="Amount" min={0} max={1} step={0.01} value={selLink.amount} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patchLink(selLink.id, { amount: v })} />
            </>
          )}
          <span className="label">This pairing</span>
          <div style={{ display: 'flex', gap: 6 }}>
            {ratings.map((r) => (
              <Button key={r} active={selLink.rating === r} onClick={() => patchLink(selLink.id, { rating: selLink.rating === r ? '' : r })}>{r}</Button>
            ))}
          </div>
          <span className="label">Note · also goes to the diary</span>
          <textarea
            className="input"
            rows={4}
            value={selLink.note}
            onChange={(e) => patchLink(selLink.id, { note: e.target.value })}
            onBlur={() => {
              const t = selLink.note.trim();
              if (t && t !== selLink.diaried) {
                addDiaryEntry(`Sketch · ${nameOf(selLink.from)} → ${nameOf(selLink.to)}${selLink.rating ? ` (${selLink.rating})` : ''}: ${t}`);
                patchLink(selLink.id, { diaried: t });
              }
            }}
          />
          <Button small onClick={() => setSketch({ links: sketch.links.filter((l) => l.id !== selLink.id), selLink: null })}>Delete link</Button>
        </Panel>
      ) : selNode ? (
        <Panel title="Object" aside={<span className="label">selected</span>} accent>
          <span style={{ color: 'var(--accent)', wordBreak: 'break-all' }}>{soundOf(selNode.soundId)?.name ?? 'missing sound'}</span>
          <Slider label="Level" min={0} max={1.5} step={0.01} value={selNode.level} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patchNode(selNode.id, { level: v })} />
          <Slider label="Offset (added to its start)" min={0} max={20} step={0.05} value={selNode.offset} format={(v) => `${v.toFixed(2)} s`} onChange={(v) => patchNode(selNode.id, { offset: v })} />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="label">MIDI key</span>
            <Select value={selNode.key === null ? '' : String(selNode.key)} options={keyOptions} onChange={(v) => patchNode(selNode.id, { key: v === '' ? null : Number(v) })} />
            <Button small active={learn === selNode.id} disabled={!midi} title={midi ? '' : 'no MIDI device'} onClick={() => setLearn(learn === selNode.id ? null : selNode.id)}>{learn === selNode.id ? 'press a key…' : 'Learn'}</Button>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <Button small onClick={() => trigger(selNode.id)}>▶ Trigger</Button>
            <Button small onClick={() => removeNode(selNode.id)}>Remove</Button>
          </div>
        </Panel>
      ) : (
        <Panel title="Link · object" accent>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Click an object or the label on a link to edit it.</span>
        </Panel>
      )}
      <Panel title="Wander">
        <Slider label="Steps in a walk" min={2} max={24} step={1} value={sketch.wanderSteps} onChange={(v) => setSketch({ wanderSteps: v })} />
      </Panel>
      <Panel title="Rated pairings">
        <span><span className="accent">{counts.works}</span> works · {counts.maybe} maybe · {counts.no} no</span>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
          Your ratings feed Compose → Build: a pairing rated “works” lifts those sounds in the suggestions, “no” lowers them. Only your own ratings are used.
        </span>
        <span className="label">out: stereo · {midi ? 'midi connected · nodes on keys' : 'no midi device'}</span>
      </Panel>
    </>
  );

  return <ScreenFrame title="Compose" subtitle="build sound objects · sketch them together" main={main} right={right} />;
}
