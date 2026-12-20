import { forwardRef, useState } from 'react';
import { MODULES } from '../../dsp/modules';
import type { PaletteTab } from '../../dsp/types';
import { Panel, Tab } from '../../components/ui';
import { useApp } from '../../state/store';

const TABS: { id: PaletteTab; label: string; phase?: string }[] = [
  { id: 'generate', label: 'Generate', phase: 'phase 5' },
  { id: 'tradition', label: 'Tradition' },
  { id: 'time', label: 'Time', phase: 'phase 4' },
  { id: 'pitch', label: 'Pitch', phase: 'phase 4' },
  { id: 'spectral', label: 'Spectral', phase: 'phase 4' },
  { id: 'filter', label: 'Filter', phase: 'phase 4' },
  { id: 'space', label: 'Space', phase: 'phase 4' },
  { id: 'distort', label: 'Distort', phase: 'phase 4' },
  { id: 'dynamics', label: 'Dynamics', phase: 'phase 4' },
  { id: 'mod', label: 'Mod', phase: 'phase 4' },
  { id: 'modules', label: 'Modules' },
];

export const Palette = forwardRef<HTMLDivElement>(function Palette(_props, ref) {
  const [tab, setTab] = useState<PaletteTab>('tradition');
  const addModule = useApp((s) => s.addModule);
  const items = MODULES.filter((m) => m.tab === tab);
  const setView = useApp((s) => s.setView);
  const info = TABS.find((t) => t.id === tab)!;

  return (
    <div ref={ref}>
      <Panel title="Palette">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {TABS.map((t) => (
            <Tab key={t.id} active={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </Tab>
          ))}
        </div>
        {tab === 'generate' && (
          <button
            className="btn primary"
            style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 4, textTransform: 'none', letterSpacing: 0 }}
            onClick={() => setView('particle')}
            title="Grain cloud, granulator, pulsar and trainlet. Every parameter runs start to end, random, or a drawn curve."
          >
            <span style={{ textTransform: 'uppercase', letterSpacing: '0.1em' }}>Particle engine →</span>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>grain cloud, granulator, pulsar, trainlet with drawn envelopes; opens its own view</span>
          </button>
        )}
        {tab === 'generate' && (
          <button
            className="btn primary"
            style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 4, textTransform: 'none', letterSpacing: 0 }}
            onClick={() => setView('texture')}
            title="Streams of textons and filaments with state, propagation, spectrum and space. Opens its own view."
          >
            <span style={{ textTransform: 'uppercase', letterSpacing: '0.1em' }}>Texture engine →</span>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>streams of tiny sounds between order and chaos; opens its own view</span>
          </button>
        )}
        {items.length === 0 && tab !== 'generate' ? (
          <div className="placeholder">{info.label.toLowerCase()} effects arrive in {info.phase}</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
            {items.map((m) => (
              <button
                key={m.id}
                className="btn"
                style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 4, textTransform: 'none', letterSpacing: 0 }}
                onClick={() => addModule(m.id)}
                title={m.about}
              >
                <span style={{ textTransform: 'uppercase', letterSpacing: '0.1em' }}>{m.name}</span>
                <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{m.blurb}</span>
              </button>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
});
