/**
 * Form for Clatter: arcs (curves that move Clatter's settings over time) and meta structure (sections, returns).
 * Nothing here is random engine: it only changes the values Clatter's own random draws are made from.
 *
 * Every axis is a curve from 0 to 1. 0.5 leaves the user's own setting exactly as it is; 1 pushes it to its maximum
 * and 0 to its minimum, so a form never fights the settings, it moves them.
 */

export const AXES = [
  ['density', 'density', 'how often sounds are triggered (x1/3 to x3 the rate, at full intensity)'],
  ['register', 'register', 'width of the random transposition (x1/2 to x2)'],
  ['noise', 'noise', 'chance that a sound is noise processed (up to 60%)'],
  ['interrupt', 'interrupt', 'chance that a noise sound interrupts the others (up to 40%)'],
  ['space', 'space', 'reverb amount and how much distance shows (level, brightness, reverb)'],
  ['level', 'level', 'loudness of new sounds (-6 dB to +6 dB)'],
  ['grain', 'grain', 'length of the slices (x1/3 to x3)'],
  ['processing', 'processing', 'chance of an effect chain and of Transform processing'],
  ['recurrence', 'recurrence', 'how much sounds come back (Memory mode)'],
  ['journey', 'journey', 'above the middle: more of the sounds become journeys'],
  ['variation', 'variation', 'how widely the random ranges are drawn'],
] as const;

export type Axis = (typeof AXES)[number][0];
export type Axes = Record<Axis, number>;
export type Pt = [number, number];

export const AXIS_KEYS: Axis[] = AXES.map((a) => a[0]);
export const NEUTRAL: Axes = Object.fromEntries(AXIS_KEYS.map((k) => [k, 0.5])) as Axes;
export const axisColor = (k: Axis) => `hsl(${AXIS_KEYS.indexOf(k) * 33 + 10} 70% 62%)`;

export interface Section {
  name: string;
  secs: number;
  /** true: the section starts where it starts, with a jump; false: its start is tied to the previous section's end */
  cut: boolean;
  /** the archetype that last filled this section, and how strongly */
  arc: string;
  amp: number;
  /** per axis: breakpoints (position in the section 0..1, value 0..1), sorted, always with one at 0 and one at 1 */
  c: Record<Axis, Pt[]>;
}

export interface FormSpec {
  loop: boolean;
  /** how far the whole form may move the settings from the user's own: 1 = the full curves, less = gentler */
  intensity: number;
  sections: Section[];
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

const flat = (): Record<Axis, Pt[]> => Object.fromEntries(AXIS_KEYS.map((k) => [k, [[0, 0.5], [1, 0.5]] as Pt[]])) as Record<Axis, Pt[]>;

export const newSection = (name: string, secs: number): Section => ({ name, secs, cut: false, arc: '', amp: 1, c: flat() });

/** the starting point: one neutral section, so a form that has not been shaped changes nothing */
export const defaultSpec = (): FormSpec => ({ loop: true, intensity: 0.6, sections: [newSection('A', 180)] });

/** makes sure a spec that came from a preset or an old version is usable */
export function cleanSpec(v: unknown): FormSpec {
  const o = v as Partial<FormSpec> | null;
  if (!o || !Array.isArray(o.sections) || !o.sections.length) return defaultSpec();
  const sections: Section[] = o.sections.map((s, i) => {
    const c = flat();
    for (const k of AXIS_KEYS) {
      const p = (s as Section).c?.[k];
      if (Array.isArray(p) && p.length >= 2) {
        const pts = p.filter((q) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1])).map((q) => [clamp(q[0]), clamp(q[1])] as Pt).sort((a, b) => a[0] - b[0]);
        if (pts.length >= 2) { pts[0] = [0, pts[0][1]]; pts[pts.length - 1] = [1, pts[pts.length - 1][1]]; c[k] = pts; }
      }
    }
    return { name: String((s as Section).name || `S${i + 1}`), secs: Math.max(2, Number((s as Section).secs) || 30), cut: !!(s as Section).cut, arc: String((s as Section).arc ?? ''), amp: clamp(Number((s as Section).amp) || 1, 0, 1), c };
  });
  return { loop: o.loop !== false, intensity: clamp(Number(o.intensity ?? 0.6), 0.05, 1), sections };
}

