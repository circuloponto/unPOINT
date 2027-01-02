import { create } from 'zustand';
import { store as db } from '../lib/db';
import { uid } from '../lib/format';
import { defaultParams, moduleById } from '../dsp/modules';
import type { ModSpec, ModuleInstance } from '../dsp/types';
import { defaultTexture } from '../dsp/texture';
import type { TextureProject } from '../dsp/texture';
import { defaultParticle } from '../dsp/particle';
import type { ParticleProject } from '../dsp/particle';
import { defaultBuild } from '../dsp/path';
import type { BuildProject } from '../dsp/path';
import { defaultSketch } from '../dsp/sketch';
import type { SketchProject } from '../dsp/sketch';
import type { DiaryEntry, LibraryKind, SessionData, Sound, Stage } from '../lib/types';

const DEFAULT_VOCAB = [
  'metallic', 'sustained', 'shimmer', 'grainy', 'iterative', 'airy', 'soft',
  'bright', 'harsh', 'rising', 'falling', 'dense', 'creaking', 'wood',
];

interface State extends SessionData {
  ready: boolean;
  sounds: Sound[];
  peaks: Record<string, Float32Array>;
  setPeaks: (id: string, p: Float32Array) => void;
  libraryTab: LibraryKind;
  tagFilter: string;

  hydrate: () => Promise<void>;
  setStage: (s: Stage) => void;
  setPieceTitle: (t: string) => void;
  setWarmth: (w: number) => void;
  setAccent: (c: string) => void;
  theme: 'dark' | 'light';
  setTheme: (t: 'dark' | 'light') => void;
  /** cheaper previews: slower re-render, fewer modulation renders, calmer meters */
  lowCpu: boolean;
  setLowCpu: (on: boolean) => void;
  setLibraryTab: (k: LibraryKind) => void;
  setTagFilter: (t: string) => void;
  select: (id: string | null) => void;
  /** the rows selected with the mouse in the library list (several at once) */
  selection: string[];
  setSelection: (ids: string[]) => void;

  addSound: (s: Omit<Sound, 'id' | 'createdAt'> & { id?: string }) => Sound;
  updateSound: (id: string, patch: Partial<Sound>) => void;
  removeSound: (id: string) => void;

  addDiaryEntry: (text: string) => void;
  addVocabulary: (term: string) => void;
  /** Renames a term everywhere; if the new name already exists the two merge. */
  renameTerm: (from: string, to: string) => void;
  deleteTerm: (term: string) => void;

  chain: ModuleInstance[];
  selectedModule: string | null;
  addModule: (moduleId: string) => void;
  removeModule: (uid: string) => void;
  moveModule: (from: number, to: number) => void;
  setModuleParam: (uid: string, id: string, value: number | string) => void;
  setModuleEnabled: (uid: string, on: boolean) => void;
  setModuleMod: (uid: string, paramId: string, spec: ModSpec | null) => void;
  setModuleSteps: (uid: string, steps: number) => void;
  /** output gain of one processor, in dB */
  setModuleGain: (uid: string, db: number) => void;
  /** the chain before the last Mutate, so it can be discarded */
  mutateUndo: ModuleInstance[] | null;
  setChain: (chain: ModuleInstance[], undo?: ModuleInstance[] | null) => void;
  discardMutation: () => void;
  selectModule: (uid: string | null) => void;

  /** Transform shows the effect chain or the texture engine */
  view: 'chain' | 'texture' | 'particle' | 'phono' | 'micro' | 'waveset' | 'morph' | 'lpg' | 'clatter' | 'breath' | 'hachoir' | 'manege' | 'oblique' | 'evolution' | 'turntable' | 'cutup' | 'soundmagic' | 'loops' | 'swarm' | 'couvee' | 'speak' | 'void' | 'corpus' | 'study' | 'soundmap' | 'learn';
  setView: (v: 'chain' | 'texture' | 'particle' | 'phono' | 'micro' | 'waveset' | 'morph' | 'lpg' | 'clatter' | 'breath' | 'hachoir' | 'manege' | 'oblique' | 'evolution' | 'turntable' | 'cutup' | 'soundmagic' | 'loops' | 'swarm' | 'couvee' | 'speak' | 'void' | 'corpus' | 'study' | 'soundmap' | 'learn') => void;
  particle: ParticleProject;
  setParticle: (patch: Partial<ParticleProject>) => void;
  texture: TextureProject;
  setTexture: (patch: Partial<TextureProject>) => void;
  build: BuildProject;
  setBuild: (patch: Partial<BuildProject>) => void;
  sketch: SketchProject;
  setSketch: (patch: Partial<SketchProject>) => void;

  /** Bumped when a sound's audio changes in place (trim), so the engine reloads it. */
  audioRev: number;
  bumpAudio: () => void;
}

