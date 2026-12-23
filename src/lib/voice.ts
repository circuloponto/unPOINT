/**
 * Reading a mouth take (or any sound) as gestures: where each starts and ends, its loudness contour, how abrupt its
 * start is, how bright and how noisy it is. The same measurements are made of every sound in a folder of matter, so a
 * gesture can be matched to the sounds that behave most like it. These are broad descriptors, a ranking and not a
 * judgement of what a sound is.
 */

export const HOP = 0.01;

export function mono(ch: Float32Array[]): Float32Array {
  const n = ch[0]?.length ?? 0;
  const out = new Float32Array(n);
  for (const d of ch) for (let i = 0; i < n; i++) out[i] += d[i] / ch.length;
  return out;
}

/** loudness (RMS over 20 ms) every 10 ms */
export function rmsEnv(x: Float32Array, sr: number): Float32Array {
  const hop = Math.max(1, Math.round(sr * HOP));
  const win = hop * 2;
  const n = Math.max(1, Math.ceil(x.length / hop));
  const cum = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) cum[i + 1] = cum[i] + x[i] * x[i];
  const env = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const a = Math.min(x.length, k * hop);
    const b = Math.min(x.length, a + win);
    env[k] = b > a ? Math.sqrt((cum[b] - cum[a]) / (b - a)) : 0;
  }
  return env;
}

export interface Gesture { i0: number; i1: number; t0: number; t1: number; peak: number }

/** gestures are the stretches of the envelope that rise above a threshold; `sens` 0..1 lowers the threshold */
export function findGestures(env: Float32Array, sens: number, minMs: number, gapMs = 25): Gesture[] {
  if (!env.length) return [];
  const sorted = Float32Array.from(env).sort();
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const top = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))];
  if (!(top > 1e-4)) return [];
  const range = top - floor;
  const level = 0.35 - 0.3 * sens;
  const on = floor + level * range;
  const off = floor + level * 0.5 * range;
  const raw: { i0: number; i1: number }[] = [];
  let k = 0;
  while (k < env.length) {
    if (env[k] < on) { k++; continue; }
    let s = k;
    while (s > 0 && env[s - 1] > off) s--;
    let e = k;
    let quiet = 0;
    while (e < env.length && quiet < 3) { quiet = env[e] < off ? quiet + 1 : 0; e++; }
    raw.push({ i0: s, i1: Math.max(s + 1, e - quiet) });
    k = e;
  }
  const merged: { i0: number; i1: number }[] = [];
  for (const g of raw) {
    const p = merged[merged.length - 1];
    if (p && (g.i0 - p.i1) * HOP * 1000 < gapMs) p.i1 = g.i1;
    else merged.push({ ...g });
  }
  return merged
    .filter((g) => (g.i1 - g.i0) * HOP * 1000 >= minMs)
    .map((g) => {
      let peak = 0;
      for (let i = g.i0; i < g.i1; i++) peak = Math.max(peak, env[i]);
      return { ...g, t0: g.i0 * HOP, t1: g.i1 * HOP, peak };
    });
}

export function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

export interface Desc {
  /** seconds */
  dur: number;
  /** loudness contour, 16 points, 0..1 */
  env: Float32Array;
  /** brightness: log2 of the spectral centroid in Hz */
  cent: number;
  /** noisiness: 0 = a pure tone, 1 = white noise */
  flat: number;
  /** milliseconds from 10% to 90% of the peak */
  onset: number;
}

/** measures x between two sample positions; at most the first 8 seconds of it */
export function describe(x: Float32Array, sr: number, from: number, to: number): Desc | null {
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(x.length, Math.floor(to), a + Math.floor(sr * 8));
  if (b - a < 16) return null;
  const seg = x.subarray(a, b);
  const env = rmsEnv(seg, sr);
  let pk = 0;
  for (const v of env) if (v > pk) pk = v;
  if (!(pk > 1e-6)) return null;
  const env16 = new Float32Array(16);
  for (let p = 0; p < 16; p++) {
    const pos = (p / 15) * (env.length - 1);
    const i = Math.floor(pos);
    const f = pos - i;
    env16[p] = ((env[i] ?? 0) * (1 - f) + (env[Math.min(env.length - 1, i + 1)] ?? 0) * f) / pk;
  }
  let lo = 0;
  while (lo < env.length - 1 && env[lo] < 0.1 * pk) lo++;
  let hi = lo;
  while (hi < env.length - 1 && env[hi] < 0.9 * pk) hi++;
  const N = 1024;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  let wc = 0;
  let wf = 0;
  let wsum = 0;
  const step = 512;
  for (let s = 0; s === 0 || s + N <= seg.length; s += step) {
    for (let i = 0; i < N; i++) { const v = seg[s + i] ?? 0; re[i] = v * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1))); im[i] = 0; }
    fft(re, im);
    let en = 0;
    let num = 0;
    let den = 0;
    let lg = 0;
    let cnt = 0;
    for (let k = 2; k < N / 2; k++) {
      const m = Math.hypot(re[k], im[k]);
      en += m * m;
      num += ((k * sr) / N) * m;
      den += m;
      lg += Math.log(m + 1e-9);
      cnt++;
    }
    if (!(den > 1e-9)) continue;
    wc += (num / den) * en;
    wf += (Math.exp(lg / cnt) / (den / cnt + 1e-9)) * en;
    wsum += en;
  }
  if (!(wsum > 0)) return null;
  return { dur: seg.length / sr, env: env16, cent: Math.log2(Math.max(40, wc / wsum)), flat: Math.min(1, wf / wsum), onset: (hi - lo) * HOP * 1000 };
}

export interface Stats { mc: number; sc: number; mf: number; sf: number }
export function statsOf(ds: Desc[]): Stats {
  const m = (f: (d: Desc) => number) => ds.reduce((s, d) => s + f(d), 0) / Math.max(1, ds.length);
  const sd = (f: (d: Desc) => number, mean: number) => Math.sqrt(ds.reduce((s, d) => s + (f(d) - mean) ** 2, 0) / Math.max(1, ds.length));
  const mc = m((d) => d.cent);
  const mf = m((d) => d.flat);
  return { mc, sc: Math.max(0.3, sd((d) => d.cent, mc)), mf, sf: Math.max(0.03, sd((d) => d.flat, mf)) };
}

/** how unlike two sounds are; with the two sets' statistics, brightness and noisiness are compared within each set (the loudest-brightest of the mouth against the brightest of the folder) */
export function distance(g: Desc, f: Desc, sg: Stats | null, sf: Stats | null): number {
  let envd = 0;
  for (let i = 0; i < 16; i++) envd += Math.abs(g.env[i] - f.env[i]);
  envd /= 16;
  const cd = sg && sf ? Math.min(1, Math.abs((g.cent - sg.mc) / sg.sc - (f.cent - sf.mc) / sf.sc) / 2.5) : Math.min(1, Math.abs(g.cent - f.cent) / 4);
  const fd = sg && sf ? Math.min(1, Math.abs((g.flat - sg.mf) / sg.sf - (f.flat - sf.mf) / sf.sf) / 2.5) : Math.min(1, Math.abs(g.flat - f.flat) / 0.5);
  const od = Math.min(1, Math.abs(Math.log2((g.onset + 5) / (f.onset + 5))) / 3);
  const r = Math.log2(f.dur / g.dur);
  const dd = r < 0 ? Math.min(1, -r / 3) : Math.min(1, (0.4 * r) / 3);
  return 1.2 * envd + 1.0 * cd + 0.8 * fd + 0.6 * od + 0.5 * dd;
}
