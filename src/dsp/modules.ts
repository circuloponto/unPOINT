import type { Channels, Env, ModuleDef, NumParam, Values } from './types';
import { TIME_MODULES } from './time';
import { DYNAMICS_MODULES } from './dynamics';
import { FILTER_MODULES } from './filters';
import { SPACE_MODULES } from './space';
import { MOD_MODULES } from './modulation';
import { DISTORT_MODULES } from './distort';
import { PITCH_MODULES } from './pitch';
import { SEGMENT_MODULES } from './segment';
import { SPECTRAL_MODULES } from './spectral';
import { GRANULAR_MODULES } from './granular';
import { WAVESET_MODULES } from './waveset';
import { GENERATOR_MODULES } from './generators';
import { EXTRA_MODULES } from './extras';
import { SPECTRAL2_MODULES } from './spectral2';
import { MORE_MODULES } from './more';
import { PITCH_MODULES as PITCH_TRACKED_MODULES } from './pitchmods';
import { CDP_MODULES } from './cdp';
import { RECIPE_MODULES } from './recipeFx';
import { RECIPE_MODULES_2 } from './recipeFx2';
import { RECIPES_A } from './recipesA';
import { RECIPES_B } from './recipesB';
import { RECIPES_C } from './recipesC';
import { RECIPES_D } from './recipesD';
import { RECIPES_E } from './recipesE';
import { RECIPES_F } from './recipesF';
import { RECIPES_G } from './recipesG';
import { LPG_MODULES } from './lpg';
import { GRM_MODULES } from './grm/effects';
import { SOUNDMAGIC_MODULES } from './soundmagic/effects';
import { BEAST1_MODULES } from './beast/tools1';
import { BEAST2_MODULES } from './beast/tools2';
import {
  clamp,
  cubic,
  joinChannels,
  msToSamples,
  onePoleLP,
  rng,
  tapeColor,
  warmthExtras,
} from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;

/** Module warmth stacks with the global WARMTH: either one raises the result. */
const effWarmth = (env: Env, v: Values) => 1 - (1 - env.warmth) * (1 - num(v, 'warmth') / 100);

