// Vinyl loops: one turntable for one loop. The node gets the cut with some sound on both sides of it, plays the cut as
// a loop and counts its repeats. The platter has a motor with inertia and can be held by a hand; the player can be
// flawed (wow, rumble, crackle, distortion); the loop wears with age; the groove can creep through the sound.
//
// Messages in: load, set, skip, drop, end (finish now, spinning down), kill (stop at once).
// Messages out: pos (place in the loop, repeats done, speed), last (the last repeat has begun: when it will end), done.
const TWO_PI = Math.PI * 2;
const PLAYERS = [
  { wow: 0, fl: 0, rumble: 0, crackle: 0, drive: 0 }, // clean
  { wow: 0.012, fl: 0.003, rumble: 0, crackle: 0, drive: 0 }, // unsteady
  { wow: 0.003, fl: 0, rumble: 1, crackle: 0, drive: 0.3 }, // rumbling
  { wow: 0, fl: 0.001, rumble: 0.2, crackle: 5, drive: 0.6 }, // dirty
  { wow: 0.02, fl: 0.004, rumble: 0.7, crackle: 9, drive: 0.8 }, // worn out
];
const SET = ['rpm', 'inertia', 'player', 'wear', 'keep', 'lock', 'trim', 'held', 'heldSpeed', 'reps'];

function readAt(ch, len, p) {
  if (p < 0 || p > len - 1) return 0;
  const i = Math.floor(p);
  const f = p - i;
  const y0 = ch[i > 0 ? i - 1 : 0];
  const y1 = ch[i];
  const y2 = ch[i + 1 < len ? i + 1 : len - 1];
  const y3 = ch[i + 2 < len ? i + 2 : len - 1];
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * f + c2) * f + c1) * f + y1;
}

class VinylProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ch = null; this.W = 0; this.bsr = sampleRate;
    this.ls = 0; this.n = 64; this.gain = 1; this.fade = 0;
    this.reps = 1; this.rep = 0; this.at = 0; this.rate = 1;
    this.rpm = 1; this.inertia = 0; this.player = 0; this.wear = 0; this.creep = 0; this.creepDir = 1;
    this.keep = false; this.lock = false; this.trim = 1; this.held = false; this.heldSpeed = 0;
    this.st0 = -1; this.st1 = -1; this.slip = false;
    this.p = 0; this.vel = 0; this.started = false; this.ending = false; this.killed = false; this.endN = 0; this.dead = false;
    this.age = 0; this.w1 = 0; this.w2 = 0; this.w3 = 0; this.w4 = 0; this.crk = 0; this.rm = 0;
    this.wowPh = Math.random(); this.flPh = Math.random(); this.wowHz = 0.5; this.flHz = 7;
    this.jf = 0; this.jump = null; this.rs = 0; this.re = 64; this.tick = 0; this.lastSent = false;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'load') {
        this.ch = m.ch; this.W = m.ch[0].length; this.bsr = m.sr;
        this.n = Math.max(64, Math.min(m.n, this.W));
        this.ls = Math.max(0, Math.min(m.ls, this.W - this.n));
        this.gain = m.gain; this.fade = m.fade; this.reps = m.reps; this.at = m.at; this.rate = m.rate;
        this.wowHz = 0.42 + 0.07 * (m.layer || 0); this.flHz = 6 + 0.8 * (m.layer || 0);
        this.p = this.ls;
        this.apply(m);
      } else if (m.type === 'set') {
        const kept = this.keep;
        this.apply(m);
        if (kept && !this.keep && this.rep >= this.reps - 1) this.lastSent = false; // released: say again when it will end
      } else if (m.type === 'skip' || m.type === 'drop') {
        if (this.jf === 0 && !this.lock) { this.jump = m; this.jf = -1; }
      } else if (m.type === 'end') this.ending = true;
      else if (m.type === 'kill') { this.ending = true; this.killed = true; }
    };
  }

  apply(m) {
    for (const k of SET) if (m[k] !== undefined) this[k] = m[k];
    if (m.creepMs !== undefined) this.creep = (m.creepMs / 1000) * this.bsr;
    if (m.sticker !== undefined) {
      if (m.sticker && m.sticker[1] > m.sticker[0]) { this.st0 = Math.max(0, m.sticker[0]); this.st1 = Math.min(1, m.sticker[1]); }
      else { this.st0 = -1; this.st1 = -1; }
      this.slip = false;
    }
  }

  /** the part of the sound the needle is in: the loop, or the part of it under the sticker */
  bounds() {
    let rs = this.ls, re = this.ls + this.n;
    if (!this.lock && this.st0 >= 0 && !this.slip) {
      rs = this.ls + this.st0 * this.n;
      re = this.ls + this.st1 * this.n;
      if (re - rs < 32) re = rs + 32;
    }
    if (re > this.W) re = this.W;
    if (rs > re - 2) rs = Math.max(0, re - 2);
    this.rs = rs; this.re = re;
  }

  sendLast(t, motor) {
    if (this.lastSent) return;
    this.lastSent = true;
    const speed = Math.max(0.05, Math.abs(motor)) * (this.bsr / sampleRate); // frames of the sound per output sample
    this.port.postMessage({ type: 'last', tEnd: t + Math.max(0, this.re - this.p) / speed / sampleRate });
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    if (this.dead) return false;
    if (!this.ch) return true;
    const c0 = this.ch[0], c1 = this.ch[1] || c0, W = this.W;
    const free = !this.lock;
    const P = free ? PLAYERS[this.player] || PLAYERS[0] : PLAYERS[0];
    const ratio = this.bsr / sampleRate;
    const motor = this.rate * (free ? this.rpm * this.trim : 1);
    const heavy = free && this.inertia > 0;
    const tau = this.held ? 0.008 + 0.12 * this.inertia : 0.02 + 0.9 * this.inertia;
    const a = 1 - Math.exp(-1 / (tau * sampleRate));
    if (free && this.wear > 0 && this.started) this.age += (this.wear * (L.length / sampleRate)) / 20;
    const age = free ? this.age : 0;
    const wc = age > 0 ? 1 - Math.exp((-TWO_PI * Math.max(400, 16000 * Math.pow(0.5, age * 3))) / sampleRate) : 1;
    const crRate = (P.crackle + age * 8) / sampleRate;
    const c40 = 1 - Math.exp((-TWO_PI * 40) / sampleRate);
    const drive = 1 + 4 * P.drive;
    const F = Math.max(8, Math.round(0.003 * sampleRate));
    const endLen = Math.max(8, Math.round(0.004 * sampleRate));
    const hand = free && this.held;

    for (let i = 0; i < L.length; i++) {
      const t = currentTime + i / sampleRate;
      if (t < this.at && !this.killed) { L[i] = 0; R[i] = 0; continue; }
      if (!this.started) {
        this.started = true;
        this.vel = heavy ? 0 : motor;
        this.bounds();
        if (this.reps <= 1 && !this.keep) this.sendLast(t, motor);
      }

      // skip and drop: fade out, move the needle, fade in
      let jg = 1;
      if (this.jf < 0) {
        jg = Math.max(0, 1 + this.jf / F);
        this.jf--;
        if (this.jf <= -F) {
          const old = this.ls;
          if (this.jump && this.jump.type === 'drop') { this.ls = Math.floor(Math.random() * Math.max(1, W - this.n)); this.p = this.ls; }
          else { this.ls = Math.max(0, Math.min(W - this.n, old + (this.jump && this.jump.dir < 0 ? -1 : 1) * this.n)); this.p += this.ls - old; }
          this.jump = null;
          this.jf = F;
          jg = 0;
        }
      } else if (this.jf > 0) { jg = 1 - this.jf / F; this.jf--; }
      this.bounds();
      let p = this.p;

      // speed: the motor, the player's wobble, a hand on the platter
      let target = motor;
      if (free && (P.wow > 0 || P.fl > 0)) {
        this.wowPh += this.wowHz / sampleRate; if (this.wowPh >= 1) this.wowPh -= 1;
        this.flPh += this.flHz / sampleRate; if (this.flPh >= 1) this.flPh -= 1;
        target *= 1 + P.wow * Math.sin(TWO_PI * this.wowPh) + P.fl * Math.sin(TWO_PI * this.flPh);
      }
      if (hand) target = this.heldSpeed * this.rate;
      let eg = 1;
      if (this.ending) {
        this.endN++;
        if (this.killed || !heavy) {
          eg = Math.max(0, 1 - this.endN / endLen);
          if (this.endN >= endLen) this.dead = true;
        } else {
          // the motor is switched off: the platter slows and the sound goes down with it
          target = 0;
          eg = Math.min(1, Math.abs(this.vel) / (0.3 * Math.max(0.01, Math.abs(motor))));
          if (Math.abs(this.vel) < 0.02 * Math.abs(motor) || this.endN > 4 * sampleRate) this.dead = true;
        }
      }
      if (!heavy && !hand && !this.ending) this.vel = target;
      else this.vel += (target - this.vel) * a;

      // the edge of the loop
      const span = this.re - this.rs;
      if (p >= this.re) {
        const over = p - this.re;
        if (!this.ending) {
          this.rep++;
          if (free && this.creep > 0) {
            let nl = this.ls + this.creepDir * this.creep;
            if (nl < 0 || nl + this.n > W) { this.creepDir = -this.creepDir; nl = this.ls + this.creepDir * this.creep; }
            this.ls = Math.max(0, Math.min(W - this.n, nl));
          }
          this.slip = free && this.st0 >= 0 && Math.random() < 0.1; // sometimes the needle slips past the sticker
          this.bounds();
          if (!this.keep) {
            if (this.rep >= this.reps) this.ending = true;
            else if (this.rep === this.reps - 1) { this.p = this.rs; this.sendLast(t, motor); }
          }
        }
        p = this.rs + (over % Math.max(2, this.re - this.rs));
      } else if (p < this.rs) {
        p = this.re - ((this.rs - p) % Math.max(2, span));
        if (p >= this.re) p = this.re - 1e-3;
      }
      if (this.keep) this.lastSent = false;
      else if (!this.lastSent && !this.ending && this.rep >= this.reps - 1 && this.started) { this.p = p; this.sendLast(t, motor); }

      // the fade at both ends of the loop
      const f = Math.min((this.re - this.rs) / 4, this.fade);
      let g = 1;
      if (f > 0) { g = Math.min(g, (p - this.rs) / f, (this.re - p) / f); g = g < 0 ? 0 : g > 1 ? 1 : g; }
      g *= jg;

      let xl = readAt(c0, W, p) * this.gain;
      let xr = c1 === c0 ? xl : readAt(c1, W, p) * this.gain;
      xl = (xl > 0.98 ? 0.98 : xl < -0.98 ? -0.98 : xl) * g;
      xr = (xr > 0.98 ? 0.98 : xr < -0.98 ? -0.98 : xr) * g;

      if (free) {
        if (drive > 1) { xl = Math.tanh(xl * drive) / drive; xr = Math.tanh(xr * drive) / drive; }
        if (wc < 1) {
          this.w1 += (xl - this.w1) * wc; this.w2 += (this.w1 - this.w2) * wc; xl = this.w2;
          this.w3 += (xr - this.w3) * wc; this.w4 += (this.w3 - this.w4) * wc; xr = this.w4;
        } else { this.w1 = this.w2 = xl; this.w3 = this.w4 = xr; }
        if (crRate > 0) {
          if (Math.random() < crRate) this.crk += (Math.random() * 2 - 1) * 0.3;
          this.crk *= 0.55;
          xl += this.crk; xr += this.crk;
        }
        if (P.rumble > 0) {
          this.rm += (Math.random() * 2 - 1 - this.rm) * c40;
          xl += this.rm * P.rumble * 2.5; xr += this.rm * P.rumble * 2.5;
        }
      }
      L[i] = xl * eg;
      R[i] = xr * eg;
      this.p = p + this.vel * ratio;
      if (this.dead) { for (let j = i + 1; j < L.length; j++) { L[j] = 0; R[j] = 0; } break; }
    }
    this.tick += L.length;
    if (this.dead) { this.port.postMessage({ type: 'done' }); return false; }
    if (this.tick >= 1024) {
      this.tick = 0;
      this.port.postMessage({ type: 'pos', ph: (this.p - this.ls) / this.n, rep: this.rep, ls: this.ls, v: this.vel / (this.rate || 1), t: currentTime });
    }
    return true;
  }
}
registerProcessor('vinyl-processor', VinylProcessor);
