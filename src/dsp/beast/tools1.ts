/**
 * BEAST tools, batch 1 (stereo ports of BEASTtools v1.0): GateDuck, EnvFol, Leveler, DNoiz, Decorrel8, MultiDelay,
 * MultiEQ, Filtr8, Convo, Rot8, MixPan, Circul8. See common.ts and NOTICE.md for the licence and the modification notice.
 */
import { rmsOf } from '../spectral';
import { analysePV, synthPV } from '../stft';
import type { ModuleDef } from '../types';
import { clamp, rng } from '../util';
import { BEAST_TAG, P, SEL, biquad, db, fetchSecond, filterTV, hz, monoOf, ms, num, panGains, pct, peak, randomCurve, seedP, sound, str, stereo } from './common';
import type { FilterKind } from './common';

const tag = (name: string, _from: string) => `${BEAST_TAG}${name}`;

// ---------------------------------------------------------------- GateDuck

const gateDuck: ModuleDef = {
  id: 'beast-gateduck',
  tab: 'beast',
  name: tag('GateDuck', ''),
  blurb: 'stereo gate or duck with a side-chain',
  about: 'BEASTtools GateDuck. A side-chain signal (a second sound, or the sound itself) is watched, and every time it rises above the threshold a gate opens for a set time with its own attack and release. In Gate mode the sound is only let through while the gate is open; in Duck mode it is turned down to the "duck to" level while the gate is open and comes back to "release to" afterwards. With no second sound the sound self-ducks, which removes or reduces its own peaks. "Triggers" chooses whether left and right drive their own channel (stereo), both channels follow left, right or the mix. Original source and side-chain can be added back, with delay compensation.',
  params: [
    SEL('mode', 'Mode', 'duck', [['gate', 'gate (open only on a trigger)'], ['duck', 'duck (turn down on a trigger)']]),
    sound('side', 'Side-chain sound (none = this sound)'),
    SEL('link', 'Triggers', 'stereo', [['stereo', 'stereo (L→L, R→R)'], ['L', 'left drives both'], ['R', 'right drives both'], ['mix', 'mono mix drives both']]),
    SEL('flip', 'Flip the side-chain left/right', 'no', [['no', 'no'], ['yes', 'yes']]),
    P('thresh', 'Side-chain threshold', -80, 0, 1, -30, db),
    P('length', 'Gate length (open)', 1, 2000, 1, 100, ms),
    P('attack', 'Attack', 1, 500, 1, 25, ms),
    P('release', 'Release', 1, 2000, 1, 50, ms),
    P('closed', 'Gate: closed level', 0, 100, 1, 0, pct),
    P('duckTo', 'Duck to (level)', 0, 100, 1, 15, pct),
    P('releaseTo', 'Release to (level)', 0, 100, 1, 100, pct),
    P('addMain', 'Add back original sound', 0, 100, 1, 0, pct),
    P('addSide', 'Add back side-chain', 0, 100, 1, 0, pct),
    P('delay', 'Delay to match', 0, 200, 0.5, 0, ms),
  ],
  summary: (v) => [str(v, 'mode'), `${str(v, 'link')} · ${db(num(v, 'thresh'))}`],
  async process(a, v, env) {
    const sr = a.sr;
    const [L, R] = stereo(a.ch);
    const n = L.length;
    let side: Float32Array[];
    if (str(v, 'side')) { const s = await fetchSecond(a, v, env.getAudio, 'side', 'GateDuck'); side = [...stereo(s)]; } else side = [L, R];
    if (str(v, 'flip') === 'yes') side = [side[1], side[0]];
    const at = (d: Float32Array, i: number) => (i < d.length ? d[i] : 0);
    const link = str(v, 'link');
    const drive = (c: number): ((i: number) => number) =>
      link === 'stereo' ? (i) => at(side[c], i) : link === 'L' ? (i) => at(side[0], i) : link === 'R' ? (i) => at(side[1], i) : (i) => (at(side[0], i) + at(side[1], i)) / 2;
    const thr = Math.pow(10, num(v, 'thresh') / 20);
    const aA = Math.max(1, (num(v, 'attack') / 1000) * sr);
    const aR = Math.max(1, (num(v, 'release') / 1000) * sr);
    const hold = Math.max(1, (num(v, 'length') / 1000) * sr);
    const duck = str(v, 'mode') === 'duck';
    const lo = duck ? num(v, 'releaseTo') / 100 : num(v, 'closed') / 100;
    const hi = duck ? num(v, 'duckTo') / 100 : 1;
    const dly = Math.round((num(v, 'delay') / 1000) * sr);
    const out = [0, 1].map((c) => {
      const src = c === 0 ? L : R;
      const f = drive(c);
      const o = new Float32Array(n);
      let amp = 0; let phase = 0; let cv = 0; let held = 0; let was = false;
      const ar = 1 - Math.exp(-1 / (0.001 * sr));
      const rr = 1 - Math.exp(-1 / (0.02 * sr));
      for (let i = 0; i < n; i++) {
        const x = Math.abs(f(i));
        amp += (x > amp ? ar : rr) * (x - amp);
        const on = amp >= thr;
        if (on && !was) { phase = 1; held = 0; }
        was = on;
        if (phase === 1) { cv += 1 / aA; if (cv >= 1) { cv = 1; phase = 2; } }
        else if (phase === 2) { if (++held >= hold) phase = 3; }
        else if (phase === 3) { cv -= 1 / aR; if (cv <= 0) { cv = 0; phase = 0; } }
        const g = lo + (hi - lo) * cv;
        const s = i - dly >= 0 ? src[i - dly] : 0;
        o[i] = s * g + src[i] * (num(v, 'addMain') / 100) * (dly ? 0 : 1) + (at(side[c], i) * num(v, 'addSide')) / 100;
      }
      return o;
    });
    return { ch: a.ch.length === 1 && out[0] === out[1] ? [out[0]] : out, sr };
  },
};

