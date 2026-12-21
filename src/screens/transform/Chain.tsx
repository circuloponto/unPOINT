import { useState } from 'react';
import { moduleById } from '../../dsp/modules';
import { Button, Panel } from '../../components/ui';
import { rollRandomChain } from './MutatePanel';
import { useApp } from '../../state/store';

const card: React.CSSProperties = {
  border: '1px solid var(--line-strong)',
  padding: 12,
  minWidth: 170,
  minHeight: 120,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  position: 'relative',
  background: 'transparent',
  textAlign: 'left',
  flex: 'none',
};

export function Chain({ sourceName, sourceInfo, onAdd }: { sourceName: string; sourceInfo: string; onAdd: () => void }) {
  const { chain, selectedModule, selectModule, moveModule, removeModule } = useApp();
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);

  return (
    <Panel
      title={`Chain · ${chain.length} processor${chain.length === 1 ? '' : 's'} · drag to reorder`}
      aside={
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className="label">processed in order, offline, when the preview is rendered</span>
          <Button onClick={() => rollRandomChain()}>Random chain</Button>
          <Button disabled={!useApp.getState().mutateUndo} onClick={() => useApp.getState().discardMutation()}>Undo</Button>
        </span>
      }
    >
      <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 4, alignItems: 'stretch' }}>
        <div style={card}>
          <span className="label">Source</span>
          <span style={{ wordBreak: 'break-all' }}>{sourceName}</span>
          <span className="label">{sourceInfo}</span>
        </div>
        {chain.map((m, i) => {
          const def = moduleById(m.moduleId);
          if (!def) return null;
          const sel = selectedModule === m.uid;
          return (
            <div key={m.uid} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="label">→</span>
              <div
                draggable
                onDragStart={() => setDragFrom(i)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(i);
                }}
                onDragEnd={() => {
                  setDragFrom(null);
                  setOver(null);
                }}
                onDrop={() => {
                  if (dragFrom !== null) moveModule(dragFrom, i);
                  setDragFrom(null);
                  setOver(null);
                }}
                onClick={() => selectModule(m.uid)}
                style={{
                  ...card,
                  cursor: 'grab',
                  opacity: m.enabled ? 1 : 0.4,
                  borderColor: sel ? 'var(--accent)' : over === i && dragFrom !== null ? 'var(--fg-dim)' : 'var(--line-strong)',
                  background: sel ? 'var(--accent-dim)' : 'transparent',
                }}
              >
                <span className="label">Processor {i + 1} of {chain.length}{m.enabled ? '' : ' · bypassed'}</span>
                <span style={{ color: sel ? 'var(--accent)' : 'var(--fg)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  {def.name}
                </span>
                {(m.gain ?? 0) !== 0 && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>out {m.gain! > 0 ? '+' : ''}{m.gain} dB</span>}
                {def.summary(m.params).map((l, k) => (
                  <span key={k} className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{l}</span>
                ))}
                <button
                  title="remove"
                  className="btn small"
                  style={{ position: 'absolute', top: 4, right: 4, padding: '0 6px' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeModule(m.uid);
                  }}
                >
                  ×
                </button>
              </div>
            </div>
          );
        })}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="label">→</span>
          <button className="btn dashed" style={{ ...card, alignItems: 'center', justifyContent: 'center' }} onClick={onAdd}>
            + Module
          </button>
        </div>
      </div>
    </Panel>
  );
}
