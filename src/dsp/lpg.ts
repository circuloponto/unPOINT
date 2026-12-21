/**
 * Low pass gate: a struck, organic envelope. A control signal opens a low-pass filter and a VCA together, so every hit
 * is bright and loud at the start and goes dull and quiet as it dies, like a struck object.
 * The "vactrol" response models a lamp and a light sensor: slow-ish to light up, and a fall in two stages (a fast drop
 * then a long, lingering tail) with a little memory of earlier hits. "Natural" is a fast, clean exponential with no
 * lamp memory. Turns any continuous sound into a series of struck objects: a quick way to make attack phases.
 */
import { findGrains } from './granular';
import { P, SEL, rmsOf } from './spectral';
import type { Channels, ModuleDef, Values } from './types';
import { clamp, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;
const ms = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${Math.round(x)} ms`);
const hzF = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(1)} kHz` : `${Math.round(x)} Hz`);
const pct = (x: number) => `${Math.round(x)}%`;

/** where the strikes fall, in samples with a strength each */
function strikes(mono: Float32Array, sr: number, v: Values): { at: number; s: number }[] {
  const n = mono.length;
  const rand = rng(num(v, 'seed') * 9973);
  const out: { at: number; s: number }[] = [];
  const mode = str(v, 'trig');
  const vel = num(v, 'vel') / 100;
  const hit = (at: number) => { if (at >= 0 && at < n) out.push({ at, s: 1 - vel * rand() * 0.8 }); };
  if (mode === 'onsets') {
    for (const o of findGrains(mono, sr, num(v, 'sens'), 25)) hit(o);
  } else if (mode === 'random') {
    let t = 0;
    while (t < n) { t += Math.round((-Math.log(1 - rand() * 0.999) / num(v, 'rate')) * sr); hit(t); }
  } else if (mode === 'euclid') {
    const steps = num(v, 'steps');
    const hits = Math.min(steps, num(v, 'hits'));
    const stepN = sr / num(v, 'rate');
    for (let b = 0; b * steps * stepN < n; b++) {
      for (let i = 0; i < hits; i++) {
        const step = Math.floor((i * steps) / hits);
        const swing = step % 2 ? (num(v, 'swing') / 100) * stepN * 0.5 : 0;
        hit(Math.round((b * steps + step) * stepN + swing + (rand() * 2 - 1) * 0.004 * sr * (num(v, 'jitter') / 100)));
      }
    }
  } else {
    const per = sr / num(v, 'rate');
    for (let t = 0; t < n; t += per) hit(Math.round(t + (rand() * 2 - 1) * per * 0.3 * (num(v, 'jitter') / 100)));
  }
  return out.sort((a, b) => a.at - b.at);
}

