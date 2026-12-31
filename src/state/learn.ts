/**
 * Learning: what the composer thinks of excerpts (reference works and Clatter's own performances), how each excerpt
 * develops, the preference model trained on that, and the relationships kept as knowledge. Everything stays in this
 * browser (and its disk copy); the audio itself lives with the Corpus, never anywhere else.
 */
import { create } from 'zustand';
import { store as db } from '../lib/db';
import { uid } from '../lib/format';
import type { Pair, PrefModel } from '../lib/learn/prefer';
import type { Tendency } from '../lib/learn/relate';
import type { Rep } from '../lib/learn/represent';
import type { Emb } from '../lib/learn/encoder';
import type { LongForm } from '../lib/learn/longform';

export type Rating = 'liked' | 'disliked' | 'interesting' | 'unsure';
export const RATINGS: [Rating, string][] = [['liked', 'like'], ['disliked', 'dislike'], ['interesting', 'interesting, not working'], ['unsure', 'not sure']];

/** one excerpt (a Corpus segment), by the segment's id */
export interface LearnItem {
  origin: 'reference' | 'generated';
  rating?: Rating;
  rep?: Rep;
  dev?: number[];
  tendencies?: Tendency[];
  devVersion?: string;
  /** the pretrained encoder's rows for this excerpt */
  emb?: Emb;
  /** a generated excerpt: Clatter's settings when it was kept, and the experiment it belongs to */
  settings?: Record<string, unknown>;
  experimentOf?: string;
  /** a generated excerpt: what made it (generator and model versions, and the sounds played in it with their times, paths and chains) */
  made?: { generator: string; at: number; seconds: number; model: number | null; seed: string; events: Record<string, unknown>[] };
}
/** a development kept as knowledge, with the excerpts that show it; it stays whether or not Clatter can produce it */
export interface Kept { id: string; name: string; createdAt: number; examples: string[]; dev: number[]; tendencies: Tendency[]; notes: string; analysisVersion: string }
export interface Experiment { id: string; relId: string; at: number; patch: Record<string, unknown>; /** proposed, varied or unfamiliar */ kind?: string }

/** the long form read from a whole work (by the work's id), and for each finding whether the composer hears it */
export interface LongRead { lf: LongForm; heard: Record<string, boolean> }

interface Data { items: Record<string, LearnItem>; pairs: Pair[]; model: PrefModel | null; kept: Kept[]; experiments: Experiment[]; long: Record<string, LongRead> }
interface LearnState extends Data {
  loaded: boolean;
  /** an experiment waiting for Clatter to apply it (not saved) */
  pending: { relId: string; name: string; patch: Record<string, unknown>; expId: string } | null;
  /** the experiment Clatter is running: the next performance kept for Learning belongs to it (not saved) */
  active: { expId: string; relId: string } | null;
  load: () => Promise<void>;
  setItem: (id: string, p: Partial<LearnItem>) => void;
  addPair: (p: Pair) => void;
  setModel: (m: PrefModel | null) => void;
  keep: (k: Omit<Kept, 'id' | 'createdAt'>) => void;
  updateKept: (id: string, p: Partial<Kept>) => void;
  removeKept: (id: string) => void;
  tryIt: (relId: string, name: string, patch: Record<string, unknown>, kind?: string) => void;
  takePending: () => LearnState['pending'];
  /** excerpts that were removed: their ratings, measurements and comparisons go, and they leave the kept relationships */
  forget: (ids: string[]) => void;
  setLong: (workId: string, lf: LongForm) => void;
  /** v: heard, not heard, or null to take the answer back */
  hear: (workId: string, findingId: string, v: boolean | null) => void;
}

export const useLearn = create<LearnState>((set, get) => {
  let timer: number | null = null;
  const persist = () => {
    if (timer != null) clearTimeout(timer);
    timer = window.setTimeout(() => {
      const { items, pairs, model, kept, experiments, long } = get();
      void db.saveLearn({ items, pairs, model, kept, experiments, long } satisfies Data);
    }, 400);
  };
  const upd = (f: (s: LearnState) => Partial<LearnState>) => { set(f); persist(); };
  return {
    items: {}, pairs: [], model: null, kept: [], experiments: [], long: {}, loaded: false, pending: null, active: null,
    async load() {
      if (get().loaded) return;
      const d = (await db.loadLearn()) as Partial<Data> | undefined;
      set({ items: d?.items ?? {}, pairs: d?.pairs ?? [], model: d?.model ?? null, kept: d?.kept ?? [], experiments: d?.experiments ?? [], long: d?.long ?? {}, loaded: true });
    },
    setItem: (id, p) => upd((s) => ({ items: { ...s.items, [id]: { origin: 'reference', ...s.items[id], ...p } } })),
    addPair: (p) => upd((s) => ({ pairs: [...s.pairs, p] })),
    setModel: (m) => upd(() => ({ model: m })),
    keep: (k) => upd((s) => ({ kept: [...s.kept, { ...k, id: uid(), createdAt: Date.now() }] })),
    updateKept: (id, p) => upd((s) => ({ kept: s.kept.map((x) => (x.id === id ? { ...x, ...p } : x)) })),
    removeKept: (id) => upd((s) => ({ kept: s.kept.filter((x) => x.id !== id) })),
    tryIt(relId, name, patch, kind) {
      const exp: Experiment = { id: uid(), relId, at: Date.now(), patch, kind };
      upd((s) => ({ experiments: [...s.experiments, exp] }));
      set({ pending: { relId, name, patch, expId: exp.id } });
    },
    forget: (ids) => upd((s) => {
      const gone = new Set(ids);
      return {
        items: Object.fromEntries(Object.entries(s.items).filter(([k]) => !gone.has(k))),
        pairs: s.pairs.filter((p) => !gone.has(p.a) && !gone.has(p.b)),
        kept: s.kept.map((k) => ({ ...k, examples: k.examples.filter((e) => !gone.has(e)) })),
      };
    }),
    setLong: (workId, lf) => upd((s) => ({ long: { ...s.long, [workId]: { lf, heard: {} } } })),
    hear: (workId, findingId, v) => upd((s) => {
      const cur = s.long[workId];
      if (!cur) return {};
      const heard = { ...cur.heard };
      if (v === null) delete heard[findingId]; else heard[findingId] = v;
      return { long: { ...s.long, [workId]: { ...cur, heard } } };
    }),
    takePending() {
      const p = get().pending;
      if (p) set({ pending: null, active: { expId: p.expId, relId: p.relId } });
      return p;
    },
  };
});
