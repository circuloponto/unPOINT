/* Learning: the long form of a whole work. The work is measured from start to end, cut into sections where its sound
   changes most, and read for what happens over minutes: what persists, how sections change into one another, what comes
   back changed, what interrupts, where it builds and lets go. Like the excerpt measurements these describe what can be
   heard, never how the work was made, and every finding is there to be checked by ear. */
import { newSection, type Axis, type FormSpec, type Pt } from '../form';
import { develop } from './relate';
import { DIMS, REP_HOP, represent, type Rep } from './represent';

export const LONG_VERSION = 'longform-1';
/** the longest stretch read (the rest of a longer work is left out, and the reading says so) */
export const LONG_MAX = 40 * 60;

export interface LongSection { start: number; end: number; mean: number[]; shows: { key: string; text: string }[] }
export type FindingKind = 'persistence' | 'transformation' | 'recurrence' | 'interruption' | 'accumulation' | 'structure';
export const KIND_NAMES: Record<FindingKind, string> = { persistence: 'persists', transformation: 'changes across sections', recurrence: 'comes back, varied', interruption: 'long-range interruption', accumulation: 'builds and lets go', structure: 'the whole' };
export interface Finding { id: string; kind: FindingKind; text: string; at: number; to: number; conf: number }
export interface LongForm {
  version: string;
  secs: number;
  /** true when the work is longer than what was read */
  cutShort: boolean;
  /** level, brightness and attacks over the whole work, at most 600 points each, for the drawing and for the form */
  curves: { level: number[]; bright: number[]; attacks: number[]; noisy: number[]; change: number[]; width: number[] };
  sections: LongSection[];
  /** per boundary between sections: how strong the change is (0..1) */
  cuts: number[];
  findings: Finding[];
}

const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const sdev = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((v) => (v - m) * (v - m)))); };
const dist = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) * (v - b[i]), 0));
export const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** the rows of a whole work, measured a minute at a time so the screen stays alive */
export async function representWhole(ch: Float32Array[], sr: number, say: (s: string) => void): Promise<Rep> {
  const total = Math.min(ch[0].length / sr, LONG_MAX);
  const data: number[] = [];
  let n = 0, at = 0;
  while (at < total - 1) {
    say(`reading the whole work · ${clock(at)} of ${clock(total)}`);
    await new Promise((r) => setTimeout(r, 0));
    const part = represent(ch, sr, at, Math.min(total, at + 60.25));
    for (const v of part.data) data.push(v);
    n += part.n;
    at += part.n * REP_HOP;
  }
  return { version: 'features-1', hop: REP_HOP, n, data, secs: total };
}

/** what changed between two average rows, in words (the two largest differences) */
const WORDS: [string, string][] = [['louder', 'quieter'], ['brighter', 'darker'], ['wider in spectrum', 'narrower in spectrum'], ['noisier', 'more pitched'], ['more restless', 'steadier'], ['more attacks', 'fewer attacks'], ['more low', 'less low'], ['more middle', 'less middle'], ['more high', 'less high'], ['wider in space', 'narrower in space']];
function changed(a: number[], b: number[]): string {
  const d = b.map((v, i) => ({ i, v: v - a[i] })).filter((x) => Math.abs(x.v) > 0.04).sort((x, y) => Math.abs(y.v) - Math.abs(x.v)).slice(0, 2);
  return d.length ? d.map((x) => WORDS[x.i][x.v > 0 ? 0 : 1]).join(', ') : 'nearly unchanged';
}

