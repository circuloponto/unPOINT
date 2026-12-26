/** Runs the sound-map analysis in a Web Worker, one sound at a time, so audio and interface never wait for it. */
import type { AnalyseReply } from './analysis.worker';
import type { Features } from './features';
import { useCaptures } from '../../state/captures';

let worker: Worker | null = null;
const waiting = new Map<string, { ok: (f: Features) => void; fail: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<AnalyseReply>) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    if ('features' in e.data) w.ok(e.data.features);
    else w.fail(new Error(e.data.error));
  };
  worker.onerror = () => {
    for (const w of waiting.values()) w.fail(new Error('the analysis worker stopped'));
    waiting.clear();
    worker = null;
  };
  return worker;
}

/** the mono mix of a buffer, analysed in the worker */
export function analyseBuffer(id: string, b: AudioBuffer): Promise<Features> {
  const x = new Float32Array(b.length);
  for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) x[i] += d[i] / b.numberOfChannels; }
  return new Promise((ok, fail) => {
    waiting.set(id, { ok, fail });
    getWorker().postMessage({ id, x, sr: b.sampleRate }, [x.buffer]);
  });
}

const pending = new Set<string>();
const failed = new Set<string>();
/** every capture without features is analysed (the "still" version: effects, no trajectory, no reverb) */
export function ensureAnalysed() {
  const st = useCaptures.getState();
  for (const c of st.captures) {
    if (c.features || pending.has(c.id) || failed.has(c.id)) continue;
    pending.add(c.id);
    analyseBuffer(c.id, c.buffer)
      .then((f) => useCaptures.getState().setFeatures(c.id, f))
      .catch(() => { failed.add(c.id); })
      .finally(() => { pending.delete(c.id); });
  }
}
