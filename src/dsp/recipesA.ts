/** Recipes, family A · Material transformation: Liquidisation, Combustion, Metallisation, Petrification. (Crystallisation is in recipeFx.ts.) */
import type { ModuleDef } from './types';
import { rng } from './util';
import {
  P, SEED, blend, dbf, envFollow, fadeEdges, hz, magsOf, matchLevel, monoOf, ms, num, pct, peak, resonatorBank, secs,
  spectralPeaks, stereoOf, stft, istft, str, svf, transientness, padTo, medianN,
} from './recipeKit';

const FAM = 'A · Material transformation';

// ---------------------------------------------------------------- A1 Liquidisation

const liquidisation: ModuleDef = {
  id: 'recipe-liquidisation',
  tab: 'recipes',
  name: 'Liquidisation',
  blurb: 'softens the attacks and makes the sound move like a liquid',
  about: 'Sharp attacks are rounded off, a resonant filter flows slowly through the sound, its centre also pushed by the sound’s own loudness, and as each sound decays its tail starts to wobble and stretch elastically, the way a drop wobbles after it lands.',
  recipe: {
    family: FAM, category: 'waveform / time-domain (transient shaping, moving resonance, modulated delay)', version: 1, stochastic: false,
    dsp: 'Transient softening: gain 1 − softening·transientness (fast−slow envelope, held 40 ms), smoothed. Moving resonance: a band-pass state-variable filter (Q from resonance) whose centre moves on a slow sine (rate, depth in octaves) around 800 Hz and rises with the 20/200 ms envelope, mixed back over the signal. Tail elasticity: a modulated delay (2–14 ms, sine at 0.7× the rate plus a second sine) whose depth grows as the envelope falls below its running peak, so decays wobble while attacks stay put. Loudness matched to the input, then dry/wet.',
    limits: 'On sustained sounds with no decays the tail wobble stays small; on very dense material the resonance sweep can sound like a wah. Softening needs attacks to act on.',
  },
  params: [
    P('soft', 'Attack softening', 0, 100, 1, 70, pct),
    P('res', 'Resonance', 0, 100, 1, 55, pct),
    P('move', 'Resonance movement', 0, 4, 0.05, 1.5, (v) => `±${v.toFixed(2)} oct`),
    P('rate', 'Movement rate', 0.05, 8, 0.01, 0.6, (v) => `${v.toFixed(2)} Hz`),
    P('elastic', 'Tail elasticity', 0, 100, 1, 60, pct),
    P('mix', 'Liquid / dry', 0, 100, 1, 85, pct),
  ],
  summary: (v) => [`soften ${pct(num(v, 'soft'))}, resonance ${pct(num(v, 'res'))}`, `moves ±${num(v, 'move').toFixed(2)} oct at ${num(v, 'rate').toFixed(2)} Hz`, `tail ${pct(num(v, 'elastic'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), mono = monoOf(a.ch);
    const soft = num(v, 'soft') / 100, res = num(v, 'res') / 100, move = num(v, 'move'), rate = num(v, 'rate'), el = num(v, 'elastic') / 100;
    const tr = transientness(mono, sr, 40), env = envFollow(mono, sr, 20, 200), pk = Math.max(1e-9, peak([env]));
    // running peak of the envelope, slowly released: how far into its decay each moment is
    const hold = new Float32Array(len); let h = 0; const kr = 1 - Math.exp(-1 / (1.5 * sr));
    for (let i = 0; i < len; i++) { h = Math.max(env[i], h + kr * (env[i] - h)); hold[i] = h; }
    const fcAt = (n: number) => 800 * Math.pow(2, move * Math.sin((2 * Math.PI * rate * n) / sr) + 1.5 * (env[Math.min(len - 1, n)] / pk));
    const q = 0.7 + res * 14;
    const maxD = Math.round(0.016 * sr);
    const out = src.map((d, c) => {
      const x = new Float32Array(len);
      let g = 1;
      for (let i = 0; i < len; i++) { g += 0.002 * ((1 - soft * tr[i]) - g); x[i] = d[i] * g; }
      const bp = svf(x, sr, fcAt, q, 'bp');
      for (let i = 0; i < len; i++) x[i] += bp[i] * res * 1.5;
      const y = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const decay = hold[i] > 1e-9 ? 1 - env[i] / hold[i] : 0;
        const ph = (2 * Math.PI * rate * 0.7 * i) / sr + c * 1.3;
        const dl = (2 + 6 * el * decay * (1 + 0.6 * Math.sin(ph) + 0.4 * Math.sin(ph * 2.3 + 0.5))) * 0.001 * sr;
        const p = i - Math.min(maxD, dl), i0 = Math.floor(p), f = p - i0;
        y[i] = i0 >= 0 ? x[i0] * (1 - f) + x[Math.min(len - 1, i0 + 1)] * f : 0;
      }
      return y;
    });
    matchLevel(out, src);
    const o = blend(src, out, num(v, 'mix') / 100);
    fadeEdges(o, sr, 1, 10);
    return { ch: o, sr };
  },
};

// ---------------------------------------------------------------- A3 Combustion

const combustion: ModuleDef = {
  id: 'recipe-combustion',
  tab: 'recipes',
  name: 'Combustion',
  blurb: 'the sound catches fire: unstable, crackling, saturated energy that builds',
  about: 'The sound is driven into a saturating feedback loop whose drive flickers at random, and its loudness ignites crackles (bursts of noise) that grow with it. With build-up, the fire starts small and takes hold as the sound goes on.',
  recipe: {
    family: FAM, category: 'waveform / nonlinear feedback + stochastic excitation', version: 1, stochastic: true,
    dsp: 'Per sample: x = input + feedback · (delayed output, 1–30 ms, one-pole low-passed at 5 kHz). Drive = base drive · (1 + instability · random walk) (a seeded random walk smoothed at the modulation rate) · the build-up ramp. Shaper by character: tanh, sine wavefolder, or asymmetric (tanh of x + 0.3x², DC removed by a 10 Hz high-pass). Crackle: Poisson-triggered noise grains (0.3–3 ms, decaying), rate proportional to the 5 ms envelope × crackle amount, fed into the loop so they burn too. Loudness matched to the input, then dry/wet.',
    limits: 'High feedback with a long delay rings at the loop frequency; quiet passages crackle little (the fire follows the sound’s energy). Different seeds give different flicker and crackle.',
  },
  params: [
    P('drive', 'Drive', 0, 40, 0.5, 18, dbf),
    P('fb', 'Feedback', 0, 95, 1, 45, pct),
    P('dly', 'Feedback delay', 1, 30, 0.1, 6, ms),
    P('inst', 'Instability', 0, 100, 1, 55, pct),
    P('rate', 'Flicker rate', 0.2, 40, 0.1, 7, (v) => `${v.toFixed(1)} Hz`),
    P('crackle', 'Crackle', 0, 100, 1, 50, pct),
    { kind: 'sel', id: 'char', label: 'Saturation character', options: [{ value: 'tanh', label: 'smooth (tanh)' }, { value: 'fold', label: 'folding' }, { value: 'asym', label: 'asymmetric (even harmonics)' }], def: 'tanh' },
    P('build', 'Build-up over the sound', 0, 100, 1, 60, pct),
    P('mix', 'Fire / dry', 0, 100, 1, 85, pct),
    SEED,
  ],
  summary: (v) => [`drive ${dbf(num(v, 'drive'))}, feedback ${pct(num(v, 'fb'))}`, `instability ${pct(num(v, 'inst'))}, crackle ${pct(num(v, 'crackle'))}`, `${str(v, 'char')}, build ${pct(num(v, 'build'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), mono = monoOf(a.ch);
    const drive0 = Math.pow(10, num(v, 'drive') / 20), fb = num(v, 'fb') / 100, D = Math.max(1, Math.round((num(v, 'dly') / 1000) * sr));
    const inst = num(v, 'inst') / 100, rate = num(v, 'rate'), crackle = num(v, 'crackle') / 100, ch = str(v, 'char'), build = num(v, 'build') / 100;
    const R = rng(Math.round(num(v, 'seed')) * 31 + 7);
    const env = envFollow(mono, sr, 1, 5), epk = Math.max(1e-9, peak([env]));
    // shared flicker (a smoothed random walk) and crackle triggers, so both channels burn together
    const flick = new Float32Array(len); let w = 0, ws = 0; const kw = 1 - Math.exp((-2 * Math.PI * rate) / sr);
    for (let i = 0; i < len; i++) { if (i % 64 === 0) w = Math.max(-1, Math.min(1, w + (R() * 2 - 1) * 0.5)); ws += kw * (w - ws); flick[i] = ws; }
    const crack = new Float32Array(len);
    let n = 0;
    while (n < len) {
      const lam = (env[n] / epk) * crackle * 400; // up to ~400 crackles a second at full level
      if (lam > 0.01 && R() < lam / sr * 64) {
        const L = Math.round((0.0003 + R() * 0.0027) * sr), amp = (0.3 + R()) * (env[n] / epk);
        for (let i = 0; i < L && n + i < len; i++) crack[n + i] += (R() * 2 - 1) * amp * Math.exp((-4 * i) / L);
      }
      n += 64;
    }
    const shape = (x: number) => (ch === 'fold' ? Math.sin(x) : ch === 'asym' ? Math.tanh(x + 0.3 * x * x) : Math.tanh(x));
    const out = src.map((d) => {
      const o = new Float32Array(len), buf = new Float32Array(D + 1);
      let wp = 0, lp = 0, hpx = 0, hpy = 0;
      const klp = 1 - Math.exp((-2 * Math.PI * 5000) / sr), khp = Math.exp((-2 * Math.PI * 10) / sr);
      for (let i = 0; i < len; i++) {
        const ramp = 1 - build + build * (i / len);
        const drive = drive0 * ramp * (1 + inst * flick[i] * 0.9);
        const rd = buf[(wp + 1) % (D + 1)];
        lp += klp * (rd - lp);
        const x = d[i] + fb * ramp * lp + crack[i] * 0.5;
        let y = shape(x * drive) / Math.max(1, Math.sqrt(drive));
        if (ch === 'asym') { const hy = khp * (hpy + y - hpx); hpx = y; hpy = hy; y = hy; }
        buf[wp] = y; wp = (wp + 1) % (D + 1);
        o[i] = y;
      }
      return o;
    });
    matchLevel(out, src);
    const o = blend(src, out, num(v, 'mix') / 100);
    fadeEdges(o, sr, 1, 10);
    return { ch: o, sr };
  },
};

// ---------------------------------------------------------------- A4 Metallisation

const metallisation: ModuleDef = {
  id: 'recipe-metallisation',
  tab: 'recipes',
  name: 'Metallisation',
  blurb: 'turns the sound into struck metal, keeping its articulation',
  about: 'The sound strikes a bank of metallic, inharmonic modes, spaced like a stiff bar or plate rather than a string, tuned to the sound’s strongest frequency or to one you set. The source still comes through, so its rhythm and articulation stay readable while it rings like metal.',
  recipe: {
    family: FAM, category: 'resonant / modal (inharmonic resonator bank)', version: 1, stochastic: false,
    dsp: 'Base frequency: the strongest spectral peak of the sound (phase-vocoder analysis) or the value set. Mode n (1..density) at f0 · n · √(1 + B·n²) with B from inharmonicity (stiff-bar dispersion), then detuned by a fixed pattern (± dispersion, up to 3 %); level 1/√n; T60 = decay · n^(−0.5·damping); alternating pans. Two-pole resonators (unity gain at resonance), excited by the sound blended toward its transients (transientness gain). Wet matched to the input loudness, mixed with the dry for articulation.',
    limits: 'The metal is tuned to one base frequency, so a melody becomes one bell struck many times. Low base frequencies with many modes can sound more like a plate than a bell. Long decays take longer to render.',
  },
  params: [
    P('f0', 'Base frequency (0 = from the sound)', 0, 2000, 1, 0, (v) => (v > 0 ? hz(v) : 'from the sound')),
    P('modes', 'Modal density', 4, 64, 1, 24, (v) => `${v} modes`),
    P('inh', 'Inharmonicity', 0, 100, 1, 45, pct),
    P('decay', 'Resonance decay', 0.1, 15, 0.05, 2.5, secs),
    P('damp', 'High modes die sooner', 0, 100, 1, 40, pct),
    P('disp', 'Mode dispersion', 0, 100, 1, 30, pct),
    P('exc', 'Struck by attacks (vs whole sound)', 0, 100, 1, 50, pct),
    P('mix', 'Metal / source', 0, 100, 1, 70, pct),
  ],
  summary: (v) => [`${num(v, 'modes')} modes, inharmonicity ${pct(num(v, 'inh'))}`, `decay ${secs(num(v, 'decay'))}, base ${num(v, 'f0') > 0 ? hz(num(v, 'f0')) : 'auto'}`, `${pct(num(v, 'mix'))} metal`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), mono = monoOf(a.ch);
    let f0 = num(v, 'f0');
    if (!(f0 > 0)) { const pk = spectralPeaks(mono, sr, 1, 60); f0 = pk.length ? pk[0].f : 220; }
    const B = (num(v, 'inh') / 100) * 0.02, T60 = num(v, 'decay'), damp = num(v, 'damp') / 100, disp = num(v, 'disp') / 100, exc = num(v, 'exc') / 100;
    const modes: { f: number; t60: number; a: number; pan: number }[] = [];
    for (let n = 1; n <= Math.round(num(v, 'modes')); n++) {
      const det = 1 + disp * 0.03 * ((Math.sin(n * 91.7 + 2.1) * 9301.7) % 1);
      const f = f0 * n * Math.sqrt(1 + B * n * n) * det;
      if (f > sr * 0.45) break;
      modes.push({ f, t60: T60 * Math.pow(n, -0.5 * damp), a: 1 / Math.sqrt(n), pan: 0.5 + (n % 2 ? 0.25 : -0.25) });
    }
    const tr = transientness(mono, sr, 20);
    const ex = src.map((d) => { const o = new Float32Array(len); for (let i = 0; i < len; i++) o[i] = d[i] * ((1 - exc) + exc * tr[i]); return o; });
    const total = len + Math.round(T60 * 1.05 * sr);
    const wet = resonatorBank(ex, sr, total, modes);
    matchLevel(wet, src);
    const o = blend(src, wet, num(v, 'mix') / 100);
    fadeEdges(o, sr, 0.5, 20);
    return { ch: o, sr };
  },
};

// ---------------------------------------------------------------- A5 Petrification

const petrification: ModuleDef = {
  id: 'recipe-petrification',
  tab: 'recipes',
  name: 'Petrification',
  blurb: 'the sound turns to stone: frozen, static, its movement taken away',
  about: 'Captures the spectrum at a moment you choose and holds it as a rigid, unchanging sound, while the moving parts of the original (attacks and fluctuations) are suppressed. Rigidity sets how much of the sound is turned to stone; a little residual movement can be left in it, as in a crack in the rock.',
  recipe: {
    family: FAM, category: 'spectral (freeze + transient suppression)', version: 1, stochastic: true,
    dsp: 'STFT (4096 Hann, 75 % overlap) of each channel. Frozen spectrum: the mean magnitude over the freeze window at the capture position (mono). Live part: each bin’s magnitude limited to its median over ±8 frames (transient suppression), phases kept. Frozen part: frozen magnitude with phases advancing at the bin frequency, plus residual movement (a seeded slow random amplitude wobble per bin, and phase jitter). Output = live · (1 − rigidity) + frozen · rigidity, both faded in from the capture point on over 150 ms; before the capture point the sound is only transient-suppressed. Matched to the input loudness.',
    limits: 'The frozen spectrum has the smeared, chorus-like quality of any spectral freeze; noisy captures freeze into steady hiss. Capturing in silence freezes nothing.',
  },
  params: [
    P('pos', 'Capture at', 0, 100, 0.5, 25, pct),
    P('win', 'Capture window', 20, 2000, 5, 250, ms),
    P('rigid', 'Rigidity', 0, 100, 1, 80, pct),
    P('supp', 'Transient suppression', 0, 100, 1, 80, pct),
    P('resid', 'Residual movement', 0, 100, 1, 15, pct),
    SEED,
  ],
  summary: (v) => [`capture at ${pct(num(v, 'pos'))}, window ${ms(num(v, 'win'))}`, `rigidity ${pct(num(v, 'rigid'))}, suppression ${pct(num(v, 'supp'))}`, `residual ${pct(num(v, 'resid'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const N = 4096, rig = num(v, 'rigid') / 100, supp = num(v, 'supp') / 100, resid = num(v, 'resid') / 100;
    const M = stft(monoOf(a.ch), N), S = magsOf(M), T = M.T, K = M.K, hop = M.hop;
    const tc = Math.min(T - 1, Math.max(0, Math.round(((num(v, 'pos') / 100) * len + N) / hop)));
    const tw = Math.max(1, Math.round(((num(v, 'win') / 1000) * sr) / hop));
    const frozen = new Float32Array(K);
    for (let t = tc; t < Math.min(T, tc + tw); t++) for (let k = 0; k < K; k++) frozen[k] += S[t][k] / tw;
    const fadeT = Math.max(1, Math.round((0.15 * sr) / hop));
    const R = rng(Math.round(num(v, 'seed')) * 13 + 5);
    const wob = Array.from({ length: K }, () => ({ ph: R() * 6.283, fr: 0.05 + R() * 0.4 }));
    const buf = new Float64Array(17);
    const out = src.map((d, c) => {
      const X = stft(padTo(d, len), N);
      const Xm = magsOf(X);
      const phase = new Float64Array(K);
      for (let k = 0; k < K; k++) phase[k] = R() * 6.283;
      for (let t = 0; t < T; t++) {
        const fin = t < tc ? 0 : Math.min(1, (t - tc) / fadeT);
        for (let k = 0; k < K; k++) {
          // live: limited to its local median over time (attacks and flicker cut down)
          let n = 0;
          for (let dd = -8; dd <= 8; dd++) { const tt = t + dd; if (tt >= 0 && tt < T) buf[n++] = Xm[tt][k]; }
          const med = medianN(buf, n);
          const m = Xm[t][k], lim = m > med ? med + (m - med) * (1 - supp) : m;
          const gl = m > 1e-12 ? (lim / m) * (1 - rig * fin) : 0;
          phase[k] += (2 * Math.PI * k * hop) / N + resid * (R() - 0.5) * 0.6;
          const wb = 1 + resid * 0.6 * Math.sin(wob[k].ph + (2 * Math.PI * wob[k].fr * t * hop) / sr + c);
          const fm = frozen[k] * rig * fin * wb;
          X.re[t][k] = X.re[t][k] * gl + fm * Math.cos(phase[k]);
          X.im[t][k] = X.im[t][k] * gl + fm * Math.sin(phase[k]);
        }
      }
      return istft(X, len);
    });
    matchLevel(out, src);
    fadeEdges(out, sr, 1, 20);
    return { ch: out, sr };
  },
};

export const RECIPES_A: ModuleDef[] = [liquidisation, combustion, metallisation, petrification];
