/**
 * Slow reading: a triggered sound is not played once but read slowly, with overlapping grains, so it lasts much
 * longer (×0.08: a 1 s portion takes about 12 s). Several readings can sound at once. Each keeps one identity for
 * its whole length: the sound's own transposition, one effect chain shared by all its grains, its reverb amount,
 * and a position in stereo that drifts slowly. Grains are scheduled on the audio clock with 200 ms of lookahead.
 */
import { GRAIN, XFADE, cross, grainLimit, grainStart, hann, newWalk, nextHop, walk } from '../../lib/reader';
import type { ReadHead, ReadState, Walk } from '../../lib/reader';
import { binPos, makeHrtf } from '../../lib/binaural';
import type { Item } from './Clatter';
import type { FxNode, FxSpec, Plan } from './Clatter';

const LOOKAHEAD = 0.2;
/** the grains overlap about four times: this keeps a reading about as loud as the sound played once */
const COMP = 0.55;
const WIN = hann(64);

interface Reading {
  id: number;
  plan: Plan;
  head: ReadHead;
  walk: Walk;
  /** this reading drops in pitch like slowed tape (its pitch follows how fast it moves); otherwise it keeps the file's own pitch */
  drop: boolean;
  /** how fast the head moved lately (file seconds per second) */
  vel: number;
  rate: number;
  /** its own slow drift of playback speed: two sines (Hz, phase) */
  wf: [number, number, number, number];
  start: number;
  next: number;
  lastT: number;
  input: GainNode;
  env: GainNode;
  pan: StereoPannerNode | PannerNode;
  nodes: AudioNode[];
  oscs: OscillatorNode[];
  /** real seconds the whole reading takes, and the fade at each end */
  fade: number;
  fadingOut: boolean;
  panNext: number;
  onEnd: () => void;
}

export interface ReadingInfo { id: number; item: Plan['item']; name: string; pos: number; from: number; to: number; state: ReadState; point: number | null; waited: number }
/** a crossing: which file, which point, how long it waited, and whether a tip or the longest wait released it */
export interface Crossing { file: string; point: number; waited: number; by: 'tip' | 'time' }

export class SlowReader {
  private list: Reading[] = [];
  private timer = 0;
  private n = 0;

  constructor(
    private ctx: AudioContext,
    private opts: {
      speed: () => number; width: () => number; buildFx: (ctx: BaseAudioContext, f: FxSpec, when: number) => FxNode; rnd: () => number;
      /** crossing speed and longest wait (s, Infinity = never) */
      cross: () => number; maxWait: () => number;
      /** the points in force in a file (null while being found) */
      points: (item: Item) => { t: number; s: number }[] | null;
      onCross: (c: Crossing) => void;
      /** the share of readings that drop in pitch, 0..100 */
      dropPct: () => number;
      /** how far the playback speed wanders, in cents (0 = steady) */
      wander?: () => number;
    },
  ) {}

  get count() { return this.list.length; }
  info(): ReadingInfo[] { return this.list.map((r) => ({ id: r.id, item: r.plan.item, name: r.plan.item.name, pos: r.head.pos, from: r.plan.sliced ? r.plan.off : 0, to: r.head.dur, state: r.walk.state, point: r.walk.point?.t ?? null, waited: r.walk.waited })); }

  /** how many readings wait at an edge, and the longest wait so far (s) */
  waiting() {
    let n = 0, longest = 0;
    for (const r of this.list) if (r.walk.state === 'edge') { n++; longest = Math.max(longest, r.walk.waited); }
    return { n, longest };
  }

  /** a tip: every reading waiting at an edge crosses */
  release(): number {
    let n = 0;
    for (const r of this.list) {
      const p = r.walk.point, waited = r.walk.waited;
      if (p && cross(r.walk)) { n++; this.opts.onCross({ file: r.plan.item.name, point: p.t, waited, by: 'tip' }); }
    }
    return n;
  }

