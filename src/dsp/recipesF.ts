/** Recipes, family F · Environmental / acoustic: Room mutation, Boundary collapse, Acoustic displacement, Distance without movement. (Acoustic excavation is in recipeFx2.ts, Depth reveal in recipeFx.ts.) */
import type { ModuleDef } from './types';
import { P, blend, envFollow, fadeEdges, hz, matchLevel, monoOf, num, pct, secs, stereoOf, str, svf, transientness } from './recipeKit';

const FAM = 'F · Environmental / acoustic';
const SHAPES = [{ value: 'linear', label: 'steadily' }, { value: 'ease', label: 'smoothly (ease in and out)' }, { value: 'sudden', label: 'suddenly, halfway' }, { value: 'late', label: 'late' }];
const shapeAt = (s: string, u: number) => (s === 'ease' ? u * u * (3 - 2 * u) : s === 'sudden' ? 0.5 + 0.5 * Math.tanh((u - 0.5) * 40) : s === 'late' ? u * u * u : u);

/**
 * An 8-line feedback delay network whose room changes over time: `at(n)` gives size (delay scale, 0.2–3),
 * T60 (s), absorption (0..1, high-frequency damping) and density (0..1, input diffusion) at sample n (read every 64 samples).
 */
function roomFDN(input: Float32Array[], sr: number, total: number, at: (n: number) => { size: number; t60: number; absorb: number; density: number }): Float32Array[] {
  const base = [29.7, 37.1, 41.1, 43.7, 53.3, 59.9, 67.7, 73.1].map((m) => (m / 1000) * sr);
  const size = Math.ceil(Math.max(...base) * 3.2) + 8;
  const lines = base.map(() => new Float32Array(size));
  const lp = new Float64Array(8), outs = new Float64Array(8);
  const ap = [0, 1].map(() => [Math.round(0.0047 * sr), Math.round(0.0031 * sr), Math.round(0.0019 * sr)].map((L) => ({ b: new Float32Array(L), p: 0 })));
  const out = [new Float32Array(total), new Float32Array(total)];
  let w = 0, sz = 1, gl = new Float64Array(8), a1 = 0, dens = 0;
  for (let n = 0; n < total; n++) {
    if (n % 64 === 0) {
      const s = at(n);
      sz = s.size; dens = s.density;
      a1 = Math.exp((-2 * Math.PI * (16000 * Math.pow(0.05, s.absorb))) / sr);
      gl = new Float64Array(base.map((L) => Math.pow(10, (-3 * (L * sz) / sr) / Math.max(0.05, s.t60))));
    }
    // input diffusion (all-passes) grows the reflection density
    const ins = [0, 1].map((c) => {
      let x = n < input[Math.min(c, input.length - 1)].length ? input[Math.min(c, input.length - 1)][n] : 0;
      for (const q of ap[c]) { const b = q.b[q.p], y = -0.6 * dens * x + b; q.b[q.p] = x + 0.6 * dens * y; x = y; if (++q.p >= q.b.length) q.p = 0; }
      return x;
    });
    let sum = 0;
    for (let j = 0; j < 8; j++) {
      const d = Math.min(size - 2, base[j] * sz);
      let p = w - d; if (p < 0) p += size;
      const i0 = p | 0, f = p - i0;
      let y = lines[j][i0] * (1 - f) + lines[j][(i0 + 1) % size] * f;
      lp[j] = y * (1 - a1) + lp[j] * a1; y = lp[j];
      outs[j] = y; sum += y;
    }
    const h = sum / 4;
    for (let j = 0; j < 8; j++) lines[j][w] = (outs[j] - h) * gl[j] + ins[j & 1] * 0.3;
    out[0][n] = outs[0] + outs[2] + outs[4] + outs[6];
    out[1][n] = outs[1] + outs[3] + outs[5] + outs[7];
    if (++w >= size) w = 0;
  }
  return out;
}

// ---------------------------------------------------------------- F2 Room mutation

