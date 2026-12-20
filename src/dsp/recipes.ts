import { defaultParticle } from './particle';
import type { ParticleProject, PSpec } from './particle';
import { defaultStream, defaultTexture } from './texture';
import type { Stream, TextureProject } from './texture';

const sp = (a: number, b = a, rnd = 0, env: string | null = null): PSpec => ({ a, b, rnd, env });

export interface ParticleRecipe {
  id: string;
  label: string;
  about: string;
  make: (current: ParticleProject) => ParticleProject;
}

/** keeps the user's name, seed length and chosen recordings, replaces the sound design */
const fresh = (cur: ParticleProject, patch: Partial<ParticleProject>, params: Record<string, PSpec>): ParticleProject => {
  const d = defaultParticle();
  return {
    ...d,
    name: cur.name,
    seconds: cur.seconds,
    seed: cur.seed,
    sourceId: cur.sourceId,
    sourceId2: cur.sourceId2,
    tableId: cur.tableId,
    ...patch,
    params: { ...d.params, ...params },
  };
};

export const PARTICLE_RECIPES: ParticleRecipe[] = [
  {
    id: 'pulsar-cloud',
    label: 'Pulsar cloud',
    about: 'a pulse train that glides from slow rhythm into a pitch, with some pulses randomly dropped',
    make: (c) => fresh(c, { mode: 'pulsar', wave: 'formant', maskChance: 12, shape: 'hann' }, { rate: sp(3, 90, 0, JSON.stringify([[0, 0], [0.5, 0.25], [1, 1]])), formant: sp(600, 1800, 0.1), duty: sp(55, 35), timbre: sp(0, 100), amp: sp(-6) }),
  },
  {
    id: 'noise-wall',
    label: 'Noise wall',
    about: 'thousands of tiny noise particles a second: a dense, bright wall that slowly darkens',
    make: (c) => fresh(c, { mode: 'cloud', wave: 'noise', shape: 'gauss', scatter: 1 }, { density: sp(900, 900), dur: sp(14, 14, 0.4), timbre: sp(0, 70), amp: sp(-10, -10, 0.3), pan: sp(0, 0, 1) }),
  },
  {
    id: 'noise-particles',
    label: 'Noise particles',
    about: 'sparse, short bursts of coloured noise: tiny taps, rain on paper, static crackle',
    make: (c) => fresh(c, { mode: 'cloud', wave: 'noise', shape: 'expodec', scatter: 1 }, { density: sp(25, 120, 0.2), dur: sp(8, 4, 0.5), timbre: sp(20, 20, 0.4), amp: sp(-6, -6, 0.5), pan: sp(0, 0, 1) }),
  },
  {
    id: 'glass-rain',
    label: 'Glass rain',
    about: 'short, high, ringing FM particles falling at random',
    make: (c) => fresh(c, { mode: 'cloud', wave: 'bell', shape: 'expodec', scatter: 0.9 }, { density: sp(18, 60, 0.3), dur: sp(200, 120, 0.4), freq: sp(3200, 5200, 0.5), timbre: sp(25, 50, 0.4), amp: sp(-8, -8, 0.4), pan: sp(0, 0, 1) }),
  },
  {
    id: 'vowel-swarm',
    label: 'Vowel swarm',
    about: 'a swarm of vowel particles that drifts from "a" to "u"',
    make: (c) => fresh(c, { mode: 'cloud', wave: 'formant', shape: 'hann', scatter: 0.6 }, { density: sp(40, 80, 0.1), dur: sp(90, 130, 0.2), freq: sp(700, 900, 0.3), timbre: sp(0, 100), amp: sp(-8), pan: sp(0, 0, 0.9) }),
  },
  {
    id: 'trainlet-swarm',
    label: 'Trainlet swarm',
    about: 'buzzing pulse-train particles at rising pitches',
    make: (c) => fresh(c, { mode: 'trainlet', shape: 'hann', scatter: 0.7 }, { density: sp(30, 120, 0.2), dur: sp(60, 25, 0.3), freq: sp(110, 700, 0.3), harmonics: sp(24, 8), tilt: sp(85, 40), amp: sp(-8), pan: sp(0, 0, 0.7) }),
  },
  {
    id: 'granular-haze',
    label: 'Granular haze',
    about: 'long, soft grains scattered over a recording, smearing it into a haze (choose a recording)',
    make: (c) => fresh(c, { mode: 'granulator', shape: 'hann', scatter: 0.8 }, { density: sp(60, 60), dur: sp(220, 220, 0.3), position: sp(0, 100, 0.08), pitch: sp(0, 0, 0.12), amp: sp(-8), pan: sp(0, 0, 0.8) }),
  },
  {
    id: 'granular-shatter',
    label: 'Granular shatter',
    about: 'very short, reversed and transposed grains: the recording broken into glitter (choose a recording)',
    make: (c) => fresh(c, { mode: 'granulator', shape: 'expodec', scatter: 1 }, { density: sp(80, 300, 0.2), dur: sp(40, 12, 0.5), position: sp(0, 100, 0.5), pitch: sp(0, 7, 0.6), reverse: sp(40), amp: sp(-6, -6, 0.3), pan: sp(0, 0, 1) }),
  },
];

