/** Recipes, family G · Temporal and causal transformation: Temporal melting, Event reversal, Causal dislocation, Temporal suspension, Asymmetric time. */
import type { ModuleDef } from './types';
import { rng } from './util';
import {
  P, SEED, dbf, envFollow, fadeEdges, harmonicMask, hannW, hz, magsOf, matchLevel, monoOf, ms, num, onsets, padTo, pct, readAt,
  secs, splitBands, stereoOf, stft, istft, str, transientness, wsola,
} from './recipeKit';

const FAM = 'G · Temporal and causal transformation';

/** events from onsets: [start, end) in samples */
const eventsOf = (mono: Float32Array, sr: number, sens: number, minMs: number) => {
  const on = onsets(mono, sr, sens, Math.round((minMs / 1000) * sr));
  return on.map((s0, i) => [s0, i + 1 < on.length ? on[i + 1] : mono.length] as [number, number]);
};

// ---------------------------------------------------------------- G1 Temporal melting

const melting: ModuleDef = {
  id: 'recipe-melting',
  tab: 'recipes',
  name: 'Temporal melting',
  blurb: 'events dissolve into each other: attacks, bodies and decays run together',
  about: 'The sound is rebuilt from long, heavily overlapping grains read from slightly smeared positions, and its loudness contour is softened, so separate events lose their edges and run into one another, like wax melting: the order of things is still there, but the boundaries are gone.',
  recipe: {
    family: FAM, category: 'granular (overlap, positional smear, envelope interpolation)', version: 1, stochastic: true,
    dsp: 'Hann grains of the grain size, placed every size/overlap samples along the output (same length as the input). Each grain reads from its own time ± a seeded random smear (uniform within the smear width), and adjacent grains are cross-read (a share of each grain comes from a second position a quarter-smear away, the cross-synthesis amount). Overlap-add normalised by the window sum. Then envelope interpolation: the result’s 20 ms envelope is replaced by the input’s envelope smoothed over the softness window (gain = soft envelope / result envelope, capped at +12 dB). Matched to the input loudness.',
    limits: 'Short percussive sounds turn into a smooth smear; speech becomes a continuous babble. Very large smear makes the order of events uncertain as well.',
  },
  params: [
    P('grain', 'Grain size', 20, 600, 1, 160, ms),
    P('overlap', 'Overlap', 2, 16, 1, 8, (v) => `${v}×`),
    P('smear', 'Positional smear', 0, 1500, 5, 120, ms),
    P('cross', 'Cross-reading between grains', 0, 100, 1, 40, pct),
    P('soft', 'Envelope softness', 5, 2000, 5, 250, ms),
    SEED,
  ],
  summary: (v) => [`grains ${ms(num(v, 'grain'))} × ${num(v, 'overlap')}`, `smear ${ms(num(v, 'smear'))}, cross ${pct(num(v, 'cross'))}`, `softness ${ms(num(v, 'soft'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), mono = monoOf(a.ch);
    const G = Math.max(32, Math.round((num(v, 'grain') / 1000) * sr)), hop = Math.max(1, Math.round(G / num(v, 'overlap')));
    const smear = (num(v, 'smear') / 1000) * sr, cross = num(v, 'cross') / 100;
    const R = rng(Math.round(num(v, 'seed')) * 43 + 5), win = hannW(G);
    const out = [new Float32Array(len), new Float32Array(len)], ws = new Float32Array(len);
    for (let o = -G; o < len; o += hop) {
      const p = o + (R() * 2 - 1) * smear, q = p + (R() < 0.5 ? -1 : 1) * smear * 0.25;
      for (let i = 0; i < G; i++) {
        const j = o + i;
        if (j < 0 || j >= len) continue;
        for (let c = 0; c < 2; c++) out[c][j] += (readAt(src[c], p + i) * (1 - cross * 0.5) + readAt(src[c], q + i) * cross * 0.5) * win[i];
        ws[j] += win[i];
      }
    }
    for (const c of out) for (let i = 0; i < len; i++) if (ws[i] > 1e-3) c[i] /= ws[i];
    const soft = num(v, 'soft');
    const eIn = envFollow(mono, sr, soft / 2, soft), eOut = envFollow(monoOf(out), sr, 20, 20);
    for (let i = 0; i < len; i++) { const g = eOut[i] > 1e-6 ? Math.min(4, eIn[i] / eOut[i]) : 1; out[0][i] *= g; out[1][i] *= g; }
    matchLevel(out, src);
    fadeEdges(out, sr, 5, 20);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- G2 Event reversal

const eventReversal: ModuleDef = {
  id: 'recipe-event-reversal',
  tab: 'recipes',
  name: 'Event reversal',
  blurb: 'plays the events in reverse order, each one forwards or backwards as you choose',
  about: 'Finds the events in the sound and plays them last to first. Unlike reversing the tape, each event can keep running forwards (so the sentence is backwards but every word is intact), or be reversed itself, all of them, alternately or at random. The gaps between events can keep their original timing or be mirrored too.',
  recipe: {
    family: FAM, category: 'transient / event (onset detection, reordering)', version: 1, stochastic: true,
    dsp: 'Onsets from the rise of log energy (as Fracture), events = onset to next onset. Silence inside an event after its energy drops 40 dB below the event’s peak is treated as its gap. Events are laid out last to first; each is played forwards or backwards (none / all / alternate / seeded random at 50 %); the gap after each is either the gap that followed it originally (kept) or the gap that preceded it (mirrored). Crossfades of the smoothing time at every join. Matched to the input peak.',
    limits: 'Depends on finding the events: on a continuous sound there are few onsets and the result is the sound itself or one big reversal. Events that overlap in the original (a ringing note under a new attack) are cut where the new one starts.',
  },
  params: [
    { kind: 'sel', id: 'each', label: 'Each event plays', options: [{ value: 'none', label: 'forwards' }, { value: 'all', label: 'backwards' }, { value: 'alt', label: 'alternately' }, { value: 'random', label: 'at random' }], def: 'none' },
    { kind: 'sel', id: 'gaps', label: 'Gaps', options: [{ value: 'keep', label: 'keep each event’s own gap' }, { value: 'mirror', label: 'mirror the gaps too' }], def: 'mirror' },
    P('sens', 'Event detection sensitivity', 0, 100, 1, 55, pct),
    P('xf', 'Smoothing at the joins', 0.5, 50, 0.5, 4, ms),
    SEED,
  ],
  summary: (v) => [`each event: ${str(v, 'each')}`, `gaps: ${str(v, 'gaps')}`, `sensitivity ${pct(num(v, 'sens'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, mono = monoOf(a.ch), C = a.ch.length;
    const ev = eventsOf(mono, sr, num(v, 'sens') / 100, 20);
    if (ev.length < 2) return a;
    // split each event into sound and trailing gap
    const parts = ev.map(([s0, e0]) => {
      let pk = 0;
      for (let i = s0; i < e0; i++) pk = Math.max(pk, Math.abs(mono[i]));
      let end = e0;
      while (end > s0 + 8 && Math.abs(mono[end - 1]) < pk * 0.01) end--;
      return { s0, end, gap: e0 - end };
    });
    const R = rng(Math.round(num(v, 'seed')) * 71 + 3), each = str(v, 'each'), mirror = str(v, 'gaps') === 'mirror';
    const xf = Math.max(2, Math.round((num(v, 'xf') / 1000) * sr));
    const order = parts.slice().reverse();
    const out = a.ch.map(() => new Float32Array(len + xf * parts.length));
    let at = 0;
    order.forEach((p, i) => {
      const back = each === 'all' || (each === 'alt' && i % 2 === 1) || (each === 'random' && R() < 0.5);
      const L = p.end - p.s0;
      for (let c = 0; c < C; c++) for (let j = 0; j < L; j++) {
        const f = Math.min(1, j / xf, (L - j) / xf);
        out[c][at + j] += a.ch[c][back ? p.end - 1 - j : p.s0 + j] * f;
      }
      const idx = parts.length - 1 - i;
      const gap = mirror ? (idx > 0 ? parts[idx - 1].gap : 0) : p.gap;
      at += L + gap;
    });
    const res = out.map((c) => c.slice(0, Math.max(1, at)));
    let pin = 0, po = 0;
    for (const c of a.ch) for (let i = 0; i < len; i++) pin = Math.max(pin, Math.abs(c[i]));
    for (const c of res) for (let i = 0; i < c.length; i++) po = Math.max(po, Math.abs(c[i]));
    if (po > 0) { const k = Math.min(pin, 0.977) / po; for (const c of res) for (let i = 0; i < c.length; i++) c[i] *= k; }
    return { ch: res, sr };
  },
};

// ---------------------------------------------------------------- G3 Causal dislocation

const dislocation: ModuleDef = {
  id: 'recipe-dislocation',
  tab: 'recipes',
  name: 'Causal dislocation',
  blurb: 'separates each impact from its consequence and moves it elsewhere',
  about: 'Every event is split into its transient (the impact) and its body (what the impact caused). The impacts are then moved: ahead of or after their bodies, scattered, or handed to a different event altogether, so a hit is followed by the ring of another hit, or a ring arrives before anything struck it. Cause and effect come apart.',
  recipe: {
    family: FAM, category: 'transient / event (segmentation, transient/body split, rearrangement)', version: 1, stochastic: true,
    dsp: 'Onsets (as Fracture), events = onset to next onset. Each event: transient = its first T ms (faded out over 3 ms at the split), body = the rest (faded in over 3 ms). Bodies are placed at their original time + body delay. Transients are placed at the start of event (i + rotation) mod n, plus the displacement, plus a seeded random offset within ± spread. Transient/body balance as a gain on the transients. The output is long enough for everything moved; matched to the input peak.',
    limits: 'Needs several clear events; with a single event only displacement and delay apply. Transients and bodies are split by time, not by separation, so a long transient window carries part of the body with it.',
  },
  params: [
    P('tl', 'Transient length', 2, 150, 1, 20, ms),
    P('disp', 'Displacement of the transients', -1000, 1000, 5, 250, (v) => `${v > 0 ? '+' : ''}${Math.round(v)} ms`),
    P('spread', 'Displacement spread', 0, 1000, 5, 80, (v) => `±${Math.round(v)} ms`),
    P('rot', 'Hand transients to the event', -8, 8, 1, 1, (v) => (v === 0 ? 'their own' : `${v > 0 ? '+' : ''}${v} later`)),
    P('bdel', 'Body delay', 0, 1000, 5, 0, ms),
    P('bal', 'Transient / body balance', -24, 24, 0.5, 0, dbf),
    P('sens', 'Event detection sensitivity', 0, 100, 1, 55, pct),
    SEED,
  ],
  summary: (v) => [`transients ${ms(num(v, 'tl'))}, moved ${Math.round(num(v, 'disp'))} ms ±${Math.round(num(v, 'spread'))}`, `handed ${num(v, 'rot')} events on, body delay ${ms(num(v, 'bdel'))}`, `balance ${dbf(num(v, 'bal'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, mono = monoOf(a.ch), C = a.ch.length;
    const ev = eventsOf(mono, sr, num(v, 'sens') / 100, 20), n = ev.length;
    const TL = Math.round((num(v, 'tl') / 1000) * sr), xf = Math.round(0.003 * sr);
    const disp = Math.round((num(v, 'disp') / 1000) * sr), spread = (num(v, 'spread') / 1000) * sr, rot = Math.round(num(v, 'rot'));
    const bdel = Math.round((num(v, 'bdel') / 1000) * sr), bal = Math.pow(10, num(v, 'bal') / 20);
    const R = rng(Math.round(num(v, 'seed')) * 83 + 1);
    const pre = Math.max(0, -disp + Math.ceil(spread));
    const total = len + pre + Math.max(0, disp) + Math.ceil(spread) + bdel + TL;
    const out = a.ch.map(() => new Float32Array(total));
    ev.forEach(([s0, e0], i) => {
      const t = Math.min(TL, e0 - s0);
      const dest = ev[(((i + rot) % n) + n) % n][0] + disp + Math.round((R() * 2 - 1) * spread) + pre;
      for (let c = 0; c < C; c++) {
        const d = a.ch[c], o = out[c];
        for (let j = 0; j < t; j++) { const k = dest + j; if (k >= 0 && k < total) o[k] += d[s0 + j] * bal * Math.min(1, (t - j) / xf); }
        for (let j = t; j < e0 - s0; j++) { const k = s0 + j + bdel + pre; if (k < total) o[k] += d[s0 + j] * Math.min(1, (j - t) / xf); }
      }
    });
    let pin = 0, po = 0;
    for (const c of a.ch) for (let i = 0; i < len; i++) pin = Math.max(pin, Math.abs(c[i]));
    for (const c of out) for (let i = 0; i < total; i++) po = Math.max(po, Math.abs(c[i]));
    if (po > 0) { const k = Math.min(pin, 0.977) / po; for (const c of out) for (let i = 0; i < total; i++) c[i] *= k; }
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- G4 Temporal suspension

const suspension: ModuleDef = {
  id: 'recipe-suspension',
  tab: 'recipes',
  name: 'Temporal suspension',
  blurb: 'freezes one part of the sound while the rest carries on',
  about: 'At the moment you choose, one component of the sound stops in time: its pitched part, its noisy part, its lows or its highs are held, suspended, while everything else keeps moving forward around it. After the suspension the held part lets go and catches up with the rest. A little residual movement keeps the frozen part alive.',
  recipe: {
    family: FAM, category: 'spectral (component freeze with live remainder)', version: 1, stochastic: true,
    dsp: 'STFT (4096, 75 % overlap). Component mask from the mono sum: harmonic share (median filtering, as Harmonic excavation) for pitched, its complement for noisy, or a raised-cosine band below/above the split frequency for lows/highs. Frozen spectrum: the mean magnitude of the component over 120 ms at the capture point, resynthesised with phases advancing at bin frequency plus residual phase jitter and a slow seeded amplitude wobble. During the suspension (capture → capture + duration, with fades): output = X·(1 − mask·remove) + frozen·balance, where remove is how much of the live component is taken out while it is held. Outside it the sound is untouched. Matched to the input loudness.',
    limits: 'The frozen part has the smeared quality of any spectral freeze. The split between components is an estimate, so a little of the frozen component keeps moving and a little of the rest freezes. If the capture point is silent, nothing is held.',
  },
  params: [
    P('pos', 'Capture at', 0, 100, 0.5, 30, pct),
    P('dur', 'Suspended for', 0.1, 30, 0.05, 3, secs),
    { kind: 'sel', id: 'comp', label: 'Frozen component', options: [{ value: 'pitched', label: 'pitched part' }, { value: 'noisy', label: 'noisy part' }, { value: 'low', label: 'lows' }, { value: 'high', label: 'highs' }, { value: 'all', label: 'everything' }], def: 'pitched' },
    P('split', 'Split (for lows / highs)', 80, 8000, 10, 800, hz),
    P('bal', 'Live / frozen balance', 0, 100, 1, 60, pct),
    P('remove', 'Live component removed while held', 0, 100, 1, 80, pct),
    P('resid', 'Residual movement', 0, 100, 1, 15, pct),
    P('fade', 'Fade in and out', 10, 2000, 5, 200, ms),
    SEED,
  ],
  summary: (v) => [`${str(v, 'comp')} held at ${pct(num(v, 'pos'))} for ${secs(num(v, 'dur'))}`, `balance ${pct(num(v, 'bal'))}, removed ${pct(num(v, 'remove'))}`, `residual ${pct(num(v, 'resid'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch);
    const N = 4096, comp = str(v, 'comp'), bal = num(v, 'bal') / 100, remove = num(v, 'remove') / 100, resid = num(v, 'resid') / 100;
    const M = stft(monoOf(a.ch), N), S = magsOf(M), T = M.T, K = M.K, hop = M.hop;
    const H = comp === 'pitched' || comp === 'noisy' ? harmonicMask(S) : null;
    const split = num(v, 'split');
    const band = (k: number) => { const o = Math.log2(Math.max(1e-3, (k * sr) / N) / split); const x = Math.min(1, Math.max(0, (o + 0.25) / 0.5)); return 0.5 - 0.5 * Math.cos(Math.PI * x); };
    const mask = (t: number, k: number) => (comp === 'pitched' ? H![t][k] : comp === 'noisy' ? 1 - H![t][k] : comp === 'low' ? 1 - band(k) : comp === 'high' ? band(k) : 1);
    const tc = Math.min(T - 1, Math.round(((num(v, 'pos') / 100) * len + N) / hop));
    const tw = Math.max(1, Math.round((0.12 * sr) / hop)), td = Math.max(1, Math.round((num(v, 'dur') * sr) / hop)), tf = Math.max(1, Math.round(((num(v, 'fade') / 1000) * sr) / hop));
    const frozen = new Float32Array(K);
    for (let t = tc; t < Math.min(T, tc + tw); t++) for (let k = 0; k < K; k++) frozen[k] += (S[t][k] * mask(t, k)) / tw;
    const R = rng(Math.round(num(v, 'seed')) * 19 + 4);
    const wob = Array.from({ length: K }, () => ({ ph: R() * 6.283, f: 0.05 + R() * 0.3 }));
    const out = src.map((d, c) => {
      const X = stft(padTo(d, len), N), ph = new Float64Array(K);
      for (let k = 0; k < K; k++) ph[k] = R() * 6.283;
      for (let t = 0; t < X.T; t++) {
        const rel = t - tc;
        const w = rel < 0 || rel > td + tf ? 0 : rel < tf ? rel / tf : rel > td ? 1 - (rel - td) / tf : 1;
        for (let k = 0; k < K; k++) {
          ph[k] += (2 * Math.PI * k * hop) / N + resid * (R() - 0.5) * 0.5;
          if (w <= 0) continue;
          const g = 1 - mask(t, k) * remove * w;
          const fm = frozen[k] * bal * w * (1 + resid * 0.5 * Math.sin(wob[k].ph + (2 * Math.PI * wob[k].f * t * hop) / sr + c));
          X.re[t][k] = X.re[t][k] * g * (1 - bal * 0.5 * w) + fm * Math.cos(ph[k]);
          X.im[t][k] = X.im[t][k] * g * (1 - bal * 0.5 * w) + fm * Math.sin(ph[k]);
        }
      }
      return istft(X, len);
    });
    matchLevel(out, src);
    fadeEdges(out, sr, 1, 15);
    return { ch: out, sr };
  },
};

// ---------------------------------------------------------------- G5 Asymmetric time

const asymmetric: ModuleDef = {
  id: 'recipe-asymmetric',
  tab: 'recipes',
  name: 'Asymmetric time',
  blurb: 'one part of the spectrum speeds up while another slows down',
  about: 'Splits the sound into low, middle and high regions and lets time run at a different speed in each, without changing their pitch: the lows can crawl while the highs race ahead, so the parts of one sound fall out of step with each other and contradict each other in time. The speeds can be fixed or drift apart gradually.',
  recipe: {
    family: FAM, category: 'multiband time stretching (WSOLA per band)', version: 1, stochastic: false,
    dsp: 'Three bands by 4th-order low-passes and subtraction (they add back up exactly when untouched). Each band is time-stretched without pitch change by WSOLA (Hann grains of the grain size at 75 % overlap, best-match search, attack protection pulling the local ratio toward 1 on transients) at its own ratio; with "drift apart" each ratio goes from 1 at the start to its value at the end. Bands start together and the output lasts as long as the longest. Matched to the input loudness.',
    limits: 'Each band is stretched separately, so around the crossover frequencies the phases no longer line up and the sound can thin or phase there (the more the ratios differ, the more). Strong stretches of noisy bands get grainy.',
  },
  params: [
    P('x1', 'Low / middle crossover', 50, 2000, 1, 300, hz),
    P('x2', 'Middle / high crossover', 500, 12000, 10, 3000, hz),
    P('rl', 'Lows run', 0.25, 4, 0.01, 2, (v) => `${v.toFixed(2)}× longer`),
    P('rm', 'Middle runs', 0.25, 4, 0.01, 1, (v) => `${v.toFixed(2)}× longer`),
    P('rh', 'Highs run', 0.25, 4, 0.01, 0.5, (v) => `${v.toFixed(2)}× longer`),
    { kind: 'sel', id: 'mode', label: 'Speeds', options: [{ value: 'fixed', label: 'fixed from the start' }, { value: 'drift', label: 'drift apart gradually' }], def: 'fixed' },
    P('grain', 'Grain size', 15, 200, 1, 60, ms),
    P('protect', 'Protect attacks', 0, 100, 1, 60, pct),
  ],
  summary: (v) => [`lows ${num(v, 'rl').toFixed(2)}×, middle ${num(v, 'rm').toFixed(2)}×, highs ${num(v, 'rh').toFixed(2)}×`, `${str(v, 'mode')}`, `${hz(num(v, 'x1'))} / ${hz(num(v, 'x2'))}`],
  process(a, v) {
    const sr = a.sr, len = a.ch[0].length, src = stereoOf(a.ch), mono = monoOf(a.ch);
    const x1 = Math.min(num(v, 'x1'), num(v, 'x2') * 0.8), x2 = num(v, 'x2'), drift = str(v, 'mode') === 'drift';
    const ratios = [num(v, 'rl'), num(v, 'rm'), num(v, 'rh')], protect = num(v, 'protect') / 100, grain = num(v, 'grain');
    const tr = transientness(mono, sr, 30);
    const bandsL = splitBands(src[0], sr, [x1, x2]), bandsR = splitBands(src[1], sr, [x1, x2]);
    const outs = ratios.map((r, b) => {
      if (Math.abs(r - 1) < 1e-3) return [bandsL[b], bandsR[b]];
      const at = (p: number) => { const u = Math.min(1, p / len), rr = drift ? 1 + (r - 1) * u : r; return Math.pow(rr, 1 - protect * tr[Math.min(len - 1, Math.max(0, Math.round(p)))]); };
      return wsola([bandsL[b], bandsR[b]], sr, at, grain, Math.max(1, r));
    });
    const total = Math.max(...outs.map((o) => o[0].length));
    const out = [new Float32Array(total), new Float32Array(total)];
    for (const o of outs) for (let c = 0; c < 2; c++) for (let i = 0; i < o[c].length; i++) out[c][i] += o[c][i];
    matchLevel(out, src);
    fadeEdges(out, sr, 2, 20);
    return { ch: out, sr };
  },
};

export const RECIPES_G: ModuleDef[] = [melting, eventReversal, dislocation, suspension, asymmetric];
