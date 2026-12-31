/* Learning: how an excerpt develops. From the rows over time, a fixed list of numbers (the development) that can be compared,
   grouped and learned from, and a few tendencies in words with a confidence. The tendencies say what can be measured in the
   sound; they say nothing about how the passage was made or what its composer meant. */
import { CHANNELS, DIMS, column, type Rep } from './represent';

export const DEV_VERSION = 'development-1';
export interface Tendency { key: string; text: string; conf: number; at?: number }

const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const sdev = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((v) => (v - m) * (v - m)))); };
/** the total change a straight line through the values makes from start to end */
const slope = (a: number[]) => {
  const n = a.length;
  if (n < 3) return 0;
  const mx = (n - 1) / 2, my = mean(a);
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (i - mx) * (a[i] - my); den += (i - mx) * (i - mx); }
  return den > 0 ? (num / den) * (n - 1) : 0;
};
const corr = (a: number[], b: number[]) => {
  const ma = mean(a), mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da > 1e-9 && db > 1e-9 ? num / Math.sqrt(da * db) : 0;
};
const c01 = (v: number) => Math.max(0, Math.min(1, v));

export const DEV_NAMES: string[] = [
  ...CHANNELS.flatMap((c) => [`${c}: average`, `${c}: variation`, `${c}: trend`]),
  'sudden rises per minute', 'sudden drops per minute', 'interruptions per minute', 'points of novelty per minute', 'recurrence',
  'independence of the bands', 'bands coming together', 'level and brightness move together', 'continuity', 'difference between start and end', 'where the loudest point is',
];

export function develop(rep: Rep): { dev: number[]; tendencies: Tendency[]; novelty: number[] } {
  const cols = CHANNELS.map((_, c) => column(rep, c));
  const n = rep.n;
  const mins = Math.max(1 / 60, (n * rep.hop) / 60);
  const dev: number[] = [];
  for (const col of cols) dev.push(mean(col), sdev(col), slope(col));
  const lev = cols[0];
  // sudden changes of level, and drops that come back within two seconds (interruptions)
  let rises = 0, drops = 0, inter = 0, biggest = 0, biggestAt = -1;
  const back = Math.round(2 / rep.hop);
  for (let i = 1; i < n; i++) {
    const d = lev[i] - lev[i - 1];
    if (d > 0.15) rises++;
    if (d < -0.15) {
      drops++;
      let returned = false;
      for (let j = i + 1; j <= Math.min(n - 1, i + back); j++) if (lev[j] >= lev[i - 1] - 0.05) { returned = true; break; }
      if (returned) inter++;
      else if (-d > biggest) { biggest = -d; biggestAt = i * rep.hop; }
    }
  }
  // novelty: how far each row is from the one before
  const novelty: number[] = [0];
  for (let i = 1; i < n; i++) {
    let s = 0;
    for (let c = 0; c < DIMS; c++) { const d = rep.data[i * DIMS + c] - rep.data[(i - 1) * DIMS + c]; s += d * d; }
    novelty.push(Math.sqrt(s));
  }
  const nm = mean(novelty), ns = sdev(novelty);
  let peaks = 0;
  for (let i = 1; i < n - 1; i++) if (novelty[i] > nm + 1.5 * ns && novelty[i] >= novelty[i - 1] && novelty[i] >= novelty[i + 1]) peaks++;
  // recurrence: rows more than three seconds apart that are close to one another (on at most 240 rows)
  const stepR = Math.max(1, Math.floor(n / 240));
  const lag = Math.round(3 / rep.hop);
  const dists: number[] = [];
  for (let i = 0; i < n; i += stepR) for (let j = i + lag; j < n; j += stepR) {
    let s = 0;
    for (let c = 0; c < DIMS; c++) { const d = rep.data[i * DIMS + c] - rep.data[j * DIMS + c]; s += d * d; }
    dists.push(Math.sqrt(s));
  }
  const sorted = [...dists].sort((a, b) => a - b);
  const med = sorted.length ? sorted[sorted.length >> 1] : 0;
  const recur = dists.length ? dists.filter((d) => d < med * 0.4).length / dists.length : 0;
  // the three bands as levels of their own: do they move together?
  const band = [6, 7, 8].map((c) => cols[c].map((v, i) => v * lev[i]));
  const together = (a: number, b: number) => (Math.abs(corr(band[0].slice(a, b), band[1].slice(a, b))) + Math.abs(corr(band[1].slice(a, b), band[2].slice(a, b))) + Math.abs(corr(band[0].slice(a, b), band[2].slice(a, b)))) / 3;
  const indep = 1 - together(0, n);
  const converge = n >= 16 ? together(n >> 1, n) - together(0, n >> 1) : 0;
  const lb = corr(lev, cols[1]);
  const cont = lev.filter((v) => v > 0.15).length / n;
  const third = Math.max(1, Math.floor(n / 3));
  let se = 0;
  for (let c = 0; c < DIMS; c++) { const d = mean(cols[c].slice(0, third)) - mean(cols[c].slice(n - third)); se += d * d; }
  const loudAt = n > 1 ? lev.indexOf(Math.max(...lev)) / (n - 1) : 0;
  dev.push(rises / mins / 30, drops / mins / 30, inter / mins / 20, peaks / mins / 30, recur, indep, converge, lb, cont, Math.sqrt(se), loudAt);

  const T: Tendency[] = [];
  const add = (key: string, text: string, conf: number, at?: number) => { if (conf >= 0.3) T.push({ key, text, conf: c01(conf), at }); };
  const sl = (c: number) => dev[c * 3 + 2];
  add('accumulation', 'level and activity build up', Math.min(sl(0) / 0.25, 1) * 0.6 + c01(sl(5) / 0.2) * 0.4);
  add('thinning', 'the passage thins out', Math.min(-sl(0) / 0.25, 1) * 0.6 + c01(-sl(5) / 0.2) * 0.4);
  add('abrupt_reduction', 'a sudden reduction that does not come back', biggest / 0.4, biggestAt >= 0 ? biggestAt : undefined);
  add('interruption', `a continuing sound is interrupted (${inter} time${inter === 1 ? '' : 's'})`, cont > 0.6 ? inter / mins / 6 + (inter > 0 ? 0.3 : 0) : 0);
  add('inner_change', 'the texture goes on while its inside changes', cont > 0.9 ? c01(1 - dev[1] / 0.12) * c01((dev[4 * 3] + dev[1 * 3 + 1] * 2) / 0.35) : 0);
  add('independent_layers', 'low, middle and high move independently', cont > 0.7 ? c01((indep - 0.45) / 0.4) : 0);
  add('convergence', 'separate movements come together', converge / 0.35);
  add('divergence', 'movements that went together drift apart', -converge / 0.35);
  add('recurrence', 'something comes back, varied', c01(recur / 0.12) * c01(peaks / mins / 4));
  add('brightening', 'the sound grows brighter', sl(1) / 0.2);
  add('darkening', 'the sound grows darker', -sl(1) / 0.2);
  let soft = 0;
  for (let i = 1; i < n; i++) if (lev[i] - lev[i - 1] > 0.08 && cols[5][i] === 0 && cols[5][i - 1] === 0) soft++;
  add('emergence', 'sound appears without an attack, as if out of another', soft / mins / 8);
  add('perspective', 'the width of the space changes', dev[9 * 3] > 0.02 ? Math.max(Math.abs(sl(9)) / 0.2, dev[9 * 3 + 1] / 0.15) : 0);
  T.sort((a, b) => b.conf - a.conf);
  return { dev, tendencies: T, novelty };
}

