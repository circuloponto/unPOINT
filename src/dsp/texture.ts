import { fftC } from './stft';
import type { Audio } from './types';
import { clamp, rng } from './util';

/**
 * Texture engine (Nystrom-style). A texture is made of streams. A texton stream scatters short sound
 * atoms in time, frequency and space; a filament stream is a set of sustained lines. The plan (events and
 * lines) is computed first so the screen can draw exactly what will be rendered.
 */

export type PropKind = 'fixed' | 'intermittent' | 'switching' | 'gradual' | 'oscillating' | 'fluctuating' | 'patterned' | 'scattered';
export type SpectrumKind = 'stratified' | 'overlapped' | 'dispersed';
export type SpaceKind = 'parallel' | 'peripheral' | 'free';
export type StateId = 'projective' | 'orbital' | 'entitative' | 'fluid' | 'coagulated' | 'vaporous';
export type Growth = 'steady' | 'dilating' | 'contracting';
export type Motion = 'still' | 'flow' | 'turbulent' | 'morph';
export type Forming = 'none' | 'deform' | 'coalesce' | 'transform';

export interface Stream {
  id: string;
  name: string;
  kind: 'texton' | 'filament';
  prop: PropKind;
  curve: 'curved' | 'angular';
  density: number;
  entropy: number;
  periodicity: number;
  deviation: number;
  spectrum: SpectrumKind;
  width: number; // 0 narrow .. 1 wide
  bias: number; // -1 down .. 1 up
  space: SpaceKind;
  /** 0 sharp .. 1 soft */
  definition: number;
  durMs: number;
  glideCents: number;
  heightHz: number;
  level: number; // 0..1
}

export interface TextureProject {
  name: string;
  seconds: number;
  state: StateId;
  entropy: number;
  streams: Stream[];
  selected: string;
  shared: boolean;
  perturbSpeed: number;
  perturbAmount: number;
  growth: Growth;
  motion: Motion;
  forming: Forming;
  formAmount: number;
  coalesceSec: number;
  sourceId: string;
  seed: number;
}

export const STATES: { id: StateId; label: string; hint: string; density: number; dur: number; entropy: number; width: number; soft: number }[] = [
  { id: 'projective', label: 'Projective', hint: 'fixed, focused', density: 0.7, dur: 0.8, entropy: -0.25, width: 0.6, soft: -0.25 },
  { id: 'orbital', label: 'Orbital', hint: 'cyclic, ordered', density: 1, dur: 1, entropy: -0.1, width: 0.8, soft: 0 },
  { id: 'entitative', label: 'Entitative', hint: 'moves like a swarm', density: 1.2, dur: 1, entropy: 0.1, width: 0.45, soft: 0 },
  { id: 'fluid', label: 'Fluid', hint: 'liquid wash', density: 1, dur: 1.3, entropy: 0.1, width: 1, soft: 0.2 },
  { id: 'coagulated', label: 'Coagulated', hint: 'thick, solidifying', density: 2.2, dur: 1.8, entropy: 0, width: 0.7, soft: 0.1 },
  { id: 'vaporous', label: 'Vaporous', hint: 'smooth or transparent', density: 0.6, dur: 1.6, entropy: 0.2, width: 1.4, soft: 0.5 },
];

export const PROPS: { id: PropKind; label: string }[] = [
  { id: 'fixed', label: 'Fixed' }, { id: 'intermittent', label: 'Intermittent' }, { id: 'switching', label: 'Switching' }, { id: 'gradual', label: 'Gradual' },
  { id: 'oscillating', label: 'Oscillating' }, { id: 'fluctuating', label: 'Fluctuating' }, { id: 'patterned', label: 'Patterned' }, { id: 'scattered', label: 'Scattered' },
];

let counter = 0;
export const newStreamId = () => `s${Date.now().toString(36)}${counter++}`;

export function defaultStream(kind: 'texton' | 'filament', name?: string): Stream {
  return {
    id: newStreamId(),
    name: name ?? (kind === 'texton' ? 'textons' : 'filaments'),
    kind,
    prop: kind === 'texton' ? 'fluctuating' : 'oscillating',
    curve: 'curved',
    density: kind === 'texton' ? 160 : 300,
    entropy: 0.5,
    periodicity: 0.2,
    deviation: 0.35,
    spectrum: kind === 'texton' ? 'overlapped' : 'stratified',
    width: 0.45,
    bias: 0,
    space: 'free',
    definition: 0.2,
    durMs: kind === 'texton' ? 18 : 400,
    glideCents: 0,
    heightHz: kind === 'texton' ? 3000 : 900,
    level: 0.7,
  };
}

