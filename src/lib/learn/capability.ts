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
  { id: 'grid', name: 'Grid', does: 'a share of sounds snaps to a Euclidean rhythm', state: 'not yet verified by listening' },
  { id: 'travel', name: 'Travel', does: 'up to four settings move by themselves from one value to another over a set time; can go to and fro, or end in a cut to one voice. Built from the gaps reported here', state: 'not yet verified by listening' },
];

/* what is still missing, as mechanisms: the same wording is used by every tendency that needs it, so the needs can be counted */
const M_LINK = 'two streams whose settings are linked, so one moves towards or away from the other';
const M_LAYER = 'an interruption that hits one layer and leaves another alone';
const M_INNER = 'processing that changes inside one sustained sound (a parameter that travels while the sound lasts)';
const M_NONE = 'no mechanism in Clatter is registered for this';

export interface Proposal { effort: 'small' | 'medium' | 'large'; idea: string; test: string }
/** a technical proposal for each missing mechanism. These are hypotheses to build and listen to, not finished designs. */
export const PROPOSALS: Record<string, Proposal> = {
  [M_LINK]: { effort: 'medium', idea: 'When two scenes sound apart, a link that reads one scene\'s rate, register or grid and pulls the other\'s towards it (or pushes it away) over a set time. It needs the settings of scenes apart to be readable while they play.', test: 'Two scenes apart with different rates: with the link, do they become one pulse within a minute, and is the moment they meet heard?' },
  [M_LAYER]: { effort: 'small', idea: 'Give each voice the bank it came from, and let a noise interruption push down only the voices of one bank. The voices already carry what is needed except the bank.', test: 'A sustained bank P under short bank Q sounds: when only Q is interrupted, does P read as a ground that goes on?' },
  [M_INNER]: { effort: 'large', idea: 'A filter or a gain placed on each voice with a curve of its own over the life of the sound, the way paths already move its place. Effect chains are rendered before the sound plays, so this has to be a live node per voice.', test: 'One 20 s sound with a filter that opens inside it, against the same sound unprocessed: is the change heard as the sound\'s own, not as a new sound?' },
  [M_NONE]: { effort: 'large', idea: 'Nothing can be proposed until the relationship is described. Write what you hear in its notes.', test: 'Describe it, then name the nearest thing Clatter does.' },
};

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
  thinning: { status: 'direct', uses: ['travel', 'form'], missing: [], byHand: ['a Form section with "dissolve" does this over a section'], patch: { trav: { on: true, lanes: [{ on: true, key: 'rate', from: 6, to: 0.3, secs: 60, then: 'hold' }, { on: true, key: 'maxVoices', from: 16, to: 2, secs: 60, then: 'hold' }] } }, experiment: 'Travel takes the rate and the number of voices down over a minute: is the thinning heard as a direction, or only as fewer sounds?' },
  abrupt_reduction: { status: 'direct', uses: ['travel', 'continuity'], missing: [], byHand: ['"cut to one voice now" in the Travel panel places the cut by hand'], patch: { contOn: true, cont: 80, maxVoices: 16, trav: { on: true, lanes: [{ on: true, key: 'rate', from: 1, to: 9, secs: 40, then: 'cut' }] } }, experiment: 'The rate builds for 40 seconds, then everything but one voice stops and the rate falls back. Is the cut heard as an event, and does what is left sound exposed?' },
  interruption: { status: 'approximate', uses: ['interrupt'], missing: [M_LAYER], byHand: [], patch: { noisePct: 25, intrPct: 60, intrCut: 85, intrBack: true }, experiment: 'Noise sounds push everything down and let it return. Listen for whether cutting everything, not one layer, loses the effect.' },
  inner_change: { status: 'approximate', uses: ['duration', 'continuity', 'feedback'], missing: [M_INNER], byHand: [], patch: { slice: true, sliceMin: 20, sliceMax: 20000, durOn: true, durFrag: 0, durGest: 15, durDev: 85, contOn: true, cont: 85, rate: 0.5, eng: { fb: { on: true, send: 50, amount: 70, jump: 40 } } }, experiment: 'Long sounds over a feedback network that entering sounds reorganise: does the texture hold while its inside moves?' },
  independent_layers: { status: 'direct', uses: ['scenes'], missing: [], byHand: ['make two scenes with different banks and presets, select both and choose "apart"'], patch: null, experiment: 'Two scenes apart with clearly different rates and registers: are they heard as two lives, or as one mixture?' },
  convergence: { status: 'approximate', uses: ['grid', 'travel'], missing: [M_LINK], byHand: [], patch: { gridOn: true, gridSnap: 5, trav: { on: true, lanes: [{ on: true, key: 'gridSnap', from: 5, to: 95, secs: 90, then: 'hold' }] } }, experiment: 'Grid snap rises by itself over a minute and a half: scattered sounds fall into one rhythm. This brings one stream to a grid; it does not bring two streams to each other.' },
  divergence: { status: 'approximate', uses: ['grid', 'travel'], missing: [M_LINK], byHand: [], patch: { gridOn: true, gridSnap: 95, trav: { on: true, lanes: [{ on: true, key: 'gridSnap', from: 95, to: 0, secs: 90, then: 'hold' }] } }, experiment: 'Starts locked to the grid; Grid snap falls by itself over a minute and a half, so the rhythm comes apart.' },
  recurrence: { status: 'direct', uses: ['memory'], missing: [], byHand: [], patch: { mode: 'memory', recur: 65, recProb: 40 }, experiment: 'Memory mode with more returns: is a returning sound recognised, and does its changed context change what it means?' },
  brightening: { status: 'direct', uses: ['travel', 'objects'], missing: [], byHand: [], patch: { bandOn: true, bandW: 4, trav: { on: true, lanes: [{ on: true, key: 'bandF', from: 250, to: 7000, secs: 75, then: 'hold' }] } }, experiment: 'The band-pass centre climbs by itself over 75 seconds: does the passage brighten as one movement, or does it sound like a filter sweep?' },
  darkening: { status: 'direct', uses: ['travel', 'objects'], missing: [], byHand: [], patch: { bandOn: true, bandW: 4, trav: { on: true, lanes: [{ on: true, key: 'bandF', from: 7000, to: 250, secs: 75, then: 'hold' }] } }, experiment: 'The band-pass centre sinks by itself over 75 seconds: does the passage darken as one movement, or does it sound like a filter sweep?' },
  emergence: { status: 'direct', uses: ['synth', 'body'], missing: [], byHand: [], patch: { bodyOn: true, bodyPres: 60, bodyDry: 40, eng: { syn: { on: true, pct: 0, layer: 60, kinds: { impulse: false, tone: false, fm: false, partials: false, pulsar: false, cloud: true, resynth: true } } } }, experiment: 'Recordings get a layer rebuilt from another bank sound, and some strike the body: does one sound seem to come out of another?' },
  perspective: { status: 'direct', uses: ['paths', 'depth', 'objects'], missing: [], byHand: [], patch: { objOn: true, cycOn: true, distAmt: 70 }, experiment: 'Objects hand over their place while the depth cycle moves the others: is a change of perspective heard?' },
};

