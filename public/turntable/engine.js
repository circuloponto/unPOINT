/* The sound of a turntable with nothing playing on it.
   Four pickups touch surfaces. Each contact makes friction (a fixed surface texture read at the speed of contact) and knocks
   (when the surface changes), and both ring the object's own resonances. Output can feed back into the contact point. */

/* surface: rough = friction level, tex = texture, h = height (a step in height knocks), rings = [Hz, seconds, level] */
const MATS = [
  { n: 'Bare metal', c: '#b7bcbe', rough: .16, tex: 0, h: 0, rings: [[412, .16, .8], [1137, .1, .5], [2910, .06, .35]] },
  { n: 'Record A', c: '#141210', rough: .04, tex: 2, h: .25, vinyl: 1, rings: [[320, .012, .5], [1450, .008, .3]] },
  { n: 'Record B', c: '#23407e', rough: .04, tex: 2, h: .25, vinyl: 2, rings: [[320, .012, .5], [1450, .008, .3]] },
  { n: 'Sanded record', c: '#6a655c', rough: .5, tex: 1, h: .22, vinyl: 1, worn: 1, rings: [[520, .01, .5], [2300, .006, .4]] },
  { n: 'Ironed record', c: '#7c1f2f', rough: .06, tex: 3, h: .5, vinyl: 2, melt: 1, rings: [[190, .03, .8], [610, .015, .3]] },
  { n: 'Sandpaper', c: '#c08a45', rough: .85, tex: 1, h: .3, rings: [[900, .004, .6], [3600, .003, .5]] },
  { n: 'Foil', c: '#e9eef0', rough: .55, tex: 2, h: .2, rings: [[2750, .02, .6], [4810, .014, .5], [7300, .01, .4]] },
  { n: 'Tape', c: '#f0dc4e', rough: .3, tex: 3, h: .15, rings: [[150, .02, .9], [420, .012, .4]] },
  { n: 'Rubber', c: '#cf3f73', rough: .12, tex: 3, h: .4, squeal: 1, rings: [[260, .02, .7], [790, .02, .5]] },
  { n: 'Screws', c: '#5d6b75', rough: .2, tex: 0, h: 1.3, rings: [[880, .22, .7], [2340, .16, .6], [5230, .09, .4]] },
  { n: 'Hole', c: null, rough: 0, tex: 0, h: -.8, air: 1, rings: [[95, .06, 1], [210, .04, .5]] },
  /* things on the bench */
  { n: 'Bench', rough: .3, tex: 3, h: -.2, rings: [[128, .05, 1], [340, .03, .5], [760, .015, .3]] },
  { n: 'Spring', rough: .5, tex: 4, h: .8, rings: [[183, 2.2, .8], [437, 1.7, .6], [1291, 1.1, .5], [2620, .7, .3]] },
  { n: 'Glass', rough: .3, tex: 0, h: .4, rings: [[1870, .9, .8], [3320, .6, .5], [5410, .35, .4]] },
  { n: 'Comb', rough: .9, tex: 4, h: .5, rings: [[640, .02, .8], [1520, .02, .6], [2980, .015, .4]] },
  { n: 'Wire brush', rough: .8, tex: 5, h: .4, rings: [[1250, .05, .5], [3870, .05, .5], [6150, .04, .4]] },
  { n: 'Cable plug', rough: .25, tex: 0, h: .6, buzz: 1, rings: [[1600, .02, .5], [3100, .01, .4]] },
  { n: 'Motor', rough: .3, tex: 0, h: .7, motor: 1, rings: [[236, .05, .8], [585, .04, .7], [1780, .03, .4]] },
  { n: 'Rim dots', rough: .25, tex: 0, h: .1, dots: 1, rings: [[530, .02, .6], [1900, .015, .5]] },
  { n: 'Spindle', rough: .3, tex: 0, h: .9, spin: 1, rings: [[350, .12, .8], [1010, .09, .5]] },
];
const SEG = 96, RNG = 10, R0 = .12, R1 = .9, TN = 65536;

