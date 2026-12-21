import { useState } from 'react';
import { Button, Panel } from '../components/ui';
import type { Stage } from '../lib/types';
import { useApp } from '../state/store';

const STEPS: { stage: Stage; title: string; text: string }[] = [
  { stage: 'collect', title: '1 · Collect', text: 'Record with a microphone or import files. Everything goes into the library as RAW sounds. Nothing here is ever overwritten.' },
  { stage: 'classify', title: '2 · Listen & Classify', text: 'Listen closely and describe what you hear with your own words (tags), mark attack / continuation / ending, set loop points. Your vocabulary is yours to edit.' },
  { stage: 'transform', title: '3 · Transform', text: 'Put a sound on the deck, add processors to a chain, and hear a rendered preview. Commit to the library when you like it: the result is a new sound object and the original stays. Instruments (particle and texture engines) make new sound.' },
  { stage: 'compose', title: '4 · Compose', text: 'Build: join an attack, a continuation and an ending, and move the sound through space with markers. Sketch: try objects together (layer, chain, interact, wander) and rate what works.' },
  { stage: 'export', title: '5 · Export', text: 'Package sounds as WAV with names, tags, notes, loop cues and a family tree, ready for your DAW.' },
];

export function TourOverlay({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const setStage = useApp((s) => s.setStage);
  const step = STEPS[i];
  return (
    <div role="dialog" aria-label="Guided tour" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'grid', placeItems: 'center', zIndex: 10 }} onClick={onClose}>
      <div style={{ width: 520, background: 'var(--bg)' }} onClick={(e) => e.stopPropagation()}>
        <Panel title={`Tour · ${i + 1} of ${STEPS.length}`} accent aside={<Button small onClick={onClose}>Close</Button>}>
          <div style={{ color: 'var(--accent)' }}>{step.title}</div>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.7 }}>{step.text}</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button disabled={i === 0} onClick={() => setI(i - 1)}>← Back</Button>
            <Button onClick={() => setStage(step.stage)}>Show me this screen</Button>
            {i < STEPS.length - 1 ? <Button primary onClick={() => setI(i + 1)}>Next →</Button> : <Button primary onClick={onClose}>Done</Button>}
          </div>
        </Panel>
      </div>
    </div>
  );
}
