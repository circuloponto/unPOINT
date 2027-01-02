import { useState } from 'react';
import { Button, Chip, Panel, Slider } from '../../components/ui';
import { defaultParams, MODULES } from '../../dsp/modules';
import { steadySoundMagic } from '../../dsp/soundmagic/effects';
import type { ModuleDef, ModuleInstance, ParamDef } from '../../dsp/types';
import { rng } from '../../dsp/util';
import { uid } from '../../lib/format';
import { useApp } from '../../state/store';

const FAMILIES: { id: string; label: string }[] = [
  { id: 'time', label: 'Time' }, { id: 'granular', label: 'Granular' }, { id: 'pitch', label: 'Pitch' }, { id: 'spectral', label: 'Spectral' }, { id: 'filter', label: 'Filter' },
  { id: 'space', label: 'Space' }, { id: 'distort', label: 'Distort' }, { id: 'dynamics', label: 'Dynamics' }, { id: 'mod', label: 'Mod' }, { id: 'recipes', label: 'Recipes' },
  { id: 'tradition', label: 'Tape & Concrete' }, { id: 'beast', label: 'BEAST' }, { id: 'grm', label: 'GRM' }, { id: 'soundmagic', label: 'SoundMagic' }, { id: 'modules', label: 'Devices' },
];

/** modules whose length or cost can explode when their settings are randomised */
const SKIP = new Set(['time-stretch', 'spec-timestretch', 'ws-repeat', 'ws-stretch', 'random-chunks', 'brassage', 'sausage', 'recursive-granulation', 'repeater', 'howlround', 'spec-hpss', 'convolution-reverb']);

function randomise(def: ModuleDef, wild: number, rand: () => number): Record<string, number | string> {
  const params = defaultParams(def);
  for (const p of def.params as ParamDef[]) {
    if (p.kind === 'num') {
      const range = p.max - p.min;
      let v = (params[p.id] as number) + (rand() * 2 - 1) * 0.5 * wild * range;
      v = Math.min(p.max, Math.max(p.min, v));
      if (p.step >= 1) v = Math.round(v);
      else v = Math.round(v / p.step) * p.step;
      params[p.id] = Number(v.toFixed(4));
    } else if (p.kind === 'sel' && rand() < wild) {
      params[p.id] = p.options[Math.floor(rand() * p.options.length)].value;
    }
  }
  return steadySoundMagic(def, params);
}

export const mutateSettings = { families: ['time', 'filter', 'space'] as string[], count: 3, wild: 0.5, append: false };

/** Builds a random chain from the given settings and puts it in the store. Returns a note. */
export function rollRandomChain(): string {
  const { families, count, wild, append } = mutateSettings;
  const st = useApp.getState();
  const pool = MODULES.filter((m) => families.includes(m.tab) && !SKIP.has(m.id) && !m.params.some((p) => p.kind === 'sound'));
  if (!pool.length) return 'choose at least one family';
  const rand = rng(Math.floor(Math.random() * 1e9));
  const made: ModuleInstance[] = Array.from({ length: count }, () => {
    const def = pool[Math.floor(rand() * pool.length)];
    return { uid: uid(), moduleId: def.id, params: randomise(def, wild, rand), enabled: true };
  });
  const names = made.map((m) => MODULES.find((d) => d.id === m.moduleId)?.name ?? m.moduleId);
  st.setChain(append ? [...st.chain, ...made] : made, st.mutateUndo ?? st.chain);
  return `random chain: ${names.join(' → ')}`;
}

export function MutatePanel() {
  const undo = useApp((s) => s.mutateUndo);
  const discard = useApp((s) => s.discardMutation);
  const [families, setFamilies] = useState<string[]>(['time', 'filter', 'space']);
  const [count, setCount] = useState(3);
  const [wild, setWild] = useState(0.5);
  const [append, setAppend] = useState(false);
  const [note, setNote] = useState('');

  mutateSettings.families = families;
  mutateSettings.count = count;
  mutateSettings.wild = wild;
  mutateSettings.append = append;
  const toggle = (id: string) => setFamilies((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]));

  const mutate = () => setNote(rollRandomChain());

  return (
    <Panel title="Random chain">
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
        Builds a random chain of processors from the families you choose. The live chain plays it at once; keep it by carrying on, or discard it to get your previous chain back. Modules that need a second sound or that can blow up in length are left out.
      </span>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {FAMILIES.map((f) => (
          <Chip key={f.id} on={families.includes(f.id)} onClick={() => toggle(f.id)}>{f.label}</Chip>
        ))}
      </div>
      <Slider label="Modules" min={1} max={8} step={1} value={count} onChange={setCount} />
      <Slider label="Wildness (how far settings stray from the defaults)" min={0} max={1} step={0.01} value={wild} format={(v) => `${Math.round(v * 100)}%`} onChange={setWild} />
      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input type="checkbox" checked={append} onChange={(e) => setAppend(e.target.checked)} />
        <span className="label">add to the chain instead of replacing it</span>
      </label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button primary onClick={mutate}>Random chain</Button>
        <Button disabled={!undo} onClick={() => { discard(); setNote('restored the previous chain'); }}>Discard, go back</Button>
      </div>
      {note && <span className="label" style={{ textTransform: 'none', letterSpacing: 0, color: 'var(--accent)' }}>{note}</span>}
    </Panel>
  );
}
