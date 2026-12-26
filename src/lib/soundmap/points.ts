/**
 * The places in a file where its sound changes state: candidate points for slow reading. Every 20 ms the level in
 * half-octave bands, the brightness and the noisiness are measured; at each moment the average of the 400 ms before
 * is compared with the average of the 400 ms after. A click differs from its surroundings for an instant and scores
 * low; a real change of state stays changed and scores high. Peaks that stand above the file's own average change
 * (mean + 1 standard deviation), at least 500 ms apart, are kept, with a strength 0..1 relative to the strongest.
 */
import { fft } from './features';

export interface Point { t: number; s: number }

const N = 2048;
const STEP = 0.02;
const SIDE = 0.4;
const GAP = 0.5;
const BANDS = Array.from({ length: 17 }, (_, k) => 40 * Math.pow(2, k / 2));

export function findPoints(x: Float32Array, sr: number): Point[] {
  const hop = Math.max(1, Math.round(STEP * sr));
  const frames = Math.floor(Math.max(0, x.length - N) / hop) + 1;
  const side = Math.round(SIDE / STEP);
  if (x.length < N || frames < 2 * side + 2) return [];
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const re = new Float64Array(N), im = new Float64Array(N);
  const hz = sr / N;
  const D = BANDS.length + 2;
  const v: Float64Array[] = [];
  for (let f = 0; f < frames; f++) {
    const a = f * hop;
    for (let i = 0; i < N; i++) { re[i] = x[a + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const band = new Float64Array(BANDS.length).fill(1e-12);
    let pow = 0, num = 0, den = 0, logs = 0, n = 0;
    for (let k = 1; k < N / 2; k++) {
      const fr = k * hz;
      if (fr < 30 || fr > 16000) continue;
      const p = re[k] * re[k] + im[k] * im[k] + 1e-12;
      const m = Math.sqrt(p);
      pow += p; num += fr * m; den += m; logs += Math.log(p); n++;
      const b = Math.round(2 * Math.log2(fr / 40));
      if (b >= 0 && b < BANDS.length) band[b] += p;
    }
    const row = new Float64Array(D);
    for (let b = 0; b < BANDS.length; b++) row[b] = Math.max(-90, 10 * Math.log10(band[b] / (N * N)));
    // brightness in octaves, weighted like 6 dB per octave; noisiness (flatness) in dB
    row[BANDS.length] = den > 0 ? 6 * Math.log2(num / den) : 0;
    row[BANDS.length + 1] = n ? 10 * Math.log10(Math.exp(logs / n) / (pow / n)) : 0;
    v.push(row);
  }
  // the change curve: the 400 ms before against the 400 ms after
  const sum = (lo: number, hi: number, d: number) => { let s = 0; for (let i = lo; i < hi; i++) s += v[i][d]; return s / (hi - lo); };
  const change = new Float64Array(frames);
  for (let f = side; f <= frames - side; f++) {
    let c = 0;
    for (let d = 0; d < D; d++) c += Math.abs(sum(f, f + side, d) - sum(f - side, f, d));
    change[f] = c / D;
  }
  const inside = Array.from({ length: frames }, (_, f) => f).filter((f) => f >= side && f <= frames - side);
  const mean = inside.reduce((s, f) => s + change[f], 0) / inside.length;
  const sd = Math.sqrt(inside.reduce((s, f) => s + (change[f] - mean) ** 2, 0) / inside.length);
  const thr = mean + sd;
  // local peaks above the threshold, strongest first, at least 500 ms apart
  const cand = inside.filter((f) => change[f] > thr && change[f] >= change[f - 1] && change[f] >= (change[f + 1] ?? 0)).sort((a, b) => change[b] - change[a]);
  const gap = Math.round(GAP / STEP);
  const kept: number[] = [];
  for (const f of cand) if (kept.every((k) => Math.abs(k - f) >= gap)) kept.push(f);
  if (!kept.length) return [];
  const top = change[kept[0]];
  // the time of a frame is its centre; nothing in the first or last 400 ms
  const dur = x.length / sr;
  return kept
    .map((f) => ({ t: (f * hop + N / 2) / sr, s: change[f] / top }))
    .filter((p) => p.t >= SIDE && p.t <= dur - SIDE)
    .sort((a, b) => a.t - b.t);
}
