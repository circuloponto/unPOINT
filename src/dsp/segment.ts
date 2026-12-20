import type { Channels, ModuleDef, NumParam, SelParam, Values } from './types';
import { joinChannels, msToSamples, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;

const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
const SEL = (id: string, label: string, def: string, options: [string, string][]): SelParam => ({
  kind: 'sel', id, label, def, options: options.map(([value, text]) => ({ value, label: text })),
});
const ms = (v: number) => `${Math.round(v)} ms`;
const pct = (v: number) => `${Math.round(v)}%`;
const dB = (v: number) => `${v} dB`;
const seed = P('seed', 'Seed', 1, 999, 1, 11);

// ---------------------------------------------------------------- helpers

const monoOf = (ch: Channels): Float32Array => {
  const n = ch[0].length;
  const m = new Float32Array(n);
  for (const d of ch) for (let i = 0; i < n; i++) m[i] += d[i] / ch.length;
  return m;
};
const slice = (ch: Channels, s: number, e: number): Channels => ch.map((d) => d.slice(Math.max(0, s), Math.max(0, e)));
const silence = (ch: Channels, n: number): Channels => ch.map(() => new Float32Array(Math.max(1, n)));
const reversed = (ch: Channels): Channels => ch.map((d) => d.slice().reverse());

/** smoothed amplitude envelope (fast attack, slower release) */
function envelopeOf(m: Float32Array, sr: number, relMs = 20): Float32Array {
  const rel = Math.exp(-1 / ((relMs / 1000) * sr));
  const att = Math.exp(-1 / (0.002 * sr));
  const o = new Float32Array(m.length);
  let e = 0;
  for (let i = 0; i < m.length; i++) {
    const x = Math.abs(m[i]);
    e = x > e ? att * e + (1 - att) * x : rel * e + (1 - rel) * x;
    o[i] = e;
  }
  return o;
}

type Seg = [number, number];

/** sections of sound above `thrDb` below the peak; quiet gaps shorter than minGap do not split, short blips are dropped */
function findEvents(m: Float32Array, sr: number, thrDb: number, minGapMs: number, minLenMs: number): Seg[] {
  const env = envelopeOf(m, sr, 15);
  let peak = 0;
  for (let i = 0; i < env.length; i++) peak = Math.max(peak, env[i]);
  const thr = peak * Math.pow(10, thrDb / 20);
  const raw: Seg[] = [];
  let start = -1;
  for (let i = 0; i < env.length; i++) {
    if (env[i] >= thr) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      raw.push([start, i]);
      start = -1;
    }
  }
  if (start >= 0) raw.push([start, env.length]);
  const gap = (minGapMs / 1000) * sr;
  const merged: Seg[] = [];
  for (const s of raw) {
    const last = merged[merged.length - 1];
    if (last && s[0] - last[1] < gap) last[1] = s[1];
    else merged.push([s[0], s[1]]);
  }
  const minLen = (minLenMs / 1000) * sr;
  return merged.filter((s) => s[1] - s[0] >= minLen);
}

/** boundaries at the dips between loudness peaks (syllable-like segments covering the whole sound) */
function findSyllables(m: Float32Array, sr: number, smoothMs: number, dipPct: number, minLenMs: number): Seg[] {
  const env = envelopeOf(m, sr, smoothMs);
  const n = env.length;
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, env[i]);
  const floor = peak * 0.03;
  const minLen = (minLenMs / 1000) * sr;
  const hop = Math.max(1, Math.round(sr * 0.002));
  const cuts: number[] = [0];
  let curPeak = 0;
  let curMin = Infinity;
  let minAt = 0;
  for (let i = 0; i < n; i += hop) {
    const e = env[i];
    if (e > curPeak) {
      curPeak = e;
      curMin = e;
      minAt = i;
    } else if (e < curMin) {
      curMin = e;
      minAt = i;
    }
    // a dip is confirmed once the envelope has climbed back above the minimum by the dip margin
    if (curPeak > floor && curMin < curPeak * (1 - dipPct / 100) && e > curMin + (curPeak - curMin) * 0.5 && minAt - cuts[cuts.length - 1] >= minLen) {
      cuts.push(minAt);
      curPeak = e;
      curMin = e;
      minAt = i;
    }
  }
  cuts.push(n);
  const segs: Seg[] = [];
  for (let k = 0; k < cuts.length - 1; k++) if (cuts[k + 1] - cuts[k] > 8) segs.push([cuts[k], cuts[k + 1]]);
  return segs;
}

