/*
 * VOID, the no-input mixer from unPOINT (https://github.com/circuloponto/unPOINT), used here under that project's
 * GNU General Public License v3. The engine class is unchanged; the state module has only had its TypeScript types removed.
 */
/**
 * VOID: a no-input mixer. Eight channel models feed themselves and one another through an 8 x 8 matrix; nothing comes in from
 * outside. Each channel is a gain stage with its own nonlinearity, a core (filter, delay, comb, noise, modulator, all-pass
 * chain, drifting filter), a coupling capacitor (DC blocker), a limited bandwidth and a rail (finite headroom). The matrix
 * reads every channel's previous sample, so the feedback has an explicit one-sample state separation and never relies on a
 * cyclic Web Audio graph. A tiny noise floor in every channel is what wakes the network up.
 *
 * Plain JavaScript, loaded as text into an AudioWorklet (src/dsp/void/worklet.ts). Everything is allocated in the
 * constructor; the render loop allocates nothing except the picture sent to the page about 30 times a second.
 *
 * Messages in: ext (level of an outside sound, see worklet.ts), set (all values, in physical units, from src/dsp/void/void-state.ts), run, mute, cut, scope, freeze,
 * release, fzlevel, fzget, jack (a cable plugged into or pulled out of a matrix cell), touch (a finger on a jack tip), kill. Messages out: viz (meters, scope, freeze position), fz (the frozen loop, on request).
 */
const VN = 8;
const DMAX = 1 << 17;
const DMASK = DMAX - 1;
const SCN = 8192;

class VoidEngine {
  constructor(sr) {
    this.sr = sr;
    this.post = null;
    this.dead = false;
    const f = () => new Float64Array(VN);
    // targets (T) set from the page and the smoothed values (C) the sound uses
    this.gT = f(); this.gC = f(); // input gain, linear
    this.fT = f(); this.fC = f(); // frequency in Hz (Memory: delay time in seconds)
    this.rT = f(); this.rC = f(); // resonance 0..1
    this.dT = f(); this.dC = f(); // drive 0..1
    this.mdT = f(); this.mdC = f(); // modulation depth, noise amount 0..1
    this.rtT = f(); this.rtC = f(); // rate in Hz (Modulator: FM depth 0..1)
    this.lvT = f(); this.lvC = f(); // output level to the master, linear, mute and solo included
    this.enT = f(); this.enC = f(); // channel present in the network, 0 or 1
    this.panT = f(); this.panC = f(); this.pl = f(); this.pr = f();
    this.mT = new Float64Array(64); this.mC = new Float64Array(64); // matrix, row = from, column = to
    this.insT = 0; this.insC = 0;
    this.extT = 0; this.extC = 0; // an outside sound fed to every channel (0 = the no-input mixer it always was)
    for (let i = 0; i < VN; i++) { this.gT[i] = this.gC[i] = 1; this.fT[i] = this.fC[i] = 440; this.enT[i] = this.enC[i] = 1; this.pl[i] = this.pr[i] = Math.SQRT1_2; }
    this.fT[2] = this.fC[2] = 0.2; // the Memory's value is a time in seconds

    // the channel states
    this.s = f(); this.sN = f();
    this.ic1 = f(); this.ic2 = f(); this.lp = 0;
    this.dcx = f(); this.dcy = f(); this.bw = f(); this.env = f(); this.damp = f();
    this.ph = f(); this.car = f(); this.apy = f(); this.ap = new Float64Array(VN * 4); this.crk = f();
    this.waT = f(); this.waC = f(); this.wbT = f(); this.wbC = f(); this.wcnt = f(); this.wk = f();
    this.dr = f(); this.drC = f();
    // cables: contact bounce per matrix cell, and per channel the pop (a coupling capacitor charging) and mains hum
    this.jk = new Int32Array(64); this.jkNext = new Int32Array(64); this.jkSt = new Uint8Array(64); this.jkAmt = new Float64Array(64); this.jkFinal = new Float64Array(64); this.jkN = 0;
    this.pop = f(); this.hum = f(); this.humA = f(); this.humPh = 0; this.humHz = 50;
    this.buf = Array.from({ length: VN }, () => new Float32Array(DMAX));
    this.wi = 0;

    // every channel is a little different, the same way every time (a seeded generator)
    let seed = 0x5eed1234;
    const sr01 = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    this.vb = f(); this.vf = f(); this.nf = f(); this.bwA = f(); this.leak = f(); this.tb = f();
    for (let i = 0; i < VN; i++) {
      this.vb[i] = (sr01() - 0.5) * 0.08 + (i === 1 ? 0.18 : 0); // asymmetry: the Saturator leans hardest
      this.vf[i] = 1 + (sr01() - 0.5) * 0.06; // component tolerance, about 3 %
      this.nf[i] = 1.2e-5 * (0.6 + sr01() * 0.8); // the noise floor that wakes the network
      const bwHz = Math.min(13000 + sr01() * 6000, sr * 0.42);
      this.bwA[i] = 1 - Math.exp((-2 * Math.PI * bwHz) / sr);
      this.leak[i] = (sr01() - 0.5) * 4e-5; // a little DC that the coupling capacitor has to deal with
    }
    this.rng = 0x9e3779b9;

    // sample-rate dependent coefficients
    const tc = (sec) => 1 - Math.exp(-1 / (sec * sr));
    this.sm = tc(0.015); this.smSlow = tc(0.12); this.smDr = tc(0.08);
    this.dcR = 1 - (2 * Math.PI * 8) / sr;
    this.ea = tc(0.002); this.er = tc(0.12);
    this.mdamp = 1 - Math.exp((-2 * Math.PI * 4500) / sr);
    this.cdamp = 1 - Math.exp((-2 * Math.PI * 7000) / sr);
    this.runUp = tc(0.4); this.runDn = tc(0.05); this.muteK = tc(0.01); this.cutDn = tc(0.004); this.cutUp = tc(0.08);
    this.popK = Math.exp(-1 / (0.03 * sr)); this.humK = Math.exp(-1 / (0.09 * sr));
    this.fzK = tc(0.02); this.limRel = tc(0.15); this.cAtt = tc(0.005); this.cRel = tc(0.15);

    // run, mute, cut
    this.runT = 0; this.run = 0; this.flushed = true;
    this.muteT = 1; this.muteC = 1;
    this.cutT = 1; this.cutC = 1; this.cutFlushed = false;

    // master
    this.ms = { level: 0.25, hp: 20, lp: 18000, sat: 0, comp: 0, thr: 0.25 };
    this.mlv = 0.25; this.msat = 0; this.mhp = 20; this.mlp = 18000;
    this.hpL = 0; this.hpR = 0; this.l1 = 0; this.l2 = 0; this.r1 = 0; this.r2 = 0;
    this.cenv = 0; this.lim = 1; this.grMin = 1;

    // freeze: a ten-second memory of the master (before the master level) and the frozen loop
    this.ringN = Math.ceil(sr * 10);
    this.ringL = new Float32Array(this.ringN); this.ringR = new Float32Array(this.ringN); this.ri = 0;
    this.fzMax = Math.ceil(sr * 8.2);
    this.fzL = new Float32Array(this.fzMax); this.fzR = new Float32Array(this.fzMax);
    this.fzOn = false; this.fzLen = 0; this.fzX = 0; this.fzP = 0; this.fzT = 0; this.fzC = 0; this.fzLevel = 0.8; this.fzPending = 0;

    // pictures for the page
    this.sc = new Float32Array(SCN); this.scW = 0; this.scSrc = 0; this.scSt = 2;
    this.pin = new Float64Array(VN); this.pout = new Float64Array(VN); this.rs = new Float64Array(VN);
    this.mpl = 0; this.mpr = 0; this.vc = 0; this.vn = 0; this.vEvery = Math.round(sr / 30);
  }

