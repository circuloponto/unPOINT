import type { GrmEngine } from './engine';
export class Base implements GrmEngine {
  constructor(sr: number);
  post: ((m: unknown) => void) | null;
  mode: string;
  playing: boolean;
  msg(d: Record<string, unknown>): void;
  viz(): Record<string, unknown>;
  process(iL: Float32Array | undefined, iR: Float32Array | undefined, oL: Float32Array, oR: Float32Array, n: number): void;
}
export class Engine extends Base {
  static map(k: string, n: number): number;
  static rate(n: number): number;
  static cyc(n: number): number;
  static note(f: number): number;
  static secs(n: number): number;
}
