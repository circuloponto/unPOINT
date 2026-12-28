/**
 * Object Study, phase 2: investigate one sound object. A reference passage (a segment of a corpus work, a library
 * sound or a file) and, optionally, an isolated target are inspected on a waveform and a spectrogram, measured, and
 * saved as an Object Profile. What the composer hears, what was measured and what it might mean in a composition are
 * kept in separate parts of the profile. Nothing here identifies a physical source.
 */
import { fxIn } from '../../audio/fxChannel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Button, Panel, Select } from '../../components/ui';
import { Spectrogram } from '../../components/Spectrogram';
import { store as db } from '../../lib/db';
import { uid } from '../../lib/format';
import { ingestBlob } from '../../lib/ingest';
import { FEATURES_VERSION, FEATURE_SETTINGS, measureObject } from '../../lib/objectFeatures';
import { DEFAULT_URL, health, separate, verify, type Check, type Health, type SepRequest, type SepResult } from '../../lib/separation';
import { encodeWav } from '../../lib/wav';
import { useCorpus, type ObjectProfile } from '../../state/corpus';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

interface Clip { ch: Float32Array[]; sr: number; label: string; workId?: string; segId?: string; start?: number; end?: number; rights: string; from: 'segment' | 'library' | 'file' }

const DESCRIPTORS: [string, string, string[]][] = [
  ['material', 'material impression', ['metallic', 'wooden', 'glass-like', 'organic', 'synthetic', 'mechanical', 'unknown']],
  ['gesture', 'gesture', ['impact', 'scrape', 'rub', 'strike', 'friction', 'pulse', 'burst', 'swell', 'flutter', 'crackle', 'sustain']],
  ['spectral', 'spectral character', ['bright', 'dark', 'noisy', 'tonal', 'harmonic', 'inharmonic', 'mixed']],
  ['temporal', 'temporal character', ['impulsive', 'sustained', 'irregular', 'periodic', 'granular', 'evolving']],
  ['distance', 'perceived distance', ['close', 'medium', 'distant', 'diffuse', 'uncertain']],
  ['recognition', 'recognition', ['recognisable', 'ambiguous', 'abstract']],
];
const IDENTITY = ['attack', 'decay', 'brightness', 'noisiness', 'pitch', 'modulation', 'onset pattern', 'duration', 'stereo width'];
const REUSABLE = new Set(['owned', 'licensed', 'permission']);
const MAX_ANALYSIS = 60;

const slice = (b: AudioBuffer, a: number, z: number): Float32Array[] => {
  const s = Math.max(0, Math.floor(a * b.sampleRate)), e = Math.min(b.length, Math.floor(z * b.sampleRate));
  return Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c).slice(s, e));
};

function Wave({ ch, color = '#00ff9c' }: { ch: Float32Array[] | null; color?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current, g = c?.getContext('2d');
    if (!c || !g) return;
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
    if (!ch || !ch[0]?.length) return;
    g.fillStyle = color;
    const n = ch[0].length, spp = n / c.width, mid = c.height / 2, stride = Math.max(1, Math.floor(spp / 30));
    for (let x = 0; x < c.width; x++) {
      let lo = 0, hi = 0;
      for (let i = Math.floor(x * spp); i < Math.min(n, Math.floor((x + 1) * spp)); i += stride) for (const d of ch) { const v = d[i]; if (v < lo) lo = v; else if (v > hi) hi = v; }
      g.fillRect(x, mid - hi * (mid - 2), 1, Math.max(1, (hi - lo) * (mid - 2)));
    }
  }, [ch, color]);
  return <canvas ref={ref} width={1000} height={70} style={{ width: '100%', height: 70, border: '1px solid var(--line-strong)', background: '#000' }} />;
}

