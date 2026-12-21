/**
 * Pitch-tracked Phase 4 modules: Tune, Pitch contour edits, Spectral tune, Spectral chord and FOF transplant.
 * `trackPitch` is a YIN-style tracker (difference function with cumulative mean normalisation).
 */
import { lpcOf } from './more';
import { P, SEL, OTHER, SIZE, binHz, restoreEnvelope, rmsOf, run, mk } from './spectral';
import { remap, analysePV, synthPV } from './stft';
import type { Audio, Channels, ModuleDef, Values } from './types';
import { clamp, cubic } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;
const pct = (x: number) => `${Math.round(x)}%`;
const hzF = (x: number) => `${Math.round(x)} Hz`;
const stF = (x: number) => `${x > 0 ? '+' : ''}${x} st`;
const NOTE = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

/** f0 in Hz for every `hop` samples (0 where the sound is unvoiced) */
export function trackPitch(x: Float32Array, sr: number, fmin: number, fmax: number, hop: number): Float32Array {
  const minLag = Math.max(2, Math.floor(sr / fmax));
  const maxLag = Math.min(Math.floor(sr / fmin), 4096);
  const W = Math.max(512, maxLag * 2);
  const T = Math.max(1, Math.floor(x.length / hop));
  const f0 = new Float32Array(T);
  const d = new Float32Array(maxLag + 2);
  const dn = new Float32Array(maxLag + 2);
  for (let t = 0; t < T; t++) {
    const s = Math.round(t * hop - W / 2);
    let energy = 0;
    for (let i = 0; i < W; i++) { const y = x[s + i] ?? 0; energy += y * y; }
    if (energy / W < 1e-7) continue;
    for (let lag = 1; lag <= maxLag; lag++) {
      let sum = 0;
      for (let i = 0; i < W - maxLag; i += 2) {
        const df = (x[s + i] ?? 0) - (x[s + i + lag] ?? 0);
        sum += df * df;
      }
      d[lag] = sum;
    }
    let acc = 0;
    dn[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      acc += d[lag];
      dn[lag] = acc > 0 ? (d[lag] * lag) / acc : 1;
    }
    let best = -1;
    for (let lag = minLag; lag < maxLag; lag++) {
      if (dn[lag] < 0.15) {
        while (lag + 1 < maxLag && dn[lag + 1] < dn[lag]) lag++;
        best = lag;
        break;
      }
    }
    if (best < 0) {
      let m = 1;
      for (let lag = minLag; lag < maxLag; lag++) if (dn[lag] < m) { m = dn[lag]; best = lag; }
      if (m > 0.35) { best = -1; }
    }
    if (best < 1) continue;
    const a = dn[best - 1];
    const b = dn[best];
    const c = dn[best + 1];
    const den = a - 2 * b + c;
    const off = Math.abs(den) > 1e-9 ? (0.5 * (a - c)) / den : 0;
    f0[t] = sr / (best + clamp(off, -1, 1));
  }
  return f0;
}

const midiOf = (f: number) => 69 + 12 * Math.log2(f / 440);
const hzOfMidi = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

const medianOf = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
};
const smooth = (a: Float32Array, w: number) => {
  if (w < 1) return a;
  const o = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) {
    let s = 0; let n = 0;
    for (let j = Math.max(0, i - w); j <= Math.min(a.length - 1, i + w); j++) { s += a[j]; n++; }
    o[i] = s / n;
  }
  return o;
};


/**
 * Polyphonic pitch finder for one analysis frame: harmonic summation over a log-spaced grid of candidate
 * pitches, picking the strongest, cancelling its harmonics and repeating. Returns up to `maxVoices` f0s in Hz.
 */