export function defaultTexture(): TextureProject {
  const a = defaultStream('texton', 'glass ticks');
  return {
    name: 'texture_01',
    seconds: 8,
    state: 'fluid',
    entropy: 0.56,
    streams: [a, { ...defaultStream('filament', 'bell partials'), heightHz: 700 }],
    selected: a.id,
    shared: true,
    perturbSpeed: 7,
    perturbAmount: 0.3,
    growth: 'steady',
    motion: 'morph',
    forming: 'none',
    formAmount: 0.6,
    coalesceSec: 4,
    sourceId: '',
    seed: 1,
  };
}

// ---------------------------------------------------------------- time shapes

/** relative intensity 0..1 of a propagation mode over [0, T]; random modes use `rand` */
export function makeShape(kind: PropKind, T: number, per: number, rand: () => number): (t: number) => number {
  const N = 400;
  const tab = new Float32Array(N + 1);
  if (kind === 'switching' || kind === 'scattered') {
    let t = 0;
    let hi = true;
    const on = kind === 'scattered' ? 0.35 : 1;
    const segs: [number, boolean][] = [];
    while (t < T) {
      const len = (kind === 'scattered' ? 0.15 + rand() * 0.6 : 0.4 + rand() * 1.8) * (1.2 - per);
      segs.push([t + len, hi]);
      t += len;
      hi = kind === 'scattered' ? rand() < on : !hi;
    }
    let si = 0;
    for (let i = 0; i <= N; i++) {
      const tt = (i / N) * T;
      while (si < segs.length - 1 && tt > segs[si][0]) si++;
      tab[i] = segs[si][1] ? 1 : 0.08;
    }
  } else if (kind === 'fluctuating') {
    let a = rand();
    let b = rand();
    const step = Math.max(4, N / (T * (0.8 + per * 4)));
    let next = step;
    let t0 = 0;
    for (let i = 0; i <= N; i++) {
      if (i >= next) { a = b; b = rand(); t0 = next; next += step; }
      const f = (i - t0) / step;
      tab[i] = 0.15 + 0.85 * (a + (b - a) * f * f * (3 - 2 * f));
    }
  }
  return (t) => {
    const u = clamp(t / T, 0, 1);
    switch (kind) {
      case 'fixed': return 1;
      case 'intermittent': {
        const cycle = 1 / (0.3 + per * 3);
        return (t / cycle) % 1 < 0.5 ? 1 : 0.02;
      }
      case 'gradual': return 0.05 + 0.95 * u;
      case 'oscillating': return 0.55 + 0.45 * Math.sin(2 * Math.PI * (0.3 + per * 4) * t);
      case 'patterned': return 1;
      default: {
        const x = u * N;
        const i = Math.min(N - 1, Math.floor(x));
        return tab[i] + (tab[i + 1] - tab[i]) * (x - i);
      }
    }
  };
}

function smoothRandom(T: number, rate: number, rand: () => number, rough = 0): (t: number) => number {
  const step = Math.max(0.005, 1 / Math.max(0.05, rate));
  const n = Math.ceil(T / step) + 3;
  const a = Array.from({ length: n }, () => rand() * 2 - 1);
  const b = Array.from({ length: n * 4 }, () => rand() * 2 - 1);
  return (t) => {
    const x = t / step;
    const i = Math.floor(x);
    const f = x - i;
    const s = f * f * (3 - 2 * f);
    let v = a[Math.min(n - 1, i)] * (1 - s) + a[Math.min(n - 1, i + 1)] * s;
    if (rough > 0) {
      const y = (t / step) * 4;
      const j = Math.floor(y);
      const g = y - j;
      v = v * (1 - rough) + rough * (b[Math.min(b.length - 1, j)] * (1 - g) + b[Math.min(b.length - 1, j + 1)] * g);
    }
    return v;
  };
}

// ---------------------------------------------------------------- plan