export interface TextureRecipe {
  id: string;
  label: string;
  about: string;
  make: (current: TextureProject) => TextureProject;
}

const tex = (cur: TextureProject, patch: Partial<TextureProject>, streams: Stream[]): TextureProject => {
  const d = defaultTexture();
  return { ...d, name: cur.name, seconds: cur.seconds, seed: cur.seed, sourceId: cur.sourceId, ...patch, streams, selected: streams[0].id };
};
const st = (kind: 'texton' | 'filament', name: string, patch: Partial<Stream>): Stream => ({ ...defaultStream(kind, name), ...patch });

export const TEXTURE_RECIPES: TextureRecipe[] = [
  {
    id: 'glass-rain',
    label: 'Glass rain',
    about: 'high ticks and a bed of bell partials: the default, fluid',
    make: (c) => tex(c, { state: 'fluid', entropy: 0.56 }, [st('texton', 'glass ticks', {}), st('filament', 'bell partials', { heightHz: 700 })]),
  },
  {
    id: 'dust-storm',
    label: 'Dust storm',
    about: 'thick, coagulated clouds of low grit with a few sparse high sparks',
    make: (c) =>
      tex(c, { state: 'coagulated', entropy: 0.8, growth: 'dilating' }, [
        st('texton', 'low grit', { density: 700, durMs: 9, heightHz: 180, width: 0.7, spectrum: 'dispersed', prop: 'scattered', definition: 0.05, level: 0.6 }),
        st('texton', 'sparks', { density: 40, durMs: 5, heightHz: 7000, prop: 'intermittent', definition: 0, space: 'peripheral' }),
      ]),
  },
  {
    id: 'orbit',
    label: 'Orbit',
    about: 'ordered, cyclic patterns: a slow rotating machine of pulses and drones',
    make: (c) =>
      tex(c, { state: 'orbital', entropy: 0.2, motion: 'flow' }, [
        st('texton', 'pulses', { prop: 'patterned', density: 24, periodicity: 0.6, entropy: 0.1, durMs: 60, heightHz: 500, definition: 0.5, space: 'parallel' }),
        st('filament', 'drones', { prop: 'oscillating', density: 150, periodicity: 0.1, heightHz: 220, width: 0.3 }),
      ]),
  },
  {
    id: 'vapour',
    label: 'Vapour',
    about: 'soft, sparse, transparent: slow glides and a veil of high lines',
    make: (c) =>
      tex(c, { state: 'vaporous', entropy: 0.6, motion: 'flow' }, [
        st('texton', 'mist', { prop: 'gradual', density: 60, durMs: 220, definition: 0.9, glideCents: 120, heightHz: 2500, width: 0.8 }),
        st('filament', 'veil', { prop: 'fluctuating', density: 250, heightHz: 3500, width: 0.6, level: 0.5 }),
      ]),
  },
  {
    id: 'swarm',
    label: 'Swarm',
    about: 'a single narrow swarm of grains that moves around the space and gathers',
    make: (c) =>
      tex(c, { state: 'entitative', entropy: 0.5, growth: 'dilating', forming: 'coalesce', formAmount: 0.7 }, [
        st('texton', 'swarm', { prop: 'switching', density: 260, durMs: 22, heightHz: 1500, width: 0.2, space: 'free', definition: 0.3 }),
      ]),
  },
];
