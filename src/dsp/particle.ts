import { evalCurve, parseCurve } from './dynamics';
import type { Audio } from './types';
import { clamp, rng } from './util';

/**
 * Particle engine: a cloud of short sounds whose every parameter can run start -> end, be drawn as a
 * curve over time, and be randomised. Four sources: synthetic cloud, granulator (grains of a recording),
 * pulsar (periodic pulsarets, from rhythm into pitch) and trainlet (band-limited pulse trains).
 */

export type PMode = 'cloud' | 'granulator' | 'pulsar' | 'trainlet';

export type WaveKind =
  | 'sine' | 'tri' | 'saw' | 'square' | 'pulse' | 'noise' | 'additive' | 'fm' | 'bell' | 'formant' | 'random' | 'chirp' | 'drawn' | 'wavetable';

export const WAVES: { id: WaveKind; label: string; timbre: string }[] = [
  { id: 'sine', label: 'Sine', timbre: 'self-FM: adds harmonics as it rises' },
  { id: 'tri', label: 'Triangle', timbre: 'drive: more harmonics as it rises' },
  { id: 'saw', label: 'Saw', timbre: 'drive: more harmonics as it rises' },
  { id: 'square', label: 'Square', timbre: 'drive: more harmonics as it rises' },
  { id: 'pulse', label: 'Pulse', timbre: 'pulse width: from square to a thin spike' },
  { id: 'noise', label: 'Noise', timbre: 'colour: white at 0, dark at 100' },
  { id: 'additive', label: 'Additive', timbre: 'number of harmonics (1 to 32)' },
  { id: 'fm', label: 'FM (harmonic)', timbre: 'modulation index' },
  { id: 'bell', label: 'FM (bell, inharmonic)', timbre: 'modulation index' },
  { id: 'formant', label: 'Vowel (FOF)', timbre: 'vowel: a, e, i, o, u' },
  { id: 'random', label: 'Random harmonics', timbre: 'spread of the random partials' },
  { id: 'chirp', label: 'Chirp', timbre: 'sweep: down at 0, up at 100' },
  { id: 'drawn', label: 'Drawn cycle', timbre: 'drive' },
  { id: 'wavetable', label: 'Wavetable from a recording', timbre: 'drive' },
];

export interface PDef {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  log?: boolean;
  unit: string;
  modes: PMode[];
  hint: string;
}

export const PDEFS: PDef[] = [
  { id: 'density', label: 'Density', min: 1, max: 1500, step: 1, log: true, unit: '/s', modes: ['cloud', 'granulator', 'trainlet'], hint: 'particles per second' },
  { id: 'dur', label: 'Duration', min: 1, max: 800, step: 1, log: true, unit: 'ms', modes: ['cloud', 'granulator', 'trainlet'], hint: 'length of each particle' },
  { id: 'freq', label: 'Frequency', min: 40, max: 12000, step: 1, log: true, unit: 'Hz', modes: ['cloud', 'trainlet'], hint: 'pitch of each particle' },
  { id: 'position', label: 'Position in source', min: 0, max: 100, step: 0.1, unit: '%', modes: ['granulator'], hint: 'where in the recording grains are read: Start → End scans through it, Random range spreads the position' },
  { id: 'pitch', label: 'Transposition', min: -24, max: 24, step: 0.1, unit: 'st', modes: ['granulator'], hint: 'playback pitch of each grain' },
  { id: 'reverse', label: 'Reverse chance', min: 0, max: 100, step: 1, unit: '%', modes: ['granulator'], hint: 'share of grains played backwards' },
  { id: 'rate', label: 'Pulse rate', min: 0.5, max: 300, step: 0.1, log: true, unit: 'Hz', modes: ['pulsar'], hint: 'pulses per second: rhythm below ~10, pitch above ~40' },
  { id: 'formant', label: 'Pulsaret frequency', min: 100, max: 8000, step: 1, log: true, unit: 'Hz', modes: ['pulsar'], hint: 'tone colour (formant) inside each pulse' },
  { id: 'duty', label: 'Duty cycle', min: 5, max: 100, step: 1, unit: '%', modes: ['pulsar'], hint: 'share of each period filled by the pulsaret; the rest is silence' },
  { id: 'harmonics', label: 'Harmonics', min: 1, max: 64, step: 1, unit: '', modes: ['trainlet'], hint: 'number of harmonics in the pulse train' },
  { id: 'tilt', label: 'Brightness', min: 0, max: 100, step: 1, unit: '%', modes: ['trainlet'], hint: '100 = every harmonic equal (buzzy), low = mostly the fundamental' },
  { id: 'timbre', label: 'Timbre', min: 0, max: 100, step: 1, unit: '%', modes: ['cloud', 'pulsar'], hint: 'changes with the waveform: pulse width, harmonics, FM index, vowel, drive…' },
  { id: 'morph', label: 'Morph A → B', min: 0, max: 100, step: 1, unit: '%', modes: ['cloud', 'pulsar'], hint: 'blend between waveform A and waveform B' },
  { id: 'tablepos', label: 'Wavetable position', min: 0, max: 100, step: 0.1, unit: '%', modes: ['cloud', 'pulsar'], hint: 'where in the recording the wavetable cycle is taken from (scanning through it)' },
  { id: 'mixB', label: 'Second source share', min: 0, max: 100, step: 1, unit: '%', modes: ['granulator'], hint: 'share of grains taken from the second recording' },
  { id: 'depth', label: 'Depth (distance)', min: 0, max: 100, step: 1, unit: '%', modes: ['cloud', 'granulator', 'pulsar', 'trainlet'], hint: 'how far away each particle seems: farther ones are quieter' },
  { id: 'amp', label: 'Level', min: -48, max: 0, step: 0.5, unit: 'dB', modes: ['cloud', 'granulator', 'pulsar', 'trainlet'], hint: 'loudness of each particle' },
  { id: 'pan', label: 'Pan', min: -1, max: 1, step: 0.01, unit: '', modes: ['cloud', 'granulator', 'pulsar', 'trainlet'], hint: 'left to right position' },
];

