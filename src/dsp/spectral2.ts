/**
 * More phase-vocoder processors (Phase 4 leftovers): spectral dynamics and filters, cavitation, averaging,
 * self-similarity, fractal spectra, inner glissandi, glisten, pitch removal, matrix and image operations,
 * atoms, sphinx, verges and pitch quantising. All of them edit the analysis frames from stft.ts.
 */
import { SEL, P, SIZE, OTHER, mk, run, withFrames, binHz, hz, pct, sec, st, crossModule, restoreEnvelope, rmsOf } from './spectral';
import { analysePV, envelopeOf, remap, synthPV } from './stft';
import type { PV } from './stft';
import type { Audio, Channels, ModuleDef, Values } from './types';
import { clamp, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;
const dbFmt = (v: number) => `${v} dB`;
const clonePv = (pv: PV) => pv.mag.map((m) => m.slice());

/** magnitude of a second sound, aligned to this one's frames (stretched to fit) */
async function otherMag(a: Audio, v: Values, getAudio: (id: string) => Promise<Audio | null>, c: number, N: number): Promise<Float32Array[] | null> {
  const id = str(v, 'other');
  if (!id) return null;
  const b = await getAudio(id);
  if (!b) return null;
  let d = b.ch[Math.min(c, b.ch.length - 1)];
  if (b.sr !== a.sr) {
    const r = b.sr / a.sr;
    const o = new Float32Array(Math.floor(d.length / r));
    for (let i = 0; i < o.length; i++) o[i] = d[Math.min(d.length - 1, Math.floor(i * r))];
    d = o;
  }
  return analysePV(d, a.sr, N).mag;
}

// ---------------------------------------------------------------- dynamics and filters

const specDynamics: ModuleDef = {
  id: 'spec-dynamics',
  tab: 'spectral',
  name: 'Spectral dynamics',
  blurb: 'gate, duck, expand or compress each band and time slice',
  about: 'A compressor, expander or gate that works on every frequency band in every time slice separately, so loud partials are tamed while quiet ones are lifted (or the reverse), with no pumping across the spectrum. The level it reacts to can come from the sound itself or from a second sound: "duck" then dips this sound wherever the second one is loud, band by band.',
  params: [
    SEL('mode', 'Operation', 'compress', [['compress', 'compress'], ['expand', 'expand (deepen quiet parts)'], ['gate', 'gate'], ['duck', 'duck by the other sound']]),
    SEL('source', 'Level taken from', 'self', [['self', 'this sound'], ['other', 'the second sound']]),
    OTHER,
    P('thr', 'Threshold', -90, 0, 1, -40, dbFmt),
    P('ratio', 'Ratio', 1, 20, 0.1, 4, (x) => `${x}:1`),
    P('depth', 'Duck depth', 0, 100, 1, 85, pct),
    SIZE,
  ],
  summary: (v) => [str(v, 'mode'), `${num(v, 'thr')} dB`],
  async process(a, v, env) {
    const N = Number(str(v, 'size'));
    const ch: Channels = [];
    for (let c = 0; c < a.ch.length; c++) {
      const pv = analysePV(a.ch[c], a.sr, N);
      let S = pv.mag;
      if (str(v, 'source') === 'other' || str(v, 'mode') === 'duck') {
        const o = await otherMag(a, v, env.getAudio, c, N);
        if (!o) throw new Error('Spectral dynamics: choose the second sound');
        S = pv.mag.map((_, t) => o[Math.min(o.length - 1, Math.floor((t / Math.max(1, pv.mag.length - 1)) * (o.length - 1)))]);
      }
      let ref = 1e-9;
      for (const m of S) for (let k = 0; k < m.length; k++) if (m[k] > ref) ref = m[k];
      const thr = num(v, 'thr');
      const ratio = num(v, 'ratio');
      const mode = str(v, 'mode');
      const mag = pv.mag.map((m, t) => {
        const o = new Float32Array(m.length);
        for (let k = 0; k < m.length; k++) {
          const lv = 20 * Math.log10(S[t][k] / ref + 1e-9);
          let g = 1;
          if (mode === 'compress') g = lv > thr ? Math.pow(10, (-(lv - thr) * (1 - 1 / ratio)) / 20) : 1;
          else if (mode === 'expand') g = lv < thr ? Math.pow(10, (-(thr - lv) * (ratio - 1)) / 20) : 1;
          else if (mode === 'gate') g = lv < thr ? 0 : 1;
          else g = lv > thr ? 1 - (num(v, 'depth') / 100) * clamp((lv - thr) / 12, 0, 1) : 1;
          o[k] = m[k] * g;
        }
        return o;
      });
      const out = withFrames(pv, mag, pv.fr);
      const y = synthPV(out, out.len);
      const r = rmsOf(y);
      const g = r > 1e-9 ? Math.min(30, rmsOf(a.ch[c]) / r) : 1;
      if (mode !== 'gate' && mode !== 'duck') for (let i = 0; i < y.length; i++) y[i] *= g;
      ch.push(y);
    }
    return { ch, sr: a.sr };
  },
};

const specFilter = mk(
  'spec-filter', 'spectral', 'Spectral filter', 'brick-wall low, high, band or notch',
  'A filter drawn directly on the spectrum: everything outside (or inside) the chosen range is removed, with a near-vertical edge that ordinary filters cannot give. Depth is how far the removed region is lowered; softness rounds the edge over a fraction of an octave.',
  [SEL('type', 'Type', 'low', [['low', 'low-pass'], ['high', 'high-pass'], ['band', 'band-pass'], ['notch', 'notch']]), P('freq', 'Frequency', 40, 16000, 1, 2000, hz), P('width', 'Band width (band/notch)', 0.05, 6, 0.05, 1, (x) => `${x} oct`), P('soft', 'Edge softness', 0, 1, 0.01, 0.05, (x) => `${x} oct`), P('depth', 'Depth', 6, 120, 1, 90, dbFmt), SIZE],
  (v) => [str(v, 'type'), hz(num(v, 'freq'))],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const bh = binHz(pv);
    const g0 = Math.pow(10, -num(v, 'depth') / 20);
    const fc = num(v, 'freq');
    const w = num(v, 'width') / 2;
    const soft = Math.max(1e-3, num(v, 'soft'));
    const gain = new Float32Array(K);
    for (let k = 0; k < K; k++) {
      const o = Math.log2(Math.max(1, k * bh) / fc); // octaves from the edge/centre
      let inside: number; // 1 = kept
      const ss = (x: number) => clamp(x / soft + 0.5, 0, 1);
      const type = str(v, 'type');
      if (type === 'low') inside = ss(-o);
      else if (type === 'high') inside = ss(o);
      else if (type === 'band') inside = Math.min(ss(w - Math.abs(o)), 1);
      else inside = 1 - Math.min(ss(w - Math.abs(o)), 1);
      gain[k] = g0 + (1 - g0) * inside;
    }
    return withFrames(pv, pv.mag.map((m) => m.map((x, k) => x * gain[k])), pv.fr);
  }),
);

