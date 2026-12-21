/**
 * BEAST tools, batch 2 (stereo ports of BEASTtools v1.0): Granul8, Brassage, Splatter, Splutter.
 * Licence and modification notice: see common.ts and NOTICE.md.
 */
import type { Channels, ModuleDef, Values } from '../types';
import { clamp, rng } from '../util';
import { BEAST_TAG, P, SEL, fetchSecond, monoOf, num, panGains, pct, peak, seedP, sound, str, stereo, ms } from './common';
import { cachedEnv, envOf, hammingEnv, mixGrains, semis } from './grains';
import type { Grain, Shape } from './grains';

const SHAPES: [string, string][] = [['hanning', 'hanning'], ['triangle', 'triangle'], ['sine', 'sine'], ['sibilance', 'sibilance'], ['ramp', 'ramp']];
const HAMMING: [string, string][] = [['1', 'hamming 1 (smooth, sinusoidal)'], ['2', 'hamming 2'], ['4', 'hamming 4'], ['8', 'hamming 8'], ['16', 'hamming 16'], ['32', 'hamming 32 (near rectangular)']];

const finish = (ch: Channels, ref: Channels): Channels => {
  const pk = peak(ch);
  const pi = peak(ref) || 1;
  const g = pk > 0.98 ? 0.95 / pk : pk > 0 && pk < pi * 0.05 ? (pi * 0.5) / pk : 1;
  return g === 1 ? ch : ch.map((d) => d.map((x) => x * g));
};

// ---------------------------------------------------------------- Granul8 and Brassage

const HARM = [0, 12, 24, 36];
const FIFTHS = [0, 7, 12, 19];
function granulate(srcs: Channels[], rangesLo: number[], rangesHi: number[], sr: number, v: Values): Channels {
  const total = Math.round(num(v, 'seconds') * sr);
  const rand = rng(num(v, 'seed') * 7919);
  const grains: Grain[] = [];
  const streamsMode = str(v, 'overlap') === 'streams';
  let t = 0;
  let gi = 0;
  while (t < total && gi++ < 60000) {
    const si = srcs.length === 1 ? 0 : Math.floor(rand() * srcs.length);
    const [l, r] = stereo(srcs[si]);
    const n = l.length;
    const lo = Math.round(rangesLo[si] * (n - 1));
    const hi = Math.max(lo + 64, Math.round(rangesHi[si] * (n - 1)));
    // pitch: smooth value + random + harmonic grid
    let st = num(v, 'pitch') + (rand() * 2 - 1) * num(v, 'pitchRand');
    const grid = str(v, 'grid');
    if (grid !== 'none' && num(v, 'harm') > 0) {
      const set = (grid === 'octaves' ? HARM : FIFTHS).slice(0, num(v, 'harm') + 1);
      st += set[Math.floor(rand() * set.length)];
    }
    const rate = semis(st);
    const durMs = Math.max(2, num(v, 'dur') * (1 + (rand() * 2 - 1) * (num(v, 'durRand') / 100)));
    const len = Math.max(16, Math.round((durMs / 1000) * sr));
    const srcLen = Math.min(hi - lo, Math.round(len * rate));
    // position: fixed + LFO scan + splat
    let pos = num(v, 'position') / 100;
    if (num(v, 'lfoDepth') > 0) {
      const ph = (t / sr) * num(v, 'lfoRate');
      const lfo = str(v, 'lfo') === 'sine' ? 0.5 + 0.5 * Math.sin(2 * Math.PI * ph) : ph - Math.floor(ph);
      pos = pos * (1 - num(v, 'lfoDepth') / 100) + lfo * (num(v, 'lfoDepth') / 100);
    }
    if (rand() * 100 < num(v, 'splat')) pos = rand();
    const from = lo + clamp(pos, 0, 1) * Math.max(0, hi - lo - srcLen);
    // pan
    const width = num(v, 'width') / 100;
    let pan = (rand() * 2 - 1) * width;
    let srcCh = l;
    if (str(v, 'preserve') === 'yes' && r !== l) {
      const left = rand() < 0.5;
      srcCh = left ? l : r;
      pan = (left ? -1 : 1) * Math.abs(pan) * 0.5 - (left ? 0 : 0) + (left ? -0.2 : 0.2) * width;
    } else if (r !== l) {
      srcCh = rand() < 0.5 ? l : r;
    }
    const [gl, gr] = panGains(pan);
    const env = cachedEnv(`g8:${str(v, 'shape')}`, len, () => envOf(str(v, 'shape') as Shape, len));
    grains.push({ at: t, src: srcCh, from, rate, len, env, gl, gr });
    // timing
    if (streamsMode) {
      t += Math.max(8, Math.round(len / Math.max(1, num(v, 'streams')) + (num(v, 'gap') / 1000) * sr));
    } else {
      const per = sr / Math.max(0.5, num(v, 'rateHz'));
      t += Math.max(8, Math.round(per * (1 + (rand() * 2 - 1) * (num(v, 'rateRand') / 100)) + (num(v, 'gap') / 1000) * sr));
    }
  }
  const overlap = streamsMode ? num(v, 'streams') : Math.max(1, (num(v, 'dur') / 1000) * num(v, 'rateHz'));
  const out = mixGrains(grains, total);
  const k = 1 / Math.sqrt(Math.max(1, overlap));
  return out.map((d) => d.map((x) => x * k));
}

