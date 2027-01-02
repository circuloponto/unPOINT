export type NumRow = [key: string, label: string, min: number, max: number, step: number, def: number, unit: string];
export type SelRow = [key: string, label: string, def: string, options: [string, string][]];
export interface FxDef { id: string; cat: string; name: string; about: string; time?: boolean; fft?: number; rand?: boolean; p: NumRow[]; s?: SelRow[] }
export const FX: FxDef[];
export const SCALES: Record<string, { name: string; c: number[] }>;
/** every control of one process: its own, then the ones all processes share */
export function params(id: string): { p: NumRow[]; s: SelRow[] };
export class Engine {
  constructor(sr: number);
  set(id: string, vals?: Record<string, number | string>, custom?: number[]): void;
  latency(): number;
  process(iL: Float32Array | undefined, iR: Float32Array | undefined, oL: Float32Array, oR: Float32Array, n: number): void;
}
