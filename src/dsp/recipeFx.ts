/**
 * Recipes: effects composed to an idea, each one a whole gesture over time rather than a single process.
 * They are ordinary modules (tab 'recipes'), so they work in the Transform chain, in every FX channel and in Random chain.
 * New recipes are added to RECIPE_MODULES below.
 */
import type { Channels, ModuleDef, Values } from './types';
import { cubic, onePoleLP, rng } from './util';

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
  recipe: {
    family: 'F · Environmental / acoustic',
    category: 'hybrid: temporal gating + spatial distance',
    version: 2,
    stochastic: false,
    dsp: 'A square gate opens on the sound N times, each opening longer than the last (geometric growth) with closed time between. Behind the gate the source keeps running (or restarts each time), read slower for each opening (pitch down). Each opening is placed further away: two one-pole low-passes (16 kHz down to about 1.1 kHz), quieter (down to −16 dB), narrower (mid/side), and more diffuse (a Schroeder diffuser with 4 damped combs and 2 all-passes, with pre-delay and wet ratio rising with distance). The gate cuts dry and room alike, except on the last opening, which rings out. An optional target duration stretches openings and closed times together.',
    limits: 'Suits sounds that change over time (scrapes, voices, textures) in tremolo mode, and sounds with a clear attack in echo mode. With a short source the later openings run out of sound and fall silent. Distance is modelled simply (no early reflections).',
  },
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

// ---------------------------------------------------------------- Fracture

/** onsets (in samples) from the rise of short-time log energy: 10 ms frames, 5 ms hop */
function onsets(x: Float32Array, sr: number, sens: number, minGap: number): number[] {
  const hop = Math.max(1, Math.round(0.005 * sr)), win = hop * 2;
  const e: number[] = [];
  for (let i = 0; i + win <= x.length; i += hop) {
    let a = 0;
    for (let j = 0; j < win; j++) a += x[i + j] * x[i + j];
    e.push(10 * Math.log10(a / win + 1e-10));
  }
  const d = e.map((v, i) => (i ? Math.max(0, v - e[i - 1]) : 0));
  const mean = d.reduce((a, b) => a + b, 0) / Math.max(1, d.length);
  const sd = Math.sqrt(d.reduce((a, b) => a + (b - mean) * (b - mean), 0) / Math.max(1, d.length));
  const thr = mean + (3 - 2.7 * sens) * sd; // sensitivity 0 -> 3 sd above the mean, 1 -> 0.3 sd
  const floor = e.reduce((m, x) => Math.max(m, x), -200) - 50; // ignore rises in near silence
  const out = [0];
  for (let i = 1; i < d.length - 1; i++) {
    if (d[i] > thr && d[i] >= d[i - 1] && d[i] >= d[i + 1] && e[i] > floor) {
      const at = Math.max(0, (i - 1) * hop);
      if (at - out[out.length - 1] >= minGap) out.push(at);
    }
  }
  return out;
}

