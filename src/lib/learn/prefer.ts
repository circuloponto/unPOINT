/* Learning: the personal preference model. A small ranking model trained on your comparisons:
   the chance that A is preferred to B is sigmoid(score(A) - score(B)), with score = weights · development.
   It says what you tend to prefer; it is not a measure of quality. */
import { scaleOf, scaled } from './relate';

export interface Pair { a: string; b: string; choice: 'a' | 'b' | 'both' | 'neither' | 'unsure'; at: number }
export interface PrefModel { version: number; trainedAt: number; mu: number[]; sd: number[]; w: number[]; boots: number[][]; pairs: number; held: number | null }
type Row = { d: number[]; y: number; wt: number };

const sig = (x: number) => 1 / (1 + Math.exp(-x));

function fit(rows: Row[], dims: number): number[] {
  const w = new Array<number>(dims).fill(0);
  const lam = 0.5;
  for (let it = 0; it < 250; it++) {
    const g = w.map((v) => lam * v);
    let tw = 0;
    for (const r of rows) {
      let z = 0;
      for (let i = 0; i < dims; i++) z += w[i] * r.d[i];
      const e = (sig(z) - r.y) * r.wt;
      for (let i = 0; i < dims; i++) g[i] += e * r.d[i];
      tw += r.wt;
    }
    for (let i = 0; i < dims; i++) w[i] -= (0.3 / Math.max(1, tw)) * g[i];
  }
  return w;
}

/** deterministic pseudo-random numbers, so training twice on the same data gives the same model */
function rng(seed: number) { let s = seed >>> 0 || 1; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

/**
 * devs: the development of every excerpt; ratings add weak comparisons (a liked excerpt over a disliked one).
 * "both" and "neither" count as a tie; "unsure" comparisons are kept but not trained on.
 */
export function trainPref(devs: Record<string, number[]>, pairs: Pair[], ratings: Record<string, string | undefined>, prevVersion: number): PrefModel | null {
  const ids = Object.keys(devs);
  if (ids.length < 2) return null;
  const sc = scaleOf(ids.map((i) => devs[i]));
  const X: Record<string, number[]> = {};
  for (const i of ids) X[i] = scaled(devs[i], sc);
  const dims = sc.mu.length;
  const diff = (a: string, b: string) => X[a].map((v, i) => v - X[b][i]);
  const strong: Row[] = [];
  for (const p of pairs) {
    if (!X[p.a] || !X[p.b] || p.choice === 'unsure') continue;
    strong.push({ d: diff(p.a, p.b), y: p.choice === 'a' ? 1 : p.choice === 'b' ? 0 : 0.5, wt: 1 });
  }
  const weak: Row[] = [];
  const liked = ids.filter((i) => ratings[i] === 'liked');
  const lower = ids.filter((i) => ratings[i] === 'disliked' || ratings[i] === 'interesting');
  for (const a of liked) for (const b of lower) weak.push({ d: diff(a, b), y: 1, wt: (ratings[b] === 'disliked' ? 0.5 : 0.25) / Math.max(1, Math.sqrt(liked.length * lower.length) / 3) });
  const rows = [...strong, ...weak];
  if (!rows.length) return null;
  const w = fit(rows, dims);
  // how sure: the same training on resampled data; where these models disagree about an excerpt, the model is unsure about it
  const r = rng(rows.length * 7919 + dims);
  const boots: number[][] = [];
  for (let b = 0; b < 10; b++) boots.push(fit(rows.map(() => rows[Math.floor(r() * rows.length)]), dims));
  // held-out check: each decided comparison predicted by a model that never saw it
  const decided = strong.filter((x) => x.y !== 0.5);
  let held: number | null = null;
  if (decided.length >= 6 && decided.length <= 80) {
    let ok = 0;
    for (const t of decided) {
      const wi = fit(rows.filter((x) => x !== t), dims);
      const z = wi.reduce((s, v, i) => s + v * t.d[i], 0);
      if (z > 0 === (t.y === 1)) ok++;
    }
    held = ok / decided.length;
  }
  return { version: prevVersion + 1, trainedAt: Date.now(), mu: sc.mu, sd: sc.sd, w, boots, pairs: strong.length, held };
}

/** the predicted preference of an excerpt (higher = more likely preferred) and how unsure the model is about it */
export function scoreOf(m: PrefModel, dev: number[]): { score: number; unsure: number } {
  if (dev.length !== m.w.length) return { score: 0, unsure: 1 };
  const x = dev.map((v, i) => (v - m.mu[i]) / m.sd[i]);
  const dot = (w: number[]) => w.reduce((s, v, i) => s + v * x[i], 0);
  const bs = m.boots.map(dot);
  const mb = bs.reduce((s, v) => s + v, 0) / Math.max(1, bs.length);
  return { score: dot(m.w), unsure: Math.sqrt(bs.reduce((s, v) => s + (v - mb) * (v - mb), 0) / Math.max(1, bs.length)) };
}
