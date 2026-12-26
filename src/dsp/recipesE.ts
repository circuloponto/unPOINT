/** Recipes, family E · Energetic transformation: Pressure accumulation, Energy vacuum, Instability threshold. (Inertia is in recipeFx2.ts.) */
import type { ModuleDef } from './types';
import { rng } from './util';
import { P, SEED, blend, dbf, envFollow, fadeEdges, hz, magsOf, matchLevel, monoOf, ms, num, padTo, pct, secs, stereoOf, stft, istft } from './recipeKit';

const FAM = 'E · Energetic transformation';

// ---------------------------------------------------------------- E1 Pressure accumulation

const pressure: ModuleDef = {
  id: 'recipe-pressure',
  tab: 'recipes',
  name: 'Pressure accumulation',
  blurb: 'energy builds up and up until it ruptures',
  about: 'The sound feeds a resonant feedback chamber whose pressure rises: feedback, compression and saturation all increase, so the sound grows denser and denser. When the accumulated energy crosses the release threshold, or the accumulation time is up, the chamber ruptures: a burst, then the pressure is released and the sound falls away.',
  recipe: {
    family: FAM, category: 'waveform / feedback + compression + resonance + saturation', version: 1, stochastic: false,
    dsp: 'Pressure p(t) rises 0 → 1 over the accumulation time (or the whole sound) with an ease-in. Per channel: x = input + feedback·p·(output of a comb at the resonance frequency, through a band-pass emphasising it), compressed by a feed-forward compressor whose ratio and make-up grow with p (threshold −30 dB, 5/80 ms), then tanh saturation with drive growing with p. A 50 ms envelope of the output is compared with the release threshold; when it is crossed (or time is up) the rupture happens: a drive spike of the rupture intensity for 30 ms, then feedback cut and a release with a 400 ms exponential fall, the source continuing dry. Matched to the input loudness, then dry/wet.',
    limits: 'The rupture comes once. With a very low threshold it comes almost at once; with a high one maybe never (then it happens at the end of the accumulation time). The resonance can dominate on quiet sources.',
  },
  params: [
    P('time', 'Accumulation time (0 = the whole sound)', 0, 30, 0.05, 0, (v) => (v > 0 ? secs(v) : 'whole sound')),
    P('fb', 'Feedback', 0, 98, 1, 80, pct),
    P('res', 'Resonance frequency', 40, 4000, 1, 180, hz),
    P('comp', 'Compression', 0, 100, 1, 70, pct),
    P('sat', 'Saturation', 0, 30, 0.5, 14, dbf),
    P('thr', 'Release threshold', -30, 0, 0.5, -4, dbf),
    P('rupt', 'Rupture intensity', 0, 100, 1, 70, pct),
    P('mix', 'Pressure / dry', 0, 100, 1, 90, pct),
  ],
  summary: (v) => [`feedback ${pct(num(v, 'fb'))} at ${hz(num(v, 'res'))}`, `compression ${pct(num(v, 'comp'))}, saturation ${dbf(num(v, 'sat'))}`, `rupture at ${dbf(num(v, 'thr'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const accum = num(v, 'time') > 0 ? Math.min(len, Math.round(num(v, 'time') * sr)) : len;
    const fb = num(v, 'fb') / 100, f = num(v, 'res'), comp = num(v, 'comp') / 100, sat = Math.pow(10, num(v, 'sat') / 20);
    const thr = Math.pow(10, num(v, 'thr') / 20), rupt = num(v, 'rupt') / 100;
    const D = Math.max(2, Math.round(sr / f));
    const total = len + Math.round(0.6 * sr);
    // where the rupture happens: found on the left channel, used for both
    let ruptAt = -1;
    const run = (d: Float32Array, find: boolean) => {
      const o = new Float32Array(total), buf = new Float32Array(D);
      let w = 0, env = 0, cEnv = 0, bp1 = 0, bp2 = 0;
      const ke = 1 - Math.exp(-1 / (0.05 * sr)), ka = 1 - Math.exp(-1 / (0.005 * sr)), kr = 1 - Math.exp(-1 / (0.08 * sr));
      const g = Math.tan((Math.PI * f) / sr), kq = 1 / 4, a1 = 1 / (1 + g * (g + kq)), a2 = g * a1, a3 = g * a2;
      for (let i = 0; i < total; i++) {
        const u = Math.min(1, i / accum), p = u * u;
        const after = ruptAt >= 0 && i >= ruptAt ? (i - ruptAt) / sr : -1;
        const spike = after >= 0 && after < 0.03 ? 1 + rupt * 6 : 1;
        const rel = after >= 0.03 ? Math.exp(-(after - 0.03) / 0.4) : 1;
        const fbNow = fb * p * (after >= 0 ? rel * 0.3 : 1);
        // resonant comb
        const rd = buf[w];
        const v3 = rd - bp2, v1 = a1 * bp1 + a2 * v3, v2 = bp2 + a2 * bp1 + a3 * v3; bp1 = 2 * v1 - bp1; bp2 = 2 * v2 - bp2;
        let x = (i < len ? d[i] : 0) + fbNow * (0.5 * rd + 0.8 * v1);
        // compressor growing with the pressure
        const ax = Math.abs(x); cEnv += (ax > cEnv ? ka : kr) * (ax - cEnv);
        const ratio = 1 + comp * p * 9, th = 0.0316;
        const gc = cEnv > th ? Math.pow(cEnv / th, 1 / ratio - 1) : 1;
        x *= gc * (1 + comp * p * 6);
        const dr = (1 + (sat - 1) * p) * spike;
        const y = Math.tanh(x * dr) / Math.max(1, Math.sqrt(dr)) * (after >= 0 ? Math.max(rel, 0) : 1);
        buf[w] = y; w = (w + 1) % D;
        env += ke * (Math.abs(y) - env);
        if (find && ruptAt < 0 && (env > thr * 0.7 || i >= accum - 1) && i > sr * 0.1) ruptAt = i;
        o[i] = y;
      }
      return o;
    };
    const wet = [run(src[0], true), run(src[1], false)];
    // after the rupture the source carries on dry
    if (ruptAt >= 0) for (let c = 0; c < 2; c++) for (let i = ruptAt; i < len; i++) wet[c][i] += src[c][i] * Math.min(1, (i - ruptAt) / (0.4 * sr));
    matchLevel(wet, src);
    const o = blend(src, wet, num(v, 'mix') / 100);
    fadeEdges(o, sr, 0.5, 20);
    return { ch: o, sr };
  },
};

// ---------------------------------------------------------------- E2 Energy vacuum

const vacuum: ModuleDef = {
  id: 'recipe-vacuum',
  tab: 'recipes',
  name: 'Energy vacuum',
  blurb: 'sucks the energy out of chosen regions, a moving hole in the sound',
  about: 'Opens a hole in the spectrum that pulls the energy out of a band of frequencies, and moves it through the sound; the louder the sound gets, the harder the hole pulls, so it implodes rather than just being filtered. A spectral gate also drains the weaker components around it. What is left behind can be kept faintly.',
  recipe: {
    family: FAM, category: 'spectral (moving notch, dynamic attenuation, spectral gate)', version: 1, stochastic: false,
    dsp: 'STFT (2048, 75 % overlap), mask from the mono sum. A notch region: centre = centre · 2^(movement · sin(2π·rate·t)), width in octaves, raised-cosine profile. Its depth is dynamic: depth · (0.4 + 0.6·e), e = the frame’s energy relative to the loudest frame, so louder moments are sucked harder. Spectral gate: bins more than the gate threshold below the frame’s maximum are attenuated by the gate depth. Every gain is floored at the residual level and smoothed over frames (attack 1 frame, release 4). Matched to the input loudness.',
    limits: 'A wide, deep hole removes most of a narrow-band sound outright. Strong gating produces some watery artefacts. The movement is a sine sweep, not a learned path.',
  },
  params: [
    P('fc', 'Centre of the hole', 40, 12000, 1, 900, hz),
    P('width', 'Width', 0.1, 6, 0.05, 1.5, (v) => `${v.toFixed(2)} oct`),
    P('depth', 'Depth', 0, 80, 0.5, 40, (v) => `−${v.toFixed(1)} dB`),
    P('move', 'Movement', 0, 4, 0.05, 1.5, (v) => `±${v.toFixed(2)} oct`),
    P('rate', 'Movement rate', 0.01, 5, 0.01, 0.15, (v) => `${v.toFixed(2)} Hz`),
    P('gthr', 'Gate: below the strongest by', 6, 80, 1, 45, (v) => `${v} dB`),
    P('gdepth', 'Gate depth', 0, 60, 0.5, 18, (v) => `−${v.toFixed(1)} dB`),
    P('resid', 'Residual (never below)', -80, -6, 0.5, -50, dbf),
  ],
  summary: (v) => [`hole at ${hz(num(v, 'fc'))}, ${num(v, 'width').toFixed(2)} oct, −${num(v, 'depth')} dB`, `moves ±${num(v, 'move').toFixed(2)} oct at ${num(v, 'rate').toFixed(2)} Hz`, `gate ${num(v, 'gthr')} dB / −${num(v, 'gdepth')} dB`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const N = 2048, fc = num(v, 'fc'), width = num(v, 'width'), depth = num(v, 'depth'), move = num(v, 'move'), rate = num(v, 'rate');
    const gthr = Math.pow(10, -num(v, 'gthr') / 20), gdepth = Math.pow(10, -num(v, 'gdepth') / 20), floor = Math.pow(10, num(v, 'resid') / 20);
    const M = stft(monoOf(a.ch), N), S = magsOf(M), K = M.K, hop = M.hop;
    const eF = S.map((m) => { let e = 0; for (let k = 0; k < K; k++) e += m[k] * m[k]; return Math.sqrt(e); });
    const eMax = eF.reduce((m, x) => Math.max(m, x), 1e-12);
    const sm = new Float32Array(K).fill(1);
    const gains = S.map((m, t) => {
      const c = fc * Math.pow(2, move * Math.sin((2 * Math.PI * rate * t * hop) / sr));
      const e = eF[t] / eMax, dDb = depth * (0.4 + 0.6 * e);
      let mx = 1e-12;
      for (let k = 0; k < K; k++) mx = Math.max(mx, m[k]);
      const g = new Float32Array(K);
      for (let k = 1; k < K; k++) {
        const oct = Math.abs(Math.log2(((k * sr) / N) / c));
        const prof = oct < width / 2 ? 0.5 + 0.5 * Math.cos((Math.PI * oct) / (width / 2)) : 0;
        let gk = Math.pow(10, (-dDb * prof) / 20);
        if (m[k] < mx * gthr) gk *= gdepth;
        gk = Math.max(floor, gk);
        sm[k] += (gk < sm[k] ? 1 : 0.25) * (gk - sm[k]);
        g[k] = sm[k];
      }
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

// ---------------------------------------------------------------- E3 Instability threshold

const instability: ModuleDef = {
  id: 'recipe-instability',
  tab: 'recipes',
  name: 'Instability threshold',
  blurb: 'stable until pushed past a threshold, then it breaks into self-oscillation',
  about: 'A resonant feedback system that stays calm and only colours the sound, until the sound gets loud enough to cross the threshold: then the loop tips over into an unstable state, self-oscillating, wobbling and screaming. It only calms down again when the sound falls well below the threshold (hysteresis) and the recovery time has passed.',
  recipe: {
    family: FAM, category: 'waveform / nonlinear feedback with hysteresis', version: 1, stochastic: true,
    dsp: 'A state machine on the 10 ms envelope of the mono sum: it becomes unstable when the envelope rises above the threshold, and stable again only after it stays below threshold − hysteresis for the recovery time. The loop gain moves toward 0.5 (stable) or the unstable feedback value (which may exceed 1) with a 20 ms smoothing. The loop: a delay (resonance period, modulated in the unstable state by a seeded random walk scaled by instability), a band-pass at the resonance, and tanh with the nonlinear drive, which keeps self-oscillation bounded. Output = input + loop. Matched to the input loudness, then dry/wet.',
    limits: 'Quiet sounds may never cross the threshold, so nothing breaks: lower it. Once unstable the loop rings at its own frequency regardless of the source. Different seeds give different wobbles in the unstable state.',
  },
  params: [
    P('thr', 'Threshold', -60, 0, 0.5, -18, dbf),
    P('hyst', 'Hysteresis', 0, 30, 0.5, 8, (v) => `${v.toFixed(1)} dB`),
    P('fb', 'Unstable feedback', 80, 160, 1, 115, pct),
    P('f', 'Loop resonance', 40, 4000, 1, 320, hz),
    P('drive', 'Nonlinear drive', 0, 30, 0.5, 8, dbf),
    P('recov', 'Recovery time', 0, 3000, 10, 400, ms),
    P('inst', 'Instability (wobble)', 0, 100, 1, 50, pct),
    P('mix', 'Wet / dry', 0, 100, 1, 80, pct),
    SEED,
  ],
  summary: (v) => [`breaks above ${dbf(num(v, 'thr'))}, hysteresis ${num(v, 'hyst').toFixed(1)} dB`, `feedback ${pct(num(v, 'fb'))} at ${hz(num(v, 'f'))}`, `recovery ${ms(num(v, 'recov'))}, wobble ${pct(num(v, 'inst'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), mono = monoOf(a.ch);
    const thr = Math.pow(10, num(v, 'thr') / 20), lowT = Math.pow(10, (num(v, 'thr') - num(v, 'hyst')) / 20);
    const fbU = num(v, 'fb') / 100, f = num(v, 'f'), drive = Math.pow(10, num(v, 'drive') / 20);
    const recov = Math.round((num(v, 'recov') / 1000) * sr), inst = num(v, 'inst') / 100;
    const env = envFollow(mono, sr, 10, 10);
    // the state machine, shared by both channels
    const state = new Uint8Array(len);
    let unstable = false, below = 0;
    for (let i = 0; i < len; i++) {
      if (!unstable && env[i] > thr) { unstable = true; below = 0; }
      else if (unstable) { below = env[i] < lowT ? below + 1 : 0; if (below > recov) unstable = false; }
      state[i] = unstable ? 1 : 0;
    }
    const R = rng(Math.round(num(v, 'seed')) * 37 + 2);
    const total = len + Math.round(0.5 * sr);
    const wob = new Float32Array(total);
    { let w = 0, s = 0; const k = 1 - Math.exp(-1 / (0.03 * sr)); for (let i = 0; i < total; i++) { if (i % 256 === 0) w = R() * 2 - 1; s += k * (w - s); wob[i] = s; } }
    const D0 = sr / f, maxD = Math.ceil(D0 * 2) + 4;
    const kg = 1 - Math.exp(-1 / (0.02 * sr));
    const wet = src.map((d) => {
      const o = new Float32Array(total), buf = new Float32Array(maxD);
      let w = 0, g = 0.5, s1 = 0, s2 = 0;
      const gg = Math.tan((Math.PI * f) / sr), kq = 1 / 3, a1 = 1 / (1 + gg * (gg + kq)), a2 = gg * a1, a3 = gg * a2;
      for (let i = 0; i < total; i++) {
        const un = i < len ? state[i] : 0;
        g += kg * ((un ? fbU : 0.5) - g);
        const dl = Math.min(maxD - 2, D0 * (1 + (un ? inst * 0.5 * wob[i] : 0)));
        let p = w - dl; if (p < 0) p += maxD;
        const i0 = p | 0, fr = p - i0, rd = buf[i0] * (1 - fr) + buf[(i0 + 1) % maxD] * fr;
        const v3 = rd - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3; s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
        const x = (i < len ? d[i] : 0) + g * v1 * 1.6;
        const y = Math.tanh(x * drive) / Math.sqrt(drive);
        buf[w] = y; w = (w + 1) % maxD;
        o[i] = y;
      }
      return o;
    });
    matchLevel(wet, src);
    const o = blend(src, wet, num(v, 'mix') / 100);
    fadeEdges(o, sr, 0.5, 30);
    return { ch: o, sr };
  },
};

export const RECIPES_E: ModuleDef[] = [pressure, vacuum, instability];

