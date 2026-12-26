/**
 * The 2D layout, in a worker. `fit` standardises the feature vectors (zero mean, unit variance; a feature with no
 * variation counts as 0), weights them and runs UMAP with a fixed seed. `place` puts new sounds into that layout with
 * the same scaling, without moving the others.
 */
import { UMAP } from 'umap-js';

export type MapRequest =
  | { req: number; type: 'fit'; vectors: number[][]; weights: number[]; seed: number }
  | { req: number; type: 'place'; vectors: number[][] };
export type MapReply = { req: number; positions: number[][] } | { req: number; error: string };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<MapRequest>) => void) | null;
  postMessage: (m: MapReply) => void;
};

const seeded = (seed: number) => { let s = seed | 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

let model: UMAP | null = null;
let mean: number[] = [];
let sd: number[] = [];
let w: number[] = [];
const scale = (v: number[]) => v.map((x, i) => (sd[i] > 1e-9 ? ((x - mean[i]) / sd[i]) * w[i] : 0));

scope.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'fit') {
      const X = m.vectors;
      const d = X[0].length;
      mean = Array.from({ length: d }, (_, i) => X.reduce((a, v) => a + v[i], 0) / X.length);
      sd = Array.from({ length: d }, (_, i) => Math.sqrt(X.reduce((a, v) => a + (v[i] - mean[i]) ** 2, 0) / X.length));
      w = m.weights;
      model = new UMAP({ nComponents: 2, nNeighbors: Math.max(2, Math.min(15, X.length - 1)), minDist: 0.1, random: seeded(m.seed) });
      scope.postMessage({ req: m.req, positions: model.fit(X.map(scale)) });
    } else {
      if (!model) throw new Error('no layout yet');
      scope.postMessage({ req: m.req, positions: model.transform(m.vectors.map(scale)) as number[][] });
    }
  } catch (err) {
    scope.postMessage({ req: m.req, error: err instanceof Error ? err.message : 'layout failed' });
  }
};
