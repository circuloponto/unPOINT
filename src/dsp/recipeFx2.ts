/**
 * Recipes, stages 3–4: Harmonic excavation (spectral), Inertia (resonant / feedback), Elastic deformation (time),
 * Acoustic excavation (room).
 * Same contract as recipeFx.ts: ordinary modules on the 'recipes' tab with a `recipe` description.
 */
import type { ModuleDef, Values } from './types';
import { fftC } from './stft';
import { spectralPeaks } from './recipeFx';
import { rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const ms = (v: number) => `${Math.round(v)} ms`;
const pct = (v: number) => `${Math.round(v)}%`;
const dbf = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;

const monoOf = (ch: Float32Array[]) => {
  const len = ch[0].length, m = new Float32Array(len);
  for (const c of ch) for (let i = 0; i < len; i++) m[i] += c[i] / ch.length;
  return m;
};
const rms = (ch: Float32Array[]) => {
  let s = 0, n = 0;
  for (const c of ch) { for (let i = 0; i < c.length; i++) s += c[i] * c[i]; n += c.length; }
  return Math.sqrt(s / Math.max(1, n));
};
/** brings `out` to the loudness (RMS) of `ref`, never past −0.2 dBFS peak */
function matchLevel(out: Float32Array[], ref: Float32Array[]) {
  const ro = rms(out), rr = rms(ref);
  let g = ro > 0 ? rr / ro : 1;
  let pk = 0;
  for (const c of out) for (let i = 0; i < c.length; i++) pk = Math.max(pk, Math.abs(c[i]));
  if (pk * g > 0.977) g = 0.977 / pk;
  for (const c of out) for (let i = 0; i < c.length; i++) c[i] *= g;
}

// ---------------------------------------------------------------- a plain STFT with phases, for masking

const hannW = (N: number) => {
  const w = new Float64Array(N);
  for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  return w;
};

interface Spec { N: number; hop: number; T: number; K: number; re: Float32Array[]; im: Float32Array[] }

function stft(x: Float32Array, N: number): Spec {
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

function istft(S: Spec, len: number): Float32Array {
  const { N, hop, T, K } = S, w = hannW(N);
  const out = new Float32Array(len);
  const br = new Float64Array(N), bi = new Float64Array(N);
  const norm = 1 / (N * 1.5); // inverse FFT scale, and Hann² at 75 % overlap sums to 1.5
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < K; k++) { br[k] = S.re[t][k]; bi[k] = S.im[t][k]; }
    for (let k = 1; k < N / 2; k++) { br[N - k] = br[k]; bi[N - k] = -bi[k]; }
    fftC(br, bi, true);
    const s = t * hop - N;
    for (let i = 0; i < N; i++) { const j = s + i; if (j >= 0 && j < len) out[j] += br[i] * w[i] * norm; }
  }
  return out;
}

function median(a: number[]): number {
  const b = a.slice().sort((x, y) => x - y);
  return b[b.length >> 1];
}
/** median of the first n values of buf (sorted in place by insertion: n is small) */
function medianN(buf: Float64Array, n: number): number {
  for (let i = 1; i < n; i++) { const x = buf[i]; let j = i - 1; while (j >= 0 && buf[j] > x) { buf[j + 1] = buf[j]; j--; } buf[j + 1] = x; }
  return buf[n >> 1];
}

// ---------------------------------------------------------------- Harmonic excavation

