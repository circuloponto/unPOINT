import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { SessionData, Sound } from './types';

interface UnpointDB extends DBSchema {
  session: { key: string; value: SessionData };
  sounds: { key: string; value: Sound };
  /** raw audio, stored separately so metadata stays cheap to load */
  audio: { key: string; value: Blob };
  /** precomputed min/max peaks for waveform drawing */
  peaks: { key: string; value: Float32Array };
}

let dbp: Promise<IDBPDatabase<UnpointDB>> | null = null;

function db() {
  if (!dbp) {
    dbp = openDB<UnpointDB>('unpoint', 1, {
      upgrade(d) {
        d.createObjectStore('session');
        d.createObjectStore('sounds', { keyPath: 'id' });
        d.createObjectStore('audio');
        d.createObjectStore('peaks');
      },
    });
  }
  return dbp;
}

export const store = {
  async loadSession(): Promise<SessionData | undefined> {
    return (await db()).get('session', 'current');
  },
  async saveSession(s: SessionData) {
    await (await db()).put('session', s, 'current');
  },
  async loadSounds(): Promise<Sound[]> {
    return (await db()).getAll('sounds');
  },
  async saveSound(s: Sound) {
    await (await db()).put('sounds', s);
  },
  async deleteSound(id: string) {
    const d = await db();
    await Promise.all([d.delete('sounds', id), d.delete('audio', id), d.delete('audio', `orig:${id}`), d.delete('peaks', id)]);
  },
  async saveAudio(id: string, blob: Blob) {
    await (await db()).put('audio', blob, id);
  },
  /** the untouched original of a sound that was edited in place; written once, never overwritten */
  async saveOriginal(id: string, blob: Blob) {
    const d = await db();
    if (!(await d.get('audio', `orig:${id}`))) await d.put('audio', blob, `orig:${id}`);
  },
  async loadOriginal(id: string) {
    return (await db()).get('audio', `orig:${id}`);
  },
  async loadAudio(id: string) {
    return (await db()).get('audio', id);
  },
  async savePeaks(id: string, peaks: Float32Array) {
    await (await db()).put('peaks', peaks, id);
  },
  async loadAllPeaks(): Promise<Record<string, Float32Array>> {
    const d = await db();
    const [keys, vals] = await Promise.all([d.getAllKeys('peaks'), d.getAll('peaks')]);
    return Object.fromEntries(keys.map((k, i) => [k, vals[i]]));
  },
  async loadPeaks(id: string) {
    return (await db()).get('peaks', id);
  },
};
