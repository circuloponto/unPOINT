/* Learning: what Clatter can do, and the translation of an observed tendency into things Clatter has, with what is missing.
   The registry is written by hand from the code. "verified" is only what has been in use for a while; everything built in the
   last days is marked "not yet verified by listening" and must not be read as proven. The translator never changes the
   audio engine: it proposes settings for an experiment, or writes down a gap. */

export type CapState = 'in use' | 'not yet verified by listening';
export interface Capability { id: string; name: string; does: string; state: CapState }

export const REGISTRY: Capability[] = [
  { id: 'banks', name: 'Two banks of recordings', does: 'random choice of sound, family filter, share between the banks', state: 'in use' },
  { id: 'slices', name: 'Portions of a sound', does: 'a piece of a chosen length from a random place', state: 'in use' },
  { id: 'paths', name: 'Paths and distance', does: 'a stereo and near/far path per sound, with Doppler', state: 'in use' },
  { id: 'fx', name: 'Effect chains and Transform processors', does: 'a random chain per sound, fixed for the life of the sound', state: 'in use' },
  { id: 'form', name: 'Form (arcs)', does: 'moves density, register, grain, space and processing over sections; started by hand', state: 'in use' },
  { id: 'memory', name: 'Memory mode', does: 'sounds come back as echoes, mutations and relatives', state: 'in use' },
  { id: 'interrupt', name: 'Noise interruption', does: 'a noise sound pushes down or cuts everything else, optionally letting it come back', state: 'in use' },
  { id: 'scenes', name: 'Scenes sounding apart', does: 'several independent streams, each with its own banks and preset; set up by hand', state: 'in use' },
  { id: 'weather', name: 'Weather', does: 'slow shared drift of the settings, can thin the triggering to silence', state: 'in use' },
  { id: 'depth', name: 'Depth cycle', does: 'sounding voices change place front to back', state: 'in use' },
  { id: 'duration', name: 'Duration character', does: 'shares of fragment, gesture and development lengths', state: 'not yet verified by listening' },
  { id: 'continuity', name: 'Continuity', does: 'new sounds replace, overlap or sustain the field; oldest voice gives way', state: 'not yet verified by listening' },
  { id: 'body', name: 'Resonant body', does: 'sounds strike tuned resonators that come and go', state: 'not yet verified by listening' },
  { id: 'synth', name: 'Synthetic and resynthesised sounds', does: 'grain clouds and partial rebuilds of a bank sound, layers over a recording', state: 'not yet verified by listening' },
  { id: 'feedback', name: 'Feedback network', does: 'a network struck by sounds that can sustain itself', state: 'not yet verified by listening' },
  { id: 'react', name: 'Reaction and build-up', does: 'a loud moment is answered; sounds add up to bursts', state: 'not yet verified by listening' },
  { id: 'objects', name: 'Sound objects and handoff', does: 'objects take over place, direction, register and energy; runs and breaks; wait or interrupt', state: 'not yet verified by listening' },
  { id: 'grid', name: 'Grid', does: 'a share of sounds snaps to a Euclidean rhythm; fixed amount', state: 'not yet verified by listening' },
];

export interface Translation {
  status: 'direct' | 'approximate' | 'gap';
  uses: string[];
  /** what Clatter lacks for this, in words; empty when direct */
  missing: string[];
  /** steps that cannot be set from here */
  byHand: string[];
  /** Clatter settings for an experiment (only named settings change), or null when there is nothing to try */
  patch: Record<string, unknown> | null;
  experiment: string;
}

