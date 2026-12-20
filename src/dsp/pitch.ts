import type { Audio, Channels, ModuleDef, NumParam, SelParam, Values } from './types';
import { clamp, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;

const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({
  kind: 'sel', id, label, def, options: options.map(([value, text]) => ({ value, label: text })),
});
const st = (v: number) => `${v > 0 ? '+' : ''}${v} st`;
const pct = (v: number) => `${Math.round(v)}%`;
const ms = (v: number) => `${Math.round(v)} ms`;
const hz = (v: number) => (v < 10 ? `${v.toFixed(2)} Hz` : `${Math.round(v)} Hz`);
const ratioOf = (semi: number) => Math.pow(2, semi / 12);
const TAU = Math.PI * 2;

// ---------------------------------------------------------------- engines

/** Playback-rate resampling (changes length and pitch together), cubic-ish linear interpolation. */
function resample(d: Float32Array, ratio: number): Float32Array {
  const n = Math.max(1, Math.floor((d.length - 1) / ratio));
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * ratio;
    const i0 = Math.floor(p);
    const f = p - i0;
    o[i] = d[i0] * (1 - f) + (d[Math.min(d.length - 1, i0 + 1)] ?? 0) * f;
  }
  return o;
}

/** WSOLA time stretch: duration × factor, pitch unchanged. Positions are searched on the channel sum so channels stay in phase. */
function wsola(ch: Channels, sr: number, factor: number, grainMs: number): Channels {
  const total = ch[0].length;
  const N = Math.max(64, Math.round((grainMs / 1000) * sr) & ~1);
  const Hs = N >> 1;
  const Ha = Hs / factor;
  const outLen = Math.max(1, Math.round(total * factor));
  const tol = N >> 2;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((TAU * i) / N);
  const mono = new Float32Array(total);
  for (const d of ch) for (let i = 0; i < total; i++) mono[i] += d[i] / ch.length;
  const at = (i: number) => (i >= 0 && i < total ? mono[i] : 0);
  const out: Channels = ch.map(() => new Float32Array(outLen + N));
  const frames = Math.ceil(outLen / Hs) + 1;
  const L = Hs >> 1;
  let prev = 0;
  for (let m = 0; m < frames; m++) {
    const ideal = Math.round(m * Ha);
    let q = ideal;
    if (m > 0) {
      const nat = prev + Hs;
      let best = -Infinity;
      for (let k = -tol; k <= tol; k += 2) {
        const cand = ideal + k;
        let dot = 0;
        let e = 1e-9;
        for (let i = 0; i < L; i += 4) {
          const x = at(cand + i);
          dot += x * at(nat + i);
          e += x * x;
        }
        const sc = dot / Math.sqrt(e);
        if (sc > best) {
          best = sc;
          q = cand;
        }
      }
    }
    q = clamp(q, 0, Math.max(0, total - 1));
    const o = m * Hs;
    ch.forEach((d, c) => {
      for (let i = 0; i < N; i++) if (q + i < total) out[c][o + i] += win[i] * d[q + i];
    });
    prev = q;
  }
  return out.map((d) => d.subarray(0, outLen));
}

/** Pitch shift keeping duration: stretch by r, then play r times faster. */
function shiftWsola(ch: Channels, sr: number, ratio: number, grainMs: number): Channels {
  if (Math.abs(ratio - 1) < 1e-4) return ch.map((d) => d.slice());
  const target = ch[0].length;
  const st2 = wsola(ch, sr, ratio, grainMs);
  return st2.map((d) => {
    const r = resample(d, ratio);
    const o = new Float32Array(target);
    o.set(r.subarray(0, Math.min(target, r.length)));
    return o;
  });
}

