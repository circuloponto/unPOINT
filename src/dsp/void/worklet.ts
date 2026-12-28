/** The VOID engine as an audio worklet: a stereo output, and an optional input that is fed to every channel (silent unless something is connected and its level is raised). The engine posts its own pictures (see void-engine.js). */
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
    const x = i[0];
    if (b && b[0]) this.e.process(b[0], b[1] || b[0], b[0].length, x && x[0] && x[0].length === b[0].length ? x[0] : null, x && x[1] && x[1].length === b[0].length ? x[1] : null);
    return !this.e.dead;
  }
});
`;
