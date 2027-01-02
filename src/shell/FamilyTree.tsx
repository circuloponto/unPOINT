import { useMemo, useState } from 'react';
import { Button, Panel } from '../components/ui';
import { MODULES } from '../dsp/modules';
import type { Sound } from '../lib/types';
import { secs } from '../lib/format';
import { useApp } from '../state/store';

export type Distance = 'original' | 'identity' | 'mutation' | 'transmutation';

const IDENTITY_NAMES = new Set(['scrub deck', 'trim', 'Trim']);
const FAR_TABS = new Set(['spectral', 'granular', 'distort', 'generate', 'grm', 'soundmagic', 'modules']);

/**
 * How far a sound is from its parent, estimated from how it was made:
 * identity = the same sound (trimmed, recorded from the deck); mutation = the same sound coloured or placed
 * (filtered, shaped, spaced, pitched, cut); transmutation = a different sound grown from it (spectral, granular,
 * waveset or engine work, objects, sketches).
 */
export function distanceOf(s: Sound): Distance {
  if (!s.parents.length) return 'original';
  const mods = s.recipe ?? [];
  if (!mods.length || mods.every((m) => IDENTITY_NAMES.has(m.module))) return 'identity';
  for (const m of mods) {
    const name = m.module.toLowerCase();
    if (/engine|sketch|sound object|texture|particle/.test(name)) return 'transmutation';
    const def = MODULES.find((d) => d.name === m.module);
    if (def && FAR_TABS.has(def.tab)) return 'transmutation';
  }
  return 'mutation';
}

const COLOR: Record<Distance, string> = { original: 'var(--fg-dim)', identity: 'var(--fg)', mutation: '#ffcc33', transmutation: 'var(--accent)' };
const NW = 190;
const NH = 50;
const GX = 70;
const GY = 16;