const COMMON_GRAN = [
  P('seconds', 'Length of the grain stream', 1, 120, 0.5, 10, (x) => `${x} s`),
  SEL('overlap', 'Grain timing', 'rate', [['rate', 'trigger rate'], ['streams', 'overlap mode: number of grain streams']]),
  P('rateHz', 'Grain trigger rate', 0.5, 200, 0.5, 20, (x) => `${x} Hz`),
  P('rateRand', 'Trigger rate: random', 0, 100, 1, 20, pct),
  P('streams', 'Overlap mode: number of grain streams', 1, 24, 1, 4),
  P('gap', 'Inter-grain delay', 0, 1000, 1, 0, ms),
  P('dur', 'Grain duration', 5, 1500, 1, 120, ms),
  P('durRand', 'Grain duration: random', 0, 100, 1, 25, pct),
  SEL('shape', 'Grain shape', 'hanning', SHAPES),
  P('position', 'Position in the play range', 0, 100, 0.1, 30, pct),
  P('splat', 'SPLAT! (random position share)', 0, 100, 1, 0, pct),
  SEL('lfo', 'LFO scan shape', 'ramp', [['ramp', 'ramp (forward only)'], ['sine', 'sine (forward and reverse)']]),
  P('lfoRate', 'LFO scan speed', 0.01, 20, 0.01, 0.2, (x) => `${x} Hz`),
  P('lfoDepth', 'LFO scan depth', 0, 100, 1, 0, pct),
  P('pitch', 'Pitch', -36, 36, 0.01, 0, (x) => `${x > 0 ? '+' : ''}${x} st`),
  P('pitchRand', 'Pitch: random', 0, 24, 0.05, 0, (x) => `±${x} st`),
  SEL('grid', 'Harmonisation grid', 'none', [['none', 'none'], ['octaves', 'octaves'], ['fifths', 'fifths']]),
  P('harm', 'Number of harmonics', 0, 3, 1, 0),
  P('width', 'Pan width', 0, 100, 1, 100, pct),
  SEL('preserve', 'Preserve stereo', 'no', [['no', 'no'], ['yes', 'yes: left grains left, right grains right']]),
  seedP,
];

