/** What a Couvée setting is: seventeen values, each with its own modulator, plus a few switches. Shared by the instrument and the effect. */
import { Engine } from './couvee-engine';

export type CKey = 'birth' | 'length' | 'delay' | 'pitch' | 'sweep' | 'cut' | 'res' | 'drive' | 'level' | 'pan' | 'soft' | 'attack' | 'streams' | 'stagger' | 'feedback' | 'mix' | 'gain';
/** one value and its modulator: shape 0 sine, 1 ramp up, 2 ramp down, 3 eight drawn steps, 4 random, 5 agitation */
export interface CMod { n: number; on: boolean; sh: number; amp: number; spd: number; ph: number; cg: boolean; st: number[] }
export interface CState { p: Record<CKey, CMod>; run: boolean; hold: boolean; lock: boolean; disc: boolean; filt: number }

export const SH = ['Sine', 'Ramp up', 'Ramp down', 'Steps', 'Random', 'Agitation'];
export const SI = ['∿', '╱', '╲', '▤', '⁙', '≋'];
export const cyc = (n: number) => Engine.cyc(n);

export const P: [CKey, string, number][] = [
  ['birth', 'Birth', 0.62], ['length', 'Length', 0.6], ['delay', 'Delay', 0.3], ['pitch', 'Pitch', 0.5], ['sweep', 'Sweep', 0.5], ['cut', 'Cutoff', 1], ['res', 'Resonance', 0.2], ['drive', 'Drive', 0],
  ['level', 'Level', 1], ['pan', 'Pan', 0.5], ['soft', 'Softness', 1], ['attack', 'Attack', 0.5], ['streams', 'Streams', 0.4], ['stagger', 'Stagger', 1], ['feedback', 'Feedback', 0], ['mix', 'Mix', 1], ['gain', 'Gain', 0.8],
];
export const NOMOD: CKey[] = ['streams'];

const sg = (x: number, d: number) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d);
const pc = (x: number) => `${Math.round(x * 100)} %`;
const ms = (v: number) => (v < 10 ? `${v.toFixed(1)} ms` : v < 1000 ? `${v.toFixed(0)} ms` : `${(v / 1000).toFixed(2)} s`);
const NN = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const nname = (f: number) => { const m = Math.round(69 + 12 * Math.log2(f / 440)); return NN[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1); };

/** a value as it is read: in its own unit */
export function show(k: CKey, n: number, s: { lock: boolean; disc: boolean }): string {
  let v = Engine.map(k, n);
  if (k === 'birth') {
    if (s.lock) v = Engine.note(v);
    return v >= 20 && s.lock ? `${nname(v)}, ${v.toFixed(0)} Hz` : `${v < 1 ? v.toFixed(2) : v < 20 ? v.toFixed(1) : v.toFixed(0)} /s`;
  }
  if (k === 'length' || k === 'delay') return ms(v);
  if (k === 'pitch' || k === 'sweep') return `${sg(s.disc ? Math.round(v) : v, s.disc ? 0 : 1)} st`;
  if (k === 'cut') return v < 1000 ? `${v.toFixed(0)} Hz` : `${(v / 1000).toFixed(1)} kHz`;
  if (k === 'level' || k === 'gain') return n <= 0 ? 'off' : `${sg(v, 1)} dB`;
  if (k === 'pan') return Math.abs(v) < 0.005 ? 'center' : `${v < 0 ? 'L ' : 'R '}${Math.round(Math.abs(v) * 100)}`;
  if (k === 'streams') return String(v);
  return pc(n);
}