export const totalSecs = (f: FormSpec) => f.sections.reduce((m, s) => m + s.secs, 0);

/** the value of a breakpoint curve at a position */
export function valueAt(p: Pt[], x: number): number {
  if (x <= p[0][0]) return p[0][1];
  for (let i = 1; i < p.length; i++) {
    if (x <= p[i][0]) {
      const [x0, y0] = p[i - 1];
      const [x1, y1] = p[i];
      return x1 > x0 ? y0 + ((y1 - y0) * (x - x0)) / (x1 - x0) : y1;
    }
  }
  return p[p.length - 1][1];
}

/** where the piece is at a time (seconds), and the value of every axis there */
export function axesAt(f: FormSpec, t: number): { axes: Axes; si: number; lt: number } {
  let start = 0;
  for (let i = 0; i < f.sections.length; i++) {
    const s = f.sections[i];
    if (t < start + s.secs || i === f.sections.length - 1) {
      const lt = clamp((t - start) / s.secs);
      const axes = { ...NEUTRAL };
      for (const k of AXIS_KEYS) axes[k] = clamp(0.5 + (valueAt(s.c[k], lt) - 0.5) * f.intensity);
      return { axes, si: i, lt };
    }
    start += s.secs;
  }
  return { axes: { ...NEUTRAL }, si: 0, lt: 0 };
}

/* ---------- applying the curves to Clatter's settings ---------- */

/** the settings the form moves (Clatter's own settings object has all of these) */
export interface Shapable {
  pitch: number;
  noisePct: number;
  intrPct: number;
  revMin: number;
  revMax: number;
  distAmt: number;
  sliceMin: number;
  sliceMax: number;
  fxChance: number;
  modChance: number;
  recur: number;
  vary: number;
  formLvl: number;
  formJourney: number;
}

/** a percentage: 0.5 keeps it, 1 takes it to 100, 0 to nothing */
const pct = (p: number, a: number, ceil = 100) => (a <= 0.5 ? p * (a / 0.5) : p + (Math.max(p, ceil) - p) * ((a - 0.5) / 0.5));
/** a multiplier: 0.5 keeps it, 1 multiplies by k, 0 divides by k */
const mul = (a: number, k: number) => Math.pow(k, 2 * a - 1);

export function shape<T extends Shapable>(l: T, a: Axes): T {
  const g = mul(a.grain, 3);
  return {
    ...l,
    pitch: Math.min(48, l.pitch * mul(a.register, 2)),
    // noise can rise to four times its own setting at most (and never past 60%): a little noise stays a little
    noisePct: l.noisePct >= 60 ? pct(l.noisePct, a.noise, 60) : pct(l.noisePct, a.noise, Math.min(60, l.noisePct * 4)),
    intrPct: pct(l.intrPct, a.interrupt, 40),
    revMin: pct(l.revMin, a.space, 80),
    revMax: pct(l.revMax, a.space, 90),
    distAmt: pct(l.distAmt, a.space, 90),
    // limits above 5 s (set for long durations) are not cut back to 5 s
    sliceMin: clamp(l.sliceMin * g, 10, Math.max(5000, l.sliceMin)),
    sliceMax: clamp(l.sliceMax * g, 10, Math.max(5000, l.sliceMax)),
    fxChance: pct(l.fxChance, a.processing, 70),
    modChance: pct(l.modChance, a.processing, 60),
    recur: pct(l.recur, a.recurrence),
    vary: pct(l.vary, a.variation),
    formLvl: Math.pow(10, ((2 * a.level - 1) * 6) / 20),
    formJourney: Math.max(0, (a.journey - 0.5) * 2) * 0.5,
  };
}

/** the trigger rate multiplier for the density axis */
export const densityFactor = (a: Axes | null) => (a ? mul(a.density, 3) : 1);

/* ---------- archetypes: an energy contour, and how each axis follows it ---------- */

const ramp = (x: number, a: number, b: number) => clamp((x - a) / (b - a));
const stairs = (x: number, n: number) => {
  const s = x * n;
  const i = Math.min(n - 1, Math.floor(s));
  const f = clamp((s - i - 0.7) / 0.3); // a short climb at the end of each step
  return (i + f) / n;
};

