/**
 * A mouth take as Clatter's score: every gesture of the take triggers a sound at its own time, as loud as the gesture
 * was, as long as the gesture lasted, with its amplitude reshaped by the mouth's contour; a brighter gesture can
 * lift the pitch and a darker one lower it. Which sound plays, where it pans and everything else stay Clatter's own.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { Button, Panel, Slider } from '../../components/ui';
import { describe, findGestures, mono, rmsEnv, statsOf } from '../../lib/voice';
import type { Desc } from '../../lib/voice';
import { useApp } from '../../state/store';

/** what Clatter needs to play one gesture */
export interface Score {
  /** 0 = loudest gesture, towards 1 = quieter (the same scale as the hand-trigger field) */
  y: number;
  /** seconds */
  dur: number;
  /** brightness of the gesture against the take's others, about -1.5 (dark) to 1.5 (bright) */
  z: number;
  /** the mouth's loudness contour over the gesture, 10 ms steps, 0..1 */
  env: Float32Array;
  follow: number;
  flat: number;
  steer: boolean;
}

export function MouthScore({ fire, stopRef }: { fire: (sc: Score) => void; stopRef: React.MutableRefObject<(() => void) | null> }) {
  const sounds = useApp((s) => s.sounds);
  const selectedId = useApp((s) => s.selectedId);
  const [take, setTake] = useState<{ buf: AudioBuffer; name: string } | null>(null);
  const [sens, setSens] = useState(0.5);
  const [minMs, setMinMs] = useState(60);
  const [follow, setFollow] = useState(80);
  const [flat, setFlat] = useState(50);
  const [dyn, setDyn] = useState(80);
  const [steer, setSteer] = useState(true);
  const [loop, setLoop] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const timers = useRef<number[]>([]);
  const rec = useRef<MediaRecorder | null>(null);
  const loopRef = useRef(loop);
  loopRef.current = loop;

  const analysis = useMemo(() => {
    if (!take) return null;
    const sr = take.buf.sampleRate;
    const x = mono(Array.from({ length: take.buf.numberOfChannels }, (_, c) => take.buf.getChannelData(c)));
    const env = rmsEnv(x, sr);
    const gestures = findGestures(env, sens, minMs);
    const descs = gestures.map((g) => describe(x, sr, g.t0 * sr, g.t1 * sr));
    const ok = descs.filter((d): d is Desc => !!d);
    const st = ok.length >= 3 ? statsOf(ok) : null;
    const z = descs.map((d) => (d && st ? Math.max(-1.5, Math.min(1.5, (d.cent - st.mc) / st.sc)) : 0));
    return { env, gestures, z, peak: env.reduce((m, v) => Math.max(m, v), 0) };
  }, [take, sens, minMs]);

  const scoreOf = (gi: number): Score | null => {
    if (!analysis) return null;
    const g = analysis.gestures[gi];
    const env = Float32Array.from(analysis.env.subarray(g.i0, g.i1 + 1), (v) => v / Math.max(1e-6, g.peak));
    return { y: 1 - Math.pow(g.peak / Math.max(1e-6, analysis.peak), dyn / 100), dur: g.t1 - g.t0, z: analysis.z[gi], env, follow: follow / 100, flat: flat / 100, steer };
  };

  const stop = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    setPlaying(false);
  };
  stopRef.current = stop;
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const start = () => {
    if (!analysis?.gestures.length) { setMsg('record or open a mouth take with gestures first'); return; }
    stop();
    setPlaying(true);
    const round = () => {
      const gs = analysis.gestures;
      gs.forEach((g, gi) => timers.current.push(window.setTimeout(() => { const sc = scoreOf(gi); if (sc) fire(sc); }, g.t0 * 1000)));
      timers.current.push(window.setTimeout(() => { if (loopRef.current) { timers.current = []; round(); } else setPlaying(false); }, gs[gs.length - 1].t1 * 1000 + 300));
    };
    round();
  };

  const load = async (b: Blob | AudioBuffer, name: string) => {
    try { setTake({ buf: b instanceof AudioBuffer ? b : await decodeBlob(b), name }); setMsg(null); } catch { setMsg('could not read that recording'); }
  };
  const toggleRec = async () => {
    if (recording) { rec.current?.stop(); return; }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const chunks: Blob[] = [];
      const mr = new MediaRecorder(s);
      mr.ondataavailable = (e) => chunks.push(e.data);
      mr.onstop = () => { s.getTracks().forEach((t) => t.stop()); setRecording(false); void load(new Blob(chunks, { type: mr.mimeType }), 'mouth take'); };
      mr.start();
      rec.current = mr;
      setRecording(true);
    } catch { setMsg('the microphone is not available'); }
  };

  const mouthLib = sounds.filter((s) => s.tags.includes('mouth'));
  const n = analysis?.gestures.length ?? 0;
  return (
    <Panel fold foldKey="clatter" defaultShut title={`Mouth score · ${n} gestures`} aside={take ? <span className="label">{take.name} · {take.buf.duration.toFixed(1)} s</span> : undefined}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button active={recording} onClick={() => void toggleRec()}>{recording ? '■ Stop recording' : '● Record a mouth take'}</Button>
        <label style={{ display: 'inline-block' }}>
          <input type="file" accept="audio/*,.aif,.aiff,.aifc" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f, f.name); e.target.value = ''; }} />
          <span className="btn small" style={{ border: '1px solid var(--line-strong)', padding: '5px 10px', cursor: 'pointer', display: 'inline-block' }}>or open a file</span>
        </label>
        <Button small disabled={!selectedId} onClick={async () => { const b = selectedId ? await getBuffer(selectedId) : null; if (b) void load(b, 'library take'); }}>the selected library sound</Button>
        {mouthLib.map((s) => <Button key={s.id} small onClick={async () => { const b = await getBuffer(s.id); if (b) void load(b, s.name); }}>{s.name}</Button>)}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button primary disabled={!n} active={playing} onClick={() => (playing ? stop() : start())}>{playing ? '■ Stop the score' : '▶ Play the score'}</Button>
        <Button small active={loop} onClick={() => setLoop(!loop)}>{loop ? 'repeat the score' : 'play once'}</Button>
        <Button small active={steer} onClick={() => setSteer(!steer)} title="a brighter gesture raises the pitch, a darker one lowers it, within the pitch range of the random pitch above">{steer ? 'brightness steers the pitch' : 'pitch stays random'}</Button>
      </div>
      {msg && <div style={{ color: 'var(--danger)', fontSize: 13 }}>{msg}</div>}
      <Slider label="Sensitivity: lower = only the loud gestures" value={sens} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={setSens} />
      <Slider label="Shortest gesture" value={minMs} min={20} max={500} step={10} format={(v) => `${v} ms`} onChange={setMinMs} />
      <Slider label="Follow the mouth's contour" value={follow} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setFollow} />
      <Slider label="Flatten the sound's own contour first" value={flat} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setFlat} />
      <Slider label="Keep the mouth's dynamics between gestures" value={dyn} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setDyn} />
      <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
        Each gesture triggers one Clatter sound at its time. The sound's portion is as long as the gesture, and its loudness follows the mouth. Which sound, its pan, reverb, effects, fade and the band-pass are all Clatter's own settings, so the score drives the timing and the shape and Clatter supplies the matter. Recording a performance while the score plays captures it for the DAW export.
      </span>
    </Panel>
  );
}