/** unknown tendencies are kept as a gap: nothing is known in Clatter that could carry them */
export function translate(key: string): Translation {
  return T[key] ?? { status: 'gap', uses: [], missing: [M_NONE], byHand: [], patch: null, experiment: 'Describe what you hear in the excerpt in the notes, so a mechanism can be proposed.' };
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
    // travelling settings of several tendencies are kept side by side (the stronger tendency wins a setting both want)
    type Ln = { key: string };
    const mine = ((p.patch.trav as { lanes?: Ln[] } | undefined)?.lanes ?? []);
    const before = ((patch?.trav as { lanes?: Ln[] } | undefined)?.lanes ?? []).filter((l) => !mine.some((m) => m.key === l.key));
    const lanes = [...mine, ...before].slice(0, 4);
    patch = { ...(patch ?? {}), ...p.patch, ...(Object.keys(eng).length ? { eng } : {}), ...(lanes.length ? { trav: { on: true, lanes } } : {}) };
  }
  const uniq = (a: string[]) => [...new Set(a)];
  return { status, uses: uniq(parts.flatMap((p) => p.uses)), missing: uniq(parts.flatMap((p) => p.missing)), byHand: uniq(parts.flatMap((p) => p.byHand)), patch, experiment: parts.map((p) => p.experiment).join(' ') };
}
export const capName = (id: string) => REGISTRY.find((c) => c.id === id)?.name ?? id;
export const unverified = (ids: string[]) => ids.filter((id) => REGISTRY.find((c) => c.id === id)?.state !== 'in use');

/** the tendencies Travel made possible or brought nearer (they were gaps, or needed a hand on a slider, before it existed) */
export const BUILT_FROM_GAPS: { cap: string; serves: string[] }[] = [{ cap: 'travel', serves: ['thinning', 'abrupt_reduction', 'convergence', 'divergence', 'brightening', 'darkening'] }];

export interface GapRank { missing: string; proposal: Proposal; needs: string[]; liked: number; score: number }
/** the missing mechanisms, most worth building first: needed by more kept relationships, by ones whose examples you like
    or find interesting, and cheaper to build. `rels`: each kept relationship's name, tendencies and how many of its examples are liked or interesting. */
export function rankGaps(rels: { name: string; keys: string[]; liked: number }[]): GapRank[] {
  const by = new Map<string, GapRank>();
  const cost = { small: 1, medium: 0.7, large: 0.4 } as const;
  for (const r of rels) {
    for (const m of translateAll(r.keys).missing) {
      const g = by.get(m) ?? { missing: m, proposal: PROPOSALS[m] ?? PROPOSALS[M_NONE], needs: [], liked: 0, score: 0 };
      g.needs.push(r.name);
      g.liked += r.liked;
      by.set(m, g);
    }
  }
  for (const g of by.values()) g.score = (g.needs.length + g.liked * 0.5) * cost[g.proposal.effort];
  return [...by.values()].sort((a, b) => b.score - a.score);
}
