/**
 * Shared building blocks for the recipes (recipeFx*.ts, recipesA–G.ts): parameters, levels, STFT with phases,
 * filters, band splitting, envelopes, resonators and a variable-rate WSOLA. Recipes keep their own DSP; this only
 * saves each of them from rewriting the plumbing.
 */
import type { NumParam, Values } from './types';
import { fftC } from './stft';
export { diffuse, onsets, spectralPeaks, firstOnset } from './recipeFx';

export const num = (v: Values, k: string) => v[k] as number;
export const str = (v: Values, k: string) => String(v[k]);
export const ms = (v: number) => `${Math.round(v)} ms`;
export const pct = (v: number) => `${Math.round(v)}%`;
export const dbf = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
export const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${Math.round(v)} Hz`);
export const st = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} st`;
export const secs = (v: number) => `${v.toFixed(2)} s`;
export const dbToG = (d: number) => Math.pow(10, d / 20);
/** a number parameter in one line */
export const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string): NumParam => ({ kind: 'num', id, label, min, max, step, def, fmt });
export const SEED = P('seed', 'Seed (same seed = same result)', 1, 9999, 1, 1, (v) => `${v}`);

export const monoOf = (ch: Float32Array[]) => {
  const len = ch[0].length, m = new Float32Array(len);
  for (const c of ch) for (let i = 0; i < len; i++) m[i] += c[i] / ch.length;
  return m;
};
/** always two channels (mono is doubled) */
export const stereoOf = (ch: Float32Array[]): Float32Array[] => (ch.length > 1 ? [ch[0], ch[1]] : [ch[0], ch[0]]);
export const rms = (ch: Float32Array[]) => {
  let s = 0, n = 0;
  for (const c of ch) { for (let i = 0; i < c.length; i++) s += c[i] * c[i]; n += c.length; }
  return Math.sqrt(s / Math.max(1, n));
};
export const peak = (ch: Float32Array[]) => {
  let p = 0;
  for (const c of ch) for (let i = 0; i < c.length; i++) p = Math.max(p, Math.abs(c[i]));
  return p;
};
/** brings `out` to the loudness (RMS) of `ref`, never past −0.2 dBFS peak */
export function matchLevel(out: Float32Array[], ref: Float32Array[]) {
  const ro = rms(out), rr = rms(ref);
  let g = ro > 0 ? rr / ro : 1;
  const pk = peak(out);
  if (pk * g > 0.977) g = 0.977 / pk;
  for (const c of out) for (let i = 0; i < c.length; i++) c[i] *= g;
}
/** fades the first and last `msIn` / `msOut` milliseconds */
export function fadeEdges(ch: Float32Array[], sr: number, msIn = 2, msOut = 10) {
  for (const c of ch) {
    const a = Math.min(c.length >> 1, Math.round((msIn / 1000) * sr)), b = Math.min(c.length >> 1, Math.round((msOut / 1000) * sr));
    for (let i = 0; i < a; i++) c[i] *= i / a;
    for (let i = 0; i < b; i++) c[c.length - 1 - i] *= i / b;
  }
}
export const padTo = (d: Float32Array, n: number) => { if (d.length >= n) return d; const o = new Float32Array(n); o.set(d); return o; };
/** dry/wet blend of two signals of possibly different lengths (the dry one ends where it ends) */
export function blend(dry: Float32Array[], wet: Float32Array[], mix: number): Float32Array[] {
  const n = Math.max(dry[0].length, wet[0].length);
  return wet.map((w, c) => {
    const d = dry[Math.min(c, dry.length - 1)], o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = (i < d.length ? d[i] * (1 - mix) : 0) + (i < w.length ? w[i] * mix : 0);
    return o;
  });
}

// ---------------------------------------------------------------- envelopes

/** amplitude envelope follower with separate attack and release (ms) */
export function envFollow(x: Float32Array, sr: number, attMs: number, relMs: number): Float32Array {
  const ka = 1 - Math.exp(-1 / (Math.max(0.05, attMs) * 0.001 * sr)), kr = 1 - Math.exp(-1 / (Math.max(0.05, relMs) * 0.001 * sr));
  const o = new Float32Array(x.length);
  let e = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); e += (a > e ? ka : kr) * (a - e); o[i] = e; }
  return o;
}
/** how much of a transient each sample is in, 0..1 (fast minus slow envelope, held for `holdMs`) */
export function transientness(x: Float32Array, sr: number, holdMs = 30): Float32Array {
  const kf = 1 - Math.exp(-1 / (0.002 * sr)), ks = 1 - Math.exp(-1 / (0.06 * sr)), kr = 1 - Math.exp(-1 / ((holdMs / 1000) * sr));
  const o = new Float32Array(x.length);
  let ef = 0, es = 0, hold = 0, pk = 1e-9;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); ef += kf * (a - ef); es += ks * (a - es); const d = Math.max(0, ef - es); hold = Math.max(d, hold + kr * (d - hold)); o[i] = hold; pk = Math.max(pk, hold); }
  for (let i = 0; i < x.length; i++) o[i] = Math.min(1, (o[i] / pk) * 3);
  return o;
}

