import { getBuffer } from '../audio/buffers';
import { moduleById } from './modules';
import { runChain } from './runChain';
import type { RenderMessage, RenderRequest } from './render.worker';
import type { Audio, ModuleInstance } from './types';

export function bufferToAudio(b: AudioBuffer): Audio {
  return { ch: Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c).slice()), sr: b.sampleRate };
}

export async function getAudio(id: string): Promise<Audio | null> {
  const b = await getBuffer(id);
  return b ? bufferToAudio(b) : null;
}

export class RenderCancelled extends Error {
  constructor() {
    super('render cancelled');
    this.name = 'RenderCancelled';
  }
}

/**
 * Renders a chain in a Web Worker so the interface never freezes. Aborting the signal
 * terminates the worker immediately, which is the cancel button.
 */
export async function renderChain(
  source: Audio,
  chain: ModuleInstance[],
  warmth: number,
  onProgress: (fraction: number, label: string) => void,
  signal?: AbortSignal,
  /** second sources the caller already has (by id): they are not looked up in the library */
  given?: Record<string, Audio>,
): Promise<Audio> {
  // modules that take a second source get its audio handed over up front
  const extras: Record<string, Audio> = { ...(given ?? {}) };
  for (const m of chain) {
    if (!m.enabled) continue;
    const def = moduleById(m.moduleId);
    for (const p of def?.params ?? []) {
      const id = p.kind === 'sound' ? (m.params[p.id] as string) : '';
      if (id && !(id in extras)) {
        const a = await getAudio(id);
        if (a) extras[id] = a;
      }
    }
  }
  if (signal?.aborted) throw new RenderCancelled();

  // the worker takes ownership of the source samples, so keep a copy for the fallback path
  const backup = source.ch.map((c) => c.slice());
  const inline = () =>
    runChain({ ch: backup, sr: source.sr }, chain, warmth, extras, onProgress);

  return new Promise<Audio>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./render.worker.ts', import.meta.url), { type: 'module' });
    } catch (err) {
      console.warn('render worker unavailable, rendering on the main thread', err);
      inline().then(resolve, reject);
      return;
    }
    let settled = false;
    const finish = () => {
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    const onAbort = () => {
      finish();
      reject(new RenderCancelled());
    };
    signal?.addEventListener('abort', onAbort);

    worker.onmessage = (e: MessageEvent<RenderMessage>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.fraction, m.label);
      else if (m.type === 'done') {
        finish();
        resolve(m.audio);
      } else {
        finish();
        console.error('render failed:', m.message);
        reject(new Error(m.message));
      }
    };
    // the worker itself failed to start or crashed: do the work here instead
    worker.onerror = (e) => {
      if (settled) return;
      console.warn('render worker failed, rendering on the main thread', e.message);
      finish();
      inline().then(resolve, reject);
    };

    try {
      const req: RenderRequest = { source, chain, warmth, extras };
      worker.postMessage(req, source.ch.map((c) => c.buffer as ArrayBuffer));
    } catch (err) {
      console.warn('could not hand the sound to the worker', err);
      finish();
      inline().then(resolve, reject);
    }
  });
}
