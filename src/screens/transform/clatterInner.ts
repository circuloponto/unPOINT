/* Clatter: change inside a sound. A sound passes a small chain of its own whose settings travel while the sound lasts:
   each stage moves one thing from one value to another (up, down, or there and back). Live nodes per voice, so it is
   not part of offline renders (DAW export, sounds sent one by one to Learning). */

export const INNER_KINDS = [
  ['lowpass', 'low-pass', 'the high end opens or closes'],
  ['highpass', 'high-pass', 'the low end is taken away or given back'],
  ['peak', 'resonance', 'a resonant peak sweeps through the sound'],
  ['comb', 'comb', 'a pitched, metallic resonance glides'],
  ['tremolo', 'tremolo', 'a pulsing that speeds up or slows down'],
  ['ring', 'ring', 'a ring modulation whose pitch glides'],
  ['drive', 'drive', 'the sound gets rougher or cleaner'],
  ['swell', 'swell', 'the level grows or sinks'],
] as const;
export type InnerKind = (typeof INNER_KINDS)[number][0];
export const INNER0: Record<InnerKind, boolean> = { lowpass: true, highpass: false, peak: false, comb: false, tremolo: false, ring: false, drive: false, swell: false };
export const cleanInner = (v: unknown): Record<InnerKind, boolean> => {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return Object.fromEntries(INNER_KINDS.map(([k]) => [k, k in o ? !!o[k] : INNER0[k]])) as Record<InnerKind, boolean>;
};

let shape: Float32Array<ArrayBuffer> | null = null;
const tanhCurve = () => {
  if (shape) return shape;
  shape = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) shape[i] = Math.tanh((i / 511.5 - 1) * 2.5);
  return shape;
};

/** builds the chain in front of `dest`. `oct`: how far things travel (1 to 7). Returns where the sound goes in, what was drawn (for the log), and a way to take it all down. */
export function makeInner(ctx: BaseAudioContext, dest: AudioNode, t0: number, dur: number, tail: number, kinds: InnerKind[], oct: number, rnd: () => number = Math.random): { input: AudioNode; names: string[]; off: () => void } {
  const end = t0 + Math.max(0.05, dur);
  const nodes: AudioNode[] = [];
  const oscs: OscillatorNode[] = [];
  const mk = <T extends AudioNode>(n: T) => { nodes.push(n); return n; };
  /** a → b over the sound: up, down, or to b and back (positive values only, so pitch-like things move evenly by ear) */
  const go = (p: AudioParam, a: number, b: number) => {
    const way = Math.min(2, Math.floor(rnd() * 3));
    const from = way === 1 ? b : a, to = way === 1 ? a : b;
    p.setValueAtTime(from, t0);
    if (way === 2) { p.exponentialRampToValueAtTime(to, t0 + dur * (0.3 + rnd() * 0.4)); p.exponentialRampToValueAtTime(from, end); }
    else p.exponentialRampToValueAtTime(to, end);
  };
  const osc = (hzA: number, hzB: number) => {
    const o = ctx.createOscillator();
    o.type = 'sine';
    go(o.frequency, hzA, hzB);
    o.start(t0);
    o.stop(end + tail + 0.2);
    oscs.push(o);
    return mk(o);
  };
  const input = mk(ctx.createGain());
  let at: AudioNode = input;
  const stage: Record<InnerKind, () => void> = {
    lowpass() { const f = mk(ctx.createBiquadFilter()); f.type = 'lowpass'; f.Q.value = 1.2; go(f.frequency, Math.max(90, 16000 / Math.pow(2, oct)), 16000); at.connect(f); at = f; },
    highpass() { const f = mk(ctx.createBiquadFilter()); f.type = 'highpass'; f.Q.value = 0.9; go(f.frequency, 40, Math.min(8000, 40 * Math.pow(2, oct + 1))); at.connect(f); at = f; },
    peak() { const f = mk(ctx.createBiquadFilter()); f.type = 'peaking'; f.Q.value = 3.5; f.gain.value = 14; go(f.frequency, 150, Math.min(12000, 150 * Math.pow(2, oct))); const g = mk(ctx.createGain()); g.gain.value = 0.6; at.connect(f); f.connect(g); at = g; },
    comb() {
      const d = mk(ctx.createDelay(0.05));
      const fb = mk(ctx.createGain());
      const wet = mk(ctx.createGain());
      const sum = mk(ctx.createGain());
      fb.gain.value = 0.72;
      wet.gain.value = 0.55;
      sum.gain.value = 0.75;
      go(d.delayTime, 1 / 70, Math.max(0.0004, 1 / (70 * Math.pow(2, oct))));
      at.connect(sum); at.connect(d); d.connect(fb); fb.connect(d); d.connect(wet); wet.connect(sum);
      at = sum;
    },
    tremolo() {
      const g = mk(ctx.createGain());
      const depth = mk(ctx.createGain());
      g.gain.value = 0.6;
      depth.gain.value = 0.4;
      osc(0.8, Math.min(40, 0.8 * Math.pow(2, oct))).connect(depth);
      depth.connect(g.gain);
      at.connect(g); at = g;
    },
    ring() {
      const dry = mk(ctx.createGain());
      const rg = mk(ctx.createGain());
      const sum = mk(ctx.createGain());
      dry.gain.value = 0.5;
      rg.gain.value = 0;
      osc(30, Math.min(3000, 30 * Math.pow(2, oct))).connect(rg.gain);
      at.connect(dry); at.connect(rg); dry.connect(sum); rg.connect(sum);
      at = sum;
    },
    drive() {
      const pre = mk(ctx.createGain());
      const ws = mk(ctx.createWaveShaper());
      const post = mk(ctx.createGain());
      ws.curve = tanhCurve();
      const top = 1 + oct * 3;
      // the same draw for both would be needed to keep the level exactly; a fixed trim keeps it near
      go(pre.gain, 1, top);
      post.gain.value = 1 / Math.pow(top, 0.35);
      at.connect(pre); pre.connect(ws); ws.connect(post); at = post;
    },
    swell() { const g = mk(ctx.createGain()); go(g.gain, Math.max(0.03, 1 / Math.pow(2, oct)), 1); at.connect(g); at = g; },
  };
  for (const k of kinds) stage[k]();
  at.connect(dest);
  const names = kinds.map((k) => INNER_KINDS.find((x) => x[0] === k)![1]);
  return { input, names, off: () => { for (const o of oscs) { try { o.stop(); } catch { /* already stopped */ } } for (const n of nodes) n.disconnect(); } };
}