const join = (pieces: Channels[], xfMs: number, sr: number): Channels => joinChannels(pieces, msToSamples(xfMs, sr));
const need = (pieces: unknown[], what: string) => {
  if (!pieces.length) throw new Error(`${what}: nothing found to work with. Try a lower threshold`);
};
function shuffle<T>(arr: T[], rand: () => number) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
const energy = (ch: Channels, s: number, e: number) => {
  let sum = 0;
  for (const d of ch) for (let i = s; i < e; i++) sum += d[i] * d[i];
  return Math.sqrt(sum / Math.max(1, (e - s) * ch.length));
};

const evP = [P('thr', 'Threshold', -70, -6, 1, -35, dB), P('minGap', 'Bridge gaps shorter than', 5, 1500, 1, 80, ms), P('minLen', 'Ignore events shorter than', 5, 1000, 1, 30, ms)];

// ---------------------------------------------------------------- modules

const envelopeCut: ModuleDef = {
  id: 'envelope-cut',
  tab: 'time',
  name: 'Envelope cut',
  blurb: 'keep the events, drop the silence',
  about: 'Finds every stretch of sound that rises above the threshold and discards the quiet between them. Gap puts a fixed pause between the events (0 = back to back). Use it to tighten a rambling recording into a string of gestures.',
  params: [...evP, P('gap', 'Gap between events', 0, 2000, 1, 0, ms), P('fade', 'Crossfade', 1, 100, 1, 8, ms)],
  summary: (v) => [`thr ${dB(num(v, 'thr'))}`, `gap ${ms(num(v, 'gap'))}`],
  process(a, v) {
    const evs = findEvents(monoOf(a.ch), a.sr, num(v, 'thr'), num(v, 'minGap'), num(v, 'minLen'));
    need(evs, 'Envelope cut');
    const pieces: Channels[] = [];
    evs.forEach((e, k) => {
      if (k > 0 && num(v, 'gap') > 0) pieces.push(silence(a.ch, msToSamples(num(v, 'gap'), a.sr)));
      pieces.push(slice(a.ch, e[0], e[1]));
    });
    return { ch: join(pieces, num(v, 'fade'), a.sr), sr: a.sr };
  },
};

const isolate: ModuleDef = {
  id: 'isolate-rejoin',
  tab: 'time',
  name: 'Isolate and rejoin',
  blurb: 'pick some events, string them together',
  about: 'Detects the events like Envelope cut, then keeps only a chosen group (the loudest, the longest, every Nth, or random ones) and joins them in their original order or shuffled.',
  params: [...evP, SEL('pick', 'Keep', 'loud', [['loud', 'the loudest'], ['long', 'the longest'], ['every', 'every Nth'], ['rand', 'random ones']]), P('count', 'How many / N', 1, 64, 1, 4), SEL('order', 'Order', 'orig', [['orig', 'original order'], ['shuffle', 'shuffled']]), P('gap', 'Gap', 0, 2000, 1, 60, ms), seed],
  summary: (v) => [`${str(v, 'pick')} ${num(v, 'count')}`, str(v, 'order')],
  process(a, v) {
    const m = monoOf(a.ch);
    const evs = findEvents(m, a.sr, num(v, 'thr'), num(v, 'minGap'), num(v, 'minLen'));
    need(evs, 'Isolate and rejoin');
    const rand = rng(num(v, 'seed') * 29);
    const K = num(v, 'count');
    let sel: Seg[];
    const p = str(v, 'pick');
    if (p === 'loud') sel = evs.slice().sort((x, y) => energy(a.ch, y[0], y[1]) - energy(a.ch, x[0], x[1])).slice(0, K);
    else if (p === 'long') sel = evs.slice().sort((x, y) => y[1] - y[0] - (x[1] - x[0])).slice(0, K);
    else if (p === 'every') sel = evs.filter((_, i) => i % K === 0);
    else sel = shuffle(evs.slice(), rand).slice(0, K);
    sel.sort((x, y) => x[0] - y[0]);
    if (str(v, 'order') === 'shuffle') shuffle(sel, rand);
    const pieces: Channels[] = [];
    sel.forEach((e, k) => {
      if (k > 0 && num(v, 'gap') > 0) pieces.push(silence(a.ch, msToSamples(num(v, 'gap'), a.sr)));
      pieces.push(slice(a.ch, e[0], e[1]));
    });
    return { ch: join(pieces, 8, a.sr), sr: a.sr };
  },
};