export function polyVoices(mag: Float32Array, binHzv: number, fmin: number, fmax: number, maxVoices: number, floor: number): number[] {
  const K = mag.length;
  const res = Float32Array.from(mag);
  const cands: number[] = [];
  for (let f = fmin; f <= fmax; f *= Math.pow(2, 1 / 36)) cands.push(f);
  const voices: number[] = [];
  let first = 0;
  for (let v = 0; v < maxVoices; v++) {
    let best = -1; let bs = 0;
    for (let i = 0; i < cands.length; i++) {
      let sum = 0;
      for (let h = 1; h <= 8; h++) {
        const b = Math.round((cands[i] * h) / binHzv);
        if (b + 1 >= K) break;
        sum += Math.max(res[b - 1] ?? 0, res[b], res[b + 1]) / Math.pow(h, 0.5);
      }
      if (sum > bs) { bs = sum; best = i; }
    }
    if (best < 0) break;
    if (v === 0) first = bs;
    if (bs < floor || bs < first * 0.35) break;
    const f0 = cands[best];
    voices.push(f0);
    for (let h = 1; h <= 16; h++) {
      const b = Math.round((f0 * h) / binHzv);
      for (let j = b - 2; j <= b + 2; j++) if (j >= 0 && j < K) res[j] = 0;
    }
  }
  return voices;
}

const RANGE = [P('fmin', 'Lowest pitch', 40, 400, 1, 70, hzF), P('fmax', 'Highest pitch', 150, 1500, 1, 600, hzF)];
const trackOf = (x: Float32Array, sr: number, v: Values, hop: number) => trackPitch(x, sr, num(v, 'fmin'), Math.max(num(v, 'fmax'), num(v, 'fmin') + 10), hop);
const SCALES: Record<string, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], pentatonic: [0, 2, 4, 7, 9],
  whole: [0, 2, 4, 6, 8, 10], fifths: [0, 7], octaves: [0], triad: [0, 4, 7], minortriad: [0, 3, 7], seventh: [0, 4, 7, 11],
};
const SCALE_OPTS: [string, string][] = [['chromatic', 'chromatic'], ['major', 'major'], ['minor', 'natural minor'], ['pentatonic', 'pentatonic'], ['whole', 'whole tone'], ['fifths', 'root and fifth'], ['octaves', 'octaves of the root'], ['triad', 'major triad'], ['minortriad', 'minor triad'], ['seventh', 'major seventh chord']];
const ROOT = P('root', 'Key / root note', 0, 11, 1, 0, (x) => NOTE[x]);

/**
 * One ratio per analysis frame: target(f)/f where the pitch is known; unvoiced frames take the nearest
 * voiced ratio so nothing jumps, then the whole curve is smoothed by `glide` frames.
 */
function frameRatios(pvHop: number, T: number, f0: Float32Array, trackHop: number, target: (f: number) => number, glide: number): Float32Array {
  const r = new Float32Array(T).fill(NaN);
  for (let t = 0; t < T; t++) {
    const f = f0[Math.min(f0.length - 1, Math.round((t * pvHop) / trackHop))];
    if (f > 0) r[t] = target(f) / f;
  }
  let last = NaN;
  for (let t = 0; t < T; t++) { if (Number.isNaN(r[t])) r[t] = last; else last = r[t]; }
  last = NaN;
  for (let t = T - 1; t >= 0; t--) { if (Number.isNaN(r[t])) r[t] = last; else last = r[t]; }
  for (let t = 0; t < T; t++) if (Number.isNaN(r[t])) r[t] = 1;
  return smooth(r, glide);
}

/** nearest note of a scale, as a midi number (reference A = ref Hz) */
function snapMidi(m: number, notes: number[], root: number): number {
  const rel = m - root;
  const oct = Math.floor(rel / 12);
  const within = rel - oct * 12;
  let best = notes[0]; let bd = 99;
  for (const nn of [...notes, 12 + notes[0]]) { const dd = Math.abs(nn - within); if (dd < bd) { bd = dd; best = nn; } }
  return oct * 12 + best + root;
}

