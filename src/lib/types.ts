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

/** What is known about a recorded vocal articulation. Every field except the name and category may be left empty: nothing is guessed. */
export interface VocalGestureMetadata {
  ipaSymbol?: string;
  displayName: string;
  category: string;
  articulationPlace?: string;
  articulationManner?: string;
  voicing?: 'voiced' | 'voiceless' | 'mixed' | 'not-applicable';
  airflow?: string;
  language?: string;
  dialectOrVariety?: string;
  speakerLabel?: string;
  delivery?: 'neutral' | 'whispered' | 'breathy' | 'voiced' | 'exaggerated' | 'other';
  takeNumber?: number;
  /** 'unknown' is the default: rights are never assumed */
  sourceType?: 'self-recorded' | 'licensed-recording' | 'public-domain' | 'reference' | 'other' | 'unknown';
  sourceUrl?: string;
  licence?: string;
  attribution?: string;
}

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
  /** present when the sound is a vocal gesture */
  vocal?: VocalGestureMetadata;
  /** the words of a recording and when each is said (an estimate until corrected by hand); `machine` is true when the text came from speech recognition */
  transcript?: { text: string; language?: string; machine?: boolean; words: { w: string; a: number; b: number; reviewed?: boolean }[]; phones?: { p: string; a: number; b: number; reviewed?: boolean }[]; alignment?: { provider: string; model?: string; at: number } };
  /** a clip harvested from a longer recording: where it came from (the source is never changed) and the context kept around the chosen range */
  harvest?: { sourceId: string; start: number; end: number; padBefore: number; padAfter: number; orthography?: string; context?: string };
  /** punctuation roles the composer gave it (a user's musical association, never a linguistic one) */
  punct?: string[];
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