export function FamilyTreeOverlay({ onClose }: { onClose: () => void }) {
  const sounds = useApp((s) => s.sounds);
  const selectedId = useApp((s) => s.selectedId);
  const select = useApp((s) => s.select);
  const setStage = useApp((s) => s.setStage);
  const setLibraryTab = useApp((s) => s.setLibraryTab);
  const [showAll, setShowAll] = useState(false);
  const [focus, setFocus] = useState<string | null>(selectedId);

  const layout = useMemo(() => {
    const byId = new Map(sounds.map((s) => [s.id, s]));
    const parents = new Map(sounds.map((s) => [s.id, s.parents.filter((p) => byId.has(p))]));
    const kids = new Map<string, string[]>();
    for (const s of sounds) for (const p of parents.get(s.id) ?? []) kids.set(p, [...(kids.get(p) ?? []), s.id]);
    const related = (id: string) => (parents.get(id)?.length ?? 0) + (kids.get(id)?.length ?? 0) > 0;
    const shown = sounds.filter((s) => showAll || related(s.id));
    // column = longest path from a root
    const level = new Map<string, number>();
    const depth = (id: string, seen: Set<string>): number => {
      if (level.has(id)) return level.get(id)!;
      if (seen.has(id)) return 0;
      seen.add(id);
      const ps = parents.get(id) ?? [];
      const d = ps.length ? 1 + Math.max(...ps.map((p) => depth(p, seen))) : 0;
      level.set(id, d);
      return d;
    };
    shown.forEach((s) => depth(s.id, new Set()));
    const cols = new Map<number, Sound[]>();
    for (const s of shown) cols.set(level.get(s.id) ?? 0, [...(cols.get(level.get(s.id) ?? 0) ?? []), s]);
    const pos = new Map<string, { x: number; y: number }>();
    let maxRows = 0;
    for (const [c, list] of cols) {
      // keep children near their first parent
      list.sort((a, b) => {
        const ya = pos.get(parents.get(a.id)?.[0] ?? '')?.y ?? a.createdAt;
        const yb = pos.get(parents.get(b.id)?.[0] ?? '')?.y ?? b.createdAt;
        return ya - yb || a.createdAt - b.createdAt;
      });
      list.forEach((s, r) => pos.set(s.id, { x: c * (NW + GX) + 20, y: r * (NH + GY) + 20 }));
      maxRows = Math.max(maxRows, list.length);
    }
    return { shown, pos, parents, kids, byId, width: (Math.max(0, ...cols.keys()) + 1) * (NW + GX) + 20, height: maxRows * (NH + GY) + 40 };
  }, [sounds, showAll]);

  // the lineage of the focused sound: its ancestors and descendants
  const lineage = useMemo(() => {
    const set = new Set<string>();
    if (!focus) return set;
    const up = (id: string) => { if (set.has(id)) return; set.add(id); (layout.parents.get(id) ?? []).forEach(up); };
    const down = (id: string) => { if (set.has(id)) return; set.add(id); (layout.kids.get(id) ?? []).forEach(down); };
    set.add(focus);
    (layout.parents.get(focus) ?? []).forEach(up);
    (layout.kids.get(focus) ?? []).forEach(down);
    return set;
  }, [focus, layout]);

  const f = focus ? layout.byId.get(focus) : undefined;
  const dist = f ? distanceOf(f) : null;

  return (
    <div role="dialog" aria-label="Family tree" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.78)', display: 'grid', placeItems: 'center', zIndex: 10 }} onClick={onClose}>
      <div style={{ width: 'min(1180px, 96vw)', maxHeight: '90vh', overflow: 'auto', background: 'var(--bg)' }} onClick={(e) => e.stopPropagation()}>
        <Panel title="Family tree" accent aside={<span style={{ display: 'flex', gap: 6 }}><Button small active={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? 'Hide unrelated' : 'Show unrelated'}</Button><Button small onClick={onClose}>Close</Button></span>}>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.6 }}>
            Each sound sits to the right of the sounds it was made from. The colour of a link says how far the child travelled from its parent, estimated from the processes used:
            <span style={{ color: COLOR.identity }}> identity</span> (same sound),
            <span style={{ color: COLOR.mutation }}> mutation</span> (same sound, changed),
            <span style={{ color: COLOR.transmutation }}> transmutation</span> (a different sound grown from it).
          </span>
          {!layout.shown.length ? (
            <div className="placeholder">no sound has a parent or a child yet · transform something and commit it to the library</div>
          ) : (
            <div style={{ overflow: 'auto', border: '1px solid var(--line-strong)', maxHeight: '52vh' }}>
              <div style={{ position: 'relative', width: layout.width, height: layout.height }}>
                <svg width={layout.width} height={layout.height} style={{ position: 'absolute', left: 0, top: 0 }}>
                  {layout.shown.flatMap((s) =>
                    (layout.parents.get(s.id) ?? []).map((p) => {
                      const a = layout.pos.get(p);
                      const b = layout.pos.get(s.id);
                      if (!a || !b) return null;
                      const x1 = a.x + NW;
                      const y1 = a.y + NH / 2;
                      const x2 = b.x;
                      const y2 = b.y + NH / 2;
                      const mx = (x1 + x2) / 2;
                      const on = lineage.has(p) && lineage.has(s.id);
                      return <path key={`${p}-${s.id}`} d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`} fill="none" stroke={COLOR[distanceOf(s)]} strokeWidth={on ? 2 : 1} opacity={!focus || on ? 1 : 0.2} />;
                    }),
                  )}
                </svg>
                {layout.shown.map((s) => {
                  const p = layout.pos.get(s.id)!;
                  const on = !focus || lineage.has(s.id);
                  return (
                    <div
                      key={s.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setFocus(s.id)}
                      onKeyDown={(e) => e.key === 'Enter' && setFocus(s.id)}
                      style={{ position: 'absolute', left: p.x, top: p.y, width: NW, height: NH, boxSizing: 'border-box', padding: '5px 8px', background: 'var(--bg)', border: `1px solid ${s.id === focus ? 'var(--accent)' : 'var(--line-strong)'}`, opacity: on ? 1 : 0.35, cursor: 'pointer', overflow: 'hidden' }}
                    >
                      <span className="label" style={{ display: 'flex', justifyContent: 'space-between' }}><span>{s.kind}</span><span style={{ color: COLOR[distanceOf(s)] }}>{distanceOf(s)}</span></span>
                      <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'block', fontSize: 12 }}>{s.name}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {f && (
            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--accent)' }}>{f.name}</span>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.6 }}>
                {f.kind} · {secs(f.duration)} · {dist}
                {f.parents.length ? ` · from ${f.parents.map((p) => layout.byId.get(p)?.name ?? 'a deleted sound').join(' + ')}` : ''}
                {(layout.kids.get(f.id)?.length ?? 0) ? ` · ${layout.kids.get(f.id)!.length} child${layout.kids.get(f.id)!.length === 1 ? '' : 'ren'}` : ''}
              </span>
              {!!f.recipe?.length && <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.6 }}>made by: {f.recipe.map((r) => r.module).join(' → ')}</span>}
              {!!f.tags.length && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>tags: {f.tags.join(', ')}</span>}
              {f.notes && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>notes: {f.notes}</span>}
              <div style={{ display: 'flex', gap: 6 }}>
                <Button small onClick={() => { setLibraryTab(f.kind); select(f.id); onClose(); }}>Select in library</Button>
                <Button small onClick={() => { setLibraryTab(f.kind); select(f.id); setStage('transform'); onClose(); }}>Open in Transform</Button>
              </div>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
