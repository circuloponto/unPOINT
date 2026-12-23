import { computePeaks, decodeBlob, forgetBuffer } from '../audio/buffers';
import { useApp } from '../state/store';
import { store as db } from './db';
import { encodeWav } from './wav';
import type { Channels } from '../dsp/types';
import type { Origin, Sound } from './types';

function uniqueName(base: string): string {
  const taken = new Set(useApp.getState().sounds.map((s) => s.name));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

export function nextRecordingName(): string {
  const n = useApp.getState().sounds.filter((s) => /^untitled_rec_\d+/.test(s.name)).length + 1;
  return uniqueName(`untitled_rec_${String(n).padStart(2, '0')}`);
}

/** Decode, store audio + peaks, and add the sound to the library. Throws if the audio can't be decoded. */
export async function ingestBlob(blob: Blob, rawName: string, origin: Extract<Origin, 'REC' | 'IMP'>): Promise<Sound> {
  const buffer = await decodeBlob(blob);
  const peaks = computePeaks(buffer);
  const name = uniqueName(
    rawName
      .replace(/\.[^.]+$/, '')
      .trim()
      .replace(/\s+/g, '_') || 'untitled',
  );
  const app = useApp.getState();
  const sound = app.addSound({
    name,
    kind: 'RAW',
    origin,
    duration: buffer.duration,
    sampleRate: buffer.sampleRate,
    tags: [],
    notes: '',
    parents: [],
  });
  await Promise.all([db.saveAudio(sound.id, blob), db.savePeaks(sound.id, peaks)]);
  app.setPeaks(sound.id, peaks);
  return sound;
}

export interface ImportResult {
  ok: string[];
  failed: { name: string; reason: string }[];
}

export async function importFiles(files: File[]): Promise<ImportResult> {
  const result: ImportResult = { ok: [], failed: [] };
  for (const f of files) {
    try {
      const s = await ingestBlob(f, f.name, 'IMP');
      result.ok.push(s.name);
    } catch {
      const looksAudio = f.type.startsWith('audio/') || /\.(wav|aif|aiff|flac|mp3|ogg|m4a)$/i.test(f.name);
      result.failed.push({
        name: f.name,
        reason: looksAudio ? 'could not decode this file' : 'not an audio file',
      });
    }
  }
  const last = result.ok.length ? useApp.getState().sounds.at(-1) : undefined;
  if (last) {
    const app = useApp.getState();
    app.setLibraryTab('RAW');
    app.select(last.id);
  }
  return result;
}

export function deleteSound(id: string) {
  forgetBuffer(id);
  useApp.getState().removeSound(id);
}

/** Stores audio produced inside the app (a render or a recorded gesture) as a new TRANSF sound. */
export async function addRendered(opts: {
  channels: Channels;
  sampleRate: number;
  name: string;
  parents: string[];
  tags?: string[];
  recipe?: Sound['recipe'];
  kind?: 'TRANSF' | 'OBJ';
}): Promise<Sound> {
  const blob = encodeWav(opts.channels, opts.sampleRate);
  const buffer = await decodeBlob(blob);
  const peaks = computePeaks(buffer);
  const app = useApp.getState();
  const sound = app.addSound({
    name: uniqueName(opts.name),
    kind: opts.kind ?? 'TRANSF',
    origin: opts.kind === 'OBJ' ? 'OBJ' : 'TRF',
    duration: buffer.duration,
    sampleRate: buffer.sampleRate,
    tags: opts.tags ?? [],
    notes: '',
    parents: opts.parents,
    recipe: opts.recipe,
  });
  await Promise.all([db.saveAudio(sound.id, blob), db.savePeaks(sound.id, peaks)]);
  app.setPeaks(sound.id, peaks);
  return sound;
}

/** Asks first, then deletes. Says how many other sounds were made from it. */
export function confirmDeleteSound(id: string): boolean {
  const app = useApp.getState();
  const sound = app.sounds.find((s) => s.id === id);
  if (!sound) return false;
  const kids = app.sounds.filter((s) => s.parents.includes(id)).length;
  const extra = kids ? `\n\n${kids} other sound(s) were made from it. They stay, but lose their link to it.` : '';
  if (!confirm(`Delete ${sound.name}? This cannot be undone.${extra}`)) return false;
  deleteSound(id);
  return true;
}

/** Asks once, then deletes every sound in the list. */
export function confirmDeleteSounds(ids: string[]): boolean {
  const app = useApp.getState();
  const found = ids.filter((id) => app.sounds.some((s) => s.id === id));
  if (!found.length) return false;
  const gone = new Set(found);
  const kids = app.sounds.filter((s) => !gone.has(s.id) && s.parents.some((p) => gone.has(p))).length;
  const extra = kids ? `\n\n${kids} other sound(s) were made from them. They stay, but lose their link.` : '';
  if (!confirm(`Delete ${found.length} sound(s)? This cannot be undone.${extra}`)) return false;
  for (const id of found) deleteSound(id);
  return true;
}
