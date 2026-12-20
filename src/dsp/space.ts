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
const ms = (v: number) => `${Math.round(v)} ms`;
const pct = (v: number) => `${Math.round(v)}%`;
const sec = (v: number) => `${v} s`;
const st = (v: number) => `${v > 0 ? '+' : ''}${v} st`;

const pad = (d: Float32Array, len: number) => {
  if (d.length >= len) return d;
  const o = new Float32Array(len);
  o.set(d);
  return o;
};
const rmsOf = (d: Float32Array) => {
  let s = 0;
  for (let i = 0; i < d.length; i++) s += d[i] * d[i];
  return Math.sqrt(s / Math.max(1, d.length));
};
const rd = (buf: Float32Array, pos: number) => {
  const size = buf.length;
  const p = ((pos % size) + size) % size;
  const i = Math.floor(p);
  const f = p - i;
  return buf[i] * (1 - f) + buf[(i + 1) % size] * f;
};
/** Cap tails so a long feedback delay cannot make a huge file. */
const MAX_TAIL = 20;

// ---------------------------------------------------------------- pitch shifter (two-tap delay line)

class PitchShifter {
  private buf: Float32Array;
  private w = 0;
  private phase = 0;
  private win: number;
  constructor(sr: number, private ratio: number, winMs = 70) {
    this.win = Math.round((winMs / 1000) * sr);
    this.buf = new Float32Array(this.win + 8);
  }
  process(x: number): number {
    const size = this.buf.length;
    this.buf[this.w] = x;
    this.phase += (1 - this.ratio) / this.win;
    this.phase -= Math.floor(this.phase);
    let out = 0;
    for (let t = 0; t < 2; t++) {
      const p = (this.phase + t * 0.5) % 1;
      const g = Math.sin(Math.PI * p);
      out += g * g * rd(this.buf, this.w - p * this.win);
    }
    this.w = (this.w + 1) % size;
    return out;
  }
}

// ---------------------------------------------------------------- feedback delay core

interface DelayOpts {
  timeMs: number;
  fb: number;
  /** 0..1, how dark each repeat gets */
  damp: number;
  wowMs?: number;
  wowHz?: number;
  flutterMs?: number;
  sat?: number;
  /** pitch ratio applied to each repeat */
  ratio?: number;
  bbd?: boolean;
  tail?: number;
}

function tailFor(timeMs: number, fb: number, cap = MAX_TAIL) {
  const f = Math.min(0.98, Math.abs(fb));
  const repeats = f < 0.01 ? 1 : Math.ceil(Math.log(0.001) / Math.log(f));
  return Math.min(cap, (timeMs / 1000) * (repeats + 1));
}

/** Returns only the wet signal (repeats), padded by `tail` seconds. */
function feedbackDelay(d: Float32Array, sr: number, o: DelayOpts): Float32Array {
  const tail = o.tail ?? tailFor(o.timeMs, o.fb);
  const n = d.length + Math.round(tail * sr);
  const T = (o.timeMs / 1000) * sr;
  const wow = ((o.wowMs ?? 0) / 1000) * sr;
  const flut = ((o.flutterMs ?? 0) / 1000) * sr;
  const buf = new Float32Array(Math.ceil(T + wow + flut) + 8);
  const wet = new Float32Array(n);
  const ps = o.ratio && Math.abs(o.ratio - 1) > 1e-4 ? new PitchShifter(sr, o.ratio) : null;
  const a = 1 - clamp(o.damp, 0, 0.97);
  let lp = 0;
  let lp2 = 0;
  let w = 0;
  const wowW = (2 * Math.PI * (o.wowHz ?? 0.6)) / sr;
  for (let i = 0; i < n; i++) {
    const mod = wow * Math.sin(wowW * i) + flut * Math.sin(wowW * 11.3 * i + 1.3);
    let y = rd(buf, w - (T + mod));
    wet[i] = y;
    lp += a * (y - lp);
    y = lp;
    if (o.bbd) {
      lp2 += 0.6 * (y - lp2);
      y = Math.round(lp2 * 512) / 512; // coarse level steps: the bucket-brigade grit
    }
    if (o.sat) y = Math.tanh(y * (1 + o.sat * 3)) / (1 + o.sat * 1.2);
    if (ps) y = ps.process(y);
    buf[w] = (i < d.length ? d[i] : 0) + o.fb * y;
    w = (w + 1) % buf.length;
  }
  return wet;
}

const sumInto = (dst: Float32Array, src: Float32Array, g: number) => {
  const n = Math.min(dst.length, src.length);
  for (let i = 0; i < n; i++) dst[i] += src[i] * g;
};

/** dry + wet*level per channel, padded to the wet length. */
function dryPlusWet(a: Audio, wets: Float32Array[], level: number): Audio {
  const len = Math.max(...wets.map((w) => w.length), a.ch[0].length);
  return {
    sr: a.sr,
    ch: a.ch.map((d, c) => {
      const o = pad(d, len).slice();
      sumInto(o, wets[Math.min(c, wets.length - 1)], level);
      return o;
    }),
  };
}

const wetLevel = P('wet', 'Wet level', 0, 150, 1, 60, pct);

