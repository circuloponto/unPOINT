import { CurveEditor } from '../../components/CurveEditor';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { MOD_SHAPES, defaultMod, modulated } from '../../dsp/lfo';
import { moduleById } from '../../dsp/modules';
import type { ModSpec, ModuleInstance, NumParam } from '../../dsp/types';
import { useApp } from '../../state/store';

/** a number parameter: slider plus a switch that puts an LFO or random source on it */
export function ModParam({ inst, p, seconds }: { inst: ModuleInstance; p: NumParam; seconds: number }) {
  const setParam = useApp((s) => s.setModuleParam);
  const setMod = useApp((s) => s.setModuleMod);
  const mod = inst.mods?.[p.id];
  const count = Object.keys(inst.mods ?? {}).length;
  const value = inst.params[p.id] as number;
  const T = Math.max(1, seconds);

  const patch = (x: Partial<ModSpec>) => mod && setMod(inst.uid, p.id, { ...mod, ...x });

  const pts: string[] = [];
  if (mod) {
    for (let i = 0; i <= 120; i++) {
      const t = (i / 120) * T;
      const v = modulated(p, value, mod, t, T);
      pts.push(`${(i / 120) * 100},${(28 - ((v - p.min) / (p.max - p.min)) * 26).toFixed(1)}`);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Slider label={p.label} min={p.min} max={p.max} step={p.step} value={value} format={p.fmt} onChange={(v) => setParam(inst.uid, p.id, v)} />
        </div>
        <Button
          small
          active={!!mod}
          title={mod ? 'remove the modulation' : count >= 2 ? 'a module can modulate at most two parameters' : 'modulate this parameter with an LFO or a random source'}
          disabled={!mod && count >= 2}
          onClick={() => setMod(inst.uid, p.id, mod ? null : defaultMod())}
        >
          ∿
        </Button>
      </div>
      {mod && (
        <div style={{ borderLeft: '2px solid var(--accent)', paddingLeft: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <svg viewBox="0 0 100 30" preserveAspectRatio="none" style={{ width: '100%', height: 40, background: 'var(--bg-raised)', border: '1px solid var(--line)' }}>
            <polyline points={pts.join(' ')} fill="none" stroke="var(--accent)" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
          </svg>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>value over the {T.toFixed(1)} s sound, swinging around the slider</span>
          <Select value={mod.shape} options={MOD_SHAPES.map((s) => ({ value: s.id, label: s.label }))} onChange={(v) => patch({ shape: v as ModSpec['shape'] })} />
          {mod.shape !== 'ramp' && (
            <>
              <Select value={mod.sync} options={[{ value: 'hz', label: 'rate in Hz' }, { value: 'across', label: 'cycles across the sound' }]} onChange={(v) => patch({ sync: v as ModSpec['sync'] })} />
              {mod.sync === 'hz' ? (
                <Slider label="Rate" min={0.02} max={30} step={0.02} value={mod.rate} format={(v) => `${v.toFixed(2)} Hz`} onChange={(v) => patch({ rate: v })} />
              ) : (
                <Slider label="Cycles" min={0.25} max={64} step={0.25} value={mod.cycles} format={(v) => `${v}`} onChange={(v) => patch({ cycles: v })} />
              )}
            </>
          )}
          <Slider label="Depth (share of the whole range)" min={0} max={1} step={0.01} value={mod.depth} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patch({ depth: v })} />
          <Slider label="Start phase" min={0} max={1} step={0.01} value={mod.phase} format={(v) => v.toFixed(2)} onChange={(v) => patch({ phase: v })} />
          {(mod.shape === 'sh' || mod.shape === 'fluct' || mod.shape === 'quant') && (
            <Slider label="Random seed (the sequence is stored)" min={1} max={999} step={1} value={mod.seed} onChange={(v) => patch({ seed: v })} />
          )}
          {mod.shape === 'quant' && <Slider label="Levels" min={2} max={16} step={1} value={mod.levels} onChange={(v) => patch({ levels: v })} />}
          {mod.shape === 'drawn' && <CurveEditor value={mod.curve} onChange={(v) => patch({ curve: v })} />}
        </div>
      )}
    </div>
  );
}

/** every modulation in the chain in one place */
export function ModMatrix() {
  const chain = useApp((s) => s.chain);
  const selectModule = useApp((s) => s.selectModule);
  const setMod = useApp((s) => s.setModuleMod);
  const setSteps = useApp((s) => s.setModuleSteps);
  const rows = chain.flatMap((m) => Object.entries(m.mods ?? {}).map(([pid, spec]) => ({ m, pid, spec })));
  if (!rows.length) return null;
  return (
    <Panel title="Modulation matrix">
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
        Each row is one modulated parameter. The module is rendered at several values of it and the renders are cross-faded along the modulation, so each modulated module costs extra render time.
      </span>
      {rows.map(({ m, pid, spec }) => {
        const def = moduleById(m.moduleId);
        const p = def?.params.find((q) => q.id === pid);
        return (
          <div key={`${m.uid}:${pid}`} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 6 }}>
            <Button small onClick={() => selectModule(m.uid)}>{def?.name ?? m.moduleId}</Button>
            <span>{p?.label ?? pid}</span>
            <span className="label">{spec.shape} · {spec.shape === 'ramp' ? 'once' : spec.sync === 'hz' ? `${spec.rate} Hz` : `${spec.cycles} cycles`} · depth {Math.round(spec.depth * 100)}%</span>
            <label className="label" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              renders
              <select className="select" value={m.modSteps ?? 5} onChange={(e) => setSteps(m.uid, Number(e.target.value))}>
                {[3, 4, 5, 6, 7, 9].map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </label>
            <Button small onClick={() => setMod(m.uid, pid, null)}>×</Button>
          </div>
        );
      })}
    </Panel>
  );
}
