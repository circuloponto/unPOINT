import { useEffect, useState } from 'react';
import { engine } from '../audio/engine';
import { Button } from '../components/ui';
import { timecode } from '../lib/format';
import { useApp } from '../state/store';

export function Transport({ status }: { status?: string }) {
  const [playing, setPlaying] = useState(false);
  const [looping, setLooping] = useState(false);
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState(0);
  const [db, setDb] = useState(-Infinity);
  const [info, setInfo] = useState('');

  // light polling loop for the clock and the output meter
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const tick = (now = performance.now()) => {
      if (useApp.getState().lowCpu && now - last < 120) {
        raf = requestAnimationFrame(tick);
        return;
      }
      last = now;
      setPlaying(engine.isPlaying());
      setLooping(engine.isLooping());
      setPos(engine.position());
      setDur(engine.duration());
      setDb(engine.peakDb());
      setInfo(engine.info());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const togglePlay = async () => {
    if (engine.isPlaying()) engine.pause();
    else await engine.play();
  };

  const hot = db > -3;
  const fill = Number.isFinite(db) ? Math.max(0, Math.min(1, (db + 60) / 60)) : 0;

  return (
    <footer className="transport">
      <Button primary active={playing} onClick={togglePlay} disabled={dur === 0}>
        {playing ? '❚❚ Pause' : '▶ Play'}
      </Button>
      <Button active={looping} onClick={() => engine.setLoop(!engine.isLooping())}>
        Loop
      </Button>
      <span className="time">
        {timecode(pos)} / {timecode(dur)}
      </span>
      {info && <span className="label accent">{info}</span>}
      <div className="meter" title="output peak">
        <span className="label">Out</span>
        <div className="meter-bar">
          <div className={`meter-fill ${hot ? 'hot' : ''}`} style={{ width: `${fill * 100}%` }} />
        </div>
        {hot && <span className="label" style={{ color: 'var(--warn)' }}>loud</span>}
      </div>
      <div className="status label">
        <span>{status ?? 'OUT: STEREO'}</span>
        <span className="accent">● MIDI</span>
      </div>
    </footer>
  );
}
