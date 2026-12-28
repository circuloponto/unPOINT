import { useEffect, useMemo, useState } from 'react';
import { deck } from '../../audio/deck';
import { engine } from '../../audio/engine';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { CurveEditor } from '../../components/CurveEditor';
import { PDEFS, WAVES, hintsFor, makeTables, paramAt, planParticles, previewCycle, renderParticles } from '../../dsp/particle';
import type { PDef, PMode, ParticleProject, PSpec, WaveKind } from '../../dsp/particle';
import type { Audio } from '../../dsp/types';
import { getAudio } from '../../dsp/render';
import { PARTICLE_RECIPES } from '../../dsp/recipes';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const MODES: { id: PMode; label: string; hint: string }[] = [
  { id: 'cloud', label: 'Grain cloud', hint: 'synthetic particles scattered in time and pitch' },
  { id: 'granulator', label: 'Granulator', hint: 'grains cut from a recording' },
  { id: 'pulsar', label: 'Pulsar', hint: 'periodic pulses, gliding from rhythm into pitch' },
  { id: 'trainlet', label: 'Trainlet', hint: 'short band-limited pulse trains' },
];

/** what each mode is for, and where its controls are */
const MODE_NOTES: Record<PMode, string> = {
  cloud: 'Synthetic particles scattered in time and pitch. Choose a waveform, then set frequency, particle duration and density. Timbre and harmonics depend on the waveform.',
  granulator: 'Grains cut from a recording. Pick the source above. "Position in source" is the read position: Start → End scans through the recording (the scan speed), and Random range is the position dispersion. Overlap follows from density × duration (the fill factor at right).',
  pulsar: 'Periodic pulses of a short waveform followed by silence. Pulse rate is the fundamental (rhythm below ~10 Hz, pitch above ~40 Hz); pulsaret frequency is the formant; duty cycle sets the pulsaret duration. Masking is under "Pulsar rhythm" at right.',
  trainlet: 'Short band-limited pulse trains. Set the pulse density and duration, the number of harmonics and the brightness (bandwidth of the train).',
};

const fmtVal = (def: PDef, v: number) => `${def.step < 1 ? v.toFixed(def.step < 0.1 ? 2 : 1) : Math.round(v)} ${def.unit}`.trim();

/** slider that is logarithmic for log parameters */
function PSlider({ label, def, value, onChange }: { label: string; def: PDef; value: number; onChange: (v: number) => void }) {
  if (def.log) {
    const lo = Math.log(def.min);
    const hi = Math.log(def.max);
    const pos = ((Math.log(value) - lo) / (hi - lo)) * 1000;
    return (
      <Slider
        label={label}
        min={0}
        max={1000}
        step={1}
        value={pos}
        format={() => fmtVal(def, value)}
        onChange={(x) => onChange(Math.exp(lo + (x / 1000) * (hi - lo)))}
      />
    );
  }
  return <Slider label={label} min={def.min} max={def.max} step={def.step} value={value} format={(v) => fmtVal(def, v)} onChange={onChange} />;
}

