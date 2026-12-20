import { encodeWav } from '../lib/wav';
import { engine } from './engine';

export interface InputDevice {
  id: string;
  label: string;
}

/** Lists audio inputs. Labels are only filled in once mic permission has been granted. */
export async function listInputs(): Promise<InputDevice[]> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all
    .filter((d) => d.kind === 'audioinput')
    .map((d, i) => ({ id: d.deviceId, label: d.label || `input ${i + 1}` }));
}

/** Asks for mic permission once so device names become visible. */
export async function unlockInputLabels() {
  const s = await navigator.mediaDevices.getUserMedia({ audio: true });
  s.getTracks().forEach((t) => t.stop());
}

let workletReady: WeakSet<AudioContext> = new WeakSet();

/**
 * Records raw PCM (no codec, no processing) from a chosen input through an AudioWorklet.
 * Echo cancellation, noise suppression and auto gain are off so the take is the real signal.
 */
export class Recorder {
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private mute: GainNode | null = null;
  private chunks: Float32Array[][] = [];
  private frames = 0;
  private meterBuf: Float32Array<ArrayBuffer> | null = null;
  private ctx: AudioContext | null = null;

  async start(deviceId?: string) {
    const ctx = await engine.ensure();
    this.ctx = ctx;
    if (!workletReady.has(ctx)) {
      await ctx.audioWorklet.addModule('/recorder-worklet.js');
      workletReady.add(ctx);
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
      },
    });

    this.chunks = [];
    this.frames = 0;
    this.src = ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ctx, 'recorder-processor', { channelCount: 2, channelCountMode: 'explicit' });
    this.node.port.onmessage = (e: MessageEvent<Float32Array[]>) => {
      this.chunks.push(e.data);
      this.frames += e.data[0].length;
    };
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.meterBuf = new Float32Array(this.analyser.fftSize);
    // keep the worklet pulled by the graph without ever sending the mic to the speakers
    this.mute = ctx.createGain();
    this.mute.gain.value = 0;

    this.src.connect(this.node);
    this.src.connect(this.analyser);
    this.node.connect(this.mute).connect(ctx.destination);
  }

  seconds(): number {
    return this.ctx ? this.frames / this.ctx.sampleRate : 0;
  }

  /** Input peak in 0..1 for a live meter. */
  level(): number {
    if (!this.analyser || !this.meterBuf) return 0;
    this.analyser.getFloatTimeDomainData(this.meterBuf);
    let peak = 0;
    for (let i = 0; i < this.meterBuf.length; i++) peak = Math.max(peak, Math.abs(this.meterBuf[i]));
    return peak;
  }

  /** Stops and returns the take as a WAV blob, or null if nothing was captured. */
  async stop(): Promise<{ blob: Blob; sampleRate: number } | null> {
    const sampleRate = this.ctx?.sampleRate ?? 48000;
    this.src?.disconnect();
    this.node?.disconnect();
    this.mute?.disconnect();
    if (this.node) this.node.port.onmessage = null;
    this.stream?.getTracks().forEach((t) => t.stop());

    const nCh = this.chunks[0]?.length ?? 0;
    let result: { blob: Blob; sampleRate: number } | null = null;
    if (nCh > 0 && this.frames > 0) {
      const channels = Array.from({ length: nCh }, () => new Float32Array(this.frames));
      let o = 0;
      for (const chunk of this.chunks) {
        for (let c = 0; c < nCh; c++) channels[c].set(chunk[c], o);
        o += chunk[0].length;
      }
      result = { blob: encodeWav(channels, sampleRate), sampleRate };
    }

    this.chunks = [];
    this.frames = 0;
    this.stream = null;
    this.node = null;
    this.src = null;
    this.analyser = null;
    this.mute = null;
    return result;
  }
}
