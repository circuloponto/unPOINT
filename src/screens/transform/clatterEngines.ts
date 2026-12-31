/* Clatter: sound sources and engines beside the banks.
   - synthetic and resynthesised sounds, rendered into a buffer so they travel through Clatter like any recording
   - a feedback network and a drone, which run on their own (the Rack)
   - the settings of all of it, kept as one object in presets and sessions */
import { fft } from '../../lib/voice';

export const SYN_KINDS = [
  ['impulse', 'impulses: clicks and short bursts'],
  ['tone', 'tones: one oscillator, sometimes gliding'],
  ['fm', 'FM: metallic, bell-like, growling'],
  ['partials', 'partials: clusters of sine tones, each with its own life'],
  ['pulsar', 'pulsars: trains of tiny pulses that speed up or slow down'],
  ['cloud', 'grain clouds made from a bank sound'],
  ['resynth', 'resynthesis: a bank sound rebuilt from its strongest partials'],
] as const;
export type SynKind = (typeof SYN_KINDS)[number][0];

export interface EngSpec {
  syn: { on: boolean; pct: number; layer: number; kinds: Record<SynKind, boolean>; lo: number; hi: number; bright: number; db: number; textOn: boolean; text: string };
  drone: { on: boolean; hz: number; beat: number; n: number; db: number; gate: 'always' | 'with' | 'against'; pres: number; ep: number };
  fb: { on: boolean; send: number; amount: number; size: number; tone: number; jump: number; db: number; body: number };
  react: { on: boolean; thr: number; chance: number; cool: number; delay: number };
  accum: { on: boolean; need: number; burst: number; gap: number };
  live: { mon: number; body: number; fb: number; trig: boolean; thr: number };
}

export const ENG0: EngSpec = {
  syn: { on: false, pct: 25, layer: 0, kinds: { impulse: true, tone: false, fm: true, partials: true, pulsar: true, cloud: true, resynth: true }, lo: 50, hi: 1800, bright: 50, db: -6, textOn: false, text: '' },
  drone: { on: false, hz: 70, beat: 1.2, n: 3, db: -24, gate: 'against', pres: 40, ep: 12 },
  fb: { on: false, send: 30, amount: 65, size: 35, tone: 50, jump: 30, db: -12, body: 0 },
  react: { on: false, thr: -14, chance: 50, cool: 600, delay: 150 },
  accum: { on: false, need: 12, burst: 5, gap: 70 },
  live: { mon: 0, body: 60, fb: 0, trig: false, thr: -30 },
};

/** settings from a preset or session, with everything missing filled in from the defaults */
export function cleanEng(v: unknown): EngSpec {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const part = <K extends keyof EngSpec>(k: K) => ({ ...(ENG0[k] as object), ...(o[k] && typeof o[k] === 'object' ? (o[k] as object) : {}) }) as EngSpec[K];
  const syn = part('syn');
  return { syn: { ...syn, kinds: { ...ENG0.syn.kinds, ...(syn.kinds ?? {}) } }, drone: part('drone'), fb: part('fb'), react: part('react'), accum: part('accum'), live: part('live') };
}

const TAU = Math.PI * 2;
const R = Math.random;