const tune = mk(
  'pt-tune', 'pitch', 'Tune', 'retune a melody, a chord, or even noise to a scale',
  'Retunes the sound to a scale, in three ways. "One voice" tracks a single melody (voice, flute) and moves the whole sound with it, formants kept: the classic autotune snap. "Several voices" finds up to six simultaneous pitches in every moment (a chord, a choir, two instruments), retunes each voice and the overtones that belong to it separately, and leaves inharmonic parts alone. "Every partial" needs no pitch at all: each partial of anything, even noise or a bell, is snapped to the nearest note. Strength 100% is a hard snap; lower values only nudge. Glide smooths the jumps (one voice only).',
  [SEL('mode', 'Find pitch by', 'poly', [['mono', 'one voice (single melody)'], ['poly', 'several voices (chords, ensembles)'], ['partials', 'every partial (noise, bells, anything)']]), P('voices', 'Most voices', 1, 6, 1, 3), ...RANGE, SEL('scale', 'Scale', 'major', SCALE_OPTS), ROOT, P('strength', 'Strength', 0, 100, 1, 100, pct), P('glide', 'Glide (one voice)', 0, 30, 1, 4, (x) => `${x} frames`), P('ref', 'A =', 415, 466, 1, 440, hzF), SIZE],
  (v) => [str(v, 'mode') === 'mono' ? 'one voice' : str(v, 'mode') === 'poly' ? `${num(v, 'voices')} voices` : 'every partial', str(v, 'scale')],
  (a, v) => run(a, v, (pv, c) => {
    const notes = SCALES[str(v, 'scale')];
    const ref = num(v, 'ref');
    const st = num(v, 'strength') / 100;
    const root = num(v, 'root');
    const mode = str(v, 'mode');
    const target = (f: number) => {
      const m = 69 + 12 * Math.log2(f / ref);
      return f * Math.pow(2, ((snapMidi(m, notes, root) - m) * st) / 12);
    };
    if (mode === 'mono') {
      const hop = Math.max(64, pv.hop);
      const f0 = trackOf(a.ch[c], pv.sr, v, hop);
      const ratios = frameRatios(pv.hop, pv.mag.length, f0, hop, target, num(v, 'glide'));
      return restoreEnvelope(pv, remap(pv, (f, _k, t) => f * ratios[t]));
    }
    const bh = binHz(pv);
    if (mode === 'partials') return restoreEnvelope(pv, remap(pv, (f) => { const h = f * bh; return h < 30 ? f : target(h) / bh; }));
    const fmin = num(v, 'fmin');
    const fmax = Math.max(num(v, 'fmax'), fmin + 10);
    let peak = 1e-9;
    for (const m of pv.mag) for (let k = 0; k < m.length; k++) peak = Math.max(peak, m[k]);
    const voices = pv.mag.map((m) => polyVoices(m, bh, fmin, fmax, num(v, 'voices'), peak * 0.05));
    return restoreEnvelope(pv, remap(pv, (f, _k, t) => {
      const hz = f * bh;
      let bestRatio = 1; let bestDev = 0.2;
      for (const f0 of voices[t]) {
        const h = Math.round(hz / f0);
        if (h < 1 || h > 16) continue;
        const dev = Math.abs(hz - h * f0) / f0;
        if (dev < bestDev) { bestDev = dev; bestRatio = target(f0) / f0; }
      }
      return f * bestRatio;
    }));
  }, true),
);

