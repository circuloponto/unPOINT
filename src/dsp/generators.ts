import type { Audio, ModuleDef, NumParam, SelParam, Values } from './types';
import { rng } from './util';
import { analysePV, emptyFrames, synthPV } from './stft';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;
const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({
  kind: 'sel', id, label, def, options: options.map(([value, text]) => ({ value, label: text })),
});
const sec = (v: number) => `${v} s`;
const hz = (v: number) => `${Math.round(v)} Hz`;
const dB = (v: number) => `${v} dB`;
const g = (d: number) => Math.pow(10, d / 20);
const seed = P('seed', 'Seed', 1, 999, 1, 4);
const NOTE = 'A generator: it ignores the sound it is placed on and makes a new one of its own. Put it first in a chain, then process the result with the other modules.';

const stereo = (a: Audio, f: (rand: () => number, n: number, c: number) => Float32Array, v: Values): Audio => {
  const n = Math.round(num(v, 'length') * a.sr);
  return { sr: a.sr, ch: [0, 1].map((c) => f(rng(num(v, 'seed') * 977 + c * 131), n, c)) };
};

const noise: ModuleDef = {
  id: 'gen-noise', tab: 'generate', name: 'Noise', blurb: 'white, pink, brown, blue or velvet noise',
  about: `White is equal energy at every frequency (a bright hiss); pink falls 3 dB per octave (natural, rain-like); brown falls 6 dB (a deep rumble); blue rises (a thin fizz); velvet is sparse random clicks with a smooth, dense sound. ${NOTE}`,
  params: [SEL('type', 'Colour', 'pink', [['white', 'white'], ['pink', 'pink'], ['brown', 'brown'], ['blue', 'blue'], ['velvet', 'velvet (sparse)']]), P('length', 'Length', 0.5, 120, 0.5, 10, sec), P('level', 'Level', -60, 0, 1, -12, dB), seed],
  summary: (v) => [str(v, 'type'), sec(num(v, 'length'))],
  process: (a, v) => {
    const t = str(v, 'type');
    const lvl = g(num(v, 'level'));
    return stereo(a, (rand, n) => {
      const o = new Float32Array(n);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, br = 0, prev = 0;
      for (let i = 0; i < n; i++) {
        const w = rand() * 2 - 1;
        let x = w;
        if (t === 'pink') {
          b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
          b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
          x = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
        } else if (t === 'brown') {
          br = (br + 0.02 * w) / 1.02;
          x = br * 3.5;
        } else if (t === 'blue') {
          x = (w - prev) * 0.5;
          prev = w;
        } else if (t === 'velvet') x = rand() < 0.02 ? (rand() < 0.5 ? 1 : -1) : 0;
        o[i] = x * lvl;
      }
      return o;
    }, v);
  },
};

const dust: ModuleDef = {
  id: 'gen-dust', tab: 'generate', name: 'Dust and crackle', blurb: 'random clicks, pops and vinyl crackle',
  about: `Random impulses at a chosen average rate. Dust is clean, isolated clicks; crackle adds a short decaying ring to each so it sounds like vinyl or burning wood. Spread varies the click sizes. ${NOTE}`,
  params: [SEL('type', 'Type', 'crackle', [['dust', 'dust (clicks)'], ['crackle', 'crackle (rings)']]), P('density', 'Density', 0.5, 2000, 0.5, 30, (x) => `${x}/s`), P('spread', 'Level spread', 0, 100, 1, 70, (x) => `${x}%`), P('length', 'Length', 0.5, 120, 0.5, 10, sec), P('level', 'Level', -60, 0, 1, -8, dB), seed],
  summary: (v) => [str(v, 'type'), `${num(v, 'density')}/s`],
  process: (a, v) => {
    const p = num(v, 'density') / a.sr;
    const lvl = g(num(v, 'level'));
    return stereo(a, (rand, n) => {
      const o = new Float32Array(n);
      let ring = 0;
      let phase = 0;
      let w = 0.3;
      for (let i = 0; i < n; i++) {
        let x = 0;
        if (rand() < p) {
          const amp = (1 - (num(v, 'spread') / 100) * rand()) * (rand() < 0.5 ? 1 : -1);
          if (str(v, 'type') === 'dust') x = amp;
          else { ring = amp; phase = 0; w = 0.15 + rand() * 0.9; }
        }
        if (str(v, 'type') === 'crackle') { phase += w; x += ring * Math.sin(phase); ring *= 0.9; }
        o[i] = x * lvl;
      }
      return o;
    }, v);
  },
};