const granul8: ModuleDef = {
  id: 'beast-granul8',
  tab: 'beast',
  name: `${BEAST_TAG}Granul8`,
  blurb: 'a grain stream from this sound',
  about: 'BEASTtools Granul8, in stereo. Builds a stream of grains from the sound: you set the play range (the part of the sound the grains may come from), how often grains are triggered (with random) or how many overlapping streams there are, their duration, shape, position (with an LFO that scans through the range as a ramp or a sine, and SPLAT! for random positions), pitch (with random, and a harmonisation grid of octaves or fifths), and the pan width (a narrow pan keeps grains near the centre, wide spreads them across the stereo field). With "Preserve stereo", grains from the left channel go left and grains from the right channel go right. The result replaces the sound with the stream, of the length you choose.',
  params: [P('lo', 'Play range: from', 0, 99, 0.1, 0, pct), P('hi', 'Play range: to', 1, 100, 0.1, 100, pct), ...COMMON_GRAN],
  summary: (v) => [`${num(v, 'rateHz')} Hz · ${ms(num(v, 'dur'))}`, `pos ${pct(num(v, 'position'))}`],
  process(a, v) {
    const lo = num(v, 'lo') / 100;
    const hi = Math.max(lo + 0.005, num(v, 'hi') / 100);
    return { ch: finish(granulate([a.ch], [lo], [hi], a.sr, v), a.ch), sr: a.sr };
  },
};

const brassage: ModuleDef = {
  id: 'beast-brassage',
  tab: 'beast',
  name: `${BEAST_TAG}Brassage`,
  blurb: 'a grain stream from up to four sounds',
  about: 'BEASTtools Brassage: the same grain stream as Granul8, but drawing on up to four sounds at once (A is this sound, B, C and D are optional). Each sound has its own play range, so the position slider and the LFO can be focused on a particular part of each one; each grain picks one of the sounds at random. All the other controls are as in Granul8.',
  params: [
    sound('b', 'Sound B (optional)'), sound('c', 'Sound C (optional)'), sound('d', 'Sound D (optional)'),
    P('loA', 'Range A: from', 0, 99, 0.1, 0, pct), P('hiA', 'Range A: to', 1, 100, 0.1, 100, pct),
    P('loB', 'Range B: from', 0, 99, 0.1, 0, pct), P('hiB', 'Range B: to', 1, 100, 0.1, 100, pct),
    P('loC', 'Range C: from', 0, 99, 0.1, 0, pct), P('hiC', 'Range C: to', 1, 100, 0.1, 100, pct),
    P('loD', 'Range D: from', 0, 99, 0.1, 0, pct), P('hiD', 'Range D: to', 1, 100, 0.1, 100, pct),
    ...COMMON_GRAN,
  ],
  summary: (v) => [`${[true, !!str(v, 'b'), !!str(v, 'c'), !!str(v, 'd')].filter(Boolean).length} sounds`, `${num(v, 'rateHz')} Hz · ${ms(num(v, 'dur'))}`],
  async process(a, v, env) {
    const srcs: Channels[] = [a.ch];
    const ranges: [number, number][] = [[num(v, 'loA') / 100, Math.max(num(v, 'loA') / 100 + 0.005, num(v, 'hiA') / 100)]];
    for (const k of ['b', 'c', 'd']) {
      if (!str(v, k)) continue;
      srcs.push(await fetchSecond(a, v, env.getAudio, k, 'Brassage'));
      const K = k.toUpperCase();
      ranges.push([num(v, `lo${K}`) / 100, Math.max(num(v, `lo${K}`) / 100 + 0.005, num(v, `hi${K}`) / 100)]);
    }
    return { ch: finish(granulate(srcs, ranges.map((r) => r[0]), ranges.map((r) => r[1]), a.sr, v), a.ch), sr: a.sr };
  },
};

// ---------------------------------------------------------------- Splatter