// ---------------------------------------------------------------- EnvFol

const envFol: ModuleDef = {
  id: 'beast-envfol',
  tab: 'beast',
  name: tag('EnvFol', ''),
  blurb: 'shape this sound with another sound\'s loudness',
  about: 'BEASTtools EnvFol (envelope follower). The loudness of a second sound is measured and used to scale the level of this one, channel by channel (left follows left, right follows right). Attack and decay set how the measured loudness rises and falls; Responsiveness is a low-pass on the control signal; the control is sampled every "sample interval" and joined linearly or exponentially. Rescale maps the measured range onto 0 to a maximum, so a quiet envelope can still fully open (or over-drive) the sound.',
  params: [
    sound('env', 'Envelope sound'),
    P('attack', 'Attack', 0, 500, 1, 5, ms),
    P('decay', 'Decay', 0, 3000, 1, 80, ms),
    P('resp', 'Responsiveness (low-pass cutoff)', 1, 400, 1, 60, hz),
    P('interval', 'Sample interval', 1, 100, 1, 10, ms),
    SEL('curve', 'Between samples', 'linear', [['linear', 'linear'], ['exponential', 'exponential']]),
    P('from', 'Rescale from (measured level)', 0, 95, 1, 0, pct),
    P('to', 'Rescale to (maximum gain)', 1, 200, 1, 1, (x) => `×${x}`),
  ],
  summary: (v) => [`A ${ms(num(v, 'attack'))} D ${ms(num(v, 'decay'))}`, `×${num(v, 'to')}`],
  async process(a, v, env) {
    const sr = a.sr;
    const e = await fetchSecond(a, v, env.getAudio, 'env', 'EnvFol');
    const src = stereo(a.ch);
    const ev = stereo(e);
    const n = src[0].length;
    const aA = 1 - Math.exp(-1 / Math.max(1, (num(v, 'attack') / 1000) * sr));
    const aD = 1 - Math.exp(-1 / Math.max(1, (num(v, 'decay') / 1000) * sr));
    const step = Math.max(1, Math.round((num(v, 'interval') / 1000) * sr));
    const lp = 1 - Math.exp((-2 * Math.PI * num(v, 'resp')) / sr);
    const from = num(v, 'from') / 100;
    const to = num(v, 'to');
    const exp = str(v, 'curve') === 'exponential';
    const out = [0, 1].map((c) => {
      const d = ev[c];
      const x = src[c];
      // measure
      let y = 0;
      const samples: number[] = [];
      for (let i = 0; i < n; i += step) {
        let m = 0;
        for (let j = i; j < Math.min(n, i + step); j++) {
          const ab = Math.abs(d[j] ?? 0);
          y += (ab > y ? aA : aD) * (ab - y);
          m = y;
        }
        samples.push(clamp((m - from) / Math.max(1e-6, 1 - from), 0, 1) * to);
      }
      // join the measurements and smooth
      const o = new Float32Array(n);
      let s = 0;
      for (let i = 0; i < n; i++) {
        const p = i / step;
        const k = Math.floor(p);
        const f = p - k;
        const A = samples[k] ?? 0;
        const B = samples[k + 1] ?? A;
        const target = exp ? Math.pow(Math.max(1e-4, A), 1 - f) * Math.pow(Math.max(1e-4, B), f) : A + (B - A) * f;
        s += lp * (target - s);
        o[i] = x[i] * s;
      }
      return o;
    });
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- Leveler

const leveler: ModuleDef = {
  id: 'beast-leveler',
  tab: 'beast',
  name: tag('Leveler', ''),
  blurb: 'balance the loudness of left and right',
  about: 'BEASTtools Leveler. Measures each channel\'s level continuously (RMS, or the absolute maximum) over a window of samples and corrects it: first manual balancing faders, then an optional normalise that scales each channel to a set amplitude, then automatic balancing that evens out the perceived level between left and right. It keeps adjusting as the sound gets louder or quieter; it does not normalise over the whole file. Useful after a spatial tool such as Decorrel8 to even out channels.',
  params: [
    SEL('measure', 'Measure', 'rms', [['rms', 'RMS'], ['peak', 'absolute maximum']]),
    P('window', 'Average over (samples)', 64, 96000, 64, 4096, (x) => `${x}`),
    P('faderL', 'Fader left', -24, 24, 0.5, 0, db),
    P('faderR', 'Fader right', -24, 24, 0.5, 0, db),
    SEL('balance', 'Automatic balance', 'on', [['on', 'on: match left and right'], ['off', 'off']]),
    SEL('norm', 'Normalise to amplitude', 'off', [['off', 'bypassed'], ['on', 'on']]),
    P('amp', 'Amplitude', -80, 0, 1, -12, db),
  ],
  summary: (v) => [str(v, 'measure'), `balance ${str(v, 'balance')}`],
  process(a, v) {
    const sr = a.sr;
    const x = stereo(a.ch);
    const n = x[0].length;
    const w = Math.max(16, num(v, 'window'));
    const k = 1 / w;
    const lev = [0, 1].map((c) => {
      const o = new Float32Array(n);
      let m = 1e-6;
      for (let i = 0; i < n; i++) {
        const s = x[c][i];
        if (str(v, 'measure') === 'rms') m += k * (s * s - m);
        else { const ab = Math.abs(s); m = ab > m ? ab : m + k * (ab - m); }
        o[i] = str(v, 'measure') === 'rms' ? Math.sqrt(Math.max(m, 1e-12)) : m;
      }
      return o;
    });
    const target = Math.pow(10, num(v, 'amp') / 20);
    const slew = 1 - Math.exp(-1 / (0.02 * sr));
    const out = [0, 1].map((c) => {
      const o = new Float32Array(n);
      const fader = Math.pow(10, num(v, c === 0 ? 'faderL' : 'faderR') / 20);
      let g = 1;
      for (let i = 0; i < n; i++) {
        const mine = lev[c][i] * fader;
        let want = fader;
        if (str(v, 'balance') === 'on') {
          const other = lev[1 - c][i] * Math.pow(10, num(v, c === 0 ? 'faderR' : 'faderL') / 20);
          const ref = (mine + other) / 2;
          want *= clamp(ref / Math.max(1e-6, mine), 0.25, 4);
        }
        if (str(v, 'norm') === 'on') want *= clamp(target / Math.max(1e-6, mine * (want / fader)), 0, 16);
        g += slew * (want - g);
        o[i] = x[c][i] * g;
      }
      return o;
    });
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- DNoiz

const dnoiz: ModuleDef = {
  id: 'beast-dnoiz',
  tab: 'beast',
  name: tag('DNoiz', ''),
  blurb: 'spectral noise reduction with two thresholds',
  about: 'BEASTtools DNoiz. A frequency-by-frequency noise gate. Any part of the spectrum above the upper threshold is passed unchanged; any part below the lower threshold is removed completely; between the two the suppression is interpolated, increasing as the level falls. Thresholds are measured in dB below the loudest part of the sound. Smoothing evens the changes over time to reduce "watery" artefacts; Gain makes up the level lost; and some of the original (phase-matched, so it does not comb) can be mixed back in.',
  params: [
    P('low', 'Lower threshold (below peak)', -90, -10, 1, -60, db),
    P('high', 'Upper threshold (below peak)', -80, 0, 1, -38, db),
    P('smooth', 'Smoothing (frames)', 0, 20, 1, 3),
    P('gain', 'Gain', 0, 24, 0.5, 0, db),
    P('mix', 'Original mixed back', 0, 100, 1, 0, pct),
    SEL('size', 'Window', '2048', [['1024', '1024'], ['2048', '2048'], ['4096', '4096']]),
  ],
  summary: (v) => [`${num(v, 'low')} → ${num(v, 'high')} dB`, `smooth ${num(v, 'smooth')}`],
  process(a, v) {
    const N = Number(str(v, 'size'));
    const lo = Math.min(num(v, 'low'), num(v, 'high') - 1);
    const hi = Math.max(num(v, 'high'), lo + 1);
    const gn = Math.pow(10, num(v, 'gain') / 20);
    const mixb = num(v, 'mix') / 100;
    const sm = num(v, 'smooth');
    const ch = a.ch.map((d) => {
      const pv = analysePV(d, a.sr, N);
      let pk = 1e-9;
      for (const m of pv.mag) for (let k = 0; k < m.length; k++) pk = Math.max(pk, m[k]);
      const K = pv.mag[0].length;
      const g = Array.from({ length: pv.mag.length }, () => new Float32Array(K));
      for (let t = 0; t < pv.mag.length; t++) for (let k = 0; k < K; k++) {
        const L = 20 * Math.log10(Math.max(1e-9, pv.mag[t][k] / pk));
        g[t][k] = L >= hi ? 1 : L <= lo ? 0 : (L - lo) / (hi - lo);
      }
      if (sm > 0) {
        const kk = 1 / (1 + sm);
        for (let k = 0; k < K; k++) { let y = g[0][k]; for (let t = 0; t < g.length; t++) { y += kk * (g[t][k] - y); g[t][k] = y; } }
      }
      const mag = pv.mag.map((m, t) => m.map((x, k) => x * g[t][k]));
      const y = synthPV({ ...pv, mag }, pv.len);
      const o = new Float32Array(d.length);
      for (let i = 0; i < d.length; i++) o[i] = (y[i] ?? 0) * gn + d[i] * mixb;
      return o;
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- Decorrel8

const decorrel: ModuleDef = {
  id: 'beast-decorrel',
  tab: 'beast',
  name: tag('Decorrel8', ''),
  blurb: 'decorrelate left and right with random phase',
  about: 'BEASTtools Decorrel8, in stereo. The phase of every frequency bin of the incoming signal is offset by a different random amount for each output channel, so the two outputs have the same spectrum and loudness but are no longer the same waveform: the sound widens and detaches from the speakers. The decorrelation coefficient is 0 for none and 1 for maximum; each output can be fed from the left, the right or the mono mix. "Seed" is the NEW NOISE WINDOW button: a new set of random offsets.',
  params: [
    SEL('srcL', 'Left output takes', 'L', [['L', 'left'], ['R', 'right'], ['mix', 'mix']]),
    SEL('srcR', 'Right output takes', 'R', [['L', 'left'], ['R', 'right'], ['mix', 'mix']]),
    P('coefL', 'Decorrelation, left output', 0, 100, 1, 60, pct),
    P('coefR', 'Decorrelation, right output', 0, 100, 1, 100, pct),
    SEL('size', 'Window', '2048', [['1024', '1024'], ['2048', '2048'], ['4096', '4096']]),
    P('seed', 'New noise window (seed)', 1, 999, 1, 7),
  ],
  summary: (v) => [`L ${pct(num(v, 'coefL'))}`, `R ${pct(num(v, 'coefR'))}`],
  process(a, v) {
    const N = Number(str(v, 'size'));
    const [L, R] = stereo(a.ch);
    const pick = (s: string) => (s === 'L' ? L : s === 'R' ? R : monoOf([L, R]));
    const out = [0, 1].map((c) => {
      const d = pick(str(v, c === 0 ? 'srcL' : 'srcR'));
      const coef = num(v, c === 0 ? 'coefL' : 'coefR') / 100;
      const pv = analysePV(d, a.sr, N);
      const rand = rng(num(v, 'seed') * 131 + c * 977);
      const ph0 = Float32Array.from(pv.ph0, (p) => p + (rand() * 2 - 1) * Math.PI * coef);
      const y = synthPV({ ...pv, ph0 }, pv.len);
      return y.length === d.length ? y : Float32Array.from(d, (_, i) => y[i] ?? 0);
    });
    return { ch: out, sr: a.sr };
  },
};

// ---------------------------------------------------------------- MultiDelay

const multiDelay: ModuleDef = {
  id: 'beast-multidelay',
  tab: 'beast',
  name: tag('MultiDelay', ''),
  blurb: 'a stereo sound spread over several changing delays',
  about: 'BEASTtools MultiDelay. The sound is sent through up to eight delay lines, each with its own delay time, and the lines are spread across the stereo field. Delay times can be spaced evenly across a range or generated at random inside it, and either fixed or regenerated every set time; every change is cross-faded so there are no clicks (the original used the "Bennie" algorithm by Ben Thigpen; this version cross-fades two read points). Feedback can be set overall. With the range under about 100 ms, the delays turn into comb filtering.',
  params: [
    P('voices', 'Delay lines', 1, 8, 1, 4),
    SEL('how', 'Delay times', 'random', [['random', 'random between the limits'], ['even', 'evenly spaced between the limits']]),
    P('low', 'Between … (ms)', 1, 2000, 1, 40, ms),
    P('high', 'and … (ms)', 1, 3000, 1, 600, ms),
    P('every', 'Generate new values every (0 = never)', 0, 20000, 50, 3000, ms),
    P('window', 'Cross-fade when changing', 5, 500, 1, 60, ms),
    P('fb', 'Feedback', 0, 95, 1, 30, pct),
    P('spread', 'Stereo spread', 0, 100, 1, 100, pct),
    P('mix', 'Mix', 0, 100, 1, 60, pct),
    P('tail', 'Tail', 0, 20, 0.5, 4, (x) => `${x} s`),
    P('seed', 'Seed', 1, 999, 1, 7),
  ],
  summary: (v) => [`${num(v, 'voices')} lines`, `${num(v, 'low')}–${num(v, 'high')} ms`],
  process(a, v) {
    const sr = a.sr;
    const x = stereo(a.ch);
    const n = x[0].length;
    const total = n + Math.round(num(v, 'tail') * sr);
    const V = num(v, 'voices');
    const lo = Math.min(num(v, 'low'), num(v, 'high'));
    const hi = Math.max(num(v, 'low'), num(v, 'high'));
    const rand = rng(num(v, 'seed') * 53);
    const every = num(v, 'every') > 0 ? Math.round((num(v, 'every') / 1000) * sr) : total + 1;
    const epochs = Math.ceil(total / every) + 1;
    const times: number[][] = Array.from({ length: epochs }, () => Array.from({ length: V }, (_, i) => ((str(v, 'how') === 'even' ? lo + ((hi - lo) * (i + 0.5)) / V : lo + rand() * (hi - lo)) / 1000) * sr));
    const W = Math.max(8, Math.round((num(v, 'window') / 1000) * sr));
    const fb = num(v, 'fb') / 100;
    const size = Math.ceil((hi / 1000) * sr) + 8;
    const mix = num(v, 'mix') / 100;
    const spread = num(v, 'spread') / 100;
    const outL = new Float32Array(total);
    const outR = new Float32Array(total);
    for (let vi = 0; vi < V; vi++) {
      const src = x[vi % 2];
      const buf = new Float32Array(size);
      let w = 0;
      const pan = V === 1 ? 0 : (vi / (V - 1)) * 2 - 1;
      const [gl, gr] = panGains(pan * spread);
      for (let i = 0; i < total; i++) {
        const e = Math.floor(i / every);
        const into = i - e * every;
        const cur = times[e][vi];
        let D = cur;
        let y: number;
        const rd = (d: number) => {
          const p = (((w - d) % size) + size) % size;
          const i0 = Math.floor(p);
          const f = p - i0;
          return buf[i0 % size] * (1 - f) + buf[(i0 + 1) % size] * f;
        };
        if (e > 0 && into < W) {
          const f = into / W;
          y = rd(times[e - 1][vi]) * (1 - f) + rd(cur) * f;
        } else { D = cur; y = rd(D); }
        buf[w] = (i < n ? src[i] : 0) + fb * y;
        const s = y * mix / Math.sqrt(Math.max(1, V / 2));
        outL[i] += s * gl;
        outR[i] += s * gr;
        w = (w + 1) % size;
      }
    }
    for (let i = 0; i < n; i++) { outL[i] += x[0][i] * (1 - mix); outR[i] += x[1][i] * (1 - mix); }
    return { ch: [outL, outR], sr };
  },
};

// ---------------------------------------------------------------- MultiEQ

const EQ_DEF = [[120, 3, 1], [400, -3, 1.2], [1200, 4, 1.4], [3200, -4, 1.4], [7000, 3, 1.2], [12000, 2, 1]];
const multiEq: ModuleDef = {
  id: 'beast-multieq',
  tab: 'beast',
  name: tag('MultiEQ', ''),
  blurb: 'a parametric EQ whose bands wander differently per channel',
  about: 'BEASTtools MultiEQ. Up to six parametric bands, set by frequency, gain and Q. "Amp mod" modulates the gain of every band by up to ±20 dB × amount around the gain you set (with amount 0.25, a +4 dB band moves between +9 and −1 dB), choosing new values every "metro" time and gliding between them over the ramp time, independently for left and right. This is the spatial massaging of the EQ that the original does across eight channels.',
  params: [
    P('bands', 'Number of bands', 1, 6, 1, 3),
    ...EQ_DEF.flatMap((d, i) => [P(`f${i}`, `Band ${i + 1} frequency`, 30, 16000, 1, d[0], hz), P(`g${i}`, `Band ${i + 1} gain`, -24, 24, 0.5, d[1], db), P(`q${i}`, `Band ${i + 1} Q`, 0.3, 10, 0.1, d[2])]),
    P('mod', 'Amp mod amount', 0, 100, 1, 0, pct),
    P('metro', 'Amp mod: new values every', 50, 10000, 10, 1500, ms),
    P('ramp', 'Amp mod: ramp time', 10, 10000, 10, 800, ms),
    P('seed', 'Seed', 1, 999, 1, 7),
  ],
  summary: (v) => [`${num(v, 'bands')} bands`, `mod ${pct(num(v, 'mod'))}`],
  process(a, v) {
    const sr = a.sr;
    const x = stereo(a.ch);
    const n = x[0].length;
    const B = num(v, 'bands');
    const amt = (num(v, 'mod') / 100) * 20;
    const out = [0, 1].map((c) => {
      let y = x[c];
      for (let b = 0; b < B; b++) {
        const g0 = num(v, `g${b}`);
        const curve = amt > 0 ? randomCurve(n, sr, num(v, 'metro'), num(v, 'ramp'), -amt, amt, num(v, 'seed') * 17 + c * 131 + b * 7) : null;
        y = filterTV(y, (i) => biquad('peak', num(v, `f${b}`), num(v, `q${b}`), sr, g0 + (curve ? curve[Math.min(n - 1, i)] : 0)));
      }
      return y;
    });
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- Filtr8

const KINDS: [string, string][] = [['bp', 'band-pass'], ['lp', 'low-pass'], ['hp', 'high-pass'], ['br', 'band-reject'], ['mixed', 'a mix of all four']];
const filtr8: ModuleDef = {
  id: 'beast-filtr',
  tab: 'beast',
  name: tag('Filtr8', ''),
  blurb: 'spread a sound over several filters',
  about: 'BEASTtools Filtr8. Distributes the sound over up to eight filters, each at its own frequency and Q, spread across the stereo field from frontmost (centre) to rearmost (wide). Each filter can be low-pass, high-pass, band-pass or band-reject. RANDOMISER moves every frequency and Q to new random values (within set ranges) at a chosen speed, smoothed. WIGGLY varies the output level of each filter randomly (range, speed and smoothing) to enhance the spatial effect.',
  params: [
    P('voices', 'Filters', 1, 8, 1, 4),
    SEL('kind', 'Filter type', 'bp', KINDS),
    P('fLow', 'Lowest frequency', 40, 8000, 1, 250, hz),
    P('fHigh', 'Highest frequency', 200, 16000, 1, 5000, hz),
    P('qLow', 'Q (lowest filter)', 0.5, 30, 0.1, 4),
    P('qHigh', 'Q (highest filter)', 0.5, 30, 0.1, 4),
    SEL('rand', 'Randomiser', 'off', [['off', 'off'], ['on', 'on']]),
    P('rEvery', 'Randomiser: every', 50, 10000, 10, 1200, ms),
    P('rSmooth', 'Randomiser: smooth', 0, 5000, 10, 400, ms),
    P('rFreq', 'Randomiser: frequency range (octaves)', 0, 4, 0.1, 1.5),
    P('rQ', 'Randomiser: Q range', 0, 20, 0.1, 3),
    P('wRange', 'Wiggly: level range', 0, 24, 0.5, 0, db),
    P('wEvery', 'Wiggly: every', 50, 10000, 10, 700, ms),
    P('wSmooth', 'Wiggly: smooth', 0, 5000, 10, 300, ms),
    P('spread', 'Stereo spread', 0, 100, 1, 100, pct),
    seedP,
  ],
  summary: (v) => [`${num(v, 'voices')} × ${str(v, 'kind')}`, `${hz(num(v, 'fLow'))}–${hz(num(v, 'fHigh'))}`],
  process(a, v) {
    const sr = a.sr;
    const x = stereo(a.ch);
    const n = x[0].length;
    const V = num(v, 'voices');
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    const kinds: FilterKind[] = ['bp', 'lp', 'hp', 'br'];
    for (let vi = 0; vi < V; vi++) {
      const u = V === 1 ? 0.5 : vi / (V - 1);
      const f0 = Math.exp(Math.log(num(v, 'fLow')) + (Math.log(Math.max(num(v, 'fHigh'), num(v, 'fLow') * 1.01)) - Math.log(num(v, 'fLow'))) * u);
      const q0 = num(v, 'qLow') + (num(v, 'qHigh') - num(v, 'qLow')) * u;
      const kind = str(v, 'kind') === 'mixed' ? kinds[vi % 4] : (str(v, 'kind') as FilterKind);
      const on = str(v, 'rand') === 'on';
      const fo = on ? randomCurve(n, sr, num(v, 'rEvery'), num(v, 'rSmooth'), -num(v, 'rFreq'), num(v, 'rFreq'), num(v, 'seed') * 31 + vi * 5) : null;
      const qo = on ? randomCurve(n, sr, num(v, 'rEvery'), num(v, 'rSmooth'), -num(v, 'rQ'), num(v, 'rQ'), num(v, 'seed') * 37 + vi * 11) : null;
      const wg = num(v, 'wRange') > 0 ? randomCurve(n, sr, num(v, 'wEvery'), num(v, 'wSmooth'), -num(v, 'wRange'), 0, num(v, 'seed') * 41 + vi * 13) : null;
      const y = filterTV(x[vi % 2], (i) => biquad(kind, f0 * Math.pow(2, fo ? fo[Math.min(n - 1, i)] : 0), Math.max(0.5, q0 + (qo ? qo[Math.min(n - 1, i)] : 0)), sr));
      const pan = V === 1 ? 0 : (u * 2 - 1) * (num(v, 'spread') / 100);
      const [gl, gr] = panGains(pan);
      const norm = (kind === 'bp' ? 1.6 : 1) / Math.sqrt(Math.max(1, V / 2));
      for (let i = 0; i < n; i++) {
        const g = wg ? Math.pow(10, wg[i] / 20) : 1;
        outL[i] += y[i] * gl * g * norm;
        outR[i] += y[i] * gr * g * norm;
      }
    }
    return { ch: [outL, outR], sr };
  },
};

// ---------------------------------------------------------------- Convo

const convo: ModuleDef = {
  id: 'beast-convo',
  tab: 'beast',
  name: tag('Convo', ''),
  blurb: 'stereo cross-filtering of two sounds',
  about: 'BEASTtools Convo. Two sounds are multiplied together in the frequency domain, so each filters the other: only frequencies that both sounds have survive, and each takes on the other\'s resonances. "Input balance" shifts the weight between the two (0 is mostly this sound, 1 mostly the second). "Output" lets you hear sound 1, sound 2 or the cross-filtered result to compare. Done per channel, left with left and right with right (a mono sound is used on both sides).',
  params: [
    sound('other', 'Second sound'),
    P('balance', 'Input balance', 0, 100, 1, 50, pct),
    SEL('out', 'Output', 'conv', [['conv', 'cross-filtered (convolution)'], ['one', 'sound 1 only'], ['two', 'sound 2 only']]),
    SEL('size', 'Window', '4096', [['2048', '2048'], ['4096', '4096'], ['8192', '8192']]),
  ],
  summary: (v) => [`balance ${pct(num(v, 'balance'))}`, str(v, 'out')],
  async process(a, v, env) {
    const B = await fetchSecond(a, v, env.getAudio, 'other', 'Convo');
    const N = Number(str(v, 'size'));
    const b = num(v, 'balance') / 100;
    if (str(v, 'out') === 'one') return { ch: a.ch, sr: a.sr };
    if (str(v, 'out') === 'two') return { ch: stereo(B).map((d) => d), sr: a.sr };
    const A = stereo(a.ch);
    const S = stereo(B);
    const ch = [0, 1].map((c) => {
      const pa = analysePV(A[c], a.sr, N);
      const pb = analysePV(S[c], a.sr, N);
      const T = Math.min(pa.mag.length, pb.mag.length);
      const mag = pa.mag.slice(0, T).map((m, t) => m.map((x, k) => Math.pow(Math.max(x, 1e-9), 1 - b) * Math.pow(Math.max(pb.mag[t][k], 1e-9), b)));
      const fr = b < 0.5 ? pa.fr.slice(0, T) : pb.fr.slice(0, T);
      const len = Math.min(pa.len, pb.len);
      const y = synthPV({ ...pa, mag, fr, len }, len);
      const r = rmsOf(y);
      const g = r > 1e-9 ? (rmsOf(A[c].subarray(0, len)) * (1 - b) + rmsOf(S[c].subarray(0, len)) * b) / r : 1;
      return y.map((s) => s * g);
    });
    return { ch, sr: a.sr };
  },
};

// ---------------------------------------------------------------- Rot8

const rot8: ModuleDef = {
  id: 'beast-rot8',
  tab: 'beast',
  name: tag('Rot8', ''),
  blurb: 'rotate the sound around the listener',
  about: 'BEASTtools Rot8, in stereo. Each incoming channel (left, right) travels round a circle at its own speed (positive is clockwise, negative anticlockwise, in turns per second), with optional random variation of the speed and bleed into the neighbouring position. Round the back of the circle the sound is quieter and darker. "Amplitude to movement" ties the rotation speed to the loudness of the sound itself: clockwise, anticlockwise, or bi-directional (louder spins one way, quieter the other), with range (turns), the rate the amplitude is measured and a slew to smooth it.',
  params: [
    P('speedL', 'Speed, left channel', -4, 4, 0.01, 0.2, (x) => `${x.toFixed(2)} turns/s`),
    P('speedR', 'Speed, right channel', -4, 4, 0.01, -0.2, (x) => `${x.toFixed(2)} turns/s`),
    P('vary', 'Random speed variation', 0, 100, 1, 0, pct),
    P('every', 'New random values every', 100, 10000, 50, 2000, ms),
    P('bleed', 'Bleed (spread into neighbours)', 0, 100, 1, 20, pct),
    SEL('amp', 'Amplitude to movement', 'off', [['off', 'off'], ['cw', 'clockwise'], ['ccw', 'anticlockwise'], ['bi', 'bi-directional']]),
    P('range', 'Range (turns per second at full level)', 0, 8, 0.05, 2),
    P('rate', 'Amplitude measured every', 5, 500, 1, 50, ms),
    P('slew', 'Slew (smoothing)', 0, 2000, 10, 300, ms),
    P('back', 'Behind the listener: level drop', 0, 18, 0.5, 6, db),
    seedP,
  ],
  summary: (v) => [`${num(v, 'speedL').toFixed(2)} / ${num(v, 'speedR').toFixed(2)} t/s`, `amp ${str(v, 'amp')}`],
  process(a, v) {
    const sr = a.sr;
    const x = stereo(a.ch);
    const n = x[0].length;
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    const bleed = num(v, 'bleed') / 100;
    const every = Math.max(1, Math.round((num(v, 'every') / 1000) * sr));
    const step = Math.max(1, Math.round((num(v, 'rate') / 1000) * sr));
    const slew = 1 - Math.exp(-1 / Math.max(1, (num(v, 'slew') / 1000) * sr));
    const lpK = 1 - Math.exp((-2 * Math.PI * 2800) / sr);
    const dropK = Math.pow(10, -num(v, 'back') / 20);
    for (let c = 0; c < 2; c++) {
      const base = num(v, c === 0 ? 'speedL' : 'speedR');
      const rand = rng(num(v, 'seed') * 19 + c * 211);
      let rv = 0;
      let ampMeas = 0;
      let ctl = 0;
      let theta = c === 0 ? -Math.PI / 2 : Math.PI / 2; // left starts on the left, right on the right
      let lp = 0;
      let peakAmp = 1e-6;
      for (let i = 0; i < n; i++) peakAmp = Math.max(peakAmp, Math.abs(x[c][i]));
      for (let i = 0; i < n; i++) {
        if (i % every === 0) rv = (rand() * 2 - 1) * (num(v, 'vary') / 100);
        if (i % step === 0) {
          let m = 0;
          for (let j = i; j < Math.min(n, i + step); j++) m = Math.max(m, Math.abs(x[c][j]));
          ampMeas = m / peakAmp;
        }
        const am = str(v, 'amp');
        const target = am === 'off' ? 0 : am === 'cw' ? ampMeas : am === 'ccw' ? -ampMeas : (ampMeas - 0.5) * 2;
        ctl += slew * (target - ctl);
        const speed = base * (1 + rv) + ctl * num(v, 'range');
        theta += (2 * Math.PI * speed) / sr;
        const px = Math.sin(theta); // -1 left .. +1 right
        const pz = Math.cos(theta); // +1 front .. -1 back
        const [gl, gr] = panGains(px * (1 - bleed * 0.5));
        const behind = Math.max(0, -pz);
        let s = x[c][i];
        lp += lpK * (s - lp);
        s = s * (1 - behind) + lp * behind;
        s *= 1 - behind * (1 - dropK);
        const bl = bleed * 0.35;
        outL[i] += s * (gl * (1 - bl) + gr * bl);
        outR[i] += s * (gr * (1 - bl) + gl * bl);
      }
    }
    return { ch: [outL, outR], sr };
  },
};

// ---------------------------------------------------------------- MixPan

const mixPan: ModuleDef = {
  id: 'beast-mixpan',
  tab: 'beast',
  name: tag('MixPan', ''),
  blurb: 'random panning and level fluctuation',
  about: 'BEASTtools MixPan, in stereo. WANDERY moves each channel randomly across the stereo field: new random positions at a set speed, smoothed. WIGGLY fluctuates each channel\'s level randomly, with its own speed and smoothing. Left and right wander independently, so the image keeps breathing around its original arrangement.',
  params: [
    P('wander', 'Wandery: range', 0, 100, 1, 50, pct),
    P('wEvery', 'Wandery: new position every', 50, 20000, 10, 1500, ms),
    P('wSmooth', 'Wandery: smooth', 0, 10000, 10, 800, ms),
    P('wig', 'Wiggly: level range', 0, 24, 0.5, 6, db),
    P('gEvery', 'Wiggly: new level every', 50, 20000, 10, 600, ms),
    P('gSmooth', 'Wiggly: smooth', 0, 10000, 10, 300, ms),
    seedP,
  ],
  summary: (v) => [`wander ${pct(num(v, 'wander'))}`, `wiggly ${num(v, 'wig')} dB`],
  process(a, v) {
    const sr = a.sr;
    const x = stereo(a.ch);
    const n = x[0].length;
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    for (let c = 0; c < 2; c++) {
      const w = num(v, 'wander') / 100;
      const pos = randomCurve(n, sr, num(v, 'wEvery'), num(v, 'wSmooth'), -w, w, num(v, 'seed') * 29 + c * 101);
      const lv = num(v, 'wig') > 0 ? randomCurve(n, sr, num(v, 'gEvery'), num(v, 'gSmooth'), -num(v, 'wig'), 0, num(v, 'seed') * 43 + c * 59) : null;
      for (let i = 0; i < n; i++) {
        const [gl, gr] = panGains((c === 0 ? -1 : 1) * (1 - w * 0.5) + pos[i] * 2);
        const g = lv ? Math.pow(10, lv[i] / 20) : 1;
        outL[i] += x[c][i] * gl * g;
        outR[i] += x[c][i] * gr * g;
      }
    }
    return { ch: [outL, outR], sr };
  },
};

// ---------------------------------------------------------------- Circul8

const circul8: ModuleDef = {
  id: 'beast-circul8',
  tab: 'beast',
  name: tag('Circul8', ''),
  blurb: 'move the sound with sine or random position controls',
  about: 'BEASTtools Circul8, in stereo. The position of the sound is driven by LFOs: a sine, a random source, or both added, with a random variation applied on top, so the sound sweeps, hovers or darts from side to side. "Pickup size" is the bleed between speakers: small is a hard, narrow pan, large spreads the sound across both speakers. Stereo width keeps the left and right of the source apart as they move.',
  params: [
    P('centre', 'Centre position', -100, 100, 1, 0, (x) => (x === 0 ? 'centre' : x < 0 ? `${-x}% left` : `${x}% right`)),
    P('sine', 'Sine LFO: depth', 0, 100, 1, 70, pct),
    P('sineRate', 'Sine LFO: rate', 0.01, 20, 0.01, 0.4, (x) => `${x} Hz`),
    P('rand', 'Random LFO: depth', 0, 100, 1, 0, pct),
    P('randRate', 'Random LFO: rate', 0.05, 20, 0.05, 1.5, (x) => `${x} Hz`),
    P('vary', 'Random variation', 0, 100, 1, 0, pct),
    P('pickup', 'Speaker pickup size', 5, 150, 1, 40, pct),
    P('width', 'Stereo width kept', 0, 100, 1, 60, pct),
    seedP,
  ],
  summary: (v) => [`sine ${pct(num(v, 'sine'))} @ ${num(v, 'sineRate')} Hz`, `pickup ${pct(num(v, 'pickup'))}`],
  process(a, v) {
    const sr = a.sr;
    const x = stereo(a.ch);
    const n = x[0].length;
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    const rv = randomCurve(n, sr, 1000 / num(v, 'randRate'), 1000 / num(v, 'randRate') * 0.6, -1, 1, num(v, 'seed') * 23);
    const jit = randomCurve(n, sr, 120, 120, -1, 1, num(v, 'seed') * 61);
    const sigma = Math.max(0.05, num(v, 'pickup') / 100);
    const wd = num(v, 'width') / 100;
    for (let i = 0; i < n; i++) {
      const p = num(v, 'centre') / 100 + (num(v, 'sine') / 100) * Math.sin((2 * Math.PI * num(v, 'sineRate') * i) / sr) + (num(v, 'rand') / 100) * rv[i] + (num(v, 'vary') / 100) * 0.3 * jit[i];
      for (let c = 0; c < 2; c++) {
        const pos = clamp(p + (c === 0 ? -1 : 1) * wd * 0.5, -1.4, 1.4);
        // two speakers at -1 and +1; each picks up the source with a Gaussian of width sigma
        let gl = Math.exp(-Math.pow(pos + 1, 2) / (2 * sigma * sigma));
        let gr = Math.exp(-Math.pow(pos - 1, 2) / (2 * sigma * sigma));
        const nrm = Math.sqrt(gl * gl + gr * gr) || 1;
        gl /= nrm; gr /= nrm;
        outL[i] += x[c][i] * gl;
        outR[i] += x[c][i] * gr;
      }
    }
    const pk = peak([outL, outR]);
    const pi = peak(x);
    const g = pk > 0 && pk > pi * 1.2 ? (pi * 1.2) / pk : 1;
    return { ch: [outL, outR].map((d) => (g === 1 ? d : d.map((s) => s * g))), sr };
  },
};

export const BEAST1_MODULES: ModuleDef[] = [gateDuck, envFol, leveler, dnoiz, decorrel, multiDelay, multiEq, filtr8, convo, rot8, mixPan, circul8];
