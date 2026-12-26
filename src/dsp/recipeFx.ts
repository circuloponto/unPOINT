/**
 * Recipes: effects composed to an idea, each one a whole gesture over time rather than a single process.
 * They are ordinary modules (tab 'recipes'), so they work in the Transform chain, in every FX channel and in Random chain.
 * New recipes are added to RECIPE_MODULES below.
 */
import type { Channels, ModuleDef, Values } from './types';
import { cubic, onePoleLP, rng } from './util';
import { analysePV } from './stft';

const num = (v: Values, k: string) => v[k] as number;
const ms = (v: number) => `${Math.round(v)} ms`;
const pct = (v: number) => `${Math.round(v)}%`;

/** a small Schroeder diffuser: four damped combs and two all-passes. Returns the wet signal, `tail` seconds longer. */
export function diffuse(x: Float32Array, sr: number, fb: number, damp: number, spread: number, tail: number): Float32Array {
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
export function onsets(x: Float32Array, sr: number, sens: number, minGap: number): number[] {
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

// ---------------------------------------------------------------- Crystallisation

/** the strongest spectral peaks of the whole sound: true frequency (Hz) and level (0..1, strongest = 1) */
export function spectralPeaks(x: Float32Array, sr: number, count: number, rangeDb: number): { f: number; a: number }[] {
  const pv = analysePV(x, sr, 4096);
  const K = pv.N / 2 + 1;
  const M = new Float64Array(K), F = new Float64Array(K);
  for (let t = 0; t < pv.mag.length; t++) {
    const m = pv.mag[t], fr = pv.fr[t];
    for (let k = 0; k < K; k++) { M[k] += m[k]; F[k] += m[k] * fr[k]; }
  }
  const hz = sr / pv.N;
  let top = 0;
  for (let k = 0; k < K; k++) top = Math.max(top, M[k]);
  if (top <= 0) return [];
  const floor = top * Math.pow(10, -rangeDb / 20);
  const cand: { k: number; f: number; a: number }[] = [];
  for (let k = 2; k < K - 2; k++) {
    const f = (M[k] > 0 ? F[k] / M[k] : k) * hz;
    if (f < 30 || f > Math.min(16000, sr * 0.45)) continue;
    if (M[k] >= floor && M[k] > M[k - 1] && M[k] >= M[k + 1]) cand.push({ k, f, a: M[k] / top });
  }
  cand.sort((p, q) => q.a - p.a);
  const out: { k: number; f: number; a: number }[] = [];
  for (const c of cand) {
    if (out.length >= count) break;
    if (out.some((o) => Math.abs(o.k - c.k) < 3)) continue; // one mode per peak, not its skirts
    out.push(c);
  }
  return out.map(({ f, a }) => ({ f, a })).sort((p, q) => p.f - q.f);
}

const crystallisation: ModuleDef = {
  id: 'recipe-crystallisation',
  tab: 'recipes',
  name: 'Crystallisation',
  blurb: "the sound's strongest frequencies become ringing glassy modes",
  about:
    'Finds the strongest frequencies in the sound and turns them into a bank of ringing modes, like a glass or crystal tuned to the sound. The sound (or only its attacks) strikes the modes, which ring on after it. Inharmonicity stretches the modes away from the sound’s own tuning; spread detunes and scatters them in stereo, so the result turns brittle and glittering.',
  recipe: {
    family: 'A · Material transformation',
    category: 'spectral analysis + resonant / modal',
    version: 1,
    stochastic: false,
    dsp: 'Phase-vocoder analysis of the mono sum (4096-point Hann, hop 1024): magnitudes summed over the whole sound, true frequency per bin from phase difference, weighted by magnitude. Local maxima within the threshold below the strongest peak, 30 Hz to 16 kHz, are taken strongest first, at most one per 3 bins, up to the number of modes. Each mode is a two-pole resonator (pole radius from the T60 decay, higher modes decaying faster with damping), frequency stretched by inharmonicity (f0·(f/f0)^(1+0.25·inh)) and detuned by spread (fixed pattern, ± up to 50 cents), level following the analysed peak, panned alternately by spread. Excitation is a blend of the whole sound and its transients (fast minus slow envelope, positive part, as a gain on the signal). Wet level is matched to the input peak, then mixed with the dry sound.',
    limits: 'Modes are found once for the whole sound, so they do not follow a melody or a changing spectrum. Noisy sounds give scattered, random-sounding modes; pitched or resonant sources give the clearest crystals. Very long decays with many modes take a while to render.',
  },
  params: [
    { kind: 'num', id: 'modes', label: 'Number of modes', min: 1, max: 64, step: 1, def: 16, fmt: (v) => `${v}` },
    { kind: 'num', id: 'thresh', label: 'Peaks within (below the strongest)', min: 6, max: 70, step: 1, def: 36, fmt: (v) => `${v} dB` },
    { kind: 'num', id: 'decay', label: 'Ring time (T60)', min: 0.1, max: 20, step: 0.05, def: 3, fmt: (v) => `${v.toFixed(2)} s` },
    { kind: 'num', id: 'damp', label: 'High modes die sooner', min: 0, max: 100, step: 1, def: 40, fmt: pct },
    { kind: 'num', id: 'inharm', label: 'Inharmonicity', min: -100, max: 100, step: 1, def: 15, fmt: (v) => `${v > 0 ? '+' : ''}${Math.round(v)}%` },
    { kind: 'num', id: 'spread', label: 'Mode spread (detune + stereo)', min: 0, max: 100, step: 1, def: 35, fmt: pct },
    { kind: 'num', id: 'excite', label: 'Struck by (0 = whole sound, 100 = attacks only)', min: 0, max: 100, step: 1, def: 60, fmt: pct },
    { kind: 'num', id: 'mix', label: 'Crystal / dry', min: 0, max: 100, step: 1, def: 80, fmt: pct },
  ],
  summary: (v) => [
    `${num(v, 'modes')} modes within ${num(v, 'thresh')} dB, ring ${num(v, 'decay').toFixed(1)} s`,
    `inharm ${Math.round(num(v, 'inharm'))}%, spread ${pct(num(v, 'spread'))}`,
    `struck ${pct(num(v, 'excite'))} by attacks, ${pct(num(v, 'mix'))} crystal`,
  ],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length;
    const mono = new Float32Array(len);
    for (const c of a.ch) for (let i = 0; i < len; i++) mono[i] += c[i] / a.ch.length;
    const modes = spectralPeaks(mono, sr, Math.round(num(v, 'modes')), num(v, 'thresh'));
    if (!modes.length) return a;

    const T60 = num(v, 'decay'), damp = num(v, 'damp') / 100, inh = num(v, 'inharm') / 100, spread = num(v, 'spread') / 100;
    const exc = num(v, 'excite') / 100, mix = num(v, 'mix') / 100;
    const f0 = modes[0].f;

    // the excitation: the sound itself, blended toward its attacks only
    const src: Float32Array[] = a.ch.length > 1 ? [a.ch[0], a.ch[1]] : [a.ch[0], a.ch[0]];
    let gainT: Float32Array | null = null;
    if (exc > 0) {
      gainT = new Float32Array(len);
      const kf = 1 - Math.exp(-1 / (0.002 * sr)), ks = 1 - Math.exp(-1 / (0.05 * sr));
      let ef = 0, es = 0, peak = 0;
      for (let i = 0; i < len; i++) {
        const x = Math.abs(mono[i]);
        ef += kf * (x - ef); es += ks * (x - es);
        gainT[i] = Math.max(0, ef - es);
        peak = Math.max(peak, gainT[i]);
      }
      const ref = Math.max(peak, 1e-9);
      for (let i = 0; i < len; i++) gainT[i] = (1 - exc) + exc * Math.min(1, (gainT[i] / ref) * 4);
    }

    const tail = Math.round(T60 * sr * 1.05);
    const total = len + tail;
    const wet = [new Float32Array(total), new Float32Array(total)];
    // a fixed detune pattern (no randomness: the same settings always give the same crystal)
    const pattern = (i: number) => Math.sin(i * 12.9898 + 4.1414) * 43758.5453 % 1;
    modes.forEach((m, i) => {
      let f = f0 * Math.pow(m.f / f0, 1 + 0.25 * inh);
      f *= Math.pow(2, (spread * 50 * pattern(i)) / 1200);
      if (f <= 20 || f >= sr * 0.48) return;
      const t60 = T60 * Math.pow(f0 / f, damp * 0.8);
      const r = Math.exp(-6.907755 / (Math.max(0.02, t60) * sr));
      const w = (2 * Math.PI * f) / sr;
      const c1 = 2 * r * Math.cos(w), c2 = -r * r;
      // unity gain at resonance whatever the frequency; level follows the peak, gentler than linear so weaker modes still ring
      const g = (1 - r) * Math.sqrt(1 - 2 * r * Math.cos(2 * w) + r * r) * Math.sqrt(m.a);
      const pan = 0.5 + (i % 2 ? 1 : -1) * 0.5 * spread * (0.4 + 0.6 * ((i * 0.618) % 1));
      const gl = Math.cos(pan * Math.PI * 0.5), gr = Math.sin(pan * Math.PI * 0.5);
      for (let c = 0; c < 2; c++) {
        const d = src[c], o = wet[c], gp = c ? gr : gl;
        let y1 = 0, y2 = 0;
        for (let n = 0; n < total; n++) {
          const x = n < len ? d[n] * (gainT ? gainT[n] : 1) : 0;
          const y = x * g + c1 * y1 + c2 * y2;
          y2 = y1; y1 = y;
          o[n] += y * gp;
        }
      }
    });

    // levels: wet matched to the input's peak, then the dry/crystal mix
    let pin = 0, pw = 0;
    for (const c of a.ch) for (let i = 0; i < len; i++) pin = Math.max(pin, Math.abs(c[i]));
    for (const c of wet) for (let i = 0; i < total; i++) pw = Math.max(pw, Math.abs(c[i]));
    const gw = pw > 0 ? Math.min(pin, 0.98) / pw : 0;
    const out = [new Float32Array(total), new Float32Array(total)];
    for (let c = 0; c < 2; c++) for (let n = 0; n < total; n++) out[c][n] = (n < len ? src[c][n] * (1 - mix) : 0) + wet[c][n] * gw * mix;
    let po = 0;
    for (const c of out) for (let i = 0; i < total; i++) po = Math.max(po, Math.abs(c[i]));
    if (po > 0.98) { const k = 0.98 / po; for (const c of out) for (let i = 0; i < total; i++) c[i] *= k; }
    // a few ms fade at the very end
    const fe = Math.min(total, Math.round(0.01 * sr));
    for (const c of out) for (let i = 0; i < fe; i++) c[total - 1 - i] *= i / fe;
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- Attack transplant

/** where the event begins: the first moment the 1 ms envelope rises above `db` below the sound's peak */
export function firstOnset(x: Float32Array, sr: number, db = 40): number {
  let pk = 0;
  for (let i = 0; i < x.length; i++) pk = Math.max(pk, Math.abs(x[i]));
  if (pk <= 0) return 0;
  const thr = pk * Math.pow(10, -db / 20), k = 1 - Math.exp(-1 / (0.001 * sr));
  let e = 0;
  for (let i = 0; i < x.length; i++) { e += k * (Math.abs(x[i]) - e); if (e > thr) return Math.max(0, i - Math.round(0.002 * sr)); }
  return 0;
}
const peakOf = (ch: Float32Array[], from = 0, to = Infinity) => {
  let p = 0;
  for (const c of ch) for (let i = Math.max(0, from); i < Math.min(c.length, to); i++) p = Math.max(p, Math.abs(c[i]));
  return p;
};

const attackTransplant: ModuleDef = {
  id: 'recipe-attack-transplant',
  tab: 'recipes',
  name: 'Attack transplant',
  blurb: 'gives the sound a different attack, keeping its body and decay',
  about:
    'Finds where the sound begins and splits it into its attack (the first few milliseconds) and its body. The attack is then replaced: by the attack of another sound from the library, by a synthetic click, by the original attack reshaped (swelled in softly, made harder, or reversed so it rises into the body). The new attack is crossfaded into the untouched body. A struck object can begin like a bowed one, a voice can begin like a hit.',
  recipe: {
    family: 'D · Morphological transformation',
    category: 'envelope / morphology (transient–body split)',
    version: 1,
    stochastic: false,
    needs: 'another sound, only for "attack of another sound"',
    dsp: 'Onset = first time a 1 ms envelope of the mono sum rises within 40 dB of the peak (minus 2 ms). Attack = onset .. onset + attack length; body = the rest, faded in over the crossfade, never altered. New attack, by choice: the onset region of another library sound (found the same way, resampled to this rate if needed); a click (exponentially decaying noise burst, high-passed at 150 Hz to 6 kHz by brightness, length = attack length); the original attack with its envelope rewritten as a raised-cosine swell, or hardened (an extra ×3 gain decaying over the first quarter), or reversed. The new attack is scaled to the original attack’s peak times the balance, faded out over the crossfade, shifted by the alignment, and summed with the body (plus any of the original attack kept underneath). Output is limited to −0.2 dBFS.',
    limits: 'The split is in time, not a true transient/tonal separation: tonal content inside the attack window is replaced too, and a very long attack window removes part of the body. Built for single events; on a sound with many events only the first attack is replaced. With "another sound" chosen but none picked, nothing changes.',
  },
  params: [
    { kind: 'sel', id: 'with', label: 'New attack', options: [
      { value: 'other', label: 'attack of another sound' },
      { value: 'click', label: 'a synthetic click' },
      { value: 'swell', label: 'original, swelled in softly' },
      { value: 'hard', label: 'original, made harder' },
      { value: 'reverse', label: 'original, reversed (rises into the body)' },
    ], def: 'click' },
    { kind: 'sound', id: 'other', label: 'Attack from (for "another sound")', def: '' },
    { kind: 'num', id: 'len', label: 'Attack length', min: 2, max: 500, step: 1, def: 40, fmt: ms },
    { kind: 'num', id: 'xf', label: 'Crossfade into the body', min: 1, max: 200, step: 1, def: 15, fmt: ms },
    { kind: 'num', id: 'bal', label: 'Attack / body balance', min: -24, max: 24, step: 0.5, def: 0, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB` },
    { kind: 'num', id: 'align', label: 'Attack earlier / later', min: -100, max: 100, step: 1, def: 0, fmt: (v) => `${v > 0 ? '+' : ''}${Math.round(v)} ms` },
    { kind: 'num', id: 'bright', label: 'Click brightness', min: 0, max: 100, step: 1, def: 60, fmt: pct },
    { kind: 'num', id: 'keep', label: 'Original attack kept underneath', min: 0, max: 100, step: 1, def: 0, fmt: pct },
  ],
  summary: (v) => [
    `new attack: ${String(v.with)}, ${ms(num(v, 'len'))}`,
    `crossfade ${ms(num(v, 'xf'))}, balance ${num(v, 'bal').toFixed(1)} dB`,
    `align ${Math.round(num(v, 'align'))} ms, keep ${pct(num(v, 'keep'))}`,
  ],
  async process(a, v, env) {
    const sr = a.sr, len = a.ch[0].length;
    const mono = new Float32Array(len);
    for (const c of a.ch) for (let i = 0; i < len; i++) mono[i] += c[i] / a.ch.length;
    const t0 = firstOnset(mono, sr);
    const A = Math.max(8, Math.min(len - t0 - 1, Math.round((num(v, 'len') / 1000) * sr)));
    const X = Math.max(4, Math.min(A, Math.round((num(v, 'xf') / 1000) * sr)));
    const C = a.ch.length;
    const origAtt = a.ch.map((c) => c.slice(t0, t0 + A));
    const pA = peakOf(origAtt) || 1e-6;

    // the new attack, by choice
    const mode = String(v.with);
    let att: Float32Array[] | null = null;
    if (mode === 'other') {
      const id = String(v.other ?? '');
      const o = id ? await env.getAudio(id) : null;
      if (!o) return a;
      const om = new Float32Array(o.ch[0].length);
      for (const c of o.ch) for (let i = 0; i < om.length; i++) om[i] += c[i] / o.ch.length;
      const s0 = firstOnset(om, o.sr);
      const rate = o.sr / sr;
      att = Array.from({ length: C }, (_, c) => {
        const d = o.ch[Math.min(c, o.ch.length - 1)], out = new Float32Array(A);
        for (let i = 0; i < A; i++) out[i] = cubic(d, s0 + i * rate);
        return out;
      });
    } else if (mode === 'click') {
      const R = rng(4242), out = new Float32Array(A), tau = Math.max(1, A / 5);
      for (let i = 0; i < A; i++) out[i] = (R() * 2 - 1) * Math.exp(-i / tau);
      // high-pass (the burst minus its low-passed self): brighter = a higher cutoff, 150 Hz to 6 kHz
      const lows = out.slice();
      onePoleLP(lows, sr, 150 * Math.pow(40, num(v, 'bright') / 100));
      for (let i = 0; i < A; i++) out[i] -= lows[i];
      att = Array.from({ length: C }, () => out.slice());
    } else {
      att = origAtt.map((d) => {
        const o = d.slice();
        if (mode === 'swell') for (let i = 0; i < A; i++) o[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / A);
        else if (mode === 'hard') { const q = Math.max(1, A >> 2); for (let i = 0; i < A; i++) o[i] *= 1 + 2 * Math.max(0, 1 - i / q); }
        else if (mode === 'reverse') o.reverse();
        return o;
      });
    }
    // level: the new attack sits at the original attack's peak, times the balance
    const pN = peakOf(att) || 1e-6;
    const gN = (pA / pN) * Math.pow(10, num(v, 'bal') / 20);
    const keep = num(v, 'keep') / 100;
    const shift = Math.round((num(v, 'align') / 1000) * sr);
    const pre = Math.max(0, -shift); // an earlier attack needs room in front
    const fin = Math.min(Math.round(0.0005 * sr), A >> 2);

    const total = len + pre;
    const out = a.ch.map(() => new Float32Array(total));
    for (let c = 0; c < C; c++) {
      const d = a.ch[c], o = out[c];
      // before the event and the body: untouched, the body fading in under the end of the attack
      for (let i = 0; i < t0; i++) o[i + pre] = d[i];
      const b0 = t0 + A - X;
      for (let i = b0; i < len; i++) o[i + pre] = d[i] * (i < t0 + A ? (i - b0) / X : 1);
      // the original attack kept underneath, if asked
      if (keep > 0) for (let i = 0; i < A; i++) o[t0 + i + pre] += origAtt[c][i] * keep * (i > A - X ? (A - i) / X : 1);
      // the new attack, faded out over the crossfade
      const n = att[c];
      for (let i = 0; i < A; i++) {
        const j = t0 + i + shift + pre;
        if (j < 0 || j >= total) continue;
        const e = (i < fin ? i / fin : 1) * (i > A - X ? (A - i) / X : 1);
        o[j] += n[i] * gN * e;
      }
    }
    const po = peakOf(out);
    if (po > 0.977) { const k = 0.977 / po; for (const c of out) for (let i = 0; i < total; i++) c[i] *= k; }
    return { ch: out, sr };
  },
};

export const RECIPE_MODULES: ModuleDef[] = [fracture, crystallisation, attackTransplant, depthReveal];
