import { reverbChannels } from './space';
import type { Audio } from './types';
import { clamp, cubic } from './util';

/** One point on the gesture path. t is a fraction (0..1) of the object's length. */
export interface Marker {
  id: string;
  t: number;
  /** -1 left .. +1 right */
  pan: number;
  /** 0 near .. 1 far */
  depth: number;
  /** 0 closed (dark) .. 1 open */
  filter: number;
  /** extra reverb send, 0..1 */
  reverb: number;
}

export interface BuildProject {
  name: string;
  attackId: string;
  contId: string;
  endId: string;
  /** crossfade between the parts, ms */
  overlap: number;
  /** continuation length in seconds; 0 = as recorded */
  contSeconds: number;
  /** how far "far" is, in metres */
  farMetres: number;
  doppler: boolean;
  reverbSeconds: number;
  /** circle the listener: radius 0..1, rate in Hz */
  orbit: { on: boolean; rate: number; radius: number };
  /** rotating loudspeaker: pan sweep + Doppler vibrato, rate in Hz */
  rotary: { on: boolean; rate: number };
  binaural: boolean;
  /** 0 mono .. 1 as made .. 2 wide */
  width: number;
  swap: boolean;
  markers: Marker[];
  selected: string | null;
  /** vocabulary terms that steer the suggestions */
  mood: string[];
}

export function defaultBuild(): BuildProject {
  return {
    name: 'object_01',
    attackId: '',
    contId: '',
    endId: '',
    overlap: 40,
    contSeconds: 0,
    farMetres: 40,
    doppler: true,
    reverbSeconds: 2.5,
    orbit: { on: false, rate: 0.25, radius: 0.8 },
    rotary: { on: false, rate: 1.5 },
    binaural: false,
    width: 1,
    swap: false,
    markers: [
      { id: 'm0', t: 0, pan: 0, depth: 0, filter: 1, reverb: 0 },
      { id: 'm1', t: 1, pan: 0, depth: 0, filter: 1, reverb: 0 },
    ],
    selected: null,
    mood: [],
  };
}

export const mono = (a: Audio): Float32Array => {
  if (a.ch.length === 1) return a.ch[0];
  const n = a.ch[0].length;
  const o = new Float32Array(n);
  for (const c of a.ch) for (let i = 0; i < n; i++) o[i] += c[i] / a.ch.length;
  return o;
};

export function resample(d: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return d;
  const n = Math.max(1, Math.round((d.length * to) / from));
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = cubic(d, (i * from) / to);
  return o;
}

/** Repeats a sound to the wanted length, each repeat crossfaded into the last. */
function loopTo(d: Float32Array, n: number, xf: number): Float32Array {
  const x = Math.max(1, Math.min(xf, Math.floor(d.length / 3)));
  const o = new Float32Array(n);
  let pos = 0;
  let first = true;
  while (pos < n) {
    for (let i = 0; i < d.length && pos + i < n; i++) {
      let g = 1;
      if (!first && i < x) g = Math.sin((i / x) * Math.PI * 0.5);
      else if (i >= d.length - x) g = Math.cos(((i - (d.length - x)) / x) * Math.PI * 0.5);
      o[pos + i] += d[i] * g;
    }
    first = false;
    pos += d.length - x;
  }
  return o;
}

