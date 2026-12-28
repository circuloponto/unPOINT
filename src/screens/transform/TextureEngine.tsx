import { useEffect, useMemo, useRef, useState } from 'react';
import { deck } from '../../audio/deck';
import { engine } from '../../audio/engine';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { getAudio } from '../../dsp/render';
import {
  PROPS, STATES, defaultStream, makeShape, partialsOf, planTexture, renderPlan,
} from '../../dsp/texture';
import type { Plan, PropKind, SpaceKind, SpectrumKind, Stream, TextureProject } from '../../dsp/texture';
import { rng } from '../../dsp/util';
import { TEXTURE_RECIPES } from '../../dsp/recipes';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const COLORS = ['var(--accent)', '#6ad7ff', '#9a9a9a', '#ffb454', '#d58bff', '#ff6b8b'];
const colorOf = (i: number) => COLORS[i % COLORS.length];
const LETTERS = 'ABCDEFGHIJ';

const hzFmt = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);
const d2 = (v: number) => v.toFixed(2);

/** A tiny picture of how a propagation mode lays textons out in time. */
function MiniDots({ kind, per = 0.3, active }: { kind: PropKind; per?: number; active?: boolean }) {
  const dots = useMemo(() => {
    const rand = rng(5);
    const shape = makeShape(kind, 1, per, rng(9));
    const out: { x: number; y: number }[] = [];
    const N = 70;
    for (let i = 0; i < N; i++) {
      const x = i / N;
      const sh = kind === 'patterned' ? (i % 7 < 3 ? 1 : 0.15) : kind === 'scattered' ? (rand() < 0.5 ? shape(x) : 0.1) : shape(x);
      if (rand() > sh) continue;
      let y = 0.5;
      if (kind === 'oscillating') y = 0.5 + 0.3 * Math.sin(x * 12);
      if (kind === 'fluctuating') y = 0.5 + 0.28 * Math.sin(x * 7) * Math.cos(x * 3.1);
      if (kind === 'patterned') y = 0.5 + 0.2 * ((i % 7) / 7 - 0.5);
      if (kind === 'scattered') y = 0.5 + (rand() - 0.5) * 0.7;
      out.push({ x, y });
    }
    return out;
  }, [kind, per]);
  return (
    <svg viewBox="0 0 100 22" style={{ width: '100%', height: 22 }}>
      {dots.map((d, i) => (
        <circle key={i} cx={d.x * 98 + 1} cy={d.y * 18 + 2} r={0.9} fill={active ? 'var(--accent)' : '#8a8a8a'} />
      ))}
    </svg>
  );
}

function SpectrumView({ plan, streams, selected }: { plan: Plan; streams: Stream[]; selected: number }) {
  const W = 520;
  const H = 190;
  const fy = (f: number) => H - ((Math.log2(f) - Math.log2(50)) / (Math.log2(18000) - Math.log2(50))) * H;
  const step = Math.max(1, Math.ceil(plan.events.length / 1800));
  return (
    <svg viewBox={`0 0 ${W + 34} ${H + 4}`} style={{ width: '100%', background: 'var(--bg-raised)', border: '1px solid var(--line, #222)' }}>
      {[60, 250, 1000, 4000, 16000].map((f) => (
        <g key={f}>
          <line x1={34} x2={W + 34} y1={fy(f)} y2={fy(f)} stroke="var(--line)" />
          <text x={2} y={fy(f) + 3} fontSize={8} fill="#777">{f >= 1000 ? `${f / 1000}k` : f}</text>
        </g>
      ))}
      {plan.lines.map((l, i) => {
        const pts: string[] = [];
        for (let k = 0; k < l.amp.length; k += 10) pts.push(`${34 + (k / (l.amp.length - 1)) * W},${fy(l.f * Math.pow(2, l.drift[k] / 1200))}`);
        return <polyline key={i} points={pts.join(' ')} fill="none" stroke={colorOf(l.stream)} strokeWidth={selected === l.stream ? 1.4 : 0.8} opacity={0.75} />;
      })}
      {plan.events.filter((_, i) => i % step === 0).map((e, i) => (
        <circle key={i} cx={34 + (e.t / plan.seconds) * W} cy={fy(e.f)} r={selected === e.stream ? 1.4 : 1} fill={colorOf(e.stream)} opacity={selected === e.stream ? 1 : 0.55} />
      ))}
      <text x={W - 30} y={H - 4} fontSize={8} fill="#666">{streams.length} streams</text>
    </svg>
  );
}