  /** starts reading the plan's portion of its sound at `when`, into `dry` and the reverb send `wet` */
  add(plan: Plan, when: number, dry: AudioNode, wet: AudioNode, onEnd: () => void) {
    const ctx = this.ctx;
    const buf = plan.item.buf;
    const from = plan.sliced ? plan.off : 0;
    const to = plan.sliced ? Math.min(buf.duration, plan.off + plan.span) : buf.duration;
    const realLen = (to - from) / Math.max(0.001, this.opts.speed());
    const input = ctx.createGain();
    const chain = plan.fx.map((f) => this.opts.buildFx(ctx, f, when));
    let node: AudioNode = input;
    for (const f of chain) { node.connect(f.input); node = f.output; }
    const env = ctx.createGain();
    const fade = Math.min(XFADE, realLen / 4);
    env.gain.value = 0; // silent until its fade starts (a gain is 1 before its first scheduled value: the first sample could click)
    env.gain.setValueAtTime(0, when);
    env.gain.linearRampToValueAtTime(plan.level * COMP, when + Math.max(0.01, fade));
    node.connect(env);
    // binaural: the reading sits around the head where its sound was placed
    let pan: StereoPannerNode | PannerNode;
    if (plan.bin) {
      const hr = makeHrtf(ctx);
      const q = binPos(plan.bin, plan.curve[0] ?? 0, 0);
      hr.positionX.value = q[0];
      hr.positionY.value = q[1];
      hr.positionZ.value = q[2];
      pan = hr;
    } else {
      const st = ctx.createStereoPanner();
      st.pan.setValueAtTime(plan.curve[0] ?? 0, when);
      pan = st;
    }
    const dg = ctx.createGain();
    dg.gain.value = 1 - plan.wet * 0.5;
    const send = ctx.createGain();
    send.gain.value = plan.wet;
    env.connect(pan);
    pan.connect(dg).connect(dry);
    pan.connect(send).connect(wet);
    this.list.push({
      id: ++this.n, plan, head: { pos: from, dur: to }, walk: newWalk(from), drop: this.opts.rnd() * 100 < this.opts.dropPct(), vel: this.opts.speed(), rate: 1, wf: [0.05 + this.opts.rnd() * 0.2, 0.3 + this.opts.rnd() * 0.7, this.opts.rnd() * 6.283, this.opts.rnd() * 6.283], start: when, next: when, lastT: when,
      input, env, pan, nodes: [input, env, pan, dg, send, ...chain.flatMap((f) => f.nodes)], oscs: chain.flatMap((f) => f.osc),
      fade, fadingOut: false, panNext: when + 4 + 16 * this.opts.rnd(), onEnd,
    });
    this.run();
  }

  private run() {
    if (this.timer) return;
    this.timer = window.setInterval(() => this.tick(), 25);
    this.tick();
  }

  /** stops scheduling; the readings keep their place */
  pause() {
    window.clearInterval(this.timer);
    this.timer = 0;
  }
  /** goes on from where each reading was */
  resume() {
    const t = this.ctx.currentTime + 0.05;
    for (const r of this.list) { r.next = t; r.lastT = t; }
    if (this.list.length) this.run();
  }

  /** silences every reading at once */
  stop() {
    this.pause();
    const t = this.ctx.currentTime;
    for (const r of this.list) this.end(r, t, 0.02);
    this.list = [];
  }

  private end(r: Reading, t: number, tau: number) {
    r.env.gain.cancelScheduledValues(t);
    r.env.gain.setTargetAtTime(0, t, tau);
    r.oscs.forEach((o) => { try { o.stop(t + tau * 8 + 0.3); } catch { /* not started */ } });
    window.setTimeout(() => r.nodes.forEach((n) => n.disconnect()), (tau * 8 + r.plan.tail + 0.5) * 1000);
    r.onEnd();
  }

