import { computePeaks, decodeBlob, forgetBuffer, getBuffer } from '../audio/buffers';
import { useApp } from '../state/store';
import { store as db } from './db';
import { encodeWav } from './wav';

export type TrimMode = 'replace' | 'copy';

/**
 * Cuts a sound to [start, end] seconds. RAW sounds are never changed: asking to replace one saves a copy instead.
 * For any other sound 'replace' first keeps the untouched original (see restoreOriginal), then overwrites the sound's audio in place
 * (loop region shifts with it); 'copy' leaves the original and adds a new sound that
 * lists the original as its parent. Cuts are sample-exact and keep full float precision.
 */
export async function trimSound(id: string, start: number, end: number, mode: TrimMode): Promise<string> {
  const app = useApp.getState();
  const sound = app.sounds.find((s) => s.id === id);
  const buffer = await getBuffer(id);
  if (!sound || !buffer) throw new Error('sound not available');

  if (mode === 'replace' && sound.kind === 'RAW') mode = 'copy'; // raw recordings are never overwritten

  const sr = buffer.sampleRate;
  const from = Math.max(0, Math.round(start * sr));
  const to = Math.min(buffer.length, Math.round(end * sr));
  if (to - from < 1) throw new Error('trim region is empty');

  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
    buffer.getChannelData(c).slice(from, to),
  );
  const blob = encodeWav(channels, sr);
  const newBuffer = await decodeBlob(blob);
  const peaks = computePeaks(newBuffer);
  const offsetSec = from / sr;
  const duration = newBuffer.duration;

  if (mode === 'replace') {
    // keep the very first version of this sound so it can always be brought back
    const current = await db.loadAudio(id);
    if (current) await db.saveOriginal(id, current);
    await Promise.all([db.saveAudio(id, blob), db.savePeaks(id, peaks)]);
    forgetBuffer(id);
    let loop = sound.loop && { start: sound.loop.start - offsetSec, end: sound.loop.end - offsetSec };
    if (loop) {
      loop = { start: Math.max(0, loop.start), end: Math.min(duration, loop.end) };
      if (loop.end - loop.start < 0.01) loop = undefined;
    }
    app.setPeaks(id, peaks);
    app.updateSound(id, { duration, loop, edited: true, originalLoop: sound.edited ? sound.originalLoop : sound.loop ?? null });
    app.bumpAudio();
    return id;
  }

  const taken = new Set(app.sounds.map((s) => s.name));
  let name = `${sound.name}_trim`;
  for (let i = 2; taken.has(name); i++) name = `${sound.name}_trim${i}`;
  const copy = app.addSound({
    name,
    kind: sound.kind,
    origin: sound.origin,
    duration,
    sampleRate: sr,
    tags: [...sound.tags],
    notes: '',
    phaseRole: sound.phaseRole,
    vocal: sound.vocal,
    punct: sound.punct,
    parents: [sound.id],
  });
  await Promise.all([db.saveAudio(copy.id, blob), db.savePeaks(copy.id, peaks)]);
  app.setPeaks(copy.id, peaks);
  return copy.id;
}

/** Puts back the untouched audio of a sound that was edited in place. */
export async function restoreOriginal(id: string): Promise<void> {
  const app = useApp.getState();
  const sound = app.sounds.find((s) => s.id === id);
  const blob = await db.loadOriginal(id);
  if (!sound || !blob) throw new Error('no original is kept for this sound');
  const buffer = await decodeBlob(blob);
  const peaks = computePeaks(buffer);
  await Promise.all([db.saveAudio(id, blob), db.savePeaks(id, peaks)]);
  forgetBuffer(id);
  app.setPeaks(id, peaks);
  app.updateSound(id, { duration: buffer.duration, loop: sound.originalLoop ?? undefined, edited: false, originalLoop: undefined });
  app.bumpAudio();
}