/* what lies under a point; zones come from the page, platter first */
function under(z, T, x, y) {
  for (const q of z) {
    const dx = x - q.x, dy = y - q.y;
    if (q.w) { if (Math.abs(dx) < q.w && Math.abs(dy) < q.h) return { m: q.m, d: Math.max(Math.abs(dx) / q.w, Math.abs(dy) / q.h), z: q }; continue; }
    const d = Math.sqrt(dx * dx + dy * dy) / q.r;
    if (d > (q.m < 0 ? 1.03 : 1)) continue;
    if (q.m >= 0) return { m: q.m, d, z: q };
    const t = T[q.pl || 0], cells = t.cells; let a = t.ang - Math.atan2(dy, dx) / 6.283185307; a -= Math.floor(a);
    if (d < .06) return { m: 19, d, on: 1, a, z: q, t };
    if (d > .93) return { m: 18, d, on: 1, a, z: q, t };
    if (d < R0 || d > R1) return { m: 0, d, on: 1, a, z: q, t };
    return { m: cells[Math.min(RNG - 1, Math.floor((d - R0) / (R1 - R0) * RNG)) * SEG + Math.min(SEG - 1, Math.floor(a * SEG))], d, on: 1, a, z: q, t };
  }
  return { m: 11, d: 0 };
}

