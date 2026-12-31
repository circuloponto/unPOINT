import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { SessionData, Sound } from './types';
import { diskClear, diskDel, diskPut, restoreFromDisk } from './disk';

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
  /** sound-map captures: settings, measurements, position (the audio is rendered again from the settings on load) */
  capmeta: { key: string; value: { id: string } & Record<string, unknown> };
  /** the source sounds the captures were rendered from, by a key made from the audio */
  capsrc: { key: string; value: { sr: number; ch: Float32Array[] } };
  /** sound-map state: layout, families */
  soundmap: { key: string; value: unknown };
}

let dbp: Promise<IDBPDatabase<UnpointDB>> | null = null;

/** the backup folder follows the library's writes through this (it is set by lib/backup.ts) */
type LibWrite = (kind: 'meta' | 'audio' | 'orig' | 'delete', id: string) => void;
let libWrite: LibWrite = () => {};
export function onLibraryWrite(fn: LibWrite) { libWrite = fn; }

/** every write is followed by the disk copy (lib/disk.ts): the same database, with put, delete and clear reporting what they did */
let mirrored: { of: IDBPDatabase<UnpointDB>; as: IDBPDatabase<UnpointDB> } | null = null;
function follow(d: IDBPDatabase<UnpointDB>): IDBPDatabase<UnpointDB> {
  if (mirrored?.of === d) return mirrored.as;
  type Loose = { put(s: string, v: unknown, k?: string): Promise<IDBValidKey>; delete(s: string, k: string): Promise<void>; clear(s: string): Promise<void> };
  const t = d as unknown as Loose;
  const as = new Proxy(d, {
    get(target, p) {
      if (p === 'put') return async (s: string, v: unknown, k?: string) => { const r = await t.put(s, v, k); diskPut(s, String(k ?? r)); return r; };
      if (p === 'delete') return async (s: string, k: string) => { await t.delete(s, k); diskDel(s, String(k)); };
      if (p === 'clear') return async (s: string) => { await t.clear(s); diskClear(s); };
      const x = Reflect.get(target, p) as unknown;
      return typeof x === 'function' ? (x as (...a: unknown[]) => unknown).bind(target) : x;
    },
  });
  mirrored = { of: d, as };
  return as;
}

/** nothing is read or written before the disk copy has brought back what the browser lacks */
let gate: Promise<void> | null = null;
async function db() {
  if (!gate) gate = restoreFromDisk(() => openRaw() as unknown as Promise<IDBPDatabase<unknown>>).catch(() => { /* the app works without the disk copy */ });
  await gate;
  return follow(await openRaw());
}

function openRaw() {
  if (!dbp) {
    dbp = openDB<UnpointDB>('unpoint', 4, {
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
        if (old < 4) {
          d.createObjectStore('capmeta', { keyPath: 'id' });
          d.createObjectStore('capsrc');
          d.createObjectStore('soundmap');
        }
      },
      // another unPOINT tab still has the older storage open: nothing can be read or saved until it is closed
      blocked() { alert('unPOINT is open in another tab with an older version: close the other tabs, then reload this one, or nothing can be saved.'); },
      // a newer version wants to open the storage: let it, and open it again on the next use
      blocking() { const p = dbp; dbp = null; void p?.then((d) => d.close()); },
    });
  }
  return dbp;
}

/** a sound that could not be written is gone after a reload: say so loudly, once a minute at most */
let lastWarn = 0;
function saveFailed(e: unknown) {
  console.error('unPOINT: saving to browser storage failed', e);
  if (Date.now() - lastWarn < 60000) return;
  lastWarn = Date.now();
  const full = e instanceof DOMException && e.name === 'QuotaExceededError';
  alert(
    full
      ? 'The browser storage is full: the last sound was NOT saved and will be gone after a reload. Delete some sounds, or save a session file (Settings) to keep everything.'
      : `A sound could NOT be saved to browser storage and will be gone after a reload (${e instanceof Error ? e.message : String(e)}). Save a session file (Settings) to keep your work.`,
  );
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
    try {
      await (await db()).put('sounds', s);
      libWrite('meta', s.id);
    } catch (e) {
      saveFailed(e);
      throw e;
    }
  },
  async deleteSound(id: string) {
    const d = await db();
    await Promise.all([d.delete('sounds', id), d.delete('audio', id), d.delete('audio', `orig:${id}`), d.delete('peaks', id)]);
    libWrite('delete', id);
  },
  async saveAudio(id: string, blob: Blob) {
    try {
      await (await db()).put('audio', blob, id);
      libWrite('audio', id);
    } catch (e) {
      saveFailed(e);
      throw e;
    }
  },
  /** the untouched original of a sound that was edited in place; written once, never overwritten */
  async saveOriginal(id: string, blob: Blob) {
    const d = await db();
    if (!(await d.get('audio', `orig:${id}`))) { await d.put('audio', blob, `orig:${id}`); libWrite('orig', id); }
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
  /** Learning (ratings, developments, the preference model, kept relationships): one record beside the corpus */
  async loadLearn(): Promise<unknown> {
    return (await db()).get('corpus', 'learn');
  },
  async saveLearn(v: unknown) {
    await (await db()).put('corpus', v, 'learn');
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
  async allCaptures() { return (await db()).getAll('capmeta'); },
  async putCapture(v: { id: string } & Record<string, unknown>) { await (await db()).put('capmeta', v); },
  async deleteCapture(id: string) { await (await db()).delete('capmeta', id); },
  async hasCapSrc(k: string) { return (await (await db()).getKey('capsrc', k)) !== undefined; },
  async putCapSrc(k: string, v: { sr: number; ch: Float32Array[] }) { await (await db()).put('capsrc', v, k); },
  async clearCapSrc() { await (await db()).clear('capsrc'); },
  async getCapSrc(k: string) { return (await db()).get('capsrc', k); },
  async getSoundmap(k: string) { return (await db()).get('soundmap', k); },
  async putSoundmap(k: string, v: unknown) { await (await db()).put('soundmap', v, k); },
  async loadPeaks(id: string) {
    return (await db()).get('peaks', id);
  },
};
