/**
 * Measurements of a sound object. These are measurements, not interpretations: each one says what it is and, when it
 * cannot be measured reliably, says why instead of inventing a number. Nothing here names a physical source.
 */
import { fft } from './voice';

export const FEATURES_VERSION = 'object-features-1';
export const FEATURE_SETTINGS = { fft: 2048, hop: 512, rolloff: 0.85, envWindowMs: 10, pitchMinHz: 60, pitchMaxHz: 2000, onsetSensitivity: 1.5 };

export interface Measure { key: string; label: string; value: number | null; unit: string; note?: string }

export interface Stft { mags: Float32Array[]; sr: number; size: number; hop: number }

export function stft(x: Float32Array, sr: number, size = 2048, hop = 512, maxFrames = 4000): Stft {
  const win = new Float64Array(size);
  for (let i = 0; i < size; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  const step = Math.max(hop, Math.ceil((x.length - size) / maxFrames));
  const mags: Float32Array[] = [];
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let a = 0; a + size <= Math.max(size, x.length); a += step) {
    for (let i = 0; i < size; i++) { re[i] = (x[a + i] ?? 0) * win[i]; im[i] = 0; }
    fft(re, im);
    const m = new Float32Array(size / 2);
    for (let k = 0; k < size / 2; k++) m[k] = Math.hypot(re[k], im[k]);
    mags.push(m);
  }
  return { mags, sr, size, hop: step };
}

const db = (v: number) => 20 * Math.log10(Math.max(1e-9, v));
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

