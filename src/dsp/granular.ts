import type { Channels, Env, ModuleDef, NumParam, SelParam, SoundParam, Values } from './types';
import { joinChannels, msToSamples, rng } from './util';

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
const st = (v: number) => `${v > 0 ? '+' : ''}${v} st`;
const MAX_OUT = 600;
const seedP = P('seed', 'Seed', 1, 999, 1, 7);

interface GrainOpts {
  stretch: number;
  grainMs: number;
  overlap: number;
  semi: number;
  spread: number;
  jitterMs: number;
  reverse: number;
  ampVar: number;
  seed: number;
  /** relative weights for each source */
  weights: number[];
}

/** Brassage-style granulation over one or more sources. */
function granulate(sources: Channels[], sr: number, nCh: number, o: GrainOpts): Channels {
  const rand = rng(o.seed * 7919);
  const base = sources[0][0].length;
  const outLen = Math.min(MAX_OUT * sr, Math.max(64, Math.round(base * o.stretch)));
  const G = Math.max(32, msToSamples(o.grainMs, sr));
  const hop = Math.max(1, Math.round(G / Math.max(0.5, o.overlap)));
  const out: Channels = Array.from({ length: nCh }, () => new Float32Array(outLen + G * 2));
  const totalW = o.weights.reduce((x, y) => x + y, 0) || 1;
  const win = new Float32Array(G);
  for (let i = 0; i < G; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / G);
  const norm = 1 / Math.sqrt(Math.max(1, o.overlap) * 0.75);
  for (let t = 0; t < outLen; t += hop) {
    let pick = rand() * totalW;
    let si = 0;
    while (si < o.weights.length - 1 && pick > o.weights[si]) { pick -= o.weights[si]; si++; }
    const src = sources[si];
    const n = src[0].length;
    const ratio = Math.pow(2, (o.semi + (rand() * 2 - 1) * o.spread) / 12);
    const rev = rand() * 100 < o.reverse;
    const centre = (t / outLen) * n + (rand() * 2 - 1) * (o.jitterMs / 1000) * sr;
    const start = centre - (G * ratio) / 2;
    const gain = (1 - o.ampVar * rand()) * norm;
    for (let c = 0; c < nCh; c++) {
      const s = src[Math.min(c, src.length - 1)];
      const dst = out[c];
      for (let i = 0; i < G; i++) {
        const p = start + (rev ? G - 1 - i : i) * ratio;
        if (p < 0 || p >= n - 1) continue;
        const i0 = Math.floor(p);
        const f = p - i0;
        dst[t + i] += (s[i0] * (1 - f) + s[i0 + 1] * f) * win[i] * gain;
      }
    }
  }
  return out.map((d) => d.subarray(0, outLen));
}

const grainParams = [
  P('stretch', 'Time stretch', 0.1, 30, 0.05, 2, (v) => `×${v.toFixed(2)}`),
  P('grain', 'Grain size', 5, 800, 1, 90, ms),
  P('overlap', 'Overlap', 0.5, 12, 0.1, 3, (v) => `×${v.toFixed(1)}`),
  P('semi', 'Pitch', -24, 24, 0.5, 0, st),
  P('spread', 'Pitch scatter', 0, 12, 0.1, 0, (v) => `±${v} st`),
  P('jitter', 'Position scatter', 0, 2000, 1, 40, ms),
  P('reverse', 'Reverse chance', 0, 100, 1, 0, pct),
  P('ampVar', 'Level variation', 0, 100, 1, 20, pct),
  seedP,
];
const optsFrom = (v: Values, weights: number[]): GrainOpts => ({
  stretch: num(v, 'stretch'), grainMs: num(v, 'grain'), overlap: num(v, 'overlap'), semi: num(v, 'semi'), spread: num(v, 'spread'),
  jitterMs: num(v, 'jitter'), reverse: num(v, 'reverse'), ampVar: num(v, 'ampVar') / 100, seed: num(v, 'seed'), weights,
});

const brassage: ModuleDef = {
  id: 'brassage',
  tab: 'granular',
  name: 'Brassage',
  blurb: 'rebuild the sound from overlapping grains',
  about: 'Reconstructs ONE sound as a stream of overlapping grains. (The Particle engine\'s granulator, under Instruments, instead generates a new stream of grains from a recording.) Cuts the sound into tiny grains and lays them back down overlapped, so you can stretch or shrink time, transpose, scatter positions and pitches, and reverse a share of the grains, all at once. Small grains (10–30 ms) give a buzzing texture; larger ones (100–400 ms) keep recognisable fragments. Stretch above 1 slows the sound down without changing pitch.',
  params: grainParams,
  summary: (v) => [`×${num(v, 'stretch')} · ${ms(num(v, 'grain'))}`, `overlap ×${num(v, 'overlap')}`],
  process(a, v) {
    if (a.ch[0].length * num(v, 'stretch') > MAX_OUT * a.sr) throw new Error('Brassage: result would be too long');
    return { ch: granulate([a.ch], a.sr, a.ch.length, optsFrom(v, [1])), sr: a.sr };
  },
};

