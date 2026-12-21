/**
 * Reel-and-genes instrument (after the Make Noise Morphagene's manual). One recorded reel is divided into splices;
 * the machine plays short "genes" read from the current splice. The same gene planner drives the live player
 * (Web Audio scheduling) and the offline render that is committed to the library, so what you hear is what is saved.
 *
 * Controls (this app's reading of the hardware ones):
 *  size     Gene-Size: 1 = the whole splice, down to 8 ms (exponential)
 *  slide    where in the splice the genes are taken from, 0..1
 *  morph    0 gaps between genes (to 4x apart) | 0.25 back to back | 0.5 two overlapping layers | 0.75 four layers | 1 four layers with random-pitch ghost genes
 *  organize which splice plays (1-based), and what happens when it has played: hold, advance to the next, or jump randomly
 *  vari     Vari-Speed: pitch of genes and speed of the scan; negative plays backwards
 *  scan     how fast the read position travels through the splice, as a multiple of Vari-Speed (0 = frozen at Slide)
 */
import { cubic, rng } from './util';

export interface MorphParams {
  size: number;
  slide: number;
  morph: number;
  organize: number;
  orgMode: 'hold' | 'advance' | 'random';
  vari: number;
  scan: number;
}

export const DEFAULT_MORPH: MorphParams = { size: 0.6, slide: 0.3, morph: 0.4, organize: 1, orgMode: 'hold', vari: 1, scan: 0 };

export interface Gene {
  /** when it starts, seconds from the start of playing */
  at: number;
  /** read start, seconds in the reel */
  src: number;
  /** length of reel read, seconds */
  len: number;
  /** playback rate, > 0 */
  rate: number;
  reverse: boolean;
  gain: number;
  /** splice it reads inside (reading wraps there) */
  a: number;
  b: number;
  /** output duration */
  dur: number;
}

export interface PlanState {
  next: number;
  splice: number;
  scanOffset: number;
  inSplice: number;
  lastOrganize: number;
  rand: () => number;
}
export const newPlan = (seed = 1): PlanState => ({ next: 0, splice: -1, scanOffset: 0, inSplice: 0, lastOrganize: -1, rand: rng(seed) });

/** spliceEdges: sorted marker times in seconds including 0 and the reel length */
export function spliceList(edges: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < edges.length; i++) if (edges[i + 1] - edges[i] > 0.002) out.push([edges[i], edges[i + 1]]);
  return out;
}

const MIN_GENE = 0.008;

/** overlap factor from Morph: spacing = geneDuration / factor */
export function overlapOf(morph: number): number {
  if (morph < 0.25) return 0.25 + (morph / 0.25) * 0.75; // 0.25 (gaps) .. 1 (touching)
  if (morph < 0.5) return 1 + ((morph - 0.25) / 0.25) * 1; // 1 .. 2
  if (morph < 0.75) return 2 + ((morph - 0.5) / 0.25) * 2; // 2 .. 4
  return 4;
}

/** plans every gene that starts before `upto` seconds */
export function planGenes(splices: [number, number][], p: MorphParams, st: PlanState, upto: number): Gene[] {
  const genes: Gene[] = [];
  if (!splices.length) return genes;
  const n = splices.length;
  const want = Math.min(n - 1, Math.max(0, Math.round(p.organize) - 1));
  if (st.lastOrganize !== p.organize || st.splice < 0 || st.splice >= n) {
    st.splice = want;
    st.lastOrganize = p.organize;
    st.scanOffset = 0;
    st.inSplice = 0;
  }
  let guard = 0;
  while (st.next < upto && guard++ < 4000) {
    const [a, b] = splices[st.splice];
    const L = b - a;
    const maxLen = Math.min(L, 12);
    const len = Math.max(MIN_GENE, Math.min(maxLen, maxLen * Math.pow(MIN_GENE / maxLen, 1 - p.size)));
    const rate = Math.max(0.02, Math.abs(p.vari));
    const reverse = p.vari < 0;
    const f = overlapOf(p.morph);
    let r = rate;
    let ghost = false;
    if (p.morph > 0.75 && st.rand() < (p.morph - 0.75) * 4) {
      r = rate * Math.pow(2, ((st.rand() * 2 - 1) * 12 * (p.morph - 0.75) * 4) / 12);
      ghost = true;
    }
    const dur = len / r;
    const pos = (((p.slide * L + st.scanOffset) % L) + L) % L;
    genes.push({ at: st.next, src: a + pos, len, rate: r, reverse, gain: (f > 1 ? 1 / Math.sqrt(f) : 1) * (ghost ? 0.7 : 1), a, b, dur });
    const spacing = Math.max(0.002, dur / f);
    st.next += spacing;
    st.scanOffset += p.scan * p.vari * spacing;
    st.inSplice += spacing;
    // after one trip through the splice at the current speed, organize decides what plays next
    const trip = L / Math.max(0.02, Math.abs(p.scan * p.vari) || rate);
    if (p.orgMode !== 'hold' && st.inSplice >= trip) {
      st.inSplice = 0;
      st.scanOffset = 0;
      st.splice = p.orgMode === 'advance' ? (st.splice + 1) % n : n > 1 ? (st.splice + 1 + Math.floor(st.rand() * (n - 1))) % n : 0;
    }
  }
  return genes;
}

/** offline render of `seconds` of the machine (the committed sound) */
export function renderMorph(ch: Float32Array[], sr: number, edges: number[], p: MorphParams, seconds: number, seed = 1): Float32Array[] {
  const splices = spliceList(edges);
  const st = newPlan(seed);
  const genes = planGenes(splices, p, st, seconds);
  const total = Math.round(seconds * sr);
  const out = ch.map(() => new Float32Array(total));
  for (const g of genes) {
    const start = Math.round(g.at * sr);
    const n = Math.max(2, Math.round(g.dur * sr));
    const L = (g.b - g.a) * sr;
    const a = g.a * sr;
    const s0 = g.src * sr;
    for (let k = 0; k < n && start + k < total; k++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (k + 0.5)) / n);
      const off = k * g.rate * (g.reverse ? -1 : 1);
      const p2 = a + ((((s0 - a + off) % L) + L) % L);
      for (let c = 0; c < out.length; c++) out[c][start + k] += cubic(ch[c], p2) * w * g.gain;
    }
  }
  let pk = 0;
  for (const d of out) for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i]));
  const k = pk > 0.95 ? 0.9 / pk : 1;
  return k === 1 ? out : out.map((d) => d.map((x) => x * k));
}
