/**
 * Lets your own recordings feed the Text score. Every recording that has a transcript with word timing (see Phonetic harvest)
 * is cut into one library sound per word, and into one per phone where phones were aligned. The words are named after what is said,
 * so typing that word later plays your voice saying it. Recordings already cut are not cut again.
 */
import { getBuffer } from '../audio/buffers';
import { useApp } from '../state/store';
import { addRendered } from './ingest';
import type { Sound } from './types';
import { setVocal } from './vocal';

const clean = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{M}]/gu, '');
const arpa = (p: string) => /^[A-Z]+[0-9]?$/.test(p);

export async function feedFromTranscripts(limit = 400): Promise<{ made: Sound[]; sources: number; skipped: number }> {
  const app = useApp.getState();
  const made: Sound[] = [];
  let sources = 0, skipped = 0;
  for (const src of app.sounds) {
    const tr = src.transcript;
    if (!tr?.words.length) continue;
    const done = app.sounds.some((x) => x.tags.includes('fed') && x.harvest?.sourceId === src.id);
    if (done) { skipped++; continue; }
    const buf = await getBuffer(src.id);
    if (!buf) continue;
    sources++;
    const cut = async (a: number, b: number, name: string, tags: string[], extra: Partial<Sound>, ipa?: string) => {
      if (made.length >= limit || b - a < 0.02) return;
      const sr = buf.sampleRate;
      const from = Math.max(0, Math.floor((a - 0.01) * sr)), to = Math.min(buf.length, Math.ceil((b + 0.03) * sr));
      const fi = Math.min(Math.round(0.004 * sr), (to - from) >> 2), fo = Math.min(Math.round(0.02 * sr), (to - from) >> 2);
      const ch = Array.from({ length: buf.numberOfChannels }, (_, c) => {
        const d = buf.getChannelData(c).slice(from, to);
        for (let k = 0; k < fi; k++) d[k] *= k / fi;
        for (let k = 0; k < fo; k++) d[d.length - 1 - k] *= k / fo;
        return d;
      });
      const s = await addRendered({ channels: ch, sampleRate: sr, name, parents: [src.id], tags: [...src.tags.filter((t) => t !== 'vocal'), ...tags, 'fed'], recipe: [{ module: 'Feed from transcript', params: { from: +a.toFixed(3), to: +b.toFixed(3) } }] });
      app.updateSound(s.id, { harvest: { sourceId: src.id, start: a, end: b, padBefore: 0.01, padAfter: 0.03, context: name }, notes: `from ${src.name} at ${a.toFixed(2)} s`, ...extra });
      if (ipa) setVocal(s.id, { displayName: name, ipaSymbol: ipa, category: 'Non-lexical gestures', language: tr.language, sourceType: src.vocal?.sourceType ?? (src.origin === 'REC' ? 'self-recorded' : 'unknown') });
      made.push(useApp.getState().sounds.find((x) => x.id === s.id) ?? s);
    };
    for (const w of tr.words) {
      const n = clean(w.w);
      if (n) await cut(w.a, w.b, n, ['word'], {});
    }
    for (const p of tr.phones ?? []) {
      if (!p.p || arpa(p.p) || p.p === 'spn') continue;
      await cut(p.a, p.b, p.p, ['phone'], {}, p.p);
    }
  }
  return { made, sources, skipped };
}
