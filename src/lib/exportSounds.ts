import { getBuffer } from '../audio/buffers';
import { useApp } from '../state/store';
import { encodeWav } from './wav';
import { makeZip } from './zip';

export type Bits = 16 | 24 | 32;

export function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 8000);
}

const safe = (s: string) => s.replace(/[^\w.-]+/g, '_');

async function wavOf(id: string, bits: Bits): Promise<{ name: string; data: Uint8Array } | null> {
  const sound = useApp.getState().sounds.find((s) => s.id === id);
  const buf = await getBuffer(id);
  if (!sound || !buf) return null;
  const ch = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  const blob = encodeWav(ch, buf.sampleRate, [], { bits, info: { INAM: sound.name, ICMT: sound.tags.join(', '), ISFT: 'unPOINT' } });
  return { name: `${safe(sound.name)}.wav`, data: new Uint8Array(await blob.arrayBuffer()) };
}

/** One sound as a .wav download. */
export async function exportSound(id: string, bits: Bits): Promise<string> {
  const f = await wavOf(id, bits);
  if (!f) throw new Error('sound not available');
  save(new Blob([f.data as BlobPart], { type: 'audio/wav' }), f.name);
  return f.name;
}

/** Several sounds in one zip of .wav files. Returns how many were written. */
export async function exportSounds(ids: string[], bits: Bits, zipName: string): Promise<number> {
  const files: { name: string; data: Uint8Array }[] = [];
  const used = new Set<string>();
  for (const id of ids) {
    const f = await wavOf(id, bits);
    if (!f) continue;
    let name = f.name;
    for (let i = 2; used.has(name); i++) name = f.name.replace(/\.wav$/, `_${i}.wav`);
    used.add(name);
    files.push({ name, data: f.data });
  }
  if (!files.length) throw new Error('nothing to export');
  save(makeZip(files), `${safe(zipName)}.zip`);
  return files.length;
}