export const ARCHETYPES: { id: string; label: string; about: string; e: (x: number) => number }[] = [
  { id: 'arch', label: 'Arch', about: 'rises to a peak in the middle and falls back', e: (x) => Math.sin(Math.PI * x) },
  { id: 'swell', label: 'Swell', about: 'a steady rise from nothing to the maximum', e: (x) => x },
  { id: 'build', label: 'Build to rupture', about: 'accelerating accumulation, then the floor drops out at the end', e: (x) => (x < 0.93 ? Math.pow(x / 0.93, 2.2) : 0.08) },
  { id: 'dissolve', label: 'Dissolve', about: 'starts full and thins out to nothing', e: (x) => Math.pow(1 - x, 1.6) },
  { id: 'waves', label: 'Waves', about: 'three rounds of tension and release', e: (x) => 0.5 - 0.5 * Math.cos(2 * Math.PI * 3 * x) },
  { id: 'break', label: 'Stasis, then break', about: 'long flat calm, a sudden eruption, then it settles', e: (x) => (x < 0.68 ? 0.28 : x < 0.72 ? 0.28 + 0.72 * ramp(x, 0.68, 0.72) : 1 - 0.55 * ramp(x, 0.72, 1)) },
  { id: 'accum', label: 'Accumulation', about: 'layers are added in steps', e: (x) => stairs(x, 5) },
  { id: 'erode', label: 'Erosion', about: 'layers are taken away in steps', e: (x) => 1 - stairs(x, 5) },
];

/** how each axis follows the contour: gain (negative inverts it) and lag (where the axis answers later) */
const FOLLOW: Record<Axis, [number, number]> = {
  density: [0.8, 0],
  register: [0.6, 0.05],
  noise: [0.6, 0.1],
  interrupt: [0.5, 0.2],
  space: [-0.5, 0],
  level: [0.45, 0],
  grain: [-0.6, 0],
  processing: [0.6, 0.1],
  recurrence: [-0.4, 0],
  journey: [-0.4, 0],
  variation: [0.6, 0.05],
};

/** drops points that a straight line between their neighbours would reproduce within eps */
export function simplify(p: Pt[], eps: number): Pt[] {
  if (p.length < 3) return p;
  const keep = [p[0]];
  let a = 0;
  for (let i = 1; i < p.length - 1; i++) {
    const [x0, y0] = p[a];
    const [x2, y2] = p[i + 1];
    let ok = true;
    for (let j = a + 1; j <= i; j++) {
      const t = (p[j][0] - x0) / (x2 - x0);
      if (Math.abs(y0 + (y2 - y0) * t - p[j][1]) > eps) { ok = false; break; }
    }
    if (!ok) { keep.push(p[i]); a = i; }
  }
  keep.push(p[p.length - 1]);
  return keep;
}

/** fills one section with an archetype; `jitter` (0..1) moves the points a little, so a return is not a copy */
export function applyArchetype(s: Section, id: string, amp: number, jitter = 0): Section {
  const arc = ARCHETYPES.find((a) => a.id === id);
  if (!arc) return s;
  const c = flat();
  const N = 48;
  for (const k of AXIS_KEYS) {
    const [g, lag] = FOLLOW[k];
    const pts: Pt[] = [];
    for (let i = 0; i <= N; i++) {
      const x = i / N;
      const e = arc.e(clamp(x - lag));
      let v = 0.5 + g * amp * (e - 0.5) * 2; // e = 0.5 is the user's own setting
      if (jitter > 0 && i > 0 && i < N) v += (Math.random() * 2 - 1) * 0.12 * jitter;
      pts.push([x, clamp(v)]);
    }
    c[k] = simplify(pts, 0.015);
  }
  return { ...s, arc: id, amp, c };
}

/* ---------- meta structures ---------- */

export interface Template {
  id: string;
  label: string;
  about: string;
  /** name, share of the piece, archetype, strength, and (for a return) the letter it returns to */
  parts: { name: string; share: number; arc: string; amp: number; ret?: string }[];
}