const cavitation = mk(
  'cavitation', 'spectral', 'Cavitation', 'cut holes in the time-frequency image',
  'Punches random rectangular holes in the spectrogram: patches of frequency vanish for a moment, leaving windows through which only the rest of the sound can be heard. Many small holes make a porous, lace-like texture; a few large ones make the sound seem to be interrupted by something passing in front of it.',
  [P('rate', 'Holes per second', 0.5, 400, 0.5, 30, (x) => `${x}/s`), P('time', 'Hole length', 10, 2000, 5, 120, (x) => `${x} ms`), P('size', 'Hole height', 0.1, 4, 0.05, 0.8, (x) => `${x} oct`), P('depth', 'How empty', 0, 100, 1, 100, pct), P('seed', 'Seed', 1, 999, 1, 5), SIZE],
  (v) => [`${num(v, 'rate')}/s`, `${num(v, 'time')} ms`],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const K = pv.N / 2 + 1;
    const rand = rng(num(v, 'seed') * 6007);
    const mag = clonePv(pv);
    const seconds = (T * pv.hop) / pv.sr;
    const n = Math.round(num(v, 'rate') * seconds);
    const hf = Math.max(1, Math.round((num(v, 'time') / 1000) * pv.sr / pv.hop / 2));
    const keep = 1 - num(v, 'depth') / 100;
    for (let i = 0; i < n; i++) {
      const t0 = Math.floor(rand() * T);
      const kc = Math.exp(Math.log(3) + rand() * (Math.log(K - 1) - Math.log(3)));
      const klo = Math.max(0, Math.floor(kc * Math.pow(2, -num(v, 'size') / 2)));
      const khi = Math.min(K - 1, Math.ceil(kc * Math.pow(2, num(v, 'size') / 2)));
      for (let t = Math.max(0, t0 - hf); t <= Math.min(T - 1, t0 + hf); t++) {
        const edge = 1 - Math.pow(Math.abs(t - t0) / hf, 4); // soft sides in time
        for (let k = klo; k <= khi; k++) mag[t][k] *= 1 - (1 - keep) * clamp(edge, 0, 1);
      }
    }
    return withFrames(pv, mag, pv.fr);
  }),
);

const specAverage = mk(
  'spec-average', 'spectral', 'Average', 'average the energy across neighbouring channels',
  'Each frequency channel takes the average loudness of its neighbours, so narrow partials spread into wider bands: tones turn into noise-like colour, vowels into breath. Width is how many channels either side are averaged. Mix brings back some of the original detail.',
  [P('width', 'Width', 1, 200, 1, 12, (x) => `${x} channels`), P('mix', 'Amount', 0, 100, 1, 100, pct), SIZE],
  (v) => [`${num(v, 'width')} ch`, pct(num(v, 'mix'))],
  (a, v) => run(a, v, (pv) => {
    const w = num(v, 'width');
    const am = num(v, 'mix') / 100;
    const mag = pv.mag.map((m) => {
      const K = m.length;
      const pre = new Float64Array(K + 1);
      for (let k = 0; k < K; k++) pre[k + 1] = pre[k] + m[k];
      return m.map((x, k) => {
        const lo = Math.max(0, k - w);
        const hi = Math.min(K - 1, k + w);
        const avg = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
        return x * (1 - am) + avg * am;
      });
    });
    return withFrames(pv, mag, pv.fr);
  }),
);

const selfSimilar = mk(
  'spec-selfsim', 'spectral', 'Self-similar', 'replace windows with similar, louder windows',
  'Every moment of the sound is swapped for the most similar-sounding moment within reach that is louder, so the sound keeps its character but repeats and reinforces itself: speech stutters into itself, textures thicken. Reach is how far (in seconds) it looks; Amount is the share of moments replaced.',
  [P('reach', 'Reach', 0.1, 10, 0.1, 1.5, sec), P('amount', 'Amount', 0, 100, 1, 70, pct), P('seed', 'Seed', 1, 999, 1, 3), SIZE],
  (v) => [sec(num(v, 'reach')), pct(num(v, 'amount'))],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const K = pv.N / 2 + 1;
    const rand = rng(num(v, 'seed') * 733);
    // a coarse description of each moment: 40 log-spaced bands, unit length
    const B = 40;
    const desc: Float32Array[] = [];
    const energy = new Float32Array(T);
    for (let t = 0; t < T; t++) {
      const d = new Float32Array(B);
      let e = 0;
      for (let k = 1; k < K; k++) {
        const b = Math.min(B - 1, Math.floor((Math.log(k) / Math.log(K)) * B));
        d[b] += pv.mag[t][k] * pv.mag[t][k];
        e += pv.mag[t][k] * pv.mag[t][k];
      }
      energy[t] = e;
      const n = Math.sqrt(d.reduce((s, x) => s + x * x, 0)) + 1e-12;
      for (let b = 0; b < B; b++) d[b] /= n;
      desc.push(d);
    }
    const R = Math.max(1, Math.round((num(v, 'reach') * pv.sr) / pv.hop));
    const mag = pv.mag.map((m) => m.slice());
    const fr = pv.fr.map((f) => f.slice());
    for (let t = 0; t < T; t++) {
      if (rand() * 100 >= num(v, 'amount')) continue;
      let best = -1;
      let bs = 0.5;
      for (let j = Math.max(0, t - R); j <= Math.min(T - 1, t + R); j++) {
        if (j === t || energy[j] < energy[t]) continue;
        let s = 0;
        for (let b = 0; b < B; b++) s += desc[t][b] * desc[j][b];
        if (s > bs) { bs = s; best = j; }
      }
      if (best >= 0) { mag[t] = pv.mag[best].slice(); fr[t] = pv.fr[best].slice(); }
    }
    return withFrames(pv, mag, fr);
  }, true),
);

