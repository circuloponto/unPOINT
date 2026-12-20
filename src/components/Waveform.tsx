import { useEffect, useRef } from 'react';

/**
 * Draws a waveform from min/max peak pairs: [min0, max0, min1, max1, ...] in -1..1.
 * Phase 1 will fill peaks when a sound is imported. With no peaks it draws a flat centre line.
 */
export function Waveform({
  peaks,
  height = 120,
  bright = false,
  region,
  playhead,
}: {
  peaks?: Float32Array;
  height?: number;
  bright?: boolean;
  /** 0..1 fractions of the width, drawn as a highlighted loop region */
  region?: { start: number; end: number };
  /** 0..1 fraction of the width */
  playhead?: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    canvas.width = Math.max(1, Math.floor(w * dpr));
    canvas.height = Math.floor(height * dpr);
    const g = canvas.getContext('2d')!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, height);

    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#00ff9c';
    const mid = height / 2;

    if (region) {
      g.fillStyle = 'rgba(0,255,156,0.07)';
      g.fillRect(region.start * w, 0, (region.end - region.start) * w, height);
    }

    if (peaks && peaks.length >= 2) {
      const n = peaks.length / 2;
      g.fillStyle = bright ? accent : '#00905a';
      for (let x = 0; x < w; x++) {
        const i = Math.min(n - 1, Math.floor((x / w) * n));
        const lo = peaks[i * 2];
        const hi = peaks[i * 2 + 1];
        const y1 = mid - hi * mid;
        const y2 = mid - lo * mid;
        g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
      }
    } else {
      g.fillStyle = '#2e2e2e';
      g.fillRect(0, mid, w, 1);
    }

    if (playhead !== undefined) {
      g.fillStyle = accent;
      g.fillRect(Math.floor(playhead * w), 0, 1, height);
    }
  }, [peaks, height, bright, region, playhead]);

  return <canvas ref={ref} className="waveform" style={{ height }} />;
}