export const useApp = create<State>((set, get) => ({
  ready: false,
  stage: 'classify',
  pieceTitle: '[working title]',
  warmth: 35,
  accent: '#00ff9c',
  vocabulary: DEFAULT_VOCAB,
  diary: [],
  selectedId: null,
  sounds: [],
  peaks: {},
  setPeaks: (id, p) => set((s) => ({ peaks: { ...s.peaks, [id]: p } })),
  libraryTab: 'RAW',
  tagFilter: '',

  async hydrate() {
    const [session, sounds, peaks] = await Promise.all([db.loadSession(), db.loadSounds(), db.loadAllPeaks()]);
    sounds.sort((a, b) => a.createdAt - b.createdAt);
    set({
      ...(session ?? {}),
      // modules saved by an older version may lack newer parameters: fill them with defaults
      chain: (session?.chain ?? []).map((m) => {
        const def = moduleById(m.moduleId);
        return def ? { ...m, params: { ...defaultParams(def), ...m.params } } : m;
      }),
      selectedModule: session?.selectedModule ?? null,
      texture: { ...defaultTexture(), ...(session?.texture ?? {}) },
      particle: (() => {
        const d = defaultParticle();
        const s = session?.particle;
        return s ? { ...d, ...s, params: { ...d.params, ...s.params } } : d;
      })(),
      build: { ...defaultBuild(), ...(session?.build ?? {}) },
      sketch: { ...defaultSketch(), ...(session?.sketch ?? {}) },
      sounds,
      peaks,
      ready: true,
    });
    applyAccent(get().accent);
    document.documentElement.dataset.theme = get().theme ?? 'dark';
    set({ theme: get().theme ?? 'dark', lowCpu: get().lowCpu ?? false });
  },

  setStage: (stage) => set({ stage }),
  setPieceTitle: (pieceTitle) => set({ pieceTitle }),
  setWarmth: (warmth) => set({ warmth }),
  setAccent: (accent) => {
    applyAccent(accent);
    set({ accent });
  },
  theme: 'dark',
  setTheme: (theme) => {
    document.documentElement.dataset.theme = theme;
    set({ theme });
  },
  lowCpu: false,
  setLowCpu: (lowCpu) => set({ lowCpu }),
  setLibraryTab: (libraryTab) => set({ libraryTab }),
  setTagFilter: (tagFilter) => set({ tagFilter }),
  select: (selectedId) => set({ selectedId }),
  selection: [],
  setSelection: (selection) => set({ selection }),

  addSound(input) {
    const sound: Sound = { ...input, id: input.id ?? uid(), createdAt: Date.now() };
    set((s) => ({ sounds: [...s.sounds, sound] }));
    void db.saveSound(sound);
    return sound;
  },
  updateSound(id, patch) {
    let next: Sound | undefined;
    set((s) => ({
      sounds: s.sounds.map((x) => (x.id === id ? (next = { ...x, ...patch }) : x)),
    }));
    if (next) void db.saveSound(next);
  },
  removeSound(id) {
    set((s) => ({
      peaks: Object.fromEntries(Object.entries(s.peaks).filter(([k]) => k !== id)),
      sounds: s.sounds.filter((x) => x.id !== id),
      selectedId: s.selectedId === id ? null : s.selectedId,
    }));
    void db.deleteSound(id);
  },

  addDiaryEntry(text) {
    const entry: DiaryEntry = { id: uid(), at: Date.now(), text };
    set((s) => ({ diary: [entry, ...s.diary] }));
  },
  addVocabulary(term) {
    const t = term.trim().toLowerCase();
    if (!t || get().vocabulary.includes(t)) return;
    set((s) => ({ vocabulary: [...s.vocabulary, t] }));
  },
  renameTerm(from, to) {
    const next = to.trim().toLowerCase();
    if (!next || next === from) return;
    const retag = (tags: string[]) => [...new Set(tags.map((t) => (t === from ? next : t)))];
    const changed: Sound[] = [];
    set((s) => ({
      vocabulary: [...new Set(s.vocabulary.map((t) => (t === from ? next : t)))],
      sounds: s.sounds.map((x) => {
        if (!x.tags.includes(from)) return x;
        const y = { ...x, tags: retag(x.tags) };
        changed.push(y);
        return y;
      }),
    }));
    changed.forEach((x) => void db.saveSound(x));
  },
  deleteTerm(term) {
    const changed: Sound[] = [];
    set((s) => ({
      vocabulary: s.vocabulary.filter((t) => t !== term),
      sounds: s.sounds.map((x) => {
        if (!x.tags.includes(term)) return x;
        const y = { ...x, tags: x.tags.filter((t) => t !== term) };
        changed.push(y);
        return y;
      }),
    }));
    changed.forEach((x) => void db.saveSound(x));
  },

  view: 'chain',
  setView: (view) => set({ view }),
  particle: defaultParticle(),
  setParticle: (patch) => set((s) => ({ particle: { ...s.particle, ...patch } })),
  texture: defaultTexture(),
  setTexture: (patch) => set((s) => ({ texture: { ...s.texture, ...patch } })),
  build: defaultBuild(),
  setBuild: (patch) => set((s) => ({ build: { ...s.build, ...patch } })),
  sketch: defaultSketch(),
  setSketch: (patch) => set((s) => ({ sketch: { ...s.sketch, ...patch } })),

  chain: [],
  selectedModule: null,
  addModule(moduleId) {
    const def = moduleById(moduleId);
    if (!def) return;
    const inst: ModuleInstance = { uid: uid(), moduleId, params: defaultParams(def), enabled: true };
    set((s) => ({ chain: [...s.chain, inst], selectedModule: inst.uid }));
  },
  removeModule(id) {
    set((s) => ({
      chain: s.chain.filter((m) => m.uid !== id),
      selectedModule: s.selectedModule === id ? null : s.selectedModule,
    }));
  },
  moveModule(from, to) {
    set((s) => {
      if (from === to || from < 0 || to < 0 || from >= s.chain.length || to >= s.chain.length) return s;
      const next = [...s.chain];
      const [m] = next.splice(from, 1);
      next.splice(to, 0, m);
      return { chain: next };
    });
  },
  setModuleParam(id, key, value) {
    set((s) => ({ chain: s.chain.map((m) => (m.uid === id ? { ...m, params: { ...m.params, [key]: value } } : m)) }));
  },
  setModuleMod(id, paramId, spec) {
    set((s) => ({
      chain: s.chain.map((m) => {
        if (m.uid !== id) return m;
        const mods = { ...(m.mods ?? {}) };
        if (spec) mods[paramId] = spec;
        else delete mods[paramId];
        return { ...m, mods };
      }),
    }));
  },
  setModuleSteps(id, steps) {
    set((s) => ({ chain: s.chain.map((m) => (m.uid === id ? { ...m, modSteps: steps } : m)) }));
  },
  mutateUndo: null,
  setChain(chain, undo = null) {
    set({ chain, mutateUndo: undo, selectedModule: chain[0]?.uid ?? null });
  },
  discardMutation() {
    const u = get().mutateUndo;
    if (u) set({ chain: u, mutateUndo: null, selectedModule: u[0]?.uid ?? null });
  },
  setModuleEnabled(id, on) {
    set((s) => ({ chain: s.chain.map((m) => (m.uid === id ? { ...m, enabled: on } : m)) }));
  },
  setModuleGain(id, db) {
    set((s) => ({ chain: s.chain.map((m) => (m.uid === id ? { ...m, gain: db } : m)) }));
  },
  selectModule: (selectedModule) => set({ selectedModule }),

  audioRev: 0,
  bumpAudio: () => set((s) => ({ audioRev: s.audioRev + 1 })),
}));

