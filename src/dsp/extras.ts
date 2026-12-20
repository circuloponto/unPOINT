import { convolve, reverbChannels } from './space';
import type { Audio, Channels, ModuleDef, NumParam, SelParam, Values } from './types';
import { clamp, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;
const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({
  kind: 'sel', id, label, def, options: options.map(([value, text]) => ({ value, label: text })),
});
const pct = (v: number) => `${Math.round(v)}%`;
const sec = (v: number) => `${v} s`;
const hz = (v: number) => `${Math.round(v)} Hz`;
const rmsOf = (d: Float32Array) => {
  let s = 0;
  for (let i = 0; i < d.length; i++) s += d[i] * d[i];
  return Math.sqrt(s / Math.max(1, d.length));
};

// ---------------------------------------------------------------- vertical illusion filters

const verticalFilter: ModuleDef = {
  id: 'vertical-filter',
  tab: 'filter',
  name: 'Vertical illusion filter',
  blurb: 'a filter that rises (or falls) for ever',
  about: 'Band-pass filters spaced an octave apart all glide upward together; each fades in at the bottom and out at the top, so as one disappears another arrives. The ear hears a filter sweep that climbs without ever getting anywhere, like a Shepard tone applied to the sound. Speed is how many octaves per second it travels.',
  params: [P('speed', 'Speed', -2, 2, 0.01, 0.25, (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} oct/s`), P('bands', 'Bands', 4, 12, 1, 8), P('focus', 'Narrowness', 1, 30, 0.5, 8, (v) => v.toFixed(1)), P('low', 'Lowest frequency', 30, 400, 1, 60, hz), P('mix', 'Mix', 0, 100, 1, 100, pct)],
  summary: (v) => [`${num(v, 'speed') > 0 ? 'rising' : 'falling'} ${Math.abs(num(v, 'speed')).toFixed(2)} oct/s`, `${num(v, 'bands')} bands`],
  process(a, v) {
    const B = num(v, 'bands');
    const R = 1 / (2 * num(v, 'focus'));
    const low = num(v, 'low');
    const ch: Channels = a.ch.map((d) => {
      const n = d.length;
      const sum = new Float32Array(n);
      for (let b = 0; b < B; b++) {
        let s1 = 0;
        let s2 = 0;
        for (let i = 0; i < n; i++) {
          // position of this band on the B-octave circle, 0..B octaves above `low`
          const pos = (((b + (num(v, 'speed') * i) / a.sr) % B) + B) % B;
          const f = Math.min(a.sr * 0.45, low * Math.pow(2, pos));
          const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * pos) / B); // fades at both ends of the loop
          const g = Math.tan((Math.PI * f) / a.sr);
          const den = 1 / (1 + 2 * R * g + g * g);
          const hp = (d[i] - (2 * R + g) * s1 - s2) * den;
          const bp = g * hp + s1;
          s1 = g * hp + bp;
          const lp = g * bp + s2;
          s2 = g * bp + lp;
          sum[i] += bp * 2 * R * win;
        }
      }
      const r = rmsOf(sum);
      const k = r > 1e-9 ? rmsOf(d) / r : 1;
      const m = num(v, 'mix') / 100;
      return d.map((x, i) => x * (1 - m) + sum[i] * k * m);
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- reverb chords

const NOTE_SETS: Record<string, number[]> = {
  major: [0, 4, 7, 12], minor: [0, 3, 7, 12], sus: [0, 5, 7, 12], fifths: [0, 7, 14, 21], maj7: [0, 4, 7, 11], min9: [0, 3, 7, 10, 14], cluster: [0, 1, 2, 3], whole: [0, 2, 4, 6, 8],
};

const reverbChord: ModuleDef = {
  id: 'reverb-chord',
  tab: 'space',
  name: 'Reverb chord',
  blurb: 'the space itself is tuned to a chord',
  about: 'The sound is sent into a set of long, tuned resonating delays (one per chord note, in several octaves), so every sound excites the chord and leaves it ringing behind. Decay is how long the chord rings; Damping darkens it over time. A rough, noisy sound is the best exciter; a tonal one pulls the chord toward itself.',
  params: [P('root', 'Root', 30, 800, 0.5, 110, hz), SEL('chord', 'Chord', 'min9', [['major', 'major'], ['minor', 'minor'], ['sus', 'suspended'], ['fifths', 'stacked fifths'], ['maj7', 'major 7'], ['min9', 'minor 9'], ['cluster', 'cluster'], ['whole', 'whole tone']]), P('octaves', 'Octaves', 1, 4, 1, 2), P('decay', 'Decay', 0.2, 20, 0.1, 5, sec), P('damp', 'Damping', 0, 95, 1, 35, pct), P('mix', 'Mix', 0, 100, 1, 45, pct)],
  summary: (v) => [str(v, 'chord'), `${hz(num(v, 'root'))} · ${sec(num(v, 'decay'))}`],
  process(a, v) {
    const notes: number[] = [];
    for (let o = 0; o < num(v, 'octaves'); o++) for (const n of NOTE_SETS[str(v, 'chord')]) notes.push(num(v, 'root') * Math.pow(2, (n + 12 * o) / 12));
    const tail = Math.min(20, num(v, 'decay'));
    const mix = num(v, 'mix') / 100;
    const outLen = a.ch[0].length + Math.round(tail * a.sr);
    const ch: Channels = a.ch.map((d) => {
      const wet = new Float32Array(outLen);
      for (const f of notes) {
        if (f > a.sr * 0.4) continue;
        const D = a.sr / f;
        const size = Math.ceil(D) + 4;
        const buf = new Float32Array(size);
        const fb = Math.pow(10, (-3 * D) / (num(v, 'decay') * a.sr));
        const k = 1 - (num(v, 'damp') / 100) * 0.9;
        let lp = 0;
        let w = 0;
        for (let i = 0; i < outLen; i++) {
          const rp = (w - D + size * 2) % size;
          const i0 = Math.floor(rp);
          const fr = rp - i0;
          const y = buf[i0 % size] * (1 - fr) + buf[(i0 + 1) % size] * fr;
          lp += k * (y - lp);
          buf[w] = (i < d.length ? d[i] * 0.3 : 0) + fb * lp;
          wet[i] += y;
          w = (w + 1) % size;
        }
      }
      const r = rmsOf(wet.subarray(0, d.length));
      const g = r > 1e-9 ? (rmsOf(d) / r) * 0.8 : 1;
      const o = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) o[i] = (i < d.length ? d[i] * (1 - mix) : 0) + wet[i] * g * mix;
      return o;
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- morphing space

const morphSpace: ModuleDef = {
  id: 'morphing-space',
  tab: 'space',
  name: 'Morphing space',
  blurb: 'the room changes size while the sound plays',
  about: 'Two reverbs, one in a small, short room and one in a huge, long hall, cross-faded over the length of the sound, so the sound seems to travel from one space into the other. Change From and To to set the two rooms; Direction decides which way it moves.',
  params: [P('sizeA', 'Room A size', 0.3, 3, 0.05, 0.4, (x) => `×${x.toFixed(2)}`), P('rtA', 'Room A decay', 0.2, 10, 0.1, 0.6, sec), P('sizeB', 'Room B size', 0.5, 4, 0.05, 2.8, (x) => `×${x.toFixed(2)}`), P('rtB', 'Room B decay', 0.5, 20, 0.1, 8, sec), P('damp', 'Darkening', 0, 95, 1, 40, pct), SEL('dir', 'Direction', 'ab', [['ab', 'A → B'], ['ba', 'B → A']]), P('mix', 'Mix', 0, 100, 1, 45, pct)],
  summary: (v) => [`${sec(num(v, 'rtA'))} ↔ ${sec(num(v, 'rtB'))}`, str(v, 'dir') === 'ab' ? 'A → B' : 'B → A'],
  process(a, v) {
    const mk = (size: number, rt: number): Audio =>
      reverbChannels(a, true, (side) => ({ size, rt60: rt, damp: num(v, 'damp') / 100, side, preMs: 10, tailSec: Math.min(20, Math.max(num(v, 'rtA'), num(v, 'rtB'))) }), 1, 0);
    const A = mk(num(v, 'sizeA'), num(v, 'rtA'));
    const B = mk(num(v, 'sizeB'), num(v, 'rtB'));
    const n = Math.max(A.ch[0].length, B.ch[0].length);
    const src = a.ch.length === 1 ? [a.ch[0], a.ch[0]] : a.ch;
    const mix = num(v, 'mix') / 100;
    const len0 = a.ch[0].length;
    const ch = [0, 1].map((c) => {
      const o = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let x = clamp(i / Math.max(1, len0), 0, 1);
        if (str(v, 'dir') === 'ba') x = 1 - x;
        const wa = A.ch[c][i] ?? 0;
        const wb = B.ch[c][i] ?? 0;
        o[i] = (i < len0 ? src[c][i] * (1 - mix) : 0) + (wa * (1 - x) + wb * x) * mix;
      }
      return o;
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- synthetic impulse responses from particles

const particleIR: ModuleDef = {
  id: 'particle-ir',
  tab: 'space',
  name: 'Particle space',
  blurb: 'a made-up room built from particles',
  about: 'Builds an impulse response out of a decaying cloud of tiny particles (sparse ticks, dense dust or smooth noise) and convolves your sound with it. Density decides whether the room sounds grainy or smooth; Brightness and Decay set its colour and length; Pre-gap adds a silence before the cloud starts. Every seed is a different imaginary room.',
  params: [P('length', 'Length', 0.2, 12, 0.1, 3, sec), P('density', 'Particle density', 20, 20000, 10, 1500, (x) => `${x}/s`), P('bright', 'Brightness', 0, 100, 1, 60, pct), P('decay', 'Decay shape', 0.5, 6, 0.1, 3, (x) => x.toFixed(1)), P('gap', 'Pre-gap', 0, 400, 1, 10, (x) => `${x} ms`), P('seed', 'Seed', 1, 999, 1, 5), P('mix', 'Mix', 0, 100, 1, 50, pct)],
  summary: (v) => [sec(num(v, 'length')), `${num(v, 'density')}/s`],
  process(a, v) {
    const L = Math.round(num(v, 'length') * a.sr);
    const gap = Math.round((num(v, 'gap') / 1000) * a.sr);
    const mix = num(v, 'mix') / 100;
    const ch = a.ch.map((d, c) => {
      const rand = rng(num(v, 'seed') * 313 + c * 59);
      const ir = new Float32Array(L + gap);
      const p = num(v, 'density') / a.sr;
      const a1 = 0.15 + 0.85 * (num(v, 'bright') / 100); // one-pole colour per particle
      for (let i = 0; i < L; i++) {
        if (rand() < p) {
          const env = Math.exp((-num(v, 'decay') * 2.3 * i) / L);
          const amp = (rand() * 2 - 1) * env;
          let y = 0;
          const plen = 6 + Math.floor(rand() * 30);
          for (let k = 0; k < plen && gap + i + k < ir.length; k++) {
            y += a1 * ((k === 0 ? amp : 0) - y);
            ir[gap + i + k] += y * (1 - k / plen);
          }
        }
      }
      let e = 0;
      for (let i = 0; i < ir.length; i++) e += ir[i] * ir[i];
      const g = e > 0 ? 1 / Math.sqrt(e) : 1;
      for (let i = 0; i < ir.length; i++) ir[i] *= g;
      const wet = convolve(d, ir);
      const r = rmsOf(wet.subarray(0, d.length));
      const norm = r > 1e-9 ? Math.min(8, rmsOf(d) / r) : 1;
      const o = new Float32Array(wet.length);
      for (let i = 0; i < o.length; i++) o[i] = (i < d.length ? d[i] * (1 - mix) : 0) + wet[i] * norm * mix;
      return o;
    });
    return { ch, sr: a.sr };
  },
};

export const EXTRA_MODULES: ModuleDef[] = [verticalFilter, reverbChord, morphSpace, particleIR];
