/**
 * The SoundMagic family as effects: the spectral processes after Michael Norris's SoundMagic Spectral (see engine.js),
 * each run offline over the sound in the chain. They use the very same engine as the instrument, so a setting that sounds
 * right there sounds the same here. Most of them choose at random, so each render is a little different.
 */
import type { Audio, Channels, ModuleDef, ParamDef, Values } from '../types';
import { Engine, FX, params } from './engine';
import { myScale, show } from './scale';

const BLOCK = 128;
const MAX_SECS = 600;

/** one process over a whole sound; the delay the windows cause is taken off the front */
export function renderSoundMagic(a: Audio, id: string, v: Values, tail: number): Channels {
  const e = new Engine(a.sr);
  e.set(id, v, myScale());
  const lat = e.latency();
  const keep = Math.min(MAX_SECS * a.sr, a.ch[0].length + Math.round(tail * a.sr));
  const total = keep + lat;
  const l = a.ch[0], r = a.ch[1] ?? a.ch[0];
  const inL = new Float32Array(total), inR = new Float32Array(total);
  inL.set(l.subarray(0, Math.min(total, l.length)));
  inR.set(r.subarray(0, Math.min(total, r.length)));
  const oL = new Float32Array(total), oR = new Float32Array(total);
  for (let i = 0; i < total; i += BLOCK) {
    const n = Math.min(BLOCK, total - i);
    e.process(inL.subarray(i, i + n), inR.subarray(i, i + n), oL.subarray(i, i + n), oR.subarray(i, i + n), n);
  }
  return [oL.slice(lat), oR.slice(lat)];
}

/** the controls a random draw must leave alone: drawn at random they thin the sound out, bury it or make the render too long */
const STEADY = ['bright', 'lo', 'hi', 'fb', 'mix', 'gain'];
/**
 * Random settings made safe for a SoundMagic process: its own controls keep what was drawn; brightness, the cutoffs, feedback,
 * mix and gain go back to their defaults, the FFT size stays at 4096 or under and the tail is kept short.
 */
export function steadySoundMagic(def: ModuleDef, v: Values): Values {
  if (def.tab !== 'soundmagic') return v;
  for (const p of def.params) if (STEADY.includes(p.id)) v[p.id] = p.def;
  const fft = def.params.find((p) => p.id === 'fft');
  if (fft) v.fft = String(Math.min(4096, Number(fft.def) || 2048));
  const tail = def.params.find((p) => p.id === 'tail');
  if (tail && typeof tail.def === 'number') v.tail = Math.min(tail.def, 2);
  return v;
}

export const SOUNDMAGIC_MODULES: ModuleDef[] = FX.map((f): ModuleDef => {
  const q = params(f.id);
  const own = new Set(f.p.map((p) => p[0]));
  const list: ParamDef[] = [
    ...q.s.map(([id, label, def, options]): ParamDef => ({ kind: 'sel', id, label, def, options: options.map(([value, lab]) => ({ value, label: id === 'scale' && value === 'custom' ? 'My scale (set in the SoundMagic instrument)' : lab })) })),
    ...q.p.map(([id, label, min, max, step, def, unit]): ParamDef => ({ kind: 'num', id, label, min, max, step, def, fmt: (x: number) => show(unit, x) })),
    { kind: 'num', id: 'tail', label: 'Tail after the sound', min: 0, max: 30, step: 0.5, def: f.cat === 'Smoothing' || f.cat === 'Sustaining' ? 4 : 1, fmt: (x: number) => `${x.toFixed(1)} s` },
  ];
  return {
    id: `sm-${f.id}`,
    tab: 'soundmagic',
    name: f.name,
    blurb: `${f.cat.toLowerCase()} · ${f.about.split(/[.:]/)[0].toLowerCase()}`,
    about: `${f.about} After Michael Norris's SoundMagic Spectral.`,
    params: list,
    summary: (v) => [
      ...q.p.filter((p) => own.has(p[0])).slice(0, 2).map((p) => `${p[1].toLowerCase()} ${show(p[6], v[p[0]] as number)}`),
      ...(f.time ? [] : [`FFT ${v.fft as string}`]),
    ],
    process(a, v) {
      const ch = renderSoundMagic(a, f.id, v, v.tail as number);
      return { ch, sr: a.sr, notes: [`${f.name}${f.time ? '' : `: FFT ${v.fft as string}`}`] };
    },
  };
});
