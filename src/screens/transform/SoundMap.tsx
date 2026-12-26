/**
 * Sound map: the captured Clatter sounds, measured and laid out by how they sound. Hover, keep, select, make more like
 * a sound or bridge two, gather families, record a performance on the map, export. Kept across reloads.
 */
import { useEffect, useRef, useState } from 'react';
import { fxIn } from '../../audio/fxChannel';
import { engine } from '../../audio/engine';
import { Button, Panel } from '../../components/ui';
import { useCaptures, MAX_CAPTURES } from '../../state/captures';
import type { Capture } from '../../state/captures';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';
import { renderPlan, seededIr } from './Clatter';
import { analysisFailures, ensureAnalysed, retryFailed } from '../../lib/soundmap/analyse';
import { noisiness } from '../../lib/soundmap/features';
import { FIT_MIN, layoutInfo, resetLayout, updateLayout } from '../../lib/soundmap/layout';
import { store } from '../../lib/db';
import { MapCanvas } from './MapCanvas';
import { WanderPanel } from './MapWander';
import { restoreCaptures, persistInfo } from '../../lib/soundmap/persist';
import type { ColorBy } from './MapCanvas';
import { FamiliesPanel, SelectionPanel, TagEditor, exportKept, useRecorder } from './SoundMapPanels';

type SortKey = 'new' | 'bright' | 'noisy' | 'loud' | 'attack' | 'dur';
const SORTS: [SortKey, string, (c: Capture) => number][] = [
  ['new', 'newest', (c) => c.createdAt],
  ['bright', 'brightest', (c) => c.features?.bright_log ?? -1e9],
  ['noisy', 'noisiest', (c) => c.features?.noisy_db ?? -1e9],
  ['loud', 'loudest', (c) => c.features?.loud_mean ?? -1e9],
  ['attack', 'sharpest attack', (c) => -(c.features?.attack_ms ?? 1e9)],
  ['dur', 'longest', (c) => c.features?.dur_s ?? -1e9],
];
const fmtHz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);

/** the largest difference between two renders, in dB below the first one's peak */
function diffDb(a: AudioBuffer, b: AudioBuffer): number {
  let pk = 1e-9;
  let mx = 0;
  const n = Math.max(a.length, b.length);
  for (let c = 0; c < Math.max(a.numberOfChannels, b.numberOfChannels); c++) {
    const x = a.getChannelData(Math.min(c, a.numberOfChannels - 1));
    const y = b.getChannelData(Math.min(c, b.numberOfChannels - 1));
    for (let i = 0; i < n; i++) {
      const u = x[i] ?? 0;
      pk = Math.max(pk, Math.abs(u));
      mx = Math.max(mx, Math.abs(u - (y[i] ?? 0)));
    }
  }
  return mx <= 0 ? -Infinity : 20 * Math.log10(mx / pk);
}

const describe = (c: Capture) => {
  const s = c.settings;
  const parts = [
    `${s.semis >= 0 ? '+' : ''}${s.semis.toFixed(1)} st`,
    s.trajectory.kind,
    ...s.processors,
    ...s.effects.map((e) => e.text),
    s.noise ? `noise ${s.noise.kind}` : '',
    `reverb ${Math.round(s.trajectory.wet * 100)}%`,
  ];
  return parts.filter(Boolean).join(' · ');
};