export function longform(rep: Rep, fullSecs: number): LongForm {
  const n = rep.n;
  // running sums, so the average row of any stretch is cheap
  const sum = new Float64Array((n + 1) * DIMS);
  for (let i = 0; i < n; i++) for (let c = 0; c < DIMS; c++) sum[(i + 1) * DIMS + c] = sum[i * DIMS + c] + rep.data[i * DIMS + c];
  const avg = (a: number, b: number) => { const out: number[] = []; const m = Math.max(1, b - a); for (let c = 0; c < DIMS; c++) out.push((sum[b * DIMS + c] - sum[a * DIMS + c]) / m); return out; };

  // boundaries: where the eight seconds after differ most from the eight seconds before
  const w = Math.round(8 / rep.hop);
  const nov = new Array<number>(n).fill(0);
  for (let i = w; i <= n - w; i++) nov[i] = dist(avg(i - w, i), avg(i, i + w));
  const live = nov.slice(w, Math.max(w + 1, n - w));
  const thr = mean(live) + sdev(live);
  const minGap = Math.round(12 / rep.hop);
  let peaks: { i: number; v: number }[] = [];
  for (let i = w; i <= n - w; i++) {
    if (nov[i] < thr) continue;
    let top = true;
    for (let j = Math.max(w, i - minGap); j <= Math.min(n - w, i + minGap); j++) if (nov[j] > nov[i] || (nov[j] === nov[i] && j < i)) { top = false; break; }
    if (top) peaks.push({ i, v: nov[i] });
  }
  peaks = peaks.sort((a, b) => b.v - a.v).slice(0, 23).sort((a, b) => a.i - b.i);
  const edges = [0, ...peaks.map((p) => p.i), n];
  const maxNov = Math.max(1e-6, ...peaks.map((p) => p.v));
  const cuts = peaks.map((p) => p.v / maxNov);

  const sections: LongSection[] = [];
  for (let k = 0; k < edges.length - 1; k++) {
    const a = edges[k], b = edges[k + 1];
    const sub: Rep = { version: rep.version, hop: rep.hop, n: b - a, data: rep.data.slice(a * DIMS, b * DIMS), secs: (b - a) * rep.hop };
    const shows = b - a >= 8 ? develop(sub).tendencies.slice(0, 3).map((t) => ({ key: t.key, text: t.text })) : [];
    sections.push({ start: a * rep.hop, end: b * rep.hop, mean: avg(a, b), shows });
  }
  const S = sections;
  const pairD: number[] = [];
  for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) pairD.push(dist(S[i].mean, S[j].mean));
  const med = pairD.length ? [...pairD].sort((a, b) => a - b)[pairD.length >> 1] : 0;
  const name = (i: number) => `section ${i + 1} (${clock(S[i].start)})`;

  const F: Finding[] = [];
  const add = (kind: FindingKind, text: string, at: number, to: number, conf: number) => F.push({ id: `${kind}@${Math.round(at)}-${Math.round(to)}-${F.length}`, kind, text, at, to, conf: Math.max(0, Math.min(1, conf)) });

  // persistence: a tendency that several sections in a row show, or one long section shows
  const keys = new Map<string, string>();
  for (const s of S) for (const t of s.shows) keys.set(t.key, t.text);
  for (const [key, text] of keys) {
    let run = -1;
    for (let i = 0; i <= S.length; i++) {
      const has = i < S.length && S[i].shows.some((t) => t.key === key);
      if (has && run < 0) run = i;
      if (!has && run >= 0) {
        const secs = S[i - 1].end - S[run].start;
        if (i - run >= 2 || secs >= 45) add('persistence', `"${text}" holds from ${clock(S[run].start)} to ${clock(S[i - 1].end)} (${i - run} section${i - run === 1 ? '' : 's'})`, S[run].start, S[i - 1].end, secs / 120 + 0.3);
        run = -1;
      }
    }
  }
  // transformation: the strongest changes from one section into the next
  const steps = S.slice(1).map((s, i) => ({ i: i + 1, d: dist(S[i].mean, s.mean) })).sort((a, b) => b.d - a.d).slice(0, 5).sort((a, b) => a.i - b.i);
  for (const st of steps) if (st.d > 0.06) add('transformation', `at ${clock(S[st.i].start)} it becomes ${changed(S[st.i - 1].mean, S[st.i].mean)}${cuts[st.i - 1] > 0.75 ? ', abruptly' : ''}`, Math.max(0, S[st.i].start - 6), S[st.i].start + 10, st.d / 0.3);
  // recurrence with variation: a later section close to an earlier one that is not its neighbour
  const rec: { j: number; i: number; d: number }[] = [];
  for (let j = 2; j < S.length; j++) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < j - 1; i++) { const d = dist(S[i].mean, S[j].mean); if (d < bd) { bd = d; best = i; } }
    if (best >= 0 && med > 0 && bd < med * 0.5) rec.push({ j, i: best, d: bd });
  }
  for (const r of rec.sort((a, b) => a.d - b.d).slice(0, 5).sort((a, b) => a.j - b.j)) add('recurrence', `${name(r.j)} comes back to ${name(r.i)}, ${changed(S[r.i].mean, S[r.j].mean)}`, S[r.j].start, S[r.j].end, 1 - r.d / (med * 0.5) + 0.3);
  // long-range interruption: a short section between two that are alike and unlike it
  const lens = S.map((s) => s.end - s.start).sort((a, b) => a - b);
  const medLen = lens[lens.length >> 1] ?? 0;
  for (let k = 1; k < S.length - 1; k++) {
    const len = S[k].end - S[k].start;
    if (len > Math.max(20, medLen * 0.6) || med <= 0) continue;
    const around = dist(S[k - 1].mean, S[k + 1].mean);
    const inA = dist(S[k - 1].mean, S[k].mean), inB = dist(S[k].mean, S[k + 1].mean);
    if (around < med * 0.6 && Math.min(inA, inB) > around * 1.5) add('interruption', `${name(k)} interrupts for ${Math.round(len)} s (${changed(S[k - 1].mean, S[k].mean)}); what was before it carries on after`, Math.max(0, S[k].start - 6), Math.min(rep.secs, S[k].end + 6), Math.min(inA, inB) / Math.max(1e-6, med));
  }
  // accumulation and release: energy (level and attacks) rising over two sections or more, and whether it then falls
  const energy = S.map((s) => s.mean[0] * 0.7 + s.mean[5] * 0.3);
  for (const dir of [1, -1] as const) {
    let from = 0;
    for (let i = 1; i <= S.length; i++) {
      const goes = i < S.length && (energy[i] - energy[i - 1]) * dir > 0.015;
      if (goes) continue;
      if (i - 1 - from >= 2 && Math.abs(energy[i - 1] - energy[from]) > 0.06) {
        const drop = i < S.length && dir > 0 && energy[i - 1] - energy[i] > 0.06;
        add('accumulation', dir > 0 ? `it builds across sections ${from + 1} to ${i} (${clock(S[from].start)} to ${clock(S[i - 1].end)})${drop ? `, and lets go at ${clock(S[i].start)}` : ', with no release after'}` : `it thins across sections ${from + 1} to ${i} (${clock(S[from].start)} to ${clock(S[i - 1].end)})`, S[from].start, S[i - 1].end, Math.abs(energy[i - 1] - energy[from]) / 0.25 + 0.2);
      }
      from = i;
    }
  }
  // the whole
  const lev: number[] = [];
  for (let i = 0; i < n; i++) lev.push(rep.data[i * DIMS]);
  const sm = (i: number) => mean(lev.slice(Math.max(0, i - w), Math.min(n, i + w)));
  let peakAt = 0, peakV = -1;
  for (let i = 0; i < n; i += Math.max(1, w >> 1)) { const v = sm(i); if (v > peakV) { peakV = v; peakAt = i; } }
  const third = Math.max(1, Math.floor(n / 3));
  const d0 = mean(lev.slice(0, third)), d1 = mean(lev.slice(n - third));
  add('structure', `${S.length} section${S.length === 1 ? '' : 's'}, ${Math.round(mean(S.map((s) => s.end - s.start)))} s on average; the loudest stretch is at ${clock(peakAt * rep.hop)} (${Math.round((peakAt / Math.max(1, n)) * 100)}% of the way); it ends ${d1 - d0 > 0.05 ? 'louder than' : d0 - d1 > 0.05 ? 'quieter than' : 'about as loud as'} it begins${rec.length ? `; ${rec.length} section${rec.length === 1 ? ' returns' : 's return'}` : '; nothing returns'}`, 0, rep.secs, 1);

  // the curves, thinned to at most 600 points
  const step = Math.max(1, Math.ceil(n / 600));
  const curve = (c: number) => { const out: number[] = []; for (let i = 0; i < n; i += step) out.push(avg(i, Math.min(n, i + step))[c]); return out; };
  return { version: LONG_VERSION, secs: rep.secs, cutShort: fullSecs > rep.secs + 1, curves: { level: curve(0), bright: curve(1), attacks: curve(5), noisy: curve(3), change: curve(4), width: curve(9) }, sections: S, cuts, findings: F };
}

