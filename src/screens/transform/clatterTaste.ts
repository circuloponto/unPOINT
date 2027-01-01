/**
 * Taste: what the stored presets have in common, measured against what "Random settings" draws.
 * A setting whose values sit close together across the presets is one that was chosen;
 * a setting spread over the whole range is one that does not matter.
 * Only settings the random draw touches are looked at. Nothing here makes sound.
 */

type Scale = 'lin' | 'log' | 'cube' | 'square';
interface NumDef { key: string; label: string; lo: number; hi: number; step: number; scale?: Scale; unit?: string; gate?: string }
interface BoolDef { key: string; label: string; gate?: string }
interface ChoiceDef { key: string; label: string; opts: number; gate?: string }

/** the ranges are those of the random draw in Clatter.tsx (randomizeAll) */
const NUMS: NumDef[] = [
  { key: 'rate', label: 'Rate', lo: 0.5, hi: 12, step: 0.1, scale: 'log', unit: ' /s' },
  { key: 'loose', label: 'Looseness of timing', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'mix', label: 'Mix of the two banks', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'vary', label: 'Variation', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'ident', label: 'Identity', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'recur', label: 'Recurrence', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'recProb', label: 'Memory: chance of a return', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'recMin', label: 'Memory: shortest wait', lo: 0, hi: 40, step: 1 },
  { key: 'recMax', label: 'Memory: longest wait', lo: 0, hi: 40, step: 1 },
  { key: 'wEcho', label: 'Memory: echo', lo: 0, hi: 100, step: 5, unit: '%' },
  { key: 'wMut', label: 'Memory: mutation', lo: 0, hi: 100, step: 5, unit: '%' },
  { key: 'wRel', label: 'Memory: relative', lo: 0, hi: 100, step: 5, unit: '%' },
  { key: 'recDepth', label: 'Memory: depth', lo: 1, hi: 4, step: 1 },
  { key: 'depth', label: 'Depth', lo: 0, hi: 100, step: 1, unit: '%', gate: 'depthOn' },
  { key: 'depthDb', label: 'Depth: level drop at the back', lo: 0, hi: 30, step: 0.5, unit: ' dB', gate: 'depthOn' },
  { key: 'depthRev', label: 'Depth: reverb at the back', lo: 0, hi: 100, step: 1, unit: '%', gate: 'depthOn' },
  { key: 'cqAmt', label: 'Clear space: amount', lo: 0, hi: 1, step: 0.01, gate: 'cqOn' },
  { key: 'cqMax', label: 'Clear space: most', lo: 1, hi: 18, step: 0.5, unit: ' dB', gate: 'cqOn' },
  { key: 'cqTilt', label: 'Clear space: tilt', lo: -6, hi: 6, step: 0.5, unit: ' dB', gate: 'cqOn' },
  { key: 'bandF', label: 'Band-pass centre', lo: 80, hi: 12000, step: 1, scale: 'log', unit: ' Hz', gate: 'bandOn' },
  { key: 'bandW', label: 'Band-pass width', lo: 0.2, hi: 8, step: 0.05, gate: 'bandOn' },
  { key: 'fadeMin', label: 'Shortest fade', lo: 1, hi: 2000, step: 1, scale: 'log', unit: ' ms', gate: 'fadeOn' },
  { key: 'fadeMax', label: 'Longest fade', lo: 1, hi: 2000, step: 1, scale: 'log', unit: ' ms', gate: 'fadeOn' },
  { key: 'sliceMin', label: 'Shortest portion', lo: 10, hi: 5000, step: 5, scale: 'log', unit: ' ms', gate: 'slice' },
  { key: 'sliceMax', label: 'Longest portion', lo: 10, hi: 5000, step: 5, scale: 'log', unit: ' ms', gate: 'slice' },
  { key: 'modChance', label: 'Transform processors: chance', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'modMax', label: 'Transform processors: most in a row', lo: 1, hi: 4, step: 1 },
  { key: 'modWild', label: 'Transform processors: wildness', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'modSecs', label: 'Transform processors: longest sound', lo: 0.5, hi: 10, step: 0.5, unit: ' s' },
  { key: 'fxChance', label: 'Effects: chance', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'fxMax', label: 'Effects: most in a row', lo: 1, hi: 5, step: 1 },
  { key: 'noisePct', label: 'Noise: chance', lo: 0, hi: 100, step: 0.01, scale: 'cube', unit: '%' },
  { key: 'intrPct', label: 'Noise: interruptions', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'intrCut', label: 'Noise: how much an interruption cuts', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'noiseDb', label: 'Noise: level', lo: -36, hi: 6, step: 0.5, unit: ' dB' },
  { key: 'noiseMix', label: 'Noise: mix', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'noiseLo', label: 'Noise: lowest', lo: 20, hi: 2000, step: 5, scale: 'log', unit: ' Hz' },
  { key: 'noiseHi', label: 'Noise: highest', lo: 500, hi: 20000, step: 100, scale: 'log', unit: ' Hz' },
  { key: 'noiseSpeed', label: 'Noise: speed', lo: 0.25, hi: 4, step: 0.05, scale: 'log', unit: '×' },
  { key: 'noiseAmt', label: 'Noise: amount', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'tameChance', label: 'Dynamics: chance', lo: 0, hi: 100, step: 1, unit: '%', gate: 'tameOn' },
  { key: 'tameMin', label: 'Dynamics: least', lo: 0, hi: 48, step: 1, unit: ' dB', gate: 'tameOn' },
  { key: 'tameMax', label: 'Dynamics: most', lo: 1, hi: 48, step: 1, unit: ' dB', gate: 'tameOn' },
  { key: 'pitch', label: 'Width of transposition', lo: 0, hi: 36, step: 0.5, unit: ' st', gate: 'pitchOn' },
  { key: 'width', label: 'Stereo width', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'journeyFx', label: 'Effects along the trajectory', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'tremDepth', label: 'Tremolo depth', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'dopSt', label: 'Doppler', lo: 0, hi: 8, step: 0.1, unit: ' st' },
  { key: 'distAmt', label: 'Distance', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'revMin', label: 'Least reverb', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'revMax', label: 'Most reverb', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'rev.time', label: 'Reverb: time', lo: 0.3, hi: 12, step: 0.1, scale: 'log', unit: ' s' },
  { key: 'rev.pre', label: 'Reverb: pre-delay', lo: 0, hi: 200, step: 1, unit: ' ms' },
  { key: 'rev.damp', label: 'Reverb: damping', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'rev.bass', label: 'Reverb: bass time', lo: 0.3, hi: 1.8, step: 0.05, unit: '×' },
  { key: 'rev.early', label: 'Reverb: early reflections', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'rev.spread', label: 'Reverb: spread', lo: 0, hi: 100, step: 1, unit: '%' },
  { key: 'rev.lowCut', label: 'Reverb: low cut', lo: 20, hi: 800, step: 5, scale: 'log', unit: ' Hz' },
  { key: 'rev.highCut', label: 'Reverb: high cut', lo: 1000, hi: 20000, step: 100, scale: 'log', unit: ' Hz' },
  { key: 'rev.lowShelf', label: 'Reverb: low shelf', lo: -12, hi: 12, step: 0.5, unit: ' dB' },
  { key: 'rev.midF', label: 'Reverb: mid frequency', lo: 200, hi: 6000, step: 10, scale: 'log', unit: ' Hz' },
  { key: 'rev.midG', label: 'Reverb: mid gain', lo: -12, hi: 12, step: 0.5, unit: ' dB' },
  { key: 'rev.highShelf', label: 'Reverb: high shelf', lo: -18, hi: 9, step: 0.5, unit: ' dB' },
  { key: 'gridMs', label: 'Grid: step length', lo: 60, hi: 400, step: 5, scale: 'log', unit: ' ms', gate: 'gridOn' },
  { key: 'gridSnap', label: 'Grid: snap', lo: 0, hi: 100, step: 1, unit: '%', gate: 'gridOn' },
  { key: 'gridAccent', label: 'Grid: accent', lo: 0, hi: 60, step: 1, unit: '%', gate: 'gridOn' },
  { key: 'gridGate', label: 'Grid: gate', lo: 0, hi: 70, step: 1, scale: 'square', unit: '%', gate: 'gridOn' },
  { key: 'gridSmooth', label: 'Grid: smoothness', lo: 0, hi: 100, step: 1, unit: '%', gate: 'gridOn' },
  { key: 'furDrive', label: 'Furnace: drive', lo: 10, hi: 100, step: 1, unit: '%', gate: 'furOn' },
  { key: 'furFb', label: 'Furnace: feedback', lo: 0, hi: 65, step: 1, unit: '%', gate: 'furOn' },
  { key: 'furMotion', label: 'Furnace: motion', lo: 0, hi: 100, step: 1, unit: '%', gate: 'furOn' },
  { key: 'furCuts', label: 'Furnace: cuts', lo: 0, hi: 60, step: 1, scale: 'square', unit: '%', gate: 'furOn' },
  { key: 'furDyn', label: 'Furnace: dynamics', lo: 0, hi: 100, step: 1, unit: '%', gate: 'furOn' },
  { key: 'cycSecs', label: 'Depth cycle: time per step', lo: 0.5, hi: 8, step: 0.1, scale: 'log', unit: ' s', gate: 'cycOn' },
  { key: 'cycGlide', label: 'Depth cycle: glide', lo: 0.1, hi: 3, step: 0.05, scale: 'log', unit: ' s', gate: 'cycOn' },
  { key: 'cycFar', label: 'Depth cycle: how far back', lo: 30, hi: 100, step: 1, unit: '%', gate: 'cycOn' },
  { key: 'cycStr', label: 'Depth cycle: strength', lo: 0, hi: 100, step: 1, unit: '%', gate: 'cycOn' },
  { key: 'cycDop', label: 'Depth cycle: Doppler', lo: 0, hi: 100, step: 1, unit: '%', gate: 'cycOn' },
  { key: 'cycRev', label: 'Depth cycle: reverb', lo: 0, hi: 100, step: 1, unit: '%', gate: 'cycOn' },
  { key: 'binAround', label: 'Binaural: around the head', lo: 0, hi: 100, step: 1, unit: '%', gate: 'binOn' },
];
const BOOLS: BoolDef[] = [
  { key: 'depthOn', label: 'Depth' },
  { key: 'depthFx', label: 'Depth: effects at the back', gate: 'depthOn' },
  { key: 'cqOn', label: 'Clear space' },
  { key: 'bandOn', label: 'Band-pass on everything' },
  { key: 'fadeOn', label: 'Fades' },
  { key: 'slice', label: 'Portions of the files' },
  { key: 'intrBack', label: 'Noise: the sound comes back after an interruption' },
  { key: 'tameOn', label: 'Dynamics' },
  { key: 'pitchOn', label: 'Transposition' },
  { key: 'gridOn', label: 'Grid' },
  { key: 'grid2', label: 'Grid: second rhythm', gate: 'gridOn' },
  { key: 'furOn', label: 'Furnace' },
  { key: 'cycOn', label: 'Depth cycle' },
  { key: 'cycBack', label: 'Depth cycle: backwards', gate: 'cycOn' },
  { key: 'binOn', label: 'Binaural' },
];
/** groups of switches: every switch inside is looked at on its own */
const SETS: BoolDef[] = [
  { key: 'fxOn', label: 'Effect' },
  { key: 'modTabs', label: 'Processor family' },
  { key: 'noiseOn', label: 'Noise kind' },
  { key: 'trajOn', label: 'Trajectory' },
  { key: 'furKinds', label: 'Furnace burner', gate: 'furOn' },
];
const CHOICES: ChoiceDef[] = [
  { key: 'weather', label: 'Weather', opts: 4 },
  { key: 'cycHow', label: 'Depth cycle: steps by', opts: 2, gate: 'cycOn' },
];
/** a least and a most: drawn from the same preset, and never crossed */
const PAIRS: [string, string][] = [['recMin', 'recMax'], ['fadeMin', 'fadeMax'], ['sliceMin', 'sliceMax'], ['revMin', 'revMax'], ['tameMin', 'tameMax'], ['noiseLo', 'noiseHi'], ['rev.lowCut', 'rev.highCut']];

