import type { Audio, Channels, ModuleDef, NumParam, PaletteTab, SelParam, SoundParam, Values } from './types';
import { clamp, rng } from './util';
import { analysePV, emptyFrames, envelopeOf, remap, synthPV } from './stft';
import type { PV } from './stft';
import { makeNoise } from './noise';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;

export const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
export const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({
  kind: 'sel', id, label, def, options: options.map(([value, text]) => ({ value, label: text })),
});
export const OTHER: SoundParam = { kind: 'sound', id: 'other', label: 'Second sound', def: '' };
export const hz = (v: number) => `${Math.round(v)} Hz`;
export const pct = (v: number) => `${Math.round(v)}%`;
const dB = (v: number) => `${v > 0 ? '+' : ''}${v} dB`;
export const sec = (v: number) => `${v} s`;
export const st = (v: number) => `${v > 0 ? '+' : ''}${v} st`;
export const SIZE = SEL('size', 'Window', '2048', [['1024', '1024 (tighter in time)'], ['2048', '2048 (balanced)'], ['4096', '4096 (finer in pitch)'], ['8192', '8192 (very fine in pitch)']]);

export const rmsOf = (d: Float32Array) => {
  let s = 0;
  for (let i = 0; i < d.length; i++) s += d[i] * d[i];
  return Math.sqrt(s / Math.max(1, d.length));
};

type Op = (pv: PV, c: number) => PV;

/** analyse each channel, edit its frames, resynthesise. The op sets pv.len when it changes the duration. */
export function run(a: Audio, v: Values, op: Op, matchLevel = false): Audio {
  const N = Number(str(v, 'size'));
  const ch: Channels = a.ch.map((d, c) => {
    const pv = analysePV(d, a.sr, N);
    const out = op(pv, c);
    const y = synthPV(out, out.len);
    if (matchLevel) {
      const r = rmsOf(y);
      const g = r > 1e-9 ? Math.min(50, rmsOf(d) / r) : 1;
      for (let i = 0; i < y.length; i++) y[i] *= g;
    }
    return y;
  });
  return { ch, sr: a.sr };
}

export const binHz = (pv: PV) => pv.sr / pv.N;
export const withFrames = (pv: PV, mag: Float32Array[], fr: Float32Array[], len = pv.len): PV => ({ ...pv, mag, fr, len });

export function mk(id: string, tab: PaletteTab, name: string, blurb: string, about: string, params: ModuleDef['params'], summary: ModuleDef['summary'], process: ModuleDef['process']): ModuleDef {
  return { id, tab, name, blurb, about, params, summary, process };
}

// ---------------------------------------------------------------- single-sound modules

const blur = mk(
  'spec-blur', 'spectral', 'Spectral blur', 'smear the spectrum over time',
  'Averages each frequency\'s loudness over a span of time, so fast detail smears into a wash while the overall colour is kept. "Only above" confines the blur to the high end and leaves the low end crisp. Wide spans turn speech into a ghostly cloud.',
  [P('span', 'Blur span', 0.02, 5, 0.01, 0.4, sec), P('above', 'Only above', 0, 12000, 10, 0, hz), SIZE],
  (v) => [sec(num(v, 'span')), num(v, 'above') > 0 ? `above ${hz(num(v, 'above'))}` : 'full range'],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const K = pv.N / 2 + 1;
    const half = Math.max(1, Math.round((num(v, 'span') * pv.sr) / pv.hop / 2));
    const from = Math.round(num(v, 'above') / binHz(pv));
    const mag = pv.mag.map((m) => m.slice());
    for (let k = from; k < K; k++) {
      let sum = 0;
      let lo = 0;
      let hi = -1;
      for (let t = 0; t < T; t++) {
        const nlo = Math.max(0, t - half);
        const nhi = Math.min(T - 1, t + half);
        while (hi < nhi) { hi++; sum += pv.mag[hi][k]; }
        while (lo < nlo) { sum -= pv.mag[lo][k]; lo++; }
        mag[t][k] = sum / (hi - lo + 1);
      }
    }
    return withFrames(pv, mag, pv.fr);
  }),
);

const freeze = mk(
  'spec-freeze', 'spectral', 'Spectral freeze', 'hold or step through frozen moments',
  '"Hold" freezes one moment and sustains it for a length of time, inserting a drone into the sound. "Step" re-freezes at regular intervals, so the sound becomes a staircase of held colours instead of flowing continuously.',
  [SEL('mode', 'Mode', 'hold', [['hold', 'hold one moment (adds length)'], ['step', 'step: re-freeze at intervals']]), P('pos', 'Position', 0, 100, 0.1, 30, pct), P('hold', 'Hold time', 0.1, 60, 0.1, 5, sec), P('interval', 'Step interval', 0.03, 3, 0.01, 0.25, sec), SIZE],
  (v) => [str(v, 'mode') === 'hold' ? `hold ${sec(num(v, 'hold'))}` : `every ${sec(num(v, 'interval'))}`],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    if (str(v, 'mode') === 'step') {
      const I = Math.max(1, Math.round((num(v, 'interval') * pv.sr) / pv.hop));
      const mag: Float32Array[] = [];
      const fr: Float32Array[] = [];
      for (let t = 0; t < T; t++) {
        const s = Math.min(T - 1, Math.floor(t / I) * I);
        mag.push(pv.mag[s]);
        fr.push(pv.fr[s]);
      }
      return withFrames(pv, mag, fr);
    }
    const p = Math.min(T - 1, Math.round((num(v, 'pos') / 100) * (T - 1)));
    const H = Math.round((num(v, 'hold') * pv.sr) / pv.hop);
    const mag = [...pv.mag.slice(0, p + 1), ...Array.from({ length: H }, () => pv.mag[p]), ...pv.mag.slice(p + 1)];
    const fr = [...pv.fr.slice(0, p + 1), ...Array.from({ length: H }, () => pv.fr[p]), ...pv.fr.slice(p + 1)];
    return withFrames(pv, mag, fr, pv.len + H * pv.hop);
  }),
);

