/**
 * AIFF and AIFF-C reading: Chrome and Firefox cannot decode AIFF themselves, so it is read here.
 * Covers 8/16/24/32-bit integer (big-endian, and AIFF-C 'sowt' little-endian) and 32/64-bit float ('fl32', 'fl64').
 */

/** true when the bytes start like an AIFF or AIFF-C file */
export function isAiff(b: ArrayBuffer): boolean {
  if (b.byteLength < 12) return false;
  const v = new DataView(b);
  const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  return tag(0) === 'FORM' && (tag(8) === 'AIFF' || tag(8) === 'AIFC');
}

/** the 80-bit extended float of the sample rate */
function ext80(v: DataView, o: number): number {
  const se = v.getUint16(o);
  const sign = se & 0x8000 ? -1 : 1;
  const exp = se & 0x7fff;
  const hi = v.getUint32(o + 2);
  const lo = v.getUint32(o + 6);
  if (exp === 0 && hi === 0 && lo === 0) return 0;
  return sign * (hi * 2 ** 32 + lo) * Math.pow(2, exp - 16383 - 63);
}

export function decodeAiff(b: ArrayBuffer): AudioBuffer {
  const v = new DataView(b);
  const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  const aifc = tag(8) === 'AIFC';
  let ch = 0, frames = 0, bits = 0, sr = 0, comp = 'NONE';
  let data = -1, dataEnd = 0;
  let o = 12;
  const end = Math.min(b.byteLength, 8 + v.getUint32(4));
  while (o + 8 <= end) {
    const id = tag(o);
    const size = v.getUint32(o + 4);
    const body = o + 8;
    if (id === 'COMM') {
      ch = v.getUint16(body);
      frames = v.getUint32(body + 2);
      bits = v.getUint16(body + 6);
      sr = ext80(v, body + 8);
      if (aifc && size >= 22) comp = tag(body + 18);
    } else if (id === 'SSND') {
      const offset = v.getUint32(body);
      data = body + 8 + offset;
      dataEnd = Math.min(b.byteLength, body + size);
    }
    o = body + size + (size & 1);
  }
  if (!ch || !sr || data < 0) throw new Error('not a readable AIFF file');
  const c = comp.toLowerCase();
  const float = c === 'fl32' || c === 'fl64';
  const little = c === 'sowt';
  if (!float && !little && c !== 'none' && c !== 'twos' && c !== 'raw ') throw new Error(`AIFF-C compression "${comp}" is not supported`);
  const bytes = float ? (c === 'fl64' ? 8 : 4) : Math.ceil(bits / 8);
  const n = Math.min(frames, Math.floor((dataEnd - data) / (bytes * ch)));
  const out = new AudioBuffer({ length: Math.max(1, n), numberOfChannels: ch, sampleRate: Math.round(sr) });
  const chans = Array.from({ length: ch }, (_, k) => out.getChannelData(k));
  const scale = 1 / 2 ** (bytes * 8 - 1);
  let p = data;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < ch; k++) {
      let x: number;
      if (float) x = bytes === 8 ? v.getFloat64(p) : v.getFloat32(p);
      else if (bytes === 1) x = c === 'raw ' ? (v.getUint8(p) - 128) / 128 : v.getInt8(p) / 128;
      else if (bytes === 2) x = v.getInt16(p, little) * scale;
      else if (bytes === 3) {
        const b0 = v.getUint8(p), b1 = v.getUint8(p + 1), b2 = v.getUint8(p + 2);
        let s = little ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
        if (s & 0x800000) s -= 0x1000000;
        x = s * scale;
      } else x = v.getInt32(p, little) * scale;
      chans[k][i] = x;
      p += bytes;
    }
  }
  return out;
}