type S = Record<string, unknown>;
export interface TasteItem { name: string; s: S }
export interface Finding {
  id: string;
  kind: 'num' | 'bool' | 'choice';
  label: string;
  /** 0 = spread like the random draw, 1 = always the same */
  care: number;
  /** presets it was read from */
  n: number;
  text: string;
  us?: number[];
  sd?: number;
  def?: NumDef;
  share?: number;
  values?: string[];
}
export interface Taste { n: number; finds: Finding[] }

const get = (s: S, key: string): unknown => {
  const [a, b] = key.split('.');
  const v = s[a];
  if (b === undefined) return v;
  return v && typeof v === 'object' ? (v as S)[b] : undefined;
};
const open = (s: S, gate?: string) => !gate || s[gate] === true;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const toU = (d: NumDef, v: number) => {
  const x = Math.max(d.lo, Math.min(d.hi, v));
  if (d.scale === 'log') return clamp01(Math.log(x / d.lo) / Math.log(d.hi / d.lo));
  const u = (x - d.lo) / (d.hi - d.lo);
  if (d.scale === 'cube') return clamp01(Math.cbrt(u));
  if (d.scale === 'square') return clamp01(Math.sqrt(u));
  return clamp01(u);
};
const fromU = (d: NumDef, u0: number) => {
  const u = clamp01(u0);
  let v: number;
  if (d.scale === 'log') v = d.lo * Math.pow(d.hi / d.lo, u);
  else if (d.scale === 'cube') v = d.lo + (d.hi - d.lo) * u * u * u;
  else if (d.scale === 'square') v = d.lo + (d.hi - d.lo) * u * u;
  else v = d.lo + (d.hi - d.lo) * u;
  v = Math.round(v / d.step) * d.step;
  return +Math.max(d.lo, Math.min(d.hi, v)).toFixed(4);
};
const show = (d: NumDef, v: number) => `${+v.toFixed(d.step < 0.1 ? 2 : d.step < 1 ? 1 : 0)}`;
/** few presets say little: the weight grows until there are eight */
const weight = (n: number) => Math.min(1, n / 8);
/** the spread of values drawn evenly over a range */
const EVEN_SD = 0.2887;

