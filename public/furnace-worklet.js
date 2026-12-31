// Furnace: everything Clatter plays goes through it together.
// It is not one distortion but five different burners with hard edges; one to three of them sound at a time and they
// take over from each other (motion: by crossfade, cuts: at once). Nothing is rounded off: no soft clipping, no low-pass
// on the result. What the burners do depends on how loud the sound is, so the shapes of the sounds stay readable.
//   screech  the highs drive a very narrow resonance whose pitch rises with the level
//   rumble   the lows are folded and kept under about 150 Hz
//   crackle  only the sharpest edges pass, as single clicks; silence stays silence
//   shred    the sound is held in steps (lower sample rate, few levels) and ring-modulated
//   fold     a wavefolder: quiet sounds stay nearly clean, loud ones break into a dense spectrum
// The output returns through a short wandering delay (feedback).
const PI = Math.PI;
const NK = 5;
const clip = (v) => (v > 1 ? 1 : v < -1 ? -1 : v);

class FurnaceProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.on = false;
    this.dead = false;
    this.drive = 0.5;
    this.fb = 0.35;
    this.speed = 0.4;
    this.cuts = 0.1;
    this.dyn = 0.6;
    this.allow = [true, true, true, true, true];
    this.n = Math.ceil(sampleRate * 0.12);
    this.dl = [new Float32Array(this.n), new Float32Array(this.n)];
    this.w = 0;
    // wandering values, each 0..1:
    // 0 screech pitch, 1 screech sharpness, 2 ring pitch, 3 step length, 4 fold depth, 5 delay length, 6 crackle threshold, 7 rumble top
    this.v = [0.5, 0.5, 0.4, 0.3, 0.4, 0.4, 0.4, 0.5];
    this.t = this.v.slice();
    this.wt = new Float64Array(NK); // how much of each burner: now and where it is going
    this.wn = new Float64Array(NK);
    this.next = 0;
    this.rate = 0.001;
    this.mute = 0;
    this.mg = 1;
    this.env = 0;
    this.gate = 0;
    // per channel state
    this.st = [this.newState(), this.newState()];
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.reset) this.clear();
      if (d.dead) this.dead = true; // Clatter was stopped: this processor is not used again
      for (const k of ['on', 'drive', 'fb', 'speed', 'cuts', 'dyn']) if (d[k] !== undefined) this[k] = d[k];
      if (d.allow) { this.allow = d.allow; this.choose(true); }
    };
    // settings given when it is made (an offline render cannot wait for a message)
    const o = options && options.processorOptions;
    if (o) {
      for (const k of ['on', 'drive', 'fb', 'speed', 'cuts', 'dyn']) if (o[k] !== undefined) this[k] = o[k];
      if (o.allow) this.allow = o.allow;
    }
    this.choose(true);
  }

  newState() {
    return { lo: 0, hl: 0, i1: 0, i2: 0, rl: 0, px: 0, ck: 0, hold: 0, hc: 0, ph: 0, dx: 0, dy: 0, a1: 0, a2: 0, a3: 0, k: 0.1, inc: 0, H: 4 };
  }

  clear() {
    this.dl[0].fill(0);
    this.dl[1].fill(0);
    this.st = [this.newState(), this.newState()];
    this.env = 0;
    this.gate = 0;
  }

  /** which burners sound next: one to three of those allowed */
  choose(now) {
    const ok = [];
    for (let i = 0; i < NK; i++) if (this.allow[i]) ok.push(i);
    this.wt.fill(0);
    if (ok.length) {
      const count = Math.min(ok.length, 1 + (Math.random() < 0.5 ? 1 : 0) + (Math.random() < 0.2 ? 1 : 0));
      for (let j = 0; j < count; j++) {
        const at = Math.floor(Math.random() * ok.length);
        this.wt[ok[at]] = 0.5 + Math.random() * 0.5;
        ok.splice(at, 1);
      }
    }
    if (now) this.wn.set(this.wt);
  }

  control(len) {
    const sr = sampleRate;
    this.next -= len;
    if (this.next <= 0) {
      const hold = (0.4 + Math.random() * 3.5) / (0.15 + this.speed * 3);
      this.next = hold * sr;
      this.rate = 1 - Math.exp(-len / (hold * 0.3 * sr));
      if (this.speed > 0) {
        for (let i = 0; i < this.t.length; i++) this.t[i] = Math.random();
        if (Math.random() < 0.6) this.choose(false);
      }
    }
    // cuts: a short silence, or everything jumps at once to other burners and other values
    const perSec = this.cuts * this.cuts * 6;
    if (perSec > 0 && Math.random() < (perSec * len) / sr) {
      if (Math.random() < 0.4) this.mute = (0.02 + Math.random() * 0.2) * sr;
      else {
        for (let i = 0; i < this.t.length; i++) this.v[i] = this.t[i] = Math.random();
        this.choose(true);
      }
    }
    for (let i = 0; i < this.v.length; i++) this.v[i] += (this.t[i] - this.v[i]) * this.rate;
    const wr = Math.min(1, this.rate * 3);
    for (let i = 0; i < NK; i++) {
      this.wn[i] += (this.wt[i] - this.wn[i]) * wr;
      if (this.wn[i] < 1e-4 && this.wt[i] === 0) this.wn[i] = 0;
    }
    const v = this.v;
    // the screech rises with the level of what comes in
    const fs = 1200 * Math.pow(7, v[0]) * (1 + Math.min(1.5, this.env * 4));
    const q = 12 + v[1] * 40;
    const fr = 30 * Math.pow(130, v[2]);
    for (let c = 0; c < 2; c++) {
      const s = this.st[c];
      const g = Math.tan(PI * Math.min(0.45, (fs * (c ? 1.09 : 1)) / sr));
      s.k = 1 / q;
      s.a1 = 1 / (1 + g * (g + s.k));
      s.a2 = g * s.a1;
      s.a3 = g * s.a2;
      s.inc = (2 * PI * fr * (c ? 1.31 : 1)) / sr;
      s.H = 1 + Math.floor(Math.pow(60, v[3])) + c;
      for (const key of ['lo', 'hl', 'i1', 'i2', 'rl', 'dy']) if (Math.abs(s[key]) < 1e-18) s[key] = 0;
    }
    this.aLo = 1 - Math.exp((-2 * PI * 200) / sr);
    this.aHi = 1 - Math.exp((-2 * PI * 2500) / sr);
    this.aR = 1 - Math.exp((-2 * PI * (40 + v[7] * 140)) / sr);
    this.del = sr * 0.0004 * Math.pow(100, v[5]);
    this.thr = 0.25 + v[6] * 1.5;
    this.levels = 2 + Math.floor(v[3] * 6);
    this.foldG = 2 + this.drive * 30 * (0.2 + v[4]);
  }

  process(inputs, outputs) {
    if (this.dead) return false;
    const out = outputs[0];
    const oL = out[0];
    const oR = out[1] || out[0];
    if (!this.on) return true; // the output stays silent
    const inp = inputs[0];
    const iL = inp && inp[0];
    const iR = inp && (inp[1] || inp[0]);
    const N = oL.length;
    const n = this.n;
    const g = 1 + this.drive * this.drive * 60;
    const fbG = this.fb * this.fb * 1.2;
    const sustain = Math.max(0, Math.min(1, (this.fb - 0.3) / 0.3));
    const floor = sustain * (1 - this.dyn);
    const wn = this.wn;
    const x = [0, 0];
    const ds = [0, 0];
    const o = [0, 0];
    for (let i = 0; i < N; i++) {
      if ((i & 31) === 0) this.control(32);
      x[0] = iL ? iL[i] : 0;
      x[1] = iR ? iR[i] : 0;
      const a = Math.max(Math.abs(x[0]), Math.abs(x[1]));
      this.env += (a - this.env) * (a > this.env ? 0.05 : 0.0003);
      const gt = Math.min(1, this.env * 6);
      this.gate += (gt - this.gate) * 0.004;
      for (let c = 0; c < 2; c++) {
        const p = this.w - Math.max(2, Math.min(n - 4, this.del * (c ? 1.13 : 1))) + n;
        const i0 = Math.floor(p);
        const fr = p - i0;
        const b = this.dl[c];
        ds[c] = b[i0 % n] * (1 - fr) + b[(i0 + 1) % n] * fr;
      }
      if (this.mute > 0) this.mute--;
      this.mg += ((this.mute > 0 ? 0 : 1) - this.mg) * 0.05;
      const og = 0.35 * this.mg * (floor + (1 - floor) * this.gate);
      for (let c = 0; c < 2; c++) {
        const s = this.st[c];
        const xin = x[c] + fbG * (0.75 * ds[c] + 0.25 * ds[1 - c]);
        // three bands, so the lows do not swallow the highs
        s.lo += (xin - s.lo) * this.aLo;
        s.hl += (xin - s.hl) * this.aHi;
        const lo = s.lo;
        const hi = xin - s.hl;
        const mid = s.hl - s.lo;
        let m = 0;
        // screech
        if (wn[0] > 0) {
          const d = clip((hi * 2 + mid) * g);
          const v3 = d - s.i2;
          const v1 = s.a1 * s.i1 + s.a2 * v3;
          const v2 = s.i2 + s.a2 * s.i1 + s.a3 * v3;
          s.i1 = 2 * v1 - s.i1;
          s.i2 = 2 * v2 - s.i2;
          m += wn[0] * clip(v1 * s.k * 4);
        }
        // rumble
        if (wn[1] > 0) {
          s.rl += (Math.sin(lo * g * 4) - s.rl) * this.aR;
          m += wn[1] * clip(s.rl * 3);
        }
        // crackle
        const edge = (xin - s.px) * g * 4;
        s.px = xin;
        if (wn[2] > 0) {
          s.ck = edge > this.thr ? 1 : edge < -this.thr ? -1 : s.ck * 0.5;
          m += wn[2] * s.ck;
        }
        // shred
        if (wn[3] > 0) {
          if (--s.hc <= 0) {
            s.hc = s.H;
            s.hold = Math.round(clip(xin * g * 0.5) * this.levels) / this.levels;
          }
          s.ph += s.inc;
          if (s.ph > 2 * PI) s.ph -= 2 * PI;
          m += wn[3] * s.hold * Math.sin(s.ph);
        }
        // fold
        if (wn[4] > 0) m += wn[4] * Math.sin((mid + hi * 3 + lo * 0.3) * this.foldG);
        // no dc in the output or in the loop
        const dc = m - s.dx + 0.995 * s.dy;
        s.dx = m;
        s.dy = dc;
        this.dl[c][this.w] = clip(dc);
        o[c] = dc * og;
      }
      this.w = (this.w + 1) % n;
      oL[i] = o[0];
      if (oR !== oL) oR[i] = o[1];
    }
    return true;
  }
}

registerProcessor('furnace2', FurnaceProcessor);