const other = (id: string, label: string): SoundParam => ({ kind: 'sound', id, label, def: '' });

const sausage: ModuleDef = {
  id: 'sausage',
  tab: 'granular',
  name: 'Sausage',
  blurb: 'brassage across several sounds',
  about: 'Differs from Brassage by using several sources. Brassage where each grain is taken from a randomly chosen sound: this one, plus up to two others from the library. The sources interleave grain by grain into a single hybrid texture. "Share" sets how much comes from the other sounds.',
  params: [other('b', 'Second sound'), other('c', 'Third sound (optional)'), P('share', 'Share from the others', 0, 100, 1, 60, pct), ...grainParams],
  summary: (v) => [`${pct(num(v, 'share'))} from others`, `×${num(v, 'stretch')}`],
  async process(a, v, env: Env) {
    const srcs: Channels[] = [a.ch];
    const weights = [100 - num(v, 'share')];
    for (const k of ['b', 'c']) {
      const id = str(v, k);
      if (!id) continue;
      const o = await env.getAudio(id);
      if (!o) continue;
      let ch: Channels = a.ch.map((_, c) => o.ch[Math.min(c, o.ch.length - 1)]);
      if (o.sr !== a.sr) {
        const r = o.sr / a.sr;
        ch = ch.map((d) => {
          const out = new Float32Array(Math.floor(d.length / r));
          for (let i = 0; i < out.length; i++) out[i] = d[Math.min(d.length - 1, Math.floor(i * r))];
          return out;
        });
      }
      srcs.push(ch);
      weights.push(num(v, 'share'));
    }
    if (srcs.length < 2) throw new Error('Sausage: choose at least a second sound');
    // every source is read over its own length; the base sets the output length
    const others = srcs.length - 1;
    const w = [weights[0], ...Array.from({ length: others }, () => num(v, 'share') / others)];
    return { ch: granulate(srcs, a.sr, a.ch.length, optsFrom(v, w)), sr: a.sr };
  },
};