// ---------------------------------------------------------------- filters

export type SvfMode = 'lp' | 'hp' | 'bp' | 'notch';
/** state-variable filter (TPT); `fc` may change over time: a function of the sample index, read every 16 samples */
export function svf(x: Float32Array, sr: number, fc: number | ((n: number) => number), q: number, mode: SvfMode): Float32Array {
  const o = new Float32Array(x.length);
  let ic1 = 0, ic2 = 0, g = 0, k = 1 / Math.max(0.05, q), a1 = 0, a2 = 0, a3 = 0;
  const set = (f: number) => { g = Math.tan((Math.PI * Math.min(sr * 0.49, Math.max(5, f))) / sr); a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2; };
  const fn = typeof fc === 'function' ? fc : null;
  set(fn ? fn(0) : (fc as number));
  for (let n = 0; n < x.length; n++) {
    if (fn && (n & 15) === 0) set(fn(n));
    const v3 = x[n] - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
    o[n] = mode === 'lp' ? v2 : mode === 'bp' ? v1 : mode === 'hp' ? x[n] - k * v1 - v2 : x[n] - k * v1;
  }
  return o;
}
/** splits into bands that add back up exactly: low = 4th-order low-pass, the rest by subtraction */
export function splitBands(x: Float32Array, sr: number, cuts: number[]): Float32Array[] {
  const out: Float32Array[] = [];
  let rest = x;
  for (const f of cuts) {
    const lo = svf(svf(rest, sr, f, 0.7071, 'lp'), sr, f, 0.7071, 'lp');
    const hi = new Float32Array(rest.length);
    for (let i = 0; i < rest.length; i++) hi[i] = rest[i] - lo[i];
    out.push(lo);
    rest = hi;
  }
  out.push(rest);
  return out;
}
/** read a signal at a fractional position (4-point cubic), silence outside */
export function readAt(d: Float32Array, p: number): number {
  const n = d.length;
  if (p < 0 || p > n - 1) return 0;
  const i = Math.floor(p), f = p - i;
  const y0 = d[i > 0 ? i - 1 : 0], y1 = d[i], y2 = d[i + 1 < n ? i + 1 : n - 1], y3 = d[i + 2 < n ? i + 2 : n - 1];
  return ((((0.5 * (y3 - y0) + 1.5 * (y1 - y2)) * f + (y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3)) * f + 0.5 * (y2 - y0)) * f) + y1;
}
/**
 * A bank of two-pole resonators (unity gain at resonance), each with frequency, T60 and level, that may glide:
 * `ratioAt(n)` scales every frequency at sample n (read every 32 samples). Input is mono or per channel; pans spread the modes.
 */