function SpaceView({ plan, selected }: { plan: Plan; selected: number }) {
  const S = 190;
  const c = S / 2;
  const R = S / 2 - 12;
  const step = Math.max(1, Math.ceil(plan.events.length / 900));
  const pos = (theta: number, r: number) => [c + Math.sin(theta) * r * R, c - Math.cos(theta) * r * R];
  return (
    <svg viewBox={`0 0 ${S} ${S}`} style={{ width: '100%', maxHeight: 220, background: 'var(--bg-raised)', border: '1px solid var(--line, #222)' }}>
      <circle cx={c} cy={c} r={R} fill="none" stroke="#222" />
      <circle cx={c} cy={c} r={R * 0.5} fill="none" stroke="var(--line)" />
      <circle cx={c} cy={c} r={2} fill="#666" />
      <text x={c} y={9} fontSize={7} fill="#666" textAnchor="middle">FRONT</text>
      {plan.events.filter((_, i) => i % step === 0).map((e, i) => {
        const [x, y] = pos(e.theta, e.r);
        return <rect key={i} x={x - 1} y={y - 1} width={2} height={2} fill={colorOf(e.stream)} opacity={selected === e.stream ? 1 : 0.5} />;
      })}
      {plan.lines.map((l, i) => {
        const [x, y] = pos(l.theta, l.r);
        return <circle key={`l${i}`} cx={x} cy={y} r={2.2} fill="none" stroke={colorOf(l.stream)} />;
      })}
    </svg>
  );
}

const SPECTRA: { id: SpectrumKind; label: string }[] = [{ id: 'stratified', label: 'Stratified' }, { id: 'overlapped', label: 'Overlapped' }, { id: 'dispersed', label: 'Dispersed' }];
const SPACES: { id: SpaceKind; label: string }[] = [{ id: 'parallel', label: 'Parallel' }, { id: 'peripheral', label: 'Peripheral' }, { id: 'free', label: 'Free · points' }];

