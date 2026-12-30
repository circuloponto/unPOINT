/**
 * Vinyl loops: in the manner of Otomo Yoshihide's turntable loops. A folder of sounds is dropped in; a short portion
 * of one of them is cut at random and looped. Up to five such loops play together, each as its own layer. Every loop
 * is given a designated life, counted in whole repetitions of its own length, and when that is over it is replaced by
 * a new cut. Nothing is quantised to a grid, so whatever regularity appears comes from the loops' lengths and lives
 * (an optional "affinity" nudges new lengths toward simple ratios of the loops already playing).
 *
 * To keep the loops tellable apart: each layer has its own place in the stereo field and, optionally, its own band of
 * the spectrum, a fresh cut is chosen among several candidates for being unlike the loops that are still playing, and
 * every layer is drawn in its own colour with its waveform and a playhead.
 *
 * Living loops: a layer that is not locked plays on a turntable of its own (public/vinyl-worklet.js) with a motor,
 * inertia and a hand on the platter, four speeds, a flawed player, a sticker, wear and a creeping groove. A new loop
 * can descend from the one before it, layers can listen to one another, and decks can rest. After the layers come an
 * overdub loop and the Blender, which resamples the mix into the pool. A locked layer plays exactly as it always did.
 */
import { fxChannel, fxIn } from '../../audio/fxChannel';
import { useEffect, useRef, useState } from 'react';
import { engine } from '../../audio/engine';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel, Select, Slider } from '../../components/ui';
import { renderChain } from '../../dsp/render';
import { addRendered } from '../../lib/ingest';
import { describe } from '../../lib/voice';
import { useApp } from '../../state/store';
import { ScreenFrame } from '../ScreenFrame';
import { filesOf, trimSilence, unzip } from '../compose/Auto';
import { buildFx, drawFx, FX, type FxNode } from './Clatter';

const AUDIO = /\.(wav|aif|aiff|aifc|mp3|flac|ogg|m4a|aac|opus)$/i;
const HUES = ['#00ff9c', '#ffb02e', '#5ec8ff', '#ff5e8a', '#c58bff'];
const PANS = [-0.7, 0.7, -0.25, 0.25, 0];
const REG = [150, 400, 1000, 2500, 6000];
const RATIOS = [1, 2, 0.5, 1.5, 2 / 3, 4 / 3, 0.75, 3, 1 / 3];
const WINDOW = 180;
const LANE = 74;
const RPM = [0.5, 1, 1.35, 2.35];
const RPM_NAME = ['16', '33', '45', '78'];
const PLAYERS = ['clean player', 'unsteady', 'rumbling', 'dirty', 'worn out'];
const KEYS: Record<string, number> = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12 };
const vinylLoaded = new WeakMap<AudioContext, boolean>();

const rr = (a: number, b: number) => a + Math.random() * (b - a);
const logr = (a: number, b: number) => Math.exp(rr(Math.log(a), Math.log(b)));

interface Item { name: string; buf: AudioBuffer; mono: Float32Array; blend?: number }

/** where a loop was cut, so a later loop can descend from it */
interface Cut { it: Item; a: number; n: number; rev: boolean; st: number; gen: number }

/** 300 peaks of a stretch of a channel, for drawing */
function peaksOf(x: Float32Array, from: number, n: number, gain: number): Float32Array {
  const pk = new Float32Array(300);
  const step = Math.max(1, Math.floor(n / 6000));
  for (let i = 0; i < n; i += step) {
    const j = Math.floor(from) + i;
    if (j < 0 || j >= x.length) continue;
    const b = Math.min(299, Math.floor((i / n) * 300));
    const v = Math.min(0.98, Math.abs(x[j]) * gain);
    if (v > pk[b]) pk[b] = v;
  }
  return pk;
}

interface Loop {
  name: string;
  t0: number;
  tEnd: number;
  realLen: number;
  reps: number;
  rate: number;
  st: number;
  reverse: boolean;
  ms: number;
  fx: string;
  cent: number;
  flat: number;
  peaks: Float32Array;
  src: AudioBufferSourceNode | null;
  nodes: AudioNode[];
  osc: OscillatorNode[];
  cut: Cut;
  kin: string;
  // a loop on a turntable (not locked)
  node: AudioWorkletNode | null;
  win: Float32Array | null;
  winGain: number;
  ls: number;
  nFr: number;
  ph: number;
  phT: number;
  v: number;
  rep: number;
  sticker: [number, number] | null;
  trim: number;
  judged: boolean;
  dead: boolean;
}

interface Layer {
  lg: GainNode;
  cur: Loop | null;
  next: Loop | null;
  mute: boolean;
  solo: boolean;
  lives: number[];
  lens: number[];
  restUntil: number;
  rolled: boolean;
  last: Cut | null;
  hist: Cut[];
}

interface Settings {
  layers: number; minLoop: number; maxLoop: number; lifeMin: number; lifeMax: number; speed: number;
  reverse: number; fx: number; affinity: number; snap: boolean; sepReg: boolean; stagger: number;
  inertia: number; creep: number; kinship: number; wear: number; listening: number; rest: number; trainwreck: boolean;
}

/** best p/q (small numbers) for a length ratio, with how far off it is, in percent */
function ratioText(x: number): string {
  let best = '';
  let err = 1e9;
  for (let q = 1; q <= 8; q++) {
    const p = Math.round(x * q);
    if (p < 1 || p > 16) continue;
    const e = Math.abs(p / q - x) / x;
    if (e < err - 1e-9) { err = e; best = `${p}/${q}`; }
  }
  return `${best} (${err < 0.0005 ? '±0' : (err * 100).toFixed(1) + '%'})`;
}

