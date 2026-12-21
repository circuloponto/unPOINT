/**
 * Shared helpers for the ports of BEASTtools v1.0 (© 2011 Daniel Barreiro, Pete Batchelor, Eric Bumstead, James Carpenter,
 * Alex Harker, Jonty Harrison, Erik Oña, Chris Tarren; GPL-3.0-or-later). This is a modified version: the originals are
 * Max/MSP patches for 2- and 8-channel work, rewritten here for stereo and the browser. See NOTICE.md.
 */
import { P, SEL } from '../spectral';
import type { Audio, Channels, SoundParam, Values } from '../types';
import { clamp, cubic, rng } from '../util';

export { P, SEL };
export const num = (v: Values, k: string) => v[k] as number;
export const str = (v: Values, k: string) => v[k] as string;
export const ms = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${Math.round(x)} ms`);
export const hz = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(1)} kHz` : `${Math.round(x)} Hz`);
export const pct = (x: number) => `${Math.round(x)}%`;
export const db = (x: number) => `${x > 0 ? '+' : ''}${x} dB`;
export const BEAST_TAG = 'BEAST · ';
export const seedP = P('seed', 'Seed', 1, 999, 1, 7);
export const sound = (id: string, label: string): SoundParam => ({ kind: 'sound', id, label, def: '' });

/** channels as exactly two (mono is duplicated, more than two are cut) */
export const stereo = (ch: Channels): [Float32Array, Float32Array] => [ch[0], ch[ch.length > 1 ? 1 : 0]];

export const monoOf = (ch: Channels): Float32Array => {
  if (ch.length === 1) return ch[0];
  const o = new Float32Array(ch[0].length);
  for (const d of ch) for (let i = 0; i < o.length; i++) o[i] += d[i] / ch.length;
  return o;
};

export const peak = (ch: Channels) => {
  let m = 0;
  for (const d of ch) for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i]));
  return m;
};

/** another library sound at this sound's sample rate, with at least one channel */
export async function fetchSecond(a: Audio, v: Values, getAudio: (id: string) => Promise<Audio | null>, key: string, name: string): Promise<Channels> {
  const id = str(v, key);
  const b = id ? await getAudio(id) : null;
  if (!b) throw new Error(`${name}: choose the second sound`);
  const r = b.sr / a.sr;
  return b.ch.map((d) => {
    if (r === 1) return d;
    const o = new Float32Array(Math.floor(d.length / r));
    for (let i = 0; i < o.length; i++) o[i] = cubic(d, i * r);
    return o;
  });
}

/** equal-power pan gains for a position in -1 (left) .. +1 (right) */
export const panGains = (x: number): [number, number] => {
  const t = ((clamp(x, -1, 1) + 1) * Math.PI) / 4;
  return [Math.cos(t), Math.sin(t)];
};

/**
 * A control curve that jumps to a new random value in [lo, hi] every `everyMs` and glides to it with a one-pole smoother
 * of `smoothMs` (the BEAST "random every / smooth" pair).
 */
export function randomCurve(n: number, sr: number, everyMs: number, smoothMs: number, lo: number, hi: number, seed: number): Float32Array {
  const rand = rng(seed);
  const every = Math.max(1, Math.round((everyMs / 1000) * sr));
  const k = smoothMs <= 0 ? 1 : 1 - Math.exp(-1 / ((smoothMs / 1000) * sr));
  const o = new Float32Array(n);
  let target = lo + rand() * (hi - lo);
  let y = target;
  for (let i = 0; i < n; i++) {
    if (i % every === 0) target = lo + rand() * (hi - lo);
    y += k * (target - y);
    o[i] = y;
  }
  return o;
}

// ---------------------------------------------------------------- RBJ biquads, time-varying

export type FilterKind = 'lp' | 'hp' | 'bp' | 'br' | 'peak';
export interface Coef { b0: number; b1: number; b2: number; a1: number; a2: number }

export function biquad(kind: FilterKind, fc: number, q: number, sr: number, gainDb = 0): Coef {
  const w0 = (2 * Math.PI * clamp(fc, 20, sr * 0.45)) / sr;
  const cs = Math.cos(w0);
  const al = Math.sin(w0) / (2 * Math.max(0.1, q));
  let b0 = 1; let b1 = 0; let b2 = 0; const a0 = 1 + al; const a1 = -2 * cs; const a2 = 1 - al;
  if (kind === 'lp') { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; }
  else if (kind === 'hp') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; }
  else if (kind === 'bp') { b0 = al; b1 = 0; b2 = -al; }
  else if (kind === 'br') { b0 = 1; b1 = -2 * cs; b2 = 1; }
  else {
    const A = Math.pow(10, gainDb / 40);
    const pa0 = 1 + al / A;
    return { b0: (1 + al * A) / pa0, b1: (-2 * cs) / pa0, b2: (1 - al * A) / pa0, a1: (-2 * cs) / pa0, a2: (1 - al / A) / pa0 };
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** runs a biquad whose coefficients are re-chosen every 32 samples by `at(i)` */
export function filterTV(x: Float32Array, at: (i: number) => Coef, y = new Float32Array(x.length)): Float32Array {
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  let c = at(0);
  for (let i = 0; i < x.length; i++) {
    if ((i & 31) === 0) c = at(i);
    const xi = x[i];
    const o = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = xi; y2 = y1; y1 = o;
    y[i] = o;
  }
  return y;
}
