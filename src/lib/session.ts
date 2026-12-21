import { computePeaks, decodeBlob, forgetBuffer } from '../audio/buffers';
import { snapshotSession, useApp } from '../state/store';
import { store as db } from './db';
import type { SessionData, Sound } from './types';
import { makeZip, readZip } from './zip';

interface SessionFile {
  app: 'unPOINT';
  version: 1;
  savedAt: string;
  session: SessionData;
  sounds: Sound[];
}

/** Everything (settings, chain, projects, diary, library and its audio) in one zip. */
export async function saveSessionFile(): Promise<{ name: string; bytes: number; sounds: number }> {
  const app = useApp.getState();
  const file: SessionFile = { app: 'unPOINT', version: 1, savedAt: new Date().toISOString(), session: snapshotSession(), sounds: app.sounds };
  const enc = new TextEncoder();
  const entries = [{ name: 'session.json', data: enc.encode(JSON.stringify(file)) }];
  for (const s of app.sounds) {
    const blob = await db.loadAudio(s.id);
    if (blob) entries.push({ name: `audio/${s.id}.wav`, data: new Uint8Array(await blob.arrayBuffer()) });
    const orig = s.edited ? await db.loadOriginal(s.id) : undefined;
    if (orig) entries.push({ name: `original/${s.id}.wav`, data: new Uint8Array(await orig.arrayBuffer()) });
  }
  const zip = makeZip(entries);
  const base = (app.pieceTitle.replace(/[\[\]]/g, '').trim() || 'unpoint').replace(/[^\w.-]+/g, '_');
  const name = `${base}.unpoint.zip`;
  const url = URL.createObjectURL(zip);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 8000);
  return { name, bytes: zip.size, sounds: app.sounds.length };
}

/** Replaces the current library and session with the contents of a session file. */
export async function loadSessionFile(f: File, onStep: (t: string) => void): Promise<number> {
  const zip = readZip(await f.arrayBuffer());
  const raw = zip.get('session.json');
  if (!raw) throw new Error('no session.json inside: is this an unPOINT session file?');
  const file = JSON.parse(new TextDecoder().decode(raw)) as SessionFile;
  if (file.app !== 'unPOINT') throw new Error('this is not an unPOINT session file');
  onStep('clearing the current library…');
  for (const s of useApp.getState().sounds) {
    forgetBuffer(s.id);
    await db.deleteSound(s.id);
  }
  let n = 0;
  for (const s of file.sounds) {
    onStep(`restoring ${++n} of ${file.sounds.length}: ${s.name}`);
    const bytes = zip.get(`audio/${s.id}.wav`);
    await db.saveSound(s);
    const ob = zip.get(`original/${s.id}.wav`);
    if (ob) await db.saveOriginal(s.id, new Blob([ob as BlobPart], { type: 'audio/wav' }));
    if (bytes) {
      const blob = new Blob([bytes as BlobPart], { type: 'audio/wav' });
      await db.saveAudio(s.id, blob);
      try {
        await db.savePeaks(s.id, computePeaks(await decodeBlob(blob)));
      } catch {
        /* a sound that cannot be decoded keeps its metadata but shows no waveform */
      }
    }
  }
  await db.saveSession(file.session);
  await useApp.getState().hydrate();
  return file.sounds.length;
}
