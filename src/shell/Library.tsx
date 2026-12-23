import { useState, type ReactNode } from 'react';
import { exportSound, exportSounds, type Bits } from '../lib/exportSounds';
import { LoadAudioButton } from '../components/LoadAudioButton';
import { Tab, Button } from '../components/ui';
import { Waveform } from '../components/Waveform';
import { secs } from '../lib/format';
import { confirmDeleteSound, confirmDeleteSounds } from '../lib/ingest';
import type { LibraryKind } from '../lib/types';
import { useApp } from '../state/store';
import { TYPOMORPHOLOGY } from './Settings';

const KINDS: LibraryKind[] = ['RAW', 'TRANSF', 'OBJ'];

export function Library({ footer }: { footer?: ReactNode }) {
  const { sounds, peaks, libraryTab, setLibraryTab, tagFilter, setTagFilter, selectedId, select, setStage } = useApp();

  const counts = Object.fromEntries(KINDS.map((k) => [k, sounds.filter((s) => s.kind === k).length]));
  const q = tagFilter.trim().toLowerCase();
  const [bits, setBits] = useState<Bits>(24);
  const [note, setNote] = useState('');
  // renaming in place: double-click a name (or press the pencil), Enter keeps it, Escape cancels
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const commitName = (id: string) => {
    const n = draft.trim().replace(/\s+/g, '_');
    const st = useApp.getState();
    const clash = st.sounds.some((x) => x.id !== id && x.name === n);
    if (!n) setNote('a name cannot be empty');
    else if (clash) setNote(`"${n}" is already used by another sound`);
    else if (n !== st.sounds.find((x) => x.id === id)?.name) { st.updateSound(id, { name: n }); setNote(`renamed to ${n}`); }
    setEditing(null);
  };
  // ticked rows, for deleting several at once; shift-click ticks a range
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [lastTick, setLastTick] = useState<string | null>(null);
  const tick = (id: string, shift: boolean, ids: string[]) => {
    setTicked((t) => {
      const n = new Set(t);
      const a = lastTick ? ids.indexOf(lastTick) : -1;
      const b = ids.indexOf(id);
      if (shift && a >= 0 && b >= 0) { const on = !t.has(id); for (let i = Math.min(a, b); i <= Math.max(a, b); i++) { if (on) n.add(ids[i]); else n.delete(ids[i]); } }
      else if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
    setLastTick(id);
  };
  const list = sounds.filter((s) => s.kind === libraryTab && (!q || s.tags.some((t) => t.includes(q))));

  return (
    <aside className="left">
      <div className="library-head">
        <span className="label accent">Library</span>
      </div>
      <div className="library-tabs">
        {KINDS.map((k) => (
          <Tab key={k} active={libraryTab === k} onClick={() => setLibraryTab(k)}>
            {k} {counts[k]}
          </Tab>
        ))}
      </div>
      <div className="library-filter">
        <span className="label">Filter by tag</span>
        <input
          className="field"
          placeholder="metallic"
          value={tagFilter}
          onChange={(e) => setTagFilter(e.target.value)}
        />
        <select className="select" value="" aria-label="typomorphology filter" onChange={(e) => e.target.value && setTagFilter(e.target.value)} style={{ marginTop: 6 }}>
          <option value="">Typomorphology…</option>
          {TYPOMORPHOLOGY.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '4px 8px', flexWrap: 'wrap' }}>
        <Button small onClick={() => setTicked(new Set(list.map((x) => x.id)))} disabled={!list.length} title="tick every sound listed here">tick all</Button>
        <Button small onClick={() => setTicked(new Set())} disabled={!ticked.size}>untick</Button>
        <Button small disabled={!ticked.size} onClick={() => { if (confirmDeleteSounds([...ticked])) setTicked(new Set()); }} title="deletes every ticked sound, asking once">delete ticked ({ticked.size})</Button>
      </div>
      <div className="library-list">
        {list.length === 0 && (
          <div className="library-empty">{sounds.length === 0 ? 'library is empty · load or record a sound' : 'no sounds here'}</div>
        )}
        {list.map((s) => (
          <div
            key={s.id}
            role="button"
            tabIndex={0}
            className={`sound-row ${selectedId === s.id ? 'selected' : ''}`}
            draggable={editing !== s.id}
            onDragStart={(e) => e.dataTransfer.setData('text/sound-id', s.id)}
            onClick={() => select(s.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') select(s.id);
              else if (e.key === 'Delete' || e.key === 'Backspace') confirmDeleteSound(s.id);
            }}
          >
            <span className="name">
              <input
                type="checkbox"
                checked={ticked.has(s.id)}
                title="tick to delete several at once (shift-click ticks a range)"
                onClick={(e) => { e.stopPropagation(); tick(s.id, e.shiftKey, list.map((x) => x.id)); }}
                onChange={() => undefined}
              />
              <span className={`origin ${s.origin}`}>{s.origin}</span>
              {editing === s.id ? (
                <input
                  className="field"
                  autoFocus
                  value={draft}
                  style={{ flex: 1, minWidth: 0 }}
                  onChange={(e) => setDraft(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={() => commitName(s.id)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') commitName(s.id);
                    else if (e.key === 'Escape') setEditing(null);
                  }}
                />
              ) : (
                <span style={{ flex: 1, wordBreak: 'break-all' }} title="double-click to rename" onDoubleClick={(e) => { e.stopPropagation(); setDraft(s.name); setEditing(s.id); }}>{s.name}</span>
              )}
              <button
                className="btn small row-delete"
                title="rename this sound"
                onClick={(e) => {
                  e.stopPropagation();
                  setDraft(s.name);
                  setEditing(s.id);
                }}
              >
                ✎
              </button>
              <button
                className="btn small row-delete"
                title="export this sound as a .wav"
                onClick={(e) => {
                  e.stopPropagation();
                  exportSound(s.id, bits).then((n) => setNote(`exported ${n}`)).catch((er) => setNote(er instanceof Error ? er.message : 'export failed'));
                }}
              >
                ⤓
              </button>
              <button
                className="btn small row-delete"
                title="delete this sound"
                onClick={(e) => {
                  e.stopPropagation();
                  confirmDeleteSound(s.id);
                }}
              >
                ×
              </button>
            </span>
            <Waveform height={22} peaks={peaks[s.id]} bright={selectedId === s.id} />
            <span className="meta">
              <span className={s.tags.length ? '' : 'untagged'}>{s.tags.length ? s.tags.join(', ') : 'untagged'}</span>
              <span>{secs(s.duration)}</span>
            </span>
          </div>
        ))}
      </div>
      <div className="library-filter">
        <span className="label">Export</span>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <select className="select" value={bits} aria-label="export bit depth" onChange={(e) => setBits(Number(e.target.value) as Bits)}>
            <option value={16}>16-bit</option>
            <option value={24}>24-bit</option>
            <option value={32}>32-bit float</option>
          </select>
          <Button small disabled={!selectedId} onClick={() => selectedId && exportSound(selectedId, bits).then((n) => setNote(`exported ${n}`)).catch((er) => setNote(er instanceof Error ? er.message : 'export failed'))} title="the selected sound as a .wav">Selected .wav</Button>
          <Button small disabled={list.length === 0} onClick={() => exportSounds(list.map((x) => x.id), bits, `unpoint_${libraryTab.toLowerCase()}`).then((n) => setNote(`${n} sounds zipped`)).catch((er) => setNote(er instanceof Error ? er.message : 'export failed'))} title={`every sound listed in ${libraryTab} (respecting the tag filter) in one zip`}>All {libraryTab} → zip</Button>
        </div>
        {note && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{note}</span>}
      </div>
      <div className="library-foot">
        {footer ?? (
          <>
            <LoadAudioButton />
            <Button onClick={() => setStage('collect')}>Record mic</Button>
          </>
        )}
      </div>
    </aside>
  );
}