export interface PSpec {
  a: number;
  b: number;
  /** 0..1, random scatter around the value */
  rnd: number;
  /** drawn curve over the length, JSON breakpoints; null = straight start to end */
  env: string | null;
}

export interface ParticleProject {
  name: string;
  mode: PMode;
  seconds: number;
  seed: number;
  scatter: number; // 0 regular .. 1 poisson
  wave: WaveKind;
  waveB: WaveKind | 'none';
  /** one cycle drawn as breakpoints, for the 'drawn' wave */
  drawn: string;
  /** library sound used as a wavetable */
  tableId: string;
  sourceId2: string;
  shape: 'hann' | 'gauss' | 'expodec' | 'rexpo' | 'trap';
  burstOn: number;
  burstOff: number;
  maskChance: number;
  sourceId: string;
  params: Record<string, PSpec>;
}

const d = (a: number, b = a, rnd = 0): PSpec => ({ a, b, rnd, env: null });

export function defaultParticle(): ParticleProject {
  return {
    name: 'particles_01',
    mode: 'cloud',
    seconds: 8,
    seed: 3,
    scatter: 0.8,
    wave: 'sine',
    waveB: 'none',
    drawn: JSON.stringify([[0, 0.5], [0.25, 1], [0.5, 0.5], [0.75, 0], [1, 0.5]]),
    tableId: '',
    sourceId2: '',
    shape: 'hann',
    burstOn: 1,
    burstOff: 0,
    maskChance: 0,
    sourceId: '',
    params: {
      density: d(30, 160, 0.1),
      dur: d(40, 15, 0.2),
      freq: d(600, 2400, 0.35),
      position: d(0, 100),
      pitch: d(0, 0, 0.05),
      reverse: d(0),
      rate: d(4, 70),
      formant: d(700, 2200),
      duty: d(40),
      harmonics: d(12),
      tilt: d(70),
      timbre: d(30, 30),
      morph: d(50),
      tablepos: d(0, 100),
      mixB: d(50),
      depth: d(0, 0, 0),
      amp: d(-8, -8, 0.1),
      pan: d(0, 0, 0.8),
    },
  };
}

export const pdef = (id: string) => PDEFS.find((p) => p.id === id)!;

/** value of a parameter at normalised time u, with optional random draw */
export function paramAt(spec: PSpec, def: PDef, u: number, rand: (() => number) | null): number {
  const e = spec.env ? clamp(evalCurve(parseCurve(spec.env), u), 0, 1) : u;
  let v: number;
  if (def.log) {
    const la = Math.log(spec.a);
    const lb = Math.log(spec.b);
    let lv = la + (lb - la) * e;
    if (rand && spec.rnd > 0) lv += (rand() * 2 - 1) * spec.rnd * (Math.log(def.max) - Math.log(def.min)) * 0.25;
    v = Math.exp(lv);
  } else {
    v = spec.a + (spec.b - spec.a) * e;
    if (rand && spec.rnd > 0) v += (rand() * 2 - 1) * spec.rnd * (def.max - def.min) * 0.5;
  }
  return clamp(v, def.min, def.max);
}

