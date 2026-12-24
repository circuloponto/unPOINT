/** What a Swarm setting is: sixteen values that can each be agitated, four agitation groups and the grain heads. Shared by the instrument and the effect. */
export type PKey = 'begin' | 'end' | 'center' | 'width' | 'loops' | 'pitch' | 'offset' | 'rp' | 'rd' | 'stereo' | 'gdur' | 'gdens' | 'gscat' | 'gpitch' | 'gfade' | 'gslant' | 'layer';
export type Sec = 'sel' | 'loop' | 'grain' | 'mix';
export interface PV { n: number; on: boolean; g: number }
export interface Group { amp: number; spd: number; ease: number; jit: number }
export interface Head { x: number; y: number; g: number }
export interface St { p: Record<PKey, PV>; groups: Group[]; run: boolean; poly: boolean; follow: boolean; out: number; heads: Head[] }

export const PARAMS: [PKey, string, number, Sec][] = [
  ['begin', 'Begin', 0.1, 'sel'], ['end', 'End', 0.2, 'sel'], ['center', 'Centre', 0.15, 'sel'], ['width', 'Width', 0.46, 'sel'],
  ['loops', 'Loops', 0.5, 'loop'], ['pitch', 'Pitch', 2 / 3, 'loop'], ['offset', 'Pitch offset per loop', 0.5, 'loop'], ['rp', 'Random pitch', 0, 'loop'], ['rd', 'Random length', 0.35, 'loop'], ['stereo', 'Mono to stereo', 0.9, 'loop'],
  ['gdur', 'Grain length', 0.62, 'grain'], ['gdens', 'Grain density (grains per length)', 1 / 3, 'grain'], ['gscat', 'Scatter around the head', 0.2, 'grain'], ['gpitch', 'Grain pitch', 0.5, 'grain'], ['gfade', 'Grain fade', 1, 'grain'], ['gslant', 'Fade slant', 0.5, 'grain'],
  ['layer', 'Loops ↔ grains', 0.5, 'mix'],
];
export const REG: PKey[] = ['begin', 'end', 'center', 'width'];

export const mk = (o: Partial<Record<PKey, number>> = {}, a: Partial<Record<PKey, number>> = {}, heads?: [number, number, number?][], extra: Partial<St> = {}): St => ({
  p: Object.fromEntries(PARAMS.map(([k, , d]) => [k, { n: o[k] ?? d, on: k in a, g: a[k] ?? 0 }])) as Record<PKey, PV>,
  groups: [{ amp: 0.4, spd: 0.4, ease: 0, jit: 0.3 }, { amp: 0.25, spd: 0.2, ease: 0, jit: 0.3 }, { amp: 0.6, spd: 0.6, ease: 0.3, jit: 0.5 }, { amp: 0.9, spd: 0.1, ease: -0.3, jit: 0.2 }],
  run: true, poly: true, follow: true, out: -3,
  heads: (heads ?? [[0.2, 0], [0.5, 7, -3], [0.8, -12, -3]]).map(([x, y, g]) => ({ x, y, g: g ?? 0 })),
  ...extra,
});
export const reg = (s: St) => {
  const b = s.p.begin.n, e = s.p.end.n;
  s.p.center.n = (b + e) / 2;
  s.p.width.n = Math.cbrt(Math.max(0, e - b));
  return s;
};
export const FACT: St[] = [
  mk({ begin: 0.255, end: 0.3 }, { center: 0 }),
  mk({ begin: 0.02, end: 0.026, rd: 0.25, loops: 0.65 }),
  mk({ begin: 0.3, end: 0.45, offset: 0.63, loops: 0.6 }),
  mk({ begin: 0.1, end: 0.6, rd: 1, loops: 0.75 }),
  mk({ begin: 0.51, end: 0.53, rp: 0.72, loops: 0.7, rd: 0.4 }, { center: 1 }),
  mk({ begin: 0.2, end: 0.5, layer: 1, gdur: 0.55, gscat: 0.5 }, { gscat: 0, gpitch: 1 }, [[0.1, 0], [0.3, 7], [0.5, -12], [0.7, 12, -6], [0.9, 0], [0.4, -5]]),
  mk({ begin: 0.3, end: 0.31, layer: 0.8, gdur: 0.4, gscat: 0.05 }, { gdur: 2 }, [[0.5, 0], [0.5, 12, -6], [0.5, -12, -6]]),
  mk({ begin: 0.1, end: 0.4, layer: 0.5, loops: 0.4, gdur: 0.7, gscat: 0.6 }, { width: 0, gscat: 3 }, [[0.2, 0], [0.8, 5]]),
  mk({ begin: 0.4, end: 0.8, layer: 0.15, loops: 0.8, gdur: 0.3, gfade: 0.5 }, { loops: 1 }, [[0.3, 12], [0.7, 19, -6]]),
  mk({ begin: 0.05, end: 0.07, layer: 1, gdur: 0.2, gscat: 0.9, gfade: 0.6 }, { gscat: 3, gdur: 2 }, [[0.5, 0], [0.5, 7], [0.5, 12], [0.5, -5], [0.5, -12]]),
  ...Array.from({ length: 4 }, () => mk()),
].map(reg);

export const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o));
export const valid = (o: St | null | undefined): o is St => !!o && !!o.p && PARAMS.every(([k]) => o.p[k] && isFinite(o.p[k].n) && o.p[k].g >= 0 && o.p[k].g < 4) && Array.isArray(o.groups) && o.groups.length === 4 && Array.isArray(o.heads) && o.heads.length > 0 && o.heads.length <= 16;