const pitchContour = mk(
  'pt-contour', 'pitch', 'Pitch contour', 'flatten, exaggerate, invert or smooth the melody',
  'Tracks the pitch curve of a voice or instrument and rewrites it while keeping the timbre. Flatten pulls the pitch toward its average (monotone speech); Exaggerate widens the ups and downs (singsong); Invert turns rises into falls around the average; Smooth rounds off the wobbles; Transpose shifts everything. Amount sets how far the edit goes.',
  [...RANGE, SEL('op', 'Edit', 'flatten', [['flatten', 'flatten (monotone)'], ['exag', 'exaggerate'], ['invert', 'invert'], ['smooth', 'smooth'], ['shift', 'transpose only']]), P('amount', 'Amount', 0, 200, 1, 100, pct), P('semi', 'Transpose', -24, 24, 0.1, 0, stF), SIZE],
  (v) => [str(v, 'op'), pct(num(v, 'amount'))],
  (a, v) => run(a, v, (pv, c) => {
    const hop = Math.max(64, pv.hop);
    const f0 = trackOf(a.ch[c], pv.sr, v, hop);
    const voiced = Array.from(f0).filter((f) => f > 0).map(midiOf);
    if (voiced.length < 4) throw new Error('Pitch contour: no clear pitch found; widen the pitch range or use a more pitched sound');
    const centre = medianOf(voiced);
    const am = num(v, 'amount') / 100;
    const op = str(v, 'op');
    const semi = num(v, 'semi');
    const glide = op === 'smooth' ? Math.round(2 + am * 10) : 2;
    const ratios = frameRatios(pv.hop, pv.mag.length, f0, hop, (f) => {
      const m = midiOf(f);
      let m2 = m;
      if (op === 'flatten') m2 = m + (centre - m) * Math.min(1, am);
      else if (op === 'exag') m2 = centre + (m - centre) * (1 + am);
      else if (op === 'invert') m2 = m + (2 * centre - 2 * m) * Math.min(1, am);
      return hzOfMidi(m2 + semi);
    }, glide);
    if (op === 'smooth') {
      // smoothing is the glide itself: the ratio curve already follows the contour, so round it off more
      for (let t = 0; t < ratios.length; t++) ratios[t] = 1;
      const m = Float32Array.from(f0, (f) => (f > 0 ? midiOf(f) : NaN));
      let last = centre;
      for (let i = 0; i < m.length; i++) { if (Number.isNaN(m[i])) m[i] = last; else last = m[i]; }
      const sm = smooth(m, glide);
      for (let t = 0; t < ratios.length; t++) {
        const i = Math.min(f0.length - 1, Math.round((t * pv.hop) / hop));
        if (f0[i] > 0) ratios[t] = hzOfMidi(sm[i] + semi) / f0[i];
      }
    }
    return restoreEnvelope(pv, remap(pv, (f, _k, t) => f * ratios[t]));
  }, true),
);

const spectralTune = mk(
  'pt-spectune', 'pitch', 'Spectral tune', 'pull every partial onto the harmonics of chosen notes',
  'Every partial in the sound is moved to the nearest harmonic of the notes you choose (a root, a fifth, a chord). Unlike Tune it does not need to find a pitch: noisy and inharmonic sounds are forced into the chosen harmony, so a bell, a crowd or a machine hum comes out singing the chord. Harmonics counts how many overtones of each note are available as landing places.',
  [SEL('chord', 'Notes', 'triad', [['single', 'one note'], ['fifths', 'root and fifth'], ['triad', 'major triad'], ['minortriad', 'minor triad'], ['seventh', 'major seventh chord']]), P('note', 'Lowest note', 24, 72, 1, 45, (x) => `${NOTE[x % 12]}${Math.floor(x / 12) - 1}`), P('harm', 'Harmonics per note', 1, 40, 1, 16), P('amount', 'Amount', 0, 100, 1, 100, pct), SEL('keep', 'Formants', 'keep', [['keep', 'keep'], ['move', 'move']]), SIZE],
  (v) => [str(v, 'chord'), `${num(v, 'harm')} harmonics`],
  (a, v) => run(a, v, (pv) => {
    const bh = binHz(pv);
    const iv: Record<string, number[]> = { single: [0], fifths: [0, 7], triad: [0, 4, 7], minortriad: [0, 3, 7], seventh: [0, 4, 7, 11] };
    const roots = iv[str(v, 'chord')].map((i) => hzOfMidi(num(v, 'note') + i));
    const targets: number[] = [];
    for (const r of roots) for (let n = 1; n <= num(v, 'harm'); n++) if (r * n < pv.sr / 2) targets.push(r * n);
    targets.sort((x, y) => x - y);
    if (!targets.length) return pv;
    const am = num(v, 'amount') / 100;
    const snap = (f: number) => {
      const h = f * bh;
      if (h < 30) return f;
      let lo = 0; let hi = targets.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (targets[mid] < h) lo = mid + 1; else hi = mid; }
      const c1 = targets[lo];
      const c0 = targets[Math.max(0, lo - 1)];
      const best = Math.abs(c0 - h) < Math.abs(c1 - h) ? c0 : c1;
      return (h + (best - h) * am) / bh;
    };
    const moved = remap(pv, (f) => snap(f));
    return str(v, 'keep') === 'keep' ? restoreEnvelope(pv, moved) : moved;
  }, true),
);

