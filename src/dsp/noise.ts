import { rng } from './util';

export interface Noise {
  /** one layer, about -0.7..0.7 */
  raw: (x: number, y?: number) => number;
  /** layers: large slow movement plus smaller, faster detail */
  layered: (x: number, y?: number, layers?: number) => number;
  /** layered, stretched to use most of 0..1 */
  unit: (x: number, y?: number, layers?: number) => number;
}

/** seeded 2D gradient (Perlin) noise. Read it off the whole numbers in y (e.g. 0.37): it is 0 at grid points.
 *  It has its own generator: it never touches R() or Math.random */
export function makeNoise(seed: number): Noise {
  const rand = rng(seed);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = p[i]; p[i] = p[j]; p[j] = t;
  }
  const gx = new Float32Array(256);
  const gy = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const a = rand() * Math.PI * 2;
    gx[i] = Math.cos(a);
    gy[i] = Math.sin(a);
  }
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const dot = (ix: number, iy: number, dx: number, dy: number) => {
    const h = p[(p[ix & 255] + iy) & 255];
    return gx[h] * dx + gy[h] * dy;
  };
  const raw = (x: number, y = 0.37) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const dx = x - ix;
    const dy = y - iy;
    const u = fade(dx);
    return mix(
      mix(dot(ix, iy, dx, dy), dot(ix + 1, iy, dx - 1, dy), u),
      mix(dot(ix, iy + 1, dx, dy - 1), dot(ix + 1, iy + 1, dx - 1, dy - 1), u),
      fade(dy),
    );
  };
  const layered = (x: number, y = 0.37, layers = 3) => {
    let sum = 0, g = 1, tot = 0, f = 1;
    for (let o = 0; o < layers; o++) {
      sum += raw(x * f + o * 17.3, y * f + o * 9.1) * g;
      tot += g;
      g *= 0.5;
      f *= 2;
    }
    return sum / tot;
  };
  const unit = (x: number, y = 0.37, layers = 3) => Math.min(1, Math.max(0, 0.5 + layered(x, y, layers) * 1.3));
  return { raw, layered, unit };
}