  rnd() { // white noise -1..1, xorshift
    let x = this.rng; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.rng = x >>> 0;
    return this.rng / 2147483648 - 1;
  }

  msg(d) {
    if (!d || typeof d !== 'object') return;
    const num = (x, a, b, dflt) => (typeof x === 'number' && Number.isFinite(x) ? (x < a ? a : x > b ? b : x) : dflt);
    switch (d.t) {
      case 'set': {
        const put = (src, dst, a, b) => { if (src && src.length === VN) for (let i = 0; i < VN; i++) dst[i] = num(src[i], a, b, dst[i]); };
        put(d.g, this.gT, 0, 100); put(d.f, this.fT, 0.0005, 20000); put(d.r, this.rT, 0, 1); put(d.d, this.dT, 0, 1);
        put(d.md, this.mdT, 0, 1); put(d.rt, this.rtT, 0, 40); put(d.lv, this.lvT, 0, 4); put(d.en, this.enT, 0, 1); put(d.pan, this.panT, -1, 1);
        if (d.m && d.m.length === 64) for (let k = 0; k < 64; k++) this.mT[k] = num(d.m[k], -2, 2, this.mT[k]); // a connection never exceeds 2
        this.insT = num(d.ins, 0, 1, this.insT);
        if (d.ms) {
          const m = d.ms, o = this.ms;
          o.level = num(m.level, 0, 4, o.level); o.hp = num(m.hp, 10, 2000, o.hp); o.lp = num(m.lp, 100, 20000, o.lp);
          o.sat = num(m.sat, 0, 1, o.sat); o.comp = m.comp ? 1 : 0; o.thr = num(m.thr, 0.001, 1, o.thr);
        }
        break;
      }
      case 'run': this.runT = d.on ? 1 : 0; break;
      case 'ext': this.extT = num(d.v, 0, 4, this.extT); break;
      case 'mute': this.muteT = d.on ? 0 : 1; break;
      case 'cut': this.cutT = d.on ? 0 : 1; if (d.on) this.cutFlushed = false; break;
      case 'scope': this.scSrc = num(d.src, 0, VN, 0) | 0; this.scSt = num(d.st, 1, 16, 2) | 0; break;
      case 'freeze': this.fzPending = num(d.len, 0.25, 8, 2); this.fzT = 0; if (!this.fzOn) this.capture(); break;
      case 'release': this.fzT = 0; this.fzPending = 0; break;
      case 'fzlevel': this.fzLevel = num(d.v, 0, 2, this.fzLevel); break;
      case 'fzget': this.sendFrozen(); break;
      case 'jack': { // plugging or pulling a cable: the contacts bounce, the capacitor pops, sometimes the tip hums
        const k = num(d.k, 0, 63, -1) | 0, amt = num(d.amt, -2, 2, 0);
        if (k < 0) break;
        const i = k & 7, sr = this.sr, plug = !!d.plug, u = () => this.rnd() * 0.5 + 0.5;
        if (this.jk[k] === 0) this.jkN++;
        this.jk[k] = Math.round(sr * (plug ? 0.015 + u() * 0.05 : 0.005 + u() * 0.03));
        this.jkNext[k] = 1; this.jkSt[k] = plug ? 0 : 1; this.jkAmt[k] = plug ? amt : this.mC[k] || amt; this.jkFinal[k] = plug ? amt : 0;
        this.pop[i] += (this.rnd() < 0 ? -1 : 1) * (plug ? 0.35 + u() * 0.6 : 0.2 + u() * 0.4);
        if (u() < (plug ? 0.6 : 0.3)) { this.hum[i] = 1; this.humA[i] = 0.15 + u() * 0.35; }
        break;
      }
      case 'touch': { const i = num(d.i, 0, 7, -1) | 0; if (i >= 0) { this.hum[i] = 1; this.humA[i] = 0.4; this.pop[i] += this.rnd() * 0.3; } break; }
      case 'hz': this.humHz = d.v === 60 ? 60 : 50; break;
      case 'kill': this.dead = true; break;
    }
  }

  /** copies the last seconds of the master into the frozen loop, with a little extra before it for the loop crossfade */
  capture() {
    const sr = this.sr, L = Math.max(Math.round(this.fzPending * sr), 64), C = Math.min(Math.round(0.06 * sr), L >> 2), tot = L + C;
    const n = this.ringN;
    let p = (this.ri - tot + n * 2) % n;
    for (let k = 0; k < tot; k++) { this.fzL[k] = this.ringL[p]; this.fzR[k] = this.ringR[p]; p++; if (p === n) p = 0; }
    this.fzLen = L; this.fzX = C; this.fzP = C; this.fzOn = true; this.fzT = 1; this.fzPending = 0;
  }

  sendFrozen() {
    if (!this.fzOn || !this.post) { if (this.post) this.post({ t: 'fz', none: true }); return; }
    const L = this.fzLen, C = this.fzX, l = new Float32Array(L), r = new Float32Array(L);
    for (let k = 0; k < L; k++) {
      const p = C + k;
      if (p >= L) { const q = p - L, t = q / C, a = Math.cos(t * Math.PI / 2), b = Math.sin(t * Math.PI / 2); l[k] = this.fzL[p] * a + this.fzL[q] * b; r[k] = this.fzR[p] * a + this.fzR[q] * b; }
      else { l[k] = this.fzL[p]; r[k] = this.fzR[p]; }
    }
    this.post({ t: 'fz', l, r, rate: this.sr }, [l.buffer, r.buffer]);
  }

  /** clears what circulates inside the channels: filters, delays, combs, envelopes */
  flushCh() {
    for (let i = 0; i < VN; i++) {
      this.pop[i] = this.hum[i] = 0;
      this.s[i] = this.sN[i] = this.ic1[i] = this.ic2[i] = this.dcx[i] = this.dcy[i] = this.bw[i] = this.env[i] = this.damp[i] = this.apy[i] = this.crk[i] = 0;
      this.buf[i].fill(0);
    }
    this.ap.fill(0);
  }

  flush() {
    this.flushCh();
    this.hpL = this.hpR = this.l1 = this.l2 = this.r1 = this.r2 = this.cenv = 0; this.lim = 1;
    this.fzOn = false; this.fzC = 0; this.fzT = 0;
  }

