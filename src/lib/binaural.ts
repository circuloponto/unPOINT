/**
 * Binaural placement (headphones): where a sound is around the head, and how it travels there.
 * The head looks along -z; x is to the right, y is up. Positions are on a sphere of radius 1: the panner only gives
 * the direction, distance is left to level, filter and reverb.
 */
export type BinPath = 'front' | 'back' | 'pass' | 'come' | 'orbit';
export interface Bin {
  /** front: stays in front · back: stays behind · pass: front to back, over the head or by its side · come: back to front · orbit: circles the head */
  path?: BinPath;
  /** how high a passing sound rises over the head (0 = round the side, 1 = right over the top) */
  h?: number;
  /** a constant height, -1..1 */
  elev?: number;
  /** orbit: how many times round (negative = the other way) and the angle it starts at */
  turns?: number;
  a0?: number;
  /** from the first version: only in front or behind */
  back?: boolean;
}

/** the position for a place between left and right `c` (-1..1) at progress `u` (0..1) along the sound */
export function binPos(b: Bin, c: number, u: number): [number, number, number] {
  const path: BinPath = b.path ?? (b.back ? 'back' : 'front');
  let x: number, y: number, z: number;
  if (path === 'orbit') {
    const a = (b.a0 ?? 0) + 2 * Math.PI * (b.turns ?? 1) * u;
    x = Math.sin(a);
    z = -Math.cos(a);
    y = b.elev ?? 0;
  } else {
    const th = (Math.max(-1, Math.min(1, c)) * Math.PI) / 2;
    const f = path === 'front' ? 1 : path === 'back' ? -1 : path === 'pass' ? Math.cos(Math.PI * u) : -Math.cos(Math.PI * u);
    x = Math.sin(th);
    z = -Math.cos(th) * f;
    y = (b.h ?? 0) * Math.sqrt(Math.max(0, 1 - x * x - z * z)) + (b.elev ?? 0);
  }
  const len = Math.hypot(x, y, z);
  return len < 1e-3 ? [0, 1, 0] : [x / len, y / len, z / len];
}

/** draws how a sound is placed. around (0..100): the share of sounds that leave the front; dur: its length in seconds (a very short sound does not travel) */
export function drawBin(rnd: () => number, around: number, dur: number): Bin {
  const k = Math.max(0, Math.min(100, around)) / 100;
  if (rnd() >= k) return { path: 'front', elev: (rnd() * 0.5 - 0.15) * k };
  const r = rnd();
  if (dur < 0.4 || r < 0.25) return { path: r < 0.5 ? 'back' : 'front', elev: rnd() * 0.7 - 0.2 };
  if (r < 0.5) return { path: 'pass', h: 0.35 + 0.65 * rnd() };
  if (r < 0.75) return { path: 'come', h: 0.35 + 0.65 * rnd() };
  // an orbit never spins faster than half a turn a second
  const turns = Math.min(0.4 + rnd() * 1.1, Math.max(0.15, dur * 0.5)) * (rnd() < 0.5 ? -1 : 1);
  return { path: 'orbit', turns, a0: rnd() * 2 * Math.PI, elev: rnd() * 0.5 - 0.1 };
}

/** a panner that only places the sound around the head (no loss of level with distance); its input is summed to mono */
export function makeHrtf(ctx: BaseAudioContext): PannerNode {
  const p = ctx.createPanner();
  p.panningModel = 'HRTF';
  p.distanceModel = 'linear';
  p.rolloffFactor = 0;
  p.channelCount = 1;
  p.channelCountMode = 'explicit';
  return p;
}