const fractalSpectrum = mk(
  'spec-fractal', 'spectral', 'Fractal spectrum', 'stack transposed copies of the spectrum',
  'Adds copies of the whole spectrum transposed by a fixed ratio, then copies of those copies, each quieter than the last, so the sound gains overtones that echo its own shape at larger and smaller scales. Ratio 2 stacks octaves; 1.5 piles up fifths; odd ratios give inharmonic, bell-like cascades. Direction chooses copies above, below or both.',
  [P('layers', 'Copies', 1, 6, 1, 3), P('ratio', 'Ratio', 1.05, 4, 0.01, 2), P('decay', 'Each copy quieter by', 0, 24, 0.5, 6, dbFmt), SEL('dir', 'Direction', 'up', [['up', 'above'], ['down', 'below'], ['both', 'both']]), SIZE],
  (v) => [`${num(v, 'layers')} × ${num(v, 'ratio')}`, str(v, 'dir')],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const mag = clonePv(pv);
    const fr = pv.fr.map((f) => f.slice());
    const add = (r: number, g: number) => {
      const moved = remap(pv, (f) => f * r);
      for (let t = 0; t < mag.length; t++) {
        for (let k = 0; k < K; k++) {
          const x = moved.mag[t][k] * g;
          if (x > mag[t][k] * 0.5) fr[t][k] = moved.fr[t][k] || k;
          mag[t][k] += x;
        }
      }
    };
    const dir = str(v, 'dir');
    for (let i = 1; i <= num(v, 'layers'); i++) {
      const g = Math.pow(10, (-num(v, 'decay') * i) / 20);
      if (dir !== 'down') add(Math.pow(num(v, 'ratio'), i), g);
      if (dir !== 'up') add(Math.pow(num(v, 'ratio'), -i), g);
    }
    return withFrames(pv, mag, fr);
  }, true),
);

const innerGlissandi = mk(
  'spec-glis', 'spectral', 'Inner glissandi', 'partials glide inside a fixed spectral envelope',
  'Every partial slides in pitch, over and over, while the overall tone colour (the spectral envelope) stays where it was, so a voice seems to hold its vowel while its harmonics swoop up or down inside it. Depth is the size of each glide; rate how often it repeats; direction picks up, down, alternating partials or random groups.',
  [P('depth', 'Glide size', 0.5, 24, 0.1, 5, st), P('rate', 'Glides per second', 0.05, 10, 0.05, 0.7, (x) => `${x}/s`), SEL('dir', 'Direction', 'alt', [['up', 'up'], ['down', 'down'], ['alt', 'alternate partials up/down'], ['rand', 'random groups']]), P('seed', 'Seed', 1, 999, 1, 3), SIZE],
  (v) => [st(num(v, 'depth')), `${num(v, 'rate')}/s`],
  (a, v) => run(a, v, (pv) => {
    const rand = rng(num(v, 'seed') * 59);
    const dirs = Array.from({ length: pv.N }, () => (rand() < 0.5 ? -1 : 1));
    const moved = remap(pv, (f, k, t) => {
      const u = (t * pv.hop * num(v, 'rate')) / pv.sr % 1;
      const d = str(v, 'dir');
      const s = d === 'up' ? 1 : d === 'down' ? -1 : d === 'alt' ? (k % 2 ? 1 : -1) : dirs[Math.floor(k / 6)];
      return f * Math.pow(2, (s * num(v, 'depth') * u) / 12);
    });
    return restoreEnvelope(pv, moved);
  }),
);

const blurTrace = mk(
  'spec-blurtrace', 'spectral', 'Blur and trace', 'blur over time, then keep only the loudest partials',
  'Smears the sound over time and then keeps only the N strongest partials in each moment: a ghostly, sparse, slowly drifting skeleton of the original. More blur makes the lines steadier; fewer partials make it thinner.',
  [P('span', 'Blur span', 0.02, 4, 0.01, 0.3, sec), P('n', 'Partials kept', 1, 100, 1, 12), SIZE],
  (v) => [sec(num(v, 'span')), `${num(v, 'n')} partials`],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const K = pv.N / 2 + 1;
    const half = Math.max(1, Math.round((num(v, 'span') * pv.sr) / pv.hop / 2));
    const mag = clonePv(pv);
    for (let k = 0; k < K; k++) {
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
    for (let t = 0; t < T; t++) {
      const sorted = Float32Array.from(mag[t]).sort();
      const thr = sorted[Math.max(0, K - Math.round(num(v, 'n')))];
      for (let k = 0; k < K; k++) if (mag[t][k] < thr) mag[t][k] = 0;
    }
    return withFrames(pv, mag, pv.fr);
  }, true),
);