/** Delay-line pitch shifter with a ratio that may change every sample (cheap, grainy, supports glides). */
function shiftDelayLine(d: Float32Array, sr: number, ratioAt: (i: number) => number, winMs: number): Float32Array {
  const win = Math.max(64, Math.round((winMs / 1000) * sr));
  const size = win + 8;
  const buf = new Float32Array(size);
  const o = new Float32Array(d.length);
  let phase = 0;
  let w = 0;
  for (let i = 0; i < d.length; i++) {
    buf[w] = d[i];
    phase += (1 - ratioAt(i)) / win;
    phase -= Math.floor(phase);
    let y = 0;
    for (let t = 0; t < 2; t++) {
      const p = (phase + t * 0.5) % 1;
      const pos = (((w - p * win) % size) + size) % size;
      const i0 = Math.floor(pos);
      const f = pos - i0;
      const s = buf[i0] * (1 - f) + buf[(i0 + 1) % size] * f;
      const g = Math.sin(Math.PI * p);
      y += g * g * s;
    }
    o[i] = y;
    w = (w + 1) % size;
  }
  return o;
}

function shift(a: Audio, semi: number, method: string, grainMs: number): Channels {
  const r = ratioOf(semi);
  if (method === 'delay') return a.ch.map((d) => shiftDelayLine(d, a.sr, () => r, grainMs));
  return shiftWsola(a.ch, a.sr, r, grainMs);
}

const mixChannels = (voices: { ch: Channels; g: number }[], len: number): Channels => {
  const nCh = voices[0].ch.length;
  const out: Channels = Array.from({ length: nCh }, () => new Float32Array(len));
  for (const v of voices) for (let c = 0; c < nCh; c++) for (let i = 0; i < Math.min(len, v.ch[c].length); i++) out[c][i] += v.ch[c][i] * v.g;
  return out;
};

const METHOD = SEL('method', 'Method', 'wsola', [['wsola', 'clean (stretch + resample)'], ['delay', 'granular (delay line, glidable)']]);
const GRAIN = P('grain', 'Grain size', 20, 300, 1, 70, ms);

// ---------------------------------------------------------------- modules

const pitchShift: ModuleDef = {
  id: 'pitch-shift',
  tab: 'pitch',
  name: 'Pitch shift',
  blurb: 'change pitch, keep duration',
  about: 'Moves the pitch up or down without changing the length. Clean stretches the sound and resamples it back, which keeps transients tidy for small to medium shifts. Granular uses a delay-line shifter that is rougher but handles big shifts and leaves a characteristic grainy shimmer. Formants move with the pitch, so large shifts sound like a different-sized source.',
  params: [P('semi', 'Semitones', -36, 36, 1, 3, st), P('cents', 'Fine', -100, 100, 1, 0, (v) => `${v} ct`), METHOD, GRAIN],
  summary: (v) => [`${st(num(v, 'semi') + num(v, 'cents') / 100)}`, str(v, 'method')],
  process(a, v) {
    return { ch: shift(a, num(v, 'semi') + num(v, 'cents') / 100, str(v, 'method'), num(v, 'grain')), sr: a.sr };
  },
};

const harmonizer: ModuleDef = {
  id: 'harmonizer',
  tab: 'pitch',
  name: 'Harmonizer',
  blurb: 'add voices at set intervals',
  about: 'Adds up to three pitch-shifted copies of the sound at the intervals you choose (7 = a fifth, 12 = an octave, 4 = a major third, -12 = octave down). Set a voice level to 0 to switch it off. Detune spreads the copies slightly so they do not sound like one fused tone.',
  params: [
    P('dry', 'Original', 0, 100, 1, 100, pct),
    P('i1', 'Voice 1 interval', -36, 36, 1, 4, st), P('l1', 'Voice 1 level', 0, 100, 1, 70, pct),
    P('i2', 'Voice 2 interval', -36, 36, 1, 7, st), P('l2', 'Voice 2 level', 0, 100, 1, 60, pct),
    P('i3', 'Voice 3 interval', -36, 36, 1, 12, st), P('l3', 'Voice 3 level', 0, 100, 1, 0, pct),
    P('detune', 'Detune', 0, 50, 1, 8, (v) => `${v} ct`),
    METHOD, GRAIN,
  ],
  summary: (v) => [[1, 2, 3].filter((k) => num(v, `l${k}`) > 0).map((k) => st(num(v, `i${k}`))).join(' ') || 'dry only'],
  process(a, v) {
    const voices: { ch: Channels; g: number }[] = [{ ch: a.ch, g: num(v, 'dry') / 100 }];
    [1, 2, 3].forEach((k, idx) => {
      if (num(v, `l${k}`) <= 0) return;
      const det = (idx - 1) * (num(v, 'detune') / 100);
      voices.push({ ch: shift(a, num(v, `i${k}`) + det, str(v, 'method'), num(v, 'grain')), g: num(v, `l${k}`) / 100 });
    });
    return { ch: mixChannels(voices, a.ch[0].length), sr: a.sr };
  },
};

