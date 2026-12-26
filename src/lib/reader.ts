/**
 * Slow reading: where a slow playhead is in one file and how it moves. Pure: no audio here. The grains that make
 * it heard are scheduled by SlowReader (src/screens/transform/slowReader.ts).
 */

/** reading speed: 1 = normal, 0.01..1, shown as ×0.08 */
export const SPEED_MIN = 0.01;
export const SPEED_MAX = 1;
export const SPEED_DEFAULT = 0.08;
/** slider 0..100 ↔ speed, logarithmic */
export const speedOf = (v: number) => SPEED_MIN * Math.pow(SPEED_MAX / SPEED_MIN, v / 100);
export const sliderOf = (speed: number) => (100 * Math.log(speed / SPEED_MIN)) / Math.log(SPEED_MAX / SPEED_MIN);

/** grains: 180 ms long, a new one about every 45 ms (±20 %), each starting up to ±40 ms around the position */
export const GRAIN = 0.18;
export const HOP = 0.045;
export const HOP_JIT = 0.2;
export const START_JIT = 0.04;
/** the end of a file: it fades out and the next fades in over this, overlapping */
export const XFADE = 2;

export interface ReadHead { pos: number; dur: number }

/** moves the head by `dt` seconds of real time at `speed`; true when it has reached the end */
export function advance(h: ReadHead, dt: number, speed: number): boolean {
  h.pos = Math.min(h.dur, h.pos + Math.max(0, dt) * speed);
  return h.pos >= h.dur - 1e-6;
}

/** the time to the next grain */
export const nextHop = (rnd: () => number) => HOP * (1 + (rnd() * 2 - 1) * HOP_JIT);

/** where in the file a grain starts: around the head, kept inside the file (`span` = how much of the file a grain uses) */
export function grainStart(h: ReadHead, span: number, rnd: () => number): number {
  const p = h.pos + (rnd() * 2 - 1) * START_JIT - span / 2;
  return Math.max(0, Math.min(Math.max(0, h.dur - span), p));
}

/** a raised-cosine window of n points */
export function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

/** points added and removed by hand in one file (seconds); they take precedence over the analysis */
export interface HandPts { add: number[]; del: number[] }
/** a hand removal matches an analysed point within this (s) */
export const HAND_TOL = 0.06;
/** the points in force: the analysed ones not removed by hand, and the ones added by hand (strength 1) */
export function mergePoints(auto: { t: number; s: number }[], hand?: HandPts): { t: number; s: number; hand?: boolean }[] {
  if (!hand) return auto;
  return [
    ...auto.filter((p) => !hand.del.some((d) => Math.abs(d - p.t) < HAND_TOL)),
    ...hand.add.map((t) => ({ t, s: 1, hand: true })),
  ].sort((a, b) => a.t - b.t);
}
