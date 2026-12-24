import type { GrmEngine } from './engine';
export class Engine implements GrmEngine {
  constructor(sr: number);
  post: ((m: unknown) => void) | null;
  mode: string;
  playing: boolean;
  msg(d: Record<string, unknown>): void;
  viz(): Record<string, unknown>;
  process(iL: Float32Array | undefined, iR: Float32Array | undefined, oL: Float32Array, oR: Float32Array, n: number): void;
  static map(k: string, n: number): number;
}