export function TextureEngine() {
  const project = useApp((s) => s.texture);
  const setTexture = useApp((s) => s.setTexture);
  const setView = useApp((s) => s.setView);
  const sounds = useApp((s) => s.sounds);
  const [showVar, setShowVar] = useState(false);
  const [showAdv, setShowAdv] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [partials, setPartials] = useState<number[] | null>(null);
  const lastAudition = useRef<number>(0);

  const stream = project.streams.find((s) => s.id === project.selected) ?? project.streams[0];
  const sIdx = Math.max(0, project.streams.indexOf(stream));
  const st = STATES.find((x) => x.id === project.state)!;

  const patchStream = (patch: Partial<Stream>) =>
    setTexture({ streams: project.streams.map((s) => (s.id === stream.id ? { ...s, ...patch } : s)) });

  // frequencies taken from a recording tune every stream to its partials
  useEffect(() => {
    let alive = true;
    if (!project.sourceId) {
      setPartials(null);
      return;
    }
    void getAudio(project.sourceId).then((a) => {
      if (alive && a) setPartials(partialsOf(a, 14));
    });
    return () => {
      alive = false;
    };
  }, [project.sourceId]);

  const planKey = JSON.stringify([project, partials]);
  const plan = useMemo(() => planTexture(project, partials), [planKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const makeBuffer = async (p: TextureProject): Promise<{ buf: AudioBuffer; audio: ReturnType<typeof renderPlan> }> => {
    const ctx = await engine.ensure();
    const pl = planTexture(p, partials);
    const audio = renderPlan(pl, ctx.sampleRate, p.seed);
    const buf = ctx.createBuffer(2, audio.ch[0].length, audio.sr);
    audio.ch.forEach((d, c) => buf.copyToChannel(d as Float32Array<ArrayBuffer>, c));
    return { buf, audio };
  };

  const audition = async () => {
    setMessage(null);
    setBusy('rendering the texture…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      const { buf } = await makeBuffer(project);
      await deck.init();
      deck.load(buf);
      deck.seek(0);
      deck.play();
      lastAudition.current = Date.now();
      setMessage({ text: `auditioning ${project.seconds} s · ${plan.events.length} textons · ${plan.lines.length} filament lines` });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    setBusy(null);
  };

  const save = async (coalesce: boolean) => {
    setMessage(null);
    setBusy(coalesce ? 'coalescing…' : 'rendering…');
    await new Promise((r) => setTimeout(r, 20));
    try {
      const p: TextureProject = coalesce ? { ...project, forming: 'coalesce', formAmount: Math.max(project.formAmount, 0.8) } : project;
      const { audio } = await makeBuffer(p);
      const s = await addRendered({
        channels: audio.ch,
        sampleRate: audio.sr,
        name: project.name,
        parents: project.sourceId ? [project.sourceId] : [],
        tags: [],
        kind: coalesce ? 'OBJ' : 'TRANSF',
        recipe: [{ module: 'texture engine', params: { state: p.state, entropy: p.entropy, streams: p.streams.length, forming: p.forming, seconds: p.seconds } }],
      });
      useApp.getState().setLibraryTab(coalesce ? 'OBJ' : 'TRANSF');
      setMessage({ text: coalesce ? `coalesced into a sound object: ${s.name}, saved to the library (OBJ)` : `rendered ${s.name} → library (TRANSF)` });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : 'render failed', error: true });
    }
    setBusy(null);
  };

  const addStream = (kind: 'texton' | 'filament') => {
    const s = defaultStream(kind, kind === 'texton' ? `textons ${project.streams.length + 1}` : `filaments ${project.streams.length + 1}`);
    setTexture({ streams: [...project.streams, s], selected: s.id });
  };
  const removeStream = (id: string) => {
    if (project.streams.length <= 1) return;
    const rest = project.streams.filter((s) => s.id !== id);
    setTexture({ streams: rest, selected: project.selected === id ? rest[0].id : project.selected });
  };

  const sourceSounds = sounds.filter((s) => s.kind === 'RAW' || s.kind === 'TRANSF');

  return (
    <ScreenFrame
      title={project.name}
      subtitle="generate · texture engine"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <input
              className="input"
              style={{ minWidth: 160 }}
              value={project.name}
              onChange={(e) => setTexture({ name: e.target.value.replace(/\s+/g, '_') })}
              aria-label="texture name"
            />
            <select
              className="select"
              value=""
              aria-label="recipes"
              onChange={(e) => {
                const r = TEXTURE_RECIPES.find((x) => x.id === e.target.value);
                if (r) {
                  const old = useApp.getState().texture;
                  const patch = r.make(old) as unknown as Record<string, unknown>;
                  const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify((old as unknown as Record<string, unknown>)[k]));
                  setTexture(patch as Partial<TextureProject>);
                  setMessage({ text: `recipe “${r.label}” set up the texture engine (changed: ${changed.join(', ') || 'nothing'}). Everything stays editable; your sound objects are untouched.` });
                }
              }}
            >
              <option value="">Recipe (a starting setting for this instrument)…</option>
              {TEXTURE_RECIPES.map((r) => (
                <option key={r.id} value={r.id}>{r.label}: {r.about}</option>
              ))}
            </select>
            <Button primary disabled={!!busy} onClick={audition}>▶ Audition</Button>
            <Button disabled={!!busy} onClick={() => save(true)} title={`gathers the last ${project.coalesceSec} s into one event and saves it as a sound object`}>Coalesce → object</Button>
            <Button disabled={!!busy} onClick={() => save(false)}>▸ Render → library</Button>
            <span className="label" style={{ color: busy ? 'var(--accent)' : undefined }}>{busy ?? ''}</span>
          </div>
          {message && <div style={{ color: message.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{message.text}</div>}

          <Panel title="Instrument · streams">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
              {project.streams.map((s, i) => (
                <div
                  key={s.id}
                  role="button"
                  tabIndex={0}
                  className={`btn ${s.id === stream.id ? 'active' : ''}`}
                  style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 4, textTransform: 'none', letterSpacing: 0, borderColor: s.id === stream.id ? colorOf(i) : undefined }}
                  onClick={() => setTexture({ selected: s.id })}
                  onKeyDown={(e) => e.key === 'Enter' && setTexture({ selected: s.id })}
                >
                  <span className="label" style={{ display: 'flex', justifyContent: 'space-between', color: colorOf(i) }}>
                    <span>{LETTERS[i]} · {s.kind === 'texton' ? 'TEXTONS' : 'FILAMENTS'}</span>
                    <span>{s.prop}</span>
                  </span>
                  <span>{s.name}</span>
                  <MiniDots kind={s.prop} per={s.periodicity} active={s.id === stream.id} />
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0, display: 'flex', justifyContent: 'space-between' }}>
                    <span>{s.spectrum} · {s.space}</span>
                    {project.streams.length > 1 && (
                      <span
                        role="button"
                        aria-label="remove stream"
                        style={{ cursor: 'pointer', color: 'var(--danger)' }}
                        onClick={(e) => { e.stopPropagation(); removeStream(s.id); }}
                      >×</span>
                    )}
                  </span>
                </div>
              ))}
              <Button dashed onClick={() => addStream('texton')}>+ Texton stream</Button>
              <Button dashed onClick={() => addStream('filament')}>+ Filament stream</Button>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label">Spectrum source (tune all streams to a recording's partials)</span>
              <Select
                value={project.sourceId}
                options={[{ value: '', label: 'none: free frequencies' }, ...sourceSounds.map((s) => ({ value: s.id, label: s.name }))]}
                onChange={(v) => setTexture({ sourceId: v })}
              />
              {project.sourceId && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{partials ? `${partials.length} partials taken from the recording: ${partials.slice(0, 8).map(hzFmt).join(', ')}${partials.length > 8 ? '…' : ''}` : 'analysing…'}</span>}
            </label>
          </Panel>

          <Panel title="Instrument · state">
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>where the whole texture sits between order and chaos</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
              {STATES.map((s) => (
                <Button key={s.id} active={project.state === s.id} onClick={() => setTexture({ state: s.id })} style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 2, textTransform: 'none', letterSpacing: 0 }}>
                  <span style={{ textTransform: 'uppercase', letterSpacing: '0.1em' }}>{s.label}</span>
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{s.hint}</span>
                </Button>
              ))}
            </div>
            <Slider label="Ordered ↔ entropic" min={0} max={1} step={0.01} value={project.entropy} format={d2} onChange={(v) => setTexture({ entropy: v })} />
          </Panel>

          <Panel title={`Texture · propagation · stream ${LETTERS[sIdx]}`} accent>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>how {stream.kind === 'texton' ? 'textons follow each other in time' : 'the lines breathe over time'}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button small active={stream.curve === 'curved'} onClick={() => patchStream({ curve: 'curved' })}>Curved</Button>
              <Button small active={stream.curve === 'angular'} onClick={() => patchStream({ curve: 'angular' })}>Angular</Button>
              <input className="input" style={{ marginLeft: 'auto', width: 160 }} value={stream.name} onChange={(e) => patchStream({ name: e.target.value })} aria-label="stream name" />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
              {PROPS.map((p) => (
                <Button key={p.id} active={stream.prop === p.id} onClick={() => patchStream({ prop: p.id })} style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span>{p.label}</span>
                  <MiniDots kind={p.id} per={stream.periodicity} active={stream.prop === p.id} />
                </Button>
              ))}
            </div>
            <Slider label={stream.kind === 'texton' ? 'Density' : 'Lines (density ÷ 50)'} min={5} max={1500} step={5} value={stream.density} format={(v) => (stream.kind === 'texton' ? `${v} /s` : `${Math.max(1, Math.min(16, Math.round(v / 50)))} lines`)} onChange={(v) => patchStream({ density: v })} />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>
                Variation · entropy {d2(stream.entropy)} · periodicity {d2(stream.periodicity)} · deviation {d2(stream.deviation)}
              </span>
              <Button small active={showVar} onClick={() => setShowVar(!showVar)}>{showVar ? 'Hide ▴' : 'Variation ▾'}</Button>
            </div>
            {showVar && (
              <>
                <Slider label="Entropy (timing randomness)" min={0} max={1} step={0.01} value={stream.entropy} format={d2} onChange={(v) => patchStream({ entropy: v })} />
                <Slider label="Periodicity (rate of the pattern)" min={0} max={1} step={0.01} value={stream.periodicity} format={d2} onChange={(v) => patchStream({ periodicity: v })} />
                <Slider label="Local deviation" min={0} max={1} step={0.01} value={stream.deviation} format={d2} onChange={(v) => patchStream({ deviation: v })} />
              </>
            )}
          </Panel>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
            <Panel title="Texture · spectrum">
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>frequency × time, {project.seconds} s</span>
              <SpectrumView plan={plan} streams={project.streams} selected={sIdx} />
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="label">{LETTERS[sIdx]}</span>
                {SPECTRA.map((x) => <Button key={x.id} small active={stream.spectrum === x.id} onClick={() => patchStream({ spectrum: x.id })}>{x.label}</Button>)}
              </div>
              <Slider label="Spectral height (centre)" min={60} max={16000} step={10} value={stream.heightHz} format={hzFmt} onChange={(v) => patchStream({ heightHz: v })} />
              <Slider label="Width" min={0} max={1} step={0.01} value={stream.width} format={(v) => (v < 0.2 ? 'narrow' : v > 0.7 ? 'wide' : 'medium')} onChange={(v) => patchStream({ width: v })} />
              <Slider label="Bias" min={-1} max={1} step={0.05} value={stream.bias} format={(v) => (v > 0.1 ? 'up' : v < -0.1 ? 'down' : 'none')} onChange={(v) => patchStream({ bias: v })} />
            </Panel>
            <Panel title="Texture · space">
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>pan × depth, seen from above</span>
              <SpaceView plan={plan} selected={sIdx} />
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="label">{LETTERS[sIdx]}</span>
                {SPACES.map((x) => <Button key={x.id} small active={stream.space === x.id} onClick={() => patchStream({ space: x.id })}>{x.label}</Button>)}
              </div>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>stereo for now: pan is the left–right position, depth lowers the level of far points</span>
            </Panel>
          </div>
        </>
      }
      right={
        <>
          <Panel title={`Texture · texton shape · ${LETTERS[sIdx]}`}>
            <Slider label="Definition" min={0} max={1} step={0.01} value={stream.definition} format={(v) => (v < 0.34 ? 'sharp' : v > 0.67 ? 'soft' : 'medium')} onChange={(v) => patchStream({ definition: v })} />
            <Slider label={stream.kind === 'texton' ? 'Duration' : 'Duration (unused for lines)'} min={2} max={1500} step={1} value={stream.durMs} format={(v) => `${v} ms`} onChange={(v) => patchStream({ durMs: v })} />
            <Slider label="Glide per texton" min={-1200} max={1200} step={10} value={stream.glideCents} format={(v) => `${v > 0 ? '+' : ''}${v} c`} onChange={(v) => patchStream({ glideCents: v })} />
            <Slider label="Level" min={0} max={1} step={0.01} value={stream.level} format={d2} onChange={(v) => patchStream({ level: v })} />
          </Panel>
          <Panel title="Instrument · length and seed" accent>
            <Slider label="Length" min={2} max={120} step={1} value={project.seconds} format={(v) => `${v} s`} onChange={(v) => setTexture({ seconds: v })} />
            <Slider label="Random seed" min={1} max={999} step={1} value={project.seed} onChange={(v) => setTexture({ seed: v })} />
          </Panel>
          <Panel
            title="Advanced · coordination & motion"
            aside={<Button small active={showAdv} onClick={() => setShowAdv(!showAdv)}>{showAdv ? 'Hide ▴' : 'Show ▾'}</Button>}
          >
            {!showAdv && (
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
                How the streams move together: {project.shared ? 'shared envelopes' : 'independent envelopes'} · perturbation {d2(project.perturbAmount)} · {project.growth} · {project.motion}
              </span>
            )}
            {showAdv && (<>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={project.shared} onChange={(e) => setTexture({ shared: e.target.checked })} />
              <span className="label">shared envelopes on all streams</span>
            </label>
            <Slider label="Perturbation speed" min={0.1} max={30} step={0.1} value={project.perturbSpeed} format={(v) => `${v} Hz`} onChange={(v) => setTexture({ perturbSpeed: v })} />
            <Slider label="Perturbation amount" min={0} max={1} step={0.01} value={project.perturbAmount} format={d2} onChange={(v) => setTexture({ perturbAmount: v })} />
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label">Growth</span>
              <Select value={project.growth} options={[{ value: 'steady', label: 'steady' }, { value: 'dilating', label: 'dilating' }, { value: 'contracting', label: 'contracting' }]} onChange={(v) => setTexture({ growth: v as TextureProject['growth'] })} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label">Motion</span>
              <Select value={project.motion} options={[{ value: 'still', label: 'still' }, { value: 'flow', label: 'flow · laminar' }, { value: 'turbulent', label: 'turbulent' }, { value: 'morph', label: 'laminar → turbulent' }]} onChange={(v) => setTexture({ motion: v as TextureProject['motion'] })} />
            </label>
            </>)}
          </Panel>
          <Panel title="Forming">
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['none', 'deform', 'coalesce', 'transform'] as const).map((f) => (
                <Button key={f} small active={project.forming === f} onClick={() => setTexture({ forming: f })}>{f}</Button>
              ))}
            </div>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
              {project.forming === 'coalesce' && `coalesce: the texture gathers into one event over ${project.coalesceSec.toFixed(1)} s. "Coalesce → object" does this and saves a sound object`}
              {project.forming === 'deform' && 'deform: time and pitch slowly bend out of shape'}
              {project.forming === 'transform' && 'transform: the textons soften, lengthen and climb in pitch over the whole texture'}
              {project.forming === 'none' && 'no forming: the texture is rendered as it is'}
            </span>
            {project.forming !== 'none' && <Slider label="Amount" min={0} max={1} step={0.01} value={project.formAmount} format={d2} onChange={(v) => setTexture({ formAmount: v })} />}
            {project.forming === 'coalesce' && <Slider label="Gathering time" min={0.5} max={Math.max(1, project.seconds)} step={0.1} value={project.coalesceSec} format={(v) => `${v.toFixed(1)} s`} onChange={(v) => setTexture({ coalesceSec: v })} />}
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>state: {st.label.toLowerCase()} · {plan.events.length} textons · {plan.lines.length} lines</span>
          </Panel>
        </>
      }
    />
  );
}