function applyAccent(c: string) {
  const r = document.documentElement.style;
  r.setProperty('--accent', c);
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  if (m) {
    const [R, G, B] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16));
    r.setProperty('--accent-dim', `rgba(${R}, ${G}, ${B}, 0.07)`);
    r.setProperty('--accent-mid', `rgba(${R}, ${G}, ${B}, 0.35)`);
  }
}

/** The session fields as they are saved (autosave and session files use the same shape). */
export function snapshotSession(): SessionData {
  const s = useApp.getState();
  return {
    stage: s.stage,
    pieceTitle: s.pieceTitle,
    warmth: s.warmth,
    accent: s.accent,
    vocabulary: s.vocabulary,
    diary: s.diary,
    selectedId: s.selectedId,
    chain: s.chain,
    selectedModule: s.selectedModule,
    texture: s.texture,
    particle: s.particle,
    build: s.build,
    sketch: s.sketch,
    theme: s.theme,
    lowCpu: s.lowCpu,
  };
}

/** Persist the session fields (not sounds, those save themselves) shortly after any change. */
export function startAutosave() {
  let timer: number | undefined;
  return useApp.subscribe((s) => {
    if (!s.ready) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const data: SessionData = {
        stage: s.stage,
        pieceTitle: s.pieceTitle,
        warmth: s.warmth,
        accent: s.accent,
        vocabulary: s.vocabulary,
        diary: s.diary,
        selectedId: s.selectedId,
        chain: s.chain,
        selectedModule: s.selectedModule,
        texture: s.texture,
        particle: s.particle,
        build: s.build,
        sketch: s.sketch,
        theme: s.theme,
        lowCpu: s.lowCpu,
      };
      void db.saveSession(data);
    }, 300);
  });
}