const spectralChord: ModuleDef = {
  id: 'pt-chord',
  tab: 'pitch',
  name: 'Spectral chord',
  blurb: 'turn a sound into a chord of itself',
  about: 'Stacks transposed copies of the sound at chord intervals, each keeping the original formants so a voice stays a voice instead of becoming chipmunks. "Add chord notes where" decides which moments get the extra notes: wherever a pitch is found even in a chord or ensemble (several voices), only where one clear melody pitch is found, or everywhere including noise. Spread staggers each voice slightly in time and level so the chord breathes.',
  params: [SEL('chord', 'Chord', 'triad', [['triad', 'major triad'], ['minortriad', 'minor triad'], ['seventh', 'major seventh'], ['minorseventh', 'minor seventh'], ['sus', 'suspended fourth'], ['fifths', 'stacked fifths'], ['octaves', 'octaves'], ['cluster', 'cluster (semitones)']]), P('inv', 'Inversion (notes moved up an octave)', 0, 3, 1, 0), P('mix', 'Chord level', 0, 100, 1, 70, pct), P('spread', 'Spread (stagger and level)', 0, 100, 1, 25, pct), SEL('follow', 'Add chord notes where', 'poly', [['poly', 'any pitch is found (also chords and ensembles)'], ['yes', 'one clear melody pitch is found'], ['no', 'everywhere (also noise)']]), ...RANGE, SIZE],
  summary: (v) => [str(v, 'chord'), pct(num(v, 'mix'))],
  process(a, v) {
    const sets: Record<string, number[]> = { triad: [4, 7], minortriad: [3, 7], seventh: [4, 7, 11], minorseventh: [3, 7, 10], sus: [5, 7], fifths: [7, 14], octaves: [12, -12], cluster: [1, 2, 3] };
    const iv = sets[str(v, 'chord')].slice();
    for (let i = 0; i < num(v, 'inv') && i < iv.length; i++) iv[i] += 12;
    const N = Number(str(v, 'size'));
    const sp = num(v, 'spread') / 100;
    const ch: Channels = a.ch.map((d) => {
      const pv = analysePV(d, a.sr, N);
      const th = Math.max(64, pv.hop);
      const follow = str(v, 'follow');
      const track = follow === 'yes' ? trackOf(d, a.sr, v, th) : null;
      let gate: boolean[] | null = null;
      if (follow === 'poly') {
        let peak = 1e-9;
        for (const m of pv.mag) for (let k = 0; k < m.length; k++) peak = Math.max(peak, m[k]);
        gate = pv.mag.map((m) => polyVoices(m, a.sr / N, num(v, 'fmin'), Math.max(num(v, 'fmax'), num(v, 'fmin') + 10), 1, peak * 0.05).length > 0);
      }
      const out = d.slice();
      iv.forEach((semi, vi) => {
        const ratio = Math.pow(2, semi / 12);
        const moved = restoreEnvelope(pv, remap(pv, (f) => f * ratio));
        if (gate) {
          for (let t = 0; t < moved.mag.length; t++) if (!gate[t]) moved.mag[t] = new Float32Array(moved.mag[t].length);
        }
        if (track) {
          for (let t = 0; t < moved.mag.length; t++) {
            const i = Math.min(track.length - 1, Math.round((t * pv.hop) / th));
            if (track[i] <= 0) moved.mag[t] = new Float32Array(moved.mag[t].length);
          }
        }
        const y = synthPV(moved, pv.len);
        const r = rmsOf(y);
        const g = ((r > 1e-9 ? rmsOf(d) / r : 0) * (num(v, 'mix') / 100) * (1 - sp * 0.4 * vi)) / Math.sqrt(iv.length);
        const delay = Math.round(sp * 0.012 * a.sr * (vi + 1));
        for (let i = 0; i + delay < out.length && i < y.length; i++) out[i + delay] += y[i] * g;
      });
      let pk = 0;
      for (let i = 0; i < out.length; i++) pk = Math.max(pk, Math.abs(out[i]));
      const lim = pk > 0.98 ? 0.95 / pk : 1;
      return lim === 1 ? out : out.map((s) => s * lim);
    });
    return { ch, sr: a.sr };
  },
};