const syllables: ModuleDef = {
  id: 'syllables',
  tab: 'time',
  name: 'Syllables',
  blurb: 'cut at the loudness dips and rearrange',
  about: 'Cuts the sound wherever the loudness dips between two peaks (word syllables, drum hits, bird notes), then rearranges the pieces. Dip depth is how deep a dip must be to count as a cut; lower values cut more often.',
  params: [P('smooth', 'Smoothing', 5, 80, 1, 20, ms), P('dip', 'Dip depth', 5, 95, 1, 40, pct), P('minLen', 'Shortest syllable', 20, 1000, 1, 90, ms), SEL('action', 'Rearrange', 'shuffle', [['shuffle', 'shuffle'], ['rev', 'reverse the order'], ['reveach', 'reverse each syllable'], ['repeat', 'repeat each'], ['long', 'longest first'], ['alt', 'keep every other']]), P('repeats', 'Repeats', 2, 8, 1, 2), seed],
  summary: (v) => [str(v, 'action'), `dip ${pct(num(v, 'dip'))}`],
  process(a, v) {
    const segs = findSyllables(monoOf(a.ch), a.sr, num(v, 'smooth'), num(v, 'dip'), num(v, 'minLen'));
    need(segs, 'Syllables');
    const rand = rng(num(v, 'seed') * 41);
    let pieces = segs.map((s) => slice(a.ch, s[0], s[1]));
    const act = str(v, 'action');
    if (act === 'shuffle') shuffle(pieces, rand);
    else if (act === 'rev') pieces.reverse();
    else if (act === 'reveach') pieces = pieces.map(reversed);
    else if (act === 'repeat') pieces = pieces.flatMap((p) => Array.from({ length: num(v, 'repeats') }, () => p));
    else if (act === 'long') pieces.sort((x, y) => y[0].length - x[0].length);
    else if (act === 'alt') pieces = pieces.filter((_, i) => i % 2 === 0);
    return { ch: join(pieces, 6, a.sr), sr: a.sr };
  },
};

const scramble: ModuleDef = {
  id: 'scramble',
  tab: 'time',
  name: 'Scramble',
  blurb: 'shuffle equal slices',
  about: 'Cuts the sound into equal slices and shuffles them. Amount is how many slices take part: 100% shuffles everything, lower keeps most slices in place and swaps only a few.',
  params: [P('size', 'Slice size', 10, 4000, 1, 250, ms), P('amount', 'Amount', 0, 100, 1, 100, pct), P('fade', 'Crossfade', 1, 200, 1, 10, ms), seed],
  summary: (v) => [ms(num(v, 'size')), pct(num(v, 'amount'))],
  process(a, v) {
    const S = msToSamples(num(v, 'size'), a.sr);
    const n = a.ch[0].length;
    const pieces: Channels[] = [];
    for (let s = 0; s < n; s += S) pieces.push(slice(a.ch, s, Math.min(n, s + S)));
    const rand = rng(num(v, 'seed') * 17);
    const idx = pieces.map((_, i) => i).filter(() => rand() * 100 < num(v, 'amount'));
    const vals = shuffle(idx.slice(), rand);
    const out = pieces.slice();
    idx.forEach((slot, k) => (out[slot] = pieces[vals[k]]));
    return { ch: join(out, num(v, 'fade'), a.sr), sr: a.sr };
  },
};

