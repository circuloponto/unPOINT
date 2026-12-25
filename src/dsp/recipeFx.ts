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

/** a square gate: 1 for `on` samples with short ramps of `e` samples at both edges, 0 after */
const gateAt = (i: number, on: number, e: number) => (i >= on ? 0 : i < e ? i / e : i > on - e ? (on - i) / e : 1);

const depthReveal: ModuleDef = {
  id: 'recipe-depth-reveal',
  tab: 'recipes',
  name: 'Depth reveal',
  blurb: 'a square tremolo in depth that slowly reveals the object',
  about:
    'The sound runs on underneath while a square wave switches it on and off with hard edges, like a square tremolo. The first opening lets through only the attack, close. Each next opening is longer, further away, lower and darker, so more and more of the object comes through the gate, up to the last one, the furthest and longest, which rings out in the room. "Restart each time" plays every opening from the start of the sound instead, like an echo.',
  params: [
    { kind: 'sel', id: 'read', label: 'The sound underneath', options: [{ value: 'through', label: 'runs on (square tremolo)' }, { value: 'restart', label: 'restarts each time (echo)' }], def: 'through' },
    { kind: 'num', id: 'steps', label: 'Openings (including the first attack)', min: 2, max: 12, step: 1, def: 6, fmt: (v) => `${v}` },
    { kind: 'num', id: 'attack', label: 'First opening (the attack)', min: 3, max: 300, step: 1, def: 25, fmt: ms },
    { kind: 'num', id: 'grow', label: 'Each opening longer by', min: 1, max: 4, step: 0.05, def: 1.9, fmt: (v) => `×${v.toFixed(2)}` },
    { kind: 'num', id: 'gap', label: 'Closed between openings', min: 0, max: 2000, step: 5, def: 220, fmt: ms },
    { kind: 'num', id: 'gapGrow', label: 'Closed time grows with depth', min: 0, max: 100, step: 1, def: 25, fmt: pct },
    { kind: 'num', id: 'edge', label: 'Edge of the square (0 = clicks)', min: 0, max: 30, step: 0.1, def: 1.5, fmt: (v) => `${v.toFixed(1)} ms` },
    { kind: 'num', id: 'pitch', label: 'Lower by, each opening', min: 0, max: 12, step: 0.1, def: 1.5, fmt: (v) => `${v.toFixed(1)} st` },
    { kind: 'num', id: 'depth', label: 'How far the last one is', min: 0, max: 100, step: 1, def: 75, fmt: pct },
    { kind: 'num', id: 'total', label: 'Whole thing lasts (0 = as set above)', min: 0, max: 120, step: 0.1, def: 0, fmt: (v) => (v > 0 ? `${v.toFixed(1)} s` : 'free') },
  ],
  summary: (v) => [
    `${num(v, 'steps')} openings from ${ms(num(v, 'attack'))}, ${v.read === 'restart' ? 'echo' : 'square tremolo'}`,
    `closed ${ms(num(v, 'gap'))}, −${num(v, 'pitch').toFixed(1)} st each`,
    `depth ${pct(num(v, 'depth'))}${num(v, 'total') > 0 ? `, ${num(v, 'total').toFixed(1)} s in all` : ''}`,
  ],
  process(a, v) {
    const sr = a.sr;
    const through = v.read !== 'restart';
    const N = Math.round(num(v, 'steps'));
    const att = num(v, 'attack') / 1000, grow = num(v, 'grow');
    const gap = num(v, 'gap') / 1000, gapGrow = num(v, 'gapGrow') / 100;
    const semi = num(v, 'pitch'), depth = num(v, 'depth') / 100;
    const edge = Math.round((num(v, 'edge') / 1000) * sr);
    const src: Channels = a.ch.length > 1 ? [a.ch[0], a.ch[1]] : [a.ch[0], a.ch[0]];
    const srcLen = src[0].length;
    const zOf = (k: number) => (N > 1 ? (k / (N - 1)) * depth : 0); // 0 = close, 1 = far
    const rateOf = (k: number) => Math.pow(2, (-semi * k) / 12);
    // f stretches every opening after the first attack and every closed time alike, so the whole lasts the target duration
    const dur = (k: number, f: number) => att * (k ? Math.pow(grow, k) * f : 1);
    /** length of opening k in output samples */
    const onOf = (k: number, f: number) =>
      through ? Math.max(8, Math.round(dur(k, f) * sr)) : Math.max(8, Math.floor(Math.min(srcLen, Math.round(dur(k, f) * sr)) / rateOf(k)));
    const gapOf = (k: number, f: number) => Math.round(gap * (1 + gapGrow * k) * f * sr);
    const preOf = (k: number) => Math.round((0.004 + 0.03 * zOf(k)) * sr);
    const tailS = (k: number) => 0.15 + 1.8 * zOf(k);
    const span = (f: number) => {
      let t = 0;
      for (let k = 0; k < N - 1; k++) t += onOf(k, f) + gapOf(k, f);
      return t + onOf(N - 1, f) + preOf(N - 1) + Math.round(tailS(N - 1) * sr);
    };
    let f = 1;
    const target = num(v, 'total') * sr;
    if (target > 0) {
      // the length only grows with f: search it on a log scale
      let lo = -10, hi = 10;
      for (let it = 0; it < 50; it++) { const mid = (lo + hi) / 2; if (span(Math.exp(mid)) < target) lo = mid; else hi = mid; }
      f = Math.exp((lo + hi) / 2);
    }

    const pieces: { at: number; ch: [Float32Array, Float32Array] }[] = [];
    let at = 0, pos = 0; // pos: where the sound underneath has got to (runs on through the closed times too)
    for (let k = 0; k < N; k++) {
      const z = zOf(k), rate = rateOf(k), last = k === N - 1;
      const on = onOf(k, f), off = last ? 0 : gapOf(k, f);
      // runs on: read the whole open + closed span so the sound keeps going behind the gate. restart: only the opening, from the start
      const segLen = through ? on + off : on;
      const gain = Math.pow(10, (-16 * z) / 20);
      const fc = 16000 * Math.pow(1100 / 16000, z);
      const width = 1 - 0.65 * z;
      const dry = 1 - 0.7 * z, wet = 0.15 + 0.85 * z;
      const pre = preOf(k);
      const p0 = through ? pos : 0;
      const raw = src.map((d) => {
        const o = new Float32Array(segLen);
        for (let i = 0; i < segLen; i++) o[i] = cubic(d, p0 + i * rate);
        onePoleLP(o, sr, fc);
        onePoleLP(o, sr, fc * 1.4);
        return o;
      });
      if (through) pos += segLen * rate;
      // the last opening (and every echo) is gated before the room, so it rings out; the others are cut, room and all
      const ringOut = last || !through;
      if (ringOut) for (const o of raw) for (let i = 0; i < segLen; i++) o[i] *= gateAt(i, on, edge);
      const m = new Float32Array(segLen), s = new Float32Array(segLen);
      for (let i = 0; i < segLen; i++) { m[i] = 0.5 * (raw[0][i] + raw[1][i]); s[i] = 0.5 * (raw[0][i] - raw[1][i]) * width; }
      const fb = 0.72 + 0.16 * z, damp = 0.25 + 0.5 * z;
      const tail = ringOut ? tailS(k) : 0;
      const wl = diffuse(raw[0], sr, fb, damp, 0, tail), wr = diffuse(raw[1], sr, fb, damp, 1.3, tail);
      const total = ringOut ? pre + wl.length : segLen;
      const ch: [Float32Array, Float32Array] = [new Float32Array(total), new Float32Array(total)];
      for (let i = 0; i < segLen; i++) {
        ch[0][i] = (m[i] + s[i]) * dry * gain;
        ch[1][i] = (m[i] - s[i]) * dry * gain;
      }
      for (let i = 0; i + pre < total && i < wl.length; i++) {
        ch[0][i + pre] += wl[i] * wet * gain;
        ch[1][i + pre] += wr[i] * wet * gain;
      }
      // the square wave: open for `on`, then shut hard, room included
      if (!ringOut) for (const c of ch) for (let i = 0; i < total; i++) c[i] *= gateAt(i, on, edge);
      pieces.push({ at, ch });
      at += on + off;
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