export interface TEvent {
  t: number; // seconds
  f: number; // Hz at start
  dur: number; // seconds
  glide: number; // cents over the event
  amp: number;
  /** azimuth in radians, 0 = front, + = right */
  theta: number;
  /** 0 centre .. 1 far */
  r: number;
  stream: number;
  def: number;
  curve: 'curved' | 'angular';
}
export interface Line {
  stream: number;
  f: number;
  theta: number;
  r: number;
  /** control-rate (100/s) amplitude and drift (cents) */
  amp: Float32Array;
  drift: Float32Array;
}
export interface Plan {
  events: TEvent[];
  lines: Line[];
  seconds: number;
  total: number;
}

export const CTRL = 100;
const MAX_EVENTS = 80000;

export function partialsOf(a: Audio, count: number): number[] {
  const N = 16384;
  const n = Math.min(a.ch[0].length, a.sr * 12);
  const mono = new Float32Array(n);
  for (const d of a.ch) for (let i = 0; i < n; i++) mono[i] += d[i] / a.ch.length;
  const K = N / 2;
  const acc = new Float64Array(K);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const frames = Math.max(1, Math.min(48, Math.floor((n - N) / (N / 2)) + 1));
  for (let f = 0; f < frames; f++) {
    const start = n > N ? Math.floor((f * (n - N)) / Math.max(1, frames - 1)) : 0;
    for (let i = 0; i < N; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
      re[i] = start + i < n ? mono[start + i] * w : 0;
      im[i] = 0;
    }
    fftC(re, im, false);
    for (let k = 0; k < K; k++) acc[k] += re[k] * re[k] + im[k] * im[k];
  }
  const lo = Math.floor((40 / a.sr) * N);
  const hi = Math.min(K - 2, Math.floor((12000 / a.sr) * N));
  const peaks: { k: number; p: number }[] = [];
  for (let k = Math.max(2, lo); k < hi; k++) if (acc[k] > acc[k - 1] && acc[k] >= acc[k + 1] && acc[k] > acc[k - 2] && acc[k] > acc[k + 2]) peaks.push({ k, p: acc[k] });
  peaks.sort((x, y) => y.p - x.p);
  const out: number[] = [];
  for (const p of peaks) {
    const f = (p.k / N) * a.sr;
    if (out.every((g) => Math.abs(Math.log2(g / f)) > 0.04)) out.push(f);
    if (out.length >= count) break;
  }
  return out.sort((x, y) => x - y);
}

