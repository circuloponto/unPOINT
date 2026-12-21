import type { ExtPlayer } from './engine';
import { engine } from './engine';

/** One revolution of the platter = 1.8 s of sound at 1x (33 1/3 rpm). */
export const SECONDS_PER_REV = 1.8;

/** Bump when public/scrub-worklet.js changes, so browsers never run a stale cached copy. */
const WORKLET_VERSION = 4;
const loaded = new WeakSet<AudioContext>();

/**
 * The scrub deck: a platter-style player running in an AudioWorklet.
 * It plugs into the transport (engine.attach) while the Transform screen is open.
 */
export class ScrubDeck implements ExtPlayer {
  private node: AudioWorkletNode | null = null;
  private dur = 0;
  private pos = 0;
  private vel = 0;
  private playing = false;
  private motor = 1; // effective motor speed = baseMotor * rate
  private baseMotor = 1;
  private rate = 1;
  private inertia = 0.6;
  private watchdog = 0;
  private lastHeldSpeed = 0;
  private lastHeldAt = 0;
  private held = false;
  private sustain = false;
  private looping = false;
  private workletVersion = 0;

  /** Where the deck's output can be tapped (for recording gestures). */
  get output(): AudioNode | null {
    return this.node;
  }

  async init() {
    const ctx = await engine.ensure();
    if (!loaded.has(ctx)) {
      await ctx.audioWorklet.addModule(`/scrub-worklet.js?v=${WORKLET_VERSION}`);
      loaded.add(ctx);
    }
    if (this.node) return;
    const node = new AudioWorkletNode(ctx, 'scrub-processor', { outputChannelCount: [2] });
    node.port.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.type === 'ready') {
        this.workletVersion = m.version;
      } else if (m.type === 'state') {
        this.pos = m.pos;
        this.vel = m.vel;
        this.playing = m.playing;
      } else if (m.type === 'ended') {
        this.playing = false;
      }
    };
    node.connect(engine.input!);
    this.node = node;
    this.send({ type: 'set', playing: false, motor: this.motor, inertia: this.inertia });
  }

  private send(msg: object) {
    this.node?.port.postMessage(msg);
  }

  /** Copies the sound into the worklet. */
  load(buffer: AudioBuffer | null) {
    this.dur = buffer?.duration ?? 0;
    this.pos = 0;
    this.vel = 0;
    this.playing = false;
    if (!buffer) {
      this.send({ type: 'load', channels: [], sampleRate: 48000 });
      return;
    }
    const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) =>
      buffer.getChannelData(c).slice(),
    );
    this.send({ type: 'load', channels, sampleRate: buffer.sampleRate });
    this.send({ type: 'set', playing: false, loop: this.looping });
  }

  dispose() {
    window.clearInterval(this.watchdog);
    this.node?.disconnect();
    this.node = null;
  }

  // ---- ExtPlayer ----
  play() {
    this.playing = true;
    if (this.pos >= this.dur - 0.01 && this.motor > 0) this.seek(0);
    if (this.pos <= 0.01 && this.motor < 0) this.seek(this.dur - 0.01);
    this.send({ type: 'set', playing: true });
  }
  pause() {
    this.playing = false;
    this.send({ type: 'set', playing: false });
  }
  isPlaying() {
    return this.playing;
  }
  position() {
    return this.pos;
  }
  duration() {
    return this.dur;
  }
  seek(t: number) {
    this.pos = Math.min(Math.max(0, t), this.dur);
    this.send({ type: 'seek', t: this.pos });
  }
  info() {
    return `SPEED ${this.vel >= 0 ? '' : '−'}${Math.abs(this.vel).toFixed(2)}×`;
  }

  // ---- deck controls ----
  speed() {
    return this.vel;
  }
  /** The deck's own speed slider (without the chain's live Varispeed). */
  baseSpeed() {
    return this.baseMotor;
  }
  /** The motor speed set by the deck's own slider. */
  setMotor(v: number) {
    this.baseMotor = v;
    this.pushMotor();
  }
  /** A live speed multiplier from the chain (a trailing Varispeed). Changes glide with the platter's inertia. */
  setRate(r: number) {
    this.rate = r;
    this.pushMotor();
  }
  private pushMotor() {
    this.motor = Math.max(-16, Math.min(16, this.baseMotor * this.rate));
    this.send({ type: 'set', motor: this.motor });
  }
  setInertia(v: number) {
    this.inertia = v;
    this.send({ type: 'set', inertia: v });
  }
  setLoop(on: boolean) {
    this.looping = on;
    this.send({ type: 'set', loop: on });
  }
  isLooping() {
    return this.looping;
  }
  /** Seam crossfade of the loop, in seconds. */
  setLoopFade(sec: number) {
    this.send({ type: 'set', loopFade: sec });
  }
  /** Loop region in seconds (null = loop the whole sound). Used while Loop is on. */
  setRegion(r: { start: number; end: number } | null) {
    this.send({ type: 'set', loopStart: r ? r.start : 0, loopEnd: r ? r.end : 0 });
  }
  /**
   * Replace the sound without interrupting playback. The worklet keeps the platter's speed and
   * play state, puts the playhead at the same proportional place in the new sound, and crossfades.
   */
  swap(buffer: AudioBuffer | null) {
    if (!buffer || this.dur <= 0) {
      this.load(buffer);
      return;
    }
    const frac = this.pos / this.dur;
    if (this.workletVersion < WORKLET_VERSION) {
      // an older worklet is running: fall back to reload-and-resume (restarts the speed ramp, but plays)
      const wasPlaying = this.playing;
      this.load(buffer);
      this.seek(frac * this.dur);
      if (wasPlaying) this.play();
      return;
    }
    const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) =>
      buffer.getChannelData(c).slice(),
    );
    this.dur = buffer.duration;
    this.pos = frac * this.dur;
    this.send({ type: 'swap', channels, sampleRate: buffer.sampleRate });
  }


  /** A hand (mouse or wheel) takes hold of the platter and drives it at `speed` (1 = normal). */
  hold(speed: number, sustain = false) {
    this.held = true;
    this.sustain = sustain;
    this.lastHeldSpeed = speed;
    this.lastHeldAt = performance.now();
    this.send({ type: 'set', held: true, heldSpeed: speed });
    // if the hand stops moving, no more events arrive: the platter must stop with it
    if (!this.watchdog && !sustain) {
      this.watchdog = window.setInterval(() => {
        if (this.held && !this.sustain && performance.now() - this.lastHeldAt > 70 && this.lastHeldSpeed !== 0) {
          this.lastHeldSpeed = 0;
          this.send({ type: 'set', heldSpeed: 0 });
        }
      }, 30);
    }
  }
  release() {
    this.held = false;
    window.clearInterval(this.watchdog);
    this.watchdog = 0;
    this.send({ type: 'set', held: false, heldSpeed: 0 });
  }
}

export const deck = new ScrubDeck();