const accumulate = mk(
  'spec-accumulate', 'spectral', 'Accumulate', 'every frequency sustains until something louder arrives',
  'Each frequency band holds its loudest value and fades away slowly, so notes pile up into a lingering, ever-denser chord. Fade time is how long a held frequency takes to die away.',
  [P('fade', 'Fade time', 0.1, 30, 0.1, 4, sec), SIZE],
  (v) => [`fade ${sec(num(v, 'fade'))}`],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const g = Math.pow(10, (-3 * pv.hop) / pv.sr / num(v, 'fade'));
    const mag = pv.mag.map((m) => m.slice());
    const fr = pv.fr.map((f) => f.slice());
    for (let t = 1; t < mag.length; t++) {
      for (let k = 0; k < K; k++) {
        const held = mag[t - 1][k] * g;
        if (held > mag[t][k]) {
          mag[t][k] = held;
          fr[t][k] = fr[t - 1][k];
        }
      }
    }
    return withFrames(pv, mag, fr);
  }),
);

const warp = mk(
  'spec-warp', 'spectral', 'Spectral warp', 'shift, stretch or squeeze the frequencies',
  'Moves every partial: Shift adds a fixed number of hertz; Scale multiplies the distances from the Centre frequency (above 1 spreads partials apart into inharmonic bells; below 1 squeezes them together). Spectral shape (formants) stays where it was if "keep the tone colour" is on.',
  [P('shift', 'Shift', -2000, 2000, 1, 0, (v) => `${v > 0 ? '+' : ''}${v} Hz`), P('scale', 'Scale', 0.25, 4, 0.01, 1.2, (v) => `×${v.toFixed(2)}`), P('centre', 'Centre', 0, 8000, 10, 200, hz), SEL('keep', 'Tone colour', 'keep', [['keep', 'keep the original colour'], ['move', 'colour moves with the partials']]), SIZE],
  (v) => [`${num(v, 'shift') > 0 ? '+' : ''}${num(v, 'shift')} Hz`, `×${num(v, 'scale')} around ${hz(num(v, 'centre'))}`],
  (a, v) => run(a, v, (pv) => {
    const bh = binHz(pv);
    const c = num(v, 'centre');
    const moved = remap(pv, (f) => (c + (f * bh - c) * num(v, 'scale') + num(v, 'shift')) / bh);
    return str(v, 'keep') === 'keep' ? restoreEnvelope(pv, moved) : moved;
  }),
);

/** give `moved` the spectral envelope `orig` had, so formants stay put while partials move */
export function restoreEnvelope(orig: PV, moved: PV): PV {
  const mag = moved.mag.map((m, t) => {
    const eo = envelopeOf(orig.mag[t], 0.12, 3);
    const em = envelopeOf(m, 0.12, 3);
    const o = new Float32Array(m.length);
    for (let k = 0; k < m.length; k++) o[k] = m[k] * Math.min(8, eo[k] / (em[k] + 1e-9));
    return o;
  });
  return { ...moved, mag };
}

const pvPitch = mk(
  'pv-pitch-shift', 'pitch', 'Pitch shift (phase vocoder)', 'transpose with or without formants',
  'Moves every partial by the same musical interval while keeping the duration. With "keep formants" the overall tone colour stays put, so a voice moved up still sounds like the same person and not a chipmunk; switch it off to let the colour move with the pitch. Best on tonal or voiced material.',
  [P('semi', 'Semitones', -24, 24, 0.1, 5, st), SEL('keep', 'Formants', 'keep', [['keep', 'keep (formant-preserving)'], ['move', 'move with the pitch']]), SIZE],
  (v) => [st(num(v, 'semi')), str(v, 'keep') === 'keep' ? 'formants kept' : 'formants shift'],
  (a, v) => run(a, v, (pv) => {
    const r = Math.pow(2, num(v, 'semi') / 12);
    const moved = remap(pv, (f) => f * r);
    return str(v, 'keep') === 'keep' ? restoreEnvelope(pv, moved) : moved;
  }),
);

const invert = mk(
  'spec-invert', 'spectral', 'Spectral invert', 'flip high and low',
  'Turns the spectrum upside down: the lowest frequencies become the highest and the other way round. Pitched sounds turn into strange, unrecognisable inharmonic tones, yet keep their rhythm and loudness shape. "Around" moves the mirror point from the top of the spectrum.',
  [P('around', 'Mirror around', 500, 12000, 10, 5000, hz), SIZE],
  (v) => [`mirror ${hz(num(v, 'around'))}`],
  (a, v) => run(a, v, (pv) => {
    const mid = num(v, 'around') / binHz(pv);
    return remap(pv, (f) => 2 * mid - f);
  }),
);

