/**
 * Clatter: after the BEAST Clatter multi-sample gesture generator (BEASTtools v1.0, GPL-3.0-or-later, modified
 * version: see NOTICE.md). Two banks, each filled by uploading a folder of sound files. Sounds are triggered at
 * random (automatically, or by moving over the field), and every trigger gets its own random transposition, its own
 * panoramic trajectory across the stereo field, and its own random amount of reverb.
 */
import { copyChain, fxChannel, fxIn, uid as fxUid } from '../../audio/fxChannel';
import type { ModuleInstance } from '../../dsp/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeBlob, getBuffer } from '../../audio/buffers';
import { deck } from '../../audio/deck';
import { engine } from '../../audio/engine';
import { store } from '../../lib/db';
import { TapRecorder } from '../../audio/tapRecorder';
import { Button, Panel as BasePanel, Slider, foldAll } from '../../components/ui';
import { MODULES } from '../../dsp/modules';
import { steadySoundMagic } from '../../dsp/soundmagic/effects';
import { renderChain } from '../../dsp/render';
import type { Audio, ModuleDef, PaletteTab, Values } from '../../dsp/types';
import { TABS } from './Palette';
import { save } from '../../lib/exportSounds';
import { addRendered } from '../../lib/ingest';
import type { Sound } from '../../lib/types';
import { CATEGORIES, PUNCT, exportable, isVocal } from '../../lib/vocal';
import { analyse, roleFrom } from '../../lib/roles';
import { HOP, fft, mono, rmsEnv } from '../../lib/voice';
import { FormPanel } from '../../components/FormPanel';
import { NEUTRAL, cleanSpec, defaultSpec, densityFactor, shape } from '../../lib/form';
import { NODES, newMeta, push, step } from '../../lib/metastable';
import type { MetaState } from '../../lib/metastable';
import { MetaMeters } from './MetaMeters';
import { WeatherLine } from './WeatherLine';
import { makeNoise } from '../../dsp/noise';
import type { Noise } from '../../dsp/noise';
import { CURRENT_SPEED, WEATHER, addWeather, currentPath, hush, weatherAt } from '../../lib/weather';
import type { WeatherKind } from '../../lib/weather';
import { SlowReader } from './slowReader';
import { CROSS_DEFAULT, SPEED_DEFAULT, WAIT_NEVER, mergePoints, sliderOf, speedOf } from '../../lib/reader';
import { ReadingLine } from './ReadingLine';
import { ReadingWave } from './ReadingWave';
import type { HandPts } from '../../lib/reader';
import type { Crossing } from './slowReader';
import { pointsOf } from '../../lib/soundmap/analyse';
import { Ear } from '../../lib/ear';
import type { Axes, FormSpec } from '../../lib/form';
import { MouthScore } from './MouthScore';
import type { Score } from './MouthScore';
import type { Feat } from '../../lib/roles';
import { makeZip } from '../../lib/zip';
import { encodeWav } from '../../lib/wav';
import { useApp } from '../../state/store';
import { captureId, isSilent, useCaptures } from '../../state/captures';
import { PathsPanel } from './ClatterPaths';
import { binPos, drawBin, makeHrtf } from '../../lib/binaural';
import type { Bin } from '../../lib/binaural';
import { useClatterInbox } from '../../state/clatterInbox';
import { analyseMono, ensureAnalysed } from '../../lib/soundmap/analyse';
import { restoreCaptures } from '../../lib/soundmap/persist';

const AUTOSAVE = '(autosave)';
import { ScreenFrame } from '../ScreenFrame';
import { useCorpus } from '../../state/corpus';
import { useLearn } from '../../state/learn';
import { ENDINGS, analysePhases, buildObject, pathFrom, placeText, withEdit } from './soundObjects';
import type { Ending, Motion } from './soundObjects';
import { ENG0, Rack, SYN_KINDS, cleanEng, renderSynth } from './clatterEngines';
import type { EngSpec } from './clatterEngines';
import { EnginePanels } from './EnginePanels';
import { TRAVEL0, TRAVEL_ENDS, TRAVEL_KEYS, TRAVEL_MAX, cleanTravel, laneAt, newLane, ofPos, posOf, showVal, travelKey } from './clatterTravel';
import type { Lane, TravelEnd, TravelSpec } from './clatterTravel';
import { INNER0, INNER_KINDS, cleanInner, makeInner } from './clatterInner';
import type { InnerKind } from './clatterInner';
import { drawTaste, farthest, groupsOf, learnTaste, logNo, noCount, oppositeOf, tasteState } from './clatterTaste';
import { DIF0, DIF_DIMS, cleanDif, difKeys, difPart } from './clatterDif';
import type { DifSpec } from './clatterDif';
import { DUR_REGIONS, continuityName, continuityText, drawSpanMs, fadeOfRelease, meanSpanMs } from './clatterTime';

/** every random choice in Clatter goes through R. Live it is Math.random; a capture swaps in a seeded generator for the
 * synchronous stretch in which it draws a plan or builds a graph, so the same seed gives the same sound */
let R: () => number = Math.random;
export const seeded = (seed: number) => { let s = seed | 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
export function withSeed<T>(seed: number, fn: () => T): T {
  const prev = R;
  R = seeded(seed);
  try { return fn(); } finally { R = prev; }
}

type Traj = 'LR' | 'RL' | 'swing' | 'circle' | 'walk' | 'fixed' | 'approach' | 'recede' | 'diagIn1' | 'diagIn2' | 'diagOut1' | 'diagOut2' | 'passClose' | 'spiralIn' | 'spiralOut' | 'zigIn' | 'weave' | 'orbitDepth' | 'journey' | 'current';
const furLoaded = new WeakSet<AudioContext>();
const BURNERS: [string, string][] = [['screech', 'the highs drive a narrow resonance whose pitch rises with the level'], ['rumble', 'the lows are folded and kept under about 150 Hz'], ['crackle', 'only the sharpest edges pass, as single clicks'], ['shred', 'the sound is held in coarse steps and ring-modulated'], ['fold', 'a wavefolder: quiet sounds stay nearly clean, loud ones break up']];
const TRAJ: [Traj, string][] = [
  ['LR', 'left → right'], ['RL', 'right → left'], ['swing', 'swing back and forth'], ['circle', 'circling (2 turns)'], ['walk', 'random walk'], ['fixed', 'fixed random position'],
  ['approach', 'far → near, straight on'], ['recede', 'near → far, straight away'],
  ['diagIn1', 'diagonal: far left → near right'], ['diagIn2', 'diagonal: far right → near left'], ['diagOut1', 'diagonal: near left → far right'], ['diagOut2', 'diagonal: near right → far left'],
  ['passClose', 'passes close: far, near, far'], ['spiralIn', 'spiral inwards, far → near'], ['spiralOut', 'spiral outwards, near → far'],
  ['zigIn', 'zigzag approach'], ['weave', 'zigzag retreat'], ['orbitDepth', 'orbit, front to back'],
  ['journey', 'journey: dry attack near, then away to the far field with tremolo and Doppler'],
  ['current', 'carried by a shared current: sounds at the same moment drift together'],
];
/** `sourceId` is the library sound id when the sound came from the library, otherwise a stable id made from the file */
/** set for vocal gestures: the IPA symbol, category and roles travel with every event, and `ok` says whether the rights allow handing the sound to someone else */
interface VocalInfo { ipa: string; cat: string; roles: string; ok: boolean }
/** a sound of a bank as a preset or a session remembers it: a library sound by its id, any other by the copy kept in the browser's storage */
interface BankRef { id: string; name: string; lib: boolean; gain?: number; cut?: [number, number] }
export interface Item { name: string; buf: AudioBuffer; peak: number; rms: number; sourceId: string; familyId?: string; vocal?: VocalInfo; /** the sound's own level in its bank, in dB (0 = as it is) */ gain?: number; /** silence trimmed off: the part kept, in seconds of the whole sound, and the whole sound (to undo) */ cut?: [number, number]; whole?: AudioBuffer }
/** the name its analyses are kept under: a trimmed sound is not the whole one */
const keyOf = (it: Item) => (it.cut ? `${it.sourceId}@${it.cut[0].toFixed(4)}-${it.cut[1].toFixed(4)}` : it.sourceId);
const itemGain = (it: Item) => ((it.gain ?? 0) <= -40 ? 0 : Math.pow(10, (it.gain ?? 0) / 20));
const vocOf = (x: Sound): VocalInfo | undefined => (x.vocal ? { ipa: x.vocal.ipaSymbol ?? '', cat: x.vocal.category, roles: (x.punct ?? []).join(' '), ok: exportable(x) } : undefined);
type Norm = 'off' | 'peak' | 'loud';
/** a scene: a group of banks (and, if you like, a preset to recall on entering it) */
interface Scene { name: string; banks: { P: Item[]; Q: Item[] }; preset: string }
interface SessionRec { v: number; at: number; idx: number; s: Record<string, unknown>; scenes: { name: string; preset: string; banks: Record<'P' | 'Q', { id: string; name: string; lib: boolean; gain?: number; cut?: [number, number] }[]> }[] }

/** Tame processed sounds: compresses a rendered sound towards its own average level (a peak follower with 5 ms
 *  lookahead), then brings the average back, so its loud moments no longer jump out of the mix. amt 0..1 */
export function squashBuffer(ch: Float32Array[], sr: number, amt: number) {
  const n = ch[0]?.length ?? 0;
  if (!n || amt <= 0) return;
  let e = 0;
  for (const d of ch) for (let i = 0; i < n; i++) e += d[i] * d[i];
  const rms = Math.sqrt(e / (n * ch.length));
  if (!(rms > 1e-7)) return;
  // the threshold sits 10 dB (gentle) down to 2 dB (hard) above the sound's average; the ratio rises from 2 to 12
  const thr = rms * Math.pow(10, (10 - 8 * amt) / 20);
  const ratio = 2 + 10 * amt;
  const look = Math.round(0.005 * sr);
  const at = Math.exp(-1 / (0.0012 * sr));
  const rl = Math.exp(-1 / (0.12 * sr));
  // the level at each sample is the loudest of the next 5 ms (held), so the gain is already down when an attack arrives
  const lvl = new Float32Array(n);
  for (const d of ch) for (let i = 0; i < n; i++) { const a = Math.abs(d[i]); if (a > lvl[i]) lvl[i] = a; }
  const hold = new Float32Array(n);
  const q = new Int32Array(n); // indices of a falling run of levels: the front is the loudest in the window
  let qh = 0;
  let qt = 0;
  let nx = 0;
  for (let i = 0; i < n; i++) {
    const end = Math.min(n - 1, i + look);
    while (nx <= end) { while (qt > qh && lvl[q[qt - 1]] <= lvl[nx]) qt--; q[qt++] = nx++; }
    while (q[qh] < i) qh++;
    hold[i] = lvl[q[qh]];
  }
  let env = hold[0]; // a sound that starts loud is caught from its first sample
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lv = hold[i];
    env = lv > env ? at * env + (1 - at) * lv : rl * env + (1 - rl) * lv;
    g[i] = env > thr ? Math.pow(env / thr, 1 / ratio - 1) : 1;
  }
  let e2 = 0;
  let pk = 0;
  for (const d of ch) for (let i = 0; i < n; i++) { d[i] *= g[i]; e2 += d[i] * d[i]; const a = Math.abs(d[i]); if (a > pk) pk = a; }
  const rms2 = Math.sqrt(e2 / (n * ch.length));
  if (!(rms2 > 1e-9)) return;
  const k = Math.min(rms / rms2, 0.99 / Math.max(1e-9, pk));
  for (const d of ch) for (let i = 0; i < n; i++) d[i] *= k;
}

/** the part of a buffer between two times (seconds), as a new buffer */
function cutBuffer(buf: AudioBuffer, a: number, b: number): AudioBuffer {
  const i0 = Math.max(0, Math.min(buf.length - 1, Math.round(a * buf.sampleRate)));
  const i1 = Math.max(i0 + 1, Math.min(buf.length, Math.round(b * buf.sampleRate)));
  const out = new AudioBuffer({ length: i1 - i0, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
  for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(buf.getChannelData(c).subarray(i0, i1), c);
  return out;
}
/** the sound without the silence before and after it (anything quieter than `db` below its peak), or null when there is nothing to take off */
function trimSilence(it: Item, db: number): Item | null {
  const buf = it.buf;
  const sr = buf.sampleRate;
  const thr = it.peak * Math.pow(10, db / 20);
  let first = buf.length;
  let last = -1;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < first; i++) if (Math.abs(d[i]) > thr) { first = i; break; }
    for (let i = d.length - 1; i > last; i--) if (Math.abs(d[i]) > thr) { last = i; break; }
  }
  if (last < first) return null;
  // 5 ms are kept on each side, so the start and the end are not clipped
  const pad = Math.round(0.005 * sr);
  const i0 = Math.max(0, first - pad);
  const i1 = Math.min(buf.length, last + 1 + pad);
  if (i0 + (buf.length - i1) < 0.005 * sr) return null;
  const base = it.cut?.[0] ?? 0;
  const out = cutBuffer(buf, i0 / sr, i1 / sr);
  return { ...it, buf: out, whole: it.whole ?? it.buf, cut: [base + i0 / sr, base + i1 / sr], ...measure(out) };
}
/** the whole sound again */
function untrim(it: Item): Item {
  if (!it.cut || !it.whole) return it;
  const whole = it.whole;
  const rest = { ...it };
  delete rest.cut;
  delete rest.whole;
  return { ...rest, buf: whole, ...measure(whole) };
}
function measure(buf: AudioBuffer) {
  let peak = 0;
  let sum = 0;
  let n = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; sum += d[i] * d[i]; }
    n += d.length;
  }
  return { peak, rms: Math.sqrt(sum / Math.max(1, n)) };
}
/** a family is a `family:<name>` tag on a library sound */
const famOf = (tags: string[]) => tags.find((t) => t.startsWith('family:'))?.slice(7);
/** every panel on this screen can be folded from its title */
function Panel(p: React.ComponentProps<typeof BasePanel>) {
  return <BasePanel fold foldKey="clatter" defaultShut {...p} />;
}
const AUDIO = /\.(wav|aif|aiff|aifc|mp3|flac|ogg|m4a|aac|opus)$/i;

export type Fx = 'lowpass' | 'highpass' | 'bandpass' | 'echo' | 'distort' | 'crush' | 'tremolo' | 'ring';
export const FX: [Fx, string][] = [['lowpass', 'low-pass'], ['highpass', 'high-pass'], ['bandpass', 'band-pass'], ['echo', 'echo'], ['distort', 'distortion'], ['crush', 'bit crush'], ['tremolo', 'tremolo'], ['ring', 'ring mod']];
const rr = (a: number, b: number) => a + R() * (b - a);
const logr = (a: number, b: number) => Math.exp(rr(Math.log(a), Math.log(b)));

export interface FxSpec { kind: Fx; p: number[]; text: string }
export interface FxNode { input: AudioNode; output: AudioNode; nodes: AudioNode[]; osc: OscillatorNode[]; tail: number }

/** draws the random settings of one effect; kept as numbers so the same sound can be rebuilt offline for the stems export */
export function drawFx(kind: Fx): FxSpec {
  if (kind === 'lowpass') { const f = logr(300, 9000); return { kind, p: [f, rr(0.5, 6)], text: `LP ${Math.round(f)} Hz` }; }
  if (kind === 'highpass') { const f = logr(200, 5000); return { kind, p: [f, rr(0.5, 6)], text: `HP ${Math.round(f)} Hz` }; }
  if (kind === 'bandpass') { const f = logr(250, 5000); return { kind, p: [f, rr(1.5, 9)], text: `BP ${Math.round(f)} Hz` }; }
  if (kind === 'echo') { const t = rr(0.02, 0.32); return { kind, p: [t, rr(0.2, 0.65), rr(0.4, 0.9)], text: `echo ${Math.round(t * 1000)} ms` }; }
  if (kind === 'distort') { const d = rr(2, 14); return { kind, p: [d], text: `distortion ×${d.toFixed(0)}` }; }
  if (kind === 'crush') { const bits = Math.round(rr(3, 8)); return { kind, p: [bits], text: `crush ${bits} bits` }; }
  if (kind === 'tremolo') { const hz = rr(3, 28); return { kind, p: [hz, rr(0.4, 1)], text: `tremolo ${hz.toFixed(0)} Hz` }; }
  const hz = logr(40, 900);
  return { kind, p: [hz, R() < 0.5 ? 0 : 1], text: `ring ${Math.round(hz)} Hz` };
}

export function buildFx(ctx: BaseAudioContext, spec: FxSpec, when: number): FxNode {
  const { kind, p } = spec;
  if (kind === 'lowpass' || kind === 'highpass' || kind === 'bandpass') {
    const f = ctx.createBiquadFilter();
    f.type = kind;
    f.frequency.value = p[0];
    f.Q.value = p[1];
    // resonance (Q is in dB for low/high-pass) piles up gain at the cutoff: pull it back
    const comp = ctx.createGain();
    comp.gain.value = kind === 'bandpass' ? 1 : Math.pow(10, -(p[1] * 0.75) / 20);
    f.connect(comp);
    return { input: f, output: comp, nodes: [f, comp], osc: [], tail: 0.05 };
  }
  if (kind === 'echo') {
    const input = ctx.createGain();
    const output = ctx.createGain();
    const d = ctx.createDelay(1);
    const fb = ctx.createGain();
    const wet = ctx.createGain();
    d.delayTime.value = p[0];
    fb.gain.value = p[1];
    wet.gain.value = p[2];
    // the feedback tail adds energy on top of the dry signal: scale by the summed power
    output.gain.value = 1 / Math.sqrt(1 + (p[2] * p[2]) / Math.max(0.05, 1 - p[1] * p[1]));
    input.connect(output);
    input.connect(d);
    d.connect(fb).connect(d);
    d.connect(wet).connect(output);
    return { input, output, nodes: [input, output, d, fb, wet], osc: [], tail: Math.min(2.5, p[0] * (1 + 8 * p[1])) };
  }
  if (kind === 'distort' || kind === 'crush') {
    const w = ctx.createWaveShaper();
    const n = 1024;
    const c = new Float32Array(n);
    if (kind === 'distort') for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(x * p[0]) / Math.tanh(p[0] * 0.6); }
    else { const q = Math.pow(2, p[0]); for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.round(x * q) / q; } }
    w.curve = c;
    const out = ctx.createGain();
    // heavy drive squares the wave up, so it gets louder as the drive rises
    out.gain.value = kind === 'distort' ? 0.6 / (1 + 0.14 * p[0]) : 0.5;
    w.connect(out);
    return { input: w, output: out, nodes: [w, out], osc: [], tail: 0.05 };
  }
  const g = ctx.createGain();
  const o = ctx.createOscillator();
  const depth = ctx.createGain();
  o.frequency.value = p[0];
  if (kind === 'tremolo') {
    g.gain.value = 1 - p[1] / 2;
    depth.gain.value = p[1] / 2;
  } else {
    o.type = p[1] ? 'square' : 'sine';
    g.gain.value = 0;
    depth.gain.value = 1;
  }
  o.connect(depth).connect(g.gain);
  o.start(when);
  return { input: g, output: g, nodes: [g, depth], osc: [o], tail: 0.05 };
}


// ---- noise: the harsh end of Japanese noise (Merzbow, Otomo Yoshihide and the like), in eight ways
type NoiseKind = 'wall' | 'cut' | 'scrape' | 'howl' | 'static' | 'ring' | 'fold' | 'comb' | 'squeal' | 'ride' | 'hum' | 'motor' | 'hiss' | 'clicks' | 'plugin' | 'plugout' | 'wiggle' | 'touch' | 'brake';
const NOISE: [NoiseKind, string][] = [
  ['wall', 'wall: stacked fuzz and feedback'], ['cut', 'cuts and skips: gated stutter, crush'], ['scrape', 'turntable scrape: speed jerks'], ['howl', 'howl: a resonant feedback loop'],
  ['static', 'static: the sound drives white noise'], ['ring', 'ring: harsh ring modulation'], ['fold', 'fold: wave folding with a sweeping bias'], ['comb', 'buzz: a clipped comb loop'],
  ['squeal', 'mixer squeal: no-input feedback, the EQ moved by hand'], ['ride', 'mixer ride: feedback with the gain pushed and pulled'], ['hum', 'mains hum and its harmonics'],
  ['motor', 'motorboat: a low pulsing rumble'], ['hiss', 'mixer hiss: gain-staging noise, sweeping EQ, pops'], ['clicks', 'switch clicks, thumps and pops'],
  ['plugin', 'jack in: contact scratch, a thump, then hum'], ['plugout', 'jack out: thump, pop, sputtering contact'], ['wiggle', 'loose jack: contact comes and goes'], ['touch', 'touching the tip: body hum, wobbling'],
  ['brake', 'bus brake squeal: very high, sliding, shuddering'],
];
interface NoiseSpec {
  kind: NoiseKind;
  p: number[];
  pat: number[];
  /** level of the noise on top of the balanced level (dB), share of the noise against the sound (0..1), and a low and a high cut that tame it (Hz) */
  lvl: number;
  mix: number;
  lo: number;
  hi: number;
}
interface NoiseSet { amt: number; lvl: number; mix: number; lo: number; hi: number; speed: number }

// ---- no-input mixing board and loose-jack sounds: made from nothing (feedback, hum, contact noise), not from the sound
const MIXER: NoiseKind[] = ['squeal', 'ride', 'hum', 'motor', 'hiss', 'clicks', 'brake'];
const JACK: NoiseKind[] = ['plugin', 'plugout', 'wiggle', 'touch'];

/** draws one of the generated kinds; every random event time is drawn here, so the export rebuilds the same sound */
function drawGen(kind: NoiseKind, o: NoiseSet, dur: number): NoiseSpec {
  const r = R;
  const amt = o.amt;
  const sp = Math.max(0.1, o.speed);
  const base = { kind, lvl: o.lvl, mix: o.mix, lo: o.lo, hi: o.hi };
  const mains = r() < 0.5 ? 50 : 60;
  const times = (n: number) => Array.from({ length: Math.max(0, n) }, () => r() * dur).sort((a, b) => a - b);
  const pat: number[] = [];
  let p: number[] = [];
  if (kind === 'squeal') {
    // a mixer feeding itself: the EQ is moved by hand, so the pitch of the squeal steps and glides
    const f0 = r() < 0.5 ? 500 * Math.pow(8, r()) : 2500 * Math.pow(3, r());
    p = [f0, 25 + 60 * r(), 1.5 + 10 * r(), 3 + 7 * amt];
    for (const t of times(Math.min(40, 1 + Math.floor((1 + amt * 6) * Math.max(0.3, dur) * sp)))) pat.push(t, Math.min(14000, Math.max(120, f0 * Math.pow(2, (r() * 2 - 1) * (0.8 + 1.2 * amt)))), 0.005 + 0.075 * r());
  } else if (kind === 'ride') {
    // the same loop with its gain pushed and pulled: swells, drops, choked cuts
    p = [r() < 0.4 ? 300 * Math.pow(8, r()) : 2200 * Math.pow(3, r()), 10 + 50 * r(), 1.5 + 9 * r(), 3 + 7 * amt];
    for (const t of times(Math.min(60, 2 + Math.floor(dur * sp * (2 + 6 * amt))))) pat.push(t, r() < 0.3 ? 0.05 : 0.9 + 0.2 * r(), 0.003 + 0.05 * r());
  } else if (kind === 'brake') {
    // a high squeal that slides (mostly down, as the wheels slow), jumps between modes and wobbles
    const f0 = 1800 + 3700 * Math.pow(r(), 0.8);
    p = [f0, 0.04 + 0.25 * r(), 25 + 160 * r(), 0.3 + 0.6 * r(), 3 + 11 * r(), 8 + 40 * r(), 1.2 + 2.5 * amt];
    const trend = -(300 + 1400 * r()) * (r() < 0.8 ? 1 : -0.4);
    const n = Math.min(24, 3 + Math.floor(r() * 5 + dur * sp * 2));
    let t = 0;
    let lastT = 0;
    for (let i = 0; i < n; i++) {
      t += (dur / n) * (0.5 + r());
      if (t > dur) break;
      const gap = t - lastT;
      const ramp = Math.min(gap * 0.85, r() < 0.55 ? 0.004 + 0.03 * r() : gap * (0.3 + 0.5 * r()));
      pat.push(t, trend * (t / dur) + (r() < 0.15 ? (r() < 0.5 ? -1 : 1) * (500 + 400 * r()) : (r() * 2 - 1) * (60 + 260 * amt)), ramp);
      lastT = t;
    }
  } else if (kind === 'hum') {
    p = [mains, 300 + 3500 * amt * (0.3 + 0.7 * r()), 1.5 + 5 * amt, 0.2 + 4 * r(), 0.02 + 0.12 * r()];
  } else if (kind === 'motor') {
    p = [1.5 + 9 * r(), 35 + 70 * r(), 2 + 6 * amt, 120 + 400 * r(), 0.6 + 1.2 * r()];
  } else if (kind === 'hiss') {
    p = [400 + 6000 * r(), 400 + 9000 * r(), 0.7 + 5 * r(), 0.4 + 0.5 * r(), 1 + 3 * amt];
    for (const t of times(Math.min(200, Math.floor(dur * (2 + 14 * amt) * sp * (0.3 + r()))))) pat.push(t, 0.15 + 0.7 * r(), r());
  } else if (kind === 'clicks') {
    // switches and mute buttons: little bursts of clicks, thumps and pops
    p = [60 + 700 * r(), 0.6 + 0.4 * amt, 1 + 3 * amt];
    for (const t0 of times(Math.min(60, 1 + Math.floor(dur * (1 + 3 * amt) * sp)))) {
      let t = t0;
      const n = 1 + Math.floor(r() * 8);
      for (let k = 0; k < n && t < dur + 0.3; k++) { pat.push(t, 0.3 + 0.7 * r(), r()); t += (0.005 + 0.055 * r()) / sp; }
    }
  } else if (kind === 'plugin' || kind === 'plugout') {
    // gate triples (time, level, unused) for the scratchy contact: before the plug seats (in) or after it starts to leave (out)
    const tcF = 0.3 + 0.4 * r();
    p = [mains, tcF, 0.5 + 0.5 * r(), 0.03 + 0.1 * r(), 1.5 + 4 * amt, 250 + 2500 * r(), amt];
    const tc = tcF * dur;
    if (kind === 'plugin') {
      for (let t = 0; t < tc && pat.length < 1500; t += (0.002 + 0.07 * Math.pow(r(), 2.5)) / sp) pat.push(t, r() < 0.55 ? 0.2 + 0.8 * r() : 0, 0);
    } else {
      for (let t = tc; t < dur && pat.length < 1500; t += (0.002 + 0.08 * Math.pow(r(), 2.5)) / sp) pat.push(t, r() < 0.85 * (1 - (t - tc) / Math.max(0.01, dur - tc)) ? 0.3 + 0.7 * r() : 0, 0);
    }
  } else if (kind === 'wiggle') {
    // a loose plug: contact comes and goes, in irregular bursts
    p = [mains, 0, 0.5 + 0.5 * r(), 0.03 + 0.12 * r(), 1.5 + 5 * amt, 250 + 3000 * r(), amt];
    let on = r() < 0.5;
    for (let t = 0; t < dur + 0.2 && pat.length < 1200; t += ((on ? 0.008 + 0.5 * Math.pow(r(), 2.5) : 0.004 + 0.4 * Math.pow(r(), 2.5)) * (1.3 - amt * 0.6)) / sp) { pat.push(t, on ? 0.3 + 0.7 * r() : 0, 0); on = !on; }
  } else {
    // touch: a finger on the tip, the body picks up the mains
    p = [mains, 500 + 4000 * r(), 3 + 8 * amt, 0.5 + 6 * r(), 0.02 + 0.08 * r(), amt];
    for (const t of times(Math.min(30, Math.floor(dur * 3 * r())))) pat.push(t, 0.3 + 0.6 * r(), 0.35 + 0.3 * r());
  }
  return { ...base, p, pat };
}

/** draws one noise treatment; `amt` 0..1 is how violent it is. All of it is numbers, so the same treatment is rebuilt for the export */
function drawNoise(kind: NoiseKind, o: NoiseSet, dur: number): NoiseSpec {
  const r = R;
  const amt = o.amt;
  if (MIXER.includes(kind) || JACK.includes(kind)) return drawGen(kind, o, dur);
  const pat: number[] = [];
  if (kind === 'cut' || kind === 'scrape') {
    // triples of time, gate (0 or 1) and a jump of speed (-1..1)
    let t = 0;
    const on = kind === 'cut' ? 0.35 + 0.4 * (1 - amt) : 0.85;
    while (t < dur + 0.05 && pat.length < 3 * 600) {
      pat.push(t, r() < on ? 1 : 0, r() * 2 - 1);
      t += ((kind === 'cut' ? 0.008 : 0.02) + r() * 0.11 * (1.2 - amt * 0.6)) / Math.max(0.1, o.speed);
    }
  }
  const base = { kind, pat, lvl: o.lvl, mix: o.mix, lo: o.lo, hi: o.hi };
  if (kind === 'wall') return { ...base, p: [6 + 50 * amt * (0.5 + r()), 3 + 14 * amt * r(), 100 + 1400 * r(), 700 + 5000 * r(), 2 + 9 * r(), 3 + 22 * r(), 0.5 + 0.38 * amt] };
  if (kind === 'cut') return { ...base, p: [3 + Math.round(r() * 3 + (1 - amt) * 2), r() < 0.5 ? 0 : 1, 400 + 5000 * r(), 2 + 12 * amt, 100 + 700 * amt] };
  if (kind === 'scrape') return { ...base, p: [3 + 20 * amt * r(), 80 + 900 * r(), 600 + 2400 * amt] };
  if (kind === 'howl') return { ...base, p: [350 + 4000 * r(), 20 + 60 * r(), 2 + 14 * r(), 3 + 8 * amt, 0.5 + 3 * r()] };
  if (kind === 'static') return { ...base, p: [20 + 60 * r(), 4 + 10 * r(), 2 + 6 * amt] };
  if (kind === 'ring') return { ...base, p: [150 * Math.pow(17, r()), r() < 0.5 ? 0 : 1, r() < 0.5 ? 0.4 + 0.5 * r() : 1.5 + 3 * r(), 2 + 10 * amt] };
  if (kind === 'fold') return { ...base, p: [4 + 30 * amt, (0.3 + 7 * r()) * o.speed, 0.35 + 0.6 * amt] };
  return { ...base, p: [0.4 + 8 * r() * r(), 0.7 + 0.26 * amt, 4 + 14 * amt] };
}

function buildNoise(ctx: BaseAudioContext, sp: NoiseSpec, when: number, dur: number, det: AudioParam): FxNode {
  const nodes: AudioNode[] = [];
  const end = when + dur + 0.4;
  const gain = (v: number) => { const x = ctx.createGain(); x.gain.value = v; nodes.push(x); return x; };
  const shaper = (fn: (x: number) => number) => {
    const w = ctx.createWaveShaper();
    const c = new Float32Array(2048);
    for (let i = 0; i < c.length; i++) c[i] = fn((i / (c.length - 1)) * 2 - 1);
    w.curve = c;
    nodes.push(w);
    return w;
  };
  const biq = (type: BiquadFilterType, f: number, q: number) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = Math.min(ctx.sampleRate * 0.45, f); b.Q.value = q; nodes.push(b); return b; };
  const clip = (x: number) => Math.max(-1, Math.min(1, x * 3));
  const fold = (x: number) => Math.sin(x * Math.PI * 1.5);
  const input = gain(1);
  const { p, pat } = sp;
  // the processed path ends in `proc`; tone cuts, the share of noise and its level come after
  const proc = gain(1);
  const loop = (from: AudioNode, ms: number, fb: number, into: AudioNode) => {
    const d = ctx.createDelay(0.2);
    d.delayTime.value = Math.max(0.0005, ms / 1000);
    const f = gain(fb);
    const h = biq('highpass', 200, 0.7);
    nodes.push(d);
    from.connect(d);
    d.connect(f);
    f.connect(h);
    h.connect(into);
    return f;
  };
  const osc = (type: OscillatorType, f: number) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.start(when); o.stop(end); return o; };
  // sources that make their own sound, for the kinds that start from nothing
  const white = () => {
    const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 2), ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = R() * 2 - 1;
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.loop = true;
    s.start(when);
    s.stop(end);
    return s;
  };
  /** one buffer holding sparks, thumps and pops: triples of time, size and kind (0..0.33 spark, up to 0.67 thump, above that pop) */
  const clicks = (list: number[]) => {
    const sr = ctx.sampleRate;
    const n = Math.ceil((dur + 0.4) * sr);
    const b = ctx.createBuffer(1, n, sr);
    const d = b.getChannelData(0);
    for (let i = 0; i < list.length; i += 3) {
      const s0 = Math.floor(list[i] * sr);
      const a = list[i + 1];
      const ty = list[i + 2];
      const sgn = R() < 0.5 ? 1 : -1;
      if (ty < 0.34) {
        // a spark: a few ragged samples, sometimes a short crackle after it
        const L = Math.max(4, Math.floor(0.0004 * sr * (1 + ty * 20 * R())));
        for (let j = 0; j < L && s0 + j < n; j++) d[s0 + j] += a * sgn * (R() * 2 - 1) * Math.exp((-4 * j) / L) * 1.6;
      } else if (ty < 0.67) {
        // a thump: a live tip shorting a speaker. A step that falls away, and the cone booming at its own resonance, with a second, higher ring
        const L = Math.floor((0.15 + 0.55 * R()) * sr);
        const tau = L / 4;
        const f = 48 + 80 * R();
        for (let j = 0; j < L && s0 + j < n; j++) {
          const e = Math.exp(-j / tau);
          d[s0 + j] += a * sgn * (0.6 * e + 0.9 * Math.sin((2 * Math.PI * f * j) / sr) * Math.exp((-j * 1.3) / tau) + 0.3 * Math.sin((2 * Math.PI * f * 2.13 * j) / sr) * Math.exp((-j * 2.6) / tau) + 0.06 * (R() * 2 - 1));
        }
      } else if (ty >= 0.9) {
        // an arc: a burst of clipped, stuttering noise
        const L = Math.floor((0.012 + 0.22 * R()) * sr);
        let g = 1;
        for (let j = 0; j < L && s0 + j < n; j++) {
          if (j % Math.max(8, Math.floor(sr * 0.002)) === 0) g = R() < 0.3 ? 0 : 0.3 + 0.7 * R();
          d[s0 + j] += Math.max(-1, Math.min(1, a * g * (R() * 2 - 1) * 3)) * (1 - j / L);
        }
      } else {
        // a pop: a burst of coloured noise with a hard edge
        const L = Math.floor((0.004 + 0.06 * R()) * sr);
        const c = 0.08 + 0.9 * R();
        let lp = 0;
        if (s0 < n) d[s0] += a * sgn;
        for (let j = 0; j < L && s0 + j < n; j++) { lp += c * (R() * 2 - 1 - lp); d[s0 + j] += a * sgn * lp * Math.exp((-4.5 * j) / L) * 3.4; }
      }
    }
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.start(when);
    return s;
  };
  /** a signal broken up by a bad contact: it is switched on and off at audio rate in ragged runs. `broken` 0..1 is how often it breaks */
  const chatter = (broken: number, from: AudioNode) => {
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * 1.7);
    const b = ctx.createBuffer(1, n, sr);
    const d = b.getChannelData(0);
    let on = true;
    for (let i = 0; i < n;) {
      const run = Math.max(2, Math.floor(sr * (on ? 0.0008 + Math.pow(R(), 2.5) * 0.03 * (1.25 - broken) : 0.0002 + Math.pow(R(), 2) * 0.012 * broken)));
      for (let j = 0; j < run && i < n; j++, i++) d[i] = on ? 1 : 0;
      on = !on;
    }
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.loop = true;
    s.start(when);
    s.stop(end);
    const g = gain(0);
    s.connect(g.gain);
    from.connect(g);
    return g;
  };
  /** frying crackle: sparse impulses with a few big ones, which is what a scratching contact sounds like */
  const crackle = (rate: number) => {
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * 1.9);
    const b = ctx.createBuffer(1, n, sr);
    const d = b.getChannelData(0);
    const per = sr / rate;
    for (let i = -Math.log(R()) * per; i < n; i += -Math.log(R() + 1e-9) * per) {
      const k = Math.floor(i);
      const a = Math.pow(R(), 2.5) * 1.5;
      const L = 1 + Math.floor(R() * 6);
      const s2 = R() < 0.5 ? 1 : -1;
      for (let j = 0; j < L && k + j < n; j++) d[k + j] += s2 * a * Math.exp(-j / 2.2) * (j ? R() * 2 - 1 : 1);
    }
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.loop = true;
    s.start(when);
    s.stop(end);
    return s;
  };
  /** mains hum, the way it really comes through a bad connection: a rough, buzzing spectrum that wanders and flutters, not a tone */
  const humSrc = (f: number, res: number, drive: number, hiss: number) => {
    const n = 28;
    const re = new Float32Array(n + 1);
    const im = new Float32Array(n + 1);
    for (let k = 1; k <= n; k++) {
      const a = (0.25 + 0.75 * R()) / Math.pow(k, 0.45);
      const ph = R() * Math.PI * 2;
      re[k] = a * Math.cos(ph);
      im[k] = a * Math.sin(ph);
    }
    const o = ctx.createOscillator();
    o.setPeriodicWave(ctx.createPeriodicWave(re, im));
    o.frequency.value = f;
    o.start(when);
    o.stop(end);
    white().connect(biq('lowpass', 6, 0.5)).connect(gain(250)).connect(o.detune);
    const flut = gain(0.55);
    white().connect(biq('lowpass', 70 + 160 * R(), 0.5)).connect(gain(5)).connect(flut.gain);
    // asymmetric clipping: the even harmonics a rectifier or a bad contact adds
    const body = biq('peaking', Math.min(ctx.sampleRate * 0.4, res * 1.4), 2.5 + 3 * R());
    body.gain.value = 13;
    o.connect(gain(1.2)).connect(shaper((x) => Math.tanh(x * drive + 0.35) - 0.3)).connect(body).connect(flut);
    const out = gain(1);
    flut.connect(biq('lowpass', 9000, 0.7)).connect(out);
    if (hiss > 0) white().connect(biq('highpass', 1200, 0.7)).connect(gain(hiss * 1.6)).connect(out);
    return out;
  };
  /** an amp and its speaker: heavy asymmetric clipping, a boom at the speaker's resonance, a hard bite on top. This is what makes a live jack imposing */
  const amp = (into: AudioNode, vio: number) => {
    const drive = 5 + 12 * vio;
    const head = gain(1);
    const shelf = ctx.createBiquadFilter();
    shelf.type = 'lowshelf';
    shelf.frequency.value = 120;
    shelf.gain.value = 9 + 6 * vio;
    nodes.push(shelf);
    const cab = biq('peaking', 85 + 55 * R(), 4 + 3 * R());
    cab.gain.value = 10;
    const bite = biq('peaking', 2200 + 2200 * R(), 1.2);
    bite.gain.value = 7;
    head.connect(shaper((x) => Math.tanh(x * drive + 0.25) - 0.2)).connect(shelf).connect(cab).connect(bite).connect(shaper((x) => Math.max(-1, Math.min(1, x * 1.6)))).connect(biq('lowpass', 7500, 0.7)).connect(gain(0.8)).connect(into);
    return head;
  };
  /** the level of a signal thrown about at random: sudden drops and surges, as a contact makes and loses */
  const jolt = (from: AudioNode, vio: number) => {
    const g = gain(1);
    const n = Math.min(400, Math.floor(dur * (6 + 30 * vio)));
    for (let i = 0; i < n; i++) g.gain.setValueAtTime(R() < 0.18 ? 0.03 : 0.3 + 1.5 * R(), when + R() * dur);
    from.connect(g);
    return g;
  };
  /** random arcs (loud clipped bursts) for the jack kinds: more of them the more violent */
  const bursts = (vio: number) => {
    const out: number[] = [];
    const n = Math.floor(dur * (3 + 12 * vio) * R());
    for (let i = 0; i < n; i++) out.push(R() * dur, 0.5 + 0.9 * R(), 0.9 + 0.1 * R());
    return out;
  };
  /** the little burst of noise that starts a feedback loop that has no input */
  const seedFor = (into: AudioNode) => {
    const seed = gain(0);
    seed.gain.setValueAtTime(0.4, when);
    seed.gain.linearRampToValueAtTime(0.003, when + 0.01);
    white().connect(seed).connect(into);
  };
  if (sp.kind === 'wall') {
    const sum = gain(1);
    input.connect(sum);
    const res = ctx.createBiquadFilter();
    res.type = 'peaking';
    res.frequency.value = Math.min(ctx.sampleRate * 0.45, p[3]);
    res.Q.value = p[4];
    res.gain.value = 12;
    nodes.push(res);
    const post = gain(0.4);
    sum.connect(gain(p[0])).connect(shaper(clip)).connect(biq('highpass', p[2], 0.7)).connect(gain(p[1])).connect(shaper(fold)).connect(res).connect(shaper((x) => Math.tanh(x * 2))).connect(post);
    loop(post, p[5], p[6], sum);
    post.connect(proc);
  } else if (sp.kind === 'cut') {
    const gate = gain(0);
    input.connect(gate);
    for (let i = 0; i < pat.length; i += 3) { gate.gain.setValueAtTime(pat[i + 1], when + pat[i]); det.setValueAtTime(pat[i + 2] * p[4], when + pat[i]); }
    const q = Math.pow(2, p[0]);
    gate.connect(shaper((x) => Math.round(x * q) / q)).connect(biq(p[1] ? 'highpass' : 'lowpass', p[2], 1.2)).connect(shaper((x) => Math.tanh(x * p[3]))).connect(gain(0.6)).connect(proc);
  } else if (sp.kind === 'scrape') {
    det.setValueAtTime(0, when);
    for (let i = 0; i < pat.length; i += 3) det.linearRampToValueAtTime(pat[i + 2] * p[2], when + pat[i]);
    const gate = gain(1);
    for (let i = 0; i < pat.length; i += 3) gate.gain.setValueAtTime(pat[i + 1], when + pat[i]);
    input.connect(biq('highpass', p[1], 0.9)).connect(shaper((x) => Math.tanh(x * p[0]))).connect(gate).connect(gain(0.7)).connect(proc);
  } else if (sp.kind === 'howl') {
    const sum = gain(1);
    input.connect(sum);
    const bp = biq('bandpass', p[0], p[1]);
    bp.frequency.setValueAtTime(Math.min(ctx.sampleRate * 0.45, p[0]), when);
    bp.frequency.exponentialRampToValueAtTime(Math.max(60, Math.min(ctx.sampleRate * 0.45, p[0] * p[4])), when + Math.max(0.05, dur));
    const post = gain(0.5);
    sum.connect(bp).connect(shaper((x) => Math.tanh(x * p[3]))).connect(post);
    loop(post, p[2], 0.96, sum);
    post.connect(proc);
  } else if (sp.kind === 'static') {
    // the sound's own loudness opens a gate on white noise: only the noise is heard, in the shape of the sound
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 2), ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = R() * 2 - 1;
    const ns = ctx.createBufferSource();
    ns.buffer = buf;
    ns.loop = true;
    ns.start(when);
    ns.stop(end);
    const env = gain(0);
    input.connect(shaper((x) => Math.abs(x))).connect(biq('lowpass', p[0], 0.5)).connect(gain(p[1])).connect(env.gain);
    ns.connect(env).connect(shaper((x) => Math.tanh(x * p[2]))).connect(gain(0.6)).connect(proc);
  } else if (sp.kind === 'ring') {
    const mod = gain(0);
    const o = osc(p[1] ? 'sawtooth' : 'square', p[0]);
    o.frequency.setValueAtTime(p[0], when);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, Math.min(ctx.sampleRate * 0.4, p[0] * p[2])), when + Math.max(0.05, dur));
    o.connect(mod.gain);
    input.connect(gain(p[3])).connect(mod).connect(shaper(clip)).connect(gain(0.5)).connect(proc);
  } else if (sp.kind === 'fold') {
    const sum = gain(1);
    input.connect(gain(p[0])).connect(sum);
    osc('sine', p[1]).connect(gain(p[2])).connect(sum);
    sum.connect(shaper((x) => Math.sin(x * Math.PI * 2.5))).connect(biq('highpass', 40, 0.7)).connect(gain(0.5)).connect(proc);
  } else if (sp.kind === 'squeal') {
    // no input: the loop is started by a speck of noise and sings at the band-pass, which the "hand" moves
    const sum = gain(1);
    seedFor(sum);
    const bp = biq('bandpass', p[0], p[1]);
    for (let i = 0; i < pat.length; i += 3) bp.frequency.setTargetAtTime(Math.min(ctx.sampleRate * 0.45, pat[i + 1]), when + pat[i], pat[i + 2]);
    const post = gain(0.5);
    sum.connect(bp).connect(shaper((x) => Math.tanh(x * p[3]))).connect(post);
    loop(post, p[2], 0.97, sum);
    post.connect(proc);
  } else if (sp.kind === 'ride') {
    const sum = gain(1);
    seedFor(sum);
    const bp = biq('bandpass', p[0], p[1]);
    const post = gain(0.5);
    sum.connect(bp).connect(shaper((x) => Math.tanh(x * p[3]))).connect(post);
    const fb = loop(post, p[2], 0.97, sum);
    for (let i = 0; i < pat.length; i += 3) fb.gain.setTargetAtTime(pat[i + 1], when + pat[i], pat[i + 2]);
    post.connect(proc);
  } else if (sp.kind === 'hum') {
    const env = gain(0.6);
    osc('sine', p[3]).connect(gain(0.35)).connect(env.gain);
    chatter(0.12 + 0.2 * R(), humSrc(p[0], p[1], p[2], p[4])).connect(env).connect(proc);
  } else if (sp.kind === 'motor') {
    // motorboating: a low tone gated by a slow oscillation that drifts
    const gate = gain(0.5);
    const lfo = osc('sine', p[0]);
    lfo.frequency.setValueAtTime(p[0], when);
    lfo.frequency.exponentialRampToValueAtTime(Math.max(0.5, p[0] * p[4]), when + Math.max(0.1, dur));
    lfo.connect(gain(0.5)).connect(gate.gain);
    osc('sawtooth', p[1]).connect(shaper((x) => Math.tanh(x * p[2]))).connect(biq('lowpass', p[3], 0.9)).connect(gate).connect(gain(1.2)).connect(proc);
  } else if (sp.kind === 'hiss') {
    const bp = biq('bandpass', p[0], p[2]);
    bp.frequency.setValueAtTime(Math.min(ctx.sampleRate * 0.45, p[0]), when);
    bp.frequency.exponentialRampToValueAtTime(Math.max(60, Math.min(ctx.sampleRate * 0.45, p[1])), when + Math.max(0.05, dur));
    white().connect(bp).connect(gain(p[3] * 3)).connect(shaper((x) => Math.tanh(x * p[4]))).connect(gain(0.5)).connect(proc);
    clicks(pat).connect(gain(0.8)).connect(proc);
  } else if (sp.kind === 'clicks') {
    clicks(pat).connect(biq('highpass', p[0], 0.7)).connect(shaper((x) => Math.tanh(x * p[2]))).connect(gain(p[1])).connect(proc);
  } else if (sp.kind === 'plugin') {
    // the tip scrapes in: broken contact, crackle, sparks and arcs; it seats with a thump and the line comes alive, still unstable
    const tc = p[1] * dur;
    const vio = p[6];
    const bus = amp(proc, vio);
    const hum = jolt(humSrc(p[0], p[5], p[4], p[3]), vio);
    const scratch = gain(0);
    for (let i = 0; i < pat.length; i += 3) scratch.gain.setValueAtTime(pat[i + 1] * p[2], when + pat[i]);
    scratch.gain.setValueAtTime(0, when + Math.max(0, tc - 0.001));
    chatter(0.9, hum).connect(scratch).connect(bus);
    crackle(200 + 1200 * R()).connect(biq('highpass', 1200, 0.7)).connect(gain(1.4)).connect(scratch);
    const solid = gain(0);
    solid.gain.setValueAtTime(0, when);
    solid.gain.setTargetAtTime(p[2], when + tc, 0.012);
    chatter(0.2 + 0.4 * vio, hum).connect(solid).connect(bus);
    crackle(30 + 150 * R() * (0.5 + vio)).connect(biq('highpass', 2000, 0.7)).connect(gain(0.6)).connect(solid);
    const list: number[] = bursts(vio);
    for (let i = 0; i < pat.length; i += 3) if (pat[i + 1] > 0 && (i === 0 || pat[i - 2] === 0)) list.push(pat[i], 0.25 + 0.7 * pat[i + 1], R(), pat[i] + 0.003 * R(), 0.25 * pat[i + 1], 0.67 + 0.33 * R());
    list.push(tc, 1.8, 0.34 + R() * 0.32, tc + 0.002, 1.2, 0.7 + 0.3 * R(), tc + 0.03 + 0.15 * R(), 1, 0.34 + R() * 0.3, tc + 0.01 + 0.08 * R(), 0.7, R());
    clicks(list).connect(gain(0.95)).connect(bus);
  } else if (sp.kind === 'plugout') {
    // an unstable line; the plug moves and shorts with a thump and a pop; the contact sputters, rattles, arcs and is gone
    const tc = p[1] * dur;
    const vio = p[6];
    const bus = amp(proc, vio);
    const hum = jolt(humSrc(p[0], p[5], p[4], p[3]), vio);
    const solid = gain(p[2]);
    solid.gain.setValueAtTime(p[2], when);
    solid.gain.setValueAtTime(0, when + tc);
    chatter(0.2 + 0.3 * vio, hum).connect(solid).connect(bus);
    const scratch = gain(0);
    for (let i = 0; i < pat.length; i += 3) scratch.gain.setValueAtTime(pat[i + 1] * p[2], when + pat[i]);
    scratch.gain.setValueAtTime(0, when + dur);
    chatter(0.95, hum).connect(scratch).connect(bus);
    crackle(200 + 1400 * R()).connect(biq('highpass', 1200, 0.7)).connect(gain(1.4)).connect(scratch);
    const list: number[] = [...bursts(vio), tc, 1.8, 0.34 + R() * 0.32, tc + 0.002, 1.2, 0.7 + 0.3 * R(), Math.max(0, dur - 0.05), 1, 0.34 + R() * 0.33, Math.max(0, dur - 0.03), 0.8, 0.67 + 0.33 * R()];
    for (let i = 0; i < pat.length; i += 3) if (pat[i + 1] > 0 && (i === 0 || pat[i - 2] === 0)) list.push(pat[i], 0.2 + 0.6 * pat[i + 1], R());
    clicks(list).connect(gain(0.95)).connect(bus);
  } else if (sp.kind === 'wiggle') {
    // a loose plug being moved: wild bursts of unstable hum and crackle, each break and make a spark, a thump, a pop or an arc
    const vio = p[6];
    const bus = amp(proc, vio);
    const hum = jolt(humSrc(p[0], p[5], p[4], p[3]), vio);
    const body = gain(0);
    const list: number[] = bursts(vio);
    for (let i = 0; i < pat.length; i += 3) {
      body.gain.setValueAtTime(pat[i + 1] * p[2], when + pat[i]);
      list.push(pat[i], 0.3 + 0.7 * Math.max(pat[i + 1], 0.3), R());
    }
    chatter(0.55 + 0.4 * R(), hum).connect(body).connect(bus);
    crackle(150 + 1000 * R()).connect(biq('highpass', 1000, 0.7)).connect(gain(1.3)).connect(body);
    clicks(list).connect(gain(0.95)).connect(bus);
  } else if (sp.kind === 'touch') {
    // a finger on the tip: the body picks up the mains, unstable, the hand making and breaking contact
    const vio = p[5];
    const bus = amp(proc, vio);
    const env = gain(0.55);
    osc('sine', p[3]).connect(gain(0.45)).connect(env.gain);
    chatter(0.3 + 0.5 * R(), jolt(humSrc(p[0], p[1], p[2], p[4]), vio)).connect(env).connect(bus);
    white().connect(biq('lowpass', 900, 0.7)).connect(gain(0.14)).connect(env);
    crackle(60 + 300 * R()).connect(biq('highpass', 1800, 0.7)).connect(gain(0.7)).connect(env);
    clicks([...pat, ...bursts(vio)]).connect(gain(0.9)).connect(bus);
  } else if (sp.kind === 'brake') {
    // a bus braking: a very high, thin squeal that slides, jumps between modes, shudders with stick-slip and wobbles
    const f0 = p[0];
    const cs = ctx.createConstantSource();
    cs.offset.setValueAtTime(0, when);
    let prev = 0;
    for (let i = 0; i < pat.length; i += 3) {
      cs.offset.setValueAtTime(prev, when + Math.max(0, pat[i] - pat[i + 2]));
      cs.offset.linearRampToValueAtTime(pat[i + 1], when + pat[i]);
      prev = pat[i + 1];
    }
    cs.start(when);
    cs.stop(end);
    const wob = osc('sine', p[4]);
    const wobg = gain(p[5]);
    wob.connect(wobg);
    const tone = gain(1);
    const parts: [OscillatorType, number, number][] = [['sine', 1, 1], ['triangle', 2.01, 0.3], ['sine', 1.53, 0.12], ['sine', 3.02, 0.1]];
    for (const [ty, m, g] of parts) {
      const o = osc(ty, f0 * m);
      cs.connect(o.detune);
      wobg.connect(o.detune);
      o.connect(gain(g)).connect(tone);
    }
    const rasp = biq('bandpass', f0, 3);
    cs.connect(rasp.detune);
    white().connect(rasp).connect(gain(p[1] * 4)).connect(tone);
    const am = gain(1 - p[3] / 2);
    osc('sawtooth', p[2]).connect(gain(p[3] / 2)).connect(am.gain);
    tone.connect(am).connect(shaper((x) => Math.tanh(x * p[6]))).connect(gain(0.5)).connect(proc);
    nodes.push(cs);
  } else {
    const sum = gain(1);
    input.connect(sum);
    const post = gain(0.5);
    sum.connect(shaper((x) => Math.tanh(x * p[2]))).connect(post);
    loop(post, p[0], p[1], sum);
    post.connect(proc);
  }
  // an end gain stops any loop from ringing on once the sound is over
  const out = gain(1);
  out.gain.setValueAtTime(1, when);
  out.gain.setValueAtTime(1, when + dur);
  out.gain.linearRampToValueAtTime(0, when + dur + 0.2);
  const wet = gain(sp.mix * Math.pow(10, sp.lvl / 20));
  proc.connect(biq('highpass', Math.max(20, JACK.includes(sp.kind) ? Math.min(sp.lo, 30) : sp.lo), 0.7)).connect(biq('lowpass', Math.max(500, sp.hi), 0.7)).connect(biq('highpass', 25, 0.7)).connect(wet).connect(out);
  input.connect(gain(1 - sp.mix)).connect(out);
  nodes.push(input, proc, out, wet);
  return { input, output: out, nodes, osc: [], tail: 0.25 };
}

/** everything that was drawn at random for one triggered sound */
/** how an event relates to the earlier ones: first appearance, or (Memory mode, later stages) a return of an earlier identity */
type Relation = 'first' | 'echo' | 'mutation' | 'relative';
/** one Transform processor as it was applied: enough to apply it again */
export interface ModSpec { id: string; name: string; params: Values }
/** a processing chain kept because it was liked: processors, effects and noise, without the sound */
export interface LikedChain { key: string; name: string; mods: ModSpec[]; fx: FxSpec[]; noise: Plan['noise'] | null }
export function chainOfPlan(plan: Plan): LikedChain | null {
  const mods = plan.modSpecs ?? [];
  const noise = plan.noise ?? null;
  if (!mods.length && !plan.fx.length && !noise) return null;
  const name = [...mods.map((m) => m.name), ...plan.fx.map((f) => f.text), ...(noise ? [`noise: ${noise.kind}`] : [])].join(' → ');
  return { key: JSON.stringify([mods.map((m) => [m.id, m.params]), plan.fx.map((f) => [f.kind, f.p]), noise]), name, mods, fx: plan.fx.map((f) => ({ ...f, p: [...f.p] })), noise };
}

export interface Plan {
  /** binaural (headphones): where the sound is around the head and how it travels there */
  bin?: Bin;
  /** the Transform processors baked into this sound, with their settings */
  modSpecs?: ModSpec[];
  /** set when the chain came from the liked chains */
  liked?: string;
  /** 0..1: how far back in the space the sound is placed (quieter, duller, more reverb, a little narrower) */
  depth?: number;
  /** distance along the path, 0 near .. 1 far, with the Doppler depth (semitones) and how strongly distance acts on level, brightness and reverb */
  dist?: Float32Array;
  /** a harsh noise treatment, after the effect chain */
  noise?: NoiseSpec;
  /** the factor by which the loudness of the effect chain was corrected, so it is not corrected twice when a sound returns */
  bal?: number;
  /** Tame processed sounds: how hard a sound with an effect chain or noise is compressed while it plays (0..1) */
  squash?: number;
  /** a journey's tremolo: its rate in Hz and how deep it gets by the far field, 0..1 */
  trem?: { hz: number; depth: number };
  spc?: { dop: number; amt: number };
  /** how much a deeper sound is turned down, in dB, and how much more of the reverb it gets, 0..1 */
  depthDb?: number;
  depthRev?: number;
  /** a loudness contour (10 ms steps) that shapes the sound over its length, from a mouth score */
  shape?: Float32Array;
  /** event identity and ancestry; the source id and family live on `item` */
  eid: string;
  parent?: string;
  gen: number;
  relation: Relation;
  item: Item;
  semis: number;
  rate: number;
  off: number;
  span: number;
  dur: number;
  sliced: boolean;
  fadeIn: number;
  fadeOut: number;
  level: number;
  tamed: number;
  kind: Traj;
  curve: Float32Array;
  wet: number;
  fx: FxSpec[];
  tail: number;
  y: number;
  mods: string[];
  /** Metastable: the tip that fired this sound, as "grit up" */
  tip?: string;
  /** a sound object: how it took over from the one before, and how long its ending phase is (seconds of playing time) */
  obj?: { how: string; endSecs: number };
  /** Metastable: the playback speed wanders along the sound (cents, spread over its length) */
  wander?: Float32Array;
}

/** the most the playback speed wanders at 100%: ±2 semitones */
export const WANDER_CENTS = 200;
/** a smooth, unpredictable drift for one sound: two slow sines with random speeds and phases (–depth..+depth cents) */
export function wanderCurve(depth: number, dur: number, rnd: () => number): Float32Array {
  const n = Math.max(2, Math.min(512, Math.ceil(dur * 40)));
  const f1 = 0.15 + rnd() * 0.5, f2 = 0.6 + rnd() * 1.4, p1 = rnd() * 6.283, p2 = rnd() * 6.283;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * dur;
    out[i] = depth * (0.7 * Math.sin(6.283 * f1 * t + p1) + 0.3 * Math.sin(6.283 * f2 * t + p2));
  }
  return out;
}
interface Ev { t: number; plan: Plan; sec?: string }

/** the loudness of a sound after its effect chain, measured by rendering it with and without the chain, so the mix stays balanced whatever the chain does */
export async function balanceChain(plan: Plan): Promise<Plan> {
  const sr = plan.item.buf.sampleRate;
  const base = plan.level / (plan.bal ?? 1);
  const len = Math.min(6, plan.dur + Math.min(plan.tail, 2) + 0.05);
  const strip: Plan = { ...plan, level: base, shape: undefined, dist: undefined, spc: undefined, depth: undefined, depthDb: undefined, depthRev: undefined, trem: undefined, wet: 0, curve: new Float32Array(128), kind: 'fixed', noise: plan.noise ? { ...plan.noise, lvl: 0 } : undefined };
  const run = async (p: Plan) => {
    const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(len * sr)), sr);
    const silent = oc.createGain();
    silent.gain.value = 0;
    silent.connect(oc.destination);
    playPlan(oc, p, 0, oc.destination, silent);
    const out = await oc.startRendering();
    let e = 0;
    let pk = 0;
    for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) { e += d[i] * d[i]; const a = Math.abs(d[i]); if (a > pk) pk = a; } }
    return { e, pk };
  };
  try {
    const [ref, fx] = await Promise.all([run({ ...strip, fx: [], tail: 0 }), run(strip)]);
    if (!(ref.e > 1e-12) || !(fx.e > 1e-12)) return plan;
    let k = Math.sqrt(ref.e / fx.e);
    k = Math.max(plan.noise ? 0.03 : 0.25, Math.min(4, k));
    k = Math.min(k, 1.2 / Math.max(1e-6, fx.pk));
    return { ...plan, level: base * k, bal: k };
  } catch { return plan; }
}

/** a mouth gesture shapes the sound: the portion is as long as the gesture, and the amplitude follows the mouth's contour (after removing part of the sound's own) */
function fitToScore(p: Plan, sc: Score): Plan {
  const b = p.item.buf;
  const sr = b.sampleRate;
  const span = Math.min(b.duration, sc.dur * p.rate);
  const off = R() * Math.max(0, b.duration - span);
  const dur = span / p.rate;
  const a0 = Math.floor(off * sr);
  const a1 = Math.min(b.length, a0 + Math.ceil(span * sr));
  const own = rmsEnv(mono(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c).subarray(a0, a1))), sr);
  let omax = 1e-6;
  for (const v of own) omax = Math.max(omax, v);
  const n = Math.max(3, Math.ceil(dur / HOP) + 1);
  const shape = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const m = sc.env[Math.min(sc.env.length - 1, k)] ?? 0;
    const fn = (own[Math.min(own.length - 1, Math.round(k * p.rate))] ?? 0) / omax;
    shape[k] = Math.min(6, 1 - sc.follow + (sc.follow * m) / Math.max(0.12, Math.pow(fn, sc.flat)));
  }
  const sm = Float32Array.from(shape);
  for (let k = 1; k < n - 1; k++) sm[k] = (shape[k - 1] + 2 * shape[k] + shape[k + 1]) / 4;
  sm[0] *= 0.3;
  sm[n - 1] = 0;
  return { ...p, off, span, dur, sliced: true, fadeIn: Math.min(0.01, dur / 4), fadeOut: 0.004, shape: sm };
}

/** the exact same voice graph for live playing and for offline stems: `dry` gets the sound, `wetIn` the reverb send */
/** the live depth of one sounding voice: 0 = at the front (nothing changed) .. 1 = far back (quieter, duller, more in the reverb) */
export interface Ring { lp: BiquadFilterNode; hp: BiquadFilterNode; dry: GainNode; send: GainNode; wet: GainNode; st: GainNode; mono: GainNode; det: AudioParam | null; d: number }
/** moves a voice to depth d. k (0..1) is the strength: the front loses its reverb and steps forward, the back becomes thin, narrow and nearly all reverb;
 *  dop (cents) bends the pitch while it travels: up as it comes forward, down as it goes away */
export function setRing(r: Ring, d: number, at: number, glide: number, k = 0, dop = 0, rev = 1) {
  const coming = d < r.d;
  const gl = glide * (coming ? 1 - 0.6 * k : 1 + 0.5 * k);
  const tc = Math.max(0.01, gl / 3);
  const sr = r.lp.context.sampleRate;
  r.lp.frequency.setTargetAtTime(Math.min(sr * 0.45, 20000 * Math.pow(0.12 - 0.08 * k, d)), at, tc);
  r.hp.frequency.setTargetAtTime(20 * Math.pow(1 + 20 * k, d), at, tc);
  r.dry.gain.setTargetAtTime(Math.pow(10, (-(20 + 16 * k) * d + 3 * k * Math.pow(1 - d, 4)) / 20), at, tc);
  r.send.gain.setTargetAtTime((0.45 + 0.5 * k) * d * rev, at, tc);
  r.wet.gain.setTargetAtTime(1 - k * (1 - d) * (1 - d), at, tc);
  const w = 1 - 0.85 * k * d;
  r.st.gain.setTargetAtTime(w, at, tc);
  r.mono.gain.setTargetAtTime(1 - w, at, tc);
  if (r.det && dop > 0 && Math.abs(d - r.d) > 0.02) {
    r.det.setTargetAtTime((r.d - d) * dop, at, Math.max(0.01, gl / 5));
    r.det.setTargetAtTime(0, at + gl * 0.7, Math.max(0.01, gl / 4));
  }
  r.d = d;
}
/** resonant body: the materials, as frequency ratios of the partials over the base pitch */
const BODY_MAX = 16;
const rowOf = (f: (i: number) => number) => Array.from({ length: BODY_MAX }, (_, i) => f(i));
const BODIES: [string, string, () => number[]][] = [
  ['golden', 'golden: partials that never line up', () => rowOf((i) => Math.pow(1.618034, i / 2))],
  ['primes', 'primes: 2, 3, 5, 7, 11…', () => [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53].map((p) => p / 2)],
  ['swarm', 'swarm: partials so close they beat', () => rowOf((i) => 1 + i * 0.013 + i * i * 0.0009)],
  ['split', 'split: every partial doubled, slowly beating', () => rowOf((i) => Math.pow(Math.floor(i / 2) + 1, 1.19) * (i % 2 ? 1.004 : 1))],
  ['stretched', 'stretched: wider than harmonic', () => rowOf((i) => Math.pow(i + 1, 1.35))],
  ['squeezed', 'squeezed: narrower than harmonic', () => rowOf((i) => Math.pow(i + 1, 0.62))],
  ['shards', 'shards: drawn at random, new on each waking', () => { let r = 1; return rowOf((i) => (i === 0 ? 1 : (r *= 1.03 + Math.pow(Math.random(), 2) * 0.9))); }],
  ['sounds', 'from your sounds: the spectrum of a bank sound, another on each waking', () => []],
];
/** the strongest peaks in the loudest stretch of a sound, as ratios over the lowest of them (null when it has no clear peaks) */
function peaksOf(buf: AudioBuffer): number[] | null {
  const N = 8192;
  const d = buf.getChannelData(0);
  if (d.length < 1024) return null;
  let best = 0, bestE = -1;
  for (let s0 = 0; s0 + 1024 <= d.length; s0 += N / 2) {
    let e = 0;
    const end = Math.min(d.length, s0 + N);
    for (let i = s0; i < end; i += 4) e += d[i] * d[i];
    if (e > bestE) { bestE = e; best = s0; }
  }
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const len = Math.min(N, d.length - best);
  for (let i = 0; i < len; i++) re[i] = d[best + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1)));
  fft(re, im);
  const hzPer = buf.sampleRate / N;
  const lo = Math.ceil(40 / hzPer), hi = Math.min(N / 2 - 2, Math.floor(12000 / hzPer));
  const mag = (k: number) => re[k] * re[k] + im[k] * im[k];
  const pk: { f: number; m: number }[] = [];
  for (let k = lo; k <= hi; k++) { const m = mag(k); if (m > mag(k - 1) && m >= mag(k + 1)) pk.push({ f: k * hzPer, m }); }
  pk.sort((a, b) => b.m - a.m);
  const out: number[] = [];
  for (const q of pk) {
    if (out.length >= BODY_MAX) break;
    if (out.every((f) => Math.abs(Math.log2(f / q.f)) > 0.04)) out.push(q.f);
  }
  if (out.length < 3) return null;
  out.sort((a, b) => a - b);
  return out.map((f) => f / out[0]);
}
interface BodyBank { filters: BiquadFilterNode[]; gains: GainNode[]; sum: GainNode }
function makeBodyBank(ctx: BaseAudioContext, from: AudioNode): BodyBank {
  const sum = ctx.createGain();
  const filters: BiquadFilterNode[] = [];
  const gains: GainNode[] = [];
  for (let i = 0; i < BODY_MAX; i++) {
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    const g = ctx.createGain();
    g.gain.value = 0;
    from.connect(f).connect(g).connect(sum);
    filters.push(f);
    gains.push(g);
  }
  return { filters, gains, sum };
}
/** tunes one bank: each partial is a narrow band-pass that rings for about `ring` seconds (higher partials die sooner) */
function tuneBody(bank: BodyBank, ratios: number[], hz: number, n: number, ring: number, t: number) {
  const sr = bank.sum.context.sampleRate;
  for (let i = 0; i < BODY_MAX; i++) {
    const f = hz * (ratios[i] ?? 0);
    const on = i < n && f > 20 && f < Math.min(16000, sr * 0.45);
    if (!on) { bank.gains[i].gain.setTargetAtTime(0, t, 0.05); continue; }
    const q = Math.max(2, Math.min(3000, (Math.PI * f * (ring / (1 + 0.3 * i))) / 6.91));
    bank.filters[i].frequency.setTargetAtTime(f, t, 0.03);
    bank.filters[i].Q.setTargetAtTime(q, t, 0.03);
    // a narrow band lets very little of a sound through: make up for it (a limiter follows, for a sound that sits right on a partial)
    bank.gains[i].gain.setTargetAtTime(Math.min(60, 0.35 * Math.sqrt(((sr / 2) * q) / f)) / Math.sqrt(n) / (1 + 0.2 * i), t, 0.05);
  }
}

/** a value between two settings: numbers move (whole numbers stay whole), lists and groups of the same shape move part by part, anything else changes over half way */
function mixVal(a: unknown, b: unknown, x: number): unknown {
  if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b)) {
    const v = a + (b - a) * x;
    return Number.isInteger(a) && Number.isInteger(b) ? Math.round(v) : Number(v.toFixed(4));
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.map((v, i) => mixVal(v, b[i], x));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const A = a as Record<string, unknown>, B = b as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(B)) out[k] = k in A ? mixVal(A[k], B[k], x) : B[k];
    return out;
  }
  return x >= 0.5 ? b : a;
}

/** how a sound went out when it was played: through the body, into the feedback network, with a chain of its own */
interface Route { body: { ratios: number[]; hz: number; n: number; ring: number; dry: number; two: number; db: number } | null; fb: boolean; inner: { kinds: InnerKind[]; oct: number; draws: number[] } | null }
/** the resonant body as it was tuned when a sound struck it, rebuilt for an offline render */
function offlineBody(oc: BaseAudioContext, to: AudioNode, p: NonNullable<Route['body']>): AudioNode {
  const input = oc.createGain();
  const dry = oc.createGain();
  dry.gain.value = p.dry / 100;
  input.connect(dry).connect(to);
  const a = makeBodyBank(oc, input);
  const couple = oc.createGain();
  couple.gain.value = (p.two / 100) * 0.5;
  a.sum.connect(couple);
  const b = makeBodyBank(oc, couple);
  const lim = oc.createDynamicsCompressor();
  lim.threshold.value = -16; lim.knee.value = 6; lim.ratio.value = 14; lim.attack.value = 0.002; lim.release.value = 0.2;
  const out = oc.createGain();
  out.gain.value = Math.pow(10, p.db / 20);
  a.sum.connect(lim);
  b.sum.connect(lim);
  lim.connect(out).connect(to);
  tuneBody(a, p.ratios, p.hz, p.n, p.ring, 0);
  const mid = p.ratios[Math.floor(p.ratios.length / 2)] ?? 1;
  tuneBody(b, p.ratios.map((x) => (mid * mid) / Math.max(1e-6, x)).sort((x, y) => x - y), p.hz * 0.681, p.n, p.ring * 1.4, 0);
  return input;
}

/** three starting points for duration, rate and continuity (they only set these fields; the user edits from there) */
const STARTS: Record<string, { tip: string; s: Record<string, unknown> }> = {
  Continuum: { tip: 'long passages, few entrances, a field that holds', s: { rate: 0.4, loose: 40, maxVoices: 6, slice: true, sliceMin: 20, sliceMax: 20000, durOn: true, durFrag: 0, durGest: 20, durDev: 80, durSpread: 100, durBias: 20, fadeOn: true, fadeMin: 800, fadeMax: 3000, contOn: true, cont: 80 } },
  Interference: { tip: 'gestures and long passages pile up and cover one another', s: { rate: 2.5, loose: 60, maxVoices: 12, slice: true, sliceMin: 20, sliceMax: 20000, durOn: true, durFrag: 0, durGest: 55, durDev: 45, durSpread: 100, durBias: 0, fadeOn: true, fadeMin: 150, fadeMax: 1200, contOn: true, cont: 85, mix: 50 } },
  Articulation: { tip: 'short fragments punctuate longer sounds that stay', s: { rate: 2, loose: 70, maxVoices: 10, slice: true, sliceMin: 20, sliceMax: 20000, durOn: true, durFrag: 65, durGest: 0, durDev: 35, durSpread: 100, durBias: -20, fadeOn: true, fadeMin: 5, fadeMax: 400, contOn: true, cont: 50 } },
};

function playPlan(ctx: BaseAudioContext, plan: Plan, when: number, dry: AudioNode, wetIn: AudioNode, live = false, liveDop = 0) {
  const src = ctx.createBufferSource();
  src.buffer = plan.item.buf;
  src.playbackRate.value = plan.rate;
  const g = ctx.createGain();
  const sp = plan.dist && plan.spc && plan.spc.dop + plan.spc.amt > 0 ? spatialCurves(plan.curve, plan.dist, plan.dur, plan.spc.dop, plan.spc.amt) : null;
  const sd = Math.max(0.02, plan.dur);
  // the Doppler and the speed wander make the sound play faster at times, so the file can run out before plan.dur:
  // the envelope must be closed by the earliest moment it could run out, or the sound is cut hard (a click like a jack plugged in)
  let fast = 1;
  if (sp) for (const s of sp.semis) fast = Math.max(fast, Math.pow(2, s / 12));
  if (plan.wander) for (const c of plan.wander) fast = Math.max(fast, Math.pow(2, c / 1200));
  // the depth cycle can bend the pitch up while a sound comes forward: leave room for it, so the file does not run out before the envelope closes
  const ringDet = live && liveDop > 0 && !plan.wander && !plan.noise;
  if (ringDet) fast *= Math.pow(2, liveDop / 1200);
  const span = plan.sliced ? plan.span : Math.max(0, plan.item.buf.duration);
  const end = Math.max(0.01, Math.min(plan.dur, span / Math.max(1e-6, plan.rate * fast) - 0.003));
  // fades are drawn per sound; a sound never fades longer than half its own length, and always fades out a little (no hard end)
  const fIn = Math.max(0.003, Math.min(plan.fadeIn, end / 2));
  const fOut = Math.max(Math.min(0.006, end / 2), Math.min(plan.fadeOut, end / 2));
  // silent from the start: a gain is 1 until its first scheduled value, and a start time that falls between two samples
  // would let the first sample through at full level (a click at the start of every portion)
  g.gain.value = 0;
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(plan.level, when + fIn);
  g.gain.setValueAtTime(plan.level, when + Math.max(fIn, end - fOut));
  g.gain.linearRampToValueAtTime(0, when + end);
  // depth: a sound placed far back is quieter, duller, narrower and more in the reverb, but still travels its trajectory
  const dp = plan.depth ?? 0;
  const curve = dp > 0 ? plan.curve.map((v) => v * (1 - 0.3 * dp)) : plan.curve;
  const wet = plan.wet + (1 - plan.wet) * (plan.depthRev ?? 0);
  let pan: AudioNode;
  if (plan.bin) {
    // binaural: left..right becomes an angle from 90° left to 90° right, and the sound's path takes it in front, behind, over the head or round it.
    // The panner only gives the direction; distance stays with the level, filter and reverb, as in stereo
    const hr = makeHrtf(ctx);
    const n = curve.length;
    const xs = new Float32Array(n), ys = new Float32Array(n), zz = new Float32Array(n);
    for (let i = 0; i < n; i++) { const q = binPos(plan.bin, curve[i], n > 1 ? i / (n - 1) : 0); xs[i] = q[0]; ys[i] = q[1]; zz[i] = q[2]; }
    const pd = Math.max(0.02, plan.dur);
    hr.positionX.setValueAtTime(xs[0], when);
    hr.positionY.setValueAtTime(ys[0], when);
    hr.positionZ.setValueAtTime(zz[0], when);
    if (n >= 2) {
      hr.positionX.setValueCurveAtTime(xs, when, pd);
      hr.positionY.setValueCurveAtTime(ys, when, pd);
      hr.positionZ.setValueCurveAtTime(zz, when, pd);
    }
    pan = hr;
  } else {
    const st = ctx.createStereoPanner();
    st.pan.setValueAtTime(curve[0], when);
    st.pan.setValueCurveAtTime(curve, when, Math.max(0.02, plan.dur));
    pan = st;
  }
  /** where the sound is between left and right at a given time */
  const panAt = (t: number) => curve[Math.max(0, Math.min(curve.length - 1, Math.floor(((t - when) / Math.max(0.02, plan.dur)) * (curve.length - 1))))];
  const dg = ctx.createGain();
  dg.gain.value = 1 - wet * 0.5;
  const send = ctx.createGain();
  send.gain.value = wet;
  if (sp) {
    // the Doppler shift, and more or less reverb as it goes far or near
    src.playbackRate.setValueCurveAtTime(sp.semis.map((s) => plan.rate * Math.pow(2, s / 12)), when, sd);
    // a journey starts completely dry, so its attack is clear, and takes on the reverb as it goes away
    const w = plan.kind === 'journey' ? sp.wm.map((m, i) => Math.min(1, Math.max(wet, 0.35) * Math.min(1, i / (sp.wm.length * 0.5)) * m)) : sp.wm.map((m) => Math.min(1, wet * m));
    send.gain.setValueCurveAtTime(w, when, sd);
    dg.gain.setValueCurveAtTime(w.map((x) => 1 - x * 0.5), when, sd);
  }
  if (plan.wander && plan.wander.length >= 2) {
    src.detune.setValueAtTime(plan.wander[0], when);
    src.detune.setValueCurveAtTime(plan.wander, when + 0.001, Math.max(0.02, plan.dur - 0.001));
  }
  const chain = plan.fx.map((f) => buildFx(ctx, f, when));
  if (plan.noise) chain.push(buildNoise(ctx, plan.noise, when, plan.dur, src.detune));
  src.connect(g);
  let node: AudioNode = g;
  let shapeG: GainNode | null = null;
  if (plan.shape && plan.shape.length >= 2) {
    shapeG = ctx.createGain();
    shapeG.gain.setValueCurveAtTime(plan.shape, when, Math.max(0.02, plan.dur));
    node.connect(shapeG);
    node = shapeG;
  }
  for (const f of chain) { node.connect(f.input); node = f.output; }
  // Tame processed sounds: a compressor set just above the sound's expected average, so a chain's loud moments do not jump out
  if (plan.squash && plan.squash > 0 && chain.length) {
    const a = plan.squash;
    const sq = ctx.createDynamicsCompressor();
    const avg = 20 * Math.log10(Math.max(1e-5, plan.level * Math.max(1e-4, plan.item.rms)));
    sq.threshold.value = Math.max(-60, Math.min(-1, avg + 10 - 8 * a));
    sq.knee.value = 6;
    sq.ratio.value = 2 + 10 * a;
    sq.attack.value = 0.004;
    sq.release.value = 0.12;
    node.connect(sq);
    node = sq;
  }
  // stacked effects can still add up: a fast limiter catches whatever the per-effect compensation misses
  const guard = ctx.createDynamicsCompressor();
  guard.threshold.value = -4;
  guard.knee.value = 3;
  guard.ratio.value = 20;
  guard.attack.value = 0.002;
  guard.release.value = 0.08;
  if (chain.length > 1) { node.connect(guard); node = guard; }
  const far: AudioNode[] = [];
  if (sp) {
    const lpd = ctx.createBiquadFilter();
    lpd.type = 'lowpass';
    lpd.Q.value = 0.5;
    lpd.frequency.setValueCurveAtTime(sp.lp.map((f) => Math.min(ctx.sampleRate * 0.45, f)), when, sd);
    const gd = ctx.createGain();
    gd.gain.setValueCurveAtTime(sp.gain, when, sd);
    node.connect(lpd);
    lpd.connect(gd);
    node = gd;
    far.push(lpd, gd);
  }
  if (dp > 0) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(ctx.sampleRate * 0.45, 18000 * Math.pow(0.2, dp));
    lp.Q.value = 0.5;
    const quiet = ctx.createGain();
    quiet.gain.value = Math.pow(10, -(plan.depthDb ?? 0) / 20);
    node.connect(lp);
    lp.connect(quiet);
    node = quiet;
    far.push(lp, quiet);
  }
  const extraOsc: OscillatorNode[] = [];
  if (plan.kind === 'journey' && plan.trem) {
    // tremolo that deepens as the sound goes away: y = 1 - d/2 + (d/2) * sine
    const n = plan.curve.length;
    const d = Float32Array.from({ length: n }, (_, i) => plan.trem!.depth * Math.min(1, (i / (n - 1)) * 1.6));
    const tr = ctx.createGain();
    tr.gain.setValueCurveAtTime(d.map((v) => 1 - v / 2), when, sd);
    const od = ctx.createGain();
    od.gain.setValueCurveAtTime(d.map((v) => v / 2), when, sd);
    const osc = ctx.createOscillator();
    osc.frequency.value = plan.trem.hz;
    osc.connect(od);
    od.connect(tr.gain);
    osc.start(when);
    node.connect(tr);
    node = tr;
    extraOsc.push(osc);
    far.push(tr, od);
  }
  // a sound can be cut or ducked later by a noise sound: everything it sends on goes through this gain
  const duck = ctx.createGain();
  node.connect(duck);
  let ring: Ring | null = null;
  if (live) {
    // depth cycle: a filter and a level that can move while the sound plays, and a second send that puts it further into the reverb
    const rlp = ctx.createBiquadFilter();
    rlp.type = 'lowpass';
    rlp.Q.value = 0.5;
    rlp.frequency.value = Math.min(ctx.sampleRate * 0.45, 20000);
    const rhp = ctx.createBiquadFilter();
    rhp.type = 'highpass';
    rhp.Q.value = 0.5;
    rhp.frequency.value = 20;
    const rdry = ctx.createGain();
    const rsend = ctx.createGain();
    rsend.gain.value = 0;
    const rwet = ctx.createGain();
    // width: the stereo signal, and the same summed to the centre, crossfaded
    const rst = ctx.createGain();
    const rmono = ctx.createGain();
    rmono.channelCount = 1;
    rmono.channelCountMode = 'explicit';
    rmono.gain.value = 0;
    duck.connect(rlp);
    rlp.connect(rhp);
    rhp.connect(pan);
    pan.connect(dg);
    dg.connect(rst).connect(rdry);
    dg.connect(rmono).connect(rdry);
    rdry.connect(dry);
    pan.connect(rsend).connect(wetIn);
    pan.connect(send).connect(rwet).connect(wetIn);
    ring = { lp: rlp, hp: rhp, dry: rdry, send: rsend, wet: rwet, st: rst, mono: rmono, det: ringDet ? src.detune : null, d: 0 };
    far.push(rlp, rhp, rdry, rsend, rwet, rst, rmono);
  } else {
    duck.connect(pan);
    pan.connect(dg).connect(dry);
    pan.connect(send).connect(wetIn);
  }
  const oscs = [...chain.flatMap((f) => f.osc), ...extraOsc];
  oscs.forEach((o) => o.stop(when + plan.dur + plan.tail + 0.1));
  if (plan.sliced) src.start(when, plan.off, plan.span);
  else src.start(when);
  return { src, oscs, duck, ring, panAt, nodes: [src, g, duck, pan, dg, send, guard, ...far, ...(shapeG ? [shapeG] : []), ...chain.flatMap((f) => f.nodes)] as AudioNode[] };
}

/* ---------- variations of a plan, for the sound map: "more like this" and "bridge" ---------- */

/** keeps an effect's numbers in a sensible range and writes its label again */
function fixFx(kind: Fx, p0: number[]): FxSpec {
  const p = [...p0];
  const cl = (i: number, lo: number, hi: number) => { if (p[i] !== undefined) p[i] = Math.max(lo, Math.min(hi, p[i])); };
  if (kind === 'lowpass' || kind === 'highpass' || kind === 'bandpass') { cl(0, 30, 18000); cl(1, 0.3, 14); return { kind, p, text: `${kind === 'lowpass' ? 'LP' : kind === 'highpass' ? 'HP' : 'BP'} ${Math.round(p[0])} Hz` }; }
  if (kind === 'echo') { cl(0, 0.01, 0.8); cl(1, 0.05, 0.85); cl(2, 0.1, 1); return { kind, p, text: `echo ${Math.round(p[0] * 1000)} ms` }; }
  if (kind === 'distort') { cl(0, 1, 30); return { kind, p, text: `distortion ×${p[0].toFixed(0)}` }; }
  if (kind === 'crush') { p[0] = Math.round(Math.max(2, Math.min(12, p[0]))); return { kind, p, text: `crush ${p[0]} bits` }; }
  if (kind === 'tremolo') { cl(0, 0.5, 60); cl(1, 0.1, 1); return { kind, p, text: `tremolo ${p[0].toFixed(0)} Hz` }; }
  cl(0, 10, 3000);
  return { kind, p, text: `ring ${Math.round(p[0])} Hz` };
}
const tailOf = (fx: FxSpec[], noise?: NoiseSpec) => (noise ? 0.25 : 0) + fx.reduce((m, f) => m + (f.kind === 'echo' ? Math.min(2.5, f.p[0] * (1 + 8 * f.p[1])) : 0.05), 0);

/**
 * A new plan near this one: the same source and the same effects, with their settings moved by up to `amt`
 * (0 = nearly the same, 1 = far). Pitch, portion, effect settings, noise, path, reverb and fades all move a little.
 */
export function varyPlan(plan: Plan, amt: number, seed: number): Plan {
  return withSeed(seed, () => {
    const a = Math.max(0, Math.min(1, amt));
    const j = (w: number) => (R() * 2 - 1) * w * a;
    const mul = (w: number) => Math.exp(j(w));
    const semis = plan.semis + (R() * 2 - 1) * (0.3 + 11.7 * a);
    const rate = Math.pow(2, semis / 12);
    const total = plan.item.buf.duration;
    let span = plan.span;
    let off = plan.off;
    if (plan.sliced) {
      span = Math.max(0.01, Math.min(total, plan.span * mul(0.7)));
      off = Math.max(0, Math.min(total - span, plan.off + j(0.5) * total));
    } else span = total;
    const fx = plan.fx.map((f) => fixFx(f.kind, f.p.map((v) => v * mul(0.6))));
    const noise = plan.noise ? { ...plan.noise, p: plan.noise.p.map((v) => v * mul(0.4)), lvl: plan.noise.lvl + j(3) } : undefined;
    let curve: Float32Array;
    let dist = plan.dist;
    if (a > 0.5 && R() < a - 0.3) { const rt = route(plan.kind, plan.curve.length); const w = Math.max(...Array.from(plan.curve, Math.abs), 0.2); curve = rt.x.map((v) => v * w); dist = rt.u; }
    else { const o = j(0.3); curve = plan.curve.map((v) => Math.max(-1, Math.min(1, v + o))); }
    const dur = span / rate;
    return {
      ...plan, eid: `${plan.eid}·v`, parent: plan.eid, gen: plan.gen + 1, relation: 'mutation',
      semis, rate, span, off, dur, fx, noise, curve, dist,
      wet: Math.max(0, Math.min(1, plan.wet + j(0.3))),
      fadeIn: Math.min(dur / 2, plan.fadeIn * mul(0.5)), fadeOut: Math.min(dur / 2, plan.fadeOut * mul(0.5)),
      trem: plan.trem ? { hz: plan.trem.hz * mul(0.4), depth: plan.trem.depth } : undefined,
      tail: tailOf(fx, noise),
    };
  });
}

/** why two plans cannot be bridged, or null when they can: the same source sound, the same effects in the same order, the same noise kind */
export function bridgeProblem(a: Plan, b: Plan): string | null {
  if (a.item.buf !== b.item.buf && a.item.sourceId !== b.item.sourceId) return 'they come from different source sounds';
  if (a.item.buf.length !== b.item.buf.length) return 'one of them went through different processors';
  if (a.fx.map((f) => f.kind).join() !== b.fx.map((f) => f.kind).join()) return 'they have different effects';
  if ((a.noise?.kind ?? '') !== (b.noise?.kind ?? '')) return 'they have different noise treatments';
  if (a.sliced !== b.sliced) return 'one plays a portion, the other the whole sound';
  return null;
}

/** the plan at `u` (0 = a, 1 = b) on the way from one to the other */
export function bridgePlan(a: Plan, b: Plan, u: number): Plan {
  const L = (x: number, y: number) => x + (y - x) * u;
  const G = (x: number, y: number) => (x > 0 && y > 0 ? Math.exp(L(Math.log(x), Math.log(y))) : L(x, y));
  const arr = (x?: Float32Array, y?: Float32Array) => (x && y && x.length === y.length ? x.map((v, i) => L(v, y[i])) : u < 0.5 ? x : y);
  const semis = L(a.semis, b.semis);
  const rate = Math.pow(2, semis / 12);
  const span = L(a.span, b.span);
  const fx = a.fx.map((f, i) => fixFx(f.kind, f.p.map((v, k) => G(v, b.fx[i].p[k] ?? v))));
  const noise = a.noise && b.noise ? { ...(u < 0.5 ? a.noise : b.noise), p: a.noise.p.map((v, k) => L(v, b.noise!.p[k] ?? v)), lvl: L(a.noise.lvl, b.noise.lvl) } : a.noise;
  return {
    ...(u < 0.5 ? a : b), eid: `${a.eid}~${b.eid}@${u.toFixed(2)}`, parent: a.eid, relation: 'relative',
    item: a.item, semis, rate, span, off: L(a.off, b.off), dur: span / rate, sliced: a.sliced,
    fadeIn: L(a.fadeIn, b.fadeIn), fadeOut: L(a.fadeOut, b.fadeOut), level: L(a.level, b.level), bal: L(a.bal ?? 1, b.bal ?? 1), tamed: L(a.tamed, b.tamed),
    fx, noise, wet: L(a.wet, b.wet), curve: arr(a.curve, b.curve) ?? a.curve, dist: arr(a.dist, b.dist),
    depth: L(a.depth ?? 0, b.depth ?? 0) || undefined, depthDb: L(a.depthDb ?? 0, b.depthDb ?? 0), depthRev: L(a.depthRev ?? 0, b.depthRev ?? 0),
    trem: a.trem && b.trem ? { hz: G(a.trem.hz, b.trem.hz), depth: L(a.trem.depth, b.trem.depth) } : u < 0.5 ? a.trem : b.trem,
    tail: tailOf(fx, noise),
  };
}

/* ---------- capture, for the sound map: one Plan rendered offline, without and with its movement ---------- */

/** cuts the silence after the end of a rendered sound (the start is left as it is, so the attack is kept) */
function trimEnd(b: AudioBuffer, db = -60): AudioBuffer {
  const ch = Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
  let pk = 0;
  for (const d of ch) for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; }
  if (!(pk > 1e-7)) return b;
  const thr = pk * Math.pow(10, db / 20);
  let last = 0;
  for (const d of ch) for (let i = d.length - 1; i > last; i--) if (Math.abs(d[i]) > thr) { last = i; break; }
  const len = Math.min(b.length, last + 1 + Math.round(b.sampleRate * 0.02));
  if (len >= b.length) return b;
  const out = new AudioBuffer({ length: Math.max(1, len), numberOfChannels: b.numberOfChannels, sampleRate: b.sampleRate });
  ch.forEach((d, c) => {
    const x = d.slice(0, len);
    const f = Math.min(len, Math.round(b.sampleRate * 0.01));
    for (let i = 0; i < f; i++) x[len - 1 - i] *= i / f; // a 10 ms fade where it was cut
    out.copyToChannel(x, c);
  });
  return out;
}

/** a reverb impulse made from a seed, so a capture's space can be made again */
export function seededIr(ctx: BaseAudioContext, p: RevP, seed: number): AudioBuffer {
  return withSeed(seed, () => makeIr(ctx, p));
}

/**
 * Renders a plan offline. `moving: false` is the sound with its effects but without trajectory, distance, Doppler,
 * depth or reverb: the one that is analysed. `moving: true` is the sound as Clatter plays it, reverb included when a
 * reverb is given. The graph is built under `seed`, so noise treatments come out the same every time. Effect tails are
 * rendered, then the silence after the end is trimmed.
 */
export async function renderPlan(plan: Plan, seed: number, moving: boolean, rev: { p: RevP; ir: AudioBuffer } | null): Promise<AudioBuffer> {
  const sr = plan.item.buf.sampleRate;
  const p: Plan = moving ? plan : { ...plan, kind: 'fixed', curve: new Float32Array(128), dist: undefined, spc: undefined, depth: undefined, depthDb: undefined, depthRev: undefined, trem: undefined, wet: 0 };
  const useRev = moving && rev && (p.wet > 0 || (p.depthRev ?? 0) > 0) ? rev : null;
  const revT = useRev ? Math.min(14, useRev.p.time * 1.15) + useRev.p.pre / 1000 : 0;
  const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil((p.dur + p.tail + revT + 0.15) * sr)), sr);
  let wetIn: AudioNode;
  if (useRev) {
    const cv = oc.createConvolver();
    cv.buffer = useRev.ir;
    const eq = makeRevEq(oc, useRev.p, oc.destination);
    cv.connect(eq.input);
    wetIn = cv;
  } else {
    const none = oc.createGain();
    none.gain.value = 0;
    none.connect(oc.destination);
    wetIn = none;
  }
  withSeed(seed ^ 0x5bd1e995, () => playPlan(oc, p, 0, oc.destination, wetIn));
  return trimEnd(await oc.startRendering());
}

/** the plan as plain data (no audio), for the saved settings */
export function settingsOf(plan: Plan, rev: RevP | null, irSeed: number) {
  const arr = (a?: Float32Array) => (a ? Array.from(a, (v) => Math.round(v * 1e4) / 1e4) : null);
  return {
    source: { name: plan.item.name, id: plan.item.sourceId, family: plan.item.familyId ?? null },
    semis: plan.semis, rate: plan.rate, off: plan.off, span: plan.span, dur: plan.dur, sliced: plan.sliced,
    fadeIn: plan.fadeIn, fadeOut: plan.fadeOut, level: plan.level, tamed: plan.tamed, shape: arr(plan.shape),
    effects: plan.fx.map((f) => ({ kind: f.kind, p: [...f.p], text: f.text })),
    processors: [...plan.mods],
    noise: plan.noise ? { ...plan.noise, p: [...plan.noise.p], pat: [...plan.noise.pat] } : null,
    trajectory: { kind: plan.kind, curve: arr(plan.curve), dist: arr(plan.dist), spc: plan.spc ?? null, trem: plan.trem ?? null, depth: plan.depth ?? 0, depthDb: plan.depthDb ?? 0, depthRev: plan.depthRev ?? 0, wet: plan.wet },
    reverb: rev ? { ...rev, irSeed } : null,
    relation: plan.relation, gen: plan.gen,
  };
}
export type CaptureSettings = ReturnType<typeof settingsOf>;

/** the shape of the reverb: how long it lasts, how fast highs and lows die away, early reflections, and the tone of its return */
export interface RevP { time: number; pre: number; damp: number; bass: number; early: number; spread: number; lowCut: number; highCut: number; lowShelf: number; midF: number; midG: number; highShelf: number }
export const REV0: RevP = { time: 3, pre: 18, damp: 65, bass: 1, early: 35, spread: 100, lowCut: 140, highCut: 6500, lowShelf: 0, midF: 900, midG: 0, highShelf: -2 };
export const REV_PRESETS: [string, Partial<RevP>][] = [
  ['Warm hall', { time: 3.5, pre: 25, damp: 65, bass: 1.1, early: 30, lowCut: 120, highCut: 6000, lowShelf: 2, highShelf: -3 }],
  ['Dark room', { time: 1.2, pre: 8, damp: 85, bass: 1, early: 50, lowCut: 160, highCut: 3500, lowShelf: 1, highShelf: -6 }],
  ['Plate', { time: 2.2, pre: 4, damp: 35, bass: 0.8, early: 8, lowCut: 220, highCut: 9500, midF: 3000, midG: 1.5, highShelf: 0 }],
  ['Cavern', { time: 8, pre: 45, damp: 75, bass: 1.4, early: 20, lowCut: 90, highCut: 4500, lowShelf: 3, highShelf: -5 }],
  ['Cold glass', { time: 5, pre: 30, damp: 20, bass: 0.6, early: 25, lowCut: 300, highCut: 12000, midF: 2500, midG: 2, highShelf: 2 }],
];
export const revSig = (p: RevP) => [p.time, p.pre, p.damp, p.bass, p.early, p.spread].join('|');

export function makeIr(ctx: BaseAudioContext, p: RevP) {
  const sr = ctx.sampleRate;
  const pre = Math.floor((p.pre / 1000) * sr);
  const n = pre + Math.floor(sr * Math.min(14, p.time * 1.15));
  const ir = ctx.createBuffer(2, n, sr);
  // a different decay time for lows, mids and highs: highs die first, as in a real room
  const rtHi = Math.max(0.08, p.time * (1 - 0.92 * (p.damp / 100)));
  const rtMid = Math.max(0.1, p.time * (1 - 0.35 * (p.damp / 100)));
  const rtLo = Math.max(0.1, p.time * p.bass);
  const kLo = 1 - Math.exp((-2 * Math.PI * 380) / sr);
  const kMid = 1 - Math.exp((-2 * Math.PI * 3200) / sr);
  const chans: Float32Array[] = [ir.getChannelData(0), ir.getChannelData(1)];
  const earlyAmp = p.early / 100;
  for (let c = 0; c < 2; c++) {
    const d = chans[c];
    let l1 = 0;
    let l2 = 0;
    for (let i = 0; i < n - pre; i++) {
      const w = R() * 2 - 1;
      l1 += (w - l1) * kLo;
      l2 += (w - l2) * kMid;
      const t = i / sr;
      const lo = l1 * 7 * Math.exp((-6.908 * t) / rtLo);
      const mid = (l2 - l1) * 1.1 * Math.exp((-6.908 * t) / rtMid);
      const hi = (w - l2) * 0.45 * Math.exp((-6.908 * t) / rtHi);
      d[pre + i] = (lo + mid + hi) * (1 - Math.exp(-t / 0.014));
    }
    // early reflections: a handful of discrete echoes before the diffuse tail
    const taps = 14;
    for (let k = 0; k < taps; k++) {
      const tk = 0.003 + Math.pow(R(), 1.3) * 0.085;
      const idx = pre + Math.floor(tk * sr);
      const amp = (R() < 0.5 ? -1 : 1) * earlyAmp * 1.4 * Math.exp(-tk / 0.045) * (0.5 + R() * 0.5);
      if (idx + 2 < n) { d[idx] += amp; d[idx + 1] += amp * 0.6; d[idx + 2] += amp * 0.25; }
    }
  }
  // stereo spread: 0 collapses the tail to mono, 100 keeps the two sides independent
  const m = 1 - p.spread / 100;
  if (m > 0) for (let i = 0; i < n; i++) { const mono = (chans[0][i] + chans[1][i]) / 2; chans[0][i] += (mono - chans[0][i]) * m; chans[1][i] += (mono - chans[1][i]) * m; }
  return ir;
}

interface RevEq { nodes: BiquadFilterNode[]; input: AudioNode }
/** the tone of the reverb return: low cut, bass shelf, a mid band, treble shelf and a high cut, in series, into `dest` */
export function makeRevEq(ctx: BaseAudioContext, p: RevP, dest: AudioNode): RevEq {
  const mk = (type: BiquadFilterType) => { const f = ctx.createBiquadFilter(); f.type = type; return f; };
  const hp = mk('highpass');
  const ls = mk('lowshelf');
  const pk = mk('peaking');
  const hs = mk('highshelf');
  const lp = mk('lowpass');
  hp.connect(ls).connect(pk).connect(hs).connect(lp).connect(dest);
  const eq = { nodes: [hp, ls, pk, hs, lp], input: hp as AudioNode };
  setRevEq(eq, p, ctx);
  return eq;
}
function setRevEq(eq: RevEq, p: RevP, ctx: BaseAudioContext) {
  const [hp, ls, pk, hs, lp] = eq.nodes;
  const t = ctx.currentTime;
  hp.frequency.setTargetAtTime(p.lowCut, t, 0.03);
  hp.Q.value = 0.6;
  ls.frequency.value = 220;
  ls.gain.setTargetAtTime(p.lowShelf, t, 0.03);
  pk.frequency.setTargetAtTime(p.midF, t, 0.03);
  pk.Q.value = 0.9;
  pk.gain.setTargetAtTime(p.midG, t, 0.03);
  hs.frequency.value = 4200;
  hs.gain.setTargetAtTime(p.highShelf, t, 0.03);
  lp.frequency.setTargetAtTime(p.highCut, t, 0.03);
  lp.Q.value = 0.6;
}

/** constant-Q balancer: the whole mix is measured in half-octave bands (all the same Q, so every band is as wide, relatively, as the next)
 *  and a row of peaking filters pulls loud bands down and lifts weak ones toward an even spectrum, slowly, so the mix stays balanced as sounds come and go */
interface CqP { on: boolean; amt: number; max: number; tilt: number }
interface Cq { input: GainNode; filters: BiquadFilterNode[]; timer: number }
const CQ_F = Array.from({ length: 17 }, (_, k) => 40 * Math.pow(2, k / 2));
const CQ_Q = 2.9;
function makeBalancer(ctx: BaseAudioContext, dest: AudioNode, get: () => CqP): Cq {
  const input = ctx.createGain();
  const an = ctx.createAnalyser();
  an.fftSize = 8192;
  an.smoothingTimeConstant = 0;
  input.connect(an);
  const filters = CQ_F.map((f) => { const b = ctx.createBiquadFilter(); b.type = 'peaking'; b.frequency.value = f; b.Q.value = CQ_Q; b.gain.value = 0; return b; });
  let prev: AudioNode = input;
  filters.forEach((f) => { prev.connect(f); prev = f; });
  prev.connect(dest);
  const spec = new Float32Array(an.frequencyBinCount);
  const lev = new Float32Array(CQ_F.length).fill(-200);
  const hz = ctx.sampleRate / an.fftSize;
  const timer = window.setInterval(() => {
    const g = get();
    const t = ctx.currentTime;
    if (!g.on || g.amt <= 0) { filters.forEach((f) => f.gain.setTargetAtTime(0, t, 0.2)); return; }
    an.getFloatFrequencyData(spec);
    CQ_F.forEach((f, k) => {
      const i0 = Math.max(1, Math.ceil(f / Math.pow(2, 0.25) / hz));
      const i1 = Math.min(spec.length - 1, Math.max(i0, Math.floor(f * Math.pow(2, 0.25) / hz)));
      let s = 0;
      for (let i = i0; i <= i1; i++) s += Math.pow(10, spec[i] / 10);
      const db = 10 * Math.log10(s / (i1 - i0 + 1) + 1e-12);
      lev[k] = lev[k] < -150 ? db : lev[k] + (db - lev[k]) * 0.08;
    });
    const oct = CQ_F.map((f) => Math.log2(f / 1000));
    const act = CQ_F.map((_, k) => lev[k] > -95);
    const n = act.filter(Boolean).length;
    if (n < 3) { filters.forEach((f) => f.gain.setTargetAtTime(0, t, 0.3)); return; }
    let ref = 0;
    CQ_F.forEach((_, k) => { if (act[k]) ref += lev[k] - g.tilt * oct[k]; });
    ref /= n;
    const gains = CQ_F.map((_, k) => (act[k] ? 0.7 * g.amt * Math.max(-g.max, Math.min(g.max, ref + g.tilt * oct[k] - lev[k])) : 0));
    const mean = gains.reduce((a, b) => a + b, 0) / n; // keep the overall loudness where it was
    gains.forEach((v, k) => filters[k].gain.setTargetAtTime(act[k] ? v - mean : 0, t, 0.25));
  }, 100);
  return { input, filters, timer };
}

/** master band-pass over everything Clatter makes (sounds and reverb): two high-pass and two low-pass stages, 24 dB per octave each side */
interface Band { input: AudioNode; nodes: BiquadFilterNode[] }
interface BandP { on: boolean; f: number; w: number }
function makeBand(ctx: BaseAudioContext, dest: AudioNode, p: BandP): Band {
  const input = ctx.createGain();
  const mk = (type: BiquadFilterType) => { const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = 0.707; return f; };
  const nodes = [mk('highpass'), mk('highpass'), mk('lowpass'), mk('lowpass')];
  input.connect(nodes[0]).connect(nodes[1]).connect(nodes[2]).connect(nodes[3]).connect(dest);
  const b = { input, nodes };
  setBand(b, p, ctx, true);
  return b;
}
function setBand(b: Band, p: BandP, ctx: BaseAudioContext, now = false) {
  const lo = p.on ? p.f / Math.pow(2, p.w / 2) : 10;
  const hi = p.on ? Math.min(ctx.sampleRate * 0.45, p.f * Math.pow(2, p.w / 2)) : Math.min(ctx.sampleRate * 0.45, 22000);
  const t = ctx.currentTime;
  b.nodes.forEach((n, i) => { const v = i < 2 ? lo : hi; if (now) n.frequency.value = v; else n.frequency.setTargetAtTime(v, t, 0.03); });
}

// ---- every Transform processor can be drawn at random, with random settings, and baked into the sound before it plays
const UNIQUE: ModuleDef[] = [...new Map(MODULES.map((m) => [m.id, m])).values()].filter((m) => !m.id.startsWith('cdp-'));
const TAB_LABEL = (t: PaletteTab) => TABS.find((x) => x.id === t)?.label ?? t;
const MOD_TABS = [...new Set(UNIQUE.map((m) => m.tab))];
const DEFAULT_TABS: Record<string, boolean> = Object.fromEntries(MOD_TABS.map((t) => [t, t !== 'generate' && t !== 'modules' && t !== 'grm']));

function randomValues(def: ModuleDef, wild: number, pickSound: () => string): Values {
  const v: Values = {};
  for (const p of def.params) {
    if (p.kind === 'num') {
      const lo = p.def - (p.def - p.min) * wild;
      const hi = p.def + (p.max - p.def) * wild;
      const x = lo + R() * (hi - lo);
      const st = p.step > 0 ? Math.round(x / p.step) * p.step : x;
      v[p.id] = Math.max(p.min, Math.min(p.max, Number(st.toFixed(6))));
    } else if (p.kind === 'sel') v[p.id] = p.options[Math.floor(R() * p.options.length)].value;
    else if (p.kind === 'sound') v[p.id] = pickSound();
    else v[p.id] = p.def;
  }
  return steadySoundMagic(def, v);
}

function trajectory(kind: Traj, n: number): Float32Array {
  const o = new Float32Array(n);
  const r = R;
  const ph = r() * Math.PI * 2;
  const fixed = r() * 2 - 1;
  let w = r() * 2 - 1;
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    o[i] =
      kind === 'LR' ? -1 + 2 * u
      : kind === 'RL' ? 1 - 2 * u
      : kind === 'swing' ? Math.sin(ph + u * Math.PI * (1 + Math.floor(r() * 0)) * 2)
      : kind === 'circle' ? Math.sin(ph + u * Math.PI * 4)
      : kind === 'fixed' ? fixed
      : (w = Math.max(-1, Math.min(1, w + (r() * 2 - 1) * 0.25)));
  }
  return o;
}

/** where a 'current' path is read: the shared noise, the current's time at the start, how far it moves while the sound lasts, and the sound's lane */
interface CurrentAt { n: Noise; t: number; sweep: number; lane: number }

/** a path in the horizontal plane: x is the side (-1 left to 1 right), u the distance (0 near, 1 far) */
function route(kind: Traj, n: number, cur?: CurrentAt): { x: Float32Array; u: Float32Array } {
  if (kind === 'current') {
    // without a shared current (a variation of a sound), a current of its own, seeded from the sound's random draws
    const c = cur ?? { n: makeNoise(1 + Math.floor(R() * 2 ** 30)), t: R() * 100, sweep: 0.5, lane: 0 };
    return currentPath(c.n, c.t, c.sweep, c.lane, n);
  }
  if (kind === 'LR' || kind === 'RL' || kind === 'swing' || kind === 'circle' || kind === 'walk' || kind === 'fixed') return { x: trajectory(kind, n), u: new Float32Array(n).fill(0.3) };
  const x = new Float32Array(n);
  const u = new Float32Array(n);
  const ph = R() * Math.PI * 2;
  const side = R() < 0.5 ? -1 : 1;
  const off = (R() * 2 - 1) * 0.25;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    if (kind === 'approach') { x[i] = off; u[i] = 1 - t; }
    else if (kind === 'recede') { x[i] = off; u[i] = t; }
    else if (kind === 'diagIn1') { x[i] = -1 + 2 * t; u[i] = 1 - t; }
    else if (kind === 'diagIn2') { x[i] = 1 - 2 * t; u[i] = 1 - t; }
    else if (kind === 'diagOut1') { x[i] = -1 + 2 * t; u[i] = t; }
    else if (kind === 'diagOut2') { x[i] = 1 - 2 * t; u[i] = t; }
    else if (kind === 'passClose') { x[i] = side * (-1 + 2 * t); u[i] = Math.pow(Math.abs(2 * t - 1), 0.8); }
    else if (kind === 'spiralIn') { x[i] = (1 - 0.85 * t) * Math.sin(ph + t * Math.PI * 5); u[i] = 1 - t; }
    else if (kind === 'spiralOut') { x[i] = (0.15 + 0.85 * t) * Math.sin(ph + t * Math.PI * 5); u[i] = t; }
    else if (kind === 'journey') { x[i] = side * (0.15 + 0.8 * t); u[i] = 1 - Math.pow(1 - t, 1.8); }
    else if (kind === 'zigIn') { x[i] = 0.9 * Math.sin(ph + t * Math.PI * 6); u[i] = 1 - t; }
    else if (kind === 'weave') { x[i] = 0.9 * Math.sin(ph + t * Math.PI * 6); u[i] = t; }
    else { const a = ph + t * Math.PI * 3; x[i] = Math.sin(a); u[i] = 0.5 + 0.5 * Math.cos(a); }
  }
  return { x, u };
}

/** from a path to what is heard: the Doppler shift (up while it comes towards you, down while it leaves), and the level, brightness and reverb that go with distance */
function spatialCurves(pan: Float32Array, dist: Float32Array, dur: number, dopSt: number, amt: number) {
  const n = pan.length;
  const rr = new Float32Array(n);
  for (let i = 0; i < n; i++) rr[i] = Math.hypot(pan[i] * 6, 1 + dist[i] * 11);
  const dt = Math.max(0.02, dur) / (n - 1);
  const v = new Float32Array(n);
  let vmax = 0;
  for (let i = 0; i < n; i++) {
    const a = rr[Math.max(0, i - 1)];
    const b = rr[Math.min(n - 1, i + 1)];
    v[i] = -(b - a) / ((i === 0 || i === n - 1 ? 1 : 2) * dt);
    vmax = Math.max(vmax, Math.abs(v[i]));
  }
  const REF = 4.3;
  const semis = new Float32Array(n);
  const gain = new Float32Array(n);
  const lp = new Float32Array(n);
  const wm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    semis[i] = vmax > 1e-6 ? dopSt * Math.max(-1, Math.min(1, v[i] / vmax)) : 0;
    gain[i] = Math.max(0.2, Math.min(2.2, Math.pow(REF / rr[i], amt)));
    lp[i] = Math.max(1200, Math.min(20000, 20000 * Math.pow(Math.min(1, REF / rr[i]), amt * 2.2)));
    wm[i] = Math.pow(Math.max(0.4, Math.min(2.2, rr[i] / REF)), amt);
  }
  return { semis, gain, lp, wm };
}

export function ClatterView() {
  const setView = useApp((s) => s.setView);
  const [banks, setBanks] = useState<{ P: Item[]; Q: Item[] }>({ P: [], Q: [] });
  /* binaural, for headphones: sounds are placed around the head; "around" lets some of them be behind and above or below */
  const [binOn, setBinOn] = useState(false);
  const [binAround, setBinAround] = useState(60);
  /* grid: a Euclidean rhythm (hits spread evenly over steps) that a share of the sounds lands on, that makes sounds on it louder, and that can gate the output */
  const [gridOn, setGridOn] = useState(false);
  const [gridHits, setGridHits] = useState(3);
  const [gridSteps, setGridSteps] = useState(8);
  const [gridRot, setGridRot] = useState(0);
  const [gridMs, setGridMs] = useState(125);
  const [grid2, setGrid2] = useState(false);
  const [gridHits2, setGridHits2] = useState(5);
  const [gridSteps2, setGridSteps2] = useState(12);
  const [gridRot2, setGridRot2] = useState(0);
  const [gridSnap, setGridSnap] = useState(30);
  const [gridAccent, setGridAccent] = useState(0);
  const [gridGate, setGridGate] = useState(0);
  const [gridSmooth, setGridSmooth] = useState(20);
  const grid = useRef({ on: gridOn, k: gridHits, n: gridSteps, rot: gridRot, ms: gridMs, two: grid2, k2: gridHits2, n2: gridSteps2, rot2: gridRot2, snap: gridSnap, accent: gridAccent, gate: gridGate, smooth: gridSmooth });
  grid.current = { on: gridOn, k: gridHits, n: gridSteps, rot: gridRot, ms: gridMs, two: grid2, k2: gridHits2, n2: gridSteps2, rot2: gridRot2, snap: gridSnap, accent: gridAccent, gate: gridGate, smooth: gridSmooth };
  /** when step 0 was, in the audio clock; null until the grid is first used after a stop */
  const gridT0 = useRef<number | null>(null);
  const gateG = useRef<GainNode | null>(null);
  const gridHit = (i: number) => {
    const g = grid.current;
    const one = (k: number, n: number, rot: number) => { const kk = Math.min(k, n); return kk > 0 && ((((i + rot) * kk) % n) + n) % n < kk; };
    return one(g.k, g.n, g.rot) || (g.two && one(g.k2, g.n2, g.rot2));
  };
  const gridStart = (now: number) => { if (gridT0.current === null) gridT0.current = now; return gridT0.current; };
  /** the first hit at or after t, and whether t itself is on a hit (within 20 ms) */
  const gridNext = (t: number): { at: number | null; on: boolean } => {
    const s = grid.current.ms / 1000;
    const o = gridStart(t);
    const near = Math.round((t - o) / s);
    const on = Math.abs(o + near * s - t) < 0.02 && gridHit(near);
    const first = Math.ceil((t - o) / s - 1e-6);
    for (let j = 0; j < 600; j++) if (gridHit(first + j)) return { at: o + (first + j) * s, on };
    return { at: null, on };
  };
  /* furnace: everything goes together through one distortion and feedback chain; Amount says how much of it is heard */
  const [furOn, setFurOn] = useState(false);
  const [furAmt, setFurAmt] = useState(40);
  const [furDrive, setFurDrive] = useState(50);
  const [furFb, setFurFb] = useState(35);
  const [furMotion, setFurMotion] = useState(40);
  const [furCuts, setFurCuts] = useState(10);
  const [furDb, setFurDb] = useState(0);
  const [furDyn, setFurDyn] = useState(60);
  const [furKinds, setFurKinds] = useState<Record<string, boolean>>(() => Object.fromEntries(BURNERS.map((b) => [b[0], true])));
  const fur = useRef({ on: furOn, amt: furAmt, drive: furDrive, fb: furFb, motion: furMotion, cuts: furCuts, db: furDb, dyn: furDyn, kinds: furKinds });
  fur.current = { on: furOn, amt: furAmt, drive: furDrive, fb: furFb, motion: furMotion, cuts: furCuts, db: furDb, dyn: furDyn, kinds: furKinds };
  const furSent = useRef('');
  const furnace = useRef<{ fin: GainNode; dry: GainNode; wet: GainNode; node: AudioWorkletNode | null } | null>(null);
  /** sets how much of the furnace is heard, and its settings */
  const applyFur = () => {
    const fz = furnace.current;
    if (!fz) return;
    const f = fur.current;
    const a = f.on ? f.amt / 100 : 0;
    const t = fz.fin.context.currentTime;
    // equal power, so the level does not dip half way
    fz.dry.gain.setTargetAtTime(Math.cos((a * Math.PI) / 2), t, 0.03);
    fz.wet.gain.setTargetAtTime(Math.sin((a * Math.PI) / 2) * Math.pow(10, f.db / 20), t, 0.03);
    if (!fz.node) return;
    fz.node.port.postMessage({ on: a > 0, drive: f.drive / 100, fb: f.fb / 100, speed: f.motion / 100, cuts: f.cuts / 100, dyn: f.dyn / 100 });
    // the choice of burners is only sent when it changes: sending it makes the furnace choose again
    const allow = BURNERS.map((b) => f.kinds[b[0]] !== false);
    if (furSent.current !== allow.join()) { furSent.current = allow.join(); fz.node.port.postMessage({ allow }); }
  };
  /** the furnace sits after the band filter (so the reverb passes it too) and before the balancer and the output level */
  const makeFurnace = (ctx: AudioContext, to: AudioNode) => {
    const fin = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    wet.gain.value = 0;
    fin.connect(dry).connect(to);
    wet.connect(to);
    const fz: NonNullable<typeof furnace.current> = { fin, dry, wet, node: null };
    furnace.current = fz;
    void (async () => {
      try {
        if (!furLoaded.has(ctx)) { await ctx.audioWorklet.addModule('/furnace-worklet.js?v=2'); furLoaded.add(ctx); }
        if (furnace.current !== fz) return; // stopped in the meantime
        const node = new AudioWorkletNode(ctx, 'furnace2', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
        fin.connect(node).connect(wet);
        fz.node = node;
        furSent.current = '';
        applyFur();
      } catch { setMsg({ text: 'the furnace could not be loaded: Clatter plays without it', error: true }); }
    })();
    applyFur();
    return fin;
  };
  useEffect(applyFur, [furOn, furAmt, furDrive, furFb, furMotion, furCuts, furDb, furDyn, furKinds]); // eslint-disable-line react-hooks/exhaustive-deps
  const [scenes, setScenes] = useState<Scene[]>([{ name: 'scene 1', banks: { P: [], Q: [] }, preset: '' }]);
  const [sceneIdx, setSceneIdx] = useState(0);
  /** other scenes that sound together with the one shown: their banks join its banks */
  const [also, setAlso] = useState<number[]>([]);
  /** mixed: one stream of sounds drawn from all of them; apart: each scene triggers on its own, with its own preset */
  const [alsoHow, setAlsoHow] = useState<'mixed' | 'apart'>('apart');
  const playBanks = useMemo(() => {
    const more = alsoHow === 'mixed' ? also.filter((j) => j !== sceneIdx && scenes[j]) : [];
    if (!more.length) return banks;
    return { P: [...banks.P, ...more.flatMap((j) => scenes[j].banks.P)], Q: [...banks.Q, ...more.flatMap((j) => scenes[j].banks.Q)] };
  }, [banks, scenes, sceneIdx, also, alsoHow]);
  const [loading, setLoading] = useState<string | null>(null);
  const [mix, setMix] = useState(50); // share of triggers drawn from Q when both banks hold sounds
  const [rate, setRate] = useState(4);
  const [loose, setLoose] = useState(60);
  const [maxVoices, setMaxVoices] = useState(24);
  const [pitch, setPitch] = useState(12);
  const [pitchOn, setPitchOn] = useState(true);
  const [trajOn, setTrajOn] = useState<Record<Traj, boolean>>(() => Object.fromEntries(TRAJ.map((t) => [t[0], true])) as Record<Traj, boolean>);
  const [noisePct, setNoisePct] = useState(0);
  const [outDb, setOutDb] = useState(0);
  const outG = useRef<GainNode | null>(null);
  const [intrPct, setIntrPct] = useState(0);
  const [intrCut, setIntrCut] = useState(100);
  const [intrBack, setIntrBack] = useState(true);
  const act = useRef<{ duck: GainNode; src: AudioBufferSourceNode; end: number; born?: number; endingAt?: number; ring?: Ring | null; place?: number; panAt?: (t: number) => number; /** bank P or Q of the scene shown, or a scene sounding apart */ layer?: 'P' | 'Q' | 'apart' }[]>([]);
  /* depth cycle: the sounding voices take turns from front to back */
  const [cycOn, setCycOn] = useState(false);
  const [cycHow, setCycHow] = useState<'clock' | 'sound'>('clock');
  const [cycSecs, setCycSecs] = useState(2);
  const [cycGlide, setCycGlide] = useState(0.6);
  const [cycFar, setCycFar] = useState(70);
  const [cycBack, setCycBack] = useState(false);
  const [cycStr, setCycStr] = useState(60);
  const [cycDop, setCycDop] = useState(30);
  const [cycRev, setCycRev] = useState(30);
  const [cycObj, setCycObj] = useState(0);
  const [cycObjDb, setCycObjDb] = useState(0);
  const cyc = useRef({ on: cycOn, how: cycHow, glide: cycGlide, far: cycFar, back: cycBack, str: cycStr, dop: cycDop, rev: cycRev, obj: cycObj, objDb: cycObjDb });
  cyc.current = { on: cycOn, how: cycHow, glide: cycGlide, far: cycFar, back: cycBack, str: cycStr, dop: cycDop, rev: cycRev, obj: cycObj, objDb: cycObjDb };
  /** a generated sound that travels from the back to the front along with the voice that steps forward, and arrives with it */
  const transit = (ctx: AudioContext, now: number, panAt: number) => {
    const c = cyc.current;
    if (voices.current >= L.current.maxVoices + 2) return; // the object may go a little over the voice limit, or a full texture would never get one
    const all = useCaptures.getState().captures;
    const pool = all.some((x) => x.kept) ? all.filter((x) => x.kept) : all;
    if (!pool.length) return;
    const buf = pool[Math.floor(Math.random() * pool.length)].buffer;
    const k = c.str / 100;
    const far = c.far / 100;
    const G = Math.max(0.12, c.glide * (1 - 0.6 * k));
    // the object comes forward during the move and goes on sounding at the front after the arrival;
    // a short one is placed so that most of it sounds at the front
    const len = Math.min(buf.duration, G + 1.5);
    const t0 = now + Math.max(0, Math.min(G - 0.05, G - len * 0.35));
    const arrive = Math.max(t0 + 0.05, now + G);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const env = ctx.createGain();
    const lvl = Math.pow(10, c.objDb / 20);
    const fIn = Math.min(0.01, len / 4);
    const fOut = Math.max(0.02, Math.min(0.5, len * 0.3));
    env.gain.value = 0;
    env.gain.setValueAtTime(0, t0);
    env.gain.linearRampToValueAtTime(lvl, t0 + fIn);
    env.gain.setValueAtTime(lvl, t0 + Math.max(fIn, len - fOut));
    env.gain.linearRampToValueAtTime(0, t0 + len);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.5;
    const top = Math.min(ctx.sampleRate * 0.45, 20000);
    lp.frequency.setValueAtTime(Math.max(200, top * Math.pow(0.12 - 0.08 * k, far)), t0);
    lp.frequency.exponentialRampToValueAtTime(top, arrive);
    const near = ctx.createGain();
    near.gain.setValueAtTime(Math.max(0.001, Math.pow(10, (-(20 + 16 * k) * far) / 20)), t0);
    near.gain.exponentialRampToValueAtTime(1, arrive);
    let pan: AudioNode;
    if (L.current.binOn) {
      const hr = makeHrtf(ctx);
      const q = binPos({ path: 'front' }, panAt, 0);
      hr.positionX.value = q[0];
      hr.positionY.value = q[1];
      hr.positionZ.value = q[2];
      pan = hr;
    } else {
      const st = ctx.createStereoPanner();
      st.pan.value = Math.max(-1, Math.min(1, panAt));
      pan = st;
    }
    const send = ctx.createGain();
    send.gain.setValueAtTime(0.3 * (c.rev / 100), t0);
    send.gain.linearRampToValueAtTime(0.03, arrive);
    src.connect(env).connect(lp).connect(near).connect(pan);
    pan.connect(getBand(ctx).input);
    pan.connect(send).connect(getReverb(ctx));
    voices.current++;
    live.current.add(src);
    src.onended = () => {
      voices.current--;
      live.current.delete(src);
      window.setTimeout(() => { for (const n of [src, env, lp, near, pan, send]) n.disconnect(); }, 200);
    };
    src.start(t0, 0, len);
    setLast(`depth cycle · a sound object came forward (${len.toFixed(2)} s)`);
  };
  /** gives every sounding voice its place again. turn: the farthest comes to the front and the others go one step back (or the other way round);
   *  without it the places are only spread again, which is what a new sound at the front needs to push the others back */
  const cycle = (now: number, turn: boolean, ctx?: AudioContext) => {
    const c = cyc.current;
    const vs = act.current.filter((a) => a.ring && a.end > now + 0.15).sort((a, b) => (a.place ?? 0) - (b.place ?? 0));
    const n = vs.length;
    if (n < 2) return;
    vs.forEach((v, i) => {
      const step = !turn ? i : c.back ? (i === 0 ? n - 1 : i - 1) : (i === n - 1 ? 0 : i + 1);
      v.place = step / (n - 1);
      // with strength the steps are uneven: the front one stands alone, the others gather at the back
      const k = c.str / 100;
      if (v.ring) setRing(v.ring, Math.pow(v.place, 1 / (1 + 2 * k)) * (c.far / 100), now, c.glide, k, c.dop, c.rev / 100);
      if (step === 0 && turn && ctx && c.obj > 0 && Math.random() * 100 < c.obj) transit(ctx, now, v.panAt ? v.panAt(now) : 0);
    });
  };
  const cycleRef = useRef(cycle);
  cycleRef.current = cycle;
  const [noiseAmt, setNoiseAmt] = useState(70);
  const [noiseDb, setNoiseDb] = useState(-6);
  const [noiseMix, setNoiseMix] = useState(80);
  const [noiseLo, setNoiseLo] = useState(60);
  const [noiseHi, setNoiseHi] = useState(9000);
  const [noiseSpeed, setNoiseSpeed] = useState(1);
  const [noiseOn, setNoiseOn] = useState<Record<NoiseKind, boolean>>({ wall: true, cut: true, scrape: true, howl: true, static: true, ring: true, fold: true, comb: true, squeal: true, ride: true, hum: true, motor: true, hiss: true, clicks: true, plugin: true, plugout: true, wiggle: true, touch: true, brake: true });
  const [balance, setBalance] = useState(true);
  const [journeyFx, setJourneyFx] = useState(40);
  const [journeyLink, setJourneyLink] = useState(true);
  const [tremDepth, setTremDepth] = useState(75);
  const [dopSt, setDopSt] = useState(2.5);
  const [distAmt, setDistAmt] = useState(60);
  const [width, setWidth] = useState(100);
  const [revMin, setRevMin] = useState(0);
  const [revMax, setRevMax] = useState(70);
  const [rev, setRevState] = useState<RevP>(REV0);
  const setRev = (k: Partial<RevP>) => setRevState((r) => ({ ...r, ...k }));
  const sounds = useApp((st) => st.sounds);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const selection = useApp((st) => st.selection);
  const [vCat, setVCat] = useState('');
  const [vRole, setVRole] = useState('');
  const [filter, setFilter] = useState('');
  const [slice, setSlice] = useState(true);
  const [sliceMin, setSliceMin] = useState(60);
  const [sliceMax, setSliceMax] = useState(600);
  /** duration character: the portion is drawn from three regions (fragment, gesture, development) in chosen shares; off = the old even draw between the two limits */
  const [durOn, setDurOn] = useState(false);
  const [durFrag, setDurFrag] = useState(40);
  const [durGest, setDurGest] = useState(40);
  const [durDev, setDurDev] = useState(20);
  const [durSpread, setDurSpread] = useState(100);
  const [durBias, setDurBias] = useState(0);
  /* sound objects: a trigger is the entrance of a whole object (attack, continuation, ending) that takes over place, direction, register and energy
     from the one before; runs of continuation are broken on purpose by a deviation, a return, a contrast or a reset. Off = isolated triggers, as before */
  const [objOn, setObjOn] = useState(false);
  const [objRate, setObjRate] = useState(12);
  const [objPol, setObjPol] = useState<'overlap' | 'wait' | 'interrupt'>('overlap');
  const [objLife, setObjLife] = useState(true);
  const [objEnd, setObjEnd] = useState<Ending | 'any'>('natural');
  const [objRun, setObjRun] = useState(4);
  const [objW, setObjW] = useState({ deviate: 40, ret: 25, contrast: 25, reset: 10 });
  const [objInh, setObjInh] = useState({ pos: true, dir: true, dist: true, reg: true, energy: true });
  const [objMove, setObjMove] = useState(40);
  const [objEdits, setObjEdits] = useState<Record<string, [number, number]>>({});
  const [objLog, setObjLog] = useState<string[]>([]);
  const [objPick, setObjPick] = useState('');
  const objS = useRef({ on: objOn, pol: objPol, life: objLife, end: objEnd, run: objRun, w: objW, inh: objInh, move: objMove, edits: objEdits });
  objS.current = { on: objOn, pol: objPol, life: objLife, end: objEnd, run: objRun, w: objW, inh: objInh, move: objMove, edits: objEdits };
  /** continuity: what happens to the sounds already playing when a new one enters; off = as before (sounds play out, a new one is dropped at the voice limit) */
  const [contOn, setContOn] = useState(false);
  const [cont, setCont] = useState(50);
  /** when the sounding field ends, in performance.now() time (for continuity above 50) */
  const fieldEnd = useRef(0);
  const [fadeOn, setFadeOn] = useState(false);
  const [mode, setMode] = useState<'independent' | 'memory' | 'metastable'>('independent');
  // Metastable: how close the network is to tipping, how much one change sets off others, how hard each heard sound pushes (0..100)
  const [tension, setTension] = useState(50);
  const [coupling, setCoupling] = useState(50);
  const [germ, setGerm] = useState(30);
  // Slow reading (in Metastable): a triggered sound may be read slowly with grains, so it lasts much longer
  const [slowOn, setSlowOn] = useState(false);
  const [slowChance, setSlowChance] = useState(100);
  const [readSpeed, setReadSpeed] = useState(SPEED_DEFAULT);
  /** change points added or removed by hand, per source: kept in the session */
  const [handPts, setHandPts] = useState<Record<string, HandPts>>({});
  /** how fast a crossing goes, and the longest wait at an edge before it crosses anyway (WAIT_NEVER = never) */
  const [crossSpeed, setCrossSpeed] = useState(CROSS_DEFAULT);
  const [maxWait, setMaxWait] = useState(45);
  /** the share of slow readings that drop in pitch like slowed tape; the others keep the file's own pitch */
  const [dropPct, setDropPct] = useState(0);
  const [speedWander, setSpeedWander] = useState(0);
  /* Weather: one shared, slowly moving noise behind density, loudness, closeness and length */
  const [weather, setWeather] = useState<WeatherKind>('off');
  const [together, setTogether] = useState(70);
  const [kinship, setKinship] = useState(0);
  /* Tame processed sounds */
  const [squashOn, setSquashOn] = useState(true);
  const [squash, setSquash] = useState(60);
  /** Plain: the files as they are: no transposition, Doppler, effects, processing, noise or tremolo (position, distance and reverb stay) */
  const [plain, setPlain] = useState(false);
  const [weatherSeed, setWeatherSeed] = useState(() => 1 + Math.floor(Math.random() * 2 ** 30));
  // the three high-level controls: 50 leaves the detailed settings exactly as they are, less narrows them, more widens them
  const [depthOn, setDepthOn] = useState(true);
  const [depth, setDepth] = useState(60);
  const [depthFx, setDepthFx] = useState(false);
  const [depthDb, setDepthDb] = useState(9);
  const [depthRev, setDepthRev] = useState(15);
  const [vary, setVary] = useState(50);
  const [ident, setIdent] = useState(50);
  const [recur, setRecur] = useState(50);
  const [recProb, setRecProb] = useState(60);
  const [recMin, setRecMin] = useState(4);
  const [recMax, setRecMax] = useState(12);
  const [recDepth, setRecDepth] = useState(1);
  const [recPending, setRecPending] = useState(8);
  const [wEcho, setWEcho] = useState(40);
  const [wMut, setWMut] = useState(40);
  const [wRel, setWRel] = useState(20);
  const [famName, setFamName] = useState('');
  const [famOnly, setFamOnly] = useState('');
  const [bandOn, setBandOn] = useState(false);
  const [cqOn, setCqOn] = useState(false);
  const [cqAmt, setCqAmt] = useState(0.7);
  const [cqMax, setCqMax] = useState(9);
  const [cqTilt, setCqTilt] = useState(0);
  const [bandF, setBandF] = useState(1200);
  const [bandW, setBandW] = useState(3);
  const [fadeMin, setFadeMin] = useState(5);
  const [fadeMax, setFadeMax] = useState(120);
  const [fxOn, setFxOn] = useState<Record<Fx, boolean>>({ lowpass: true, highpass: true, bandpass: true, echo: true, distort: true, crush: true, tremolo: true, ring: true });
  const [fxChance, setFxChance] = useState(50);
  const [fxMax, setFxMax] = useState(3);
  const [tameOn, setTameOn] = useState(false);
  const [tameChance, setTameChance] = useState(50);
  const [tameMin, setTameMin] = useState(3);
  const [tameMax, setTameMax] = useState(18);
  const [presets, setPresets] = useState<{ name: string; at: number; s: Record<string, unknown>; /** the sounds that were in the banks when it was stored */ banks?: { P: BankRef[]; Q: BankRef[] }; /** the chain of Clatter's FX channel */ fx?: ModuleInstance[] }[]>(() => {
    try { const a = JSON.parse(localStorage.getItem('unpoint.clatter.presets') ?? '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
  });
  const [presetName, setPresetName] = useState('');
  /** the preset last loaded or stored, shown in the preset box */
  const [evCount, setEvCount] = useState(0);
  const [exportMode, setExportMode] = useState<'each' | 'tracks'>('each');
  const [maxTracks, setMaxTracks] = useState(16);
  const [bits, setBits] = useState<16 | 24 | 32>(24);
  const [withReverb, setWithReverb] = useState(true);
  const [exporting, setExporting] = useState<string | null>(null);
  const [modChance, setModChance] = useState(40);
  const [modMax, setModMax] = useState(2);
  const [modWild, setModWild] = useState(50);
  const [modSecs, setModSecs] = useState(3);
  const [modTabs, setModTabs] = useState<Record<string, boolean>>(DEFAULT_TABS);
  /** single processors switched off inside a group that is on (by module id) */
  const [modOff, setModOff] = useState<Record<string, boolean>>({});
  /** the group whose processors are shown for choosing (interface only) */
  const [modOpen, setModOpen] = useState<PaletteTab | null>(null);
  const [norm, setNorm] = useState<Norm>('loud');
  const [target, setTarget] = useState(-18);
  const [running, setRunning] = useState(false);
  // the gate: every hit opens the output for a little over half a step, between hits it is turned down by the gate amount
  useEffect(() => {
    if (!running || !gridOn || gridGate <= 0) return;
    let step: number | null = null;
    const id = window.setInterval(() => {
      const gg = gateG.current;
      const ctx = engine.context;
      if (!gg || !ctx) return;
      const g = grid.current;
      const s = g.ms / 1000;
      const o = gridStart(ctx.currentTime);
      if (step === null) step = Math.ceil((ctx.currentTime - o) / s);
      const floor = 1 - g.gate / 100;
      const tau = 0.002 + (g.smooth / 100) * s * 0.3;
      while (o + step * s < ctx.currentTime + 0.3) {
        const ts = Math.max(ctx.currentTime, o + step * s);
        if (gridHit(step)) { gg.gain.setTargetAtTime(1, ts, tau); gg.gain.setTargetAtTime(floor, ts + s * 0.6, tau); }
        else gg.gain.setTargetAtTime(floor, ts, tau);
        step++;
      }
    }, 50);
    return () => {
      window.clearInterval(id);
      const gg = gateG.current;
      if (gg) { const t = gg.context.currentTime; gg.gain.cancelScheduledValues(t); gg.gain.setTargetAtTime(1, t, 0.02); }
    };
  }, [running, gridOn, gridGate > 0, gridMs]); // eslint-disable-line react-hooks/exhaustive-deps
  // a new step length starts the pattern again from its first step
  useEffect(() => { gridT0.current = null; }, [gridMs]);
  const [recording, setRecording] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [trimDb, setTrimDb] = useState(-50);
  const [last, setLast] = useState('');
  const rec = useRef<TapRecorder | null>(null);
  const voices = useRef(0);
  const live = useRef(new Set<AudioBufferSourceNode>());
  const evSeq = useRef(0);
  const scoreStop = useRef<(() => void) | null>(null);
  const textStop = useRef<(() => void) | null>(null);
  const jTimers = useRef<number[]>([]);
  /** what Memory mode remembers: every event so far, counted, with the ones that can still return */
  const mem = useRef<{ n: number; hist: { plan: Plan; n: number; done: boolean }[] }>({ n: 0, hist: [] });
  const band = useRef<Band | null>(null);
  const cq = useRef<Cq | null>(null);
  const reverb = useRef<{ conv: ConvolverNode; sig: string; ir: AudioBuffer; eq: RevEq } | null>(null);
  const events = useRef<Ev[]>([]);
  const bad = useRef(new Set<string>());
  const busy = useRef(0);
  const recStart = useRef<number | null>(null);
  const lastPt = useRef<{ x: number; y: number } | null>(null);
  const acc = useRef(0);
  const L = useRef({ modChance, modMax, modWild, modSecs, modTabs, modOff, tameOn, tameChance, tameMin, tameMax, fxOn, fxChance, fxMax, slice, sliceMin, sliceMax, mode, intrPct, intrCut, intrBack, noisePct, noiseAmt, noiseOn, noiseDb, noiseMix, noiseLo, noiseHi, noiseSpeed, balance, journeyFx, journeyLink, tremDepth, dopSt, distAmt, depthOn, depth, depthDb, depthRev, depthFx, vary, ident, recur, recProb, recMin, recMax, recDepth, recPending, wEcho, wMut, wRel, famOnly, bandOn, bandF, bandW, fadeOn, fadeMin, fadeMax, norm, target, binOn, binAround, banks: playBanks, mix, pitch, pitchOn, trajOn, width, revMin, revMax, rev, maxVoices, formLvl: 1, formJourney: 0, outDb, cqOn, cqAmt, cqMax, cqTilt, tension, coupling, germ, slowOn, slowChance, readSpeed, handPts, crossSpeed, maxWait, dropPct, speedWander, weather, together, weatherSeed, kinship, squashOn, squash, plain, durOn, durFrag, durGest, durDev, durSpread, durBias, contOn, cont });
  const fa = useRef<Axes | null>(null);
  /** Metastable: the network, what it hears with, the analyser on the mix, and the readings waiting to be taken */
  const meta = useRef<MetaState | null>(null);
  const ear = useRef<Ear | null>(null);
  const analyser = useRef<AnalyserNode | null>(null);
  const lastHear = useRef(0);
  const hearTimers = useRef(new Set<number>());
  /** when each node last tipped (performance.now), and the last tip, for the meters */
  const tipAt = useRef<number[]>([-Infinity, -Infinity, -Infinity, -Infinity]);
  const lastFlip = useRef<{ node: number; dir: 1 | -1; at: number } | null>(null);
  /** the tips of the last 30 s, and the last 20 s heard, for "Keep that" */
  const tipLog = useRef<{ at: number; node: number; dir: 1 | -1 }[]>([]);
  const ring = useRef<TapRecorder | null>(null);
  const reader = useRef<SlowReader | null>(null);
  /** the crossings of the slow readings, for Keep that */
  const crossLog = useRef<(Crossing & { at: number })[]>([]);
  const getReader = (ctx: AudioContext) => {
    if (!reader.current) reader.current = new SlowReader(ctx, {
      speed: () => L.current.readSpeed, width: () => L.current.width, buildFx, rnd: () => R(),
      cross: () => L.current.crossSpeed,
      maxWait: () => (L.current.maxWait >= WAIT_NEVER ? Infinity : L.current.maxWait),
      points: (item) => { const a = pointsOf(keyOf(item), item.buf); return a ? mergePoints(a, L.current.handPts[keyOf(item)]) : null; },
      dropPct: () => L.current.dropPct,
      wander: () => (L.current.mode === 'metastable' ? (L.current.speedWander / 100) * WANDER_CENTS : 0),
      onCross: (c) => { crossLog.current.push({ ...c, at: performance.now() }); if (crossLog.current.length > 200) crossLog.current.shift(); },
    });
    return reader.current;
  };
  const baseL = useRef<typeof L.current | null>(null);
  /** Weather's own clock (noise steps): moves only while Clatter plays, by dt × the character's speed, so changing character never jumps */
  const wx = useRef({ t: 0 });
  const wNoise = useRef<{ seed: number; n: Noise } | null>(null);
  const noiseOf = (seed: number) => {
    if (wNoise.current?.seed !== seed) wNoise.current = { seed, n: makeNoise(seed) };
    return wNoise.current.n;
  };
  /** the shared current: read from the weather's noise, on its own clock (real time), whether the weather is on or not */
  const currentAt = (dur: number, lane: number): CurrentAt => ({ n: noiseOf(L.current.weatherSeed), t: (performance.now() / 1000) * CURRENT_SPEED, sweep: Math.max(0, dur) * CURRENT_SPEED, lane });
  /** Kinship: the usual random 0..1 `u`, leaned towards the weather's noise, so related choices come in runs.
   *  pull 0 = untouched, 1 = decided by the noise. Its clock is the weather's while that plays, otherwise real time */
  const lean = (u: number, place: number, pull: number) => {
    if (pull <= 0) return u;
    const q = L.current;
    const t = q.weather !== 'off' ? wx.current.t * 2 : (performance.now() / 1000) * 0.4;
    const c = noiseOf(q.weatherSeed).unit(t, 500.37 + place, 2);
    const v = c + (u - 0.5) * (1 - pull);
    // reflect at the ends; stay below 1, because the value is used to pick an index
    return Math.min(0.999999, Math.max(0, v < 0 ? -v : v > 1 ? 2 - v : v));
  };
  /** brightness per sound, measured in the background (first 10 s), so a bank can be ordered dark to bright */
  const bright = useRef(new Map<string, number>());
  const brightQ = useRef<Item[]>([]);
  const brightBusy = useRef(false);
  const measureBright = (items: Item[]) => {
    for (const it of items) if (!bright.current.has(keyOf(it)) && !brightQ.current.includes(it)) brightQ.current.push(it);
    if (brightBusy.current || !brightQ.current.length) return;
    brightBusy.current = true;
    const next = () => {
      const it = brightQ.current.shift();
      if (!it) { brightBusy.current = false; return; }
      // measured in the analysis worker, one at a time, so playing and the interface never wait for it
      const b = it.buf;
      const n = Math.min(b.length, Math.round(b.sampleRate * 10));
      const x = mono(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c).subarray(0, n)));
      analyseMono(`bright:${it.sourceId}:${Math.random()}`, x, b.sampleRate)
        .then((f) => { bright.current.set(keyOf(it), Number.isFinite(f.bright_log) ? f.bright_log : 0); })
        .catch(() => { bright.current.set(keyOf(it), 0); })
        .finally(() => { window.setTimeout(next, 10); });
    };
    next();
  };
  /** a bank in a meaningful order for Kinship: by family, then dark to bright (name order until every sound is measured) */
  const ordered = (bank: Item[]) => {
    const all = bank.every((i) => bright.current.has(keyOf(i)));
    if (!all) measureBright(bank);
    return [...bank].sort((a, b) => (a.familyId ?? '').localeCompare(b.familyId ?? '') || (all ? (bright.current.get(keyOf(a)) ?? 0) - (bright.current.get(keyOf(b)) ?? 0) : 0) || a.name.localeCompare(b.name));
  };
  /** the weather's energy over the last 30 s, for the line in the panel */
  const wLog = useRef<{ at: number; e: number }[]>([]);
  const formStop = useRef<(() => void) | null>(null);
  const formSec = useRef('');
  const [form, setForm] = useState<FormSpec>(defaultSpec);
  const rateRef = useRef(rate);
  // with sound objects on, the rate is the entrance rate, in objects per minute
  rateRef.current = objOn ? objRate / 60 : rate;
  const baseNow = { modChance, modMax, modWild, modSecs, modTabs, modOff, tameOn, tameChance, tameMin, tameMax, fxOn, fxChance, fxMax, slice, sliceMin, sliceMax, mode, intrPct, intrCut, intrBack, noisePct, noiseAmt, noiseOn, noiseDb, noiseMix, noiseLo, noiseHi, noiseSpeed, balance, journeyFx, journeyLink, tremDepth, dopSt, distAmt, depthOn, depth, depthDb, depthRev, depthFx, vary, ident, recur, recProb, recMin, recMax, recDepth, recPending, wEcho, wMut, wRel, famOnly, bandOn, bandF, bandW, fadeOn, fadeMin, fadeMax, norm, target, binOn, binAround, banks: playBanks, mix, pitch, pitchOn, trajOn, width, revMin, revMax, rev, maxVoices, formLvl: 1, formJourney: 0, outDb, cqOn, cqAmt, cqMax, cqTilt, tension, coupling, germ, slowOn, slowChance, readSpeed, handPts, crossSpeed, maxWait, dropPct, speedWander, weather, together, weatherSeed, kinship, squashOn, squash, plain, durOn, durFrag, durGest, durDev, durSpread, durBias, contOn, cont };
  /** the axes in force: the form's, plus in Metastable mode the network's four values on density, register, grain and processing */
  const axesNow = (): Axes | null => {
    const m = meta.current;
    const b = baseL.current;
    let a: Axes | null = fa.current;
    const net = b?.mode === 'metastable' && !!m;
    if (net && m) {
      const x = { ...(a ?? NEUTRAL) };
      (['density', 'register', 'grain', 'processing'] as const).forEach((k, i) => { x[k] = Math.max(0, Math.min(1, x[k] + 0.45 * m.x[i])); });
      a = x;
    }
    // Weather on top: in Metastable it leaves the network's four axes alone
    if (b && b.weather !== 'off') a = addWeather(a, noiseOf(b.weatherSeed), b.weather, wx.current.t, b.together / 100, net);
    return a;
  };
  /** the settings in force, from the base settings and the axes; the one place they are computed, so a re-render keeps the network's influence */
  const settle = () => {
    const b = baseL.current;
    if (!b) return;
    const a = axesNow();
    let out = a ? { ...shape(b, a) } : { ...b };
    // a chance set to 0 stays 0: nothing (form, network, weather) brings effects, processing, noise or interruptions back
    if (b.fxChance === 0) out.fxChance = 0;
    if (b.modChance === 0) out.modChance = 0;
    if (b.noisePct === 0) out.noisePct = 0;
    if (b.intrPct === 0) out.intrPct = 0;
    // Plain: the files as they are (where they are, how far and in what space still moves)
    if (b.plain) out = { ...out, pitchOn: false, dopSt: 0, fxChance: 0, modChance: 0, noisePct: 0, intrPct: 0, tremDepth: 0, journeyFx: 0, speedWander: 0, dropPct: 0 };
    L.current = out;
  };
  baseL.current = baseNow;
  settle();
  /** the form (arcs over time) moves Clatter's settings; null gives them back */
  const onShape = (a: Axes | null, section?: string) => {
    fa.current = a;
    formSec.current = a ? section ?? '' : '';
    settle();
  };

  const load = async (bank: 'P' | 'Q', files: FileList | null) => {
    if (!files || !files.length) return;
    const list = [...files].filter((f) => AUDIO.test(f.name) || f.type.startsWith('audio/')).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) { setMsg({ text: 'no audio files found in that folder', error: true }); return; }
    const out: Item[] = [];
    let bad = 0;
    for (let i = 0; i < list.length; i++) {
      setLoading(`bank ${bank}: decoding ${i + 1} / ${list.length}`);
      try { const buf = await decodeBlob(list[i]); out.push({ name: list[i].name, buf, sourceId: `file:${list[i].size}:${list[i].name}`, ...measure(buf) }); } catch { bad++; }
    }
    setLoading(null);
    setBanks((b) => ({ ...b, [bank]: [...b[bank], ...out] }));
    setMsg({ text: `bank ${bank}: loaded ${out.length} sounds${bad ? `, ${bad} could not be decoded` : ''}` });
  };

  const addFromLibrary = async (bank: 'P' | 'Q', only?: Sound[]) => {
    const chosen = only ?? sounds.filter((x) => picked.has(x.id) || selection.includes(x.id));
    if (!chosen.length) { setMsg({ text: only ? 'no vocal gestures match that choice' : 'tick sounds below, or select them in the library list on the left, first', error: true }); return; }
    const out: Item[] = [];
    for (let i = 0; i < chosen.length; i++) {
      setLoading(`bank ${bank}: loading ${i + 1} / ${chosen.length}`);
      const buf = await getBuffer(chosen[i].id);
      if (buf) out.push({ name: chosen[i].name, buf, sourceId: chosen[i].id, familyId: famOf(chosen[i].tags), vocal: vocOf(chosen[i]), ...measure(buf) });
    }
    setLoading(null);
    setBanks((b) => ({ ...b, [bank]: [...b[bank], ...out] }));
    setMsg({ text: `bank ${bank}: added ${out.length} library sounds` });
  };

  /** the master band-pass everything is routed through */
  const getBand = (ctx: AudioContext) => {
    const l = L.current;
    const p = { on: l.bandOn, f: l.bandF, w: l.bandW };
    if (!band.current) {
      // everything Clatter plays passes one output gain, so the whole thing can be turned down
      const og = ctx.createGain();
      og.gain.value = Math.pow(10, l.outDb / 20);
      // the grid's gate comes last
      const gg = ctx.createGain();
      og.connect(gg).connect(fxIn('clatter', ctx));
      gateG.current = gg;
      outG.current = og;
      cq.current = makeBalancer(ctx, og, () => ({ on: L.current.cqOn, amt: L.current.cqAmt, max: L.current.cqMax, tilt: L.current.cqTilt }));
      band.current = makeBand(ctx, makeFurnace(ctx, cq.current.input), p);
      // Metastable listens here: the sounds and the reverb, before the balancer and the output level
      const an = ctx.createAnalyser();
      an.fftSize = 2048;
      an.smoothingTimeConstant = 0;
      band.current.input.connect(an);
      analyser.current = an;
    } else setBand(band.current, p, ctx);
    if (outG.current) outG.current.gain.setTargetAtTime(Math.pow(10, l.outDb / 20), ctx.currentTime, 0.03);
    return band.current;
  };
  useEffect(() => {
    if (band.current) getBand(band.current.input.context as AudioContext);
  }, [bandOn, bandF, bandW, outDb]); // eslint-disable-line react-hooks/exhaustive-deps

  const getReverb = (ctx: AudioContext) => {
    const p = L.current.rev;
    const sig = revSig(p);
    if (!reverb.current) {
      const conv = ctx.createConvolver();
      const eq = makeRevEq(ctx, p, getBand(ctx).input);
      conv.connect(eq.input);
      const ir = makeIr(ctx, p);
      conv.buffer = ir;
      reverb.current = { conv, sig, ir, eq };
    } else {
      if (reverb.current.sig !== sig) {
        reverb.current.ir = makeIr(ctx, p);
        reverb.current.conv.buffer = reverb.current.ir;
        reverb.current.sig = sig;
      }
      setRevEq(reverb.current.eq, p, ctx);
    }
    return reverb.current.conv;
  };
  // reverb settings take effect while it plays
  useEffect(() => {
    const r = reverb.current;
    if (r) getReverb(r.conv.context as AudioContext);
  }, [rev]); // eslint-disable-line react-hooks/exhaustive-deps

  /** draws everything random about one sound */
  const drawWith = (y: number, opt?: { item?: Item; semis?: number; fx?: FxSpec[] }, lo?: typeof L.current): Plan | null => {
    // Variation: widens or narrows the random ranges the detailed settings give (50 = as they are)
    const l0 = lo ?? L.current;
    const vs = l0.vary / 50;
    const spread = (a: number, b: number, lo: number, hi: number): [number, number] => { const m = (a + b) / 2; const h = ((b - a) / 2) * vs; return [Math.max(lo, m - h), Math.min(hi, m + h)]; };
    // with a duration character the two limits are hard edges (Variation leaves them alone: Duration spread does that job)
    const [sMin, sMax] = l0.durOn ? [l0.sliceMin, l0.sliceMax] : spread(l0.sliceMin, l0.sliceMax, 10, Math.max(5000, l0.sliceMax));
    const [rMin, rMax] = spread(l0.revMin, l0.revMax, 0, 100);
    const [fMin, fMax] = spread(l0.fadeMin, l0.fadeMax, 1, 4000);
    const l = { ...l0, pitch: Math.min(48, l0.pitch * vs), sliceMin: sMin, sliceMax: sMax, revMin: rMin, revMax: rMax, fadeMin: fMin, fadeMax: fMax, tameChance: Math.min(100, l0.tameChance * vs), fxChance: Math.min(100, l0.fxChance * vs) };
    const hasP = l.banks.P.length > 0;
    const hasQ = l.banks.Q.length > 0;
    if (!opt?.item && !hasP && !hasQ) return null;
    // optionally only draw sounds of one family (all sounds when none is chosen)
    // a sound turned all the way down in its bank is off: it is never drawn
    const inFam = (i: Item) => (!l.famOnly || i.familyId === l.famOnly) && (i.gain ?? 0) > -40;
    const poolP = l.banks.P.filter(inFam);
    const poolQ = l.banks.Q.filter(inFam);
    if (!opt?.item && !poolP.length && !poolQ.length) return null;
    const pickQ = poolQ.length > 0 && (!poolP.length || R() * 100 < l.mix);
    const bank = pickQ ? poolQ : poolP;
    // Kinship: the same random draws, leaned on the weather's noise (never for an echo's own sound or pitch)
    const kin = l.kinship / 100;
    const item = opt?.item ?? (kin > 0 ? ordered(bank)[Math.floor(lean(R(), 0, kin) * bank.length)] : bank[Math.floor(R() * bank.length)]);
    const semis = opt?.semis ?? (l.pitchOn ? (lean(R(), 1, kin) * 2 - 1) * l.pitch : 0);
    const rateX = Math.pow(2, semis / 12);
    const total = item.buf.duration;
    let off = 0;
    let span = total;
    if (l.slice) {
      const dc = l.durOn ? drawSpanMs({ frag: l.durFrag, gest: l.durGest, dev: l.durDev, spread: l.durSpread, bias: l.durBias }, l.sliceMin, l.sliceMax, R) : null;
      const want = ((dc ?? l.sliceMin + R() * Math.max(0, l.sliceMax - l.sliceMin)) / 1000) * rateX;
      span = Math.min(total, Math.max(0.01, want));
      off = lean(R(), 2, kin) * Math.max(0, total - span);
    }
    const dur = span / rateX;
    const kinds = TRAJ.map((t) => t[0]).filter((k) => l.trajOn[k] !== false);
    const kind: Traj = l.formJourney > 0 && l.trajOn.journey !== false && R() < l.formJourney ? 'journey' : kinds.length ? kinds[Math.floor(R() * kinds.length)] : 'fixed';
    const rt = route(kind, 128, kind === 'current' ? currentAt(dur, R() * 0.6 * (1 - l.together / 100)) : undefined);
    const curve = rt.x;
    for (let i = 0; i < curve.length; i++) curve[i] *= l.width / 100;
    const wet = (l.revMin + R() * Math.max(0, l.revMax - l.revMin)) / 100;
    const pk = Math.max(1e-6, item.peak);
    const fix = l.norm === 'peak' ? 0.9 / pk : l.norm === 'loud' ? Math.min(Math.pow(10, l.target / 20) / Math.max(1e-6, item.rms), 0.95 / pk) : 1;
    // dynamics: some sounds are tamed by a random number of dB
    let tamed = 0;
    if (l.tameOn && R() * 100 < l.tameChance) tamed = l.tameMin + R() * Math.max(0, l.tameMax - l.tameMin);
    const level = (0.45 + 0.55 * (1 - y)) * fix * Math.pow(10, -tamed / 20) * l.formLvl * itemGain(item);
    const fx: FxSpec[] = opt?.fx ? [...opt.fx] : [];
    const journey = kind === 'journey';
    const pool = FX.map((f) => f[0]).filter((k) => l.fxOn[k]);
    if (!opt?.fx && pool.length && R() * 100 < (journey ? (l.fxChance > 0 ? l.journeyFx : 0) : l.fxChance)) {
      const count = 1 + Math.floor(R() * Math.min(l.fxMax, pool.length));
      pool.sort(() => R() - 0.5);
      for (const k of pool.slice(0, count)) fx.push(drawFx(k));
    }
    const nk = (Object.keys(l.noiseOn) as NoiseKind[]).filter((k) => l.noiseOn[k]);
    const noise = nk.length && R() * 100 < l.noisePct ? drawNoise(nk[Math.floor(R() * nk.length)], { amt: l.noiseAmt / 100, lvl: l.noiseDb, mix: l.noiseMix / 100, lo: l.noiseLo, hi: l.noiseHi, speed: l.noiseSpeed }, dur) : undefined;
    const tail = (noise ? 0.25 : 0) + fx.reduce((m, f) => m + (f.kind === 'echo' ? Math.min(2.5, f.p[0] * (1 + 8 * f.p[1])) : 0.05), 0);
    // fade in / out: either the short default, or a random length per sound
    const fd = () => (l.fadeOn ? (l.fadeMin + R() * Math.max(0, l.fadeMax - l.fadeMin)) / 1000 : Math.min(0.02, dur / 3));
    const fadeIn = l.slice || l.fadeOn ? fd() : 0.002;
    const fadeOut = l.slice || l.fadeOn ? fd() : 0;
    return { eid: `e${++evSeq.current}`, gen: 0, relation: 'first' as Relation, noise, item, semis, rate: rateX, off, span, dur, sliced: l.slice, fadeIn, fadeOut, dist: rt.u, spc: { dop: l.dopSt, amt: l.distAmt / 100 }, ...(journey ? { trem: { hz: 4 + R() * 5, depth: l.tremDepth / 100 } } : {}), level, tamed, kind, curve, wet, fx, tail, y, mods: [], ...(l.binOn ? { bin: drawBin(R, l.binAround, dur) } : {}), ...(l.squashOn && (fx.length || noise) ? { squash: l.squash / 100 } : {}) };
  };

  const draw = (y: number, opt?: { item?: Item; semis?: number; fx?: FxSpec[] }) => drawWith(y, opt);

  /* ---------- liked chains: processing kept from the paths graph, which new sounds can lean towards ---------- */
  const [liked, setLikedState] = useState<LikedChain[]>(() => {
    try { const v = JSON.parse(localStorage.getItem('unpoint.clatter.liked') ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  });
  const [leanPct, setLeanState] = useState(() => { const v = Number(localStorage.getItem('unpoint.clatter.lean')); return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0; });
  const setLiked = (next: LikedChain[]) => { setLikedState(next); try { localStorage.setItem('unpoint.clatter.liked', JSON.stringify(next)); } catch { /* not stored */ } };
  const setLean = (v: number) => { setLeanState(v); try { localStorage.setItem('unpoint.clatter.lean', String(v)); } catch { /* not stored */ } };
  const leanRef = useRef({ liked, lean: leanPct });
  leanRef.current = { liked, lean: leanPct };
  /** a liked chain for this sound, by the chance set with "Lean towards liked chains" */
  const pickLiked = (): LikedChain | null => {
    const { liked: all, lean: pct } = leanRef.current;
    return all.length && Math.random() * 100 < pct ? all[Math.floor(Math.random() * all.length)] : null;
  };
  const withChain = (plan: Plan, fav: LikedChain): Plan => ({ ...plan, noise: fav.noise ?? undefined, tail: plan.tail + (fav.noise ? 0.25 : 0) - (plan.noise ? 0.25 : 0), liked: fav.name });

  /** bakes a random chain of Transform processors, with random settings, into this plan's slice of sound */
  const bake = async (plan: Plan, lo?: typeof L.current, fixed?: ModSpec[]): Promise<Plan> => {
    const l = lo ?? L.current;
    const pool = UNIQUE.filter((m) => l.modTabs[m.tab] && !l.modOff[m.id] && !bad.current.has(m.id));
    if ((!fixed && !pool.length) || busy.current >= 2) return plan;
    busy.current++;
    try {
      const b = plan.item.buf;
      const sr = b.sampleRate;
      const a0 = plan.sliced ? Math.floor(plan.off * sr) : 0;
      const a1 = plan.sliced ? Math.min(b.length, a0 + Math.ceil(plan.span * sr)) : Math.min(b.length, Math.floor(l.modSecs * sr));
      let audio: Audio = { ch: Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c).slice(a0, a1)), sr };
      const src0 = audio;
      const others = new Map<string, Audio>();
      const env = {
        warmth: 0,
        getAudio: async (id: string) => others.get(id) ?? null,
      };
      const pickSound = () => {
        const all = [...l.banks.P, ...l.banks.Q];
        const it = all[Math.floor(R() * all.length)];
        const id = `clatter:${others.size}`;
        others.set(id, { ch: Array.from({ length: Math.min(2, it.buf.numberOfChannels) }, (_, c) => it.buf.getChannelData(c).slice(0, Math.floor(it.buf.sampleRate * 4))), sr: it.buf.sampleRate });
        return id;
      };
      const names: string[] = [];
      const specs: ModSpec[] = [];
      const count = fixed ? fixed.length : 1 + Math.floor(R() * l.modMax);
      for (let k = 0; k < count; k++) {
        const def = fixed ? UNIQUE.find((m) => m.id === fixed[k].id && !bad.current.has(m.id)) : pool[Math.floor(R() * pool.length)];
        if (!def) continue;
        // a liked chain keeps its settings; a second sound it needs is drawn again from the banks
        const vals: Values = fixed ? Object.fromEntries(Object.entries(fixed[k].params).map(([n, v]) => [n, typeof v === 'string' && v.startsWith('clatter:') ? pickSound() : v])) : randomValues(def, l.modWild / 100, pickSound);
        try {
          // rendered in a worker, so a slow processor never freezes the app; past 6 s the worker is stopped
          const ac = new AbortController();
          const timer = window.setTimeout(() => ac.abort(), 6000);
          const given = Object.fromEntries(others);
          let out: Audio;
          try {
            out = await renderChain({ ch: audio.ch.map((c) => c.slice()), sr: audio.sr }, [{ uid: 'clatter', moduleId: def.id, params: vals, enabled: true }], env.warmth, () => {}, ac.signal, given);
          } finally { window.clearTimeout(timer); }
          if (!out.ch.length || !out.ch[0].length) throw new Error('empty');
          audio = out;
          names.push(def.name.replace(/^BEAST · /, ''));
          specs.push({ id: def.id, name: def.name.replace(/^BEAST · /, ''), params: vals });
        } catch {
          bad.current.add(def.id); // a processor that fails or is too slow here is left out from now on
        }
      }
      if (!names.length) return plan;
      // travel between two settings: the same processors are rendered again with other amounts (the choices and second sounds stay), and the sound moves from the first render to the second, back, or there and back
      if (!fixed && newS.current.innOn && Math.random() * 100 < newS.current.innMorph) {
        try {
          let two: Audio = { ch: src0.ch.map((c) => c.slice()), sr: src0.sr };
          for (const sp of specs) {
            const def = UNIQUE.find((m) => m.id === sp.id);
            if (!def) throw new Error('gone');
            const fresh = randomValues(def, Math.max(0.6, l.modWild / 100), () => '');
            const vals: Values = { ...sp.params };
            for (const p of def.params) if (p.kind === 'num') vals[p.id] = fresh[p.id];
            const ac = new AbortController();
            const timer = window.setTimeout(() => ac.abort(), 6000);
            try { two = await renderChain({ ch: two.ch.map((c) => c.slice()), sr: two.sr }, [{ uid: 'clatter', moduleId: def.id, params: vals, enabled: true }], env.warmth, () => {}, ac.signal, Object.fromEntries(others)); } finally { window.clearTimeout(timer); }
          }
          const n = Math.min(audio.ch[0].length, two.ch[0]?.length ?? 0);
          if (n > 64 && two.ch.length === audio.ch.length && two.sr === audio.sr) {
            const power = (ch: Float32Array[]) => { let e = 0; for (const c of ch) for (let i = 0; i < n; i += 4) e += c[i] * c[i]; return Math.sqrt(e) + 1e-9; };
            const k = Math.max(0.25, Math.min(4, power(audio.ch) / power(two.ch)));
            const way = Math.floor(Math.random() * 3);
            const mid = 0.3 + Math.random() * 0.4;
            const outs = audio.ch.map((A, c) => {
              const Bc = two.ch[c];
              const o = new Float32Array(n);
              for (let i = 0; i < n; i++) {
                const u = i / (n - 1);
                const x = way === 0 ? u : way === 1 ? 1 - u : u < mid ? u / mid : 1 - (u - mid) / (1 - mid);
                o[i] = A[i] * Math.cos((x * Math.PI) / 2) + Bc[i] * k * Math.sin((x * Math.PI) / 2);
              }
              return o;
            });
            audio = { ch: outs, sr: audio.sr };
            names.push('settings travel');
          }
        } catch { /* the second render failed: the sound stays as first rendered */ }
      }
      const maxLen = Math.floor(l.modSecs * audio.sr);
      const len = Math.min(audio.ch[0].length, maxLen);
      const out = new AudioBuffer({ length: len, numberOfChannels: audio.ch.length, sampleRate: audio.sr });
      const cut = audio.ch.map((c) => c.slice(0, len));
      // Tame processed sounds: the processed result is compressed towards its own average before it is placed in the mix
      if (l.squashOn) squashBuffer(cut, audio.sr, l.squash / 100);
      for (let c = 0; c < audio.ch.length; c++) {
        const d = cut[c];
        const f = Math.min(len >> 1, Math.floor(0.01 * audio.sr));
        for (let i = 0; i < f; i++) { d[i] *= i / f; d[len - 1 - i] *= i / f; }
        out.copyToChannel(d, c);
      }
      const m = measure(out);
      if (!(m.peak > 1e-5) || !Number.isFinite(m.peak)) return plan;
      const item: Item = { name: `${plan.item.name} [${names.join(' > ')}]`, buf: out, sourceId: plan.item.sourceId, familyId: plan.item.familyId, vocal: plan.item.vocal, gain: plan.item.gain, ...m };
      const fix = l.norm === 'peak' ? 0.9 / m.peak : l.norm === 'loud' ? Math.min(Math.pow(10, l.target / 20) / Math.max(1e-6, m.rms), 0.95 / m.peak) : 1;
      const span = out.duration;
      return { ...plan, item, off: 0, span, dur: span / plan.rate, sliced: true, level: (0.45 + 0.55 * (1 - plan.y)) * fix * Math.pow(10, -plan.tamed / 20) * l.formLvl * itemGain(item), mods: names, modSpecs: specs, ...(l.depthOn ? { depth: l.depth / 100, depthDb: l.depthDb, depthRev: l.depthRev / 100 } : {}) };
    } finally {
      busy.current--;
    }
  };

  /* ---------- capture for the sound map ---------- */
  const [capLiveOn, setCapLiveOn] = useState(false);
  const capLive = useRef(false);
  capLive.current = capLiveOn;
  const [genN, setGenN] = useState(50);
  const [genBusy, setGenBusy] = useState<string | null>(null);
  const genStop = useRef(false);
  const capCount = useCaptures((s) => s.captures.length);
  const capPending = useRef(0);
  const capIr = useRef<{ sig: string; seed: number; ir: AudioBuffer } | null>(null);
  /** the reverb of the "with movement" version: made from a seed, so it can be made again from the settings */
  const capRev = async () => {
    const ctx = await engine.ensure();
    const p = L.current.rev;
    const sig = revSig(p);
    if (!capIr.current || capIr.current.sig !== sig) { const seed = 1 + Math.floor(Math.random() * 2 ** 30); capIr.current = { sig, seed, ir: seededIr(ctx, p, seed) }; }
    return { rev: { p: { ...p }, ir: capIr.current.ir }, irSeed: capIr.current.seed };
  };
  /** false when the render came out silent: it is not kept */
  const capture = async (plan: Plan, seed: number, origin: 'generate' | 'live'): Promise<boolean> => {
    const { rev, irSeed } = await capRev();
    const [buffer, bufferMoving] = await Promise.all([renderPlan(plan, seed, false, null), renderPlan(plan, seed, true, rev)]);
    if (isSilent({ buffer, bufferMoving })) return false;
    useCaptures.getState().add({ id: captureId(), sourceName: plan.item.name, createdAt: Date.now(), seed, settings: settingsOf(plan, rev.p, irSeed), buffer, bufferMoving, features: null, position: null, kept: false, tags: [], parentId: null, origin, plan, rev });
    ensureAnalysed();
    return true;
  };
  /** draws and renders sounds without playing them: each plan is drawn from its own seed, then goes through the same steps as a live trigger (processors, depth, balance) */
  const generate = async () => {
    if (!L.current.banks.P.length && !L.current.banks.Q.length) { setMsg({ text: 'load sounds into bank P or Q first', error: true }); return; }
    genStop.current = false;
    let made = 0;
    let silent = 0;
    // silent renders do not count: it keeps drawing until it has made as many as asked (with a limit, in case everything is silent)
    for (let i = 0; made < genN && i < genN * 3 && !genStop.current; i++) {
      setGenBusy(`rendering ${made + 1} / ${genN}`);
      const seed = 1 + Math.floor(Math.random() * 2 ** 30);
      // with weather on, a batch travels through changing weather
      if (L.current.weather !== 'off') { wx.current.t += 0.35; settle(); }
      const l = L.current;
      const fav = l.plain ? null : pickLiked();
      let plan = withSeed(seed, () => draw(R(), fav ? { fx: fav.fx.map((f) => ({ ...f, p: [...f.p] })) } : undefined));
      if (!plan) break;
      if (fav) { plan = withChain(plan, fav); if (fav.mods.length) plan = await bake(plan, undefined, fav.mods); }
      else if (l.modChance > 0 && Math.random() * 100 < l.modChance && (plan.kind !== 'journey' || Math.random() * 100 < l.journeyFx)) plan = await bake(plan);
      if (!plan.depth && l.depthOn && l.depthFx && plan.fx.length) plan = { ...plan, depth: l.depth / 200, depthDb: l.depthDb / 2, depthRev: l.depthRev / 200 };
      if (l.balance && (plan.fx.length || plan.noise)) plan = await balanceChain(plan);
      try { if (await capture(plan, seed, 'generate')) made++; else silent++; } catch { /* a sound that fails to render is skipped */ }
    }
    setGenBusy(null);
    setMsg({ text: `captured ${made} sounds${silent ? ` · ${silent} silent renders left out` : ''} · open the Sound map to hear them`, error: made === 0 });
  };

  /** Metastable: what the mix sounds like 120 ms into a sound pushes the network (at most one reading per 100 ms) */
  const hearAt = (ctx: AudioContext, t0: number) => {
    const id = window.setTimeout(() => {
      hearTimers.current.delete(id);
      const an = analyser.current, m = meta.current, e = ear.current;
      if (!an || !m || !e) return;
      const nowMs = performance.now();
      if (nowMs - lastHear.current < 100) return;
      lastHear.current = nowMs;
      const db = new Float32Array(an.frequencyBinCount);
      an.getFloatFrequencyData(db);
      const q = L.current;
      push(m, e.hear(db, an.context.sampleRate / an.fftSize, an.context.currentTime), { tension: q.tension / 100, coupling: q.coupling / 100, germ: q.germ / 100 });
    }, Math.max(0, (t0 - ctx.currentTime) * 1000) + 120);
    hearTimers.current.add(id);
  };

  /* sound objects: the memory of the passage, the decision how the next object takes over, and the shaping of its plan */
  type ObjSt = Motion & { semis: number; level: number; semDir: number; lvlDir: number; fam: string };
  type ObjNext = { how: string; why: string; path?: Motion; arrive?: { x: number; u: number }; semis?: number; level?: number; item?: Item; semDir?: number; lvlDir?: number };
  const om = useRef<{ n: number; run: number; runLen: number; st: ObjSt | null; home: { x: number; u: number; semis: number } | null; waiting: boolean }>({ n: 0, run: 0, runLen: 4, st: null, home: null, waiting: false });
  /** decides how the next object relates to the last: a run of continuations, then a break drawn from the four other handoffs by their weights */
  const objNext = (l: typeof L.current): ObjNext => {
    const o = objS.current;
    const m = om.current;
    const st = m.st;
    m.n++;
    if (!st) return { how: 'reset', why: 'the first object sets the situation' };
    let how = 'continue';
    if (m.run >= m.runLen) {
      const opts: [string, number][] = [['deviate', o.w.deviate], ['return', o.w.ret], ['contrast', o.w.contrast], ['reset', o.w.reset]];
      const sum = opts.reduce((a, b) => a + Math.max(0, b[1]), 0);
      if (sum > 0) {
        let r = Math.random() * sum;
        how = opts[opts.length - 1][0];
        for (const [k, w] of opts) { if (r < Math.max(0, w)) { how = k; break; } r -= Math.max(0, w); }
      }
      m.run = 0;
      m.runLen = Math.max(1, Math.round(o.run * (0.5 + Math.random())));
    } else m.run++;
    if (how === 'reset') return { how, why: 'a deliberate break: a new place and register' };
    const speed = (o.move / 100) * 0.6;
    const ang = Math.random() * Math.PI * 2;
    const f: Motion = { x: Math.random() * 2 - 1, u: Math.random(), dx: Math.cos(ang) * speed, du: Math.sin(ang) * speed * 0.5 };
    const path: Motion = { x: o.inh.pos ? st.x : f.x, u: o.inh.dist ? st.u : f.u, dx: o.inh.dir ? st.dx : f.dx, du: o.inh.dir && o.inh.dist ? st.du : f.du };
    // an object that stood still hands over no movement: the next one sets off by itself
    if (Math.hypot(path.dx, path.du) < speed * 0.2) { path.dx = f.dx; path.du = f.du; }
    let semDir = st.semDir, lvlDir = st.lvlDir;
    let semis = st.semis + semDir * (0.5 + Math.random() * 1.5);
    if (Math.abs(semis) > l.pitch) { semis = Math.sign(semis) * l.pitch; semDir = -semDir; }
    let level = st.level + lvlDir * 0.05;
    if (level > 1.1 || level < 0.45) { level = Math.max(0.45, Math.min(1.1, level)); lvlDir = -lvlDir; }
    let why = `carries on (${m.run} of ${m.runLen}): same place and direction, register ${semDir > 0 ? 'rising' : 'falling'}`;
    let arrive: { x: number; u: number } | undefined;
    let item: Item | undefined;
    if (how === 'deviate') { path.dx = f.dx; path.du = f.du; why = 'deviates: same place, a new direction'; }
    else if (how === 'return') {
      const h = m.home ?? { x: 0, u: 0.3, semis: 0 };
      arrive = { x: h.x, u: h.u };
      semis = h.semis;
      why = `returns to where this run began (${placeText({ x: h.x, u: h.u, dx: 0, du: 0 })})`;
    } else if (how === 'contrast') {
      const pool = [...l.banks.P, ...l.banks.Q].filter((i) => (!l.famOnly || i.familyId === l.famOnly) && (i.gain ?? 0) > -40);
      const other = pool.filter((i) => (i.familyId ?? i.sourceId) !== st.fam);
      if (other.length) item = other[Math.floor(Math.random() * other.length)];
      semis = Math.abs(st.semis) < 2 ? (Math.random() < 0.5 ? -1 : 1) * l.pitch * 0.8 : -st.semis;
      semDir = -semDir;
      level = st.level < 0.78 ? 1.05 : 0.5;
      lvlDir = -lvlDir;
      why = 'contrasts: the path goes on, the sound, register and energy change';
    }
    return { how, why, path, arrive, item, semDir, lvlDir, ...(o.inh.reg && l.pitchOn ? { semis } : {}), ...(o.inh.energy ? { level } : {}) };
  };
  /** gives the plan the object's path and energy, builds its three phases into one sound (life), and remembers the state it leaves behind */
  const objShape = (plan: Plan, nx: ObjNext, l: typeof L.current, life: boolean): Plan => {
    const o = objS.current;
    const m = om.current;
    let p = plan;
    const wd = l.width / 100;
    let end: Motion;
    let start: Motion;
    if (nx.path) {
      let mo = nx.path;
      if (nx.arrive) mo = { ...mo, dx: (nx.arrive.x - mo.x) / Math.max(0.05, p.dur), du: (nx.arrive.u - mo.u) / Math.max(0.05, p.dur) };
      const pt = pathFrom(mo, p.dur);
      p = { ...p, kind: 'walk', curve: pt.x.map((v) => v * wd), dist: pt.u, trem: undefined };
      end = pt.end;
      start = mo;
    } else {
      // a reset keeps the path that was drawn for it; where and how it ends is read from that path
      const c = p.curve, u = p.dist;
      const n = c.length;
      const k = Math.max(1, Math.floor(n / 8));
      const secs = (Math.max(0.05, p.dur) * k) / (n - 1);
      end = { x: wd > 0 ? c[n - 1] / wd : 0, u: u ? u[n - 1] : 0.3, dx: wd > 0 ? (c[n - 1] - c[n - 1 - k]) / wd / secs : 0, du: u ? (u[n - 1] - u[n - 1 - k]) / secs : 0 };
      start = { x: wd > 0 ? c[0] / wd : 0, u: u ? u[0] : 0.3, dx: 0, du: 0 };
    }
    if (nx.level !== undefined) p = { ...p, level: p.level * nx.level };
    let endSecs = p.dur * 0.25;
    if (life && o.life && p.sliced && p.span < p.item.buf.duration - 0.02) {
      // instead of a random slice: the sound's attack, a stretch of its continuation and its ending, as long as the slice would have been
      const ending = o.end === 'any' ? ENDINGS[Math.floor(Math.random() * ENDINGS.length)][0] : o.end;
      const b = buildObject(p.item.buf, withEdit(analysePhases(p.item.buf), o.edits[keyOf(p.item)]), p.span, ending);
      const buf = new AudioBuffer({ length: b.chans[0].length, numberOfChannels: b.chans.length, sampleRate: p.item.buf.sampleRate });
      b.chans.forEach((c, i) => buf.copyToChannel(c, i));
      p = { ...p, item: { ...p.item, buf, sourceId: `${p.item.sourceId}#obj${m.n}`, cut: undefined, whole: undefined }, off: 0, span: buf.duration, dur: buf.duration / p.rate, sliced: false, fadeIn: 0.002, fadeOut: 0.004 };
      endSecs = b.endSecs / p.rate;
    }
    p = { ...p, obj: { how: nx.how, endSecs } };
    const fam = plan.item.familyId ?? plan.item.sourceId;
    m.st = { ...end, semis: p.semis, level: nx.level ?? 0.85, semDir: nx.semDir ?? (Math.random() < 0.5 ? -1 : 1), lvlDir: nx.lvlDir ?? (Math.random() < 0.5 ? -1 : 1), fam };
    if (nx.how !== 'continue' && nx.how !== 'return') m.home = { x: start.x, u: start.u, semis: p.semis };
    const line = `#${m.n} ${nx.why} · ${placeText(start)} → ${placeText(end)} · ${p.semis >= 0 ? '+' : ''}${p.semis.toFixed(1)} st · ${plan.item.name}`;
    setObjLog((old) => [line, ...old].slice(0, 6));
    return p;
  };
  /** plays one phase of the chosen bank sound, or a whole object made from it, so the proposed boundaries can be heard */
  /** one sound heard on its own, as it is (not through Clatter's chain); pressing its button again stops it */
  const [hearing, setHearing] = useState('');
  const hearSrc = useRef<AudioBufferSourceNode | null>(null);
  const hearBuf = async (id: string, get: () => AudioBuffer | null | Promise<AudioBuffer | null>, gain = 1) => {
    const old = hearSrc.current;
    hearSrc.current = null;
    if (old) { try { old.stop(); } catch { /* already ended */ } }
    if (hearing === id) { setHearing(''); return; }
    setHearing(id);
    try {
      const buf = await get();
      const ctx = await engine.ensure();
      if (!buf) { setHearing(''); setMsg({ text: 'that sound could not be read', error: true }); return; }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(g).connect(engine.input ?? ctx.destination);
      live.current.add(src);
      src.onended = () => { live.current.delete(src); g.disconnect(); if (hearSrc.current === src) { hearSrc.current = null; setHearing(''); } };
      hearSrc.current = src;
      src.start();
    } catch { setHearing(''); }
  };
  const audition = async (part: 'attack' | 'continuation' | 'ending' | 'object') => {
    const it = [...playBanks.P, ...playBanks.Q].find((i) => keyOf(i) === objPick);
    if (!it) return;
    const ctx = await engine.ensure();
    const ph = withEdit(analysePhases(it.buf), objEdits[objPick]);
    let buf = it.buf;
    let off = ph.a0, d = ph.a1 - ph.a0;
    if (part === 'continuation') { off = ph.a1; d = ph.e0 - ph.a1; }
    else if (part === 'ending') { off = ph.e0; d = ph.e1 - ph.e0; }
    else if (part === 'object') {
      const b = buildObject(it.buf, ph, Math.min(it.buf.duration, Math.max(0.05, (sliceMin + sliceMax) / 2000)), objEnd === 'any' ? 'natural' : objEnd);
      buf = new AudioBuffer({ length: b.chans[0].length, numberOfChannels: b.chans.length, sampleRate: it.buf.sampleRate });
      b.chans.forEach((c, i) => buf.copyToChannel(c, i));
      off = 0;
      d = buf.duration;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = itemGain(it) * 0.9;
    src.connect(g).connect(getBand(ctx).input);
    live.current.add(src);
    src.onended = () => { live.current.delete(src); g.disconnect(); };
    src.start(ctx.currentTime + 0.01, off, Math.max(0.01, d));
  };

  /* sources and engines beside the banks: synthetic sounds, a feedback network, a drone, reaction and build-up, live input */
  const [eng, setEng] = useState<EngSpec>(ENG0);
  /* Travel: settings that move by themselves while Clatter plays */
  const [trav, setTrav] = useState<TravelSpec>(TRAVEL0);
  const [travGo, setTravGo] = useState(0);
  /* Differential: a second state held inside the preset; Clatter moves between the two by itself, or makes single sounds in the second one */
  const [dif, setDif] = useState<DifSpec>(DIF0);
  const [difGo, setDifGo] = useState(0);
  const [difNow, setDifNow] = useState<'A' | 'B'>('A');
  /** the first state, kept while the second one is in the sliders */
  const difBase = useRef<Record<string, unknown> | null>(null);
  /** true while the sliders hold the second state, or are on the way */
  const difIn = useRef(false);
  /** set to go to the other state at once */
  const difJump = useRef(false);
  /** settings were replaced from outside (a preset, a random draw, an undo): the differential starts again from them, and does not put the old first state back */
  const difReset = () => { difBase.current = null; difIn.current = false; setDifGo((n) => n + 1); };
  const difOver = useMemo(() => {
    if (!dif.on || dif.how !== 'sound' || !dif.other) return null;
    const o: Record<string, unknown> = {};
    for (const k of difKeys(dif)) if (dif.other[k] !== undefined) o[k] = dif.other[k];
    return o;
  }, [dif]);
  /** per sound: the settings of the second state for this one sound, or nothing */
  const difPick = useRef<() => typeof L.current | undefined>(() => undefined);
  difPick.current = () => {
    if (!difOver || L.current.plain || Math.random() * 100 >= dif.share) return undefined;
    const o = { ...L.current } as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(difOver)) if (k in o) o[k] = v;
    return o as unknown as typeof L.current;
  };
  /* built from Learning's gaps: an interruption that hits one layer only; a sound whose inside changes while it lasts; scenes apart whose rate and register are linked to the scene shown */
  const [intrOnly, setIntrOnly] = useState<'all' | 'P' | 'Q' | 'own'>('all');
  const [innOn, setInnOn] = useState(false);
  const [innPct, setInnPct] = useState(50);
  const [innOct, setInnOct] = useState(4);
  const [innMin, setInnMin] = useState(3);
  const [innKinds, setInnKinds] = useState<Record<InnerKind, boolean>>(INNER0);
  const [innMany, setInnMany] = useState(1);
  const [innMorph, setInnMorph] = useState(0);
  const [linkOn, setLinkOn] = useState(false);
  const [linkHow, setLinkHow] = useState<'towards' | 'away'>('towards');
  const [linkSecs, setLinkSecs] = useState(60);
  const [linkGo, setLinkGo] = useState(0);
  const newS = useRef({ intrOnly, innOn, innPct, innOct, innMin, innKinds, innMany, innMorph, linkOn, linkHow, linkSecs });
  newS.current = { intrOnly, innOn, innPct, innOct, innMin, innKinds, innMany, innMorph, linkOn, linkHow, linkSecs };
  /** what Clatter played lately (the last 200 sounds), so a performance kept for Learning carries its events */
  const heardLog = useRef<{ at: number; name: string; secs: number; semis: number; path: string; layer: string; chain: string[]; processors: number; how: string; plan: Plan; route: Route }[]>([]);
  const engS = useRef(eng);
  engS.current = eng;
  const runS = useRef(running);
  runS.current = running;
  const rack = useRef<Rack | null>(null);
  const getRack = (ctx: AudioContext) => {
    if (!rack.current) { rack.current = new Rack(ctx, getBand(ctx).input, () => voices.current > 0); rack.current.apply(engS.current, runS.current); }
    return rack.current;
  };
  useEffect(() => {
    if (rack.current) { rack.current.apply(eng, running); return; }
    if (running && (eng.drone.on || eng.fb.on)) void engine.ensure().then((ctx) => { if (runS.current) getRack(ctx); });
  }, [eng, running]); // eslint-disable-line react-hooks/exhaustive-deps
  const synSeq = useRef(0);
  const synAt = useRef(0);
  /** a synthetic sound as a plan: rendered into a buffer, then drawn like a recording played whole (secs0: a given length, for a layer over a recording) */
  const synthPlan = (ctx: AudioContext, l: typeof L.current, y: number, secs0?: number): Plan | 'rest' | null => {
    const e = engS.current.syn;
    const pool = [...l.banks.P, ...l.banks.Q];
    const kinds = SYN_KINDS.map((k) => k[0]).filter((k) => e.kinds[k] && (pool.length > 0 || (k !== 'cloud' && k !== 'resynth')));
    if (!kinds.length) return null;
    const span = Math.max(1, e.hi / Math.max(1, e.lo));
    let kind = kinds[Math.floor(Math.random() * kinds.length)];
    let hz = e.lo * Math.pow(span, Math.random());
    let long = 1;
    if (e.textOn && e.text.length) {
      // data as sound: the next character gives the pitch and the kind; a space or punctuation is a rest
      const ch = e.text[synAt.current++ % e.text.length];
      if (ch.toLowerCase() === ch.toUpperCase() && !/[0-9]/.test(ch)) return 'rest';
      const code = ch.toLowerCase().codePointAt(0) ?? 0;
      hz = e.lo * Math.pow(span, ((code * 7) % 25) / 24);
      kind = kinds[code % kinds.length];
      if (ch !== ch.toLowerCase()) long = 2;
    }
    let ms = secs0 !== undefined ? secs0 * 1000 : 500 + Math.random() * 3500;
    if (secs0 === undefined && l.slice) {
      const dc = l.durOn ? drawSpanMs({ frag: l.durFrag, gest: l.durGest, dev: l.durDev, spread: l.durSpread, bias: l.durBias }, l.sliceMin, l.sliceMax, Math.random) : null;
      ms = dc ?? l.sliceMin + Math.random() * Math.max(0, l.sliceMax - l.sliceMin);
    }
    const from = kind === 'cloud' || kind === 'resynth' ? pool[Math.floor(Math.random() * pool.length)] : null;
    const data = renderSynth(kind, (ms / 1000) * long, ctx.sampleRate, hz, e.bright / 100, from ? { d: from.buf.getChannelData(0), sr: from.buf.sampleRate } : undefined);
    if (!data) return null;
    const buf = ctx.createBuffer(1, data.length, ctx.sampleRate);
    buf.copyToChannel(data, 0);
    const item: Item = { name: `synthetic ${kind}${from ? ` of ${from.name}` : ` ${Math.round(hz)} Hz`}`, buf, sourceId: `syn:${++synSeq.current}`, ...measure(buf), gain: e.db };
    return drawWith(y, { item, semis: 0 }, { ...l, slice: false });
  };
  /** build-up: sounds add up to a burst; a burst's own sounds and the answers of a reaction do not count */
  const charge = useRef(0);
  const inBurst = useRef(false);
  const extra = (ms: number) => { jTimers.current.push(window.setTimeout(() => { inBurst.current = true; void trigRef.current(); inBurst.current = false; }, ms)); };
  // reaction: a loud moment (measured where the sounds and the reverb meet, before the output level) is answered by a new sound
  useEffect(() => {
    if (!running || !eng.react.on) return;
    const buf = new Float32Array(2048);
    let above = false, last = 0;
    const id = window.setInterval(() => {
      const an = analyser.current;
      if (!an || an.fftSize !== buf.length) return;
      an.getFloatTimeDomainData(buf);
      let p = 0;
      for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > p) p = a; }
      const r = engS.current.react;
      const hot = 20 * Math.log10(Math.max(1e-6, p)) > r.thr;
      const now = performance.now();
      if (hot && !above && now - last > r.cool && Math.random() * 100 < r.chance) { last = now; extra(r.delay); }
      above = hot;
    }, 30);
    return () => window.clearInterval(id);
  }, [running, eng.react.on]); // eslint-disable-line react-hooks/exhaustive-deps
  /* live input: the microphone, opened only by its own switch (never by a preset) */
  const [micOn, setMicOn] = useState(false);
  const micStream = useRef<MediaStream | null>(null);
  const micStop = () => {
    rack.current?.closeMic();
    micStream.current?.getTracks().forEach((t) => t.stop());
    micStream.current = null;
    setMicOn(false);
  };
  const micToggle = async () => {
    if (micStream.current) { micStop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const ctx = await engine.ensure();
      micStream.current = stream;
      getRack(ctx).openMic(stream, getBody(ctx, getBand(ctx).input).input);
      setMicOn(true);
    } catch { setMsg({ text: 'the microphone could not be opened (permission refused, or none connected)', error: true }); }
  };
  const micCapture = (secs: number) => {
    const stream = micStream.current;
    if (!stream) return;
    try {
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
      rec.onstop = () => {
        void (async () => {
          try {
            const buf = await decodeBlob(new Blob(chunks, { type: rec.mimeType }));
            const name = `live ${new Date().toLocaleTimeString()}`;
            setBanks((b) => ({ ...b, P: [...b.P, { name, buf, sourceId: `live:${Date.now()}`, ...measure(buf) }] }));
            setMsg({ text: `${name}: ${buf.duration.toFixed(1)} s added to bank P` });
          } catch { setMsg({ text: 'the recording of the input could not be read', error: true }); }
        })();
      };
      rec.start();
      setMsg({ text: `recording ${secs} s of the input…` });
      window.setTimeout(() => { try { rec.stop(); } catch { /* already stopped */ } }, secs * 1000);
    } catch { setMsg({ text: 'this browser could not record the input', error: true }); }
  };
  // a loud input sets off a sound
  useEffect(() => {
    if (!micOn || !eng.live.trig) return;
    let above = false, last = 0;
    const id = window.setInterval(() => {
      const hot = (rack.current?.micDb() ?? -120) > engS.current.live.thr;
      const now = performance.now();
      if (hot && !above && now - last > 120) { last = now; void trigRef.current(); }
      above = hot;
    }, 25);
    return () => window.clearInterval(id);
  }, [micOn, eng.live.trig]); // eslint-disable-line react-hooks/exhaustive-deps

  /* resonant body: a share of the sounds is not played straight but strikes a set of tuned resonators, which ring on their own;
     the body is silent until something excites it, and a second body can be driven by the first */
  const [bodyOn, setBodyOn] = useState(false);
  const [bodyPct, setBodyPct] = useState(40);
  const [bodyDry, setBodyDry] = useState(30);
  const [bodyKind, setBodyKind] = useState('golden');
  /** the body is not always there: it wakes and sleeps in episodes (presence = the share of the time it is awake), and can be another object each time it wakes */
  const [bodyPres, setBodyPres] = useState(50);
  const [bodyEp, setBodyEp] = useState(8);
  const [bodyVary, setBodyVary] = useState(true);
  const wake = useRef<{ until: number; awake: boolean; hz: number; kind: string; ratios: number[] | null; key: string }>({ until: 0, awake: false, hz: 110, kind: '', ratios: null, key: '' });
  const [bodyHz, setBodyHz] = useState(110);
  const [bodyN, setBodyN] = useState(10);
  const [bodyRing, setBodyRing] = useState(2);
  const [bodyDrift, setBodyDrift] = useState(10);
  const [bodyTwo, setBodyTwo] = useState(0);
  const [bodyDb, setBodyDb] = useState(0);
  const bd = useRef({ on: bodyOn, pct: bodyPct, dry: bodyDry, kind: bodyKind, hz: bodyHz, n: bodyN, ring: bodyRing, drift: bodyDrift, two: bodyTwo, db: bodyDb, pres: bodyPres, ep: bodyEp, vary: bodyVary });
  bd.current = { on: bodyOn, pct: bodyPct, dry: bodyDry, kind: bodyKind, hz: bodyHz, n: bodyN, ring: bodyRing, drift: bodyDrift, two: bodyTwo, db: bodyDb, pres: bodyPres, ep: bodyEp, vary: bodyVary };
  /** draws what the body is for this waking: with "another object each time" a random material up to an octave above or below the set pitch, otherwise the one chosen */
  const bodyDraw = () => {
    const b = bd.current;
    const w = wake.current;
    w.key = `${b.kind}|${b.hz}|${b.vary}`;
    w.kind = b.vary ? BODIES[Math.floor(Math.random() * BODIES.length)][0] : b.kind;
    w.hz = b.vary ? b.hz * Math.pow(2, Math.random() * 2 - 1) : b.hz;
    let r: number[] | null = null;
    if (w.kind === 'sounds') {
      const pool = [...L.current.banks.P, ...L.current.banks.Q];
      if (pool.length) r = peaksOf(pool[Math.floor(Math.random() * pool.length)].buf);
      if (!r) w.kind = 'shards';
    }
    w.ratios = r ?? (BODIES.find((x) => x[0] === w.kind) ?? BODIES[0])[2]();
  };
  /** is the body awake now? a new episode is drawn when the last one is over */
  const bodyAwake = () => {
    const b = bd.current;
    const w = wake.current;
    const now = performance.now();
    if (now >= w.until) {
      w.awake = Math.random() * 100 < b.pres;
      w.until = now + b.ep * 1000 * (0.4 + Math.random() * 1.2);
      if (w.awake) {
        bodyDraw();
        applyBody();
        setMsg({ text: `the body wakes: ${w.kind}, ${Math.round(w.hz)} Hz` });
      }
    }
    return w.awake;
  };
  const body = useRef<{ input: GainNode; dry: GainNode; a: BodyBank; b: BodyBank; couple: GainNode; out: GainNode; nodes: AudioNode[]; timer: number } | null>(null);
  const applyBody = () => {
    const y = body.current;
    if (!y) return;
    const b = bd.current;
    const t = y.input.context.currentTime;
    const w = wake.current;
    // the material or pitch was changed by hand: the body follows at once
    if (!w.ratios || w.key !== `${b.kind}|${b.hz}|${b.vary}`) bodyDraw();
    const ratios = w.ratios ?? [];
    tuneBody(y.a, ratios, w.hz, b.n, b.ring, t);
    // the second body: the same partials upside down around the middle one, a little under a fifth below, so the two never line up
    const mid = ratios[Math.floor(ratios.length / 2)] ?? 1;
    tuneBody(y.b, ratios.map((x) => (mid * mid) / Math.max(1e-6, x)).sort((p, q) => p - q), w.hz * 0.681, b.n, b.ring * 1.4, t);
    y.dry.gain.setTargetAtTime(b.dry / 100, t, 0.03);
    y.couple.gain.setTargetAtTime((b.two / 100) * 0.5, t, 0.05);
    y.out.gain.setTargetAtTime(Math.pow(10, b.db / 20), t, 0.03);
  };
  const getBody = (ctx: AudioContext, to: AudioNode) => {
    if (body.current) return body.current;
    const input = ctx.createGain();
    const dry = ctx.createGain();
    input.connect(dry).connect(to);
    const a = makeBodyBank(ctx, input);
    const couple = ctx.createGain();
    couple.gain.value = 0;
    a.sum.connect(couple);
    const b = makeBodyBank(ctx, couple);
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -16; lim.knee.value = 6; lim.ratio.value = 14; lim.attack.value = 0.002; lim.release.value = 0.2;
    const out = ctx.createGain();
    a.sum.connect(lim);
    b.sum.connect(lim);
    lim.connect(out).connect(to);
    // coupling: the body can feed the feedback network
    lim.connect(getRack(ctx).coupleIn);
    // drift: the pitch of the two bodies wanders slowly, in opposite directions
    let cents = 0;
    const timer = window.setInterval(() => {
      const max = bd.current.drift * 0.5;
      cents = Math.max(-max, Math.min(max, cents + (Math.random() * 2 - 1) * max * 0.2));
      const t = ctx.currentTime;
      for (const f of a.filters) f.detune.setTargetAtTime(cents, t, 0.3);
      for (const f of b.filters) f.detune.setTargetAtTime(-cents, t, 0.3);
    }, 250);
    body.current = { input, dry, a, b, couple, out, timer, nodes: [input, dry, couple, lim, out, a.sum, b.sum, ...a.filters, ...a.gains, ...b.filters, ...b.gains] };
    applyBody();
    return body.current;
  };
  useEffect(applyBody, [bodyOn, bodyDry, bodyKind, bodyHz, bodyN, bodyRing, bodyTwo, bodyDb, bodyVary]); // eslint-disable-line react-hooks/exhaustive-deps

  /** continuity: a sounding voice fades out over `fade` seconds from `at` and stops; it leaves the list at once, so nothing brings it back */
  const letGo = (a: (typeof act.current)[number], at: number, fade: number) => {
    act.current = act.current.filter((x) => x !== a);
    if (a.end <= at) return;
    try { a.duck.gain.cancelScheduledValues(at); a.duck.gain.setTargetAtTime(0, at, Math.max(0.005, fade / 4)); a.src.stop(at + fade + 0.03); } catch { /* already stopped */ }
  };
  /** lo: the settings of a scene that sounds apart from the one shown (no memory, no slow reading, no network there) */
  const trigger = async (y = R(), sc?: Score, forced?: Plan, tip?: string, lo?: typeof L.current) => {
    // Differential, per sound: this sound may be made with the settings of the second state
    const ld = lo ?? (!forced && !sc ? difPick.current() : undefined);
    const l = ld ?? L.current;
    // sound objects, policy "wait": a new object does not enter before the ones sounding have reached their ending; it enters right then
    const asObj = objS.current.on && !forced && !sc && !lo;
    if (asObj && objS.current.pol === 'wait' && act.current.length) {
      const now = act.current[0].duck.context.currentTime;
      const till = Math.max(...act.current.map((a) => a.endingAt ?? 0));
      if (till > now + 0.02) {
        if (!om.current.waiting) {
          om.current.waiting = true;
          jTimers.current.push(window.setTimeout(() => { om.current.waiting = false; void trigRef.current(); }, (till - now) * 1000 + 15));
        }
        return;
      }
    }
    let nx: ObjNext | null = null;
    if (voices.current >= l.maxVoices) {
      // continuity: at the voice limit the oldest sound gives way (40 ms fade) instead of the new one being dropped
      const at = act.current.length ? act.current[0].duck.context.currentTime + 0.004 : 0;
      const old = l.contOn && !sc ? act.current.find((a) => a.end > at + 0.05) : undefined;
      if (!old) return;
      letGo(old, at, 0.04);
    }
    if (!forced && !sc && !lo && !inBurst.current) {
      const a = engS.current.accum;
      if (a.on && ++charge.current >= a.need) {
        charge.current = 0;
        for (let k = 1; k <= a.burst; k++) extra(k * a.gap);
      }
    }
    const draw = (yy: number, opt?: { item?: Item; semis?: number; fx?: FxSpec[] }) => drawWith(yy, opt, ld);
    let plan: Plan | null = null;
    let recurOf: { plan: Plan; n: number; done: boolean } | null = null;
    let fav: LikedChain | null = null;
    if (l.mode === 'memory' && !sc && !forced && !lo) {
      const m = mem.current;
      const idx = ++m.n;
      // an event stays eligible from recMin intervening events until recMax, then it is forgotten
      m.hist = m.hist.filter((h) => !h.done && idx - h.n - 1 <= l.recMax);
      const elig = m.hist.filter((h) => idx - h.n - 1 >= l.recMin);
      recurOf = elig.find(() => R() * 100 < Math.min(100, l.recProb * (l.recur / 50))) ?? null;
      if (recurOf) {
        const pp = recurOf.plan;
        const tot = Math.max(1, l.wEcho + l.wMut + l.wRel);
        const roll = R() * tot;
        let how: Relation = roll < l.wEcho ? 'echo' : roll < l.wEcho + l.wMut ? 'mutation' : 'relative';
        // Identity: the lower it is, the further a returning sound moves from its parent, and the more likely its effects are redrawn
        const k = (100 - l.ident) / 50;
        const rr2 = (a: number, b: number) => (a + R() * (b - a)) * k;
        const rf = (c: number, w: number) => c + (R() * 2 - 1) * w * k;
        const keepFx = R() * 100 < l.ident * 2;
        if (how === 'relative') {
          // a different sound of the same family, carrying the parent's effect character
          const kin = pp.item.familyId ? [...l.banks.P, ...l.banks.Q].filter((i) => i.familyId === pp.item.familyId && i.sourceId !== pp.item.sourceId) : [];
          if (kin.length) plan = draw(y, { item: kin[Math.floor(R() * kin.length)], semis: pp.semis + rr2(-2, 2), fx: keepFx ? pp.fx : undefined });
          else how = 'mutation';
        }
        if (!plan && how === 'mutation') plan = draw(y, { item: pp.item, semis: pp.semis + rr2(-7, 7), fx: keepFx ? pp.fx : undefined });
        if (!plan && how === 'echo') {
          const p = draw(y, { item: pp.item, semis: pp.semis + rr2(-0.4, 0.4), fx: pp.fx });
          if (p) {
            // the same sound back, nearly the same portion, level, path and space
            const tot2 = pp.item.buf.duration;
            const span = pp.sliced ? Math.min(tot2, pp.span * rf(1, 0.08)) : tot2;
            const off = pp.sliced ? Math.max(0, Math.min(tot2 - span, pp.off + rf(0, 0.03) * span)) : 0;
            const rt = route(pp.kind, 128, pp.kind === 'current' ? currentAt(span / p.rate, R() * 0.6 * (1 - l.together / 100)) : undefined);
            const curve = rt.x;
            for (let i = 0; i < curve.length; i++) curve[i] *= l.width / 100;
            plan = { ...p, off, span, dur: span / p.rate, sliced: pp.sliced, level: pp.level * rf(1, 0.1), tamed: pp.tamed, kind: pp.kind, curve, dist: rt.u, bal: pp.bal, noise: pp.noise, wet: Math.max(0, Math.min(1, pp.wet + rr2(-0.05, 0.05))), fadeIn: pp.fadeIn, fadeOut: pp.fadeOut };
          }
        }
        if (plan) {
          plan = { ...plan, parent: pp.eid, gen: pp.gen + 1, relation: how };
          recurOf.done = true;
        }
      }
    }
    // a share of the triggers plays a synthetic sound instead of a recording
    let isSyn = false;
    if (!forced && !plan && !sc && engS.current.syn.on && Math.random() * 100 < engS.current.syn.pct) {
      const sp = synthPlan(await engine.ensure(), l, y);
      if (sp === 'rest') return;
      if (sp) { if (asObj) { nx = objNext(l); plan = objShape(sp, nx, l, false); } else plan = sp; isSyn = true; }
    }
    if (forced) plan = forced;
    else if (!plan) {
      fav = !sc && !l.plain ? pickLiked() : null;
      if (asObj) nx = objNext(l);
      const o0 = fav ? { fx: fav.fx.map((f) => ({ ...f, p: [...f.p] })) } : sc && sc.steer && l.pitchOn ? { semis: (sc.z / 1.5) * l.pitch } : undefined;
      plan = draw(y, nx ? { ...(o0 ?? {}), ...(nx.semis !== undefined ? { semis: nx.semis } : {}), ...(nx.item ? { item: nx.item } : {}) } : o0);
      if (plan && fav) plan = withChain(plan, fav);
      if (plan && nx) plan = objShape(plan, nx, l, true);
    }
    if (!plan) return;
    // transposition off: no sound is transposed, also not an echo, a mutation or a journey's relative
    if (!l.pitchOn && plan.semis !== 0) plan = { ...plan, semis: 0, rate: 1, dur: plan.span };
    // Plain: no effect chain or noise, also on a returning sound
    if (l.plain && (plan.fx.length || plan.noise)) plan = { ...plan, fx: [], noise: undefined, squash: undefined };
    if (tip) plan = { ...plan, tip };
    // a returning sound keeps its identity: it is not re-processed at random
    if (fav) { if (fav.mods.length) plan = await bake(plan, ld, fav.mods); }
    else if (!forced && plan.relation === 'first' && l.modChance > 0 && R() * 100 < l.modChance && (plan.kind !== 'journey' || R() * 100 < l.journeyFx)) plan = await bake(plan, ld);
    // sounds with an effect chain can be set back too, by half as much
    if (!plan.depth && l.depthOn && l.depthFx && plan.fx.length) plan = { ...plan, depth: l.depth / 200, depthDb: l.depthDb / 2, depthRev: l.depthRev / 200 };
    if (sc) plan = fitToScore(plan, sc);
    // balance: a chain can make a sound much louder or quieter; the result is measured and brought back to the level the sound was meant to have
    if (l.balance && (plan.fx.length || plan.noise)) plan = await balanceChain(plan);
    // Metastable: the playback speed wanders a little along the sound; its length follows the average speed
    if (l.mode === 'metastable' && l.speedWander > 0 && !sc) {
      const depth = (l.speedWander / 100) * WANDER_CENTS;
      const w = wanderCurve(depth, plan.dur, R);
      let m = 0;
      for (const c of w) m += Math.pow(2, c / 1200);
      plan = { ...plan, wander: w, dur: plan.dur / (m / w.length) };
    }
    // capture what is played: rendered offline in the background, at most a few at a time so playing does not stutter
    if (capLive.current && !forced && capPending.current < 3) {
      capPending.current++;
      void capture(plan, 1 + Math.floor(Math.random() * 2 ** 30), 'live').catch(() => { /* skipped */ }).finally(() => { capPending.current--; });
    }
    if (l.mode === 'memory' && !lo && plan.gen < l.recDepth) {
      const m = mem.current;
      m.hist.push({ plan, n: m.n, done: false });
      while (m.hist.length > Math.max(1, Math.round(l.recPending * (l.recur / 50)))) m.hist.shift();
    }
    const ctx = await engine.ensure();
    let t0 = ctx.currentTime + 0.004;
    // grid: a share of the sounds waits for the next hit of the rhythm; sounds on a hit can be louder, the others quieter
    if (grid.current.on && !sc) {
      const g = grid.current;
      const nx = gridNext(t0);
      let onHit = nx.on;
      if (g.snap > 0 && nx.at !== null && nx.at - t0 < 4 && Math.random() * 100 < g.snap) { t0 = Math.max(t0, nx.at); onHit = true; }
      if (g.accent > 0) plan = { ...plan, level: plan.level * Math.pow(10, ((onHit ? 4 : -10) * (g.accent / 100)) / 20) };
    }
    // sound objects, policy "interrupt": the entering object takes the place of the ones sounding
    if (plan.obj && objS.current.pol === 'interrupt') for (const a of [...act.current]) letGo(a, t0, 0.12);
    if (l.contOn && !sc) {
      if (l.cont < 50) {
        // below 50 each new sound fades the ones before it out: 30 ms at 0 (replace), longer towards 50
        const f = fadeOfRelease(l.cont);
        for (const a of [...act.current]) letGo(a, t0, f);
      } else if (l.cont > 50) {
        // above 50 sounds enter and leave more slowly, so they lie over one another for longer (their length stays)
        const k = (l.cont - 50) / 50;
        plan = { ...plan, fadeIn: Math.max(plan.fadeIn, plan.dur * 0.15 * k), fadeOut: Math.max(plan.fadeOut, plan.dur * 0.4 * k) };
      }
    }
    const dest0 = getBand(ctx).input;
    // resonant body: a share of the sounds strikes the body instead of going straight out (their reverb follows how much of them is still heard directly)
    const struck = bd.current.on && !sc && bodyAwake() && Math.random() * 100 < bd.current.pct;
    // feedback network: a share of the other sounds is heard as it is and also enters the network; it can reorganise it
    const fbS = engS.current.fb;
    const toFb = !struck && fbS.on && !sc && Math.random() * 100 < fbS.send;
    const dest = struck ? getBody(ctx, dest0).input : toFb ? getRack(ctx).send : dest0;
    if (toFb && Math.random() * 100 < fbS.jump) getRack(ctx).jump();
    if (struck) plan = { ...plan, wet: plan.wet * (bd.current.dry / 100) };
    const conv = getReverb(ctx);
    // a noise sound can interrupt whatever else is sounding: by a chance, and by an amount (100% = cut off, less = pushed down)
    const now0 = act.current.filter((a) => a.end > t0);
    if (plan.noise && l.intrPct > 0 && R() * 100 < l.intrPct) {
      const keep = 1 - l.intrCut / 100;
      const back = t0 + Math.max(0.15, plan.dur * 0.9);
      const only = newS.current.intrOnly;
      const hit = now0.filter((a) => only === 'all' || (only === 'own' ? (a.layer === 'apart') === !!lo : a.layer === only));
      for (const a of hit) {
        a.duck.gain.cancelScheduledValues(t0);
        a.duck.gain.setTargetAtTime(keep, t0, 0.004);
        if (keep <= 0.001 && !l.intrBack) { try { a.src.stop(t0 + 0.03); } catch { /* already stopped */ } }
        else if (l.intrBack) a.duck.gain.setTargetAtTime(1, back, 0.25);
      }
      if (hit.length) setMsg({ text: `noise interrupts ${hit.length} sound${hit.length > 1 ? 's' : ''} (${l.intrCut}%)${hit.length < now0.length ? ` · ${now0.length - hit.length} left alone` : ''}` });
    }
    // Slow reading: this sound is read slowly with grains instead of played once
    if (l.mode === 'metastable' && !lo && l.slowOn && !sc && !isSyn && R() * 100 < l.slowChance) {
      voices.current++;
      const rp = plan;
      pointsOf(keyOf(rp.item), rp.item.buf);
      getReader(ctx).add(rp, t0, dest, conv, () => { voices.current--; });
      hearAt(ctx, t0);
      setLast(`slow reading ×${l.readSpeed.toFixed(2)} · ${rp.item.name} · reverb ${Math.round(rp.wet * 100)}%${rp.fx.length ? ` · chain: ${rp.fx.map((f) => f.text).join(' → ')}` : ''}`);
      return;
    }
    // change inside a sound: a share of the longer sounds passes a chain of its own whose settings travel over its life
    let out: AudioNode = dest;
    let inside: string[] = [];
    let innerSpec: Route['inner'] = null;
    const inn = newS.current;
    const innOk = INNER_KINDS.map((k) => k[0]).filter((k) => inn.innKinds[k]);
    if (inn.innOn && !sc && innOk.length && plan.dur >= inn.innMin && Math.random() * 100 < inn.innPct) {
      const pick = [...innOk].sort(() => Math.random() - 0.5).slice(0, 1 + Math.floor(Math.random() * Math.max(1, Math.min(inn.innMany, innOk.length))));
      const draws: number[] = [];
      const ch = makeInner(ctx, dest, t0, plan.dur, plan.tail, pick, inn.innOct, () => { const r = Math.random(); draws.push(r); return r; });
      innerSpec = { kinds: pick, oct: inn.innOct, draws };
      out = ch.input;
      inside = ch.names;
      window.setTimeout(ch.off, (t0 + plan.dur - ctx.currentTime + plan.tail) * 1000 + 600);
    }
    const layer: 'P' | 'Q' | 'apart' = lo ? 'apart' : l.banks.Q.some((i) => i === plan!.item) ? 'Q' : 'P';
    heardLog.current.push({ at: performance.now() + (t0 - ctx.currentTime) * 1000, name: plan.item.name, secs: Number(plan.dur.toFixed(2)), semis: Number(plan.semis.toFixed(1)), path: plan.kind, layer, chain: [...plan.mods, ...plan.fx.map((x) => x.text), ...(struck ? ['resonant body'] : []), ...(toFb ? ['feedback network'] : []), ...(inside.length ? [`inside: ${inside.join(' + ')}`] : [])], processors: plan.mods.length, how: plan.obj?.how ?? plan.relation, plan,
      route: { body: struck ? { ratios: [...(wake.current.ratios ?? [])], hz: wake.current.hz, n: bd.current.n, ring: bd.current.ring, dry: bd.current.dry, two: bd.current.two, db: bd.current.db } : null, fb: toFb, inner: innerSpec } });
    if (heardLog.current.length > 200) heardLog.current.splice(0, heardLog.current.length - 200);
    const v = playPlan(ctx, plan, t0, out, conv, cyc.current.on, cyc.current.dop);
    if (l.mode === 'metastable' && !lo) hearAt(ctx, t0);
    // a new sound enters at the front (just in front of the others); with "each new sound" it pushes them one step back
    act.current = [...now0, { duck: v.duck, src: v.src, end: t0 + plan.dur, born: t0, endingAt: plan.obj ? t0 + plan.dur - plan.obj.endSecs : undefined, ring: v.ring, place: -1, panAt: v.panAt, layer }];
    fieldEnd.current = Math.max(fieldEnd.current, performance.now() + (t0 - ctx.currentTime + plan.dur) * 1000);
    if (cyc.current.on && cyc.current.how === 'sound') {
      cycle(t0, false);
      // here the new sound is the one that takes the front, so the object travels with it
      const c = cyc.current;
      if (c.obj > 0 && act.current.length > 1 && Math.random() * 100 < c.obj) transit(ctx, t0, v.panAt ? v.panAt(t0) : 0);
    }
    if (recStart.current !== null) events.current.push({ t: Math.max(0, t0 - recStart.current), plan, sec: formSec.current });
    voices.current++;
    live.current.add(v.src);
    for (const o of v.oscs) live.current.add(o as unknown as AudioBufferSourceNode);
    v.src.onended = () => {
      voices.current--;
      live.current.delete(v.src);
      window.setTimeout(() => {
        v.nodes.forEach((n) => n.disconnect());
        for (const o of v.oscs) live.current.delete(o as unknown as AudioBufferSourceNode);
      }, plan.tail * 1000 + 150);
    };
    if (recStart.current !== null) setEvCount(events.current.length);
    // composite: a recording can get a synthetic layer of the same length
    if (!forced && !isSyn && !sc && engS.current.syn.on && Math.random() * 100 < engS.current.syn.layer) {
      const sp = synthPlan(ctx, l, y, plan.dur);
      if (sp && sp !== 'rest') void trigger(y, undefined, sp, undefined, lo);
    }
    setLast(`${plan.relation === 'first' ? '' : `↺ ${plan.relation} of ${plan.parent} (gen ${plan.gen}) · `}${plan.item.name}${plan.item.familyId ? ` [${plan.item.familyId}]` : ''} · ${plan.semis >= 0 ? '+' : ''}${plan.semis.toFixed(1)} st · ${TRAJ.find((t) => t[0] === plan.kind)?.[1]} · reverb ${Math.round(plan.wet * 100)}%${plan.mods.length ? ` · processed: ${plan.mods.join(' > ')}` : ''}${plan.tamed ? ` · tamed −${plan.tamed.toFixed(1)} dB` : ''}${plan.fx.length ? ` · chain: ${plan.fx.map((f) => f.text).join(' → ')}` : ''}`);
    // a journey reaches the far field at about the end of the sound: a related sound is triggered there
    if (plan.kind === 'journey' && l.journeyLink) {
      const jp = plan;
      jTimers.current.push(window.setTimeout(() => follow(jp, lo), Math.max(0, jp.dur * 1000 * 0.9)));
    }
  };

  /** the sound that answers a journey in the far field: a relative of the first (same family if there is one), starting far away where the journey ended */
  const follow = (pp: Plan, lo?: typeof L.current) => {
    const l = lo ?? L.current;
    const kin = pp.item.familyId ? [...l.banks.P, ...l.banks.Q].filter((i) => i.familyId === pp.item.familyId && i.sourceId !== pp.item.sourceId) : [];
    const item = kin.length ? kin[Math.floor(R() * kin.length)] : pp.item;
    const p = drawWith(R() * 0.5, { item, semis: pp.semis + (R() * 2 - 1) * 5 }, lo);
    if (!p) return;
    const starts: Traj[] = ['approach', 'diagIn1', 'diagIn2', 'spiralIn', 'zigIn'];
    const kind = starts[Math.floor(R() * starts.length)];
    const rt = route(kind, 128);
    // it begins at the side where the journey ended
    const from = pp.curve[pp.curve.length - 1];
    const curve = rt.x;
    for (let i = 0; i < curve.length; i++) { const t = i / (curve.length - 1); curve[i] = (curve[i] * (l.width / 100)) + (from - curve[0] * (l.width / 100)) * (1 - t); }
    void trigger(0.2, undefined, { ...p, kind, curve, dist: rt.u, wet: Math.max(p.wet, 0.3), parent: pp.eid, gen: pp.gen + 1, relation: kin.length ? 'relative' : 'echo' }, undefined, lo);
  };

  const weatherOn = weather !== 'off';
  // automatic random clattering
  useEffect(() => {
    if (!running) return;
    let alive = true;
    let timer = 0;
    const jit = () => 1 + ((R() * 2 - 1) * loose) / 100 * 0.95;
    if (mode === 'metastable' || weatherOn) {
      // the network (Metastable) and the weather tick every 20 ms on real elapsed time: they move the settings, set the rate through density,
      // and in Metastable a tip fires a sound at once
      const isMeta = mode === 'metastable';
      let last = performance.now();
      let accum = 0;
      let thr = jit();
      let lastTip = -Infinity;
      const id = window.setInterval(() => {
        if (!alive) return;
        const now = performance.now();
        const dt = Math.min(0.5, (now - last) / 1000);
        last = now;
        const q = L.current;
        let flips: ReturnType<typeof step> = [];
        const wt = isMeta ? reader.current?.waiting() ?? { n: 0, longest: 0 } : { n: 0, longest: 0 };
        if (isMeta) {
          if (!meta.current) meta.current = newMeta(() => R());
          if (!ear.current) ear.current = new Ear();
          // waiting at an edge raises the tension: up to 20 more over the longest wait (45 s when it is never)
          const bump = wt.n ? 20 * Math.min(1, wt.longest / (q.maxWait >= WAIT_NEVER ? 45 : Math.max(1, q.maxWait))) : 0;
          flips = step(meta.current, dt, { tension: Math.min(100, q.tension + bump) / 100, coupling: q.coupling / 100, germ: q.germ / 100 });
        }
        // the weather moves on, and can thin the triggering down to real silence
        let hs = 1;
        if (q.weather !== 'off') {
          wx.current.t += dt * WEATHER[q.weather].speed;
          const n = noiseOf(q.weatherSeed);
          hs = hush(n, q.weather, wx.current.t, q.together / 100);
          wLog.current.push({ at: now, e: weatherAt(n, q.weather, wx.current.t, 0, q.together / 100) });
          if (now - wLog.current[0].at > 31000) wLog.current = wLog.current.filter((p) => now - p.at <= 30000);
        }
        settle();
        accum += dt * rateRef.current * densityFactor(axesNow()) * hs;
        let fired = false;
        for (const f of flips) { tipAt.current[f.node] = now; lastFlip.current = { node: f.node, dir: f.dir, at: now }; tipLog.current.push({ at: now, node: f.node, dir: f.dir }); }
        if (tipLog.current.length && now - tipLog.current[0].at > 30000) tipLog.current = tipLog.current.filter((x) => now - x.at <= 30000);
        // while a reading waits at an edge, a tip releases it: the crossing is the event, no extra sound
        if (flips.length && wt.n > 0) { reader.current?.release(); fired = true; }
        else if (flips.length && now - lastTip >= 40) { lastTip = now; const f = flips[flips.length - 1]; void trigger(undefined, undefined, undefined, `${NODES[f.node]} ${f.dir > 0 ? 'up' : 'down'}`); fired = true; }
        if (accum >= thr) {
          if (!fired) void trigger();
          accum -= thr;
          thr = jit();
          // no backlog: never more than one sound owed
          accum = Math.min(accum, thr * 0.5);
        }
      }, 20);
      return () => { alive = false; window.clearInterval(id); };
    }
    const tick = () => {
      if (!alive) return;
      void trigger();
      const per = 1000 / (rateRef.current * densityFactor(fa.current));
      timer = window.setTimeout(tick, Math.max(8, per * jit()));
    };
    tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [running, rate, loose, mode, weatherOn, objOn, objRate]); // eslint-disable-line react-hooks/exhaustive-deps

  // depth cycle on a clock
  useEffect(() => {
    if (!running || !cycOn || cycHow !== 'clock') return;
    const id = window.setInterval(() => { void engine.ensure().then((ctx) => cycleRef.current(ctx.currentTime + 0.01, true, ctx)); }, Math.max(100, cycSecs * 1000));
    return () => window.clearInterval(id);
  }, [running, cycOn, cycHow, cycSecs]);

  // continuity above 50: when the sounding field is about to fall silent a new sound enters (at 100 at once, lower amounts wait longer between two such entries)
  useEffect(() => {
    if (!running || !contOn || cont <= 50) return;
    let lastFill = 0;
    const id = window.setInterval(() => {
      const q = L.current;
      if (!q.contOn || q.cont <= 50) return;
      const k = (q.cont - 50) / 50;
      const now = performance.now();
      if (fieldEnd.current - now > 60 + 500 * k) return;
      if (now - lastFill < Math.max(150, (1 - k) * 2000)) return;
      lastFill = now;
      void trigRef.current();
    }, 50);
    return () => window.clearInterval(id);
  }, [running, contOn, cont]); // eslint-disable-line react-hooks/exhaustive-deps

  // pausing holds the slow readings where they are; starting again goes on from there
  useEffect(() => { if (running) reader.current?.resume(); else reader.current?.pause(); }, [running]);

  // entering Metastable starts a fresh network and ear; leaving it gives the settings back
  useEffect(() => {
    if (mode === 'metastable') { meta.current = newMeta(() => R()); ear.current = new Ear(); }
    else { meta.current = null; ear.current = null; }
    settle();
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps

  /** silences everything at once: the auto-trigger, every sounding voice, the reverb tail and the scrub deck */
  const stopAll = () => {
    fieldEnd.current = 0;
    setRunning(false);
    for (const n of [...live.current]) { try { n.stop(); } catch { /* already stopped */ } }
    live.current.clear();
    act.current = [];
    scoreStop.current?.();
    textStop.current?.();
    formStop.current?.();
    jTimers.current.forEach((t) => window.clearTimeout(t));
    jTimers.current = [];
    mem.current = { n: 0, hist: [] };
    reader.current?.stop();
    // Metastable: a fresh system next time, no readings left waiting
    hearTimers.current.forEach((t) => window.clearTimeout(t));
    hearTimers.current.clear();
    if (analyser.current) { analyser.current.disconnect(); analyser.current = null; }
    if (L.current.mode === 'metastable') { meta.current = newMeta(() => R()); ear.current = new Ear(); settle(); }
    if (reverb.current) { reverb.current.conv.disconnect(); reverb.current.eq.nodes.forEach((n) => n.disconnect()); reverb.current = null; }
    if (band.current) { band.current.input.disconnect(); band.current.nodes.forEach((n) => n.disconnect()); band.current = null; }
    if (furnace.current) { const fz = furnace.current; furnace.current = null; fz.node?.port.postMessage({ on: false, reset: true, dead: true }); for (const n of [fz.fin, fz.dry, fz.wet, fz.node]) n?.disconnect(); }
    if (cq.current) { window.clearInterval(cq.current.timer); cq.current.input.disconnect(); cq.current.filters.forEach((f) => f.disconnect()); cq.current = null; }
    if (outG.current) { outG.current.disconnect(); outG.current = null; }
    if (gateG.current) { gateG.current.disconnect(); gateG.current = null; }
    if (rack.current) { rack.current.stop(); rack.current = null; }
    if (micStream.current) { micStream.current.getTracks().forEach((t) => t.stop()); micStream.current = null; setMicOn(false); }
    charge.current = 0;
    om.current = { n: 0, run: 0, runLen: 4, st: null, home: null, waiting: false };
    if (body.current) { window.clearInterval(body.current.timer); body.current.nodes.forEach((n) => n.disconnect()); body.current = null; }
    gridT0.current = null;
    deck.release();
    deck.pause();
  };
  const stopRef = useRef(stopAll);
  stopRef.current = stopAll;
  useEffect(() => () => { stopRef.current(); }, []);
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { stopRef.current(); return; }
      // the spacebar stops too, also in a silent moment between sounds (while something sounds, the app's own handler has already stopped it)
      const t = e.target as HTMLElement | null;
      if (e.code !== 'Space' || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && t.tagName && (/^(TEXTAREA|SELECT|BUTTON)$/.test(t.tagName) || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range'))) return;
      e.preventDefault();
      stopRef.current();
    };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  }, []);

  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!(e.buttons & 1)) { lastPt.current = null; return; }
    const r = e.currentTarget.getBoundingClientRect();
    const prev = lastPt.current;
    lastPt.current = { x: e.clientX, y: e.clientY };
    if (!prev) return;
    acc.current += Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
    if (acc.current >= 30) { acc.current = 0; void trigger((e.clientY - r.top) / r.height); }
  };

  // Metastable keeps the last 20 s of what is heard while it runs, so a good moment can be kept after it happened
  useEffect(() => {
    if (!(running && mode === 'metastable')) return;
    let alive = true;
    const r = new TapRecorder(20);
    void (async () => {
      await engine.ensure();
      if (!alive || !engine.heard) return;
      await r.start(engine.heard);
      if (!alive) { r.stop(); return; }
      ring.current = r;
    })();
    return () => { alive = false; if (ring.current === r) ring.current = null; r.stop(); };
  }, [running, mode]);
  // Learning: the last 30 s heard are kept while Clatter runs, so a performance can be handed to the Learning screen
  const ringL = useRef<TapRecorder | null>(null);
  useEffect(() => {
    if (!running) return;
    let alive = true;
    const r = new TapRecorder(30);
    void (async () => {
      await engine.ensure();
      if (!alive || !engine.heard) return;
      await r.start(engine.heard);
      if (!alive) { r.stop(); return; }
      ringL.current = r;
    })();
    return () => { alive = false; if (ringL.current === r) ringL.current = null; r.stop(); };
  }, [running]);
  /** a played sound as it is written down for Learning (without the sound itself) */
  const evOf = (e: (typeof heardLog.current)[number], since: number) => ({ at: Number(((e.at - since) / 1000).toFixed(2)), name: e.name, secs: e.secs, semis: e.semis, path: e.path, layer: e.layer, chain: e.chain, processors: e.processors, how: e.how });
  /** hands the sounds of the last 30 s to Learning one by one: each is rendered on its own (as the DAW export does) and becomes an excerpt that can be rated and compared */
  const soundsToLearning = async () => {
    const since = performance.now() - 30000;
    let evs = heardLog.current.filter((e) => e.at >= since);
    if (!evs.length) { setMsg({ text: 'no sound was played in the last 30 seconds', error: true }); return; }
    const skipped = Math.max(0, evs.length - 40);
    evs = evs.slice(-40);
    try {
      const ctx0 = await engine.ensure();
      const sr = ctx0.sampleRate;
      const revP = L.current.rev;
      const revT = Math.min(14, revP.time * 1.15) + revP.pre / 1000;
      const ir = reverb.current && reverb.current.sig === revSig(revP) ? reverb.current.ir : makeIr(ctx0, revP);
      const parts: { ch: Float32Array[]; e: (typeof evs)[number] }[] = [];
      let total = 0;
      let noFurnace = false;
      for (let i = 0; i < evs.length && total < 600; i++) {
        setMsg({ text: `rendering sound ${i + 1} of ${evs.length} for Learning` });
        const pl = evs[i].plan;
        const rt = evs[i].route;
        const fz = fur.current;
        const furNow = fz.on && fz.amt > 0;
        const wet = pl.wet > 0 || (pl.depthRev ?? 0) > 0;
        // the body, the network and the furnace need a moment to settle before the sound enters; that lead is cut off afterwards
        const lead = rt.body || rt.fb || furNow ? 0.5 : 0;
        const rings = (rt.body ? Math.min(8, rt.body.ring * 1.5) : 0) + (rt.fb ? 4 : 0);
        const secs = lead + pl.dur + pl.tail + (wet ? Math.min(revT, 4) : 0) + rings + 0.1;
        const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(secs * sr)), sr);
        let end: AudioNode = oc.destination;
        if (furNow) {
          try {
            await oc.audioWorklet.addModule('/furnace-worklet.js?v=2');
            const amt = fz.amt / 100;
            const set = { on: true, drive: fz.drive / 100, fb: fz.fb / 100, speed: fz.motion / 100, cuts: fz.cuts / 100, dyn: fz.dyn / 100, allow: BURNERS.map((x) => fz.kinds[x[0]] !== false) };
            const fin = oc.createGain();
            const fdry = oc.createGain();
            const fwet = oc.createGain();
            fdry.gain.value = Math.cos((amt * Math.PI) / 2);
            fwet.gain.value = Math.sin((amt * Math.PI) / 2) * Math.pow(10, fz.db / 20);
            const node = new AudioWorkletNode(oc, 'furnace2', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', processorOptions: set });
            node.port.postMessage(set);
            fin.connect(fdry).connect(oc.destination);
            fin.connect(node).connect(fwet).connect(oc.destination);
            end = fin;
          } catch { noFurnace = true; }
        }
        const bus = makeBand(oc, end, { on: L.current.bandOn, f: L.current.bandF, w: L.current.bandW }).input;
        const cv = oc.createConvolver();
        cv.buffer = ir;
        cv.connect(makeRevEq(oc, revP, bus).input);
        let dry: AudioNode = bus;
        if (rt.body) dry = offlineBody(oc, bus, rt.body);
        else if (rt.fb) {
          const rk = new Rack(oc as unknown as AudioContext, bus, () => true);
          rk.apply(engS.current, false);
          rk.offline();
          dry = rk.send;
        }
        if (rt.inner) { const d = rt.inner.draws; let k = 0; dry = makeInner(oc, dry, lead, pl.dur, pl.tail, rt.inner.kinds, rt.inner.oct, () => d[k++] ?? 0.5).input; }
        playPlan(oc, pl, lead, dry, cv);
        const out = await oc.startRendering();
        // the lead and the silence after the last ringing are cut off
        const from = Math.floor(lead * sr);
        const c0 = out.getChannelData(0), c1 = out.getChannelData(1);
        let last = c0.length - 1;
        while (last > from + Math.floor(0.2 * sr) && Math.abs(c0[last]) < 2e-4 && Math.abs(c1[last]) < 2e-4) last--;
        const to = Math.min(c0.length, last + Math.floor(0.1 * sr));
        parts.push({ ch: [c0.slice(from, to), c1.slice(from, to)], e: evs[i] });
        total += (to - from) / sr + 0.3;
      }
      // one file with the sounds one after another (0.3 s apart), and one excerpt per sound
      const gap = Math.round(0.3 * sr);
      const len = parts.reduce((n, x) => n + x.ch[0].length + gap, 0);
      const all = [new Float32Array(len), new Float32Array(len)];
      const spans: [number, number][] = [];
      let o = 0;
      for (const x of parts) { all[0].set(x.ch[0], o); all[1].set(x.ch[1], o); spans.push([o / sr, (o + x.ch[0].length) / sr]); o += x.ch[0].length + gap; }
      const C = useCorpus.getState();
      const Lr = useLearn.getState();
      await C.load();
      await Lr.load();
      const w = await C.addWork(encodeWav(all, sr), { title: `Clatter sounds ${new Date().toLocaleString()}`, composer: 'Clatter (generated)', duration: len / sr, channelCount: 2, sampleRate: sr, licenceStatus: 'owned', sourceNotes: 'the sounds of a Clatter performance, each rendered on its own, kept for Learning', sourceFileName: '' });
      const act = useLearn.getState().active;
      const snap = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(settings).map(([k, [v]]) => [k, v])))) as Record<string, unknown>;
      parts.forEach((x, i) => {
        const seg = useCorpus.getState().addSegment(w.id, spans[i][0], spans[i][1]);
        const what = x.e.chain.join(' → ');
        useCorpus.getState().updateSegment(seg.id, { label: `${i + 1} · ${x.e.name}${what ? ` · ${what}` : ''}`.slice(0, 120) });
        Lr.setItem(seg.id, { origin: 'generated', settings: snap, made: { generator: 'clatter-learning 3', at: Date.now(), seconds: Number((spans[i][1] - spans[i][0]).toFixed(1)), model: useLearn.getState().model?.version ?? null, seed: 'not seeded: Clatter draws from the browser\'s random numbers', events: [evOf(x.e, since)] }, ...(act ? { experimentOf: act.expId } : {}) });
      });
      setMsg({ text: `${parts.length} sound${parts.length === 1 ? '' : 's'} of the last 30 s are in Learning, each as its own excerpt, with the body, the feedback network, the furnace and the change inside it where it had them${noFurnace ? ' (the furnace could not be loaded for the render and is missing)' : ''}${skipped ? ` (the ${skipped} oldest were left out: 40 at most)` : ''}` });
    } catch (e) { setMsg({ text: `the sounds could not be rendered: ${e instanceof Error ? e.message : String(e)}`, error: true }); }
  };
  /** hands the last 30 s heard to Learning: stored with the Corpus (never in the library), with the settings that made it */
  const toLearning = async () => {
    const take = ringL.current?.snapshot();
    if (!take) { setMsg({ text: 'nothing heard yet: start clattering first', error: true }); return; }
    const secs = take.channels[0].length / take.sampleRate;
    const C = useCorpus.getState();
    const Lr = useLearn.getState();
    await C.load();
    await Lr.load();
    const w = await C.addWork(take.blob, { title: `Clatter ${new Date().toLocaleString()}`, composer: 'Clatter (generated)', duration: secs, channelCount: take.channels.length, sampleRate: take.sampleRate, licenceStatus: 'owned', sourceNotes: 'a performance generated by Clatter, kept for Learning', sourceFileName: '' });
    const seg = useCorpus.getState().addSegment(w.id, 0, secs);
    const act = useLearn.getState().active;
    const since = performance.now() - secs * 1000;
    const made = { generator: 'clatter-learning 3', at: Date.now(), seconds: Number(secs.toFixed(1)), model: useLearn.getState().model?.version ?? null, seed: 'not seeded: Clatter draws from the browser\'s random numbers', events: heardLog.current.filter((e) => e.at >= since).map((e) => evOf(e, since)) };
    Lr.setItem(seg.id, { origin: 'generated', made, settings: JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(settings).map(([k, [v]]) => [k, v])))) as Record<string, unknown>, ...(act ? { experimentOf: act.expId } : {}) });
    setMsg({ text: `the last ${secs.toFixed(0)} s are in Learning${act ? ', as a result of the experiment' : ''}: rate and compare them there` });
  };
  /** an experiment sent from Learning: only the settings it names change; "undo random" brings the ones before it back */
  const learnPending = useLearn((x) => x.pending);
  const applyExperiment = () => {
    const p = useLearn.getState().takePending();
    if (!p) return;
    beforeRandom.current = Object.fromEntries(Object.entries(settings).map(([k, [v]]) => [k, v]));
    fxBefore.current = null;
    for (const [k, v] of Object.entries(p.patch)) {
      if (k === 'eng' && v && typeof v === 'object') {
        const cur = eng as unknown as Record<string, object>;
        const next: Record<string, object> = { ...cur };
        for (const [sec, val] of Object.entries(v as Record<string, object>)) next[sec] = { ...(cur[sec] ?? {}), ...val };
        setEng(cleanEng(next));
      } else if (k in settings) settings[k][1](v as never);
    }
    patchScene({ preset: '' });
    setMsg({ text: `experiment "${p.name}" applied · play, then "✚ to Learning" keeps the result · "↶ undo random" brings your settings back` });
  };
  /** saves the last 20 s heard to the library, with the Metastable settings and the tips inside that stretch */
  const keepThat = async () => {
    const take = ring.current?.snapshot();
    if (!take) { setMsg({ text: 'nothing heard yet: play in Metastable mode first', error: true }); return; }
    const secs = take.channels[0].length / take.sampleRate;
    const from = performance.now() - secs * 1000;
    const tips = tipLog.current.filter((x) => x.at >= from).map((x) => `${((x.at - from) / 1000).toFixed(2)}s ${NODES[x.node]} ${x.dir > 0 ? 'up' : 'down'}`);
    const crossings = crossLog.current.filter((x) => x.at >= from).map((x) => `${((x.at - from) / 1000).toFixed(2)}s ${x.file} @${x.point.toFixed(2)}s waited ${x.waited.toFixed(1)}s by ${x.by}`);
    const s = await addRendered({
      channels: take.channels, sampleRate: take.sampleRate, name: 'clatter_moment', parents: [], tags: ['metastable'],
      recipe: [{ module: 'Clatter (Metastable, kept)', params: { tension, coupling, germ, seconds: Number(secs.toFixed(2)), tipCount: tips.length, tips: tips.join(' | '), crossingCount: crossings.length, crossings: crossings.join(' | ').slice(0, 4000) } }],
    });
    setMsg({ text: `kept the last ${secs.toFixed(1)} s as ${s.name} (library, TRANSF) · ${tips.length} tips in it` });
  };

  const toggleRec = async () => {
    if (!recording) {
      await engine.ensure();
      if (!engine.heard) return;
      rec.current = new TapRecorder();
      await rec.current.start(engine.heard);
      events.current = [];
      setEvCount(0);
      recStart.current = (await engine.ensure()).currentTime;
      setRecording(true);
      return;
    }
    const take = rec.current?.stop();
    rec.current = null;
    recStart.current = null;
    setEvCount(events.current.length);
    setRecording(false);
    if (!take) { setMsg({ text: 'nothing was recorded', error: true }); return; }
    const s = await addRendered({ channels: take.channels, sampleRate: take.sampleRate, name: 'clatter', parents: [], tags: [], recipe: [{ module: 'Clatter (played)', params: { rate, pitch, revMax, banks: `${banks.P.length}+${banks.Q.length}` } }] });
    useApp.getState().setLibraryTab('TRANSF');
    setMsg({ text: `saved ${s.name} to the library · ${events.current.length} sounds captured for stem export` });
  };

  const exportStems = async () => {
    const evs = events.current.filter((e) => e.plan.item.vocal?.ok !== false);
    const heldBack = events.current.length - evs.length;
    if (!evs.length && heldBack) { setMsg({ text: `every sound in this performance is a vocal gesture whose rights are not established (${heldBack}); set its source in the Collect screen first`, error: true }); return; }
    if (!evs.length) { setMsg({ text: 'record a performance first: every sound triggered while recording is kept for the export', error: true }); return; }
    try {
      const ctx0 = await engine.ensure();
      const sr = ctx0.sampleRate;
      const revP = L.current.rev;
      const revT = Math.min(14, revP.time * 1.15) + revP.pre / 1000;
      const lenOf = (pl: Plan) => pl.dur + pl.tail + (withReverb && (pl.wet > 0 || (pl.depthRev ?? 0) > 0) ? revT : 0) + 0.1;
      const ir = reverb.current && reverb.current.sig === revSig(revP) ? reverb.current.ir : makeIr(ctx0, revP);
      const files: { name: string; data: Uint8Array }[] = [];
      const csv: string[] = ['file,start_s,source,semitones,trajectory,reverb_pct,tamed_db,effects,event_id,source_id,family,parent_event,generation,relation,dur_s,onset_ms,peak_pos,tail_ratio,peak_db,role,portion_start_pct,portion_end_pct,ipa,vocal_category,punct_roles,form_section,tip'];
      const render = async (items: { t: number; plan: Plan }[], seconds: number) => {
        const oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(seconds * sr)), sr);
        const bus = makeBand(oc, oc.destination, { on: L.current.bandOn, f: L.current.bandF, w: L.current.bandW }).input;
        let wetIn: AudioNode = bus;
        if (withReverb) { const cv = oc.createConvolver(); cv.buffer = ir; const eq = makeRevEq(oc, revP, bus); cv.connect(eq.input); wetIn = cv; }
        const none = oc.createGain();
        none.gain.value = 0;
        none.connect(bus);
        for (const it of items) playPlan(oc, it.plan, it.t, bus, withReverb ? wetIn : none);
        const out = await oc.startRendering();
        return Array.from({ length: 2 }, (_, c) => out.getChannelData(c));
      };
      const wav = async (ch: Float32Array[], title: string) => new Uint8Array(await encodeWav(ch, sr, [], { bits, info: { INAM: title, ISFT: 'unPOINT' } }).arrayBuffer());
      const clean = (n: string) => n.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_').slice(0, 40);
      const relCols = (pl: Plan) => [pl.eid, pl.item.sourceId, pl.item.familyId ?? '', pl.parent ?? '', pl.gen, pl.relation].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
      /** envelope measurements that let Compose tell an attack from a continuation or an ending; only measured when the sound has its own file */
      const featCols = (pl: Plan, f: Feat | null) => {
        const tot = Math.max(1e-6, pl.item.buf.duration);
        const a = pl.sliced ? (pl.off / tot) * 100 : 0;
        const b = pl.sliced ? ((pl.off + pl.span) / tot) * 100 : 100;
        const m = f ? [f.dur.toFixed(3), f.onsetMs.toFixed(0), f.peakPos.toFixed(3), f.tailRatio.toFixed(3), f.peakDb.toFixed(1), roleFrom(f)] : ['', '', '', '', '', ''];
        return [...m, a.toFixed(1), b.toFixed(1)].join(',');
      };
      const vocCols = (pl: Plan) => [pl.item.vocal?.ipa ?? '', pl.item.vocal?.cat ?? '', pl.item.vocal?.roles ?? ''].map((v) => `"${v.replace(/"/g, '""')}"`).join(',');
      const fxText = (pl: Plan) => [...pl.mods, ...pl.fx.map((f) => f.text)].join(' > ');
      if (exportMode === 'each') {
        for (let i = 0; i < evs.length; i++) {
          setExporting(`rendering ${i + 1} / ${evs.length}`);
          const e = evs[i];
          const name = `${String(i + 1).padStart(3, '0')}_t${e.t.toFixed(3)}s_${clean(e.plan.item.name)}.wav`;
          const ch = await render([{ t: 0, plan: e.plan }], lenOf(e.plan));
          // measured on the sound itself, not on the reverb tail that follows it
          const feat = analyse(ch.map((c) => c.subarray(0, Math.min(c.length, Math.ceil((e.plan.dur + 0.05) * sr)))), sr);
          files.push({ name, data: await wav(ch, name) });
          csv.push(`${name},${e.t.toFixed(3)},${e.plan.item.name},${e.plan.semis.toFixed(2)},${e.plan.kind},${Math.round(e.plan.wet * 100)},${e.plan.tamed.toFixed(1)},${fxText(e.plan)},${relCols(e.plan)},${featCols(e.plan, feat)},${vocCols(e.plan)},"${(e.sec ?? '').replace(/"/g, '""')}",${e.plan.tip ?? ''}`);
        }
      } else {
        // greedy packing: a sound goes on the first track that is free at its start; when all tracks are busy it joins the one that frees up first
        const end = Math.max(...evs.map((e) => e.t + lenOf(e.plan)));
        const tracks: { free: number; items: Ev[] }[] = [];
        for (const e of [...evs].sort((x, y) => x.t - y.t)) {
          let tr = tracks.find((k) => k.free <= e.t);
          if (!tr) {
            if (tracks.length < maxTracks) { tr = { free: 0, items: [] }; tracks.push(tr); }
            else tr = tracks.reduce((m, k) => (k.free < m.free ? k : m));
          }
          tr.items.push(e);
          tr.free = Math.max(tr.free, e.t + lenOf(e.plan));
        }
        for (let i = 0; i < tracks.length; i++) {
          setExporting(`rendering track ${i + 1} / ${tracks.length}`);
          const name = `track_${String(i + 1).padStart(2, '0')}.wav`;
          files.push({ name, data: await wav(await render(tracks[i].items.map((e) => ({ t: e.t, plan: e.plan })), end), name) });
          for (const e of tracks[i].items) csv.push(`${name},${e.t.toFixed(3)},${e.plan.item.name},${e.plan.semis.toFixed(2)},${e.plan.kind},${Math.round(e.plan.wet * 100)},${e.plan.tamed.toFixed(1)},${fxText(e.plan)},${relCols(e.plan)},${featCols(e.plan, null)},${vocCols(e.plan)},"${(e.sec ?? '').replace(/"/g, '""')}",${e.plan.tip ?? ''}`);
        }
      }
      files.push({ name: 'sounds.csv', data: new TextEncoder().encode(csv.join('\n')) });
      save(makeZip(files), exportMode === 'each' ? 'clatter_sounds.zip' : 'clatter_tracks.zip');
      setMsg({ text: `exported ${files.length - 1} ${exportMode === 'each' ? 'sounds, one file each' : 'tracks'} from ${evs.length} triggered sounds${heldBack ? ` · ${heldBack} left out: vocal gestures with no established rights` : ''}` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'export failed', error: true });
    }
    setExporting(null);
  };

  /** gives the matching bank sounds a family (empty name clears it); library sounds also get the tag in the library */
  const assignFamily = (match: (i: Item) => boolean, libIds: string[] = []) => {
    const name = famName.trim();
    const ids = new Set(libIds);
    for (const b of ['P', 'Q'] as const) for (const i of banks[b]) if (match(i) && sounds.some((x) => x.id === i.sourceId)) ids.add(i.sourceId);
    for (const id of ids) {
      const x = sounds.find((y) => y.id === id);
      if (!x) continue;
      const tags = x.tags.filter((t) => !t.startsWith('family:'));
      if (name) tags.push(`family:${name}`);
      useApp.getState().updateSound(id, { tags });
    }
    setBanks((bk) => ({
      P: bk.P.map((i) => (match(i) || ids.has(i.sourceId) ? { ...i, familyId: name || undefined } : i)),
      Q: bk.Q.map((i) => (match(i) || ids.has(i.sourceId) ? { ...i, familyId: name || undefined } : i)),
    }));
    setFamOnly('');
    setMsg({ text: name ? `family "${name}" assigned` : 'family cleared' });
  };
  const famCounts = new Map<string, number>();
  for (const i of [...banks.P, ...banks.Q]) if (i.familyId) famCounts.set(i.familyId, (famCounts.get(i.familyId) ?? 0) + 1);
  const libFams = [...new Set(sounds.map((x) => famOf(x.tags)).filter((f): f is string => !!f))];

  const bankPanel = (b: 'P' | 'Q') => (
    <Panel title={`Bank ${b} · ${banks[b].length} sounds`} aside={<Button small onClick={() => setBanks((x) => ({ ...x, [b]: [] }))}>Clear</Button>}>
      <label style={{ display: 'inline-block' }}>
        <input
          type="file"
          multiple
          // @ts-expect-error non-standard attribute that lets the browser pick a whole folder
          webkitdirectory=""
          style={{ display: 'none' }}
          onChange={(e) => { void load(b, e.target.files); e.target.value = ''; }}
        />
        <span className="btn" style={{ border: '1px solid var(--line-strong)', padding: '6px 12px', cursor: 'pointer', display: 'inline-block' }}>Upload a folder into bank {b}</span>
      </label>
      <label style={{ display: 'inline-block', marginLeft: 8 }}>
        <input type="file" multiple accept="audio/*,.aif,.aiff,.aifc" style={{ display: 'none' }} onChange={(e) => { void load(b, e.target.files); e.target.value = ''; }} />
        <span className="btn" style={{ border: '1px solid var(--line-strong)', padding: '6px 12px', cursor: 'pointer', display: 'inline-block' }}>or add files</span>
      </label>
      <Button small onClick={() => void addFromLibrary(b)} title="adds the sounds ticked in the list below and the ones selected in the library on the left">+ ticked / selected library sounds ({new Set([...picked, ...selection]).size})</Button>
      <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
        <select className="select" value={vCat} onChange={(e) => setVCat(e.target.value)} aria-label="vocal category"><option value="">all vocal categories</option>{[...new Set([...CATEGORIES, ...sounds.filter(isVocal).map((x) => x.vocal?.category ?? '')])].filter(Boolean).map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <select className="select" value={vRole} onChange={(e) => setVRole(e.target.value)} aria-label="punctuation role"><option value="">any role</option>{PUNCT.map(([r]) => <option key={r} value={r}>{r}</option>)}</select>
        <Button small onClick={() => void addFromLibrary(b, sounds.filter((x) => isVocal(x) && (!vCat || x.vocal?.category === vCat) && (!vRole || (x.punct ?? []).includes(vRole))))} title="adds the library's vocal gestures of that category and role (all of them when both are left open)">+ vocal gestures ({sounds.filter((x) => isVocal(x) && (!vCat || x.vocal?.category === vCat) && (!vRole || (x.punct ?? []).includes(vRole))).length})</Button>
      </span>
      {banks[b].length === 0 ? <div style={{ fontSize: 12, marginTop: 6 }}>empty</div> : (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Level of each sound (double-click a slider: back to 0 dB)</span>
            <Button small title="takes the silence off the start and the end of every sound in this bank (the files and the library are not touched)" onClick={() => {
              let n = 0;
              let secs = 0;
              const next = banks[b].map((it) => { const t = trimSilence(it, trimDb); if (!t) return it; n++; secs += it.buf.duration - t.buf.duration; return t; });
              if (n) setBanks((x) => ({ ...x, [b]: next }));
              setMsg({ text: n ? `bank ${b}: silence trimmed from ${n} sound${n > 1 ? 's' : ''} (${secs.toFixed(1)} s taken off)` : `bank ${b}: no silence to trim at ${trimDb} dB` });
            }}>✂ trim silence</Button>
            <select className="select" value={trimDb} onChange={(e) => setTrimDb(Number(e.target.value))} aria-label="silence is quieter than" title="silence is anything quieter than this, below the sound's own peak">
              {[-30, -40, -50, -60, -70].map((d) => <option key={d} value={d}>{d} dB</option>)}
            </select>
            {banks[b].some((i) => i.cut) && <Button small onClick={() => setBanks((x) => ({ ...x, [b]: x[b].map(untrim) }))} title="the whole sounds again">undo trim</Button>}
            {banks[b].some((i) => i.gain) && <Button small onClick={() => setBanks((x) => ({ ...x, [b]: x[b].map((it) => (it.gain ? { ...it, gain: 0 } : it)) }))}>all to 0 dB</Button>}
          </div>
          <div style={{ maxHeight: 220, overflow: 'auto', fontSize: 12, lineHeight: 1.5, marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {banks[b].map((it, k) => {
              const setGain = (v: number) => setBanks((x) => ({ ...x, [b]: x[b].map((o, j) => (j === k ? { ...o, gain: v } : o)) }));
              return (
                <div key={`${it.sourceId}:${k}`} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Button small active={hearing === `bank:${b}:${k}`} onClick={() => void hearBuf(`bank:${b}:${k}`, () => it.buf, itemGain(it) || 1)} title={`hear ${it.name} on its own, at its level in the bank; press again to stop`}>{hearing === `bank:${b}:${k}` ? '■' : '▶'}</Button>
                  <span style={{ flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: (it.gain ?? 0) <= -40 ? 0.45 : 1 }} title={it.name}>{it.cut ? '✂ ' : ''}{it.name} · {it.buf.duration.toFixed(1)} s</span>
                  <input type="range" min={-40} max={6} step={1} value={it.gain ?? 0} onChange={(e) => setGain(Number(e.target.value))} onDoubleClick={() => setGain(0)} style={{ width: 130 }} aria-label={`level of ${it.name}`} />
                  <span style={{ width: 48, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{(it.gain ?? 0) <= -40 ? 'off' : `${(it.gain ?? 0) > 0 ? '+' : ''}${it.gain ?? 0} dB`}</span>
                  <Button small onClick={() => setBanks((x) => ({ ...x, [b]: x[b].filter((_, j) => j !== k) }))} title={`remove ${it.name} from bank ${b} (the file and the library are not touched)`}>×</Button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Panel>
  );

  /** every setting a preset holds (the sounds in the banks are not part of it) */
  const settings: Record<string, [unknown, (v: never) => void]> = {
    mix: [mix, setMix], rate: [rate, setRate], loose: [loose, setLoose], maxVoices: [maxVoices, setMaxVoices], pitch: [pitch, setPitch], pitchOn: [pitchOn, setPitchOn],
    trajOn: [trajOn, (v: Record<Traj, boolean>) => setTrajOn((c) => ({ ...c, ...v }))], noisePct: [noisePct, setNoisePct], outDb: [outDb, setOutDb], cqOn: [cqOn, setCqOn], cqAmt: [cqAmt, setCqAmt], cqMax: [cqMax, setCqMax], cqTilt: [cqTilt, setCqTilt], intrPct: [intrPct, setIntrPct], intrCut: [intrCut, setIntrCut], intrBack: [intrBack, setIntrBack], noiseAmt: [noiseAmt, setNoiseAmt], noiseDb: [noiseDb, setNoiseDb], noiseMix: [noiseMix, setNoiseMix], noiseLo: [noiseLo, setNoiseLo], noiseHi: [noiseHi, setNoiseHi], noiseSpeed: [noiseSpeed, setNoiseSpeed], noiseOn: [noiseOn, (v: Record<NoiseKind, boolean>) => setNoiseOn((c) => ({ ...c, ...v }))], balance: [balance, setBalance], journeyFx: [journeyFx, setJourneyFx], journeyLink: [journeyLink, setJourneyLink], tremDepth: [tremDepth, setTremDepth], dopSt: [dopSt, setDopSt], distAmt: [distAmt, setDistAmt], width: [width, setWidth], revMin: [revMin, setRevMin], revMax: [revMax, setRevMax], rev: [rev, (v: RevP) => setRevState({ ...REV0, ...v })],
    slice: [slice, setSlice], sliceMin: [sliceMin, setSliceMin], sliceMax: [sliceMax, setSliceMax], fadeOn: [fadeOn, setFadeOn], fadeMin: [fadeMin, setFadeMin], fadeMax: [fadeMax, setFadeMax],
    mode: [mode, setMode], tension: [tension, setTension], coupling: [coupling, setCoupling], germ: [germ, setGerm], slowOn: [slowOn, setSlowOn], slowChance: [slowChance, setSlowChance], readSpeed: [readSpeed, setReadSpeed], handPts: [handPts, setHandPts], crossSpeed: [crossSpeed, setCrossSpeed], maxWait: [maxWait, setMaxWait], dropPct: [dropPct, setDropPct], speedWander: [speedWander, setSpeedWander], weather: [weather, setWeather], together: [together, setTogether], kinship: [kinship, setKinship], squashOn: [squashOn, setSquashOn], squash: [squash, setSquash], plain: [plain, setPlain], weatherSeed: [weatherSeed, setWeatherSeed], vary: [vary, setVary], ident: [ident, setIdent], recur: [recur, setRecur], recProb: [recProb, setRecProb], recMin: [recMin, setRecMin], recMax: [recMax, setRecMax],
    recDepth: [recDepth, setRecDepth], recPending: [recPending, setRecPending], wEcho: [wEcho, setWEcho], wMut: [wMut, setWMut], wRel: [wRel, setWRel],
    depthOn: [depthOn, setDepthOn], depth: [depth, setDepth], depthFx: [depthFx, setDepthFx], depthDb: [depthDb, setDepthDb], depthRev: [depthRev, setDepthRev],
    bandOn: [bandOn, setBandOn], bandF: [bandF, setBandF], bandW: [bandW, setBandW],
    fxOn: [fxOn, setFxOn], fxChance: [fxChance, setFxChance], fxMax: [fxMax, setFxMax], tameOn: [tameOn, setTameOn], tameChance: [tameChance, setTameChance], tameMin: [tameMin, setTameMin], tameMax: [tameMax, setTameMax],
    modChance: [modChance, setModChance], modMax: [modMax, setModMax], modWild: [modWild, setModWild], modSecs: [modSecs, setModSecs], modTabs: [modTabs, setModTabs], modOff: [modOff, setModOff],
    norm: [norm, setNorm], target: [target, setTarget],
    objOn: [objOn, setObjOn], objRate: [objRate, setObjRate], objPol: [objPol, setObjPol], objLife: [objLife, setObjLife], objEnd: [objEnd, setObjEnd], objRun: [objRun, setObjRun], objMove: [objMove, setObjMove], objEdits: [objEdits, setObjEdits],
    objW: [objW, (v: typeof objW) => setObjW((c) => ({ ...c, ...v }))], objInh: [objInh, (v: typeof objInh) => setObjInh((c) => ({ ...c, ...v }))],
    eng: [eng, (v: EngSpec) => setEng(cleanEng(v))],
    bodyOn: [bodyOn, setBodyOn], bodyPct: [bodyPct, setBodyPct], bodyDry: [bodyDry, setBodyDry], bodyKind: [bodyKind, setBodyKind], bodyHz: [bodyHz, setBodyHz], bodyN: [bodyN, setBodyN], bodyRing: [bodyRing, setBodyRing], bodyDrift: [bodyDrift, setBodyDrift], bodyTwo: [bodyTwo, setBodyTwo], bodyDb: [bodyDb, setBodyDb], bodyPres: [bodyPres, setBodyPres], bodyEp: [bodyEp, setBodyEp], bodyVary: [bodyVary, setBodyVary],
    durOn: [durOn, setDurOn], durFrag: [durFrag, setDurFrag], durGest: [durGest, setDurGest], durDev: [durDev, setDurDev], durSpread: [durSpread, setDurSpread], durBias: [durBias, setDurBias], contOn: [contOn, setContOn], cont: [cont, setCont],
    gridOn: [gridOn, setGridOn], gridHits: [gridHits, setGridHits], gridSteps: [gridSteps, setGridSteps], gridRot: [gridRot, setGridRot], gridMs: [gridMs, setGridMs], grid2: [grid2, setGrid2], gridHits2: [gridHits2, setGridHits2], gridSteps2: [gridSteps2, setGridSteps2], gridRot2: [gridRot2, setGridRot2], gridSnap: [gridSnap, setGridSnap], gridAccent: [gridAccent, setGridAccent], gridGate: [gridGate, setGridGate], gridSmooth: [gridSmooth, setGridSmooth],
    furOn: [furOn, setFurOn], furAmt: [furAmt, setFurAmt], furDrive: [furDrive, setFurDrive], furFb: [furFb, setFurFb], furMotion: [furMotion, setFurMotion], furCuts: [furCuts, setFurCuts], furDb: [furDb, setFurDb], furDyn: [furDyn, setFurDyn], furKinds: [furKinds, setFurKinds],
    binOn: [binOn, setBinOn], binAround: [binAround, setBinAround], cycOn: [cycOn, setCycOn], cycHow: [cycHow, setCycHow], cycSecs: [cycSecs, setCycSecs], cycGlide: [cycGlide, setCycGlide], cycFar: [cycFar, setCycFar], cycBack: [cycBack, setCycBack], cycStr: [cycStr, setCycStr], cycDop: [cycDop, setCycDop], cycRev: [cycRev, setCycRev], cycObj: [cycObj, setCycObj], cycObjDb: [cycObjDb, setCycObjDb],
    form: [form, (v: FormSpec) => setForm(cleanSpec(v))],
    trav: [trav, (v: TravelSpec) => setTrav(cleanTravel(v))],
    intrOnly: [intrOnly, setIntrOnly], innOn: [innOn, setInnOn], innPct: [innPct, setInnPct], innOct: [innOct, setInnOct], innMin: [innMin, setInnMin], innKinds: [innKinds, (v: Record<InnerKind, boolean>) => setInnKinds(cleanInner(v))], innMany: [innMany, setInnMany], innMorph: [innMorph, setInnMorph], linkOn: [linkOn, setLinkOn], linkHow: [linkHow, setLinkHow], linkSecs: [linkSecs, setLinkSecs],
    dif: [dif, (v: DifSpec) => setDif(cleanDif(v))],
    famOnly: [famOnly, setFamOnly], leanPct: [leanPct, setLean],
  };
  /** all but the newest sounding voice stop at once (the reverb tail and the feedback network ring on) */
  const cutToOne = () => {
    const all = [...act.current];
    if (all.length < 2) return;
    const now = all[0].duck.context.currentTime;
    for (const a of all.slice(0, -1)) letGo(a, now, 0.03);
  };
  const setRef = useRef(settings);
  setRef.current = settings;
  const cutRef = useRef(cutToOne);
  cutRef.current = cutToOne;
  // Travel: while Clatter plays, each lane moves its setting; it begins when Clatter starts, or when the travel is changed
  useEffect(() => {
    if (!running || !trav.on) return;
    const lanes = trav.lanes.filter((l) => l.on);
    if (!lanes.length) return;
    const t0 = performance.now();
    const last = lanes.map(() => NaN);
    const seen = lanes.map(() => 0);
    let id = 0;
    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      let all = true;
      lanes.forEach((l, i) => {
        const p = laneAt(l, t);
        if (p.arrived > seen[i]) { seen[i] = p.arrived; if (l.then === 'cut') cutRef.current(); }
        if (p.value !== last[i]) { last[i] = p.value; setRef.current[l.key]?.[1](p.value as never); }
        if (!p.done) all = false;
      });
      if (all) window.clearInterval(id);
    };
    id = window.setInterval(tick, 250);
    tick();
    return () => window.clearInterval(id);
  }, [running, trav, travGo]);
  const keepPresets = (next: typeof presets) => { setPresets(next); try { localStorage.setItem('unpoint.clatter.presets', JSON.stringify(next)); } catch { setMsg({ text: 'the browser would not store the presets: use "export presets" to keep them', error: true }); } };
  /** a preset's Load also puts the sounds it was stored with back in the banks */
  const [presetSounds, setPresetSounds] = useState(() => { try { return localStorage.getItem('unpoint.clatter.presetsounds') !== '0'; } catch { return true; } });
  useEffect(() => { try { localStorage.setItem('unpoint.clatter.presetsounds', presetSounds ? '1' : '0'); } catch { /* not kept */ } }, [presetSounds]);
  /** the banks as they were before a preset replaced them */
  const banksBefore = useRef<{ P: Item[]; Q: Item[] } | null>(null);
  const [canUnbank, setCanUnbank] = useState(false);
  /** the sounds in the banks, as a preset remembers them; a sound that is not in the library is copied into the browser's storage */
  const bankRefs = async () => {
    const ref = async (it: Item): Promise<BankRef> => {
      const lib = sounds.some((x) => x.id === it.sourceId);
      if (!lib && !(await store.hasClatterFile(it.sourceId))) {
        const src = it.whole ?? it.buf;
        const ch = Array.from({ length: src.numberOfChannels }, (_, c) => src.getChannelData(c));
        await store.saveClatterFile(it.sourceId, encodeWav(ch, src.sampleRate, [], { bits: 24, info: { INAM: it.name, ISFT: 'unPOINT' } }));
      }
      return { id: it.sourceId, name: it.name, lib, ...(it.gain ? { gain: it.gain } : {}), ...(it.cut ? { cut: it.cut } : {}) };
    };
    return { P: await Promise.all(banks.P.map(ref)), Q: await Promise.all(banks.Q.map(ref)) };
  };
  const refSig = (r: { id: string; gain?: number; cut?: [number, number] }) => `${r.id}|${r.gain ?? 0}|${r.cut ? r.cut.join('-') : ''}`;
  /** the sounds a preset was stored with go back into the banks of the scene shown */
  const soundsBack = async (name: string, quiet = false) => {
    const p = presets.find((x) => x.name === name);
    if (!p) return;
    if (!p.banks) { if (!quiet) setMsg({ text: `preset "${name}" was stored before presets remembered their sounds: put its sounds in the banks and press Store to add them`, error: true }); return; }
    const want = p.banks;
    const same = (['P', 'Q'] as const).every((b) => want[b].length === banks[b].length && want[b].every((r, i) => refSig(r) === refSig({ id: banks[b][i].sourceId, gain: banks[b][i].gain, cut: banks[b][i].cut })));
    if (same) { if (!quiet) setMsg({ text: `the banks already hold the sounds of "${name}"` }); return; }
    setLoading(`bringing back the sounds of "${name}"`);
    try {
      const have = [...banks.P, ...banks.Q];
      let missing = 0;
      const itemOf = async (r: BankRef): Promise<Item | null> => {
        // already in the banks, cut the same way: used as it is
        const here = have.find((it) => it.sourceId === r.id && (it.cut ? it.cut.join('-') : '') === (r.cut ? r.cut.join('-') : ''));
        if (here) return { ...here, gain: r.gain || undefined };
        let it: Item | null = null;
        if (r.lib) {
          const x = sounds.find((y) => y.id === r.id);
          const buf = x ? await getBuffer(x.id) : null;
          if (x && buf) it = { name: x.name, buf, sourceId: x.id, familyId: famOf(x.tags), vocal: vocOf(x), ...measure(buf), ...(r.gain ? { gain: r.gain } : {}) };
        } else {
          const blob = await store.loadClatterFile(r.id);
          if (blob) { try { const buf = await decodeBlob(blob); it = { name: r.name, buf, sourceId: r.id, ...measure(buf), ...(r.gain ? { gain: r.gain } : {}) }; } catch { it = null; } }
        }
        if (!it || !r.cut || !(r.cut[1] > r.cut[0])) return it;
        const part = cutBuffer(it.buf, r.cut[0], r.cut[1]);
        return { ...it, buf: part, whole: it.buf, cut: r.cut, ...measure(part) };
      };
      const bk: { P: Item[]; Q: Item[] } = { P: [], Q: [] };
      for (const b of ['P', 'Q'] as const) for (const r of want[b]) { const it = await itemOf(r); if (it) bk[b].push(it); else missing++; }
      if (!bk.P.length && !bk.Q.length) { setMsg({ text: `none of the sounds of "${name}" could be found (deleted from the library, or the browser's storage was cleared): the banks stay as they are`, error: true }); setLoading(null); return; }
      banksBefore.current = banks;
      setCanUnbank(true);
      setBanks(bk);
      setMsg({ text: `preset "${name}" loaded with its sounds: ${bk.P.length} in P, ${bk.Q.length} in Q${missing ? ` · ${missing} could not be found` : ''} · "↶ the sounds from before" brings the earlier banks back`, error: missing > 0 });
    } catch (e) {
      setMsg({ text: e instanceof Error ? `could not bring the sounds back: ${e.message}` : 'could not bring the sounds back', error: true });
    }
    setLoading(null);
  };
  const savePreset = async (as?: string) => {
    const name = (as ?? presetName).trim();
    if (!name) { setMsg({ text: 'give the preset a name first', error: true }); return; }
    let bk: { P: BankRef[]; Q: BankRef[] } | undefined;
    try { bk = await bankRefs(); } catch { bk = undefined; }
    // while the differential has the second state in the sliders, the preset still stores the first one
    const snap = { ...Object.fromEntries(Object.entries(settings).map(([k, [v]]) => [k, v])), ...(difIn.current && difBase.current ? difBase.current : {}) };
    keepPresets([...presets.filter((p) => p.name !== name), { name, at: Date.now(), s: JSON.parse(JSON.stringify(snap)) as Record<string, unknown>, ...(bk ? { banks: bk } : {}), fx: JSON.parse(JSON.stringify(fxChannel('clatter').st.chain)) as ModuleInstance[] }].sort((a, b) => a.name.localeCompare(b.name)));
    if (as === undefined) patchScene({ preset: name });
    setMsg(bk ? { text: `preset "${name}" stored: every setting, the FX channel and the ${bk.P.length + bk.Q.length} sounds in the banks` } : { text: `preset "${name}" stored, but its sounds could not be remembered (the browser's storage refused)`, error: true });
  };
  /** bind: the preset becomes this scene's own (not when a scene switch recalls it) */
  /** settings saved before a feature existed leave it off: Weather, and the 'current' path */
  const fromBefore = (s: Record<string, unknown>) => {
    if (!('weather' in s)) setWeather('off');
    // saved before Duration character and Continuity existed: both stay off, so it sounds as it did
    if (!('durOn' in s)) setDurOn(false);
    if (!('contOn' in s)) setContOn(false);
    if (!('bodyOn' in s)) setBodyOn(false);
    if (!('eng' in s)) setEng(ENG0);
    if (!('objOn' in s)) setObjOn(false);
    if (!('trav' in s)) setTrav(TRAVEL0);
    if (!('intrOnly' in s)) setIntrOnly('all');
    if (!('innOn' in s)) setInnOn(false);
    if (!('innKinds' in s)) { setInnKinds(INNER0); setInnMany(1); }
    if (!('innMorph' in s)) setInnMorph(0);
    if (!('linkOn' in s)) setLinkOn(false);
    if (!('dif' in s)) setDif(DIF0);
    const tj = s.trajOn as Record<string, boolean> | undefined;
    if (tj && typeof tj === 'object' && !('current' in tj)) setTrajOn((c) => ({ ...c, current: false }));
  };
  const loadPreset = (name: string, bind = true) => {
    const p = presets.find((x) => x.name === name);
    if (!p) return;
    difReset();
    for (const [k, v] of Object.entries(p.s)) if (k in settings && v !== undefined) settings[k][1](v as never);
    fromBefore(p.s);
    setPresetName(name);
    if (bind) patchScene({ preset: name });
    setMsg({ text: `preset "${name}" loaded` });
    // a Load done by hand brings the whole scene back: the FX channel's chain and the sounds too
    if (bind && p.fx) fxChannel('clatter').set({ chain: copyChain(p.fx) });
    if (bind && presetSounds) void soundsBack(name, true);
  };
  /** every setting drawn at random within its slider's range (output level, voices, loudness target and the form are left alone); undo brings the settings before it back */
  const beforeRandom = useRef<Record<string, unknown> | null>(null);
  /* Journey through the presets: the settings glide from one preset to the next, so the in-between states are heard */
  const [jrOn, setJrOn] = useState(false);
  const [jrLeg, setJrLeg] = useState(40);
  const [jrHold, setJrHold] = useState(10);
  const [jrOrder, setJrOrder] = useState<'random' | 'listed'>('random');
  /** presets left out of the journey and of the mixes */
  const [jrSkip, setJrSkip] = useState<string[]>([]);
  const [jrNow, setJrNow] = useState('');
  /* Taste: what the presets switched on below have in common, against what the random draw makes */
  const [tasteNear, setTasteNear] = useState(60);
  const [tasteK, setTasteK] = useState(0);
  const [tasteAll, setTasteAll] = useState(false);
  const [noN, setNoN] = useState(() => noCount());
  const taste = useMemo(() => learnTaste(presets.filter((x) => !jrSkip.includes(x.name))), [presets, jrSkip]);
  const tasteGroups = useMemo(() => (tasteK ? groupsOf(presets, tasteK) : []), [presets, tasteK]);
  /** when the last random draw was made: one replaced or undone within 15 s counts as passed over */
  const drawAt = useRef(0);
  const passedOver = () => { if (drawAt.current && Date.now() - drawAt.current < 15000) setNoN(logNo(snapNow())); drawAt.current = 0; };
  const jrS = useRef({ leg: jrLeg, hold: jrHold, order: jrOrder, pool: presets });
  jrS.current = { leg: jrLeg, hold: jrHold, order: jrOrder, pool: presets.filter((x) => !jrSkip.includes(x.name)) };
  const fbRef = useRef(fromBefore);
  fbRef.current = fromBefore;
  const snapNow = () => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(setRef.current).map(([k, [v]]) => [k, v])))) as Record<string, unknown>;
  useEffect(() => {
    if (!jrOn) return;
    let from = snapNow();
    let idx = -1;
    let lastName = '';
    const next = () => {
      const pool = jrS.current.pool;
      if (!pool.length) return null;
      if (jrS.current.order === 'listed') { idx = (idx + 1) % pool.length; return pool[idx]; }
      const others = pool.filter((x) => x.name !== lastName);
      const list = others.length ? others : pool;
      return list[Math.floor(Math.random() * list.length)];
    };
    let target = next();
    if (!target) { setJrOn(false); return; }
    lastName = target.name;
    setJrNow(target.name);
    let t0 = performance.now();
    let switched = false;
    const last = new Map<string, string>();
    const id = window.setInterval(() => {
      if (!target) return;
      const now = performance.now();
      const x = Math.max(0, Math.min(1, (now - t0) / (jrS.current.leg * 1000)));
      for (const [k, v] of Object.entries(target.s)) {
        if (!(k in setRef.current) || v === undefined) continue;
        const m = mixVal(from[k], v, x);
        const sig = JSON.stringify(m);
        if (last.get(k) === sig) continue;
        last.set(k, sig);
        setRef.current[k][1](m as never);
      }
      // what the preset does not know (it was saved before a feature existed) goes off half way
      if (x >= 0.5 && !switched) { switched = true; fbRef.current(target.s); }
      if (now >= t0 + (jrS.current.leg + jrS.current.hold) * 1000) {
        from = { ...from, ...(JSON.parse(JSON.stringify(target.s)) as Record<string, unknown>) };
        const n = next();
        if (!n) return;
        target = n;
        lastName = n.name;
        setJrNow(n.name);
        t0 = now;
        switched = false;
        last.clear();
      }
    }, 300);
    return () => window.clearInterval(id);
  }, [jrOn]); // eslint-disable-line react-hooks/exhaustive-deps
  // Differential, cut or glide: while Clatter plays, the settings of the switched-on dimensions go to the second state and back (not during a journey)
  useEffect(() => {
    const other = dif.other;
    if (!running || jrOn || !dif.on || !other || dif.how === 'sound') return;
    const copy = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
    const keys = difKeys(dif).filter((k) => other[k] !== undefined && k in setRef.current && setRef.current[k][0] !== undefined);
    if (!keys.length) return;
    const readA = () => Object.fromEntries(keys.map((k) => [k, copy(setRef.current[k][0])])) as Record<string, unknown>;
    let A = readA();
    const B = Object.fromEntries(keys.map((k) => [k, copy(other[k])])) as Record<string, unknown>;
    const last = new Map<string, string>();
    const apply = (from: Record<string, unknown>, to: Record<string, unknown>, x: number) => {
      for (const k of keys) {
        const v = x >= 1 ? to[k] : mixVal(from[k], to[k], x);
        const sig = JSON.stringify(v);
        if (last.get(k) === sig) continue;
        last.set(k, sig);
        setRef.current[k]?.[1](copy(v) as never);
      }
    };
    const span = (secs: number) => secs * 1000 * Math.max(0.1, 1 + (dif.irr / 100) * (Math.random() * 2 - 1) * 0.9);
    let inB = false;
    let glideAt = -1;
    let next = performance.now() + span(dif.a);
    setDifNow('A');
    const id = window.setInterval(() => {
      const t = performance.now();
      if (glideAt >= 0) {
        const x = Math.min(1, (t - glideAt) / (dif.glide * 1000));
        apply(inB ? A : B, inB ? B : A, x);
        if (x >= 1) { glideAt = -1; if (!inB) difIn.current = false; }
        return;
      }
      const jump = difJump.current;
      if (!jump && t < next) return;
      difJump.current = false;
      if (!jump && Math.random() * 100 < dif.skip) { next = t + span(inB ? dif.b : dif.a); return; }
      // leaving the first state: it is read again, so what was changed by hand meanwhile is kept
      if (!inB) { A = readA(); difBase.current = A; difIn.current = true; }
      inB = !inB;
      setDifNow(inB ? 'B' : 'A');
      last.clear();
      if (dif.how === 'cut') {
        apply(inB ? A : B, inB ? B : A, 1);
        if (dif.hush) cutRef.current();
        if (!inB) difIn.current = false;
        next = t + span(inB ? dif.b : dif.a);
      } else {
        glideAt = t;
        next = t + dif.glide * 1000 + span(inB ? dif.b : dif.a);
      }
    }, 200);
    return () => {
      window.clearInterval(id);
      // the first state comes back, unless the settings were replaced from outside meanwhile
      const base = difBase.current;
      if (base && difIn.current) for (const k of keys) if (base[k] !== undefined) setRef.current[k]?.[1](copy(base[k]) as never);
      difBase.current = null;
      difIn.current = false;
      setDifNow('A');
    };
  }, [running, jrOn, dif, difGo]); // eslint-disable-line react-hooks/exhaustive-deps
  const journeyToggle = () => {
    if (!jrOn) {
      if (jrS.current.pool.length < 2) { setMsg({ text: 'the journey needs at least two presets', error: true }); return; }
      beforeRandom.current = snapNow();
      drawAt.current = 0;
      fxBefore.current = null;
      patchScene({ preset: '' });
    }
    setJrOn(!jrOn);
  };
  /** one new state from two presets: numbers land somewhere between the two, every switch and choice is taken from one or the other */
  const mixPresets = () => {
    const pool = jrS.current.pool;
    if (pool.length < 2) { setMsg({ text: 'a mix needs at least two presets', error: true }); return; }
    const a = pool[Math.floor(Math.random() * pool.length)];
    const rest = pool.filter((x) => x.name !== a.name);
    const b = rest[Math.floor(Math.random() * rest.length)];
    const lean = 0.25 + Math.random() * 0.5;
    beforeRandom.current = snapNow();
    drawAt.current = 0;
    difReset();
    fxBefore.current = null;
    setJrOn(false);
    const pick = (va: unknown, vb: unknown): unknown => {
      if (typeof va === 'number' && typeof vb === 'number') return mixVal(va, vb, Math.max(0, Math.min(1, lean + (Math.random() - 0.5) * 0.5)));
      if (va && vb && typeof va === 'object' && typeof vb === 'object' && !Array.isArray(va) && !Array.isArray(vb)) {
        const A = va as Record<string, unknown>, B = vb as Record<string, unknown>;
        return Object.fromEntries(Object.keys(B).map((k) => [k, k in A ? pick(A[k], B[k]) : B[k]]));
      }
      return Math.random() < lean ? vb : va;
    };
    for (const k of new Set([...Object.keys(a.s), ...Object.keys(b.s)])) {
      if (!(k in settings)) continue;
      const va = a.s[k], vb = b.s[k];
      const v = va === undefined ? vb : vb === undefined ? va : pick(va, vb);
      if (v !== undefined) settings[k][1](JSON.parse(JSON.stringify(v)) as never);
    }
    fromBefore({ ...a.s, ...b.s });
    patchScene({ preset: '' });
    setMsg({ text: `a mix of "${a.name}" and "${b.name}" (leaning ${Math.round((1 - lean) * 100)}% / ${Math.round(lean * 100)}%) · press again for another · "↶ undo random" brings your settings back · store it as a preset if you like it` });
  };
  /** the random draw can also put a new chain in the FX channel below (1 to 3 processors from the families allowed in "Random processors") */
  const [randFx, setRandFx] = useState(() => { try { return localStorage.getItem('unpoint.clatter.randfx') === '1'; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem('unpoint.clatter.randfx', randFx ? '1' : '0'); } catch { /* not kept */ } }, [randFx]);
  const fxBefore = useRef<ModuleInstance[] | null>(null);
  const randomizeAll = () => {
    passedOver();
    difReset();
    drawAt.current = Date.now();
    beforeRandom.current = Object.fromEntries(Object.entries(settings).map(([k, [v]]) => [k, v]));
    const M = Math.random;
    const lin = (lo: number, hi: number, step: number) => Math.round((lo + M() * (hi - lo)) / step) * step;
    const log = (lo: number, hi: number, step: number) => Math.round(lo * Math.pow(hi / lo, M()) / step) * step;
    // weather: off about half of the time (Together and its seed are kept)
    setWeather(M() < 0.5 ? 'off' : (['calm', 'restless', 'stormy'] as const)[Math.floor(M() * 3)]);
    const pair = (f: () => number) => { const a = f(), b = f(); return [Math.min(a, b), Math.max(a, b)]; };
    const coin = (p = 0.5) => M() < p;
    /** a set of switches, at least one on */
    const some = <K extends string>(r: Record<K, boolean>, p = 0.5) => {
      const keys = Object.keys(r) as K[];
      const out = Object.fromEntries(keys.map((k) => [k, coin(p)])) as Record<K, boolean>;
      if (!keys.some((k) => out[k])) out[keys[Math.floor(M() * keys.length)]] = true;
      return out;
    };
    setRate(log(0.5, 12, 0.1)); setLoose(lin(0, 100, 1)); setMix(lin(0, 100, 1));
    setVary(lin(0, 100, 1)); setIdent(lin(0, 100, 1)); setRecur(lin(0, 100, 1)); setRecProb(lin(0, 100, 1));
    { const [a, b] = pair(() => lin(0, 40, 1)); setRecMin(a); setRecMax(b); }
    setWEcho(lin(0, 100, 5)); setWMut(lin(0, 100, 5)); setWRel(lin(0, 100, 5)); setRecDepth(lin(1, 4, 1));
    setDepthOn(coin(0.7)); setDepth(lin(0, 100, 1)); setDepthFx(coin(0.3)); setDepthDb(lin(0, 30, 0.5)); setDepthRev(lin(0, 100, 1));
    setCqOn(coin(0.4)); setCqAmt(lin(0, 100, 1) / 100); setCqMax(lin(1, 18, 0.5)); setCqTilt(lin(-6, 6, 0.5));
    setBandOn(coin(0.3)); setBandF(log(80, 12000, 1)); setBandW(lin(0.2, 8, 0.05));
    setFadeOn(coin(0.5)); { const [a, b] = pair(() => log(1, 2000, 1)); setFadeMin(a); setFadeMax(b); }
    setSlice(coin(0.8)); { const [a, b] = pair(() => log(10, 5000, 5)); setSliceMin(a); setSliceMax(b); }
    setModChance(lin(0, 100, 1)); setModMax(lin(1, 4, 1)); setModWild(lin(0, 100, 1)); setModSecs(lin(0.5, 10, 0.5)); setModTabs((t) => some(t, 0.6));
    setFxChance(lin(0, 100, 1)); setFxMax(lin(1, 5, 1)); setFxOn((f) => some(f, 0.6));
    // noise: drawn on its slider (cube-root) scale, so low chances are as likely as high ones
    setNoisePct(Math.round(100 * Math.pow(M(), 3) * 100) / 100); setIntrPct(lin(0, 100, 1)); setIntrCut(lin(0, 100, 1)); setIntrBack(coin());
    setNoiseDb(lin(-36, 6, 0.5)); setNoiseMix(lin(0, 100, 1)); setNoiseLo(log(20, 2000, 5)); setNoiseHi(log(500, 20000, 100)); setNoiseSpeed(log(0.25, 4, 0.05)); setNoiseAmt(lin(0, 100, 1)); setNoiseOn((n) => some(n, 0.4));
    setTameOn(coin(0.4)); setTameChance(lin(0, 100, 1)); { const [a, b] = pair(() => lin(0, 48, 1)); setTameMin(a); setTameMax(Math.max(1, b)); }
    setPitchOn(coin(0.7)); setPitch(lin(0, 36, 0.5)); setWidth(lin(0, 100, 1)); setTrajOn((t) => some(t, 0.6));
    setJourneyFx(lin(0, 100, 1)); setTremDepth(lin(0, 100, 1)); setDopSt(lin(0, 8, 0.1)); setDistAmt(lin(0, 100, 1));
    { const [a, b] = pair(() => lin(0, 100, 1)); setRevMin(a); setRevMax(b); }
    { const [lc, hc] = [log(20, 800, 5), log(1000, 20000, 100)];
      setRev({ time: log(0.3, 12, 0.1), pre: lin(0, 200, 1), damp: lin(0, 100, 1), bass: lin(0.3, 1.8, 0.05), early: lin(0, 100, 1), spread: lin(0, 100, 1), lowCut: lc, highCut: hc, lowShelf: lin(-12, 12, 0.5), midF: log(200, 6000, 10), midG: lin(-12, 12, 0.5), highShelf: lin(-18, 9, 0.5) }); }
    // the modules are switched on or off at random too, and those that end up on get new values; their own levels stay
    const gOn = coin(0.4), g2On = coin(0.3), fOn = coin(0.25), cOn = coin(0.4), bOn = coin(0.3);
    setGridOn(gOn); setFurOn(fOn); setCycOn(cOn); setBinOn(bOn);
    if (gOn) {
      const n = lin(4, 16, 1);
      setGridSteps(n); setGridHits(lin(1, n, 1)); setGridRot(lin(0, n - 1, 1)); setGridMs(log(60, 400, 5));
      setGrid2(g2On);
      if (g2On) { const n2 = lin(4, 16, 1); setGridSteps2(n2); setGridHits2(lin(1, n2, 1)); setGridRot2(lin(0, n2 - 1, 1)); }
      setGridSnap(lin(0, 100, 1)); setGridAccent(lin(0, 60, 1)); setGridGate(Math.round(70 * M() * M())); setGridSmooth(lin(0, 100, 1));
    }
    if (fOn) { setFurDrive(lin(10, 100, 1)); setFurFb(lin(0, 65, 1)); setFurMotion(lin(0, 100, 1)); setFurCuts(Math.round(60 * M() * M())); setFurDyn(lin(0, 100, 1)); setFurKinds((k) => some(k, 0.6)); }
    if (cOn) { setCycHow(coin() ? 'clock' : 'sound'); setCycSecs(log(0.5, 8, 0.1)); setCycGlide(log(0.1, 3, 0.05)); setCycFar(lin(30, 100, 1)); setCycBack(coin(0.3)); setCycStr(lin(0, 100, 1)); setCycDop(lin(0, 100, 1)); setCycRev(lin(0, 100, 1)); }
    if (bOn) setBinAround(lin(0, 100, 1));
    fxBefore.current = null;
    let fxNote = '';
    if (randFx) {
      // processors that need a second sound are left out: the channel has none to give them
      const pool = UNIQUE.filter((m) => modTabs[m.tab] && !modOff[m.id] && !m.params.some((q) => q.kind === 'sound'));
      if (pool.length) {
        const ch = fxChannel('clatter');
        fxBefore.current = copyChain(ch.st.chain);
        const count = Math.min(pool.length, 1 + Math.floor(M() * 3));
        const chain: ModuleInstance[] = [];
        for (let i = 0; i < count; i++) {
          const def = pool.splice(Math.floor(M() * pool.length), 1)[0];
          chain.push({ uid: fxUid(), moduleId: def.id, params: randomValues(def, modWild / 100, () => ''), enabled: true });
        }
        ch.set({ chain });
        fxNote = ` · FX channel: ${chain.map((m) => UNIQUE.find((d) => d.id === m.moduleId)?.name ?? m.moduleId).join(' → ')}`;
      }
    }
    patchScene({ preset: '' });
    setMsg({ text: 'every setting drawn at random (output level, voices and loudness target kept)' + fxNote + ' · "↶ undo random" brings the last ones back' });
  };
  const undoRandom = () => {
    const b = beforeRandom.current;
    if (!b) return;
    passedOver();
    difReset();
    for (const [k, v] of Object.entries(b)) if (k in settings && v !== undefined) settings[k][1](v as never);
    beforeRandom.current = null;
    if (fxBefore.current) { fxChannel('clatter').set({ chain: fxBefore.current }); fxBefore.current = null; }
    setMsg({ text: 'settings before the random draw are back' });
  };
  /** a random draw in the taste of the presets: a plain draw first, then the settings the presets agree on are drawn again from the presets */
  const tasteRandom = () => {
    if (taste.n < 4) { setMsg({ text: 'the taste needs at least four presets switched on in "in the journey and the mixes"', error: true }); return; }
    randomizeAll();
    const d = drawTaste(taste, tasteNear / 100);
    for (const [k, v] of Object.entries(d.flat)) if (k in settings) settings[k][1](v as never);
    const part = <T extends object>(c: T, p: Record<string, unknown> | undefined): T => {
      if (!p) return c;
      const n = { ...c } as Record<string, unknown>;
      for (const [k, v] of Object.entries(p)) if (k in n && typeof v === 'boolean') n[k] = v;
      // a group of switches keeps at least one on
      return Object.values(n).some((v) => v === true) ? (n as T) : c;
    };
    setFxOn((c) => part(c, d.parts.fxOn));
    setModTabs((c) => part(c, d.parts.modTabs));
    setNoiseOn((c) => part(c, d.parts.noiseOn));
    setTrajOn((c) => part(c, d.parts.trajOn));
    setFurKinds((c) => part(c, d.parts.furKinds));
    if (d.parts.rev) setRev(Object.fromEntries(Object.entries(d.parts.rev).filter(([k, v]) => k in REV0 && typeof v === 'number')) as Partial<RevP>);
    setMsg({ text: `a random draw in the taste of ${taste.n} presets: ${d.used} settings taken from your presets, the rest drawn freely · "↶ undo random" brings the last ones back` });
  };
  /** a new second state for the differential (only the settings its dimensions can move are kept) */
  const setOther = (st: Record<string, unknown>, name: string) => {
    // heard at once when the second state was sounding
    if (difNow === 'B') difJump.current = true;
    setDif({ ...dif, other: difPart(st), name, on: true });
    setMsg({ text: `Differential: the second state is now ${name}` });
  };
  /** the second state goes into the sliders, to be heard and edited by hand; "undo random" brings the settings before it back */
  const loadOther = () => {
    const o = dif.other;
    if (!o) return;
    beforeRandom.current = snapNow();
    drawAt.current = 0;
    fxBefore.current = null;
    difReset();
    setDif({ ...dif, on: false });
    for (const [k, v] of Object.entries(o)) if (k in settings && v !== undefined) settings[k][1](JSON.parse(JSON.stringify(v)) as never);
    setMsg({ text: 'the second state is in the sliders and the Differential is off: change it, press "keep the settings now", then "↶ undo random" brings your first state back' });
  };
  /** a starting point sets rate, voices, duration, fades and continuity, and leaves the rest; "undo random" brings the settings before it back */
  const startFrom = (name: string) => {
    const st = STARTS[name];
    if (!st) return;
    beforeRandom.current = Object.fromEntries(Object.entries(settings).map(([k, [v]]) => [k, v]));
    drawAt.current = 0;
    difReset();
    fxBefore.current = null;
    for (const [k, v] of Object.entries(st.s)) if (k in settings) settings[k][1](v as never);
    patchScene({ preset: '' });
    setMsg({ text: `starting point "${name}": ${st.tip} · "↶ undo random" brings the settings before it back` });
  };
  /** roughly how many sounds lie over one another: triggers per second × the average playing length (a file shorter than its portion plays whole, and its length changes with the pitch range) */
  const overlapNote = (() => {
    const items = [...playBanks.P, ...playBanks.Q];
    if (!items.length) return 'Overlap (approximate): load sounds to see it.';
    const want = slice ? meanSpanMs(durOn ? { frag: durFrag, gest: durGest, dev: durDev, spread: durSpread, bias: durBias } : null, sliceMin, sliceMax) / 1000 : Infinity;
    const len = items.reduce((m, i) => m + Math.min(want, i.buf.duration), 0) / items.length;
    const n = (objOn ? objRate / 60 : rate) * len;
    const secs = len >= 1 ? `${len.toFixed(1)} s` : `${Math.round(len * 1000)} ms`;
    const word = n < 0.8 ? 'Sparse: a sound usually ends before the next begins' : n < maxVoices * 0.7 ? `Overlapping: about ${n < 10 ? n.toFixed(1) : Math.round(n)} sounds at once` : `Dense: about ${Math.round(n)} wanted, the limit of ${maxVoices} will often be reached`;
    return `Overlap (approximate): ${word} · ${objOn ? `${objRate}/min` : `${rate}/s`} × about ${secs} each${pitchOn && pitch > 0 ? ` (pitch ±${pitch} st makes short files longer or shorter)` : ''}. Form, weather and continuity below 50 change it.`;
  })();
  const exportPresets = () => save(new Blob([JSON.stringify({ unpointClatterPresets: 1, presets }, null, 1)], { type: 'application/json' }), 'clatter-presets.json');
  const importPresets = async (f: File | undefined) => {
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      const list = (Array.isArray(j) ? j : j.presets) as typeof presets;
      if (!Array.isArray(list) || list.some((p) => typeof p?.name !== 'string' || typeof p?.s !== 'object')) throw new Error('not a Clatter presets file');
      keepPresets([...presets.filter((p) => !list.some((q) => q.name === p.name)), ...list].sort((a, b) => a.name.localeCompare(b.name)));
      setMsg({ text: `${list.length} presets imported` });
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'could not read that file', error: true }); }
  };

  /* ---------- scenes: groups of banks you can change between, even while playing; and sessions that keep them ---------- */
  const [sessions, setSessions] = useState<string[]>([]);
  const [sessName, setSessName] = useState('');
  const withLive = () => scenes.map((sc, j) => (j === sceneIdx ? { ...sc, banks } : sc));
  const switchScene = (i: number) => {
    if (i === sceneIdx || i < 0 || i >= scenes.length) return;
    const all = withLive();
    setScenes(all);
    if (also.includes(i)) setAlso([...also.filter((j) => j !== i), sceneIdx]);
    setSceneIdx(i);
    setBanks(all[i].banks);
    if (all[i].preset) loadPreset(all[i].preset, false);
    setMsg({ text: `scene ${i + 1}: ${all[i].name}` });
  };
  const addScene = (copy: boolean) => {
    const all = withLive();
    const fresh: Scene = { name: `scene ${all.length + 1}`, banks: copy ? { P: [...banks.P], Q: [...banks.Q] } : { P: [], Q: [] }, preset: copy ? all[sceneIdx].preset : '' };
    setScenes([...all, fresh]);
    setSceneIdx(all.length);
    setBanks(fresh.banks);
  };
  const delScene = () => {
    if (scenes.length < 2) return;
    if ((banks.P.length || banks.Q.length) && !window.confirm(`Delete scene "${scenes[sceneIdx].name}" and empty its banks? The library keeps its sounds.`)) return;
    const all = withLive().filter((_, j) => j !== sceneIdx);
    const ni = Math.min(sceneIdx, all.length - 1);
    setScenes(all);
    setAlso([]);
    setSceneIdx(ni);
    setBanks(all[ni].banks);
  };
  const patchScene = (patch: Partial<Scene>) => setScenes((all) => all.map((sc, j) => (j === sceneIdx ? { ...sc, ...patch } : sc)));
  // scenes that sound apart: each has its own stream of triggers, with its own preset (or the settings shown if it has none) and its own banks
  const apartRef = useRef<() => { l: typeof L.current; rate: number; loose: number }[]>(() => []);
  apartRef.current = () => {
    const b = baseL.current;
    if (!b || alsoHow !== 'apart') return [];
    const out: { l: typeof L.current; rate: number; loose: number }[] = [];
    for (const j of also) {
      const sc = j !== sceneIdx ? scenes[j] : undefined;
      if (!sc || (!sc.banks.P.length && !sc.banks.Q.length)) continue;
      const ps: Record<string, unknown> = presets.find((x) => x.name === sc.preset)?.s ?? {};
      const own: Record<string, unknown> = {};
      for (const k of Object.keys(b)) if (k in ps && ps[k] !== undefined) own[k] = ps[k];
      let l = { ...b, ...(own as Partial<typeof L.current>), banks: sc.banks };
      // a preset saved before Duration character and Continuity existed keeps both off
      if (sc.preset && presets.some((x) => x.name === sc.preset)) l = { ...l, durOn: 'durOn' in ps ? l.durOn : false, contOn: 'contOn' in ps ? l.contOn : false };
      if (l.plain) l = { ...l, pitchOn: false, dopSt: 0, fxChance: 0, modChance: 0, noisePct: 0, intrPct: 0, tremDepth: 0, journeyFx: 0, speedWander: 0, dropPct: 0 };
      const num = (v: unknown, d: number) => (typeof v === 'number' && isFinite(v) ? v : d);
      out.push({ l, rate: Math.max(0.01, num(ps.rate, rate)), loose: num(ps.loose, loose) });
    }
    return out;
  };
  const trigRef = useRef(trigger);
  trigRef.current = trigger;
  const apartOn = running && alsoHow === 'apart' && also.some((j) => j !== sceneIdx);
  useEffect(() => {
    if (!apartOn) return;
    let alive = true;
    const next: number[] = [];
    const began = performance.now();
    const id = window.setInterval(() => {
      if (!alive) return;
      const now = performance.now();
      apartRef.current().forEach((st, k) => {
        if (next[k] === undefined) next[k] = now + Math.random() * (1000 / st.rate);
        if (now < next[k]) return;
        // link: the scene's rate and width of transposition move towards those of the scene shown (or start there and move away to its own)
        const lk = newS.current;
        const x0 = Math.max(0, Math.min(1, (now - began) / (lk.linkSecs * 1000)));
        const x = lk.linkOn ? (lk.linkHow === 'towards' ? x0 : 1 - x0) : 0;
        const mainRate = Math.max(0.01, rateRef.current);
        const r = st.rate * Math.pow(mainRate / st.rate, x);
        const lNow = x > 0 ? { ...st.l, pitch: st.l.pitch + (L.current.pitch - st.l.pitch) * x } : st.l;
        void trigRef.current(undefined, undefined, undefined, undefined, lNow);
        const jit = 1 + ((Math.random() * 2 - 1) * st.loose) / 100 * 0.95;
        next[k] = Math.max(now, next[k] + (1000 / r) * jit);
      });
    }, 15);
    return () => { alive = false; window.clearInterval(id); };
  }, [apartOn, linkGo]);
  const switchRef = useRef(switchScene);
  switchRef.current = switchScene;
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[1-9]$/.test(e.key)) switchRef.current(Number(e.key) - 1);
    };
    window.addEventListener('keydown', kd);
    return () => window.removeEventListener('keydown', kd);
  }, []);

  const refreshSessions = async () => { try { setSessions((await store.listClatter()).map((x) => x.name).sort()); } catch { /* storage unavailable */ } };
  useEffect(() => { void refreshSessions(); }, []);
  const saveSession = async () => {
    const name = sessName.trim();
    if (!name) { setMsg({ text: 'give the session a name first', error: true }); return; }
    await writeSession(name);
  };
  const countOf = (r: SessionRec | undefined) => (r && Array.isArray(r.scenes) ? r.scenes.reduce((a, sc) => a + (sc.banks?.P?.length ?? 0) + (sc.banks?.Q?.length ?? 0), 0) : 0);
  /** before the autosave is replaced by something with fewer scenes or far fewer sounds (or always, with no `next`), what it held is kept as a session named "backup …" (the last 8 are kept) */
  const keepCopy = async (next?: SessionRec) => {
    try {
      const all = await store.listClatter();
      const old = all.find((x) => x.name === AUTOSAVE)?.value as SessionRec | undefined;
      const n = countOf(old);
      if (!old || !n) return;
      if (next && next.scenes.length >= old.scenes.length && countOf(next) >= n * 0.7) return;
      const backs = all.filter((x) => x.name.startsWith('backup ')).sort((a, b) => a.name.localeCompare(b.name));
      if (backs.some((b) => (b.value as SessionRec | undefined)?.at === old.at)) return;
      // the routine copy when Clatter opens: at most one an hour
      if (!next && backs.some((b) => Math.abs(((b.value as SessionRec | undefined)?.at ?? 0) - old.at) < 3600000)) return;
      const d = new Date(old.at || Date.now());
      const two = (v: number) => String(v).padStart(2, '0');
      await store.saveClatter(`backup ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())} · ${old.scenes.length} scenes, ${n} sounds`, old);
      // over 8: the ones holding the fewest sounds go first, so a full one is never pushed out by empty ones
      const poorest = [...backs].sort((a, b) => countOf(a.value as SessionRec | undefined) - countOf(b.value as SessionRec | undefined));
      for (const b of poorest.slice(0, Math.max(0, backs.length + 1 - 8))) await store.deleteClatter(b.name);
      void refreshSessions();
    } catch { /* storage unavailable */ }
  };
  /** `quiet`: the autosave, which says nothing unless it fails */
  const writeSession = async (name: string, quiet = false) => {
    try {
      const all = withLive();
      const refd = async (it: Item) => {
        const lib = sounds.some((x) => x.id === it.sourceId);
        // a sound that came from a folder on disk is copied into the browser's storage so the session can bring it back
        if (!lib && !(await store.hasClatterFile(it.sourceId))) {
          if (!quiet) setLoading(`saving session: ${it.name}`);
          const ch = Array.from({ length: it.buf.numberOfChannels }, (_, c) => it.buf.getChannelData(c));
          await store.saveClatterFile(it.sourceId, encodeWav(ch, it.buf.sampleRate, [], { bits: 24, info: { INAM: it.name, ISFT: 'unPOINT' } }));
        }
        return { id: it.sourceId, name: it.name, lib, ...(it.gain ? { gain: it.gain } : {}), ...(it.cut ? { cut: it.cut } : {}) };
      };
      const outScenes: SessionRec['scenes'] = [];
      for (const sc of all) outScenes.push({ name: sc.name, preset: sc.preset, banks: { P: await Promise.all(sc.banks.P.map(refd)), Q: await Promise.all(sc.banks.Q.map(refd)) } });
      const rec: SessionRec = { v: 1, at: Date.now(), idx: sceneIdx, scenes: outScenes, s: Object.fromEntries(Object.entries(settings).map(([k, [v]]) => [k, v])) };
      if (name === AUTOSAVE) await keepCopy(rec);
      await store.saveClatter(name, rec);
      if (quiet) return;
      await refreshSessions();
      setMsg({ text: `session "${name}" saved: ${all.length} scene${all.length > 1 ? 's' : ''}, every setting and the form` });
    } catch (e) {
      setMsg({ text: e instanceof Error ? `could not save the session: ${e.message}` : 'could not save the session', error: true });
    }
    setLoading(null);
  };
  const loadSession = async (name: string, quiet = false) => {
    try {
      // the library must be there first: a session loaded before it would come back with its library sounds missing
      for (let i = 0; i < 150 && !useApp.getState().ready; i++) await new Promise((r) => window.setTimeout(r, 100));
      const sounds = useApp.getState().sounds;
      const rec = (await store.listClatter()).find((x) => x.name === name)?.value as SessionRec | undefined;
      if (!rec || !Array.isArray(rec.scenes) || !rec.scenes.length) throw new Error('that session is empty or unreadable');
      let missing = 0;
      const toItem = async (r: { id: string; name: string; lib: boolean; gain?: number; cut?: [number, number] }): Promise<Item | null> => {
        const it = await wholeItem(r);
        if (!it || !r.cut || !(r.cut[1] > r.cut[0])) return it;
        // trimmed when it was saved: the same part again
        const part = cutBuffer(it.buf, r.cut[0], r.cut[1]);
        return { ...it, buf: part, whole: it.buf, cut: r.cut, ...measure(part) };
      };
      const wholeItem = async (r: { id: string; name: string; lib: boolean; gain?: number }): Promise<Item | null> => {
        if (r.lib) {
          const x = sounds.find((y) => y.id === r.id);
          const buf = x ? await getBuffer(x.id) : null;
          if (!x || !buf) return null;
          return { name: x.name, buf, sourceId: x.id, familyId: famOf(x.tags), vocal: vocOf(x), ...measure(buf), ...(r.gain ? { gain: r.gain } : {}) };
        }
        const blob = await store.loadClatterFile(r.id);
        if (!blob) return null;
        try { const buf = await decodeBlob(blob); return { name: r.name, buf, sourceId: r.id, ...measure(buf), ...(r.gain ? { gain: r.gain } : {}) }; } catch { return null; }
      };
      const out: Scene[] = [];
      for (let i = 0; i < rec.scenes.length; i++) {
        const sc = rec.scenes[i];
        setLoading(`loading session: scene ${i + 1} / ${rec.scenes.length}`);
        const bk: { P: Item[]; Q: Item[] } = { P: [], Q: [] };
        for (const b of ['P', 'Q'] as const) for (const r of sc.banks[b] ?? []) { const it = await toItem(r); if (it) bk[b].push(it); else missing++; }
        out.push({ name: sc.name, preset: sc.preset ?? '', banks: bk });
      }
      difReset();
      for (const [k, v] of Object.entries(rec.s ?? {})) if (k in settings && v !== undefined) settings[k][1](v as never);
      fromBefore(rec.s ?? {});
      const idx = Math.min(Math.max(0, rec.idx ?? 0), out.length - 1);
      setScenes(out);
      setAlso([]);
      setSceneIdx(idx);
      setBanks(out[idx].banks);
      if (!quiet) setSessName(name);
      setMsg({ text: quiet ? `brought back the banks and settings you had (${out.reduce((a, sc) => a + sc.banks.P.length + sc.banks.Q.length, 0)} sounds)` : `session "${name}" loaded: ${out.length} scene${out.length > 1 ? 's' : ''}${missing ? ` · ${missing} sound${missing > 1 ? 's' : ''} could not be found (deleted from the library?)` : ''}`, error: missing > 0 });
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'could not load the session', error: true });
    }
    setLoading(null);
  };
  /* autosave: the banks and settings are written every few seconds when they change, and brought back when Clatter opens with empty banks (after a reload or a code edit) */
  const autoSig = useRef('');
  /** set once the saved state has been brought back (or there was none): nothing is autosaved before that */
  const autoDone = useRef(false);
  const autoTick = useRef<() => void>(() => {});
  autoTick.current = () => {
    if (!autoDone.current) return;
    const all = withLive();
    const n = all.reduce((a, sc) => a + sc.banks.P.length + sc.banks.Q.length, 0);
    if (!n) return;
    let sig = '';
    try { sig = JSON.stringify([all.map((sc) => [sc.name, sc.banks.P.map((i) => [i.sourceId, i.gain ?? 0, i.cut ?? 0]), sc.banks.Q.map((i) => [i.sourceId, i.gain ?? 0, i.cut ?? 0])]), Object.entries(settings).map(([k, [v]]) => [k, v])]); } catch { return; }
    if (sig === autoSig.current) return;
    autoSig.current = sig;
    void writeSession(AUTOSAVE, true);
  };
  /** sounds sent from another screen (kept phrases): added to the bank they were sent to, in the scene shown */
  const takeInbox = async () => {
    const items = useClatterInbox.getState().take();
    if (!items.length) return;
    const lib = useApp.getState().sounds;
    let n = 0;
    for (const b of ['P', 'Q'] as const) {
      const list = items.filter((x) => x.bank === b).map((x) => lib.find((y) => y.id === x.id)).filter((x): x is Sound => !!x);
      if (list.length) { await addRef.current(b, list); n += list.length; }
    }
    if (n) setMsg({ text: `${n} phrase${n > 1 ? 's' : ''} from Compose added to the banks of this scene` });
  };
  const addRef = useRef(addFromLibrary);
  addRef.current = addFromLibrary;
  const autoLoaded = useRef(false);
  useEffect(() => {
    void restoreCaptures();
    const id = window.setInterval(() => autoTick.current(), 4000);
    (async () => {
      if (autoLoaded.current) return;
      autoLoaded.current = true;
      // what the autosave holds right now is kept as a backup session before anything else can touch it
      await keepCopy();
      if (banks.P.length || banks.Q.length) { autoDone.current = true; await takeInbox(); return; }
      try { if ((await store.listClatter()).some((x) => x.name === AUTOSAVE)) await loadSession(AUTOSAVE, true); } catch { /* nothing saved */ }
      autoDone.current = true;
      await takeInbox();
    })();
    return () => { window.clearInterval(id); autoTick.current(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const deleteSession = async (name: string) => {
    if (!window.confirm(`Delete the session "${name}"? The library is not touched.`)) return;
    await store.deleteClatter(name);
    await refreshSessions();
    setMsg({ text: `session "${name}" deleted` });
  };

  return (
    <ScreenFrame
      title="Clatter"
      subtitle="BEAST · random multi-sample gesture generator"
      main={
        <>
          {/* from the play buttons to the session row: stays at the top while the settings below scroll */}
          <div style={{ position: 'sticky', top: 0, zIndex: 5, background: 'var(--bg)', margin: '-8px -24px 0', padding: '8px 24px 10px', borderBottom: '1px solid var(--line-strong)', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button onClick={() => setView('chain')}>← Chain</Button>
            <Button active={running} onClick={() => setRunning(!running)}>{running ? '❚❚ Pause triggering' : '▶ Start clattering'}</Button>
            <Button onClick={stopAll} title="Escape also does this">■ STOP ALL AUDIO</Button>
            <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <span className="label">mode</span>
              {([['independent', 'Independent'], ['memory', 'Memory'], ['metastable', 'Metastable']] as const).map(([k, l]) => (
                <Button key={k} small active={mode === k} onClick={() => { setMode(k); mem.current = { n: 0, hist: [] }; }}>{l}</Button>
              ))}
            </span>
            <Button active={plain} onClick={() => setPlain(!plain)} title="the files as they are: no transposition, Doppler, effects, processing, noise or tremolo. Position, distance and reverb stay">{plain ? '● Plain: files as they are' : '○ Plain'}</Button>
            <div style={{ width: 260 }}><Slider label="Output level (all of Clatter)" value={outDb} min={-60} max={6} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={setOutDb} /></div>
            <Button small onClick={() => foldAll('clatter', false)} title="open every section">▾ open all</Button>
            <Button small onClick={() => foldAll('clatter', true)} title="close every section">▸ close all</Button>
            <select value={presets.some((p) => p.name === scenes[sceneIdx].preset) ? scenes[sceneIdx].preset : ''} onChange={(e) => e.target.value && loadPreset(e.target.value)} aria-label="load a preset" style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '8px 10px' }}>
              <option value="">{presets.length ? 'Load a preset…' : 'no presets yet'}</option>
              {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
            </select>
            <Button onClick={randomizeAll} title="draws every setting at random within its range (output level, voices and loudness target stay). Grid, Furnace, Depth cycle and Binaural are switched on or off at random too; the Furnace keeps its Amount and Level">⚄ Random settings</Button>
            <Button disabled={taste.n < 4} onClick={tasteRandom} title="a random draw that stays near what your presets have in common: the settings your presets agree on are drawn from your presets, the rest freely. How near is set in the Presets panel">⚄ in my taste</Button>
            <Button small active={randFx} onClick={() => setRandFx(!randFx)} title="the random draw also replaces the chain in the FX channel at the bottom: 1 to 3 processors from the families allowed in Random processors, with random settings. Everything Clatter plays passes that chain, so the change is large">FX channel too</Button>
            <Button small disabled={!beforeRandom.current} onClick={undoRandom} title="the settings from before the last random draw">↶ undo random</Button>
            <Button onClick={() => void toLearning()} title="hands the last 30 seconds heard to the Learning screen, with the settings that made them; they are not added to the library">✚ to Learning</Button>
            <Button onClick={() => void soundsToLearning()} title="every sound played in the last 30 seconds (40 at most) is rendered on its own, with everything it went through (processors, chain, resonant body, feedback network, furnace, change inside it, reverb), and becomes its own excerpt in Learning, so you can say which ones you like">✚ each sound to Learning</Button>
            <Button onClick={() => setView('learn')} title="rate and compare excerpts, train the preference model, translate relationships into experiments">Learning →</Button>
            {learnPending && <Button primary onClick={applyExperiment} title="changes only the settings the experiment names">Apply experiment: {learnPending.name}</Button>}
            {mode === 'metastable' && <Button onClick={() => void keepThat()} title="saves the last 20 s heard to the library, with the tips in it; playing goes on">✚ Keep that</Button>}
            <Button active={recording} onClick={toggleRec}>{recording ? '■ Stop · save to library' : '● Record performance → library'}</Button>
          </div>
          <div style={{ border: '1px solid var(--line-strong)', padding: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">scenes</span>
              {scenes.map((sc, i) => {
                const n = i === sceneIdx ? banks.P.length + banks.Q.length : sc.banks.P.length + sc.banks.Q.length;
                return <Button key={i} small active={i === sceneIdx} onClick={() => switchScene(i)} title={`key ${i + 1}: switches the banks, also while it plays`}>{i + 1} · {i === sceneIdx ? scenes[sceneIdx].name : sc.name} ({n})</Button>;
              })}
              <Button small onClick={() => addScene(false)} title="a new, empty scene">+ scene</Button>
              <Button small onClick={() => addScene(true)} title="a new scene that starts with the same banks as this one">duplicate</Button>
              <Button small disabled={scenes.length < 2} onClick={delScene}>delete scene</Button>
            </div>
            {scenes.length > 1 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
                <span className="label">together with</span>
                <Button small active={alsoHow === 'apart'} onClick={() => setAlsoHow('apart')} title="each scene triggers on its own, at its own rate, with its own preset and its own banks">apart</Button>
                <Button small active={alsoHow === 'mixed'} onClick={() => setAlsoHow('mixed')} title="one stream of sounds, drawn from the banks of all of them, with the settings shown">mixed</Button>
                <span style={{ color: 'var(--fg-dim)' }}>·</span>
                {scenes.map((sc, i) => i === sceneIdx ? null : (
                  <Button key={i} small active={also.includes(i)} onClick={() => setAlso((a) => (a.includes(i) ? a.filter((j) => j !== i) : [...a, i]))} title="this scene's sounds join the ones of the scene shown, also while it plays">{i + 1} · {sc.name}</Button>
                ))}
                {also.some((j) => j !== sceneIdx) && <Button small onClick={() => setAlso([])}>none</Button>}
                <span style={{ color: 'var(--fg-dim)' }}>{!also.some((j) => j !== sceneIdx) ? 'choose scenes to sound along with this one' : alsoHow === 'mixed' ? `${playBanks.P.length + playBanks.Q.length} sounds in play, with the settings shown` : 'each scene plays on its own, with its own preset (the settings shown if it has none)'}</span>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
              <label>name <input style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '3px 6px', width: 150, fontFamily: 'inherit' }} value={scenes[sceneIdx].name} onChange={(e) => patchScene({ name: e.target.value })} /></label>
              <label>
                recall preset on entering{' '}
                <select value={scenes[sceneIdx].preset} onChange={(e) => patchScene({ preset: e.target.value })} style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '3px 6px' }}>
                  <option value="">none (keep the settings)</option>
                  {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
                </select>
              </label>
              <span style={{ color: 'var(--fg-dim)' }}>keys 1 to 9 switch scenes, also while it plays: new sounds are drawn from the new banks, the ones sounding finish.</span>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
              <span className="label">session</span>
              <input list="clatter-sessions" placeholder="session name" style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '3px 6px', width: 170, fontFamily: 'inherit' }} value={sessName} onChange={(e) => setSessName(e.target.value)} />
              <datalist id="clatter-sessions">{sessions.map((n) => <option key={n} value={n} />)}</datalist>
              <Button small primary onClick={() => void saveSession()} title="saves every scene with its banks, every setting and the form">save session</Button>
              <select value="" onChange={(e) => e.target.value && void loadSession(e.target.value)} aria-label="load a session" style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '3px 6px' }}>
                <option value="">{sessions.length ? 'load a session…' : 'no saved sessions'}</option>
                {sessions.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <Button small disabled={!sessions.includes(sessName.trim())} onClick={() => void deleteSession(sessName.trim())}>delete</Button>
              <span style={{ color: 'var(--fg-dim)' }}>kept in this browser. Library sounds are kept by reference; sounds loaded from a folder are copied into the browser's storage.</span>
            </div>
          </div>
          </div>
          {loading && <div style={{ fontSize: 13 }}>{loading}</div>}
          {msg && <div style={{ color: msg.error ? 'var(--danger)' : 'var(--accent)', fontSize: 13 }}>{msg.text}</div>}
          <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
            Upload a folder of sounds into bank P and/or bank Q. Start clattering: sounds are picked at random, and each one gets a random transposition, its own panoramic trajectory (sweeps, swings, circles, random walks) and a random amount of reverb. You can also trigger by pressing and dragging over the field below.
          </span>
          <div style={{ fontSize: 12, minHeight: 18 }}>{last && `last: ${last}`}</div>
          <div
            onPointerMove={move}
            onPointerUp={() => { lastPt.current = null; }}
            onPointerLeave={() => { lastPt.current = null; }}
            style={{ height: 160, border: '1px solid var(--line-strong)', background: '#0a0a0a', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#777', touchAction: 'none', cursor: 'crosshair' }}
          >
            press and drag here to trigger by hand (top of the field is louder)
          </div>
          <Panel title="Library" aside={<span className="label">{picked.size} ticked</span>}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="filter by name" style={{ background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '4px 8px' }} />
              <Button small onClick={() => setPicked(new Set(sounds.filter((x) => x.name.toLowerCase().includes(filter.toLowerCase())).map((x) => x.id)))}>tick all shown</Button>
              <Button small onClick={() => setPicked(new Set())}>untick all</Button>
            </div>
            <div style={{ maxHeight: 160, overflow: 'auto', fontSize: 12, lineHeight: 1.7 }}>
              {sounds.filter((x) => x.name.toLowerCase().includes(filter.toLowerCase())).map((x) => (
                <div key={x.id} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <button type="button" onClick={() => void hearBuf(`lib:${x.id}`, () => getBuffer(x.id))} title={`hear ${x.name}; press again to stop`} aria-label={`play ${x.name}`} style={{ background: hearing === `lib:${x.id}` ? 'var(--fg)' : 'transparent', color: hearing === `lib:${x.id}` ? '#000' : 'var(--fg)', border: '1px solid var(--line-strong)', padding: '0 6px', cursor: 'pointer', font: 'inherit', lineHeight: 1.4 }}>{hearing === `lib:${x.id}` ? '■' : '▶'}</button>
                  <label style={{ cursor: 'pointer', flex: '1 1 0', minWidth: 0 }}>
                    <input type="checkbox" checked={picked.has(x.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(x.id)) n.delete(x.id); else n.add(x.id); return n; })} /> {x.name} <span className="label">{x.kind}</span>
                  </label>
                </div>
              ))}
            </div>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Tick sounds here, then press "+ ticked library sounds" in bank P or Q.</span>
          </Panel>
          {bankPanel('P')}
          {bankPanel('Q')}
          <Panel title="Sound families" aside={<span className="label">{famCounts.size} in the banks</span>}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input list="clatter-fams" value={famName} onChange={(e) => setFamName(e.target.value)} placeholder="family name (empty = clear)" style={{ background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '4px 8px' }} />
              <datalist id="clatter-fams">{[...new Set([...famCounts.keys(), ...libFams])].map((f) => <option key={f} value={f} />)}</datalist>
              <Button small onClick={() => assignFamily((i) => banks.P.includes(i))}>→ all of bank P</Button>
              <Button small onClick={() => assignFamily((i) => banks.Q.includes(i))}>→ all of bank Q</Button>
              <Button small onClick={() => assignFamily(() => false, [...picked])} title="tags the ticked library sounds, whether or not they are in a bank">→ ticked library sounds ({picked.size})</Button>
            </div>
            <div style={{ fontSize: 12, lineHeight: 1.6 }}>{[...famCounts].map(([f, n]) => `${f} · ${n}`).join('   ') || 'no families yet'}</div>
            <label style={{ fontSize: 12 }}>
              Draw sounds from{' '}
              <select value={famOnly} onChange={(e) => setFamOnly(e.target.value)} style={{ background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '4px 8px' }}>
                <option value="">all sounds</option>
                {[...famCounts].map(([f, n]) => <option key={f} value={f}>family: {f} ({n})</option>)}
              </select>
            </label>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>A family groups sounds that belong together (metal hits, water, clicks…). Library sounds keep it as a "family:name" tag, so it is remembered; sounds dropped from a folder keep it only until you leave. Choosing a family above restricts the random draw to it. Families are what the Memory mode will use to bring related sounds back.</span>
          </Panel>
          <Panel title="Triggering">
            <Slider label="Triggers per second" value={rate} min={0.2} max={40} step={0.1} format={(v) => `${v}/s`} onChange={setRate} />
            <Slider label="Timing looseness" value={loose} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setLoose} />
            <Slider label="Share drawn from bank Q (when both are loaded)" value={mix} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setMix} />
            <Slider label="Maximum overlapping sounds" value={maxVoices} min={1} max={64} step={1} onChange={setMaxVoices} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Triggers per second sets how often sounds begin. Duration (the panel "Duration · portion of each sound") sets how long each one lasts. Maximum overlapping sounds limits how many can sound at once. None of the three moves the others.</span>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5, color: 'var(--fg)' }}>{overlapNote}</span>
          </Panel>
          <Panel title="Sound objects · handoff and memory" aside={<Button small active={objOn} onClick={() => setObjOn(!objOn)}>{objOn ? 'on' : 'off: isolated triggers'}</Button>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>A trigger becomes the entrance of a whole object: its attack, a stretch of its continuation and its ending. Each object starts where the last one ended, in place, direction, register and energy, so several different sounds make one gesture. After a run of such continuations the passage is broken on purpose. While this is on, "Triggers per second" is not used.</span>
            {objOn && (() => {
              const all = [...playBanks.P, ...playBanks.Q];
              const it = all.find((i) => keyOf(i) === objPick);
              const ph = it ? withEdit(analysePhases(it.buf), objEdits[objPick]) : null;
              const tick = <K extends keyof typeof objInh>(k: K, text: string) => <Button key={k} small active={objInh[k]} onClick={() => setObjInh({ ...objInh, [k]: !objInh[k] })}>{text}</Button>;
              return (
                <>
                  <Slider label="Entrances per minute" value={objRate} min={1} max={240} step={1} format={(v) => (v < 60 ? `${v} per minute` : `${v} per minute (${(v / 60).toFixed(1)}/s)`)} onChange={setObjRate} />
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="label">A new object</span>
                    {([['overlap', 'enters over the others'], ['wait', 'waits for the others to reach their ending'], ['interrupt', 'takes the place of the others']] as const).map(([k, text]) => <Button key={k} small active={objPol === k} onClick={() => setObjPol(k)}>{text}</Button>)}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Button small active={objLife} onClick={() => setObjLife(!objLife)}>{objLife ? 'attack + continuation + ending' : 'random slices (no phases)'}</Button>
                    {objLife && <span className="label">Ending</span>}
                    {objLife && ENDINGS.map(([k, text]) => <Button key={k} small active={objEnd === k} onClick={() => setObjEnd(k)}>{text}</Button>)}
                    {objLife && <Button small active={objEnd === 'any'} onClick={() => setObjEnd('any')}>any of them</Button>}
                  </div>
                  {objLife && <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The Duration panel still says how long an object is. A sound shorter than that plays whole, from its attack.</span>}
                  <Slider label="Length of a run of continuations" value={objRun} min={0} max={12} step={1} format={(v) => (v === 0 ? 'none: every object breaks' : `about ${v} objects`)} onChange={setObjRun} />
                  <span className="label">What breaks a run (shares)</span>
                  <Slider label="Deviate: same place, new direction" value={objW.deviate} min={0} max={100} step={1} onChange={(v) => setObjW({ ...objW, deviate: v })} />
                  <Slider label="Return: back to where the run began" value={objW.ret} min={0} max={100} step={1} onChange={(v) => setObjW({ ...objW, ret: v })} />
                  <Slider label="Contrast: the path goes on, the sound changes" value={objW.contrast} min={0} max={100} step={1} onChange={(v) => setObjW({ ...objW, contrast: v })} />
                  <Slider label="Reset: a new situation" value={objW.reset} min={0} max={100} step={1} onChange={(v) => setObjW({ ...objW, reset: v })} />
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="label">Handed over</span>
                    {tick('pos', 'position')}{tick('dir', 'direction and speed')}{tick('dist', 'distance')}{tick('reg', 'register')}{tick('energy', 'energy')}
                  </div>
                  <Slider label="Speed of movement" value={objMove} min={0} max={100} step={1} format={(v) => (v === 0 ? 'still' : `${v}%`)} onChange={setObjMove} />
                  {objLog.length > 0 && <div className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.6 }}>{objLog.map((t, i) => <div key={i} style={{ opacity: i === 0 ? 1 : 0.55 }}>{t}</div>)}</div>}
                  <span className="label">Phases of a sound: hear and adjust the proposal</span>
                  <select value={objPick} onChange={(e) => setObjPick(e.target.value)} style={{ background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '4px 8px', maxWidth: '100%' }}>
                    <option value="">choose a sound from the banks</option>
                    {all.map((i) => <option key={keyOf(i)} value={keyOf(i)}>{i.name}{objEdits[keyOf(i)] ? ' · adjusted' : ''}</option>)}
                  </select>
                  {it && ph && (
                    <>
                      <Slider label="The attack ends at" value={ph.a1} min={0} max={it.buf.duration} step={0.005} format={(v) => `${v.toFixed(3)} s`} onChange={(v) => setObjEdits({ ...objEdits, [objPick]: [v, Math.max(v, ph.e0)] })} />
                      <Slider label="The ending starts at" value={ph.e0} min={0} max={it.buf.duration} step={0.005} format={(v) => `${v.toFixed(3)} s of ${it.buf.duration.toFixed(2)} s`} onChange={(v) => setObjEdits({ ...objEdits, [objPick]: [Math.min(ph.a1, v), v] })} />
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <Button small onClick={() => void audition('attack')}>▶ attack</Button>
                        <Button small onClick={() => void audition('continuation')}>▶ continuation</Button>
                        <Button small onClick={() => void audition('ending')}>▶ ending</Button>
                        <Button small onClick={() => void audition('object')}>▶ an object from it</Button>
                        {objEdits[objPick] && <Button small onClick={() => { const e = { ...objEdits }; delete e[objPick]; setObjEdits(e); }}>back to the proposal</Button>}
                      </div>
                    </>
                  )}
                </>
              );
            })()}
          </Panel>
          <Panel title="Form · arcs and meta structure" aside={<span className="label">moves the settings over time</span>}>
            <FormPanel spec={form} setSpec={setForm} running={running} setRunning={setRunning} onShape={onShape} stopRef={formStop} />
          </Panel>
          <Panel title="Travel · settings that move by themselves" aside={<Button small active={trav.on} onClick={() => setTrav({ ...trav, on: !trav.on })}>{trav.on ? 'on' : 'off'}</Button>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Each line moves one setting from a value to another over a set time. The travel begins when Clatter starts, and again whenever you change it here. You will see the setting's own slider move; it stays where the travel leaves it. Off: nothing moves.</span>
            {trav.lanes.map((l, i) => {
              const k = travelKey(l.key);
              const put = (p: Partial<Lane>) => setTrav({ ...trav, lanes: trav.lanes.map((x, j) => (j === i ? { ...x, ...p } : x)) });
              return (
                <div key={i} style={{ borderTop: '1px solid var(--line)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Button small active={l.on} onClick={() => put({ on: !l.on })}>{l.on ? 'on' : 'off'}</Button>
                    <select className="select" value={l.key} onChange={(e) => { const nk = travelKey(e.target.value); put({ key: nk.key, from: nk.min, to: nk.max }); }} aria-label="the setting that travels">{TRAVEL_KEYS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
                    <select className="select" value={l.then} onChange={(e) => put({ then: e.target.value as TravelEnd })} aria-label="on arrival">{TRAVEL_ENDS.map(([v, text]) => <option key={v} value={v}>on arrival: {text}</option>)}</select>
                    <Button small onClick={() => setTrav({ ...trav, lanes: trav.lanes.filter((_, j) => j !== i) })}>remove</Button>
                  </div>
                  <Slider label="From" value={posOf(k, l.from)} min={0} max={1000} step={1} format={() => showVal(k, l.from)} onChange={(v) => put({ from: ofPos(k, v) })} />
                  <Slider label="To" value={posOf(k, l.to)} min={0} max={1000} step={1} format={() => showVal(k, l.to)} onChange={(v) => put({ to: ofPos(k, v) })} />
                  <Slider label="Over" value={l.secs} min={2} max={600} step={1} format={(v) => `${v} s`} onChange={(v) => put({ secs: v })} />
                </div>
              );
            })}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Button small disabled={trav.lanes.length >= TRAVEL_MAX} onClick={() => setTrav({ on: true, lanes: [...trav.lanes, newLane(TRAVEL_KEYS.find((x) => !trav.lanes.some((q) => q.key === x.key))?.key)] })}>+ a setting that travels</Button>
              <Button small onClick={() => setTravGo((n) => n + 1)}>start the travel again</Button>
              <Button small onClick={cutToOne} title="all but the newest sounding voice stop at once">cut to one voice now</Button>
            </div>
            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Scenes sounding apart</span>
              <Button small active={linkOn} onClick={() => setLinkOn(!linkOn)}>{linkOn ? 'linked to the scene shown' : 'not linked'}</Button>
              <Button small active={linkHow === 'towards'} onClick={() => setLinkHow('towards')} title="each scene apart starts at its own rate and transposition width and arrives at those of the scene shown">come together</Button>
              <Button small active={linkHow === 'away'} onClick={() => setLinkHow('away')} title="each scene apart starts at the rate and transposition width of the scene shown and arrives at its own">drift apart</Button>
              <Button small onClick={() => setLinkGo((n) => n + 1)}>start the link again</Button>
            </div>
            <Slider label="The link takes" value={linkSecs} min={5} max={600} step={5} format={(v) => `${v} s`} onChange={setLinkSecs} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The link needs two or more scenes selected to sound "apart" (in the scenes row at the top). It moves the rate and the width of transposition of the other scenes; their sounds, lengths and processing stay their own. The rates meet; the two pulses only fall together if both are also on the Grid.</span>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The band-pass centre only sounds with "Band-pass on everything" on, Grid snap with the Grid on, Continuity with Continuity on, entrances per minute with Sound objects on.</span>
          </Panel>
          <Panel title="Differential · a second state inside this preset" aside={<Button small active={dif.on} disabled={!dif.other} onClick={() => setDif({ ...dif, on: !dif.on })}>{dif.on ? 'on' : 'off'}</Button>}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Second state</span>
              <Button small primary disabled={taste.n < 4} onClick={() => setOther(tasteState(taste, snapNow()), `a random draw in my taste (${new Date().toLocaleTimeString()})`)} title="a state drawn from what your presets have in common: press again for another">⚄ random in my taste</Button>
              <select value="" onChange={(e) => { const p = presets.find((x) => x.name === e.target.value); if (p) setOther(p.s, `preset "${p.name}"`); }} aria-label="second state from a preset" style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '4px 8px' }}>
                <option value="">from a preset…</option>
                {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
              </select>
              <Button small disabled={!presets.length} onClick={() => { const p = farthest(snapNow(), presets); if (p) setOther(p.s, `preset "${p.name}" (the farthest from these settings)`); }} title="the preset that differs most from the settings now">farthest preset</Button>
              <Button small onClick={() => setOther(oppositeOf(snapNow()), 'the opposite of these settings')} title="every number goes to the other side of its range; switches and choices stay">make an opposite</Button>
              <Button small onClick={() => setOther(snapNow(), `the settings as they were at ${new Date().toLocaleTimeString()}`)} title="the settings as they are right now become the second state">keep the settings now</Button>
              <Button small disabled={!dif.other} onClick={loadOther} title="puts the second state into the sliders so you can hear and change it">load it into the sliders</Button>
            </div>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>{dif.other ? `Second state: ${dif.name || 'stored'}${running && dif.on && dif.how !== 'sound' && !jrOn ? ` · now in the ${difNow === 'B' ? 'second' : 'first'} state` : ''}` : 'No second state yet: choose one above. It is copied into this preset when you store it.'}</span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">What differs</span>
              {DIF_DIMS.map(([k, label, tip]) => <Button key={k} small active={dif.dims[k]} onClick={() => setDif({ ...dif, dims: { ...dif.dims, [k]: !dif.dims[k] } })} title={tip}>{label}</Button>)}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">How</span>
              <Button small active={dif.how === 'cut'} onClick={() => setDif({ ...dif, how: 'cut' })} title="the settings change at once">cut</Button>
              <Button small active={dif.how === 'glide'} onClick={() => setDif({ ...dif, how: 'glide' })} title="the settings move over a set time">glide</Button>
              <Button small active={dif.how === 'sound'} onClick={() => setDif({ ...dif, how: 'sound' })} title="each new sound is made in one state or the other, so the two are heard together">per sound</Button>
              {dif.how === 'cut' && <Button small active={dif.hush} onClick={() => setDif({ ...dif, hush: !dif.hush })} title="at a cut, the sounds that are playing stop (the newest stays)">the cut stops what sounds</Button>}
              {dif.how !== 'sound' && <Button small disabled={!running || !dif.on || !dif.other} onClick={() => { difJump.current = true; }} title="does not wait for the time to pass">go to the other state now</Button>}
            </div>
            {dif.how === 'sound' ? <Slider label="Sounds made in the second state" value={dif.share} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => setDif({ ...dif, share: v })} /> : (
              <>
                <Slider label="Time in the first state" value={dif.a} min={1} max={300} step={1} format={(v) => `${v} s`} onChange={(v) => setDif({ ...dif, a: v })} />
                <Slider label="Time in the second state" value={dif.b} min={1} max={300} step={1} format={(v) => `${v} s`} onChange={(v) => setDif({ ...dif, b: v })} />
                {dif.how === 'glide' && <Slider label="A glide takes" value={dif.glide} min={0.5} max={60} step={0.5} format={(v) => `${v} s`} onChange={(v) => setDif({ ...dif, glide: v })} />}
                <Slider label="Uneven times" value={dif.irr} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => setDif({ ...dif, irr: v })} />
                <Slider label="Chance that a change is skipped" value={dif.skip} min={0} max={90} step={1} format={(v) => `${v}%`} onChange={(v) => setDif({ ...dif, skip: v })} />
              </>
            )}
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Cut and glide move the sliders themselves while Clatter plays, and put the first state back when Clatter stops or the Differential is switched off. Per sound leaves the sliders alone; it cannot change the rate, the number of voices, the band-pass, the Furnace or the reverb's shape, which belong to everything at once. The sounds in the banks are the same in both states. It rests during a journey through the presets.</span>
          </Panel>
          <Panel title={`Presets · ${presets.length}`} aside={<span className="label">every setting, and which sounds were in the banks</span>}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input value={presetName} onChange={(e) => setPresetName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && savePreset()} placeholder="preset name" style={{ background: '#000', color: 'var(--fg)', border: '1px solid var(--line-strong)', padding: '4px 8px' }} />
              <Button small primary onClick={() => void savePreset()} title="stores the current settings under this name; an existing preset with the same name is replaced">Store</Button>
              <Button small disabled={!presets.some((p) => p.name === presetName.trim())} onClick={() => loadPreset(presetName.trim())}>Load</Button>
              <Button small disabled={!presets.some((p) => p.name === presetName.trim())} onClick={() => { keepPresets(presets.filter((p) => p.name !== presetName.trim())); setMsg({ text: `preset "${presetName.trim()}" deleted` }); }}>Delete</Button>
              <Button small disabled={!presets.length} onClick={exportPresets}>export presets</Button>
              <label style={{ display: 'inline-block' }}>
                <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(e) => { void importPresets(e.target.files?.[0]); e.target.value = ''; }} />
                <span className="btn small" style={{ border: '1px solid var(--line-strong)', padding: '5px 10px', cursor: 'pointer', display: 'inline-block' }}>import presets</span>
              </label>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{presets.map((p) => <Button key={p.name} small active={p.name === presetName.trim()} onClick={() => loadPreset(p.name)}>{p.name}</Button>)}</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Button small active={presetSounds} onClick={() => setPresetSounds(!presetSounds)} title="loading a preset also puts the sounds it was stored with back in the banks of the scene shown (not when a scene, the journey or a mix recalls it)">{presetSounds ? '● Load brings its sounds back' : '○ Load brings its sounds back'}</Button>
              <Button small disabled={!presets.find((p) => p.name === presetName.trim())?.banks} onClick={() => void soundsBack(presetName.trim())} title="only the sounds: the settings stay as they are">bring back its sounds</Button>
              <Button small disabled={!canUnbank} onClick={() => { const b = banksBefore.current; if (!b) return; banksBefore.current = null; setCanUnbank(false); setBanks(b); setMsg({ text: 'the banks from before the preset are back' }); }}>↶ the sounds from before</Button>
            </div>
            {(() => {
              const p = presets.find((x) => x.name === presetName.trim());
              if (!p) return null;
              const names = (l: BankRef[]) => (l.length ? l.map((r) => r.name).join(', ') : 'empty');
              return <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>{p.banks ? `"${p.name}" was stored with · P: ${names(p.banks.P)} · Q: ${names(p.banks.Q)}` : `"${p.name}" was stored before presets remembered their sounds. Put its sounds in the banks and press Store to add them.`}</span>;
            })()}
            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Button small primary active={jrOn} disabled={presets.length < 2} onClick={journeyToggle} title="the settings glide from preset to preset while Clatter plays, so you hear what lies between them">{jrOn ? `■ stop the journey · towards "${jrNow}"` : '▶ Journey through the presets'}</Button>
              <Button small disabled={presets.length < 2} onClick={mixPresets} title="one new state made from two presets drawn at random: numbers land between the two, switches and choices come from one or the other">Mix two presets</Button>
              <Button small active={jrOrder === 'random'} onClick={() => setJrOrder('random')}>random order</Button>
              <Button small active={jrOrder === 'listed'} onClick={() => setJrOrder('listed')}>as listed</Button>
              {jrOn && <Button small onClick={() => { const name = `between ${new Date().toLocaleTimeString()}`; setJrSkip((q) => [...q, name]); void savePreset(name); }} title="stores the settings as they are right now, between two presets, as a new preset with the sounds in the banks (left out of the journey)">✚ keep this moment as a preset</Button>}
            </div>
            <Slider label="Journey: time from one preset to the next" value={jrLeg} min={5} max={300} step={5} format={(v) => `${v} s`} onChange={setJrLeg} />
            <Slider label="Journey: stay at each preset" value={jrHold} min={0} max={120} step={1} format={(v) => `${v} s`} onChange={setJrHold} />
            {presets.length > 1 && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">in the journey and the mixes</span>
              {presets.map((p) => <Button key={p.name} small active={!jrSkip.includes(p.name)} onClick={() => setJrSkip((q) => (q.includes(p.name) ? q.filter((n) => n !== p.name) : [...q, p.name]))}>{p.name}</Button>)}
              <Button small onClick={() => setJrSkip([])}>all</Button>
              <Button small onClick={() => setJrSkip(presets.map((p) => p.name))}>none</Button>
            </div>}
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The journey moves every number of the settings smoothly; switches, modes and choices change half way. The sounds in the banks stay the same. Your settings before the journey come back with "↶ undo random".</span>
            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">What my presets have in common</span>
              <Button small primary disabled={taste.n < 4} onClick={tasteRandom} title="a plain random draw, then the settings your presets agree on are drawn again from your presets">⚄ Random in my taste</Button>
              <Button small active={tasteAll} onClick={() => setTasteAll(!tasteAll)}>{tasteAll ? 'show the strongest' : 'show all'}</Button>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>learned from {taste.n} presets (those switched on above) · {noN} passed-over draws recorded</span>
            </div>
            <Slider label="Random in my taste: how near" value={tasteNear} min={0} max={100} step={5} format={(v) => (v === 0 ? 'plain random' : `${v}% · ${taste.finds.filter((f) => f.care >= 1 - v / 100).length} settings from my presets`)} onChange={setTasteNear} />
            {taste.n < 4 ? <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Needs at least four presets.</span> : (
              <div style={{ display: 'grid', gridTemplateColumns: 'auto 60px 1fr', gap: '3px 10px', alignItems: 'center', fontSize: 12 }}>
                {taste.finds.filter((f) => tasteAll || f.care >= 0.45).slice(0, tasteAll ? 400 : 18).map((f) => (
                  <div key={f.id} style={{ display: 'contents' }}>
                    <span style={{ opacity: f.care >= 1 - tasteNear / 100 ? 1 : 0.5 }}>{f.label}</span>
                    <span title={`${Math.round(f.care * 100)}% agreement`} style={{ height: 6, background: 'var(--line)', display: 'block' }}><span style={{ display: 'block', height: 6, width: `${Math.round(f.care * 100)}%`, background: 'var(--fg)' }} /></span>
                    <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{f.text}</span>
                  </div>
                ))}
              </div>
            )}
            {taste.n >= 4 && <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The bar is how much your presets agree on a setting (full = always the same, empty = spread like a random draw). {taste.finds.filter((f) => f.care < 0.2).length} settings vary freely across your presets. Dimmed lines are not used at the nearness chosen. Only settings the random draw touches are read; a setting inside a module is read only from the presets that have the module on.</span>}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Find groups among the presets</span>
              {[0, 2, 3, 4].map((k) => <Button key={k} small active={tasteK === k} onClick={() => setTasteK(k)}>{k || 'off'}</Button>)}
              {tasteGroups.map((g, i) => <Button key={i} small onClick={() => setJrSkip(presets.map((p) => p.name).filter((n) => !g.includes(n)))} title={`learn from, journey through and mix only these: ${g.join(', ')}`}>group {i + 1} · {g.length}: {g.slice(0, 3).join(', ')}{g.length > 3 ? '…' : ''}</Button>)}
              {tasteK > 0 && <Button small onClick={() => setJrSkip([])}>all presets</Button>}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">Starting points</span>
              {Object.keys(STARTS).map((n) => <Button key={n} small onClick={() => startFrom(n)} title={STARTS[n].tip}>{n}</Button>)}
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>set only rate, voices, duration, fades and continuity; everything stays editable</span>
            </div>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>A preset holds the rates, pitch, portions, fades, trajectories, reverb and its EQ, effects, dynamics, Transform processing, depth, band-pass, memory settings and the three master controls, and remembers which sounds were in the banks when it was stored. They are kept in this browser; export them to back them up or to move them to another computer.</span>
          </Panel>
          <Panel title="Weather" aside={<span style={{ display: 'flex', gap: 6 }}>
            {(['off', 'calm', 'restless', 'stormy'] as const).map((k) => <Button key={k} small active={weather === k} onClick={() => setWeather(k)}>{k[0].toUpperCase() + k.slice(1)}</Button>)}
          </span>}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>
                {weather === 'off' ? 'off: Clatter behaves as before' : 'one slowly moving weather behind density, loudness, closeness and length: dense moments come louder, shorter and closer; sparse ones longer and further away'}
              </span>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, alignItems: 'end' }}>
                <Slider label="Together" value={together} min={0} max={100} step={1} format={(v) => (v <= 10 ? `${v}% · each on its own` : v >= 90 ? `${v}% · one body` : `${v}%`)} onChange={setTogether} />
                <Button small onClick={() => { setWeatherSeed(1 + Math.floor(Math.random() * 2 ** 30)); wLog.current = []; }} title="a new weather: another seed for the noise">new weather</Button>
              </div>
              <Slider label="Kinship" value={kinship} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off: every choice on its own' : `${v}% · related sounds, pitches and portions come in runs`)} onChange={setKinship} />
              {weather !== 'off' && <WeatherLine log={wLog} />}
            </div>
          </Panel>
          <Panel title="Sonic memory" aside={<span style={{ display: 'flex', gap: 6 }}>
            <Button small active={mode === 'independent'} onClick={() => { setMode('independent'); mem.current = { n: 0, hist: [] }; }}>Independent</Button>
            <Button small active={mode === 'memory'} onClick={() => { setMode('memory'); mem.current = { n: 0, hist: [] }; }}>Memory</Button>
            <Button small active={mode === 'metastable'} onClick={() => { setMode('metastable'); mem.current = { n: 0, hist: [] }; }}>Metastable</Button>
          </span>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
              {mode === 'independent' ? 'Independent: every sound is drawn on its own, as before.' : mode === 'metastable' ? 'Metastable: four coupled values (density, register, grain, grit) persist between sounds and move the settings. Clatter listens to its own mix, and what it hears pushes them. A value can hold a state, tire of it and tip into the opposite one; a tip fires a sound at once and can set off others. Tension sets how close the whole thing is to tipping.' : 'Memory: a sound that has been heard can come back later, after a stretch of other sounds. It returns as an echo (the same sound, nearly unchanged), a mutation (the same sound, much changed) or a distant relative (another sound of the same family, with the same effect character). Families are set in "Sound families".'}
            </span>
            <Slider label="Variation: how different one sound can be from the next" value={vary} min={0} max={100} step={1} format={(v) => (v === 50 ? 'as set below' : v < 50 ? 'narrower' : 'wider')} onChange={setVary} />
            {mode === 'metastable' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '4px 16px' }}>
                <Slider label="Tension: how close it is to tipping" value={tension} min={0} max={100} step={1} format={(v) => `${v} · ${v < 40 ? 'absorbs' : v < 65 ? 'on the edge' : 'plays itself'}`} onChange={setTension} />
                <Slider label="Coupling: how much one change sets off others" value={coupling} min={0} max={100} step={1} onChange={setCoupling} />
                <Slider label="Germ: how hard each sound pushes" value={germ} min={0} max={100} step={1} onChange={setGerm} />
              </div>
            )}
            {mode === 'metastable' && <MetaMeters meta={meta} tipAt={tipAt} lastFlip={lastFlip} />}
            {mode === 'metastable' && (
              <Slider label="Playback speed wanders" value={speedWander} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off: steady speed' : `${v}% · up to ±${((v / 100) * WANDER_CENTS / 100).toFixed(1)} st`)} onChange={setSpeedWander} />
            )}
            {mode === 'metastable' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Button small active={slowOn} onClick={() => setSlowOn(!slowOn)}>{slowOn ? 'Slow reading: on' : 'Slow reading: off'}</Button>
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>a triggered sound is read slowly with grains instead of played once, so it lasts much longer; several can sound at once</span>
                </div>
                {slowOn && (
                  <>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '4px 16px' }}>
                      <Slider label="Reading speed" value={Math.round(sliderOf(readSpeed))} min={0} max={100} step={1} format={() => `×${readSpeed < 0.1 ? readSpeed.toFixed(3) : readSpeed.toFixed(2)}`} onChange={(v) => setReadSpeed(Number(speedOf(v).toPrecision(3)))} />
                      <Slider label="Slow readings that drop in pitch (like slowed tape)" value={dropPct} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none: all keep their pitch' : `${v}%`)} onChange={setDropPct} />
                      <Slider label="Chance a sound is read slowly" value={slowChance} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setSlowChance} />
                      <Slider label="Crossing speed" value={Math.round(sliderOf(crossSpeed))} min={0} max={100} step={1} format={() => `×${crossSpeed < 0.1 ? crossSpeed.toFixed(3) : crossSpeed.toFixed(2)}`} onChange={(v) => setCrossSpeed(Number(speedOf(v).toPrecision(3)))} />
                      <Slider label="Longest wait at an edge" value={maxWait} min={5} max={WAIT_NEVER} step={5} format={(v) => (v >= WAIT_NEVER ? 'never: only a tip' : `${v} s`)} onChange={setMaxWait} />
                    </div>
                    <ReadingLine reader={reader} />
                    <ReadingWave reader={reader} hand={handPts} setHand={setHandPts} />
                  </>
                )}
              </div>
            )}
            {mode === 'memory' && (
              <>
                <Slider label="Identity: how much a returning sound keeps of its source" value={ident} min={0} max={100} step={1} format={(v) => (v === 50 ? 'as set below' : v < 50 ? 'freer' : 'closer')} onChange={setIdent} />
                <Slider label="Recurrence: how often earlier sounds come back" value={recur} min={0} max={100} step={1} format={(v) => (v === 50 ? 'as set below' : v < 50 ? 'rarer' : 'more often')} onChange={setRecur} />
                <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
                  The three work together, not against each other: high Variation with high Identity changes pitch, portion, space and path a lot while the returning sound keeps its source and its effects. At 50 every detailed setting works exactly as it is set; the controls only widen or narrow it.
                  Variation scales the random ranges of pitch, portion length, reverb, fades, chance of dynamics and of effects. Identity scales how far a returning sound moves from its parent (pitch, portion, level, space) and how likely its effects are kept. Recurrence scales the chance of a return and how many sounds are remembered.
                </span>
                <details>
                  <summary className="label" style={{ cursor: 'pointer' }}>Advanced: the detailed settings for returns</summary>
                <Slider label="Chance that an eligible sound returns, per new sound" value={recProb} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setRecProb} />
                <Slider label="Earliest return: after at least" value={recMin} min={0} max={40} step={1} format={(v) => `${v} other sounds`} onChange={(v) => { setRecMin(v); if (v > recMax) setRecMax(v); }} />
                <Slider label="Latest return: forgotten after" value={recMax} min={0} max={80} step={1} format={(v) => `${v} other sounds`} onChange={(v) => { setRecMax(v); if (v < recMin) setRecMin(v); }} />
                <Slider label="How it returns: echo" value={wEcho} min={0} max={100} step={5} format={(v) => `${v}`} onChange={setWEcho} />
                <Slider label="How it returns: mutation" value={wMut} min={0} max={100} step={5} format={(v) => `${v}`} onChange={setWMut} />
                <Slider label="How it returns: distant relative (needs families)" value={wRel} min={0} max={100} step={5} format={(v) => `${v}`} onChange={setWRel} />
                <Slider label="Depth: how many returns in a chain (1 = only first appearances return)" value={recDepth} min={1} max={4} step={1} onChange={setRecDepth} />
                <Slider label="Most sounds remembered at once" value={recPending} min={1} max={40} step={1} onChange={setRecPending} />
                </details>
              </>
            )}
          </Panel>
          <Panel title="Grid (Euclidean rhythm)" aside={<Button small active={gridOn} onClick={() => setGridOn(!gridOn)}>{gridOn ? 'on' : 'off'}</Button>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>A little regularity: a rhythm of hits spread as evenly as possible over a number of steps. Snap makes a share of the sounds wait for the next hit, Accent makes the sounds on a hit louder and the others quieter, Gate lets the rhythm cut into everything that sounds. Each amount works alone; together they reinforce each other.</span>
            {gridOn && (
              <>
                <code style={{ fontSize: 13, letterSpacing: 2, wordBreak: 'break-all' }}>{Array.from({ length: gridSteps }, (_, i) => (((i + gridRot) * Math.min(gridHits, gridSteps)) % gridSteps < Math.min(gridHits, gridSteps) ? '●' : '·')).join('')}</code>
                <Slider label="Hits" value={Math.min(gridHits, gridSteps)} min={1} max={gridSteps} step={1} format={(v) => `${v} in ${gridSteps}`} onChange={setGridHits} />
                <Slider label="Steps" value={gridSteps} min={2} max={32} step={1} format={(v) => `${v}`} onChange={setGridSteps} />
                <Slider label="Step length" value={gridMs} min={30} max={1000} step={5} format={(v) => `${v} ms · the pattern lasts ${((v * gridSteps) / 1000).toFixed(2)} s`} onChange={setGridMs} />
                <Slider label="Rotation (where the pattern starts)" value={Math.min(gridRot, gridSteps - 1)} min={0} max={gridSteps - 1} step={1} format={(v) => `${v}`} onChange={setGridRot} />
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button small active={grid2} onClick={() => setGrid2(!grid2)} title="a second rhythm on the same steps, with its own length: the two drift against each other">second pattern</Button>
                </div>
                {grid2 && (
                  <>
                    <code style={{ fontSize: 13, letterSpacing: 2, wordBreak: 'break-all' }}>{Array.from({ length: gridSteps2 }, (_, i) => (((i + gridRot2) * Math.min(gridHits2, gridSteps2)) % gridSteps2 < Math.min(gridHits2, gridSteps2) ? '●' : '·')).join('')}</code>
                    <Slider label="Second pattern: hits" value={Math.min(gridHits2, gridSteps2)} min={1} max={gridSteps2} step={1} format={(v) => `${v} in ${gridSteps2}`} onChange={setGridHits2} />
                    <Slider label="Second pattern: steps" value={gridSteps2} min={2} max={32} step={1} format={(v) => `${v}`} onChange={setGridSteps2} />
                    <Slider label="Second pattern: rotation" value={Math.min(gridRot2, gridSteps2 - 1)} min={0} max={gridSteps2 - 1} step={1} format={(v) => `${v}`} onChange={setGridRot2} />
                  </>
                )}
                <Slider label="Snap (the share of sounds that land on a hit)" value={gridSnap} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none' : `${v}%`)} onChange={setGridSnap} />
                <Slider label="Accent (sounds on a hit louder, the others quieter)" value={gridAccent} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none' : `${v}%`)} onChange={setGridAccent} />
                <Slider label="Gate (the rhythm cuts into everything that sounds)" value={gridGate} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none' : v === 100 ? 'silence between hits' : `${v}%`)} onChange={setGridGate} />
                {gridGate > 0 && <Slider label="Gate smoothness" value={gridSmooth} min={0} max={100} step={1} format={(v) => (v === 0 ? 'hard edges' : `${v}%`)} onChange={setGridSmooth} />}
              </>
            )}
          </Panel>
          <EnginePanels eng={eng} setEng={setEng} micOn={micOn} onMic={() => void micToggle()} onCapture={micCapture} hasSounds={playBanks.P.length + playBanks.Q.length > 0} />
          <Panel title="Resonant body (sounds strike it)" aside={<Button small active={bodyOn} onClick={() => setBodyOn(!bodyOn)}>{bodyOn ? 'on' : 'off'}</Button>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The body comes and goes: while it is awake, a share of the sounds is not played straight but strikes a body of tuned resonators, which rings by itself and is silent when nothing hits it. While it sleeps, every sound plays as usual. Short, sharp sounds make it ring like a struck object; long sounds make it sing. The result passes the band filter, Furnace and FX channel like everything else.</span>
            {bodyOn && (
              <>
                <Slider label="Presence: how much of the time the body is there" value={bodyPres} min={0} max={100} step={1} format={(v) => (v === 100 ? 'always' : v === 0 ? 'never' : `${v}% of the time`)} onChange={setBodyPres} />
                <Slider label="Length of an episode (awake or asleep)" value={bodyEp} min={0.5} max={60} step={0.5} format={(v) => `about ${v} s`} onChange={setBodyEp} />
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Button small active={bodyVary} onClick={() => setBodyVary(!bodyVary)}>{bodyVary ? 'another object on each waking' : 'the same object every time'}</Button>
                  <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{bodyVary ? 'a random material, up to an octave above or below the pitch set here' : 'the material and pitch set here'}</span>
                </div>
                <Slider label="While awake: share of the sounds that strike the body" value={bodyPct} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setBodyPct} />
                <Slider label="How much of the striking sound is still heard" value={bodyDry} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none: only the body' : `${v}%`)} onChange={setBodyDry} />
                <label className="label" style={{ textTransform: 'none', letterSpacing: 0, display: 'flex', gap: 8, alignItems: 'center' }}>
                  Material{' '}
                  <select value={bodyKind} onChange={(e) => setBodyKind(e.target.value)} style={{ background: '#000', color: 'var(--text)', border: '1px solid var(--line-strong)', padding: '4px 8px' }}>
                    {BODIES.map(([k, name]) => <option key={k} value={k}>{name}</option>)}
                  </select>
                </label>
                <Slider label="Pitch of the body" value={Math.round(Math.log2(bodyHz / 30) * 100)} min={0} max={606} step={1} format={() => `${Math.round(bodyHz)} Hz`} onChange={(v) => setBodyHz(30 * Math.pow(2, v / 100))} />
                <Slider label="Partials" value={bodyN} min={1} max={BODY_MAX} step={1} onChange={setBodyN} />
                <Slider label="Ring time" value={bodyRing} min={0.05} max={12} step={0.05} format={(v) => `${v.toFixed(2)} s`} onChange={setBodyRing} />
                <Slider label="Pitch drift" value={bodyDrift} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none' : `±${Math.round(v * 0.5)} cents`)} onChange={setBodyDrift} />
                <Slider label="Second body, struck by the first" value={bodyTwo} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off' : `${v}%`)} onChange={setBodyTwo} />
                <Slider label="Level of the body" value={bodyDb} min={-24} max={12} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={setBodyDb} />
              </>
            )}
          </Panel>
          <Panel title="Furnace (noise wall)" aside={<Button small active={furOn} onClick={() => setFurOn(!furOn)}>{furOn ? 'on' : 'off'}</Button>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Everything Clatter plays, the reverb included, goes together through the burners below. One to three of them sound at a time and they take over from each other, so the texture keeps changing. Nothing is rounded off, and what they do depends on how loud the sound is. Amount is how much of it you hear next to the clean sound. Watch your ears: it gets loud.</span>
            {furOn && (
              <>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {BURNERS.map(([id, tip]) => <Button key={id} small active={furKinds[id] !== false} title={tip} onClick={() => setFurKinds({ ...furKinds, [id]: furKinds[id] === false })}>{id}</Button>)}
                </div>
                <Slider label="Amount" value={furAmt} min={0} max={100} step={1} format={(v) => (v === 0 ? 'clean only' : v === 100 ? 'furnace only' : `${v}%`)} onChange={setFurAmt} />
                <Slider label="Drive" value={furDrive} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setFurDrive} />
                <Slider label="Feedback" value={furFb} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none' : v >= 60 ? `${v}% · howls by itself` : `${v}%`)} onChange={setFurFb} />
                <Slider label="Motion (how fast the burners change and take over from each other)" value={furMotion} min={0} max={100} step={1} format={(v) => (v === 0 ? 'still' : `${v}%`)} onChange={setFurMotion} />
                <Slider label="Cuts (sudden silences and jumps)" value={furCuts} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none' : `${v}%`)} onChange={setFurCuts} />
                <Slider label="Follows the sounds" value={furDyn} min={0} max={100} step={1} format={(v) => (v === 0 ? 'a constant wall' : v === 100 ? 'silent when they are' : `${v}%`)} onChange={setFurDyn} />
                <Slider label="Level of the furnace" value={furDb} min={-24} max={6} step={1} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={setFurDb} />
              </>
            )}
          </Panel>
          <Panel title="Binaural (headphones)" aside={<Button small active={binOn} onClick={() => setBinOn(!binOn)}>{binOn ? 'on' : 'off'}</Button>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>For headphones: every new sound is placed around the head. Its trajectory sweeps from 90° left to 90° right, and it can stay behind, pass from front to back over the head or by its side, come from behind, or circle the head. Distance still comes from the level, filter and reverb. On speakers it sounds coloured. Captured and exported sounds are binaural too while this is on.</span>
            {binOn && <Slider label="Around the head (the share of sounds that leave the front)" value={binAround} min={0} max={100} step={1} format={(v) => (v === 0 ? 'in front only' : `${v}%`)} onChange={setBinAround} />}
          </Panel>
          <Panel title="Depth cycle" aside={<Button small active={cycOn} onClick={() => setCycOn(!cycOn)}>{cycOn ? 'on' : 'off'}</Button>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>When two or more sounds are sounding they share the depth in steps, from the front to far back (quieter, duller, more in the reverb), and take turns. It is heard on sounds long enough to overlap; it starts with the next sounds triggered.</span>
            {cycOn && (
              <>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button small active={cycHow === 'clock'} onClick={() => setCycHow('clock')} title="every so many seconds the farthest sound comes to the front and the others go one step back">on a clock</Button>
                  <Button small active={cycHow === 'sound'} onClick={() => setCycHow('sound')} title="each new sound enters at the front and pushes the others one step back">on each new sound</Button>
                  {cycHow === 'clock' && <Button small active={cycBack} onClick={() => setCycBack(!cycBack)} title="the direction of the turn">{cycBack ? 'the front one goes to the back' : 'the farthest comes to the front'}</Button>}
                </div>
                {cycHow === 'clock' && <Slider label="A turn every" value={cycSecs} min={0.2} max={20} step={0.1} format={(v) => `${v.toFixed(1)} s`} onChange={setCycSecs} />}
                <Slider label="Glide to the new place" value={cycGlide} min={0.05} max={6} step={0.05} format={(v) => `${v.toFixed(2)} s`} onChange={setCycGlide} />
                <Slider label="How far back the last place is" value={cycFar} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setCycFar} />
                <Slider label="Strength (front dry and forward, back thin, narrow and in the reverb)" value={cycStr} min={0} max={100} step={1} format={(v) => (v === 0 ? 'plain' : `${v}%`)} onChange={setCycStr} />
                <Slider label="Extra reverb at the back" value={cycRev} min={0} max={100} step={1} format={(v) => (v === 0 ? 'none' : `${v}%`)} onChange={setCycRev} />
                {cycHow === 'clock' && (
                  <>
                    <Slider label="A sound object travels with the step forward" value={cycObj} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off' : `${v}% of the turns`)} onChange={setCycObj} />
                    {cycObj > 0 && <Slider label="Level of the sound object" value={cycObjDb} min={-30} max={6} step={1} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={setCycObjDb} />}
                    {cycObj > 0 && <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>{capCount ? 'taken from the generated sounds: the liked ones if there are any, otherwise all of them' : 'there are no generated sounds yet: press Generate in "Capture for the sound map" first'}</span>}
                  </>
                )}
                <Slider label="Pitch bend while moving" value={cycDop} min={0} max={100} step={1} format={(v) => (v === 0 ? 'off' : `${v} cents`)} onChange={setCycDop} />
              </>
            )}
          </Panel>
          <Panel title="Depth of processed sounds" aside={<Button small active={depthOn} onClick={() => setDepthOn(!depthOn)}>{depthOn ? 'on' : 'off'}</Button>}>
            <Slider label="Turned down by" value={depthDb} min={0} max={30} step={0.5} format={(v) => `−${v} dB`} onChange={setDepthDb} />
            <Slider label="Extra reverb (0 = none)" value={depthRev} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setDepthRev} />
            <Slider label="Dullness and narrowing (how far back they sound)" value={depth} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setDepth} />
            <Button small active={depthFx} onClick={() => setDepthFx(!depthFx)}>{depthFx ? 'sounds with an effect chain are set back too (half as much)' : 'only sounds processed by Transform modules'}</Button>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
              A sound that went through random Transform processors tends to overwhelm the others, so it is placed deeper in the space: turned down by the amount above, duller (the high end rolls off), narrower in its trajectory (up to 30%) and, if you want, with some more reverb. The three amounts are set apart so you can keep it dry. It still travels its own trajectory. It also applies to the DAW export.
            </span>
          </Panel>
          <MouthScore fire={(sc) => void trigger(sc.y, sc)} stopRef={scoreStop} />
          <Panel title="Constant-Q balance of the mix" aside={<Button small active={cqOn} onClick={() => setCqOn(!cqOn)}>{cqOn ? 'on' : 'off'}</Button>}>
            <Slider label="Amount" value={Math.round(cqAmt * 100)} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => setCqAmt(v / 100)} />
            <Slider label="Most it may change one band" value={cqMax} min={1} max={18} step={0.5} format={(v) => `±${v} dB`} onChange={setCqMax} />
            <Slider label="Tilt (dark ↔ bright)" value={cqTilt} min={-6} max={6} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB/oct`} onChange={setCqTilt} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Listens to the whole mix in 17 half-octave bands of equal relative width (constant Q, 40 Hz to 10 kHz) and, slowly, turns down the bands that dominate and lifts the weak ones toward an even spectrum, so no register buries the others as sounds come and go. Tilt leans the target darker or brighter. Overall loudness is held steady. It works live and in "Record performance"; the stems export is not balanced, so you keep the raw stems.</span>
          </Panel>
          <Panel title="Band-pass on everything" aside={<Button small active={bandOn} onClick={() => setBandOn(!bandOn)}>{bandOn ? 'on' : 'off'}</Button>}>
            <Slider label="Centre frequency" value={Math.round(Math.log2(bandF / 40) * 100)} min={0} max={Math.round(Math.log2(16000 / 40) * 100)} step={1} format={() => `${bandF >= 1000 ? (bandF / 1000).toFixed(2) + ' kHz' : Math.round(bandF) + ' Hz'}`} onChange={(v) => setBandF(40 * Math.pow(2, v / 100))} />
            <Slider label="Width" value={bandW} min={0.2} max={8} step={0.05} format={(v) => `${v.toFixed(2)} oct`} onChange={setBandW} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>One band-pass over the whole output: every sound and the reverb pass through it, and it moves while you play. Narrow it to hear only a slice of the spectrum. It is also applied to the DAW export.</span>
          </Panel>
          <Panel title="Fade of each sound" aside={<Button small active={fadeOn} onClick={() => setFadeOn(!fadeOn)}>{fadeOn ? 'on' : 'off: short default'}</Button>}>
            <Slider label="Shortest fade (in and out)" value={fadeMin} min={1} max={2000} step={1} format={(v) => `${v} ms`} onChange={(v) => { setFadeMin(v); if (v > fadeMax) setFadeMax(v); }} />
            <Slider label="Longest fade (in and out)" value={fadeMax} min={1} max={4000} step={1} format={(v) => `${v} ms`} onChange={(v) => { setFadeMax(v); if (v < fadeMin) setFadeMin(v); }} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Each sound gets its own random fade-in and fade-out between these two lengths (never longer than half the sound). Set both equal for one fixed fade.</span>
          </Panel>
          <Panel title="Duration · portion of each sound" aside={<Button small active={slice} onClick={() => setSlice(!slice)}>{slice ? 'on' : 'off: whole sounds'}</Button>}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="label">Duration character</span>
              <Button small active={durOn} onClick={() => setDurOn(!durOn)}>{durOn ? 'on' : 'off: even draw between the limits'}</Button>
              {durOn && (sliceMin > 20 || sliceMax < 20000) && <Button small onClick={() => { setSliceMin(20); setSliceMax(20000); }} title="sets the two limits below to 20 ms and 20 s, so all three regions can be drawn">open the limits (20 ms – 20 s)</Button>}
            </div>
            {durOn && (<>
              {DUR_REGIONS.map(([key, name, lo, hi]) => {
                const val = key === 'frag' ? durFrag : key === 'gest' ? durGest : durDev;
                const set = key === 'frag' ? setDurFrag : key === 'gest' ? setDurGest : setDurDev;
                const shut = Math.min(hi, sliceMax) < Math.max(lo, sliceMin);
                const sum = durFrag + durGest + durDev;
                return <Slider key={key} label={`${name} (${lo >= 1000 ? lo / 1000 + ' s' : lo + ' ms'} – ${hi >= 1000 ? hi / 1000 + ' s' : hi + ' ms'})${shut ? ' · outside the limits below' : ''}`} value={val} min={0} max={100} step={1} format={(v) => `${sum > 0 ? Math.round((v / sum) * 100) : 0}% of the sounds`} onChange={set} />;
              })}
              <Slider label="Duration spread" value={durSpread} min={0} max={100} step={1} format={(v) => (v === 100 ? 'the whole region' : v === 0 ? 'one length per region' : `${v}%`)} onChange={setDurSpread} />
              <Slider label="Duration bias" value={durBias} min={-100} max={100} step={1} format={(v) => (v === 0 ? 'none' : v < 0 ? `${-v}% shorter` : `${v}% longer`)} onChange={setDurBias} />
              <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Each sound takes its length from one of the three regions, in the shares you set (they always add up to 100%). The two limits below stay hard edges: a region outside them is never drawn. Short files play whole. While this is on, Variation does not widen the lengths: Duration spread does.</span>
            </>)}
            <Slider label={durOn ? 'Limit: shortest portion' : 'Shortest portion'} value={sliceMin} min={10} max={3000} step={5} format={(v) => `${v} ms`} onChange={(v) => { setSliceMin(v); if (v > sliceMax) setSliceMax(v); }} />
            <Slider label={durOn ? 'Limit: longest portion' : 'Longest portion'} value={sliceMax} min={10} max={20000} step={5} format={(v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v} ms`)} onChange={(v) => { setSliceMax(v); if (v < sliceMin) setSliceMin(v); }} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Each trigger plays a random piece of that length from a random place in the sound (short sounds play whole), with a tiny fade in and out.</span>
          </Panel>
          <Panel title="Change inside a sound" aside={<Button small active={innOn} onClick={() => setInnOn(!innOn)}>{innOn ? 'on' : 'off'}</Button>}>
            <Slider label="Share of the sounds" value={innPct} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setInnPct} />
            <Slider label="Only sounds at least this long" value={innMin} min={0.5} max={20} step={0.5} format={(v) => `${v} s`} onChange={setInnMin} />
            <Slider label="How far it travels" value={innOct} min={1} max={7} step={0.5} format={(v) => `${v} octaves`} onChange={setInnOct} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="label">what may change</span>
              {INNER_KINDS.map(([k, name, about]) => <Button key={k} small active={innKinds[k]} title={about} onClick={() => setInnKinds({ ...innKinds, [k]: !innKinds[k] })}>{name}</Button>)}
              <Button small onClick={() => setInnKinds(Object.fromEntries(INNER_KINDS.map(([k]) => [k, true])) as Record<InnerKind, boolean>)}>all</Button>
            </div>
            <Slider label="Up to this many at once in one sound" value={innMany} min={1} max={4} step={1} onChange={setInnMany} />
            <Slider label="Processed sounds whose processor settings travel" value={innMorph} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setInnMorph} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The slider above reaches every Transform processor: a sound that went through random processors is rendered a second time with every amount of those processors drawn again, and the sound moves from the first render to the second (or back, or there and back). So whatever the processor does, its settings are heard changing inside the sound. It takes twice as long to prepare such a sound, and it needs "Random processors" to be giving sounds processors.</span>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>A sound that gets it passes a chain of its own, drawn at random from the kinds switched on. Each kind moves one thing while the sound lasts: up, down, or there and back. It needs long sounds to be heard: raise the longest portion in "Duration". The sound's reverb is not changed. The change is part of sounds sent one by one to Learning, but not of the DAW export.</span>
          </Panel>
          <Panel title="Continuity" aside={<Button small active={contOn} onClick={() => setContOn(!contOn)}>{contOn ? 'on' : 'off: as before'}</Button>}>
            <Slider label="Continuity" value={cont} min={0} max={100} step={1} format={(v) => `${v} · ${continuityName(v)}`} onChange={setCont} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>{contOn ? `Now: ${continuityText(cont)}. At the limit of overlapping sounds the oldest one gives way with a 40 ms fade, so a new sound is never dropped.` : 'Off: every sound plays its own length, and at the limit of overlapping sounds a new one is dropped.'} This acts on how long sounds live and how they give way, not on the reverb. 0 replace · 25 separate · 50 interlock · 75 sustain · 100 continuous.</span>
          </Panel>
          <Panel title="Random processors (every Transform effect)" aside={<span className="label">{UNIQUE.filter((m) => modTabs[m.tab] && !modOff[m.id]).length} of {UNIQUE.length} available</span>}>
            <Slider label="Chance that a sound is processed" value={modChance} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setModChance} />
            <Slider label="Most processors in one chain" value={modMax} min={1} max={4} step={1} onChange={setModMax} />
            <Slider label="Wildness of their settings" value={modWild} min={0} max={100} step={1} format={(v) => (v === 0 ? 'defaults' : `${v}%`)} onChange={setModWild} />
            <Slider label="Longest processed result" value={modSecs} min={0.5} max={10} step={0.5} format={(v) => `${v} s`} onChange={setModSecs} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {MOD_TABS.map((t) => {
                const all = UNIQUE.filter((m) => m.tab === t);
                const on = all.filter((m) => !modOff[m.id]).length;
                return (
                  <span key={t} style={{ display: 'inline-flex' }}>
                    <Button small active={!!modTabs[t]} onClick={() => setModTabs((x) => ({ ...x, [t]: !x[t] }))}>{TAB_LABEL(t)} ({on < all.length ? `${on}/${all.length}` : all.length})</Button>
                    <Button small active={modOpen === t} onClick={() => setModOpen(modOpen === t ? null : t)} title="choose which processors of this group may be drawn">{modOpen === t ? '▴' : '▾'}</Button>
                  </span>
                );
              })}
            </div>
            {modOpen && (() => {
              const all = UNIQUE.filter((m) => m.tab === modOpen).sort((a, b) => a.name.localeCompare(b.name));
              const setAll = (off: boolean) => setModOff((x) => { const n = { ...x }; for (const m of all) { if (off) n[m.id] = true; else delete n[m.id]; } return n; });
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, border: '1px solid var(--line)', padding: 8 }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="label">{TAB_LABEL(modOpen)}{modTabs[modOpen] ? '' : ' (group is off)'}</span>
                    <Button small onClick={() => setAll(false)}>all</Button>
                    <Button small onClick={() => setAll(true)}>none</Button>
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {all.map((m) => (
                      <Button key={m.id} small active={!modOff[m.id]} title={bad.current.has(m.id) ? 'dropped for this session: it failed or was too slow' : m.blurb} onClick={() => setModOff((x) => { const n = { ...x }; if (n[m.id]) delete n[m.id]; else n[m.id] = true; return n; })}>
                        {m.name.replace(/^BEAST · /, '')}{bad.current.has(m.id) ? ' ✕' : ''}
                      </Button>
                    ))}
                  </div>
                </div>
              );
            })()}
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>A processed sound takes its slice, runs it through 1 up to the maximum processors drawn at random from the groups switched on, each with random settings (wildness 0 = their defaults, 100 = anywhere in their ranges), and plays the result. It is rendered just before it sounds, so heavy processors can make a trigger a little late; any that fail or are too slow here are dropped for the session. Modules that need a second sound use a random one from the banks.</span>
          </Panel>
          <Panel title="Random effect chain" aside={<span className="label">optional, new for every sound</span>}>
            <Slider label="Chance that a sound gets a chain" value={fxChance} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setFxChance} />
            <Button small active={balance} onClick={() => setBalance(!balance)} title="every sound that gets a chain is rendered with and without it, and brought back to the loudness it would have without the chain">{balance ? 'balance the loudness of each chain: on' : 'balance the loudness of each chain: off'}</Button>
            <Slider label="Most effects in one chain" value={fxMax} min={1} max={5} step={1} onChange={setFxMax} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {FX.map(([k, label]) => (
                <Button key={k} small active={fxOn[k]} onClick={() => setFxOn((t) => ({ ...t, [k]: !t[k] }))}>{label}</Button>
              ))}
            </div>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>A sound that gets a chain draws 1 up to the maximum from the effects switched on, in random order, each with random settings. Only the switched-on effects can be drawn.</span>
          </Panel>
          <Panel title="Noise" aside={<span className="label">{noisePct}% of the sounds</span>}>
            <Slider label="Share of sounds that get noise (fine at the low end: the first quarter of the slider covers 0 to 1.6%)" value={Math.round(100 * Math.cbrt(noisePct / 100) * 2) / 2} min={0} max={100} step={0.5} format={(v) => { const q = Math.round(100 * Math.pow(v / 100, 3) * 100) / 100; return `${q}%`; }} onChange={(v) => setNoisePct(Math.round(100 * Math.pow(v / 100, 3) * 100) / 100)} />
            <Slider label="A noise sound interrupts the others: chance" value={intrPct} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setIntrPct} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
              <span className="label">it interrupts</span>
              {([['all', 'everything'], ['P', 'only bank P'], ['Q', 'only bank Q'], ['own', 'only its own scene (scenes apart go on)']] as const).map(([v, text]) => <Button key={v} small active={intrOnly === v} onClick={() => setIntrOnly(v)}>{text}</Button>)}
            </div>
            <Slider label="…how much it takes from them" value={intrCut} min={0} max={100} step={1} format={(v) => (v === 100 ? '100% (cut off)' : `${v}% quieter`)} onChange={setIntrCut} />
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={intrBack} onChange={(e) => setIntrBack(e.target.checked)} />the others come back when the noise is over (otherwise a 100% cut ends them for good)</label>
            <Slider label="Level of the noise (against the balanced level)" value={noiseDb} min={-36} max={6} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={setNoiseDb} />
            <Slider label="Noise against the sound (0 = only the sound)" value={noiseMix} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setNoiseMix} />
            <Slider label="Low cut" value={noiseLo} min={20} max={2000} step={5} format={(v) => `${v} Hz`} onChange={setNoiseLo} />
            <Slider label="High cut" value={noiseHi} min={500} max={20000} step={100} format={(v) => `${v} Hz`} onChange={setNoiseHi} />
            <Slider label="Speed of the cuts, scrapes and sweeps" value={noiseSpeed} min={0.25} max={4} step={0.05} format={(v) => `×${v.toFixed(2)}`} onChange={setNoiseSpeed} />
            <Slider label="How violent" value={noiseAmt} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setNoiseAmt} />
            {([['harsh noise (processes the sound)', NOISE.map((n) => n[0]).filter((k) => !MIXER.includes(k) && !JACK.includes(k))], ['no-input mixing board and squeals (made from nothing)', MIXER], ['jack plugged, pulled and loose (made from nothing)', JACK]] as [string, NoiseKind[]][]).map(([title, ks]) => (
              <div key={title}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                  <span className="label">{title}</span>
                  <Button small onClick={() => setNoiseOn((t) => ({ ...t, ...Object.fromEntries(ks.map((k) => [k, true])) }))}>all</Button>
                  <Button small onClick={() => setNoiseOn((t) => ({ ...t, ...Object.fromEntries(ks.map((k) => [k, false])) }))}>none</Button>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {NOISE.filter((n) => ks.includes(n[0])).map(([k, label]) => <Button key={k} small active={noiseOn[k]} onClick={() => setNoiseOn((t) => ({ ...t, [k]: !t[k] }))}>{label}</Button>)}
                </div>
              </div>
            ))}
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The harsh end of Japanese noise, after Merzbow and Otomo Yoshihide. Wall: several stages of hard clipping and wave folding with a short feedback loop, resonant and dense. Cuts: the sound is gated into abrupt stutters with jumps of speed, then crushed. Scrape: wild jerks of speed like a hand on a turntable, with a hard drive. Howl: a resonant feedback loop that sings and sweeps. Static: the sound's own loudness opens a gate on white noise. Ring: harsh ring modulation. Fold: wave folding with a sweeping bias. Buzz: a clipped comb loop. A sound that gets noise gets one of the kinds at random, after its effect chain. The loudness balance (in Random effect chain) first brings the result to the sound's own level, then the noise level above sets it against that, so it can sit under the mix. The noise share lets some of the sound through; the low and high cuts take the edge off.</span>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>The no-input and jack kinds do not process the sound: they make their own, and the sound only gives them their length (so use longer portions for slow feedback) and, through "Noise against the sound", how much of it stays under them. For a pure no-input mixer set that to 100%. Mixer squeal: a feedback loop started by a speck of noise that sings where the EQ is, and the EQ is moved in steps and glides. Ride: the same loop with its gain pushed and pulled, so it swells, drops and is choked. Hum: mains (50 or 60 Hz) with harmonics, distorted, with hiss. Motorboat: a low tone gated by a slow, drifting pulse (lower the low cut to hear it). Hiss: gain-staging noise with a sweeping EQ and random pops. Clicks: switch and mute-button bursts with clicks, thumps and pops. Jack in: scratchy contact while the tip slides in, a thump as it seats, then hum and hiss come on. Jack out: steady hum, a thump and a pop, then sputtering contact that dies. Loose jack: contact coming and going, every change a click, thump or pop. Touching the tip: a finger on the plug, the body picks up the mains and the hum wobbles. The jack kinds go through a loud amp and speaker (heavy clipping, a boom around 90 to 140 Hz, a hard bite in the upper mids) and keep their low end whatever the Low cut says; their thumps are long and booming. They also throw their level about at random and fire arcs, loud clipped bursts, more of them the more violent. Bus brake: a very high thin squeal (2 to 7 kHz) that slides, jumps between modes, shudders with stick-slip and wobbles; raise the High cut to let it through. The mixer squeal and ride now also reach into the very high register. The "How violent" and "Speed" sliders shape them.</span>
          </Panel>
          <Panel title="Random dynamics" aside={<Button small active={tameOn} onClick={() => setTameOn(!tameOn)}>{tameOn ? 'on' : 'off'}</Button>}>
            <Slider label="Chance that a sound is tamed" value={tameChance} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setTameChance} />
            <Slider label="Softest it can be tamed by" value={tameMax} min={1} max={48} step={1} format={(v) => `−${v} dB`} onChange={(v) => { setTameMax(v); if (v < tameMin) setTameMin(v); }} />
            <Slider label="Least it can be tamed by" value={tameMin} min={0} max={48} step={1} format={(v) => `−${v} dB`} onChange={(v) => { setTameMin(v); if (v > tameMax) setTameMax(v); }} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>Chosen sounds are turned down by a random number of dB within the range, on top of the level matching, so loud and soft sounds alternate.</span>
          </Panel>
          <Panel title="Level matching">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button small active={norm === 'off'} onClick={() => setNorm('off')}>off</Button>
              <Button small active={norm === 'peak'} onClick={() => setNorm('peak')}>normalise peaks</Button>
              <Button small active={norm === 'loud'} onClick={() => setNorm('loud')}>match loudness (RMS)</Button>
            </div>
            {norm === 'loud' && <Slider label="Target loudness" value={target} min={-36} max={-6} step={1} format={(v) => `${v} dB RMS`} onChange={setTarget} />}
          </Panel>
          <Panel title="Tame processed sounds" aside={<Button small active={squashOn} onClick={() => setSquashOn(!squashOn)}>{squashOn ? 'on' : 'off'}</Button>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0 }}>compresses sounds with random processing, an effect chain or noise towards their own average, so their loud moments do not overwhelm the mix</span>
            {squashOn && <Slider label="Amount" value={squash} min={0} max={100} step={1} format={(v) => (v < 30 ? `${v}% · gentle` : v < 70 ? `${v}%` : `${v}% · flat`)} onChange={setSquash} />}
          </Panel>
          <Panel title="Capture for the sound map" aside={<span className="label">{capCount} in the map</span>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Every sound is drawn from a seed with the settings above and rendered offline twice: with its effects but without trajectory or reverb (what the map will analyse), and as Clatter plays it. Generate renders without playing; "capture what I play" keeps the sounds as you clatter.</span>
            <Slider label="Sounds to generate" value={genN} min={1} max={1000} step={1} onChange={setGenN} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Button primary disabled={!!genBusy} onClick={() => void generate()}>{genBusy ?? `⚄ Generate ${genN}`}</Button>
              {genBusy && <Button small onClick={() => { genStop.current = true; }}>stop</Button>}
              <Button small active={capLiveOn} onClick={() => setCapLiveOn(!capLiveOn)}>{capLiveOn ? '● capturing what I play' : 'capture what I play: off'}</Button>
              <Button small onClick={() => setView('soundmap')}>Sound map →</Button>
            </div>
          </Panel>
          <PathsPanel liked={liked} setLiked={setLiked} lean={leanPct} setLean={setLean} msg={setMsg} />
          <Panel title="Export for a DAW" aside={<span className="label">{evCount} sounds captured</span>}>
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Press "● Record performance" and clatter: every sound triggered while recording is kept with all its random choices (portion, pitch, trajectory, reverb, dynamics, effects). Then export them as separate files, rendered one by one, to compose with them in a DAW.</span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button small active={exportMode === 'each'} onClick={() => setExportMode('each')}>one file per sound</Button>
              <Button small active={exportMode === 'tracks'} onClick={() => setExportMode('tracks')}>sounds packed on tracks, aligned</Button>
              <Button small active={withReverb} onClick={() => setWithReverb(!withReverb)}>{withReverb ? 'reverb included' : 'no reverb (dry)'}</Button>
              {([16, 24, 32] as const).map((b) => <Button key={b} small active={bits === b} onClick={() => setBits(b)}>{b === 32 ? '32 float' : `${b} bit`}</Button>)}
            </div>
            {exportMode === 'tracks' && <Slider label="Most tracks" value={maxTracks} min={1} max={64} step={1} onChange={setMaxTracks} />}
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>
              {exportMode === 'each' ? 'Every sound is its own stereo .wav, with its start time in the name (001_t12.340s_name.wav). Drop it on its own track at that time.' : 'Sounds that do not overlap share a track; each track is a full-length stereo .wav starting at time zero, so they line up when all are dropped at the start of a DAW project.'} A sounds.csv lists every sound's settings.
            </span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button onClick={() => void exportStems()} disabled={!!exporting || !evCount}>{exporting ?? '⤓ Export separated sounds (zip)'}</Button>
              <Button small onClick={() => { events.current = []; setEvCount(0); }}>forget captured sounds</Button>
            </div>
          </Panel>
          <Panel title="Random transposition" aside={<Button small active={pitchOn} onClick={() => setPitchOn(!pitchOn)}>{pitchOn ? 'on' : 'off'}</Button>}>
            <Slider label="Range (each trigger draws within ±)" value={pitch} min={0} max={36} step={0.5} format={(v) => `±${v} st`} onChange={setPitch} />
          </Panel>
          <Panel title="Panoramic trajectories (one chosen at random per sound)">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {TRAJ.map(([k, label]) => (
                <Button key={k} small active={trajOn[k]} onClick={() => setTrajOn((t) => ({ ...t, [k]: !t[k] }))}>{label}</Button>
              ))}
            </div>
            <Slider label="Stereo width" value={width} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setWidth} />
            <Slider label="Journey: chance of a random effect chain and of Transform processing" value={journeyFx} min={0} max={100} step={1} format={(v) => (v === 0 ? 'never: always raw' : `${v}%`)} onChange={setJourneyFx} />
            <Slider label="Journey: tremolo that has built up by the far field" value={tremDepth} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setTremDepth} />
            <Button small active={journeyLink} onClick={() => setJourneyLink(!journeyLink)} title="when a journey reaches the far field, another sound starts there and comes towards you">{journeyLink ? 'a journey triggers a related sound when it reaches the far field' : 'a journey is a single sound'}</Button>
            <Slider label="Doppler shift at the fastest moment" value={dopSt} min={0} max={8} step={0.1} format={(v) => `±${v.toFixed(1)} st`} onChange={setDopSt} />
            <Slider label="Distance: how much level, brightness and reverb follow it" value={distAmt} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={setDistAmt} />
            <span className="label" style={{ textTransform: 'none', letterSpacing: 0, lineHeight: 1.5 }}>Every moving trajectory carries a Doppler shift: the pitch rises while the sound comes towards you and falls while it leaves, most at its fastest. A far sound is quieter, duller and more in the reverb; a near one is louder and brighter. Even the left-right sweeps now pass at a little distance, so they shift too. Fixed positions do not move, so they have no shift. A journey is the raw sound, dry and near, with a clear attack; it leaves at once for the far field with a growing tremolo, the Doppler and the reverb it gathers on the way, and when it arrives a relative of it (the same family if there is one) is triggered there and comes towards you. With the chance above at 0 a journey is always the raw sound; above 0 some journeys also get a random effect chain and Transform processing. It lasts as long as the sound's portion, so use longer portions for a long journey.</span>
          </Panel>
          <Panel title="Random reverb">
            <Slider label="Reverb amount: minimum" value={revMin} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => { setRevMin(v); if (v > revMax) setRevMax(v); }} />
            <Slider label="Reverb amount: maximum" value={revMax} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => { setRevMax(v); if (v < revMin) setRevMin(v); }} />
          </Panel>
          <Panel title="Reverb sound" aside={<span className="label">built from separate decay times for lows, mids and highs</span>}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {REV_PRESETS.map(([name, v]) => <Button key={name} small onClick={() => setRev({ ...REV0, ...v })}>{name}</Button>)}
            </div>
            <Slider label="Reverb time" value={rev.time} min={0.3} max={12} step={0.1} format={(v) => `${v} s`} onChange={(v) => setRev({ time: v })} />
            <Slider label="Pre-delay" value={rev.pre} min={0} max={200} step={1} format={(v) => `${v} ms`} onChange={(v) => setRev({ pre: v })} />
            <Slider label="High damping (highs die faster)" value={rev.damp} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => setRev({ damp: v })} />
            <Slider label="Bass decay (× reverb time)" value={rev.bass} min={0.3} max={1.8} step={0.05} format={(v) => `×${v.toFixed(2)}`} onChange={(v) => setRev({ bass: v })} />
            <Slider label="Early reflections" value={rev.early} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => setRev({ early: v })} />
            <Slider label="Stereo spread" value={rev.spread} min={0} max={100} step={1} format={(v) => `${v}%`} onChange={(v) => setRev({ spread: v })} />
          </Panel>
          <Panel title="Reverb EQ" aside={<span className="label">shapes only the reverb, live</span>}>
            <Slider label="Low cut" value={rev.lowCut} min={20} max={800} step={5} format={(v) => `${v} Hz`} onChange={(v) => setRev({ lowCut: v })} />
            <Slider label="Bass shelf (below 220 Hz)" value={rev.lowShelf} min={-12} max={12} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={(v) => setRev({ lowShelf: v })} />
            <Slider label="Mid band frequency" value={rev.midF} min={200} max={6000} step={10} format={(v) => `${v} Hz`} onChange={(v) => setRev({ midF: v })} />
            <Slider label="Mid band gain" value={rev.midG} min={-12} max={12} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={(v) => setRev({ midG: v })} />
            <Slider label="Treble shelf (above 4.2 kHz)" value={rev.highShelf} min={-18} max={9} step={0.5} format={(v) => `${v > 0 ? '+' : ''}${v} dB`} onChange={(v) => setRev({ highShelf: v })} />
            <Slider label="High cut" value={rev.highCut} min={1000} max={20000} step={100} format={(v) => `${v} Hz`} onChange={(v) => setRev({ highCut: v })} />
          </Panel>
        </>
      }
    />
  );
}
