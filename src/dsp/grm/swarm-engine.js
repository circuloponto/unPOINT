// Swarm freezer engine, shared by the instrument (inside an AudioWorklet) and the effect (rendered offline).
// Swarm freezer: a frozen sound (up to two minutes, mono) that is played by two layers at once.
//   loops  - up to 128 looping copies of the selection, spread in pitch, phase and length (after Givre)
//   grains - up to 16 heads that each scatter short grains from inside the selection (after Essaim)
// Every parameter can be agitated: it wanders around its set value in four groups of speed and amount.
// All the random choices are made here, so the page only sends state and draws what comes back.

const MAXLEN_S = 120;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sm = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const secs = (n) => 60 * n * n * n; // agitation speed slider -> seconds per move
// shape of one agitation move: 0 is a smooth cosine, + is quick then slow, - is slow then quick, the ends are jumps
function ease(p, e) {
  if (e >= 0.999) return p > 0 ? 1 : 0;
  if (e <= -0.999) return p < 1 ? 0 : 1;
  const k = 1 / (1 - Math.abs(e));
  p = e > 0 ? 1 - Math.pow(1 - p, k) : Math.pow(p, k);
  return 0.5 - 0.5 * Math.cos(Math.PI * p);
}
function lim(x) {
  const a = Math.abs(x);
  return a < 0.7 ? x : Math.sign(x) * (0.7 + 0.3 * Math.tanh((a - 0.7) / 0.3));
}
const newAg = () => ({ a: 0, b: Math.random() * 2 - 1, p: Math.random(), x: 0, m: 1 });
function stepAg(a, g, dt) {
  a.p += dt / (Math.max(0.004, secs(g.spd)) * a.m);
  if (a.p >= 1) {
    a.p %= 1;
    a.a = a.b;
    a.b = Math.random() * 2 - 1;
    a.m = Math.max(0.05, 1 + g.jit * (Math.random() * 2 - 1));
  }
  a.x = a.a + (a.b - a.a) * ease(a.p, g.ease);
}
const GRAIN_KEYS = ['gdur', 'gscat', 'gpitch'];

class Engine {
  constructor(sr) {
    this.post = null; // set by whoever listens to the picture of what is happening
    this.sr = sr;
    this.f = new Float32Array(1); // the frozen sound
    this.len = 0;
    this.ring = new Float32Array(Math.round(12 * sr)); // the last twelve seconds of live input
    this.w = 0;
    this.rl = null; // a take being recorded
    this.rn = 0;
    this.mode = 'idle'; // idle | live | take
    this.frozen = false;
    this.playing = false;
    this.master = 0;
    this.z = 0;
    this.s = null;
    this.A = {};
    this.N = {};
    this.ctl = 0;
    this.B = 0; // selection start and length, in frames
    this.Ls = 1;
    this.pk = new Float32Array(480);
    this.fpk = new Float32Array(480);
    this.pm = 0;
    this.pc = 0;
    this.bl = this.ring.length / 480;
    this.newPk = true;
    this.cnt = 0;
    this.g = 0.1;
    this.ps = 0;
    this.pi = 0;
    this.done = false;
    this.c = 0;
    this.og = 1; // the voice volume, smoothed so moving it makes no clicks
    this.opk = 0; // peak of what this voice outputs, for the meter
    this.lp = Array.from({ length: 256 }, (_, i) => ({ o: 0, b: 0, q: 0, x: 0, xt: 1, len: 1e9, r: 1, u: 0, v: 0, gn: 0, side: ((i * 0.61803) % 1) * 2 - 1, fresh: true, pl: 1, pr: 1, nb: 0 }));
    this.vs = [];
  }

  msg(d) {
    if (d.t === 'state') this.setState(d.s);
    else if (d.t === 'load') this.load(d.l, d.r, d.rate);
    else if (d.t === 'play') this.playing = d.on;
    else if (d.t === 'freeze') {
      if (d.on) this.freeze();
      else this.frozen = false;
    } else if (d.t === 'rec') {
      this.mode = d.mode;
      if (d.mode === 'take') {
        const n = Math.round(60 * this.sr);
        this.rl = new Float32Array(n);
        this.rn = 0;
        this.frozen = false;
      } else {
        this.frozen = false;
        this.ring.fill(0);
        this.pk.fill(0);
        this.w = 0;
      }
    } else if (d.t === 'stop') {
      this.stopRec();
      if (this.post) this.post(this.viz());
    } else if (d.t === 'phase') this.phase(d.rand);
  }

