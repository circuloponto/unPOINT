// Breathing loop: loops a region of a sound; the region's size and place can change while it plays.
// A short loop repeats faster, so an impact accelerates as the region shrinks. Fades at both edges of the region.
class BreathProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ch = [];
    this.bsr = 44100;
    this.len = 0;
    this.pos = 0;
    this.ta = 0; this.tb = 0; // target region, in frames
    this.ca = 0; this.cb = 0; // smoothed region
    this.fi = 0.01; this.fo = 0.01; // fade seconds
    this.rate = 1;
    this.rev = false;
    this.gain = 1;
    this.playing = false;
    this.smooth = 0.02;
    this.level = 0; // fade of the whole output so start/stop never click
    this.tick = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'load') {
        this.ch = m.ch;
        this.bsr = m.sr;
        this.len = m.ch[0] ? m.ch[0].length : 0;
        this.pos = 0;
        this.ta = this.ca = 0;
        this.tb = this.cb = this.len;
      } else if (m.type === 'set') {
        if (m.a !== undefined) { this.ta = Math.max(0, m.a * this.bsr); this.tb = Math.min(this.len, m.b * this.bsr); }
        if (m.fi !== undefined) this.fi = m.fi;
        if (m.fo !== undefined) this.fo = m.fo;
        if (m.rate !== undefined) this.rate = m.rate;
        if (m.rev !== undefined) this.rev = m.rev;
        if (m.gain !== undefined) this.gain = m.gain;
        if (m.smooth !== undefined) this.smooth = m.smooth;
        if (m.playing !== undefined) {
          if (m.playing && !this.playing) this.pos = this.rev ? this.cb : this.ca;
          this.playing = m.playing;
        }
      }
    };
    this.port.postMessage({ type: 'ready' });
  }
  process(inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const n = L.length;
    const c0 = this.ch[0];
    if (!c0 || this.len < 4) { L.fill(0); if (R !== L) R.fill(0); return true; }
    const c1 = this.ch[1] || c0;
    const k = 1 - Math.exp(-1 / (sampleRate * Math.max(0.002, this.smooth)));
    const step = (this.rate * this.bsr) / sampleRate * (this.rev ? -1 : 1);
    const lk = 1 - Math.exp(-1 / (sampleRate * 0.01));
    const want = this.playing ? 1 : 0;
    for (let i = 0; i < n; i++) {
      this.level += (want - this.level) * lk;
      if (this.level < 1e-4 && !this.playing) { L[i] = 0; R[i] = 0; continue; }
      this.ca += (this.ta - this.ca) * k;
      this.cb += (this.tb - this.cb) * k;
      const minLen = 2;
      if (this.cb - this.ca < minLen) this.cb = this.ca + minLen;
      const a = this.ca, b = this.cb, span = b - a;
      let fi = this.fi * this.bsr, fo = this.fo * this.bsr;
      if (fi + fo > span) { const s = span / (fi + fo); fi *= s; fo *= s; }
      let p = this.pos;
      if (p >= b) p = a + ((p - b) % span);
      else if (p < a) p = b - ((a - p) % span);
      let g = 1;
      if (fi > 0) g = Math.min(g, (p - a) / fi);
      if (fo > 0) g = Math.min(g, (b - p) / fo);
      g = Math.max(0, Math.min(1, g));
      const i0 = Math.floor(p), fr = p - i0, i1 = Math.min(this.len - 1, i0 + 1);
      const sl = c0[i0] + (c0[i1] - c0[i0]) * fr;
      const sr = c1[i0] + (c1[i1] - c1[i0]) * fr;
      const o = g * this.gain * this.level;
      L[i] = sl * o;
      R[i] = sr * o;
      this.pos = p + step;
    }
    this.tick += n;
    if (this.tick >= 2048) {
      this.tick = 0;
      this.port.postMessage({ type: 'pos', pos: this.pos / this.bsr });
    }
    return true;
  }
}
registerProcessor('breath-processor', BreathProcessor);