// ---------------------------------------------------------------- echo modules

const delay: ModuleDef = {
  id: 'delay',
  tab: 'space',
  name: 'Delay',
  blurb: 'repeats of the sound',
  about: 'Repeats the sound after a set time. Feedback sets how many repeats you hear; Darkening makes each repeat duller than the last. The sound is lengthened to hold the repeats.',
  params: [P('time', 'Time', 1, 3000, 1, 350, ms), P('fb', 'Feedback', 0, 97, 1, 45, pct), P('damp', 'Darkening', 0, 95, 1, 25, pct), wetLevel],
  summary: (v) => [ms(num(v, 'time')), `fb ${pct(num(v, 'fb'))}`],
  process(a, v) {
    const wets = a.ch.map((d) => feedbackDelay(d, a.sr, { timeMs: num(v, 'time'), fb: num(v, 'fb') / 100, damp: num(v, 'damp') / 100 }));
    return dryPlusWet(a, wets, num(v, 'wet') / 100);
  },
};

const multitap: ModuleDef = {
  id: 'multitap',
  tab: 'space',
  name: 'Multi-tap delay',
  blurb: 'several echoes at set spacings',
  about: 'A number of separate echoes, no feedback. Spacing pattern: even beats, accelerating (each gap shorter), decelerating, or random. Levels fall away by Decay.',
  params: [
    P('taps', 'Taps', 2, 24, 1, 6),
    P('time', 'Total span', 50, 6000, 1, 1200, ms),
    SEL('pattern', 'Spacing', 'even', [['even', 'even'], ['accel', 'accelerating'], ['decel', 'decelerating'], ['rand', 'random']]),
    P('decay', 'Level decay', 0, 100, 1, 40, pct),
    P('seed', 'Seed', 1, 999, 1, 4),
    wetLevel,
  ],
  summary: (v) => [`${num(v, 'taps')} taps`, str(v, 'pattern')],
  process(a, v) {
    const K = num(v, 'taps');
    const rand = rng(num(v, 'seed') * 53);
    const pos: number[] = [];
    for (let k = 1; k <= K; k++) {
      const t = k / K;
      const p = str(v, 'pattern');
      pos.push(p === 'even' ? t : p === 'accel' ? 1 - Math.pow(1 - t, 1.8) : p === 'decel' ? Math.pow(t, 1.8) : (k === K ? 1 : rand()));
    }
    pos.sort((x, y) => x - y);
    const wets = a.ch.map((d) => {
      const n = d.length + Math.round(((num(v, 'time') + 50) / 1000) * a.sr);
      const w = new Float32Array(n);
      pos.forEach((p, k) => {
        const off = Math.round(p * (num(v, 'time') / 1000) * a.sr);
        const g = Math.pow(1 - num(v, 'decay') / 100, k * 0.5 + 0.5);
        for (let i = 0; i < d.length; i++) w[i + off] += d[i] * g;
      });
      return w;
    });
    return dryPlusWet(a, wets, num(v, 'wet') / 100);
  },
};

const pingPong: ModuleDef = {
  id: 'ping-pong',
  tab: 'space',
  name: 'Ping-pong delay',
  blurb: 'echoes bounce left to right',
  about: 'Each repeat alternates between the left and right channel. A mono sound becomes stereo.',
  params: [P('time', 'Time', 20, 2000, 1, 300, ms), P('fb', 'Feedback', 0, 95, 1, 55, pct), P('damp', 'Darkening', 0, 95, 1, 20, pct), wetLevel],
  summary: (v) => [ms(num(v, 'time')), `fb ${pct(num(v, 'fb'))}`],
  process(a, v) {
    const src = a.ch[0];
    const other = a.ch[1] ?? a.ch[0];
    const fb = num(v, 'fb') / 100;
    const tail = tailFor(num(v, 'time'), fb);
    const n = src.length + Math.round(tail * a.sr);
    const T = Math.round((num(v, 'time') / 1000) * a.sr);
    const bl = new Float32Array(T + 2);
    const br = new Float32Array(T + 2);
    const al = 1 - num(v, 'damp') / 100;
    const wl = new Float32Array(n);
    const wr = new Float32Array(n);
    let w = 0;
    let lpl = 0;
    let lpr = 0;
    for (let i = 0; i < n; i++) {
      const dl = bl[w];
      const dr = br[w];
      lpl += al * (dl - lpl);
      lpr += al * (dr - lpr);
      wl[i] = dl;
      wr[i] = dr;
      bl[w] = (i < src.length ? src[i] : 0) + fb * lpr;
      br[w] = fb * lpl + (a.ch[1] && i < other.length ? other[i] : 0);
      w = (w + 1) % bl.length;
    }
    const len = n;
    const L = pad(src, len).slice();
    const R = pad(other, len).slice();
    sumInto(L, wl, num(v, 'wet') / 100);
    sumInto(R, wr, num(v, 'wet') / 100);
    return { ch: [L, R], sr: a.sr };
  },
};

