/** Recipes, family D · Morphological transformation: Decay inversion, Body extraction, Transient fossilisation, Morphological metamorphosis. (Attack transplant is in recipeFx.ts.) */
import type { ModuleDef } from './types';
import { rng } from './util';
import { envelopeOf } from './stft';
import {
  P, SEED, dbf, envFollow, fadeEdges, firstOnset, harmonicMask, magsOf, matchLevel, medianN, monoOf, ms, num, onsets, padTo, pct,
  secs, stereoOf, stft, istft, str, transientness,
} from './recipeKit';

const FAM = 'D · Morphological transformation';

// ---------------------------------------------------------------- D2 Decay inversion

const decayInversion: ModuleDef = {
  id: 'recipe-decay-inversion',
  tab: 'recipes',
  name: 'Decay inversion',
  blurb: 'the sound grows where it used to fade, without being played backwards',
  about: 'Measures how the sound’s energy evolves and turns that evolution around: where it decayed, it now swells, still playing forwards, so the material keeps its order and only its energy curve is inverted. The attack can be kept as it was, and the inversion can be partial.',
  recipe: {
    family: FAM, category: 'envelope / morphology (envelope analysis and reconstruction)', version: 1, stochastic: false,
    dsp: 'Envelope: RMS-like follower (attack 5 ms, release = smoothing) of the mono sum, in dB. After the attack (onset + attack-kept time) the target envelope over the inverted span is the measured one mirrored in time across that span; the applied gain in dB is curve · (target − measured), capped at +40 dB, smoothed, and applied to every channel. The attack is mixed back at the attack/body balance. Outside the span the sound is untouched. Matched to the input loudness.',
    limits: 'Raising a decay to full level also raises its noise floor and room tone: quiet recordings get noisy at the end. The waveform is not reversed, so pitch glides and the order of events keep their direction.',
  },
  params: [
    P('curve', 'Inversion', 0, 100, 1, 100, pct),
    P('att', 'Attack kept', 0, 300, 1, 15, ms),
    P('span', 'Inverted span (0 = to the end)', 0, 30, 0.05, 0, (v) => (v > 0 ? secs(v) : 'to the end')),
    P('smooth', 'Envelope smoothing', 5, 500, 1, 60, ms),
    P('bal', 'Attack / body balance', -24, 12, 0.5, -6, dbf),
  ],
  summary: (v) => [`inversion ${pct(num(v, 'curve'))}`, `attack kept ${ms(num(v, 'att'))}, balance ${dbf(num(v, 'bal'))}`, `smoothing ${ms(num(v, 'smooth'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, mono = monoOf(a.ch);
    const curve = num(v, 'curve') / 100, smooth = num(v, 'smooth');
    const t0 = firstOnset(mono, sr), aEnd = Math.min(len - 1, t0 + Math.round((num(v, 'att') / 1000) * sr));
    const span = num(v, 'span') > 0 ? Math.min(len - aEnd, Math.round(num(v, 'span') * sr)) : len - aEnd;
    const env = envFollow(mono, sr, 5, smooth);
    const dB = (x: number) => 20 * Math.log10(x + 1e-6);
    const g = new Float32Array(len).fill(1);
    for (let i = 0; i < span; i++) {
      const n = aEnd + i, m = aEnd + span - 1 - i;
      const diff = curve * (dB(env[m]) - dB(env[n]));
      g[n] = Math.pow(10, Math.min(40, diff) / 20);
    }
    // smooth the gain so it never clicks
    const k = 1 - Math.exp(-1 / (0.01 * sr));
    let s = g[0];
    for (let i = 0; i < len; i++) { s += k * (g[i] - s); g[i] = s; }
    const bal = Math.pow(10, num(v, 'bal') / 20), xf = Math.max(1, Math.round(0.005 * sr));
    const out = a.ch.map((d) => {
      const o = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const inAtt = i < aEnd ? 1 : i < aEnd + xf ? 1 - (i - aEnd) / xf : 0;
        o[i] = d[i] * (inAtt * bal + (1 - inAtt) * g[i]);
      }
      return o;
    });
    matchLevel(out, a.ch);
    fadeEdges(out, sr, 0.5, 15);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- D3 Body extraction

const bodyExtraction: ModuleDef = {
  id: 'recipe-body-extraction',
  tab: 'recipes',
  name: 'Body extraction',
  blurb: 'removes the attack and isolates the resonant body',
  about: 'Suppresses the initial transient and everything noisy and fleeting, and keeps the resonating body of the sound, the part that rings and sustains. The body can be extended: it holds and fades on after the sound ends, revealing what the attack usually covers.',
  recipe: {
    family: FAM, category: 'envelope / morphology (transient suppression + harmonic extraction)', version: 1, stochastic: false,
    dsp: 'STFT (4096, 75 % overlap); masks from the mono sum. Harmonic share per bin by median filtering (across ±8 frames vs ±8 bins). Gain = harmonic share^(spectral smoothing exponent), raised toward 1 by the sustain gain, times a time gain that is 0 until onset + extraction window and fades in over 30 ms, then 1 − suppression·transientness. Tail extension: past the last frame the body’s magnitude spectrum (mean of the last 200 ms of extracted frames) is held and decays exponentially over the tail time, resynthesised with advancing phases. Matched to the input loudness.',
    limits: 'The split is an estimate: noisy bodies (a cymbal, a scraped surface) are partly removed as if they were transients, and very short sounds have little body to extract. The extended tail is a spectral freeze, slightly smeared.',
  },
  params: [
    P('supp', 'Transient suppression', 0, 100, 1, 90, pct),
    P('win', 'Skip the first', 0, 500, 1, 40, ms),
    P('gain', 'Sustain gain', -12, 24, 0.5, 6, dbf),
    P('spec', 'Spectral selectivity', 0, 100, 1, 60, pct),
    P('tail', 'Tail extension', 0, 20, 0.05, 2, secs),
  ],
  summary: (v) => [`suppress ${pct(num(v, 'supp'))}, skip ${ms(num(v, 'win'))}`, `sustain ${dbf(num(v, 'gain'))}, selectivity ${pct(num(v, 'spec'))}`, `tail ${secs(num(v, 'tail'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, mono = monoOf(a.ch);
    const N = 4096, supp = num(v, 'supp') / 100, gain = Math.pow(10, num(v, 'gain') / 20), sel = num(v, 'spec') / 100, tailS = num(v, 'tail');
    const tail = Math.round(tailS * sr), total = len + tail;
    const M = stft(padTo(mono, total), N), S = magsOf(M), H = harmonicMask(S), T = M.T, K = M.K, hop = M.hop;
    const tr = transientness(mono, sr, 40);
    const start = firstOnset(mono, sr) + Math.round((num(v, 'win') / 1000) * sr), fin = Math.round(0.03 * sr);
    const lastT = Math.min(T - 1, Math.ceil((len + N) / hop));
    const gains = S.map((_m, t) => {
      const n = Math.max(0, Math.min(len - 1, t * hop - N / 2));
      const tg = n < start ? 0 : Math.min(1, (n - start) / fin) * (1 - supp * tr[n]);
      const g = new Float32Array(K);
      for (let k = 0; k < K; k++) g[k] = t > lastT ? 0 : tg * Math.min(4, Math.pow(H[t][k], 0.5 + sel * 3) * gain);
      return g;
    });
    // the body's spectrum near the end, to hold on into the tail
    const body = new Float32Array(K);
    const nb = Math.max(1, Math.round((0.2 * sr) / hop));
    const endT = Math.min(lastT, Math.floor((len + N / 2) / hop));
    for (let t = Math.max(0, endT - nb); t < endT; t++) for (let k = 0; k < K; k++) body[k] += (S[t][k] * gains[t][k]) / nb;
    const out = stereoOf(a.ch).map((d) => {
      const X = stft(padTo(d, total), N);
      const ph = new Float64Array(K);
      for (let t = 0; t < X.T; t++) {
        const tl = (t * hop - N / 2 - len) / sr;
        for (let k = 0; k < K; k++) {
          X.re[t][k] *= gains[t][k]; X.im[t][k] *= gains[t][k];
          ph[k] += (2 * Math.PI * k * hop) / N;
          if (tail > 0 && tl > -0.1) {
            const fadeIn = Math.min(1, (tl + 0.1) / 0.2), dec = Math.exp((-6.9 * Math.max(0, tl)) / Math.max(0.05, tailS));
            const m = body[k] * fadeIn * dec;
            X.re[t][k] += m * Math.cos(ph[k]); X.im[t][k] += m * Math.sin(ph[k]);
          }
        }
      }
      return istft(X, total);
    });
    matchLevel(out, a.ch);
    fadeEdges(out, sr, 2, 30);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- D4 Transient fossilisation

const fossilisation: ModuleDef = {
  id: 'recipe-fossilisation',
  tab: 'recipes',
  name: 'Transient fossilisation',
  blurb: 'keeps the impacts and progressively strips away their bodies',
  about: 'Every event keeps its transient, the moment of impact, while the body and decay after it are taken away, more and more as the sound goes on, until only the hard outlines are left, like fossils of the original events. Events can also be thinned out.',
  recipe: {
    family: FAM, category: 'transient / event (onset detection, transient isolation)', version: 1, stochastic: true,
    dsp: 'Onsets from the rise of log energy (as Fracture). For each event: the transient window is kept at full level (and boosted by the emphasis over its first half); after it the gain falls with a 4 ms raised-cosine to the tail level, where tail level = 1 − suppression·p, p = progression over the events (0 → 1 from the first event to the last, or constant when progression is 0). Events are kept with probability density (seeded); a removed event is silent until the next onset. Matched to the input’s peak (not loudness, since most of the energy is removed on purpose).',
    limits: 'Needs onsets: on a sustained sound there is only the first event, so this becomes a single gate. A transient window shorter than the attack cuts the attack itself.',
  },
  params: [
    P('win', 'Transient window', 2, 200, 1, 25, ms),
    P('sens', 'Detection sensitivity', 0, 100, 1, 55, pct),
    P('supp', 'Body removed', 0, 100, 1, 95, pct),
    P('prog', 'Progression (more by the end)', 0, 100, 1, 70, pct),
    P('emph', 'Transient emphasis', 0, 100, 1, 30, pct),
    P('dens', 'Events kept', 5, 100, 1, 100, pct),
    SEED,
  ],
  summary: (v) => [`window ${ms(num(v, 'win'))}, body removed ${pct(num(v, 'supp'))}`, `progression ${pct(num(v, 'prog'))}, emphasis ${pct(num(v, 'emph'))}`, `events kept ${pct(num(v, 'dens'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, mono = monoOf(a.ch);
    const W = Math.max(8, Math.round((num(v, 'win') / 1000) * sr)), xf = Math.round(0.004 * sr);
    const supp = num(v, 'supp') / 100, prog = num(v, 'prog') / 100, emph = num(v, 'emph') / 100, dens = num(v, 'dens') / 100;
    const R = rng(Math.round(num(v, 'seed')) * 29 + 13);
    const on = onsets(mono, sr, num(v, 'sens') / 100, Math.max(W, Math.round(0.02 * sr)));
    const g = new Float32Array(len);
    on.forEach((s0, i) => {
      const e0 = i + 1 < on.length ? on[i + 1] : len;
      if (R() >= dens) return;
      const p = on.length > 1 ? prog * (i / (on.length - 1)) + (1 - prog) : 1;
      const tailL = 1 - supp * p;
      for (let n = s0; n < e0; n++) {
        const j = n - s0;
        const boost = j < W / 2 ? 1 + emph * 2 * (1 - (2 * j) / W) : 1;
        g[n] = j < W ? boost : j < W + xf ? tailL + (1 - tailL) * (0.5 + 0.5 * Math.cos((Math.PI * (j - W)) / xf)) : tailL;
      }
      for (let n = 0; n < Math.min(xf, e0 - s0); n++) g[s0 + n] *= n / xf; // no click on the way in
    });
    const out = a.ch.map((d) => { const o = new Float32Array(len); for (let i = 0; i < len; i++) o[i] = d[i] * g[i]; return o; });
    let pin = 0, po = 0;
    for (const c of a.ch) for (let i = 0; i < len; i++) pin = Math.max(pin, Math.abs(c[i]));
    for (const c of out) for (let i = 0; i < len; i++) po = Math.max(po, Math.abs(c[i]));
    if (po > 0) { const k = Math.min(pin, 0.977) / po; for (const c of out) for (let i = 0; i < len; i++) c[i] *= k; }
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- D5 Morphological metamorphosis

type Morph = { env: (u: number) => number; tilt: (u: number) => number; noise: number; sustain: number };
const ARCHETYPES: Record<string, Morph> = {
  // a sharp hit, bright at first and darkening as it decays
  impact: { env: (u) => (u < 0.01 ? u / 0.01 : Math.exp(-6 * (u - 0.01))), tilt: (u) => 2 - 8 * u, noise: 0.1, sustain: 0 },
  // a slow rise into a sustained, noisy, jittery rub
  friction: { env: (u) => Math.min(1, u / 0.25) * (0.85 + 0.15 * Math.sin(u * 90) * Math.sin(u * 37)) * (u > 0.9 ? (1 - u) / 0.1 : 1), tilt: () => 1, noise: 0.85, sustain: 0.2 },
  // a soft onset into a long, smooth, tonal ring
  resonance: { env: (u) => Math.min(1, u / 0.08) * Math.exp(-1.2 * u), tilt: () => -2, noise: 0, sustain: 0.9 },
};

const metamorphosis: ModuleDef = {
  id: 'recipe-metamorphosis',
  tab: 'recipes',
  name: 'Morphological metamorphosis',
  blurb: 'one kind of event turns into another: impact into friction, friction into resonance',
  about: 'Analyses the shape of the sound (how its energy and its brightness evolve, how noisy or tonal it is) and gradually reshapes it toward a target morphology: an impact, a friction, a resonance, or the shape of another sound from the library. Attack, body and decay can each be changed more or less, and the change can grow across the sound so the event turns into the other one as it unfolds.',
  recipe: {
    family: FAM, category: 'hybrid: envelope + spectral analysis/resynthesis', version: 1, stochastic: true,
    needs: 'another sound, only for the "another sound" target',
    dsp: 'STFT (2048, 75 % overlap). Source morphology per frame: energy (dB) and spectral envelope (log-width average). Target per frame (u = position 0→1): an archetype’s energy curve, spectral tilt (dB/oct about 1 kHz), noisiness and sustain, or another sound’s energy and spectral envelope resampled to this length. Morph amount m(u) = balance · trajectory(u) · the attack/body/decay weight of the region u falls in (attack = up to the energy peak + 50 ms, decay = after the energy falls 12 dB below it). Per bin, gain = (E_target/E_source)^m for the energy (capped ±30 dB) times (envelope_target/envelope_source)^m for the colour; noisiness randomises a share m·noise of each bin’s phase (seeded); sustain blends each bin’s magnitude toward its median over ±8 frames. Matched to the input loudness.',
    limits: 'A morphology is approximated by energy, colour, noisiness and steadiness only: rhythm inside the event and pitch are not transferred. Turning a silent stretch into a sustained one can only raise what little is there (noise). With "another sound" chosen but none picked, nothing changes.',
  },
  params: [
    { kind: 'sel', id: 'target', label: 'Target morphology', options: [{ value: 'impact', label: 'impact' }, { value: 'friction', label: 'friction' }, { value: 'resonance', label: 'resonance' }, { value: 'other', label: 'another sound' }], def: 'friction' },
    { kind: 'sound', id: 'other', label: 'Target sound (for "another sound")', def: '' },
    P('bal', 'Source ← → target', 0, 100, 1, 80, pct),
    { kind: 'sel', id: 'traj', label: 'Trajectory', options: [{ value: 'grow', label: 'grows across the sound' }, { value: 'const', label: 'the same throughout' }, { value: 'late', label: 'only near the end' }], def: 'grow' },
    P('wA', 'Attack changed', 0, 100, 1, 100, pct),
    P('wB', 'Body changed', 0, 100, 1, 100, pct),
    P('wD', 'Decay changed', 0, 100, 1, 100, pct),
    SEED,
  ],
  summary: (v) => [`toward ${str(v, 'target')}, ${pct(num(v, 'bal'))}`, `${str(v, 'traj')}`, `attack ${pct(num(v, 'wA'))}, body ${pct(num(v, 'wB'))}, decay ${pct(num(v, 'wD'))}`],
  async process(a, v, env) {
    const sr = a.sr, len = a.ch[0].length, mono = monoOf(a.ch);
    const N = 2048, bal = num(v, 'bal') / 100, traj = str(v, 'traj'), target = str(v, 'target');
    const wA = num(v, 'wA') / 100, wB = num(v, 'wB') / 100, wD = num(v, 'wD') / 100;
    const M = stft(mono, N), S = magsOf(M), T = M.T, K = M.K;
    const eS = S.map((m) => { let e = 0; for (let k = 0; k < K; k++) e += m[k] * m[k]; return Math.sqrt(e); });
    const envS = S.map((m) => envelopeOf(m, 0.15, 2));
    // the target, per frame
    let tE: (t: number) => number, tEnv: (t: number) => Float32Array | null, noise = 0, sustain = 0;
    const eMax = eS.reduce((m, x) => Math.max(m, x), 1e-12);
    if (target === 'other') {
      const id = String(v.other ?? '');
      const o = id ? await env.getAudio(id) : null;
      if (!o) return a;
      const O = stft(monoOf(o.ch), N), OS = magsOf(O);
      const oE = OS.map((m) => { let e = 0; for (let k = 0; k < K; k++) e += m[k] * m[k]; return Math.sqrt(e); });
      const oMax = oE.reduce((m, x) => Math.max(m, x), 1e-12);
      const at = (t: number) => Math.min(O.T - 1, Math.round((t / Math.max(1, T - 1)) * (O.T - 1)));
      tE = (t) => (oE[at(t)] / oMax) * eMax;
      tEnv = (t) => envelopeOf(OS[at(t)], 0.15, 2);
    } else {
      const A = ARCHETYPES[target] ?? ARCHETYPES.friction;
      tE = (t) => A.env(t / Math.max(1, T - 1)) * eMax;
      tEnv = () => null;
      noise = A.noise; sustain = A.sustain;
    }
    // attack / body / decay regions from the source's energy
    let pkT = 0;
    for (let t = 0; t < T; t++) if (eS[t] > eS[pkT]) pkT = t;
    const aEnd = pkT + Math.round((0.05 * sr) / M.hop);
    let dStart = T;
    for (let t = pkT; t < T; t++) if (eS[t] < eS[pkT] * 0.25) { dStart = t; break; }
    const trj = (u: number) => (traj === 'const' ? 1 : traj === 'late' ? Math.max(0, (u - 0.6) / 0.4) : u);
    const mAt = (t: number) => bal * trj(t / Math.max(1, T - 1)) * (t <= aEnd ? wA : t >= dStart ? wD : wB);
    const tiltOf = target === 'other' ? null : ARCHETYPES[target] ?? ARCHETYPES.friction;
    const gains = S.map((_m, t) => {
      const m = mAt(t), g = new Float32Array(K);
      const eg = eS[t] > 1e-12 ? Math.min(31.6, Math.max(0.0316, tE(t) / eS[t])) : 1;
      const te = tEnv(t);
      for (let k = 1; k < K; k++) {
        let cg = 1;
        if (te) cg = envS[t][k] > 1e-12 ? Math.min(31.6, Math.max(0.0316, te[k] / envS[t][k])) : 1;
        else if (tiltOf) cg = Math.pow(10, (tiltOf.tilt(t / Math.max(1, T - 1)) * Math.log2(((k * sr) / N) / 1000)) / 20);
        g[k] = Math.pow(eg * cg, m);
      }
      return g;
    });
    const R = rng(Math.round(num(v, 'seed')) * 61 + 9);
    const mb = new Float64Array(17);
    const out = stereoOf(a.ch).map((d) => {
      const X = stft(padTo(d, len), N), Xm = magsOf(X);
      for (let t = 0; t < X.T; t++) {
        const m = mAt(t);
        for (let k = 0; k < K; k++) {
          let re = X.re[t][k], im = X.im[t][k];
          if (sustain > 0 && m > 0) {
            let nv = 0;
            for (let dd = -8; dd <= 8; dd++) { const tt = t + dd; if (tt >= 0 && tt < X.T) mb[nv++] = Xm[tt][k]; }
            const med = medianN(mb, nv), mag = Xm[t][k];
            const nm = mag + (med - mag) * sustain * m;
            if (mag > 1e-12) { re *= nm / mag; im *= nm / mag; }
          }
          if (noise > 0 && m > 0 && R() < noise * m) { const mag = Math.hypot(re, im), ph = R() * 2 * Math.PI; re = mag * Math.cos(ph); im = mag * Math.sin(ph); }
          X.re[t][k] = re * gains[t][k]; X.im[t][k] = im * gains[t][k];
        }
      }
      return istft(X, len);
    });
    matchLevel(out, a.ch);
    fadeEdges(out, sr, 1, 15);
    return { ch: out, sr };
  },
};

export const RECIPES_D: ModuleDef[] = [decayInversion, bodyExtraction, fossilisation, metamorphosis];