const fold = mk(
  'spec-fold', 'spectral', 'Spectral fold', 'partials above a line bounce back',
  'Frequencies above the fold point are reflected back downward, as if they hit a ceiling. The sound gets denser and more metallic as more of it piles up below the fold.',
  [P('fold', 'Fold at', 200, 12000, 10, 3000, hz), SIZE],
  (v) => [`at ${hz(num(v, 'fold'))}`],
  (a, v) => run(a, v, (pv) => {
    const F = num(v, 'fold') / binHz(pv);
    return remap(pv, (f) => (f > F ? 2 * F - f : f));
  }),
);

const peaks = mk(
  'spec-peaks', 'spectral', 'Peaks: focus or suppress', 'keep or remove the loudest partials',
  'Looks in every frame for the loudest partials. "Keep only" strips the sound down to those few, a skeleton of its pitched core. "Remove" takes them out and leaves the noisy residue behind. Width includes some neighbouring bins around each peak.',
  [SEL('mode', 'Mode', 'keep', [['keep', 'keep only the loudest'], ['remove', 'remove the loudest']]), P('count', 'How many', 1, 80, 1, 8), P('width', 'Peak width', 0, 6, 1, 1, (v) => `±${v} bins`), SIZE],
  (v) => [`${str(v, 'mode')} ${num(v, 'count')}`],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const keep = str(v, 'mode') === 'keep';
    const mag = pv.mag.map((m) => {
      // local maxima, then take the biggest `count`
      const cand: number[] = [];
      for (let k = 1; k < K - 1; k++) if (m[k] > m[k - 1] && m[k] >= m[k + 1]) cand.push(k);
      cand.sort((x, y) => m[y] - m[x]);
      const sel = new Uint8Array(K);
      const w = num(v, 'width');
      for (const k of cand.slice(0, num(v, 'count'))) for (let j = Math.max(0, k - w); j <= Math.min(K - 1, k + w); j++) sel[j] = 1;
      const o = new Float32Array(K);
      for (let k = 0; k < K; k++) o[k] = (sel[k] === 1) === keep ? m[k] : 0;
      return o;
    });
    return withFrames(pv, mag, pv.fr);
  }),
);

const specGate = mk(
  'spec-gate', 'spectral', 'Spectral gate / denoise', 'remove quiet frequencies, or subtract the noise',
  '"Gate" silences every frequency that falls below a threshold in each frame, relative to that frame\'s loudest, so only strong partials survive. "Subtract noise" estimates the steady background (the quietest part of every frequency across the whole sound) and subtracts it, like a denoiser. Amount scales how much is subtracted.',
  [SEL('mode', 'Mode', 'sub', [['gate', 'gate (below threshold)'], ['sub', 'subtract steady noise']]), P('thr', 'Gate threshold', -80, -3, 1, -36, dB), P('amount', 'Subtract amount', 0, 300, 1, 100, pct), SIZE],
  (v) => [str(v, 'mode') === 'gate' ? `gate ${dB(num(v, 'thr'))}` : `subtract ${pct(num(v, 'amount'))}`],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const T = pv.mag.length;
    if (str(v, 'mode') === 'gate') {
      const f = Math.pow(10, num(v, 'thr') / 20);
      const mag = pv.mag.map((m) => {
        let mx = 0;
        for (let k = 0; k < K; k++) mx = Math.max(mx, m[k]);
        const th = mx * f;
        return m.map((x) => (x >= th ? x : 0));
      });
      return withFrames(pv, mag, pv.fr);
    }
    const prof = new Float32Array(K);
    const col = new Float32Array(T);
    for (let k = 0; k < K; k++) {
      for (let t = 0; t < T; t++) col[t] = pv.mag[t][k];
      const sorted = Float32Array.from(col).sort();
      let s = 0;
      const n = Math.max(1, Math.floor(T * 0.1));
      for (let i = 0; i < n; i++) s += sorted[i];
      prof[k] = s / n;
    }
    const am = num(v, 'amount') / 100;
    const mag = pv.mag.map((m) => m.map((x, k) => Math.max(0, x - prof[k] * am)));
    return withFrames(pv, mag, pv.fr);
  }),
);

