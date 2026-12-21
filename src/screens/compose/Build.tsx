import { useEffect, useMemo, useRef, useState } from 'react';
import { deck } from '../../audio/deck';
import { engine } from '../../audio/engine';
import { Button, Chip, Panel, Select, Slider } from '../../components/ui';
import { Waveform } from '../../components/Waveform';
import { assemble, applyPath, normalise } from '../../dsp/path';
import type { BuildProject, Marker } from '../../dsp/path';
import { getAudio } from '../../dsp/render';
import type { Audio } from '../../dsp/types';
import { addRendered } from '../../lib/ingest';
import { uid } from '../../lib/format';
import type { PhaseRole, Sound } from '../../lib/types';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const ROLES: { id: PhaseRole; label: string; key: 'attackId' | 'contId' | 'endId'; hint: string }[] = [
  { id: 'attack', label: 'Attack', key: 'attackId', hint: 'how it starts' },
  { id: 'continuation', label: 'Continuation', key: 'contId', hint: 'what it does' },
  { id: 'ending', label: 'Ending', key: 'endId', hint: 'how it goes' },
];

const hash = (s: string, seed: number) => {
  let h = seed | 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 2654435761);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
};

function peaksOf(d: Float32Array, buckets = 1500): Float32Array {
  const n = Math.min(buckets, d.length);
  const out = new Float32Array(n * 2);
  const per = d.length / n;
  for (let b = 0; b < n; b++) {
    let lo = 1;
    let hi = -1;
    for (let i = Math.floor(b * per); i < Math.max(Math.floor(b * per) + 1, Math.floor((b + 1) * per)); i++) {
      lo = Math.min(lo, d[i] ?? 0);
      hi = Math.max(hi, d[i] ?? 0);
    }
    out[b * 2] = lo;
    out[b * 2 + 1] = hi;
  }
  return out;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

export function Build({ modeSwitch }: { modeSwitch: React.ReactNode }) {
  const build = useApp((s) => s.build);
  const setBuild = useApp((s) => s.setBuild);
  const sounds = useApp((s) => s.sounds);
  const selectedLib = useApp((s) => s.selectedId);
  const vocabulary = useApp((s) => s.vocabulary);
  const peaks = useApp((s) => s.peaks);
  const setStage = useApp((s) => s.setStage);
  const sketch = useApp((s) => s.sketch);

  const [seed, setSeed] = useState(1);
  const [skip, setSkip] = useState<Record<string, number>>({});
  const [assembled, setAssembled] = useState<{ peaks: Float32Array; seconds: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const waveRef = useRef<HTMLDivElement>(null);
  const [dragM, setDragM] = useState<string | null>(null);
  const fieldRef = useRef<SVGSVGElement>(null);
  const [dragP, setDragP] = useState<string | null>(null);
  const [head, setHead] = useState<number | undefined>(undefined);
  const auditionLen = useRef(0);

  // a moving line on the waveform while the audition plays
  useEffect(() => {
    const t = window.setInterval(() => {
      if (deck.isPlaying() && auditionLen.current > 0 && deck.duration() > 0) setHead(Math.min(1, deck.position() / deck.duration()));
      else setHead((h) => (h === undefined ? h : undefined));
    }, 60);
    return () => window.clearInterval(t);
  }, []);

  const byId = useMemo(() => new Map(sounds.map((s) => [s.id, s])), [sounds]);

  /** candidates for a role, best first: tagged with the role, matching the mood and the other chosen parts */
  const ranked = (role: PhaseRole): Sound[] => {
    const tagged = sounds.filter((s) => s.phaseRole === role);
    const pool = tagged.length ? tagged : sounds;
    const chosen = ROLES.filter((r) => r.id !== role).map((r) => byId.get(build[r.key])).filter(Boolean) as Sound[];
    const chosenTags = new Set(chosen.flatMap((s) => s.tags));
    const score = (s: Sound) =>
      pairingBonus(s.id, chosen) +
      s.tags.filter((t) => build.mood.includes(t)).length * 2 +
      s.tags.filter((t) => chosenTags.has(t)).length * 0.7 +
      (s.phaseRole === role ? 1 : 0) +
      hash(s.id, seed) * 1.2;
    return [...pool].sort((a, b) => score(b) - score(a));
  };

  /** a pairing the composer rated in the Sketch: works lifts a candidate, no lowers it */
  const pairingBonus = (id: string, others: Sound[]): number => {
    let b = 0;
    for (const l of sketch.links) {
      if (!l.rating) continue;
      const a = sketch.nodes.find((n) => n.id === l.from)?.soundId;
      const c = sketch.nodes.find((n) => n.id === l.to)?.soundId;
      for (const o of others) if ((a === id && c === o.id) || (c === id && a === o.id)) b += l.rating === 'works' ? 1.5 : l.rating === 'no' ? -2 : 0;
    }
    return b;
  };

  const suggestAll = () => {
    const next = seed + 1;
    setSeed(next);
    const patch: Partial<BuildProject> = {};
    // choose in order, so later columns can lean on what the earlier ones picked
    const chosen: Sound[] = [];
    for (const r of ROLES) {
      const tagged = sounds.filter((s) => s.phaseRole === r.id);
      const pool = tagged.length ? tagged : sounds;
      const tags = new Set(chosen.flatMap((s) => s.tags));
      const best = [...pool].sort((a, b) => {
        const sc = (s: Sound) => pairingBonus(s.id, chosen) + s.tags.filter((t) => build.mood.includes(t)).length * 2 + s.tags.filter((t) => tags.has(t)).length * 0.7 + hash(s.id, next) * 1.2;
        return sc(b) - sc(a);
      })[0];
      if (best) {
        patch[r.key] = best.id;
        chosen.push(best);
      }
    }
    setSkip({});
    setBuild(patch);
  };

  const swap = (role: (typeof ROLES)[number]) => {
    const list = ranked(role.id);
    if (!list.length) return;
    const cur = list.findIndex((s) => s.id === build[role.key]);
    setBuild({ [role.key]: list[(cur + 1) % list.length].id } as Partial<BuildProject>);
    setSkip((k) => ({ ...k, [role.id]: (k[role.id] ?? 0) + 1 }));
  };

  const loadParts = async () => {
    const [attack, cont, end] = await Promise.all(ROLES.map((r) => (build[r.key] ? getAudio(build[r.key]) : Promise.resolve(null))));
    return { attack: attack ?? undefined, cont: cont ?? undefined, end: end ?? undefined } as { attack?: Audio; cont?: Audio; end?: Audio };
  };

  // the assembled object, shown under the markers
  useEffect(() => {
    let alive = true;
    const t = window.setTimeout(async () => {
      if (!build.attackId && !build.contId && !build.endId) {
        setAssembled(null);
        return;
      }
      const parts = await loadParts();
      const sr = (parts.attack ?? parts.cont ?? parts.end)?.sr ?? 44100;
      const a = assemble(parts, build, sr);
      if (alive) setAssembled({ peaks: peaksOf(a.ch[0]), seconds: a.ch[0].length / sr });
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [build.attackId, build.contId, build.endId, build.overlap, build.contSeconds]);

  const render = async (): Promise<Audio> => {
    const parts = await loadParts();
    const sr = (parts.attack ?? parts.cont ?? parts.end)?.sr;
    if (!sr) throw new Error('choose at least one sound first');
    return normalise(applyPath(assemble(parts, build, sr), build));
  };

  const audition = async () => {
    setMessage(null);
    setBusy('rendering the path…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      const a = await render();
      const ctx = await engine.ensure();
      const buf = ctx.createBuffer(2, a.ch[0].length, a.sr);
      a.ch.forEach((d, c) => buf.copyToChannel(d as Float32Array<ArrayBuffer>, c));
      await deck.init();
      deck.load(buf);
      deck.seek(0);
      deck.play();
      auditionLen.current = a.ch[0].length / a.sr;
      setMessage({ text: `auditioning ${(a.ch[0].length / a.sr).toFixed(1)} s with ${build.markers.length} marker${build.markers.length === 1 ? '' : 's'}` });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    setBusy(null);
  };

  const save = async (send: boolean) => {
    setMessage(null);
    setBusy('saving the object…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      const a = await render();
      const parents = ROLES.map((r) => build[r.key]).filter(Boolean);
      const tags = [...new Set(parents.flatMap((id) => byId.get(id)?.tags ?? []))];
      const s = await addRendered({
        channels: a.ch,
        sampleRate: a.sr,
        name: build.name,
        parents,
        tags,
        kind: 'OBJ',
        recipe: [{ module: 'sound object', params: { markers: build.markers.length, far: build.farMetres, doppler: build.doppler ? 'on' : 'off', overlap: build.overlap } }],
      });
      useApp.getState().setLibraryTab('OBJ');
      useApp.getState().select(s.id);
      setMessage({ text: `saved ${s.name} to the library (OBJ)` });
      if (send) setStage('export');
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    setBusy(null);
  };

  // markers
  const sorted = useMemo(() => [...build.markers].sort((a, b) => a.t - b.t), [build.markers]);
  const sel = build.markers.find((m) => m.id === build.selected) ?? null;
  const patchMarker = (id: string, patch: Partial<Marker>) => setBuild({ markers: build.markers.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  const addMarkerAt = (t: number) => {
    const near = sorted.reduce((best, m) => (Math.abs(m.t - t) < Math.abs(best.t - t) ? m : best), sorted[0] ?? { pan: 0, depth: 0, filter: 1, reverb: 0 });
    const m: Marker = { id: uid(), t, pan: near.pan, depth: near.depth, filter: near.filter, reverb: near.reverb };
    setBuild({ markers: [...build.markers, m], selected: m.id });
  };
  const removeMarker = (id: string) => {
    if (build.markers.length <= 1) return;
    setBuild({ markers: build.markers.filter((m) => m.id !== id), selected: null });
  };
  const waveT = (clientX: number) => {
    const r = waveRef.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  };
  const fieldXY = (e: { clientX: number; clientY: number }) => {
    const r = fieldRef.current!.getBoundingClientRect();
    return { pan: Math.min(1, Math.max(-1, ((e.clientX - r.left) / r.width) * 2 - 1)), depth: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };

  const seconds = assembled?.seconds ?? 0;
  const mainEl = (
    <>
      {modeSwitch}
      <Panel
        title="Attack · continuation · ending"
        aside={
          <span style={{ display: 'flex', gap: 8 }}>
            <Button onClick={suggestAll}>Suggest again</Button>
          </span>
        }
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="label">mood</span>
          {vocabulary.slice(0, 18).map((t) => (
            <Chip key={t} on={build.mood.includes(t)} onClick={() => setBuild({ mood: build.mood.includes(t) ? build.mood.filter((x) => x !== t) : [...build.mood, t] })}>
              {t}
            </Chip>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
          {ROLES.map((r) => {
            const s = byId.get(build[r.key]);
            const list = ranked(r.id);
            const tagged = sounds.filter((x) => x.phaseRole === r.id).length;
            return (
              <div key={r.id} style={{ border: '1px solid var(--line-strong)', padding: 10, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <span className="label">{r.label} · {r.hint}</span>
                {s ? (
                  <>
                    <span style={{ color: 'var(--accent)', wordBreak: 'break-all' }}>{s.name}</span>
                    <Waveform peaks={peaks[s.id]} height={50} />
                    <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>
                      {s.duration.toFixed(2)} s{s.tags.length ? ` · ${s.tags.join(', ')}` : ''}
                    </span>
                  </>
                ) : (
                  <span className="label">{sounds.length ? 'nothing chosen' : 'the library is empty'}</span>
                )}
                {!tagged && sounds.length > 0 && (
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>
                    no sound is marked “{r.label.toLowerCase()}” in Listen &amp; Classify, so every sound is offered
                  </span>
                )}
                <Select
                  value={build[r.key]}
                  options={[{ value: '', label: '— none —' }, ...list.map((x) => ({ value: x.id, label: x.name }))]}
                  onChange={(v) => setBuild({ [r.key]: v } as Partial<BuildProject>)}
                />
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <Button small onClick={() => swap(r)} disabled={!list.length}>Swap</Button>
                  <Button small disabled={!selectedLib} onClick={() => selectedLib && setBuild({ [r.key]: selectedLib } as Partial<BuildProject>)}>Use library selection</Button>
                  <Button small disabled={!build[r.key]} onClick={() => setBuild({ [r.key]: '' } as Partial<BuildProject>)}>Clear</Button>
                </div>
              </div>
            );
          })}
        </div>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>
          Suggestions favour sounds marked for the column, sharing your mood words and the tags of the other parts. “Suggest again” rolls a fresh set{skip.attack || skip.continuation || skip.ending ? ' (swapped by hand since)' : ''}.
        </span>
      </Panel>

      <Panel title="Gesture · markers on the object" aside={<span className="label">{seconds ? `${seconds.toFixed(2)} s` : 'choose sounds above'}</span>}>
        <div
          ref={waveRef}
          style={{ position: 'relative', cursor: 'crosshair', touchAction: 'none', userSelect: 'none' }}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).dataset.marker) return;
            addMarkerAt(waveT(e.clientX));
          }}
          onPointerMove={(e) => {
            if (dragM) patchMarker(dragM, { t: waveT(e.clientX) });
          }}
          onPointerUp={() => setDragM(null)}
          onPointerLeave={() => setDragM(null)}
        >
          <Waveform peaks={assembled?.peaks} height={150} bright playhead={head} />
          {sorted.map((m) => (
            <div
              key={m.id}
              data-marker="1"
              title={`${(m.t * seconds).toFixed(2)} s`}
              onPointerDown={(e) => {
                e.stopPropagation();
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                setDragM(m.id);
                setBuild({ selected: m.id });
              }}
              style={{
                position: 'absolute',
                left: `calc(${m.t * 100}% - 6px)`,
                top: 0,
                bottom: 0,
                width: 12,
                cursor: 'ew-resize',
                borderLeft: `1px solid ${m.id === build.selected ? 'var(--accent)' : 'var(--fg-dim)'}`,
                marginLeft: 5,
              }}
            >
              <div data-marker="1" style={{ width: 9, height: 9, background: m.id === build.selected ? 'var(--accent)' : 'var(--fg-dim)', marginLeft: -5 }} />
            </div>
          ))}
        </div>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>
          Click the waveform to drop a marker, drag a marker sideways to move it. Each marker holds a place, a distance, a filter and a reverb amount; the sound glides between them.
        </span>
      </Panel>

      <Panel title="Pan × depth field">
        <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <svg
            ref={fieldRef}
            width={260}
            height={220}
            style={{ border: '1px solid var(--line-strong)', touchAction: 'none', flex: 'none' }}
            onPointerMove={(e) => {
              if (dragP) patchMarker(dragP, fieldXY(e));
            }}
            onPointerUp={() => setDragP(null)}
            onPointerLeave={() => setDragP(null)}
          >
            <line x1={130} y1={0} x2={130} y2={220} stroke="var(--line-strong)" />
            <text x={4} y={12} fill="#777" fontSize={9}>L</text>
            <text x={250} y={12} fill="#777" fontSize={9}>R</text>
            <text x={134} y={12} fill="#777" fontSize={9}>near</text>
            <text x={134} y={216} fill="#777" fontSize={9}>far</text>
            <polyline fill="none" stroke="var(--accent-mid)" strokeWidth={1} points={sorted.map((m) => `${((m.pan + 1) / 2) * 260},${m.depth * 220}`).join(' ')} />
            {sorted.map((m, i) => (
              <circle
                key={m.id}
                cx={((m.pan + 1) / 2) * 260}
                cy={m.depth * 220}
                r={m.id === build.selected ? 7 : 5}
                fill={m.id === build.selected ? 'var(--accent)' : 'var(--bg)'}
                stroke="var(--accent)"
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => {
                  (e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
                  setDragP(m.id);
                  setBuild({ selected: m.id });
                }}
              >
                <title>{`marker ${i + 1}`}</title>
              </circle>
            ))}
          </svg>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, maxWidth: 360, lineHeight: 1.5 }}>
            The same markers seen from above. Drag a dot left or right to pan, up or down to move it nearer or farther. Distance does four things at once: it lowers the level, takes the highs away like air, shifts the balance toward the reverb, and (with Doppler on) bends the pitch while the distance changes.
          </span>
        </div>
      </Panel>

      <Panel title="Render">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input className="input" value={build.name} onChange={(e) => setBuild({ name: e.target.value })} style={{ width: 200 }} />
          <Button primary disabled={!!busy} onClick={audition}>Audition</Button>
          <Button disabled={!!busy} onClick={() => save(false)}>Save as object</Button>
          <Button disabled={!!busy} onClick={() => save(true)}>Send to Export →</Button>
          {busy && <span className="label">{busy}</span>}
        </div>
        {message && <span className="label" style={{ textTransform: 'none', letterSpacing: 0, color: message.error ? '#ff5c5c' : 'var(--accent)' }}>{message.text}</span>}
      </Panel>
    </>
  );

  const right = (
    <>
      <Panel title={sel ? `Marker · ${(sel.t * seconds).toFixed(2)} s` : 'Marker'} accent>
        {sel ? (
          <>
            <Slider label="Position" min={0} max={1} step={0.001} value={sel.t} format={(v) => (seconds ? `${(v * seconds).toFixed(2)} s` : pct(v))} onChange={(v) => patchMarker(sel.id, { t: v })} />
            <Slider label="Pan" min={-1} max={1} step={0.01} value={sel.pan} format={(v) => (Math.abs(v) < 0.02 ? 'centre' : v < 0 ? `${Math.round(-v * 100)}% L` : `${Math.round(v * 100)}% R`)} onChange={(v) => patchMarker(sel.id, { pan: v })} />
            <Slider label="Depth (distance)" min={0} max={1} step={0.01} value={sel.depth} format={(v) => `${(1 + v * (build.farMetres - 1)).toFixed(1)} m`} onChange={(v) => patchMarker(sel.id, { depth: v })} />
            <Slider label="Filter" min={0} max={1} step={0.01} value={sel.filter} format={(v) => (v > 0.98 ? 'open' : `${Math.round(80 * Math.pow(225, v))} Hz`)} onChange={(v) => patchMarker(sel.id, { filter: v })} />
            <Slider label="Reverb" min={0} max={1} step={0.01} value={sel.reverb} format={pct} onChange={(v) => patchMarker(sel.id, { reverb: v })} />
            <Button small disabled={build.markers.length <= 1} onClick={() => removeMarker(sel.id)}>Delete marker</Button>
          </>
        ) : (
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Click a marker on the waveform or a dot in the field to edit it.</span>
        )}
      </Panel>
      <Panel title="Object">
        <Slider label="Overlap between parts" min={0} max={500} step={5} value={build.overlap} format={(v) => `${v} ms`} onChange={(v) => setBuild({ overlap: v })} />
        <Slider label="Continuation length (0 = as recorded)" min={0} max={30} step={0.5} value={build.contSeconds} format={(v) => (v === 0 ? 'as recorded' : `${v} s`)} onChange={(v) => setBuild({ contSeconds: v })} />
        <Slider label="How far is far" min={2} max={300} step={1} value={build.farMetres} format={(v) => `${v} m`} onChange={(v) => setBuild({ farMetres: v })} />
        <Slider label="Reverb length" min={0.3} max={8} step={0.1} value={build.reverbSeconds} format={(v) => `${v.toFixed(1)} s`} onChange={(v) => setBuild({ reverbSeconds: v })} />
        <Slider label="Width" min={0} max={2} step={0.01} value={build.width} format={(v) => (v === 1 ? 'as made' : v === 0 ? 'mono' : `${Math.round(v * 100)}%`)} onChange={(v) => setBuild({ width: v })} />
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={build.swap} onChange={(e) => setBuild({ swap: e.target.checked })} />
          <span className="label">swap left and right</span>
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={build.binaural} onChange={(e) => setBuild({ binaural: e.target.checked })} />
          <span className="label">binaural pan (head delay and shadow; best on headphones)</span>
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={build.doppler} onChange={(e) => setBuild({ doppler: e.target.checked })} />
          <span className="label">Doppler (pitch follows distance changes)</span>
        </label>
      </Panel>
      <Panel title="Moving the sound">
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={build.orbit.on} onChange={(e) => setBuild({ orbit: { ...build.orbit, on: e.target.checked } })} />
          <span className="label">orbit: circle around the listener</span>
        </label>
        {build.orbit.on && (
          <>
            <Slider label="Orbit rate" min={0.02} max={4} step={0.01} value={build.orbit.rate} format={(v) => `${v.toFixed(2)} turns/s`} onChange={(v) => setBuild({ orbit: { ...build.orbit, rate: v } })} />
            <Slider label="Orbit size" min={0} max={1} step={0.01} value={build.orbit.radius} format={pct} onChange={(v) => setBuild({ orbit: { ...build.orbit, radius: v } })} />
          </>
        )}
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={build.rotary.on} onChange={(e) => setBuild({ rotary: { ...build.rotary, on: e.target.checked } })} />
          <span className="label">rotating loudspeaker (pan sweep and Doppler wobble)</span>
        </label>
        {build.rotary.on && <Slider label="Rotation speed" min={0.1} max={12} step={0.1} value={build.rotary.rate} format={(v) => `${v.toFixed(1)} Hz`} onChange={(v) => setBuild({ rotary: { ...build.rotary, rate: v } })} />}
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
          Orbit and the rotating loudspeaker add to the path you drew with markers. A free drawn path is just more markers: drop several and place them in the field.
        </span>
      </Panel>
    </>
  );

  return <ScreenFrame title="Compose" subtitle="build sound objects · sketch them together" main={mainEl} right={right} />;
}
