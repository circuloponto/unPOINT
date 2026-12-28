/**
 * Backup folder: every library sound is also written to a folder on the computer that you choose once, so the
 * library survives the browser clearing its storage. Uses the File System Access API (Chrome, Edge).
 *
 * In the folder:
 *   sounds/<id>.json        the sound's details (name, tags, notes, family links…)
 *   sounds/<id>.<ext>       its audio, as stored in the library (wav, or the imported file's own format)
 *   sounds/<id>.orig.<ext>  the untouched original of a sound edited in place
 *   trash/                  sounds deleted in the app are moved here, never erased
 *
 * Nothing in the folder is ever deleted because the library is empty: an empty library after a browser wipe shows
 * as "sounds in the backup that are not in the library", with a button to bring them back.
 */
import { openDB } from 'idb';
import { create } from 'zustand';
import { computePeaks, decodeBlob } from '../audio/buffers';
import { useApp } from '../state/store';
import { onLibraryWrite, store as db } from './db';
import type { Sound } from './types';

type Perm = 'granted' | 'denied' | 'prompt';
type Dir = FileSystemDirectoryHandle & {
  queryPermission(o: { mode: 'readwrite' }): Promise<Perm>;
  requestPermission(o: { mode: 'readwrite' }): Promise<Perm>;
  values(): AsyncIterable<FileSystemHandle>;
};

export type BackupStatus = 'unsupported' | 'none' | 'needs-permission' | 'ok';
export const useBackup = create<{
  status: BackupStatus;
  folder: string;
  /** sounds in the folder */
  backed: number;
  /** sounds in the folder that are not in the library (lost, or not yet brought back) */
  missing: string[];
  busy: string | null;
  error: string;
  lastAt: number;
}>(() => ({ status: 'none', folder: '', backed: 0, missing: [], busy: null, error: '', lastAt: 0 }));
const setB = (p: Partial<ReturnType<typeof useBackup.getState>>) => useBackup.setState(p);

export const backupSupported = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/* the folder handle is kept in a small database of its own (a browser wipe takes it too: then you choose the folder again) */
const kv = () => openDB('unpoint-backup', 1, { upgrade(d) { d.createObjectStore('kv'); } });
let dir: Dir | null = null;

const EXT: Record<string, string> = {
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/ogg': 'ogg',
  'audio/webm': 'webm', 'audio/aiff': 'aif', 'audio/x-aiff': 'aif',
};
const extOf = (b: Blob) => EXT[b.type.split(';')[0]] ?? 'wav';
const TYPE: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', webm: 'audio/webm', aif: 'audio/aiff' };

async function write(d: FileSystemDirectoryHandle, name: string, data: Blob | string) {
  const fh = await d.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}
async function list(d: Dir): Promise<Map<string, FileSystemFileHandle>> {
  const out = new Map<string, FileSystemFileHandle>();
  for await (const h of d.values()) if (h.kind === 'file') out.set(h.name, h as FileSystemFileHandle);
  return out;
}

/* what changed since the last sync: marked by the library's own writes */
const dirtyMeta = new Set<string>();
const dirtyAudio = new Set<string>();
const gone = new Set<string>();
let restoring = false;
let timer = 0;
const later = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void sync(), 1500); };

/** called once at start: finds the folder chosen before, and starts following the library */
export async function initBackup() {
  if (!backupSupported()) { setB({ status: 'unsupported' }); return; }
  onLibraryWrite((kind, id) => {
    if (restoring) return;
    if (kind === 'meta') dirtyMeta.add(id);
    else if (kind === 'audio' || kind === 'orig') dirtyAudio.add(id);
    else if (kind === 'delete') gone.add(id);
    later();
  });
  try {
    const h = (await (await kv()).get('kv', 'dir')) as Dir | undefined;
    if (!h) { setB({ status: 'none' }); return; }
    dir = h;
    setB({ folder: h.name });
    if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') { setB({ status: 'ok' }); void sync(); }
    else setB({ status: 'needs-permission' });
  } catch (e) { setB({ status: 'none', error: e instanceof Error ? e.message : String(e) }); }
}

/** choose (or change) the folder: everything in the library is written there */
export async function chooseFolder() {
  try {
    const h = (await (window as unknown as { showDirectoryPicker: (o: object) => Promise<Dir> }).showDirectoryPicker({ id: 'unpoint-backup', mode: 'readwrite' }));
    dir = h;
    await (await kv()).put('kv', h, 'dir');
    setB({ status: 'ok', folder: h.name, error: '' });
    await sync();
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return;
    setB({ error: e instanceof Error ? e.message : String(e) });
  }
}

/** the browser asks again for the folder after a restart: this must come from a click */
export async function reconnect() {
  if (!dir) return chooseFolder();
  try {
    if ((await dir.requestPermission({ mode: 'readwrite' })) === 'granted') { setB({ status: 'ok', error: '' }); await sync(); }
    else setB({ status: 'needs-permission', error: 'the browser was not allowed to use the folder' });
  } catch (e) { setB({ error: e instanceof Error ? e.message : String(e) }); }
}

