/**
 * Phrases: drop a folder, every sound is measured and sorted into attack / continuation / ending, then the app rolls
 * a set of random phrases (attack → continuations → ending). Each one can be heard straight away (keys 1–9, ← →),
 * parts can be re-rolled one by one, and the good ones are kept, saved to the library or exported as .wav.
 */
import { useEffect, useRef, useState } from 'react';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Button, Panel, Slider } from '../../components/ui';
import { save } from '../../lib/exportSounds';
import { addRendered } from '../../lib/ingest';
import { useClatterInbox } from '../../state/clatterInbox';
import { analyse, parseCsv, roleFrom } from '../../lib/roles';
import type { PhaseRole } from '../../lib/types';
import { encodeWav } from '../../lib/wav';
import { makeZip } from '../../lib/zip';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';
import { filesOf, measure, trimSilence, unzip } from './Auto';

const AUDIO = /\.(wav|aif|aiff|aifc|mp3|flac|ogg|m4a|aac|opus)$/i;
const ROLES: PhaseRole[] = ['attack', 'continuation', 'ending'];
const SHORT: Record<PhaseRole, string> = { attack: 'A', continuation: 'C', ending: 'E' };
const COLOR: Record<PhaseRole, string> = { attack: '#ff8a5c', continuation: '#7fc8ff', ending: '#b59cff' };

/** `raw` is the sound as it came in, so the pool can be trimmed again with another threshold; `fixed` roles (from a csv or set by hand) are not re-analysed */
interface Snd { key: number; name: string; raw: AudioBuffer; buf: AudioBuffer; rms: number; peak: number; role: PhaseRole; fixed?: boolean; srcId?: string }
interface Part { slot: PhaseRole; snd: Snd }
interface Combo { id: number; parts: Part[]; rate: number; kept: boolean; saved?: boolean; libId?: string; buf?: AudioBuffer }

const clean = (n: string) => n.replace(/[^\w-]+/g, '_').slice(0, 24);
const pick = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)];

