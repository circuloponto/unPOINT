import { useState, type ReactNode } from 'react';
import { exportSound, exportSounds, type Bits } from '../lib/exportSounds';
import { LoadAudioButton } from '../components/LoadAudioButton';
import { Tab, Button } from '../components/ui';
import { Waveform } from '../components/Waveform';
import { secs } from '../lib/format';
import { confirmDeleteSound } from '../lib/ingest';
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
            draggable
            onDragStart={(e) => e.dataTransfer.setData('text/sound-id', s.id)}
            onClick={() => select(s.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') select(s.id);
              else if (e.key === 'Delete' || e.key === 'Backspace') confirmDeleteSound(s.id);
            }}
          >
            <span className="name">
              <span className={`origin ${s.origin}`}>{s.origin}</span>
              <span style={{ flex: 1, wordBreak: 'break-all' }}>{s.name}</span>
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
