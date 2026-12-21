import { moduleById } from '../../dsp/modules';
import { rampPreview } from '../../dsp/time';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { CurveEditor } from '../../components/CurveEditor';
import { useApp } from '../../state/store';
import { ModParam } from './ModEditor';
import { TABS } from './Palette';

export function ModulePanel() {
  const { chain, selectedModule, setModuleParam, setModuleEnabled, setModuleGain, sounds, selectedId } = useApp();
  const inst = chain.find((m) => m.uid === selectedModule);
  const def = inst ? moduleById(inst.moduleId) : undefined;

  if (!inst || !def) {
    return (
      <Panel title="Module">
        <span className="label">add a module from the palette, then select it in the chain to edit it</span>
      </Panel>
    );
  }

  const hasWarmth = def.params.some((p) => p.id === 'warmth');
  const source = sounds.find((x) => x.id === selectedId);

  return (
    <>
      <Panel
        title={def.name}
        accent
        aside={
          <Button small active={inst.enabled} onClick={() => setModuleEnabled(inst.uid, !inst.enabled)}>
            {inst.enabled ? 'Active' : 'Bypassed'}
          </Button>
        }
      >
        <span className="label" style={{ color: 'var(--accent)' }}>
          processor {chain.findIndex((m) => m.uid === inst.uid) + 1} of {chain.length} · {TABS.find((t) => t.id === def.tab)?.label ?? def.tab} · offline · {def.params.some((p) => p.id === 'mix') ? 'has wet/dry' : 'no wet/dry'}
        </span>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>{def.about}</span>
        {inst.moduleId === 'speed-ramp' && source && <RampGraph params={inst.params} duration={source.duration} />}
        {def.params.map((p) => {
          if (p.kind === 'num') {
            return <ModParam key={p.id} inst={inst} p={p} seconds={source?.duration ?? 10} />;
          }
          if (p.kind === 'curve') {
            return (
              <div key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="label">{p.label}</span>
                <CurveEditor value={inst.params[p.id] as string} onChange={(v) => setModuleParam(inst.uid, p.id, v)} />
              </div>
            );
          }
          if (p.kind === 'sel') {
            return (
              <label key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="label">{p.label}</span>
                <Select value={inst.params[p.id] as string} options={p.options} onChange={(v) => setModuleParam(inst.uid, p.id, v)} />
              </label>
            );
          }
          return (
            <label key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label">{p.label}</span>
              <Select
                value={inst.params[p.id] as string}
                options={[
                  { value: '', label: 'choose a sound…' },
                  ...sounds.filter((s) => s.id !== selectedId).map((s) => ({ value: s.id, label: s.name })),
                ]}
                onChange={(v) => setModuleParam(inst.uid, p.id, v)}
              />
            </label>
          );
        })}
        {inst.moduleId !== 'varispeed' && inst.moduleId !== 'loop-region' && (
          <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
            <Slider
              label="Output gain"
              min={-24}
              max={12}
              step={0.5}
              value={inst.gain ?? 0}
              format={(v) => (v === 0 ? '0 dB' : `${v > 0 ? '+' : ''}${v} dB`)}
              onChange={(v) => setModuleGain(inst.uid, v)}
            />
            {(inst.gain ?? 0) !== 0 && <Button small onClick={() => setModuleGain(inst.uid, 0)}>Reset to 0 dB</Button>}
          </div>
        )}
      </Panel>
      {hasWarmth && (
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
          module warmth stacks with the global WARMTH in the top bar.
        </span>
      )}
    </>
  );
}

/** Speed over the course of the sound (or the ramp time), so you can see what the ramp will do. */
function RampGraph({ params, duration }: { params: Record<string, number | string>; duration: number }) {
  const { points, outSeconds, mode, warning } = rampPreview(params, duration);
  const ys = points.map((p) => p[1]);
  const lo = Math.min(0, ...ys);
  const hi = Math.max(0.5, ...ys) * 1.1;
  const W = 240;
  const H = 80;
  const px = (x: number) => 4 + x * (W - 8);
  const py = (y: number) => H - 4 - ((y - lo) / (hi - lo)) * (H - 8);
  const path = points.map(([x, y], i) => `${i ? 'L' : 'M'}${px(x).toFixed(1)},${py(y).toFixed(1)}`).join(' ');
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', border: '1px solid var(--line-strong)', background: 'var(--bg-raised)' }}>
        <line x1={4} x2={W - 4} y1={py(0)} y2={py(0)} stroke="var(--line-strong)" />
        <line x1={4} x2={W - 4} y1={py(1)} y2={py(1)} stroke="var(--line-strong)" strokeDasharray="3 3" />
        <path d={path} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
      </svg>
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>
        speed over {mode === 'across' ? 'the sound' : 'time'} (dashed = 1×) · result ≈ {outSeconds.toFixed(1)} s from {duration.toFixed(1)} s
      </span>
      {warning && (
        <div style={{ color: 'var(--warn)', fontSize: 12, marginTop: 6, lineHeight: 1.4 }}>⚠ {warning}</div>
      )}
    </div>
  );
}