const tapeEcho: ModuleDef = {
  id: 'tape-echo',
  tab: 'space',
  name: 'Tape echo',
  blurb: 'warm, wobbly repeats',
  about: 'A delay that behaves like a tape loop: each repeat is darker, slightly saturated and drifts in pitch (wow is slow, flutter is fast). Increase feedback until it begins to self-oscillate and degrade.',
  params: [
    P('time', 'Time', 20, 2000, 1, 380, ms),
    P('fb', 'Feedback', 0, 105, 1, 60, pct),
    P('damp', 'Darkening', 0, 95, 1, 40, pct),
    P('sat', 'Saturation', 0, 100, 1, 40, pct),
    P('wow', 'Wow', 0, 100, 1, 30, pct),
    P('flutter', 'Flutter', 0, 100, 1, 20, pct),
    wetLevel,
  ],
  summary: (v) => [ms(num(v, 'time')), `fb ${pct(num(v, 'fb'))}`],
  process(a, v) {
    const wets = a.ch.map((d) =>
      feedbackDelay(d, a.sr, {
        timeMs: num(v, 'time'),
        fb: num(v, 'fb') / 100,
        damp: num(v, 'damp') / 100,
        sat: Math.max(num(v, 'sat') / 100, num(v, 'fb') > 95 ? 0.35 : 0),
        wowMs: (num(v, 'wow') / 100) * 6,
        wowHz: 0.55,
        flutterMs: (num(v, 'flutter') / 100) * 0.6,
        tail: Math.min(12, tailFor(num(v, 'time'), Math.min(0.97, num(v, 'fb') / 100))),
      }),
    );
    return dryPlusWet(a, wets, num(v, 'wet') / 100);
  },
};

const bbd: ModuleDef = {
  id: 'bucket-brigade',
  tab: 'space',
  name: 'Bucket-brigade delay',
  blurb: 'dark, grainy analogue delay',
  about: 'Imitates the chips in old analogue delay pedals: every repeat loses highs, gains grit and wobbles slightly with the clock. Short times with high feedback give metallic flanging.',
  params: [P('time', 'Time', 5, 800, 1, 120, ms), P('fb', 'Feedback', 0, 100, 1, 55, pct), P('dark', 'Darkness', 20, 95, 1, 65, pct), P('wobble', 'Clock wobble', 0, 100, 1, 30, pct), wetLevel],
  summary: (v) => [ms(num(v, 'time')), `fb ${pct(num(v, 'fb'))}`],
  process(a, v) {
    const wets = a.ch.map((d) =>
      feedbackDelay(d, a.sr, {
        timeMs: num(v, 'time'),
        fb: num(v, 'fb') / 100,
        damp: num(v, 'dark') / 100,
        bbd: true,
        wowMs: (num(v, 'wobble') / 100) * Math.min(3, num(v, 'time') * 0.05),
        wowHz: 0.9,
        tail: Math.min(10, tailFor(num(v, 'time'), Math.min(0.97, num(v, 'fb') / 100))),
      }),
    );
    return dryPlusWet(a, wets, num(v, 'wet') / 100);
  },
};

const pitchDelay: ModuleDef = {
  id: 'pitch-feedback-delay',
  tab: 'space',
  name: 'Pitch-shifted feedback delay',
  blurb: 'each repeat climbs or falls',
  about: 'Every time a repeat is fed back, it is shifted again. With +7 semitones the echoes rise through fifths; with -12 they sink by octaves; small values give a slow glissando, cascading into shimmer-like tails.',
  params: [P('time', 'Time', 20, 2000, 1, 420, ms), P('fb', 'Feedback', 0, 95, 1, 65, pct), P('shift', 'Shift per repeat', -24, 24, 1, 7, st), P('damp', 'Darkening', 0, 95, 1, 20, pct), wetLevel],
  summary: (v) => [ms(num(v, 'time')), `${st(num(v, 'shift'))} / repeat`],
  process(a, v) {
    const wets = a.ch.map((d) =>
      feedbackDelay(d, a.sr, { timeMs: num(v, 'time'), fb: num(v, 'fb') / 100, damp: num(v, 'damp') / 100, ratio: Math.pow(2, num(v, 'shift') / 12) }),
    );
    return dryPlusWet(a, wets, num(v, 'wet') / 100);
  },
};

const reverseEcho: ModuleDef = {
  id: 'reverse-echo',
  tab: 'space',
  name: 'Reverse echo',
  blurb: 'echoes that play backwards',
  about: 'The sound is cut into slices the length of Time. Each echo plays the slices backwards, and alternate echoes forwards again, so the repeats seem to suck into the sound.',
  params: [P('time', 'Slice time', 40, 3000, 1, 500, ms), P('repeats', 'Repeats', 1, 8, 1, 3), P('decay', 'Level decay', 0, 90, 1, 45, pct), wetLevel],
  summary: (v) => [ms(num(v, 'time')), `${num(v, 'repeats')} repeats`],
  process(a, v) {
    const T = Math.max(8, Math.round((num(v, 'time') / 1000) * a.sr));
    const fade = Math.min(Math.round(a.sr * 0.006), T >> 2);
    const revBlocks = (d: Float32Array) => {
      const o = new Float32Array(d.length);
      for (let s = 0; s < d.length; s += T) {
        const e = Math.min(d.length, s + T);
        for (let i = s; i < e; i++) {
          const k = i - s;
          const len = e - s;
          let g = 1;
          if (k < fade) g = k / fade;
          if (len - 1 - k < fade) g = Math.min(g, (len - 1 - k) / fade);
          o[i] = d[e - 1 - k] * g;
        }
      }
      return o;
    };
    const wets = a.ch.map((d) => {
      const R = num(v, 'repeats');
      const rev = revBlocks(d);
      const n = d.length + (R + 1) * T;
      const w = new Float32Array(n);
      for (let k = 1; k <= R; k++) {
        const g = Math.pow(1 - num(v, 'decay') / 100, k);
        const src = k % 2 ? rev : d;
        const off = k * T;
        for (let i = 0; i < src.length; i++) w[i + off] += src[i] * g;
      }
      return w;
    });
    return dryPlusWet(a, wets, num(v, 'wet') / 100);
  },
};

