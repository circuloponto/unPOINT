import type { GrmEngine } from './engine';
export class Engine implements GrmEngine {
  constructor(sr: number);
  post: ((m: unknown) => void) | null;
  msg(d: Record<string, unknown>): void;
  viz(): Record<string, unknown>;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}