const ms = (v: number) => `${Math.round(v)} ms`;
const pct = (v: number) => `${Math.round(v)}%`;
const x2 = (v: number) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}×`;
const d2 = (v: number) => v.toFixed(2);
const db = (v: number) => `${Math.round(v)} dB`;

const warmthParam: NumParam = { kind: 'num', id: 'warmth', label: 'Module warmth', min: 0, max: 100, step: 1, def: 40, fmt: pct };

// ---------------------------------------------------------------- tradition

const varispeed: ModuleDef = {
  id: 'varispeed',
  tab: 'tradition',
  name: 'Varispeed',
  blurb: 'tape-like inertia',
  about: 'Speed and pitch change together, as on a tape machine. Negative speed plays backwards. When Varispeed is the last module in the chain it runs live on the deck, so moving the slider changes the speed continuously while you listen. Anywhere else in the chain it is rendered.',
  params: [{ kind: 'num', id: 'speed', label: 'Speed', min: -4, max: 4, step: 0.01, def: 0.5, fmt: x2 }],
  summary: (v) => [`speed ${x2(num(v, 'speed'))}`],
  process(a, v) {
    let s = num(v, 'speed');
    if (Math.abs(s) < 0.05) s = s < 0 ? -0.05 : 0.05;
    const mag = Math.abs(s);
    const taps = mag > 1 ? Math.min(8, Math.ceil(mag)) : 1;
    const ch = a.ch.map((d) => {
      const len = d.length;
      const outLen = Math.max(1, Math.floor(len / mag));
      const out = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const center = s > 0 ? i * mag : len - 1 - i * mag;
        let acc = 0;
        for (let k = 0; k < taps; k++) {
          const off = taps === 1 ? 0 : mag * ((k + 0.5) / taps - 0.5);
          acc += cubic(d, s > 0 ? center + off : center - off);
        }
        out[i] = acc / taps;
      }
      return out;
    });
    return { ch, sr: a.sr };
  },
};

const reverse: ModuleDef = {
  id: 'reverse',
  tab: 'tradition',
  name: 'Reverse',
  blurb: 'whole or per segment',
  about: 'Reverses the whole sound, or cuts it into equal segments and reverses each one in place.',
  params: [{ kind: 'num', id: 'segments', label: 'Segments', min: 1, max: 64, step: 1, def: 1, fmt: (v) => (v === 1 ? 'whole' : String(v)) }],
  summary: (v) => [num(v, 'segments') === 1 ? 'whole sound' : `${num(v, 'segments')} segments`],
  process(a, v) {
    const n = Math.max(1, Math.round(num(v, 'segments')));
    const ch = a.ch.map((d) => {
      const out = new Float32Array(d.length);
      for (let s = 0; s < n; s++) {
        const from = Math.floor((s * d.length) / n);
        const to = Math.floor(((s + 1) * d.length) / n);
        for (let i = from; i < to; i++) out[i] = d[to - 1 - (i - from)];
      }
      return out;
    });
    return { ch, sr: a.sr };
  },
};

const closedGroove: ModuleDef = {
  id: 'closed-groove',
  tab: 'tradition',
  name: 'Closed groove',
  blurb: 'loop a fragment',
  about: 'Sillon fermé. Loops a fragment until it stops sounding like its source and becomes an object of its own.',
  params: [
    { kind: 'num', id: 'start', label: 'Fragment start', min: 0, max: 5000, step: 1, def: 0, fmt: ms },
    { kind: 'num', id: 'length', label: 'Fragment length', min: 10, max: 2000, step: 1, def: 200, fmt: ms },
    { kind: 'num', id: 'repeats', label: 'Repeats', min: 2, max: 400, step: 1, def: 24, fmt: String },
    { kind: 'num', id: 'xfade', label: 'Crossfade', min: 0, max: 200, step: 1, def: 6, fmt: ms },
  ],
  summary: (v) => [`${ms(num(v, 'length'))} fragment`, `${num(v, 'repeats')} repeats`],
  process(a, v) {
    const L = msToSamples(num(v, 'length'), a.sr);
    const start = Math.min(msToSamples(num(v, 'start'), a.sr), Math.max(0, a.ch[0].length - 2));
    const frag: Channels = a.ch.map((d) => d.slice(start, Math.min(d.length, start + L)));
    const reps = Math.max(2, Math.round(num(v, 'repeats')));
    const xf = msToSamples(num(v, 'xfade'), a.sr);
    return { ch: joinChannels(Array.from({ length: reps }, () => frag), xf), sr: a.sr };
  },
};

const cutBell: ModuleDef = {
  id: 'cut-bell',
  tab: 'tradition',
  name: 'Cut bell',
  blurb: 'remove or swap attack',
  about: 'Cloche coupée. Removes a sound\'s attack, or replaces it with the attack of another sound, to change how the sound is heard.',
  params: [
    {
      kind: 'sel',
      id: 'mode',
      label: 'Mode',
      options: [
        { value: 'remove', label: 'remove attack' },
        { value: 'swap', label: 'swap attack' },
      ],
      def: 'remove',
    },
    { kind: 'num', id: 'cut', label: 'Attack length', min: 1, max: 2000, step: 1, def: 80, fmt: ms },
    { kind: 'num', id: 'fade', label: 'Fade / crossfade', min: 1, max: 400, step: 1, def: 20, fmt: ms },
    { kind: 'sound', id: 'with', label: 'Attack from (swap)', def: '' },
  ],
  summary: (v) => [str(v, 'mode') === 'swap' ? 'swap attack' : 'remove attack', `${ms(num(v, 'cut'))} · fade ${ms(num(v, 'fade'))}`],
  async process(a, v, env) {
    const cut = msToSamples(num(v, 'cut'), a.sr);
    const fade = msToSamples(num(v, 'fade'), a.sr);
    const len = a.ch[0].length;
    const A = Math.min(cut, len - 1);

    if (str(v, 'mode') !== 'swap') {
      const ch = a.ch.map((d) => {
        const out = d.slice(A);
        const f = Math.min(fade, out.length);
        for (let i = 0; i < f; i++) out[i] *= Math.sin(((i + 0.5) / f) * Math.PI * 0.5);
        return out;
      });
      return { ch, sr: a.sr };
    }

    const id = str(v, 'with');
    const other = id ? await env.getAudio(id) : null;
    if (!other) throw new Error('Cut bell: choose a sound to take the new attack from');
    const attack: Channels = a.ch.map((_, c) => {
      const o = other.ch[Math.min(c, other.ch.length - 1)];
      const n = Math.min(A, Math.floor(o.length * (a.sr / other.sr)));
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = cubic(o, i * (other.sr / a.sr));
      return out;
    });
    const rest: Channels = a.ch.map((d) => d.slice(A));
    return { ch: joinChannels([attack, rest], fade), sr: a.sr };
  },
};

const splice: ModuleDef = {
  id: 'splice',
  tab: 'tradition',
  name: 'Splice',
  blurb: 'cut, shuffle, rejoin',
  about:
    'Cuts the sound into pieces of similar length (the cut points are nudged randomly so they are not mechanical), shuffles the pieces into a new order and joins them again, as with scissors and tape. Reverse chance turns some pieces backwards. Splice fade is the crossfade at every join: 0 is a hard cut (it can click), 5 to 20 ms just removes the click, and a few hundred ms blurs the pieces into one another. Each crossfade overlaps two pieces, so a long fade makes the result a little shorter.',
  params: [
    { kind: 'num', id: 'pieces', label: 'Pieces', min: 2, max: 64, step: 1, def: 8, fmt: String },
    { kind: 'num', id: 'reverse', label: 'Reverse chance', min: 0, max: 100, step: 1, def: 0, fmt: pct },
    { kind: 'num', id: 'fade', label: 'Splice fade', min: 0, max: 1000, step: 1, def: 15, fmt: ms },
    { kind: 'num', id: 'seed', label: 'Seed (new shuffle)', min: 1, max: 999, step: 1, def: 7, fmt: String },
  ],
  summary: (v) => [`${num(v, 'pieces')} pieces`, `reverse ${pct(num(v, 'reverse'))}`, `seed ${num(v, 'seed')}`],
  process(a, v) {
    const len = a.ch[0].length;
    const n = clamp(Math.round(num(v, 'pieces')), 2, Math.max(2, Math.floor(len / 64)));
    const rand = rng(num(v, 'seed') * 7919);

    // evenly spaced cut points, each nudged by up to 35% of a piece either way
    const size = len / n;
    const cuts: number[] = [0];
    for (let i = 1; i < n; i++) {
      const c = Math.round(i * size + (rand() - 0.5) * 0.7 * size);
      cuts.push(Math.max(cuts[i - 1] + 8, Math.min(c, len - 8 * (n - i))));
    }
    cuts.push(len);

    const pieces: Channels[] = [];
    for (let i = 0; i < n; i++) pieces.push(a.ch.map((d) => d.slice(cuts[i], cuts[i + 1])));

    // shuffle, and make sure the order really changed
    const order = pieces.map((_, i) => i);
    for (let attempt = 0; attempt < 8; attempt++) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      if (order.some((o, i) => o !== i)) break;
    }

    const rev = num(v, 'reverse') / 100;
    const out = order.map((i) => {
      const p = pieces[i];
      return rand() < rev ? p.map((d) => Float32Array.from(d).reverse()) : p;
    });
    return { ch: joinChannels(out, msToSamples(num(v, 'fade'), a.sr)), sr: a.sr };
  },
};

// ---------------------------------------------------------------- modules

const tapeMicrosound: ModuleDef = {
  id: 'tape-microsound',
  tab: 'modules',
  name: 'Tape & Microsound',
  blurb: 'morphagene-style processor',
  about:
    'The sound is divided into splices. Short overlapping genes are read from each splice; Slide sets how fast the read position moves through the splice (0 freezes it, 1 is real time) and Varispeed changes the pitch of each gene.',
  params: [
    { kind: 'num', id: 'gene', label: 'Gene size', min: 5, max: 1000, step: 1, def: 120, fmt: ms },
    { kind: 'num', id: 'slide', label: 'Slide', min: 0, max: 1, step: 0.01, def: 0.35, fmt: d2 },
    { kind: 'num', id: 'varispeed', label: 'Varispeed', min: -2, max: 2, step: 0.01, def: -0.5, fmt: x2 },
    { kind: 'num', id: 'organize', label: 'Organize', min: 1, max: 16, step: 1, def: 3, fmt: (v) => `splice ${v}` },
    warmthParam,
  ],
  summary: (v) => [`gene ${ms(num(v, 'gene'))}`, `varispeed ${x2(num(v, 'varispeed'))}`, `warmth ${pct(num(v, 'warmth'))}`],
  process(a, v, env) {
    const sr = a.sr;
    const len = a.ch[0].length;
    const gene = Math.max(64, msToSamples(num(v, 'gene'), sr));
    const hop = Math.max(1, gene >> 1);
    const N = Math.max(1, Math.round(num(v, 'organize')));
    const adv = clamp(num(v, 'slide'), 0, 1);
    const vs = num(v, 'varispeed');
    const rate = Math.max(0.02, Math.abs(vs));
    const rev = vs < 0;
    const chunk = len / N; // output time and source length of one splice
    const win = new Float32Array(gene);
    for (let k = 0; k < gene; k++) win[k] = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / gene);

    const ch = a.ch.map((d) => {
      const out = new Float32Array(len);
      for (let g = 0; g * hop < len; g++) {
        const outStart = g * hop;
        const idx = Math.min(N - 1, Math.floor(outStart / chunk));
        const spliceStart = idx * chunk;
        const srcStart = spliceStart + (outStart - spliceStart) * adv;
        for (let k = 0; k < gene && outStart + k < len; k++) {
          let p = srcStart + (rev ? gene - 1 - k : k) * rate;
          // stay inside the splice so each splice keeps its own identity
          p = spliceStart + (((p - spliceStart) % chunk) + chunk) % chunk;
          out[outStart + k] += win[k] * cubic(d, p);
        }
      }
      return out;
    });
    tapeColor(ch, sr, effWarmth(env, v));
    warmthExtras(ch, sr, effWarmth(env, v), 7);
    return { ch, sr };
  },
};

const timeFilterDelay: ModuleDef = {
  id: 'time-filter-delay',
  tab: 'modules',
  name: 'Time/Filter Delay',
  blurb: 'feedback with filters inside',
  about:
    'A delay whose feedback path holds a low-pass filter, a soft saturator and a DC blocker, so every repeat gets darker and dirtier. Absorb sets how much each pass loses.',
  params: [
    { kind: 'num', id: 'time', label: 'Time', min: 10, max: 2000, step: 1, def: 220, fmt: ms },
    { kind: 'num', id: 'feedback', label: 'Feedback', min: 0, max: 0.95, step: 0.01, def: 0.6, fmt: d2 },
    { kind: 'num', id: 'absorb', label: 'Absorb', min: 0, max: 1, step: 0.01, def: 0.6, fmt: d2 },
    { kind: 'num', id: 'mix', label: 'Mix', min: 0, max: 1, step: 0.01, def: 0.5, fmt: d2 },
    { ...warmthParam, def: 55 },
  ],
  summary: (v) => [`time ${ms(num(v, 'time'))}`, `absorb ${d2(num(v, 'absorb'))}`, `warmth ${pct(num(v, 'warmth'))}`],
  process(a, v, env) {
    const sr = a.sr;
    const D = msToSamples(num(v, 'time'), sr);
    const fb = num(v, 'feedback');
    const absorb = num(v, 'absorb');
    const mix = num(v, 'mix');
    const w = effWarmth(env, v);
    const len = a.ch[0].length;
    const reps = fb > 0.01 ? Math.min(60, Math.ceil(Math.log(0.001) / Math.log(fb))) : 1;
    const outLen = len + Math.min(D * reps, 20 * sr);

    const fc = 14000 * Math.pow(1 - absorb, 2) + 600;
    const lpA = 1 - Math.exp((-2 * Math.PI * fc) / sr);
    const drive = 1 + absorb * 2.5 + w * 1.5;

    const ch = a.ch.map((d) => {
      const out = new Float32Array(outLen);
      const buf = new Float32Array(D);
      let idx = 0;
      let lp = 0;
      let hpIn = 0;
      let hpOut = 0;
      for (let n = 0; n < outLen; n++) {
        const x = n < len ? d[n] : 0;
        let wet = buf[idx];
        lp += lpA * (wet - lp);
        wet = Math.tanh(drive * lp) / drive;
        const hp = wet - hpIn + 0.995 * hpOut;
        hpIn = wet;
        hpOut = hp;
        wet = hp;
        buf[idx] = x + fb * wet;
        out[n] = x + mix * wet;
        idx = idx + 1 === D ? 0 : idx + 1;
      }
      return out;
    });
    return { ch, sr };
  },
};

const tapeCharacter: ModuleDef = {
  id: 'tape-character',
  tab: 'modules',
  name: 'Tape Character',
  blurb: 'wow, flutter, hiss, warmth',
  about:
    'Wow and flutter move the read position of an imaginary tape; hiss adds a noise floor; warmth adds head bump, soft saturation and high-frequency loss.',
  params: [
    { kind: 'num', id: 'wow', label: 'Wow', min: 0, max: 1, step: 0.01, def: 0.2, fmt: d2 },
    { kind: 'num', id: 'flutter', label: 'Flutter', min: 0, max: 1, step: 0.01, def: 0.2, fmt: d2 },
    { kind: 'num', id: 'hiss', label: 'Hiss', min: -90, max: -30, step: 1, def: -62, fmt: db },
    { kind: 'num', id: 'saturation', label: 'Saturation', min: 0, max: 1, step: 0.01, def: 0.3, fmt: d2 },
    { ...warmthParam, def: 70 },
  ],
  summary: (v) => [`wow ${d2(num(v, 'wow'))}`, `hiss ${db(num(v, 'hiss'))}`, `warmth ${pct(num(v, 'warmth'))}`],
  process(a, v, env) {
    const sr = a.sr;
    const wow = num(v, 'wow');
    const flutter = num(v, 'flutter');
    const depthW = wow * 0.003 * sr;
    const depthF = flutter * 0.0004 * sr;
    const base = depthW + depthF + 2;
    const rand = rng(1234);
    const hissAmp = Math.pow(10, num(v, 'hiss') / 20);

    const ch = a.ch.map((d, c) => {
      const out = new Float32Array(d.length);
      const ph = rand() * Math.PI * 2;
      let drift = 0;
      let target = 0;
      for (let n = 0; n < d.length; n++) {
        if (n % 2048 === 0) target = rand() * 2 - 1;
        drift += (target - drift) * 0.0008;
        const delay =
          base +
          depthW * Math.sin((2 * Math.PI * 0.8 * n) / sr + ph + c * 0.3) +
          depthW * 0.4 * drift +
          depthF * Math.sin((2 * Math.PI * 9.3 * n) / sr);
        out[n] = cubic(d, n - delay);
      }
      return out;
    });
    tapeColor(ch, sr, effWarmth(env, v), num(v, 'saturation') * 4);

    const noiseRand = rng(98765);
    for (const d of ch) {
      const noise = new Float32Array(d.length);
      for (let n = 0; n < noise.length; n++) noise[n] = (noiseRand() * 2 - 1) * hissAmp;
      onePoleLP(noise, sr, 9000);
      for (let n = 0; n < d.length; n++) d[n] += noise[n];
    }
    return { ch, sr };
  },
};

export const MODULES: ModuleDef[] = [
  closedGroove,
  cutBell,
  splice,
  varispeed,
  reverse,
  tapeMicrosound,
  timeFilterDelay,
  tapeCharacter,
  ...TIME_MODULES,
  ...DYNAMICS_MODULES,
  ...FILTER_MODULES,
  ...SPACE_MODULES,
  ...MOD_MODULES,
  ...DISTORT_MODULES,
  ...PITCH_MODULES,
  ...CDP_MODULES,
  ...LPG_MODULES,
  ...GRM_MODULES,
  ...SOUNDMAGIC_MODULES,
  ...BEAST1_MODULES,
  ...BEAST2_MODULES,
  ...RECIPE_MODULES,
  ...RECIPE_MODULES_2,
  ...RECIPES_A,
  ...RECIPES_B,
  ...RECIPES_C,
  ...RECIPES_D,
  ...RECIPES_E,
  ...RECIPES_F,
  ...RECIPES_G,
  ...SEGMENT_MODULES,
  ...SPECTRAL_MODULES,
  ...GRANULAR_MODULES,
  ...WAVESET_MODULES,
  ...GENERATOR_MODULES,
  ...EXTRA_MODULES,
  ...SPECTRAL2_MODULES,
  ...MORE_MODULES,
  ...PITCH_TRACKED_MODULES,
];

export const moduleById = (id: string) => MODULES.find((m) => m.id === id);

export function defaultParams(def: ModuleDef): Values {
  return Object.fromEntries(def.params.map((p) => [p.id, p.def]));
}