  private tick() {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const speed = this.opts.speed();
    for (const r of [...this.list]) {
      if (r.next < now) { r.next = now + 0.01; r.lastT = r.next; }
      while (r.next < now + LOOKAHEAD) {
        const t = r.next;
        const wp = r.walk.point, waited = r.walk.waited;
        const p0 = r.head.pos;
        const byTime = walk(r.head, r.walk, t - r.lastT, { speed, cross: this.opts.cross(), maxWait: this.opts.maxWait() }, this.opts.points(r.plan.item), this.opts.rnd);
        if (byTime && wp) this.opts.onCross({ file: r.plan.item.name, point: wp.t, waited, by: 'time' });
        const done = r.walk.state === 'travel' && r.head.pos >= r.head.dur - 1e-6;
        if (t - r.lastT > 1e-4) r.vel += (Math.abs(r.head.pos - p0) / (t - r.lastT) - r.vel) * 0.3;
        r.lastT = t;
        // the end draws near: fade out over the same time it faded in
        const left = (r.head.dur - r.head.pos) / Math.max(0.001, speed);
        if (!r.fadingOut && left <= r.fade) {
          r.fadingOut = true;
          r.env.gain.cancelScheduledValues(t);
          r.env.gain.setValueAtTime(r.env.gain.value, t);
          r.env.gain.linearRampToValueAtTime(0, t + Math.max(0.05, left));
        }
        if (done) {
          this.list = this.list.filter((x) => x !== r);
          this.end(r, t, 0.05);
          break;
        }
        this.grain(r, t);
        r.next = t + nextHop(this.opts.rnd);
      }
      // the position in stereo drifts slowly, a new direction every 20 s or so
      if (now > r.panNext) {
        const w = this.opts.width() / 100;
        const c = (this.opts.rnd() * 2 - 1) * w;
        if (r.pan instanceof PannerNode) {
          // binaural: it drifts to a new place around the head (anywhere, unless its sound stays in front)
          const bin = r.plan.bin ?? {};
          const front = (bin.path ?? (bin.back ? 'back' : 'front')) === 'front';
          const q = binPos(front ? bin : { path: this.opts.rnd() < 0.5 ? 'back' : 'front', elev: this.opts.rnd() * 0.6 - 0.2 }, c, 0);
          r.pan.positionX.setTargetAtTime(q[0], now, 7);
          r.pan.positionY.setTargetAtTime(q[1], now, 7);
          r.pan.positionZ.setTargetAtTime(q[2], now, 7);
        } else r.pan.pan.setTargetAtTime(c, now, 7);
        r.panNext = now + 18 + 12 * this.opts.rnd();
      }
    }
    if (!this.list.length) this.pause();
  }

  private grain(r: Reading, t: number) {
    const ctx = this.ctx;
    // a dropping reading plays as fast as it moves, so its pitch falls with the speed (and further while it slows and waits)
    const base = r.drop ? Math.max(0.02, Math.min(1, r.vel)) : r.rate;
    // the playback speed wanders a little, slowly, around where it is
    const depth = this.opts.wander?.() ?? 0;
    const u = t - r.start;
    const rate = depth > 0 ? base * Math.pow(2, (depth * (0.7 * Math.sin(6.283 * r.wf[0] * u + r.wf[2]) + 0.3 * Math.sin(6.283 * r.wf[1] * u + r.wf[3]))) / 1200) : base;
    const span = GRAIN * rate;
    const s = ctx.createBufferSource();
    s.buffer = r.plan.item.buf;
    s.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = 0;
    g.gain.setValueCurveAtTime(WIN, t, GRAIN);
    s.connect(g).connect(r.input);
    s.start(t, grainStart({ pos: r.head.pos, dur: r.plan.item.buf.duration }, span, this.opts.rnd, grainLimit(r.walk), r.drop ? 0.04 * rate : undefined), span);
    s.onended = () => { s.disconnect(); g.disconnect(); };
  }
}