export function measureObject(ch: Float32Array[], sr: number): Measure[] {
  const out: Measure[] = [];
  const add = (key: string, label: string, value: number | null, unit: string, note?: string) => out.push({ key, label, value: value === null || !Number.isFinite(value) ? null : value, unit, note });
  const n = ch[0]?.length ?? 0;
  const x = new Float32Array(n);
  for (const c of ch) for (let i = 0; i < n; i++) x[i] += c[i] / ch.length;
  const dur = n / sr;
  add('duration', 'duration', dur, 's');
  if (n < 256) { add('all', 'everything else', null, '', 'too short to measure'); return out; }

  // amplitude envelope, 10 ms windows with a 2.5 ms hop
  const hopE = Math.max(1, Math.round(sr * 0.0025));
  const winE = Math.max(hopE, Math.round((sr * FEATURE_SETTINGS.envWindowMs) / 1000));
  const env: number[] = [];
  for (let a = 0; a < n; a += hopE) { let s = 0; const e = Math.min(n, a + winE); for (let i = a; i < e; i++) s += x[i] * x[i]; env.push(Math.sqrt(s / Math.max(1, e - a))); }
  let peak = 0, sumSq = 0, clipped = 0;
  for (const c of ch) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > peak) peak = v; sumSq += c[i] * c[i]; if (v >= 0.999) clipped++; }
  const rms = Math.sqrt(sumSq / (n * ch.length));
  add('peak', 'peak level', db(peak), 'dBFS');
  add('rms', 'RMS level', db(rms), 'dBFS');
  add('clipped', 'clipped samples', clipped, '', clipped ? 'the signal reaches full scale' : undefined);
  const emax = Math.max(...env);
  if (emax < 1e-5) { add('silent', 'everything else', null, '', 'the signal is silent'); return out; }
  const ip = env.indexOf(emax);
  let i10 = 0;
  while (i10 < ip && env[i10] < 0.1 * emax) i10++;
  add('attack', 'attack time (10% of peak to peak)', (ip - i10) * hopE / sr * 1000, 'ms');
  let id = ip;
  while (id < env.length && env[id] > 0.1 * emax) id++;
  if (id >= env.length) add('decay', 'decay time (peak to -20 dB)', null, 's', 'the sound does not fall 20 dB before it ends');
  else add('decay', 'decay time (peak to -20 dB)', ((id - ip) * hopE) / sr, 's');
  add('peakPos', 'peak position in the sound', (ip * hopE) / sr / Math.max(1e-6, dur), 'fraction');

  // spectrum
  const S = stft(x, sr, FEATURE_SETTINGS.fft, FEATURE_SETTINGS.hop);
  const bins = FEATURE_SETTINGS.fft / 2;
  const hz = (k: number) => (k * sr) / FEATURE_SETTINGS.fft;
  const fe = S.mags.map((m) => m.reduce((a, v) => a + v * v, 0));
  const fmax = Math.max(...fe, 1e-12);
  let cSum = 0, rSum = 0, w = 0, flat = 0, nf = 0;
  for (let f = 0; f < S.mags.length; f++) {
    if (fe[f] < fmax * 1e-4) continue;
    const m = S.mags[f];
    let tot = 0, cen = 0, lg = 0;
    for (let k = 1; k < bins; k++) { const p = m[k] * m[k]; tot += p; cen += p * hz(k); lg += Math.log(p + 1e-18); }
    if (tot <= 0) continue;
    let acc = 0, roll = 0;
    for (let k = 1; k < bins; k++) { acc += m[k] * m[k]; if (acc >= FEATURE_SETTINGS.rolloff * tot) { roll = hz(k); break; } }
    cSum += (cen / tot) * fe[f]; rSum += roll * fe[f]; w += fe[f];
    flat += Math.exp(lg / (bins - 1)) / (tot / (bins - 1)); nf++;
  }
  add('centroid', 'spectral centroid (energy-weighted)', w ? cSum / w : null, 'Hz');
  add('rolloff', `spectral roll-off (${FEATURE_SETTINGS.rolloff * 100}%)`, w ? rSum / w : null, 'Hz');
  add('flatness', 'spectral flatness (0 tonal … 1 noise-like)', nf ? flat / nf : null, '');
  // flux and onsets
  const flux: number[] = [0];
  for (let f = 1; f < S.mags.length; f++) { let s = 0; const a = S.mags[f], b = S.mags[f - 1]; for (let k = 1; k < bins; k++) { const d = a[k] - b[k]; if (d > 0) s += d; } flux.push(s / Math.sqrt(Math.max(1e-12, fe[f]))); }
  add('flux', 'spectral flux (mean)', flux.length > 2 ? flux.reduce((a, v) => a + v, 0) / flux.length : null, '');
  const fm = flux.reduce((a, v) => a + v, 0) / flux.length;
  const sd = Math.sqrt(flux.reduce((a, v) => a + (v - fm) * (v - fm), 0) / flux.length);
  const ons: number[] = [];
  for (let f = 2; f < flux.length - 1; f++) if (flux[f] > fm + FEATURE_SETTINGS.onsetSensitivity * sd && flux[f] >= flux[f - 1] && flux[f] >= flux[f + 1] && fe[f] > fmax * 1e-3) { const t = (f * S.hop) / sr; if (!ons.length || t - ons[ons.length - 1] > 0.03) ons.push(t); }
  add('onsets', 'onsets detected', ons.length, '');
  if (ons.length >= 2) add('onsetGap', 'median gap between onsets', median(ons.slice(1).map((t, i) => t - ons[i])), 's');
  else add('onsetGap', 'median gap between onsets', null, 's', 'fewer than two onsets');
  let zc = 0;
  for (let i = 1; i < n; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) zc++;
  add('zcr', 'zero-crossing rate', zc / dur, '/s', 'a limited indicator of noisiness');

  // pitch: normalised autocorrelation on the louder frames
  const P = FEATURE_SETTINGS;
  const lagMin = Math.floor(sr / P.pitchMaxHz), lagMax = Math.min(Math.floor(sr / P.pitchMinHz), 4096);
  const N = lagMax * 2;
  const pitches: number[] = [], rs: number[] = [];
  if (n >= N * 1.2) {
    const hopP = Math.max(Math.floor(N / 2), Math.floor(n / 80));
    for (let a = 0; a + N <= n; a += hopP) {
      let e0 = 0; for (let i = 0; i < N; i++) e0 += x[a + i] * x[a + i];
      if (e0 / N < emax * emax * 0.01) continue;
      let best = 0, bl = 0;
      for (let lag = lagMin; lag < lagMax; lag++) { let s = 0, e1 = 0; for (let i = 0; i < N - lag; i++) { s += x[a + i] * x[a + i + lag]; e1 += x[a + i + lag] * x[a + i + lag]; } const r = s / Math.sqrt(Math.max(1e-12, e0 * e1)); if (r > best) { best = r; bl = lag; } }
      rs.push(best);
      if (best > 0.6 && bl) pitches.push(sr / bl);
    }
  }
  if (rs.length) add('harmonicity', 'periodicity (best autocorrelation, 0…1)', median(rs), '', 'a high value means a clear repeating period; it is not proof of a pitched source');
  else add('harmonicity', 'periodicity', null, '', 'too short for a reliable estimate');
  if (pitches.length >= 3) {
    const med = median(pitches);
    const cents = pitches.map((p) => 1200 * Math.log2(p / med));
    add('pitch', 'pitch estimate', med, 'Hz');
    add('pitchStab', 'pitch spread (std. deviation)', Math.sqrt(cents.reduce((a, v) => a + v * v, 0) / cents.length), 'cents');
  } else { add('pitch', 'pitch estimate', null, 'Hz', 'no stable pitch found'); add('pitchStab', 'pitch spread', null, 'cents', 'no stable pitch found'); }

  // modulation of the envelope
  if (dur >= 0.4) {
    const rate = sr / hopE;
    const L = 1 << Math.floor(Math.log2(Math.min(env.length, 4096)));
    const start = Math.max(0, ip);
    const seg = env.slice(start, start + L);
    if (seg.length >= 64) {
      const m = seg.reduce((a, v) => a + v, 0) / seg.length;
      const re = new Float64Array(64 << Math.floor(Math.log2(seg.length / 64))), im = new Float64Array(re.length);
      for (let i = 0; i < re.length; i++) re[i] = (seg[i] - m) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / re.length));
      fft(re, im);
      let bk = 0, bv = 0;
      for (let k = 1; k < re.length / 2; k++) { const f = (k * rate) / re.length; if (f < 0.5 || f > 30) continue; const v = Math.hypot(re[k], im[k]); if (v > bv) { bv = v; bk = k; } }
      const tot = Array.from({ length: re.length / 2 }, (_, k) => Math.hypot(re[k], im[k])).reduce((a, v, k) => (k ? a + v : a), 0);
      if (bk && tot > 0 && bv / tot > 0.12) { add('modHz', 'amplitude modulation rate', (bk * rate) / re.length, 'Hz'); add('modDepth', 'modulation strength (share of envelope movement)', bv / tot, ''); }
      else { add('modHz', 'amplitude modulation rate', null, 'Hz', 'no clear regular modulation'); }
    }
  } else add('modHz', 'amplitude modulation rate', null, 'Hz', 'too short');

  // stereo
  if (ch.length >= 2) {
    let ll = 0, rr2 = 0, lr = 0, mm = 0, ss = 0;
    for (let i = 0; i < n; i++) { const l = ch[0][i], r = ch[1][i]; ll += l * l; rr2 += r * r; lr += l * r; const m = (l + r) / 2, s2 = (l - r) / 2; mm += m * m; ss += s2 * s2; }
    add('corr', 'left-right correlation (-1…1)', lr / Math.sqrt(Math.max(1e-12, ll * rr2)), '');
    add('width', 'width (side energy / mid energy)', Math.sqrt(ss / Math.max(1e-12, mm)), '');
  } else add('corr', 'left-right correlation', null, '', 'the recording is mono');
  return out;
}
