/**
 * Phase-vocoder framework (Tier B). A sound becomes frames of bin magnitudes and TRUE frequencies
 * (in bin units, so a steady partial between bins k and k+1 reports e.g. k+0.4). Operations edit or
 * remap those frames, and synthesis re-integrates phase from the frequencies, so remapped partials
 * stay coherent. Window: periodic Hann, 4x overlap.
 */

export interface PV {
  N: number;
  hop: number;
  sr: number;
  /** length of the sound in samples this analysis represents */
  len: number;
  mag: Float32Array[];
  /** true frequency per bin, in bin units */
  fr: Float32Array[];
  /** phase of frame 0 (for faithful resynthesis) */
  ph0: Float32Array;
}

const tables = new Map<number, { cos: Float64Array; sin: Float64Array; rev: Uint32Array }>();
function tableFor(N: number) {
  let t = tables.get(N);
  if (!t) {
    const cos = new Float64Array(N / 2);
    const sin = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / N);
      sin[i] = Math.sin((2 * Math.PI * i) / N);
    }
    const rev = new Uint32Array(N);
    const bits = Math.log2(N);
    for (let i = 0; i < N; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      rev[i] = r;
    }
    t = { cos, sin, rev };
    tables.set(N, t);
  }
  return t;
}

/** in-place complex FFT; the inverse is unscaled */
export function fftC(re: Float64Array, im: Float64Array, inverse: boolean) {
  const N = re.length;
  const { cos, sin, rev } = tableFor(N);
  for (let i = 0; i < N; i++) {
    const j = rev[i];
    if (j > i) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  const sgn = inverse ? 1 : -1;
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1;
    const step = N / size;
    for (let i = 0; i < N; i += size) {
      for (let k = 0, w = 0; k < half; k++, w += step) {
        const wr = cos[w];
        const wi = sgn * sin[w];
        const a = i + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

const hann = (N: number) => {
  const w = new Float64Array(N);
  for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  return w;
};
const wrapPi = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

export function analysePV(x: Float32Array, sr: number, N: number): PV {
  const hop = N >> 2;
  const off = N - hop;
  const len = x.length;
  const T = Math.floor((len - 1 + off) / hop) + 1;
  const K = N / 2 + 1;
  const w = hann(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const mag: Float32Array[] = [];
  const fr: Float32Array[] = [];
  const prev = new Float64Array(K);
  const ph0 = new Float32Array(K);
  for (let t = 0; t < T; t++) {
    const start = t * hop - off;
    for (let i = 0; i < N; i++) {
      const j = start + i;
      re[i] = j >= 0 && j < len ? x[j] * w[i] : 0;
      im[i] = 0;
    }
    fftC(re, im, false);
    const m = new Float32Array(K);
    const f = new Float32Array(K);
    for (let k = 0; k < K; k++) {
      m[k] = Math.hypot(re[k], im[k]);
      const ph = Math.atan2(im[k], re[k]);
      if (t === 0) {
        ph0[k] = ph;
        f[k] = k;
      } else {
        const dev = wrapPi(ph - prev[k] - (2 * Math.PI * k * hop) / N);
        f[k] = k + (dev * N) / (2 * Math.PI * hop);
      }
      prev[k] = ph;
    }
    mag.push(m);
    fr.push(f);
  }
  return { N, hop, sr, len, mag, fr, ph0 };
}

export function synthPV(pv: PV, outLen: number): Float32Array {
  const { N, hop } = pv;
  const K = N / 2 + 1;
  const T = pv.mag.length;
  const off = N - hop;
  const w = hann(N);
  const out = new Float64Array((T - 1) * hop + N);
  const phase = new Float64Array(K);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let k = 0; k < K; k++) phase[k] = pv.ph0[k];
  for (let t = 0; t < T; t++) {
    const m = pv.mag[t];
    const f = pv.fr[t];
    if (t > 0) for (let k = 0; k < K; k++) phase[k] += (2 * Math.PI * f[k] * hop) / N;
    for (let k = 0; k < K; k++) {
      const a = m[k];
      re[k] = a * Math.cos(phase[k]);
      im[k] = a * Math.sin(phase[k]);
    }
    for (let k = 1; k < N / 2; k++) {
      re[N - k] = re[k];
      im[N - k] = -im[k];
    }
    im[0] = 0;
    im[N / 2] = 0;
    fftC(re, im, true);
    const base = t * hop;
    for (let i = 0; i < N; i++) out[base + i] += (re[i] / N) * w[i];
  }
  const o = new Float32Array(outLen);
  const norm = 1 / 1.5;
  for (let i = 0; i < outLen; i++) {
    const j = i + off;
    o[i] = j < out.length ? out[j] * norm : 0;
  }
  return o;
}

export const emptyFrames = (T: number, K: number): { mag: Float32Array[]; fr: Float32Array[] } => {
  const mag: Float32Array[] = [];
  const fr: Float32Array[] = [];
  for (let t = 0; t < T; t++) {
    mag.push(new Float32Array(K));
    const f = new Float32Array(K);
    for (let k = 0; k < K; k++) f[k] = k;
    fr.push(f);
  }
  return { mag, fr };
};

/** Move every partial to a new frequency (bin units). Collisions keep the louder one. */
export function remap(pv: PV, map: (f: number, k: number, t: number) => number): PV {
  const K = pv.N / 2 + 1;
  const { mag, fr } = emptyFrames(pv.mag.length, K);
  for (let t = 0; t < pv.mag.length; t++) {
    const m = pv.mag[t];
    const f = pv.fr[t];
    for (let k = 0; k < K; k++) {
      if (m[k] <= 1e-9) continue;
      const nf = map(f[k], k, t);
      const nk = Math.round(nf);
      if (nk < 0 || nk >= K) continue;
      if (m[k] > mag[t][nk]) {
        mag[t][nk] = m[k];
        fr[t][nk] = nf;
      }
    }
  }
  return { ...pv, mag, fr };
}

/** Spectral envelope: box average over a width that grows with frequency (log-ish); `bw` is a fraction of the bin index. */
export function envelopeOf(m: Float32Array, bw: number, minHalf = 2): Float32Array {
  const K = m.length;
  const pre = new Float64Array(K + 1);
  for (let k = 0; k < K; k++) pre[k + 1] = pre[k] + m[k];
  const o = new Float32Array(K);
  for (let k = 0; k < K; k++) {
    const h = Math.max(minHalf, Math.round(k * bw));
    const lo = Math.max(0, k - h);
    const hi = Math.min(K - 1, k + h);
    o[k] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
  }
  return o;
}

export const cloneFrames = (pv: PV): PV => ({ ...pv, mag: pv.mag.map((m) => m.slice()), fr: pv.fr.map((f) => f.slice()) });