export interface PEvent {
  t: number;
  f: number;
  dur: number;
  amp: number;
  pan: number;
  pos: number; // granulator source position 0..1
  ratio: number;
  rev: boolean;
  harm: number;
  tilt: number;
  /** pulsar: pulsaret frequency */
  formant: number;
  timbre: number;
  morph: number;
  tpos: number;
  pickB: boolean;
  seed: number;
}

const MAX_EVENTS = 250000;

export function planParticles(p: ParticleProject): PEvent[] {
  const rand = rng(p.seed * 6007 + 11);
  const T = p.seconds;
  const ev: PEvent[] = [];
  const at = (id: string, u: number, r = true) => paramAt(p.params[id], pdef(id), u, r ? rand : null);
  const dbToG = (x: number) => Math.pow(10, x / 20);
  const base = (t: number): PEvent => {
    const u = t / T;
    return {
      t,
      f: p.mode === 'pulsar' ? at('formant', u) : at('freq', u),
      dur: 0.01,
      amp: dbToG(at('amp', u)) / (1 + (1.5 * at('depth', u)) / 100),
      pan: at('pan', u),
      pos: at('position', u) / 100,
      ratio: Math.pow(2, at('pitch', u) / 12),
      rev: rand() * 100 < at('reverse', u, false),
      harm: Math.round(at('harmonics', u, false)),
      tilt: at('tilt', u, false) / 100,
      formant: at('formant', u),
      timbre: at('timbre', u, false) / 100,
      morph: at('morph', u, false) / 100,
      tpos: at('tablepos', u, false) / 100,
      pickB: rand() * 100 < at('mixB', u, false),
      seed: Math.floor(rand() * 1e9),
    };
  };

  if (p.mode === 'pulsar') {
    let t = 0;
    let n = 0;
    const cycle = Math.max(1, p.burstOn + p.burstOff);
    while (t < T && ev.length < MAX_EVENTS) {
      const u = t / T;
      const rate = at('rate', u, false);
      const period = 1 / rate;
      const e = base(t);
      e.dur = Math.max(0.0005, (period * at('duty', u, false)) / 100);
      const inBurst = n % cycle < p.burstOn;
      const masked = rand() * 100 < p.maskChance;
      if (inBurst && !masked) ev.push(e);
      n++;
      t += period;
    }
    return ev;
  }

  let t = 0;
  while (t < T && ev.length < MAX_EVENTS) {
    const u = t / T;
    const density = at('density', u, false);
    const e = base(t);
    e.dur = Math.max(0.0008, at('dur', u) / 1000);
    ev.push(e);
    const reg = 1 - p.scatter;
    t += (1 / density) * (reg + p.scatter * -Math.log(Math.max(1e-6, rand())));
  }
  return ev;
}

const winAt = (shape: ParticleProject['shape'], u: number): number => {
  switch (shape) {
    case 'gauss': return Math.exp(-0.5 * Math.pow((u - 0.5) / 0.17, 2));
    case 'expodec': return (u < 0.03 ? u / 0.03 : 1) * Math.exp(-5 * u);
    case 'rexpo': return (u > 0.97 ? (1 - u) / 0.03 : 1) * Math.exp(-5 * (1 - u));
    case 'trap': return Math.min(1, u / 0.15, (1 - u) / 0.15);
    default: return 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
  }
};

// ---------------------------------------------------------------- oscillators

const TABLE = 2048;
const VOWELS: [number, number, number][] = [
  [800, 1150, 2900], // a
  [400, 1700, 2600], // e
  [270, 2140, 2950], // i
  [450, 800, 2830], // o
  [325, 700, 2530], // u
];
const VBW = [80, 90, 120];
const VAMP = [1, 0.5, 0.25];

/** one cycle from a drawn curve, centred and normalised */
export function drawnTable(json: string): Float32Array {
  const pts = parseCurve(json);
  const t = new Float32Array(TABLE);
  let mean = 0;
  for (let i = 0; i < TABLE; i++) { t[i] = evalCurve(pts, i / TABLE) * 2 - 1; mean += t[i]; }
  mean /= TABLE;
  let peak = 1e-6;
  for (let i = 0; i < TABLE; i++) { t[i] -= mean; peak = Math.max(peak, Math.abs(t[i])); }
  for (let i = 0; i < TABLE; i++) t[i] /= peak;
  return t;
}

