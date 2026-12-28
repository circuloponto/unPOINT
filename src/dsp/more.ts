/**
 * Time-domain Phase 4 leftovers: Trim, Quirk, Gray noise, Packet, Join by pattern, Wavetable from sound,
 * Rhythm mapping, Cloud convolution, Morphophone, Echo and resonance, Fictional / granular / waveguide reverbs,
 * per-grain filters, LPC cross-synthesis, waveset interaction, New texture, grain count / reposition / extend,
 * noise extend and pitch-synchronous grains (PSOW).
 */
import { findGrains } from './granular';
import { P, SEL, rmsOf } from './spectral';
import { analysePV, synthPV } from './stft';
import { convolve, reverbChannels } from './space';
import type { Audio, Channels, ModuleDef, SoundParam, Values } from './types';
import { clamp, cubic, joinChannels, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;
const ms = (x: number) => `${Math.round(x)} ms`;
const pct = (x: number) => `${Math.round(x)}%`;
const hzF = (x: number) => `${Math.round(x)} Hz`;
const secF = (x: number) => `${x} s`;
const dbF = (x: number) => `${x} dB`;
const stF = (x: number) => `${x > 0 ? '+' : ''}${x} st`;
const OTHER = (id = 'other', label = 'Second sound'): SoundParam => ({ kind: 'sound', id, label, def: '' });
const seedP = P('seed', 'Seed', 1, 999, 1, 5);

const peakOf = (ch: Channels) => {
  let m = 0;
  for (const d of ch) for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i]));
  return m;
};
const monoOf = (ch: Channels): Float32Array => {
  if (ch.length === 1) return ch[0];
  const o = new Float32Array(ch[0].length);
  for (const d of ch) for (let i = 0; i < o.length; i++) o[i] += d[i] / ch.length;
  return o;
};
const hann = (n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n));

/** another library sound brought to this sound's sample rate and channel count */
async function fetchOther(a: Audio, v: Values, getAudio: (id: string) => Promise<Audio | null>, name: string, key = 'other'): Promise<Channels> {
  const id = str(v, key);
  const b = id ? await getAudio(id) : null;
  if (!b) throw new Error(`${name}: choose the second sound`);
  const r = b.sr / a.sr;
  return a.ch.map((_, c) => {
    const d = b.ch[Math.min(c, b.ch.length - 1)];
    if (r === 1) return d;
    const o = new Float32Array(Math.floor(d.length / r));
    for (let i = 0; i < o.length; i++) o[i] = cubic(d, i * r);
    return o;
  });
}

const fadeEdges = (d: Float32Array, n: number) => {
  const f = Math.min(n, d.length >> 1);
  for (let i = 0; i < f; i++) {
    const g = i / f;
    d[i] *= g;
    d[d.length - 1 - i] *= g;
  }
};

// ---------------------------------------------------------------- Trim

const trim: ModuleDef = {
  id: 'trim',
  tab: 'tradition',
  name: 'Trim',
  blurb: 'cut the start and end off the sound',
  about: 'Keeps only part of the sound. "Region" keeps everything between the two percentages; "Silence" finds where the sound really starts and ends (the first and last moment above the threshold) and cuts the silence around it, leaving a small margin. Like every processor, it works on the chain\'s copy: the original is untouched until you commit.',
  params: [
    SEL('mode', 'Trim by', 'region', [['region', 'region (start and end)'], ['silence', 'silence at both ends']]),
    P('start', 'Start', 0, 100, 0.01, 0, (x) => `${x.toFixed(2)}%`),
    P('end', 'End', 0, 100, 0.01, 100, (x) => `${x.toFixed(2)}%`),
    P('thr', 'Silence threshold', -80, -10, 1, -50, dbF),
    P('margin', 'Margin', 0, 500, 1, 20, ms),
    P('fade', 'Fade in and out', 0, 200, 1, 5, ms),
  ],
  summary: (v) => (str(v, 'mode') === 'region' ? [`${num(v, 'start').toFixed(1)}% → ${num(v, 'end').toFixed(1)}%`] : [`silence < ${num(v, 'thr')} dB`]),
  process(a, v) {
    const n = a.ch[0].length;
    let s = 0;
    let e = n;
    if (str(v, 'mode') === 'region') {
      s = Math.floor((num(v, 'start') / 100) * n);
      e = Math.ceil((num(v, 'end') / 100) * n);
    } else {
      const thr = peakOf(a.ch) * Math.pow(10, num(v, 'thr') / 20);
      let first = -1;
      let last = -1;
      for (let i = 0; i < n; i++) {
        if (a.ch.some((d) => Math.abs(d[i]) >= thr)) {
          if (first < 0) first = i;
          last = i;
        }
      }
      if (first < 0) throw new Error('Trim: the whole sound is below the silence threshold');
      const m = Math.round((num(v, 'margin') / 1000) * a.sr);
      s = Math.max(0, first - m);
      e = Math.min(n, last + 1 + m);
    }
    if (e - s < 2) throw new Error('Trim: nothing left between start and end');
    const f = Math.round((num(v, 'fade') / 1000) * a.sr);
    return { ch: a.ch.map((d) => { const o = d.slice(s, e); fadeEdges(o, f); return o; }), sr: a.sr };
  },
};

// ---------------------------------------------------------------- distortion extras

const quirk: ModuleDef = {
  id: 'quirk',
  tab: 'distort',
  name: 'Quirk',
  blurb: 'raise sample values to a power',
  about: 'Every sample is raised to a power (keeping its sign). Powers above 1 squash the quiet parts and leave only the peaks, making the sound thinner and more gated; powers below 1 lift the quiet parts, adding noise and density. Around 0.5 it is like a harsh compander; near 3 it is a spiky, clipped gate. The result is brought back to the original peak level.',
  params: [P('power', 'Power', 0.15, 5, 0.01, 2, (x) => x.toFixed(2)), P('mix', 'Mix', 0, 100, 1, 100, pct)],
  summary: (v) => [`power ${num(v, 'power').toFixed(2)}`, pct(num(v, 'mix'))],
  process(a, v) {
    const p = num(v, 'power');
    const m = num(v, 'mix') / 100;
    const pk = peakOf(a.ch);
    const ch = a.ch.map((d) => d.map((x) => Math.sign(x) * Math.pow(Math.abs(x) / (pk || 1), p) * pk));
    const pk2 = peakOf(ch) || 1;
    return { ch: ch.map((c, k) => c.map((y, i) => a.ch[k][i] * (1 - m) + (y * pk) / pk2 * m)), sr: a.sr };
  },
};