export function learnTaste(list: TasteItem[]): Taste {
  const finds: Finding[] = [];
  for (const d of NUMS) {
    const us: number[] = [];
    for (const p of list) {
      if (!open(p.s, d.gate)) continue;
      const v = get(p.s, d.key);
      if (typeof v === 'number' && Number.isFinite(v)) us.push(toU(d, v));
    }
    const n = us.length;
    if (n < 4) continue;
    const mean = us.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(us.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n);
    const sorted = [...us].sort((a, b) => a - b);
    const lo = fromU(d, sorted[Math.floor((n - 1) * 0.1)]);
    const hi = fromU(d, sorted[Math.ceil((n - 1) * 0.9)]);
    const unit = d.unit ?? '';
    const zone = lo === hi ? `always about ${show(d, lo)}${unit}` : `mostly ${show(d, lo)} to ${show(d, hi)}${unit}`;
    finds.push({ id: d.key, kind: 'num', label: d.label, care: clamp01(1 - sd / EVEN_SD) * weight(n), n, text: `${zone} (random draws ${show(d, d.lo)} to ${show(d, d.hi)}${unit}) · ${n} presets`, us, sd, def: d });
  }
  const bool = (id: string, label: string, vals: boolean[]) => {
    const n = vals.length;
    if (n < 4) return;
    const on = vals.filter(Boolean).length;
    const share = on / n;
    finds.push({ id, kind: 'bool', label, care: Math.abs(2 * share - 1) * weight(n), n, text: share >= 0.5 ? `on in ${on} of ${n}` : `off in ${n - on} of ${n}`, share });
  };
  for (const d of BOOLS) {
    const vals: boolean[] = [];
    for (const p of list) { const v = p.s[d.key]; if (open(p.s, d.gate) && typeof v === 'boolean') vals.push(v); }
    bool(d.key, d.label, vals);
  }
  for (const d of SETS) {
    const subs = new Set<string>();
    for (const p of list) { const v = p.s[d.key]; if (v && typeof v === 'object' && !Array.isArray(v)) for (const k of Object.keys(v as S)) subs.add(k); }
    for (const sub of subs) {
      const vals: boolean[] = [];
      for (const p of list) { const v = get(p.s, `${d.key}.${sub}`); if (open(p.s, d.gate) && typeof v === 'boolean') vals.push(v); }
      bool(`${d.key}.${sub}`, `${d.label}: ${sub}`, vals);
    }
  }
  for (const d of CHOICES) {
    const values: string[] = [];
    for (const p of list) { const v = p.s[d.key]; if (open(p.s, d.gate) && typeof v === 'string') values.push(v); }
    const n = values.length;
    if (n < 4) continue;
    const count = new Map<string, number>();
    for (const v of values) count.set(v, (count.get(v) ?? 0) + 1);
    const [top, k] = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
    const even = 1 / d.opts;
    finds.push({ id: d.key, kind: 'choice', label: d.label, care: clamp01((k / n - even) / (1 - even)) * weight(n), n, text: `"${top}" in ${k} of ${n}`, values });
  }
  finds.sort((a, b) => b.care - a.care);
  return { n: list.length, finds };
}