const winShuffle = mk(
  'spec-shuffle', 'spectral', 'Window shuffle / drunk', 'reorder the spectral frames',
  'Reorders the tiny time slices the analysis is made of. Shuffle mixes them within blocks, Drunk walks through them at random (sometimes backwards), Reverse plays blocks backwards. Because pitch continuity is preserved, results are smooth, dreamlike rearrangements instead of clicky edits.',
  [SEL('mode', 'Mode', 'shuffle', [['shuffle', 'shuffle within blocks'], ['drunk', 'drunken walk'], ['rev', 'reverse blocks']]), P('block', 'Block length', 0.02, 5, 0.01, 0.3, sec), P('seed', 'Seed', 1, 999, 1, 3), SIZE],
  (v) => [str(v, 'mode'), sec(num(v, 'block'))],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const B = Math.max(2, Math.round((num(v, 'block') * pv.sr) / pv.hop));
    const rand = rng(num(v, 'seed') * 23);
    const map = new Int32Array(T);
    const mode = str(v, 'mode');
    if (mode === 'drunk') {
      let p = 0;
      for (let t = 0; t < T; t++) {
        map[t] = p;
        p = clamp(p + Math.round((rand() * 2 - 0.7) * Math.max(1, B / 4)), 0, T - 1);
        if (rand() < 0.02) p = Math.floor(rand() * T);
      }
    } else {
      for (let s = 0; s < T; s += B) {
        const e = Math.min(T, s + B);
        const idx: number[] = [];
        for (let t = s; t < e; t++) idx.push(t);
        if (mode === 'rev') idx.reverse();
        else for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
        idx.forEach((src, i) => (map[s + i] = src));
      }
    }
    return withFrames(pv, Array.from(map, (i) => pv.mag[i]), Array.from(map, (i) => pv.fr[i]));
  }),
);

const specChorus = mk(
  'spec-chorus', 'spectral', 'Spectral chorus', 'random shimmer inside each frequency',
  'Gives every frequency its own slowly wandering loudness and slight pitch drift, so a steady sound shimmers like a choir of tiny voices. Depth is the loudness wander; Drift detunes each partial by a few cents.',
  [P('depth', 'Loudness wander', 0, 100, 1, 60, pct), P('drift', 'Pitch drift', 0, 100, 1, 25, (v) => `${v} ct`), P('rate', 'Rate', 0.1, 20, 0.1, 2, (v) => `${v} Hz`), P('seed', 'Seed', 1, 999, 1, 5), SIZE],
  (v) => [`wander ${pct(num(v, 'depth'))}`, `drift ${num(v, 'drift')} ct`],
  (a, v) => run(a, v, (pv, c) => {
    const K = pv.N / 2 + 1;
    const rand = rng(num(v, 'seed') * 61 + c * 7);
    const coef = Math.exp((-2 * Math.PI * num(v, 'rate') * pv.hop) / pv.sr);
    const gain = new Float32Array(K);
    const dr = new Float32Array(K);
    const mag = pv.mag.map((m) => m.slice());
    const fr = pv.fr.map((f) => f.slice());
    for (let t = 0; t < mag.length; t++) {
      for (let k = 0; k < K; k++) {
        gain[k] = coef * gain[k] + (1 - coef) * (rand() * 2 - 1) * 3;
        dr[k] = coef * dr[k] + (1 - coef) * (rand() * 2 - 1) * 3;
        mag[t][k] *= clamp(1 + (num(v, 'depth') / 100) * gain[k], 0, 3);
        fr[t][k] *= Math.pow(2, (dr[k] * num(v, 'drift')) / 1200);
      }
    }
    return withFrames(pv, mag, fr);
  }),
);

const scatter = mk(
  'spec-scatter', 'spectral', 'Spectral scatter', 'spread partials into noise',
  'Randomly nudges each partial away from its true frequency, so clean pitched tones dissolve into rough, noisy bands. Spread is how far each may stray (in bins); Noise adds a layer of random loudness on top.',
  [P('spread', 'Spread', 0, 40, 0.5, 4, (v) => `±${v} bins`), P('noise', 'Added noise', 0, 100, 1, 0, pct), P('seed', 'Seed', 1, 999, 1, 9), SIZE],
  (v) => [`±${num(v, 'spread')} bins`],
  (a, v) => run(a, v, (pv, c) => {
    const K = pv.N / 2 + 1;
    const rand = rng(num(v, 'seed') * 71 + c);
    const s = num(v, 'spread');
    const out = remap(pv, (f) => f + (rand() * 2 - 1) * s);
    if (num(v, 'noise') > 0) {
      out.mag.forEach((m) => {
        let mean = 0;
        for (let k = 0; k < K; k++) mean += m[k];
        mean /= K;
        for (let k = 0; k < K; k++) m[k] += rand() * mean * (num(v, 'noise') / 100) * 2;
      });
    }
    return out;
  }),
);

const pluck = mk(
  'spec-pluck', 'spectral', 'Spectral pluck', 'emphasise what is changing',
  'Boosts frequencies the moment they get louder than their recent average and lowers the ones that are just sustaining. Onsets and changes stand out; steady drones recede. Amount is the strength; Memory is how long "recent" lasts.',
  [P('amount', 'Amount', 0, 200, 1, 80, pct), P('memory', 'Memory', 0.02, 2, 0.01, 0.3, sec), SIZE],
  (v) => [pct(num(v, 'amount')), `memory ${sec(num(v, 'memory'))}`],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const coef = Math.exp((-pv.hop / pv.sr) / num(v, 'memory'));
    const avg = new Float32Array(K);
    const mag = pv.mag.map((m) => {
      const o = new Float32Array(K);
      for (let k = 0; k < K; k++) {
        const ratio = clamp(m[k] / (avg[k] + 1e-6), 0.2, 6);
        o[k] = m[k] * Math.pow(ratio, num(v, 'amount') / 100);
        avg[k] = coef * avg[k] + (1 - coef) * m[k];
      }
      return o;
    });
    return withFrames(pv, mag, pv.fr);
  }, true),
);

