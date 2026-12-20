import type { Channels, ModuleDef, NumParam, SelParam, Values } from './types';
import { clamp, cubic, joinChannels, msToSamples, rng } from './util';

const num = (v: Values, k: string) => v[k] as number;
const str = (v: Values, k: string) => v[k] as string;

const P = (id: string, label: string, min: number, max: number, step: number, def: number, fmt: (v: number) => string = String): NumParam => ({
  kind: 'num', id, label, min, max, step, def, fmt,
});
const ms = (v: number) => `${Math.round(v)} ms`;
const sec = (v: number) => `${v} s`;
const pct = (v: number) => `${Math.round(v)}%`;
const x2 = (v: number) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}×`;
const d2 = (v: number) => v.toFixed(2);
const XFADE = (def: number): NumParam => P('xfade', 'Crossfade', 0, 200, 1, def, ms);
const SEED = P('seed', 'Seed', 1, 999, 1, 7);

const len = (c: Channels) => c[0].length;
const slice = (c: Channels, from: number, to: number): Channels =>
  c.map((d) => d.slice(clamp(Math.round(from), 0, d.length), clamp(Math.round(to), 0, d.length)));
const reversed = (c: Channels): Channels => c.map((d) => Float32Array.from(d).reverse());
const nonEmpty = (pieces: Channels[]) => pieces.filter((p) => len(p) > 0);
const join = (pieces: Channels[], xf: number, fallback: Channels): Channels => {
  const ok = nonEmpty(pieces);
  return ok.length ? joinChannels(ok, xf) : fallback;
};
const MAX_OUT_SECONDS = 600;

// ---------------------------------------------------------------- back to back

const backToBack: ModuleDef = {
  id: 'back-to-back',
  tab: 'time',
  name: 'Back-to-back',
  blurb: 'reversed copy joined to the original',
  about: 'The sound followed by its own reverse (or the reverse first). Because the join is the same material, it flows as a palindrome.',
  params: [
    { kind: 'sel', id: 'order', label: 'Order', def: 'fwd-rev', options: [{ value: 'fwd-rev', label: 'original → reversed' }, { value: 'rev-fwd', label: 'reversed → original' }] } as SelParam,
    XFADE(10),
  ],
  summary: (v) => [str(v, 'order') === 'fwd-rev' ? 'original → reversed' : 'reversed → original'],
  process(a, v) {
    const r = reversed(a.ch);
    const pieces = str(v, 'order') === 'fwd-rev' ? [a.ch, r] : [r, a.ch];
    return { ch: joinChannels(pieces, msToSamples(num(v, 'xfade'), a.sr)), sr: a.sr };
  },
};

// ---------------------------------------------------------------- time stretch

const stretch: ModuleDef = {
  id: 'time-stretch',
  tab: 'time',
  name: 'Time stretch',
  blurb: 'duration without pitch',
  about:
    'Changes duration without changing pitch. Clean uses waveform-similarity overlap-add (WSOLA): each grain is placed where it best continues the last one. Granular skips the matching and jitters the read position, so stretched sounds turn into texture.',
  params: [
    P('factor', 'Stretch', 0.1, 16, 0.01, 2, x2),
    P('grain', 'Grain size', 20, 400, 1, 80, ms),
    { kind: 'sel', id: 'mode', label: 'Method', def: 'clean', options: [{ value: 'clean', label: 'clean (WSOLA)' }, { value: 'granular', label: 'granular (textural)' }] } as SelParam,
  ],
  summary: (v) => [`${x2(num(v, 'factor'))} longer`, `${ms(num(v, 'grain'))} grains`, str(v, 'mode')],
  process(a, v) {
    const factor = num(v, 'factor');
    const clean = str(v, 'mode') === 'clean';
    const N = Math.max(64, msToSamples(num(v, 'grain'), a.sr) & ~1);
    const Hs = N >> 1;
    const Ha = Hs / factor;
    const total = len(a.ch);
    const outLen = Math.max(1, Math.round(total * factor));
    if (outLen / a.sr > MAX_OUT_SECONDS) throw new Error('Time stretch: result would be too long');
    const tol = N >> 2;
    const rand = rng(4242);
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);

    const mono = new Float32Array(total);
    for (const d of a.ch) for (let i = 0; i < total; i++) mono[i] += d[i] / a.ch.length;
    const at = (i: number) => (i >= 0 && i < total ? mono[i] : 0);

    const out: Channels = a.ch.map(() => new Float32Array(outLen + N));
    const frames = Math.ceil(outLen / Hs) + 1;
    let prev = 0;
    const L = Hs >> 1;
    for (let m = 0; m < frames; m++) {
      const ideal = Math.round(m * Ha);
      let q = ideal;
      if (m > 0) {
        if (clean) {
          // best match for the segment that would naturally follow the previous grain
          const nat = prev + Hs;
          let best = -Infinity;
          for (let k = -tol; k <= tol; k += 2) {
            const cand = ideal + k;
            let dot = 0;
            let e = 1e-9;
            for (let i = 0; i < L; i += 4) {
              const x = at(cand + i);
              dot += x * at(nat + i);
              e += x * x;
            }
            const score = dot / Math.sqrt(e);
            if (score > best) {
              best = score;
              q = cand;
            }
          }
        } else {
          q = ideal + Math.round((rand() * 2 - 1) * tol);
        }
      }
      q = clamp(q, 0, Math.max(0, total - 1));
      const o = m * Hs;
      a.ch.forEach((d, c) => {
        const dst = out[c];
        for (let i = 0; i < N; i++) {
          const idx = q + i;
          if (idx < total) dst[o + i] += win[i] * d[idx];
        }
      });
      prev = q;
    }
    return { ch: out.map((d) => d.subarray(0, outLen)), sr: a.sr };
  },
};

// ---------------------------------------------------------------- freeze

const freeze: ModuleDef = {
  id: 'freeze',
  tab: 'time',
  name: 'Freeze',
  blurb: 'hold one moment',
  about:
    'Holds one moment of the sound indefinitely by layering overlapping grains read from around it. Spread moves each grain a little around the point, so the frozen moment shimmers instead of buzzing.',
  params: [
    P('pos', 'Position', 0, 100, 0.1, 30, pct),
    P('dur', 'Duration', 0.5, 60, 0.1, 6, sec),
    P('grain', 'Grain size', 20, 600, 1, 120, ms),
    P('spread', 'Spread', 0, 500, 1, 40, ms),
  ],
  summary: (v) => [`at ${pct(num(v, 'pos'))}`, sec(num(v, 'dur')), `spread ${ms(num(v, 'spread'))}`],
  process(a, v) {
    const total = len(a.ch);
    const N = Math.min(Math.max(64, msToSamples(num(v, 'grain'), a.sr)), total);
    const hop = Math.max(1, N >> 2);
    const outLen = Math.round(num(v, 'dur') * a.sr);
    const spread = msToSamples(num(v, 'spread'), a.sr);
    const centre = (num(v, 'pos') / 100) * total;
    const rand = rng(777);
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    const out: Channels = a.ch.map(() => new Float32Array(outLen + N));
    for (let o = 0; o < outLen; o += hop) {
      const start = clamp(Math.round(centre - N / 2 + (rand() * 2 - 1) * spread), 0, total - N);
      a.ch.forEach((d, c) => {
        for (let i = 0; i < N; i++) out[c][o + i] += 0.5 * win[i] * d[start + i];
      });
    }
    const fade = Math.min(Math.round(0.02 * a.sr), outLen >> 1);
    const ch = out.map((d) => {
      const r = d.slice(0, outLen);
      for (let i = 0; i < fade; i++) {
        const g = i / fade;
        r[i] *= g;
        r[outLen - 1 - i] *= g;
      }
      return r;
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- loop / zigzag / hover

const loopRegion: ModuleDef = {
  id: 'loop-region',
  tab: 'time',
  name: 'Loop',
  blurb: 'loop a region inside',
  about: 'Repeats a region inside the sound. When Loop is the last module in the chain it runs live: the deck loops the region endlessly, and Loop start, Loop length and Crossfade move the loop points continuously while you listen (Repeats is ignored). Anywhere else in the chain it is rendered: the region is repeated that many times and the rest of the sound carries on after it.',
  params: [P('start', 'Loop start', 0, 100, 0.1, 30, pct), P('length', 'Loop length', 10, 4000, 1, 300, ms), P('repeats', 'Repeats', 1, 200, 1, 8), XFADE(8)],
  summary: (v) => [`from ${pct(num(v, 'start'))}`, `${ms(num(v, 'length'))} × ${num(v, 'repeats')}`],
  process(a, v) {
    const total = len(a.ch);
    const s = Math.round((num(v, 'start') / 100) * total);
    const L = Math.min(msToSamples(num(v, 'length'), a.sr), total - s);
    const frag = slice(a.ch, s, s + L);
    const reps = Math.max(1, Math.round(num(v, 'repeats')));
    const pieces = [slice(a.ch, 0, s), ...Array.from({ length: reps }, () => frag), slice(a.ch, s + L, total)];
    return { ch: join(pieces, msToSamples(num(v, 'xfade'), a.sr), a.ch), sr: a.sr };
  },
};

const zigzag: ModuleDef = {
  id: 'zigzag',
  tab: 'time',
  name: 'Zigzag',
  blurb: 'read back and forth',
  about: 'Reads a region forwards, then backwards, then forwards again, like rocking a tape reel across a head.',
  params: [P('start', 'From', 0, 100, 0.1, 20, pct), P('end', 'To', 0, 100, 0.1, 50, pct), P('passes', 'Passes', 2, 64, 1, 8), XFADE(10)],
  summary: (v) => [`${pct(num(v, 'start'))} ↔ ${pct(num(v, 'end'))}`, `${num(v, 'passes')} passes`],
  process(a, v) {
    const total = len(a.ch);
    const x = (num(v, 'start') / 100) * total;
    const y = (num(v, 'end') / 100) * total;
    const region = slice(a.ch, Math.min(x, y), Math.max(x, y));
    if (len(region) < 2) throw new Error('Zigzag: the region is empty');
    const back = reversed(region);
    const n = Math.round(num(v, 'passes'));
    const pieces = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? region : back));
    return { ch: joinChannels(pieces, msToSamples(num(v, 'xfade'), a.sr)), sr: a.sr };
  },
};

const hover: ModuleDef = {
  id: 'hover',
  tab: 'time',
  name: 'Hover',
  blurb: 'rock around a point',
  about: 'The read position swings smoothly back and forth around a point, so the sound hovers there. Pitch rises and falls with the swing, as when scrubbing by hand.',
  params: [P('centre', 'Centre', 0, 100, 0.1, 40, pct), P('span', 'Span', 5, 2000, 1, 150, ms), P('rate', 'Rate', 0.05, 30, 0.05, 2, (v) => `${v.toFixed(2)} Hz`), P('dur', 'Duration', 0.5, 60, 0.1, 8, sec)],
  summary: (v) => [`at ${pct(num(v, 'centre'))}`, `±${ms(num(v, 'span'))} @ ${num(v, 'rate')} Hz`],
  process(a, v) {
    const total = len(a.ch);
    const centre = (num(v, 'centre') / 100) * total;
    const span = msToSamples(num(v, 'span'), a.sr);
    const w = (2 * Math.PI * num(v, 'rate')) / a.sr;
    const outLen = Math.round(num(v, 'dur') * a.sr);
    const ch = a.ch.map((d) => {
      const out = new Float32Array(outLen);
      for (let n = 0; n < outLen; n++) {
        const p = centre + span * Math.sin(w * n);
        const speed = Math.abs(span * w * Math.cos(w * n));
        const taps = speed > 1 ? Math.min(8, Math.ceil(speed)) : 1;
        let acc = 0;
        for (let k = 0; k < taps; k++) acc += cubic(d, p + (taps === 1 ? 0 : speed * ((k + 0.5) / taps - 0.5)));
        out[n] = acc / taps;
      }
      return out;
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- random walk and repeats

const drunk: ModuleDef = {
  id: 'drunk',
  tab: 'time',
  name: 'Drunk',
  blurb: 'random walk through the sound',
  about: 'Splices short segments read along a random walk through the source: it wanders forwards and backwards, never quite in order.',
  params: [P('seg', 'Segment', 20, 1500, 1, 180, ms), P('step', 'Step size', 0, 4, 0.05, 1.2, d2), P('dur', 'Duration', 1, 120, 0.5, 10, sec), XFADE(20), SEED],
  summary: (v) => [`${ms(num(v, 'seg'))} segments`, `step ${d2(num(v, 'step'))}`, `seed ${num(v, 'seed')}`],
  process(a, v) {
    const total = len(a.ch);
    const S = Math.min(msToSamples(num(v, 'seg'), a.sr), total);
    const want = num(v, 'dur') * a.sr;
    const xf = msToSamples(num(v, 'xfade'), a.sr);
    const rand = rng(num(v, 'seed') * 31337);
    let pos = 0;
    const pieces: Channels[] = [];
    let made = 0;
    while (made < want && pieces.length < 20000) {
      pieces.push(slice(a.ch, pos, pos + S));
      made += S - xf;
      pos = clamp(pos + (rand() * 2 - 1) * num(v, 'step') * S, 0, total - S);
    }
    return { ch: joinChannels(pieces, xf), sr: a.sr };
  },
};

const bounce: ModuleDef = {
  id: 'bounce',
  tab: 'time',
  name: 'Bounce',
  blurb: 'repeats that accelerate',
  about: 'Copies of the sound that come faster and quieter, like a ball settling on a table. Each gap is the previous one times the ratio.',
  params: [P('gap', 'First gap', 40, 3000, 1, 500, ms), P('ratio', 'Gap ratio', 0.3, 0.98, 0.01, 0.72, d2), P('count', 'Bounces', 1, 40, 1, 12), P('decay', 'Level per bounce', 0.3, 1, 0.01, 0.85, d2)],
  summary: (v) => [`${num(v, 'count')} bounces`, `gap ${ms(num(v, 'gap'))} × ${d2(num(v, 'ratio'))}`],
  process(a, v) {
    const total = len(a.ch);
    let gap = msToSamples(num(v, 'gap'), a.sr);
    const offs = [0];
    for (let i = 0; i < num(v, 'count'); i++) {
      offs.push(offs[offs.length - 1] + gap);
      gap = Math.max(1, gap * num(v, 'ratio'));
    }
    const outLen = Math.round(offs[offs.length - 1]) + total;
    const ch = a.ch.map((d) => {
      const out = new Float32Array(outLen);
      offs.forEach((o, k) => {
        const g = Math.pow(num(v, 'decay'), k);
        const start = Math.round(o);
        for (let i = 0; i < d.length; i++) out[start + i] += d[i] * g;
      });
      return out;
    });
    return { ch, sr: a.sr };
  },
};

const shrink: ModuleDef = {
  id: 'shrink',
  tab: 'time',
  name: 'Shrink',
  blurb: 'repeats that get shorter',
  about: 'The sound repeated again and again, each time cut shorter by the ratio, so it collapses toward a point.',
  params: [P('ratio', 'Length ratio', 0.4, 0.98, 0.01, 0.8, d2), P('count', 'Repeats', 2, 40, 1, 10), XFADE(5)],
  summary: (v) => [`× ${d2(num(v, 'ratio'))} each time`, `${num(v, 'count')} repeats`],
  process(a, v) {
    const total = len(a.ch);
    const pieces: Channels[] = [];
    let L = total;
    for (let i = 0; i < num(v, 'count') && L >= 64; i++) {
      pieces.push(slice(a.ch, 0, L));
      L = Math.floor(L * num(v, 'ratio'));
    }
    return { ch: join(pieces, msToSamples(num(v, 'xfade'), a.sr), a.ch), sr: a.sr };
  },
};

const stutter: ModuleDef = {
  id: 'stutter',
  tab: 'time',
  name: 'Stutter',
  blurb: 'random repeated segments',
  about: 'Walks through the sound in segments; each one may be repeated a random number of times before moving on.',
  params: [P('seg', 'Segment', 10, 1000, 1, 90, ms), P('max', 'Max repeats', 1, 16, 1, 5), P('prob', 'Probability', 0, 1, 0.01, 0.5, d2), XFADE(3), SEED],
  summary: (v) => [`${ms(num(v, 'seg'))} segments`, `up to ${num(v, 'max')}×, p ${d2(num(v, 'prob'))}`],
  process(a, v) {
    const total = len(a.ch);
    const S = msToSamples(num(v, 'seg'), a.sr);
    const rand = rng(num(v, 'seed') * 104729);
    const pieces: Channels[] = [];
    for (let p = 0; p < total; p += S) {
      const seg = slice(a.ch, p, p + S);
      const reps = rand() < num(v, 'prob') ? 1 + Math.floor(rand() * num(v, 'max')) : 1;
      for (let r = 0; r < reps; r++) pieces.push(seg);
    }
    return { ch: join(pieces, msToSamples(num(v, 'xfade'), a.sr), a.ch), sr: a.sr };
  },
};

const repeater: ModuleDef = {
  id: 'repeater',
  tab: 'time',
  name: 'Repeater',
  blurb: 'chosen elements repeat',
  about: 'Cuts the sound into equal parts and repeats every n-th one, the rest play once. Predictable, where Stutter is random.',
  params: [P('pieces', 'Parts', 2, 48, 1, 8), P('every', 'Repeat every', 1, 16, 1, 3), P('repeats', 'Repeats', 2, 16, 1, 4), XFADE(4)],
  summary: (v) => [`${num(v, 'pieces')} parts`, `every ${num(v, 'every')}th ×${num(v, 'repeats')}`],
  process(a, v) {
    const total = len(a.ch);
    const n = Math.round(num(v, 'pieces'));
    const pieces: Channels[] = [];
    for (let i = 0; i < n; i++) {
      const seg = slice(a.ch, (i * total) / n, ((i + 1) * total) / n);
      const reps = (i + 1) % Math.round(num(v, 'every')) === 0 ? Math.round(num(v, 'repeats')) : 1;
      for (let r = 0; r < reps; r++) pieces.push(seg);
    }
    return { ch: join(pieces, msToSamples(num(v, 'xfade'), a.sr), a.ch), sr: a.sr };
  },
};

const doublets: ModuleDef = {
  id: 'doublets',
  tab: 'time',
  name: 'Doublets',
  blurb: 'segments played twice',
  about: 'Splices the sound into segments of random length and plays some of them twice in a row.',
  params: [P('min', 'Shortest', 10, 1000, 1, 60, ms), P('max', 'Longest', 10, 2000, 1, 250, ms), P('prob', 'Probability', 0, 1, 0.01, 0.5, d2), XFADE(3), SEED],
  summary: (v) => [`${ms(num(v, 'min'))}–${ms(num(v, 'max'))}`, `p ${d2(num(v, 'prob'))}`],
  process(a, v) {
    const total = len(a.ch);
    const lo = msToSamples(Math.min(num(v, 'min'), num(v, 'max')), a.sr);
    const hi = msToSamples(Math.max(num(v, 'min'), num(v, 'max')), a.sr);
    const rand = rng(num(v, 'seed') * 6007);
    const pieces: Channels[] = [];
    for (let p = 0; p < total; ) {
      const L = Math.round(lo + rand() * (hi - lo));
      const seg = slice(a.ch, p, p + L);
      pieces.push(seg);
      if (rand() < num(v, 'prob')) pieces.push(seg);
      p += L;
    }
    return { ch: join(pieces, msToSamples(num(v, 'xfade'), a.sr), a.ch), sr: a.sr };
  },
};

const skip: ModuleDef = {
  id: 'fast-forward',
  tab: 'time',
  name: 'Fast-forward skip',
  blurb: 'skip portions',
  about: 'Shortens the sound by playing a little and skipping a little, like holding fast-forward on a CD player.',
  params: [P('play', 'Play', 10, 2000, 1, 120, ms), P('skip', 'Skip', 10, 8000, 1, 360, ms), XFADE(4)],
  summary: (v) => [`play ${ms(num(v, 'play'))}`, `skip ${ms(num(v, 'skip'))}`],
  process(a, v) {
    const total = len(a.ch);
    const play = msToSamples(num(v, 'play'), a.sr);
    const step = play + msToSamples(num(v, 'skip'), a.sr);
    const pieces: Channels[] = [];
    for (let p = 0; p < total; p += step) pieces.push(slice(a.ch, p, p + play));
    return { ch: join(pieces, msToSamples(num(v, 'xfade'), a.sr), a.ch), sr: a.sr };
  },
};

// ---------------------------------------------------------------- tape speed ramp

const speedRamp: ModuleDef = {
  id: 'speed-ramp',
  tab: 'tradition',
  name: 'Tape speed ramp',
  blurb: 'accelerate or slow down',
  about:
    'The tape speeds up or slows down along a curve, and pitch follows. "Across the sound" (default) goes from the start speed at the beginning to the end speed at the end of the stretch set by Ramp spans (the whole sound, or just its first few seconds; after that the end speed holds), so the ramp always completes: 1× to 0.5× makes it slow down and sag, 0.5× to 2× makes it wind up. "Over time" runs the ramp for a set number of seconds and then holds the end speed. In across mode a negative start speed plays the whole thing backwards. Do not make the two speeds cross zero in "over a set time": the tape stops, runs backwards to the start and the sound ends.',
  params: [
    P('from', 'Start speed', -4, 4, 0.01, 1, x2),
    P('to', 'End speed', -4, 4, 0.01, 0.4, x2),
    { kind: 'sel', id: 'mode', label: 'Ramp runs', def: 'across', options: [{ value: 'across', label: 'across the sound' }, { value: 'time', label: 'over a set time' }] } as SelParam,
    P('span', 'Ramp spans (across mode)', 0, 600, 0.5, 0, (v) => (v === 0 ? 'whole sound' : `first ${v} s`)),
    P('time', 'Ramp time (set time only)', 0.1, 60, 0.1, 4, sec),
    { kind: 'sel', id: 'curve', label: 'Curve', def: 'linear', options: [{ value: 'linear', label: 'linear' }, { value: 'exp', label: 'exponential' }, { value: 'ease', label: 'ease in / out' }] } as SelParam,
  ],
  summary: (v) => [`${x2(num(v, 'from'))} → ${x2(num(v, 'to'))}`, str(v, 'mode') === 'across' ? `across the sound · ${str(v, 'curve')}` : `${sec(num(v, 'time'))} · ${str(v, 'curve')}`],
  process(a, v) {
    const total = len(a.ch);
    const s0 = num(v, 'from');
    const s1 = num(v, 'to');
    const curve = str(v, 'curve');
    const shape = (t: number) => (curve === 'exp' ? t * t : curve === 'ease' ? t * t * (3 - 2 * t) : t);
    const limit = Math.min(total * 40, MAX_OUT_SECONDS * a.sr);
    const MIN = 0.02; // never stall completely
    const last = total - 1;

    // walk the read position once, shared by all channels
    const positions: number[] = [];
    const speeds: number[] = [];

    if (str(v, 'mode') === 'across') {
      const dir = s0 < 0 || (s0 === 0 && s1 < 0) ? -1 : 1;
      const m0 = Math.abs(s0);
      const m1 = Math.abs(s1);
      const spanSamples = num(v, 'span') > 0 ? Math.min(last, num(v, 'span') * a.sr) : last;
      let p = dir > 0 ? 0 : last;
      for (let n = 0; n < limit; n++) {
        const frac = clamp((dir > 0 ? p : last - p) / spanSamples, 0, 1);
        const s = Math.max(MIN, m0 + (m1 - m0) * shape(frac));
        positions.push(p);
        speeds.push(s);
        p += dir * s;
        if (p < 0 || p > last) break;
      }
    } else {
      const T = Math.max(1, num(v, 'time') * a.sr);
      let p = s0 >= 0 || (s0 === 0 && s1 >= 0) ? 0 : last;
      for (let n = 0; n < limit; n++) {
        const s = s0 + (s1 - s0) * shape(Math.min(1, n / T));
        positions.push(p);
        speeds.push(Math.abs(s));
        p += s;
        if (p < 0 || p > last) break;
      }
    }

    const outLen = positions.length;
    if (outLen < 2) throw new Error('Tape speed ramp: the result is empty, check the speeds');
    const ch = a.ch.map((d) => {
      const out = new Float32Array(outLen);
      for (let n = 0; n < outLen; n++) {
        const sp = speeds[n];
        const taps = sp > 1 ? Math.min(8, Math.ceil(sp)) : 1;
        let acc = 0;
        for (let k = 0; k < taps; k++) acc += cubic(d, positions[n] + (taps === 1 ? 0 : sp * ((k + 0.5) / taps - 0.5)));
        out[n] = acc / taps;
      }
      return out;
    });
    return { ch, sr: a.sr };
  },
};

/** For the parameter panel: the speed curve of a ramp and how long its result will be. */
export function rampPreview(
  v: Values,
  durSec: number,
): { points: [number, number][]; outSeconds: number; mode: string; warning?: string } {
  const s0 = num(v, 'from');
  const s1 = num(v, 'to');
  const curve = str(v, 'curve');
  const mode = str(v, 'mode') === 'time' ? 'time' : 'across';
  const shape = (t: number) => (curve === 'exp' ? t * t : curve === 'ease' ? t * t * (3 - 2 * t) : t);
  const points: [number, number][] = [];
  let out = 0;
  let warning: string | undefined;
  if (mode === 'across') {
    const dir = s0 < 0 ? -1 : 1;
    const m0 = Math.abs(s0);
    const m1 = Math.abs(s1);
    const span = num(v, 'span') > 0 ? Math.min(durSec, num(v, 'span')) : durSec;
    const N = 400;
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      const sp = Math.max(0.02, m0 + (m1 - m0) * shape(Math.min(1, (f * durSec) / span)));
      points.push([f, dir * sp]);
      if (i < N) out += durSec / N / sp;
    }
    if (s0 * s1 < 0) warning = 'in "across" mode the sign of End speed is ignored: the direction follows Start speed';
  } else {
    const T = Math.max(0.01, num(v, 'time'));
    const dt = 0.002;
    let p = s0 >= 0 ? 0 : durSec;
    let t = 0;
    while (t < 600 && p >= 0 && p <= durSec) {
      const sp = s0 + (s1 - s0) * shape(Math.min(1, t / T));
      p += sp * dt;
      t += dt;
    }
    out = t;
    const shown = Math.max(out, T);
    for (let i = 0; i <= 100; i++) {
      const tt = (i / 100) * shown;
      points.push([i / 100, s0 + (s1 - s0) * shape(Math.min(1, tt / T))]);
    }
    if (s0 * s1 < 0) {
      warning = 'the speeds cross 0×: the tape stops, runs backwards to the start of the sound, and the sound ends early. Keep both speeds the same sign.';
    } else if (out < 0.2 * durSec) {
      warning = 'the result is much shorter than the sound: the speeds are high, so the tape runs out quickly';
    }
  }
  return { points, outSeconds: out, mode, warning };
}

export const TIME_MODULES: ModuleDef[] = [
  backToBack,
  stretch,
  freeze,
  loopRegion,
  zigzag,
  hover,
  drunk,
  bounce,
  shrink,
  stutter,
  repeater,
  doublets,
  skip,
  speedRamp,
];
