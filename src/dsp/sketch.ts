import { resample } from './path';
import { convolve } from './space';
import type { Audio } from './types';
import { clamp } from './util';

export interface SketchNode {
  id: string;
  soundId: string;
  x: number;
  y: number;
  /** MIDI note that triggers it */
  key: number | null;
  level: number;
  /** seconds added to its start */
  offset: number;
  /** nodes sharing a group play together */
  group?: string;
}
export type LinkKind = 'chain' | 'interact';
export type Rating = '' | 'works' | 'maybe' | 'no';
export interface SketchLink {
  id: string;
  from: string;
  to: string;
  kind: LinkKind;
  /** chain: seconds between the end of the first and the start of the second (negative = overlap) */
  gap: number;
  join: 'plain' | 'cross';
  /** interact: what the first does to the second */
  act: 'duck' | 'filter' | 'convolve' | 'ring';
  amount: number;
  rating: Rating;
  note: string;
  /** the note last copied to the diary */
  diaried?: string;
}
export interface SketchProject {
  name: string;
  nodes: SketchNode[];
  links: SketchLink[];
  wanderSteps: number;
  selNode: string | null;
  selLink: string | null;
}

export const defaultSketch = (): SketchProject => ({ name: 'sketch_01', nodes: [], links: [], wanderSteps: 6, selNode: null, selLink: null });

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (n: number) => `${NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
export const ACT_LABEL: Record<SketchLink['act'], string> = { duck: 'ducks', filter: 'env → filter', convolve: 'convolves', ring: 'ring-mods' };

export interface SketchResult {
  audio: Audio;
  stems: { name: string; ch: Float32Array[]; start: number }[];
  parents: string[];
  description: string;
}

interface Placement {
  node: SketchNode;
  name: string;
  start: number; // samples
  fadeIn: number;
  fadeOut: number;
  data: Float32Array[]; // two channels, unplaced
}

const stereo = (a: Audio, sr: number): Float32Array[] => {
  const ch = a.ch.map((d) => resample(d, a.sr, sr));
  return ch.length >= 2 ? [ch[0], ch[1]] : [ch[0], ch[0]];
};

const envelope = (x: Float32Array, sr: number): Float32Array => {
  const o = new Float32Array(x.length);
  const att = 1 - Math.exp(-1 / (0.005 * sr));
  const rel = 1 - Math.exp(-1 / (0.15 * sr));
  let e = 0;
  let peak = 1e-9;
  for (let i = 0; i < x.length; i++) {
    const v = Math.abs(x[i]);
    e += (v > e ? att : rel) * (v - e);
    o[i] = e;
    if (e > peak) peak = e;
  }
  for (let i = 0; i < o.length; i++) o[i] /= peak;
  return o;
};

/** Walks the sketch's links at random from a node, returning the nodes visited with the gap before each. */
function wanderWalk(p: SketchProject, start: string, steps: number, rand: () => number): { id: string; gap: number }[] {
  const walk = [{ id: start, gap: 0 }];
  let cur = start;
  for (let i = 0; i < steps; i++) {
    const out = p.links.filter((l) => l.from === cur).map((l) => ({ id: l.to, gap: l.kind === 'chain' ? l.gap : 0.05 }));
    const inn = p.links.filter((l) => l.to === cur).map((l) => ({ id: l.from, gap: l.kind === 'chain' ? l.gap : 0.05 }));
    const pool = out.length ? [...out, ...out, ...inn] : inn; // outgoing links are likelier
    if (!pool.length) break;
    const next = pool[Math.floor(rand() * pool.length)];
    walk.push(next);
    cur = next.id;
  }
  return walk;
}

export async function renderSketch(
  p: SketchProject,
  audioOf: (id: string) => Promise<Audio | null>,
  opts: { from?: string | null; wander?: boolean; rand?: () => number } = {},
): Promise<SketchResult> {
  if (!p.nodes.length) throw new Error('the field is empty: drag some sounds onto it');
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const first = p.nodes.map((n) => audioOf(n.soundId));
  const loaded = await Promise.all(first);
  const sr = loaded.find(Boolean)?.sr ?? 44100;
  const data = new Map<string, Float32Array[]>();
  p.nodes.forEach((n, i) => {
    const a = loaded[i];
    if (a) data.set(n.id, stereo(a, sr));
  });
  const lenOf = (id: string) => data.get(id)?.[0].length ?? 0;

  const placements: Placement[] = [];
  let description = '';

  if (opts.wander) {
    const startId = opts.from ?? p.selNode ?? p.nodes[0].id;
    const walk = wanderWalk(p, startId, p.wanderSteps, opts.rand ?? Math.random);
    let t = 0;
    walk.forEach((w, k) => {
      const node = byId.get(w.id);
      const d = data.get(w.id);
      if (!node || !d) return;
      const start = Math.max(0, t + Math.round(w.gap * sr * (k ? 1 : 0)));
      placements.push({ node, name: `${node.id}_${k}`, start, fadeIn: k ? Math.round(0.01 * sr) : 0, fadeOut: Math.round(0.01 * sr), data: d });
      t = start + d[0].length;
    });
    description = `wander: ${walk.length} steps`;
  } else {
    // which nodes take part: everything, or what a triggered node sets off
    let inSet = new Set(p.nodes.map((n) => n.id));
    if (opts.from) {
      const s = new Set<string>([opts.from]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const n of p.nodes) {
          if (s.has(n.id) || !n.group) continue;
          if (p.nodes.some((m) => s.has(m.id) && m.group === n.group)) (s.add(n.id), (grew = true));
        }
        for (const l of p.links) if (l.kind === 'chain' && s.has(l.from) && !s.has(l.to)) (s.add(l.to), (grew = true));
      }
      for (const l of p.links) if (l.kind === 'interact' && s.has(l.to)) s.add(l.from); // what acts on them
      inSet = s;
    }
    const nodes = p.nodes.filter((n) => inSet.has(n.id) && data.has(n.id));
    const incoming = new Map<string, SketchLink>();
    for (const l of p.links) if (l.kind === 'chain' && inSet.has(l.from) && inSet.has(l.to) && !incoming.has(l.to)) incoming.set(l.to, l);
    const memo = new Map<string, number>();
    const busy = new Set<string>();
    const base = (id: string): number => {
      const l = incoming.get(id);
      if (!l) return 0;
      return Math.max(0, startOf(l.from) + lenOf(l.from) + Math.round(l.gap * sr));
    };
    const startOf = (id: string): number => {
      if (memo.has(id)) return memo.get(id)!;
      if (busy.has(id)) return 0; // a loop of links: break it here
      busy.add(id);
      const n = byId.get(id)!;
      const mates = n.group ? nodes.filter((m) => m.group === n.group) : [n];
      const v = Math.min(...mates.map((m) => base(m.id))) + Math.round(n.offset * sr);
      busy.delete(id);
      memo.set(id, Math.max(0, v));
      return memo.get(id)!;
    };
    for (const n of nodes) {
      const l = incoming.get(n.id);
      const out = p.links.find((k) => k.kind === 'chain' && k.from === n.id && inSet.has(k.to));
      let fadeIn = 0;
      let fadeOut = 0;
      const x = (k: SketchLink) => Math.round((k.gap < 0 ? -k.gap : 0.01) * sr);
      if (l && l.join === 'cross') fadeIn = x(l);
      if (out && out.join === 'cross') fadeOut = x(out);
      placements.push({ node: n, name: n.id, start: startOf(n.id), fadeIn, fadeOut, data: data.get(n.id)! });
    }
    description = opts.from ? 'triggered' : 'sketch';
  }
  if (!placements.length) throw new Error('nothing to play');

  // each placement becomes a full-length pair of arrays
  let total = 0;
  for (const pl of placements) total = Math.max(total, pl.start + pl.data[0].length);
  if (total > sr * 900) throw new Error('the sketch is longer than 15 minutes');
  let arrays = placements.map((pl) => {
    const out = [new Float32Array(total), new Float32Array(total)];
    const n = pl.data[0].length;
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < n; i++) {
        let g = pl.node.level;
        if (pl.fadeIn && i < pl.fadeIn) g *= Math.sin((i / pl.fadeIn) * Math.PI * 0.5);
        if (pl.fadeOut && i >= n - pl.fadeOut) g *= Math.cos(((i - (n - pl.fadeOut)) / pl.fadeOut) * Math.PI * 0.5);
        out[c][pl.start + i] = pl.data[c][i] * g;
      }
    }
    return out;
  });

  // interactions: the first node acts on the second
  if (!opts.wander) {
    const idx = new Map<string, number>();
    placements.forEach((pl, i) => {
      if (!idx.has(pl.node.id)) idx.set(pl.node.id, i);
    });
    for (const l of p.links) {
      if (l.kind !== 'interact') continue;
      const si = idx.get(l.from);
      const ti = idx.get(l.to);
      if (si === undefined || ti === undefined || si === ti) continue;
      const src = arrays[si];
      const tgt = arrays[ti];
      const srcMono = new Float32Array(total);
      for (let i = 0; i < total; i++) srcMono[i] = (src[0][i] + src[1][i]) * 0.5;
      const amt = clamp(l.amount, 0, 1);
      if (l.act === 'duck') {
        const env = envelope(srcMono, sr);
        for (const ch of tgt) for (let i = 0; i < total; i++) ch[i] *= 1 - 0.95 * amt * Math.min(1, env[i] * 1.5);
      } else if (l.act === 'filter') {
        const env = envelope(srcMono, sr);
        for (const ch of tgt) {
          let a1 = 0;
          let a2 = 0;
          for (let i = 0; i < total; i++) {
            const fc = Math.min(sr * 0.45, 120 * Math.pow(150, 1 - amt * (1 - env[i])));
            const a = 1 - Math.exp((-2 * Math.PI * fc) / sr);
            a1 += a * (ch[i] - a1);
            a2 += a * (a1 - a2);
            ch[i] = a2;
          }
        }
      } else if (l.act === 'ring') {
        let pk = 1e-9;
        for (let i = 0; i < total; i++) pk = Math.max(pk, Math.abs(srcMono[i]));
        for (const ch of tgt) for (let i = 0; i < total; i++) ch[i] = ch[i] * (1 - amt) + ch[i] * (srcMono[i] / pk) * amt * 1.6;
      } else {
        // convolve: the first node's opening seconds act as the impulse response
        const sd = data.get(l.from)!;
        const m = Math.min(sd[0].length, Math.round(2 * sr));
        const ir = new Float32Array(m);
        let e = 0;
        for (let i = 0; i < m; i++) {
          ir[i] = (sd[0][i] + sd[1][i]) * 0.5;
          e += ir[i] * ir[i];
        }
        const g = e > 0 ? 1 / Math.sqrt(e) : 1;
        for (let i = 0; i < m; i++) ir[i] *= g;
        const wet = tgt.map((ch) => convolve(ch, ir));
        const rms = (d: Float32Array) => Math.sqrt(d.reduce((s, v) => s + v * v, 0) / Math.max(1, d.length));
        const norm = rms(wet[0]) > 1e-9 ? rms(tgt[0]) / rms(wet[0]) : 1;
        const newLen = Math.max(total, wet[0].length);
        if (newLen > total) {
          arrays = arrays.map((x) => x.map((ch) => { const o = new Float32Array(newLen); o.set(ch); return o; }));
          total = newLen;
        }
        const t2 = arrays[ti];
        for (let c = 0; c < 2; c++) for (let i = 0; i < total; i++) t2[c][i] = t2[c][i] * (1 - amt) + (wet[c][i] ?? 0) * norm * amt;
      }
    }
  }
  return finish(placements, arrays, sr, description);
}

function finish(placements: Placement[], arrays: Float32Array[][], sr: number, description: string): SketchResult {
  const total = arrays[0][0].length;
  const L = new Float32Array(total);
  const R = new Float32Array(total);
  for (const a of arrays) {
    for (let i = 0; i < total; i++) {
      L[i] += a[0][i];
      R[i] += a[1][i];
    }
  }
  let pk = 1e-9;
  for (let i = 0; i < total; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
  const g = pk > 0.95 ? 0.9 / pk : 1;
  if (g !== 1) for (let i = 0; i < total; i++) (L[i] *= g, (R[i] *= g));
  return {
    audio: { ch: [L, R], sr },
    stems: placements.map((pl, i) => ({ name: pl.name, start: pl.start, ch: arrays[i].map((c) => (g !== 1 ? c.map((v) => v * g) : c)) })),
    parents: [...new Set(placements.map((pl) => pl.node.soundId))],
    description,
  };
}

