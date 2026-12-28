import type { Audio, ModuleDef, NumParam, SelParam, Values } from './types';
import { clamp, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;

const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({
  kind: 'sel', id, label, def, options: options.map(([value, text]) => ({ value, label: text })),
});
const hz = (v: number) => (v < 10 ? `${v.toFixed(2)} Hz` : `${Math.round(v)} Hz`);
const pct = (v: number) => `${Math.round(v)}%`;
const ms = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`;
const mapCh = (a: Audio, f: (d: Float32Array, c: number) => Float32Array): Audio => ({ ch: a.ch.map(f), sr: a.sr });
const TAU = Math.PI * 2;

const rd = (d: Float32Array, p: number) => {
  if (p <= 0) return d[0] ?? 0;
  const i = Math.floor(p);
  if (i >= d.length - 1) return d[d.length - 1] ?? 0;
  const f = p - i;
  return d[i] * (1 - f) + d[i + 1] * f;
};
const wave = (shape: string, ph: number): number => {
  const f = ph - Math.floor(ph);
  if (shape === 'tri') return f < 0.5 ? 4 * f - 1 : 3 - 4 * f;
  if (shape === 'square') return f < 0.5 ? 1 : -1;
  if (shape === 'saw') return 2 * f - 1;
  return Math.sin(TAU * f);
};
const SHAPES: [string, string][] = [['sine', 'sine'], ['tri', 'triangle'], ['square', 'square'], ['saw', 'saw']];

/** smooth random signal in -1..1 with roughly `rate` changes per second */
function smoothNoise(n: number, sr: number, rate: number, seed: number): Float32Array {
  const rand = rng(seed);
  const o = new Float32Array(n);
  const step = Math.max(2, sr / rate);
  let a = rand() * 2 - 1;
  let b = rand() * 2 - 1;
  let next = step;
  let t0 = 0;
  for (let i = 0; i < n; i++) {
    if (i >= next) {
      a = b;
      b = rand() * 2 - 1;
      t0 = next;
      next += step;
    }
    const f = (i - t0) / step;
    const s = f * f * (3 - 2 * f);
    o[i] = a + (b - a) * s;
  }
  return o;
}

// ---------------------------------------------------------------- Hilbert / frequency shifter

function hilbertTaps(N: number): Float32Array {
  const h = new Float32Array(N);
  const c = (N - 1) / 2;
  for (let i = 0; i < N; i++) {
    const k = i - c;
    if (k % 2 !== 0) {
      const win = 0.54 + 0.46 * Math.cos((Math.PI * k) / (c + 1));
      h[i] = (2 / (Math.PI * k)) * win;
    }
  }
  return h;
}

function shiftFrequency(d: Float32Array, sr: number, shift: number): Float32Array {
  const N = 255;
  const h = hilbertTaps(N);
  const c = (N - 1) / 2;
  const n = d.length;
  const o = new Float32Array(n);
  const w = (TAU * shift) / sr;
  for (let i = 0; i < n; i++) {
    let q = 0;
    for (let k = 0; k < N; k += 2) {
      const j = i - k + c;
      if (j >= 0 && j < n && h[k] !== 0) q += h[k] * d[j];
    }
    const re = d[i];
    o[i] = re * Math.cos(w * i) - q * Math.sin(w * i);
  }
  return o;
}

// ---------------------------------------------------------------- modules

const ringMod: ModuleDef = {
  id: 'ring-mod',
  tab: 'mod',
  name: 'Ring modulation',
  blurb: 'metallic, bell-like sidebands',
  about: 'Multiplies the sound by a tone. Every frequency in the sound is replaced by its sum and difference with the tone, so pitches turn inharmonic and metallic. Low carrier frequencies wobble the sound; high ones transform it entirely.',
  params: [P('freq', 'Carrier', 0.5, 5000, 0.5, 220, hz), SEL('shape', 'Carrier shape', 'sine', SHAPES), P('mix', 'Mix', 0, 100, 1, 100, pct)],
  summary: (v) => [hz(num(v, 'freq')), str(v, 'shape')],
  process(a, v) {
    const m = num(v, 'mix') / 100;
    return mapCh(a, (d) => d.map((x, i) => x * (1 - m) + x * wave(str(v, 'shape'), (num(v, 'freq') * i) / a.sr) * m));
  },
};

const ampMod: ModuleDef = {
  id: 'amp-mod',
  tab: 'mod',
  name: 'Amplitude modulation',
  blurb: 'carrier plus sidebands',
  about: 'Like ring modulation, but part of the original sound stays: depth 0 is untouched, depth 100 is exactly a ring modulator. Low rates are tremolo; above about 20 Hz you get buzzing sidebands next to every original pitch.',
  params: [P('freq', 'Rate', 0.1, 4000, 0.1, 30, hz), SEL('shape', 'Shape', 'sine', SHAPES), P('depth', 'Depth', 0, 100, 1, 60, pct)],
  summary: (v) => [hz(num(v, 'freq')), pct(num(v, 'depth'))],
  process(a, v) {
    const dp = num(v, 'depth') / 100;
    return mapCh(a, (d) => d.map((x, i) => x * (1 - dp + dp * wave(str(v, 'shape'), (num(v, 'freq') * i) / a.sr))));
  },
};

const freqShift: ModuleDef = {
  id: 'freq-shift',
  tab: 'mod',
  name: 'Frequency shifter',
  blurb: 'every partial moves by the same Hz',
  about: 'Adds a fixed number of hertz to every frequency (single-sideband). Unlike a pitch shift, harmonics are pushed out of tune with each other: small shifts give a slow phasing swirl, large ones make bells and then strange, inharmonic textures. Negative shifts move downward.',
  params: [P('shift', 'Shift', -2000, 2000, 0.5, 40, (v) => `${v > 0 ? '+' : ''}${v} Hz`), P('mix', 'Mix', 0, 100, 1, 100, pct)],
  summary: (v) => [`${num(v, 'shift') > 0 ? '+' : ''}${num(v, 'shift')} Hz`],
  process(a, v) {
    const m = num(v, 'mix') / 100;
    return mapCh(a, (d) => {
      const sh = shiftFrequency(d, a.sr, num(v, 'shift'));
      return d.map((x, i) => x * (1 - m) + sh[i] * m);
    });
  },
};

const fmMod: ModuleDef = {
  id: 'fm',
  tab: 'mod',
  name: 'FM',
  blurb: 'the sound is frequency-modulated',
  about: 'Wobbles the playback position of the sound with a tone, which is frequency modulation. At low rates it is vibrato; at audio rates it grows sidebands. Index is how far the position swings; the bigger it is, the wilder the spectrum.',
  params: [P('freq', 'Modulator', 0.1, 4000, 0.1, 120, hz), P('index', 'Index', 0, 100, 0.5, 6, (v) => `${v}`), SEL('shape', 'Shape', 'sine', SHAPES), P('mix', 'Mix', 0, 100, 1, 100, pct)],
  summary: (v) => [hz(num(v, 'freq')), `index ${num(v, 'index')}`],
  process(a, v) {
    const m = num(v, 'mix') / 100;
    // peak speed deviation of the playback = index / 100 (index 100 swings the speed by +-100%)
    const amp = (num(v, 'index') * 0.01 * a.sr) / (TAU * num(v, 'freq'));
    return mapCh(a, (d) => d.map((x, i) => x * (1 - m) + rd(d, i - amp * (1 + wave(str(v, 'shape'), (num(v, 'freq') * i) / a.sr))) * m));
  },
};

const noiseMod: ModuleDef = {
  id: 'noise-mod',
  tab: 'mod',
  name: 'Noise modulation',
  blurb: 'random amplitude flicker',
  about: 'Multiplies the sound by smoothed random noise. Rate is how fast the noise changes: slow rates make the level drift, fast rates give a rough crackling texture. Depth blends between untouched and fully modulated.',
  params: [P('rate', 'Rate', 0.2, 2000, 0.2, 18, hz), P('depth', 'Depth', 0, 100, 1, 70, pct), P('seed', 'Seed', 1, 999, 1, 3)],
  summary: (v) => [hz(num(v, 'rate')), pct(num(v, 'depth'))],
  process(a, v) {
    return mapCh(a, (d, c) => {
      const nz = smoothNoise(d.length, a.sr, num(v, 'rate'), num(v, 'seed') * 97 + c * 31);
      const dp = num(v, 'depth') / 100;
      return d.map((x, i) => x * (1 - dp + dp * (0.5 + 0.5 * nz[i])));
    });
  },
};

/** modulated delay core for chorus / flanger / waver */
function modDelay(d: Float32Array, _sr: number, base: number, depth: number, lfo: (i: number) => number, fb = 0): Float32Array {
  const n = d.length;
  const size = Math.ceil(base + depth + 4);
  const buf = new Float32Array(size);
  const o = new Float32Array(n);
  let w = 0;
  for (let i = 0; i < n; i++) {
    const t = base + depth * lfo(i);
    const p = w - t;
    const pp = ((p % size) + size) % size;
    const i0 = Math.floor(pp);
    const f = pp - i0;
    const y = buf[i0] * (1 - f) + buf[(i0 + 1) % size] * f;
    buf[w] = d[i] + fb * y;
    w = (w + 1) % size;
    o[i] = y;
  }
  return o;
}

const chorus: ModuleDef = {
  id: 'chorus',
  tab: 'mod',
  name: 'Chorus',
  blurb: 'many slightly detuned copies',
  about: 'Several copies of the sound, each delayed by a slowly moving amount, so each is slightly out of tune and out of time with the others. The result thickens and widens the sound, like an ensemble.',
  params: [P('voices', 'Voices', 1, 8, 1, 3), P('delay', 'Delay', 5, 50, 0.5, 18, ms), P('depth', 'Depth', 0, 20, 0.1, 4, ms), P('rate', 'Rate', 0.05, 8, 0.05, 0.6, hz), P('mix', 'Mix', 0, 100, 1, 50, pct)],
  summary: (v) => [`${num(v, 'voices')} voices`, hz(num(v, 'rate'))],
  process(a, v) {
    const V = num(v, 'voices');
    const mix = num(v, 'mix') / 100;
    return mapCh(a, (d, c) => {
      const sum = new Float32Array(d.length);
      for (let k = 0; k < V; k++) {
        const ph = k / V + c * 0.13;
        const rate = num(v, 'rate') * (1 + k * 0.17);
        const w = modDelay(d, a.sr, (num(v, 'delay') / 1000) * a.sr, (num(v, 'depth') / 1000) * a.sr, (i) => Math.sin(TAU * ((rate * i) / a.sr + ph)));
        for (let i = 0; i < sum.length; i++) sum[i] += w[i] / V;
      }
      return d.map((x, i) => x * (1 - mix * 0.5) + sum[i] * mix * 0.7);
    });
  },
};

const flanger: ModuleDef = {
  id: 'flanger',
  tab: 'mod',
  name: 'Flanger',
  blurb: 'a sweeping comb',
  about: 'A very short, moving delay mixed with the sound makes a comb of notches that sweeps like a jet passing. Feedback makes it ring and whistle; negative feedback gives a hollower, more nasal sweep.',
  params: [P('delay', 'Delay', 0.2, 10, 0.1, 2, ms), P('depth', 'Sweep', 0, 10, 0.1, 1.6, ms), P('rate', 'Rate', 0.02, 10, 0.02, 0.25, hz), P('fb', 'Feedback', -95, 95, 1, 55, pct), P('mix', 'Mix', 0, 100, 1, 50, pct)],
  summary: (v) => [hz(num(v, 'rate')), `fb ${num(v, 'fb')}%`],
  process(a, v) {
    const mix = num(v, 'mix') / 100;
    return mapCh(a, (d, c) => {
      const base = (num(v, 'delay') / 1000) * a.sr;
      const w = modDelay(d, a.sr, base, Math.min(base - 1, (num(v, 'depth') / 1000) * a.sr), (i) => 0.5 + 0.5 * Math.sin(TAU * ((num(v, 'rate') * i) / a.sr + c * 0.25)), num(v, 'fb') / 100);
      return d.map((x, i) => x * (1 - mix * 0.5) + w[i] * mix * 0.7);
    });
  },
};

const shudder: ModuleDef = {
  id: 'shudder',
  tab: 'mod',
  name: 'Shudder',
  blurb: 'random fast stutters of level',
  about: 'Random amplitude steps at a fast rate: the sound shivers and breaks into tiny pieces of different loudness. Irregularity moves from a regular pulse to a messy scatter. Smoothing rounds the steps.',
  params: [P('rate', 'Rate', 2, 200, 0.5, 24, hz), P('depth', 'Depth', 0, 100, 1, 80, pct), P('irregular', 'Irregularity', 0, 100, 1, 50, pct), P('smooth', 'Smoothing', 0, 100, 1, 25, pct), P('seed', 'Seed', 1, 999, 1, 8)],
  summary: (v) => [hz(num(v, 'rate')), pct(num(v, 'depth'))],
  process(a, v) {
    return mapCh(a, (d, c) => {
      const rand = rng(num(v, 'seed') * 59 + c * 7);
      const g = new Float32Array(d.length);
      let i = 0;
      while (i < d.length) {
        const len = Math.max(8, Math.round((a.sr / num(v, 'rate')) * (1 + (rand() * 2 - 1) * (num(v, 'irregular') / 100) * 0.9)));
        const lvl = 1 - (num(v, 'depth') / 100) * rand();
        for (let k = 0; k < len && i < d.length; k++, i++) g[i] = lvl;
      }
      // smoothing = one-pole on the gain curve
      const a1 = Math.exp(-1 / (Math.max(0.0002, (num(v, 'smooth') / 100) * 0.012) * a.sr));
      let y = 1;
      return d.map((x, k) => {
        y = a1 * y + (1 - a1) * g[k];
        return x * y;
      });
    });
  },
};

const waver: ModuleDef = {
  id: 'waver',
  tab: 'mod',
  name: 'Waver',
  blurb: 'random pitch wobble',
  about: 'Slow random wandering of pitch, like a worn tape or a wavering voice. Depth is how many cents it strays; Rate is how quickly the wander changes direction.',
  params: [P('depth', 'Depth', 0, 100, 0.5, 20, (v) => `${v} cents`), P('rate', 'Rate', 0.1, 30, 0.1, 3, hz), P('seed', 'Seed', 1, 999, 1, 12)],
  summary: (v) => [`${num(v, 'depth')} cents`, hz(num(v, 'rate'))],
  process(a, v) {
    return mapCh(a, (d, c) => {
      const nz = smoothNoise(d.length, a.sr, num(v, 'rate'), num(v, 'seed') * 43 + c * 5);
      // cents of detune -> speed ratio -> position offset by integrating
      const o = new Float32Array(d.length);
      let pos = 0;
      for (let i = 0; i < d.length; i++) {
        o[i] = rd(d, pos);
        pos += Math.pow(2, (nz[i] * num(v, 'depth')) / 1200);
        if (pos > i + 0.5 * a.sr) pos = i + 0.5 * a.sr;
        if (pos < i - 0.5 * a.sr) pos = i - 0.5 * a.sr;
      }
      return o;
    });
  },
};

const autoPan: ModuleDef = {
  id: 'auto-pan',
  tab: 'mod',
  name: 'Auto-pan',
  blurb: 'the sound moves across the field',
  about: 'Swings the sound between left and right with a low-frequency oscillator. A mono sound becomes stereo. Depth 100 sweeps hard to each side; a square shape jumps between them.',
  params: [P('rate', 'Rate', 0.02, 20, 0.02, 0.5, hz), P('depth', 'Depth', 0, 100, 1, 100, pct), SEL('shape', 'Shape', 'sine', SHAPES)],
  summary: (v) => [hz(num(v, 'rate')), pct(num(v, 'depth'))],
  process(a, v) {
    const L = a.ch[0];
    const R = a.ch[1] ?? a.ch[0];
    const lo = new Float32Array(L.length);
    const ro = new Float32Array(L.length);
    const dp = num(v, 'depth') / 100;
    for (let i = 0; i < L.length; i++) {
      const p = clamp(0.5 + 0.5 * dp * wave(str(v, 'shape'), (num(v, 'rate') * i) / a.sr), 0, 1);
      lo[i] = L[i] * Math.cos((p * Math.PI) / 2) * Math.SQRT2;
      ro[i] = R[i] * Math.sin((p * Math.PI) / 2) * Math.SQRT2;
    }
    return { ch: [lo, ro], sr: a.sr };
  },
};

export const MOD_MODULES: ModuleDef[] = [ringMod, ampMod, freqShift, fmMod, noiseMod, chorus, flanger, shudder, waver, autoPan];
