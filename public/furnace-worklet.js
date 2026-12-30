// Furnace: everything Clatter plays goes through one chain together, so the sounds change each other.
//   in -> drive (and fold) -> + feedback -> sweeping resonant filter -> second distortion -> second sweeping filter -> out
// The output returns to the chain through a short delay whose length also wanders, so at high feedback it howls by itself.
// The filters, the delay and the fold wander slowly (motion) and sometimes jump or cut out (cuts).
const PI = Math.PI;

class FurnaceProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.drive = 0.5;
    this.fb = 0.35;
    this.speed = 0.4;
    this.cuts = 0.1;
    this.n = Math.ceil(sampleRate * 0.12);
    this.dl = [new Float32Array(this.n), new Float32Array(this.n)];
    this.w = 0;
    // wandering values, each 0..1: first filter, its resonance, second filter, delay length, fold
    this.v = [0.5, 0.4, 0.6, 0.4, 0.2];
    this.t = this.v.slice();
    this.next = 0;
    this.rate = 0.001;
    this.mute = 0;
    this.mg = 1;
    this.env = 0;
    this.gate = 0;
    // per channel: svf1 (2), svf2 (2), feedback low-pass, dc blocker (x, y)
    this.s = [new Float64Array(7), new Float64Array(7)];
    this.c1 = [[0, 0, 0], [0, 0, 0]];
    this.c2 = [[0, 0, 0], [0, 0, 0]];
    this.k1 = 0.5;
    this.del = [100, 110];
    this.fold = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.reset) this.clear();
      if (d.dead) this.dead = true; // Clatter was stopped: this processor is not used again
      for (const k of ['on', 'drive', 'fb', 'speed', 'cuts']) if (d[k] !== undefined) this[k] = d[k];
    };
  }

  clear() {
    this.dl[0].fill(0);
    this.dl[1].fill(0);
    this.s[0].fill(0);
    this.s[1].fill(0);
    this.env = 0;
    this.gate = 0;
  }

  control(len) {
    const sr = sampleRate;
    // new places to wander to
    this.next -= len;
    if (this.next <= 0) {
      const hold = (0.4 + Math.random() * 3.5) / (0.15 + this.speed * 3);
      this.next = hold * sr;
      this.rate = 1 - Math.exp(-len / (hold * 0.35 * sr));
      if (this.speed > 0) for (let i = 0; i < this.t.length; i++) this.t[i] = Math.random();
    }
    // cuts: a short silence, or every value jumps at once
    const perSec = this.cuts * this.cuts * 5;
    if (perSec > 0 && Math.random() < (perSec * len) / sr) {
      if (Math.random() < 0.5) this.mute = (0.02 + Math.random() * 0.2) * sr;
      else for (let i = 0; i < this.t.length; i++) this.v[i] = this.t[i] = Math.random();
    }
    for (let i = 0; i < this.v.length; i++) this.v[i] += (this.t[i] - this.v[i]) * this.rate;
    const f1 = 90 * Math.pow(100, this.v[0]);
    const q1 = 1.2 + this.v[1] * 10;
    const f2 = 200 * Math.pow(40, this.v[2]);
    const d = sr * 0.0004 * Math.pow(100, this.v[3]);
    this.fold = Math.max(0, this.v[4] * 1.6 - 0.6) * this.drive;
    this.k1 = 1 / q1;
    for (let c = 0; c < 2; c++) {
      const det = c ? 1.07 : 1;
      let g = Math.tan(PI * Math.min(0.45, (f1 * det) / sr));
      let a1 = 1 / (1 + g * (g + this.k1));
      this.c1[c][0] = a1; this.c1[c][1] = g * a1; this.c1[c][2] = g * g * a1;
      g = Math.tan(PI * Math.min(0.45, (f2 / det) / sr));
      a1 = 1 / (1 + g * (g + 0.25));
      this.c2[c][0] = a1; this.c2[c][1] = g * a1; this.c2[c][2] = g * g * a1;
      this.del[c] = Math.max(2, Math.min(this.n - 4, d * (c ? 1.13 : 1)));
      const s = this.s[c];
      for (let i = 0; i < s.length; i++) if (Math.abs(s[i]) < 1e-18) s[i] = 0;
    }
    this.q1 = q1;
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const oL = out[0];
    const oR = out[1] || out[0];
    if (this.dead) return false;
    if (!this.on) return true; // the output stays silent
    const inp = inputs[0];
    const iL = inp && inp[0];
    const iR = inp && (inp[1] || inp[0]);
    const N = oL.length;
    const n = this.n;
    const g1 = 1 + this.drive * this.drive * 80;
    const g2 = 1 + this.drive * 8;
    const bias = 0.15;
    const tb = Math.tanh(bias * g2);
    const sustain = Math.max(0, Math.min(1, (this.fb - 0.3) / 0.3));
    const dlL = this.dl[0];
    const dlR = this.dl[1];
    const x = [0, 0];
    const ds = [0, 0];
    const o = [0, 0];
    for (let i = 0; i < N; i++) {
      if ((i & 31) === 0) this.control(32);
      x[0] = iL ? iL[i] : 0;
      x[1] = iR ? iR[i] : 0;
      // loudness of what comes in: without feedback, silence in gives silence out
      const a = Math.max(Math.abs(x[0]), Math.abs(x[1]));
      this.env += (a - this.env) * (a > this.env ? 0.05 : 0.00008);
      const gt = Math.min(1, this.env * 25);
      this.gate += (gt - this.gate) * 0.002;
      const fbG = (4 * this.fb * this.fb) / (g2 * (0.7 + 0.5 * this.q1));
      for (let c = 0; c < 2; c++) {
        const p = this.w - this.del[c] + n;
        const i0 = Math.floor(p);
        const fr = p - i0;
        const b = c ? dlR : dlL;
        ds[c] = b[i0 % n] * (1 - fr) + b[(i0 + 1) % n] * fr;
      }
      if (this.mute > 0) this.mute--;
      this.mg += ((this.mute > 0 ? 0 : 1) - this.mg) * 0.02;
      const og = 0.4 * this.mg * (this.gate + (1 - this.gate) * sustain);
      for (let c = 0; c < 2; c++) {
        const s = this.s[c];
        let s1 = Math.tanh(x[c] * g1);
        if (this.fold > 0) s1 += this.fold * (Math.sin(s1 * 3 * PI) - s1);
        const y = s1 + fbG * (0.75 * ds[c] + 0.25 * ds[1 - c]);
        // first filter: resonant, band-pass and low-pass together
        let k = this.c1[c];
        let v3 = y - s[1];
        let v1 = k[0] * s[0] + k[1] * v3;
        let v2 = s[1] + k[1] * s[0] + k[2] * v3;
        s[0] = 2 * v1 - s[0];
        s[1] = 2 * v2 - s[1];
        const f = this.k1 * v1 * 0.7 + v2 * 0.5;
        // second distortion, lopsided so it adds even partials
        const s2 = Math.tanh((f + bias) * g2) - tb;
        // second filter: a resonant band on top of the distorted sound
        k = this.c2[c];
        v3 = s2 - s[3];
        v1 = k[0] * s[2] + k[1] * v3;
        v2 = s[3] + k[1] * s[2] + k[2] * v3;
        s[2] = 2 * v1 - s[2];
        s[3] = 2 * v2 - s[3];
        const z = Math.tanh(s2 * 0.65 + 0.25 * v1 * 0.8);
        // no dc in the output or in the loop
        const dc = z - s[5] + 0.995 * s[6];
        s[5] = z;
        s[6] = dc;
        s[4] += (dc - s[4]) * 0.6;
        (c ? dlR : dlL)[this.w] = s[4];
        o[c] = dc * og;
      }
      this.w = (this.w + 1) % n;
      oL[i] = o[0];
      if (oR !== oL) oR[i] = o[1];
    }
    return true;
  }
}

registerProcessor('furnace', FurnaceProcessor);