const randomChunks: ModuleDef = {
  id: 'random-chunks',
  tab: 'time',
  name: 'Random chunks',
  blurb: 'new sound from random cuts',
  about: 'Builds a new sound by repeatedly taking a random-length chunk from a random place in the original and sticking it on the end, until the target length is reached.',
  params: [P('length', 'Result length', 0.5, 120, 0.5, 10, (v) => `${v} s`), P('min', 'Shortest chunk', 5, 2000, 1, 60, ms), P('max', 'Longest chunk', 10, 5000, 1, 400, ms), P('fade', 'Crossfade', 1, 200, 1, 12, ms), seed],
  summary: (v) => [`${num(v, 'length')} s`, `${num(v, 'min')}–${num(v, 'max')} ms`],
  process(a, v) {
    const rand = rng(num(v, 'seed') * 13);
    const n = a.ch[0].length;
    const target = Math.round(num(v, 'length') * a.sr);
    const pieces: Channels[] = [];
    let total = 0;
    const lo = msToSamples(Math.min(num(v, 'min'), num(v, 'max')), a.sr);
    const hi = msToSamples(Math.max(num(v, 'min'), num(v, 'max')), a.sr);
    while (total < target && pieces.length < 20000) {
      const L = Math.min(n, Math.round(lo + rand() * (hi - lo)));
      const s = Math.floor(rand() * Math.max(1, n - L));
      pieces.push(slice(a.ch, s, s + L));
      total += L;
    }
    return { ch: join(pieces, num(v, 'fade'), a.sr), sr: a.sr };
  },
};

const zeroCross: ModuleDef = {
  id: 'zero-cross-cuts',
  tab: 'time',
  name: 'Zero-crossing cuts',
  blurb: 'click-free cuts, no fades needed',
  about: 'Cuts at points where the waveform crosses zero, so pieces join without clicks and without fades. Then reorders, drops or reverses them. Short pieces (a few ms) give rough, buzzy micro-edits; long ones act as clean splices.',
  params: [P('size', 'Piece size', 1, 1000, 1, 40, ms), SEL('action', 'Action', 'shuffle', [['shuffle', 'shuffle'], ['drop', 'drop some'], ['rev', 'reverse the order'], ['reveach', 'reverse each piece']]), P('drop', 'Drop chance', 0, 100, 1, 30, pct), seed],
  summary: (v) => [ms(num(v, 'size')), str(v, 'action')],
  process(a, v) {
    const m = monoOf(a.ch);
    const n = m.length;
    const S = msToSamples(num(v, 'size'), a.sr);
    const cuts: number[] = [0];
    for (let t = S; t < n - 1; t += S) {
      let k = t;
      const lim = Math.min(n - 2, t + S);
      while (k < lim && !(m[k] <= 0 && m[k + 1] > 0)) k++;
      if (k >= lim) k = t;
      if (k > cuts[cuts.length - 1]) cuts.push(k);
    }
    cuts.push(n);
    let pieces: Channels[] = [];
    for (let i = 0; i < cuts.length - 1; i++) pieces.push(slice(a.ch, cuts[i], cuts[i + 1]));
    const rand = rng(num(v, 'seed') * 5);
    const act = str(v, 'action');
    if (act === 'shuffle') shuffle(pieces, rand);
    else if (act === 'drop') pieces = pieces.filter(() => rand() * 100 >= num(v, 'drop'));
    else if (act === 'rev') pieces.reverse();
    else pieces = pieces.map(reversed);
    need(pieces, 'Zero-crossing cuts');
    return { ch: join(pieces, 0, a.sr), sr: a.sr };
  },
};