/** one synthetic sound, mono, about `secs` long (an impulse is always short); null when it cannot be made (no source sound for a cloud or a resynthesis) */
export function renderSynth(kind: SynKind, secs: number, sr: number, hz: number, bright: number, src?: { d: Float32Array; sr: number }) {
  secs = Math.max(0.01, Math.min(12, secs));
  let n = Math.max(64, Math.floor(secs * sr));
  let out = new Float32Array(n);
  if (kind === 'impulse') {
    n = Math.max(64, Math.floor(Math.min(secs, 0.004 + R() * 0.06) * sr));
    out = new Float32Array(n);
    const tau = (0.0005 + R() * R() * 0.012) * sr;
    const tone = R() < 0.5 ? R() : 0;
    const f = Math.min(sr * 0.4, hz * (2 + R() * 6));
    const a = 0.05 + 0.95 * bright;
    let lp = 0;
    for (let i = 0; i < n; i++) {
      lp += a * (R() * 2 - 1 - lp);
      out[i] = Math.exp(-i / tau) * (lp * (1 - tone) + Math.sin((TAU * f * i) / sr) * tone);
    }
    if (R() < 0.4) { out[0] = 1; out[1] = -0.5; }
  } else if (kind === 'tone') {
    const wave = Math.floor(R() * 4);
    const att = Math.min(n / 2, (0.003 + R() * R() * 0.3) * sr);
    const decays = R() < 0.6;
    const tau = n * (0.15 + R() * 0.5);
    const vibHz = 0.5 + R() * 6;
    const vib = R() < 0.5 ? R() * 0.01 : 0;
    const glide = R() < 0.35 ? (R() * 2 - 1) * 0.7 : 0;
    const a = Math.min(1, 0.02 + bright * bright * 0.98);
    let ph = 0, lp = 0;
    for (let i = 0; i < n; i++) {
      const f = hz * Math.pow(2, (glide * i) / n) * (1 + vib * Math.sin((TAU * vibHz * i) / sr));
      ph += f / sr;
      ph -= Math.floor(ph);
      const v = wave === 0 ? Math.sin(TAU * ph) : wave === 1 ? 1 - 4 * Math.abs(ph - 0.5) : wave === 2 ? 2 * ph - 1 : ph < 0.5 ? 1 : -1;
      lp += a * (v - lp);
      out[i] = (wave === 0 ? v : lp) * Math.min(1, i / att) * (decays ? Math.exp(-i / tau) : 1);
    }
  } else if (kind === 'fm') {
    const ratio = [0.5, 1, 1.414, 2, 2.76, 3.5, 5.19, 7][Math.floor(R() * 8)];
    const i0 = 0.5 + bright * 10 * R();
    const i1 = R() * 1.5;
    const tauI = n * (0.05 + R() * 0.4);
    const tauA = n * (0.2 + R() * 0.6);
    const att = Math.min(n / 2, (0.002 + R() * R() * 0.1) * sr);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      out[i] = Math.sin(TAU * hz * t + (i1 + i0 * Math.exp(-i / tauI)) * Math.sin(TAU * hz * ratio * t)) * Math.min(1, i / att) * Math.exp(-i / tauA);
    }
  } else if (kind === 'partials') {
    const K = 5 + Math.floor(R() * 10);
    const mode = Math.floor(R() * 4);
    const stretch = 0.6 + R() * 0.9;
    const step = 0.008 + R() * 0.03;
    let cum = 1;
    for (let k = 0; k < K; k++) {
      if (k > 0) cum *= 1.04 + R() * R() * 0.8;
      const r = mode === 0 ? Math.pow(1.618034, k / 2) : mode === 1 ? Math.pow(k + 1, stretch) : mode === 2 ? 1 + k * step : cum;
      const f = hz * r;
      if (f > sr * 0.45) continue;
      const start = R() < 0.3 ? Math.floor(R() * 0.4 * n) : 0;
      const att = (0.002 + R() * 0.2) * sr;
      const dk = Math.exp(-1 / ((n * (0.1 + R() * 0.8)) / (1 + 0.15 * k)));
      let e = (0.3 + R() * 0.7) / Math.pow(k + 1, 0.6);
      const w = (TAU * f) / sr;
      const c = 2 * Math.cos(w);
      const p0 = R() * TAU;
      let s1 = Math.sin(p0 - w), s2 = Math.sin(p0 - 2 * w);
      for (let i = start; i < n; i++) {
        const s = c * s1 - s2;
        s2 = s1;
        s1 = s;
        out[i] += s * e * Math.min(1, (i - start) / att);
        e *= dk;
      }
    }
  } else if (kind === 'pulsar') {
    const r0 = 3 + R() * 40, r1 = 3 + R() * 40;
    const duty = 0.08 + R() * 0.5;
    const mask = R() * 0.3;
    const gl = R() < 0.4 ? R() * 2 - 1 : 0;
    let t = 0;
    while (t < secs) {
      const x = t / secs;
      const per = 1 / (r0 * Math.pow(r1 / r0, x));
      if (R() >= mask) {
        const f = Math.min(sr * 0.4, hz * Math.pow(2, gl * x));
        const i0 = Math.floor(t * sr);
        const m = Math.max(8, Math.floor(per * duty * sr));
        for (let j = 0; j < m && i0 + j < n; j++) out[i0 + j] += Math.sin((TAU * f * j) / sr) * (0.5 - 0.5 * Math.cos((TAU * j) / m));
      }
      t += per;
    }
  } else if (kind === 'cloud') {
    if (!src || src.d.length < 2000) return null;
    const G = Math.min(700, Math.ceil(secs * (12 + R() * 50)));
    const spread = R() * 1.2;
    const base = Math.pow(2, (R() * 2 - 1) * 0.5) * (src.sr / sr);
    const ptr = R();
    const drift = (R() * 2 - 1) * 0.6;
    const gMax = 0.03 + R() * 0.15;
    const jit = R() * 0.1;
    for (let g = 0; g < G; g++) {
      const x = R();
      const len = Math.min(n, Math.floor((0.012 + R() * (gMax - 0.012)) * sr));
      const at = Math.floor(x * (n - len));
      const rate = base * Math.pow(2, ((R() * 2 - 1) * spread) / 2);
      const room = src.d.length - len * rate - 2;
      if (room <= 0) continue;
      const pos = ((((ptr + drift * x + (R() * 2 - 1) * jit) % 1) + 1) % 1) * room;
      const amp = 0.4 + R() * 0.6;
      for (let j = 0; j < len; j++) {
        const p = pos + j * rate;
        const k = p | 0;
        const fr = p - k;
        out[at + j] += (src.d[k] * (1 - fr) + src.d[k + 1] * fr) * (0.5 - 0.5 * Math.cos((TAU * j) / len)) * amp;
      }
    }
  } else {
    // resynthesis: the strongest partials of the sound, each following its own loudness through the sound, stretched to the new length
    if (!src || src.d.length < 2048) return null;
    const N = 4096;
    const d = src.d;
    const frames = d.length <= N ? 1 : 10;
    const hop = frames > 1 ? Math.floor((d.length - N) / (frames - 1)) : 0;
    const mags: Float64Array[] = [];
    const avg = new Float64Array(N / 2);
    for (let fr = 0; fr < frames; fr++) {
      const re = new Float64Array(N);
      const im = new Float64Array(N);
      const len = Math.min(N, d.length - fr * hop);
      for (let i = 0; i < len; i++) re[i] = d[fr * hop + i] * (0.5 - 0.5 * Math.cos((TAU * i) / (len - 1)));
      fft(re, im);
      const m = new Float64Array(N / 2);
      for (let k = 0; k < N / 2; k++) { m[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]); avg[k] += m[k]; }
      mags.push(m);
    }
    const hzPer = src.sr / N;
    const lo = Math.max(2, Math.ceil(50 / hzPer)), hi = Math.min(N / 2 - 2, Math.floor(10000 / hzPer));
    const pk: number[] = [];
    for (let k = lo; k <= hi; k++) if (avg[k] > avg[k - 1] && avg[k] >= avg[k + 1]) pk.push(k);
    pk.sort((a, b) => avg[b] - avg[a]);
    const bins: number[] = [];
    for (const k of pk) { if (bins.length >= 14) break; if (bins.every((b) => Math.abs(Math.log2(b / k)) > 0.03)) bins.push(k); }
    if (bins.length < 2) return null;
    const f0 = Math.min(...bins) * hzPer;
    const warp = [1, 1, 0.5, 2, 1.5, 0][Math.floor(R() * 6)];
    for (const k of bins) {
      const fk = k * hzPer;
      const f = warp === 0 ? f0 * Math.pow(fk / f0, 1.15) : fk * warp;
      if (f > sr * 0.45 || f < 20) continue;
      const A = mags.map((m) => m[k]);
      const w = (TAU * f) / sr;
      const c = 2 * Math.cos(w);
      const p0 = R() * TAU;
      let s1 = Math.sin(p0 - w), s2 = Math.sin(p0 - 2 * w);
      for (let i = 0; i < n; i++) {
        const s = c * s1 - s2;
        s2 = s1;
        s1 = s;
        let a = A[0];
        if (frames > 1) { const pos = (i / n) * (frames - 1); const fi = Math.min(frames - 2, pos | 0); a = A[fi] + (A[fi + 1] - A[fi]) * (pos - fi); }
        out[i] += s * a;
      }
    }
  }
  let peak = 0;
  for (let i = 0; i < n; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
  if (!(peak > 1e-6)) return null;
  const edge = Math.min(Math.floor(n / 4), Math.floor(0.003 * sr));
  const g = 0.8 / peak;
  for (let i = 0; i < n; i++) out[i] *= g * (kind !== 'impulse' && i < edge ? i / edge : 1) * (n - 1 - i < edge ? (n - 1 - i) / edge : 1);
  return out;
}