export function StudyView() {
  const setView = useApp((s) => s.setView);
  const sounds = useApp((s) => s.sounds);
  const selectedId = useApp((s) => s.selectedId);
  const C = useCorpus();
  const [passage, setPassage] = useState<Clip | null>(null);
  const [target, setTarget] = useState<Clip | null>(null);
  const [workPick, setWorkPick] = useState('');
  const [segPick, setSegPick] = useState('');
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [logF, setLogF] = useState(true);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [instr, setInstr] = useState('');
  const [dims, setDims] = useState<Record<string, string>>({});
  const [tags, setTags] = useState('');
  const [certainty, setCertainty] = useState('');
  const [preserve, setPreserve] = useState<string[]>([]);
  const [mayTransform, setMayTransform] = useState<string[]>([]);
  const [contrasts, setContrasts] = useState('');
  const [recurrence, setRecurrence] = useState('');
  const [relations, setRelations] = useState('');
  const [notes, setNotes] = useState('');
  const [keepAudio, setKeepAudio] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  // separation
  const [sepUrl, setSepUrl] = useState(() => localStorage.getItem('unpoint.sepurl') ?? DEFAULT_URL);
  const [sepHealth, setSepHealth] = useState<Health | null>(null);
  const [sepPrompt, setSepPrompt] = useState('');
  const [useSpan, setUseSpan] = useState(false);
  const [spanA, setSpanA] = useState(0);
  const [spanB, setSpanB] = useState(1);
  const [predictSpans, setPredictSpans] = useState(false);
  const [candidates, setCandidates] = useState(1);
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<{ res: SepResult; checks: Check[]; prompt: string; settings: Record<string, number | string> } | null>(null);
  const [sepInfo, setSepInfo] = useState<{ backend: string; model: string; prompt: string; settings: Record<string, number | string> } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const player = useRef<AudioBufferSourceNode | null>(null);
  const [playingKey, setPlayingKey] = useState('');

  useEffect(() => { void C.load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { stopPlay(); abort.current?.abort(); }, []);
  useEffect(() => {
    if (!running) return;
    const t0 = Date.now();
    const id = window.setInterval(() => setElapsed((Date.now() - t0) / 1000), 250);
    return () => clearInterval(id);
  }, [running]);

  const checkServer = async () => { localStorage.setItem('unpoint.sepurl', sepUrl); setSepHealth(null); setSepHealth(await health(sepUrl)); };
  const runSeparation = async () => {
    if (!passage) { setMsg({ text: 'load a reference passage first', error: true }); return; }
    if (!sepPrompt.trim() && !useSpan) { setMsg({ text: 'write a short prompt for the separator, or choose a time span', error: true }); return; }
    const dur = passage.ch[0].length / passage.sr;
    const req: SepRequest = { ch: passage.ch, sr: passage.sr, prompt: sepPrompt.trim(), span: useSpan ? [Math.max(0, Math.min(spanA, spanB)), Math.min(dur, Math.max(spanA, spanB))] : undefined, predictSpans, candidates };
    localStorage.setItem('unpoint.sepurl', sepUrl);
    const ac = new AbortController();
    abort.current = ac;
    setRunning(true); setElapsed(0); setResult(null); setMsg(null);
    try {
      const res = await separate(sepUrl, req, ac.signal);
      setResult({ res, checks: verify(res, req), prompt: req.prompt, settings: { span: req.span ? `${req.span[0].toFixed(2)}–${req.span[1].toFixed(2)} s` : 'whole passage', predictSpans: predictSpans ? 'yes' : 'no', candidates } });
    } catch (e) {
      setMsg({ text: ac.signal.aborted ? 'cancelled: the server may still be working, but its answer will be ignored' : `separation failed: ${e instanceof Error ? e.message : 'unknown error'}`, error: !ac.signal.aborted });
    }
    setRunning(false);
  };
  const acceptResult = () => {
    if (!result || !passage) return;
    const { res } = result;
    setTarget({ ch: res.target, sr: res.sr, label: `${passage.label} · isolated: ${result.prompt || 'time span'}`, workId: passage.workId, segId: passage.segId, start: passage.start, end: passage.end, rights: passage.rights, from: passage.from });
    setSepInfo({ backend: res.backend, model: res.model ?? '', prompt: result.prompt, settings: result.settings });
    setResult(null);
    setMsg({ text: 'accepted as the target: it is an estimate, check it in the inspector' });
  };

  function stopPlay() {
    try { player.current?.stop(); } catch { /* already stopped */ }
    player.current = null;
    setPlayingKey('');
  }
  const playClip = async (c: Clip | null, key: string) => {
    if (playingKey === key) { stopPlay(); return; }
    stopPlay();
    if (!c || !c.ch[0]?.length) return;
    const ctx = await engine.ensure();
    const b = ctx.createBuffer(c.ch.length, c.ch[0].length, c.sr);
    c.ch.forEach((d, i) => b.copyToChannel(d as Float32Array<ArrayBuffer>, i));
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.connect(fxIn('study', ctx));
    s.onended = () => { if (player.current === s) { player.current = null; setPlayingKey(''); } };
    s.start();
    player.current = s;
    setPlayingKey(key);
  };

  // ---- sources
  const work = C.works.find((w) => w.id === workPick);
  const segsOf = C.segments.filter((s) => s.workId === workPick);
  const loadSegment = async () => {
    const seg = C.segments.find((s) => s.id === segPick);
    if (!work || !seg) { setMsg({ text: 'choose a work and a segment first', error: true }); return; }
    const blob = await db.loadRef(work.id);
    if (!blob) { setMsg({ text: 'the audio of that work is missing', error: true }); return; }
    const b = await decodeBlob(blob);
    setPassage({ ch: slice(b, seg.startTime, seg.endTime), sr: b.sampleRate, label: `${work.title} · ${seg.label}`, workId: work.id, segId: seg.id, start: seg.startTime, end: seg.endTime, rights: work.licenceStatus, from: 'segment' });
    if (!desc) setDesc(Object.values(seg.humanAnnotations).filter(Boolean).join('. '));
    setMsg(null);
  };
  const loadLibrary = async (as: 'passage' | 'target') => {
    const s = sounds.find((x) => x.id === selectedId);
    if (!s) { setMsg({ text: 'select a sound in the library first', error: true }); return; }
    const b = await getBuffer(s.id);
    if (!b) return;
    const clip: Clip = { ch: slice(b, 0, b.duration), sr: b.sampleRate, label: s.name, rights: 'own library sound', from: 'library' };
    if (as === 'passage') setPassage(clip); else { setTarget(clip); setSepInfo(null); }
    setMsg(null);
  };
  const loadFile = async (f: File | undefined, as: 'passage' | 'target') => {
    if (!f) return;
    try {
      const b = await decodeBlob(f);
      const clip: Clip = { ch: slice(b, 0, b.duration), sr: b.sampleRate, label: f.name, rights: 'unknown', from: 'file' };
      if (as === 'passage') setPassage(clip); else { setTarget(clip); setSepInfo(null); }
      setMsg(null);
    } catch { setMsg({ text: `${f.name} could not be read`, error: true }); }
  };

  // ---- analysis
  const subject = target ?? passage;
  const measured = useMemo(() => {
    if (!subject) return null;
    const cut = Math.floor(MAX_ANALYSIS * subject.sr);
    return { values: measureObject(subject.ch.map((c) => (c.length > cut ? c.subarray(0, cut) : c)), subject.sr), trimmed: subject.ch[0].length > cut, of: target ? ('target' as const) : ('passage' as const) };
  }, [subject, target]);
  const passageMeasured = useMemo(() => (target && passage ? measureObject(passage.ch.map((c) => c.subarray(0, Math.floor(MAX_ANALYSIS * passage.sr))), passage.sr) : null), [target, passage]);
  const fmt = (v: number | null, unit: string) => (v === null ? '—' : `${Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toFixed(3)}${unit ? ' ' + unit : ''}`);

  // ---- profile
  const reset = () => { setEditId(null); setName(''); setDesc(''); setInstr(''); setDims({}); setTags(''); setCertainty(''); setPreserve([]); setMayTransform([]); setContrasts(''); setRecurrence(''); setRelations(''); setNotes(''); };
  const toggle = (set: React.Dispatch<React.SetStateAction<string[]>>, v: string) => set((a) => (a.includes(v) ? a.filter((x) => x !== v) : [...a, v]));
  const reusable = !!subject && (subject.from === 'library' || REUSABLE.has(subject.rights));

  const save = async () => {
    if (!name.trim()) { setMsg({ text: 'give the profile a name', error: true }); return; }
    const perceptual = { description: desc, instructions: instr, descriptors: dims, tags: tags.split(',').map((t) => t.trim()).filter(Boolean), certainty };
    const interpretation = { preserve, mayTransform, contrasts, recurrence, relations, notes };
    if (editId) {
      C.updateProfile(editId, { name: name.trim(), perceptual, interpretation, ...(measured && subject ? { measured: { version: FEATURES_VERSION, settings: { ...FEATURE_SETTINGS }, of: measured.of, values: measured.values } } : {}) });
      setMsg({ text: `updated ${name.trim()}` });
      return;
    }
    if (!subject || !measured) { setMsg({ text: 'load a passage or a target to analyse first', error: true }); return; }
    const id = uid();
    const audio: ObjectProfile['audio'] = {};
    if (keepAudio && reusable) {
      const blob = await encodeWav(subject.ch, subject.sr, [], { bits: 24 });
      audio[target ? 'target' : 'passage'] = `profile:${id}:${target ? 'target' : 'passage'}`;
      await db.saveRef(audio[target ? 'target' : 'passage']!, blob);
    }
    C.addProfile({
      id, name: name.trim(), createdAt: Date.now(),
      provenance: {
        referenceWorkId: passage?.workId, referenceSegmentId: passage?.segId, referenceStartTime: passage?.start, referenceEndTime: passage?.end,
        sourceRecordingReference: passage?.label ?? subject.label, separationBackend: sepInfo ? sepInfo.backend : target ? 'supplied by the composer' : 'none', separationModelVersion: sepInfo?.model || undefined, separationPrompt: sepInfo?.prompt || undefined, separationSettings: sepInfo?.settings, rightsStatus: subject.rights, notes: '',
      },
      audio, perceptual,
      measured: { version: FEATURES_VERSION, settings: { ...FEATURE_SETTINGS }, of: measured.of, values: measured.values },
      interpretation,
    });
    setEditId(id);
    setMsg({ text: `saved profile ${name.trim()}${keepAudio && !reusable ? ' (audio not kept: its rights are not established)' : ''}` });
  };

  const open = (p: ObjectProfile) => {
    setEditId(p.id); setName(p.name); setDesc(p.perceptual.description); setInstr(p.perceptual.instructions); setDims(p.perceptual.descriptors);
    setTags(p.perceptual.tags.join(', ')); setCertainty(p.perceptual.certainty); setPreserve(p.interpretation.preserve); setMayTransform(p.interpretation.mayTransform);
    setContrasts(p.interpretation.contrasts); setRecurrence(p.interpretation.recurrence); setRelations(p.interpretation.relations); setNotes(p.interpretation.notes);
  };
  const promote = async (p: ObjectProfile) => {
    const key = p.audio.target ?? p.audio.passage;
    const blob = key ? await db.loadRef(key) : null;
    if (!blob) { setMsg({ text: 'that profile kept no audio', error: true }); return; }
    if (!REUSABLE.has(p.provenance.rightsStatus) && p.provenance.rightsStatus !== 'own library sound') { setMsg({ text: 'its rights are not established, so it cannot join the playable library', error: true }); return; }
    if (!confirm(`Add "${p.name}" to the playable sound library? Do this only if you have the right to use this audio in a composition.`)) return;
    const s = await ingestBlob(blob, p.name, 'IMP');
    useApp.getState().updateSound(s.id, { tags: ['study-object'], notes: `from Object Profile ${p.name}; reference ${p.provenance.sourceRecordingReference}` });
    useApp.getState().setLibraryTab('RAW');
    setMsg({ text: `${s.name} added to the library` });
  };

  const row: React.CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' };
  const area: React.CSSProperties = { background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', font: 'inherit', fontSize: 13, padding: 6, width: '100%', minHeight: 54, resize: 'vertical' };
  const lbl = { textTransform: 'none', letterSpacing: 0 } as const;
  const fileBtn = (text: string, as: 'passage' | 'target') => (
    <label className="btn small" style={{ border: '1px solid var(--line-strong)', padding: '3px 8px', cursor: 'pointer' }}>{text}
      <input type="file" accept="audio/*,.aif,.aiff,.aifc" style={{ display: 'none' }} onChange={(e) => { void loadFile(e.target.files?.[0], as); e.target.value = ''; }} />
    </label>
  );

  return (
    <ScreenFrame
      title="Object Study"
      subtitle="study · one sound object: describe, inspect, measure, profile"
      main={
        <>
          <div style={row}>
            <Button onClick={() => { stopPlay(); setView('chain'); }}>← Chain</Button>
            <Button small onClick={() => setView('corpus')}>Corpus Observatory →</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}

          <Panel title="1 · Reference passage">
            <div style={row}>
              <Select value={workPick} options={[{ value: '', label: 'a corpus work…' }, ...C.works.map((w) => ({ value: w.id, label: w.title }))]} onChange={(v) => { setWorkPick(v); setSegPick(''); }} />
              <Select value={segPick} options={[{ value: '', label: 'a segment…' }, ...segsOf.map((s) => ({ value: s.id, label: `${s.label} (${s.startTime.toFixed(1)}–${s.endTime.toFixed(1)} s)` }))]} onChange={setSegPick} />
              <Button small disabled={!segPick} onClick={() => void loadSegment()}>use this segment</Button>
              <Button small onClick={() => void loadLibrary('passage')}>or the selected library sound</Button>
              {fileBtn('or a file', 'passage')}
            </div>
            {passage && <span className="label" style={lbl}>passage: {passage.label} · {(passage.ch[0].length / passage.sr).toFixed(2)} s · rights: {passage.rights}</span>}
          </Panel>

          <Panel title="2 · Describe the object, in your own words">
            <textarea style={area} value={desc} placeholder="A short, metallic, almost liquid sound. It starts with a sharp attack, then becomes unstable…" onChange={(e) => setDesc(e.target.value)} />
            <span className="label" style={lbl}>what separates it from the sounds around it (optional)</span>
            <textarea style={{ ...area, minHeight: 36 }} value={instr} onChange={(e) => setInstr(e.target.value)} />
            <span className="label" style={lbl}>optional labels: perceptual impressions, not claims about the source</span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {DESCRIPTORS.map(([k, l, opts]) => (
                <div key={k} style={row}>
                  <span className="label" style={{ width: 130, ...lbl }}>{l}</span>
                  {opts.map((o) => <Button key={o} small active={dims[k] === o} onClick={() => setDims((d) => ({ ...d, [k]: d[k] === o ? '' : o }))}>{o}</Button>)}
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="2b · Isolate with a separator (experimental)" aside={<span className="label">local · nothing is uploaded</span>}>
            <div style={row}>
              <input className="field" style={{ flex: 1, minWidth: 200 }} value={sepUrl} onChange={(e) => setSepUrl(e.target.value)} aria-label="separation server address" />
              <Button small onClick={() => void checkServer()}>check connection</Button>
              {sepHealth && <span style={{ fontSize: 12, color: sepHealth.ok && sepHealth.backend !== 'mock' ? 'var(--accent)' : 'var(--danger)' }}>{sepHealth.ok ? `${sepHealth.backend === 'mock' ? 'MOCK (no separation) · ' : ''}connected · ${sepHealth.backend}${sepHealth.model ? ' · ' + sepHealth.model : ''} · ${sepHealth.device}` : `no answer (${sepHealth.error}). See tools/separation/README.md`}</span>}
            </div>
            <input className="field" value={sepPrompt} placeholder="a short prompt for the separator, lowercase: metallic scrape" onChange={(e) => setSepPrompt(e.target.value)} />
            <span className="label" style={lbl}>The separator understands a short noun or verb phrase better than a sentence; your own description above is kept separately.</span>
            <div style={row}>
              <label style={{ fontSize: 13, display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={useSpan} onChange={(e) => setUseSpan(e.target.checked)} />the object is only in part of the passage:</label>
              <input className="field" type="number" step={0.05} min={0} style={{ width: 80 }} disabled={!useSpan} value={spanA} onChange={(e) => setSpanA(Number(e.target.value))} />
              <span className="label">to</span>
              <input className="field" type="number" step={0.05} min={0} style={{ width: 80 }} disabled={!useSpan} value={spanB} onChange={(e) => setSpanB(Number(e.target.value))} />
              <span className="label">s</span>
            </div>
            <div style={row}>
              <label style={{ fontSize: 13, display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={predictSpans} onChange={(e) => setPredictSpans(e.target.checked)} />let the model guess where it occurs (slower)</label>
              <span className="label">candidates</span>
              <Select value={String(candidates)} options={[1, 2, 4, 8].map((n) => ({ value: String(n), label: String(n) }))} onChange={(v) => setCandidates(Number(v))} />
              {running ? <Button onClick={() => abort.current?.abort()}>■ cancel ({elapsed.toFixed(0)} s)</Button> : <Button primary disabled={!passage} onClick={() => void runSeparation()}>isolate</Button>}
            </div>
            {result && passage && (
              <div style={{ border: '1px solid var(--accent)', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {result.res.backend === 'mock' && <div style={{ color: 'var(--danger)', fontSize: 15, fontWeight: 700 }}>MOCK SERVER: NOTHING WAS SEPARATED. This only tests the connection. Start the server without --mock to use SAM Audio.</div>}
                <span className="label" style={{ color: 'var(--accent)' }}>ESTIMATED: this is what the model returned, not a recovered original. Listen to all three before accepting.</span>
                <div style={row}>
                  <Button small active={playingKey === 'o'} onClick={() => void playClip(passage, 'o')}>▶ original</Button>
                  <Button small active={playingKey === 'rt'} onClick={() => void playClip({ ...passage, ch: result.res.target, sr: result.res.sr }, 'rt')}>▶ target</Button>
                  <Button small active={playingKey === 'rr'} onClick={() => void playClip({ ...passage, ch: result.res.residual, sr: result.res.sr }, 'rr')}>▶ residual</Button>
                </div>
                <span className="label" style={lbl}>original</span><Wave ch={passage.ch} color="#888" />
                <span className="label" style={lbl}>target</span><Wave ch={result.res.target} />
                <span className="label" style={lbl}>residual (everything else)</span><Wave ch={result.res.residual} color="#5ec8ff" />
                <span className="label" style={lbl}>spectrogram of the target</span>
                <Spectrogram ch={result.res.target} sr={result.res.sr} log={logF} height={150} />
                {result.checks.map((c) => <div key={c.label} style={{ fontSize: 12, color: c.warn ? 'var(--danger)' : 'var(--fg)' }}>{c.warn ? '⚠ ' : ''}{c.label}: {c.value}</div>)}
                <span className="label" style={lbl}>These checks describe what came back. None of them says the separation is right; that is for your ear.</span>
                <div style={row}>
                  <Button primary onClick={acceptResult}>accept as the target</Button>
                  <Button onClick={() => void runSeparation()}>retry</Button>
                  <Button onClick={() => document.querySelector<HTMLTextAreaElement>('textarea')?.focus()}>edit the description</Button>
                  <Button onClick={() => setResult(null)}>reject (the passage stays)</Button>
                </div>
              </div>
            )}
          </Panel>

          <Panel title="3 · The isolated target" aside={<span className="label">estimated, never assumed</span>}>
            <div style={row}>
              <Button small onClick={() => void loadLibrary('target')}>the selected library sound</Button>
              {fileBtn('a file', 'target')}
              {target && <Button small onClick={() => { setTarget(null); setSepInfo(null); }}>clear</Button>}
              <span className="label" style={lbl}>Bring an isolated version from any tool, or isolate one above.</span>
            </div>
            {target && <span className="label" style={lbl}>target: {target.label} · {(target.ch[0].length / target.sr).toFixed(2)} s</span>}
          </Panel>

          {(passage || target) && (
            <Panel title="4 · Inspect">
              <div style={row}>
                {passage && <Button small active={playingKey === 'p'} onClick={() => void playClip(passage, 'p')}>▶ passage</Button>}
                {target && <Button small active={playingKey === 't'} onClick={() => void playClip(target, 't')}>▶ target</Button>}
                <Button small active={logF} onClick={() => setLogF((v) => !v)}>{logF ? 'log frequency' : 'linear frequency'}</Button>
              </div>
              {passage && <><span className="label" style={lbl}>passage</span><Wave ch={passage.ch} color="#888" /></>}
              {target && <><span className="label" style={lbl}>target</span><Wave ch={target.ch} /></>}
              <span className="label" style={lbl}>spectrogram of the {target ? 'target' : 'passage'}{subject && subject.ch[0].length > MAX_ANALYSIS * subject.sr ? ' (whole passage, may be slow)' : ''}</span>
              <Spectrogram ch={subject?.ch ?? null} sr={subject?.sr ?? 44100} log={logF} />
            </Panel>
          )}

          {measured && (
            <Panel title="5 · Measurements" aside={<span className="label">{measured.of} · {FEATURES_VERSION}</span>}>
              <span className="label" style={lbl}>These are measurements of the {measured.of}, not interpretations{measured.trimmed ? `; only its first ${MAX_ANALYSIS} s were measured` : ''}. A dash means it could not be measured reliably.</span>
              <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                <tbody>
                  {measured.values.map((m) => (
                    <tr key={m.key} style={{ borderTop: '1px solid #1a1a1a' }}>
                      <td style={{ padding: '2px 6px' }}>{m.label}</td>
                      <td style={{ padding: '2px 6px', textAlign: 'right', color: m.value === null ? 'var(--fg-dim)' : 'var(--fg)' }}>{fmt(m.value, m.unit)}</td>
                      {passageMeasured && <td style={{ padding: '2px 6px', textAlign: 'right', color: 'var(--fg-dim)' }} title="the same measurement on the passage">{fmt(passageMeasured.find((q) => q.key === m.key)?.value ?? null, m.unit)}</td>}
                      <td style={{ padding: '2px 6px', color: 'var(--fg-dim)' }}>{m.note ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {passageMeasured && <span className="label" style={lbl}>right-hand column: the same measurement on the whole passage, for comparison</span>}
            </Panel>
          )}

          <Panel title="6 · Compositional interpretation" aside={<span className="label">yours</span>}>
            <span className="label" style={lbl}>which characteristics are what makes it this object (they matter to Clatter later)</span>
            <div style={row}>{IDENTITY.map((x) => <Button key={x} small active={preserve.includes(x)} onClick={() => toggle(setPreserve, x)}>{x}</Button>)}</div>
            <span className="label" style={lbl}>which may be transformed</span>
            <div style={row}>{IDENTITY.map((x) => <Button key={x} small active={mayTransform.includes(x)} onClick={() => toggle(setMayTransform, x)}>{x}</Button>)}</div>
            <span className="label" style={lbl}>useful contrasts</span><textarea style={{ ...area, minHeight: 36 }} value={contrasts} onChange={(e) => setContrasts(e.target.value)} />
            <span className="label" style={lbl}>possible recurrence behaviour</span><textarea style={{ ...area, minHeight: 36 }} value={recurrence} onChange={(e) => setRecurrence(e.target.value)} />
            <span className="label" style={lbl}>relationships to other objects</span><textarea style={{ ...area, minHeight: 36 }} value={relations} onChange={(e) => setRelations(e.target.value)} />
            <span className="label" style={lbl}>notes</span><textarea style={{ ...area, minHeight: 36 }} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Panel>

          <Panel title="7 · Save the Object Profile" accent>
            <div style={row}>
              <input className="field" style={{ flex: 1, minWidth: 160 }} placeholder="name" value={name} onChange={(e) => setName(e.target.value)} />
              <input className="field" style={{ flex: 1, minWidth: 160 }} placeholder="tags, separated by commas" value={tags} onChange={(e) => setTags(e.target.value)} />
              <Select value={certainty} options={[{ value: '', label: 'how sure are you?' }, { value: 'low', label: 'not sure' }, { value: 'medium', label: 'fairly sure' }, { value: 'high', label: 'sure' }]} onChange={setCertainty} />
            </div>
            <label style={{ ...row, fontSize: 13 }}>
              <input type="checkbox" checked={keepAudio && reusable} disabled={!reusable} onChange={(e) => setKeepAudio(e.target.checked)} />
              keep the {target ? 'target' : 'passage'} audio inside the profile{!reusable && subject ? ' (not allowed: rights for this reference are not established)' : ''}
            </label>
            <div style={row}>
              <Button primary onClick={() => void save()}>{editId ? 'update the profile' : 'save the profile'}</Button>
              {editId && <Button onClick={reset}>new profile</Button>}
              <span className="label" style={lbl}>A reference passage is never added to the sound library by saving a profile.</span>
            </div>
          </Panel>

          <Panel title="Saved profiles" aside={<span className="label">{C.profiles.length}</span>}>
            {C.profiles.length === 0 && <span className="label">none yet</span>}
            {C.profiles.map((p) => (
              <div key={p.id} style={{ ...row, justifyContent: 'space-between', border: `1px solid ${p.id === editId ? 'var(--accent)' : 'var(--line-strong)'}`, padding: '4px 6px', fontSize: 13 }}>
                <span>{p.name} <span className="label">· from {p.provenance.sourceRecordingReference} · rights: {p.provenance.rightsStatus}</span></span>
                <span style={row}>
                  <Button small onClick={() => open(p)}>open</Button>
                  {(p.audio.target || p.audio.passage) && <Button small onClick={() => void promote(p)} title="adds the kept audio to the playable library, if its rights allow">→ library</Button>}
                  <Button small onClick={() => { if (confirm(`Delete profile ${p.name}?`)) { C.removeProfile(p.id); if (editId === p.id) reset(); } }}>delete</Button>
                </span>
              </div>
            ))}
          </Panel>
        </>
      }
    />
  );
}
