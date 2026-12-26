/**
 * Captured Clatter sounds for the sound map. Each capture is one triggered sound rendered offline twice (without and
 * with its movement) plus the plain settings that made it. Held in memory: the most recent ones are kept up to a
 * limit, kept ones are never dropped.
 */
import { create } from 'zustand';
import type { CaptureSettings, Plan } from '../screens/transform/Clatter';
import type { RevP } from '../screens/transform/Clatter';

export const MAX_CAPTURES = 1000;
/** a capture whose peak is below this (dBFS) is silent and is not kept */
export const SILENT_DB = -70;

/** the peak of a buffer in dBFS */
export function peakDb(b: AudioBuffer): number {
  let pk = 0;
  for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; } }
  return pk > 0 ? 20 * Math.log10(pk) : -Infinity;
}
export const isSilent = (c: { buffer: AudioBuffer; bufferMoving: AudioBuffer }) => peakDb(c.buffer) < SILENT_DB || peakDb(c.bufferMoving) < SILENT_DB;

export interface Capture {
  id: string;
  sourceName: string;
  createdAt: number;
  /** the seed the plan was drawn from (and its graph built under) */
  seed: number;
  /** plain data: what was drawn, without audio */
  settings: CaptureSettings;
  /** effects, no trajectory and no reverb: this is the one analysed */
  buffer: AudioBuffer;
  /** as Clatter plays it: trajectory, distance and reverb */
  bufferMoving: AudioBuffer;
  features: Record<string, number> | null;
  position: { x: number; y: number } | null;
  kept: boolean;
  tags: string[];
  parentId: string | null;
  /** how it came about: drawn by "Generate", or captured while playing live */
  origin: 'generate' | 'live' | 'vary' | 'bridge';
  /** not plain data: what "recreate" renders again (the plan holds its source sound, and the reverb its impulse) */
  plan: Plan;
  rev: { p: RevP; ir: AudioBuffer } | null;
}

/** an ordered group of sounds, played in sequence with a gap between them */
export interface Family { id: string; name: string; ids: string[]; gapMs: number }

interface CapState {
  families: Family[];
  setFamilies: (f: Family[]) => void;
  /** set after the saved families have been read, so an empty list is not saved over them */
  familiesLoaded: boolean;
  captures: Capture[];
  /** what is happening in the background (restoring the saved captures), or null */
  status: string | null;
  setStatus: (s: string | null) => void;
  add: (c: Capture) => void;
  toggleKeep: (id: string) => void;
  update: (id: string, patch: Partial<Capture>) => void;
  replaceAudio: (id: string, buffer: AudioBuffer, bufferMoving: AudioBuffer) => void;
  clearUnkept: () => void;
  setFeatures: (id: string, f: Record<string, number>) => void;
  setPositions: (pos: Record<string, { x: number; y: number }>) => void;
  /** removes the silent ones, returns how many */
  removeSilent: () => number;
}

let seq = 0;
export const captureId = () => `cap${Date.now().toString(36)}${(++seq).toString(36)}`;

export const useCaptures = create<CapState>((set) => ({
  captures: [],
  families: [],
  familiesLoaded: false,
  setFamilies: (families) => set({ families }),
  status: null,
  setStatus: (status) => set({ status }),
  add: (c) => set((s) => {
    if (isSilent(c)) return s; // nothing to hear: not kept
    const all = [...s.captures, c];
    // over the limit: the oldest that are not kept go first
    let over = all.filter((x) => !x.kept).length - MAX_CAPTURES;
    return { captures: over > 0 ? all.filter((x) => x.kept || over-- <= 0) : all };
  }),
  update: (id, patch) => set((s) => ({ captures: s.captures.map((c) => (c.id === id ? { ...c, ...patch } : c)) })),
  toggleKeep: (id) => set((s) => ({ captures: s.captures.map((c) => (c.id === id ? { ...c, kept: !c.kept } : c)) })),
  replaceAudio: (id, buffer, bufferMoving) => set((s) => ({ captures: s.captures.map((c) => (c.id === id ? { ...c, buffer, bufferMoving } : c)) })),
  clearUnkept: () => set((s) => ({ captures: s.captures.filter((c) => c.kept) })),
  removeSilent: () => {
    let n = 0;
    set((s) => ({ captures: s.captures.filter((c) => { const bad = isSilent(c); if (bad) n++; return !bad; }) }));
    return n;
  },
  setPositions: (pos) => set((s) => ({ captures: s.captures.map((c) => (pos[c.id] ? { ...c, position: pos[c.id] } : c)) })),
  setFeatures: (id, f) => set((s) => ({ captures: s.captures.map((c) => (c.id === id ? { ...c, features: f } : c)) })),
}));