const exaggerate = mk(
  'spec-exaggerate', 'spectral', 'Exaggerate contour', 'deepen the spectral shape',
  'Emphasises the overall spectral shape (its hills and valleys). Above 1 the peaks of the shape get taller and the valleys deeper, making vowels more vowel-like; below 1 it flattens toward a whiter sound.',
  [P('amount', 'Exaggeration', 0, 3, 0.05, 1.6, (v) => v.toFixed(2)), P('width', 'Contour smoothness', 0.02, 0.6, 0.01, 0.15, (v) => v.toFixed(2)), SIZE],
  (v) => [`×${num(v, 'amount')}`],
  (a, v) => run(a, v, (pv) => {
    const mag = pv.mag.map((m) => {
      const env = envelopeOf(m, num(v, 'width'));
      const o = new Float32Array(m.length);
      for (let k = 0; k < m.length; k++) {
        const e = env[k] + 1e-9;
        o[k] = (m[k] / e) * Math.pow(e, num(v, 'amount'));
      }
      return o;
    });
    return withFrames(pv, mag, pv.fr);
  }, true),
);

const arpeggiate = mk(
  'spec-arpeggiate', 'spectral', 'Arpeggiate', 'a moving window sweeps the spectrum',
  'Only a band of the spectrum is audible at any moment, and the band keeps sweeping from low to high (or back and forth), so the sound plays itself like an arpeggio of its own partials. Width is the size of the window; Depth is how much the rest is quietened.',
  [P('rate', 'Sweeps per second', 0.1, 20, 0.1, 2, (v) => `${v}/s`), P('width', 'Width', 1, 100, 1, 12, pct), P('depth', 'Depth', 0, 100, 1, 100, pct), SEL('dir', 'Direction', 'up', [['up', 'upward'], ['down', 'downward'], ['pp', 'back and forth']]), SIZE],
  (v) => [`${num(v, 'rate')}/s`, str(v, 'dir')],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const mag = pv.mag.map((m, t) => {
      const ph = ((t * pv.hop) / pv.sr) * num(v, 'rate');
      let x = ph - Math.floor(ph);
      if (str(v, 'dir') === 'down') x = 1 - x;
      else if (str(v, 'dir') === 'pp') x = x < 0.5 ? x * 2 : 2 - x * 2;
      const centre = Math.pow(x, 2) * K; // quadratic: more time among the audible low-mids
      const w = Math.max(2, (num(v, 'width') / 100) * K * 0.5);
      const o = new Float32Array(K);
      for (let k = 0; k < K; k++) {
        const d = (k - centre) / w;
        const g = Math.exp(-d * d);
        o[k] = m[k] * (1 - num(v, 'depth') / 100 + (num(v, 'depth') / 100) * g);
      }
      return o;
    });
    return withFrames(pv, mag, pv.fr);
  }, true),
);

const specStretch = mk(
  'spec-timestretch', 'spectral', 'Spectral time stretch', 'smooth stretch by phase vocoder',
  'Lengthens or shortens the sound by repeating or skipping spectral frames, with every partial kept at its original pitch. Smooth and liquid on tonal sounds, a smeared "underwater" wash on percussion. Use a larger window for more pitch accuracy and a smaller one to keep attacks.',
  [P('factor', 'Stretch', 0.25, 20, 0.01, 3, (v) => `×${v.toFixed(2)}`), SIZE],
  (v) => [`×${num(v, 'factor')}`],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const F = num(v, 'factor');
    const nT = Math.max(2, Math.round(T * F));
    const K = pv.N / 2 + 1;
    const { mag, fr } = emptyFrames(nT, K);
    for (let i = 0; i < nT; i++) {
      const p = clamp(i / F, 0, T - 1);
      const i0 = Math.floor(p);
      const i1 = Math.min(T - 1, i0 + 1);
      const fx = p - i0;
      for (let k = 0; k < K; k++) {
        mag[i][k] = pv.mag[i0][k] * (1 - fx) + pv.mag[i1][k] * fx;
        fr[i][k] = pv.fr[i0][k];
      }
    }
    return withFrames(pv, mag, fr, Math.round(pv.len * F));
  }),
);

