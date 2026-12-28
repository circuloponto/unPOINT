/**
 * Voice: a take made with the mouth sets the timings, the flow and the loudness contour of a piece. The take is cut
 * into gestures; every sound of a folder of matter is measured the same way (duration, loudness contour, how abrupt its
 * start is, brightness, noisiness), and each gesture is matched to the sounds that behave most like it. The piece is
 * then made by placing the matched sounds at the gestures' times, with each sound's amplitude reshaped to follow the
 * mouth's contour.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Button, Panel, Slider } from '../../components/ui';
import { addRendered, ingestBlob } from '../../lib/ingest';
import { HOP, describe, distance, findGestures, mono, rmsEnv, statsOf } from '../../lib/voice';
import type { Desc } from '../../lib/voice';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';
import { filesOf, measure, trimSilence, unzip } from './Auto';

const AUDIO = /\.(wav|aif|aiff|aifc|mp3|flac|ogg|m4a|aac|opus)$/i;
interface Item { name: string; buf: AudioBuffer; rms: number; peak: number; env: Float32Array; d: Desc }
interface Cand { i: number; d: number }

const TYPES = ['impulse', 'iteration', 'swell', 'sustained', 'granular', 'texture', 'ending'];

export function Voice({ modeSwitch }: { modeSwitch: React.ReactNode }) {
  const sounds = useApp((s) => s.sounds);
  const selectedId = useApp((s) => s.selectedId);
  const [take, setTake] = useState<{ buf: AudioBuffer; name: string; blob?: Blob } | null>(null);
  const [pool, setPool] = useState<Item[]>([]);
  const [sens, setSens] = useState(0.5);
  const [minMs, setMinMs] = useState(60);
  const [rel, setRel] = useState(true);
  const [variety, setVariety] = useState(0.5);
  const [amount, setAmount] = useState(1);
  const [flat, setFlat] = useState(0.6);
  const [dyn, setDyn] = useState(0.8);
  const [loopOn, setLoopOn] = useState(true);
  const [spread, setSpread] = useState(30);
  const [typeName, setTypeName] = useState(TYPES[0]);
  const [choice, setChoice] = useState<number[]>([]);
  const [result, setResult] = useState<AudioBuffer | null>(null);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [playing, setPlaying] = useState<'take' | 'result' | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const src = useRef<AudioBufferSourceNode | null>(null);
  const cv = useRef<HTMLCanvasElement>(null);

  // ---- the take: envelope, gestures, and a description of each gesture
  const analysis = useMemo(() => {
    if (!take) return null;
    const x = mono(Array.from({ length: take.buf.numberOfChannels }, (_, c) => take.buf.getChannelData(c)));
    const env = rmsEnv(x, take.buf.sampleRate);
    const gestures = findGestures(env, sens, minMs);
    const sr = take.buf.sampleRate;
    const descs = gestures.map((g) => describe(x, sr, g.t0 * sr, g.t1 * sr));
    return { env, gestures, descs, peak: env.reduce((m, v) => Math.max(m, v), 0) };
  }, [take, sens, minMs]);

  // ---- the matches: for every gesture, the sounds of the folder ranked by how alike they are
  const matches = useMemo<Cand[][]>(() => {
    if (!analysis || !pool.length) return [];
    const gd = analysis.descs.filter((d): d is Desc => !!d);
    const relOn = rel && gd.length >= 4 && pool.length >= 4;
    const sg = relOn ? statsOf(gd) : null;
    const sf = relOn ? statsOf(pool.map((p) => p.d)) : null;
    return analysis.descs.map((g) => (g ? pool.map((p, i) => ({ i, d: distance(g, p.d, sg, sf) })).sort((a, b) => a.d - b.d).slice(0, 6) : []));
  }, [analysis, pool, rel]);

  // the first choice for each gesture, spreading the use of the folder: a sound already used costs a little more
  useEffect(() => {
    const used = new Map<number, number>();
    const ch = matches.map((c) => {
      let best = 0;
      let bd = Infinity;
      c.forEach((m, k) => { const v = m.d + variety * 0.12 * (used.get(m.i) ?? 0); if (v < bd) { bd = v; best = k; } });
      if (c[best]) used.set(c[best].i, (used.get(c[best].i) ?? 0) + 1);
      return best;
    });
    setChoice(ch);
    setResult(null);
  }, [matches, variety]);

  // ---- loading
  const loadTake = async (blob: Blob, name: string, keep = false) => {
    try { setTake({ buf: await decodeBlob(blob), name, blob: keep ? blob : undefined }); setResult(null); setMsg({ text: `mouth take: ${name}` }); }
    catch { setMsg({ text: 'could not read that recording', error: true }); }
  };
  const toggleRec = async () => {
    if (recording) { rec.current?.stop(); return; }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const chunks: Blob[] = [];
      const mr = new MediaRecorder(s);
      mr.ondataavailable = (e) => chunks.push(e.data);
      mr.onstop = () => {
        s.getTracks().forEach((t) => t.stop());
        setRecording(false);
        void loadTake(new Blob(chunks, { type: mr.mimeType }), 'mouth take', true);
      };
      mr.start();
      rec.current = mr;
      setRecording(true);
    } catch { setMsg({ text: 'the microphone is not available', error: true }); }
  };
  const loadMatter = async (dropped: File[]) => {
    let files: File[] = [];
    try { files = (await Promise.all(dropped.map((f) => (/\.zip$/i.test(f.name) ? unzip(f) : Promise.resolve([f]))))).flat(); }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : 'could not open the zip', error: true }); return; }
    const list = files.filter((f) => AUDIO.test(f.name) || f.type.startsWith('audio/')).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) { setMsg({ text: 'no audio files found', error: true }); return; }
    const out: Item[] = [];
    for (let i = 0; i < list.length; i++) {
      setLoading(`measuring ${i + 1} / ${list.length}`);
      try { const it = await toItem(list[i].name.replace(/\.[^.]+$/, ''), await decodeBlob(list[i])); if (it) out.push(it); } catch { /* skipped */ }
      if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
    }
    setLoading(null);
    setPool((p) => [...p, ...out]);
    setMsg({ text: `added ${out.length} sounds of matter` });
  };
  const toItem = async (name: string, raw: AudioBuffer): Promise<Item | null> => {
    const buf = trimSilence(raw, -60);
    const x = mono(Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)));
    const d = describe(x, buf.sampleRate, 0, x.length);
    if (!d) return null;
    return { name, buf, ...measure(buf), env: rmsEnv(x, buf.sampleRate), d };
  };
  const fromLibrary = async (ids: string[]) => {
    const out: Item[] = [];
    for (let i = 0; i < ids.length; i++) {
      setLoading(`measuring ${i + 1} / ${ids.length}`);
      const b = await getBuffer(ids[i]);
      const s = sounds.find((q) => q.id === ids[i]);
      if (b && s) { const it = await toItem(s.name, b); if (it) out.push(it); }
      if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
    }
    setLoading(null);
    setPool((p) => [...p, ...out]);
    setMsg({ text: `added ${out.length} library sounds of matter` });
  };

  // ---- the piece
  const render = async () => {
    if (!analysis || !analysis.gestures.length || !pool.length) { setMsg({ text: 'a mouth take with gestures and a folder of matter are needed', error: true }); return; }
    setBusy('rendering…');
    try {
      const ctx = await engine.ensure();
      const sr = ctx.sampleRate;
      const { env, gestures, peak } = analysis;
      const total = Math.max(...gestures.map((g) => g.t1)) + 0.4;
      const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(total * sr)), sr);
      gestures.forEach((g, gi) => {
        const cand = matches[gi]?.[choice[gi] ?? 0];
        const f = cand ? pool[cand.i] : null;
        if (!f) return;
        const n = Math.max(3, g.i1 - g.i0 + 1);
        const loop = loopOn && f.buf.duration < (n - 1) * HOP;
        // loudness of the sound's own contour over the stretch that is played, to be flattened before the mouth's contour is applied
        let fmax = 1e-6;
        for (let k = 0; k < n; k++) fmax = Math.max(fmax, f.env[loop ? k % f.env.length : Math.min(k, f.env.length - 1)]);
        const curve = new Float32Array(n);
        for (let k = 0; k < n; k++) {
          const m = (env[Math.min(env.length - 1, g.i0 + k)] ?? 0) / Math.max(1e-6, g.peak);
          const fn = f.env[loop ? k % f.env.length : Math.min(k, f.env.length - 1)] / fmax;
          const own = Math.max(0.12, Math.pow(fn, flat));
          curve[k] = Math.min(6, 1 - amount + amount * (m / own));
        }
        // a little smoothing, and a clean start and end
        const sm = Float32Array.from(curve);
        for (let k = 1; k < n - 1; k++) sm[k] = (curve[k - 1] + 2 * curve[k] + curve[k + 1]) / 4;
        sm[0] *= 0.3;
        sm[n - 1] = 0;
        const level = Math.pow(g.peak / Math.max(1e-6, peak), dyn);
        const fix = Math.min(Math.pow(10, -18 / 20) / Math.max(1e-6, f.rms), 0.9 / Math.max(1e-6, f.peak));
        const s = oc.createBufferSource();
        s.buffer = f.buf;
        s.loop = loop;
        const shape = oc.createGain();
        shape.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
        shape.gain.setValueAtTime(0, g.t0);
        shape.gain.setValueCurveAtTime(sm, g.t0, (n - 1) * HOP);
        const lv = oc.createGain();
        lv.gain.value = fix * level;
        const pan = oc.createStereoPanner();
        pan.pan.value = (Math.random() * 2 - 1) * (spread / 100);
        s.connect(shape).connect(lv).connect(pan).connect(oc.destination);
        s.start(g.t0, 0, (n - 1) * HOP + HOP);
      });
      const out = await oc.startRendering();
      let pk = 0;
      for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i])); }
      const k = pk > 0 ? 0.89 / pk : 1;
      for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; }
      setResult(out);
      setMsg({ text: `${gestures.length} gestures matched to ${new Set(gestures.map((_, gi) => matches[gi]?.[choice[gi] ?? 0]?.i)).size} different sounds · ${out.duration.toFixed(1)} s` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'rendering failed', error: true });
    }
    setBusy(null);
  };

  const stop = () => { try { src.current?.stop(); } catch { /* not started */ } src.current = null; setPlaying(null); };
  const play = async (what: 'take' | 'result') => {
    const b = what === 'take' ? take?.buf : result;
    if (!b) return;
    stop();
    const ctx = await engine.ensure();
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.connect(engine.input ?? ctx.destination);
    s.onended = () => { if (src.current === s) { src.current = null; setPlaying(null); } };
    s.start();
    src.current = s;
    setPlaying(what);
  };
  useEffect(() => {
    const kd = (e: KeyboardEvent) => { if (e.key === 'Escape') stop(); };
    window.addEventListener('keydown', kd);
    return () => { window.removeEventListener('keydown', kd); stop(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const saveResult = async () => {
    if (!result) return;
    const s = await addRendered({ channels: [result.getChannelData(0), result.getChannelData(1)], sampleRate: result.sampleRate, name: 'voice_piece', parents: [], kind: 'OBJ', recipe: [{ module: 'Voice match', params: { gestures: analysis?.gestures.length ?? 0, follow: amount, flatten: flat, matter: pool.length } }] });
    useApp.getState().setLibraryTab('OBJ');
    setMsg({ text: `saved ${s.name} to the library (OBJ)` });
  };
  const saveTake = async () => {
    if (!take?.blob) return;
    const s = await ingestBlob(take.blob, `mouth_${typeName}`, 'REC');
    useApp.getState().updateSound(s.id, { tags: ['mouth', `type:${typeName}`] });
    setMsg({ text: `saved the mouth take to the library, tagged mouth and type:${typeName}` });
  };

  // ---- the picture: the mouth's contour, its gestures, and the contour of the result
  useEffect(() => {
    const c = cv.current;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const W = c.width;
    const H = c.height;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    if (!analysis) return;
    const T = Math.max(analysis.env.length * HOP, result?.duration ?? 0, 0.1);
    const X = (t: number) => (t / T) * W;
    g.fillStyle = 'rgba(0,255,156,0.12)';
    for (const ge of analysis.gestures) g.fillRect(X(ge.t0), 0, Math.max(1, X(ge.t1) - X(ge.t0)), H);
    const line = (env: Float32Array, pk: number, col: string) => {
      g.strokeStyle = col;
      g.beginPath();
      env.forEach((v, k) => { const x = X(k * HOP); const y = H - 4 - (v / Math.max(1e-6, pk)) * (H - 10); if (k) g.lineTo(x, y); else g.moveTo(x, y); });
      g.stroke();
    };
    line(analysis.env, analysis.peak, '#00ff9c');
    if (result) { const r = rmsEnv(mono([result.getChannelData(0), result.getChannelData(1)]), result.sampleRate); line(r, r.reduce((m, v) => Math.max(m, v), 0), '#e8e8e8'); }
  }, [analysis, result]);

  const mouthLib = sounds.filter((s) => s.tags.includes('mouth'));
  const ng = analysis?.gestures.length ?? 0;

  const main = (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {modeSwitch}
        <Button primary disabled={!!busy || !ng || !pool.length} onClick={() => void render()}>{busy ?? '⚄ Make the piece'}</Button>
        <Button disabled={!result} active={playing === 'result'} onClick={() => (playing === 'result' ? stop() : void play('result'))}>{playing === 'result' ? '■ Stop' : '▶ Play the piece'}</Button>
        <Button disabled={!result} onClick={() => void saveResult()}>Save piece to library</Button>
      </div>
      {loading && <div style={{ fontSize: 13 }}>{loading}</div>}
      {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}

      <Panel title={`1 · The mouth take · ${ng} gestures`} aside={take ? <span className="label">{take.buf.duration.toFixed(1)} s</span> : undefined}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Button active={recording} onClick={() => void toggleRec()}>{recording ? '■ Stop recording' : '● Record with the microphone'}</Button>
          <label style={{ display: 'inline-block' }}>
            <input type="file" accept="audio/*,.aif,.aiff,.aifc" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void loadTake(f, f.name, true); e.target.value = ''; }} />
            <span className="btn small" style={{ border: '1px solid var(--line-strong)', padding: '5px 10px', cursor: 'pointer', display: 'inline-block' }}>or open a file</span>
          </label>
          <Button small disabled={!selectedId} onClick={async () => { const b = selectedId ? await getBuffer(selectedId) : null; if (b) { setTake({ buf: b, name: 'library take' }); setResult(null); } }}>the selected library sound</Button>
          <Button small disabled={!take} active={playing === 'take'} onClick={() => (playing === 'take' ? stop() : void play('take'))}>{playing === 'take' ? '■ stop' : '▶ hear the take'}</Button>
        </div>
        {mouthLib.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="label">library of mouth takes</span>
            {mouthLib.map((s) => <Button key={s.id} small onClick={async () => { const b = await getBuffer(s.id); if (b) { setTake({ buf: b, name: s.name }); setResult(null); } }}>{s.name}</Button>)}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="label">type</span>
          <select value={typeName} onChange={(e) => setTypeName(e.target.value)} style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '4px 8px' }}>
            {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <Button small disabled={!take?.blob} onClick={() => void saveTake()}>save the take to the library (tag: mouth)</Button>
        </div>
        <canvas ref={cv} width={1000} height={120} style={{ width: '100%', height: 120, border: '1px solid var(--line-strong)' }} />
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>green: the mouth's loudness contour, the shaded bands are the gestures found. White (after making the piece): the contour of the result, which should follow the green.</span>
        <Slider label="Sensitivity: lower = only the loud gestures" value={sens} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={setSens} />
        <Slider label="Shortest gesture" value={minMs} min={20} max={500} step={10} format={(v) => `${v} ms`} onChange={setMinMs} />
      </Panel>

      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void filesOf(e.dataTransfer).then(loadMatter); }}
        style={{ border: `2px dashed ${over ? 'var(--accent)' : 'var(--line-strong)'}`, padding: 22, textAlign: 'center', background: over ? '#0a1a12' : '#0a0a0a' }}
      >
        <div style={{ fontSize: 15, marginBottom: 8 }}>2 · Drop the folder of matter here, or a .zip</div>
        <div className="label" style={{ textTransform: 'none', letterSpacing: 0, marginBottom: 10 }}>{pool.length ? `${pool.length} sounds measured` : 'every sound is measured as it is added'}</div>
        <label style={{ display: 'inline-block' }}>
          <input
            type="file"
            multiple
            // @ts-expect-error non-standard attribute that lets the browser pick a whole folder
            webkitdirectory=""
            style={{ display: 'none' }}
            onChange={(e) => { void loadMatter([...(e.target.files ?? [])]); e.target.value = ''; }}
          />
          <span className="btn" style={{ border: '1px solid var(--line-strong)', padding: '6px 12px', cursor: 'pointer', display: 'inline-block' }}>choose a folder</span>
        </label>
        <label style={{ display: 'inline-block', marginLeft: 8 }}>
          <input type="file" multiple accept="audio/*,.aif,.aiff,.aifc,.zip" style={{ display: 'none' }} onChange={(e) => { void loadMatter([...(e.target.files ?? [])]); e.target.value = ''; }} />
          <span className="btn" style={{ border: '1px solid var(--line-strong)', padding: '6px 12px', cursor: 'pointer', display: 'inline-block' }}>or add files</span>
        </label>
        <div style={{ marginTop: 8, display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
          <Button small onClick={() => void fromLibrary(sounds.filter((s) => s.kind === 'OBJ').map((s) => s.id))}>+ all sound objects in the library</Button>
          <Button small onClick={() => setPool([])}>clear</Button>
        </div>
      </div>

      <Panel title="3 · Matching and shaping">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button small active={rel} onClick={() => setRel(!rel)} title="compares brightness and noisiness within each set: the brightest gestures go to the brightest sounds, which suits a mouth that cannot reach every register">{rel ? 'brightness and noisiness: relative (recommended)' : 'brightness and noisiness: absolute'}</Button>
          <Button small active={loopOn} onClick={() => setLoopOn(!loopOn)} title="a sound shorter than its gesture is repeated to fill it">{loopOn ? 'repeat short sounds to fill a gesture' : 'short sounds play once'}</Button>
        </div>
        <Slider label="Variety: avoid using the same sound again" value={variety} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={setVariety} />
        <Slider label="Follow the mouth's contour" value={amount} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={setAmount} />
        <Slider label="Flatten the sound's own contour first" value={flat} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={setFlat} />
        <Slider label="Keep the mouth's dynamics between gestures" value={dyn} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={setDyn} />
        <Slider label="Random stereo position" value={spread} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setSpread} />
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
          Follow = how far each sound's loudness is reshaped by the mouth's contour. Flatten = how much of the sound's own envelope is removed first, so the mouth's contour is what you hear and not the two multiplied. At 0% a sound keeps its own shape.
        </span>
      </Panel>

      <Panel title={`Matches · ${ng} gestures`} aside={<span className="label">pick another candidate, then make the piece again</span>}>
        <div style={{ maxHeight: 260, overflow: 'auto', fontSize: 12, lineHeight: 1.9 }}>
          {analysis?.gestures.map((g, gi) => (
            <div key={gi} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <span style={{ width: 28, color: 'var(--fg-dim)' }}>{gi + 1}</span>
              <span style={{ width: 130 }}>{g.t0.toFixed(2)} → {g.t1.toFixed(2)} s</span>
              <select value={choice[gi] ?? 0} disabled={!matches[gi]?.length} onChange={(e) => { const v = Number(e.target.value); setChoice((c) => c.map((x, k) => (k === gi ? v : x))); setResult(null); }} style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '2px 6px', maxWidth: 420 }}>
                {(matches[gi] ?? []).map((m, k) => <option key={k} value={k}>{pool[m.i]?.name} · distance {m.d.toFixed(2)}</option>)}
                {!matches[gi]?.length && <option>add matter first</option>}
              </select>
            </div>
          )) ?? <span className="label">record or open a mouth take</span>}
        </div>
      </Panel>
    </>
  );
  return <ScreenFrame title="Compose" subtitle="a mouth take sets the timing and the contour · matter follows" main={main} />;
}