  resetCh(i) {
    this.s[i] = this.ic1[i] = this.ic2[i] = this.dcx[i] = this.dcy[i] = this.bw[i] = this.env[i] = this.damp[i] = this.apy[i] = this.crk[i] = 0;
    for (let q = 0; q < 4; q++) this.ap[i * 4 + q] = 0;
    this.buf[i].fill(0);
  }

  /** Simper's state-variable filter with saturating integrators (so it can self-oscillate and stay bounded); returns band, leaves low in this.lp */
  svf(i, fq, k, v0, lim) {
    const fmax = this.sr * 0.45;
    if (fq < 8) fq = 8; else if (fq > fmax) fq = fmax;
    const g = Math.tan((Math.PI * fq) / this.sr);
    const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
    const ic1 = this.ic1[i], ic2 = this.ic2[i];
    const v3 = v0 - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
    this.ic1[i] = lim * Math.tanh((2 * v1 - ic1) / lim);
    this.ic2[i] = lim * Math.tanh((2 * v2 - ic2) / lim);
    this.lp = v2;
    return v1;
  }

  /** reads a channel's delay line, linear interpolation */
  rd(i, dp) {
    if (dp < 2) dp = 2; else if (dp > DMAX - 4) dp = DMAX - 4;
    const rp = this.wi - dp + DMAX, i0 = Math.floor(rp), fr = rp - i0, b = this.buf[i];
    return b[i0 & DMASK] * (1 - fr) + b[(i0 + 1) & DMASK] * fr;
  }

