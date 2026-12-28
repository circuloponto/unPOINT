/**
 * Auto compose: drop a folder of sound objects and the app composes with them at random. Objects are placed over
 * time by a density curve (even, arc, waves or random sections), with random pitch, level, panoramic trajectory,
 * reverb and direction. The piece is rendered, can be auditioned, saved to the library, or exported as separate
 * tracks for a DAW.
 */
import { useEffect, useRef, useState } from 'react';
import { decodeBlob } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { Button, Panel, Slider } from '../../components/ui';
import { save } from '../../lib/exportSounds';
import { addRendered } from '../../lib/ingest';
import { analyse, parseCsv, roleFrom } from '../../lib/roles';
import type { PhaseRole } from '../../lib/types';
import { encodeWav } from '../../lib/wav';
import { makeZip } from '../../lib/zip';
import { getBuffer } from '../../audio/buffers';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';
import { REV0, REV_PRESETS, makeIr, makeRevEq } from '../transform/Clatter';
import type { RevP } from '../transform/Clatter';

type Form = 'even' | 'arc' | 'waves' | 'sections';
const FORMS: [Form, string, string][] = [
  ['even', 'even', 'the same density throughout'],
  ['arc', 'arc', 'sparse, builds to a peak in the middle, falls back'],
  ['waves', 'waves', 'swells and recedes several times'],
  ['sections', 'sections', 'random sections, some busy, some nearly empty'],
];
const AUDIO = /\.(wav|aif|aiff|aifc|mp3|flac|ogg|m4a|aac|opus)$/i;
/** `role`, `fam`, `eid`, `parent`, `srcId` and `rel` come from a Clatter export's sounds.csv, when one was dropped with the sounds */
interface Obj { name: string; buf: AudioBuffer; rms: number; peak: number; rev?: AudioBuffer; role?: PhaseRole; fam?: string; eid?: string; parent?: string; srcId?: string; rel?: string; dropped?: boolean }
const ROLES: [PhaseRole, string][] = [['attack', 'attack'], ['continuation', 'continuation'], ['ending', 'ending']];
interface Ev { t: number; obj: Obj; rate: number; reverse: boolean; dur: number; span: number; gain: number; curve: Float32Array; wet: number }

export function measure(b: AudioBuffer) {
  let peak = 0;
  let sum = 0;
  let n = 0;
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; sum += d[i] * d[i]; }
    n += d.length;
  }
  return { peak, rms: Math.sqrt(sum / Math.max(1, n)) };
}
/** cuts the silence off both ends: everything quieter than `db` below the file's own peak. Clatter's exports carry a silent run at the end. */
export function trimSilence(b: AudioBuffer, db: number): AudioBuffer {
  let peak = 0;
  const data = Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
  for (const d of data) for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
  if (!(peak > 1e-6)) return b;
  const thr = Math.max(1e-5, peak * Math.pow(10, db / 20));
  let first = -1;
  let last = -1;
  for (let i = 0; i < b.length && first < 0; i++) for (const d of data) if (Math.abs(d[i]) > thr) { first = i; break; }
  for (let i = b.length - 1; i >= 0 && last < 0; i--) for (const d of data) if (Math.abs(d[i]) > thr) { last = i; break; }
  if (first < 0) return b;
  const pad = Math.round(b.sampleRate * 0.01);
  const a0 = Math.max(0, first - Math.round(b.sampleRate * 0.002));
  const a1 = Math.min(b.length, last + pad);
  if (a0 === 0 && a1 === b.length) return b;
  const out = new AudioBuffer({ length: Math.max(1, a1 - a0), numberOfChannels: b.numberOfChannels, sampleRate: b.sampleRate });
  data.forEach((d, c) => out.copyToChannel(d.slice(a0, a1), c));
  return out;
}
const reversed = (o: Obj): AudioBuffer => {
  if (o.rev) return o.rev;
  const r = new AudioBuffer({ length: o.buf.length, numberOfChannels: o.buf.numberOfChannels, sampleRate: o.buf.sampleRate });
  for (let c = 0; c < o.buf.numberOfChannels; c++) r.copyToChannel(o.buf.getChannelData(c).slice().reverse(), c);
  o.rev = r;
  return r;
};

/** opens a .zip (stored or deflated entries) into files, so an export can be dropped as it is */
export async function unzip(zip: File): Promise<File[]> {
  const buf = await zip.arrayBuffer();
  const dv = new DataView(buf);
  let e = buf.byteLength - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error(`${zip.name} is not a readable zip`);
  const count = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const out: File[] = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/') || name.includes('__MACOSX')) continue;
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
    const raw = new Blob([buf.slice(start, start + csize)]);
    let data: Blob = raw;
    if (method === 8) data = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    else if (method !== 0) continue;
    out.push(new File([data], name.split('/').pop() ?? name));
  }
  return out;
}