/** a Clatter form with the work's shape: its sections and their lengths, and curves that follow what was measured
    (when it gets dense, loud, noisy, wide or restless). It copies the shape over time, not the sound. */
export function formFrom(lf: LongForm): FormSpec {
  const src: [Axis, number[], boolean][] = [['density', lf.curves.attacks, false], ['level', lf.curves.level, false], ['noise', lf.curves.noisy, false], ['space', lf.curves.width, false], ['variation', lf.curves.change, false], ['grain', lf.curves.attacks, true]];
  // each measurement is stretched over its own range in this work: its quietest becomes low on the axis, its loudest high
  const ranged = src.map(([axis, c, flip]) => {
    const s = [...c].sort((a, b) => a - b);
    const lo = s[Math.floor(s.length * 0.05)] ?? 0, hi = s[Math.floor(s.length * 0.95)] ?? 1;
    const flatC = hi - lo < 0.03;
    return { axis, at: (x: number) => { const i = Math.max(0, Math.min(c.length - 1, Math.round(x * (c.length - 1)))); const v = flatC ? 0.5 : 0.15 + 0.7 * Math.max(0, Math.min(1, (c[i] - lo) / (hi - lo))); return flip ? 1 - v : v; } };
  });
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWX';
  const back = new Map<number, number>();
  for (const f of lf.findings) if (f.kind === 'recurrence') { const m = /section (\d+) .* to section (\d+)/.exec(f.text); if (m) back.set(Number(m[1]) - 1, Number(m[2]) - 1); }
  const names: string[] = [];
  let next = 0;
  lf.sections.forEach((_, i) => { const b = back.get(i); names.push(b !== undefined && names[b] ? `${names[b].replace(/′+$/, '')}′` : letters[next++ % letters.length]); });
  const sections = lf.sections.map((s, i) => {
    const sec = newSection(names[i], Math.max(2, Math.round(s.end - s.start)));
    sec.cut = i > 0 && (lf.cuts[i - 1] ?? 0) > 0.75;
    for (const r of ranged) {
      const pts: Pt[] = [];
      for (let k = 0; k <= 4; k++) { const x = k / 4; pts.push([x, r.at((s.start + (s.end - s.start) * x) / Math.max(1, lf.secs))]); }
      sec.c[r.axis] = pts;
    }
    return sec;
  });
  return { loop: false, intensity: 0.8, sections: sections.length ? sections : [newSection('A', 180)] };
}