  process(L, R, len, IL, IR) {
    const sr = this.sr;
    if (this.runT === 0 && this.run < 1e-4) {
      for (let n = 0; n < len; n++) { L[n] = 0; if (R !== L) R[n] = 0; }
      if (!this.flushed) { this.flush(); this.flushed = true; }
      this.run = 0;
      this.tick(len);
      return;
    }
    this.flushed = false;

    // ---- once a block: drifts, random walks, pan, master coefficients
    const ins = this.insC += (this.insT - this.insC) * 0.05;
    for (let i = 0; i < VN; i++) {
      this.dr[i] = this.dr[i] * 0.998 + this.rnd() * 0.02; // slow drift of every channel, scaled by Instability
      const wr = i === 5 ? 0.25 : this.rtC[i] > 0.01 ? this.rtC[i] : 0.01; // how often the walks pick a new place
      this.wcnt[i] -= len;
      if (this.wcnt[i] <= 0) { this.waT[i] = this.rnd(); this.wbT[i] = this.rnd(); this.wcnt[i] += sr / wr; }
      this.wk[i] = 1 - Math.exp((-2 * Math.PI * wr * 0.7) / sr);
      this.panC[i] += (this.panT[i] - this.panC[i]) * 0.2;
      const a = ((this.panC[i] + 1) * Math.PI) / 4;
      this.pl[i] = Math.cos(a); this.pr[i] = Math.sin(a);
      this.tb[i] = Math.tanh(this.vb[i]);
      if (i === 7 && this.rnd() * 0.5 + 0.5 < this.dC[7] * 0.06) this.crk[7] += this.rnd() * 0.5 * this.dC[7]; // a crackle, like a dirty pot
    }
    const ms = this.ms;
    this.mhp += (ms.hp - this.mhp) * 0.1; this.mlp += (ms.lp - this.mlp) * 0.1; this.msat += (ms.sat - this.msat) * 0.1;
    const hpA = 1 - Math.exp((-2 * Math.PI * this.mhp) / sr);
    const lg = Math.tan((Math.PI * Math.min(this.mlp, sr * 0.45)) / sr), lk = Math.SQRT2;
    const la1 = 1 / (1 + lg * (lg + lk)), la2 = lg * la1, la3 = lg * la2;
    const satOn = this.msat > 0.002, sdr = 1 + this.msat * 8, sNorm = 1 / Math.sqrt(sdr);
    const comp = ms.comp, thr = ms.thr;

    const s = this.s, sN = this.sN, mC = this.mC, mT = this.mT, sm = this.sm;
    const TWO_PI = Math.PI * 2;

    for (let n = 0; n < len; n++) {
      // ---- smoothing of every value
      for (let k = 0; k < 64; k++) mC[k] += (mT[k] - mC[k]) * sm;
      if (this.jkN > 0) for (let k = 0; k < 64; k++) { // cables in motion: the connection snaps on and off, unsmoothed
        if (this.jk[k] === 0) continue;
        if (--this.jkNext[k] <= 0) {
          this.jkSt[k] ^= 1;
          this.jkNext[k] = 8 + ((this.rnd() * 0.5 + 0.5) * sr * 0.004) | 0;
          mC[k] = mT[k] = this.jkSt[k] ? this.jkAmt[k] : 0;
          this.pop[k & 7] += this.rnd() * 0.12; // every contact is a small crackle
        }
        if (--this.jk[k] === 0) { mC[k] = mT[k] = this.jkFinal[k]; this.jkN--; }
      }
      this.humPh += this.humHz / sr; if (this.humPh >= 1) this.humPh -= 1;
      const buzz = Math.tanh(3 * Math.sin(TWO_PI * this.humPh)) + 0.3 * Math.sin(TWO_PI * 3 * this.humPh);
      for (let i = 0; i < VN; i++) {
        this.gC[i] += (this.gT[i] - this.gC[i]) * sm;
        this.fC[i] += (this.fT[i] - this.fC[i]) * (i === 2 ? this.smSlow : sm); // the Memory's time slides like tape
        this.rC[i] += (this.rT[i] - this.rC[i]) * sm;
        this.dC[i] += (this.dT[i] - this.dC[i]) * sm;
        this.mdC[i] += (this.mdT[i] - this.mdC[i]) * sm;
        this.rtC[i] += (this.rtT[i] - this.rtC[i]) * sm;
        this.lvC[i] += (this.lvT[i] - this.lvC[i]) * sm;
        this.enC[i] += (this.enT[i] - this.enC[i]) * sm;
        this.drC[i] += (this.dr[i] - this.drC[i]) * this.smDr;
        this.waC[i] += (this.waT[i] - this.waC[i]) * this.wk[i];
        this.wbC[i] += (this.wbT[i] - this.wbC[i]) * this.wk[i];
      }
      this.run += (this.runT - this.run) * (this.runT > this.run ? this.runUp : this.runDn);
      this.muteC += (this.muteT - this.muteC) * this.muteK;
      this.cutC += (this.cutT - this.cutC) * (this.cutT > this.cutC ? this.cutUp : this.cutDn);
      const cut = this.cutC;
      this.extC += (this.extT - this.extC) * sm;
      const ext = IL && this.extC > 1e-6 ? (IL[n] + (IR ? IR[n] : IL[n])) * 0.5 * this.extC : 0;

      let oL = 0, oR = 0;
      for (let i = 0; i < VN; i++) {
        // ---- what reaches this channel: the matrix (previous samples), its noise floor and a little DC
        let x = 0;
        for (let j = 0; j < VN; j++) x += mC[j * 8 + i] * s[j];
        x = x * cut + this.rnd() * this.nf[i] + this.leak[i] + ext;
        if (this.pop[i] !== 0) { x += this.pop[i]; this.pop[i] *= this.popK; if (this.pop[i] < 1e-6 && this.pop[i] > -1e-6) this.pop[i] = 0; }
        if (this.hum[i] > 0) { x += buzz * this.humA[i] * this.hum[i]; this.hum[i] *= this.humK; if (this.hum[i] < 1e-4) this.hum[i] = 0; }

        const dri = this.drC[i] * ins;
        const g = this.gC[i] * (1 + dri * 0.15), r = this.rC[i], d = this.dC[i], md = this.mdC[i], rt = this.rtC[i];
        const bias = this.vb[i] + dri * 0.1, tb = Math.tanh(bias);
        const fq = this.fC[i] * this.vf[i];
        const xg = x * g;
        const axg = xg < 0 ? -xg : xg;
        if (axg > this.pin[i]) this.pin[i] = axg;
        let c = 0;

        switch (i) {
          case 0: { // Oscillator: a band-pass whose integrators saturate; past about 90 % resonance it sings by itself
            this.ph[i] += rt / sr; if (this.ph[i] >= 1) this.ph[i] -= 1;
            const f0 = fq * Math.pow(2, md * Math.sin(TWO_PI * this.ph[i]) + dri * 0.5);
            const k = 2 * Math.pow(1 - r, 1.6) - 0.03 * r * r * r;
            const bp = this.svf(i, f0, k, Math.tanh(xg + bias) - tb, 3 - 2.4 * d);
            c = bp * (k < 0.1 ? 0.1 : k);
            break;
          }
          case 1: { // Saturator: compressed gain into a soft top and a hard bottom (even harmonics, a threshold), then a resonant tone filter
            const ax = x < 0 ? -x : x;
            this.env[i] += (ax - this.env[i]) * (ax > this.env[i] ? this.ea : this.er);
            let y = (xg / (1 + this.env[i] * d * 6)) * (1 + d * 24) + bias;
            y = y > 0 ? Math.tanh(y) : y < -0.55 ? -0.55 : y;
            this.svf(i, fq * Math.pow(2, dri * 0.5), 2 * Math.pow(1 - r, 1.6) + 0.06, y - tb, 4);
            c = this.lp;
            break;
          }
          case 2: { // Memory: a tape-like delay that loses its top, saturates as it is written, and wows
            this.ph[i] += rt / sr; if (this.ph[i] >= 1) this.ph[i] -= 1;
            const y = this.rd(i, fq * sr * (1 + md * 0.02 * Math.sin(TWO_PI * this.ph[i]) + dri * 0.03));
            this.damp[i] += (y - this.damp[i]) * this.mdamp;
            this.buf[i][this.wi] = Math.tanh((xg + this.damp[i] * r * 1.05 + bias * 0.3) * (1 + d * 3)) / (1 + d * 1.5);
            c = y;
            break;
          }
          case 3: { // Resonator: a comb tuned to a pitch, damped, saturating in its loop
            this.ph[i] += rt / sr; if (this.ph[i] >= 1) this.ph[i] -= 1;
            const f0 = fq * Math.pow(2, md * 0.5 * Math.sin(TWO_PI * this.ph[i]) + dri * 0.5);
            const y = this.rd(i, sr / (f0 < 10 ? 10 : f0));
            this.damp[i] += (y - this.damp[i]) * this.cdamp;
            let v = xg * (1 - 0.8 * r) + this.damp[i] * r * 0.998 + bias * 0.05;
            v = Math.tanh(v * (1 + d * 4)) / (1 + d * 2);
            this.buf[i][this.wi] = v;
            c = v;
            break;
          }
          case 4: { // Noise: its own hiss plus what arrives, through a band-pass that wanders
            const k = Math.max(0.03, 2 * Math.pow(1 - r, 1.6));
            const bp = this.svf(i, fq * Math.pow(2, this.waC[i] + dri * 0.5), k, xg + this.rnd() * md * md * 0.8, 4);
            c = Math.tanh(bp * (k < 0.08 ? 0.08 : k) * (1 + d * 6));
            break;
          }
          case 5: { // Modulator: ring and amplitude modulation by a carrier that the incoming signal itself bends (FM), with slow gain drift
            let cp = this.car[i] + (fq * (1 + rt * x * 6)) / sr;
            cp -= Math.floor(cp);
            this.car[i] = cp;
            const am = 1 - md + md * Math.sin(TWO_PI * cp);
            c = (Math.tanh(xg * (1 + d * 4) + bias) - tb) * am * (1 + r * 0.8 * this.waC[i]);
            break;
          }
          case 6: { // Crossfeed: four all-passes that rotate phase, with their own recirculation, then a gentle saturation
            this.ph[i] += rt / sr; if (this.ph[i] >= 1) this.ph[i] -= 1;
            let f0 = fq * Math.pow(2, md * 1.5 * Math.sin(TWO_PI * this.ph[i]) + dri * 0.5);
            if (f0 > sr * 0.45) f0 = sr * 0.45;
            const t = Math.tan((Math.PI * f0) / sr), a = (t - 1) / (t + 1);
            let v = xg + this.apy[i] * r * 0.92;
            for (let q = 0; q < 4; q++) { const idx = i * 4 + q, y = a * v + this.ap[idx]; this.ap[idx] = v - a * y; v = y; }
            this.apy[i] = v;
            c = Math.tanh(v * (1 + d * 3) + bias) - tb;
            break;
          }
          default: { // Instability: a filter whose pitch, gain and lean wander, and whose pot crackles
            this.crk[i] *= 0.995;
            const gw = 1 + md * 0.5 * this.wbC[i];
            const bb = bias + 0.15 * md * this.wbC[i];
            const k = Math.max(0.005, 2 * Math.pow(1 - r, 1.6));
            const bp = this.svf(i, fq * Math.pow(2, this.waC[i] * md * 2 + dri), k, Math.tanh((x + this.crk[i]) * g * gw + bb) - Math.tanh(bb), 2.5);
            c = bp * (k < 0.1 ? 0.1 : k) + this.lp * 0.3;
          }
        }

        // ---- common to every channel: coupling capacitor, bandwidth, rail
        const y0 = c - this.dcx[i] + this.dcR * this.dcy[i];
        this.dcx[i] = c; this.dcy[i] = y0;
        this.bw[i] += (y0 - this.bw[i]) * this.bwA[i];
        let o = 1.6 * Math.tanh(this.bw[i] / 1.6);
        if (o !== o || this.ic1[i] !== this.ic1[i] || this.ic2[i] !== this.ic2[i]) { this.resetCh(i); o = 0; } // never let a NaN live
        o *= this.enC[i];
        sN[i] = o;
        const out = o * this.lvC[i];
        oL += out * this.pl[i]; oR += out * this.pr[i];
        const ao = out < 0 ? -out : out;
        if (ao > this.pout[i]) this.pout[i] = ao;
        this.rs[i] += o * o;
      }
      for (let i = 0; i < VN; i++) s[i] = sN[i];
      this.wi = (this.wi + 1) & DMASK;

      // ---- master: low cut, tone, saturation, compressor
      this.hpL += (oL - this.hpL) * hpA; oL -= this.hpL;
      this.hpR += (oR - this.hpR) * hpA; oR -= this.hpR;
      { const v3 = oL - this.l2, v1 = la1 * this.l1 + la2 * v3, v2 = this.l2 + la2 * this.l1 + la3 * v3; this.l1 = 2 * v1 - this.l1; this.l2 = 2 * v2 - this.l2; oL = v2; }
      { const v3 = oR - this.r2, v1 = la1 * this.r1 + la2 * v3, v2 = this.r2 + la2 * this.r1 + la3 * v3; this.r1 = 2 * v1 - this.r1; this.r2 = 2 * v2 - this.r2; oR = v2; }
      if (satOn) { oL = Math.tanh(oL * sdr) * sNorm; oR = Math.tanh(oR * sdr) * sNorm; }
      if (comp) {
        const pk = Math.max(oL < 0 ? -oL : oL, oR < 0 ? -oR : oR);
        this.cenv += (pk - this.cenv) * (pk > this.cenv ? this.cAtt : this.cRel);
        if (this.cenv > thr) { const cg = Math.pow(thr / this.cenv, 0.75); oL *= cg; oR *= cg; }
      }
      if (oL !== oL || oR !== oR) { oL = oR = 0; this.l1 = this.l2 = this.r1 = this.r2 = this.hpL = this.hpR = 0; }

      // the freeze memory hears the live network only
      this.ringL[this.ri] = oL; this.ringR[this.ri] = oR;
      if (++this.ri === this.ringN) this.ri = 0;

      // ---- frozen loop
      if (this.fzOn) {
        this.fzC += (this.fzT * this.fzLevel - this.fzC) * this.fzK;
        const p = this.fzP, Ln = this.fzLen, C = this.fzX;
        let fl, fr;
        if (p >= Ln) { const q = p - Ln, t = q / C, a = Math.cos(t * Math.PI / 2), b = Math.sin(t * Math.PI / 2); fl = this.fzL[p] * a + this.fzL[q] * b; fr = this.fzR[p] * a + this.fzR[q] * b; }
        else { fl = this.fzL[p]; fr = this.fzR[p]; }
        if (++this.fzP >= Ln + C) this.fzP = C;
        oL += fl * this.fzC; oR += fr * this.fzC;
        if (this.fzT === 0 && this.fzC < 1e-4) { this.fzOn = false; this.fzC = 0; if (this.fzPending > 0) this.capture(); }
      }

      // ---- level, run ramp, mute, then the safety limiter (protection, not a sound)
      this.mlv += (ms.level - this.mlv) * sm;
      const lv = this.mlv * this.run * this.muteC;
      oL *= lv; oR *= lv;
      const pk = Math.max(oL < 0 ? -oL : oL, oR < 0 ? -oR : oR), ceil = 0.89;
      const tgt = pk > ceil ? ceil / pk : 1;
      this.lim = tgt < this.lim ? tgt : this.lim + (1 - this.lim) * this.limRel;
      if (this.lim < this.grMin) this.grMin = this.lim;
      oL *= this.lim; oR *= this.lim;
      if (oL > 0.99) oL = 0.99; else if (oL < -0.99) oL = -0.99;
      if (oR > 0.99) oR = 0.99; else if (oR < -0.99) oR = -0.99;
      L[n] = R === L ? (oL + oR) * 0.5 : oL;
      if (R !== L) R[n] = oR;
      const aL = oL < 0 ? -oL : oL, aR = oR < 0 ? -oR : oR;
      if (aL > this.mpl) this.mpl = aL;
      if (aR > this.mpr) this.mpr = aR;

      this.sc[this.scW] = this.scSrc === 0 ? (oL + oR) * 0.5 : sN[this.scSrc - 1];
      this.scW = (this.scW + 1) & (SCN - 1);
    }

    // ---- when cut, empty what still circulates inside the channels
    if (this.cutT === 0 && this.cutC < 1e-3 && !this.cutFlushed) { this.flushCh(); this.cutFlushed = true; }
    this.vn += len;
    this.tick(len);
  }

