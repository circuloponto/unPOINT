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
export async function trimSound(id: string, start: number, end: number, mode: TrimMode, tag = 'trim'): Promise<string> {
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
  let name = `${sound.name}_${tag}`;
  for (let i = 2; taken.has(name); i++) name = `${sound.name}_${tag}${i}`;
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

/** The loudest sample of a sound, in dBFS (−Infinity for silence). */
export async function peakDb(id: string): Promise<number> {
  const buffer = await getBuffer(id);
  if (!buffer) return -Infinity;
  let p = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > p) p = a; }
  }
  return p > 0 ? 20 * Math.log10(p) : -Infinity;
}

/**
 * Changes a sound's level by `gainDb`. Same rules as trimSound: RAW sounds are never changed (a copy is made),
 * 'replace' keeps the untouched original so "Restore original" brings it back, 'copy' adds a new sound.
 */
export async function gainSound(id: string, gainDb: number, mode: TrimMode): Promise<string> {
  const app = useApp.getState();
  const sound = app.sounds.find((s) => s.id === id);
  const buffer = await getBuffer(id);
  if (!sound || !buffer) throw new Error('sound not available');
  if (mode === 'replace' && sound.kind === 'RAW') mode = 'copy';

  const g = Math.pow(10, gainDb / 20);
  const sr = buffer.sampleRate;
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => {
    const d = buffer.getChannelData(c).slice();
    for (let i = 0; i < d.length; i++) d[i] *= g;
    return d;
  });
  const blob = encodeWav(channels, sr);
  const peaks = computePeaks(await decodeBlob(blob));

  if (mode === 'replace') {
    const current = await db.loadAudio(id);
    if (current) await db.saveOriginal(id, current);
    await Promise.all([db.saveAudio(id, blob), db.savePeaks(id, peaks)]);
    forgetBuffer(id);
    app.setPeaks(id, peaks);
    app.updateSound(id, { edited: true, originalLoop: sound.edited ? sound.originalLoop : sound.loop ?? null });
    app.bumpAudio();
    return id;
  }

  const taken = new Set(app.sounds.map((s) => s.name));
  const tag = `${gainDb >= 0 ? '+' : ''}${gainDb.toFixed(1)}dB`.replace('.', 'p');
  let name = `${sound.name}_${tag}`;
  for (let i = 2; taken.has(name); i++) name = `${sound.name}_${tag}_${i}`;
  const copy = app.addSound({
    name,
    kind: sound.kind,
    origin: sound.origin,
    duration: buffer.duration,
    sampleRate: sr,
    tags: [...sound.tags],
    notes: '',
    phaseRole: sound.phaseRole,
    vocal: sound.vocal,
    punct: sound.punct,
    loop: sound.loop,
    parents: [sound.id],
  });
  await Promise.all([db.saveAudio(copy.id, blob), db.savePeaks(copy.id, peaks)]);
  app.setPeaks(copy.id, peaks);
  return copy.id;
}
