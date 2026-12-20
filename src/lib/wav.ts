/** Encode planar float channels as a 32-bit float WAV (lossless for what the engine records). */
export function encodeWav(channels: Float32Array[], sampleRate: number): Blob {
  const nCh = channels.length;
  const frames = channels[0]?.length ?? 0;
  const bytesPerSample = 4;
  const dataSize = frames * nCh * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buf);

  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };

  str(0, 'RIFF');
  v.setUint32(4, 36 + dataSize, true);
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
  return new Blob([buf], { type: 'audio/wav' });
}