export interface TasteDraw {
  /** whole settings, by their key */
  flat: Record<string, unknown>;
  /** parts of settings that hold several values (the reverb, the groups of switches), by key then by part */
  parts: Record<string, Record<string, unknown>>;
  used: number;
}
/**
 * One draw in the taste of the presets. near 0 changes nothing; near 1 draws every setting the presets say anything about.
 * A number is taken from one preset and moved a little, so a taste with two zones keeps both.
 */
export function drawTaste(t: Taste, near: number, rnd: () => number = Math.random): TasteDraw {
  const out: TasteDraw = { flat: {}, parts: {}, used: 0 };
  if (near <= 0) return out;
  const least = 1 - near;
  const by = new Map(t.finds.map((f) => [f.id, f]));
  const put = (id: string, v: unknown) => {
    const [a, b] = id.split('.');
    if (b === undefined) out.flat[a] = v;
    else (out.parts[a] ??= {})[b] = v;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-9, rnd()))) * Math.cos(2 * Math.PI * rnd());
  const num = (f: Finding, i: number) => fromU(f.def!, f.us![i % f.us!.length] + gauss() * 0.35 * (f.sd ?? 0));
  const paired = new Set<string>();
  for (const [a, b] of PAIRS) {
    const fa = by.get(a), fb = by.get(b);
    if (!fa?.us || !fb?.us || Math.max(fa.care, fb.care) < least) continue;
    paired.add(a); paired.add(b);
    const i = Math.floor(rnd() * Math.min(fa.us.length, fb.us.length));
    const x = num(fa, i), y = num(fb, i);
    put(a, Math.max(fa.def!.lo, Math.min(x, y)));
    put(b, Math.max(fb.def!.lo, Math.max(x, y)));
    out.used += 2;
  }
  for (const f of t.finds) {
    if (f.care < least || paired.has(f.id)) continue;
    if (f.kind === 'num' && f.us && f.def) put(f.id, num(f, Math.floor(rnd() * f.us.length)));
    else if (f.kind === 'bool' && f.share !== undefined) put(f.id, rnd() < f.share);
    else if (f.kind === 'choice' && f.values?.length) put(f.id, f.values[Math.floor(rnd() * f.values.length)]);
    else continue;
    out.used++;
  }
  return out;
}