/** Joins attack + continuation + ending (mono) with equal-power crossfades. */
export function assemble(parts: { attack?: Audio; cont?: Audio; end?: Audio }, p: BuildProject, sr: number): Audio {
  const pieces: Float32Array[] = [];
  const xf = Math.round((p.overlap / 1000) * sr);
  for (const [key, a] of [['attack', parts.attack], ['cont', parts.cont], ['end', parts.end]] as const) {
    if (!a) continue;
    let d = resample(mono(a), a.sr, sr);
    if (key === 'cont' && p.contSeconds > 0) {
      const n = Math.round(p.contSeconds * sr);
      d = d.length >= n ? d.slice(0, n) : loopTo(d, n, xf);
    }
    pieces.push(d);
  }
  if (!pieces.length) return { ch: [new Float32Array(sr / 10)], sr };
  let out = pieces[0].slice();
  for (let k = 1; k < pieces.length; k++) {
    const b = pieces[k];
    const x = Math.min(xf, out.length, b.length);
    const res = new Float32Array(out.length + b.length - x);
    res.set(out);
    // fade out the tail of what we have, fade in the next piece over it
    for (let i = 0; i < x; i++) {
      const w = i / Math.max(1, x);
      res[out.length - x + i] = out[out.length - x + i] * Math.cos(w * Math.PI * 0.5);
    }
    for (let i = 0; i < b.length; i++) {
      const w = i < x ? Math.sin((i / Math.max(1, x)) * Math.PI * 0.5) : 1;
      res[out.length - x + i] += b[i] * w;
    }
    out = res;
  }
  return { ch: [out], sr };
}

/** Marker values at sample i, interpolated linearly (held before the first and after the last). */
function sampler(markers: Marker[], n: number) {
  const ms = [...markers].sort((a, b) => a.t - b.t);
  const at = (i: number, key: 'pan' | 'depth' | 'filter' | 'reverb') => {
    const t = n > 1 ? i / (n - 1) : 0;
    if (!ms.length) return key === 'filter' ? 1 : 0;
    if (t <= ms[0].t) return ms[0][key];
    const last = ms[ms.length - 1];
    if (t >= last.t) return last[key];
    let k = 0;
    while (ms[k + 1].t < t) k++;
    const a = ms[k];
    const b = ms[k + 1];
    const f = (t - a.t) / Math.max(1e-9, b.t - a.t);
    return a[key] + (b[key] - a[key]) * f;
  };
  return at;
}

/**
 * Moves a mono sound along the path. Depth acts as distance: level falls, highs are absorbed
 * by the air, more of the sound goes to the reverb than to the direct path, and (if on)
 * the changing distance bends the pitch like a passing source (Doppler).
 */