export const TEMPLATES: Template[] = [
  { id: 'arch', label: 'Single arch', about: 'one section, one arc', parts: [{ name: 'A', share: 1, arc: 'arch', amp: 0.8 }] },
  {
    id: 'aba',
    label: 'A B A′',
    about: 'statement, contrast, and a changed return',
    parts: [
      { name: 'A', share: 0.3, arc: 'arch', amp: 0.8 },
      { name: 'B', share: 0.4, arc: 'waves', amp: 0.8 },
      { name: 'A′', share: 0.3, arc: 'arch', amp: 0.8, ret: 'A' },
    ],
  },
  {
    id: 'climax',
    label: 'Accumulate · climax · dissolve',
    about: 'a slow gathering, a short peak, a long decay',
    parts: [
      { name: 'gather', share: 0.5, arc: 'accum', amp: 0.8 },
      { name: 'peak', share: 0.15, arc: 'arch', amp: 0.8 },
      { name: 'dissolve', share: 0.35, arc: 'dissolve', amp: 0.8 },
    ],
  },
  {
    id: 'rondo',
    label: 'Rondo A B A′ C A″',
    about: 'a returning idea between contrasts',
    parts: [
      { name: 'A', share: 0.2, arc: 'arch', amp: 0.7 },
      { name: 'B', share: 0.17, arc: 'waves', amp: 0.8 },
      { name: 'A′', share: 0.2, arc: 'arch', amp: 0.7, ret: 'A' },
      { name: 'C', share: 0.18, arc: 'break', amp: 0.8 },
      { name: 'A″', share: 0.25, arc: 'arch', amp: 0.7, ret: 'A' },
    ],
  },
  {
    id: 'call',
    label: 'Call and response',
    about: 'a strong gesture answered by a weaker one, three times',
    parts: [
      { name: 'call 1', share: 0.17, arc: 'arch', amp: 0.8 },
      { name: 'answer 1', share: 0.16, arc: 'dissolve', amp: 0.6 },
      { name: 'call 2', share: 0.17, arc: 'arch', amp: 0.8, ret: 'call 1' },
      { name: 'answer 2', share: 0.16, arc: 'dissolve', amp: 0.6, ret: 'answer 1' },
      { name: 'call 3', share: 0.17, arc: 'build', amp: 0.8 },
      { name: 'answer 3', share: 0.17, arc: 'dissolve', amp: 0.8 },
    ],
  },
  {
    id: 'rupture',
    label: 'Calm · rupture · aftermath',
    about: 'stasis, a break, and the long settling',
    parts: [
      { name: 'calm', share: 0.65, arc: 'break', amp: 0.8 },
      { name: 'aftermath', share: 0.35, arc: 'erode', amp: 0.9 },
    ],
  },
];

/** builds a whole piece from a template, over a total length in seconds; returns reuse the section they return to, changed a little */
export function fromTemplate(t: Template, total: number, loop: boolean): FormSpec {
  const sections: Section[] = [];
  for (const p of t.parts) {
    let s = newSection(p.name, Math.max(4, Math.round(total * p.share)));
    const src = p.ret ? sections.find((x) => x.name === p.ret) : undefined;
    if (src) {
      // a return: the same contour as its source, with the variation axis raised and the points moved a little
      s = applyArchetype(s, src.arc || p.arc, src.amp, 0.8);
      s.c.variation = s.c.variation.map(([x, v]) => [x, clamp(v + 0.2)] as Pt);
      s.cut = true;
    } else {
      s = applyArchetype(s, p.arc, p.amp);
      s.cut = sections.length > 0;
    }
    sections.push(s);
  }
  return { loop, intensity: 0.6, sections };
}

/** a section copied as a return of itself: the same shape, moved a little, with more variation */
export function asReturn(s: Section, name: string): Section {
  const c = Object.fromEntries(AXIS_KEYS.map((k) => [k, s.c[k].map(([x, v], i, a) => [x, i === 0 || i === a.length - 1 ? v : clamp(v + (Math.random() * 2 - 1) * 0.07)] as Pt)])) as Record<Axis, Pt[]>;
  c.variation = c.variation.map(([x, v]) => [x, clamp(v + 0.2)] as Pt);
  return { ...s, name, cut: true, c };
}