const cascade: ModuleDef = {
  id: 'cascade',
  tab: 'space',
  name: 'Cascade',
  blurb: 'delays feeding delays',
  about: 'A chain of delays in series, each with its own time (every stage is the ratio times longer than the one before), so the echoes of echoes build a dense, rhythmic web.',
  params: [P('stages', 'Stages', 2, 6, 1, 3), P('time', 'First time', 10, 800, 1, 130, ms), P('ratio', 'Time ratio', 1.1, 3, 0.05, 1.5, (v) => `×${v.toFixed(2)}`), P('fb', 'Feedback per stage', 0, 80, 1, 35, pct), P('damp', 'Darkening', 0, 90, 1, 20, pct), wetLevel],
  summary: (v) => [`${num(v, 'stages')} stages`, ms(num(v, 'time'))],
  process(a, v) {
    const wets = a.ch.map((d) => {
      let cur: Float32Array = d;
      let total = 0;
      for (let s = 0; s < num(v, 'stages'); s++) {
        const t = num(v, 'time') * Math.pow(num(v, 'ratio'), s);
        const w = feedbackDelay(cur, a.sr, { timeMs: t, fb: num(v, 'fb') / 100, damp: num(v, 'damp') / 100, tail: Math.min(4, tailFor(t, num(v, 'fb') / 100, 4)) });
        cur = w;
        total = w.length;
      }
      return pad(cur, total);
    });
    return dryPlusWet(a, wets, num(v, 'wet') / 100);
  },
};

const granularDelay: ModuleDef = {
  id: 'granular-delay',
  tab: 'space',
  name: 'Granular delay',
  blurb: 'a cloud of grains from the recent past',
  about: 'Scatters small grains taken from earlier in the sound. Delay is how far back they come from, Scatter randomises that distance, and Pitch spread detunes each grain. At high density the result is a smeared halo of the sound; sparse, it is a flurry of echoes.',
  params: [
    P('delay', 'Delay', 20, 4000, 1, 400, ms),
    P('scatter', 'Scatter', 0, 3000, 1, 300, ms),
    P('grain', 'Grain length', 10, 400, 1, 90, ms),
    P('density', 'Density', 1, 120, 1, 25, (v) => `${v}/s`),
    P('spread', 'Pitch spread', 0, 24, 0.5, 3, (v) => `±${v} st`),
    P('seed', 'Seed', 1, 999, 1, 2),
    wetLevel,
  ],
  summary: (v) => [`${ms(num(v, 'delay'))} ± ${ms(num(v, 'scatter'))}`, `${num(v, 'density')}/s`],
  process(a, v) {
    const sr = a.sr;
    const extra = Math.round(((num(v, 'delay') + num(v, 'scatter') + num(v, 'grain')) / 1000) * sr * 1.5);
    const n = a.ch[0].length + extra;
    const G = Math.round((num(v, 'grain') / 1000) * sr);
    const wets = a.ch.map((d, c) => {
      const rand = rng(num(v, 'seed') * 131 + c * 17);
      const w = new Float32Array(n);
      const step = sr / num(v, 'density');
      for (let t = 0; t < n; t += step * (0.5 + rand())) {
        const back = ((num(v, 'delay') + rand() * num(v, 'scatter')) / 1000) * sr;
        const ratio = Math.pow(2, ((rand() * 2 - 1) * num(v, 'spread')) / 12);
        const start = t - back;
        const ti = Math.floor(t);
        for (let k = 0; k < G; k++) {
          const sp = start + k * ratio;
          if (sp < 0 || sp >= d.length - 1 || ti + k >= n) continue;
          const i0 = Math.floor(sp);
          const fr = sp - i0;
          const s = d[i0] * (1 - fr) + d[i0 + 1] * fr;
          const h = Math.sin((Math.PI * k) / G);
          w[ti + k] += s * h * h * 0.5;
        }
      }
      return w;
    });
    return dryPlusWet(a, wets, num(v, 'wet') / 100);
  },
};

// ---------------------------------------------------------------- reverb engine (feedback delay network)

const FDN_BASE = [1087, 1283, 1481, 1699, 1951, 2237, 2539, 2851];

