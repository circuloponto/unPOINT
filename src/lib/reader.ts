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
export function grainStart(h: ReadHead, span: number, rnd: () => number, limit = Infinity, jit = START_JIT): number {
  const p = h.pos + (rnd() * 2 - 1) * jit - span / 2;
  return Math.max(0, Math.min(Math.max(0, Math.min(h.dur, limit) - span), p));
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

/* ---------- stage 4: slow down before a point, wait at its edge, cross on a tip ---------- */

/** within this much of the file before a point the reading slows down (s) */
export const APPROACH = 0.5;
/** it waits this far before the point (s) */
export const EDGE = 0.06;
/** and wanders this far back and forth while waiting (s) */
export const WANDER = 0.08;
/** a crossing goes on to this far after the point (s) */
export const CROSS_AFTER = 0.4;
/** a point weaker than this only slows the reading, it does not stop it */
export const WEAK = 0.35;
export const CROSS_DEFAULT = 0.05;
/** the longest wait slider goes to 180 s; above that means never */
export const WAIT_NEVER = 185;

export type ReadState = 'travel' | 'approach' | 'edge' | 'cross';
export interface Walk {
  state: ReadState;
  /** the point being approached, waited at or crossed */
  point: { t: number; s: number } | null;
  /** seconds waited at the edge (real time) */
  waited: number;
  /** where the crossing ends */
  crossTo: number;
  /** the place the wandering is heading for at the edge, as an offset from the edge */
  wander: number;
  /** points up to here are passed */
  after: number;
}
export const newWalk = (from: number): Walk => ({ state: 'travel', point: null, waited: 0, crossTo: 0, wander: 0, after: from });

export interface WalkP { speed: number; cross: number; maxWait: number }

/** starts the crossing of the point being waited at */
export function cross(w: Walk) {
  if (w.state !== 'edge' || !w.point) return false;
  w.state = 'cross';
  w.crossTo = w.point.t + CROSS_AFTER;
  return true;
}

/**
 * moves the head by `dt` seconds of real time. Returns 'time' when the longest wait ran out and the crossing began.
 * `pts` are the file's points (null while they are being found: the reading then simply travels).
 */
export function walk(h: ReadHead, w: Walk, dt: number, p: WalkP, pts: { t: number; s: number }[] | null, rnd: () => number): 'time' | null {
  dt = Math.max(0, dt);
  if (w.state === 'cross') {
    h.pos = Math.min(h.dur, h.pos + dt * p.cross);
    if (h.pos >= w.crossTo - 1e-6 || h.pos >= h.dur) { w.after = Math.max(w.after, w.point?.t ?? h.pos); w.state = 'travel'; w.point = null; }
    return null;
  }
  if (w.state === 'edge' && w.point) {
    w.waited += dt;
    // wandering: slowly towards a place a little before or after the edge, then another
    const edge = w.point.t - EDGE;
    const goal = edge + w.wander;
    const v = p.speed * 0.5 * dt;
    if (Math.abs(goal - h.pos) <= v) { h.pos = goal; w.wander = -WANDER + rnd() * (WANDER + 0.03); }
    else h.pos += Math.sign(goal - h.pos) * v;
    if (w.waited >= p.maxWait) { cross(w); return 'time'; }
    return null;
  }
  // travelling or approaching: the next point ahead in this reading, whose edge is still in front
  const next = pts?.find((q) => q.t > w.after + 1e-3 && q.t - EDGE > h.pos && q.t < h.dur) ?? null;
  if (!next) { w.state = 'travel'; w.point = null; h.pos = Math.min(h.dur, h.pos + dt * p.speed); return null; }
  const edge = next.t - EDGE;
  const d = edge - h.pos;
  if (d >= APPROACH) { w.state = 'travel'; w.point = null; h.pos += dt * p.speed; return null; }
  w.state = 'approach';
  w.point = next;
  const strong = next.s >= WEAK;
  // slower and slower as the edge comes close; a weak point only slows it
  const v = p.speed * (strong ? Math.max(0.04, d / APPROACH) : Math.max(0.3, d / APPROACH));
  const np = h.pos + v * dt;
  if (strong && np >= edge) { h.pos = edge; w.state = 'edge'; w.waited = 0; w.wander = -WANDER * rnd(); return null; }
  h.pos = Math.min(h.dur, np);
  if (!strong && h.pos >= next.t) { w.after = next.t; w.state = 'travel'; w.point = null; }
  return null;
}

/** while approaching or waiting at a strong point, grains must end before it: nothing after it may be heard yet */
export function grainLimit(w: Walk): number {
  return (w.state === 'edge' || w.state === 'approach') && w.point && w.point.s >= WEAK ? w.point.t : Infinity;
}
