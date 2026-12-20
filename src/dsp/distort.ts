import type { Audio, ModuleDef, NumParam, SelParam, Values } from './types';
import { clamp, onePoleLP, rng, tapeColor } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;

const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({
  kind: 'sel', id, label, def, options: options.map(([value, text]) => ({ value, label: text })),
});
const dB = (v: number) => `${v > 0 ? '+' : ''}${v} dB`;
const pct = (v: number) => `${Math.round(v)}%`;
const hz = (v: number) => `${Math.round(v)} Hz`;
const mapCh = (a: Audio, f: (d: Float32Array, c: number) => Float32Array): Audio => ({ ch: a.ch.map(f), sr: a.sr });
const g = (d: number) => Math.pow(10, d / 20);
const mixIn = (dry: Float32Array, wet: Float32Array, m: number) => wet.map((w, i) => dry[i] * (1 - m) + w * m);

/** 2x oversampled waveshaper (linear-interpolated); reduces aliasing from hard curves. */
function shape(d: Float32Array, f: (x: number) => number): Float32Array {
  const o = new Float32Array(d.length);
  let prev = 0;
  for (let i = 0; i < d.length; i++) {
    const x = d[i];
    o[i] = 0.5 * (f((prev + x) * 0.5) + f(x));
    prev = x;
  }
  return o;
}
/** remove DC offset made by asymmetric curves */
function dcBlock(d: Float32Array): Float32Array {
  const o = new Float32Array(d.length);
  let x1 = 0;
  let y1 = 0;
  for (let i = 0; i < d.length; i++) {
    const y = d[i] - x1 + 0.9995 * y1;
    x1 = d[i];
    y1 = y;
    o[i] = y;
  }
  return o;
}
const rmsOf = (d: Float32Array) => {
  let s = 0;
  for (let i = 0; i < d.length; i++) s += d[i] * d[i];
  return Math.sqrt(s / Math.max(1, d.length));
};
/** match output loudness to input so Drive does not just mean "louder" */
function keepLevel(wet: Float32Array, dry: Float32Array, on: boolean) {
  if (!on) return wet;
  const r = rmsOf(wet);
  if (r < 1e-9) return wet;
  const k = rmsOf(dry) / r;
  return wet.map((x) => x * k);
}

const trim = SEL('level', 'Output level', 'match', [['match', 'match the input'], ['raw', 'raw (louder)']]);
const mix = P('mix', 'Mix', 0, 100, 1, 100, pct);

const tube: ModuleDef = {
  id: 'tube',
  tab: 'distort',
  name: 'Tube saturation',
  blurb: 'warm, even-harmonic glow',
  about: 'An asymmetric soft curve like a valve stage: it adds even harmonics (octave and a warm bloom) before odd ones. Bias is how lopsided it is; Drive is how hard the stage is pushed. A tone control tames the top end.',
  params: [P('drive', 'Drive', 0, 40, 0.5, 12, dB), P('bias', 'Bias', 0, 100, 1, 35, pct), P('tone', 'Tone', 1000, 20000, 100, 9000, hz), trim, mix],
  summary: (v) => [dB(num(v, 'drive')), `bias ${pct(num(v, 'bias'))}`],
  process(a, v) {
    const k = g(num(v, 'drive'));
    const b = (num(v, 'bias') / 100) * 0.5;
    return mapCh(a, (d) => {
      const base = Math.tanh(b);
      let w = dcBlock(shape(d, (x) => Math.tanh(x * k + b) - base));
      onePoleLP(w, a.sr, num(v, 'tone'));
      w = keepLevel(w, d, str(v, 'level') === 'match');
      return mixIn(d, w, num(v, 'mix') / 100);
    });
  },
};