export function planTexture(p: TextureProject, partials: number[] | null): Plan {
  const rand = rng(p.seed * 7907 + 13);
  const T = p.seconds;
  const st = STATES.find((s) => s.id === p.state)!;
  const pert = smoothRandom(T, p.perturbSpeed, rng(p.seed * 31 + 5), 0);
  const rough = smoothRandom(T, p.perturbSpeed * 3, rng(p.seed * 31 + 9), 0);
  const shared = (t: number) => {
    if (!p.shared || p.motion === 'still') return 1;
    const u = t / T;
    const ro = p.motion === 'turbulent' ? 0.8 : p.motion === 'morph' ? u : 0;
    const v = pert(t) * (1 - ro) + rough(t) * ro;
    const growth = p.growth === 'dilating' ? 0.4 + 1.2 * u : p.growth === 'contracting' ? 1.6 - 1.2 * u : 1;
    return clamp(growth * (1 + p.perturbAmount * 2 * v), 0.05, 3);
  };
  const growthOnly = (t: number) => (p.growth === 'dilating' ? 0.4 + 1.2 * (t / T) : p.growth === 'contracting' ? 1.6 - 1.2 * (t / T) : 1);
  const events: TEvent[] = [];
  const lines: Line[] = [];
  const ent = 0.4 + 1.2 * p.entropy;

  p.streams.forEach((s, si) => {
    const entropy = clamp(s.entropy * ent + st.entropy, 0, 1);
    const dev = clamp(s.deviation * ent, 0, 1);
    const width = clamp(s.width * st.width, 0.02, 1.6);
    const def = clamp(s.definition + st.soft, 0, 1);
    const shape = makeShape(s.prop, T, s.periodicity, rng(p.seed * 101 + si * 17));
    const gain = p.shared ? shared : growthOnly;

    // frequency picker
    const strata = 6;
    const pick = (): number => {
      const W = 0.3 + width * 4; // octaves of spread
      let x: number;
      if (s.spectrum === 'stratified') {
        const k = Math.floor(rand() * strata);
        x = ((k + 0.5) / strata - 0.5) * W + (rand() - 0.5) * (W / strata) * 0.3;
      } else if (s.spectrum === 'overlapped') x = (rand() + rand() - 1) * W * 0.5;
      else x = (rand() * 2 - 1) * W;
      x += s.bias * W * 0.3;
      let f = s.heightHz * Math.pow(2, x);
      if (partials && partials.length) {
        let best = partials[0];
        for (const q of partials) if (Math.abs(Math.log2(q / f)) < Math.abs(Math.log2(best / f))) best = q;
        f = best;
      }
      return clamp(f, 40, 18000);
    };
    // space
    const n = p.streams.length;
    const place = (): { theta: number; r: number } => {
      if (s.space === 'parallel') return { theta: ((si - (n - 1) / 2) / Math.max(1, n)) * Math.PI * 0.8, r: 0.5 };
      if (s.space === 'peripheral') return { theta: (rand() * 2 - 1) * Math.PI, r: 0.85 + rand() * 0.15 };
      return { theta: (rand() * 2 - 1) * Math.PI, r: Math.sqrt(rand()) };
    };

    if (s.kind === 'filament') {
      const K = clamp(Math.round(s.density / 50), 1, 16);
      const len = Math.ceil(T * CTRL) + 1;
      for (let k = 0; k < K; k++) {
        const f = s.spectrum === 'stratified'
          ? clamp(s.heightHz * Math.pow(2, ((k + 0.5) / K - 0.5) * (0.3 + width * 4) + s.bias * 0.3), 40, 18000)
          : pick();
        const pos = place();
        const amp = new Float32Array(len);
        const drift = new Float32Array(len);
        const lrand = rng(p.seed * 997 + si * 131 + k * 17);
        const lshape = makeShape(s.prop === 'fixed' || s.prop === 'patterned' ? 'fixed' : s.prop, T, s.periodicity, lrand);
        const wander = smoothRandom(T, 0.3 + dev * 3, lrand, 0);
        const phaseOffset = lrand() * 3;
        for (let i = 0; i < len; i++) {
          const t = i / CTRL;
          const shaped = s.prop === 'oscillating' ? 0.55 + 0.45 * Math.sin(2 * Math.PI * ((0.3 + s.periodicity * 4) * t + phaseOffset)) : lshape(t + phaseOffset);
          amp[i] = shaped * gain(t) * s.level * 0.35;
          drift[i] = wander(t) * dev * 60;
        }
        lines.push({ stream: si, f: f * (partials ? 1 : 1), theta: pos.theta, r: pos.r, amp, drift });
      }
      return;
    }

    // textons
    const D = clamp(s.density * st.density, 0.2, 1500);
    const cycleM = 2 + Math.round(s.periodicity * 6);
    const pattern = Array.from({ length: cycleM }, () => rand());
    pattern.sort((x, y) => x - y);
    let t = 0;
    let produced = 0;
    let cycleIdx = 0;
    const emit = (tt: number) => {
      if (tt >= T || events.length >= MAX_EVENTS) return;
      const pos = place();
      const durMs = s.durMs * st.dur * (1 + (rand() * 2 - 1) * dev * 0.6);
      events.push({
        t: tt, f: pick(), dur: Math.max(0.0015, durMs / 1000), glide: s.glideCents * (0.5 + rand()), amp: s.level * (0.3 + 0.7 * rand() * (1 - dev * 0.5)) * gain(tt),
        theta: pos.theta, r: pos.r, stream: si, def, curve: s.curve,
      });
      produced++;
    };
    if (s.prop === 'patterned') {
      const cycle = cycleM / D;
      while (t < T && events.length < MAX_EVENTS) {
        for (let k = 0; k < cycleM; k++) {
          const jit = (rand() * 2 - 1) * dev * (cycle / cycleM) * 0.8;
          emit(cycleIdx * cycle + pattern[k] * cycle + jit);
        }
        cycleIdx++;
        t = cycleIdx * cycle;
      }
    } else {
      while (t < T && events.length < MAX_EVENTS) {
        const lam = Math.max(0.05, D * shape(t) * gain(t));
        const u = Math.max(1e-6, rand());
        t += (1 / lam) * ((1 - entropy) + entropy * -Math.log(u));
        emit(t);
      }
    }
    void produced;
  });

  events.sort((a, b) => a.t - b.t);

  // ----- forming
  let total = T;
  if (p.forming === 'coalesce') {
    const C = Math.min(p.coalesceSec, T);
    const t0 = T - C;
    const win = events.filter((e) => e.t >= t0);
    const fs = win.map((e) => e.f).sort((a, b) => a - b);
    const fc = fs.length ? fs[fs.length >> 1] : 1000;
    for (const e of win) {
      const k = Math.pow((e.t - t0) / C, 2) * p.formAmount;
      e.t = e.t + (T - e.t) * k;
      e.f = e.f * Math.pow(fc / e.f, k);
      e.dur *= 1 + 3 * k;
      e.amp *= 1 + k;
      e.theta *= 1 - k;
      e.r *= 1 - k * 0.8;
    }
    events.sort((a, b) => a.t - b.t);
    total = T + 0.6;
  } else if (p.forming === 'deform') {
    for (const e of events) {
      e.t = clamp(e.t + p.formAmount * 0.12 * T * Math.sin((2 * Math.PI * e.t) / (T * 0.7)), 0, T - 0.001);
      e.f = clamp(e.f * Math.pow(2, p.formAmount * 1.2 * (e.t / T - 0.5)), 40, 18000);
    }
    events.sort((a, b) => a.t - b.t);
  } else if (p.forming === 'transform') {
    for (const e of events) {
      const u = e.t / T;
      e.def = clamp(e.def + p.formAmount * u, 0, 1);
      e.f = clamp(e.f * Math.pow(2, (p.formAmount * 12 * u) / 12 * 2), 40, 18000);
      e.dur *= 1 + p.formAmount * u * 2;
    }
  }
  return { events, lines, seconds: T, total };
}