/** every file inside a dropped folder, however deep */
export async function filesOf(dt: DataTransfer): Promise<File[]> {
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const f = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push(f);
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e);
      }
    }
  };
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean) as FileSystemEntry[];
  if (entries.length) for (const e of entries) await walk(e);
  else out.push(...dt.files);
  return out;
}

/** density multiplier over the piece, 0..1 along the time axis */
/** 90 → "1:30" */
const mmss = (v: number, d = 0) => `${Math.floor(v / 60)}:${(v % 60).toFixed(d).padStart(d ? d + 3 : 2, '0')}`;

function densityAt(form: Form, u: number, secs: number[]): number {
  if (form === 'even') return 1;
  if (form === 'arc') return 0.12 + 0.88 * Math.sin(Math.PI * u);
  if (form === 'waves') return 0.12 + 0.88 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * u - Math.PI / 2));
  // sections: secs holds cumulative boundaries and a level for each
  for (let i = 0; i < secs.length; i += 2) if (u <= secs[i]) return secs[i + 1];
  return 1;
}

/** the attack with the continuations and the ending that follow it; with `coherent` the parts that are related to the attack in the csv (a descendant, the same source, the same family) are chosen first */
function partsFor(r: () => number, pool: Obj[], atk: Obj, maxCont: number, coherent: boolean): Obj[] {
  const used = new Set<Obj>([atk]);
  const rank = (o: Obj) => (atk.eid && o.parent === atk.eid ? 4 : 0) + (atk.srcId && o.srcId === atk.srcId ? 2 : 0) + (atk.fam && o.fam === atk.fam ? 1 : 0);
  const pick = (role: PhaseRole) => {
    let c = pool.filter((o) => o.role === role && !used.has(o));
    // a pool without continuations (or without endings) still gets follow-on sounds: the related ones first, else any
    if (!c.length && role === 'continuation') c = pool.filter((o) => !used.has(o) && (!coherent || rank(o) > 0));
    if (!c.length && role === 'continuation') c = pool.filter((o) => !used.has(o));
    if (!c.length) return null;
    let best = c;
    if (coherent) { const mx = Math.max(...c.map(rank)); if (mx > 0) best = c.filter((o) => rank(o) === mx); }
    const o = best[Math.floor(r() * best.length)];
    used.add(o);
    return o;
  };
  const parts = [atk];
  // every object has a body: at least one continuation, up to `maxCont`, then (usually) an ending
  const nc = maxCont > 0 ? 1 + Math.floor(r() * maxCont) : 0;
  for (let i = 0; i < nc; i++) { const o = pick('continuation'); if (o) parts.push(o); }
  const e = r() < 0.9 ? pick('ending') : null;
  if (e) parts.push(e);
  return parts;
}