const sorter: ModuleDef = {
  id: 'sorter',
  tab: 'time',
  name: 'Sorter',
  blurb: 'order the slices by a quality',
  about: 'Cuts the sound into slices (equal size or at the syllable dips) and puts them in order of loudness, length or brightness, quiet to loud or the reverse. A recording becomes a gradual climb from one extreme to the other.',
  params: [SEL('cut', 'Slices', 'equal', [['equal', 'equal size'], ['syl', 'at syllable dips']]), P('size', 'Slice size', 20, 3000, 1, 200, ms), SEL('key', 'Sort by', 'loud', [['loud', 'loudness'], ['len', 'length'], ['bright', 'brightness']]), SEL('dir', 'Direction', 'up', [['up', 'ascending'], ['down', 'descending']])],
  summary: (v) => [str(v, 'key'), str(v, 'dir')],
  process(a, v) {
    const m = monoOf(a.ch);
    const n = m.length;
    let segs: Seg[] = [];
    if (str(v, 'cut') === 'syl') segs = findSyllables(m, a.sr, 20, 40, 60);
    else {
      const S = msToSamples(num(v, 'size'), a.sr);
      for (let s = 0; s < n; s += S) segs.push([s, Math.min(n, s + S)]);
    }
    need(segs, 'Sorter');
    const keyOf = (s: Seg) => {
      if (str(v, 'key') === 'len') return s[1] - s[0];
      if (str(v, 'key') === 'loud') return energy(a.ch, s[0], s[1]);
      let zc = 0; // zero-crossing rate as brightness
      for (let i = s[0] + 1; i < s[1]; i++) if (m[i - 1] <= 0 !== m[i] <= 0) zc++;
      return zc / Math.max(1, s[1] - s[0]);
    };
    const keyed = segs.map((s) => ({ s, k: keyOf(s) }));
    keyed.sort((x, y) => (str(v, 'dir') === 'up' ? x.k - y.k : y.k - x.k));
    return { ch: join(keyed.map((x) => slice(a.ch, x.s[0], x.s[1])), 6, a.sr), sr: a.sr };
  },
};

const retime: ModuleDef = {
  id: 'retime',
  tab: 'time',
  name: 'Retime',
  blurb: 'move events in time',
  about: 'Detects events, then changes when they happen without altering the events themselves. "Scale the gaps" stretches or squeezes the silences (below 1 packs them tighter; above 1 spreads them). "Snap to a grid" nudges each event onto an even pulse, with Strength saying how firmly.',
  params: [...evP, SEL('mode', 'Mode', 'grid', [['scale', 'scale the gaps'], ['grid', 'snap to a grid']]), P('factor', 'Gap scale', 0, 4, 0.05, 0.5, (v) => `×${v.toFixed(2)}`), P('grid', 'Grid step', 50, 3000, 1, 500, ms), P('strength', 'Strength', 0, 100, 1, 100, pct)],
  summary: (v) => [str(v, 'mode') === 'grid' ? `grid ${ms(num(v, 'grid'))}` : `gaps ×${num(v, 'factor')}`],
  process(a, v) {
    const evs = findEvents(monoOf(a.ch), a.sr, num(v, 'thr'), num(v, 'minGap'), num(v, 'minLen'));
    need(evs, 'Retime');
    const G = (num(v, 'grid') / 1000) * a.sr;
    const placed: { s: number; e: Seg }[] = [];
    let cursor = 0;
    let prevEnd = 0;
    evs.forEach((e, k) => {
      const len = e[1] - e[0];
      let onset: number;
      if (str(v, 'mode') === 'scale') {
        onset = k === 0 ? e[0] : cursor + (e[0] - prevEnd) * num(v, 'factor');
      } else {
        const snapped = Math.round(e[0] / G) * G;
        onset = e[0] + (snapped - e[0]) * (num(v, 'strength') / 100);
      }
      onset = Math.max(onset, cursor); // events never overlap
      placed.push({ s: Math.round(onset), e });
      cursor = onset + len;
      prevEnd = e[1];
    });
    const total = Math.ceil(cursor) + 16;
    const out = a.ch.map(() => new Float32Array(total));
    const f = msToSamples(4, a.sr);
    for (const p of placed) {
      const len = p.e[1] - p.e[0];
      a.ch.forEach((d, c) => {
        for (let i = 0; i < len; i++) {
          let g = 1;
          if (i < f) g = i / f;
          if (len - 1 - i < f) g = Math.min(g, (len - 1 - i) / f);
          out[c][p.s + i] += d[p.e[0] + i] * g;
        }
      });
    }
    return { ch: out, sr: a.sr };
  },
};

