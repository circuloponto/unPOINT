/**
 * Weather for Clatter: one shared, smoothly moving noise that many settings read, so density, loudness, closeness
 * and length change together, as if from one cause. It only moves the Form's axes; it never overwrites a slider.
 */
import { NEUTRAL } from './form';
import type { Axes, Axis } from './form';
import type { Noise } from '../dsp/noise';

export type WeatherKind = 'off' | 'calm' | 'restless' | 'stormy';
export type WeatherOn = Exclude<WeatherKind, 'off'>;

/** speed: noise steps per second. depth: how far axes move. hush: how completely it can fall silent. warp: turbulence */
export const WEATHER = {
  calm:     { speed: 0.05, depth: 0.5, layers: 1, hush: 0,   warp: 0 },
  restless: { speed: 0.2,  depth: 0.8, layers: 3, hush: 0.5, warp: 0 },
  stormy:   { speed: 0.6,  depth: 1,   layers: 4, hush: 1,   warp: 3 },
} as const;

/** [place in the noise, direction]. High energy = dense, loud, processed; and short, close, dry */
const MOVES: Partial<Record<Axis, [number, 1 | -1]>> = {
  density: [0, 1], level: [0.1, 1], processing: [0.25, 1], noise: [0.4, 1],
  grain: [0.55, -1], space: [0.7, -1], register: [0.9, 1],
};
/** Metastable already moves density, register, grain and processing */
const WITH_NETWORK: Axis[] = ['level', 'noise', 'space'];

/** 0..1 at weather time `t`. together 0..1: 1 = everything reads the same place */
export function weatherAt(n: Noise, kind: WeatherOn, t: number, place: number, together: number): number {
  const w = WEATHER[kind];
  const x = w.warp ? t + n.layered(t * 0.3, 40.37, 2) * w.warp : t;
  return n.unit(x, 0.37 + place * (1 - together) * 6, w.layers);
}

export function addWeather(base: Axes | null, n: Noise, kind: WeatherOn, t: number, together: number, network: boolean): Axes {
  const a = { ...(base ?? NEUTRAL) };
  for (const [k, move] of Object.entries(MOVES) as [Axis, [number, 1 | -1]][]) {
    if (network && !WITH_NETWORK.includes(k)) continue;
    const v = weatherAt(n, kind, t, move[0], together) * 2 - 1;
    a[k] = Math.min(1, Math.max(0, a[k] + 0.5 * WEATHER[kind].depth * move[1] * v));
  }
  return a;
}

/** 0..1 multiplier for the trigger rate: lets the quietest moments become real silence */
export function hush(n: Noise, kind: WeatherOn, t: number, together: number): number {
  const v = Math.min(1, Math.max(0, (weatherAt(n, kind, t, 0, together) - 0.15) / 0.2));
  return 1 - WEATHER[kind].hush * (1 - v * v * (3 - 2 * v));
}

/** the shared current's own clock: noise steps per second (it runs whether the weather is on or not) */
export const CURRENT_SPEED = 0.3;

/** a path carried by the shared current. startT: current time when the sound begins; sweep: how much current time
 *  passes while it sounds; lane: a small offset per sound, so neighbors move alike but not identically.
 *  x is the side (-1..1), u the distance (0 near, 1 far), as in Clatter's other paths */
export function currentPath(n: Noise, startT: number, sweep: number, lane: number, len: number): { x: Float32Array; u: Float32Array } {
  const x = new Float32Array(len);
  const u = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = startT + (sweep * i) / Math.max(1, len - 1);
    x[i] = Math.max(-1, Math.min(1, n.layered(t, 200.37 + lane, 2) * 2.6));
    u[i] = n.unit(t, 300.37 + lane, 2);
  }
  return { x, u };
}
