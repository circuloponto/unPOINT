/** Recipes, family B · Physical deformation: Compression collapse, Gravitational distortion, Membrane. (Fracture and Elastic deformation are elsewhere.) */
import type { ModuleDef } from './types';
import { rng } from './util';
import {
  P, SEED, blend, dbf, envFollow, fadeEdges, hz, matchLevel, monoOf, num, onsets, pct, peak, readAt, resonatorBank,
  secs, splitBands, stereoOf,
} from './recipeKit';

const FAM = 'B · Physical deformation';

// ---------------------------------------------------------------- B2 Compression collapse

const compressionCollapse: ModuleDef = {
  id: 'recipe-compression-collapse',
  tab: 'recipes',
  name: 'Compression collapse',
  blurb: 'squeezes the events together until they collide into a dense mass',
  about: 'Finds the events in the sound and pulls their start times together, as if time were being crushed, while each event keeps its own length, so they pile on top of each other and collide. Their attacks can be emphasised and the pile driven into saturation: many events become one dense transient mass.',
  recipe: {
    family: FAM, category: 'transient / event (onset compression + summation + waveshaping)', version: 1, stochastic: true,
    dsp: 'Onsets from the rise of log energy (as Fracture). Each event (onset to next onset, cut to the event length share) keeps its waveform; its start moves from t to t / ratio (or is scaled to fit the target duration). Density adds copies of every event with small seeded offsets (up to ±15 ms). Transient emphasis: the first 8 ms of each event × (1 + emphasis·3), decaying. The sum is driven through tanh with the saturation drive, a 3 ms fade on every event edge, then matched to the input loudness.',
    limits: 'Needs events: a smooth sustained sound has one or two onsets and simply overlaps itself. Very high ratios turn everything into one hit, and saturation then dominates.',
  },
  params: [
    P('ratio', 'Compression ratio', 1, 60, 0.5, 8, (v) => `${v.toFixed(1)}×`),
    P('dur', 'Output duration (0 = from the ratio)', 0, 30, 0.05, 0, (v) => (v > 0 ? secs(v) : 'from ratio')),
    P('keep', 'Event length kept', 5, 100, 1, 70, pct),
    P('dens', 'Event density (copies)', 1, 8, 1, 2, (v) => `${v}×`),
    P('emph', 'Transient emphasis', 0, 100, 1, 50, pct),
    P('sat', 'Saturation', 0, 30, 0.5, 9, dbf),
    P('sens', 'Event detection sensitivity', 0, 100, 1, 60, pct),
    SEED,
  ],
  summary: (v) => [`${num(v, 'ratio').toFixed(1)}× squeeze, ${num(v, 'dens')}× density`, `emphasis ${pct(num(v, 'emph'))}, saturation ${dbf(num(v, 'sat'))}`, `events kept ${pct(num(v, 'keep'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), mono = monoOf(a.ch);
    const on = onsets(mono, sr, num(v, 'sens') / 100, Math.round(0.02 * sr));
    on.push(len);
    const ratio = num(v, 'ratio'), keep = num(v, 'keep') / 100, dens = Math.round(num(v, 'dens')), emph = num(v, 'emph') / 100;
    const sat = Math.pow(10, num(v, 'sat') / 20), R = rng(Math.round(num(v, 'seed')) * 17 + 3);
    const lastOn = on[on.length - 2] || 1;
    const target = num(v, 'dur') > 0 ? num(v, 'dur') * sr : 0;
    const events = on.slice(0, -1).map((s0, i) => ({ s0, L: Math.max(16, Math.round((on[i + 1] - s0) * keep)) }));
    const scale = (t: number) => (target > 0 ? (t / lastOn) * Math.max(0, target - (events[events.length - 1]?.L ?? 0)) : t / ratio);
    const total = Math.max(...events.map((e) => Math.round(scale(e.s0)) + e.L)) + Math.round(0.02 * sr);
    const fade = Math.round(0.003 * sr), eL = Math.round(0.008 * sr);
    const out = [new Float32Array(total), new Float32Array(total)];
    for (const e of events) for (let k = 0; k < dens; k++) {
      const at = Math.max(0, Math.round(scale(e.s0) + (k ? (R() * 2 - 1) * 0.015 * sr : 0)));
      for (let c = 0; c < 2; c++) {
        const d = src[c], o = out[c];
        for (let i = 0; i < e.L && at + i < total && e.s0 + i < len; i++) {
          const f = Math.min(1, i / fade, (e.L - i) / fade);
          const boost = i < eL ? 1 + emph * 3 * (1 - i / eL) : 1;
          o[at + i] += d[e.s0 + i] * f * boost / Math.sqrt(dens);
        }
      }
    }
    const pk = Math.max(1e-9, peak(out));
    for (const o of out) for (let i = 0; i < total; i++) o[i] = Math.tanh((o[i] / pk) * sat) / Math.tanh(sat);
    matchLevel(out, src);
    fadeEdges(out, sr, 0.5, 15);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- B4 Gravitational distortion

const gravitational: ModuleDef = {
  id: 'recipe-gravitational',
  tab: 'recipes',
  name: 'Gravitational distortion',
  blurb: 'the lows sink and slow down while the highs grow unstable',
  about: 'Splits the sound into low, middle and high regions and gives each its own physics: the low region sinks in pitch and slows down as if pulled by gravity, the highs lose their footing and wobble unstably in pitch and level, and the middle stays where it is. The bands drift apart as the sound goes on.',
  recipe: {
    family: FAM, category: 'multiband (independent pitch/time/modulation trajectories)', version: 1, stochastic: true,
    dsp: 'Split into three bands with 4th-order low-passes and subtraction (they add back up exactly when untouched). Low band: read at a rate 2^(fall·c(u)/12), u = position 0→1, c(u) = u^curvature, so it falls in pitch and slows (tape-like, gets longer). High band: read at 2^(instability·j(t)/12) with j a seeded smoothed random walk at the modulation rate, and a tremolo from a second walk. Middle band untouched. Bands summed at their levels (output as long as the longest), matched to the input loudness.',
    limits: 'The crossover is not phase-perfect once the bands are moved: around the crossover frequencies the sound can thin or phase. The low band gets longer than the rest, so the end of the sound is low only.',
  },
  params: [
    P('x1', 'Low / middle crossover', 50, 2000, 1, 250, hz),
    P('x2', 'Middle / high crossover', 500, 12000, 10, 3000, hz),
    P('fall', 'Lows fall by', 0, 36, 0.5, 12, (v) => `${v.toFixed(1)} st`),
    P('curve', 'Fall curvature (1 = steady, more = later and faster)', 0.3, 5, 0.05, 2, (v) => v.toFixed(2)),
    P('inst', 'Highs instability', 0, 12, 0.1, 2.5, (v) => `±${v.toFixed(1)} st`),
    P('rate', 'Highs modulation rate', 0.2, 30, 0.1, 6, (v) => `${v.toFixed(1)} Hz`),
    P('lowL', 'Low level', -24, 12, 0.5, 2, dbf),
    P('midL', 'Middle level', -60, 12, 0.5, -3, dbf),
    P('highL', 'High level', -24, 12, 0.5, 0, dbf),
    SEED,
  ],
  summary: (v) => [`lows fall ${num(v, 'fall').toFixed(1)} st, curve ${num(v, 'curve').toFixed(2)}`, `highs ±${num(v, 'inst').toFixed(1)} st at ${num(v, 'rate').toFixed(1)} Hz`, `${hz(num(v, 'x1'))} / ${hz(num(v, 'x2'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const x1 = Math.min(num(v, 'x1'), num(v, 'x2') * 0.8), x2 = num(v, 'x2');
    const fall = num(v, 'fall'), curv = num(v, 'curve'), inst = num(v, 'inst'), rate = num(v, 'rate');
    const gL = Math.pow(10, num(v, 'lowL') / 20), gM = Math.pow(10, num(v, 'midL') / 20), gH = Math.pow(10, num(v, 'highL') / 20);
    const R = rng(Math.round(num(v, 'seed')) * 53 + 11);
    // the highs' wobble, shared by both channels
    const walk = (n: number) => { const o = new Float32Array(n); let w = 0, s = 0; const k = 1 - Math.exp((-2 * Math.PI * rate) / sr); for (let i = 0; i < n; i++) { if (i % 128 === 0) w = Math.max(-1, Math.min(1, w + (R() * 2 - 1) * 0.6)); s += k * (w - s); o[i] = s; } return o; };
    const jit = walk(len), trem = walk(len);
    // the low band's read positions: rate falls along the sound
    const lowPos: number[] = [];
    for (let p = 0; p < len - 1;) { lowPos.push(p); const u = p / len; p += Math.pow(2, (-fall * Math.pow(u, curv)) / 12); }
    const total = Math.max(len, lowPos.length);
    const out = src.map((d) => {
      const [lo, mid, hi] = splitBands(d, sr, [x1, x2]);
      const o = new Float32Array(total);
      for (let i = 0; i < lowPos.length; i++) o[i] += readAt(lo, lowPos[i]) * gL;
      for (let i = 0; i < len; i++) o[i] += mid[i] * gM;
      let p = 0;
      for (let i = 0; i < len; i++) { o[i] += readAt(hi, p) * gH * (1 + 0.5 * (inst / 12) * trem[i]); p += Math.pow(2, (inst * jit[i]) / 12); }
      return o;
    });
    matchLevel(out, src);
    fadeEdges(out, sr, 1, 20);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- B5 Membrane

/** zeros of the Bessel functions, relative to the first: the modes of a circular membrane (m, n) */
const MEMBRANE: { r: number; m: number }[] = [
  { r: 1, m: 0 }, { r: 1.594, m: 1 }, { r: 2.136, m: 2 }, { r: 2.296, m: 0 }, { r: 2.653, m: 3 }, { r: 2.918, m: 1 },
  { r: 3.156, m: 4 }, { r: 3.501, m: 2 }, { r: 3.6, m: 0 }, { r: 3.652, m: 5 }, { r: 4.06, m: 3 }, { r: 4.154, m: 6 },
  { r: 4.231, m: 1 }, { r: 4.601, m: 4 }, { r: 4.832, m: 2 }, { r: 4.903, m: 0 }, { r: 5.131, m: 5 }, { r: 5.412, m: 3 },
  { r: 5.582, m: 1 }, { r: 5.652, m: 6 }, { r: 6.06, m: 4 }, { r: 6.153, m: 2 }, { r: 6.209, m: 0 }, { r: 6.526, m: 5 },
];

const membrane: ModuleDef = {
  id: 'recipe-membrane',
  tab: 'recipes',
  name: 'Membrane',
  blurb: 'the sound strikes a stretched skin that rings and bends in pitch',
  about: 'The sound is used to strike a circular membrane, like a drum skin: its modes ring at the inharmonic spacing of a real membrane. Tension sets its pitch, damping how quickly it settles, and where it is struck which modes speak (the centre gives a round thud, the edge a ringing, complex tone). Loud strikes stretch the skin, so the pitch bends down as it settles, as on a tom.',
  recipe: {
    family: FAM, category: 'resonant / modal (circular membrane, nonlinear tension)', version: 1, stochastic: false,
    dsp: 'Modes at the ratios of the zeros of the Bessel functions (24 modes of an ideal circular membrane) × the base frequency set by tension. Strike position x (0 = centre, 1 = edge) weights mode (m, n) by |cos(π·x·m/2)|·(m = 0 ? (1 − 0.7x) : x^(0.5)) (a simple stand-in for the Bessel shape at that radius). T60 = decay · ratio^(−damping·1.2). Nonlinear tension: every mode’s frequency × (1 + bend·e(t)), e = the input’s envelope (2 ms attack, release = decay/3), normalised, so loud strikes start sharp and fall. Two-pole resonators driven by the sound, wet matched to the input loudness, then dry/wet.',
    limits: 'A model of an ideal membrane, not a measured drum: no air coupling or shell. On sustained sounds the skin is driven continuously and sounds more like a resonant filter than a drum.',
  },
  params: [
    P('f0', 'Tension (base pitch)', 30, 1200, 1, 110, hz),
    P('modes', 'Modes', 4, 24, 1, 16, (v) => `${v}`),
    P('decay', 'Ring time', 0.05, 8, 0.01, 0.9, secs),
    P('damp', 'Damping of high modes', 0, 100, 1, 50, pct),
    P('pos', 'Struck at (centre → edge)', 0, 100, 1, 35, pct),
    P('bend', 'Tension bend (loud = sharper)', 0, 100, 1, 30, pct),
    P('mix', 'Membrane / dry', 0, 100, 1, 80, pct),
  ],
  summary: (v) => [`tension ${hz(num(v, 'f0'))}, ${num(v, 'modes')} modes`, `ring ${secs(num(v, 'decay'))}, struck at ${pct(num(v, 'pos'))}`, `bend ${pct(num(v, 'bend'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), mono = monoOf(a.ch);
    const f0 = num(v, 'f0'), T60 = num(v, 'decay'), damp = num(v, 'damp') / 100, x = num(v, 'pos') / 100, bend = num(v, 'bend') / 100;
    const modes = MEMBRANE.slice(0, Math.round(num(v, 'modes'))).map((md, i) => {
      const w = Math.abs(Math.cos((Math.PI * x * md.m) / 2)) * (md.m === 0 ? 1 - 0.7 * x : Math.sqrt(Math.max(0.02, x)));
      return { f: f0 * md.r, t60: T60 * Math.pow(md.r, -damp * 1.2), a: w, pan: 0.5 + (i % 2 ? 0.15 : -0.15) * md.m / 3 };
    }).filter((m) => m.f < sr * 0.45 && m.a > 0.01);
    const env = envFollow(mono, sr, 2, (T60 * 1000) / 3), epk = Math.max(1e-9, peak([env]));
    const total = len + Math.round(T60 * 1.1 * sr);
    const wet = resonatorBank(src, sr, total, modes, (n) => 1 + bend * 0.25 * (n < len ? env[n] / epk : 0));
    matchLevel(wet, src);
    const o = blend(src, wet, num(v, 'mix') / 100);
    fadeEdges(o, sr, 0.5, 20);
    return { ch: o, sr };
  },
};

export const RECIPES_B: ModuleDef[] = [compressionCollapse, gravitational, membrane];