const cantor: ModuleDef = {
  id: 'cantor-holes',
  tab: 'time',
  name: 'Cantor holes',
  blurb: 'fractal gaps cut into the sound',
  about: 'Removes the middle third of the sound, then the middle third of each remaining piece, and so on. Depth is how many rounds. "Silence" leaves the holes empty so rhythm and length are kept; "Remove" closes them up, so the sound gets shorter and the pieces collide. "Keep the holes" inverts it and plays only what was removed.',
  params: [P('depth', 'Depth', 1, 7, 1, 3), SEL('mode', 'Holes', 'silence', [['silence', 'silence'], ['remove', 'remove (shorter)']]), SEL('keep', 'Keep', 'ends', [['ends', 'the Cantor set (ends)'], ['holes', 'the holes (middles)']]), P('fade', 'Edge fade', 1, 100, 1, 8, ms)],
  summary: (v) => [`depth ${num(v, 'depth')}`, str(v, 'mode')],
  process(a, v) {
    const n = a.ch[0].length;
    const keep: Seg[] = [[0, n]];
    const holes: Seg[] = [];
    let cur: Seg[] = keep;
    for (let d = 0; d < num(v, 'depth'); d++) {
      const next: Seg[] = [];
      for (const [s, e] of cur) {
        const t = (e - s) / 3;
        if (t < 8) { next.push([s, e]); continue; }
        next.push([s, Math.round(s + t)], [Math.round(e - t), e]);
        holes.push([Math.round(s + t), Math.round(e - t)]);
      }
      cur = next;
    }
    const kept = str(v, 'keep') === 'ends' ? cur : holes;
    const f = msToSamples(num(v, 'fade'), a.sr);
    if (str(v, 'mode') === 'remove') {
      const sorted = kept.slice().sort((x, y) => x[0] - y[0]);
      need(sorted, 'Cantor holes');
      return { ch: join(sorted.map((s) => slice(a.ch, s[0], s[1])), num(v, 'fade'), a.sr), sr: a.sr };
    }
    const out = a.ch.map(() => new Float32Array(n));
    for (const [s, e] of kept) {
      const len = e - s;
      a.ch.forEach((d, c) => {
        for (let i = 0; i < len; i++) {
          let g = 1;
          const ff = Math.min(f, len >> 1);
          if (i < ff) g = i / ff;
          if (len - 1 - i < ff) g = Math.min(g, (len - 1 - i) / ff);
          out[c][s + i] = d[s + i] * g;
        }
      });
    }
    return { ch: out, sr: a.sr };
  },
};

const constrict: ModuleDef = {
  id: 'constrict',
  tab: 'time',
  name: 'Constrict',
  blurb: 'shorten the pauses',
  about: 'Finds the quiet pauses between events and shortens any that are longer than the limit. Amount is how much of the excess is removed: 100% caps every pause at the limit; 50% removes half of what exceeds it.',
  params: [P('thr', 'Silence below', -80, -10, 1, -45, dB), P('limit', 'Longest pause kept', 0, 3000, 1, 200, ms), P('amount', 'Amount', 0, 100, 1, 100, pct)],
  summary: (v) => [`pauses ≤ ${ms(num(v, 'limit'))}`],
  process(a, v) {
    const m = monoOf(a.ch);
    const evs = findEvents(m, a.sr, num(v, 'thr'), 5, 5);
    need(evs, 'Constrict');
    const lim = (num(v, 'limit') / 1000) * a.sr;
    const pieces: Channels[] = [];
    let prev = 0;
    for (const [s, e] of evs) {
      const gap = s - prev;
      const newGap = gap > lim ? lim + (gap - lim) * (1 - num(v, 'amount') / 100) : gap;
      if (newGap > 1) pieces.push(slice(a.ch, prev, prev + Math.round(newGap)));
      pieces.push(slice(a.ch, s, e));
      prev = e;
    }
    const tail = a.ch[0].length - prev;
    if (tail > 1) pieces.push(slice(a.ch, prev, prev + Math.min(tail, Math.round(Math.max(lim, 1)))));
    return { ch: join(pieces, 6, a.sr), sr: a.sr };
  },
};

