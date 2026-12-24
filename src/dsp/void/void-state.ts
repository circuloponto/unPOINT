/**
 * VOID state: what the page keeps and saves (every value 0..1 or -1..1), how each value maps to the engine's physical units,
 * what the four macros do, and the eight studies. The engine itself is void-engine.js.
 */

export const NAMES = ['Oscillator', 'Saturator', 'Memory', 'Resonator', 'Noise', 'Modulator', 'Crossfeed', 'Instability'];
export const SHORT = ['OSC', 'SAT', 'MEM', 'RES', 'NOI', 'MOD', 'XFD', 'INS'];
export const ABOUT = [
  'a band-pass filter whose integrators saturate. Past about 90 % resonance it sings on its own; drive makes it saturate sooner and richer.',
  'gain into a soft top and a hard bottom (even harmonics and a threshold), compressed as it gets hot, then a resonant tone filter.',
  'a tape-like delay: it loses its top, saturates as it is written and wows. Changing the time slides the pitch of what is in it.',
  'a comb tuned to a pitch. Resonance is how long it rings; drive saturates the ringing.',
  'its own hiss plus what arrives, through a band-pass that wanders at the rate you set.',
  'ring or amplitude modulation by a carrier that the incoming signal bends (FM), with a slow drift of its gain.',
  'four all-passes that rotate the phase of what passes through, with their own recirculation. It redistributes rather than colours.',
  'a filter whose pitch, gain and lean wander. Drive makes its pot crackle.',
];

export interface Chan { on: boolean; mute: boolean; solo: boolean; gain: number; freq: number; res: number; drive: number; mod: number; rate: number; pan: number; level: number }
export interface Mac { fb: number; res: number; cpl: number; ins: number }
export type MacKey = keyof Mac;
export interface Master { level: number; hp: number; lp: number; sat: number; comp: boolean; thr: number }
export interface VState { ch: Chan[]; m: number[]; mac: Mac; ms: Master }
export type CK = 'gain' | 'freq' | 'res' | 'drive' | 'mod' | 'rate' | 'pan' | 'level';