/** the presets in k groups of like settings (largest first); the same presets always give the same groups */
export function groupsOf(list: TasteItem[], k: number): string[][] {
  if (list.length < 2 || k < 2) return [];
  const vec = (s: S) => [
    ...NUMS.map((d) => { const v = get(s, d.key); return open(s, d.gate) && typeof v === 'number' && Number.isFinite(v) ? toU(d, v) : 0.5; }),
    ...BOOLS.map((d) => { const v = s[d.key]; return typeof v === 'boolean' ? (v ? 1 : 0) : 0.5; }),
  ];
  const X = list.map((p) => vec(p.s));
  const dist = (a: number[], b: number[]) => a.reduce((m, v, i) => m + (v - b[i]) * (v - b[i]), 0);
  const kk = Math.min(k, list.length);
  const cents: number[][] = [X[0]];
  while (cents.length < kk) {
    let best = 0, far = -1;
    X.forEach((x, i) => { const d = Math.min(...cents.map((c) => dist(x, c))); if (d > far) { far = d; best = i; } });
    cents.push(X[best]);
  }
  let own = X.map(() => 0);
  for (let it = 0; it < 12; it++) {
    own = X.map((x) => { let b = 0, bd = Infinity; cents.forEach((c, j) => { const d = dist(x, c); if (d < bd) { bd = d; b = j; } }); return b; });
    cents.forEach((c, j) => {
      const mine = X.filter((_, i) => own[i] === j);
      if (!mine.length) return;
      cents[j] = c.map((_, q) => mine.reduce((m, x) => m + x[q], 0) / mine.length);
    });
  }
  return cents.map((_, j) => list.filter((_p, i) => own[i] === j).map((p) => p.name)).filter((g) => g.length).sort((a, b) => b.length - a.length);
}