const tapeRerecord: ModuleDef = {
  id: 'tape-rerecord',
  tab: 'distort',
  name: 'Tape re-recording',
  blurb: 'copied again and again',
  about: 'Imagine the sound dubbed from tape to tape. Each generation adds head bump, saturation, high-frequency loss and a little hiss. A few generations are warm; many are murky and worn.',
  params: [P('gens', 'Generations', 1, 12, 1, 3), P('drive', 'Push per generation', 0, 100, 1, 25, pct), P('hiss', 'Hiss', 0, 100, 1, 15, pct), P('seed', 'Seed', 1, 999, 1, 6)],
  summary: (v) => [`${num(v, 'gens')} generations`],
  process(a, v) {
    const rand = rng(num(v, 'seed') * 19);
    const ch = a.ch.map((d) => d.slice());
    for (let k = 0; k < num(v, 'gens'); k++) {
      tapeColor(ch, a.sr, 0.5, (num(v, 'drive') / 100) * 1.5);
      for (const d of ch) {
        const n = (num(v, 'hiss') / 100) * 0.004;
        for (let i = 0; i < d.length; i++) d[i] += (rand() * 2 - 1) * n;
      }
    }
    return { ch, sr: a.sr };
  },
};

const waveshaper: ModuleDef = {
  id: 'waveshaper',
  tab: 'distort',
  name: 'Waveshaper',
  blurb: 'Chebyshev harmonics, movable curve',
  about: 'Runs the sound through a curve. Chebyshev mode builds exactly the harmonics you choose: raise 2nd for octaves, 3rd for a fifth above that, and so on. Power mode raises each sample to a fractional power (below 1 fattens; above 1 hollows). Offset moves the curve sideways, which adds even harmonics.',
  params: [
    SEL('mode', 'Curve', 'cheb', [['cheb', 'Chebyshev harmonics'], ['power', 'fractional power']]),
    P('h2', '2nd harmonic', 0, 100, 1, 40, pct),
    P('h3', '3rd harmonic', 0, 100, 1, 25, pct),
    P('h4', '4th harmonic', 0, 100, 1, 0, pct),
    P('h5', '5th harmonic', 0, 100, 1, 0, pct),
    P('power', 'Power', 0.2, 4, 0.05, 0.6, (v) => v.toFixed(2)),
    P('offset', 'Offset', -50, 50, 1, 0, pct),
    P('inGain', 'Input gain', -12, 24, 0.5, 0, dB),
    trim,
    mix,
  ],
  summary: (v) => [str(v, 'mode') === 'cheb' ? 'Chebyshev' : `power ${num(v, 'power')}`],
  process(a, v) {
    const T = (n: number, x: number) => Math.cos(n * Math.acos(clamp(x, -1, 1)));
    const hs = [num(v, 'h2') / 100, num(v, 'h3') / 100, num(v, 'h4') / 100, num(v, 'h5') / 100];
    const pw = num(v, 'power');
    const off = num(v, 'offset') / 100;
    const k = g(num(v, 'inGain'));
    const f =
      str(v, 'mode') === 'cheb'
        ? (x: number) => {
            const y = clamp(x * k + off, -1, 1);
            return y + hs[0] * T(2, y) + hs[1] * T(3, y) + hs[2] * T(4, y) + hs[3] * T(5, y);
          }
        : (x: number) => {
            const y = x * k + off;
            return Math.sign(y) * Math.pow(Math.abs(y), pw);
          };
    return mapCh(a, (d) => {
      let w = dcBlock(shape(d, f));
      w = keepLevel(w, d, str(v, 'level') === 'match');
      return mixIn(d, w, num(v, 'mix') / 100);
    });
  },
};

const wavefolder: ModuleDef = {
  id: 'wavefolder',
  tab: 'distort',
  name: 'Wavefolder',
  blurb: 'peaks fold back on themselves',
  about: 'Instead of clipping a loud peak, it is folded back down, producing rich bright overtones that change with level. Folds sets how hard it is driven; loud passages fold more than quiet ones, so the timbre follows the dynamics.',
  params: [P('folds', 'Folds', 0, 100, 0.5, 20, (v) => `${v}`), P('sym', 'Symmetry', -50, 50, 1, 0, pct), trim, mix],
  summary: (v) => [`folds ${num(v, 'folds')}`],
  process(a, v) {
    const gain = 1 + num(v, 'folds') * 0.4;
    const off = num(v, 'sym') / 100;
    const fold = (x: number) => Math.sin(x * gain * (Math.PI / 2) + off);
    return mapCh(a, (d) => {
      let w = dcBlock(shape(d, fold));
      w = keepLevel(w, d, str(v, 'level') === 'match');
      return mixIn(d, w, num(v, 'mix') / 100);
    });
  },
};

