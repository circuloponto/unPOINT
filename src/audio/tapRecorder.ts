import { encodeWav } from '../lib/wav';
import { engine } from './engine';

const loaded = new WeakSet<AudioContext>();

/** Records whatever an audio node outputs (the deck, here) as raw float PCM. */
export class TapRecorder {
  private node: AudioWorkletNode | null = null;
  private mute: GainNode | null = null;
  private chunks: Float32Array[][] = [];
  private frames = 0;
  private from: AudioNode | null = null;
  private maxFrames = Infinity;

  /** `maxSeconds`: keep only the most recent stretch (the oldest chunks are dropped); without it, everything is kept */
  constructor(private maxSeconds?: number) {}

  async start(from: AudioNode) {
    const ctx = await engine.ensure();
    if (!loaded.has(ctx)) {
      await ctx.audioWorklet.addModule('/recorder-worklet.js');
      loaded.add(ctx);
    }
    this.chunks = [];
    this.frames = 0;
    this.from = from;
    this.maxFrames = this.maxSeconds ? Math.ceil(this.maxSeconds * ctx.sampleRate) : Infinity;
    this.node = new AudioWorkletNode(ctx, 'recorder-processor', { channelCount: 2, channelCountMode: 'explicit' });
    this.node.port.onmessage = (e: MessageEvent<Float32Array[]>) => {
      this.chunks.push(e.data);
      this.frames += e.data[0].length;
      while (this.chunks.length > 1 && this.frames - this.chunks[0][0].length >= this.maxFrames) this.frames -= this.chunks.shift()![0].length;
    };
    this.mute = ctx.createGain();
    this.mute.gain.value = 0;
    from.connect(this.node);
    this.node.connect(this.mute).connect(ctx.destination);
  }

  seconds() {
    return engine.context ? this.frames / engine.context.sampleRate : 0;
  }

  /** what has been recorded so far, without stopping */
  snapshot(): { channels: Float32Array[]; sampleRate: number; blob: Blob } | null {
    const sampleRate = engine.context?.sampleRate ?? 48000;
    const nCh = this.chunks[0]?.length ?? 0;
    if (!(nCh > 0 && this.frames > 0)) return null;
    const channels = Array.from({ length: nCh }, () => new Float32Array(this.frames));
    let o = 0;
    for (const chunk of this.chunks) {
      for (let c = 0; c < nCh; c++) channels[c].set(chunk[c], o);
      o += chunk[0].length;
    }
    return { channels, sampleRate, blob: encodeWav(channels, sampleRate) };
  }

  stop(): { channels: Float32Array[]; sampleRate: number; blob: Blob } | null {
    if (this.from && this.node) this.from.disconnect(this.node);
    this.node?.disconnect();
    this.mute?.disconnect();
    if (this.node) this.node.port.onmessage = null;
    const out = this.snapshot();
    this.chunks = [];
    this.frames = 0;
    this.node = null;
    this.mute = null;
    this.from = null;
    return out;
  }
}
