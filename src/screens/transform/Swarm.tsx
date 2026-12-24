/**
 * Swarm freezer: a frozen sound played by two layers at once. Up to 256 loops cut from a selection (after Givre) and
 * up to 16 grain heads that scatter short grains from inside it (after Essaim). Any value can be agitated, in four
 * groups of speed and amount, and sixteen memories can be recalled with a glide or morphed between.
 * All the audio is in /swarm-worklet.js; this page sends it state and draws what it sends back.
 */
import { useEffect, useRef, useState } from 'react';
import { getBuffer } from '../../audio/buffers';
import { engine } from '../../audio/engine';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel } from '../../components/ui';
import { addRendered } from '../../lib/ingest';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';

const VERSION = 1;
const loaded = new WeakSet<AudioContext>();
const KEY = 'unpoint.swarm.v1';

type PKey = 'begin' | 'end' | 'center' | 'width' | 'loops' | 'pitch' | 'offset' | 'rp' | 'rd' | 'stereo' | 'gdur' | 'gdens' | 'gscat' | 'gpitch' | 'gfade' | 'gslant' | 'layer';
type Sec = 'sel' | 'loop' | 'grain' | 'mix';
interface PV { n: number; on: boolean; g: number }
interface Group { amp: number; spd: number; ease: number; jit: number }
interface Head { x: number; y: number; g: number }
interface St { p: Record<PKey, PV>; groups: Group[]; run: boolean; poly: boolean; follow: boolean; out: number; heads: Head[] }
interface Viz { f: number[]; g: number[]; n: Partial<Record<PKey, number>>; mode: string; rn: number; done: boolean; frozen: boolean; secs: number; pk: Float32Array; newPk: boolean; hl: number[]; ol: number }

const PARAMS: [PKey, string, number, Sec][] = [
  ['begin', 'Begin', 0.1, 'sel'], ['end', 'End', 0.2, 'sel'], ['center', 'Centre', 0.15, 'sel'], ['width', 'Width', 0.46, 'sel'],
  ['loops', 'Loops', 0.5, 'loop'], ['pitch', 'Pitch', 2 / 3, 'loop'], ['offset', 'Pitch offset per loop', 0.5, 'loop'], ['rp', 'Random pitch', 0, 'loop'], ['rd', 'Random length', 0.35, 'loop'], ['stereo', 'Mono to stereo', 0.9, 'loop'],
  ['gdur', 'Grain length', 0.62, 'grain'], ['gdens', 'Grain density (grains per length)', 1 / 3, 'grain'], ['gscat', 'Scatter around the head', 0.2, 'grain'], ['gpitch', 'Grain pitch', 0.5, 'grain'], ['gfade', 'Grain fade', 1, 'grain'], ['gslant', 'Fade slant', 0.5, 'grain'],
  ['layer', 'Loops ↔ grains', 0.5, 'mix'],
];
const REG: PKey[] = ['begin', 'end', 'center', 'width'];
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const sg = (x: number, d: number) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d);
const pc = (x: number) => `${Math.round(x * 100)} %`;
const ms = (v: number) => (v < 10 ? `${v.toFixed(1)} ms` : v < 1000 ? `${v.toFixed(0)} ms` : `${(v / 1000).toFixed(2)} s`);
const secsOf = (n: number) => 60 * n * n * n;

function show(k: PKey, n: number, dur: number): string {
  switch (k) {
    case 'begin': case 'end': case 'center': return `${(n * dur).toFixed(2)} s`;
    case 'width': return ms(n * n * n * dur * 1000);
    case 'pitch': return `${sg(n * 72 - 48, 1)} st`;
    case 'offset': { const x = n * 2 - 1; const v = x * x * x * 2; return `${sg(v, Math.abs(v) < 0.1 && v ? 3 : 2)} st`; }
    case 'rp': return n ? `±${(n * n * 24).toFixed(1)} st` : '0';
    case 'rd': return n ? `±${(n * n * 400).toFixed(0)} ms` : '0';
    case 'loops': return String(Math.round(2 * Math.pow(128, n)));
    case 'gdur': return ms(Math.pow(2000, n));
    case 'gdens': return `${(0.5 * Math.pow(2, n * 6)).toFixed(1)} ×`;
    case 'gpitch': return `${sg(n * 48 - 24, 1)} st`;
    case 'layer': return n < 0.02 ? 'loops only' : n > 0.98 ? 'grains only' : `${Math.round((1 - n) * 100)} / ${Math.round(n * 100)}`;
    default: return pc(n);
  }
}