  setState(s) {
    this.s = s;
    while (this.vs.length < s.heads.length) {
      const v = { ag: {}, n: {}, wait: Math.floor(Math.random() * 0.05 * this.sr), gr: Array.from({ length: 24 }, () => ({ on: false, pos: 0, i: 0, L: 1, a: 0, b: 0, env: 0 })), ratio: 1, gl: 0, gr_: 0, tl: 0, tr: 0, semi: 0, lv: 0 };
      for (const k of GRAIN_KEYS) v.ag[k] = newAg();
      this.vs.push(v);
    }
    if (this.vs.length > s.heads.length) this.vs.length = s.heads.length;
    if (this.len > 64) this.control(0);
  }

  // take a sound from the page: mix to mono, resample to this context's rate, freeze it at once
  load(l, r, rate) {
    const step = rate / this.sr;
    const n = Math.max(64, Math.min(Math.floor(l.length / step), Math.floor(MAXLEN_S * this.sr)));
    const f = new Float32Array(n);
    const m = l.length;
    for (let i = 0; i < n; i++) {
      const p = i * step, j = p | 0, h = p - j, k = j + 1 < m ? j + 1 : j;
      f[i] = 0.5 * (l[j] + (l[k] - l[j]) * h + r[j] + (r[k] - r[j]) * h);
    }
    this.f = f;
    this.len = n;
    this.mode = 'idle';
    this.frozen = true;
    this.peaks();
    this.resetLoops();
  }

  freeze() {
    if (this.mode === 'live') {
      const n = this.ring.length, k = this.w;
      const f = new Float32Array(n);
      f.set(this.ring.subarray(k), 0);
      f.set(this.ring.subarray(0, k), n - k);
      this.f = f;
      this.len = n;
      this.peaks();
      this.resetLoops();
    }
    if (this.len > 64) this.frozen = true;
  }

  stopRec() {
    if (this.mode === 'take' && this.rn > 200) {
      const n = this.rn;
      for (let i = 0; i < 200; i++) {
        const g = i / 200;
        this.rl[i] *= g;
        this.rl[n - 1 - i] *= g;
      }
      this.f = this.rl.slice(0, n);
      this.len = n;
      this.frozen = true;
      this.peaks();
      this.resetLoops();
      this.done = true;
    }
    this.rl = null;
    this.mode = 'idle';
  }

  resetLoops() {
    for (const v of this.lp) { v.fresh = true; v.x = 0; v.gn = 0; }
    for (const v of this.vs) for (const g of v.gr) g.on = false;
    if (this.s && this.len > 64) this.control(0); // so every value exists before the first sample is played
  }

  peaks() {
    this.fpk.fill(0);
    const bl = this.len / 480;
    for (let i = 0; i < this.len; i++) {
      const a = Math.abs(this.f[i]), j = Math.min(479, (i / bl) | 0);
      if (a > this.fpk[j]) this.fpk[j] = a;
    }
    this.newPk = true;
  }

  phase(rand) {
    for (const v of this.lp) {
      v.q = v.b + v.o;
      v.x = v.xt = Math.round(0.012 * this.sr);
      v.o = rand ? Math.random() * Math.min(v.len, this.len) : 0;
      if (!rand) v.b = v.nb || v.b;
    }
  }