const glisten = mk(
  'spec-glisten', 'spectral', 'Glisten', 'play random sets of frequency bins in turn',
  'Divides the spectrum at random into several sets of bins and plays them one after another in a repeating cycle, so each moment contains only a sparse, glittering part of the sound. A quick step gives sparkle; a slow one gives chords that change underneath a held sound.',
  [P('sets', 'Sets', 2, 16, 1, 6), P('step', 'Time per set', 15, 1000, 1, 90, (x) => `${x} ms`), P('seed', 'Seed', 1, 999, 1, 7), SIZE],
  (v) => [`${num(v, 'sets')} sets`, `${num(v, 'step')} ms`],
  (a, v) => run(a, v, (pv) => {
    const rand = rng(num(v, 'seed') * 389);
    const K = pv.N / 2 + 1;
    const set = Int32Array.from({ length: K }, () => Math.floor(rand() * num(v, 'sets')));
    const per = Math.max(1, Math.round(((num(v, 'step') / 1000) * pv.sr) / pv.hop));
    const mag = pv.mag.map((m, t) => {
      const cur = Math.floor(t / per) % num(v, 'sets');
      const edge = Math.min(1, ((t % per) + 1) / Math.max(1, per * 0.25), (per - (t % per)) / Math.max(1, per * 0.25));
      return m.map((x, k) => (set[k] === cur ? x * edge : 0));
    });
    return withFrames(pv, mag, pv.fr);
  }, true),
);

const harmonicFilter = (id: string, name: string, blurb: string, about: string, which: 'all' | 'even'): ModuleDef =>
  mk(
    id, which === 'all' ? 'spectral' : 'pitch', name, blurb, about,
    [P('f0', 'Pitch (fundamental)', 30, 2000, 0.5, 220, hz), P('count', 'Harmonics affected', 1, 100, 1, 40), P('width', 'Width', 2, 40, 1, 12, pct), SIZE],
    (v) => [hz(num(v, 'f0')), which === 'all' ? 'all harmonics' : 'even ones'],
    (a, v) => run(a, v, (pv) => {
      const bh = binHz(pv);
      const f0 = num(v, 'f0');
      const w = num(v, 'width') / 100;
      const mag = pv.mag.map((m, t) =>
        m.map((x, k) => {
          const f = pv.fr[t][k] * bh;
          const h = Math.round(f / f0);
          if (h < 1 || h > num(v, 'count') || Math.abs(f - h * f0) > w * f0) return x;
          if (which === 'even' && h % 2 === 1) return x;
          return 0;
        }),
      );
      return withFrames(pv, mag, pv.fr);
    }),
  );
const removePitch = harmonicFilter('spec-removepitch', 'Remove a pitch', 'take one pitch and its harmonics out', 'Removes a note, and optionally its overtones, from the spectrum: one buzzing hum from a recording, or a chosen pitch from a chord. Set the fundamental by ear and widen the width if the pitch wanders. Works on the true frequency of each partial, so slightly detuned partials are still caught.', 'all');
const alternateHarmonics = harmonicFilter('spec-altharms', 'Alternate harmonics', 'delete every other harmonic', 'Deletes the even-numbered harmonics of a chosen pitch, leaving the odd ones: a hollow, clarinet-like colour, an octave-ish reedy character on voices and strings. Set the pitch to the sound\'s fundamental.', 'even');

const speculate = mk(
  'spec-speculate', 'spectral', 'Speculate', 'progressively permute the frequency channels',
  'Starts as the original and every so often swaps some pairs of frequency channels, so the sound slowly comes apart: familiar at the start, unrecognisable and quietly scrambled later. Swaps per step controls how quickly it degrades.',
  [P('step', 'Step', 20, 1000, 1, 150, (x) => `${x} ms`), P('swaps', 'Swaps per step', 1, 400, 1, 12), P('seed', 'Seed', 1, 999, 1, 7), SIZE],
  (v) => [`${num(v, 'swaps')} swaps`, `${num(v, 'step')} ms`],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const rand = rng(num(v, 'seed') * 541);
    const perm = Int32Array.from({ length: K }, (_, k) => k);
    const per = Math.max(1, Math.round(((num(v, 'step') / 1000) * pv.sr) / pv.hop));
    const mag: Float32Array[] = [];
    const fr: Float32Array[] = [];
    for (let t = 0; t < pv.mag.length; t++) {
      if (t > 0 && t % per === 0) {
        for (let i = 0; i < num(v, 'swaps'); i++) {
          const x = 1 + Math.floor(rand() * (K - 1));
          const y = 1 + Math.floor(rand() * (K - 1));
          const tmp = perm[x]; perm[x] = perm[y]; perm[y] = tmp;
        }
      }
      const m = new Float32Array(K);
      const f = new Float32Array(K);
      for (let k = 0; k < K; k++) {
        m[k] = pv.mag[t][perm[k]];
        f[k] = k + (pv.fr[t][perm[k]] - perm[k]);
      }
      mag.push(m);
      fr.push(f);
    }
    return withFrames(pv, mag, fr);
  }),
);

const specGrids = mk(
  'spec-grids', 'spectral', 'Spectral grids', 'partition the spectrum into bands and treat them differently',
  'Slices the spectrum into equal bands. "Stagger" delays each band a little more than the one below, so a sound is smeared into a rising or falling sweep. "Alternate" keeps only every other band, leaving a comb of bands. "Swap in time" reverses the time order inside alternate bands.',
  [P('bands', 'Bands', 2, 64, 1, 16), SEL('mode', 'Operation', 'stagger', [['stagger', 'stagger in time'], ['alternate', 'keep alternate bands'], ['swap', 'swap in time']]), P('delay', 'Stagger per band', -300, 300, 1, 40, (x) => `${x} ms`), SIZE],
  (v) => [`${num(v, 'bands')} bands`, str(v, 'mode')],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const K = pv.N / 2 + 1;
    const B = num(v, 'bands');
    const bandOf = (k: number) => Math.min(B - 1, Math.floor((k / K) * B));
    const per = Math.round(((num(v, 'delay') / 1000) * pv.sr) / pv.hop);
    const mode = str(v, 'mode');
    const mag = pv.mag.map((m) => new Float32Array(m.length));
    const fr = pv.fr.map((f) => f.slice());
    for (let t = 0; t < T; t++) {
      for (let k = 0; k < K; k++) {
        const b = bandOf(k);
        let src = t;
        let keep = 1;
        if (mode === 'stagger') src = t - b * per;
        else if (mode === 'alternate') keep = b % 2 === 0 ? 1 : 0;
        else if (b % 2 === 1) src = T - 1 - t;
        if (src < 0 || src >= T) continue;
        mag[t][k] = pv.mag[src][k] * keep;
        fr[t][k] = pv.fr[src][k];
      }
    }
    return withFrames(pv, mag, fr);
  }),
);

