/** The VOID engine as an audio worklet: no input, a stereo output. The engine posts its own pictures (see void-engine.js). */
import src from './void-engine.js?raw';

export const VOID_WORKLET = `${src}
registerProcessor('void-processor', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.e = new VoidEngine(sampleRate);
    this.e.post = (m, tr) => this.port.postMessage(m, tr || []);
    this.port.onmessage = (m) => this.e.msg(m.data);
  }
  process(i, o) {
    const b = o[0];
    if (b && b[0]) this.e.process(b[0], b[1] || b[0], b[0].length);
    return !this.e.dead;
  }
});
`;