const stack: ModuleDef = {
  id: 'pitch-stack',
  tab: 'pitch',
  name: 'Stack',
  blurb: 'a thick chord or a swarm of detuned copies',
  about: 'Piles up several shifted copies. Interval is the step between neighbouring voices (0 with some detune = a fat unison; 7 = stacked fifths; 12 = octaves). The copies are centred on the original, so Spread decides how far the pile reaches.',
  params: [P('voices', 'Voices', 2, 8, 1, 4), P('interval', 'Interval', 0, 12, 1, 0, st), P('detune', 'Detune', 0, 100, 1, 18, (v) => `${v} ct`), METHOD, GRAIN],
  summary: (v) => [`${num(v, 'voices')} voices`, `${st(num(v, 'interval'))}`],
  process(a, v) {
    const V = num(v, 'voices');
    const voices = Array.from({ length: V }, (_, k) => {
      const pos = k - (V - 1) / 2;
      const semi = pos * num(v, 'interval') + (pos / Math.max(1, (V - 1) / 2)) * (num(v, 'detune') / 100);
      return { ch: shift(a, semi, str(v, 'method'), num(v, 'grain')), g: 1 / Math.sqrt(V) };
    });
    return { ch: mixChannels(voices, a.ch[0].length), sr: a.sr };
  },
};

const octaveMove: ModuleDef = {
  id: 'octave-move',
  tab: 'pitch',
  name: 'Octave move',
  blurb: 'whole octaves up or down',
  about: 'Moves the sound by whole octaves. "Tape" plays it faster or slower, so the length changes with the pitch; "keep length" shifts the pitch only.',
  params: [P('oct', 'Octaves', -4, 4, 1, -1, (v) => `${v > 0 ? '+' : ''}${v}`), SEL('how', 'How', 'tape', [['tape', 'tape (length changes)'], ['keep', 'keep length']]), METHOD, GRAIN],
  summary: (v) => [`${num(v, 'oct') > 0 ? '+' : ''}${num(v, 'oct')} oct`, str(v, 'how')],
  process(a, v) {
    const r = Math.pow(2, num(v, 'oct'));
    if (str(v, 'how') === 'tape') return { ch: a.ch.map((d) => resample(d, r)), sr: a.sr };
    return { ch: shift(a, num(v, 'oct') * 12, str(v, 'method'), num(v, 'grain')), sr: a.sr };
  },
};

const vibrato: ModuleDef = {
  id: 'vibrato',
  tab: 'pitch',
  name: 'Vibrato',
  blurb: 'regular pitch wobble',
  about: 'A steady wobble in pitch. Depth is how many cents the pitch strays either side; Rate is how fast. Onset delays the start of the wobble so the sound begins steady, like a singer settling into vibrato.',
  params: [P('rate', 'Rate', 0.1, 20, 0.1, 5.5, hz), P('depth', 'Depth', 0, 400, 1, 40, (v) => `±${v} ct`), P('onset', 'Onset', 0, 5, 0.05, 0, (v) => `${v} s`)],
  summary: (v) => [hz(num(v, 'rate')), `±${num(v, 'depth')} ct`],
  process(a, v) {
    // delay-modulation vibrato: speed deviation = amp * 2π * rate / sr
    const dev = (Math.pow(2, num(v, 'depth') / 1200) - 1);
    const amp = (dev * a.sr) / (TAU * num(v, 'rate'));
    return {
      sr: a.sr,
      ch: a.ch.map((d) => {
        const o = new Float32Array(d.length);
        for (let i = 0; i < d.length; i++) {
          const on = num(v, 'onset') > 0 ? clamp(i / (num(v, 'onset') * a.sr), 0, 1) : 1;
          const p = i - amp * on * (1 + Math.sin((TAU * num(v, 'rate') * i) / a.sr));
          if (p < 0) { o[i] = d[0]; continue; }
          const i0 = Math.floor(p);
          const f = p - i0;
          o[i] = d[i0] * (1 - f) + (d[Math.min(d.length - 1, i0 + 1)]) * f;
        }
        return o;
      }),
    };
  },
};

