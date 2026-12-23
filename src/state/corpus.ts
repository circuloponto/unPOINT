/**
 * The corpus: reference works, the segments marked in them, the relationships between segments, observations and
 * compositional models. It is kept apart from the playable sound library on purpose: reference audio is for study.
 */
import { create } from 'zustand';
import { store as db } from '../lib/db';
import { uid } from '../lib/format';

export type LicenceStatus = 'unknown' | 'owned' | 'licensed' | 'permission' | 'reference-only';
export type AnalysisStatus = 'awaiting' | 'partial' | 'full';

export interface Work {
  id: string;
  title: string;
  composer: string;
  year?: string;
  duration: number;
  sourceFormat: string;
  channelCount: number;
  sampleRate: number;
  licenceStatus: LicenceStatus;
  sourceNotes: string;
  /** the name of the file it was loaded from; the app keeps its own copy of the audio, never touching the original */
  sourceFileName: string;
  addedAt: number;
  analysisStatus: AnalysisStatus;
}

/** the composer's own listening notes on a segment; free text, never filled in by the machine */
export const ANNOTATION_FIELDS: [string, string][] = [
  ['character', 'sound-object character'], ['material', 'perceived material or source quality'], ['distance', 'distance and spatial perspective'],
  ['recognisability', 'how recognisable it is'], ['transformation', 'transformation behaviour'], ['tension', 'tension or dramatic function'],
  ['density', 'event density and pacing'], ['relation', 'recurrence or relation to another segment'], ['why', 'why it matters compositionally'],
];

export interface Segment {
  id: string;
  workId: string;
  startTime: number;
  endTime: number;
  label: string;
  boundarySource: 'manual' | 'automatic';
  /** measurements (RMS, centroid…), with the settings used, filled in by analysis */
  machineFeatures?: Record<string, number | string>;
  humanAnnotations: Record<string, string>;
  notes: string;
}

export const RELATION_TYPES = ['same material', 'recurrence', 'variation', 'transformation', 'family resemblance', 'contrast', 'response', 'continuation', 'interruption'];
export interface Relationship { id: string; fromSegmentId: string; toSegmentId: string; relationshipType: string; confidence?: number; humanVerified: boolean; suggested?: boolean; notes: string }
export interface Observation { id: string; text: string; segmentIds: string[]; createdAt: number }
export interface CompModel { id: string; name: string; description: string; sequence: string[]; segmentIds: string[]; notes: string }

/**
 * An Object Profile keeps three kinds of information apart: what the composer hears (perceptual), what was measured
 * (measured) and what the object might do in a composition (interpretation).
 */
export interface ObjectProfile {
  id: string;
  name: string;
  createdAt: number;
  provenance: {
    referenceWorkId?: string; referenceSegmentId?: string; referenceStartTime?: number; referenceEndTime?: number;
    sourceRecordingReference: string; separationBackend: string; separationModelVersion?: string; separationPrompt?: string;
    separationSettings?: Record<string, number | string>; rightsStatus: string; notes: string;
  };
  /** audio kept by the app, under refaudio keys; absent when it was not retained */
  audio: { passage?: string; target?: string; residual?: string };
  perceptual: { description: string; instructions: string; descriptors: Record<string, string>; tags: string[]; certainty: string };
  measured: { version: string; settings: Record<string, number | string>; of: 'target' | 'passage'; values: { key: string; label: string; value: number | null; unit: string; note?: string }[] };
  interpretation: { preserve: string[]; mayTransform: string[]; contrasts: string; recurrence: string; relations: string; notes: string };
}

interface CorpusData { works: Work[]; segments: Segment[]; relationships: Relationship[]; observations: Observation[]; models: CompModel[]; profiles: ObjectProfile[] }

interface CorpusState extends CorpusData {
  loaded: boolean;
  addProfile: (p: ObjectProfile) => void;
  updateProfile: (id: string, p: Partial<ObjectProfile>) => void;
  removeProfile: (id: string) => void;
  selectedWork: string | null;
  selectedSegment: string | null;
  load: () => Promise<void>;
  addWork: (blob: Blob, info: Omit<Work, 'id' | 'addedAt' | 'analysisStatus' | 'sourceFormat'> & { sourceFormat?: string }) => Promise<Work>;
  updateWork: (id: string, p: Partial<Work>) => void;
  removeWork: (id: string) => void;
  addSegment: (workId: string, start: number, end: number) => Segment;
  updateSegment: (id: string, p: Partial<Segment>) => void;
  removeSegment: (id: string) => void;
  selectWork: (id: string | null) => void;
  selectSegment: (id: string | null) => void;
}

