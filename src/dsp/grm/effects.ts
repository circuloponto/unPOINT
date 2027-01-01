/**
 * The GRM family as effects: Couvée grain streams, Hachoir fragment shuffler, Manège movement, Oblique spectral heads, Evolution sampled timbres and Swarm freezer, each run offline over the
 * sound in the chain. They use the very same engines as the instruments (this folder's *-engine.js files), so a setting
 * that sounds right in the instrument sounds the same here. Each render is different, because the engines choose at random.
 */
import type { Audio, Channels, ModuleDef, NumParam, SelParam, Values } from '../types';
import { Engine as Couvee } from './couvee-engine';
import { FACT as CFACT, FACT_NAMES, P as CP, cloneC, mk as cmk, show as cshow } from './couvee-state';
import type { CKey } from './couvee-state';
import { Engine as Evolution } from './evolution-engine';
import { Engine as Hachoir } from './hachoir-engine';
import { Engine as Manege } from './manege-engine';
import { Engine as Oblique } from './oblique-engine';
import { FACT as SFACT, clone as sclone, reg as sreg } from './swarm-state';
import { Engine as Swarm } from './swarm-engine';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({ kind: 'num', id, label, min, max, step, def, fmt });
const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({ kind: 'sel', id, label, def, options: options.map(([value, label]) => ({ value, label })) });
const pct = (v: number) => `${Math.round(v * 100)}%`;
const sec = (v: number) => `${v.toFixed(1)} s`;
const dB = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
const st = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)} st`;
const msf = (v: number) => (v < 10 ? `${v.toFixed(1)} ms` : v < 1000 ? `${v.toFixed(0)} ms` : `${(v / 1000).toFixed(2)} s`);

/** the engines work in blocks, like an audio worklet: the sound goes in a block at a time and the result comes out the same way */
const BLOCK = 128;
function pump(a: Audio, total: number, step: (iL: Float32Array, iR: Float32Array, oL: Float32Array, oR: Float32Array, n: number) => void): Channels {
  const inL = new Float32Array(total), inR = new Float32Array(total);
  const l = a.ch[0], r = a.ch[1] ?? a.ch[0];
  inL.set(l.subarray(0, Math.min(total, l.length)));
  inR.set(r.subarray(0, Math.min(total, r.length)));
  const oL = new Float32Array(total), oR = new Float32Array(total);
  for (let i = 0; i < total; i += BLOCK) {
    const n = Math.min(BLOCK, total - i);
    step(inL.subarray(i, i + n), inR.subarray(i, i + n), oL.subarray(i, i + n), oR.subarray(i, i + n), n);
  }
  return [oL, oR];
}
const MAX_SECS = 600;
const total = (a: Audio, tail: number) => Math.min(MAX_SECS * a.sr, a.ch[0].length + Math.round(tail * a.sr));

// ---------------------------------------------------------------- Couvée
const CSLIDERS: [CKey, string][] = [['birth', 'Birth'], ['length', 'Length'], ['delay', 'Delay'], ['pitch', 'Pitch'], ['sweep', 'Sweep'], ['cut', 'Cutoff'], ['res', 'Resonance'], ['drive', 'Drive'], ['pan', 'Pan'], ['soft', 'Softness'], ['attack', 'Attack'], ['streams', 'Streams'], ['stagger', 'Stagger'], ['feedback', 'Feedback'], ['mix', 'Mix']];
const cdef = (k: CKey) => CP.find((p) => p[0] === k)![2];
const couvee: ModuleDef = {
  id: 'grm-couvee',
  tab: 'grm',
  name: 'Couvée grain streams',
  blurb: 'up to 32 streams give birth to grains, slow pulses to notes',
  about: 'The sound is cut into grains by up to 32 streams, each giving birth to grains at its own rate: slow enough you hear a rhythm, fast enough the births become a note. Every grain has its own filter and drive. The sliders set the values; "Modulators from" borrows the moving parts of one of the instrument\'s memories (sine, ramps, eight drawn steps, random or agitation on each value), and "Modulation depth" scales them all, down to none. Birth is in births per second, Length in milliseconds, Delay is how far back in the sound grains are cut from. The tail is extra time after the sound ends, so the grains can finish. Each render differs, because the grains are chosen at random.',
  params: [
    SEL('memory', 'Modulators from', '0', [['-1', 'none (steady values)'], ...FACT_NAMES.map((n, i): [string, string] => [String(i), `memory ${i + 1}: ${n}`])]),
    P('moddepth', 'Modulation depth', 0, 150, 1, 100, (v) => `${Math.round(v)}%`),
    ...CSLIDERS.map(([k, label]) => P(k, label, 0, 1, 0.001, cdef(k), (v) => cshow(k, v, { lock: false, disc: false }))),
    SEL('filt', 'Grain filter', 'memory', [['memory', 'as the memory'], ['0', 'low-pass'], ['1', 'band-pass'], ['2', 'high-pass']]),
    SEL('lock', 'Birth plays notes', 'memory', [['memory', 'as the memory'], ['on', 'on'], ['off', 'off']]),
    SEL('disc', 'Whole semitones', 'memory', [['memory', 'as the memory'], ['on', 'on'], ['off', 'off']]),
    P('gain', 'Output gain', -36, 12, 0.5, 0, dB),
    P('tail', 'Tail after the sound', 0, 20, 0.5, 3, sec),
  ],
  summary: (v) => [Number(str(v, 'memory')) >= 0 ? `modulators: ${FACT_NAMES[Number(str(v, 'memory'))]}` : 'steady values', `${Math.round(num(v, 'moddepth'))}% modulation`],
  process(a, v) {
    const mem = Number(str(v, 'memory'));
    const s = mem >= 0 ? cloneC(CFACT[mem]) : cmk();
    for (const [k] of CSLIDERS) s.p[k].n = num(v, k);
    const depth = num(v, 'moddepth') / 100;
    for (const [k] of CP) s.p[k].amp = clamp(s.p[k].amp * depth, 0, 1);
    s.run = depth > 0;
    if (str(v, 'filt') !== 'memory') s.filt = Number(str(v, 'filt'));
    if (str(v, 'lock') !== 'memory') s.lock = str(v, 'lock') === 'on';
    if (str(v, 'disc') !== 'memory') s.disc = str(v, 'disc') === 'on';
    s.hold = false;
    s.p.mix.n = num(v, 'mix');
    s.p.gain.n = clamp((num(v, 'gain') + 96) / 120, 0, 1);
    const e = new Couvee(a.sr);
    e.msg({ t: 'state', s });
    e.msg({ t: 'rec', mode: 'live' });
    const ch = pump(a, total(a, num(v, 'tail')), (iL, iR, oL, oR, n) => e.process(iL, iR, oL, oR, n));
    return { ch, sr: a.sr, notes: [`Couvée: ${Math.round(Couvee.map('streams', s.p.streams.n))} streams`] };
  },
};

// ---------------------------------------------------------------- Hachoir
const HSLIDERS: [string, string, number, (v: number) => string][] = [
  ['fragment', 'Fragment', 0.62, (v) => msf(Math.pow(3000, v))], ['delay', 'Delay', 0.25, (v) => msf(v * 3000)], ['envelope', 'Envelope', 0.8, pct],
  ['pi', 'Initial pitch', 0.5, (v) => st(v * 48 - 24)], ['pf', 'Final pitch', 0.5, (v) => st(v * 48 - 24)], ['rp', 'Random pitch', 0, (v) => `±${(v * v * 24).toFixed(1)} st`],
  ['density', 'Density', 1, pct], ['feedback', 'Feedback', 0, pct], ['stereo', 'Mono to stereo', 0.8, pct],
  ['g1', 'Low EQ', 0.5, (v) => dB(v * 36 - 18)], ['g2', 'Mid EQ', 0.5, (v) => dB(v * 36 - 18)], ['g3', 'High EQ', 0.5, (v) => dB(v * 36 - 18)], ['scat', 'EQ scatter', 0, pct], ['mix', 'Mix', 1, pct],
];
const FN = (hz: number) => Math.log(hz / 40) / Math.log(400);
const hachoir: ModuleDef = {
  id: 'grm-hachoir',
  tab: 'grm',
  name: 'Hachoir fragment shuffler',
  blurb: 'chops the sound into fragments replayed at random delays',
  about: 'The last three seconds of the sound are continually chopped into fragments that are replayed at random delays, each with its own pitch glide and its own three-band EQ. Fragment is the length of each piece, Delay how far back they may be taken from, Envelope how much of each is fade. Initial and final pitch bend each fragment; Random pitch scatters them. Density is the chance that a fragment is played at all, Feedback sends the result back in, and EQ scatter moves the three bands to different places for every fragment. Agitation makes fragment length, delay, pitches and density wander. Each render differs, because the fragments are chosen at random.',
  params: [
    ...HSLIDERS.map(([k, label, def, fmt]) => P(k, label, 0, 1, 0.001, def, fmt)),
    P('agit', 'Agitation amount', 0, 1, 0.01, 0, pct),
    P('agitspd', 'Agitation speed', 0, 1, 0.01, 0.4, pct),
    P('out', 'Output level', -36, 6, 0.5, -3, dB),
    P('tail', 'Tail after the sound', 0, 20, 0.5, 3, sec),
  ],
  summary: (v) => [`fragment ${msf(Math.pow(3000, num(v, 'fragment')))}`, num(v, 'agit') > 0 ? `agitation ${pct(num(v, 'agit'))}` : 'steady'],
  process(a, v) {
    const keys = HSLIDERS.map((h) => h[0]).concat(['gain', 'f1', 'f2', 'f3']);
    const p: Record<string, { n: number; on: boolean; g: number }> = {};
    for (const k of keys) p[k] = { n: 0, on: false, g: 0 };
    for (const [k] of HSLIDERS) p[k].n = num(v, k);
    p.gain.n = 1;
    p.f1.n = FN(200);
    p.f2.n = FN(1000);
    p.f3.n = FN(5000);
    const agit = num(v, 'agit');
    for (const k of ['fragment', 'delay', 'pi', 'pf', 'rp', 'density']) p[k].on = agit > 0;
    const groups = [0, 1, 2, 3].map(() => ({ amp: agit, spd: num(v, 'agitspd') }));
    const e = new Hachoir(a.sr);
    e.msg({ t: 'state', s: { p, groups, run: agit > 0, out: num(v, 'out') } });
    e.msg({ t: 'rec', mode: 'live' });
    const ch = pump(a, total(a, num(v, 'tail')), (iL, iR, oL, oR, n) => e.process(iL, iR, oL, oR, n));
    return { ch, sr: a.sr, notes: ['Hachoir'] };
  },
};

// ---------------------------------------------------------------- Manège
const sg = (v: number, d: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
const MSLIDERS: [string, string, number, (v: number) => string][] = [
  ['x', 'X position', 0.5, (v) => sg(v * 2 - 1, 2)], ['y', 'Y position', 0.62, (v) => sg(v * 2 - 1, 2)],
  ['amp', 'Amplitude variation', 0.6, pct], ['dop', 'Doppler variation', 1, pct], ['follow', 'Following time', 0.45, (v) => msf(v * v * v * 10000)],
  ['circ', 'Circle amplitude', 0.6, (v) => (v * v * 1.5).toFixed(2)], ['freq', 'Circle frequency', 0.65, (v) => `${sg(Manege.map('freq', v), 2)} Hz`],
  ['sep', 'Channel separation', 0.15, (v) => (v * 2).toFixed(2)], ['phase', 'Channel phase', 0.5, (v) => `${sg(v * 360 - 180, 0)}°`], ['mix', 'Mix', 1, pct],
];
const manege: ModuleDef = {
  id: 'grm-manege',
  tab: 'grm',
  name: 'Manège movement and Doppler',
  blurb: 'moves the sound around the listener: circling, distance, Doppler',
  about: 'The two channels of the sound are placed on a round field with the listener at the centre, and turn around a point. X and Y place that point; Circle amplitude is the size of the circle and Circle frequency how fast it turns (left of the middle turns the other way). Distance makes the sound softer (Amplitude variation) and changes its pitch as it comes and goes (Doppler variation). Following time is how slowly the sound reaches a new place. Agitation makes the position, the circle and its speed wander by themselves. It is the same engine as the Manège instrument.',
  params: [
    ...MSLIDERS.map(([k, label, def, fmt]) => P(k, label, 0, 1, 0.001, def, fmt)),
    P('agit', 'Agitation amount', 0, 1, 0.01, 0, pct),
    P('agitspd', 'Agitation speed', 0, 1, 0.01, 0.4, pct),
    P('out', 'Output level', -36, 6, 0.5, -3, dB),
    P('tail', 'Tail after the sound', 0, 5, 0.1, 0.5, sec),
  ],
  summary: (v) => [`circle ${(num(v, 'circ') ** 2 * 1.5).toFixed(2)} at ${sg(Manege.map('freq', num(v, 'freq')), 2)} Hz`, num(v, 'agit') > 0 ? `agitation ${pct(num(v, 'agit'))}` : 'steady'],
  process(a, v) {
    const p: Record<string, { n: number; on: boolean; g: number }> = {};
    for (const [k] of MSLIDERS) p[k] = { n: num(v, k), on: false, g: 0 };
    p.gain = { n: 96 / 108, on: false, g: 0 };
    const agit = num(v, 'agit');
    for (const k of ['x', 'y', 'circ', 'freq']) p[k].on = agit > 0;
    const groups = [0, 1, 2, 3].map(() => ({ amp: agit, spd: num(v, 'agitspd') }));
    const e = new Manege(a.sr);
    e.msg({ t: 'state', s: { p, groups, run: agit > 0, out: num(v, 'out') } });
    e.msg({ t: 'rec', mode: 'live' });
    const ch = pump(a, total(a, num(v, 'tail')), (iL, iR, oL, oR, n) => e.process(iL, iR, oL, oR, n));
    return { ch, sr: a.sr, notes: ['Manège'] };
  },
};

// ---------------------------------------------------------------- Oblique
interface OHead { on: boolean; mute: boolean; delay: number; freq: number; len: number; ang: number; amp: number; fb: number; pan: number }
const OFY = Math.log(500 / 30) / Math.log(600);
const OHD: OHead = { on: true, mute: false, delay: 0.1, freq: OFY, len: 0.35, ang: 0.5, amp: 60 / 72, fb: 0, pan: 0.5 };
/** the page's first eight memories: the heads, then the smoothness each was made with */
const OMEM: { name: string; smooth: number; heads: Partial<OHead>[] }[] = [
  { name: 'three tilted heads', smooth: 0.4, heads: [{ delay: 0.12, freq: 0.7, len: 0.3, ang: 0.62, pan: 0.25, fb: 0.3 }, { delay: 0.24, freq: 0.35, len: 0.4, ang: 0.38, pan: 0.75, fb: 0.3 }, { delay: 0.45, freq: 0.55, len: 0.6, ang: 0.8 }] },
  { name: 'one upright echo', smooth: 0.1, heads: [{ delay: 0.1, len: 0.71 }] },
  { name: 'two long crossed glides', smooth: 0.7, heads: [{ delay: 0.35, freq: 0.5, len: 0.85, ang: 0.9 }, { delay: 0.55, freq: 0.5, len: 0.85, ang: 0.1, pan: 0.3 }] },
  { name: 'eight narrow bands, falling', smooth: 0.4, heads: Array.from({ length: 8 }, (_, i) => ({ delay: 0.02 + i * 0.035, freq: 0.95 - i * 0.12, len: 0.09, pan: (i % 2) * 0.8 + 0.1, fb: 0.45 })) },
  { name: 'two short resonant glides', smooth: 0.9, heads: [{ delay: 0.05, freq: 0.6, len: 0.5, ang: 0.7, fb: 0.85 }, { delay: 0.08, freq: 0.4, len: 0.5, ang: 0.3, fb: 0.6, pan: 0.7 }] },
  { name: 'three ringing bands', smooth: 0.4, heads: [{ delay: 0.03, freq: 0.8, len: 0.1, fb: 0.8, pan: 0.1 }, { delay: 0.045, freq: 0.55, len: 0.1, fb: 0.8, pan: 0.9 }, { delay: 0.06, freq: 0.3, len: 0.1, fb: 0.8 }] },
  { name: 'one full sweep, five seconds back', smooth: 1, heads: [{ delay: 0.5, freq: 0.5, len: 1, ang: 0.85, fb: 0.5 }] },
  { name: 'a fan of five', smooth: 0.4, heads: Array.from({ length: 5 }, (_, i) => ({ delay: 0.15 + i * 0.15, freq: 0.5, len: 0.7 - i * 0.12, ang: 0.5 + (i % 2 ? -1 : 1) * i * 0.09, pan: i / 4 })) },
];
const oblique: ModuleDef = {
  id: 'grm-oblique',
  tab: 'grm',
  name: 'Oblique spectral heads',
  blurb: 'tilted reading heads over the spectrum: filtered echoes that smear into glides',
  about: 'Up to eight reading heads lie over the last ten seconds of the sound\'s spectrum. Each head is a delay and a band of frequencies. An upright head is a filtered echo; a tilted one reads high and low frequencies at different times, so sounds smear into glides. "Heads from" takes one of the instrument\'s arrangements, or draws new heads at random on every render. Delay scales how far back the heads read, Tilt how much they lean, Length how wide a band each takes, and Feedback sends what the heads read back in. Agitation makes every head wander on its own path. It is the same engine as the Oblique instrument.',
  params: [
    SEL('memory', 'Heads from', '0', [['-1', 'random heads (new on every render)'], ...OMEM.map((m, i): [string, string] => [String(i), `memory ${i + 1}: ${m.name}`])]),
    P('count', 'Heads (when random)', 1, 8, 1, 4),
    P('delay', 'Delay', 0.05, 2, 0.01, 1, (v) => `× ${v.toFixed(2)}`),
    P('tilt', 'Tilt', 0, 2, 0.01, 1, (v) => `× ${v.toFixed(2)}`),
    P('len', 'Length', 0.2, 2, 0.01, 1, (v) => `× ${v.toFixed(2)}`),
    P('fb', 'Feedback', 0, 1.5, 0.01, 1, (v) => `× ${v.toFixed(2)}`),
    P('smooth', 'Smoothness (as the memory below 0)', -0.01, 1, 0.01, -0.01, (v) => (v < 0 ? 'as the memory' : pct(v))),
    P('width', 'Stereo width', 0, 1, 0.01, 1, pct),
    P('mix', 'Mix', 0, 1, 0.01, 0.7, pct),
    P('agit', 'Agitation amount', 0, 1, 0.01, 0, pct),
    P('agitspd', 'Agitation speed', 0, 1, 0.01, 0.4, pct),
    P('out', 'Output level', -36, 6, 0.5, 0, dB),
    P('tail', 'Tail after the sound', 0, 20, 0.5, 3, sec),
  ],
  summary: (v) => [Number(str(v, 'memory')) >= 0 ? OMEM[Number(str(v, 'memory'))].name : `${Math.round(num(v, 'count'))} random heads`, num(v, 'agit') > 0 ? `agitation ${pct(num(v, 'agit'))}` : 'steady'],
  process(a, v) {
    const mem = Number(str(v, 'memory'));
    const r = Math.random;
    const count = Math.round(num(v, 'count'));
    const from: Partial<OHead>[] = mem >= 0
      ? OMEM[mem].heads
      : Array.from({ length: count }, () => ({ delay: r() * r(), freq: 0.15 + r() * 0.75, len: 0.05 + r() * 0.6, ang: r() < 0.3 ? 0.5 : r(), amp: 60 / 72 - r() * 0.1, fb: r() * r() * 0.8, pan: r() }));
    const heads: OHead[] = Array.from({ length: 8 }, (_, i) => {
      const h: OHead = { ...OHD, ...from[i], on: i < from.length };
      h.delay = clamp(h.delay * num(v, 'delay'), 0.002, 1);
      h.ang = clamp(0.5 + (h.ang - 0.5) * num(v, 'tilt'), 0, 1);
      h.len = clamp(h.len * num(v, 'len'), 0.02, 1);
      h.fb = clamp(h.fb * num(v, 'fb'), 0, 0.9);
      return h;
    });
    const agit = num(v, 'agit');
    const smooth = num(v, 'smooth') < 0 ? (mem >= 0 ? OMEM[mem].smooth : r()) : num(v, 'smooth');
    const p: Record<string, { n: number; on: boolean; g: number }> = {};
    for (const k of ['delay', 'freq', 'len', 'ang', 'amp', 'fb', 'pan']) p[k] = { n: 0, on: agit > 0 && (k === 'delay' || k === 'freq' || k === 'ang'), g: 0 };
    p.smooth = { n: smooth, on: false, g: 0 };
    p.width = { n: num(v, 'width'), on: false, g: 0 };
    p.mix = { n: num(v, 'mix'), on: false, g: 0 };
    p.gain = { n: clamp((num(v, 'out') + 96) / 120, 0, 1), on: false, g: 0 };
    const groups = [0, 1, 2, 3].map(() => ({ amp: agit, spd: num(v, 'agitspd') }));
    const e = new Oblique(a.sr);
    e.msg({ t: 'state', s: { p, heads, sel: 0, groups, run: agit > 0 } });
    e.msg({ t: 'rec', mode: 'live' });
    const ch = pump(a, total(a, num(v, 'tail')), (iL, iR, oL, oR, n) => e.process(iL, iR, oL, oR, n));
    return { ch, sr: a.sr, notes: [`Oblique: ${heads.filter((h) => h.on).length} heads`] };
  },
};

// ---------------------------------------------------------------- Evolution
const evolution: ModuleDef = {
  id: 'grm-evolution',
  tab: 'grm',
  name: 'Evolution sampled timbres',
  blurb: 'the timbre is sampled at intervals and the output glides from one to the next',
  about: 'The timbre of the sound is sampled every Interval, and the output glides from the last sampled timbre to the new one: the colour of the sound stays and its attacks go. Irregular interval makes the samples come unevenly. Transition is how much of the interval the glide takes (0 % jumps from one timbre to the next). Integration is how much of the time before a sample goes into it. Bands is how fine the picture of the timbre is. Scale moves every frequency by the same interval, so it is the pitch control; Shift adds the same number of hertz to all of them, which bends the harmony. Purity keeps only the strongest partials; Grain shakes the level and frequency of each. Agitation makes the interval, scale, purity and grain wander. It is the same engine as the Evolution instrument.',
  params: [
    P('interval', 'Interval', 0.02, 20, 0.01, 0.6, (v) => msf(v * 1000)),
    P('random', 'Irregular interval', 0, 1, 0.01, 0.2, pct),
    P('glide', 'Transition', 0, 1, 0.01, 0.8, pct),
    P('integ', 'Integration', 0, 1, 0.01, 0.5, pct),
    SEL('bands', 'Bands', '512', [['128', '128'], ['256', '256'], ['512', '512'], ['1024', '1024'], ['2048', '2048']]),
    P('scale', 'Scale (pitch)', -24, 24, 0.1, 0, st),
    P('shift', 'Shift', -2000, 2000, 1, 0, (v) => `${sg(v, 0)} Hz`),
    P('purity', 'Purity', 0, 1, 0.01, 0, pct),
    P('grain', 'Grain', 0, 1, 0.01, 0, pct),
    P('mix', 'Mix', 0, 1, 0.01, 1, pct),
    P('agit', 'Agitation amount', 0, 1, 0.01, 0, pct),
    P('agitspd', 'Agitation speed', 0, 1, 0.01, 0.4, pct),
    P('out', 'Output level', -36, 6, 0.5, 0, dB),
    P('tail', 'Tail after the sound', 0, 20, 0.5, 2, sec),
  ],
  summary: (v) => [`every ${msf(num(v, 'interval') * 1000)}`, num(v, 'scale') !== 0 ? `scale ${st(num(v, 'scale'))}` : 'pitch as it is', ...(num(v, 'purity') > 0 ? [`purity ${pct(num(v, 'purity'))}`] : [])],
  process(a, v) {
    const agit = num(v, 'agit');
    const sh = num(v, 'shift') / 2000;
    const n: Record<string, number> = {
      interval: clamp(Math.log(num(v, 'interval') / 0.02) / Math.log(1000), 0, 1), random: num(v, 'random'), glide: num(v, 'glide'), integ: num(v, 'integ'),
      bands: (Math.round(Math.log2(Number(str(v, 'bands')) / 128)) + 0.5) / 5,
      scale: (num(v, 'scale') + 24) / 48, shift: 0.5 + 0.5 * Math.sign(sh) * Math.cbrt(Math.abs(sh)),
      purity: num(v, 'purity'), grain: num(v, 'grain'), mix: num(v, 'mix'),
    };
    const p: Record<string, { n: number; on: boolean; g: number }> = {};
    for (const k of Object.keys(n)) p[k] = { n: n[k], on: agit > 0 && (k === 'interval' || k === 'scale' || k === 'purity' || k === 'grain'), g: 0 };
    const groups = [0, 1, 2, 3].map(() => ({ amp: agit, spd: num(v, 'agitspd') }));
    const e = new Evolution(a.sr);
    e.msg({ t: 'state', s: { p, groups, run: agit > 0, out: num(v, 'out'), hold: false } });
    e.msg({ t: 'rec', mode: 'live' });
    const ch = pump(a, total(a, num(v, 'tail')), (iL, iR, oL, oR, n2) => e.process(iL, iR, oL, oR, n2));
    return { ch, sr: a.sr, notes: [`Evolution: ${str(v, 'bands')} bands`] };
  },
};

// ---------------------------------------------------------------- Swarm
const swarm: ModuleDef = {
  id: 'grm-swarm',
  tab: 'grm',
  name: 'Swarm freezer',
  blurb: 'freezes the sound and plays it with hundreds of loops and grain heads',
  about: 'The whole sound is frozen, and a selection of it is played by two layers at once: up to 256 looping copies spread in pitch, phase and length, and up to 16 grain heads that scatter dense grains from inside the selection. The sliders set the values; "Agitation pattern from" borrows which values wander, and the pitches and places of the grain heads, from one of the instrument\'s memories. Agitation amount and speed scale the wandering (none at 0). Duration is how long the result lasts. Each render differs, because the loops and grains are chosen at random.',
  params: [
    SEL('memory', 'Agitation pattern from', '0', FACT_SWARM_NAMES().map((n, i): [string, string] => [String(i), n])),
    P('start', 'Selection starts at', 0, 100, 0.5, 10, (v) => `${v.toFixed(1)}% of the sound`),
    P('size', 'Selection size', 0.1, 100, 0.1, 15, (v) => `${v.toFixed(1)}% of the sound`),
    P('loops', 'Loops', 2, 256, 1, 24, (v) => String(Math.round(v))),
    P('pitch', 'Loop pitch', -24, 24, 0.5, 0, st),
    P('offset', 'Pitch offset per loop', -2, 2, 0.01, 0, (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} st`),
    P('rp', 'Random loop pitch', 0, 24, 0.1, 0, (v) => `±${v.toFixed(1)} st`),
    P('rd', 'Random loop length', 0, 400, 1, 40, (v) => `±${Math.round(v)} ms`),
    P('layer', 'Loops ↔ grains', 0, 100, 1, 50, (v) => (v < 2 ? 'loops only' : v > 98 ? 'grains only' : `${Math.round(100 - v)} / ${Math.round(v)}`)),
    P('gdur', 'Grain length', 1, 2000, 1, 110, msf),
    P('gdens', 'Grain density', 0.5, 32, 0.1, 2, (v) => `${v.toFixed(1)} ×`),
    P('gscat', 'Scatter around the head', 0, 100, 1, 20, (v) => `${Math.round(v)}%`),
    P('gpitch', 'Grain pitch', -24, 24, 0.5, 0, st),
    P('heads', 'Grain heads', 1, 16, 1, 3, (v) => String(Math.round(v))),
    P('stereo', 'Mono to stereo', 0, 100, 1, 90, (v) => `${Math.round(v)}%`),
    P('agit', 'Agitation amount', 0, 1, 0.01, 0.4, pct),
    P('agitspd', 'Agitation speed', 0, 1, 0.01, 0.4, pct),
    P('secs', 'Duration', 1, 120, 1, 12, (v) => `${Math.round(v)} s`),
    P('out', 'Output level', -36, 6, 0.5, -3, dB),
  ],
  summary: (v) => [`${Math.round(num(v, 'loops'))} loops · ${Math.round(num(v, 'heads'))} heads`, `${Math.round(num(v, 'secs'))} s`],
  process(a, v) {
    const s = sclone(SFACT[Number(str(v, 'memory'))]);
    const set = (k: keyof typeof s.p, n: number) => { s.p[k].n = clamp(n, 0, 1); };
    const begin = num(v, 'start') / 100, size = num(v, 'size') / 100;
    s.p.begin.n = clamp(begin, 0, 1);
    s.p.end.n = clamp(begin + size, 0, 1);
    sreg(s);
    set('loops', Math.log(num(v, 'loops') / 2) / Math.log(128));
    set('pitch', (num(v, 'pitch') + 48) / 72);
    set('offset', (Math.cbrt(num(v, 'offset') / 2) + 1) / 2);
    set('rp', Math.sqrt(num(v, 'rp') / 24));
    set('rd', Math.sqrt(num(v, 'rd') / 400));
    set('layer', num(v, 'layer') / 100);
    set('gdur', Math.log(num(v, 'gdur')) / Math.log(2000));
    set('gdens', Math.log2(num(v, 'gdens') / 0.5) / 6);
    set('gscat', num(v, 'gscat') / 100);
    set('gpitch', (num(v, 'gpitch') + 24) / 48);
    set('stereo', num(v, 'stereo') / 100);
    // the heads: those of the memory, repeated across the selection if more are wanted
    const want = Math.round(num(v, 'heads'));
    const src = s.heads;
    s.heads = Array.from({ length: want }, (_, i) => (i < src.length ? { ...src[i] } : { x: ((i * 0.381966) % 1), y: src[i % src.length].y, g: -2 }));
    const agit = num(v, 'agit');
    s.run = agit > 0;
    s.groups = s.groups.map((g) => ({ ...g, amp: clamp(g.amp * agit, 0, 1), spd: num(v, 'agitspd') }));
    s.out = num(v, 'out');
    const e = new Swarm(a.sr);
    e.msg({ t: 'state', s });
    const l = a.ch[0], r = a.ch[1] ?? a.ch[0];
    e.msg({ t: 'load', l, r, rate: a.sr });
    e.msg({ t: 'play', on: true });
    const n = Math.round(num(v, 'secs') * a.sr);
    const ch = pump({ ch: [new Float32Array(0)], sr: a.sr }, n, () => undefined);
    const outs: Float32Array[][] = [[new Float32Array(BLOCK), new Float32Array(BLOCK)]];
    for (let i = 0; i < n; i += BLOCK) {
      const k = Math.min(BLOCK, n - i);
      e.process([[]], outs);
      ch[0].set(outs[0][0].subarray(0, k), i);
      ch[1].set(outs[0][1].subarray(0, k), i);
    }
    return { ch, sr: a.sr, notes: [`Swarm: ${Math.round(num(v, 'loops'))} loops, ${want} heads`] };
  },
};
function FACT_SWARM_NAMES(): string[] {
  return SFACT.map((_, i) => `memory ${i + 1}${i < 10 ? ['', ' (narrow)', ' (octaves)', ' (wide)', ' (random pitch)', ' (grains)', ' (frozen instant)', ' (both layers)', ' (loops up high)', ' (dense grain cloud)'][i] : ''}`);
}

export const GRM_MODULES: ModuleDef[] = [couvee, hachoir, manege, oblique, evolution, swarm];