const specMatrix = mk(
  'spec-matrix', 'spectral', 'Matrix', 'matrix operations on the spectrum',
  'Treats the time × frequency image as a grid and moves its rows and columns. "Dispersion" delays high frequencies relative to low ones (or the reverse), like a sound travelling through a dispersive medium. "Shear" slides every partial up or down by a fixed number of Hz per second. "Mirror" flips the spectrum around a centre frequency.',
  [SEL('mode', 'Operation', 'dispersion', [['dispersion', 'dispersion (frequency-dependent delay)'], ['shear', 'shear (steady glide in Hz)'], ['mirror', 'mirror around a frequency']]), P('amount', 'Dispersion (top vs bottom)', -4, 4, 0.05, 1, sec), P('rate', 'Shear', -3000, 3000, 10, 300, (x) => `${x} Hz/s`), P('centre', 'Mirror centre', 100, 10000, 10, 1500, hz), SIZE],
  (v) => [str(v, 'mode')],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const K = pv.N / 2 + 1;
    const mode = str(v, 'mode');
    const bh = binHz(pv);
    if (mode === 'dispersion') {
      const shiftT = Math.round(((num(v, 'amount') * pv.sr) / pv.hop));
      const pad = Math.max(0, shiftT);
      const total = T + pad + Math.max(0, -shiftT);
      const mag = Array.from({ length: total }, () => new Float32Array(K));
      const fr = Array.from({ length: total }, () => Float32Array.from({ length: K }, (_, k) => k));
      const base = Math.max(0, -shiftT);
      for (let t = 0; t < T; t++) {
        for (let k = 0; k < K; k++) {
          const d = Math.round((k / K) * shiftT);
          const to = t + base + d;
          if (to >= 0 && to < total) { mag[to][k] = pv.mag[t][k]; fr[to][k] = pv.fr[t][k]; }
        }
      }
      return withFrames(pv, mag, fr, pv.len + Math.abs(shiftT) * pv.hop);
    }
    if (mode === 'shear') return remap(pv, (f, _k, t) => f + ((num(v, 'rate') * t * pv.hop) / pv.sr) / bh);
    const c = num(v, 'centre') / bh;
    return remap(pv, (f) => 2 * c - f);
  }),
);

const formantReshape = mk(
  'spec-formant-reshape', 'spectral', 'Formant reshape', 'reshape the spectrum around its formant peaks',
  'Works on the broad hills of the spectrum (the formants), leaving the fine partials alone. Sharpen makes the hills taller and the valleys deeper (more vocal, more resonant); soften flattens them toward noise-like evenness; shift moves them up or down in frequency without moving the pitch; tilt brightens or darkens the whole.',
  [SEL('mode', 'Operation', 'sharpen', [['sharpen', 'sharpen formants'], ['soften', 'soften formants'], ['shift', 'shift formants'], ['tilt', 'tilt brightness']]), P('amount', 'Amount', 0, 100, 1, 60, pct), P('shift', 'Shift (shift mode)', -12, 12, 0.1, 4, st), SIZE],
  (v) => [str(v, 'mode'), pct(num(v, 'amount'))],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const am = num(v, 'amount') / 100;
    const mode = str(v, 'mode');
    const mag = pv.mag.map((m) => {
      const env = envelopeOf(m, 0.12, 3);
      const wide = envelopeOf(m, 0.7, 12);
      const o = new Float32Array(K);
      for (let k = 0; k < K; k++) {
        if (mode === 'sharpen') o[k] = m[k] * Math.pow(Math.max(0.05, env[k] / (wide[k] + 1e-9)), am * 1.6);
        else if (mode === 'soften') o[k] = m[k] * Math.pow(Math.max(0.05, (wide[k] + 1e-9) / (env[k] + 1e-9)), am * 1.2);
        else if (mode === 'tilt') o[k] = m[k] * Math.pow((k + 1) / K, (am - 0.5) * 2);
        else {
          const r = Math.pow(2, num(v, 'shift') / 12);
          const src = k / r;
          const k0 = Math.floor(src);
          const e2 = k0 + 1 < K ? env[k0] * (1 - (src - k0)) + env[k0 + 1] * (src - k0) : env[Math.min(K - 1, k0)];
          o[k] = m[k] * Math.min(8, (e2 + 1e-9) / (env[k] + 1e-9));
        }
      }
      return o;
    });
    return withFrames(pv, mag, pv.fr);
  }, true),
);

const magnify = mk(
  'spec-magnify', 'spectral', 'Magnify', 'expand one analysis window into a long sound',
  'Takes a single instant of the sound (one spectral window) and makes it last, with a gentle shimmer so it does not sound frozen, producing a long sustained texture that has exactly the colour of that moment. Pick the position by ear: a vowel, an impact, a chord change.',
  [P('pos', 'Position', 0, 100, 0.1, 30, pct), P('length', 'Length', 0.5, 60, 0.5, 8, sec), P('shimmer', 'Shimmer', 0, 100, 1, 25, pct), P('seed', 'Seed', 1, 999, 1, 4), SIZE],
  (v) => [pct(num(v, 'pos')), sec(num(v, 'length'))],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const rand = rng(num(v, 'seed') * 17);
    const p = Math.min(pv.mag.length - 1, Math.round((num(v, 'pos') / 100) * (pv.mag.length - 1)));
    const T = Math.ceil((num(v, 'length') * pv.sr) / pv.hop);
    const wob = new Float32Array(K).map(() => rand() * 6.283);
    const mag: Float32Array[] = [];
    const fr: Float32Array[] = [];
    for (let t = 0; t < T; t++) {
      const fade = Math.min(1, t / 6, (T - t) / 10);
      mag.push(pv.mag[p].map((x, k) => x * fade * (1 + (num(v, 'shimmer') / 100) * 0.7 * Math.sin(wob[k] + (t * (0.05 + (k % 7) * 0.013))))));
      fr.push(pv.fr[p].slice());
    }
    return withFrames(pv, mag, fr, T * pv.hop);
  }, true),
);