export interface FdnOpts {
  size: number;
  rt60: number;
  /** 0..1 highs removed per pass */
  damp: number;
  side: number;
  preMs: number;
  freeze?: boolean;
  inGain?: Float32Array | null;
  shimmer?: { ratio: number; amount: number };
  tailSec: number;
}

function fdn(x: Float32Array, sr: number, o: FdnOpts): Float32Array {
  const N = 8;
  const n = x.length + Math.round(o.tailSec * sr) + Math.round((o.preMs / 1000) * sr);
  const scale = (sr / 44100) * o.size * (o.side ? 1.09 : 1);
  const lens = FDN_BASE.map((b) => Math.max(8, Math.round(b * scale)));
  const bufs = lens.map((L) => new Float32Array(L));
  const pos = new Int32Array(N);
  const lp = new Float32Array(N);
  const gain = lens.map((L) => (o.freeze ? 0.99999 : Math.pow(10, (-3 * L) / (Math.max(0.05, o.rt60) * sr))));
  const a = o.freeze ? 1 : 1 - clamp(o.damp, 0, 0.97);
  // input diffusion: four allpasses
  const apLen = [142, 107, 379, 277].map((l) => Math.round(l * (sr / 44100) * (o.side ? 1.13 : 1)));
  const apBuf = apLen.map((l) => new Float32Array(l));
  const apPos = [0, 0, 0, 0];
  const pre = Math.round((o.preMs / 1000) * sr);
  const out = new Float32Array(n);
  const ps = o.shimmer ? new PitchShifter(sr, o.shimmer.ratio, 90) : null;
  const y = new Float32Array(N);
  const outSign = [1, -1, 1, -1, -1, 1, -1, 1];
  let fbIn = 0;
  for (let i = 0; i < n; i++) {
    let xin = i >= pre && i - pre < x.length ? x[i - pre] : 0;
    if (o.inGain) xin *= i - pre >= 0 && i - pre < o.inGain.length ? o.inGain[i - pre] : 0;
    xin += fbIn;
    for (let k = 0; k < 4; k++) {
      const b = apBuf[k];
      const p = apPos[k];
      const z = b[p];
      const w = xin - 0.6 * z;
      b[p] = w;
      xin = z + 0.6 * w;
      apPos[k] = (p + 1) % b.length;
    }
    let sum = 0;
    for (let k = 0; k < N; k++) {
      const raw = bufs[k][pos[k]];
      lp[k] += a * (raw - lp[k]);
      y[k] = lp[k];
      sum += y[k] * outSign[k];
    }
    // 8-point Hadamard (orthogonal when scaled by 1/sqrt(8))
    for (let h = 1; h < N; h <<= 1) {
      for (let s = 0; s < N; s += h << 1) {
        for (let j = s; j < s + h; j++) {
          const u = y[j];
          const w = y[j + h];
          y[j] = u + w;
          y[j + h] = u - w;
        }
      }
    }
    const nrm = 0.35355339;
    for (let k = 0; k < N; k++) {
      bufs[k][pos[k]] = y[k] * nrm * gain[k] + xin * 0.25;
      pos[k] = (pos[k] + 1) % lens[k];
    }
    const wet = sum * 0.25;
    out[i] = wet;
    fbIn = ps && o.shimmer ? ps.process(wet) * o.shimmer.amount : 0;
  }
  return out;
}

/** Run the FDN per output channel; a mono input gives a stereo result when `stereo` is true. */
export function reverbChannels(a: Audio, stereo: boolean, make: (side: number) => FdnOpts, mix: number, dryGain = 1): Audio {
  const srcs: Float32Array[] = a.ch.length === 1 && stereo ? [a.ch[0], a.ch[0]] : a.ch;
  const wets = srcs.map((d, c) => fdn(d, a.sr, make(c % 2)));
  const len = wets[0].length;
  const dryRms = rmsOf(srcs[0]);
  const wetRms = Math.max(1e-9, rmsOf(wets[0].subarray(0, Math.min(wets[0].length, srcs[0].length))));
  const norm = dryRms > 0 ? Math.min(6, (dryRms / wetRms) * 0.8) : 1; // wet sits at a level comparable to the dry
  const ch = wets.map((w, c) => {
    const o = new Float32Array(len);
    const dry = srcs[c];
    for (let i = 0; i < len; i++) o[i] = (i < dry.length ? dry[i] * (1 - mix) * dryGain : 0) + w[i] * mix * norm;
    return o;
  });
  return { ch, sr: a.sr };
}

const sizeP = P('size', 'Room size', 0.3, 4, 0.05, 1.2, (v) => `×${v.toFixed(2)}`);
const rtP = P('rt', 'Decay time', 0.2, 30, 0.1, 3, sec);
const dampP = P('damp', 'Darkening', 0, 95, 1, 45, pct);
const preP = P('pre', 'Pre-delay', 0, 300, 1, 15, ms);
const mixP = P('mix', 'Mix', 0, 100, 1, 35, pct);
const stereoP = SEL('stereo', 'Output', 'wide', [['wide', 'wide stereo'], ['same', 'keep channel count']]);