const hz = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(x >= 10000 ? 1 : 2)} kHz` : x >= 10 ? `${x.toFixed(0)} Hz` : `${x.toFixed(2)} Hz`);
const pc = (v: number) => `${Math.round(v * 100)} %`;
export const fHz = (v: number) => 20 * Math.pow(900, v);
const memT = (v: number) => 0.001 * Math.pow(1500, v);
const combHz = (v: number) => 30 * Math.pow(100, v);
const carHz = (v: number) => 0.05 * Math.pow(60000, v);
const lfoHz = (v: number) => 0.02 * Math.pow(1000, v);
export const gainDb = (v: number) => -24 + 60 * v;
const lin = (db: number) => Math.pow(10, db / 20);
const sec = (s: number) => (s >= 1 ? `${s.toFixed(2)} s` : `${(s * 1000).toFixed(s < 0.01 ? 1 : 0)} ms`);
const db = (a: number) => (a <= 0.0001 ? '−∞ dB' : `${(20 * Math.log10(a)).toFixed(1)} dB`);

/** what each knob is called on each channel and how its position reads; null = the knob does nothing there */
type Kn = { label: string; show: (v: number) => string } | null;
const K = (label: string, show: (v: number) => string): Kn => ({ label, show });
export const KNOBS: Record<'freq' | 'res' | 'drive' | 'mod' | 'rate', Kn>[] = [
  { freq: K('freq', (v) => hz(fHz(v))), res: K('resonance', pc), drive: K('drive', pc), mod: K('vibrato', (v) => `±${(v).toFixed(2)} oct`), rate: K('vib rate', (v) => hz(lfoHz(v))) },
  { freq: K('tone', (v) => hz(fHz(v))), res: K('peak', pc), drive: K('drive', pc), mod: null, rate: null },
  { freq: K('time', (v) => sec(memT(v))), res: K('repeats', (v) => pc(v * 1.05)), drive: K('tape sat', pc), mod: K('wow', pc), rate: K('wow rate', (v) => hz(lfoHz(v))) },
  { freq: K('pitch', (v) => hz(combHz(v))), res: K('ring', pc), drive: K('drive', pc), mod: K('pitch mod', (v) => `±${(v * 0.5).toFixed(2)} oct`), rate: K('mod rate', (v) => hz(lfoHz(v))) },
  { freq: K('band', (v) => hz(fHz(v))), res: K('narrow', pc), drive: K('drive', pc), mod: K('hiss', pc), rate: K('wander', (v) => hz(lfoHz(v))) },
  { freq: K('carrier', (v) => hz(carHz(v))), res: K('gain drift', pc), drive: K('drive', pc), mod: K('ring', (v) => (v < 0.02 ? 'off' : v > 0.98 ? 'ring' : `AM ${pc(v)}`)), rate: K('FM by input', pc) },
  { freq: K('phase centre', (v) => hz(fHz(v))), res: K('recirculate', pc), drive: K('drive', pc), mod: K('sweep', (v) => `±${(v * 1.5).toFixed(2)} oct`), rate: K('sweep rate', (v) => hz(lfoHz(v))) },
  { freq: K('freq', (v) => hz(fHz(v))), res: K('resonance', pc), drive: K('crackle', pc), mod: K('wander', pc), rate: K('wander rate', (v) => hz(lfoHz(v))) },
];
export const showGain = (v: number) => `${gainDb(v) >= 0 ? '+' : ''}${gainDb(v).toFixed(1)} dB`;
export const showLevel = (v: number) => db(v * v * 1.41);
export const showPan = (v: number) => (Math.abs(v) < 0.03 ? 'centre' : v < 0 ? `L ${Math.round(-v * 100)}` : `R ${Math.round(v * 100)}`);
export const MASTER_SHOW = {
  level: (v: number) => db(v * v * 2),
  hp: (v: number) => hz(20 * Math.pow(50, v)),
  lp: (v: number) => hz(200 * Math.pow(100, v)),
  sat: pc,
  thr: (v: number) => `${(-6 - 30 * v).toFixed(0)} dB`,
};

/** the macros, as they are applied in toEngine (shown on the page) */
export const MACROS: { k: MacKey; label: string; about: string }[] = [
  { k: 'fb', label: 'Feedback', about: 'scales every connection from ×0 to ×2 and every channel gain by −6 to +6 dB (middle = as set)' },
  { k: 'res', label: 'Resonance', about: 'adds −40 % to +40 % to every channel\'s resonance, ring and repeats (middle = as set)' },
  { k: 'cpl', label: 'Coupling', about: 'scales only the connections between different channels from ×0 to ×2; self-feedback is left alone (middle = as set)' },
  { k: 'ins', label: 'Instability', about: 'slow drift of every channel\'s pitch (up to about ±⅛ octave), gain and lean, and adds to the Instability channel\'s wander' },
];

const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);

/** a matrix cell (-1..1) as the engine's connection amount, before the macros: squared, so the fine region near the edge of oscillation is wide */
export const cellCurve = (c: number) => c * Math.abs(c);

/** everything the engine needs, in its units */
export function toEngine(S: VState) {
  const { mac } = S;
  const solo = S.ch.some((c) => c.solo && c.on);
  const fbS = mac.fb * 2, cplS = mac.cpl * 2, resO = (mac.res - 0.5) * 0.8, gO = (mac.fb - 0.5) * 12;
  const f = S.ch.map((c, i) => [fHz, fHz, memT, combHz, fHz, carHz, fHz, fHz][i](c.freq));
  return {
    t: 'set',
    g: S.ch.map((c) => lin(gainDb(c.gain) + gO)),
    f,
    r: S.ch.map((c) => clamp(c.res + resO, 0, 1)),
    d: S.ch.map((c) => c.drive),
    md: S.ch.map((c, i) => (i === 7 ? clamp(c.mod + mac.ins * 0.5, 0, 1) : c.mod)),
    rt: S.ch.map((c, i) => (i === 5 ? c.rate : lfoHz(c.rate))),
    lv: S.ch.map((c) => (c.mute || (solo && !c.solo) ? 0 : c.level * c.level * 1.41)),
    en: S.ch.map((c) => (c.on ? 1 : 0)),
    pan: S.ch.map((c) => c.pan),
    m: S.m.map((c, k) => clamp(cellCurve(c) * fbS * ((k >> 3) === (k & 7) ? 1 : cplS), -2, 2)),
    ins: mac.ins,
    ms: { level: S.ms.level * S.ms.level * 2, hp: 20 * Math.pow(50, S.ms.hp), lp: 200 * Math.pow(100, S.ms.lp), sat: S.ms.sat, comp: S.ms.comp, thr: lin(-6 - 30 * S.ms.thr) },
  };
}

export const cloneV = (s: VState): VState => JSON.parse(JSON.stringify(s)) as VState;

export function validV(o: unknown): o is VState {
  const s = o as VState;
  return !!s && Array.isArray(s.ch) && s.ch.length === 8 && Array.isArray(s.m) && s.m.length === 64 && s.m.every((x) => typeof x === 'number' && Number.isFinite(x))
    && !!s.mac && typeof s.mac.fb === 'number' && !!s.ms && typeof s.ms.level === 'number'
    && s.ch.every((c) => typeof c.gain === 'number' && typeof c.freq === 'number' && typeof c.level === 'number');
}

/** between two states: numbers glide, switches change half way */
export function lerpV(a: VState, b: VState, t: number): VState {
  const L = (x: number, y: number) => x + (y - x) * t, B = <T,>(x: T, y: T) => (t < 0.5 ? x : y);
  return {
    ch: a.ch.map((c, i) => {
      const d = b.ch[i];
      return { on: B(c.on, d.on), mute: B(c.mute, d.mute), solo: B(c.solo, d.solo), gain: L(c.gain, d.gain), freq: L(c.freq, d.freq), res: L(c.res, d.res), drive: L(c.drive, d.drive), mod: L(c.mod, d.mod), rate: L(c.rate, d.rate), pan: L(c.pan, d.pan), level: L(c.level, d.level) };
    }),
    m: a.m.map((x, k) => L(x, b.m[k])),
    mac: { fb: L(a.mac.fb, b.mac.fb), res: L(a.mac.res, b.mac.res), cpl: L(a.mac.cpl, b.mac.cpl), ins: L(a.mac.ins, b.mac.ins) },
    ms: { level: L(a.ms.level, b.ms.level), hp: L(a.ms.hp, b.ms.hp), lp: L(a.ms.lp, b.ms.lp), sat: L(a.ms.sat, b.ms.sat), comp: B(a.ms.comp, b.ms.comp), thr: L(a.ms.thr, b.ms.thr) },
  };
}

// ------------------------------------------------------------------ studies: starting conditions, not finished sounds
const FREQ = [0.55, 0.6, 0.55, 0.4, 0.6, 0.3, 0.5, 0.5];
const RES = [0.6, 0.3, 0.3, 0.8, 0.5, 0.2, 0.4, 0.6];
const DRIVE = [0.2, 0.4, 0.2, 0.1, 0.1, 0.2, 0.1, 0.3];
const MOD = [0, 0, 0.1, 0, 0.05, 0.5, 0.2, 0.3];
const PAN = [-0.5, 0.5, -0.25, 0.25, -0.75, 0.75, 0, 0];

export function base(): VState {
  return {
    ch: NAMES.map((_, i) => ({ on: true, mute: false, solo: false, gain: 0.45, freq: FREQ[i], res: RES[i], drive: DRIVE[i], mod: MOD[i], rate: 0.3, pan: PAN[i], level: 0.6 })),
    m: Array<number>(64).fill(0),
    mac: { fb: 0.5, res: 0.5, cpl: 0.5, ins: 0.15 },
    ms: { level: 0.35, hp: 0, lp: 1, sat: 0, comp: false, thr: 0.4 },
  };
}

const O = 0, SA = 1, ME = 2, RE = 3, NO = 4, MO = 5, XF = 6, IN = 7;
type Edit = (s: VState, c: (from: number, to: number, v: number) => void, ch: (i: number, p: Partial<Chan>) => void) => void;
const study = (name: string, about: string, fn: Edit) => {
  const s = base();
  fn(s, (a, b, v) => { s.m[a * 8 + b] = v; }, (i, p) => { s.ch[i] = { ...s.ch[i], ...p }; });
  return { name, about, S: s };
};

export const STUDIES = [
  study('Barely Alive', 'one channel just over the edge of oscillation, ringing a resonator and a memory, everything quiet', (s, c, ch) => {
    c(O, O, 0.72); c(O, RE, 0.3); c(RE, ME, 0.25); c(ME, O, 0.15);
    ch(O, { gain: 0.5, res: 0.55, level: 0.35 }); ch(RE, { res: 0.85, level: 0.3 }); ch(ME, { freq: 0.6, res: 0.35, level: 0.25 });
    s.ch.forEach((x, i) => { if (![O, RE, ME].includes(i)) x.level = 0.15; });
    s.ms.level = 0.3;
  }),
  study('Single Resonance', 'the Noise channel excites one tuned comb that rings back into itself', (_s, c, ch) => {
    c(NO, RE, 0.6); c(RE, RE, 0.4);
    ch(NO, { mod: 0.3, level: 0.12, freq: 0.5, res: 0.3 }); ch(RE, { res: 0.92, freq: 0.4, level: 0.7 });
  }),
  study('Closed Circuit', 'Oscillator → Resonator → Memory → Saturator → Oscillator: a small loop that keeps itself going', (_s, c, ch) => {
    c(O, RE, 0.7); c(RE, ME, 0.7); c(ME, SA, 0.7); c(SA, O, 0.7);
    ch(SA, { drive: 0.3 }); ch(ME, { freq: 0.55, res: 0.3 });
  }),
  study('Crossed Paths', 'the Oscillator and the Instability channel feed each other with opposite polarity', (_s, c, ch) => {
    c(O, IN, 0.8); c(IN, O, -0.8);
    ch(O, { gain: 0.5 }); ch(IN, { gain: 0.5, mod: 0.3 });
  }),
  study('Metallic Network', 'a ringing comb and a short memory pass the sound back and forth, the Crossfeed twists it', (_s, c, ch) => {
    c(RE, ME, 0.6); c(ME, RE, 0.6); c(RE, XF, 0.5); c(XF, RE, -0.5); c(RE, RE, 0.3);
    ch(RE, { res: 0.95, freq: 0.55 }); ch(ME, { freq: 0.3, res: 0.6 }); ch(XF, { freq: 0.6, res: 0.7 });
  }),
  study('Saturated Equilibrium', 'the Saturator feeds itself and argues with the Oscillator; the headroom holds it', (_s, c, ch) => {
    c(SA, SA, 0.55); c(SA, O, 0.5); c(O, SA, -0.5);
    ch(SA, { drive: 0.6, freq: 0.55, res: 0.5 });
  }),
  study('Unstable Field', 'several channels lightly coupled, with restrained drift', (s, c, ch) => {
    c(O, ME, 0.5); c(ME, XF, 0.45); c(XF, IN, 0.5); c(IN, O, 0.4); c(MO, RE, 0.45); c(RE, MO, -0.4); c(NO, IN, 0.3); c(IN, MO, 0.35);
    ch(IN, { mod: 0.6, rate: 0.4 }); ch(NO, { mod: 0.15 });
    s.mac.ins = 0.5;
  }),
  study('Collapse', 'everything coupled hard, with both polarities. Protected by the limiter: keep your monitors low', (s, c, ch) => {
    const v: [number, number, number][] = [[O, SA, 0.8], [SA, ME, 0.8], [ME, RE, -0.7], [RE, O, 0.8], [MO, O, -0.6], [XF, SA, 0.7], [IN, XF, 0.8], [SA, IN, -0.7], [NO, MO, 0.6], [O, O, 0.5]];
    v.forEach(([a, b, x]) => c(a, b, x));
    s.ch.forEach((x, i) => { ch(i, { gain: 0.65, drive: Math.max(x.drive, 0.7) }); });
    s.mac.fb = 0.7; s.mac.ins = 0.4; s.ms.comp = true; s.ms.level = 0.28;
  }),
];