const T: Record<string, Translation> = {
  accumulation: { status: 'direct', uses: ['continuity', 'react', 'form'], missing: [], byHand: ['for a build over minutes, start the Form with a "build" section'], patch: { contOn: true, cont: 85, maxVoices: 16, eng: { accum: { on: true, need: 8, burst: 5, gap: 80 } } }, experiment: 'High continuity and build-up bursts: does the field gain mass without turning into a wall?' },
  thinning: { status: 'approximate', uses: ['weather', 'form'], missing: ['a way to take sounds away one by one over a set time'], byHand: ['a Form section with "dissolve" does this over a section'], patch: { weather: 'restless', contOn: true, cont: 55 }, experiment: 'Weather thins the triggering: is the thinning heard as a direction, or only as fewer sounds?' },
  abrupt_reduction: { status: 'approximate', uses: ['continuity', 'objects'], missing: ['a cut at a chosen moment that removes all but one layer'], byHand: [], patch: { contOn: true, cont: 0, objOn: true, objPol: 'interrupt', objRate: 8 }, experiment: 'Each entrance replaces the field. The reduction happens at every entrance, not once: note whether a single placed cut is what the reference needs.' },
  interruption: { status: 'approximate', uses: ['interrupt'], missing: ['an interruption that hits one layer and leaves another alone'], byHand: [], patch: { noisePct: 25, intrPct: 60, intrCut: 85, intrBack: true }, experiment: 'Noise sounds push everything down and let it return. Listen for whether cutting everything, not one layer, loses the effect.' },
  inner_change: { status: 'approximate', uses: ['duration', 'continuity', 'feedback'], missing: ['processing that changes inside one sustained sound (a parameter that travels while the sound lasts)'], byHand: [], patch: { slice: true, sliceMin: 20, sliceMax: 20000, durOn: true, durFrag: 0, durGest: 15, durDev: 85, contOn: true, cont: 85, rate: 0.5, eng: { fb: { on: true, send: 50, amount: 70, jump: 40 } } }, experiment: 'Long sounds over a feedback network that entering sounds reorganise: does the texture hold while its inside moves?' },
  independent_layers: { status: 'direct', uses: ['scenes'], missing: [], byHand: ['make two scenes with different banks and presets, select both and choose "apart"'], patch: null, experiment: 'Two scenes apart with clearly different rates and registers: are they heard as two lives, or as one mixture?' },
  convergence: { status: 'gap', uses: ['grid'], missing: ['settings of two streams that are linked and move towards each other over time', 'a grid amount that rises by itself'], byHand: ['raise Grid snap by hand while it plays'], patch: { gridOn: true, gridSnap: 20 }, experiment: 'Start with a little grid and raise Snap by hand over a minute. If that gives the effect, the missing piece is a setting that travels by itself.' },
  divergence: { status: 'gap', uses: ['grid'], missing: ['settings of two streams that are linked and move apart over time'], byHand: ['lower Grid snap by hand while it plays'], patch: { gridOn: true, gridSnap: 80 }, experiment: 'Start locked to the grid and lower Snap by hand over a minute.' },
  recurrence: { status: 'direct', uses: ['memory'], missing: [], byHand: [], patch: { mode: 'memory', recur: 65, recProb: 40 }, experiment: 'Memory mode with more returns: is a returning sound recognised, and does its changed context change what it means?' },
  brightening: { status: 'approximate', uses: ['objects', 'form'], missing: ['a filter that travels across a passage'], byHand: ['the band-pass centre can be moved by hand while it plays'], patch: { objOn: true, objRun: 8, bandOn: true }, experiment: 'Long runs where the register keeps rising, with the band-pass moved up by hand.' },
  darkening: { status: 'approximate', uses: ['objects', 'form'], missing: ['a filter that travels across a passage'], byHand: ['the band-pass centre can be moved by hand while it plays'], patch: { objOn: true, objRun: 8, bandOn: true }, experiment: 'Long runs where the register keeps falling, with the band-pass moved down by hand.' },
  emergence: { status: 'direct', uses: ['synth', 'body'], missing: [], byHand: [], patch: { bodyOn: true, bodyPres: 60, bodyDry: 40, eng: { syn: { on: true, pct: 0, layer: 60, kinds: { impulse: false, tone: false, fm: false, partials: false, pulsar: false, cloud: true, resynth: true } } } }, experiment: 'Recordings get a layer rebuilt from another bank sound, and some strike the body: does one sound seem to come out of another?' },
  perspective: { status: 'direct', uses: ['paths', 'depth', 'objects'], missing: [], byHand: [], patch: { objOn: true, cycOn: true, distAmt: 70 }, experiment: 'Objects hand over their place while the depth cycle moves the others: is a change of perspective heard?' },
};

/** unknown tendencies are kept as a gap: nothing is known in Clatter that could carry them */
export function translate(key: string): Translation {
  return T[key] ?? { status: 'gap', uses: [], missing: ['no mechanism in Clatter is registered for this'], byHand: [], patch: null, experiment: 'Describe what you hear in the excerpt in the notes, so a mechanism can be proposed.' };
}

/** several tendencies together: the weakest status wins, the settings are merged in order of confidence (the strongest tendency last, so it has the final word) */
export function translateAll(keys: string[]): Translation {
  const parts = keys.map(translate);
  if (!parts.length) return translate('');
  const rank = { direct: 0, approximate: 1, gap: 2 } as const;
  const status = parts.reduce<Translation['status']>((s, p) => (rank[p.status] > rank[s] ? p.status : s), 'direct');
  let patch: Record<string, unknown> | null = null;
  for (const p of [...parts].reverse()) {
    if (!p.patch) continue;
    const eng = { ...((patch?.eng as object) ?? {}), ...((p.patch.eng as object) ?? {}) };
    patch = { ...(patch ?? {}), ...p.patch, ...(Object.keys(eng).length ? { eng } : {}) };
  }
  const uniq = (a: string[]) => [...new Set(a)];
  return { status, uses: uniq(parts.flatMap((p) => p.uses)), missing: uniq(parts.flatMap((p) => p.missing)), byHand: uniq(parts.flatMap((p) => p.byHand)), patch, experiment: parts.map((p) => p.experiment).join(' ') };
}
export const capName = (id: string) => REGISTRY.find((c) => c.id === id)?.name ?? id;
export const unverified = (ids: string[]) => ids.filter((id) => REGISTRY.find((c) => c.id === id)?.state !== 'in use');