const FRAC: [string, string][] = [['1', '1'], ['0.5', '1/2'], ['0.3333', '1/3']];
const side = (c: 'l' | 'r', name: string, d: { step: number; len: number; tr: number; vary: number; n: number; off: number; dir: string; seq: string }) => [
  P(`${c}Step`, `${name}: step through soundfile`, 0, 300, 0.5, d.step, (x) => `${x}% of a grain`),
  P(`${c}Vary`, `${name}: vary grain gap`, 0, 100, 1, d.vary, pct),
  P(`${c}Len`, `${name}: grain length`, 5, 1500, 1, d.len, ms),
  P(`${c}Tr`, `${name}: transposition`, -24, 24, 0.1, d.tr, (x) => `${x > 0 ? '+' : ''}${x} st`),
  P(`${c}N`, `${name}: number of channels`, 1, 8, 1, d.n),
  P(`${c}Off`, `${name}: offset`, 0, 8, 1, d.off),
  SEL(`${c}Dir`, `${name}: direction`, d.dir, [['cw', 'clockwise'], ['acw', 'anticlockwise']]),
  SEL(`${c}Seq`, `${name}: spatial sequence`, d.seq, [['circles', 'circles'], ['random', 'random']]),
];

function splatterSide(src: Float32Array, c: 'l' | 'r', v: Values, sr: number, total: number, rand: () => number, lo: number, hi: number, shadows: { delay: number; ratio: number }[]): Grain[] {
  const grains: Grain[] = [];
  const n = src.length;
  const a0 = Math.round(lo * (n - 1));
  const b0 = Math.max(a0 + 64, Math.round(hi * (n - 1)));
  const k = Number(str(v, 'shape'));
  const len = Math.max(16, Math.round((num(v, `${c}Len`) / 1000) * sr));
  const rate = semis(num(v, `${c}Tr`));
  const srcLen = Math.round(len * rate);
  const env = cachedEnv(`sp:${k}`, len, () => hammingEnv(len, k));
  const N = num(v, `${c}N`);
  const off = num(v, `${c}Off`);
  const dirSign = str(v, `${c}Dir`) === 'cw' ? 1 : -1;
  const stepSamples = (num(v, `${c}Step`) / 100) * len;
  let pos = a0;
  let t = 0;
  let idx = 0;
  let guard = 0;
  const speakerPan = (sp: number) => -1 + (2 * (((sp % 8) + 8) % 8)) / 7;
  while (t < total && guard++ < 50000) {
    const slot = str(v, `${c}Seq`) === 'random' ? Math.floor(rand() * N) : ((idx * dirSign) % N + N) % N;
    const [gl, gr] = panGains(speakerPan(off + slot));
    const from = a0 + ((pos - a0) % Math.max(1, b0 - a0 - srcLen));
    grains.push({ at: t, src, from, rate, len, env, gl, gr });
    shadows.forEach((s, si) => {
      const next = str(v, `${c}Seq`) === 'random' ? Math.floor(rand() * N) : (((idx + (si + 1) * dirSign) % N) + N) % N;
      const [sl, sr2] = panGains(speakerPan(off + next));
      grains.push({ at: t + Math.round(s.delay * len * s.ratio) , src, from, rate, len, env, gl: sl * 0.6, gr: sr2 * 0.6 });
    });
    t += Math.max(8, Math.round(len * (1 + rand() * (num(v, `${c}Vary`) / 100) * 2)));
    pos += stepSamples;
    idx++;
  }
  return grains;
}

