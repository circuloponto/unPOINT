import { runChain } from './runChain';
import type { Audio, ModuleInstance } from './types';

export interface RenderRequest {
  source: Audio;
  chain: ModuleInstance[];
  warmth: number;
  extras: Record<string, Audio>;
}
export type RenderMessage =
  | { type: 'progress'; fraction: number; label: string }
  | { type: 'done'; audio: Audio }
  | { type: 'error'; message: string };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<RenderRequest>) => void) | null;
  postMessage: (m: RenderMessage, transfer?: Transferable[]) => void;
};

scope.onmessage = async (e) => {
  const { source, chain, warmth, extras } = e.data;
  try {
    const audio = await runChain(source, chain, warmth, extras, (fraction, label) =>
      scope.postMessage({ type: 'progress', fraction, label }),
    );
    scope.postMessage({ type: 'done', audio }, audio.ch.map((c) => c.buffer as ArrayBuffer));
  } catch (err) {
    scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : 'render failed' });
  }
};
