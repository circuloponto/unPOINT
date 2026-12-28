// Breathing loop: loops a region of a sound; the region's size and place can change while it plays.
// A short loop repeats faster, so an impact accelerates as the region shrinks. Fades at both edges of the region.
//
// Living loop: with every amount at 0 the loop is exact, as before. The amounts add
//   float    the playhead has inertia: a spring pulls it back to the exact loop, noise pushes it around
//   drift    each pass gets a slightly different level and brightness (a random walk pulled to the centre)
//   wander   each pass starts a little before or after the drawn region
//   split    the sound is read as two layers, bass and clicks, each with its own playhead
//   glide    a pitch glide inside a pass that still ends on time; rare large ones
//   events   a pass of the clicks is skipped, reversed or repeated in pieces
//   react    each click ducks the bass and dips its pitch
//   resonate clicks ring four tuned resonators
//   erode    each pass is written back into the sound, a little duller and softer
//   freeze   a moment is held as a drone of grains
//   scatter  at a transient the playhead may jump to another transient
//   throws   one pass of the clicks is sent to an echo
const TWO_PI = Math.PI * 2;
const CHORDS = [[1, 1.5, 2, 3], [1, 1.25, 1.5, 2], [1, 4 / 3, 2, 8 / 3], [1, 1.2, 1.5, 2.4]];
const KEYS = ['fi', 'fo', 'rate', 'rev', 'gain', 'smooth', 'float', 'wobble', 'pend', 'drift', 'wander', 'split', 'ratio', 'glide', 'glideCh', 'events', 'accent', 'react', 'reso', 'resoHz', 'erode', 'freeze', 'scatter', 'throwCh'];

function gauss() { return (Math.random() + Math.random() + Math.random() - 1.5) * 2; }
function clamp1(v) { return v < -1 ? -1 : v > 1 ? 1 : v; }
function findSlice(sl, p) {
  let lo = 0, hi = sl.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (sl[mid] <= p) lo = mid; else hi = mid - 1;
  }
  return lo;
}
function newLayer() {
  return {
    pos: 0, dir: 1,
    x: 0, v: 0, // float: seconds away from the exact loop, and speed away from 1
    shift: 0, // where this pass starts, in frames from the drawn start
    dS: 0, dL: 0, dF: 0, // random walks: start, level, filter
    lvl: 1, lvlT: 1, fm: 0, f0: 0, f1: 0,
    gd: 0, gT: 1, gt: 0, // glide depth, pass length and time in the pass, in output samples
    passRev: false, skip: false, thr: false, ratN: 1, ratLeft: 0,
    since: 0, pass: 0, last: 0, repLeft: 0,
    jf: 0, jTo: 0, si: -1, lastW: -1,
  };
}

class BreathProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ch = [];
    this.bsr = 44100;
    this.len = 0;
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
    // living loop
    this.float = 0; this.wobble = 0.4; this.pend = false; this.drift = 0; this.wander = 0;
    this.split = false; this.ratio = 1; this.glide = 0; this.glideCh = 0; this.events = 0; this.accent = 0;
    this.react = 0; this.reso = 0; this.resoHz = 110; this.erode = 0; this.freeze = 0; this.scatter = 0; this.throwCh = 0;
    this.lo = null; this.orig = null; this.slices = null;
    this.ly = [newLayer(), newLayer()]; // 0: the whole sound, or the clicks; 1: the bass
    this.wasSplit = false;
    this.envF = 0; this.envS = 0; this.refr = 0; this.d1 = 0; this.d2 = 0; this.dk = 1;
    this.rs = [0, 1, 2, 3].map(() => ({ a1: 0, a2: 0, g: 0, y1: 0, y2: 0 }));
    this.rx1 = 0; this.rx2 = 0; this.chord = 0; this.chordT = 0; this.resoKey = -1;
    this.fzC = 0; this.fzHold = 0; this.fzEnv = 0;
    this.grains = [0, 1, 2, 3].map(() => ({ p: 0, t: 0, n: 1, r: 1, pan: 0.5 }));
    const dn = Math.ceil(sampleRate * 1.2);
    this.dl = new Float32Array(dn); this.dr = new Float32Array(dn); this.dw = 0;
    this.dCur = 0.3; this.dTgt = 0.3; this.thrG = 0; this.lpL = 0; this.lpR = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'load') {
        this.ch = m.ch;
        this.bsr = m.sr;
        this.len = m.ch[0] ? m.ch[0].length : 0;
        this.ta = this.ca = 0;
        this.tb = this.cb = this.len;
        this.lo = null; this.slices = null;
        this.orig = this.erode > 0 ? this.ch.map((c) => c.slice()) : null;
        this.restart();
      } else if (m.type === 'lo') {
        this.lo = m.lo;
      } else if (m.type === 'slices') {
        this.slices = m.at && m.at.length > 2 ? m.at : null;
      } else if (m.type === 'heal') {
        if (this.orig) for (let c = 0; c < this.ch.length; c++) if (this.orig[c] && this.orig[c].length === this.ch[c].length) this.ch[c].set(this.orig[c]);
      } else if (m.type === 'set') {
        if (m.a !== undefined) { this.ta = Math.max(0, m.a * this.bsr); this.tb = Math.min(this.len, m.b * this.bsr); }
        for (const k of KEYS) if (m[k] !== undefined) this[k] = m[k];
        if (this.erode > 0 && !this.orig && this.ch.length) this.orig = this.ch.map((c) => c.slice());
        if (m.playing !== undefined) {
          if (m.playing && !this.playing) this.restart();
          this.playing = m.playing;
        }
      }
    };
    this.port.postMessage({ type: 'ready' });
  }

  restart() {
    for (const ly of this.ly) {
      const fresh = newLayer();
      for (const k in fresh) ly[k] = fresh[k];
      ly.pos = this.rev ? this.cb : this.ca;
    }
  }

  setReso() {
    const ratios = CHORDS[this.chord];
    for (let j = 0; j < 4; j++) {
      const f = Math.min(sampleRate * 0.45, Math.max(20, this.resoHz * ratios[j]));
      const r = Math.exp((-Math.PI * (f / 120)) / sampleRate);
      const q = this.rs[j];
      q.a1 = 2 * r * Math.cos((TWO_PI * f) / sampleRate);
      q.a2 = r * r;
      q.g = (1 - r * r) / 2;
    }
  }

  /** what the next pass of a layer will be: called each time its playhead reaches an edge */
  newPass(ly, q, T, a, span) {
    ly.pass++;
    const k = Math.min(1, T / 0.2); // very short loops pass many times a second: change them more slowly
    const sk = Math.sqrt(k);
    const slow = q === 1 ? 0.4 : 1;
    if (this.wander > 0) ly.dS = clamp1(ly.dS * (1 - 0.1 * k) + 0.3 * sk * gauss() * slow); else ly.dS = 0;
    if (this.drift > 0) {
      ly.dL = clamp1(ly.dL * (1 - 0.1 * k) + 0.3 * sk * gauss() * slow);
      ly.dF = clamp1(ly.dF * (1 - 0.1 * k) + 0.3 * sk * gauss() * slow);
    } else { ly.dL = 0; ly.dF = 0; }
    ly.shift = ly.dS * this.wander * span;
    ly.lvlT = Math.pow(10, (this.drift * 6 * ly.dL) / 20);
    if (q === 0 && this.accent > 1 && ly.pass % this.accent !== 0) ly.lvlT *= 0.6;
    ly.fm = this.drift * 0.8 * Math.max(0, ly.dF);
    // small glide: up then down, or down then up, so the pass still takes the same time
    ly.gd = 0; ly.gt = 0; ly.gT = Math.max(1, T * sampleRate);
    if (this.glide > 0 && (q === 0 || Math.random() < 0.3)) {
      const R = Math.pow(2, (this.glide * (q === 1 ? 0.4 : 1) * (Math.random() * 2 - 1)) / 1200);
      ly.gd = (R - 1) / (R + 1);
    }
    // events: more likely the longer nothing has happened, more likely every 4th pass, sometimes repeated
    ly.skip = false; ly.passRev = false; ly.ratN = 1; ly.ratLeft = 0; ly.thr = false;
    let ev = 0;
    if (ly.repLeft > 0) { ev = ly.last; ly.repLeft--; }
    else {
      ly.since++;
      const boost = Math.min(4, 0.3 + 0.25 * ly.since) * (ly.pass % 4 === 0 ? 2 : 1) * k;
      const pG = this.glideCh * boost;
      const pE = q === 0 ? this.events * boost : 0;
      const pT = q === 0 ? this.throwCh * boost : 0;
      const r = Math.random();
      if (r < pG) ev = 1;
      else if (r < pG + pE) ev = 2 + Math.floor(Math.random() * 3);
      else if (r < pG + pE + pT) ev = 5;
      if (ev) {
        ly.since = 0; ly.last = ev;
        if (ev !== 5 && Math.random() < 0.25) ly.repLeft = Math.random() < 0.5 ? 1 : 2;
      }
    }
    if (ev === 1) {
      const R = Math.pow(2, ((3 + Math.random() * 9) * (Math.random() < 0.5 ? -1 : 1)) / 12);
      ly.gd = (R - 1) / (R + 1);
    } else if (ev === 2) ly.skip = true;
    else if (ev === 3) ly.passRev = true;
    else if (ev === 4) { ly.ratN = 2 + Math.floor(Math.random() * 3); ly.ratLeft = ly.ratN - 1; }
    else if (ev === 5) { ly.thr = true; this.dTgt = Math.max(0.08, Math.min(0.9, T * 0.75)); }
    // freeze: hold one moment of the region as a drone for a few seconds
    if (q === 0 && this.freeze > 0 && this.fzHold <= 0 && this.fzEnv < 0.01 && Math.random() < this.freeze * 0.2 * k) {
      this.fzC = a + Math.random() * span;
      this.fzHold = Math.round((2 + 4 * Math.random()) * sampleRate * (0.5 + this.freeze));
      const N = Math.round(0.12 * sampleRate);
      for (let j = 0; j < 4; j++) {
        const g = this.grains[j];
        g.n = N; g.t = Math.floor((j * N) / 4); g.p = this.fzC; g.r = (this.rate * this.bsr) / sampleRate; g.pan = j / 3;
      }
    }
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const o2 = outputs[1];
    const SL = o2 && o2[0] ? o2[0] : null; // second output: the clicks alone (or the whole sound), for the convolution
    const SR = o2 && o2[0] ? (o2[1] || o2[0]) : null;
    const n = L.length;
    const c0 = this.ch[0];
    if (!c0 || this.len < 4) { L.fill(0); if (R !== L) R.fill(0); return true; }
    const c1 = this.ch[1] || c0;
    const len = this.len;
    const split = !!(this.split && this.lo && this.lo[0] && this.lo[0].length === len);
    const l0 = split ? this.lo[0] : null;
    const l1 = split ? (this.lo[1] && this.lo[1].length === len ? this.lo[1] : this.lo[0]) : null;
    const A = this.ly[0], B = this.ly[1];
    if (split && !this.wasSplit) {
      const fresh = newLayer();
      for (const key in fresh) B[key] = fresh[key];
      B.pos = A.pos; B.dir = A.dir;
    }
    this.wasSplit = split;
    const nl = split ? 2 : 1;
    const dt = 1 / sampleRate;
    const sqdt = Math.sqrt(dt);
    const k = 1 - Math.exp(-1 / (sampleRate * Math.max(0.002, this.smooth)));
    const base = (this.rate * this.bsr) / sampleRate;
    const sgn = this.rev ? -1 : 1;
    const lk = 1 - Math.exp(-1 / (sampleRate * 0.01));
    const lk3 = 1 - Math.exp(-1 / (sampleRate * 0.003));
    const want = this.playing ? 1 : 0;
    const f = Math.max(0, Math.min(1, this.float));
    const snap = 60 * (1 - f) * (1 - f);
    const damp = 2 * Math.sqrt(snap) + 0.5;
    const sig = this.wobble * 0.6 * f;
    const F = Math.max(8, Math.round(0.002 * sampleRate));
    const cfC = 1 - Math.exp((-TWO_PI * 1800) / sampleRate);
    const cfB = 1 - Math.exp((-TWO_PI * 250) / sampleRate);
    const eW = Math.max(0, Math.min(1, this.erode)) * 0.25;
    const cF = 1 - Math.exp(-1 / (sampleRate * 0.005));
    const cS = 1 - Math.exp(-1 / (sampleRate * 0.06));
    const k1 = Math.exp(-1 / (sampleRate * 0.03));
    const k2 = Math.exp(-1 / (sampleRate * 0.12));
    const refrN = Math.round(0.05 * sampleRate);
    const kd = 1 - Math.exp(-1 / (sampleRate * 0.1));
    const kfz = 1 - Math.exp(-1 / (sampleRate * 0.25));
    const sl = this.slices;
    const dn = this.dl.length;
    if (this.reso > 0 && this.resoKey !== this.resoHz + this.chord * 1e6) { this.resoKey = this.resoHz + this.chord * 1e6; this.setReso(); }

    for (let i = 0; i < n; i++) {
      this.level += (want - this.level) * lk;
      if (this.level < 1e-4 && !this.playing) { L[i] = 0; R[i] = 0; continue; }
      this.ca += (this.ta - this.ca) * k;
      this.cb += (this.tb - this.cb) * k;
      if (this.cb - this.ca < 2) this.cb = this.ca + 2;
      const a = this.ca, span = this.cb - a;
      const T = span / (this.bsr * Math.max(0.01, this.rate)); // seconds one pass takes
      let oL = 0, oR = 0, kL = 0, kR = 0;

      for (let q = 0; q < nl; q++) {
        const ly = this.ly[q];
        const lenMul = q === 0 && split ? this.ratio : 1;
        // this layer's region for this pass
        let lspan = Math.max(2, (span * lenMul) / ly.ratN);
        let la = a + ly.shift;
        let lb = la + lspan;
        if (la < 0) { la = 0; lb = lspan; }
        if (lb > len) { lb = len; la = Math.max(0, len - lspan); }
        lspan = lb - la;

        // float: a spring pulls the playhead back to the exact loop, noise pushes it around
        if (f > 0) {
          ly.x += ly.v * dt;
          ly.v += (-snap * ly.x - damp * ly.v) * dt + sig * (q === 1 ? 0.25 : 1) * gauss() * sqdt;
          if (ly.v < -0.9) ly.v = -0.9; else if (ly.v > 3) ly.v = 3;
        } else if (ly.x !== 0 || ly.v !== 0) {
          // float released: come back to the exact loop quickly, then be exact again
          const per = lspan / (this.bsr * Math.max(0.01, this.rate));
          if (per < 1e-4) { ly.x = 0; ly.v = 0; }
          else {
            if (ly.x > per / 2 || ly.x < -per / 2) ly.x -= Math.round(ly.x / per) * per;
            ly.x += ly.v * dt;
            ly.v += (-900 * ly.x - 60 * ly.v) * dt;
            if (ly.v < -0.9) ly.v = -0.9; else if (ly.v > 3) ly.v = 3;
            if (Math.abs(ly.x) < 1e-5 && Math.abs(ly.v) < 1e-4) { ly.x = 0; ly.v = 0; }
          }
        }
        let m = 1 + ly.v;
        if (ly.gd !== 0) { const u = ly.gt < ly.gT ? ly.gt / ly.gT : 1; m *= 1 + ly.gd * (1 - 2 * u); }
        ly.gt++;
        if (q === 1 && this.react > 0) m *= 1 - this.react * 0.08 * (this.d1 - this.d2);
        if (m < 0.05) m = 0.05;
        if (!this.pend) ly.dir = 1;

        // edges
        let p = ly.pos;
        const edge = p >= lb ? 1 : p < la ? -1 : 0;
        if (edge !== 0) {
          const over = edge > 0 ? p - lb : la - p;
          const oldA = la, oldB = lb;
          if (ly.ratLeft > 0) ly.ratLeft--;
          else this.newPass(ly, q, T * lenMul, a, span);
          lspan = Math.max(2, (span * lenMul) / ly.ratN);
          la = a + ly.shift;
          lb = la + lspan;
          if (la < 0) { la = 0; lb = lspan; }
          if (lb > len) { lb = len; la = Math.max(0, len - lspan); }
          lspan = lb - la;
          const s1 = sgn * (ly.passRev ? -1 : 1);
          if (this.pend) {
            // turn around
            p = edge > 0 ? oldB - over : oldA + over;
            ly.dir = edge > 0 ? -s1 : s1;
          } else {
            p = s1 > 0 ? la + (over % lspan) : lb - (over % lspan);
          }
          if (p >= lb) p = lb - 1e-3;
          if (p < la) p = la;
        }
        const sd = sgn * (ly.passRev ? -1 : 1) * ly.dir;

        // scatter: at a transient, sometimes jump to another transient inside the region
        if (q === 0 && sl && this.scatter > 0 && sd > 0 && ly.jf === 0) {
          let si = ly.si;
          if (si < 0 || si >= sl.length || p < sl[si] || (si + 2 < sl.length && p >= sl[si + 2])) si = findSlice(sl, p);
          else if (si + 1 < sl.length && p >= sl[si + 1]) {
            si++;
            if (Math.random() < this.scatter * 0.5) {
              for (let t = 0; t < 6; t++) {
                const j = Math.floor(Math.random() * sl.length);
                if (j !== si && sl[j] >= la && sl[j] < lb - F * 4) { ly.jTo = sl[j]; ly.jf = -F; break; }
              }
            }
          }
          ly.si = si;
        }
        let jg = 1;
        if (ly.jf < 0) {
          jg = -ly.jf / F;
          ly.jf++;
          if (ly.jf === 0) { p = Math.max(la, Math.min(lb - 1, ly.jTo)); ly.si = -1; ly.jf = F; jg = 0; }
        } else if (ly.jf > 0) { jg = 1 - ly.jf / F; ly.jf--; }

        // the fades at the two edges of the region
        let fi = this.fi * this.bsr, fo = this.fo * this.bsr;
        if (fi + fo > lspan) { const s = lspan / (fi + fo); fi *= s; fo *= s; }
        let g = 1;
        if (fi > 0) g = Math.min(g, (p - la) / fi);
        if (fo > 0) g = Math.min(g, (lb - p) / fo);
        g = Math.max(0, Math.min(1, g));

        // read
        let i0 = Math.floor(p);
        if (i0 < 0) i0 = 0; else if (i0 > len - 1) i0 = len - 1;
        let fr = p - i0;
        if (fr < 0) fr = 0; else if (fr > 1) fr = 1;
        const i1 = i0 + 1 < len ? i0 + 1 : len - 1;
        let xl, xr;
        if (!split) {
          xl = c0[i0] + (c0[i1] - c0[i0]) * fr;
          xr = c1[i0] + (c1[i1] - c1[i0]) * fr;
        } else if (q === 0) {
          const h0 = c0[i0] - l0[i0], h1 = c0[i1] - l0[i1];
          const j0 = c1[i0] - l1[i0], j1 = c1[i1] - l1[i1];
          xl = h0 + (h1 - h0) * fr;
          xr = j0 + (j1 - j0) * fr;
        } else {
          xl = l0[i0] + (l0[i1] - l0[i0]) * fr;
          xr = l1[i0] + (l1[i1] - l1[i0]) * fr;
        }

        // erode: write this moment back a little duller and softer (it can never grow)
        if (q === 0 && eW > 0 && i0 !== ly.lastW && i0 >= 1 && i0 < len - 1) {
          ly.lastW = i0;
          let y = 0.6 * c0[i0] + 0.3 * c0[i0 + 1] + 0.1 * c0[i0 - 1];
          y = Math.tanh(1.1 * y) / 1.1;
          c0[i0] += eW * (y - c0[i0]);
          if (c1 !== c0) {
            y = 0.6 * c1[i0] + 0.3 * c1[i0 + 1] + 0.1 * c1[i0 - 1];
            y = Math.tanh(1.1 * y) / 1.1;
            c1[i0] += eW * (y - c1[i0]);
          }
        }

        // drift: level and brightness of this pass
        ly.lvl += ((ly.skip ? 0 : ly.lvlT) - ly.lvl) * lk3;
        if (ly.fm > 0) {
          const cf = q === 1 ? cfB : cfC;
          ly.f0 += (xl - ly.f0) * cf;
          ly.f1 += (xr - ly.f1) * cf;
          xl += ly.fm * (ly.f0 - xl);
          xr += ly.fm * (ly.f1 - xr);
        } else { ly.f0 = xl; ly.f1 = xr; }

        let gg = g * ly.lvl * jg;
        if (q === 1) {
          this.dk += (1 - this.react * 0.75 * Math.min(1, 4 * this.d2) - this.dk) * lk3;
          gg *= this.dk;
        }
        xl *= gg; xr *= gg;
        oL += xl; oR += xr;
        if (q === 0) {
          kL = xl; kR = xr;
          // react: find the clicks
          const ab = Math.abs(xl) + Math.abs(xr);
          this.envF = ab > this.envF ? ab : this.envF + (ab - this.envF) * cF;
          this.envS += (ab - this.envS) * cS;
          if (this.refr > 0) this.refr--;
          else if (this.react > 0 && this.envF > this.envS * 2.5 + 0.01) { this.d1 += 1; this.d2 += 0.25; this.refr = refrN; }
          this.d1 *= k1; this.d2 *= k2;
        }
        ly.pos = p + base * sd * m;
      }

      // throws: one pass of the clicks goes into an echo
      this.thrG += ((A.thr ? 1 : 0) - this.thrG) * lk3;
      this.dCur += (this.dTgt - this.dCur) * kd;
      let rp = this.dw - this.dCur * sampleRate;
      while (rp < 0) rp += dn;
      let r0 = Math.floor(rp);
      if (r0 >= dn) r0 = dn - 1;
      const rf = rp - r0;
      const r1 = r0 + 1 < dn ? r0 + 1 : 0;
      const eL = this.dl[r0] + (this.dl[r1] - this.dl[r0]) * rf;
      const eR = this.dr[r0] + (this.dr[r1] - this.dr[r0]) * rf;
      this.lpL += (eL - this.lpL) * 0.35;
      this.lpR += (eR - this.lpR) * 0.35;
      this.dl[this.dw] = kL * this.thrG + this.lpR * 0.55;
      this.dr[this.dw] = kR * this.thrG + this.lpL * 0.55;
      this.dw = this.dw + 1 < dn ? this.dw + 1 : 0;
      oL += eL * 0.8; oR += eR * 0.8;

      // resonate: the clicks ring four resonators; the chord changes every 12 seconds
      if (this.reso > 0) {
        if (++this.chordT > 12 * sampleRate) { this.chordT = 0; this.chord = (this.chord + 1) % CHORDS.length; this.resoKey = this.resoHz + this.chord * 1e6; this.setReso(); }
        const x = (kL + kR) * 0.5;
        const xd = x - this.rx2;
        this.rx2 = this.rx1; this.rx1 = x;
        let sumL = 0, sumR = 0;
        for (let j = 0; j < 4; j++) {
          const q = this.rs[j];
          const y = q.g * xd + q.a1 * q.y1 - q.a2 * q.y2;
          q.y2 = q.y1; q.y1 = y;
          sumL += y * (j === 2 ? 0.3 : j === 3 ? 0.7 : 1);
          sumR += y * (j === 1 ? 0.3 : j === 3 ? 0.7 : 1);
        }
        oL += Math.tanh(sumL * 4) * this.reso * 0.7;
        oR += Math.tanh(sumR * 4) * this.reso * 0.7;
      }

      // freeze: four overlapping grains around one moment
      if (this.fzHold > 0) this.fzHold--;
      const fzT = this.fzHold > 0 && this.freeze > 0 ? 1 : 0;
      if (fzT || this.fzEnv > 1e-4) {
        this.fzEnv += (fzT - this.fzEnv) * kfz;
        let fl = 0, frr = 0;
        for (let j = 0; j < 4; j++) {
          const g = this.grains[j];
          if (g.t >= g.n) {
            g.t = 0;
            g.n = Math.max(64, Math.round((0.09 + 0.06 * Math.random()) * sampleRate));
            g.p = this.fzC + (Math.random() - 0.5) * 0.04 * this.bsr;
            g.r = ((this.rate * this.bsr) / sampleRate) * (1 + (Math.random() - 0.5) * 0.006);
            g.pan = Math.random();
          }
          const w = 0.5 - 0.5 * Math.cos((TWO_PI * g.t) / g.n);
          let j0 = Math.floor(g.p);
          if (j0 < 0) j0 = 0; else if (j0 > len - 2) j0 = len - 2;
          let gf = g.p - j0;
          if (gf < 0) gf = 0; else if (gf > 1) gf = 1;
          fl += (c0[j0] + (c0[j0 + 1] - c0[j0]) * gf) * w * (1 - 0.5 * g.pan);
          frr += (c1[j0] + (c1[j0 + 1] - c1[j0]) * gf) * w * (0.5 + 0.5 * g.pan);
          g.p += g.r; g.t++;
        }
        oL += fl * this.fzEnv * 0.6;
        oR += frr * this.fzEnv * 0.6;
      }

      const o = this.gain * this.level;
      L[i] = oL * o;
      R[i] = oR * o;
      if (SL) { SL[i] = kL * o; SR[i] = kR * o; }
    }
    this.tick += n;
    if (this.tick >= 2048) {
      this.tick = 0;
      this.port.postMessage({ type: 'pos', pos: A.pos / this.bsr });
    }
    return true;
  }
}
registerProcessor('breath-processor', BreathProcessor);
