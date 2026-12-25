/**
 * Recipes: effects composed to an idea, each one a whole gesture over time rather than a single process.
 * They are ordinary modules (tab 'recipes'), so they work in the Transform chain, in every FX channel and in Random chain.
 * New recipes are added to RECIPE_MODULES below.
 */
import type { Channels, ModuleDef, Values } from './types';
import { cubic, onePoleLP } from './util';

const num = (v: Values, k: string) => v[k] as number;
const ms = (v: number) => `${Math.round(v)} ms`;
const pct = (v: number) => `${Math.round(v)}%`;

/** a small Schroeder diffuser: four damped combs and two all-passes. Returns the wet signal, `tail` seconds longer. */
function diffuse(x: Float32Array, sr: number, fb: number, damp: number, spread: number, tail: number): Float32Array {
  const out = new Float32Array(x.length + Math.round(tail * sr));
  const combs = [29.7, 37.1, 41.1, 43.7].map((m) => Math.round(((m + spread) * sr) / 1000));
  for (const L of combs) {
    const buf = new Float32Array(L);
    let p = 0, lp = 0;
    for (let n = 0; n < out.length; n++) {
      const y = buf[p];
      lp = y * (1 - damp) + lp * damp;
      buf[p] = (n < x.length ? x[n] : 0) + lp * fb;
      out[n] += y * 0.25;
      if (++p >= L) p = 0;
    }
  }
  for (const m of [5.0, 1.7]) {
    const L = Math.round(((m + spread * 0.3) * sr) / 1000), buf = new Float32Array(L);
    let p = 0;
    for (let n = 0; n < out.length; n++) {
      const b = buf[p], v = out[n];
      const y = -0.7 * v + b;
      buf[p] = v + 0.7 * y;
      out[n] = y;
      if (++p >= L) p = 0;
    }
  }
  return out;
}

// ---------------------------------------------------------------- Depth reveal