const specRandomise = mk(
  'spec-randomise', 'spectral', 'Spectrum randomiser', 'random level changes on a share of the bins',
  'A random share of the frequency bins is turned up or down by a random amount, held for a while and then re-rolled. Small amounts roughen and colour the sound; large ones make it sparkle, hollow out and crackle in the spectrum. Change time is how long each random value is held.',
  [P('share', 'Share of bins', 1, 100, 1, 30, pct), P('depth', 'Range', 1, 48, 1, 12, (x) => `±${x} dB`), P('hold', 'Change every', 10, 2000, 5, 120, (x) => `${x} ms`), P('seed', 'Seed', 1, 999, 1, 11), SIZE],
  (v) => [pct(num(v, 'share')), `±${num(v, 'depth')} dB`],
  (a, v) => run(a, v, (pv) => {
    const K = pv.N / 2 + 1;
    const rand = rng(num(v, 'seed') * 211);
    const per = Math.max(1, Math.round(((num(v, 'hold') / 1000) * pv.sr) / pv.hop));
    let gains = new Float32Array(K).fill(1);
    const mag = pv.mag.map((m, t) => {
      if (t % per === 0) gains = Float32Array.from({ length: K }, () => (rand() * 100 < num(v, 'share') ? Math.pow(10, ((rand() * 2 - 1) * num(v, 'depth')) / 20) : 1));
      return m.map((x, k) => x * gains[k]);
    });
    return withFrames(pv, mag, pv.fr);
  }, true),
);

const sonogramImage = mk(
  'spec-image', 'spectral', 'Sonogram image', 'treat the spectrogram as a picture',
  'Edits the time × frequency image directly. Blur smooths it in both directions; Emboss keeps only edges (onsets and partial boundaries); Contrast makes loud things louder and quiet things quieter; Echo repeats the picture later, fading; Pulse chops it into rhythmic slices; Ripple wobbles frequencies in a wave across the picture.',
  [SEL('op', 'Operation', 'blur', [['blur', 'blur'], ['emboss', 'emboss (edges)'], ['contrast', 'contrast'], ['echo', 'graphical echo'], ['pulse', 'pulse'], ['ripple', 'ripple (displacement)'], ['rotate', 'rotate the picture'], ['flipt', 'flip in time (reverse)'], ['flipf', 'flip in frequency (upside down)']]), P('angle', 'Rotate: angle', -180, 180, 1, 30, (x) => `${x}°`), P('amount', 'Amount', 0, 100, 1, 50, pct), P('time', 'Time scale', 20, 2000, 5, 250, (x) => `${x} ms`), P('rate', 'Rate (pulse / ripple)', 0.2, 30, 0.1, 4, (x) => `${x} Hz`), SIZE],
  (v) => [str(v, 'op'), pct(num(v, 'amount'))],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const K = pv.N / 2 + 1;
    const am = num(v, 'amount') / 100;
    const op = str(v, 'op');
    const tf = Math.max(1, Math.round(((num(v, 'time') / 1000) * pv.sr) / pv.hop));
    let mag = clonePv(pv);
    let fr = pv.fr.map((f) => f.slice());
    if (op === 'blur') {
      const rt = Math.max(1, Math.round(tf * am * 0.5));
      const rk = Math.max(1, Math.round(am * 14));
      const tmp = pv.mag.map((m) => m.slice());
      for (let t = 0; t < T; t++) for (let k = 0; k < K; k++) {
        let s = 0; let n = 0;
        for (let j = Math.max(0, t - rt); j <= Math.min(T - 1, t + rt); j++) { s += pv.mag[j][k]; n++; }
        tmp[t][k] = s / n;
      }
      for (let t = 0; t < T; t++) for (let k = 0; k < K; k++) {
        let s = 0; let n = 0;
        for (let j = Math.max(0, k - rk); j <= Math.min(K - 1, k + rk); j++) { s += tmp[t][j]; n++; }
        mag[t][k] = s / n;
      }
    } else if (op === 'emboss') {
      for (let t = 0; t < T; t++) for (let k = 0; k < K; k++) {
        const nb = t > 0 && k + 1 < K ? pv.mag[t - 1][k + 1] : 0;
        mag[t][k] = (1 - am) * pv.mag[t][k] + am * 1.6 * Math.abs(pv.mag[t][k] - nb);
      }
    } else if (op === 'contrast') {
      let pk = 1e-9;
      for (const m of pv.mag) for (let k = 0; k < K; k++) pk = Math.max(pk, m[k]);
      mag = pv.mag.map((m) => m.map((x) => pk * Math.pow(x / pk, 1 + am * 1.5)));
    } else if (op === 'echo') {
      for (let rep = 1; rep <= 5; rep++) {
        const g = Math.pow(0.35 + am * 0.5, rep);
        for (let t = rep * tf; t < T; t++) for (let k = 0; k < K; k++) {
          const x = pv.mag[t - rep * tf][k] * g;
          if (x > mag[t][k]) { mag[t][k] = x; fr[t][k] = pv.fr[t - rep * tf][k]; }
        }
      }
    } else if (op === 'pulse') {
      mag = pv.mag.map((m, t) => {
        const u = 0.5 + 0.5 * Math.cos((2 * Math.PI * num(v, 'rate') * t * pv.hop) / pv.sr);
        const g = 1 - am * (1 - Math.pow(u, 2));
        return m.map((x) => x * g);
      });
    } else if (op === 'flipt') {
      mag = pv.mag.map((_, t) => pv.mag[T - 1 - t].slice());
      fr = pv.fr.map((_, t) => pv.fr[T - 1 - t].slice());
    } else if (op === 'flipf') {
      mag = pv.mag.map((m) => Float32Array.from(m, (_, k) => m[K - 1 - k]));
      fr = pv.mag.map(() => Float32Array.from({ length: K }, (_, k) => k));
    } else if (op === 'rotate') {
      // rotate about the centre of the picture, measured in real time and frequency so it is not skewed
      const ang = (num(v, 'angle') * Math.PI) / 180;
      const cs = Math.cos(ang);
      const sn = Math.sin(ang);
      const secsAll = (T * pv.hop) / pv.sr;
      const span = Math.max(secsAll, 1) / 2; // picture is scaled so 1 s of time ~ the full band
      mag = pv.mag.map(() => new Float32Array(K));
      fr = pv.mag.map(() => Float32Array.from({ length: K }, (_, k) => k));
      for (let t = 0; t < T; t++) for (let k = 0; k < K; k++) {
        const x = ((t - T / 2) / T) * 2 * span; // time axis, centred
        const y = ((k - K / 2) / K) * 2 * span; // frequency axis, same scale
        const sx = cs * x + sn * y;
        const sy = -sn * x + cs * y;
        const st = Math.round((sx / (2 * span)) * T + T / 2);
        const sk = Math.round((sy / (2 * span)) * K + K / 2);
        if (st < 0 || st >= T || sk < 0 || sk >= K) continue;
        mag[t][k] = pv.mag[st][sk];
      }
    } else {
      const moved = remap(pv, (f, k, t) => f + am * 10 * Math.sin((2 * Math.PI * (k / 40 + (num(v, 'rate') * t * pv.hop) / pv.sr))));
      mag = moved.mag as typeof mag;
      fr = moved.fr as typeof fr;
    }
    return withFrames(pv, mag, fr);
  }, true),
);