/** formant frequencies, relative amplitudes and bandwidths from an LPC model at one position */
function formantsOf(x: Float32Array, start: number, len: number, order: number, sr: number, count: number): { f: number; a: number; bw: number }[] {
  const { a } = lpcOf(x, start, len, order);
  const NP = 512;
  const resp = new Float32Array(NP);
  for (let i = 0; i < NP; i++) {
    const w = (Math.PI * i) / NP;
    let re = 0; let im = 0;
    for (let k = 0; k <= order; k++) { re += a[k] * Math.cos(w * k); im -= a[k] * Math.sin(w * k); }
    resp[i] = 1 / Math.sqrt(re * re + im * im + 1e-12);
  }
  const peaks: { f: number; a: number; bw: number }[] = [];
  const binHzv = sr / 2 / NP;
  for (let i = 2; i < NP - 2; i++) {
    if (resp[i] > resp[i - 1] && resp[i] >= resp[i + 1] && resp[i] > 1.2 * Math.min(resp[i - 2], resp[i + 2])) {
      let lo = i; let hi = i;
      while (lo > 0 && resp[lo] > resp[i] * 0.707) lo--;
      while (hi < NP - 1 && resp[hi] > resp[i] * 0.707) hi++;
      peaks.push({ f: i * binHzv, a: resp[i], bw: Math.max(40, (hi - lo) * binHzv) });
    }
  }
  peaks.sort((p, q) => q.a - p.a);
  const top = peaks.slice(0, count).sort((p, q) => p.f - q.f);
  const mx = Math.max(1e-9, ...top.map((p) => p.a));
  return top.map((p) => ({ ...p, a: p.a / mx }));
}