export const useCorpus = create<CorpusState>((set, get) => {
  let timer: number | null = null;
  const persist = () => {
    if (timer != null) clearTimeout(timer);
    timer = window.setTimeout(() => {
      const { works, segments, relationships, observations, models, profiles } = get();
      void db.saveCorpus({ works, segments, relationships, observations, models, profiles } satisfies CorpusData);
    }, 300);
  };
  const upd = (f: (s: CorpusState) => Partial<CorpusState>) => { set(f); persist(); };
  return {
    works: [], segments: [], relationships: [], observations: [], models: [], profiles: [],
    loaded: false, selectedWork: null, selectedSegment: null,
    async load() {
      if (get().loaded) return;
      const d = (await db.loadCorpus()) as Partial<CorpusData> | undefined;
      set({ works: d?.works ?? [], segments: d?.segments ?? [], relationships: d?.relationships ?? [], observations: d?.observations ?? [], models: d?.models ?? [], profiles: d?.profiles ?? [], loaded: true });
    },
    addProfile: (p) => upd((s) => ({ profiles: [...s.profiles, p] })),
    updateProfile: (id, p) => upd((s) => ({ profiles: s.profiles.map((x) => (x.id === id ? { ...x, ...p } : x)) })),
    removeProfile(id) {
      const pr = get().profiles.find((x) => x.id === id);
      for (const k of Object.values(pr?.audio ?? {})) if (k) void db.deleteRef(k);
      upd((s) => ({ profiles: s.profiles.filter((x) => x.id !== id) }));
    },
    async addWork(blob, info) {
      const w: Work = { ...info, sourceFormat: info.sourceFormat ?? (blob.type || 'audio'), id: uid(), addedAt: Date.now(), analysisStatus: 'awaiting' };
      await db.saveRef(w.id, blob);
      upd((s) => ({ works: [...s.works, w], selectedWork: w.id }));
      return w;
    },
    updateWork: (id, p) => upd((s) => ({ works: s.works.map((w) => (w.id === id ? { ...w, ...p } : w)) })),
    removeWork(id) {
      // only the app's own copy of the audio goes; the file the composer loaded is untouched
      void db.deleteRef(id);
      const gone = new Set(get().segments.filter((x) => x.workId === id).map((x) => x.id));
      upd((s) => ({
        works: s.works.filter((w) => w.id !== id),
        segments: s.segments.filter((x) => x.workId !== id),
        relationships: s.relationships.filter((r) => !gone.has(r.fromSegmentId) && !gone.has(r.toSegmentId)),
        selectedWork: s.selectedWork === id ? null : s.selectedWork,
        selectedSegment: s.selectedSegment && gone.has(s.selectedSegment) ? null : s.selectedSegment,
      }));
    },
    addSegment(workId, start, end) {
      const n = get().segments.filter((x) => x.workId === workId).length + 1;
      const seg: Segment = { id: uid(), workId, startTime: Math.min(start, end), endTime: Math.max(start, end), label: `segment ${n}`, boundarySource: 'manual', humanAnnotations: {}, notes: '' };
      upd((s) => ({ segments: [...s.segments, seg], selectedSegment: seg.id }));
      return seg;
    },
    updateSegment: (id, p) => upd((s) => ({ segments: s.segments.map((x) => (x.id === id ? { ...x, ...p } : x)) })),
    removeSegment: (id) => upd((s) => ({
      segments: s.segments.filter((x) => x.id !== id),
      relationships: s.relationships.filter((r) => r.fromSegmentId !== id && r.toSegmentId !== id),
      selectedSegment: s.selectedSegment === id ? null : s.selectedSegment,
    })),
    selectWork: (id) => set({ selectedWork: id, selectedSegment: null }),
    selectSegment: (id) => set({ selectedSegment: id }),
  };
});
