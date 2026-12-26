/**
 * Descriptors of one sound for the sound map, FluCoMa-style: per-frame descriptors (loudness, spectral centroid,
 * spectral flatness, MFCC), then statistics over the frames (mean and variation), plus duration and attack time.
 * Frames of 2048 samples, hop 512, Hann window. Near-silent frames are left out of the spectral averages. Pure
 * functions with no browser APIs, so they run in a worker.
 */

export const FEATURES_VERSION = 'soundmap-features-1';
const N = 2048;
const HOP = 512;
const MEL_BANDS = 40;
const N_MFCC = 13;
const EPS = 1e-12;

export function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    const wr = Math.cos(a);
    const wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** triangular mel filters over the FFT bins */
function melBank(sr: number): { lo: number; hi: number; w: Float32Array }[] {
  const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
  const hz = (m: number) => 700 * (Math.pow(10, m / 2595) - 1);
  const fMax = Math.min(sr / 2, 16000);
  const m0 = mel(20);
  const m1 = mel(fMax);
  const pts = Array.from({ length: MEL_BANDS + 2 }, (_, i) => hz(m0 + ((m1 - m0) * i) / (MEL_BANDS + 1)));
  const bin = (f: number) => (f * N) / sr;
  const out: { lo: number; hi: number; w: Float32Array }[] = [];
  for (let b = 0; b < MEL_BANDS; b++) {
    const a = bin(pts[b]), c = bin(pts[b + 1]), d = bin(pts[b + 2]);
    const lo = Math.max(1, Math.floor(a));
    const hi = Math.min(N / 2, Math.ceil(d));
    const w = new Float32Array(Math.max(1, hi - lo + 1));
    for (let k = lo; k <= hi; k++) w[k - lo] = k <= c ? (k - a) / Math.max(1e-9, c - a) : (d - k) / Math.max(1e-9, d - c);
    for (let i = 0; i < w.length; i++) w[i] = Math.max(0, w[i]);
    out.push({ lo, hi, w });
  }
  return out;
}

const fin = (v: number, d = 0) => (Number.isFinite(v) ? v : d);
function stats(a: number[]): [number, number] {
  if (!a.length) return [0, 0];
  let m = 0;
  for (const v of a) m += v;
  m /= a.length;
  let s = 0;
  for (const v of a) s += (v - m) * (v - m);
  return [fin(m), fin(Math.sqrt(s / a.length))];
}

/** time in ms from 10% to 90% of the peak amplitude, on a 5 ms envelope, before the peak */
function attackMs(x: Float32Array, sr: number): number {
  const w = Math.max(1, Math.round(sr * 0.005));
  const env: number[] = [];
  for (let a = 0; a < x.length; a += w) {
    let s = 0;
    const b = Math.min(x.length, a + w);
    for (let i = a; i < b; i++) s += x[i] * x[i];
    env.push(Math.sqrt(s / Math.max(1, b - a)));
  }
  let pk = 0;
  let pi = 0;
  env.forEach((v, i) => { if (v > pk) { pk = v; pi = i; } });
  if (!(pk > 1e-7)) return 0;
  let i10 = 0;
  while (i10 < pi && env[i10] < 0.1 * pk) i10++;
  let i90 = i10;
  while (i90 < pi && env[i90] < 0.9 * pk) i90++;
  return Math.max(2.5, (i90 - i10) * 5);
}

export type Features = Record<string, number>;

/** `x` is the mono mix of the sound */
export function describe(x0: Float32Array, sr: number): Features {
  // a sound shorter than one frame is padded
  const x = x0.length >= N ? x0 : (() => { const y = new Float32Array(N); y.set(x0); return y; })();
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const bank = melBank(sr);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const pw = new Float64Array(N / 2 + 1);
  const mel = new Float64Array(MEL_BANDS);
  const frames: { loud: number; cent: number; flat: number; mfcc: number[] }[] = [];
  for (let a = 0; a + N <= x.length; a += HOP) {
    let e = 0;
    for (let i = 0; i < N; i++) { const v = x[a + i] ?? 0; e += v * v; re[i] = v * win[i]; im[i] = 0; }
    const loud = 10 * Math.log10(e / N + EPS);
    fft(re, im);
    let num = 0, den = 0, logSum = 0, linSum = 0;
    for (let k = 0; k <= N / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      pw[k] = p;
      if (k > 0) {
        const m = Math.sqrt(p);
        num += ((k * sr) / N) * m;
        den += m;
        logSum += Math.log(p + EPS);
        linSum += p;
      }
    }
    const nb = N / 2;
    const cent = den > EPS ? num / den : 0; // in Hz (bin index × sr / N), not in bins
    const flat = 10 * Math.log10(Math.exp(logSum / nb) / (linSum / nb + EPS) + EPS); // dB: 0 is white noise, very negative is a pure tone
    for (let b = 0; b < MEL_BANDS; b++) {
      const { lo, hi, w } = bank[b];
      let s = 0;
      for (let k = lo; k <= hi; k++) s += pw[k] * w[k - lo];
      mel[b] = Math.log(s + 1e-10);
    }
    // DCT-II of the log mel energies; coefficient 0 (overall level) is left out, loudness has its own descriptor
    const mf: number[] = [];
    for (let c = 1; c <= N_MFCC; c++) {
      let s = 0;
      for (let b = 0; b < MEL_BANDS; b++) s += mel[b] * Math.cos((Math.PI * c * (b + 0.5)) / MEL_BANDS);
      mf.push(fin(s * Math.sqrt(2 / MEL_BANDS)));
    }
    frames.push({ loud: fin(loud, -120), cent: fin(cent), flat: fin(flat, -60), mfcc: mf });
  }
  // near-silent frames (60 dB under the loudest, or below -90 dBFS) do not count in the averages
  const maxL = frames.reduce((m, f) => Math.max(m, f.loud), -120);
  let act = frames.filter((f) => f.loud > Math.max(-90, maxL - 60));
  if (!act.length) act = frames;
  let pkI = 0;
  frames.forEach((f, i) => { if (f.loud > frames[pkI].loud) pkI = i; });
  const dur = x0.length / sr;
  const [lm, ls] = stats(act.map((f) => f.loud));
  // brightness: averaged on a log-frequency scale, so the variation is in octaves
  const [cm, cs] = stats(act.map((f) => Math.log2(Math.max(20, f.cent))));
  const [fm, fs] = stats(act.map((f) => Math.max(-60, f.flat)));
  const out: Features = {
    dur_s: fin(dur),
    dur_log: fin(Math.log10(Math.max(0.005, dur))),
    loud_mean: lm,
    loud_std: ls,
    loud_peak_pos: frames.length > 1 ? pkI / (frames.length - 1) : 0,
    bright_hz: fin(Math.pow(2, cm)),
    bright_log: cm,
    bright_std_oct: cs,
    noisy_db: fm,
    noisy_std: fs,
    attack_ms: fin(attackMs(x0, sr)),
  };
  out.attack_log = Math.log10(Math.max(1, out.attack_ms));
  for (let c = 0; c < N_MFCC; c++) {
    const [m, s] = stats(act.map((f) => f.mfcc[c]));
    out[`mfcc${c + 1}_mean`] = m;
    out[`mfcc${c + 1}_std`] = s;
  }
  return out;
}

/** 0..100: how noisy, from the mean flatness in dB (−60 dB or lower = 0, white noise = 100) */
export const noisiness = (f: Features) => Math.max(0, Math.min(100, ((f.noisy_db + 45) / 45) * 100));
