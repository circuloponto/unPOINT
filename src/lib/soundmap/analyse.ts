/** Runs the sound-map analysis in a Web Worker, one sound at a time, so audio and interface never wait for it. */
import type { AnalyseReply } from './analysis.worker';
import type { Features } from './features';
import type { Point } from './points';
import { useCaptures } from '../../state/captures';

let worker: Worker | null = null;
const waiting = new Map<string, { ok: (f: Features) => void; fail: (e: Error) => void }>();
const waitingPts = new Map<string, { ok: (p: Point[]) => void; fail: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<AnalyseReply>) => {
    if ('points' in e.data || waitingPts.has(e.data.id)) {
      const p = waitingPts.get(e.data.id);
      if (!p) return;
      waitingPts.delete(e.data.id);
      if ('points' in e.data) p.ok(e.data.points);
      else p.fail(new Error('error' in e.data ? e.data.error : 'no points'));
      return;
    }
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    if ('features' in e.data) w.ok(e.data.features);
    else w.fail(new Error(e.data.error));
  };
  worker.onerror = () => {
    for (const w of waiting.values()) w.fail(new Error('the analysis worker stopped'));
    waiting.clear();
    for (const w of waitingPts.values()) w.fail(new Error('the analysis worker stopped'));
    waitingPts.clear();
    worker = null;
  };
  return worker;
}

/** a mono signal analysed in the worker (`id` must be unique while it waits) */
export function analyseMono(id: string, x: Float32Array, sr: number): Promise<Features> {
  return new Promise((ok, fail) => {
    waiting.set(id, { ok, fail });
    try { getWorker().postMessage({ id, x, sr }, [x.buffer]); }
    catch (e) { waiting.delete(id); fail(e instanceof Error ? e : new Error('could not start the analysis worker')); }
  });
}

/** the mono mix of a buffer, analysed in the worker */
export function analyseBuffer(id: string, b: AudioBuffer): Promise<Features> {
  const x = new Float32Array(b.length);
  for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) x[i] += d[i] / b.numberOfChannels; }
  return new Promise((ok, fail) => {
    waiting.set(id, { ok, fail });
    try { getWorker().postMessage({ id, x, sr: b.sampleRate }, [x.buffer]); }
    catch (e) { waiting.delete(id); fail(e instanceof Error ? e : new Error('could not start the analysis worker')); }
  });
}

const pending = new Set<string>();
const failed = new Map<string, string>();
/** why analysis failed, if it did: the count and the last reason */
export const analysisFailures = () => ({ count: failed.size, reason: [...failed.values()].pop() ?? '' });
/** tries the failed ones again */
export function retryFailed() { failed.clear(); ensureAnalysed(); }
/** every capture without features is analysed (the "still" version: effects, no trajectory, no reverb) */
export function ensureAnalysed() {
  const st = useCaptures.getState();
  for (const c of st.captures) {
    if (c.features || pending.has(c.id) || failed.has(c.id)) continue;
    pending.add(c.id);
    analyseBuffer(c.id, c.buffer)
      .then((f) => useCaptures.getState().setFeatures(c.id, f))
      .catch((e: unknown) => { failed.set(c.id, e instanceof Error ? e.message : String(e)); })
      .finally(() => { pending.delete(c.id); });
  }
}

/** the change points of a file for slow reading, found once per sound (by source and length) in the worker */
const ptsCache = new Map<string, Point[] | 'busy' | 'failed'>();
const ptsKey = (sourceId: string, b: AudioBuffer) => `${sourceId}|${b.length}`;
/** the points if they are known, null while they are being found (which this starts) */
export function pointsOf(sourceId: string, b: AudioBuffer): Point[] | null {
  const k = ptsKey(sourceId, b);
  const c = ptsCache.get(k);
  if (Array.isArray(c)) return c;
  if (c === 'failed') return [];
  if (c === 'busy') return null;
  ptsCache.set(k, 'busy');
  const x = new Float32Array(b.length);
  for (let ch = 0; ch < b.numberOfChannels; ch++) { const d = b.getChannelData(ch); for (let i = 0; i < d.length; i++) x[i] += d[i] / b.numberOfChannels; }
  const id = `pts:${k}`;
  new Promise<Point[]>((ok, fail) => {
    waitingPts.set(id, { ok, fail });
    try { getWorker().postMessage({ id, x, sr: b.sampleRate, kind: 'points' }, [x.buffer]); }
    catch (e) { waitingPts.delete(id); fail(e instanceof Error ? e : new Error('could not start the analysis worker')); }
  }).then((p) => { ptsCache.set(k, p); }).catch(() => { ptsCache.set(k, 'failed'); });
  return null;
}