export function LoopsView() {
  const setView = useApp((s) => s.setView);
  const selected = useApp((s) => s.sounds.find((x) => x.id === s.selectedId));
  const [pool, setPool] = useState<Item[]>([]);
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [layers, setLayers] = useState(3);
  const [minLoop, setMinLoop] = useState(40);
  const [maxLoop, setMaxLoop] = useState(1500);
  const [lifeMin, setLifeMin] = useState(6);
  const [lifeMax, setLifeMax] = useState(40);
  const [speed, setSpeed] = useState(3);
  const [reverse, setReverse] = useState(20);
  const [fx, setFx] = useState(30);
  const [affinity, setAffinity] = useState(40);
  const [snap, setSnap] = useState(true);
  const [sepReg, setSepReg] = useState(true);
  const [stagger, setStagger] = useState(2);
  const [inertia, setInertia] = useState(0);
  const [creep, setCreep] = useState(0);
  const [kinship, setKinship] = useState(0);
  const [wear, setWear] = useState(0);
  const [listening, setListening] = useState(0);
  const [rest, setRest] = useState(0);
  const [trainwreck, setTrainwreck] = useState(false);
  const [lock, setLock] = useState<boolean[]>([false, false, false, false, false]);
  const [keep, setKeep] = useState<boolean[]>([false, false, false, false, false]);
  const [rpm, setRpm] = useState<number[]>([1, 1, 1, 1, 1]);
  const [player, setPlayer] = useState<number[]>([0, 0, 0, 0, 0]);
  const [od, setOd] = useState(0);
  const [odLen, setOdLen] = useState(3000);
  const [odKeep, setOdKeep] = useState(70);
  const [blend, setBlend] = useState(false);
  const [blendEvery, setBlendEvery] = useState(30);
  const [trace, setTrace] = useState(30);
  const [caught, setCaught] = useState('');
  const [muted, setMuted] = useState<boolean[]>([false, false, false, false, false]);
  const [soloed, setSoloed] = useState<boolean[]>([false, false, false, false, false]);

  const settings = (): Settings => ({
    layers, minLoop: minLoop / 1000, maxLoop: maxLoop / 1000, lifeMin, lifeMax, speed, reverse: reverse / 100, fx: fx / 100, affinity: affinity / 100, snap, sepReg, stagger,
    inertia: inertia / 100, creep, kinship: kinship / 100, wear: wear / 100, listening: listening / 100, rest: rest / 100, trainwreck,
  });
  const S = useRef<Settings>(settings());
  S.current = settings();
  const P = useRef({ lock, keep, rpm, player });
  P.current = { lock, keep, rpm, player };
  const vinylOk = useRef(false);
  const live = useRef(new Set<Loop>());
  const listenT = useRef(0);
  const odNodes = useRef<{ send: GainNode; delay: DelayNode; fb: GainNode } | null>(null);
  const grab = useRef<{ layer: number; x: number; t: number; sticker: boolean; s0: number; idle: number } | null>(null);
  const catchBuf = useRef<AudioBuffer | null>(null);
  const voices = useRef(new Map<string, { src: AudioBufferSourceNode; g: GainNode }>());
  const octave = useRef(0);
  const blendRec = useRef<TapRecorder | null>(null);
  const blendGen = useRef(0);
  const traceRef = useRef(trace);
  traceRef.current = trace;
  const poolRef = useRef<Item[]>([]);
  poolRef.current = pool;
  const L = useRef<Layer[]>([]);
  const bus = useRef<GainNode | null>(null);
  const timer = useRef<number | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const raf = useRef<number | null>(null);
  const t00 = useRef(0);
  const events = useRef<{ layer: number; t: number }[]>([]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const rec = useRef<TapRecorder | null>(null);
  const recParents = useRef<string[]>([]);

  const applyGains = () => {
    const anySolo = L.current.some((l) => l.solo);
    for (const l of L.current) {
      const on = anySolo ? l.solo : !l.mute;
      l.lg.gain.setTargetAtTime(on ? 1 : 0, l.lg.context.currentTime, 0.02);
    }
  };

  /** one new loop for layer `li`, starting at `at` */
  const makeLoop = (ctx: AudioContext, li: number, at: number): Loop | null => {
    const items = poolRef.current;
    if (!items.length) return null;
    const s = S.current;
    const others = L.current.filter((_, i) => i !== li).map((l) => l.next ?? l.cur).filter((x): x is Loop => !!x);
    const layer = L.current[li];
    let best: { score: number; it: Item; a: number; n: number; d: { cent: number; flat: number }; rms: number } | null = null;
    // kinship: the new loop descends from the one this layer played before
    let kin = '';
    let kinRev: boolean | null = null;
    let kinSt: number | null = null;
    let gen = 0;
    const par = layer?.last;
    if (par && Math.random() < s.kinship && items.includes(par.it)) {
      let it = par.it, a = par.a, n = par.n;
      kinRev = par.rev; kinSt = par.st; gen = par.gen + 1;
      const r = Math.random();
      const old = layer.hist.length > 1 ? layer.hist[Math.floor(Math.random() * (layer.hist.length - 1))] : null;
      if (r < 0.15 && old && items.includes(old.it)) { it = old.it; a = old.a; n = old.n; kinRev = old.rev; kinSt = old.st; gen = old.gen; kin = 'an ancestor returns'; }
      else if (r < 0.45) { a += Math.round(rr(-2, 2) * n); kinSt = null; kin = 'child: a nearby cut'; }
      else if (r < 0.65) { const half = Math.random() < 0.5; n = half ? n / 2 : n * 2; kin = half ? 'child: half the length' : 'child: double the length'; }
      else if (r < 0.82) { kinRev = !par.rev; kin = 'child: turned around'; }
      else { kinSt = null; kin = 'child: another speed'; }
      n = Math.round(Math.min(n, it.mono.length - 2));
      a = Math.round(Math.max(0, Math.min(a, it.mono.length - n - 1)));
      if (n >= 64) {
        let sum = 0;
        for (let i = a; i < a + n; i++) sum += it.mono[i] * it.mono[i];
        const d = describe(it.mono, it.buf.sampleRate, a, a + n);
        best = { score: 0, it, a, n, d: { cent: d?.cent ?? 9, flat: d?.flat ?? 0.5 }, rms: Math.sqrt(sum / n) };
      }
    }
    if (!best) { kin = ''; kinRev = null; kinSt = null; gen = 0; }
    for (let k = 0; k < 6 && !kin; k++) {
      const it = items[Math.floor(Math.random() * items.length)];
      const sr = it.buf.sampleRate;
      let len = logr(s.minLoop, Math.max(s.minLoop * 1.01, s.maxLoop));
      if (others.length && Math.random() < s.affinity) {
        const o = others[Math.floor(Math.random() * others.length)];
        // trainwreck: nearly the same length as another loop, never quite, so the two slide past each other
        len = s.trainwreck ? o.realLen * (1 + (Math.random() < 0.5 ? -1 : 1) * rr(0.004, 0.03)) : o.realLen * RATIOS[Math.floor(Math.random() * RATIOS.length)] * (1 + rr(-0.012, 0.012));
      }
      len = Math.min(Math.max(len, s.minLoop), s.maxLoop, it.buf.duration * 0.98);
      let n = Math.max(64, Math.round(len * sr));
      if (n >= it.mono.length) n = it.mono.length - 1;
      if (n < 64) continue;
      let a = Math.floor(Math.random() * (it.mono.length - n));
      if (s.snap) {
        const near = (i: number) => {
          const w = Math.round(0.005 * sr);
          for (let d = 0; d < w; d++) {
            for (const j of [i + d, i - d]) if (j > 0 && j < it.mono.length - 1 && it.mono[j] <= 0 && it.mono[j + 1] > 0) return j;
          }
          return i;
        };
        const a2 = near(a);
        const e2 = near(Math.min(it.mono.length - 2, a + n));
        if (e2 - a2 >= 64) { a = a2; n = e2 - a2; }
      }
      let sum = 0;
      for (let i = a; i < a + n; i++) sum += it.mono[i] * it.mono[i];
      const rms = Math.sqrt(sum / n);
      if (rms < 0.004 && k < 5) continue;
      const d = describe(it.mono, sr, a, a + n);
      const dd = { cent: d?.cent ?? 9, flat: d?.flat ?? 0.5 };
      let score = 10;
      for (const o of others) score = Math.min(score, Math.abs(dd.cent - o.cent) + 2 * Math.abs(dd.flat - o.flat) + 0.4 * Math.abs(Math.log2((n / sr) / o.realLen)));
      if (!others.length) score = Math.random();
      if (!best || score > best.score) best = { score, it, a, n, d: dd, rms };
    }
    if (!best) return null;
    const { it, a, n } = best;
    const sr = it.buf.sampleRate;
    const rev = kinRev ?? Math.random() < s.reverse;
    const gain = Math.min(8, 0.12 / Math.max(1e-4, best.rms));
    const fade = Math.min(Math.floor(n / 4), Math.round(0.0025 * sr));
    const turntable = vinylOk.current && !P.current.lock[li];
    const buf = ctx.createBuffer(2, turntable ? 1 : n, sr);
    let peaks: Float32Array = new Float32Array(300);
    if (!turntable) for (let c = 0; c < 2; c++) {
      const src = it.buf.getChannelData(Math.min(c, it.buf.numberOfChannels - 1));
      const out = buf.getChannelData(c);
      for (let i = 0; i < n; i++) {
        let v = src[rev ? a + n - 1 - i : a + i] * gain;
        if (i < fade) v *= i / fade;
        else if (i >= n - fade) v *= (n - 1 - i) / fade;
        out[i] = Math.max(-0.98, Math.min(0.98, v));
        if (c === 0) { const b = Math.min(299, Math.floor((i / n) * 300)); const av = Math.abs(out[i]); if (av > peaks[b]) peaks[b] = av; }
      }
    }
    const st = kinSt ?? rr(-s.speed, s.speed);
    const rate = Math.pow(2, st / 12);
    const realLen = n / sr / rate;
    const life = logr(s.lifeMin, Math.max(s.lifeMin * 1.01, s.lifeMax));
    const reps = Math.max(1, Math.round(life / realLen));
    const tEnd = turntable ? Infinity : at + reps * realLen;
    const cut: Cut = { it, a, n, rev, st, gen };

    let src: AudioBufferSourceNode | null = null;
    let vn: AudioWorkletNode | null = null;
    let win: Float32Array | null = null;
    let ls = 0;
    if (turntable) {
      // the cut with some of the sound on both sides, so the groove can creep and the needle can skip
      const M = Math.round(Math.min(3 * sr, Math.max(0.5 * sr, 3 * n)));
      const w0 = Math.max(0, a - M);
      const w1 = Math.min(it.mono.length, a + n + M);
      const ch: Float32Array[] = [];
      for (let c = 0; c < Math.min(2, it.buf.numberOfChannels); c++) {
        const d = it.buf.getChannelData(c);
        const o = new Float32Array(w1 - w0);
        for (let i = 0; i < o.length; i++) o[i] = d[rev ? w1 - 1 - i : w0 + i];
        ch.push(o);
      }
      ls = rev ? w1 - (a + n) : a - w0;
      win = ch[0];
      peaks = peaksOf(win, ls, n, gain);
      vn = new AudioWorkletNode(ctx, 'vinyl-processor', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      vn.port.postMessage({
        type: 'load', ch, sr, ls, n, gain, fade, reps, at, rate, layer: li,
        rpm: P.current.rpm[li], inertia: s.inertia, player: P.current.player[li], wear: s.wear, creepMs: s.creep, keep: P.current.keep[li], lock: false,
      });
    } else {
      src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.playbackRate.value = rate;
    }
    const head: AudioNode = (vn ?? src)!;
    const nodes: AudioNode[] = [head];
    const osc: OscillatorNode[] = [];
    let node: AudioNode = head;
    let fxText = '';
    if (Math.random() < s.fx) {
      const kind = FX[Math.floor(Math.random() * FX.length)][0];
      const spec = drawFx(kind);
      const f: FxNode = buildFx(ctx, spec, at);
      node.connect(f.input);
      node = f.output;
      nodes.push(...f.nodes);
      osc.push(...f.osc);
      fxText = spec.text;
    }
    if (s.sepReg) {
      const eq = ctx.createBiquadFilter();
      eq.type = 'peaking';
      eq.frequency.value = REG[li % 5];
      eq.Q.value = 0.8;
      eq.gain.value = 6;
      node.connect(eq);
      node = eq;
      nodes.push(eq);
    }
    const pan = ctx.createStereoPanner();
    const nl = Math.max(1, s.layers);
    pan.pan.value = nl === 1 ? 0 : PANS[li % 5];
    const g = ctx.createGain();
    if (src) {
      g.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(1, at + 0.004);
      g.gain.setValueAtTime(1, Math.max(at + 0.005, tEnd - 0.004));
      g.gain.linearRampToValueAtTime(0, tEnd);
    }
    node.connect(pan).connect(g).connect(L.current[li].lg);
    nodes.push(pan, g);
    const clear = () => { for (const x of nodes) { try { x.disconnect(); } catch { /* already gone */ } } };
    if (src) {
      src.start(at);
      src.stop(tEnd + 0.02);
      for (const o of osc) o.stop(tEnd + 0.05);
      src.onended = clear;
    }
    recParents.current.push(it.name);
    const lp: Loop = {
      name: it.name, t0: at, tEnd, realLen, reps, rate, st, reverse: rev, ms: Math.round((n / sr) * 1000), fx: fxText, cent: best.d.cent, flat: best.d.flat, peaks, src, nodes, osc,
      cut, kin, node: vn, win, winGain: gain, ls, nFr: n, ph: 0, phT: at, v: 0, rep: 0, sticker: null, trim: 1, judged: false, dead: false,
    };
    if (vn) {
      live.current.add(lp);
      vn.port.onmessage = (e: MessageEvent<{ type: string; ph: number; rep: number; ls: number; v: number; t: number; tEnd: number }>) => {
        const m = e.data;
        if (m.type === 'pos') {
          lp.ph = m.ph; lp.phT = m.t; lp.v = m.v; lp.rep = m.rep;
          if (m.ls !== lp.ls && lp.win) { lp.ls = m.ls; lp.peaks = peaksOf(lp.win, lp.ls, lp.nFr, lp.winGain); }
        } else if (m.type === 'last') {
          lp.tEnd = Math.max(m.tEnd, ctx.currentTime);
        } else if (m.type === 'done') {
          lp.dead = true;
          lp.tEnd = Math.min(lp.tEnd, ctx.currentTime);
          live.current.delete(lp);
          for (const o of osc) { try { o.stop(); } catch { /* not started */ } }
          clear();
        }
      };
    }
    if (layer) {
      layer.last = cut;
      layer.hist.push(cut);
      if (layer.hist.length > 8) layer.hist.shift();
    }
    return lp;
  };

  /** a turntable loop that is no longer the layer's own must finish, even if it was being kept */
  const endLoop = (lp: Loop | null) => { if (lp?.node && !lp.dead) lp.node.port.postMessage({ type: 'end' }); };
  const toNode = (i: number, m: object) => { const lp = L.current[i]?.cur; if (lp?.node && !lp.dead) lp.node.port.postMessage(m); };

  const tick = () => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const now = ctx.currentTime;
    const s = S.current;
    L.current.forEach((l, i) => {
      if (l.next && now >= l.next.t0) {
        if (l.cur !== l.next) endLoop(l.cur);
        l.cur = l.next;
        l.next = null;
        l.rolled = false;
        events.current.push({ layer: i, t: l.cur.t0 });
        l.lives.push(l.cur.tEnd - l.cur.t0);
        l.lens.push(l.cur.realLen);
        if (l.lives.length > 12) { l.lives.shift(); l.lens.shift(); }
      }
      if (l.cur && now >= l.cur.tEnd) { endLoop(l.cur); l.cur = null; }
      if (i >= s.layers) { if (l.cur && l.cur.node) { endLoop(l.cur); l.cur.tEnd = Math.min(l.cur.tEnd, now + 5); } return; }
      if (!l.cur && !l.next) {
        if (now < l.restUntil) return;
        const lp = makeLoop(ctx, i, Math.max(now + 0.05, t00.current + i * s.stagger));
        if (lp) l.next = lp;
      } else if (l.cur && !l.next && !l.rolled && now + 0.2 >= l.cur.tEnd) {
        l.rolled = true;
        // an empty deck: the layer rests for a while before its next loop
        if (Math.random() < s.rest) { l.restUntil = l.cur.tEnd + 0.5 * logr(s.lifeMin, Math.max(s.lifeMin * 1.01, s.lifeMax)); return; }
        const lp = makeLoop(ctx, i, l.cur.tEnd);
        if (lp) l.next = lp;
      }
    });
    // layers that listen to one another, about once a second
    if (now - listenT.current > 1) {
      listenT.current = now;
      const cur = L.current.slice(0, s.layers).map((l) => l.cur);
      if (s.listening > 0) {
        const score = cur.map((x, i) => {
          let m = Infinity;
          cur.forEach((y, j) => { if (x && y && j !== i) m = Math.min(m, Math.abs(x.cent - y.cent) + 2 * Math.abs(x.flat - y.flat)); });
          return m;
        });
        const fin = score.filter((v) => Number.isFinite(v));
        if (fin.length >= 3) {
          const lo = Math.min(...fin), hi = Math.max(...fin);
          cur.forEach((x, i) => {
            if (!x || !x.node || x.dead || x.judged || now - x.t0 < 2 || x.tEnd !== Infinity || hi === lo) return;
            x.judged = true;
            // the loop most like the others dies sooner; the one least like them lives longer
            const f = score[i] === lo ? 1 - 0.6 * s.listening : score[i] === hi ? 1 + s.listening : 1;
            if (f === 1) return;
            x.reps = Math.max(x.rep + 2, Math.round(x.reps * f));
            x.node.port.postMessage({ type: 'set', reps: x.reps });
          });
        }
      }
      // loops of nearly the same length pull towards each other, then let go again
      cur.forEach((x, i) => {
        if (!x || !x.node || x.dead) return;
        let trim = 1;
        if (s.listening > 0) {
          const li = x.realLen / P.current.rpm[i];
          for (let j = 0; j < cur.length; j++) {
            const y = cur[j];
            if (!y || j === i) continue;
            const r = li / (y.realLen / P.current.rpm[j]);
            if (r !== 1 && Math.abs(r - 1) < 0.04) { trim = 1 + (r - 1) * 0.5 * s.listening * (0.5 + 0.5 * Math.sin((2 * Math.PI * now) / 24)); break; }
          }
        }
        if (Math.abs(trim - x.trim) > 0.0003) { x.trim = trim; x.node.port.postMessage({ type: 'set', trim }); }
      });
    }
  };

  const stop = () => {
    if (timer.current != null) { clearInterval(timer.current); timer.current = null; }
    for (const l of L.current) {
      for (const lp of [l.cur, l.next]) {
        if (!lp) continue;
        try { lp.src?.stop(); } catch { /* not started */ }
        for (const o of lp.osc) { try { o.stop(); } catch { /* not started */ } }
        for (const x of lp.nodes) { try { x.disconnect(); } catch { /* already gone */ } }
      }
      try { l.lg.disconnect(); } catch { /* already gone */ }
    }
    for (const lp of live.current) {
      try { lp.node?.port.postMessage({ type: 'kill' }); } catch { /* already gone */ }
      for (const o of lp.osc) { try { o.stop(); } catch { /* not started */ } }
      for (const x of lp.nodes) { try { x.disconnect(); } catch { /* already gone */ } }
    }
    live.current.clear();
    L.current = [];
    if (odNodes.current) { for (const x of [odNodes.current.send, odNodes.current.delay, odNodes.current.fb]) { try { x.disconnect(); } catch { /* already gone */ } } }
    odNodes.current = null;
    try { bus.current?.disconnect(); } catch { /* already gone */ }
    bus.current = null;
    setRunning(false);
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;

  const start = async () => {
    if (!poolRef.current.length) { setMsg({ text: 'drop a folder of sounds first', error: true }); return; }
    const ctx = await engine.ensure();
    if (ctx.state === 'suspended') await ctx.resume();
    stop();
    ctxRef.current = ctx;
    // the turntables; if they can't be loaded every layer plays the locked way
    if (!vinylLoaded.has(ctx)) {
      try { await ctx.audioWorklet.addModule('/vinyl-worklet.js?v=1'); vinylLoaded.set(ctx, true); }
      catch { vinylLoaded.set(ctx, false); }
    }
    vinylOk.current = vinylLoaded.get(ctx) === true;
    const b = ctx.createGain();
    b.gain.value = 0.7;
    b.connect(fxIn('loops', ctx));
    bus.current = b;
    // the overdub loop: a long delay that keeps what is put into it and takes new sound on top
    const send = ctx.createGain();
    send.gain.value = od / 100;
    const delay = ctx.createDelay(8);
    delay.delayTime.value = odLen / 1000;
    const soft = ctx.createWaveShaper();
    const curve = new Float32Array(1025);
    for (let i = 0; i < 1025; i++) curve[i] = Math.tanh((i / 512 - 1) * 1);
    soft.curve = curve;
    const fb = ctx.createGain();
    fb.gain.value = odKeep / 100;
    b.connect(send);
    send.connect(delay);
    delay.connect(soft);
    soft.connect(fb);
    fb.connect(delay);
    delay.connect(fxIn('loops', ctx));
    odNodes.current = { send, delay, fb };
    L.current = [0, 1, 2, 3, 4].map((i) => {
      const lg = ctx.createGain();
      lg.connect(b);
      return { lg, cur: null, next: null, mute: muted[i], solo: soloed[i], lives: [], lens: [], restUntil: 0, rolled: false, last: null, hist: [] };
    });
    applyGains();
    events.current = [];
    recParents.current = [];
    t00.current = ctx.currentTime + 0.1;
    timer.current = window.setInterval(tick, 40);
    tick();
    setRunning(true);
    setMsg(vinylOk.current ? null : { text: 'the turntables could not be loaded: every layer plays locked', error: true });
  };

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.key === 'Escape') stopRef.current();
      if (e.code === 'Space' && !e.repeat && t?.tagName !== 'BUTTON') { e.preventDefault(); stopRef.current(); return; }
      // the caught sample, played from the keyboard: A W S E D F T G Y H U J K, Z and X change the octave
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'KeyZ') { octave.current = Math.max(-2, octave.current - 1); return; }
      if (e.code === 'KeyX') { octave.current = Math.min(2, octave.current + 1); return; }
      const semi = KEYS[e.code];
      const ctx = ctxRef.current ?? engine.context;
      if (semi === undefined || !catchBuf.current || !ctx || voices.current.has(e.code)) return;
      e.preventDefault();
      const src = ctx.createBufferSource();
      src.buffer = catchBuf.current;
      src.playbackRate.value = Math.pow(2, (semi + 12 * octave.current) / 12);
      const g = ctx.createGain();
      g.gain.value = 0;
      g.gain.setValueAtTime(0, ctx.currentTime);
      g.gain.linearRampToValueAtTime(0.5, ctx.currentTime + 0.003);
      src.connect(g).connect(bus.current ?? fxIn('loops', ctx));
      src.onended = () => { try { g.disconnect(); } catch { /* already gone */ } };
      src.start();
      voices.current.set(e.code, { src, g });
    };
    const ku = (e: KeyboardEvent) => {
      const v = voices.current.get(e.code);
      if (!v) return;
      voices.current.delete(e.code);
      const t = v.g.context.currentTime;
      v.g.gain.cancelScheduledValues(t);
      v.g.gain.setTargetAtTime(0, t, 0.03);
      try { v.src.stop(t + 0.2); } catch { /* already stopped */ }
    };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); stopRef.current(); };
  }, []);

  // what is set for each layer reaches the loop that is playing on it
  useEffect(() => {
    L.current.forEach((l, i) => {
      toNode(i, { type: 'set', lock: lock[i], rpm: rpm[i], player: player[i], keep: keep[i] });
      if (keep[i] && l.cur?.node && !l.next) { l.cur.tEnd = Infinity; l.rolled = false; }
    });
  }, [lock, rpm, player, keep]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    for (const lp of live.current) lp.node?.port.postMessage({ type: 'set', inertia: inertia / 100, wear: wear / 100, creepMs: creep });
  }, [inertia, wear, creep]);
  useEffect(() => {
    const o = odNodes.current;
    if (!o) return;
    const t = o.send.context.currentTime;
    o.send.gain.setTargetAtTime(od / 100, t, 0.05);
    o.delay.delayTime.setTargetAtTime(odLen / 1000, t, 0.3);
    o.fb.gain.setTargetAtTime(odKeep / 100, t, 0.05);
  }, [od, odLen, odKeep]);

  /** the Blender: the last seconds of the mix are transformed and go back into the pool as a new sound to cut loops from */
  const blendOnce = async () => {
    const ctx = ctxRef.current;
    const snap = blendRec.current?.snapshot();
    if (!ctx || !snap || snap.channels[0].length < snap.sampleRate) return;
    const sr = snap.sampleRate;
    const orig = [snap.channels[0], snap.channels[1] ?? snap.channels[0]];
    const n = orig[0].length;
    let proc: Float32Array[] | null = null;
    let how = '';
    const chain = fxChannel('loops').st.chain.filter((m) => m.enabled);
    if (chain.length) {
      try {
        const o = await renderChain({ ch: orig.map((c) => c.slice()), sr }, chain, useApp.getState().warmth / 100, () => {});
        if (o.sr === sr && o.ch[0] && o.ch[0].length > 64) { proc = [o.ch[0], o.ch[1] ?? o.ch[0]]; how = 'through the FX chain'; }
      } catch { /* falls back to the built-in transformations */ }
    }
    if (!proc) {
      const kind = Math.floor(Math.random() * 4);
      how = ['at half speed', 'backwards', 'smeared', 'a fifth up and backwards'][kind];
      proc = orig.map((x) => {
        if (kind === 0) {
          const y = new Float32Array(n * 2);
          for (let i = 0; i < y.length; i++) { const q = i / 2, j = Math.floor(q); y[i] = x[j] + (x[Math.min(n - 1, j + 1)] - x[j]) * (q - j); }
          return y;
        }
        if (kind === 1) {
          const y = new Float32Array(n);
          for (let i = 0; i < n; i++) y[i] = x[n - 1 - i];
          return y;
        }
        if (kind === 2) {
          const y = new Float32Array(n);
          const d1 = Math.round(0.037 * sr), d2 = Math.round(0.091 * sr), a = 1 - Math.exp((-2 * Math.PI * 3000) / sr);
          let lp = 0;
          for (let i = 0; i < n; i++) { lp += (0.5 * x[i] + 0.3 * (i >= d1 ? x[i - d1] : 0) + 0.3 * (i >= d2 ? x[i - d2] : 0) - lp) * a; y[i] = lp; }
          return y;
        }
        const y = new Float32Array(Math.floor(n / 1.5));
        for (let i = 0; i < y.length; i++) y[i] = x[Math.max(0, Math.floor(n - 1 - i * 1.5))];
        return y;
      });
    }
    const len = Math.min(proc[0].length, proc[1].length, Math.round(sr * 12));
    if (len < 64) return;
    const tr = traceRef.current / 100;
    let eo = 0, ep = 0;
    const mix = [0, 1].map((c) => {
      const y = new Float32Array(len);
      for (let i = 0; i < len; i++) { y[i] = tr * (i < n ? orig[c][i] : 0) + (1 - tr) * proc![c][i]; ep += y[i] * y[i]; }
      for (let i = 0; i < n; i++) eo += orig[c][i] * orig[c][i];
      return y;
    });
    // level match and a soft ceiling on every pass, so the generations do not get louder and harsher
    const k = ep > 1e-9 ? Math.max(0.02, Math.sqrt(eo / (2 * n))) / Math.sqrt(ep / (2 * len)) : 1;
    const buf = ctx.createBuffer(2, len, sr);
    const mono = new Float32Array(len);
    const fd = Math.round(0.01 * sr);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) {
        let v = Math.tanh(mix[c][i] * k);
        if (i < fd) v *= i / fd; else if (i >= len - fd) v *= (len - 1 - i) / fd;
        d[i] = v;
        mono[i] += v / 2;
      }
    }
    const gen = ++blendGen.current;
    setPool((pl) => {
      const bl = pl.filter((x) => x.blend);
      const drop = bl.length >= 3 ? bl[0] : null;
      return [...pl.filter((x) => x !== drop), { name: `blend ${gen}`, buf, mono, blend: gen }];
    });
    setMsg({ text: `blender: generation ${gen} went back into the pool (${how})` });
  };
  useEffect(() => {
    const b = bus.current;
    if (!running || !blend || !b) return;
    const rec = new TapRecorder(6);
    let dead = false;
    blendRec.current = rec;
    void rec.start(b).then(() => { if (dead) rec.stop(); });
    const id = window.setInterval(() => { void blendOnce(); }, blendEvery * 1000);
    return () => { dead = true; window.clearInterval(id); rec.stop(); blendRec.current = null; };
  }, [running, blend, blendEvery]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Catch: the layer's loop becomes a rough sample (9.4 kHz, 8 bits) for the keyboard; a new catch replaces it */
  const doCatch = (i: number) => {
    const ctx = ctxRef.current;
    const lp = L.current[i]?.cur;
    if (!ctx || !lp) return;
    const { it, a } = lp.cut;
    const sr = it.buf.sampleRate;
    const n = Math.min(lp.cut.n, Math.round(1.4 * sr));
    const len = Math.max(64, Math.round((n / sr) * ctx.sampleRate));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    const hold = ctx.sampleRate / 9380;
    let pk = 1e-4;
    for (let j = 0; j < len; j++) {
      const q = Math.floor((Math.floor(j / hold) * hold * sr) / ctx.sampleRate);
      d[j] = it.mono[Math.min(it.mono.length - 1, a + q)];
      pk = Math.max(pk, Math.abs(d[j]));
    }
    const f = Math.max(1, Math.min(len / 4, 0.002 * ctx.sampleRate));
    for (let j = 0; j < len; j++) {
      let v = Math.round((d[j] / pk) * 0.8 * 127) / 127;
      if (j < f) v *= j / f; else if (j >= len - f) v *= (len - 1 - j) / f;
      d[j] = v;
    }
    catchBuf.current = buf;
    setCaught(`layer ${i + 1} · ${lp.name}`);
  };

  // ---- a hand on the platter, and the sticker
  const laneAt = (e: React.PointerEvent<HTMLCanvasElement> | React.MouseEvent<HTMLCanvasElement>) => {
    const cv = e.currentTarget;
    const r = cv.getBoundingClientRect();
    const y = ((e.clientY - r.top) * cv.height) / r.height;
    const x = ((e.clientX - r.left) * cv.width) / r.width;
    return { layer: Math.floor(y / LANE), x: Math.max(0, Math.min(1, (x - 12) / (cv.width - 24))) };
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { layer, x } = laneAt(e);
    const lp = L.current[layer]?.cur;
    if (layer < 0 || layer > 4 || !lp?.node || lp.dead) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = { layer, x, t: e.timeStamp, sticker: e.shiftKey, s0: x, idle: 0 };
    if (!e.shiftKey) toNode(layer, { type: 'set', held: true, heldSpeed: 0 });
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const gr = grab.current;
    if (!gr) return;
    const lp = L.current[gr.layer]?.cur;
    if (!lp) return;
    const { x } = laneAt(e);
    if (gr.sticker) {
      lp.sticker = [Math.min(gr.s0, x), Math.max(gr.s0, x)];
      if (lp.sticker[1] - lp.sticker[0] >= 0.02) toNode(gr.layer, { type: 'set', sticker: lp.sticker });
      return;
    }
    const dt = (e.timeStamp - gr.t) / 1000;
    if (dt < 0.004) return;
    // dragging across the whole lane in the time the loop takes is normal speed
    const v = Math.max(-4, Math.min(4, ((x - gr.x) / dt) * lp.realLen));
    gr.x = x; gr.t = e.timeStamp;
    toNode(gr.layer, { type: 'set', held: true, heldSpeed: v });
    window.clearTimeout(gr.idle);
    const layer = gr.layer;
    gr.idle = window.setTimeout(() => { if (grab.current && !grab.current.sticker) toNode(layer, { type: 'set', held: true, heldSpeed: 0 }); }, 90);
  };
  const up = () => {
    const gr = grab.current;
    if (!gr) return;
    grab.current = null;
    window.clearTimeout(gr.idle);
    const lp = L.current[gr.layer]?.cur;
    if (gr.sticker) {
      if (lp && lp.sticker && lp.sticker[1] - lp.sticker[0] < 0.02) { lp.sticker = null; toNode(gr.layer, { type: 'set', sticker: null }); }
    } else toNode(gr.layer, { type: 'set', held: false });
  };
  const unstick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { layer } = laneAt(e);
    const lp = L.current[layer]?.cur;
    if (lp) { lp.sticker = null; toNode(layer, { type: 'set', sticker: null }); }
  };

  useEffect(() => {
    L.current.forEach((l, i) => { l.mute = muted[i]; l.solo = soloed[i]; });
    applyGains();
  }, [muted, soloed]);

  // ---- drawing
  useEffect(() => {
    const draw = () => {
      raf.current = requestAnimationFrame(draw);
      const cv = canvas.current;
      if (!cv) return;
      const g = cv.getContext('2d');
      if (!g) return;
      const W = cv.width;
      const H = cv.height;
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
      const ctx = ctxRef.current;
      const now = ctx ? ctx.currentTime : 0;
      const nl = S.current.layers;
      g.font = '11px "IBM Plex Mono", monospace';
      for (let i = 0; i < 5; i++) {
        const y = i * LANE;
        const col = HUES[i];
        const l = L.current[i];
        const on = i < nl;
        g.strokeStyle = '#222';
        g.strokeRect(0.5, y + 0.5, W - 1, LANE - 3);
        const lp = l?.cur;
        g.globalAlpha = on ? 1 : 0.25;
        g.fillStyle = col;
        g.fillRect(0, y, 4, LANE - 2);
        if (lp) {
          const mid = y + 32;
          g.fillStyle = col;
          const pk = lp.peaks;
          const x0 = 12;
          const ww = W - 24;
          for (let b = 0; b < 300; b++) {
            const h = Math.max(1, pk[b] * 26);
            g.fillRect(x0 + (b / 300) * ww, mid - h, Math.max(1, ww / 300 - 0.5), h * 2);
          }
          // a turntable reports where its needle is; a locked loop is worked out from its constant speed
          const raw = lp.node ? (now < lp.t0 ? 0 : lp.ph + ((now - lp.phT) * lp.v) / lp.realLen) : (now - lp.t0) / lp.realLen;
          const ph = Math.max(0, Math.min(1, lp.node && lp.sticker ? raw : ((raw % 1) + 1) % 1));
          if (lp.sticker) {
            g.fillStyle = 'rgba(255,255,255,0.16)';
            g.fillRect(x0 + lp.sticker[0] * ww, y + 4, Math.max(2, (lp.sticker[1] - lp.sticker[0]) * ww), 56);
          }
          g.fillStyle = '#fff';
          g.fillRect(x0 + ph * ww, y + 4, 2, 56);
          const done = lp.node ? lp.rep + 1 : Math.min(lp.reps, Math.max(0, Math.floor((now - lp.t0) / lp.realLen) + 1));
          g.fillStyle = '#ddd';
          g.fillText(`${lp.name.slice(0, 28)} · ${lp.ms} ms · ${lp.st >= 0 ? '+' : ''}${lp.st.toFixed(1)} st${lp.reverse ? ' · reversed' : ''}${lp.fx ? ' · ' + lp.fx : ''}${lp.kin ? ` · ${lp.kin} (generation ${lp.cut.gen})` : ''}${lp.node ? '' : ' · locked'}`, 12, y + 70 - 4 - 56 + 12);
          g.fillStyle = col;
          g.fillText(`${done}/${lp.reps}`, W - 70, y + 14);
        } else {
          g.fillStyle = '#555';
          g.fillText(on ? 'waiting' : 'off', 12, y + 16);
        }
        g.globalAlpha = 1;
      }
      // the changes of the last three minutes, one row per layer
      const ry = 5 * LANE + 8;
      g.fillStyle = '#777';
      g.fillText(`changes, last ${WINDOW} s`, 4, ry + 8);
      for (let i = 0; i < 5; i++) {
        const y = ry + 14 + i * 12;
        g.strokeStyle = '#1a1a1a';
        g.beginPath(); g.moveTo(0, y + 5.5); g.lineTo(W, y + 5.5); g.stroke();
        g.fillStyle = HUES[i];
        for (const e of events.current) {
          const x = W - ((now - e.t) / WINDOW) * W;
          if (e.layer === i && x >= 0 && x <= W) g.fillRect(x, y, 2, 10);
        }
      }
      // what regularity there is
      let ty = ry + 14 + 5 * 12 + 16;
      g.fillStyle = '#aaa';
      const l0 = L.current[0]?.cur;
      for (let i = 0; i < nl; i++) {
        const l = L.current[i];
        if (!l) continue;
        const lv = l.lives;
        let txt = `layer ${i + 1}: `;
        if (lv.length >= 2) {
          const m = lv.reduce((a, b) => a + b, 0) / lv.length;
          const sd = Math.sqrt(lv.reduce((a, b) => a + (b - m) * (b - m), 0) / lv.length);
          txt += `lives ${m.toFixed(1)} s, spread ${(sd / m * 100).toFixed(0)}%`;
        } else txt += 'lives: not enough yet';
        if (l.cur) txt += ` · loop ${(l.cur.realLen * 1000).toFixed(0)} ms`;
        if (i > 0 && l.cur && l0) txt += ` · ÷ layer 1 ≈ ${ratioText(l.cur.realLen / l0.realLen)}`;
        g.fillStyle = HUES[i];
        g.fillText(txt, 8, ty);
        ty += 15;
      }
    };
    raf.current = requestAnimationFrame(draw);
    return () => { if (raf.current != null) cancelAnimationFrame(raf.current); };
  }, []);

  // ---- loading sounds
  const add = async (blobs: { name: string; blob: Blob }[]) => {
    setBusy(true);
    const out: Item[] = [];
    let bad = 0;
    for (const f of blobs) {
      try {
        const raw = await decodeBlob(f.blob);
        const b = trimSilence(raw, -60);
        const mono = new Float32Array(b.length);
        for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / b.numberOfChannels; }
        if (b.duration > 0.06) out.push({ name: f.name.replace(/\.[^.]+$/, ''), buf: b, mono });
      } catch { bad++; }
    }
    setPool((p) => [...p, ...out]);
    setBusy(false);
    setMsg({ text: `${out.length} sounds added${bad ? ` · ${bad} could not be read` : ''}`, error: !out.length && bad > 0 });
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const files = await filesOf(e.dataTransfer);
    const list: File[] = [];
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) list.push(...(await unzip(f)));
      else list.push(f);
    }
    await add(list.filter((f) => AUDIO.test(f.name)).map((f) => ({ name: f.name, blob: f })));
  };

  const addSelected = async () => {
    if (!selected) { setMsg({ text: 'select a sound in the library first', error: true }); return; }
    const b = await getBuffer(selected.id);
    if (!b) { setMsg({ text: 'could not load that sound', error: true }); return; }
    const mono = new Float32Array(b.length);
    for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / b.numberOfChannels; }
    setPool((p) => [...p, { name: selected.name, buf: b, mono }]);
    setMsg({ text: `${selected.name} added` });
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
    const s = await addRendered({
      channels: take.channels, sampleRate: take.sampleRate, name: 'vinyl_loops', parents: [], tags: [],
      recipe: [{ module: 'Vinyl loops (played)', params: { layers, sounds: poolRef.current.length, minLoop, maxLoop, lifeMin, lifeMax, affinity, inertia, creep, wear, kinship, listening, rest } }],
    });
    useApp.getState().setLibraryTab('TRANSF');
    setMsg({ text: `saved ${s.name} to the library` });
  };

  const bar = (i: number) => (
    <div key={i} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
      <span style={{ color: HUES[i], width: 56 }}>layer {i + 1}</span>
      <Button small active={muted[i]} onClick={() => setMuted((m) => m.map((v, k) => (k === i ? !v : v)))}>mute</Button>
      <Button small active={soloed[i]} onClick={() => setSoloed((m) => m.map((v, k) => (k === i ? !v : v)))}>solo</Button>
      <Button small active={lock[i]} title="the exact loop, as it always was: no turntable, no wear, no creep. Takes full effect on the next loop" onClick={() => setLock((m) => m.map((v, k) => (k === i ? !v : v)))}>lock</Button>
      <Button small active={keep[i]} disabled={lock[i]} title="the loop does not die until you release it" onClick={() => setKeep((m) => m.map((v, k) => (k === i ? !v : v)))}>keep</Button>
      <Button small disabled={lock[i]} title="put the needle somewhere new" onClick={() => toNode(i, { type: 'drop' })}>drop</Button>
      <Button small disabled={lock[i]} title="jump one groove back" onClick={() => toNode(i, { type: 'skip', dir: -1 })}>‹ skip</Button>
      <Button small disabled={lock[i]} title="jump one groove on" onClick={() => toNode(i, { type: 'skip', dir: 1 })}>skip ›</Button>
      {RPM.map((r, k) => (
        <Button key={k} small disabled={lock[i]} active={rpm[i] === r} onClick={() => setRpm((m) => m.map((v, j) => (j === i ? r : v)))}>{RPM_NAME[k]}</Button>
      ))}
      <Select value={String(player[i])} onChange={(v) => setPlayer((m) => m.map((x, j) => (j === i ? Number(v) : x)))} options={PLAYERS.map((label, k) => ({ value: String(k), label }))} />
      <Button small title="samples this layer's loop, rough, for the keyboard" onClick={() => doCatch(i)}>catch</Button>
    </div>
  );

  return (
    <ScreenFrame
      title="Vinyl loops"
      subtitle="instrument · turntable loops that change on their own time"
      main={
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => { stop(); setView('chain'); }}>← Chain</Button>
            {running ? <Button primary onClick={stop} title="Escape also does this">■ stop</Button> : <Button primary disabled={!pool.length || busy} onClick={() => void start()}>▶ start</Button>}
            <Button disabled={!running && !recording} active={recording} onClick={() => void toggleRec()}>{recording ? '■ stop recording and save' : '● record performance → library'}</Button>
            <Button disabled={!selected} onClick={() => void addSelected()}>+ selected library sound</Button>
            <Button disabled={!pool.length} onClick={() => setPool([])}>empty the pool</Button>
          </div>
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => void onDrop(e)}
            style={{ border: '1px dashed var(--line-strong)', padding: 14, fontSize: 13, color: pool.length ? 'var(--fg)' : 'var(--fg-dim)' }}
          >
            {busy ? 'reading sounds…' : pool.length ? `${pool.length} sounds in the pool. Drop more folders or .zip files to add to it.` : 'Drop a folder of sounds (or a .zip) here'}
          </div>
          <canvas
            ref={canvas}
            width={960}
            height={5 * LANE + 8 + 14 + 5 * 12 + 16 + 5 * 15 + 10}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onDoubleClick={unstick}
            style={{ width: '100%', border: '1px solid var(--line-strong)', background: '#000', touchAction: 'none' }}
          />
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            On a loop that is not locked: press and hold to stop the platter, drag to push or pull it, let go and it returns to its speed. Shift and drag puts a sticker that traps the needle in that part (now and then it slips past); double-click takes the sticker off.
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{[0, 1, 2, 3, 4].slice(0, layers).map(bar)}</div>
          {caught && <div style={{ fontSize: 12 }}>caught: {caught} · play it with A W S E D F T G Y H U J K, Z and X change the octave</div>}
          <Panel title="Turntables (layers that are not locked)">
            <Slider label="inertia: how heavy the platters feel" value={inertia} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none: exact speed' : `${v}%`)} onChange={setInertia} />
            <Slider label="creep: the cut moves through the sound each repeat" value={creep} min={0} max={30} step={0.5} format={(v) => (v === 0 ? 'off' : `${v} ms`)} onChange={setCreep} />
            <Slider label="wear: loops lose treble and gain crackle as they age" value={wear} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off' : `${v}%`)} onChange={setWear} />
            <Slider label="kinship: a new loop descends from the one before" value={kinship} min={0} max={100} step={1} format={(v) => (v === 0 ? 'unrelated cuts' : `${v}%`)} onChange={setKinship} />
            <Slider label="listening: layers shorten, lengthen and pull each other" value={listening} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off' : `${v}%`)} onChange={setListening} />
            <Slider label="rest: how often a deck stays empty for a while" value={rest} min={0} max={100} step={1} format={(v) => (v === 0 ? 'never' : `${v}%`)} onChange={setRest} />
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={trainwreck} onChange={(e) => setTrainwreck(e.target.checked)} />trainwreck: affinity gives nearly matching lengths that never lock</label>
          </Panel>
          <Panel title="After the layers">
            <Slider label="overdub loop: how much goes into it" value={od} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off' : `${v}%`)} onChange={setOd} />
            <Slider label="overdub loop: length" value={odLen} min={200} max={8000} step={50} format={(v) => `${(v / 1000).toFixed(2)} s`} onChange={setOdLen} />
            <Slider label="overdub loop: how long things stay in it" value={odKeep} min={0} max={95} step={1} format={(v) => `${v}%`} onChange={setOdKeep} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Button small active={blend} onClick={() => setBlend(!blend)}>{blend ? 'blender on' : 'blender off'}</Button>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>takes the last 6 seconds of the mix, transforms them and puts them back in the pool</span>
            </div>
            <Slider label="blender: every" value={blendEvery} min={10} max={180} step={5} format={(v) => `${v} s`} onChange={setBlendEvery} />
            <Slider label="trace: how much of the untransformed mix survives" value={trace} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setTrace} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
              The blender uses this instrument's FX chain if it has one; otherwise it plays the mix at half speed, backwards, smeared or a fifth up. The pool keeps the last three generations.
            </span>
          </Panel>
          <Panel title="Loops">
            <Slider label="layers" value={layers} min={1} max={5} step={1} format={(v) => `${v}`} onChange={setLayers} />
            <Slider label="shortest loop" value={minLoop} min={10} max={1000} step={5} format={(v) => `${v} ms`} onChange={setMinLoop} />
            <Slider label="longest loop" value={maxLoop} min={50} max={6000} step={10} format={(v) => `${v} ms`} onChange={setMaxLoop} />
            <Slider label="a loop lives (shortest)" value={lifeMin} min={1} max={120} step={1} format={(v) => `${v} s`} onChange={setLifeMin} />
            <Slider label="a loop lives (longest)" value={lifeMax} min={2} max={300} step={1} format={(v) => `${v} s`} onChange={setLifeMax} />
            <Slider label="speed drift (turntable pitch)" value={speed} min={0} max={12} step={0.5} format={(v) => `±${v} st`} onChange={setSpeed} />
            <Slider label="reversed" value={reverse} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setReverse} />
            <Slider label="effect on a new loop" value={fx} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setFx} />
            <Slider label="affinity (lengths drift toward ratios of the others)" value={affinity} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setAffinity} />
            <Slider label="stagger the layers' entry" value={stagger} min={0} max={20} step={0.5} format={(v) => `${v} s`} onChange={setStagger} />
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />cut at zero crossings (fewer clicks at the loop point)</label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={sepReg} onChange={(e) => setSepReg(e.target.checked)} />give each layer its own register (a boost at a different frequency)</label>
          </Panel>
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Each loop repeats a whole number of times and is replaced at the end of its own cycle, so the changes fall on the loops' own lengths and not on a grid. Affinity is the only thing pulling the lengths toward simple ratios: at 0 the lengths are entirely random. New cuts are picked, out of six tries, for sounding least like the loops still playing. Settings take effect on the next loop that is cut.
          </span>
        </>
      }
    />
  );
}
