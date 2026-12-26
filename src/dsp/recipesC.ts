/** Recipes, family C · Spectral transformation: Spectral migration, Frequency substitution, Spectral combustion, Spectral shadow. (Harmonic excavation is in recipeFx2.ts.) */
import type { ModuleDef } from './types';
import { rng } from './util';
import { analysePV, cloneFrames, envelopeOf, remap, synthPV } from './stft';
import { P, SEED, dbf, fadeEdges, hz, magsOf, matchLevel, monoOf, num, padTo, pct, stereoOf, stft, istft, str } from './recipeKit';

const FAM = 'C · Spectral transformation';
const CURVES = [{ value: 'linear', label: 'steadily' }, { value: 'late', label: 'slowly, then fast' }, { value: 'early', label: 'fast, then settles' }, { value: 'sway', label: 'there and back' }];
const curveAt = (c: string, u: number) => (c === 'late' ? u * u * u : c === 'early' ? 1 - Math.pow(1 - u, 3) : c === 'sway' ? Math.sin(Math.PI * u) : u);

// ---------------------------------------------------------------- C1 Spectral migration

const spectralMigration: ModuleDef = {
  id: 'recipe-spectral-migration',
  tab: 'recipes',
  name: 'Spectral migration',
  blurb: 'the sound’s energy travels through frequency over time',
  about: 'Moves the energy of a chosen frequency region up or down the spectrum as the sound goes on, while the rest stays put: a band of the sound migrates, like a flock moving across the sky. The movement follows a trajectory (steady, late, early, or there and back); smoothing blurs the moving band, and energy compensation keeps the loudness even.',
  recipe: {
    family: FAM, category: 'spectral (phase vocoder remapping)', version: 1, stochastic: false,
    dsp: 'Phase-vocoder analysis (2048, hop 512) of each channel, true frequency per bin. Bins whose frequency lies in the chosen range move to f·2^(amount·c(u)/12), u = frame position 0→1, c the trajectory; bins outside stay. Collisions keep the louder partial. Optional smoothing: magnitudes of moved frames blurred over a log-width spectral envelope. Energy compensation rescales each frame to its original energy. Phase-vocoder resynthesis, then matched to the input loudness.',
    limits: 'Large moves of noisy or dense regions sound phasey (phase-vocoder artefacts); a region moved onto the unmoved part piles energy up there. Transients smear slightly.',
  },
  params: [
    P('amount', 'Migration (up + / down −)', -48, 48, 0.5, -12, (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} st`),
    { kind: 'sel', id: 'curve', label: 'Trajectory', options: CURVES, def: 'linear' },
    P('lo', 'Region from', 20, 16000, 1, 300, hz),
    P('hi', 'Region to', 40, 20000, 10, 6000, hz),
    P('smooth', 'Smoothing of what moves', 0, 100, 1, 0, pct),
    P('comp', 'Energy compensation', 0, 100, 1, 70, pct),
  ],
  summary: (v) => [`${num(v, 'amount').toFixed(1)} st, ${str(v, 'curve')}`, `${hz(num(v, 'lo'))}–${hz(num(v, 'hi'))}`, `smooth ${pct(num(v, 'smooth'))}, compensation ${pct(num(v, 'comp'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const amt = num(v, 'amount'), curve = str(v, 'curve'), lo = Math.min(num(v, 'lo'), num(v, 'hi') - 10), hi = num(v, 'hi');
    const smooth = num(v, 'smooth') / 100, comp = num(v, 'comp') / 100;
    const out = src.map((d) => {
      const pv = analysePV(d, sr, 2048);
      const T = pv.mag.length, binHz = sr / pv.N;
      const moved = remap(pv, (f, _k, t) => { const fh = f * binHz; return fh >= lo && fh <= hi ? f * Math.pow(2, (amt * curveAt(curve, t / Math.max(1, T - 1))) / 12) : f; });
      for (let t = 0; t < T; t++) {
        if (smooth > 0) { const e = envelopeOf(moved.mag[t], 0.02 + smooth * 0.15); for (let k = 0; k < e.length; k++) moved.mag[t][k] = moved.mag[t][k] * (1 - smooth) + e[k] * smooth; }
        if (comp > 0) {
          let e0 = 0, e1 = 0;
          for (let k = 0; k < pv.mag[t].length; k++) { e0 += pv.mag[t][k] ** 2; e1 += moved.mag[t][k] ** 2; }
          const g = e1 > 0 ? Math.pow(Math.sqrt(e0 / e1), comp) : 1;
          for (let k = 0; k < moved.mag[t].length; k++) moved.mag[t][k] *= Math.min(8, g);
        }
      }
      return synthPV(moved, len);
    });
    matchLevel(out, src);
    fadeEdges(out, sr, 1, 10);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- C3 Frequency substitution

const frequencySubstitution: ModuleDef = {
  id: 'recipe-frequency-substitution',
  tab: 'recipes',
  name: 'Frequency substitution',
  blurb: 'replaces a band of the sound with other material, keeping its shape in time',
  about: 'A chosen frequency band of the sound is replaced by something else: another sound from the library, noise, or a resonant chord of harmonics, while the band keeps the loudness contour of the original, so the replacement breathes and articulates exactly where the original did.',
  recipe: {
    family: FAM, category: 'spectral (band replacement / cross-synthesis)', version: 1, stochastic: true,
    needs: 'another sound, only when the substitute is "another sound"',
    dsp: 'STFT (2048, 75 % overlap) of each channel and of the substitute (another sound looped to length; seeded white noise; or harmonics of the resonance frequency, 1/n levels, slightly detuned). A band weight w(k) is 1 inside the band with raised-cosine edges of the chosen width in octaves. In each frame the substitute’s band is scaled to the original band’s energy (envelope tracking; with less tracking it tends to its own long-term level), then Y = X·(1 − w·blend) + Sub·gain·w·blend, with the substitute’s phases. Matched to the input loudness.',
    limits: 'The replaced band takes the substitute’s timbre and phase but only the original’s energy per frame, not its finer spectral detail inside the band. A substitute sound that is silent in places leaves holes there.',
  },
  params: [
    { kind: 'sel', id: 'sub', label: 'Substitute', options: [{ value: 'noise', label: 'noise' }, { value: 'harm', label: 'resonant harmonics' }, { value: 'other', label: 'another sound' }], def: 'harm' },
    { kind: 'sound', id: 'other', label: 'Substitute sound (for "another sound")', def: '' },
    P('f', 'Resonance (for harmonics)', 30, 2000, 1, 130, hz),
    P('lo', 'Band from', 20, 16000, 1, 500, hz),
    P('hi', 'Band to', 40, 20000, 10, 4000, hz),
    P('edge', 'Edge softness', 0, 2, 0.05, 0.4, (v) => `${v.toFixed(2)} oct`),
    P('blend', 'Replacement amount', 0, 100, 1, 100, pct),
    P('track', 'Envelope tracking', 0, 100, 1, 100, pct),
    SEED,
  ],
  summary: (v) => [`${str(v, 'sub')} in ${hz(num(v, 'lo'))}–${hz(num(v, 'hi'))}`, `amount ${pct(num(v, 'blend'))}, tracking ${pct(num(v, 'track'))}`, `edges ${num(v, 'edge').toFixed(2)} oct`],
  async process(a, v, env) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const N = 2048, lo = Math.min(num(v, 'lo'), num(v, 'hi') - 10), hi = num(v, 'hi'), edge = num(v, 'edge');
    const blend = num(v, 'blend') / 100, track = num(v, 'track') / 100, sub = str(v, 'sub');
    // the substitute, as long as the sound
    let subCh: Float32Array[];
    if (sub === 'other') {
      const id = String(v.other ?? '');
      const o = id ? await env.getAudio(id) : null;
      if (!o) return a;
      const ratio = o.sr / sr;
      subCh = [0, 1].map((c) => { const d = o.ch[Math.min(c, o.ch.length - 1)], L = d.length, r = new Float32Array(len); for (let i = 0; i < len; i++) r[i] = d[Math.floor(i * ratio) % L]; return r; });
    } else if (sub === 'noise') {
      const R = rng(Math.round(num(v, 'seed')) * 7 + 1);
      subCh = [0, 1].map(() => { const r = new Float32Array(len); for (let i = 0; i < len; i++) r[i] = R() * 2 - 1; return r; });
    } else {
      const f0 = num(v, 'f');
      subCh = [0, 1].map((c) => { const r = new Float32Array(len); for (let n = 1; f0 * n < sr * 0.45 && n <= 64; n++) { const f = f0 * n * (1 + 0.0015 * (c ? n : -n)), w = (2 * Math.PI * f) / sr; for (let i = 0; i < len; i++) r[i] += Math.sin(w * i + n) / n; } return r; });
    }
    const K = N / 2 + 1;
    const wk = new Float32Array(K);
    for (let k = 1; k < K; k++) {
      const f = (k * sr) / N, oLo = Math.log2(f / lo), oHi = Math.log2(hi / f);
      const rise = edge > 0 ? Math.min(1, Math.max(0, (oLo + edge / 2) / edge)) : oLo >= 0 ? 1 : 0;
      const fall = edge > 0 ? Math.min(1, Math.max(0, (oHi + edge / 2) / edge)) : oHi >= 0 ? 1 : 0;
      wk[k] = (0.5 - 0.5 * Math.cos(Math.PI * rise)) * (0.5 - 0.5 * Math.cos(Math.PI * fall));
    }
    const out = src.map((d, c) => {
      const X = stft(padTo(d, len), N), S = stft(subCh[c], N), Xm = magsOf(X), Sm = magsOf(S);
      // the substitute's own long-term band level, for less than full tracking
      let ex = 0, es = 0;
      for (let t = 0; t < X.T; t++) for (let k = 0; k < K; k++) { ex += (Xm[t][k] * wk[k]) ** 2; es += (Sm[t][k] * wk[k]) ** 2; }
      const gLong = es > 0 ? Math.sqrt(ex / es) : 0;
      for (let t = 0; t < X.T; t++) {
        let bx = 0, bs = 0;
        for (let k = 0; k < K; k++) { bx += (Xm[t][k] * wk[k]) ** 2; bs += (Sm[t][k] * wk[k]) ** 2; }
        const gT = bs > 0 ? Math.sqrt(bx / bs) : 0;
        const g = Math.min(100, gT * track + gLong * (1 - track));
        for (let k = 0; k < K; k++) {
          const w = wk[k] * blend;
          X.re[t][k] = X.re[t][k] * (1 - w) + S.re[t][k] * g * w;
          X.im[t][k] = X.im[t][k] * (1 - w) + S.im[t][k] * g * w;
        }
      }
      return istft(X, len);
    });
    matchLevel(out, src);
    fadeEdges(out, sr, 1, 10);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- C4 Spectral combustion

const spectralCombustion: ModuleDef = {
  id: 'recipe-spectral-combustion',
  tab: 'recipes',
  name: 'Spectral combustion',
  blurb: 'the harmonic order of the sound burns apart into unstable spectra',
  about: 'Progressively disrupts the sound’s harmonic organisation: partials are pushed off their harmonic positions, scattered in frequency, flicker in level and spread into their neighbours, and a nonlinear stage throws off new components. With progression the sound starts intact and burns apart as it goes.',
  recipe: {
    family: FAM, category: 'spectral (phase vocoder dispersion, inharmonic remapping, modulation, nonlinear excitation)', version: 1, stochastic: true,
    dsp: 'Phase-vocoder analysis (2048, hop 512). Intensity i(u) = 1 − progression + progression·u over the sound. Each partial moves to fr·(f/fr)^(inharmonicity·i·0.25) (fr = 200 Hz pivot) and is scattered by ± dispersion·i cents from a seeded per-bin random walk changing at the flicker rate; its magnitude flickers by a second walk (spectral modulation). Spread smears each frame’s magnitude over ± (spread·i·6) bins. Nonlinear: magnitudes raised to the power 1 − 0.5·nonlinear·i (compressing the spectrum, lifting weak components) and a copy of the frame added at 1.5× frequency scaled by nonlinear·i. Resynthesis, matched to the input loudness.',
    limits: 'At high settings every source ends up as a dense, noisy inharmonic cloud; it is most expressive on clearly harmonic sources. Phase-vocoder artefacts are part of the sound.',
  },
  params: [
    P('disp', 'Dispersion', 0, 1200, 5, 120, (v) => `±${Math.round(v)} cents`),
    P('inh', 'Inharmonicity', -100, 100, 1, 40, pct),
    P('flick', 'Spectral flicker', 0, 100, 1, 40, pct),
    P('rate', 'Flicker rate', 0.2, 30, 0.1, 5, (v) => `${v.toFixed(1)} Hz`),
    P('spread', 'Frequency spread', 0, 100, 1, 25, pct),
    P('nl', 'Nonlinear', 0, 100, 1, 30, pct),
    P('prog', 'Progression (burns as it goes)', 0, 100, 1, 80, pct),
    SEED,
  ],
  summary: (v) => [`±${Math.round(num(v, 'disp'))} cents, inharmonic ${pct(num(v, 'inh'))}`, `flicker ${pct(num(v, 'flick'))} at ${num(v, 'rate').toFixed(1)} Hz, spread ${pct(num(v, 'spread'))}`, `nonlinear ${pct(num(v, 'nl'))}, progression ${pct(num(v, 'prog'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const disp = num(v, 'disp'), inh = num(v, 'inh') / 100, flick = num(v, 'flick') / 100, rate = num(v, 'rate');
    const spread = num(v, 'spread') / 100, nl = num(v, 'nl') / 100, prog = num(v, 'prog') / 100;
    const out = src.map((d, c) => {
      const pv = analysePV(d, sr, 2048), T = pv.mag.length, K = pv.N / 2 + 1, binHz = sr / pv.N, hopS = pv.hop / sr;
      const R = rng(Math.round(num(v, 'seed')) * 101 + c * 7);
      const kw = 1 - Math.exp(-2 * Math.PI * rate * hopS);
      const wd = new Float32Array(K), wds = new Float32Array(K), wm = new Float32Array(K), wms = new Float32Array(K);
      const I = (t: number) => 1 - prog + prog * (t / Math.max(1, T - 1));
      let lastT = -1;
      const moved = remap(pv, (f, k, t) => {
        if (t !== lastT) for (let b = 0; b < K; b++) { if (R() < kw * 4) { wd[b] = R() * 2 - 1; wm[b] = R() * 2 - 1; } wds[b] += kw * (wd[b] - wds[b]); wms[b] += kw * (wm[b] - wms[b]); }
        lastT = t;
        const i = I(t), fh = Math.max(1, f * binHz);
        const nf = 200 * Math.pow(fh / 200, 1 + inh * i * 0.25) * Math.pow(2, (disp * i * wds[k]) / 1200);
        return nf / binHz;
      });
      const res = cloneFrames(moved);
      for (let t = 0; t < T; t++) {
        const i = I(t), m = res.mag[t], f = res.fr[t];
        for (let k = 0; k < K; k++) m[k] *= Math.max(0, 1 + flick * i * wms[k] * 1.5);
        const half = Math.round(spread * i * 6);
        if (half > 0) { const e = envelopeOf(m, 0, half); for (let k = 0; k < K; k++) m[k] = 0.5 * m[k] + 0.5 * e[k]; }
        if (nl > 0) {
          let mx = 1e-12;
          for (let k = 0; k < K; k++) mx = Math.max(mx, m[k]);
          const pw = 1 - 0.5 * nl * i;
          const add = new Float32Array(K);
          for (let k = 0; k < K; k++) { const kk = Math.round(f[k] * 1.5); if (kk < K) add[kk] += m[k] * nl * i * 0.4; }
          for (let k = 0; k < K; k++) m[k] = mx * Math.pow(m[k] / mx, pw) + add[k];
        }
      }
      return synthPV(res, len);
    });
    matchLevel(out, src);
    fadeEdges(out, sr, 1, 10);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- C5 Spectral shadow

const spectralShadow: ModuleDef = {
  id: 'recipe-spectral-shadow',
  tab: 'recipes',
  name: 'Spectral shadow',
  blurb: 'inverts the spectral contour: what was loud recedes, what was weak comes forward',
  about: 'Turns the shape of the spectrum inside out, moment by moment: the regions where the sound is strongest are pushed down and the weak regions between and around them are brought up, so you hear the sound’s shadow, its negative. Resolution sets whether whole regions or fine details are inverted.',
  recipe: {
    family: FAM, category: 'spectral (contour inversion, STFT)', version: 1, stochastic: false,
    dsp: 'STFT (2048, 75 % overlap); the mask comes from the mono sum and is applied to every channel. Per frame, spectral envelope E (log-width box average, width from resolution), smoothed over time (one-pole across frames). Gain per bin = (E / G)^(−2·depth), G the frame’s geometric mean envelope, i.e. the log-contour is mirrored around its mean; times a tilt in dB/octave around 1 kHz; capped at the maximum boost and at −60 dB. With normalisation each frame keeps its original energy. Matched to the input loudness.',
    limits: 'Bringing up weak regions brings up noise and hiss with them; on a clean recording with silent regions the shadow can be mostly noise. At full depth the result can be thin and harsh; the boost cap limits that.',
  },
  params: [
    P('depth', 'Inversion depth', 0, 100, 1, 70, pct),
    P('res', 'Resolution (coarse → fine)', 0, 100, 1, 50, pct),
    P('smooth', 'Smoothing in time', 0, 100, 1, 40, pct),
    P('boost', 'Maximum boost', 0, 48, 1, 24, dbf),
    P('tilt', 'Tilt', -6, 6, 0.1, 0, (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB/oct`),
    P('norm', 'Keep each moment’s energy', 0, 100, 1, 100, pct),
  ],
  summary: (v) => [`depth ${pct(num(v, 'depth'))}, resolution ${pct(num(v, 'res'))}`, `max boost ${dbf(num(v, 'boost'))}, tilt ${num(v, 'tilt').toFixed(1)}`, `smooth ${pct(num(v, 'smooth'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const N = 2048, depth = num(v, 'depth') / 100, bw = 0.3 * Math.pow(0.03, num(v, 'res') / 100);
    const sm = (num(v, 'smooth') / 100) * 0.9, maxB = Math.pow(10, num(v, 'boost') / 20), tilt = num(v, 'tilt'), norm = num(v, 'norm') / 100;
    const M = stft(monoOf(a.ch), N), S = magsOf(M), K = M.K;
    const Es = new Float32Array(K);
    const gains = S.map((m) => {
      const e = envelopeOf(m, bw, 1);
      let lg = 0, n = 0;
      for (let k = 1; k < K; k++) { Es[k] = sm * Es[k] + (1 - sm) * e[k]; if (Es[k] > 1e-12) { lg += Math.log(Es[k]); n++; } }
      const G = n ? Math.exp(lg / n) : 1e-12;
      const g = new Float32Array(K);
      let e0 = 0, e1 = 0;
      for (let k = 1; k < K; k++) {
        const f = (k * sr) / N;
        let gk = Es[k] > 1e-12 ? Math.pow(Es[k] / G, -2 * depth) : maxB;
        gk *= Math.pow(10, (tilt * Math.log2(f / 1000)) / 20);
        g[k] = Math.min(maxB, Math.max(0.001, gk));
        e0 += m[k] * m[k]; e1 += (m[k] * g[k]) ** 2;
      }
      if (norm > 0 && e1 > 0) { const r = Math.pow(Math.sqrt(e0 / e1), norm); for (let k = 0; k < K; k++) g[k] *= r; }
      return g;
    });
    const out = src.map((d) => {
      const X = stft(padTo(d, len), N);
      for (let t = 0; t < X.T; t++) for (let k = 0; k < K; k++) { X.re[t][k] *= gains[t][k]; X.im[t][k] *= gains[t][k]; }
      return istft(X, len);
    });
    matchLevel(out, src);
    fadeEdges(out, sr, 1, 10);
    return { ch: out, sr };
  },
};

export const RECIPES_C: ModuleDef[] = [spectralMigration, frequencySubstitution, spectralCombustion, spectralShadow];
