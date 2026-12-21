/**
 * Grain engine shared by the BEAST granular ports (Granul8, Brassage, Splatter, Splutter).
 * BEASTtools v1.0 © 2011 Barreiro, Batchelor, Bumstead, Carpenter, Harker, Harrison, Oña, Tarren; GPL-3.0-or-later.
 * Modified version, rewritten for stereo and the browser: see NOTICE.md.
 */
import type { Channels } from '../types';
import { cubic } from '../util';

export type Shape = 'hanning' | 'triangle' | 'sine' | 'sibilance' | 'ramp';

export function envOf(shape: Shape, n: number): Float32Array {
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i + 0.5) / n;
    o[i] =
      shape === 'hanning' ? 0.5 - 0.5 * Math.cos(2 * Math.PI * x)
      : shape === 'triangle' ? 1 - Math.abs(2 * x - 1)
      : shape === 'sine' ? Math.sin(Math.PI * x)
      : shape === 'sibilance' ? Math.min(1, x * 25) * Math.pow(1 - x, 2.2) * 2.4
      : Math.min(1, x * 60) * (1 - x);
  }
  return o;
}

/** the "hammingN" grain shapes: N = 1 is a smooth, sinusoidal envelope, larger N is closer to a rectangle */
export function hammingEnv(n: number, k: number): Float32Array {
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i + 0.5) / n;
    o[i] = Math.pow(Math.max(0, (0.54 - 0.46 * Math.cos(2 * Math.PI * x)) / 1.0), 1 / Math.max(1, k));
  }
  return o;
}

export interface Grain {
  /** output start, samples */
  at: number;
  src: Float32Array;
  /** read position in the source, samples (fractional) */
  from: number;
  /** read speed: 1 = original pitch */
  rate: number;
  /** length in OUTPUT samples */
  len: number;
  env: Float32Array;
  gl: number;
  gr: number;
}

const envCache = new Map<string, Float32Array>();
export const cachedEnv = (key: string, n: number, make: () => Float32Array) => {
  const k = `${key}:${n}`;
  let e = envCache.get(k);
  if (!e) { e = make(); if (envCache.size > 400) envCache.clear(); envCache.set(k, e); }
  return e;
};

/** sums grains into a stereo buffer of `total` samples */
export function mixGrains(grains: Grain[], total: number): Channels {
  const L = new Float32Array(total);
  const R = new Float32Array(total);
  for (const g of grains) {
    const e = g.env;
    const n = g.len;
    const sl = g.src.length;
    for (let k = 0; k < n; k++) {
      const o = g.at + k;
      if (o < 0) continue;
      if (o >= total) break;
      const p = g.from + k * g.rate;
      if (p < 0 || p >= sl - 1) continue;
      const s = cubic(g.src, p) * e[Math.min(e.length - 1, Math.floor((k / n) * e.length))];
      L[o] += s * g.gl;
      R[o] += s * g.gr;
    }
  }
  return [L, R];
}

export const semis = (s: number) => Math.pow(2, s / 12);