  // the parameters as they are right now: set value plus agitation
  control(dt) {
    const s = this.s, N = this.N, X = {}, len = this.len;
    for (const k in s.p) {
      const q = s.p[k], g = s.groups[q.g] || s.groups[0];
      const a = this.A[k] || (this.A[k] = newAg());
      if (s.run && q.on) stepAg(a, g, dt);
      X[k] = s.run && q.on ? a.x * g.amp * 0.5 : 0;
      N[k] = clamp(q.n + X[k], 0, 1);
    }
    // the selection: moved edges first, then moved centre and width
    const minw = len > 0 ? Math.min(1, (0.002 * this.sr) / len) : 0.001;
    const b = Math.min(N.begin, N.end), e = Math.max(N.begin, N.end);
    let c = (b + e) / 2 + X.center, w = e - b;
    if (X.width) {
      const t = Math.cbrt(w) + X.width;
      w = t <= 0 ? 0 : Math.min(1, t * t * t);
    }
    w = Math.max(minw, w);
    c = clamp(c, w / 2, 1 - w / 2);
    N.begin = c - w / 2;
    N.end = c + w / 2;
    N.center = c;
    N.width = Math.cbrt(w);
    this.B = N.begin * len;
    this.Ls = Math.max(16, w * len);
    const sr = this.sr;
    this.cnt = Math.round(2 * Math.pow(128, N.loops));
    // loops
    const p = N.pitch * 72 - 48;
    const ox = N.offset * 2 - 1, off = ox * ox * ox * 2;
    const rp = N.rp * N.rp * 24, rd = N.rd * N.rd * 400 * sr / 1000;
    for (let i = 0; i < this.cnt; i++) {
      const l = this.lp[i];
      l.r = Math.pow(2, clamp(p + off * i + rp * l.u, -72, 36) / 12);
      l.len = Math.max(0.002 * sr, this.Ls + rd * l.v);
      if (l.fresh) { l.fresh = false; l.b = this.B; l.o = Math.random() * l.len; }
      else if (l.x <= 0 && Math.abs(this.B - l.b) > 0.01 * sr) { l.q = l.b + l.o; l.x = l.xt = Math.round(0.012 * sr); l.b = this.B; l.o = Math.min(l.o, l.len * 0.9); }
      l.nb = this.B;
      const an = (1 + l.side * N.stereo) * Math.PI / 4;
      l.pl = Math.cos(an) * 1.4142;
      l.pr = Math.sin(an) * 1.4142;
    }
    // grain heads
    const m = this.vs.length;
    for (let i = 0; i < m; i++) {
      const v = this.vs[i], h = s.heads[i];
      for (const k of GRAIN_KEYS) {
        const q = s.p[k], g = s.groups[q.g] || s.groups[0];
        let x = X[k];
        if (s.poly && s.run && q.on) { stepAg(v.ag[k], g, dt); x = v.ag[k].x * g.amp * 0.5; }
        v.n[k] = clamp(q.n + x, 0, 1);
      }
      v.semi = h.y + (v.n.gpitch * 48 - 24);
      v.ratio = Math.pow(2, v.semi / 12);
      const side = m < 2 ? 0 : (i % 2 ? 1 : -1) * (1 - Math.floor(i / 2) / Math.ceil(m / 2) * 0.8);
      const an = (side * N.stereo + 1) * Math.PI / 4;
      const dens = 0.5 * Math.pow(2, N.gdens * 6); // grains starting per grain length
      v.dens = dens;
      const gain = (h.g <= -59.5 ? 0 : Math.pow(10, h.g / 20)) / Math.sqrt(Math.max(1, dens * 0.5)); // a thicker cloud is not louder
      v.tl = gain * Math.cos(an) * 1.4142;
      v.tr = gain * Math.sin(an) * 1.4142;
    }
  }

  rd(p) {
    const b = this.f, n = this.len;
    p %= n;
    if (p < 0) p += n;
    let i = p | 0;
    const f = p - i;
    if (i >= n) i = 0;
    const y0 = b[i ? i - 1 : n - 1], y1 = b[i], y2 = b[i + 1 < n ? i + 1 : i + 1 - n], y3 = b[i + 2 < n ? i + 2 : i + 2 - n];
    const c = 0.5 * (y2 - y0), d = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3, e = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((e * f + d) * f + c) * f + y1;
  }

  spawn(v, h) {
    const N = this.N, sr = this.sr;
    const L = Math.max(16, Math.pow(2000, v.n.gdur) * sr / 1000);
    const dc = Math.min(0.002 * sr, L / 2), tot = N.gfade * L;
    const a = Math.min(L - dc, Math.max(dc, tot * N.gslant));
    const b = Math.min(L - a, Math.max(dc, tot * (1 - N.gslant)));
    v.wait = Math.max(4, L / (v.dens || 2));
    const g = v.gr.find((q) => !q.on);
    if (!g || this.len < 64) return;
    let st = this.s.follow ? this.B + h.x * this.Ls : h.x * this.len;
    st += (Math.random() * 2 - 1) * v.n.gscat * this.Ls * 0.5;
    const span = L * v.ratio;
    st = clamp(st, 0, Math.max(0, this.len - 1 - span));
    g.on = true;
    g.pos = st;
    g.i = 0;
    g.L = L;
    g.a = a;
    g.b = b;
    g.env = 0;
  }

