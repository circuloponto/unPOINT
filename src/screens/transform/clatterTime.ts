/* Clatter: duration character and continuity. Pure helpers, no audio. */

/** the three duration regions, in milliseconds of source */
export const DUR_REGIONS = [
  ['frag', 'Fragment', 20, 600],
  ['gest', 'Gesture', 600, 3000],
  ['dev', 'Development', 3000, 20000],
] as const;

export interface DurChar {
  /** shares of the three regions (any scale: they are normalised) */
  frag: number;
  gest: number;
  dev: number;
  /** 0..100: how much of each region is used (100 = all of it) */
  spread: number;
  /** -100..100: towards the short end or the long end of each region */
  bias: number;
}

/** the regions that can be drawn: a share above zero, and some room left inside the limits */
function open(d: DurChar, minMs: number, maxMs: number) {
  const out: { w: number; a: number; b: number }[] = [];
  for (const [key, , lo, hi] of DUR_REGIONS) {
    const w = Math.max(0, d[key]);
    const a = Math.max(lo, minMs);
    const b = Math.min(hi, maxMs);
    if (w > 0 && b >= a) out.push({ w, a, b });
  }
  return out;
}

/** a place 0..1 inside a region, from a random 0..1: bias leans it, spread narrows it around the leaned centre */
function place(u: number, d: DurChar) {
  const k = Math.pow(2, -Math.max(-100, Math.min(100, d.bias)) / 50);
  const c = Math.pow(0.5, k);
  return c + (Math.pow(u, k) - c) * (Math.max(0, Math.min(100, d.spread)) / 100);
}

/** one source duration in ms; null when no region fits inside the limits (the caller then draws the old way) */
export function drawSpanMs(d: DurChar, minMs: number, maxMs: number, r: () => number): number | null {
  const regs = open(d, minMs, maxMs);
  if (!regs.length) return null;
  let pick = r() * regs.reduce((s, g) => s + g.w, 0);
  let g = regs[regs.length - 1];
  for (const x of regs) { if (pick < x.w) { g = x; break; } pick -= x.w; }
  // durations are spread evenly by ratio, not by milliseconds: 20 to 40 ms counts as much as 300 to 600 ms
  return g.a * Math.pow(g.b / Math.max(1e-6, g.a), place(r(), d));
}

/** the average source duration in ms the settings give (for the overlap estimate) */
export function meanSpanMs(d: DurChar | null, minMs: number, maxMs: number): number {
  const regs = d ? open(d, minMs, maxMs) : [];
  if (!d || !regs.length) return (minMs + maxMs) / 2;
  const sum = regs.reduce((s, g) => s + g.w, 0);
  let m = 0;
  for (const g of regs) {
    let acc = 0;
    for (let i = 0; i < 32; i++) acc += g.a * Math.pow(g.b / Math.max(1e-6, g.a), place((i + 0.5) / 32, d));
    m += (g.w / sum) * (acc / 32);
  }
  return m;
}

/** the name of a continuity amount */
export function continuityName(v: number): string {
  if (v < 13) return 'Replace';
  if (v < 38) return 'Separate';
  if (v < 63) return 'Interlock';
  if (v < 88) return 'Sustain';
  return 'Continuous';
}

/** what a continuity amount does, in one line */
export function continuityText(v: number): string {
  if (v < 50) return `each new sound fades the ones before it out over ${fadeOfRelease(v) < 1 ? `${Math.round(fadeOfRelease(v) * 1000)} ms` : `${fadeOfRelease(v).toFixed(1)} s`}`;
  if (v === 50) return 'sounds play their own length; new ones enter over them';
  return `sounds play their own length with longer fades, and a new one enters when the field is about to fall silent (${v >= 100 ? 'at once' : `at most every ${((1 - (v - 50) / 50) * 2).toFixed(1)} s`})`;
}

/** below 50: how long the older sounds take to fade when a new one enters (30 ms at 0, about 350 ms at 25, 4 s near 50) */
export function fadeOfRelease(v: number): number {
  return 0.03 * Math.pow(4 / 0.03, Math.max(0, Math.min(50, v)) / 50);
}
