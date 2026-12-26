/**
 * Captured Clatter sounds for the sound map. Each capture is one triggered sound rendered offline twice (without and
 * with its movement) plus the plain settings that made it. Held in memory: the most recent ones are kept up to a
 * limit, kept ones are never dropped.
 */
import { create } from 'zustand';
import type { CaptureSettings, Plan } from '../screens/transform/Clatter';
import type { RevP } from '../screens/transform/Clatter';

export const MAX_CAPTURES = 200;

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
  origin: 'generate' | 'live';
  /** not plain data: what "recreate" renders again (the plan holds its source sound, and the reverb its impulse) */
  plan: Plan;
  rev: { p: RevP; ir: AudioBuffer } | null;
}

interface CapState {
  captures: Capture[];
  add: (c: Capture) => void;
  toggleKeep: (id: string) => void;
  replaceAudio: (id: string, buffer: AudioBuffer, bufferMoving: AudioBuffer) => void;
  clearUnkept: () => void;
  setFeatures: (id: string, f: Record<string, number>) => void;
}

let seq = 0;
export const captureId = () => `cap${Date.now().toString(36)}${(++seq).toString(36)}`;

export const useCaptures = create<CapState>((set) => ({
  captures: [],
  add: (c) => set((s) => {
    const all = [...s.captures, c];
    // over the limit: the oldest that are not kept go first
    let over = all.filter((x) => !x.kept).length - MAX_CAPTURES;
    return { captures: over > 0 ? all.filter((x) => x.kept || over-- <= 0) : all };
  }),
  toggleKeep: (id) => set((s) => ({ captures: s.captures.map((c) => (c.id === id ? { ...c, kept: !c.kept } : c)) })),
  replaceAudio: (id, buffer, bufferMoving) => set((s) => ({ captures: s.captures.map((c) => (c.id === id ? { ...c, buffer, bufferMoving } : c)) })),
  clearUnkept: () => set((s) => ({ captures: s.captures.filter((c) => c.kept) })),
  setFeatures: (id, f) => set((s) => ({ captures: s.captures.map((c) => (c.id === id ? { ...c, features: f } : c)) })),
}));