const cn = (g: number) => (g - 2) / 30;
const ST = [0, 0.25, 0.5, 0.75, 1, 0.5, 0, -0.5];
const semis = (a: number[]) => a.map((x) => x / 12);
type Spec = [number, number?, number?, number?, boolean?, number[]?];
export const mk = (o: Partial<Record<CKey, number>> = {}, m: Partial<Record<CKey, Spec>> = {}, e: Partial<CState> = {}): CState => ({
  p: Object.fromEntries(P.map(([k, , d]) => {
    const q = m[k];
    return [k, { n: o[k] ?? d, on: !!q, sh: q?.[0] ?? 0, amp: q?.[1] ?? 0.3, spd: q?.[2] ?? 0.35, ph: q?.[3] ?? 1, cg: q?.[4] ?? false, st: [...(q?.[5] ?? ST)] }];
  })) as Record<CKey, CMod>,
  run: true, hold: false, lock: false, disc: false, filt: 0,
  ...e,
});

export const FACT: CState[] = [
  mk({ birth: 0.5, length: 0.68, streams: 0.6 }, { pan: [0, 0.9, 0.2, 1], delay: [5, 0.4, 0.3], pitch: [3, 0.5, cn(8), 0.25, true, semis([0, 7, 12, 0, -5, 7, 3, -12])] }, { disc: true }),
  mk({ birth: 0.84, length: 0.42, streams: 0, delay: 0.15, soft: 0.9 }, { birth: [3, 0.163, 0.42, 0, false, semis([0, 0, 7, 12, 3, 7, -5, 0])], cut: [0, 0.5, 0.25] }, { lock: true }),
  mk({ birth: 0.46, length: 0.5, streams: 0.2, attack: 0.02, cut: 0.75, res: 0.6 }, { level: [3, 1, cn(8), 0, true, [0, -1.2, -0.6, -1.5, -0.2, -1.2, -0.5, -0.9].map((x) => Math.max(-1, x))], cut: [3, 0.7, cn(8), 0.5, true, [1, -0.5, 0.2, -0.8, 0.6, -0.2, 0.9, -1]], pan: [4, 0.8] }),
  mk({ birth: 0.55, length: 0.85, streams: 0.75, cut: 0.55, res: 0.75 }, { cut: [0, 0.8, 0.22, 1], pan: [2, 1, 0.3, 1], delay: [4, 0.5] }, { filt: 1 }),
  mk({ birth: 0.7, length: 0.55, streams: 0.5, stagger: 0.6 }, { pitch: [2, 1, 0.4, 1], pan: [4, 1] }),
  mk({ birth: 0.6, length: 0.62, streams: 0.45, feedback: 0.7, delay: 0.5 }, { pitch: [3, 0.5, cn(4), 0, true, semis([0, 0, 12, 12, 0, 0, 7, 7])], pan: [0, 0.8, 0.3, 1] }, { disc: true }),
  mk({ birth: 0.72, length: 0.35, streams: 0.4, drive: 0.7, cut: 0.7 }, { birth: [5, 0.4, 0.55], drive: [4, 0.6], length: [4, 0.5], delay: [4, 0.7], pan: [4, 1] }),
  mk({ birth: 0.4, length: 0.92, streams: 0.8, delay: 0.45 }, { pitch: [3, 0.5, cn(8), 1, false, semis([-12, 0, 0, 7, 7, 12, 3, 10])], pan: [0, 0.9, 0.12, 1], level: [5, 0.4, 0.35] }, { disc: true }),
  ...Array.from({ length: 6 }, () => mk()),
];
export const FACT_NAMES = ['Slow chord', 'Notes from births', 'Eight-step filter', 'Sweeping band-pass', 'Fanned pitch', 'Octave feedback', 'Rough random', 'Wide cloud'];

export const cloneC = <T,>(o: T): T => JSON.parse(JSON.stringify(o));
export const validC = (o: CState | null | undefined): o is CState =>
  !!o && !!o.p && P.every(([k]) => { const q = o.p[k]; return q && [q.n, q.amp, q.spd, q.ph].every(isFinite) && !!SH[q.sh] && q.st?.length === 8 && q.st.every(isFinite); }) && [0, 1, 2].includes(o.filt);