const mk = (o: Partial<Record<PKey, number>> = {}, a: Partial<Record<PKey, number>> = {}, heads?: [number, number, number?][], extra: Partial<St> = {}): St => ({
  p: Object.fromEntries(PARAMS.map(([k, , d]) => [k, { n: o[k] ?? d, on: k in a, g: a[k] ?? 0 }])) as Record<PKey, PV>,
  groups: [{ amp: 0.4, spd: 0.4, ease: 0, jit: 0.3 }, { amp: 0.25, spd: 0.2, ease: 0, jit: 0.3 }, { amp: 0.6, spd: 0.6, ease: 0.3, jit: 0.5 }, { amp: 0.9, spd: 0.1, ease: -0.3, jit: 0.2 }],
  run: true, poly: true, follow: true, out: -3,
  heads: (heads ?? [[0.2, 0], [0.5, 7, -3], [0.8, -12, -3]]).map(([x, y, g]) => ({ x, y, g: g ?? 0 })),
  ...extra,
});
const reg = (s: St) => {
  const b = s.p.begin.n, e = s.p.end.n;
  s.p.center.n = (b + e) / 2;
  s.p.width.n = Math.cbrt(Math.max(0, e - b));
  return s;
};
const FACT: St[] = [
  mk({ begin: 0.255, end: 0.3 }, { center: 0 }),
  mk({ begin: 0.02, end: 0.026, rd: 0.25, loops: 0.65 }),
  mk({ begin: 0.3, end: 0.45, offset: 0.63, loops: 0.6 }),
  mk({ begin: 0.1, end: 0.6, rd: 1, loops: 0.75 }),
  mk({ begin: 0.51, end: 0.53, rp: 0.72, loops: 0.7, rd: 0.4 }, { center: 1 }),
  mk({ begin: 0.2, end: 0.5, layer: 1, gdur: 0.55, gscat: 0.5 }, { gscat: 0, gpitch: 1 }, [[0.1, 0], [0.3, 7], [0.5, -12], [0.7, 12, -6], [0.9, 0], [0.4, -5]]),
  mk({ begin: 0.3, end: 0.31, layer: 0.8, gdur: 0.4, gscat: 0.05 }, { gdur: 2 }, [[0.5, 0], [0.5, 12, -6], [0.5, -12, -6]]),
  mk({ begin: 0.1, end: 0.4, layer: 0.5, loops: 0.4, gdur: 0.7, gscat: 0.6 }, { width: 0, gscat: 3 }, [[0.2, 0], [0.8, 5]]),
  mk({ begin: 0.4, end: 0.8, layer: 0.15, loops: 0.8, gdur: 0.3, gfade: 0.5 }, { loops: 1 }, [[0.3, 12], [0.7, 19, -6]]),
  mk({ begin: 0.05, end: 0.07, layer: 1, gdur: 0.2, gscat: 0.9, gfade: 0.6 }, { gscat: 3, gdur: 2 }, [[0.5, 0], [0.5, 7], [0.5, 12], [0.5, -5], [0.5, -12]]),
  ...Array.from({ length: 4 }, () => mk()),
].map(reg);

/** a level as a share of a meter that runs from −60 dB to 0 dB */
const meterPc = (x: number) => `${Math.round(clamp((20 * Math.log10(x + 1e-6) + 60) / 60, 0, 1) * 100)}%`;
const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o));
const valid = (o: St | null | undefined): o is St => !!o && !!o.p && PARAMS.every(([k]) => o.p[k] && isFinite(o.p[k].n) && o.p[k].g >= 0 && o.p[k].g < 4) && Array.isArray(o.groups) && o.groups.length === 4 && Array.isArray(o.heads) && o.heads.length > 0 && o.heads.length <= 16;

const W = 1200;
const H = 340;
const R = 18;
const BAND = 26; // space under the waveform for the time marks

/** what a voice remembers: its settings and memories, kept per voice (the first voice also reads the old single-instrument save) */
function readVoice(id: string): { S?: St; mem?: St[] } | null {
  try { return JSON.parse(localStorage.getItem(`${KEY}.${id}`) ?? (id === 'v1' ? localStorage.getItem(KEY) : null) ?? 'null'); } catch { return null; }
}

interface VoiceProps { id: string; active: boolean; audible: boolean; srcId: string | null; onPlay: () => void }

