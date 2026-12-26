/**
 * Sound map, phase 4 and performing: "more like this" and "bridge" on the selected dots, families (ordered groups of
 * kept sounds played with gaps), TARTYP and free tags, export of the kept sounds, and the recorder of what is played
 * on the map.
 */
import { useEffect, useRef, useState } from 'react';
import { fxIn } from '../../audio/fxChannel';
import { engine } from '../../audio/engine';
import { Button, Panel, Slider } from '../../components/ui';
import { save } from '../../lib/exportSounds';
import { addRendered } from '../../lib/ingest';
import { captureFromPlan } from '../../lib/soundmap/capture';
import { renderPerformance } from '../../lib/soundmap/perform';
import type { PerfEvent } from '../../lib/soundmap/perform';
import { encodeWav } from '../../lib/wav';
import { makeZip } from '../../lib/zip';
import { useCaptures } from '../../state/captures';
import type { Capture, Family } from '../../state/captures';
import { useApp } from '../../state/store';
import { bridgePlan, bridgeProblem, varyPlan } from './Clatter';

type Msg = (m: { text: string; error?: boolean }) => void;
const newSeed = () => 1 + Math.floor(Math.random() * 2 ** 30);
const clean = (n: string) => n.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_').slice(0, 32);

/** one sound at a time, for the panels on this page */
function usePlayer() {
  const src = useRef<AudioBufferSourceNode | null>(null);
  const seq = useRef(0);
  const [on, setOn] = useState<string | null>(null);
  const stop = () => { seq.current++; const s = src.current; src.current = null; try { s?.stop(); } catch { /* */ } setOn(null); };
  const one = async (b: AudioBuffer, tag: string, token: number) => {
    const ctx = await engine.ensure();
    if (seq.current !== token) return;
    await new Promise<void>((res) => {
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(fxIn('soundmap', ctx));
      s.onended = () => { if (src.current === s) src.current = null; res(); };
      s.start();
      src.current = s;
      setOn(tag);
    });
  };
  /** buffers one after the other, `gapMs` apart (a negative gap overlaps them a little: the next starts before the end) */
  const sequence = async (bufs: AudioBuffer[], gapMs: number, tag: string) => {
    stop();
    const token = ++seq.current;
    for (const b of bufs) {
      if (seq.current !== token) return;
      await one(b, tag, token);
      if (seq.current !== token) return;
      await new Promise((r) => setTimeout(r, Math.max(0, gapMs)));
    }
    if (seq.current === token) setOn(null);
  };
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps
  return { on, stop, sequence, play: (b: AudioBuffer, tag: string) => sequence([b], 0, tag) };
}

/* ---------- more like this, bridge ---------- */