/** the engines that run on their own: a feedback network that sounds can strike, and a drone of beating tones */
export class Rack {
  /** sounds sent here are heard as they are and also go into the feedback network */
  readonly send: GainNode;
  /** straight into the feedback network (not heard directly) */
  readonly fbIn: GainNode;
  /** the resonant body's output arrives here; how much of it enters the network is a setting */
  readonly coupleIn: GainNode;
  private ctx: AudioContext;
  private to: AudioNode;
  private active: () => boolean;
  private nodes: AudioNode[] = [];
  private oscs: OscillatorNode[] = [];
  private oscG: GainNode[] = [];
  private delays: DelayNode[] = [];
  private bps: BiquadFilterNode[] = [];
  private fbs: GainNode[] = [];
  private fbOut: GainNode;
  private droneG: GainNode;
  private timer: number;
  private spec: EngSpec = ENG0;
  private running = false;
  private mult = [1, 1.37, 1.93];
  private breath = 1;
  private dr = { until: 0, awake: false };
  private mic: { src: MediaStreamAudioSourceNode; mon: GainNode; body: GainNode; fb: GainNode; an: AnalyserNode } | null = null;
  private micBuf = new Float32Array(1024);

  constructor(ctx: AudioContext, to: AudioNode, active: () => boolean) {
    this.ctx = ctx;
    this.to = to;
    this.active = active;
    this.send = ctx.createGain();
    this.fbIn = ctx.createGain();
    this.coupleIn = ctx.createGain();
    this.coupleIn.gain.value = 0;
    this.send.connect(to);
    this.send.connect(this.fbIn);
    this.coupleIn.connect(this.fbIn);
    this.fbOut = ctx.createGain();
    this.fbOut.gain.value = 0;
    this.fbOut.connect(to);
    // three delay lines in a ring; each passes a band filter and a soft limit, so the loop can sustain itself without growing
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) curve[i] = Math.tanh((i / 511.5 - 1) * 3);
    const sums = [0, 1, 2].map(() => ctx.createGain());
    for (let i = 0; i < 3; i++) {
      const dl = ctx.createDelay(2);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 0.8;
      const pre = ctx.createGain();
      pre.gain.value = 1 / 3;
      const sh = ctx.createWaveShaper();
      sh.curve = curve;
      const fb = ctx.createGain();
      fb.gain.value = 0;
      this.fbIn.connect(sums[i]);
      sums[i].connect(dl).connect(bp).connect(pre).connect(sh);
      sh.connect(fb).connect(sums[(i + 1) % 3]);
      sh.connect(this.fbOut);
      this.delays.push(dl);
      this.bps.push(bp);
      this.fbs.push(fb);
      this.nodes.push(dl, bp, pre, sh, fb, sums[i]);
    }
    this.droneG = ctx.createGain();
    this.droneG.gain.value = 0;
    this.droneG.connect(to);
    for (let i = 0; i < 4; i++) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      g.gain.value = 0;
      o.connect(g).connect(this.droneG);
      o.start();
      this.oscs.push(o);
      this.oscG.push(g);
      this.nodes.push(g);
    }
    this.nodes.push(this.send, this.fbIn, this.coupleIn, this.fbOut, this.droneG);
    this.timer = window.setInterval(() => this.tick(), 100);
  }

  private tick() {
    const s = this.spec;
    const t = this.ctx.currentTime;
    // the feedback breathes: its strength wanders a little, so the network swells and dies back instead of holding one state
    this.breath = Math.max(0.72, Math.min(1.08, this.breath + (R() * 2 - 1) * 0.03));
    const g = s.fb.on ? (s.fb.amount / 100) * 1.25 * this.breath : 0;
    for (const f of this.fbs) f.gain.setTargetAtTime(g, t, 0.15);
    // the drone comes and goes in episodes, and can follow the sounds (with them, or only in their gaps)
    const d = s.drone;
    const now = performance.now();
    if (now >= this.dr.until) { this.dr.awake = R() * 100 < d.pres; this.dr.until = now + d.ep * 1000 * (0.4 + R() * 1.2); }
    const act = this.active();
    const on = d.on && this.running && this.dr.awake && (d.gate === 'always' || (d.gate === 'with' ? act : !act));
    this.droneG.gain.setTargetAtTime(on ? Math.pow(10, d.db / 20) : 0, t, on ? 1.2 : 0.5);
  }

  apply(spec: EngSpec, running: boolean) {
    this.spec = spec;
    this.running = running;
    const t = this.ctx.currentTime;
    const f = spec.fb;
    this.fbOut.gain.setTargetAtTime(f.on ? 0.35 * Math.pow(10, f.db / 20) : 0, t, 0.05);
    this.coupleIn.gain.setTargetAtTime(f.on ? f.body / 100 : 0, t, 0.05);
    this.tune(0.05);
    const d = spec.drone;
    const fr = [d.hz, d.hz + d.beat, d.hz * 1.5 - d.beat * 0.6, d.hz * 2 + d.beat * 1.7];
    for (let i = 0; i < 4; i++) {
      this.oscs[i].frequency.setTargetAtTime(Math.max(10, fr[i]), t, 0.1);
      this.oscG[i].gain.setTargetAtTime(i < d.n ? 1 / Math.max(1, d.n) : 0, t, 0.1);
    }
    if (this.mic) {
      this.mic.mon.gain.setTargetAtTime(spec.live.mon / 100, t, 0.03);
      this.mic.body.gain.setTargetAtTime(spec.live.body / 100, t, 0.03);
      this.mic.fb.gain.setTargetAtTime(spec.live.fb / 100, t, 0.03);
    }
  }

  private tune(tc: number) {
    const f = this.spec.fb;
    const t = this.ctx.currentTime;
    const base = 0.004 * Math.pow(400, f.size / 100);
    const hz = 60 * Math.pow(120, f.tone / 100);
    for (let i = 0; i < 3; i++) {
      this.delays[i].delayTime.setTargetAtTime(Math.max(0.003, Math.min(1.95, base * this.mult[i])), t, tc);
      this.bps[i].frequency.setTargetAtTime(Math.min(14000, hz * [1, 1.5, 2.2][i]), t, tc);
    }
  }

  /** a sound reorganises the network: the three delays take new lengths */
  jump() {
    this.mult = [0.5 + R() * 1.8, 0.5 + R() * 1.8, 0.5 + R() * 1.8];
    this.tune(0.08);
  }

  openMic(stream: MediaStream, bodyIn: AudioNode) {
    this.closeMic();
    const ctx = this.ctx;
    const src = ctx.createMediaStreamSource(stream);
    const mon = ctx.createGain();
    const body = ctx.createGain();
    const fb = ctx.createGain();
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    src.connect(mon).connect(this.to);
    src.connect(body).connect(bodyIn);
    src.connect(fb).connect(this.fbIn);
    src.connect(an);
    this.mic = { src, mon, body, fb, an };
    this.apply(this.spec, this.running);
  }

  closeMic() {
    const m = this.mic;
    if (!m) return;
    this.mic = null;
    for (const x of [m.src, m.mon, m.body, m.fb, m.an]) x.disconnect();
  }

  /** the live input's level now, in dB (very low when there is none) */
  micDb() {
    const m = this.mic;
    if (!m) return -120;
    const b = this.micBuf;
    m.an.getFloatTimeDomainData(b);
    let p = 0;
    for (let i = 0; i < b.length; i++) { const a = Math.abs(b[i]); if (a > p) p = a; }
    return 20 * Math.log10(Math.max(1e-6, p));
  }

  /** for an offline render: no timer, the feedback strength is set once */
  offline() {
    window.clearInterval(this.timer);
    this.tick();
  }

  stop() {
    window.clearInterval(this.timer);
    this.closeMic();
    for (const o of this.oscs) { try { o.stop(); } catch { /* already stopped */ } o.disconnect(); }
    for (const x of this.nodes) x.disconnect();
  }
}
