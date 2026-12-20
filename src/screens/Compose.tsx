import { useState } from 'react';
import { Button } from '../components/ui';
import { Build } from './compose/Build';
import { Sketch } from './compose/Sketch';

/** Phase 6: Build. Phase 7: Sketch. */
export function Compose() {
  const [mode, setMode] = useState<'build' | 'sketch'>('build');
  const modeSwitch = (
    <div style={{ display: 'flex', gap: 6 }}>
      <Button active={mode === 'build'} onClick={() => setMode('build')}>Build</Button>
      <Button active={mode === 'sketch'} onClick={() => setMode('sketch')}>Sketch</Button>
    </div>
  );
  if (mode === 'build') return <Build modeSwitch={modeSwitch} />;
  return <Sketch modeSwitch={modeSwitch} />;
}