const tone: ModuleDef = {
  id: 'gen-tone', tab: 'generate', name: 'Tones and chords', blurb: 'simple waves, optionally stacked into a chord',
  about: `A plain oscillator: sine, triangle, saw or square, with up to three added voices at set intervals, for building a chord or a detuned drone, and a gentle fade in and out. ${NOTE}`,
  params: [SEL('wave', 'Wave', 'sine', [['sine', 'sine'], ['tri', 'triangle'], ['saw', 'saw'], ['square', 'square']]), P('freq', 'Frequency', 20, 4000, 0.5, 220, hz), P('i1', 'Voice 2 interval', -24, 24, 1, 7, (x) => `${x} st`), P('i2', 'Voice 3 interval', -24, 24, 1, 12, (x) => `${x} st`), P('voices', 'Voices', 1, 3, 1, 1), P('detune', 'Detune', 0, 50, 1, 6, (x) => `${x} ct`), P('length', 'Length', 0.5, 120, 0.5, 6, sec), P('fade', 'Fade in / out', 0, 5, 0.05, 0.3, sec), P('level', 'Level', -60, 0, 1, -12, dB), seed],
  summary: (v) => [`${str(v, 'wave')} ${hz(num(v, 'freq'))}`, `${num(v, 'voices')} voice(s)`],
  process: (a, v) => {
    const lvl = g(num(v, 'level'));
    const V = num(v, 'voices');
    const shapeAt = (w: string, ph: number) => {
      const f = ph - Math.floor(ph);
      return w === 'tri' ? (f < 0.5 ? 4 * f - 1 : 3 - 4 * f) : w === 'saw' ? 2 * f - 1 : w === 'square' ? (f < 0.5 ? 1 : -1) : Math.sin(2 * Math.PI * f);
    };
    return stereo(a, (rand, n, c) => {
      const o = new Float32Array(n);
      const ints = [0, num(v, 'i1'), num(v, 'i2')].slice(0, V);
      const fade = Math.round(num(v, 'fade') * a.sr);
      const phs = ints.map(() => rand());
      for (let i = 0; i < n; i++) {
        let x = 0;
        ints.forEach((iv, k) => {
          const f = num(v, 'freq') * Math.pow(2, (iv + ((c ? 1 : -1) * num(v, 'detune') * (k + 1)) / 100 / 3) / 12);
          phs[k] += f / a.sr;
          x += shapeAt(str(v, 'wave'), phs[k]) / V;
        });
        const env = fade > 0 ? Math.min(1, i / fade, (n - 1 - i) / fade) : 1;
        o[i] = x * env * lvl;
      }
      return o;
    }, v);
  },
};

const noiseFrom: ModuleDef = {
  id: 'gen-noise-from', tab: 'generate', name: 'Noise from a recording', blurb: 'noise with another sound\'s spectrum',
  about: `Analyses a library sound and makes fresh noise that has the same spectral colour: a rain-like wash from a bell, breath from a voice, a hiss shaped like a room. "Follow the recording over time" keeps how its colour changes; "average" holds one steady colour. ${NOTE}`,
  params: [{ kind: 'sound', id: 'other', label: 'Recording to copy', def: '' }, SEL('mode', 'Colour', 'follow', [['follow', 'follow the recording over time'], ['avg', 'average (steady)']]), P('length', 'Length', 0.5, 120, 0.5, 10, sec), P('level', 'Level', -60, 0, 1, -12, dB), seed],
  summary: (v) => [str(v, 'mode'), sec(num(v, 'length'))],
  async process(a, v, env) {
    const id = str(v, 'other');
    const o = id ? await env.getAudio(id) : null;
    if (!o) throw new Error('Noise from a recording: choose the recording');
    const N = 2048;
    const outLen = Math.round(num(v, 'length') * a.sr);
    const lvl = g(num(v, 'level'));
    const ch = [0, 1].map((c) => {
      const rand = rng(num(v, 'seed') * 541 + c * 97);
      const src = o.ch[Math.min(c, o.ch.length - 1)];
      const pv = analysePV(src, o.sr, N);
      const T = pv.mag.length;
      const K = N / 2 + 1;
      const hop = pv.hop;
      const nT = Math.max(2, Math.ceil(outLen / hop) + 2);
      const { mag, fr } = emptyFrames(nT, K);
      const avg = new Float32Array(K);
      for (let t = 0; t < T; t++) for (let k = 0; k < K; k++) avg[k] += pv.mag[t][k] / T;
      for (let t = 0; t < nT; t++) {
        const srcT = Math.min(T - 1, Math.floor((t / nT) * T));
        for (let k = 0; k < K; k++) {
          mag[t][k] = str(v, 'mode') === 'avg' ? avg[k] : pv.mag[srcT][k];
          fr[t][k] = k + (rand() * 2 - 1) * 2; // random phase advance each frame: noise, not partials
        }
      }
      const y = synthPV({ N, hop, sr: a.sr, len: outLen, mag, fr, ph0: new Float32Array(K).map(() => rand() * 6.283) }, outLen);
      let peak = 1e-9;
      for (let i = 0; i < y.length; i++) peak = Math.max(peak, Math.abs(y[i]));
      for (let i = 0; i < y.length; i++) y[i] = (y[i] / peak) * lvl;
      return y;
    });
    return { ch, sr: a.sr };
  },
};

export const GENERATOR_MODULES: ModuleDef[] = [noise, dust, tone, noiseFrom];
