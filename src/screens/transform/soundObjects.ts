/* Clatter: sound objects. Pure helpers, no audio nodes.
   - the three phases of a sound (attack, continuation, ending), proposed from its loudness curve
   - an object built from those phases, fitted to a wanted length
   - a path that starts where the last object ended */

/** in seconds from the start of the sound: where the attack starts and ends, where the ending starts and ends */
export interface Phases { a0: number; a1: number; e0: number; e1: number }
export type Ending = 'natural' | 'eroded' | 'faded' | 'cut';
export const ENDINGS: [Ending, string][] = [['natural', 'its own ending'], ['eroded', 'worn away: duller and duller'], ['faded', 'a long fade'], ['cut', 'cut off']];

const phaseCache = new WeakMap<AudioBuffer, Phases>();

/** a first proposal of the phases, from the loudness curve (10 ms steps) */
export function analysePhases(buf: AudioBuffer): Phases {
  const hit = phaseCache.get(buf);
  if (hit) return hit;
  const d = buf.getChannelData(0);
  const sr = buf.sampleRate;
  const hop = Math.max(1, Math.round(sr * 0.01));
  const n = Math.max(1, Math.floor(d.length / hop));
  const env = new Float32Array(n);
  let peak = 0;
  for (let k = 0; k < n; k++) {
    let s = 0;
    for (let i = k * hop; i < (k + 1) * hop; i++) s += d[i] * d[i];
    env[k] = Math.sqrt(s / hop);
    if (env[k] > peak) peak = env[k];
  }
  const total = d.length / sr;
  let out: Phases = { a0: 0, a1: Math.min(total * 0.2, 0.1), e0: total * 0.7, e1: total };
  if (peak > 1e-6 && n > 6) {
    let k0 = 0;
    while (k0 < n - 1 && env[k0] < peak * 0.05) k0++;
    let k3 = n - 1;
    while (k3 > k0 && env[k3] < peak * 0.02) k3--;
    // the attack: up to the first strong peak, then until the loudness has fallen back a little (15 ms to 400 ms, never more than a third)
    let kp = k0;
    while (kp < k3 && !(env[kp] >= peak * 0.6 && env[kp + 1] <= env[kp])) kp++;
    let k1 = kp;
    const most = Math.min(k0 + 40, k0 + Math.floor((k3 - k0) / 3));
    while (k1 < most && env[k1] > env[kp] * 0.6) k1++;
    k1 = Math.max(k1, k0 + 2);
    // the ending: backwards from the end until the sound is clearly present again (at most the last half)
    let k2 = k3;
    const least = Math.max(k1, k0 + Math.floor((k3 - k0) / 2));
    while (k2 > least && env[k2] < peak * 0.35) k2--;
    k2 = Math.min(k2, k3 - 3);
    if (k2 > k1) out = { a0: Math.max(0, (k0 - 1) * 0.01), a1: k1 * 0.01, e0: k2 * 0.01, e1: Math.min(total, (k3 + 2) * 0.01) };
  }
  phaseCache.set(buf, out);
  return out;
}

/** the phases with the user's own boundaries (attack end, ending start) put in, kept in order */
export function withEdit(p: Phases, edit: [number, number] | undefined): Phases {
  if (!edit) return p;
  const a1 = Math.max(p.a0 + 0.005, Math.min(p.e1 - 0.01, edit[0]));
  const e0 = Math.max(a1, Math.min(p.e1 - 0.005, edit[1]));
  return { ...p, a1, e0 };
}

/**
 * An object `want` seconds long made from a sound: its attack, a stretch of its continuation and its ending, joined with short crossfades.
 * When the sound (between attack start and ending end) is not longer than `want`, it is simply that stretch.
 * Returns the channels and how long the ending phase is in the result, in seconds. bodyAt (0..1) is where in the continuation the stretch is taken.
 */