/** the parameter over the length of the texture, as a little graph */
function MiniGraph({ spec, def }: { spec: PSpec; def: PDef }) {
  const pts: string[] = [];
  for (let i = 0; i <= 60; i++) {
    const u = i / 60;
    const v = paramAt({ ...spec, rnd: 0 }, def, u, null);
    const n = def.log ? (Math.log(v) - Math.log(def.min)) / (Math.log(def.max) - Math.log(def.min)) : (v - def.min) / (def.max - def.min);
    pts.push(`${(u * 100).toFixed(1)},${(26 - n * 24).toFixed(1)}`);
  }
  const band = spec.rnd * 12;
  return (
    <svg viewBox="0 0 100 28" style={{ width: '100%', height: 36, background: 'var(--bg-raised)', border: '1px solid var(--line)' }} preserveAspectRatio="none">
      <polyline points={pts.join(' ')} fill="none" stroke="var(--accent)" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
      {band > 0.2 && <polyline points={pts.map((p) => { const [x, y] = p.split(','); return `${x},${(Number(y) - band).toFixed(1)}`; }).join(' ')} fill="none" stroke="var(--accent)" strokeWidth={0.6} opacity={0.35} vectorEffect="non-scaling-stroke" />}
      {band > 0.2 && <polyline points={pts.map((p) => { const [x, y] = p.split(','); return `${x},${(Number(y) + band).toFixed(1)}`; }).join(' ')} fill="none" stroke="var(--accent)" strokeWidth={0.6} opacity={0.35} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

/** controls every mode has: how many, how long, how loud, how far, where */
const SHARED = ['density', 'dur', 'amp', 'depth', 'pan'];

const pdef0 = (id: string) => PDEFS.find((d) => d.id === id)!;

/** waveform choice with a picture of one cycle at the current timbre */
function WaveBox({ title, kind, onKind, allowNone, p, tableAudio, timbre, tpos }: { title: string; kind: string; onKind: (k: string) => void; allowNone?: boolean; p: ParticleProject; tableAudio: Audio | null; timbre: number; tpos: number }) {
  const cyc = useMemo(() => (kind === 'none' ? null : previewCycle(kind as WaveKind, timbre, makeTables(p, tableAudio), tpos)), [kind, timbre, tpos, p.drawn, tableAudio]); // eslint-disable-line react-hooks/exhaustive-deps
  const info = WAVES.find((w) => w.id === kind);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span className="label">{title}</span>
      <Select value={kind} options={[...(allowNone ? [{ value: 'none', label: 'none' }] : []), ...WAVES.map((w) => ({ value: w.id, label: w.label }))]} onChange={onKind} />
      <svg viewBox="0 0 320 60" style={{ width: '100%', height: 60, background: 'var(--bg-raised)', border: '1px solid var(--line)' }} preserveAspectRatio="none">
        <line x1={0} x2={320} y1={30} y2={30} stroke="var(--line)" />
        {cyc && <polyline fill="none" stroke="var(--accent)" strokeWidth={1.2} vectorEffect="non-scaling-stroke" points={Array.from(cyc, (v, i) => `${((i / (cyc.length - 1)) * 320).toFixed(1)},${(30 - Math.max(-1, Math.min(1, v)) * 26).toFixed(1)}`).join(' ')} />}
      </svg>
      {info && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Timbre: {info.timbre}</span>}
    </div>
  );
}

export function ParticleEngine() {
  const p = useApp((s) => s.particle);
  const setParticle = useApp((s) => s.setParticle);
  const setView = useApp((s) => s.setView);
  const sounds = useApp((s) => s.sounds);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [inspect, setInspect] = useState(0.5);

  const [tableAudio, setTableAudio] = useState<Audio | null>(null);
  useEffect(() => {
    let alive = true;
    if (!p.tableId) {
      setTableAudio(null);
      return;
    }
    void getAudio(p.tableId).then((a) => alive && setTableAudio(a));
    return () => {
      alive = false;
    };
  }, [p.tableId]);

  const waveMode = p.mode === 'cloud' || p.mode === 'pulsar';
  const usesTable = waveMode && (p.wave === 'wavetable' || p.waveB === 'wavetable');
  const usesDrawn = waveMode && (p.wave === 'drawn' || p.waveB === 'drawn');
  const hasB = p.waveB !== 'none';
  const defs = PDEFS.filter(
    (d) =>
      d.modes.includes(p.mode) &&
      (d.id !== 'morph' || hasB) &&
      (d.id !== 'tablepos' || usesTable) &&
      (d.id !== 'mixB' || !!p.sourceId2),
  );
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [curveRows, setCurveRows] = useState<Record<string, boolean>>({});
  const shared = defs.filter((d) => SHARED.includes(d.id));
  const specific = defs.filter((d) => !SHARED.includes(d.id));
  const patchSpec = (id: string, patch: Partial<PSpec>) => setParticle({ params: { ...p.params, [id]: { ...p.params[id], ...patch } } });

  const events = useMemo(() => planParticles(p), [JSON.stringify(p)]); // eslint-disable-line react-hooks/exhaustive-deps
  const hint = hintsFor(p, inspect);

  const make = async () => {
    const ctx = await engine.ensure();
    let a: Audio | null = null;
    let b: Audio | null = null;
    if (p.mode === 'granulator') {
      if (!p.sourceId) throw new Error('choose a source recording for the granulator');
      a = await getAudio(p.sourceId);
      if (!a) throw new Error('source sound not available');
      if (p.sourceId2) b = await getAudio(p.sourceId2);
    }
    let table: Audio | null = null;
    if ((p.mode === 'cloud' || p.mode === 'pulsar') && (p.wave === 'wavetable' || p.waveB === 'wavetable')) {
      if (!p.tableId) throw new Error('choose a recording for the wavetable');
      table = await getAudio(p.tableId);
    }
    const audio = renderParticles(p, planParticles(p), ctx.sampleRate, { a, b, table });
    return { ctx, audio };
  };

  const audition = async () => {
    setMessage(null);
    setBusy('rendering…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      const { ctx, audio } = await make();
      const buf = ctx.createBuffer(2, audio.ch[0].length, audio.sr);
      audio.ch.forEach((d, c) => buf.copyToChannel(d as Float32Array<ArrayBuffer>, c));
      await deck.init();
      deck.load(buf);
      deck.seek(0);
      deck.play();
      setMessage({ text: `auditioning ${p.seconds} s · ${events.length} particles` });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    setBusy(null);
  };

  const save = async () => {
    setMessage(null);
    setBusy('rendering…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      const { audio } = await make();
      const s = await addRendered({
        channels: audio.ch,
        sampleRate: audio.sr,
        name: p.name,
        parents: p.mode === 'granulator' && p.sourceId ? [p.sourceId] : [],
        recipe: [{ module: `particle engine · ${p.mode}`, params: { seconds: p.seconds, seed: p.seed } }],
      });
      useApp.getState().setLibraryTab('TRANSF');
      setMessage({ text: `rendered ${s.name} → library (TRANSF)` });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    setBusy(null);
  };

  const renderRow = (def: PDef) => {
    const spec = p.params[def.id];
    const varied = spec.a !== spec.b || spec.rnd > 0 || !!spec.env;
    const open = openRows[def.id] ?? varied;
    const curveOpen = curveRows[def.id] ?? false;
    const setOpen = (v: boolean) => setOpenRows((m) => ({ ...m, [def.id]: v }));
    return (
      <div key={def.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{def.hint}</span>
          <Button small active={open} onClick={() => setOpen(!open)}>{open ? 'Vary ▴' : varied ? 'Varies ▾' : 'Vary ▾'}</Button>
        </div>
        {!open && (
          <PSlider label={def.label} def={def} value={spec.a} onChange={(v) => patchSpec(def.id, { a: v, b: v })} />
        )}
        {open && (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,2fr)', gap: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label accent">{def.label}</span>
              <MiniGraph spec={spec} def={def} />
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <Button small onClick={() => { patchSpec(def.id, { b: spec.a, rnd: 0, env: null }); setCurveRows((m) => ({ ...m, [def.id]: false })); setOpen(false); }}>Single value</Button>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <PSlider label="Start" def={def} value={spec.a} onChange={(v) => patchSpec(def.id, { a: v })} />
              <PSlider label="End" def={def} value={spec.b} onChange={(v) => patchSpec(def.id, { b: v })} />
              <Slider label="Random range" min={0} max={1} step={0.01} value={spec.rnd} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patchSpec(def.id, { rnd: v })} />
              <div style={{ display: 'flex', gap: 6 }}>
                <Button small active={curveOpen || !!spec.env} onClick={() => setCurveRows((m) => ({ ...m, [def.id]: !curveOpen }))}>{spec.env ? 'Edit curve' : 'Advanced: draw curve'}</Button>
                {spec.env && <Button small onClick={() => { patchSpec(def.id, { env: null }); setCurveRows((m) => ({ ...m, [def.id]: false })); }}>Straight line</Button>}
              </div>
              {curveOpen && (
                <div>
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>the curve moves the value from Start (bottom) to End (top) over the whole length</span>
                  <CurveEditor value={spec.env ?? JSON.stringify([[0, 0], [1, 1]])} onChange={(v) => patchSpec(def.id, { env: v })} />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  const step = Math.max(1, Math.ceil(events.length / 2000));
  const plotY = (e: (typeof events)[number]) =>
    p.mode === 'granulator' ? 1 - e.pos : 1 - (Math.log(p.mode === 'pulsar' ? e.formant : e.f) - Math.log(40)) / (Math.log(12000) - Math.log(40));

  return (
    <ScreenFrame
      title={p.name}
      subtitle="generate · particle engine"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <input className="input" style={{ minWidth: 160 }} value={p.name} onChange={(e) => setParticle({ name: e.target.value.replace(/\s+/g, '_') })} aria-label="name" />
            <select
              className="select"
              value=""
              aria-label="recipes"
              onChange={(e) => {
                const r = PARTICLE_RECIPES.find((x) => x.id === e.target.value);
                if (r) {
                  const old = useApp.getState().particle;
                  const patch = r.make(old) as unknown as Record<string, unknown>;
                  const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify((old as unknown as Record<string, unknown>)[k]));
                  setParticle(patch as Partial<ParticleProject>);
                  setMessage({ text: `recipe “${r.label}” set up the particle engine (${patch.mode ?? old.mode} mode; changed: ${changed.join(', ') || 'nothing'}). Everything stays editable; your sound objects are untouched.` });
                }
              }}
            >
              <option value="">Recipe (a starting setting for this instrument)…</option>
              {PARTICLE_RECIPES.map((r) => (
                <option key={r.id} value={r.id} title={r.about}>{r.label}: {r.about}</option>
              ))}
            </select>
            <Button primary disabled={!!busy} onClick={audition}>▶ Audition</Button>
            <Button disabled={!!busy} onClick={save}>▸ Render → library</Button>
            <span className="label" style={{ color: 'var(--accent)' }}>{busy ?? ''}</span>
          </div>
          {message && <div style={{ color: message.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{message.text}</div>}

          <Panel title="Engine">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 8 }}>
              {MODES.map((m) => (
                <Button key={m.id} active={p.mode === m.id} onClick={() => setParticle({ mode: m.id })} style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 2, textTransform: 'none', letterSpacing: 0 }}>
                  <span style={{ textTransform: 'uppercase', letterSpacing: '0.1em' }}>{m.label}</span>
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{m.hint}</span>
                </Button>
              ))}
            </div>
            {p.mode === 'granulator' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="label">Source recording</span>
                  <Select value={p.sourceId} options={[{ value: '', label: 'choose a sound…' }, ...sounds.map((s) => ({ value: s.id, label: s.name }))]} onChange={(v) => setParticle({ sourceId: v })} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="label">Second recording (optional: grains are drawn from both)</span>
                  <Select value={p.sourceId2} options={[{ value: '', label: 'none' }, ...sounds.map((s) => ({ value: s.id, label: s.name }))]} onChange={(v) => setParticle({ sourceId2: v })} />
                </label>
              </>
            )}
            {(p.mode === 'cloud' || p.mode === 'pulsar') && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
                <WaveBox title="Waveform A" kind={p.wave} onKind={(k) => setParticle({ wave: k as WaveKind })} p={p} tableAudio={tableAudio} timbre={paramAt(p.params.timbre, pdef0('timbre'), 0.5, null) / 100} tpos={paramAt(p.params.tablepos, pdef0('tablepos'), 0.5, null) / 100} />
                <WaveBox title="Waveform B (morph target)" kind={p.waveB} allowNone onKind={(k) => setParticle({ waveB: k as WaveKind | 'none' })} p={p} tableAudio={tableAudio} timbre={paramAt(p.params.timbre, pdef0('timbre'), 0.5, null) / 100} tpos={paramAt(p.params.tablepos, pdef0('tablepos'), 0.5, null) / 100} />
              </div>
            )}
            {usesDrawn && (
              <div>
                <span className="label">Drawn waveform: one cycle (drag the points; the ends join up)</span>
                <CurveEditor value={p.drawn} onChange={(v) => setParticle({ drawn: v })} />
              </div>
            )}
            {usesTable && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="label">Wavetable recording (a single cycle is cut from it; scan through it with "Wavetable position")</span>
                <Select value={p.tableId} options={[{ value: '', label: 'choose a sound…' }, ...sounds.map((s) => ({ value: s.id, label: s.name }))]} onChange={(v) => setParticle({ tableId: v })} />
              </label>
            )}
          </Panel>

          {shared.length > 0 && (
            <Panel title="Shared controls · every mode">
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>How many particles, how long, how loud, how far, where. Each is one value until you choose to vary it.</span>
              {shared.map((d) => renderRow(d))}
            </Panel>
          )}
          <Panel title={`${MODES.find((m) => m.id === p.mode)!.label} controls`}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{MODE_NOTES[p.mode]}</span>
            {specific.map((d) => renderRow(d))}
          </Panel>

          <Panel title="Time × pitch">
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{p.mode === 'granulator' ? 'time × position in the source' : 'time × frequency'} · {events.length} particles</span>
            <svg viewBox="0 0 400 120" style={{ width: '100%', background: 'var(--bg-raised)', border: '1px solid var(--line)' }}>
              {events.filter((_, i) => i % step === 0).map((e, i) => (
                <rect key={i} x={(e.t / p.seconds) * 396 + 2} y={plotY(e) * 114 + 3} width={Math.max(1, (e.dur / p.seconds) * 396)} height={1.4} fill="var(--accent)" opacity={0.7} />
              ))}
            </svg>
          </Panel>
        </>
      }
      right={
        <>
          <Panel title="Fill factor & zones" accent>
            <Slider label="Inspect at" min={0} max={1} step={0.01} value={inspect} format={(v) => `${Math.round(v * 100)}% of the length`} onChange={setInspect} />
            <div style={{ fontSize: 22, color: 'var(--accent)' }}>{p.mode === 'pulsar' ? `${Math.round(hint.fill * 100)}% duty` : `fill ${hint.fill.toFixed(2)}`}</div>
            {hint.lines.map((l, i) => <span key={i} className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>{l}</span>)}
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
              fill factor = density × duration: the average number of particles sounding at once
            </span>
          </Panel>
          <Panel title="Shared · shape, organisation, length">
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label">Envelope of each particle</span>
              <Select value={p.shape} options={[{ value: 'hann', label: 'smooth (hann)' }, { value: 'gauss', label: 'gaussian' }, { value: 'expodec', label: 'percussive (exp. decay)' }, { value: 'rexpo', label: 'reversed (swell)' }, { value: 'trap', label: 'trapezoid' }]} onChange={(v) => setParticle({ shape: v as ParticleProject['shape'] })} />
            </label>
            {p.mode !== 'pulsar' && <Slider label="Timing: regular ↔ random" min={0} max={1} step={0.01} value={p.scatter} format={(v) => (v < 0.15 ? 'regular' : v > 0.85 ? 'poisson' : v.toFixed(2))} onChange={(v) => setParticle({ scatter: v })} />}
            <Slider label="Length" min={1} max={120} step={1} value={p.seconds} format={(v) => `${v} s`} onChange={(v) => setParticle({ seconds: v })} />
            <Slider label="Random seed" min={1} max={999} step={1} value={p.seed} onChange={(v) => setParticle({ seed: v })} />
          </Panel>
          {p.mode === 'pulsar' && (
            <Panel title="Pulsar rhythm · masking">
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Silences some pulses, in a pattern (on/off) or at random, which turns a steady tone into a rhythm.</span>
              <Slider label="Burst: pulses on" min={1} max={16} step={1} value={p.burstOn} onChange={(v) => setParticle({ burstOn: v })} />
              <Slider label="Burst: pulses off" min={0} max={16} step={1} value={p.burstOff} onChange={(v) => setParticle({ burstOff: v })} />
              <Slider label="Random masking" min={0} max={100} step={1} value={p.maskChance} format={(v) => `${v}%`} onChange={(v) => setParticle({ maskChance: v })} />
            </Panel>
          )}
        </>
      }
    />
  );
}
