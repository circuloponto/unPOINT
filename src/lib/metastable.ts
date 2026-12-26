/** four coupled values with a memory of their own: each can hold a state, tire of it, and tip into the other */
export const NODES = ['density', 'register', 'grain', 'grit'] as const;
const N = NODES.length;
/** row i = what node i receives from each node j. Signs are mixed on purpose, so the network has no single resting agreement */
const W = [[0, 0.5, -0.6, 0.4], [-0.4, 0, 0.5, 0.5], [0.6, -0.4, 0, -0.5], [0.5, 0.6, -0.4, 0]];
const TAU_X = 0.35;  // s, how fast a value moves
const TAU_Z = 16;    // s, how fast it tires of a state
const TAU_U = 0.25;  // s, how long a push lasts
const FLIP = 0.35;   // tips up above +FLIP, back only below -FLIP

export interface MetaP { tension: number; coupling: number; germ: number } // all 0..1
export interface Flip { t: number; node: number; dir: 1 | -1 }
export interface MetaState { t: number; x: number[]; z: number[]; u: number[]; side: (1 | -1)[] }

export const newMeta = (rnd: () => number): MetaState => ({
  t: 0, x: Array.from({ length: N }, () => (rnd() * 2 - 1) * 0.1), z: Array(N).fill(0), u: Array(N).fill(0), side: Array(N).fill(-1),
});

/** a push from outside: `dev` is how far what was heard is from what is usual, one value per node, about -2..2 */
export function push(s: MetaState, dev: number[], p: MetaP) {
  for (let i = 0; i < N; i++) s.u[i] = Math.max(-3, Math.min(3, s.u[i] + p.germ * 0.6 * dev[i]));
}

/** advances the network by `dt` seconds and returns the tippings that happened */
export function step(s: MetaState, dt: number, p: MetaP): Flip[] {
  const flips: Flip[] = [];
  const g = 0.5 + 1.1 * p.tension;
  const tire = 0.8 * p.tension;
  const c = 0.5 * p.coupling;
  let left = Math.min(dt, 0.5); // a background tab can stall the timer: never catch up more than half a second
  while (left > 1e-6) {
    const h = Math.min(0.02, left);
    left -= h;
    const nx = s.x.map((v, i) => {
      let a = g * v - s.z[i] + s.u[i];
      for (let j = 0; j < N; j++) a += c * W[i][j] * s.x[j];
      return v + (h / TAU_X) * (Math.tanh(a) - v);
    });
    s.x = nx;
    s.t += h;
    for (let i = 0; i < N; i++) {
      s.z[i] += (h / TAU_Z) * (tire * s.x[i] - s.z[i]);
      s.u[i] *= Math.exp(-h / TAU_U);
      if (s.side[i] < 0 && s.x[i] > FLIP) { s.side[i] = 1; flips.push({ t: s.t, node: i, dir: 1 }); }
      else if (s.side[i] > 0 && s.x[i] < -FLIP) { s.side[i] = -1; flips.push({ t: s.t, node: i, dir: -1 }); }
    }
  }
  return flips;
}
