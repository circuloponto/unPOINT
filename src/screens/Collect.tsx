import { useEffect, useRef, useState } from 'react';
import { Recorder, listInputs, unlockInputLabels, type InputDevice } from '../audio/recorder';
import { VocalInspector, VocalRecordPanel } from '../components/VocalPanels';
import { LoadAudioButton } from '../components/LoadAudioButton';
import { Button, Panel, Select } from '../components/ui';
import { confirmDeleteSound, importFiles, ingestBlob, nextRecordingName, type ImportResult } from '../lib/ingest';
import { secs, timecode } from '../lib/format';
import { useApp } from '../state/store';
import { ScreenFrame } from './ScreenFrame';

function UploadPanel() {
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  const run = async (files: File[]) => {
    setBusy(true);
    setResult(await importFiles(files));
    setBusy(false);
  };

  return (
    <Panel title="Upload">
      <div
        className="placeholder"
        style={over ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : undefined}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void run(Array.from(e.dataTransfer.files));
        }}
      >
        {busy ? 'decoding…' : 'drop audio files here · wav aiff flac mp3 ogg m4a'}
      </div>
      <LoadAudioButton onBusy={setBusy} onResult={setResult} label="Choose files" />
      {result && (
        <div style={{ fontSize: 13 }}>
          {result.ok.length > 0 && <div style={{ color: 'var(--accent)' }}>added {result.ok.join(', ')}</div>}
          {result.failed.map((f) => (
            <div key={f.name} style={{ color: 'var(--danger)' }}>
              {f.name}: {f.reason}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function RecordPanel() {
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState('');
  const rec = useRef<Recorder | null>(null);

  const refresh = async () => {
    try {
      setDevices(await listInputs());
    } catch {
      /* no devices api */
    }
  };

  useEffect(() => {
    void refresh();
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
  }, []);

  // live meter and clock while recording
  useEffect(() => {
    if (!recording) return;
    let raf = 0;
    const tick = () => {
      setElapsed(rec.current?.seconds() ?? 0);
      setLevel(rec.current?.level() ?? 0);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [recording]);

  // leaving the screen mid-take must release the mic
  useEffect(
    () => () => {
      void rec.current?.stop();
    },
    [],
  );

  const unlock = async () => {
    try {
      await unlockInputLabels();
      await refresh();
    } catch {
      setError('microphone permission was denied');
    }
  };

  const start = async () => {
    setError('');
    try {
      const r = new Recorder();
      await r.start(deviceId || undefined);
      rec.current = r;
      setRecording(true);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'could not start recording');
    }
  };

  const stop = async () => {
    const r = rec.current;
    rec.current = null;
    setRecording(false);
    setLevel(0);
    const take = r ? await r.stop() : null;
    if (!take) {
      setError('nothing was captured');
      return;
    }
    const s = await ingestBlob(take.blob, nextRecordingName(), 'REC');
    const app = useApp.getState();
    app.setLibraryTab('RAW');
    app.select(s.id);
  };

  const clipping = level > 0.99;
  const hasLabels = devices.some((d) => !d.label.startsWith('input '));

  return (
    <Panel title="Record">
      <div style={{ display: 'flex', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <Select
            value={deviceId}
            onChange={setDeviceId}
            options={[{ value: '', label: 'default input' }, ...devices.map((d) => ({ value: d.id, label: d.label }))]}
          />
        </div>
        {!hasLabels && <Button onClick={unlock}>Show device names</Button>}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
        {recording ? (
          <Button primary active onClick={stop}>■ Stop</Button>
        ) : (
          <Button onClick={start}>● Record mic</Button>
        )}
        <span className="time">{timecode(elapsed)}</span>
        <div className="meter-bar" style={{ width: 200, height: 4, background: 'var(--line-strong)', position: 'relative' }}>
          <div
            style={{
              position: 'absolute',
              inset: '0 auto 0 0',
              width: `${Math.min(1, level) * 100}%`,
              background: clipping ? 'var(--danger)' : 'var(--accent)',
            }}
          />
        </div>
        {clipping && <span className="label" style={{ color: 'var(--danger)' }}>clip</span>}
      </div>
      <span className="label">raw PCM · no echo cancel, noise suppression or auto gain</span>
      {error && <div style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</div>}
    </Panel>
  );
}

function SelectedPanel() {
  const sound = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const updateSound = useApp((s) => s.updateSound);
  const [name, setName] = useState('');

  useEffect(() => setName(sound?.name ?? ''), [sound?.id, sound?.name]);

  if (!sound) {
    return (
      <Panel title="Selected sound">
        <span className="label">pick a sound in the library to rename, audition or delete it</span>
      </Panel>
    );
  }

  const commit = () => {
    const n = name.trim().replace(/\s+/g, '_');
    const clash = useApp.getState().sounds.some((x) => x.id !== sound.id && x.name === n);
    if (!n || clash) setName(sound.name);
    else if (n !== sound.name) updateSound(sound.id, { name: n });
  };

  return (
    <Panel title="Selected sound" accent>
      <input
        className="field"
        value={name}
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <span className="label">
        {sound.origin} · {secs(sound.duration)} · {(sound.sampleRate / 1000).toFixed(1)} kHz · press play to audition
      </span>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button onClick={() => confirmDeleteSound(sound.id)}>
          Delete
        </Button>
      </div>
    </Panel>
  );
}

export function Collect() {
  return (
    <ScreenFrame
      title="Collect"
      subtitle="upload or record sounds into the library"
      main={
        <>
          <UploadPanel />
          <RecordPanel />
          <SelectedPanel />
          <VocalInspector />
          <VocalRecordPanel />
        </>
      }
    />
  );
}
