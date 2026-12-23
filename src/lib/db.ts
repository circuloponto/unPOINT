import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { SessionData, Sound } from './types';

interface UnpointDB extends DBSchema {
  session: { key: string; value: SessionData };
  sounds: { key: string; value: Sound };
  /** raw audio, stored separately so metadata stays cheap to load */
  audio: { key: string; value: Blob };
  /** precomputed min/max peaks for waveform drawing */
  peaks: { key: string; value: Float32Array };
  /** the corpus (works, segments, relationships, observations, models, profiles) as one record */
  corpus: { key: string; value: unknown };
  /** reference recordings used for study: kept apart from the playable library */
  refaudio: { key: string; value: Blob };
  /** Clatter sessions (scenes, banks, settings, form), by name */
  clatter: { key: string; value: unknown };
  /** audio files a Clatter session uses that are not in the library, by id */
  clatterfiles: { key: string; value: Blob };
}

let dbp: Promise<IDBPDatabase<UnpointDB>> | null = null;

function db() {
  if (!dbp) {
    dbp = openDB<UnpointDB>('unpoint', 3, {
      upgrade(d, old) {
        if (old < 1) {
          d.createObjectStore('session');
          d.createObjectStore('sounds', { keyPath: 'id' });
          d.createObjectStore('audio');
          d.createObjectStore('peaks');
        }
        if (old < 2) {
          d.createObjectStore('corpus');
          d.createObjectStore('refaudio');
        }
        if (old < 3) {
          d.createObjectStore('clatter');
          d.createObjectStore('clatterfiles');
        }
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
  async loadCorpus(): Promise<unknown> {
    return (await db()).get('corpus', 'data');
  },
  async saveCorpus(v: unknown) {
    await (await db()).put('corpus', v, 'data');
  },
  async saveRef(id: string, blob: Blob) {
    await (await db()).put('refaudio', blob, id);
  },
  async loadRef(id: string) {
    return (await db()).get('refaudio', id);
  },
  async deleteRef(id: string) {
    await (await db()).delete('refaudio', id);
  },
  async listClatter(): Promise<{ name: string; value: unknown }[]> {
    const d = await db();
    const [keys, vals] = await Promise.all([d.getAllKeys('clatter'), d.getAll('clatter')]);
    return keys.map((k, i) => ({ name: String(k), value: vals[i] }));
  },
  async saveClatter(name: string, v: unknown) {
    await (await db()).put('clatter', v, name);
  },
  async deleteClatter(name: string) {
    await (await db()).delete('clatter', name);
  },
  async saveClatterFile(id: string, blob: Blob) {
    await (await db()).put('clatterfiles', blob, id);
  },
  async hasClatterFile(id: string) {
    return (await (await db()).getKey('clatterfiles', id)) !== undefined;
  },
  async loadClatterFile(id: string) {
    return (await db()).get('clatterfiles', id);
  },
  async loadPeaks(id: string) {
    return (await db()).get('peaks', id);
  },
};
