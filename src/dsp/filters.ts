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
const hz = (v: number) => `${Math.round(v)} Hz`;
const dB = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
const pct = (v: number) => `${Math.round(v)}%`;
const d2 = (v: number) => v.toFixed(2);
const sec = (v: number) => `${v} s`;

const mapCh = (a: Audio, f: (d: Float32Array, c: number) => Float32Array): Audio => ({ ch: a.ch.map(f), sr: a.sr });
const mixDW = (dry: Float32Array, wet: Float32Array, mix: number) => {
  const o = new Float32Array(dry.length);
  for (let i = 0; i < o.length; i++) o[i] = dry[i] * (1 - mix) + wet[i] * mix;
  return o;
};
const rmsOf = (d: Float32Array) => {
  let s = 0;
  for (let i = 0; i < d.length; i++) s += d[i] * d[i];
  return Math.sqrt(s / Math.max(1, d.length));
};
/** scale `d` so its RMS matches `ref` (never boosting past +40 dB) */
const matchRms = (d: Float32Array, ref: number) => {
  const r = rmsOf(d);
  if (r < 1e-9) return d;
  const g = Math.min(100, ref / r);
  for (let i = 0; i < d.length; i++) d[i] *= g;
  return d;
};

// ---------------------------------------------------------------- core filters

type SvfMode = 'lp' | 'hp' | 'bp' | 'notch';

/**
 * Zavalishin TPT state-variable filter. `fc` may be a number or a per-sample array.
 * `R` is the damping (1/(2Q)); near 0 the filter self-oscillates. `drive` adds tanh saturation inside the loop.
 */
function svf(d: Float32Array, sr: number, fc: number | Float32Array, R: number, mode: SvfMode, drive = 0, kick = false): Float32Array {
  const o = new Float32Array(d.length);
  let s1 = kick ? 1e-3 : 0;
  let s2 = 0;
  const dg = 1 + drive * 4;
  const sat = drive > 0;
  let g = 0;
  let den = 0;
  const fixed = typeof fc === 'number';
  if (fixed) {
    g = Math.tan((Math.PI * clamp(fc, 5, sr * 0.45)) / sr);
    den = 1 / (1 + 2 * R * g + g * g);
  }
  for (let i = 0; i < d.length; i++) {
    if (!fixed) {
      g = Math.tan((Math.PI * clamp((fc as Float32Array)[i], 5, sr * 0.45)) / sr);
      den = 1 / (1 + 2 * R * g + g * g);
    }
    let x = d[i];
    if (sat) x = Math.tanh(x * dg) / dg;
    const hp = (x - (2 * R + g) * s1 - s2) * den;
    let bp = g * hp + s1;
    s1 = g * hp + bp;
    if (sat) s1 = Math.tanh(s1 * 1.2) / 1.2;
    const lp = g * bp + s2;
    s2 = g * bp + lp;
    o[i] = mode === 'lp' ? lp : mode === 'hp' ? hp : mode === 'bp' ? bp * 2 * R : lp + hp;
  }
  return o;
}

interface BQ { b0: number; b1: number; b2: number; a1: number; a2: number }

