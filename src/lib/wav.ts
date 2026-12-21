export interface WavOptions {
  /** 32 = float (default, lossless for what the engine makes) */
  bits?: 16 | 24 | 32;
  /** INFO tags: INAM (title), ICMT (comment), IART, ISFT ... */
  info?: Record<string, string>;
  /** names for the cue points, in the same order */
  cueLabels?: string[];
}

/** Encode planar float channels as a WAV. `cues` are frame positions written as cue points (DAWs show them as markers). */
export function encodeWav(channels: Float32Array[], sampleRate: number, cues: { frame: number }[] = [], opts: WavOptions = {}): Blob {
  const bits = opts.bits ?? 32;
  const nCh = channels.length;
  const frames = channels[0]?.length ?? 0;
  const bps = bits / 8;
  const dataSize = frames * nCh * bps;
  const pad = dataSize % 2;

  const enc = new TextEncoder();
  const infoEntries = Object.entries(opts.info ?? {}).filter(([, v]) => v);
  const infoBytes = infoEntries.map(([k, v]) => {
    const b = enc.encode(v + '\0');
    return { k, b, size: b.length + (b.length % 2) };
  });
  const infoSize = infoBytes.length ? 12 + infoBytes.reduce((s, e) => s + 8 + e.size, 0) : 0;
  const cueSize = cues.length ? 12 + cues.length * 24 : 0;
  const labelBytes = cues.length && opts.cueLabels?.length ? cues.map((_, i) => enc.encode((opts.cueLabels![i] ?? `cue ${i + 1}`) + '\0')) : [];
  const adtlSize = labelBytes.length ? 12 + labelBytes.reduce((s, b) => s + 8 + 4 + b.length + (b.length % 2), 0) : 0;

  const total = 12 + 24 + 8 + dataSize + pad + cueSize + adtlSize + infoSize;
  const buf = new ArrayBuffer(total);
  const v = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };

  str(0, 'RIFF');
  v.setUint32(4, total - 8, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, bits === 32 ? 3 : 1, true); // 3 = IEEE float, 1 = PCM
  v.setUint16(22, nCh, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nCh * bps, true);
  v.setUint16(32, nCh * bps, true);
  v.setUint16(34, bits, true);
  str(36, 'data');
  v.setUint32(40, dataSize, true);

  let o = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < nCh; c++) {
      const x = channels[c][i];
      if (bits === 32) {
        v.setFloat32(o, x, true);
      } else if (bits === 24) {
        const q = Math.round(Math.max(-1, Math.min(1, x)) * 8388607);
        v.setUint8(o, q & 255);
        v.setUint8(o + 1, (q >> 8) & 255);
        v.setUint8(o + 2, (q >> 16) & 255);
      } else {
        // 16 bit with triangular dither, so quiet tails don't turn to grit
        const d = (Math.random() - Math.random()) / 32768;
        v.setInt16(o, Math.round(Math.max(-1, Math.min(1, x + d)) * 32767), true);
      }
      o += bps;
    }
  }
  o += pad;

  if (cues.length) {
    str(o, 'cue ');
    v.setUint32(o + 4, 4 + cues.length * 24, true);
    v.setUint32(o + 8, cues.length, true);
    o += 12;
    cues.forEach((c, i) => {
      v.setUint32(o, i + 1, true); // id
      v.setUint32(o + 4, c.frame, true); // play order position
      str(o + 8, 'data');
      v.setUint32(o + 12, 0, true); // chunk start
      v.setUint32(o + 16, 0, true); // block start
      v.setUint32(o + 20, c.frame, true); // sample offset
      o += 24;
    });
  }
  if (labelBytes.length) {
    str(o, 'LIST');
    v.setUint32(o + 4, adtlSize - 8, true);
    str(o + 8, 'adtl');
    o += 12;
    labelBytes.forEach((b, i) => {
      str(o, 'labl');
      v.setUint32(o + 4, 4 + b.length, true);
      v.setUint32(o + 8, i + 1, true);
      bytes.set(b, o + 12);
      o += 12 + b.length + (b.length % 2);
    });
  }
  if (infoBytes.length) {
    str(o, 'LIST');
    v.setUint32(o + 4, infoSize - 8, true);
    str(o + 8, 'INFO');
    o += 12;
    for (const e of infoBytes) {
      str(o, e.k.slice(0, 4).padEnd(4, ' '));
      v.setUint32(o + 4, e.b.length, true);
      bytes.set(e.b, o + 8);
      o += 8 + e.size;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}