const splatter: ModuleDef = {
  id: 'beast-splatter',
  tab: 'beast',
  name: `${BEAST_TAG}Splatter`,
  blurb: 'stereo granulation with spatial sequencing and shadows',
  about: 'BEASTtools Splatter, in stereo. The left and right channels are granulated separately (linked, or each with its own settings). Grains are taken from a fixed or moving portion of the sound: "step through soundfile" moves the read position forward by a share of a grain each time, "vary grain gap" adds random spacing, and each side has its own grain length and transposition. The grains are sent in turn to a row of eight positions across the stereo field, either in circles (clockwise or anticlockwise) or at random; "number of channels" and "offset" use fewer positions and place them within the row. SHADOWS adds one or two delayed copies of each grain in the following positions (at a delay of 1, 1/2 or 1/3 of the grain length) for different spatial effects and regular pulses. The grain envelope is a "hamming" shape from smooth to near rectangular.',
  params: [
    P('seconds', 'Length', 1, 120, 0.5, 10, (x) => `${x} s`),
    SEL('link', 'Stereo link', 'no', [['no', 'independent left and right'], ['yes', 'right copies left']]),
    P('lo', 'Selection start', 0, 99, 0.1, 0, pct), P('hi', 'Selection end', 1, 100, 0.1, 100, pct),
    SEL('shape', 'Window shape', '2', HAMMING),
    ...side('l', 'Left', { step: 100, len: 120, tr: 0, vary: 10, n: 4, off: 0, dir: 'cw', seq: 'circles' }),
    ...side('r', 'Right', { step: 100, len: 120, tr: 0, vary: 10, n: 4, off: 4, dir: 'acw', seq: 'circles' }),
    P('shadows', 'Shadows (delayed copies)', 0, 2, 1, 0),
    SEL('shadowRatio', 'Shadow delay (of grain length)', '0.5', FRAC),
    P('shadowFine', 'Shadow delay: fine', 0.2, 3, 0.05, 1, (x) => `×${x.toFixed(2)}`),
    SEL('randoms', 'Randoms', 'on', [['on', 'on'], ['off', 'off']]),
    seedP,
  ],
  summary: (v) => [`${num(v, 'lN')}+${num(v, 'rN')} channels`, `shadows ${num(v, 'shadows')}`],
  process(a, v) {
    const sr = a.sr;
    const [l, r] = stereo(a.ch);
    const total = Math.round(num(v, 'seconds') * sr);
    const rand = str(v, 'randoms') === 'on' ? rng(num(v, 'seed') * 101) : () => 0.5;
    const lo = num(v, 'lo') / 100;
    const hi = Math.max(lo + 0.005, num(v, 'hi') / 100);
    const sh = Array.from({ length: num(v, 'shadows') }, (_, i) => ({ delay: (i + 1) * num(v, 'shadowFine'), ratio: Number(str(v, 'shadowRatio')) }));
    const vr: Values = str(v, 'link') === 'yes' ? { ...v, rStep: num(v, 'lStep'), rVary: num(v, 'lVary'), rLen: num(v, 'lLen'), rTr: num(v, 'lTr'), rN: num(v, 'lN'), rSeq: str(v, 'lSeq') } : v;
    const gl = splatterSide(l, 'l', v, sr, total, rand, lo, hi, sh);
    const gr = splatterSide(r, 'r', vr, sr, total, rand, lo, hi, sh);
    const out = mixGrains([...gl, ...gr], total);
    return { ch: finish(out.map((d) => d.map((x) => x * 0.7)), a.ch), sr };
  },
};

// ---------------------------------------------------------------- Splutter