const roomMutation: ModuleDef = {
  id: 'recipe-room-mutation',
  tab: 'recipes',
  name: 'Room mutation',
  blurb: 'the room around the sound changes shape and material as it plays',
  about: 'Places the sound in a room that does not stay the same: over the course of the sound it grows or shrinks, its walls change from soft to hard (or the reverse), its reverberation lengthens or shortens, and the reflections thicken or thin. The change follows the transition shape you choose.',
  recipe: {
    family: FAM, category: 'spatial / acoustic (time-varying feedback delay network)', version: 1, stochastic: false,
    dsp: 'An 8-line FDN (prime-ish lengths 30–73 ms × size, Householder mixing), one-pole damping in each loop (cutoff 16 kHz × 0.05^absorption), per-line gains set from T60, three input all-passes per side whose coefficient follows the reflection density. Every parameter is interpolated from its start to its end value along the transition shape, updated every 64 samples. Changing the size changes the delay lengths smoothly, so a growing room also bends the pitch of its tail slightly (as a real moving wall would). Wet matched to the input loudness, then dry/wet; output extends by the longest decay.',
    limits: 'A sudden transition causes an audible glide in the tail while the delays move. This is an algorithmic room, not measured impulse responses.',
  },
  params: [
    P('s0', 'Size at the start', 0.2, 3, 0.01, 0.4, (v) => `${v.toFixed(2)}×`),
    P('s1', 'Size at the end', 0.2, 3, 0.01, 2.4, (v) => `${v.toFixed(2)}×`),
    P('t0', 'Reverberation at the start', 0.1, 15, 0.05, 0.6, secs),
    P('t1', 'Reverberation at the end', 0.1, 15, 0.05, 5, secs),
    P('a0', 'Absorption at the start', 0, 100, 1, 70, pct),
    P('a1', 'Absorption at the end', 0, 100, 1, 15, pct),
    P('dens', 'Reflection density', 0, 100, 1, 70, pct),
    { kind: 'sel', id: 'shape', label: 'Transition', options: SHAPES, def: 'ease' },
    P('mix', 'Room / dry', 0, 100, 1, 50, pct),
  ],
  summary: (v) => [`size ${num(v, 's0').toFixed(2)} → ${num(v, 's1').toFixed(2)}`, `reverb ${secs(num(v, 't0'))} → ${secs(num(v, 't1'))}`, `absorption ${pct(num(v, 'a0'))} → ${pct(num(v, 'a1'))}, ${str(v, 'shape')}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), shape = str(v, 'shape');
    const L = (k0: string, k1: string, u: number) => num(v, k0) + (num(v, k1) - num(v, k0)) * shapeAt(shape, u);
    const total = len + Math.round(Math.max(num(v, 't0'), num(v, 't1')) * 1.1 * sr);
    const wet = roomFDN(src, sr, total, (n) => { const u = Math.min(1, n / len); return { size: L('s0', 's1', u), t60: L('t0', 't1', u), absorb: L('a0', 'a1', u) / 100, density: num(v, 'dens') / 100 }; });
    matchLevel(wet, src);
    const o = blend(src, wet, num(v, 'mix') / 100);
    fadeEdges(o, sr, 0.5, 30);
    return { ch: o, sr };
  },
};

// ---------------------------------------------------------------- F3 Boundary collapse

const boundaryCollapse: ModuleDef = {
  id: 'recipe-boundary-collapse',
  tab: 'recipes',
  name: 'Boundary collapse',
  blurb: 'the line between the sound and its reflections dissolves',
  about: 'At first you hear a clear source and its distinct reflections. As the sound goes on the reflections multiply and blur, and the source itself is smeared into them, until there is no telling the sound from its room: the boundary between them has collapsed.',
  recipe: {
    family: FAM, category: 'spatial / acoustic (direct/reflected recombination, diffusion)', version: 1, stochastic: false,
    dsp: 'Collapse c(u) from the start point to the end along the transition shape. Direct path: an all-pass cascade (6 stages, 1–13 ms) whose coefficient rises with c·diffusion, smearing the source’s transients into a wash. Early reflections: 12 taps (8–120 ms, decreasing gains, alternating sides) whose number in use grows with c·density. Late: the FDN with T60 = decay and density following c. Mix: direct · (1 − c·(1 − ratio)) + reflections · (0.3 + 0.7·c), so by the end the direct share is the end ratio. Matched to the input loudness.',
    limits: 'An algorithmic space; on very dry, close sources the blur is obvious and artificial, on sources already in a room it reads as the room swallowing the sound.',
  },
  params: [
    P('ratio', 'Direct sound left at the end', 0, 100, 1, 10, pct),
    P('dens', 'Reflection density', 0, 100, 1, 80, pct),
    P('diff', 'Diffusion of the source', 0, 100, 1, 75, pct),
    P('decay', 'Decay', 0.2, 12, 0.05, 2.5, secs),
    P('start', 'Collapse begins at', 0, 90, 1, 10, pct),
    { kind: 'sel', id: 'shape', label: 'Transition', options: SHAPES, def: 'ease' },
  ],
  summary: (v) => [`direct left ${pct(num(v, 'ratio'))}`, `density ${pct(num(v, 'dens'))}, diffusion ${pct(num(v, 'diff'))}`, `decay ${secs(num(v, 'decay'))}, from ${pct(num(v, 'start'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), shape = str(v, 'shape');
    const ratio = num(v, 'ratio') / 100, dens = num(v, 'dens') / 100, diff = num(v, 'diff') / 100, T60 = num(v, 'decay'), st = num(v, 'start') / 100;
    const total = len + Math.round(T60 * 1.1 * sr);
    const cAt = (n: number) => { const u = Math.min(1, n / len); return u <= st ? 0 : shapeAt(shape, (u - st) / (1 - st)); };
    const late = roomFDN(src, sr, total, (n) => ({ size: 1, t60: T60, absorb: 0.4, density: 0.3 + 0.7 * cAt(n) * dens }));
    const taps = Array.from({ length: 12 }, (_, i) => ({ d: Math.round((0.008 + 0.112 * Math.pow(i / 11, 1.3)) * sr), g: 0.7 * Math.pow(0.82, i), side: i % 2 }));
    const out = src.map((d, c) => {
      const o = new Float32Array(total);
      // direct, smeared by all-passes whose coefficient follows the collapse
      const aps = [1.1, 2.3, 3.7, 5.3, 8.9, 13.1].map((m) => ({ b: new Float32Array(Math.round((m / 1000) * sr) + c * 3), p: 0 }));
      for (let n = 0; n < total; n++) {
        const cc = cAt(n), g = 0.7 * cc * diff;
        let x = n < len ? d[n] : 0;
        for (const q of aps) { const b = q.b[q.p], y = -g * x + b; q.b[q.p] = x + g * y; x = y; if (++q.p >= q.b.length) q.p = 0; }
        let er = 0;
        const nTaps = 3 + Math.round(9 * cc * dens);
        for (let i = 0; i < nTaps; i++) { const t = taps[i], j = n - t.d; if (j >= 0 && j < len) er += src[t.side === c ? c : 1 - c][j] * t.g; }
        o[n] = x * (1 - cc * (1 - ratio)) + (er * 0.6 + late[c][n] * 0.5) * (0.3 + 0.7 * cc);
      }
      return o;
    });
    matchLevel(out, src);
    fadeEdges(out, sr, 0.5, 30);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- F4 Acoustic displacement

type Boundary = 'open' | 'tube' | 'cavity' | 'membrane';
const PATHS: Record<string, Boundary[]> = {
  through: ['open', 'tube', 'cavity', 'open'],
  buried: ['open', 'membrane', 'cavity', 'membrane'],
  escape: ['cavity', 'tube', 'membrane', 'open'],
  swallowed: ['open', 'tube', 'tube', 'cavity'],
};

const displacement: ModuleDef = {
  id: 'recipe-displacement',
  tab: 'recipes',
  name: 'Acoustic displacement',
  blurb: 'the sound travels through tubes, cavities, membranes and openings',
  about: 'The sound seems to pass through a series of physical boundaries: down a tube, into a closed cavity, behind a membrane, out into the open, following the path you choose. Each boundary has its own acoustic signature (the tube’s odd harmonics, the cavity’s low boom, the membrane’s muffling), and the sound moves smoothly from one to the next.',
  recipe: {
    family: FAM, category: 'spatial / acoustic (changing acoustic models, filtering, resonance)', version: 1, stochastic: false,
    dsp: 'Four acoustic models computed on the whole sound: open (slight high-shelf by subtraction of a 300 Hz low-pass, stereo widened by mid/side × width); tube (closed tube: comb with negative feedback at half the tube period, giving odd harmonics of the tube frequency, damped by a low-pass); cavity (Helmholtz: resonant band-pass at the cavity frequency plus a 1 kHz low-pass, the source muffled under it); membrane (12 dB/oct low-pass at 600 Hz with a resonance at 1.6× the cavity frequency). The path is divided into equal stages, and neighbouring models are crossfaded (raised cosine) over the transition share of each stage. Matched to the input loudness.',
    limits: 'Simple filter models of each boundary, not physical simulations; a very short sound passes through all of them in an instant, so use the path on sounds of a few seconds or more.',
  },
  params: [
    { kind: 'sel', id: 'path', label: 'Path', options: [{ value: 'through', label: 'open → tube → cavity → open' }, { value: 'buried', label: 'open → membrane → cavity → membrane' }, { value: 'escape', label: 'cavity → tube → membrane → open' }, { value: 'swallowed', label: 'open → tube → tube → cavity' }], def: 'through' },
    P('tube', 'Tube frequency', 40, 2000, 1, 220, hz),
    P('cav', 'Cavity frequency', 30, 800, 1, 120, hz),
    P('res', 'Resonance', 0, 100, 1, 60, pct),
    P('damp', 'Damping', 0, 100, 1, 40, pct),
    P('width', 'Width in the open', 0, 200, 1, 140, pct),
    P('trans', 'Transitions', 5, 100, 1, 50, pct),
  ],
  summary: (v) => [`path: ${str(v, 'path')}`, `tube ${hz(num(v, 'tube'))}, cavity ${hz(num(v, 'cav'))}`, `resonance ${pct(num(v, 'res'))}, transitions ${pct(num(v, 'trans'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const path = PATHS[str(v, 'path')] ?? PATHS.through;
    const fT = num(v, 'tube'), fC = num(v, 'cav'), res = num(v, 'res') / 100, damp = num(v, 'damp') / 100, width = num(v, 'width') / 100, trans = num(v, 'trans') / 100;
    const model = (b: Boundary): Float32Array[] => {
      if (b === 'open') {
        const m = new Float32Array(len), s = new Float32Array(len);
        for (let i = 0; i < len; i++) { m[i] = 0.5 * (src[0][i] + src[1][i]); s[i] = 0.5 * (src[0][i] - src[1][i]) * width; }
        const lows = svf(m, sr, 300, 0.7, 'lp');
        for (let i = 0; i < len; i++) m[i] += (m[i] - lows[i]) * 0.3;
        return [m.map((x, i) => x + s[i]), m.map((x, i) => x - s[i])];
      }
      if (b === 'tube') {
        const D = Math.max(2, Math.round(sr / fT / 2)), g = -(0.5 + 0.45 * res);
        return src.map((d) => { const o = new Float32Array(len), buf = new Float32Array(D); let w = 0, lp = 0; const k = 1 - Math.exp((-2 * Math.PI * (9000 * Math.pow(0.15, damp))) / sr); for (let i = 0; i < len; i++) { const y = d[i] + g * buf[w]; lp += k * (y - lp); buf[w] = lp; w = (w + 1) % D; o[i] = y * 0.6; } return o; });
      }
      if (b === 'cavity') return src.map((d) => { const bp = svf(d, sr, fC, 2 + res * 18, 'bp'), lp = svf(d, sr, 1000 * (1 - 0.6 * damp), 0.7, 'lp'); return bp.map((x, i) => x * (1 + res * 2) + lp[i] * 0.5); });
      return src.map((d) => { const lp = svf(svf(d, sr, 600 * (1 - 0.5 * damp), 0.7, 'lp'), sr, 600 * (1 - 0.5 * damp), 0.7, 'lp'), bp = svf(d, sr, fC * 1.6, 3 + res * 10, 'bp'); return lp.map((x, i) => x + bp[i] * res * 0.6); });
    };
    const ys = path.map(model);
    const stages = path.length, out = [new Float32Array(len), new Float32Array(len)];
    for (let i = 0; i < len; i++) {
      const u = (i / len) * stages, k = Math.min(stages - 1, Math.floor(u)), f = u - k;
      // crossfade into the next stage over the last `trans` share of this one
      const x = k < stages - 1 && f > 1 - trans ? (f - (1 - trans)) / trans : 0, w = 0.5 - 0.5 * Math.cos(Math.PI * x);
      for (let c = 0; c < 2; c++) out[c][i] = ys[k][c][i] * (1 - w) + (k < stages - 1 ? ys[k + 1][c][i] * w : 0);
    }
    matchLevel(out, src);
    fadeEdges(out, sr, 1, 15);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- F5 Distance without movement

const distance: ModuleDef = {
  id: 'recipe-distance',
  tab: 'recipes',
  name: 'Distance without movement',
  blurb: 'the sound moves away (or closer) without getting quieter',
  about: 'Changes how far away the sound seems, from a start distance to an end distance, through everything except loudness: the sharpness of its attacks, its high-frequency detail, the ratio of early reflections and the diffuse room all move together as a distance model, while the overall level is held steady. The ear hears distance, not a fade.',
  recipe: {
    family: FAM, category: 'spatial / acoustic (coordinated distance model, level-compensated)', version: 1, stochastic: false,
    dsp: 'Distance d(u) from start to end along the sound (0 = touching, 1 = far). Per sample: transients softened by 1 − softening·d·transientness; high-frequency loss through a low-pass at 18 kHz·(hf loss)^d (two one-pole stages); early reflections (8 taps 5–60 ms, density growing with d) at early·d; diffuse late field from an FDN (T60 = 0.4 + 2.5·diffusion) at diffusion·d²; direct at 1 − 0.8·d. Then level compensation: a 300 ms RMS of the result is steered toward a 300 ms RMS of the input (gain smoothed over 200 ms, ±18 dB), scaled by the keep-loudness amount.',
    limits: 'Loudness is held by measurement, so pumping can be heard on very dynamic sources; lower the compensation if it does. An algorithmic space, the same for all distances.',
  },
  params: [
    P('d0', 'Distance at the start', 0, 100, 1, 5, pct),
    P('d1', 'Distance at the end', 0, 100, 1, 90, pct),
    P('hf', 'High-frequency loss', 0, 100, 1, 70, pct),
    P('er', 'Early reflections', 0, 100, 1, 60, pct),
    P('diff', 'Diffusion', 0, 100, 1, 60, pct),
    P('soft', 'Transient softening', 0, 100, 1, 70, pct),
    P('keep', 'Keep the loudness', 0, 100, 1, 100, pct),
  ],
  summary: (v) => [`distance ${pct(num(v, 'd0'))} → ${pct(num(v, 'd1'))}`, `hf loss ${pct(num(v, 'hf'))}, reflections ${pct(num(v, 'er'))}`, `diffusion ${pct(num(v, 'diff'))}, loudness kept ${pct(num(v, 'keep'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), mono = monoOf(a.ch);
    const d0 = num(v, 'd0') / 100, d1 = num(v, 'd1') / 100, hf = 1 - (num(v, 'hf') / 100) * 0.97, er = num(v, 'er') / 100, diff = num(v, 'diff') / 100;
    const soft = num(v, 'soft') / 100, keep = num(v, 'keep') / 100;
    const dAt = (n: number) => d0 + (d1 - d0) * Math.min(1, n / len);
    const tr = transientness(mono, sr, 20);
    const T60 = 0.4 + 2.5 * diff, total = len + Math.round(T60 * sr * (Math.max(d0, d1) > 0.3 ? 1 : 0.3));
    const late = roomFDN(src, sr, total, () => ({ size: 1, t60: T60, absorb: 0.5, density: 0.8 }));
    const taps = Array.from({ length: 8 }, (_, i) => ({ d: Math.round((0.005 + 0.055 * (i / 7)) * sr), g: 0.6 * Math.pow(0.8, i) }));
    const inEnv = envFollow(mono, sr, 300, 300);
    const out = src.map((dch, c) => {
      const o = new Float32Array(total);
      let l1 = 0, l2 = 0;
      for (let n = 0; n < total; n++) {
        const d = dAt(n), x0 = n < len ? dch[n] * (1 - soft * d * tr[n]) : 0;
        const k = 1 - Math.exp((-2 * Math.PI * Math.max(200, 18000 * Math.pow(hf, d))) / sr);
        l1 += k * (x0 - l1); l2 += k * (l1 - l2);
        let e = 0;
        const nt = 2 + Math.round(6 * d);
        for (let i = 0; i < nt; i++) { const j = n - taps[i].d; if (j >= 0 && j < len) e += src[(i + c) & 1][j] * taps[i].g; }
        o[n] = l2 * (1 - 0.8 * d) + e * er * d + late[c][n] * 0.35 * diff * d * d;
      }
      return o;
    });
    if (keep > 0) {
      const oEnv = envFollow(monoOf(out), sr, 300, 300);
      const ks = 1 - Math.exp(-1 / (0.2 * sr));
      let g = 1;
      for (let n = 0; n < total; n++) {
        const want = n < len && oEnv[n] > 1e-6 ? Math.min(7.9, Math.max(0.126, inEnv[n] / oEnv[n])) : g;
        g += ks * (want - g);
        const gg = 1 + (g - 1) * keep;
        out[0][n] *= gg; out[1][n] *= gg;
      }
    }
    matchLevel(out, src);
    fadeEdges(out, sr, 0.5, 30);
    return { ch: out, sr };
  },
};

export const RECIPES_F: ModuleDef[] = [roomMutation, boundaryCollapse, displacement, distance];

