/* Learning: the representation of an excerpt over time. One row of measurements for every quarter second.
   These are conventional acoustic measurements, computed here in the browser. A pretrained audio encoder can be added
   beside them later (same shape: one row per window); nothing below depends on which of the two made the rows. */
import { fft } from '../voice';

export const REP_VERSION = 'features-1';
export const REP_HOP = 0.25;
const WIN = 0.5;
const N = 2048;
/** what each column of a row is (all scaled to about 0..1) */
export const CHANNELS = ['level', 'brightness', 'spread', 'noisiness', 'change', 'attacks', 'low', 'mid', 'high', 'width'] as const;
export const DIMS = CHANNELS.length;

export interface Rep { version: string; hop: number; n: number; data: number[]; secs: number }

const clamp = (v: number) => Math.max(0, Math.min(1, v));

/** the rows of an excerpt (at most the first three minutes of it) */
export function represent(ch: Float32Array[], sr: number, start: number, end: number): Rep {
  const s0 = Math.max(0, Math.floor(start * sr));
  const s1 = Math.min(ch[0].length, Math.floor(Math.min(end, start + 180) * sr));
  const len = Math.max(0, s1 - s0);
  const hop = Math.round(REP_HOP * sr);
  const win = Math.round(WIN * sr);
  const n = Math.max(1, Math.floor((len - win) / hop) + 1);
  const data: number[] = [];
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const half = N / 2;
  const hzPer = sr / N;
  let prev: Float64Array | null = null;
  const L = ch[0];
  const Rr = ch[1] ?? ch[0];
  for (let k = 0; k < n; k++) {
    const a = s0 + k * hop;
    const b = Math.min(s1, a + win);
    const spec = new Float64Array(half);
    let frames = 0, attacks = 0, lastE = -1, sumM = 0, sumS = 0;
    for (let f0 = a; f0 + N <= b || (frames === 0 && f0 < b); f0 += N / 2) {
      let e = 0;
      for (let i = 0; i < N; i++) {
        const j = f0 + i;
        const m = j < b ? (L[j] + Rr[j]) / 2 : 0;
        const sd = j < b ? (L[j] - Rr[j]) / 2 : 0;
        e += m * m;
        sumM += m * m;
        sumS += sd * sd;
        re[i] = m * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
        im[i] = 0;
      }
      fft(re, im);
      for (let i = 1; i < half; i++) spec[i] += Math.sqrt(re[i] * re[i] + im[i] * im[i]);
      // an attack: the level of this frame is more than 6 dB over the one before
      if (lastE >= 0 && e > lastE * 4 && e / N > 1e-7) attacks++;
      lastE = e;
      frames++;
    }
    let tot = 0, cen = 0, lo = 0, mid = 0, hi = 0, logSum = 0, cnt = 0;
    for (let i = 1; i < half; i++) {
      const m = spec[i] / Math.max(1, frames);
      spec[i] = m;
      const hz = i * hzPer;
      const p = m * m;
      tot += p;
      cen += p * Math.log2(Math.max(20, hz));
      if (hz < 250) lo += p; else if (hz < 2500) mid += p; else hi += p;
      logSum += Math.log(m + 1e-12);
      cnt++;
    }
    const c = tot > 0 ? cen / tot : Math.log2(1000);
    let spr = 0, flux = 0, norm = 0;
    for (let i = 1; i < half; i++) { const d = Math.log2(Math.max(20, i * hzPer)) - c; spr += spec[i] * spec[i] * d * d; norm += spec[i]; }
    if (prev && norm > 0) {
      let pn = 0;
      for (let i = 1; i < half; i++) pn += prev[i];
      if (pn > 0) for (let i = 1; i < half; i++) flux += Math.abs(spec[i] / norm - prev[i] / pn);
    }
    prev = spec;
    const rms = Math.sqrt(sumM / Math.max(1, frames * N));
    const flat = tot > 0 ? Math.exp(logSum / cnt) / (Math.sqrt(tot / cnt) + 1e-12) : 0;
    data.push(
      clamp((20 * Math.log10(rms + 1e-9) + 70) / 70),
      clamp((c - Math.log2(50)) / (Math.log2(12000) - Math.log2(50))),
      clamp(Math.sqrt(tot > 0 ? spr / tot : 0) / 4),
      clamp(flat * 2.5),
      clamp(flux / 1.2),
      clamp(attacks / 6),
      tot > 0 ? lo / tot : 0,
      tot > 0 ? mid / tot : 0,
      tot > 0 ? hi / tot : 0,
      clamp(sumM > 0 ? Math.sqrt(sumS / sumM) : 0),
    );
  }
  return { version: REP_VERSION, hop: REP_HOP, n, data, secs: len / sr };
}

/** one column of the rows */
export function column(rep: Rep, c: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < rep.n; k++) out.push(rep.data[k * DIMS + c]);
  return out;
}