/** a single cycle cut from a recording at `pos` (0..1): the nearest upward zero crossing, ~cycle-length window */
export function cycleFrom(a: Audio, pos: number): Float32Array {
  const d = a.ch[0];
  const win = Math.min(Math.round(a.sr / 80), d.length - 2);
  let s = Math.floor(clamp(pos, 0, 1) * (d.length - win - 2));
  for (let k = 0; k < win && s + 1 < d.length; k++, s++) if (d[s] <= 0 && d[s + 1] > 0) break;
  const t = new Float32Array(TABLE);
  let mean = 0;
  for (let i = 0; i < TABLE; i++) {
    const q = s + (i / TABLE) * win;
    const i0 = Math.floor(q);
    const f = q - i0;
    t[i] = d[i0] * (1 - f) + d[Math.min(d.length - 1, i0 + 1)] * f;
    mean += t[i];
  }
  mean /= TABLE;
  // cross-fade the ends so the cycle loops without a click
  const x = 64;
  let peak = 1e-6;
  for (let i = 0; i < TABLE; i++) { t[i] -= mean; peak = Math.max(peak, Math.abs(t[i])); }
  for (let i = 0; i < x; i++) { const w = i / x; t[TABLE - x + i] = t[TABLE - x + i] * (1 - w) + t[i] * w; }
  for (let i = 0; i < TABLE; i++) t[i] /= peak;
  return t;
}

export interface Tables {
  drawn: Float32Array;
  /** cached cycles of the wavetable recording, by quantised position */
  cycle: (pos: number) => Float32Array | null;
}

const tlookup = (t: Float32Array, ph: number) => {
  const f = ph - Math.floor(ph);
  const p = f * TABLE;
  const i = Math.floor(p);
  const fr = p - i;
  return t[i] * (1 - fr) + t[(i + 1) % TABLE] * fr;
};

/**
 * A waveform generator for one particle. `ph0` is the start phase, `freq` is cycles per sample (or the pulsaret
 * rate for a pulsar). Returns a function (j, u) -> sample, where j is the sample index and u the position 0..1.
 */