let syncing = false;
/** writes what the folder lacks or what changed, moves deleted sounds to trash, and counts what the library lacks */
export async function sync() {
  if (!dir || useBackup.getState().status !== 'ok') return;
  if (syncing) { later(); return; }
  syncing = true;
  try {
    const sd = (await dir.getDirectoryHandle('sounds', { create: true })) as Dir;
    let files = await list(sd);
    const lib = useApp.getState().sounds;
    const inLib = new Set(lib.map((s) => s.id));
    // deleted in the app: moved to trash
    if (gone.size) {
      const td = await dir.getDirectoryHandle('trash', { create: true });
      for (const id of [...gone]) {
        gone.delete(id);
        if (inLib.has(id)) continue;
        for (const [name, fh] of files) {
          if (!name.startsWith(`${id}.`)) continue;
          try { await write(td, name, await fh.getFile()); await sd.removeEntry(name); } catch { /* left where it is */ }
        }
      }
      files = await list(sd);
    }
    const audioName = (id: string) => [...files.keys()].find((n) => n.startsWith(`${id}.`) && !n.endsWith('.json') && !n.includes('.orig.'));
    let n = 0;
    for (const s of lib) {
      const needMeta = !files.has(`${s.id}.json`) || dirtyMeta.has(s.id);
      const needAudio = !audioName(s.id) || dirtyAudio.has(s.id);
      if (!needMeta && !needAudio) continue;
      n++;
      setB({ busy: `backing up ${n}: ${s.name}` });
      try {
        if (needAudio) {
          const blob = await db.loadAudio(s.id);
          if (blob) {
            const old = audioName(s.id);
            const name = `${s.id}.${extOf(blob)}`;
            await write(sd, name, blob);
            if (old && old !== name) { try { await sd.removeEntry(old); } catch { /* fine */ } }
            const orig = await db.loadOriginal(s.id);
            if (orig) await write(sd, `${s.id}.orig.${extOf(orig)}`, orig);
          }
          dirtyAudio.delete(s.id);
        }
        await write(sd, `${s.id}.json`, JSON.stringify(s, null, 1));
        dirtyMeta.delete(s.id);
      } catch (e) { setB({ error: `could not back up ${s.name}: ${e instanceof Error ? e.message : String(e)}` }); }
    }
    files = await list(sd);
    const backedIds = [...files.keys()].filter((k) => k.endsWith('.json')).map((k) => k.slice(0, -5));
    setB({ backed: backedIds.length, missing: backedIds.filter((id) => !inLib.has(id)), busy: null, lastAt: Date.now() });
  } catch (e) {
    setB({ busy: null, error: e instanceof Error ? e.message : String(e) });
  } finally { syncing = false; }
}

/** brings the sounds that are in the folder but not in the library back into the library */
export async function restoreMissing(): Promise<number> {
  if (!dir) return 0;
  const ids = [...useBackup.getState().missing];
  if (!ids.length) return 0;
  restoring = true;
  let done = 0;
  try {
    const sd = (await dir.getDirectoryHandle('sounds', { create: true })) as Dir;
    const files = await list(sd);
    const back: Sound[] = [];
    for (const id of ids) {
      setB({ busy: `bringing back ${done + 1} / ${ids.length}` });
      try {
        const meta = files.get(`${id}.json`);
        const an = [...files.keys()].find((n) => n.startsWith(`${id}.`) && !n.endsWith('.json') && !n.includes('.orig.'));
        if (!meta || !an) continue;
        const s = JSON.parse(await (await meta.getFile()).text()) as Sound;
        if (useApp.getState().sounds.some((x) => x.id === s.id)) continue;
        const f = await files.get(an)!.getFile();
        const blob = new Blob([f], { type: f.type || TYPE[an.split('.').pop() ?? ''] || 'audio/wav' });
        const peaks = computePeaks(await decodeBlob(blob));
        await db.saveAudio(id, blob);
        await db.savePeaks(id, peaks);
        const on = [...files.keys()].find((n) => n.startsWith(`${id}.orig.`));
        if (on) { const of = await files.get(on)!.getFile(); await db.saveOriginal(id, new Blob([of], { type: of.type || 'audio/wav' })); }
        await db.saveSound(s);
        useApp.getState().setPeaks(id, peaks);
        back.push(s);
        done++;
      } catch (e) { console.error('unPOINT: could not bring back a sound from the backup', id, e); }
    }
    if (back.length) useApp.setState((st) => ({ sounds: [...st.sounds, ...back].sort((a, b) => a.createdAt - b.createdAt) }));
  } finally {
    restoring = false;
    setB({ busy: null });
  }
  await sync();
  return done;
}
