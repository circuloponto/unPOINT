import type { ModuleInstance } from '../dsp/types';
import type { TextureProject } from '../dsp/texture';
import type { ParticleProject } from '../dsp/particle';
import type { BuildProject } from '../dsp/path';
import type { SketchProject } from '../dsp/sketch';

export type Stage = 'collect' | 'classify' | 'transform' | 'compose' | 'export';

export const STAGES: { id: Stage; label: string }[] = [
  { id: 'collect', label: '1 Collect' },
  { id: 'classify', label: '2 Listen & Classify' },
  { id: 'transform', label: '3 Transform' },
  { id: 'compose', label: '4 Compose' },
  { id: 'export', label: '5 Export' },
];

/** RAW = recorded/imported, TRANSF = rendered by Transform, OBJ = sound objects from Compose */
export type LibraryKind = 'RAW' | 'TRANSF' | 'OBJ';
export type Origin = 'REC' | 'IMP' | 'TRF' | 'OBJ';
export type PhaseRole = 'attack' | 'continuation' | 'ending';

export interface Sound {
  id: string;
  name: string;
  kind: LibraryKind;
  origin: Origin;
  duration: number; // seconds
  sampleRate: number;
  tags: string[];
  notes: string;
  phaseRole?: PhaseRole;
  loop?: { start: number; end: number };
  /** ids of source sounds, for the family tree */
  parents: string[];
  /** how a transformed sound was made: module names with the parameters used */
  recipe?: { module: string; params: Record<string, number | string> }[];
  /** true when this sound's audio was changed in place and the untouched original is kept (see Restore original) */
  edited?: boolean;
  /** the loop region the sound had before it was edited in place */
  originalLoop?: { start: number; end: number } | null;
  createdAt: number;
}

export interface DiaryEntry {
  id: string;
  at: number;
  text: string;
}

export interface SessionData {
  chain?: ModuleInstance[];
  texture?: TextureProject;
  particle?: ParticleProject;
  build?: BuildProject;
  theme?: 'dark' | 'light';
  lowCpu?: boolean;
  sketch?: SketchProject;
  selectedModule?: string | null;
  stage: Stage;
  pieceTitle: string;
  warmth: number; // 0..100
  accent: string;
  vocabulary: string[];
  diary: DiaryEntry[];
  selectedId: string | null;
}