export function Auto({ modeSwitch }: { modeSwitch: React.ReactNode }) {
  const sounds = useApp((s) => s.sounds);
  const selectedId = useApp((s) => s.selectedId);
  const [pool, setPool] = useState<Obj[]>([]);
  const [loading, setLoading] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [seconds, setSeconds] = useState(90);
  const [density, setDensity] = useState(0.5);
  const [form, setForm] = useState<Form>('arc');
  const [layers, setLayers] = useState(6);
  const [pitchOn, setPitchOn] = useState(true);
  const [pitch, setPitch] = useState(7);
  const [tame, setTame] = useState(12);
  const [matchLevel, setMatchLevel] = useState(true);
  const [panMove, setPanMove] = useState(70);
  const [width, setWidth] = useState(100);
  const [reverseP, setReverseP] = useState(15);
  const [revMin, setRevMin] = useState(5);
  const [revMax, setRevMax] = useState(60);
  const [rev, setRev] = useState<RevP>({ ...REV0, ...REV_PRESETS[0][1] });
  const [maxObj, setMaxObj] = useState(0);
  const [fadeMs, setFadeMs] = useState(80);
  const [trimOn, setTrimOn] = useState(true);
  const [trimDb, setTrimDb] = useState(-60);
  const [exact, setExact] = useState(true);
  const [endFade, setEndFade] = useState(3);
  const [seed, setSeed] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [events, setEvents] = useState<Ev[]>([]);
  const [piece, setPiece] = useState<AudioBuffer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [bits, setBits] = useState<16 | 24 | 32>(24);
  const [exportMode, setExportMode] = useState<'each' | 'tracks'>('tracks');
  const [maxTracks, setMaxTracks] = useState(12);
  const [phrases, setPhrases] = useState(true);
  const [maxCont, setMaxCont] = useState(2);
  const [coherent, setCoherent] = useState(true);
  const [overlapMs, setOverlapMs] = useState(120);
  const [nObjects, setNObjects] = useState(12);
  const src = useRef<AudioBufferSourceNode | null>(null);

  const addObjs = (items: Obj[]) => setPool((p) => [...p, ...items]);

  /** reads the sounds, and a Clatter sounds.csv when one is among them: its measurements say which sound is an attack, a continuation or an ending */
  const loadFiles = async (dropped: File[]) => {
    let files: File[] = [];
    try { files = (await Promise.all(dropped.map((f) => (/\.zip$/i.test(f.name) ? unzip(f) : Promise.resolve([f]))))).flat(); }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : 'could not open the zip', error: true }); return; }
    const list = files.filter((f) => AUDIO.test(f.name) || f.type.startsWith('audio/')).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) { setMsg({ text: 'no audio files found', error: true }); return; }
    const csvFile = files.find((f) => /\.csv$/i.test(f.name) && /sounds/i.test(f.name)) ?? files.find((f) => /\.csv$/i.test(f.name));
    const rows = new Map<string, Record<string, string>>();
    if (csvFile) for (const r of parseCsv(await csvFile.text())) if (r.file) rows.set(r.file, r);
    const out: Obj[] = [];
    let bad = 0;
    let fromCsv = 0;
    for (let i = 0; i < list.length; i++) {
      setLoading(`decoding ${i + 1} / ${list.length}`);
      try {
        const raw = await decodeBlob(list[i]);
        const buf = trimOn ? trimSilence(raw, trimDb) : raw;
        const row = rows.get(list[i].name);
        const o: Obj = { name: list[i].name.replace(/\.[^.]+$/, ''), buf, ...measure(buf), dropped: true };
        if (row) {
          o.fam = row.family || undefined;
          o.eid = row.event_id || undefined;
          o.parent = row.parent_event || undefined;
          o.srcId = row.source_id || undefined;
          o.rel = row.relation || undefined;
        }
        // the csv's measurements decide the role; without them the audio itself is measured
        const num = (k: string) => (row && row[k] !== undefined && row[k] !== '' ? Number(row[k]) : NaN);
        const f = { dur: num('dur_s'), onsetMs: num('onset_ms'), peakPos: num('peak_pos'), tailRatio: num('tail_ratio'), peakDb: num('peak_db') };
        if (Object.values(f).every((v) => Number.isFinite(v))) { o.role = roleFrom(f); fromCsv++; }
        else { const m = analyse(Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)), buf.sampleRate); if (m) o.role = roleFrom(m); }
        out.push(o);
      } catch { bad++; }
    }
    setLoading(null);
    addObjs(out);
    setMsg({ text: `added ${out.length} sounds to the pool${csvFile ? ` · read ${csvFile.name}, roles from its measurements for ${fromCsv}` : ''}${bad ? ` · ${bad} could not be decoded` : ''}` });
  };
  const fromLibrary = async (ids: string[]) => {
    const out: Obj[] = [];
    for (let i = 0; i < ids.length; i++) {
      setLoading(`loading ${i + 1} / ${ids.length}`);
      const b0 = await getBuffer(ids[i]);
      const s = sounds.find((x) => x.id === ids[i]);
      if (b0 && s) {
        const b = trimOn ? trimSilence(b0, trimDb) : b0;
        const m = analyse(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)), b.sampleRate);
        out.push({ name: s.name, buf: b, ...measure(b), srcId: s.id, fam: s.tags.find((t) => t.startsWith('family:'))?.slice(7), role: s.phaseRole ?? (m ? roleFrom(m) : undefined) });
      }
    }
    setLoading(null);
    addObjs(out);
    setMsg({ text: `added ${out.length} library sounds to the pool` });
  };

  const rng = (s: number) => () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  /** decides what happens when: the random composition, before any audio is made */
  const plan = (): Ev[] => {
    const stat = { objects: 0, single: 0 };
    const r = rng(seed * 7919 + 13);
    const evs: Ev[] = [];
    // sections of the piece for the "sections" form
    const secs: number[] = [];
    let u = 0;
    const levels = [0.08, 0.35, 1, 1.9];
    while (u < 1) { u = Math.min(1, u + (8 + r() * 24) / seconds); secs.push(u, levels[Math.floor(r() * levels.length)]); }
    let bag: Obj[] = [];
    const active: number[] = [];
    let t = r() * 1.5;
    let guard = 0;
    while (t < seconds && guard++ < 60000) {
      // phrase mode: every event is an attack that carries on into continuations and an ending, as one object
      const atkPool = phrases ? pool.filter((o) => o.role === 'attack') : [];
      const phrase = atkPool.length > 0;
      if (!bag.length) bag = [...(phrase ? atkPool : pool)].sort(() => r() - 0.5);
      const first = bag.pop()!;
      const parts = phrase ? partsFor(r, pool, first, maxCont, coherent) : [first];
      active.splice(0, active.length, ...active.filter((e) => e > t));
      const rate = pitchOn ? Math.pow(2, ((r() * 2 - 1) * pitch) / 12) : 1;
      const reverse = !phrase && r() * 100 < reverseP;
      const tameDb = r() * tame;
      const kind = r() * 100 < panMove ? Math.floor(r() * 5) : 5;
      const curve = new Float32Array(96);
      const ph = r() * Math.PI * 2;
      const fixed = r() * 2 - 1;
      let w = r() * 2 - 1;
      for (let i = 0; i < curve.length; i++) {
        const x = i / (curve.length - 1);
        const v = kind === 0 ? -1 + 2 * x : kind === 1 ? 1 - 2 * x : kind === 2 ? Math.sin(ph + x * Math.PI * 2) : kind === 3 ? Math.sin(ph + x * Math.PI * 4) : kind === 4 ? (w = Math.max(-1, Math.min(1, w + (r() * 2 - 1) * 0.2))) : fixed;
        curve[i] = v * (width / 100);
      }
      const wet = (revMin + r() * Math.max(0, revMax - revMin)) / 100;
      if (active.length < layers) {
        let tp = t;
        let end = t;
        for (const obj of parts) {
          const cap = maxObj > 0 ? Math.min(obj.buf.duration, maxObj) : obj.buf.duration;
          const dur = cap / rate;
          const pk = Math.max(1e-6, obj.peak);
          const fix = matchLevel ? Math.min(Math.pow(10, -20 / 20) / Math.max(1e-6, obj.rms), 0.9 / pk) : 1;
          evs.push({ t: tp, obj, rate, reverse, dur, span: cap, gain: fix * Math.pow(10, -tameDb / 20), curve, wet });
          end = Math.max(end, tp + dur);
          tp += dur - Math.min(overlapMs / 1000, dur * 0.5);
        }
        active.push(end);
        if (parts.length > 1) stat.objects++; else stat.single++;
      }
      const rate2 = density * densityAt(form, t / seconds, secs);
      t += -Math.log(1 - r()) / Math.max(0.01, rate2);
    }
    planStat.current = stat;
    return evs;
  };

  /** the same graph for the whole piece and for single tracks */
  const render = async (items: Ev[], len: number, withRev = true, fadeEnd = 0): Promise<AudioBuffer> => {
    const ctx = await engine.ensure();
    const sr = ctx.sampleRate;
    const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(len * sr)), sr);
    let wetIn: AudioNode | null = null;
    if (withRev) {
      const cv = oc.createConvolver();
      cv.buffer = irRef.current;
      const eq = makeRevEq(oc, rev, oc.destination);
      cv.connect(eq.input);
      wetIn = cv;
    }
    for (const ev of items) {
      const s = oc.createBufferSource();
      s.buffer = ev.reverse ? reversed(ev.obj) : ev.obj.buf;
      s.playbackRate.value = ev.rate;
      const g = oc.createGain();
      const fade = Math.min(fadeMs / 1000, ev.dur / 3);
      g.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
      g.gain.setValueAtTime(0, ev.t);
      g.gain.linearRampToValueAtTime(ev.gain, ev.t + Math.min(0.01, fade));
      g.gain.setValueAtTime(ev.gain, ev.t + Math.max(fade, ev.dur - fade));
      g.gain.linearRampToValueAtTime(0, ev.t + ev.dur);
      const p = oc.createStereoPanner();
      p.pan.setValueAtTime(ev.curve[0], ev.t);
      p.pan.setValueCurveAtTime(ev.curve, ev.t, Math.max(0.05, ev.dur));
      const d = oc.createGain();
      d.gain.value = 1 - ev.wet * 0.5;
      s.connect(g).connect(p).connect(d).connect(oc.destination);
      if (wetIn) { const w = oc.createGain(); w.gain.value = ev.wet; p.connect(w).connect(wetIn); }
      if (ev.reverse) s.start(ev.t, Math.max(0, ev.obj.buf.duration - ev.span), ev.span);
      else s.start(ev.t, 0, ev.span);
    }
    const out = await oc.startRendering();
    // a piece that must end exactly on its length: whatever is still sounding fades out over the last seconds
    if (fadeEnd > 0) {
      const n = Math.min(out.length, Math.floor(fadeEnd * out.sampleRate));
      for (let c = 0; c < out.numberOfChannels; c++) {
        const d = out.getChannelData(c);
        for (let i = 0; i < n; i++) { const g = i / n; d[d.length - 1 - i] *= g * g * (3 - 2 * g); }
      }
    }
    return out;
  };
  const planStat = useRef({ objects: 0, single: 0 });
  const irRef = useRef<AudioBuffer>(null as unknown as AudioBuffer);
  const tailOf = () => Math.min(14, rev.time * 1.15) + rev.pre / 1000;

  const compose = async () => {
    if (!pool.length) { setMsg({ text: 'drop a folder of sounds first', error: true }); return; }
    stop();
    setBusy('composing…');
    try {
      const ctx = await engine.ensure();
      irRef.current = makeIr(ctx, rev);
      const evs = plan();
      if (!evs.length) throw new Error('nothing was placed: raise the density or the number of layers');
      const end = exact ? seconds : Math.max(...evs.map((e) => e.t + e.dur)) + tailOf() + 0.2;
      const out = await render(evs, end, true, exact ? Math.min(endFade, seconds / 2) : 0);
      // bring the whole piece to a safe level
      let pk = 0;
      for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i])); }
      const k = pk > 0 ? 0.89 / pk : 1;
      for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; }
      setEvents(evs.map((e) => ({ ...e, gain: e.gain * k })));
      setPiece(out);
      setMsg({ text: `composed ${planStat.current.objects} sound objects (attack → body → ending) and ${planStat.current.single} single sounds, ${evs.length} sounds in all, over ${mmss(out.duration, 1)}${exact ? ' (the length you set)' : ` (you set ${mmss(seconds)})`} from ${pool.length} sounds` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'composing failed', error: true });
    }
    setBusy(null);
  };

  /** new sound objects, not time clusters: an attack, then continuations, then an ending, joined with a short crossfade and saved to the library */
  const buildObjects = async () => {
    const atk = pool.filter((o) => o.role === 'attack');
    if (!atk.length) { setMsg({ text: 'no attacks in the pool: drop a Clatter export with its sounds.csv, or sounds that start abruptly', error: true }); return; }
    setBusy('building objects…');
    try {
      const ctx = await engine.ensure();
      const sr = ctx.sampleRate;
      const r = rng(seed * 104729 + 7);
      const x = overlapMs / 1000;
      let bag: Obj[] = [];
      for (let k = 0; k < nObjects; k++) {
        setBusy(`building object ${k + 1} / ${nObjects}`);
        if (!bag.length) bag = [...atk].sort(() => r() - 0.5);
        const first = bag.pop()!;
        const parts = partsFor(r, pool, first, maxCont, coherent);
        let tp = 0;
        const placed = parts.map((o) => {
          const d = maxObj > 0 ? Math.min(o.buf.duration, maxObj) : o.buf.duration;
          const e = { o, t: tp, d };
          tp += d - Math.min(x, d * 0.5);
          return e;
        });
        const total = Math.max(...placed.map((q) => q.t + q.d));
        const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil((total + 0.05) * sr)), sr);
        placed.forEach((q, i) => {
          const s0 = oc.createBufferSource();
          s0.buffer = q.o.buf;
          const g = oc.createGain();
          const fi = i === 0 ? 0.002 : Math.min(x, q.d * 0.5);
          const fo = i === placed.length - 1 ? Math.min(0.03, q.d / 3) : Math.min(x, q.d * 0.5);
          const lvl = Math.min(Math.pow(10, -20 / 20) / Math.max(1e-6, q.o.rms), 0.9 / Math.max(1e-6, q.o.peak));
          g.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
          g.gain.setValueAtTime(0, q.t);
          g.gain.linearRampToValueAtTime(lvl, q.t + fi);
          g.gain.setValueAtTime(lvl, q.t + Math.max(fi, q.d - fo));
          g.gain.linearRampToValueAtTime(0, q.t + q.d);
          s0.connect(g).connect(oc.destination);
          s0.start(q.t, 0, q.d);
        });
        const out = await oc.startRendering();
        let pk = 0;
        for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i])); }
        const kk = pk > 0 ? 0.89 / pk : 1;
        const ch = [0, 1].map((c) => { const d = out.getChannelData(c).slice(); for (let i = 0; i < d.length; i++) d[i] *= kk; return d; });
        const parents = [...new Set(parts.map((o) => o.srcId).filter((id): id is string => !!id && sounds.some((q) => q.id === id)))];
        await addRendered({
          channels: ch, sampleRate: sr, name: `obj_${first.fam ?? 'mix'}_${String(k + 1).padStart(2, '0')}`, parents, kind: 'OBJ',
          tags: first.fam ? [`family:${first.fam}`] : [],
          recipe: [{ module: 'Auto objects', params: { parts: parts.map((o) => `${o.role}: ${o.name}`).join(' + '), seed, crossfade_ms: overlapMs } }],
        });
      }
      useApp.getState().setLibraryTab('OBJ');
      setMsg({ text: `saved ${nObjects} new sound objects to the library (OBJ)` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'building failed', error: true });
    }
    setBusy(null);
  };

  /** the dropped sounds go into the library as they are, each marked attack / continuation / ending, so Build can use them */
  const saveParts = async () => {
    const mine = pool.filter((o) => o.dropped && o.role);
    if (!mine.length) { setMsg({ text: 'no dropped sounds with a role to save', error: true }); return; }
    setBusy('saving parts…');
    try {
      for (const o of mine) {
        const ch = Array.from({ length: o.buf.numberOfChannels }, (_, c) => o.buf.getChannelData(c).slice());
        const s0 = await addRendered({
          channels: ch, sampleRate: o.buf.sampleRate, name: o.name, kind: 'OBJ', tags: o.fam ? [`family:${o.fam}`] : [],
          parents: o.srcId && sounds.some((q) => q.id === o.srcId) ? [o.srcId] : [],
          recipe: [{ module: 'Clatter export', params: { role: o.role ?? '', event: o.eid ?? '', relation: o.rel ?? '' } }],
        });
        useApp.getState().updateSound(s0.id, { phaseRole: o.role });
      }
      useApp.getState().setLibraryTab('OBJ');
      setMsg({ text: `saved ${mine.length} sounds to the library, each marked attack / continuation / ending` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'saving failed', error: true });
    }
    setBusy(null);
  };

  const stop = () => {
    try { src.current?.stop(); } catch { /* not started */ }
    src.current = null;
    setPlaying(false);
  };
  const play = async () => {
    if (!piece) return;
    stop();
    const ctx = await engine.ensure();
    const s = ctx.createBufferSource();
    s.buffer = piece;
    s.connect(engine.input ?? ctx.destination);
    s.onended = () => { if (src.current === s) { src.current = null; setPlaying(false); } };
    s.start();
    src.current = s;
    setPlaying(true);
  };
  useEffect(() => {
    const kd = (e: KeyboardEvent) => { if (e.key === 'Escape') stop(); };
    window.addEventListener('keydown', kd);
    return () => { window.removeEventListener('keydown', kd); stop(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const saveToLibrary = async () => {
    if (!piece) return;
    const ch = [piece.getChannelData(0), piece.getChannelData(1)];
    const s = await addRendered({ channels: ch, sampleRate: piece.sampleRate, name: 'auto_piece', parents: [], kind: 'OBJ', recipe: [{ module: 'Auto compose', params: { seed, seconds, density, form, sounds: pool.length } }] });
    useApp.getState().setLibraryTab('OBJ');
    setMsg({ text: `saved ${s.name} to the library (OBJ)` });
  };

  const exportTracks = async () => {
    if (!events.length) return;
    setBusy('exporting…');
    try {
      const ctx = await engine.ensure();
      const sr = ctx.sampleRate;
      const end = piece?.duration ?? Math.max(...events.map((e) => e.t + e.dur)) + tailOf() + 0.2;
      const files: { name: string; data: Uint8Array }[] = [];
      const csv = ['file,start_s,source,rate,reversed,reverb_pct'];
      const wav = async (b: AudioBuffer, title: string) => new Uint8Array(await encodeWav([b.getChannelData(0), b.getChannelData(1)], sr, [], { bits, info: { INAM: title, ISFT: 'unPOINT' } }).arrayBuffer());
      const clean = (n: string) => n.replace(/[^\w-]+/g, '_').slice(0, 40);
      const sorted = [...events].sort((a, b) => a.t - b.t);
      if (exportMode === 'each') {
        for (let i = 0; i < sorted.length; i++) {
          setBusy(`rendering ${i + 1} / ${sorted.length}`);
          const e = sorted[i];
          const b = await render([{ ...e, t: 0 }], e.dur + tailOf() + 0.1);
          const name = `${String(i + 1).padStart(3, '0')}_t${e.t.toFixed(3)}s_${clean(e.obj.name)}.wav`;
          files.push({ name, data: await wav(b, name) });
          csv.push(`${name},${e.t.toFixed(3)},${e.obj.name},${e.rate.toFixed(3)},${e.reverse},${Math.round(e.wet * 100)}`);
        }
      } else {
        const tracks: { free: number; items: Ev[] }[] = [];
        for (const e of sorted) {
          let tr = tracks.find((k) => k.free <= e.t);
          if (!tr) { if (tracks.length < maxTracks) { tr = { free: 0, items: [] }; tracks.push(tr); } else tr = tracks.reduce((m, k) => (k.free < m.free ? k : m)); }
          tr.items.push(e);
          tr.free = Math.max(tr.free, e.t + e.dur + tailOf());
        }
        for (let i = 0; i < tracks.length; i++) {
          setBusy(`rendering track ${i + 1} / ${tracks.length}`);
          const name = `track_${String(i + 1).padStart(2, '0')}.wav`;
          files.push({ name, data: await wav(await render(tracks[i].items, end, true, exact ? Math.min(endFade, seconds / 2) : 0), name) });
          for (const e of tracks[i].items) csv.push(`${name},${e.t.toFixed(3)},${e.obj.name},${e.rate.toFixed(3)},${e.reverse},${Math.round(e.wet * 100)}`);
        }
      }
      files.push({ name: 'objects.csv', data: new TextEncoder().encode(csv.join('\n')) });
      save(makeZip(files), exportMode === 'each' ? 'auto_objects.zip' : 'auto_tracks.zip');
      setMsg({ text: `exported ${files.length - 1} files` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'export failed', error: true });
    }
    setBusy(null);
  };

  const main = (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {modeSwitch}
        <Button primary disabled={!!busy || !pool.length} onClick={compose}>{busy ?? '⚄ Compose'}</Button>
        <Button disabled={!piece} active={playing} onClick={() => (playing ? stop() : void play())}>{playing ? '■ Stop' : '▶ Play'}</Button>
        <Button disabled={!piece} onClick={() => void saveToLibrary()}>Save piece to library</Button>
      </div>
      {loading && <div style={{ fontSize: 13 }}>{loading}</div>}
      {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void filesOf(e.dataTransfer).then(loadFiles); }}
        style={{ border: `2px dashed ${over ? 'var(--accent)' : 'var(--line-strong)'}`, padding: 28, textAlign: 'center', background: over ? '#0a1a12' : '#0a0a0a' }}
      >
        <div style={{ fontSize: 15, marginBottom: 8 }}>Drop a folder of sound objects here, or a Clatter export .zip</div>
        <div className="label" style={{ textTransform: 'none', letterSpacing: 0, marginBottom: 10 }}>{pool.length ? `${pool.length} sounds in the pool` : 'subfolders are read too'}</div>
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
      </div>
      <Panel title={`Pool · ${pool.length} sounds`} aside={<Button small onClick={() => setPool([])}>Clear</Button>}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Button small active={trimOn} onClick={() => setTrimOn(!trimOn)} title="cuts the silence off both ends of every sound as it is added to the pool (the files themselves are not changed)">{trimOn ? 'trim silence: on' : 'trim silence: off'}</Button>
          {trimOn && <Slider label="Silence is quieter than" value={trimDb} min={-90} max={-30} step={1} format={(v) => `${v} dB below the peak`} onChange={setTrimDb} />}
          <Button small disabled={!pool.length} onClick={() => { const before = pool.reduce((a, o) => a + o.buf.duration, 0); const next = pool.map((o) => { const buf = trimSilence(o.buf, trimDb); return buf === o.buf ? o : { ...o, buf, rev: undefined, ...measure(buf) }; }); setPool(next); setMsg({ text: `trimmed the pool: ${before.toFixed(1)} s → ${next.reduce((a, o) => a + o.buf.duration, 0).toFixed(1)} s` }); }}>trim the pool now</Button>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button small onClick={() => void fromLibrary(sounds.filter((s) => s.kind === 'OBJ').map((s) => s.id))}>+ all sound objects in the library ({sounds.filter((s) => s.kind === 'OBJ').length})</Button>
          <Button small disabled={!selectedId} onClick={() => selectedId && void fromLibrary([selectedId])}>+ the selected library sound</Button>
          <Button small onClick={() => void fromLibrary(sounds.map((s) => s.id))}>+ the whole library</Button>
        </div>
        <div style={{ maxHeight: 90, overflow: 'auto', fontSize: 12, lineHeight: 1.5 }}>{pool.map((p) => `${p.role ? `[${p.role[0].toUpperCase()}] ` : ''}${p.name}`).join(' · ') || 'empty'}</div>
      </Panel>
      <Panel title="Attack · continuation · ending" aside={<span className="label">{ROLES.map(([k, l]) => `${pool.filter((o) => o.role === k).length} ${l}`).join(' · ')}</span>}>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
          Drop a Clatter export folder together with its sounds.csv: the csv carries each sound's measurements (how abrupt its start is, where its weight falls, whether it dies away), and Compose reads from them whether it is an attack, a continuation or an ending. Without a csv the audio is measured directly. It also reads each sound's family and the event it descends from. [A] [C] [E] in the list above show the result.
        </span>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Button small active={phrases} onClick={() => setPhrases(!phrases)} title="Compose then places phrases: an attack followed by continuations and an ending">{phrases ? 'Compose in phrases: on' : 'Compose in phrases: off'}</Button>
          <Button small active={coherent} onClick={() => setCoherent(!coherent)} title="parts that descend from, or share the source or family of, the attack are chosen first">{coherent ? 'keep parts related' : 'parts at random'}</Button>
        </div>
        <Slider label="Most continuations after an attack" value={maxCont} min={0} max={4} step={1} onChange={setMaxCont} />
        <Slider label="Crossfade between the parts" value={overlapMs} min={5} max={1500} step={5} format={(v) => `${v} ms`} onChange={setOverlapMs} />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Slider label="New objects to build" value={nObjects} min={1} max={60} step={1} onChange={setNObjects} />
          <Button disabled={!!busy || !pool.some((o) => o.role === 'attack')} onClick={() => void buildObjects()}>Build new sound objects → library</Button>
          <Button small disabled={!!busy || !pool.some((o) => o.dropped && o.role)} onClick={() => void saveParts()} title="so that the Build tab can use them by role">Save the parts to the library, marked by role</Button>
        </div>
      </Panel>
      <Panel title="Form">
        <Slider label="Length of the piece" value={Math.min(seconds, 1800)} min={10} max={1800} step={1} format={() => mmss(seconds)} onChange={setSeconds} />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="label">Exact length</span>
          <input type="number" min={0} max={120} value={Math.floor(seconds / 60)} onChange={(e) => setSeconds(Math.max(5, Math.min(7200, (Number(e.target.value) || 0) * 60 + (seconds % 60))))} style={{ width: 64, background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '4px 8px' }} />
          <span className="label">min</span>
          <input type="number" min={0} max={59} value={seconds % 60} onChange={(e) => setSeconds(Math.max(5, Math.min(7200, Math.floor(seconds / 60) * 60 + Math.max(0, Math.min(59, Number(e.target.value) || 0)))))} style={{ width: 64, background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '4px 8px' }} />
          <span className="label">s</span>
          <Button small active={exact} onClick={() => setExact(!exact)} title="on: the rendered piece is exactly this long, and what still sounds at the end fades out. off: the piece ends when its last sound and reverb have died away, which can be longer">{exact ? 'ends exactly on this length' : 'ends when the last sound dies'}</Button>
        </div>
        {exact && <Slider label="Fade-out over the last" value={endFade} min={0.05} max={20} step={0.05} format={(v) => `${v.toFixed(2)} s`} onChange={setEndFade} />}
        <Slider label="Density (objects per second at the busiest)" value={density} min={0.05} max={4} step={0.05} format={(v) => `${v.toFixed(2)}/s`} onChange={setDensity} />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {FORMS.map(([k, label, hint]) => <Button key={k} small active={form === k} title={hint} onClick={() => setForm(k)}>{label}</Button>)}
        </div>
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{FORMS.find((f) => f[0] === form)?.[2]}</span>
        <Slider label="Most objects sounding at once" value={layers} min={1} max={24} step={1} onChange={setLayers} />
        <Slider label="Longest an object may sound (0 = whole)" value={maxObj} min={0} max={60} step={1} format={(v) => (v === 0 ? 'whole' : `${v} s`)} onChange={setMaxObj} />
        <Slider label="Fade in and out of each object" value={fadeMs} min={5} max={2000} step={5} format={(v) => `${v} ms`} onChange={setFadeMs} />
      </Panel>
      <Panel title="Random choices for every object">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button small active={pitchOn} onClick={() => setPitchOn(!pitchOn)}>{pitchOn ? 'random pitch on' : 'random pitch off'}</Button>
          <Button small active={matchLevel} onClick={() => setMatchLevel(!matchLevel)}>{matchLevel ? 'levels matched' : 'levels as they are'}</Button>
        </div>
        <Slider label="Pitch range" value={pitch} min={0} max={36} step={0.5} format={(v) => `±${v} st`} onChange={setPitch} />
        <Slider label="Dynamics: turned down by up to" value={tame} min={0} max={36} step={1} format={(v) => `−${v} dB`} onChange={setTame} />
        <Slider label="Share that travel across the stereo field" value={panMove} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setPanMove} />
        <Slider label="Stereo width" value={width} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setWidth} />
        <Slider label="Share played backwards" value={reverseP} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setReverseP} />
        <Slider label="Reverb amount: minimum" value={revMin} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => { setRevMin(v); if (v > revMax) setRevMax(v); }} />
        <Slider label="Reverb amount: maximum" value={revMax} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => { setRevMax(v); if (v < revMin) setRevMin(v); }} />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="label">Reverb</span>
          {REV_PRESETS.map(([name, v]) => <Button key={name} small onClick={() => setRev({ ...REV0, ...v })}>{name}</Button>)}
        </div>
        <Slider label="Reverb time" value={rev.time} min={0.3} max={12} step={0.1} format={(v) => `${v} s`} onChange={(v) => setRev({ ...rev, time: v })} />
        <Slider label="Reverb high cut" value={rev.highCut} min={1000} max={20000} step={100} format={(v) => `${v} Hz`} onChange={(v) => setRev({ ...rev, highCut: v })} />
      </Panel>
      <Panel title="Seed" aside={<span className="label">same seed, same settings, same piece</span>}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Slider label="Seed" value={seed} min={1} max={999} step={1} onChange={setSeed} />
          <Button small onClick={() => setSeed(1 + Math.floor(Math.random() * 998))}>new random seed</Button>
        </div>
      </Panel>
      <Panel title="Export for a DAW" aside={<span className="label">{events.length} objects in the last piece</span>}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button small active={exportMode === 'tracks'} onClick={() => setExportMode('tracks')}>objects packed on tracks, aligned</Button>
          <Button small active={exportMode === 'each'} onClick={() => setExportMode('each')}>one file per object</Button>
          {([16, 24, 32] as const).map((b) => <Button key={b} small active={bits === b} onClick={() => setBits(b)}>{b === 32 ? '32 float' : `${b} bit`}</Button>)}
        </div>
        {exportMode === 'tracks' && <Slider label="Most tracks" value={maxTracks} min={1} max={64} step={1} onChange={setMaxTracks} />}
        <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
          {exportMode === 'tracks' ? 'Objects that do not overlap share a track; every track is a full-length stereo .wav starting at zero, so they line up when dropped at the start of a DAW project.' : 'Every object is its own stereo .wav with its start time in the name (001_t12.340s_name.wav).'} An objects.csv lists each object.
        </span>
        <Button disabled={!!busy || !events.length} onClick={() => void exportTracks()}>⤓ Export separated tracks (zip)</Button>
      </Panel>
    </>
  );
  return <ScreenFrame title="Compose" subtitle="drop a folder · the app composes at random" main={main} />;
}