const glissando: ModuleDef = {
  id: 'glissando',
  tab: 'pitch',
  name: 'Glissando',
  blurb: 'pitch glides across the sound',
  about: 'The pitch slides from a start shift to an end shift over the length of the sound, without changing duration. Curve bends the glide: below 1 it leaps early and settles; above 1 it waits and then rushes.',
  params: [P('from', 'Start', -36, 36, 0.5, 0, st), P('to', 'End', -36, 36, 0.5, 12, st), P('curve', 'Curve', 0.2, 5, 0.05, 1, (v) => v.toFixed(2)), GRAIN],
  summary: (v) => [`${st(num(v, 'from'))} → ${st(num(v, 'to'))}`],
  process(a, v) {
    const n = a.ch[0].length;
    const f = (i: number) => ratioOf(num(v, 'from') + (num(v, 'to') - num(v, 'from')) * Math.pow(i / Math.max(1, n - 1), num(v, 'curve')));
    return { ch: a.ch.map((d) => shiftDelayLine(d, a.sr, f, num(v, 'grain'))), sr: a.sr };
  },
};

const SCALES: Record<string, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pent: [0, 2, 4, 7, 9],
  whole: [0, 2, 4, 6, 8, 10],
  fifths: [0, 7],
};

const pitchSteps: ModuleDef = {
  id: 'pitch-steps',
  tab: 'pitch',
  name: 'Pitch steps',
  blurb: 'the pitch hops between notes',
  about: 'The pitch jumps to a new note at regular intervals, picked at random from a scale, so any sound becomes a melody-like sequence. Range is how many octaves up and down it may wander. Glide rounds the jumps into slides.',
  params: [P('step', 'Step length', 30, 3000, 1, 250, ms), SEL('scale', 'Scale', 'pent', [['chromatic', 'chromatic'], ['major', 'major'], ['minor', 'minor'], ['pent', 'pentatonic'], ['whole', 'whole tone'], ['fifths', 'fifths and unison']]), P('range', 'Range', 0, 3, 0.5, 1, (v) => `±${v} oct`), P('glide', 'Glide', 0, 100, 1, 10, pct), P('seed', 'Seed', 1, 999, 1, 7), GRAIN],
  summary: (v) => [str(v, 'scale'), ms(num(v, 'step'))],
  process(a, v) {
    const n = a.ch[0].length;
    const rand = rng(num(v, 'seed') * 37);
    const S = Math.max(16, Math.round((num(v, 'step') / 1000) * a.sr));
    const notes = SCALES[str(v, 'scale')];
    const steps = Math.ceil(n / S) + 1;
    const targets: number[] = [];
    for (let k = 0; k < steps; k++) {
      const oct = Math.round((rand() * 2 - 1) * num(v, 'range'));
      targets.push(notes[Math.floor(rand() * notes.length)] + 12 * oct);
    }
    const glideS = (num(v, 'glide') / 100) * S;
    const semiAt = (i: number) => {
      const k = Math.floor(i / S);
      const into = i - k * S;
      if (glideS < 1 || k === 0 || into >= glideS) return targets[k];
      return targets[k - 1] + (targets[k] - targets[k - 1]) * (into / glideS);
    };
    return { ch: a.ch.map((d) => shiftDelayLine(d, a.sr, (i) => ratioOf(semiAt(i)), num(v, 'grain'))), sr: a.sr };
  },
};

export const PITCH_MODULES: ModuleDef[] = [pitchShift, harmonizer, stack, octaveMove, vibrato, glissando, pitchSteps];
