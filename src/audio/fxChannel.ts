/**
 * FX channels: every instrument sends its sound into a channel of its own instead of straight to the output. A channel holds
 * a chain of the app's effects (the same modules as the Transform chain, rendered by the same renderChain), and runs it two ways:
 *
 * - live, in blocks: what the instrument plays is cut into blocks of a few seconds (each overlapping the last by 50 ms), every
 *   block is rendered through the chain in a worker, and the results are played back in order with crossfades. You hear the
 *   processed sound a few seconds late. Effects that work over a whole sound (reverse, stretch, grains) act on each block.
 * - on a recording: the dry take is rendered through the chain as one whole sound, exactly as Transform would, and saved.
 *
 * Off, live off, or an empty chain: the sound passes straight through. State is kept per channel in localStorage.
 */
import { renderChain } from '../dsp/render';
import { moduleById, defaultParams } from '../dsp/modules';
import type { Audio, ModuleInstance } from '../dsp/types';
import { addRendered } from '../lib/ingest';
import { useApp } from '../state/store';
import { engine } from './engine';

export interface FxState { on: boolean; live: boolean; block: number; mix: number; chain: ModuleInstance[] }
const KEY = (id: string) => `unpoint.fx.${id}`;
const X = 0.05; // crossfade between blocks, seconds
const R = 1.2; // time allowed for a block to render, seconds

export const uid = () => Math.random().toString(36).slice(2, 10);
export function newInstance(moduleId: string): ModuleInstance | null {
  const def = moduleById(moduleId);
  return def ? { uid: uid(), moduleId, params: defaultParams(def), enabled: true } : null;
}

function loadState(id: string): FxState {
  const d: FxState = { on: true, live: true, block: 2, mix: 1, chain: [] };
  try {
    const o = JSON.parse(localStorage.getItem(KEY(id)) ?? 'null') as Partial<FxState> | null;
    if (o && typeof o === 'object') {
      return {
        on: o.on !== false, live: o.live !== false,
        block: typeof o.block === 'number' ? Math.min(8, Math.max(0.5, o.block)) : d.block,
        mix: typeof o.mix === 'number' ? Math.min(1, Math.max(0, o.mix)) : d.mix,
        chain: Array.isArray(o.chain) ? o.chain.filter((m) => m && typeof m.moduleId === 'string' && moduleById(m.moduleId)) : [],
      };
    }
  } catch { /* first use */ }
  return d;
}

const capLoaded = new WeakSet<BaseAudioContext>();

export class FxChannel {
  readonly id: string;
  st: FxState;
  status = '';
  rendering = 0;
  dropped = 0;
  private subs = new Set<() => void>();
  private ctx: AudioContext | null = null;
  input: GainNode | null = null;
  private dry: GainNode | null = null;
  private wet: GainNode | null = null;
  private cap: AudioWorkletNode | null = null;
  private capOut: GainNode | null = null;
  private capOn = false;
  // live blocks
  private t0 = 0;
  private buf: Float32Array[] = [];
  private fi = 0;
  private ps = 0; // absolute frame where the block being filled starts
  private first = true;
  private playing = new Set<AudioBufferSourceNode>();
  // dry take
  private take: Float32Array[][] | null = null;
  private takeFrames = 0;

  constructor(id: string) {
    this.id = id;
    this.st = loadState(id);
  }

  subscribe(f: () => void) { this.subs.add(f); return () => { this.subs.delete(f); }; }
  private emit() { this.subs.forEach((f) => f()); }
  private save() { try { localStorage.setItem(KEY(this.id), JSON.stringify(this.st)); } catch { /* storage full */ } }

  /** changes the channel's settings; the sound follows */
  set(p: Partial<FxState>) {
    const blockChanged = p.block !== undefined && p.block !== this.st.block;
    this.st = { ...this.st, ...p };
    this.save();
    if (blockChanged) this.restartBlocks();
    this.route();
    this.emit();
  }

  get active() { return this.st.on && this.st.live && this.st.chain.some((m) => m.enabled); }
  get latency() { return this.st.block + X + R; }
  get recording() { return this.take !== null; }
  get takeSeconds() { return this.ctx ? this.takeFrames / this.ctx.sampleRate : 0; }