/** classic sung-vowel formant tables (centre Hz, level dB, bandwidth Hz), five formants each */
const VOWEL_TABLE: Record<string, Record<string, [number, number, number][]>> = {
  soprano: {
    a: [[800, 0, 80], [1150, -6, 90], [2900, -32, 120], [3900, -20, 130], [4950, -50, 140]],
    e: [[350, 0, 60], [2000, -20, 100], [2800, -15, 120], [3600, -40, 150], [4950, -56, 200]],
    i: [[270, 0, 60], [2140, -12, 90], [2950, -26, 100], [3900, -26, 120], [4950, -44, 120]],
    o: [[450, 0, 40], [800, -11, 80], [2830, -22, 100], [3800, -22, 120], [4950, -50, 120]],
    u: [[325, 0, 50], [700, -16, 60], [2700, -35, 170], [3800, -40, 180], [4950, -60, 200]],
  },
  alto: {
    a: [[800, 0, 80], [1150, -4, 90], [2800, -20, 120], [3500, -36, 130], [4950, -60, 140]],
    e: [[400, 0, 60], [1600, -24, 80], [2700, -30, 120], [3300, -35, 150], [4950, -60, 200]],
    i: [[350, 0, 50], [1700, -20, 100], [2700, -30, 120], [3700, -36, 150], [4950, -60, 200]],
    o: [[450, 0, 70], [800, -9, 80], [2830, -16, 100], [3500, -28, 130], [4950, -55, 135]],
    u: [[325, 0, 50], [700, -12, 60], [2530, -30, 170], [3500, -40, 180], [4950, -64, 200]],
  },
  tenor: {
    a: [[650, 0, 80], [1080, -6, 90], [2650, -7, 120], [2900, -8, 130], [3250, -22, 140]],
    e: [[400, 0, 70], [1700, -14, 80], [2600, -12, 100], [3200, -14, 120], [3580, -20, 120]],
    i: [[290, 0, 40], [1870, -15, 90], [2800, -18, 100], [3250, -20, 120], [3540, -30, 120]],
    o: [[400, 0, 40], [800, -10, 80], [2600, -12, 100], [2800, -12, 120], [3000, -26, 120]],
    u: [[350, 0, 40], [600, -20, 80], [2700, -17, 100], [2900, -14, 120], [3300, -26, 120]],
  },
  bass: {
    a: [[600, 0, 60], [1040, -7, 70], [2250, -9, 110], [2450, -9, 120], [2750, -20, 130]],
    e: [[400, 0, 40], [1620, -12, 80], [2400, -9, 100], [2800, -12, 120], [3100, -18, 120]],
    i: [[250, 0, 60], [1750, -30, 90], [2600, -16, 100], [3050, -22, 120], [3340, -28, 120]],
    o: [[400, 0, 40], [750, -11, 80], [2400, -21, 100], [2600, -20, 120], [2900, -40, 120]],
    u: [[350, 0, 40], [600, -20, 80], [2400, -32, 100], [2675, -28, 120], [2950, -36, 120]],
  },
};
const VOWELS: [string, string][] = [['a', 'a (father)'], ['e', 'e (bed)'], ['i', 'i (see)'], ['o', 'o (go)'], ['u', 'u (moon)']];
const tableFormants = (voice: string, v1: string, v2: string, u: number, count: number) => {
  const A = VOWEL_TABLE[voice][v1];
  const B = VOWEL_TABLE[voice][v2];
  return A.slice(0, count).map((fa, i) => {
    const fb = B[i];
    const f = fa[0] + (fb[0] - fa[0]) * u;
    const db = fa[1] + (fb[1] - fa[1]) * u;
    return { f, a: Math.pow(10, db / 20), bw: fa[2] + (fb[2] - fa[2]) * u };
  });
};