const grayNoise: ModuleDef = {
  id: 'gray-noise',
  tab: 'distort',
  name: 'Gray noise injection',
  blurb: 'random bit flips in the samples',
  about: 'The sound is treated as 16-bit numbers and random bits in random samples are flipped, a digital corruption like a bad memory cell. Flipping low bits adds a fine gritty hiss; high bits add loud clicks and pops. "Per second" is how many samples are damaged; the bit range sets how violent each flip can be.',
  params: [P('rate', 'Flips per second', 1, 20000, 1, 300, (x) => `${x}/s`), P('low', 'Lowest bit', 0, 15, 1, 2), P('high', 'Highest bit', 0, 15, 1, 11), seedP],
  summary: (v) => [`${num(v, 'rate')}/s`, `bits ${num(v, 'low')}–${num(v, 'high')}`],
  process(a, v) {
    const rand = rng(num(v, 'seed') * 811);
    const ch = a.ch.map((d) => d.slice());
    const n = ch[0].length;
    const flips = Math.round(num(v, 'rate') * (n / a.sr));
    const lo = Math.min(num(v, 'low'), num(v, 'high'));
    const hi = Math.max(num(v, 'low'), num(v, 'high'));
    for (let f = 0; f < flips; f++) {
      const d = ch[Math.floor(rand() * ch.length)];
      const i = Math.floor(rand() * n);
      const bit = lo + Math.floor(rand() * (hi - lo + 1));
      const q = Math.round(clamp(d[i], -1, 1) * 32767);
      d[i] = (((q ^ (1 << bit)) << 16) >> 16) / 32768;
    }
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- packets, joins, wavetables, rhythm

const packet: ModuleDef = {
  id: 'packet',
  tab: 'time',
  name: 'Packet',
  blurb: 'isolate a short packet, or repeat it',
  about: 'Cuts a very short piece (a packet) out of the sound, with soft edges. "Isolate" gives just that piece. "Repeat" iterates it, each repeat optionally quieter and transposed, which turns a fragment into a pulse, a buzz or a pitched tone depending on the packet length: under about 20 ms the repeats fuse into pitch.',
  params: [
    SEL('mode', 'Operation', 'repeat', [['isolate', 'isolate the packet'], ['repeat', 'repeat it']]),
    P('pos', 'Position', 0, 100, 0.1, 20, pct), P('len', 'Packet length', 1, 2000, 0.5, 40, ms), P('count', 'Repeats', 1, 400, 1, 30), P('gap', 'Gap between repeats', 0, 500, 0.5, 0, ms), P('decay', 'Each repeat quieter by', 0, 12, 0.1, 0, dbF), P('pitch', 'Each repeat transposed by', -2, 2, 0.01, 0, stF),
  ],
  summary: (v) => [str(v, 'mode') === 'repeat' ? `${num(v, 'count')} × ${num(v, 'len')} ms` : `${num(v, 'len')} ms`],
  process(a, v) {
    const L = Math.max(8, Math.round((num(v, 'len') / 1000) * a.sr));
    const n = a.ch[0].length;
    const s = Math.min(Math.max(0, n - L), Math.round((num(v, 'pos') / 100) * (n - 1)));
    const win = hann(Math.min(L, n - s));
    const pk = a.ch.map((d) => Float32Array.from(win, (w, i) => d[s + i] * w));
    if (str(v, 'mode') === 'isolate') return { ch: pk, sr: a.sr };
    const gap = Math.round((num(v, 'gap') / 1000) * a.sr);
    const out: Channels[] = [];
    const total = Math.min(num(v, 'count'), 400);
    for (let r = 0; r < total; r++) {
      const ratio = Math.pow(2, (num(v, 'pitch') * r) / 12);
      const g = Math.pow(10, (-num(v, 'decay') * r) / 20);
      const len = Math.max(8, Math.round(pk[0].length / ratio));
      const piece = pk.map((d) => Float32Array.from({ length: len }, (_, i) => cubic(d, i * ratio) * g));
      out.push(piece);
      if (gap > 0) out.push(pk.map(() => new Float32Array(gap)));
    }
    return { ch: joinChannels(out, 0), sr: a.sr };
  },
};

const PATTERNS: [string, string][] = [['AB', 'A B A B'], ['AAB', 'A A B'], ['ABB', 'A B B'], ['AABB', 'A A B B'], ['ABBA', 'A B B A'], ['AAAB', 'A A A B'], ['ABAC', 'A B A B (rests)']];
const joinPattern: ModuleDef = {
  id: 'join-pattern',
  tab: 'time',
  name: 'Join by pattern',
  blurb: 'interleave two sounds in a pattern, or by loudness',
  about: 'Cuts this sound and a second one into equal chunks and joins them in a repeating pattern (A is this sound, B the second), or, in "loudest" mode, picks whichever of the two is louder in each chunk. Short chunks make a stuttering hybrid; long ones alternate whole phrases.',
  params: [OTHER(), SEL('mode', 'Join', 'pattern', [['pattern', 'in a pattern'], ['loudest', 'by loudness (louder chunk wins)']]), SEL('pattern', 'Pattern', 'ABB', PATTERNS), P('chunk', 'Chunk length', 20, 4000, 5, 400, ms), P('xf', 'Crossfade', 0, 200, 1, 15, ms)],
  summary: (v) => [str(v, 'mode') === 'pattern' ? str(v, 'pattern') : 'loudest chunk', ms(num(v, 'chunk'))],
  async process(a, v, env) {
    const B = await fetchOther(a, v, env.getAudio, 'Join by pattern');
    const L = Math.max(64, Math.round((num(v, 'chunk') / 1000) * a.sr));
    const cut = (ch: Channels) => {
      const out: Channels[] = [];
      for (let s = 0; s + 8 < ch[0].length; s += L) out.push(ch.map((d) => d.slice(s, Math.min(d.length, s + L))));
      return out;
    };
    const ca = cut(a.ch);
    const cb = cut(B);
    const total = Math.max(ca.length, cb.length);
    const pieces: Channels[] = [];
    const pat = str(v, 'pattern');
    for (let i = 0; i < total; i++) {
      const A = ca[i % ca.length];
      const Bc = cb[i % cb.length];
      if (str(v, 'mode') === 'loudest') pieces.push(rmsOf(monoOf(A)) >= rmsOf(monoOf(Bc)) ? A : Bc);
      else pieces.push(pat[i % pat.length] === 'B' ? Bc : pat[i % pat.length] === 'C' ? A.map((d) => new Float32Array(d.length)) : A);
    }
    return { ch: joinChannels(pieces, Math.round((num(v, 'xf') / 1000) * a.sr)), sr: a.sr };
  },
};

const wavetableFrom: ModuleDef = {
  id: 'wavetable-from',
  tab: 'generate',
  name: 'Wavetable from sound',
  blurb: 'play a slice of the sound as an oscillator',
  about: 'Turns a short slice of the sound into one cycle of a wavetable and plays it at a pitch you choose, so the sound\'s own colour becomes a tone. "Scan to" moves the slice from the start position to another position while it plays, morphing the tone through the recording. Slices of a voice give vowel-like tones; slices of noise give buzzing, grainy ones.',
  params: [P('pos', 'Slice position', 0, 100, 0.1, 30, pct), P('scan', 'Scan to', 0, 100, 0.1, 30, pct), P('slice', 'Slice length', 1, 200, 0.5, 20, ms), P('freq', 'Pitch', 20, 2000, 0.5, 110, hzF), P('seconds', 'Length', 0.2, 30, 0.1, 4, secF)],
  summary: (v) => [hzF(num(v, 'freq')), secF(num(v, 'seconds'))],
  process(a, v) {
    const x = monoOf(a.ch);
    const n = x.length;
    const S = 48;
    const TS = 1024;
    const L = Math.max(16, Math.round((num(v, 'slice') / 1000) * a.sr));
    const tables: Float32Array[] = [];
    for (let i = 0; i < S; i++) {
      const p = num(v, 'pos') + ((num(v, 'scan') - num(v, 'pos')) * i) / Math.max(1, S - 1);
      const s = Math.min(Math.max(0, n - L), Math.round((p / 100) * (n - 1)));
      const t = Float32Array.from({ length: TS }, (_, j) => cubic(x, s + (j / TS) * L));
      const mean = t.reduce((m, y) => m + y, 0) / TS;
      let pk = 1e-9;
      for (let j = 0; j < TS; j++) { t[j] -= mean; pk = Math.max(pk, Math.abs(t[j])); }
      tables.push(t.map((y) => y / pk));
    }
    const len = Math.round(num(v, 'seconds') * a.sr);
    const o = new Float32Array(len);
    let ph = 0;
    const inc = num(v, 'freq') / a.sr;
    for (let i = 0; i < len; i++) {
      const tp = (i / Math.max(1, len - 1)) * (S - 1);
      const t0 = Math.floor(tp);
      const f = tp - t0;
      const idx = ph * TS;
      const j = Math.floor(idx);
      const fr = idx - j;
      const rd = (t: Float32Array) => t[j % TS] * (1 - fr) + t[(j + 1) % TS] * fr;
      o[i] = rd(tables[t0]) * (1 - f) + rd(tables[Math.min(S - 1, t0 + 1)]) * f;
      ph = (ph + inc) % 1;
    }
    fadeEdges(o, Math.round(0.01 * a.sr));
    for (let i = 0; i < len; i++) o[i] *= 0.7;
    return { ch: a.ch.map(() => o.slice()), sr: a.sr };
  },
};

const rhythmMap: ModuleDef = {
  id: 'rhythm-map',
  tab: 'time',
  name: 'Rhythm mapping',
  blurb: 'place the sound on every pulse of a pattern',
  about: 'Plays a copy of the sound on each hit of an evenly distributed rhythm: "Hits" spread as evenly as possible across "Steps" (the Euclidean rhythms found in music from all over the world). Equivalent to convolving the sound with a click pattern. Accents fade each hit, jitter loosens the timing, and swing pushes every second step late.',
  params: [P('steps', 'Steps in the pattern', 2, 64, 1, 16), P('hits', 'Hits', 1, 64, 1, 5), P('rate', 'Steps per second', 0.5, 40, 0.1, 6, (x) => `${x}/s`), P('bars', 'Repeats of the pattern', 1, 32, 1, 4), P('accent', 'Accent (quieter off-beats)', 0, 100, 1, 40, pct), P('jitter', 'Timing jitter', 0, 60, 1, 0, ms), P('swing', 'Swing', 0, 60, 1, 0, pct), P('pitch', 'Random transposition', 0, 12, 0.1, 0, stF), seedP],
  summary: (v) => [`${Math.min(num(v, 'hits'), num(v, 'steps'))} in ${num(v, 'steps')}`, `${num(v, 'rate')}/s`],
  process(a, v) {
    const rand = rng(num(v, 'seed') * 421);
    const steps = num(v, 'steps');
    const hits = Math.min(steps, num(v, 'hits'));
    const stepLen = a.sr / num(v, 'rate');
    const n = a.ch[0].length;
    const total = Math.ceil(stepLen * steps * num(v, 'bars') + n + a.sr * 0.1);
    const out: Channels = a.ch.map(() => new Float32Array(total));
    for (let b = 0; b < num(v, 'bars'); b++) {
      for (let i = 0; i < hits; i++) {
        const step = Math.floor((i * steps) / hits);
        const swing = step % 2 === 1 ? (num(v, 'swing') / 100) * stepLen * 0.5 : 0;
        const at = Math.max(0, Math.round((b * steps + step) * stepLen + swing + (rand() * 2 - 1) * (num(v, 'jitter') / 1000) * a.sr));
        const g = i === 0 ? 1 : 1 - (num(v, 'accent') / 100) * 0.7 * (i % 2);
        const ratio = Math.pow(2, ((rand() * 2 - 1) * num(v, 'pitch')) / 12);
        const len = Math.floor(n / ratio);
        for (let c = 0; c < out.length; c++) for (let k = 0; k < len && at + k < total; k++) out[c][at + k] += cubic(a.ch[c], k * ratio) * g;
      }
    }
    const pk = peakOf(out);
    const g = pk > 0.98 ? 0.95 / pk : 1;
    return { ch: out.map((d) => (g === 1 ? d : d.map((y) => y * g))), sr: a.sr };
  },
};

const cloudConv: ModuleDef = {
  id: 'cloud-conv',
  tab: 'space',
  name: 'Cloud convolution',
  blurb: 'a cloud of tiny tones as the impulse response',
  about: 'Convolves the sound with a cloud of short sine grains that thins out over its length. The sound is smeared into the cloud\'s frequencies: a narrow pitch range tunes it, a wide one makes it shimmer, and density sets whether it is a spray of separate glints or a continuous wash. Different seeds give different clouds.',
  params: [P('len', 'Cloud length', 0.1, 8, 0.05, 1.5, secF), P('density', 'Grains per second', 20, 6000, 10, 800, (x) => `${x}/s`), P('grain', 'Grain length', 2, 80, 0.5, 14, ms), P('low', 'Lowest pitch', 60, 4000, 5, 200, hzF), P('high', 'Highest pitch', 200, 16000, 10, 4000, hzF), P('decay', 'Decay', 0.5, 8, 0.1, 3, (x) => x.toFixed(1)), seedP, P('mix', 'Mix', 0, 100, 1, 70, pct)],
  summary: (v) => [secF(num(v, 'len')), `${num(v, 'density')}/s`],
  process(a, v) {
    const ch = a.ch.map((d, c) => {
      const rand = rng(num(v, 'seed') * 233 + c * 41);
      const L = Math.round(num(v, 'len') * a.sr);
      const ir = new Float32Array(L);
      const G = Math.max(8, Math.round((num(v, 'grain') / 1000) * a.sr));
      const w = hann(G);
      const N = Math.round(num(v, 'density') * num(v, 'len'));
      const lo = Math.log(num(v, 'low'));
      const hi = Math.log(Math.max(num(v, 'high'), num(v, 'low') + 1));
      for (let i = 0; i < N; i++) {
        const at = Math.floor(rand() * L);
        const f = Math.exp(lo + rand() * (hi - lo));
        const g = Math.exp((-num(v, 'decay') * at) / L) * (rand() * 2 - 1);
        const ph = rand() * 6.283;
        for (let k = 0; k < G && at + k < L; k++) ir[at + k] += g * w[k] * Math.sin(ph + (2 * Math.PI * f * k) / a.sr);
      }
      let e = 0;
      for (let i = 0; i < L; i++) e += ir[i] * ir[i];
      const gn = e > 0 ? 1 / Math.sqrt(e) : 1;
      for (let i = 0; i < L; i++) ir[i] *= gn;
      const wet = convolve(d, ir);
      const r = rmsOf(wet.subarray(0, d.length));
      const norm = r > 1e-9 ? Math.min(10, rmsOf(d) / r) : 1;
      const m = num(v, 'mix') / 100;
      const o = new Float32Array(wet.length);
      for (let i = 0; i < o.length; i++) o[i] = (i < d.length ? d[i] * (1 - m) : 0) + wet[i] * norm * m;
      return o;
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- tape loop, echo, reverbs

const morphophone: ModuleDef = {
  id: 'morphophone',
  tab: 'tradition',
  name: 'Morphophone loops',
  blurb: 'a tape loop with several playback heads',
  about: 'Records onto a short loop of tape that keeps going round, read by several heads spaced around it. Each head hears the sound at a different delay, so a single sound turns into a rhythmic flock of echoes, and because the loop re-records what it plays (feedback) the echoes build up into dense accumulations. Each trip round the loop darkens and saturates the sound like old tape.',
  params: [P('loop', 'Loop length', 40, 4000, 5, 700, ms), P('heads', 'Playback heads', 2, 8, 1, 4), SEL('spacing', 'Head spacing', 'golden', [['even', 'evenly around the loop'], ['golden', 'irregular (golden ratio)']]), P('fb', 'Feedback', 0, 97, 1, 65, pct), P('lp', 'Tape brightness', 800, 16000, 50, 5500, hzF), P('sat', 'Tape saturation', 0, 100, 1, 25, pct), P('tail', 'Tail', 0, 20, 0.1, 6, secF), P('mix', 'Mix', 0, 100, 1, 60, pct)],
  summary: (v) => [`${num(v, 'heads')} heads`, `${ms(num(v, 'loop'))} loop`],
  process(a, v) {
    const L = Math.max(64, Math.round((num(v, 'loop') / 1000) * a.sr));
    const H = num(v, 'heads');
    const taps = Array.from({ length: H }, (_, i) => (str(v, 'spacing') === 'even' ? (i + 1) / (H + 1) : ((i + 1) * 0.6180339) % 1) * L);
    const fb = num(v, 'fb') / 100;
    const k = 1 - Math.exp((-2 * Math.PI * num(v, 'lp')) / a.sr);
    const drive = 1 + (num(v, 'sat') / 100) * 4;
    const n = a.ch[0].length;
    const total = n + Math.round(num(v, 'tail') * a.sr);
    const m = num(v, 'mix') / 100;
    const ch = a.ch.map((d) => {
      const buf = new Float32Array(L + 2);
      const o = new Float32Array(total);
      let lp = 0;
      let w = 0;
      for (let i = 0; i < total; i++) {
        const read = (dl: number) => {
          const p = (w - dl + (L + 2) * 4) % (L + 2);
          const i0 = Math.floor(p);
          const f = p - i0;
          return buf[i0 % (L + 2)] * (1 - f) + buf[(i0 + 1) % (L + 2)] * f;
        };
        let wet = 0;
        taps.forEach((t, h) => { wet += read(t) / (1 + h * 0.35); });
        const back = read(L - 1);
        lp += k * (Math.tanh(drive * back) / drive - lp);
        buf[w] = (i < n ? d[i] : 0) + fb * lp;
        o[i] = (i < n ? d[i] * (1 - m) : 0) + wet * m * (1 / Math.sqrt(H));
        w = (w + 1) % (L + 2);
      }
      return o;
    });
    return { ch, sr: a.sr };
  },
};

const echoResonance: ModuleDef = {
  id: 'echo-resonance',
  tab: 'space',
  name: 'Echo and resonance',
  blurb: 'one delay that is an echo when slow and a pitch when fast',
  about: 'A single feedback delay. With a long delay (over about 40 ms) you hear separate echoes; shorten it and the echoes run together into a ringing resonance whose pitch is 1000 divided by the delay in milliseconds (5 ms rings at 200 Hz). Negative feedback gives a hollow, odd-harmonic ring. Damping makes each repeat darker, like a real space.',
  params: [P('delay', 'Delay', 0.5, 2000, 0.1, 280, (x) => (x < 40 ? `${x} ms ≈ ${Math.round(1000 / x)} Hz` : `${x} ms`)), P('fb', 'Feedback', -97, 97, 1, 60, pct), P('damp', 'Damping', 500, 18000, 50, 7000, hzF), P('mix', 'Mix', 0, 100, 1, 50, pct), P('tail', 'Max tail', 0.5, 20, 0.5, 8, secF)],
  summary: (v) => [`${num(v, 'delay')} ms`, `fb ${num(v, 'fb')}%`],
  process(a, v) {
    const D = (num(v, 'delay') / 1000) * a.sr;
    const fb = num(v, 'fb') / 100;
    const decaySec = Math.abs(fb) > 0.01 ? (Math.log(0.001) / Math.log(Math.abs(fb))) * (num(v, 'delay') / 1000) : 0;
    const tail = Math.min(num(v, 'tail'), decaySec);
    const k = 1 - Math.exp((-2 * Math.PI * num(v, 'damp')) / a.sr);
    const n = a.ch[0].length;
    const total = n + Math.round(tail * a.sr) + Math.ceil(D);
    const size = Math.ceil(D) + 4;
    const m = num(v, 'mix') / 100;
    const ch = a.ch.map((d) => {
      const buf = new Float32Array(size);
      const o = new Float32Array(total);
      let w = 0;
      let lp = 0;
      for (let i = 0; i < total; i++) {
        const p = (w - D + size * 2) % size;
        const i0 = Math.floor(p);
        const f = p - i0;
        const y = buf[i0 % size] * (1 - f) + buf[(i0 + 1) % size] * f;
        lp += k * (y - lp);
        buf[w] = (i < n ? d[i] : 0) + fb * lp;
        o[i] = (i < n ? d[i] * (1 - m) : 0) + y * m;
        w = (w + 1) % size;
      }
      return o;
    });
    return { ch, sr: a.sr };
  },
};

const fictionalReverb: ModuleDef = {
  id: 'fictional-reverb',
  tab: 'space',
  name: 'Fictional reverb',
  blurb: 'unphysical tails: gated, swept, choppy, ducked',
  about: 'A reverb whose tail does things no real room could. "Gated" cuts the tail off abruptly after a set time; "swept" closes a filter over the tail so it darkens (or brightens) as it dies; "choppy" chops the tail into rhythmic bursts; "ducked" keeps the tail away while the dry sound plays and lets it bloom the moment the sound stops.',
  params: [SEL('mode', 'Tail', 'gated', [['gated', 'gated (cut off)'], ['swept', 'swept (filter closes)'], ['sweptup', 'swept (filter opens)'], ['choppy', 'choppy (rhythmic gate)'], ['ducked', 'ducked by the dry sound']]), P('size', 'Room size', 0.3, 3, 0.05, 1.3, (x) => `×${x.toFixed(2)}`), P('rt', 'Decay', 0.3, 12, 0.1, 4, secF), P('gate', 'Gate time after the sound', 20, 3000, 10, 400, ms), P('rate', 'Chop rate', 0.5, 24, 0.1, 6, hzF), P('mix', 'Mix', 0, 100, 1, 50, pct)],
  summary: (v) => [str(v, 'mode'), secF(num(v, 'rt'))],
  process(a, v) {
    const wetA = reverbChannels(a, true, (side) => ({ size: num(v, 'size'), rt60: num(v, 'rt'), damp: 0.3, side, preMs: 10, tailSec: Math.min(12, num(v, 'rt')) }), 1, 0);
    const n = a.ch[0].length;
    const total = wetA.ch[0].length;
    const m = num(v, 'mix') / 100;
    const dry = monoOf(a.ch);
    // envelope of the dry sound, for ducking
    let e = 0;
    const att = 1 - Math.exp(-1 / (0.005 * a.sr));
    const rel = 1 - Math.exp(-1 / (0.12 * a.sr));
    let dpk = 1e-9;
    for (let i = 0; i < n; i++) dpk = Math.max(dpk, Math.abs(dry[i]));
    const ch = wetA.ch.map((w, c) => {
      const src = a.ch[Math.min(c, a.ch.length - 1)];
      const o = new Float32Array(total);
      let l1 = 0;
      let l2 = 0;
      e = 0;
      for (let i = 0; i < total; i++) {
        let x = w[i];
        const mode = str(v, 'mode');
        if (mode === 'gated') {
          const cut = n + (num(v, 'gate') / 1000) * a.sr;
          x *= i < cut ? 1 : Math.max(0, 1 - (i - cut) / (0.02 * a.sr));
        } else if (mode === 'swept' || mode === 'sweptup') {
          const u = i / total;
          const fc = mode === 'swept' ? 12000 * Math.pow(250 / 12000, u) : 250 * Math.pow(12000 / 250, u);
          const kk = 1 - Math.exp((-2 * Math.PI * fc) / a.sr);
          l1 += kk * (x - l1);
          l2 += kk * (l1 - l2);
          x = l2;
        } else if (mode === 'choppy') {
          const ph = ((i / a.sr) * num(v, 'rate')) % 1;
          x *= ph < 0.5 ? Math.min(1, ph * 40) * Math.min(1, (0.5 - ph) * 40) : 0;
        } else {
          const ab = i < n ? Math.abs(dry[i]) : 0;
          e += (ab > e ? att : rel) * (ab - e);
          x *= 1 - 0.95 * clamp((e / dpk) * 3, 0, 1);
        }
        o[i] = (i < n ? src[i] * (1 - m) : 0) + x * m;
      }
      return o;
    });
    return { ch, sr: a.sr };
  },
};

const granularReverb: ModuleDef = {
  id: 'granular-reverb',
  tab: 'space',
  name: 'Granular reverb',
  blurb: 'a tail built from grains of the sound itself',
  about: 'Instead of a delay network, the tail is made of hundreds of tiny grains of the sound itself, scattered after it with a falling density, each with its own random pitch. It sounds like the sound dissolving into dust that lingers and drifts rather than a room. Grain size makes it smooth or grainy; pitch spread makes it shimmer.',
  params: [P('len', 'Tail length', 0.3, 12, 0.1, 3, secF), P('density', 'Grains per second', 20, 1500, 10, 300, (x) => `${x}/s`), P('grain', 'Grain length', 15, 500, 5, 90, ms), P('spread', 'Random pitch', 0, 12, 0.1, 2, stF), P('decay', 'Decay', 0.5, 8, 0.1, 3, (x) => x.toFixed(1)), seedP, P('mix', 'Mix', 0, 100, 1, 50, pct)],
  summary: (v) => [secF(num(v, 'len')), `${num(v, 'density')}/s`],
  process(a, v) {
    const n = a.ch[0].length;
    const tailN = Math.round(num(v, 'len') * a.sr);
    const total = n + tailN;
    const G = Math.max(32, Math.round((num(v, 'grain') / 1000) * a.sr));
    const w = hann(G);
    const N = Math.round(num(v, 'density') * num(v, 'len'));
    const m = num(v, 'mix') / 100;
    const ch = a.ch.map((d, c) => {
      const rand = rng(num(v, 'seed') * 131 + c * 17);
      const wet = new Float32Array(total);
      for (let i = 0; i < N; i++) {
        const delay = Math.round(-Math.log(1 - rand() * 0.98) * (tailN / num(v, 'decay')));
        if (delay >= tailN) continue;
        const ratio = Math.pow(2, ((rand() * 2 - 1) * num(v, 'spread')) / 12);
        const src = Math.floor(rand() * Math.max(1, n - G * ratio));
        const g = Math.exp((-num(v, 'decay') * delay) / tailN) * (0.4 + rand() * 0.6);
        for (let k = 0; k < G; k++) {
          const p = src + k * ratio;
          if (p >= n - 1) break;
          const at = src + delay + k;
          if (at < total) wet[at] += cubic(d, p) * w[k] * g;
        }
      }
      const r = rmsOf(wet.subarray(0, Math.min(total, n)));
      const norm = r > 1e-9 ? Math.min(12, (rmsOf(d) / r) * 0.8) : 1;
      return Float32Array.from({ length: total }, (_, i) => (i < n ? d[i] * (1 - m) : 0) + wet[i] * norm * m);
    });
    return { ch, sr: a.sr };
  },
};

const waveguideReverb: ModuleDef = {
  id: 'waveguide-reverb',
  tab: 'space',
  name: 'Waveguide reverb',
  blurb: 'a resonant space made of tuned strings',
  about: 'Four tuned loops (like strings or pipes) coupled to each other: the sound rings in the space exactly as it would in a resonant body of that pitch, so the reverb has a note. Pitch sets the fundamental; inharmonicity detunes the other loops for bell and metal-plate colours; decay is how long it rings.',
  params: [P('pitch', 'Resonant pitch', 40, 1200, 0.5, 110, hzF), P('inharm', 'Inharmonicity', 0, 100, 1, 15, pct), P('rt', 'Decay', 0.3, 15, 0.1, 4, secF), P('damp', 'Damping', 1000, 18000, 100, 8000, hzF), P('mix', 'Mix', 0, 100, 1, 45, pct)],
  summary: (v) => [hzF(num(v, 'pitch')), secF(num(v, 'rt'))],
  process(a, v) {
    const ratios = [1, 1.5 + (num(v, 'inharm') / 100) * 0.07, 2 + (num(v, 'inharm') / 100) * 0.13, 3 + (num(v, 'inharm') / 100) * 0.21];
    const n = a.ch[0].length;
    const total = n + Math.round(Math.min(15, num(v, 'rt')) * a.sr);
    const k = 1 - Math.exp((-2 * Math.PI * num(v, 'damp')) / a.sr);
    const m = num(v, 'mix') / 100;
    const ch = a.ch.map((d, c) => {
      const lens = ratios.map((r, i) => Math.max(4, Math.round(a.sr / (num(v, 'pitch') * r) + c * (i + 1) * 0.37)));
      const g = lens.map((L) => Math.pow(10, (-3 * L) / (num(v, 'rt') * a.sr)));
      const bufs = lens.map((L) => new Float32Array(L));
      const pos = [0, 0, 0, 0];
      const lp = [0, 0, 0, 0];
      const wet = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        const x = i < n ? d[i] * 0.25 : 0;
        const y = bufs.map((b, j) => b[pos[j]]);
        const s = y[0] + y[1] + y[2] + y[3];
        for (let j = 0; j < 4; j++) {
          // Householder scattering: each line gets half the sum minus itself
          const mixed = s * 0.5 - y[j];
          lp[j] += k * (mixed - lp[j]);
          bufs[j][pos[j]] = x + g[j] * lp[j];
          pos[j] = (pos[j] + 1) % lens[j];
        }
        wet[i] = s;
      }
      const r = rmsOf(wet.subarray(0, Math.min(total, n)));
      const norm = r > 1e-9 ? Math.min(12, (rmsOf(d) / r) * 0.8) : 1;
      return Float32Array.from({ length: total }, (_, i) => (i < n ? d[i] * (1 - m) : 0) + wet[i] * norm * m);
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- grains

const grainFilter: ModuleDef = {
  id: 'grain-filter',
  tab: 'granular',
  name: 'Grain filter (Constant-Q)',
  blurb: 'a different band-pass or band-reject bank on every grain',
  about: 'Chops the sound into short overlapping grains and gives each its own random filter: a band-pass (keeps narrow bands) or a band-reject (removes them), centred at a random frequency inside the range you set. It is a constant-Q bank: every band has the same musical width, so the bands are equally sharp in the bass and the treble and are spaced in semitones. With several bands per grain the grain keeps a chord of frequencies (or loses one). The result is a sparkling, shifting colour that never settles.',
  params: [P('grain', 'Grain length', 5, 400, 1, 60, ms), SEL('kind', 'Filter', 'mixed', [['bp', 'band-pass'], ['br', 'band-reject'], ['mixed', 'a random mix of both']]), P('q', 'Q (narrowness)', 0.7, 40, 0.1, 8), P('bands', 'Bands per grain', 1, 8, 1, 1), P('spacing', 'Band spacing', 1, 24, 0.5, 7, (x) => `${x} st`), P('low', 'Lowest centre', 60, 4000, 5, 200, hzF), P('high', 'Highest centre', 200, 16000, 10, 6000, hzF), seedP],
  summary: (v) => [str(v, 'kind'), `Q ${num(v, 'q')} × ${num(v, 'bands')}`],
  process(a, v) {
    const rand = rng(num(v, 'seed') * 313);
    const G = Math.max(64, Math.round((num(v, 'grain') / 1000) * a.sr));
    const hop = G >> 1;
    const w = hann(G);
    const n = a.ch[0].length;
    const out: Channels = a.ch.map(() => new Float32Array(n + G));
    const lo = Math.log(num(v, 'low'));
    const hi = Math.log(Math.max(num(v, 'high'), num(v, 'low') + 1));
    const B = num(v, 'bands');
    for (let s = -hop; s < n; s += hop) {
      const fc0 = Math.exp(lo + rand() * (hi - lo));
      const notch = str(v, 'kind') === 'br' || (str(v, 'kind') === 'mixed' && rand() < 0.5);
      const coefs = Array.from({ length: B }, (_, bi) => {
        const fc = Math.min(fc0 * Math.pow(2, (bi * num(v, 'spacing')) / 12), a.sr * 0.45);
        const w0 = (2 * Math.PI * fc) / a.sr;
        const al = Math.sin(w0) / (2 * num(v, 'q'));
        const cs = Math.cos(w0);
        const a0 = 1 + al;
        return notch
          ? { b0: 1 / a0, b1: (-2 * cs) / a0, b2: 1 / a0, a1: (-2 * cs) / a0, a2: (1 - al) / a0 }
          : { b0: al / a0, b1: 0, b2: -al / a0, a1: (-2 * cs) / a0, a2: (1 - al) / a0 };
      });
      for (let c = 0; c < a.ch.length; c++) {
        const grain = new Float32Array(G);
        for (let i = 0; i < G; i++) { const j = s + i; grain[i] = j >= 0 && j < n ? a.ch[c][j] : 0; }
        let acc = new Float32Array(G);
        let cur = grain;
        for (const k of coefs) {
          let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
          const y = new Float32Array(G);
          for (let i = 0; i < G; i++) {
            const x = cur[i];
            const o = k.b0 * x + k.b1 * x1 + k.b2 * x2 - k.a1 * y1 - k.a2 * y2;
            x2 = x1; x1 = x; y2 = y1; y1 = o;
            y[i] = o;
          }
          if (notch) cur = y; // reject filters are cascaded
          else for (let i = 0; i < G; i++) acc[i] += y[i]; // band-pass filters run in parallel
        }
        if (notch) acc = cur;
        const gain = notch ? 1 : 2.2;
        for (let i = 0; i < G; i++) { const j = s + i; if (j >= 0 && j < n + G) out[c][j] += acc[i] * w[i] * gain; }
      }
    }
    return { ch: out.map((d) => d.slice(0, n)), sr: a.sr };
  },
};

const grainSplit = (a: Audio, v: Values) => {
  const m = monoOf(a.ch);
  const ons = findGrains(m, a.sr, num(v, 'sens'), num(v, 'gap'));
  if (ons.length < 2) throw new Error('no separate grains found: try a lower sensitivity');
  return ons;
};
const GRAIN_COMMON = [P('sens', 'Sensitivity (grain threshold)', 2, 80, 1, 18, pct), P('gap', 'Min spacing', 3, 500, 1, 30, ms)];

const grainCount: ModuleDef = {
  id: 'grain-count',
  tab: 'granular',
  name: 'Grain count',
  blurb: 'keep only a chosen number of grains',
  about: 'Finds the separate grains of a rattle or trill and keeps only a set number, silencing the rest and leaving the others where they were. Keep the first N to shorten a roll, the last N to hear how it ends, the loudest N for its strongest hits, or a spread N for an evenly thinned version.',
  params: [...GRAIN_COMMON, P('count', 'Grains to keep', 1, 200, 1, 8), SEL('which', 'Which grains', 'first', [['first', 'the first ones'], ['last', 'the last ones'], ['loudest', 'the loudest ones'], ['spread', 'evenly spread']])],
  summary: (v) => [`keep ${num(v, 'count')}`, str(v, 'which')],
  process(a, v) {
    const ons = grainSplit(a, v);
    const n = a.ch[0].length;
    const bounds = [...ons, n];
    const m = monoOf(a.ch);
    const loud = ons.map((_, i) => { let p = 0; for (let j = bounds[i]; j < bounds[i + 1]; j++) p = Math.max(p, Math.abs(m[j])); return p; });
    const total = ons.length;
    const K = Math.min(num(v, 'count'), total);
    let keep: number[];
    const which = str(v, 'which');
    if (which === 'first') keep = Array.from({ length: K }, (_, i) => i);
    else if (which === 'last') keep = Array.from({ length: K }, (_, i) => total - 1 - i);
    else if (which === 'loudest') keep = loud.map((p, i) => [p, i] as const).sort((x, y) => y[0] - x[0]).slice(0, K).map((x) => x[1]);
    else keep = Array.from({ length: K }, (_, i) => Math.floor(((i + 0.5) * total) / K));
    const keepSet = new Set(keep);
    const f = Math.round(0.002 * a.sr);
    const ch = a.ch.map((d) => {
      const o = new Float32Array(n);
      ons.forEach((s, i) => {
        if (!keepSet.has(i)) return;
        const e = bounds[i + 1];
        for (let j = s; j < e; j++) o[j] = d[j] * Math.min(1, (j - s) / f, (e - j) / f);
      });
      return o;
    });
    return { ch, sr: a.sr };
  },
};

const grainReposition: ModuleDef = {
  id: 'grain-reposition',
  tab: 'granular',
  name: 'Grain reposition and align',
  blurb: 'move grain onsets, or sync them to another sound',
  about: 'Finds the grains of a rattle or trill and moves them in time. "Shift" slides them all; "Jitter" loosens each one by a random amount (a machine-gun becoming human); "Align" snaps each grain to the onsets of a second sound, so this sound\'s grains play the second sound\'s rhythm. Strength fades between the original and the new positions.',
  params: [...GRAIN_COMMON, SEL('mode', 'Operation', 'jitter', [['shift', 'shift all'], ['jitter', 'jitter each'], ['align', 'align to another sound']]), OTHER(), P('amount', 'Shift / jitter', 0, 500, 1, 40, ms), P('strength', 'Strength', 0, 100, 1, 100, pct), seedP],
  summary: (v) => [str(v, 'mode')],
  async process(a, v, env) {
    const ons = grainSplit(a, v);
    const n = a.ch[0].length;
    const bounds = [...ons, n];
    const rand = rng(num(v, 'seed') * 67);
    let targets: number[];
    const mode = str(v, 'mode');
    if (mode === 'align') {
      const B = await fetchOther(a, v, env.getAudio, 'Grain reposition');
      const bo = findGrains(monoOf(B), a.sr, num(v, 'sens'), num(v, 'gap'));
      if (!bo.length) throw new Error('Grain reposition: no grains found in the second sound');
      targets = ons.map((_, i) => bo[i % bo.length] + Math.floor(i / bo.length) * B[0].length);
    } else if (mode === 'shift') {
      targets = ons.map((s) => s + Math.round((num(v, 'amount') / 1000) * a.sr));
    } else {
      targets = ons.map((s) => s + Math.round(((rand() * 2 - 1) * num(v, 'amount') * a.sr) / 1000));
    }
    const st = num(v, 'strength') / 100;
    const place = ons.map((s, i) => Math.max(0, Math.round(s + (targets[i] - s) * st)));
    const total = Math.max(n, ...place.map((p, i) => p + bounds[i + 1] - ons[i])) + 1;
    const f = Math.round(0.002 * a.sr);
    const ch = a.ch.map((d) => {
      const o = new Float32Array(total);
      ons.forEach((s, i) => {
        const e = bounds[i + 1];
        for (let j = s; j < e; j++) o[place[i] + j - s] += d[j] * Math.min(1, (j - s) / f, (e - j) / f);
      });
      return o;
    });
    return { ch, sr: a.sr };
  },
};

const grainExtend: ModuleDef = {
  id: 'grain-extend',
  tab: 'granular',
  name: 'Grain extend',
  blurb: 'make a rattle last longer by repeating its grains',
  about: 'Lengthens a rattle, roll or trill by repeating its grains while keeping the rhythm between them, so it goes on longer without becoming slower or lower. Factor 3 makes it about three times as long. Variation picks grains slightly at random from near the original one so the repeats do not sound looped.',
  params: [...GRAIN_COMMON, P('factor', 'Lengthen by', 1.1, 10, 0.1, 2.5, (x) => `×${x}`), P('vary', 'Variation', 0, 100, 1, 30, pct), seedP],
  summary: (v) => [`×${num(v, 'factor')}`],
  process(a, v) {
    const ons = grainSplit(a, v);
    const n = a.ch[0].length;
    const bounds = [...ons, n];
    const rand = rng(num(v, 'seed') * 929);
    const target = Math.round(n * num(v, 'factor'));
    const place: { src: number; at: number }[] = [];
    let at = ons[0];
    let i = 0;
    while (at < target && place.length < 20000) {
      const jitter = Math.round((rand() * 2 - 1) * (num(v, 'vary') / 100) * 2);
      const gi = clamp(i % ons.length + jitter, 0, ons.length - 1);
      place.push({ src: gi, at });
      const gapNext = (bounds[Math.min(ons.length, (i % ons.length) + 1)] ?? n) - ons[i % ons.length];
      at += Math.max(32, gapNext);
      i++;
    }
    const total = Math.max(n, at + 1);
    const f = Math.round(0.002 * a.sr);
    const ch = a.ch.map((d) => {
      const o = new Float32Array(total);
      for (const p of place) {
        const s = ons[p.src];
        const e = bounds[p.src + 1];
        for (let j = s; j < e && p.at + j - s < total; j++) o[p.at + j - s] += d[j] * Math.min(1, (j - s) / f, (e - j) / f);
      }
      return o;
    });
    return { ch, sr: a.sr };
  },
};

const newTexture: ModuleDef = {
  id: 'new-texture',
  tab: 'granular',
  name: 'New texture',
  blurb: 'a time-varying texture of transposed segments from several sounds',
  about: 'Builds a brand-new sound by scattering segments of this sound (and up to two others) over a stretch of time, each transposed to a note of a chosen set. The density glides from a start value to an end value, so the texture thickens or thins as it goes. Longer segments stay recognisable; shorter ones dissolve into new material.',
  params: [OTHER('other', 'Second sound (optional)'), OTHER('other2', 'Third sound (optional)'), P('seconds', 'Length', 1, 120, 0.5, 12, secF), P('d1', 'Segments per second at start', 0.5, 200, 0.5, 6), P('d2', 'Segments per second at end', 0.5, 200, 0.5, 40), P('min', 'Shortest segment', 10, 2000, 5, 80, ms), P('max', 'Longest segment', 20, 4000, 5, 500, ms), SEL('set', 'Transpositions', 'fifths', [['none', 'none'], ['octaves', 'octaves'], ['fifths', 'fifths and octaves'], ['chromatic', 'chromatic, ±12']]), P('level', 'Level variation', 0, 100, 1, 40, pct), seedP],
  summary: (v) => [secF(num(v, 'seconds')), `${num(v, 'd1')} → ${num(v, 'd2')}/s`],
  async process(a, v, env) {
    const sources: Channels[] = [a.ch];
    for (const key of ['other', 'other2']) {
      if (str(v, key)) sources.push(await fetchOther(a, v, env.getAudio, 'New texture', key));
    }
    const rand = rng(num(v, 'seed') * 1013);
    const sets: Record<string, number[]> = { none: [0], octaves: [-12, 0, 12], fifths: [-12, -5, 0, 7, 12], chromatic: Array.from({ length: 25 }, (_, i) => i - 12) };
    const set = sets[str(v, 'set')];
    const total = Math.round(num(v, 'seconds') * a.sr);
    const out: Channels = a.ch.map(() => new Float32Array(total + a.sr));
    let t = 0;
    while (t < total) {
      const u = t / total;
      const dens = num(v, 'd1') + (num(v, 'd2') - num(v, 'd1')) * u;
      t += Math.max(1, Math.round(((-Math.log(1 - rand() * 0.999)) / dens) * a.sr));
      const src = sources[Math.floor(rand() * sources.length)];
      const sn = src[0].length;
      const L = Math.round(((num(v, 'min') + rand() * Math.max(0, num(v, 'max') - num(v, 'min'))) / 1000) * a.sr);
      const ratio = Math.pow(2, set[Math.floor(rand() * set.length)] / 12);
      const from = Math.floor(rand() * Math.max(1, sn - L * ratio));
      const g = 1 - (num(v, 'level') / 100) * rand() * 0.8;
      const w = hann(L);
      for (let c = 0; c < out.length; c++) {
        const d = src[Math.min(c, src.length - 1)];
        for (let k = 0; k < L && t + k < out[c].length; k++) {
          const p = from + k * ratio;
          if (p >= sn - 1) break;
          out[c][t + k] += cubic(d, p) * w[k] * g;
        }
      }
    }
    const pk = peakOf(out);
    return { ch: out.map((d) => d.slice(0, total).map((y) => (pk > 0.95 ? (y * 0.9) / pk : y))), sr: a.sr };
  },
};

const noiseExtend: ModuleDef = {
  id: 'noise-extend',
  tab: 'granular',
  name: 'Noise extend',
  blurb: 'stretch only the noisy part of a sound',
  about: 'Splits the sound into its tonal partials and everything else (breath, friction, consonants), stretches only the noisy part, and puts the two back together. A spoken word keeps its vowels at normal length while the hiss of "s" or the breath of a flute spreads out beyond them. "Tone length" decides whether the tonal part stays at its original length or ends together with the stretched noise.',
  params: [P('factor', 'Stretch the noise by', 1, 8, 0.1, 3, (x) => `×${x}`), P('tone', 'Tonal part', 0, 100, 1, 100, pct), SEL('size', 'Window', '2048', [['1024', '1024'], ['2048', '2048'], ['4096', '4096']])],
  summary: (v) => [`noise ×${num(v, 'factor')}`],
  process(a, v) {
    const N = Number(str(v, 'size'));
    const ch = a.ch.map((d) => {
      const pv = analysePV(d, a.sr, N);
      const K = N / 2 + 1;
      const T = pv.mag.length;
      const tonal = pv.mag.map((m) => m.map((x, k) => (k > 0 && k < K - 1 && x >= m[k - 1] && x >= m[k + 1] ? x : 0)));
      const noise = pv.mag.map((m, t) => m.map((x, k) => x - tonal[t][k]));
      const T2 = Math.round(T * num(v, 'factor'));
      const nm: Float32Array[] = [];
      const nf: Float32Array[] = [];
      for (let t = 0; t < T2; t++) {
        const s = Math.min(T - 1, Math.floor(t / num(v, 'factor')));
        nm.push(noise[s]);
        nf.push(Float32Array.from({ length: K }, (_, k) => k));
      }
      const noiseOut = synthPV({ ...pv, mag: nm, fr: nf, len: T2 * pv.hop }, T2 * pv.hop);
      const toneOut = synthPV({ ...pv, mag: tonal, fr: pv.fr }, pv.len);
      const o = new Float32Array(Math.max(noiseOut.length, toneOut.length));
      const g = num(v, 'tone') / 100;
      for (let i = 0; i < o.length; i++) o[i] = (noiseOut[i] ?? 0) + (toneOut[i] ?? 0) * g;
      return o;
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- LPC, wavesets, PSOW

function levinson(r: Float64Array, order: number): { a: Float64Array; err: number } {
  const a = new Float64Array(order + 1);
  a[0] = 1;
  let err = r[0] * (1 + 1e-9) + 1e-12;
  for (let i = 1; i <= order; i++) {
    let acc = r[i];
    for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
    const k = -acc / err;
    const tmp = a.slice();
    for (let j = 1; j < i; j++) a[j] = tmp[j] + k * tmp[i - j];
    a[i] = k;
    err *= 1 - k * k;
    if (err <= 1e-14) break;
  }
  return { a, err };
}
export function lpcOf(x: Float32Array, start: number, len: number, order: number): { a: Float64Array; err: number } {
  const r = new Float64Array(order + 1);
  const w = hann(len);
  const seg = Float64Array.from({ length: len }, (_, i) => (x[start + i] ?? 0) * w[i]);
  for (let lag = 0; lag <= order; lag++) {
    let s = 0;
    for (let i = lag; i < len; i++) s += seg[i] * seg[i - lag];
    r[lag] = s * (lag === 0 ? 1 : Math.exp(-0.5 * Math.pow((0.002 * lag), 2)));
  }
  return levinson(r, order);
}

const lpcCross: ModuleDef = {
  id: 'lpc-cross',
  tab: 'spectral',
  name: 'LPC cross-synthesis',
  blurb: 'filter this sound with the second one\'s vocal-tract model',
  about: 'Models the second sound (usually speech) as a resonant filter that changes every few milliseconds, and sends this sound through it. A drone or noise comes out speaking; a rhythmic sound takes on the vowels. "Whiten first" removes this sound\'s own colour before filtering so the second sound\'s model dominates. Higher order follows the second sound in more detail.',
  params: [OTHER(), P('order', 'Model order', 6, 48, 1, 24), P('frame', 'Frame length', 8, 60, 1, 20, ms), SEL('white', 'Whiten this sound first', 'yes', [['yes', 'yes'], ['no', 'no']]), SEL('align', 'Align the second sound', 'stretch', [['start', 'from the start'], ['stretch', 'stretched to fit']])],
  summary: (v) => [`order ${num(v, 'order')}`, ms(num(v, 'frame'))],
  async process(a, v, env) {
    const B = await fetchOther(a, v, env.getAudio, 'LPC cross-synthesis');
    const F = Math.max(64, Math.round((num(v, 'frame') / 1000) * a.sr));
    const order = num(v, 'order');
    const ch = a.ch.map((x, c) => {
      const n = x.length;
      const y = new Float32Array(n);
      const bn = B[c].length;
      let hist = new Float64Array(order);
      for (let s = 0; s < n; s += F) {
        const len = Math.min(F, n - s);
        const bs = str(v, 'align') === 'stretch' ? Math.floor((s / n) * (bn - F)) : s;
        if (bs < 0 || bs + F > bn) { for (let i = 0; i < len; i++) y[s + i] = 0; continue; }
        const mb = lpcOf(B[c], bs, F, order).a;
        const exc = new Float64Array(len);
        if (str(v, 'white') === 'yes') {
          const ma = lpcOf(x, s, Math.min(F, n - s), order).a;
          for (let i = 0; i < len; i++) {
            let e = x[s + i];
            for (let k = 1; k <= order; k++) e += ma[k] * (x[s + i - k] ?? 0);
            exc[i] = e;
          }
        } else for (let i = 0; i < len; i++) exc[i] = x[s + i];
        let inE = 0;
        let outE = 0;
        const frame = new Float64Array(len);
        for (let i = 0; i < len; i++) {
          let acc = exc[i];
          for (let k = 1; k <= order; k++) acc -= mb[k] * (i - k >= 0 ? frame[i - k] : hist[order + i - k]);
          frame[i] = clamp(acc, -50, 50);
          inE += x[s + i] * x[s + i];
          outE += frame[i] * frame[i];
        }
        const g = outE > 1e-12 ? Math.min(30, Math.sqrt(inE / outE)) : 1;
        for (let i = 0; i < len; i++) y[s + i] = frame[i] * g;
        hist = Float64Array.from({ length: order }, (_, k) => frame[len - order + k] ?? 0);
      }
      return y;
    });
    return { ch, sr: a.sr };
  },
};

function wavesetsOf(d: Float32Array, minLen: number): Float32Array[] {
  const cuts = [0];
  for (let i = 1; i < d.length; i++) if (d[i - 1] < 0 && d[i] >= 0 && i - cuts[cuts.length - 1] >= minLen) cuts.push(i);
  cuts.push(d.length);
  const out: Float32Array[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) if (cuts[i + 1] - cuts[i] > 1) out.push(d.slice(cuts[i], cuts[i + 1]));
  return out;
}
const resampleTo = (d: Float32Array, len: number) => Float32Array.from({ length: Math.max(1, len) }, (_, i) => cubic(d, (i * (d.length - 1)) / Math.max(1, len - 1)));

const wavesetInteract: ModuleDef = {
  id: 'ws-interact',
  tab: 'distort',
  name: 'Waveset interaction',
  blurb: 'combine the wavesets of two sounds',
  about: 'Cuts both sounds into wavesets (the stretches between zero crossings) and combines them one by one. "Shape swap" keeps this sound\'s rhythm of lengths but fills each waveset with the shape of the matching waveset of the second sound; "Blend" mixes the two shapes; "Alternate" plays a waveset of each in turn. Gritty, vocal-like hybrids come out of it.',
  params: [OTHER(), SEL('mode', 'Interaction', 'swap', [['swap', 'shape swap (my lengths, its shapes)'], ['blend', 'blend the shapes'], ['alt', 'alternate wavesets']]), P('amount', 'Blend amount', 0, 100, 1, 50, pct), P('minLen', 'Merge wavesets shorter than', 1, 400, 1, 8, (x) => `${x} samples`)],
  summary: (v) => [str(v, 'mode')],
  async process(a, v, env) {
    const B = await fetchOther(a, v, env.getAudio, 'Waveset interaction');
    const ch = a.ch.map((x, c) => {
      const wa = wavesetsOf(x, num(v, 'minLen'));
      const wb = wavesetsOf(B[c], num(v, 'minLen'));
      if (!wa.length || !wb.length) throw new Error('Waveset interaction: no wavesets found');
      const pieces: Channels[] = wa.map((s, i) => {
        const o = wb[i % wb.length];
        const mode = str(v, 'mode');
        if (mode === 'alt') return [i % 2 ? resampleTo(o, s.length) : s];
        const shaped = resampleTo(o, s.length);
        let pa = 1e-9; let pb = 1e-9;
        for (let k = 0; k < s.length; k++) { pa = Math.max(pa, Math.abs(s[k])); pb = Math.max(pb, Math.abs(shaped[k])); }
        const scaled = shaped.map((y) => (y * pa) / pb);
        if (mode === 'swap') return [scaled];
        const am = num(v, 'amount') / 100;
        return [Float32Array.from(s, (y, k) => y * (1 - am) + scaled[k] * am)];
      });
      return joinChannels(pieces, 0)[0];
    });
    // each channel has its own wavesets, so the lengths can differ by a few samples: all channels get the longest length
    const len = ch.reduce((m, c) => Math.max(m, c.length), 0);
    return { ch: ch.map((c) => { if (c.length === len) return c; const o = new Float32Array(len); o.set(c); return o; }), sr: a.sr };
  },
};

/** pitch marks by following the autocorrelation peak from point to point */
function pitchMarks(x: Float32Array, sr: number, fmin: number, fmax: number): { pos: number[]; per: number[] } {
  const minLag = Math.floor(sr / fmax);
  const maxLag = Math.ceil(sr / fmin);
  const n = x.length;
  let pk = 0;
  for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(x[i]));
  const pos: number[] = [];
  const per: number[] = [];
  let p = 0;
  while (p < n && Math.abs(x[p]) < pk * 0.03) p++;
  let last = Math.round(sr / 200);
  while (p < n - maxLag) {
    let best = last;
    let bc = -1;
    const W = maxLag;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let c = 0; let e1 = 1e-9; let e2 = 1e-9;
      for (let i = 0; i < W; i += 2) {
        const a = x[p + i] ?? 0;
        const b = x[p + i + lag] ?? 0;
        c += a * b; e1 += a * a; e2 += b * b;
      }
      const nc = c / Math.sqrt(e1 * e2);
      if (nc > bc) { bc = nc; best = lag; }
    }
    const P0 = bc > 0.3 ? best : last;
    pos.push(p);
    per.push(P0);
    last = P0;
    p += P0;
  }
  return { pos, per };
}

const psow: ModuleDef = {
  id: 'psow',
  tab: 'pitch',
  name: 'Pitch-synchronous grains (PSOW)',
  blurb: 'cut a voiced sound into pitch periods and rebuild it',
  about: 'Finds the individual pitch periods of a voice, flute or other pitched sound and re-places them, so time and pitch become independent. "Stretch / transpose" changes duration and pitch separately with the vowel colour intact; "Sustain" holds one moment for a number of seconds; "Subharmonic" alternates periods to add a pitch an octave below; "Reinforce" doubles the periods to strengthen the octave above. Works best on a single clear voice or instrument; set the pitch range around it.',
  params: [SEL('op', 'Operation', 'stretch', [['stretch', 'stretch / transpose'], ['sustain', 'sustain one moment'], ['sub', 'subharmonic (octave below)'], ['reinforce', 'reinforce (octave above)']]), P('stretch', 'Duration', 0.25, 6, 0.05, 1.5, (x) => `×${x}`), P('semi', 'Transpose', -24, 24, 0.1, 0, stF), P('pos', 'Sustain position', 0, 100, 0.1, 40, pct), P('hold', 'Sustain length', 0.1, 20, 0.1, 3, secF), P('fmin', 'Lowest pitch', 40, 400, 1, 70, hzF), P('fmax', 'Highest pitch', 120, 1200, 1, 500, hzF)],
  summary: (v) => [str(v, 'op')],
  process(a, v) {
    const mono = monoOf(a.ch);
    const { pos, per } = pitchMarks(mono, a.sr, num(v, 'fmin'), Math.max(num(v, 'fmax'), num(v, 'fmin') + 10));
    if (pos.length < 4) throw new Error('PSOW: no clear pitch found; widen the pitch range or use a more pitched sound');
    const n = a.ch[0].length;
    const op = str(v, 'op');
    const ratio = Math.pow(2, num(v, 'semi') / 12);
    const dur = op === 'stretch' ? num(v, 'stretch') : op === 'sustain' ? 1 : 1;
    const holdAt = Math.min(pos.length - 1, Math.round((num(v, 'pos') / 100) * (pos.length - 1)));
    const outLen = op === 'sustain' ? n + Math.round(num(v, 'hold') * a.sr) : Math.round(n * dur);
    const out: Channels = a.ch.map(() => new Float32Array(outLen + a.sr));
    let tOut = pos[0];
    let alt = 0;
    const holdStart = pos[holdAt];
    const holdEnd = holdStart + Math.round(num(v, 'hold') * a.sr);
    const place = (mi: number, at: number, g: number) => {
      const P0 = per[mi];
      const L = P0 * 2;
      const w = hann(L);
      for (let c = 0; c < a.ch.length; c++) {
        const d = a.ch[c];
        for (let k = 0; k < L; k++) {
          const src = pos[mi] - P0 + k;
          const dst = Math.round(at - P0 + k);
          if (src >= 0 && src < n && dst >= 0 && dst < out[c].length) out[c][dst] += d[src] * w[k] * g;
        }
      }
    };
    while (tOut < outLen) {
      let mi: number;
      if (op === 'sustain') {
        if (tOut < holdStart) mi = pos.findIndex((p) => p >= tOut);
        else if (tOut < holdEnd) mi = holdAt;
        else mi = pos.findIndex((p) => p >= tOut - (holdEnd - holdStart));
      } else mi = pos.findIndex((p) => p >= tOut / dur);
      if (mi < 0) break;
      const P0 = per[mi];
      if (op === 'sub') {
        place(mi, tOut, alt ? -0.55 : 1);
        alt ^= 1;
        tOut += P0;
      } else if (op === 'reinforce') {
        place(mi, tOut, 1);
        place(mi, tOut + P0 / 2, 0.5);
        tOut += P0;
      } else {
        place(mi, tOut, 1);
        tOut += P0 / ratio;
      }
    }
    const pk = peakOf(out);
    return { ch: out.map((d) => d.slice(0, outLen).map((y) => (pk > 0.98 ? (y * 0.95) / pk : y))), sr: a.sr };
  },
};

export const MORE_MODULES: ModuleDef[] = [
  trim, quirk, grayNoise, packet, joinPattern, wavetableFrom, rhythmMap, cloudConv, morphophone, echoResonance, fictionalReverb,
  granularReverb, waveguideReverb, grainFilter, grainCount, grainReposition, grainExtend, newTexture, noiseExtend, lpcCross, wavesetInteract, psow,
];