export function buildObject(buf: AudioBuffer, ph: Phases, want: number, ending: Ending, bodyAt = Math.random()) {
  const sr = buf.sampleRate;
  const len = buf.length;
  const N = Math.max(64, Math.min(len, Math.round(want * sr)));
  const a0 = Math.min(len - 1, Math.round(ph.a0 * sr));
  const a1 = Math.round(ph.a1 * sr);
  const e0 = Math.round(ph.e0 * sr);
  const e1 = Math.min(len, Math.round(ph.e1 * sr));
  const xf = Math.max(8, Math.min(Math.round(0.015 * sr), Math.floor(N / 16)));
  const A = Math.min(a1 - a0, Math.floor(N * 0.4));
  let E = ending === 'cut' ? 0 : Math.min(e1 - e0, Math.floor(N * 0.4));
  const B = N - A - E;
  const avail = e0 - a1;
  const whole = e1 - a0 <= N + xf || A < xf || B < 2 * xf || avail < 3 * xf;
  const chans: Float32Array<ArrayBuffer>[] = [];
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    const out = new Float32Array(N);
    if (whole) {
      // short enough (or too short to divide): the sound from its attack on
      const s0 = Math.max(0, Math.min(a0, len - N));
      for (let i = 0; i < N; i++) out[i] = d[s0 + i];
    } else {
      const add = (src: number, dst: number, count: number, fin: number, fout: number) => {
        for (let i = 0; i < count; i++) {
          const j = dst + i;
          if (j < 0 || j >= N || src + i >= len || src + i < 0) continue;
          let g = 1;
          if (fin > 0 && i < fin) g = i / fin;
          if (fout > 0 && count - 1 - i < fout) g *= (count - 1 - i) / fout;
          out[j] += d[src + i] * g;
        }
      };
      add(a0, 0, A + xf, 0, xf);
      const need = B + (E > 0 ? xf : 0);
      if (avail >= need) add(a1 + Math.floor(bodyAt * (avail - need)), A, need, xf, E > 0 ? xf : 0);
      else {
        // the continuation is shorter than needed: it is repeated, each pass crossfaded into the next
        const stepLen = avail - xf;
        for (let pos = 0; pos < need; pos += stepLen) add(a1, A + pos, Math.min(avail, need - pos + xf), xf, xf);
      }
      if (E > 0) add(e1 - E, N - E, E, xf, 0);
    }
    chans.push(out);
  }
  if (whole) { const s0 = Math.max(0, Math.min(a0, len - N)); E = Math.max(0, Math.min(e1, s0 + N) - Math.max(e0, s0)); }
  // the ending: its own, worn away, faded, or cut
  const tail = ending === 'natural' ? E : ending === 'cut' ? 0 : Math.max(E, Math.floor(N * 0.35));
  for (const out of chans) {
    if (ending === 'eroded' || ending === 'faded') {
      let lp = 0;
      for (let i = N - tail; i < N; i++) {
        const t = (i - (N - tail)) / Math.max(1, tail);
        if (ending === 'eroded') { const a = Math.pow(1 - t, 3) * 0.97 + 0.03; lp += a * (out[i] - lp); out[i] = lp * (1 - t * t); }
        else out[i] *= (1 - t) * (1 - t);
      }
    }
    const safe = Math.min(Math.floor(N / 4), Math.round((ending === 'cut' ? 0.002 : 0.005) * sr));
    for (let i = 0; i < safe; i++) out[N - 1 - i] *= i / safe;
  }
  return { chans, endSecs: tail / sr };
}

/** where an object is and how it moves: x -1 left .. 1 right, u 0 near .. 1 far, speeds per second */
export interface Motion { x: number; u: number; dx: number; du: number }

/** a path of n points over dur seconds from a position and a velocity, bouncing off the edges; returns where and how it ends */
export function pathFrom(m: Motion, dur: number, n = 128): { x: Float32Array<ArrayBuffer>; u: Float32Array<ArrayBuffer>; end: Motion } {
  const x = new Float32Array(n);
  const u = new Float32Array(n);
  // never more than about one and a half crossings in one object, however long it is
  const k = Math.min(1, 3 / Math.max(1e-6, Math.hypot(m.dx, m.du * 2) * Math.max(0.05, dur)));
  let px = Math.max(-1, Math.min(1, m.x)), pu = Math.max(0, Math.min(1, m.u));
  let vx = m.dx * k, vu = m.du * k;
  const dt = Math.max(0.05, dur) / (n - 1);
  for (let i = 0; i < n; i++) {
    x[i] = px;
    u[i] = pu;
    px += vx * dt;
    pu += vu * dt;
    if (px > 1) { px = 2 - px; vx = -vx; } else if (px < -1) { px = -2 - px; vx = -vx; }
    if (pu > 1) { pu = 2 - pu; vu = -vu; } else if (pu < 0) { pu = -pu; vu = -vu; }
  }
  return { x, u, end: { x: x[n - 1], u: u[n - 1], dx: vx, du: vu } };
}

/** a position in words */
export function placeText(m: Motion) {
  const side = m.x < -0.33 ? 'left' : m.x > 0.33 ? 'right' : 'centre';
  const depth = m.u < 0.33 ? 'near' : m.u > 0.66 ? 'far' : 'mid';
  return `${depth} ${side}`;
}