const median = (arr: number[]) => {
  arr.sort((x, y) => x - y);
  return arr[arr.length >> 1];
};
const hpss = mk(
  'spec-hpss', 'spectral', 'Tonal / transient split', 'separate the sustained from the percussive',
  'Splits the sound into its steady, pitched part and its sudden, percussive part and lets you choose, or blend, between them. Useful for pulling clicks out of a drone, or a drone out of a click-filled recording. Needs a longer analysis, so long sounds take a while.',
  [SEL('keep', 'Keep', 'tonal', [['tonal', 'the tonal part'], ['perc', 'the transient part'], ['both', 'blend']]), P('balance', 'Blend (tonal ↔ transient)', 0, 100, 1, 50, pct), P('sharp', 'Separation', 1, 4, 0.1, 2, (v) => v.toFixed(1)), SIZE],
  (v) => [str(v, 'keep')],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const K = pv.N / 2 + 1;
    const tw = 8;
    const fw = 8;
    const harm: Float32Array[] = pv.mag.map(() => new Float32Array(K));
    const perc: Float32Array[] = pv.mag.map(() => new Float32Array(K));
    const buf: number[] = [];
    for (let t = 0; t < T; t++) {
      for (let k = 0; k < K; k++) {
        buf.length = 0;
        for (let j = Math.max(0, t - tw); j <= Math.min(T - 1, t + tw); j++) buf.push(pv.mag[j][k]);
        harm[t][k] = median(buf);
        buf.length = 0;
        for (let j = Math.max(0, k - fw); j <= Math.min(K - 1, k + fw); j++) buf.push(pv.mag[t][j]);
        perc[t][k] = median(buf);
      }
    }
    const p = num(v, 'sharp');
    const mag = pv.mag.map((m, t) => {
      const o = new Float32Array(K);
      for (let k = 0; k < K; k++) {
        const h = Math.pow(harm[t][k], p);
        const q = Math.pow(perc[t][k], p);
        const mh = h / (h + q + 1e-12);
        const kind = str(v, 'keep');
        const w = kind === 'tonal' ? mh : kind === 'perc' ? 1 - mh : (num(v, 'balance') / 100) * (1 - mh) + (1 - num(v, 'balance') / 100) * mh;
        o[k] = m[k] * w;
      }
      return o;
    });
    return withFrames(pv, mag, pv.fr);
  }),
);

// ---------------------------------------------------------------- cross-synthesis

/** other sound analysed with the same window, aligned to this sound's frames */
async function otherFrames(a: Audio, v: Values, env: { getAudio: (id: string) => Promise<Audio | null> }, c: number, N: number, name: string): Promise<{ B: PV; idx: (t: number, T: number) => number }> {
  const id = str(v, 'other');
  const b = id ? await env.getAudio(id) : null;
  if (!b) throw new Error(`${name}: choose the second sound`);
  let d = b.ch[Math.min(c, b.ch.length - 1)];
  if (b.sr !== a.sr) {
    const r = b.sr / a.sr;
    const o = new Float32Array(Math.floor(d.length / r));
    for (let i = 0; i < o.length; i++) o[i] = d[Math.min(d.length - 1, Math.floor(i * r))];
    d = o;
  }
  const B = analysePV(d, a.sr, N);
  const TB = B.mag.length;
  return { B, idx: (t, T) => (str(v, 'align') === 'stretch' ? Math.min(TB - 1, Math.floor((t / Math.max(1, T - 1)) * (TB - 1))) : t % TB) };
}
export const ALIGN = SEL('align', 'Align the second sound', 'start', [['start', 'from the start (loops if shorter)'], ['stretch', 'stretched to fit']]);

export function crossModule(
  id: string, name: string, blurb: string, about: string, params: ModuleDef['params'], summary: ModuleDef['summary'],
  op: (A: PV, B: PV, idx: (t: number, T: number) => number, v: Values) => PV, matchLevel = true,
): ModuleDef {
  return {
    id, tab: 'spectral', name, blurb, about, params: [OTHER, ALIGN, ...params, SIZE], summary,
    async process(a, v, env) {
      const N = Number(str(v, 'size'));
      const ch: Channels = [];
      for (let c = 0; c < a.ch.length; c++) {
        const pvA = analysePV(a.ch[c], a.sr, N);
        const { B, idx } = await otherFrames(a, v, env, c, N, name);
        const out = op(pvA, B, idx, v);
        const y = synthPV(out, out.len);
        if (matchLevel) {
          const r = rmsOf(y);
          const g = r > 1e-9 ? Math.min(50, rmsOf(a.ch[c]) / r) : 1;
          for (let i = 0; i < y.length; i++) y[i] *= g;
        }
        ch.push(y);
      }
      return { ch, sr: a.sr };
    },
  };
}

const vocoder = crossModule(
  'spec-vocoder', 'Vocoder / envelope transfer', 'one sound speaks through the other',
  'Gives the first sound the spectral shape of the second: if the second is a voice, the first (a drone, noise, a texture) seems to speak. Fine detail (narrow smoothing) makes it more intelligible and more like the second sound; coarse (wide) is a classic band-limited vocoder. Strength fades between the two.',
  [P('bw', 'Band width', 0.02, 1, 0.01, 0.2, (v) => `${v.toFixed(2)} oct-ish`), P('amount', 'Strength', 0, 100, 1, 100, pct)],
  (v) => [`width ${num(v, 'bw')}`, pct(num(v, 'amount'))],
  (A, B, idx, v) => {
    const T = A.mag.length;
    const mag = A.mag.map((m, t) => {
      const eA = envelopeOf(m, num(v, 'bw'));
      const eB = envelopeOf(B.mag[idx(t, T)], num(v, 'bw'));
      const o = new Float32Array(m.length);
      const am = num(v, 'amount') / 100;
      for (let k = 0; k < m.length; k++) {
        const ratio = clamp(eB[k] / (eA[k] + 1e-9), 0, 40);
        o[k] = m[k] * (1 - am + am * ratio);
      }
      return o;
    });
    return { ...A, mag };
  },
);

