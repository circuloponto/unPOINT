export type Channels = Float32Array[];

export interface Audio {
  ch: Channels;
  sr: number;
  /** one line per module run: name and length before → after (diagnostics) */
  notes?: string[];
}

export type Values = Record<string, number | string>;

export interface NumParam {
  kind: 'num';
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  fmt: (v: number) => string;
}
export interface SelParam {
  kind: 'sel';
  id: string;
  label: string;
  options: { value: string; label: string }[];
  def: string;
}
/** Picks one of the sounds in the library (value = sound id, '' = none). */
export interface SoundParam {
  kind: 'sound';
  id: string;
  label: string;
  def: string;
}
/** A drawn curve: breakpoints [x, y] with x and y in 0..1, stored as a JSON string. */
export interface CurveParam {
  kind: 'curve';
  id: string;
  label: string;
  def: string;
}
export type ParamDef = NumParam | SelParam | SoundParam | CurveParam;

export type PaletteTab =
  | 'generate'
  | 'tradition'
  | 'time'
  | 'pitch'
  | 'spectral'
  | 'filter'
  | 'space'
  | 'distort'
  | 'granular'
  | 'dynamics'
  | 'mod'
  | 'beast'
  | 'grm'
  | 'soundmagic'
  | 'modules'
  | 'recipes';

export interface Env {
  /** global WARMTH from the top bar, 0..1 */
  warmth: number;
  /** fetch another library sound as audio (for modules that take a second source) */
  getAudio: (id: string) => Promise<Audio | null>;
}

export interface ModuleDef {
  id: string;
  tab: PaletteTab;
  name: string;
  /** one line shown on the palette card */
  blurb: string;
  /** longer line shown in the parameter panel */
  about: string;
  params: ParamDef[];
  /** up to three short lines for the chain card */
  summary: (v: Values) => string[];
  process: (input: Audio, v: Values, env: Env) => Promise<Audio> | Audio;
  /** only for recipes (tab 'recipes'): what they are and how they work, shown in the Recipes browser */
  recipe?: RecipeInfo;
}

/** Describes a recipe: a whole transformation with its own DSP mechanism (see recipeFx.ts). */
export interface RecipeInfo {
  /** transformation family, e.g. 'B · Physical deformation' */
  family: string;
  /** processing category, e.g. 'transient / event' */
  category: string;
  /** bumped when the DSP changes so old renders can be told apart */
  version: number;
  /** uses randomness: a seed parameter makes every render repeatable */
  stochastic: boolean;
  /** what it needs besides the sound, if anything */
  needs?: string;
  /** what it actually does, step by step */
  dsp: string;
  /** what it suits, and where it fails */
  limits: string;
}

/** Modulation of one number parameter (an LFO or a random source). */
export interface ModSpec {
  shape: 'sine' | 'tri' | 'square' | 'saw' | 'ramp' | 'sh' | 'fluct' | 'quant' | 'drawn';
  /** 'hz' = rate in Hz; 'across' = a number of cycles across the whole sound */
  sync: 'hz' | 'across';
  rate: number;
  cycles: number;
  /** fraction of the parameter's whole range, swung either side of its slider value */
  depth: number;
  phase: number;
  seed: number;
  levels: number;
  curve: string;
}

export interface ModuleInstance {
  uid: string;
  moduleId: string;
  params: Values;
  enabled: boolean;
  /** parameters that are modulated over time, by parameter id */
  mods?: Record<string, ModSpec>;
  /** renders spread over a modulated parameter's travel (more = smoother, slower) */
  modSteps?: number;
  /** output gain after the processor, in dB (missing = 0) */
  gain?: number;
}