export function resonatorBank(input: Float32Array[], sr: number, total: number, modes: { f: number; t60: number; a: number; pan?: number }[], ratioAt?: (n: number) => number): Float32Array[] {
  const out = [new Float32Array(total), new Float32Array(total)];
  const B = 32;
  for (const m of modes) {
    const pan = m.pan ?? 0.5, gp = [Math.cos(pan * Math.PI * 0.5), Math.sin(pan * Math.PI * 0.5)];
    const r = Math.exp(-6.907755 / (Math.max(0.01, m.t60) * sr));
    for (let c = 0; c < 2; c++) {
      const d = input[Math.min(c, input.length - 1)], o = out[c];
      let y1 = 0, y2 = 0, c1 = 0, c2 = -r * r, g = 0;
      for (let n = 0; n < total; n++) {
        if (n % B === 0) {
          const f = Math.min(sr * 0.45, Math.max(10, m.f * (ratioAt ? ratioAt(n) : 1)));
          const w = (2 * Math.PI * f) / sr;
          c1 = 2 * r * Math.cos(w);
          g = (1 - r) * Math.sqrt(1 - 2 * r * Math.cos(2 * w) + r * r) * m.a;
        }
        const y = (n < d.length ? d[n] : 0) * g + c1 * y1 + c2 * y2;
        y2 = y1; y1 = y;
        o[n] += y * gp[c];
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- STFT with phases, for masking

export const hannW = (N: number) => {
  const w = new Float64Array(N);
  for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  return w;
};
export interface Spec { N: number; hop: number; T: number; K: number; re: Float32Array[]; im: Float32Array[] }
export function stft(x: Float32Array, N: number): Spec {
  const hop = N >> 2, K = N / 2 + 1, w = hannW(N);
  const T = Math.ceil((x.length + N) / hop);
  const re: Float32Array[] = [], im: Float32Array[] = [];
  const br = new Float64Array(N), bi = new Float64Array(N);
  for (let t = 0; t < T; t++) {
    const s = t * hop - N;
    for (let i = 0; i < N; i++) { const j = s + i; br[i] = j >= 0 && j < x.length ? x[j] * w[i] : 0; bi[i] = 0; }
    fftC(br, bi, false);
    const r = new Float32Array(K), q = new Float32Array(K);
    for (let k = 0; k < K; k++) { r[k] = br[k]; q[k] = bi[k]; }
    re.push(r); im.push(q);
  }
  return { N, hop, T, K, re, im };
}
export function istft(S: Spec, len: number): Float32Array {
  const { N, hop, T, K } = S, w = hannW(N);
  const out = new Float32Array(len);
  const br = new Float64Array(N), bi = new Float64Array(N);
  const norm = 1 / (N * 1.5);
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < K; k++) { br[k] = S.re[t][k]; bi[k] = S.im[t][k]; }
    bi[0] = 0; bi[N / 2] = 0;
    for (let k = 1; k < N / 2; k++) { br[N - k] = br[k]; bi[N - k] = -bi[k]; }
    fftC(br, bi, true);
    const s = t * hop - N;
    for (let i = 0; i < N; i++) { const j = s + i; if (j >= 0 && j < len) out[j] += br[i] * w[i] * norm; }
  }
  return out;
}
export const magsOf = (S: Spec) => S.re.map((r, t) => { const m = new Float32Array(S.K); for (let k = 0; k < S.K; k++) m[k] = Math.hypot(r[k], S.im[t][k]); return m; });
/** median of the first n values of buf (sorted in place by insertion: n is small) */
export function medianN(buf: Float64Array, n: number): number {
  for (let i = 1; i < n; i++) { const x = buf[i]; let j = i - 1; while (j >= 0 && buf[j] > x) { buf[j + 1] = buf[j]; j--; } buf[j + 1] = x; }
  return buf[n >> 1];
}
export const median = (a: number[]) => { const b = a.slice().sort((x, y) => x - y); return b[b.length >> 1]; };
/** harmonic (steady) share of every bin, 0..1, by median filtering across time and across frequency */
export function harmonicMask(S: Float32Array[], W = 8): Float32Array[] {
  const T = S.length, K = S[0]?.length ?? 0;
  const cb = new Float64Array(2 * W + 1), rb = new Float64Array(2 * W + 1);
  return S.map((frame, t) => {
    const m = new Float32Array(K);
    for (let k = 0; k < K; k++) {
      let nc = 0, nr = 0;
      for (let d = -W; d <= W; d++) { const tt = t + d; if (tt >= 0 && tt < T) cb[nc++] = S[tt][k]; const kk = k + d; if (kk >= 0 && kk < K) rb[nr++] = frame[kk]; }
      const H = medianN(cb, nc), Pp = medianN(rb, nr), den = H * H + Pp * Pp;
      m[k] = den > 0 ? (H * H) / den : 0.5;
    }
    return m;
  });
}
/** applies a per-frame, per-bin gain to every channel (the mask was computed once, e.g. on the mono sum) */
export function applyMask(ch: Float32Array[], N: number, gain: Float32Array[], len: number): Float32Array[] {
  return ch.map((d) => {
    const X = stft(padTo(d, len), N);
    for (let t = 0; t < X.T && t < gain.length; t++) for (let k = 0; k < X.K; k++) { X.re[t][k] *= gain[t][k]; X.im[t][k] *= gain[t][k]; }
    return istft(X, len);
  });
}

// ---------------------------------------------------------------- time stretching without pitch change

/**
 * WSOLA: Hann grains of `grainMs` at 75 % output overlap; `stretchAt(inputPos)` > 1 slows the input down there.
 * Each grain is placed at the best match (±¼ grain) to the natural continuation of the previous one.
 */
export function wsola(ch: Float32Array[], sr: number, stretchAt: (pos: number) => number, grainMs: number, maxStretch: number): Float32Array[] {
  const len = ch[0].length, mono = monoOf(ch);
  const G = Math.max(64, Math.round((grainMs / 1000) * sr)), Ho = G >> 2, tol = G >> 2;
  const win = hannW(G);
  const est = Math.ceil(len * Math.max(1, maxStretch)) + G * 2;
  const out = ch.map(() => new Float32Array(est));
  const wsum = new Float32Array(est);
  let pin = 0, prevPos = -1, o = 0;
  while (pin < len && o + G < est) {
    let pos = Math.round(pin);
    if (prevPos >= 0) {
      const nat = prevPos + Ho;
      let best = 0, bestScore = -Infinity;
      for (let d = -tol; d <= tol; d += 2) {
        const p = pos + d;
        if (p < 0 || p + G >= len) continue;
        let sc = 0;
        for (let i = 0; i < G; i += 4) { const q = nat + i; if (q >= len) break; sc += mono[p + i] * mono[q]; }
        if (sc > bestScore) { bestScore = sc; best = d; }
      }
      pos = Math.max(0, Math.min(len - 1, pos + best));
    }
    for (let c = 0; c < ch.length; c++) { const d = ch[c], oc = out[c]; for (let i = 0; i < G; i++) { const j = pos + i; if (j < len) oc[o + i] += d[j] * win[i]; } }
    for (let i = 0; i < G; i++) wsum[o + i] += win[i];
    prevPos = pos;
    pin += Ho / Math.max(1e-3, stretchAt(pin));
    o += Ho;
  }
  const outLen = Math.min(est, o + G);
  return out.map((c) => { const r = c.slice(0, outLen); for (let i = 0; i < outLen; i++) if (wsum[i] > 1e-3) r[i] /= wsum[i]; return r; });
}