/** one voice of the choir: its own frozen sound, selection, loops, grain heads, agitation and memories */
function SwarmVoice({ id, active, audible, srcId, onPlay }: VoiceProps) {
  const playing = audible;
  const sound = useApp((s) => s.sounds.find((x) => x.id === srcId));
  const [S, setS] = useState<St>(() => {
    try { const o = readVoice(id); if (valid(o?.S)) return o.S as St; } catch { /* first visit */ }
    return clone(FACT[0]);
  });
  const [mem, setMem] = useState<St[]>(() => {
    try { const o = readVoice(id); if (Array.isArray(o?.mem) && o.mem.length === 14 && o.mem.every(valid)) return o.mem as St[]; } catch { /* first visit */ }
    return clone(FACT);
  });
  const [glide, setGlide] = useState(0.3);
  const [cur, setCur] = useState(0);
  const [store, setStore] = useState(false);
  const [G, setG] = useState(0);
  const [sel, setSel] = useState(0);
  const [mixA, setMixA] = useState(0);
  const [mixB, setMixB] = useState(1);
  const [mixX, setMixX] = useState(0);
  const [ready, setReady] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const [mode, setMode] = useState('idle');
  const [secs, setSecs] = useState(0);
  const [live, setLive] = useState<Partial<Record<PKey, number>> | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  const SR = useRef(S);
  const node = useRef<AudioWorkletNode | null>(null);
  const mic = useRef<{ st: MediaStream; src: MediaStreamAudioSourceNode } | null>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const V = useRef<Viz | null>(null);
  const undo = useRef<string[]>([]);
  const T = useRef<{ from: Partial<Record<PKey, number>>; to: Partial<Record<PKey, number>>; t0: number; d: number } | null>(null);
  const drag = useRef<null | { head: number } | { k: 'begin' | 'end' } | { x: number; y: number; c: number; w: number }>(null);
  const lastLive = useRef(0);
  const dur = secs > 0 ? secs : 5;
  const minw = 0.002 / Math.max(0.05, dur);

  const say = (text: string, error = false) => setMsg(text ? { text, error } : null);
  const post = (m: object) => node.current?.port.postMessage(m);
  const commit = (n: St) => {
    SR.current = n;
    setS(n);
    post({ t: 'state', s: n });
  };
  const mark = () => {
    undo.current.push(JSON.stringify(SR.current));
    if (undo.current.length > 60) undo.current.shift();
    setCanUndo(true);
  };
  const edit = (fn: (d: St) => void, doMark = true) => {
    if (doMark) mark();
    const d = clone(SR.current);
    fn(d);
    commit(d);
  };
  const doUndo = () => {
    const u = undo.current.pop();
    setCanUndo(undo.current.length > 0);
    if (u) { T.current = null; commit(JSON.parse(u) as St); }
  };

  // selection edits keep begin, end, centre and width in step
  const setV = (d: St, k: PKey, n: number) => {
    n = clamp(n, 0, 1);
    const b = d.p.begin.n, e = d.p.end.n;
    const span = (bb: number, w: number) => { w = clamp(w, minw, 1); bb = clamp(bb, 0, 1 - w); d.p.begin.n = bb; d.p.end.n = bb + w; reg(d); };
    if (T.current) for (const j of REG.includes(k) ? REG : [k]) { delete T.current.to[j]; }
    if (k === 'begin') { const x = Math.min(n, e - minw); span(x, e - x); }
    else if (k === 'end') span(b, Math.max(n, b + minw) - b);
    else if (k === 'center') span(n - (e - b) / 2, e - b);
    else if (k === 'width') { const w = Math.max(minw, n * n * n); span((b + e) / 2 - w / 2, w); }
    else d.p[k].n = n;
  };

  // ---------------------------------------------------------------- the audio node
  useEffect(() => {
    let dead = false;
    void (async () => {
      const ctx = await engine.ensure();
      if (!loaded.has(ctx)) { await ctx.audioWorklet.addModule(`/swarm-worklet.js?v=${VERSION}`); loaded.add(ctx); }
      if (dead) return;
      const n = new AudioWorkletNode(ctx, 'swarm-processor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      n.port.onmessage = (e: MessageEvent<Viz>) => {
        const m = e.data;
        V.current = m;
        setFrozen(m.frozen);
        setMode(m.mode);
        setSecs((s) => (Math.abs(s - m.secs) > 1e-6 ? m.secs : s));
        if (m.done) { closeMic(); setStore(false); say('Recorded and frozen.'); }
        const t = performance.now();
        if (t - lastLive.current > 80) { lastLive.current = t; setLive(m.n); }
      };
      n.connect(engine.input ?? ctx.destination);
      node.current = n;
      n.port.postMessage({ t: 'state', s: SR.current });
      setReady(true);
    })();
    return () => {
      dead = true;
      closeMic();
      node.current?.port.postMessage({ t: 'play', on: false });
      node.current?.disconnect();
      node.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the selected library sound is frozen as soon as it is chosen
  useEffect(() => {
    if (!ready || !sound) return;
    let dead = false;
    void getBuffer(sound.id).then((b) => {
      if (dead || !b || !node.current) return;
      const l = b.getChannelData(0).slice();
      const r = b.numberOfChannels > 1 ? b.getChannelData(1).slice() : l;
      closeMic();
      node.current.port.postMessage({ t: 'load', l, r, rate: b.sampleRate });
      say(`${sound.name} is frozen${b.duration > 120 ? ' (the first two minutes)' : ''}.`);
    });
    return () => { dead = true; };
  }, [sound?.id, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { post({ t: 'play', on: playing }); }, [playing, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // remember the settings
  useEffect(() => {
    const id = window.setTimeout(() => { try { localStorage.setItem(`${KEY}.${id}`, JSON.stringify({ S, mem })); } catch { /* storage full */ } }, 250);
    return () => window.clearTimeout(id);
  }, [S, mem, id]);

  // glide towards a recalled memory
  useEffect(() => {
    const id = window.setInterval(() => {
      const t = T.current;
      if (!t) return;
      const u = t.d ? clamp((performance.now() - t.t0) / t.d, 0, 1) : 1;
      const d = clone(SR.current);
      for (const k in t.to) { const key = k as PKey; d.p[key].n = (t.from[key] ?? 0) + ((t.to[key] ?? 0) - (t.from[key] ?? 0)) * u; }
      reg(d);
      if (u >= 1) T.current = null;
      commit(d);
    }, 25);
    return () => window.clearInterval(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- input
  function closeMic() {
    const m = mic.current;
    if (!m) return;
    m.src.disconnect();
    m.st.getTracks().forEach((t) => t.stop());
    mic.current = null;
  }
  const openMic = async () => {
    if (!node.current) throw new Error('audio is still starting');
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('none');
    const ctx = await engine.ensure();
    const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const src = ctx.createMediaStreamSource(st);
    src.connect(node.current);
    mic.current = { st, src };
  };
  const input = async (m: 'take' | 'live') => {
    if (mode !== 'idle') {
      post({ t: 'stop' });
      closeMic();
      say(mode === 'take' ? 'Recorded and frozen.' : 'Live input is off.');
      if (mode === m) return;
    }
    try { await openMic(); } catch { say('The microphone is not available here. If you just allowed it, press the button again. Otherwise select a sound in the library.', true); return; }
    post({ t: 'rec', mode: m });
    if (m === 'take') say('Recording, up to one minute. Press again to stop and freeze.');
    else { if (!playing) onPlay(); say('You hear the microphone, so use headphones. Press Freeze to catch the last 12 seconds.'); }
  };
  const freezeToggle = () => {
    if (!frozen && !playing) onPlay();
    post({ t: 'freeze', on: !frozen });
    say(frozen ? 'Thawed. Press Freeze to catch a moment.' : '');
  };

  // ---------------------------------------------------------------- memories
  const recall = (i: number) => {
    if (store) {
      if (i > 13) { say('15 and 16 are always random. Pick 1 to 14.'); return; }
      const m = [...mem];
      m[i] = clone(SR.current);
      setMem(m);
      setStore(false);
      setCur(i);
      say(`Stored in memory ${i + 1}.`);
      return;
    }
    mark();
    setCur(i);
    const m = i === 14 ? nudge(false) : i === 15 ? nudge(true) : clone(mem[i]);
    const from: Partial<Record<PKey, number>> = {}, to: Partial<Record<PKey, number>> = {};
    const d = clone(SR.current);
    for (const [k] of PARAMS) { from[k] = d.p[k].n; to[k] = m.p[k].n; d.p[k].on = m.p[k].on; d.p[k].g = m.p[k].g; }
    d.groups = m.groups;
    d.heads = m.heads;
    d.poly = m.poly;
    d.follow = m.follow;
    setSel(0);
    T.current = { from, to, t0: performance.now(), d: Math.pow(glide, 2) * 10000 };
    commit(d);
  };
  const nudge = (wild: boolean): St => {
    const o = clone(SR.current);
    const r = Math.random;
    for (const [k] of PARAMS) {
      if (k === 'layer' || k === 'loops') continue;
      const x = r();
      if (wild) {
        o.p[k].n = k === 'pitch' ? [1 / 3, 0.5, 2 / 3, 2 / 3, 2 / 3, 5 / 6][(x * 6) | 0] : k === 'offset' ? 0.5 + (x - 0.5) * 0.4 : k === 'rp' ? (x < 0.6 ? 0 : x * 0.6) : x;
        o.p[k].on = r() < 0.4;
        o.p[k].g = (r() * 4) | 0;
      } else if (k !== 'pitch') o.p[k].n = clamp(o.p[k].n + (x - 0.5) * 0.2, 0, 1);
    }
    if (wild) {
      o.p.loops.n = r() * 0.85;
      o.p.layer.n = r();
      const w = Math.max(minw, Math.pow(r(), 3) * 0.5), b = r() * (1 - w);
      o.p.begin.n = b;
      o.p.end.n = b + w;
      o.groups = o.groups.map(() => ({ amp: r(), spd: r() * 0.6, ease: r() * 2 - 1, jit: r() }));
      o.heads = Array.from({ length: 2 + ((r() * 6) | 0) }, () => ({ x: r(), y: [-12, -7, -5, 0, 0, 3, 7, 12][(r() * 8) | 0], g: -r() * 8 }));
    } else {
      const w = clamp((o.p.end.n - o.p.begin.n) * (0.9 + r() * 0.2), minw, 1), b = clamp(o.p.begin.n + (r() - 0.5) * 0.1, 0, 1 - w);
      o.p.begin.n = b;
      o.p.end.n = b + w;
    }
    return reg(o);
  };
  const morph = (u: number) => {
    setMixX(u);
    T.current = null;
    const a = mem[mixA], b = mem[mixB];
    edit((d) => {
      for (const [k] of PARAMS) {
        d.p[k].n = a.p[k].n + (b.p[k].n - a.p[k].n) * u;
        const q = (u < 0.5 ? a : b).p[k];
        d.p[k].on = q.on;
        d.p[k].g = q.g;
      }
      d.groups = a.groups.map((g, i) => ({ amp: g.amp + (b.groups[i].amp - g.amp) * u, spd: g.spd + (b.groups[i].spd - g.spd) * u, ease: g.ease + (b.groups[i].ease - g.ease) * u, jit: g.jit + (b.groups[i].jit - g.jit) * u }));
      d.heads = clone((u < 0.5 ? a : b).heads);
      reg(d);
    }, false);
    setCur(-1);
  };

  // ---------------------------------------------------------------- waveform
  const headN = (h: Head, b: number, e: number) => (SR.current.follow ? b + h.x * (e - b) : h.x);
  const py = (y: number) => (H - BAND) / 2 - (y / 24) * ((H - BAND) / 2 - 14);
  const liveSel = (): [number, number] => {
    const s = SR.current, v = V.current;
    if (v && playing && v.frozen && s.run && (REG.some((k) => s.p[k].on)) && v.n.begin !== undefined && v.n.end !== undefined) return [v.n.begin, v.n.end];
    return [s.p.begin.n, s.p.end.n];
  };

  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const draw = () => {
      raf = window.requestAnimationFrame(draw);
      const c = cv.current, g = c?.getContext('2d');
      if (!c || !g) return;
      const s = SR.current, v = V.current;
      const X = (n: number) => R + n * (W - 2 * R);
      const m = (H - BAND) / 2;
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
      const [b, e] = liveSel();
      const x0 = X(b), x1 = Math.max(x0 + 3, X(e));
      if (v?.frozen) { g.fillStyle = 'rgba(0,255,156,0.16)'; g.fillRect(x0, 0, x1 - x0, H - BAND); g.fillStyle = '#00ff9c'; g.fillRect(x0, 0, 2, H - BAND); g.fillRect(x1 - 2, 0, 2, H - BAND); }
      g.strokeStyle = '#1c1c1c';
      for (const st of [-12, 0, 12]) { const y = py(st); g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.fillStyle = '#555'; g.font = '11px "IBM Plex Mono", monospace'; g.fillText(st ? `${sg(st, 0)} st` : '0', 4, y - 3); }
      const pk = v?.pk;
      if (pk) {
        const bars = Math.floor((W - 2 * R) / 3);
        for (let i = 0; i < bars; i++) {
          const a = Math.floor((i / bars) * pk.length), z = Math.max(a + 1, Math.floor(((i + 1) / bars) * pk.length));
          let p = 0;
          for (let j = a; j < z; j++) p = Math.max(p, pk[j] || 0);
          const x = R + i * 3, y = Math.max(1, Math.min(1, p) * (m - 12));
          g.fillStyle = v?.frozen && x >= x0 - 1 && x <= x1 ? '#8a8a8a' : '#2f2f2f';
          g.fillRect(x, m - y, 2, y * 2);
        }
      }
      if (v?.frozen && playing) {
        g.fillStyle = '#fff';
        v.f.forEach((p, i) => g.fillRect(X(p) - 1, 2 + (i % 40) * 1.2, 2, 6));
        for (let i = 0; i < v.g.length; i += 4) {
          const ev = v.g[i + 2];
          g.fillStyle = `rgba(255,213,138,${0.25 + ev * 0.75})`;
          g.beginPath();
          g.arc(X(v.g[i + 1]), py(clamp(v.g[i + 3], -24, 24)), 2.5 + ev * 4, 0, 7);
          g.fill();
        }
      }
      s.heads.forEach((h, i) => {
        const x = X(headN(h, b, e)), y = py(h.y), r = 9 + ((h.g + 36) / 42) * 5;
        g.fillStyle = '#ff7d54';
        g.beginPath();
        g.arc(x, y, r, 0, 7);
        g.fill();
        if (i === sel) { g.strokeStyle = '#f6eedd'; g.lineWidth = 3; g.beginPath(); g.arc(x, y, r + 4, 0, 7); g.stroke(); g.lineWidth = 1; }
        g.fillStyle = '#2b0e05';
        g.font = '700 12px "IBM Plex Mono", monospace';
        g.textAlign = 'center';
        g.fillText(String(i + 1), x, y + 4);
        g.textAlign = 'left';
      });
      g.fillStyle = '#888';
      g.font = '12px "IBM Plex Mono", monospace';
      const step = dur > 40 ? 10 : dur > 14 ? 2 : 1;
      for (let t = 0; t <= dur; t += step) { const tx = `${t}s`; g.fillText(tx, clamp(X(t / dur) - 8, 4, W - 30), H - 8); }
    };
    raf = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(raf);
  }, [playing, sel, dur, active]); // eslint-disable-line react-hooks/exhaustive-deps

  const at = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const cx = ((e.clientX - r.left) / r.width) * W, cy = ((e.clientY - r.top) / r.height) * H;
    return { cx, cy, x: (cx - R) / (W - 2 * R), css: e.clientY, w: r.width };
  };
  const hitHead = (cx: number, cy: number) => {
    const [b, e] = liveSel();
    let best = -1, bd = 18;
    SR.current.heads.forEach((h, i) => {
      const d = Math.hypot(R + headN(h, b, e) * (W - 2 * R) - cx, py(h.y) - cy);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    mark();
    e.currentTarget.setPointerCapture(e.pointerId);
    const q = at(e), s = SR.current;
    const hi = hitHead(q.cx, q.cy);
    if (hi >= 0) { setSel(hi); drag.current = { head: hi }; return; }
    const b = s.p.begin.n, en = s.p.end.n, tol = 12 / (W - 2 * R) * (W / q.w), wide = (en - b) * (q.w) > 30;
    if (wide && Math.abs(q.x - b) < tol) drag.current = { k: 'begin' };
    else if (wide && Math.abs(q.x - en) < tol) drag.current = { k: 'end' };
    else {
      if (q.x < b - tol || q.x > en + tol) edit((d) => setV(d, 'center', q.x), false);
      drag.current = { x: q.x, y: q.css, c: s.p.center.n, w: s.p.width.n };
    }
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const dr = drag.current;
    const q = at(e);
    if (!dr) { e.currentTarget.style.cursor = hitHead(q.cx, q.cy) >= 0 ? 'grab' : 'crosshair'; return; }
    if ('head' in dr) {
      const [b, en] = [SR.current.p.begin.n, SR.current.p.end.n];
      const y = clamp(((H - BAND) / 2 - q.cy) / ((H - BAND) / 2 - 14) * 24, -24, 24);
      edit((d) => {
        const h = d.heads[dr.head];
        h.x = d.follow ? clamp((q.x - b) / Math.max(1e-6, en - b), 0, 1) : clamp(q.x, 0, 1);
        h.y = Math.round(y * 4) / 4;
      }, false);
    } else if ('k' in dr) edit((d) => setV(d, dr.k, q.x), false);
    else edit((d) => { setV(d, 'width', Math.max(0.055, dr.w + (dr.y - q.css) / 500)); setV(d, 'center', dr.c + q.x - dr.x); }, false);
  };
  const up = () => { drag.current = null; };
  const key = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const d = ({ ArrowLeft: ['center', -1], ArrowRight: ['center', 1], ArrowUp: ['width', 1], ArrowDown: ['width', -1] } as Record<string, [PKey, number]>)[e.key];
    if (d) { e.preventDefault(); edit((x) => setV(x, d[0], x.p[d[0]].n + d[1] * (e.shiftKey ? 0.001 : 0.01)), !e.repeat); }
    else if (e.key === 'n') addHead();
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); delHead(); }
    else if (e.key === ']' || e.key === '[') setSel((x) => (x + (e.key === ']' ? 1 : S.heads.length - 1)) % S.heads.length);
  };
  const addHead = () => {
    if (SR.current.heads.length > 15) { say('16 heads is the limit.'); return; }
    edit((d) => { d.heads.push({ x: 0.1 + Math.random() * 0.8, y: 0, g: -2 }); });
    setSel(SR.current.heads.length - 1);
  };
  const delHead = () => {
    if (SR.current.heads.length < 2) return;
    edit((d) => { d.heads.splice(sel, 1); });
    setSel((x) => Math.max(0, x - 1));
  };

  // ---------------------------------------------------------------- the rows of controls
  const agitateAll = (on: boolean) => edit((d) => { for (const [k] of PARAMS) d.p[k].on = on; if (on) d.run = true; });
  const grp = S.groups[G];
  const moving = (k: PKey) => S.run && playing && frozen && live && live[k] !== undefined && (S.p[k].on || (REG.includes(k) && REG.some((j) => S.p[j].on)));
  const row = (k: PKey, label: string) => {
    const q = S.p[k];
    const shown = moving(k) ? (live?.[k] ?? q.n) : q.n;
    return (
      <div key={k} style={{ display: 'grid', gridTemplateColumns: '170px minmax(0,1fr) 92px 26px 26px', gap: 8, alignItems: 'center', minHeight: 30, borderBottom: '1px solid var(--line-strong)' }}>
        <label htmlFor={`sw-${k}`} style={{ fontSize: 12 }}>{label}</label>
        <input id={`sw-${k}`} type="range" min={0} max={1} step={0.001} value={shown} style={{ accentColor: moving(k) ? '#ff7d54' : '#00ff9c' }}
          onPointerDown={() => mark()}
          onChange={(e) => edit((d) => setV(d, k, +e.target.value), false)}
          onDoubleClick={() => edit((d) => setV(d, k, PARAMS.find((p) => p[0] === k)![2]))} />
        <span style={{ fontSize: 12, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{show(k, shown, dur)}</span>
        <button title="agitate this value" aria-pressed={q.on} onClick={() => edit((d) => { d.p[k].on = !d.p[k].on; })}
          style={{ width: 20, height: 20, borderRadius: '50%', border: '2px solid #ff7d54', background: q.on ? '#ff7d54' : 'transparent', cursor: 'pointer', padding: 0 }} />
        <button title="agitation group (A to D): press to change" onClick={() => { const g = (q.g + 1) % 4; setG(g); edit((d) => { d.p[k].g = g; }); }}
          style={{ width: 22, height: 22, background: 'transparent', color: q.on ? '#ff7d54' : 'var(--fg-dim)', border: '1px solid var(--line-strong)', cursor: 'pointer', fontSize: 11, padding: 0 }}>{'ABCD'[q.g]}</button>
      </div>
    );
  };
  const section = (sec: Sec) => PARAMS.filter((p) => p[3] === sec).map(([k, l]) => row(k, l));
  const small = (label: string, value: number, min: number, max: number, step: number, fmt: string, on: (v: number) => void) => (
    <div style={{ display: 'grid', gridTemplateColumns: '170px minmax(0,1fr) 92px', gap: 8, alignItems: 'center', minHeight: 30 }}>
      <span style={{ fontSize: 12 }}>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} style={{ accentColor: '#00ff9c' }} onPointerDown={() => mark()} onChange={(e) => on(+e.target.value)} />
      <span style={{ fontSize: 12, textAlign: 'right' }}>{fmt}</span>
    </div>
  );
  const spdS = secsOf(grp.spd);

  return (
    <div style={{ display: active ? 'flex' : 'none', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button active={frozen} onClick={freezeToggle} title="hold the sound: a library sound or recording is frozen already; with live input this grabs the last 12 seconds">{frozen ? '❄ Frozen' : '❄ Freeze'}</Button>
            <Button active={mode === 'take'} onClick={() => void input('take')}>{mode === 'take' ? `■ Stop recording (${(V.current?.rn ?? 0) / (engine.context?.sampleRate ?? 48000) | 0} s)` : '● Record input'}</Button>
            <Button active={mode === 'live'} onClick={() => void input('live')}>{mode === 'live' ? 'Stop live input' : 'Live input'}</Button>
            <Button small disabled={!canUndo} onClick={doUndo}>Undo</Button>
            <Button small onClick={() => post({ t: 'phase', rand: false })} title="put every loop back at the start of the selection">Reset phase</Button>
            <Button small onClick={() => post({ t: 'phase', rand: true })} title="scatter the loops through the selection">Random phase</Button>
          </div>
          {!sound && !frozen && <div style={{ color: 'var(--danger)', fontSize: 13 }}>select a sound in the library, or record one, to freeze it</div>}
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.5fr) minmax(340px,1fr)', gap: 16, alignItems: 'start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Drag inside the green selection: sideways to scrub it, up to widen it, down to narrow it. Drag an edge to move only that edge, or press outside to jump there. The orange dots are grain heads: drag one sideways to choose where in the selection it grains from and up or down for its pitch. The small white ticks along the top are the loops; the yellow dots are grains sounding. Sliders turn orange while agitation moves them.
          </span>
          <canvas ref={cv} width={W} height={H} tabIndex={0} aria-label="Frozen sound with a selection and grain heads. Arrow keys move the selection, N adds a head, Delete removes the selected one." onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}
            style={{ width: '100%', height: 'auto', aspectRatio: `${W} / ${H}`, border: '1px solid var(--line-strong)', touchAction: 'none', cursor: 'crosshair' }} />
          <div style={{ fontSize: 12 }}>
            {frozen ? `${dur.toFixed(2)} s frozen` : mode === 'live' ? 'listening: the last 12 seconds are kept' : 'nothing frozen yet'} · {Math.round(2 * Math.pow(128, S.p.loops.n))} loops · {S.heads.length} heads
          </div>
                    <Panel title="Memories" foldKey="swarm-mem" fold>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, minmax(0,1fr))', gap: 6 }}>
              {Array.from({ length: 16 }, (_, i) => <Button key={i} small active={i === cur} onClick={() => recall(i)} title={i === 14 ? 'nudge the sound a little' : i === 15 ? 'a full surprise' : `memory ${i + 1}`}>{i + 1}</Button>)}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
              <Button small active={store} onClick={() => { setStore(!store); say(store ? '' : 'Pick a memory from 1 to 14 to overwrite.'); }}>Store in a memory</Button>
              <span className="label">Glide</span>
              <input type="range" min={0} max={1} step={0.005} value={glide} onChange={(e) => setGlide(+e.target.value)} style={{ accentColor: '#00ff9c', width: 160 }} />
              <span style={{ fontSize: 12 }}>{(glide * glide * 10).toFixed(1)} s</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0,1fr) auto', gap: 10, alignItems: 'center', marginTop: 8 }}>
              <select className="select" value={mixA} onChange={(e) => setMixA(+e.target.value)} aria-label="Morph from">{Array.from({ length: 14 }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}</select>
              <input type="range" min={0} max={1} step={0.001} value={mixX} onChange={(e) => morph(+e.target.value)} aria-label="Morph between two memories" style={{ accentColor: '#00ff9c' }} />
              <select className="select" value={mixB} onChange={(e) => setMixB(+e.target.value)} aria-label="Morph to">{Array.from({ length: 14 }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}</select>
            </div>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Memories hold every value, the agitation groups and the grain heads. They are kept in this browser. Memory 15 nudges the sound; 16 is a full surprise.</span>
          </Panel>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0, maxHeight: 'calc(100vh - 150px)', overflowY: 'auto', paddingRight: 6 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Button small onClick={() => agitateAll(true)} title="turn agitation on for every value of this voice">Agitate all</Button>
              <Button small onClick={() => agitateAll(false)} title="turn agitation off for every value of this voice, so it holds still at its set values">Remove all agitation</Button>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{PARAMS.filter(([k]) => S.p[k].on).length} of {PARAMS.length} agitated</span>
            </div>

          <Panel title="Selection" foldKey="swarm-sel" fold>{section('sel')}</Panel>
          <Panel title="Loops (after Givre)" foldKey="swarm-loops" fold>{section('loop')}</Panel>
          <Panel title="Grain heads (after Essaim)" foldKey="swarm-grain" fold aside={<span style={{ display: 'flex', gap: 6 }}><Button small onClick={addHead} disabled={S.heads.length > 15}>Add head</Button><Button small onClick={delHead} disabled={S.heads.length < 2}>Remove head</Button></span>}>
            {section('grain')}
            <div style={{ borderTop: '1px solid var(--line-strong)', marginTop: 6, paddingTop: 6 }}>
              <span className="label">Gain of each head (click a number to select the head)</span>
              {S.heads.map((h, i) => (
                <div key={i} style={{ display: 'grid', gridTemplateColumns: '28px minmax(0,1fr) 78px', gap: 8, alignItems: 'center', minHeight: 28 }}>
                  <button onClick={() => setSel(i)} title="select this head" style={{ width: 24, height: 24, borderRadius: '50%', border: i === sel ? '2px solid #f6eedd' : '2px solid transparent', background: '#ff7d54', color: '#2b0e05', font: 'inherit', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0 }}>{i + 1}</button>
                  <div style={{ position: 'relative' }}>
                    <input type="range" min={-60} max={6} step={0.5} value={h.g} style={{ accentColor: '#ff7d54', width: '100%' }} aria-label={`Gain of head ${i + 1}`}
                      onPointerDown={() => mark()} onChange={(e) => edit((d) => { d.heads[i].g = +e.target.value; }, false)} onDoubleClick={() => edit((d) => { d.heads[i].g = 0; })} />
                    <div style={{ position: 'absolute', left: 0, bottom: 1, height: 3, width: meterPc(V.current?.hl?.[i] ?? 0), background: '#ffd58a', pointerEvents: 'none' }} />
                  </div>
                  <span style={{ fontSize: 12, textAlign: 'right' }}>{h.g <= -59.5 ? 'off' : `${sg(h.g, 1)} dB`}</span>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 6 }}>
              <Button small active={S.follow} onClick={() => edit((d) => { d.follow = !d.follow; })} title="heads sit inside the selection, so scrubbing the selection sweeps them across the sound">{S.follow ? 'heads ride the selection' : 'heads fixed on the whole sound'}</Button>
              <Button small active={S.poly} onClick={() => edit((d) => { d.poly = !d.poly; })} title="each head wanders on its own, or all of them move together">{S.poly ? 'each head agitated on its own' : 'heads agitated together'}</Button>
            </div>
          </Panel>
          <Panel title="Balance and output" foldKey="swarm-out" fold>
            {section('mix')}
            {small('Volume', S.out, -36, 6, 0.1, `${sg(S.out, 1)} dB`, (v) => edit((d) => { d.out = v; }, false))}
            <div title="what this voice is sending out now" style={{ height: 6, background: '#111', border: '1px solid var(--line-strong)' }}><div style={{ height: '100%', width: meterPc(V.current?.ol ?? 0), background: (V.current?.ol ?? 0) > 0.9 ? 'var(--danger)' : 'var(--accent)' }} /></div>
          </Panel>

          <Panel title="Agitation" foldKey="swarm-ag" fold aside={<Button small active={S.run} onClick={() => edit((d) => { d.run = !d.run; })}>{S.run ? 'running' : 'off'}</Button>}>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              {[0, 1, 2, 3].map((i) => <Button key={i} small active={G === i} onClick={() => setG(i)}>Group {'ABCD'[i]}</Button>)}
            </div>
            {small('Amplitude', grp.amp, 0, 1, 0.005, pc(grp.amp), (v) => edit((d) => { d.groups[G].amp = v; }, false))}
            {small('Speed', grp.spd, 0, 1, 0.002, secsOf(grp.spd) < 0.004 ? 'fastest' : spdS < 1 ? `${(spdS * 1000).toFixed(0)} ms` : `${spdS.toFixed(1)} s`, (v) => edit((d) => { d.groups[G].spd = v; }, false))}
            {small('Ease', grp.ease, -1, 1, 0.01, `${sg(grp.ease * 100, 0)} %`, (v) => edit((d) => { d.groups[G].ease = v; }, false))}
            {small('Jitter', grp.jit, 0, 1, 0.01, pc(grp.jit), (v) => edit((d) => { d.groups[G].jit = v; }, false))}
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Press the circle beside a value to agitate it, and the letter to put it in a group. Each group has its own amount and speed. Agitation swings equally above and below the set value, so put a slider in the middle to use its whole range. Ease bends each move (negative: slow then quick; positive: quick then slow; the ends are jumps). Jitter varies how long each move lasts.</span>
          </Panel>

          </div>
          </div>
    </div>
  );
}

interface Tab { id: string; name: string; srcId: string | null; muted: boolean; solo: boolean }
const TABS_KEY = `${KEY}.tabs`;
const MAX_VOICES = 8;

/** the choir: one tab per voice, all sounding at once */
export function SwarmView() {
  const setView = useApp((s) => s.setView);
  const selectedId = useApp((s) => s.selectedId);
  const sounds = useApp((s) => s.sounds);
  const [tabs, setTabs] = useState<Tab[]>(() => {
    try { const o = JSON.parse(localStorage.getItem(TABS_KEY) ?? 'null'); if (Array.isArray(o?.tabs) && o.tabs.length) return o.tabs as Tab[]; } catch { /* first visit */ }
    return [{ id: 'v1', name: 'voice 1', srcId: useApp.getState().selectedId ?? null, muted: false, solo: false }];
  });
  const [active, setActive] = useState(() => tabs[0].id);
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const rec = useRef<TapRecorder | null>(null);
  const first = useRef(true);
  const anySolo = tabs.some((t) => t.solo);
  const audible = (t: Tab) => playing && !t.muted && (!anySolo || t.solo);
  const patch = (id: string, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));

  useEffect(() => { try { localStorage.setItem(TABS_KEY, JSON.stringify({ tabs })); } catch { /* storage full */ } }, [tabs]);

  // choosing a sound in the library gives it to the voice you are looking at
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (selectedId) setTabs((ts) => ts.map((t) => (t.id === active ? { ...t, srcId: selectedId } : t)));
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.code === 'Space' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'BUTTON' && tag !== 'CANVAS') { e.preventDefault(); setPlaying((p) => !p); }
      if (e.key === 'Escape') setPlaying(false);
    };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  }, []);

  const addTab = () => {
    if (tabs.length >= MAX_VOICES) { setMsg({ text: `${MAX_VOICES} voices is the limit.`, error: true }); return; }
    const id = `v${Date.now().toString(36)}`;
    setTabs([...tabs, { id, name: `voice ${tabs.length + 1}`, srcId: selectedId ?? null, muted: false, solo: false }]);
    setActive(id);
    setMsg(null);
  };
  const delTab = (id: string) => {
    if (tabs.length < 2) return;
    const rest = tabs.filter((t) => t.id !== id);
    setTabs(rest);
    if (active === id) setActive(rest[0].id);
    try { localStorage.removeItem(`${KEY}.${id}`); } catch { /* ignore */ }
  };

  const toggleRec = async () => {
    if (!recording) {
      await engine.ensure();
      if (!engine.heard) return;
      rec.current = new TapRecorder();
      await rec.current.start(engine.heard);
      setRecording(true);
      return;
    }
    const take = rec.current?.stop();
    rec.current = null;
    setRecording(false);
    if (!take) { setMsg({ text: 'nothing was recorded', error: true }); return; }
    const used = tabs.map((t) => sounds.find((x) => x.id === t.srcId)).filter((x): x is NonNullable<typeof x> => !!x);
    const s = await addRendered({ channels: take.channels, sampleRate: take.sampleRate, name: `${used[0]?.name ?? 'sound'}_choir`, parents: used.map((x) => x.id), tags: used[0] ? [...used[0].tags] : [], recipe: [{ module: 'Swarm freezer (played)', params: { voices: tabs.length } }] });
    useApp.getState().setLibraryTab('TRANSF');
    setMsg({ text: `saved ${s.name} to the library` });
  };

  const cur = tabs.find((t) => t.id === active) ?? tabs[0];
  return (
    <ScreenFrame
      title="Swarm freezer"
      subtitle="instrument · a choir of frozen sounds, each played by up to 256 loops and 16 dense grain heads"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button active={playing} onClick={() => setPlaying(!playing)}>{playing ? '■ Stop all (space)' : '▶ Play all (space)'}</Button>
            <Button active={recording} onClick={() => void toggleRec()}>{recording ? '■ Stop · save to library' : '● Record the choir → library'}</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'stretch', borderBottom: '1px solid var(--line-strong)', paddingBottom: 8 }}>
            {tabs.map((t) => {
              const snd = sounds.find((x) => x.id === t.srcId);
              const on = t.id === cur.id;
              return (
                <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 4, border: `1px solid ${on ? 'var(--accent)' : 'var(--line-strong)'}`, padding: '2px 6px', opacity: audible(t) || !playing ? 1 : 0.5 }}>
                  <button onClick={() => setActive(t.id)} title={snd ? snd.name : 'no sound yet'} style={{ background: 'transparent', border: 0, color: on ? 'var(--accent)' : 'var(--fg)', cursor: 'pointer', textAlign: 'left', font: 'inherit', fontSize: 12, maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t.name}<span style={{ color: 'var(--fg-dim)' }}>{snd ? ` · ${snd.name}` : ' · empty'}</span>
                  </button>
                  <Button small active={t.muted} onClick={() => patch(t.id, { muted: !t.muted })} title="silence this voice">M</Button>
                  <Button small active={t.solo} onClick={() => patch(t.id, { solo: !t.solo })} title="hear only the voices marked S">S</Button>
                  <Button small onClick={() => delTab(t.id)} disabled={tabs.length < 2} title="remove this voice">✕</Button>
                </div>
              );
            })}
            <Button small onClick={addTab} disabled={tabs.length >= MAX_VOICES} title="a new voice, with the library sound you have selected">+ voice</Button>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="label">Name of this voice</span>
            <input value={cur.name} onChange={(e) => patch(cur.id, { name: e.target.value })} style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '4px 8px', font: 'inherit', fontSize: 12, width: 180 }} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>A sound you pick in the library goes to the voice you are looking at; the others keep theirs. Each voice has its own selection, loops, heads, agitation and memories.</span>
          </div>
          {tabs.map((t) => <SwarmVoice key={t.id} id={t.id} active={t.id === cur.id} audible={audible(t)} srcId={t.srcId} onPlay={() => setPlaying(true)} />)}
        </>
      }
    />
  );
}
