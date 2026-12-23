/**
 * Attack / continuation / ending, read from a sound's amplitude envelope. The measurements are written into Clatter's
 * sounds.csv, so Compose can classify exported sounds from the file alone (and re-decide with new thresholds later
 * without re-exporting). When the measurements are missing, Compose measures the audio itself with the same function.
 */
import type { PhaseRole } from './types';

export interface Feat {
  /** seconds between the first and last moment above 5% of the loudest point */
  dur: number;
  /** milliseconds from 10% to 90% of the peak: how abrupt the start is */
  onsetMs: number;
  /** where the loudest point falls in the sound: 0 = start, 1 = end */
  peakPos: number;
  /** loudness of the last 30% divided by that of the first 30% */
  tailRatio: number;
  peakDb: number;
}

const WIN = 0.005;

export function analyse(ch: Float32Array[], sr: number): Feat | null {
  const n = ch[0]?.length ?? 0;
  const win = Math.max(1, Math.round(sr * WIN));
  const frames = Math.floor(n / win);
  if (frames < 1) return null;
  const env = new Float32Array(frames);
  let peak = 0;
  let mx = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (const d of ch) for (let i = f * win; i < (f + 1) * win; i++) { const v = d[i]; sum += v * v; const a = Math.abs(v); if (a > peak) peak = a; }
    env[f] = Math.sqrt(sum / (win * ch.length));
    if (env[f] > mx) mx = env[f];
  }
  if (!(mx > 1e-6)) return null;
  let first = 0;
  while (first < frames - 1 && env[first] < 0.05 * mx) first++;
  let last = frames - 1;
  while (last > first && env[last] < 0.05 * mx) last--;
  const act = last - first + 1;
  let peakF = first;
  for (let f = first; f <= last; f++) if (env[f] > env[peakF]) peakF = f;
  let lo = first;
  while (lo < last && env[lo] < 0.1 * mx) lo++;
  let hi = lo;
  while (hi < last && env[hi] < 0.9 * mx) hi++;
  const n30 = Math.max(1, Math.round(act * 0.3));
  const mean = (a: number, b: number) => { let s = 0; for (let f = a; f < b; f++) s += env[f]; return s / Math.max(1, b - a); };
  const head = mean(first, first + n30);
  const tail = mean(last - n30 + 1, last + 1);
  return {
    dur: (act * win) / sr,
    onsetMs: (hi - lo) * WIN * 1000,
    peakPos: act > 1 ? (peakF - first) / (act - 1) : 0,
    tailRatio: head > 1e-9 ? tail / head : 1,
    peakDb: 20 * Math.log10(Math.max(1e-9, peak)),
  };
}

/** abrupt start with the weight at the front = attack; falls away to nothing = ending; anything else = continuation */
export function roleFrom(f: Feat): PhaseRole {
  if (f.dur < 0.08) return 'attack';
  if (f.onsetMs <= 60 && f.peakPos <= 0.3 && f.tailRatio < 0.85) return 'attack';
  if (f.tailRatio < 0.4) return 'ending';
  return 'continuation';
}

/** a small CSV reader that understands quoted fields; returns one object per row, keyed by the header */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const head = rows.shift() ?? [];
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
}