const combine = crossModule(
  'spec-combine', 'Spectral combine', 'sum, difference, mean, max or product',
  'Merges the two sounds frame by frame in the frequency domain. Sum adds both; Difference keeps what is in the first but not the second; Mean averages; Max keeps whichever is louder at each frequency; Product keeps only what both share (like convolution of their colours). Pitch (frequency) data comes from the first sound unless the second is the louder one.',
  [SEL('op', 'Combine by', 'max', [['sum', 'sum'], ['diff', 'difference (first minus second)'], ['mean', 'mean'], ['max', 'keep the louder'], ['mult', 'product (shared only)']]), P('mixB', 'Second sound level', 0, 200, 1, 100, pct)],
  (v) => [str(v, 'op')],
  (A, B, idx, v) => {
    const T = A.mag.length;
    const fr = A.fr.map((f) => f.slice());
    const g = num(v, 'mixB') / 100;
    const op = str(v, 'op');
    const mag = A.mag.map((m, t) => {
      const j = idx(t, T);
      const b = B.mag[j];
      const o = new Float32Array(m.length);
      for (let k = 0; k < m.length; k++) {
        const x = m[k];
        const y = b[k] * g;
        if (op === 'sum') o[k] = x + y;
        else if (op === 'diff') o[k] = Math.max(0, x - y);
        else if (op === 'mean') o[k] = (x + y) / 2;
        else if (op === 'max') {
          o[k] = Math.max(x, y);
          if (y > x) fr[t][k] = B.fr[j][k];
        } else o[k] = Math.sqrt(x * y);
      }
      return o;
    });
    return { ...A, mag, fr };
  },
);

const morph = crossModule(
  'spec-morph', 'Spectral morph', 'slide from one sound into the other',
  'Interpolates both the loudness and the pitch of every partial between the two sounds. Fixed holds a constant blend; Across the sound sweeps from the first sound at the start to the second at the end (or the reverse), so one sound gradually becomes the other.',
  [SEL('mode', 'Blend', 'sweep', [['fixed', 'fixed'], ['sweep', 'across the sound (A → B)'], ['sweepback', 'across the sound (B → A)']]), P('amount', 'Fixed blend', 0, 100, 1, 50, pct)],
  (v) => [str(v, 'mode')],
  (A, B, idx, v) => {
    const T = A.mag.length;
    const { mag, fr } = emptyFrames(T, A.N / 2 + 1);
    for (let t = 0; t < T; t++) {
      const j = idx(t, T);
      let m = num(v, 'amount') / 100;
      if (str(v, 'mode') === 'sweep') m = t / Math.max(1, T - 1);
      else if (str(v, 'mode') === 'sweepback') m = 1 - t / Math.max(1, T - 1);
      for (let k = 0; k < mag[t].length; k++) {
        mag[t][k] = A.mag[t][k] * (1 - m) + B.mag[j][k] * m;
        fr[t][k] = A.fr[t][k] * (1 - m) + B.fr[j][k] * m;
      }
    }
    return { ...A, mag, fr };
  },
);

const interleave = crossModule(
  'spec-interleave', 'Window interleave', 'alternate slices of the two spectra',
  'Takes a few spectral frames from the first sound, then a few from the second, and so on. The two sounds seem to trade places very quickly; short groups sound like a hybrid, long ones like sections cut together.',
  [P('group', 'Frames per turn', 1, 200, 1, 4), P('ratio', 'Share for the second', 10, 90, 1, 50, pct)],
  (v) => [`${num(v, 'group')} frames`],
  (A, B, idx, v) => {
    const T = A.mag.length;
    const gA = num(v, 'group');
    const gB = Math.max(1, Math.round((gA * num(v, 'ratio')) / (100 - num(v, 'ratio'))));
    const mag: Float32Array[] = [];
    const fr: Float32Array[] = [];
    for (let t = 0; t < T; t++) {
      const useA = t % (gA + gB) < gA;
      const j = idx(t, T);
      mag.push(useA ? A.mag[t] : B.mag[j]);
      fr.push(useA ? A.fr[t] : B.fr[j]);
    }
    return { ...A, mag, fr };
  },
);

const formantTransplant = crossModule(
  'spec-formant-transplant', 'Formant transplant', 'keep this pitch, take that tone colour',
  'Keeps the partials (the pitch and fine detail) of the first sound but swaps its broad tone colour (the formants) for the second sound\'s. For example, a flute\'s notes with a vowel\'s throat shape.',
  [P('bw', 'Colour smoothness', 0.05, 0.8, 0.01, 0.25, (v) => v.toFixed(2)), P('amount', 'Amount', 0, 100, 1, 100, pct)],
  (v) => [pct(num(v, 'amount'))],
  (A, B, idx, v) => {
    const T = A.mag.length;
    const mag = A.mag.map((m, t) => {
      const eA = envelopeOf(m, num(v, 'bw'), 3);
      const eB = envelopeOf(B.mag[idx(t, T)], num(v, 'bw'), 3);
      const am = num(v, 'amount') / 100;
      return m.map((x, k) => x * (1 - am + (am * clamp(eB[k] / (eA[k] + 1e-9), 0, 30))));
    });
    return { ...A, mag };
  },
);