const depthReveal: ModuleDef = {
  id: 'recipe-depth-reveal',
  tab: 'recipes',
  name: 'Depth reveal',
  blurb: 'an echo in depth that slowly reveals the object',
  about:
    'First only the attack, a few milliseconds, close. Then, after a short silence, the sound again from further away: a little longer, a little lower, darker and more in the room. Each repeat goes deeper and lets more of the object be heard, up to the last one, the furthest and longest.',
  params: [
    { kind: 'num', id: 'steps', label: 'Repeats (including the first attack)', min: 2, max: 8, step: 1, def: 6, fmt: (v) => `${v}` },
    { kind: 'num', id: 'attack', label: 'First piece (the attack)', min: 3, max: 300, step: 1, def: 25, fmt: ms },
    { kind: 'num', id: 'grow', label: 'Each piece longer by', min: 1.1, max: 4, step: 0.05, def: 1.9, fmt: (v) => `×${v.toFixed(2)}` },
    { kind: 'num', id: 'gap', label: 'Silence between repeats', min: 0, max: 2000, step: 5, def: 220, fmt: ms },
    { kind: 'num', id: 'gapGrow', label: 'Silence grows with depth', min: 0, max: 100, step: 1, def: 25, fmt: pct },
    { kind: 'num', id: 'pitch', label: 'Lower by, each repeat', min: 0, max: 12, step: 0.1, def: 1.5, fmt: (v) => `${v.toFixed(1)} st` },
    { kind: 'num', id: 'depth', label: 'How far the last one is', min: 0, max: 100, step: 1, def: 75, fmt: pct },
    { kind: 'num', id: 'total', label: 'Whole thing lasts (0 = as set above)', min: 0, max: 120, step: 0.1, def: 0, fmt: (v) => (v > 0 ? `${v.toFixed(1)} s` : 'free') },
  ],
  summary: (v) => [`${num(v, 'steps')} repeats from ${ms(num(v, 'attack'))}`, `gap ${ms(num(v, 'gap'))}, −${num(v, 'pitch').toFixed(1)} st each`, `depth ${pct(num(v, 'depth'))}${num(v, 'total') > 0 ? `, ${num(v, 'total').toFixed(1)} s in all` : ''}`],
  process(a, v) {
    const sr = a.sr;
    const N = Math.round(num(v, 'steps'));
    const att = num(v, 'attack') / 1000, grow = num(v, 'grow');
    const gap = num(v, 'gap') / 1000, gapGrow = num(v, 'gapGrow') / 100;
    const semi = num(v, 'pitch'), depth = num(v, 'depth') / 100;
    const src: Channels = a.ch.length > 1 ? [a.ch[0], a.ch[1]] : [a.ch[0], a.ch[0]];
    const srcLen = src[0].length;
    const zOf = (k: number) => (N > 1 ? (k / (N - 1)) * depth : 0); // 0 = close, 1 = far
    const rateOf = (k: number) => Math.pow(2, (-semi * k) / 12);
    // f stretches every repeat after the first attack and every silence alike, so the whole lasts the target duration
    const lenOf = (k: number, f: number) => Math.max(8, Math.min(srcLen, Math.round(att * (k ? Math.pow(grow, k) * f : 1) * sr)));
    const outOf = (k: number, f: number) => Math.max(8, Math.floor(lenOf(k, f) / rateOf(k)));
    const gapOf = (k: number, f: number) => Math.round(gap * (1 + gapGrow * k) * f * sr);
    const tailOf = (k: number) => Math.round((0.004 + 0.03 * zOf(k)) * sr) + Math.round((0.15 + 1.8 * zOf(k)) * sr);
    const span = (f: number) => {
      let t = 0;
      for (let k = 0; k < N - 1; k++) t += outOf(k, f) + gapOf(k, f);
      return t + outOf(N - 1, f) + tailOf(N - 1);
    };
    let f = 1;
    const target = num(v, 'total') * sr;
    if (target > 0) {
      // the length only grows with f: search it on a log scale
      let lo = -10, hi = 10;
      for (let it = 0; it < 50; it++) { const mid = (lo + hi) / 2; if (span(Math.exp(mid)) < target) lo = mid; else hi = mid; }
      f = Math.exp((lo + hi) / 2);
    }

    // build each repeat, then place them one after another with silence between
    const pieces: { at: number; ch: [Float32Array, Float32Array] }[] = [];
    let at = 0;
    for (let k = 0; k < N; k++) {
      const z = zOf(k);
      const len = lenOf(k, f);
      const rate = rateOf(k);
      const outLen = outOf(k, f);
      const fin = Math.min(Math.round(0.001 * sr), outLen >> 2);
      const fout = Math.max(Math.round(0.003 * sr), Math.round(outLen * 0.3));
      const gain = Math.pow(10, (-16 * z) / 20);
      const fc = 16000 * Math.pow(1100 / 16000, z);
      const width = 1 - 0.65 * z;
      const dry = 1 - 0.7 * z, wet = 0.15 + 0.85 * z;
      const tail = 0.15 + 1.8 * z;
      const pre = Math.round((0.004 + 0.03 * z) * sr);

      // excerpt from the start, resampled lower, with a quick fade in and a soft fade out
      const raw = src.map((d) => {
        const o = new Float32Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const e = i < fin ? i / fin : i > outLen - fout ? 0.5 - 0.5 * Math.cos((Math.PI * (outLen - i)) / fout) : 1;
          o[i] = cubic(d, Math.min(i * rate, len - 1)) * e;
        }
        onePoleLP(o, sr, fc);
        onePoleLP(o, sr, fc * 1.4);
        return o;
      });
      // further = narrower direct sound
      const m = new Float32Array(outLen), s = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) { m[i] = 0.5 * (raw[0][i] + raw[1][i]); s[i] = 0.5 * (raw[0][i] - raw[1][i]) * width; }
      const fb = 0.72 + 0.16 * z, damp = 0.25 + 0.5 * z;
      const wl = diffuse(raw[0], sr, fb, damp, 0, tail), wr = diffuse(raw[1], sr, fb, damp, 1.3, tail);
      const total = pre + wl.length;
      const ch: [Float32Array, Float32Array] = [new Float32Array(total), new Float32Array(total)];
      for (let i = 0; i < outLen; i++) {
        ch[0][i] = (m[i] + s[i]) * dry * gain;
        ch[1][i] = (m[i] - s[i]) * dry * gain;
      }
      for (let i = 0; i < wl.length; i++) {
        ch[0][i + pre] += wl[i] * wet * gain;
        ch[1][i + pre] += wr[i] * wet * gain;
      }
      pieces.push({ at, ch });
      // the next one starts after this one's direct sound has ended, plus a silence that widens with depth
      at += outLen + gapOf(k, f);
    }

    const total = Math.max(...pieces.map((p) => p.at + p.ch[0].length));
    const out: [Float32Array, Float32Array] = [new Float32Array(total), new Float32Array(total)];
    for (const p of pieces) for (let c = 0; c < 2; c++) { const o = out[c], d = p.ch[c]; for (let i = 0; i < d.length; i++) o[p.at + i] += d[i]; }
    let peak = 0;
    for (const o of out) for (let i = 0; i < o.length; i++) peak = Math.max(peak, Math.abs(o[i]));
    if (peak > 0.98) { const g = 0.98 / peak; for (const o of out) for (let i = 0; i < o.length; i++) o[i] *= g; }
    return { ch: out, sr };
  },
};

export const RECIPE_MODULES: ModuleDef[] = [depthReveal];