export function SoundMapView() {
  const setView = useApp((s) => s.setView);
  const captures = useCaptures((s) => s.captures);
  const status = useCaptures((s) => s.status);
  // the captures of earlier sessions come back (rendered again from their settings)
  useEffect(() => { void restoreCaptures(); }, []);
  // the 'saved on this computer' count is written in the background: look again every second
  const [, setSaveTick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setSaveTick((n) => n + 1), 1000); return () => window.clearInterval(t); }, []);
  const toggleKeep = useCaptures((s) => s.toggleKeep);
  const [playing, setPlaying] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const src = useRef<AudioBufferSourceNode | null>(null);
  const [sort, setSort] = useState<SortKey>('new');
  // anything captured but not yet measured is sent to the analysis worker
  useEffect(() => { ensureAnalysed(); }, [captures.length]);
  // captures made before silent ones were left out: removed when the map opens
  useEffect(() => { const n = useCaptures.getState().removeSilent(); if (n) setMsg({ text: `removed ${n} silent sounds` }); }, []);
  const analysed = captures.filter((c) => c.features).length;
  const [colorBy, setColorBy] = useState<ColorBy>('source');
  const [hearMoving, setHearMoving] = useState(false);
  const [hovered, setHovered] = useState<Capture | null>(null);
  const [, setLayoutTick] = useState(0);
  // newly analysed sounds go onto the map (into the existing layout, without moving the others)
  useEffect(() => { void updateLayout().then(() => setLayoutTick((t) => t + 1)); }, [analysed, status]);
  const rearrange = () => { void updateLayout(true).then(() => setLayoutTick((t) => t + 1)); };
  const lay = layoutInfo();
  const [selIds, setSelIds] = useState<string[]>([]);
  const selected = selIds.map((id) => captures.find((c) => c.id === id)).filter((c): c is Capture => !!c);
  const select = (c: Capture) => setSelIds((s) => (s.includes(c.id) ? s.filter((x) => x !== c.id) : [...s, c.id].slice(-2)));
  const recorder = useRecorder((m) => setMsg(m));
  const [lit, setLit] = useState<string[]>([]);

  /** a sequence playing through the list: stopping, or playing anything else, ends it */
  const seq = useRef(0);
  const [inSeq, setInSeq] = useState(false);
  const stop = () => {
    seq.current++;
    setInSeq(false);
    const s = src.current;
    src.current = null;
    try { s?.stop(); } catch { /* not started */ }
    setPlaying(null);
  };
  const play = async (c: Capture, moving: boolean) => {
    stop();
    const ctx = await engine.ensure();
    const s = ctx.createBufferSource();
    s.buffer = moving ? c.bufferMoving : c.buffer;
    s.connect(fxIn('soundmap', ctx));
    s.onended = () => { if (src.current === s) { src.current = null; setPlaying(null); } };
    s.start();
    src.current = s;
    setPlaying(`${c.id}:${moving ? 'm' : 'd'}`);
  };
  useEffect(() => () => { seq.current++; try { src.current?.stop(); } catch { /* */ } }, []);

  /** plays the "still" versions one after another, in the order given, with a short gap */
  const playOrder = async (order: Capture[]) => {
    stop();
    const token = ++seq.current;
    setInSeq(true);
    const ctx = await engine.ensure();
    for (const c of order) {
      if (seq.current !== token) return;
      await new Promise<void>((res) => {
        const s = ctx.createBufferSource();
        s.buffer = c.buffer;
        s.connect(fxIn('soundmap', ctx));
        s.onended = () => { if (src.current === s) { src.current = null; setPlaying(null); } res(); };
        s.start();
        src.current = s;
        setPlaying(`${c.id}:d`);
        document.getElementById(`cap-${c.id}`)?.scrollIntoView({ block: 'nearest' });
      });
      if (seq.current !== token) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (seq.current === token) setInSeq(false);
  };
  /** sorting also plays the list in its new order, so the order can be checked by ear */
  const sortAndPlay = (k: SortKey) => {
    setSort(k);
    if (k !== 'new' && !captures.some((c) => c.features)) {
      const f = analysisFailures();
      setMsg({ text: f.count ? `no measurements: the analysis failed for ${f.count} sounds (${f.reason})` : captures.length ? 'no measurements yet: the analysis is still running' : 'nothing captured yet', error: true });
      return;
    }
    const fn = SORTS.find((x) => x[0] === k)![2];
    const order = [...captures].filter((c) => k === 'new' || c.features).sort((a, b) => fn(b) - fn(a));
    if (!order.length) return;
    setMsg({ text: `playing ${order.length} sounds, ${SORTS.find((x) => x[0] === k)![1]} first · press stop to end` });
    void playOrder(order);
  };
  const fails = analysisFailures();

  /** renders the sound again from its saved settings (the reverb impulse remade from its seed) and compares it with the stored audio */
  const recreate = async (c: Capture) => {
    setBusy(c.id);
    try {
      const ctx = await engine.ensure();
      const rv = c.settings.reverb && c.rev ? { p: c.rev.p, ir: seededIr(ctx, c.rev.p, c.settings.reverb.irSeed) } : null;
      const [dry, mov] = await Promise.all([renderPlan(c.plan, c.seed, false, null), renderPlan(c.plan, c.seed, true, rv)]);
      const d1 = diffDb(c.buffer, dry);
      const d2 = diffDb(c.bufferMoving, mov);
      const word = (d: number) => (d === -Infinity ? 'identical' : d < -90 ? `identical within ${d.toFixed(0)} dB` : `differs (largest difference ${d.toFixed(1)} dB below the peak)`);
      setMsg({ text: `${c.sourceName}, seed ${c.seed}: without movement ${word(d1)} · with movement ${word(d2)}`, error: d1 > -60 || d2 > -60 });
      // hear the recreated one straight away
      const s = ctx.createBufferSource();
      stop();
      s.buffer = dry;
      s.connect(fxIn('soundmap', ctx));
      s.start();
      src.current = s;
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'could not recreate', error: true });
    }
    setBusy(null);
  };

  const kept = captures.filter((c) => c.kept).length;
  const sortFn = SORTS.find((x) => x[0] === sort)![2];
  const list = [...captures].sort((a, b) => sortFn(b) - sortFn(a));

  const main = (
    <>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <Button small onClick={() => { stop(); setView('clatter'); }}>← back to Clatter</Button>
        <Button small disabled={!captures.length} title="removes every sound from the map, kept ones and families too" onClick={() => {
          if (!confirm(`Clear the map? All ${captures.length} sounds (${kept} kept) and the families are removed. Export the kept ones first if you want them.`)) return;
          stop();
          setSelIds([]);
          useCaptures.setState({ captures: [], families: [] });
          resetLayout();
          // the stored source sounds go too, once the sounds themselves are deleted
          window.setTimeout(() => { if (!useCaptures.getState().captures.length) void store.clearCapSrc().catch(() => { /* */ }); }, 2000);
          setMsg({ text: 'the map is empty' });
        }}>✕ clear map</Button>
        {(() => { const p = persistInfo(); return <span className="label" style={{ color: p.error || p.lost ? 'var(--danger)' : undefined }}>saved on this computer: {p.saved} / {captures.length}{p.restored ? ` · ${p.restored} brought back at load` : ''}{p.lost ? ` · ${p.lost} could not be brought back` : ''}{p.error ? ` · ${p.error}` : ''}</span>; })()}
      </div>
      {status && <div style={{ fontSize: 13 }}>{status}</div>}
      {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
      <Panel
        title="Map"
        aside={<span className="label">{lay.mode === 'umap' ? 'similar sounds close together (UMAP)' : lay.mode === 'simple' ? `brightness → across, noisiness ↑ up (UMAP from ${FIT_MIN} sounds)` : 'nothing analysed yet'}{lay.error ? ` · ${lay.error}` : ''}</span>}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="label">colour</span>
          {(['source', 'brightness', 'noisiness'] as ColorBy[]).map((k) => <Button key={k} small active={colorBy === k} onClick={() => setColorBy(k)}>{k}</Button>)}
          <span className="label">· hear</span>
          <Button small active={!hearMoving} onClick={() => setHearMoving(false)}>still</Button>
          <Button small active={hearMoving} onClick={() => setHearMoving(true)}>moving</Button>
          <Button small disabled={lay.mode !== 'umap'} title="a whole new layout of all the sounds (the dots move)" onClick={rearrange}>rearrange</Button>
          <span className="label">·</span>
          {recorder.controls}
          <span className="label" style={{ flex: 1, textAlign: 'right', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{hovered ? `${hovered.sourceName} · ${describe(hovered)}` : 'hover plays · click keeps ♥ · drag through to play what you pass · size = duration'}</span>
        </div>
        <MapCanvas captures={captures} colorBy={colorBy} moving={hearMoving} onKeep={(c) => toggleKeep(c.id)} onHover={setHovered} selected={selIds} onSelect={select} onPlay={recorder.onPlay} recording={recorder.rec} lit={lit} />
      </Panel>
      <WanderPanel captures={captures} moving={hearMoving} onPlay={recorder.onPlay} onLit={setLit} />
      <SelectionPanel selected={selected} clear={() => setSelIds([])} moving={hearMoving} msg={(m) => setMsg(m)} />
      <FamiliesPanel moving={hearMoving} selected={selected} msg={(m) => setMsg(m)} />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <span className="label">sort by</span>
        {SORTS.map(([k, l]) => <Button key={k} small active={sort === k} title="sorts the list and plays it in that order" onClick={() => sortAndPlay(k)}>{l}</Button>)}
        {inSeq && <Button small active onClick={stop}>■ stop</Button>}
        <span className="label">· analysed {analysed} / {captures.length}{fails.count ? ` · ${fails.count} failed: ${fails.reason}` : ''}</span>
        {fails.count > 0 && <Button small onClick={() => { retryFailed(); setMsg({ text: 'analysing again' }); }}>retry analysis</Button>}
      </div>
      <Panel
        title={`Captured sounds · ${captures.length}`}
        aside={<span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span className="label">{kept} kept · the last {MAX_CAPTURES} are held, kept ones always</span><Button small disabled={!kept} title="the kept sounds as .wav (still and moving) with a JSON file of settings, tags and family order" onClick={() => void exportKept((m) => setMsg(m))}>⤓ export kept</Button><Button small disabled={captures.length === kept} onClick={() => { stop(); useCaptures.getState().clearUnkept(); }}>forget unkept</Button></span>}
      >
        {!captures.length && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Nothing captured yet. In Clatter, load sounds into a bank and press "Generate", or turn on "capture what I play".</span>
            <Button small onClick={() => setView('clatter')}>Clatter →</Button>
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 560, overflow: 'auto' }}>
          {list.map((c, i) => (
            <div key={c.id} id={`cap-${c.id}`} style={{ borderBottom: '1px solid var(--line)', padding: '4px 0', background: playing?.startsWith(c.id) ? '#14241a' : c.kept ? '#0d1a12' : undefined, outline: playing?.startsWith(c.id) ? '1px solid var(--accent)' : undefined }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <span className="label" style={{ width: 34, textAlign: 'right' }}>{i + 1}</span>
                <Button small active={playing === `${c.id}:d`} title="without movement: what the map analyses" onClick={() => (playing === `${c.id}:d` ? stop() : void play(c, false))}>▶ still</Button>
                <Button small active={playing === `${c.id}:m`} title="with trajectory and reverb, as Clatter plays it" onClick={() => (playing === `${c.id}:m` ? stop() : void play(c, true))}>▶ moving</Button>
                <Button small active={c.kept} title="keep: never dropped from the list" onClick={() => toggleKeep(c.id)}>♥</Button>
                <span style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={describe(c)}>
                  {c.sourceName} <span style={{ opacity: 0.5 }}>· {c.buffer.duration.toFixed(2)} s · {describe(c)}</span>
                </span>
                {c.features ? (
                  <span className="label" style={{ whiteSpace: 'nowrap' }} title="brightness: spectral centroid · noisiness: spectral flatness · loudness: mean level of the sounding frames · attack: 10% to 90% of the peak">
                    bright {fmtHz(c.features.bright_hz)} · noisy {Math.round(noisiness(c.features))} · {c.features.loud_mean.toFixed(0)} dB · attack {Math.round(c.features.attack_ms)} ms
                  </span>
                ) : <span className="label">analysing…</span>}
                {c.tags.length > 0 && <span className="label" style={{ color: '#ffd34d' }}>{c.tags.map((t) => t.replace(/^tartyp:/, '')).join(' ')}</span>}
                <span className="label">{c.origin === 'generate' ? 'gen' : c.origin} · seed {c.seed}</span>
                <Button small disabled={busy === c.id} title="render it again from its saved settings and compare" onClick={() => void recreate(c)}>{busy === c.id ? '…' : 'recreate'}</Button>
                <Button small active={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>settings</Button>
              </div>
              {open === c.id && <TagEditor c={c} />}
              {open === c.id && (
                <pre style={{ fontSize: 11, maxHeight: 240, overflow: 'auto', background: '#050505', padding: 8, margin: '4px 0 0' }}>
                  {JSON.stringify({ id: c.id, sourceName: c.sourceName, createdAt: new Date(c.createdAt).toISOString(), seed: c.seed, features: c.features, settings: c.settings, kept: c.kept, tags: c.tags, parentId: c.parentId }, (_, v) => (Array.isArray(v) && v.length > 16 ? `[${v.length} values]` : v), 2)}
                </pre>
              )}
            </div>
          ))}
        </div>
      </Panel>
    </>
  );
  return <ScreenFrame title="Sound map" subtitle="captured Clatter sounds, laid out by how they sound" main={main} />;
}
