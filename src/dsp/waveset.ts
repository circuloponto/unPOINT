import type { Channels, ModuleDef, NumParam, SelParam, Values } from './types';
import { joinChannels, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;
const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({
  kind: 'sel', id, label, def, options: options.map(([value, text]) => ({ value, label: text })),
});
const pct = (v: number) => `${Math.round(v)}%`;
const hz = (v: number) => `${Math.round(v)} Hz`;

/**
 * A waveset runs from one upward zero crossing to the next. Boundaries are found on the channel sum so
 * stereo channels are cut at the same places. Wavesets shorter than `minLen` samples are merged forward
 * (noise gives thousands of tiny ones).
 */
function cutPoints(ch: Channels, minLen: number): number[] {
  const n = ch[0].length;
  const m = new Float32Array(n);
  for (const d of ch) for (let i = 0; i < n; i++) m[i] += d[i];
  const cuts = [0];
  for (let i = 1; i < n; i++) if (m[i - 1] < 0 && m[i] >= 0 && i - cuts[cuts.length - 1] >= minLen) cuts.push(i);
  if (cuts[cuts.length - 1] < n) cuts.push(n);
  return cuts;
}

/** units = groups of `group` consecutive wavesets */
function units(ch: Channels, group: number, minLen: number): Channels[] {
  const cuts = cutPoints(ch, minLen);
  const out: Channels[] = [];
  for (let i = 0; i + 1 < cuts.length; i += group) {
    const e = cuts[Math.min(cuts.length - 1, i + group)];
    if (e - cuts[i] > 1) out.push(ch.map((d) => d.slice(cuts[i], e)));
  }
  if (!out.length) throw new Error('Waveset: no wavesets found in this sound');
  return out;
}

const resampleTo = (d: Float32Array, len: number): Float32Array => {
  const o = new Float32Array(Math.max(1, len));
  const r = (d.length - 1) / Math.max(1, len - 1);
  for (let i = 0; i < o.length; i++) {
    const p = i * r;
    const i0 = Math.floor(p);
    const f = p - i0;
    o[i] = d[i0] * (1 - f) + d[Math.min(d.length - 1, i0 + 1)] * f;
  }
  return o;
};
const cat = (pieces: Channels[]): Channels => joinChannels(pieces, 0);

const group = P('group', 'Wavesets per unit', 1, 64, 1, 1);
const minLen = P('minLen', 'Merge wavesets shorter than', 1, 400, 1, 8, (v) => `${v} samples`);
const seed = P('seed', 'Seed', 1, 999, 1, 5);

function wsModule(id: string, name: string, blurb: string, about: string, params: ModuleDef['params'], summary: ModuleDef['summary'], op: (u: Channels[], v: Values, sr: number) => Channels[]): ModuleDef {
  return {
    id, tab: 'distort', name, blurb, about: about + ' A waveset is the stretch of sound between two upward zero crossings.', params: [group, minLen, ...params], summary,
    process(a, v) {
      const u = units(a.ch, num(v, 'group'), num(v, 'minLen'));
      const res = op(u, v, a.sr);
      if (!res.length) throw new Error(`${name}: nothing left`);
      return { ch: cat(res), sr: a.sr };
    },
  };
}

const omit = wsModule('ws-omit', 'Waveset omit', 'delete some wavesets', 'Deletes some of the wavesets: every Nth one, or a random share. The sound is shortened and roughened into a gritty, broken version of itself.',
  [SEL('how', 'Which', 'chance', [['chance', 'random share'], ['nth', 'every Nth']]), P('amount', 'Share / N', 1, 100, 1, 30, (v) => `${v}`), seed],
  (v) => [str(v, 'how') === 'nth' ? `every ${num(v, 'amount')}th` : pct(num(v, 'amount'))],
  (u, v) => {
    const rand = rng(num(v, 'seed') * 3);
    return u.filter((_, i) => (str(v, 'how') === 'nth' ? (i + 1) % num(v, 'amount') !== 0 : rand() * 100 >= num(v, 'amount')));
  });

const repeat = wsModule('ws-repeat', 'Waveset repeat', 'each waveset repeated', 'Plays each unit several times. Duration grows by the number of repeats while the pitch character stays; at high repeat counts the sound slows into stuttering, grainy slow motion.',
  [P('times', 'Repeats', 1, 16, 1, 3)],
  (v) => [`× ${num(v, 'times')}`],
  (u, v) => u.flatMap((x) => Array.from({ length: num(v, 'times') }, () => x)));

const reverse = wsModule('ws-reverse', 'Waveset reverse', 'each waveset played backwards', 'Reverses every unit in place. Time still runs forwards, but the inside of each tiny cycle is flipped, giving a subtly strange, "sucked-in" colour.',
  [],
  () => ['each reversed'],
  (u) => u.map((x) => x.map((d) => d.slice().reverse())));

const shuffle = wsModule('ws-shuffle', 'Waveset shuffle', 'mix the order of wavesets', 'Shuffles the units within blocks of a chosen size. Small blocks give a noisy blur; large blocks scramble the sound\'s structure while every unit is intact.',
  [P('block', 'Block size (units)', 2, 400, 1, 12), seed],
  (v) => [`blocks of ${num(v, 'block')}`],
  (u, v) => {
    const rand = rng(num(v, 'seed') * 11);
    const out: Channels[] = [];
    const B = num(v, 'block');
    for (let s = 0; s < u.length; s += B) {
      const blk = u.slice(s, s + B);
      for (let i = blk.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [blk[i], blk[j]] = [blk[j], blk[i]]; }
      out.push(...blk);
    }
    return out;
  });

const average = wsModule('ws-average', 'Waveset average', 'blend neighbouring wavesets', 'Replaces each run of units by their average waveform: all are resampled to the mean length and blended. The sound becomes smoother, closer to a pure, repeated cycle, losing rough detail. Keep length repeats the average so duration is unchanged.',
  [P('run', 'Units averaged', 2, 32, 1, 4), SEL('keep', 'Duration', 'keep', [['keep', 'keep length'], ['short', 'shorter (one per run)']])],
  (v) => [`${num(v, 'run')} averaged`],
  (u, v) => {
    const out: Channels[] = [];
    const R = num(v, 'run');
    for (let s = 0; s < u.length; s += R) {
      const run = u.slice(s, s + R);
      const mean = Math.max(2, Math.round(run.reduce((x, y) => x + y[0].length, 0) / run.length));
      const avg: Channels = run[0].map(() => new Float32Array(mean));
      for (const x of run) x.forEach((d, c) => { const r = resampleTo(d, mean); for (let i = 0; i < mean; i++) avg[c][i] += r[i] / run.length; });
      const times = str(v, 'keep') === 'keep' ? run.length : 1;
      for (let k = 0; k < times; k++) out.push(avg);
    }
    return out;
  });

const telescope = wsModule('ws-telescope', 'Waveset telescope', 'compress runs into single cycles', 'Squeezes each run of units into one, summing them at the mean length. The sound shortens a lot and its pitch stays; denser, more intense and a little harsher.',
  [P('run', 'Units per cycle', 2, 32, 1, 3)],
  (v) => [`${num(v, 'run')}→1`],
  (u, v) => {
    const out: Channels[] = [];
    const R = num(v, 'run');
    for (let s = 0; s < u.length; s += R) {
      const run = u.slice(s, s + R);
      const mean = Math.max(2, Math.round(run.reduce((x, y) => x + y[0].length, 0) / run.length));
      const sum: Channels = run[0].map(() => new Float32Array(mean));
      for (const x of run) x.forEach((d, c) => { const r = resampleTo(d, mean); for (let i = 0; i < mean; i++) sum[c][i] += r[i] / Math.sqrt(run.length); });
      out.push(sum);
    }
    return out;
  });

const multiply = wsModule('ws-multiply', 'Waveset multiply (octave up)', 'pitch × 2, 3 or 4 by compressing cycles', 'Replaces each unit by two, three or four faster copies, squeezed into the same time: a rough octave-or-more up with a distinctive, buzzy character that no normal pitch shifter gives. Duration is kept.',
  [P('mult', 'Multiply by', 2, 8, 1, 2)],
  (v) => [`× ${num(v, 'mult')}`],
  (u, v) => u.flatMap((x) => {
    const k = num(v, 'mult');
    const small = x.map((d) => resampleTo(d, Math.max(2, Math.round(d.length / k))));
    return Array.from({ length: k }, () => small);
  }));

const divide = wsModule('ws-divide', 'Waveset divide (octave down)', 'pitch ÷ 2, 3 or 4', 'Stretches every Nth unit across the time of N units, so the pitch falls by that factor and the duration is kept. Sub-octave grit, rougher the larger the divisor.',
  [P('div', 'Divide by', 2, 8, 1, 2)],
  (v) => [`÷ ${num(v, 'div')}`],
  (u, v) => {
    const out: Channels[] = [];
    const Dv = num(v, 'div');
    for (let s = 0; s < u.length; s += Dv) {
      const run = u.slice(s, s + Dv);
      const total = run.reduce((x, y) => x + y[0].length, 0);
      out.push(run[0].map((d) => resampleTo(d, total)));
    }
    return out;
  });

const filt = wsModule('ws-filter', 'Waveset filter', 'keep only wavesets in a frequency range', 'Discards every waveset whose length corresponds to a frequency outside the chosen range, a crude, harsh, unmistakably wavesetty kind of filter.',
  [P('lo', 'Lowest frequency kept', 20, 8000, 1, 200, hz), P('hi', 'Highest frequency kept', 40, 20000, 1, 2000, hz)],
  (v) => [`${hz(num(v, 'lo'))}–${hz(num(v, 'hi'))}`],
  (u, v, sr) => u.filter((x) => { const f = sr / x[0].length; return f >= num(v, 'lo') && f <= num(v, 'hi'); }));

const stretch = wsModule('ws-stretch', 'Waveset time stretch', 'slow down by repeating, keep pitch', 'Stretches time by repeating wavesets a fractional number of times, which keeps the original cycles and pitch (unlike resampling), with a characteristic stuttering grain. Good for extreme stretches.',
  [P('factor', 'Stretch', 1, 20, 0.1, 4, (v) => `×${v.toFixed(1)}`)],
  (v) => [`×${num(v, 'factor')}`],
  (u, v) => {
    const out: Channels[] = [];
    let carry = 0;
    for (const x of u) {
      carry += num(v, 'factor');
      const k = Math.floor(carry);
      carry -= k;
      for (let i = 0; i < k; i++) out.push(x);
    }
    return out;
  });

export const WAVESET_MODULES: ModuleDef[] = [omit, repeat, reverse, shuffle, average, telescope, multiply, divide, filt, stretch];
