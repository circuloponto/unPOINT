import type { Audio, Channels, CurveParam, ModuleDef, NumParam, SelParam, Values } from './types';
import { clamp, lowpass2, msToSamples, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;

const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({
  kind: 'sel', id, label, def, options: options.map(([value, label]) => ({ value, label })),
});
const ms = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`;
const dB = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
const sec = (v: number) => `${v} s`;
const pct = (v: number) => `${Math.round(v)}%`;
const d2 = (v: number) => v.toFixed(2);
const ratioFmt = (v: number) => `${v.toFixed(1)}:1`;

const db2g = (d: number) => Math.pow(10, d / 20);
const g2db = (g: number) => 20 * Math.log10(Math.max(g, 1e-9));
const nSamples = (c: Channels) => c[0].length;

/** Loudest absolute sample across channels, per sample: one detector shared by all channels (linked). */
function detect(ch: Channels): Float32Array {
  const out = new Float32Array(ch[0].length);
  for (const d of ch) for (let i = 0; i < d.length; i++) {
    const a = Math.abs(d[i]);
    if (a > out[i]) out[i] = a;
  }
  return out;
}

/** Peak envelope follower with separate attack and release times. */
function follow(x: Float32Array, sr: number, attMs: number, relMs: number): Float32Array {
  const aA = Math.exp(-1 / (Math.max(0.01, attMs) * 0.001 * sr));
  const aR = Math.exp(-1 / (Math.max(0.01, relMs) * 0.001 * sr));
  const out = new Float32Array(x.length);
  let e = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    e = v > e ? aA * e + (1 - aA) * v : aR * e + (1 - aR) * v;
    out[i] = e;
  }
  return out;
}

/** Smooths a gain curve in dB: moves down with the attack time, up with the release time. */
function smoothDb(target: Float32Array, sr: number, attMs: number, relMs: number): Float32Array {
  const aA = Math.exp(-1 / (Math.max(0.01, attMs) * 0.001 * sr));
  const aR = Math.exp(-1 / (Math.max(0.01, relMs) * 0.001 * sr));
  const out = new Float32Array(target.length);
  let g = 0;
  for (let i = 0; i < target.length; i++) {
    const a = target[i] < g ? aA : aR;
    g = a * g + (1 - a) * target[i];
    out[i] = g;
  }
  return out;
}

/** Applies one gain curve (in dB) to every channel. */
function applyDb(ch: Channels, gainDb: Float32Array, extraDb = 0): Channels {
  return ch.map((d) => {
    const o = new Float32Array(d.length);
    for (let i = 0; i < d.length; i++) o[i] = d[i] * db2g(gainDb[i] + extraDb);
    return o;
  });
}

function applyLinear(ch: Channels, gain: Float32Array): Channels {
  return ch.map((d) => {
    const o = new Float32Array(d.length);
    for (let i = 0; i < d.length; i++) o[i] = d[i] * gain[i];
    return o;
  });
}

/** Static compressor curve with soft knee: returns the gain change in dB for a level in dB. */
function compressCurve(level: number, thr: number, ratio: number, knee: number): number {
  const over = level - thr;
  const slope = 1 / ratio - 1;
  if (knee > 0 && 2 * Math.abs(over) <= knee) return (slope * (over + knee / 2) ** 2) / (2 * knee);
  return over > 0 ? slope * over : 0;
}

function compressChannels(ch: Channels, sr: number, thr: number, ratio: number, att: number, rel: number, knee: number, makeup: number): Channels {
  const env = follow(detect(ch), sr, 0.2, 4);
  const target = new Float32Array(env.length);
  for (let i = 0; i < env.length; i++) target[i] = compressCurve(g2db(env[i]), thr, ratio, knee);
  return applyDb(ch, smoothDb(target, sr, att, rel), makeup);
}

export function evalCurve(pts: [number, number][], x: number): number {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return pts[pts.length - 1][1];
}

export function parseCurve(s: string): [number, number][] {
  try {
    const pts = JSON.parse(s) as [number, number][];
    if (Array.isArray(pts) && pts.length >= 2) return [...pts].sort((a, b) => a[0] - b[0]);
  } catch {
    /* fall through */
  }
  return [[0, 0], [1, 1]];
}

const out = (ch: Channels, a: Audio): Audio => ({ ch, sr: a.sr });

// ================================================================ envelope shaping

const CURVE: CurveParam = { kind: 'curve', id: 'curve', label: 'Envelope', def: JSON.stringify([[0, 0], [0.08, 1], [0.5, 0.6], [1, 0]]) };

const envelopeRedraw: ModuleDef = {
  id: 'envelope-redraw',
  tab: 'dynamics',
  name: 'Envelope redraw',
  blurb: 'draw a new loudness shape',
  about:
    'Draw a loudness curve over the length of the sound. Impose multiplies the sound by it. Replace first flattens the sound\'s own loudness, then applies yours, so the original shape disappears. Depth blends between the original and the result. Click in the curve to add a point, drag to move it, double-click a point to remove it.',
  params: [
    CURVE,
    SEL('mode', 'Mode', 'impose', [['impose', 'impose (multiply)'], ['replace', 'replace the sound\'s own envelope']]),
    P('depth', 'Depth', 0, 100, 1, 100, pct),
  ],
  summary: (v) => [str(v, 'mode'), `depth ${pct(num(v, 'depth'))}`],
  process(a, v) {
    const pts = parseCurve(str(v, 'curve'));
    const n = nSamples(a.ch);
    const depth = num(v, 'depth') / 100;
    const g = new Float32Array(n);
    if (str(v, 'mode') === 'replace') {
      const env = follow(detect(a.ch), a.sr, 8, 40);
      for (let i = 0; i < n; i++) {
        const target = evalCurve(pts, i / (n - 1));
        const flat = Math.min(100, target / Math.max(env[i], 0.001));
        g[i] = 1 - depth + depth * flat;
      }
    } else {
      for (let i = 0; i < n; i++) g[i] = 1 - depth + depth * evalCurve(pts, i / (n - 1));
    }
    return out(applyLinear(a.ch, g), a);
  },
};

const dovetail: ModuleDef = {
  id: 'dovetail',
  tab: 'dynamics',
  name: 'Dovetail',
  blurb: 'fade in and out',
  about: 'Fades the start in and the end out. Cosine is smooth, exponential feels natural for decays, linear is the plain ramp.',
  params: [P('in', 'Fade in', 0, 5000, 1, 20, ms), P('out', 'Fade out', 0, 10000, 1, 200, ms), SEL('shape', 'Shape', 'cos', [['lin', 'linear'], ['cos', 'cosine'], ['exp', 'exponential']])],
  summary: (v) => [`in ${ms(num(v, 'in'))}`, `out ${ms(num(v, 'out'))}`, str(v, 'shape')],
  process(a, v) {
    const n = nSamples(a.ch);
    const fi = Math.min(n, msToSamples(num(v, 'in'), a.sr));
    const fo = Math.min(n, msToSamples(num(v, 'out'), a.sr));
    const sh = str(v, 'shape');
    const f = (t: number) => (sh === 'lin' ? t : sh === 'cos' ? 0.5 - 0.5 * Math.cos(Math.PI * t) : t * t * t);
    const g = new Float32Array(n).fill(1);
    for (let i = 0; i < fi; i++) g[i] *= f(i / fi);
    for (let i = 0; i < fo; i++) g[n - 1 - i] *= f(i / fo);
    return out(applyLinear(a.ch, g), a);
  },
};

const swell: ModuleDef = {
  id: 'swell',
  tab: 'dynamics',
  name: 'Swell',
  blurb: 'rise to a peak, then fall',
  about: 'The sound grows to full level at the peak position, then fades away. Curve below 1 rises fast then eases; above 1 stays quiet and then surges.',
  params: [P('peak', 'Peak position', 1, 99, 1, 60, pct), P('rise', 'Rise curve', 0.3, 4, 0.05, 2, d2), P('fall', 'Fall curve', 0.3, 4, 0.05, 1.5, d2)],
  summary: (v) => [`peak at ${pct(num(v, 'peak'))}`],
  process(a, v) {
    const n = nSamples(a.ch);
    const pk = (num(v, 'peak') / 100) * (n - 1);
    const g = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      g[i] = i < pk ? Math.pow(i / pk, num(v, 'rise')) : Math.pow(1 - (i - pk) / Math.max(1, n - 1 - pk), num(v, 'fall'));
    }
    return out(applyLinear(a.ch, g), a);
  },
};

const curtail: ModuleDef = {
  id: 'curtail',
  tab: 'dynamics',
  name: 'Curtail',
  blurb: 'cut it short with a fade',
  about: 'Keeps only the first part of the sound and fades it out early.',
  params: [P('length', 'Keep', 0.05, 120, 0.05, 1.5, sec), P('fade', 'Fade out', 1, 5000, 1, 150, ms)],
  summary: (v) => [`keep ${sec(num(v, 'length'))}`, `fade ${ms(num(v, 'fade'))}`],
  process(a, v) {
    const keep = Math.min(nSamples(a.ch), Math.max(2, Math.round(num(v, 'length') * a.sr)));
    const fo = Math.min(keep, msToSamples(num(v, 'fade'), a.sr));
    const ch = a.ch.map((d) => {
      const o = d.slice(0, keep);
      for (let i = 0; i < fo; i++) o[keep - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fo);
      return o;
    });
    return out(ch, a);
  },
};

const spike: ModuleDef = {
  id: 'spike',
  tab: 'dynamics',
  name: 'Spike',
  blurb: 'boost at the loudest point',
  about: 'Finds the loudest moment and lifts a narrow bump of level around it, so the peak jumps out.',
  params: [P('boost', 'Boost', 0, 24, 0.5, 9, dB), P('width', 'Width', 5, 2000, 1, 80, ms)],
  summary: (v) => [dB(num(v, 'boost')), ms(num(v, 'width'))],
  process(a, v) {
    const env = follow(detect(a.ch), a.sr, 2, 20);
    let pk = 0;
    for (let i = 1; i < env.length; i++) if (env[i] > env[pk]) pk = i;
    const sigma = Math.max(1, (msToSamples(num(v, 'width'), a.sr)) / 2.355);
    const gdb = new Float32Array(env.length);
    for (let i = 0; i < env.length; i++) gdb[i] = num(v, 'boost') * Math.exp(-0.5 * ((i - pk) / sigma) ** 2);
    return out(applyDb(a.ch, gdb), a);
  },
};

const expDecay: ModuleDef = {
  id: 'exp-decay',
  tab: 'dynamics',
  name: 'Exponential decay',
  blurb: 'fade to true silence',
  about: 'Imposes a true exponential decay. "Reaches -60 dB after" sets the time; "over the whole sound" makes it hit -80 dB exactly at the end.',
  params: [SEL('mode', 'Decay length', 'time', [['time', 'reaches -60 dB after…'], ['sound', 'over the whole sound']]), P('t60', 'Time (-60 dB)', 0.05, 60, 0.05, 2, sec)],
  summary: (v) => [str(v, 'mode') === 'time' ? `-60 dB in ${sec(num(v, 't60'))}` : 'over the whole sound'],
  process(a, v) {
    const n = nSamples(a.ch);
    const k = str(v, 'mode') === 'time' ? 6.908 / (num(v, 't60') * a.sr) : 9.21 / n;
    const g = new Float32Array(n);
    for (let i = 0; i < n; i++) g[i] = Math.exp(-k * i);
    return out(applyLinear(a.ch, g), a);
  },
};

const pluck: ModuleDef = {
  id: 'pluck',
  tab: 'dynamics',
  name: 'Pluck',
  blurb: 'plucked start on any sound',
  about: 'Gives any sound a plucked-string loudness: a sharp attack followed by an exponential decay.',
  params: [P('attack', 'Attack', 0.1, 100, 0.1, 2, ms), P('decay', 'Decay (-60 dB)', 0.05, 20, 0.05, 1.2, sec)],
  summary: (v) => [`attack ${ms(num(v, 'attack'))}`, `decay ${sec(num(v, 'decay'))}`],
  process(a, v) {
    const n = nSamples(a.ch);
    const att = Math.max(1, msToSamples(num(v, 'attack'), a.sr));
    const k = 6.908 / (num(v, 'decay') * a.sr);
    const g = new Float32Array(n);
    for (let i = 0; i < n; i++) g[i] = Math.min(1, i / att) * Math.exp(-k * i);
    return out(applyLinear(a.ch, g), a);
  },
};

const peakChop: ModuleDef = {
  id: 'peak-chop',
  tab: 'dynamics',
  name: 'Peak chop',
  blurb: 'isolate peaks and rearrange',
  about: 'Finds the loudest peaks, cuts a short piece around each, and rejoins them in a new order: shuffled, loudest first, or backwards.',
  params: [
    P('threshold', 'Peak threshold', 5, 95, 1, 40, pct),
    P('spacing', 'Min spacing', 20, 2000, 1, 150, ms),
    P('pre', 'Before peak', 0, 500, 1, 20, ms),
    P('post', 'After peak', 10, 2000, 1, 200, ms),
    SEL('order', 'Order', 'shuffle', [['shuffle', 'shuffle'], ['loud', 'loudest first'], ['rev', 'backwards']]),
    P('seed', 'Seed', 1, 999, 1, 7),
  ],
  summary: (v) => [`${str(v, 'order')}`, `threshold ${pct(num(v, 'threshold'))}`],
  process(a, v) {
    const n = nSamples(a.ch);
    const env = follow(detect(a.ch), a.sr, 1, 30);
    let max = 0;
    for (let i = 0; i < n; i++) if (env[i] > max) max = env[i];
    const thr = (num(v, 'threshold') / 100) * max;
    const gap = msToSamples(num(v, 'spacing'), a.sr);
    const pre = msToSamples(num(v, 'pre'), a.sr);
    const post = msToSamples(num(v, 'post'), a.sr);
    const peaks: { i: number; level: number }[] = [];
    for (let i = 1; i < n - 1; i++) {
      if (env[i] >= thr && env[i] >= env[i - 1] && env[i] > env[i + 1]) {
        const last = peaks[peaks.length - 1];
        if (last && i - last.i < gap) {
          if (env[i] > last.level) peaks[peaks.length - 1] = { i, level: env[i] };
        } else peaks.push({ i, level: env[i] });
      }
    }
    if (peaks.length < 2) throw new Error('Peak chop: fewer than two peaks found, lower the threshold');
    const rand = rng(num(v, 'seed') * 2741);
    let order = peaks.slice();
    if (str(v, 'order') === 'loud') order.sort((x, y) => y.level - x.level);
    else if (str(v, 'order') === 'rev') order.reverse();
    else {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    }
    order = order.slice(0, 4000);
    const pieces: Channels[] = order.map((p) => a.ch.map((d) => d.slice(Math.max(0, p.i - pre), Math.min(n, p.i + post))));
    const xf = Math.min(msToSamples(4, a.sr), pre || msToSamples(4, a.sr));
    return out(joinPieces(pieces, xf), a);
  },
};

function joinPieces(pieces: Channels[], xf: number): Channels {
  // simple butt-join with a short fade at each seam (peak pieces are short and already in/out of silence)
  const total = pieces.reduce((s, p) => s + p[0].length, 0);
  const nCh = pieces[0].length;
  const res: Channels = Array.from({ length: nCh }, () => new Float32Array(total));
  let o = 0;
  for (const p of pieces) {
    const L = p[0].length;
    const f = Math.min(xf, L >> 1);
    for (let c = 0; c < nCh; c++) {
      for (let i = 0; i < L; i++) {
        let g = 1;
        if (i < f) g *= i / f;
        if (i >= L - f) g *= (L - 1 - i) / f;
        res[c][o + i] = p[c][i] * g;
      }
    }
    o += L;
  }
  return res;
}

const flatten: ModuleDef = {
  id: 'flatten',
  tab: 'dynamics',
  name: 'Flatten',
  blurb: 'even out the level',
  about: 'A slow leveller: quiet passages are raised and loud ones lowered toward a target level, so separate elements end up at a similar loudness. Window sets how quickly it reacts.',
  params: [P('target', 'Target level', -48, -3, 1, -18, (v) => `${v} dB`), P('window', 'Window', 20, 2000, 1, 300, ms), P('boost', 'Max boost', 0, 36, 1, 18, dB), P('cut', 'Max cut', 0, 36, 1, 18, dB), P('amount', 'Amount', 0, 100, 1, 100, pct)],
  summary: (v) => [`target ${num(v, 'target')} dB`, `window ${ms(num(v, 'window'))}`],
  process(a, v) {
    const n = nSamples(a.ch);
    // RMS-ish level over the window
    const det = detect(a.ch);
    const sq = new Float32Array(n);
    for (let i = 0; i < n; i++) sq[i] = det[i] * det[i];
    const k = Math.exp(-1 / (Math.max(1, num(v, 'window')) * 0.001 * a.sr));
    const target = new Float32Array(n);
    let e = 0;
    for (let i = 0; i < n; i++) {
      e = k * e + (1 - k) * sq[i];
      const lvl = 10 * Math.log10(Math.max(e, 1e-12));
      // do not lift what is basically silence
      const want = lvl < -70 ? 0 : clamp(num(v, 'target') - lvl, -num(v, 'cut'), num(v, 'boost'));
      target[i] = want * (num(v, 'amount') / 100);
    }
    return out(applyDb(a.ch, smoothDb(target, a.sr, 20, 80)), a);
  },
};

const tremolo: ModuleDef = {
  id: 'tremolo',
  tab: 'dynamics',
  name: 'Tremolo',
  blurb: 'amplitude modulation',
  about: 'Periodic level wobble. Slow rates are tremolo; above about 20 Hz it turns into a buzzing roughness. Stereo phase offsets the two channels so the sound seems to circle.',
  params: [P('rate', 'Rate', 0.1, 120, 0.1, 5, (v) => `${v.toFixed(1)} Hz`), P('depth', 'Depth', 0, 100, 1, 70, pct), SEL('shape', 'Shape', 'sine', [['sine', 'sine'], ['tri', 'triangle'], ['square', 'soft square'], ['rand', 'random steps']]), P('stereo', 'Stereo phase', 0, 180, 1, 0, (v) => `${v}°`), P('seed', 'Seed (random)', 1, 999, 1, 3)],
  summary: (v) => [`${num(v, 'rate').toFixed(1)} Hz`, `depth ${pct(num(v, 'depth'))}`, str(v, 'shape')],
  process(a, v) {
    const depth = num(v, 'depth') / 100;
    const sh = str(v, 'shape');
    const rand = rng(num(v, 'seed') * 811);
    const ch = a.ch.map((d, c) => {
      const o = new Float32Array(d.length);
      const ph = c === 1 ? (num(v, 'stereo') / 360) : 0;
      const period = a.sr / num(v, 'rate');
      let held = rand();
      let lastCycle = -1;
      for (let i = 0; i < d.length; i++) {
        const t = i / period + ph;
        const f = t - Math.floor(t);
        let lfo: number; // 0..1
        if (sh === 'sine') lfo = 0.5 - 0.5 * Math.cos(2 * Math.PI * f);
        else if (sh === 'tri') lfo = f < 0.5 ? f * 2 : 2 - f * 2;
        else if (sh === 'square') lfo = 0.5 + 0.5 * Math.tanh(6 * Math.sin(2 * Math.PI * f));
        else {
          const cyc = Math.floor(t);
          if (cyc !== lastCycle) {
            held = rand();
            lastCycle = cyc;
          }
          lfo = held;
        }
        o[i] = d[i] * (1 - depth * (1 - lfo));
      }
      return o;
    });
    return out(ch, a);
  },
};

// ================================================================ dynamics

const transientShaper: ModuleDef = {
  id: 'transient-shaper',
  tab: 'dynamics',
  name: 'Transient shaper',
  blurb: 'attacks and sustains separately',
  about: 'Compares a fast and a slow level follower to tell attacks from sustained parts, then raises or lowers each. Works the same at any input level.',
  params: [P('attack', 'Attack', -18, 18, 0.5, 6, dB), P('sustain', 'Sustain', -18, 18, 0.5, 0, dB), P('speed', 'Sensitivity', 1, 100, 1, 50, pct)],
  summary: (v) => [`attack ${dB(num(v, 'attack'))}`, `sustain ${dB(num(v, 'sustain'))}`],
  process(a, v) {
    const det = detect(a.ch);
    const fast = follow(det, a.sr, 1, 15);
    const slow = follow(det, a.sr, 25, 120);
    const sens = 12 - 11 * (num(v, 'speed') / 100); // dB of difference that counts as a full attack
    const target = new Float32Array(det.length);
    for (let i = 0; i < det.length; i++) {
      const diff = g2db(fast[i]) - g2db(slow[i]);
      const k = clamp(diff / sens, 0, 1);
      target[i] = k * num(v, 'attack') + (1 - k) * num(v, 'sustain');
    }
    return out(applyDb(a.ch, smoothDb(target, a.sr, 1.5, 6)), a);
  },
};

const attackEmphasis: ModuleDef = {
  id: 'attack-emphasis',
  tab: 'dynamics',
  name: 'Attack emphasis',
  blurb: 'sharpen the onsets',
  about: 'Strengthens the attack of every event without touching what follows it.',
  params: [P('amount', 'Amount', 0, 24, 0.5, 9, dB), P('speed', 'Sensitivity', 1, 100, 1, 60, pct)],
  summary: (v) => [dB(num(v, 'amount'))],
  process(a, v, env) {
    return transientShaper.process(a, { attack: num(v, 'amount'), sustain: 0, speed: num(v, 'speed') }, env) as Audio;
  },
};

const compressor: ModuleDef = {
  id: 'compressor',
  tab: 'dynamics',
  name: 'Compressor',
  blurb: 'reduce the dynamic range',
  about: 'Turns down what rises above the threshold by the ratio. Attack and release set how quickly it clamps and lets go. Knee softens the start. Makeup raises the result back up.',
  params: [P('thr', 'Threshold', -60, 0, 0.5, -20, dB), P('ratio', 'Ratio', 1, 20, 0.1, 4, ratioFmt), P('att', 'Attack', 0.1, 200, 0.1, 10, ms), P('rel', 'Release', 5, 2000, 1, 150, ms), P('knee', 'Knee', 0, 24, 0.5, 6, dB), P('makeup', 'Makeup', -12, 24, 0.5, 0, dB)],
  summary: (v) => [`${dB(num(v, 'thr'))} · ${ratioFmt(num(v, 'ratio'))}`, `att ${ms(num(v, 'att'))} · rel ${ms(num(v, 'rel'))}`],
  process(a, v) {
    return out(compressChannels(a.ch, a.sr, num(v, 'thr'), num(v, 'ratio'), num(v, 'att'), num(v, 'rel'), num(v, 'knee'), num(v, 'makeup')), a);
  },
};

const expander: ModuleDef = {
  id: 'expander',
  tab: 'dynamics',
  name: 'Expander',
  blurb: 'push quiet parts down',
  about: 'The opposite of a compressor: below the threshold, quiet parts are turned down further by the ratio, which widens the dynamic range and lowers noise between events.',
  params: [P('thr', 'Threshold', -80, 0, 0.5, -40, dB), P('ratio', 'Ratio', 1, 10, 0.1, 2, ratioFmt), P('att', 'Attack', 0.1, 200, 0.1, 2, ms), P('rel', 'Release', 5, 2000, 1, 120, ms), P('range', 'Max reduction', 6, 90, 1, 40, (v) => `${v} dB`)],
  summary: (v) => [`${dB(num(v, 'thr'))} · ${ratioFmt(num(v, 'ratio'))}`],
  process(a, v) {
    const env = follow(detect(a.ch), a.sr, 0.2, 4);
    const target = new Float32Array(env.length);
    for (let i = 0; i < env.length; i++) {
      const lvl = g2db(env[i]);
      target[i] = lvl < num(v, 'thr') ? -Math.min(num(v, 'range'), (num(v, 'ratio') - 1) * (num(v, 'thr') - lvl)) : 0;
    }
    return out(applyDb(a.ch, smoothDb(target, a.sr, num(v, 'att'), num(v, 'rel'))), a);
  },
};

const limiter: ModuleDef = {
  id: 'limiter',
  tab: 'dynamics',
  name: 'Limiter',
  blurb: 'nothing above the ceiling',
  about: 'Looks ahead and turns the level down smoothly before any peak would pass the ceiling, so nothing exceeds it. Release sets how quickly the level returns.',
  params: [P('ceiling', 'Ceiling', -24, 0, 0.1, -1, dB), P('look', 'Lookahead', 1, 30, 0.5, 5, ms), P('rel', 'Release', 10, 1000, 1, 120, ms)],
  summary: (v) => [`ceiling ${dB(num(v, 'ceiling'))}`],
  process(a, v) {
    const n = nSamples(a.ch);
    const ceil = db2g(num(v, 'ceiling'));
    const D = Math.max(1, msToSamples(num(v, 'look'), a.sr));
    const det = detect(a.ch);
    const need = new Float32Array(n);
    for (let i = 0; i < n; i++) need[i] = det[i] > ceil ? ceil / det[i] : 1;

    // sliding minimum over [i-D, i+D] (monotonic deque), then a box average of the same width
    const mins = new Float32Array(n);
    const dq = new Int32Array(n);
    let head = 0;
    let tail = 0;
    let next = 0;
    for (let i = 0; i < n; i++) {
      const hi = Math.min(n - 1, i + D);
      while (next <= hi) {
        while (tail > head && need[dq[tail - 1]] >= need[next]) tail--;
        dq[tail++] = next++;
      }
      while (dq[head] < i - D) head++;
      mins[i] = need[dq[head]];
    }
    const prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + mins[i];
    const rel = Math.exp(-1 / (num(v, 'rel') * 0.001 * a.sr));
    const g = new Float32Array(n);
    let prev = 1;
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - D);
      const hi = Math.min(n - 1, i + D);
      const avg = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
      prev = Math.min(avg, prev + (1 - prev) * (1 - rel)); // falls at once, recovers with the release
      g[i] = prev;
    }
    return out(applyLinear(a.ch, g), a);
  },
};

const gate: ModuleDef = {
  id: 'gate',
  tab: 'dynamics',
  name: 'Gate',
  blurb: 'silence below a threshold',
  about: 'Closes the sound when it falls below the threshold. Hold keeps it open for a moment after a drop so tails are not chopped, Range sets how far it closes (-80 dB is full silence).',
  params: [P('thr', 'Threshold', -80, 0, 0.5, -45, dB), P('att', 'Attack', 0.1, 100, 0.1, 1, ms), P('hold', 'Hold', 0, 1000, 1, 60, ms), P('rel', 'Release', 5, 2000, 1, 120, ms), P('range', 'Range', -80, 0, 1, -80, (v) => `${v} dB`)],
  summary: (v) => [`${dB(num(v, 'thr'))}`, `hold ${ms(num(v, 'hold'))}`],
  process(a, v) {
    const env = follow(detect(a.ch), a.sr, 0.5, 6);
    const hold = msToSamples(num(v, 'hold'), a.sr);
    const thr = num(v, 'thr');
    const target = new Float32Array(env.length);
    let open = false;
    let counter = 0;
    for (let i = 0; i < env.length; i++) {
      const lvl = g2db(env[i]);
      if (lvl > thr) {
        open = true;
        counter = hold;
      } else if (open && lvl < thr - 3) {
        if (counter > 0) counter--;
        else open = false;
      }
      target[i] = open ? 0 : num(v, 'range');
    }
    return out(applyDb(a.ch, smoothDb(target, a.sr, num(v, 'rel'), num(v, 'att'))), a);
  },
};

const multiband: ModuleDef = {
  id: 'multiband',
  tab: 'dynamics',
  name: 'Multiband dynamics',
  blurb: 'compress each band apart',
  about: 'Splits the sound into low, mid and high bands, compresses each one separately and adds them back. The bands are made by subtraction, so with no compression they sum back to the original exactly. A ratio below 1 expands that band.',
  params: [
    P('low', 'Low / mid split', 50, 2000, 1, 200, (v) => `${v} Hz`),
    P('high', 'Mid / high split', 1000, 12000, 10, 3000, (v) => `${v} Hz`),
    P('thr', 'Threshold', -60, 0, 0.5, -24, dB),
    P('rLow', 'Low ratio', 0.5, 20, 0.1, 3, ratioFmt),
    P('rMid', 'Mid ratio', 0.5, 20, 0.1, 2, ratioFmt),
    P('rHigh', 'High ratio', 0.5, 20, 0.1, 4, ratioFmt),
    P('att', 'Attack', 0.1, 200, 0.1, 10, ms),
    P('rel', 'Release', 5, 2000, 1, 150, ms),
  ],
  summary: (v) => [`${num(v, 'low')} / ${num(v, 'high')} Hz`, `${dB(num(v, 'thr'))}`],
  process(a, v) {
    const lowBand: Channels = a.ch.map((d) => {
      const o = d.slice();
      lowpass2(o, a.sr, num(v, 'low'));
      lowpass2(o, a.sr, num(v, 'low'));
      return o;
    });
    const rest: Channels = a.ch.map((d, c) => d.map((x, i) => x - lowBand[c][i]));
    const midBand: Channels = rest.map((d) => {
      const o = d.slice();
      lowpass2(o, a.sr, num(v, 'high'));
      lowpass2(o, a.sr, num(v, 'high'));
      return o;
    });
    const highBand: Channels = rest.map((d, c) => d.map((x, i) => x - midBand[c][i]));

    const comp = (band: Channels, ratio: number): Channels =>
      ratio >= 1
        ? compressChannels(band, a.sr, num(v, 'thr'), ratio, num(v, 'att'), num(v, 'rel'), 6, 0)
        : expandBand(band, a.sr, num(v, 'thr'), ratio, num(v, 'att'), num(v, 'rel'));
    const bands = [comp(lowBand, num(v, 'rLow')), comp(midBand, num(v, 'rMid')), comp(highBand, num(v, 'rHigh'))];
    const ch = a.ch.map((d, c) => {
      const o = new Float32Array(d.length);
      for (let i = 0; i < d.length; i++) o[i] = bands[0][c][i] + bands[1][c][i] + bands[2][c][i];
      return o;
    });
    return out(ch, a);
  },
};

/** Ratio below 1 on a band: raises what is above the threshold (upward expansion), by 1/ratio. */
function expandBand(band: Channels, sr: number, thr: number, ratio: number, att: number, rel: number): Channels {
  const env = follow(detect(band), sr, 0.2, 4);
  const target = new Float32Array(env.length);
  for (let i = 0; i < env.length; i++) {
    const over = g2db(env[i]) - thr;
    target[i] = over > 0 ? Math.min(18, (1 / ratio - 1) * over) : 0;
  }
  return applyDb(band, smoothDb(target, sr, att, rel));
}

const ducking: ModuleDef = {
  id: 'ducking',
  tab: 'dynamics',
  name: 'Ducking',
  blurb: 'another sound lowers this one',
  about: 'Whenever the chosen sound (the key) is loud, this sound is turned down, like a voice-over pushing the music under. The key is read from its start, in time with this sound. Where the key runs out, nothing ducks.',
  params: [{ kind: 'sound', id: 'key', label: 'Key sound', def: '' }, P('thr', 'Threshold', -70, 0, 0.5, -35, dB), P('amount', 'Duck by', 0, 60, 0.5, 18, (v) => `${v} dB`), P('att', 'Attack', 0.1, 300, 0.1, 15, ms), P('rel', 'Release', 10, 3000, 1, 300, ms)],
  summary: (v) => [`duck ${num(v, 'amount')} dB`, `thr ${dB(num(v, 'thr'))}`],
  async process(a, v, env) {
    const id = str(v, 'key');
    const key = id ? await env.getAudio(id) : null;
    if (!key) throw new Error('Ducking: choose a key sound');
    const kenv = follow(detect(key.ch), key.sr, 2, 20);
    const n = nSamples(a.ch);
    const target = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = Math.floor((i / a.sr) * key.sr);
      const over = k < kenv.length ? g2db(kenv[k]) - num(v, 'thr') : -99;
      target[i] = -num(v, 'amount') * clamp(over / 6, 0, 1);
    }
    return out(applyDb(a.ch, smoothDb(target, a.sr, num(v, 'att'), num(v, 'rel'))), a);
  },
};

export const DYNAMICS_MODULES: ModuleDef[] = [
  envelopeRedraw,
  dovetail,
  swell,
  curtail,
  spike,
  expDecay,
  pluck,
  peakChop,
  flatten,
  tremolo,
  transientShaper,
  attackEmphasis,
  compressor,
  expander,
  limiter,
  gate,
  multiband,
  ducking,
];