export function Phrases({ modeSwitch }: { modeSwitch: React.ReactNode }) {
  const sounds = useApp((s) => s.sounds);
  const [pool, setPool] = useState<Snd[]>([]);
  const [combos, setCombos] = useState<Combo[]>([]);
  const [loading, setLoading] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [count, setCount] = useState(8);
  const [minCont, setMinCont] = useState(1);
  const [maxCont, setMaxCont] = useState(2);
  const [endP, setEndP] = useState(85);
  /** fade-in of every part after the first, and the fade-out where a part is cut short */
  const [xfade, setXfade] = useState(15);
  const [fadeOut, setFadeOut] = useState(150);
  /** per phase: how long it sounds (ms, 0 = whole) and when the next phase comes in (ms after this one starts) */
  const [len, setLen] = useState<Record<PhaseRole, number>>({ attack: 800, continuation: 1500, ending: 0 });
  const [enter, setEnter] = useState<Record<PhaseRole, number>>({ attack: 120, continuation: 500, ending: 0 });
  const [pitch, setPitch] = useState(0);
  const [match, setMatch] = useState(false);
  const [trimDb, setTrimDb] = useState(-50);
  const [bits, setBits] = useState<16 | 24 | 32>(24);
  const [playingId, setPlayingId] = useState<number | null>(null);
  const [current, setCurrent] = useState(0);
  const [chain, setChain] = useState(false);
  const [, setTick] = useState(0);
  const src = useRef<AudioBufferSourceNode | null>(null);
  const nextKey = useRef(1);
  const nextId = useRef(1);
  const chainRef = useRef(false);

  // ---------- loading ----------
  const roleOf = (b: AudioBuffer): PhaseRole => {
    const m = analyse(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)), b.sampleRate);
    return m ? roleFrom(m) : 'continuation';
  };
  const loadFiles = async (dropped: File[]) => {
    let files: File[] = [];
    try { files = (await Promise.all(dropped.map((f) => (/\.zip$/i.test(f.name) ? unzip(f) : Promise.resolve([f]))))).flat(); }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : 'could not open the zip', error: true }); return; }
    const list = files.filter((f) => AUDIO.test(f.name) || f.type.startsWith('audio/')).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) { setMsg({ text: 'no audio files found', error: true }); return; }
    // a Clatter sounds.csv, when present, gives the roles from its own measurements
    const csvFile = files.find((f) => /\.csv$/i.test(f.name));
    const rows = new Map<string, Record<string, string>>();
    if (csvFile) for (const r of parseCsv(await csvFile.text())) if (r.file) rows.set(r.file, r);
    const out: Snd[] = [];
    let bad = 0;
    for (let i = 0; i < list.length; i++) {
      setLoading(`analysing ${i + 1} / ${list.length}`);
      try {
        const raw = await decodeBlob(list[i]);
        const buf = trimSilence(raw, trimDb);
        const row = rows.get(list[i].name);
        const num = (k: string) => (row && row[k] !== undefined && row[k] !== '' ? Number(row[k]) : NaN);
        const f = { dur: num('dur_s'), onsetMs: num('onset_ms'), peakPos: num('peak_pos'), tailRatio: num('tail_ratio'), peakDb: num('peak_db') };
        const fromCsv = Object.values(f).every((v) => Number.isFinite(v));
        const role = fromCsv ? roleFrom(f) : roleOf(buf);
        out.push({ key: nextKey.current++, name: list[i].name.replace(/\.[^.]+$/, ''), raw, buf, ...measure(buf), role, fixed: fromCsv });
      } catch { bad++; }
    }
    setLoading(null);
    setPool((p) => [...p, ...out]);
    setMsg({ text: `analysed ${out.length} sounds${bad ? ` · ${bad} could not be decoded` : ''}. Press R (or Roll) to hear phrases.` });
  };
  const fromLibrary = async (ids: string[]) => {
    const out: Snd[] = [];
    for (let i = 0; i < ids.length; i++) {
      setLoading(`analysing ${i + 1} / ${ids.length}`);
      const b0 = await getBuffer(ids[i]);
      const s = sounds.find((x) => x.id === ids[i]);
      if (!b0 || !s) continue;
      const buf = trimSilence(b0, trimDb);
      out.push({ key: nextKey.current++, name: s.name, raw: b0, buf, ...measure(buf), role: s.phaseRole ?? roleOf(buf), fixed: !!s.phaseRole, srcId: s.id });
    }
    setLoading(null);
    setPool((p) => [...p, ...out]);
    setMsg({ text: `analysed ${out.length} library sounds` });
  };
  /** shift-click on a pool sound: it moves to the next role, when the analysis got it wrong */
  const cycleRole = (k: number) => setPool((p) => p.map((s) => (s.key === k ? { ...s, role: ROLES[(ROLES.indexOf(s.role) + 1) % 3], fixed: true } : s)));
  /** trims every sound again from its original, cutting both ends quieter than `trimDb` below its own peak; roles are measured again on the trimmed sound (except fixed ones) and the phrases re-render */
  const trimPool = () => {
    stop();
    const before = pool.reduce((a, s) => a + s.buf.duration, 0);
    const next = pool.map((s) => { const buf = trimSilence(s.raw, trimDb); return { ...s, buf, ...measure(buf), role: s.fixed ? s.role : roleOf(buf) }; });
    const byKey = new Map(next.map((s) => [s.key, s]));
    setPool(next);
    setCombos((cs) => cs.map((c) => ({ ...c, buf: undefined, parts: c.parts.map((p) => ({ ...p, snd: byKey.get(p.snd.key) ?? p.snd })) })));
    const after = next.reduce((a, s) => a + s.buf.duration, 0);
    setMsg({ text: `trimmed the pool: ${before.toFixed(1)} s → ${after.toFixed(1)} s of sound` });
  };

  // ---------- rolling ----------
  const choose = (slot: PhaseRole, used: Set<Snd>): Snd | null => {
    let c = pool.filter((s) => s.role === slot && !used.has(s));
    if (!c.length) c = pool.filter((s) => !used.has(s)); // a pool without that role still gets something
    return c.length ? pick(c) : null;
  };
  const makeCombo = (): Combo | null => {
    const used = new Set<Snd>();
    const parts: Part[] = [];
    const a = choose('attack', used);
    if (!a) return null;
    used.add(a);
    parts.push({ slot: 'attack', snd: a });
    const lo = Math.min(minCont, maxCont);
    const n = lo + Math.floor(Math.random() * (maxCont - lo + 1));
    for (let i = 0; i < n; i++) { const c = choose('continuation', used); if (c) { used.add(c); parts.push({ slot: 'continuation', snd: c }); } }
    if (Math.random() * 100 < endP) { const e = choose('ending', used); if (e) parts.push({ slot: 'ending', snd: e }); }
    const rate = pitch > 0 ? Math.pow(2, ((Math.random() * 2 - 1) * pitch) / 12) : 1;
    return { id: nextId.current++, parts, rate, kept: false };
  };
  const roll = () => {
    if (!pool.length) { setMsg({ text: 'drop a folder of sounds first', error: true }); return; }
    stop();
    const kept = combos.filter((c) => c.kept);
    const fresh: Combo[] = [];
    for (let i = 0; i < Math.max(0, count - kept.length); i++) { const c = makeCombo(); if (c) fresh.push(c); }
    const next = [...kept, ...fresh];
    setCombos(next);
    setCurrent(kept.length < next.length ? kept.length : 0);
    void prerender(next);
  };
  /** one part of one phrase swapped for another sound of the same role */
  const reroll = (id: number, i: number) => {
    setCombos((cs) => cs.map((c) => {
      if (c.id !== id) return c;
      const used = new Set(c.parts.map((p) => p.snd));
      const s = choose(c.parts[i].slot, used);
      if (!s) return c;
      const parts = c.parts.map((p, j) => (j === i ? { ...p, snd: s } : p));
      return { ...c, parts, buf: undefined, saved: false };
    }));
  };
  const toggleKeep = (id: number) => setCombos((cs) => cs.map((c) => (c.id === id ? { ...c, kept: !c.kept } : c)));
  const remove = (id: number) => setCombos((cs) => cs.filter((c) => c.id !== id));

  // ---------- audio ----------
  const renderCombo = async (c: Combo): Promise<AudioBuffer> => {
    if (c.buf) return c.buf;
    const ctx = await engine.ensure();
    const sr = ctx.sampleRate;
    const x = xfade / 1000;
    let tp = 0;
    // each phase is cut to its length, and the next one comes in at its entry time, over the tail of this one
    const placed = c.parts.map((p) => {
      const L = len[p.slot] / 1000;
      const cut = L > 0 && L * c.rate < p.snd.buf.duration;
      const span = cut ? L * c.rate : p.snd.buf.duration;
      const d = span / c.rate;
      const q = { s: p.snd, t: tp, d, span, cut };
      tp += Math.max(0.01, enter[p.slot] / 1000);
      return q;
    });
    const total = placed.reduce((m, q) => Math.max(m, q.t + q.d), 0);
    const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil((total + 0.05) * sr)), sr);
    placed.forEach((q, i) => {
      const s0 = oc.createBufferSource();
      s0.buffer = q.s.buf;
      s0.playbackRate.value = c.rate;
      const g = oc.createGain();
      const fi = i === 0 ? 0.002 : Math.min(x, q.d * 0.5);
      const fo = q.cut ? Math.min(fadeOut / 1000, q.d / 2) : Math.min(0.03, q.d / 3);
      // level matching only turns loud parts down, never quiet ones up
      const lvl = match ? Math.min(1, 0.1 / Math.max(1e-6, q.s.rms), 0.9 / Math.max(1e-6, q.s.peak)) : 1;
      g.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
      g.gain.setValueAtTime(0, q.t);
      g.gain.linearRampToValueAtTime(lvl, q.t + fi);
      g.gain.setValueAtTime(lvl, q.t + Math.max(fi, q.d - fo));
      g.gain.linearRampToValueAtTime(0, q.t + q.d);
      s0.connect(g).connect(oc.destination);
      s0.start(q.t, 0, q.span);
    });
    const out = await oc.startRendering();
    let pk = 0;
    for (let ch = 0; ch < 2; ch++) { const d = out.getChannelData(ch); for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; } }
    // no gain is added: the phrase is only turned down if it would clip
    if (pk > 0.98) { const k = 0.95 / pk; for (let ch = 0; ch < 2; ch++) { const d = out.getChannelData(ch); for (let i = 0; i < d.length; i++) d[i] *= k; } }
    c.buf = out; // cache on the object; any change to the phrase makes a new object without it
    setTick((t) => t + 1); // so the card shows its length
    return out;
  };
  /** renders every phrase in the background so that playing is instant */
  const prerender = async (list: Combo[]) => { for (const c of list) { try { await renderCombo(c); } catch { /* rendered again on play */ } } };

  const stop = () => {
    chainRef.current = false;
    setChain(false);
    const s = src.current;
    src.current = null;
    try { s?.stop(); } catch { /* not started */ }
    setPlayingId(null);
  };
  const play = async (idx: number, inChain = false) => {
    const c = combos[idx];
    if (!c) return;
    const keepChain = inChain && chainRef.current;
    const prev = src.current;
    src.current = null;
    try { prev?.stop(); } catch { /* not started */ }
    chainRef.current = keepChain;
    setCurrent(idx);
    const buf = await renderCombo(c);
    const ctx = await engine.ensure();
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.connect(engine.input ?? ctx.destination);
    s.onended = () => {
      if (src.current !== s) return;
      src.current = null;
      setPlayingId(null);
      // "play all": the next phrase follows after a short breath
      if (chainRef.current && idx + 1 < combosRef.current.length) setTimeout(() => { if (chainRef.current) void playRef.current(idx + 1, true); }, 350);
      else { chainRef.current = false; setChain(false); }
    };
    s.start();
    src.current = s;
    setPlayingId(c.id);
  };
  const playAll = () => { chainRef.current = true; setChain(true); void play(0, true); };
  const combosRef = useRef(combos);
  combosRef.current = combos;
  const playRef = useRef(play);
  playRef.current = play;

  // ---------- keeping ----------
  const nameOf = (c: Combo) => `phr_${clean(c.parts[0].snd.name)}_${String(c.id).padStart(3, '0')}`;
  const saveCombo = async (c: Combo) => {
    const b = await renderCombo(c);
    const parents = [...new Set(c.parts.map((p) => p.snd.srcId).filter((id): id is string => !!id && sounds.some((q) => q.id === id)))];
    const made = await addRendered({
      channels: [b.getChannelData(0).slice(), b.getChannelData(1).slice()], sampleRate: b.sampleRate, name: nameOf(c), parents, kind: 'OBJ', tags: ['phrase'],
      recipe: [{ module: 'Phrases', params: { parts: c.parts.map((p) => `${p.slot}: ${p.snd.name}`).join(' + '), pitch_st: Number((12 * Math.log2(c.rate)).toFixed(2)), length_ms: c.parts.map((p) => len[p.slot]).join('/'), entry_ms: c.parts.map((p) => enter[p.slot]).join('/') } }],
    });
    setCombos((cs) => cs.map((q) => (q.id === c.id ? { ...q, saved: true, kept: true, libId: made.id } : q)));
    return made.id;
  };
  /** the kept phrases go to the library (those not there yet) and wait for Clatter, which takes them into the bank when it opens */
  const toClatter = async (bank: 'P' | 'Q') => {
    const list = combos.filter((c) => c.kept);
    if (!list.length) { setMsg({ text: 'nothing kept: press K or ♥ on the phrases you like', error: true }); return; }
    const ids: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const have = c.libId && useApp.getState().sounds.some((q) => q.id === c.libId) ? c.libId : null;
      if (!have) setLoading(`saving ${i + 1} / ${list.length}`);
      ids.push(have ?? (await saveCombo(c)));
    }
    setLoading(null);
    useClatterInbox.getState().push(ids, bank);
    const app = useApp.getState();
    app.setView('clatter');
    app.setStage('transform');
  };
  const saveKept = async () => {
    const list = combos.filter((c) => c.kept && !c.saved);
    if (!list.length) { setMsg({ text: 'nothing kept to save: press K or ♥ on the phrases you like', error: true }); return; }
    for (let i = 0; i < list.length; i++) { setLoading(`saving ${i + 1} / ${list.length}`); await saveCombo(list[i]); }
    setLoading(null);
    useApp.getState().setLibraryTab('OBJ');
    setMsg({ text: `saved ${list.length} phrases to the library (OBJ)` });
  };
  const wavOf = async (c: Combo) => {
    const b = await renderCombo(c);
    return encodeWav([b.getChannelData(0), b.getChannelData(1)], b.sampleRate, [], { bits, info: { INAM: nameOf(c), ISFT: 'unPOINT' } });
  };
  const exportOne = async (c: Combo) => save(await wavOf(c), `${nameOf(c)}.wav`);
  const exportKept = async () => {
    const list = combos.filter((c) => c.kept);
    if (!list.length) { setMsg({ text: 'nothing kept to export', error: true }); return; }
    const files: { name: string; data: Uint8Array }[] = [];
    const csv = ['file,parts,pitch_st'];
    for (let i = 0; i < list.length; i++) {
      setLoading(`exporting ${i + 1} / ${list.length}`);
      const name = `${nameOf(list[i])}.wav`;
      files.push({ name, data: new Uint8Array(await (await wavOf(list[i])).arrayBuffer()) });
      csv.push(`${name},"${list[i].parts.map((p) => `${SHORT[p.slot]}:${p.snd.name}`).join(' + ')}",${(12 * Math.log2(list[i].rate)).toFixed(2)}`);
    }
    files.push({ name: 'phrases.csv', data: new TextEncoder().encode(csv.join('\n')) });
    setLoading(null);
    save(makeZip(files), 'phrases.zip');
    setMsg({ text: `exported ${list.length} phrases` });
  };

  // ---------- keys ----------
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const c = combos[current];
    if (/^[1-9]$/.test(e.key)) { e.preventDefault(); void play(Number(e.key) - 1); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); void play(Math.min(combos.length - 1, current + 1)); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); void play(Math.max(0, current - 1)); }
    else if (e.key === ' ') { e.preventDefault(); if (playingId !== null) stop(); else void play(current); }
    else if (e.key === 'Escape') stop();
    else if (e.key === 'r' || e.key === 'R') roll();
    else if ((e.key === 'k' || e.key === 'K') && c) toggleKeep(c.id);
    else if ((e.key === 's' || e.key === 'S') && c) void saveCombo(c).then(() => setMsg({ text: `saved ${nameOf(c)} to the library` }));
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', h);
    return () => { window.removeEventListener('keydown', h); chainRef.current = false; try { src.current?.stop(); } catch { /* */ } };
  }, []);

  // any setting that changes the sound throws the cached renders away
  useEffect(() => { setCombos((cs) => cs.map((c) => ({ ...c, buf: undefined }))); }, [xfade, fadeOut, len, enter, match]);

  const counts = ROLES.map((r) => pool.filter((s) => s.role === r).length);
  const kept = combos.filter((c) => c.kept).length;

  const main = (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {modeSwitch}
      </div>
      {loading && <div style={{ fontSize: 13 }}>{loading}</div>}
      {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}

      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void filesOf(e.dataTransfer).then(loadFiles); }}
        style={{ border: `2px dashed ${over ? 'var(--accent)' : 'var(--line-strong)'}`, padding: 18, textAlign: 'center', background: over ? '#0a1a12' : '#0a0a0a' }}
      >
        <div style={{ fontSize: 15, marginBottom: 8 }}>Drop a folder of samples · each one is analysed as attack, continuation or ending</div>
        <label style={{ display: 'inline-block' }}>
          <input
            type="file"
            multiple
            // @ts-expect-error non-standard attribute that lets the browser pick a whole folder
            webkitdirectory=""
            style={{ display: 'none' }}
            onChange={(e) => { void loadFiles([...(e.target.files ?? [])]); e.target.value = ''; }}
          />
          <span className="btn" style={{ border: '1px solid var(--line-strong)', padding: '6px 12px', cursor: 'pointer', display: 'inline-block' }}>choose a folder</span>
        </label>
        <label style={{ display: 'inline-block', marginLeft: 8 }}>
          <input type="file" multiple accept="audio/*,.aif,.aiff,.aifc,.zip,.csv" style={{ display: 'none' }} onChange={(e) => { void loadFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
          <span className="btn" style={{ border: '1px solid var(--line-strong)', padding: '6px 12px', cursor: 'pointer', display: 'inline-block' }}>or add files</span>
        </label>
        <span style={{ marginLeft: 8 }}><Button small onClick={() => void fromLibrary(sounds.map((s) => s.id))}>+ the whole library ({sounds.length})</Button></span>
      </div>

      {pool.length > 0 && (
        <Panel title={`Pool · ${pool.length} sounds`} aside={<span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span className="label">{ROLES.map((r, i) => `${counts[i]} ${r}`).join(' · ')}</span><Button small onClick={() => { stop(); setPool([]); setCombos([]); }}>Clear</Button></span>}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Slider label="Trim: silence is quieter than" value={trimDb} min={-90} max={-12} step={1} format={(v) => `${v} dB below the peak`} onChange={setTrimDb} />
            <Button small onClick={trimPool} title="cuts the silent start and end off every sound in the pool (the files are not changed). Raise the threshold (towards −20) if a tail of quiet noise stays">✂ Trim the pool</Button>
          </div>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>new sounds are trimmed with this threshold as they come in · click a sound to hear it · shift-click to move it to the next role if the analysis got it wrong</span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            {ROLES.map((r) => (
              <div key={r} style={{ maxHeight: 120, overflow: 'auto', fontSize: 12, lineHeight: 1.7 }}>
                <div style={{ color: COLOR[r], marginBottom: 2 }}>{r}</div>
                {pool.filter((s) => s.role === r).map((s) => (
                  <div key={s.key} style={{ cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={`${s.name} · ${s.buf.duration.toFixed(2)} s`}
                    onClick={async (e) => {
                      if (e.shiftKey) { cycleRole(s.key); return; }
                      stop();
                      const ctx = await engine.ensure();
                      const n = ctx.createBufferSource();
                      n.buffer = s.buf;
                      n.connect(engine.input ?? ctx.destination);
                      n.start();
                      src.current = n;
                    }}>{s.name}</div>
                ))}
              </div>
            ))}
          </div>
        </Panel>
      )}

      <Panel title="Phrases" aside={<span className="label">1–9 play · ← → next · space play/stop · R roll · K keep · S save</span>}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Button primary disabled={!pool.length} onClick={roll}>⚄ Roll (R){kept ? ` · ${kept} kept stay` : ''}</Button>
          <Button disabled={!combos.length} active={chain} onClick={() => (chain ? stop() : playAll())}>{chain ? '■ Stop' : '▶ Play all in a row'}</Button>
          <Button disabled={!kept} onClick={() => void saveKept()}>Save kept to library ({kept})</Button>
          <Button disabled={!kept} onClick={() => void exportKept()}>⤓ Export kept (zip)</Button>
          <Button disabled={!kept} onClick={() => void toClatter('P')} title="saves the kept phrases to the library, opens Clatter and adds them to bank P of the scene shown">Kept → Clatter bank P</Button>
          <Button disabled={!kept} onClick={() => void toClatter('Q')} title="saves the kept phrases to the library, opens Clatter and adds them to bank Q of the scene shown">→ bank Q</Button>
          {([16, 24, 32] as const).map((b) => <Button key={b} small active={bits === b} onClick={() => setBits(b)}>{b === 32 ? '32 float' : `${b} bit`}</Button>)}
        </div>
        {!combos.length && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{pool.length ? 'press R to roll a set of phrases' : 'drop a folder first'}</span>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 8 }}>
          {combos.map((c, idx) => (
            <div key={c.id} onClick={() => setCurrent(idx)}
              style={{ border: `1px solid ${playingId === c.id ? 'var(--accent)' : idx === current ? 'var(--line-strong)' : 'var(--line)'}`, background: c.kept ? '#0d1a12' : '#0a0a0a', padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <Button small active={playingId === c.id} onClick={(e) => { e.stopPropagation(); if (playingId === c.id) stop(); else void play(idx); }}>{playingId === c.id ? '■' : `▶ ${idx < 9 ? idx + 1 : ''}`}</Button>
                <span className="label" style={{ flex: 1 }}>{c.buf ? `${c.buf.duration.toFixed(1)} s` : '…'}{c.rate !== 1 ? ` · ${(12 * Math.log2(c.rate)).toFixed(1)} st` : ''}{c.saved ? ' · saved' : ''}</span>
                <Button small active={c.kept} title="keep (K): stays when you roll again" onClick={(e) => { e.stopPropagation(); toggleKeep(c.id); }}>♥</Button>
                <Button small title="save to the library (S)" onClick={(e) => { e.stopPropagation(); void saveCombo(c).then(() => setMsg({ text: `saved ${nameOf(c)} to the library` })); }}>save</Button>
                <Button small title="download as .wav" onClick={(e) => { e.stopPropagation(); void exportOne(c); }}>⤓</Button>
                <Button small title="remove" onClick={(e) => { e.stopPropagation(); remove(c.id); }}>×</Button>
              </div>
              <div style={{ fontSize: 12, lineHeight: 1.6 }}>
                {c.parts.map((p, i) => (
                  <div key={i} title="click to swap this part for another sound of the same role" style={{ cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                    onClick={(e) => { e.stopPropagation(); reroll(c.id, i); }}>
                    <span style={{ color: COLOR[p.slot] }}>{SHORT[p.slot]}</span> {p.snd.name} <span style={{ opacity: 0.4 }}>↻</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="How phrases are made">
        <Slider label="Phrases per roll" value={count} min={1} max={24} step={1} onChange={setCount} />
        <Slider label="Fewest continuations" value={minCont} min={0} max={4} step={1} onChange={(v) => { setMinCont(v); if (v > maxCont) setMaxCont(v); }} />
        <Slider label="Most continuations" value={maxCont} min={0} max={6} step={1} onChange={(v) => { setMaxCont(v); if (v < minCont) setMinCont(v); }} />
        <Slider label="Chance of an ending" value={endP} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setEndP} />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, marginTop: 6 }}>
          {ROLES.map((r) => (
            <div key={r} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ color: COLOR[r], fontSize: 13 }}>{r}</div>
              <Slider label="sounds for" value={len[r]} min={0} max={8000} step={10} format={(v) => (v === 0 ? 'whole' : `${v} ms`)} onChange={(v) => setLen({ ...len, [r]: v })} />
              {r !== 'ending' && <Slider label="next phase enters after" value={enter[r]} min={10} max={6000} step={10} format={(v) => `${v} ms`} onChange={(v) => setEnter({ ...enter, [r]: v })} />}
            </div>
          ))}
        </div>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>the next phase can come in while this one is still sounding: an entry shorter than the length overlaps them, longer leaves a gap.</span>
        <Slider label="Fade-out where a phase is cut" value={fadeOut} min={5} max={2000} step={5} format={(v) => `${v} ms`} onChange={setFadeOut} />
        <Slider label="Fade-in of each following phase" value={xfade} min={1} max={500} step={1} format={(v) => `${v} ms`} onChange={setXfade} />
        <Slider label="Random pitch per phrase" value={pitch} min={0} max={24} step={0.5} format={(v) => (v === 0 ? 'off' : `±${v} st`)} onChange={setPitch} />
        <Button small active={match} onClick={() => setMatch(!match)}>{match ? 'loud parts turned down to match' : 'parts at their own level'}</Button>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>new settings apply to the next roll; crossfade, part length and level also re-render the current phrases.</span>
      </Panel>
    </>
  );
  return <ScreenFrame title="Compose" subtitle="drop a folder · roll attack → continuation → ending phrases" main={main} />;
}
