/** Encode planar float channels as a 32-bit float WAV (lossless for what the engine records). */
/** `cues` are frame positions written as cue points (DAWs show them as markers). */
export function encodeWav(channels: Float32Array[], sampleRate: number, cues: { frame: number }[] = []): Blob {
  const nCh = channels.length;
  const frames = channels[0]?.length ?? 0;
  const bytesPerSample = 4;
  const dataSize = frames * nCh * bytesPerSample;
  const cueSize = cues.length ? 12 + cues.length * 24 : 0;
  const buf = new ArrayBuffer(44 + dataSize + cueSize);
  const v = new DataView(buf);

  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };

  str(0, 'RIFF');
  v.setUint32(4, 36 + dataSize + cueSize, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 3, true); // IEEE float
  v.setUint16(22, nCh, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nCh * bytesPerSample, true);
  v.setUint16(32, nCh * bytesPerSample, true);
  v.setUint16(34, 32, true);
  str(36, 'data');
  v.setUint32(40, dataSize, true);

  let o = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < nCh; c++) {
      v.setFloat32(o, channels[c][i], true);
      o += 4;
    }
  }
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
  return new Blob([buf], { type: 'audio/wav' });
}
