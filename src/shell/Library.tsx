import { useEffect, useRef, useState, type ReactNode } from 'react';
import { exportSound, exportSounds, type Bits } from '../lib/exportSounds';
import { LoadAudioButton } from '../components/LoadAudioButton';
import { Tab, Button } from '../components/ui';
import { Waveform } from '../components/Waveform';
import { secs } from '../lib/format';
import { confirmDeleteSound, confirmDeleteSounds } from '../lib/ingest';
import type { LibraryKind } from '../lib/types';
import { useApp } from '../state/store';
import { CATEGORIES, isVocal, matchesVocal } from '../lib/vocal';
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
  // mouse selection: click, ctrl/cmd-click toggles, shift-click a range, or press on a row and sweep over others
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const sweeping = useRef(false);
  const setSelection = useApp((st) => st.setSelection);
  useEffect(() => { setSelection([...ticked]); }, [ticked, setSelection]);
  useEffect(() => {
    const up = () => { sweeping.current = false; };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);
  // vocal gestures: a filter by IPA / name / articulation / role, and by category
  const [vocalOn, setVocalOn] = useState(false);
  const [vq, setVq] = useState('');
  const [vcat, setVcat] = useState('');
  const nVocal = sounds.filter(isVocal).length;
  const list = sounds.filter((s) => s.kind === libraryTab && (!q || s.tags.some((t) => t.includes(q))) && (!vocalOn || (isVocal(s) && (!vcat || s.vocal?.category === vcat) && matchesVocal(s, vq))));
  const ids = list.map((x) => x.id);
  const range = (a: string, b: string) => {
    const x = ids.indexOf(a), y = ids.indexOf(b);
    if (x < 0 || y < 0) return new Set([b]);
    return new Set(ids.slice(Math.min(x, y), Math.max(x, y) + 1));
  };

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
      {nVocal > 0 && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '4px 8px', flexWrap: 'wrap' }}>
          <Button small active={vocalOn} onClick={() => setVocalOn((v) => !v)} title="show only vocal gestures">vocal gestures {nVocal}</Button>
          {vocalOn && (
            <>
              <input className="field" style={{ flex: 1, minWidth: 80 }} value={vq} placeholder="ǀ  click  uvular  question…" spellCheck={false} onChange={(e) => setVq(e.target.value)} />
              <select className="select" value={vcat} onChange={(e) => setVcat(e.target.value)} aria-label="vocal category">
                <option value="">all categories</option>
                {[...new Set([...CATEGORIES, ...sounds.filter(isVocal).map((x) => x.vocal?.category ?? '')])].filter(Boolean).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </>
          )}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '4px 8px', flexWrap: 'wrap' }}>
        <Button small onClick={() => setTicked(new Set(list.map((x) => x.id)))} disabled={!list.length} title="select every sound listed here">select all</Button>
        <Button small onClick={() => setTicked(new Set())} disabled={!ticked.size}>clear</Button>
        <Button small disabled={!ticked.size} onClick={() => { if (confirmDeleteSounds([...ticked])) setTicked(new Set()); }} title="deletes the selected sounds, asking once (Delete key does the same)">delete selected ({ticked.size})</Button>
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
            className={`sound-row ${selectedId === s.id || ticked.has(s.id) ? 'selected' : ''}`}
            draggable={editing !== s.id && ticked.has(s.id)}
            onDragStart={(e) => e.dataTransfer.setData('text/sound-id', s.id)}
            onMouseDown={(e) => {
              if (e.button !== 0 || editing === s.id || e.shiftKey || e.metaKey || e.ctrlKey || ticked.has(s.id)) return;
              anchor.current = s.id;
              sweeping.current = true;
              setTicked(new Set([s.id]));
            }}
            onMouseEnter={() => { if (sweeping.current && anchor.current) setTicked(range(anchor.current, s.id)); }}
            onClick={(e) => {
              if (e.shiftKey && anchor.current) setTicked(range(anchor.current, s.id));
              else if (e.metaKey || e.ctrlKey) { setTicked((t) => { const n = new Set(t); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n; }); anchor.current = s.id; }
              else { setTicked(new Set([s.id])); anchor.current = s.id; }
              select(s.id);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') select(s.id);
              else if (e.key === 'Delete' || e.key === 'Backspace') {
                if (ticked.size > 1 && ticked.has(s.id)) { if (confirmDeleteSounds([...ticked])) setTicked(new Set()); }
                else confirmDeleteSound(s.id);
              }
            }}
          >
            <span className="name">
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
                <span style={{ flex: 1, wordBreak: 'break-all' }} title="double-click to rename" onDoubleClick={(e) => { e.stopPropagation(); setDraft(s.name); setEditing(s.id); }}>{s.vocal?.ipaSymbol ? <b style={{ color: 'var(--accent)', marginRight: 6 }}>{s.vocal.ipaSymbol}</b> : null}{s.name}</span>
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
