/* Clatter: Travel. A setting moves by itself from one value to another over a set time, while Clatter plays.
   Built because Learning kept reporting the same gap: a grid amount that rises by itself, a filter that travels across
   a passage, sounds taken away over a set time, a cut at a chosen moment. Off by default; saved with presets. */

export interface TravelKey { key: string; label: string; min: number; max: number; step: number; log?: boolean; unit: string }

/** the settings that can travel (each is one of Clatter's own sliders) */
export const TRAVEL_KEYS: TravelKey[] = [
  { key: 'rate', label: 'Triggers per second', min: 0.2, max: 40, step: 0.1, log: true, unit: '/s' },
  { key: 'objRate', label: 'Object entrances per minute', min: 1, max: 120, step: 1, log: true, unit: '/min' },
  { key: 'maxVoices', label: 'Maximum overlapping sounds', min: 1, max: 64, step: 1, unit: '' },
  { key: 'gridSnap', label: 'Grid snap', min: 0, max: 100, step: 1, unit: '%' },
  { key: 'bandF', label: 'Band-pass centre', min: 40, max: 16000, step: 1, log: true, unit: ' Hz' },
  { key: 'cont', label: 'Continuity', min: 0, max: 100, step: 1, unit: '' },
  { key: 'noisePct', label: 'Share of noise sounds', min: 0, max: 100, step: 1, unit: '%' },
  { key: 'fxChance', label: 'Chance of an effect chain', min: 0, max: 100, step: 1, unit: '%' },
  { key: 'modChance', label: 'Chance of a Transform processor', min: 0, max: 100, step: 1, unit: '%' },
  { key: 'pitch', label: 'Width of the transposition', min: 0, max: 48, step: 1, unit: ' st' },
  { key: 'distAmt', label: 'How much distance shows', min: 0, max: 100, step: 1, unit: '%' },
  { key: 'revMax', label: 'Most reverb', min: 0, max: 100, step: 1, unit: '%' },
];
export const travelKey = (key: string) => TRAVEL_KEYS.find((k) => k.key === key) ?? TRAVEL_KEYS[0];

/** what happens on arrival. hold: it stays. back: it travels back, and goes on to and fro. cut: all but the newest voice
    stop at once and the setting jumps back to where it started (a build that is cut off). */
export type TravelEnd = 'hold' | 'back' | 'cut';
export const TRAVEL_ENDS: [TravelEnd, string][] = [['hold', 'stays there'], ['back', 'travels back, to and fro'], ['cut', 'cut: all but one voice stop, the setting jumps back']];

export interface Lane { on: boolean; key: string; from: number; to: number; secs: number; then: TravelEnd }
export interface TravelSpec { on: boolean; lanes: Lane[] }

export const newLane = (key = 'rate'): Lane => { const k = travelKey(key); return { on: true, key: k.key, from: k.min, to: k.max, secs: 60, then: 'hold' }; };
export const TRAVEL0: TravelSpec = { on: false, lanes: [] };
export const TRAVEL_MAX = 4;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** makes sure a spec from a preset, a session or an experiment is usable */
export function cleanTravel(v: unknown): TravelSpec {
  const o = v as Partial<TravelSpec> | null;
  if (!o || typeof o !== 'object') return TRAVEL0;
  const lanes = (Array.isArray(o.lanes) ? o.lanes : []).slice(0, TRAVEL_MAX).map((l) => {
    const k = travelKey(String((l as Lane)?.key));
    const num = (x: unknown, d: number) => (Number.isFinite(Number(x)) ? clamp(Number(x), k.min, k.max) : d);
    const then = (l as Lane)?.then;
    return { on: (l as Lane)?.on !== false, key: k.key, from: num((l as Lane)?.from, k.min), to: num((l as Lane)?.to, k.max), secs: clamp(Number((l as Lane)?.secs) || 60, 2, 1800), then: then === 'back' || then === 'cut' ? then : 'hold' } satisfies Lane;
  });
  return { on: !!o.on, lanes };
}

/** a slider position 0..1000 for a value, and back (so frequencies and rates are spread evenly by ear) */
export const posOf = (k: TravelKey, v: number) => Math.round(1000 * (k.log ? Math.log(clamp(v, k.min, k.max) / k.min) / Math.log(k.max / k.min) : (clamp(v, k.min, k.max) - k.min) / (k.max - k.min)));
export const ofPos = (k: TravelKey, p: number) => snap(k, k.log ? k.min * Math.pow(k.max / k.min, p / 1000) : k.min + ((k.max - k.min) * p) / 1000);
const snap = (k: TravelKey, v: number) => clamp(Math.round(v / k.step) * k.step, k.min, k.max);
export const showVal = (k: TravelKey, v: number) => `${k.step < 1 ? v.toFixed(1) : Math.round(v)}${k.unit}`;

/** where a lane is, t seconds after the travel began; `arrived` counts how many times it has reached an end */
export function laneAt(l: Lane, t: number): { value: number; arrived: number; done: boolean } {
  const k = travelKey(l.key);
  const laps = Math.floor(t / l.secs);
  let x = clamp(t / l.secs, 0, 1);
  let done = t >= l.secs;
  if (l.then === 'back') { const ph = (t / l.secs) % 2; x = ph <= 1 ? ph : 2 - ph; done = false; }
  if (l.then === 'cut' && done) x = 0;
  const v = k.log ? l.from * Math.pow(l.to / l.from, x) : l.from + (l.to - l.from) * x;
  return { value: snap(k, v), arrived: l.then === 'back' ? laps : Math.min(1, laps), done };
}
