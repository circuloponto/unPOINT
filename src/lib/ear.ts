/** what the network hears: the whole mix, compared with what has been usual for the last while */
const BANDS = Array.from({ length: 17 }, (_, k) => 40 * Math.pow(2, k / 2));
const FLOOR = [1.5, 0.15, 1.5, 1]; // least spread counted as usual: loudness dB, brightness octaves, noisiness dB, change dB
const USUAL = 20; // s

export class Ear {
  private mean: number[] | null = null;
  private vari = FLOOR.map((f) => f * f);
  private prev: number[] | null = null;
  private last = 0;

  /** `db`: getFloatFrequencyData of an analyser with smoothing 0; `hz`: width of one bin; `t`: seconds. Returns one push per node */
  hear(db: Float32Array, hz: number, t: number): number[] {
    let pow = 0, num = 0, den = 0, logs = 0, n = 0;
    const band = BANDS.map(() => 1e-12);
    for (let i = 1; i < db.length; i++) {
      const f = i * hz;
      if (f < 30 || f > 16000) continue;
      const d = Math.max(-140, db[i]); // digital silence gives -Infinity
      const p = Math.pow(10, d / 10);
      const m = Math.sqrt(p);
      pow += p; num += f * m; den += m; logs += d; n++;
      const b = Math.round(2 * Math.log2(f / 40));
      if (b >= 0 && b < band.length) band[b] += p;
    }
    const loud = 10 * Math.log10(pow + 1e-12);
    if (!n || loud < -70) return [0, 0, 0, 0]; // silence is not a sound, and does not change what is usual
    const lev = band.map((p) => Math.max(-90, 10 * Math.log10(p)));
    const change = this.prev ? lev.reduce((s, v, k) => s + Math.abs(v - this.prev![k]), 0) / lev.length : 0;
    this.prev = lev;
    const now = [loud, Math.log2(num / den), logs / n - 10 * Math.log10(pow / n), change];
    if (!this.mean) { this.mean = now; this.last = t; return [0, 0, 0, 0]; }
    const dev = now.map((v, k) => Math.max(-2, Math.min(2, (v - this.mean![k]) / Math.max(FLOOR[k], Math.sqrt(this.vari[k])))));
    const a = 1 - Math.exp(-Math.min(1, Math.max(0, t - this.last)) / USUAL);
    this.last = t;
    now.forEach((v, k) => { const e = v - this.mean![k]; this.mean![k] += a * e; this.vari[k] = (1 - a) * (this.vari[k] + a * e * e); });
    const [dLoud, dBright, dNoisy, dChange] = dev;
    // density, register, grain, grit
    return [-dLoud, dBright, -dChange, dNoisy];
  }
}