const splutter: ModuleDef = {
  id: 'beast-splutter',
  tab: 'beast',
  name: `${BEAST_TAG}Splutter`,
  blurb: 'grains placed in space by the loudness of the sound',
  about: 'BEASTtools Splutter, in stereo. The sound is rebuilt from grains triggered at a regular interval (with random options), and every grain is placed across the stereo field according to how loud the sound is at that moment: quiet parts rest at the "resting position", louder parts move away from it by an amount set by Sensitivity, above a low-threshold offset. The resting position can be fixed, changed every N triggers, or random for every grain. Grain length, inter-grain delay and shape (hamming 1 smooth to hamming 32 near rectangular) are variable, each with a random option. "Amp follow" makes the grain length follow the loudness.',
  params: [
    SEL('interval', 'Trigger interval (self-clocking)', '50', [['1', '1 ms'], ['10', '10 ms'], ['20', '20 ms'], ['50', '50 ms'], ['100', '100 ms'], ['200', '200 ms'], ['300', '300 ms']]),
    P('trigRand', 'Trigger rate: random', 0, 100, 1, 0, pct),
    P('grain', 'Grain length', 5, 1000, 1, 90, ms),
    P('grainRand', 'Grain length: random', 0, 100, 1, 0, pct),
    P('ampFollow', 'Amp follow (grain length follows loudness)', 0, 100, 1, 0, pct),
    P('delay', 'Inter-grain delay', 0, 500, 1, 0, ms),
    SEL('shape', 'Grain shape', '2', HAMMING),
    P('sens', 'Sensitivity (range of spatialisation)', 0, 100, 1, 60, pct),
    P('thresh', 'Low threshold offset', 0, 100, 1, 5, pct),
    SEL('rest', 'Resting position', 'fixed', [['fixed', 'fixed'], ['variable', 'variable: changes every N triggers'], ['random', 'random for every grain']]),
    P('restPos', 'Resting position (fixed)', -100, 100, 1, -60, (x) => (x === 0 ? 'centre' : x < 0 ? `${-x}% left` : `${x}% right`)),
    P('everyN', 'Every N triggers', 1, 200, 1, 12),
    seedP,
  ],
  summary: (v) => [`${str(v, 'interval')} ms · ${ms(num(v, 'grain'))}`, `sens ${pct(num(v, 'sens'))}`],
  process(a, v) {
    const sr = a.sr;
    const x = stereo(a.ch);
    const m = monoOf(x);
    const n = m.length;
    const rand = rng(num(v, 'seed') * 313);
    const k = Number(str(v, 'shape'));
    let pk = 1e-9;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(m[i]));
    const interval = Number(str(v, 'interval'));
    const grains: Grain[] = [];
    let t = 0;
    let trig = 0;
    let rest = num(v, 'restPos') / 100;
    while (t < n && trig < 200000) {
      // loudness around this moment
      const w = Math.round(0.01 * sr);
      let e = 0;
      for (let j = Math.max(0, t - w); j < Math.min(n, t + w); j++) e += m[j] * m[j];
      const amp = Math.sqrt(e / (2 * w)) / pk;
      const above = clamp((amp - num(v, 'thresh') / 100) / Math.max(0.01, 1 - num(v, 'thresh') / 100), 0, 1);
      if (str(v, 'rest') === 'random') rest = rand() * 2 - 1;
      else if (str(v, 'rest') === 'variable' && trig % num(v, 'everyN') === 0) rest = rand() * 2 - 1;
      const dir = rest > 0 ? -1 : 1; // loud parts travel towards the opposite side
      const pan = clamp(rest + dir * above * (num(v, 'sens') / 100) * 2, -1, 1);
      let lenMs = num(v, 'grain') * (1 + (rand() * 2 - 1) * (num(v, 'grainRand') / 100));
      lenMs *= 1 + (num(v, 'ampFollow') / 100) * (above * 2 - 1);
      const len = Math.max(16, Math.round((Math.max(2, lenMs) / 1000) * sr));
      const [gl, gr] = panGains(pan);
      const env = cachedEnv(`su:${k}`, len, () => hammingEnv(len, k));
      grains.push({ at: t, src: m, from: t, rate: 1, len, env, gl, gr });
      const base = (interval / 1000) * sr * (1 + (rand() * 2 - 1) * (num(v, 'trigRand') / 100));
      t += Math.max(8, Math.round(base + (num(v, 'delay') / 1000) * sr));
      trig++;
    }
    const overlap = Math.max(1, (num(v, 'grain') / interval));
    const out = mixGrains(grains, n).map((d) => d.map((s) => s / Math.sqrt(overlap)));
    return { ch: finish(out, a.ch), sr };
  },
};

export const BEAST2_MODULES: ModuleDef[] = [granul8, brassage, splatter, splutter];