  /** about 30 times a second: meters, the activity of every channel, the scope and the freeze position */
  tick(len) {
    this.vc += len;
    if (this.vc < this.vEvery || !this.post) return;
    const st = this.scSt, span = 512 * st, sc = this.sc, M = SCN - 1;
    let start = (this.scW - span - 1) & M;
    for (let back = 0; back < 2048; back++) { // a rising zero crossing, so the picture stands still
      const j = (this.scW - span - 1 - back) & M;
      if (sc[(j - 1) & M] <= 0 && sc[j] > 0) { start = j; break; }
    }
    const scope = new Float32Array(512);
    for (let q = 0; q < 512; q++) scope[q] = sc[(start + q * st) & M];
    const nrm = this.vn > 0 ? this.vn : 1;
    this.post({
      t: 'viz',
      pin: Array.from(this.pin), pout: Array.from(this.pout), rms: Array.from(this.rs, (v) => Math.sqrt(v / nrm)),
      mp: [this.mpl, this.mpr], gr: this.grMin, sc: scope,
      fz: this.fzOn ? (this.fzP - this.fzX) / this.fzLen : -1, fzLen: this.fzOn ? this.fzLen / this.sr : 0,
      run: this.run > 1e-4 || this.runT > 0, cut: this.cutT === 0, eff: Array.from(this.mC),
    }, [scope.buffer]);
    this.vc = 0; this.vn = 0;
    this.pin.fill(0); this.pout.fill(0); this.rs.fill(0); this.mpl = 0; this.mpr = 0; this.grMin = 1;
  }
}