const reverb: ModuleDef = {
  id: 'reverb',
  tab: 'space',
  name: 'Algorithmic reverb',
  blurb: 'a room or hall of any size',
  about: 'A feedback delay network of eight lines: dense and smooth. Room size scales the delay lines; Decay time is how long it takes to fade by 60 dB; Darkening is how quickly the high frequencies die in the tail. Small, short settings make a booth; large and long make a cathedral. A mono sound becomes stereo.',
  params: [sizeP, rtP, dampP, preP, mixP, stereoP],
  summary: (v) => [`${sec(num(v, 'rt'))} · ×${num(v, 'size')}`, `mix ${pct(num(v, 'mix'))}`],
  process(a, v) {
    return reverbChannels(a, str(v, 'stereo') === 'wide', (side) => ({ size: num(v, 'size'), rt60: num(v, 'rt'), damp: num(v, 'damp') / 100, side, preMs: num(v, 'pre'), tailSec: Math.min(MAX_TAIL, num(v, 'rt')) }), num(v, 'mix') / 100);
  },
};

const room: ModuleDef = {
  id: 'room-reverb',
  tab: 'space',
  name: 'Room reverb',
  blurb: 'small spaces with early reflections',
  about: 'A short, tight space: early reflections bounce off walls first, then a quick tail. Wall hardness sets how bright the room is (tile is bright, curtains are dull). Good for putting a sound inside a believable room.',
  params: [P('room', 'Room size', 0.3, 3, 0.05, 1, (v) => `×${v.toFixed(2)}`), P('hard', 'Wall hardness', 0, 100, 1, 50, pct), P('reflect', 'Early reflections', 0, 100, 1, 60, pct), mixP],
  summary: (v) => [`room ×${num(v, 'room')}`, `hard ${pct(num(v, 'hard'))}`],
  process(a, v) {
    const rt = 0.25 + num(v, 'room') * 0.5 + (num(v, 'hard') / 100) * 0.5;
    const base = reverbChannels(a, true, (side) => ({ size: num(v, 'room') * 0.45, rt60: rt, damp: 1 - num(v, 'hard') / 100 * 0.85, side, preMs: 2, tailSec: rt }), num(v, 'mix') / 100);
    // early reflections: a handful of discrete taps added to the wet part
    const sr = a.sr;
    const rand = rng(77);
    const er = num(v, 'reflect') / 100;
    base.ch.forEach((d, c) => {
      const src = a.ch[Math.min(c, a.ch.length - 1)];
      for (let k = 0; k < 8; k++) {
        const off = Math.round(((4 + rand() * 38 * num(v, 'room')) / 1000) * sr);
        const g = er * (0.5 - k * 0.05) * (num(v, 'mix') / 100) * (rand() < 0.5 ? -1 : 1);
        for (let i = 0; i < src.length && i + off < d.length; i++) d[i + off] += src[i] * g * 0.5;
      }
    });
    return base;
  },
};

const plate: ModuleDef = {
  id: 'plate-reverb',
  tab: 'space',
  name: 'Plate reverb',
  blurb: 'bright, dense, no room',
  about: 'The sound of a metal plate: instant density and a bright, even tail with no sense of a room around it. Great on percussion and voices.',
  params: [P('rt', 'Decay time', 0.3, 12, 0.1, 2.2, sec), P('bright', 'Brightness', 0, 100, 1, 70, pct), P('pre', 'Pre-delay', 0, 150, 1, 5, ms), mixP],
  summary: (v) => [sec(num(v, 'rt')), `bright ${pct(num(v, 'bright'))}`],
  process(a, v) {
    return reverbChannels(a, true, (side) => ({ size: 0.45, rt60: num(v, 'rt'), damp: 0.85 - (num(v, 'bright') / 100) * 0.8, side, preMs: num(v, 'pre'), tailSec: Math.min(MAX_TAIL, num(v, 'rt')) }), num(v, 'mix') / 100);
  },
};

const spring: ModuleDef = {
  id: 'spring-reverb',
  tab: 'space',
  name: 'Spring reverb',
  blurb: 'twangy, boingy tank',
  about: 'A chain of dispersive filters inside a feedback loop recreates the chirping "drip" of a spring tank. Tension changes the pitch of the chirp; Drip increases the boing.',
  params: [P('rt', 'Decay time', 0.2, 6, 0.1, 1.6, sec), P('tension', 'Tension', 0, 100, 1, 50, pct), P('drip', 'Drip', 0, 100, 1, 60, pct), mixP],
  summary: (v) => [sec(num(v, 'rt')), `drip ${pct(num(v, 'drip'))}`],
  process(a, v) {
    const sr = a.sr;
    const loop = Math.round((0.032 + (1 - num(v, 'tension') / 100) * 0.03) * sr);
    const fb = Math.pow(10, (-3 * loop) / (num(v, 'rt') * sr));
    const g = 0.35 + (num(v, 'drip') / 100) * 0.35;
    const K = 14;
    const apl = Array.from({ length: K }, (_, k) => Math.round((0.0009 + k * 0.00006) * sr));
    const tail = Math.min(MAX_TAIL, num(v, 'rt'));
    const wets = a.ch.map((d) => {
      const n = d.length + Math.round(tail * sr);
      const dl = new Float32Array(loop);
      const aps = apl.map((l) => new Float32Array(l));
      const ap = new Int32Array(K);
      const out = new Float32Array(n);
      let dp = 0;
      let lp = 0;
      for (let i = 0; i < n; i++) {
        let x = (i < d.length ? d[i] : 0) + fb * dl[dp];
        for (let k = 0; k < K; k++) {
          const b = aps[k];
          const z = b[ap[k]];
          const w = x - g * z;
          b[ap[k]] = w;
          x = z + g * w;
          ap[k] = (ap[k] + 1) % b.length;
        }
        lp += 0.35 * (x - lp);
        dl[dp] = lp;
        dp = (dp + 1) % loop;
        out[i] = x;
      }
      return out;
    });
    const len = wets[0].length;
    const mix = num(v, 'mix') / 100;
    const dryRms = rmsOf(a.ch[0]);
    const norm = dryRms > 0 ? Math.min(6, (dryRms / Math.max(1e-9, rmsOf(wets[0]))) * 0.8) : 1;
    return { sr, ch: a.ch.map((d, c) => { const o = new Float32Array(len); for (let i = 0; i < len; i++) o[i] = (i < d.length ? d[i] * (1 - mix) : 0) + wets[c][i] * mix * norm; return o; }) };
  },
};

