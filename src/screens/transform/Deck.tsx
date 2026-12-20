import { useEffect, useRef, useState } from 'react';
import { SECONDS_PER_REV, deck } from '../../audio/deck';
import { engine } from '../../audio/engine';
import { listenPitchWheel } from '../../audio/midi';
import { Waveform } from '../../components/Waveform';
import { Button, Slider } from '../../components/ui';

const SIZE = 300;

/** The platter: radial waveform that turns with the sound, a progress arc, and a hand to grab it. */
function Disk({ peaks, duration }: { peaks?: Float32Array; duration: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ angle: number; t: number } | null>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = SIZE * dpr;
    canvas.height = SIZE * dpr;
    const g = canvas.getContext('2d')!;
    g.scale(dpr, dpr);
    const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#00ff9c';
    let raf = 0;

    const draw = () => {
      const c = SIZE / 2;
      const col = accent();
      const pos = deck.position();
      const rot = (pos / SECONDS_PER_REV) * Math.PI * 2;
      g.clearRect(0, 0, SIZE, SIZE);

      g.strokeStyle = '#1f3d31';
      g.lineWidth = 1;
      g.beginPath();
      g.arc(c, c, c - 4, 0, Math.PI * 2);
      g.stroke();

      // radial waveform, fixed to the platter
      if (peaks && peaks.length >= 2) {
        const n = peaks.length / 2;
        const lines = 240;
        g.strokeStyle = '#00905a';
        g.beginPath();
        for (let i = 0; i < lines; i++) {
          const b = Math.min(n - 1, Math.floor((i / lines) * n));
          const amp = Math.max(Math.abs(peaks[b * 2]), Math.abs(peaks[b * 2 + 1]));
          const a = (i / lines) * Math.PI * 2 - Math.PI / 2 + rot;
          const r0 = 48;
          const r1 = r0 + 4 + amp * 90;
          g.moveTo(c + Math.cos(a) * r0, c + Math.sin(a) * r0);
          g.lineTo(c + Math.cos(a) * r1, c + Math.sin(a) * r1);
        }
        g.stroke();
      }

      g.strokeStyle = col;
      g.beginPath();
      g.arc(c, c, 42, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = col;
      g.beginPath();
      g.arc(c, c, 3, 0, Math.PI * 2);
      g.fill();

      // progress arc and fixed top marker
      if (duration > 0) {
        g.lineWidth = 3;
        g.beginPath();
        g.arc(c, c, c - 4, -Math.PI / 2, -Math.PI / 2 + (pos / duration) * Math.PI * 2);
        g.stroke();
        g.lineWidth = 1;
      }
      g.beginPath();
      g.moveTo(c, 0);
      g.lineTo(c, 14);
      g.stroke();

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [peaks, duration]);

  const angleOf = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
  };

  const down = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { angle: angleOf(e), t: performance.now() };
    deck.hold(0); // grabbing the platter stops it under your hand
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const a = angleOf(e);
    const now = performance.now();
    let da = a - d.angle;
    if (da > Math.PI) da -= Math.PI * 2;
    if (da < -Math.PI) da += Math.PI * 2;
    const dt = Math.max(0.004, (now - d.t) / 1000);
    const speed = ((da / (Math.PI * 2)) * SECONDS_PER_REV) / dt;
    deck.hold(Math.max(-16, Math.min(16, speed)));
    drag.current = { angle: a, t: now };
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    deck.release();
  };

  return (
    <canvas
      ref={ref}
      style={{ width: SIZE, height: SIZE, touchAction: 'none', cursor: 'grab', flex: 'none' }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
  );
}