  /** the node an instrument connects to (made once per audio context) */
  async connectIn(ctx: AudioContext): Promise<GainNode> {
    if (this.ctx === ctx && this.input) return this.input;
    this.ctx = ctx;
    const out = engine.input ?? ctx.destination;
    this.input = ctx.createGain();
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.input.connect(this.dry).connect(out);
    this.wet.connect(out);
    if (!capLoaded.has(ctx)) {
      try { await ctx.audioWorklet.addModule('/recorder-worklet.js'); } catch { /* already there */ }
      capLoaded.add(ctx);
    }
    this.cap = new AudioWorkletNode(ctx, 'recorder-processor', { channelCount: 2, channelCountMode: 'explicit' });
    this.capOut = ctx.createGain();
    this.capOut.gain.value = 0;
    this.cap.connect(this.capOut).connect(ctx.destination);
    this.cap.port.onmessage = (e: MessageEvent<Float32Array[]>) => this.onChunk(e.data);
    this.route();
    return this.input;
  }

  /** dry and wet levels, and whether the capture listens */
  private route() {
    const c = this.ctx;
    if (!c || !this.dry || !this.wet || !this.input || !this.cap) return;
    const act = this.active, t = c.currentTime;
    this.dry.gain.setTargetAtTime(act ? 1 - this.st.mix : 1, t, 0.03);
    this.wet.gain.setTargetAtTime(act ? 1 : 0, t, 0.03);
    const want = act || this.take !== null;
    if (want && !this.capOn) { this.input.connect(this.cap); this.capOn = true; this.restartBlocks(); }
    else if (!want && this.capOn) { this.input.disconnect(this.cap); this.capOn = false; this.stopPieces(); }
    if (!act) this.status = '';
  }

  private restartBlocks() {
    const c = this.ctx;
    if (!c) return;
    const n = Math.ceil((this.st.block + X) * c.sampleRate);
    this.buf = [new Float32Array(n), new Float32Array(n)];
    this.fi = 0; this.ps = 0; this.first = true;
    this.t0 = c.currentTime;
  }

  private stopPieces() { this.playing.forEach((s) => { try { s.stop(); } catch { /* already done */ } }); this.playing.clear(); }

  private onChunk(ch: Float32Array[]) {
    if (!ch.length || !this.ctx) return;
    if (this.take) { this.take.push(ch.map((c) => c.slice())); this.takeFrames += ch[0].length; }
    if (!this.active || !this.buf.length) return;
    const sr = this.ctx.sampleRate, B = Math.round(this.st.block * sr), XN = Math.round(X * sr);
    const n = ch[0].length;
    for (let i = 0; i < n; i++) {
      this.buf[0][this.fi] = ch[0][i];
      this.buf[1][this.fi] = (ch[1] ?? ch[0])[i];
      this.fi++;
      const need = this.first ? B : B + XN;
      if (this.fi >= need) {
        this.emitBlock(this.fi, this.ps);
        // the next block starts with the last 50 ms of this one, for the crossfade
        this.buf[0].copyWithin(0, this.fi - XN, this.fi);
        this.buf[1].copyWithin(0, this.fi - XN, this.fi);
        this.ps += this.fi - XN;
        this.fi = XN;
        this.first = false;
      }
    }
  }