const atoms = mk(
  'spec-atoms', 'spectral', 'Atoms', 'delete time-frequency atoms by length or loudness',
  'Finds the separate blobs ("atoms") in the spectrogram, regions of connected energy, and deletes those that are long, short, loud or soft. Deleting short atoms removes clicks and grit and leaves sustained partials; deleting long ones leaves only the transient scatter; loud or soft does the same by level. Threshold decides what counts as energy at all.',
  [P('thr', 'Energy threshold', -80, -10, 1, -45, dbFmt), SEL('action', 'Do this to the chosen atoms', 'delete', [['delete', 'delete'], ['filter', 'filter (turn down by the amount)'], ['move', 'move in pitch'], ['scrub', 'scrub (displace in time)']]), SEL('kind', 'Chosen atoms are', 'short', [['short', 'shorter than the limit'], ['long', 'longer than the limit'], ['loud', 'louder than the limit'], ['soft', 'softer than the limit']]), P('time', 'Length limit', 10, 3000, 5, 150, (x) => `${x} ms`), P('level', 'Level limit', -80, 0, 1, -30, dbFmt), P('gainDb', 'Filter: turn down by', 0, 60, 1, 24, (x) => `${x} dB`), P('semi', 'Move: by', -24, 24, 0.5, 7, (x) => `${x > 0 ? '+' : ''}${x} st`), P('scrub', 'Scrub: up to', 0, 2000, 10, 400, (x) => `${x} ms`), SIZE],
  (v) => [`${str(v, 'action')} ${str(v, 'kind')}`],
  (a, v) => run(a, v, (pv) => {
    const T = pv.mag.length;
    const K = pv.N / 2 + 1;
    let pk = 1e-9;
    for (const m of pv.mag) for (let k = 0; k < K; k++) pk = Math.max(pk, m[k]);
    const thr = pk * Math.pow(10, num(v, 'thr') / 20);
    const label = new Int32Array(T * K).fill(-1);
    const sizeT: number[] = [];
    const peak: number[] = [];
    const stack: number[] = [];
    let n = 0;
    for (let s = 0; s < T * K; s++) {
      if (label[s] >= 0 || pv.mag[Math.floor(s / K)][s % K] < thr) continue;
      let tmin = T; let tmax = 0; let pmax = 0;
      stack.push(s);
      label[s] = n;
      while (stack.length) {
        const i = stack.pop()!;
        const t = Math.floor(i / K);
        const k = i % K;
        tmin = Math.min(tmin, t); tmax = Math.max(tmax, t);
        pmax = Math.max(pmax, pv.mag[t][k]);
        for (const j of [t > 0 ? i - K : -1, t + 1 < T ? i + K : -1, k > 0 ? i - 1 : -1, k + 1 < K ? i + 1 : -1]) {
          if (j >= 0 && label[j] < 0 && pv.mag[Math.floor(j / K)][j % K] >= thr) { label[j] = n; stack.push(j); }
        }
      }
      sizeT.push(tmax - tmin + 1);
      peak.push(pmax);
      n++;
    }
    const lim = Math.round(((num(v, 'time') / 1000) * pv.sr) / pv.hop);
    const lvl = pk * Math.pow(10, num(v, 'level') / 20);
    const kind = str(v, 'kind');
    const del = sizeT.map((len, i) => (kind === 'short' ? len < lim : kind === 'long' ? len > lim : kind === 'loud' ? peak[i] > lvl : peak[i] < lvl));
    const chosen = (t: number, k: number) => label[t * K + k] >= 0 && del[label[t * K + k]];
    const action = str(v, 'action');
    if (action === 'delete') return withFrames(pv, pv.mag.map((m, t) => m.map((x, k) => (chosen(t, k) ? 0 : x))), pv.fr);
    if (action === 'filter') {
      const g = Math.pow(10, -num(v, 'gainDb') / 20);
      return withFrames(pv, pv.mag.map((m, t) => m.map((x, k) => (chosen(t, k) ? x * g : x))), pv.fr);
    }
    // move / scrub: chosen atoms are lifted out of the picture and put back somewhere else
    const mag = pv.mag.map((m, t) => m.map((x, k) => (chosen(t, k) ? 0 : x)));
    const fr = pv.fr.map((f) => f.slice());
    const ratio = Math.pow(2, num(v, 'semi') / 12);
    const rand = rng(77);
    const shift = Array.from({ length: n }, () => Math.round((rand() * 2 - 1) * ((num(v, 'scrub') / 1000) * pv.sr) / pv.hop));
    for (let t = 0; t < T; t++) for (let k = 0; k < K; k++) {
      if (!chosen(t, k)) continue;
      const x = pv.mag[t][k];
      let t2 = t;
      let f2 = pv.fr[t][k];
      let k2 = k;
      if (action === 'move') { f2 = f2 * ratio; k2 = Math.round(f2); } else t2 = t + shift[label[t * K + k]];
      if (t2 < 0 || t2 >= T || k2 < 0 || k2 >= K) continue;
      if (x > mag[t2][k2]) { mag[t2][k2] = x; fr[t2][k2] = f2; }
    }
    return withFrames(pv, mag, fr);
  }),
);