/* what the page needs from void-state.ts: the studies, a random network, and the conversion to engine units */
const VOID = (() => {
  const NAMES = ["Oscillator", "Saturator", "Memory", "Resonator", "Noise", "Modulator", "Crossfeed", "Instability"];
  const SHORT = ["OSC", "SAT", "MEM", "RES", "NOI", "MOD", "XFD", "INS"];
  const ABOUT = [
    "a band-pass filter whose integrators saturate. Past about 90 % resonance it sings on its own; drive makes it saturate sooner and richer.",
    "gain into a soft top and a hard bottom (even harmonics and a threshold), compressed as it gets hot, then a resonant tone filter.",
    "a tape-like delay: it loses its top, saturates as it is written and wows. Changing the time slides the pitch of what is in it.",
    "a comb tuned to a pitch. Resonance is how long it rings; drive saturates the ringing.",
    "its own hiss plus what arrives, through a band-pass that wanders at the rate you set.",
    "ring or amplitude modulation by a carrier that the incoming signal bends (FM), with a slow drift of its gain.",
    "four all-passes that rotate the phase of what passes through, with their own recirculation. It redistributes rather than colours.",
    "a filter whose pitch, gain and lean wander. Drive makes its pot crackle."
  ];
  const hz = (x) => x >= 1e3 ? `${(x / 1e3).toFixed(x >= 1e4 ? 1 : 2)} kHz` : x >= 10 ? `${x.toFixed(0)} Hz` : `${x.toFixed(2)} Hz`;
  const pc = (v) => `${Math.round(v * 100)} %`;
  const fHz = (v) => 20 * Math.pow(900, v);
  const memT = (v) => 1e-3 * Math.pow(1500, v);
  const combHz = (v) => 30 * Math.pow(100, v);
  const carHz = (v) => 0.05 * Math.pow(6e4, v);
  const lfoHz = (v) => 0.02 * Math.pow(1e3, v);
  const gainDb = (v) => -24 + 60 * v;
  const lin = (db2) => Math.pow(10, db2 / 20);
  const sec = (s) => s >= 1 ? `${s.toFixed(2)} s` : `${(s * 1e3).toFixed(s < 0.01 ? 1 : 0)} ms`;
  const db = (a) => a <= 1e-4 ? "\u2212\u221E dB" : `${(20 * Math.log10(a)).toFixed(1)} dB`;
  const K = (label, show) => ({ label, show });
  const KNOBS = [
    { freq: K("freq", (v) => hz(fHz(v))), res: K("resonance", pc), drive: K("drive", pc), mod: K("vibrato", (v) => `\xB1${v.toFixed(2)} oct`), rate: K("vib rate", (v) => hz(lfoHz(v))) },
    { freq: K("tone", (v) => hz(fHz(v))), res: K("peak", pc), drive: K("drive", pc), mod: null, rate: null },
    { freq: K("time", (v) => sec(memT(v))), res: K("repeats", (v) => pc(v * 1.05)), drive: K("tape sat", pc), mod: K("wow", pc), rate: K("wow rate", (v) => hz(lfoHz(v))) },
    { freq: K("pitch", (v) => hz(combHz(v))), res: K("ring", pc), drive: K("drive", pc), mod: K("pitch mod", (v) => `\xB1${(v * 0.5).toFixed(2)} oct`), rate: K("mod rate", (v) => hz(lfoHz(v))) },
    { freq: K("band", (v) => hz(fHz(v))), res: K("narrow", pc), drive: K("drive", pc), mod: K("hiss", pc), rate: K("wander", (v) => hz(lfoHz(v))) },
    { freq: K("carrier", (v) => hz(carHz(v))), res: K("gain drift", pc), drive: K("drive", pc), mod: K("ring", (v) => v < 0.02 ? "off" : v > 0.98 ? "ring" : `AM ${pc(v)}`), rate: K("FM by input", pc) },
    { freq: K("phase centre", (v) => hz(fHz(v))), res: K("recirculate", pc), drive: K("drive", pc), mod: K("sweep", (v) => `\xB1${(v * 1.5).toFixed(2)} oct`), rate: K("sweep rate", (v) => hz(lfoHz(v))) },
    { freq: K("freq", (v) => hz(fHz(v))), res: K("resonance", pc), drive: K("crackle", pc), mod: K("wander", pc), rate: K("wander rate", (v) => hz(lfoHz(v))) }
  ];
  const showGain = (v) => `${gainDb(v) >= 0 ? "+" : ""}${gainDb(v).toFixed(1)} dB`;
  const showLevel = (v) => db(v * v * 1.41);
  const showPan = (v) => Math.abs(v) < 0.03 ? "centre" : v < 0 ? `L ${Math.round(-v * 100)}` : `R ${Math.round(v * 100)}`;
  const MASTER_SHOW = {
    level: (v) => db(v * v * 2),
    hp: (v) => hz(20 * Math.pow(50, v)),
    lp: (v) => hz(200 * Math.pow(100, v)),
    sat: pc,
    thr: (v) => `${(-6 - 30 * v).toFixed(0)} dB`
  };
  const MACROS = [
    { k: "fb", label: "Feedback", about: "scales every connection from \xD70 to \xD72 and every channel gain by \u22126 to +6 dB (middle = as set)" },
    { k: "res", label: "Resonance", about: "adds \u221240 % to +40 % to every channel's resonance, ring and repeats (middle = as set)" },
    { k: "cpl", label: "Coupling", about: "scales only the connections between different channels from \xD70 to \xD72; self-feedback is left alone (middle = as set)" },
    { k: "ins", label: "Instability", about: "slow drift of every channel's pitch (up to about \xB1\u215B octave), gain and lean, and adds to the Instability channel's wander" }
  ];
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const cellCurve = (c) => c * Math.abs(c);
  function toEngine(S) {
    const { mac } = S;
    const solo = S.ch.some((c) => c.solo && c.on);
    const fbS = mac.fb * 2, cplS = mac.cpl * 2, resO = (mac.res - 0.5) * 0.8, gO = (mac.fb - 0.5) * 12;
    const f = S.ch.map((c, i) => [fHz, fHz, memT, combHz, fHz, carHz, fHz, fHz][i](c.freq));
    return {
      t: "set",
      g: S.ch.map((c) => lin(gainDb(c.gain) + gO)),
      f,
      r: S.ch.map((c) => clamp(c.res + resO, 0, 1)),
      d: S.ch.map((c) => c.drive),
      md: S.ch.map((c, i) => i === 7 ? clamp(c.mod + mac.ins * 0.5, 0, 1) : c.mod),
      rt: S.ch.map((c, i) => i === 5 ? c.rate : lfoHz(c.rate)),
      lv: S.ch.map((c) => c.mute || solo && !c.solo ? 0 : c.level * c.level * 1.41),
      en: S.ch.map((c) => c.on ? 1 : 0),
      pan: S.ch.map((c) => c.pan),
      m: S.m.map((c, k) => clamp(cellCurve(c) * fbS * (k >> 3 === (k & 7) ? 1 : cplS), -2, 2)),
      ins: mac.ins,
      ms: { level: S.ms.level * S.ms.level * 2, hp: 20 * Math.pow(50, S.ms.hp), lp: 200 * Math.pow(100, S.ms.lp), sat: S.ms.sat, comp: S.ms.comp, thr: lin(-6 - 30 * S.ms.thr) }
    };
  }
  const cloneV = (s) => JSON.parse(JSON.stringify(s));
  function validV(o) {
    const s = o;
    return !!s && Array.isArray(s.ch) && s.ch.length === 8 && Array.isArray(s.m) && s.m.length === 64 && s.m.every((x) => typeof x === "number" && Number.isFinite(x)) && !!s.mac && typeof s.mac.fb === "number" && !!s.ms && typeof s.ms.level === "number" && s.ch.every((c) => typeof c.gain === "number" && typeof c.freq === "number" && typeof c.level === "number");
  }
  function lerpV(a, b, t) {
    const L = (x, y) => x + (y - x) * t, B = (x, y) => t < 0.5 ? x : y;
    return {
      ch: a.ch.map((c, i) => {
        const d = b.ch[i];
        return { on: B(c.on, d.on), mute: B(c.mute, d.mute), solo: B(c.solo, d.solo), gain: L(c.gain, d.gain), freq: L(c.freq, d.freq), res: L(c.res, d.res), drive: L(c.drive, d.drive), mod: L(c.mod, d.mod), rate: L(c.rate, d.rate), pan: L(c.pan, d.pan), level: L(c.level, d.level) };
      }),
      m: a.m.map((x, k) => L(x, b.m[k])),
      mac: { fb: L(a.mac.fb, b.mac.fb), res: L(a.mac.res, b.mac.res), cpl: L(a.mac.cpl, b.mac.cpl), ins: L(a.mac.ins, b.mac.ins) },
      ms: { level: L(a.ms.level, b.ms.level), hp: L(a.ms.hp, b.ms.hp), lp: L(a.ms.lp, b.ms.lp), sat: L(a.ms.sat, b.ms.sat), comp: B(a.ms.comp, b.ms.comp), thr: L(a.ms.thr, b.ms.thr) }
    };
  }
  const FREQ = [0.55, 0.6, 0.55, 0.4, 0.6, 0.3, 0.5, 0.5];
  const RES = [0.6, 0.3, 0.3, 0.8, 0.5, 0.2, 0.4, 0.6];
  const DRIVE = [0.2, 0.4, 0.2, 0.1, 0.1, 0.2, 0.1, 0.3];
  const MOD = [0, 0, 0.1, 0, 0.05, 0.5, 0.2, 0.3];
  const PAN = [-0.5, 0.5, -0.25, 0.25, -0.75, 0.75, 0, 0];
  function base() {
    return {
      ch: NAMES.map((_, i) => ({ on: true, mute: false, solo: false, gain: 0.45, freq: FREQ[i], res: RES[i], drive: DRIVE[i], mod: MOD[i], rate: 0.3, pan: PAN[i], level: 0.6 })),
      m: Array(64).fill(0),
      mac: { fb: 0.5, res: 0.5, cpl: 0.5, ins: 0.15 },
      ms: { level: 0.35, hp: 0, lp: 1, sat: 0, comp: false, thr: 0.4 }
    };
  }
  const O = 0, SA = 1, ME = 2, RE = 3, NO = 4, MO = 5, XF = 6, IN = 7;
  const study = (name, about, fn) => {
    const s = base();
    fn(s, (a, b, v) => {
      s.m[a * 8 + b] = v;
    }, (i, p) => {
      s.ch[i] = { ...s.ch[i], ...p };
    });
    return { name, about, S: s };
  };
  const STUDIES = [
    study("Barely Alive", "one channel just over the edge of oscillation, ringing a resonator and a memory, everything quiet", (s, c, ch) => {
      c(O, O, 0.72);
      c(O, RE, 0.3);
      c(RE, ME, 0.25);
      c(ME, O, 0.15);
      ch(O, { gain: 0.5, res: 0.55, level: 0.35 });
      ch(RE, { res: 0.85, level: 0.3 });
      ch(ME, { freq: 0.6, res: 0.35, level: 0.25 });
      s.ch.forEach((x, i) => {
        if (![O, RE, ME].includes(i)) x.level = 0.15;
      });
      s.ms.level = 0.3;
    }),
    study("Single Resonance", "the Noise channel excites one tuned comb that rings back into itself", (_s, c, ch) => {
      c(NO, RE, 0.6);
      c(RE, RE, 0.4);
      ch(NO, { mod: 0.3, level: 0.12, freq: 0.5, res: 0.3 });
      ch(RE, { res: 0.92, freq: 0.4, level: 0.7 });
    }),
    study("Closed Circuit", "Oscillator \u2192 Resonator \u2192 Memory \u2192 Saturator \u2192 Oscillator: a small loop that keeps itself going", (_s, c, ch) => {
      c(O, RE, 0.7);
      c(RE, ME, 0.7);
      c(ME, SA, 0.7);
      c(SA, O, 0.7);
      ch(SA, { drive: 0.3 });
      ch(ME, { freq: 0.55, res: 0.3 });
    }),
    study("Crossed Paths", "the Oscillator and the Instability channel feed each other with opposite polarity", (_s, c, ch) => {
      c(O, IN, 0.8);
      c(IN, O, -0.8);
      ch(O, { gain: 0.5 });
      ch(IN, { gain: 0.5, mod: 0.3 });
    }),
    study("Metallic Network", "a ringing comb and a short memory pass the sound back and forth, the Crossfeed twists it", (_s, c, ch) => {
      c(RE, ME, 0.6);
      c(ME, RE, 0.6);
      c(RE, XF, 0.5);
      c(XF, RE, -0.5);
      c(RE, RE, 0.3);
      ch(RE, { res: 0.95, freq: 0.55 });
      ch(ME, { freq: 0.3, res: 0.6 });
      ch(XF, { freq: 0.6, res: 0.7 });
    }),
    study("Saturated Equilibrium", "the Saturator feeds itself and argues with the Oscillator; the headroom holds it", (_s, c, ch) => {
      c(SA, SA, 0.55);
      c(SA, O, 0.5);
      c(O, SA, -0.5);
      ch(SA, { drive: 0.6, freq: 0.55, res: 0.5 });
    }),
    study("Unstable Field", "several channels lightly coupled, with restrained drift", (s, c, ch) => {
      c(O, ME, 0.5);
      c(ME, XF, 0.45);
      c(XF, IN, 0.5);
      c(IN, O, 0.4);
      c(MO, RE, 0.45);
      c(RE, MO, -0.4);
      c(NO, IN, 0.3);
      c(IN, MO, 0.35);
      ch(IN, { mod: 0.6, rate: 0.4 });
      ch(NO, { mod: 0.15 });
      s.mac.ins = 0.5;
    }),
    study("Collapse", "everything coupled hard, with both polarities. Protected by the limiter: keep your monitors low", (s, c, ch) => {
      const v = [[O, SA, 0.8], [SA, ME, 0.8], [ME, RE, -0.7], [RE, O, 0.8], [MO, O, -0.6], [XF, SA, 0.7], [IN, XF, 0.8], [SA, IN, -0.7], [NO, MO, 0.6], [O, O, 0.5]];
      v.forEach(([a, b, x]) => c(a, b, x));
      s.ch.forEach((x, i) => {
        ch(i, { gain: 0.65, drive: Math.max(x.drive, 0.7) });
      });
      s.mac.fb = 0.7;
      s.mac.ins = 0.4;
      s.ms.comp = true;
      s.ms.level = 0.28;
    })
  ];
  STUDIES.push(
    study("Sine Hush", "the Oscillator alone, resonance past the edge: a thin, nearly pure tone that wavers", (s, _c, ch) => {
      s.ch.forEach((x) => {
        x.level = 0;
      });
      ch(O, { res: 0.985, freq: 0.62, drive: 0.05, level: 0.35, mod: 0.01, rate: 0.15 });
      s.mac.ins = 0.25;
      s.ms.level = 0.3;
    }),
    study("High Squeal", "a high, brake-like whistle: the Oscillator feeds itself near 10 kHz while Instability nudges it", (_s, c, ch) => {
      c(O, O, 0.8);
      c(O, IN, 0.3);
      c(IN, O, 0.25);
      ch(O, { freq: 0.92, res: 0.88, gain: 0.5, level: 0.4 });
      ch(IN, { freq: 0.9, mod: 0.15, level: 0.15 });
    }),
    study("Low Throb", "a low oscillator through the Saturator, slowly amplitude-modulated", (_s, c, ch) => {
      c(O, O, 0.75);
      c(O, SA, 0.6);
      c(SA, MO, 0.6);
      c(MO, O, 0.2);
      ch(O, { freq: 0.15, res: 0.8 });
      ch(SA, { drive: 0.5, freq: 0.35 });
      ch(MO, { freq: 0.25, mod: 0.8, level: 0.7 });
    }),
    study("Hum Field", "the Noise excites the Modulator ringing at mains frequency; heavy, buzzing, grounded", (_s, c, ch) => {
      c(NO, MO, 0.7);
      c(MO, SA, 0.5);
      c(SA, MO, 0.35);
      ch(NO, { mod: 0.4, freq: 0.3, level: 0.05 });
      ch(MO, { freq: 0.52, mod: 1, rate: 0.2 });
      ch(SA, { drive: 0.6, freq: 0.4 });
    }),
    study("Tape Ghosts", "the Memory repeats itself almost forever, wowing, fed by a whisper of noise", (_s, c, ch) => {
      c(NO, ME, 0.4);
      c(ME, ME, 0.3);
      c(ME, XF, 0.4);
      ch(NO, { mod: 0.2, level: 0.05, freq: 0.7 });
      ch(ME, { freq: 0.75, res: 0.95, mod: 0.4, rate: 0.25, drive: 0.4, level: 0.7 });
      ch(XF, { res: 0.6, level: 0.4 });
    }),
    study("Pulse Machine", "a short, hot memory and the Saturator make a rhythm that speeds up and stutters", (_s, c, ch) => {
      c(SA, ME, 0.8);
      c(ME, SA, 0.7);
      c(ME, ME, 0.4);
      ch(SA, { drive: 0.7, freq: 0.5, res: 0.5 });
      ch(ME, { freq: 0.66, res: 0.6, drive: 0.5 });
    }),
    study("Glass", "a high comb rings almost without end, tapped by tiny noise", (_s, c, ch) => {
      c(NO, RE, 0.35);
      c(RE, RE, 0.3);
      c(RE, XF, 0.3);
      ch(NO, { mod: 0.12, level: 0, freq: 0.85 });
      ch(RE, { freq: 0.85, res: 0.97, level: 0.6 });
      ch(XF, { freq: 0.8, level: 0.3 });
    }),
    study("Comb Choir", "comb, all-passes and modulator pass a tone around and pull it apart", (_s, c, ch) => {
      c(RE, XF, 0.6);
      c(XF, MO, 0.6);
      c(MO, RE, 0.6);
      c(RE, RE, 0.25);
      ch(RE, { freq: 0.5, res: 0.9 });
      ch(XF, { mod: 0.4, rate: 0.2, res: 0.6 });
      ch(MO, { freq: 0.45, mod: 0.5, rate: 0.3 });
    }),
    study("Phase Drift", "the Oscillator through slowly sweeping all-passes and back: tones that bend and split", (_s, c, ch) => {
      c(O, XF, 0.75);
      c(XF, O, 0.7);
      c(XF, IN, 0.3);
      ch(O, { res: 0.7 });
      ch(XF, { mod: 0.7, rate: 0.15, res: 0.7 });
      ch(IN, { level: 0.3 });
    }),
    study("Crackle Bed", "a dirty pot and a little tape: dust, clicks and a faint tone underneath", (s, c, ch) => {
      c(IN, ME, 0.5);
      c(ME, IN, 0.4);
      c(NO, IN, 0.3);
      ch(IN, { drive: 0.95, mod: 0.5, res: 0.5, level: 0.6 });
      ch(ME, { freq: 0.5, res: 0.5, level: 0.4 });
      ch(NO, { mod: 0.1, level: 0.05 });
      s.mac.ins = 0.4;
    }),
    study("Ring of Eight", "every channel feeds the next in a circle; slow to wake, hard to predict", (s, c) => {
      for (let i = 0; i < 8; i++) c(i, (i + 1) % 8, i % 3 === 2 ? -0.6 : 0.6);
      s.mac.fb = 0.55;
    }),
    study("Dead Air", "almost nothing: weak connections just under the edge. Push Feedback slowly, or touch a jack", (s, c) => {
      c(O, RE, 0.45);
      c(RE, O, 0.45);
      c(ME, XF, 0.4);
      c(XF, ME, 0.4);
      s.mac.fb = 0.4;
    })
  );
  function randomV() {
    const s = base(), r = Math.random;
    const n = 3 + (r() * 5 | 0);
    for (let q = 0; q < n; q++) {
      const a = r() * 8 | 0, b = r() * 8 | 0;
      s.m[a * 8 + b] = (r() < 0.25 ? -1 : 1) * (0.35 + r() * 0.5);
    }
    s.ch.forEach((c, i) => {
      c.gain = 0.4 + r() * 0.15;
      c.freq = 0.15 + r() * 0.75;
      c.res = 0.3 + r() * 0.6;
      c.drive = r() * 0.6;
      c.mod = r() * 0.5;
      c.rate = r() * 0.6;
      c.pan = (r() - 0.5) * 1.6;
      c.level = 0.3 + r() * 0.4;
      if (i === 4) c.mod = r() * 0.3;
    });
    s.mac = { fb: 0.45 + r() * 0.15, res: 0.4 + r() * 0.2, cpl: 0.4 + r() * 0.3, ins: r() * 0.4 };
    return s;
  }
  const WN = 8 * 8 + 64 + 4 + 3;
  function wanderV(b, t, amt, ph, fr) {
    const o = cloneV(b);
    let q = 0;
    const w = (x, weight, lo, hi) => {
      const u = Math.sin(2 * Math.PI * fr[q] * t + ph[q]) * 0.65 + Math.sin(2 * Math.PI * fr[q] * 2.37 * t + ph[q] * 1.7) * 0.35;
      q++;
      return clamp(x + u * amt * weight * (hi - lo), lo, hi);
    };
    o.ch.forEach((c) => {
      c.gain = w(c.gain, 0.15, 0, 1);
      c.freq = w(c.freq, 0.8, 0, 1);
      c.res = w(c.res, 0.5, 0, 1);
      c.drive = w(c.drive, 0.6, 0, 1);
      c.mod = w(c.mod, 0.6, 0, 1);
      c.rate = w(c.rate, 0.6, 0, 1);
      c.pan = w(c.pan, 0.8, -1, 1);
      c.level = w(c.level, 0.3, 0, 1);
    });
    o.m = o.m.map((x) => {
      const v = w(Math.abs(x), 0.7, 0, 1);
      return x === 0 ? 0 : Math.sign(x) * Math.max(0.01, v);
    });
    o.mac.fb = w(o.mac.fb, 0.3, 0, 1);
    o.mac.res = w(o.mac.res, 0.5, 0, 1);
    o.mac.cpl = w(o.mac.cpl, 0.6, 0, 1);
    o.mac.ins = w(o.mac.ins, 0.6, 0, 1);
    o.ms.hp = w(o.ms.hp, 0.2, 0, 1);
    o.ms.lp = w(o.ms.lp, 0.3, 0, 1);
    o.ms.sat = w(o.ms.sat, 0.3, 0, 1);
    return o;
  }
  return { NAMES, STUDIES, randomV, toEngine, cloneV };
})();