const fracture: ModuleDef = {
  id: 'recipe-fracture',
  tab: 'recipes',
  name: 'Fracture',
  blurb: 'breaks the sound at its events into irregular fragments and rebuilds it',
  about:
    'Finds where events begin in the sound, cuts it there into irregular fragments, then rebuilds it: fragments change order, length, pitch and colour, some drop out or play backwards, and gaps open between them. The same seed always gives the same result; change the seed for another fracture with the same settings.',
  recipe: {
    family: 'B · Physical deformation',
    category: 'transient / event',
    version: 1,
    stochastic: true,
    dsp: 'Onset detection on the mono sum: log energy in 10 ms frames (5 ms hop), positive frame-to-frame rise, peaks above mean + k·sd (k set by sensitivity), ignoring near-silence. Segments between onsets are split at random points when longer than the longest fragment and merged when shorter than the shortest. Each fragment is then, from the seeded generator: kept or dropped (density), shortened, displaced in order (disorder), resampled by a random interval within ± the pitch range, given a random one-pole low- or high-pass (colour), sometimes reversed, and faded at both ends (3 ms). Fragments are laid end to end with random gaps (exponential distribution around the mean gap) and the result is matched to the input peak.',
    limits: 'Works best on sounds with distinct events (impacts, speech, rattles). On a smooth, sustained sound onsets are rare, so cuts come mostly from the random splitting. Pitch changes alter fragment lengths (tape-style). Onsets are found on energy only, not on spectral change.',
  },
  params: [
    { kind: 'num', id: 'sens', label: 'Event detection sensitivity', min: 0, max: 100, step: 1, def: 55, fmt: pct },
    { kind: 'num', id: 'minFrag', label: 'Shortest fragment', min: 10, max: 500, step: 1, def: 35, fmt: ms },
    { kind: 'num', id: 'maxFrag', label: 'Longest fragment', min: 40, max: 3000, step: 5, def: 450, fmt: ms },
    { kind: 'num', id: 'density', label: 'Fragments kept', min: 5, max: 100, step: 1, def: 85, fmt: pct },
    { kind: 'num', id: 'disorder', label: 'Disorder (0 = original order)', min: 0, max: 100, step: 1, def: 45, fmt: pct },
    { kind: 'num', id: 'shorten', label: 'Shorten fragments by up to', min: 0, max: 95, step: 1, def: 30, fmt: pct },
    { kind: 'num', id: 'gap', label: 'Average gap between fragments', min: 0, max: 1500, step: 5, def: 60, fmt: ms },
    { kind: 'num', id: 'gapVar', label: 'Gap irregularity', min: 0, max: 100, step: 1, def: 70, fmt: pct },
    { kind: 'num', id: 'pitch', label: 'Pitch variation (±)', min: 0, max: 24, step: 0.1, def: 3, fmt: (v) => `${v.toFixed(1)} st` },
    { kind: 'num', id: 'colour', label: 'Colour variation', min: 0, max: 100, step: 1, def: 40, fmt: pct },
    { kind: 'num', id: 'reverse', label: 'Fragments reversed', min: 0, max: 100, step: 1, def: 15, fmt: pct },
    { kind: 'num', id: 'seed', label: 'Seed (same seed = same fracture)', min: 1, max: 9999, step: 1, def: 1, fmt: (v) => `${v}` },
  ],
  summary: (v) => [
    `fragments ${ms(num(v, 'minFrag'))}–${ms(num(v, 'maxFrag'))}, ${pct(num(v, 'density'))} kept`,
    `disorder ${pct(num(v, 'disorder'))}, gap ${ms(num(v, 'gap'))}, ±${num(v, 'pitch').toFixed(1)} st`,
    `seed ${num(v, 'seed')}`,
  ],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length;
    const R = rng(Math.round(num(v, 'seed')) * 7919 + 17);
    const minF = Math.max(8, Math.round((num(v, 'minFrag') / 1000) * sr));
    const maxF = Math.max(minF + 1, Math.round((num(v, 'maxFrag') / 1000) * sr));
    const mono = new Float32Array(len);
    for (const c of a.ch) for (let i = 0; i < len; i++) mono[i] += c[i] / a.ch.length;

    // 1. cut at the events, then bring every fragment within the length range
    const on = onsets(mono, sr, num(v, 'sens') / 100, minF);
    on.push(len);
    let cuts: number[] = [0];
    for (let k = 1; k < on.length; k++) {
      let s0 = cuts[cuts.length - 1];
      const e = on[k];
      while (e - s0 > maxF) { s0 += minF + Math.floor(R() * (maxF - minF)); if (e - s0 > minF) cuts.push(s0); else break; }
      if (e - cuts[cuts.length - 1] >= minF || e === len) cuts.push(e);
    }
    cuts = [...new Set(cuts)].sort((x, y) => x - y);
    if (cuts[cuts.length - 1] !== len) cuts.push(len);
    const frags: [number, number][] = [];
    for (let k = 0; k + 1 < cuts.length; k++) if (cuts[k + 1] - cuts[k] >= 8) frags.push([cuts[k], cuts[k + 1]]);
    if (!frags.length) return a;

    // 2. which fragments stay, and in what order
    const density = num(v, 'density') / 100, disorder = num(v, 'disorder') / 100;
    const kept = frags.map((f, i) => ({ f, key: i + disorder * frags.length * (R() * 2 - 1), keep: R() < density }));
    if (!kept.some((k) => k.keep)) kept[0].keep = true;
    const order = kept.filter((k) => k.keep).sort((x, y) => x.key - y.key).map((k) => k.f);

    // 3. each fragment transformed, then laid end to end with gaps
    const shorten = num(v, 'shorten') / 100, semi = num(v, 'pitch'), colour = num(v, 'colour') / 100, rev = num(v, 'reverse') / 100;
    const gapMean = (num(v, 'gap') / 1000) * sr, gapVar = num(v, 'gapVar') / 100;
    const fade = Math.round(0.003 * sr);
    const placed: { at: number; ch: Float32Array[] }[] = [];
    let at = 0;
    for (const [s0, e0] of order) {
      const keepLen = Math.max(8, Math.round((e0 - s0) * (1 - shorten * R())));
      const rate = Math.pow(2, (semi * (R() * 2 - 1)) / 12);
      const outLen = Math.max(8, Math.floor(keepLen / rate));
      const back = R() < rev;
      const fc = colour > 0 && R() < colour ? (R() < 0.5 ? { lp: true, f: 300 * Math.pow(30, R()) } : { lp: false, f: 200 * Math.pow(20, R()) }) : null;
      const f2 = Math.min(fade, outLen >> 2);
      const ch = a.ch.map((d) => {
        const o = new Float32Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const p = back ? s0 + keepLen - 1 - i * rate : s0 + i * rate;
          o[i] = cubic(d, Math.min(e0 - 1, Math.max(s0, p)));
        }
        if (fc) {
          if (fc.lp) onePoleLP(o, sr, fc.f);
          else { const l = o.slice(); onePoleLP(l, sr, fc.f); for (let i = 0; i < outLen; i++) o[i] -= l[i]; }
        }
        for (let i = 0; i < f2; i++) { const g = i / f2; o[i] *= g; o[outLen - 1 - i] *= g; }
        return o;
      });
      placed.push({ at, ch });
      const g = gapVar > 0 ? gapMean * ((1 - gapVar) + gapVar * -Math.log(1 - R() * 0.999)) : gapMean;
      at += outLen + Math.round(g);
    }

    const total = placed.reduce((m, p) => Math.max(m, p.at + p.ch[0].length), 0);
    const out = a.ch.map(() => new Float32Array(total));
    for (const p of placed) for (let c = 0; c < out.length; c++) out[c].set(p.ch[c], p.at);
    // output level: the loudest point matches the input's, so A/B is fair
    let pin = 0, pout = 0;
    for (const c of a.ch) for (let i = 0; i < c.length; i++) pin = Math.max(pin, Math.abs(c[i]));
    for (const c of out) for (let i = 0; i < c.length; i++) pout = Math.max(pout, Math.abs(c[i]));
    if (pout > 0) { const g = Math.min(pin, 0.98) / pout; for (const c of out) for (let i = 0; i < c.length; i++) c[i] *= g; }
    return { ch: out, sr };
  },
};

export const RECIPE_MODULES: ModuleDef[] = [fracture, depthReveal];
