/**
 * Audio engine. The UI never touches Web Audio directly; it goes through here.
 *
 * Signal path:  buffer source -> master gain -> limiter -> soft ceiling -> analyser -> destination
 *
 * The limiter is a safety net for the composer's hearing (Merzbow-level output is expected).
 * Heavy DSP will live in AudioWorklets and WebAssembly modules added in later phases.
 */

const HOT_DB = -3; // peak level above which the loudness warning lights up

/** Something other than the buffer player that owns the transport (e.g. the scrub deck). */
export interface ExtPlayer {
  play(): void;
  pause(): void;
  isPlaying(): boolean;
  position(): number;
  duration(): number;
  seek(t: number): void;
  info?(): string;
  setLoop?(on: boolean): void;
  isLooping?(): boolean;
}

class Engine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private ceiling: WaveShaperNode | null = null;
  private analyser: AnalyserNode | null = null;
  private meterBuf: Float32Array<ArrayBuffer> | null = null;

  // loaded sound
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;

  // transport
  private playing = false;
  private startedAt = 0; // ctx time when the source started
  private offset = 0; // transport position at that moment (seconds)
  private loopRegion: { start: number; end: number } | null = null;
  private looping = false;
  private ext: ExtPlayer | null = null;

  /** Must be called from a user gesture the first time (browser autoplay rules). */
  async ensure(): Promise<AudioContext> {
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      const master = ctx.createGain();
      master.gain.value = 0.9;

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.12;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;

      // the limiter needs a moment to react, so fast peaks pass it and would be cut hard at the output (a crackle).
      // A soft ceiling after it: untouched below 0.8, then rounded off so nothing goes past 0.99.
      // (a shaper only reads -1..1, so the signal is halved going in: the curve covers -2..2)
      const half = ctx.createGain();
      half.gain.value = 0.5;
      const ceiling = ctx.createWaveShaper();
      const N = 8193;
      const curve = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const v = (i / (N - 1)) * 4 - 2;
        const a = Math.abs(v);
        curve[i] = a <= 0.8 ? v : Math.sign(v) * (0.8 + 0.19 * Math.tanh((a - 0.8) / 0.19));
      }
      ceiling.curve = curve;

      master.connect(limiter).connect(half).connect(ceiling).connect(analyser).connect(ctx.destination);

      this.ctx = ctx;
      this.masterGain = master;
      this.limiter = limiter;
      this.ceiling = ceiling;
      this.analyser = analyser;
      this.meterBuf = new Float32Array(analyser.fftSize);
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    return this.ctx;
  }

  /** What reaches the speakers (after master gain and limiter): the thing to record to capture what is heard. */
  get heard(): AudioNode | null {
    return this.ceiling;
  }

  get input(): AudioNode | null {
    return this.masterGain;
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  // ---------- loaded sound ----------

  /** Make a buffer the current transport material. Stops playback and rewinds. */
  load(buffer: AudioBuffer | null, loopRegion: { start: number; end: number } | null = null) {
    this.killSource();
    this.playing = false;
    this.buffer = buffer;
    this.offset = 0;
    this.loopRegion = loopRegion;
  }

  duration(): number {
    return this.ext ? this.ext.duration() : (this.buffer?.duration ?? 0);
  }

  /** Hand the transport to another player (or back with null). Buffer playback pauses. */
  attach(p: ExtPlayer | null) {
    this.pause();
    this.ext?.pause();
    this.ext = p;
  }

  /** Short status text from an attached player, e.g. "SPEED -0.42×". */
  info(): string {
    return this.ext?.info?.() ?? '';
  }

  // ---------- transport ----------

  async play() {
    const ctx = await this.ensure();
    if (this.ext) return this.ext.play();
    if (this.playing || !this.buffer) return;
    // restart from the top if we parked at the end
    if (this.offset >= this.buffer.duration - 0.001) this.offset = 0;
    this.playing = true;
    this.startSource(ctx);
  }

  pause() {
    if (this.ext) return this.ext.pause();
    if (!this.playing) return;
    this.offset = this.position();
    this.playing = false;
    this.killSource();
  }

  stop() {
    this.killSource();
    this.playing = false;
    this.offset = this.looping && this.loopRegion ? this.loopRegion.start : 0;
  }

  seek(seconds: number) {
    if (this.ext) return this.ext.seek(seconds);
    this.offset = Math.min(Math.max(0, seconds), this.duration());
    if (this.playing && this.ctx) {
      this.killSource();
      this.startSource(this.ctx);
    }
  }

  isPlaying() {
    if (this.ext) return this.ext.isPlaying();
    // playback ends by itself when a non-looping source reaches the end
    if (this.playing) this.position();
    return this.playing;
  }

  setLoop(on: boolean, region?: { start: number; end: number } | null) {
    if (this.ext) {
      this.ext.setLoop?.(on);
      return;
    }
    // re-anchor the clock so wrapping maths stay consistent when loop state changes mid-play
    const wasPlaying = this.playing;
    if (wasPlaying) this.offset = this.position();
    this.looping = on;
    if (region !== undefined) this.loopRegion = region;
    if (wasPlaying && this.ctx) {
      this.killSource();
      this.startSource(this.ctx);
    }
  }

  /** Change the loop region without restarting playback (used while dragging region edges). */
  setRegion(region: { start: number; end: number } | null) {
    if (this.ext) return;
    this.loopRegion = region;
    if (this.playing && this.looping && this.ctx) {
      const r = this.activeRegion();
      const pos = this.position();
      if (pos < r.start || pos >= r.end) {
        // playhead is outside the new region: jump in, otherwise the source would run on and stop
        this.killSource();
        this.offset = r.start;
        this.startSource(this.ctx);
      } else if (this.source) {
        this.source.loopStart = r.start;
        this.source.loopEnd = r.end;
      }
    }
  }

  isLooping() {
    return this.ext ? (this.ext.isLooping?.() ?? false) : this.looping;
  }

  /** Transport position in seconds. */
  position(): number {
    if (this.ext) return this.ext.position();
    if (!this.playing || !this.ctx || !this.buffer) return this.offset;
    let t = this.offset + (this.ctx.currentTime - this.startedAt);
    const r = this.activeRegion();
    if (this.looping) {
      if (t >= r.end) {
        const len = r.end - r.start;
        t = r.start + ((t - r.start) % len);
      }
    } else if (t >= this.buffer.duration) {
      this.killSource();
      this.playing = false;
      this.offset = 0;
      return 0;
    }
    return t;
  }

  private activeRegion() {
    const d = this.buffer?.duration ?? 0;
    const r = this.loopRegion;
    return r && r.end > r.start ? r : { start: 0, end: d };
  }

  private startSource(ctx: AudioContext) {
    if (!this.buffer || !this.masterGain) return;
    if (this.looping && this.loopRegion) {
      const r = this.activeRegion();
      if (this.offset < r.start || this.offset >= r.end) this.offset = r.start;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    if (this.looping) {
      const r = this.activeRegion();
      src.loop = true;
      src.loopStart = r.start;
      src.loopEnd = r.end;
    }
    src.connect(this.masterGain);
    this.startedAt = ctx.currentTime;
    src.start(0, this.offset);
    this.source = src;
  }

  private killSource() {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        /* already stopped */
      }
      this.source.disconnect();
      this.source = null;
    }
  }

  // ---------- master ----------

  setMasterGain(g: number) {
    if (this.masterGain && this.ctx) this.masterGain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.01);
  }

  /** Current peak level of the output in dBFS (-Infinity when silent or not started). */
  peakDb(): number {
    if (!this.analyser || !this.meterBuf) return -Infinity;
    this.analyser.getFloatTimeDomainData(this.meterBuf);
    let peak = 0;
    for (let i = 0; i < this.meterBuf.length; i++) {
      const a = Math.abs(this.meterBuf[i]);
      if (a > peak) peak = a;
    }
    return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
  }

  /** How many dB the limiter is currently pulling down (0 or negative). */
  limiterReductionDb(): number {
    return this.limiter ? this.limiter.reduction : 0;
  }

  isHot(): boolean {
    return this.peakDb() > HOT_DB;
  }
}

export const engine = new Engine();
