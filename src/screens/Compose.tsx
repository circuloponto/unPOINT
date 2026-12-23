import { useState } from 'react';
import { Button } from '../components/ui';
import { Auto } from './compose/Auto';
import { Build } from './compose/Build';
import { Sketch } from './compose/Sketch';
import { Voice } from './compose/Voice';

/** Phase 6: Build. Phase 7: Sketch. */
export function Compose() {
  const [mode, setMode] = useState<'build' | 'sketch' | 'auto' | 'voice'>('build');
  const modeSwitch = (
    <div style={{ display: 'flex', gap: 6 }}>
      <Button active={mode === 'build'} onClick={() => setMode('build')}>Build</Button>
      <Button active={mode === 'sketch'} onClick={() => setMode('sketch')}>Sketch</Button>
      <Button active={mode === 'auto'} onClick={() => setMode('auto')}>Auto (drop a folder)</Button>
      <Button active={mode === 'voice'} onClick={() => setMode('voice')}>Voice (mouth → matter)</Button>
    </div>
  );
  if (mode === 'build') return <Build modeSwitch={modeSwitch} />;
  if (mode === 'auto') return <Auto modeSwitch={modeSwitch} />;
  if (mode === 'voice') return <Voice modeSwitch={modeSwitch} />;
  return <Sketch modeSwitch={modeSwitch} />;
}