const harmonicExcavation: ModuleDef = {
  id: 'recipe-harmonic-excavation',
  tab: 'recipes',
  name: 'Harmonic excavation',
  blurb: 'pushes down what dominates so the quieter partials and resonances surface',
  about:
    'Splits the sound into its steady, pitched part (partials, resonances) and its noisy, percussive part, and lowers the components that dominate each moment, so what was hidden under them comes up: faint partials, body resonances, the room. You choose the balance between the pitched and the noisy part, how hard the dominant components are pushed down, and how much of what was removed is kept underneath.',
  recipe: {
    family: 'C · Spectral transformation',
    category: 'spectral (STFT masking, harmonic/percussive split)',
    version: 1,
    stochastic: false,
    dsp: 'STFT (Hann, chosen window, 75 % overlap) of each channel; the mask is computed on the mono sum and applied to every channel with phases untouched. Harmonic/percussive split by median filtering of the magnitude: across 17 frames (harmonic) and across 17 bins (percussive), soft masks H²/(H²+P²) and P²/(H²+P²), weighted by the balance. Dominant suppression is a spectral compression inside the chosen frequency range: each bin is moved toward the frame’s median magnitude in that range, target = S^(1−c)·floor^c, boost capped at +12 dB·c. What the compression removed is added back at the residual level. Overlap-add resynthesis, then matched to the input’s RMS loudness (peak capped at −0.2 dBFS).',
    limits: 'Median filtering smears short events a little; with a 4096 window attacks soften. Strong compression raises the noise floor along with the hidden partials, so a noisy recording gets noisier. The split between harmonic and percussive is an estimate, not a true separation. Long sounds take a few seconds to render.',
  },
  params: [
    { kind: 'num', id: 'supp', label: 'Push down what dominates', min: 0, max: 100, step: 1, def: 60, fmt: pct },
    { kind: 'num', id: 'bal', label: 'Noisy ← balance → pitched', min: -100, max: 100, step: 1, def: 40, fmt: (v) => (v === 0 ? 'both' : v > 0 ? `pitched ${Math.round(v)}%` : `noisy ${Math.round(-v)}%`) },
    { kind: 'num', id: 'resid', label: 'What was removed, kept at', min: -60, max: 0, step: 0.5, def: -24, fmt: dbf },
    { kind: 'num', id: 'lo', label: 'From (Hz)', min: 20, max: 8000, step: 1, def: 60, fmt: (v) => `${Math.round(v)} Hz` },
    { kind: 'num', id: 'hi', label: 'To (Hz)', min: 200, max: 20000, step: 10, def: 12000, fmt: (v) => `${Math.round(v)} Hz` },
    { kind: 'sel', id: 'win', label: 'Analysis window', options: [{ value: '1024', label: '1024 (sharper in time)' }, { value: '2048', label: '2048' }, { value: '4096', label: '4096 (sharper in pitch)' }], def: '2048' },
  ],
  summary: (v) => [`push down ${pct(num(v, 'supp'))}, balance ${Math.round(num(v, 'bal'))}`, `${Math.round(num(v, 'lo'))}–${Math.round(num(v, 'hi'))} Hz, residual ${dbf(num(v, 'resid'))}`, `window ${String(v.win)}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length;
    const N = Number(v.win) || 2048;
    const c = num(v, 'supp') / 100, bal = num(v, 'bal') / 100, resid = Math.pow(10, num(v, 'resid') / 20);
    const lo = Math.min(num(v, 'lo'), num(v, 'hi') - 10), hi = num(v, 'hi');
    const M = stft(monoOf(a.ch), N);
    const { T, K } = M;
    const kLo = Math.max(1, Math.floor((lo * N) / sr)), kHi = Math.min(K - 1, Math.ceil((hi * N) / sr));
    const S = M.re.map((r, t) => { const m = new Float32Array(K); for (let k = 0; k < K; k++) m[k] = Math.hypot(r[k], M.im[t][k]); return m; });

    // harmonic / percussive masks by median filtering
    const W = 8;
    const colB = new Float64Array(2 * W + 1), rowB = new Float64Array(2 * W + 1);
    const gain: Float32Array[] = [];
    const hG = bal >= 0 ? 1 : 1 + bal, pG = bal <= 0 ? 1 : 1 - bal;
    for (let t = 0; t < T; t++) {
      const g = new Float32Array(K).fill(1);
      // the frame's floor inside the range, for the compression
      const band: number[] = [];
      for (let k = kLo; k <= kHi; k++) band.push(S[t][k]);
      const floor = Math.max(1e-9, band.length ? median(band) : 1e-9);
      for (let k = 0; k < K; k++) {
        let nc = 0, nr = 0;
        for (let d = -W; d <= W; d++) { const tt = t + d; if (tt >= 0 && tt < T) colB[nc++] = S[tt][k]; const kk = k + d; if (kk >= 0 && kk < K) rowB[nr++] = S[t][kk]; }
        const H = medianN(colB, nc), P = medianN(rowB, nr);
        const den = H * H + P * P;
        const mh = den > 0 ? (H * H) / den : 0.5;
        let gk = mh * hG + (1 - mh) * pG;
        if (k >= kLo && k <= kHi && c > 0 && S[t][k] > 0) {
          const target = Math.pow(S[t][k], 1 - c) * Math.pow(floor, c);
          let gc = Math.min(target / S[t][k], Math.pow(10, (12 * c) / 20));
          if (gc < 1) gc = gc + resid * (1 - gc); // keep some of what was pushed down
          gk *= gc;
        }
        g[k] = gk;
      }
      gain.push(g);
    }

    const out = a.ch.map((d) => {
      const X = stft(d, N);
      for (let t = 0; t < T; t++) for (let k = 0; k < K; k++) { X.re[t][k] *= gain[t][k]; X.im[t][k] *= gain[t][k]; }
      return istft(X, len);
    });
    matchLevel(out, a.ch);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- Inertia

const inertia: ModuleDef = {
  id: 'recipe-inertia',
  tab: 'recipes',
  name: 'Inertia',
  blurb: 'the resonances keep moving after the sound stops, as if they had momentum',
  about:
    'The sound sets a bank of resonators tuned to its own strongest frequencies, plus a feedback network of delays, into motion. When the sound ends they do not just ring out: they keep going and drift, slowing down (falling in pitch), rising, or swinging, more and more as the energy runs out, like a heavy wheel still turning. Higher frequencies lose energy faster.',
  recipe: {
    family: 'E · Energetic transformation',
    category: 'resonant / modal + feedback delay network',
    version: 1,
    stochastic: false,
    dsp: 'Modes: the strongest spectral peaks of the sound (phase-vocoder analysis, as Crystallisation), each a two-pole resonator with T60 decay shortened for higher modes by the damping, coefficients recomputed every 32 samples so the frequency can glide. Network: 8 delay lines (prime lengths, 31–97 ms), Householder feedback matrix, one-pole low-pass in each loop (damping), loop gain = feedback; the read positions are scaled by the same drift so the network glides with the modes. Drift: the pitch offset follows a curve over time after the sound ends (u from 0 at the end to 1 at the end of the tail): steady u, accelerating u^(1+3·momentum) reversed into an ease-in, or swing sin(π·u); a few cents of drift start already while the sound plays, in proportion to momentum. Modes and network are mixed by the density control, the whole wet signal is matched to the input loudness, then mixed with the dry.',
    limits: 'Needs a sound with some spectral peaks to tune the modes; pure noise gives a generic resonance. Very high feedback with long decays can build up a ringing that dominates; the level matching keeps it in range but not always pleasant. Drift is a smooth curve, not a physical simulation.',
  },
  params: [
    { kind: 'num', id: 'decay', label: 'Ring time (T60)', min: 0.3, max: 30, step: 0.1, def: 6, fmt: (v) => `${v.toFixed(1)} s` },
    { kind: 'num', id: 'modes', label: 'Resonators', min: 2, max: 48, step: 1, def: 12, fmt: (v) => `${v}` },
    { kind: 'num', id: 'dens', label: 'Resonators ← → delay network', min: 0, max: 100, step: 1, def: 35, fmt: (v) => `${Math.round(100 - v)} / ${Math.round(v)}` },
    { kind: 'num', id: 'fb', label: 'Network feedback', min: 0, max: 98, step: 1, def: 85, fmt: pct },
    { kind: 'num', id: 'damp', label: 'High frequencies lose energy faster', min: 0, max: 100, step: 1, def: 50, fmt: pct },
    { kind: 'num', id: 'drift', label: 'Pitch drift by the end', min: -24, max: 24, step: 0.1, def: -5, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} st` },
    { kind: 'sel', id: 'curve', label: 'Drift shape', options: [{ value: 'accel', label: 'gathers speed (momentum)' }, { value: 'steady', label: 'steady' }, { value: 'swing', label: 'swings and comes back' }], def: 'accel' },
    { kind: 'num', id: 'mom', label: 'Momentum', min: 0, max: 100, step: 1, def: 50, fmt: pct },
    { kind: 'num', id: 'mix', label: 'Inertia / dry', min: 0, max: 100, step: 1, def: 70, fmt: pct },
  ],
  summary: (v) => [`ring ${num(v, 'decay').toFixed(1)} s, ${num(v, 'modes')} resonators`, `drift ${num(v, 'drift').toFixed(1)} st, ${String(v.curve)}`, `${pct(num(v, 'mix'))} wet`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length;
    const T60 = num(v, 'decay'), dens = num(v, 'dens') / 100, fb = num(v, 'fb') / 100, damp = num(v, 'damp') / 100;
    const drift = num(v, 'drift'), mom = num(v, 'mom') / 100, mix = num(v, 'mix') / 100, curve = String(v.curve);
    const tail = Math.round(T60 * 1.1 * sr), total = len + tail;
    const mono = monoOf(a.ch);
    const src = a.ch.length > 1 ? [a.ch[0], a.ch[1]] : [a.ch[0], a.ch[0]];

    // pitch offset (semitones) at sample n
    const early = 0.04 * mom; // a little drift already while the sound plays
    const shape = (u: number) => (curve === 'steady' ? u : curve === 'swing' ? Math.sin(Math.PI * u) : Math.pow(u, 1 + 3 * mom));
    const stAt = (n: number) => (n < len ? drift * early * (n / Math.max(1, len)) : drift * (early + (1 - early) * shape(Math.min(1, (n - len) / tail))));
    const B = 32, nb = Math.ceil(total / B);
    const ratio = new Float32Array(nb + 1);
    for (let b = 0; b <= nb; b++) ratio[b] = Math.pow(2, stAt(b * B) / 12);

    const wet = [new Float32Array(total), new Float32Array(total)];
    // 1. modes, gliding with the drift
    const modes = spectralPeaks(mono, sr, Math.round(num(v, 'modes')), 40);
    const f0 = modes.length ? modes[0].f : 100;
    if (dens < 1) modes.forEach((m, i) => {
      const t60 = Math.max(0.05, T60 * Math.pow(f0 / m.f, damp * 0.8));
      const r = Math.exp(-6.907755 / (t60 * sr));
      const pan = 0.5 + (i % 2 ? 0.3 : -0.3);
      const gp = [Math.cos(pan * Math.PI * 0.5), Math.sin(pan * Math.PI * 0.5)];
      for (let c = 0; c < 2; c++) {
        const d = src[c], o = wet[c];
        let y1 = 0, y2 = 0;
        for (let b = 0; b < nb; b++) {
          const f = Math.min(sr * 0.45, m.f * ratio[b]);
          const w = (2 * Math.PI * f) / sr;
          const c1 = 2 * r * Math.cos(w), c2 = -r * r;
          const g = (1 - r) * Math.sqrt(1 - 2 * r * Math.cos(2 * w) + r * r) * Math.sqrt(m.a) * (1 - dens);
          const end = Math.min(total, (b + 1) * B);
          for (let n = b * B; n < end; n++) {
            const y = (n < len ? d[n] : 0) * g + c1 * y1 + c2 * y2;
            y2 = y1; y1 = y;
            o[n] += y * gp[c];
          }
        }
      }
    });

    // 2. the feedback delay network, its delays scaled by the same drift (longer = lower)
    if (dens > 0) {
      const L = [31, 37, 43, 53, 61, 71, 83, 97].map((m) => Math.round((m / 1000) * sr));
      const size = Math.max(...L) * 8 + 4;
      const lines = L.map(() => new Float32Array(size));
      const lp = new Float64Array(8);
      const a1 = Math.exp((-2 * Math.PI * (12000 * Math.pow(0.08, damp))) / sr);
      const g = Math.min(0.995, fb) * Math.pow(10, -3 * ((L.reduce((p, q) => p + q, 0) / 8 / sr) / T60)); // decay toward T60
      let w = 0;
      const outs = new Float64Array(8);
      for (let n = 0; n < total; n++) {
        const r = ratio[(n / B) | 0];
        const inL = n < len ? src[0][n] : 0, inR = n < len ? src[1][n] : 0;
        let sum = 0;
        for (let j = 0; j < 8; j++) {
          // fractional read, delay longer when the pitch has fallen
          const dly = Math.min(size - 2, L[j] / r);
          let p = w - dly; if (p < 0) p += size;
          const i0 = p | 0, fr = p - i0, i1 = (i0 + 1) % size;
          let y = lines[j][i0] * (1 - fr) + lines[j][i1] * fr;
          lp[j] = y * (1 - a1) + lp[j] * a1; y = lp[j];
          outs[j] = y; sum += y;
        }
        const h = (2 / 8) * sum; // Householder: y - (2/N)·sum
        for (let j = 0; j < 8; j++) lines[j][w] = (outs[j] - h) * g + (j % 2 ? inR : inL) * 0.35;
        wet[0][n] += (outs[0] + outs[2] + outs[4] + outs[6]) * dens * 0.5;
        wet[1][n] += (outs[1] + outs[3] + outs[5] + outs[7]) * dens * 0.5;
        if (++w >= size) w = 0;
      }
    }

    matchLevel(wet, a.ch);
    const out = [new Float32Array(total), new Float32Array(total)];
    for (let c = 0; c < 2; c++) for (let n = 0; n < total; n++) out[c][n] = (n < len ? src[c][n] * (1 - mix) : 0) + wet[c][n] * mix;
    const fe = Math.min(total, Math.round(0.02 * sr));
    for (const c of out) for (let i = 0; i < fe; i++) c[total - 1 - i] *= i / fe;
    let pk = 0;
    for (const c of out) for (let i = 0; i < total; i++) pk = Math.max(pk, Math.abs(c[i]));
    if (pk > 0.977) { const k = 0.977 / pk; for (const c of out) for (let i = 0; i < total; i++) c[i] *= k; }
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- Elastic deformation

const elasticDeformation: ModuleDef = {
  id: 'recipe-elastic-deformation',
  tab: 'recipes',
  name: 'Elastic deformation',
  blurb: 'stretches some regions and squeezes others, without changing pitch',
  about:
    'The sound is treated like an elastic band pulled unevenly: some regions slow down and stretch, others speed up and squeeze, with smooth transitions between, and the pitch stays where it is. Attacks can be protected so they keep their snap while the rest deforms. The same seed always gives the same deformation.',
  recipe: {
    family: 'B · Physical deformation',
    category: 'time-domain (variable-rate WSOLA)',
    version: 1,
    stochastic: true,
    dsp: 'A local stretch factor along the input, 2^(overall + amount·n(x)), where n(x) is a smooth seeded curve (cosine-interpolated random values at evenly spaced points; the number of points sets how many regions). Where the input has a transient (fast minus slow envelope), the factor is pulled toward 1 by the transient protection. Resynthesis by WSOLA: Hann grains of the chosen size at 75 % output overlap; each grain is read from the input at the position the stretch map gives, shifted within ±¼ grain to the best match (correlation on the mono sum, decimated) with the natural continuation of the previous grain, which keeps the waveform continuous and the pitch unchanged. Overlap-add normalised by the window sum, then matched to the input loudness.',
    limits: 'Strong stretching of noisy or dense sounds gives a slightly grainy, chorused texture; very large grains blur attacks, very small ones buzz. Pitched sounds keep their pitch well; complex mixtures can smear. The output length is the sum of the local stretches, so it changes with the settings.',
  },
  params: [
    { kind: 'num', id: 'amount', label: 'Deformation (how unevenly)', min: 0, max: 3, step: 0.05, def: 1.2, fmt: (v) => `±${v.toFixed(2)} oct` },
    { kind: 'num', id: 'bias', label: 'Overall (− squeezed, + stretched)', min: -2, max: 2, step: 0.05, def: 0.3, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} oct` },
    { kind: 'num', id: 'regions', label: 'Regions', min: 2, max: 40, step: 1, def: 6, fmt: (v) => `${v}` },
    { kind: 'num', id: 'grain', label: 'Grain size', min: 15, max: 250, step: 1, def: 70, fmt: ms },
    { kind: 'num', id: 'protect', label: 'Protect attacks', min: 0, max: 100, step: 1, def: 70, fmt: pct },
    { kind: 'num', id: 'seed', label: 'Seed (same seed = same deformation)', min: 1, max: 9999, step: 1, def: 1, fmt: (v) => `${v}` },
  ],
  summary: (v) => [`±${num(v, 'amount').toFixed(2)} oct over ${num(v, 'regions')} regions`, `overall ${num(v, 'bias').toFixed(2)} oct, grain ${ms(num(v, 'grain'))}`, `protect ${pct(num(v, 'protect'))}, seed ${num(v, 'seed')}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length;
    const amount = num(v, 'amount'), bias = num(v, 'bias'), regions = Math.max(2, Math.round(num(v, 'regions')));
    const protect = num(v, 'protect') / 100;
    const G = Math.max(64, Math.round((num(v, 'grain') / 1000) * sr)), Ho = G >> 2, tol = G >> 2;
    const R = rng(Math.round(num(v, 'seed')) * 104729 + 3);
    const pts = Array.from({ length: regions + 1 }, () => R() * 2 - 1);
    const mono = monoOf(a.ch);

    // transient strength 0..1 along the input
    const tr = new Float32Array(len);
    if (protect > 0) {
      const kf = 1 - Math.exp(-1 / (0.002 * sr)), ks = 1 - Math.exp(-1 / (0.06 * sr)), kr = 1 - Math.exp(-1 / (0.03 * sr));
      let ef = 0, es = 0, hold = 0, pk = 1e-9;
      for (let i = 0; i < len; i++) { const x = Math.abs(mono[i]); ef += kf * (x - ef); es += ks * (x - es); const d = Math.max(0, ef - es); hold = Math.max(d, hold + kr * (d - hold)); tr[i] = hold; pk = Math.max(pk, hold); }
      for (let i = 0; i < len; i++) tr[i] = Math.min(1, (tr[i] / pk) * 3);
    }
    const factor = (x: number) => {
      const u = Math.min(regions - 1e-9, Math.max(0, (x / len) * regions)), i = Math.floor(u), f = u - i;
      const s = 0.5 - 0.5 * Math.cos(Math.PI * f);
      const n = pts[i] * (1 - s) + pts[i + 1] * s;
      const e = bias + amount * n;
      return Math.pow(2, e * (1 - protect * tr[Math.min(len - 1, Math.max(0, Math.round(x)))]));
    };

    // WSOLA
    const win = hannW(G);
    const est = Math.ceil(len * Math.pow(2, Math.abs(bias) + amount)) + G * 2;
    const C = a.ch.length;
    const out = Array.from({ length: C }, () => new Float32Array(est));
    const wsum = new Float32Array(est);
    let pin = 0, prevPos = -1, o = 0;
    while (pin < len && o + G < est) {
      let pos = Math.round(pin);
      if (prevPos >= 0) {
        // the natural continuation of the last grain, and the best match to it near where the map says to read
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
      for (let c = 0; c < C; c++) {
        const d = a.ch[c], oc = out[c];
        for (let i = 0; i < G; i++) { const j = pos + i; if (j < len) oc[o + i] += d[j] * win[i]; }
      }
      for (let i = 0; i < G; i++) wsum[o + i] += win[i];
      prevPos = pos;
      pin += Ho / factor(pin); // stretch > 1: the input advances slower than the output
      o += Ho;
    }
    const outLen = Math.min(est, o + G);
    const res = out.map((c) => {
      const r = c.slice(0, outLen);
      for (let i = 0; i < outLen; i++) if (wsum[i] > 1e-3) r[i] /= wsum[i];
      return r;
    });
    const fe = Math.min(outLen, Math.round(0.005 * sr));
    for (const c of res) for (let i = 0; i < fe; i++) { c[i] *= i / fe; c[outLen - 1 - i] *= i / fe; }
    matchLevel(res, a.ch);
    return { ch: res, sr };
  },
};

// ---------------------------------------------------------------- Acoustic excavation

/** the room's decay time from the sound itself: median slope of the free decays (drops of 15 dB or more) in a 10 ms envelope */
function estimateT60(x: Float32Array, sr: number): number | null {
  const H = Math.max(1, Math.round(0.01 * sr));
  const e: number[] = [];
  for (let i = 0; i + H <= x.length; i += H) { let a = 0; for (let j = 0; j < H; j++) a += x[i + j] * x[i + j]; e.push(10 * Math.log10(a / H + 1e-12)); }
  const top = e.reduce((m, v) => Math.max(m, v), -240);
  const slopes: number[] = [];
  for (let i = 1; i < e.length - 5; i++) {
    if (!(e[i] >= e[i - 1] && e[i] > e[i + 1]) || e[i] < top - 40) continue;
    let j = i, low = e[i];
    while (j + 1 < e.length && e[j + 1] <= low + 1.5) { j++; low = Math.min(low, e[j]); if (low < top - 70) break; }
    const drop = e[i] - low, secs = (j - i) * 0.01;
    if (drop >= 15 && secs >= 0.05) slopes.push(drop / secs);
    i = j;
  }
  if (!slopes.length) return null;
  return Math.min(10, Math.max(0.15, 60 / median(slopes)));
}

const acousticExcavation: ModuleDef = {
  id: 'recipe-acoustic-excavation',
  tab: 'recipes',
  name: 'Acoustic excavation',
  blurb: 'takes the direct sound away and digs out the room it was recorded in',
  about:
    'Separates, as an estimate, three layers of a recording: the direct sound, the early reflections and the late reverberation of the room. You set the level of each, so the source can recede while its room comes forward; the room can also be extended, ringing on after the sound with the same decay. The room’s decay time is measured from the sound itself, or set by hand.',
  recipe: {
    family: 'F · Environmental / acoustic',
    category: 'spatial / acoustic (statistical reverberation model, STFT)',
    version: 1,
    stochastic: false,
    dsp: 'Decay time: measured from the free decays in a 10 ms energy envelope (median slope of drops of 15 dB or more), or set by hand. STFT (2048 Hann, hop 512). With the exponential decay model, the reverberant power at frame t is predicted from the smoothed power d frames earlier, times e^(−2δ·d·hop), δ = 3·ln10/T60: with d ≈ 50 ms it predicts the late reverb, with d = 1 frame (≈ 11 ms) early + late. Gains (over-subtraction set by separation strength, capped at 1, smoothed over frames) give three masks, direct = 1 − all, early = all − late, late; the output mask is their weighted sum. The room can be extended: a per-bin magnitude envelope of the late layer decays at the room’s rate and is resynthesised with fixed pseudo-random phases where it exceeds the late layer, past the end of the sound. Overlap-add, then matched to the input loudness.',
    limits: 'No impulse response is used and no deconvolution is done: the layers are statistical estimates, so some direct sound leaks into the room and some room stays in the direct. Works on sounds recorded in a space with audible reverberation; on a dry, close recording there is little room to dig out and the result is mostly quieter. Over-subtraction causes faint watery artefacts (musical noise).',
  },
  params: [
    { kind: 'num', id: 'direct', label: 'Direct sound', min: -60, max: 6, step: 0.5, def: -20, fmt: dbf },
    { kind: 'num', id: 'early', label: 'Early reflections', min: -60, max: 12, step: 0.5, def: 0, fmt: dbf },
    { kind: 'num', id: 'late', label: 'Late reverberation', min: -60, max: 12, step: 0.5, def: 4, fmt: dbf },
    { kind: 'num', id: 'strength', label: 'Separation strength', min: 25, max: 300, step: 5, def: 120, fmt: pct },
    { kind: 'num', id: 't60', label: 'Room decay time (0 = measure it)', min: 0, max: 10, step: 0.05, def: 0, fmt: (v) => (v > 0 ? `${v.toFixed(2)} s` : 'measured') },
    { kind: 'num', id: 'extend', label: 'Extend the room after the sound', min: 0, max: 100, step: 1, def: 30, fmt: pct },
    { kind: 'num', id: 'smooth', label: 'Smoothing (less watery)', min: 0, max: 100, step: 1, def: 50, fmt: pct },
  ],
  summary: (v) => [`direct ${dbf(num(v, 'direct'))}, early ${dbf(num(v, 'early'))}, late ${dbf(num(v, 'late'))}`, `strength ${pct(num(v, 'strength'))}, T60 ${num(v, 't60') > 0 ? `${num(v, 't60').toFixed(2)} s` : 'measured'}`, `extend ${pct(num(v, 'extend'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length;
    const mono = monoOf(a.ch);
    const T60 = num(v, 't60') > 0 ? num(v, 't60') : estimateT60(mono, sr) ?? 1.2;
    const gd = Math.pow(10, num(v, 'direct') / 20), ge = Math.pow(10, num(v, 'early') / 20), gl = Math.pow(10, num(v, 'late') / 20);
    const k = num(v, 'strength') / 100, ext = num(v, 'extend') / 100, sm = 0.2 + 0.7 * (num(v, 'smooth') / 100);
    const N = 2048, hop = N >> 2, hopS = hop / sr;
    const tail = ext > 0 ? Math.round(Math.min(12, T60 * 1.2) * sr) : 0;
    const total = len + tail;
    const pad = (d: Float32Array) => { if (!tail) return d; const o = new Float32Array(total); o.set(d); return o; };

    const M = stft(pad(mono), N);
    const { T, K } = M;
    const delta = (3 * Math.LN10) / T60;
    const dl = Math.max(2, Math.round(0.05 / hopS));
    const aL = Math.exp(-2 * delta * dl * hopS), aE = Math.exp(-2 * delta * hopS);
    const Ps: Float32Array[] = [];
    const mask: Float32Array[] = [], lateG: Float32Array[] = [];
    const gAll = new Float32Array(K), gLate = new Float32Array(K);
    for (let t = 0; t < T; t++) {
      const p = new Float32Array(K);
      for (let b = 0; b < K; b++) { const P = M.re[t][b] ** 2 + M.im[t][b] ** 2; p[b] = t ? 0.6 * Ps[t - 1][b] + 0.4 * P : P; }
      Ps.push(p);
      const m = new Float32Array(K), lg = new Float32Array(K);
      for (let b = 0; b < K; b++) {
        const P = M.re[t][b] ** 2 + M.im[t][b] ** 2 + 1e-12;
        const rl = t >= dl ? aL * Ps[t - dl][b] : 0, ra = t >= 1 ? aE * Ps[t - 1][b] : 0;
        let ga = Math.min(1, (k * ra) / P), gL = Math.min(1, (k * rl) / P);
        ga = Math.max(ga, gL);
        gAll[b] = sm * gAll[b] + (1 - sm) * ga;
        gLate[b] = sm * gLate[b] + (1 - sm) * gL;
        const A = Math.max(gAll[b], gLate[b]), L = gLate[b];
        m[b] = gd * (1 - A) + ge * (A - L) + gl * L;
        lg[b] = L * gl;
      }
      mask.push(m); lateG.push(lg);
    }

    const decayHop = Math.exp(-delta * hopS);
    const out = a.ch.map((d) => {
      const X = stft(pad(d), N);
      const env = new Float32Array(K);
      // fixed phases for the extended room (the same settings always give the same result)
      const R = rng(9001);
      for (let t = 0; t < T; t++) {
        for (let b = 0; b < K; b++) {
          const re = X.re[t][b], im = X.im[t][b];
          const lateMag = Math.hypot(re, im) * lateG[t][b];
          X.re[t][b] = re * mask[t][b];
          X.im[t][b] = im * mask[t][b];
          if (ext > 0) {
            env[b] = Math.max(lateMag, env[b] * decayHop);
            const add = (env[b] - lateMag) * ext;
            if (add > 0) { const ph = R() * 2 * Math.PI; X.re[t][b] += add * Math.cos(ph); X.im[t][b] += add * Math.sin(ph); }
          }
        }
      }
      return istft(X, total);
    });
    const fe = Math.min(total, Math.round(0.02 * sr));
    for (const c of out) for (let i = 0; i < fe; i++) c[total - 1 - i] *= i / fe;
    matchLevel(out, a.ch);
    return { ch: out, sr };
  },
};

export const RECIPE_MODULES_2: ModuleDef[] = [harmonicExcavation, inertia, elasticDeformation, acousticExcavation];
