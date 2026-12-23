import { useEffect, useMemo, useRef } from 'react';
import { stft } from '../lib/objectFeatures';

/** a time-frequency view of a stretch of sound: an inspection surface, linear or logarithmic in frequency */
export function Spectrogram({ ch, sr, log, maxHz = 12000, height = 200, range = 70 }: { ch: Float32Array[] | null; sr: number; log: boolean; maxHz?: number; height?: number; range?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const S = useMemo(() => {
    if (!ch || !ch[0]?.length) return null;
    const x = new Float32Array(ch[0].length);
    for (const c of ch) for (let i = 0; i < x.length; i++) x[i] += c[i] / ch.length;
    return stft(x, sr, 2048, 256, 1200);
  }, [ch, sr]);
  useEffect(() => {
    const c = ref.current;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const W = c.width, H = c.height;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    if (!S) return;
    let top = 1e-9;
    for (const m of S.mags) for (let k = 1; k < m.length; k++) if (m[k] > top) top = m[k];
    const img = g.createImageData(W, H);
    const nb = S.size / 2;
    const kMax = Math.min(nb - 1, Math.floor((maxHz / sr) * S.size));
    const kMin = Math.max(1, Math.floor((40 / sr) * S.size));
    for (let y = 0; y < H; y++) {
      const f = 1 - y / (H - 1);
      const k = log ? Math.floor(kMin * Math.pow(kMax / kMin, f)) : Math.floor(1 + f * (kMax - 1));
      for (let x = 0; x < W; x++) {
        const fr = S.mags[Math.min(S.mags.length - 1, Math.floor((x / W) * S.mags.length))];
        const d = 20 * Math.log10(Math.max(1e-9, fr[Math.min(nb - 1, k)]) / top);
        const v = Math.max(0, Math.min(1, 1 + d / range));
        const o = (y * W + x) * 4;
        img.data[o] = 255 * Math.pow(v, 2.2); img.data[o + 1] = 255 * Math.pow(v, 0.9); img.data[o + 2] = 156 * Math.pow(v, 1.6); img.data[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }, [S, log, maxHz, sr, range]);
  return <canvas ref={ref} width={1000} height={height} style={{ width: '100%', border: '1px solid var(--line-strong)', background: '#000' }} />;
}