const clip: ModuleDef = {
  id: 'clip',
  tab: 'distort',
  name: 'Clip',
  blurb: 'hard or soft clipping',
  about: 'Flattens everything past a threshold. Hard clipping is bright and brutal; soft is rounded and musical; "overload" starts to round gently well before the limit, like a pushed amplifier input.',
  params: [SEL('type', 'Type', 'soft', [['hard', 'hard'], ['soft', 'soft (tanh)'], ['over', 'overload (gradual)']]), P('drive', 'Drive', 0, 48, 0.5, 14, dB), P('thr', 'Ceiling', -24, 0, 0.5, -3, dB), trim, mix],
  summary: (v) => [str(v, 'type'), dB(num(v, 'drive'))],
  process(a, v) {
    const k = g(num(v, 'drive'));
    const c = g(num(v, 'thr'));
    const t = str(v, 'type');
    const f = t === 'hard' ? (x: number) => clamp(x * k, -c, c) : t === 'soft' ? (x: number) => c * Math.tanh((x * k) / c) : (x: number) => (c * (x * k)) / Math.pow(1 + Math.pow(Math.abs((x * k) / c), 3), 1 / 3);
    return mapCh(a, (d) => {
      const w = keepLevel(shape(d, f), d, str(v, 'level') === 'match');
      return mixIn(d, w, num(v, 'mix') / 100);
    });
  },
};

const rectify: ModuleDef = {
  id: 'rectify',
  tab: 'distort',
  name: 'Rectify',
  blurb: 'flip or remove half the wave',
  about: 'Full-wave folds every negative half over (an octave-up buzz). Half-wave throws the negative half away (sharp, buzzy, pitched). Blend moves between the original and the rectified waveform.',
  params: [SEL('type', 'Type', 'full', [['full', 'full wave'], ['half', 'half wave'], ['neg', 'negative half only']]), P('amount', 'Amount', 0, 100, 1, 100, pct), mix],
  summary: (v) => [str(v, 'type'), pct(num(v, 'amount'))],
  process(a, v) {
    const t = str(v, 'type');
    const am = num(v, 'amount') / 100;
    return mapCh(a, (d) => {
      const w = dcBlock(d.map((x) => {
        const r = t === 'full' ? Math.abs(x) : t === 'half' ? Math.max(0, x) : Math.min(0, x);
        return x * (1 - am) + r * am;
      }));
      return mixIn(d, w, num(v, 'mix') / 100);
    });
  },
};

const bitcrush: ModuleDef = {
  id: 'bitcrush',
  tab: 'distort',
  name: 'Bitcrush',
  blurb: 'fewer bits, coarser steps',
  about: 'Reduces the number of loudness steps. Fractional bits give in-between roughness. Dither adds a little noise first so quiet sounds crumble into hiss instead of silence.',
  params: [P('bits', 'Bits', 1, 16, 0.1, 7, (v) => `${v.toFixed(1)}`), P('dither', 'Dither', 0, 100, 1, 0, pct), mix],
  summary: (v) => [`${num(v, 'bits')} bits`],
  process(a, v) {
    const levels = Math.pow(2, num(v, 'bits') - 1);
    const rand = rng(31);
    return mapCh(a, (d) => {
      const w = d.map((x) => Math.round((x + ((rand() + rand() - 1) * (num(v, 'dither') / 100)) / levels) * levels) / levels);
      return mixIn(d, w, num(v, 'mix') / 100);
    });
  },
};