function makeBench(sr, post) {
  const tex = Array.from({ length: 6 }, () => new Float32Array(TN)); let sd = 12345;
  const rnd = () => { sd = Math.imul(sd, 1664525) + 1013904223 | 0; return (sd >>> 0) / 2147483648 - 1; };
  { let a = 0, b = 0, c = 0; for (let i = 0; i < TN; i++) { const n = rnd(); a += (n - a) * .35; b += (a - b) * .35; c += (n - c) * .05;
    tex[0][i] = b * 1.6; tex[1][i] = n * Math.abs(n) * (rnd() > .4 ? 1.3 : .3); tex[2][i] = rnd() > .985 ? n * 2.4 : n * .05; tex[3][i] = c * 3.2;
    tex[4][i] = i % 620 < 26 ? Math.sin(i % 620 / 26 * 3.1416) * (1.5 + n * .3) : 0; tex[5][i] = i % 97 < 9 ? n * 1.7 : n * .12; } }
  const rings = MATS.map(m => m.rings.map(([f, t, g]) => { const r = Math.exp(-6.9 / (t * sr)), w = 6.283185 * Math.min(f, sr * .45) / sr; return { a: 2 * r * Math.cos(w), b: r * r, g: g * Math.sin(w) * 1.5 * Math.sqrt(1 - r) }; }));
  /* the platters: each has its own pieces, angle, speed, motor and hand */
  const T = Array.from({ length: 2 }, () => ({ cells: new Uint8Array(SEG * RNG), ang: 0, w: 0, tgt: .5556, power: false, hand: false, handV: 0, load: 1 }));
  let zones = [], vin = [null, null, null], mw = 0, power = false, run = false, drag = 0, hum = .25, master = .8, rot = 0, mains = 0, cnt = 0, pc = 0, gate = 0, rec = null, ri = 0;
  const P = Array.from({ length: 4 }, (_, i) => ({ i, x: 0, y: 0, tx: 0, ty: 0, on: false, lift: 0, press: .5, gain: .15, ps: .5, gn: .15, bk: 0, kp: 0, kd: 0, kg: 0, kt: 0, ko: 0, kf: 0, kb: null, kq: null, kn: 0, kv: [{ b: null, q: 0, r: 1, g: 0 }, { b: null, q: 0, r: 1, g: 0 }], tone: .7, low: .1, fb: 0, pan: [.3, .7, .15, .85][i], m: 11, d: 0, u: i * 9173, v: 0, hv: 0, vp: -1, dv: 0, vg: 0, hit: 0, hs: 0, sq: 0, sf: 0, dt: 0, path: null, pt: 0, lvl: 0,
    st: MATS.map(m => new Float64Array(m.rings.length * 2)), en: new Float32Array(MATS.length), fbuf: new Float32Array(4096), fp: 0, dl: 200, hp: 0, lp: 0, lp2: 0, dc: 0, seg: -1, sp: 0, plat: false, t: T[0], w: 0 }));
  /* tilt: every value runs from -1 to 1 and glides, so a hand's shake doesn't zip */
  const MO = { spd: 0, pit: 0, fil: 0, dt: 0, da: 0, drv: 0, fb: 0, prs: 0, sx: 0, sy: 0 }, MT = { ...MO }, FX = { pit: 0, fil: 0, dt: .35, da: 0, df: .5 };
  /* on the finished mix: pitch shifter, one-knob filter, tape-style delay */
  const pB = [new Float32Array(8192), new Float32Array(8192)], dB = [new Float32Array(131072), new Float32Array(131072)], WN = .07 * sr; let pw = 0, pp = 0, pm = 0, ratio = 1, dw = 0, dt = .35 * sr, da = 0, dl = [0, 0], sv = [0, 0, 0, 0], fv = 0, fg = 0, fk = 0, fa = 0, hot = 0;
  const ctl = () => { for (const k in MO) MO[k] += (MT[k] - MO[k]) * .018;
    const st = FX.pit + 24 * MO.pit; ratio = 2 ** (st / 12); pm += ((Math.abs(st) > .06 ? 1 : 0) - pm) * .02; fv = Math.max(-1, Math.min(1, FX.fil + MO.fil)); fa += ((Math.abs(fv) > .02 ? 1 : 0) - fa) * .02;
    const hz = fv < 0 ? 17000 * Math.pow(140 / 17000, -fv) : 25 * Math.pow(180, fv); fg = Math.tan(Math.PI * Math.min(.45, hz / sr)); fk = 1.4 - .95 * Math.min(1, Math.abs(fv) * 1.5); };
  const tap = (b, d) => { const a = pw - 2 - d, j = Math.floor(a), f = a - j; return b[j & 8191] * (1 - f) + b[(j + 1) & 8191] * f; };
  const out = [0, 0];
  const chain = (x, y) => { out[0] = x; out[1] = y;
    pB[0][pw & 8191] = x; pB[1][pw & 8191] = y; pw++; if (pm > .001) { pp += (1 - ratio) / WN; pp -= Math.floor(pp); const q = (pp + .5) % 1, a = Math.sin(Math.PI * pp) ** 2, b = 1 - a; for (let c = 0; c < 2; c++) out[c] = out[c] * (1 - pm) + (tap(pB[c], pp * WN) * a + tap(pB[c], q * WN) * b) * pm; }
    if (fa > .001) for (let c = 0; c < 2; c++) { const i = c * 2, v0 = out[c], h = 1 / (1 + fg * (fg + fk)), v1 = h * (sv[i] + fg * (v0 - sv[i + 1])), v2 = sv[i + 1] + fg * v1; sv[i] = 2 * v1 - sv[i]; sv[i + 1] = 2 * v2 - sv[i + 1]; out[c] = v0 * (1 - fa) + (fv < 0 ? v2 : v0 - fk * v1 - v2) * fa; }
    const A = Math.max(0, Math.min(1, FX.da + MO.da)); da += (A - da) * .0008; dt += (Math.max(.02, Math.min(2.8, FX.dt * 2 ** (2 * MO.dt))) * sr - dt) * .00022;
    if (da > 1e-4 || hot > 1e-5) { const a = dw - dt, j = Math.floor(a), f = a - j; let e0 = dB[0][j & 131071] * (1 - f) + dB[0][(j + 1) & 131071] * f, e1 = dB[1][j & 131071] * (1 - f) + dB[1][(j + 1) & 131071] * f; dl[0] += (e0 - dl[0]) * .4; dl[1] += (e1 - dl[1]) * .4; dB[0][dw & 131071] = Math.tanh(out[0] * da + dl[1] * FX.df); dB[1][dw & 131071] = Math.tanh(out[1] * da + dl[0] * FX.df); out[0] += dl[0] * .9; out[1] += dl[1] * .9; const m = Math.abs(dl[0]) + Math.abs(dl[1]); hot = m > hot ? m : hot * .9999; }
    else dB[0][dw & 131071] = dB[1][dw & 131071] = 0; dw++; };
  /* recordings: for each surface a friction loop and a few knocks. On the platter the loop is tied to the angle, so a turn repeats */
  /* smp: a sound of your own on a material of the platter; a piece of it plays that sound under the needle, as a record does */
  const smp = {}, KT = {}, KL = { 0: .55, 1: .35, 2: .35, 3: .9, 4: .6, 8: .8, 11: .6, 12: 1.2, 13: 1.2, 16: .55, 17: .6, 18: .5, 19: .5 }; let real = 1;
  const strike = (p, m, g, h) => { const K = KT[m === 2 ? 1 : m]; if (!K || !K.h || !K.h.length || g < .01) return; const v = p.kv[p.kn ^= 1]; v.b = K.h[Math.abs(h) % K.h.length]; v.q = 0; v.r = .93 + (Math.abs(h * 7) % 15) / 100; v.g = Math.min(1.1, g); };
  const lim = (v, a, b) => v < a ? a : v > b ? b : v;
  const look = (p, dt) => {
    if (p.path) { const q = p.path; p.pt += dt; if (p.pt >= q.dur) p.pt %= q.dur; let k = q.k || 0; if (k * 3 >= q.a.length || q.a[k * 3] > p.pt) k = 0; while ((k + 1) * 3 < q.a.length && q.a[(k + 1) * 3] <= p.pt) k++; q.k = k;
      const a = k * 3, b = Math.min(q.a.length - 3, a + 3), s = q.a[b] - q.a[a], f = s > 0 ? Math.min(1, (p.pt - q.a[a]) / s) : 0; p.tx = q.a[a + 1] + (q.a[b + 1] - q.a[a + 1]) * f; p.ty = q.a[a + 2] + (q.a[b + 2] - q.a[a + 2]) * f; }
    const ox = p.x, oy = p.y, k = 1 - Math.exp(-dt / .008), Wd = zones.W || 1000, Hd = zones.H || 640, gx = MO.sx ? lim(p.tx + MO.sx * Wd * .45, 6, Wd - 6) : p.tx, gy = MO.sy ? lim(p.ty + MO.sy * Hd * .45, 12, Hd - 12) : p.ty; p.x += (gx - p.x) * k; p.y += (gy - p.y) * k;
    p.ps = lim(p.press + MO.prs, 0, 1); p.gn = lim(p.gain + MO.drv, 0, 1); p.bk = lim(p.fb + MO.fb, 0, 1);
    const hv = Math.hypot(p.x - ox, p.y - oy) / dt; p.hv += (hv - p.hv) * .3; if (p.hv < .5) p.hv = 0;
    const o = under(zones, T, p.x, p.y), M = MATS[o.m], R = o.on ? o.z.r : zones[0] ? zones[0].r : 240, w = o.on ? o.t.w : 0, ang = o.on ? o.t.ang : 0; p.d = o.d; if (o.on) p.t = o.t; p.w = w;
    /* speed of contact, 1 = the middle of a platter at 33 */
    const v = (p.hv + (o.on ? Math.abs(w) * 6.283 * o.d * R : 0)) / (.5556 * 6.283 * .5 * R); p.v = v; p.plat = !!o.on;
    if (o.m !== p.m) { if (p.on && v > .01) { const up = M.h >= MATS[p.m].h, a = Math.abs(M.h - MATS[p.m].h); strike(p, up ? o.m : p.m, a * (.45 + p.ps) * Math.min(1.5, .3 + v * .8) * (up ? 1 : .5), o.on ? Math.floor((o.a || 0) * SEG) * 5 + Math.floor(o.d * 10) : (Math.random() * 99) | 0); }
      const dh = Math.abs(M.h - MATS[p.m].h), s = Math.min(1.6, .15 + v * .8); if (p.on && v > .01) { p.hit += dh * (.4 + p.press) * s * 1.1; p.hs = Math.max(2, 18 - 10 * p.press) | 0; } p.m = o.m; }
    const vb = o.on ? smp[o.m] || (M.vinyl && vin[M.vinyl]) : null; if (vb) { const g = Math.floor(o.d * 60), len = vb.length, at = ((60 - g) * 1.8 * sr + o.a * 1.8 * sr) % len; let e = at - p.vp; if (e > len / 2) e -= len; if (e < -len / 2) e += len; if (Math.abs(e) > 40) p.vp = at; p.dv = w * 1.8; } else p.dv = 0;
    { const K = KT[o.m === 2 ? 1 : o.m], b = K && K.f; if (b !== p.kb) { p.kq = p.kb; p.ko = p.kp; p.kf = 1; p.kb = b || null; p.kp = b ? Math.random() * (b.length - 2) : 0; }
      let g = 0; if (b) { const L = b.length - 1; if (M.motor) { p.kd = Math.min(3, mw / .5556); g = (1 - o.d * .8) * Math.min(1, mw * 3) * (.5 + p.ps); } else if (M.buzz) { p.kd = 1; g = (1 - o.d) * (.45 + p.ps); }
        else { g = Math.min(1.5, Math.sqrt(v)) * (.25 + p.ps * 1.1); if (v < .004) g = 0; if (o.on && p.hv < 40) { p.kd = w * 1.8; const at = ((o.a * 1.8 + Math.floor(o.d * 40) * .47) * sr) % L; let e = at - p.kp; if (e > L / 2) e -= L; if (e < -L / 2) e += L; if (Math.abs(e) > 90) { p.kq = b; p.ko = p.kp; p.kf = 1; p.kp = at; } } else p.kd = Math.min(2.6, .35 + .8 * Math.sqrt(v)); }
        g *= (KL[o.m] || 1); } p.kt = g; }
    if (M.spin) { const a = Math.floor(ang * 2); if (a !== p.seg) { p.seg = a; if (p.on) { p.hit += .5 * p.press; p.hs = 14; strike(p, 19, .7 * p.ps, a); } } }
    const lx = zones.W || 1000; p.dl += ((60 + 900 * (1 - p.x / lx) ** 2) * sr / 44100 - p.dl) * .02;
    for (let j = 0; j < MATS.length; j++) p.en[j] *= .97;
  };
  const one = p => {
    p.lift += ((p.on ? 1 : 0) - p.lift) * .002; const ang = p.t.ang, w = p.w, M = MATS[p.m], pr = .25 + p.ps * 1.1, rl = KT[p.m === 2 ? 1 : p.m] ? real : 0, sy = 1 - .92 * rl;
    let ex = 0, dry = 0; const v = p.v;
    if (p.lift > 1e-4) {
      if (v > .004 && !M.air) { p.u += Math.min(6, v * (M.tex === 4 ? 1.4 : 1)); if (p.u >= TN - 2) p.u -= TN - 2; const j = p.u | 0, f = p.u - j, t = tex[M.tex]; ex += (t[j] * (1 - f) + t[j + 1] * f) * M.rough * sy * pr * Math.min(1.5, Math.sqrt(v)) * p.lift; }
      if (M.squeal && v > .02) { p.sf += ((150 + 520 * Math.sqrt(v)) * (1.35 - p.ps * .6) * (1 + .06 * rnd()) - p.sf) * .002; p.sq += p.sf / sr; if (p.sq > 1) { p.sq -= 1; ex += .35 * p.ps * (rnd() > -.8 ? 1 : 0); } dry += (p.sq - .5) * .16 * p.ps * Math.min(1, v * 3) * sy; }
      const vb = smp[p.m] || (M.vinyl && vin[M.vinyl]); if (vb) { const b = vb; p.vp += p.dv; if (p.vp >= b.length - 1) p.vp %= b.length - 1; if (p.vp < 0) p.vp = (p.vp % (b.length - 1)) + b.length - 1; if (!(p.vp >= 0 && p.vp < b.length - 1)) p.vp = 0; const j = p.vp | 0, f = p.vp - j; let z = b[j] * (1 - f) + b[j + 1] * f;
        if (M.worn) z = z * .35 + z * Math.abs(ex / sy) * 5; if (M.melt) { p.lp2 += (z - p.lp2) * (.05 + .04 * Math.sin(p.vp * .0004)); z = p.lp2 * 1.6; } dry += z * (smp[p.m] ? .25 + p.ps * .8 : .42) * Math.min(1, Math.abs(p.dv) * 5); }
      if (M.dots) { const q = ang * 180 % 1, e = Math.abs(w) * 180 / sr; if (q < p.dt) ex += (w ? .55 : 0) * pr; p.dt = q; dry += (q < .5 ? 1 : -1) * .05 * p.ps * Math.min(1, e * 800) * (1 - .5 * rl); }
      if (M.buzz) { const q = mains * 2 % 1; dry += ((q < .08 ? 1 : 0) - .08 + .25 * Math.sin(mains * 6.2832)) * (1 - p.d) * (.25 + p.ps) * .7 * (1 - .8 * rl); if (p.hv > 5 && rnd() > .9985) { p.hit += .9; strike(p, 16, .6 + p.ps * .4, (Math.random() * 99) | 0); } }
      if (M.motor) { const n = 1 - p.d, q = rot % 1, spd = Math.min(1, mw * 3); dry += (Math.sin(rot * 6.2832) * .4 + Math.sin(rot * 12.566) * .25 + (q < .06 ? .8 : 0) - .05) * n * .4 * spd * (1 - .75 * rl) + (power ? Math.sin(mains * 12.566) * n * .14 : 0); ex += rnd() * n * .1 * spd * pr;
        if (p.ps > .45 && q < p.sp && rnd() > .55 - p.ps * 1.3) { p.hit += (p.ps - .3) * 1.1 * n * spd; p.hs = 9; if (Math.random() < .5) strike(p, 17, (p.ps - .25) * 1.1 * n * spd, (Math.random() * 99) | 0); } p.sp = q; }
      dry += (Math.sin(rot * 6.2832) * .5 + Math.sin(mains * 12.566) * .5) * .006 * (power ? 1 : 0) + Math.sin(mains * 6.2832) * hum * .03 * (1 + .4 * Math.sin(mains * 18.85));
    }
    if (p.hs > 0) { p.hs--; ex += p.hit * .5 * (1 - .75 * rl); if (!p.hs) p.hit = 0; }
    /* what comes out of the speaker shakes the contact point again */
    let fi = 0; if (p.bk > 0) { const a = p.fp - p.dl, j = Math.floor(a), f = a - j; fi = (p.fbuf[j & 4095] * (1 - f) + p.fbuf[(j + 1) & 4095] * f) * p.bk * 1.5 * p.lift; ex += fi * .12; }
    let y = 0; p.en[p.m] = 1;
    for (let k = 0; k < MATS.length; k++) { if (p.en[k] < .002) continue; const s = p.st[k], R = rings[k], x = k === p.m ? ex : 0; let e = 0; for (let j = 0; j < R.length; j++) { const q = R[j], z = q.a * s[j * 2] - q.b * s[j * 2 + 1] + x * q.g; s[j * 2 + 1] = s[j * 2]; s[j * 2] = z; y += z; e += Math.abs(z); } if (e > 1e-4) p.en[k] = 1; else if (p.en[k] < .003) s.fill(0); }
    let kz = 0; p.kg += (p.kt * p.lift - p.kg) * .004;
    if (p.kb && p.kg > 1e-4) { const b = p.kb, L = b.length - 1; p.kp += p.kd; if (p.kp >= L) p.kp -= L; else if (p.kp < 0) p.kp += L; const j = p.kp | 0, f = p.kp - j; kz = (b[j] * (1 - f) + b[j + 1] * f) * (1 - p.kf); }
    if (p.kf > 0) { if (p.kq) { const L = p.kq.length - 1; p.ko += p.kd; if (p.ko >= L || p.ko < 0) p.ko = 0; kz += p.kq[p.ko | 0] * p.kf; } p.kf -= .0025; if (p.kf <= 0) { p.kf = 0; p.kq = null; } }
    kz *= p.kg; for (const v of p.kv) if (v.b) { const j = v.q | 0; if (j >= v.b.length - 1) v.b = null; else { const f = v.q - j; kz += (v.b[j] * (1 - f) + v.b[j + 1] * f) * v.g * .8; v.q += v.r; } }
    let z = (dry + y * .8 * (1 - .45 * rl) + ex * .3 + kz * 1.5 * real) * .75 + fi * .8;
    p.dc += (z - p.dc) * (.0035 + p.low * p.low * .12); z -= p.dc;
    const g = 1 + p.gn * p.gn * 60; z = Math.tanh(z * g) / Math.pow(g, .55) * 1.15;
    const c = .012 + p.tone * p.tone * .9; p.lp += (z - p.lp) * Math.min(1, c); z = p.lp;
    p.fbuf[p.fp & 4095] = Math.tanh(z * 1.6); p.fp++;
    const m = Math.abs(z); p.lvl = m > p.lvl ? m : p.lvl * .9997; return z;
  };
  return {
    msg(m) {
      if (m.t === 'geo') { zones = m.z; zones.W = m.w; zones.H = m.h; for (const p of P) { p.path = null; } }
      else if (m.t === 'cells') T[m.d || 0].cells = m.c; else if (m.t === 'vinyl') vin[m.i] = m.b; else if (m.t === 'samp') { if (m.b && m.b.length > 64) smp[m.m] = m.b; else delete smp[m.m]; }
      else if (m.t === 'pick') { const p = P[m.i], was = p.on; Object.assign(p, m.p); if (m.jump) { p.x = p.tx; p.y = p.ty; } if (p.on !== was) { strike(p, p.m, p.on ? .5 + p.press * .4 : .25, (Math.random() * 99) | 0); p.hit += .9 * (.3 + p.press); p.hs = 26; } }
      else if (m.t === 'path') { P[m.i].path = m.a ? { a: m.a, dur: m.dur } : null; P[m.i].pt = 0; }
      else if (m.t === 'set') { m.k.forEach((q, i) => { if (T[i]) { T[i].tgt = q.rpm / 60; T[i].power = q.power; } }); power = T.some(t => t.power); run = m.run; hum = m.hum; master = m.master; }
      else if (m.t === 'kit') { if (m.f || m.h) KT[m.m] = { f: m.f, h: m.h }; else delete KT[m.m]; }
      else if (m.t === 'real') real = m.v; else if (m.t === 'mod') Object.assign(MT, m.v); else if (m.t === 'fx') Object.assign(FX, m.v);
      else if (m.t === 'knock') for (const p of P) { if (p.on) { strike(p, p.m, m.v * .8, (Math.random() * 99) | 0); p.hit += m.v * (.5 + Math.random()); p.hs = 20 + Math.random() * 30 | 0; } }
      else if (m.t === 'hand') { const t = T[m.d || 0]; t.hand = m.on; t.handV = m.v || 0; }
      else if (m.t === 'rec') { if (m.on) { rec = new Float32Array(8192); ri = 0; } else if (rec) { post({ t: 'rec', b: rec.slice(0, ri), end: true }); rec = null; } }
    },
    run(l, r) {
      for (let k = 0; k < l.length; k++) {
        if (--cnt <= 0) { cnt = 16; ctl(); const dt = 16 / sr; let load = 1; for (const t of T) t.load = 1; for (const p of P) if (p.on && MATS[p.m].motor) load *= 1 - .45 * p.press * p.press; else if (p.on && p.plat) p.t.load *= 1 - .05 * p.press;
          for (const t of T) { if (t.hand) t.w += (t.handV - t.w) * .06; else { const g = t.power ? t.tgt * load * t.load * 2 ** (2.5 * MO.spd) : 0; t.w += (g - t.w) * (t.power ? .0012 : .00022); if (!t.power && Math.abs(t.w) < .003) t.w = 0; } }
          mw = Math.max(Math.abs(T[0].w), Math.abs(T[1].w));
          for (const p of P) look(p, dt); }
        for (const t of T) { t.ang += t.w / sr; if (t.ang > 1e6 || t.ang < -1e6) t.ang %= 1; } rot += (mw * 45) / sr; if (rot > 1e4) rot -= 1e4; mains += 50 / sr; if (mains >= 1000) mains -= 1000;
        gate += ((run ? 1 : 0) - gate) * .001; let x = 0, y = 0;
        if (gate > 1e-4) for (const p of P) { const z = one(p); x += z * (1 - p.pan); y += z * p.pan; }
        chain(x * gate, y * gate); l[k] = Math.tanh(out[0] * master * 1.5); r[k] = Math.tanh(out[1] * master * 1.5);
        if (rec) { rec[ri++] = l[k]; rec[ri++] = r[k]; if (ri >= 8192) { post({ t: 'rec', b: rec }); rec = new Float32Array(8192); ri = 0; } }
        if (++pc >= 1024) { pc = 0; post({ t: 'pos', ang: T[0].ang, w: T[0].w, a: T.map(t => t.ang), ws: T.map(t => t.w), p: P.map(p => [p.x, p.y, p.m, p.lvl]) }); }
      }
    }
  };
}
