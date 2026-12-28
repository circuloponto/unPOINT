/**
 * Places the analysed captures on the 2D map. Fewer than FIT_MIN sounds: brightness across, noisiness up. From
 * FIT_MIN on: UMAP on the weighted, standardised descriptors (in a worker); sounds analysed later are placed into the
 * existing map without moving the others, until "rearrange" makes a whole new layout.
 * Positions are stored 0..1 on each axis.
 */
import { useCaptures } from '../../state/captures';
import type { Capture } from '../../state/captures';
import type { MapReply, MapRequest } from './map.worker';
import { store } from '../db';

export const FIT_MIN = 15;
const SEED = 1234;

/** feature groups and their weight: inside a group the weight is shared, so 26 MFCC values do not drown out duration or noisiness */
const MFCC = Array.from({ length: 13 }, (_, i) => [`mfcc${i + 1}_mean`, `mfcc${i + 1}_std`]).flat();
const GROUPS: [string[], number][] = [
  [['dur_log'], 1],
  [['loud_mean', 'loud_std', 'loud_peak_pos'], 1],
  [['bright_log', 'bright_std_oct'], 1.2],
  [['noisy_db', 'noisy_std'], 1.2],
  [['attack_log'], 0.8],
  [MFCC, 1.5],
];
const KEYS = GROUPS.flatMap(([k]) => k);
const WEIGHTS = GROUPS.flatMap(([k, g]) => k.map(() => Math.sqrt(g / k.length)));
const vectorOf = (f: Record<string, number>) => KEYS.map((k) => (Number.isFinite(f[k]) ? f[k] : 0));

let worker: Worker | null = null;
let reqN = 0;
const waiting = new Map<number, { ok: (p: number[][]) => void; fail: (e: Error) => void }>();
type Ask = MapRequest extends infer T ? (T extends unknown ? Omit<T, 'req'> : never) : never;
function ask(m: Ask): Promise<number[][]> {
  if (!worker) {
    worker = new Worker(new URL('./map.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<MapReply>) => {
      const w = waiting.get(e.data.req);
      if (!w) return;
      waiting.delete(e.data.req);
      if ('positions' in e.data) w.ok(e.data.positions);
      else w.fail(new Error(e.data.error));
    };
    worker.onerror = () => { for (const w of waiting.values()) w.fail(new Error('the layout worker stopped')); waiting.clear(); worker = null; };
  }
  const req = ++reqN;
  return new Promise((ok, fail) => { waiting.set(req, { ok, fail }); worker!.postMessage({ ...m, req } as MapRequest); });
}

let mode: 'none' | 'simple' | 'umap' = 'none';
let bounds = { x0: 0, x1: 1, y0: 0, y1: 1 };
let busy = false;
let again = false;
let againRe = false;
let lastError = '';
/** the sounds the UMAP model was fitted on; after a reload the model is fitted again on the same sounds, with the same seed, so it is the same model and nothing moves */
let fitIds: string[] = [];
let modelReady = false;
export const layoutInfo = () => ({ mode, error: lastError });
/** an empty map: the next sounds start a new layout */
export function resetLayout() {
  mode = 'none'; bounds = { x0: 0, x1: 1, y0: 0, y1: 1 }; fitIds = []; modelReady = false; lastError = '';
  persist();
}

let restored: Promise<void> | null = null;
/** the saved layout, read once before the first update */
function restore(): Promise<void> {
  if (!restored) restored = (async () => {
    try {
      const l = (await store.getSoundmap('layout')) as { mode: typeof mode; bounds: typeof bounds; fitIds: string[] } | undefined;
      if (l && l.mode) { mode = l.mode; bounds = l.bounds; fitIds = l.fitIds ?? []; modelReady = false; }
    } catch { /* nothing saved */ }
  })();
  return restored;
}
const persist = () => { void store.putSoundmap('layout', { mode, bounds, fitIds }).catch(() => { /* not kept */ }); };

const norm = (p: number[]) => ({
  x: Math.max(0, Math.min(1, (p[0] - bounds.x0) / Math.max(1e-9, bounds.x1 - bounds.x0))),
  y: Math.max(0, Math.min(1, (p[1] - bounds.y0) / Math.max(1e-9, bounds.y1 - bounds.y0))),
});
function setBounds(ps: number[][]) {
  const xs = ps.map((p) => p[0]);
  const ys = ps.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  // a margin so sounds placed later have some room before they reach the edge
  const mx = (x1 - x0 || 1) * 0.08, my = (y1 - y0 || 1) * 0.08;
  bounds = { x0: x0 - mx, x1: x1 + mx, y0: y0 - my, y1: y1 + my };
}
const save = (list: Capture[], ps: number[][]) => {
  const pos: Record<string, { x: number; y: number }> = {};
  list.forEach((c, i) => { pos[c.id] = norm(ps[i]); });
  useCaptures.getState().setPositions(pos);
};

/** brings the map up to date; `rearrange` makes a whole new layout */
export async function updateLayout(rearrange = false): Promise<void> {
  if (busy) { again = true; againRe = againRe || rearrange; return; }
  busy = true;
  try {
    await restore();
    const ready = useCaptures.getState().captures.filter((c) => c.features);
    if (!ready.length) { mode = 'none'; return; }
    // while the saved sounds are being restored nothing is laid out (their positions are already saved)
    if (useCaptures.getState().status) return;
    if (ready.length < FIT_MIN && mode !== 'umap') {
      // too few for UMAP: brightness across, noisiness up, all redrawn
      mode = 'simple';
      const ps = ready.map((c) => [c.features!.bright_log, c.features!.noisy_db]);
      setBounds(ps);
      save(ready, ps);
      persist();
      return;
    }
    if (rearrange || mode !== 'umap') {
      const ps = await ask({ type: 'fit', vectors: ready.map((c) => vectorOf(c.features!)), weights: WEIGHTS, seed: SEED });
      setBounds(ps);
      mode = 'umap';
      fitIds = ready.map((c) => c.id);
      modelReady = true;
      save(ready, ps);
      persist();
    } else {
      const todo = ready.filter((c) => !c.position);
      if (todo.length) {
        if (!modelReady) {
          // after a reload: the same model again, from the same sounds (those that are still there) and seed; positions are not touched
          const base = fitIds.map((id) => ready.find((c) => c.id === id)).filter((c): c is Capture => !!c);
          await ask({ type: 'fit', vectors: (base.length >= FIT_MIN ? base : ready.filter((c) => c.position)).map((c) => vectorOf(c.features!)), weights: WEIGHTS, seed: SEED });
          modelReady = true;
        }
        save(todo, await ask({ type: 'place', vectors: todo.map((c) => vectorOf(c.features!)) }));
      }
    }
    lastError = '';
  } catch (e) {
    lastError = e instanceof Error ? e.message : 'layout failed';
  } finally {
    busy = false;
    if (again) { const re = againRe; again = false; againRe = false; void updateLayout(re); }
  }
}