const srReduce: ModuleDef = {
  id: 'sr-reduce',
  tab: 'distort',
  name: 'Sample-rate reduction',
  blurb: 'aliasing and metallic grit',
  about: 'Holds each sample for a number of steps, so high frequencies fold back as inharmonic aliasing. Fractional factors drift in and out of time. "Smooth" first low-passes the sound, giving a duller, lo-fi sampler tone instead of harsh aliasing.',
  params: [P('factor', 'Hold (samples)', 1, 200, 0.1, 12, (v) => `${v.toFixed(1)}`), SEL('aa', 'Aliasing', 'harsh', [['harsh', 'harsh (aliased)'], ['smooth', 'smooth (filtered first)']]), mix],
  summary: (v) => [`÷ ${num(v, 'factor')}`, str(v, 'aa')],
  process(a, v) {
    return mapCh(a, (d) => {
      const src = d.slice();
      if (str(v, 'aa') === 'smooth') onePoleLP(src, a.sr, Math.min(a.sr * 0.45, a.sr / (num(v, 'factor') * 2.2)));
      const w = new Float32Array(d.length);
      let held = 0;
      let acc = num(v, 'factor');
      for (let i = 0; i < d.length; i++) {
        if (acc >= num(v, 'factor')) {
          held = src[i];
          acc -= num(v, 'factor');
        }
        acc += 1;
        w[i] = held;
      }
      return mixIn(d, w, num(v, 'mix') / 100);
    });
  },
};

const noiseFloor: ModuleDef = {
  id: 'noise-floor',
  tab: 'distort',
  name: 'Noise floor',
  blurb: 'hiss, hum and crackle underneath',
  about: 'Adds a bed of noise under the sound: tape hiss, mains hum with its harmonics, and vinyl-like crackle pops. Levels are in dB relative to full scale, so -50 dB is clearly audible and -70 dB is a whisper. "Only in gaps" lets the noise appear only when the sound is quiet, like a gated recording.',
  params: [P('hiss', 'Hiss', -90, -20, 1, -55, dB), P('hum', 'Hum', -90, -20, 1, -90, dB), SEL('hz', 'Hum frequency', '50', [['50', '50 Hz'], ['60', '60 Hz']]), P('crackle', 'Crackle', -90, -20, 1, -90, dB), P('rate', 'Crackle rate', 1, 100, 1, 12, (v) => `${v}/s`), SEL('where', 'Where', 'all', [['all', 'everywhere'], ['gaps', 'only in gaps']]), P('seed', 'Seed', 1, 999, 1, 21)],
  summary: (v) => [`hiss ${dB(num(v, 'hiss'))}`],
  process(a, v) {
    return mapCh(a, (d, c) => {
      const rand = rng(num(v, 'seed') * 11 + c * 101);
      const o = d.slice();
      const hiss = num(v, 'hiss') > -89 ? g(num(v, 'hiss')) : 0;
      const hum = num(v, 'hum') > -89 ? g(num(v, 'hum')) : 0;
      const crk = num(v, 'crackle') > -89 ? g(num(v, 'crackle')) : 0;
      const f0 = Number(str(v, 'hz'));
      const p = num(v, 'rate') / a.sr;
      let lp = 0;
      let env = 0;
      let pop = 0;
      for (let i = 0; i < o.length; i++) {
        let n = 0;
        if (hiss) {
          lp += 0.9 * ((rand() * 2 - 1) - lp); // slight tilt away from the very top
          n += lp * hiss * 1.7;
        }
        if (hum) n += hum * (Math.sin((2 * Math.PI * f0 * i) / a.sr) + 0.5 * Math.sin((4 * Math.PI * f0 * i) / a.sr) + 0.25 * Math.sin((6 * Math.PI * f0 * i) / a.sr));
        if (crk) {
          if (rand() < p) pop = (rand() * 2 - 1) * crk * 6;
          n += pop;
          pop *= 0.7;
        }
        if (str(v, 'where') === 'gaps') {
          env = Math.max(Math.abs(d[i]), env * 0.9995);
          n *= clamp(1 - env * 12, 0, 1);
        }
        o[i] += n;
      }
      return o;
    });
  },
};

