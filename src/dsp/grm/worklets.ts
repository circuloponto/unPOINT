/**
 * The GRM engines that have an instrument as audio worklets. Each engine file is plain JavaScript that is loaded here as text, so the same code
 * runs inside the worklet (for the instruments) and in the offline renderer (for the effects).
 */
import couveeSrc from './couvee-engine.js?raw';
import swarmSrc from './swarm-engine.js?raw';

/** every engine here has a message in, a picture of what is happening out, and a block-by-block process */
const wrap = (name: string, engine: string, process: string) => `${engine}
registerProcessor('${name}', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.e = new Engine(sampleRate);
    this.c = 0;
    this.e.post = (m) => this.port.postMessage(m);
    this.port.onmessage = (m) => this.e.msg(m.data);
  }
  process(i, o) { ${process} }
});
`;
const simple = 'const a = i[0], b = o[0]; this.e.process(a[0], a[1], b[0], b[1] || b[0], b[0].length); this.c += b[0].length; if (this.c >= 1600) { this.c = 0; const m = this.e.viz(); m.src = this.e.src ? this.e.src[0].length / (this.e.rate * sampleRate) : 0; m.pl = this.e.playing; this.port.postMessage(m); } return true;';

export const COUVEE_WORKLET = wrap('couvee', couveeSrc, simple);
export const SWARM_WORKLET = wrap('swarm-processor', swarmSrc, 'return this.e.process(i, o);');

const loaded = new WeakMap<BaseAudioContext, Set<string>>();
/** loads a worklet once per audio context */
export async function loadWorklet(ctx: AudioContext, name: string, code: string) {
  const done = loaded.get(ctx) ?? new Set<string>();
  loaded.set(ctx, done);
  if (done.has(name)) return;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
  done.add(name);
}
