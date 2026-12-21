import type { ReactNode } from 'react';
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