  process(inputs, outputs) {
    const o = outputs[0], oL = o[0], oR = o[1] || o[0], n = oL.length;
    const inp = inputs[0] || [], iL = inp[0], iR = inp[1];
    if (!this.s) { oL.fill(0); if (oR !== oL) oR.fill(0); return true; }
    const s = this.s, out = Math.pow(10, s.out / 20);
    for (let t = 0; t < n; t++) {
      if (this.ctl-- <= 0) { this.ctl = 63; if (this.len > 64) this.control(64 / this.sr); }
      const ml = iL ? iL[t] : 0, mr = iR ? iR[t] : ml;
      if (this.mode === 'take' && this.rl) {
        this.rl[this.rn] = 0.5 * (ml + mr);
        if (++this.rn >= this.rl.length) this.stopRec();
      } else if (this.mode === 'live') {
        const m = 0.5 * (ml + mr);
        this.ring[this.w] = m;
        if (++this.w >= this.ring.length) this.w = 0;
        if (Math.abs(m) > this.pm) this.pm = Math.abs(m);
        if (++this.pc >= this.bl) { this.pk.copyWithin(0, 1); this.pk[479] = this.pm; this.pm = 0; this.pc = 0; }
      }
      this.z += ((this.frozen ? 1 : 0) - this.z) * 0.002;
      this.master += ((this.playing ? 1 : 0) - this.master) * (this.playing ? 0.005 : 0.0008);
      let l = 0, r = 0;
      if (this.z > 1e-4 && this.master > 1e-4 && this.len > 64) {
        const N = this.N;
        const wl = Math.cos(N.layer * Math.PI / 2) * 1.2, wg = Math.sin(N.layer * Math.PI / 2) * 1.2;
        if (wl > 0.002) {
          let ll = 0, lr = 0, ind = 0, sum = 0;
          for (let i = 0; i < 256; i++) {
            const v = this.lp[i], on = i < this.cnt;
            if (!on && v.gn < 1e-3) { v.gn = 0; continue; }
            v.gn += ((on ? 1 : 0) - v.gn) * 0.001;
            let y = this.rd(v.b + v.o);
            if (v.x > 0) { const e = 0.5 - 0.5 * Math.cos(Math.PI * v.x / v.xt); y = y * (1 - e) + this.rd(v.q) * e; v.q += v.r; v.x--; }
            v.o += v.r;
            const fd = Math.min(0.012 * this.sr, v.len / v.r / 4);
            if (v.x <= 0 && v.o >= v.len - fd * v.r) {
              v.q = v.b + v.o;
              v.x = v.xt = Math.max(4, fd | 0);
              v.b = v.nb;
              v.o = 0;
              v.u = Math.random() * 2 - 1;
              v.v = Math.random() * 2 - 1;
            }
            y *= v.gn;
            ind += y * y;
            sum += y;
            ll += y * v.pl;
            lr += y * v.pr;
          }
          // keep the level even whether the loops are in step or scattered
          this.pi += (ind - this.pi) * 0.0003;
          this.ps += (sum * sum - this.ps) * 0.0003;
          const c = this.cnt, tg = Math.max(1 / c, Math.min(1 / Math.sqrt(c), Math.sqrt((this.pi / c + 1e-12) / (this.ps + 1e-12))));
          this.g += (tg - this.g) * (tg < this.g ? 0.004 : 0.0005);
          l += ll * this.g * wl;
          r += lr * this.g * wl;
        }
        if (wg > 0.002) {
          const norm = 1 / Math.sqrt(Math.max(1, this.vs.length));
          let gl = 0, gr = 0;
          for (let k = 0; k < this.vs.length; k++) {
            const v = this.vs[k];
            if (--v.wait <= 0) this.spawn(v, s.heads[k]);
            v.gl += (v.tl - v.gl) * 0.01;
            v.gr_ += (v.tr - v.gr_) * 0.01;
            let a = 0;
            for (let j = 0; j < 24; j++) {
              const g = v.gr[j];
              if (!g.on) continue;
              const e = Math.min(g.a > 0 ? sm(g.i / g.a) : 1, g.b > 0 ? sm((g.L - g.i) / g.b) : 1);
              g.env = e;
              if (e > 0) a += e * this.rd(g.pos);
              g.pos += v.ratio;
              if (++g.i >= g.L) g.on = false;
            }
            const yl = a * v.gl, yr = a * v.gr_;
            v.lv = Math.max(Math.abs(yl) + Math.abs(yr), v.lv * 0.9995);
            gl += yl;
            gr += yr;
          }
          l += gl * norm * wg;
          r += gr * norm * wg;
        }
        l *= this.z;
        r *= this.z;
      }
      if (this.mode === 'live') { const d = 1 - this.z; l += ml * d; r += mr * d; }
      this.og += (out - this.og) * 0.002;
      oL[t] = lim(l * this.og * this.master);
      if (oR !== oL) oR[t] = lim(r * this.og * this.master);
      const pa = Math.abs(oL[t]);
      this.opk = pa > this.opk ? pa : this.opk * 0.9998;
    }
    this.c += n;
    if (this.c >= 1600) { this.c = 0; if (this.post) this.post(this.viz()); }
    return true;
  }

  viz() {
    const f = [], g = [];
    if (this.frozen && this.len > 0) {
      for (let i = 0; i < this.cnt; i++) { const v = this.lp[i]; f.push((((v.b + v.o) / this.len) % 1 + 1) % 1); }
      this.vs.forEach((v, i) => v.gr.forEach((q) => { if (q.on) g.push(i, ((q.pos / this.len) % 1 + 1) % 1, q.env, v.semi); }));
    }
    const m = { f, g, n: { ...this.N }, mode: this.mode, rn: this.rn, done: this.done, frozen: this.frozen, secs: this.len / this.sr, pk: (this.frozen ? this.fpk : this.pk).slice(), newPk: this.newPk, hl: this.vs.map((v) => v.lv), ol: this.opk };
    this.done = false;
    this.newPk = false;
    return m;
  }
}
export { Engine };
