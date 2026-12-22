// Minimal WAV header reading: just enough to decode an impulse response at its own rate, and to
// tell one from other recordings by its length.

/** Sample rate from a RIFF/WAVE file's `fmt ` chunk, or null if it is not a WAV file. */
export function wavSampleRate(bytes: ArrayBuffer): number | null {
  return readFormat(bytes)?.sampleRate ?? null;
}

/** How long a WAV file plays, in seconds; null if it is not a WAV file, or does not say. */
export function wavSeconds(bytes: ArrayBuffer): number | null {
  const f = readFormat(bytes);
  return f?.dataBytes != null && f.byteRate > 0 ? f.dataBytes / f.byteRate : null;
}

interface WavFormat {
  sampleRate: number;
  byteRate: number;
  /** Null if there is no data chunk. */
  dataBytes: number | null;
}

function readFormat(bytes: ArrayBuffer): WavFormat | null {
  const v = new DataView(bytes);
  if (v.byteLength < 12) return null;
  const tag = (o: number) =>
    String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if ((tag(0) !== 'RIFF' && tag(0) !== 'RF64') || tag(8) !== 'WAVE') return null;
  let o = 12;
  let format: WavFormat | null = null;
  while (o + 8 <= v.byteLength) {
    const id = tag(o);
    const size = v.getUint32(o + 4, true);
    if (id === 'fmt ' && o + 16 <= v.byteLength) {
      const sampleRate = v.getUint32(o + 12, true);
      if (sampleRate === 0) return null;
      format = { sampleRate, byteRate: v.getUint32(o + 16, true), dataBytes: null };
    } else if (id === 'data' && format) {
      // Programs that write as they record may leave the size open.
      format.dataBytes = Math.min(size, v.byteLength - o - 8);
      return format;
    }
    o += 8 + size + (size % 2); // chunks are padded to an even size
  }
  return format;
}
