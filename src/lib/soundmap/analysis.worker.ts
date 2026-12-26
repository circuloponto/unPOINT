import { describe } from './features';
import type { Features } from './features';

export interface AnalyseRequest { id: string; x: Float32Array; sr: number }
export type AnalyseReply = { id: string; features: Features } | { id: string; error: string };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<AnalyseRequest>) => void) | null;
  postMessage: (m: AnalyseReply) => void;
};

scope.onmessage = (e) => {
  const { id, x, sr } = e.data;
  try { scope.postMessage({ id, features: describe(x, sr) }); }
  catch (err) { scope.postMessage({ id, error: err instanceof Error ? err.message : 'analysis failed' }); }
};