const lowPassGate: ModuleDef = {
  id: 'low-pass-gate',
  tab: 'dynamics',
  name: 'Low pass gate',
  blurb: 'turn a continuous sound into struck objects',
  about:
    'A filter and a volume control that open together on every strike and close by themselves: each hit starts bright and loud and goes dull and quiet as it decays, like a plucked or hit object. Feed it a drone, noise or a held sound and you get a series of struck events, each with its own natural decay. "Strike" decides where the hits fall (a steady pulse, a rhythm, random times, or the sound\'s own onsets). "Damp" sets how long each rings, from a short muted tick to a long ring. "Vactrol" mimics the lamp-and-sensor response of the Optomix and Buchla 292 (a soft attack and a two-stage, lingering fall); "Natural" is a faster, cleaner response with no lamp memory. Commit the result and mark it as an attack in Classify to use it in Compose.',
  params: [
    SEL('trig', 'Strike', 'pulse', [['pulse', 'steady pulse'], ['euclid', 'rhythm (hits spread over steps)'], ['random', 'random times'], ['onsets', 'the sound\'s own onsets']]),
    P('rate', 'Strikes per second / step rate', 0.2, 40, 0.1, 3, (x) => `${x}/s`),
    P('steps', 'Steps (rhythm)', 2, 32, 1, 8), P('hits', 'Hits (rhythm)', 1, 32, 1, 5), P('swing', 'Swing (rhythm)', 0, 60, 1, 0, pct),
    P('sens', 'Sensitivity (onsets)', 2, 80, 1, 25, pct), P('jitter', 'Timing looseness', 0, 100, 1, 15, pct),
    P('vel', 'Strike strength variation', 0, 100, 1, 40, pct),
    SEL('resp', 'Response', 'vactrol', [['vactrol', 'vactrol (lamp: soft attack, lingering tail)'], ['natural', 'natural (fast, clean)']]),
    SEL('mode', 'Gate acts on', 'both', [['both', 'filter and volume (a true low pass gate)'], ['lp', 'filter only'], ['vca', 'volume only']]),
    P('damp', 'Damp (how long each rings)', 10, 4000, 5, 450, ms),
    P('attack', 'Attack', 0.2, 40, 0.1, 3, ms),
    P('memory', 'Lamp memory (tail of the fall)', 0, 100, 1, 45, pct),
    P('fmin', 'Closed cutoff', 30, 2000, 5, 80, hzF), P('fmax', 'Open cutoff', 800, 20000, 50, 9000, hzF),
    P('bleed', 'Level between strikes', 0, 40, 1, 0, pct),
    P('seed', 'Seed', 1, 999, 1, 5),
  ],
  summary: (v) => [str(v, 'trig') === 'onsets' ? 'on onsets' : str(v, 'trig'), `${str(v, 'resp')} · ${ms(num(v, 'damp'))}`],
  process(a, v) {
    const sr = a.sr;
    const n = a.ch[0].length;
    const mono = a.ch.length > 1 ? a.ch[0].map((x, i) => (x + a.ch[1][i]) / 2) : a.ch[0];
    const hits = strikes(mono, sr, v);
    if (!hits.length) throw new Error('Low pass gate: no strikes found; raise the rate or lower the onset sensitivity');
    // control signal, shared by all channels
    const vactrol = str(v, 'resp') === 'vactrol';
    const damp = num(v, 'damp') / 1000;
    const tFast = Math.max(0.004, damp * (vactrol ? 0.22 : 0.6));
    const tSlow = Math.max(0.01, damp * (vactrol ? 1.6 : 0.6));
    const mem = vactrol ? num(v, 'memory') / 100 : 0;
    const dF = Math.exp(-1 / (tFast * sr));
    const dS = Math.exp(-1 / (tSlow * sr));
    const aA = 1 - Math.exp(-1 / (Math.max(0.0002, (num(v, 'attack') / 1000) * (vactrol ? 1 : 0.4)) * sr));
    const bleed = num(v, 'bleed') / 100;
    const ctl = new Float32Array(n);
    let f = 0; let w = 0; let c = 0; let h = 0;
    for (let i = 0; i < n; i++) {
      while (h < hits.length && hits[h].at <= i) {
        f = Math.max(f, hits[h].s);
        w = Math.min(1.4, w + hits[h].s * mem * 0.7);
        h++;
      }
      f *= dF; w *= dS;
      const target = clamp(f * (1 - mem * 0.35) + w, 0, 1) + bleed;
      c += aA * (Math.min(1, target) - c);
      ctl[i] = c;
    }
    const lo = Math.log(num(v, 'fmin'));
    const hi = Math.log(Math.max(num(v, 'fmax'), num(v, 'fmin') * 1.5));
    const mode = str(v, 'mode');
    const ch: Channels = a.ch.map((d) => {
      const o = new Float32Array(n);
      let y1 = 0; let y2 = 0;
      for (let i = 0; i < n; i++) {
        const k = ctl[i];
        let x = d[i];
        if (mode !== 'vca') {
          const fc = Math.exp(lo + (hi - lo) * Math.pow(k, 0.8));
          const g = 1 - Math.exp((-2 * Math.PI * Math.min(fc, sr * 0.45)) / sr);
          y1 += g * (x - y1);
          y2 += g * (y1 - y2);
          x = y2;
        }
        o[i] = mode === 'lp' ? x : x * Math.pow(k, 1.25);
      }
      return o;
    });
    // match the loudness of the input's loudest stretch, so strikes are not suddenly quiet
    let pi = 1e-9; let po = 1e-9;
    for (let c2 = 0; c2 < ch.length; c2++) for (let i = 0; i < n; i++) { pi = Math.max(pi, Math.abs(a.ch[c2][i])); po = Math.max(po, Math.abs(ch[c2][i])); }
    const g = Math.min(8, (pi * 0.9) / po);
    const r = rmsOf(ch[0]);
    return { ch: ch.map((d) => (r > 0 ? d.map((x) => x * g) : d)), sr };
  },
};

export const LPG_MODULES: ModuleDef[] = [lowPassGate];
