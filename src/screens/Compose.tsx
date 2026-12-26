import { useState } from 'react';
import { Button } from '../components/ui';
import { Auto } from './compose/Auto';
import { Build } from './compose/Build';
import { Sketch } from './compose/Sketch';
import { Voice } from './compose/Voice';
import { Phrases } from './compose/Phrases';

/** Phase 6: Build. Phase 7: Sketch. */
export function Compose() {
  const [mode, setMode] = useState<'build' | 'sketch' | 'auto' | 'voice' | 'phrases'>('phrases');
  const modeSwitch = (
    <div style={{ display: 'flex', gap: 6 }}>
      <Button active={mode === 'phrases'} onClick={() => setMode('phrases')}>Phrases (A → C → E)</Button>
      <Button active={mode === 'build'} onClick={() => setMode('build')}>Build</Button>
      <Button active={mode === 'sketch'} onClick={() => setMode('sketch')}>Sketch</Button>
      <Button active={mode === 'auto'} onClick={() => setMode('auto')}>Auto (drop a folder)</Button>
      <Button active={mode === 'voice'} onClick={() => setMode('voice')}>Voice (mouth → matter)</Button>
    </div>
  );
  if (mode === 'phrases') return <Phrases modeSwitch={modeSwitch} />;
  if (mode === 'build') return <Build modeSwitch={modeSwitch} />;
  if (mode === 'auto') return <Auto modeSwitch={modeSwitch} />;
  if (mode === 'voice') return <Voice modeSwitch={modeSwitch} />;
  return <Sketch modeSwitch={modeSwitch} />;
}

