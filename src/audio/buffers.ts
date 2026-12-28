import { store } from '../lib/db';
import { engine } from './engine';
import { decodeAiff, isAiff } from './aiff';

const cache = new Map<string, AudioBuffer>();
const MAX_CACHED = 12;

export async function decodeBlob(blob: Blob): Promise<AudioBuffer> {
  const ctx = await engine.ensure();
  const data = await blob.arrayBuffer();
  // AIFF is read here: Chrome and Firefox cannot decode it themselves
  if (isAiff(data)) return decodeAiff(data);
  return ctx.decodeAudioData(data);
}

/** Decoded audio for a library sound, cached so switching between sounds is quick. */
export async function getBuffer(id: string): Promise<AudioBuffer | null> {
  const hit = cache.get(id);
  if (hit) {
    cache.delete(id);
    cache.set(id, hit); // refresh recency
    return hit;
  }
  const blob = await store.loadAudio(id);
  if (!blob) return null;
  const buf = await decodeBlob(blob);
  cache.set(id, buf);
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
  return buf;
}

export function forgetBuffer(id: string) {
  cache.delete(id);
}

/** Min/max pairs per bucket across all channels: [min0, max0, min1, max1, ...]. */
export function computePeaks(buffer: AudioBuffer, buckets = 2000): Float32Array {
  const n = Math.min(buckets, buffer.length);
  const out = new Float32Array(n * 2);
  const chans = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const per = buffer.length / n;
  for (let b = 0; b < n; b++) {
    const start = Math.floor(b * per);
    const end = Math.max(start + 1, Math.floor((b + 1) * per));
    let lo = 1;
    let hi = -1;
    for (const ch of chans) {
      for (let i = start; i < end; i++) {
        const s = ch[i];
        if (s < lo) lo = s;
        if (s > hi) hi = s;
      }
    }
    out[b * 2] = Math.max(-1, lo);
    out[b * 2 + 1] = Math.min(1, hi);
  }
  return out;
}
