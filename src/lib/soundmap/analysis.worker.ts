import { describe } from './features';
import type { Features } from './features';
import { findPoints } from './points';
import type { Point } from './points';

/** `kind: 'points'` finds the change points of a file (slow reading); without it, the sound-map features */
export interface AnalyseRequest { id: string; x: Float32Array; sr: number; kind?: 'points' }
export type AnalyseReply = { id: string; features: Features } | { id: string; points: Point[] } | { id: string; error: string };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<AnalyseRequest>) => void) | null;
  postMessage: (m: AnalyseReply) => void;
};

scope.onmessage = (e) => {
  const { id, x, sr, kind } = e.data;
  try { scope.postMessage(kind === 'points' ? { id, points: findPoints(x, sr) } : { id, features: describe(x, sr) }); }
  catch (err) { scope.postMessage({ id, error: err instanceof Error ? err.message : 'analysis failed' }); }
};