const reverseReverb: ModuleDef = {
  id: 'reverse-reverb',
  tab: 'space',
  name: 'Reverse reverb',
  blurb: 'the tail swells up into the sound',
  about: 'The reverb is built on the backwards sound and then flipped, so the tail rises up and crashes into each event instead of fading after it.',
  params: [rtP, dampP, P('pre', 'Gap before the hit', 0, 300, 1, 40, ms), mixP],
  summary: (v) => [sec(num(v, 'rt')), `mix ${pct(num(v, 'mix'))}`],
  process(a, v) {
    const rev: Audio = { sr: a.sr, ch: a.ch.map((d) => d.slice().reverse()) };
    const r = reverbChannels(rev, true, (side) => ({ size: 1.2, rt60: num(v, 'rt'), damp: num(v, 'damp') / 100, side, preMs: 0, tailSec: Math.min(MAX_TAIL, num(v, 'rt')) }), 1, 0);
    r.ch.forEach((d) => d.reverse());
    // the reversed tail now sits at the start; the original ends `tail` seconds in
    const lead = r.ch[0].length - a.ch[0].length;
    const mix = num(v, 'mix') / 100;
    const gap = Math.round((num(v, 'pre') / 1000) * a.sr);
    const len = r.ch[0].length + gap;
    const ch = r.ch.map((w, c) => {
      const src = a.ch[Math.min(c, a.ch.length - 1)];
      const o = new Float32Array(len);
      for (let i = 0; i < w.length; i++) o[i] = w[i] * mix;
      for (let i = 0; i < src.length; i++) o[i + lead + gap] += src[i] * (1 - mix * 0.5);
      return o;
    });
    return { ch, sr: a.sr };
  },
};

const freezeRev: ModuleDef = {
  id: 'reverb-freeze',
  tab: 'space',
  name: 'Reverb freeze',
  blurb: 'hold a moment as an endless wash',
  about: 'Feeds a slice of the sound into a reverb that never decays, so that moment stretches into a sustained cloud. Position and length pick the slice; Hold sets how long the wash continues after the sound ends.',
  params: [P('pos', 'Slice position', 0, 100, 1, 30, pct), P('len', 'Slice length', 20, 2000, 1, 250, ms), P('hold', 'Hold', 1, 30, 0.5, 8, sec), dampP, P('mix', 'Mix', 0, 100, 1, 70, pct)],
  summary: (v) => [`at ${pct(num(v, 'pos'))}`, `hold ${sec(num(v, 'hold'))}`],
  process(a, v) {
    const n = a.ch[0].length;
    const start = Math.round((num(v, 'pos') / 100) * Math.max(0, n - 1));
    const L = Math.round((num(v, 'len') / 1000) * a.sr);
    const gate = new Float32Array(n);
    for (let i = start; i < Math.min(n, start + L); i++) gate[i] = Math.sin((Math.PI * (i - start)) / L);
    return reverbChannels(a, true, (side) => ({ size: 1.4, rt60: 5, damp: 0, side, preMs: 0, freeze: true, inGain: gate, tailSec: num(v, 'hold') }), num(v, 'mix') / 100, 1);
  },
};

const shimmer: ModuleDef = {
  id: 'shimmer-reverb',
  tab: 'space',
  name: 'Shimmer reverb',
  blurb: 'the tail rises in pitch',
  about: 'Pitch-shifted reverb is fed back into the reverb, so the tail climbs in octaves or fifths as it fades, like a choir swelling behind the sound.',
  params: [rtP, P('shift', 'Shift', -12, 24, 1, 12, st), P('amount', 'Shimmer', 0, 90, 1, 45, pct), dampP, mixP],
  summary: (v) => [`${st(num(v, 'shift'))}`, `shimmer ${pct(num(v, 'amount'))}`],
  process(a, v) {
    return reverbChannels(a, true, (side) => ({ size: 1.3, rt60: num(v, 'rt'), damp: num(v, 'damp') / 100, side, preMs: 10, shimmer: { ratio: Math.pow(2, num(v, 'shift') / 12), amount: (num(v, 'amount') / 100) * 0.55 }, tailSec: Math.min(MAX_TAIL, num(v, 'rt')) }), num(v, 'mix') / 100);
  },
};