const recursive: ModuleDef = {
  id: 'recursive-granulation',
  tab: 'granular',
  name: 'Recursive granulation',
  blurb: 'granulate the result again, and again',
  about: 'Differs from Brassage by repeating it: successive generations. Runs brassage on the sound, then on the result, then on that result, for several generations. Each generation lowers the grain size by the Shrink factor, so recognisable material dissolves toward finer and finer dust while keeping the overall shape.',
  params: [P('gens', 'Generations', 1, 6, 1, 3), P('shrink', 'Grain shrink per generation', 0.3, 1, 0.01, 0.6, (v) => `×${v.toFixed(2)}`), ...grainParams.filter((p) => p.id !== 'stretch'), P('stretch', 'Stretch per generation', 0.5, 3, 0.05, 1, (v) => `×${v.toFixed(2)}`)],
  summary: (v) => [`${num(v, 'gens')} generations`, `grain ×${num(v, 'shrink')}`],
  process(a, v) {
    let ch = a.ch;
    for (let g = 0; g < num(v, 'gens'); g++) {
      const o = optsFrom(v, [1]);
      o.grainMs = Math.max(5, num(v, 'grain') * Math.pow(num(v, 'shrink'), g));
      o.seed = num(v, 'seed') + g * 31;
      if (ch[0].length * o.stretch > MAX_OUT * a.sr) throw new Error('Recursive granulation: result would be too long');
      ch = granulate([ch], a.sr, a.ch.length, o);
    }
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- grains of iterative sounds

/** onsets of grains in a rattle / roll / trill: peaks of a fast envelope */
export function findGrains(d: Float32Array, sr: number, sens: number, minGapMs: number): number[] {
  const att = Math.exp(-1 / (0.0015 * sr));
  const rel = Math.exp(-1 / (0.006 * sr));
  const env = new Float32Array(d.length);
  let e = 0;
  let peak = 1e-9;
  for (let i = 0; i < d.length; i++) {
    const x = Math.abs(d[i]);
    e = x > e ? att * e + (1 - att) * x : rel * e + (1 - rel) * x;
    env[i] = e;
    peak = Math.max(peak, e);
  }
  const thr = peak * (sens / 100);
  const gap = (minGapMs / 1000) * sr;
  const ons: number[] = [];
  let last = -Infinity;
  for (let i = 1; i < d.length - 1; i++) {
    if (env[i] >= thr && env[i] > env[i - 1] && env[i] >= env[i + 1] && i - last >= gap) {
      // walk back to the foot of the rise so the grain keeps its attack
      let s = i;
      while (s > 1 && env[s - 1] < env[s] && env[s] > thr * 0.3) s--;
      ons.push(s);
      last = i;
    }
  }
  return ons;
}

const grainEdit: ModuleDef = {
  id: 'grain-edit',
  tab: 'granular',
  name: 'Grain edit',
  blurb: 'rearrange the grains of a rattle or trill',
  about: 'Differs from the others by not re-cutting the sound: it finds events that are already there. For sounds made of repeated little events (rolls, rattles, trills, speech consonants, rain). Finds each grain, then reverses, omits, duplicates, shuffles, repitches or re-times them. "Sensitivity" is how soft a grain may be and still be found; Min spacing stops one grain being counted twice. Rerhythm squeezes, stretches or swings the spacing without changing the grains themselves.',
  params: [
    SEL('mode', 'Operation', 'shuffle', [['shuffle', 'shuffle the grains'], ['reverse', 'reverse each grain'], ['omit', 'omit some'], ['dup', 'duplicate some'], ['repitch', 'repitch each grain'], ['rhythm', 'rerhythm (change spacing)']]),
    P('sens', 'Sensitivity (grain threshold)', 2, 80, 1, 18, pct),
    P('gap', 'Min spacing', 3, 500, 1, 30, ms),
    P('amount', 'Amount (chance)', 0, 100, 1, 50, pct),
    P('semi', 'Pitch range (repitch)', 0, 24, 0.5, 5, (v) => `±${v} st`),
    P('scale', 'Spacing scale (rerhythm)', 0.1, 4, 0.05, 0.6, (v) => `×${v.toFixed(2)}`),
    P('swing', 'Random timing (rerhythm)', 0, 100, 1, 0, pct),
    seedP,
  ],
  summary: (v) => [str(v, 'mode'), `${num(v, 'sens')}% sens`],
  process(a, v) {
    const n = a.ch[0].length;
    const mono = new Float32Array(n);
    for (const d of a.ch) for (let i = 0; i < n; i++) mono[i] += d[i] / a.ch.length;
    const ons = findGrains(mono, a.sr, num(v, 'sens'), num(v, 'gap'));
    if (ons.length < 3) throw new Error('Grain edit: found fewer than three grains. Lower the sensitivity');
    const rand = rng(num(v, 'seed') * 101);
    const grains: { s: number; e: number }[] = ons.map((s, i) => ({ s, e: i + 1 < ons.length ? ons[i + 1] : n }));
    const take = (g: { s: number; e: number }): Channels => a.ch.map((d) => d.slice(g.s, g.e));
    const rev = (c: Channels): Channels => c.map((d) => d.slice().reverse());
    const mode = str(v, 'mode');
    const chance = num(v, 'amount') / 100;
    const resample = (c: Channels, r: number): Channels =>
      c.map((d) => {
        const m = Math.max(2, Math.floor(d.length / r));
        const o = new Float32Array(m);
        for (let i = 0; i < m; i++) {
          const p = i * r;
          const i0 = Math.floor(p);
          o[i] = d[i0] * (1 - (p - i0)) + (d[Math.min(d.length - 1, i0 + 1)]) * (p - i0);
        }
        return o;
      });
    const lead = ons[0] > 0 ? [a.ch.map((d) => d.slice(0, ons[0]))] : [];
    if (mode === 'rhythm') {
      // place each untouched grain at a new onset: gaps between onsets scaled, plus random timing
      const gap = (num(v, 'gap') / 1000) * a.sr;
      const spots: number[] = [];
      let pos = ons[0];
      for (let i = 0; i < ons.length; i++) {
        spots.push(Math.max(i ? spots[i - 1] + gap * 0.5 : 0, pos));
        const interval = (i + 1 < ons.length ? ons[i + 1] - ons[i] : 0) * num(v, 'scale');
        pos += interval * (1 + (rand() * 2 - 1) * (num(v, 'swing') / 100));
      }
      const last = grains[grains.length - 1];
      const total = Math.ceil(spots[spots.length - 1] + (last.e - last.s)) + 8;
      const out = a.ch.map(() => new Float32Array(total));
      const f = msToSamples(2, a.sr);
      grains.forEach((g, i) => {
        const len = Math.min(g.e - g.s, i + 1 < grains.length ? Math.round(Math.max(gap, (spots[i + 1] - spots[i]) * 1.5)) : g.e - g.s);
        a.ch.forEach((d, c) => {
          for (let k = 0; k < len; k++) {
            const gain = Math.min(1, (len - 1 - k) / f);
            out[c][spots[i] + k] += d[g.s + k] * gain;
          }
        });
      });
      return { ch: out, sr: a.sr };
    }
    let pieces: Channels[] = grains.map(take);
    if (mode === 'shuffle') {
      for (let i = pieces.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [pieces[i], pieces[j]] = [pieces[j], pieces[i]];
      }
    } else if (mode === 'reverse') pieces = pieces.map((p) => (rand() < chance || chance >= 1 ? rev(p) : p));
    else if (mode === 'omit') pieces = pieces.filter(() => rand() >= chance);
    else if (mode === 'dup') pieces = pieces.flatMap((p) => (rand() < chance ? [p, p] : [p]));
    else if (mode === 'repitch') pieces = pieces.map((p) => resample(p, Math.pow(2, ((rand() * 2 - 1) * num(v, 'semi')) / 12)));
    if (!pieces.length) throw new Error('Grain edit: nothing left after omitting');
    return { ch: joinChannels([...lead, ...pieces], msToSamples(2, a.sr)), sr: a.sr };
  },
};

export const GRANULAR_MODULES: ModuleDef[] = [brassage, sausage, recursive, grainEdit];