const fofTransplant: ModuleDef = {
  id: 'pt-fof',
  tab: 'spectral',
  name: 'FOF transplant',
  blurb: 'sing the second sound\'s vowels at this sound\'s pitch',
  about: 'Tracks the pitch of this sound, takes formants (vocal-tract resonances) either measured from a second sound or from a hand-set table of sung vowels (soprano, alto, tenor, bass; a e i o u, with an optional glide from one vowel to another over the sound), and builds a new voice from scratch: one short FOF burst per formant per pitch period, the way speech and singing synthesisers work. The result has this sound\'s melody and rhythm and the second sound\'s vowel colour. Where this sound has no pitch it falls back on the fixed pitch below, so noise comes out whispered or buzzing.',
  params: [SEL('formSrc', 'Formants come from', 'lpc', [['lpc', 'the second sound (measured)'], ['table', 'a vowel table (set by hand)']]), OTHER, SEL('voice', 'Table voice', 'alto', [['soprano', 'soprano'], ['alto', 'alto'], ['tenor', 'tenor'], ['bass', 'bass']]), SEL('vowel1', 'Table vowel', 'a', VOWELS), SEL('vowel2', 'Glide to vowel', 'a', VOWELS), P('formants', 'Formants', 2, 6, 1, 4), P('order', 'Model order', 8, 32, 1, 18), P('fallback', 'Pitch where there is none', 50, 400, 1, 110, hzF), P('bw', 'Bandwidth scale', 0.3, 3, 0.05, 1, (x) => `×${x.toFixed(2)}`), P('attack', 'FOF attack', 0.5, 8, 0.1, 2.5, (x) => `${x} ms`), P('tone', 'Dry sound mixed in', 0, 100, 1, 0, pct), ...RANGE],
  summary: (v) => [str(v, 'formSrc') === 'table' ? `${str(v, 'voice')} ${str(v, 'vowel1')}→${str(v, 'vowel2')}` : `${num(v, 'formants')} formants`],
  async process(a, v, env): Promise<Audio> {
    const useTable = str(v, 'formSrc') === 'table';
    const id = str(v, 'other');
    const B0 = !useTable && id ? await env.getAudio(id) : null;
    if (!useTable && !B0) throw new Error('FOF transplant: choose the second sound, or switch to a vowel table');
    const sr = a.sr;
    const rb = B0 ? B0.sr / sr : 1;
    const bm = B0 ? new Float32Array(Math.floor(B0.ch[0].length / rb)) : new Float32Array(1);
    if (B0) for (let i = 0; i < bm.length; i++) bm[i] = cubic(B0.ch[0], i * rb);
    const x = a.ch.length > 1 ? a.ch[0].map((s, i) => (s + a.ch[1][i]) / 2) : a.ch[0];
    const n = x.length;
    const TH = 128;
    const f0 = trackOf(x, sr, v, TH);
    const loud = new Float32Array(f0.length);
    for (let t = 0; t < f0.length; t++) {
      let s = 0;
      for (let i = 0; i < 512; i++) { const y = x[Math.max(0, t * TH - 256 + i)] ?? 0; s += y * y; }
      loud[t] = Math.sqrt(s / 512);
    }
    const out = new Float32Array(n + sr);
    const L = Math.max(256, Math.round(0.03 * sr));
    const cache = new Map<number, { f: number; a: number; bw: number }[]>();
    let pos = 0;
    while (pos < n) {
      const ti = Math.min(f0.length - 1, Math.floor(pos / TH));
      const f = f0[ti] > 0 ? f0[ti] : num(v, 'fallback');
      const period = Math.max(16, Math.round(sr / f));
      const bi = Math.floor((pos / n) * Math.max(1, bm.length - L));
      const key = Math.round(bi / 2048);
      let fm = useTable ? undefined : cache.get(key);
      if (useTable) fm = tableFormants(str(v, 'voice'), str(v, 'vowel1'), str(v, 'vowel2'), pos / Math.max(1, n), Math.min(5, num(v, 'formants')));
      else if (!fm) { fm = formantsOf(bm, Math.max(0, key * 2048), L, num(v, 'order'), sr, num(v, 'formants')); cache.set(key, fm); }
      const amp = loud[ti] * 3;
      const dur = Math.min(Math.round(0.025 * sr), period * 4);
      const att = Math.max(2, Math.round((num(v, 'attack') / 1000) * sr));
      for (const fo of fm ?? []) {
        const alpha = Math.PI * fo.bw * num(v, 'bw');
        for (let i = 0; i < dur && pos + i < out.length; i++) {
          const tt = i / sr;
          const rise = i < att ? 0.5 * (1 - Math.cos((Math.PI * i) / att)) : 1;
          out[pos + i] += amp * fo.a * rise * Math.exp(-alpha * tt) * Math.sin(2 * Math.PI * fo.f * tt);
        }
      }
      pos += period;
    }
    const y = out.subarray(0, n);
    const r = rmsOf(y);
    const g = r > 1e-9 ? rmsOf(x) / r : 1;
    const dry = num(v, 'tone') / 100;
    const mono = Float32Array.from(y, (s, i) => s * g * (1 - dry * 0.5) + x[i] * dry);
    return { ch: a.ch.map(() => mono.slice()), sr };
  },
};

export const PITCH_MODULES: ModuleDef[] = [tune, pitchContour, spectralTune, spectralChord, fofTransplant];