const sphinx = crossModule(
  'spec-sphinx', 'Sphinx', 'one sound\'s amplitudes on another\'s frequencies',
  'The loudness pattern of the first sound is played on the frequencies of the second: the second sound\'s pitches and partial movements, shaped by the first sound\'s dynamics. Use a rhythmic first sound and a sustained, pitched second one and the rhythm appears to play the notes.',
  [],
  () => ['amplitudes ← first', 'frequencies ← second'],
  (A, B, idx) => {
    const T = A.mag.length;
    const fr = A.fr.map((_, t) => B.fr[idx(t, T)].slice());
    return { ...A, fr };
  },
);

const verges = mk(
  'spec-verges', 'pitch', 'Verges', 'brief glissandi at chosen moments',
  'Throws short pitch glides into the sound at chosen moments (evenly spaced, or at random times): a slide up or down and back, like a note being nudged. Size and length set how violent they are; formants stay where they are so the voice does not become a cartoon.',
  [P('count', 'Number of glides', 1, 60, 1, 6), SEL('spread', 'Moments', 'even', [['even', 'evenly spaced'], ['random', 'at random']]), P('len', 'Glide length', 30, 3000, 5, 400, (x) => `${x} ms`), P('depth', 'Glide size', 0.5, 24, 0.1, 4, st), SEL('dir', 'Direction', 'alt', [['up', 'up'], ['down', 'down'], ['alt', 'alternate']]), P('seed', 'Seed', 1, 999, 1, 5), SIZE],
  (v) => [`${num(v, 'count')} glides`, st(num(v, 'depth'))],
  (a, v) => run(a, v, (pv) => {
    const rand = rng(num(v, 'seed') * 97);
    const T = pv.mag.length;
    const len = Math.max(2, Math.round(((num(v, 'len') / 1000) * pv.sr) / pv.hop));
    const n = num(v, 'count');
    const starts = Array.from({ length: n }, (_, i) => (str(v, 'spread') === 'even' ? Math.floor(((i + 0.5) / n) * T) : Math.floor(rand() * T)));
    const semis = new Float32Array(T);
    starts.forEach((s, i) => {
      const d = str(v, 'dir');
      const sign = d === 'up' ? 1 : d === 'down' ? -1 : i % 2 ? -1 : 1;
      for (let t = s; t < Math.min(T, s + len); t++) semis[t] += sign * num(v, 'depth') * Math.sin((Math.PI * (t - s)) / len);
    });
    return restoreEnvelope(pv, remap(pv, (f, _k, t) => f * Math.pow(2, semis[t] / 12)));
  }),
);

const SCALES: Record<string, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
  whole: [0, 2, 4, 6, 8, 10],
  fifths: [0, 7],
  octaves: [0],
  quarter: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10, 10.5, 11, 11.5],
};
const pitchQuantise = mk(
  'pv-quantise', 'pitch', 'Pitch quantise', 'snap every partial to a scale',
  'Moves each partial to the nearest note of a scale (or to the nearest octave, fifth or quarter tone), so a noisy or glissando-filled sound is tuned: gliding voices become stepped melodies, noises get a pitch. Amount fades between the original and fully snapped.',
  [SEL('scale', 'Scale', 'pentatonic', [['chromatic', 'chromatic'], ['major', 'major'], ['minor', 'natural minor'], ['pentatonic', 'pentatonic'], ['whole', 'whole tone'], ['fifths', 'fifths'], ['octaves', 'octaves only'], ['quarter', 'quarter tones']]), P('root', 'Root note', 0, 11, 1, 0, (x) => ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'][x]), P('amount', 'Amount', 0, 100, 1, 100, pct), SEL('keep', 'Formants', 'keep', [['keep', 'keep'], ['move', 'move with the pitch']]), SIZE],
  (v) => [str(v, 'scale'), pct(num(v, 'amount'))],
  (a, v) => run(a, v, (pv) => {
    const bh = binHz(pv);
    const notes = SCALES[str(v, 'scale')];
    const root = num(v, 'root');
    const am = num(v, 'amount') / 100;
    const snap = (f: number) => {
      const hzv = f * bh;
      if (hzv < 30) return f;
      const midi = 69 + 12 * Math.log2(hzv / 440);
      const m = midi - root;
      const oct = Math.floor(m / 12);
      const within = m - oct * 12;
      let best = notes[0];
      let bd = 99;
      for (const nn of [...notes, 12 + notes[0]]) {
        const d = Math.abs(nn - within);
        if (d < bd) { bd = d; best = nn; }
      }
      const snapped = oct * 12 + best + root;
      const midi2 = midi + (snapped - midi) * am;
      return (440 * Math.pow(2, (midi2 - 69) / 12)) / bh;
    };
    const moved = remap(pv, (f) => snap(f));
    return str(v, 'keep') === 'keep' ? restoreEnvelope(pv, moved) : moved;
  }),
);

export const SPECTRAL2_MODULES: ModuleDef[] = [
  specDynamics, specFilter, cavitation, specAverage, selfSimilar, fractalSpectrum, innerGlissandi, blurTrace, glisten,
  removePitch, alternateHarmonics, speculate, specGrids, specMatrix, formantReshape, magnify, specRandomise, sonogramImage, atoms,
  sphinx, verges, pitchQuantise,
];

