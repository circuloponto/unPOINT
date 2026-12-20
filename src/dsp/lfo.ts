import { evalCurve, parseCurve } from './dynamics';
import type { Audio, Env, ModSpec, ModuleDef, ModuleInstance, NumParam } from './types';
import { clamp } from './util';

export const MOD_SHAPES: { id: ModSpec['shape']; label: string }[] = [
  { id: 'sine', label: 'sine' },
  { id: 'tri', label: 'triangle' },
  { id: 'square', label: 'square' },
  { id: 'saw', label: 'saw' },
  { id: 'ramp', label: 'ramp (once across the sound)' },
  { id: 'sh', label: 'sample and hold (random steps)' },
  { id: 'fluct', label: 'fluctuating (smooth random)' },
  { id: 'quant', label: 'quantised random (few levels)' },
  { id: 'drawn', label: 'drawn cycle' },
];

export const defaultMod = (): ModSpec => ({ shape: 'sine', sync: 'hz', rate: 0.5, cycles: 4, depth: 0.4, phase: 0, seed: 1, levels: 5, curve: JSON.stringify([[0, 0.5], [0.25, 1], [0.5, 0.5], [0.75, 0], [1, 0.5]]) });

/** integer hash -> [0,1): the same seed and index always give the same "stored" random value */
function hash(i: number, seed: number): number {
  let h = (i * 374761393 + seed * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** modulation value -1..1 at time t (seconds) of a sound lasting T seconds */
export function modValue(m: ModSpec, t: number, T: number): number {
  const ph = (m.sync === 'across' ? (m.cycles * t) / Math.max(1e-6, T) : m.rate * t) + m.phase;
  const f = ph - Math.floor(ph);
  const i = Math.floor(ph);
  switch (m.shape) {
    case 'sine': return Math.sin(2 * Math.PI * ph);
    case 'tri': return f < 0.5 ? 4 * f - 1 : 3 - 4 * f;
    case 'square': return f < 0.5 ? 1 : -1;
    case 'saw': return 2 * f - 1;
    case 'ramp': return (t / Math.max(1e-6, T)) * 2 - 1;
    case 'sh': return hash(i, m.seed) * 2 - 1;
    case 'fluct': {
      const a = hash(i, m.seed);
      const b = hash(i + 1, m.seed);
      const s = 0.5 - 0.5 * Math.cos(Math.PI * f);
      return (a + (b - a) * s) * 2 - 1;
    }
    case 'quant': {
      const L = Math.max(2, m.levels);
      return (Math.round(hash(i, m.seed) * (L - 1)) / (L - 1)) * 2 - 1;
    }
    default: return evalCurve(parseCurve(m.curve), f) * 2 - 1;
  }
}

/** value of a modulated number parameter at time t */
export function modulated(p: NumParam, base: number, m: ModSpec, t: number, T: number): number {
  return clamp(base + m.depth * 0.5 * (p.max - p.min) * modValue(m, t, T), p.min, p.max);
}

const CTRL = 200;

/**
 * Runs a module whose parameters are modulated. A module processes a whole sound with fixed settings, so
 * it is rendered at a few values spread over each modulated parameter's travel, and the renders are
 * cross-faded along time following the modulation. One modulated parameter costs `steps` renders; two cost
 * steps x steps (limited to 4 x 4); more than two are not supported.
 */
export async function processModulated(def: ModuleDef, inst: ModuleInstance, audio: Audio, env: Env): Promise<Audio> {
  const mods = Object.entries(inst.mods ?? {})
    .map(([id, spec]) => ({ id, spec, p: def.params.find((q) => q.id === id) }))
    .filter((m): m is { id: string; spec: ModSpec; p: NumParam } => !!m.p && m.p.kind === 'num')
    .slice(0, 2);
  if (!mods.length) return def.process(audio, inst.params, env);

  const T = audio.ch[0].length / audio.sr;
  const n = Math.max(2, Math.ceil(T * CTRL) + 1);
  const K = mods.length === 1 ? clamp(inst.modSteps ?? 5, 2, 9) : Math.min(clamp(inst.modSteps ?? 4, 2, 9), 4);

  // per-parameter value tracks and their travel
  const tracks = mods.map((m) => {
    const base = inst.params[m.id] as number;
    const v = new Float32Array(n);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i++) {
      v[i] = modulated(m.p, base, m.spec, i / CTRL, T);
      lo = Math.min(lo, v[i]);
      hi = Math.max(hi, v[i]);
    }
    return { v, lo, hi };
  });

  // render every combination of levels
  const combos: number[][] = mods.length === 1 ? Array.from({ length: K }, (_, a) => [a]) : Array.from({ length: K * K }, (_, c) => [Math.floor(c / K), c % K]);
  const renders: Audio[] = [];
  for (const combo of combos) {
    const params = { ...inst.params };
    mods.forEach((m, k) => {
      const tr = tracks[k];
      const q = tr.hi > tr.lo ? combo[k] / (K - 1) : 0;
      let val = tr.lo + (tr.hi - tr.lo) * q;
      if (m.p.step >= 1) val = Math.round(val);
      params[m.id] = val;
    });
    renders.push(await def.process(audio, params, env));
  }

  const outLen = renders[0].ch[0].length;
  const nCh = Math.min(...renders.map((r) => r.ch.length));
  const out = Array.from({ length: nCh }, () => new Float32Array(outLen));
  const sr = renders[0].sr;
  const lens = renders.map((r) => r.ch[0].length);
  for (let i = 0; i < outLen; i++) {
    const c = Math.min(n - 2, (i / sr) * CTRL);
    const c0 = Math.floor(c);
    const fr = c - c0;
    // level position of each modulated parameter
    const pos = tracks.map((tr) => {
      if (tr.hi <= tr.lo) return 0;
      const v = tr.v[c0] * (1 - fr) + tr.v[c0 + 1] * fr;
      return ((v - tr.lo) / (tr.hi - tr.lo)) * (K - 1);
    });
    const accum = (idxA: number, wA: number, idxB: number, wB: number) => {
      const w = wA * wB;
      if (w < 1e-5) return;
      const r = renders[mods.length === 1 ? idxA : idxA * K + idxB];
      const rp = (i / outLen) * lens[mods.length === 1 ? idxA : idxA * K + idxB];
      const j = Math.floor(rp);
      const f = rp - j;
      for (let ch = 0; ch < nCh; ch++) {
        const d = r.ch[ch];
        out[ch][i] += (d[Math.min(d.length - 1, j)] * (1 - f) + d[Math.min(d.length - 1, j + 1)] * f) * w;
      }
    };
    const a0 = Math.min(K - 1, Math.floor(pos[0]));
    const a1 = Math.min(K - 1, a0 + 1);
    const wa1 = pos[0] - a0;
    if (mods.length === 1) {
      accum(a0, 1 - wa1, 0, 1);
      if (a1 !== a0) accum(a1, wa1, 0, 1);
    } else {
      const b0 = Math.min(K - 1, Math.floor(pos[1]));
      const b1 = Math.min(K - 1, b0 + 1);
      const wb1 = pos[1] - b0;
      accum(a0, 1 - wa1, b0, 1 - wb1);
      if (b1 !== b0) accum(a0, 1 - wa1, b1, wb1);
      if (a1 !== a0) {
        accum(a1, wa1, b0, 1 - wb1);
        if (b1 !== b0) accum(a1, wa1, b1, wb1);
      }
    }
  }
  return { ch: out, sr };
}