// ---------------------------------------------------------------- convolution

function fft(re: Float64Array, im: Float64Array, inverse: boolean) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

export function convolve(x: Float32Array, ir: Float32Array): Float32Array {
  const L = ir.length;
  const B = Math.max(16384, Math.min(262144, 1 << Math.ceil(Math.log2(L))));
  let N = 1;
  while (N < B + L) N <<= 1;
  const hr = new Float64Array(N);
  const hi = new Float64Array(N);
  for (let i = 0; i < L; i++) hr[i] = ir[i];
  fft(hr, hi, false);
  const out = new Float32Array(x.length + L - 1);
  const xr = new Float64Array(N);
  const xi = new Float64Array(N);
  for (let s = 0; s < x.length; s += B) {
    xr.fill(0);
    xi.fill(0);
    const e = Math.min(x.length, s + B);
    for (let i = s; i < e; i++) xr[i - s] = x[i];
    fft(xr, xi, false);
    for (let k = 0; k < N; k++) {
      const r = xr[k] * hr[k] - xi[k] * hi[k];
      xi[k] = xr[k] * hi[k] + xi[k] * hr[k];
      xr[k] = r;
    }
    fft(xr, xi, true);
    const m = Math.min(N, out.length - s);
    for (let i = 0; i < m; i++) out[s + i] += xr[i];
  }
  return out;
}

const convolution: ModuleDef = {
  id: 'convolution-reverb',
  tab: 'space',
  name: 'Convolution reverb',
  blurb: 'your own recording is the space',
  about: 'Convolves the sound with another sound from your library, which acts as the impulse response. Use a recorded clap in a room for a real space, or any sound for an unreal one: each moment of the sound is replaced by a copy of the other. Only the first 10 seconds of the impulse are used.',
  params: [
    { kind: 'sound', id: 'ir', label: 'Impulse response', def: '' },
    SEL('dir', 'Direction', 'fwd', [['fwd', 'as recorded'], ['rev', 'reversed']]),
    P('pre', 'Pre-delay', 0, 500, 1, 0, ms),
    P('mix', 'Mix', 0, 100, 1, 50, pct),
  ],
  summary: (v) => [str(v, 'dir') === 'rev' ? 'reversed' : 'as recorded', `mix ${pct(num(v, 'mix'))}`],
  async process(a, v, env) {
    const id = str(v, 'ir');
    const irA = id ? await env.getAudio(id) : null;
    if (!irA) throw new Error('Convolution reverb: choose an impulse response sound');
    const maxL = Math.round(Math.min(10, irA.ch[0].length / irA.sr) * a.sr);
    // simple resample of the impulse to our rate if needed
    const toRate = (d: Float32Array) => {
      if (irA.sr === a.sr) return d.slice(0, maxL);
      const m = Math.min(maxL, Math.floor((d.length * a.sr) / irA.sr));
      const o = new Float32Array(m);
      for (let i = 0; i < m; i++) {
        const p = (i * irA.sr) / a.sr;
        const i0 = Math.floor(p);
        const f = p - i0;
        o[i] = d[i0] * (1 - f) + (d[i0 + 1] ?? d[i0]) * f;
      }
      return o;
    };
    const irs = a.ch.map((_, c) => {
      const d = toRate(irA.ch[Math.min(c, irA.ch.length - 1)]);
      if (str(v, 'dir') === 'rev') d.reverse();
      const pd = Math.round((num(v, 'pre') / 1000) * a.sr);
      const o = new Float32Array(d.length + pd);
      o.set(d, pd);
      // equalise loudness: unit energy
      let e = 0;
      for (let i = 0; i < o.length; i++) e += o[i] * o[i];
      const g = e > 0 ? 1 / Math.sqrt(e) : 1;
      for (let i = 0; i < o.length; i++) o[i] *= g;
      return o;
    });
    const wets = a.ch.map((d, c) => convolve(d, irs[c]));
    const len = wets[0].length;
    const mix = num(v, 'mix') / 100;
    const dryRms = rmsOf(a.ch[0]);
    const norm = dryRms > 0 ? dryRms / Math.max(1e-9, rmsOf(wets[0].subarray(0, a.ch[0].length))) : 1;
    return {
      sr: a.sr,
      ch: a.ch.map((d, c) => {
        const o = new Float32Array(len);
        for (let i = 0; i < len; i++) o[i] = (i < d.length ? d[i] * (1 - mix) : 0) + wets[c][i] * mix * Math.min(8, norm);
        return o;
      }),
    };
  },
};

export const SPACE_MODULES: ModuleDef[] = [
  delay,
  multitap,
  pingPong,
  tapeEcho,
  bbd,
  pitchDelay,
  reverseEcho,
  cascade,
  granularDelay,
  reverb,
  room,
  plate,
  spring,
  reverseReverb,
  freezeRev,
  shimmer,
  convolution,
];