  private emitBlock(len: number, ps: number) {
    const c = this.ctx!;
    const l = this.buf[0].slice(0, len), r = this.buf[1].slice(0, len);
    let pk = 0;
    for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(l[i]), Math.abs(r[i]));
    if (pk < 1e-4) return; // silence: nothing to render, earlier tails keep ringing
    if (this.rendering >= 3) { this.dropped++; this.status = `the chain can't keep up: ${this.dropped} block${this.dropped === 1 ? '' : 's'} skipped. Use longer blocks or a lighter chain.`; this.emit(); return; }
    const when = this.t0 + ps / c.sampleRate + this.latency;
    const fadeIn = !this.first;
    this.rendering++;
    this.emit();
    const t = performance.now();
    renderChain({ ch: [l, r], sr: c.sampleRate }, this.st.chain, useApp.getState().warmth / 100, () => {})
      .then((a) => { this.playPiece(a, when, fadeIn); const ms = performance.now() - t; this.status = `last block rendered in ${(ms / 1000).toFixed(2)} s${ms / 1000 > R ? ' (late: some of it was skipped)' : ''}`; })
      .catch((e) => { this.status = `a block failed: ${e instanceof Error ? e.message : String(e)}`; })
      .finally(() => { this.rendering--; this.emit(); });
  }

  private playPiece(a: Audio, when: number, fadeIn: boolean) {
    const c = this.ctx;
    if (!c || !this.wet || !this.active) return;
    const n = a.ch[0].length;
    if (!n) return;
    const xn = Math.min(Math.round(X * a.sr), n >> 1);
    const b = c.createBuffer(2, n, a.sr);
    for (let k = 0; k < 2; k++) {
      const d = Float32Array.from(a.ch[Math.min(k, a.ch.length - 1)]);
      for (let i = 0; i < xn; i++) { const g = i / xn; if (fadeIn) d[i] *= g; d[n - 1 - i] *= g; }
      b.copyToChannel(d, k);
    }
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(this.wet);
    const now = c.currentTime + 0.01;
    if (when >= now) s.start(when);
    else { const off = now - when; if (off >= b.duration) return; s.start(now, off); }
    this.playing.add(s);
    s.onended = () => { this.playing.delete(s); s.disconnect(); };
  }

  /** records what the instrument plays (dry); on stop the whole take goes through the chain and into the library */
  startTake() {
    if (!this.ctx) return false;
    this.take = [];
    this.takeFrames = 0;
    this.route();
    this.emit();
    return true;
  }

  async stopTake(onProgress: (text: string) => void): Promise<string> {
    const chunks = this.take, c = this.ctx;
    this.take = null;
    this.route();
    this.emit();
    if (!chunks || !chunks.length || !c) return 'Nothing was recorded: did the instrument play while recording?';
    const n = chunks.reduce((s, x) => s + x[0].length, 0);
    const l = new Float32Array(n), r = new Float32Array(n);
    let o = 0;
    for (const x of chunks) { l.set(x[0], o); r.set(x[1] ?? x[0], o); o += x[0].length; }
    const chain = this.st.on ? this.st.chain.filter((m) => m.enabled) : [];
    let out: Audio = { ch: [l, r], sr: c.sampleRate };
    if (chain.length) out = await renderChain(out, chain, useApp.getState().warmth / 100, (f, label) => onProgress(`${label} · ${Math.round(f * 100)} %`));
    const names = chain.map((m) => moduleById(m.moduleId)?.name ?? m.moduleId);
    const s = await addRendered({
      channels: out.ch, sampleRate: out.sr, name: chain.length ? `${this.id}_fx` : this.id, parents: [], tags: [this.id],
      recipe: chain.length ? chain.map((m) => ({ module: moduleById(m.moduleId)?.name ?? m.moduleId, params: m.params })) : [{ module: `${this.id} (played, dry)`, params: {} }],
    });
    useApp.getState().setLibraryTab('TRANSF');
    return `Saved ${s.name} (${(out.ch[0].length / out.sr).toFixed(1)} s)${names.length ? ` through ${names.join(' → ')}` : ', dry: the chain is empty or off'}.`;
  }
}

const channels = new Map<string, FxChannel>();
export function fxChannel(id: string): FxChannel {
  let c = channels.get(id);
  if (!c) { c = new FxChannel(id); channels.set(id, c); }
  return c;
}

/**
 * Where an instrument sends its sound: the input of its FX channel. Synchronous, so it can stand in for engine.input:
 * until the channel's capture is ready it returns the channel input anyway (the dry path works at once).
 */
export function fxIn(id: string, ctx: AudioContext): AudioNode {
  const c = fxChannel(id);
  if (c.input && c.input.context === ctx) return c.input;
  void c.connectIn(ctx);
  return c.input ?? engine.input ?? ctx.destination;
}

/** the instrument shown now: the channel for sounds played from shared helpers */
export const viewId = () => useApp.getState().view;

/** named chains anyone can load (kept in the browser) */
const PKEY = 'unpoint.fx.presets';
export function chainPresets(): { name: string; chain: ModuleInstance[] }[] {
  try { const o = JSON.parse(localStorage.getItem(PKEY) ?? '[]') as unknown; return Array.isArray(o) ? (o as { name: string; chain: ModuleInstance[] }[]) : []; } catch { return []; }
}
export function saveChainPresets(p: { name: string; chain: ModuleInstance[] }[]) { try { localStorage.setItem(PKEY, JSON.stringify(p)); } catch { /* storage full */ } }

/** a fresh copy of a chain with new ids, so two channels never share instances */
export const copyChain = (c: ModuleInstance[]): ModuleInstance[] => (JSON.parse(JSON.stringify(c)) as ModuleInstance[]).map((m) => ({ ...m, uid: uid() }));