const partition: ModuleDef = {
  id: 'partition',
  tab: 'time',
  name: 'Partition',
  blurb: 'cut in N parts, deal them in a new order',
  about: 'Cuts the sound into equal parts and deals them out in a pattern. Deal makes piles (every Nth part together, then the next pile). Interleave weaves the first half with the second half. Outside-in alternates last and first. Reverse flips the order.',
  params: [P('parts', 'Parts', 2, 64, 1, 8), SEL('pattern', 'Pattern', 'deal', [['deal', 'deal into piles'], ['weave', 'interleave halves'], ['outin', 'outside-in'], ['rev', 'reverse order']]), P('piles', 'Piles (deal)', 2, 8, 1, 3), P('fade', 'Crossfade', 1, 100, 1, 10, ms)],
  summary: (v) => [`${num(v, 'parts')} parts`, str(v, 'pattern')],
  process(a, v) {
    const n = a.ch[0].length;
    const K = num(v, 'parts');
    const bounds = Array.from({ length: K + 1 }, (_, i) => Math.round((i * n) / K));
    const idx = Array.from({ length: K }, (_, i) => i);
    let order: number[] = idx;
    const pat = str(v, 'pattern');
    if (pat === 'deal') {
      order = [];
      for (let p = 0; p < num(v, 'piles'); p++) for (const i of idx) if (i % num(v, 'piles') === p) order.push(i);
    } else if (pat === 'weave') {
      const h = Math.ceil(K / 2);
      order = [];
      for (let i = 0; i < h; i++) { order.push(i); if (h + i < K) order.push(h + i); }
    } else if (pat === 'outin') {
      order = [];
      let lo = 0;
      let hi = K - 1;
      while (lo <= hi) { order.push(lo++); if (lo <= hi) order.push(hi--); }
    } else order = idx.slice().reverse();
    return { ch: join(order.map((i) => slice(a.ch, bounds[i], bounds[i + 1])), num(v, 'fade'), a.sr), sr: a.sr };
  },
};

const excise: ModuleDef = {
  id: 'excise-insert',
  tab: 'time',
  name: 'Excise and insert',
  blurb: 'cut a part out, put something else in',
  about: 'Removes a stretch of the sound and, if you choose, puts another sound from your library in its place (or inserts it without removing anything). Position and length pick the part to cut out.',
  params: [P('pos', 'Position', 0, 100, 0.1, 40, pct), P('len', 'Length', 1, 20000, 1, 800, ms), SEL('mode', 'What happens', 'cut', [['cut', 'remove it'], ['replace', 'replace it with another sound'], ['insert', 'insert another sound, remove nothing']]), { kind: 'sound', id: 'other', label: 'Other sound', def: '' }, P('fade', 'Crossfade', 1, 500, 1, 15, ms)],
  summary: (v) => [`at ${pct(num(v, 'pos'))}`, str(v, 'mode')],
  async process(a, v, env) {
    const n = a.ch[0].length;
    const s = Math.round((num(v, 'pos') / 100) * (n - 1));
    const e = Math.min(n, s + msToSamples(num(v, 'len'), a.sr));
    const mode = str(v, 'mode');
    let ins: Channels | null = null;
    if (mode !== 'cut') {
      const id = str(v, 'other');
      const o = id ? await env.getAudio(id) : null;
      if (!o) throw new Error('Excise and insert: choose the other sound');
      ins = a.ch.map((_, c) => o.ch[Math.min(c, o.ch.length - 1)]);
      if (o.sr !== a.sr) {
        const r = o.sr / a.sr;
        ins = ins.map((d) => {
          const out = new Float32Array(Math.floor(d.length / r));
          for (let i = 0; i < out.length; i++) out[i] = d[Math.min(d.length - 1, Math.floor(i * r))];
          return out;
        });
      }
    }
    const before = slice(a.ch, 0, s);
    const after = slice(a.ch, mode === 'insert' ? s : e, n);
    const pieces: Channels[] = [];
    if (before[0].length > 1) pieces.push(before);
    if (ins) pieces.push(ins);
    if (after[0].length > 1) pieces.push(after);
    need(pieces, 'Excise and insert');
    return { ch: join(pieces, num(v, 'fade'), a.sr), sr: a.sr };
  },
};

export const SEGMENT_MODULES: ModuleDef[] = [envelopeCut, isolate, syllables, scramble, randomChunks, zeroCross, sorter, retime, cantor, constrict, partition, excise];
