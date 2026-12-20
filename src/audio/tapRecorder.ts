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

  async start(from: AudioNode) {
    const ctx = await engine.ensure();
    if (!loaded.has(ctx)) {
      await ctx.audioWorklet.addModule('/recorder-worklet.js');
      loaded.add(ctx);
    }
    this.chunks = [];
    this.frames = 0;
    this.from = from;
    this.node = new AudioWorkletNode(ctx, 'recorder-processor', { channelCount: 2, channelCountMode: 'explicit' });
    this.node.port.onmessage = (e: MessageEvent<Float32Array[]>) => {
      this.chunks.push(e.data);
      this.frames += e.data[0].length;
    };
    this.mute = ctx.createGain();
    this.mute.gain.value = 0;
    from.connect(this.node);
    this.node.connect(this.mute).connect(ctx.destination);
  }

  seconds() {
    return engine.context ? this.frames / engine.context.sampleRate : 0;
  }

  stop(): { channels: Float32Array[]; sampleRate: number; blob: Blob } | null {
    const sampleRate = engine.context?.sampleRate ?? 48000;
    if (this.from && this.node) this.from.disconnect(this.node);
    this.node?.disconnect();
    this.mute?.disconnect();
    if (this.node) this.node.port.onmessage = null;
    const nCh = this.chunks[0]?.length ?? 0;
    let out: { channels: Float32Array[]; sampleRate: number; blob: Blob } | null = null;
    if (nCh > 0 && this.frames > 0) {
      const channels = Array.from({ length: nCh }, () => new Float32Array(this.frames));
      let o = 0;
      for (const chunk of this.chunks) {
        for (let c = 0; c < nCh; c++) channels[c].set(chunk[c], o);
        o += chunk[0].length;
      }
      out = { channels, sampleRate, blob: encodeWav(channels, sampleRate) };
    }
    this.chunks = [];
    this.frames = 0;
    this.node = null;
    this.mute = null;
    this.from = null;
    return out;
  }
}