// ---------------------------------------------------------------- render

export function renderPlan(plan: Plan, sr: number, seed: number): Audio {
  const n = Math.ceil(plan.total * sr) + Math.round(sr * 0.5);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rand = rng(seed * 4093 + 1);
  const place = (theta: number, r: number, amp: number, i: number, x: number) => {
    const pan = Math.sin(theta);
    const a = ((pan + 1) * Math.PI) / 4;
    const g = amp / (1 + 1.5 * r);
    L[i] += x * Math.cos(a) * g;
    R[i] += x * Math.sin(a) * g;
  };

  for (const e of plan.events) {
    const start = Math.floor(e.t * sr);
    const len = Math.max(8, Math.floor(e.dur * sr));
    const att = 0.02 + 0.45 * e.def;
    const k0 = (2 * Math.PI * e.f) / sr;
    const glide = Math.pow(2, e.glide / 1200);
    let ph = rand() * 2 * Math.PI;
    const clickLen = Math.floor(sr * 0.0015);
    const click = (1 - e.def) * 0.5;
    for (let j = 0; j < len && start + j < n; j++) {
      const u = j / len;
      const fm = Math.pow(glide, u);
      ph += k0 * fm;
      let env: number;
      if (e.curve === 'curved') env = u < att ? Math.sin((Math.PI * u) / (2 * att)) : Math.exp((-(u - att) / (1 - att)) * (3.5 - 2.5 * e.def));
      else env = u < att ? u / att : (1 - u) / (1 - att);
      let x = Math.sin(ph) * env;
      if (j < clickLen && click > 0) x += (rand() * 2 - 1) * click * (1 - j / clickLen);
      place(e.theta, e.r, e.amp, start + j, x);
    }
  }
  for (const ln of plan.lines) {
    let ph = rand() * 2 * Math.PI;
    for (let i = 0; i < n; i++) {
      const c = Math.min(ln.amp.length - 2, (i / sr) * CTRL);
      const c0 = Math.floor(c);
      const f = c - c0;
      if (c0 >= ln.amp.length - 2 && i / sr > plan.seconds) break;
      const amp = ln.amp[c0] * (1 - f) + ln.amp[c0 + 1] * f;
      const dr = ln.drift[c0] * (1 - f) + ln.drift[c0 + 1] * f;
      ph += (2 * Math.PI * ln.f * Math.pow(2, dr / 1200)) / sr;
      // short fades at the ends so the line does not click
      const edge = Math.min(1, i / (sr * 0.03), Math.max(0, (plan.seconds - i / sr) / 0.05));
      place(ln.theta, ln.r, amp * edge, i, Math.sin(ph));
    }
  }
  let peak = 1e-9;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const g = 0.8 / peak;
  for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
  // gentle end fade
  const fade = Math.min(n, Math.floor(sr * 0.05));
  for (let i = 0; i < fade; i++) { const w = i / fade; L[n - 1 - i] *= w; R[n - 1 - i] *= w; }
  return { ch: [L, R], sr };
}
