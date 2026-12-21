import type { Channels } from './types';

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Small deterministic random generator so a seed always gives the same result. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 4-point cubic Hermite read at a fractional index; silence outside the array. */
export function cubic(d: Float32Array, p: number): number {
  const n = d.length;
  if (p < 0 || p > n - 1) return 0;
  const i = Math.floor(p);
  const f = p - i;
  const y0 = d[i > 0 ? i - 1 : 0];
  const y1 = d[i];
  const y2 = d[i + 1 < n ? i + 1 : n - 1];
  const y3 = d[i + 2 < n ? i + 2 : n - 1];
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * f + c2) * f + c1) * f + y1;
}

export function msToSamples(ms: number, sr: number) {
  return Math.max(1, Math.round((ms * sr) / 1000));
}

/**
 * Joins pieces end to end with an equal-power crossfade of `xf` samples at each junction
 * (shortened when a piece is too short to hold it).
 */
export function joinChannels(pieces: Channels[], xfIn: number): Channels {
  const nCh = pieces[0].length;
  const offs: number[] = [];
  const xfs: number[] = [];
  let total = 0;
  pieces.forEach((p, i) => {
    const len = p[0].length;
    if (i === 0) {
      offs.push(0);
      total = len;
    } else {
      const xf = Math.max(0, Math.min(xfIn, len >> 1, pieces[i - 1][0].length >> 1));
      xfs.push(xf);
      offs.push(total - xf);
      total = total - xf + len;
    }
  });
  const out: Channels = Array.from({ length: nCh }, () => new Float32Array(total));
  pieces.forEach((p, i) => {
    const len = p[0].length;
    const fin = i > 0 ? xfs[i - 1] : 0;
    const fout = i < pieces.length - 1 ? xfs[i] : 0;
    for (let c = 0; c < nCh; c++) {
      const src = p[c];
      const dst = out[c];
      for (let k = 0; k < len; k++) {
        let g = 1;
        if (k < fin) g *= Math.sin(((k + 0.5) / fin) * Math.PI * 0.5);
        if (fout > 0 && k >= len - fout) g *= Math.cos(((k - (len - fout) + 0.5) / fout) * Math.PI * 0.5);
        dst[offs[i] + k] += src[k] * g;
      }
    }
  });
  return out;
}

/** In-place RBJ low shelf. */
export function lowShelf(d: Float32Array, sr: number, freq: number, gainDb: number) {
  if (Math.abs(gainDb) < 0.01) return;
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * freq) / sr;
  const cos = Math.cos(w0);
  const alpha = (Math.sin(w0) / 2) * Math.SQRT2;
  const sA = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 + (A - 1) * cos + sA;
  const b0 = (A * (A + 1 - (A - 1) * cos + sA)) / a0;
  const b1 = (2 * A * (A - 1 - (A + 1) * cos)) / a0;
  const b2 = (A * (A + 1 - (A - 1) * cos - sA)) / a0;
  const a1 = (-2 * (A - 1 + (A + 1) * cos)) / a0;
  const a2 = (A + 1 + (A - 1) * cos - sA) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let n = 0; n < d.length; n++) {
    const x = d[n];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    d[n] = y;
  }
}

/** In-place one-pole low pass. */
export function onePoleLP(d: Float32Array, sr: number, fc: number) {
  if (fc >= sr * 0.45) return;
  const a = Math.exp((-2 * Math.PI * fc) / sr);
  let y = 0;
  for (let n = 0; n < d.length; n++) {
    y = (1 - a) * d[n] + a * y;
    d[n] = y;
  }
}

/** In-place soft saturation, 2x oversampled with linear interpolation. Unity gain for small signals. */
export function saturate(d: Float32Array, drive: number) {
  if (drive <= 1.001) return;
  let prev = 0;
  for (let n = 0; n < d.length; n++) {
    const x = d[n];
    const mid = (prev + x) * 0.5;
    d[n] = (Math.tanh(drive * mid) + Math.tanh(drive * x)) / (2 * drive);
    prev = x;
  }
}

/**
 * The shared "tape colour" used by several modules: head bump, soft saturation, high-frequency loss.
 * `w` is the effective warmth 0..1.
 */
export function tapeColor(ch: Channels, sr: number, w: number, extraDrive = 0) {
  if (w <= 0.001 && extraDrive <= 0.001) return;
  for (const d of ch) {
    lowShelf(d, sr, 90, 3 * w);
    saturate(d, 1 + 3 * w + extraDrive);
    onePoleLP(d, sr, 20000 - 13000 * w);
  }
}

/**
 * Analogue slack that goes with warmth: a very slow pitch drift (about 0.2 Hz, a fraction of a cent to a few cents)
 * and a faint noise floor (about -70 dB at full warmth, softened toward the highs). `w` is the effective warmth 0..1.
 */
export function warmthExtras(ch: Channels, sr: number, w: number, seed = 1) {
  if (w <= 0.001) return;
  const rand = rng(seed * 104729);
  const depth = w * 0.0006 * sr; // peak delay swing in samples
  const hissGain = Math.pow(10, (-76 + 6 * (1 - w)) / 20) * w;
  for (const d of ch) {
    const src = d.slice();
    const ph = rand() * 6.283;
    const ph2 = rand() * 6.283;
    let lp = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / sr;
      const delay = depth * (1 + 0.7 * Math.sin(2 * Math.PI * 0.21 * t + ph) + 0.3 * Math.sin(2 * Math.PI * 0.53 * t + ph2)) * 0.5;
      const x = cubic(src, i - delay);
      lp += 0.35 * ((rand() * 2 - 1) - lp);
      d[i] = x + lp * hissGain;
    }
  }
}

export const cloneChannels = (ch: Channels): Channels => ch.map((c) => c.slice());

/** In-place 2nd-order Butterworth low pass (run twice for a Linkwitz-Riley 24 dB/oct slope). */
export function lowpass2(d: Float32Array, sr: number, freq: number) {
  const w0 = (2 * Math.PI * Math.min(freq, sr * 0.45)) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  const b0 = (1 - cos) / 2 / a0;
  const b1 = (1 - cos) / a0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let n = 0; n < d.length; n++) {
    const x = d[n];
    const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    d[n] = y;
  }
}