const glitch: ModuleDef = {
  id: 'buffer-glitch',
  tab: 'distort',
  name: 'Buffer glitch',
  blurb: 'digital stutters and dropouts',
  about: 'Imitates a crashing audio buffer: small slices of the sound are repeated, skipped, frozen or dropped to silence at random. Chance is how often it happens; Slice size is how long the faulty buffers are.',
  params: [P('size', 'Slice size', 5, 500, 1, 60, (v) => `${v} ms`), P('chance', 'Chance', 0, 100, 1, 35, pct), P('repeat', 'Repeats', 2, 16, 1, 4), P('drop', 'Dropouts', 0, 100, 1, 25, pct), P('seed', 'Seed', 1, 999, 1, 5)],
  summary: (v) => [`${num(v, 'size')} ms`, `chance ${pct(num(v, 'chance'))}`],
  process(a, v) {
    const S = Math.max(16, Math.round((num(v, 'size') / 1000) * a.sr));
    return mapCh(a, (d, c) => {
      const rand = rng(num(v, 'seed') * 73 + c * 0); // same on both channels so the stereo image holds
      const o = d.slice();
      const fade = Math.min(32, S >> 2);
      for (let s = 0; s + S <= d.length; s += S) {
        if (rand() * 100 > num(v, 'chance')) continue;
        const kind = rand();
        if (kind * 100 < num(v, 'drop')) {
          for (let i = 0; i < S; i++) o[s + i] = 0;
        } else {
          const piece = Math.max(8, Math.floor(S / num(v, 'repeat')));
          for (let i = 0; i < S; i++) {
            let gn = 1;
            const k = i % piece;
            if (k < fade) gn = k / fade;
            if (piece - 1 - k < fade) gn = Math.min(gn, (piece - 1 - k) / fade);
            o[s + i] = d[s + (i % piece)] * gn;
          }
        }
      }
      return o;
    });
  },
};

const copyDegrade: ModuleDef = {
  id: 'copy-degrade',
  tab: 'distort',
  name: 'Copy degradation',
  blurb: 'a bad copy of a copy',
  about: 'Digital generation loss: each pass loses a little top end, quantises, picks up a touch of noise and drifts in speed. Many passes sound like a sound that has been through a dozen messy dubs.',
  params: [P('gens', 'Generations', 1, 20, 1, 6), P('loss', 'High loss', 0, 100, 1, 40, pct), P('bits', 'Bits', 6, 16, 0.5, 12, (v) => `${v}`), P('noise', 'Noise', 0, 100, 1, 20, pct), P('seed', 'Seed', 1, 999, 1, 13)],
  summary: (v) => [`${num(v, 'gens')} generations`],
  process(a, v) {
    const rand = rng(num(v, 'seed') * 3);
    return mapCh(a, (d) => {
      let cur = d.slice();
      const levels = Math.pow(2, num(v, 'bits') - 1);
      for (let k = 0; k < num(v, 'gens'); k++) {
        onePoleLP(cur, a.sr, 20000 - (num(v, 'loss') / 100) * 14000 * (1 - 1 / (k + 2)));
        const n = (num(v, 'noise') / 100) * 0.0015;
        cur = cur.map((x) => Math.round((x + (rand() * 2 - 1) * n) * levels) / levels);
      }
      return cur;
    });
  },
};