function biquadCoef(type: 'peak' | 'low' | 'high' | 'notch', sr: number, f: number, gainDb: number, Q: number): BQ {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * clamp(f, 10, sr * 0.45)) / sr;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const alpha = sin / (2 * Math.max(0.05, Q));
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (type === 'peak') {
    b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
  } else if (type === 'notch') {
    b0 = 1; b1 = -2 * cos; b2 = 1;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else {
    const k = 2 * Math.sqrt(A) * alpha;
    if (type === 'low') {
      b0 = A * (A + 1 - (A - 1) * cos + k); b1 = 2 * A * (A - 1 - (A + 1) * cos); b2 = A * (A + 1 - (A - 1) * cos - k);
      a0 = A + 1 + (A - 1) * cos + k; a1 = -2 * (A - 1 + (A + 1) * cos); a2 = A + 1 + (A - 1) * cos - k;
    } else {
      b0 = A * (A + 1 + (A - 1) * cos + k); b1 = -2 * A * (A - 1 + (A + 1) * cos); b2 = A * (A + 1 + (A - 1) * cos - k);
      a0 = A + 1 - (A - 1) * cos + k; a1 = 2 * (A - 1 - (A + 1) * cos); a2 = A + 1 - (A - 1) * cos - k;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function biquad(d: Float32Array, c: BQ): Float32Array {
  const o = new Float32Array(d.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < d.length; i++) {
    const x = d[i];
    const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    o[i] = y;
  }
  return o;
}

/** LFO value 0..1 from phase 0..inf */
function lfoShape(shape: string, t: number, rand: () => number, state: { held: number; cyc: number }): number {
  const f = t - Math.floor(t);
  if (shape === 'sine') return 0.5 - 0.5 * Math.cos(2 * Math.PI * f);
  if (shape === 'tri') return f < 0.5 ? f * 2 : 2 - f * 2;
  if (shape === 'up') return f;
  if (shape === 'down') return 1 - f;
  const cyc = Math.floor(t);
  if (cyc !== state.cyc) {
    state.cyc = cyc;
    state.held = rand();
  }
  return state.held;
}

const SHAPES: [string, string][] = [['sine', 'sine'], ['tri', 'triangle'], ['up', 'ramp up'], ['down', 'ramp down'], ['rand', 'random steps']];

// ---------------------------------------------------------------- modules

const multimode: ModuleDef = {
  id: 'multimode-filter',
  tab: 'filter',
  name: 'Multimode filter',
  blurb: 'low / high / band / notch, can sing',
  about:
    'A state-variable filter modelled on analogue ones. Resonance raises the peak at the cutoff; at the top it self-oscillates and rings with a pitch of its own, even with a quiet input. Drive saturates inside the filter, so loud, resonant settings go gritty rather than harsh.',
  params: [
    SEL('mode', 'Type', 'lp', [['lp', 'low pass'], ['hp', 'high pass'], ['bp', 'band pass'], ['notch', 'notch']]),
    P('freq', 'Cutoff', 20, 18000, 1, 1200, hz),
    P('res', 'Resonance', 0, 100, 1, 30, pct),
    P('drive', 'Drive', 0, 100, 1, 0, pct),
    P('mix', 'Mix', 0, 100, 1, 100, pct),
  ],
  summary: (v) => [`${str(v, 'mode')} ${hz(num(v, 'freq'))}`, `res ${pct(num(v, 'res'))}`],
  process(a, v) {
    const res = num(v, 'res') / 100;
    const R = 0.5 * Math.pow(1 - res, 2.2) + 0.003; // 0.5 = Butterworth-ish ... ~0.003 = self-oscillation
    const mode = str(v, 'mode') as SvfMode;
    const drive = num(v, 'drive') / 100;
    return mapCh(a, (d) => {
      const w = svf(d, a.sr, num(v, 'freq'), R, mode, drive, res > 0.9);
      return mixDW(d, w, num(v, 'mix') / 100);
    });
  },
};

const fixedEq: ModuleDef = {
  id: 'fixed-eq',
  tab: 'filter',
  name: 'Fixed boost or cut',
  blurb: 'one EQ band',
  about: 'A single, steady EQ band: a bell, a shelf at either end, or a notch. Use it to lift or hollow out a frequency region.',
  params: [
    SEL('type', 'Type', 'peak', [['peak', 'bell'], ['low', 'low shelf'], ['high', 'high shelf'], ['notch', 'notch']]),
    P('freq', 'Frequency', 20, 18000, 1, 1000, hz),
    P('gain', 'Gain', -24, 24, 0.5, 6, dB),
    P('q', 'Width (Q)', 0.1, 12, 0.05, 1, d2),
  ],
  summary: (v) => [`${str(v, 'type')} ${hz(num(v, 'freq'))}`, dB(num(v, 'gain'))],
  process(a, v) {
    const c = biquadCoef(str(v, 'type') as 'peak' | 'low' | 'high' | 'notch', a.sr, num(v, 'freq'), num(v, 'gain'), num(v, 'q'));
    return mapCh(a, (d) => biquad(d, c));
  },
};

const sweeping: ModuleDef = {
  id: 'sweeping-filter',
  tab: 'filter',
  name: 'Sweeping filter',
  blurb: 'cutoff moves over time',
  about:
    'A resonant filter whose cutoff travels around a centre frequency. "Cycles" repeats the sweep at a rate; "once across the sound" makes one sweep from start to end. Range is in octaves either side of the centre.',
  params: [
    SEL('mode', 'Motion', 'rate', [['rate', 'cycles (rate)'], ['once', 'once across the sound']]),
    SEL('type', 'Type', 'bp', [['lp', 'low pass'], ['hp', 'high pass'], ['bp', 'band pass'], ['notch', 'notch']]),
    P('center', 'Centre', 50, 12000, 1, 1000, hz),
    P('range', 'Range', 0, 4, 0.05, 2, (v) => `±${v.toFixed(2)} oct`),
    P('rate', 'Rate', 0.02, 20, 0.02, 0.5, (v) => `${v.toFixed(2)} Hz`),
    SEL('shape', 'Shape', 'sine', SHAPES),
    P('res', 'Resonance', 0, 100, 1, 60, pct),
    P('seed', 'Seed', 1, 999, 1, 1),
  ],
  summary: (v) => [`${str(v, 'type')} ${hz(num(v, 'center'))}`, `±${num(v, 'range')} oct`],
  process(a, v) {
    const rand = rng(num(v, 'seed') * 313);
    const st = { held: 0.5, cyc: -1 };
    const n = a.ch[0].length;
    const fc = new Float32Array(n);
    const once = str(v, 'mode') === 'once';
    for (let i = 0; i < n; i++) {
      const t = once ? i / (n - 1) : (i / a.sr) * num(v, 'rate');
      const l = once ? t : lfoShape(str(v, 'shape'), t, rand, st);
      fc[i] = num(v, 'center') * Math.pow(2, (l * 2 - 1) * num(v, 'range'));
    }
    const R = 0.5 * Math.pow(1 - num(v, 'res') / 100, 2.2) + 0.01;
    const mode = str(v, 'type') as SvfMode;
    return mapCh(a, (d) => svf(d, a.sr, fc, R, mode, 0));
  },
};

const comb: ModuleDef = {
  id: 'comb',
  tab: 'filter',
  name: 'Comb filter',
  blurb: 'tuned echo that rings a pitch',
  about:
    'A very short delay fed back on itself rings at the pitch of its delay time (frequency sets the pitch). Feedback is how long it rings; negative feedback sounds hollow, an octave lower. Damping darkens each repeat. Feed-forward only gives a notched, phasey tone with no ringing.',
  params: [
    SEL('type', 'Type', 'fb', [['fb', 'feedback (rings)'], ['ff', 'feed-forward (notches)']]),
    P('freq', 'Pitch', 30, 4000, 0.5, 220, hz),
    P('fb', 'Feedback', -98, 98, 1, 85, (v) => `${v}%`),
    P('damp', 'Damping', 0, 100, 1, 30, pct),
    P('mix', 'Mix', 0, 100, 1, 70, pct),
  ],
  summary: (v) => [`${str(v, 'type')} ${hz(num(v, 'freq'))}`, `fb ${num(v, 'fb')}%`],
  process(a, v) {
    const D = a.sr / num(v, 'freq');
    const fb = num(v, 'fb') / 100;
    const ff = str(v, 'type') === 'ff';
    const damp = 1 - (num(v, 'damp') / 100) * 0.9; // one-pole coefficient (1 = bright)
    return mapCh(a, (d) => {
      const n = d.length;
      const size = Math.ceil(D) + 4;
      const buf = new Float32Array(size);
      const y = new Float32Array(n);
      let w = 0;
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const rp = (w - D + size * 2) % size;
        const i0 = Math.floor(rp);
        const fr = rp - i0;
        const del = buf[i0 % size] * (1 - fr) + buf[(i0 + 1) % size] * fr;
        if (ff) {
          buf[w] = d[i];
          y[i] = d[i] + fb * del;
        } else {
          lp += damp * (del - lp);
          const out = d[i] + fb * lp;
          buf[w] = out;
          y[i] = out;
        }
        w = (w + 1) % size;
      }
      let o = y;
      if (!ff) matchRms(o, rmsOf(d) * 1.5);
      o = mixDW(d, o, num(v, 'mix') / 100);
      return o;
    });
  },
};

const phaser: ModuleDef = {
  id: 'phaser',
  tab: 'filter',
  name: 'Allpass / phaser',
  blurb: 'moving notches',
  about: 'A chain of allpass filters mixed with the dry sound creates notches that sweep up and down. More stages, more notches. Feedback makes them sharper and more vocal. Stereo offset swings the left and right sweeps apart.',
  params: [
    P('stages', 'Stages', 2, 16, 2, 6),
    P('center', 'Centre', 100, 6000, 1, 800, hz),
    P('range', 'Range', 0, 3, 0.05, 1.5, (v) => `±${v.toFixed(2)} oct`),
    P('rate', 'Rate', 0.02, 10, 0.02, 0.4, (v) => `${v.toFixed(2)} Hz`),
    P('fb', 'Feedback', 0, 95, 1, 40, pct),
    P('stereo', 'Stereo offset', 0, 180, 1, 90, (v) => `${v}°`),
    P('mix', 'Mix', 0, 100, 1, 50, pct),
  ],
  summary: (v) => [`${num(v, 'stages')} stages`, `${num(v, 'rate').toFixed(2)} Hz`],
  process(a, v) {
    const S = num(v, 'stages');
    const fb = num(v, 'fb') / 100;
    return mapCh(a, (d, c) => {
      const n = d.length;
      const z = new Float64Array(S);
      const o = new Float32Array(n);
      const off = c === 1 ? num(v, 'stereo') / 360 : 0;
      let last = 0;
      for (let i = 0; i < n; i++) {
        const l = 0.5 - 0.5 * Math.cos(2 * Math.PI * ((i / a.sr) * num(v, 'rate') + off));
        const f = num(v, 'center') * Math.pow(2, (l * 2 - 1) * num(v, 'range'));
        const t = Math.tan((Math.PI * clamp(f, 20, a.sr * 0.45)) / a.sr);
        const k = (t - 1) / (t + 1);
        let x = d[i] + fb * last;
        for (let s = 0; s < S; s++) {
          const y = k * x + z[s];
          z[s] = x - k * y;
          x = y;
        }
        last = x;
        const m = num(v, 'mix') / 200;
        o[i] = d[i] * (1 - m) + x * m;
      }
      return o;
    });
  },
};

const filterbank: ModuleDef = {
  id: 'filterbank',
  tab: 'filter',
  name: 'Filterbank',
  blurb: 'many narrow bands, each with its own level',
  about:
    'Splits the sound into narrow bands spaced evenly in pitch and sets each band\'s level separately. Pattern chooses how: every other band, a random pick (reseed it), or a tilt. With narrow bands and few of them it turns any sound into a hollow, whistling chord.',
  params: [
    P('bands', 'Bands', 3, 32, 1, 12),
    P('low', 'Lowest', 40, 2000, 1, 150, hz),
    P('high', 'Highest', 1000, 16000, 1, 6000, hz),
    P('q', 'Narrowness', 1, 60, 0.5, 12, d2),
    SEL('pattern', 'Pattern', 'alt', [['all', 'all bands'], ['alt', 'every other band'], ['rand', 'random pick'], ['tilt', 'tilt (bright → dark)']]),
    P('seed', 'Seed', 1, 999, 1, 5),
    P('mix', 'Mix', 0, 100, 1, 100, pct),
  ],
  summary: (v) => [`${num(v, 'bands')} bands`, str(v, 'pattern')],
  process(a, v) {
    const B = num(v, 'bands');
    const rand = rng(num(v, 'seed') * 91);
    const gains: number[] = [];
    for (let b = 0; b < B; b++) {
      const p = str(v, 'pattern');
      gains.push(p === 'all' ? 1 : p === 'alt' ? (b % 2 ? 0 : 1) : p === 'rand' ? (rand() < 0.5 ? 1 : 0.1) : 1 - b / B);
    }
    const R = 1 / (2 * num(v, 'q'));
    return mapCh(a, (d) => {
      const sum = new Float32Array(d.length);
      for (let b = 0; b < B; b++) {
        if (gains[b] < 0.01) continue;
        const f = num(v, 'low') * Math.pow(num(v, 'high') / num(v, 'low'), B === 1 ? 0 : b / (B - 1));
        const w = svf(d, a.sr, f, R, 'bp');
        for (let i = 0; i < sum.length; i++) sum[i] += w[i] * gains[b];
      }
      matchRms(sum, rmsOf(d));
      return mixDW(d, sum, num(v, 'mix') / 100);
    });
  },
};

const iterated: ModuleDef = {
  id: 'iterated-filter',
  tab: 'filter',
  name: 'Iterated filtering',
  blurb: 'the same filter, again and again',
  about: 'Runs a band-pass filter over the sound several times, each pass narrower and drifting in frequency. Each pass keeps only what the last let through, so the sound is distilled toward a thin, pitched residue.',
  params: [
    P('passes', 'Passes', 1, 12, 1, 4),
    P('freq', 'Start frequency', 50, 12000, 1, 800, hz),
    P('drift', 'Drift per pass', -1, 1, 0.05, 0.25, (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} oct`),
    P('q', 'Start narrowness', 0.5, 30, 0.5, 2, d2),
    P('grow', 'Narrowing', 1, 3, 0.05, 1.5, (v) => `×${v.toFixed(2)}`),
  ],
  summary: (v) => [`${num(v, 'passes')} passes`, hz(num(v, 'freq'))],
  process(a, v) {
    return mapCh(a, (d) => {
      const ref = rmsOf(d);
      let cur: Float32Array = d;
      for (let p = 0; p < num(v, 'passes'); p++) {
        const f = num(v, 'freq') * Math.pow(2, num(v, 'drift') * p);
        const q = num(v, 'q') * Math.pow(num(v, 'grow'), p);
        cur = svf(cur, a.sr, f, 1 / (2 * q), 'bp');
        matchRms(cur, ref);
      }
      return cur;
    });
  },
};

const SCALES: Record<string, (k: number) => number> = {
  harm: (k) => k + 1,
  odd: (k) => 2 * k + 1,
  fifths: (k) => Math.pow(1.5, k),
  inharm: (k) => Math.sqrt(1 + 2.4 * k * k) * 1.0 + k * 0.17,
  pent: (k) => Math.pow(2, [0, 2, 4, 7, 9][k % 5] / 12 + Math.floor(k / 5)),
};

const resonators: ModuleDef = {
  id: 'resonator-bank',
  tab: 'filter',
  name: 'Resonator bank',
  blurb: 'dust or the sound rings tuned strings',
  about:
    'A set of very narrow resonators tuned to a root note and a spacing. Excite them with the sound itself, with random dust clicks (gentle, shimmering clouds) or both. Decay is how long each rings. Think of it as tuning any sound to a chord, or playing a metal plate with confetti.',
  params: [
    SEL('exciter', 'Excited by', 'input', [['input', 'the sound'], ['dust', 'dust clicks'], ['both', 'both']]),
    P('root', 'Root', 30, 2000, 0.5, 110, hz),
    SEL('spacing', 'Spacing', 'harm', [['harm', 'harmonics'], ['odd', 'odd harmonics'], ['fifths', 'stacked fifths'], ['inharm', 'inharmonic (metal)'], ['pent', 'pentatonic']]),
    P('count', 'Resonators', 1, 32, 1, 10),
    P('decay', 'Ring time', 0.05, 12, 0.05, 1.5, sec),
    P('dust', 'Dust density', 1, 400, 1, 40, (v) => `${v}/s`),
    P('mix', 'Mix', 0, 100, 1, 80, pct),
    P('seed', 'Seed', 1, 999, 1, 9),
  ],
  summary: (v) => [`${num(v, 'count')} × ${str(v, 'spacing')}`, `root ${hz(num(v, 'root'))}`],
  process(a, v) {
    const f = SCALES[str(v, 'spacing')];
    const freqs: number[] = [];
    for (let k = 0; k < num(v, 'count'); k++) {
      const fr = num(v, 'root') * f(k);
      if (fr < a.sr * 0.45) freqs.push(fr);
    }
    const ex = str(v, 'exciter');
    return mapCh(a, (d, c) => {
      const n = d.length;
      const rand = rng(num(v, 'seed') * 17 + c * 1000);
      let src = d;
      if (ex !== 'input') {
        const dust = new Float32Array(n);
        const p = num(v, 'dust') / a.sr;
        for (let i = 0; i < n; i++) if (rand() < p) dust[i] = (rand() * 2 - 1) * 0.8 + 0.1;
        if (ex === 'dust') src = dust;
        else {
          src = new Float32Array(n);
          for (let i = 0; i < n; i++) src[i] = d[i] + dust[i];
        }
      }
      const sum = new Float32Array(n);
      for (const fr of freqs) {
        const bw = 6.91 / (Math.PI * num(v, 'decay'));
        const q = clamp(fr / bw, 2, 8000);
        const w = svf(src, a.sr, fr, 1 / (2 * q), 'bp');
        for (let i = 0; i < n; i++) sum[i] += w[i];
      }
      const ref = ex === 'dust' ? 0.15 : rmsOf(d);
      matchRms(sum, ref);
      return mixDW(d, sum, ex === 'dust' ? Math.max(num(v, 'mix') / 100, 0.001) : num(v, 'mix') / 100);
    });
  },
};

const VOWELS: Record<string, [number, number, number]> = {
  a: [800, 1150, 2900],
  e: [400, 1700, 2600],
  i: [270, 2140, 2950],
  o: [450, 800, 2830],
  u: [325, 700, 2530],
};
const vowelOpts: [string, string][] = [['a', 'a (father)'], ['e', 'e (bed)'], ['i', 'i (feet)'], ['o', 'o (more)'], ['u', 'u (boot)']];

const formant: ModuleDef = {
  id: 'formant-filter',
  tab: 'filter',
  name: 'Formant filter',
  blurb: 'make it speak vowels',
  about: 'Three narrow resonances tuned like the human mouth give any sound a vowel colour. Morph slides from the first vowel to the second; set it to "once across the sound" to make the sound say one vowel turning into the other. Shift moves all formants up or down, for a smaller or larger mouth.',
  params: [
    SEL('from', 'Vowel', 'a', vowelOpts),
    SEL('to', 'Second vowel', 'i', vowelOpts),
    SEL('motion', 'Morph', 'fixed', [['fixed', 'fixed amount'], ['once', 'once across the sound']]),
    P('morph', 'Morph amount', 0, 100, 1, 0, pct),
    P('shift', 'Shift', -12, 12, 0.5, 0, (v) => `${v > 0 ? '+' : ''}${v} st`),
    P('q', 'Sharpness', 2, 30, 0.5, 9, d2),
    P('mix', 'Mix', 0, 100, 1, 100, pct),
  ],
  summary: (v) => [`${str(v, 'from')} → ${str(v, 'to')}`, str(v, 'motion') === 'once' ? 'sweeps' : pct(num(v, 'morph'))],
  process(a, v) {
    const A = VOWELS[str(v, 'from')];
    const B = VOWELS[str(v, 'to')];
    const sh = Math.pow(2, num(v, 'shift') / 12);
    const n = a.ch[0].length;
    const once = str(v, 'motion') === 'once';
    const tracks = A.map((fa, k) => {
      const t = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const m = once ? i / (n - 1) : num(v, 'morph') / 100;
        t[i] = (fa + (B[k] - fa) * m) * sh;
      }
      return t;
    });
    const R = 1 / (2 * num(v, 'q'));
    return mapCh(a, (d) => {
      const sum = new Float32Array(d.length);
      tracks.forEach((tr, k) => {
        const w = svf(d, a.sr, tr, R, 'bp');
        const g = k === 0 ? 1 : k === 1 ? 0.7 : 0.4;
        for (let i = 0; i < sum.length; i++) sum[i] += w[i] * g;
      });
      matchRms(sum, rmsOf(d));
      return mixDW(d, sum, num(v, 'mix') / 100);
    });
  },
};

const EQ_BANDS = [63, 125, 250, 500, 1000, 2000, 4000, 8000];
const graphicEq: ModuleDef = {
  id: 'graphic-eq',
  tab: 'filter',
  name: 'Graphic EQ',
  blurb: '8 fixed bands',
  about: 'Eight bell filters an octave apart, from 63 Hz to 8 kHz. Raise or lower each band to reshape the tone.',
  params: EQ_BANDS.map((f, i) => P(`b${i}`, f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`, -18, 18, 0.5, 0, dB)),
  summary: (v) => [EQ_BANDS.map((_, i) => Math.round(num(v, `b${i}`))).join(' ')],
  process(a, v) {
    const coefs = EQ_BANDS.map((f, i) => (Math.abs(num(v, `b${i}`)) < 0.05 ? null : biquadCoef('peak', a.sr, f, num(v, `b${i}`), 1.1)));
    return mapCh(a, (d) => {
      let cur = d;
      for (const c of coefs) if (c) cur = biquad(cur, c);
      return cur;
    });
  },
};

const bandSplit: ModuleDef = {
  id: 'band-split',
  tab: 'filter',
  name: 'Band split',
  blurb: 'low / mid / high with their own levels',
  about: 'Divides the sound at two frequencies into low, mid and high bands and sets each band\'s level (-60 dB is effectively off). The bands are made by subtraction, so at 0 dB each they add back to exactly the original. Invert flips the phase of one band, which hollows the sound where the bands overlap.',
  params: [
    P('f1', 'Low / mid', 40, 4000, 1, 250, hz),
    P('f2', 'Mid / high', 400, 16000, 1, 3000, hz),
    P('gl', 'Low level', -60, 12, 0.5, 0, dB),
    P('gm', 'Mid level', -60, 12, 0.5, 0, dB),
    P('gh', 'High level', -60, 12, 0.5, 0, dB),
    SEL('invert', 'Invert phase of', 'none', [['none', 'none'], ['low', 'low'], ['mid', 'mid'], ['high', 'high']]),
  ],
  summary: (v) => [`${num(v, 'f1')} / ${num(v, 'f2')} Hz`, `${Math.round(num(v, 'gl'))}/${Math.round(num(v, 'gm'))}/${Math.round(num(v, 'gh'))} dB`],
  process(a, v) {
    const g = (k: string, id: string) => (num(v, k) <= -59.5 ? 0 : Math.pow(10, num(v, k) / 20)) * (str(v, 'invert') === id ? -1 : 1);
    const gl = g('gl', 'low');
    const gm = g('gm', 'mid');
    const gh = g('gh', 'high');
    const lr = (d: Float32Array, f: number) => {
      const o = d.slice();
      for (let k = 0; k < 2; k++) {
        const r = svf(o, a.sr, f, Math.SQRT1_2, 'lp');
        o.set(r);
      }
      return o;
    };
    return mapCh(a, (d) => {
      const low = lr(d, num(v, 'f1'));
      const rest = d.map((x, i) => x - low[i]);
      const mid = lr(rest as Float32Array, num(v, 'f2'));
      const o = new Float32Array(d.length);
      for (let i = 0; i < o.length; i++) o[i] = low[i] * gl + mid[i] * gm + (rest[i] - mid[i]) * gh;
      return o;
    });
  },
};

export const FILTER_MODULES: ModuleDef[] = [
  multimode,
  fixedEq,
  sweeping,
  comb,
  phaser,
  filterbank,
  iterated,
  resonators,
  formant,
  graphicEq,
  bandSplit,
];
