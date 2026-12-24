/** what every engine in this folder can do, whether it runs in a worklet or is rendered offline */
export interface GrmEngine {
  post: ((m: unknown) => void) | null;
  msg(d: Record<string, unknown>): void;
  viz(): Record<string, unknown>;
}