/** developments put on a common scale (each number minus the average, over the spread, of all the excerpts) */
export function scaleOf(all: number[][]): { mu: number[]; sd: number[] } {
  const d = all[0]?.length ?? 0;
  const mu: number[] = [], sd: number[] = [];
  for (let c = 0; c < d; c++) { const col = all.map((r) => r[c]); mu.push(mean(col)); sd.push(Math.max(1e-3, sdev(col))); }
  return { mu, sd };
}
export const scaled = (x: number[], s: { mu: number[]; sd: number[] }) => x.map((v, i) => (v - s.mu[i]) / s.sd[i]);
export const distance = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) * (v - b[i]), 0) / Math.max(1, a.length));

/** groups of excerpts that develop alike (k-means, started from spread-out members; the same input gives the same groups) */
export function groups(rows: number[][], k: number): number[] {
  const n = rows.length;
  if (n === 0) return [];
  k = Math.max(1, Math.min(k, n));
  const cent: number[][] = [rows[0]];
  while (cent.length < k) {
    let best = 0, bd = -1;
    for (let i = 0; i < n; i++) { const d = Math.min(...cent.map((c) => distance(rows[i], c))); if (d > bd) { bd = d; best = i; } }
    cent.push(rows[best]);
  }
  let lab = new Array<number>(n).fill(0);
  for (let it = 0; it < 30; it++) {
    const next = rows.map((r) => { let b = 0, bd = Infinity; cent.forEach((c, j) => { const d = distance(r, c); if (d < bd) { bd = d; b = j; } }); return b; });
    for (let j = 0; j < k; j++) {
      const mine = rows.filter((_, i) => next[i] === j);
      if (mine.length) cent[j] = mine[0].map((_, c) => mean(mine.map((r) => r[c])));
    }
    if (next.every((v, i) => v === lab[i])) { lab = next; break; }
    lab = next;
  }
  return lab;
}
