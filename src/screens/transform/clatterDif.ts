/**
 * Differential: one preset that holds a second state and moves between the two by itself,
 * so the difference between two settings is heard inside one preset.
 */

export type DifDim = 'density' | 'bright' | 'texture' | 'space';
/** what each dimension moves (keys of Clatter's settings) */
export const DIF_DIMS: [DifDim, string, string, string[]][] = [
  ['density', 'density', 'rate, voices, looseness, portions, fades, duration character, continuity', ['rate', 'maxVoices', 'loose', 'slice', 'sliceMin', 'sliceMax', 'fadeOn', 'fadeMin', 'fadeMax', 'durFrag', 'durGest', 'durDev', 'durSpread', 'durBias', 'cont']],
  ['bright', 'brightness', 'band-pass, transposition, the range of the noise, the tilt of clear space', ['bandOn', 'bandF', 'bandW', 'pitchOn', 'pitch', 'noiseLo', 'noiseHi', 'cqTilt']],
  ['texture', 'texture', 'Transform processors, effects, noise, dynamics, the Furnace, tremolo, variation', ['modChance', 'modMax', 'modWild', 'modTabs', 'fxChance', 'fxMax', 'fxOn', 'noisePct', 'noiseAmt', 'noiseMix', 'noiseOn', 'tameOn', 'tameChance', 'furOn', 'furAmt', 'furDrive', 'furFb', 'furMotion', 'furCuts', 'furDyn', 'journeyFx', 'tremDepth', 'vary']],
  ['space', 'space', 'reverb and its shape, depth, width, distance, Doppler', ['revMin', 'revMax', 'rev', 'depthOn', 'depth', 'depthDb', 'depthRev', 'width', 'distAmt', 'dopSt']],
];
export const DIF_ALL: string[] = DIF_DIMS.flatMap((d) => d[3]);

export type DifHow = 'cut' | 'glide' | 'sound';
export interface DifSpec {
  on: boolean;
  /** the second state: the settings of every dimension, copied in, so the preset does not depend on another one */
  other: Record<string, unknown> | null;
  /** where the second state came from, in words */
  name: string;
  dims: Record<DifDim, boolean>;
  how: DifHow;
  /** seconds a glide takes */
  glide: number;
  /** seconds in the first and in the second state */
  a: number;
  b: number;
  /** 0..100: how uneven the stays are */
  irr: number;
  /** 0..100: chance that a change that is due does not happen */
  skip: number;
  /** a cut also stops the sounds that are playing (the newest stays) */
  hush: boolean;
  /** per sound: the share of sounds made in the second state, 0..100 */
  share: number;
}
export const DIF0: DifSpec = { on: false, other: null, name: '', dims: { density: true, bright: true, texture: false, space: false }, how: 'cut', glide: 8, a: 30, b: 12, irr: 40, skip: 15, hush: false, share: 35 };

const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);
export function cleanDif(v: unknown): DifSpec {
  if (!v || typeof v !== 'object') return DIF0;
  const r = v as Partial<DifSpec>;
  const dims = { ...DIF0.dims };
  if (r.dims && typeof r.dims === 'object') for (const d of DIF_DIMS) { const x = (r.dims as Record<string, unknown>)[d[0]]; if (typeof x === 'boolean') dims[d[0]] = x; }
  const other = r.other && typeof r.other === 'object' && !Array.isArray(r.other) ? r.other : null;
  return {
    on: r.on === true && !!other,
    other,
    name: typeof r.name === 'string' ? r.name : '',
    dims,
    how: r.how === 'glide' || r.how === 'sound' ? r.how : 'cut',
    glide: num(r.glide, 0.5, 120, DIF0.glide),
    a: num(r.a, 1, 600, DIF0.a),
    b: num(r.b, 1, 600, DIF0.b),
    irr: num(r.irr, 0, 100, DIF0.irr),
    skip: num(r.skip, 0, 90, DIF0.skip),
    hush: r.hush === true,
    share: num(r.share, 0, 100, DIF0.share),
  };
}
/** the settings the switched-on dimensions move */
export const difKeys = (d: DifSpec): string[] => DIF_DIMS.filter((x) => d.dims[x[0]]).flatMap((x) => x[3]);
/** only what a second state holds, as a copy */
export function difPart(s: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of DIF_ALL) if (s[k] !== undefined) out[k] = JSON.parse(JSON.stringify(s[k])) as unknown;
  return out;
}
