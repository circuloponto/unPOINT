/** A performance on the map, rendered offline exactly as it was heard: the same fades and the same voice limit (the oldest voice fades out when a fifth starts). */
import type { Capture } from '../../state/captures';

export interface PerfEvent { t: number; c: Capture; moving: boolean }
export const MAX_VOICES = 4;

export async function renderPerformance(events: PerfEvent[]): Promise<AudioBuffer> {
  if (!events.length) throw new Error('nothing was played');
  const t0 = events[0].t;
  const ev = events.map((e) => ({ ...e, t: e.t - t0 + 0.02, buf: e.moving ? e.c.bufferMoving : e.c.buffer }));
  const sr = ev[0].buf.sampleRate;
  const ends = ev.map((e) => e.t + e.buf.duration);
  const cut = ev.map(() => Infinity);
  const active: number[] = [];
  ev.forEach((e, i) => {
    for (let k = active.length - 1; k >= 0; k--) if (Math.min(ends[active[k]], cut[active[k]]) <= e.t) active.splice(k, 1);
    active.push(i);
    while (active.length > MAX_VOICES) cut[active.shift()!] = e.t;
  });
  const total = ev.reduce((m, e, i) => Math.max(m, Math.min(ends[i], cut[i] + 0.08)), 0) + 0.1;
  const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(total * sr)), sr);
  ev.forEach((e, i) => {
    const s = oc.createBufferSource();
    s.buffer = e.buf;
    const g = oc.createGain();
    g.gain.setValueAtTime(0, e.t);
    g.gain.linearRampToValueAtTime(1, e.t + 0.005);
    if (Number.isFinite(cut[i])) { g.gain.setTargetAtTime(0, cut[i], 0.012); s.stop(cut[i] + 0.08); }
    s.connect(g).connect(oc.destination);
    s.start(e.t);
  });
  const out = await oc.startRendering();
  let pk = 0;
  for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i])); }
  if (pk > 0.98) { const k = 0.95 / pk; for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; } }
  return out;
}