const howlround: ModuleDef = {
  id: 'howlround',
  tab: 'distort',
  name: 'Feedback (howlround)',
  blurb: 'the output is fed back into itself',
  about: 'A delay loop whose output is boosted, filtered and saturated before being fed back in, the way a microphone howls at its own speaker. The loop time and filter decide the pitch it howls at; Above roughly 25% gain it runs away into a sustained howl, kept in check by the saturation; below that it just rings and dies. Use a short sound as the seed and let the howl grow.',
  params: [P('time', 'Loop time', 1, 200, 0.1, 8, (v) => `${v} ms`), P('gain', 'Gain', 20, 150, 1, 105, pct), P('freq', 'Filter centre', 100, 8000, 1, 900, hz), P('res', 'Filter focus', 0, 100, 1, 50, pct), P('length', 'Run for', 0.5, 20, 0.5, 4, (v) => `${v} s`), P('mix', 'Mix', 0, 100, 1, 80, pct)],
  summary: (v) => [`${num(v, 'time')} ms`, `gain ${num(v, 'gain')}%`],
  process(a, v) {
    return mapCh(a, (d) => {
      const n = d.length + Math.round(num(v, 'length') * a.sr);
      const T = Math.max(2, Math.round((num(v, 'time') / 1000) * a.sr));
      const buf = new Float32Array(T);
      const wet = new Float32Array(n);
      // band-pass via state-variable (TPT) filter
      const gtan = Math.tan((Math.PI * clamp(num(v, 'freq'), 50, a.sr * 0.4)) / a.sr);
      const R = 0.5 * Math.pow(1 - num(v, 'res') / 100, 2) + 0.02;
      const den = 1 / (1 + 2 * R * gtan + gtan * gtan);
      let s1 = 0;
      let s2 = 0;
      let w = 0;
      const gn = num(v, 'gain') / 100;
      for (let i = 0; i < n; i++) {
        const x = (i < d.length ? d[i] : 0) + buf[w];
        const hp = (x - (2 * R + gtan) * s1 - s2) * den;
        const bp = gtan * hp + s1;
        s1 = gtan * hp + bp;
        const lp = gtan * bp + s2;
        s2 = gtan * bp + lp;
        const y = Math.tanh(bp * 2 * R * 4 * gn) * 0.5;
        wet[i] = y;
        buf[w] = y * 0.98 + (i % 4000 === 0 ? 1e-4 : 0); // tiny seed so silence can still start up
        w = (w + 1) % T;
      }
      const m = num(v, 'mix') / 100;
      const o = new Float32Array(n);
      for (let i = 0; i < n; i++) o[i] = (i < d.length ? d[i] * (1 - m) : 0) + wet[i] * m * 1.2;
      return o;
    });
  },
};

const distStack: ModuleDef = {
  id: 'distortion-stack',
  tab: 'distort',
  name: 'Distortion stack',
  blurb: 'boost → clip → clip → speaker',
  about: 'Several stages in a row, like a guitar rig: a tight pre-filter, a first soft clip, a second harder clip, then a lowpass standing in for a speaker. Stacking stages is gentler and richer than one huge drive.',
  params: [P('pre', 'Pre-filter (cut below)', 20, 1500, 1, 120, hz), P('g1', 'Stage 1 drive', 0, 36, 0.5, 14, dB), P('g2', 'Stage 2 drive', 0, 36, 0.5, 10, dB), P('cab', 'Speaker (cut above)', 1500, 16000, 50, 5000, hz), trim, mix],
  summary: (v) => [`${dB(num(v, 'g1'))} + ${dB(num(v, 'g2'))}`],
  process(a, v) {
    return mapCh(a, (d) => {
      // high-pass by subtraction of a one-pole low pass
      const lowp = d.slice();
      onePoleLP(lowp, a.sr, num(v, 'pre'));
      let w: Float32Array = d.map((x, i) => x - lowp[i]);
      w = shape(w, (x) => Math.tanh(x * g(num(v, 'g1'))));
      w = shape(w, (x) => clamp(x * g(num(v, 'g2')) * 0.8, -0.9, 0.9) + 0.1 * Math.tanh(x * 3));
      onePoleLP(w, a.sr, num(v, 'cab'));
      onePoleLP(w, a.sr, num(v, 'cab'));
      w = keepLevel(w, d, str(v, 'level') === 'match');
      return mixIn(d, w, num(v, 'mix') / 100);
    });
  },
};

export const DISTORT_MODULES: ModuleDef[] = [tube, tapeRerecord, waveshaper, wavefolder, clip, rectify, bitcrush, srReduce, noiseFloor, glitch, copyDegrade, howlround, distStack];