function makeOsc(kind: WaveKind, e: PEvent, freq: number, ph0: number, tables: Tables, rand: () => number, sr: number): (j: number, u: number) => number {
  const tb = e.timbre;
  const TWO = 2 * Math.PI;
  switch (kind) {
    case 'sine': {
      const k = tb * 3;
      return (j) => { const ph = ph0 + freq * j; return Math.sin(TWO * ph + k * Math.sin(TWO * ph)); };
    }
    case 'tri':
    case 'saw':
    case 'square': {
      const drive = 1 + tb * 8;
      const nrm = Math.tanh(drive);
      return (j) => {
        const f = ph0 + freq * j - Math.floor(ph0 + freq * j);
        const x = kind === 'tri' ? (f < 0.5 ? 4 * f - 1 : 3 - 4 * f) : kind === 'saw' ? 2 * f - 1 : f < 0.5 ? 1 : -1;
        return tb > 0 ? Math.tanh(x * drive) / nrm : x;
      };
    }
    case 'pulse': {
      const w = 0.5 - 0.46 * tb;
      return (j) => { const f = ph0 + freq * j - Math.floor(ph0 + freq * j); return (f < w ? 1 : -1) - (2 * w - 1); };
    }
    case 'noise': {
      const a = 1 - tb * 0.97;
      const g = 1 / Math.sqrt(a / (2 - a));
      let lp = 0;
      return () => { lp += a * ((rand() * 2 - 1) - lp); return lp * g * 0.7; };
    }
    case 'additive': {
      const N = Math.max(1, Math.min(Math.round(1 + tb * 31), Math.floor((0.45 * sr) / Math.max(1, freq * sr))));
      let norm = 0;
      for (let k = 1; k <= N; k++) norm += 1 / k;
      return (j) => { let s = 0; const ph = ph0 + freq * j; for (let k = 1; k <= N; k++) s += Math.sin(TWO * k * ph) / k; return s / norm; };
    }
    case 'fm':
    case 'bell': {
      const ratio = kind === 'fm' ? 2 : 3.5;
      const idx = tb * 8;
      return (j) => { const ph = ph0 + freq * j; return Math.sin(TWO * ph + idx * Math.sin(TWO * ratio * ph)); };
    }
    case 'formant': {
      // FOF: three damped sinusoids; the vowel runs a-e-i-o-u with timbre, frequency shifts the whole set
      const pos = tb * 4;
      const i0 = Math.min(3, Math.floor(pos));
      const fr = pos - i0;
      const scale = Math.max(0.5, Math.min(2, (freq * sr) / 800)); // 800 Hz leaves the vowel as tabulated
      const F = [0, 1, 2].map((k) => (VOWELS[i0][k] * (1 - fr) + VOWELS[i0 + 1][k] * fr) * scale);
      return (j) => {
        const t = j / sr;
        let s = 0;
        for (let k = 0; k < 3; k++) s += VAMP[k] * Math.exp(-Math.PI * VBW[k] * t) * Math.sin(TWO * F[k] * t);
        return s * 1.4;
      };
    }
    case 'random': {
      const r = rng(e.seed);
      const n = 8;
      const amps = Array.from({ length: n }, (_, k) => (r() * 2 - 1) / Math.pow(k + 1, 0.5 + (1 - tb) * 1.5));
      const phs = Array.from({ length: n }, () => r());
      let norm = 0;
      for (const a of amps) norm += Math.abs(a);
      return (j) => { let s = 0; const ph = ph0 + freq * j; for (let k = 0; k < n; k++) s += amps[k] * Math.sin(TWO * ((k + 1) * ph + phs[k])); return s / Math.max(1e-6, norm); };
    }
    case 'chirp': {
      const sweep = (tb - 0.5) * 4;
      return (j, u) => Math.sin(TWO * (ph0 + freq * j * Math.pow(2, sweep * (u - 0.5))));
    }
    case 'drawn': {
      const drive = 1 + tb * 8;
      const nrm = Math.tanh(drive);
      return (j) => { const x = tlookup(tables.drawn, ph0 + freq * j); return tb > 0 ? Math.tanh(x * drive) / nrm : x; };
    }
    default: {
      const t = tables.cycle(e.tpos);
      const drive = 1 + tb * 8;
      const nrm = Math.tanh(drive);
      if (!t) return () => 0;
      return (j) => { const x = tlookup(t, ph0 + freq * j); return tb > 0 ? Math.tanh(x * drive) / nrm : x; };
    }
  }
}

/** one cycle of a waveform at a given timbre, for the preview picture */
export function previewCycle(kind: WaveKind, timbre: number, tables: Tables, tpos = 0.5): Float32Array {
  const N = 160;
  const e = { t: 0, f: 1, dur: 1, amp: 1, pan: 0, pos: 0, ratio: 1, rev: false, harm: 1, tilt: 0, formant: 1, timbre, morph: 0, tpos, pickB: false, seed: 7 } as PEvent;
  const sr = 44100;
  const gen = makeOsc(kind, e, 1 / N, 0, tables, rng(3), sr);
  const out = new Float32Array(N * 2);
  for (let j = 0; j < N * 2; j++) out[j] = gen(j, j / (N * 2));
  return out;
}

export function makeTables(p: ParticleProject, table: Audio | null): Tables {
  const cache = new Map<number, Float32Array>();
  return {
    drawn: drawnTable(p.drawn),
    cycle: (pos) => {
      if (!table) return null;
      const q = Math.round(clamp(pos, 0, 1) * 96);
      let t = cache.get(q);
      if (!t) { t = cycleFrom(table, q / 96); cache.set(q, t); }
      return t;
    },
  };
}

export interface ParticleSources {
  a: Audio | null;
  b: Audio | null;
  table: Audio | null;
}