export function SelectionPanel({ selected, clear, moving, msg }: { selected: Capture[]; clear: () => void; moving: boolean; msg: Msg }) {
  const [far, setFar] = useState(25);
  const [steps, setSteps] = useState(6);
  const [busy, setBusy] = useState<string | null>(null);
  const pl = usePlayer();
  const one = selected[selected.length - 1];
  const pair = selected.length === 2 ? selected : null;
  const problem = pair ? bridgeProblem(pair[0].plan, pair[1].plan) : 'select two sounds (shift-click)';

  const moreLike = async () => {
    if (!one) return;
    let made = 0;
    for (let i = 0; i < 8; i++) {
      setBusy(`making ${i + 1} / 8`);
      const seed = newSeed();
      try { if (await captureFromPlan(varyPlan(one.plan, far / 100, seed), one.seed, one, 'vary', one.id)) made++; } catch { /* skipped */ }
    }
    setBusy(null);
    msg({ text: `${made} new sounds like ${one.sourceName} are on the map` });
  };
  const bridge = async () => {
    if (!pair || problem) return;
    let made = 0;
    for (let k = 1; k <= steps; k++) {
      setBusy(`step ${k} / ${steps}`);
      try { if (await captureFromPlan(bridgePlan(pair[0].plan, pair[1].plan, k / (steps + 1)), pair[0].seed, pair[0], 'bridge', pair[0].id)) made++; } catch { /* skipped */ }
    }
    setBusy(null);
    msg({ text: `${made} steps between the two sounds are on the map` });
  };

  return (
    <Panel title={`Selected · ${selected.length}`} aside={<span style={{ display: 'flex', gap: 6, alignItems: 'center' }}><span className="label">shift-click a dot to select it (two at most)</span>{selected.length > 0 && <Button small onClick={clear}>clear</Button>}</span>}>
      {!selected.length && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Shift-click a dot you like: "more like this" makes 8 new sounds from its settings. Shift-click a second one to build a bridge of steps between them.</span>}
      {selected.map((c) => (
        <div key={c.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
          <Button small active={pl.on === c.id} onClick={() => (pl.on === c.id ? pl.stop() : void pl.play(moving ? c.bufferMoving : c.buffer, c.id))}>▶</Button>
          <span style={{ color: '#ffd34d' }}>{c.sourceName}</span>
          <span className="label">{c.buffer.duration.toFixed(2)} s · seed {c.seed}</span>
        </div>
      ))}
      {one && (
        <>
          <Slider label="Close ↔ far" value={far} min={1} max={100} step={1} format={(v) => (v < 20 ? `close (${v})` : v < 60 ? `medium (${v})` : `far (${v})`)} onChange={setFar} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button primary disabled={!!busy} onClick={() => void moreLike()}>{busy ?? `More like this ×8 (${one.sourceName})`}</Button>
          </div>
        </>
      )}
      {selected.length === 2 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Slider label="Steps" value={steps} min={2} max={16} step={1} onChange={setSteps} />
          <Button disabled={!!busy || !!problem} title={problem ?? 'new sounds between the two, step by step'} onClick={() => void bridge()}>Bridge</Button>
          {problem && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>can't bridge: {problem}</span>}
        </div>
      )}
    </Panel>
  );
}

/* ---------- families ---------- */

export function FamiliesPanel({ moving, selected, msg }: { moving: boolean; selected: Capture[]; msg: Msg }) {
  const families = useCaptures((s) => s.families);
  const captures = useCaptures((s) => s.captures);
  const setFamilies = useCaptures((s) => s.setFamilies);
  const pl = usePlayer();
  const drag = useRef<{ fam: string; i: number } | null>(null);
  const byId = new Map(captures.map((c) => [c.id, c]));
  const set = (id: string, patch: Partial<Family>) => setFamilies(families.map((f) => (f.id === id ? { ...f, ...patch } : f)));

  const fromKept = () => {
    const used = new Set(families.flatMap((f) => f.ids));
    const ids = captures.filter((c) => c.kept && !used.has(c.id)).map((c) => c.id);
    if (!ids.length) { msg({ text: 'no kept sounds outside a family: click dots on the map to keep them', error: true }); return; }
    setFamilies([...families, { id: `fam${Date.now().toString(36)}`, name: `family ${families.length + 1}`, ids, gapMs: 300 }]);
  };
  const move = (fam: Family, from: number, to: number) => {
    if (from === to) return;
    const ids = [...fam.ids];
    const [x] = ids.splice(from, 1);
    ids.splice(to, 0, x);
    set(fam.id, { ids });
  };

  return (
    <Panel title={`Families · ${families.length}`} aside={<Button small onClick={fromKept}>+ new family from the kept sounds</Button>}>
      {!families.length && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Keep sounds on the map (click), then make a family of them. Drag the sounds into the order you want and play them in sequence.</span>}
      {families.map((f) => {
        const items = f.ids.map((id) => byId.get(id)).filter((c): c is Capture => !!c);
        return (
          <div key={f.id} style={{ borderTop: '1px solid var(--line)', paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <input value={f.name} onChange={(e) => set(f.id, { name: e.target.value })} style={{ background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '3px 6px', width: 160 }} />
              <Button small active={pl.on === f.id} disabled={!items.length} onClick={() => (pl.on === f.id ? pl.stop() : void pl.sequence(items.map((c) => (moving ? c.bufferMoving : c.buffer)), f.gapMs, f.id))}>{pl.on === f.id ? '■ stop' : '▶ play in order'}</Button>
              <div style={{ width: 240 }}><Slider label="Gap" value={f.gapMs} min={0} max={3000} step={10} format={(v) => `${v} ms`} onChange={(v) => set(f.id, { gapMs: v })} /></div>
              <Button small disabled={!selected.length} title="adds the selected sounds at the end" onClick={() => set(f.id, { ids: [...f.ids, ...selected.map((c) => c.id).filter((id) => !f.ids.includes(id))] })}>+ selected</Button>
              <Button small onClick={() => { if (window.confirm(`Delete "${f.name}"? The sounds stay on the map.`)) setFamilies(families.filter((g) => g.id !== f.id)); }}>delete</Button>
            </div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {items.map((c, i) => (
                <div
                  key={c.id}
                  draggable
                  onDragStart={() => { drag.current = { fam: f.id, i }; }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => { const d = drag.current; drag.current = null; if (d && d.fam === f.id) move(f, d.i, i); }}
                  title="drag to reorder · click to hear"
                  onClick={() => void pl.play(moving ? c.bufferMoving : c.buffer, `${f.id}:${c.id}`)}
                  style={{ border: '1px solid var(--line-strong)', padding: '3px 6px', fontSize: 12, cursor: 'grab', background: pl.on === `${f.id}:${c.id}` ? '#14241a' : '#0a0a0a', display: 'flex', gap: 6, alignItems: 'center' }}
                >
                  <span className="label">{i + 1}</span>{c.sourceName}{c.tags.filter((t) => t.startsWith('tartyp:')).map((t) => <span key={t} style={{ color: '#ffd34d' }}>{t.slice(7)}</span>)}
                  <span style={{ opacity: 0.5, cursor: 'pointer' }} onClick={(e) => { e.stopPropagation(); set(f.id, { ids: f.ids.filter((x) => x !== c.id) }); }}>×</span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </Panel>
  );
}

/* ---------- tags ---------- */

const TARTYP = ['N', "N'", "N''", 'X', "X'", "X''", 'Y', "Y'", "Y''"];
export function TagEditor({ c }: { c: Capture }) {
  const [text, setText] = useState('');
  const upd = (tags: string[]) => useCaptures.getState().update(c.id, { tags });
  const cur = c.tags.find((t) => t.startsWith('tartyp:'))?.slice(7);
  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center', margin: '4px 0' }}>
      <span className="label" title="Schaeffer's typology: N tonic, X complex, Y varied; ' and '' for more and less balanced forms">TARTYP</span>
      {TARTYP.map((t) => <Button key={t} small active={cur === t} onClick={() => upd([...c.tags.filter((x) => !x.startsWith('tartyp:')), ...(cur === t ? [] : [`tartyp:${t}`])])}>{t}</Button>)}
      <span className="label">· tags</span>
      {c.tags.filter((t) => !t.startsWith('tartyp:')).map((t) => (
        <span key={t} style={{ border: '1px solid var(--line-strong)', padding: '1px 6px', fontSize: 12 }}>{t} <span style={{ cursor: 'pointer', opacity: 0.6 }} onClick={() => upd(c.tags.filter((x) => x !== t))}>×</span></span>
      ))}
      <input value={text} placeholder="add a tag, Enter" onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) { upd([...new Set([...c.tags, ...text.split(',').map((x) => x.trim()).filter(Boolean)])]); setText(''); } }}
        style={{ background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '2px 6px', width: 140, fontSize: 12 }} />
    </div>
  );
}

/* ---------- export ---------- */

/** the kept sounds as .wav, without and with movement, and a JSON file with their settings, tags and the family order */
export async function exportKept(msg: Msg) {
  const st = useCaptures.getState();
  const kept = st.captures.filter((c) => c.kept);
  if (!kept.length) { msg({ text: 'nothing kept: click dots on the map to keep them', error: true }); return; }
  const files: { name: string; data: Uint8Array }[] = [];
  const names = new Map<string, string>();
  const wav = async (b: AudioBuffer, title: string) => new Uint8Array(await encodeWav(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)), b.sampleRate, [], { bits: 24, info: { INAM: title, ISFT: 'unPOINT' } }).arrayBuffer());
  for (let i = 0; i < kept.length; i++) {
    const c = kept[i];
    const base = `${String(i + 1).padStart(3, '0')}_${clean(c.sourceName)}`;
    names.set(c.id, base);
    files.push({ name: `still/${base}.wav`, data: await wav(c.buffer, base) });
    files.push({ name: `moving/${base}.wav`, data: await wav(c.bufferMoving, base) });
  }
  const json = {
    app: 'unPOINT sound map', exported: new Date().toISOString(),
    sounds: kept.map((c) => ({ file: names.get(c.id), id: c.id, sourceName: c.sourceName, seed: c.seed, origin: c.origin, parentId: c.parentId, tags: c.tags, features: c.features, settings: c.settings })),
    families: st.families.map((f) => ({ name: f.name, gap_ms: f.gapMs, order: f.ids.map((id) => names.get(id) ?? null).filter(Boolean) })),
  };
  files.push({ name: 'soundmap.json', data: new TextEncoder().encode(JSON.stringify(json, null, 2)) });
  save(makeZip(files), 'soundmap_kept.zip');
  msg({ text: `exported ${kept.length} kept sounds (still and moving) with soundmap.json` });
}

/* ---------- performing on the map ---------- */

export function useRecorder(msg: Msg) {
  const [rec, setRec] = useState(false);
  const events = useRef<PerfEvent[]>([]);
  const [count, setCount] = useState(0);
  const [take, setTake] = useState<{ buf: AudioBuffer; events: PerfEvent[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const pl = usePlayer();
  const onPlay = (c: Capture, moving: boolean, t: number, len?: number) => {
    if (!rec) return;
    events.current.push({ c, moving, t, len });
    setCount(events.current.length);
  };
  const start = () => { events.current = []; setCount(0); setTake(null); setRec(true); };
  const stop = async () => {
    setRec(false);
    if (!events.current.length) { msg({ text: 'nothing was played while recording', error: true }); return; }
    setBusy(true);
    try {
      const evs = [...events.current];
      setTake({ buf: await renderPerformance(evs), events: evs });
    } catch (e) { msg({ text: e instanceof Error ? e.message : 'could not render the performance', error: true }); }
    setBusy(false);
  };
  const toLibrary = async () => {
    if (!take) return;
    const b = take.buf;
    const s = await addRendered({
      channels: [b.getChannelData(0).slice(), b.getChannelData(1).slice()], sampleRate: b.sampleRate, name: 'map_performance', parents: [], kind: 'OBJ', tags: ['soundmap'],
      recipe: [{ module: 'Sound map performance', params: { sounds: take.events.length, sequence: take.events.map((e) => `${(e.t - take.events[0].t).toFixed(3)}s ${e.c.sourceName}${e.moving ? ' (moving)' : ''}`).join(' | ').slice(0, 4000) } }],
    });
    useApp.getState().setLibraryTab('OBJ');
    msg({ text: `saved ${s.name} to the library (OBJ)` });
  };
  const download = () => {
    if (!take) return;
    const b = take.buf;
    save(encodeWav([b.getChannelData(0), b.getChannelData(1)], b.sampleRate, [], { bits: 24, info: { INAM: 'map performance', ISFT: 'unPOINT' } }), 'map_performance.wav');
  };
  /** the sounds of the take, each once, in the order they were first played */
  const asFamily = () => {
    if (!take) return;
    const ids = [...new Set(take.events.map((e) => e.c.id))];
    const st = useCaptures.getState();
    st.setFamilies([...st.families, { id: `fam${Date.now().toString(36)}`, name: `performance ${st.families.length + 1}`, ids, gapMs: 200 }]);
    msg({ text: `a family of the ${ids.length} sounds of the take, in the order played` });
  };
  const controls = (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      {rec
        ? <Button small active onClick={() => void stop()} style={{ color: '#e5484d' }}>■ stop recording ({count})</Button>
        : <Button small disabled={busy} title="everything the map plays from now on (hover and drag) is recorded, then rendered as one sound" onClick={start}>● Record</Button>}
      {busy && <span className="label">rendering…</span>}
      {take && !rec && (
        <>
          <span className="label">take: {take.buf.duration.toFixed(1)} s · {take.events.length} sounds</span>
          <Button small active={pl.on === 'take'} onClick={() => (pl.on === 'take' ? pl.stop() : void pl.play(take.buf, 'take'))}>{pl.on === 'take' ? '■' : '▶ take'}</Button>
          <Button small onClick={() => void toLibrary()}>save to library</Button>
          <Button small onClick={download}>⤓ wav</Button>
          <Button small onClick={asFamily}>as a family</Button>
        </>
      )}
    </div>
  );
  return { rec, onPlay, controls };
}