/* Draws passed over: a random draw that was replaced or undone within a few seconds. Recorded only, for later use. */
const NO_KEY = 'unpoint.clatter.taste.no';
const NO_MAX = 200;
const features = (s: S) => {
  const f: Record<string, unknown> = {};
  for (const d of NUMS) { const v = get(s, d.key); if (typeof v === 'number') f[d.key] = v; }
  for (const d of BOOLS) { const v = s[d.key]; if (typeof v === 'boolean') f[d.key] = v; }
  for (const d of CHOICES) { const v = s[d.key]; if (typeof v === 'string') f[d.key] = v; }
  for (const d of SETS) { const v = s[d.key]; if (v && typeof v === 'object') f[d.key] = v; }
  return f;
};
export function noCount(): number {
  try { const a = JSON.parse(localStorage.getItem(NO_KEY) ?? '[]') as unknown; return Array.isArray(a) ? a.length : 0; } catch { return 0; }
}
/** returns how many are recorded now */
export function logNo(s: S): number {
  try {
    const a = JSON.parse(localStorage.getItem(NO_KEY) ?? '[]') as unknown;
    const list = Array.isArray(a) ? a : [];
    list.push({ at: Date.now(), f: features(s) });
    const kept = list.slice(-NO_MAX);
    localStorage.setItem(NO_KEY, JSON.stringify(kept));
    return kept.length;
  } catch { return 0; }
}

/** a whole state in the taste of the presets: every setting the presets say anything about is drawn from them, the rest stays as in `cur` */
export function tasteState(t: Taste, cur: S, rnd: () => number = Math.random): S {
  const d = drawTaste(t, 1, rnd);
  const out: S = { ...(JSON.parse(JSON.stringify(cur)) as S), ...d.flat };
  for (const [k, p] of Object.entries(d.parts)) {
    const base = out[k];
    if (!base || typeof base !== 'object' || Array.isArray(base)) continue;
    const n: S = { ...(base as S) };
    for (const [sub, v] of Object.entries(p)) if (sub in n && typeof v === typeof n[sub]) n[sub] = v;
    // a group of switches keeps at least one on
    const sw = Object.values(n).filter((v) => typeof v === 'boolean');
    if (sw.length && !sw.some((v) => v === true)) continue;
    out[k] = n;
  }
  return out;
}
/** the state at the other end: every number goes as far from the middle of its range on the other side; switches and choices stay */
export function oppositeOf(cur: S): S {
  const out = JSON.parse(JSON.stringify(cur)) as S;
  for (const d of NUMS) {
    const v = get(cur, d.key);
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const w = fromU(d, 1 - toU(d, v));
    const [a, b] = d.key.split('.');
    if (b === undefined) out[a] = w;
    else if (out[a] && typeof out[a] === 'object') (out[a] as S)[b] = w;
  }
  for (const [a, b] of PAIRS) {
    const x = get(out, a), y = get(out, b);
    if (typeof x !== 'number' || typeof y !== 'number' || x <= y) continue;
    const set = (key: string, v: number) => { const [p, q] = key.split('.'); if (q === undefined) out[p] = v; else (out[p] as S)[q] = v; };
    set(a, y); set(b, x);
  }
  return out;
}
/** how far apart two states are over the settings read here (0 = the same) */
function apart(a: S, b: S): number {
  let sum = 0;
  for (const d of NUMS) {
    const x = get(a, d.key), y = get(b, d.key);
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) sum += (toU(d, x) - toU(d, y)) ** 2;
  }
  for (const d of BOOLS) { const x = a[d.key], y = b[d.key]; if (typeof x === 'boolean' && typeof y === 'boolean' && x !== y) sum += 1; }
  return sum;
}
/** the preset that differs most from `cur` */
export function farthest(cur: S, list: TasteItem[]): TasteItem | null {
  let best: TasteItem | null = null, far = -1;
  for (const p of list) { const d = apart(cur, p.s); if (d > far) { far = d; best = p; } }
  return best;
}