// time-domain: envelope following
const envFollow: ModuleDef = {
  id: 'envelope-follow',
  tab: 'dynamics',
  name: 'Envelope following',
  blurb: 'the second sound\'s loudness shapes this one',
  about: 'Measures how loud the second sound is from moment to moment and uses that to shape the loudness of this one. A drone chopped by a rhythm, noise breathing like a voice. Smoothing sets how finely it follows; Depth sets how strongly.',
  params: [OTHER, P('smooth', 'Smoothing', 1, 300, 1, 25, (v) => `${v} ms`), P('depth', 'Depth', 0, 100, 1, 100, pct), SEL('align', 'Align', 'start', [['start', 'from the start'], ['stretch', 'stretched to fit']])],
  summary: (v) => [`${num(v, 'smooth')} ms`, pct(num(v, 'depth'))],
  async process(a, v, env) {
    const id = str(v, 'other');
    const b = id ? await env.getAudio(id) : null;
    if (!b) throw new Error('Envelope following: choose the second sound');
    const mono = new Float32Array(b.ch[0].length);
    for (const d of b.ch) for (let i = 0; i < mono.length; i++) mono[i] += Math.abs(d[i]) / b.ch.length;
    const k = Math.exp(-1 / ((num(v, 'smooth') / 1000) * b.sr));
    let e = 0;
    let peak = 1e-9;
    for (let i = 0; i < mono.length; i++) {
      e = k * e + (1 - k) * mono[i];
      mono[i] = e;
      peak = Math.max(peak, e);
    }
    const n = a.ch[0].length;
    const dp = num(v, 'depth') / 100;
    return {
      sr: a.sr,
      ch: a.ch.map((d) =>
        d.map((x, i) => {
          const pos = str(v, 'align') === 'stretch' ? (i / Math.max(1, n - 1)) * (mono.length - 1) : (i * b.sr) / a.sr;
          const j = Math.min(mono.length - 1, Math.floor(pos));
          return x * (1 - dp + (dp * mono[j]) / peak);
        }),
      ),
    };
  },
};

const clouds = mk(
  'spec-clouds', 'spectral', 'Spectral clouds', 'regions of the spectrum open and close',
  'Soft patches of silence drift through the sound, across time and frequency together. Neighboring frequencies move as one, so whole registers appear and vanish. Slow speeds uncover the sound gradually; fast ones break it into flickering fragments.',
  [
    P('depth', 'Depth', 0, 60, 1, 36, (v) => `${v} dB`),
    P('speed', 'Speed', 0.02, 12, 0.02, 0.5, (v) => `${v.toFixed(2)} /s`),
    P('cloud', 'Cloud height', 0.2, 6, 0.1, 1.2, (v) => `${v.toFixed(1)} oct`),
    P('cover', 'Cover', 0, 100, 1, 50, pct),
    P('rise', 'Rise or fall', -4, 4, 0.1, 0, (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} oct/s`),
    P('seed', 'Seed', 1, 999, 1, 7),
    SIZE,
  ],
  (v) => [`${num(v, 'depth')} dB`, `${num(v, 'speed').toFixed(2)} /s`],
  // both channels read the same clouds, so the stereo image holds
  (a, v) => run(a, v, (pv) => {
    const n = makeNoise(num(v, 'seed') * 131);
    const K = pv.N / 2 + 1;
    const BANDS = 64;
    const top = Math.log2(pv.sr / 2 / 30);
    const g = new Float32Array(BANDS + 1);
    const pos = Float32Array.from({ length: K }, (_, k) => clamp((Math.log2(Math.max(30, k * binHz(pv)) / 30) / top) * BANDS, 0, BANDS - 1e-3));
    const shift = (num(v, 'cover') / 100 - 0.5) * 1.4;
    const depth = num(v, 'depth');
    const speed = num(v, 'speed');
    const height = num(v, 'cloud');
    const rise = num(v, 'rise');
    const mag = pv.mag.map((m, t) => {
      const sec = (t * pv.hop) / pv.sr;
      for (let b = 0; b <= BANDS; b++) {
        const oct = (b / BANDS) * top - rise * sec;
        const open = clamp(n.unit(sec * speed, 100.37 + oct / height, 3) - shift, 0, 1);
        const sm = open * open * (3 - 2 * open);
        g[b] = Math.pow(10, (-(1 - sm) * depth) / 20);
      }
      const o = new Float32Array(K);
      let e0 = 0;
      let e1 = 0;
      for (let k = 0; k < K; k++) {
        const b = Math.floor(pos[k]);
        o[k] = m[k] * (g[b] + (g[b + 1] - g[b]) * (pos[k] - b));
        e0 += m[k] * m[k];
        e1 += o[k] * o[k];
      }
      // give part of the lost level back, so it changes color more than volume
      const up = e1 > 1e-12 ? Math.min(4, Math.pow(e0 / e1, 0.35)) : 1;
      for (let k = 0; k < K; k++) o[k] *= up;
      return o;
    });
    return withFrames(pv, mag, pv.fr);
  }),
);
export const SPECTRAL_MODULES: ModuleDef[] = [
  blur, freeze, accumulate, warp, invert, fold, peaks, specGate, winShuffle, specChorus, clouds, scatter, pluck, exaggerate, arpeggiate, specStretch, hpss,
  vocoder, combine, morph, interleave, formantTransplant, envFollow, pvPitch,
];