export function Deck({
  peaks,
  duration,
  recording,
  onToggleRec,
  recSeconds,
  loopRegion,
}: {
  peaks?: Float32Array;
  duration: number;
  recording: boolean;
  onToggleRec: () => void;
  recSeconds: number;
  loopRegion?: { start: number; end: number } | null;
}) {
  const [vel, setVel] = useState(0);
  const [pos, setPos] = useState(0);
  const [inertia, setInertia] = useState(60);
  const [motor, setMotor] = useState(1);
  const [input, setInput] = useState<'mouse' | 'wheel'>('mouse');
  const [midiNote, setMidiNote] = useState('');

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setVel(deck.speed());
      setPos(deck.position());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => deck.setInertia(inertia / 100), [inertia]);
  useEffect(() => deck.setMotor(motor), [motor]);

  // the pitch wheel can take the platter, as an alternative to the mouse
  useEffect(() => {
    if (input !== 'wheel') return;
    let stop: (() => void) | null = null;
    let alive = true;
    setMidiNote('');
    void listenPitchWheel((b) => {
      if (Math.abs(b) < 0.03) deck.release();
      else deck.hold(b * 4, true);
    }).then((s) => {
      if (!alive) return s?.();
      stop = s;
      if (!s) setMidiNote('MIDI not available or refused');
      else setMidiNote('move the pitch wheel: ±4×');
    });
    return () => {
      alive = false;
      stop?.();
      deck.release();
    };
  }, [input]);

  const dir = Math.abs(vel) < 0.01 ? 'STOPPED' : vel > 0 ? 'FORWARD' : 'REVERSE';
  const sp = `${vel < -0.005 ? '−' : ''}${Math.abs(vel).toFixed(2)}×`;

  return (
    <div className="panel">
      <div className="panel-head">
        <span className="label accent">Scrub deck</span>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {recording && <span className="label" style={{ color: 'var(--danger)' }}>● {recSeconds.toFixed(1)} s</span>}
          <Button small active={recording} onClick={onToggleRec}>
            {recording ? '■ Stop · save to library' : '● Rec gesture → library'}
          </Button>
        </span>
      </div>
      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
          <Disk peaks={peaks} duration={duration} />
          <span className="label">disk · {dir === 'REVERSE' ? '◀' : '▶'} {sp}</span>
        </div>
        <div style={{ flex: 1, minWidth: 320, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ position: 'relative' }}>
            <Waveform peaks={peaks} height={170} bright />
            {duration > 0 && loopRegion && (
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${(loopRegion.start / duration) * 100}%`,
                  width: `${((loopRegion.end - loopRegion.start) / duration) * 100}%`,
                  background: 'rgba(0,255,156,0.08)',
                  borderLeft: '1px solid var(--accent)',
                  borderRight: '1px solid var(--accent)',
                  pointerEvents: 'none',
                }}
              />
            )}
            {duration > 0 && (
              <>
                <div
                  style={{ position: 'absolute', top: 0, bottom: 0, left: `${(pos / duration) * 100}%`, width: 1, background: '#fff', pointerEvents: 'none' }}
                />
                <div
                  style={{ position: 'absolute', inset: 0, cursor: 'pointer' }}
                  onPointerDown={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    engine.seek(((e.clientX - r.left) / r.width) * duration);
                  }}
                />
              </>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
            <div className="panel" style={{ padding: 10 }}>
              <span className="label">Speed</span>
              <span className="accent" style={{ color: 'var(--accent)', fontSize: 18 }}>{sp}</span>
            </div>
            <div className="panel" style={{ padding: 10 }}>
              <span className="label">Direction</span>
              <span style={{ color: 'var(--accent)', fontSize: 18 }}>{dir}</span>
            </div>
            <div className="panel" style={{ padding: 10 }}>
              <Slider label="Inertia" value={inertia} onChange={setInertia} format={(v) => `${v}%`} />
            </div>
            <div className="panel" style={{ padding: 10 }}>
              <span className="label">Input</span>
              <button
                className="btn small"
                style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}
                onClick={() => setInput(input === 'mouse' ? 'wheel' : 'mouse')}
              >
                {input === 'mouse' ? 'MOUSE' : 'MIDI WHEEL'}
              </button>
            </div>
          </div>
          <Slider
            label="Motor speed (while playing)"
            value={motor}
            min={-2}
            max={2}
            step={0.01}
            onChange={setMotor}
            format={(v) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}×`}
          />
          <span className="label">
            press play, then grab the disk and turn it · release and it spins back to the motor speed
            {midiNote ? ` · ${midiNote}` : ''}
          </span>
        </div>
      </div>
    </div>
  );
}