export function renderParticles(p: ParticleProject, events: PEvent[], sr: number, src: ParticleSources): Audio {
  const n = Math.ceil((p.seconds + 0.8) * sr);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rand = rng(p.seed * 3571 + 5);
  const tables = makeTables(p, src.table);
  const useB = p.waveB !== 'none';
  for (const e of events) {
    const start = Math.floor(e.t * sr);
    const len = Math.max(4, Math.floor(e.dur * sr));
    const a = ((clamp(e.pan, -1, 1) + 1) * Math.PI) / 4;
    const gl = Math.cos(a) * e.amp;
    const gr = Math.sin(a) * e.amp;
    if (p.mode === 'granulator') {
      const source = e.pickB && src.b ? src.b : src.a;
      if (!source) continue;
      const sl = source.ch[0].length;
      const rate = e.ratio * (source.sr / sr);
      const span = len * rate;
      const s0 = clamp(e.pos * sl - span / 2, 0, Math.max(0, sl - span - 2));
      for (let j = 0; j < len && start + j < n; j++) {
        const u = j / len;
        const rp = s0 + (e.rev ? len - 1 - j : j) * rate;
        const i0 = Math.floor(rp);
        if (i0 + 1 >= sl) break;
        const fr = rp - i0;
        const w = winAt(p.shape, u);
        const c0 = source.ch[0];
        const c1 = source.ch[source.ch.length > 1 ? 1 : 0];
        L[start + j] += (c0[i0] * (1 - fr) + c0[i0 + 1] * fr) * w * gl;
        R[start + j] += (c1[i0] * (1 - fr) + c1[i0 + 1] * fr) * w * gr;
      }
      continue;
    }
    const ph0 = rand();
    let gen: (j: number, u: number) => number;
    if (p.mode === 'trainlet') {
      const f0 = e.f / sr;
      const slope = 0.55 + 0.45 * e.tilt;
      const nh = Math.max(1, Math.min(e.harm, Math.floor(0.5 / f0)));
      let norm = 0;
      let g = 1;
      for (let k = 1; k <= nh; k++) { norm += g; g *= slope; }
      gen = (j) => {
        let sum = 0;
        let gg = 1;
        for (let k = 1; k <= nh; k++) { sum += gg * Math.cos(2 * Math.PI * k * f0 * j); gg *= slope; }
        return sum / Math.max(1e-6, norm);
      };
    } else {
      const freq = (p.mode === 'pulsar' ? e.formant : e.f) / sr;
      const A = makeOsc(p.wave, e, freq, p.mode === 'pulsar' ? 0 : ph0, tables, rand, sr);
      if (useB && e.morph > 0.001) {
        const B = makeOsc(p.waveB as WaveKind, e, freq, p.mode === 'pulsar' ? 0 : ph0, tables, rand, sr);
        gen = (j, u) => A(j, u) * (1 - e.morph) + B(j, u) * e.morph;
      } else gen = A;
    }
    for (let j = 0; j < len && start + j < n; j++) {
      const u = j / len;
      const x = gen(j, u) * winAt(p.shape, u);
      L[start + j] += x * gl;
      R[start + j] += x * gr;
    }
  }
  let peak = 1e-9;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const g = 0.8 / peak;
  for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
  return { ch: [L, R], sr };
}

// ---------------------------------------------------------------- perceptual hints

export function hintsFor(p: ParticleProject, u: number): { fill: number; lines: string[] } {
  const at = (id: string) => paramAt(p.params[id], pdef(id), u, null);
  const lines: string[] = [];
  if (p.mode === 'pulsar') {
    const rate = at('rate');
    const duty = at('duty');
    lines.push(rate < 10 ? `${rate.toFixed(1)} Hz: heard as a rhythm of separate pulses` : rate < 40 ? `${rate.toFixed(0)} Hz: flutter and roughness, between rhythm and pitch` : `${rate.toFixed(0)} Hz: heard as a pitch at the pulse rate`);
    lines.push(`pulsaret ${Math.round(at('formant'))} Hz fills ${duty.toFixed(0)}% of each period`);
    return { fill: duty / 100, lines };
  }
  const density = at('density');
  const dur = at('dur');
  const fill = (density * dur) / 1000;
  lines.push(dur < 3 ? `${dur.toFixed(1)} ms: clicks, heard as noise and brightness with no pitch` : dur < 30 ? `${dur.toFixed(0)} ms: grains, pitch begins to emerge, shorter means a wider spectrum` : dur < 150 ? `${dur.toFixed(0)} ms: tonelets with a clear pitch that blend into notes` : `${dur.toFixed(0)} ms: long particles, each heard as its own event`);
  lines.push(density < 10 ? `${density.toFixed(0)}/s: separate events` : density < 40 ? `${density.toFixed(0)}/s: rhythm and flutter` : density < 200 ? `${density.toFixed(0)}/s: granular texture` : `${density.toFixed(0)}/s: fused, continuous cloud`);
  lines.push(fill < 0.3 ? 'fill factor below 0.3: sparse, plenty of silence between particles' : fill < 3 ? 'fill factor 0.3 to 3: particles touch and overlap a little: textured' : fill < 30 ? 'fill factor 3 to 30: dense, thick cloud' : 'fill factor above 30: saturated, close to noise');
  return { fill, lines };
}