export function applyPath(src: Audio, p: BuildProject): Audio {
  const sr = src.sr;
  const x = mono(src);
  const n = x.length;
  const at = sampler(p.markers, n);
  const far = Math.max(2, p.farMetres);
  const rotMax = p.rotary.on ? Math.ceil(0.0008 * sr) + 2 : 0;
  const maxDelay = (p.doppler ? Math.ceil((far / 343) * sr) + 8 : 0) + rotMax * 2;
  const len = n + maxDelay;
  const dry = new Float32Array(len);
  const panA = new Float32Array(len);
  const send = new Float32Array(len);

  let l1 = 0;
  let l2 = 0;
  for (let i = 0; i < len; i++) {
    const j = Math.min(n - 1, i);
    const t = i / sr;
    let depth = clamp(at(j, 'depth'), 0, 1);
    let pan = clamp(at(j, 'pan'), -1, 1);
    if (p.orbit.on) {
      const th = 2 * Math.PI * p.orbit.rate * t;
      pan = clamp(pan + p.orbit.radius * Math.sin(th), -1, 1);
      depth = clamp(depth + p.orbit.radius * 0.5 * (1 - Math.cos(th)) * 0.5, 0, 1); // behind you is farther
    }
    let rotDelay = 0;
    if (p.rotary.on) {
      const th = 2 * Math.PI * p.rotary.rate * t;
      pan = clamp(pan * 0.3 + Math.sin(th) * 0.9, -1, 1);
      rotDelay = rotMax * (1 + Math.cos(th)); // the horn swings toward and away from the listener
    }
    const metres = 1 + depth * (far - 1);
    const delay = (p.doppler ? (metres / 343) * sr : 0) + rotDelay;
    const s = delay > 0 ? cubic(x, i - delay) : i < n ? x[i] : 0;
    // air absorption + the marker's own filter, two one-pole stages
    const fm = 80 * Math.pow(225, clamp(at(j, 'filter'), 0, 1)); // 80 Hz .. 18 kHz
    const fa = 18000 * Math.pow(0.06, depth);
    const fc = Math.min(fm, fa, sr * 0.45);
    const a = 1 - Math.exp((-2 * Math.PI * fc) / sr);
    l1 += a * (s - l1);
    l2 += a * (l1 - l2);
    const wet = clamp(at(j, 'reverb') * 0.7 + depth * 0.5, 0, 1);
    dry[i] = (l2 / metres) * (1 - wet * 0.6);
    panA[i] = pan;
    send[i] = l1 * wet * (0.35 + 0.65 * depth); // the reverb stays loud when the direct sound fades
  }

  // direct sound to two ears
  const L = new Float32Array(len);
  const R = new Float32Array(len);
  if (p.binaural) {
    // interaural time difference (up to 0.66 ms) and a head shadow on the far ear
    const itd = 0.00066 * sr;
    let sl = 0;
    let sr2 = 0;
    for (let i = 0; i < len; i++) {
      const pan = panA[i];
      const dl = Math.max(0, pan) * itd; // sound on the right reaches the left ear later
      const dr = Math.max(0, -pan) * itd;
      const fl = pan > 0 ? 18000 * Math.pow(0.08, pan) : 18000;
      const fr = pan < 0 ? 18000 * Math.pow(0.08, -pan) : 18000;
      sl += (1 - Math.exp((-2 * Math.PI * Math.min(fl, sr * 0.45)) / sr)) * (cubic(dry, i - dl) - sl);
      sr2 += (1 - Math.exp((-2 * Math.PI * Math.min(fr, sr * 0.45)) / sr)) * (cubic(dry, i - dr) - sr2);
      L[i] = sl * (1 - 0.35 * Math.max(0, pan));
      R[i] = sr2 * (1 - 0.35 * Math.max(0, -pan));
    }
  } else {
    for (let i = 0; i < len; i++) {
      const ang = (panA[i] + 1) * Math.PI * 0.25;
      L[i] = dry[i] * Math.cos(ang);
      R[i] = dry[i] * Math.sin(ang);
    }
  }

  let oL = L;
  let oR = R;
  let sendPeak = 0;
  for (let i = 0; i < len; i++) sendPeak = Math.max(sendPeak, Math.abs(send[i]));
  if (sendPeak >= 1e-6) {
    const wetA = reverbChannels({ ch: [send], sr }, true, (side) => ({ size: 1, rt60: p.reverbSeconds, damp: 0.4, side, preMs: 15, tailSec: Math.min(8, p.reverbSeconds) }), 1, 0);
    const outLen = Math.max(len, wetA.ch[0].length);
    oL = new Float32Array(outLen);
    oR = new Float32Array(outLen);
    oL.set(L);
    oR.set(R);
    // the reverb is normalised to the send's level; bring it down to sit behind the direct sound
    for (let i = 0; i < wetA.ch[0].length; i++) {
      oL[i] += wetA.ch[0][i] * 0.5;
      oR[i] += (wetA.ch[1] ?? wetA.ch[0])[i] * 0.5;
    }
  }
  // width: scale the side (L − R) part
  if (p.width !== 1) {
    for (let i = 0; i < oL.length; i++) {
      const m = (oL[i] + oR[i]) * 0.5;
      const sd = (oL[i] - oR[i]) * 0.5 * p.width;
      oL[i] = m + sd;
      oR[i] = m - sd;
    }
  }
  return p.swap ? { ch: [oR, oL], sr } : { ch: [oL, oR], sr };
}

/** Scales to a safe peak so a very quiet distant object is still usable and a loud one doesn't clip. */
export function normalise(a: Audio, peak = 0.9): Audio {
  let m = 0;
  for (const c of a.ch) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  if (m < 1e-9) return a;
  const g = peak / m;
  return { ...a, ch: a.ch.map((c) => c.map((v) => v * g)) };
}
